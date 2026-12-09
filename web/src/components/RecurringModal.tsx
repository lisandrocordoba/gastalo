import { useEffect, useId, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { AccountWithBalance, Category, RecurringItem } from '../types';
import { ConfirmDialog } from './ConfirmDialog';
import { Modal } from './Modal';

export interface RecurringPayload {
  name: string;
  type: 'expense' | 'income';
  amount: number;
  currency: string;
  account_id: string;
  category_id: string | null;
  day_of_month: number | null;
  start_month: string | null;
  active: number;
}

interface Props {
  open: boolean;
  editing: RecurringItem | null;
  defaultAccountId?: string;
  defaultStartMonth: string;
  accounts: AccountWithBalance[];
  categories: Category[];
  onClose: () => void;
  onCreate: (payload: RecurringPayload) => Promise<void>;
  onUpdate: (id: string, patch: Partial<RecurringPayload>) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

export function RecurringModal({
  open,
  editing,
  defaultAccountId,
  defaultStartMonth,
  accounts,
  categories,
  onClose,
  onCreate,
  onUpdate,
  onDelete,
}: Props) {
  const expenseCategories = categories.filter((c) => c.type === 'expense' || c.type === 'both');
  const incomeCategories = categories.filter((c) => c.type === 'income' || c.type === 'both');
  const liquidAccounts = accounts.filter((a) => a.type !== 'credit_card');
  const fallbackAccountId =
    accounts.find((a) => a.is_default === 1 && a.type !== 'credit_card')?.id ??
    liquidAccounts[0]?.id ??
    accounts[0]?.id ??
    '';
  const fallbackExpenseCategoryId =
    expenseCategories.find((c) => c.id === 'suscripciones')?.id ??
    expenseCategories[0]?.id ??
    '';
  const fallbackIncomeCategoryId =
    incomeCategories.find((c) => c.id === 'sueldo')?.id ??
    incomeCategories[0]?.id ??
    '';

  const [itemType, setItemType] = useState<'expense' | 'income'>('expense');
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [accountId, setAccountId] = useState(fallbackAccountId);
  const [categoryId, setCategoryId] = useState(fallbackExpenseCategoryId);
  const [startMonth, setStartMonth] = useState(defaultStartMonth);
  const [dayOfMonth, setDayOfMonth] = useState('');
  const [active, setActive] = useState(true);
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
  const accountFieldId = useId();
  const amountFieldId = useId();
  const categoryFieldId = useId();
  const startMonthFieldId = useId();
  const dayOfMonthFieldId = useId();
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
      const nextType: 'expense' | 'income' = editing.type === 'income' ? 'income' : 'expense';
      const nextAmount = String(editing.amount);
      const nextAccId = editing.account_id || fallbackAccountId;
      const fallbackCat = nextType === 'income' ? fallbackIncomeCategoryId : fallbackExpenseCategoryId;
      const nextCatId = editing.category_id ?? fallbackCat;
      const nextStart = editing.start_month ?? '';
      const nextDay = editing.day_of_month ? String(editing.day_of_month) : '';
      const nextActive = editing.active === 1;
      setItemType(nextType);
      setName(editing.name);
      setAmount(nextAmount);
      setAccountId(nextAccId);
      setCategoryId(nextCatId);
      setStartMonth(nextStart);
      setDayOfMonth(nextDay);
      setActive(nextActive);
      initialDraftRef.current = JSON.stringify({
        itemType: nextType,
        name: editing.name,
        amount: nextAmount,
        accountId: nextAccId,
        categoryId: nextCatId,
        startMonth: nextStart,
        dayOfMonth: nextDay,
        active: nextActive,
      });
    } else {
      const targetAccId =
        defaultAccountId && accounts.some((a) => a.id === defaultAccountId)
          ? defaultAccountId
          : fallbackAccountId;
      setItemType('expense');
      setName('');
      setAmount('');
      setAccountId(targetAccId);
      setCategoryId(fallbackExpenseCategoryId);
      setStartMonth(defaultStartMonth);
      setDayOfMonth('');
      setActive(true);
      initialDraftRef.current = JSON.stringify({
        itemType: 'expense',
        name: '',
        amount: '',
        accountId: targetAccId,
        categoryId: fallbackExpenseCategoryId,
        startMonth: defaultStartMonth,
        dayOfMonth: '',
        active: true,
      });
    }
  }, [
    open,
    editing,
    defaultAccountId,
    defaultStartMonth,
    accounts,
    fallbackAccountId,
    fallbackExpenseCategoryId,
    fallbackIncomeCategoryId,
  ]);

  const currentDraft = JSON.stringify({
    itemType,
    name,
    amount,
    accountId,
    categoryId,
    startMonth,
    dayOfMonth,
    active,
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

  const isIncome = itemType === 'income';
  const selectableAccounts = isIncome ? liquidAccounts : accounts;
  const selectableCategories = isIncome ? incomeCategories : expenseCategories;
  const chosenAcc = selectableAccounts.find((a) => a.id === accountId) ?? accounts.find((a) => a.id === accountId);
  const chosenCurrency = chosenAcc?.currency ?? editing?.currency ?? 'ARS';
  const isCreditCard = !isIncome && chosenAcc?.type === 'credit_card';

  const handleTypeChange = (nextType: 'expense' | 'income') => {
    setItemType(nextType);
    const nextAccs = nextType === 'income' ? liquidAccounts : accounts;
    if (!nextAccs.some((a) => a.id === accountId)) {
      setAccountId(nextAccs[0]?.id ?? '');
    }
    const nextCats = nextType === 'income' ? incomeCategories : expenseCategories;
    if (!nextCats.some((c) => c.id === categoryId)) {
      setCategoryId(
        nextType === 'income' ? fallbackIncomeCategoryId : fallbackExpenseCategoryId
      );
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    const numAmount = Number(amount);
    if (!cleanName) {
      setError(
        isIncome
          ? 'Ingresá un nombre para el ingreso fijo.'
          : 'Ingresá un nombre para el gasto fijo o suscripción.'
      );
      return;
    }
    if (!Number.isFinite(numAmount) || numAmount <= 0) {
      setError('Ingresá un monto válido mayor a 0.');
      return;
    }
    if (!accountId || !selectableAccounts.some((a) => a.id === accountId)) {
      setError(
        isIncome
          ? 'Seleccioná una cuenta líquida para el ingreso fijo.'
          : 'Seleccioná una cuenta o tarjeta.'
      );
      return;
    }

    let parsedDay: number | null = null;
    if (dayOfMonth.trim() !== '') {
      const dayNum = Number(dayOfMonth);
      if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 31) {
        setError('El día del mes debe ser un número entre 1 y 31.');
        return;
      }
      parsedDay = dayNum;
    }

    const cleanStartMonth = /^\d{4}-\d{2}$/.test(startMonth.trim()) ? startMonth.trim() : null;

    setSaving(true);
    setError('');
    try {
      const payload: RecurringPayload = {
        name: cleanName,
        type: itemType,
        amount: numAmount,
        currency: chosenCurrency,
        account_id: accountId,
        category_id: categoryId || null,
        day_of_month: parsedDay,
        start_month: cleanStartMonth,
        active: active ? 1 : 0,
      };
      if (editing) {
        await onUpdate(editing.id, payload);
      } else {
        await onCreate(payload);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar el registro fijo');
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
      setDeleteError(err instanceof Error ? err.message : 'No se pudo eliminar el gasto fijo');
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
            ? `Editar: ${editing.name}`
            : isIncome
              ? 'Nuevo ingreso fijo mensual'
              : 'Nuevo gasto fijo / suscripción'
        }
      >
        <form onSubmit={handleSubmit} noValidate className="space-y-3.5">
          <div
            role="radiogroup"
            aria-label="Tipo de registro fijo"
            className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-[#0b0d10] p-1"
          >
            <button
              type="button"
              role="radio"
              aria-checked={!isIncome}
              onClick={() => handleTypeChange('expense')}
              className={`min-h-[36px] rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                !isIncome
                  ? 'bg-[#171b22] text-[#f3f5f8] shadow-sm'
                  : 'text-[#8b95a7] hover:text-[#d3dae6]'
              }`}
            >
              Gasto fijo
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={isIncome}
              disabled={liquidAccounts.length === 0}
              onClick={() => handleTypeChange('income')}
              className={`min-h-[36px] rounded-lg px-3 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                isIncome
                  ? 'bg-emerald-400/15 text-[#34d399]'
                  : 'text-[#8b95a7] hover:text-[#d3dae6]'
              }`}
            >
              Ingreso fijo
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
                  ? 'Ej: Sueldo, Honorarios, Alquiler cobrado...'
                  : 'Ej: Internet, Gimnasio, Streaming...'
              }
              className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-2 text-sm text-[#f3f5f8] placeholder:text-[#8b95a7] focus:border-[var(--filter-accent)]"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label
                htmlFor={accountFieldId}
                className="mb-1 block text-xs font-medium text-[#a1a9b8]"
              >
                {isIncome ? 'Cuenta donde cobrás' : 'Cuenta o tarjeta'}
              </label>
              <select
                id={accountFieldId}
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-2.5 py-2 text-xs text-[#f3f5f8] focus:border-[var(--filter-accent)]"
              >
                {selectableAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.currency})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor={amountFieldId}
                className="mb-1 block text-xs font-medium text-[#a1a9b8]"
              >
                Monto ({chosenCurrency})
              </label>
              <input
                id={amountFieldId}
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
          </div>

          <div>
            <label
              htmlFor={categoryFieldId}
              className="mb-1 block text-xs font-medium text-[#a1a9b8]"
            >
              Categoría
            </label>
            <select
              id={categoryFieldId}
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-2.5 py-2 text-xs text-[#f3f5f8] focus:border-[var(--filter-accent)]"
            >
              {selectableCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.icon} {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label
                htmlFor={startMonthFieldId}
                className="mb-1 block text-xs font-medium text-[#a1a9b8]"
              >
                {isCreditCard ? 'Primer resumen' : 'Desde mes'}
              </label>
              <input
                id={startMonthFieldId}
                type="month"
                value={startMonth}
                onChange={(e) => setStartMonth(e.target.value)}
                className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-2.5 py-2 text-xs text-[#f3f5f8] focus:border-[var(--filter-accent)]"
              />
            </div>

            <div>
              <label
                htmlFor={dayOfMonthFieldId}
                className="mb-1 block text-xs font-medium text-[#a1a9b8]"
              >
                {isIncome
                  ? 'Día aprox. de cobro (opc.)'
                  : isCreditCard
                    ? 'Día aprox. de cobro (opc.)'
                    : 'Día de vencimiento (opc.)'}
              </label>
              <input
                id={dayOfMonthFieldId}
                type="number"
                min="1"
                max="31"
                value={dayOfMonth}
                onChange={(e) => setDayOfMonth(e.target.value)}
                placeholder="Opcional"
                className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-2 text-sm text-[#f3f5f8] tabular-nums placeholder:text-[#8b95a7] focus:border-[var(--filter-accent)]"
              />
            </div>
          </div>

          {isCreditCard && (
            <p className="rounded-xl border border-white/12 bg-[var(--bg-surface-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)]">
              En tarjetas, el mes de resumen manda: la suscripción aparecerá para confirmar con 1 clic desde ese resumen. El día es solo referencia para fechar el cargo.
            </p>
          )}

          {editing && (
            <label className="flex min-h-[38px] cursor-pointer items-center gap-2 text-xs text-[#d3dae6]">
              <input
                type="checkbox"
                checked={active}
                onChange={(e) => setActive(e.target.checked)}
                className="rounded border-white/20 bg-[#0b0d10] accent-[var(--filter-accent)]"
              />
              Activo (incluir en proyecciones y resúmenes futuros)
            </label>
          )}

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
              <div className="flex flex-col gap-1">
                <button
                  type="button"
                  disabled={saving || deleting}
                  onClick={() => {
                    setDeleteError('');
                    setConfirmDeleteOpen(true);
                  }}
                  className="inline-flex min-h-[40px] w-fit items-center gap-1.5 rounded-xl border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs font-medium text-[#f87171] hover:bg-rose-400/20 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Eliminar
                </button>
                <span className="text-xs text-[#8b95a7]">No borra cargos ya registrados</span>
              </div>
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
                disabled={saving || deleting || accounts.length === 0}
                className="min-h-[40px] rounded-xl bg-[var(--action-bg)] px-4 py-2 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)] disabled:opacity-50"
              >
                {saving ? 'Guardando...' : editing ? 'Guardar cambios' : 'Crear'}
              </button>
            </div>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title={editing?.type === 'income' ? 'Eliminar ingreso fijo' : 'Eliminar gasto fijo'}
        message={
          editing
            ? `¿Eliminar "${editing.name}"? Los movimientos ya registrados en el historial no se borran.`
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
