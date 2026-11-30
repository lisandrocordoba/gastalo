import { useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  CreditCard,
  Filter,
  Pencil,
  Plus,
  Repeat,
  Users,
} from 'lucide-react';
import { formatMoney } from '../api';
import type { AccountWithBalance, CardStatement, Category, Transaction } from '../types';
import { addMonths } from '../utils/cardDates';
import { formatDateEs, formatMonthEs, formatShortDateEs } from '../utils/format';
import { Modal } from './Modal';

interface Props {
  statementMonth: string;
  onChangeStatementMonth: (nextMonth: string) => void;
  statements: CardStatement[];
  accounts: AccountWithBalance[];
  categories: Category[];
  transactions: Transaction[];
  referencedTransactions: Transaction[];
  defaultPayDate: string;
  selectedAccount: string;
  onSelectAccount: (accountId: string) => void;
  onCreateCard: () => void;
  onEditCard: (acc: AccountWithBalance) => void;
  onEditTransaction: (tx: Transaction) => void;
  onAddSubscription: (cardId?: string) => void;
  onPayStatement: (
    cardId: string,
    payload: {
      statement_month: string;
      from_account_id: string;
      amount: number;
      fees_amount?: number;
      source_amount?: number;
      occurred_at: string;
      description?: string;
    }
  ) => Promise<void>;
  onPostRecurringToCard: (payload: {
    account_id: string;
    currency: string;
    amount: number;
    category_id: string | null;
    description: string;
    occurred_at: string;
    statement_month: string;
  }) => Promise<void>;
}

function resolveRecurringChargeDate(
  statementMonth: string,
  dayOfMonth: number | null,
  today: string
): string {
  if (dayOfMonth && Number.isInteger(dayOfMonth) && dayOfMonth >= 1 && dayOfMonth <= 31) {
    const [y, m] = statementMonth.split('-').map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const clampedDay = Math.min(dayOfMonth, lastDay);
    return `${statementMonth}-${String(clampedDay).padStart(2, '0')}`;
  }
  if (today.startsWith(`${statementMonth}-`)) {
    return today;
  }
  return `${statementMonth}-01`;
}

const DARK_METALLIC_COLORS = new Set(['#18181b', '#09090b', '#000000', '#111419', '#0b0d10']);

function isChromaticAccent(color?: string | null): boolean {
  if (!color) return false;
  return !DARK_METALLIC_COLORS.has(color.trim().toLowerCase());
}

export function CreditCardsSection({
  statementMonth,
  onChangeStatementMonth,
  statements,
  accounts,
  categories,
  transactions,
  referencedTransactions,
  defaultPayDate,
  selectedAccount,
  onSelectAccount,
  onCreateCard,
  onEditCard,
  onEditTransaction,
  onAddSubscription,
  onPayStatement,
  onPostRecurringToCard,
}: Props) {
  const [expandedCardId, setExpandedCardId] = useState<string | null>(null);
  const [payingStatement, setPayingStatement] = useState<CardStatement | null>(null);
  const [fromAccountId, setFromAccountId] = useState('');
  const [payAmount, setPayAmount] = useState('');
  const [feesAmount, setFeesAmount] = useState('0');
  const [sourceAmount, setSourceAmount] = useState('');
  const [payDate, setPayDate] = useState(defaultPayDate);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirmDiscardPay, setConfirmDiscardPay] = useState(false);
  const initialPayDraftRef = useRef('');
  const keepEditingPayBtnRef = useRef<HTMLButtonElement>(null);
  const payFormRef = useRef<HTMLFormElement>(null);
  const [recurringDrafts, setRecurringDrafts] = useState<Record<string, string>>({});
  const [postingRecId, setPostingRecId] = useState<string | null>(null);
  const [recurringErrors, setRecurringErrors] = useState<Record<string, string>>({});
  const payAccountFieldId = useId();
  const payAmountFieldId = useId();
  const payFeesFieldId = useId();
  const paySourceFieldId = useId();
  const payDateFieldId = useId();
  const payErrorId = useId();

  const accMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const catMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const sourceTxById = useMemo(
    () => new Map([...referencedTransactions, ...transactions].map((tx) => [tx.id, tx])),
    [referencedTransactions, transactions]
  );
  const liquidAccounts = accounts.filter((a) => a.type !== 'credit_card');
  const selectedFromAccount = liquidAccounts.find((a) => a.id === fromAccountId);
  const isCrossCurrencyPay = Boolean(
    payingStatement && selectedFromAccount && selectedFromAccount.currency !== payingStatement.currency
  );
  const hasSelectedCard = statements.some((s) => s.account_id === selectedAccount);

  const openPayModal = (st: CardStatement) => {
    const matching = liquidAccounts.filter((a) => a.currency === st.currency);
    const preferredFrom =
      matching.find((a) => a.is_default === 1) ??
      matching[0] ??
      liquidAccounts.find((a) => a.is_default === 1) ??
      liquidAccounts[0];
    const initialAmount =
      st.status === 'partial'
        ? (st.remaining_due ?? Math.max(0, st.total_due - (st.paid_amount ?? 0)))
        : st.total_due > 0
          ? st.total_due
          : Math.abs(st.card_debt);
    const nextFromId = preferredFrom?.id ?? '';
    const nextAmountStr = String(initialAmount);
    setPayingStatement(st);
    setFromAccountId(nextFromId);
    setPayAmount(nextAmountStr);
    setFeesAmount('0');
    setSourceAmount('');
    setPayDate(defaultPayDate);
    setError('');
    setConfirmDiscardPay(false);
    initialPayDraftRef.current = JSON.stringify({
      fromAccountId: nextFromId,
      payAmount: nextAmountStr,
      feesAmount: '0',
      sourceAmount: '',
      payDate: defaultPayDate,
    });
  };

  const currentPayDraft = JSON.stringify({
    fromAccountId,
    payAmount,
    feesAmount,
    sourceAmount,
    payDate,
  });
  const isPayDirty =
    Boolean(payingStatement) &&
    initialPayDraftRef.current !== '' &&
    currentPayDraft !== initialPayDraftRef.current;

  const requestClosePayModal = () => {
    if (saving) return;
    if (isPayDirty && !confirmDiscardPay) {
      setConfirmDiscardPay(true);
      window.requestAnimationFrame(() => keepEditingPayBtnRef.current?.focus());
      return;
    }
    setConfirmDiscardPay(false);
    setPayingStatement(null);
  };

  const focusFirstInvalidPay = () => {
    window.requestAnimationFrame(() => {
      payFormRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    });
  };

  const handlePaySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payingStatement) return;
    if (!fromAccountId || !liquidAccounts.some((a) => a.id === fromAccountId)) {
      setError('Creá al menos una cuenta líquida para poder registrar el pago de este resumen.');
      return;
    }
    const amt = Number(payAmount);
    const fees = Number(feesAmount || 0);
    if (!Number.isFinite(amt) || amt < 0 || !Number.isFinite(fees) || fees < 0 || amt + fees <= 0) {
      setError('Ingresá un monto válido mayor a 0.');
      focusFirstInvalidPay();
      return;
    }

    let parsedSourceAmount: number | undefined;
    if (isCrossCurrencyPay && selectedFromAccount) {
      const srcAmt = Number(sourceAmount);
      if (!Number.isFinite(srcAmt) || srcAmt <= 0) {
        setError(`Ingresá un monto debitado válido en ${selectedFromAccount.currency}.`);
        focusFirstInvalidPay();
        return;
      }
      parsedSourceAmount = srcAmt;
    }

    setSaving(true);
    setError('');
    try {
      await onPayStatement(payingStatement.account_id, {
        statement_month: payingStatement.statement_month,
        from_account_id: fromAccountId,
        amount: amt,
        fees_amount: fees,
        ...(parsedSourceAmount !== undefined ? { source_amount: parsedSourceAmount } : {}),
        occurred_at: payDate,
      });
      setConfirmDiscardPay(false);
      setPayingStatement(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo registrar el pago');
    } finally {
      setSaving(false);
    }
  };

  const alignClass = expandedCardId ? 'items-start' : 'items-stretch';
  const gridClass =
    statements.length <= 2
      ? `grid grid-cols-1 ${alignClass} gap-3 lg:grid-cols-2`
      : `grid grid-cols-1 ${alignClass} gap-3 lg:grid-cols-3`;

  return (
    <section id="credit-cards-section" className="scroll-mt-24">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Tarjetas de crédito</h2>
            {hasSelectedCard && (
              <button
                type="button"
                onClick={() => onSelectAccount('')}
                className="text-xs font-medium text-[var(--filter-ink)] hover:underline"
              >
                Limpiar filtro
              </button>
            )}
          </div>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            Tocá una tarjeta para expandir detalle, consumos y opciones · el gasto impacta al pagar el resumen.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {statements.length > 0 && (
            <button
              type="button"
              onClick={() =>
                onAddSubscription(hasSelectedCard ? selectedAccount : statements[0]?.account_id)
              }
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/12 bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition hover:border-white/25 hover:bg-[var(--bg-surface-elevated)] sm:min-h-[36px]"
            >
              <Plus className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              Suscripción
            </button>
          )}
          <button
            type="button"
            onClick={onCreateCard}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/12 bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition hover:border-white/25 hover:bg-[var(--bg-surface-elevated)] sm:min-h-[36px]"
          >
            <Plus className="h-3.5 w-3.5 text-[var(--positive)]" />
            Nueva tarjeta
          </button>
          <div className="flex min-h-[44px] items-center gap-0.5 rounded-xl border border-white/12 bg-[var(--bg-surface)] px-1.5 py-0.5 sm:min-h-[36px]">
            <span className="px-1.5 text-xs text-[var(--text-secondary)]">Resumen:</span>
            <button
              type="button"
              aria-label="Mes de resumen anterior"
              onClick={() => {
                setRecurringErrors({});
                onChangeStatementMonth(addMonths(statementMonth, -1));
              }}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[36px] sm:min-w-[36px]"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="px-1.5 text-xs font-semibold text-[var(--text-primary)] tabular-nums">
              {formatMonthEs(statementMonth)}
            </span>
            <button
              type="button"
              aria-label="Mes de resumen siguiente"
              onClick={() => {
                setRecurringErrors({});
                onChangeStatementMonth(addMonths(statementMonth, 1));
              }}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[36px] sm:min-w-[36px]"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {statements.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-white/15 bg-[#0e1116] p-4">
          <p className="text-xs text-[#a1a9b8]">No tenés tarjetas de crédito configuradas.</p>
          <button
            type="button"
            onClick={onCreateCard}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/15 bg-[#171b22] px-3.5 py-2 text-xs font-semibold text-[#f3f5f8] transition hover:bg-white/10"
          >
            <Plus className="h-3.5 w-3.5" />
            Nueva tarjeta
          </button>
        </div>
      ) : (
        <div className={gridClass}>
          {statements.map((st) => {
            const isExpanded = expandedCardId === st.account_id;
            const isPaid = st.status === 'paid';
            const isPartial = st.status === 'partial';
            const remaining =
              st.remaining_due ?? Math.max(0, st.total_due - (st.paid_amount ?? 0));
            const isZeroMonth = !isPaid && !isPartial && st.total_due <= 0;
            const isDueToday =
              !isPaid && !st.is_overdue && st.total_due > 0 && st.due_date === defaultPayDate;
            const isSelected = selectedAccount === st.account_id;
            const cardAccount = accMap.get(st.account_id);
            const showAccentDot = isChromaticAccent(cardAccount?.color);
            const visibleRecurring = isPaid
              ? st.recurring_items.filter((r) => Boolean(r.posted_transaction_id))
              : st.recurring_items;
            const hasPayableBalance = !isPaid && (st.total_due > 0 || st.card_debt < 0);
            const isUrgentPay = st.is_overdue || isDueToday;
            const monthLabel = formatMonthEs(st.statement_month);

            const statusBadgeClass = isPaid
              ? 'border-emerald-400/35 bg-emerald-400/15 text-[#34d399]'
              : st.is_overdue
                ? 'border-rose-400/40 bg-rose-400/15 text-[#f87171]'
                : isPartial || isDueToday
                  ? 'border-amber-400/35 bg-amber-400/15 text-[#fbbf24]'
                  : isZeroMonth
                    ? 'border-white/12 bg-white/[0.04] text-[#a1a9b8]'
                    : 'border-white/15 bg-white/[0.06] text-[#d3dae6]';

            const cardErrKey = `${st.account_id}:${st.statement_month}`;
            const cardRecurringError = recurringErrors[cardErrKey] ?? '';
            const detailPanelId = `card-detail-${st.account_id}`;
            const pendingRecurringCount = visibleRecurring.filter(
              (r) => !r.posted_transaction_id
            ).length;

            const toggleExpand = () => {
              setExpandedCardId(isExpanded ? null : st.account_id);
              setRecurringErrors((prev) => {
                if (!(cardErrKey in prev)) return prev;
                const next = { ...prev };
                delete next[cardErrKey];
                return next;
              });
            };

            const collapsedSubtitle = (() => {
              if (isPaid) {
                return {
                  text: `Pagado${st.paid_at ? ` ${formatShortDateEs(st.paid_at)}` : ''}${
                    st.paid_amount !== null ? ` · ${formatMoney(st.paid_amount, st.currency)}` : ''
                  }`,
                  tone: 'text-[var(--positive)]',
                };
              }
              if (isPartial) {
                const duePart = st.due_date
                  ? st.is_overdue
                    ? `Venció ${formatShortDateEs(st.due_date)}`
                    : `Vence ${formatShortDateEs(st.due_date)}`
                  : `De ${formatMoney(st.total_due, st.currency)}`;
                return {
                  text: `Resta · ${duePart}`,
                  tone: st.is_overdue ? 'text-[var(--negative)]' : 'text-[var(--warning)]',
                };
              }
              if (st.total_due > 0) {
                const duePart = st.due_date
                  ? st.is_overdue
                    ? `Venció ${formatShortDateEs(st.due_date)}`
                    : `Vence ${formatShortDateEs(st.due_date)}`
                  : monthLabel;
                const itemsPart =
                  st.items.length > 0
                    ? ` · ${st.items.length} ${st.items.length === 1 ? 'ítem' : 'ítems'}`
                    : '';
                return {
                  text: `${duePart}${itemsPart}`,
                  tone: st.is_overdue
                    ? 'text-[var(--negative)]'
                    : isDueToday
                      ? 'text-[var(--warning)]'
                      : 'text-[var(--text-secondary)]',
                };
              }
              if (st.card_debt < 0) {
                return {
                  text: `Deuda acumulada ${formatMoney(st.card_debt, st.currency)}`,
                  tone: 'text-[var(--negative)]',
                };
              }
              const metaParts = [
                st.currency.toUpperCase(),
                cardAccount?.closing_day ? `Cierre ${cardAccount.closing_day}` : null,
                st.due_day ? `Vence ${st.due_day}` : null,
              ].filter(Boolean);
              return {
                text: metaParts.join(' · '),
                tone: 'text-[var(--text-muted)]',
              };
            })();

            const headlineValue = isPartial ? remaining : st.total_due;
            const headlineColor = isPartial
              ? st.is_overdue
                ? 'text-[var(--negative)]'
                : 'text-[var(--warning)]'
              : isZeroMonth && st.card_debt >= 0
                ? 'text-[var(--text-secondary)]'
                : 'text-[var(--text-primary)]';

            return (
              <article
                key={st.account_id}
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest('button, input, select, textarea, a, label')) {
                    return;
                  }
                  toggleExpand();
                }}
                className={`card-metallic flex cursor-pointer flex-col rounded-2xl border px-3.5 py-3 transition-all ${
                  isSelected
                    ? 'border-[var(--filter-border)] ring-1 ring-[var(--filter-accent)]/70'
                    : st.is_overdue
                      ? 'border-rose-400/50 hover:border-rose-300/70'
                      : 'border-white/15 hover:border-white/25'
                }`}
              >
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  aria-controls={detailPanelId}
                  onClick={toggleExpand}
                  className="flex min-h-[32px] w-full items-center justify-between gap-2 rounded-lg text-left"
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/20 bg-gradient-to-br from-white/15 via-white/5 to-black/40 text-[#e2e8f0] shadow-inner">
                      <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                    <span className="flex min-w-0 flex-1 items-center gap-1.5">
                      {showAccentDot && cardAccount?.color && (
                        <span
                          className="h-2 w-2 shrink-0 rounded-full ring-1 ring-white/25"
                          style={{ backgroundColor: cardAccount.color }}
                        />
                      )}
                      <span className="truncate text-sm font-semibold text-[var(--text-primary)]">
                        {st.account_name}
                      </span>
                    </span>
                  </span>

                  <span className="flex shrink-0 items-center gap-1.5">
                    {isSelected && (
                      <span className="rounded-md bg-[var(--filter-surface)] px-1.5 py-0.5 text-xs font-semibold text-[var(--filter-ink)]">
                        Filtrando
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap ${statusBadgeClass}`}
                    >
                      {isPaid ? (
                        <>
                          <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> Pagado
                        </>
                      ) : st.is_overdue ? (
                        <>
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          {isPartial ? 'Vencido · parcial' : 'Vencido'}
                        </>
                      ) : isPartial ? (
                        <>
                          <Clock className="h-3 w-3" aria-hidden="true" /> Parcial
                        </>
                      ) : isDueToday ? (
                        <>
                          <Clock className="h-3 w-3" aria-hidden="true" /> Vence hoy
                        </>
                      ) : isZeroMonth ? (
                        'Sin consumos'
                      ) : (
                        <>
                          <Clock className="h-3 w-3" aria-hidden="true" /> Pendiente
                        </>
                      )}
                    </span>
                    <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)]">
                      {isExpanded ? (
                        <ChevronUp className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="h-4 w-4" aria-hidden="true" />
                      )}
                    </span>
                  </span>
                </button>

                <div className="mt-2.5 flex min-h-[38px] items-end justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p
                      className={`text-lg font-bold leading-tight tracking-tight tabular-nums ${headlineColor}`}
                    >
                      {formatMoney(headlineValue, st.currency)}
                    </p>
                    <p className={`mt-0.5 truncate text-xs tabular-nums ${collapsedSubtitle.tone}`}>
                      {collapsedSubtitle.text}
                    </p>
                  </div>

                  {!isPaid && hasPayableBalance ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openPayModal(st);
                      }}
                      className={`inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-xl px-2.5 py-1 text-xs font-semibold transition ${
                        isUrgentPay
                          ? 'bg-[var(--action-bg)] text-[var(--action-ink)] hover:bg-[var(--action-bg-hover)]'
                          : 'border border-white/18 bg-white/[0.08] text-[var(--text-primary)] hover:bg-white/[0.14]'
                      }`}
                    >
                      <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                      {isPartial ? 'Completar' : 'Pagar'}
                    </button>
                  ) : (
                    <span className="shrink-0 text-xs text-[var(--text-muted)] tabular-nums">
                      {st.items.length} {st.items.length === 1 ? 'ítem' : 'ítems'}
                      {pendingRecurringCount > 0 ? ` · ${pendingRecurringCount} suscr.` : ''}
                    </span>
                  )}
                </div>

                {isExpanded && (
                  <div
                    id={detailPanelId}
                    className="mt-3 space-y-3 border-t border-white/10 pt-3 text-xs"
                  >
                    <div className="rounded-xl border border-white/8 bg-black/25 p-2.5 tabular-nums">
                      <div className="flex items-baseline justify-between gap-3">
                        <div>
                          <p className="text-xs text-[var(--text-muted)]">Deuda acumulada</p>
                          <p
                            className={`text-sm font-bold tracking-tight ${
                              st.card_debt < 0
                                ? 'text-[var(--negative)]'
                                : 'text-[var(--text-primary)]'
                            }`}
                          >
                            {formatMoney(st.card_debt, st.currency)}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-xs text-[var(--text-muted)]">Resumen {monthLabel}</p>
                          <p className="text-sm font-bold tracking-tight text-[var(--text-primary)]">
                            {formatMoney(st.total_due, st.currency)}
                          </p>
                        </div>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 border-t border-white/8 pt-2 text-xs text-[var(--text-secondary)]">
                        <span className="uppercase">{st.currency}</span>
                        {cardAccount?.closing_day ? (
                          <span>· Cierre {cardAccount.closing_day}</span>
                        ) : null}
                        {st.due_date && !isPaid && st.total_due > 0 ? (
                          <span
                            className={
                              st.is_overdue
                                ? 'font-medium text-[var(--negative)]'
                                : isDueToday
                                  ? 'font-medium text-[var(--warning)]'
                                  : ''
                            }
                          >
                            · {st.is_overdue ? 'Venció' : 'Vence'} {formatShortDateEs(st.due_date)}
                          </span>
                        ) : st.due_day ? (
                          <span>· Vence día {st.due_day}</span>
                        ) : null}
                        {isPartial && st.paid_amount !== null && (
                          <span className="text-[var(--text-subtle)]">
                            · Pagado {formatMoney(st.paid_amount, st.currency)} (resta{' '}
                            {formatMoney(remaining, st.currency)})
                          </span>
                        )}
                        {st.third_party_total > 0 && (
                          <span className="text-[var(--third-party)]">
                            · Propio {formatMoney(st.own_total, st.currency)} · Terceros{' '}
                            {formatMoney(st.third_party_total, st.currency)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        aria-pressed={isSelected}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectAccount(isSelected ? '' : st.account_id);
                        }}
                        className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs font-medium transition ${
                          isSelected
                            ? 'border-[var(--filter-border)] bg-[var(--filter-surface)] text-[var(--filter-ink)]'
                            : 'border-white/12 bg-white/[0.04] text-[var(--text-subtle)] hover:border-white/25 hover:bg-white/[0.08] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <Filter className="h-3.5 w-3.5" aria-hidden="true" />
                        {isSelected ? 'Quitar filtro' : 'Filtrar movimientos'}
                      </button>

                      {cardAccount && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onEditCard(cardAccount);
                          }}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.04] px-2.5 py-1 text-xs font-medium text-[var(--text-subtle)] transition hover:border-white/25 hover:bg-white/[0.08] hover:text-[var(--text-primary)]"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          Editar tarjeta
                        </button>
                      )}
                    </div>

                    <div className="space-y-2 border-t border-white/10 pt-2.5">
                      <p className="text-xs font-semibold text-[var(--text-secondary)]">
                        Consumos del mes ({st.items.length})
                      </p>
                      {st.items.length === 0 ? (
                        <p className="text-[var(--text-muted)]">
                          Sin cuotas ni consumos registrados para este resumen.
                        </p>
                      ) : (
                        st.items.map((item) => {
                          const cat = item.category_id ? catMap.get(item.category_id) : null;
                          const sourceTx = sourceTxById.get(item.transaction_id);
                          return (
                            <div
                              key={`${item.transaction_id}-${item.installment_number}`}
                              className="flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0 flex-1">
                                <span className="flex min-w-0 items-center gap-1.5 text-[var(--text-subtle)]">
                                  {item.type === 'third_party' ? (
                                    <Users
                                      className="h-3.5 w-3.5 shrink-0 text-[var(--third-party)]"
                                      aria-hidden="true"
                                    />
                                  ) : cat?.icon ? (
                                    <span className="shrink-0" aria-hidden="true">
                                      {cat.icon}
                                    </span>
                                  ) : null}
                                  <span className="truncate">
                                    {item.description}
                                    {item.installments_total > 1
                                      ? ` (${item.installment_number}/${item.installments_total})`
                                      : ''}
                                  </span>
                                </span>
                                <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-[var(--text-muted)] tabular-nums">
                                  {item.occurred_at && (
                                    <span>{formatShortDateEs(item.occurred_at)}</span>
                                  )}
                                  {item.third_party_name && (
                                    <span className="font-medium text-[var(--third-party)]">
                                      · {item.third_party_name}
                                    </span>
                                  )}
                                </p>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                <span className="font-medium text-[var(--text-primary)] tabular-nums">
                                  {formatMoney(item.installment_amount, st.currency)}
                                </span>
                                {sourceTx && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onEditTransaction(sourceTx);
                                    }}
                                    aria-label={`Editar ${item.description}`}
                                    title="Editar consumo"
                                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-white/10 hover:text-[var(--text-primary)] sm:min-h-[34px] sm:min-w-[34px]"
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>

                    {visibleRecurring.length > 0 && (
                      <div className="border-t border-white/10 pt-2.5">
                        <p className="mb-2 text-xs font-semibold text-[#b8c1d1]">
                          Suscripciones asociadas
                        </p>
                        <div className="space-y-2">
                          {visibleRecurring.map((rec) => {
                            const draftKey = `${st.account_id}:${st.statement_month}:${rec.recurring_id}`;
                            const draftVal = recurringDrafts[draftKey] ?? String(rec.amount);
                            const isPosting = postingRecId === draftKey;
                            const triggerPostRecurring = async () => {
                              if (isPosting) return;
                              const amt = Number(draftVal);
                              if (!Number.isFinite(amt) || amt <= 0) {
                                setRecurringErrors((prev) => ({
                                  ...prev,
                                  [cardErrKey]: 'Ingresá un monto válido mayor a 0.',
                                }));
                                return;
                              }
                              setPostingRecId(draftKey);
                              setRecurringErrors((prev) => {
                                if (!(cardErrKey in prev)) return prev;
                                const next = { ...prev };
                                delete next[cardErrKey];
                                return next;
                              });
                              try {
                                await onPostRecurringToCard({
                                  account_id: st.account_id,
                                  currency: rec.currency || st.currency,
                                  amount: amt,
                                  category_id: rec.category_id,
                                  description: rec.name,
                                  occurred_at: resolveRecurringChargeDate(
                                    st.statement_month,
                                    rec.day_of_month,
                                    defaultPayDate
                                  ),
                                  statement_month: st.statement_month,
                                });
                              } catch (err) {
                                setRecurringErrors((prev) => ({
                                  ...prev,
                                  [cardErrKey]:
                                    err instanceof Error
                                      ? err.message
                                      : 'No se pudo cargar la suscripción',
                                }));
                              } finally {
                                setPostingRecId(null);
                              }
                            };
                            return (
                              <div
                                key={rec.recurring_id}
                                className="flex items-center justify-between gap-2"
                              >
                                <span className="flex min-w-0 items-center gap-1.5 truncate text-[var(--text-subtle)]">
                                  <Repeat
                                    className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]"
                                    aria-hidden="true"
                                  />
                                  <span className="truncate">{rec.name}</span>
                                </span>
                                {rec.posted_transaction_id ? (
                                  <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-400/15 px-2 py-0.5 text-xs font-medium text-[var(--positive)]">
                                    <Check className="h-3 w-3" /> En resumen
                                  </span>
                                ) : (
                                  <div className="flex shrink-0 items-center gap-1.5">
                                    <input
                                      type="number"
                                      step="0.01"
                                      aria-label={`Monto para ${rec.name}`}
                                      value={draftVal}
                                      onChange={(e) =>
                                        setRecurringDrafts((prev) => ({
                                          ...prev,
                                          [draftKey]: e.target.value,
                                        }))
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          e.stopPropagation();
                                          void triggerPostRecurring();
                                        }
                                      }}
                                      className="min-h-[36px] w-20 rounded-lg border border-white/15 bg-[var(--bg-canvas)] px-2 py-1 text-right text-xs text-[var(--text-primary)] tabular-nums focus:border-[var(--filter-accent)]"
                                    />
                                    <button
                                      type="button"
                                      disabled={isPosting}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void triggerPostRecurring();
                                      }}
                                      className="min-h-[36px] rounded-lg bg-[var(--action-bg)] px-2.5 py-1 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)] disabled:opacity-50"
                                    >
                                      {isPosting ? '...' : '+ Cargar'}
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                        {cardRecurringError && (
                          <p role="alert" className="mt-2 text-xs text-[var(--negative)]">
                            {cardRecurringError}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <Modal
        open={Boolean(payingStatement)}
        onClose={requestClosePayModal}
        title={
          payingStatement
            ? `Pagar resumen ${payingStatement.account_name}`
            : 'Pagar resumen'
        }
        subtitle={
          payingStatement ? `Resumen ${formatMonthEs(payingStatement.statement_month)}` : undefined
        }
      >
        {payingStatement && (
          <form ref={payFormRef} onSubmit={handlePaySubmit} noValidate className="space-y-3.5">
            <div className="rounded-xl border border-white/10 bg-[var(--bg-surface-subtle)] p-3 text-xs tabular-nums">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-secondary)]">Total del resumen</span>
                <span className="font-semibold text-[var(--text-primary)]">
                  {formatMoney(payingStatement.total_due, payingStatement.currency)}
                </span>
              </div>
              {payingStatement.third_party_total > 0 && (
                <div className="mt-1 flex items-center justify-between gap-2 text-[var(--third-party)]">
                  <span>Desglose Propio / Terceros</span>
                  <span>
                    {formatMoney(payingStatement.own_total, payingStatement.currency)} /{' '}
                    {formatMoney(payingStatement.third_party_total, payingStatement.currency)}
                  </span>
                </div>
              )}
              {payingStatement.status === 'partial' && payingStatement.paid_amount != null && (
                <div className="mt-1 flex items-center justify-between gap-2 text-[var(--warning)]">
                  <span>Pagado previo · Resta</span>
                  <span>
                    {formatMoney(payingStatement.paid_amount, payingStatement.currency)} ·{' '}
                    {formatMoney(
                      payingStatement.remaining_due ??
                        Math.max(0, payingStatement.total_due - payingStatement.paid_amount),
                      payingStatement.currency
                    )}
                  </span>
                </div>
              )}
              {payingStatement.due_date && (
                <div className="mt-1 flex items-center justify-between gap-2 text-[var(--text-muted)]">
                  <span>Vencimiento</span>
                  <span>{formatDateEs(payingStatement.due_date)}</span>
                </div>
              )}
              {payingStatement.total_due <= 0 && payingStatement.card_debt < 0 && (
                <p className="mt-1.5 border-t border-white/8 pt-1.5 text-xs text-[var(--text-secondary)]">
                  Monto sugerido según deuda acumulada de resúmenes anteriores (
                  {formatMoney(Math.abs(payingStatement.card_debt), payingStatement.currency)}).
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor={payAccountFieldId}
                className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
              >
                Cuenta que paga
              </label>
              {liquidAccounts.length === 0 ? (
                <p className="rounded-xl border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-xs text-[var(--warning)]">
                  Creá al menos una cuenta líquida para poder registrar el pago de este resumen.
                </p>
              ) : (
                <select
                  id={payAccountFieldId}
                  value={fromAccountId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setFromAccountId(nextId);
                    const nextAcc = liquidAccounts.find((a) => a.id === nextId);
                    if (nextAcc && nextAcc.currency !== payingStatement.currency) {
                      setSourceAmount('');
                    }
                  }}
                  className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--filter-accent)]"
                >
                  {liquidAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.currency} · {formatMoney(a.balance, a.currency)})
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label
                  htmlFor={payAmountFieldId}
                  className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                >
                  Consumos y cuotas ({payingStatement.currency})
                </label>
                <input
                  id={payAmountFieldId}
                  data-autofocus
                  type="number"
                  step="0.01"
                  required
                  aria-invalid={Boolean(
                    error &&
                      (!Number.isFinite(Number(payAmount)) ||
                        Number(payAmount) < 0 ||
                        Number(payAmount) + Number(feesAmount || 0) <= 0)
                  )}
                  aria-describedby={error ? payErrorId : undefined}
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] tabular-nums focus:border-[var(--filter-accent)]"
                />
              </div>
              <div>
                <label
                  htmlFor={payFeesFieldId}
                  className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                >
                  Sellos / Impuestos ({payingStatement.currency}, opc.)
                </label>
                <input
                  id={payFeesFieldId}
                  type="number"
                  step="0.01"
                  min="0"
                  aria-invalid={Boolean(
                    error && (!Number.isFinite(Number(feesAmount || 0)) || Number(feesAmount || 0) < 0)
                  )}
                  aria-describedby={error ? payErrorId : undefined}
                  value={feesAmount}
                  onChange={(e) => setFeesAmount(e.target.value)}
                  className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] tabular-nums focus:border-[var(--filter-accent)]"
                />
              </div>
            </div>

            {isCrossCurrencyPay && selectedFromAccount && (
              <div>
                <label
                  htmlFor={paySourceFieldId}
                  className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                >
                  Monto debitado en {selectedFromAccount.currency}
                </label>
                <input
                  id={paySourceFieldId}
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  aria-invalid={Boolean(error && Number(sourceAmount) <= 0)}
                  aria-describedby={error ? payErrorId : undefined}
                  value={sourceAmount}
                  onChange={(e) => setSourceAmount(e.target.value)}
                  placeholder={`Total pagado en ${selectedFromAccount.currency}`}
                  className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] tabular-nums placeholder:text-[var(--text-muted)] focus:border-[var(--filter-accent)]"
                />
                {(() => {
                  const cardTotal = (Number(payAmount) || 0) + (Number(feesAmount) || 0);
                  const srcAmt = Number(sourceAmount);
                  if (cardTotal > 0 && Number.isFinite(srcAmt) && srcAmt > 0) {
                    return (
                      <p className="mt-1 text-xs text-[var(--text-secondary)] tabular-nums">
                        Cotización equivalente:{' '}
                        {formatMoney(srcAmt / cardTotal, selectedFromAccount.currency)} por cada{' '}
                        {formatMoney(1, payingStatement.currency)}
                      </p>
                    );
                  }
                  return null;
                })()}
              </div>
            )}

            <div>
              <label
                htmlFor={payDateFieldId}
                className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
              >
                Fecha real de pago
              </label>
              <input
                id={payDateFieldId}
                type="date"
                required
                value={payDate}
                onChange={(e) => setPayDate(e.target.value)}
                className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--filter-accent)]"
              />
            </div>

            <div className="rounded-xl border border-white/10 bg-[var(--bg-canvas)] p-3 text-xs text-[var(--text-subtle)] tabular-nums">
              {isCrossCurrencyPay && selectedFromAccount ? (
                <div className="space-y-1">
                  <div>
                    A acreditar en tarjeta:{' '}
                    <strong className="text-[var(--text-primary)]">
                      {formatMoney(
                        (Number(payAmount) || 0) + (Number(feesAmount) || 0),
                        payingStatement.currency
                      )}
                    </strong>
                  </div>
                  <div>
                    Total a debitar de {selectedFromAccount.name}:{' '}
                    <strong className="text-[var(--text-primary)]">
                      {formatMoney(Number(sourceAmount) || 0, selectedFromAccount.currency)}
                    </strong>
                  </div>
                </div>
              ) : (
                <>
                  Total a debitar de cuenta:{' '}
                  <strong className="text-[var(--text-primary)]">
                    {formatMoney(
                      (Number(payAmount) || 0) + (Number(feesAmount) || 0),
                      payingStatement.currency
                    )}
                  </strong>
                </>
              )}
            </div>

            {error && (
              <p
                id={payErrorId}
                role="alert"
                className="rounded-xl border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs text-[var(--negative)]"
              >
                {error}
              </p>
            )}

            {confirmDiscardPay && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/40 bg-amber-400/12 px-3 py-2 text-xs text-[var(--warning)]"
              >
                <span>Tenés cambios sin guardar en este pago. ¿Descartarlos?</span>
                <div className="flex items-center gap-1.5">
                  <button
                    ref={keepEditingPayBtnRef}
                    type="button"
                    onClick={() => setConfirmDiscardPay(false)}
                    className="min-h-[34px] rounded-lg border border-white/15 bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)]"
                  >
                    Seguir editando
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDiscardPay(false);
                      setPayingStatement(null);
                    }}
                    className="min-h-[34px] rounded-lg bg-[#dc2626] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#ef4444]"
                  >
                    Descartar
                  </button>
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={requestClosePayModal}
                className="min-h-[40px] rounded-xl border border-white/12 px-4 py-2 text-xs font-medium text-[var(--text-subtle)] transition hover:bg-white/6"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={saving || liquidAccounts.length === 0}
                className="min-h-[40px] rounded-xl bg-[var(--action-bg)] px-4 py-2 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)] disabled:opacity-50"
              >
                {saving ? 'Registrando...' : 'Confirmar pago'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </section>
  );
}
