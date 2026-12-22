import { Hono } from 'hono';
import { timingSafeEqual, verifyDashboardAuth } from './auth';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  computeFutureProjection,
  computeMonthlyHistory,
  computePeriodMetrics,
  computeSavingsBalance,
  createAccount,
  createCategory,
  createPlannedCommitment,
  createPlannedItem,
  createRecurringItem,
  createSharedPurchase,
  createTag,
  createTransaction,
  deleteAccount,
  deleteCategory,
  deletePlannedCommitment,
  deletePlannedItem,
  deleteRecurringItem,
  deleteTag,
  deleteTransaction,
  effectiveTransactionDate,
  getFutureProjection,
  getPlannerSettings,
  listAccountsWithBalances,
  listCategories,
  listPlannedCommitments,
  listPlannedItems,
  listRecurringItems,
  listTags,
  listTransactions,
  listTransactionsForPlannedItem,
  loadBootstrapSnapshot,
  payCardStatement,
  realizePlannedCommitment,
  realizePlannedItem,
  reconcileAccountBalance,
  savePlannerSettings,
  updateAccount,
  updateCategory,
  updatePlannedCommitment,
  updatePlannedItem,
  updateRecurringItem,
  updateTag,
  updateTransaction,
} from './db';
import { fxSnapshotToRates, resolveFxSnapshot, saveFxConfig } from './fx';
import { runScheduledCardDueAlerts } from './cardAlerts';
import { computePlannerContext } from './planner';
import type { TelegramUpdate } from './telegram';
import {
  SUPPORTED_CURRENCIES,
  type Account,
  type AccountInput,
  type AccountPatch,
  type AccountingBasis,
  type BatchImageInput,
  type BatchImageMimeType,
  type CategoryInput,
  type CategoryPatch,
  type CategoryType,
  type Env,
  type FxSettingsPatch,
  type PayStatementInput,
  type PlannedCommitmentInput,
  type PlannedCommitmentPatch,
  type PlannedItemInput,
  type PlannedItemPatch,
  type PlannerSettings,
  type RealizePlannedItemInput,
  type RecurringItemInput,
  type SharedPurchaseInput,
  type TagPatch,
  type TransactionInput,
  type TransactionType,
} from './types';
import {
  addMonths,
  currentMonthInTimezone,
  getMonthDateRange,
  isValidIsoDate,
  isValidYearMonth,
  normalizeCurrency,
  slugifyTag,
  todayInTimezone,
} from './utils';

const app = new Hono<{ Bindings: Env }>();

const VALID_TX_TYPES = new Set<TransactionType>([
  'expense',
  'income',
  'transfer',
  'investment',
  'third_party',
  'third_party_repayment',
  'adjustment',
]);

const VALID_CATEGORY_TYPES = new Set<CategoryType>(['expense', 'income', 'both']);
const VALID_BATCH_IMAGE_MIMES = new Set<BatchImageMimeType>([
  'image/png',
  'image/jpeg',
  'image/webp',
]);
const MAX_BATCH_IMAGES = 6;
const MAX_BATCH_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_BATCH_TOTAL_BYTES = 12 * 1024 * 1024;

function parseYearMonthParam(raw: string | undefined, label: string): string | undefined {
  if (raw === undefined || raw === '') return undefined;
  const trimmed = raw.trim();
  if (!isValidYearMonth(trimmed)) {
    throw new ValidationError(`${label} inválido (formato esperado YYYY-MM)`);
  }
  return trimmed;
}

function parseIsoDateParam(raw: string | undefined, label: string): string | undefined {
  if (raw === undefined || raw === '') return undefined;
  const trimmed = raw.trim();
  if (!isValidIsoDate(trimmed)) {
    throw new ValidationError(`${label} inválida (formato esperado YYYY-MM-DD)`);
  }
  return trimmed;
}

function parseIntRangeParam(
  raw: string | undefined,
  min: number,
  max: number,
  label: string
): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new ValidationError(`${label} inválido (entero entre ${min} y ${max})`);
  }
  return parsed;
}

app.onError((err, c) => {
  if (err instanceof ValidationError) {
    return c.json({ error: err.message }, 400);
  }
  if (err instanceof ConflictError) {
    return c.json({ error: err.message }, 409);
  }
  if (err instanceof NotFoundError) {
    return c.json({ error: err.message }, 404);
  }
  if (err instanceof SyntaxError || /malformed json/i.test(err.message)) {
    return c.json({ error: 'JSON inválido' }, 400);
  }
  if (/FOREIGN KEY constraint failed|CHECK constraint failed|NOT NULL constraint failed/i.test(err.message)) {
    return c.json({ error: 'Datos inválidos o referencia inexistente' }, 400);
  }
  console.error('Unhandled API error:', err);
  return c.json({ error: 'Error interno del servidor' }, 500);
});

app.get('/api/health', (c) => {
  return c.json({ ok: true, env: c.env.APP_ENV || 'production' });
});

app.post('/webhook/telegram', async (c) => {
  const expectedSecret = c.env.TELEGRAM_WEBHOOK_SECRET;
  const incomingSecret = c.req.header('X-Telegram-Bot-Api-Secret-Token');
  if (
    !expectedSecret ||
    !expectedSecret.trim() ||
    !incomingSecret ||
    !(await timingSafeEqual(incomingSecret, expectedSecret))
  ) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  let update: TelegramUpdate;
  try {
    update = await c.req.json<TelegramUpdate>();
  } catch {
    return c.json({ error: 'Invalid JSON' }, 400);
  }

  c.executionCtx.waitUntil(
    import('./telegram').then(({ handleTelegramUpdate }) => handleTelegramUpdate(c.env, update))
  );
  return c.json({ ok: true });
});

app.use('/api/*', async (c, next) => {
  if (c.req.path === '/api/health') {
    await next();
    return;
  }
  return verifyDashboardAuth(c, next);
});

app.get('/api/bootstrap', async (c) => {
  const tz = c.env.TIMEZONE || 'America/Argentina/Buenos_Aires';
  const today = todayInTimezone(tz);
  const currentMonth = today.slice(0, 7);
  const month = parseYearMonthParam(c.req.query('month'), 'month') ?? currentMonth;
  const fallbackRange = getMonthDateRange(month);
  const from = parseIsoDateParam(c.req.query('from'), 'from') ?? fallbackRange.start;
  const to = parseIsoDateParam(c.req.query('to'), 'to') ?? fallbackRange.end;
  if (from > to) {
    throw new ValidationError('Rango de fechas inválido: from no puede ser posterior a to');
  }
  const basis: AccountingBasis = c.req.query('basis') === 'accrual' ? 'accrual' : 'cash';
  const statementMonth =
    parseYearMonthParam(c.req.query('statementMonth'), 'statementMonth') ?? currentMonth;
  const nextMonth = addMonths(currentMonth, 1);

  const defaultCurrency = normalizeCurrency(c.env.DEFAULT_CURRENCY, 'ARS') ?? 'ARS';

  const snapshot = await loadBootstrapSnapshot(c.env.DB, {
    from,
    to,
    today,
    includeMonthlyHistory: true,
  });
  const fx = await resolveFxSnapshot(c.env.DB, {
    fallbackTransactions: snapshot.transactions,
    accounts: snapshot.accounts,
  });
  const fxRates = fxSnapshotToRates(fx);
  const summary = computePeriodMetrics(
    snapshot.accounts,
    snapshot.transactions,
    snapshot.categories,
    snapshot.tags,
    {
      from,
      to,
      basis,
      statementMonth,
      recurringItems: snapshot.recurringItems,
      plannedItems: snapshot.plannedItems,
      today,
      precomputedAccounts: snapshot.accountsWithBalances,
      precomputedThirdParty: snapshot.thirdParty,
      fxRates,
    }
  );
  const monthlyHistory = computeMonthlyHistory(snapshot.accounts, snapshot.transactions, {
    from,
    to,
    basis,
    precomputedMonthlyRows: snapshot.monthlyHistoryRows,
    fxRates,
  });

  const matched = snapshot.transactions.filter((tx) => {
    const effDate = effectiveTransactionDate(tx);
    return effDate >= from && effDate <= to;
  });
  const hasMore = matched.length > 2500;
  const transactions = matched.slice(0, 2500);

  const txIdSet = new Set(transactions.map((t) => t.id));
  const referencedIdSet = new Set(
    summary.paid_statement_items
      .map((i) => i.transaction_id)
      .filter((id) => !txIdSet.has(id))
  );
  const referencedTransactions = snapshot.transactions.filter((t) => referencedIdSet.has(t.id));

  const reservas = computeSavingsBalance(summary.accounts, defaultCurrency);
  const projection = computeFutureProjection(
    snapshot.transactions,
    snapshot.recurringItems,
    reservas,
    nextMonth,
    3,
    fxRates,
    snapshot.accounts
  );
  const plannerContext = computePlannerContext({
    accounts: snapshot.accounts,
    accountsWithBalances: summary.accounts,
    transactions: snapshot.transactions,
    recurringItems: snapshot.recurringItems,
    plannedItems: snapshot.plannedItems,
    plannedCommitments: snapshot.plannedCommitments,
    plannedLinkedRows: snapshot.plannedLinkedRows,
    currentMonthLiquidTxs: snapshot.currentMonthLiquidTxs,
    variableLivingWindowTxs: snapshot.variableLivingWindowTxs,
    thirdPartyPendingArs: snapshot.thirdParty.total_pending,
    fxRates,
    today,
  });

  return c.json({
    month: from.slice(0, 7),
    from,
    to,
    basis,
    statementMonth,
    today,
    timezone: tz,
    accounts: summary.accounts,
    categories: snapshot.categories,
    tags: snapshot.tags,
    summary,
    monthlyHistory,
    transactions,
    hasMore,
    referencedTransactions,
    recurringItems: snapshot.recurringItems,
    plannedItems: snapshot.plannedItems,
    plannerContext,
    plannerSettings: snapshot.plannerSettings,
    projection,
    cardStatements: summary.card_statements,
    overdueStatements: summary.overdue_card_alerts,
    fx,
  });
});

app.get('/api/transactions', async (c) => {
  const month = parseYearMonthParam(c.req.query('month'), 'month');
  const from = parseIsoDateParam(c.req.query('from'), 'from');
  const to = parseIsoDateParam(c.req.query('to'), 'to');
  if (from && to && from > to) {
    throw new ValidationError('Rango de fechas inválido: from no puede ser posterior a to');
  }
  const limit = parseIntRangeParam(c.req.query('limit'), 1, 2500, 'limit') ?? 500;
  const rawType = c.req.query('type') as TransactionType | undefined;

  const txs = await listTransactions(c.env.DB, {
    month,
    from,
    to,
    accountId: c.req.query('accountId') || undefined,
    categoryId: c.req.query('categoryId') || undefined,
    tagId: c.req.query('tagId') || undefined,
    type: rawType && VALID_TX_TYPES.has(rawType) ? rawType : undefined,
    search: c.req.query('search') || undefined,
    limit,
  });
  return c.json({ transactions: txs });
});

app.post('/api/transactions', async (c) => {
  const body = await c.req.json<Partial<TransactionInput>>();
  if (
    !body.type ||
    !VALID_TX_TYPES.has(body.type) ||
    typeof body.account_id !== 'string' ||
    !body.account_id.trim() ||
    typeof body.description !== 'string' ||
    !body.description.trim()
  ) {
    return c.json({ error: 'Datos inválidos' }, 400);
  }
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || (body.type === 'adjustment' ? amount === 0 : amount <= 0)) {
    return c.json({ error: 'Monto inválido' }, 400);
  }
  if (body.type === 'transfer' && (!body.to_account_id || body.to_account_id === body.account_id)) {
    return c.json({ error: 'Cuenta destino inválida para transferencia' }, 400);
  }
  if (
    body.to_amount !== undefined &&
    body.to_amount !== null &&
    (typeof body.to_amount !== 'number' || !Number.isFinite(body.to_amount) || body.to_amount <= 0)
  ) {
    return c.json({ error: 'to_amount inválido' }, 400);
  }
  if (body.occurred_at !== undefined && (typeof body.occurred_at !== 'string' || !isValidIsoDate(body.occurred_at))) {
    return c.json({ error: 'Fecha inválida (formato esperado YYYY-MM-DD)' }, 400);
  }
  if (body.currency !== undefined && body.currency !== null && body.currency.trim() !== '') {
    if (!normalizeCurrency(body.currency)) {
      return c.json({ error: `Moneda inválida. Soportadas: ${SUPPORTED_CURRENCIES.join(', ')}` }, 400);
    }
  }
  if (
    body.installments_total !== undefined &&
    body.installments_total !== null &&
    !Number.isFinite(Number(body.installments_total))
  ) {
    return c.json({ error: 'Cantidad de cuotas inválida' }, 400);
  }
  if (
    body.first_installment_month !== undefined &&
    body.first_installment_month !== null &&
    body.first_installment_month.trim() !== '' &&
    !isValidYearMonth(body.first_installment_month.trim())
  ) {
    return c.json({ error: 'first_installment_month inválido (formato esperado YYYY-MM)' }, 400);
  }

  const tz = c.env.TIMEZONE || 'America/Argentina/Buenos_Aires';
  const tx = await createTransaction(c.env.DB, {
    type: body.type,
    amount,
    currency: body.currency && body.currency.trim() ? body.currency : undefined,
    account_id: body.account_id.trim(),
    to_account_id: body.to_account_id ?? null,
    to_amount: body.to_amount ?? null,
    category_id: body.category_id ?? null,
    description: body.description.trim(),
    occurred_at: body.occurred_at || todayInTimezone(tz),
    source: 'web',
    installments_total: body.installments_total ?? null,
    first_installment_month: body.first_installment_month ?? null,
    statement_month: body.statement_month ?? null,
    budget_month: body.budget_month ?? null,
    third_party_name: body.third_party_name ?? null,
    linked_group_id: body.linked_group_id ?? null,
    planned_item_id: body.planned_item_id ?? null,
    tags: Array.isArray(body.tags) ? body.tags : undefined,
  });
  return c.json({ transaction: tx }, 201);
});

app.post('/api/transactions/shared', async (c) => {
  const body = await c.req.json<Partial<SharedPurchaseInput>>();
  if (
    typeof body.account_id !== 'string' ||
    !body.account_id.trim() ||
    typeof body.description !== 'string' ||
    !body.description.trim() ||
    typeof body.third_party_name !== 'string' ||
    !body.third_party_name.trim() ||
    typeof body.own_amount !== 'number' ||
    !Number.isFinite(body.own_amount) ||
    typeof body.third_party_amount !== 'number' ||
    !Number.isFinite(body.third_party_amount) ||
    body.own_amount < 0 ||
    body.third_party_amount <= 0
  ) {
    return c.json({ error: 'Datos inválidos para compra compartida' }, 400);
  }
  if (body.occurred_at !== undefined && (typeof body.occurred_at !== 'string' || !isValidIsoDate(body.occurred_at))) {
    return c.json({ error: 'Fecha inválida (formato esperado YYYY-MM-DD)' }, 400);
  }
  if (body.currency !== undefined && body.currency !== null && body.currency.trim() !== '') {
    if (!normalizeCurrency(body.currency)) {
      return c.json({ error: `Moneda inválida. Soportadas: ${SUPPORTED_CURRENCIES.join(', ')}` }, 400);
    }
  }
  if (
    body.statement_month !== undefined &&
    body.statement_month !== null &&
    body.statement_month.trim() !== '' &&
    !isValidYearMonth(body.statement_month.trim())
  ) {
    return c.json({ error: 'statement_month inválido (formato esperado YYYY-MM)' }, 400);
  }
  if (
    body.first_installment_month !== undefined &&
    body.first_installment_month !== null &&
    body.first_installment_month.trim() !== '' &&
    !isValidYearMonth(body.first_installment_month.trim())
  ) {
    return c.json({ error: 'first_installment_month inválido (formato esperado YYYY-MM)' }, 400);
  }

  const tz = c.env.TIMEZONE || 'America/Argentina/Buenos_Aires';
  const result = await createSharedPurchase(c.env.DB, {
    account_id: body.account_id.trim(),
    currency: body.currency && body.currency.trim() ? body.currency : undefined,
    category_id: body.category_id ?? null,
    description: body.description.trim(),
    occurred_at: body.occurred_at || todayInTimezone(tz),
    own_amount: body.own_amount,
    third_party_amount: body.third_party_amount,
    third_party_name: body.third_party_name.trim(),
    installments_total: body.installments_total ?? null,
    first_installment_month: body.first_installment_month ?? null,
    statement_month: body.statement_month ?? null,
    planned_item_id: body.planned_item_id ?? null,
    tags: Array.isArray(body.tags) ? body.tags : undefined,
    source: 'web',
  });
  return c.json(result, 201);
});

app.post('/api/transactions/extract-batch', async (c) => {
  if (!c.env.GEMINI_API_KEY || !c.env.GEMINI_API_KEY.trim()) {
    return c.json({ error: 'GEMINI_API_KEY no está configurada en el servidor' }, 503);
  }

  const body = await c.req.json<{
    images?: Array<{ base64?: unknown; mimeType?: unknown }>;
    hint?: unknown;
  }>();

  if (!Array.isArray(body.images) || body.images.length === 0) {
    return c.json({ error: 'Adjuntá al menos una captura de imagen' }, 400);
  }
  if (body.images.length > MAX_BATCH_IMAGES) {
    return c.json({ error: `Se permiten hasta ${MAX_BATCH_IMAGES} capturas por análisis` }, 400);
  }

  const validImages: BatchImageInput[] = [];
  let totalEstimatedBytes = 0;

  for (const rawImg of body.images) {
    const rawMime = typeof rawImg?.mimeType === 'string' ? rawImg.mimeType.trim().toLowerCase() : '';
    const mimeType = (rawMime === 'image/jpg' ? 'image/jpeg' : rawMime) as BatchImageMimeType;
    if (!VALID_BATCH_IMAGE_MIMES.has(mimeType)) {
      return c.json(
        { error: 'Formato de imagen inválido. Usá PNG, JPG o WEBP.' },
        400
      );
    }
    const rawB64 = typeof rawImg?.base64 === 'string' ? rawImg.base64.trim() : '';
    const cleanB64 = rawB64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '').replace(/\s+/g, '');
    if (!cleanB64 || !/^[A-Za-z0-9+/=]+$/.test(cleanB64)) {
      return c.json({ error: 'Imagen base64 inválida o vacía' }, 400);
    }
    const estimatedBytes = Math.floor((cleanB64.length * 3) / 4);
    if (estimatedBytes > MAX_BATCH_IMAGE_BYTES) {
      return c.json({ error: 'Una de las capturas supera el límite de 4 MB' }, 400);
    }
    totalEstimatedBytes += estimatedBytes;
    if (totalEstimatedBytes > MAX_BATCH_TOTAL_BYTES) {
      return c.json({ error: 'El total de capturas supera el límite de 12 MB' }, 400);
    }
    validImages.push({ base64: cleanB64, mimeType });
  }

  const hint = typeof body.hint === 'string' ? body.hint.trim().slice(0, 240) : undefined;
  const tz = c.env.TIMEZONE || 'America/Argentina/Buenos_Aires';
  const today = todayInTimezone(tz);
  const defaultCurrency = normalizeCurrency(c.env.DEFAULT_CURRENCY, 'ARS') ?? 'ARS';

  const [accounts, categories, tags] = await Promise.all([
    listAccountsWithBalances(c.env.DB),
    listCategories(c.env.DB),
    listTags(c.env.DB),
  ]);

  const { extractBatchFromImages } = await import('./gemini');
  const extraction = await extractBatchFromImages(c.env, {
    images: validImages,
    hint,
    accounts,
    categories,
    tags,
    today,
    defaultCurrency,
  });

  return c.json({ extraction });
});

app.patch('/api/transactions/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<Partial<TransactionInput>>();
  if (
    body.to_amount !== undefined &&
    body.to_amount !== null &&
    (typeof body.to_amount !== 'number' || !Number.isFinite(body.to_amount) || body.to_amount <= 0)
  ) {
    return c.json({ error: 'to_amount inválido' }, 400);
  }
  const updated = await updateTransaction(c.env.DB, id, body);
  if (!updated) {
    return c.json({ error: 'Movimiento no encontrado' }, 404);
  }
  return c.json({ transaction: updated });
});

app.delete('/api/transactions/:id', async (c) => {
  const id = c.req.param('id');
  const ok = await deleteTransaction(c.env.DB, id);
  if (!ok) {
    return c.json({ error: 'Movimiento no encontrado' }, 404);
  }
  return c.json({ ok: true });
});

app.get('/api/accounts', async (c) => {
  const accounts = await listAccountsWithBalances(c.env.DB);
  return c.json({ accounts });
});

app.post('/api/accounts', async (c) => {
  const body = await c.req.json<Partial<AccountInput>>();
  if (typeof body.name !== 'string' || !body.name.trim() || !body.type) {
    return c.json({ error: 'Nombre y tipo de cuenta son obligatorios' }, 400);
  }
  if (
    body.initial_balance !== undefined &&
    (typeof body.initial_balance !== 'number' || !Number.isFinite(body.initial_balance))
  ) {
    return c.json({ error: 'initial_balance debe ser numérico' }, 400);
  }
  if (
    body.due_day !== undefined &&
    body.due_day !== null &&
    (!Number.isInteger(body.due_day) || body.due_day < 1 || body.due_day > 31)
  ) {
    return c.json({ error: 'due_day debe ser un entero entre 1 y 31' }, 400);
  }
  if (
    body.closing_day !== undefined &&
    body.closing_day !== null &&
    (!Number.isInteger(body.closing_day) || body.closing_day < 1 || body.closing_day > 31)
  ) {
    return c.json({ error: 'closing_day debe ser un entero entre 1 y 31' }, 400);
  }
  const currency =
    body.currency !== undefined && body.currency !== null && body.currency.trim() !== ''
      ? normalizeCurrency(body.currency)
      : (normalizeCurrency(c.env.DEFAULT_CURRENCY, 'ARS') ?? 'ARS');
  if (!currency) {
    return c.json({ error: `Moneda inválida. Soportadas: ${SUPPORTED_CURRENCIES.join(', ')}` }, 400);
  }

  const account = await createAccount(c.env.DB, {
    id: body.id,
    name: body.name,
    type: body.type,
    currency,
    initial_balance: body.initial_balance,
    color: body.color,
    is_default: body.is_default,
    due_day: body.due_day ?? null,
    closing_day: body.closing_day ?? null,
  });
  const accounts = await listAccountsWithBalances(c.env.DB);
  return c.json({ account, accounts }, 201);
});

app.patch('/api/accounts/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<AccountPatch>();
  if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim())) {
    return c.json({ error: 'El nombre de la cuenta no puede quedar vacío' }, 400);
  }
  if (body.currency !== undefined && !normalizeCurrency(body.currency)) {
    return c.json({ error: `Moneda inválida. Soportadas: ${SUPPORTED_CURRENCIES.join(', ')}` }, 400);
  }
  if (
    body.initial_balance !== undefined &&
    (typeof body.initial_balance !== 'number' || !Number.isFinite(body.initial_balance))
  ) {
    return c.json({ error: 'initial_balance debe ser numérico' }, 400);
  }
  if (
    body.due_day !== undefined &&
    body.due_day !== null &&
    (!Number.isInteger(body.due_day) || body.due_day < 1 || body.due_day > 31)
  ) {
    return c.json({ error: 'due_day debe ser un entero entre 1 y 31' }, 400);
  }
  if (
    body.closing_day !== undefined &&
    body.closing_day !== null &&
    (!Number.isInteger(body.closing_day) || body.closing_day < 1 || body.closing_day > 31)
  ) {
    return c.json({ error: 'closing_day debe ser un entero entre 1 y 31' }, 400);
  }

  const updated = await updateAccount(c.env.DB, id, body);
  if (!updated) {
    return c.json({ error: 'Cuenta no encontrada' }, 404);
  }
  const accounts = await listAccountsWithBalances(c.env.DB);
  return c.json({ account: updated, accounts });
});

app.delete('/api/accounts/:id', async (c) => {
  const id = c.req.param('id');
  const ok = await deleteAccount(c.env.DB, id);
  if (!ok) {
    return c.json({ error: 'Cuenta no encontrada' }, 404);
  }
  const accounts = await listAccountsWithBalances(c.env.DB);
  return c.json({ ok: true, accounts });
});

app.post('/api/accounts/:id/reconcile', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<{ real_balance?: number; occurred_at?: string; description?: string }>();
  if (typeof body.real_balance !== 'number' || !Number.isFinite(body.real_balance)) {
    return c.json({ error: 'real_balance debe ser numérico' }, 400);
  }
  if (body.occurred_at !== undefined && (typeof body.occurred_at !== 'string' || !isValidIsoDate(body.occurred_at))) {
    return c.json({ error: 'Fecha inválida (formato esperado YYYY-MM-DD)' }, 400);
  }
  const tz = c.env.TIMEZONE || 'America/Argentina/Buenos_Aires';
  const result = await reconcileAccountBalance(
    c.env.DB,
    id,
    body.real_balance,
    body.occurred_at || todayInTimezone(tz),
    body.description
  );
  return c.json(result);
});

app.post('/api/cards/:id/pay-statement', async (c) => {
  const cardId = c.req.param('id');
  const body = await c.req.json<Partial<PayStatementInput>>();
  if (
    typeof body.statement_month !== 'string' ||
    !isValidYearMonth(body.statement_month.trim()) ||
    typeof body.amount !== 'number' ||
    !Number.isFinite(body.amount) ||
    body.amount < 0
  ) {
    return c.json({ error: 'Datos inválidos para pago de resumen' }, 400);
  }
  if (body.fees_amount !== undefined && body.fees_amount !== null) {
    if (typeof body.fees_amount !== 'number' || !Number.isFinite(body.fees_amount) || body.fees_amount < 0) {
      return c.json({ error: 'fees_amount inválido' }, 400);
    }
  }
  if (body.source_amount !== undefined && body.source_amount !== null) {
    if (
      typeof body.source_amount !== 'number' ||
      !Number.isFinite(body.source_amount) ||
      body.source_amount <= 0
    ) {
      return c.json({ error: 'source_amount inválido' }, 400);
    }
  }
  if (body.occurred_at !== undefined && (typeof body.occurred_at !== 'string' || !isValidIsoDate(body.occurred_at))) {
    return c.json({ error: 'Fecha inválida (formato esperado YYYY-MM-DD)' }, 400);
  }
  const fees = typeof body.fees_amount === 'number' && body.fees_amount > 0 ? body.fees_amount : 0;
  if (body.amount + fees <= 0) {
    return c.json({ error: 'El total a pagar debe ser mayor a 0' }, 400);
  }

  const tz = c.env.TIMEZONE || 'America/Argentina/Buenos_Aires';
  const result = await payCardStatement(c.env.DB, {
    card_account_id: cardId,
    statement_month: body.statement_month.trim(),
    from_account_id: body.from_account_id || '',
    amount: body.amount,
    source_amount: typeof body.source_amount === 'number' ? body.source_amount : undefined,
    fees_amount: fees,
    occurred_at: body.occurred_at || todayInTimezone(tz),
    description: body.description,
  });
  return c.json(result, 201);
});

app.get('/api/categories', async (c) => {
  const categories = await listCategories(c.env.DB);
  return c.json({ categories });
});

app.post('/api/categories', async (c) => {
  const body = await c.req.json<Partial<CategoryInput>>();
  if (typeof body.name !== 'string' || !body.name.trim()) {
    return c.json({ error: 'Nombre de categoría obligatorio' }, 400);
  }
  if (body.type !== undefined && !VALID_CATEGORY_TYPES.has(body.type)) {
    return c.json({ error: 'Tipo de categoría inválido' }, 400);
  }
  const category = await createCategory(c.env.DB, {
    id: body.id,
    name: body.name,
    icon: body.icon || '📦',
    type: body.type || 'expense',
    color: body.color || '#9E9E9E',
  });
  const categories = await listCategories(c.env.DB);
  return c.json({ category, categories }, 201);
});

app.patch('/api/categories/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<CategoryPatch>();
  if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim())) {
    return c.json({ error: 'Nombre de categoría inválido' }, 400);
  }
  if (body.type !== undefined && !VALID_CATEGORY_TYPES.has(body.type)) {
    return c.json({ error: 'Tipo de categoría inválido' }, 400);
  }
  const updated = await updateCategory(c.env.DB, id, body);
  if (!updated) {
    return c.json({ error: 'Categoría no encontrada' }, 404);
  }
  const categories = await listCategories(c.env.DB);
  return c.json({ category: updated, categories });
});

app.delete('/api/categories/:id', async (c) => {
  const id = c.req.param('id');
  const ok = await deleteCategory(c.env.DB, id);
  if (!ok) {
    return c.json({ error: 'Categoría no encontrada' }, 404);
  }
  const categories = await listCategories(c.env.DB);
  return c.json({ ok: true, categories });
});

app.get('/api/tags', async (c) => {
  const tags = await listTags(c.env.DB);
  return c.json({ tags });
});

app.post('/api/tags', async (c) => {
  const body = await c.req.json<{ name?: string; color?: string }>();
  if (typeof body.name !== 'string' || !body.name.trim() || !slugifyTag(body.name)) {
    return c.json({ error: 'Nombre de etiqueta inválido' }, 400);
  }
  const tag = await createTag(c.env.DB, body.name, body.color || '#71717a');
  return c.json({ tag }, 201);
});

app.patch('/api/tags/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<TagPatch>();
  if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim())) {
    return c.json({ error: 'Nombre de etiqueta inválido' }, 400);
  }
  const updated = await updateTag(c.env.DB, id, body);
  if (!updated) {
    return c.json({ error: 'Etiqueta no encontrada' }, 404);
  }
  const tags = await listTags(c.env.DB);
  return c.json({ tag: updated, tags });
});

app.delete('/api/tags/:id', async (c) => {
  const id = c.req.param('id');
  const ok = await deleteTag(c.env.DB, id);
  if (!ok) {
    return c.json({ error: 'Etiqueta no encontrada' }, 404);
  }
  const tags = await listTags(c.env.DB);
  return c.json({ ok: true, tags });
});

app.get('/api/recurring', async (c) => {
  const items = await listRecurringItems(c.env.DB);
  return c.json({ recurringItems: items });
});

app.post('/api/recurring', async (c) => {
  const body = await c.req.json<Partial<RecurringItemInput>>();
  if (
    typeof body.name !== 'string' ||
    !body.name.trim() ||
    typeof body.account_id !== 'string' ||
    !body.account_id.trim() ||
    typeof body.amount !== 'number' ||
    !Number.isFinite(body.amount) ||
    body.amount <= 0
  ) {
    return c.json({ error: 'Datos inválidos' }, 400);
  }
  if (
    body.day_of_month !== undefined &&
    body.day_of_month !== null &&
    (!Number.isInteger(body.day_of_month) || body.day_of_month < 1 || body.day_of_month > 31)
  ) {
    return c.json({ error: 'day_of_month debe ser un entero entre 1 y 31' }, 400);
  }
  if (body.currency !== undefined && body.currency !== null && body.currency.trim() !== '') {
    if (!normalizeCurrency(body.currency)) {
      return c.json({ error: `Moneda inválida. Soportadas: ${SUPPORTED_CURRENCIES.join(', ')}` }, 400);
    }
  }

  const tz = c.env.TIMEZONE || 'America/Argentina/Buenos_Aires';
  let startMonth: string | null;
  if (body.start_month === undefined) {
    startMonth = currentMonthInTimezone(tz);
  } else if (body.start_month === null || body.start_month.trim() === '') {
    startMonth = null;
  } else {
    const trimmed = body.start_month.trim();
    if (!isValidYearMonth(trimmed)) {
      return c.json({ error: 'start_month inválido (formato esperado YYYY-MM)' }, 400);
    }
    startMonth = trimmed;
  }

  const item = await createRecurringItem(c.env.DB, {
    name: body.name.trim(),
    type: body.type === 'income' ? 'income' : 'expense',
    amount: body.amount,
    currency: body.currency && body.currency.trim() ? body.currency : undefined,
    account_id: body.account_id.trim(),
    category_id: body.category_id ?? null,
    day_of_month: body.day_of_month ?? null,
    start_month: startMonth,
    active: body.active ?? 1,
  });
  return c.json({ recurringItem: item }, 201);
});

app.patch('/api/recurring/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<Partial<RecurringItemInput>>();
  if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim())) {
    return c.json({ error: 'El nombre es obligatorio' }, 400);
  }
  if (body.amount !== undefined && (typeof body.amount !== 'number' || !Number.isFinite(body.amount) || body.amount <= 0)) {
    return c.json({ error: 'El monto debe ser mayor a 0' }, 400);
  }
  if (
    body.day_of_month !== undefined &&
    body.day_of_month !== null &&
    (!Number.isInteger(body.day_of_month) || body.day_of_month < 1 || body.day_of_month > 31)
  ) {
    return c.json({ error: 'day_of_month debe ser un entero entre 1 y 31' }, 400);
  }
  if (
    body.start_month !== undefined &&
    body.start_month !== null &&
    body.start_month.trim() !== '' &&
    !isValidYearMonth(body.start_month.trim())
  ) {
    return c.json({ error: 'start_month inválido (formato esperado YYYY-MM)' }, 400);
  }

  const patch: Partial<RecurringItemInput> = { ...body };
  if (patch.account_id) {
    const targetAcc = await c.env.DB.prepare('SELECT * FROM accounts WHERE id = ?')
      .bind(patch.account_id)
      .first<Account>();
    if (!targetAcc) {
      return c.json({ error: 'La cuenta seleccionada no existe' }, 400);
    }
    patch.currency = targetAcc.currency;
  }

  const updated = await updateRecurringItem(c.env.DB, id, patch);
  if (!updated) {
    return c.json({ error: 'Gasto fijo no encontrado' }, 404);
  }
  return c.json({ recurringItem: updated });
});

app.delete('/api/recurring/:id', async (c) => {
  const id = c.req.param('id');
  const ok = await deleteRecurringItem(c.env.DB, id);
  if (!ok) {
    return c.json({ error: 'Gasto fijo no encontrado' }, 404);
  }
  return c.json({ ok: true });
});

app.get('/api/planned', async (c) => {
  const items = await listPlannedItems(c.env.DB);
  return c.json({ plannedItems: items });
});

app.get('/api/planned/:id/transactions', async (c) => {
  const id = c.req.param('id');
  const transactions = await listTransactionsForPlannedItem(c.env.DB, id);
  if (transactions === null) {
    return c.json({ error: 'Ítem planeado no encontrado' }, 404);
  }
  return c.json({ transactions });
});

app.post('/api/planned', async (c) => {
  const body = await c.req.json<Partial<PlannedItemInput>>();
  if (
    typeof body.name !== 'string' ||
    !body.name.trim() ||
    (body.type !== 'income' && body.type !== 'expense') ||
    typeof body.amount !== 'number' ||
    !Number.isFinite(body.amount) ||
    body.amount <= 0
  ) {
    return c.json({ error: 'Datos inválidos para ítem planeado' }, 400);
  }
  if (
    body.currency !== undefined &&
    body.currency !== null &&
    body.currency.trim() !== '' &&
    !normalizeCurrency(body.currency)
  ) {
    return c.json({ error: `Moneda inválida. Soportadas: ${SUPPORTED_CURRENCIES.join(', ')}` }, 400);
  }
  if (
    body.target_date !== undefined &&
    body.target_date !== null &&
    body.target_date.trim() !== '' &&
    !isValidIsoDate(body.target_date.trim())
  ) {
    return c.json({ error: 'target_date inválida (formato esperado YYYY-MM-DD)' }, 400);
  }

  const tz = c.env.TIMEZONE || 'America/Argentina/Buenos_Aires';
  const targetMonth =
    typeof body.target_month === 'string' && body.target_month.trim()
      ? body.target_month.trim()
      : body.target_date && body.target_date.trim()
        ? body.target_date.trim().slice(0, 7)
        : currentMonthInTimezone(tz);

  if (!isValidYearMonth(targetMonth)) {
    return c.json({ error: 'target_month inválido (formato esperado YYYY-MM)' }, 400);
  }

  const plannedItem = await createPlannedItem(c.env.DB, {
    name: body.name.trim(),
    type: body.type,
    amount: body.amount,
    currency: body.currency,
    target_month: targetMonth,
    target_date: body.target_date ?? null,
    account_id: body.account_id ?? null,
    category_id: body.category_id ?? null,
    enabled: body.enabled ?? 1,
    status: body.status ?? 'planned',
    notes: body.notes ?? null,
  });
  return c.json({ plannedItem }, 201);
});

app.patch('/api/planned/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<PlannedItemPatch>();
  if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim())) {
    return c.json({ error: 'El nombre es obligatorio' }, 400);
  }
  if (
    body.type !== undefined &&
    body.type !== 'income' &&
    body.type !== 'expense'
  ) {
    return c.json({ error: 'El tipo debe ser income o expense' }, 400);
  }
  if (
    body.amount !== undefined &&
    (typeof body.amount !== 'number' || !Number.isFinite(body.amount) || body.amount <= 0)
  ) {
    return c.json({ error: 'El monto debe ser mayor a 0' }, 400);
  }
  if (
    body.enabled !== undefined &&
    body.enabled !== 0 &&
    body.enabled !== 1
  ) {
    return c.json({ error: 'enabled debe ser 0 o 1' }, 400);
  }
  if (
    body.status !== undefined &&
    body.status !== 'planned' &&
    body.status !== 'completed'
  ) {
    return c.json({ error: 'status inválido (planned o completed)' }, 400);
  }

  const updated = await updatePlannedItem(c.env.DB, id, body);
  if (!updated) {
    return c.json({ error: 'Ítem planeado no encontrado' }, 404);
  }
  return c.json({ plannedItem: updated });
});

app.delete('/api/planned/:id', async (c) => {
  const id = c.req.param('id');
  const ok = await deletePlannedItem(c.env.DB, id);
  if (!ok) {
    return c.json({ error: 'Ítem planeado no encontrado' }, 404);
  }
  return c.json({ ok: true });
});

app.post('/api/planned/:id/realize', async (c) => {
  const id = c.req.param('id');
  let body: RealizePlannedItemInput = {};
  const contentLength = c.req.header('content-length');
  if (contentLength !== '0') {
    try {
      const parsed = await c.req.json<RealizePlannedItemInput>();
      if (parsed && typeof parsed === 'object') {
        body = parsed;
      }
    } catch {
      // Allow empty body on realize endpoint
      body = {};
    }
  }
  const tz = c.env.TIMEZONE || 'America/Argentina/Buenos_Aires';
  const result = await realizePlannedItem(c.env.DB, id, body, tz);
  if (!result) {
    return c.json({ error: 'Ítem planeado no encontrado' }, 404);
  }
  return c.json(result, 201);
});

app.get('/api/planned/:id/commitments', async (c) => {
  const id = c.req.param('id');
  const commitments = await listPlannedCommitments(c.env.DB, id);
  return c.json({ commitments });
});

app.post('/api/planned/:id/commitments', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<Partial<PlannedCommitmentInput>>();
  if (
    typeof body.label !== 'string' ||
    !body.label.trim() ||
    typeof body.amount !== 'number' ||
    !Number.isFinite(body.amount) ||
    body.amount <= 0 ||
    typeof body.due_date !== 'string' ||
    !isValidIsoDate(body.due_date.trim())
  ) {
    return c.json({ error: 'Datos inválidos para pago agendado' }, 400);
  }
  const commitment = await createPlannedCommitment(c.env.DB, id, {
    label: body.label.trim(),
    amount: body.amount,
    currency: body.currency,
    due_date: body.due_date.trim(),
  });
  if (!commitment) {
    return c.json({ error: 'Ítem planeado no encontrado' }, 404);
  }
  return c.json({ commitment }, 201);
});

app.patch('/api/planned/:id/commitments/:commitmentId', async (c) => {
  const id = c.req.param('id');
  const commitmentId = c.req.param('commitmentId');
  const body = await c.req.json<PlannedCommitmentPatch>();
  const updated = await updatePlannedCommitment(c.env.DB, id, commitmentId, body);
  if (!updated) {
    return c.json({ error: 'Pago agendado no encontrado' }, 404);
  }
  return c.json({ commitment: updated });
});

app.delete('/api/planned/:id/commitments/:commitmentId', async (c) => {
  const id = c.req.param('id');
  const commitmentId = c.req.param('commitmentId');
  const ok = await deletePlannedCommitment(c.env.DB, id, commitmentId);
  if (!ok) {
    return c.json({ error: 'Pago agendado no encontrado' }, 404);
  }
  return c.json({ ok: true });
});

app.post('/api/planned/:id/commitments/:commitmentId/realize', async (c) => {
  const id = c.req.param('id');
  const commitmentId = c.req.param('commitmentId');
  let body: RealizePlannedItemInput = {};
  const contentLength = c.req.header('content-length');
  if (contentLength !== '0') {
    try {
      const parsed = await c.req.json<RealizePlannedItemInput>();
      if (parsed && typeof parsed === 'object') {
        body = parsed;
      }
    } catch {
      body = {};
    }
  }
  const tz = c.env.TIMEZONE || 'America/Argentina/Buenos_Aires';
  const result = await realizePlannedCommitment(c.env.DB, id, commitmentId, body, tz);
  if (!result) {
    return c.json({ error: 'Pago agendado no encontrado' }, 404);
  }
  return c.json(result, 201);
});

app.get('/api/settings/planner', async (c) => {
  const plannerSettings = await getPlannerSettings(c.env.DB);
  return c.json({ plannerSettings });
});

app.put('/api/settings/planner', async (c) => {
  const body = await c.req.json<Partial<PlannerSettings>>();
  const plannerSettings = await savePlannerSettings(c.env.DB, body);
  return c.json({ plannerSettings });
});

app.get('/api/settings/fx', async (c) => {
  const refresh = c.req.query('refresh') === '1' || c.req.query('refresh') === 'true';
  const fx = await resolveFxSnapshot(c.env.DB, { forceRefresh: refresh });
  return c.json({ fx });
});

app.put('/api/settings/fx', async (c) => {
  const body = await c.req.json<FxSettingsPatch>();
  if (
    body.usd_source !== undefined ||
    body.usd_manual_rate !== undefined ||
    body.brl_manual_rate !== undefined
  ) {
    await saveFxConfig(c.env.DB, body);
  }
  const fx = await resolveFxSnapshot(c.env.DB, {
    forceRefresh: Boolean(body.refresh),
  });
  return c.json({ fx });
});

app.post('/api/alerts/cards/run', async (c) => {
  let body: { dryRun?: boolean; force?: boolean; today?: string; leadDays?: number } = {};
  const contentLength = c.req.header('content-length');
  if (contentLength !== '0') {
    try {
      const parsed = await c.req.json<typeof body>();
      if (parsed && typeof parsed === 'object') {
        body = parsed;
      }
    } catch {
      body = {};
    }
  }
  if (body.today !== undefined && (!body.today || !isValidIsoDate(body.today))) {
    return c.json({ error: 'today inválido (formato esperado YYYY-MM-DD)' }, 400);
  }
  if (
    body.leadDays !== undefined &&
    (!Number.isInteger(body.leadDays) || body.leadDays < 1 || body.leadDays > 31)
  ) {
    return c.json({ error: 'leadDays debe ser un entero entre 1 y 31' }, 400);
  }
  const result = await runScheduledCardDueAlerts(c.env, {
    today: body.today,
    leadDays: body.leadDays,
    dryRun: Boolean(body.dryRun),
    force: Boolean(body.force),
  });
  return c.json(result);
});

app.get('/api/projection', async (c) => {
  const tz = c.env.TIMEZONE || 'America/Argentina/Buenos_Aires';
  const startMonth =
    parseYearMonthParam(c.req.query('startMonth'), 'startMonth') ??
    addMonths(currentMonthInTimezone(tz), 1);
  const months = parseIntRangeParam(c.req.query('months'), 1, 12, 'months') ?? 3;
  const fx = await resolveFxSnapshot(c.env.DB);
  const projection = await getFutureProjection(
    c.env.DB,
    startMonth,
    months,
    normalizeCurrency(c.env.DEFAULT_CURRENCY, 'ARS') ?? 'ARS',
    fxSnapshotToRates(fx)
  );
  return c.json({ ...projection, fx });
});

app.get('/api/export.csv', async (c) => {
  const month = parseYearMonthParam(c.req.query('month'), 'month');
  const from = parseIsoDateParam(c.req.query('from'), 'from');
  const to = parseIsoDateParam(c.req.query('to'), 'to');
  if (from && to && from > to) {
    throw new ValidationError('Rango de fechas inválido: from no puede ser posterior a to');
  }

  const [txs, accounts, categories, plannedItems] = await Promise.all([
    listTransactions(c.env.DB, { month, from, to, limit: 2500 }),
    listAccountsWithBalances(c.env.DB),
    listCategories(c.env.DB),
    listPlannedItems(c.env.DB),
  ]);

  const accMap = new Map(accounts.map((a) => [a.id, a.name]));
  const catMap = new Map(categories.map((cat) => [cat.id, cat.name]));
  const planMap = new Map(plannedItems.map((p) => [p.id, p.name]));

  const csvEscape = (v: string | number | null | undefined) => {
    if (typeof v === 'number') {
      return Number.isFinite(v) ? String(v) : '0';
    }
    if (v === null || v === undefined) return '';
    const raw = String(v);
    const needsFormulaPrefix =
      /^[=+\-@\t\r]/.test(raw) || /^[=+\-@\t\r]/.test(raw.trimStart());
    const safe = needsFormulaPrefix ? `'${raw}` : raw;
    if (/[,"\n\r]/.test(safe)) {
      return `"${safe.replace(/"/g, '""')}"`;
    }
    return safe;
  };

  const header = [
    'Fecha',
    'Tipo',
    'Monto',
    'Moneda',
    'Cuenta',
    'Cuenta Destino',
    'Monto Recibido',
    'Categoría',
    'Descripción',
    'Etiquetas',
    'Plan',
    'Cuotas',
    'Mes Resumen',
    'Mes Contable',
    'Tercero',
    'Origen',
  ];
  const rows = txs.map((tx) => [
    tx.occurred_at,
    tx.type,
    tx.amount,
    tx.currency,
    accMap.get(tx.account_id) ?? tx.account_id,
    tx.to_account_id ? (accMap.get(tx.to_account_id) ?? tx.to_account_id) : '',
    tx.to_amount ?? '',
    tx.category_id ? (catMap.get(tx.category_id) ?? tx.category_id) : '',
    tx.description,
    tx.tags.join('|'),
    tx.planned_item_id ? (planMap.get(tx.planned_item_id) ?? tx.planned_item_id) : '',
    tx.installments_total ?? '',
    tx.statement_month ?? '',
    tx.budget_month ?? '',
    tx.third_party_name ?? '',
    tx.source,
  ]);

  const csv = '\uFEFF' + [header, ...rows].map((r) => r.map(csvEscape).join(',')).join('\n');
  const rawSuffix = from && to ? `-${from}_${to}` : month ? `-${month}` : '';
  const safeSuffix = rawSuffix.replace(/[^a-zA-Z0-9_-]/g, '');
  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="gasti-movimientos${safeSuffix}.csv"`,
    },
  });
});

app.all('*', (c) => {
  return c.env.ASSETS.fetch(c.req.raw);
});

export { app };

export default {
  fetch: app.fetch,
  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    ctx.waitUntil(runScheduledCardDueAlerts(env));
  },
};
