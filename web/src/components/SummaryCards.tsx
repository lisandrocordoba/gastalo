import { ArrowDownRight, ArrowUpRight, Coins, CreditCard, Filter, Scale } from 'lucide-react';
import { formatMoney } from '../api';
import type { MonthSummary } from '../types';
import { buildSummarySubtitles } from '../utils/dashboardViewModel';

export type SummaryFlowFilter = 'income' | 'expense' | 'card_purchases' | 'investment';

interface Props {
  summary: MonthSummary;
  periodLabel: string;
  activeFlowFilter: SummaryFlowFilter | '';
  onToggleFlowFilter: (filter: SummaryFlowFilter) => void;
}

export function SummaryCards({
  summary,
  periodLabel,
  activeFlowFilter,
  onToggleFlowFilter,
}: Props) {
  const { expenseSubtitle, cardPurchasesSubtitle } = buildSummarySubtitles(summary);

  const flowCards: {
    id: SummaryFlowFilter;
    label: string;
    value: string;
    subtitle: string;
    icon: typeof ArrowUpRight;
    valueColor: string;
    iconColor: string;
    rightBorderOnMobile: boolean;
  }[] = [
    {
      id: 'income',
      label: 'Ingresos',
      value: formatMoney(summary.income),
      subtitle: 'Entradas en ARS',
      icon: ArrowUpRight,
      valueColor: 'text-[var(--positive)]',
      iconColor: 'text-[var(--positive)]',
      rightBorderOnMobile: true,
    },
    {
      id: 'expense',
      label: 'Gastos consumo',
      value: formatMoney(summary.expense),
      subtitle: expenseSubtitle,
      icon: ArrowDownRight,
      valueColor: 'text-[var(--negative)]',
      iconColor: 'text-[var(--negative)]',
      rightBorderOnMobile: false,
    },
    {
      id: 'card_purchases',
      label: 'Compras con TC',
      value: formatMoney(summary.card_purchases),
      subtitle: cardPurchasesSubtitle,
      icon: CreditCard,
      valueColor: 'text-[var(--text-primary)]',
      iconColor: 'text-[var(--text-secondary)]',
      rightBorderOnMobile: true,
    },
    {
      id: 'investment',
      label: 'Invertido',
      value: formatMoney(summary.investment),
      subtitle: 'Excluido de consumo',
      icon: Coins,
      valueColor: 'text-[var(--investment)]',
      iconColor: 'text-[var(--investment)]',
      rightBorderOnMobile: false,
    },
  ];

  return (
    <section id="summary-section" className="scroll-mt-24">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Panorama del período ·{' '}
            <span className="font-medium text-[var(--text-secondary)]">{periodLabel}</span>
          </h2>
          <span className="rounded-md border border-white/10 bg-[var(--bg-surface-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)]">
            ARS
          </span>
        </div>
        <span className="text-xs text-[var(--text-muted)]">
          Flujo real · tocá una métrica para filtrar movimientos
        </span>
      </div>

      <div className="grid grid-cols-2 divide-y divide-white/8 overflow-hidden rounded-2xl border border-white/10 bg-[var(--bg-surface-subtle)] lg:grid-cols-5 lg:divide-x lg:divide-y-0">
        {flowCards.map((card) => {
          const Icon = card.icon;
          const active = activeFlowFilter === card.id;
          return (
            <button
              key={card.id}
              type="button"
              aria-pressed={active}
              onClick={() => onToggleFlowFilter(card.id)}
              className={`group flex flex-col justify-between p-3.5 text-left transition-colors ${
                card.rightBorderOnMobile ? 'border-r border-white/8 lg:border-r-0' : ''
              } ${
                active
                  ? 'bg-[var(--filter-surface)] ring-1 ring-inset ring-[var(--filter-border)]'
                  : 'hover:bg-white/[0.04]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                  {card.label}
                </span>
                {active ? (
                  <span className="inline-flex items-center gap-1 rounded-md bg-[var(--filter-surface)] px-1.5 py-0.5 text-xs font-semibold text-[var(--filter-ink)]">
                    <Filter className="h-3 w-3" aria-hidden="true" />
                    Activo
                  </span>
                ) : (
                  <Icon
                    className={`h-4 w-4 shrink-0 transition-transform group-hover:scale-105 ${card.iconColor}`}
                    aria-hidden="true"
                  />
                )}
              </div>
              <p
                className={`mt-1.5 text-lg font-bold tracking-tight tabular-nums sm:text-xl ${card.valueColor}`}
              >
                {card.value}
              </p>
              <p className="mt-0.5 text-xs text-[var(--text-muted)] tabular-nums">
                {card.subtitle}
              </p>
            </button>
          );
        })}

        <div className="col-span-2 p-3.5 lg:col-span-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              Balance del período
            </span>
            <Scale
              className={`h-4 w-4 ${summary.net >= 0 ? 'text-[var(--positive)]' : 'text-[var(--warning)]'}`}
              aria-hidden="true"
            />
          </div>
          <p
            className={`mt-1.5 text-lg font-bold tracking-tight tabular-nums sm:text-xl ${
              summary.net >= 0 ? 'text-[var(--positive)]' : 'text-[var(--warning)]'
            }`}
          >
            {formatMoney(summary.net)}
          </p>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)] tabular-nums">
            {summary.investment > 0
              ? `Luego de invertir: ${formatMoney(summary.net_after_investment)}`
              : 'Ingresos menos consumo'}
          </p>
        </div>
      </div>
    </section>
  );
}
