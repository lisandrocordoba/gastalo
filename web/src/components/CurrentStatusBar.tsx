import { ArrowRight, CreditCard, Landmark, Wallet } from 'lucide-react';
import { formatMoney } from '../api';
import type { AccountWithBalance } from '../types';
import { buildHeadlineStatusView } from '../utils/dashboardViewModel';

interface Props {
  accounts: AccountWithBalance[];
  thirdPartyPending: number;
  onInspectThirdParty?: () => void;
}

export function CurrentStatusBar({ accounts, thirdPartyPending, onInspectThirdParty }: Props) {
  const view = buildHeadlineStatusView(accounts, thirdPartyPending);
  const { headlineCurrency } = view;
  const thirdPartyPrefix =
    headlineCurrency === 'ARS' ? 'Por cobrar de terceros' : 'Por cobrar de terceros (ARS)';

  const items = [
    {
      id: 'liquid',
      label: `Liquidez disponible (${headlineCurrency})`,
      value: formatMoney(view.liquid, headlineCurrency),
      subtitle: view.liquiditySubtitle,
      icon: Landmark,
      color: view.liquid >= 0 ? 'text-[var(--text-primary)]' : 'text-[var(--negative)]',
      iconColor: view.liquid >= 0 ? 'text-[var(--text-secondary)]' : 'text-[var(--negative)]',
      hero: false,
    },
    {
      id: 'debt',
      label: `Deuda en tarjetas (${headlineCurrency})`,
      value: formatMoney(view.cardDebt, headlineCurrency),
      subtitle: view.cardDebtSubtitle,
      icon: CreditCard,
      color: view.cardDebt < 0 ? 'text-[var(--negative)]' : 'text-[var(--text-primary)]',
      iconColor: view.cardDebt < 0 ? 'text-[var(--negative)]' : 'text-[var(--text-secondary)]',
      hero: false,
    },
    {
      id: 'net',
      label: `Patrimonio neto (${headlineCurrency})`,
      value: formatMoney(view.netWorth, headlineCurrency),
      subtitle: view.netWorthSubtitle,
      icon: Wallet,
      color: view.netWorth >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]',
      iconColor: view.netWorth >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]',
      hero: true,
    },
  ];

  return (
    <section id="status-section" className="scroll-mt-24">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold tracking-tight text-[var(--text-primary)]">
          Estado actual hoy
        </h2>
        <span className="text-xs text-[var(--text-muted)]">
          Saldos reales · independiente del período
        </span>
      </div>
      <div className="grid grid-cols-1 divide-y divide-white/8 overflow-hidden rounded-2xl border border-white/14 bg-[var(--bg-surface)] shadow-sm sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {items.map((item) => {
          const Icon = item.icon;
          const showThirdPartyAction =
            item.id === 'net' && thirdPartyPending > 0 && Boolean(onInspectThirdParty);
          const extraCurrenciesOnly = showThirdPartyAction
            ? item.subtitle
                .split(' · ')
                .filter((part) => !part.startsWith('Por cobrar de terceros'))
                .join(' · ')
            : '';

          return (
            <div
              key={item.label}
              className={`px-4 py-3.5 sm:py-4 ${
                item.hero
                  ? view.netWorth >= 0
                    ? 'bg-gradient-to-br from-emerald-500/[0.08] via-[var(--bg-surface)] to-[var(--bg-surface)]'
                    : 'bg-gradient-to-br from-rose-500/[0.08] via-[var(--bg-surface)] to-[var(--bg-surface)]'
                  : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`text-xs font-medium ${
                    item.hero ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {item.label}
                </span>
                <Icon className={`h-4 w-4 ${item.iconColor}`} aria-hidden="true" />
              </div>
              <p
                className={`mt-1.5 font-bold tracking-tight tabular-nums ${
                  item.hero ? 'text-2xl sm:text-[1.85rem]' : 'text-xl sm:text-2xl'
                } ${item.color}`}
              >
                {item.value}
              </p>
              {showThirdPartyAction ? (
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums">
                  <button
                    type="button"
                    onClick={onInspectThirdParty}
                    className="inline-flex items-center gap-1 font-medium text-[var(--third-party)] transition hover:underline"
                  >
                    <span>
                      {thirdPartyPrefix}: {formatMoney(thirdPartyPending, 'ARS')}
                    </span>
                    <ArrowRight className="h-3 w-3 shrink-0" aria-hidden="true" />
                  </button>
                  {extraCurrenciesOnly && (
                    <span className="text-[var(--text-muted)]">· {extraCurrenciesOnly}</span>
                  )}
                </div>
              ) : (
                <p className="mt-1 text-xs text-[var(--text-muted)] tabular-nums">{item.subtitle}</p>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
