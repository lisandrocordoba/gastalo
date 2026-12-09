import type {
  Account,
  AccountWithBalance,
  FxRatesInput,
  LiquidityPlanOptions,
  LiquidityPlanResult,
  LiquidityTimelineEvent,
  PlannedItem,
  PlannedItemEvaluation,
  PlannedLinkedTotals,
  PlannerCardStatementEntry,
  PlannerContext,
  RecurringItem,
  SupportedCurrency,
  Transaction,
} from './types';
import {
  addMonths,
  defaultCardStatementMonth,
  getMonthDateRange,
  isSupportedCurrency,
  isValidIsoDate,
  isValidYearMonth,
} from './utils';
import { computeCardStatements } from './db';

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeMonth(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return isValidYearMonth(trimmed) ? trimmed : null;
}

function resolveDayInMonth(month: string, day: number): string {
  const [yStr, mStr] = month.split('-');
  const year = Number(yStr);
  const m = Number(mStr);
  const lastDay = new Date(Date.UTC(year, m, 0)).getUTCDate();
  const clamped = Math.max(1, Math.min(Math.trunc(day), lastDay));
  return `${month}-${String(clamped).padStart(2, '0')}`;
}

function normalizeTextForMatch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizePositiveRate(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

export interface PlannedLinkedRow {
  planned_item_id: string;
  currency: string;
  total: number;
  cnt: number;
}

export interface CurrentMonthLiquidTxRow {
  account_id: string;
  type: 'expense' | 'income';
  amount: number;
  currency: string;
  description: string;
  category_id: string | null;
  occurred_at: string;
}

function matchLiquidRecurringInMonth(
  item: RecurringItem,
  txs: CurrentMonthLiquidTxRow[]
): boolean {
  const needle = normalizeTextForMatch(item.name);
  const tokenRegex =
    needle.length > 0
      ? new RegExp(`(?:^|[^a-z0-9])${escapeRegex(needle)}(?:$|[^a-z0-9])`)
      : null;

  return txs.some((tx) => {
    if (tx.account_id !== item.account_id || tx.type !== item.type) return false;
    if (tx.currency !== item.currency) return false;
    if (needle.length > 0) {
      const descNorm = normalizeTextForMatch(tx.description);
      if (descNorm === needle || (tokenRegex && tokenRegex.test(descNorm))) {
        return true;
      }
    }
    if (item.category_id && tx.category_id === item.category_id) {
      const tolerance = Math.max(0.01, item.amount * 0.05);
      if (Math.abs(tx.amount - item.amount) <= tolerance) {
        return true;
      }
    }
    return false;
  });
}

export function computePlannerContext(params: {
  accounts: Account[];
  accountsWithBalances?: AccountWithBalance[];
  transactions: Transaction[];
  recurringItems: RecurringItem[];
  plannedItems: PlannedItem[];
  plannedLinkedRows?: PlannedLinkedRow[];
  currentMonthLiquidTxs?: CurrentMonthLiquidTxRow[];
  today: string;
}): PlannerContext {
  const { accounts, accountsWithBalances, transactions, recurringItems, plannedItems, today } = params;
  const precomputedBalanceMap = accountsWithBalances
    ? new Map(accountsWithBalances.map((a) => [a.id, a.balance]))
    : undefined;
  const currentMonth = today.slice(0, 7);
  const sixMonthEnd = addMonths(currentMonth, 5);
  const cardAccounts = accounts.filter((a) => a.type === 'credit_card');
  const cardMap = new Map(cardAccounts.map((a) => [a.id, a]));

  const candidateMonths = new Set<string>();
  for (let i = 0; i < 6; i++) {
    candidateMonths.add(addMonths(currentMonth, i));
  }

  for (const tx of transactions) {
    if (tx.type !== 'expense' && tx.type !== 'third_party') continue;
    const card = cardMap.get(tx.account_id);
    if (!card || tx.currency !== card.currency) continue;
    if (tx.installments_total && tx.installments_total >= 2) {
      const firstMonth =
        normalizeMonth(tx.first_installment_month) ??
        defaultCardStatementMonth(tx.occurred_at, card.closing_day);
      if (!isValidYearMonth(firstMonth)) continue;
      for (let i = 0; i < tx.installments_total; i++) {
        candidateMonths.add(addMonths(firstMonth, i));
      }
    } else {
      const dueMonth =
        normalizeMonth(tx.statement_month) ??
        normalizeMonth(tx.first_installment_month) ??
        defaultCardStatementMonth(tx.occurred_at, card.closing_day);
      if (dueMonth && isValidYearMonth(dueMonth)) {
        candidateMonths.add(dueMonth);
      }
    }
  }

  const sortedMonths = Array.from(candidateMonths).sort(compareAscii);
  const upcomingCardStatements: PlannerCardStatementEntry[] = [];

  if (cardAccounts.length > 0) {
    for (const month of sortedMonths) {
      const statements = computeCardStatements(
        accounts,
        transactions,
        month,
        recurringItems,
        today,
        precomputedBalanceMap
      );
      for (const stmt of statements) {
        if (stmt.status === 'paid') continue;

        const isPastMonth = month < currentMonth;
        const isWithinSixMonths = month <= sixMonthEnd;
        const unpostedRecurring =
          !isPastMonth && isWithinSixMonths
            ? stmt.recurring_items.filter((r) => !r.posted_transaction_id)
            : [];
        const unpostedRecurringTotal = round2(
          unpostedRecurring.reduce((sum, r) => sum + r.amount, 0)
        );
        const totalOutflow = round2(stmt.remaining_due + unpostedRecurringTotal);
        if (totalOutflow <= 0.01) continue;

        const dueDate = stmt.due_date ?? getMonthDateRange(month).end;
        const isOverdue = stmt.is_overdue || (stmt.remaining_due > 0.01 && today > dueDate);
        const onePayCount = stmt.items.filter((i) => i.installments_total <= 1).length;
        const installmentCount = stmt.items.filter((i) => i.installments_total >= 2).length;

        const previewSet = new Set<string>();
        for (const item of stmt.items) {
          if (previewSet.size >= 3) break;
          previewSet.add(item.description);
        }
        for (const rec of unpostedRecurring) {
          if (previewSet.size >= 3) break;
          previewSet.add(rec.name);
        }

        upcomingCardStatements.push({
          account_id: stmt.account_id,
          account_name: stmt.account_name,
          currency: stmt.currency,
          statement_month: stmt.statement_month,
          due_date: dueDate,
          is_overdue: isOverdue,
          total_due: stmt.total_due,
          own_total: stmt.own_total,
          third_party_total: stmt.third_party_total,
          remaining_due: stmt.remaining_due,
          unposted_recurring_total: unpostedRecurringTotal,
          status: stmt.status === 'partial' ? 'partial' : 'pending',
          one_pay_count: onePayCount,
          installment_count: installmentCount,
          unposted_recurring_count: unpostedRecurring.length,
          items_preview: Array.from(previewSet),
        });
      }
    }
  }

  upcomingCardStatements.sort(
    (a, b) =>
      compareAscii(a.due_date, b.due_date) ||
      compareAscii(a.statement_month, b.statement_month) ||
      a.account_name.localeCompare(b.account_name)
  );

  const liquidTxs: CurrentMonthLiquidTxRow[] =
    params.currentMonthLiquidTxs ??
    transactions
      .filter((tx) => {
        if (tx.type !== 'expense' && tx.type !== 'income') return false;
        if (cardMap.has(tx.account_id)) return false;
        return tx.occurred_at.slice(0, 7) === currentMonth || tx.budget_month === currentMonth;
      })
      .map((tx) => ({
        account_id: tx.account_id,
        type: tx.type as 'expense' | 'income',
        amount: tx.amount,
        currency: tx.currency,
        description: tx.description,
        category_id: tx.category_id,
        occurred_at: tx.occurred_at,
      }));

  const postedCurrentMonthRecurringIds: string[] = [];
  for (const item of recurringItems) {
    if (item.active !== 1 || cardMap.has(item.account_id)) continue;
    const itemStart = normalizeMonth(item.start_month);
    if (itemStart && currentMonth < itemStart) continue;
    if (matchLiquidRecurringInMonth(item, liquidTxs)) {
      postedCurrentMonthRecurringIds.push(item.id);
    }
  }

  const plannedLinkedTotals: Record<string, PlannedLinkedTotals> = {};
  if (params.plannedLinkedRows) {
    for (const row of params.plannedLinkedRows) {
      let bucket = plannedLinkedTotals[row.planned_item_id];
      if (!bucket) {
        bucket = { ars: 0, usd: 0, brl: 0, count: 0 };
        plannedLinkedTotals[row.planned_item_id] = bucket;
      }
      const cur = (row.currency || 'ARS').toUpperCase();
      if (cur === 'ARS') bucket.ars = round2(bucket.ars + Number(row.total ?? 0));
      else if (cur === 'USD') bucket.usd = round2(bucket.usd + Number(row.total ?? 0));
      else if (cur === 'BRL') bucket.brl = round2(bucket.brl + Number(row.total ?? 0));
      bucket.count += Number(row.cnt ?? 0);
    }
  } else {
    const plannedTypeMap = new Map(plannedItems.map((p) => [p.id, p.type]));
    for (const tx of transactions) {
      if (!tx.planned_item_id) continue;
      const expectedType = plannedTypeMap.get(tx.planned_item_id);
      if (!expectedType || tx.type !== expectedType) continue;
      let bucket = plannedLinkedTotals[tx.planned_item_id];
      if (!bucket) {
        bucket = { ars: 0, usd: 0, brl: 0, count: 0 };
        plannedLinkedTotals[tx.planned_item_id] = bucket;
      }
      const cur = (tx.currency || 'ARS').toUpperCase();
      if (cur === 'ARS') bucket.ars = round2(bucket.ars + tx.amount);
      else if (cur === 'USD') bucket.usd = round2(bucket.usd + tx.amount);
      else if (cur === 'BRL') bucket.brl = round2(bucket.brl + tx.amount);
      bucket.count += 1;
    }
  }

  return {
    upcoming_card_statements: upcomingCardStatements,
    posted_current_month_recurring_ids: postedCurrentMonthRecurringIds,
    planned_linked_totals: plannedLinkedTotals,
  };
}

interface InternalTimelineEvent extends Omit<LiquidityTimelineEvent, 'running_balance_ars'> {
  sort_date: string;
  sort_priority: number;
}

export function computeLiquidityPlan(
  accounts: AccountWithBalance[],
  recurringItems: RecurringItem[],
  plannedItems: PlannedItem[],
  plannerContext: PlannerContext,
  options: LiquidityPlanOptions
): LiquidityPlanResult {
  const today = options.today;
  const currentMonth = today.slice(0, 7);
  const horizonMonths: 1 | 3 | 6 =
    options.horizonMonths === 1 || options.horizonMonths === 6 ? options.horizonMonths : 3;
  const horizonEndMonth = addMonths(currentMonth, horizonMonths - 1);

  const usdRate = normalizePositiveRate(options.fxRates?.usd_to_ars);
  const brlRate = normalizePositiveRate(options.fxRates?.brl_to_ars);
  const missingFxSet = new Set<SupportedCurrency>();

  const convertToArs = (
    amount: number,
    currency: string,
    trackMissing = true
  ): { ars: number; missingFx: boolean } => {
    const cur = (currency || 'ARS').toUpperCase();
    if (cur === 'ARS') return { ars: round2(amount), missingFx: false };
    if (cur === 'USD') {
      if (usdRate !== null) return { ars: round2(amount * usdRate), missingFx: false };
      const missing = Math.abs(amount) > 0.005;
      if (missing && trackMissing) missingFxSet.add('USD');
      return { ars: 0, missingFx: missing };
    }
    if (cur === 'BRL') {
      if (brlRate !== null) return { ars: round2(amount * brlRate), missingFx: false };
      const missing = Math.abs(amount) > 0.005;
      if (missing && trackMissing) missingFxSet.add('BRL');
      return { ars: 0, missingFx: missing };
    }
    return { ars: 0, missingFx: false };
  };

  const liquidAccounts = accounts.filter((a) => a.type !== 'credit_card');
  const selectedIdSet = new Set<string>(
    options.selectedAccountIds !== undefined
      ? options.selectedAccountIds.filter((id) => liquidAccounts.some((a) => a.id === id))
      : liquidAccounts.filter((a) => a.currency === 'ARS').map((a) => a.id)
  );
  const selectedAccountIds = liquidAccounts
    .filter((a) => selectedIdSet.has(a.id))
    .map((a) => a.id);

  let baseLiquidityArs = 0;
  for (const acc of liquidAccounts) {
    if (!selectedIdSet.has(acc.id)) continue;
    const conv = convertToArs(acc.balance, acc.currency);
    baseLiquidityArs = round2(baseLiquidityArs + conv.ars);
  }

  const cardAccountIds = new Set(
    accounts.filter((a) => a.type === 'credit_card').map((a) => a.id)
  );
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const postedCurrentSet = new Set(plannerContext.posted_current_month_recurring_ids);
  const includeRecurringIncomes = options.includeRecurringIncomes ?? true;

  const rawEvents: InternalTimelineEvent[] = [];
  let cardStatementsTotalArs = 0;
  let beyondHorizonCardArs = 0;
  let beyondHorizonCardCount = 0;

  for (const stmt of plannerContext.upcoming_card_statements) {
    const rawOutflow = round2(stmt.remaining_due + stmt.unposted_recurring_total);
    if (rawOutflow <= 0.01) continue;

    const inHorizon = stmt.statement_month <= horizonEndMonth;
    const conv = convertToArs(rawOutflow, stmt.currency, inHorizon);

    if (!inHorizon) {
      beyondHorizonCardArs = round2(beyondHorizonCardArs + conv.ars);
      beyondHorizonCardCount += 1;
      continue;
    }

    cardStatementsTotalArs = round2(cardStatementsTotalArs + conv.ars);

    const detailParts: string[] = [];
    if (stmt.one_pay_count > 0) {
      detailParts.push(`${stmt.one_pay_count} en 1 pago`);
    }
    if (stmt.installment_count > 0) {
      detailParts.push(
        `${stmt.installment_count} ${stmt.installment_count === 1 ? 'cuota' : 'cuotas'}`
      );
    }
    if (stmt.unposted_recurring_count > 0) {
      detailParts.push(
        `${stmt.unposted_recurring_count} ${stmt.unposted_recurring_count === 1 ? 'fijo' : 'fijos'}`
      );
    }
    if (stmt.status === 'partial') {
      detailParts.push('saldo parcial');
    }

    const sortDate = stmt.is_overdue && stmt.due_date < today ? today : stmt.due_date;
    rawEvents.push({
      id: `card:${stmt.account_id}:${stmt.statement_month}`,
      date: stmt.due_date,
      month: stmt.statement_month,
      kind: 'card_statement',
      label: `Resumen ${stmt.account_name}`,
      subtitle: detailParts.length > 0 ? detailParts.join(' · ') : `Resumen ${stmt.statement_month}`,
      amount_original: -rawOutflow,
      currency: stmt.currency,
      amount_ars: -conv.ars,
      is_overdue: stmt.is_overdue,
      is_undated: false,
      source_id: stmt.account_id,
      sort_date: sortDate,
      sort_priority: stmt.is_overdue ? 0 : 1,
    });
  }

  let recurringExpensesTotalArs = 0;
  let recurringIncomesTotalArs = 0;

  for (let i = 0; i < horizonMonths; i++) {
    const month = addMonths(currentMonth, i);
    const isCurrentMonth = i === 0;
    const monthRange = getMonthDateRange(month);

    for (const rec of recurringItems) {
      if (rec.active !== 1) continue;
      if (cardAccountIds.has(rec.account_id)) continue;
      if (!isSupportedCurrency(rec.currency)) continue;
      if (rec.type === 'income' && !includeRecurringIncomes) continue;

      const startMonth = normalizeMonth(rec.start_month);
      if (startMonth && month < startMonth) continue;

      let eventDate: string;
      let isUndated = false;

      if (isCurrentMonth) {
        if (postedCurrentSet.has(rec.id)) continue;
        if (rec.day_of_month === null || rec.day_of_month === undefined) continue;
        const resolved = resolveDayInMonth(month, rec.day_of_month);
        if (resolved < today) continue;
        eventDate = resolved;
      } else if (rec.day_of_month !== null && rec.day_of_month !== undefined) {
        eventDate = resolveDayInMonth(month, rec.day_of_month);
      } else {
        isUndated = true;
        eventDate = rec.type === 'income' ? monthRange.end : monthRange.start;
      }

      const conv = convertToArs(rec.amount, rec.currency);
      const acc = accountMap.get(rec.account_id);
      const isIncome = rec.type === 'income';

      if (isIncome) {
        recurringIncomesTotalArs = round2(recurringIncomesTotalArs + conv.ars);
      } else {
        recurringExpensesTotalArs = round2(recurringExpensesTotalArs + conv.ars);
      }

      rawEvents.push({
        id: `rec:${rec.id}:${month}`,
        date: eventDate,
        month,
        kind: isIncome ? 'recurring_income' : 'recurring_expense',
        label: rec.name,
        subtitle: `${isIncome ? 'Ingreso fijo' : 'Gasto fijo'}${acc ? ` · ${acc.name}` : ''}`,
        amount_original: isIncome ? rec.amount : -rec.amount,
        currency: rec.currency,
        amount_ars: isIncome ? conv.ars : -conv.ars,
        is_overdue: false,
        is_undated: isUndated,
        source_id: rec.id,
        sort_date: eventDate,
        sort_priority: isIncome ? 4 : 2,
      });
    }
  }

  let plannedExpensesRemainingArs = 0;
  let plannedIncomesTotalArs = 0;
  let beyondHorizonPlannedCount = 0;
  const plannedEvaluations: PlannedItemEvaluation[] = [];

  for (const item of plannedItems) {
    const inHorizon = item.target_month <= horizonEndMonth;
    const isActiveInHorizon = item.status === 'planned' && item.enabled === 1 && inHorizon;
    const conv = convertToArs(item.amount, item.currency, isActiveInHorizon);

    let linkedCount = 0;
    let linkedArs = 0;
    let missingFx = conv.missingFx;
    const linked = plannerContext.planned_linked_totals[item.id];
    if (linked) {
      linkedCount = linked.count;
      const lArs = round2(linked.ars);
      const lUsd = convertToArs(linked.usd, 'USD', isActiveInHorizon);
      const lBrl = convertToArs(linked.brl, 'BRL', isActiveInHorizon);
      linkedArs = round2(lArs + lUsd.ars + lBrl.ars);
      if (lUsd.missingFx || lBrl.missingFx) missingFx = true;
    }

    const remainingArs = Math.max(0, round2(conv.ars - linkedArs));
    const overBudgetArs =
      item.type === 'expense' && !conv.missingFx && conv.ars > 0
        ? Math.max(0, round2(linkedArs - conv.ars))
        : 0;
    const isOverBudget = overBudgetArs > 0.01;
    const progressPct =
      !conv.missingFx && conv.ars > 0 && linkedCount > 0
        ? Math.round((linkedArs / conv.ars) * 100)
        : null;

    plannedEvaluations.push({
      item,
      amount_ars: conv.ars,
      linked_count: linkedCount,
      linked_ars: linkedArs,
      remaining_ars: remainingArs,
      progress_pct: progressPct,
      is_over_budget: isOverBudget,
      over_budget_ars: overBudgetArs,
      in_horizon: inHorizon,
      missing_fx: missingFx,
    });

    if (item.status !== 'planned' || item.enabled !== 1) continue;

    if (!inHorizon) {
      beyondHorizonPlannedCount += 1;
      continue;
    }

    const isIncome = item.type === 'income';
    const effectiveArs = remainingArs;

    if (isIncome) {
      plannedIncomesTotalArs = round2(plannedIncomesTotalArs + effectiveArs);
    } else {
      plannedExpensesRemainingArs = round2(plannedExpensesRemainingArs + effectiveArs);
    }

    if (effectiveArs <= 0.01 && !missingFx) continue;

    const monthRange = getMonthDateRange(item.target_month);
    const hasExactDate = Boolean(item.target_date && isValidIsoDate(item.target_date));
    const displayDate = hasExactDate
      ? item.target_date!
      : isIncome
        ? monthRange.end
        : item.target_month === currentMonth
          ? today
          : monthRange.start;
    const sortDate = displayDate < today ? today : displayDate;

    const originalRatio = conv.ars > 0 ? effectiveArs / conv.ars : 1;
    const originalRemaining = round2(item.amount * originalRatio);

    rawEvents.push({
      id: `plan:${item.id}`,
      date: displayDate,
      month: item.target_month,
      kind: isIncome ? 'planned_income' : 'planned_expense',
      label: item.name,
      subtitle: isIncome
        ? linkedArs > 0
          ? 'Ingreso planeado (remanente)'
          : 'Ingreso planeado'
        : linkedArs > 0
          ? 'Presupuesto planeado (remanente)'
          : 'Presupuesto planeado',
      amount_original: isIncome ? originalRemaining : -originalRemaining,
      currency: item.currency,
      amount_ars: isIncome ? effectiveArs : -effectiveArs,
      is_overdue: false,
      is_undated: !hasExactDate,
      source_id: item.id,
      sort_date: sortDate,
      sort_priority: isIncome ? 5 : 3,
    });
  }

  rawEvents.sort(
    (a, b) =>
      compareAscii(a.sort_date, b.sort_date) ||
      a.sort_priority - b.sort_priority ||
      compareAscii(a.label, b.label) ||
      compareAscii(a.id, b.id)
  );

  let runningBalance = baseLiquidityArs;
  let minBalanceArs = baseLiquidityArs;
  let minBalanceDate = today;
  let minBalanceEventLabel = 'Liquidez base hoy';

  const timeline: LiquidityTimelineEvent[] = rawEvents.map((ev) => {
    runningBalance = round2(runningBalance + ev.amount_ars);
    if (runningBalance < minBalanceArs) {
      minBalanceArs = runningBalance;
      minBalanceDate = ev.date;
      minBalanceEventLabel = ev.label;
    }
    const { sort_date: _sd, sort_priority: _sp, ...publicEv } = ev;
    return {
      ...publicEv,
      running_balance_ars: runningBalance,
    };
  });

  const freeTodayConservativeArs = round2(
    baseLiquidityArs -
      cardStatementsTotalArs -
      recurringExpensesTotalArs -
      plannedExpensesRemainingArs
  );
  const projectedWithPlanArs = round2(
    freeTodayConservativeArs + plannedIncomesTotalArs + recurringIncomesTotalArs
  );

  return {
    today,
    current_month: currentMonth,
    horizon_months: horizonMonths,
    horizon_end_month: horizonEndMonth,
    base_liquidity_ars: baseLiquidityArs,
    selected_account_ids: selectedAccountIds,
    card_statements_total_ars: cardStatementsTotalArs,
    recurring_expenses_total_ars: recurringExpensesTotalArs,
    recurring_incomes_total_ars: recurringIncomesTotalArs,
    planned_expenses_remaining_ars: plannedExpensesRemainingArs,
    planned_incomes_total_ars: plannedIncomesTotalArs,
    free_today_conservative_ars: freeTodayConservativeArs,
    projected_with_plan_ars: projectedWithPlanArs,
    min_balance_ars: minBalanceArs,
    min_balance_date: minBalanceDate,
    min_balance_event_label: minBalanceEventLabel,
    has_cash_dip: minBalanceArs < 0,
    beyond_horizon_card_ars: beyondHorizonCardArs,
    beyond_horizon_card_count: beyondHorizonCardCount,
    beyond_horizon_planned_count: beyondHorizonPlannedCount,
    missing_fx_currencies: Array.from(missingFxSet),
    planned_evaluations: plannedEvaluations,
    timeline,
  };
}
