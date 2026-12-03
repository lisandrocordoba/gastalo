import type { BatchImageMimeType, ExtractedBatchItem } from '../types';

export const MAX_BATCH_CAPTURES = 6;

export interface LocalCaptureFile {
  id: string;
  name: string;
  previewUrl: string;
  base64: string;
  mimeType: BatchImageMimeType;
  sizeBytes: number;
}

/**
 * Computes the exact sum (in integer cents) of all included extracted items matching targetCurrency.
 */
export function sumExtractedItemsExact(
  items: Pick<ExtractedBatchItem, 'amount' | 'currency' | 'included'>[],
  targetCurrency: string
): number {
  const target = targetCurrency.toUpperCase();
  let cents = 0;
  for (const item of items) {
    if (!item.included) continue;
    if (item.currency.toUpperCase() !== target) continue;
    if (!Number.isFinite(item.amount) || item.amount <= 0) continue;
    cents += Math.round(item.amount * 100);
  }
  return cents / 100;
}

/**
 * Formats a concise default description for a consolidated batch movement.
 */
export function formatBatchConsolidatedDescription(
  baseDescription: string,
  includedCount: number
): string {
  const clean = baseDescription.trim() || 'Movimientos agrupados';
  if (includedCount <= 1) return clean.slice(0, 140);
  if (/\(\d+\s*(movs?|ítems?|items?|viajes?|pagos?)\.?\)/i.test(clean)) {
    return clean.slice(0, 140);
  }
  return `${clean} (${includedCount} movs.)`.slice(0, 140);
}

function lastDayOfMonthIso(ym: string): string | null {
  const match = /^(\d{4})-(\d{2})$/.exec(ym);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return null;
  }
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${ym}-${String(lastDay).padStart(2, '0')}`;
}

/**
 * Resolves the consolidated movement date as the last day of the corresponding month.
 */
export function resolveBatchLastDayOfMonth(
  items: Pick<ExtractedBatchItem, 'date' | 'included'>[],
  fallbackDate: string
): string {
  const included = items.filter((it) => it.included);
  const source = included.length > 0 ? included : items;
  const monthCounts = new Map<string, number>();

  for (const it of source) {
    if (!it.date || !/^\d{4}-\d{2}-\d{2}$/.test(it.date)) continue;
    const ym = it.date.slice(0, 7);
    monthCounts.set(ym, (monthCounts.get(ym) ?? 0) + 1);
  }

  let bestMonth: string | null = null;
  let bestCount = -1;
  for (const [ym, count] of monthCounts.entries()) {
    if (count > bestCount || (count === bestCount && bestMonth !== null && ym > bestMonth)) {
      bestMonth = ym;
      bestCount = count;
    }
  }

  if (bestMonth) {
    const resolved = lastDayOfMonthIso(bestMonth);
    if (resolved) return resolved;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(fallbackDate)) {
    const resolved = lastDayOfMonthIso(fallbackDate.slice(0, 7));
    if (resolved) return resolved;
  }
  return fallbackDate;
}
