/**
 * Formats a numeric amount using Argentine locale grouping and the currency prefix.
 */
export function formatMoney(amount: number, currency = 'ARS'): string {
  const code = currency.toUpperCase();
  const prefix = code === 'USD' ? 'US$' : code === 'BRL' ? 'R$' : '$';
  if (!Number.isFinite(amount)) {
    return `${prefix} 0`;
  }
  const normalized = Math.abs(amount) < 0.005 ? 0 : amount;
  const abs = Math.abs(normalized);
  const formatted = new Intl.NumberFormat('es-AR', {
    minimumFractionDigits: Number.isInteger(abs) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(abs);
  const sign = normalized < 0 ? '-' : '';
  return `${sign}${prefix} ${formatted}`;
}

const MONTHS_SHORT_ES = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
];

const MONTHS_CAP_ES = [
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

/**
 * Formats an ISO date (YYYY-MM-DD) as Argentine short day + month (e.g. "9 nov").
 */
export function formatShortDateEs(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) return isoDate;
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  if (monthIdx < 0 || monthIdx > 11 || !Number.isInteger(day) || day < 1 || day > 31) {
    return isoDate;
  }
  return `${day} ${MONTHS_SHORT_ES[monthIdx]}`;
}

/**
 * Formats an ISO date (YYYY-MM-DD) as DD/MM/YYYY for unambiguous table/list display.
 */
export function formatDateEs(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) return isoDate;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

/**
 * Formats a YYYY-MM month key as short Spanish month + year (e.g. "Nov 2026").
 */
export function formatMonthEs(ym: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(ym.trim());
  if (!match) return ym;
  const monthIdx = Number(match[2]) - 1;
  if (monthIdx < 0 || monthIdx > 11) return ym;
  return `${MONTHS_CAP_ES[monthIdx]} ${match[1]}`;
}

export type TransactionAmountTone = 'positive' | 'negative' | 'info' | 'neutral';

export interface FormattedTransactionAmount {
  text: string;
  tone: TransactionAmountTone;
}

/**
 * Formats a transaction's display amount without double-negating signed adjustments
 * and showing cross-currency transfer legs ("origin → target").
 */
export function formatTransactionAmountDisplay(
  tx: {
    type: string;
    amount: number;
    currency: string;
    to_amount?: number | null;
  },
  toAccountCurrency?: string | null
): FormattedTransactionAmount {
  if (tx.type === 'transfer') {
    if (
      tx.to_amount != null &&
      toAccountCurrency &&
      toAccountCurrency.toUpperCase() !== tx.currency.toUpperCase()
    ) {
      return {
        text: `${formatMoney(tx.amount, tx.currency)} → ${formatMoney(tx.to_amount, toAccountCurrency)}`,
        tone: 'neutral',
      };
    }
    return {
      text: formatMoney(tx.amount, tx.currency),
      tone: 'neutral',
    };
  }

  if (tx.type === 'income' || tx.type === 'third_party_repayment') {
    return {
      text: `+${formatMoney(Math.abs(tx.amount), tx.currency)}`,
      tone: 'positive',
    };
  }

  if (tx.type === 'investment' || tx.type === 'third_party') {
    return {
      text: `-${formatMoney(Math.abs(tx.amount), tx.currency)}`,
      tone: 'info',
    };
  }

  if (tx.type === 'adjustment') {
    if (tx.amount >= 0) {
      return {
        text: `+${formatMoney(tx.amount, tx.currency)}`,
        tone: 'positive',
      };
    }
    return {
      text: formatMoney(tx.amount, tx.currency),
      tone: 'negative',
    };
  }

  return {
    text: `-${formatMoney(Math.abs(tx.amount), tx.currency)}`,
    tone: 'neutral',
  };
}
