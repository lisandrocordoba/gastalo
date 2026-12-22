import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Trash2 } from 'lucide-react';
import {
  SUPPORTED_CURRENCIES,
  type AccountWithBalance,
  type Category,
  type FxSnapshot,
  type PlannedItem,
  type PlannedItemInput,
  type PlannedItemPatch,
  type PlannedItemType,
  type SupportedCurrency,
} from '../types';
import { formatFxEquivalent } from '../utils/dashboardViewModel';
import { ConfirmDialog } from './ConfirmDialog';
import { Modal } from './Modal';

interface Props {
  open: boolean;
  editing: PlannedItem | null;
  linkedCount?: number;
  defaultMonth: string;
  accounts: AccountWithBalance[];
  categories: Category[];
  fx?: FxSnapshot | null;
  onClose: () => void;
  onCreate: (payload: PlannedItemInput) => Promise<void>;
  onUpdate: (id: string, patch: PlannedItemPatch) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

export function PlannedItemModal({
  open,
  editing,
  linkedCount = 0,
  defaultMonth,
  accounts,
  categories,
  fx,
  onClose,
  onCreate,
  onUpdate,
  onDelete,
}: Props) {
  const [type, setType] = useState<PlannedItemType>('expense');
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<SupportedCurrency>('ARS');
  const [targetMonth, setTargetMonth] = useState(defaultMonth);
  const [targetDate, setTargetDate] = useState('');
  const [accountId, setAccountId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [notes, setNotes] = useState('');
  const [showDetails, setShowDetails] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [error, setError] = useState('');

  const prevOpenRef = useRef(false);
  const prevEditingIdRef = useRef<string | null>(null);
  const initialDraftRef = useRef('');
  const keepEditingBtnRef = useRef<HTMLButtonElement>(null);

  const nameId = useId();
  const amountId = useId();
  const currencyId = useId();
  const monthId = useId();
  const dateId = useId();
  const accountFieldId = useId();
  const categoryFieldId = useId();
  const notesFieldId = useId();
  const errorId = useId();

  useEffect(() => {
    const currentEditingId = editing?.id ?? null;
    const justOpened = open && !prevOpenRef.current;
    const editingChangedWhileOpen =
      open && prevOpenRef.current && currentEditingId !== prevEditingIdRef.current;
    prevOpenRef.current = open;
    prevEditingIdRef.current = currentEditingId;

    if (!open || (!justOpened && !editingChangedWhileOpen)) return;

    setError('');
    setDeleteError('');
    setConfirmDeleteOpen(false);
    setConfirmDiscard(false);

    if (editing) {
      const nextType = editing.type;
      const nextName = editing.name;
      const nextAmount = String(editing.amount);
      const nextCurrency = editing.currency;
      const nextMonth = editing.target_month;
      const nextDate = editing.target_date ?? '';
      const nextAccountId = editing.account_id ?? '';
      const nextCategoryId = editing.category_id ?? '';
      const nextNotes = editing.notes ?? '';
      setType(nextType);
      setName(nextName);
      setAmount(nextAmount);
      setCurrency(nextCurrency);
      setTargetMonth(nextMonth);
      setTargetDate(nextDate);
      setAccountId(nextAccountId);
      setCategoryId(nextCategoryId);
      setNotes(nextNotes);
      setShowDetails(Boolean(nextAccountId || nextNotes));
      initialDraftRef.current = JSON.stringify({
        type: nextType,
        name: nextName,
        amount: nextAmount,
        currency: nextCurrency,
        targetMonth: nextMonth,
        targetDate: nextDate,
        accountId: nextAccountId,
        categoryId: nextCategoryId,
        notes: nextNotes,
      });
    } else {
      setType('expense');
      setName('');
      setAmount('');
      setCurrency('ARS');
      setTargetMonth(defaultMonth);
      setTargetDate('');
      setAccountId('');
      setCategoryId('');
      setNotes('');
      setShowDetails(false);
      initialDraftRef.current = JSON.stringify({
        type: 'expense',
        name: '',
        amount: '',
        currency: 'ARS',
        targetMonth: defaultMonth,
        targetDate: '',
        accountId: '',
        categoryId: '',
        notes: '',
      });
    }
  }, [open, editing, defaultMonth]);

  const currentDraft = JSON.stringify({
    type,
    name,
    amount,
    currency,
    targetMonth,
    targetDate,
    accountId,
    categoryId,
    notes,
  });
  const isDirty = open && initialDraftRef.current !== '' && currentDraft !== initialDraftRef.current;

  const requestClose = () => {
    if (saving || deleting) return;
    if (isDirty && !confirmDiscard) {
      setConfirmDiscard(true);
      window.requestAnimationFrame(() => keepEditingBtnRef.current?.focus());
      return;
    }
    setConfirmDiscard(false);
    onClose();
  };

  const isIncome = type === 'income';
  const selectableAccounts = isIncome
    ? accounts.filter((a) => a.type !== 'credit_card')
    : accounts;
  const selectableCategories = categories.filter((c) =>
    isIncome ? c.type === 'income' || c.type === 'both' : c.type === 'expense' || c.type === 'both'
  );
  const parsedAmount = Number(amount);
  const fxPreview =
    currency !== 'ARS' && Number.isFinite(parsedAmount) && parsedAmount > 0
      ? formatFxEquivalent(parsedAmount, currency, fx)
      : null;

  const handleTypeChange = (nextType: PlannedItemType) => {
    setType(nextType);
    if (nextType === 'income') {
      if (accountId && accounts.find((a) => a.id === accountId)?.type === 'credit_card') {
        setAccountId('');
      }
    }
    const nextCats = categories.filter((c) =>
      nextType === 'income'
        ? c.type === 'income' || c.type === 'both'
        : c.type === 'expense' || c.type === 'both'
    );
    if (categoryId && !nextCats.some((c) => c.id === categoryId)) {
      setCategoryId('');
    }
  };

  const handleDateChange = (nextDate: string) => {
    setTargetDate(nextDate);
    if (/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) {
      setTargetMonth(nextDate.slice(0, 7));
    }
  };

  const handleMonthChange = (nextMonth: string) => {
    setTargetMonth(nextMonth);
    if (targetDate && !targetDate.startsWith(nextMonth)) {
      setTargetDate('');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    const numAmount = Number(amount);
    if (!cleanName) {
      setError('Ingresá un nombre para este ítem del plan.');
      return;
    }
    if (!Number.isFinite(numAmount) || numAmount <= 0) {
      setError('Ingresá un monto estimado mayor a 0.');
      return;
    }
    if (!/^\d{4}-\d{2}$/.test(targetMonth.trim())) {
      setError('Seleccioná el mes estimado.');
      return;
    }
    const cleanDate = targetDate.trim() || null;
    if (cleanDate && !cleanDate.startsWith(targetMonth.trim())) {
      setError('La fecha exacta tiene que coincidir con el mes seleccionado.');
      return;
    }

    setSaving(true);
    setError('');
    try {
      const payload: PlannedItemInput = {
        name: cleanName,
        type,
        amount: numAmount,
        currency,
        target_month: targetMonth.trim(),
        target_date: cleanDate,
        account_id: accountId.trim() || null,
        category_id: categoryId.trim() || null,
        notes: notes.trim() || null,
      };
      if (editing) {
        await onUpdate(editing.id, payload);
      } else {
        await onCreate(payload);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar el ítem del plan');
    } finally {
      setSaving(false);
    }
  };

  const executeDelete = async () => {
    if (!editing) return;
    setDeleting(true);
    setDeleteError('');
    setError('');
    try {
      await onDelete(editing.id);
      setConfirmDeleteOpen(false);
      onClose();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'No se pudo eliminar el ítem');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <Modal
        open={open}
        onClose={requestClose}
        title={
          editing
            ? `Editar plan: ${editing.name}`
            : isIncome
              ? 'Planificar ingreso futuro'
              : 'Planificar gasto o presupuesto'
        }
      >
        <form onSubmit={handleSubmit} noValidate className="space-y-3.5">
          <div
            role="radiogroup"
            aria-label="Tipo de ítem planeado"
            className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-[#0b0d10] p-1"
          >
            <button
              type="button"
              role="radio"
              aria-checked={!isIncome}
              tabIndex={!isIncome ? 0 : -1}
              onClick={() => handleTypeChange('expense')}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                  e.preventDefault();
                  handleTypeChange('income');
                }
              }}
              className={`min-h-[40px] rounded-lg px-3 py-1.5 text-xs font-semibold transition sm:min-h-[36px] ${
                !isIncome
                  ? 'bg-[#171b22] text-[#f3f5f8] shadow-sm'
                  : 'text-[#8b95a7] hover:text-[#d3dae6]'
              }`}
            >
              Gasto / Presupuesto
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={isIncome}
              tabIndex={isIncome ? 0 : -1}
              onClick={() => handleTypeChange('income')}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                  e.preventDefault();
                  handleTypeChange('expense');
                }
              }}
              className={`min-h-[40px] rounded-lg px-3 py-1.5 text-xs font-semibold transition sm:min-h-[36px] ${
                isIncome
                  ? 'bg-emerald-400/15 text-[#34d399]'
                  : 'text-[#8b95a7] hover:text-[#d3dae6]'
              }`}
            >
              Ingreso esperado
            </button>
          </div>

          <div>
            <label htmlFor={nameId} className="mb-1 block text-xs font-medium text-[#a1a9b8]">
              Nombre
            </label>
            <input
              id={nameId}
              data-autofocus
              type="text"
              required
              aria-invalid={Boolean(error && !name.trim())}
              aria-describedby={error ? errorId : undefined}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={
                isIncome
                  ? 'Ej: Aguinaldo, Bono anual, Venta...'
                  : 'Ej: Vacaciones, Finde largo, Regalos...'
              }
              className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-2 text-sm text-[#f3f5f8] placeholder:text-[#8b95a7] focus:border-[var(--filter-accent)]"
            />
          </div>

          <div className="grid grid-cols-[1fr_104px] gap-2.5">
            <div>
              <label htmlFor={amountId} className="mb-1 block text-xs font-medium text-[#a1a9b8]">
                Monto estimado
              </label>
              <input
                id={amountId}
                type="number"
                step="0.01"
                min="0.01"
                required
                aria-invalid={Boolean(error && Number(amount) <= 0)}
                aria-describedby={error ? errorId : undefined}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0"
                className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-2 text-sm text-[#f3f5f8] tabular-nums placeholder:text-[#8b95a7] focus:border-[var(--filter-accent)]"
              />
            </div>

            <div>
              <label htmlFor={currencyId} className="mb-1 block text-xs font-medium text-[#a1a9b8]">
                Moneda
              </label>
              <select
                id={currencyId}
                value={currency}
                onChange={(e) => setCurrency(e.target.value as SupportedCurrency)}
                className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-2.5 py-2 text-xs font-medium text-[#f3f5f8] focus:border-[var(--filter-accent)]"
              >
                {SUPPORTED_CURRENCIES.map((cur) => (
                  <option key={cur} value={cur}>
                    {cur}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {fxPreview && (
            <p className="-mt-1.5 text-xs text-[#a1a9b8] tabular-nums">
              Equivalente estimado en el simulador:{' '}
              <span className="font-medium text-[#f3f5f8]">{fxPreview}</span>
            </p>
          )}

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label htmlFor={monthId} className="mb-1 block text-xs font-medium text-[#a1a9b8]">
                Mes estimado
              </label>
              <input
                id={monthId}
                type="month"
                required
                aria-invalid={Boolean(error && !/^\d{4}-\d{2}$/.test(targetMonth))}
                aria-describedby={error ? errorId : undefined}
                value={targetMonth}
                onChange={(e) => handleMonthChange(e.target.value)}
                className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-2.5 py-2 text-xs text-[#f3f5f8] focus:border-[var(--filter-accent)]"
              />
            </div>

            <div>
              <label htmlFor={dateId} className="mb-1 block text-xs font-medium text-[#a1a9b8]">
                Fecha exacta (opcional)
              </label>
              <input
                id={dateId}
                type="date"
                aria-invalid={Boolean(error && targetDate && !/^\d{4}-\d{2}-\d{2}$/.test(targetDate))}
                aria-describedby={error ? errorId : undefined}
                value={targetDate}
                onChange={(e) => handleDateChange(e.target.value)}
                className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-2.5 py-2 text-xs text-[#f3f5f8] focus:border-[var(--filter-accent)]"
              />
            </div>
          </div>

          <div>
            <label htmlFor={categoryFieldId} className="mb-1 block text-xs font-medium text-[#a1a9b8]">
              {isIncome ? 'Categoría sugerida (opcional)' : 'Categoría en Análisis (opcional)'}
            </label>
            <select
              id={categoryFieldId}
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-2 text-xs text-[#f3f5f8] focus:border-[var(--filter-accent)]"
            >
              <option value="">
                {isIncome ? 'Sin definir' : 'Sin agrupar (cada gasto usa su propio rubro)'}
              </option>
              {selectableCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.icon} {c.name}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-[#8b95a7]">
              {isIncome
                ? 'Podés asociarle ingresos reales desde la web o Telegram para descontar lo ya cobrado.'
                : 'Si elegís una categoría (ej. ✈️ Viajes / Vacaciones), todos los gastos del plan se agrupan ahí en Análisis sin mezclar tus rubros habituales, manteniendo el desglose interno al abrir el plan.'}
            </p>
          </div>

          <div>
            <button
              type="button"
              onClick={() => setShowDetails((v) => !v)}
              aria-expanded={showDetails}
              className="inline-flex min-h-[38px] items-center gap-1 text-xs font-medium text-[#a1a9b8] hover:text-[#f3f5f8] sm:min-h-[32px]"
            >
              {showDetails ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {showDetails ? 'Ocultar detalles' : 'Cuenta sugerida o notas (opcional)'}
            </button>

            {showDetails && (
              <div className="mt-2.5 space-y-2.5 rounded-xl border border-white/10 bg-[var(--bg-surface-subtle)] p-3">
                <div>
                  <label
                    htmlFor={accountFieldId}
                    className="mb-1 block text-xs text-[#a1a9b8]"
                  >
                    Cuenta sugerida al registrar
                  </label>
                  <select
                    id={accountFieldId}
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    className="min-h-[38px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-2.5 py-1.5 text-xs text-[#f3f5f8] focus:border-[var(--filter-accent)]"
                  >
                    <option value="">Sin definir</option>
                    {selectableAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.currency})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor={notesFieldId} className="mb-1 block text-xs text-[#a1a9b8]">
                    Notas
                  </label>
                  <input
                    id={notesFieldId}
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Detalle breve..."
                    className="min-h-[38px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-1.5 text-xs text-[#f3f5f8] placeholder:text-[#8b95a7] focus:border-[var(--filter-accent)]"
                  />
                </div>
              </div>
            )}
          </div>

          {error && (
            <p
              id={errorId}
              role="alert"
              className="rounded-xl border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs text-[#f87171]"
            >
              {error}
            </p>
          )}

          {confirmDiscard && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/40 bg-amber-400/12 px-3 py-2 text-xs text-[#fbbf24]"
            >
              <span>Tenés cambios sin guardar. ¿Descartarlos?</span>
              <div className="flex items-center gap-1.5">
                <button
                  ref={keepEditingBtnRef}
                  type="button"
                  onClick={() => setConfirmDiscard(false)}
                  className="min-h-[34px] rounded-lg border border-white/15 bg-[#111419] px-2.5 py-1 text-xs font-medium text-[#f3f5f8] hover:bg-[#171b22]"
                >
                  Seguir editando
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDiscard(false);
                    onClose();
                  }}
                  className="min-h-[34px] rounded-lg bg-[#dc2626] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#ef4444]"
                >
                  Descartar
                </button>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            {editing ? (
              <button
                type="button"
                disabled={saving || deleting}
                onClick={() => {
                  setDeleteError('');
                  setConfirmDeleteOpen(true);
                }}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs font-medium text-[#f87171] hover:bg-rose-400/20 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Eliminar
              </button>
            ) : (
              <span />
            )}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={requestClose}
                className="min-h-[40px] rounded-xl border border-white/12 px-4 py-2 text-xs font-medium text-[#d3dae6] hover:bg-white/6"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={saving || deleting}
                className="min-h-[40px] rounded-xl bg-[var(--action-bg)] px-4 py-2 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)] disabled:opacity-50"
              >
                {saving ? 'Guardando...' : editing ? 'Guardar cambios' : 'Agregar al plan'}
              </button>
            </div>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title="Eliminar ítem del plan"
        message={
          editing
            ? linkedCount > 0
              ? `¿Eliminar "${editing.name}"? Tiene ${linkedCount} ${
                  linkedCount === 1 ? 'movimiento asociado' : 'movimientos asociados'
                }: tus movimientos se conservan intactos, pero perderán su agrupación en Análisis. Si el plan terminó, conviene cerrarlo en vez de eliminarlo.`
              : `¿Eliminar "${editing.name}" del planificador? Tus movimientos reales se conservan intactos.`
            : ''
        }
        confirmLabel="Eliminar"
        busy={deleting}
        error={deleteError}
        onCancel={() => {
          setDeleteError('');
          setConfirmDeleteOpen(false);
        }}
        onConfirm={executeDelete}
      />
    </>
  );
}
