import { useMemo, useState, type RefObject } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  CreditCard,
  Download,
  HandCoins,
  Pencil,
  Receipt,
  RotateCcw,
  Scale,
  Search,
  SlidersHorizontal,
  Target,
  Trash2,
  TrendingUp,
  Users,
  X,
} from 'lucide-react';
import { formatMoney } from '../api';
import {
  formatDateEs,
  formatMonthEs,
  formatTransactionAmountDisplay,
  type TransactionAmountTone,
} from '../utils/format';
import type {
  AccountWithBalance,
  Category,
  PaidStatementItem,
  PlannedItem,
  Tag,
  Transaction,
  TransactionType,
} from '../types';
import {
  filterPaidStatementItems,
  filterTransactions,
  sortTransactions,
  summarizePaidStatementSubtotals,
  type SortKey,
} from '../utils/transactionFilters';
import { ConfirmDialog } from './ConfirmDialog';

interface Props {
  transactions: Transaction[];
  paidStatementItems: PaidStatementItem[];
  referencedTransactions: Transaction[];
  hasMore?: boolean;
  accounts: AccountWithBalance[];
  categories: Category[];
  tags: Tag[];
  plannedItems?: PlannedItem[];
  groupByPlanCategory?: boolean;
  onToggleGroupByPlanCategory?: (next: boolean) => void;
  selectedAccount: string;
  onSelectAccount: (accountId: string) => void;
  selectedCategory: string;
  onSelectCategory: (categoryId: string) => void;
  selectedTag: string;
  onSelectTag: (tagId: string) => void;
  cardPurchasesOnly: boolean;
  onToggleCardPurchasesOnly: (next: boolean) => void;
  savingsOnly?: boolean;
  onToggleSavingsOnly?: (next: boolean) => void;
  search: string;
  onSearchChange: (next: string) => void;
  typeFilter: string;
  onTypeFilterChange: (next: string) => void;
  sortBy: SortKey;
  onSortByChange: (next: SortKey) => void;
  showFilters: boolean;
  onToggleShowFilters: () => void;
  paidItemsOpen: boolean;
  onTogglePaidItemsOpen: () => void;
  periodLabel?: string;
  isAllTimeRange?: boolean;
  onExpandAllTime?: () => void;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  onExportCsv?: () => void;
  onEdit: (tx: Transaction) => void;
  onDelete: (id: string) => Promise<void>;
}

const TYPE_LABELS: Record<TransactionType, string> = {
  expense: 'Gasto',
  income: 'Ingreso',
  transfer: 'Transferencia',
  investment: 'Inversión',
  third_party: 'Tercero',
  third_party_repayment: 'Reembolso',
  adjustment: 'Ajuste',
};

function TypeGlyph({ type, catIcon }: { type: TransactionType; catIcon?: string }) {
  if (catIcon && (type === 'expense' || type === 'income')) {
    return <span aria-hidden="true">{catIcon}</span>;
  }
  switch (type) {
    case 'income':
      return <ArrowUpRight className="h-4 w-4 text-[var(--positive)]" aria-hidden="true" />;
    case 'transfer':
      return <ArrowLeftRight className="h-4 w-4 text-[var(--text-secondary)]" aria-hidden="true" />;
    case 'investment':
      return <TrendingUp className="h-4 w-4 text-[var(--investment)]" aria-hidden="true" />;
    case 'third_party':
      return <Users className="h-4 w-4 text-[var(--third-party)]" aria-hidden="true" />;
    case 'third_party_repayment':
      return <HandCoins className="h-4 w-4 text-[var(--positive)]" aria-hidden="true" />;
    case 'adjustment':
      return <Scale className="h-4 w-4 text-[var(--warning)]" aria-hidden="true" />;
    default:
      return <Receipt className="h-4 w-4 text-[var(--text-secondary)]" aria-hidden="true" />;
  }
}

function amountClassForTransaction(txType: TransactionType, tone: TransactionAmountTone): string {
  if (txType === 'transfer') return 'text-[var(--text-subtle)]';
  if (txType === 'investment') return 'text-[var(--investment)]';
  if (txType === 'third_party') return 'text-[var(--third-party)]';
  switch (tone) {
    case 'positive':
      return 'text-[var(--positive)]';
    case 'negative':
      return 'text-[var(--negative)]';
    default:
      return 'text-[var(--text-primary)]';
  }
}

function accountPillProps(acc?: AccountWithBalance): {
  className: string;
  style?: React.CSSProperties;
} {
  if (!acc) return { className: 'border-white/12 bg-[#171b22] text-[#d3dae6]' };
  if (acc.type === 'credit_card') {
    return { className: 'border-white/15 bg-[#0b0d10] text-[#f3f5f8]' };
  }
  const color = acc.color || '#64748b';
  return {
    className: 'text-[#f3f5f8]',
    style: {
      borderColor: `${color}55`,
      backgroundColor: `${color}1e`,
    },
  };
}

export function TransactionList({
  transactions,
  paidStatementItems,
  referencedTransactions,
  hasMore = false,
  accounts,
  categories,
  tags,
  plannedItems = [],
  groupByPlanCategory = true,
  onToggleGroupByPlanCategory,
  selectedAccount,
  onSelectAccount,
  selectedCategory,
  onSelectCategory,
  selectedTag,
  onSelectTag,
  cardPurchasesOnly,
  onToggleCardPurchasesOnly,
  savingsOnly = false,
  onToggleSavingsOnly,
  search,
  onSearchChange,
  typeFilter,
  onTypeFilterChange,
  sortBy,
  onSortByChange,
  showFilters,
  onToggleShowFilters,
  paidItemsOpen,
  onTogglePaidItemsOpen,
  periodLabel,
  isAllTimeRange = false,
  onExpandAllTime,
  searchInputRef,
  onExportCsv,
  onEdit,
  onDelete,
}: Props) {
  const [pendingDeleteTx, setPendingDeleteTx] = useState<Transaction | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const accMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const accountCurrencyMap = useMemo(
    () => new Map(accounts.map((a) => [a.id, a.currency])),
    [accounts]
  );
  const cardAccountIds = useMemo(
    () => new Set(accounts.filter((a) => a.type === 'credit_card').map((a) => a.id)),
    [accounts]
  );
  const catMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const tagMap = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);
  const plannedMap = useMemo(() => new Map(plannedItems.map((p) => [p.id, p])), [plannedItems]);
  const planCategoryMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of plannedItems) {
      if (p.category_id) map.set(p.id, p.category_id);
    }
    return map;
  }, [plannedItems]);
  const sourceTxById = useMemo(
    () => new Map([...referencedTransactions, ...transactions].map((tx) => [tx.id, tx])),
    [referencedTransactions, transactions]
  );

  const activeDropdownFiltersCount =
    (typeFilter ? 1 : 0) +
    (selectedAccount ? 1 : 0) +
    (selectedCategory ? 1 : 0) +
    (selectedTag ? 1 : 0);

  const hasFilters = Boolean(
    search.trim() ||
      selectedAccount ||
      selectedCategory ||
      typeFilter ||
      selectedTag ||
      cardPurchasesOnly ||
      savingsOnly ||
      sortBy !== 'date_desc'
  );

  const clearAllFilters = () => {
    onSearchChange('');
    onSelectAccount('');
    onSelectCategory('');
    onTypeFilterChange('');
    onSelectTag('');
    onToggleCardPurchasesOnly(false);
    onToggleSavingsOnly?.(false);
    onSortByChange('date_desc');
  };

  const filtered = useMemo(() => {
    const base = filterTransactions(transactions, {
      cardAccountIds,
      accountCurrencyMap,
      planCategoryMap,
      groupByPlanCategory,
      cardPurchasesOnly,
      savingsOnly,
      selectedAccount,
      selectedCategory,
      typeFilter,
      selectedTag,
      search,
    });
    return sortTransactions(base, sortBy);
  }, [
    transactions,
    cardPurchasesOnly,
    savingsOnly,
    cardAccountIds,
    accountCurrencyMap,
    planCategoryMap,
    groupByPlanCategory,
    selectedAccount,
    selectedCategory,
    typeFilter,
    selectedTag,
    search,
    sortBy,
  ]);

  const filteredStatementItems = useMemo(
    () =>
      filterPaidStatementItems(paidStatementItems, {
        planCategoryMap,
        groupByPlanCategory,
        cardPurchasesOnly,
        savingsOnly,
        selectedAccount,
        selectedCategory,
        typeFilter,
        selectedTag,
        search,
      }),
    [
      paidStatementItems,
      planCategoryMap,
      groupByPlanCategory,
      cardPurchasesOnly,
      savingsOnly,
      selectedAccount,
      selectedCategory,
      typeFilter,
      selectedTag,
      search,
    ]
  );

  const statementSubtotals = useMemo(
    () => summarizePaidStatementSubtotals(filteredStatementItems),
    [filteredStatementItems]
  );

  const selectedAccountObj = selectedAccount ? accMap.get(selectedAccount) : undefined;
  const selectedCategoryObj = selectedCategory ? catMap.get(selectedCategory) : undefined;
  const selectedTagObj = selectedTag ? tagMap.get(selectedTag) : undefined;

  const confirmDelete = async () => {
    if (!pendingDeleteTx || deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await onDelete(pendingDeleteTx.id);
      setPendingDeleteTx(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'No se pudo eliminar el movimiento.');
    } finally {
      setDeleting(false);
    }
  };

  const totalVisibleCount = filtered.length + filteredStatementItems.length;

  return (
    <section
      id="transactions-section"
      className="scroll-mt-24 rounded-2xl border border-white/10 bg-[var(--bg-surface)] p-4"
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-[var(--text-primary)] tabular-nums">
              Movimientos ({totalVisibleCount})
            </h2>
            {filteredStatementItems.length > 0 && (
              <span className="rounded-full border border-white/15 bg-[var(--bg-surface-elevated)] px-2.5 py-0.5 text-xs font-medium text-[var(--text-subtle)] tabular-nums">
                incluye {filteredStatementItems.length} en resúmenes pagados
              </span>
            )}
            {cardPurchasesOnly && (
              <button
                type="button"
                onClick={() => onToggleCardPurchasesOnly(false)}
                className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-[var(--filter-border)] bg-[var(--filter-surface)] px-2.5 py-0.5 text-xs font-medium text-[var(--filter-ink)] hover:bg-sky-400/20"
              >
                <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                Solo compras con TC
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            {savingsOnly && (
              <button
                type="button"
                onClick={() => onToggleSavingsOnly?.(false)}
                className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-[var(--filter-border)] bg-[var(--filter-surface)] px-2.5 py-0.5 text-xs font-medium text-[var(--filter-ink)] hover:bg-sky-400/20"
              >
                <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" />
                Ahorro / Inversión
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            {typeFilter && (
              <button
                type="button"
                onClick={() => onTypeFilterChange('')}
                className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-[var(--filter-border)] bg-[var(--filter-surface)] px-2.5 py-0.5 text-xs font-medium text-[var(--filter-ink)] hover:bg-sky-400/20"
              >
                {TYPE_LABELS[typeFilter as TransactionType] ?? typeFilter}
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            {selectedAccount && (
              <button
                type="button"
                onClick={() => onSelectAccount('')}
                className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-[var(--filter-border)] bg-[var(--filter-surface)] px-2.5 py-0.5 text-xs font-medium text-[var(--filter-ink)] hover:bg-sky-400/20"
              >
                {selectedAccountObj?.name ?? selectedAccount}
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            {selectedCategory && (
              <button
                type="button"
                onClick={() => onSelectCategory('')}
                className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-[var(--filter-border)] bg-[var(--filter-surface)] px-2.5 py-0.5 text-xs font-medium text-[var(--filter-ink)] hover:bg-sky-400/20"
              >
                {selectedCategoryObj
                  ? `${selectedCategoryObj.icon} ${selectedCategoryObj.name}`
                  : selectedCategory}
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            {selectedCategory && planCategoryMap.size > 0 && onToggleGroupByPlanCategory && (
              <button
                type="button"
                aria-pressed={groupByPlanCategory}
                onClick={() => onToggleGroupByPlanCategory(!groupByPlanCategory)}
                title={
                  groupByPlanCategory
                    ? 'Filtrando gastos de planes según la categoría del plan · Tocá para filtrar por rubro interno'
                    : 'Filtrando por rubro interno de cada movimiento · Tocá para agrupar por categoría del plan'
                }
                className={`inline-flex min-h-[32px] items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium transition ${
                  groupByPlanCategory
                    ? 'border-[var(--filter-border)] bg-[var(--filter-surface)] text-[var(--filter-ink)]'
                    : 'border-white/12 bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] hover:border-white/25 hover:text-[var(--text-primary)]'
                }`}
              >
                <Target className="h-3 w-3" aria-hidden="true" />
                {groupByPlanCategory ? 'Planes agrupados' : 'Rubro interno'}
              </button>
            )}
            {selectedTag && (
              <button
                type="button"
                onClick={() => onSelectTag('')}
                className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-[var(--filter-border)] bg-[var(--filter-surface)] px-2.5 py-0.5 text-xs font-medium text-[var(--filter-ink)] hover:bg-sky-400/20"
              >
                #{selectedTagObj?.name ?? selectedTag}
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {hasFilters && (
              <button
                type="button"
                onClick={clearAllFilters}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/12 bg-[var(--bg-surface-subtle)] px-3 py-1 text-xs font-medium text-[var(--filter-ink)] transition hover:border-[var(--filter-border)] hover:bg-[var(--bg-surface-elevated)] sm:min-h-[34px]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Limpiar filtros
              </button>
            )}
            {onExportCsv && (
              <button
                type="button"
                onClick={onExportCsv}
                aria-label={
                  hasFilters
                    ? `Exportar todo el período${periodLabel ? ` (${periodLabel})` : ''} a CSV sin aplicar filtros`
                    : periodLabel
                      ? `Exportar movimientos de ${periodLabel} a CSV`
                      : 'Exportar movimientos del período a CSV'
                }
                title={
                  periodLabel
                    ? `Exportar todo el período (${periodLabel}) a CSV`
                    : 'Exportar todo el período a CSV'
                }
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/12 bg-[var(--bg-surface-subtle)] px-3 py-1 text-xs font-medium text-[var(--text-subtle)] transition hover:border-white/25 hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)] sm:min-h-[34px]"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {hasFilters ? 'CSV (todo el período)' : `CSV${periodLabel ? ` · ${periodLabel}` : ''}`}
                </span>
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8b95a7]"
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              aria-label="Buscar movimientos por descripción o tercero"
              placeholder="Buscar descripción o tercero... (/)"
              className={`min-h-[38px] w-full rounded-xl border border-white/10 bg-[#0b0d10] py-1.5 pl-9 text-xs text-[#f3f5f8] placeholder:text-[#8b95a7] focus:border-[var(--filter-accent)] ${
                search ? 'pr-9' : 'pr-3'
              }`}
            />
            {search && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                aria-label="Borrar búsqueda"
                title="Borrar búsqueda"
                className="absolute right-1 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-white/10 hover:text-[var(--text-primary)] sm:right-1.5 sm:h-7 sm:w-7"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <select
            value={sortBy}
            onChange={(e) => onSortByChange(e.target.value as SortKey)}
            aria-label="Ordenar movimientos"
            className="min-h-[38px] rounded-xl border border-white/10 bg-[#0b0d10] px-2.5 py-1.5 text-xs text-[#f3f5f8] focus:border-[var(--filter-accent)]"
          >
            <option value="date_desc">Orden: Fecha ↓ (reciente)</option>
            <option value="date_asc">Orden: Fecha ↑ (antigua)</option>
            <option value="amount_desc">Orden: Monto ↓ (mayor)</option>
            <option value="amount_asc">Orden: Monto ↑ (menor)</option>
          </select>

          <button
            type="button"
            aria-expanded={showFilters}
            onClick={onToggleShowFilters}
            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
              showFilters || activeDropdownFiltersCount > 0
                ? 'border-[var(--filter-border)] bg-[var(--filter-surface)] text-[var(--filter-ink)]'
                : 'border-white/10 bg-[#0b0d10] text-[#d3dae6] hover:border-white/20 hover:bg-[#171b22]'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              Filtros{activeDropdownFiltersCount > 0 ? ` (${activeDropdownFiltersCount})` : ''}
            </span>
          </button>
        </div>

        {showFilters && (
          <div className="grid grid-cols-1 gap-2 border-t border-white/8 pt-3 sm:grid-cols-2 lg:grid-cols-4">
            <select
              value={typeFilter}
              aria-label="Filtrar por tipo de movimiento"
              onChange={(e) => onTypeFilterChange(e.target.value)}
              className="min-h-[38px] rounded-xl border border-white/10 bg-[#0b0d10] px-2.5 py-1.5 text-xs text-[#f3f5f8] focus:border-[var(--filter-accent)]"
            >
              <option value="">Todos los tipos</option>
              {(Object.keys(TYPE_LABELS) as TransactionType[]).map((t) => (
                <option key={t} value={t}>
                  {TYPE_LABELS[t]}
                </option>
              ))}
            </select>

            <select
              value={selectedAccount}
              aria-label="Filtrar por cuenta"
              onChange={(e) => onSelectAccount(e.target.value)}
              className="min-h-[38px] rounded-xl border border-white/10 bg-[#0b0d10] px-2.5 py-1.5 text-xs text-[#f3f5f8] focus:border-[var(--filter-accent)]"
            >
              <option value="">Todas las cuentas</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>

            <select
              value={selectedCategory}
              aria-label="Filtrar por categoría"
              onChange={(e) => onSelectCategory(e.target.value)}
              className="min-h-[38px] rounded-xl border border-white/10 bg-[#0b0d10] px-2.5 py-1.5 text-xs text-[#f3f5f8] focus:border-[var(--filter-accent)]"
            >
              <option value="">Todas las categorías</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.icon} {c.name}
                </option>
              ))}
            </select>

            <select
              value={selectedTag}
              aria-label="Filtrar por etiqueta"
              onChange={(e) => onSelectTag(e.target.value)}
              className="min-h-[38px] rounded-xl border border-white/10 bg-[#0b0d10] px-2.5 py-1.5 text-xs text-[#f3f5f8] focus:border-[var(--filter-accent)]"
            >
              <option value="">Todas las etiquetas</option>
              {tags.map((t) => (
                <option key={t.id} value={t.id}>
                  #{t.name}
                </option>
              ))}
            </select>

            {planCategoryMap.size > 0 && onToggleGroupByPlanCategory && (
              <div className="col-span-full flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/8 bg-[#0b0d10] px-3 py-2 text-xs">
                <span className="text-[var(--text-secondary)]">
                  Al filtrar por categoría, los gastos vinculados a planes se evalúan por:
                </span>
                <button
                  type="button"
                  aria-pressed={groupByPlanCategory}
                  onClick={() => onToggleGroupByPlanCategory(!groupByPlanCategory)}
                  className={`inline-flex min-h-[30px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                    groupByPlanCategory
                      ? 'border-[var(--filter-border)] bg-[var(--filter-surface)] text-[var(--filter-ink)]'
                      : 'border-white/12 bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] hover:border-white/25 hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Target className="h-3.5 w-3.5" aria-hidden="true" />
                  {groupByPlanCategory ? 'Planes agrupados' : 'Rubro interno'}
                </button>
              </div>
            )}
          </div>
        )}

        {hasMore && (
          <p className="rounded-xl border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-xs text-[#fbbf24]">
            Mostrando los primeros 2.500 movimientos del período. Acotá el rango de fechas para ver el resto.
          </p>
        )}
      </div>

      {filtered.length === 0 && filteredStatementItems.length === 0 ? (
        <div className="py-10 text-center">
          <p className="text-sm text-[var(--text-muted)]">
            No hay movimientos para mostrar con estos filtros{periodLabel ? ` en ${periodLabel}` : ''}.
          </p>
          {hasFilters && (
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              {!isAllTimeRange && onExpandAllTime && (
                <button
                  type="button"
                  onClick={onExpandAllTime}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--action-bg)] px-3.5 py-1.5 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)] sm:min-h-[36px]"
                >
                  Buscar en todo el histórico
                </button>
              )}
              <button
                type="button"
                onClick={clearAllFilters}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/12 bg-[var(--bg-surface-subtle)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition hover:border-white/25 hover:bg-[var(--bg-surface-elevated)] sm:min-h-[36px]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Limpiar filtros
              </button>
            </div>
          )}
        </div>
      ) : (
        <>
          {filtered.length > 0 && (
            <div className="mt-4 divide-y divide-white/8">
              {filtered.map((tx) => {
                const acc = accMap.get(tx.account_id);
                const toAcc = tx.to_account_id ? accMap.get(tx.to_account_id) : null;
                const cat = tx.category_id ? catMap.get(tx.category_id) : null;
                const linkedPlan = tx.planned_item_id ? plannedMap.get(tx.planned_item_id) : null;
                const amountDisplay = formatTransactionAmountDisplay(tx, toAcc?.currency);

                return (
                  <div
                    key={tx.id}
                    onClick={(e) => {
                      if (window.matchMedia('(min-width: 640px)').matches) return;
                      if ((e.target as HTMLElement).closest('button, a, input, select')) return;
                      onEdit(tx);
                    }}
                    className="flex cursor-pointer items-start justify-between gap-3 rounded-xl px-1 py-3 transition hover:bg-white/[0.025] first:pt-1 last:pb-1 sm:cursor-default sm:items-center sm:rounded-none sm:px-0 sm:hover:bg-transparent"
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-3 sm:items-center">
                      <div
                        className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[var(--bg-surface-subtle)] text-base sm:mt-0"
                        style={
                          tx.type === 'investment'
                            ? { borderColor: 'var(--investment-border)' }
                            : tx.type === 'third_party'
                              ? { borderColor: 'var(--third-party-border)' }
                              : cat?.color
                                ? { borderColor: `${cat.color}44` }
                                : undefined
                        }
                      >
                        <TypeGlyph type={tx.type} catIcon={cat?.icon} />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2 sm:block">
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <p className="truncate text-sm font-medium text-[var(--text-primary)]">
                              {tx.description}
                            </p>
                            {tx.installments_total && tx.installments_total > 1 ? (
                              <span className="hidden rounded-md border border-white/12 bg-[var(--bg-surface-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--text-subtle)] tabular-nums sm:inline-block">
                                {tx.installments_total} cuotas
                              </span>
                            ) : null}
                            {tx.statement_month ? (
                              <span className="hidden rounded-md border border-white/12 bg-[var(--bg-surface-subtle)] px-2 py-0.5 text-xs font-medium text-[var(--text-subtle)] tabular-nums sm:inline-block">
                                Resumen {formatMonthEs(tx.statement_month)}
                              </span>
                            ) : null}
                            {tx.budget_month && tx.budget_month !== tx.occurred_at.slice(0, 7) ? (
                              <span className="hidden rounded-md border border-amber-400/35 bg-amber-400/12 px-2 py-0.5 text-xs font-medium text-[var(--warning)] tabular-nums sm:inline-block">
                                Presupuesto {formatMonthEs(tx.budget_month)}
                              </span>
                            ) : null}
                            {tx.third_party_name ? (
                              <span className="hidden items-center gap-1 rounded-md border border-[var(--third-party-border)] bg-[var(--third-party-surface)] px-2 py-0.5 text-xs font-medium text-[var(--third-party)] sm:inline-flex">
                                <Users className="h-3 w-3" aria-hidden="true" />
                                {tx.third_party_name}
                              </span>
                            ) : null}
                            {linkedPlan ? (
                              <span className="hidden items-center gap-1 rounded-md border border-[var(--filter-border)] bg-[var(--filter-surface)] px-2 py-0.5 text-xs font-medium text-[var(--filter-ink)] sm:inline-flex">
                                <Target className="h-3 w-3" aria-hidden="true" />
                                {linkedPlan.name}
                              </span>
                            ) : null}
                          </div>
                          <span
                            className={`shrink-0 text-sm font-semibold tabular-nums sm:hidden ${amountClassForTransaction(
                              tx.type,
                              amountDisplay.tone
                            )}`}
                          >
                            {amountDisplay.text}
                          </span>
                        </div>

                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-[#a1a9b8]">
                          {tx.installments_total && tx.installments_total > 1 ? (
                            <span className="rounded-md border border-white/12 bg-[var(--bg-surface-elevated)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-subtle)] tabular-nums sm:hidden">
                              {tx.installments_total} cuotas
                            </span>
                          ) : null}
                          {tx.statement_month ? (
                            <span className="rounded-md border border-white/12 bg-[var(--bg-surface-subtle)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-subtle)] tabular-nums sm:hidden">
                              Resumen {formatMonthEs(tx.statement_month)}
                            </span>
                          ) : null}
                          {tx.budget_month && tx.budget_month !== tx.occurred_at.slice(0, 7) ? (
                            <span className="rounded-md border border-amber-400/35 bg-amber-400/12 px-1.5 py-0.5 text-[11px] font-medium text-[var(--warning)] tabular-nums sm:hidden">
                              Presupuesto {formatMonthEs(tx.budget_month)}
                            </span>
                          ) : null}
                          {tx.third_party_name ? (
                            <span className="inline-flex items-center gap-1 rounded-md border border-[var(--third-party-border)] bg-[var(--third-party-surface)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--third-party)] sm:hidden">
                              <Users className="h-3 w-3" aria-hidden="true" />
                              {tx.third_party_name}
                            </span>
                          ) : null}
                          {linkedPlan ? (
                            <span className="inline-flex items-center gap-1 rounded-md border border-[var(--filter-border)] bg-[var(--filter-surface)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--filter-ink)] sm:hidden">
                              <Target className="h-3 w-3" aria-hidden="true" />
                              {linkedPlan.name}
                            </span>
                          ) : null}
                          <span className="tabular-nums">{formatDateEs(tx.occurred_at)}</span>
                          <span
                            style={accountPillProps(acc).style}
                            className={`rounded-md border px-2 py-0.5 text-xs font-medium sm:hidden ${accountPillProps(acc).className}`}
                          >
                            {acc?.name ?? tx.account_id}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              onSelectAccount(selectedAccount === tx.account_id ? '' : tx.account_id)
                            }
                            style={accountPillProps(acc).style}
                            className={`hidden rounded-md border px-2 py-0.5 text-xs font-medium transition hover:border-[var(--filter-border)] sm:inline-block ${accountPillProps(acc).className}`}
                          >
                            {acc?.name ?? tx.account_id}
                          </button>
                          {tx.type === 'transfer' && toAcc ? (
                            <>
                              <ArrowRight className="h-3.5 w-3.5 text-[#8b95a7]" aria-hidden="true" />
                              <span
                                style={accountPillProps(toAcc).style}
                                className={`rounded-md border px-2 py-0.5 text-xs font-medium sm:hidden ${accountPillProps(toAcc).className}`}
                              >
                                {toAcc.name}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  onSelectAccount(selectedAccount === toAcc.id ? '' : toAcc.id)
                                }
                                style={accountPillProps(toAcc).style}
                                className={`hidden rounded-md border px-2 py-0.5 text-xs font-medium transition hover:border-[var(--filter-border)] sm:inline-block ${accountPillProps(toAcc).className}`}
                              >
                                {toAcc.name}
                              </button>
                            </>
                          ) : cat ? (
                            <>
                              <span className="text-xs text-[#a1a9b8] sm:hidden">{cat.name}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  onSelectCategory(selectedCategory === cat.id ? '' : cat.id)
                                }
                                className="hidden text-xs text-[#a1a9b8] transition hover:text-[#f3f5f8] sm:inline-block"
                              >
                                {cat.name}
                              </button>
                            </>
                          ) : (
                            <span className="text-xs text-[#a1a9b8]">
                              {TYPE_LABELS[tx.type]}
                            </span>
                          )}

                          {tx.tags.map((tagId) => {
                            const t = tagMap.get(tagId);
                            return (
                              <span key={tagId} className="inline-flex">
                                <span
                                  className="rounded-md border border-white/12 bg-[#171b22] px-2 py-0.5 text-xs text-[#d3dae6] sm:hidden"
                                  style={t ? { borderColor: `${t.color}66` } : undefined}
                                >
                                  #{t?.name ?? tagId}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => onSelectTag(selectedTag === tagId ? '' : tagId)}
                                  className="hidden rounded-md border border-white/12 bg-[#171b22] px-2 py-0.5 text-xs text-[#d3dae6] transition hover:border-[var(--filter-border)] sm:inline-block"
                                  style={t ? { borderColor: `${t.color}66` } : undefined}
                                >
                                  #{t?.name ?? tagId}
                                </button>
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    <div className="hidden shrink-0 items-center gap-1.5 sm:flex sm:gap-2">
                      <span
                        className={`text-sm font-semibold tabular-nums ${amountClassForTransaction(
                          tx.type,
                          amountDisplay.tone
                        )}`}
                      >
                        {amountDisplay.text}
                      </span>
                      <button
                        type="button"
                        onClick={() => onEdit(tx)}
                        aria-label={`Editar ${tx.description}`}
                        title="Editar"
                        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[var(--text-secondary)] transition hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[36px] sm:min-w-[36px]"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteError('');
                          setPendingDeleteTx(tx);
                        }}
                        aria-label={`Eliminar ${tx.description}`}
                        title="Eliminar"
                        className="hidden min-h-[36px] min-w-[36px] items-center justify-center rounded-xl text-[var(--text-secondary)] transition hover:bg-rose-400/15 hover:text-[var(--negative)] sm:inline-flex"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {filteredStatementItems.length > 0 && (
            <div className="mt-5 border-t border-white/10 pt-4">
              <button
                type="button"
                aria-expanded={paidItemsOpen}
                onClick={onTogglePaidItemsOpen}
                className="flex min-h-[40px] w-full flex-wrap items-center justify-between gap-2 rounded-lg text-left sm:min-h-[34px]"
              >
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                  {paidItemsOpen ? (
                    <ChevronUp className="h-4 w-4 text-[var(--text-secondary)]" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-[var(--text-secondary)]" aria-hidden="true" />
                  )}
                  Compras con tarjeta pagadas en este período ({filteredStatementItems.length})
                </span>
                <span className="text-xs font-semibold text-[var(--text-primary)] tabular-nums">
                  Subtotal:{' '}
                  {statementSubtotals
                    .map((s) => formatMoney(s.total, s.currency))
                    .join(' · ')}
                </span>
              </button>

              {paidItemsOpen && (
                <div className="mt-3 divide-y divide-white/8">
                  {filteredStatementItems.map((item) => {
                    const cardAcc = accMap.get(item.card_account_id);
                    const cat = item.category_id ? catMap.get(item.category_id) : null;
                    const linkedPlan = item.planned_item_id
                      ? plannedMap.get(item.planned_item_id)
                      : null;
                    const sourceTx = sourceTxById.get(item.transaction_id);

                    return (
                      <div
                        key={`${item.payment_transaction_id}:${item.transaction_id}:${item.installment_number}`}
                        onClick={(e) => {
                          if (!sourceTx || window.matchMedia('(min-width: 640px)').matches) return;
                          if ((e.target as HTMLElement).closest('button, a, input, select')) return;
                          onEdit(sourceTx);
                        }}
                        className={`flex items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-1 ${
                          sourceTx ? 'cursor-pointer sm:cursor-default' : ''
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <div
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[var(--bg-surface-subtle)] text-base"
                            style={cat?.color ? { borderColor: `${cat.color}44` } : undefined}
                          >
                            {cat?.icon ?? (
                              <CreditCard className="h-4 w-4 text-[var(--text-secondary)]" aria-hidden="true" />
                            )}
                          </div>

                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <p className="truncate text-sm font-medium text-[var(--text-primary)]">
                                {item.description}
                              </p>
                              {item.installments_total > 1 && (
                                <span className="rounded-md border border-white/12 bg-[var(--bg-surface-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--text-subtle)] tabular-nums">
                                  Cuota {item.installment_number}/{item.installments_total}
                                </span>
                              )}
                              <span className="rounded-md border border-white/15 bg-[var(--bg-surface-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--text-subtle)] tabular-nums">
                                Resumen {formatMonthEs(item.statement_month)}
                              </span>
                              {linkedPlan ? (
                                <span className="inline-flex items-center gap-1 rounded-md border border-[var(--filter-border)] bg-[var(--filter-surface)] px-2 py-0.5 text-xs font-medium text-[var(--filter-ink)]">
                                  <Target className="h-3 w-3" aria-hidden="true" />
                                  {linkedPlan.name}
                                </span>
                              ) : null}
                            </div>

                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-[#a1a9b8]">
                              <span className="tabular-nums">
                                Pagado {formatDateEs(item.paid_at)}
                              </span>
                              <span className="text-[#8b95a7]">·</span>
                              <span className="tabular-nums">
                                Compra {formatDateEs(item.occurred_at)}
                              </span>
                              <span
                                style={accountPillProps(cardAcc).style}
                                className={`rounded-md border px-2 py-0.5 text-xs font-medium sm:hidden ${accountPillProps(cardAcc).className}`}
                              >
                                {item.card_account_name}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  onSelectAccount(
                                    selectedAccount === item.card_account_id
                                      ? ''
                                      : item.card_account_id
                                  )
                                }
                                style={accountPillProps(cardAcc).style}
                                className={`hidden rounded-md border px-2 py-0.5 text-xs font-medium transition hover:border-[var(--filter-border)] sm:inline-block ${accountPillProps(cardAcc).className}`}
                              >
                                {item.card_account_name}
                              </button>
                              {cat && (
                                <>
                                  <span className="text-xs text-[#a1a9b8] sm:hidden">{cat.name}</span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onSelectCategory(selectedCategory === cat.id ? '' : cat.id)
                                    }
                                    className="hidden text-xs text-[#a1a9b8] transition hover:text-[#f3f5f8] sm:inline-block"
                                  >
                                    {cat.name}
                                  </button>
                                </>
                              )}
                              {item.tags.map((tagId) => {
                                const t = tagMap.get(tagId);
                                return (
                                  <span key={tagId} className="inline-flex">
                                    <span
                                      className="rounded-md border border-white/12 bg-[#171b22] px-2 py-0.5 text-xs text-[#d3dae6] sm:hidden"
                                      style={t ? { borderColor: `${t.color}66` } : undefined}
                                    >
                                      #{t?.name ?? tagId}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => onSelectTag(selectedTag === tagId ? '' : tagId)}
                                      className="hidden rounded-md border border-white/12 bg-[#171b22] px-2 py-0.5 text-xs text-[#d3dae6] transition hover:border-[var(--filter-border)] sm:inline-block"
                                      style={t ? { borderColor: `${t.color}66` } : undefined}
                                    >
                                      #{t?.name ?? tagId}
                                    </button>
                                  </span>
                                );
                              })}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <div className="text-right tabular-nums">
                            <span className="text-sm font-semibold text-[#f3f5f8]">
                              {formatMoney(item.prorated_amount, item.currency)}
                            </span>
                            {item.original_currency &&
                              item.original_amount &&
                              item.original_currency !== item.currency && (
                                <p className="text-[11px] text-[#8b95a7]">
                                  {formatMoney(item.original_amount, item.original_currency)}
                                </p>
                              )}
                          </div>
                          {sourceTx && (
                            <button
                              type="button"
                              onClick={() => onEdit(sourceTx)}
                              aria-label={`Editar compra original ${item.description}`}
                              title="Editar compra original"
                              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[var(--text-secondary)] transition hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[36px] sm:min-w-[36px]"
                            >
                              <Pencil className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </>
      )}

      <ConfirmDialog
        open={Boolean(pendingDeleteTx)}
        title="Eliminar movimiento"
        message={
          pendingDeleteTx
            ? `¿Eliminar "${pendingDeleteTx.description}"? Esta acción recalcula los saldos inmediatamente.`
            : ''
        }
        confirmLabel="Eliminar"
        busy={deleting}
        error={deleteError}
        onCancel={() => {
          setDeleteError('');
          setPendingDeleteTx(null);
        }}
        onConfirm={confirmDelete}
      />
    </section>
  );
}
