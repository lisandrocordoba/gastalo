import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatMoney } from '../api';
import type { MonthlyHistoryPoint } from '../types';
import { formatMonthEs } from '../utils/format';

interface Props {
  data: MonthlyHistoryPoint[];
  onSelectMonth?: (ym: string) => void;
}

interface NormalizedMonthlyPoint {
  month: string;
  income: number;
  expense: number;
  investment: number;
  usd_savings: number;
  saved: number;
  savings_capacity: number;
  savings_rate: number | null;
}

interface CustomTooltipProps {
  active?: boolean;
  label?: string;
  payload?: Array<{
    payload?: NormalizedMonthlyPoint;
  }>;
}

interface ExpenseBarShapeProps {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fill?: string;
  payload?: NormalizedMonthlyPoint;
}

function formatAxisCompact(v: number): string {
  if (v >= 1_000_000) {
    const millions = v / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
  }
  if (v >= 1000) {
    return `${Math.round(v / 1000)}k`;
  }
  return String(v);
}

function formatPercentEs(rate: number): string {
  const sign = rate > 0 ? '+' : '';
  return `${sign}${rate.toLocaleString('es-AR', { maximumFractionDigits: 1 })}%`;
}

/**
 * Renders the Gastos bar with rounded top corners when no Ahorro/Inversión sits on top,
 * and flat top corners when stacked seamlessly below the violet Ahorro/Inversión segment.
 */
function ExpenseOutflowShape({
  x = 0,
  y = 0,
  width = 0,
  height = 0,
  fill = '#f87171',
  payload,
}: ExpenseBarShapeProps) {
  if (height <= 0 || width <= 0) return null;
  const hasSavedAbove = (payload?.saved ?? 0) > 0;
  if (hasSavedAbove) {
    return <rect x={x} y={y} width={width} height={height} fill={fill} />;
  }
  const r = Math.min(6, width / 2, height);
  const d = [
    `M ${x},${y + height}`,
    `L ${x},${y + r}`,
    `Q ${x},${y} ${x + r},${y}`,
    `L ${x + width - r},${y}`,
    `Q ${x + width},${y} ${x + width},${y + r}`,
    `L ${x + width},${y + height}`,
    'Z',
  ].join(' ');
  return <path d={d} fill={fill} />;
}

function CustomMonthlyTooltip({ active, label, payload }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0]?.payload;
  if (!point) return null;

  const totalOutflow = point.expense + point.saved;
  const unassigned = point.income - totalOutflow;

  return (
    <div className="min-w-[210px] rounded-xl border border-white/15 bg-[#171b22] px-3 py-2.5 shadow-xl">
      <p className="mb-1.5 text-xs font-semibold text-[#f3f5f8] tabular-nums">
        {label ? formatMonthEs(label) : ''}
      </p>
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-4 text-xs tabular-nums">
          <span className="flex items-center gap-1.5 text-[#d3dae6]">
            <span className="h-2 w-2 rounded-full bg-[#34d399]" />
            Ingresos
          </span>
          <span className="font-semibold text-[#f3f5f8]">{formatMoney(point.income)}</span>
        </div>

        <div className="flex items-center justify-between gap-4 text-xs tabular-nums">
          <span className="flex items-center gap-1.5 text-[#d3dae6]">
            <span className="h-2 w-2 rounded-full bg-[#f87171]" />
            Gastos
          </span>
          <span className="font-semibold text-[#f3f5f8]">{formatMoney(point.expense)}</span>
        </div>

        <div className="flex items-center justify-between gap-4 text-xs tabular-nums">
          <span className="flex items-center gap-1.5 text-[#d3dae6]">
            <span className="h-2 w-2 rounded-full bg-[#a78bfa]" />
            Ahorro / Inversión
          </span>
          <span className="font-semibold text-[#f3f5f8]">{formatMoney(point.saved)}</span>
        </div>

        {(point.investment > 0 || point.usd_savings > 0) && (
          <div className="space-y-0.5 pl-3.5 text-[11px] text-[#a1a9b8] tabular-nums">
            {point.investment > 0 && (
              <div className="flex items-center justify-between gap-4">
                <span>Inversiones</span>
                <span>{formatMoney(point.investment)}</span>
              </div>
            )}
            {point.usd_savings > 0 && (
              <div className="flex items-center justify-between gap-4">
                <span>Compra neta USD</span>
                <span>{formatMoney(point.usd_savings)}</span>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="mt-2 space-y-1 border-t border-white/10 pt-1.5">
        <div className="flex items-center justify-between gap-4 text-xs tabular-nums">
          <span className="text-[#a1a9b8]">Capacidad de ahorro</span>
          <span
            className={`font-semibold ${
              point.savings_capacity >= 0 ? 'text-[#34d399]' : 'text-[#fbbf24]'
            }`}
          >
            {point.savings_capacity > 0 ? '+' : ''}
            {formatMoney(point.savings_capacity)}
            {point.savings_rate !== null ? ` (${formatPercentEs(point.savings_rate)})` : ''}
          </span>
        </div>
        {point.saved > 0 && (
          <div className="flex items-center justify-between gap-4 text-[11px] text-[#a1a9b8] tabular-nums">
            <span>Total salido (Gasto + Ahorro)</span>
            <span className="font-medium text-[#d3dae6]">{formatMoney(totalOutflow)}</span>
          </div>
        )}
        {point.saved > 0 && point.income > 0 && (
          <div className="flex items-center justify-between gap-4 text-[11px] text-[#a1a9b8] tabular-nums">
            <span>Libre sin asignar</span>
            <span>{formatMoney(unassigned)}</span>
          </div>
        )}
      </div>
    </div>
  );
}

export function MonthlyChart({ data, onSelectMonth }: Props) {
  const normalizedData: NormalizedMonthlyPoint[] = data.map((point) => {
    const investment = point.investment ?? 0;
    const usdSavings = point.usd_savings ?? 0;
    const saved = point.saved ?? Math.round((investment + usdSavings) * 100) / 100;
    const savingsCapacity =
      point.savings_capacity ?? Math.round((point.income - point.expense) * 100) / 100;
    const savingsRate =
      point.savings_rate !== undefined
        ? point.savings_rate
        : point.income > 0
          ? Math.round((savingsCapacity / point.income) * 1000) / 10
          : null;
    return {
      month: point.month,
      income: point.income,
      expense: point.expense,
      investment,
      usd_savings: usdSavings,
      saved,
      savings_capacity: savingsCapacity,
      savings_rate: savingsRate,
    };
  });

  const hasAnyValues = normalizedData.some(
    (point) => point.income > 0 || point.expense > 0 || point.saved > 0
  );

  const totalIncome = normalizedData.reduce((s, p) => s + p.income, 0);
  const totalExpense = normalizedData.reduce((s, p) => s + p.expense, 0);
  const periodSavingsRate =
    totalIncome > 0 ? Math.round(((totalIncome - totalExpense) / totalIncome) * 1000) / 10 : null;

  const handleBarClick = (entry: unknown) => {
    if (!onSelectMonth || !entry || typeof entry !== 'object') return;
    const raw = entry as { month?: string; payload?: { month?: string } };
    const ym = raw.month ?? raw.payload?.month;
    if (ym && /^\d{4}-\d{2}$/.test(ym)) {
      onSelectMonth(ym);
    }
  };

  return (
    <div className="rounded-2xl border border-white/10 bg-[var(--bg-surface)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">
            Ingresos, gastos y ahorro ({normalizedData.length}{' '}
            {normalizedData.length === 1 ? 'mes' : 'meses'})
          </h3>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            Ahorro = inversión + compra neta USD (apilado sobre gastos)
            {onSelectMonth && hasAnyValues ? ' · tocá un mes para abrir' : ''}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          {periodSavingsRate !== null && (
            <span
              title="Capacidad de ahorro promedio del período (Ingresos − Gastos) / Ingresos"
              className={`rounded-md border px-2 py-0.5 text-xs font-medium tabular-nums ${
                periodSavingsRate >= 0
                  ? 'border-emerald-400/30 bg-emerald-400/10 text-[var(--positive)]'
                  : 'border-amber-400/30 bg-amber-400/10 text-[var(--warning)]'
              }`}
            >
              Cap. ahorro: {formatPercentEs(periodSavingsRate)}
            </span>
          )}
          <span className="rounded-md border border-white/10 bg-[var(--bg-surface-elevated)] px-1.5 py-0.5 text-xs text-[var(--text-secondary)]">
            ARS
          </span>
        </div>
      </div>

      {!hasAnyValues ? (
        <div className="flex h-60 items-center justify-center text-sm text-[var(--text-muted)]">
          Sin ingresos ni gastos registrados en los últimos meses.
        </div>
      ) : (
        <>
          <div className="mt-3 h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={normalizedData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#242934" vertical={false} />
                <XAxis
                  dataKey="month"
                  stroke="#a1a9b8"
                  fontSize={12}
                  tickLine={false}
                  tickFormatter={(value: string) => formatMonthEs(value)}
                />
                <YAxis
                  stroke="#a1a9b8"
                  fontSize={12}
                  tickLine={false}
                  tickFormatter={formatAxisCompact}
                />
                <Tooltip
                  cursor={{ fill: '#ffffff', opacity: 0.04 }}
                  content={<CustomMonthlyTooltip />}
                />
                <Legend wrapperStyle={{ fontSize: '12px', color: '#d3dae6' }} />
                <Bar
                  dataKey="income"
                  name="Ingresos"
                  fill="#34d399"
                  maxBarSize={38}
                  radius={[6, 6, 0, 0]}
                  className={onSelectMonth ? 'cursor-pointer' : undefined}
                  onClick={handleBarClick}
                />
                <Bar
                  dataKey="expense"
                  name="Gastos"
                  stackId="outflow"
                  fill="#f87171"
                  maxBarSize={38}
                  shape={<ExpenseOutflowShape />}
                  className={onSelectMonth ? 'cursor-pointer' : undefined}
                  onClick={handleBarClick}
                />
                <Bar
                  dataKey="saved"
                  name="Ahorro / Inversión"
                  stackId="outflow"
                  fill="#a78bfa"
                  maxBarSize={38}
                  radius={[6, 6, 0, 0]}
                  className={onSelectMonth ? 'cursor-pointer' : undefined}
                  onClick={handleBarClick}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>

          {onSelectMonth && normalizedData.length > 0 && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1 border-t border-white/8 pt-2.5">
              <span className="mr-1 text-xs text-[var(--text-muted)]">Ir al mes:</span>
              {normalizedData.map((point) => (
                <button
                  key={point.month}
                  type="button"
                  onClick={() => onSelectMonth(point.month)}
                  aria-label={`Abrir período ${formatMonthEs(point.month)}`}
                  className="min-h-[30px] rounded-lg border border-white/8 bg-[var(--bg-surface-subtle)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)] tabular-nums transition hover:border-white/20 hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
                >
                  {formatMonthEs(point.month)}
                </button>
              ))}
            </div>
          )}

          <div className="sr-only">
            <table>
              <caption>Ingresos, gastos, ahorro e inversión reales en ARS por mes</caption>
              <thead>
                <tr>
                  <th>Mes</th>
                  <th>Ingresos</th>
                  <th>Gastos</th>
                  <th>Ahorro / Inversión</th>
                  <th>Capacidad de ahorro</th>
                </tr>
              </thead>
              <tbody>
                {normalizedData.map((point) => (
                  <tr key={point.month}>
                    <td>{formatMonthEs(point.month)}</td>
                    <td>{formatMoney(point.income)}</td>
                    <td>{formatMoney(point.expense)}</td>
                    <td>{formatMoney(point.saved)}</td>
                    <td>
                      {formatMoney(point.savings_capacity)}
                      {point.savings_rate !== null ? ` (${formatPercentEs(point.savings_rate)})` : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
