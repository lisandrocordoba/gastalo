import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ImagePlus,
  Loader2,
  Pencil,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  extractBatchFromCaptures,
  formatMoney,
  type CreateTransactionPayload,
} from '../api';
import type {
  AccountWithBalance,
  BatchExtractionResult,
  Category,
  ExtractedBatchItem,
  Tag,
} from '../types';
import {
  formatBatchConsolidatedDescription,
  MAX_BATCH_CAPTURES,
  resolveBatchLastDayOfMonth,
  sumExtractedItemsExact,
  type LocalCaptureFile,
} from '../utils/batchCapture';
import { formatShortDateEs } from '../utils/format';

export interface BatchManualPrefill {
  type: 'expense' | 'income';
  amount: number;
  accountId: string;
  categoryId: string;
  description: string;
  occurredAt: string;
  tags: string[];
}

interface Props {
  accounts: AccountWithBalance[];
  categories: Category[];
  tags: Tag[];
  defaultDate: string;
  captures: LocalCaptureFile[];
  captureError: string;
  onAddFiles: (files: File[] | Blob[]) => Promise<void>;
  onRemoveCapture: (id: string) => void;
  onClearCaptures: () => void;
  onSaveConsolidated: (payload: CreateTransactionPayload) => Promise<void>;
  onApplyToManualForm: (prefill: BatchManualPrefill) => void;
  onBusyChange?: (busy: boolean) => void;
  onExtractedChange?: (hasExtraction: boolean) => void;
}

export function BatchCapturePanel({
  accounts,
  categories,
  tags,
  defaultDate,
  captures,
  captureError,
  onAddFiles,
  onRemoveCapture,
  onClearCaptures,
  onSaveConsolidated,
  onApplyToManualForm,
  onBusyChange,
  onExtractedChange,
}: Props) {
  const [hint, setHint] = useState('');
  const [dragging, setDragging] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const [extraction, setExtraction] = useState<BatchExtractionResult | null>(null);
  const [items, setItems] = useState<ExtractedBatchItem[]>([]);
  const [analyzedSignature, setAnalyzedSignature] = useState('');
  const [editingAmountId, setEditingAmountId] = useState<string | null>(null);
  const [editingAmountValue, setEditingAmountValue] = useState('');

  const [txType, setTxType] = useState<'expense' | 'income'>('expense');
  const [accountId, setAccountId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [baseDescription, setBaseDescription] = useState('');
  const [description, setDescription] = useState('');
  const [descriptionTouched, setDescriptionTouched] = useState(false);
  const [occurredAt, setOccurredAt] = useState(defaultDate);
  const [dateTouched, setDateTouched] = useState(false);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const baseId = useId();

  const currentSignature = useMemo(
    () => `${captures.map((c) => c.id).join(',')}::${hint.trim()}`,
    [captures, hint]
  );
  const capturesChangedAfterAnalysis = Boolean(
    extraction && analyzedSignature && currentSignature !== analyzedSignature
  );

  useEffect(() => {
    onBusyChange?.(analyzing || saving);
  }, [analyzing, saving, onBusyChange]);

  useEffect(() => {
    onExtractedChange?.(Boolean(extraction));
  }, [extraction, onExtractedChange]);

  useEffect(() => {
    if (captures.length === 0) {
      setExtraction(null);
      setItems([]);
      setAnalyzedSignature('');
      setEditingAmountId(null);
    }
  }, [captures.length]);

  const selectedAccount = accounts.find((a) => a.id === accountId);
  const targetCurrency = selectedAccount?.currency ?? extraction?.suggested_currency ?? 'ARS';

  const compatibleCategories = useMemo(
    () =>
      categories.filter((c) =>
        txType === 'income'
          ? c.type === 'income' || c.type === 'both'
          : c.type === 'expense' || c.type === 'both'
      ),
    [categories, txType]
  );

  const includedItems = useMemo(() => items.filter((it) => it.included), [items]);
  const includedCount = includedItems.length;
  const duplicateCount = useMemo(() => items.filter((it) => it.is_duplicate).length, [items]);
  const excludedCount = items.length - includedCount;

  const liveTotal = useMemo(
    () => sumExtractedItemsExact(items, targetCurrency),
    [items, targetCurrency]
  );

  const currencyMismatchCount = useMemo(
    () =>
      includedItems.filter((it) => it.currency.toUpperCase() !== targetCurrency.toUpperCase())
        .length,
    [includedItems, targetCurrency]
  );

  useEffect(() => {
    if (!extraction || descriptionTouched) return;
    setDescription(formatBatchConsolidatedDescription(baseDescription, includedCount));
  }, [extraction, baseDescription, includedCount, descriptionTouched]);

  useEffect(() => {
    if (!extraction || dateTouched) return;
    setOccurredAt(resolveBatchLastDayOfMonth(items, extraction.suggested_occurred_at || defaultDate));
  }, [extraction, items, dateTouched, defaultDate]);

  const handleAnalyze = async () => {
    if (captures.length === 0 || analyzing || saving) return;
    setAnalyzing(true);
    setError('');
    setEditingAmountId(null);
    try {
      const res = await extractBatchFromCaptures({
        images: captures.map((c) => ({ base64: c.base64, mimeType: c.mimeType })),
        hint: hint.trim() || undefined,
      });
      const ex = res.extraction;
      setExtraction(ex);
      setItems(ex.items);
      setAnalyzedSignature(currentSignature);
      setTxType(ex.suggested_type);

      const fallbackAcc =
        accounts.find((a) => a.id === ex.suggested_account_id) ??
        accounts.find((a) => a.currency === ex.suggested_currency && a.is_default === 1) ??
        accounts.find((a) => a.currency === ex.suggested_currency && a.type !== 'credit_card') ??
        accounts[0];
      setAccountId(fallbackAcc?.id ?? '');

      const fallbackCat =
        categories.find((c) => c.id === ex.suggested_category_id) ??
        categories.find((c) =>
          ex.suggested_type === 'income'
            ? c.id === 'otros_ingresos' || c.type === 'income'
            : c.id === 'otros' || c.type === 'expense'
        );
      setCategoryId(fallbackCat?.id ?? '');

      setBaseDescription(ex.suggested_description);
      setDescription(formatBatchConsolidatedDescription(ex.suggested_description, ex.included_count));
      setDescriptionTouched(false);
      setOccurredAt(resolveBatchLastDayOfMonth(ex.items, ex.suggested_occurred_at || defaultDate));
      setDateTouched(false);
      setSelectedTags(ex.suggested_tags);

      if (ex.items.length === 0) {
        setError(
          'No se detectaron movimientos individuales en las capturas. Probá con capturas más nítidas o acercando la lista.'
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron analizar las capturas.');
    } finally {
      setAnalyzing(false);
    }
  };

  const toggleItem = (id: string) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, included: !it.included } : it)));
  };

  const startEditingAmount = (item: ExtractedBatchItem) => {
    setEditingAmountId(item.id);
    setEditingAmountValue(String(item.amount));
  };

  const commitEditingAmount = (id: string) => {
    const clean = editingAmountValue.trim().replace(',', '.');
    const parsed = Number(clean);
    if (Number.isFinite(parsed) && parsed > 0) {
      const rounded = Math.round(parsed * 100) / 100;
      setItems((prev) => prev.map((it) => (it.id === id ? { ...it, amount: rounded } : it)));
    }
    setEditingAmountId(null);
  };

  const allIncluded = items.length > 0 && includedCount === items.length;

  const handleToggleAll = () => {
    if (allIncluded) {
      // Restore smart defaults (excluding duplicates / rejected / auto-excluded)
      setItems((prev) =>
        prev.map((it) => ({
          ...it,
          included: !it.is_duplicate && it.status !== 'rejected' && !it.exclude_reason,
        }))
      );
    } else {
      setItems((prev) => prev.map((it) => ({ ...it, included: true })));
    }
  };

  const handleSelectType = (next: 'expense' | 'income') => {
    setTxType(next);
    const currentCat = categories.find((c) => c.id === categoryId);
    const compat = currentCat && (currentCat.type === next || currentCat.type === 'both');
    if (!compat) {
      const fallback = categories.find((c) => c.type === next || c.type === 'both');
      setCategoryId(fallback?.id ?? '');
    }
  };

  const handleSave = async () => {
    if (saving || analyzing) return;
    if (includedCount === 0 || liveTotal <= 0) {
      setError('Seleccioná al menos un ítem con monto válido en la moneda de la cuenta.');
      return;
    }
    if (!accountId) {
      setError('Elegí una cuenta para registrar el movimiento.');
      return;
    }
    const cleanDesc = description.trim();
    if (!cleanDesc) {
      setError('Ingresá una descripción para el movimiento agrupado.');
      return;
    }

    setSaving(true);
    setError('');
    try {
      await onSaveConsolidated({
        type: txType,
        amount: liveTotal,
        currency: targetCurrency,
        account_id: accountId,
        category_id: categoryId || null,
        description: cleanDesc.slice(0, 140),
        occurred_at: occurredAt || defaultDate,
        tags: selectedTags,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar el movimiento.');
    } finally {
      setSaving(false);
    }
  };

  const activeError = error || captureError;

  return (
    <div className="space-y-3.5">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!dragging) setDragging(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          setDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const dropped = Array.from(e.dataTransfer.files).filter((f) =>
            f.type.startsWith('image/')
          );
          if (dropped.length > 0) {
            setError('');
            void onAddFiles(dropped);
          }
        }}
        className={`rounded-2xl border border-dashed p-3.5 transition ${
          dragging
            ? 'border-[var(--filter-accent)] bg-[var(--filter-surface)]'
            : 'border-white/15 bg-[var(--bg-canvas)]'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          multiple
          className="sr-only"
          onChange={(e) => {
            const picked = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            if (picked.length > 0) {
              setError('');
              void onAddFiles(picked);
            }
          }}
        />

        {captures.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-3 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-[var(--bg-surface-subtle)] text-[var(--filter-ink)]">
              <Upload className="h-4 w-4" aria-hidden="true" />
            </div>
            <p className="mt-2 text-xs font-medium text-[var(--text-primary)]">
              Pegá tus capturas con{' '}
              <kbd className="rounded border border-white/15 bg-[var(--bg-surface-elevated)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]">
                Ctrl+V
              </kbd>{' '}
              o arrastralas acá
            </p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Hasta {MAX_BATCH_CAPTURES} imágenes (PNG, JPG, WEBP) · deduplica filas repetidas y suma exacto
            </p>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="mt-3 inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-white/12 bg-[var(--bg-surface-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition hover:border-white/25 hover:bg-[var(--bg-surface-elevated)]"
            >
              <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
              Elegir imágenes
            </button>
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--text-secondary)] tabular-nums">
                {captures.length} de {MAX_BATCH_CAPTURES}{' '}
                {captures.length === 1 ? 'captura lista' : 'capturas listas'} · podés seguir pegando con{' '}
                <kbd className="rounded border border-white/15 bg-[var(--bg-surface-elevated)] px-1 py-0.5 font-mono text-[10px] text-[var(--text-subtle)]">
                  Ctrl+V
                </kbd>
              </span>
              <button
                type="button"
                disabled={analyzing || saving}
                onClick={onClearCaptures}
                className="inline-flex min-h-[28px] items-center gap-1 rounded-lg px-2 py-0.5 text-xs text-[var(--text-muted)] transition hover:bg-white/6 hover:text-[var(--text-primary)] disabled:opacity-40"
              >
                <Trash2 className="h-3 w-3" aria-hidden="true" />
                Limpiar
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
              {captures.map((cap, idx) => (
                <div
                  key={cap.id}
                  className="group relative aspect-square overflow-hidden rounded-xl border border-white/12 bg-[var(--bg-surface-subtle)]"
                >
                  <img
                    src={cap.previewUrl}
                    alt={`Captura ${idx + 1}: ${cap.name}`}
                    className="h-full w-full object-cover"
                  />
                  <span className="absolute left-1 top-1 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-semibold text-white tabular-nums">
                    #{idx + 1}
                  </span>
                  <button
                    type="button"
                    disabled={analyzing || saving}
                    onClick={() => onRemoveCapture(cap.id)}
                    aria-label={`Quitar captura ${idx + 1}`}
                    className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-black/80 text-white transition hover:bg-rose-500 disabled:opacity-40"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              {captures.length < MAX_BATCH_CAPTURES && (
                <button
                  type="button"
                  disabled={analyzing || saving}
                  onClick={() => fileInputRef.current?.click()}
                  aria-label="Agregar más capturas"
                  className="flex aspect-square flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-white/15 bg-white/[0.02] text-[var(--text-muted)] transition hover:border-white/30 hover:bg-white/[0.05] hover:text-[var(--text-primary)] disabled:opacity-40"
                >
                  <ImagePlus className="h-4 w-4" aria-hidden="true" />
                  <span className="text-[11px] font-medium">Agregar</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="flex-1">
          <label htmlFor={`${baseId}-hint`} className="sr-only">
            Pista opcional para la IA
          </label>
          <input
            id={`${baseId}-hint`}
            type="text"
            value={hint}
            onChange={(e) => setHint(e.target.value)}
            maxLength={240}
            disabled={analyzing || saving}
            placeholder="Pista opcional (ej. transporte noviembre, rendimientos del mes)"
            className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--filter-accent)] disabled:opacity-50"
          />
        </div>
        <button
          type="button"
          disabled={captures.length === 0 || analyzing || saving}
          onClick={() => void handleAnalyze()}
          className={`inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
            !extraction || capturesChangedAfterAnalysis
              ? 'bg-[var(--action-bg)] text-[var(--action-ink)] hover:bg-[var(--action-bg-hover)]'
              : 'border border-white/15 bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] hover:border-white/25'
          }`}
        >
          {analyzing ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              Analizando...
            </>
          ) : (
            <>
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              {extraction
                ? capturesChangedAfterAnalysis
                  ? `Re-analizar (${captures.length})`
                  : 'Re-analizar'
                : `Analizar y sumar${captures.length > 0 ? ` (${captures.length})` : ''}`}
            </>
          )}
        </button>
      </div>

      {activeError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs text-[var(--negative)]"
        >
          {activeError}
        </div>
      )}

      {extraction && items.length > 0 && (
        <div className="space-y-3.5 border-t border-white/10 pt-3.5">
          {capturesChangedAfterAnalysis && (
            <div className="flex items-center gap-2 rounded-xl border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-xs text-[var(--warning)]">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Cambiaste las capturas o la pista. Tocá «Re-analizar» para actualizar la lista.</span>
            </div>
          )}

          {(extraction.warnings.length > 0 || currencyMismatchCount > 0) && (
            <div className="space-y-1 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-[var(--warning)]">
              {extraction.warnings.map((w, i) => (
                <p key={i}>{w}</p>
              ))}
              {currencyMismatchCount > 0 && (
                <p>
                  Hay {currencyMismatchCount}{' '}
                  {currencyMismatchCount === 1 ? 'ítem seleccionado' : 'ítems seleccionados'} en otra
                  moneda; el total suma solo {targetCurrency} (moneda de la cuenta elegida).
                </p>
              )}
            </div>
          )}

          <div className="rounded-2xl border border-white/10 bg-[var(--bg-surface-subtle)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-semibold text-[var(--text-primary)] tabular-nums">
                    {includedCount} de {items.length} seleccionados
                  </span>
                  {duplicateCount > 0 && (
                    <span className="rounded-md border border-white/12 bg-[var(--bg-surface-elevated)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] tabular-nums">
                      {duplicateCount} {duplicateCount === 1 ? 'duplicado' : 'duplicados'}
                    </span>
                  )}
                  {excludedCount > duplicateCount && (
                    <span className="rounded-md border border-amber-400/30 bg-amber-400/10 px-1.5 py-0.5 text-[11px] text-[var(--warning)] tabular-nums">
                      {excludedCount - duplicateCount} excl.
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  Destildá falsos positivos o tocá un monto para corregirlo
                </p>
              </div>
              <div className="text-right">
                <p className="text-[11px] text-[var(--text-muted)]">Total exacto</p>
                <p
                  className={`text-lg font-bold tracking-tight tabular-nums ${
                    txType === 'income' ? 'text-[var(--positive)]' : 'text-[var(--text-primary)]'
                  }`}
                >
                  {formatMoney(liveTotal, targetCurrency)}
                </p>
              </div>
            </div>

            {excludedCount > 0 || allIncluded ? (
              <div className="mt-2 flex justify-end border-t border-white/8 pt-2">
                <button
                  type="button"
                  onClick={handleToggleAll}
                  className="text-[11px] font-medium text-[var(--filter-ink)] hover:underline"
                >
                  {allIncluded ? 'Volver a selección sugerida' : 'Seleccionar todos'}
                </button>
              </div>
            ) : null}

            <div className="mt-2 max-h-56 divide-y divide-white/8 overflow-y-auto pr-1">
              {items.map((item) => {
                const isEditingAmt = editingAmountId === item.id;
                return (
                  <div
                    key={item.id}
                    className={`flex items-center justify-between gap-2 py-2 text-xs transition ${
                      item.included ? 'opacity-100' : 'opacity-55'
                    }`}
                  >
                    <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={item.included}
                        onChange={() => toggleItem(item.id)}
                        className="mt-0.5 h-4 w-4 shrink-0 rounded border-white/25 bg-[var(--bg-canvas)] accent-[var(--filter-accent)]"
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`truncate font-medium text-[var(--text-primary)] ${
                              !item.included ? 'line-through' : ''
                            }`}
                          >
                            {item.merchant}
                          </span>
                          {item.is_duplicate ? (
                            <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                              Duplicado
                            </span>
                          ) : item.exclude_reason ? (
                            <span className="rounded border border-amber-400/30 bg-amber-400/10 px-1.5 py-0.5 text-[10px] font-medium text-[var(--warning)]">
                              {item.exclude_reason}
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-[var(--text-muted)] tabular-nums">
                          {item.date ? formatShortDateEs(item.date) : 'Sin fecha'}
                          {item.time ? ` · ${item.time}` : ''}
                          {item.detail ? ` · ${item.detail}` : ''}
                          {captures.length > 1 ? ` · #${item.image_index + 1}` : ''}
                        </p>
                      </div>
                    </label>

                    <div className="shrink-0">
                      {isEditingAmt ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            step="0.01"
                            min="0.01"
                            autoFocus
                            value={editingAmountValue}
                            onChange={(e) => setEditingAmountValue(e.target.value)}
                            onBlur={() => commitEditingAmount(item.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                commitEditingAmount(item.id);
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                setEditingAmountId(null);
                              }
                            }}
                            aria-label={`Editar monto de ${item.merchant}`}
                            className="w-24 rounded-lg border border-[var(--filter-accent)] bg-[var(--bg-canvas)] px-2 py-1 text-right text-xs font-semibold text-[var(--text-primary)] tabular-nums"
                          />
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => commitEditingAmount(item.id)}
                            aria-label="Confirmar monto"
                            className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--action-bg)] text-[var(--action-ink)]"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => startEditingAmount(item)}
                          title="Tocá para corregir este monto"
                          className="group/amt inline-flex min-h-[30px] items-center gap-1 rounded-lg px-1.5 py-0.5 font-semibold text-[var(--text-primary)] tabular-nums transition hover:bg-white/8"
                        >
                          <span>{formatMoney(item.amount, item.currency)}</span>
                          <Pencil
                            className="h-3 w-3 text-[var(--text-muted)] opacity-0 transition group-hover/amt:opacity-100"
                            aria-hidden="true"
                          />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="space-y-3 rounded-2xl border border-white/10 bg-[var(--bg-canvas)] p-3">
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-[var(--bg-surface-subtle)] p-1">
              {(['expense', 'income'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={txType === t}
                  onClick={() => handleSelectType(t)}
                  className={`min-h-[34px] rounded-lg py-1 text-xs font-medium transition ${
                    txType === t
                      ? 'bg-[var(--action-bg)] font-semibold text-[var(--action-ink)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {t === 'expense' ? 'Gasto agrupado' : 'Ingreso agrupado'}
                </button>
              ))}
            </div>

            <div>
              <label
                htmlFor={`${baseId}-desc`}
                className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
              >
                Descripción
              </label>
              <input
                id={`${baseId}-desc`}
                type="text"
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                  setDescriptionTouched(true);
                }}
                maxLength={140}
                className="min-h-[38px] w-full rounded-xl border border-white/12 bg-[var(--bg-surface-subtle)] px-3 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--filter-accent)]"
              />
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div>
                <label
                  htmlFor={`${baseId}-acc`}
                  className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                >
                  Cuenta
                </label>
                <select
                  id={`${baseId}-acc`}
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                  className="min-h-[38px] w-full rounded-xl border border-white/12 bg-[var(--bg-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--filter-accent)]"
                >
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({acc.currency})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor={`${baseId}-cat`}
                  className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                >
                  Categoría
                </label>
                <select
                  id={`${baseId}-cat`}
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className="min-h-[38px] w-full rounded-xl border border-white/12 bg-[var(--bg-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--filter-accent)]"
                >
                  <option value="">Sin categoría</option>
                  {compatibleCategories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.icon} {cat.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor={`${baseId}-date`}
                  className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                >
                  Fecha
                </label>
                <input
                  id={`${baseId}-date`}
                  type="date"
                  value={occurredAt}
                  onChange={(e) => {
                    setOccurredAt(e.target.value);
                    setDateTouched(true);
                  }}
                  className="min-h-[38px] w-full rounded-xl border border-white/12 bg-[var(--bg-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] tabular-nums focus:border-[var(--filter-accent)]"
                />
              </div>
            </div>

            {tags.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-[var(--text-muted)]">Etiquetas:</span>
                {tags.map((t) => {
                  const active = selectedTags.includes(t.id);
                  return (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setSelectedTags((prev) =>
                          prev.includes(t.id) ? prev.filter((id) => id !== t.id) : [...prev, t.id]
                        )
                      }
                      className={`rounded-lg border px-2 py-0.5 text-[11px] font-medium transition ${
                        active
                          ? 'border-[var(--filter-border)] bg-[var(--filter-surface)] text-[var(--filter-ink)]'
                          : 'border-white/10 bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      #{t.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button
              type="button"
              disabled={saving || analyzing || liveTotal <= 0}
              onClick={() =>
                onApplyToManualForm({
                  type: txType,
                  amount: liveTotal,
                  accountId,
                  categoryId,
                  description: description.trim() || baseDescription,
                  occurredAt: occurredAt || defaultDate,
                  tags: selectedTags,
                })
              }
              className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-white/12 bg-[var(--bg-surface-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition hover:border-white/25 hover:text-[var(--text-primary)] disabled:opacity-40"
            >
              <span>Editar en carga manual</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>

            <button
              type="button"
              disabled={saving || analyzing || liveTotal <= 0 || includedCount === 0}
              onClick={() => void handleSave()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--action-bg)] px-4 py-2 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {saving ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  Guardando...
                </>
              ) : (
                <>Guardar ({formatMoney(liveTotal, targetCurrency)})</>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
