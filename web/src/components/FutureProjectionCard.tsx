import { useState } from 'react';
import { CalendarClock, Plus, Settings2, ShieldAlert, ShieldCheck } from 'lucide-react';
import { formatMoney } from '../api';
import type { AccountWithBalance, FutureProjection, RecurringItem } from '../types';
import { buildProjectionMonthMeta, buildProjectionTitle } from '../utils/dashboardViewModel';
import { formatMonthEs } from '../utils/format';

interface Props {
  projection: FutureProjection;
  recurringItems: RecurringItem[];
  accounts: AccountWithBalance[];
  embedded?: boolean;
  showFooterActions?: boolean;
  onAddRecurring: () => void;
  onManageRecurring: () => void;
}

export function FutureProjectionCard({
  projection,
  recurringItems,
  accounts,
  embedded = false,
  showFooterActions = true,
  onAddRecurring,
  onManageRecurring,
}: Props) {
  const [selectedMonthIdx, setSelectedMonthIdx] = useState(0);
  const firstMonth = projection.months[0];
  const activeMonth = projection.months[selectedMonthIdx] ?? firstMonth;
  const hasSavings = accounts.some((a) => a.type === 'savings');
  const hasCommitments = Boolean(
    firstMonth &&
      (firstMonth.total_committed > 0 ||
        firstMonth.recurring_usd_total_amount > 0 ||
        (firstMonth.recurring_brl_total_amount ?? 0) > 0)
  );
  const hasForeignRecurring = Boolean(
    firstMonth &&
      (firstMonth.recurring_usd_total_amount > 0 ||
        (firstMonth.recurring_brl_total_amount ?? 0) > 0)
  );
  const covered = projection.next_month_coverage_delta >= 0;
  const projectionTitle = buildProjectionTitle(accounts);
  const activeRecurringCount = recurringItems.filter((r) => r.active === 1).length;
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const activeMonthRecurring = activeMonth?.recurring ?? [];
  const activeMonthHasRecurring =
    activeMonthRecurring.length > 0 ||
    Boolean(
      activeMonth &&
        (activeMonth.recurring_total_amount > 0 ||
          activeMonth.recurring_usd_total_amount > 0 ||
          (activeMonth.recurring_brl_total_amount ?? 0) > 0)
    );

  return (
    <div
      className={
        embedded
          ? 'flex flex-col gap-3.5'
          : 'flex flex-col gap-4 rounded-2xl border border-white/10 bg-[var(--bg-surface)] p-4'
      }
    >
      {!embedded ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-[var(--text-secondary)]" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">{projectionTitle}</h3>
          </div>

          {!hasSavings ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-[#171b22] px-2.5 py-0.5 text-xs font-medium text-[#a1a9b8]">
              Sin reservas configuradas
            </span>
          ) : !hasCommitments ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-[#171b22] px-2.5 py-0.5 text-xs font-medium text-[#a1a9b8]">
              Sin vencimientos próximos
            </span>
          ) : (
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium tabular-nums ${
                covered
                  ? 'border-emerald-400/35 bg-emerald-400/12 text-[#34d399]'
                  : 'border-amber-400/35 bg-amber-400/12 text-[#fbbf24]'
              }`}
            >
              {covered ? (
                <>
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  {firstMonth ? formatMonthEs(firstMonth.month) : ''} cubierto
                  {hasForeignRecurring ? ' en ARS' : ''} (+
                  {formatMoney(projection.next_month_coverage_delta)})
                </>
              ) : (
                <>
                  <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                  Falta reservar {formatMoney(Math.abs(projection.next_month_coverage_delta))}{' '}
                  {hasForeignRecurring ? 'en ARS ' : ''}para{' '}
                  {firstMonth ? formatMonthEs(firstMonth.month) : ''}
                </>
              )}
            </span>
          )}
        </div>
      ) : (
        hasSavings &&
        hasCommitments && (
          <p className="text-xs text-[var(--text-secondary)] tabular-nums">
            {covered ? (
              <>
                {projectionTitle}:{' '}
                <span className="font-medium text-[#34d399]">
                  margen +{formatMoney(projection.next_month_coverage_delta)}
                  {hasForeignRecurring ? ' (ARS)' : ''}
                </span>
              </>
            ) : (
              <>
                {projectionTitle}:{' '}
                <span className="font-medium text-[#fbbf24]">
                  falta reservar {formatMoney(Math.abs(projection.next_month_coverage_delta))}
                  {hasForeignRecurring ? ' (ARS)' : ''}
                </span>
              </>
            )}
          </p>
        )
      )}

      <div className="-mx-4 grid grid-cols-1 divide-y divide-white/8 border-y border-white/8 bg-[var(--bg-surface-subtle)] sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {projection.months.map((m, idx) => {
          const isSelected = idx === selectedMonthIdx;
          return (
            <button
              key={m.month}
              type="button"
              aria-pressed={isSelected}
              onClick={() => setSelectedMonthIdx(idx)}
              className={`relative px-4 py-3 text-left transition-colors ${
                isSelected
                  ? 'bg-[#141b25] shadow-[inset_0_-2px_0_0_var(--filter-accent)]'
                  : 'hover:bg-white/[0.03]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <p
                  className={`text-xs font-semibold tabular-nums ${
                    isSelected ? 'text-[var(--filter-ink)]' : 'text-[var(--text-subtle)]'
                  }`}
                >
                  {formatMonthEs(m.month)}
                </p>
                {m.installments.length > 0 ? (
                  <span
                    className={`text-xs tabular-nums ${
                      isSelected ? 'font-medium text-[var(--filter-ink)]' : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {m.installments.length} {m.installments.length === 1 ? 'cuota' : 'cuotas'}
                  </span>
                ) : isSelected ? (
                  <span className="text-xs font-medium text-[var(--filter-ink)]">Seleccionado</span>
                ) : null}
              </div>
              <p className="mt-1 text-base font-bold text-[var(--text-primary)] tabular-nums">
                {formatMoney(m.total_committed)}
              </p>
              <p className="mt-0.5 text-xs text-[var(--text-muted)] tabular-nums">
                {buildProjectionMonthMeta(m)}
              </p>
            </button>
          );
        })}
      </div>

      {activeMonth && (
        <div className="space-y-3">
          {activeMonth.installments.length > 0 && (
            <div>
              <p className="mb-1.5 text-xs font-medium text-[var(--text-secondary)]">
                Cuotas activas en {formatMonthEs(activeMonth.month)}
              </p>
              <div className="space-y-1.5">
                {activeMonth.installments.map((inst) => {
                  const instAcc = accMap.get(inst.account_id);
                  const instCurrency = instAcc?.currency ?? 'ARS';
                  return (
                    <div
                      key={`${inst.transaction_id}-${inst.installment_number}`}
                      className="flex items-center justify-between gap-2 text-xs text-[var(--text-subtle)]"
                    >
                      <span className="truncate">
                        {inst.description} ({inst.installment_number}/{inst.installments_total})
                        {instAcc && (
                          <span className="text-[var(--text-muted)]"> · {instAcc.name}</span>
                        )}
                      </span>
                      <span className="shrink-0 font-medium text-[var(--text-primary)] tabular-nums">
                        {formatMoney(inst.installment_amount, instCurrency)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {activeMonthRecurring.length > 0 && (
            <div
              className={activeMonth.installments.length > 0 ? 'border-t border-white/8 pt-2.5' : ''}
            >
              <p className="mb-1.5 text-xs font-medium text-[var(--text-secondary)]">
                Gastos fijos incluidos en {formatMonthEs(activeMonth.month)} (
                {activeMonthRecurring.length})
              </p>
              <div className="space-y-1.5">
                {activeMonthRecurring.map((rec) => {
                  const acc = accMap.get(rec.account_id);
                  return (
                    <div
                      key={rec.id}
                      className="flex items-center justify-between gap-2 text-xs text-[var(--text-subtle)]"
                    >
                      <span className="truncate">
                        {rec.name}
                        <span className="text-[var(--text-muted)]">
                          {' '}
                          · {acc?.name ?? rec.account_id}
                          {rec.day_of_month ? ` · día ${rec.day_of_month}` : ''}
                        </span>
                      </span>
                      <span className="shrink-0 font-medium text-[var(--text-primary)] tabular-nums">
                        {formatMoney(rec.amount, rec.currency)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {activeMonth.installments.length === 0 && activeMonthRecurring.length === 0 && (
            <p className="text-xs text-[var(--text-muted)]">
              {activeMonthHasRecurring
                ? `Sin cuotas en ${formatMonthEs(activeMonth.month)}; solo gastos fijos programados.`
                : `Sin cuotas ni gastos fijos registrados para ${formatMonthEs(activeMonth.month)}.`}
            </p>
          )}
        </div>
      )}

      {showFooterActions && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3">
          <span className="text-xs text-[#a1a9b8] tabular-nums">
            {activeRecurringCount}{' '}
            {activeRecurringCount === 1
              ? 'gasto fijo / suscripción activa'
              : 'gastos fijos / suscripciones activas'}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onManageRecurring}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-white/12 bg-[#0e1116] px-3 py-1.5 text-xs font-medium text-[#d3dae6] transition hover:bg-white/[0.06] hover:text-[#f3f5f8]"
            >
              <Settings2 className="h-3.5 w-3.5" />
              Administrar fijos
            </button>
            <button
              type="button"
              disabled={accounts.length === 0}
              onClick={onAddRecurring}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[#171b22] px-3 py-1.5 text-xs font-medium text-[#f3f5f8] transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5 text-[#34d399]" />
              Agregar fijo
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
