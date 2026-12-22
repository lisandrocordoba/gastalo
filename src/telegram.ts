import type {
  AccountWithBalance,
  BatchImageInput,
  BatchImageMimeType,
  Category,
  Env,
  OverdueCardAlert,
  PlannedItem,
  Tag,
  Transaction,
} from './types';
import {
  ConflictError,
  ValidationError,
  createAccount,
  createCategory,
  createRecurringItem,
  createSharedPurchase,
  createTag,
  createTransaction,
  deleteAccount,
  deleteCategory,
  deleteRecurringItem,
  deleteTag,
  deleteTransaction,
  getFutureProjection,
  getMonthSummary,
  getTransactionById,
  listAccountsWithBalances,
  listCategories,
  listPlannedItems,
  listPlannedLinkedTotals,
  listRecurringItems,
  listTags,
  listTransactions,
  loadCardAlertSnapshot,
  updateTransaction,
} from './db';
import { computeCardDueNotifications, formatCardDueOverviewHtml } from './cardAlerts';
import { fxSnapshotToRates, resolveFxSnapshot } from './fx';
import { answerFinancialQuery, extractBatchFromImages, parseMessageWithGemini } from './gemini';
import {
  MAX_TELEGRAM_BATCH_PHOTOS,
  addTelegramBatchPhoto,
  clearTelegramBatchSession,
  deleteTelegramBatchDraft,
  formatTelegramBatchPreviewHtml,
  getActiveTelegramBatch,
  getTelegramBatchDraft,
  listTelegramBatchPhotos,
  saveTelegramBatchDraft,
  startTelegramBatch,
  toggleTelegramBatchDraftItem,
  updateTelegramBatchHint,
  type TelegramBatchDraft,
} from './telegramBatch';
import {
  addMonths,
  arrayBufferToBase64,
  currentMonthInTimezone,
  defaultColorForAccountType,
  formatCurrency,
  isValidYearMonth,
  normalizeCurrency,
  todayInTimezone,
} from './utils';

const MAX_MEDIA_BYTES = 4 * 1024 * 1024;
const TELEGRAM_MAX_TEXT_LENGTH = 4096;

class MediaTooLargeError extends Error {
  constructor(message = 'El archivo supera el límite de 4 MB.') {
    super(message);
    this.name = 'MediaTooLargeError';
  }
}

export interface TelegramUser {
  id: number;
  first_name?: string;
}

export interface TelegramPhotoSize {
  file_id: string;
  file_size?: number;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: { id: number };
  text?: string;
  caption?: string;
  voice?: { file_id: string; mime_type?: string; file_size?: number };
  audio?: { file_id: string; mime_type?: string; file_size?: number };
  photo?: TelegramPhotoSize[];
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

interface InlineButton {
  text: string;
  callback_data?: string;
  web_app?: { url: string };
}

const TELEGRAM_CALLBACK_MAX_BYTES = 64;
const textEncoder = new TextEncoder();

function byteLen(s: string): number {
  return textEncoder.encode(s).length;
}

function closeUnclosedHtmlTags(html: string): string {
  const stack: Array<'b' | 'i'> = [];
  const tagRegex = /<\/?(b|i)>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(html)) !== null) {
    const tag = match[1] as 'b' | 'i';
    const isClose = match[0].startsWith('</');
    if (!isClose) {
      stack.push(tag);
    } else {
      const idx = stack.lastIndexOf(tag);
      if (idx !== -1) stack.splice(idx, 1);
    }
  }
  return stack
    .reverse()
    .map((t) => `</${t}>`)
    .join('');
}

function truncateTelegramHtml(text: string, maxLen = TELEGRAM_MAX_TEXT_LENGTH): string {
  if (text.length <= maxLen) return text;
  const suffix = '\n…';
  const budget = Math.max(0, maxLen - suffix.length - 16);
  const lines = text.split('\n');
  const kept: string[] = [];
  let len = 0;
  for (const line of lines) {
    const addLen = (kept.length > 0 ? 1 : 0) + line.length;
    if (len + addLen > budget) break;
    kept.push(line);
    len += addLen;
  }
  let head = kept.length > 0 ? kept.join('\n') : text.slice(0, budget);
  head = head.replace(/<[^>]*$/, '').replace(/&[a-zA-Z0-9#]*$/, '');
  const closing = closeUnclosedHtmlTags(head);
  const candidate = `${head}${closing}${suffix}`;
  return candidate.length <= maxLen ? candidate : candidate.slice(0, maxLen);
}

async function tgCall<T = unknown>(
  token: string,
  method: string,
  body?: Record<string, unknown>
): Promise<T> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json()) as { ok: boolean; result?: T; description?: string };
  if (!json.ok) {
    throw new Error(`Telegram API ${method} failed: ${json.description ?? res.status}`);
  }
  return json.result as T;
}

async function sendMessage(
  token: string,
  chatId: number,
  text: string,
  inlineKeyboard?: InlineButton[][]
): Promise<void> {
  await tgCall(token, 'sendMessage', {
    chat_id: chatId,
    text: truncateTelegramHtml(text),
    parse_mode: 'HTML',
    ...(inlineKeyboard ? { reply_markup: { inline_keyboard: inlineKeyboard } } : {}),
  });
}

async function sendChatAction(token: string, chatId: number, action = 'typing'): Promise<void> {
  await tgCall(token, 'sendChatAction', { chat_id: chatId, action }).catch(() => {});
}

async function editMessageText(
  token: string,
  chatId: number,
  messageId: number,
  text: string,
  inlineKeyboard?: InlineButton[][]
): Promise<void> {
  try {
    await tgCall(token, 'editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text: truncateTelegramHtml(text),
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: inlineKeyboard ?? [] },
    });
  } catch (err) {
    if (err instanceof Error && /message is not modified/i.test(err.message)) {
      return;
    }
    throw err;
  }
}

async function answerCallbackQuery(token: string, callbackId: string, text?: string): Promise<void> {
  await tgCall(token, 'answerCallbackQuery', {
    callback_query_id: callbackId,
    ...(text ? { text } : {}),
  });
}

async function downloadTelegramFile(
  token: string,
  fileId: string
): Promise<{ base64: string; filePath: string }> {
  const fileInfo = await tgCall<{ file_path: string; file_size?: number }>(token, 'getFile', {
    file_id: fileId,
  });
  if (fileInfo.file_size && fileInfo.file_size > MAX_MEDIA_BYTES) {
    throw new MediaTooLargeError();
  }
  const fileUrl = `https://api.telegram.org/file/bot${token}/${fileInfo.file_path}`;
  const res = await fetch(fileUrl);
  if (!res.ok) {
    throw new Error(`Failed to download Telegram file: ${res.status}`);
  }
  const contentLength = Number(res.headers.get('content-length') ?? 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_MEDIA_BYTES) {
    throw new MediaTooLargeError();
  }
  const buffer = await res.arrayBuffer();
  if (buffer.byteLength > MAX_MEDIA_BYTES) {
    throw new MediaTooLargeError();
  }
  return {
    base64: arrayBufferToBase64(buffer),
    filePath: fileInfo.file_path,
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function dashboardKeyboard(env: Env, label = '📊 Abrir Dashboard'): InlineButton[][] | undefined {
  return env.DASHBOARD_URL ? [[{ text: label, web_app: { url: env.DASHBOARD_URL } }]] : undefined;
}

function findSavingsAccount(
  accounts: AccountWithBalance[],
  excludeAccountId: string,
  currency?: string
): AccountWithBalance | undefined {
  const candidates = accounts.filter((a) => a.type === 'savings' && a.id !== excludeAccountId);
  if (candidates.length === 0) return undefined;
  if (currency) {
    const exact = candidates.find((a) => a.currency === currency);
    if (exact) return exact;
  }
  return candidates[0];
}

function mainTxKeyboard(
  tx: Transaction,
  accounts: AccountWithBalance[],
  options: { movedToReservas?: boolean; plannedItems?: PlannedItem[] } = {}
): InlineButton[][] {
  const row1: InlineButton[] = [{ text: '✅ OK', callback_data: `ok:${tx.id}` }];
  if (tx.type === 'expense' || tx.type === 'income') {
    row1.push({ text: '✏️ Categoría', callback_data: `catm:${tx.id}` });
  }

  const row2: InlineButton[] = [
    { text: '🔄 Cuenta', callback_data: `accm:${tx.id}` },
    { text: '🏷️ Etiquetas', callback_data: `tagm:${tx.id}` },
  ];

  const rows: InlineButton[][] = [row1, row2];

  if (tx.type === 'expense' || tx.type === 'income') {
    const hasMatchingPlan = Boolean(
      tx.planned_item_id ||
        (options.plannedItems ?? []).some((p) => p.status === 'planned' && p.type === tx.type)
    );
    if (hasMatchingPlan) {
      rows.push([
        {
          text: tx.planned_item_id ? '📌 Cambiar plan' : '📌 Asociar a plan',
          callback_data: `planm:${tx.id}`,
        },
      ]);
    }
  }

  const savingsAcc = findSavingsAccount(accounts, tx.account_id, tx.currency);
  if (tx.type === 'third_party_repayment' && savingsAcc && !options.movedToReservas) {
    rows.push([{ text: `🛡️ Pasar a ${savingsAcc.name}`, callback_data: `resv:${tx.id}` }]);
  }

  rows.push([{ text: '🗑️ Borrar', callback_data: `del:${tx.id}` }]);
  return rows;
}

function headerForType(type: Transaction['type']): string {
  switch (type) {
    case 'income':
      return '💚 <b>Ingreso registrado</b>';
    case 'transfer':
      return '🔁 <b>Transferencia registrada</b>';
    case 'investment':
      return '🪙 <b>Inversión registrada</b>';
    case 'third_party':
      return '🤝 <b>Gasto de tercero registrado</b>';
    case 'third_party_repayment':
      return '💸 <b>Reembolso de tercero registrado</b>';
    case 'adjustment':
      return '⚖️ <b>Ajuste de saldo registrado</b>';
    default:
      return '🧾 <b>Gasto registrado</b>';
  }
}

function formatTransactionMessage(
  tx: Transaction,
  accounts: AccountWithBalance[],
  categories: Category[],
  statusLine?: string,
  plannedItems: PlannedItem[] = []
): string {
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const planMap = new Map(plannedItems.map((p) => [p.id, p]));

  const fromAcc = accMap.get(tx.account_id)?.name ?? tx.account_id;
  const toAccObj = tx.to_account_id ? accMap.get(tx.to_account_id) : undefined;
  const toAcc = tx.to_account_id ? (toAccObj?.name ?? tx.to_account_id) : null;
  const cat = tx.category_id ? catMap.get(tx.category_id) : null;

  const lines = [
    headerForType(tx.type),
    `• <b>Monto:</b> ${formatCurrency(tx.amount, tx.currency)}`,
    `• <b>Descripción:</b> ${escapeHtml(tx.description)}`,
  ];

  if (tx.type === 'transfer' && toAcc) {
    lines.push(`• <b>Ruta:</b> ${escapeHtml(fromAcc)} → ${escapeHtml(toAcc)}`);
    if (toAccObj && tx.to_amount && tx.to_amount > 0 && toAccObj.currency !== tx.currency) {
      lines.push(`• <b>Acreditado:</b> ${formatCurrency(tx.to_amount, toAccObj.currency)}`);
    }
  } else {
    lines.push(`• <b>Cuenta:</b> ${escapeHtml(fromAcc)}`);
    if (cat) {
      lines.push(`• <b>Categoría:</b> ${escapeHtml(cat.icon)} ${escapeHtml(cat.name)}`);
    }
  }

  if (tx.third_party_name) {
    lines.push(`• <b>Tercero:</b> ${escapeHtml(tx.third_party_name)}`);
  }

  if (tx.installments_total && tx.installments_total > 1) {
    const perCuota = tx.amount / tx.installments_total;
    const fromMonth = tx.first_installment_month ? ` desde ${tx.first_installment_month}` : '';
    lines.push(
      `• <b>Cuotas:</b> ${tx.installments_total}x ${formatCurrency(perCuota, tx.currency)}${fromMonth}`
    );
  }

  if (tx.tags.length > 0) {
    lines.push(`• <b>Etiquetas:</b> ${tx.tags.map((t) => `#${escapeHtml(t)}`).join(' ')}`);
  }

  if (tx.planned_item_id) {
    const plan = planMap.get(tx.planned_item_id);
    lines.push(`• <b>Plan:</b> 📌 ${escapeHtml(plan?.name ?? tx.planned_item_id)}`);
  }

  lines.push(`• <b>Fecha:</b> ${tx.occurred_at}`);
  if (tx.statement_month) {
    lines.push(`• <b>Resumen:</b> ${tx.statement_month}`);
  }
  if (tx.budget_month && tx.budget_month !== tx.occurred_at.slice(0, 7)) {
    lines.push(`• <b>Mes contable:</b> ${tx.budget_month}`);
  }
  if (statusLine) {
    lines.push(`\n${statusLine}`);
  }
  return lines.join('\n');
}

function formatBalancesText(accounts: AccountWithBalance[], defaultCurrency = 'ARS'): string {
  const baseCur = normalizeCurrency(defaultCurrency, 'ARS') ?? 'ARS';
  if (accounts.length === 0) {
    return `🏦 <b>Sin cuentas configuradas</b>\n\nTodavía no creaste ninguna cuenta o tarjeta. Creá una escribiendo por ejemplo:\n<i>"Creá mi cuenta principal Billetera en ${baseCur}"</i>`;
  }

  const lines = ['🏦 <b>Saldos actuales</b>\n'];
  let liquidBase = 0;
  let savingsBase = 0;
  let debtBase = 0;
  const otherCurrencies: AccountWithBalance[] = [];

  for (const acc of accounts) {
    if (acc.currency !== baseCur) {
      otherCurrencies.push(acc);
      continue;
    }
    const emoji =
      acc.type === 'credit_card'
        ? '💳'
        : acc.type === 'savings'
          ? '🛡️'
          : acc.type === 'cash'
            ? '💵'
            : '🟦';
    const defaultBadge = acc.is_default ? ' ⭐' : '';
    const dueBadge =
      acc.type === 'credit_card' && acc.due_day ? ` <i>(vence día ${acc.due_day})</i>` : '';
    lines.push(
      `${emoji} <b>${escapeHtml(acc.name)}${defaultBadge}:</b> ${formatCurrency(acc.balance, acc.currency)}${dueBadge}`
    );
    if (acc.type === 'wallet' || acc.type === 'cash') liquidBase += acc.balance;
    else if (acc.type === 'savings') savingsBase += acc.balance;
    else if (acc.type === 'credit_card') debtBase += acc.balance;
  }

  lines.push('');
  lines.push(`💧 <b>Disponible (Cuentas + Efectivo):</b> ${formatCurrency(liquidBase, baseCur)}`);
  if (savingsBase !== 0 || accounts.some((a) => a.type === 'savings' && a.currency === baseCur)) {
    lines.push(`🛡️ <b>Reservas / Ahorros:</b> ${formatCurrency(savingsBase, baseCur)}`);
  }
  lines.push(
    `📊 <b>Patrimonio neto ${baseCur}:</b> ${formatCurrency(liquidBase + savingsBase + debtBase, baseCur)}`
  );

  if (otherCurrencies.length > 0) {
    lines.push('');
    for (const acc of otherCurrencies) {
      const emoji =
        acc.type === 'credit_card' ? '💳' : acc.type === 'savings' ? '🛡️' : '💵';
      const dueBadge =
        acc.type === 'credit_card' && acc.due_day ? ` <i>(vence día ${acc.due_day})</i>` : '';
      lines.push(
        `${emoji} <b>${escapeHtml(acc.name)}:</b> ${formatCurrency(acc.balance, acc.currency)}${dueBadge}`
      );
    }
  }

  return lines.join('\n');
}

function formatOverdueAlertsLines(alerts: OverdueCardAlert[]): string[] {
  if (alerts.length === 0) return [];
  const lines = ['\n🚨 <b>Resúmenes vencidos sin pagar:</b>'];
  for (const a of alerts) {
    const remaining = a.remaining_due ?? a.total_due;
    const partialBadge =
      a.status === 'partial' ? ` (parcial, total ${formatCurrency(a.total_due, a.currency)})` : '';
    lines.push(
      `• ${escapeHtml(a.account_name)} (${a.statement_month}): venció ${a.due_date} · ${formatCurrency(remaining, a.currency)}${partialBadge}`
    );
  }
  return lines;
}

function batchQueueKeyboard(chatId: number, photoCount: number): InlineButton[][] {
  const rows: InlineButton[][] = [];
  if (photoCount > 0) {
    rows.push([
      {
        text: `🧮 Analizar y sumar (${photoCount} ${photoCount === 1 ? 'foto' : 'fotos'})`,
        callback_data: `btan:${chatId}`,
      },
    ]);
  }
  rows.push([{ text: '❌ Cancelar lote', callback_data: 'btcx:active' }]);
  return rows;
}

function batchPreviewKeyboard(draft: TelegramBatchDraft): InlineButton[][] {
  const ex = draft.extraction;
  const rows: InlineButton[][] = [];
  if (ex.total_amount > 0 && ex.included_count > 0) {
    rows.push([
      {
        text: `✅ Guardar (${formatCurrency(ex.total_amount, ex.suggested_currency)})`,
        callback_data: `btok:${draft.id}`,
      },
    ]);
  }
  if (ex.items.length > 0) {
    rows.push([{ text: '✏️ Quitar / incluir ítems', callback_data: `btit:${draft.id}` }]);
  }
  rows.push([{ text: '❌ Cancelar', callback_data: `btcn:${draft.id}` }]);
  return rows;
}

function batchItemsToggleKeyboard(draft: TelegramBatchDraft): InlineButton[][] {
  const buttons: InlineButton[] = [];
  const limit = Math.min(draft.extraction.items.length, 30);
  for (let i = 0; i < limit; i++) {
    const it = draft.extraction.items[i];
    const mark = it.included ? '✅' : '⬜';
    buttons.push({
      text: `${mark} ${i + 1} · ${formatCurrency(it.amount, it.currency)}`,
      callback_data: `bttg:${draft.id}:${i}`,
    });
  }
  const rows: InlineButton[][] = [];
  for (let i = 0; i < buttons.length; i += 2) {
    rows.push(buttons.slice(i, i + 2));
  }
  rows.push([{ text: '⬅️ Volver al resumen', callback_data: `btbk:${draft.id}` }]);
  return rows;
}

function pickEligibleTelegramPhoto(photos: TelegramPhotoSize[]): TelegramPhotoSize | null {
  const eligible = photos.filter((p) => !p.file_size || p.file_size <= MAX_MEDIA_BYTES);
  return eligible.length > 0 ? eligible[eligible.length - 1] : null;
}

async function analyzeTelegramBatch(
  env: Env,
  chatId: number,
  editMessageId?: number
): Promise<void> {
  const [session, queuedPhotos] = await Promise.all([
    getActiveTelegramBatch(env.DB, chatId),
    listTelegramBatchPhotos(env.DB, chatId),
  ]);

  if (queuedPhotos.length === 0) {
    const emptyMsg =
      '📸 Todavía no enviaste capturas en este lote. Mandá entre 1 y 6 fotos o escribí <code>/cancelar</code>.';
    if (editMessageId) {
      await editMessageText(env.TELEGRAM_BOT_TOKEN, chatId, editMessageId, emptyMsg, batchQueueKeyboard(chatId, 0));
    } else {
      await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, emptyMsg, batchQueueKeyboard(chatId, 0));
    }
    return;
  }

  const [accounts, categories, tags] = await Promise.all([
    listAccountsWithBalances(env.DB),
    listCategories(env.DB),
    listTags(env.DB),
  ]);
  if (accounts.length === 0) {
    await clearTelegramBatchSession(env.DB, chatId);
    await sendMessage(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      '🏦 Primero creá al menos una cuenta para poder registrar el lote.'
    );
    return;
  }

  await sendChatAction(env.TELEGRAM_BOT_TOKEN, chatId, 'typing');
  if (editMessageId) {
    await editMessageText(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      editMessageId,
      `⏳ <i>Analizando ${queuedPhotos.length} ${queuedPhotos.length === 1 ? 'captura' : 'capturas'} con IA...</i>`
    );
  }

  const downloaded = await Promise.all(
    queuedPhotos.slice(0, MAX_TELEGRAM_BATCH_PHOTOS).map(async (p): Promise<BatchImageInput> => {
      const file = await downloadTelegramFile(env.TELEGRAM_BOT_TOKEN, p.file_id);
      const ext = file.filePath.split('.').pop()?.toLowerCase();
      const mimeType: BatchImageMimeType =
        ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      return { base64: file.base64, mimeType };
    })
  );

  const hintParts: string[] = [];
  if (session?.hint) hintParts.push(session.hint);
  for (const p of queuedPhotos) {
    if (p.caption && !hintParts.includes(p.caption)) {
      hintParts.push(p.caption);
    }
  }
  const combinedHint = hintParts.join(' · ').slice(0, 240) || undefined;

  const tz = env.TIMEZONE || 'America/Argentina/Buenos_Aires';
  const today = todayInTimezone(tz);
  const defaultCurrency = normalizeCurrency(env.DEFAULT_CURRENCY, 'ARS') ?? 'ARS';

  const extraction = await extractBatchFromImages(env, {
    images: downloaded,
    hint: combinedHint,
    accounts,
    categories,
    tags,
    today,
    defaultCurrency,
  });

  await clearTelegramBatchSession(env.DB, chatId);

  if (extraction.items.length === 0) {
    const noItemsMsg =
      '🤔 No detecté movimientos en las capturas enviadas. Probá con capturas más nítidas usando <code>/lote</code>.';
    if (editMessageId) {
      await editMessageText(env.TELEGRAM_BOT_TOKEN, chatId, editMessageId, noItemsMsg);
    } else {
      await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, noItemsMsg);
    }
    return;
  }

  const draft = await saveTelegramBatchDraft(env.DB, chatId, downloaded.length, extraction);
  const previewText = formatTelegramBatchPreviewHtml(draft, accounts, categories);
  const keyboard = batchPreviewKeyboard(draft);

  if (editMessageId) {
    await editMessageText(env.TELEGRAM_BOT_TOKEN, chatId, editMessageId, previewText, keyboard);
  } else {
    await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, previewText, keyboard);
  }
}

async function handleCommand(env: Env, chatId: number, command: string): Promise<void> {
  const tz = env.TIMEZONE || 'America/Argentina/Buenos_Aires';
  const defaultCurrency = normalizeCurrency(env.DEFAULT_CURRENCY, 'ARS') ?? 'ARS';
  const parts = command.trim().split(/\s+/);
  const cmd = parts[0].toLowerCase().replace(/@\w+$/, '');
  const arg = parts[1]?.trim() ?? '';

  if (cmd === '/lote' || cmd === '/sumar') {
    const hint = command.trim().replace(/^\/\S+\s*/, '').trim();
    await startTelegramBatch(env.DB, chatId, hint);
    const hintLine = hint ? `\n📝 <b>Pista:</b> ${escapeHtml(hint)}` : '';
    await sendMessage(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      `📸 <b>Modo lote activo</b>${hintLine}\n\nEnviá entre 1 y ${MAX_TELEGRAM_BATCH_PHOTOS} capturas (de a una o en álbum). Cuando termines, tocá <b>Analizar y sumar</b> o escribí <code>/listo</code>.`,
      batchQueueKeyboard(chatId, 0)
    );
    return;
  }

  if (cmd === '/listo' || cmd === '/analizar') {
    await analyzeTelegramBatch(env, chatId);
    return;
  }

  if (cmd === '/cancelar') {
    await clearTelegramBatchSession(env.DB, chatId);
    await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, '❌ Lote cancelado.');
    return;
  }

  if (cmd === '/start' || cmd === '/ayuda' || cmd === '/help') {
    const text = [
      '👋 <b>¡Hola! Soy tu asistente financiero personal.</b>',
      '',
      '<b>1. Configuración rápida y gastos fijos por chat:</b>',
      '• <i>"Creá mi cuenta principal Banco Nación en ARS"</i>',
      '• <i>"Agregá tarjeta de crédito Visa en pesos, cierra el 27 y vence el 9"</i>',
      '• <i>"Agregá gasto fijo en Visa USD: Hosting 5 USD, arranca en diciembre"</i>',
      '• <i>"Agregá la categoría Gimnasio"</i> · <i>"Creá la etiqueta #viaje"</i>',
      '',
      '<b>2. Cargá tus movimientos con texto, audio o foto:</b>',
      '• <b>Gastos y tags:</b> <i>"Café 3500 hormiga"</i>, <i>"Supermercado 45k"</i>',
      '• <b>Cuotas y compartidos:</b> <i>"Zapatillas 90k en 3 cuotas con Visa"</i>, <i>"Cena 40k mitad con Ana"</i>',
      '• <b>Transferencias / pagos TC multimoneda:</b> <i>"Pagué 6,69 USD de Visa USD con $10.350 desde Billetera"</i>',
      '• <b>Consultas (mes actual o pasado):</b> <i>"¿Cuánto gasté este mes?"</i>, <i>"¿Cómo me fue el mes pasado?"</i>',
      '',
      '<b>Comandos útiles:</b>',
      '/lote [pista] — Sumar múltiples capturas en 1 movimiento (alias /sumar)',
      '/cuentas — Ver y gestionar cuentas y tarjetas',
      '/fijos — Listar gastos fijos y suscripciones activas',
      '/resumen [YYYY-MM] — Resumen del mes actual o indicado',
      '/saldos — Saldos de todas tus cuentas y tarjetas',
      '/vencimientos — Vencimientos de tarjetas pendientes y próximos (alias /tarjetas)',
      '/futuro — Cuotas y gastos fijos próximos vs. reservas',
      '/ultimos — Últimos 5 movimientos',
      '',
      '⛔ <b>Qué NO hace el bot (usá el Dashboard):</b>',
      '• Editar o borrar movimientos viejos (solo botones del último registro)',
      '• Editar, pausar o borrar cuentas, tarjetas, categorías, etiquetas o fijos existentes',
      '• Conciliar saldos manualmente, desglosar sellos/intereses en pago TC o exportar CSV',
    ].join('\n');

    await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, text, dashboardKeyboard(env));
    return;
  }

  if (cmd === '/cuentas' || cmd === '/config') {
    const accounts = await listAccountsWithBalances(env.DB);
    const lines = [formatBalancesText(accounts, defaultCurrency)];
    lines.push(
      '\n⚙️ <b>Para crear por chat:</b>\n• <i>"Creá cuenta Billetera Digital en ARS"</i>\n• <i>"Agregá tarjeta Mastercard en USD, cierra el 27, vence el 9"</i>\n• <i>"Agregá gasto fijo en Billetera: Internet 35k"</i>\n• <i>"Creá categoría Mascotas"</i> o <i>"Creá etiqueta #viaje"</i>'
    );
    await sendMessage(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      lines.join('\n'),
      dashboardKeyboard(env, '⚙️ Configurar en Dashboard')
    );
    return;
  }

  if (cmd === '/fijos' || cmd === '/suscripciones') {
    const [items, accounts, categories] = await Promise.all([
      listRecurringItems(env.DB),
      listAccountsWithBalances(env.DB),
      listCategories(env.DB),
    ]);
    const accMap = new Map(accounts.map((a) => [a.id, a.name]));
    const catMap = new Map(categories.map((c) => [c.id, `${c.icon} ${c.name}`]));
    const active = items.filter((r) => r.active === 1);
    const pausedCount = items.length - active.length;

    const lines = ['🔁 <b>Gastos fijos y suscripciones</b>\n'];
    if (active.length === 0) {
      lines.push('No tenés gastos fijos activos configurados.');
    } else {
      for (const r of active) {
        const sign = r.type === 'income' ? '+' : '-';
        const accName = accMap.get(r.account_id) ?? r.account_id;
        const catLabel = r.category_id ? (catMap.get(r.category_id) ?? r.category_id) : 'Sin categoría';
        const extras: string[] = [accName, catLabel];
        if (r.start_month) extras.push(`desde ${r.start_month}`);
        if (r.day_of_month) extras.push(`día ${r.day_of_month}`);
        lines.push(
          `${sign} <b>${formatCurrency(r.amount, r.currency)}</b> — ${escapeHtml(r.name)}\n   <i>${escapeHtml(extras.join(' · '))}</i>`
        );
      }
    }
    if (pausedCount > 0) {
      lines.push(`\n⏸️ <i>Hay ${pausedCount} pausado(s) (editables en el Dashboard).</i>`);
    }
    lines.push(
      '\n💡 <i>Para agregar por chat: "Agregá gasto fijo en Visa USD: Hosting 5 USD, arranca en 2026-12"</i>'
    );
    await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, lines.join('\n'), dashboardKeyboard(env));
    return;
  }

  if (cmd === '/saldos') {
    const today = todayInTimezone(tz);
    const month = today.slice(0, 7);
    const summary = await getMonthSummary(env.DB, month, 'cash', today);
    const lines = [formatBalancesText(summary.accounts, defaultCurrency)];
    lines.push(...formatOverdueAlertsLines(summary.overdue_card_alerts));
    if (summary.third_party_by_person.length > 0) {
      lines.push('\n🤝 <b>Pendiente de terceros (te deben):</b>');
      for (const p of summary.third_party_by_person) {
        lines.push(`• ${escapeHtml(p.person)}: ${formatCurrency(p.pending, defaultCurrency)}`);
      }
    }
    await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, lines.join('\n'));
    return;
  }

  if (cmd === '/resumen' || cmd === '/mes') {
    const today = todayInTimezone(tz);
    if (arg && !isValidYearMonth(arg)) {
      await sendMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        '⚠️ Formato de mes inválido. Usá <code>/resumen YYYY-MM</code> (ej: <code>/resumen 2026-10</code>).'
      );
      return;
    }
    const month = arg || today.slice(0, 7);
    const fx = await resolveFxSnapshot(env.DB);
    const summary = await getMonthSummary(env.DB, month, 'cash', today, fxSnapshotToRates(fx));
    const lines = [
      `📅 <b>Resumen ${month}</b>\n`,
      `💚 <b>Ingresos:</b> ${formatCurrency(summary.income, defaultCurrency)}`,
      `💸 <b>Gastos consumo:</b> ${formatCurrency(summary.expense, defaultCurrency)}`,
    ];
    if (summary.card_purchases > 0) {
      const fxNote =
        summary.card_purchases_fx_ars > 0 && fx.usd_to_ars
          ? ` <i>(incl. ref. ${escapeHtml(fx.source_label)} ${formatCurrency(fx.usd_to_ars, 'ARS')})</i>`
          : '';
      lines.push(
        `💳 <b>Compras con TC:</b> ${formatCurrency(summary.card_purchases, defaultCurrency)}${fxNote}`
      );
    }
    if (summary.card_purchases_usd > 0) {
      lines.push(
        `💳 <b>Compras con TC (USD):</b> ${formatCurrency(summary.card_purchases_usd, 'USD')}`
      );
    }
    if (summary.card_purchases_brl > 0) {
      lines.push(
        `💳 <b>Compras con TC (BRL):</b> ${formatCurrency(summary.card_purchases_brl, 'BRL')}`
      );
    }
    if (summary.savings_total > 0) {
      const parts: string[] = [];
      if (summary.investment > 0) {
        parts.push(`Inv. ${formatCurrency(summary.investment, defaultCurrency)}`);
      }
      if (summary.usd_savings > 0) {
        parts.push(`USD ${formatCurrency(summary.usd_savings, defaultCurrency)}`);
      }
      const detail = parts.length > 0 ? ` <i>(${parts.join(' + ')})</i>` : '';
      lines.push(
        `🪙 <b>Ahorro / Inversión:</b> ${formatCurrency(summary.savings_total, defaultCurrency)}${detail}`
      );
    }
    const rateSuffix =
      summary.savings_rate !== null ? ` <i>(${summary.savings_rate}% de ingresos)</i>` : '';
    lines.push(
      `⚖️ <b>Capacidad de ahorro:</b> ${formatCurrency(summary.net, defaultCurrency)}${rateSuffix}`
    );
    if (summary.usd_expense > 0) {
      lines.push(`💵 <b>Gastos USD:</b> ${formatCurrency(summary.usd_expense, 'USD')}`);
    }
    if (summary.brl_expense > 0) {
      lines.push(`💵 <b>Gastos BRL:</b> ${formatCurrency(summary.brl_expense, 'BRL')}`);
    }

    lines.push(...formatOverdueAlertsLines(summary.overdue_card_alerts));

    if (summary.by_category.length > 0) {
      lines.push('\n<b>Top categorías:</b>');
      for (const c of summary.by_category.slice(0, 6)) {
        lines.push(
          `${escapeHtml(c.icon)} ${escapeHtml(c.name)}: ${formatCurrency(c.total, defaultCurrency)} (${c.percentage}%)`
        );
      }
    }

    if (summary.by_tag.length > 0) {
      lines.push('\n<b>Por etiqueta:</b>');
      for (const t of summary.by_tag.slice(0, 5)) {
        lines.push(
          `#${escapeHtml(t.name)}: ${formatCurrency(t.total, defaultCurrency)} (${t.percentage}%)`
        );
      }
    }

    if (summary.third_party_by_person.length > 0) {
      lines.push('\n🤝 <b>Pendiente de terceros:</b>');
      for (const p of summary.third_party_by_person) {
        lines.push(`• ${escapeHtml(p.person)}: ${formatCurrency(p.pending, defaultCurrency)}`);
      }
    }

    lines.push('\n' + formatBalancesText(summary.accounts, defaultCurrency));
    await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, lines.join('\n'));
    return;
  }

  if (cmd === '/futuro') {
    const nextMonth = addMonths(currentMonthInTimezone(tz), 1);
    const fx = await resolveFxSnapshot(env.DB);
    const proj = await getFutureProjection(
      env.DB,
      nextMonth,
      3,
      defaultCurrency,
      fxSnapshotToRates(fx)
    );
    const lines = ['🔮 <b>Proyección próximos 3 meses</b>\n'];
    const hasEstimatedFx = proj.months.some((m) => m.fx_estimated_ars > 0);
    if (hasEstimatedFx && fx.usd_to_ars) {
      lines.push(
        `💱 <i>Ref. USD (${escapeHtml(fx.source_label)}): ${formatCurrency(fx.usd_to_ars, 'ARS')}</i>\n`
      );
    }

    for (const m of proj.months) {
      const totalUsd =
        m.card_one_pay_usd_total_amount +
        m.recurring_usd_total_amount +
        m.installments_usd_total_amount;
      const totalBrl =
        m.card_one_pay_brl_total_amount +
        m.recurring_brl_total_amount +
        m.installments_brl_total_amount;
      const onePayPart =
        m.card_one_pay_total_amount > 0
          ? `1 pago TC ${formatCurrency(m.card_one_pay_total_amount, defaultCurrency)} + `
          : '';
      const usdPart =
        totalUsd > 0 ? ` + ${formatCurrency(totalUsd, 'USD')}` : '';
      const brlPart =
        totalBrl > 0 ? ` + ${formatCurrency(totalBrl, 'BRL')}` : '';
      lines.push(
        `📅 <b>${m.month}:</b> ${formatCurrency(m.total_committed, defaultCurrency)} <i>(${onePayPart}Cuotas ${formatCurrency(m.installments_total_amount, defaultCurrency)} + Fijos ${formatCurrency(m.recurring_total_amount, defaultCurrency)}${usdPart}${brlPart})</i>`
      );
      for (const charge of m.card_one_pay.slice(0, 5)) {
        lines.push(
          `   • ${escapeHtml(charge.description)} (1 pago TC): ${formatCurrency(charge.amount, charge.currency)}`
        );
      }
      for (const inst of m.installments.slice(0, 5)) {
        lines.push(
          `   • ${escapeHtml(inst.description)} (${inst.installment_number}/${inst.installments_total}): ${formatCurrency(inst.installment_amount, inst.currency)}`
        );
      }
    }

    lines.push('');
    lines.push(
      `🛡️ <b>Saldo en reservas/ahorros:</b> ${formatCurrency(proj.reservas_balance, defaultCurrency)}`
    );
    if (proj.next_month_coverage_delta >= 0) {
      lines.push(
        `✅ <b>Próximo mes cubierto</b> (sobran ${formatCurrency(proj.next_month_coverage_delta, defaultCurrency)})`
      );
    } else {
      lines.push(
        `⚠️ <b>Falta reservar para ${nextMonth}:</b> ${formatCurrency(Math.abs(proj.next_month_coverage_delta), defaultCurrency)}`
      );
    }

    await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, lines.join('\n'));
    return;
  }

  if (cmd === '/vencimientos' || cmd === '/tarjetas') {
    const today = todayInTimezone(tz);
    const snapshot = await loadCardAlertSnapshot(env.DB);
    const evaluation = computeCardDueNotifications(
      snapshot.accounts,
      snapshot.cardTransactions,
      snapshot.recurringItems,
      { today }
    );
    await sendMessage(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      formatCardDueOverviewHtml(evaluation),
      dashboardKeyboard(env, '💳 Abrir tarjetas')
    );
    return;
  }

  if (cmd === '/ultimos') {
    const [txs, accounts, categories, plannedItems] = await Promise.all([
      listTransactions(env.DB, { limit: 5 }),
      listAccountsWithBalances(env.DB),
      listCategories(env.DB),
      listPlannedItems(env.DB),
    ]);
    if (txs.length === 0) {
      await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, 'Todavía no hay movimientos cargados.');
      return;
    }
    const accMap = new Map(accounts.map((a) => [a.id, a.name]));
    const catMap = new Map(categories.map((c) => [c.id, `${c.icon} ${c.name}`]));
    const planMap = new Map(plannedItems.map((p) => [p.id, p.name]));

    const lines = ['🕒 <b>Últimos movimientos</b>\n'];
    for (const tx of txs) {
      const sign =
        tx.type === 'income' || tx.type === 'third_party_repayment'
          ? '+'
          : tx.type === 'transfer'
            ? '🔁'
            : tx.type === 'investment'
              ? '🪙'
              : '-';
      const label =
        tx.type === 'transfer'
          ? `${accMap.get(tx.account_id) ?? tx.account_id} → ${accMap.get(tx.to_account_id ?? '') ?? ''}`
          : `${catMap.get(tx.category_id ?? '') ?? tx.type} · ${accMap.get(tx.account_id) ?? tx.account_id}`;
      const tagStr = tx.tags.length > 0 ? ` · ${tx.tags.map((t) => `#${t}`).join(' ')}` : '';
      const planName = tx.planned_item_id ? planMap.get(tx.planned_item_id) : undefined;
      const planStr = planName ? ` · 📌 ${planName}` : '';
      lines.push(
        `${sign} <b>${formatCurrency(tx.amount, tx.currency)}</b> — ${escapeHtml(tx.description)}\n   <i>${tx.occurred_at} · ${escapeHtml(label)}${escapeHtml(tagStr)}${escapeHtml(planStr)}</i>`
      );
    }
    await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, lines.join('\n'));
  }
}

async function renderTagMenu(
  token: string,
  chatId: number,
  messageId: number,
  tx: Transaction,
  tags: Tag[]
): Promise<void> {
  const active = new Set(tx.tags);
  const buttons: InlineButton[] = [];
  for (let idx = 0; idx < tags.length; idx++) {
    const t = tags[idx];
    const direct = `tagt:${tx.id}:${t.id}`;
    const fallback = `tagi:${tx.id}:${idx}`;
    const callbackData = byteLen(direct) <= TELEGRAM_CALLBACK_MAX_BYTES ? direct : fallback;
    if (byteLen(callbackData) <= TELEGRAM_CALLBACK_MAX_BYTES) {
      buttons.push({
        text: `${active.has(t.id) ? '✅ ' : ''}#${t.name}`,
        callback_data: callbackData,
      });
    }
  }
  const rows: InlineButton[][] = [];
  for (let i = 0; i < buttons.length; i += 2) {
    rows.push(buttons.slice(i, i + 2));
  }
  rows.push([{ text: '⬅️ Volver', callback_data: `back:${tx.id}` }]);
  await editMessageText(
    token,
    chatId,
    messageId,
    '🏷️ <b>Tocá las etiquetas para activar/quitar:</b>',
    rows
  );
}

async function handleCallbackQuery(env: Env, cb: TelegramCallbackQuery): Promise<void> {
  const token = env.TELEGRAM_BOT_TOKEN;
  const data = cb.data ?? '';
  const msg = cb.message;
  if (!msg) {
    await answerCallbackQuery(token, cb.id);
    return;
  }

  const [action, txId, param] = data.split(':');
  if (!txId) {
    await answerCallbackQuery(token, cb.id);
    return;
  }

  if (action === 'btcx') {
    await clearTelegramBatchSession(env.DB, msg.chat.id);
    await editMessageText(token, msg.chat.id, msg.message_id, '❌ <i>Lote cancelado.</i>');
    await answerCallbackQuery(token, cb.id, 'Cancelado');
    return;
  }

  if (action === 'btan') {
    await answerCallbackQuery(token, cb.id, 'Analizando capturas...');
    await analyzeTelegramBatch(env, msg.chat.id, msg.message_id);
    return;
  }

  if (action === 'btcn') {
    await deleteTelegramBatchDraft(env.DB, txId);
    await editMessageText(token, msg.chat.id, msg.message_id, '❌ <i>Resumen descartado.</i>');
    await answerCallbackQuery(token, cb.id, 'Descartado');
    return;
  }

  if (action === 'btbk') {
    const draft = await getTelegramBatchDraft(env.DB, txId, msg.chat.id);
    if (!draft) {
      await answerCallbackQuery(token, cb.id, 'El borrador expiró');
      return;
    }
    const [accounts, categories] = await Promise.all([
      listAccountsWithBalances(env.DB),
      listCategories(env.DB),
    ]);
    await editMessageText(
      token,
      msg.chat.id,
      msg.message_id,
      formatTelegramBatchPreviewHtml(draft, accounts, categories),
      batchPreviewKeyboard(draft)
    );
    await answerCallbackQuery(token, cb.id);
    return;
  }

  if (action === 'btit') {
    const draft = await getTelegramBatchDraft(env.DB, txId, msg.chat.id);
    if (!draft) {
      await answerCallbackQuery(token, cb.id, 'El borrador expiró');
      return;
    }
    const ex = draft.extraction;
    await editMessageText(
      token,
      msg.chat.id,
      msg.message_id,
      `✏️ <b>Tocá un ítem para incluirlo o quitarlo</b>\n• <b>Total actual:</b> ${formatCurrency(ex.total_amount, ex.suggested_currency)} (${ex.included_count}/${ex.items.length})`,
      batchItemsToggleKeyboard(draft)
    );
    await answerCallbackQuery(token, cb.id);
    return;
  }

  if (action === 'bttg' && param !== undefined) {
    const idx = Number(param);
    const updated = Number.isInteger(idx)
      ? await toggleTelegramBatchDraftItem(env.DB, txId, msg.chat.id, idx)
      : null;
    if (!updated) {
      await answerCallbackQuery(token, cb.id, 'El borrador expiró');
      return;
    }
    const ex = updated.extraction;
    await editMessageText(
      token,
      msg.chat.id,
      msg.message_id,
      `✏️ <b>Tocá un ítem para incluirlo o quitarlo</b>\n• <b>Total actual:</b> ${formatCurrency(ex.total_amount, ex.suggested_currency)} (${ex.included_count}/${ex.items.length})`,
      batchItemsToggleKeyboard(updated)
    );
    await answerCallbackQuery(
      token,
      cb.id,
      `Total: ${formatCurrency(ex.total_amount, ex.suggested_currency)}`
    );
    return;
  }

  if (action === 'btok') {
    const draft = await getTelegramBatchDraft(env.DB, txId, msg.chat.id);
    if (!draft) {
      await answerCallbackQuery(token, cb.id, 'El borrador expiró');
      return;
    }
    const ex = draft.extraction;
    if (ex.total_amount <= 0 || ex.included_count === 0) {
      await answerCallbackQuery(token, cb.id, 'No hay ítems seleccionados');
      return;
    }
    const [accounts, categories] = await Promise.all([
      listAccountsWithBalances(env.DB),
      listCategories(env.DB),
    ]);
    const accountId =
      ex.suggested_account_id && accounts.some((a) => a.id === ex.suggested_account_id)
        ? ex.suggested_account_id
        : accounts[0]?.id;
    if (!accountId) {
      await answerCallbackQuery(token, cb.id, 'No hay cuentas configuradas');
      return;
    }
    const chosenAcc = accounts.find((a) => a.id === accountId)!;
    const includedSummary = ex.items
      .filter((it) => it.included)
      .map((it) => `${it.date ?? ''} ${it.merchant} ${it.amount}`)
      .join(' | ')
      .slice(0, 600);
    const created = await createTransaction(env.DB, {
      type: ex.suggested_type,
      amount: ex.total_amount,
      currency: chosenAcc.currency,
      account_id: accountId,
      category_id: ex.suggested_category_id,
      description: `${ex.suggested_description} (${ex.included_count} movs.)`.slice(0, 140),
      occurred_at: ex.suggested_occurred_at,
      source: 'telegram_batch',
      raw_input: includedSummary || null,
      tags: ex.suggested_tags,
    });
    await deleteTelegramBatchDraft(env.DB, txId);
    const [updatedAccounts, plannedItems] = await Promise.all([
      listAccountsWithBalances(env.DB),
      listPlannedItems(env.DB),
    ]);
    await editMessageText(
      token,
      msg.chat.id,
      msg.message_id,
      formatTransactionMessage(
        created,
        updatedAccounts,
        categories,
        `🧮 <i>Agrupado desde ${draft.photo_count} ${draft.photo_count === 1 ? 'captura' : 'capturas'} (${ex.included_count} ítems)</i>`,
        plannedItems
      ),
      mainTxKeyboard(created, updatedAccounts, { plannedItems })
    );
    await answerCallbackQuery(token, cb.id, 'Movimiento guardado');
    return;
  }

  if (action === 'ok') {
    const [tx, accounts, categories, plannedItems] = await Promise.all([
      getTransactionById(env.DB, txId),
      listAccountsWithBalances(env.DB),
      listCategories(env.DB),
      listPlannedItems(env.DB),
    ]);
    if (tx) {
      await editMessageText(
        token,
        msg.chat.id,
        msg.message_id,
        formatTransactionMessage(tx, accounts, categories, '✅ <i>Confirmado</i>', plannedItems)
      );
    }
    await answerCallbackQuery(token, cb.id, 'Confirmado');
    return;
  }

  if (action === 'del') {
    const deleted = await deleteTransaction(env.DB, txId);
    await editMessageText(
      token,
      msg.chat.id,
      msg.message_id,
      deleted ? '🗑️ <i>Movimiento eliminado.</i>' : '⚠️ <i>El movimiento ya no existe.</i>'
    );
    await answerCallbackQuery(token, cb.id, deleted ? 'Eliminado' : 'No encontrado');
    return;
  }

  if (action === 'catm') {
    const [tx, categories] = await Promise.all([
      getTransactionById(env.DB, txId),
      listCategories(env.DB),
    ]);
    if (!tx) {
      await answerCallbackQuery(token, cb.id, 'Movimiento no encontrado');
      return;
    }
    const buttons: InlineButton[] = [];
    for (let idx = 0; idx < categories.length; idx++) {
      const c = categories[idx];
      const matchesType =
        tx.type === 'income'
          ? c.type === 'income' || c.type === 'both'
          : c.type === 'expense' || c.type === 'both';
      if (!matchesType) continue;
      const direct = `cat:${txId}:${c.id}`;
      const fallback = `cati:${txId}:${idx}`;
      const callbackData = byteLen(direct) <= TELEGRAM_CALLBACK_MAX_BYTES ? direct : fallback;
      if (byteLen(callbackData) <= TELEGRAM_CALLBACK_MAX_BYTES) {
        buttons.push({
          text: `${c.icon} ${c.name}`,
          callback_data: callbackData,
        });
      }
    }
    const rows: InlineButton[][] = [];
    for (let i = 0; i < buttons.length; i += 2) {
      rows.push(buttons.slice(i, i + 2));
    }
    rows.push([{ text: '⬅️ Volver', callback_data: `back:${txId}` }]);

    await editMessageText(token, msg.chat.id, msg.message_id, '📂 <b>Elegí la nueva categoría:</b>', rows);
    await answerCallbackQuery(token, cb.id);
    return;
  }

  if (action === 'accm') {
    const [tx, accounts] = await Promise.all([
      getTransactionById(env.DB, txId),
      listAccountsWithBalances(env.DB),
    ]);
    if (!tx) {
      await answerCallbackQuery(token, cb.id, 'Movimiento no encontrado');
      return;
    }
    const disallowsCard =
      tx.type === 'income' || tx.type === 'transfer' || tx.type === 'investment';
    const rows: InlineButton[][] = [];
    for (let idx = 0; idx < accounts.length; idx++) {
      const a = accounts[idx];
      if (disallowsCard && a.type === 'credit_card') continue;
      if (tx.type === 'transfer' && a.id === tx.to_account_id) continue;
      const direct = `acc:${txId}:${a.id}`;
      const fallback = `acci:${txId}:${idx}`;
      const callbackData = byteLen(direct) <= TELEGRAM_CALLBACK_MAX_BYTES ? direct : fallback;
      if (byteLen(callbackData) <= TELEGRAM_CALLBACK_MAX_BYTES) {
        rows.push([{ text: `${a.name} (${a.currency})`, callback_data: callbackData }]);
      }
    }
    rows.push([{ text: '⬅️ Volver', callback_data: `back:${txId}` }]);
    await editMessageText(token, msg.chat.id, msg.message_id, '🏦 <b>Elegí la cuenta:</b>', rows);
    await answerCallbackQuery(token, cb.id);
    return;
  }

  if (action === 'tagm') {
    const [tx, tags] = await Promise.all([getTransactionById(env.DB, txId), listTags(env.DB)]);
    if (!tx) {
      await answerCallbackQuery(token, cb.id, 'Movimiento no encontrado');
      return;
    }
    await renderTagMenu(token, msg.chat.id, msg.message_id, tx, tags);
    await answerCallbackQuery(token, cb.id);
    return;
  }

  if ((action === 'tagt' || action === 'tagi') && param !== undefined && param !== '') {
    const [tx, tags] = await Promise.all([getTransactionById(env.DB, txId), listTags(env.DB)]);
    if (!tx) {
      await answerCallbackQuery(token, cb.id, 'Movimiento no encontrado');
      return;
    }
    let targetTagId: string | null = null;
    if (action === 'tagi') {
      const idx = Number(param);
      if (Number.isInteger(idx) && idx >= 0 && idx < tags.length) {
        targetTagId = tags[idx].id;
      }
    } else if (tags.some((t) => t.id === param)) {
      targetTagId = param;
    }
    if (!targetTagId) {
      await answerCallbackQuery(token, cb.id, 'Etiqueta no encontrada');
      return;
    }
    const hadTag = tx.tags.includes(targetTagId);
    const nextTags = hadTag ? tx.tags.filter((t) => t !== targetTagId) : [...tx.tags, targetTagId];
    const updated = await updateTransaction(env.DB, txId, { tags: nextTags });
    if (updated) {
      await renderTagMenu(token, msg.chat.id, msg.message_id, updated, tags);
    }
    await answerCallbackQuery(token, cb.id, hadTag ? 'Etiqueta quitada' : 'Etiqueta agregada');
    return;
  }

  if (action === 'delacc') {
    try {
      const deleted = await deleteAccount(env.DB, txId);
      await editMessageText(
        token,
        msg.chat.id,
        msg.message_id,
        deleted ? '🗑️ <i>Cuenta eliminada.</i>' : '⚠️ <i>La cuenta ya no existe.</i>'
      );
      await answerCallbackQuery(token, cb.id, deleted ? 'Eliminada' : 'No encontrada');
    } catch (err) {
      const msgErr = err instanceof ConflictError ? err.message : 'No se pudo eliminar la cuenta';
      await answerCallbackQuery(token, cb.id, msgErr.slice(0, 180));
    }
    return;
  }

  if (action === 'delcat') {
    try {
      const deleted = await deleteCategory(env.DB, txId);
      await editMessageText(
        token,
        msg.chat.id,
        msg.message_id,
        deleted ? '🗑️ <i>Categoría eliminada.</i>' : '⚠️ <i>La categoría ya no existe.</i>'
      );
      await answerCallbackQuery(token, cb.id, deleted ? 'Eliminada' : 'No encontrada');
    } catch (err) {
      const msgErr = err instanceof ConflictError ? err.message : 'No se pudo eliminar la categoría';
      await answerCallbackQuery(token, cb.id, msgErr.slice(0, 180));
    }
    return;
  }

  if (action === 'deltag') {
    const deleted = await deleteTag(env.DB, txId);
    await editMessageText(
      token,
      msg.chat.id,
      msg.message_id,
      deleted ? '🗑️ <i>Etiqueta eliminada.</i>' : '⚠️ <i>La etiqueta ya no existe.</i>'
    );
    await answerCallbackQuery(token, cb.id, deleted ? 'Eliminada' : 'No encontrada');
    return;
  }

  if (action === 'delrec') {
    const deleted = await deleteRecurringItem(env.DB, txId);
    await editMessageText(
      token,
      msg.chat.id,
      msg.message_id,
      deleted ? '🗑️ <i>Gasto fijo eliminado.</i>' : '⚠️ <i>El gasto fijo ya no existe.</i>'
    );
    await answerCallbackQuery(token, cb.id, deleted ? 'Eliminado' : 'No encontrado');
    return;
  }

  if (action === 'resv') {
    const [tx, accounts, categories] = await Promise.all([
      getTransactionById(env.DB, txId),
      listAccountsWithBalances(env.DB),
      listCategories(env.DB),
    ]);
    if (!tx) {
      await answerCallbackQuery(token, cb.id, 'Movimiento no encontrado');
      return;
    }
    const savingsAcc = findSavingsAccount(accounts, tx.account_id, tx.currency);
    if (!savingsAcc) {
      await answerCallbackQuery(token, cb.id, 'No hay una cuenta de reservas/ahorro configurada');
      return;
    }
    const tz = env.TIMEZONE || 'America/Argentina/Buenos_Aires';
    await createTransaction(env.DB, {
      type: 'transfer',
      amount: tx.amount,
      currency: tx.currency,
      account_id: tx.account_id,
      to_account_id: savingsAcc.id,
      description: `Reserva (${tx.description})`,
      occurred_at: todayInTimezone(tz),
      source: 'telegram_button',
    });
    await editMessageText(
      token,
      msg.chat.id,
      msg.message_id,
      formatTransactionMessage(
        tx,
        accounts,
        categories,
        `🛡️ <i>Pasado a ${escapeHtml(savingsAcc.name)}</i>`
      ),
      mainTxKeyboard(tx, accounts, { movedToReservas: true })
    );
    await answerCallbackQuery(token, cb.id, `Pasado a ${savingsAcc.name}`);
    return;
  }

  if (action === 'planm') {
    const [tx, plannedItems] = await Promise.all([
      getTransactionById(env.DB, txId),
      listPlannedItems(env.DB),
    ]);
    if (!tx) {
      await answerCallbackQuery(token, cb.id, 'Movimiento no encontrado');
      return;
    }
    const candidates = plannedItems.filter(
      (p) => p.type === tx.type && (p.status === 'planned' || p.id === tx.planned_item_id)
    );
    const rows: InlineButton[][] = [];
    for (let idx = 0; idx < candidates.length; idx++) {
      const p = candidates[idx];
      const prefix = tx.planned_item_id === p.id ? '✅ ' : '📌 ';
      const direct = `plan:${txId}:${p.id}`;
      const fallback = `plani:${txId}:${idx}`;
      const callbackData = byteLen(direct) <= TELEGRAM_CALLBACK_MAX_BYTES ? direct : fallback;
      if (byteLen(callbackData) <= TELEGRAM_CALLBACK_MAX_BYTES) {
        rows.push([{ text: `${prefix}${p.name} (${p.target_month})`, callback_data: callbackData }]);
      }
    }
    if (tx.planned_item_id) {
      rows.push([{ text: '❌ Quitar del plan', callback_data: `plan:${txId}:none` }]);
    }
    rows.push([{ text: '⬅️ Volver', callback_data: `back:${txId}` }]);
    await editMessageText(
      token,
      msg.chat.id,
      msg.message_id,
      '📌 <b>Asociar movimiento a un plan / presupuesto:</b>',
      rows
    );
    await answerCallbackQuery(token, cb.id);
    return;
  }

  if ((action === 'plan' || action === 'plani') && param !== undefined && param !== '') {
    const [currentTx, plannedItems] = await Promise.all([
      getTransactionById(env.DB, txId),
      listPlannedItems(env.DB),
    ]);
    if (!currentTx) {
      await answerCallbackQuery(token, cb.id, 'Movimiento no encontrado');
      return;
    }
    if (param === 'none') {
      await updateTransaction(env.DB, txId, { planned_item_id: null });
    } else {
      const candidates = plannedItems.filter(
        (p) =>
          p.type === currentTx.type &&
          (p.status === 'planned' || p.id === currentTx.planned_item_id)
      );
      let targetPlan: PlannedItem | undefined;
      if (action === 'plani') {
        const idx = Number(param);
        if (Number.isInteger(idx) && idx >= 0 && idx < candidates.length) {
          targetPlan = candidates[idx];
        }
      } else {
        targetPlan = candidates.find((p) => p.id === param);
      }
      if (!targetPlan) {
        await answerCallbackQuery(token, cb.id, 'Plan no encontrado o incompatible');
        return;
      }
      await updateTransaction(env.DB, txId, { planned_item_id: targetPlan.id });
    }
  } else if ((action === 'cat' || action === 'cati') && param !== undefined && param !== '') {
    const allCats = await listCategories(env.DB);
    let targetCat: Category | undefined;
    if (action === 'cati') {
      const idx = Number(param);
      if (Number.isInteger(idx) && idx >= 0 && idx < allCats.length) {
        targetCat = allCats[idx];
      }
    } else {
      targetCat = allCats.find((c) => c.id === param);
    }
    if (!targetCat) {
      await answerCallbackQuery(token, cb.id, 'Categoría no encontrada');
      return;
    }
    try {
      await updateTransaction(env.DB, txId, { category_id: targetCat.id });
    } catch (err) {
      if (err instanceof ValidationError) {
        await answerCallbackQuery(token, cb.id, err.message.slice(0, 180));
        return;
      }
      throw err;
    }
  } else if ((action === 'acc' || action === 'acci') && param !== undefined && param !== '') {
    const [currentTx, accList] = await Promise.all([
      getTransactionById(env.DB, txId),
      listAccountsWithBalances(env.DB),
    ]);
    if (!currentTx) {
      await answerCallbackQuery(token, cb.id, 'Movimiento no encontrado');
      return;
    }
    let targetAcc: AccountWithBalance | undefined;
    if (action === 'acci') {
      const idx = Number(param);
      if (Number.isInteger(idx) && idx >= 0 && idx < accList.length) {
        targetAcc = accList[idx];
      }
    } else {
      targetAcc = accList.find((a) => a.id === param);
    }
    if (!targetAcc) {
      await answerCallbackQuery(token, cb.id, 'Cuenta no encontrada');
      return;
    }
    if (
      (currentTx.type === 'income' ||
        currentTx.type === 'transfer' ||
        currentTx.type === 'investment') &&
      targetAcc.type === 'credit_card'
    ) {
      await answerCallbackQuery(token, cb.id, 'No podés asignar una tarjeta a este movimiento');
      return;
    }
    if (currentTx.type === 'transfer') {
      const toAcc = currentTx.to_account_id
        ? accList.find((a) => a.id === currentTx.to_account_id)
        : undefined;
      if (targetAcc.id === currentTx.to_account_id || targetAcc.currency !== toAcc?.currency) {
        await answerCallbackQuery(token, cb.id, 'Cuenta incompatible para transferencia');
        return;
      }
    }
    try {
      await updateTransaction(env.DB, txId, {
        account_id: targetAcc.id,
        currency: targetAcc.currency,
      });
    } catch (err) {
      if (err instanceof ValidationError) {
        await answerCallbackQuery(token, cb.id, err.message.slice(0, 180));
        return;
      }
      throw err;
    }
  }

  const [tx, accounts, categories, plannedItems] = await Promise.all([
    getTransactionById(env.DB, txId),
    listAccountsWithBalances(env.DB),
    listCategories(env.DB),
    listPlannedItems(env.DB),
  ]);
  if (!tx) {
    await answerCallbackQuery(token, cb.id, 'Movimiento no encontrado');
    return;
  }
  await editMessageText(
    token,
    msg.chat.id,
    msg.message_id,
    formatTransactionMessage(tx, accounts, categories, undefined, plannedItems),
    mainTxKeyboard(tx, accounts, { plannedItems })
  );
  await answerCallbackQuery(token, cb.id, action === 'back' ? undefined : 'Actualizado');
}

export async function handleTelegramUpdate(env: Env, update: TelegramUpdate): Promise<void> {
  const allowedId = Number(env.ALLOWED_TELEGRAM_USER_ID);
  if (!Number.isSafeInteger(allowedId) || allowedId <= 0) return;

  try {
    if (update.callback_query) {
      const cb = update.callback_query;
      if (cb.from.id !== allowedId || cb.message?.chat.id !== allowedId) return;
      await handleCallbackQuery(env, cb);
      return;
    }

    const message = update.message;
    if (!message || !message.from) return;
    if (message.from.id !== allowedId || message.chat.id !== allowedId) return;

    const chatId = message.chat.id;
    const text = message.text?.trim() ?? message.caption?.trim() ?? '';

    if (text.startsWith('/')) {
      const cmdToken = text.split(/\s+/)[0].toLowerCase().replace(/@\w+$/, '');
      if ((cmdToken === '/lote' || cmdToken === '/sumar') && message.photo && message.photo.length > 0) {
        const largest = pickEligibleTelegramPhoto(message.photo);
        if (!largest) {
          await sendMessage(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            '⚠️ La imagen supera el límite de 4 MB. Probá enviando una foto más liviana.'
          );
          return;
        }
        const hint = text.replace(/^\/\S+\s*/, '').trim();
        await startTelegramBatch(env.DB, chatId, hint);
        const { count } = await addTelegramBatchPhoto(env.DB, chatId, {
          message_id: message.message_id,
          file_id: largest.file_id,
          caption: hint || undefined,
        });
        await sendMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          `📸 Captura ${count}/${MAX_TELEGRAM_BATCH_PHOTOS} agregada al lote. Mandá más fotos o tocá <b>Analizar y sumar</b>.`,
          batchQueueKeyboard(chatId, count)
        );
        return;
      }
      await handleCommand(env, chatId, text);
      return;
    }

    const activeBatch = await getActiveTelegramBatch(env.DB, chatId);
    if (activeBatch) {
      if (message.photo && message.photo.length > 0) {
        const largest = pickEligibleTelegramPhoto(message.photo);
        if (!largest) {
          await sendMessage(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            '⚠️ La imagen supera el límite de 4 MB. Probá enviando una foto más liviana.'
          );
          return;
        }
        const res = await addTelegramBatchPhoto(env.DB, chatId, {
          message_id: message.message_id,
          file_id: largest.file_id,
          caption: message.caption?.trim() || undefined,
        });
        if (res.limitReached) {
          await sendMessage(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            `⚠️ Ya alcanzaste el máximo de ${MAX_TELEGRAM_BATCH_PHOTOS} capturas en el lote. Tocá <b>Analizar y sumar</b> para procesarlas.`,
            batchQueueKeyboard(chatId, res.count)
          );
          return;
        }
        await sendMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          `📸 Captura ${res.count}/${MAX_TELEGRAM_BATCH_PHOTOS} agregada al lote.`,
          batchQueueKeyboard(chatId, res.count)
        );
        return;
      }
      if (text && !message.voice && !message.audio) {
        await updateTelegramBatchHint(env.DB, chatId, text);
        const photos = await listTelegramBatchPhotos(env.DB, chatId);
        await sendMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          `📝 Pista del lote actualizada: <i>${escapeHtml(text)}</i> (${photos.length} ${photos.length === 1 ? 'foto' : 'fotos'} en cola).`,
          batchQueueKeyboard(chatId, photos.length)
        );
        return;
      }
    }

    if (message.message_id) {
      const existing = await env.DB.prepare(
        'SELECT id FROM transactions WHERE telegram_message_id = ? LIMIT 1'
      )
        .bind(message.message_id)
        .first<{ id: string }>();
      if (existing) {
        return;
      }
    }

    await sendChatAction(env.TELEGRAM_BOT_TOKEN, chatId, 'typing');
    const tz = env.TIMEZONE || 'America/Argentina/Buenos_Aires';
    const today = todayInTimezone(tz);
    const defaultCurrency = normalizeCurrency(env.DEFAULT_CURRENCY, 'ARS') ?? 'ARS';
    const [accounts, categories, tags, plannedItems] = await Promise.all([
      listAccountsWithBalances(env.DB),
      listCategories(env.DB),
      listTags(env.DB),
      listPlannedItems(env.DB),
    ]);

    let media: { base64: string; mimeType: string; kind: 'audio' | 'image' } | undefined;
    let source = 'telegram_text';

    if (message.voice) {
      if (message.voice.file_size && message.voice.file_size > MAX_MEDIA_BYTES) {
        await sendMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          '⚠️ El audio supera el límite de 4 MB. Probá con un mensaje más corto.'
        );
        return;
      }
      const downloaded = await downloadTelegramFile(env.TELEGRAM_BOT_TOKEN, message.voice.file_id);
      media = {
        base64: downloaded.base64,
        mimeType: message.voice.mime_type || 'audio/ogg',
        kind: 'audio',
      };
      source = 'telegram_voice';
    } else if (message.audio) {
      if (message.audio.file_size && message.audio.file_size > MAX_MEDIA_BYTES) {
        await sendMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          '⚠️ El archivo de audio supera el límite de 4 MB. Probá con un archivo más liviano.'
        );
        return;
      }
      const downloaded = await downloadTelegramFile(env.TELEGRAM_BOT_TOKEN, message.audio.file_id);
      media = {
        base64: downloaded.base64,
        mimeType: message.audio.mime_type || 'audio/mpeg',
        kind: 'audio',
      };
      source = 'telegram_voice';
    } else if (message.photo && message.photo.length > 0) {
      const eligiblePhotos = message.photo.filter(
        (p) => !p.file_size || p.file_size <= MAX_MEDIA_BYTES
      );
      if (eligiblePhotos.length === 0) {
        await sendMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          '⚠️ La imagen supera el límite de 4 MB. Probá enviando una foto más liviana.'
        );
        return;
      }
      const largest = eligiblePhotos[eligiblePhotos.length - 1];
      const downloaded = await downloadTelegramFile(env.TELEGRAM_BOT_TOKEN, largest.file_id);
      const ext = downloaded.filePath.split('.').pop()?.toLowerCase();
      const mimeType =
        ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      media = {
        base64: downloaded.base64,
        mimeType,
        kind: 'image',
      };
      source = 'telegram_photo';
    }

    if (!text && !media) {
      await sendMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        'Mandame un texto, un audio o una foto de un ticket para registrarlo.'
      );
      return;
    }

    const parsed = await parseMessageWithGemini(env, {
      text,
      media,
      accounts,
      categories,
      tags,
      plannedItems,
      today,
    });

    if (parsed.intent === 'manage') {
      if (parsed.operations.length === 0) {
        await sendMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          escapeHtml(
            parsed.reply_text ||
              'No pude identificar qué cuenta, categoría o etiqueta querés crear.'
          )
        );
        return;
      }
      for (const op of parsed.operations) {
        if (op.action === 'create_account') {
          const created = await createAccount(env.DB, {
            name: op.name,
            type: op.account_type,
            currency: op.currency,
            initial_balance: op.initial_balance,
            color: defaultColorForAccountType(op.account_type),
            is_default: op.is_default ? 1 : 0,
            due_day: op.due_day,
            closing_day: op.closing_day ?? null,
          });
          const typeLabel =
            created.type === 'credit_card'
              ? 'Tarjeta de crédito'
              : created.type === 'savings'
                ? 'Reservas / Ahorro'
                : created.type === 'cash'
                  ? 'Efectivo'
                  : 'Billetera / Banco';
          const infoLines = [
            '✅ <b>Cuenta creada</b>',
            `• <b>Nombre:</b> ${escapeHtml(created.name)}${created.is_default ? ' ⭐ (Principal)' : ''}`,
            `• <b>Tipo:</b> ${typeLabel} (${escapeHtml(created.currency)})`,
            `• <b>Saldo inicial:</b> ${formatCurrency(created.initial_balance, created.currency)}`,
          ];
          if (created.closing_day) {
            infoLines.push(`• <b>Cierre:</b> día ${created.closing_day}`);
          }
          if (created.due_day) {
            infoLines.push(`• <b>Vencimiento:</b> día ${created.due_day}`);
          }
          const delAccCb = `delacc:${created.id}`;
          const keyboard =
            byteLen(delAccCb) <= TELEGRAM_CALLBACK_MAX_BYTES
              ? [[{ text: '🗑️ Eliminar', callback_data: delAccCb }]]
              : undefined;
          await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, infoLines.join('\n'), keyboard);
        } else if (op.action === 'create_category') {
          const created = await createCategory(env.DB, {
            name: op.name,
            icon: op.icon,
            type: op.category_type,
            color: op.color,
          });
          const delCatCb = `delcat:${created.id}`;
          const keyboard =
            byteLen(delCatCb) <= TELEGRAM_CALLBACK_MAX_BYTES
              ? [[{ text: '🗑️ Eliminar', callback_data: delCatCb }]]
              : undefined;
          await sendMessage(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            `✅ <b>Categoría creada:</b> ${escapeHtml(created.icon)} ${escapeHtml(created.name)} (${escapeHtml(created.type)})`,
            keyboard
          );
        } else if (op.action === 'create_tag') {
          const created = await createTag(env.DB, op.name, op.color);
          const delTagCb = `deltag:${created.id}`;
          const keyboard =
            byteLen(delTagCb) <= TELEGRAM_CALLBACK_MAX_BYTES
              ? [[{ text: '🗑️ Eliminar', callback_data: delTagCb }]]
              : undefined;
          await sendMessage(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            `✅ <b>Etiqueta creada:</b> #${escapeHtml(created.name)}`,
            keyboard
          );
        } else if (op.action === 'create_recurring') {
          const created = await createRecurringItem(env.DB, {
            name: op.name,
            type: op.recurring_type,
            amount: op.amount,
            currency: op.currency,
            account_id: op.account_id,
            category_id: op.category_id,
            day_of_month: op.day_of_month,
            start_month: op.start_month,
            active: 1,
          });
          const accName = accounts.find((a) => a.id === created.account_id)?.name ?? created.account_id;
          const cat = created.category_id
            ? categories.find((c) => c.id === created.category_id)
            : undefined;
          const header =
            created.type === 'income' ? '💚 <b>Ingreso fijo creado</b>' : '🔁 <b>Gasto fijo creado</b>';
          const infoLines = [
            header,
            `• <b>Nombre:</b> ${escapeHtml(created.name)}`,
            `• <b>Monto:</b> ${formatCurrency(created.amount, created.currency)}`,
            `• <b>Cuenta:</b> ${escapeHtml(accName)}`,
          ];
          if (cat) {
            infoLines.push(`• <b>Categoría:</b> ${escapeHtml(cat.icon)} ${escapeHtml(cat.name)}`);
          }
          if (created.start_month) {
            infoLines.push(`• <b>Inicio:</b> ${created.start_month}`);
          }
          if (created.day_of_month) {
            infoLines.push(`• <b>Día del mes:</b> ${created.day_of_month}`);
          }
          const delRecCb = `delrec:${created.id}`;
          const keyboard =
            byteLen(delRecCb) <= TELEGRAM_CALLBACK_MAX_BYTES
              ? [[{ text: '🗑️ Eliminar', callback_data: delRecCb }]]
              : undefined;
          await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, infoLines.join('\n'), keyboard);
        }
      }
      return;
    }

    if (parsed.intent === 'unsupported') {
      const msgText = [
        '🚫 <b>Acción no disponible por Telegram</b>',
        '',
        escapeHtml(
          parsed.reply_text ||
            'Esta operación se gestiona directamente desde el Dashboard web para evitar errores sobre tu historial o configuración.'
        ),
      ].join('\n');
      await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, msgText, dashboardKeyboard(env));
      return;
    }

    if (parsed.intent === 'query') {
      const targetMonth =
        parsed.query_month && isValidYearMonth(parsed.query_month)
          ? parsed.query_month
          : today.slice(0, 7);
      const nextMonth = addMonths(today.slice(0, 7), 1);
      const fx = await resolveFxSnapshot(env.DB);
      const fxRates = fxSnapshotToRates(fx);
      const [summary, recent, projection, recurringItems, plannedLinkedTotals] = await Promise.all([
        getMonthSummary(env.DB, targetMonth, 'cash', today, fxRates),
        listTransactions(env.DB, { month: targetMonth, limit: 30 }),
        getFutureProjection(env.DB, nextMonth, 3, defaultCurrency, fxRates),
        listRecurringItems(env.DB),
        listPlannedLinkedTotals(env.DB),
      ]);
      const answer = await answerFinancialQuery(env, {
        question: parsed.transcribed_query || text || 'Resumen del mes',
        summary,
        recentTransactions: recent,
        accounts: summary.accounts,
        projection,
        recurringItems,
        plannedItems,
        plannedLinkedTotals,
        defaultCurrency,
      });
      await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, escapeHtml(answer));
      return;
    }

    if (accounts.length === 0) {
      await sendMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        [
          '🏦 <b>Todavía no tenés cuentas creadas.</b>',
          '',
          `Creá tu primera cuenta escribiéndome algo como:`,
          `• <i>"Creá mi cuenta principal Billetera en ${defaultCurrency}"</i>`,
          `• <i>"Agregá tarjeta de crédito Visa en ${defaultCurrency}"</i>`,
          '',
          'O configuralas desde el Dashboard.',
        ].join('\n'),
        dashboardKeyboard(env, '⚙️ Configurar en Dashboard')
      );
      return;
    }

    if (parsed.intent !== 'record' || parsed.transactions.length === 0) {
      await sendMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        escapeHtml(
          parsed.reply_text ||
            'No pude identificar un movimiento ni una acción. Probá con: "Café 3500", "Creá cuenta Galicia en ARS" o usá /ayuda.'
        )
      );
      return;
    }

    for (const draft of parsed.transactions) {
      if (
        draft.type === 'expense' &&
        draft.shared_third_party_amount &&
        draft.shared_third_party_amount > 0 &&
        draft.third_party_name
      ) {
        const ownAmount = Math.round((draft.amount - draft.shared_third_party_amount) * 100) / 100;
        const shared = await createSharedPurchase(env.DB, {
          account_id: draft.account_id,
          currency: draft.currency,
          category_id: draft.category_id,
          description: draft.description,
          occurred_at: draft.occurred_at,
          own_amount: ownAmount,
          third_party_amount: draft.shared_third_party_amount,
          third_party_name: draft.third_party_name,
          installments_total: draft.installments_total,
          first_installment_month: draft.first_installment_month,
          statement_month: draft.statement_month,
          planned_item_id: draft.planned_item_id ?? null,
          tags: draft.tags,
          source,
          raw_input: text || `[${source}]`,
          telegram_message_id: message.message_id,
        });

        for (const created of shared.transactions) {
          await sendMessage(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            formatTransactionMessage(
              created,
              accounts,
              categories,
              '🔗 <i>Compra compartida vinculada</i>',
              plannedItems
            ),
            mainTxKeyboard(created, accounts, { plannedItems })
          );
        }
        continue;
      }

      const created = await createTransaction(env.DB, {
        type: draft.type,
        amount: draft.amount,
        currency: draft.currency,
        account_id: draft.account_id,
        to_account_id: draft.to_account_id,
        to_amount: draft.to_amount ?? null,
        category_id: draft.category_id,
        description: draft.description,
        occurred_at: draft.occurred_at,
        source,
        raw_input: text || `[${source}]`,
        telegram_message_id: message.message_id,
        installments_total: draft.installments_total,
        first_installment_month: draft.first_installment_month,
        statement_month: draft.statement_month,
        budget_month: draft.budget_month,
        third_party_name: draft.third_party_name,
        planned_item_id: draft.planned_item_id ?? null,
        tags: draft.tags,
      });

      const savingsAcc = findSavingsAccount(accounts, created.account_id, created.currency);
      const statusHint =
        created.type === 'third_party_repayment' && savingsAcc
          ? `💡 <i>Si corresponde a cuotas futuras, podés pasarlo a ${escapeHtml(savingsAcc.name)}:</i>`
          : undefined;

      await sendMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        formatTransactionMessage(created, accounts, categories, statusHint, plannedItems),
        mainTxKeyboard(created, accounts, { plannedItems })
      );
    }
  } catch (err) {
    if (err instanceof MediaTooLargeError && update.message?.chat?.id === allowedId) {
      await sendMessage(
        env.TELEGRAM_BOT_TOKEN,
        update.message.chat.id,
        '⚠️ El archivo supera el límite de 4 MB. Probá con un archivo más liviano.'
      ).catch(() => {});
      return;
    }
    console.error('Telegram update error:', err);
    if (update.callback_query) {
      await answerCallbackQuery(
        env.TELEGRAM_BOT_TOKEN,
        update.callback_query.id,
        '⚠️ Error procesando la acción'
      ).catch(() => {});
    } else if (update.message?.chat?.id === allowedId) {
      await sendMessage(
        env.TELEGRAM_BOT_TOKEN,
        update.message.chat.id,
        '⚠️ Hubo un error procesando tu mensaje. Revisá los logs o intentá de nuevo.'
      ).catch(() => {});
    }
  }
}
