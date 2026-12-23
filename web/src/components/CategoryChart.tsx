import { useState } from 'react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { formatMoney } from '../api';
import type { CategoryBreakdown, FxSnapshot } from '../types';

interface Props {
  data: CategoryBreakdown[];
  rawData?: CategoryBreakdown[];
  groupByPlan?: boolean;
  onToggleGroupByPlan?: (next: boolean) => void;
  selectedCategory: string;
  onSelectCategory: (categoryId: string) => void;
  fx?: FxSnapshot | null;
  expenseFxArs?: number;
  onOpenFxSettings?: () => void;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{ payload: CategoryBreakdown }>;
}

const COLLAPSED_LIMIT = 7;

function CustomCategoryTooltip({ active, payload }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0].payload;
  return (
    <div className="rounded-xl border border-white/15 bg-[#171b22] px-3 py-2 shadow-xl">
      <div className="flex items-center gap-2 text-xs font-medium text-[#f3f5f8]">
        <span
          className="h-2.5 w-2.5 shrink-0 rounded-full"
          style={{ backgroundColor: item.color }}
        />
        <span>
          {item.icon} {item.name}
        </span>
      </div>
      <div className="mt-1 flex items-baseline gap-2 tabular-nums">
        <span className="text-sm font-bold text-[#f3f5f8]">{formatMoney(item.total)}</span>
        <span className="text-xs text-[#a1a9b8]">{item.percentage}%</span>
      </div>
    </div>
  );
}

export function CategoryChart({
  data,
  rawData,
  groupByPlan = true,
  onToggleGroupByPlan,
  selectedCategory,
  onSelectCategory,
  fx,
  expenseFxArs = 0,
  onOpenFxSettings,
}: Props) {
  const [showAll, setShowAll] = useState(false);
  const hasPlanRollup = Boolean(rawData && rawData.length > 0);
  const activeData = hasPlanRollup && !groupByPlan ? rawData! : data;
  const totalSpent = activeData.reduce((sum, item) => sum + item.total, 0);
  const selectedItem = selectedCategory
    ? activeData.find((item) => item.category_id === selectedCategory) ?? null
    : null;

  const baseList =
    showAll || activeData.length <= COLLAPSED_LIMIT
      ? activeData
      : activeData.slice(0, COLLAPSED_LIMIT);
  const visibleList =
    selectedItem && !baseList.some((item) => item.category_id === selectedItem.category_id)
      ? [...baseList, selectedItem]
      : baseList;

  return (
    <div className="rounded-2xl border border-white/10 bg-[var(--bg-surface)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">Gastos por categoría</h3>
          <span className="rounded-md border border-white/10 bg-[var(--bg-surface-elevated)] px-1.5 py-0.5 text-xs text-[var(--text-secondary)]">
            ARS
          </span>
          {expenseFxArs > 0 &&
            fx?.usd_to_ars &&
            (onOpenFxSettings ? (
              <button
                type="button"
                onClick={onOpenFxSettings}
                title="Incluye gastos en moneda extranjera convertidos con cotización de referencia"
                className="rounded-md border border-white/10 bg-[var(--bg-surface-subtle)] px-1.5 py-0.5 text-xs text-[var(--text-secondary)] tabular-nums transition hover:border-white/25 hover:text-[var(--text-primary)]"
              >
                + FX {fx.source_label}
              </button>
            ) : (
              <span className="rounded-md border border-white/10 bg-[var(--bg-surface-subtle)] px-1.5 py-0.5 text-xs text-[var(--text-secondary)]">
                + FX {fx.source_label}
              </span>
            ))}
          {hasPlanRollup && onToggleGroupByPlan && (
            <button
              type="button"
              aria-pressed={groupByPlan}
              onClick={() => onToggleGroupByPlan(!groupByPlan)}
              title={
                groupByPlan
                  ? 'Agrupando gastos de planes en la categoría del plan · Tocá para ver rubros internos'
                  : 'Mostrando rubros internos de cada movimiento · Tocá para agrupar por categoría del plan'
              }
              className={`rounded-md border px-2 py-0.5 text-xs font-medium transition ${
                groupByPlan
                  ? 'border-[var(--filter-border)] bg-[var(--filter-surface)] text-[var(--filter-ink)]'
                  : 'border-white/12 bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] hover:border-white/25 hover:text-[var(--text-primary)]'
              }`}
            >
              {groupByPlan ? 'Planes agrupados' : 'Rubro interno'}
            </button>
          )}
        </div>
        {selectedCategory && (
          <button
            type="button"
            onClick={() => onSelectCategory('')}
            className="text-xs font-medium text-[var(--filter-ink)] hover:underline"
          >
            Limpiar filtro
          </button>
        )}
      </div>

      {activeData.length === 0 ? (
        <div className="flex h-60 items-center justify-center text-sm text-[var(--text-muted)]">
          Sin gastos registrados en este período.
        </div>
      ) : (
        <div className="mt-3 grid grid-cols-1 items-center gap-4 sm:grid-cols-2">
          <div className="relative h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={activeData}
                  dataKey="total"
                  nameKey="name"
                  innerRadius={56}
                  outerRadius={86}
                  paddingAngle={2}
                  animationDuration={450}
                  className="cursor-pointer"
                  onClick={(entry) => {
                    const catId =
                      (entry as CategoryBreakdown & { payload?: CategoryBreakdown })?.category_id ??
                      (entry as { payload?: CategoryBreakdown })?.payload?.category_id;
                    if (catId) {
                      onSelectCategory(selectedCategory === catId ? '' : catId);
                    }
                  }}
                >
                  {activeData.map((entry) => {
                    const active = !selectedCategory || selectedCategory === entry.category_id;
                    return (
                      <Cell
                        key={entry.category_id}
                        fill={entry.color}
                        fillOpacity={active ? 1 : 0.3}
                        stroke={selectedCategory === entry.category_id ? '#60a5fa' : 'transparent'}
                        strokeWidth={selectedCategory === entry.category_id ? 2 : 0}
                      />
                    );
                  })}
                </Pie>
                <Tooltip content={<CustomCategoryTooltip />} />
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
              <span className="max-w-[96px] truncate text-xs text-[var(--text-muted)]">
                {selectedItem ? selectedItem.name : 'Total ARS'}
              </span>
              <span className="mt-0.5 text-sm font-bold text-[var(--text-primary)] tabular-nums">
                {formatMoney(selectedItem ? selectedItem.total : totalSpent)}
              </span>
              {selectedItem && (
                <span className="text-xs text-[var(--filter-ink)] tabular-nums">
                  {selectedItem.percentage}%
                </span>
              )}
            </div>
          </div>

          <div className="space-y-1">
            {visibleList.map((item) => {
              const active = selectedCategory === item.category_id;
              return (
                <button
                  key={item.category_id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectCategory(active ? '' : item.category_id)}
                  className={`flex min-h-[36px] w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-left text-xs transition ${
                    active
                      ? 'bg-[var(--filter-surface)] ring-1 ring-[var(--filter-border)]'
                      : 'hover:bg-white/[0.04]'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: item.color }}
                    />
                    <span className="truncate text-[var(--text-primary)]">
                      {item.icon} {item.name}
                    </span>
                  </div>
                  <div className="ml-2 shrink-0 text-right tabular-nums">
                    <span className="font-medium text-[var(--text-primary)]">
                      {formatMoney(item.total)}
                    </span>
                    <span className="ml-1.5 text-[var(--text-secondary)]">{item.percentage}%</span>
                  </div>
                </button>
              );
            })}
            {activeData.length > COLLAPSED_LIMIT && (
              <button
                type="button"
                onClick={() => setShowAll((prev) => !prev)}
                className="mt-1 inline-flex min-h-[34px] w-full items-center justify-center rounded-lg border border-white/8 bg-[var(--bg-surface-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
              >
                {showAll ? 'Ver menos' : `Ver todas (${activeData.length})`}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
