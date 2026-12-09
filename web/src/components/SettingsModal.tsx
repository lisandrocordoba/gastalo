import { useEffect, useId, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Coins,
  MessageSquareText,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Star,
  Trash2,
} from 'lucide-react';
import { formatMoney } from '../api';
import type {
  AccountType,
  AccountWithBalance,
  Category,
  FxQuoteSource,
  FxSettingsPatch,
  FxSnapshot,
  RecurringItem,
  Tag,
} from '../types';
import { formatMonthEs } from '../utils/format';
import { ConfirmDialog } from './ConfirmDialog';
import { Modal } from './Modal';

export type SettingsTab = 'accounts' | 'categories' | 'tags' | 'recurring' | 'fx';

interface Props {
  open: boolean;
  initialTab?: SettingsTab;
  onTabChange?: (tab: SettingsTab) => void;
  accounts: AccountWithBalance[];
  categories: Category[];
  tags: Tag[];
  recurringItems: RecurringItem[];
  fx?: FxSnapshot | null;
  onClose: () => void;
  onCreateAccount: (defaultType: AccountType) => void;
  onEditAccount: (acc: AccountWithBalance) => void;
  onCreateCategory: (payload: {
    name: string;
    icon: string;
    type: 'expense' | 'income' | 'both';
    color: string;
  }) => Promise<void>;
  onUpdateCategory: (
    id: string,
    patch: { name: string; icon: string; type: 'expense' | 'income' | 'both'; color: string }
  ) => Promise<void>;
  onDeleteCategory: (id: string) => Promise<void>;
  onCreateTag: (name: string, color: string) => Promise<void>;
  onUpdateTag: (id: string, patch: { name: string; color: string }) => Promise<void>;
  onDeleteTag: (id: string) => Promise<void>;
  onCreateRecurring: () => void;
  onEditRecurring: (item: RecurringItem) => void;
  onToggleRecurring: (id: string, active: number) => Promise<void>;
  onDeleteRecurring: (id: string) => Promise<void>;
  onUpdateFxSettings?: (patch: FxSettingsPatch) => Promise<void>;
  onOpenHelp?: () => void;
}

const SWATCHES: { hex: string; label: string }[] = [
  { hex: '#F97316', label: 'Naranja' },
  { hex: '#EF4444', label: 'Rojo' },
  { hex: '#0EA5E9', label: 'Celeste' },
  { hex: '#22C55E', label: 'Verde' },
  { hex: '#14B8A6', label: 'Turquesa' },
  { hex: '#3B82F6', label: 'Azul' },
  { hex: '#A855F7', label: 'Violeta' },
  { hex: '#EAB308', label: 'Ámbar' },
  { hex: '#94A3B8', label: 'Gris pizarra' },
];

const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  wallet: 'Billetera / Banco',
  savings: 'Reservas / Ahorro',
  cash: 'Efectivo',
  credit_card: 'Tarjeta de crédito',
};

type PendingConfirm =
  | { kind: 'category'; item: Category }
  | { kind: 'tag'; item: Tag }
  | { kind: 'recurring'; item: RecurringItem }
  | null;

const FX_OPTIONS: readonly {
  id: FxQuoteSource;
  label: string;
  hint: string;
}[] = [
  { id: 'mep', label: 'Dólar MEP', hint: 'Recomendado para pagar tarjeta o ahorrar' },
  { id: 'oficial', label: 'Dólar Oficial', hint: 'Cotización bancaria oficial (venta)' },
  { id: 'tarjeta', label: 'Dólar Tarjeta', hint: 'Oficial + impuestos de consumos en pesos' },
  { id: 'blue', label: 'Dólar Blue', hint: 'Cotización paralela (venta)' },
  { id: 'manual', label: 'Manual', hint: 'Usá tu propio tipo de cambio fijo' },
];

function formatFxTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'Sin datos automáticos todavía';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Sin datos automáticos todavía';
  return d.toLocaleString('es-AR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function SettingsModal({
  open,
  initialTab = 'accounts',
  onTabChange,
  accounts,
  categories,
  tags,
  recurringItems,
  fx,
  onClose,
  onCreateAccount,
  onEditAccount,
  onCreateCategory,
  onUpdateCategory,
  onDeleteCategory,
  onCreateTag,
  onUpdateTag,
  onDeleteTag,
  onCreateRecurring,
  onEditRecurring,
  onToggleRecurring,
  onDeleteRecurring,
  onUpdateFxSettings,
  onOpenHelp,
}: Props) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [refreshingFx, setRefreshingFx] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm>(null);
  const [deleteError, setDeleteError] = useState('');
  const [botHelpOpen, setBotHelpOpen] = useState(false);

  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [catIcon, setCatIcon] = useState('📦');
  const [catName, setCatName] = useState('');
  const [catType, setCatType] = useState<'expense' | 'income' | 'both'>('expense');
  const [catColor, setCatColor] = useState('#F97316');

  const [editingTagId, setEditingTagId] = useState<string | null>(null);
  const [tagName, setTagName] = useState('');
  const [tagColor, setTagColor] = useState('#0EA5E9');

  const [fxSource, setFxSource] = useState<FxQuoteSource>(fx?.usd_source ?? 'mep');
  const [fxUsdManual, setFxUsdManual] = useState(
    fx?.usd_manual_rate ? String(fx.usd_manual_rate) : ''
  );
  const [fxBrlManual, setFxBrlManual] = useState(
    fx?.brl_manual_rate ? String(fx.brl_manual_rate) : ''
  );

  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const catNameInputRef = useRef<HTMLInputElement>(null);
  const tagNameInputRef = useRef<HTMLInputElement>(null);
  const keepEditingBtnRef = useRef<HTMLButtonElement>(null);
  const tabBtnRefs = useRef<Record<SettingsTab, HTMLButtonElement | null>>({
    accounts: null,
    categories: null,
    tags: null,
    recurring: null,
    fx: null,
  });
  const baseId = useId();

  const SETTINGS_TABS: readonly { id: SettingsTab; label: string }[] = [
    { id: 'accounts', label: `Cuentas (${accounts.length})` },
    { id: 'categories', label: `Categorías (${categories.length})` },
    { id: 'tags', label: `Etiquetas (${tags.length})` },
    { id: 'recurring', label: `Fijos (${recurringItems.length})` },
    { id: 'fx', label: 'Cotización' },
  ];

  const resetCatForm = () => {
    setEditingCatId(null);
    setCatIcon('📦');
    setCatName('');
    setCatType('expense');
    setCatColor('#F97316');
  };

  const resetTagForm = () => {
    setEditingTagId(null);
    setTagName('');
    setTagColor('#0EA5E9');
  };

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setError('');
    setSaving(false);
    setRefreshingFx(false);
    setPendingConfirm(null);
    setConfirmDiscard(false);
    resetCatForm();
    resetTagForm();
    setFxSource(fx?.usd_source ?? 'mep');
    setFxUsdManual(fx?.usd_manual_rate ? String(fx.usd_manual_rate) : '');
    setFxBrlManual(fx?.brl_manual_rate ? String(fx.brl_manual_rate) : '');
  }, [open, initialTab, fx?.usd_source, fx?.usd_manual_rate, fx?.brl_manual_rate]);

  const initialFxSource = fx?.usd_source ?? 'mep';
  const initialFxUsdManual = fx?.usd_manual_rate ? String(fx.usd_manual_rate) : '';
  const initialFxBrlManual = fx?.brl_manual_rate ? String(fx.brl_manual_rate) : '';
  const isFxDirty =
    fxSource !== initialFxSource ||
    fxUsdManual.trim() !== initialFxUsdManual ||
    fxBrlManual.trim() !== initialFxBrlManual;

  const isInlineDirty = Boolean(
    editingCatId || catName.trim() !== '' || editingTagId || tagName.trim() !== '' || isFxDirty
  );

  const requestClose = () => {
    if (saving) return;
    if (isInlineDirty && !confirmDiscard) {
      setConfirmDiscard(true);
      window.requestAnimationFrame(() => keepEditingBtnRef.current?.focus());
      return;
    }
    setConfirmDiscard(false);
    onClose();
  };

  const selectTab = (next: SettingsTab) => {
    setTab(next);
    onTabChange?.(next);
    setError('');
  };

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % SETTINGS_TABS.length;
    else if (e.key === 'ArrowLeft')
      nextIdx = (idx - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = SETTINGS_TABS.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    const nextTab = SETTINGS_TABS[nextIdx].id;
    selectTab(nextTab);
    tabBtnRefs.current[nextTab]?.focus();
  };

  const handleCatSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!catName.trim()) {
      setError('Ingresá un nombre válido para la categoría.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const payload = {
        name: catName.trim(),
        icon: catIcon.trim() || '📦',
        type: catType,
        color: catColor,
      };
      if (editingCatId) {
        await onUpdateCategory(editingCatId, payload);
      } else {
        await onCreateCategory(payload);
      }
      resetCatForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error guardando categoría');
    } finally {
      setSaving(false);
    }
  };

  const handleTagSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = tagName.trim().replace(/^#/, '');
    if (!clean) {
      setError('Ingresá un nombre válido para la etiqueta.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      if (editingTagId) {
        await onUpdateTag(editingTagId, { name: clean, color: tagColor });
      } else {
        await onCreateTag(clean, tagColor);
      }
      resetTagForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error guardando etiqueta');
    } finally {
      setSaving(false);
    }
  };

  const handleFxSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onUpdateFxSettings) return;

    const parseOptionalRate = (raw: string, label: string): number | null | 'invalid' => {
      const clean = raw.trim().replace(',', '.');
      if (!clean) return null;
      const num = Number(clean);
      if (!Number.isFinite(num) || num <= 0) {
        setError(`Ingresá un valor numérico mayor a 0 para ${label}.`);
        return 'invalid';
      }
      return num;
    };

    const parsedUsd = parseOptionalRate(fxUsdManual, 'USD manual');
    if (parsedUsd === 'invalid') return;
    const parsedBrl = parseOptionalRate(fxBrlManual, 'BRL manual');
    if (parsedBrl === 'invalid') return;

    if (fxSource === 'manual' && parsedUsd === null) {
      setError('Ingresá una cotización manual para USD antes de guardar en modo Manual.');
      return;
    }

    setSaving(true);
    setError('');
    try {
      await onUpdateFxSettings({
        usd_source: fxSource,
        usd_manual_rate: parsedUsd,
        brl_manual_rate: parsedBrl,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la cotización');
    } finally {
      setSaving(false);
    }
  };

  const handleRefreshFx = async () => {
    if (!onUpdateFxSettings || refreshingFx || saving) return;
    setRefreshingFx(true);
    setError('');
    try {
      await onUpdateFxSettings({ refresh: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron actualizar las cotizaciones');
    } finally {
      setRefreshingFx(false);
    }
  };

  const executeConfirmedDelete = async () => {
    if (!pendingConfirm || saving) return;
    setSaving(true);
    setDeleteError('');
    setError('');
    try {
      if (pendingConfirm.kind === 'category') {
        await onDeleteCategory(pendingConfirm.item.id);
        if (editingCatId === pendingConfirm.item.id) resetCatForm();
      } else if (pendingConfirm.kind === 'tag') {
        await onDeleteTag(pendingConfirm.item.id);
        if (editingTagId === pendingConfirm.item.id) resetTagForm();
      } else if (pendingConfirm.kind === 'recurring') {
        await onDeleteRecurring(pendingConfirm.item.id);
      }
      setPendingConfirm(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'No se pudo eliminar');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal
        open={open}
        onClose={requestClose}
        title="Configuración del espacio"
        maxWidthClass="max-w-2xl"
      >
        <div className="space-y-4">
          <div
            role="tablist"
            aria-label="Secciones de configuración"
            className="grid grid-cols-2 gap-1 rounded-xl bg-[var(--bg-canvas)] p-1 text-xs font-medium sm:grid-cols-5"
          >
            {SETTINGS_TABS.map((t, idx) => (
              <button
                key={t.id}
                ref={(el) => {
                  tabBtnRefs.current[t.id] = el;
                }}
                id={`${baseId}-tab-${t.id}`}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                aria-controls={`${baseId}-panel-${t.id}`}
                tabIndex={tab === t.id ? 0 : -1}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                onClick={() => selectTab(t.id)}
                className={`min-h-[40px] rounded-lg px-2 py-2 transition sm:min-h-[36px] ${
                  tab === t.id
                    ? 'bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] ring-1 ring-white/15'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {confirmDiscard && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/40 bg-amber-400/12 px-3 py-2 text-xs text-[var(--warning)]"
            >
              <span>Tenés cambios sin guardar en el formulario. ¿Descartarlos?</span>
              <div className="flex items-center gap-1.5">
                <button
                  ref={keepEditingBtnRef}
                  type="button"
                  onClick={() => setConfirmDiscard(false)}
                  className="min-h-[34px] rounded-lg border border-white/15 bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)]"
                >
                  Seguir editando
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDiscard(false);
                    resetCatForm();
                    resetTagForm();
                    onClose();
                  }}
                  className="min-h-[34px] rounded-lg bg-[#dc2626] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#ef4444]"
                >
                  Descartar
                </button>
              </div>
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="rounded-xl border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs text-[var(--negative)]"
            >
              {error}
            </p>
          )}

          {tab === 'accounts' && (
            <div
              id={`${baseId}-panel-accounts`}
              role="tabpanel"
              aria-labelledby={`${baseId}-tab-accounts`}
              className="space-y-3"
            >
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => onCreateAccount('wallet')}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[var(--action-bg)] px-3.5 py-2 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Nueva cuenta
                </button>
                <button
                  type="button"
                  onClick={() => onCreateAccount('credit_card')}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/12 bg-[#0e1116] px-3.5 py-2 text-xs font-semibold text-[#f3f5f8] transition hover:bg-[#171b22]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Nueva tarjeta
                </button>
              </div>

              {accounts.length === 0 ? (
                <p className="rounded-xl border border-dashed border-white/15 p-6 text-center text-xs text-[#a1a9b8]">
                  Todavía no creaste cuentas ni tarjetas. Agregá tu primera cuenta desde los botones de arriba.
                </p>
              ) : (
                <div className="max-h-80 divide-y divide-white/8 overflow-y-auto rounded-xl border border-white/10 bg-[#0b0d10]">
                  {accounts.map((acc) => (
                    <div
                      key={acc.id}
                      className="flex items-center justify-between gap-2 px-3 py-2.5 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className="h-3 w-3 shrink-0 rounded-full border border-white/20"
                          style={{ backgroundColor: acc.color }}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <p className="truncate font-semibold text-[#f3f5f8]">{acc.name}</p>
                            {acc.is_default ? (
                              <span title="Cuenta principal" className="inline-flex shrink-0">
                                <Star
                                  role="img"
                                  className="h-3.5 w-3.5 fill-[#fbbf24] text-[#fbbf24]"
                                  aria-label="Cuenta principal"
                                />
                              </span>
                            ) : null}
                          </div>
                          <p className="text-xs text-[#8b95a7]">
                            {ACCOUNT_TYPE_LABELS[acc.type]} · {acc.currency}
                            {acc.type === 'credit_card' && acc.due_day
                              ? ` · vence día ${acc.due_day}`
                              : ''}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-[#f3f5f8] tabular-nums">
                          {formatMoney(acc.balance, acc.currency)}
                        </span>
                        <button
                          type="button"
                          onClick={() => onEditAccount(acc)}
                          aria-label={`Editar ${acc.name}`}
                          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-white/8 hover:text-white sm:min-h-[36px] sm:min-w-[36px]"
                          title="Editar cuenta"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'categories' && (
            <div
              id={`${baseId}-panel-categories`}
              role="tabpanel"
              aria-labelledby={`${baseId}-tab-categories`}
              className="space-y-3"
            >
              <form
                onSubmit={handleCatSubmit}
                noValidate
                className="space-y-3 rounded-xl border border-white/10 bg-[#0e1116] p-3"
              >
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                  <div className="flex gap-2 sm:col-span-8">
                    <input
                      type="text"
                      aria-label="Ícono de categoría"
                      value={catIcon}
                      onChange={(e) => setCatIcon(e.target.value)}
                      placeholder="📦"
                      className="min-h-[38px] w-14 shrink-0 rounded-lg border border-white/12 bg-[#0b0d10] px-2 py-1.5 text-center text-sm text-[#f3f5f8] focus:border-[var(--filter-accent)]"
                    />
                    <input
                      ref={catNameInputRef}
                      type="text"
                      aria-label="Nombre de categoría"
                      value={catName}
                      onChange={(e) => setCatName(e.target.value)}
                      placeholder={editingCatId ? 'Editar nombre...' : 'Nueva categoría...'}
                      className="min-h-[38px] flex-1 rounded-lg border border-white/12 bg-[#0b0d10] px-2.5 py-1.5 text-xs text-[#f3f5f8] placeholder:text-[#8b95a7] focus:border-[var(--filter-accent)]"
                    />
                  </div>
                  <select
                    aria-label="Tipo de categoría"
                    value={catType}
                    onChange={(e) => setCatType(e.target.value as 'expense' | 'income' | 'both')}
                    className="min-h-[38px] rounded-lg border border-white/12 bg-[#0b0d10] px-2.5 py-1.5 text-xs text-[#f3f5f8] focus:border-[var(--filter-accent)] sm:col-span-4"
                  >
                    <option value="expense">Gasto</option>
                    <option value="income">Ingreso</option>
                    <option value="both">Ambos</option>
                  </select>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap gap-1.5">
                    {SWATCHES.map((s) => (
                      <button
                        key={s.hex}
                        type="button"
                        aria-label={`Color de categoría ${s.label}`}
                        aria-pressed={catColor === s.hex}
                        onClick={() => setCatColor(s.hex)}
                        className={`h-11 w-11 rounded-full border transition sm:h-9 sm:w-9 ${
                          catColor === s.hex
                            ? 'scale-105 border-white ring-2 ring-[var(--filter-accent)]'
                            : 'border-white/20 hover:border-white/50'
                        }`}
                        style={{ backgroundColor: s.hex }}
                      />
                    ))}
                  </div>
                  <div className="flex gap-1.5">
                    {editingCatId && (
                      <button
                        type="button"
                        onClick={resetCatForm}
                        className="min-h-[36px] rounded-lg border border-white/12 px-3 py-1 text-xs text-[#d3dae6] hover:bg-white/8"
                      >
                        Cancelar
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={saving}
                      className="min-h-[36px] rounded-lg bg-[var(--action-bg)] px-3.5 py-1 text-xs font-semibold text-[var(--action-ink)] hover:bg-[var(--action-bg-hover)] disabled:opacity-50"
                    >
                      {editingCatId ? 'Actualizar' : 'Agregar'}
                    </button>
                  </div>
                </div>
              </form>

              <div className="max-h-72 divide-y divide-white/8 overflow-y-auto rounded-xl border border-white/10 bg-[#0b0d10]">
                {categories.map((cat) => (
                  <div
                    key={cat.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: cat.color }}
                      />
                      <span>{cat.icon}</span>
                      <span className="truncate font-medium text-[#f3f5f8]">{cat.name}</span>
                      <span className="text-xs text-[#8b95a7]">
                        · {cat.type === 'income' ? 'Ingreso' : cat.type === 'both' ? 'Ambos' : 'Gasto'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label={`Editar categoría ${cat.name}`}
                        onClick={() => {
                          setEditingCatId(cat.id);
                          setCatIcon(cat.icon);
                          setCatName(cat.name);
                          setCatType(cat.type);
                          setCatColor(cat.color);
                          window.requestAnimationFrame(() => catNameInputRef.current?.focus());
                        }}
                        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-white/8 hover:text-white sm:min-h-[36px] sm:min-w-[36px]"
                        title="Editar"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Eliminar categoría ${cat.name}`}
                        onClick={() => {
                          setDeleteError('');
                          setPendingConfirm({ kind: 'category', item: cat });
                        }}
                        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-rose-400/15 hover:text-[var(--negative)] sm:min-h-[36px] sm:min-w-[36px]"
                        title="Eliminar"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'tags' && (
            <div
              id={`${baseId}-panel-tags`}
              role="tabpanel"
              aria-labelledby={`${baseId}-tab-tags`}
              className="space-y-3"
            >
              <form
                onSubmit={handleTagSubmit}
                noValidate
                className="space-y-2.5 rounded-xl border border-white/10 bg-[#0e1116] p-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={tagNameInputRef}
                    type="text"
                    aria-label="Nombre de etiqueta"
                    value={tagName}
                    onChange={(e) => setTagName(e.target.value)}
                    placeholder={editingTagId ? 'Editar etiqueta...' : 'Nueva etiqueta (ej. viaje)'}
                    className="min-h-[38px] min-w-[180px] flex-1 rounded-lg border border-white/12 bg-[#0b0d10] px-2.5 py-1.5 text-xs text-[#f3f5f8] placeholder:text-[#8b95a7] focus:border-[var(--filter-accent)]"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {SWATCHES.map((s) => (
                      <button
                        key={s.hex}
                        type="button"
                        aria-label={`Color de etiqueta ${s.label}`}
                        aria-pressed={tagColor === s.hex}
                        onClick={() => setTagColor(s.hex)}
                        className={`h-11 w-11 rounded-full border transition sm:h-9 sm:w-9 ${
                          tagColor === s.hex
                            ? 'scale-105 border-white ring-2 ring-[var(--filter-accent)]'
                            : 'border-white/20 hover:border-white/50'
                        }`}
                        style={{ backgroundColor: s.hex }}
                      />
                    ))}
                  </div>
                  {editingTagId && (
                    <button
                      type="button"
                      onClick={resetTagForm}
                      className="min-h-[36px] rounded-lg border border-white/12 px-3 py-1 text-xs text-[#d3dae6] hover:bg-white/8"
                    >
                      Cancelar
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={saving}
                    className="min-h-[36px] rounded-lg bg-[var(--action-bg)] px-3.5 py-1.5 text-xs font-semibold text-[var(--action-ink)] hover:bg-[var(--action-bg-hover)] disabled:opacity-50"
                  >
                    {editingTagId ? 'Actualizar' : 'Agregar'}
                  </button>
                </div>
              </form>

              <div className="max-h-72 divide-y divide-white/8 overflow-y-auto rounded-xl border border-white/10 bg-[#0b0d10]">
                {tags.length === 0 ? (
                  <p className="p-4 text-center text-xs text-[#8b95a7]">Sin etiquetas creadas.</p>
                ) : (
                  tags.map((tag) => (
                    <div
                      key={tag.id}
                      className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: tag.color }}
                        />
                        <span className="font-medium text-[#f3f5f8]">#{tag.name}</span>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          aria-label={`Editar etiqueta ${tag.name}`}
                          onClick={() => {
                            setEditingTagId(tag.id);
                            setTagName(tag.name);
                            setTagColor(tag.color);
                            window.requestAnimationFrame(() => tagNameInputRef.current?.focus());
                          }}
                          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-white/8 hover:text-white sm:min-h-[36px] sm:min-w-[36px]"
                          title="Editar"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Eliminar etiqueta ${tag.name}`}
                          onClick={() => {
                            setDeleteError('');
                            setPendingConfirm({ kind: 'tag', item: tag });
                          }}
                          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-rose-400/15 hover:text-[var(--negative)] sm:min-h-[36px] sm:min-w-[36px]"
                          title="Eliminar"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === 'recurring' && (
            <div
              id={`${baseId}-panel-recurring`}
              role="tabpanel"
              aria-labelledby={`${baseId}-tab-recurring`}
              className="space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-[#a1a9b8]">
                  Suscripciones, gastos fijos e ingresos mensuales en cuentas líquidas o tarjetas.
                </p>
                <button
                  type="button"
                  disabled={accounts.length === 0}
                  onClick={onCreateRecurring}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[var(--action-bg)] px-3.5 py-2 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Nuevo fijo
                </button>
              </div>

              {recurringItems.length === 0 ? (
                <p className="rounded-xl border border-dashed border-white/15 p-6 text-center text-xs text-[#a1a9b8]">
                  No tenés movimientos fijos ni suscripciones cargadas todavía.
                </p>
              ) : (
                <div className="max-h-80 divide-y divide-white/8 overflow-y-auto rounded-xl border border-white/10 bg-[#0b0d10]">
                  {recurringItems.map((item) => {
                    const acc = accounts.find((a) => a.id === item.account_id);
                    const isRecIncome = item.type === 'income';
                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 px-3 py-2.5 text-xs"
                      >
                        <div
                          className={`min-w-0 ${
                            item.active === 1 ? 'text-[#f3f5f8]' : 'text-[#8b95a7] line-through'
                          }`}
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="truncate font-semibold">{item.name}</p>
                            {isRecIncome && (
                              <span className="rounded-md border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.2 text-[11px] font-medium text-[#34d399]">
                                Ingreso fijo
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-[#8b95a7]">
                            {acc?.name ?? item.account_id}
                            {item.start_month ? ` · desde ${formatMonthEs(item.start_month)}` : ''}
                            {item.day_of_month ? ` · día ${item.day_of_month}` : ''}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <span
                            className={`mr-1 font-semibold tabular-nums ${
                              isRecIncome ? 'text-[#34d399]' : 'text-[#f3f5f8]'
                            }`}
                          >
                            {isRecIncome ? '+' : ''}
                            {formatMoney(item.amount, item.currency)}
                          </span>
                          <button
                            type="button"
                            aria-label={`Editar ${item.name}`}
                            onClick={() => onEditRecurring(item)}
                            title="Editar"
                            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-white/8 hover:text-white sm:min-h-[36px] sm:min-w-[36px]"
                          >
                            <Pencil className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            aria-label={item.active === 1 ? `Pausar ${item.name}` : `Activar ${item.name}`}
                            onClick={async () => {
                              setError('');
                              try {
                                await onToggleRecurring(item.id, item.active === 1 ? 0 : 1);
                              } catch (err) {
                                setError(
                                  err instanceof Error
                                    ? err.message
                                    : 'No se pudo actualizar el gasto fijo'
                                );
                              }
                            }}
                            title={item.active === 1 ? 'Pausar' : 'Activar'}
                            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-white/8 hover:text-white sm:min-h-[36px] sm:min-w-[36px]"
                          >
                            {item.active === 1 ? (
                              <Pause className="h-4 w-4" />
                            ) : (
                              <Play className="h-4 w-4" />
                            )}
                          </button>
                          <button
                            type="button"
                            aria-label={`Eliminar ${item.name}`}
                            onClick={() => {
                              setDeleteError('');
                              setPendingConfirm({ kind: 'recurring', item });
                            }}
                            title="Eliminar"
                            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-rose-400/15 hover:text-[var(--negative)] sm:min-h-[36px] sm:min-w-[36px]"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === 'fx' && (
            <div
              id={`${baseId}-panel-fx`}
              role="tabpanel"
              aria-labelledby={`${baseId}-tab-fx`}
              className="space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[var(--bg-canvas)] p-3.5">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Coins className="h-4 w-4 text-[var(--positive)]" aria-hidden="true" />
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      Cotización activa
                    </span>
                    <span className="rounded-md border border-white/12 bg-[var(--bg-surface-elevated)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                      {fx?.source_label ?? 'MEP'}
                    </span>
                    {fx?.is_stale && (
                      <span className="rounded-md border border-amber-400/35 bg-amber-400/12 px-1.5 py-0.5 text-[11px] font-medium text-[var(--warning)]">
                        Caché
                      </span>
                    )}
                  </div>
                  <p className="mt-1.5 text-base font-bold text-[var(--text-primary)] tabular-nums">
                    {fx?.usd_to_ars
                      ? `1 USD = ${formatMoney(fx.usd_to_ars, 'ARS')}`
                      : 'Sin cotización USD'}
                    {fx?.brl_to_ars ? (
                      <span className="ml-3 text-xs font-medium text-[var(--text-secondary)]">
                        1 BRL = {formatMoney(fx.brl_to_ars, 'ARS')}
                      </span>
                    ) : null}
                  </p>
                  <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                    DolarAPI · {formatFxTimestamp(fx?.fetched_at)}
                  </p>
                </div>

                {onUpdateFxSettings && (
                  <button
                    type="button"
                    disabled={refreshingFx || saving}
                    onClick={() => void handleRefreshFx()}
                    className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-xl border border-white/12 bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition hover:border-white/25 hover:bg-[var(--bg-surface-elevated)] disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${refreshingFx ? 'animate-spin text-[var(--filter-ink)]' : ''}`}
                      aria-hidden="true"
                    />
                    {refreshingFx ? 'Actualizando...' : 'Actualizar ahora'}
                  </button>
                )}
              </div>

              <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                Esta cotización se usa para estimar en ARS tus gastos en USD/BRL, compras con TC y la
                proyección futura. Los saldos reales por cuenta y los pagos hechos directamente en
                pesos no se alteran.
              </p>

              <form onSubmit={handleFxSubmit} className="space-y-4">
                <fieldset className="space-y-2">
                  <legend className="text-xs font-medium text-[var(--text-secondary)]">
                    Referencia para USD
                  </legend>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {FX_OPTIONS.map((opt) => {
                      const selected = fxSource === opt.id;
                      const liveRate =
                        opt.id !== 'manual' ? fx?.available_usd_rates?.[opt.id]?.venta : null;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          onClick={() => {
                            setFxSource(opt.id);
                            setError('');
                          }}
                          className={`flex items-start justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition ${
                            selected
                              ? 'border-[var(--filter-border)] bg-[var(--filter-surface)]'
                              : 'border-white/10 bg-[var(--bg-canvas)] hover:border-white/20 hover:bg-white/[0.03]'
                          }`}
                        >
                          <div className="min-w-0">
                            <p
                              className={`text-xs font-semibold ${
                                selected ? 'text-[var(--filter-ink)]' : 'text-[var(--text-primary)]'
                              }`}
                            >
                              {opt.label}
                            </p>
                            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">{opt.hint}</p>
                          </div>
                          {liveRate ? (
                            <span className="shrink-0 text-xs font-bold text-[var(--text-primary)] tabular-nums">
                              {formatMoney(liveRate, 'ARS')}
                            </span>
                          ) : opt.id === 'manual' && fx?.usd_manual_rate ? (
                            <span className="shrink-0 text-xs font-bold text-[var(--text-primary)] tabular-nums">
                              {formatMoney(fx.usd_manual_rate, 'ARS')}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor={`${baseId}-fx-usd-manual`}
                      className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                    >
                      Cotización USD manual {fxSource === 'manual' ? '(obligatoria)' : '(opcional)'}
                    </label>
                    <input
                      id={`${baseId}-fx-usd-manual`}
                      type="number"
                      step="0.01"
                      min="0"
                      value={fxUsdManual}
                      onChange={(e) => setFxUsdManual(e.target.value)}
                      placeholder={
                        fx?.available_usd_rates?.mep?.venta
                          ? `Ej. ${fx.available_usd_rates.mep.venta}`
                          : 'Ej. 1250'
                      }
                      className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] tabular-nums focus:border-[var(--filter-accent)]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={`${baseId}-fx-brl-manual`}
                      className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                    >
                      Cotización BRL manual (opcional)
                    </label>
                    <input
                      id={`${baseId}-fx-brl-manual`}
                      type="number"
                      step="0.01"
                      min="0"
                      value={fxBrlManual}
                      onChange={(e) => setFxBrlManual(e.target.value)}
                      placeholder={
                        fx?.available_brl_rate?.venta
                          ? `Automática: ${formatMoney(fx.available_brl_rate.venta, 'ARS')}`
                          : 'Vacío = automática'
                      }
                      className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] tabular-nums focus:border-[var(--filter-accent)]"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="submit"
                    disabled={saving || !isFxDirty}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[var(--action-bg)] px-4 py-2 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {saving ? 'Guardando...' : 'Guardar cotización'}
                  </button>
                </div>
              </form>
            </div>
          )}

          <div className="border-t border-white/10 pt-3">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                aria-expanded={botHelpOpen}
                onClick={() => setBotHelpOpen((prev) => !prev)}
                className="flex min-h-[36px] flex-1 items-center justify-between rounded-xl px-1 text-xs font-medium text-[#a1a9b8] hover:text-[#f3f5f8]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <MessageSquareText className="h-3.5 w-3.5" aria-hidden="true" />
                  Atajos del bot de Telegram
                </span>
                {botHelpOpen ? (
                  <ChevronUp className="h-4 w-4" />
                ) : (
                  <ChevronDown className="h-4 w-4" />
                )}
              </button>
              {onOpenHelp && (
                <button
                  type="button"
                  onClick={onOpenHelp}
                  className="inline-flex min-h-[40px] shrink-0 items-center rounded-xl border border-white/12 bg-[var(--bg-surface-subtle)] px-3 py-1 text-xs font-medium text-[var(--text-primary)] transition hover:border-white/25 hover:bg-[var(--bg-surface-elevated)] sm:min-h-[36px]"
                >
                  Guía y atajos (?)
                </button>
              )}
            </div>
            {botHelpOpen && (
              <div className="mt-2 space-y-1.5 rounded-xl border border-white/8 bg-[#0b0d10] p-3 text-xs text-[#a1a9b8]">
                <p>
                  Enviá texto, audio o foto de ticket para registrar al instante (ej.{' '}
                  <span className="text-[#f3f5f8]">“Café 3500 #hormiga”</span> o{' '}
                  <span className="text-[#f3f5f8]">“Zapatillas 120k en 3 cuotas”</span>).
                </p>
                <p className="text-[#8b95a7]">
                  Comandos rápidos: <code className="text-[#d3dae6]">/resumen</code>,{' '}
                  <code className="text-[#d3dae6]">/saldos</code>,{' '}
                  <code className="text-[#d3dae6]">/cuentas</code>,{' '}
                  <code className="text-[#d3dae6]">/fijos</code>,{' '}
                  <code className="text-[#d3dae6]">/futuro</code>,{' '}
                  <code className="text-[#d3dae6]">/ultimos</code>,{' '}
                  <code className="text-[#d3dae6]">/ayuda</code>.
                </p>
              </div>
            )}
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(pendingConfirm)}
        title={
          pendingConfirm?.kind === 'category'
            ? 'Eliminar categoría'
            : pendingConfirm?.kind === 'tag'
              ? 'Eliminar etiqueta'
              : 'Eliminar gasto fijo'
        }
        message={
          pendingConfirm?.kind === 'category'
            ? `¿Eliminar categoría "${pendingConfirm.item.name}"?`
            : pendingConfirm?.kind === 'tag'
              ? `¿Eliminar etiqueta #${pendingConfirm.item.name}?`
              : pendingConfirm?.kind === 'recurring'
                ? `¿Eliminar "${pendingConfirm.item.name}"? Los pagos ya registrados no se borran.`
                : ''
        }
        confirmLabel="Eliminar"
        busy={saving}
        error={deleteError}
        onCancel={() => {
          setDeleteError('');
          setPendingConfirm(null);
        }}
        onConfirm={executeConfirmedDelete}
      />
    </>
  );
}
