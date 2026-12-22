import {
  SUPPORTED_CURRENCIES,
  type Account,
  type AccountInput,
  type AccountPatch,
  type AccountType,
  type AccountWithBalance,
  type AccountingBasis,
  type CardStatement,
  type CardStatementItem,
  type CardStatementRecurringItem,
  type Category,
  type CategoryBreakdown,
  type CategoryInput,
  type CategoryPatch,
  type CategoryType,
  type FutureProjection,
  type FxRatesInput,
  type MonthProjection,
  type MonthSummary,
  type MonthlyHistoryPoint,
  type OverdueCardAlert,
  type PaidStatementItem,
  type PayStatementInput,
  type PlannedCommitment,
  type PlannedCommitmentInput,
  type PlannedCommitmentPatch,
  type PlannedCommitmentStatus,
  type PlannedItem,
  type PlannedItemInput,
  type PlannedItemPatch,
  type PlannedItemStatus,
  type PlannedItemType,
  type PlannedLinkedTotals,
  type PlannerSettings,
  type ProjectedCardCharge,
  type ProjectedInstallment,
  type RealizePlannedItemInput,
  type RecurringItem,
  type RecurringItemInput,
  type SharedPurchaseInput,
  type Tag,
  type TagBreakdown,
  type TagPatch,
  type ThirdPartyBalance,
  type Transaction,
  type TransactionInput,
  type TransactionType,
} from './types';
import {
  addMonths,
  defaultCardStatementMonth,
  defaultColorForAccountType,
  formatCurrency,
  getMonthDateRange,
  isSupportedCurrency,
  isValidIsoDate,
  isValidYearMonth,
  monthDiff,
  normalizeCurrency,
  previousMonths,
  shortId,
  slugifyId,
  slugifyTag,
  todayInTimezone,
} from './utils';

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConflictError';
  }
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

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

export function pickDefaultLiquidAccount<
  T extends Pick<Account, 'id' | 'type' | 'currency' | 'is_default'>,
>(accounts: T[], preferredCurrency?: string): T | null {
  const liquid = accounts.filter((a) => a.type !== 'credit_card');
  if (liquid.length === 0) return null;

  if (preferredCurrency) {
    const exactDefault = liquid.find(
      (a) => a.is_default === 1 && a.currency === preferredCurrency
    );
    if (exactDefault) return exactDefault;
    const exactAny = liquid.find((a) => a.currency === preferredCurrency);
    if (exactAny) return exactAny;
  }

  return liquid.find((a) => a.is_default === 1) ?? liquid[0];
}

export function computeSavingsBalance(
  accounts: Pick<AccountWithBalance, 'type' | 'currency' | 'balance'>[],
  currency = 'ARS'
): number {
  const total = accounts
    .filter((a) => a.type === 'savings' && a.currency === currency)
    .reduce((sum, a) => sum + a.balance, 0);
  return round2(total);
}

type RawTransactionRow = Omit<Transaction, 'tags'>;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function normalizeMonth(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return isValidYearMonth(trimmed) ? trimmed : null;
}

function normalizeTextForMatch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeCardDay(value: number | null | undefined, type: AccountType): number | null {
  if (type !== 'credit_card') return null;
  if (value === null || value === undefined) return null;
  return Number.isInteger(value) && value >= 1 && value <= 31 ? value : null;
}

function normalizeDueDay(value: number | null | undefined, type: AccountType): number | null {
  return normalizeCardDay(value, type);
}

function normalizeClosingDay(value: number | null | undefined, type: AccountType): number | null {
  return normalizeCardDay(value, type);
}

function hasPositiveToAmount(tx: { to_amount?: number | null }): boolean {
  return typeof tx.to_amount === 'number' && Number.isFinite(tx.to_amount) && tx.to_amount > 0;
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function filterCardTransactions(
  cardIds: ReadonlySet<string>,
  transactions: Transaction[]
): Transaction[] {
  if (cardIds.size === 0) return [];
  return transactions.filter(
    (tx) =>
      cardIds.has(tx.account_id) ||
      (tx.type === 'transfer' && tx.to_account_id !== null && cardIds.has(tx.to_account_id))
  );
}

function resolveHistoryMonths(from: string, to: string): string[] {
  const fromYm = from.slice(0, 7);
  const toYm = to.slice(0, 7);
  const diff = monthDiff(fromYm, toYm);

  if (diff <= 0) {
    return previousMonths(toYm, 6);
  }
  const count = Math.min(diff + 1, 24);
  const startYm = addMonths(toYm, -(count - 1));
  const months: string[] = [];
  for (let i = 0; i < count; i++) {
    months.push(addMonths(startYm, i));
  }
  return months;
}

function resolveDayInMonth(ym: string, day: number): string {
  const [y, m] = ym.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const clamped = Math.min(day, lastDay);
  return `${ym}-${String(clamped).padStart(2, '0')}`;
}

export function computeAccountBalances(
  accounts: Account[],
  transactions: (Pick<Transaction, 'type' | 'amount' | 'account_id' | 'to_account_id'> & {
    currency?: string;
    to_amount?: number | null;
  })[]
): AccountWithBalance[] {
  const map = new Map<string, number>();
  const currencyMap = new Map<string, string>();
  for (const acc of accounts) {
    map.set(acc.id, acc.initial_balance);
    currencyMap.set(acc.id, acc.currency);
  }

  for (const tx of transactions) {
    const srcCurrency = currencyMap.get(tx.account_id);
    const matchesSrc =
      srcCurrency !== undefined && (tx.currency === undefined || tx.currency === srcCurrency);

    if (tx.type === 'income' || tx.type === 'third_party_repayment' || tx.type === 'adjustment') {
      if (matchesSrc) {
        map.set(tx.account_id, (map.get(tx.account_id) ?? 0) + tx.amount);
      }
    } else if (tx.type === 'expense' || tx.type === 'investment' || tx.type === 'third_party') {
      if (matchesSrc) {
        map.set(tx.account_id, (map.get(tx.account_id) ?? 0) - tx.amount);
      }
    } else if (tx.type === 'transfer') {
      if (matchesSrc) {
        map.set(tx.account_id, (map.get(tx.account_id) ?? 0) - tx.amount);
      }
      if (tx.to_account_id) {
        const dstCurrency = currencyMap.get(tx.to_account_id);
        if (dstCurrency !== undefined) {
          if (hasPositiveToAmount(tx)) {
            map.set(tx.to_account_id, (map.get(tx.to_account_id) ?? 0) + tx.to_amount!);
          } else if (tx.currency === undefined || tx.currency === dstCurrency) {
            map.set(tx.to_account_id, (map.get(tx.to_account_id) ?? 0) + tx.amount);
          }
        }
      }
    }
  }

  return accounts.map((acc) => ({
    ...acc,
    balance: round2(map.get(acc.id) ?? acc.initial_balance),
  }));
}

export function computeThirdPartyBalances(
  transactions: Pick<Transaction, 'type' | 'amount' | 'third_party_name'>[]
): { total_pending: number; by_person: ThirdPartyBalance[] } {
  const map = new Map<string, { display: string; pending: number }>();

  for (const tx of transactions) {
    if (tx.type !== 'third_party' && tx.type !== 'third_party_repayment') continue;
    const rawName = (tx.third_party_name ?? '').trim();
    const key = (rawName || 'sin_nombre').toLowerCase();
    const display = rawName || 'Sin nombre';

    const entry = map.get(key) ?? { display, pending: 0 };
    if (tx.type === 'third_party') {
      entry.pending += tx.amount;
    } else {
      entry.pending -= tx.amount;
    }
    map.set(key, entry);
  }

  const byPerson: ThirdPartyBalance[] = [];
  let totalPending = 0;

  for (const entry of map.values()) {
    const rounded = round2(entry.pending);
    if (Math.abs(rounded) >= 0.01) {
      byPerson.push({ person: entry.display, pending: rounded });
      totalPending += rounded;
    }
  }

  byPerson.sort((a, b) => Math.abs(b.pending) - Math.abs(a.pending));
  return {
    total_pending: round2(totalPending),
    by_person: byPerson,
  };
}

export function effectiveTransactionDate(
  tx: Pick<Transaction, 'occurred_at' | 'budget_month'>
): string {
  if (
    tx.budget_month &&
    isValidYearMonth(tx.budget_month) &&
    tx.budget_month !== tx.occurred_at.slice(0, 7)
  ) {
    return `${tx.budget_month}-01`;
  }
  return tx.occurred_at;
}

function extractCardStatementItems(
  cardId: string,
  cardCurrency: string,
  transactions: Transaction[],
  statementMonth: string,
  cardClosingDay?: number | null
): CardStatementItem[] {
  const items: CardStatementItem[] = [];

  for (const tx of transactions) {
    if (tx.account_id !== cardId || tx.currency !== cardCurrency) continue;
    if (tx.type !== 'expense' && tx.type !== 'third_party') continue;

    if (tx.installments_total && tx.installments_total >= 2) {
      const firstMonth =
        normalizeMonth(tx.first_installment_month) ??
        defaultCardStatementMonth(tx.occurred_at, cardClosingDay);
      const idx = monthDiff(firstMonth, statementMonth);
      if (idx >= 0 && idx < tx.installments_total) {
        items.push({
          transaction_id: tx.id,
          description: tx.description,
          type: tx.type,
          category_id: tx.category_id,
          ...(tx.planned_item_id ? { planned_item_id: tx.planned_item_id } : {}),
          tags: tx.tags,
          installment_number: idx + 1,
          installments_total: tx.installments_total,
          installment_amount: round2(tx.amount / tx.installments_total),
          third_party_name: tx.third_party_name,
          occurred_at: tx.occurred_at,
        });
      }
    } else {
      const dueMonth =
        normalizeMonth(tx.statement_month) ??
        normalizeMonth(tx.first_installment_month) ??
        defaultCardStatementMonth(tx.occurred_at, cardClosingDay);

      if (dueMonth === statementMonth) {
        items.push({
          transaction_id: tx.id,
          description: tx.description,
          type: tx.type,
          category_id: tx.category_id,
          ...(tx.planned_item_id ? { planned_item_id: tx.planned_item_id } : {}),
          tags: tx.tags,
          installment_number: 1,
          installments_total: 1,
          installment_amount: round2(tx.amount),
          third_party_name: tx.third_party_name,
          occurred_at: tx.occurred_at,
        });
      }
    }
  }

  return items;
}

export function computeCardStatements(
  accounts: Account[],
  transactions: Transaction[],
  statementMonth: string,
  recurringItems: RecurringItem[] = [],
  today?: string,
  precomputedBalanceMap?: ReadonlyMap<string, number>
): CardStatement[] {
  const balanceMap =
    precomputedBalanceMap ??
    new Map(computeAccountBalances(accounts, transactions).map((a) => [a.id, a.balance]));
  const cardAccounts = accounts.filter((a) => a.type === 'credit_card');
  const cardTxs = filterCardTransactions(new Set(cardAccounts.map((a) => a.id)), transactions);
  const todayDate = today ?? todayInTimezone();

  return cardAccounts.map((card) => {
    const items = extractCardStatementItems(
      card.id,
      card.currency,
      cardTxs,
      statementMonth,
      card.closing_day
    );

    const ownTotal = round2(
      items.filter((i) => i.type === 'expense').reduce((s, i) => s + i.installment_amount, 0)
    );
    const thirdPartyTotal = round2(
      items.filter((i) => i.type === 'third_party').reduce((s, i) => s + i.installment_amount, 0)
    );
    const totalDue = round2(ownTotal + thirdPartyTotal);

    const paymentTxs = cardTxs.filter(
      (t) =>
        t.type === 'transfer' &&
        t.to_account_id === card.id &&
        t.statement_month === statementMonth &&
        (t.currency === card.currency || hasPositiveToAmount(t))
    );
    const paidAmountSum = round2(
      paymentTxs.reduce(
        (s, t) => s + (t.currency === card.currency ? t.amount : t.to_amount!),
        0
      )
    );
    const remainingDue = Math.max(0, round2(totalDue - paidAmountSum));
    const isFullyPaid =
      paymentTxs.length > 0 && (totalDue <= 0 || paidAmountSum >= totalDue - 0.01);

    const cardRecurring = recurringItems
      .filter((r) => {
        if (r.active !== 1 || r.type !== 'expense' || r.account_id !== card.id) return false;
        const startMonth = normalizeMonth(r.start_month);
        if (startMonth && statementMonth < startMonth) {
          return false;
        }
        return true;
      })
      .map((r): CardStatementRecurringItem => {
        const needle = normalizeTextForMatch(r.name);
        const tokenRegex =
          needle.length > 0
            ? new RegExp(`(?:^|[^a-z0-9])${escapeRegex(needle)}(?:$|[^a-z0-9])`)
            : null;
        const matchedTx =
          needle.length > 0
            ? cardTxs.find((tx) => {
                if (tx.account_id !== card.id || tx.type !== 'expense') return false;
                if (tx.currency !== r.currency) return false;
                if (tx.installments_total && tx.installments_total >= 2) return false;
                const descNorm = normalizeTextForMatch(tx.description);
                if (descNorm !== needle && !(tokenRegex && tokenRegex.test(descNorm))) {
                  return false;
                }
                const dueMonth =
                  normalizeMonth(tx.statement_month) ??
                  normalizeMonth(tx.first_installment_month) ??
                  defaultCardStatementMonth(tx.occurred_at, card.closing_day);
                return dueMonth === statementMonth;
              })
            : undefined;
        return {
          recurring_id: r.id,
          name: r.name,
          amount: r.amount,
          currency: r.currency,
          category_id: r.category_id,
          day_of_month: r.day_of_month,
          start_month: r.start_month ?? null,
          posted_transaction_id: matchedTx?.id ?? null,
        };
      });

    const dueDay =
      card.due_day && Number.isInteger(card.due_day) && card.due_day >= 1 && card.due_day <= 31
        ? card.due_day
        : null;
    const dueDate = dueDay ? resolveDayInMonth(statementMonth, dueDay) : null;
    const isOverdue = !isFullyPaid && totalDue > 0 && dueDate !== null && todayDate > dueDate;

    return {
      account_id: card.id,
      account_name: card.name,
      currency: card.currency,
      card_debt: balanceMap.get(card.id) ?? 0,
      statement_month: statementMonth,
      due_day: dueDay,
      due_date: dueDate,
      is_overdue: isOverdue,
      total_due: totalDue,
      own_total: ownTotal,
      third_party_total: thirdPartyTotal,
      status: isFullyPaid ? 'paid' : paymentTxs.length > 0 ? 'partial' : 'pending',
      paid_transaction_id: paymentTxs[0]?.id ?? null,
      paid_transaction_ids: paymentTxs.map((t) => t.id),
      paid_at: paymentTxs[0]?.occurred_at ?? null,
      paid_amount: paymentTxs.length > 0 ? paidAmountSum : null,
      remaining_due: remainingDue,
      items,
      recurring_items: cardRecurring,
    };
  });
}

interface OverdueBucket {
  card: Account;
  month: string;
  own: number;
  third: number;
  paid: number;
  paymentCount: number;
}

export function computeOverdueCardAlerts(
  accounts: Account[],
  transactions: Transaction[],
  today?: string
): OverdueCardAlert[] {
  const dueCards = accounts.filter(
    (a) =>
      a.type === 'credit_card' &&
      a.due_day !== null &&
      a.due_day !== undefined &&
      Number.isInteger(a.due_day) &&
      a.due_day >= 1 &&
      a.due_day <= 31
  );
  if (dueCards.length === 0) return [];
  const dueCardMap = new Map(dueCards.map((a) => [a.id, a]));

  const todayDate = today ?? todayInTimezone();
  const currentYm = todayDate.slice(0, 7);
  const buckets = new Map<string, OverdueBucket>();

  const getBucket = (card: Account, month: string): OverdueBucket => {
    const key = `${card.id}:${month}`;
    let b = buckets.get(key);
    if (!b) {
      b = { card, month, own: 0, third: 0, paid: 0, paymentCount: 0 };
      buckets.set(key, b);
    }
    return b;
  };

  for (const tx of transactions) {
    if (tx.type === 'expense' || tx.type === 'third_party') {
      const card = dueCardMap.get(tx.account_id);
      if (!card || tx.currency !== card.currency) continue;

      if (tx.installments_total && tx.installments_total >= 2) {
        const firstMonth =
          normalizeMonth(tx.first_installment_month) ??
          defaultCardStatementMonth(tx.occurred_at, card.closing_day);
        if (!isValidYearMonth(firstMonth)) continue;
        const instAmt = round2(tx.amount / tx.installments_total);
        for (let i = 0; i < tx.installments_total; i++) {
          const m = addMonths(firstMonth, i);
          if (m <= currentYm) {
            const b = getBucket(card, m);
            if (tx.type === 'expense') b.own += instAmt;
            else b.third += instAmt;
          }
        }
      } else {
        const dueMonth =
          normalizeMonth(tx.statement_month) ??
          normalizeMonth(tx.first_installment_month) ??
          defaultCardStatementMonth(tx.occurred_at, card.closing_day);
        if (dueMonth && isValidYearMonth(dueMonth) && dueMonth <= currentYm) {
          const b = getBucket(card, dueMonth);
          const amt = round2(tx.amount);
          if (tx.type === 'expense') b.own += amt;
          else b.third += amt;
        }
      }
    } else if (tx.type === 'transfer' && tx.to_account_id && tx.statement_month) {
      const card = dueCardMap.get(tx.to_account_id);
      if (!card || tx.statement_month > currentYm || !isValidYearMonth(tx.statement_month)) continue;
      if (tx.currency !== card.currency && !hasPositiveToAmount(tx)) continue;
      const b = getBucket(card, tx.statement_month);
      b.paid += tx.currency === card.currency ? tx.amount : tx.to_amount!;
      b.paymentCount++;
    }
  }

  const alerts: OverdueCardAlert[] = [];
  for (const b of buckets.values()) {
    const ownTotal = round2(b.own);
    const thirdPartyTotal = round2(b.third);
    const totalDue = round2(ownTotal + thirdPartyTotal);
    if (totalDue <= 0) continue;

    const paidAmountSum = round2(b.paid);
    const isFullyPaid = b.paymentCount > 0 && paidAmountSum >= totalDue - 0.01;
    if (isFullyPaid) continue;

    const dueDate = resolveDayInMonth(b.month, b.card.due_day!);
    if (todayDate <= dueDate) continue;

    alerts.push({
      account_id: b.card.id,
      account_name: b.card.name,
      currency: b.card.currency,
      statement_month: b.month,
      due_date: dueDate,
      total_due: totalDue,
      remaining_due: Math.max(0, round2(totalDue - paidAmountSum)),
      status: b.paymentCount > 0 ? 'partial' : 'pending',
    });
  }

  alerts.sort(
    (a, b) => compareAscii(a.due_date, b.due_date) || a.account_name.localeCompare(b.account_name)
  );
  return alerts;
}

interface StatementAllocationState {
  thirdRemaining: number;
  ownRemaining: number;
  ownSum: number;
  ownItems: CardStatementItem[];
}

function processCardPaymentAllocations(
  cardAccountMap: Map<string, Account>,
  transactions: Transaction[],
  getItems: (cardId: string, cardCurrency: string, month: string) => CardStatementItem[],
  handlers: {
    onAllocated: (ctx: {
      tx: Transaction;
      effDate: string;
      card: Account;
      ownItems: CardStatementItem[];
      scale: number;
      cashFactor: number;
      countedOwn: number;
      extra: number;
      cashCountedOwn: number;
      cashExtra: number;
    }) => void;
    onUnallocated: (ctx: { tx: Transaction; effDate: string; card: Account }) => void;
  },
  currencies?: ReadonlySet<string>
): void {
  const cardPaymentTransfers = transactions
    .filter((tx) => {
      if (tx.type !== 'transfer' || !tx.to_account_id) return false;
      const card = cardAccountMap.get(tx.to_account_id);
      if (!card) return false;
      if (!isSupportedCurrency(tx.currency)) return false;
      if (currencies && !currencies.has(tx.currency)) return false;
      return tx.currency === card.currency || hasPositiveToAmount(tx);
    })
    .slice()
    .sort(
      (a, b) =>
        compareAscii(a.occurred_at, b.occurred_at) ||
        compareAscii(a.created_at, b.created_at) ||
        compareAscii(a.id, b.id)
    );

  const allocStates = new Map<string, StatementAllocationState | null>();

  for (const tx of cardPaymentTransfers) {
    const effDate = effectiveTransactionDate(tx);
    const card = cardAccountMap.get(tx.to_account_id!)!;
    const paidCardAmount = tx.currency === card.currency ? tx.amount : tx.to_amount!;

    if (tx.statement_month) {
      const key = `${card.id}:${tx.statement_month}`;
      let state = allocStates.get(key);
      if (state === undefined) {
        const items = getItems(card.id, card.currency, tx.statement_month);
        if (items.length > 0) {
          const ownItems = items.filter((i) => i.type === 'expense');
          const ownSum = round2(ownItems.reduce((s, i) => s + i.installment_amount, 0));
          const thirdSum = round2(
            items.filter((i) => i.type === 'third_party').reduce((s, i) => s + i.installment_amount, 0)
          );
          state = {
            thirdRemaining: thirdSum,
            ownRemaining: ownSum,
            ownSum,
            ownItems,
          };
        } else {
          state = null;
        }
        allocStates.set(key, state);
      }

      if (state) {
        const thirdAbsorbed = Math.min(state.thirdRemaining, paidCardAmount);
        state.thirdRemaining = round2(state.thirdRemaining - thirdAbsorbed);
        const availableForOwn = round2(paidCardAmount - thirdAbsorbed);
        const countedOwn = Math.min(state.ownRemaining, availableForOwn);
        state.ownRemaining = round2(state.ownRemaining - countedOwn);
        const extra = round2(availableForOwn - countedOwn);
        const scale = state.ownSum > 0 ? countedOwn / state.ownSum : 0;

        const isSameCurrency = tx.currency === card.currency;
        const cashFactor = isSameCurrency
          ? 1
          : paidCardAmount > 0
            ? tx.amount / paidCardAmount
            : 0;
        const cashCountedOwn = isSameCurrency ? countedOwn : round2(countedOwn * cashFactor);
        let cashExtra = isSameCurrency ? extra : round2(extra * cashFactor);
        if (!isSameCurrency && extra > 0) {
          const expectedTotalCash =
            thirdAbsorbed === 0 ? tx.amount : round2((countedOwn + extra) * cashFactor);
          cashExtra = Math.max(0, round2(expectedTotalCash - cashCountedOwn));
        }

        handlers.onAllocated({
          tx,
          effDate,
          card,
          ownItems: state.ownItems,
          scale,
          cashFactor,
          countedOwn,
          extra,
          cashCountedOwn,
          cashExtra,
        });
        continue;
      }
    }

    handlers.onUnallocated({ tx, effDate, card });
  }
}

function normalizePositiveFxRate(rate: number | null | undefined): number | null {
  return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : null;
}

function computeUsdSavingsAndEffectiveRate(params: {
  arsToUsdCost: number;
  usdBoughtQty: number;
  usdSoldQty: number;
  usdExpense: number;
  refUsdRate: number | null;
}): { usdSavingsArs: number; effectiveUsdExpenseRate: number | null } {
  const { arsToUsdCost, usdBoughtQty, usdSoldQty, usdExpense, refUsdRate } = params;
  const boughtRate = usdBoughtQty > 0 && arsToUsdCost > 0 ? arsToUsdCost / usdBoughtQty : null;
  const netPurchasedUsd = Math.max(0, usdBoughtQty - usdSoldQty);
  const netUsdSavedQty = Math.max(0, netPurchasedUsd - usdExpense);
  const usdSavingsArs =
    boughtRate !== null && netUsdSavedQty > 0 ? round2(netUsdSavedQty * boughtRate) : 0;

  if (refUsdRate === null || usdExpense <= 0) {
    return { usdSavingsArs, effectiveUsdExpenseRate: refUsdRate };
  }

  const passThroughUsd = Math.min(usdExpense, netPurchasedUsd);
  const fromSavingsUsd = Math.max(0, usdExpense - passThroughUsd);
  if (passThroughUsd > 0 && boughtRate !== null) {
    const weightedTotalArs = passThroughUsd * boughtRate + fromSavingsUsd * refUsdRate;
    return {
      usdSavingsArs,
      effectiveUsdExpenseRate: weightedTotalArs / usdExpense,
    };
  }

  return { usdSavingsArs, effectiveUsdExpenseRate: refUsdRate };
}

export function computePeriodMetrics(
  accounts: Account[],
  transactions: Transaction[],
  categories: Category[],
  tags: Tag[],
  options: {
    from: string;
    to: string;
    basis: AccountingBasis;
    statementMonth?: string;
    recurringItems?: RecurringItem[];
    plannedItems?: Pick<PlannedItem, 'id' | 'category_id'>[];
    today?: string;
    precomputedAccounts?: AccountWithBalance[];
    precomputedThirdParty?: { total_pending: number; by_person: ThirdPartyBalance[] };
    fxRates?: FxRatesInput;
  }
): MonthSummary {
  const { from, to, basis } = options;
  const statementMonth = options.statementMonth ?? to.slice(0, 7);
  const recurringItems = options.recurringItems ?? [];
  const plannedCategoryMap = new Map<string, string>();
  for (const p of options.plannedItems ?? []) {
    if (p.category_id && p.category_id.trim()) {
      plannedCategoryMap.set(p.id, p.category_id.trim());
    }
  }
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const cardAccounts = accounts.filter((a) => a.type === 'credit_card');
  const cardAccountMap = new Map(cardAccounts.map((a) => [a.id, a]));
  const cardAccountIds = new Set(cardAccounts.map((a) => a.id));
  const cardTxs = filterCardTransactions(cardAccountIds, transactions);
  const itemCache = new Map<string, CardStatementItem[]>();
  const paidStatementItems: PaidStatementItem[] = [];

  const refUsdRate = normalizePositiveFxRate(options.fxRates?.usd_to_ars);
  const refBrlRate = normalizePositiveFxRate(options.fxRates?.brl_to_ars);

  const getItems = (cardId: string, cardCurrency: string, month: string): CardStatementItem[] => {
    const key = `${cardId}:${month}`;
    let cached = itemCache.get(key);
    if (!cached) {
      const card = cardAccountMap.get(cardId);
      cached = extractCardStatementItems(
        cardId,
        cardCurrency,
        cardTxs,
        month,
        card?.closing_day
      );
      itemCache.set(key, cached);
    }
    return cached;
  };

  let income = 0;
  let expense = 0;
  let expenseFxArs = 0;
  let cardPurchasesArs = 0;
  let cardPurchasesUsd = 0;
  let cardPurchasesBrl = 0;
  let investmentArs = 0;
  let investmentUsd = 0;
  let investmentBrl = 0;
  let usdExpense = 0;
  let brlExpense = 0;
  let arsToUsdCost = 0;
  let usdBoughtQty = 0;
  let usdSoldQty = 0;
  const catTotals = new Map<string, number>();
  const rawCatTotals = new Map<string, number>();
  let hasPlanCategoryRollup = false;
  const tagTotals = new Map<string, number>();

  const addCatTotal = (
    rawCategoryId: string | null | undefined,
    plannedItemId: string | null | undefined,
    amountArs: number
  ): void => {
    const rawCat = rawCategoryId ?? 'otros';
    const planCat = plannedItemId ? plannedCategoryMap.get(plannedItemId) : undefined;
    const effectiveCat = planCat ?? rawCat;
    catTotals.set(effectiveCat, (catTotals.get(effectiveCat) ?? 0) + amountArs);
    rawCatTotals.set(rawCat, (rawCatTotals.get(rawCat) ?? 0) + amountArs);
    if (effectiveCat !== rawCat) {
      hasPlanCategoryRollup = true;
    }
  };

  const foreignDirectExpenses: Array<{
    tx: Transaction;
    currency: 'USD' | 'BRL';
    amount: number;
  }> = [];

  type ForeignCardPaymentRecord =
    | {
        kind: 'allocated';
        tx: Transaction;
        card: Account;
        currency: 'USD' | 'BRL';
        ownItems: CardStatementItem[];
        scale: number;
        cashFactor: number;
        cashExtra: number;
      }
    | {
        kind: 'unallocated';
        tx: Transaction;
        currency: 'USD' | 'BRL';
        amount: number;
      };
  const foreignCardPayments: ForeignCardPaymentRecord[] = [];

  for (const tx of transactions) {
    const effDate = effectiveTransactionDate(tx);
    if (effDate < from || effDate > to) continue;

    if (tx.type === 'income') {
      if (tx.currency === 'ARS') income += tx.amount;
    } else if (tx.type === 'investment') {
      if (tx.currency === 'ARS') investmentArs += tx.amount;
      else if (tx.currency === 'USD') investmentUsd += tx.amount;
      else if (tx.currency === 'BRL') investmentBrl += tx.amount;
    } else if (tx.type === 'transfer') {
      if (
        tx.to_account_id &&
        !cardAccountIds.has(tx.account_id) &&
        !cardAccountIds.has(tx.to_account_id) &&
        hasPositiveToAmount(tx)
      ) {
        const dstAcc = accountMap.get(tx.to_account_id);
        if (tx.currency === 'ARS' && dstAcc?.currency === 'USD') {
          arsToUsdCost += tx.amount;
          usdBoughtQty += tx.to_amount!;
        } else if (tx.currency === 'USD' && dstAcc?.currency === 'ARS') {
          usdSoldQty += tx.amount;
        }
      }
    } else if (tx.type === 'expense') {
      const isCard = cardAccountIds.has(tx.account_id);
      if (isCard) {
        if (tx.currency === 'ARS') cardPurchasesArs += tx.amount;
        else if (tx.currency === 'USD') cardPurchasesUsd += tx.amount;
        else if (tx.currency === 'BRL') cardPurchasesBrl += tx.amount;
      }
      if (basis === 'cash' && isCard) {
        continue;
      }
      if (tx.currency === 'USD') {
        usdExpense += tx.amount;
        foreignDirectExpenses.push({ tx, currency: 'USD', amount: tx.amount });
      } else if (tx.currency === 'BRL') {
        brlExpense += tx.amount;
        foreignDirectExpenses.push({ tx, currency: 'BRL', amount: tx.amount });
      } else if (tx.currency === 'ARS') {
        expense += tx.amount;
        addCatTotal(tx.category_id, tx.planned_item_id, tx.amount);
        for (const tagId of tx.tags) {
          tagTotals.set(tagId, (tagTotals.get(tagId) ?? 0) + tx.amount);
        }
      }
    }
  }

  if (basis === 'cash') {
    processCardPaymentAllocations(cardAccountMap, cardTxs, getItems, {
      onAllocated: ({
        tx,
        effDate,
        card,
        ownItems,
        scale,
        cashFactor,
        cashCountedOwn,
        cashExtra,
      }) => {
        if (effDate < from || effDate > to) return;

        if (tx.currency === 'USD' || tx.currency === 'BRL') {
          const totalForeign = round2(cashCountedOwn + cashExtra);
          if (tx.currency === 'USD') usdExpense += totalForeign;
          else brlExpense += totalForeign;
          foreignCardPayments.push({
            kind: 'allocated',
            tx,
            card,
            currency: tx.currency,
            ownItems,
            scale,
            cashFactor,
            cashExtra,
          });
        } else if (tx.currency === 'ARS') {
          if (scale > 0) {
            for (const item of ownItems) {
              const portion = round2(item.installment_amount * scale * cashFactor);
              if (portion <= 0) continue;
              expense += portion;
              addCatTotal(item.category_id, item.planned_item_id, portion);
              for (const tagId of item.tags) {
                tagTotals.set(tagId, (tagTotals.get(tagId) ?? 0) + portion);
              }
              paidStatementItems.push({
                transaction_id: item.transaction_id,
                payment_transaction_id: tx.id,
                card_account_id: card.id,
                card_account_name: card.name,
                statement_month: tx.statement_month!,
                paid_at: tx.occurred_at,
                occurred_at: item.occurred_at,
                description: item.description,
                category_id: item.category_id,
                ...(item.planned_item_id ? { planned_item_id: item.planned_item_id } : {}),
                tags: [...item.tags],
                installment_number: item.installment_number,
                installments_total: item.installments_total,
                installment_amount: item.installment_amount,
                prorated_amount: portion,
                currency: tx.currency,
              });
            }
          }

          if (cashExtra >= 0.01) {
            expense += cashExtra;
            addCatTotal('otros', null, cashExtra);
          }
        }
      },
      onUnallocated: ({ tx, effDate }) => {
        if (effDate < from || effDate > to) return;

        if (tx.currency === 'USD') {
          usdExpense += tx.amount;
          foreignCardPayments.push({
            kind: 'unallocated',
            tx,
            currency: 'USD',
            amount: tx.amount,
          });
        } else if (tx.currency === 'BRL') {
          brlExpense += tx.amount;
          foreignCardPayments.push({
            kind: 'unallocated',
            tx,
            currency: 'BRL',
            amount: tx.amount,
          });
        } else if (tx.currency === 'ARS') {
          expense += tx.amount;
          addCatTotal('otros', null, tx.amount);
        }
      },
    });
  }

  const { usdSavingsArs, effectiveUsdExpenseRate } = computeUsdSavingsAndEffectiveRate({
    arsToUsdCost,
    usdBoughtQty,
    usdSoldQty,
    usdExpense,
    refUsdRate,
  });

  // Consolidate foreign liquid expenses & foreign-paid card statements into ARS using active FX
  for (const item of foreignDirectExpenses) {
    const rate = item.currency === 'USD' ? effectiveUsdExpenseRate : refBrlRate;
    if (rate === null) continue;
    const converted = item.amount * rate;
    expense += converted;
    expenseFxArs += converted;
    addCatTotal(item.tx.category_id, item.tx.planned_item_id, converted);
    for (const tagId of item.tx.tags) {
      tagTotals.set(tagId, (tagTotals.get(tagId) ?? 0) + converted);
    }
  }

  for (const rec of foreignCardPayments) {
    const rate = rec.currency === 'USD' ? effectiveUsdExpenseRate : refBrlRate;
    if (rate === null) continue;
    if (rec.kind === 'allocated') {
      if (rec.scale > 0) {
        for (const item of rec.ownItems) {
          const origPortion = round2(item.installment_amount * rec.scale * rec.cashFactor);
          const portion = round2(origPortion * rate);
          if (portion <= 0) continue;
          expense += portion;
          expenseFxArs += portion;
          addCatTotal(item.category_id, item.planned_item_id, portion);
          for (const tagId of item.tags) {
            tagTotals.set(tagId, (tagTotals.get(tagId) ?? 0) + portion);
          }
          paidStatementItems.push({
            transaction_id: item.transaction_id,
            payment_transaction_id: rec.tx.id,
            card_account_id: rec.card.id,
            card_account_name: rec.card.name,
            statement_month: rec.tx.statement_month!,
            paid_at: rec.tx.occurred_at,
            occurred_at: item.occurred_at,
            description: item.description,
            category_id: item.category_id,
            ...(item.planned_item_id ? { planned_item_id: item.planned_item_id } : {}),
            tags: [...item.tags],
            installment_number: item.installment_number,
            installments_total: item.installments_total,
            installment_amount: item.installment_amount,
            prorated_amount: portion,
            currency: 'ARS',
            original_currency: rec.currency,
            original_amount: origPortion,
          });
        }
      }
      if (rec.cashExtra >= 0.01) {
        const extraArs = round2(rec.cashExtra * rate);
        expense += extraArs;
        expenseFxArs += extraArs;
        addCatTotal('otros', null, extraArs);
      }
    } else {
      const converted = round2(rec.amount * rate);
      expense += converted;
      expenseFxArs += converted;
      addCatTotal('otros', null, converted);
    }
  }

  const cardPurchasesFxArs = round2(
    (refUsdRate !== null ? cardPurchasesUsd * refUsdRate : 0) +
      (refBrlRate !== null ? cardPurchasesBrl * refBrlRate : 0)
  );
  const cardPurchasesTotal = round2(cardPurchasesArs + cardPurchasesFxArs);

  const investmentTotal = round2(
    investmentArs +
      (refUsdRate !== null ? investmentUsd * refUsdRate : 0) +
      (refBrlRate !== null ? investmentBrl * refBrlRate : 0)
  );
  const savingsTotal = round2(investmentTotal + usdSavingsArs);
  const incomeRounded = round2(income);
  const expenseRounded = round2(expense);
  const net = round2(incomeRounded - expenseRounded);
  const savingsRate =
    incomeRounded > 0 ? Math.round((net / incomeRounded) * 1000) / 10 : null;

  const catMap = new Map(categories.map((c) => [c.id, c]));
  const buildCategoryBreakdown = (totals: Map<string, number>): CategoryBreakdown[] =>
    Array.from(totals.entries())
      .map(([categoryId, total]) => {
        const cat = catMap.get(categoryId);
        return {
          category_id: categoryId,
          name: cat?.name ?? 'Otros / Trámites',
          icon: cat?.icon ?? '📦',
          color: cat?.color ?? '#9E9E9E',
          total: round2(total),
          percentage: expense > 0 ? Math.round((total / expense) * 1000) / 10 : 0,
        };
      })
      .sort((a, b) => b.total - a.total);
  const byCategory = buildCategoryBreakdown(catTotals);
  const byCategoryRaw = hasPlanCategoryRollup ? buildCategoryBreakdown(rawCatTotals) : undefined;

  const tagMap = new Map(tags.map((t) => [t.id, t]));
  const byTag: TagBreakdown[] = Array.from(tagTotals.entries())
    .map(([tagId, total]) => {
      const tag = tagMap.get(tagId);
      return {
        tag_id: tagId,
        name: tag?.name ?? tagId,
        color: tag?.color ?? '#71717a',
        total: round2(total),
        percentage: expense > 0 ? Math.round((total / expense) * 1000) / 10 : 0,
      };
    })
    .sort((a, b) => b.total - a.total);

  const thirdParty = options.precomputedThirdParty ?? computeThirdPartyBalances(transactions);
  const accountsWithBalances =
    options.precomputedAccounts ?? computeAccountBalances(accounts, transactions);
  const balanceMap = new Map(accountsWithBalances.map((a) => [a.id, a.balance]));
  const cardStatements = computeCardStatements(
    accounts,
    cardTxs,
    statementMonth,
    recurringItems,
    options.today,
    balanceMap
  );
  const overdueCardAlerts = computeOverdueCardAlerts(accounts, cardTxs, options.today);

  return {
    month: from.slice(0, 7),
    from,
    to,
    basis,
    income: incomeRounded,
    expense: expenseRounded,
    expense_fx_ars: round2(expenseFxArs),
    card_purchases: cardPurchasesTotal,
    card_purchases_ars: round2(cardPurchasesArs),
    card_purchases_fx_ars: cardPurchasesFxArs,
    card_purchases_usd: round2(cardPurchasesUsd),
    card_purchases_brl: round2(cardPurchasesBrl),
    investment: investmentTotal,
    usd_savings: usdSavingsArs,
    savings_total: savingsTotal,
    savings_rate: savingsRate,
    net,
    net_after_investment: round2(net - savingsTotal),
    usd_expense: round2(usdExpense),
    brl_expense: round2(brlExpense),
    by_category: byCategory,
    ...(byCategoryRaw ? { by_category_raw: byCategoryRaw } : {}),
    by_tag: byTag,
    third_party_pending: thirdParty.total_pending,
    third_party_by_person: thirdParty.by_person,
    accounts: accountsWithBalances,
    card_statements: cardStatements,
    overdue_card_alerts: overdueCardAlerts,
    paid_statement_items: paidStatementItems,
  };
}

export interface MonthlyHistoryAggregateRow {
  type: 'income' | 'expense' | 'investment' | 'transfer';
  currency?: string;
  account_id: string;
  to_account_id?: string | null;
  occ_ym: string;
  budget_month: string | null;
  total: number;
  to_total?: number | null;
}

export function computeMonthlyHistory(
  accounts: Account[],
  transactions: Transaction[],
  options: {
    from: string;
    to: string;
    basis?: AccountingBasis;
    precomputedMonthlyRows?: MonthlyHistoryAggregateRow[];
    fxRates?: FxRatesInput;
  }
): MonthlyHistoryPoint[] {
  const basis = options.basis ?? 'cash';
  const months = resolveHistoryMonths(options.from, options.to);

  const refUsdRate = normalizePositiveFxRate(options.fxRates?.usd_to_ars);
  const refBrlRate = normalizePositiveFxRate(options.fxRates?.brl_to_ars);

  type BucketCardPayment =
    | {
        kind: 'allocated';
        currency: 'USD' | 'BRL';
        ownItems: CardStatementItem[];
        scale: number;
        cashFactor: number;
        cashExtra: number;
      }
    | {
        kind: 'unallocated';
        currency: 'USD' | 'BRL';
        amount: number;
      };

  interface MonthBucket {
    income: number;
    expenseArs: number;
    directUsdExpense: number;
    directBrlExpense: number;
    cardUsdExpense: number;
    cardBrlExpense: number;
    foreignCardPayments: BucketCardPayment[];
    investmentArs: number;
    investmentUsd: number;
    investmentBrl: number;
    arsToUsdCost: number;
    usdBoughtQty: number;
    usdSoldQty: number;
  }

  const buckets = new Map<string, MonthBucket>(
    months.map((m) => [
      m,
      {
        income: 0,
        expenseArs: 0,
        directUsdExpense: 0,
        directBrlExpense: 0,
        cardUsdExpense: 0,
        cardBrlExpense: 0,
        foreignCardPayments: [],
        investmentArs: 0,
        investmentUsd: 0,
        investmentBrl: 0,
        arsToUsdCost: 0,
        usdBoughtQty: 0,
        usdSoldQty: 0,
      },
    ])
  );

  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const cardAccounts = accounts.filter((a) => a.type === 'credit_card');
  const cardAccountMap = new Map(cardAccounts.map((a) => [a.id, a]));
  const cardAccountIds = new Set(cardAccounts.map((a) => a.id));

  if (options.precomputedMonthlyRows) {
    for (const row of options.precomputedMonthlyRows) {
      const effMonth =
        row.budget_month && isValidYearMonth(row.budget_month) ? row.budget_month : row.occ_ym;
      const bucket = buckets.get(effMonth);
      if (!bucket) continue;

      const cur = row.currency ?? 'ARS';
      if (row.type === 'income') {
        if (cur === 'ARS') bucket.income += row.total;
      } else if (row.type === 'expense') {
        if (basis === 'cash' && cardAccountIds.has(row.account_id)) continue;
        if (cur === 'ARS') bucket.expenseArs += row.total;
        else if (cur === 'USD') bucket.directUsdExpense += row.total;
        else if (cur === 'BRL') bucket.directBrlExpense += row.total;
      } else if (row.type === 'investment') {
        if (cur === 'ARS') bucket.investmentArs += row.total;
        else if (cur === 'USD') bucket.investmentUsd += row.total;
        else if (cur === 'BRL') bucket.investmentBrl += row.total;
      } else if (row.type === 'transfer') {
        const toId = row.to_account_id ?? null;
        const toTotal = Number(row.to_total ?? 0);
        if (
          toId &&
          !cardAccountIds.has(row.account_id) &&
          !cardAccountIds.has(toId) &&
          toTotal > 0
        ) {
          const dstAcc = accountMap.get(toId);
          if (cur === 'ARS' && dstAcc?.currency === 'USD') {
            bucket.arsToUsdCost += row.total;
            bucket.usdBoughtQty += toTotal;
          } else if (cur === 'USD' && dstAcc?.currency === 'ARS') {
            bucket.usdSoldQty += row.total;
          }
        }
      }
    }
  } else {
    for (const tx of transactions) {
      if (
        tx.type !== 'income' &&
        tx.type !== 'expense' &&
        tx.type !== 'investment' &&
        tx.type !== 'transfer'
      ) {
        continue;
      }
      const effMonth = effectiveTransactionDate(tx).slice(0, 7);
      const bucket = buckets.get(effMonth);
      if (!bucket) continue;

      if (tx.type === 'income') {
        if (tx.currency === 'ARS') bucket.income += tx.amount;
      } else if (tx.type === 'expense') {
        if (basis === 'cash' && cardAccountIds.has(tx.account_id)) continue;
        if (tx.currency === 'ARS') bucket.expenseArs += tx.amount;
        else if (tx.currency === 'USD') bucket.directUsdExpense += tx.amount;
        else if (tx.currency === 'BRL') bucket.directBrlExpense += tx.amount;
      } else if (tx.type === 'investment') {
        if (tx.currency === 'ARS') bucket.investmentArs += tx.amount;
        else if (tx.currency === 'USD') bucket.investmentUsd += tx.amount;
        else if (tx.currency === 'BRL') bucket.investmentBrl += tx.amount;
      } else if (tx.type === 'transfer') {
        if (
          tx.to_account_id &&
          !cardAccountIds.has(tx.account_id) &&
          !cardAccountIds.has(tx.to_account_id) &&
          hasPositiveToAmount(tx)
        ) {
          const dstAcc = accountMap.get(tx.to_account_id);
          if (tx.currency === 'ARS' && dstAcc?.currency === 'USD') {
            bucket.arsToUsdCost += tx.amount;
            bucket.usdBoughtQty += tx.to_amount!;
          } else if (tx.currency === 'USD' && dstAcc?.currency === 'ARS') {
            bucket.usdSoldQty += tx.amount;
          }
        }
      }
    }
  }

  if (basis === 'cash') {
    const cardTxs = filterCardTransactions(cardAccountIds, transactions);
    const itemCache = new Map<string, CardStatementItem[]>();
    const getItems = (cardId: string, cardCurrency: string, month: string): CardStatementItem[] => {
      const key = `${cardId}:${month}`;
      let cached = itemCache.get(key);
      if (!cached) {
        const card = cardAccountMap.get(cardId);
        cached = extractCardStatementItems(
          cardId,
          cardCurrency,
          cardTxs,
          month,
          card?.closing_day
        );
        itemCache.set(key, cached);
      }
      return cached;
    };

    processCardPaymentAllocations(cardAccountMap, cardTxs, getItems, {
      onAllocated: ({ tx, effDate, ownItems, scale, cashFactor, cashCountedOwn, cashExtra }) => {
        const bucket = buckets.get(effDate.slice(0, 7));
        if (!bucket) return;
        if (tx.currency === 'ARS') {
          if (scale > 0) {
            for (const item of ownItems) {
              const portion = round2(item.installment_amount * scale * cashFactor);
              if (portion > 0) {
                bucket.expenseArs += portion;
              }
            }
          }
          if (cashExtra >= 0.01) {
            bucket.expenseArs += cashExtra;
          }
        } else if (tx.currency === 'USD' || tx.currency === 'BRL') {
          const totalForeign = round2(cashCountedOwn + cashExtra);
          if (tx.currency === 'USD') bucket.cardUsdExpense += totalForeign;
          else bucket.cardBrlExpense += totalForeign;
          bucket.foreignCardPayments.push({
            kind: 'allocated',
            currency: tx.currency,
            ownItems,
            scale,
            cashFactor,
            cashExtra,
          });
        }
      },
      onUnallocated: ({ tx, effDate }) => {
        const bucket = buckets.get(effDate.slice(0, 7));
        if (!bucket) return;
        if (tx.currency === 'ARS') {
          bucket.expenseArs += tx.amount;
        } else if (tx.currency === 'USD') {
          bucket.cardUsdExpense += tx.amount;
          bucket.foreignCardPayments.push({
            kind: 'unallocated',
            currency: 'USD',
            amount: tx.amount,
          });
        } else if (tx.currency === 'BRL') {
          bucket.cardBrlExpense += tx.amount;
          bucket.foreignCardPayments.push({
            kind: 'unallocated',
            currency: 'BRL',
            amount: tx.amount,
          });
        }
      },
    });
  }

  return months.map((m) => {
    const bucket = buckets.get(m)!;
    const totalUsdExpense = bucket.directUsdExpense + bucket.cardUsdExpense;
    const { usdSavingsArs, effectiveUsdExpenseRate } = computeUsdSavingsAndEffectiveRate({
      arsToUsdCost: bucket.arsToUsdCost,
      usdBoughtQty: bucket.usdBoughtQty,
      usdSoldQty: bucket.usdSoldQty,
      usdExpense: totalUsdExpense,
      refUsdRate,
    });

    let totalExpense = bucket.expenseArs;
    if (effectiveUsdExpenseRate !== null && bucket.directUsdExpense > 0) {
      totalExpense += bucket.directUsdExpense * effectiveUsdExpenseRate;
    }
    if (refBrlRate !== null && bucket.directBrlExpense > 0) {
      totalExpense += bucket.directBrlExpense * refBrlRate;
    }
    for (const rec of bucket.foreignCardPayments) {
      const rate = rec.currency === 'USD' ? effectiveUsdExpenseRate : refBrlRate;
      if (rate === null) continue;
      if (rec.kind === 'allocated') {
        if (rec.scale > 0) {
          for (const item of rec.ownItems) {
            const origPortion = round2(item.installment_amount * rec.scale * rec.cashFactor);
            const portion = round2(origPortion * rate);
            if (portion > 0) totalExpense += portion;
          }
        }
        if (rec.cashExtra >= 0.01) {
          totalExpense += round2(rec.cashExtra * rate);
        }
      } else {
        totalExpense += round2(rec.amount * rate);
      }
    }

    const incomeRounded = round2(bucket.income);
    const expenseRounded = round2(totalExpense);
    const investmentTotal = round2(
      bucket.investmentArs +
        (refUsdRate !== null ? bucket.investmentUsd * refUsdRate : 0) +
        (refBrlRate !== null ? bucket.investmentBrl * refBrlRate : 0)
    );
    const saved = round2(investmentTotal + usdSavingsArs);
    const savingsCapacity = round2(incomeRounded - expenseRounded);
    const savingsRate =
      incomeRounded > 0 ? Math.round((savingsCapacity / incomeRounded) * 1000) / 10 : null;

    return {
      month: m,
      income: incomeRounded,
      expense: expenseRounded,
      investment: investmentTotal,
      usd_savings: usdSavingsArs,
      saved,
      savings_capacity: savingsCapacity,
      savings_rate: savingsRate,
    };
  });
}

export function computeFutureProjection(
  transactions: Array<
    Pick<
      Transaction,
      | 'id'
      | 'type'
      | 'amount'
      | 'currency'
      | 'account_id'
      | 'description'
      | 'installments_total'
      | 'first_installment_month'
      | 'third_party_name'
    > &
      Partial<Pick<Transaction, 'occurred_at' | 'statement_month' | 'to_account_id' | 'to_amount'>>
  >,
  recurringItems: RecurringItem[],
  reservasBalance: number,
  startMonth: string,
  monthsAhead = 3,
  fxRates?: FxRatesInput,
  accounts?: Pick<Account, 'id' | 'type' | 'currency' | 'closing_day'>[]
): FutureProjection {
  const refUsdRate = normalizePositiveFxRate(fxRates?.usd_to_ars);
  const refBrlRate = normalizePositiveFxRate(fxRates?.brl_to_ars);

  const cardMap = new Map(
    (accounts ?? []).filter((a) => a.type === 'credit_card').map((a) => [a.id, a])
  );

  const activeRecurringArs = recurringItems.filter(
    (item) => item.active === 1 && item.type === 'expense' && item.currency === 'ARS'
  );
  const activeRecurringUsd = recurringItems.filter(
    (item) => item.active === 1 && item.type === 'expense' && item.currency === 'USD'
  );
  const activeRecurringBrl = recurringItems.filter(
    (item) => item.active === 1 && item.type === 'expense' && item.currency === 'BRL'
  );
  const installmentTxs = transactions.filter(
    (tx) =>
      isSupportedCurrency(tx.currency) &&
      (tx.type === 'expense' || tx.type === 'third_party') &&
      tx.installments_total !== null &&
      tx.installments_total >= 2 &&
      tx.first_installment_month !== null &&
      isValidYearMonth(tx.first_installment_month)
  );
  const cardOnePayTxs =
    cardMap.size > 0
      ? transactions.filter((tx) => {
          if (!isSupportedCurrency(tx.currency)) return false;
          if (tx.type !== 'expense' && tx.type !== 'third_party') return false;
          if (tx.installments_total !== null && tx.installments_total >= 2) return false;
          const card = cardMap.get(tx.account_id);
          return Boolean(card && tx.currency === card.currency);
        })
      : [];

  const cardPaymentTotals = new Map<string, number>();
  if (cardMap.size > 0) {
    for (const tx of transactions) {
      if (tx.type !== 'transfer' || !tx.to_account_id || !tx.statement_month) continue;
      const card = cardMap.get(tx.to_account_id);
      if (!card || !isValidYearMonth(tx.statement_month)) continue;
      const toAmt = tx.to_amount;
      const hasPositiveFx = typeof toAmt === 'number' && Number.isFinite(toAmt) && toAmt > 0;
      if (tx.currency !== card.currency && !hasPositiveFx) continue;
      const credited = tx.currency === card.currency ? tx.amount : toAmt!;
      const key = `${card.id}:${tx.statement_month}`;
      cardPaymentTotals.set(key, round2((cardPaymentTotals.get(key) ?? 0) + credited));
    }
  }

  const months: MonthProjection[] = [];
  for (let i = 0; i < monthsAhead; i++) {
    const targetMonth = addMonths(startMonth, i);
    const rawCardOnePay: Array<{ charge: ProjectedCardCharge; type: Transaction['type'] }> = [];
    const rawInstallments: ProjectedInstallment[] = [];

    for (const tx of cardOnePayTxs) {
      const card = cardMap.get(tx.account_id)!;
      const dueMonth =
        normalizeMonth(tx.statement_month) ??
        normalizeMonth(tx.first_installment_month) ??
        (tx.occurred_at ? defaultCardStatementMonth(tx.occurred_at, card.closing_day) : null);
      if (dueMonth === targetMonth) {
        rawCardOnePay.push({
          type: tx.type,
          charge: {
            transaction_id: tx.id,
            description: tx.description,
            account_id: tx.account_id,
            currency: tx.currency,
            amount: round2(tx.amount),
            occurred_at: tx.occurred_at ?? `${targetMonth}-01`,
            third_party_name: tx.third_party_name,
          },
        });
      }
    }

    for (const tx of installmentTxs) {
      const idx = monthDiff(tx.first_installment_month!, targetMonth);
      if (idx >= 0 && idx < tx.installments_total!) {
        rawInstallments.push({
          transaction_id: tx.id,
          description: tx.description,
          account_id: tx.account_id,
          currency: tx.currency,
          installment_number: idx + 1,
          installments_total: tx.installments_total!,
          installment_amount: round2(tx.amount / tx.installments_total!),
          third_party_name: tx.third_party_name,
        });
      }
    }

    const paidCardIds = new Set<string>();
    if (cardMap.size > 0) {
      const dueByCard = new Map<string, number>();
      for (const entry of rawCardOnePay) {
        dueByCard.set(
          entry.charge.account_id,
          round2((dueByCard.get(entry.charge.account_id) ?? 0) + entry.charge.amount)
        );
      }
      for (const inst of rawInstallments) {
        const card = cardMap.get(inst.account_id);
        if (card && inst.currency === card.currency) {
          dueByCard.set(
            card.id,
            round2((dueByCard.get(card.id) ?? 0) + inst.installment_amount)
          );
        }
      }
      for (const card of cardMap.values()) {
        const paid = cardPaymentTotals.get(`${card.id}:${targetMonth}`) ?? 0;
        const due = dueByCard.get(card.id) ?? 0;
        if (paid > 0 && due > 0 && paid >= due - 0.01) {
          paidCardIds.add(card.id);
        }
      }
    }

    const activeCardOnePayEntries = rawCardOnePay.filter(
      (entry) => !paidCardIds.has(entry.charge.account_id)
    );
    const cardOnePay = activeCardOnePayEntries
      .map((entry) => entry.charge)
      .sort(
        (a, b) =>
          compareAscii(b.occurred_at, a.occurred_at) ||
          a.description.localeCompare(b.description)
      );
    const installments = rawInstallments.filter((inst) => !paidCardIds.has(inst.account_id));

    const isRecurringIncludedForMonth = (item: RecurringItem): boolean => {
      const itemStart = normalizeMonth(item.start_month);
      if (itemStart && targetMonth < itemStart) return false;
      if (paidCardIds.has(item.account_id)) return false;
      if (cardMap.has(item.account_id)) {
        const needle = normalizeTextForMatch(item.name);
        if (needle.length > 0) {
          const tokenRegex = new RegExp(`(?:^|[^a-z0-9])${escapeRegex(needle)}(?:$|[^a-z0-9])`);
          const alreadyPosted = activeCardOnePayEntries.some(({ type, charge }) => {
            if (type !== 'expense') return false;
            if (charge.account_id !== item.account_id || charge.currency !== item.currency) {
              return false;
            }
            const descNorm = normalizeTextForMatch(charge.description);
            return descNorm === needle || tokenRegex.test(descNorm);
          });
          if (alreadyPosted) return false;
        }
      }
      return true;
    };

    const monthRecurringArs = activeRecurringArs.filter(isRecurringIncludedForMonth);
    const monthRecurringUsd = activeRecurringUsd.filter(isRecurringIncludedForMonth);
    const monthRecurringBrl = activeRecurringBrl.filter(isRecurringIncludedForMonth);
    const recurringTotal = round2(monthRecurringArs.reduce((sum, item) => sum + item.amount, 0));
    const recurringUsdTotal = round2(monthRecurringUsd.reduce((sum, item) => sum + item.amount, 0));
    const recurringBrlTotal = round2(monthRecurringBrl.reduce((sum, item) => sum + item.amount, 0));

    const cardOnePayArsTotal = round2(
      cardOnePay
        .filter((item) => item.currency === 'ARS')
        .reduce((sum, item) => sum + item.amount, 0)
    );
    const cardOnePayUsdTotal = round2(
      cardOnePay
        .filter((item) => item.currency === 'USD')
        .reduce((sum, item) => sum + item.amount, 0)
    );
    const cardOnePayBrlTotal = round2(
      cardOnePay
        .filter((item) => item.currency === 'BRL')
        .reduce((sum, item) => sum + item.amount, 0)
    );

    const installmentsArsTotal = round2(
      installments
        .filter((item) => item.currency === 'ARS')
        .reduce((sum, item) => sum + item.installment_amount, 0)
    );
    const installmentsUsdTotal = round2(
      installments
        .filter((item) => item.currency === 'USD')
        .reduce((sum, item) => sum + item.installment_amount, 0)
    );
    const installmentsBrlTotal = round2(
      installments
        .filter((item) => item.currency === 'BRL')
        .reduce((sum, item) => sum + item.installment_amount, 0)
    );

    const totalUsd = round2(cardOnePayUsdTotal + installmentsUsdTotal + recurringUsdTotal);
    const totalBrl = round2(cardOnePayBrlTotal + installmentsBrlTotal + recurringBrlTotal);
    const fxEstimatedArs = round2(
      (refUsdRate !== null ? totalUsd * refUsdRate : 0) +
        (refBrlRate !== null ? totalBrl * refBrlRate : 0)
    );

    months.push({
      month: targetMonth,
      card_one_pay: cardOnePay,
      card_one_pay_total_amount: cardOnePayArsTotal,
      card_one_pay_usd_total_amount: cardOnePayUsdTotal,
      card_one_pay_brl_total_amount: cardOnePayBrlTotal,
      installments,
      installments_total_amount: installmentsArsTotal,
      installments_usd_total_amount: installmentsUsdTotal,
      installments_brl_total_amount: installmentsBrlTotal,
      recurring: [...monthRecurringArs, ...monthRecurringUsd, ...monthRecurringBrl],
      recurring_total_amount: recurringTotal,
      recurring_usd_total_amount: recurringUsdTotal,
      recurring_brl_total_amount: recurringBrlTotal,
      fx_estimated_ars: fxEstimatedArs,
      total_committed: round2(cardOnePayArsTotal + installmentsArsTotal + recurringTotal + fxEstimatedArs),
    });
  }

  const firstMonthCommitted = months[0]?.total_committed ?? 0;
  return {
    start_month: startMonth,
    reservas_balance: round2(reservasBalance),
    next_month_coverage_delta: round2(reservasBalance - firstMonthCommitted),
    months,
  };
}

async function hydrateTransactionTags(
  db: D1Database,
  rows: RawTransactionRow[]
): Promise<Transaction[]> {
  if (rows.length === 0) return [];

  const tagMap = new Map<string, string[]>();

  if (rows.length > 80) {
    const res = await db
      .prepare('SELECT transaction_id, tag_id FROM transaction_tags ORDER BY tag_id ASC')
      .all<{ transaction_id: string; tag_id: string }>();
    for (const rel of res.results ?? []) {
      const list = tagMap.get(rel.transaction_id) ?? [];
      list.push(rel.tag_id);
      tagMap.set(rel.transaction_id, list);
    }
  } else {
    const placeholders = rows.map(() => '?').join(', ');
    const res = await db
      .prepare(
        `SELECT transaction_id, tag_id FROM transaction_tags WHERE transaction_id IN (${placeholders}) ORDER BY tag_id ASC`
      )
      .bind(...rows.map((r) => r.id))
      .all<{ transaction_id: string; tag_id: string }>();

    for (const rel of res.results ?? []) {
      const list = tagMap.get(rel.transaction_id) ?? [];
      list.push(rel.tag_id);
      tagMap.set(rel.transaction_id, list);
    }
  }

  return rows.map((row) => ({
    ...row,
    tags: tagMap.get(row.id) ?? [],
  }));
}

function hydrateRowsWithTagRows(
  rows: RawTransactionRow[],
  tagRows: Array<{ transaction_id: string; tag_id: string }>
): Transaction[] {
  const tagMap = new Map<string, string[]>();
  for (const rel of tagRows) {
    let list = tagMap.get(rel.transaction_id);
    if (!list) {
      list = [];
      tagMap.set(rel.transaction_id, list);
    }
    list.push(rel.tag_id);
  }
  return rows.map((row) => ({
    ...row,
    tags: tagMap.get(row.id) ?? [],
  }));
}

interface AccountSourceDeltaRow {
  account_id: string;
  currency: string;
  delta: number | null;
}

interface AccountTransferCreditRow {
  account_id: string;
  currency: string;
  fx_credit: number | null;
  same_ccy_credit: number | null;
}

const SQL_ACCOUNT_SOURCE_DELTAS = `
  SELECT account_id, currency,
    SUM(CASE
      WHEN type IN ('income', 'third_party_repayment', 'adjustment') THEN amount
      WHEN type IN ('expense', 'investment', 'third_party', 'transfer') THEN -amount
      ELSE 0
    END) AS delta
  FROM transactions
  GROUP BY account_id, currency
`;

const SQL_ACCOUNT_TRANSFER_CREDITS = `
  SELECT to_account_id AS account_id, currency,
    SUM(CASE WHEN to_amount IS NOT NULL AND to_amount > 0 THEN to_amount ELSE 0 END) AS fx_credit,
    SUM(CASE WHEN to_amount IS NULL OR to_amount <= 0 THEN amount ELSE 0 END) AS same_ccy_credit
  FROM transactions
  WHERE type = 'transfer' AND to_account_id IS NOT NULL
  GROUP BY to_account_id, currency
`;

const SQL_CARD_TX_PREDICATE = `(
  account_id IN (SELECT id FROM accounts WHERE type = 'credit_card')
  OR (type = 'transfer' AND to_account_id IN (SELECT id FROM accounts WHERE type = 'credit_card'))
)`;

const SQL_BOOTSTRAP_TX_PREDICATE = `(
  (occurred_at >= ? AND occurred_at <= ?)
  OR (budget_month >= ? AND budget_month <= ?)
  OR ${SQL_CARD_TX_PREDICATE}
  OR installments_total >= 2
)`;

const SQL_MONTHLY_HISTORY_AGGREGATES = `
  SELECT type, currency, account_id, to_account_id,
    substr(occurred_at, 1, 7) AS occ_ym,
    budget_month,
    SUM(amount) AS total,
    SUM(CASE WHEN to_amount IS NOT NULL AND to_amount > 0 THEN to_amount ELSE 0 END) AS to_total
  FROM transactions
  WHERE type IN ('income', 'expense', 'investment', 'transfer')
    AND ((occurred_at >= ? AND occurred_at <= ?) OR (budget_month >= ? AND budget_month <= ?))
  GROUP BY type, currency, account_id, to_account_id, occ_ym, budget_month
`;

function buildAccountsWithBalancesFromDeltas(
  accounts: Account[],
  srcDeltas: AccountSourceDeltaRow[],
  transferCredits: AccountTransferCreditRow[]
): AccountWithBalance[] {
  const balanceMap = new Map<string, number>();
  const currencyMap = new Map<string, string>();
  for (const acc of accounts) {
    balanceMap.set(acc.id, acc.initial_balance);
    currencyMap.set(acc.id, acc.currency);
  }

  for (const row of srcDeltas) {
    if (currencyMap.get(row.account_id) === row.currency) {
      balanceMap.set(
        row.account_id,
        (balanceMap.get(row.account_id) ?? 0) + Number(row.delta ?? 0)
      );
    }
  }

  for (const row of transferCredits) {
    const dstCurrency = currencyMap.get(row.account_id);
    if (dstCurrency === undefined) continue;
    let credit = Number(row.fx_credit ?? 0);
    if (dstCurrency === row.currency) {
      credit += Number(row.same_ccy_credit ?? 0);
    }
    balanceMap.set(row.account_id, (balanceMap.get(row.account_id) ?? 0) + credit);
  }

  return accounts.map((acc) => ({
    ...acc,
    balance: round2(balanceMap.get(acc.id) ?? acc.initial_balance),
  }));
}

export async function loadAllDataSnapshot(db: D1Database): Promise<{
  accounts: Account[];
  categories: Category[];
  tags: Tag[];
  transactions: Transaction[];
  recurringItems: RecurringItem[];
}> {
  const [accRes, catRes, tagRes, txRes, ttRes, recRes] = await db.batch([
    db.prepare('SELECT * FROM accounts ORDER BY is_default DESC, created_at ASC, name ASC'),
    db.prepare('SELECT * FROM categories ORDER BY type ASC, name ASC'),
    db.prepare('SELECT * FROM tags ORDER BY name ASC'),
    db.prepare('SELECT * FROM transactions ORDER BY occurred_at DESC, created_at DESC'),
    db.prepare('SELECT transaction_id, tag_id FROM transaction_tags ORDER BY tag_id ASC'),
    db.prepare('SELECT * FROM recurring_items ORDER BY active DESC, day_of_month ASC, name ASC'),
  ]);

  const transactions = hydrateRowsWithTagRows(
    (txRes.results ?? []) as RawTransactionRow[],
    (ttRes.results ?? []) as Array<{ transaction_id: string; tag_id: string }>
  );

  return {
    accounts: (accRes.results ?? []) as Account[],
    categories: (catRes.results ?? []) as Category[],
    tags: (tagRes.results ?? []) as Tag[],
    transactions,
    recurringItems: (recRes.results ?? []) as RecurringItem[],
  };
}

export async function loadCardAlertSnapshot(db: D1Database): Promise<{
  accounts: Account[];
  cardTransactions: Transaction[];
  recurringItems: RecurringItem[];
}> {
  const [accRes, txRes, recRes] = await db.batch([
    db.prepare('SELECT * FROM accounts ORDER BY is_default DESC, created_at ASC, name ASC'),
    db.prepare(
      `SELECT * FROM transactions WHERE ${SQL_CARD_TX_PREDICATE} ORDER BY occurred_at DESC, created_at DESC`
    ),
    db.prepare('SELECT * FROM recurring_items WHERE active = 1 ORDER BY day_of_month ASC, name ASC'),
  ]);

  const cardTransactions: Transaction[] = ((txRes.results ?? []) as RawTransactionRow[]).map(
    (row) => ({ ...row, tags: [] })
  );

  return {
    accounts: (accRes.results ?? []) as Account[],
    cardTransactions,
    recurringItems: (recRes.results ?? []) as RecurringItem[],
  };
}

const SQL_PLANNED_LINKED_TOTALS = `
  SELECT t.planned_item_id AS planned_item_id, t.currency, SUM(t.amount) AS total, COUNT(*) AS cnt
  FROM transactions t
  JOIN planned_items p ON p.id = t.planned_item_id
  WHERE t.planned_item_id IS NOT NULL
    AND t.type = p.type
  GROUP BY t.planned_item_id, t.currency
`;

const SQL_CURRENT_MONTH_LIQUID_TXS = `
  SELECT id, account_id, type, amount, currency, description, category_id, occurred_at
  FROM transactions
  WHERE type IN ('expense', 'income')
    AND account_id NOT IN (SELECT id FROM accounts WHERE type = 'credit_card')
    AND substr(occurred_at, 1, 7) = ?
    AND planned_item_id IS NULL
`;

const SQL_VARIABLE_LIVING_WINDOW_TXS = `
  SELECT substr(occurred_at, 1, 7) AS ym, account_id, amount, currency, description, category_id
  FROM transactions
  WHERE type = 'expense'
    AND planned_item_id IS NULL
    AND (installments_total IS NULL OR installments_total <= 1)
    AND occurred_at >= ? AND occurred_at <= ?
`;

const PLANNER_SETTINGS_KEY = 'planner_settings';

function parsePlannerSettings(raw: string | null | undefined): PlannerSettings {
  if (!raw) {
    return { living_estimate_enabled: false, living_estimate_ars: null };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<PlannerSettings>;
    const enabled = Boolean(parsed.living_estimate_enabled);
    const amount =
      typeof parsed.living_estimate_ars === 'number' &&
      Number.isFinite(parsed.living_estimate_ars) &&
      parsed.living_estimate_ars > 0
        ? round2(parsed.living_estimate_ars)
        : null;
    return { living_estimate_enabled: enabled, living_estimate_ars: amount };
  } catch {
    return { living_estimate_enabled: false, living_estimate_ars: null };
  }
}

export async function loadBootstrapSnapshot(
  db: D1Database,
  options: {
    from: string;
    to: string;
    today?: string;
    includeMonthlyHistory?: boolean;
  }
): Promise<{
  accounts: Account[];
  accountsWithBalances: AccountWithBalance[];
  categories: Category[];
  tags: Tag[];
  recurringItems: RecurringItem[];
  plannedItems: PlannedItem[];
  plannedCommitments: PlannedCommitment[];
  plannerSettings: PlannerSettings;
  plannedLinkedRows: Array<{
    planned_item_id: string;
    currency: string;
    total: number;
    cnt: number;
  }>;
  currentMonthLiquidTxs: Array<{
    id: string;
    account_id: string;
    type: 'expense' | 'income';
    amount: number;
    currency: string;
    description: string;
    category_id: string | null;
    occurred_at: string;
  }>;
  variableLivingWindowTxs: Array<{
    ym: string;
    account_id: string;
    amount: number;
    currency: string;
    description: string;
    category_id: string | null;
  }>;
  transactions: Transaction[];
  thirdParty: { total_pending: number; by_person: ThirdPartyBalance[] };
  monthlyHistoryRows: MonthlyHistoryAggregateRow[];
}> {
  const fromYm = options.from.slice(0, 7);
  const toYm = options.to.slice(0, 7);
  const currentYm = (options.today ?? todayInTimezone()).slice(0, 7);
  const livingWindowStart = `${addMonths(currentYm, -3)}-01`;
  const livingWindowEnd = getMonthDateRange(currentYm).end;
  const includeMonthly = options.includeMonthlyHistory !== false;

  const stmts: D1PreparedStatement[] = [
    db.prepare('SELECT * FROM accounts ORDER BY is_default DESC, created_at ASC, name ASC'),
    db.prepare('SELECT * FROM categories ORDER BY type ASC, name ASC'),
    db.prepare('SELECT * FROM tags ORDER BY name ASC'),
    db.prepare('SELECT * FROM recurring_items ORDER BY active DESC, day_of_month ASC, name ASC'),
    db.prepare(SQL_ACCOUNT_SOURCE_DELTAS),
    db.prepare(SQL_ACCOUNT_TRANSFER_CREDITS),
    db.prepare(
      "SELECT type, amount, third_party_name FROM transactions WHERE type IN ('third_party', 'third_party_repayment')"
    ),
    db
      .prepare(
        `SELECT * FROM transactions WHERE ${SQL_BOOTSTRAP_TX_PREDICATE} ORDER BY occurred_at DESC, created_at DESC`
      )
      .bind(options.from, options.to, fromYm, toYm),
    db
      .prepare(
        `SELECT tt.transaction_id, tt.tag_id FROM transaction_tags tt WHERE tt.transaction_id IN (SELECT id FROM transactions WHERE ${SQL_BOOTSTRAP_TX_PREDICATE}) ORDER BY tt.tag_id ASC`
      )
      .bind(options.from, options.to, fromYm, toYm),
    db.prepare(
      "SELECT * FROM planned_items ORDER BY status ASC, target_month ASC, COALESCE(target_date, target_month || '-99') ASC, created_at ASC"
    ),
    db.prepare(SQL_PLANNED_LINKED_TOTALS),
    db.prepare(SQL_CURRENT_MONTH_LIQUID_TXS).bind(currentYm),
    db.prepare(
      'SELECT * FROM planned_item_commitments ORDER BY status ASC, due_date ASC, created_at ASC'
    ),
    db.prepare(SQL_VARIABLE_LIVING_WINDOW_TXS).bind(livingWindowStart, livingWindowEnd),
    db.prepare('SELECT value FROM app_settings WHERE key = ?').bind(PLANNER_SETTINGS_KEY),
  ];

  if (includeMonthly) {
    const months = resolveHistoryMonths(options.from, options.to);
    const histStartYm = months[0];
    const histEndYm = months[months.length - 1];
    const histStartDate = `${histStartYm}-01`;
    const histEndDate = getMonthDateRange(histEndYm).end;
    stmts.push(
      db
        .prepare(SQL_MONTHLY_HISTORY_AGGREGATES)
        .bind(histStartDate, histEndDate, histStartYm, histEndYm)
    );
  }

  const results = await db.batch(stmts);
  const accounts = (results[0].results ?? []) as Account[];
  const accountsWithBalances = buildAccountsWithBalancesFromDeltas(
    accounts,
    (results[4].results ?? []) as AccountSourceDeltaRow[],
    (results[5].results ?? []) as AccountTransferCreditRow[]
  );
  const thirdParty = computeThirdPartyBalances(
    (results[6].results ?? []) as Pick<Transaction, 'type' | 'amount' | 'third_party_name'>[]
  );
  const transactions = hydrateRowsWithTagRows(
    (results[7].results ?? []) as RawTransactionRow[],
    (results[8].results ?? []) as Array<{ transaction_id: string; tag_id: string }>
  );
  const plannedItems = (results[9].results ?? []) as PlannedItem[];
  const plannedLinkedRows = (results[10].results ?? []) as Array<{
    planned_item_id: string;
    currency: string;
    total: number;
    cnt: number;
  }>;
  const currentMonthLiquidTxs = (results[11].results ?? []) as Array<{
    id: string;
    account_id: string;
    type: 'expense' | 'income';
    amount: number;
    currency: string;
    description: string;
    category_id: string | null;
    occurred_at: string;
  }>;
  const plannedCommitments = (results[12].results ?? []) as PlannedCommitment[];
  const variableLivingWindowTxs = (results[13].results ?? []) as Array<{
    ym: string;
    account_id: string;
    amount: number;
    currency: string;
    description: string;
    category_id: string | null;
  }>;
  const settingsRows = (results[14].results ?? []) as Array<{ value: string }>;
  const plannerSettings = parsePlannerSettings(settingsRows[0]?.value);
  const monthlyHistoryRows = includeMonthly
    ? ((results[15].results ?? []) as MonthlyHistoryAggregateRow[])
    : [];

  return {
    accounts,
    accountsWithBalances,
    categories: (results[1].results ?? []) as Category[],
    tags: (results[2].results ?? []) as Tag[],
    recurringItems: (results[3].results ?? []) as RecurringItem[],
    plannedItems,
    plannedCommitments,
    plannerSettings,
    plannedLinkedRows,
    currentMonthLiquidTxs,
    variableLivingWindowTxs,
    transactions,
    thirdParty,
    monthlyHistoryRows,
  };
}

async function resolveTagIds(db: D1Database, rawTags: string[]): Promise<string[]> {
  const cleaned = rawTags
    .map((raw) => String(raw ?? '').trim().replace(/^#/, ''))
    .filter((s) => s.length > 0);
  if (cleaned.length === 0) return [];

  const uniqueRaw = Array.from(new Set(cleaned));
  const existingIds = new Set<string>();
  const CHUNK_SIZE = 80;
  for (let i = 0; i < uniqueRaw.length; i += CHUNK_SIZE) {
    const chunk = uniqueRaw.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const res = await db
      .prepare(`SELECT id FROM tags WHERE id IN (${placeholders})`)
      .bind(...chunk)
      .all<{ id: string }>();
    for (const row of res.results ?? []) {
      existingIds.add(row.id);
    }
  }

  const resolved: string[] = [];
  const seen = new Set<string>();
  for (const raw of cleaned) {
    const id = existingIds.has(raw) ? raw : slugifyTag(raw);
    if (id.length > 0 && !seen.has(id)) {
      seen.add(id);
      resolved.push(id);
    }
  }
  return resolved;
}

async function syncTransactionTags(
  db: D1Database,
  transactionId: string,
  rawTags: string[]
): Promise<void> {
  const uniqueSlugs = await resolveTagIds(db, rawTags);

  await db.prepare('DELETE FROM transaction_tags WHERE transaction_id = ?').bind(transactionId).run();
  if (uniqueSlugs.length === 0) return;

  const stmts: D1PreparedStatement[] = [];
  for (const slug of uniqueSlugs) {
    stmts.push(
      db.prepare('INSERT OR IGNORE INTO tags (id, name, color) VALUES (?, ?, ?)').bind(slug, slug, '#71717a')
    );
    stmts.push(
      db.prepare('INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) VALUES (?, ?)').bind(transactionId, slug)
    );
  }
  await db.batch(stmts);
}

const VALID_ACCOUNT_TYPES = new Set<AccountType>(['wallet', 'savings', 'credit_card', 'cash']);

async function generateUniqueId(
  db: D1Database,
  table: 'accounts' | 'categories',
  name: string,
  explicitId?: string
): Promise<string> {
  const base = slugifyId(explicitId || name);
  let candidate = base;
  let suffix = 2;
  while (true) {
    const existing = await db.prepare(`SELECT id FROM ${table} WHERE id = ?`).bind(candidate).first();
    if (!existing) return candidate;
    candidate = `${base}_${suffix}`;
    suffix++;
  }
}

export async function listAccountsWithBalances(db: D1Database): Promise<AccountWithBalance[]> {
  const [accRes, srcRes, creditRes] = await db.batch([
    db.prepare('SELECT * FROM accounts ORDER BY is_default DESC, created_at ASC, name ASC'),
    db.prepare(SQL_ACCOUNT_SOURCE_DELTAS),
    db.prepare(SQL_ACCOUNT_TRANSFER_CREDITS),
  ]);

  return buildAccountsWithBalancesFromDeltas(
    (accRes.results ?? []) as Account[],
    (srcRes.results ?? []) as AccountSourceDeltaRow[],
    (creditRes.results ?? []) as AccountTransferCreditRow[]
  );
}

export async function createAccount(db: D1Database, input: AccountInput): Promise<AccountWithBalance> {
  if (!VALID_ACCOUNT_TYPES.has(input.type)) {
    throw new ValidationError('Tipo de cuenta inválido');
  }
  const cleanName = input.name.trim().slice(0, 60);
  if (!cleanName) {
    throw new ValidationError('El nombre de la cuenta es obligatorio');
  }

  const currency = normalizeCurrency(input.currency, 'ARS');
  if (!currency) {
    throw new ValidationError(`Moneda inválida. Soportadas: ${SUPPORTED_CURRENCIES.join(', ')}`);
  }

  const id = await generateUniqueId(db, 'accounts', cleanName, input.id);
  const initialBalance =
    typeof input.initial_balance === 'number' && Number.isFinite(input.initial_balance)
      ? round2(input.initial_balance)
      : 0;
  const color = input.color?.trim() || defaultColorForAccountType(input.type);
  const createdAt = new Date().toISOString();

  let isDefault = input.type === 'credit_card' ? 0 : input.is_default ? 1 : 0;
  if (input.type !== 'credit_card' && isDefault === 0) {
    const existingDefault = await db
      .prepare("SELECT id FROM accounts WHERE type != 'credit_card' AND is_default = 1 LIMIT 1")
      .first();
    if (!existingDefault) {
      isDefault = 1;
    }
  }

  if (isDefault === 1) {
    await db.prepare('UPDATE accounts SET is_default = 0').run();
  }

  const dueDay = normalizeDueDay(input.due_day, input.type);
  const closingDay = normalizeClosingDay(input.closing_day, input.type);

  await db
    .prepare(
      `INSERT INTO accounts (id, name, type, currency, initial_balance, color, is_default, due_day, closing_day, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      cleanName,
      input.type,
      currency,
      initialBalance,
      color,
      isDefault,
      dueDay,
      closingDay,
      createdAt
    )
    .run();

  const accounts = await listAccountsWithBalances(db);
  const created = accounts.find((a) => a.id === id);
  if (!created) throw new Error('No se pudo recuperar la cuenta creada');
  return created;
}

export async function updateAccount(
  db: D1Database,
  id: string,
  patch: AccountPatch
): Promise<AccountWithBalance | null> {
  const existing = await db.prepare('SELECT * FROM accounts WHERE id = ?').bind(id).first<Account>();
  if (!existing) return null;

  const nextName = patch.name !== undefined ? patch.name.trim().slice(0, 60) : existing.name;
  if (!nextName) {
    throw new ValidationError('El nombre de la cuenta no puede quedar vacío');
  }

  const nextType = patch.type ?? existing.type;
  if (!VALID_ACCOUNT_TYPES.has(nextType)) {
    throw new ValidationError('Tipo de cuenta inválido');
  }

  let nextCurrency = existing.currency;
  if (patch.currency !== undefined) {
    const normalized = normalizeCurrency(patch.currency);
    if (!normalized) {
      throw new ValidationError(`Moneda inválida. Soportadas: ${SUPPORTED_CURRENCIES.join(', ')}`);
    }
    nextCurrency = normalized;
  }

  if (nextCurrency !== existing.currency) {
    const [refTx, refRec] = await Promise.all([
      db
        .prepare('SELECT COUNT(*) AS cnt FROM transactions WHERE account_id = ? OR to_account_id = ?')
        .bind(id, id)
        .first<{ cnt: number }>(),
      db
        .prepare('SELECT COUNT(*) AS cnt FROM recurring_items WHERE account_id = ?')
        .bind(id)
        .first<{ cnt: number }>(),
    ]);
    if ((refTx?.cnt ?? 0) > 0 || (refRec?.cnt ?? 0) > 0) {
      throw new ConflictError(
        'No se puede cambiar la moneda de una cuenta que ya tiene movimientos o gastos fijos vinculados.'
      );
    }
  }

  if (nextType === 'credit_card' && existing.type !== 'credit_card') {
    const [incompatTx, incompatRec, incompatPlan] = await Promise.all([
      db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM transactions WHERE account_id = ? AND type IN ('income', 'transfer', 'investment')"
        )
        .bind(id)
        .first<{ cnt: number }>(),
      db
        .prepare("SELECT COUNT(*) AS cnt FROM recurring_items WHERE account_id = ? AND type = 'income'")
        .bind(id)
        .first<{ cnt: number }>(),
      db
        .prepare("SELECT COUNT(*) AS cnt FROM planned_items WHERE account_id = ? AND type = 'income'")
        .bind(id)
        .first<{ cnt: number }>(),
    ]);
    if ((incompatTx?.cnt ?? 0) > 0 || (incompatRec?.cnt ?? 0) > 0 || (incompatPlan?.cnt ?? 0) > 0) {
      throw new ConflictError(
        'No se puede cambiar la cuenta a tarjeta de crédito porque tiene ingresos, transferencias o inversiones vinculados.'
      );
    }
  }

  const nextInitial =
    patch.initial_balance !== undefined && Number.isFinite(patch.initial_balance)
      ? round2(patch.initial_balance)
      : existing.initial_balance;
  const nextColor = patch.color !== undefined ? patch.color.trim() || existing.color : existing.color;

  let nextIsDefault =
    nextType === 'credit_card'
      ? 0
      : patch.is_default !== undefined
        ? patch.is_default
          ? 1
          : 0
        : existing.is_default;

  if (nextIsDefault === 1) {
    await db.prepare('UPDATE accounts SET is_default = 0 WHERE id != ?').bind(id).run();
  }

  const nextDueDay =
    patch.due_day !== undefined
      ? normalizeDueDay(patch.due_day, nextType)
      : normalizeDueDay(existing.due_day ?? null, nextType);
  const nextClosingDay =
    patch.closing_day !== undefined
      ? normalizeClosingDay(patch.closing_day, nextType)
      : normalizeClosingDay(existing.closing_day ?? null, nextType);

  await db
    .prepare(
      `UPDATE accounts
       SET name = ?, type = ?, currency = ?, initial_balance = ?, color = ?, is_default = ?, due_day = ?, closing_day = ?
       WHERE id = ?`
    )
    .bind(
      nextName,
      nextType,
      nextCurrency,
      nextInitial,
      nextColor,
      nextIsDefault,
      nextDueDay,
      nextClosingDay,
      id
    )
    .run();

  if (existing.is_default === 1 && nextIsDefault === 0) {
    const fallback = await db
      .prepare("SELECT id FROM accounts WHERE type != 'credit_card' AND id != ? ORDER BY created_at ASC LIMIT 1")
      .bind(id)
      .first<{ id: string }>();
    if (fallback) {
      await db.prepare('UPDATE accounts SET is_default = 1 WHERE id = ?').bind(fallback.id).run();
    }
  }

  const accounts = await listAccountsWithBalances(db);
  return accounts.find((a) => a.id === id) ?? null;
}

export async function deleteAccount(db: D1Database, id: string): Promise<boolean> {
  const existing = await db.prepare('SELECT * FROM accounts WHERE id = ?').bind(id).first<Account>();
  if (!existing) return false;

  const [txRefs, recRefs] = await Promise.all([
    db
      .prepare('SELECT COUNT(*) AS cnt FROM transactions WHERE account_id = ? OR to_account_id = ?')
      .bind(id, id)
      .first<{ cnt: number }>(),
    db
      .prepare('SELECT COUNT(*) AS cnt FROM recurring_items WHERE account_id = ?')
      .bind(id)
      .first<{ cnt: number }>(),
  ]);

  const txCount = txRefs?.cnt ?? 0;
  const recCount = recRefs?.cnt ?? 0;
  if (txCount > 0 || recCount > 0) {
    throw new ConflictError(
      `No se puede eliminar "${existing.name}" porque tiene ${txCount} movimientos y ${recCount} gastos fijos vinculados.`
    );
  }

  await db.prepare('DELETE FROM accounts WHERE id = ?').bind(id).run();

  if (existing.is_default === 1) {
    const fallback = await db
      .prepare("SELECT id FROM accounts WHERE type != 'credit_card' ORDER BY created_at ASC LIMIT 1")
      .first<{ id: string }>();
    if (fallback) {
      await db.prepare('UPDATE accounts SET is_default = 1 WHERE id = ?').bind(fallback.id).run();
    }
  }

  return true;
}

export async function updateAccountInitialBalance(
  db: D1Database,
  accountId: string,
  initialBalance: number
): Promise<Account | null> {
  return updateAccount(db, accountId, { initial_balance: initialBalance });
}

export async function reconcileAccountBalance(
  db: D1Database,
  accountId: string,
  realBalance: number,
  occurredAt: string,
  description?: string
): Promise<{ adjustment: Transaction | null; accounts: AccountWithBalance[] }> {
  if (!isValidIsoDate(occurredAt)) {
    throw new ValidationError('Fecha inválida (formato esperado YYYY-MM-DD)');
  }
  const accounts = await listAccountsWithBalances(db);
  const acc = accounts.find((a) => a.id === accountId);
  if (!acc) {
    throw new NotFoundError('Cuenta no encontrada');
  }

  const diff = round2(realBalance - acc.balance);
  if (diff === 0) {
    return { adjustment: null, accounts };
  }

  const adjustment = await createTransaction(db, {
    type: 'adjustment',
    amount: diff,
    currency: acc.currency,
    account_id: accountId,
    description: description?.trim() || 'Conciliación de saldo',
    occurred_at: occurredAt,
    source: 'reconcile',
  });

  const updatedAccounts = await listAccountsWithBalances(db);
  return { adjustment, accounts: updatedAccounts };
}

export async function payCardStatement(
  db: D1Database,
  input: PayStatementInput
): Promise<{
  transfer: Transaction;
  feesTx: Transaction | null;
  accounts: AccountWithBalance[];
  cardStatements: CardStatement[];
}> {
  if (!isValidYearMonth(input.statement_month)) {
    throw new ValidationError('Mes de resumen inválido (formato esperado YYYY-MM)');
  }
  if (!isValidIsoDate(input.occurred_at)) {
    throw new ValidationError('Fecha inválida (formato esperado YYYY-MM-DD)');
  }
  const baseAmount = Number(input.amount);
  if (!Number.isFinite(baseAmount) || baseAmount < 0) {
    throw new ValidationError('Monto inválido para pago de resumen');
  }
  const rawFees = input.fees_amount ?? 0;
  if (!Number.isFinite(rawFees) || rawFees < 0) {
    throw new ValidationError('Monto de sellos/impuestos inválido');
  }
  const feesAmount = rawFees > 0 ? round2(rawFees) : 0;
  const roundedBase = round2(baseAmount);
  if (roundedBase + feesAmount <= 0) {
    throw new ValidationError('El total a pagar debe ser mayor a 0');
  }

  const accRes = await db
    .prepare('SELECT * FROM accounts ORDER BY is_default DESC, created_at ASC, name ASC')
    .all<Account>();
  const allAccounts = accRes.results ?? [];
  const card = allAccounts.find((a) => a.id === input.card_account_id && a.type === 'credit_card');
  if (!card) {
    throw new NotFoundError('Tarjeta no encontrada');
  }

  const explicitFromId = input.from_account_id?.trim() ?? '';
  let fromAcc: Account | undefined;
  if (explicitFromId) {
    fromAcc = allAccounts.find((a) => a.id === explicitFromId && a.type !== 'credit_card');
    if (!fromAcc) {
      throw new ValidationError('La cuenta origen seleccionada no existe o es una tarjeta de crédito');
    }
  } else {
    const candidate = pickDefaultLiquidAccount(allAccounts, card.currency) ?? undefined;
    if (!candidate) {
      throw new ValidationError('Creá al menos una cuenta líquida antes de registrar el pago del resumen.');
    }
    if (
      candidate.currency !== card.currency &&
      !(
        typeof input.source_amount === 'number' &&
        Number.isFinite(input.source_amount) &&
        input.source_amount > 0
      )
    ) {
      throw new ValidationError(
        `No tenés una cuenta líquida en ${card.currency} para pagar esta tarjeta.`
      );
    }
    fromAcc = candidate;
  }

  const totalCardSettled = round2(roundedBase + feesAmount);
  const isCrossCurrency = fromAcc.currency !== card.currency;
  let transferAmount = totalCardSettled;
  let transferCurrency = card.currency;
  let transferToAmount: number | null = null;

  if (isCrossCurrency) {
    const rawSource = input.source_amount;
    if (typeof rawSource !== 'number' || !Number.isFinite(rawSource) || rawSource <= 0) {
      throw new ValidationError(
        'Al pagar una tarjeta en otra moneda debés ingresar el monto debitado en moneda origen (source_amount).'
      );
    }
    transferAmount = round2(rawSource);
    transferCurrency = fromAcc.currency;
    transferToAmount = totalCardSettled;
  }

  const createdAt = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];
  let feesTx: Transaction | null = null;

  if (feesAmount > 0) {
    const otrosRow = await db.prepare("SELECT id FROM categories WHERE id = 'otros'").first<{ id: string }>();
    const feesCategoryId = otrosRow ? 'otros' : null;
    const feesId = shortId();
    const feesDesc = `Sellos e impuestos resumen ${input.statement_month}`;
    stmts.push(
      db
        .prepare(
          `INSERT INTO transactions (
            id, type, amount, currency, account_id, to_account_id, to_amount, category_id,
            description, occurred_at, source, raw_input, telegram_message_id,
            installments_total, first_installment_month, statement_month, budget_month, third_party_name, linked_group_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          feesId,
          'expense',
          feesAmount,
          card.currency,
          card.id,
          null,
          null,
          feesCategoryId,
          feesDesc,
          input.occurred_at,
          'web_statement_pay',
          null,
          null,
          null,
          null,
          input.statement_month,
          null,
          null,
          null,
          createdAt
        )
    );
    feesTx = {
      id: feesId,
      type: 'expense',
      amount: feesAmount,
      currency: card.currency,
      account_id: card.id,
      to_account_id: null,
      to_amount: null,
      category_id: feesCategoryId,
      description: feesDesc,
      occurred_at: input.occurred_at,
      source: 'web_statement_pay',
      raw_input: null,
      telegram_message_id: null,
      installments_total: null,
      first_installment_month: null,
      statement_month: input.statement_month,
      budget_month: null,
      third_party_name: null,
      linked_group_id: null,
      tags: [],
      created_at: createdAt,
    };
  }

  const transferId = shortId();
  const transferDesc =
    input.description?.trim() ||
    (isCrossCurrency
      ? `Pago resumen ${card.name} ${input.statement_month} (${formatCurrency(totalCardSettled, card.currency)})`
      : `Pago resumen ${card.name} ${input.statement_month}`);
  stmts.push(
    db
      .prepare(
        `INSERT INTO transactions (
          id, type, amount, currency, account_id, to_account_id, to_amount, category_id,
          description, occurred_at, source, raw_input, telegram_message_id,
          installments_total, first_installment_month, statement_month, budget_month, third_party_name, linked_group_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        transferId,
        'transfer',
        transferAmount,
        transferCurrency,
        fromAcc.id,
        card.id,
        transferToAmount,
        null,
        transferDesc,
        input.occurred_at,
        'web_statement_pay',
        null,
        null,
        null,
        null,
        input.statement_month,
        null,
        null,
        null,
        createdAt
      )
  );

  await db.batch(stmts);

  const transfer: Transaction = {
    id: transferId,
    type: 'transfer',
    amount: transferAmount,
    currency: transferCurrency,
    account_id: fromAcc.id,
    to_account_id: card.id,
    to_amount: transferToAmount,
    category_id: null,
    description: transferDesc,
    occurred_at: input.occurred_at,
    source: 'web_statement_pay',
    raw_input: null,
    telegram_message_id: null,
    installments_total: null,
    first_installment_month: null,
    statement_month: input.statement_month,
    budget_month: null,
    third_party_name: null,
    linked_group_id: null,
    tags: [],
    created_at: createdAt,
  };

  const [snapAccRes, srcRes, creditRes, cardTxRes, cardTagRes, recRes] = await db.batch([
    db.prepare('SELECT * FROM accounts ORDER BY is_default DESC, created_at ASC, name ASC'),
    db.prepare(SQL_ACCOUNT_SOURCE_DELTAS),
    db.prepare(SQL_ACCOUNT_TRANSFER_CREDITS),
    db.prepare(
      `SELECT * FROM transactions WHERE ${SQL_CARD_TX_PREDICATE} ORDER BY occurred_at DESC, created_at DESC`
    ),
    db.prepare(
      `SELECT tt.transaction_id, tt.tag_id FROM transaction_tags tt WHERE tt.transaction_id IN (SELECT id FROM transactions WHERE ${SQL_CARD_TX_PREDICATE}) ORDER BY tt.tag_id ASC`
    ),
    db.prepare('SELECT * FROM recurring_items ORDER BY active DESC, day_of_month ASC, name ASC'),
  ]);
  const accounts = (snapAccRes.results ?? []) as Account[];
  const accountsWithBalances = buildAccountsWithBalancesFromDeltas(
    accounts,
    (srcRes.results ?? []) as AccountSourceDeltaRow[],
    (creditRes.results ?? []) as AccountTransferCreditRow[]
  );
  const balanceMap = new Map(accountsWithBalances.map((a) => [a.id, a.balance]));
  const cardTransactions = hydrateRowsWithTagRows(
    (cardTxRes.results ?? []) as RawTransactionRow[],
    (cardTagRes.results ?? []) as Array<{ transaction_id: string; tag_id: string }>
  );
  const recurringItems = (recRes.results ?? []) as RecurringItem[];
  return {
    transfer,
    feesTx,
    accounts: accountsWithBalances,
    cardStatements: computeCardStatements(
      accounts,
      cardTransactions,
      input.statement_month,
      recurringItems,
      undefined,
      balanceMap
    ),
  };
}

export async function listCategories(db: D1Database): Promise<Category[]> {
  const res = await db.prepare('SELECT * FROM categories ORDER BY type ASC, name ASC').all<Category>();
  return res.results ?? [];
}

export async function createCategory(db: D1Database, input: CategoryInput): Promise<Category> {
  const cleanName = input.name.trim().slice(0, 60);
  if (!cleanName) throw new ValidationError('Nombre de categoría obligatorio');
  if (input.type && !VALID_CATEGORY_TYPES.has(input.type)) {
    throw new ValidationError('Tipo de categoría inválido');
  }
  const id = await generateUniqueId(db, 'categories', cleanName, input.id);
  const icon = input.icon.trim() || '📦';
  const color = input.color.trim() || '#9E9E9E';
  const type: CategoryType = input.type ?? 'expense';

  await db
    .prepare('INSERT INTO categories (id, name, icon, type, color) VALUES (?, ?, ?, ?, ?)')
    .bind(id, cleanName, icon, type, color)
    .run();

  const row = await db.prepare('SELECT * FROM categories WHERE id = ?').bind(id).first<Category>();
  if (!row) throw new Error('No se pudo crear la categoría');
  return row;
}

export async function updateCategory(
  db: D1Database,
  id: string,
  patch: CategoryPatch
): Promise<Category | null> {
  const existing = await db.prepare('SELECT * FROM categories WHERE id = ?').bind(id).first<Category>();
  if (!existing) return null;

  const nextName = patch.name !== undefined ? patch.name.trim().slice(0, 60) : existing.name;
  if (!nextName) throw new ValidationError('Nombre de categoría inválido');
  if (patch.type !== undefined && !VALID_CATEGORY_TYPES.has(patch.type)) {
    throw new ValidationError('Tipo de categoría inválido');
  }
  const nextIcon = patch.icon !== undefined ? patch.icon.trim() || existing.icon : existing.icon;
  const nextColor = patch.color !== undefined ? patch.color.trim() || existing.color : existing.color;
  const nextType = patch.type ?? existing.type;

  await db
    .prepare('UPDATE categories SET name = ?, icon = ?, type = ?, color = ? WHERE id = ?')
    .bind(nextName, nextIcon, nextType, nextColor, id)
    .run();

  return db.prepare('SELECT * FROM categories WHERE id = ?').bind(id).first<Category>();
}

export async function deleteCategory(db: D1Database, id: string): Promise<boolean> {
  const existing = await db.prepare('SELECT * FROM categories WHERE id = ?').bind(id).first<Category>();
  if (!existing) return false;

  const [txRefs, recRefs, planRefs] = await Promise.all([
    db.prepare('SELECT COUNT(*) AS cnt FROM transactions WHERE category_id = ?').bind(id).first<{ cnt: number }>(),
    db.prepare('SELECT COUNT(*) AS cnt FROM recurring_items WHERE category_id = ?').bind(id).first<{ cnt: number }>(),
    db.prepare('SELECT COUNT(*) AS cnt FROM planned_items WHERE category_id = ?').bind(id).first<{ cnt: number }>(),
  ]);

  const txCount = txRefs?.cnt ?? 0;
  const recCount = recRefs?.cnt ?? 0;
  const planCount = planRefs?.cnt ?? 0;
  if (txCount > 0 || recCount > 0 || planCount > 0) {
    const parts: string[] = [];
    if (txCount > 0) parts.push(`${txCount} movimientos`);
    if (recCount > 0) parts.push(`${recCount} gastos fijos`);
    if (planCount > 0) parts.push(`${planCount} planes`);
    throw new ConflictError(
      `No se puede eliminar "${existing.name}" porque tiene ${parts.join(', ')} vinculados.`
    );
  }

  await db.prepare('DELETE FROM categories WHERE id = ?').bind(id).run();
  return true;
}

export async function listTags(db: D1Database): Promise<Tag[]> {
  const res = await db.prepare('SELECT * FROM tags ORDER BY name ASC').all<Tag>();
  return res.results ?? [];
}

export async function createTag(db: D1Database, name: string, color = '#71717a'): Promise<Tag> {
  const id = slugifyTag(name);
  if (!id) throw new ValidationError('Nombre de etiqueta inválido');
  const displayName = name.trim().replace(/^#/, '') || id;
  await db
    .prepare(
      'INSERT INTO tags (id, name, color) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, color = excluded.color'
    )
    .bind(id, displayName, color)
    .run();
  const row = await db.prepare('SELECT * FROM tags WHERE id = ?').bind(id).first<Tag>();
  if (!row) throw new Error('No se pudo crear la etiqueta');
  return row;
}

export async function updateTag(db: D1Database, id: string, patch: TagPatch): Promise<Tag | null> {
  const existing = await db.prepare('SELECT * FROM tags WHERE id = ?').bind(id).first<Tag>();
  if (!existing) return null;

  const nextName =
    patch.name !== undefined ? patch.name.trim().replace(/^#/, '') || existing.name : existing.name;
  const nextColor = patch.color !== undefined ? patch.color.trim() || existing.color : existing.color;

  await db.prepare('UPDATE tags SET name = ?, color = ? WHERE id = ?').bind(nextName, nextColor, id).run();
  return db.prepare('SELECT * FROM tags WHERE id = ?').bind(id).first<Tag>();
}

export async function deleteTag(db: D1Database, id: string): Promise<boolean> {
  const res = await db.prepare('DELETE FROM tags WHERE id = ?').bind(id).run();
  return (res.meta.changes ?? 0) > 0;
}

function assertAccountAllowsTransactionType(account: Account, txType: TransactionType): void {
  if (account.type !== 'credit_card') return;
  if (txType === 'income') {
    throw new ValidationError('Un ingreso no puede registrarse en una tarjeta de crédito');
  }
  if (txType === 'transfer') {
    throw new ValidationError('Una transferencia no puede salir desde una tarjeta de crédito');
  }
  if (txType === 'investment') {
    throw new ValidationError('Una inversión no puede registrarse en una tarjeta de crédito');
  }
}

async function validateCategoryForFlow(
  db: D1Database,
  flowType: 'expense' | 'income',
  rawCategoryId: string | null | undefined
): Promise<string | null> {
  if (rawCategoryId === undefined || rawCategoryId === null) return null;
  const trimmed = String(rawCategoryId).trim();
  if (!trimmed) return null;

  const cat = await db
    .prepare('SELECT id, type FROM categories WHERE id = ?')
    .bind(trimmed)
    .first<{ id: string; type: CategoryType }>();
  if (!cat) {
    throw new ValidationError('La categoría seleccionada no existe');
  }
  if (flowType === 'income' && cat.type === 'expense') {
    throw new ValidationError('La categoría seleccionada es solo para gastos');
  }
  if (flowType === 'expense' && cat.type === 'income') {
    throw new ValidationError('La categoría seleccionada es solo para ingresos');
  }
  return cat.id;
}

async function keepOrClearCategoryForFlow(
  db: D1Database,
  flowType: 'expense' | 'income',
  existingCategoryId: string | null
): Promise<string | null> {
  if (!existingCategoryId) return null;
  const cat = await db
    .prepare('SELECT id, type FROM categories WHERE id = ?')
    .bind(existingCategoryId)
    .first<{ id: string; type: CategoryType }>();
  if (!cat) return null;
  if (flowType === 'income' && cat.type === 'expense') return null;
  if (flowType === 'expense' && cat.type === 'income') return null;
  return cat.id;
}

async function resolveTransferDestination(
  db: D1Database,
  params: {
    fromAccountId: string;
    fromCurrency: string;
    toAccountId: string | null | undefined;
    amount: number;
    toAmountInput: number | null | undefined;
    enforceSameCurrencyToAmount: boolean;
  }
): Promise<{ toAccountId: string; toAmount: number | null; toAccountType: AccountType }> {
  if (!params.toAccountId || params.toAccountId === params.fromAccountId) {
    throw new ValidationError('Cuenta destino inválida para transferencia');
  }
  const toAcc = await db
    .prepare('SELECT * FROM accounts WHERE id = ?')
    .bind(params.toAccountId)
    .first<Account>();
  if (!toAcc) {
    throw new ValidationError('La cuenta destino no existe');
  }
  if (toAcc.currency === params.fromCurrency) {
    if (
      params.enforceSameCurrencyToAmount &&
      params.toAmountInput !== undefined &&
      params.toAmountInput !== null
    ) {
      const parsed = Number(params.toAmountInput);
      if (
        !Number.isFinite(parsed) ||
        parsed <= 0 ||
        Math.abs(round2(parsed) - params.amount) > 0.01
      ) {
        throw new ValidationError(
          'En transferencias en la misma moneda, to_amount debe coincidir con el monto o quedar vacío'
        );
      }
    }
    return { toAccountId: toAcc.id, toAmount: null, toAccountType: toAcc.type };
  }

  const parsedToAmount =
    params.toAmountInput !== undefined && params.toAmountInput !== null
      ? Number(params.toAmountInput)
      : NaN;
  if (!Number.isFinite(parsedToAmount) || parsedToAmount <= 0) {
    throw new ValidationError(
      'En transferencias entre distintas monedas debés indicar el monto recibido (to_amount).'
    );
  }
  return { toAccountId: toAcc.id, toAmount: round2(parsedToAmount), toAccountType: toAcc.type };
}

export async function createTransaction(db: D1Database, input: TransactionInput): Promise<Transaction> {
  if (!VALID_TX_TYPES.has(input.type)) {
    throw new ValidationError('Tipo de movimiento inválido');
  }
  const description = input.description.trim();
  if (!description) {
    throw new ValidationError('La descripción es obligatoria');
  }
  if (!isValidIsoDate(input.occurred_at)) {
    throw new ValidationError('Fecha inválida (formato esperado YYYY-MM-DD)');
  }
  const rawAmount = Number(input.amount);
  if (!Number.isFinite(rawAmount)) {
    throw new ValidationError('Monto inválido');
  }
  const amount = round2(rawAmount);
  if (input.type === 'adjustment' ? amount === 0 : amount <= 0) {
    throw new ValidationError('Monto inválido');
  }

  const account = await db
    .prepare('SELECT * FROM accounts WHERE id = ?')
    .bind(input.account_id)
    .first<Account>();
  if (!account) {
    throw new ValidationError('La cuenta seleccionada no existe');
  }
  assertAccountAllowsTransactionType(account, input.type);

  if (input.currency !== undefined && input.currency !== null && input.currency.trim() !== '') {
    const normalized = normalizeCurrency(input.currency);
    if (!normalized) {
      throw new ValidationError(`Moneda inválida. Soportadas: ${SUPPORTED_CURRENCIES.join(', ')}`);
    }
    if (normalized !== account.currency) {
      throw new ValidationError(
        `La moneda (${normalized}) no coincide con la moneda de la cuenta (${account.currency})`
      );
    }
  }
  const currency = account.currency;

  let toAccountId: string | null = null;
  let toAmount: number | null = null;
  let toAccountType: AccountType | null = null;
  if (input.type === 'transfer') {
    const resolved = await resolveTransferDestination(db, {
      fromAccountId: input.account_id,
      fromCurrency: currency,
      toAccountId: input.to_account_id,
      amount,
      toAmountInput: input.to_amount,
      enforceSameCurrencyToAmount: true,
    });
    toAccountId = resolved.toAccountId;
    toAmount = resolved.toAmount;
    toAccountType = resolved.toAccountType;
  }

  let budgetMonth: string | null = null;
  if (input.budget_month !== undefined && input.budget_month !== null && input.budget_month.trim() !== '') {
    const trimmed = input.budget_month.trim();
    if (!isValidYearMonth(trimmed)) {
      throw new ValidationError('Mes contable inválido (formato esperado YYYY-MM)');
    }
    budgetMonth = trimmed !== input.occurred_at.slice(0, 7) ? trimmed : null;
  }

  let statementMonth: string | null = null;
  if (
    input.statement_month !== undefined &&
    input.statement_month !== null &&
    input.statement_month.trim() !== ''
  ) {
    const trimmed = input.statement_month.trim();
    if (!isValidYearMonth(trimmed)) {
      throw new ValidationError('Mes de resumen inválido (formato esperado YYYY-MM)');
    }
    const allowsStatementMonth =
      account.type === 'credit_card' ||
      (input.type === 'transfer' && toAccountType === 'credit_card');
    if (allowsStatementMonth) {
      statementMonth = trimmed;
    }
  }

  const categoryId =
    input.type === 'expense' || input.type === 'income'
      ? await validateCategoryForFlow(db, input.type, input.category_id)
      : null;

  const allowsInstallments =
    (input.type === 'expense' || input.type === 'third_party') && account.type === 'credit_card';
  const rawInstallments =
    input.installments_total !== undefined && input.installments_total !== null
      ? Math.trunc(Number(input.installments_total))
      : null;
  if (
    rawInstallments !== null &&
    Number.isFinite(rawInstallments) &&
    rawInstallments >= 2 &&
    !allowsInstallments
  ) {
    throw new ValidationError('Las cuotas solo aplican a compras con tarjeta de crédito');
  }
  const installmentsTotal =
    allowsInstallments &&
    rawInstallments !== null &&
    Number.isFinite(rawInstallments) &&
    rawInstallments >= 2
      ? rawInstallments
      : null;

  const defaultFirstMonth = defaultCardStatementMonth(input.occurred_at, account.closing_day);
  const firstInstallmentMonth = installmentsTotal
    ? (normalizeMonth(input.first_installment_month) ?? defaultFirstMonth)
    : null;

  const allowsThirdParty = input.type === 'third_party' || input.type === 'third_party_repayment';
  const thirdPartyName = allowsThirdParty ? (input.third_party_name?.trim() || null) : null;

  const plannedItemId = await validateTransactionPlannedItem(db, input.type, input.planned_item_id);

  const id = input.id ?? shortId();
  const createdAt = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO transactions (
        id, type, amount, currency, account_id, to_account_id, to_amount, category_id,
        description, occurred_at, source, raw_input, telegram_message_id,
        installments_total, first_installment_month, statement_month, budget_month, third_party_name, linked_group_id, planned_item_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      input.type,
      amount,
      currency,
      input.account_id,
      toAccountId,
      toAmount,
      categoryId,
      description,
      input.occurred_at,
      input.source,
      input.raw_input ?? null,
      input.telegram_message_id ?? null,
      installmentsTotal,
      firstInstallmentMonth,
      statementMonth,
      budgetMonth,
      thirdPartyName,
      input.linked_group_id ?? null,
      plannedItemId,
      createdAt
    )
    .run();

  if (input.tags && input.tags.length > 0) {
    await syncTransactionTags(db, id, input.tags);
  }

  const row = await getTransactionById(db, id);
  if (!row) throw new Error('Failed to retrieve created transaction');
  return row;
}

export async function createSharedPurchase(
  db: D1Database,
  input: SharedPurchaseInput
): Promise<{ linked_group_id: string; transactions: Transaction[] }> {
  const description = input.description.trim();
  const thirdPartyName = input.third_party_name.trim();
  if (!description || !thirdPartyName) {
    throw new ValidationError('Descripción y nombre de tercero son obligatorios');
  }
  if (!isValidIsoDate(input.occurred_at)) {
    throw new ValidationError('Fecha inválida (formato esperado YYYY-MM-DD)');
  }
  if (
    !Number.isFinite(input.own_amount) ||
    !Number.isFinite(input.third_party_amount) ||
    input.own_amount < 0 ||
    input.third_party_amount <= 0
  ) {
    throw new ValidationError('Montos inválidos para compra compartida');
  }

  const account = await db
    .prepare('SELECT * FROM accounts WHERE id = ?')
    .bind(input.account_id)
    .first<Account>();
  if (!account) {
    throw new ValidationError('La cuenta seleccionada no existe');
  }

  if (input.currency !== undefined && input.currency !== null && input.currency.trim() !== '') {
    const normalized = normalizeCurrency(input.currency);
    if (!normalized) {
      throw new ValidationError(`Moneda inválida. Soportadas: ${SUPPORTED_CURRENCIES.join(', ')}`);
    }
    if (normalized !== account.currency) {
      throw new ValidationError(
        `La moneda (${normalized}) no coincide con la moneda de la cuenta (${account.currency})`
      );
    }
  }
  const currency = account.currency;

  let statementMonth: string | null = null;
  if (
    input.statement_month !== undefined &&
    input.statement_month !== null &&
    input.statement_month.trim() !== ''
  ) {
    const trimmed = input.statement_month.trim();
    if (!isValidYearMonth(trimmed)) {
      throw new ValidationError('Mes de resumen inválido (formato esperado YYYY-MM)');
    }
    if (account.type === 'credit_card') {
      statementMonth = trimmed;
    }
  }

  const ownAmount = round2(input.own_amount);
  const thirdAmount = round2(input.third_party_amount);

  let ownCategoryId: string | null = null;
  if (ownAmount > 0) {
    ownCategoryId = await validateCategoryForFlow(db, 'expense', input.category_id);
    if (!ownCategoryId) {
      const otrosRow = await db.prepare("SELECT id FROM categories WHERE id = 'otros'").first<{ id: string }>();
      ownCategoryId = otrosRow ? 'otros' : null;
    }
  }

  const rawInstallments =
    input.installments_total !== undefined && input.installments_total !== null
      ? Math.trunc(Number(input.installments_total))
      : null;
  if (
    rawInstallments !== null &&
    Number.isFinite(rawInstallments) &&
    rawInstallments >= 2 &&
    account.type !== 'credit_card'
  ) {
    throw new ValidationError('Las cuotas solo aplican a compras con tarjeta de crédito');
  }
  const installmentsTotal =
    account.type === 'credit_card' &&
    rawInstallments !== null &&
    Number.isFinite(rawInstallments) &&
    rawInstallments >= 2
      ? rawInstallments
      : null;
  const defaultFirstMonth = defaultCardStatementMonth(input.occurred_at, account.closing_day);
  const firstInstallmentMonth = installmentsTotal
    ? (normalizeMonth(input.first_installment_month) ?? defaultFirstMonth)
    : null;

  const ownPlannedItemId =
    ownAmount > 0
      ? await validateTransactionPlannedItem(db, 'expense', input.planned_item_id)
      : null;

  const uniqueTags = await resolveTagIds(db, input.tags ?? []);

  const linkedGroupId = shortId();
  const createdAt = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];
  const created: Transaction[] = [];

  for (const slug of uniqueTags) {
    stmts.push(
      db.prepare('INSERT OR IGNORE INTO tags (id, name, color) VALUES (?, ?, ?)').bind(slug, slug, '#71717a')
    );
  }

  const pushSharedTx = (params: {
    type: 'expense' | 'third_party';
    amount: number;
    category_id: string | null;
    desc: string;
    third_party_name: string | null;
    planned_item_id: string | null;
  }) => {
    const txId = shortId();
    stmts.push(
      db
        .prepare(
          `INSERT INTO transactions (
            id, type, amount, currency, account_id, to_account_id, category_id,
            description, occurred_at, source, raw_input, telegram_message_id,
            installments_total, first_installment_month, statement_month, budget_month, third_party_name, linked_group_id, planned_item_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          txId,
          params.type,
          params.amount,
          currency,
          account.id,
          null,
          params.category_id,
          params.desc,
          input.occurred_at,
          input.source,
          input.raw_input ?? null,
          input.telegram_message_id ?? null,
          installmentsTotal,
          firstInstallmentMonth,
          statementMonth,
          null,
          params.third_party_name,
          linkedGroupId,
          params.planned_item_id,
          createdAt
        )
    );
    for (const slug of uniqueTags) {
      stmts.push(
        db
          .prepare('INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) VALUES (?, ?)')
          .bind(txId, slug)
      );
    }
    created.push({
      id: txId,
      type: params.type,
      amount: params.amount,
      currency,
      account_id: account.id,
      to_account_id: null,
      to_amount: null,
      category_id: params.category_id,
      description: params.desc,
      occurred_at: input.occurred_at,
      source: input.source,
      raw_input: input.raw_input ?? null,
      telegram_message_id: input.telegram_message_id ?? null,
      installments_total: installmentsTotal,
      first_installment_month: firstInstallmentMonth,
      statement_month: statementMonth,
      budget_month: null,
      third_party_name: params.third_party_name,
      linked_group_id: linkedGroupId,
      planned_item_id: params.planned_item_id,
      tags: [...uniqueTags],
      created_at: createdAt,
    });
  };

  if (ownAmount > 0) {
    pushSharedTx({
      type: 'expense',
      amount: ownAmount,
      category_id: ownCategoryId,
      desc: `${description} (mi parte)`,
      third_party_name: null,
      planned_item_id: ownPlannedItemId,
    });
  }

  if (thirdAmount > 0) {
    pushSharedTx({
      type: 'third_party',
      amount: thirdAmount,
      category_id: null,
      desc: `${description} (parte ${thirdPartyName})`,
      third_party_name: thirdPartyName,
      planned_item_id: null,
    });
  }

  if (stmts.length > 0) {
    await db.batch(stmts);
  }

  return { linked_group_id: linkedGroupId, transactions: created };
}

export async function getTransactionById(db: D1Database, id: string): Promise<Transaction | null> {
  const row = await db.prepare('SELECT * FROM transactions WHERE id = ?').bind(id).first<RawTransactionRow>();
  if (!row) return null;
  const hydrated = await hydrateTransactionTags(db, [row]);
  return hydrated[0] ?? null;
}

export async function getTransactionsByIds(db: D1Database, ids: string[]): Promise<Transaction[]> {
  const uniqueIds = Array.from(new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0)));
  if (uniqueIds.length === 0) return [];

  const rows: RawTransactionRow[] = [];
  const CHUNK_SIZE = 80;
  for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const res = await db
      .prepare(`SELECT * FROM transactions WHERE id IN (${placeholders})`)
      .bind(...chunk)
      .all<RawTransactionRow>();
    if (res.results) {
      rows.push(...res.results);
    }
  }

  return hydrateTransactionTags(db, rows);
}

export async function updateTransaction(
  db: D1Database,
  id: string,
  patch: Partial<
    Pick<
      Transaction,
      | 'type'
      | 'amount'
      | 'currency'
      | 'account_id'
      | 'to_account_id'
      | 'to_amount'
      | 'category_id'
      | 'description'
      | 'occurred_at'
      | 'installments_total'
      | 'first_installment_month'
      | 'statement_month'
      | 'budget_month'
      | 'third_party_name'
      | 'planned_item_id'
      | 'tags'
    >
  >
): Promise<Transaction | null> {
  const existing = await getTransactionById(db, id);
  if (!existing) return null;

  const nextType = patch.type ?? existing.type;
  if (!VALID_TX_TYPES.has(nextType)) {
    throw new ValidationError('Tipo de movimiento inválido');
  }

  const rawAmount = patch.amount !== undefined ? Number(patch.amount) : existing.amount;
  if (!Number.isFinite(rawAmount)) {
    throw new ValidationError('Monto inválido');
  }
  const nextAmount = round2(rawAmount);
  if (nextType === 'adjustment' ? nextAmount === 0 : nextAmount <= 0) {
    throw new ValidationError('Monto inválido');
  }

  const nextDescription =
    patch.description !== undefined ? patch.description.trim() : existing.description;
  if (!nextDescription) {
    throw new ValidationError('La descripción es obligatoria');
  }

  const nextOccurredAt = patch.occurred_at ?? existing.occurred_at;
  if (patch.occurred_at !== undefined && !isValidIsoDate(nextOccurredAt)) {
    throw new ValidationError('Fecha inválida (formato esperado YYYY-MM-DD)');
  }

  const nextAccountId = patch.account_id ?? existing.account_id;
  const targetAcc = await db
    .prepare('SELECT * FROM accounts WHERE id = ?')
    .bind(nextAccountId)
    .first<Account>();
  if (!targetAcc) {
    throw new ValidationError('La cuenta seleccionada no existe');
  }
  assertAccountAllowsTransactionType(targetAcc, nextType);

  let nextCurrency = targetAcc.currency;
  if (patch.currency !== undefined) {
    const normalized = normalizeCurrency(patch.currency);
    if (!normalized) {
      throw new ValidationError(`Moneda inválida. Soportadas: ${SUPPORTED_CURRENCIES.join(', ')}`);
    }
    if (normalized !== targetAcc.currency) {
      throw new ValidationError(
        `La moneda (${normalized}) no coincide con la moneda de la cuenta (${targetAcc.currency})`
      );
    }
    nextCurrency = normalized;
  }

  let nextToAccountId: string | null = null;
  let nextToAmount: number | null = null;
  let nextToAccountType: AccountType | null = null;
  if (nextType === 'transfer') {
    const candidateToId =
      patch.to_account_id !== undefined ? patch.to_account_id : existing.to_account_id;
    const candidateToAmount =
      patch.to_amount !== undefined ? patch.to_amount : existing.to_amount;
    const resolved = await resolveTransferDestination(db, {
      fromAccountId: nextAccountId,
      fromCurrency: nextCurrency,
      toAccountId: candidateToId,
      amount: nextAmount,
      toAmountInput: candidateToAmount,
      enforceSameCurrencyToAmount: patch.to_amount !== undefined,
    });
    nextToAccountId = resolved.toAccountId;
    nextToAmount = resolved.toAmount;
    nextToAccountType = resolved.toAccountType;
  }

  let nextCategoryId: string | null = null;
  if (nextType === 'expense' || nextType === 'income') {
    if (patch.category_id !== undefined) {
      nextCategoryId = await validateCategoryForFlow(db, nextType, patch.category_id);
    } else if (nextType !== existing.type) {
      nextCategoryId = await keepOrClearCategoryForFlow(db, nextType, existing.category_id);
    } else {
      nextCategoryId = existing.category_id;
    }
  }

  const allowsThirdParty = nextType === 'third_party' || nextType === 'third_party_repayment';
  const rawThirdParty =
    patch.third_party_name !== undefined ? patch.third_party_name : existing.third_party_name;
  const nextThirdPartyName = allowsThirdParty ? (rawThirdParty?.trim() || null) : null;

  const allowsInstallments =
    (nextType === 'expense' || nextType === 'third_party') && targetAcc.type === 'credit_card';
  if (patch.installments_total !== undefined && patch.installments_total !== null) {
    const explicitInst = Math.trunc(Number(patch.installments_total));
    if (Number.isFinite(explicitInst) && explicitInst >= 2 && !allowsInstallments) {
      throw new ValidationError('Las cuotas solo aplican a compras con tarjeta de crédito');
    }
  }
  const rawInstCandidate =
    patch.installments_total !== undefined ? patch.installments_total : existing.installments_total;
  const parsedInst =
    allowsInstallments && rawInstCandidate !== null && rawInstCandidate !== undefined
      ? Math.trunc(Number(rawInstCandidate))
      : null;
  const nextInstallmentsTotal =
    allowsInstallments && parsedInst !== null && Number.isFinite(parsedInst) && parsedInst >= 2
      ? parsedInst
      : null;

  const rawFirstMonth =
    patch.first_installment_month !== undefined
      ? patch.first_installment_month
      : existing.first_installment_month;
  const defaultFirstMonth = defaultCardStatementMonth(nextOccurredAt, targetAcc.closing_day);
  const nextFirstInstallmentMonth = nextInstallmentsTotal
    ? (normalizeMonth(rawFirstMonth) ?? defaultFirstMonth)
    : null;

  let nextStatementMonth = existing.statement_month;
  if (patch.statement_month !== undefined) {
    if (patch.statement_month === null || patch.statement_month.trim() === '') {
      nextStatementMonth = null;
    } else {
      const trimmed = patch.statement_month.trim();
      if (!isValidYearMonth(trimmed)) {
        throw new ValidationError('Mes de resumen inválido (formato esperado YYYY-MM)');
      }
      nextStatementMonth = trimmed;
    }
  }
  const allowsStatementMonth =
    targetAcc.type === 'credit_card' ||
    (nextType === 'transfer' && nextToAccountType === 'credit_card');
  if (!allowsStatementMonth) {
    nextStatementMonth = null;
  }

  let nextBudgetMonth = existing.budget_month;
  if (patch.budget_month !== undefined) {
    if (patch.budget_month === null || patch.budget_month.trim() === '') {
      nextBudgetMonth = null;
    } else {
      const trimmed = patch.budget_month.trim();
      if (!isValidYearMonth(trimmed)) {
        throw new ValidationError('Mes contable inválido (formato esperado YYYY-MM)');
      }
      nextBudgetMonth = trimmed;
    }
  }
  if (nextBudgetMonth && nextBudgetMonth === nextOccurredAt.slice(0, 7)) {
    nextBudgetMonth = null;
  }

  const candidatePlannedId =
    patch.planned_item_id !== undefined ? patch.planned_item_id : existing.planned_item_id ?? null;
  const nextPlannedItemId =
    nextType === 'expense' || nextType === 'income'
      ? patch.planned_item_id !== undefined
        ? await validateTransactionPlannedItem(db, nextType, candidatePlannedId)
        : candidatePlannedId
          ? (await db
              .prepare('SELECT id, type FROM planned_items WHERE id = ?')
              .bind(candidatePlannedId)
              .first<{ id: string; type: PlannedItemType }>())?.type === nextType
            ? candidatePlannedId
            : null
          : null
      : patch.planned_item_id !== undefined && patch.planned_item_id
        ? await validateTransactionPlannedItem(db, nextType, patch.planned_item_id)
        : null;

  await db
    .prepare(
      `UPDATE transactions
       SET type = ?, amount = ?, currency = ?, account_id = ?, to_account_id = ?, to_amount = ?,
           category_id = ?, description = ?, occurred_at = ?,
           installments_total = ?, first_installment_month = ?, statement_month = ?, budget_month = ?, third_party_name = ?,
           planned_item_id = ?
       WHERE id = ?`
    )
    .bind(
      nextType,
      nextAmount,
      nextCurrency,
      nextAccountId,
      nextToAccountId,
      nextToAmount,
      nextCategoryId,
      nextDescription,
      nextOccurredAt,
      nextInstallmentsTotal,
      nextFirstInstallmentMonth,
      nextStatementMonth,
      nextBudgetMonth,
      nextThirdPartyName,
      nextPlannedItemId,
      id
    )
    .run();

  if (patch.tags !== undefined) {
    await syncTransactionTags(db, id, patch.tags);
  }

  return getTransactionById(db, id);
}

export async function deleteTransaction(db: D1Database, id: string): Promise<boolean> {
  await db
    .prepare(
      "UPDATE planned_item_commitments SET status = 'pending', paid_transaction_id = NULL WHERE paid_transaction_id = ?"
    )
    .bind(id)
    .run();
  const res = await db.prepare('DELETE FROM transactions WHERE id = ?').bind(id).run();
  return (res.meta.changes ?? 0) > 0;
}

export interface TransactionFilters {
  month?: string;
  from?: string;
  to?: string;
  accountId?: string;
  categoryId?: string;
  tagId?: string;
  type?: TransactionType;
  search?: string;
  limit?: number;
}

export async function listTransactions(
  db: D1Database,
  filters: TransactionFilters = {}
): Promise<Transaction[]> {
  const conditions: string[] = [];
  const bindings: unknown[] = [];

  const effectiveDateExpr =
    "CASE WHEN t.budget_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' AND t.budget_month != substr(t.occurred_at, 1, 7) THEN t.budget_month || '-01' ELSE t.occurred_at END";

  if (filters.from && filters.to) {
    conditions.push(`${effectiveDateExpr} >= ? AND ${effectiveDateExpr} <= ?`);
    bindings.push(filters.from, filters.to);
  } else if (filters.month) {
    const { start, end } = getMonthDateRange(filters.month);
    conditions.push(`${effectiveDateExpr} >= ? AND ${effectiveDateExpr} <= ?`);
    bindings.push(start, end);
  }
  if (filters.accountId) {
    conditions.push('(t.account_id = ? OR t.to_account_id = ?)');
    bindings.push(filters.accountId, filters.accountId);
  }
  if (filters.categoryId) {
    conditions.push('t.category_id = ?');
    bindings.push(filters.categoryId);
  }
  if (filters.type) {
    conditions.push('t.type = ?');
    bindings.push(filters.type);
  }
  if (filters.tagId) {
    const rawTag = filters.tagId.trim().replace(/^#/, '');
    const slugTag = slugifyTag(filters.tagId);
    conditions.push(
      'EXISTS (SELECT 1 FROM transaction_tags tt WHERE tt.transaction_id = t.id AND (tt.tag_id = ? OR tt.tag_id = ?))'
    );
    bindings.push(rawTag, slugTag);
  }
  if (filters.search) {
    conditions.push('LOWER(t.description) LIKE ?');
    bindings.push(`%${filters.search.toLowerCase()}%`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = filters.limit && filters.limit > 0 ? Math.min(filters.limit, 2500) : 300;

  const sql = `SELECT t.* FROM transactions t ${where} ORDER BY t.occurred_at DESC, t.created_at DESC LIMIT ?`;
  bindings.push(limit);

  const res = await db.prepare(sql).bind(...bindings).all<RawTransactionRow>();
  return hydrateTransactionTags(db, res.results ?? []);
}

export async function getPeriodSummary(
  db: D1Database,
  options: {
    from: string;
    to: string;
    basis?: AccountingBasis;
    statementMonth?: string;
    today?: string;
    fxRates?: FxRatesInput;
  }
): Promise<MonthSummary> {
  const snapshot = await loadBootstrapSnapshot(db, {
    from: options.from,
    to: options.to,
    includeMonthlyHistory: false,
  });
  return computePeriodMetrics(
    snapshot.accounts,
    snapshot.transactions,
    snapshot.categories,
    snapshot.tags,
    {
      from: options.from,
      to: options.to,
      basis: options.basis ?? 'cash',
      statementMonth: options.statementMonth,
      recurringItems: snapshot.recurringItems,
      plannedItems: snapshot.plannedItems,
      today: options.today,
      precomputedAccounts: snapshot.accountsWithBalances,
      precomputedThirdParty: snapshot.thirdParty,
      fxRates: options.fxRates,
    }
  );
}

export async function getMonthSummary(
  db: D1Database,
  month: string,
  basis: AccountingBasis = 'cash',
  today?: string,
  fxRates?: FxRatesInput
): Promise<MonthSummary> {
  const { start, end } = getMonthDateRange(month);
  return getPeriodSummary(db, { from: start, to: end, basis, statementMonth: month, today, fxRates });
}

export async function getMonthlyHistory(
  db: D1Database,
  options: { from: string; to: string; basis?: AccountingBasis; fxRates?: FxRatesInput }
): Promise<MonthlyHistoryPoint[]> {
  const basis = options.basis ?? 'cash';
  const months = resolveHistoryMonths(options.from, options.to);
  const histStartYm = months[0];
  const histEndYm = months[months.length - 1];
  const histStartDate = `${histStartYm}-01`;
  const histEndDate = getMonthDateRange(histEndYm).end;

  const stmts: D1PreparedStatement[] = [
    db.prepare('SELECT * FROM accounts ORDER BY is_default DESC, created_at ASC, name ASC'),
    db
      .prepare(SQL_MONTHLY_HISTORY_AGGREGATES)
      .bind(histStartDate, histEndDate, histStartYm, histEndYm),
  ];
  if (basis === 'cash') {
    stmts.push(
      db.prepare(
        `SELECT * FROM transactions WHERE ${SQL_CARD_TX_PREDICATE} ORDER BY occurred_at DESC, created_at DESC`
      )
    );
  }

  const results = await db.batch(stmts);
  const accounts = (results[0].results ?? []) as Account[];
  const precomputedMonthlyRows = (results[1].results ?? []) as MonthlyHistoryAggregateRow[];
  const cardTransactions: Transaction[] =
    basis === 'cash' && results[2]
      ? ((results[2].results ?? []) as RawTransactionRow[]).map((row) => ({ ...row, tags: [] }))
      : [];

  return computeMonthlyHistory(accounts, cardTransactions, {
    ...options,
    precomputedMonthlyRows,
  });
}

export async function listRecurringItems(db: D1Database): Promise<RecurringItem[]> {
  const res = await db
    .prepare('SELECT * FROM recurring_items ORDER BY active DESC, day_of_month ASC, name ASC')
    .all<RecurringItem>();
  return res.results ?? [];
}

export async function createRecurringItem(db: D1Database, input: RecurringItemInput): Promise<RecurringItem> {
  const cleanName = input.name.trim();
  if (!cleanName) {
    throw new ValidationError('El nombre es obligatorio');
  }
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    throw new ValidationError('El monto debe ser mayor a 0');
  }

  const account = await db
    .prepare('SELECT * FROM accounts WHERE id = ?')
    .bind(input.account_id)
    .first<Account>();
  if (!account) {
    throw new ValidationError('La cuenta seleccionada no existe');
  }
  const recurringType = input.type === 'income' ? 'income' : 'expense';
  if (recurringType === 'income' && account.type === 'credit_card') {
    throw new ValidationError('Un ingreso fijo no puede asignarse a una tarjeta de crédito');
  }

  if (input.currency !== undefined && input.currency !== null && input.currency.trim() !== '') {
    const normalized = normalizeCurrency(input.currency);
    if (!normalized) {
      throw new ValidationError(`Moneda inválida. Soportadas: ${SUPPORTED_CURRENCIES.join(', ')}`);
    }
    if (normalized !== account.currency) {
      throw new ValidationError(
        `La moneda (${normalized}) no coincide con la moneda de la cuenta (${account.currency})`
      );
    }
  }
  const currency = account.currency;

  if (
    input.day_of_month !== undefined &&
    input.day_of_month !== null &&
    (!Number.isInteger(input.day_of_month) || input.day_of_month < 1 || input.day_of_month > 31)
  ) {
    throw new ValidationError('day_of_month debe ser un entero entre 1 y 31');
  }

  let startMonth: string | null = null;
  if (input.start_month !== undefined && input.start_month !== null && input.start_month.trim() !== '') {
    const trimmed = input.start_month.trim();
    if (!isValidYearMonth(trimmed)) {
      throw new ValidationError('start_month inválido (formato esperado YYYY-MM)');
    }
    startMonth = trimmed;
  }

  const categoryId = await validateCategoryForFlow(db, recurringType, input.category_id);

  const id = shortId();
  const createdAt = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO recurring_items (id, name, type, amount, currency, account_id, category_id, day_of_month, start_month, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      cleanName,
      recurringType,
      round2(input.amount),
      currency,
      input.account_id,
      categoryId,
      input.day_of_month ?? null,
      startMonth,
      input.active ?? 1,
      createdAt
    )
    .run();

  const row = await db.prepare('SELECT * FROM recurring_items WHERE id = ?').bind(id).first<RecurringItem>();
  if (!row) throw new Error('No se pudo crear el gasto fijo');
  return row;
}

export async function updateRecurringItem(
  db: D1Database,
  id: string,
  patch: Partial<RecurringItemInput>
): Promise<RecurringItem | null> {
  const existing = await db.prepare('SELECT * FROM recurring_items WHERE id = ?').bind(id).first<RecurringItem>();
  if (!existing) return null;

  const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
  if (!nextName) {
    throw new ValidationError('El nombre es obligatorio');
  }

  const nextAmount = patch.amount !== undefined ? Number(patch.amount) : existing.amount;
  if (!Number.isFinite(nextAmount) || nextAmount <= 0) {
    throw new ValidationError('El monto debe ser mayor a 0');
  }

  const nextAccountId = patch.account_id ?? existing.account_id;
  const account = await db
    .prepare('SELECT * FROM accounts WHERE id = ?')
    .bind(nextAccountId)
    .first<Account>();
  if (!account) {
    throw new ValidationError('La cuenta seleccionada no existe');
  }
  const nextType =
    patch.type !== undefined ? (patch.type === 'income' ? 'income' : 'expense') : existing.type;
  if (nextType === 'income' && account.type === 'credit_card') {
    throw new ValidationError('Un ingreso fijo no puede asignarse a una tarjeta de crédito');
  }

  let nextCurrency = account.currency;
  if (patch.currency !== undefined) {
    const normalized = normalizeCurrency(patch.currency);
    if (!normalized) {
      throw new ValidationError(`Moneda inválida. Soportadas: ${SUPPORTED_CURRENCIES.join(', ')}`);
    }
    if (normalized !== account.currency) {
      throw new ValidationError(
        `La moneda (${normalized}) no coincide con la moneda de la cuenta (${account.currency})`
      );
    }
    nextCurrency = normalized;
  }

  if (
    patch.day_of_month !== undefined &&
    patch.day_of_month !== null &&
    (!Number.isInteger(patch.day_of_month) || patch.day_of_month < 1 || patch.day_of_month > 31)
  ) {
    throw new ValidationError('day_of_month debe ser un entero entre 1 y 31');
  }

  let nextStartMonth = existing.start_month;
  if (patch.start_month !== undefined) {
    if (patch.start_month === null || patch.start_month.trim() === '') {
      nextStartMonth = null;
    } else {
      const trimmed = patch.start_month.trim();
      if (!isValidYearMonth(trimmed)) {
        throw new ValidationError('start_month inválido (formato esperado YYYY-MM)');
      }
      nextStartMonth = trimmed;
    }
  }

  let nextCategoryId: string | null;
  if (patch.category_id !== undefined) {
    nextCategoryId = await validateCategoryForFlow(db, nextType, patch.category_id);
  } else if (nextType !== existing.type) {
    nextCategoryId = await keepOrClearCategoryForFlow(db, nextType, existing.category_id);
  } else {
    nextCategoryId = existing.category_id;
  }

  await db
    .prepare(
      `UPDATE recurring_items
       SET name = ?, type = ?, amount = ?, currency = ?, account_id = ?, category_id = ?, day_of_month = ?, start_month = ?, active = ?
       WHERE id = ?`
    )
    .bind(
      nextName,
      nextType,
      round2(nextAmount),
      nextCurrency,
      nextAccountId,
      nextCategoryId,
      patch.day_of_month !== undefined ? patch.day_of_month : existing.day_of_month,
      nextStartMonth,
      patch.active !== undefined ? patch.active : existing.active,
      id
    )
    .run();

  return db.prepare('SELECT * FROM recurring_items WHERE id = ?').bind(id).first<RecurringItem>();
}

export async function deleteRecurringItem(db: D1Database, id: string): Promise<boolean> {
  const res = await db.prepare('DELETE FROM recurring_items WHERE id = ?').bind(id).run();
  return (res.meta.changes ?? 0) > 0;
}

export async function getFutureProjection(
  db: D1Database,
  startMonth: string,
  monthsAhead = 3,
  currency = 'ARS',
  fxRates?: FxRatesInput
): Promise<FutureProjection> {
  const [txRes, recurring, accounts] = await Promise.all([
    db
      .prepare(
        `SELECT id, type, amount, currency, account_id, to_account_id, to_amount, description, occurred_at, statement_month, installments_total, first_installment_month, third_party_name
         FROM transactions
         WHERE (installments_total IS NOT NULL AND installments_total >= 2)
            OR ${SQL_CARD_TX_PREDICATE}`
      )
      .all<
        Pick<
          Transaction,
          | 'id'
          | 'type'
          | 'amount'
          | 'currency'
          | 'account_id'
          | 'to_account_id'
          | 'to_amount'
          | 'description'
          | 'occurred_at'
          | 'statement_month'
          | 'installments_total'
          | 'first_installment_month'
          | 'third_party_name'
        >
      >(),
    listRecurringItems(db),
    listAccountsWithBalances(db),
  ]);

  const reservas = computeSavingsBalance(accounts, currency);
  return computeFutureProjection(
    txRes.results ?? [],
    recurring,
    reservas,
    startMonth,
    monthsAhead,
    fxRates,
    accounts
  );
}

// ---------- Planned Future Items ----------

async function validateTransactionPlannedItem(
  db: D1Database,
  txType: TransactionType,
  rawPlannedItemId: string | null | undefined
): Promise<string | null> {
  if (rawPlannedItemId === undefined || rawPlannedItemId === null) return null;
  const trimmed = String(rawPlannedItemId).trim();
  if (!trimmed) return null;

  if (txType !== 'expense' && txType !== 'income') {
    throw new ValidationError('Solo los gastos e ingresos pueden vincularse a un ítem del plan');
  }

  const planned = await db
    .prepare('SELECT id, type FROM planned_items WHERE id = ?')
    .bind(trimmed)
    .first<{ id: string; type: PlannedItemType }>();
  if (!planned) {
    throw new ValidationError('El ítem del plan seleccionado no existe');
  }
  if (planned.type !== txType) {
    throw new ValidationError('El tipo del movimiento no coincide con el tipo del ítem del plan');
  }
  return planned.id;
}

export async function listPlannedItems(db: D1Database): Promise<PlannedItem[]> {
  const res = await db
    .prepare(
      "SELECT * FROM planned_items ORDER BY status ASC, target_month ASC, COALESCE(target_date, target_month || '-99') ASC, created_at ASC"
    )
    .all<PlannedItem>();
  return res.results ?? [];
}

export async function listActivePlannedItems(db: D1Database): Promise<PlannedItem[]> {
  const res = await db
    .prepare(
      "SELECT * FROM planned_items WHERE status = 'planned' ORDER BY target_month ASC, COALESCE(target_date, target_month || '-99') ASC, created_at ASC"
    )
    .all<PlannedItem>();
  return res.results ?? [];
}

export async function getPlannedItemById(db: D1Database, id: string): Promise<PlannedItem | null> {
  return db.prepare('SELECT * FROM planned_items WHERE id = ?').bind(id).first<PlannedItem>();
}

export async function listTransactionsForPlannedItem(
  db: D1Database,
  plannedItemId: string
): Promise<Transaction[] | null> {
  const plan = await getPlannedItemById(db, plannedItemId);
  if (!plan) return null;
  const res = await db
    .prepare(
      'SELECT * FROM transactions WHERE planned_item_id = ? AND type = ? ORDER BY occurred_at DESC, created_at DESC'
    )
    .bind(plannedItemId, plan.type)
    .all<RawTransactionRow>();
  return hydrateTransactionTags(db, res.results ?? []);
}

export async function listPlannedLinkedTotals(
  db: D1Database
): Promise<Record<string, PlannedLinkedTotals>> {
  const res = await db
    .prepare(SQL_PLANNED_LINKED_TOTALS)
    .all<{ planned_item_id: string; currency: string; total: number; cnt: number }>();
  const totals: Record<string, PlannedLinkedTotals> = {};
  for (const row of res.results ?? []) {
    const entry = totals[row.planned_item_id] ?? { ars: 0, usd: 0, brl: 0, count: 0 };
    const amt = round2(Number(row.total ?? 0));
    const cnt = Number(row.cnt ?? 0);
    if (row.currency === 'USD') entry.usd = round2(entry.usd + amt);
    else if (row.currency === 'BRL') entry.brl = round2(entry.brl + amt);
    else entry.ars = round2(entry.ars + amt);
    entry.count += cnt;
    totals[row.planned_item_id] = entry;
  }
  return totals;
}

async function validatePlannedRefs(
  db: D1Database,
  refs: {
    type: PlannedItemType;
    account_id: string | null;
    category_id: string | null;
  }
): Promise<Account | null> {
  let account: Account | null = null;
  if (refs.account_id) {
    account = await db
      .prepare('SELECT * FROM accounts WHERE id = ?')
      .bind(refs.account_id)
      .first<Account>();
    if (!account) {
      throw new ValidationError('La cuenta seleccionada no existe');
    }
    if (refs.type === 'income' && account.type === 'credit_card') {
      throw new ValidationError('Un ingreso planeado no puede asignarse a una tarjeta de crédito');
    }
  }
  await validateCategoryForFlow(db, refs.type, refs.category_id);
  return account;
}

export async function createPlannedItem(
  db: D1Database,
  input: PlannedItemInput
): Promise<PlannedItem> {
  const cleanName = typeof input.name === 'string' ? input.name.trim() : '';
  if (!cleanName) {
    throw new ValidationError('El nombre es obligatorio');
  }
  if (input.type !== 'income' && input.type !== 'expense') {
    throw new ValidationError('El tipo debe ser income o expense');
  }
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new ValidationError('El monto debe ser mayor a 0');
  }

  const currency = normalizeCurrency(input.currency, 'ARS');
  if (!currency) {
    throw new ValidationError(`Moneda inválida. Soportadas: ${SUPPORTED_CURRENCIES.join(', ')}`);
  }

  let targetDate: string | null = null;
  if (input.target_date !== undefined && input.target_date !== null && input.target_date.trim() !== '') {
    const trimmed = input.target_date.trim();
    if (!isValidIsoDate(trimmed)) {
      throw new ValidationError('target_date inválida (formato esperado YYYY-MM-DD)');
    }
    targetDate = trimmed;
  }

  const rawTargetMonth = typeof input.target_month === 'string' ? input.target_month.trim() : '';
  const targetMonth = rawTargetMonth || (targetDate ? targetDate.slice(0, 7) : '');
  if (!isValidYearMonth(targetMonth)) {
    throw new ValidationError('target_month inválido (formato esperado YYYY-MM)');
  }
  if (targetDate && targetDate.slice(0, 7) !== targetMonth) {
    throw new ValidationError('La fecha objetivo debe pertenecer al mes seleccionado');
  }

  const accountId =
    input.account_id && input.account_id.trim() ? input.account_id.trim() : null;
  const categoryId =
    input.category_id && input.category_id.trim() ? input.category_id.trim() : null;

  await validatePlannedRefs(db, {
    type: input.type,
    account_id: accountId,
    category_id: categoryId,
  });

  const enabled = input.enabled === 0 ? 0 : 1;
  const status: PlannedItemStatus = input.status === 'completed' ? 'completed' : 'planned';
  const notes =
    typeof input.notes === 'string' && input.notes.trim().length > 0 ? input.notes.trim() : null;

  const id = shortId();
  const createdAt = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO planned_items (
        id, name, type, amount, currency, target_month, target_date,
        account_id, category_id, enabled, status, notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      cleanName,
      input.type,
      round2(amount),
      currency,
      targetMonth,
      targetDate,
      accountId,
      categoryId,
      enabled,
      status,
      notes,
      createdAt
    )
    .run();

  const row = await getPlannedItemById(db, id);
  if (!row) throw new Error('No se pudo crear el ítem planeado');
  return row;
}

export async function updatePlannedItem(
  db: D1Database,
  id: string,
  patch: PlannedItemPatch
): Promise<PlannedItem | null> {
  const existing = await getPlannedItemById(db, id);
  if (!existing) return null;

  const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
  if (!nextName) {
    throw new ValidationError('El nombre es obligatorio');
  }

  const nextType: PlannedItemType =
    patch.type !== undefined
      ? patch.type === 'income' || patch.type === 'expense'
        ? patch.type
        : (() => {
            throw new ValidationError('El tipo debe ser income o expense');
          })()
      : existing.type;

  if (nextType !== existing.type) {
    const linked = await db
      .prepare('SELECT COUNT(*) AS cnt FROM transactions WHERE planned_item_id = ?')
      .bind(id)
      .first<{ cnt: number }>();
    if ((linked?.cnt ?? 0) > 0) {
      throw new ConflictError(
        'No podés cambiar el tipo de un ítem del plan que ya tiene movimientos vinculados'
      );
    }
  }

  const nextAmount = patch.amount !== undefined ? Number(patch.amount) : existing.amount;
  if (!Number.isFinite(nextAmount) || nextAmount <= 0) {
    throw new ValidationError('El monto debe ser mayor a 0');
  }

  const nextCurrency =
    patch.currency !== undefined
      ? normalizeCurrency(patch.currency)
      : existing.currency;
  if (!nextCurrency) {
    throw new ValidationError(`Moneda inválida. Soportadas: ${SUPPORTED_CURRENCIES.join(', ')}`);
  }

  let nextTargetDate = existing.target_date;
  if (patch.target_date !== undefined) {
    if (patch.target_date === null || patch.target_date.trim() === '') {
      nextTargetDate = null;
    } else {
      const trimmed = patch.target_date.trim();
      if (!isValidIsoDate(trimmed)) {
        throw new ValidationError('target_date inválida (formato esperado YYYY-MM-DD)');
      }
      nextTargetDate = trimmed;
    }
  }

  let nextTargetMonth = existing.target_month;
  if (patch.target_month !== undefined) {
    const trimmed = patch.target_month.trim();
    if (!isValidYearMonth(trimmed)) {
      throw new ValidationError('target_month inválido (formato esperado YYYY-MM)');
    }
    nextTargetMonth = trimmed;
    if (patch.target_date === undefined && nextTargetDate && nextTargetDate.slice(0, 7) !== nextTargetMonth) {
      nextTargetDate = null;
    }
  } else if (patch.target_date !== undefined && nextTargetDate) {
    nextTargetMonth = nextTargetDate.slice(0, 7);
  }

  if (nextTargetDate && nextTargetDate.slice(0, 7) !== nextTargetMonth) {
    throw new ValidationError('La fecha objetivo debe pertenecer al mes seleccionado');
  }

  const nextAccountId =
    patch.account_id !== undefined
      ? patch.account_id && patch.account_id.trim()
        ? patch.account_id.trim()
        : null
      : existing.account_id;

  const nextCategoryId =
    patch.category_id !== undefined
      ? patch.category_id && patch.category_id.trim()
        ? patch.category_id.trim()
        : null
      : nextType !== existing.type
        ? await keepOrClearCategoryForFlow(db, nextType, existing.category_id)
        : existing.category_id;

  await validatePlannedRefs(db, {
    type: nextType,
    account_id: nextAccountId,
    category_id: nextCategoryId,
  });

  const nextEnabled =
    patch.enabled !== undefined ? (patch.enabled === 0 ? 0 : 1) : existing.enabled;
  const nextStatus: PlannedItemStatus =
    patch.status !== undefined
      ? patch.status === 'completed' || patch.status === 'planned'
        ? patch.status
        : (() => {
            throw new ValidationError('Estado inválido (planned o completed)');
          })()
      : existing.status;

  const nextNotes =
    patch.notes !== undefined
      ? patch.notes && patch.notes.trim().length > 0
        ? patch.notes.trim()
        : null
      : existing.notes;

  await db
    .prepare(
      `UPDATE planned_items
       SET name = ?, type = ?, amount = ?, currency = ?, target_month = ?, target_date = ?,
           account_id = ?, category_id = ?, enabled = ?, status = ?, notes = ?
       WHERE id = ?`
    )
    .bind(
      nextName,
      nextType,
      round2(nextAmount),
      nextCurrency,
      nextTargetMonth,
      nextTargetDate,
      nextAccountId,
      nextCategoryId,
      nextEnabled,
      nextStatus,
      nextNotes,
      id
    )
    .run();

  return getPlannedItemById(db, id);
}

export async function deletePlannedItem(db: D1Database, id: string): Promise<boolean> {
  const res = await db.prepare('DELETE FROM planned_items WHERE id = ?').bind(id).run();
  return (res.meta.changes ?? 0) > 0;
}

export async function realizePlannedItem(
  db: D1Database,
  id: string,
  input: RealizePlannedItemInput = {},
  tz = 'America/Argentina/Buenos_Aires'
): Promise<{ transaction: Transaction; plannedItem: PlannedItem } | null> {
  const existing = await getPlannedItemById(db, id);
  if (!existing) return null;
  if (existing.status === 'completed') {
    throw new ConflictError('Este ítem planeado ya fue marcado como completado');
  }

  let accountId =
    input.account_id && input.account_id.trim()
      ? input.account_id.trim()
      : existing.account_id;

  if (!accountId) {
    const fallback = await db
      .prepare(
        `SELECT id FROM accounts
         WHERE type != 'credit_card' AND currency = ?
         ORDER BY is_default DESC, created_at ASC
         LIMIT 1`
      )
      .bind(existing.currency)
      .first<{ id: string }>();
    if (fallback) {
      accountId = fallback.id;
    } else {
      throw new ValidationError('Seleccioná una cuenta para registrar el movimiento real');
    }
  }

  const targetAcc = await db
    .prepare('SELECT * FROM accounts WHERE id = ?')
    .bind(accountId)
    .first<Account>();
  if (!targetAcc) {
    throw new ValidationError('La cuenta seleccionada no existe');
  }
  if (existing.type === 'income' && targetAcc.type === 'credit_card') {
    throw new ValidationError('Un ingreso no puede registrarse en una tarjeta de crédito');
  }

  const amount = input.amount !== undefined ? Number(input.amount) : existing.amount;
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new ValidationError('El monto debe ser mayor a 0');
  }

  const occurredAt =
    input.occurred_at && input.occurred_at.trim()
      ? input.occurred_at.trim()
      : todayInTimezone(tz);
  if (!isValidIsoDate(occurredAt)) {
    throw new ValidationError('Fecha inválida (formato esperado YYYY-MM-DD)');
  }

  const description =
    input.description && input.description.trim() ? input.description.trim() : existing.name;

  const tx = await createTransaction(db, {
    type: existing.type,
    amount: round2(amount),
    currency: input.currency && input.currency.trim() ? input.currency : targetAcc.currency,
    account_id: targetAcc.id,
    category_id: input.category_id !== undefined ? input.category_id : existing.category_id,
    description,
    occurred_at: occurredAt,
    source: 'web',
    budget_month: input.budget_month ?? null,
    statement_month: input.statement_month ?? null,
    installments_total: input.installments_total ?? null,
    first_installment_month: input.first_installment_month ?? null,
    planned_item_id: existing.id,
    tags: input.tags ?? [],
  });

  if (input.close_plan !== false) {
    await db
      .prepare("UPDATE planned_items SET status = 'completed' WHERE id = ?")
      .bind(id)
      .run();
  }

  const updated = await getPlannedItemById(db, id);
  if (!updated) throw new Error('No se pudo actualizar el ítem planeado');

  return { transaction: tx, plannedItem: updated };
}

// ---------- Planned Item Commitments & Planner Settings ----------

export async function listPlannedCommitments(
  db: D1Database,
  plannedItemId?: string
): Promise<PlannedCommitment[]> {
  if (plannedItemId) {
    const res = await db
      .prepare(
        'SELECT * FROM planned_item_commitments WHERE planned_item_id = ? ORDER BY status ASC, due_date ASC, created_at ASC'
      )
      .bind(plannedItemId)
      .all<PlannedCommitment>();
    return res.results ?? [];
  }
  const res = await db
    .prepare(
      'SELECT * FROM planned_item_commitments ORDER BY status ASC, due_date ASC, created_at ASC'
    )
    .all<PlannedCommitment>();
  return res.results ?? [];
}

export async function getPlannedCommitmentById(
  db: D1Database,
  plannedItemId: string,
  commitmentId: string
): Promise<PlannedCommitment | null> {
  return db
    .prepare(
      'SELECT * FROM planned_item_commitments WHERE id = ? AND planned_item_id = ?'
    )
    .bind(commitmentId, plannedItemId)
    .first<PlannedCommitment>();
}

export async function createPlannedCommitment(
  db: D1Database,
  plannedItemId: string,
  input: PlannedCommitmentInput
): Promise<PlannedCommitment | null> {
  const plan = await getPlannedItemById(db, plannedItemId);
  if (!plan) return null;

  const label = typeof input.label === 'string' ? input.label.trim().slice(0, 80) : '';
  if (!label) {
    throw new ValidationError('El detalle del pago agendado es obligatorio');
  }
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new ValidationError('El monto debe ser mayor a 0');
  }
  const currency = normalizeCurrency(input.currency, plan.currency);
  if (!currency) {
    throw new ValidationError(`Moneda inválida. Soportadas: ${SUPPORTED_CURRENCIES.join(', ')}`);
  }
  const dueDate = typeof input.due_date === 'string' ? input.due_date.trim() : '';
  if (!isValidIsoDate(dueDate)) {
    throw new ValidationError('due_date inválida (formato esperado YYYY-MM-DD)');
  }

  const id = shortId();
  const createdAt = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO planned_item_commitments (
        id, planned_item_id, label, amount, currency, due_date, status, paid_transaction_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?)`
    )
    .bind(id, plannedItemId, label, round2(amount), currency, dueDate, createdAt)
    .run();

  const row = await getPlannedCommitmentById(db, plannedItemId, id);
  if (!row) throw new Error('No se pudo crear el pago agendado');
  return row;
}

export async function updatePlannedCommitment(
  db: D1Database,
  plannedItemId: string,
  commitmentId: string,
  patch: PlannedCommitmentPatch
): Promise<PlannedCommitment | null> {
  const existing = await getPlannedCommitmentById(db, plannedItemId, commitmentId);
  if (!existing) return null;

  const nextLabel =
    patch.label !== undefined ? patch.label.trim().slice(0, 80) : existing.label;
  if (!nextLabel) {
    throw new ValidationError('El detalle del pago agendado es obligatorio');
  }

  const nextAmount = patch.amount !== undefined ? Number(patch.amount) : existing.amount;
  if (!Number.isFinite(nextAmount) || nextAmount <= 0) {
    throw new ValidationError('El monto debe ser mayor a 0');
  }

  const nextCurrency =
    patch.currency !== undefined ? normalizeCurrency(patch.currency) : existing.currency;
  if (!nextCurrency) {
    throw new ValidationError(`Moneda inválida. Soportadas: ${SUPPORTED_CURRENCIES.join(', ')}`);
  }

  const nextDueDate =
    patch.due_date !== undefined ? patch.due_date.trim() : existing.due_date;
  if (!isValidIsoDate(nextDueDate)) {
    throw new ValidationError('due_date inválida (formato esperado YYYY-MM-DD)');
  }

  const nextStatus: PlannedCommitmentStatus =
    patch.status !== undefined
      ? patch.status === 'pending' || patch.status === 'paid'
        ? patch.status
        : (() => {
            throw new ValidationError('Estado inválido (pending o paid)');
          })()
      : existing.status;

  let nextPaidTxId =
    patch.paid_transaction_id !== undefined
      ? patch.paid_transaction_id
      : existing.paid_transaction_id;
  if (nextStatus === 'pending') {
    nextPaidTxId = null;
  }

  await db
    .prepare(
      `UPDATE planned_item_commitments
       SET label = ?, amount = ?, currency = ?, due_date = ?, status = ?, paid_transaction_id = ?
       WHERE id = ? AND planned_item_id = ?`
    )
    .bind(
      nextLabel,
      round2(nextAmount),
      nextCurrency,
      nextDueDate,
      nextStatus,
      nextPaidTxId,
      commitmentId,
      plannedItemId
    )
    .run();

  return getPlannedCommitmentById(db, plannedItemId, commitmentId);
}

export async function deletePlannedCommitment(
  db: D1Database,
  plannedItemId: string,
  commitmentId: string
): Promise<boolean> {
  const res = await db
    .prepare('DELETE FROM planned_item_commitments WHERE id = ? AND planned_item_id = ?')
    .bind(commitmentId, plannedItemId)
    .run();
  return (res.meta.changes ?? 0) > 0;
}

export async function realizePlannedCommitment(
  db: D1Database,
  plannedItemId: string,
  commitmentId: string,
  input: RealizePlannedItemInput = {},
  tz = 'America/Argentina/Buenos_Aires'
): Promise<{
  transaction: Transaction;
  commitment: PlannedCommitment;
  plannedItem: PlannedItem;
} | null> {
  const [plan, commitment] = await Promise.all([
    getPlannedItemById(db, plannedItemId),
    getPlannedCommitmentById(db, plannedItemId, commitmentId),
  ]);
  if (!plan || !commitment) return null;
  if (commitment.status === 'paid') {
    throw new ConflictError('Este pago agendado ya fue marcado como registrado');
  }

  let accountId =
    input.account_id && input.account_id.trim() ? input.account_id.trim() : plan.account_id;
  if (!accountId) {
    const fallback = await db
      .prepare(
        `SELECT id FROM accounts
         WHERE type != 'credit_card' AND currency = ?
         ORDER BY is_default DESC, created_at ASC
         LIMIT 1`
      )
      .bind(commitment.currency)
      .first<{ id: string }>();
    if (fallback) {
      accountId = fallback.id;
    } else {
      throw new ValidationError('Seleccioná una cuenta para registrar el movimiento real');
    }
  }

  const targetAcc = await db
    .prepare('SELECT * FROM accounts WHERE id = ?')
    .bind(accountId)
    .first<Account>();
  if (!targetAcc) {
    throw new ValidationError('La cuenta seleccionada no existe');
  }
  if (plan.type === 'income' && targetAcc.type === 'credit_card') {
    throw new ValidationError('Un ingreso no puede registrarse en una tarjeta de crédito');
  }

  const amount = input.amount !== undefined ? Number(input.amount) : commitment.amount;
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new ValidationError('El monto debe ser mayor a 0');
  }

  const occurredAt =
    input.occurred_at && input.occurred_at.trim()
      ? input.occurred_at.trim()
      : todayInTimezone(tz);
  if (!isValidIsoDate(occurredAt)) {
    throw new ValidationError('Fecha inválida (formato esperado YYYY-MM-DD)');
  }

  const description =
    input.description && input.description.trim()
      ? input.description.trim()
      : `${plan.name} · ${commitment.label}`;

  const tx = await createTransaction(db, {
    type: plan.type,
    amount: round2(amount),
    currency: input.currency && input.currency.trim() ? input.currency : targetAcc.currency,
    account_id: targetAcc.id,
    category_id: input.category_id !== undefined ? input.category_id : plan.category_id,
    description,
    occurred_at: occurredAt,
    source: 'web',
    budget_month: input.budget_month ?? null,
    statement_month: input.statement_month ?? null,
    installments_total: input.installments_total ?? null,
    first_installment_month: input.first_installment_month ?? null,
    planned_item_id: plan.id,
    tags: input.tags ?? [],
  });

  await db
    .prepare(
      "UPDATE planned_item_commitments SET status = 'paid', paid_transaction_id = ? WHERE id = ? AND planned_item_id = ?"
    )
    .bind(tx.id, commitmentId, plannedItemId)
    .run();

  if (input.close_plan === true) {
    await db
      .prepare("UPDATE planned_items SET status = 'completed' WHERE id = ?")
      .bind(plannedItemId)
      .run();
  }

  const [updatedCommitment, updatedPlan] = await Promise.all([
    getPlannedCommitmentById(db, plannedItemId, commitmentId),
    getPlannedItemById(db, plannedItemId),
  ]);
  if (!updatedCommitment || !updatedPlan) {
    throw new Error('No se pudo actualizar el pago agendado');
  }

  return { transaction: tx, commitment: updatedCommitment, plannedItem: updatedPlan };
}

export async function getPlannerSettings(db: D1Database): Promise<PlannerSettings> {
  const row = await db
    .prepare('SELECT value FROM app_settings WHERE key = ?')
    .bind(PLANNER_SETTINGS_KEY)
    .first<{ value: string }>();
  return parsePlannerSettings(row?.value);
}

export async function savePlannerSettings(
  db: D1Database,
  patch: Partial<PlannerSettings>
): Promise<PlannerSettings> {
  const current = await getPlannerSettings(db);
  const nextEnabled =
    patch.living_estimate_enabled !== undefined
      ? Boolean(patch.living_estimate_enabled)
      : current.living_estimate_enabled;

  let nextAmount = current.living_estimate_ars;
  if (patch.living_estimate_ars !== undefined) {
    if (patch.living_estimate_ars === null) {
      nextAmount = null;
    } else if (
      typeof patch.living_estimate_ars !== 'number' ||
      !Number.isFinite(patch.living_estimate_ars) ||
      patch.living_estimate_ars <= 0 ||
      patch.living_estimate_ars >= 1_000_000_000
    ) {
      throw new ValidationError('El gasto mensual estimado debe ser un número mayor a 0');
    } else {
      nextAmount = round2(patch.living_estimate_ars);
    }
  }

  const next: PlannerSettings = {
    living_estimate_enabled: nextEnabled,
    living_estimate_ars: nextAmount,
  };
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .bind(PLANNER_SETTINGS_KEY, JSON.stringify(next), now)
    .run();

  return next;
}
