import { useRef, useState } from 'react';
import { Banknote, Check, Pencil, Plus, Scale, ShieldCheck, Smartphone, Star, X } from 'lucide-react';
import { formatMoney } from '../api';
import type { AccountWithBalance } from '../types';

interface Props {
  accounts: AccountWithBalance[];
  selectedAccount: string;
  onSelectAccount: (accountId: string) => void;
  onCreateAccount: () => void;
  onEditAccount: (acc: AccountWithBalance) => void;
  onReconcileBalance: (accountId: string, realBalance: number) => Promise<void>;
}

const iconForType = {
  wallet: Smartphone,
  savings: ShieldCheck,
  cash: Banknote,
};

export function AccountsGrid({
  accounts,
  selectedAccount,
  onSelectAccount,
  onCreateAccount,
  onEditAccount,
  onReconcileBalance,
}: Props) {
  const [reconcileId, setReconcileId] = useState<string | null>(null);
  const [draftValue, setDraftValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [reconcileError, setReconcileError] = useState('');
  const reconcileInputRef = useRef<HTMLInputElement>(null);

  const liquidAccounts = accounts.filter((a) => a.type !== 'credit_card');
  const hasSelectedLiquid = liquidAccounts.some((a) => a.id === selectedAccount);

  const startReconcile = (acc: AccountWithBalance) => {
    setReconcileId(acc.id);
    setDraftValue(String(acc.balance));
    setReconcileError('');
    window.requestAnimationFrame(() => {
      reconcileInputRef.current?.focus();
      reconcileInputRef.current?.select();
    });
  };

  const cancelReconcile = () => {
    setReconcileId(null);
    setReconcileError('');
  };

  const submitReconcile = async (accId: string) => {
    const num = Number(draftValue);
    if (!Number.isFinite(num)) {
      setReconcileError('Ingresá un saldo numérico válido.');
      return;
    }
    setSaving(true);
    setReconcileError('');
    try {
      await onReconcileBalance(accId, num);
      cancelReconcile();
    } catch (err) {
      setReconcileError(err instanceof Error ? err.message : 'No se pudo conciliar el saldo');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section id="accounts-section" className="scroll-mt-24">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Cuentas líquidas</h2>
            {hasSelectedLiquid && (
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
            Tocá una cuenta para filtrar movimientos.
          </p>
        </div>
        <button
          type="button"
          onClick={onCreateAccount}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/12 bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition hover:border-white/25 hover:bg-[var(--bg-surface-elevated)] sm:min-h-[34px]"
        >
          <Plus className="h-3.5 w-3.5 text-[var(--positive)]" />
          Nueva cuenta
        </button>
      </div>

      {liquidAccounts.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-white/15 bg-[var(--bg-surface-subtle)] p-4">
          <p className="text-xs text-[var(--text-secondary)]">
            Todavía no agregaste cuentas líquidas (banco, billetera, reservas o efectivo).
          </p>
          <button
            type="button"
            onClick={onCreateAccount}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[var(--action-bg)] px-3.5 py-2 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)]"
          >
            <Plus className="h-3.5 w-3.5" />
            Crear cuenta
          </button>
        </div>
      ) : (
        <div
          className={`grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 ${
            reconcileId ? 'items-start' : 'items-stretch'
          }`}
        >
          {liquidAccounts.map((acc) => {
            const Icon = iconForType[acc.type as keyof typeof iconForType] ?? Smartphone;
            const accent = acc.color || '#64748b';
            const isNegative = acc.balance < 0;
            const isReconciling = reconcileId === acc.id;
            const isSelected = selectedAccount === acc.id;

            const parsedDraft = Number(draftValue);
            const hasValidDraft = draftValue.trim() !== '' && Number.isFinite(parsedDraft);
            const delta = hasValidDraft ? Math.round((parsedDraft - acc.balance) * 100) / 100 : null;

            return (
              <article
                key={acc.id}
                onClick={(e) => {
                  if (isReconciling) return;
                  if ((e.target as HTMLElement).closest('button, input, select, textarea, a, label')) {
                    return;
                  }
                  onSelectAccount(isSelected ? '' : acc.id);
                }}
                className={`flex flex-col justify-between rounded-2xl border bg-[var(--bg-surface)] p-3.5 transition-colors ${
                  !isReconciling ? 'cursor-pointer' : ''
                } ${
                  isSelected
                    ? 'border-[var(--filter-border)] ring-1 ring-[var(--filter-accent)]/65'
                    : 'border-white/10 hover:border-white/22'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    disabled={isReconciling}
                    onClick={() => onSelectAccount(isSelected ? '' : acc.id)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl text-left disabled:cursor-default"
                  >
                    <div
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border"
                      style={{
                        borderColor: `${accent}66`,
                        backgroundColor: `${accent}20`,
                        color: '#f3f5f8',
                      }}
                    >
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-sm font-semibold text-[var(--text-primary)]">
                          {acc.name}
                        </span>
                        {acc.is_default ? (
                          <span title="Cuenta principal" className="inline-flex shrink-0">
                            <Star
                              role="img"
                              className="h-3.5 w-3.5 fill-[#fbbf24] text-[#fbbf24]"
                              aria-label="Cuenta principal"
                            />
                          </span>
                        ) : null}
                        {isSelected && (
                          <span className="shrink-0 rounded-md bg-[var(--filter-surface)] px-1.5 py-0.5 text-xs font-semibold text-[var(--filter-ink)]">
                            Filtrando
                          </span>
                        )}
                      </div>
                      <p className="text-xs uppercase text-[var(--text-muted)]">{acc.currency}</p>
                    </div>
                  </button>

                  {!isReconciling && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onEditAccount(acc);
                      }}
                      aria-label={`Editar ${acc.name}`}
                      title="Editar cuenta"
                      className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-[var(--text-secondary)] transition hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[34px] sm:min-w-[34px]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                {isReconciling ? (
                  <div className="mt-3 space-y-2 border-t border-white/8 pt-2.5">
                    <label
                      htmlFor={`reconcile-${acc.id}`}
                      className="block text-xs font-medium text-[var(--text-subtle)]"
                    >
                      Saldo real actual ({acc.currency})
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        ref={reconcileInputRef}
                        id={`reconcile-${acc.id}`}
                        type="number"
                        step="0.01"
                        value={draftValue}
                        onChange={(e) => setDraftValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            if (delta !== 0) void submitReconcile(acc.id);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            cancelReconcile();
                          }
                        }}
                        className="min-h-[40px] w-full rounded-xl border border-white/15 bg-[var(--bg-canvas)] px-2.5 py-1.5 text-sm text-[var(--text-primary)] tabular-nums focus:border-[var(--filter-accent)] sm:min-h-[38px]"
                      />
                      <button
                        type="button"
                        disabled={saving || delta === 0}
                        onClick={() => void submitReconcile(acc.id)}
                        aria-label="Confirmar conciliación"
                        title={delta === 0 ? 'Sin diferencia para registrar' : 'Confirmar conciliación'}
                        className="inline-flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-xl bg-[var(--action-bg)] text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)] disabled:cursor-not-allowed disabled:opacity-40 sm:min-h-[38px] sm:min-w-[38px]"
                      >
                        <Check className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={cancelReconcile}
                        aria-label="Cancelar conciliación"
                        className="inline-flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-xl border border-white/12 bg-[var(--bg-surface-elevated)] text-[var(--text-subtle)] transition hover:bg-white/10 disabled:opacity-50 sm:min-h-[38px] sm:min-w-[38px]"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                    {delta !== null && (
                      <p className="text-xs tabular-nums text-[var(--text-secondary)]">
                        {delta === 0 ? (
                          'Sin diferencia respecto al saldo registrado'
                        ) : (
                          <>
                            Ajuste a registrar:{' '}
                            <span
                              className={`font-semibold ${
                                delta > 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
                              }`}
                            >
                              {delta > 0 ? '+' : ''}
                              {formatMoney(delta, acc.currency)}
                            </span>
                          </>
                        )}
                      </p>
                    )}
                    {reconcileError && (
                      <p role="alert" className="text-xs text-[var(--negative)]">
                        {reconcileError}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="mt-2.5 flex items-baseline justify-between gap-2">
                    <p
                      className={`text-base font-bold tracking-tight tabular-nums sm:text-lg ${
                        isNegative ? 'text-[var(--negative)]' : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {formatMoney(acc.balance, acc.currency)}
                    </p>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        startReconcile(acc);
                      }}
                      aria-label={`Conciliar saldo de ${acc.name}`}
                      className="inline-flex min-h-[40px] shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[var(--text-secondary)] transition hover:bg-white/[0.06] hover:text-[var(--text-primary)] sm:min-h-[34px]"
                    >
                      <Scale className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Conciliar</span>
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
