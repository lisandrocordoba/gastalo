import {
  computeCardStatements,
  computeOverdueCardAlerts,
  loadCardAlertSnapshot,
} from './db';
import type {
  Account,
  CardDueAlertLevel,
  CardDueNotification,
  Env,
  RecurringItem,
  Transaction,
} from './types';
import { addMonths, formatCurrency, isValidIsoDate, todayInTimezone } from './utils';

export const CARD_DUE_ALERTS_SENT_KEY = 'card_due_alerts_sent';
export const DEFAULT_CARD_DUE_LEAD_DAYS = 3;
const SENT_LOG_RETENTION_DAYS = 90;
const TELEGRAM_MAX_TEXT_LENGTH = 4000;

interface InlineButton {
  text: string;
  web_app?: { url: string };
}

export type CardDueSentLog = Record<string, string>;

export interface CardDueEvaluationResult {
  today: string;
  lead_days: number;
  alerts: CardDueNotification[];
  upcoming_all: CardDueNotification[];
  cards_without_due_day: Account[];
}

export interface RunCardDueAlertsResult {
  today: string;
  sentCount: number;
  alerts: CardDueNotification[];
  skipped?: 'missing_telegram_config' | 'no_pending_alerts' | 'dry_run';
  previewHtml?: string;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function diffCalendarDays(fromIso: string, toIso: string): number {
  const [fy, fm, fd] = fromIso.split('-').map(Number);
  const [ty, tm, td] = toIso.split('-').map(Number);
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.round((toUtc - fromUtc) / 86_400_000);
}

const LEVEL_PRIORITY: Record<CardDueAlertLevel, number> = {
  overdue: 0,
  due_today: 1,
  upcoming: 2,
};

function sortNotifications(items: CardDueNotification[]): void {
  items.sort(
    (a, b) =>
      LEVEL_PRIORITY[a.level] - LEVEL_PRIORITY[b.level] ||
      compareAscii(a.due_date, b.due_date) ||
      a.account_name.localeCompare(b.account_name, 'es')
  );
}

export function cardAlertKey(alert: Pick<CardDueNotification, 'account_id' | 'statement_month' | 'level'>): string {
  return `${alert.account_id}:${alert.statement_month}:${alert.level}`;
}

export function computeCardDueNotifications(
  accounts: Account[],
  cardTransactions: Transaction[],
  recurringItems: RecurringItem[],
  options: { today: string; leadDays?: number }
): CardDueEvaluationResult {
  const today = options.today;
  const rawLead = options.leadDays ?? DEFAULT_CARD_DUE_LEAD_DAYS;
  const leadDays = Number.isInteger(rawLead) ? Math.max(1, Math.min(rawLead, 31)) : DEFAULT_CARD_DUE_LEAD_DAYS;

  const creditCards = accounts.filter((a) => a.type === 'credit_card');
  const cardsWithoutDueDay = creditCards.filter(
    (a) =>
      a.due_day === null ||
      a.due_day === undefined ||
      !Number.isInteger(a.due_day) ||
      a.due_day < 1 ||
      a.due_day > 31
  );

  const alerts: CardDueNotification[] = [];
  const upcomingAll: CardDueNotification[] = [];
  const seenKeys = new Set<string>();

  // 1. All past-due unpaid balances (exact 1:1 parity with Dashboard overdue banner)
  const overdueAlerts = computeOverdueCardAlerts(accounts, cardTransactions, today);
  for (const ov of overdueAlerts) {
    const key = `${ov.account_id}:${ov.statement_month}`;
    seenKeys.add(key);
    const entry: CardDueNotification = {
      account_id: ov.account_id,
      account_name: ov.account_name,
      currency: ov.currency,
      statement_month: ov.statement_month,
      due_date: ov.due_date,
      days_until_due: diffCalendarDays(today, ov.due_date),
      level: 'overdue',
      total_due: ov.total_due,
      remaining_due: ov.remaining_due,
      unposted_recurring_total: 0,
      unposted_recurring_count: 0,
      status: ov.status,
    };
    alerts.push(entry);
    upcomingAll.push(entry);
  }

  // 2. Current month and next month (covers cross-month windows like Dec 29 -> Jan 1)
  const currentMonth = today.slice(0, 7);
  const monthsToCheck = [currentMonth, addMonths(currentMonth, 1)];
  for (const month of monthsToCheck) {
    const statements = computeCardStatements(
      accounts,
      cardTransactions,
      month,
      recurringItems,
      today
    );
    for (const stmt of statements) {
      if (!stmt.due_date || stmt.status === 'paid') continue;
      const key = `${stmt.account_id}:${stmt.statement_month}`;
      if (seenKeys.has(key)) continue;

      const daysUntil = diffCalendarDays(today, stmt.due_date);
      if (daysUntil < 0) continue;

      const unpostedItems = stmt.recurring_items.filter((r) => !r.posted_transaction_id);
      const unpostedTotal = round2(unpostedItems.reduce((sum, r) => sum + r.amount, 0));

      if (stmt.remaining_due <= 0.01 && unpostedTotal <= 0.01) continue;

      seenKeys.add(key);
      const entry: CardDueNotification = {
        account_id: stmt.account_id,
        account_name: stmt.account_name,
        currency: stmt.currency,
        statement_month: stmt.statement_month,
        due_date: stmt.due_date,
        days_until_due: daysUntil,
        level: daysUntil === 0 ? 'due_today' : 'upcoming',
        total_due: stmt.total_due,
        remaining_due: stmt.remaining_due,
        unposted_recurring_total: unpostedTotal,
        unposted_recurring_count: unpostedItems.length,
        status: stmt.status,
      };
      upcomingAll.push(entry);
      if (daysUntil <= leadDays) {
        alerts.push(entry);
      }
    }
  }

  sortNotifications(alerts);
  sortNotifications(upcomingAll);

  return {
    today,
    lead_days: leadDays,
    alerts,
    upcoming_all: upcomingAll,
    cards_without_due_day: cardsWithoutDueDay,
  };
}

export function parseCardDueSentLog(raw: string | null | undefined): CardDueSentLog {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: CardDueSentLog = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && isValidIsoDate(v)) {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function filterUnsentCardDueAlerts(
  alerts: CardDueNotification[],
  sentLog: CardDueSentLog
): CardDueNotification[] {
  return alerts.filter((a) => !(cardAlertKey(a) in sentLog));
}

export function mergeSentCardDueAlerts(
  sentLog: CardDueSentLog,
  sentAlerts: CardDueNotification[],
  today: string,
  retentionDays = SENT_LOG_RETENTION_DAYS
): CardDueSentLog {
  const next: CardDueSentLog = {};
  for (const [key, sentDate] of Object.entries(sentLog)) {
    if (isValidIsoDate(sentDate) && diffCalendarDays(sentDate, today) <= retentionDays) {
      next[key] = sentDate;
    }
  }
  for (const alert of sentAlerts) {
    next[cardAlertKey(alert)] = today;
  }
  return next;
}

function formatDueAmountDetail(alert: CardDueNotification): string {
  if (alert.remaining_due > 0.01) {
    const base = formatCurrency(alert.remaining_due, alert.currency);
    const partialPart =
      alert.status === 'partial'
        ? ` (parcial de ${formatCurrency(alert.total_due, alert.currency)})`
        : '';
    const unpostedPart =
      alert.unposted_recurring_count > 0 && alert.unposted_recurring_total > 0.01
        ? ` + ${formatCurrency(alert.unposted_recurring_total, alert.currency)} sin cargar`
        : '';
    return `${base}${partialPart}${unpostedPart}`;
  }
  const noun = alert.unposted_recurring_count === 1 ? 'suscripción' : 'suscripciones';
  return `estimado ${formatCurrency(alert.unposted_recurring_total, alert.currency)} (${alert.unposted_recurring_count} ${noun} sin cargar)`;
}

function formatWhenText(alert: CardDueNotification): string {
  if (alert.days_until_due < 0) {
    const overdueDays = Math.abs(alert.days_until_due);
    const dayWord = overdueDays === 1 ? 'día' : 'días';
    return `venció el ${alert.due_date} (hace ${overdueDays} ${dayWord})`;
  }
  if (alert.days_until_due === 0) {
    return `vence hoy (${alert.due_date})`;
  }
  const dayWord = alert.days_until_due === 1 ? 'día' : 'días';
  return `vence en ${alert.days_until_due} ${dayWord} (${alert.due_date})`;
}

function formatAlertLine(alert: CardDueNotification): string {
  return `• <b>${escapeHtml(alert.account_name)}</b> (${escapeHtml(alert.statement_month)}): <b>${escapeHtml(formatDueAmountDetail(alert))}</b>\n   <i>${escapeHtml(formatWhenText(alert))}</i>`;
}

export function formatProactiveCardDueAlertHtml(alerts: CardDueNotification[]): string {
  const overdue = alerts.filter((a) => a.level === 'overdue');
  const dueToday = alerts.filter((a) => a.level === 'due_today');
  const upcoming = alerts.filter((a) => a.level === 'upcoming');

  const lines: string[] = ['💳 <b>Alerta de vencimiento de tarjetas</b>'];

  if (overdue.length > 0) {
    lines.push('', '🚨 <b>Vencidos sin pagar</b>');
    for (const a of overdue) lines.push(formatAlertLine(a));
  }
  if (dueToday.length > 0) {
    lines.push('', '⏰ <b>Vencen hoy</b>');
    for (const a of dueToday) lines.push(formatAlertLine(a));
  }
  if (upcoming.length > 0) {
    lines.push('', '⏳ <b>Próximos a vencer</b>');
    for (const a of upcoming) lines.push(formatAlertLine(a));
  }

  lines.push(
    '',
    '<i>Al registrar el pago del resumen desde el Dashboard o por chat, estas alertas dejan de aparecer.</i>'
  );

  return lines.join('\n');
}

export function formatCardDueOverviewHtml(result: CardDueEvaluationResult): string {
  const { upcoming_all: all, cards_without_due_day: missingDue } = result;
  const lines: string[] = ['💳 <b>Vencimientos de tarjetas</b>'];

  if (all.length === 0) {
    lines.push('', '✅ No tenés resúmenes vencidos ni próximos con saldo pendiente.');
  } else {
    const overdue = all.filter((a) => a.level === 'overdue');
    const dueToday = all.filter((a) => a.level === 'due_today');
    const upcoming = all.filter((a) => a.level === 'upcoming');

    if (overdue.length > 0) {
      lines.push('', '🚨 <b>Vencidos sin pagar</b>');
      for (const a of overdue) lines.push(formatAlertLine(a));
    }
    if (dueToday.length > 0) {
      lines.push('', '⏰ <b>Vencen hoy</b>');
      for (const a of dueToday) lines.push(formatAlertLine(a));
    }
    if (upcoming.length > 0) {
      lines.push('', '📅 <b>Próximos resúmenes</b>');
      for (const a of upcoming) lines.push(formatAlertLine(a));
    }
  }

  if (missingDue.length > 0) {
    const names = missingDue.map((c) => escapeHtml(c.name)).join(', ');
    lines.push(
      '',
      `⚙️ <i>Sin día de vencimiento configurado: ${names}. Configuralo en el Dashboard para recibir alertas automáticas.</i>`
    );
  } else {
    lines.push(
      '',
      `🔔 <i>Las alertas automáticas avisan hasta ${result.lead_days} días antes, el día del vencimiento y si queda vencido.</i>`
    );
  }

  return lines.join('\n');
}

function isMissingSettingsTableError(err: unknown): boolean {
  return err instanceof Error && /no such table:\s*app_settings/i.test(err.message);
}

async function readCardDueSentLog(db: D1Database): Promise<CardDueSentLog> {
  try {
    const row = await db
      .prepare('SELECT value FROM app_settings WHERE key = ?')
      .bind(CARD_DUE_ALERTS_SENT_KEY)
      .first<{ value: string }>();
    return parseCardDueSentLog(row?.value);
  } catch (err) {
    if (!isMissingSettingsTableError(err)) {
      console.warn('Error reading card_due_alerts_sent:', err);
    }
    return {};
  }
}

async function writeCardDueSentLog(db: D1Database, log: CardDueSentLog): Promise<void> {
  const now = new Date().toISOString();
  try {
    await db
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .bind(CARD_DUE_ALERTS_SENT_KEY, JSON.stringify(log), now)
      .run();
  } catch (err) {
    if (!isMissingSettingsTableError(err)) {
      throw err;
    }
  }
}

function truncateHtmlByLines(htmlText: string, maxLen = TELEGRAM_MAX_TEXT_LENGTH): string {
  if (htmlText.length <= maxLen) return htmlText;
  const suffix = '\n…';
  const budget = Math.max(0, maxLen - suffix.length);
  const kept: string[] = [];
  let len = 0;
  for (const line of htmlText.split('\n')) {
    const addLen = (kept.length > 0 ? 1 : 0) + line.length;
    if (len + addLen > budget) break;
    kept.push(line);
    len += addLen;
  }
  return kept.length > 0 ? `${kept.join('\n')}${suffix}` : `${htmlText.slice(0, budget).replace(/<[^>]*$/, '')}${suffix}`;
}

async function sendTelegramAlertMessage(
  env: Env,
  chatId: number,
  htmlText: string
): Promise<void> {
  const safeText = truncateHtmlByLines(htmlText);
  const inlineKeyboard: InlineButton[][] | undefined = env.DASHBOARD_URL
    ? [[{ text: '💳 Abrir tarjetas', web_app: { url: env.DASHBOARD_URL } }]]
    : undefined;

  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text: safeText,
      parse_mode: 'HTML',
      ...(inlineKeyboard ? { reply_markup: { inline_keyboard: inlineKeyboard } } : {}),
    }),
  });
  const json = (await res.json()) as { ok: boolean; description?: string };
  if (!json.ok) {
    throw new Error(`Telegram sendMessage failed: ${json.description ?? res.status}`);
  }
}

export async function runScheduledCardDueAlerts(
  env: Env,
  options: { today?: string; leadDays?: number; dryRun?: boolean; force?: boolean } = {}
): Promise<RunCardDueAlertsResult> {
  const tz = env.TIMEZONE || 'America/Argentina/Buenos_Aires';
  const today = options.today && isValidIsoDate(options.today) ? options.today : todayInTimezone(tz);

  const allowedId = Number(env.ALLOWED_TELEGRAM_USER_ID);
  if (!env.TELEGRAM_BOT_TOKEN?.trim() || !Number.isSafeInteger(allowedId) || allowedId <= 0) {
    return {
      today,
      sentCount: 0,
      alerts: [],
      skipped: 'missing_telegram_config',
    };
  }

  const [snapshot, sentLog] = await Promise.all([
    loadCardAlertSnapshot(env.DB),
    readCardDueSentLog(env.DB),
  ]);

  const evaluation = computeCardDueNotifications(
    snapshot.accounts,
    snapshot.cardTransactions,
    snapshot.recurringItems,
    { today, leadDays: options.leadDays }
  );

  const toSend = options.force
    ? evaluation.alerts
    : filterUnsentCardDueAlerts(evaluation.alerts, sentLog);

  if (toSend.length === 0) {
    return {
      today,
      sentCount: 0,
      alerts: [],
      skipped: 'no_pending_alerts',
    };
  }

  const html = formatProactiveCardDueAlertHtml(toSend);

  if (options.dryRun) {
    return {
      today,
      sentCount: 0,
      alerts: toSend,
      skipped: 'dry_run',
      previewHtml: html,
    };
  }

  await sendTelegramAlertMessage(env, allowedId, html);

  const nextLog = mergeSentCardDueAlerts(sentLog, toSend, today);
  await writeCardDueSentLog(env.DB, nextLog);

  return {
    today,
    sentCount: toSend.length,
    alerts: toSend,
    previewHtml: html,
  };
}
