import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Coins,
  Compass,
  CreditCard,
  Pencil,
  Plus,
  Repeat,
  RotateCcw,
  ShieldCheck,
  Target,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { fetchPlannedItemTransactions, formatMoney } from '../api';
import type {
  AccountWithBalance,
  Category,
  FxSnapshot,
  LiquidityTimelineEvent,
  PlannedItem,
  PlannedItemEvaluation,
  PlannerContext,
  RecurringItem,
  Transaction,
} from '../types';
import { formatFxEquivalent } from '../utils/dashboardViewModel';
import { formatMonthEs, formatShortDateEs } from '../utils/format';
import { computeLiquidityPlan } from '../utils/liquidityPlanner';

interface Props {
  today: string;
  accounts: AccountWithBalance[];
  categories: Category[];
  recurringItems: RecurringItem[];
  plannedItems: PlannedItem[];
  plannerContext?: PlannerContext;
  fx?: FxSnapshot | null;
  refreshVersion?: number;
  onAddPlanned: () => void;
  onEditPlanned: (item: PlannedItem) => void;
  onEditTransaction?: (tx: Transaction) => void;
  onTogglePlannedEnabled: (item: PlannedItem, nextEnabled: 0 | 1) => Promise<void>;
  onTogglePlannedStatus: (item: PlannedItem, nextStatus: 'planned' | 'completed') => Promise<void>;
  onRealizePlanned: (item: PlannedItem, suggestedAmount?: number) => void;
  onDeletePlanned: (item: PlannedItem) => void;
  onOpenFxSettings?: () => void;
}

const HORIZON_OPTIONS: Array<{ value: 1 | 3 | 6; label: string }> = [
  { value: 1, label: 'Este mes' },
  { value: 3, label: '3 meses' },
  { value: 6, label: '6 meses' },
];

export function LiquidityPlannerCard({
  today,
  accounts,
  categories,
  recurringItems,
  plannedItems,
  plannerContext,
  fx,
  refreshVersion = 0,
  onAddPlanned,
  onEditPlanned,
  onEditTransaction,
  onTogglePlannedEnabled,
  onTogglePlannedStatus,
  onRealizePlanned,
  onDeletePlanned,
  onOpenFxSettings,
}: Props) {
  const liquidAccounts = useMemo(
    () => accounts.filter((a) => a.type !== 'credit_card'),
    [accounts]
  );

  const [horizonMonths, setHorizonMonths] = useState<1 | 3 | 6>(3);
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[] | null>(null);
  const [includeRecurringIncomes, setIncludeRecurringIncomes] = useState(true);
  const [activeTab, setActiveTab] = useState<'plan' | 'timeline'>('plan');
  const [showCompleted, setShowCompleted] = useState(false);
  const [optimisticEnabled, setOptimisticEnabled] = useState<Record<string, 0 | 1>>({});
  const [expandedPlanId, setExpandedPlanId] = useState<string | null>(null);
  const [expandedTxs, setExpandedTxs] = useState<Record<string, Transaction[]>>({});
  const [loadingPlanId, setLoadingPlanId] = useState<string | null>(null);
  const [expandedError, setExpandedError] = useState('');

  const catMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const accMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  // Clear optimistic overrides once server state catches up
  useEffect(() => {
    setOptimisticEnabled((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [id, val] of Object.entries(prev)) {
        const item = plannedItems.find((p) => p.id === id);
        if (!item || item.enabled === val) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [plannedItems]);

  const effectiveSelectedIds = useMemo(() => {
    if (selectedAccountIds === null) {
      return liquidAccounts.filter((a) => a.currency === 'ARS').map((a) => a.id);
    }
    const valid = new Set(liquidAccounts.map((a) => a.id));
    return selectedAccountIds.filter((id) => valid.has(id));
  }, [liquidAccounts, selectedAccountIds]);

  const effectivePlannedItems = useMemo(
    () =>
      plannedItems.map((item) =>
        item.id in optimisticEnabled ? { ...item, enabled: optimisticEnabled[item.id] } : item
      ),
    [plannedItems, optimisticEnabled]
  );

  const plan = useMemo(
    () =>
      computeLiquidityPlan(accounts, recurringItems, effectivePlannedItems, plannerContext, {
        today,
        horizonMonths,
        selectedAccountIds: effectiveSelectedIds,
        includeRecurringIncomes,
        fx,
      }),
    [
      accounts,
      recurringItems,
      effectivePlannedItems,
      plannerContext,
      today,
      horizonMonths,
      effectiveSelectedIds,
      includeRecurringIncomes,
      fx,
    ]
  );

  const hasRecurringIncomes = useMemo(
    () =>
      recurringItems.some(
        (r) =>
          r.active === 1 &&
          r.type === 'income' &&
          accounts.find((a) => a.id === r.account_id)?.type !== 'credit_card'
      ),
    [recurringItems, accounts]
  );

  const activeEvaluations = useMemo(
    () => plan.planned_evaluations.filter((e) => e.item.status === 'planned'),
    [plan.planned_evaluations]
  );
  const completedEvaluations = useMemo(
    () => plan.planned_evaluations.filter((e) => e.item.status === 'completed'),
    [plan.planned_evaluations]
  );

  const expandedEval = useMemo(
    () => (expandedPlanId ? plan.planned_evaluations.find((e) => e.item.id === expandedPlanId) ?? null : null),
    [expandedPlanId, plan.planned_evaluations]
  );
  const expandedRefreshKey = expandedEval
    ? `${expandedEval.item.id}:${expandedEval.linked_count}:${expandedEval.linked_ars}:${refreshVersion}`
    : '';

  useEffect(() => {
    if (!expandedPlanId) return;
    if (!expandedEval || expandedEval.linked_count === 0) {
      setExpandedPlanId(null);
      return;
    }
    let cancelled = false;
    setLoadingPlanId(expandedPlanId);
    setExpandedError('');
    void fetchPlannedItemTransactions(expandedPlanId)
      .then((res) => {
        if (cancelled) return;
        setExpandedTxs((prev) => ({ ...prev, [expandedPlanId]: res.transactions }));
      })
      .catch((err) => {
        if (cancelled) return;
        setExpandedError(err instanceof Error ? err.message : 'No se pudo cargar el desglose del plan');
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingPlanId((cur) => (cur === expandedPlanId ? null : cur));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [expandedPlanId, expandedRefreshKey, expandedEval]);

  const toggleExpandPlan = (planId: string) => {
    setExpandedError('');
    setExpandedPlanId((prev) => (prev === planId ? null : planId));
  };

  const renderExpandedPlanDetail = (ev: PlannedItemEvaluation) => {
    const { item } = ev;
    const txs = expandedTxs[item.id] ?? [];
    const isLoading = loadingPlanId === item.id && txs.length === 0;
    const planCat = item.category_id ? catMap.get(item.category_id) : null;

    const toArs = (amount: number, currency: string): number => {
      if (currency === 'USD' && fx?.usd_to_ars && fx.usd_to_ars > 0) return amount * fx.usd_to_ars;
      if (currency === 'BRL' && fx?.brl_to_ars && fx.brl_to_ars > 0) return amount * fx.brl_to_ars;
      return amount;
    };

    const breakdownTotals = new Map<string, number>();
    let totalBreakdownArs = 0;
    for (const tx of txs) {
      const catId = tx.category_id ?? 'otros';
      const amtArs = toArs(tx.amount, tx.currency);
      breakdownTotals.set(catId, (breakdownTotals.get(catId) ?? 0) + amtArs);
      totalBreakdownArs += amtArs;
    }
    const breakdown = Array.from(breakdownTotals.entries())
      .map(([catId, total]) => {
        const cat = catMap.get(catId);
        return {
          category_id: catId,
          name: cat?.name ?? 'Otros / Trámites',
          icon: cat?.icon ?? '📦',
          color: cat?.color ?? '#9E9E9E',
          total: Math.round(total * 100) / 100,
          pct: totalBreakdownArs > 0 ? Math.round((total / totalBreakdownArs) * 100) : 0,
        };
      })
      .sort((a, b) => b.total - a.total);

    return (
      <div className="mt-2.5 rounded-xl border border-white/8 bg-[#0e1116] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
            Desglose interno ({ev.linked_count} {ev.linked_count === 1 ? 'movimiento' : 'movimientos'})
          </span>
          {item.type === 'expense' && planCat && (
            <span className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-[var(--bg-surface-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-subtle)]">
              En Análisis: {planCat.icon} {planCat.name}
            </span>
          )}
        </div>

        {isLoading ? (
          <p className="py-2 text-xs text-[var(--text-muted)]">Cargando movimientos del plan...</p>
        ) : expandedError ? (
          <p className="py-2 text-xs text-[#f87171]">{expandedError}</p>
        ) : txs.length === 0 ? (
          <p className="py-2 text-xs text-[var(--text-muted)]">No se encontraron movimientos asociados.</p>
        ) : (
          <div className="space-y-3">
            {breakdown.length > 0 && (
              <div className="space-y-2">
                <div className="flex h-2 w-full overflow-hidden rounded-full bg-white/10">
                  {breakdown.map((b) => (
                    <div
                      key={b.category_id}
                      style={{ width: `${Math.max(2, b.pct)}%`, backgroundColor: b.color }}
                      title={`${b.name}: ${formatMoney(b.total)} (${b.pct}%)`}
                      className="h-full first:rounded-l-full last:rounded-r-full"
                    />
                  ))}
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-1.5">
                  {breakdown.map((b) => (
                    <div key={b.category_id} className="inline-flex items-center gap-1.5 text-xs tabular-nums">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: b.color }}
                        aria-hidden="true"
                      />
                      <span className="text-[var(--text-subtle)]">
                        {b.icon} {b.name}
                      </span>
                      <span className="font-semibold text-[var(--text-primary)]">
                        {formatMoney(b.total)}
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)]">{b.pct}%</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="divide-y divide-white/8 border-t border-white/8 pt-1">
              {txs.map((tx) => {
                const txCat = tx.category_id ? catMap.get(tx.category_id) : null;
                const txAcc = accMap.get(tx.account_id);
                return (
                  <div
                    key={tx.id}
                    className="flex items-center justify-between gap-2 py-2 text-xs first:pt-1.5 last:pb-0"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-[var(--text-primary)]">
                        {tx.description}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-[var(--text-muted)] tabular-nums">
                        {formatShortDateEs(tx.occurred_at)} ·{' '}
                        {txCat ? `${txCat.icon} ${txCat.name}` : 'Sin categoría'}
                        {txAcc ? ` · ${txAcc.name}` : ''}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="font-semibold text-[var(--text-primary)] tabular-nums">
                        {formatMoney(tx.amount, tx.currency)}
                      </span>
                      {onEditTransaction && (
                        <button
                          type="button"
                          onClick={() => onEditTransaction(tx)}
                          aria-label={`Editar ${tx.description}`}
                          title="Editar movimiento"
                          className="inline-flex min-h-[32px] min-w-[32px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-white/8 hover:text-[var(--text-primary)]"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  };

  const hasAnyForeignInPlan = useMemo(() => {
    if (plan.missing_fx_currencies.length > 0) return true;
    if (effectiveSelectedIds.some((id) => liquidAccounts.find((a) => a.id === id)?.currency !== 'ARS')) {
      return true;
    }
    if (activeEvaluations.some((e) => e.item.currency !== 'ARS')) return true;
    return plan.timeline.some((ev) => ev.currency !== 'ARS');
  }, [plan, effectiveSelectedIds, liquidAccounts, activeEvaluations]);

  const toggleAccount = (accountId: string) => {
    const current = new Set(effectiveSelectedIds);
    if (current.has(accountId)) {
      current.delete(accountId);
    } else {
      current.add(accountId);
    }
    setSelectedAccountIds(Array.from(current));
  };

  const handleSwitchEnabled = (item: PlannedItem) => {
    const nextEnabled: 0 | 1 = item.enabled === 1 ? 0 : 1;
    setOptimisticEnabled((prev) => ({ ...prev, [item.id]: nextEnabled }));
    void onTogglePlannedEnabled(item, nextEnabled).catch(() => {
      setOptimisticEnabled((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    });
  };

  const conservativeParts: string[] = [];
  if (plan.card_statements_total_ars > 0) {
    conservativeParts.push(`TC ${formatMoney(plan.card_statements_total_ars)}`);
  }
  if (plan.recurring_expenses_total_ars > 0) {
    conservativeParts.push(`Fijos ${formatMoney(plan.recurring_expenses_total_ars)}`);
  }
  if (plan.planned_expenses_remaining_ars > 0) {
    conservativeParts.push(`Plan ${formatMoney(plan.planned_expenses_remaining_ars)}`);
  }
  const conservativeSubtitle =
    conservativeParts.length > 0
      ? `Sin ingresos futuros · ${conservativeParts.join(' · ')}`
      : 'Sin ingresos futuros ni egresos previstos';

  const totalExpectedIncomesArs =
    plan.planned_incomes_total_ars + plan.recurring_incomes_total_ars;
  const projectedSubtitle =
    totalExpectedIncomesArs > 0
      ? `Al cierre de ${formatMonthEs(plan.horizon_end_month)} · +${formatMoney(totalExpectedIncomesArs)} previstos`
      : `Al cierre de ${formatMonthEs(plan.horizon_end_month)} · sin ingresos futuros activos`;

  const fxChipLabel =
    plan.missing_fx_currencies.length > 0
      ? `Falta cotización ${plan.missing_fx_currencies.join('/')}`
      : fx?.usd_to_ars
        ? `USD ${fx.source_label}: ${formatMoney(fx.usd_to_ars, 'ARS')}`
        : 'Configurar FX';

  const renderEventIcon = (kind: LiquidityTimelineEvent['kind']) => {
    switch (kind) {
      case 'card_statement':
        return <CreditCard className="h-3.5 w-3.5 text-[#a1a9b8]" aria-hidden="true" />;
      case 'recurring_income':
        return <Repeat className="h-3.5 w-3.5 text-[#34d399]" aria-hidden="true" />;
      case 'recurring_expense':
        return <Repeat className="h-3.5 w-3.5 text-[#a1a9b8]" aria-hidden="true" />;
      case 'planned_income':
        return <TrendingUp className="h-3.5 w-3.5 text-[#34d399]" aria-hidden="true" />;
      default:
        return <Target className="h-3.5 w-3.5 text-[var(--filter-ink)]" aria-hidden="true" />;
    }
  };

  return (
    <div className="overflow-hidden rounded-2xl border border-white/12 bg-[var(--bg-surface)] shadow-sm">
      {/* Header & Horizon Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <Compass className="h-4 w-4 text-[var(--filter-ink)]" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">
            Simulador de liquidez
          </h3>
          {hasAnyForeignInPlan &&
            (onOpenFxSettings ? (
              <button
                type="button"
                onClick={onOpenFxSettings}
                title="Configurar cotización para convertir USD y BRL en el simulador"
                className={`inline-flex min-h-[26px] items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium tabular-nums transition ${
                  plan.missing_fx_currencies.length > 0
                    ? 'border-amber-400/40 bg-amber-400/12 text-[#fbbf24] hover:border-amber-400/65'
                    : 'border-white/12 bg-[var(--bg-surface-elevated)] text-[var(--text-secondary)] hover:border-white/25 hover:text-[var(--text-primary)]'
                }`}
              >
                <Coins className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>{fxChipLabel}</span>
              </button>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full border border-white/12 bg-[var(--bg-surface-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)] tabular-nums">
                <Coins className="h-3 w-3 shrink-0" aria-hidden="true" />
                {fxChipLabel}
              </span>
            ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="radiogroup"
            aria-label="Horizonte de simulación"
            className="inline-flex rounded-xl border border-white/10 bg-[#0b0d10] p-0.5"
          >
            {HORIZON_OPTIONS.map((opt) => {
              const active = horizonMonths === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setHorizonMonths(opt.value)}
                  className={`min-h-[32px] rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                    active
                      ? 'bg-[#171b22] text-[#f3f5f8] shadow-sm'
                      : 'text-[#8b95a7] hover:text-[#d3dae6]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onAddPlanned}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[var(--action-bg)] px-3.5 py-1.5 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)]"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Planificar
          </button>
        </div>
      </div>

      {/* Base Liquidity Account Chips & Recurring Incomes Toggle */}
      <div className="flex flex-wrap items-center gap-1.5 px-4 pb-3.5">
        <span className="mr-1 text-xs font-medium text-[var(--text-muted)]">
          Base ({formatMoney(plan.base_liquidity_ars)}):
        </span>
        {liquidAccounts.length === 0 ? (
          <span className="text-xs text-[var(--text-muted)]">
            Sin cuentas líquidas cargadas
          </span>
        ) : (
          liquidAccounts.map((acc) => {
            const selected = effectiveSelectedIds.includes(acc.id);
            return (
              <button
                key={acc.id}
                type="button"
                aria-pressed={selected}
                onClick={() => toggleAccount(acc.id)}
                className={`inline-flex min-h-[30px] items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs transition tabular-nums ${
                  selected
                    ? 'border-[var(--filter-border)] bg-[var(--filter-surface)] font-medium text-[var(--text-primary)]'
                    : 'border-white/10 bg-[var(--bg-surface-subtle)] text-[var(--text-muted)] hover:border-white/20 hover:text-[var(--text-secondary)]'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    selected ? 'bg-[var(--filter-accent)]' : 'bg-white/25'
                  }`}
                  aria-hidden="true"
                />
                <span>{acc.name}</span>
                <span className={selected ? 'text-[var(--text-subtle)]' : 'text-[var(--text-muted)]'}>
                  {formatMoney(acc.balance, acc.currency)}
                </span>
              </button>
            );
          })
        )}

        {hasRecurringIncomes && (
          <button
            type="button"
            aria-pressed={includeRecurringIncomes}
            onClick={() => setIncludeRecurringIncomes((v) => !v)}
            className={`ml-auto inline-flex min-h-[30px] items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition tabular-nums ${
              includeRecurringIncomes
                ? 'border-emerald-400/35 bg-emerald-400/12 text-[#34d399]'
                : 'border-white/10 bg-[var(--bg-surface-subtle)] text-[var(--text-muted)] hover:border-white/20 hover:text-[var(--text-secondary)]'
            }`}
          >
            <Repeat className="h-3 w-3" aria-hidden="true" />
            <span>
              Ingresos fijos
              {includeRecurringIncomes && plan.recurring_incomes_total_ars > 0
                ? ` (+${formatMoney(plan.recurring_incomes_total_ars)})`
                : ' (off)'}
            </span>
          </button>
        )}
      </div>

      {/* 3-Cell KPI Strip */}
      <div className="grid grid-cols-1 divide-y divide-white/8 border-y border-white/8 bg-[var(--bg-surface-subtle)] sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {/* Conservative Free Today */}
        <div className="px-4 py-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              Libre hoy (conservador)
            </span>
            <ShieldCheck
              className={`h-4 w-4 ${
                plan.free_today_conservative_ars >= 0
                  ? 'text-[var(--text-secondary)]'
                  : 'text-[var(--negative)]'
              }`}
              aria-hidden="true"
            />
          </div>
          <p
            className={`mt-1.5 text-xl font-bold tracking-tight tabular-nums sm:text-2xl ${
              plan.free_today_conservative_ars >= 0
                ? 'text-[var(--text-primary)]'
                : 'text-[var(--negative)]'
            }`}
          >
            {formatMoney(plan.free_today_conservative_ars)}
          </p>
          <p className="mt-1 text-xs text-[var(--text-muted)] tabular-nums">
            {conservativeSubtitle}
          </p>
        </div>

        {/* Projected With Plan (Primary Outcome) */}
        <div
          className={`px-4 py-3.5 ${
            plan.projected_with_plan_ars >= 0
              ? 'bg-gradient-to-br from-emerald-500/[0.08] via-[var(--bg-surface-subtle)] to-[var(--bg-surface-subtle)]'
              : 'bg-gradient-to-br from-rose-500/[0.08] via-[var(--bg-surface-subtle)] to-[var(--bg-surface-subtle)]'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--text-primary)]">
              Proyectado con plan
            </span>
            <TrendingUp
              className={`h-4 w-4 ${
                plan.projected_with_plan_ars >= 0
                  ? 'text-[var(--positive)]'
                  : 'text-[var(--negative)]'
              }`}
              aria-hidden="true"
            />
          </div>
          <p
            className={`mt-1.5 text-xl font-bold tracking-tight tabular-nums sm:text-2xl ${
              plan.projected_with_plan_ars >= 0
                ? 'text-[var(--positive)]'
                : 'text-[var(--negative)]'
            }`}
          >
            {formatMoney(plan.projected_with_plan_ars)}
          </p>
          <p className="mt-1 text-xs text-[var(--text-muted)] tabular-nums">{projectedSubtitle}</p>
        </div>

        {/* Minimum Cash Point */}
        <button
          type="button"
          onClick={() => setActiveTab('timeline')}
          className="px-4 py-3.5 text-left transition hover:bg-white/[0.025]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              Mínimo en el camino
            </span>
            {plan.has_cash_dip ? (
              <AlertTriangle className="h-4 w-4 text-[#fbbf24]" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-[var(--positive)]" aria-hidden="true" />
            )}
          </div>
          <p
            className={`mt-1.5 text-xl font-bold tracking-tight tabular-nums sm:text-2xl ${
              plan.has_cash_dip ? 'text-[#fbbf24]' : 'text-[var(--text-primary)]'
            }`}
          >
            {formatMoney(plan.min_balance_ars)}
          </p>
          <p
            className={`mt-1 text-xs tabular-nums ${
              plan.has_cash_dip ? 'font-medium text-[#fbbf24]' : 'text-[var(--text-muted)]'
            }`}
          >
            {plan.has_cash_dip
              ? `Bache el ${formatShortDateEs(plan.min_balance_date)} (${plan.min_balance_event_label}) · ver flujo`
              : `${formatShortDateEs(plan.min_balance_date)} · ${plan.min_balance_event_label}`}
          </p>
        </button>
      </div>

      {/* Inner Switcher: Plan vs Timeline */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3 pb-2">
        <div
          role="tablist"
          aria-label="Vista del simulador"
          className="inline-flex rounded-xl border border-white/10 bg-[#0b0d10] p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'plan'}
            onClick={() => setActiveTab('plan')}
            className={`min-h-[32px] rounded-lg px-3 py-1 text-xs font-medium transition ${
              activeTab === 'plan'
                ? 'bg-[#171b22] text-[#f3f5f8] shadow-sm'
                : 'text-[#8b95a7] hover:text-[#d3dae6]'
            }`}
          >
            Plan y escenarios ({activeEvaluations.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'timeline'}
            onClick={() => setActiveTab('timeline')}
            className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition ${
              activeTab === 'timeline'
                ? 'bg-[#171b22] text-[#f3f5f8] shadow-sm'
                : 'text-[#8b95a7] hover:text-[#d3dae6]'
            }`}
          >
            <span>Flujo cronológico ({plan.timeline.length})</span>
            {plan.has_cash_dip && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-[#fbbf24]"
                aria-label="Alerta de bache de caja"
              />
            )}
          </button>
        </div>

        <span className="text-xs text-[var(--text-muted)]">
          {activeTab === 'plan'
            ? 'Prendé o apagá ítems para simular sin tocar tus saldos reales'
            : `Evolución paso a paso hasta ${formatMonthEs(plan.horizon_end_month)}`}
        </span>
      </div>

      {/* Body */}
      <div className="px-4 pb-4">
        {activeTab === 'plan' ? (
          <div className="space-y-3">
            {activeEvaluations.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/12 bg-[var(--bg-surface-subtle)] p-5 text-center">
                <p className="text-xs font-medium text-[var(--text-primary)]">
                  Todavía no agregaste ingresos esperados ni presupuestos futuros.
                </p>
                <p className="mx-auto mt-1 max-w-md text-xs text-[var(--text-muted)]">
                  Sumá un ingreso próximo (ej. aguinaldo o bono) o un presupuesto (ej. vacaciones, regalos) y asociá tus movimientos reales desde la web o Telegram para descontar lo ya ejecutado sin doble conteo.
                </p>
                <button
                  type="button"
                  onClick={onAddPlanned}
                  className="mt-3 inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[var(--action-bg)] px-3.5 py-1.5 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)]"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Planificar primer ítem
                </button>
              </div>
            ) : (
              <div className="divide-y divide-white/8">
                {activeEvaluations.map((ev) => {
                  const { item } = ev;
                  const isEnabled = item.enabled === 1;
                  const isIncome = item.type === 'income';
                  const planCat = item.category_id ? catMap.get(item.category_id) : null;
                  const isExpanded = expandedPlanId === item.id;
                  const dateLabel = item.target_date
                    ? formatShortDateEs(item.target_date)
                    : formatMonthEs(item.target_month);
                  const fxEq =
                    item.currency !== 'ARS'
                      ? formatFxEquivalent(item.amount, item.currency, fx)
                      : null;
                  const hasLinkedProgress = ev.linked_count > 0;
                  const clampedPct = Math.min(100, Math.max(0, ev.progress_pct ?? 0));
                  const barTone = isIncome
                    ? 'bg-[#34d399]'
                    : ev.is_over_budget
                      ? 'bg-[#f87171]'
                      : (ev.progress_pct ?? 0) >= 85
                        ? 'bg-[#fbbf24]'
                        : 'bg-[#34d399]';
                  const suggestedAmount = !hasLinkedProgress
                    ? item.amount
                    : ev.remaining_ars <= 0
                      ? 0
                      : item.currency === 'ARS'
                        ? ev.remaining_ars
                        : ev.amount_ars > 0
                          ? Math.round((ev.remaining_ars / (ev.amount_ars / item.amount)) * 100) / 100
                          : item.amount;

                  return (
                    <div
                      key={item.id}
                      className={`py-3 first:pt-1 last:pb-1 ${isEnabled ? '' : 'opacity-55'}`}
                    >
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          {/* Instant What-If Toggle Switch */}
                          <button
                            type="button"
                            role="switch"
                            aria-checked={isEnabled}
                            aria-label={
                              isEnabled
                                ? `Desactivar ${item.name} en la simulación`
                                : `Activar ${item.name} en la simulación`
                            }
                            onClick={() => handleSwitchEnabled(item)}
                            className={`mt-0.5 relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                              isEnabled
                                ? isIncome
                                  ? 'border-emerald-400/50 bg-emerald-500/35'
                                  : 'border-[var(--filter-border)] bg-[var(--filter-surface)]'
                                : 'border-white/15 bg-[#0b0d10]'
                            }`}
                          >
                            <span
                              className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                                isEnabled
                                  ? isIncome
                                    ? 'translate-x-4 bg-[#34d399]'
                                    : 'translate-x-4 bg-[var(--filter-accent)]'
                                  : 'translate-x-0.5 bg-[#8b95a7]'
                              }`}
                            />
                          </button>

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
                                  isIncome
                                    ? 'bg-emerald-400/15 text-[#34d399]'
                                    : 'bg-white/8 text-[var(--text-subtle)]'
                                }`}
                                aria-hidden="true"
                              >
                                {isIncome ? (
                                  <ArrowDownLeft className="h-3 w-3" />
                                ) : (
                                  <ArrowUpRight className="h-3 w-3" />
                                )}
                              </span>
                              <p className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                {item.name}
                              </p>
                              <span className="text-xs text-[var(--text-muted)] tabular-nums">
                                · {dateLabel}
                              </span>
                              {planCat && (
                                <span className="rounded-md border border-white/10 bg-[var(--bg-surface-elevated)] px-1.5 py-0.2 text-[11px] text-[var(--text-subtle)]">
                                  {planCat.icon} {planCat.name}
                                </span>
                              )}
                              {!ev.in_horizon && (
                                <span className="rounded-md border border-white/12 bg-white/5 px-1.5 py-0.2 text-[11px] text-[var(--text-muted)]">
                                  Fuera del horizonte
                                </span>
                              )}
                            </div>

                            {item.notes && (
                              <p className="mt-0.5 truncate text-xs text-[var(--text-muted)]">
                                {item.notes}
                              </p>
                            )}

                            {hasLinkedProgress && (
                              <div className="mt-1.5 max-w-md space-y-1">
                                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                                  <div
                                    className={`h-full rounded-full transition-all ${barTone}`}
                                    style={{ width: `${clampedPct}%` }}
                                  />
                                </div>
                                <button
                                  type="button"
                                  aria-expanded={isExpanded}
                                  onClick={() => toggleExpandPlan(item.id)}
                                  className="inline-flex flex-wrap items-center gap-1 text-left text-[11px] text-[var(--text-secondary)] tabular-nums transition hover:text-[var(--text-primary)]"
                                >
                                  <span className="font-medium text-[var(--filter-ink)]">
                                    {ev.linked_count} {ev.linked_count === 1 ? 'mov.' : 'movs.'}
                                  </span>
                                  <span className="text-[var(--text-muted)]">·</span>
                                  {isIncome ? (
                                    ev.remaining_ars > 0 ? (
                                      <span>
                                        Cobrado {formatMoney(ev.linked_ars)} de {formatMoney(ev.amount_ars)} ·{' '}
                                        <span className="font-medium text-[var(--positive)]">
                                          resta {formatMoney(ev.remaining_ars)}
                                        </span>
                                      </span>
                                    ) : (
                                      <span className="font-medium text-[var(--positive)]">
                                        Cobrado {formatMoney(ev.linked_ars)} de {formatMoney(ev.amount_ars)}
                                      </span>
                                    )
                                  ) : ev.is_over_budget ? (
                                    <span className="font-medium text-[#f87171]">
                                      Gastado {formatMoney(ev.linked_ars)} de {formatMoney(ev.amount_ars)} · Excedido en {formatMoney(ev.over_budget_ars)}
                                    </span>
                                  ) : (
                                    <span>
                                      Gastado {formatMoney(ev.linked_ars)} de {formatMoney(ev.amount_ars)} ·{' '}
                                      <span className="font-medium text-[var(--text-primary)]">
                                        resta {formatMoney(ev.remaining_ars)}
                                      </span>
                                    </span>
                                  )}
                                  {isExpanded ? (
                                    <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                                  ) : (
                                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                                  )}
                                </button>
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center justify-between gap-2 pl-11 sm:justify-end sm:pl-0">
                          <div className="text-left sm:text-right tabular-nums">
                            {hasLinkedProgress ? (
                              <>
                                <p
                                  className={`text-xs font-semibold ${
                                    isIncome
                                      ? 'text-[var(--positive)]'
                                      : ev.remaining_ars > 0
                                        ? 'text-[var(--text-primary)]'
                                        : ev.is_over_budget
                                          ? 'text-[#f87171]'
                                          : 'text-[var(--positive)]'
                                  }`}
                                >
                                  {ev.remaining_ars > 0
                                    ? `${isIncome ? '+' : '-'}${formatMoney(ev.remaining_ars)}`
                                    : '$ 0'}
                                </p>
                                <p className="text-[11px] text-[var(--text-muted)]">
                                  de {formatMoney(item.amount, item.currency)}
                                </p>
                              </>
                            ) : (
                              <>
                                <p
                                  className={`text-xs font-semibold ${
                                    isIncome
                                      ? 'text-[var(--positive)]'
                                      : 'text-[var(--text-primary)]'
                                  }`}
                                >
                                  {isIncome ? '+' : '-'}
                                  {formatMoney(item.amount, item.currency)}
                                </p>
                                {fxEq && (
                                  <p className="text-[11px] text-[var(--text-muted)]">{fxEq}</p>
                                )}
                              </>
                            )}
                          </div>

                          <div className="flex items-center gap-0.5">
                            <button
                              type="button"
                              onClick={() => onRealizePlanned(item, suggestedAmount)}
                              aria-label={`Registrar movimiento real para ${item.name}`}
                              title="Registrar movimiento asociado a este plan"
                              className="inline-flex min-h-[40px] items-center gap-1 rounded-lg border border-white/12 bg-[var(--bg-surface-elevated)] px-2.5 text-xs font-medium text-[var(--text-subtle)] hover:border-emerald-400/40 hover:text-[#34d399] sm:min-h-[32px]"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Registrar</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => void onTogglePlannedStatus(item, 'completed')}
                              aria-label={`Cerrar ${item.name}`}
                              title="Cerrar ítem (marcar como completado)"
                              className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-emerald-400/15 hover:text-[#34d399] sm:min-h-[32px] sm:min-w-[32px]"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              onClick={() => onEditPlanned(item)}
                              aria-label={`Editar ${item.name}`}
                              title="Editar"
                              className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[32px] sm:min-w-[32px]"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              onClick={() => onDeletePlanned(item)}
                              aria-label={`Eliminar ${item.name}`}
                              title="Eliminar"
                              className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-rose-400/15 hover:text-[var(--negative)] sm:min-h-[32px] sm:min-w-[32px]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>

                      {isExpanded && hasLinkedProgress && renderExpandedPlanDetail(ev)}
                    </div>
                  );
                })}
              </div>
            )}

            {completedEvaluations.length > 0 && (
              <div className="border-t border-white/8 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCompleted((v) => !v)}
                  aria-expanded={showCompleted}
                  className="inline-flex min-h-[32px] items-center gap-1.5 text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-subtle)]"
                >
                  {showCompleted ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                  Completados ({completedEvaluations.length})
                </button>

                {showCompleted && (
                  <div className="mt-1.5 divide-y divide-white/8">
                    {completedEvaluations.map((ev) => {
                      const { item } = ev;
                      const planCat = item.category_id ? catMap.get(item.category_id) : null;
                      const isExpanded = expandedPlanId === item.id;
                      return (
                        <div key={item.id} className="py-2 text-xs text-[var(--text-muted)]">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <p className="truncate font-medium text-[var(--text-secondary)] line-through">
                                  {item.name}
                                </p>
                                {planCat && (
                                  <span className="rounded-md border border-white/8 bg-[var(--bg-surface-subtle)] px-1.5 py-0.2 text-[11px] text-[var(--text-muted)]">
                                    {planCat.icon} {planCat.name}
                                  </span>
                                )}
                              </div>
                              {ev.linked_count > 0 ? (
                                <button
                                  type="button"
                                  aria-expanded={isExpanded}
                                  onClick={() => toggleExpandPlan(item.id)}
                                  className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] tabular-nums transition hover:text-[var(--text-primary)]"
                                >
                                  <span>
                                    {item.target_date
                                      ? formatShortDateEs(item.target_date)
                                      : formatMonthEs(item.target_month)}{' '}
                                    ·{' '}
                                    <span className="font-medium text-[var(--filter-ink)]">
                                      {ev.linked_count} {ev.linked_count === 1 ? 'mov.' : 'movs.'}
                                    </span>{' '}
                                    · Real {formatMoney(ev.linked_ars)} de {formatMoney(ev.amount_ars)}
                                  </span>
                                  {isExpanded ? (
                                    <ChevronUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                  ) : (
                                    <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                  )}
                                </button>
                              ) : (
                                <p className="text-[11px] tabular-nums">
                                  {item.target_date
                                    ? formatShortDateEs(item.target_date)
                                    : formatMonthEs(item.target_month)}{' '}
                                  · cerrado
                                </p>
                              )}
                            </div>
                            <div className="flex shrink-0 items-center gap-0.5">
                              <span className="mr-1 tabular-nums">
                                {formatMoney(ev.linked_count > 0 ? ev.linked_ars : item.amount, ev.linked_count > 0 ? 'ARS' : item.currency)}
                              </span>
                              <button
                                type="button"
                                onClick={() => onEditPlanned(item)}
                                aria-label={`Editar ${item.name}`}
                                title="Editar"
                                className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[30px] sm:min-w-[30px]"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void onTogglePlannedStatus(item, 'planned')}
                                aria-label={`Reabrir ${item.name}`}
                                title="Volver al plan"
                                className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[30px] sm:min-w-[30px]"
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onDeletePlanned(item)}
                                aria-label={`Eliminar ${item.name}`}
                                title="Eliminar"
                                className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-rose-400/15 hover:text-[var(--negative)] sm:min-h-[30px] sm:min-w-[30px]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                          {isExpanded && ev.linked_count > 0 && renderExpandedPlanDetail(ev)}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          /* Chronological Cashflow Waterfall */
          <div className="space-y-2">
            <div className="divide-y divide-white/8 rounded-xl border border-white/8 bg-[var(--bg-surface-subtle)]">
              {/* Opening Balance Row */}
              <div className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="w-16 shrink-0 font-medium text-[var(--text-secondary)] tabular-nums sm:w-20">
                    Hoy
                  </span>
                  <div className="min-w-0">
                    <p className="font-semibold text-[var(--text-primary)]">Liquidez base</p>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      {effectiveSelectedIds.length}{' '}
                      {effectiveSelectedIds.length === 1 ? 'cuenta seleccionada' : 'cuentas seleccionadas'}
                    </p>
                  </div>
                </div>
                <span className="shrink-0 font-bold text-[var(--text-primary)] tabular-nums">
                  {formatMoney(plan.base_liquidity_ars)}
                </span>
              </div>

              {plan.timeline.length === 0 ? (
                <p className="px-3 py-4 text-center text-xs text-[var(--text-muted)]">
                  No hay vencimientos de tarjetas, fijos ni ítems planeados en este horizonte.
                </p>
              ) : (
                plan.timeline.map((ev) => {
                  const isPositive = ev.amount_ars > 0;
                  const isMinDip =
                    plan.has_cash_dip &&
                    ev.running_balance_ars === plan.min_balance_ars &&
                    ev.date === plan.min_balance_date;
                  const dateLabel = ev.is_undated
                    ? formatMonthEs(ev.month)
                    : formatShortDateEs(ev.date);

                  return (
                    <div
                      key={ev.id}
                      className={`flex items-center justify-between gap-3 px-3 py-2.5 text-xs ${
                        isMinDip ? 'bg-amber-400/[0.07]' : ''
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="w-16 shrink-0 tabular-nums sm:w-20">
                          <span
                            className={
                              ev.is_overdue
                                ? 'font-semibold text-[#f87171]'
                                : 'text-[var(--text-muted)]'
                            }
                          >
                            {dateLabel}
                          </span>
                        </div>
                        <span className="shrink-0">{renderEventIcon(ev.kind)}</span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="truncate font-medium text-[var(--text-primary)]">
                              {ev.label}
                            </p>
                            {ev.is_overdue && (
                              <span className="rounded bg-rose-400/15 px-1.5 py-0.2 text-[10px] font-semibold text-[#f87171]">
                                Vencido
                              </span>
                            )}
                            {isMinDip && (
                              <span className="rounded bg-amber-400/15 px-1.5 py-0.2 text-[10px] font-semibold text-[#fbbf24]">
                                Punto mínimo
                              </span>
                            )}
                          </div>
                          <p className="truncate text-[11px] text-[var(--text-muted)]">
                            {ev.subtitle}
                          </p>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-4 text-right tabular-nums">
                        <div>
                          <p
                            className={`font-medium ${
                              isPositive ? 'text-[var(--positive)]' : 'text-[var(--text-subtle)]'
                            }`}
                          >
                            {isPositive ? '+' : ''}
                            {formatMoney(ev.amount_ars)}
                          </p>
                          {ev.currency !== 'ARS' && (
                            <p className="text-[10px] text-[var(--text-muted)]">
                              {formatMoney(ev.amount_original, ev.currency)}
                            </p>
                          )}
                        </div>
                        <div className="w-24 sm:w-28">
                          <p
                            className={`font-semibold ${
                              ev.running_balance_ars < 0
                                ? 'text-[var(--negative)]'
                                : 'text-[var(--text-primary)]'
                            }`}
                          >
                            {formatMoney(ev.running_balance_ars)}
                          </p>
                          <p className="text-[10px] text-[var(--text-muted)]">Saldo</p>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {(plan.beyond_horizon_card_count > 0 || plan.beyond_horizon_planned_count > 0) && (
              <p className="text-xs text-[var(--text-muted)] tabular-nums">
                Después de {formatMonthEs(plan.horizon_end_month)}:
                {plan.beyond_horizon_card_count > 0
                  ? ` ${formatMoney(plan.beyond_horizon_card_ars)} en ${plan.beyond_horizon_card_count} ${
                      plan.beyond_horizon_card_count === 1 ? 'resumen futuro' : 'resúmenes futuros'
                    } de tarjeta`
                  : ''}
                {plan.beyond_horizon_card_count > 0 && plan.beyond_horizon_planned_count > 0
                  ? ' ·'
                  : ''}
                {plan.beyond_horizon_planned_count > 0
                  ? ` ${plan.beyond_horizon_planned_count} ${
                      plan.beyond_horizon_planned_count === 1 ? 'ítem planeado posterior' : 'ítems planeados posteriores'
                    }`
                  : ''}
                .
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
