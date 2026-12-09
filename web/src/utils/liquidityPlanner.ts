import {
  SUPPORTED_CURRENCIES,
  type AccountWithBalance,
  type LiquidityPlanOptions,
  type LiquidityPlanResult,
  type LiquidityTimelineEvent,
  type PlannedItem,
  type PlannedItemEvaluation,
  type PlannerContext,
  type RecurringItem,
  type SupportedCurrency,
} from '../types';

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isSupportedCurrency(c: string): c is SupportedCurrency {
  return (SUPPORTED_CURRENCIES as readonly string[]).includes(c);
}

function isValidYearMonth(value: string): boolean {
  if (!/^\d{4}-\d{2}$/.test(value)) return false;
  const [, mStr] = value.split('-');
  const m = Number(mStr);
  return Number.isInteger(m) && m >= 1 && m <= 12;
}

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [yStr, mStr, dStr] = value.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function normalizeMonth(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return isValidYearMonth(trimmed) ? trimmed : null;
}

function addMonths(ym: string, delta: number): string {
  const [yStr, mStr] = ym.split('-');
  const year = Number(yStr);
  const monthIdx = Number(mStr) - 1;
  const d = new Date(Date.UTC(year, monthIdx + delta, 1));
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function getMonthDateRange(month: string): { start: string; end: string } {
  const [yStr, mStr] = month.split('-');
  const year = Number(yStr);
  const m = Number(mStr);
  const lastDay = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return {
    start: `${month}-01`,
    end: `${month}-${String(lastDay).padStart(2, '0')}`,
  };
}

function resolveDayInMonth(month: string, day: number): string {
  const [yStr, mStr] = month.split('-');
  const year = Number(yStr);
  const m = Number(mStr);
  const lastDay = new Date(Date.UTC(year, m, 0)).getUTCDate();
  const clamped = Math.max(1, Math.min(Math.trunc(day), lastDay));
  return `${month}-${String(clamped).padStart(2, '0')}`;
}

function normalizePositiveRate(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

interface InternalTimelineEvent extends Omit<LiquidityTimelineEvent, 'running_balance_ars'> {
  sort_date: string;
  sort_priority: number;
}

export const EMPTY_PLANNER_CONTEXT: PlannerContext = {
  upcoming_card_statements: [],
  posted_current_month_recurring_ids: [],
  planned_linked_totals: {},
};

export function computeLiquidityPlan(
  accounts: AccountWithBalance[],
  recurringItems: RecurringItem[],
  plannedItems: PlannedItem[],
  plannerContext: PlannerContext | undefined,
  options: LiquidityPlanOptions
): LiquidityPlanResult {
  const ctx = plannerContext ?? EMPTY_PLANNER_CONTEXT;
  const today = options.today;
  const currentMonth = today.slice(0, 7);
  const horizonMonths: 1 | 3 | 6 =
    options.horizonMonths === 1 || options.horizonMonths === 6 ? options.horizonMonths : 3;
  const horizonEndMonth = addMonths(currentMonth, horizonMonths - 1);

  const usdRate = normalizePositiveRate(options.fx?.usd_to_ars);
  const brlRate = normalizePositiveRate(options.fx?.brl_to_ars);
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
  const postedCurrentSet = new Set(ctx.posted_current_month_recurring_ids);
  const includeRecurringIncomes = options.includeRecurringIncomes ?? true;

  const rawEvents: InternalTimelineEvent[] = [];
  let cardStatementsTotalArs = 0;
  let beyondHorizonCardArs = 0;
  let beyondHorizonCardCount = 0;

  for (const stmt of ctx.upcoming_card_statements) {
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
    const linked = ctx.planned_linked_totals[item.id];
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
