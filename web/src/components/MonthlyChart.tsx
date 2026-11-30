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

interface CustomTooltipProps {
  active?: boolean;
  label?: string;
  payload?: Array<{
    name?: string;
    value?: number;
    color?: string;
  }>;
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

function CustomMonthlyTooltip({ active, label, payload }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="rounded-xl border border-white/15 bg-[#171b22] px-3 py-2 shadow-xl">
      <p className="mb-1 text-xs font-semibold text-[#f3f5f8] tabular-nums">
        {label ? formatMonthEs(label) : ''}
      </p>
      <div className="space-y-1">
        {payload.map((entry) => (
          <div
            key={entry.name}
            className="flex items-center justify-between gap-4 text-xs tabular-nums"
          >
            <span className="flex items-center gap-1.5 text-[#d3dae6]">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: entry.color ?? '#f3f5f8' }}
              />
              {entry.name}
            </span>
            <span className="font-semibold text-[#f3f5f8]">
              {formatMoney(Number(entry.value ?? 0))}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function MonthlyChart({ data, onSelectMonth }: Props) {
  const hasAnyValues = data.some((point) => point.income > 0 || point.expense > 0);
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
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">
            Ingresos vs. Gastos ({data.length} {data.length === 1 ? 'mes' : 'meses'})
          </h3>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            Flujos reales en ARS · excluye inversiones
            {onSelectMonth && hasAnyValues ? ' · tocá un mes para abrir ese período' : ''}
          </p>
        </div>
        <span className="rounded-md border border-white/10 bg-[var(--bg-surface-elevated)] px-1.5 py-0.5 text-xs text-[var(--text-secondary)]">
          ARS
        </span>
      </div>

      {!hasAnyValues ? (
        <div className="flex h-60 items-center justify-center text-sm text-[var(--text-muted)]">
          Sin ingresos ni gastos registrados en los últimos meses.
        </div>
      ) : (
        <>
          <div className="mt-3 h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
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
                  maxBarSize={42}
                  radius={[6, 6, 0, 0]}
                  className={onSelectMonth ? 'cursor-pointer' : undefined}
                  onClick={handleBarClick}
                />
                <Bar
                  dataKey="expense"
                  name="Gastos"
                  fill="#f87171"
                  maxBarSize={42}
                  radius={[6, 6, 0, 0]}
                  className={onSelectMonth ? 'cursor-pointer' : undefined}
                  onClick={handleBarClick}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>

          {onSelectMonth && data.length > 0 && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1 border-t border-white/8 pt-2.5">
              <span className="mr-1 text-xs text-[var(--text-muted)]">Ir al mes:</span>
              {data.map((point) => (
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
              <caption>Ingresos y gastos reales en ARS por mes</caption>
              <thead>
                <tr>
                  <th>Mes</th>
                  <th>Ingresos</th>
                  <th>Gastos</th>
                </tr>
              </thead>
              <tbody>
                {data.map((point) => (
                  <tr key={point.month}>
                    <td>{formatMonthEs(point.month)}</td>
                    <td>{formatMoney(point.income)}</td>
                    <td>{formatMoney(point.expense)}</td>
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
