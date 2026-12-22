import type {
  AccountWithBalance,
  LiquidityMonthlyGroup,
  LiquidityPlanOptions,
  LiquidityPlanResult,
  LiquidityTimelineEvent,
  PlannedCommitment,
  PlannedItem,
  PlannedItemEvaluation,
  PlannerContext,
  RecurringItem,
  SupportedCurrency,
} from '../types';

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isValidYearMonth(ym: string): boolean {
  if (!/^\d{4}-\d{2}$/.test(ym)) return false;
  const m = Number(ym.slice(5, 7));
  return m >= 1 && m <= 12;
}

function isValidIsoDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function addMonths(ym: string, delta: number): string {
  const [yStr, mStr] = ym.split('-');
  const d = new Date(Date.UTC(Number(yStr), Number(mStr) - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function getMonthDateRange(ym: string): { start: string; end: string } {
  const [yStr, mStr] = ym.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    start: `${ym}-01`,
    end: `${ym}-${String(lastDay).padStart(2, '0')}`,
  };
}

function resolveDayInMonth(month: string, day: number): string {
  const [yStr, mStr] = month.split('-');
  const lastDay = new Date(Date.UTC(Number(yStr), Number(mStr), 0)).getUTCDate();
  const clamped = Math.max(1, Math.min(Math.trunc(day), lastDay));
  return `${month}-${String(clamped).padStart(2, '0')}`;
}

function normalizeMonth(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return isValidYearMonth(trimmed) ? trimmed : null;
}

function normalizePositiveRate(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

function isSupportedCurrency(cur: string): cur is SupportedCurrency {
  return cur === 'ARS' || cur === 'USD' || cur === 'BRL';
}

interface InternalTimelineEvent extends Omit<LiquidityTimelineEvent, 'running_balance_ars'> {
  sort_date: string;
  sort_priority: number;
}

const EMPTY_CONTEXT: PlannerContext = {
  upcoming_card_statements: [],
  posted_current_month_recurring_ids: [],
  matched_current_month_recurring: [],
  planned_linked_totals: {},
  planned_commitments: [],
  suggested_living_estimate_ars: 0,
  suggested_living_months_count: 0,
  current_month_variable_spent_ars: 0,
  third_party_pending_ars: 0,
};

export function computeLiquidityPlan(
  accounts: AccountWithBalance[],
  recurringItems: RecurringItem[],
  plannedItems: PlannedItem[],
  plannerContext: PlannerContext | undefined,
  options: LiquidityPlanOptions
): LiquidityPlanResult {
  const ctx = plannerContext ?? EMPTY_CONTEXT;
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
  const excludedRecurringSet = new Set(options.excludedRecurringIds ?? []);
  const includedPastIncomeSet = new Set(options.includedPastIncomeRecurringIds ?? []);
  const includeRecurringIncomes = options.includeRecurringIncomes ?? true;

  const rawEvents: InternalTimelineEvent[] = [];
  let cardStatementsTotalArs = 0;
  let beyondHorizonCardArs = 0;
  let beyondHorizonCardCount = 0;
  let currentMonthOutflowsArs = 0;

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
    if (stmt.statement_month <= currentMonth) {
      currentMonthOutflowsArs = round2(currentMonthOutflowsArs + conv.ars);
    }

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
      month: sortDate.slice(0, 7),
      kind: 'card_statement',
      label: `Resumen ${stmt.account_name}`,
      subtitle: detailParts.length > 0 ? detailParts.join(' · ') : `Resumen ${stmt.statement_month}`,
      amount_original: -rawOutflow,
      currency: stmt.currency,
      amount_ars: -conv.ars,
      is_overdue: stmt.is_overdue,
      is_undated: false,
      is_past_due: stmt.is_overdue,
      original_date: stmt.is_overdue ? stmt.due_date : undefined,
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

      const isIncome = rec.type === 'income';
      let eventDate: string;
      let sortDate: string;
      let isUndated = false;
      let isPastDue = false;
      let originalDate: string | undefined;

      if (isCurrentMonth) {
        if (postedCurrentSet.has(rec.id)) continue;
        if (excludedRecurringSet.has(rec.id)) continue;
        if (rec.day_of_month !== null && rec.day_of_month !== undefined) {
          const resolved = resolveDayInMonth(month, rec.day_of_month);
          if (resolved < today) {
            if (isIncome && !includedPastIncomeSet.has(rec.id)) continue;
            eventDate = resolved;
            sortDate = today;
            isPastDue = true;
            originalDate = resolved;
          } else {
            eventDate = resolved;
            sortDate = resolved;
          }
        } else {
          isUndated = true;
          eventDate = isIncome ? monthRange.end : today;
          sortDate = eventDate;
        }
      } else if (rec.day_of_month !== null && rec.day_of_month !== undefined) {
        eventDate = resolveDayInMonth(month, rec.day_of_month);
        sortDate = eventDate;
      } else {
        isUndated = true;
        eventDate = isIncome ? monthRange.end : monthRange.start;
        sortDate = eventDate;
      }

      const conv = convertToArs(rec.amount, rec.currency);
      const acc = accountMap.get(rec.account_id);

      if (isIncome) {
        recurringIncomesTotalArs = round2(recurringIncomesTotalArs + conv.ars);
      } else {
        recurringExpensesTotalArs = round2(recurringExpensesTotalArs + conv.ars);
        if (isCurrentMonth) {
          currentMonthOutflowsArs = round2(currentMonthOutflowsArs + conv.ars);
        }
      }

      rawEvents.push({
        id: `rec:${rec.id}:${month}`,
        date: eventDate,
        month: sortDate.slice(0, 7),
        kind: isIncome ? 'recurring_income' : 'recurring_expense',
        label: rec.name,
        subtitle: `${isIncome ? 'Ingreso fijo' : 'Gasto fijo'}${acc ? ` · ${acc.name}` : ''}`,
        amount_original: isIncome ? rec.amount : -rec.amount,
        currency: rec.currency,
        amount_ars: isIncome ? conv.ars : -conv.ars,
        is_overdue: false,
        is_undated: isUndated,
        is_past_due: isPastDue,
        original_date: originalDate,
        source_id: rec.id,
        sort_date: sortDate,
        sort_priority: isIncome ? 4 : 2,
      });
    }
  }

  const commitmentsByPlan = new Map<string, PlannedCommitment[]>();
  for (const c of ctx.planned_commitments ?? []) {
    const list = commitmentsByPlan.get(c.planned_item_id) ?? [];
    list.push(c);
    commitmentsByPlan.set(c.planned_item_id, list);
  }

  let plannedExpensesRemainingArs = 0;
  let plannedIncomesTotalArs = 0;
  let beyondHorizonPlannedCount = 0;
  let beyondHorizonPlannedArs = 0;
  const plannedEvaluations: PlannedItemEvaluation[] = [];

  for (const item of plannedItems) {
    const itemCommitments = commitmentsByPlan.get(item.id) ?? [];
    const pendingCommitments = itemCommitments.filter((c) => c.status === 'pending');
    const isActivePlan = item.status === 'planned' && item.enabled === 1;

    const hasPendingCommitmentInHorizon = pendingCommitments.some(
      (c) => c.due_date.slice(0, 7) <= horizonEndMonth
    );
    const baseInHorizon = item.target_month <= horizonEndMonth;
    const inHorizon = baseInHorizon || hasPendingCommitmentInHorizon;
    const conv = convertToArs(item.amount, item.currency, isActivePlan && baseInHorizon);

    let linkedCount = 0;
    let linkedArs = 0;
    let missingFx = conv.missingFx;
    const linked = ctx.planned_linked_totals[item.id];
    if (linked) {
      linkedCount = linked.count;
      const lArs = round2(linked.ars);
      const lUsd = convertToArs(linked.usd, 'USD', isActivePlan && inHorizon);
      const lBrl = convertToArs(linked.brl, 'BRL', isActivePlan && inHorizon);
      linkedArs = round2(lArs + lUsd.ars + lBrl.ars);
      if (lUsd.missingFx || lBrl.missingFx) missingFx = true;
    }

    let pendingCommitmentsArs = 0;
    const evaluatedCommitments = pendingCommitments.map((c) => {
      const cMonth = c.due_date.slice(0, 7);
      const cInHorizon = cMonth <= horizonEndMonth;
      const cConv = convertToArs(c.amount, c.currency, isActivePlan && cInHorizon);
      if (cConv.missingFx) missingFx = true;
      pendingCommitmentsArs = round2(pendingCommitmentsArs + cConv.ars);
      return { commitment: c, cMonth, cInHorizon, cConv };
    });

    const remainingArs = Math.max(0, round2(conv.ars - linkedArs));
    const floatingRemainingArs = Math.max(0, round2(remainingArs - pendingCommitmentsArs));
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
      pending_commitments_count: pendingCommitments.length,
      pending_commitments_ars: pendingCommitmentsArs,
      floating_remaining_ars: floatingRemainingArs,
      commitments: itemCommitments,
      progress_pct: progressPct,
      is_over_budget: isOverBudget,
      over_budget_ars: overBudgetArs,
      in_horizon: inHorizon,
      missing_fx: missingFx,
    });

    if (!isActivePlan) continue;

    const isIncome = item.type === 'income';
    let countedBeyondForThisPlan = false;

    for (const { commitment: c, cMonth, cInHorizon, cConv } of evaluatedCommitments) {
      if (!cInHorizon) {
        beyondHorizonPlannedArs = round2(beyondHorizonPlannedArs + cConv.ars);
        if (!countedBeyondForThisPlan) {
          beyondHorizonPlannedCount += 1;
          countedBeyondForThisPlan = true;
        }
        continue;
      }

      if (isIncome) {
        plannedIncomesTotalArs = round2(plannedIncomesTotalArs + cConv.ars);
      } else {
        plannedExpensesRemainingArs = round2(plannedExpensesRemainingArs + cConv.ars);
        if (cMonth <= currentMonth) {
          currentMonthOutflowsArs = round2(currentMonthOutflowsArs + cConv.ars);
        }
      }

      if (cConv.ars <= 0.01 && !cConv.missingFx) continue;

      const isPastDue = c.due_date < today;
      const sortDate = isPastDue ? today : c.due_date;

      rawEvents.push({
        id: `plan:${item.id}:c:${c.id}`,
        date: c.due_date,
        month: sortDate.slice(0, 7),
        kind: 'planned_commitment',
        label: `${item.name} · ${c.label}`,
        subtitle: isIncome ? 'Cobro agendado del plan' : 'Pago agendado del plan',
        amount_original: isIncome ? c.amount : -c.amount,
        currency: c.currency,
        amount_ars: isIncome ? cConv.ars : -cConv.ars,
        is_overdue: false,
        is_undated: false,
        is_past_due: isPastDue,
        original_date: isPastDue ? c.due_date : undefined,
        source_id: item.id,
        sort_date: sortDate,
        sort_priority: isIncome ? 5 : 3,
      });
    }

    const effectiveFloatingArs = floatingRemainingArs;
    if (!baseInHorizon) {
      if (effectiveFloatingArs > 0.01 || (pendingCommitments.length === 0 && !countedBeyondForThisPlan)) {
        beyondHorizonPlannedArs = round2(beyondHorizonPlannedArs + effectiveFloatingArs);
        if (!countedBeyondForThisPlan) {
          beyondHorizonPlannedCount += 1;
          countedBeyondForThisPlan = true;
        }
      }
      continue;
    }

    if (isIncome) {
      plannedIncomesTotalArs = round2(plannedIncomesTotalArs + effectiveFloatingArs);
    } else {
      plannedExpensesRemainingArs = round2(plannedExpensesRemainingArs + effectiveFloatingArs);
      if (item.target_month <= currentMonth) {
        currentMonthOutflowsArs = round2(currentMonthOutflowsArs + effectiveFloatingArs);
      }
    }

    if (effectiveFloatingArs <= 0.01 && !(pendingCommitments.length === 0 && missingFx)) continue;

    const monthRange = getMonthDateRange(item.target_month);
    const hasExactDate = Boolean(item.target_date && isValidIsoDate(item.target_date));
    const displayDate = hasExactDate
      ? item.target_date!
      : isIncome
        ? monthRange.end
        : item.target_month === currentMonth
          ? today
          : monthRange.start;
    const isPastDue = displayDate < today;
    const sortDate = isPastDue ? today : displayDate;

    const originalRatio = conv.ars > 0 ? effectiveFloatingArs / conv.ars : 1;
    const originalRemaining = round2(item.amount * originalRatio);

    rawEvents.push({
      id: `plan:${item.id}`,
      date: displayDate,
      month: sortDate.slice(0, 7),
      kind: isIncome ? 'planned_income' : 'planned_expense',
      label: item.name,
      subtitle:
        pendingCommitments.length > 0
          ? isIncome
            ? 'Resto sin agendar del ingreso'
            : 'Resto sin agendar del presupuesto'
          : isIncome
            ? linkedArs > 0
              ? 'Ingreso planeado (remanente)'
              : 'Ingreso planeado'
            : linkedArs > 0
              ? 'Presupuesto planeado (remanente)'
              : 'Presupuesto planeado',
      amount_original: isIncome ? originalRemaining : -originalRemaining,
      currency: item.currency,
      amount_ars: isIncome ? effectiveFloatingArs : -effectiveFloatingArs,
      is_overdue: false,
      is_undated: !hasExactDate,
      is_past_due: isPastDue,
      original_date: isPastDue ? displayDate : undefined,
      source_id: item.id,
      sort_date: sortDate,
      sort_priority: isIncome ? 5 : 3,
    });
  }

  let livingEstimateTotalArs = 0;
  const effectiveLivingEstimateArs =
    options.livingEstimateEnabled &&
    typeof options.livingEstimateArs === 'number' &&
    Number.isFinite(options.livingEstimateArs) &&
    options.livingEstimateArs > 0
      ? round2(options.livingEstimateArs)
      : 0;

  if (effectiveLivingEstimateArs > 0) {
    const alreadySpentCurrent = Math.max(
      0,
      round2(ctx.current_month_variable_spent_ars ?? 0)
    );
    for (let i = 0; i < horizonMonths; i++) {
      const month = addMonths(currentMonth, i);
      const monthRange = getMonthDateRange(month);
      const amt =
        i === 0
          ? Math.max(0, round2(effectiveLivingEstimateArs - alreadySpentCurrent))
          : effectiveLivingEstimateArs;
      if (amt <= 0.01) continue;

      livingEstimateTotalArs = round2(livingEstimateTotalArs + amt);
      if (i === 0) {
        currentMonthOutflowsArs = round2(currentMonthOutflowsArs + amt);
      }

      rawEvents.push({
        id: `living:${month}`,
        date: monthRange.end,
        month,
        kind: 'living_estimate',
        label: 'Gastos diarios estimados',
        subtitle:
          i === 0 && alreadySpentCurrent > 0
            ? 'Resto variable estimado del mes'
            : 'Estimado mensual variable',
        amount_original: -amt,
        currency: 'ARS',
        amount_ars: -amt,
        is_overdue: false,
        is_undated: true,
        is_past_due: false,
        sort_date: monthRange.end,
        sort_priority: 3,
      });
    }
  }

  rawEvents.sort(
    (a, b) =>
      compareAscii(a.sort_date, b.sort_date) ||
      a.sort_priority - b.sort_priority ||
      compareAscii(a.date, b.date) ||
      compareAscii(a.label, b.label) ||
      compareAscii(a.id, b.id)
  );

  let runningBalance = baseLiquidityArs;
  let minBalanceArs = baseLiquidityArs;
  let minBalanceDate = today;
  let minBalanceEventLabel = 'Liquidez base hoy';

  const groupMap = new Map<string, LiquidityMonthlyGroup>();
  const monthlyGroups: LiquidityMonthlyGroup[] = [];

  const timeline: LiquidityTimelineEvent[] = rawEvents.map((ev) => {
    runningBalance = round2(runningBalance + ev.amount_ars);
    if (runningBalance < minBalanceArs) {
      minBalanceArs = runningBalance;
      minBalanceDate = ev.date;
      minBalanceEventLabel = ev.label;
    }
    const { sort_date: _sd, sort_priority: _sp, ...publicEv } = ev;
    const finalized: LiquidityTimelineEvent = {
      ...publicEv,
      running_balance_ars: runningBalance,
    };

    let grp = groupMap.get(finalized.month);
    if (!grp) {
      grp = {
        month: finalized.month,
        events: [],
        month_inflows_ars: 0,
        month_outflows_ars: 0,
        month_net_ars: 0,
        closing_balance_ars: runningBalance,
      };
      groupMap.set(finalized.month, grp);
      monthlyGroups.push(grp);
    }
    grp.events.push(finalized);
    if (finalized.amount_ars >= 0) {
      grp.month_inflows_ars = round2(grp.month_inflows_ars + finalized.amount_ars);
    } else {
      grp.month_outflows_ars = round2(grp.month_outflows_ars + Math.abs(finalized.amount_ars));
    }
    grp.month_net_ars = round2(grp.month_inflows_ars - grp.month_outflows_ars);
    grp.closing_balance_ars = runningBalance;

    return finalized;
  });

  const totalExpectedIncomesArs = round2(plannedIncomesTotalArs + recurringIncomesTotalArs);
  const totalExpectedOutflowsArs = round2(
    cardStatementsTotalArs +
      recurringExpensesTotalArs +
      plannedExpensesRemainingArs +
      livingEstimateTotalArs
  );
  const freeTodayConservativeArs = round2(baseLiquidityArs - totalExpectedOutflowsArs);
  const projectedWithPlanArs = round2(freeTodayConservativeArs + totalExpectedIncomesArs);
  const currentMonthFreeWithoutFutureIncomeArs = round2(
    baseLiquidityArs - currentMonthOutflowsArs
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
    living_estimate_total_ars: livingEstimateTotalArs,
    total_expected_incomes_ars: totalExpectedIncomesArs,
    total_expected_outflows_ars: totalExpectedOutflowsArs,
    current_month_outflows_ars: currentMonthOutflowsArs,
    current_month_free_without_future_income_ars: currentMonthFreeWithoutFutureIncomeArs,
    free_today_conservative_ars: freeTodayConservativeArs,
    projected_with_plan_ars: projectedWithPlanArs,
    min_balance_ars: minBalanceArs,
    min_balance_date: minBalanceDate,
    min_balance_event_label: minBalanceEventLabel,
    has_cash_dip: minBalanceArs < 0,
    beyond_horizon_card_ars: beyondHorizonCardArs,
    beyond_horizon_card_count: beyondHorizonCardCount,
    beyond_horizon_planned_count: beyondHorizonPlannedCount,
    beyond_horizon_planned_ars: beyondHorizonPlannedArs,
    missing_fx_currencies: Array.from(missingFxSet),
    planned_evaluations: plannedEvaluations,
    timeline,
    monthly_groups: monthlyGroups,
  };
}
