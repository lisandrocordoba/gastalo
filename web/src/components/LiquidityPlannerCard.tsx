import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  CalendarPlus,
  Check,
  ChevronDown,
  ChevronUp,
  Coins,
  Compass,
  CreditCard,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Target,
  Trash2,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import { fetchPlannedItemTransactions, formatMoney } from '../api';
import {
  SUPPORTED_CURRENCIES,
  type AccountWithBalance,
  type Category,
  type FxSnapshot,
  type LiquidityTimelineEvent,
  type PlannedCommitment,
  type PlannedCommitmentInput,
  type PlannedItem,
  type PlannedItemEvaluation,
  type PlannerCardStatementEntry,
  type PlannerContext,
  type PlannerSettings,
  type RecurringItem,
  type SupportedCurrency,
  type Transaction,
} from '../types';
import { formatFxEquivalent } from '../utils/dashboardViewModel';
import { formatMonthEs, formatShortDateEs } from '../utils/format';
import { computeLiquidityPlan } from '../utils/liquidityPlanner';

export type PlannerTab = 'plan' | 'timeline' | 'recurring';

export interface PlannerSimulationState {
  horizonMonths: 1 | 3 | 6;
  selectedAccountIds: string[] | null;
  includeRecurringIncomes: boolean;
  excludedRecurringIds: string[];
  includedPastIncomeIds: string[];
  activeTab: PlannerTab;
}

export const DEFAULT_PLANNER_SIM_STATE: PlannerSimulationState = {
  horizonMonths: 3,
  selectedAccountIds: null,
  includeRecurringIncomes: true,
  excludedRecurringIds: [],
  includedPastIncomeIds: [],
  activeTab: 'plan',
};

interface Props {
  today: string;
  accounts: AccountWithBalance[];
  categories: Category[];
  recurringItems: RecurringItem[];
  plannedItems: PlannedItem[];
  plannerContext?: PlannerContext;
  plannerSettings?: PlannerSettings;
  fx?: FxSnapshot | null;
  refreshVersion?: number;
  simState?: PlannerSimulationState;
  onChangeSimState?: (updater: (prev: PlannerSimulationState) => PlannerSimulationState) => void;
  onAddPlanned: () => void;
  onEditPlanned: (item: PlannedItem) => void;
  onEditTransaction?: (tx: Transaction) => void;
  onTogglePlannedEnabled: (item: PlannedItem, nextEnabled: 0 | 1) => Promise<void>;
  onTogglePlannedStatus: (item: PlannedItem, nextStatus: 'planned' | 'completed') => Promise<void>;
  onRealizePlanned: (
    item: PlannedItem,
    suggestedAmount?: number,
    commitment?: PlannedCommitment
  ) => void;
  onDeletePlanned: (item: PlannedItem) => void;
  onCreateCommitment?: (planId: string, input: PlannedCommitmentInput) => Promise<void>;
  onRequestDeleteCommitment?: (plan: PlannedItem, commitment: PlannedCommitment) => void;
  onDeleteCommitment?: (planId: string, commitmentId: string) => Promise<void>;
  onSavePlannerSettings?: (patch: Partial<PlannerSettings>) => Promise<void>;
  onAddRecurring: () => void;
  onEditRecurring: (item: RecurringItem) => void;
  onToggleRecurringActive: (item: RecurringItem) => Promise<void>;
  onDeleteRecurring: (item: RecurringItem) => void;
  onInspectThirdParty?: () => void;
  onJumpToCardStatement?: (statementMonth: string) => void;
  onOpenFxSettings?: () => void;
}

const HORIZON_OPTIONS: Array<{ value: 1 | 3 | 6; label: string }> = [
  { value: 1, label: 'Este mes' },
  { value: 3, label: '3 meses' },
  { value: 6, label: '6 meses' },
];

const PLANNER_TABS: Array<{ id: PlannerTab; label: string; mobileLabel: string }> = [
  { id: 'plan', label: 'Planes', mobileLabel: 'Planes' },
  { id: 'timeline', label: 'Flujo por mes', mobileLabel: 'Flujo' },
  { id: 'recurring', label: 'Fijos y suscripciones', mobileLabel: 'Fijos' },
];

function resolveDayInMonth(month: string, day: number): string {
  const [yStr, mStr] = month.split('-');
  const lastDay = new Date(Date.UTC(Number(yStr), Number(mStr), 0)).getUTCDate();
  const clamped = Math.max(1, Math.min(Math.trunc(day), lastDay));
  return `${month}-${String(clamped).padStart(2, '0')}`;
}

function sameIdSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((id) => setB.has(id));
}

export function LiquidityPlannerCard({
  today,
  accounts,
  categories,
  recurringItems,
  plannedItems,
  plannerContext,
  plannerSettings,
  fx,
  refreshVersion = 0,
  simState: controlledSimState,
  onChangeSimState,
  onAddPlanned,
  onEditPlanned,
  onEditTransaction,
  onTogglePlannedEnabled,
  onTogglePlannedStatus,
  onRealizePlanned,
  onDeletePlanned,
  onCreateCommitment,
  onRequestDeleteCommitment,
  onDeleteCommitment,
  onSavePlannerSettings,
  onAddRecurring,
  onEditRecurring,
  onToggleRecurringActive,
  onDeleteRecurring,
  onInspectThirdParty,
  onJumpToCardStatement,
  onOpenFxSettings,
}: Props) {
  const baseId = useId();
  const assumptionsPanelId = `${baseId}-assumptions`;
  const livingInputId = `${baseId}-living-input`;
  const livingErrorId = `${baseId}-living-error`;
  const cLabelId = `${baseId}-c-label`;
  const cAmountId = `${baseId}-c-amount`;
  const cCurrencyId = `${baseId}-c-currency`;
  const cDateId = `${baseId}-c-date`;

  const [internalSimState, setInternalSimState] =
    useState<PlannerSimulationState>(DEFAULT_PLANNER_SIM_STATE);
  const sim = controlledSimState ?? internalSimState;
  const updateSim = (updater: (prev: PlannerSimulationState) => PlannerSimulationState) => {
    if (onChangeSimState) {
      onChangeSimState(updater);
    } else {
      setInternalSimState(updater);
    }
  };

  const {
    horizonMonths,
    selectedAccountIds,
    includeRecurringIncomes,
    excludedRecurringIds,
    includedPastIncomeIds,
    activeTab,
  } = sim;

  const setHorizonMonths = (value: 1 | 3 | 6) =>
    updateSim((prev) => ({ ...prev, horizonMonths: value }));
  const setSelectedAccountIds = (value: string[] | null) =>
    updateSim((prev) => ({ ...prev, selectedAccountIds: value }));
  const setIncludeRecurringIncomes = (value: boolean) =>
    updateSim((prev) => ({ ...prev, includeRecurringIncomes: value }));
  const setActiveTab = (value: PlannerTab) =>
    updateSim((prev) => ({ ...prev, activeTab: value }));

  const liquidAccounts = useMemo(
    () => accounts.filter((a) => a.type !== 'credit_card'),
    [accounts]
  );
  const defaultArsAccountIds = useMemo(
    () => liquidAccounts.filter((a) => a.currency === 'ARS').map((a) => a.id),
    [liquidAccounts]
  );
  const savingsAccounts = useMemo(
    () => liquidAccounts.filter((a) => a.type === 'savings'),
    [liquidAccounts]
  );

  const [showAssumptions, setShowAssumptions] = useState(false);

  // Daily variable living estimate state (persisted in server plannerSettings)
  const suggestedLivingArs = plannerContext?.suggested_living_estimate_ars ?? 0;
  const suggestedLivingMonths = plannerContext?.suggested_living_months_count ?? 0;
  const currentMonthVarSpentArs = plannerContext?.current_month_variable_spent_ars ?? 0;
  const [livingEnabled, setLivingEnabled] = useState(
    Boolean(plannerSettings?.living_estimate_enabled)
  );
  const [livingCustomArs, setLivingCustomArs] = useState<number | null>(
    plannerSettings?.living_estimate_ars ?? null
  );
  const [livingInput, setLivingInput] = useState<string>(
    plannerSettings?.living_estimate_ars
      ? String(plannerSettings.living_estimate_ars)
      : suggestedLivingArs > 0
        ? String(suggestedLivingArs)
        : ''
  );
  const [livingError, setLivingError] = useState('');
  const [savingLiving, setSavingLiving] = useState(false);

  useEffect(() => {
    if (!plannerSettings) return;
    setLivingEnabled(Boolean(plannerSettings.living_estimate_enabled));
    setLivingCustomArs(plannerSettings.living_estimate_ars ?? null);
    setLivingInput(
      plannerSettings.living_estimate_ars
        ? String(plannerSettings.living_estimate_ars)
        : suggestedLivingArs > 0
          ? String(suggestedLivingArs)
          : ''
    );
  }, [plannerSettings, suggestedLivingArs]);

  const effectiveLivingArs =
    livingCustomArs !== null && livingCustomArs > 0 ? livingCustomArs : suggestedLivingArs;

  const [showCompleted, setShowCompleted] = useState(false);
  const [optimisticEnabled, setOptimisticEnabled] = useState<Record<string, 0 | 1>>({});
  const [expandedPlanId, setExpandedPlanId] = useState<string | null>(null);
  const [expandedTimelineEventId, setExpandedTimelineEventId] = useState<string | null>(null);
  const [expandedTxs, setExpandedTxs] = useState<Record<string, Transaction[]>>({});
  const [loadingPlanId, setLoadingPlanId] = useState<string | null>(null);
  const [expandedError, setExpandedError] = useState('');
  const [openPlanMenuId, setOpenPlanMenuId] = useState<string | null>(null);

  // Inline "+ Agendar pago" form state per plan
  const [addingCommitmentForPlanId, setAddingCommitmentForPlanId] = useState<string | null>(null);
  const [cLabel, setCLabel] = useState('');
  const [cAmount, setCAmount] = useState('');
  const [cCurrency, setCCurrency] = useState<SupportedCurrency>('ARS');
  const [cDueDate, setCDueDate] = useState(today);
  const [cError, setCError] = useState('');
  const [cSaving, setCSaving] = useState(false);

  const horizonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const planMenuContainerRef = useRef<HTMLDivElement | null>(null);

  // Close overflow menu on Escape or outside click
  useEffect(() => {
    if (!openPlanMenuId) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        planMenuContainerRef.current &&
        !planMenuContainerRef.current.contains(e.target as Node)
      ) {
        setOpenPlanMenuId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpenPlanMenuId(null);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [openPlanMenuId]);

  const catMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const accMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const cardAccountIds = useMemo(
    () => new Set(accounts.filter((a) => a.type === 'credit_card').map((a) => a.id)),
    [accounts]
  );
  const cardStatementByEventId = useMemo(() => {
    const map = new Map<string, PlannerCardStatementEntry>();
    for (const stmt of plannerContext?.upcoming_card_statements ?? []) {
      map.set(`card:${stmt.account_id}:${stmt.statement_month}`, stmt);
    }
    return map;
  }, [plannerContext]);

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
      return defaultArsAccountIds;
    }
    const valid = new Set(liquidAccounts.map((a) => a.id));
    return selectedAccountIds.filter((id) => valid.has(id));
  }, [liquidAccounts, defaultArsAccountIds, selectedAccountIds]);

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
        excludedRecurringIds,
        includedPastIncomeRecurringIds: includedPastIncomeIds,
        livingEstimateEnabled: livingEnabled,
        livingEstimateArs: effectiveLivingArs,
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
      excludedRecurringIds,
      includedPastIncomeIds,
      livingEnabled,
      effectiveLivingArs,
      fx,
    ]
  );

  const hasRecurringIncomes = useMemo(
    () =>
      recurringItems.some(
        (r) => r.active === 1 && r.type === 'income' && !cardAccountIds.has(r.account_id)
      ),
    [recurringItems, cardAccountIds]
  );

  const isCustomAccounts =
    selectedAccountIds !== null && !sameIdSet(effectiveSelectedIds, defaultArsAccountIds);
  const isOnlySavingsSelected =
    savingsAccounts.length > 0 &&
    sameIdSet(
      effectiveSelectedIds,
      savingsAccounts.map((a) => a.id)
    );
  const isSimModified =
    horizonMonths !== DEFAULT_PLANNER_SIM_STATE.horizonMonths ||
    isCustomAccounts ||
    (hasRecurringIncomes && !includeRecurringIncomes) ||
    excludedRecurringIds.length > 0 ||
    includedPastIncomeIds.length > 0;

  const resetSimState = () => {
    updateSim((prev) => ({
      ...DEFAULT_PLANNER_SIM_STATE,
      activeTab: prev.activeTab,
    }));
  };

  // Current-month liquid recurring transparency breakdown
  const currentMonthRecurringStatus = useMemo(() => {
    const currentMonth = today.slice(0, 7);
    const matchedMap = new Map(
      (plannerContext?.matched_current_month_recurring ?? []).map((m) => [m.recurring_id, m])
    );
    const postedSet = new Set(plannerContext?.posted_current_month_recurring_ids ?? []);
    const excludedSet = new Set(excludedRecurringIds);
    const includedPastSet = new Set(includedPastIncomeIds);

    const eligible = recurringItems.filter((r) => {
      if (r.active !== 1 || cardAccountIds.has(r.account_id)) return false;
      if (r.start_month && currentMonth < r.start_month) return false;
      return true;
    });

    return eligible.map((rec) => {
      const matchInfo = matchedMap.get(rec.id) ?? null;
      const isMatched = Boolean(matchInfo || postedSet.has(rec.id));
      const resolvedDate =
        rec.day_of_month !== null && rec.day_of_month !== undefined
          ? resolveDayInMonth(currentMonth, rec.day_of_month)
          : null;
      const isPastDayIncome =
        !isMatched && rec.type === 'income' && resolvedDate !== null && resolvedDate < today;
      const isIncluded =
        !isMatched &&
        !(rec.type === 'income' && !includeRecurringIncomes) &&
        !excludedSet.has(rec.id) &&
        (!isPastDayIncome || includedPastSet.has(rec.id));
      return {
        rec,
        matchInfo,
        isMatched,
        isPastDayIncome,
        isIncluded,
        resolvedDate,
      };
    });
  }, [
    today,
    recurringItems,
    cardAccountIds,
    plannerContext,
    excludedRecurringIds,
    includedPastIncomeIds,
    includeRecurringIncomes,
  ]);

  const currentMonthMatchedCount = currentMonthRecurringStatus.filter((s) => s.isMatched).length;
  const currentMonthPendingCount = currentMonthRecurringStatus.filter((s) => s.isIncluded).length;

  const activeEvaluations = useMemo(
    () => plan.planned_evaluations.filter((e) => e.item.status === 'planned'),
    [plan.planned_evaluations]
  );
  const completedEvaluations = useMemo(
    () => plan.planned_evaluations.filter((e) => e.item.status === 'completed'),
    [plan.planned_evaluations]
  );

  const expandedEval = useMemo(
    () =>
      expandedPlanId
        ? plan.planned_evaluations.find((e) => e.item.id === expandedPlanId) ?? null
        : null,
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
        setExpandedError(
          err instanceof Error ? err.message : 'No se pudo cargar el desglose del plan'
        );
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

  const openCommitmentForm = (item: PlannedItem) => {
    setOpenPlanMenuId(null);
    setAddingCommitmentForPlanId((prev) => (prev === item.id ? null : item.id));
    setCLabel('');
    setCAmount('');
    setCCurrency(item.currency);
    setCDueDate(today);
    setCError('');
  };

  const handleSaveCommitment = async (e: React.FormEvent, planId: string) => {
    e.preventDefault();
    if (!onCreateCommitment || cSaving) return;
    const label = cLabel.trim();
    const num = Number(cAmount);
    if (!label) {
      setCError('Indicá un detalle (ej. Hotel TC prestada).');
      return;
    }
    if (!Number.isFinite(num) || num <= 0) {
      setCError('Ingresá un monto mayor a 0.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cDueDate)) {
      setCError('Elegí una fecha válida.');
      return;
    }
    setCSaving(true);
    setCError('');
    try {
      await onCreateCommitment(planId, {
        label,
        amount: num,
        currency: cCurrency,
        due_date: cDueDate,
      });
      setAddingCommitmentForPlanId(null);
      setCLabel('');
      setCAmount('');
    } catch (err) {
      setCError(err instanceof Error ? err.message : 'No se pudo agendar el pago.');
    } finally {
      setCSaving(false);
    }
  };

  const handleToggleLiving = async () => {
    if (savingLiving) return;
    setLivingError('');
    const nextEnabled = !livingEnabled;
    if (nextEnabled && effectiveLivingArs <= 0) {
      setLivingError('Ingresá un monto mensual mayor a 0 y tocá Guardar.');
      return;
    }
    const prevEnabled = livingEnabled;
    setLivingEnabled(nextEnabled);
    if (onSavePlannerSettings) {
      setSavingLiving(true);
      try {
        await onSavePlannerSettings({
          living_estimate_enabled: nextEnabled,
          living_estimate_ars: livingCustomArs,
        });
      } catch (err) {
        setLivingEnabled(prevEnabled);
        setLivingError(
          err instanceof Error ? err.message : 'No se pudo guardar el estimado de gastos diarios.'
        );
      } finally {
        setSavingLiving(false);
      }
    }
  };

  const handleSaveLivingInput = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingLiving) return;
    setLivingError('');
    const trimmed = livingInput.trim();
    const parsed = trimmed === '' ? null : Number(trimmed);
    if (parsed !== null && (!Number.isFinite(parsed) || parsed <= 0)) {
      setLivingError('Ingresá un monto mayor a 0, o dejalo vacío para usar el promedio sugerido.');
      return;
    }
    const nextAmount = parsed !== null ? Math.round(parsed * 100) / 100 : null;
    const effective = nextAmount ?? suggestedLivingArs;
    if (effective <= 0) {
      setLivingError('No hay promedio histórico todavía. Ingresá un monto mayor a 0.');
      return;
    }
    const prevAmount = livingCustomArs;
    const prevEnabled = livingEnabled;
    setSavingLiving(true);
    setLivingCustomArs(nextAmount);
    setLivingEnabled(true);
    try {
      if (onSavePlannerSettings) {
        await onSavePlannerSettings({
          living_estimate_enabled: true,
          living_estimate_ars: nextAmount,
        });
      }
    } catch (err) {
      setLivingCustomArs(prevAmount);
      setLivingEnabled(prevEnabled);
      setLivingError(
        err instanceof Error ? err.message : 'No se pudo guardar el estimado. Intentá nuevamente.'
      );
    } finally {
      setSavingLiving(false);
    }
  };

  const toggleCurrentMonthRecurring = (
    recId: string,
    isPastDayIncome: boolean,
    currentlyIncluded: boolean
  ) => {
    if (isPastDayIncome) {
      updateSim((prev) => ({
        ...prev,
        includedPastIncomeIds: currentlyIncluded
          ? prev.includedPastIncomeIds.filter((id) => id !== recId)
          : [...prev.includedPastIncomeIds, recId],
        excludedRecurringIds: prev.excludedRecurringIds.filter((id) => id !== recId),
      }));
    } else {
      updateSim((prev) => ({
        ...prev,
        excludedRecurringIds: currentlyIncluded
          ? [...prev.excludedRecurringIds, recId]
          : prev.excludedRecurringIds.filter((id) => id !== recId),
      }));
    }
  };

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

  const handleHorizonKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx = idx;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIdx = (idx + 1) % HORIZON_OPTIONS.length;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIdx = (idx - 1 + HORIZON_OPTIONS.length) % HORIZON_OPTIONS.length;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = HORIZON_OPTIONS.length - 1;
    } else {
      return;
    }
    e.preventDefault();
    setHorizonMonths(HORIZON_OPTIONS[nextIdx].value);
    horizonRefs.current[nextIdx]?.focus();
  };

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx = idx;
    if (e.key === 'ArrowRight') {
      nextIdx = (idx + 1) % PLANNER_TABS.length;
    } else if (e.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + PLANNER_TABS.length) % PLANNER_TABS.length;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = PLANNER_TABS.length - 1;
    } else {
      return;
    }
    e.preventDefault();
    setActiveTab(PLANNER_TABS[nextIdx].id);
    tabRefs.current[nextIdx]?.focus();
  };

  const hasAnyForeignInPlan = useMemo(() => {
    if (plan.missing_fx_currencies.length > 0) return true;
    if (
      effectiveSelectedIds.some(
        (id) => liquidAccounts.find((a) => a.id === id)?.currency !== 'ARS'
      )
    ) {
      return true;
    }
    if (activeEvaluations.some((e) => e.item.currency !== 'ARS')) return true;
    return plan.timeline.some((ev) => ev.currency !== 'ARS');
  }, [plan, effectiveSelectedIds, liquidAccounts, activeEvaluations]);

  const thirdPartyPendingArs = plannerContext?.third_party_pending_ars ?? 0;

  const outflowsBreakdownParts = useMemo(() => {
    const parts: string[] = [];
    if (plan.card_statements_total_ars > 0.01) {
      parts.push(`TC ${formatMoney(plan.card_statements_total_ars)}`);
    }
    if (plan.recurring_expenses_total_ars > 0.01) {
      parts.push(`Fijos ${formatMoney(plan.recurring_expenses_total_ars)}`);
    }
    if (plan.planned_expenses_remaining_ars > 0.01) {
      parts.push(`Planes ${formatMoney(plan.planned_expenses_remaining_ars)}`);
    }
    if (plan.living_estimate_total_ars > 0.01) {
      parts.push(`Diarios ${formatMoney(plan.living_estimate_total_ars)}`);
    }
    return parts;
  }, [
    plan.card_statements_total_ars,
    plan.recurring_expenses_total_ars,
    plan.planned_expenses_remaining_ars,
    plan.living_estimate_total_ars,
  ]);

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
      case 'planned_commitment':
        return <CalendarClock className="h-3.5 w-3.5 text-[var(--filter-ink)]" aria-hidden="true" />;
      case 'living_estimate':
        return <Wallet className="h-3.5 w-3.5 text-[#a1a9b8]" aria-hidden="true" />;
      default:
        return <Target className="h-3.5 w-3.5 text-[var(--filter-ink)]" aria-hidden="true" />;
    }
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
      <div className="mt-2.5 border-t border-white/8 bg-[#0e1116] px-3 py-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
          <span className="font-medium text-[var(--text-secondary)]">
            Desglose interno ({ev.linked_count}{' '}
            {ev.linked_count === 1 ? 'movimiento' : 'movimientos'})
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
          <p role="alert" className="py-2 text-xs text-[#f87171]">
            {expandedError}
          </p>
        ) : txs.length === 0 ? (
          <p className="py-2 text-xs text-[var(--text-muted)]">
            No se encontraron movimientos asociados.
          </p>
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
                    <div
                      key={b.category_id}
                      className="inline-flex items-center gap-1.5 text-xs tabular-nums"
                    >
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
                        {tx.installments_total && tx.installments_total >= 2
                          ? ` · ${tx.installments_total} cuotas TC`
                          : ''}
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
                          className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-white/8 hover:text-[var(--text-primary)]"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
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

  return (
    <div className="rounded-2xl border border-white/12 bg-[var(--bg-surface)]">
      {/* Row 1: Single Clean Header + Horizon + Contextual Primary CTA */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-t-2xl px-4 py-3.5">
        <div className="flex items-center gap-2">
          <Compass className="h-4 w-4 text-[var(--filter-ink)]" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Simulador de liquidez
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="radiogroup"
            aria-label="Horizonte de simulación"
            className="inline-flex rounded-xl border border-white/10 bg-[#0b0d10] p-0.5"
          >
            {HORIZON_OPTIONS.map((opt, idx) => {
              const active = horizonMonths === opt.value;
              return (
                <button
                  key={opt.value}
                  ref={(el) => {
                    horizonRefs.current[idx] = el;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  tabIndex={active ? 0 : -1}
                  onClick={() => setHorizonMonths(opt.value)}
                  onKeyDown={(e) => handleHorizonKeyDown(e, idx)}
                  className={`min-h-[38px] rounded-lg px-2.5 py-1 text-xs font-medium transition sm:min-h-[32px] ${
                    active
                      ? 'bg-[#171b22] text-[#f3f5f8]'
                      : 'text-[#8b95a7] hover:text-[#d3dae6]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {activeTab === 'recurring' ? (
            <button
              type="button"
              disabled={accounts.length === 0}
              onClick={onAddRecurring}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--action-bg)] px-3.5 py-1.5 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)] disabled:cursor-not-allowed disabled:opacity-40 sm:min-h-[36px]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Agregar fijo
            </button>
          ) : (
            <button
              type="button"
              onClick={onAddPlanned}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--action-bg)] px-3.5 py-1.5 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)] sm:min-h-[36px]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Planificar
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Compact Assumptions Summary Strip + Single "Ajustar supuestos" Trigger */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-white/8 bg-[#0e1116]/60 px-4 py-2.5 text-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[var(--text-secondary)] tabular-nums">
          {effectiveSelectedIds.length === 0 ? (
            <span className="font-medium text-[#fbbf24]">Sin cuentas base ($ 0)</span>
          ) : (
            <span>
              Base:{' '}
              <strong className="font-semibold text-[var(--text-primary)]">
                {formatMoney(plan.base_liquidity_ars)}
              </strong>{' '}
              <span className="text-[var(--text-muted)]">
                ({isOnlySavingsSelected
                  ? 'solo reservas'
                  : `${effectiveSelectedIds.length} ${
                      effectiveSelectedIds.length === 1 ? 'cuenta' : 'cuentas'
                    }`}
                )
              </span>
            </span>
          )}

          {hasRecurringIncomes && (
            <>
              <span className="text-white/20" aria-hidden="true">
                ·
              </span>
              <span
                className={
                  includeRecurringIncomes ? 'text-[#34d399]' : 'text-[var(--text-muted)]'
                }
              >
                {includeRecurringIncomes ? 'con ingresos fijos' : 'sin ingresos fijos'}
              </span>
            </>
          )}

          {livingEnabled && effectiveLivingArs > 0 && (
            <>
              <span className="text-white/20" aria-hidden="true">
                ·
              </span>
              <span className="text-[var(--filter-ink)]">
                diarios {formatMoney(effectiveLivingArs)}/mes
              </span>
            </>
          )}

          {hasAnyForeignInPlan &&
            (plan.missing_fx_currencies.length > 0 ? (
              <>
                <span className="text-white/20" aria-hidden="true">
                  ·
                </span>
                {onOpenFxSettings ? (
                  <button
                    type="button"
                    onClick={onOpenFxSettings}
                    className="inline-flex items-center gap-1 font-medium text-[#fbbf24] underline-offset-4 hover:underline"
                  >
                    <Coins className="h-3 w-3 shrink-0" aria-hidden="true" />
                    Falta cotización {plan.missing_fx_currencies.join('/')}
                  </button>
                ) : (
                  <span className="font-medium text-[#fbbf24]">
                    Falta cotización {plan.missing_fx_currencies.join('/')}
                  </span>
                )}
              </>
            ) : fx?.usd_to_ars ? (
              <>
                <span className="text-white/20" aria-hidden="true">
                  ·
                </span>
                <span className="text-[var(--text-muted)]">
                  USD {fx.source_label} {formatMoney(fx.usd_to_ars)}
                </span>
              </>
            ) : null)}

          {thirdPartyPendingArs > 0 && (
            <>
              <span className="text-white/20" aria-hidden="true">
                ·
              </span>
              {onInspectThirdParty ? (
                <button
                  type="button"
                  onClick={onInspectThirdParty}
                  className="inline-flex min-h-[36px] items-center gap-1 py-1 font-medium text-[var(--third-party)] underline-offset-4 hover:underline sm:min-h-[28px]"
                >
                  <Users className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>Terceros te deben {formatMoney(thirdPartyPendingArs)}</span>
                  <ArrowRight className="h-3 w-3 shrink-0" aria-hidden="true" />
                </button>
              ) : (
                <span className="inline-flex items-center gap-1 text-[var(--text-muted)]">
                  <Users className="h-3 w-3 shrink-0 text-[var(--third-party)]" aria-hidden="true" />
                  Terceros te deben {formatMoney(thirdPartyPendingArs)} (fuera de base)
                </span>
              )}
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isSimModified && (
            <button
              type="button"
              onClick={resetSimState}
              className="inline-flex min-h-[38px] items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[32px]"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Restablecer
            </button>
          )}

          <button
            type="button"
            aria-expanded={showAssumptions}
            aria-controls={assumptionsPanelId}
            onClick={() => setShowAssumptions((v) => !v)}
            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition sm:min-h-[32px] ${
              showAssumptions
                ? 'border-[var(--filter-border)] bg-[var(--filter-surface)] text-[var(--filter-ink)]'
                : 'border-white/12 bg-[var(--bg-surface-elevated)] text-[var(--text-secondary)] hover:border-white/25 hover:text-[var(--text-primary)]'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Ajustar supuestos</span>
            {(isSimModified || livingEnabled) && !showAssumptions && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-[var(--filter-accent)]"
                aria-hidden="true"
              />
            )}
          </button>
        </div>
      </div>

      {/* Collapsible Unified Assumptions Drawer */}
      {showAssumptions && (
        <div
          id={assumptionsPanelId}
          className="divide-y divide-white/8 border-t border-white/8 bg-[#0e1116] px-4 py-3 text-xs"
        >
          {/* Section 1: Base Liquidity & Quick Scenario Presets */}
          <div className="space-y-2.5 pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[var(--text-primary)]">
                Escenario y liquidez base
              </span>
              <span className="text-[11px] text-[var(--text-muted)]">
                Simulación temporal · no modifica tus saldos reales
              </span>
            </div>

            {/* 1-click Presets */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                aria-pressed={!isCustomAccounts && includeRecurringIncomes}
                onClick={() => {
                  setIncludeRecurringIncomes(true);
                  setSelectedAccountIds(null);
                }}
                className={`min-h-[36px] rounded-lg border px-2.5 py-1 text-xs font-medium transition sm:min-h-[32px] ${
                  !isCustomAccounts && includeRecurringIncomes
                    ? 'border-emerald-400/40 bg-emerald-400/12 text-[#34d399]'
                    : 'border-white/10 bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] hover:border-white/25 hover:text-[var(--text-primary)]'
                }`}
              >
                {hasRecurringIncomes ? 'Todas en ARS + ingresos' : 'Todas en ARS'}
              </button>
              {hasRecurringIncomes && (
                <button
                  type="button"
                  aria-pressed={!includeRecurringIncomes}
                  onClick={() => setIncludeRecurringIncomes(!includeRecurringIncomes)}
                  className={`min-h-[36px] rounded-lg border px-2.5 py-1 text-xs font-medium transition sm:min-h-[32px] ${
                    !includeRecurringIncomes
                      ? 'border-amber-400/40 bg-amber-400/12 text-[#fbbf24]'
                      : 'border-white/10 bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] hover:border-white/25 hover:text-[var(--text-primary)]'
                  }`}
                >
                  Conservador (sin ingresos)
                </button>
              )}
              {savingsAccounts.length > 0 && (
                <button
                  type="button"
                  aria-pressed={isOnlySavingsSelected}
                  onClick={() =>
                    setSelectedAccountIds(
                      isOnlySavingsSelected ? null : savingsAccounts.map((a) => a.id)
                    )
                  }
                  className={`min-h-[36px] rounded-lg border px-2.5 py-1 text-xs font-medium transition sm:min-h-[32px] ${
                    isOnlySavingsSelected
                      ? 'border-[var(--filter-border)] bg-[var(--filter-surface)] text-[var(--filter-ink)]'
                      : 'border-white/10 bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] hover:border-white/25 hover:text-[var(--text-primary)]'
                  }`}
                >
                  Solo reservas
                </button>
              )}
              {hasAnyForeignInPlan && onOpenFxSettings && (
                <button
                  type="button"
                  onClick={onOpenFxSettings}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-white/10 bg-[var(--bg-surface-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition hover:border-white/25 hover:text-[var(--text-primary)] sm:min-h-[32px]"
                >
                  <Coins className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {fx?.usd_to_ars
                      ? `FX ${fx.source_label}: ${formatMoney(fx.usd_to_ars)} · Cambiar`
                      : 'Configurar cotización FX'}
                  </span>
                </button>
              )}
            </div>

            {/* Individual Account Selector */}
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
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
                      className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition tabular-nums sm:min-h-[32px] ${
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
                      <span
                        className={
                          selected ? 'text-[var(--text-subtle)]' : 'text-[var(--text-muted)]'
                        }
                      >
                        {formatMoney(acc.balance, acc.currency)}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            {effectiveSelectedIds.length === 0 && liquidAccounts.length > 0 && (
              <p role="status" className="text-xs text-[#fbbf24]">
                Elegí al menos una cuenta base para proyectar tu saldo disponible.
              </p>
            )}
          </div>

          {/* Section 2: Persisted Daily Variable Living Estimate */}
          <form onSubmit={(e) => void handleSaveLivingInput(e)} noValidate className="space-y-2 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-[var(--text-primary)]">
                  Gastos diarios estimados
                </span>
                <span className="rounded-md border border-white/10 bg-[var(--bg-surface-elevated)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                  Se guarda en tu cuenta
                </span>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={livingEnabled}
                aria-label="Incluir gastos diarios variables en la simulación"
                disabled={savingLiving}
                onClick={() => void handleToggleLiving()}
                className="inline-flex min-h-[36px] items-center gap-2 rounded-lg px-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
              >
                <span>{livingEnabled ? 'Activado' : 'Desactivado'}</span>
                <span
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                    livingEnabled
                      ? 'border-[var(--filter-border)] bg-[var(--filter-surface)]'
                      : 'border-white/15 bg-[#0b0d10]'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                      livingEnabled
                        ? 'translate-x-4 bg-[var(--filter-accent)]'
                        : 'translate-x-0.5 bg-[#8b95a7]'
                    }`}
                  />
                </span>
              </button>
            </div>

            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[180px] flex-1">
                <label
                  htmlFor={livingInputId}
                  className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  Monto mensual estimado en ARS (super, salidas, transporte)
                </label>
                <input
                  id={livingInputId}
                  type="number"
                  step="1000"
                  min="1"
                  value={livingInput}
                  onChange={(e) => {
                    setLivingInput(e.target.value);
                    if (livingError) setLivingError('');
                  }}
                  aria-invalid={Boolean(livingError)}
                  aria-describedby={livingError ? livingErrorId : undefined}
                  placeholder={
                    suggestedLivingArs > 0 ? String(suggestedLivingArs) : 'Ej: 250000'
                  }
                  className="min-h-[38px] w-full rounded-lg border border-white/12 bg-[#0b0d10] px-2.5 py-1.5 text-xs text-[var(--text-primary)] tabular-nums placeholder:text-[var(--text-muted)] focus:border-[var(--filter-accent)]"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {suggestedLivingArs > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setLivingInput(String(suggestedLivingArs));
                      setLivingError('');
                    }}
                    className="min-h-[38px] rounded-lg border border-white/12 bg-[var(--bg-surface-subtle)] px-2.5 py-1 text-xs text-[var(--text-secondary)] hover:border-white/25 hover:text-[var(--text-primary)]"
                  >
                    Usar sugerido ({formatMoney(suggestedLivingArs)})
                  </button>
                )}
                <button
                  type="submit"
                  disabled={savingLiving}
                  className="min-h-[38px] rounded-lg bg-[var(--action-bg)] px-3 py-1 text-xs font-semibold text-[var(--action-ink)] hover:bg-[var(--action-bg-hover)] disabled:opacity-50"
                >
                  {savingLiving ? 'Guardando...' : 'Guardar'}
                </button>
              </div>
            </div>

            {livingError && (
              <p id={livingErrorId} role="alert" className="text-xs text-[#f87171]">
                {livingError}
              </p>
            )}

            <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
              {suggestedLivingArs > 0
                ? `Promedio real de los últimos ${suggestedLivingMonths} ${
                    suggestedLivingMonths === 1 ? 'mes' : 'meses'
                  } (sin fijos ni planes): ${formatMoney(suggestedLivingArs)}/mes.`
                : 'Incluye un estimado mensual para gastos cotidianos fuera de fijos y planes.'}
              {currentMonthVarSpentArs > 0
                ? ` En ${formatMonthEs(plan.current_month)} ya gastaste ${formatMoney(
                    currentMonthVarSpentArs
                  )} (se descuenta para no duplicar).`
                : ''}
            </p>
          </form>

          {/* Section 3: Current-Month Liquid Recurring Audit */}
          {currentMonthRecurringStatus.length > 0 && (
            <div className="space-y-2 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[var(--text-primary)]">
                  Fijos líquidos de {formatMonthEs(plan.current_month)} ({currentMonthPendingCount}{' '}
                  {currentMonthPendingCount === 1 ? 'pendiente' : 'pendientes'} ·{' '}
                  {currentMonthMatchedCount}{' '}
                  {currentMonthMatchedCount === 1 ? 'ya pago' : 'ya pagos'})
                </span>
                <span className="text-[11px] text-[var(--text-muted)]">
                  Detectados por fecha real del movimiento
                </span>
              </div>
              <div className="divide-y divide-white/8">
                {currentMonthRecurringStatus.map(
                  ({ rec, matchInfo, isMatched, isPastDayIncome, isIncluded, resolvedDate }) => {
                    const isInc = rec.type === 'income';
                    return (
                      <div
                        key={rec.id}
                        className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-1 last:pb-0"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-[var(--text-primary)]">
                              {rec.name}
                            </span>
                            <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                              {isInc ? '+' : '-'}
                              {formatMoney(rec.amount, rec.currency)}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[11px] text-[var(--text-muted)] tabular-nums">
                            {isMatched && matchInfo
                              ? `Detectado el ${formatShortDateEs(matchInfo.matched_occurred_at)} (${matchInfo.matched_description}) · ya reflejado en tu saldo`
                              : isMatched
                                ? 'Ya registrado este mes en tu saldo real'
                                : isPastDayIncome
                                  ? `Día ${rec.day_of_month} ya pasó sin cobro · omitido por precaución`
                                  : resolvedDate
                                    ? resolvedDate < today
                                      ? `Día ${rec.day_of_month} sin pago detectado · incluido como pendiente`
                                      : `Previsto para el ${formatShortDateEs(resolvedDate)}`
                                    : 'Sin día fijo · incluido como pendiente del mes'}
                          </p>
                        </div>
                        <div className="shrink-0">
                          {isMatched ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2.5 py-1 text-[11px] font-medium text-[#34d399]">
                              <Check className="h-3 w-3" aria-hidden="true" />
                              Ya cubierto
                            </span>
                          ) : (
                            <button
                              type="button"
                              aria-pressed={isIncluded}
                              onClick={() =>
                                toggleCurrentMonthRecurring(rec.id, isPastDayIncome, isIncluded)
                              }
                              className={`min-h-[36px] rounded-lg border px-2.5 py-1 text-xs font-medium transition sm:min-h-[30px] ${
                                isIncluded
                                  ? 'border-[var(--filter-border)] bg-[var(--filter-surface)] text-[var(--filter-ink)]'
                                  : 'border-white/12 bg-[var(--bg-surface-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              {isIncluded ? 'Incluido' : 'Omitido · incluir'}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  }
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Row 3: 3 Mutually-Exclusive KPIs */}
      <div className="grid grid-cols-1 divide-y divide-white/8 border-y border-white/8 bg-[var(--bg-surface-subtle)] sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {/* KPI 1 (Hero, explicitly clickable): Disponible seguro / Bache proyectado */}
        <button
          type="button"
          onClick={() => setActiveTab('timeline')}
          className={`group px-4 py-3.5 text-left transition hover:bg-white/[0.03] ${
            plan.has_cash_dip ? 'bg-rose-500/[0.06]' : 'bg-emerald-500/[0.05]'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--text-primary)]">
              {plan.has_cash_dip ? 'Bache proyectado' : 'Disponible seguro'}
            </span>
            {plan.has_cash_dip ? (
              <AlertTriangle className="h-4 w-4 text-[#fbbf24]" aria-hidden="true" />
            ) : (
              <ShieldCheck className="h-4 w-4 text-[var(--positive)]" aria-hidden="true" />
            )}
          </div>
          <p
            className={`mt-1.5 text-xl font-bold tracking-tight tabular-nums sm:text-2xl ${
              plan.has_cash_dip ? 'text-[#fbbf24]' : 'text-[var(--positive)]'
            }`}
          >
            {formatMoney(plan.min_balance_ars)}
          </p>
          <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs tabular-nums">
            <span
              className={
                plan.has_cash_dip ? 'font-medium text-[#fbbf24]' : 'text-[var(--text-muted)]'
              }
            >
              Mínimo el {formatShortDateEs(plan.min_balance_date)} ({plan.min_balance_event_label})
            </span>
            <span className="inline-flex items-center gap-0.5 font-medium text-[var(--filter-ink)] group-hover:underline">
              Ver flujo
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </span>
          </div>
        </button>

        {/* KPI 2: Egresos previstos del período (never duplicates KPI 1) */}
        <div className="px-4 py-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              Egresos previstos (
              {horizonMonths === 1
                ? formatMonthEs(plan.current_month)
                : `${horizonMonths} meses`}
              )
            </span>
            <ArrowUpRight className="h-4 w-4 text-[var(--text-muted)]" aria-hidden="true" />
          </div>
          <p className="mt-1.5 text-xl font-bold tracking-tight text-[var(--text-primary)] tabular-nums sm:text-2xl">
            {formatMoney(plan.total_expected_outflows_ars)}
          </p>
          <p className="mt-1 truncate text-xs text-[var(--text-muted)] tabular-nums">
            {outflowsBreakdownParts.length > 0
              ? outflowsBreakdownParts.join(' · ')
              : 'Sin egresos comprometidos en este horizonte'}
          </p>
        </div>

        {/* KPI 3: Saldo al cierre del horizonte */}
        <div className="px-4 py-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              Saldo al cierre ({formatMonthEs(plan.horizon_end_month)})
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
                ? 'text-[var(--text-primary)]'
                : 'text-[var(--negative)]'
            }`}
          >
            {formatMoney(plan.projected_with_plan_ars)}
          </p>
          <p className="mt-1 text-xs text-[var(--text-muted)] tabular-nums">
            {plan.total_expected_incomes_ars > 0
              ? `+${formatMoney(plan.total_expected_incomes_ars)} ingresos en el período`
              : hasRecurringIncomes && !includeRecurringIncomes
                ? 'Modo conservador (sin ingresos fijos)'
                : 'Sin ingresos futuros previstos'}
          </p>
        </div>
      </div>

      {/* Row 4: Unified 3-Tab Switcher (Planes | Flujo por mes | Fijos) */}
      <div className="px-4 pt-3 pb-2">
        <div
          role="tablist"
          aria-label="Vistas de Futuro"
          className="grid w-full grid-cols-3 rounded-xl border border-white/10 bg-[#0b0d10] p-0.5 sm:inline-flex sm:w-auto"
        >
          {PLANNER_TABS.map((tab, idx) => {
            const selected = activeTab === tab.id;
            const count =
              tab.id === 'plan'
                ? activeEvaluations.length
                : tab.id === 'timeline'
                  ? plan.timeline.length
                  : recurringItems.length;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                id={`${baseId}-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`${baseId}-panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className={`inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium whitespace-nowrap transition sm:min-h-[34px] sm:px-3.5 ${
                  selected
                    ? 'bg-[#171b22] text-[#f3f5f8]'
                    : 'text-[#8b95a7] hover:text-[#d3dae6]'
                }`}
              >
                <span className="sm:hidden">
                  {tab.mobileLabel} ({count})
                </span>
                <span className="hidden sm:inline">
                  {tab.label} ({count})
                </span>
                {tab.id === 'timeline' && plan.has_cash_dip && (
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#fbbf24]"
                    aria-label="Alerta de bache de caja"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Tab Body */}
      <div
        role="tabpanel"
        id={`${baseId}-panel-${activeTab}`}
        aria-labelledby={`${baseId}-tab-${activeTab}`}
        className="px-4 pb-4"
      >
        {activeTab === 'plan' ? (
          <div className="space-y-3">
            {activeEvaluations.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/12 bg-[var(--bg-surface-subtle)] p-5 text-center">
                <p className="text-xs font-semibold text-[var(--text-primary)]">
                  Sin planes ni presupuestos activos
                </p>
                <p className="mx-auto mt-1 max-w-md text-xs text-[var(--text-muted)]">
                  Creá un ingreso esperado (aguinaldo, bono) o un presupuesto (vacaciones, regalos)
                  y asociá tus movimientos reales para descontar lo ejecutado sin doble conteo.
                </p>
                <button
                  type="button"
                  onClick={onAddPlanned}
                  className="mt-3 inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--action-bg)] px-3.5 py-1.5 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)]"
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
                  const isMenuOpen = openPlanMenuId === item.id;
                  const pendingCommitments = ev.commitments.filter((c) => c.status === 'pending');
                  const isFulfilled =
                    !ev.is_over_budget &&
                    ev.linked_count > 0 &&
                    ev.remaining_ars <= 0.01 &&
                    ev.pending_commitments_count === 0;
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
                    : ev.floating_remaining_ars <= 0
                      ? 0
                      : item.currency === 'ARS'
                        ? ev.floating_remaining_ars
                        : ev.amount_ars > 0
                          ? Math.round(
                              (ev.floating_remaining_ars / (ev.amount_ars / item.amount)) * 100
                            ) / 100
                          : item.amount;

                  return (
                    <div key={item.id} className="py-3 first:pt-1 last:pb-1">
                      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex min-w-0 flex-1 items-start gap-2">
                          {/* Accessible 44px-tall What-If Switch Wrapper */}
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
                            className="-mt-1.5 -ml-1 inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg sm:mt-0 sm:ml-0 sm:min-h-[32px] sm:min-w-[38px]"
                          >
                            <span
                              className={`relative inline-flex h-5 w-9 items-center rounded-full border transition-colors ${
                                isEnabled
                                  ? isIncome
                                    ? 'border-emerald-400/50 bg-emerald-500/35'
                                    : 'border-[var(--filter-border)] bg-[var(--filter-surface)]'
                                  : 'border-white/20 bg-[#0b0d10]'
                              }`}
                            >
                              <span
                                className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                                  isEnabled
                                    ? isIncome
                                      ? 'translate-x-4 bg-[#34d399]'
                                      : 'translate-x-4 bg-[var(--filter-accent)]'
                                    : 'translate-x-0.5 bg-[#a1a9b8]'
                                }`}
                              />
                            </span>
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
                              <p
                                className={`truncate text-xs font-semibold ${
                                  isEnabled
                                    ? 'text-[var(--text-primary)]'
                                    : 'text-[var(--text-muted)] line-through'
                                }`}
                              >
                                {item.name}
                              </p>
                              <span className="text-xs text-[var(--text-muted)] tabular-nums">
                                · {dateLabel}
                              </span>
                              {!isEnabled && (
                                <span className="rounded-md border border-white/12 bg-white/5 px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                                  Pausado en escenario
                                </span>
                              )}
                              {planCat && (
                                <span className="rounded-md border border-white/10 bg-[var(--bg-surface-elevated)] px-1.5 py-0.5 text-[11px] text-[var(--text-subtle)]">
                                  {planCat.icon} {planCat.name}
                                </span>
                              )}
                              {!ev.in_horizon && (
                                <span className="rounded-md border border-white/12 bg-white/5 px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                                  Fuera del horizonte
                                </span>
                              )}
                              {ev.is_over_budget ? (
                                <span className="rounded-md border border-rose-400/35 bg-rose-400/12 px-1.5 py-0.5 text-[11px] font-medium text-[#f87171]">
                                  Excedido
                                </span>
                              ) : isFulfilled ? (
                                <span className="rounded-md border border-emerald-400/30 bg-emerald-400/12 px-1.5 py-0.5 text-[11px] font-medium text-[#34d399]">
                                  100% cubierto
                                </span>
                              ) : null}
                            </div>

                            {item.notes && (
                              <p className="mt-0.5 truncate text-xs text-[var(--text-muted)]">
                                {item.notes}
                              </p>
                            )}

                            {hasLinkedProgress && (
                              <div className="mt-1.5 max-w-md space-y-1">
                                <div
                                  role="progressbar"
                                  aria-valuenow={clampedPct}
                                  aria-valuemin={0}
                                  aria-valuemax={100}
                                  aria-label={`Avance de ${item.name}: ${clampedPct}%`}
                                  className="h-1.5 w-full overflow-hidden rounded-full bg-white/10"
                                >
                                  <div
                                    className={`h-full rounded-full transition-all ${barTone}`}
                                    style={{ width: `${clampedPct}%` }}
                                  />
                                </div>
                                <button
                                  type="button"
                                  aria-expanded={isExpanded}
                                  onClick={() => toggleExpandPlan(item.id)}
                                  className="inline-flex min-h-[36px] flex-wrap items-center gap-1 py-1 text-left text-[11px] text-[var(--text-secondary)] tabular-nums transition hover:text-[var(--text-primary)] sm:min-h-[28px]"
                                >
                                  <span className="font-medium text-[var(--filter-ink)]">
                                    {ev.linked_count} {ev.linked_count === 1 ? 'mov.' : 'movs.'}
                                  </span>
                                  <span className="text-[var(--text-muted)]">·</span>
                                  {isIncome ? (
                                    ev.remaining_ars > 0 ? (
                                      <span>
                                        Cobrado {formatMoney(ev.linked_ars)} de{' '}
                                        {formatMoney(ev.amount_ars)} ·{' '}
                                        <span className="font-medium text-[var(--positive)]">
                                          resta {formatMoney(ev.remaining_ars)}
                                        </span>
                                      </span>
                                    ) : (
                                      <span className="font-medium text-[var(--positive)]">
                                        Cobrado {formatMoney(ev.linked_ars)} de{' '}
                                        {formatMoney(ev.amount_ars)}
                                      </span>
                                    )
                                  ) : ev.is_over_budget ? (
                                    <span className="font-medium text-[#f87171]">
                                      Gastado {formatMoney(ev.linked_ars)} de{' '}
                                      {formatMoney(ev.amount_ars)} · Excedido en{' '}
                                      {formatMoney(ev.over_budget_ars)}
                                    </span>
                                  ) : (
                                    <span>
                                      Gastado {formatMoney(ev.linked_ars)} de{' '}
                                      {formatMoney(ev.amount_ars)} ·{' '}
                                      <span className="font-medium text-[var(--text-primary)]">
                                        resta {formatMoney(ev.remaining_ars)}
                                      </span>
                                    </span>
                                  )}
                                  {isExpanded ? (
                                    <ChevronUp
                                      className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <ChevronDown
                                      className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                                      aria-hidden="true"
                                    />
                                  )}
                                </button>
                              </div>
                            )}

                            {/* Scheduled Commitments List */}
                            {pendingCommitments.length > 0 && (
                              <div className="mt-2 space-y-1.5 border-t border-white/8 pt-2">
                                {pendingCommitments.map((c) => {
                                  const commFxEq =
                                    c.currency !== 'ARS'
                                      ? formatFxEquivalent(c.amount, c.currency, fx)
                                      : null;
                                  return (
                                    <div
                                      key={c.id}
                                      className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums"
                                    >
                                      <div className="flex min-w-0 items-center gap-1.5">
                                        <CalendarClock
                                          className="h-3.5 w-3.5 shrink-0 text-[var(--filter-ink)]"
                                          aria-hidden="true"
                                        />
                                        <span className="font-medium text-[var(--text-subtle)]">
                                          {c.label}
                                        </span>
                                        <span className="text-[11px] text-[var(--text-muted)]">
                                          · {formatShortDateEs(c.due_date)}
                                        </span>
                                      </div>
                                      <div className="flex shrink-0 items-center gap-2">
                                        <span className="text-right">
                                          <span className="font-semibold text-[var(--text-primary)]">
                                            {isIncome ? '+' : '-'}
                                            {formatMoney(c.amount, c.currency)}
                                          </span>
                                          {commFxEq && (
                                            <span className="ml-1.5 text-[11px] text-[var(--text-muted)]">
                                              ({commFxEq})
                                            </span>
                                          )}
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => onRealizePlanned(item, c.amount, c)}
                                          className="min-h-[36px] rounded-lg border border-white/12 bg-[var(--bg-surface-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--text-subtle)] hover:border-emerald-400/40 hover:text-[#34d399] sm:min-h-[30px]"
                                        >
                                          Registrar
                                        </button>
                                        {(onRequestDeleteCommitment || onDeleteCommitment) && (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              if (onRequestDeleteCommitment) {
                                                onRequestDeleteCommitment(item, c);
                                              } else if (onDeleteCommitment) {
                                                void onDeleteCommitment(item.id, c.id);
                                              }
                                            }}
                                            aria-label={`Eliminar pago agendado ${c.label}`}
                                            title="Quitar pago agendado"
                                            className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-rose-400/15 hover:text-[var(--negative)] sm:min-h-[30px] sm:min-w-[30px]"
                                          >
                                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                                {ev.floating_remaining_ars > 0.01 && (
                                  <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
                                    Resto sin agendar: {formatMoney(ev.floating_remaining_ars)} en{' '}
                                    {dateLabel}
                                  </p>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Right Column: Amount + Primary Action + Clean Overflow Menu */}
                        <div className="flex shrink-0 items-center justify-between gap-2.5 pl-11 sm:justify-end sm:pl-0">
                          <div className="text-left sm:text-right tabular-nums">
                            {hasLinkedProgress ? (
                              <>
                                <p
                                  className={`text-xs font-semibold ${
                                    !isEnabled
                                      ? 'text-[var(--text-muted)]'
                                      : isIncome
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
                                    !isEnabled
                                      ? 'text-[var(--text-muted)]'
                                      : isIncome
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

                          <div className="flex items-center gap-1.5">
                            {isFulfilled ? (
                              <button
                                type="button"
                                onClick={() => void onTogglePlannedStatus(item, 'completed')}
                                aria-label={`Completar ${item.name}`}
                                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-400/15 px-3 text-xs font-semibold text-[#34d399] hover:bg-emerald-400/25 sm:min-h-[34px]"
                              >
                                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Completar</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => onRealizePlanned(item, suggestedAmount)}
                                aria-label={`Registrar movimiento real para ${item.name}`}
                                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-white/12 bg-[var(--bg-surface-elevated)] px-3 text-xs font-medium text-[var(--text-subtle)] hover:border-emerald-400/40 hover:text-[#34d399] sm:min-h-[34px]"
                              >
                                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Registrar</span>
                              </button>
                            )}

                            <div
                              ref={isMenuOpen ? planMenuContainerRef : undefined}
                              data-open-popover={isMenuOpen ? 'true' : undefined}
                              className="relative"
                            >
                              <button
                                type="button"
                                aria-label={`Más acciones para ${item.name}`}
                                aria-haspopup="menu"
                                aria-expanded={isMenuOpen}
                                onClick={() =>
                                  setOpenPlanMenuId((prev) => (prev === item.id ? null : item.id))
                                }
                                className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border transition sm:min-h-[34px] sm:min-w-[34px] ${
                                  isMenuOpen
                                    ? 'border-[var(--filter-border)] bg-[var(--filter-surface)] text-[var(--filter-ink)]'
                                    : 'border-white/10 text-[var(--text-secondary)] hover:border-white/20 hover:bg-white/8 hover:text-[var(--text-primary)]'
                                }`}
                              >
                                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                              </button>

                              {isMenuOpen && (
                                <div
                                  role="menu"
                                  aria-label={`Acciones de ${item.name}`}
                                  className="absolute right-0 z-30 mt-1.5 w-52 overflow-hidden rounded-xl border border-white/12 bg-[#141820] p-1 text-xs shadow-xl"
                                >
                                  {onCreateCommitment && !isFulfilled && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => openCommitmentForm(item)}
                                      className="flex min-h-[40px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-subtle)] hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[34px]"
                                    >
                                      <CalendarPlus
                                        className="h-3.5 w-3.5 text-[var(--filter-ink)]"
                                        aria-hidden="true"
                                      />
                                      Agendar pago puntual
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setOpenPlanMenuId(null);
                                      onEditPlanned(item);
                                    }}
                                    className="flex min-h-[40px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-subtle)] hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[34px]"
                                  >
                                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                                    Editar plan
                                  </button>
                                  {!isFulfilled && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenPlanMenuId(null);
                                        void onTogglePlannedStatus(item, 'completed');
                                      }}
                                      className="flex min-h-[40px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-subtle)] hover:bg-emerald-400/12 hover:text-[#34d399] sm:min-h-[34px]"
                                    >
                                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                      Marcar como completado
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setOpenPlanMenuId(null);
                                      onDeletePlanned(item);
                                    }}
                                    className="flex min-h-[40px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#f87171] hover:bg-rose-400/12 sm:min-h-[34px]"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                    Eliminar plan
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Accessible Inline "+ Agendar pago" form */}
                      {addingCommitmentForPlanId === item.id && (
                        <form
                          onSubmit={(e) => void handleSaveCommitment(e, item.id)}
                          noValidate
                          className="mt-2.5 space-y-2.5 border-t border-white/8 bg-[#0e1116] p-3 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-[var(--text-primary)]">
                              Agendar {isIncome ? 'cobro' : 'pago'} puntual en {item.name}
                            </span>
                            <span className="text-[11px] text-[var(--text-muted)]">
                              Se descuenta del remanente del plan
                            </span>
                          </div>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                            <div className="sm:col-span-5">
                              <label
                                htmlFor={cLabelId}
                                className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]"
                              >
                                Detalle
                              </label>
                              <input
                                id={cLabelId}
                                type="text"
                                value={cLabel}
                                onChange={(e) => setCLabel(e.target.value)}
                                placeholder="Ej: Hotel 2 (TC prestada)"
                                className="min-h-[38px] w-full rounded-lg border border-white/12 bg-[#0b0d10] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--filter-accent)]"
                              />
                            </div>
                            <div className="sm:col-span-3">
                              <label
                                htmlFor={cAmountId}
                                className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]"
                              >
                                Monto
                              </label>
                              <input
                                id={cAmountId}
                                type="number"
                                step="0.01"
                                min="0.01"
                                value={cAmount}
                                onChange={(e) => setCAmount(e.target.value)}
                                placeholder="0"
                                className="min-h-[38px] w-full rounded-lg border border-white/12 bg-[#0b0d10] px-2.5 py-1.5 text-xs text-[var(--text-primary)] tabular-nums placeholder:text-[var(--text-muted)] focus:border-[var(--filter-accent)]"
                              />
                            </div>
                            <div className="sm:col-span-1">
                              <label
                                htmlFor={cCurrencyId}
                                className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]"
                              >
                                Mon.
                              </label>
                              <select
                                id={cCurrencyId}
                                value={cCurrency}
                                onChange={(e) =>
                                  setCCurrency(e.target.value as SupportedCurrency)
                                }
                                className="min-h-[38px] w-full rounded-lg border border-white/12 bg-[#0b0d10] px-1.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--filter-accent)]"
                              >
                                {SUPPORTED_CURRENCIES.map((cur) => (
                                  <option key={cur} value={cur}>
                                    {cur}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="sm:col-span-3">
                              <label
                                htmlFor={cDateId}
                                className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]"
                              >
                                Fecha prevista
                              </label>
                              <input
                                id={cDateId}
                                type="date"
                                value={cDueDate}
                                onChange={(e) => setCDueDate(e.target.value)}
                                className="min-h-[38px] w-full rounded-lg border border-white/12 bg-[#0b0d10] px-2.5 py-1.5 text-xs text-[var(--text-primary)] tabular-nums focus:border-[var(--filter-accent)]"
                              />
                            </div>
                          </div>
                          {cError && (
                            <p role="alert" className="text-xs text-[#f87171]">
                              {cError}
                            </p>
                          )}
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setAddingCommitmentForPlanId(null)}
                              className="min-h-[38px] rounded-lg border border-white/10 px-3 py-1 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] sm:min-h-[34px]"
                            >
                              Cancelar
                            </button>
                            <button
                              type="submit"
                              disabled={cSaving}
                              className="min-h-[38px] rounded-lg bg-[var(--action-bg)] px-3.5 py-1 text-xs font-semibold text-[var(--action-ink)] hover:bg-[var(--action-bg-hover)] disabled:opacity-50 sm:min-h-[34px]"
                            >
                              {cSaving ? 'Guardando...' : 'Agendar'}
                            </button>
                          </div>
                        </form>
                      )}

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
                  className="inline-flex min-h-[38px] items-center gap-1.5 text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-subtle)] sm:min-h-[32px]"
                >
                  {showCompleted ? (
                    <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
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
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <p className="truncate font-medium text-[var(--text-secondary)] line-through">
                                  {item.name}
                                </p>
                                {planCat && (
                                  <span className="rounded-md border border-white/8 bg-[var(--bg-surface-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                                    {planCat.icon} {planCat.name}
                                  </span>
                                )}
                              </div>
                              {ev.linked_count > 0 ? (
                                <button
                                  type="button"
                                  aria-expanded={isExpanded}
                                  onClick={() => toggleExpandPlan(item.id)}
                                  className="mt-0.5 inline-flex min-h-[32px] items-center gap-1 text-[11px] text-[var(--text-muted)] tabular-nums transition hover:text-[var(--text-primary)]"
                                >
                                  <span>
                                    {item.target_date
                                      ? formatShortDateEs(item.target_date)
                                      : formatMonthEs(item.target_month)}{' '}
                                    ·{' '}
                                    <span className="font-medium text-[var(--filter-ink)]">
                                      {ev.linked_count} {ev.linked_count === 1 ? 'mov.' : 'movs.'}
                                    </span>{' '}
                                    · Real {formatMoney(ev.linked_ars)} de{' '}
                                    {formatMoney(ev.amount_ars)}
                                  </span>
                                  {isExpanded ? (
                                    <ChevronUp
                                      className="h-3.5 w-3.5 shrink-0"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <ChevronDown
                                      className="h-3.5 w-3.5 shrink-0"
                                      aria-hidden="true"
                                    />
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
                            <div className="flex shrink-0 items-center gap-1">
                              <span className="mr-1 tabular-nums">
                                {formatMoney(
                                  ev.linked_count > 0 ? ev.linked_ars : item.amount,
                                  ev.linked_count > 0 ? 'ARS' : item.currency
                                )}
                              </span>
                              <button
                                type="button"
                                onClick={() => onEditPlanned(item)}
                                aria-label={`Editar ${item.name}`}
                                title="Editar"
                                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[32px] sm:min-w-[32px]"
                              >
                                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void onTogglePlannedStatus(item, 'planned')}
                                aria-label={`Reabrir ${item.name}`}
                                title="Volver al plan"
                                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[32px] sm:min-w-[32px]"
                              >
                                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onDeletePlanned(item)}
                                aria-label={`Eliminar ${item.name}`}
                                title="Eliminar"
                                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-rose-400/15 hover:text-[var(--negative)] sm:min-h-[32px] sm:min-w-[32px]"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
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
        ) : activeTab === 'timeline' ? (
          /* Monthly Grouped Cashflow Waterfall (responsive 2-line mobile + 1-line desktop) */
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3 border-b border-white/8 px-1 py-2 text-xs">
              <div className="min-w-0">
                <p className="font-semibold text-[var(--text-primary)]">
                  Hoy · Liquidez base
                </p>
                <p className="text-[11px] text-[var(--text-muted)]">
                  {effectiveSelectedIds.length}{' '}
                  {effectiveSelectedIds.length === 1
                    ? 'cuenta seleccionada'
                    : 'cuentas seleccionadas'}
                </p>
              </div>
              <span className="shrink-0 font-bold text-[var(--text-primary)] tabular-nums">
                {formatMoney(plan.base_liquidity_ars)}
              </span>
            </div>

            {plan.monthly_groups.length === 0 ? (
              <p className="rounded-xl border border-dashed border-white/12 bg-[var(--bg-surface-subtle)] px-3 py-5 text-center text-xs text-[var(--text-muted)]">
                No hay vencimientos de tarjetas, fijos ni planes previstos en este horizonte.
              </p>
            ) : (
              plan.monthly_groups.map((group) => (
                <div
                  key={group.month}
                  className="overflow-hidden rounded-xl border border-white/8 bg-[var(--bg-surface-subtle)]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/8 bg-[#12161e] px-3 py-2 text-xs tabular-nums">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[var(--text-primary)]">
                        {formatMonthEs(group.month)}
                      </span>
                      {group.month_inflows_ars > 0 && (
                        <span className="text-[11px] text-[var(--positive)]">
                          +{formatMoney(group.month_inflows_ars)}
                        </span>
                      )}
                      {group.month_outflows_ars > 0 && (
                        <span className="text-[11px] text-[var(--text-secondary)]">
                          -{formatMoney(group.month_outflows_ars)}
                        </span>
                      )}
                    </div>
                    <span
                      className={`text-xs font-semibold ${
                        group.closing_balance_ars < 0
                          ? 'text-[var(--negative)]'
                          : 'text-[var(--text-primary)]'
                      }`}
                    >
                      Cierre: {formatMoney(group.closing_balance_ars)}
                    </span>
                  </div>

                  <div className="divide-y divide-white/8">
                    {group.events.map((ev) => {
                      const isPositive = ev.amount_ars > 0;
                      const isMinDip =
                        plan.has_cash_dip &&
                        ev.running_balance_ars === plan.min_balance_ars &&
                        ev.date === plan.min_balance_date;
                      const dateLabel = ev.is_past_due
                        ? 'Pendiente'
                        : ev.is_undated
                          ? formatMonthEs(ev.month)
                          : formatShortDateEs(ev.date);
                      const cardStmt =
                        ev.kind === 'card_statement'
                          ? cardStatementByEventId.get(ev.id) ?? null
                          : null;
                      const cardBreakdown = cardStmt?.breakdown ?? [];
                      const hasCardBreakdown = cardBreakdown.length > 0;
                      const isCardExpanded =
                        hasCardBreakdown && expandedTimelineEventId === ev.id;

                      const rowContent = (
                        <div className="flex w-full flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                          {/* Primary row (mobile: icon + title + amount; desktop: date + icon + title/sub) */}
                          <div className="flex min-w-0 items-center justify-between gap-2 sm:flex-1 sm:justify-start sm:gap-2.5">
                            <div className="hidden w-20 shrink-0 tabular-nums sm:block">
                              <span
                                className={
                                  ev.is_overdue
                                    ? 'font-semibold text-[#f87171]'
                                    : ev.is_past_due
                                      ? 'font-medium text-[#fbbf24]'
                                      : 'text-[var(--text-muted)]'
                                }
                              >
                                {dateLabel}
                              </span>
                              {ev.is_past_due && ev.original_date && (
                                <p className="text-[11px] text-[var(--text-muted)]">
                                  era {formatShortDateEs(ev.original_date)}
                                </p>
                              )}
                            </div>

                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <span className="shrink-0">{renderEventIcon(ev.kind)}</span>
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <p className="truncate font-medium text-[var(--text-primary)]">
                                    {ev.label}
                                  </p>
                                  {hasCardBreakdown &&
                                    (isCardExpanded ? (
                                      <ChevronUp
                                        className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                                        aria-hidden="true"
                                      />
                                    ) : (
                                      <ChevronDown
                                        className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                                        aria-hidden="true"
                                      />
                                    ))}
                                  {ev.is_overdue && (
                                    <span className="rounded bg-rose-400/15 px-1.5 py-0.5 text-[11px] font-semibold text-[#f87171]">
                                      Vencido
                                    </span>
                                  )}
                                  {isMinDip && (
                                    <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-[11px] font-semibold text-[#fbbf24]">
                                      Punto mínimo
                                    </span>
                                  )}
                                </div>
                                <p className="hidden truncate text-[11px] text-[var(--text-muted)] sm:block">
                                  {ev.subtitle}
                                </p>
                              </div>
                            </div>

                            {/* Mobile inline amount */}
                            <div className="shrink-0 text-right tabular-nums sm:hidden">
                              <p
                                className={`font-medium ${
                                  isPositive
                                    ? 'text-[var(--positive)]'
                                    : 'text-[var(--text-subtle)]'
                                }`}
                              >
                                {isPositive ? '+' : ''}
                                {formatMoney(ev.amount_ars)}
                              </p>
                            </div>
                          </div>

                          {/* Mobile second line: date + subtitle | running balance */}
                          <div className="flex items-center justify-between gap-2 pl-5.5 text-[11px] tabular-nums sm:hidden">
                            <span className="truncate text-[var(--text-muted)]">
                              <span
                                className={
                                  ev.is_overdue
                                    ? 'font-semibold text-[#f87171]'
                                    : ev.is_past_due
                                      ? 'font-medium text-[#fbbf24]'
                                      : ''
                                }
                              >
                                {dateLabel}
                              </span>
                              {ev.is_past_due && ev.original_date
                                ? ` (era ${formatShortDateEs(ev.original_date)})`
                                : ''}{' '}
                              · {ev.subtitle}
                            </span>
                            <span
                              className={`shrink-0 font-semibold ${
                                ev.running_balance_ars < 0
                                  ? 'text-[var(--negative)]'
                                  : 'text-[var(--text-primary)]'
                              }`}
                            >
                              Saldo {formatMoney(ev.running_balance_ars)}
                            </span>
                          </div>

                          {/* Desktop right columns: amount + running balance */}
                          <div className="hidden shrink-0 items-center gap-4 text-right tabular-nums sm:flex">
                            <div>
                              <p
                                className={`font-medium ${
                                  isPositive
                                    ? 'text-[var(--positive)]'
                                    : 'text-[var(--text-subtle)]'
                                }`}
                              >
                                {isPositive ? '+' : ''}
                                {formatMoney(ev.amount_ars)}
                              </p>
                              {ev.currency !== 'ARS' && (
                                <p className="text-[11px] text-[var(--text-muted)]">
                                  {formatMoney(ev.amount_original, ev.currency)}
                                </p>
                              )}
                            </div>
                            <div className="w-28">
                              <p
                                className={`font-semibold ${
                                  ev.running_balance_ars < 0
                                    ? 'text-[var(--negative)]'
                                    : 'text-[var(--text-primary)]'
                                }`}
                              >
                                {formatMoney(ev.running_balance_ars)}
                              </p>
                              <p className="text-[11px] text-[var(--text-muted)]">Saldo</p>
                            </div>
                          </div>
                        </div>
                      );

                      const cardSections =
                        isCardExpanded && cardStmt
                          ? (
                              [
                                {
                                  key: 'one_pay' as const,
                                  title: 'Compras en 1 pago',
                                  items: cardBreakdown.filter((item) => item.kind === 'one_pay'),
                                },
                                {
                                  key: 'installment' as const,
                                  title: 'Cuotas',
                                  items: cardBreakdown.filter(
                                    (item) => item.kind === 'installment'
                                  ),
                                },
                                {
                                  key: 'recurring' as const,
                                  title: 'Fijos y suscripciones',
                                  items: cardBreakdown.filter((item) => item.kind === 'recurring'),
                                },
                              ] as const
                            ).filter((sec) => sec.items.length > 0)
                          : [];

                      const partialPaidAmount =
                        cardStmt && cardStmt.status === 'partial'
                          ? Math.round((cardStmt.total_due - cardStmt.remaining_due) * 100) / 100
                          : 0;

                      return (
                        <div key={ev.id}>
                          {hasCardBreakdown ? (
                            <button
                              type="button"
                              aria-expanded={isCardExpanded}
                              onClick={() =>
                                setExpandedTimelineEventId((prev) =>
                                  prev === ev.id ? null : ev.id
                                )
                              }
                              className={`flex min-h-[44px] w-full items-center px-3 py-2.5 text-left text-xs transition hover:bg-white/[0.03] ${
                                isMinDip ? 'bg-amber-400/[0.07]' : ''
                              }`}
                            >
                              {rowContent}
                            </button>
                          ) : (
                            <div
                              className={`flex min-h-[44px] items-center px-3 py-2.5 text-xs ${
                                isMinDip ? 'bg-amber-400/[0.07]' : ''
                              }`}
                            >
                              {rowContent}
                            </div>
                          )}

                          {isCardExpanded && cardStmt && (
                            <div className="border-t border-white/6 bg-[#0e1116] px-3 py-2.5 text-xs">
                              <div className="space-y-2.5">
                                {cardSections.map((sec) => {
                                  const secTotal =
                                    Math.round(
                                      sec.items.reduce((sum, item) => sum + item.amount, 0) * 100
                                    ) / 100;
                                  return (
                                    <div key={sec.key}>
                                      <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[var(--text-muted)] tabular-nums">
                                        <span>
                                          {sec.title} ({sec.items.length})
                                        </span>
                                        <span>{formatMoney(secTotal, cardStmt.currency)}</span>
                                      </div>
                                      <div className="mt-1 space-y-1">
                                        {sec.items.map((item, idx) => {
                                          const itemFxEq =
                                            cardStmt.currency !== 'ARS'
                                              ? formatFxEquivalent(
                                                  item.amount,
                                                  cardStmt.currency,
                                                  fx
                                                )
                                              : null;
                                          return (
                                            <div
                                              key={`${sec.key}:${item.label}:${idx}`}
                                              className="flex items-center justify-between gap-3 pl-2 text-xs tabular-nums"
                                            >
                                              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                                <span className="truncate text-[var(--text-subtle)]">
                                                  {item.label}
                                                </span>
                                                {item.kind === 'installment' &&
                                                  item.installment_number &&
                                                  item.installments_total && (
                                                    <span className="text-[11px] text-[var(--text-muted)]">
                                                      cuota {item.installment_number}/
                                                      {item.installments_total}
                                                    </span>
                                                  )}
                                                {item.kind === 'recurring' && (
                                                  <span className="text-[11px] text-[var(--text-muted)]">
                                                    previsto
                                                  </span>
                                                )}
                                                {item.is_third_party && (
                                                  <span className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                                                    Tercero
                                                    {item.third_party_name
                                                      ? `: ${item.third_party_name}`
                                                      : ''}
                                                  </span>
                                                )}
                                              </div>
                                              <div className="shrink-0 text-right">
                                                <span className="font-medium text-[var(--text-primary)]">
                                                  {formatMoney(item.amount, cardStmt.currency)}
                                                </span>
                                                {itemFxEq && (
                                                  <span className="ml-1.5 text-[11px] text-[var(--text-muted)]">
                                                    ({itemFxEq})
                                                  </span>
                                                )}
                                              </div>
                                            </div>
                                          );
                                        })}
                                      </div>
                                    </div>
                                  );
                                })}

                                {partialPaidAmount > 0.01 && (
                                  <div className="flex items-center justify-between gap-2 border-t border-white/8 pt-2 text-[11px] text-[var(--positive)] tabular-nums">
                                    <span>Pago parcial ya aplicado</span>
                                    <span className="font-medium">
                                      -{formatMoney(partialPaidAmount, cardStmt.currency)}
                                    </span>
                                  </div>
                                )}

                                {onJumpToCardStatement && (
                                  <div className="flex justify-end border-t border-white/8 pt-2">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onJumpToCardStatement(cardStmt.statement_month)
                                      }
                                      className="inline-flex min-h-[34px] items-center gap-1 text-xs font-medium text-[var(--filter-ink)] underline-offset-4 hover:underline"
                                    >
                                      Ver o pagar resumen en Panorama
                                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                  </div>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))
            )}

            {(plan.beyond_horizon_card_count > 0 || plan.beyond_horizon_planned_count > 0) && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/8 bg-[var(--bg-surface-subtle)] px-3 py-2 text-xs text-[var(--text-muted)] tabular-nums">
                <span>
                  Después de {formatMonthEs(plan.horizon_end_month)}:
                  {plan.beyond_horizon_card_count > 0
                    ? ` ${formatMoney(plan.beyond_horizon_card_ars)} en ${
                        plan.beyond_horizon_card_count
                      } ${
                        plan.beyond_horizon_card_count === 1
                          ? 'resumen futuro'
                          : 'resúmenes futuros'
                      } de TC`
                    : ''}
                  {plan.beyond_horizon_card_count > 0 && plan.beyond_horizon_planned_count > 0
                    ? ' ·'
                    : ''}
                  {plan.beyond_horizon_planned_count > 0
                    ? ` ${plan.beyond_horizon_planned_count} ${
                        plan.beyond_horizon_planned_count === 1
                          ? 'plan posterior'
                          : 'planes posteriores'
                      }${
                        plan.beyond_horizon_planned_ars > 0
                          ? ` (${formatMoney(plan.beyond_horizon_planned_ars)})`
                          : ''
                      }`
                    : ''}
                  .
                </span>
                {horizonMonths < 6 && (
                  <button
                    type="button"
                    onClick={() => setHorizonMonths(6)}
                    className="min-h-[36px] rounded-lg px-2.5 font-medium text-[var(--filter-ink)] hover:bg-white/6 hover:underline sm:min-h-[30px]"
                  >
                    Ver 6 meses
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          /* Unified Tab 3: Fijos y suscripciones */
          <div>
            {recurringItems.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/12 bg-[var(--bg-surface-subtle)] p-5 text-center">
                <p className="text-xs font-semibold text-[var(--text-primary)]">
                  Todavía no cargaste fijos ni suscripciones
                </p>
                <p className="mx-auto mt-1 max-w-md text-xs text-[var(--text-muted)]">
                  Sumá servicios, suscripciones de tarjeta o tu sueldo mensual para proyectar tus
                  próximos meses automáticamente.
                </p>
                <button
                  type="button"
                  disabled={accounts.length === 0}
                  onClick={onAddRecurring}
                  className="mt-3 inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--action-bg)] px-3.5 py-1.5 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)] disabled:opacity-40"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Agregar primer fijo
                </button>
              </div>
            ) : (
              <div className="divide-y divide-white/8">
                {recurringItems.map((item) => {
                  const acc = accMap.get(item.account_id);
                  const isRecIncome = item.type === 'income';
                  const arsEq =
                    item.currency !== 'ARS'
                      ? formatFxEquivalent(item.amount, item.currency, fx)
                      : null;
                  return (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs first:pt-1 last:pb-1 sm:flex-nowrap sm:gap-3"
                    >
                      <div
                        className={`min-w-0 flex-1 ${
                          item.active === 1
                            ? 'text-[var(--text-primary)]'
                            : 'text-[var(--text-muted)] line-through'
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="truncate font-medium">{item.name}</p>
                          {isRecIncome && (
                            <span className="rounded-md border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.5 text-[11px] font-medium text-[#34d399]">
                              Ingreso fijo
                            </span>
                          )}
                          {item.active === 0 && (
                            <span className="rounded-md border border-white/12 bg-white/5 px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                              Pausado
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          {acc?.name ?? item.account_id}
                          {item.start_month ? ` · desde ${formatMonthEs(item.start_month)}` : ''}
                          {item.day_of_month ? ` · día ${item.day_of_month}` : ''}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <span className="mr-1 text-right tabular-nums">
                          <span
                            className={`font-semibold ${
                              isRecIncome
                                ? 'text-[var(--positive)]'
                                : 'text-[var(--text-primary)]'
                            }`}
                          >
                            {isRecIncome ? '+' : ''}
                            {formatMoney(item.amount, item.currency)}
                          </span>
                          {arsEq && (
                            <span className="ml-1.5 text-[11px] text-[var(--text-muted)]">
                              ({arsEq})
                            </span>
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => onEditRecurring(item)}
                          aria-label={`Editar ${item.name}`}
                          title="Editar"
                          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[36px] sm:min-w-[36px]"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label={
                            item.active === 1 ? `Pausar ${item.name}` : `Activar ${item.name}`
                          }
                          title={item.active === 1 ? 'Pausar' : 'Activar'}
                          onClick={() => void onToggleRecurringActive(item)}
                          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[36px] sm:min-w-[36px]"
                        >
                          {item.active === 1 ? (
                            <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <Play className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                        <button
                          type="button"
                          aria-label={`Eliminar ${item.name}`}
                          title="Eliminar"
                          onClick={() => onDeleteRecurring(item)}
                          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-rose-400/15 hover:text-[var(--negative)] sm:min-h-[36px] sm:min-w-[36px]"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
