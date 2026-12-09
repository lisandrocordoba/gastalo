import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  CircleHelp,
  CreditCard,
  KeyRound,
  LayoutDashboard,
  MessageSquareText,
  Pause,
  Pencil,
  PieChart,
  Play,
  Plus,
  Receipt,
  RefreshCw,
  Settings,
  Sparkles,
  Trash2,
  Wallet,
} from 'lucide-react';
import {
  createAccount,
  createCategory,
  createPlannedItem,
  createRecurringItem,
  createSharedPurchase,
  createTag,
  createTransaction,
  deleteAccount,
  deleteCategory,
  deletePlannedItem,
  deleteRecurringItem,
  deleteTag,
  deleteTransaction,
  downloadCsv,
  fetchBootstrap,
  formatMoney,
  getStoredToken,
  payCardStatement,
  realizePlannedItem,
  reconcileAccount,
  setStoredToken,
  UnauthorizedError,
  updateAccount,
  updateCategory,
  updateFxSettings,
  updatePlannedItem,
  updateRecurringItem,
  updateTag,
  updateTransaction,
} from './api';
import { AccountModal } from './components/AccountModal';
import { AccountsGrid } from './components/AccountsGrid';
import { CategoryChart } from './components/CategoryChart';
import { ConfirmDialog } from './components/ConfirmDialog';
import { CreditCardsSection } from './components/CreditCardsSection';
import { CurrentStatusBar } from './components/CurrentStatusBar';
import {
  DateRangePicker,
  getAllTimeRange,
  getMonthRange,
  type DateRangeValue,
} from './components/DateRangePicker';
import { FutureProjectionCard } from './components/FutureProjectionCard';
import { HelpModal } from './components/HelpModal';
import { LiquidityPlannerCard } from './components/LiquidityPlannerCard';
import { hasOpenModal } from './components/Modal';
import { MonthlyChart } from './components/MonthlyChart';
import { PlannedItemModal } from './components/PlannedItemModal';
import { RecurringModal } from './components/RecurringModal';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';
import { SummaryCards, type SummaryFlowFilter } from './components/SummaryCards';
import { TagsPanel } from './components/TagsPanel';
import { Toast, type ToastState } from './components/Toast';
import { TransactionList } from './components/TransactionList';
import {
  TransactionModal,
  type TransactionModalMode,
  type TransactionModalPrefill,
} from './components/TransactionModal';
import type {
  AccountType,
  AccountWithBalance,
  BootstrapResponse,
  PlannedItem,
  RecurringItem,
  Transaction,
} from './types';
import { formatFxEquivalent } from './utils/dashboardViewModel';
import { formatMonthEs, formatShortDateEs } from './utils/format';
import {
  filterPaidStatementItems,
  filterTransactions,
  type SortKey,
} from './utils/transactionFilters';

const TYPE_FILTER_LABELS: Record<string, string> = {
  expense: 'Gastos',
  income: 'Ingresos',
  transfer: 'Transferencias',
  investment: 'Inversiones',
  third_party: 'Terceros',
  third_party_repayment: 'Reembolsos',
  adjustment: 'Ajustes',
};

type DashboardView = 'panorama' | 'movimientos' | 'analisis' | 'futuro';

const DASHBOARD_VIEWS: {
  id: DashboardView;
  label: string;
  mobileLabel: string;
  icon: typeof LayoutDashboard;
}[] = [
  { id: 'panorama', label: 'Panorama', mobileLabel: 'Panorama', icon: LayoutDashboard },
  { id: 'movimientos', label: 'Movimientos', mobileLabel: 'Movs.', icon: Receipt },
  { id: 'analisis', label: 'Análisis', mobileLabel: 'Análisis', icon: PieChart },
  { id: 'futuro', label: 'Futuro', mobileLabel: 'Futuro', icon: CalendarClock },
];

function parseHashView(): DashboardView {
  const raw = window.location.hash.replace(/^#/, '').trim().toLowerCase();
  if (raw === 'movimientos' || raw === 'analisis' || raw === 'futuro' || raw === 'panorama') {
    return raw;
  }
  return 'panorama';
}

function currentMonthStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function todayStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function DashboardSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Cargando finanzas">
      <div className="h-32 animate-pulse rounded-2xl border border-white/8 bg-[#111419]" />
      <div className="h-24 animate-pulse rounded-2xl border border-white/8 bg-[#0e1116]" />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="h-32 animate-pulse rounded-2xl border border-white/8 bg-[#111419]" />
        <div className="h-32 animate-pulse rounded-2xl border border-white/8 bg-[#111419]" />
        <div className="h-32 animate-pulse rounded-2xl border border-white/8 bg-[#111419]" />
      </div>
      <div className="h-64 animate-pulse rounded-2xl border border-white/8 bg-[#111419]" />
    </div>
  );
}

export function App() {
  const [dateRange, setDateRange] = useState<DateRangeValue>(() => {
    const now = new Date();
    return getMonthRange(now.getFullYear(), now.getMonth() + 1);
  });
  const [statementMonth, setStatementMonth] = useState(currentMonthStr);
  const [data, setData] = useState<BootstrapResponse | null>(null);
  const [dataRefreshVersion, setDataRefreshVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [needsAuth, setNeedsAuth] = useState(false);
  const [tokenInput, setTokenInput] = useState(getStoredToken);
  const [authError, setAuthError] = useState('');
  const [error, setError] = useState('');
  const [toast, setToast] = useState<ToastState | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [modalInitialMode, setModalInitialMode] = useState<TransactionModalMode>('manual');
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [realizingPlanned, setRealizingPlanned] = useState<{
    item: PlannedItem;
    suggestedAmount?: number;
  } | null>(null);
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<AccountWithBalance | null>(null);
  const [defaultAccountType, setDefaultAccountType] = useState<AccountType>('wallet');
  const [recurringModalOpen, setRecurringModalOpen] = useState(false);
  const [editingRecurring, setEditingRecurring] = useState<RecurringItem | null>(null);
  const [defaultRecurringAccountId, setDefaultRecurringAccountId] = useState<string | undefined>(
    undefined
  );
  const [plannedModalOpen, setPlannedModalOpen] = useState(false);
  const [editingPlanned, setEditingPlanned] = useState<PlannedItem | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('accounts');
  const [returnToSettingsTab, setReturnToSettingsTab] = useState<SettingsTab | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);

  const [activeView, setActiveView] = useState<DashboardView>(parseHashView);

  const [selectedAccount, setSelectedAccount] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [selectedTag, setSelectedTag] = useState('');
  const [cardPurchasesOnly, setCardPurchasesOnly] = useState(false);
  const [savingsOnly, setSavingsOnly] = useState(false);

  const [txSearch, setTxSearch] = useState('');
  const [txTypeFilter, setTxTypeFilter] = useState('');
  const [txSortBy, setTxSortBy] = useState<SortKey>('date_desc');
  const [txShowFilters, setTxShowFilters] = useState(false);
  const [txPaidItemsOpen, setTxPaidItemsOpen] = useState(true);
  const [groupByPlanCategory, setGroupByPlanCategory] = useState(true);

  const [pendingDeleteRecurring, setPendingDeleteRecurring] = useState<RecurringItem | null>(null);
  const [deletingRecurring, setDeletingRecurring] = useState(false);
  const [deleteRecurringError, setDeleteRecurringError] = useState('');

  const [pendingDeletePlanned, setPendingDeletePlanned] = useState<PlannedItem | null>(null);
  const [deletingPlanned, setDeletingPlanned] = useState(false);
  const [deletePlannedError, setDeletePlannedError] = useState('');

  const authInputRef = useRef<HTMLInputElement>(null);
  const authSubmittedRef = useRef(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);
  const toastIdRef = useRef(0);

  const navigateView = useCallback((next: DashboardView, scrollTop = true) => {
    setActiveView(next);
    const nextHash = `#${next}`;
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
    if (scrollTop) {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      setActiveView(parseHashView());
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const showToast = useCallback(
    (message: string, tone: ToastState['tone'] = 'success') => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      const id = ++toastIdRef.current;
      setToast({ id, message, tone });
      toastTimerRef.current = window.setTimeout(() => {
        setToast((prev) => (prev?.id === id ? null : prev));
      }, 3600);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const openSettingsModal = (tab: SettingsTab = 'accounts') => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  };

  const openCreateAccountModal = (accountType: AccountType, returnTab: SettingsTab | null = null) => {
    setEditingAccount(null);
    setDefaultAccountType(accountType);
    setReturnToSettingsTab(returnTab);
    setAccountModalOpen(true);
  };

  const openEditAccountModal = (
    acc: AccountWithBalance,
    returnTab: SettingsTab | null = null
  ) => {
    setEditingAccount(acc);
    setDefaultAccountType(acc.type);
    setReturnToSettingsTab(returnTab);
    setAccountModalOpen(true);
  };

  const closeAccountModal = () => {
    setAccountModalOpen(false);
    if (returnToSettingsTab) {
      setSettingsTab(returnToSettingsTab);
      setSettingsOpen(true);
      setReturnToSettingsTab(null);
    }
  };

  const openCreateRecurringModal = (
    accountId?: string,
    returnTab: SettingsTab | null = null
  ) => {
    setEditingRecurring(null);
    setDefaultRecurringAccountId(accountId);
    setReturnToSettingsTab(returnTab);
    setRecurringModalOpen(true);
  };

  const openEditRecurringModal = (
    item: RecurringItem,
    returnTab: SettingsTab | null = null
  ) => {
    setEditingRecurring(item);
    setDefaultRecurringAccountId(undefined);
    setReturnToSettingsTab(returnTab);
    setRecurringModalOpen(true);
  };

  const closeRecurringModal = () => {
    setRecurringModalOpen(false);
    if (returnToSettingsTab) {
      setSettingsTab(returnToSettingsTab);
      setSettingsOpen(true);
      setReturnToSettingsTab(null);
    }
  };

  const requestIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  const loadData = useCallback(
    async (
      range: DateRangeValue,
      activeStatementMonth: string,
      options?: { fromAuthSubmit?: boolean }
    ) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const reqId = ++requestIdRef.current;

      setLoading(true);
      setError('');
      try {
        const res = await fetchBootstrap(
          {
            from: range.from,
            to: range.to,
            basis: 'cash',
            statementMonth: activeStatementMonth,
          },
          { signal: controller.signal }
        );
        if (reqId !== requestIdRef.current) return;
        setData(res);
        setDataRefreshVersion((v) => v + 1);
        setNeedsAuth(false);
        setAuthError('');
        authSubmittedRef.current = false;
      } catch (err) {
        if (
          (err instanceof DOMException || err instanceof Error) &&
          err.name === 'AbortError'
        ) {
          return;
        }
        if (reqId !== requestIdRef.current) return;
        if (err instanceof UnauthorizedError) {
          setNeedsAuth(true);
          if (options?.fromAuthSubmit || authSubmittedRef.current) {
            setAuthError(
              'Clave incorrecta. Revisá DASHBOARD_TOKEN o abrí el panel desde tu bot de Telegram.'
            );
            window.requestAnimationFrame(() => authInputRef.current?.focus());
          }
        } else {
          const msg = err instanceof Error ? err.message : 'Error cargando datos';
          setError(msg);
          if (options?.fromAuthSubmit || authSubmittedRef.current) {
            setAuthError(`No se pudo verificar el acceso: ${msg}`);
          }
        }
      } finally {
        if (reqId === requestIdRef.current) {
          setLoading(false);
        }
      }
    },
    []
  );

  const runAction = useCallback(
    async (
      action: () => Promise<void>,
      fallbackMessage: string,
      options?: { rethrow?: boolean }
    ) => {
      if (!options?.rethrow) {
        setError('');
      }
      try {
        await action();
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          setNeedsAuth(true);
        } else if (!options?.rethrow) {
          setError(err instanceof Error ? err.message : fallbackMessage);
        }
        if (options?.rethrow) throw err;
      }
    },
    []
  );

  useEffect(() => {
    window.Telegram?.WebApp?.ready?.();
    window.Telegram?.WebApp?.expand?.();
    window.Telegram?.WebApp?.setHeaderColor?.('#0b0d10');
    window.Telegram?.WebApp?.setBackgroundColor?.('#0b0d10');
  }, []);

  useEffect(() => {
    void loadData(dateRange, statementMonth);
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [dateRange, statementMonth, loadData]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        hasOpenModal() ||
        modalOpen ||
        accountModalOpen ||
        recurringModalOpen ||
        plannedModalOpen ||
        settingsOpen ||
        helpOpen
      ) {
        return;
      }
      if (document.querySelector('[data-open-popover="true"]')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === '?') {
        e.preventDefault();
        setHelpOpen(true);
      } else if (e.key === 'n' || e.key === 'N') {
        if (data && data.accounts.length > 0) {
          e.preventDefault();
          setEditingTx(null);
          setRealizingPlanned(null);
          setModalInitialMode('manual');
          setModalOpen(true);
        }
      } else if (e.key === '/') {
        if (data && data.accounts.length > 0) {
          e.preventDefault();
          navigateView('movimientos');
          window.setTimeout(() => searchInputRef.current?.focus(), 80);
        }
      } else if (data && data.accounts.length > 0) {
        if (e.key === '1') {
          e.preventDefault();
          navigateView('panorama');
        } else if (e.key === '2') {
          e.preventDefault();
          navigateView('movimientos');
        } else if (e.key === '3') {
          e.preventDefault();
          navigateView('analisis');
        } else if (e.key === '4') {
          e.preventDefault();
          navigateView('futuro');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    data,
    modalOpen,
    accountModalOpen,
    recurringModalOpen,
    plannedModalOpen,
    settingsOpen,
    helpOpen,
    navigateView,
  ]);

  const handleAuthSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = tokenInput.trim();
    if (!clean) {
      setAuthError('Ingresá tu clave de acceso antes de continuar.');
      authInputRef.current?.focus();
      return;
    }
    setAuthError('');
    authSubmittedRef.current = true;
    setStoredToken(clean);
    void loadData(dateRange, statementMonth, { fromAuthSubmit: true });
  };

  const handleSelectAccount = (accountId: string) => {
    setSelectedAccount(accountId);
    if (accountId) {
      setCardPurchasesOnly(false);
    }
  };

  const handleToggleCardPurchasesOnly = (next: boolean) => {
    setCardPurchasesOnly(next);
    if (next) {
      setSavingsOnly(false);
      setSelectedAccount('');
      setTxTypeFilter('');
    }
  };

  const handleToggleSavingsOnly = (next: boolean) => {
    setSavingsOnly(next);
    if (next) {
      setCardPurchasesOnly(false);
      setTxTypeFilter('');
    }
  };

  const activeSummaryFlowFilter: SummaryFlowFilter | '' = cardPurchasesOnly
    ? 'card_purchases'
    : savingsOnly
      ? 'savings'
      : txTypeFilter === 'income' || txTypeFilter === 'expense'
        ? txTypeFilter
        : '';

  const handleToggleSummaryFlowFilter = (filter: SummaryFlowFilter) => {
    if (filter === 'card_purchases') {
      handleToggleCardPurchasesOnly(!cardPurchasesOnly);
      return;
    }
    if (filter === 'savings') {
      handleToggleSavingsOnly(!savingsOnly);
      return;
    }
    const next = txTypeFilter === filter ? '' : filter;
    setTxTypeFilter(next);
    if (next) {
      setCardPurchasesOnly(false);
      setSavingsOnly(false);
    }
  };

  const clearCrossFilters = () => {
    setSelectedAccount('');
    setSelectedCategory('');
    setSelectedTag('');
    setCardPurchasesOnly(false);
    setSavingsOnly(false);
    setTxTypeFilter('');
    setTxSearch('');
  };

  const jumpToCardStatements = (month: string) => {
    setStatementMonth(month);
    navigateView('panorama', false);
    window.setTimeout(() => {
      document
        .getElementById('credit-cards-section')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
  };

  const jumpToThirdPartyBreakdown = () => {
    navigateView('analisis', false);
    window.setTimeout(() => {
      document
        .getElementById('third-party-section')
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
  };

  const inspectThirdPartyMovements = (person: string) => {
    clearCrossFilters();
    setTxSearch(person);
    if (dateRange.label !== 'Todo el histórico') {
      setDateRange(getAllTimeRange());
      showToast(`Mostrando todo el histórico para ${person}`, 'info');
    }
    navigateView('movimientos');
  };

  const selectMonthFromChart = (ym: string) => {
    const [year, month] = ym.split('-').map(Number);
    if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return;
    setDateRange(getMonthRange(year, month));
    setStatementMonth(ym);
    showToast(`Período cambiado a ${formatMonthEs(ym)}`, 'info');
  };

  const cardAccountIds = useMemo(
    () => new Set((data?.accounts ?? []).filter((a) => a.type === 'credit_card').map((a) => a.id)),
    [data]
  );
  const accountCurrencyMap = useMemo(
    () => new Map((data?.accounts ?? []).map((a) => [a.id, a.currency])),
    [data]
  );
  const accById = useMemo(
    () => new Map((data?.accounts ?? []).map((a) => [a.id, a])),
    [data]
  );
  const planCategoryMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of data?.plannedItems ?? []) {
      if (p.category_id) map.set(p.id, p.category_id);
    }
    return map;
  }, [data]);

  const navMovimientosCount = useMemo(() => {
    if (!data) return 0;
    const txCount = filterTransactions(data.transactions, {
      cardAccountIds,
      accountCurrencyMap,
      planCategoryMap,
      groupByPlanCategory,
      cardPurchasesOnly,
      savingsOnly,
      selectedAccount,
      selectedCategory,
      typeFilter: txTypeFilter,
      selectedTag,
      search: txSearch,
    }).length;
    const paidCount = filterPaidStatementItems(data.summary.paid_statement_items ?? [], {
      planCategoryMap,
      groupByPlanCategory,
      cardPurchasesOnly,
      savingsOnly,
      selectedAccount,
      selectedCategory,
      typeFilter: txTypeFilter,
      selectedTag,
      search: txSearch,
    }).length;
    return txCount + paidCount;
  }, [
    data,
    cardAccountIds,
    accountCurrencyMap,
    planCategoryMap,
    groupByPlanCategory,
    cardPurchasesOnly,
    savingsOnly,
    selectedAccount,
    selectedCategory,
    txTypeFilter,
    selectedTag,
    txSearch,
  ]);

  const knownThirdParties = useMemo(() => {
    if (!data) return [];
    const names = new Set<string>();
    for (const p of data.summary.third_party_by_person) {
      const clean = p.person.trim();
      if (clean) names.add(clean);
    }
    for (const tx of [...data.transactions, ...(data.referencedTransactions ?? [])]) {
      const clean = tx.third_party_name?.trim();
      if (clean) names.add(clean);
    }
    for (const st of data.cardStatements) {
      for (const item of st.items) {
        const clean = item.third_party_name?.trim();
        if (clean) names.add(clean);
      }
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b, 'es-AR'));
  }, [data]);

  const activeFilterSummary = useMemo(() => {
    if (!data) return [];
    const labels: string[] = [];
    if (cardPurchasesOnly) labels.push('Solo compras con TC');
    if (savingsOnly) labels.push('Ahorro / Inversión');
    if (txTypeFilter) {
      labels.push(TYPE_FILTER_LABELS[txTypeFilter] ?? txTypeFilter);
    }
    if (selectedAccount) {
      const acc = data.accounts.find((a) => a.id === selectedAccount);
      labels.push(acc?.name ?? selectedAccount);
    }
    if (selectedCategory) {
      const cat = data.categories.find((c) => c.id === selectedCategory);
      labels.push(cat ? `${cat.icon} ${cat.name}` : selectedCategory);
    }
    if (selectedTag) {
      const tag = data.tags.find((t) => t.id === selectedTag);
      labels.push(`#${tag?.name ?? selectedTag}`);
    }
    if (txSearch.trim()) {
      labels.push(`“${txSearch.trim()}”`);
    }
    return labels;
  }, [
    data,
    cardPurchasesOnly,
    savingsOnly,
    txTypeFilter,
    selectedAccount,
    selectedCategory,
    selectedTag,
    txSearch,
  ]);

  if (needsAuth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-canvas)] p-4">
        <form
          onSubmit={handleAuthSubmit}
          noValidate
          className="w-full max-w-sm rounded-2xl border border-white/12 bg-[var(--bg-surface)] p-6 shadow-2xl"
        >
          <div className="flex items-center gap-2 text-[var(--positive)]">
            <KeyRound className="h-5 w-5" aria-hidden="true" />
            <h1 className="text-lg font-bold text-[var(--text-primary)]">Gasti Personal</h1>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
            Ingresá tu clave de acceso personal para abrir el panel (o abrilo directo desde el menú
            de tu bot de Telegram).
          </p>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Si administrás tu propia instancia, es el valor configurado en{' '}
            <code className="text-[var(--text-subtle)]">DASHBOARD_TOKEN</code>.
          </p>
          <input
            ref={authInputRef}
            type="password"
            value={tokenInput}
            onChange={(e) => {
              setTokenInput(e.target.value);
              if (authError) setAuthError('');
            }}
            aria-label="Clave de acceso"
            aria-invalid={Boolean(authError)}
            aria-describedby={authError ? 'auth-error' : undefined}
            placeholder="Clave de acceso"
            className="mt-4 min-h-[44px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--filter-accent)]"
          />
          {authError && (
            <p
              id="auth-error"
              role="alert"
              className="mt-3 rounded-xl border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs leading-relaxed text-[var(--negative)]"
            >
              {authError}
            </p>
          )}
          <button
            type="submit"
            disabled={loading}
            className="mt-4 min-h-[44px] w-full rounded-xl bg-[var(--action-bg)] py-2.5 text-sm font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? 'Verificando...' : 'Entrar'}
          </button>
        </form>
      </div>
    );
  }

  const hasAccounts = Boolean(data && data.accounts.length > 0);
  const hasCreditCards = Boolean(data && data.accounts.some((a) => a.type === 'credit_card'));
  const firstProjectionMonth = data?.projection.months[0];
  const hasSavingsAccounts = Boolean(data?.accounts.some((a) => a.type === 'savings'));
  const futureHasCommitments = Boolean(
    firstProjectionMonth &&
      (firstProjectionMonth.total_committed > 0 ||
        firstProjectionMonth.recurring_usd_total_amount > 0 ||
        (firstProjectionMonth.recurring_brl_total_amount ?? 0) > 0)
  );
  const futureCovered = (data?.projection.next_month_coverage_delta ?? 0) >= 0;
  const hasAnyMovimientosFilter = Boolean(
    selectedAccount ||
      selectedCategory ||
      selectedTag ||
      cardPurchasesOnly ||
      savingsOnly ||
      txSearch.trim() ||
      txTypeFilter
  );
  const floatingFilterBarVisible = Boolean(
    hasAccounts &&
      hasAnyMovimientosFilter &&
      (activeView === 'panorama' || activeView === 'analisis')
  );
  const isAllTimeRange = dateRange.label === 'Todo el histórico';

  return (
    <div
      className={`min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] ${
        floatingFilterBarVisible
          ? 'pb-[calc(11.5rem+env(safe-area-inset-bottom))] sm:pb-24'
          : 'pb-[calc(5.5rem+env(safe-area-inset-bottom))] sm:pb-16'
      }`}
    >
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#0b0d10]/92 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 py-2 sm:px-4 sm:py-2.5">
          <button
            type="button"
            onClick={() => navigateView('panorama')}
            className="flex min-h-[44px] shrink-0 items-center gap-2 rounded-xl text-left sm:min-h-0"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/12 bg-[var(--bg-surface)] text-[var(--positive)]">
              <Wallet className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h1 className="text-lg font-bold tracking-tight text-[var(--text-primary)] sm:text-xl">
                Gasti Personal
              </h1>
              <p className="hidden text-xs text-[var(--text-muted)] md:block">
                Cuentas, tarjetas y presupuesto
              </p>
            </div>
          </button>

          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
            <div className="hidden sm:flex sm:items-center">
              {activeView === 'futuro' ? (
                <p className="inline-flex items-center gap-1.5 px-2 text-xs font-medium text-[var(--text-muted)]">
                  <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Simulador y proyección</span>
                </p>
              ) : (
                <DateRangePicker
                  value={dateRange}
                  onChange={(next) => {
                    setDateRange(next);
                    if (next.mode === 'months') {
                      setStatementMonth(next.from.slice(0, 7));
                    }
                  }}
                />
              )}
            </div>

            <button
              type="button"
              onClick={() => void loadData(dateRange, statementMonth)}
              aria-label="Actualizar datos"
              title="Actualizar"
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[var(--bg-surface)] text-[var(--text-subtle)] transition hover:border-white/20 hover:bg-[var(--bg-surface-elevated)] sm:min-h-[38px] sm:min-w-[38px]"
            >
              <RefreshCw
                className={`h-4 w-4 ${loading ? 'animate-spin text-[var(--filter-ink)]' : ''}`}
              />
            </button>

            <button
              type="button"
              onClick={() => setHelpOpen(true)}
              aria-label="Ayuda y atajos"
              title="Ayuda y atajos (?)"
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[var(--bg-surface)] text-[var(--text-secondary)] transition hover:border-white/20 hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)] sm:min-h-[38px] sm:min-w-[38px]"
            >
              <CircleHelp className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => openSettingsModal('accounts')}
              aria-label="Configurar cuentas, tarjetas, categorías y etiquetas"
              title="Configurar espacio"
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-[var(--bg-surface)] px-2 text-xs font-medium text-[var(--text-primary)] transition hover:border-white/20 hover:bg-[var(--bg-surface-elevated)] sm:min-h-[38px] sm:min-w-[38px] sm:px-3"
            >
              <Settings className="h-4 w-4" />
              <span className="hidden md:inline">Configurar</span>
            </button>

            <button
              type="button"
              disabled={!hasAccounts}
              title={
                !hasAccounts
                  ? 'Creá al menos una cuenta primero'
                  : 'Pegar o subir varias capturas para sumarlas en 1 movimiento'
              }
              onClick={() => {
                setEditingTx(null);
                setRealizingPlanned(null);
                setModalInitialMode('capture');
                setModalOpen(true);
              }}
              className="hidden min-h-[38px] shrink-0 items-center gap-1.5 rounded-xl border border-white/12 bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition hover:border-white/25 hover:bg-[var(--bg-surface-elevated)] disabled:cursor-not-allowed disabled:opacity-40 sm:inline-flex"
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--filter-ink)]" aria-hidden="true" />
              <span className="hidden lg:inline">Sumar capturas</span>
            </button>

            <button
              type="button"
              disabled={!hasAccounts}
              title={
                !hasAccounts
                  ? 'Creá al menos una cuenta primero'
                  : 'Registrar nuevo movimiento (tecla N)'
              }
              onClick={() => {
                setEditingTx(null);
                setRealizingPlanned(null);
                setModalInitialMode('manual');
                setModalOpen(true);
              }}
              className="hidden min-h-[38px] shrink-0 items-center gap-1.5 rounded-xl bg-[var(--action-bg)] px-3.5 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)] disabled:cursor-not-allowed disabled:opacity-40 sm:inline-flex"
            >
              <Plus className="h-4 w-4" />
              Nuevo
            </button>
          </div>
        </div>

        <div className="border-t border-white/6 px-3 py-1.5 sm:hidden">
          {activeView === 'futuro' ? (
            <p className="inline-flex min-h-[36px] items-center gap-1.5 text-xs font-medium text-[var(--text-muted)]">
              <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Simulador y proyección</span>
            </p>
          ) : (
            <DateRangePicker
              value={dateRange}
              onChange={(next) => {
                setDateRange(next);
                if (next.mode === 'months') {
                  setStatementMonth(next.from.slice(0, 7));
                }
              }}
            />
          )}
        </div>

        {hasAccounts && (
          <nav
            aria-label="Vistas del tablero"
            className="hidden border-t border-white/6 bg-[#0b0d10]/95 sm:block"
          >
            <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-1.5">
              <div className="flex items-center gap-1">
                {DASHBOARD_VIEWS.map((view, idx) => {
                  const Icon = view.icon;
                  const active = activeView === view.id;
                  return (
                    <button
                      key={view.id}
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      title={`${view.label} (tecla ${idx + 1})`}
                      onClick={() => navigateView(view.id)}
                      className={`inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition ${
                        active
                          ? 'bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] ring-1 ring-white/12'
                          : 'text-[var(--text-secondary)] hover:bg-white/[0.05] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <Icon
                        className={`h-3.5 w-3.5 ${active ? 'text-[var(--filter-ink)]' : 'text-[var(--text-muted)]'}`}
                        aria-hidden="true"
                      />
                      <span>{view.label}</span>
                      {view.id === 'movimientos' && data && (
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-xs tabular-nums ${
                            hasAnyMovimientosFilter
                              ? 'bg-[var(--filter-surface)] font-medium text-[var(--filter-ink)]'
                              : 'bg-white/[0.06] text-[var(--text-secondary)]'
                          }`}
                        >
                          {hasAnyMovimientosFilter ? navMovimientosCount : data.transactions.length}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              {loading && (
                <span className="shrink-0 text-xs text-[var(--text-secondary)]" aria-live="polite">
                  Actualizando...
                </span>
              )}
            </div>
          </nav>
        )}
      </header>

      <main className="mx-auto mt-4 max-w-6xl space-y-5 px-3 sm:mt-5 sm:px-4">
        {error && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-400/35 bg-rose-400/10 px-4 py-3 text-xs text-rose-200"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void loadData(dateRange, statementMonth)}
              className="min-h-[34px] rounded-xl border border-rose-300/30 bg-rose-950/60 px-3 py-1 text-xs font-semibold text-white hover:bg-rose-900/70"
            >
              Reintentar
            </button>
          </div>
        )}

        {data ? (
          <div className={`space-y-5 transition-opacity ${loading ? 'opacity-75' : 'opacity-100'}`}>
            {data.overdueStatements.length > 0 && (
              <section
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-400/40 bg-rose-400/10 px-4 py-2.5 text-xs text-rose-100"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-[#f87171]" aria-hidden="true" />
                  <span className="font-semibold text-rose-100">
                    {data.overdueStatements.length === 1
                      ? 'Resumen vencido sin pagar:'
                      : `${data.overdueStatements.length} resúmenes vencidos sin pagar:`}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {data.overdueStatements.map((alert) => {
                      const remaining = alert.remaining_due ?? alert.total_due;
                      const isPartial = alert.status === 'partial';
                      return (
                        <button
                          key={`${alert.account_id}:${alert.statement_month}`}
                          type="button"
                          onClick={() => jumpToCardStatements(alert.statement_month)}
                          className="inline-flex min-h-[34px] flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-xl border border-rose-300/30 bg-[#1a0e12] px-3 py-1.5 text-left text-xs font-medium text-[#f3f5f8] transition hover:border-rose-300/60 hover:bg-[#241318]"
                        >
                          <span>
                            {alert.account_name} · {formatMonthEs(alert.statement_month)} (venció{' '}
                            {formatShortDateEs(alert.due_date)} ·{' '}
                            {isPartial ? 'parcial · resta ' : ''}
                            {formatMoney(remaining, alert.currency)})
                          </span>
                          <span className="whitespace-nowrap font-semibold text-[#f87171]">
                            Ir al resumen →
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </section>
            )}

            {!hasAccounts ? (
              <section className="rounded-2xl border border-white/12 bg-[#111419] p-5 sm:p-6">
                <div className="max-w-2xl space-y-2">
                  <h2 className="text-base font-bold text-[#f3f5f8]">
                    Empezá configurando tus cuentas y tarjetas
                  </h2>
                  <p className="text-xs leading-relaxed text-[#a1a9b8]">
                    Tu espacio arranca limpio con categorías y etiquetas base listas para usar. Creá tu cuenta principal para empezar a registrar movimientos desde aquí o por Telegram.
                  </p>
                </div>

                <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="flex flex-col justify-between rounded-2xl border border-white/10 bg-[#0e1116] p-4">
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#34d399]">Paso 1</span>
                        <Wallet className="h-4 w-4 text-[#34d399]" aria-hidden="true" />
                      </div>
                      <h3 className="mt-1.5 text-sm font-semibold text-[#f3f5f8]">
                        Creá una cuenta líquida
                      </h3>
                      <p className="mt-1 text-xs text-[#8b95a7]">
                        Billetera, banco, efectivo o reservas en ARS, USD o BRL.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => openCreateAccountModal('wallet')}
                      className="mt-4 inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--action-bg)] px-3 py-2 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)]"
                    >
                      <Plus className="h-4 w-4" />
                      Crear primera cuenta
                    </button>
                  </div>

                  <div className="flex flex-col justify-between rounded-2xl border border-white/10 bg-[#0e1116] p-4">
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#a1a9b8]">Paso 2 (opc.)</span>
                        <CreditCard className="h-4 w-4 text-[#a1a9b8]" aria-hidden="true" />
                      </div>
                      <h3 className="mt-1.5 text-sm font-semibold text-[#f3f5f8]">
                        Sumá tus tarjetas
                      </h3>
                      <p className="mt-1 text-xs text-[#8b95a7]">
                        Configurá cierre y vencimiento para seguir cuotas y resúmenes.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => openCreateAccountModal('credit_card')}
                      className="mt-4 inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-xl border border-white/12 bg-[#171b22] px-3 py-2 text-xs font-semibold text-[#f3f5f8] transition hover:bg-white/10"
                    >
                      <CreditCard className="h-4 w-4" />
                      Agregar tarjeta
                    </button>
                  </div>

                  <div className="flex flex-col justify-between rounded-2xl border border-white/10 bg-[#0e1116] p-4">
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#a1a9b8]">Paso 3 (opc.)</span>
                        <MessageSquareText className="h-4 w-4 text-[#a1a9b8]" aria-hidden="true" />
                      </div>
                      <h3 className="mt-1.5 text-sm font-semibold text-[#f3f5f8]">
                        Personalizá o usá el bot
                      </h3>
                      <p className="mt-1 text-xs text-[#8b95a7]">
                        En Telegram podés decir:{' '}
                        <span className="italic text-[#d3dae6]">
                          “Creá mi cuenta principal Banco en ARS”
                        </span>
                        .
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => openSettingsModal('categories')}
                      className="mt-4 inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-xl border border-white/12 bg-[#111419] px-3 py-2 text-xs font-medium text-[#d3dae6] transition hover:bg-white/8"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      Ver categorías y etiquetas
                    </button>
                  </div>
                </div>
              </section>
            ) : activeView === 'panorama' ? (
              <>
                <CurrentStatusBar
                  accounts={data.accounts}
                  thirdPartyPending={data.summary.third_party_pending}
                  onInspectThirdParty={
                    data.summary.third_party_by_person.length > 0
                      ? jumpToThirdPartyBreakdown
                      : undefined
                  }
                />

                <SummaryCards
                  summary={data.summary}
                  periodLabel={dateRange.label}
                  fx={data.fx}
                  activeFlowFilter={activeSummaryFlowFilter}
                  onToggleFlowFilter={handleToggleSummaryFlowFilter}
                  onOpenFxSettings={() => openSettingsModal('fx')}
                />

                <AccountsGrid
                  accounts={data.accounts}
                  selectedAccount={selectedAccount}
                  onSelectAccount={handleSelectAccount}
                  onCreateAccount={() => openCreateAccountModal('wallet')}
                  onEditAccount={(acc) => openEditAccountModal(acc)}
                  onReconcileBalance={(id, realBalance) =>
                    runAction(
                      async () => {
                        await reconcileAccount(id, realBalance);
                        await loadData(dateRange, statementMonth);
                        showToast('Saldo conciliado');
                      },
                      'No se pudo conciliar el saldo',
                      { rethrow: true }
                    )
                  }
                />

                {hasCreditCards || data.cardStatements.length > 0 ? (
                  <CreditCardsSection
                    statementMonth={statementMonth}
                    onChangeStatementMonth={setStatementMonth}
                    statements={data.cardStatements}
                    accounts={data.accounts}
                    categories={data.categories}
                    transactions={data.transactions}
                    referencedTransactions={data.referencedTransactions ?? []}
                    defaultPayDate={data.today ?? todayStr()}
                    selectedAccount={selectedAccount}
                    onSelectAccount={handleSelectAccount}
                    onCreateCard={() => openCreateAccountModal('credit_card')}
                    onEditCard={(acc) => openEditAccountModal(acc)}
                    onEditTransaction={(tx) => {
                      setEditingTx(tx);
                      setModalOpen(true);
                    }}
                    onAddSubscription={(cardId) => openCreateRecurringModal(cardId)}
                    onPayStatement={async (cardId, payload) => {
                      try {
                        await payCardStatement(cardId, payload);
                      } catch (err) {
                        if (err instanceof UnauthorizedError) setNeedsAuth(true);
                        throw err;
                      }
                      await loadData(dateRange, statementMonth);
                      showToast('Pago de resumen registrado');
                    }}
                    onPostRecurringToCard={(payload) =>
                      runAction(
                        async () => {
                          await createTransaction({
                            type: 'expense',
                            amount: payload.amount,
                            currency: payload.currency,
                            account_id: payload.account_id,
                            category_id: payload.category_id,
                            description: payload.description,
                            occurred_at: payload.occurred_at,
                            statement_month: payload.statement_month,
                          });
                          await loadData(dateRange, statementMonth);
                          showToast('Suscripción cargada al resumen');
                        },
                        'No se pudo cargar la suscripción en la tarjeta',
                        { rethrow: true }
                      )
                    }
                  />
                ) : (
                  <section id="credit-cards-section" className="scroll-mt-24">
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-white/12 bg-[#0e1116] px-4 py-3">
                      <div>
                        <h2 className="text-sm font-semibold text-[#f3f5f8]">Tarjetas de crédito</h2>
                        <p className="text-xs text-[#8b95a7]">
                          Agregá una tarjeta para controlar cierres, vencimientos y cuotas.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => openCreateAccountModal('credit_card')}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-white/12 bg-[#111419] px-3 py-1.5 text-xs font-medium text-[#f3f5f8] transition hover:bg-[#171b22]"
                      >
                        <Plus className="h-3.5 w-3.5 text-[#34d399]" />
                        Nueva tarjeta
                      </button>
                    </div>
                  </section>
                )}

                <section
                  aria-label="Accesos directos a otras vistas"
                  className="grid grid-cols-1 gap-3 sm:grid-cols-2"
                >
                  <button
                    type="button"
                    onClick={() => navigateView('movimientos')}
                    className="group flex min-h-[68px] items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[var(--bg-surface)] px-4 py-3 text-left transition hover:border-white/22 hover:bg-[var(--bg-surface-elevated)]"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)]">
                        <Receipt className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[var(--text-primary)]">
                          Movimientos
                        </p>
                        <p className="mt-0.5 truncate text-xs text-[var(--text-secondary)] tabular-nums">
                          {hasAnyMovimientosFilter
                            ? `${navMovimientosCount} coinciden con tus filtros`
                            : `${data.transactions.length} en ${dateRange.label}`}
                        </p>
                      </div>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-[var(--text-subtle)] transition group-hover:text-[var(--text-primary)]">
                      Ver todos
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => navigateView('futuro')}
                    className="group flex min-h-[68px] items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[var(--bg-surface)] px-4 py-3 text-left transition hover:border-white/22 hover:bg-[var(--bg-surface-elevated)]"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)]">
                        <CalendarClock className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-semibold text-[var(--text-primary)]">
                            Proyección y fijos
                          </p>
                          {hasSavingsAccounts && futureHasCommitments && (
                            <span
                              className={`rounded-full border px-2 py-0.5 text-xs font-medium ${
                                futureCovered
                                  ? 'border-emerald-400/35 bg-emerald-400/12 text-[var(--positive)]'
                                  : 'border-amber-400/35 bg-amber-400/12 text-[var(--warning)]'
                              }`}
                            >
                              {futureCovered ? 'Cubierto' : 'Falta reservar'}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-xs text-[var(--text-secondary)] tabular-nums">
                          {firstProjectionMonth
                            ? `${formatMonthEs(firstProjectionMonth.month)}: ${formatMoney(firstProjectionMonth.total_committed)} comprometidos`
                            : 'Próximos 3 meses y suscripciones'}
                        </p>
                      </div>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-[var(--text-subtle)] transition group-hover:text-[var(--text-primary)]">
                      Abrir Futuro
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                  </button>
                </section>
              </>
            ) : activeView === 'movimientos' ? (
              <TransactionList
                transactions={data.transactions}
                paidStatementItems={data.summary.paid_statement_items ?? []}
                referencedTransactions={data.referencedTransactions ?? []}
                hasMore={data.hasMore}
                accounts={data.accounts}
                categories={data.categories}
                tags={data.tags}
                plannedItems={data.plannedItems ?? []}
                groupByPlanCategory={groupByPlanCategory}
                onToggleGroupByPlanCategory={setGroupByPlanCategory}
                selectedAccount={selectedAccount}
                onSelectAccount={handleSelectAccount}
                selectedCategory={selectedCategory}
                onSelectCategory={setSelectedCategory}
                selectedTag={selectedTag}
                onSelectTag={setSelectedTag}
                cardPurchasesOnly={cardPurchasesOnly}
                onToggleCardPurchasesOnly={handleToggleCardPurchasesOnly}
                savingsOnly={savingsOnly}
                onToggleSavingsOnly={handleToggleSavingsOnly}
                search={txSearch}
                onSearchChange={setTxSearch}
                typeFilter={txTypeFilter}
                onTypeFilterChange={setTxTypeFilter}
                sortBy={txSortBy}
                onSortByChange={setTxSortBy}
                showFilters={txShowFilters}
                onToggleShowFilters={() => setTxShowFilters((prev) => !prev)}
                paidItemsOpen={txPaidItemsOpen}
                onTogglePaidItemsOpen={() => setTxPaidItemsOpen((prev) => !prev)}
                periodLabel={dateRange.label}
                isAllTimeRange={isAllTimeRange}
                onExpandAllTime={() => {
                  setDateRange(getAllTimeRange());
                  showToast('Mostrando todo el histórico', 'info');
                }}
                searchInputRef={searchInputRef}
                onExportCsv={() =>
                  void runAction(async () => {
                    await downloadCsv(dateRange.from, dateRange.to);
                    showToast('CSV exportado');
                  }, 'No se pudo exportar el CSV')
                }
                onEdit={(tx) => {
                  setRealizingPlanned(null);
                  setEditingTx(tx);
                  setModalOpen(true);
                }}
                onDelete={(id) =>
                  runAction(
                    async () => {
                      await deleteTransaction(id);
                      await loadData(dateRange, statementMonth);
                      showToast('Movimiento eliminado');
                    },
                    'No se pudo eliminar el movimiento',
                    { rethrow: true }
                  )
                }
              />
            ) : activeView === 'analisis' ? (
              <section id="analytics-section" className="space-y-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-sm font-semibold text-[#f3f5f8]">
                    Análisis · <span className="font-medium text-[#a1a9b8]">{dateRange.label}</span>
                  </h2>
                  <span className="text-xs text-[#8b95a7]">
                    Tocá una categoría o etiqueta para cruzar con Movimientos
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <CategoryChart
                    data={data.summary.by_category}
                    rawData={data.summary.by_category_raw}
                    groupByPlan={groupByPlanCategory}
                    onToggleGroupByPlan={setGroupByPlanCategory}
                    selectedCategory={selectedCategory}
                    onSelectCategory={setSelectedCategory}
                    fx={data.fx}
                    expenseFxArs={data.summary.expense_fx_ars ?? 0}
                    onOpenFxSettings={() => openSettingsModal('fx')}
                  />
                  <MonthlyChart data={data.monthlyHistory} onSelectMonth={selectMonthFromChart} />
                </div>

                <TagsPanel
                  byTag={data.summary.by_tag}
                  thirdPartyByPerson={data.summary.third_party_by_person}
                  selectedTagId={selectedTag}
                  onSelectTag={setSelectedTag}
                  onSelectThirdParty={inspectThirdPartyMovements}
                />
              </section>
            ) : (
              <section id="future-section" className="space-y-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-sm font-semibold text-[#f3f5f8]">
                    Proyección y simulador de liquidez
                  </h2>
                  <span className="text-xs text-[#8b95a7]">
                    Simulá ingresos futuros, presupuestos y compromisos sin alterar tus saldos reales
                  </span>
                </div>

                <LiquidityPlannerCard
                  today={data.today ?? todayStr()}
                  accounts={data.accounts}
                  categories={data.categories}
                  recurringItems={data.recurringItems}
                  plannedItems={data.plannedItems ?? []}
                  plannerContext={data.plannerContext}
                  fx={data.fx}
                  refreshVersion={dataRefreshVersion}
                  onAddPlanned={() => {
                    setEditingPlanned(null);
                    setPlannedModalOpen(true);
                  }}
                  onEditPlanned={(item) => {
                    setEditingPlanned(item);
                    setPlannedModalOpen(true);
                  }}
                  onEditTransaction={(tx) => {
                    setRealizingPlanned(null);
                    setEditingTx(tx);
                    setModalOpen(true);
                  }}
                  onTogglePlannedEnabled={async (item, nextEnabled) => {
                    await runAction(
                      async () => {
                        await updatePlannedItem(item.id, { enabled: nextEnabled });
                        await loadData(dateRange, statementMonth);
                      },
                      'No se pudo actualizar el escenario',
                      { rethrow: true }
                    );
                  }}
                  onTogglePlannedStatus={async (item, nextStatus) => {
                    await runAction(
                      async () => {
                        await updatePlannedItem(item.id, { status: nextStatus });
                        await loadData(dateRange, statementMonth);
                        showToast(
                          nextStatus === 'completed'
                            ? 'Ítem marcado como completado'
                            : 'Ítem devuelto al plan'
                        );
                      },
                      'No se pudo actualizar el estado del ítem',
                      { rethrow: true }
                    );
                  }}
                  onRealizePlanned={(item, suggestedAmount) => {
                    setEditingTx(null);
                    setRealizingPlanned({ item, suggestedAmount });
                    setModalInitialMode('manual');
                    setModalOpen(true);
                  }}
                  onDeletePlanned={(item) => {
                    setDeletePlannedError('');
                    setPendingDeletePlanned(item);
                  }}
                  onOpenFxSettings={() => openSettingsModal('fx')}
                />

                <FutureProjectionCard
                  projection={data.projection}
                  recurringItems={data.recurringItems}
                  accounts={data.accounts}
                  fx={data.fx}
                  showFooterActions={false}
                  onAddRecurring={() => openCreateRecurringModal()}
                  onManageRecurring={() => openSettingsModal('recurring')}
                  onOpenFxSettings={() => openSettingsModal('fx')}
                />

                <div className="rounded-2xl border border-white/10 bg-[var(--bg-surface)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                        Fijos y suscripciones ({data.recurringItems.length})
                      </h3>
                      <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                        Gastos fijos, suscripciones e ingresos mensuales (ej. sueldo) incluidos en la proyección.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={data.accounts.length === 0}
                      onClick={() => openCreateRecurringModal()}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[var(--action-bg)] px-3.5 py-1.5 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Agregar fijo
                    </button>
                  </div>

                  {data.recurringItems.length === 0 ? (
                    <p className="mt-3 rounded-xl border border-dashed border-white/12 bg-[var(--bg-surface-subtle)] p-4 text-center text-xs text-[var(--text-muted)]">
                      Todavía no cargaste fijos ni suscripciones. Sumá servicios, suscripciones o tu sueldo mensual para proyectar tus próximos meses.
                    </p>
                  ) : (
                    <div className="mt-3 divide-y divide-white/8">
                      {data.recurringItems.map((item) => {
                        const acc = accById.get(item.account_id);
                        const isRecIncome = item.type === 'income';
                        const arsEq =
                          item.currency !== 'ARS'
                            ? formatFxEquivalent(item.amount, item.currency, data.fx)
                            : null;
                        return (
                          <div
                            key={item.id}
                            className="flex items-center justify-between gap-3 py-2.5 text-xs first:pt-1 last:pb-1"
                          >
                            <div
                              className={`min-w-0 ${
                                item.active === 1
                                  ? 'text-[var(--text-primary)]'
                                  : 'text-[var(--text-muted)] line-through'
                              }`}
                            >
                              <div className="flex flex-wrap items-center gap-1.5">
                                <p className="truncate font-medium">{item.name}</p>
                                {isRecIncome && (
                                  <span className="rounded-md border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.2 text-[11px] font-medium text-[#34d399]">
                                    Ingreso fijo
                                  </span>
                                )}
                              </div>
                              <p className="mt-0.5 text-[var(--text-muted)]">
                                {acc?.name ?? item.account_id}
                                {item.start_month ? ` · desde ${formatMonthEs(item.start_month)}` : ''}
                                {item.day_of_month ? ` · día ${item.day_of_month}` : ''}
                                {item.active === 0 ? ' · pausado' : ''}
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
                                  <span className="ml-1.5 text-[var(--text-muted)]">({arsEq})</span>
                                )}
                              </span>
                              <button
                                type="button"
                                onClick={() => openEditRecurringModal(item)}
                                aria-label={`Editar ${item.name}`}
                                title="Editar"
                                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[36px] sm:min-w-[36px]"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label={
                                  item.active === 1 ? `Pausar ${item.name}` : `Activar ${item.name}`
                                }
                                title={item.active === 1 ? 'Pausar' : 'Activar'}
                                onClick={() =>
                                  void runAction(async () => {
                                    const nextActive = item.active === 1 ? 0 : 1;
                                    await updateRecurringItem(item.id, { active: nextActive });
                                    await loadData(dateRange, statementMonth);
                                    showToast(
                                      nextActive === 1 ? 'Gasto fijo activado' : 'Gasto fijo pausado'
                                    );
                                  }, 'No se pudo actualizar el gasto fijo')
                                }
                                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[36px] sm:min-w-[36px]"
                              >
                                {item.active === 1 ? (
                                  <Pause className="h-3.5 w-3.5" />
                                ) : (
                                  <Play className="h-3.5 w-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                aria-label={`Eliminar ${item.name}`}
                                title="Eliminar"
                                onClick={() => {
                                  setDeleteRecurringError('');
                                  setPendingDeleteRecurring(item);
                                }}
                                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-rose-400/15 hover:text-[var(--negative)] sm:min-h-[36px] sm:min-w-[36px]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </section>
            )}
          </div>
        ) : loading ? (
          <DashboardSkeleton />
        ) : (
          <div className="rounded-2xl border border-white/10 bg-[#111419] p-8 text-center">
            <p className="text-sm font-medium text-[#f3f5f8]">
              No se pudieron cargar tus datos financieros.
            </p>
            <p className="mt-1 text-xs text-[#8b95a7]">
              Verificá tu conexión o intentá nuevamente.
            </p>
            <button
              type="button"
              onClick={() => void loadData(dateRange, statementMonth)}
              className="mt-4 inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--action-bg)] px-4 py-2 text-xs font-semibold text-[var(--action-ink)] hover:bg-[var(--action-bg-hover)]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Reintentar
            </button>
          </div>
        )}
      </main>

      {floatingFilterBarVisible && (
        <div
          role="region"
          aria-label="Filtro activo"
          className="fixed inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--filter-border)] bg-[#0f1722]/96 px-3.5 py-2.5 text-xs shadow-2xl backdrop-blur-md sm:inset-x-auto sm:bottom-5 sm:left-1/2 sm:w-[calc(100%-2rem)] sm:max-w-2xl sm:-translate-x-1/2 sm:px-4"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-semibold text-[var(--filter-ink)]">Filtro activo:</span>
            <span className="truncate font-medium text-[var(--text-primary)]">
              {activeFilterSummary.join(' · ')}
            </span>
            <span className="text-[var(--text-secondary)] tabular-nums">
              ({navMovimientosCount} {navMovimientosCount === 1 ? 'movimiento' : 'movimientos'})
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={clearCrossFilters}
              className="min-h-[34px] rounded-lg px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition hover:bg-white/8 hover:text-[var(--text-primary)]"
            >
              Limpiar
            </button>
            <button
              type="button"
              onClick={() => navigateView('movimientos')}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[var(--action-bg)] px-3 py-1 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)]"
            >
              Ver en Movimientos
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {hasAccounts && (
        <nav
          aria-label="Navegación móvil"
          className="fixed inset-x-0 bottom-0 z-30 flex items-center justify-between gap-1.5 border-t border-white/10 bg-[#0b0d10]/96 px-2 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] backdrop-blur-md sm:hidden"
        >
          <div className="grid min-w-0 flex-1 grid-cols-4 gap-0.5">
            {DASHBOARD_VIEWS.map((view) => {
              const Icon = view.icon;
              const active = activeView === view.id;
              return (
                <button
                  key={view.id}
                  type="button"
                  aria-label={view.label}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => navigateView(view.id)}
                  className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-xs font-medium transition ${
                    active
                      ? 'bg-[var(--bg-surface-elevated)] text-[var(--filter-ink)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{view.mobileLabel}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => {
              setEditingTx(null);
              setRealizingPlanned(null);
              setModalInitialMode('manual');
              setModalOpen(true);
            }}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-xl bg-[var(--action-bg)] px-3 py-2 text-xs font-semibold text-[var(--action-ink)] shadow-lg transition hover:bg-[var(--action-bg-hover)]"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Nuevo
          </button>
        </nav>
      )}

      <Toast
        toast={toast}
        elevated={floatingFilterBarVisible}
        onDismiss={() => setToast(null)}
      />

      <HelpModal open={helpOpen} onClose={() => setHelpOpen(false)} />

      <ConfirmDialog
        open={Boolean(pendingDeleteRecurring)}
        title="Eliminar gasto fijo"
        message={
          pendingDeleteRecurring
            ? `¿Eliminar "${pendingDeleteRecurring.name}"? Los pagos ya registrados en el historial no se borran.`
            : ''
        }
        confirmLabel="Eliminar"
        busy={deletingRecurring}
        error={deleteRecurringError}
        onCancel={() => {
          setDeleteRecurringError('');
          setPendingDeleteRecurring(null);
        }}
        onConfirm={async () => {
          if (!pendingDeleteRecurring || deletingRecurring) return;
          setDeletingRecurring(true);
          setDeleteRecurringError('');
          try {
            await runAction(
              async () => {
                await deleteRecurringItem(pendingDeleteRecurring.id);
                await loadData(dateRange, statementMonth);
                showToast('Gasto fijo eliminado');
              },
              'No se pudo eliminar el gasto fijo',
              { rethrow: true }
            );
            setPendingDeleteRecurring(null);
          } catch (err) {
            setDeleteRecurringError(
              err instanceof Error ? err.message : 'No se pudo eliminar el gasto fijo'
            );
          } finally {
            setDeletingRecurring(false);
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(pendingDeletePlanned)}
        title="Eliminar ítem del plan"
        message={
          pendingDeletePlanned
            ? (() => {
                const cnt =
                  data?.plannerContext?.planned_linked_totals?.[pendingDeletePlanned.id]?.count ?? 0;
                return cnt > 0
                  ? `¿Eliminar "${pendingDeletePlanned.name}"? Tiene ${cnt} ${
                      cnt === 1 ? 'movimiento asociado' : 'movimientos asociados'
                    }: tus movimientos se conservan intactos, pero perderán su agrupación en Análisis. Si el plan terminó, conviene cerrarlo con ✓.`
                  : `¿Eliminar "${pendingDeletePlanned.name}" del planificador? No afecta tus movimientos reales.`;
              })()
            : ''
        }
        confirmLabel="Eliminar"
        busy={deletingPlanned}
        error={deletePlannedError}
        onCancel={() => {
          setDeletePlannedError('');
          setPendingDeletePlanned(null);
        }}
        onConfirm={async () => {
          if (!pendingDeletePlanned || deletingPlanned) return;
          setDeletingPlanned(true);
          setDeletePlannedError('');
          try {
            await runAction(
              async () => {
                await deletePlannedItem(pendingDeletePlanned.id);
                await loadData(dateRange, statementMonth);
                showToast('Ítem eliminado del plan');
              },
              'No se pudo eliminar el ítem del plan',
              { rethrow: true }
            );
            setPendingDeletePlanned(null);
          } catch (err) {
            setDeletePlannedError(
              err instanceof Error ? err.message : 'No se pudo eliminar el ítem del plan'
            );
          } finally {
            setDeletingPlanned(false);
          }
        }}
      />

      {data && (
        <TransactionModal
          open={modalOpen}
          editing={editingTx}
          prefill={
            realizingPlanned
              ? ({
                  type: realizingPlanned.item.type,
                  amount: realizingPlanned.suggestedAmount ?? realizingPlanned.item.amount,
                  currency: realizingPlanned.item.currency,
                  account_id: realizingPlanned.item.account_id,
                  category_id: realizingPlanned.item.category_id,
                  description: realizingPlanned.item.name,
                  occurred_at:
                    realizingPlanned.item.target_date &&
                    realizingPlanned.item.target_date <= (data.today ?? todayStr())
                      ? realizingPlanned.item.target_date
                      : data.today ?? todayStr(),
                  planned_item_id: realizingPlanned.item.id,
                  defaultClosePlan: realizingPlanned.item.type === 'income',
                } satisfies TransactionModalPrefill)
              : null
          }
          initialMode={modalInitialMode}
          accounts={data.accounts}
          categories={data.categories}
          tags={data.tags}
          plannedItems={data.plannedItems ?? []}
          knownThirdParties={knownThirdParties}
          defaultDate={data.today ?? todayStr()}
          onClose={() => {
            setModalOpen(false);
            setRealizingPlanned(null);
          }}
          onCreateTag={async (name) => {
            try {
              const res = await createTag(name);
              await loadData(dateRange, statementMonth);
              showToast(`Etiqueta #${res.tag.name} creada`);
              return res.tag;
            } catch (err) {
              if (err instanceof UnauthorizedError) setNeedsAuth(true);
              throw err;
            }
          }}
          onSubmit={async (payload) => {
            const { id, close_plan, ...txPayload } = payload;
            const isEdit = Boolean(id);
            const shouldRealizeClose = Boolean(!isEdit && txPayload.planned_item_id && close_plan);
            try {
              if (id) {
                await updateTransaction(id, txPayload);
              } else if (shouldRealizeClose && txPayload.planned_item_id) {
                await realizePlannedItem(txPayload.planned_item_id, {
                  account_id: txPayload.account_id,
                  amount: txPayload.amount,
                  currency: txPayload.currency,
                  category_id: txPayload.category_id ?? null,
                  description: txPayload.description,
                  occurred_at: txPayload.occurred_at,
                  budget_month: txPayload.budget_month ?? null,
                  statement_month: txPayload.statement_month ?? null,
                  installments_total: txPayload.installments_total ?? null,
                  first_installment_month: txPayload.first_installment_month ?? null,
                  tags: txPayload.tags,
                  close_plan: true,
                });
              } else {
                await createTransaction(txPayload);
              }
            } catch (err) {
              if (err instanceof UnauthorizedError) setNeedsAuth(true);
              throw err;
            }
            setModalOpen(false);
            setRealizingPlanned(null);
            await loadData(dateRange, statementMonth);
            showToast(
              isEdit
                ? 'Movimiento actualizado'
                : shouldRealizeClose
                  ? 'Movimiento registrado y plan cerrado'
                  : txPayload.planned_item_id
                    ? 'Movimiento registrado y asociado al plan'
                    : 'Movimiento registrado'
            );
          }}
          onSubmitShared={async (payload) => {
            const { close_plan, ...sharedPayload } = payload;
            try {
              await createSharedPurchase(sharedPayload);
              if (close_plan && sharedPayload.planned_item_id) {
                await updatePlannedItem(sharedPayload.planned_item_id, { status: 'completed' });
              }
            } catch (err) {
              if (err instanceof UnauthorizedError) setNeedsAuth(true);
              throw err;
            }
            setModalOpen(false);
            setRealizingPlanned(null);
            await loadData(dateRange, statementMonth);
            showToast(
              close_plan && sharedPayload.planned_item_id
                ? 'Compra compartida registrada y plan cerrado'
                : 'Compra compartida registrada'
            );
          }}
          onDelete={(id) =>
            runAction(
              async () => {
                await deleteTransaction(id);
                await loadData(dateRange, statementMonth);
                showToast('Movimiento eliminado');
              },
              'No se pudo eliminar el movimiento',
              { rethrow: true }
            )
          }
        />
      )}

      <AccountModal
        open={accountModalOpen}
        editing={editingAccount}
        defaultType={defaultAccountType}
        onClose={closeAccountModal}
        onCreate={async (payload) => {
          try {
            await createAccount(payload);
          } catch (err) {
            if (err instanceof UnauthorizedError) setNeedsAuth(true);
            throw err;
          }
          closeAccountModal();
          await loadData(dateRange, statementMonth);
          showToast('Cuenta creada');
        }}
        onUpdate={async (id, patch) => {
          try {
            await updateAccount(id, patch);
          } catch (err) {
            if (err instanceof UnauthorizedError) setNeedsAuth(true);
            throw err;
          }
          closeAccountModal();
          await loadData(dateRange, statementMonth);
          showToast('Cuenta actualizada');
        }}
        onDelete={async (id) => {
          try {
            await deleteAccount(id);
          } catch (err) {
            if (err instanceof UnauthorizedError) setNeedsAuth(true);
            throw err;
          }
          if (selectedAccount === id) setSelectedAccount('');
          closeAccountModal();
          await loadData(dateRange, statementMonth);
          showToast('Cuenta eliminada');
        }}
      />

      {data && (
        <SettingsModal
          open={settingsOpen}
          initialTab={settingsTab}
          onTabChange={setSettingsTab}
          accounts={data.accounts}
          categories={data.categories}
          tags={data.tags}
          recurringItems={data.recurringItems}
          fx={data.fx}
          onClose={() => setSettingsOpen(false)}
          onCreateAccount={(accType) => {
            setSettingsOpen(false);
            openCreateAccountModal(accType, 'accounts');
          }}
          onEditAccount={(acc) => {
            setSettingsOpen(false);
            openEditAccountModal(acc, 'accounts');
          }}
          onCreateCategory={(payload) =>
            runAction(
              async () => {
                await createCategory(payload);
                await loadData(dateRange, statementMonth);
                showToast('Categoría creada');
              },
              'No se pudo crear la categoría',
              { rethrow: true }
            )
          }
          onUpdateCategory={(id, patch) =>
            runAction(
              async () => {
                await updateCategory(id, patch);
                await loadData(dateRange, statementMonth);
                showToast('Categoría actualizada');
              },
              'No se pudo actualizar la categoría',
              { rethrow: true }
            )
          }
          onDeleteCategory={(id) =>
            runAction(
              async () => {
                await deleteCategory(id);
                if (selectedCategory === id) setSelectedCategory('');
                await loadData(dateRange, statementMonth);
                showToast('Categoría eliminada');
              },
              'No se pudo eliminar la categoría',
              { rethrow: true }
            )
          }
          onCreateTag={(name, color) =>
            runAction(
              async () => {
                await createTag(name, color);
                await loadData(dateRange, statementMonth);
                showToast('Etiqueta creada');
              },
              'No se pudo crear la etiqueta',
              { rethrow: true }
            )
          }
          onUpdateTag={(id, patch) =>
            runAction(
              async () => {
                await updateTag(id, patch);
                await loadData(dateRange, statementMonth);
                showToast('Etiqueta actualizada');
              },
              'No se pudo actualizar la etiqueta',
              { rethrow: true }
            )
          }
          onDeleteTag={(id) =>
            runAction(
              async () => {
                await deleteTag(id);
                if (selectedTag === id) setSelectedTag('');
                await loadData(dateRange, statementMonth);
                showToast('Etiqueta eliminada');
              },
              'No se pudo eliminar la etiqueta',
              { rethrow: true }
            )
          }
          onCreateRecurring={() => {
            setSettingsOpen(false);
            openCreateRecurringModal(undefined, 'recurring');
          }}
          onEditRecurring={(item) => {
            setSettingsOpen(false);
            openEditRecurringModal(item, 'recurring');
          }}
          onToggleRecurring={(id, active) =>
            runAction(
              async () => {
                await updateRecurringItem(id, { active });
                await loadData(dateRange, statementMonth);
                showToast(active === 1 ? 'Gasto fijo activado' : 'Gasto fijo pausado');
              },
              'No se pudo actualizar el gasto fijo',
              { rethrow: true }
            )
          }
          onDeleteRecurring={(id) =>
            runAction(
              async () => {
                await deleteRecurringItem(id);
                await loadData(dateRange, statementMonth);
                showToast('Gasto fijo eliminado');
              },
              'No se pudo eliminar el gasto fijo',
              { rethrow: true }
            )
          }
          onUpdateFxSettings={(patch) =>
            runAction(
              async () => {
                await updateFxSettings(patch);
                await loadData(dateRange, statementMonth);
                showToast(
                  patch.refresh && patch.usd_source === undefined
                    ? 'Cotizaciones actualizadas'
                    : 'Cotización guardada'
                );
              },
              'No se pudo actualizar la cotización',
              { rethrow: true }
            )
          }
          onOpenHelp={() => {
            setSettingsOpen(false);
            setHelpOpen(true);
          }}
        />
      )}

      {data && (
        <RecurringModal
          open={recurringModalOpen}
          editing={editingRecurring}
          defaultAccountId={defaultRecurringAccountId}
          defaultStartMonth={statementMonth}
          accounts={data.accounts}
          categories={data.categories}
          onClose={closeRecurringModal}
          onCreate={async (payload) => {
            try {
              await createRecurringItem(payload);
            } catch (err) {
              if (err instanceof UnauthorizedError) setNeedsAuth(true);
              throw err;
            }
            closeRecurringModal();
            await loadData(dateRange, statementMonth);
            showToast(payload.type === 'income' ? 'Ingreso fijo creado' : 'Gasto fijo creado');
          }}
          onUpdate={async (id, patch) => {
            try {
              await updateRecurringItem(id, patch);
            } catch (err) {
              if (err instanceof UnauthorizedError) setNeedsAuth(true);
              throw err;
            }
            closeRecurringModal();
            await loadData(dateRange, statementMonth);
            showToast('Registro fijo actualizado');
          }}
          onDelete={async (id) => {
            try {
              await deleteRecurringItem(id);
            } catch (err) {
              if (err instanceof UnauthorizedError) setNeedsAuth(true);
              throw err;
            }
            closeRecurringModal();
            await loadData(dateRange, statementMonth);
            showToast('Registro fijo eliminado');
          }}
        />
      )}

      {data && (
        <PlannedItemModal
          open={plannedModalOpen}
          editing={editingPlanned}
          linkedCount={
            editingPlanned
              ? data.plannerContext?.planned_linked_totals?.[editingPlanned.id]?.count ?? 0
              : 0
          }
          defaultMonth={(data.today ?? todayStr()).slice(0, 7)}
          accounts={data.accounts}
          categories={data.categories}
          fx={data.fx}
          onClose={() => {
            setPlannedModalOpen(false);
            setEditingPlanned(null);
          }}
          onCreate={async (payload) => {
            try {
              await createPlannedItem(payload);
            } catch (err) {
              if (err instanceof UnauthorizedError) setNeedsAuth(true);
              throw err;
            }
            setPlannedModalOpen(false);
            setEditingPlanned(null);
            await loadData(dateRange, statementMonth);
            showToast(
              payload.type === 'income'
                ? 'Ingreso futuro agregado al plan'
                : 'Presupuesto agregado al plan'
            );
          }}
          onUpdate={async (id, patch) => {
            try {
              await updatePlannedItem(id, patch);
            } catch (err) {
              if (err instanceof UnauthorizedError) setNeedsAuth(true);
              throw err;
            }
            setPlannedModalOpen(false);
            setEditingPlanned(null);
            await loadData(dateRange, statementMonth);
            showToast('Ítem del plan actualizado');
          }}
          onDelete={async (id) => {
            try {
              await deletePlannedItem(id);
            } catch (err) {
              if (err instanceof UnauthorizedError) setNeedsAuth(true);
              throw err;
            }
            setPlannedModalOpen(false);
            setEditingPlanned(null);
            await loadData(dateRange, statementMonth);
            showToast('Ítem eliminado del plan');
          }}
        />
      )}
    </div>
  );
}
export default App;
