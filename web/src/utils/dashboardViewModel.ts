import type { AccountWithBalance, FxSnapshot, MonthProjection, MonthSummary } from '../types';
import { formatMoney } from './format';

export interface SummarySubtitles {
  expenseSubtitle: string;
  cardPurchasesSubtitle: string;
}

export interface CurrentStatusMetrics {
  liquidArs: number;
  liquidUsd: number;
  liquidBrl: number;
  cardDebtArs: number;
  cardDebtUsd: number;
  cardDebtBrl: number;
  netWorthArs: number;
  netWorthUsd: number;
  netWorthBrl: number;
  liquiditySubtitle: string;
  cardDebtSubtitle: string;
  netWorthSubtitle: string;
}

function formatForeignPlusParts(usdAmount: number, brlAmount: number): string[] {
  const parts: string[] = [];
  if (usdAmount > 0) parts.push(`+ ${formatMoney(usdAmount, 'USD')}`);
  if (brlAmount > 0) parts.push(`+ ${formatMoney(brlAmount, 'BRL')}`);
  return parts;
}

function formatForeignIncludedParts(usdAmount: number, brlAmount: number): string[] {
  const parts: string[] = [];
  if (usdAmount > 0) parts.push(formatMoney(usdAmount, 'USD'));
  if (brlAmount > 0) parts.push(formatMoney(brlAmount, 'BRL'));
  return parts;
}

function sumBalanceByCurrency(
  accounts: Pick<AccountWithBalance, 'type' | 'currency' | 'balance'>[],
  isCard: boolean,
  currency: 'ARS' | 'USD' | 'BRL'
): number {
  return accounts
    .filter(
      (a) => (isCard ? a.type === 'credit_card' : a.type !== 'credit_card') && a.currency === currency
    )
    .reduce((sum, a) => sum + a.balance, 0);
}

function formatForeignBalanceParts(usdAmount: number, brlAmount: number): string[] {
  const parts: string[] = [];
  if (usdAmount !== 0) parts.push(`USD: ${formatMoney(usdAmount, 'USD')}`);
  if (brlAmount !== 0) parts.push(`BRL: ${formatMoney(brlAmount, 'BRL')}`);
  return parts;
}

/**
 * Formats an approximate ARS equivalent for a USD/BRL amount using the active FX snapshot.
 */
export function formatFxEquivalent(
  amount: number,
  currency: string,
  fx?: Pick<FxSnapshot, 'usd_to_ars' | 'brl_to_ars'> | null
): string | null {
  if (!fx || !Number.isFinite(amount) || amount === 0) return null;
  const cur = currency.toUpperCase();
  if (cur === 'USD' && fx.usd_to_ars && fx.usd_to_ars > 0) {
    return `≈ ${formatMoney(Math.round(amount * fx.usd_to_ars * 100) / 100, 'ARS')}`;
  }
  if (cur === 'BRL' && fx.brl_to_ars && fx.brl_to_ars > 0) {
    return `≈ ${formatMoney(Math.round(amount * fx.brl_to_ars * 100) / 100, 'ARS')}`;
  }
  return null;
}

/**
 * Builds secondary currency subtitles for the summary KPI cards.
 */
export function buildSummarySubtitles(
  summary: Pick<
    MonthSummary,
    | 'usd_expense'
    | 'brl_expense'
    | 'expense_fx_ars'
    | 'card_purchases_usd'
    | 'card_purchases_brl'
    | 'card_purchases_fx_ars'
  >
): SummarySubtitles {
  const usdExp = summary.usd_expense ?? 0;
  const brlExp = summary.brl_expense ?? 0;
  const expenseFxArs = summary.expense_fx_ars ?? 0;

  let expenseSubtitle: string;
  if (expenseFxArs > 0 && (usdExp > 0 || brlExp > 0)) {
    const included = formatForeignIncludedParts(usdExp, brlExp).join(' · ');
    expenseSubtitle = `Incl. ${included} (≈ ${formatMoney(expenseFxArs)})`;
  } else {
    const foreignExpenseParts = formatForeignPlusParts(usdExp, brlExp);
    expenseSubtitle =
      foreignExpenseParts.length > 0
        ? foreignExpenseParts.join(' · ')
        : 'Cuentas líquidas y pagos TC';
  }

  const cardUsd = summary.card_purchases_usd ?? 0;
  const cardBrl = summary.card_purchases_brl ?? 0;
  const cardFxArs = summary.card_purchases_fx_ars ?? 0;

  let cardPurchasesSubtitle: string;
  if (cardFxArs > 0 && (cardUsd > 0 || cardBrl > 0)) {
    const included = formatForeignIncludedParts(cardUsd, cardBrl).join(' · ');
    cardPurchasesSubtitle = `Incl. ${included} (≈ ${formatMoney(cardFxArs)}) · No resta liquidez`;
  } else {
    const foreignCardParts = formatForeignPlusParts(cardUsd, cardBrl);
    cardPurchasesSubtitle =
      foreignCardParts.length > 0
        ? `${foreignCardParts.join(' · ')} · No resta liquidez`
        : 'Financiado · no resta liquidez';
  }

  return { expenseSubtitle, cardPurchasesSubtitle };
}

/**
 * Builds the subtitle for the consolidated Savings / Investment KPI cell.
 */
export function buildSavingsSubtitle(
  summary: Pick<MonthSummary, 'investment' | 'usd_savings'>
): string {
  const inv = summary.investment ?? 0;
  const usd = summary.usd_savings ?? 0;
  if (inv > 0 && usd > 0) {
    return `Inv. ${formatMoney(inv)} · USD ${formatMoney(usd)}`;
  }
  if (usd > 0) {
    return 'Compra neta de USD';
  }
  if (inv > 0) {
    return 'Inversiones · excluido de consumo';
  }
  return 'Inversiones y compra USD';
}

/**
 * Aggregates liquid, credit card, and net worth totals per currency and builds status subtitles.
 */
export function buildCurrentStatusMetrics(
  accounts: Pick<AccountWithBalance, 'type' | 'currency' | 'balance'>[],
  thirdPartyPending: number
): CurrentStatusMetrics {
  const liquidArs = sumBalanceByCurrency(accounts, false, 'ARS');
  const liquidUsd = sumBalanceByCurrency(accounts, false, 'USD');
  const liquidBrl = sumBalanceByCurrency(accounts, false, 'BRL');

  const cardDebtArs = sumBalanceByCurrency(accounts, true, 'ARS');
  const cardDebtUsd = sumBalanceByCurrency(accounts, true, 'USD');
  const cardDebtBrl = sumBalanceByCurrency(accounts, true, 'BRL');

  const netWorthArs = liquidArs + cardDebtArs;
  const netWorthUsd = liquidUsd + cardDebtUsd;
  const netWorthBrl = liquidBrl + cardDebtBrl;

  const liquidForeignParts = formatForeignBalanceParts(liquidUsd, liquidBrl);
  const cardDebtForeignParts = formatForeignBalanceParts(cardDebtUsd, cardDebtBrl);
  const netWorthSubtitleParts = [
    thirdPartyPending > 0 ? `Por cobrar de terceros: ${formatMoney(thirdPartyPending)}` : null,
    ...formatForeignBalanceParts(netWorthUsd, netWorthBrl),
  ].filter((part): part is string => part !== null);

  return {
    liquidArs,
    liquidUsd,
    liquidBrl,
    cardDebtArs,
    cardDebtUsd,
    cardDebtBrl,
    netWorthArs,
    netWorthUsd,
    netWorthBrl,
    liquiditySubtitle:
      liquidForeignParts.length > 0
        ? liquidForeignParts.join(' · ')
        : 'Cuentas líquidas + Reservas',
    cardDebtSubtitle:
      cardDebtForeignParts.length > 0
        ? cardDebtForeignParts.join(' · ')
        : 'Saldo acumulado en tarjetas',
    netWorthSubtitle:
      netWorthSubtitleParts.length > 0
        ? netWorthSubtitleParts.join(' · ')
        : 'Liquidez menos deuda en TC',
  };
}

/**
 * Resolves the heading title for the future projection card based on savings accounts.
 */
export function buildProjectionTitle(accounts: Pick<AccountWithBalance, 'type' | 'name'>[]): string {
  const savingsAccounts = accounts.filter((a) => a.type === 'savings');
  return savingsAccounts.length === 1
    ? `Próximos meses vs. ${savingsAccounts[0].name}`
    : 'Próximos meses vs. Reservas / Ahorros';
}

/**
 * Formats the breakdown subtitle for a single projected month (1-pay card charges + installments + recurring items).
 */
export function buildProjectionMonthMeta(
  m: Pick<
    MonthProjection,
    | 'card_one_pay_total_amount'
    | 'card_one_pay_usd_total_amount'
    | 'card_one_pay_brl_total_amount'
    | 'installments_total_amount'
    | 'installments_usd_total_amount'
    | 'installments_brl_total_amount'
    | 'recurring_total_amount'
    | 'recurring_usd_total_amount'
    | 'recurring_brl_total_amount'
    | 'fx_estimated_ars'
  >
): string {
  const parts: string[] = [];
  if ((m.card_one_pay_total_amount ?? 0) > 0) {
    parts.push(`1 pago TC: ${formatMoney(m.card_one_pay_total_amount ?? 0)}`);
  }
  parts.push(`Cuotas: ${formatMoney(m.installments_total_amount)}`);
  parts.push(`Fijos: ${formatMoney(m.recurring_total_amount)}`);

  const totalUsd =
    (m.card_one_pay_usd_total_amount ?? 0) +
    (m.recurring_usd_total_amount ?? 0) +
    (m.installments_usd_total_amount ?? 0);
  const totalBrl =
    (m.card_one_pay_brl_total_amount ?? 0) +
    (m.recurring_brl_total_amount ?? 0) +
    (m.installments_brl_total_amount ?? 0);
  const fxEst = m.fx_estimated_ars ?? 0;

  if (fxEst > 0 && (totalUsd > 0 || totalBrl > 0)) {
    const foreignLabels: string[] = [];
    if (totalUsd > 0) foreignLabels.push(formatMoney(totalUsd, 'USD'));
    if (totalBrl > 0) foreignLabels.push(formatMoney(totalBrl, 'BRL'));
    parts.push(`Incl. ${foreignLabels.join(' + ')} (≈ ${formatMoney(fxEst)})`);
  } else {
    if (totalUsd > 0) {
      parts.push(`USD: ${formatMoney(totalUsd, 'USD')}`);
    }
    if (totalBrl > 0) {
      parts.push(`BRL: ${formatMoney(totalBrl, 'BRL')}`);
    }
  }
  return parts.join(' · ');
}

/**
 * Determines the primary display currency when no ARS accounts exist, defaulting to ARS.
 */
export function resolveHeadlineCurrency(
  accounts: Pick<AccountWithBalance, 'currency'>[]
): 'ARS' | 'USD' | 'BRL' {
  const currencies = new Set(accounts.map((a) => a.currency.toUpperCase()));
  if (currencies.has('ARS') || currencies.size === 0) return 'ARS';
  if (currencies.has('USD')) return 'USD';
  if (currencies.has('BRL')) return 'BRL';
  return 'ARS';
}

export interface HeadlineStatusView {
  headlineCurrency: 'ARS' | 'USD' | 'BRL';
  liquid: number;
  cardDebt: number;
  netWorth: number;
  liquiditySubtitle: string;
  cardDebtSubtitle: string;
  netWorthSubtitle: string;
}

/**
 * Builds the primary currency totals and secondary-currency subtitles for CurrentStatusBar,
 * preserving BRL/USD/ARS breakdowns even in workspaces without ARS accounts.
 */
export function buildHeadlineStatusView(
  accounts: Pick<AccountWithBalance, 'type' | 'currency' | 'balance'>[],
  thirdPartyPending: number
): HeadlineStatusView {
  const metrics = buildCurrentStatusMetrics(accounts, thirdPartyPending);
  const headlineCurrency = resolveHeadlineCurrency(accounts);

  const liquidByCurrency = {
    ARS: metrics.liquidArs,
    USD: metrics.liquidUsd,
    BRL: metrics.liquidBrl,
  } as const;
  const debtByCurrency = {
    ARS: metrics.cardDebtArs,
    USD: metrics.cardDebtUsd,
    BRL: metrics.cardDebtBrl,
  } as const;
  const netByCurrency = {
    ARS: metrics.netWorthArs,
    USD: metrics.netWorthUsd,
    BRL: metrics.netWorthBrl,
  } as const;

  const secondaryOrder = (['ARS', 'USD', 'BRL'] as const).filter((c) => c !== headlineCurrency);
  const formatSecondary = (byCur: Record<'ARS' | 'USD' | 'BRL', number>): string[] =>
    secondaryOrder
      .filter((c) => byCur[c] !== 0)
      .map((c) => `${c}: ${formatMoney(byCur[c], c)}`);

  const liquidExtra = formatSecondary(liquidByCurrency);
  const debtExtra = formatSecondary(debtByCurrency);
  const netExtra = formatSecondary(netByCurrency);

  const thirdPartyLabel =
    thirdPartyPending > 0
      ? headlineCurrency === 'ARS'
        ? `Por cobrar de terceros: ${formatMoney(thirdPartyPending, 'ARS')}`
        : `Por cobrar de terceros (ARS): ${formatMoney(thirdPartyPending, 'ARS')}`
      : null;

  const netParts = [thirdPartyLabel, ...netExtra].filter((p): p is string => p !== null);

  return {
    headlineCurrency,
    liquid: liquidByCurrency[headlineCurrency],
    cardDebt: debtByCurrency[headlineCurrency],
    netWorth: netByCurrency[headlineCurrency],
    liquiditySubtitle:
      liquidExtra.length > 0 ? liquidExtra.join(' · ') : 'Cuentas líquidas + Reservas',
    cardDebtSubtitle:
      debtExtra.length > 0 ? debtExtra.join(' · ') : 'Saldo acumulado en tarjetas',
    netWorthSubtitle:
      netParts.length > 0 ? netParts.join(' · ') : 'Liquidez menos deuda en tarjetas',
  };
}
