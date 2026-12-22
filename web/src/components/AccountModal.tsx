import { useEffect, useId, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import {
  SUPPORTED_CURRENCIES,
  type AccountType,
  type AccountWithBalance,
  type SupportedCurrency,
} from '../types';
import { ConfirmDialog } from './ConfirmDialog';
import { Modal } from './Modal';

interface Props {
  open: boolean;
  editing: AccountWithBalance | null;
  defaultType?: AccountType;
  onClose: () => void;
  onCreate: (payload: {
    name: string;
    type: AccountType;
    currency: string;
    initial_balance: number;
    color: string;
    is_default: number;
    due_day: number | null;
    closing_day: number | null;
  }) => Promise<void>;
  onUpdate: (
    id: string,
    patch: {
      name: string;
      type: AccountType;
      currency: string;
      initial_balance: number;
      color: string;
      is_default: number;
      due_day: number | null;
      closing_day: number | null;
    }
  ) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

const ACCOUNT_TYPES: { id: AccountType; label: string }[] = [
  { id: 'wallet', label: 'Billetera / Banco' },
  { id: 'savings', label: 'Reservas / Ahorro' },
  { id: 'cash', label: 'Efectivo' },
  { id: 'credit_card', label: 'Tarjeta de crédito' },
];

const CURRENCY_LABELS: Record<SupportedCurrency, string> = {
  ARS: 'ARS ($)',
  USD: 'USD (US$)',
  BRL: 'BRL (R$)',
};

function isSupportedCurrency(value: string): value is SupportedCurrency {
  return (SUPPORTED_CURRENCIES as readonly string[]).includes(value);
}

const COLOR_SWATCHES: { hex: string; label: string }[] = [
  { hex: '#0EA5E9', label: 'Celeste' },
  { hex: '#22C55E', label: 'Verde' },
  { hex: '#3B82F6', label: 'Azul' },
  { hex: '#8B5CF6', label: 'Violeta' },
  { hex: '#F97316', label: 'Naranja' },
  { hex: '#EC4899', label: 'Rosa' },
  { hex: '#EAB308', label: 'Ámbar' },
  { hex: '#18181B', label: 'Negro metálico' },
];

function defaultColorForType(t: AccountType): string {
  switch (t) {
    case 'cash':
      return '#22C55E';
    case 'savings':
      return '#3B82F6';
    case 'credit_card':
      return '#18181B';
    default:
      return '#0EA5E9';
  }
}

export function AccountModal({
  open,
  editing,
  defaultType = 'wallet',
  onClose,
  onCreate,
  onUpdate,
  onDelete,
}: Props) {
  const [name, setName] = useState('');
  const [type, setType] = useState<AccountType>(defaultType);
  const [currency, setCurrency] = useState('ARS');
  const [initialBalance, setInitialBalance] = useState('0');
  const [color, setColor] = useState(() => defaultColorForType(defaultType));
  const [colorTouched, setColorTouched] = useState(false);
  const [isDefault, setIsDefault] = useState(false);
  const [dueDay, setDueDay] = useState('');
  const [closingDay, setClosingDay] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [error, setError] = useState('');
  const initialDraftRef = useRef('');
  const keepEditingBtnRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const focusFirstInvalid = () => {
    window.requestAnimationFrame(() => {
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    });
  };

  const nameId = useId();
  const typeId = useId();
  const currencyId = useId();
  const initialBalanceId = useId();
  const closingDayId = useId();
  const dueDayId = useId();
  const errorId = useId();

  useEffect(() => {
    if (!open) return;
    setError('');
    setDeleteError('');
    setConfirmDeleteOpen(false);
    setConfirmDiscard(false);
    if (editing) {
      const normalizedCurrency = editing.currency.trim().toUpperCase();
      const nextCurrency = isSupportedCurrency(normalizedCurrency) ? normalizedCurrency : 'ARS';
      const nextColor = editing.color || defaultColorForType(editing.type);
      const nextDueDay = editing.due_day ? String(editing.due_day) : '';
      const nextClosingDay = editing.closing_day ? String(editing.closing_day) : '';
      const nextInitial = String(editing.initial_balance);
      const nextDefault = editing.is_default === 1;
      setName(editing.name);
      setType(editing.type);
      setCurrency(nextCurrency);
      setInitialBalance(nextInitial);
      setColor(nextColor);
      setColorTouched(true);
      setIsDefault(nextDefault);
      setDueDay(nextDueDay);
      setClosingDay(nextClosingDay);
      initialDraftRef.current = JSON.stringify({
        name: editing.name,
        type: editing.type,
        currency: nextCurrency,
        initialBalance: nextInitial,
        color: nextColor,
        isDefault: nextDefault,
        dueDay: nextDueDay,
        closingDay: nextClosingDay,
      });
    } else {
      const nextColor = defaultColorForType(defaultType);
      setName('');
      setType(defaultType);
      setCurrency('ARS');
      setInitialBalance('0');
      setColor(nextColor);
      setColorTouched(false);
      setIsDefault(false);
      setDueDay('');
      setClosingDay('');
      initialDraftRef.current = JSON.stringify({
        name: '',
        type: defaultType,
        currency: 'ARS',
        initialBalance: '0',
        color: nextColor,
        isDefault: false,
        dueDay: '',
        closingDay: '',
      });
    }
  }, [open, editing, defaultType]);

  const currentDraft = JSON.stringify({
    name,
    type,
    currency,
    initialBalance,
    color,
    isDefault,
    dueDay,
    closingDay,
  });
  const isDirty = open && initialDraftRef.current !== '' && currentDraft !== initialDraftRef.current;

  const requestClose = () => {
    if (saving) return;
    if (isDirty && !confirmDiscard) {
      setConfirmDiscard(true);
      window.requestAnimationFrame(() => keepEditingBtnRef.current?.focus());
      return;
    }
    setConfirmDiscard(false);
    onClose();
  };

  const handleTypeChange = (nextType: AccountType) => {
    setType(nextType);
    if (nextType === 'credit_card') {
      setIsDefault(false);
    }
    if (!editing && !colorTouched) {
      setColor(defaultColorForType(nextType));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    const numInitial = Number(initialBalance || 0);
    if (!cleanName) {
      setError('Ingresá un nombre para la cuenta.');
      focusFirstInvalid();
      return;
    }
    if (!Number.isFinite(numInitial)) {
      setError('Ingresá un saldo inicial válido.');
      focusFirstInvalid();
      return;
    }

    let parsedDueDay: number | null = null;
    if (type === 'credit_card' && dueDay.trim() !== '') {
      const dayNum = Number(dueDay);
      if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 31) {
        setError('El día de vencimiento debe ser un entero entre 1 y 31.');
        focusFirstInvalid();
        return;
      }
      parsedDueDay = dayNum;
    }

    let parsedClosingDay: number | null = null;
    if (type === 'credit_card' && closingDay.trim() !== '') {
      const dayNum = Number(closingDay);
      if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 31) {
        setError('El día de cierre debe ser un entero entre 1 y 31.');
        focusFirstInvalid();
        return;
      }
      parsedClosingDay = dayNum;
    }

    setSaving(true);
    setError('');
    try {
      const payload = {
        name: cleanName,
        type,
        currency,
        initial_balance: numInitial,
        color,
        is_default: type === 'credit_card' ? 0 : isDefault ? 1 : 0,
        due_day: type === 'credit_card' ? parsedDueDay : null,
        closing_day: type === 'credit_card' ? parsedClosingDay : null,
      };
      if (editing) {
        await onUpdate(editing.id, payload);
      } else {
        await onCreate(payload);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la cuenta');
    } finally {
      setSaving(false);
    }
  };

  const executeDelete = async () => {
    if (!editing) return;
    setSaving(true);
    setDeleteError('');
    setError('');
    try {
      await onDelete(editing.id);
      setConfirmDeleteOpen(false);
      onClose();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'No se pudo eliminar la cuenta');
    } finally {
      setSaving(false);
    }
  };

  const title = editing
    ? `Editar ${editing.type === 'credit_card' ? 'tarjeta' : 'cuenta'}`
    : type === 'credit_card'
      ? 'Nueva tarjeta de crédito'
      : 'Nueva cuenta';

  return (
    <>
      <Modal open={open} onClose={requestClose} title={title}>
        <form ref={formRef} onSubmit={handleSubmit} noValidate className="space-y-3.5">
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
              placeholder="Ej: Banco Principal, Billetera, Tarjeta..."
              className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-2 text-sm text-[#f3f5f8] placeholder:text-[#8b95a7] focus:border-[var(--filter-accent)]"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label htmlFor={typeId} className="mb-1 block text-xs font-medium text-[#a1a9b8]">
                Tipo
              </label>
              <select
                id={typeId}
                value={type}
                onChange={(e) => handleTypeChange(e.target.value as AccountType)}
                className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-2 text-sm text-[#f3f5f8] focus:border-[var(--filter-accent)]"
              >
                {ACCOUNT_TYPES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={currencyId} className="mb-1 block text-xs font-medium text-[#a1a9b8]">
                Moneda
              </label>
              <select
                id={currencyId}
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-2 text-sm text-[#f3f5f8] focus:border-[var(--filter-accent)]"
              >
                {SUPPORTED_CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {CURRENCY_LABELS[c]}
                  </option>
                ))}
              </select>
              {editing && !isSupportedCurrency(editing.currency.trim().toUpperCase()) && (
                <p className="mt-1 text-xs text-[#fbbf24]">
                  Moneda original &ldquo;{editing.currency}&rdquo; no soportada; se guardará en{' '}
                  {currency}.
                </p>
              )}
            </div>
          </div>

          <div>
            <label
              htmlFor={initialBalanceId}
              className="mb-1 block text-xs font-medium text-[#a1a9b8]"
            >
              Saldo inicial
            </label>
            <input
              id={initialBalanceId}
              type="number"
              step="0.01"
              value={initialBalance}
              onChange={(e) => setInitialBalance(e.target.value)}
              className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-2 text-sm text-[#f3f5f8] tabular-nums focus:border-[var(--filter-accent)]"
            />
            {type === 'credit_card' && (
              <p className="mt-1 text-xs text-[#8b95a7]">
                Usá un monto negativo si ya tenés deuda acumulada al arrancar.
              </p>
            )}
          </div>

          {type === 'credit_card' && (
            <div className="space-y-1.5">
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor={closingDayId}
                    className="mb-1 block text-xs font-medium text-[#a1a9b8]"
                  >
                    Día de cierre (1–31, opc.)
                  </label>
                  <input
                    id={closingDayId}
                    type="number"
                    min="1"
                    max="31"
                    value={closingDay}
                    onChange={(e) => setClosingDay(e.target.value)}
                    placeholder="Ej: 24"
                    className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-2 text-sm text-[#f3f5f8] tabular-nums placeholder:text-[#8b95a7] focus:border-[var(--filter-accent)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor={dueDayId}
                    className="mb-1 block text-xs font-medium text-[#a1a9b8]"
                  >
                    Día de vencimiento (1–31, opc.)
                  </label>
                  <input
                    id={dueDayId}
                    type="number"
                    min="1"
                    max="31"
                    value={dueDay}
                    onChange={(e) => setDueDay(e.target.value)}
                    placeholder="Ej: 10"
                    className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-2 text-sm text-[#f3f5f8] tabular-nums placeholder:text-[#8b95a7] focus:border-[var(--filter-accent)]"
                  />
                </div>
              </div>
              <p className="text-xs text-[#8b95a7]">
                El cierre define en qué resumen entra cada compra; el vencimiento activa alertas en el tablero y por Telegram.
              </p>
            </div>
          )}

          <div>
            <span className="mb-1.5 block text-xs font-medium text-[#a1a9b8]">Color</span>
            <div className="flex flex-wrap gap-2">
              {COLOR_SWATCHES.map((swatch) => {
                const active = color.toLowerCase() === swatch.hex.toLowerCase();
                return (
                  <button
                    key={swatch.hex}
                    type="button"
                    onClick={() => {
                      setColor(swatch.hex);
                      setColorTouched(true);
                    }}
                    aria-label={`Color ${swatch.label}`}
                    aria-pressed={active}
                    className={`h-11 w-11 rounded-full border transition sm:h-9 sm:w-9 ${
                      active
                        ? 'scale-105 border-white ring-2 ring-[var(--filter-accent)]'
                        : 'border-white/20 hover:border-white/50'
                    }`}
                    style={{ backgroundColor: swatch.hex }}
                  />
                );
              })}
            </div>
          </div>

          {type !== 'credit_card' && (
            <label className="flex min-h-[40px] cursor-pointer items-center gap-2 rounded-xl border border-white/10 bg-[#0b0d10] px-3 py-2 text-xs text-[#d3dae6]">
              <input
                type="checkbox"
                checked={isDefault}
                onChange={(e) => setIsDefault(e.target.checked)}
                className="rounded border-white/20 bg-[#111419] accent-[var(--filter-accent)]"
              />
              Cuenta principal por defecto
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
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setDeleteError('');
                  setConfirmDeleteOpen(true);
                }}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-rose-400/35 px-3 py-2 text-xs font-medium text-[#f87171] hover:bg-rose-400/12 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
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
                disabled={saving}
                className="min-h-[40px] rounded-xl bg-[var(--action-bg)] px-4 py-2 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)] disabled:opacity-50"
              >
                {saving ? 'Guardando...' : 'Guardar'}
              </button>
            </div>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title="Eliminar cuenta"
        message={
          editing
            ? `¿Eliminar "${editing.name}"? Solo se permite si no tiene movimientos asociados.`
            : ''
        }
        confirmLabel="Eliminar"
        busy={saving}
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
