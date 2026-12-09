import type { PaidStatementItem, Transaction } from '../types';

export type SortKey = 'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc';

export interface TransactionFilterOptions {
  cardAccountIds: Set<string>;
  accountCurrencyMap?: Map<string, string>;
  planCategoryMap?: Map<string, string>;
  groupByPlanCategory?: boolean;
  cardPurchasesOnly: boolean;
  savingsOnly?: boolean;
  selectedAccount: string;
  selectedCategory: string;
  typeFilter: string;
  selectedTag: string;
  search: string;
}

/**
 * Resolves the effective category ID for expense analysis/filtering:
 * when a transaction belongs to a Plan with an assigned category and plan-grouping is enabled,
 * the Plan's category takes precedence while preserving the transaction's internal category.
 */
export function resolveEffectiveCategoryId(
  rawCategoryId: string | null | undefined,
  plannedItemId: string | null | undefined,
  planCategoryMap?: Map<string, string>,
  groupByPlanCategory = true
): string | null {
  if (groupByPlanCategory !== false && plannedItemId && planCategoryMap) {
    const planCat = planCategoryMap.get(plannedItemId);
    if (planCat) return planCat;
  }
  return rawCategoryId ?? null;
}

/**
 * Resolves the effective sorting date for a transaction, prioritizing valid YYYY-MM budget_month.
 */
export function effectiveTransactionDate(
  tx: Pick<Transaction, 'occurred_at' | 'budget_month'>
): string {
  return tx.budget_month &&
    /^\d{4}-\d{2}$/.test(tx.budget_month) &&
    tx.budget_month !== tx.occurred_at.slice(0, 7)
    ? `${tx.budget_month}-01`
    : tx.occurred_at;
}

/**
 * Filters transactions using active UI filters, mapping uncategorized expenses to 'otros'.
 */
export function filterTransactions(
  transactions: Transaction[],
  opts: TransactionFilterOptions
): Transaction[] {
  const q = opts.search.trim().toLowerCase();
  return transactions.filter((tx) => {
    if (opts.cardPurchasesOnly && !(tx.type === 'expense' && opts.cardAccountIds.has(tx.account_id))) {
      return false;
    }
    if (opts.savingsOnly) {
      const isInvestment = tx.type === 'investment';
      const isUsdPurchase =
        tx.type === 'transfer' &&
        tx.currency === 'ARS' &&
        Boolean(tx.to_account_id) &&
        !opts.cardAccountIds.has(tx.account_id) &&
        !opts.cardAccountIds.has(tx.to_account_id!) &&
        Boolean(tx.to_amount && tx.to_amount > 0) &&
        opts.accountCurrencyMap?.get(tx.to_account_id!) === 'USD';
      if (!isInvestment && !isUsdPurchase) {
        return false;
      }
    }
    if (
      opts.selectedAccount &&
      tx.account_id !== opts.selectedAccount &&
      tx.to_account_id !== opts.selectedAccount
    ) {
      return false;
    }
    if (opts.selectedCategory) {
      const effectiveCat =
        tx.type === 'expense'
          ? resolveEffectiveCategoryId(
              tx.category_id,
              tx.planned_item_id,
              opts.planCategoryMap,
              opts.groupByPlanCategory
            )
          : tx.category_id;
      if (opts.selectedCategory === 'otros') {
        const isUncategorizedExpense = tx.type === 'expense' && effectiveCat === null;
        if (effectiveCat !== 'otros' && !isUncategorizedExpense) {
          return false;
        }
      } else if (effectiveCat !== opts.selectedCategory) {
        return false;
      }
    }
    if (opts.typeFilter && tx.type !== opts.typeFilter) {
      return false;
    }
    if (opts.selectedTag && !tx.tags.includes(opts.selectedTag)) {
      return false;
    }
    if (q) {
      const matchDesc = tx.description.toLowerCase().includes(q);
      const matchThird = (tx.third_party_name ?? '').toLowerCase().includes(q);
      if (!matchDesc && !matchThird) return false;
    }
    return true;
  });
}

const CURRENCY_ORDER = ['ARS', 'USD', 'BRL'];

/**
 * Sums prorated paid statement item amounts grouped separately per currency without mixing.
 */
export function summarizePaidStatementSubtotals(
  items: Pick<PaidStatementItem, 'currency' | 'prorated_amount'>[]
): Array<{ currency: string; total: number }> {
  const totals = new Map<string, number>();
  for (const item of items) {
    const code = (item.currency || 'ARS').toUpperCase();
    const prev = totals.get(code) ?? 0;
    totals.set(code, Math.round((prev + item.prorated_amount) * 100) / 100);
  }
  return Array.from(totals.entries())
    .sort(([a], [b]) => {
      const idxA = CURRENCY_ORDER.indexOf(a);
      const idxB = CURRENCY_ORDER.indexOf(b);
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;
      return a.localeCompare(b);
    })
    .map(([currency, total]) => ({ currency, total }));
}

/**
 * Sorts transactions by effective date (with occurred_at and created_at tie-breakers) or amount.
 */
export function sortTransactions(transactions: Transaction[], sortBy: SortKey): Transaction[] {
  return [...transactions].sort((a, b) => {
    if (sortBy === 'date_asc') {
      return (
        effectiveTransactionDate(a).localeCompare(effectiveTransactionDate(b)) ||
        a.occurred_at.localeCompare(b.occurred_at) ||
        a.created_at.localeCompare(b.created_at)
      );
    }
    if (sortBy === 'amount_desc') {
      return Math.abs(b.amount) - Math.abs(a.amount);
    }
    if (sortBy === 'amount_asc') {
      return Math.abs(a.amount) - Math.abs(b.amount);
    }
    return (
      effectiveTransactionDate(b).localeCompare(effectiveTransactionDate(a)) ||
      b.occurred_at.localeCompare(a.occurred_at) ||
      b.created_at.localeCompare(a.created_at)
    );
  });
}

/**
 * Filters paid statement items when any drill-down filter is active and compatible with card expenses.
 */
export function filterPaidStatementItems(
  items: PaidStatementItem[],
  opts: Omit<TransactionFilterOptions, 'cardAccountIds'>
): PaidStatementItem[] {
  const q = opts.search.trim().toLowerCase();
  const hasDrilldownFilter = Boolean(
    opts.selectedCategory || opts.selectedTag || opts.selectedAccount || q
  );
  if (!hasDrilldownFilter) return [];
  if (opts.cardPurchasesOnly || opts.savingsOnly) return [];
  if (opts.typeFilter && opts.typeFilter !== 'expense') return [];

  return items.filter((item) => {
    if (opts.selectedCategory) {
      const effectiveCat =
        resolveEffectiveCategoryId(
          item.category_id,
          item.planned_item_id,
          opts.planCategoryMap,
          opts.groupByPlanCategory
        ) ?? 'otros';
      if (effectiveCat !== opts.selectedCategory) {
        return false;
      }
    }
    if (opts.selectedTag && !item.tags.includes(opts.selectedTag)) {
      return false;
    }
    if (opts.selectedAccount && item.card_account_id !== opts.selectedAccount) {
      return false;
    }
    if (q && !item.description.toLowerCase().includes(q)) {
      return false;
    }
    return true;
  });
}
