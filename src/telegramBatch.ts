import { resolveBatchOccurredAt, sumBatchItemsExact } from './gemini';
import type {
  AccountWithBalance,
  BatchExtractionResult,
  Category,
} from './types';
import { formatCurrency, shortId } from './utils';

export const MAX_TELEGRAM_BATCH_PHOTOS = 6;
const BATCH_SESSION_TTL_MS = 30 * 60 * 1000;
const BATCH_DRAFT_TTL_MS = 2 * 60 * 60 * 1000;

export interface TelegramBatchSession {
  active: boolean;
  hint: string;
  created_at: string;
}

export interface TelegramBatchPhotoItem {
  message_id: number;
  file_id: string;
  caption?: string;
  created_at: string;
}

export interface TelegramBatchDraft {
  id: string;
  chat_id: number;
  created_at: string;
  photo_count: number;
  extraction: BatchExtractionResult;
}

function sessionKey(chatId: number): string {
  return `tg_batch_state:${chatId}`;
}

function itemKeyPrefix(chatId: number): string {
  return `tg_batch_item:${chatId}:`;
}

function itemKey(chatId: number, messageId: number): string {
  return `${itemKeyPrefix(chatId)}${String(Math.max(0, messageId)).padStart(12, '0')}`;
}

function draftKey(draftId: string): string {
  return `tg_batch_draft:${draftId}`;
}

function isMissingSettingsTableError(err: unknown): boolean {
  return err instanceof Error && /no such table:\s*app_settings/i.test(err.message);
}

function isFresh(iso: string | undefined, ttlMs: number, nowMs = Date.now()): boolean {
  if (!iso) return false;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) && nowMs - ts >= 0 && nowMs - ts < ttlMs;
}

export async function startTelegramBatch(
  db: D1Database,
  chatId: number,
  hint = ''
): Promise<TelegramBatchSession> {
  await clearTelegramBatchSession(db, chatId);
  const now = new Date().toISOString();
  const session: TelegramBatchSession = {
    active: true,
    hint: hint.trim().slice(0, 240),
    created_at: now,
  };
  await db
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .bind(sessionKey(chatId), JSON.stringify(session), now)
    .run();
  return session;
}

export async function getActiveTelegramBatch(
  db: D1Database,
  chatId: number,
  nowMs = Date.now()
): Promise<TelegramBatchSession | null> {
  try {
    const row = await db
      .prepare('SELECT value FROM app_settings WHERE key = ?')
      .bind(sessionKey(chatId))
      .first<{ value: string }>();
    if (!row?.value) return null;
    const parsed = JSON.parse(row.value) as Partial<TelegramBatchSession>;
    if (!parsed.active || !isFresh(parsed.created_at, BATCH_SESSION_TTL_MS, nowMs)) {
      return null;
    }
    return {
      active: true,
      hint: typeof parsed.hint === 'string' ? parsed.hint : '',
      created_at: parsed.created_at!,
    };
  } catch (err) {
    if (isMissingSettingsTableError(err)) return null;
    return null;
  }
}

export async function updateTelegramBatchHint(
  db: D1Database,
  chatId: number,
  hint: string
): Promise<void> {
  const active = await getActiveTelegramBatch(db, chatId);
  if (!active) return;
  const now = new Date().toISOString();
  const next: TelegramBatchSession = {
    active: true,
    hint: hint.trim().slice(0, 240),
    created_at: now,
  };
  await db
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .bind(sessionKey(chatId), JSON.stringify(next), now)
    .run();
}

export async function listTelegramBatchPhotos(
  db: D1Database,
  chatId: number
): Promise<TelegramBatchPhotoItem[]> {
  try {
    const rows = await db
      .prepare('SELECT value FROM app_settings WHERE key LIKE ? ORDER BY key ASC')
      .bind(`${itemKeyPrefix(chatId)}%`)
      .all<{ value: string }>();
    const items: TelegramBatchPhotoItem[] = [];
    for (const row of rows.results ?? []) {
      try {
        const parsed = JSON.parse(row.value) as Partial<TelegramBatchPhotoItem>;
        if (typeof parsed.file_id === 'string' && parsed.file_id) {
          items.push({
            message_id: Number(parsed.message_id ?? 0),
            file_id: parsed.file_id,
            caption: typeof parsed.caption === 'string' ? parsed.caption : undefined,
            created_at: typeof parsed.created_at === 'string' ? parsed.created_at : '',
          });
        }
      } catch {
        // Ignore malformed entries
      }
    }
    return items;
  } catch (err) {
    if (isMissingSettingsTableError(err)) return [];
    return [];
  }
}

export async function addTelegramBatchPhoto(
  db: D1Database,
  chatId: number,
  photo: { message_id: number; file_id: string; caption?: string }
): Promise<{ added: boolean; count: number; limitReached: boolean }> {
  const existing = await listTelegramBatchPhotos(db, chatId);
  const alreadyQueued = existing.some((p) => p.message_id === photo.message_id);
  if (!alreadyQueued && existing.length >= MAX_TELEGRAM_BATCH_PHOTOS) {
    return { added: false, count: existing.length, limitReached: true };
  }

  const now = new Date().toISOString();
  const record: TelegramBatchPhotoItem = {
    message_id: photo.message_id,
    file_id: photo.file_id,
    caption: photo.caption?.trim() ? photo.caption.trim().slice(0, 240) : undefined,
    created_at: now,
  };
  await db
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .bind(itemKey(chatId, photo.message_id), JSON.stringify(record), now)
    .run();

  const updated = await listTelegramBatchPhotos(db, chatId);
  return { added: !alreadyQueued, count: updated.length, limitReached: false };
}

export async function clearTelegramBatchSession(db: D1Database, chatId: number): Promise<void> {
  try {
    await db.batch([
      db.prepare('DELETE FROM app_settings WHERE key = ?').bind(sessionKey(chatId)),
      db.prepare('DELETE FROM app_settings WHERE key LIKE ?').bind(`${itemKeyPrefix(chatId)}%`),
    ]);
  } catch (err) {
    if (!isMissingSettingsTableError(err)) {
      throw err;
    }
  }
}

export async function saveTelegramBatchDraft(
  db: D1Database,
  chatId: number,
  photoCount: number,
  extraction: BatchExtractionResult
): Promise<TelegramBatchDraft> {
  const id = shortId();
  const now = new Date().toISOString();
  const draft: TelegramBatchDraft = {
    id,
    chat_id: chatId,
    created_at: now,
    photo_count: photoCount,
    extraction,
  };
  await db
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .bind(draftKey(id), JSON.stringify(draft), now)
    .run();
  return draft;
}

export async function getTelegramBatchDraft(
  db: D1Database,
  draftId: string,
  chatId: number,
  nowMs = Date.now()
): Promise<TelegramBatchDraft | null> {
  try {
    const row = await db
      .prepare('SELECT value FROM app_settings WHERE key = ?')
      .bind(draftKey(draftId))
      .first<{ value: string }>();
    if (!row?.value) return null;
    const parsed = JSON.parse(row.value) as Partial<TelegramBatchDraft>;
    if (
      parsed.chat_id !== chatId ||
      !parsed.extraction ||
      !isFresh(parsed.created_at, BATCH_DRAFT_TTL_MS, nowMs)
    ) {
      return null;
    }
    return parsed as TelegramBatchDraft;
  } catch {
    return null;
  }
}

export async function toggleTelegramBatchDraftItem(
  db: D1Database,
  draftId: string,
  chatId: number,
  itemIndex: number
): Promise<TelegramBatchDraft | null> {
  const draft = await getTelegramBatchDraft(db, draftId, chatId);
  if (!draft) return null;
  if (itemIndex < 0 || itemIndex >= draft.extraction.items.length) return draft;

  const nextItems = draft.extraction.items.map((it, idx) =>
    idx === itemIndex ? { ...it, included: !it.included } : it
  );
  const includedCount = nextItems.filter((it) => it.included).length;
  const totalAmount = sumBatchItemsExact(nextItems, draft.extraction.suggested_currency);
  const suggestedOccurredAt = resolveBatchOccurredAt(
    nextItems,
    draft.extraction.suggested_occurred_at
  );

  const updated: TelegramBatchDraft = {
    ...draft,
    extraction: {
      ...draft.extraction,
      items: nextItems,
      included_count: includedCount,
      excluded_count: nextItems.length - includedCount,
      total_amount: totalAmount,
      suggested_occurred_at: suggestedOccurredAt,
    },
  };

  await db
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .bind(draftKey(draftId), JSON.stringify(updated), new Date().toISOString())
    .run();

  return updated;
}

export async function deleteTelegramBatchDraft(db: D1Database, draftId: string): Promise<void> {
  try {
    await db.prepare('DELETE FROM app_settings WHERE key = ?').bind(draftKey(draftId)).run();
  } catch (err) {
    if (!isMissingSettingsTableError(err)) {
      throw err;
    }
  }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function formatTelegramBatchPreviewHtml(
  draft: TelegramBatchDraft,
  accounts: AccountWithBalance[],
  categories: Category[]
): string {
  const ex = draft.extraction;
  const accName =
    accounts.find((a) => a.id === ex.suggested_account_id)?.name ??
    ex.suggested_account_id ??
    'Sin cuenta';
  const cat = categories.find((c) => c.id === ex.suggested_category_id);
  const catLabel = cat ? `${cat.icon} ${cat.name}` : 'Sin categoría';
  const typeLabel = ex.suggested_type === 'income' ? 'Ingreso agrupado' : 'Gasto agrupado';

  const lines: string[] = [
    `🧮 <b>Resumen de ${draft.photo_count} ${draft.photo_count === 1 ? 'captura' : 'capturas'}</b>`,
    `• <b>Total a registrar:</b> ${formatCurrency(ex.total_amount, ex.suggested_currency)} (${ex.included_count}/${ex.items.length} ítems)`,
    `• <b>Concepto:</b> ${escapeHtml(ex.suggested_description)} (${typeLabel})`,
    `• <b>Cuenta:</b> ${escapeHtml(accName)} · <b>Categoría:</b> ${escapeHtml(catLabel)}`,
    `• <b>Fecha:</b> ${ex.suggested_occurred_at}`,
  ];

  if (ex.duplicate_count > 0) {
    lines.push(
      `♻️ <i>Se omitieron ${ex.duplicate_count} ${ex.duplicate_count === 1 ? 'duplicado' : 'duplicados'} entre capturas.</i>`
    );
  }
  for (const w of ex.warnings) {
    lines.push(`⚠️ <i>${escapeHtml(w)}</i>`);
  }

  lines.push('');
  const maxShown = 25;
  for (let i = 0; i < Math.min(ex.items.length, maxShown); i++) {
    const it = ex.items[i];
    const mark = it.included ? '✅' : '⬜';
    const datePart = it.date ? it.date.slice(5) : '';
    const timePart = it.time ? ` ${it.time}` : '';
    const when = datePart ? `${datePart}${timePart} · ` : '';
    const reason = !it.included && it.exclude_reason ? ` <i>(${escapeHtml(it.exclude_reason)})</i>` : '';
    lines.push(
      `${mark} <b>${i + 1}.</b> ${when}${escapeHtml(it.merchant)} — ${formatCurrency(it.amount, it.currency)}${reason}`
    );
  }
  if (ex.items.length > maxShown) {
    lines.push(`<i>… y ${ex.items.length - maxShown} ítems más.</i>`);
  }

  return lines.join('\n');
}
