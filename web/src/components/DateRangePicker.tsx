import { useEffect, useId, useRef, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight, ChevronsUpDown } from 'lucide-react';
import { formatShortDateEs } from '../utils/format';

export type DateFilterMode = 'weeks' | 'months' | 'years' | 'custom';

export interface DateRangeValue {
  mode: DateFilterMode;
  from: string;
  to: string;
  label: string;
}

interface Props {
  value: DateRangeValue;
  onChange: (next: DateRangeValue) => void;
}

const MONTH_NAMES_SHORT = [
  'Ene',
  'Feb',
  'Mar',
  'Abr',
  'May',
  'Jun',
  'Jul',
  'Ago',
  'Sep',
  'Oct',
  'Nov',
  'Dic',
];
const MONTH_NAMES_FULL = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toIsoDate(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function getMonthRange(year: number, month1to12: number): DateRangeValue {
  const lastDay = new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
  const ym = `${year}-${pad2(month1to12)}`;
  const now = new Date();
  const isCurrent = now.getFullYear() === year && now.getMonth() + 1 === month1to12;
  return {
    mode: 'months',
    from: `${ym}-01`,
    to: `${ym}-${pad2(lastDay)}`,
    label: isCurrent
      ? `Este mes (${MONTH_NAMES_SHORT[month1to12 - 1]} ${year})`
      : `${MONTH_NAMES_FULL[month1to12 - 1]} ${year}`,
  };
}

export function getWeekRange(anchorIso: string): DateRangeValue {
  const [y, m, d] = anchorIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;
  const monday = new Date(dt);
  monday.setUTCDate(dt.getUTCDate() + diffToMonday);
  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);

  const from = toIsoDate(monday);
  const to = toIsoDate(sunday);
  const shortFrom = `${pad2(monday.getUTCDate())}/${pad2(monday.getUTCMonth() + 1)}`;
  const shortTo = `${pad2(sunday.getUTCDate())}/${pad2(sunday.getUTCMonth() + 1)}`;
  return {
    mode: 'weeks',
    from,
    to,
    label: `Sem ${shortFrom} – ${shortTo}`,
  };
}

export function getYearRange(year: number): DateRangeValue {
  return {
    mode: 'years',
    from: `${year}-01-01`,
    to: `${year}-12-31`,
    label: `Año ${year}`,
  };
}

export function getAllTimeRange(): DateRangeValue {
  const now = new Date();
  return {
    mode: 'years',
    from: '2000-01-01',
    to: `${now.getFullYear() + 1}-12-31`,
    label: 'Todo el histórico',
  };
}

function shiftRange(val: DateRangeValue, delta: number): DateRangeValue {
  if (val.mode === 'months') {
    const [y, m] = val.from.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + delta, 1));
    return getMonthRange(d.getUTCFullYear(), d.getUTCMonth() + 1);
  }
  if (val.mode === 'weeks') {
    const [y, m, d] = val.from.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + delta * 7));
    return getWeekRange(toIsoDate(dt));
  }
  if (val.mode === 'years' && val.label.startsWith('Año ')) {
    const y = Number(val.from.slice(0, 4)) + delta;
    return getYearRange(y);
  }
  return val;
}

export function DateRangePicker({ value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<DateFilterMode>(value.mode);
  const [pickerYear, setPickerYear] = useState(
    () => Number(value.from.slice(0, 4)) || new Date().getFullYear()
  );
  const [customFrom, setCustomFrom] = useState(value.from);
  const [customTo, setCustomTo] = useState(value.to);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerBtnRef = useRef<HTMLButtonElement>(null);
  const tabBtnRefs = useRef<Record<DateFilterMode, HTMLButtonElement | null>>({
    custom: null,
    weeks: null,
    months: null,
    years: null,
  });
  const baseId = useId();
  const fromId = useId();
  const toId = useId();

  const MODE_TABS: readonly { id: DateFilterMode; label: string }[] = [
    { id: 'custom', label: 'Rango' },
    { id: 'weeks', label: 'Semanas' },
    { id: 'months', label: 'Meses' },
    { id: 'years', label: 'Años' },
  ];

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % MODE_TABS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + MODE_TABS.length) % MODE_TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = MODE_TABS.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    const nextTab = MODE_TABS[nextIdx].id;
    setTab(nextTab);
    tabBtnRefs.current[nextTab]?.focus();
  };

  useEffect(() => {
    setTab(value.mode);
    setPickerYear(Number(value.from.slice(0, 4)) || new Date().getFullYear());
    setCustomFrom(value.from);
    setCustomTo(value.to);
  }, [value]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerBtnRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const now = new Date();
  const todayIso = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const thisMonthYm = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
  const currentYm = value.mode === 'months' ? value.from.slice(0, 7) : '';
  const isCurrentMonth = value.mode === 'months' && currentYm === thisMonthYm;
  const canStep = value.mode !== 'custom' && value.label !== 'Todo el histórico';

  return (
    <div ref={rootRef} className="relative flex w-full items-center gap-1.5 sm:w-auto sm:gap-1">
      <button
        type="button"
        disabled={!canStep}
        onClick={() => onChange(shiftRange(value, -1))}
        aria-label="Período anterior"
        title="Período anterior"
        className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[var(--bg-surface)] text-[var(--text-subtle)] transition hover:border-white/20 hover:bg-[var(--bg-surface-elevated)] disabled:cursor-not-allowed disabled:opacity-40 sm:min-h-[38px] sm:min-w-[38px]"
      >
        <ChevronLeft className="h-4 w-4" />
      </button>

      <button
        ref={triggerBtnRef}
        type="button"
        aria-expanded={open}
        aria-label={`Seleccionar período: ${value.label}`}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex min-h-[44px] min-w-0 flex-1 items-center justify-between gap-1.5 rounded-xl border border-white/15 bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition hover:border-white/30 hover:bg-[var(--bg-surface-elevated)] sm:min-h-[38px] sm:min-w-[175px] sm:max-w-[215px] sm:flex-none"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <Calendar
            className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]"
            aria-hidden="true"
          />
          <span className="truncate sm:hidden">{value.label}</span>
          <span className="hidden truncate sm:inline">{value.label}</span>
        </span>
        <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
      </button>

      <button
        type="button"
        disabled={!canStep}
        onClick={() => onChange(shiftRange(value, 1))}
        aria-label="Período siguiente"
        title="Período siguiente"
        className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[var(--bg-surface)] text-[var(--text-subtle)] transition hover:border-white/20 hover:bg-[var(--bg-surface-elevated)] disabled:cursor-not-allowed disabled:opacity-40 sm:min-h-[38px] sm:min-w-[38px]"
      >
        <ChevronRight className="h-4 w-4" />
      </button>

      {open && (
        <div
          data-open-popover="true"
          className="fixed inset-x-4 top-[7.25rem] z-50 rounded-2xl border border-white/15 bg-[var(--bg-surface)] p-3.5 shadow-2xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-12 sm:w-80"
        >
          {!isCurrentMonth && (
            <button
              type="button"
              onClick={() => {
                onChange(getMonthRange(now.getFullYear(), now.getMonth() + 1));
                setOpen(false);
              }}
              className="mb-2.5 min-h-[36px] w-full rounded-xl border border-[var(--filter-border)] bg-[var(--filter-surface)] py-1.5 text-xs font-semibold text-[var(--filter-ink)] transition hover:bg-sky-400/20"
            >
              Volver a este mes ({MONTH_NAMES_SHORT[now.getMonth()]} {now.getFullYear()})
            </button>
          )}

          <div
            role="tablist"
            aria-label="Modo de período"
            className="grid grid-cols-4 gap-1 rounded-xl bg-[var(--bg-canvas)] p-1 text-xs font-medium"
          >
            {MODE_TABS.map((t, idx) => (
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
                onClick={() => setTab(t.id)}
                className={`min-h-[36px] rounded-lg py-1 transition sm:min-h-[32px] ${
                  tab === t.id
                    ? 'bg-[var(--action-bg)] font-semibold text-[var(--action-ink)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tab === 'months' && (
            <div
              id={`${baseId}-panel-months`}
              role="tabpanel"
              aria-labelledby={`${baseId}-tab-months`}
              className="mt-3"
            >
              <div className="mb-2 flex items-center justify-between px-1">
                <button
                  type="button"
                  aria-label="Año anterior"
                  onClick={() => setPickerYear((y) => y - 1)}
                  className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[34px] sm:min-w-[34px]"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <span className="text-sm font-bold text-[var(--text-primary)] tabular-nums">
                  {pickerYear}
                </span>
                <button
                  type="button"
                  aria-label="Año siguiente"
                  onClick={() => setPickerYear((y) => y + 1)}
                  className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-white/8 hover:text-[var(--text-primary)] sm:min-h-[34px] sm:min-w-[34px]"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {MONTH_NAMES_SHORT.map((name, idx) => {
                  const mNum = idx + 1;
                  const ym = `${pickerYear}-${pad2(mNum)}`;
                  const active = currentYm === ym;
                  return (
                    <button
                      key={ym}
                      type="button"
                      onClick={() => {
                        onChange(getMonthRange(pickerYear, mNum));
                        setOpen(false);
                      }}
                      className={`min-h-[40px] rounded-xl py-2 text-xs font-medium transition sm:min-h-[36px] ${
                        active
                          ? 'bg-[var(--action-bg)] font-semibold text-[var(--action-ink)]'
                          : 'bg-[var(--bg-surface-subtle)] text-[var(--text-subtle)] hover:bg-[var(--bg-surface-elevated)] hover:text-white'
                      }`}
                    >
                      {name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {tab === 'weeks' && (
            <div
              id={`${baseId}-panel-weeks`}
              role="tabpanel"
              aria-labelledby={`${baseId}-tab-weeks`}
              className="mt-3 space-y-2"
            >
              <button
                type="button"
                onClick={() => {
                  onChange(getWeekRange(todayIso));
                  setOpen(false);
                }}
                className="min-h-[40px] w-full rounded-xl border border-white/10 bg-[var(--bg-surface-subtle)] px-3 py-2 text-left text-xs font-medium text-[var(--text-primary)] hover:border-[var(--filter-border)] hover:bg-[var(--bg-surface-elevated)] sm:min-h-[38px]"
              >
                Esta semana (Lun → Dom)
              </button>
              <button
                type="button"
                onClick={() => {
                  const dt = new Date(
                    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() - 7)
                  );
                  onChange(getWeekRange(toIsoDate(dt)));
                  setOpen(false);
                }}
                className="min-h-[40px] w-full rounded-xl border border-white/10 bg-[var(--bg-surface-subtle)] px-3 py-2 text-left text-xs font-medium text-[var(--text-primary)] hover:border-[var(--filter-border)] hover:bg-[var(--bg-surface-elevated)] sm:min-h-[38px]"
              >
                Semana pasada
              </button>
              <button
                type="button"
                onClick={() => {
                  const dt = new Date(
                    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() - 14)
                  );
                  onChange(getWeekRange(toIsoDate(dt)));
                  setOpen(false);
                }}
                className="min-h-[40px] w-full rounded-xl border border-white/10 bg-[var(--bg-surface-subtle)] px-3 py-2 text-left text-xs font-medium text-[var(--text-primary)] hover:border-[var(--filter-border)] hover:bg-[var(--bg-surface-elevated)] sm:min-h-[38px]"
              >
                Hace 2 semanas
              </button>
            </div>
          )}

          {tab === 'years' && (
            <div
              id={`${baseId}-panel-years`}
              role="tabpanel"
              aria-labelledby={`${baseId}-tab-years`}
              className="mt-3 space-y-2"
            >
              <div className="grid grid-cols-3 gap-1.5">
                {Array.from({ length: 5 }, (_, idx) => now.getFullYear() - 4 + idx).map((y) => {
                  const active = value.mode === 'years' && value.label === `Año ${y}`;
                  return (
                    <button
                      key={y}
                      type="button"
                      onClick={() => {
                        onChange(getYearRange(y));
                        setOpen(false);
                      }}
                      className={`min-h-[40px] rounded-xl py-2 text-xs font-semibold tabular-nums transition sm:min-h-[36px] ${
                        active
                          ? 'bg-[var(--action-bg)] text-[var(--action-ink)]'
                          : 'bg-[var(--bg-surface-subtle)] text-[var(--text-subtle)] hover:bg-[var(--bg-surface-elevated)]'
                      }`}
                    >
                      {y}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => {
                  onChange(getAllTimeRange());
                  setOpen(false);
                }}
                className={`min-h-[40px] w-full rounded-xl border px-3 py-2 text-xs font-semibold transition sm:min-h-[38px] ${
                  value.label === 'Todo el histórico'
                    ? 'border-[var(--action-bg)] bg-[var(--action-bg)] text-[var(--action-ink)]'
                    : 'border-white/10 bg-[var(--bg-surface-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)]'
                }`}
              >
                Todo el histórico
              </button>
            </div>
          )}

          {tab === 'custom' && (
            <div
              id={`${baseId}-panel-custom`}
              role="tabpanel"
              aria-labelledby={`${baseId}-tab-custom`}
              className="mt-3 space-y-2.5"
            >
              <div>
                <label htmlFor={fromId} className="mb-1 block text-xs text-[var(--text-secondary)]">
                  Desde
                </label>
                <input
                  id={fromId}
                  type="date"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className="min-h-[38px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--filter-accent)]"
                />
              </div>
              <div>
                <label htmlFor={toId} className="mb-1 block text-xs text-[var(--text-secondary)]">
                  Hasta
                </label>
                <input
                  id={toId}
                  type="date"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className="min-h-[38px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--filter-accent)]"
                />
              </div>
              {customFrom && customTo && customFrom > customTo && (
                <p role="alert" className="text-xs text-[var(--negative)]">
                  La fecha &ldquo;Desde&rdquo; no puede ser posterior a &ldquo;Hasta&rdquo;.
                </p>
              )}
              <button
                type="button"
                disabled={!customFrom || !customTo || customFrom > customTo}
                onClick={() => {
                  onChange({
                    mode: 'custom',
                    from: customFrom,
                    to: customTo,
                    label: `${formatShortDateEs(customFrom)} – ${formatShortDateEs(customTo)}`,
                  });
                  setOpen(false);
                }}
                className="min-h-[38px] w-full rounded-xl bg-[var(--action-bg)] py-2 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                Aplicar rango
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
