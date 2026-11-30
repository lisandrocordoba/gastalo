import { ArrowRight, Hash, Users } from 'lucide-react';
import { formatMoney } from '../api';
import type { TagBreakdown, ThirdPartyBalance } from '../types';

interface Props {
  byTag: TagBreakdown[];
  thirdPartyByPerson: ThirdPartyBalance[];
  selectedTagId: string;
  onSelectTag: (tagId: string) => void;
  onSelectThirdParty?: (person: string) => void;
}

export function TagsPanel({
  byTag,
  thirdPartyByPerson,
  selectedTagId,
  onSelectTag,
  onSelectThirdParty,
}: Props) {
  return (
    <div className="flex flex-col justify-between gap-4 rounded-2xl border border-white/10 bg-[var(--bg-surface)] p-4">
      <div>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Hash className="h-4 w-4 text-[var(--text-secondary)]" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              Gastos por etiqueta
            </h3>
            <span className="rounded-md border border-white/10 bg-[var(--bg-surface-elevated)] px-1.5 py-0.5 text-xs text-[var(--text-secondary)]">
              ARS
            </span>
          </div>
          {selectedTagId && (
            <button
              type="button"
              onClick={() => onSelectTag('')}
              className="text-xs font-medium text-[var(--filter-ink)] hover:underline"
            >
              Limpiar filtro
            </button>
          )}
        </div>

        {byTag.length === 0 ? (
          <p className="mt-4 text-xs text-[var(--text-muted)]">
            Sin gastos etiquetados en este período (ej. #casa, #hormiga, #vacaciones).
          </p>
        ) : (
          <div className="mt-3 space-y-2">
            {byTag.map((item) => {
              const active = selectedTagId === item.tag_id;
              return (
                <button
                  key={item.tag_id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectTag(active ? '' : item.tag_id)}
                  className={`block min-h-[42px] w-full rounded-xl p-2 text-left transition ${
                    active
                      ? 'bg-[var(--filter-surface)] ring-1 ring-[var(--filter-border)]'
                      : 'hover:bg-white/[0.04]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[var(--text-primary)]">#{item.name}</span>
                    <span className="text-[var(--text-primary)] tabular-nums">
                      {formatMoney(item.total)}{' '}
                      <span className="text-[var(--text-secondary)]">({item.percentage}%)</span>
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/8">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.min(100, Math.max(4, item.percentage))}%`,
                        backgroundColor: item.color,
                      }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {thirdPartyByPerson.length > 0 && (
        <div id="third-party-section" className="scroll-mt-24 border-t border-white/10 pt-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-[var(--third-party)]" aria-hidden="true" />
              <h4 className="text-xs font-semibold text-[var(--text-subtle)]">
                Pendiente de terceros (te deben)
              </h4>
            </div>
            {onSelectThirdParty && (
              <span className="text-xs text-[var(--text-muted)]">Tocá para ver historial</span>
            )}
          </div>
          <div className="mt-2 space-y-1">
            {thirdPartyByPerson.map((p) =>
              onSelectThirdParty ? (
                <button
                  key={p.person}
                  type="button"
                  onClick={() => onSelectThirdParty(p.person)}
                  className="flex min-h-[42px] w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs transition hover:bg-white/[0.05] sm:min-h-[38px]"
                >
                  <span className="font-medium text-[var(--text-primary)]">{p.person}</span>
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--third-party)] tabular-nums">
                    {formatMoney(p.pending)}
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                </button>
              ) : (
                <div key={p.person} className="flex items-center justify-between py-1 text-xs">
                  <span className="text-[var(--text-subtle)]">{p.person}</span>
                  <span className="font-semibold text-[var(--third-party)] tabular-nums">
                    {formatMoney(p.pending)}
                  </span>
                </div>
              )
            )}
          </div>
        </div>
      )}
    </div>
  );
}
