import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAccount,
  createCategory,
  createPlannedItem,
  createRecurringItem,
  createTransaction,
  getTransactionById,
  listAccountsWithBalances,
  listRecurringItems,
  listTags,
} from '../src/db';
import { CARD_DUE_ALERTS_SENT_KEY, runScheduledCardDueAlerts } from '../src/cardAlerts';
import { handleTelegramUpdate, type TelegramUpdate } from '../src/telegram';
import type { Env } from '../src/types';
import { addMonths, currentMonthInTimezone } from '../src/utils';
import { createTestD1 } from './helpers/d1Mock';

const { mockInteractionsCreate } = vi.hoisted(() => ({
  mockInteractionsCreate: vi.fn(),
}));

vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    interactions = {
      create: mockInteractionsCreate,
    };
  },
}));

const BOT_TOKEN = '123456:TEST_TELEGRAM_BOT_TOKEN';
const ALLOWED_USER_ID = '555111222';
const ALLOWED_USER_NUM = 555111222;
const TIMEZONE = 'America/Argentina/Buenos_Aires';

interface CapturedTgCall {
  method: string;
  body: Record<string, unknown> | undefined;
}

function makeEnv(db: D1Database, overrides: Partial<Env> = {}): Env {
  return {
    DB: db,
    ASSETS: { fetch: async () => new Response('Not Found', { status: 404 }) } as unknown as Fetcher,
    GEMINI_API_KEY: 'test-gemini-key',
    TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    TELEGRAM_WEBHOOK_SECRET: 'test-webhook-secret',
    ALLOWED_TELEGRAM_USER_ID: ALLOWED_USER_ID,
    DASHBOARD_TOKEN: 'test-dashboard-token',
    DASHBOARD_URL: 'https://wallet.example.test',
    APP_ENV: 'production',
    DEFAULT_CURRENCY: 'ARS',
    TIMEZONE,
    ...overrides,
  };
}

function stubTelegramFetch(options: { fileBytes?: Uint8Array; filePath?: string } = {}): {
  calls: CapturedTgCall[];
} {
  const calls: CapturedTgCall[] = [];
  const filePath = options.filePath ?? 'voice/audio_1.ogg';
  const fileBytes = options.fileBytes ?? new Uint8Array([1, 2, 3, 4]);

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url.startsWith(`https://api.telegram.org/file/bot${BOT_TOKEN}/`)) {
      return new Response(fileBytes, {
        status: 200,
        headers: { 'content-length': String(fileBytes.byteLength) },
      });
    }

    const prefix = `https://api.telegram.org/bot${BOT_TOKEN}/`;
    if (url.startsWith(prefix)) {
      const method = url.slice(prefix.length);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      calls.push({ method, body });

      if (method === 'getFile') {
        return new Response(
          JSON.stringify({
            ok: true,
            result: { file_path: filePath, file_size: fileBytes.byteLength },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(JSON.stringify({ ok: true, result: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    throw new Error(`Unexpected fetch URL in telegram test: ${url}`);
  });

  vi.stubGlobal('fetch', fetchMock);
  return { calls };
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

describe('Telegram webhook handler integration', () => {
  let db: D1Database;
  let closeDb: () => void;
  let env: Env;
  let tgCalls: CapturedTgCall[];

  beforeEach(() => {
    const testD1 = createTestD1();
    db = testD1.db;
    closeDb = testD1.close;
    env = makeEnv(db);
    tgCalls = stubTelegramFetch().calls;
    mockInteractionsCreate.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    closeDb();
  });

  describe('security & access control (fail-closed)', () => {
    it('denies all updates without calling Telegram API when ALLOWED_TELEGRAM_USER_ID is unset, empty, or non-numeric', async () => {
      const update: TelegramUpdate = {
        update_id: 1,
        message: {
          message_id: 10,
          from: { id: ALLOWED_USER_NUM, first_name: 'Owner' },
          chat: { id: ALLOWED_USER_NUM },
          text: '/saldos',
        },
      };

      for (const badAllowed of ['', '   ', 'not-a-number', '0', '-5']) {
        await handleTelegramUpdate(makeEnv(db, { ALLOWED_TELEGRAM_USER_ID: badAllowed }), update);
      }
      expect(tgCalls).toHaveLength(0);
    });

    it('rejects group chat messages and callbacks even when from.id matches ALLOWED_TELEGRAM_USER_ID', async () => {
      const groupMsgUpdate: TelegramUpdate = {
        update_id: 2,
        message: {
          message_id: 11,
          from: { id: ALLOWED_USER_NUM },
          chat: { id: -100999888 },
          text: '/saldos',
        },
      };
      const groupCbUpdate: TelegramUpdate = {
        update_id: 3,
        callback_query: {
          id: 'cb_group_1',
          from: { id: ALLOWED_USER_NUM },
          message: {
            message_id: 12,
            chat: { id: -100999888 },
          },
          data: 'ok:fake_id',
        },
      };

      await handleTelegramUpdate(env, groupMsgUpdate);
      await handleTelegramUpdate(env, groupCbUpdate);
      expect(tgCalls).toHaveLength(0);
    });
  });

  describe('slash commands & multi-currency output', () => {
    it('normalizes @botname suffix and formats ARS, USD, BRL across /saldos, /resumen, /futuro, /cuentas, and /ultimos', async () => {
      const arsWallet = await createAccount(db, {
        name: 'Billetera ARS',
        type: 'wallet',
        currency: 'ARS',
        initial_balance: 50000,
        is_default: 1,
      });
      await createAccount(db, {
        name: 'Reservas ARS',
        type: 'savings',
        currency: 'ARS',
        initial_balance: 120000,
      });
      const usdWallet = await createAccount(db, {
        name: 'Cuenta USD',
        type: 'wallet',
        currency: 'USD',
        initial_balance: 300,
      });
      const brlWallet = await createAccount(db, {
        name: 'Cuenta BRL',
        type: 'wallet',
        currency: 'BRL',
        initial_balance: 450,
      });

      const currentMonth = currentMonthInTimezone(TIMEZONE);
      const todayDate = `${currentMonth}-05`;

      await createTransaction(db, {
        type: 'expense',
        amount: 2500,
        account_id: arsWallet.id,
        category_id: 'supermercado',
        description: 'Compras ARS',
        occurred_at: todayDate,
        source: 'web',
      });
      await createTransaction(db, {
        type: 'expense',
        amount: 25,
        account_id: usdWallet.id,
        category_id: 'suscripciones',
        description: 'Cloud USD',
        occurred_at: todayDate,
        source: 'web',
      });
      await createTransaction(db, {
        type: 'expense',
        amount: 40,
        account_id: brlWallet.id,
        category_id: 'delivery',
        description: 'Almuerzo BRL',
        occurred_at: todayDate,
        source: 'web',
      });
      await createRecurringItem(db, {
        name: 'Internet',
        type: 'expense',
        amount: 15000,
        account_id: arsWallet.id,
        start_month: currentMonth,
      });
      await createRecurringItem(db, {
        name: 'Streaming USD',
        type: 'expense',
        amount: 12,
        account_id: usdWallet.id,
        start_month: currentMonth,
      });
      await createRecurringItem(db, {
        name: 'Plan BRL',
        type: 'expense',
        amount: 35,
        account_id: brlWallet.id,
        start_month: currentMonth,
      });

      const sendCmd = async (text: string, msgId: number) => {
        await handleTelegramUpdate(env, {
          update_id: msgId,
          message: {
            message_id: msgId,
            from: { id: ALLOWED_USER_NUM },
            chat: { id: ALLOWED_USER_NUM },
            text,
          },
        });
      };

      await sendCmd('/saldos@mi_bot', 101);
      const saldosMsg = tgCalls.find((c) => c.method === 'sendMessage')?.body?.text as string;
      expect(saldosMsg).toContain('Saldos actuales');
      expect(saldosMsg).toContain('$ 47.500');
      expect(saldosMsg).toContain('US$ 275');
      expect(saldosMsg).toContain('R$ 410');

      tgCalls.length = 0;
      await sendCmd('/resumen', 102);
      const resumenMsg = tgCalls.find((c) => c.method === 'sendMessage')?.body?.text as string;
      expect(resumenMsg).toContain(`Resumen ${currentMonth}`);
      expect(resumenMsg).toContain('Gastos consumo:');
      expect(resumenMsg).toContain('US$ 25');
      expect(resumenMsg).toContain('R$ 40');

      tgCalls.length = 0;
      await sendCmd('/futuro', 103);
      const futuroMsg = tgCalls.find((c) => c.method === 'sendMessage')?.body?.text as string;
      expect(futuroMsg).toContain('Proyección próximos 3 meses');
      expect(futuroMsg).toContain('US$ 12');
      expect(futuroMsg).toContain('R$ 35');

      tgCalls.length = 0;
      await sendCmd('/cuentas', 104);
      const cuentasMsg = tgCalls.find((c) => c.method === 'sendMessage')?.body?.text as string;
      expect(cuentasMsg).toContain('Billetera ARS');
      expect(cuentasMsg).toContain('Cuenta USD');
      expect(cuentasMsg).toContain('Cuenta BRL');

      tgCalls.length = 0;
      await sendCmd('/ultimos', 105);
      const ultimosMsg = tgCalls.find((c) => c.method === 'sendMessage')?.body?.text as string;
      expect(ultimosMsg).toContain('Últimos movimientos');
      expect(ultimosMsg).toContain('Almuerzo BRL');
      expect(ultimosMsg).toContain('Cloud USD');
      expect(ultimosMsg).toContain('Compras ARS');
    });
  });

  describe('inline callbacks', () => {
    it('handles ok and del callbacks', async () => {
      const acc = await createAccount(db, {
        name: 'Wallet',
        type: 'wallet',
        currency: 'ARS',
        is_default: 1,
      });
      const tx = await createTransaction(db, {
        type: 'expense',
        amount: 1500,
        account_id: acc.id,
        category_id: 'kiosco',
        description: 'Alfajor',
        occurred_at: '2026-11-10',
        source: 'telegram_text',
      });

      await handleTelegramUpdate(env, {
        update_id: 201,
        callback_query: {
          id: 'cb_ok',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 50, chat: { id: ALLOWED_USER_NUM } },
          data: `ok:${tx.id}`,
        },
      });
      const okEdit = tgCalls.find((c) => c.method === 'editMessageText')?.body;
      expect(String(okEdit?.text)).toContain('Confirmado');
      expect(tgCalls.some((c) => c.method === 'answerCallbackQuery')).toBe(true);

      tgCalls.length = 0;
      await handleTelegramUpdate(env, {
        update_id: 202,
        callback_query: {
          id: 'cb_del',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 50, chat: { id: ALLOWED_USER_NUM } },
          data: `del:${tx.id}`,
        },
      });
      const delEdit = tgCalls.find((c) => c.method === 'editMessageText')?.body;
      expect(String(delEdit?.text)).toContain('Movimiento eliminado');
      expect(await getTransactionById(db, tx.id)).toBeNull();
    });

    it('handles catm -> cat callback and updates category in D1', async () => {
      const acc = await createAccount(db, {
        name: 'Wallet',
        type: 'wallet',
        currency: 'ARS',
        is_default: 1,
      });
      const tx = await createTransaction(db, {
        type: 'expense',
        amount: 4200,
        account_id: acc.id,
        category_id: 'otros',
        description: 'Café',
        occurred_at: '2026-11-10',
        source: 'telegram_text',
      });

      await handleTelegramUpdate(env, {
        update_id: 210,
        callback_query: {
          id: 'cb_catm',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 51, chat: { id: ALLOWED_USER_NUM } },
          data: `catm:${tx.id}`,
        },
      });
      const catmEdit = tgCalls.find((c) => c.method === 'editMessageText')?.body;
      expect(String(catmEdit?.text)).toContain('Elegí la nueva categoría');

      tgCalls.length = 0;
      await handleTelegramUpdate(env, {
        update_id: 211,
        callback_query: {
          id: 'cb_cat',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 51, chat: { id: ALLOWED_USER_NUM } },
          data: `cat:${tx.id}:kiosco`,
        },
      });
      const updated = await getTransactionById(db, tx.id);
      expect(updated?.category_id).toBe('kiosco');
    });

    it('handles accm -> acc callback, syncs currency on account change, and rejects incompatible transfer accounts', async () => {
      const ars1 = await createAccount(db, {
        name: 'ARS 1',
        type: 'wallet',
        currency: 'ARS',
        is_default: 1,
      });
      const ars2 = await createAccount(db, {
        name: 'ARS 2',
        type: 'savings',
        currency: 'ARS',
      });
      const usdAcc = await createAccount(db, {
        name: 'USD Acc',
        type: 'wallet',
        currency: 'USD',
      });

      const expenseTx = await createTransaction(db, {
        type: 'expense',
        amount: 100,
        account_id: ars1.id,
        category_id: 'compras',
        description: 'App store',
        occurred_at: '2026-11-10',
        source: 'telegram_text',
      });

      await handleTelegramUpdate(env, {
        update_id: 220,
        callback_query: {
          id: 'cb_accm',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 52, chat: { id: ALLOWED_USER_NUM } },
          data: `accm:${expenseTx.id}`,
        },
      });
      expect(tgCalls.find((c) => c.method === 'editMessageText')?.body?.text).toContain('Elegí la cuenta');

      tgCalls.length = 0;
      await handleTelegramUpdate(env, {
        update_id: 221,
        callback_query: {
          id: 'cb_acc_usd',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 52, chat: { id: ALLOWED_USER_NUM } },
          data: `acc:${expenseTx.id}:${usdAcc.id}`,
        },
      });
      const movedExpense = await getTransactionById(db, expenseTx.id);
      expect(movedExpense?.account_id).toBe(usdAcc.id);
      expect(movedExpense?.currency).toBe('USD');

      // Transfer incompatibility check
      const transferTx = await createTransaction(db, {
        type: 'transfer',
        amount: 5000,
        account_id: ars1.id,
        to_account_id: ars2.id,
        description: 'Ahorro',
        occurred_at: '2026-11-11',
        source: 'telegram_text',
      });

      tgCalls.length = 0;
      await handleTelegramUpdate(env, {
        update_id: 222,
        callback_query: {
          id: 'cb_acc_incompat',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 53, chat: { id: ALLOWED_USER_NUM } },
          data: `acc:${transferTx.id}:${usdAcc.id}`,
        },
      });
      const answerCall = tgCalls.find((c) => c.method === 'answerCallbackQuery')?.body;
      expect(answerCall?.text).toBe('Cuenta incompatible para transferencia');
      const unchangedTransfer = await getTransactionById(db, transferTx.id);
      expect(unchangedTransfer?.account_id).toBe(ars1.id);
    });

    it('handles tagm -> tagt and legacy long-tag tagi (>40 chars) with all callback_data <= 64 UTF-8 bytes and no truncated duplicate tags', async () => {
      const acc = await createAccount(db, {
        name: 'Wallet',
        type: 'wallet',
        currency: 'ARS',
        is_default: 1,
      });
      const longTagId = 'legacy_etiqueta_historica_muy_larga_mas_de_cuarenta_chars';
      expect(longTagId.length).toBeGreaterThan(40);
      await db
        .prepare('INSERT INTO tags (id, name, color) VALUES (?, ?, ?)')
        .bind(longTagId, longTagId, '#71717a')
        .run();

      const tx = await createTransaction(db, {
        type: 'expense',
        amount: 3000,
        account_id: acc.id,
        category_id: 'compras',
        description: 'Item tag',
        occurred_at: '2026-11-12',
        source: 'telegram_text',
      });

      await handleTelegramUpdate(env, {
        update_id: 230,
        callback_query: {
          id: 'cb_tagm',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 54, chat: { id: ALLOWED_USER_NUM } },
          data: `tagm:${tx.id}`,
        },
      });

      const editCall = tgCalls.find((c) => c.method === 'editMessageText')?.body;
      const replyMarkup = editCall?.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; callback_data?: string }>>;
      };
      const allButtons = replyMarkup.inline_keyboard.flat();
      expect(allButtons.length).toBeGreaterThan(1);

      for (const btn of allButtons) {
        if (btn.callback_data) {
          expect(utf8ByteLength(btn.callback_data)).toBeLessThanOrEqual(64);
        }
      }

      const tagiButton = allButtons.find((b) => b.callback_data?.startsWith(`tagi:${tx.id}:`));
      const tagtCasaButton = allButtons.find((b) => b.callback_data === `tagt:${tx.id}:casa`);
      expect(tagiButton).toBeDefined();
      expect(tagtCasaButton).toBeDefined();

      // Toggle short tag via tagt
      tgCalls.length = 0;
      await handleTelegramUpdate(env, {
        update_id: 231,
        callback_query: {
          id: 'cb_tagt_casa',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 54, chat: { id: ALLOWED_USER_NUM } },
          data: tagtCasaButton!.callback_data,
        },
      });
      const afterShort = await getTransactionById(db, tx.id);
      expect(afterShort?.tags).toContain('casa');

      // Toggle legacy >40-char tag via tagi
      tgCalls.length = 0;
      await handleTelegramUpdate(env, {
        update_id: 232,
        callback_query: {
          id: 'cb_tagi_long',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 54, chat: { id: ALLOWED_USER_NUM } },
          data: tagiButton!.callback_data,
        },
      });

      const afterLong = await getTransactionById(db, tx.id);
      expect(afterLong?.tags).toContain(longTagId);

      const allTagsInDb = await listTags(db);
      const legacyRelated = allTagsInDb.filter((t) => t.id.startsWith('legacy_etiqueta'));
      expect(legacyRelated.map((t) => t.id)).toEqual([longTagId]);
    });

    it('links expenses to active planned items via Gemini auto-match and planm/plan inline callbacks', async () => {
      const acc = await createAccount(db, {
        name: 'Wallet',
        type: 'wallet',
        currency: 'ARS',
        is_default: 1,
      });
      const planTrip = await createPlannedItem(db, {
        name: 'Finde largo costa',
        type: 'expense',
        amount: 300000,
        currency: 'ARS',
        target_month: '2026-12',
      });
      const planOther = await createPlannedItem(db, {
        name: 'Regalos fin de año',
        type: 'expense',
        amount: 120000,
        currency: 'ARS',
        target_month: '2026-12',
      });

      // 1. Gemini parses text and links directly to planTrip
      mockInteractionsCreate.mockResolvedValueOnce({
        output_text: JSON.stringify({
          intent: 'record',
          transactions: [
            {
              type: 'expense',
              amount: 42000,
              currency: 'ARS',
              account_id: acc.id,
              category_id: 'viajes',
              description: 'Nafta ruta',
              occurred_at: '2026-12-06',
              planned_item_id: planTrip.id,
            },
          ],
          operations: [],
        }),
      });

      await handleTelegramUpdate(env, {
        update_id: 240,
        message: {
          message_id: 7001,
          from: { id: ALLOWED_USER_NUM },
          chat: { id: ALLOWED_USER_NUM },
          text: 'gaste 42k de nafta para el finde largo costa',
        },
      });

      // Verify prompt included active plans and response shows 📌 Plan + inline button
      const geminiPrompt = JSON.stringify(mockInteractionsCreate.mock.calls[0][0]);
      expect(geminiPrompt).toContain(planTrip.id);
      const sentBody = tgCalls.find((c) => c.method === 'sendMessage')?.body;
      expect(String(sentBody?.text ?? '')).toContain('Plan:</b> 📌 Finde largo costa');
      const sentMarkup = sentBody?.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; callback_data?: string }>>;
      };
      const planMenuBtn = sentMarkup.inline_keyboard
        .flat()
        .find((b) => b.callback_data?.startsWith('planm:'));
      expect(planMenuBtn).toBeDefined();
      const txId = planMenuBtn!.callback_data!.split(':')[1];
      expect((await getTransactionById(db, txId))?.planned_item_id).toBe(planTrip.id);

      // 2. Open plan menu (planm) and switch to planOther
      tgCalls.length = 0;
      await handleTelegramUpdate(env, {
        update_id: 241,
        callback_query: {
          id: 'cb_planm',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 7002, chat: { id: ALLOWED_USER_NUM } },
          data: `planm:${txId}`,
        },
      });
      const menuBody = tgCalls.find((c) => c.method === 'editMessageText')?.body;
      expect(String(menuBody?.text ?? '')).toContain('Asociar movimiento a un plan / presupuesto');

      tgCalls.length = 0;
      await handleTelegramUpdate(env, {
        update_id: 242,
        callback_query: {
          id: 'cb_plan_switch',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 7002, chat: { id: ALLOWED_USER_NUM } },
          data: `plan:${txId}:${planOther.id}`,
        },
      });
      expect((await getTransactionById(db, txId))?.planned_item_id).toBe(planOther.id);
      const switchedText = String(
        tgCalls.find((c) => c.method === 'editMessageText')?.body?.text ?? ''
      );
      expect(switchedText).toContain('Plan:</b> 📌 Regalos fin de año');

      // 3. Unlink via plan:<txId>:none
      tgCalls.length = 0;
      await handleTelegramUpdate(env, {
        update_id: 243,
        callback_query: {
          id: 'cb_plan_none',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 7002, chat: { id: ALLOWED_USER_NUM } },
          data: `plan:${txId}:none`,
        },
      });
      expect((await getTransactionById(db, txId))?.planned_item_id).toBeNull();
      const unlinkedText = String(
        tgCalls.find((c) => c.method === 'editMessageText')?.body?.text ?? ''
      );
      expect(unlinkedText).not.toContain('Plan:</b>');
    });
  });

  describe('deduplication, HTML escaping, and voice query flow', () => {
    it('deduplicates updates with an already-recorded telegram_message_id without calling Gemini', async () => {
      const acc = await createAccount(db, {
        name: 'Wallet',
        type: 'wallet',
        currency: 'ARS',
        is_default: 1,
      });
      await createTransaction(db, {
        type: 'expense',
        amount: 2000,
        account_id: acc.id,
        category_id: 'kiosco',
        description: 'Ya registrado',
        occurred_at: '2026-11-12',
        source: 'telegram_text',
        telegram_message_id: 888999,
      });

      await handleTelegramUpdate(env, {
        update_id: 301,
        message: {
          message_id: 888999,
          from: { id: ALLOWED_USER_NUM },
          chat: { id: ALLOWED_USER_NUM },
          text: 'Ya registrado 2000',
        },
      });

      expect(mockInteractionsCreate).not.toHaveBeenCalled();
      expect(tgCalls).toHaveLength(0);
    });

    it('escapes malicious HTML in category.icon when formatting transaction messages', async () => {
      const acc = await createAccount(db, {
        name: 'Wallet',
        type: 'wallet',
        currency: 'ARS',
        is_default: 1,
      });
      const xssCat = await createCategory(db, {
        name: 'XSS Cat',
        icon: '<script>alert(1)</script>',
        type: 'expense',
        color: '#ff0000',
      });
      const tx = await createTransaction(db, {
        type: 'expense',
        amount: 1000,
        account_id: acc.id,
        category_id: xssCat.id,
        description: 'Prueba XSS',
        occurred_at: '2026-11-12',
        source: 'telegram_text',
      });

      await handleTelegramUpdate(env, {
        update_id: 302,
        callback_query: {
          id: 'cb_xss_ok',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 60, chat: { id: ALLOWED_USER_NUM } },
          data: `ok:${tx.id}`,
        },
      });

      const editBody = tgCalls.find((c) => c.method === 'editMessageText')?.body;
      const html = String(editBody?.text ?? '');
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(html).not.toContain('<script>');
    });

    it('uses transcribed_query from voice message instead of fallback prompt in answerFinancialQuery', async () => {
      const acc = await createAccount(db, {
        name: 'Wallet',
        type: 'wallet',
        currency: 'ARS',
        is_default: 1,
      });
      const currentMonth = currentMonthInTimezone(TIMEZONE);
      await createTransaction(db, {
        type: 'expense',
        amount: 12000,
        account_id: acc.id,
        category_id: 'compras',
        description: 'Teclado',
        occurred_at: `${currentMonth}-08`,
        source: 'web',
      });

      mockInteractionsCreate
        .mockResolvedValueOnce({
          output_text: JSON.stringify({
            intent: 'query',
            transcribed_query: '¿Cuánto gasté en Compras?',
            transactions: [],
            operations: [],
          }),
        })
        .mockResolvedValueOnce({
          output_text: 'Gastaste $ 12.000 en Compras este mes.',
        });

      await handleTelegramUpdate(env, {
        update_id: 303,
        message: {
          message_id: 9001,
          from: { id: ALLOWED_USER_NUM },
          chat: { id: ALLOWED_USER_NUM },
          voice: {
            file_id: 'voice_file_1',
            mime_type: 'audio/ogg',
            file_size: 4,
          },
        },
      });

      expect(mockInteractionsCreate).toHaveBeenCalledTimes(2);
      const secondCallArgs = mockInteractionsCreate.mock.calls[1][0] as { input: string };
      expect(secondCallArgs.input).toContain('¿Cuánto gasté en Compras?');
      expect(secondCallArgs.input).not.toContain('Resumen del mes');

      const sentMsg = tgCalls.find((c) => c.method === 'sendMessage')?.body?.text;
      expect(sentMsg).toBe('Gastaste $ 12.000 en Compras este mes.');
    });
  });

  describe('level 1 capabilities: recurring, cross-currency, multi-month queries, closing_day, and unsupported guidance', () => {
    it('creates recurring item via manage intent, lists it via /fijos, and deletes it via delrec callback', async () => {
      const cardUsd = await createAccount(db, {
        name: 'Card USD',
        type: 'credit_card',
        currency: 'USD',
        closing_day: 27,
        due_day: 9,
      });

      mockInteractionsCreate.mockResolvedValueOnce({
        output_text: JSON.stringify({
          intent: 'manage',
          transactions: [],
          operations: [
            {
              action: 'create_recurring',
              name: 'Cloud AI Pro',
              recurring_type: 'expense',
              amount: 5,
              currency: 'USD',
              account_id: cardUsd.id,
              category_id: 'suscripciones',
              day_of_month: 15,
              start_month: '2026-12',
            },
          ],
        }),
      });

      await handleTelegramUpdate(env, {
        update_id: 401,
        message: {
          message_id: 9101,
          from: { id: ALLOWED_USER_NUM },
          chat: { id: ALLOWED_USER_NUM },
          text: 'Agregá gasto fijo en Card USD: Cloud AI Pro 5 USD, arranca en 2026-12 día 15',
        },
      });

      const recList = await listRecurringItems(db);
      expect(recList).toHaveLength(1);
      expect(recList[0]).toMatchObject({
        name: 'Cloud AI Pro',
        amount: 5,
        currency: 'USD',
        account_id: cardUsd.id,
        category_id: 'suscripciones',
        start_month: '2026-12',
        day_of_month: 15,
      });

      const createdMsg = tgCalls.find((c) => c.method === 'sendMessage')?.body;
      expect(String(createdMsg?.text ?? '')).toContain('Gasto fijo creado');
      expect(String(createdMsg?.text ?? '')).toContain('Cloud AI Pro');
      const markup = createdMsg?.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; callback_data?: string }>>;
      };
      const delCb = markup.inline_keyboard.flat()[0]?.callback_data ?? '';
      expect(delCb).toBe(`delrec:${recList[0].id}`);
      expect(utf8ByteLength(delCb)).toBeLessThanOrEqual(64);

      // /fijos lists active recurring item
      tgCalls.length = 0;
      await handleTelegramUpdate(env, {
        update_id: 402,
        message: {
          message_id: 9102,
          from: { id: ALLOWED_USER_NUM },
          chat: { id: ALLOWED_USER_NUM },
          text: '/fijos',
        },
      });
      const fijosText = String(tgCalls.find((c) => c.method === 'sendMessage')?.body?.text ?? '');
      expect(fijosText).toContain('Cloud AI Pro');
      expect(fijosText).toContain('US$ 5');
      expect(fijosText).toContain('desde 2026-12');

      // delrec callback removes it
      tgCalls.length = 0;
      await handleTelegramUpdate(env, {
        update_id: 403,
        callback_query: {
          id: 'cb_delrec',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 70, chat: { id: ALLOWED_USER_NUM } },
          data: delCb,
        },
      });
      expect(await listRecurringItems(db)).toEqual([]);
      expect(String(tgCalls.find((c) => c.method === 'editMessageText')?.body?.text ?? '')).toContain(
        'Gasto fijo eliminado'
      );
    });

    it('passes closing_day on create_account and supports cross-currency transfers with to_amount', async () => {
      const arsWallet = await createAccount(db, {
        name: 'Primary ARS',
        type: 'wallet',
        currency: 'ARS',
        initial_balance: 50000,
        is_default: 1,
      });

      mockInteractionsCreate.mockResolvedValueOnce({
        output_text: JSON.stringify({
          intent: 'manage',
          transactions: [],
          operations: [
            {
              action: 'create_account',
              name: 'Visa Closing',
              account_type: 'credit_card',
              currency: 'USD',
              initial_balance: 0,
              is_default: false,
              due_day: 9,
              closing_day: 27,
            },
          ],
        }),
      });

      await handleTelegramUpdate(env, {
        update_id: 404,
        message: {
          message_id: 9201,
          from: { id: ALLOWED_USER_NUM },
          chat: { id: ALLOWED_USER_NUM },
          text: 'Agregá tarjeta Visa Closing en USD, cierra el 27 y vence el 9',
        },
      });

      const accountsAfterCreate = await listAccountsWithBalances(db);
      const usdCard = accountsAfterCreate.find((a) => a.name === 'Visa Closing')!;
      expect(usdCard).toBeDefined();
      expect(usdCard.closing_day).toBe(27);
      expect(usdCard.due_day).toBe(9);
      const accMsgText = String(tgCalls.find((c) => c.method === 'sendMessage')?.body?.text ?? '');
      expect(accMsgText).toContain('Cierre:</b> día 27');

      tgCalls.length = 0;
      mockInteractionsCreate.mockResolvedValueOnce({
        output_text: JSON.stringify({
          intent: 'record',
          transactions: [
            {
              type: 'transfer',
              amount: 10350,
              to_amount: 6.69,
              currency: 'ARS',
              account_id: arsWallet.id,
              to_account_id: usdCard.id,
              description: 'Pago resumen Visa Closing',
              occurred_at: '2026-11-26',
              statement_month: '2026-12',
              tags: [],
            },
          ],
          operations: [],
        }),
      });

      await handleTelegramUpdate(env, {
        update_id: 405,
        message: {
          message_id: 9202,
          from: { id: ALLOWED_USER_NUM },
          chat: { id: ALLOWED_USER_NUM },
          text: 'Pagué 6,69 USD de Visa Closing con 10350 pesos desde Primary ARS',
        },
      });

      const txMsg = String(tgCalls.find((c) => c.method === 'sendMessage')?.body?.text ?? '');
      expect(txMsg).toContain('Transferencia registrada');
      expect(txMsg).toContain('$ 10.350');
      expect(txMsg).toContain('Acreditado:</b> US$ 6,69');

      const finalBalances = Object.fromEntries(
        (await listAccountsWithBalances(db)).map((a) => [a.id, a.balance])
      );
      expect(finalBalances[arsWallet.id]).toBe(39650);
      expect(finalBalances[usdCard.id]).toBe(6.69);
    });

    it('lists bot capabilities & limits in /ayuda and responds cleanly to unsupported intent', async () => {
      await handleTelegramUpdate(env, {
        update_id: 406,
        message: {
          message_id: 9301,
          from: { id: ALLOWED_USER_NUM },
          chat: { id: ALLOWED_USER_NUM },
          text: '/ayuda',
        },
      });
      const helpText = String(tgCalls.find((c) => c.method === 'sendMessage')?.body?.text ?? '');
      expect(helpText).toContain('/fijos');
      expect(helpText).toContain('Qué NO hace el bot');

      tgCalls.length = 0;
      await createAccount(db, {
        name: 'Wallet',
        type: 'wallet',
        currency: 'ARS',
        is_default: 1,
      });

      mockInteractionsCreate.mockResolvedValueOnce({
        output_text: JSON.stringify({
          intent: 'unsupported',
          reply_text: 'Para conciliar el saldo real usá el botón ⚖️ en Cuentas del Dashboard.',
          transactions: [],
          operations: [],
        }),
      });

      await handleTelegramUpdate(env, {
        update_id: 407,
        message: {
          message_id: 9302,
          from: { id: ALLOWED_USER_NUM },
          chat: { id: ALLOWED_USER_NUM },
          text: 'Conciliá mi saldo real en $ 50.000',
        },
      });

      const sent = tgCalls.find((c) => c.method === 'sendMessage')?.body;
      expect(String(sent?.text ?? '')).toContain('Acción no disponible por Telegram');
      expect(String(sent?.text ?? '')).toContain('Dashboard');
      const markup = sent?.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; web_app?: { url: string } }>>;
      };
      expect(markup.inline_keyboard[0][0].web_app?.url).toBe('https://wallet.example.test');
    });

    it('supports /resumen YYYY-MM, multi-month query_month, active recurring items in query context, and partial overdue remaining_due', async () => {
      const wallet = await createAccount(db, {
        name: 'Primary Wallet',
        type: 'wallet',
        currency: 'ARS',
        initial_balance: 100000,
        is_default: 1,
      });
      const card = await createAccount(db, {
        name: 'Main Card',
        type: 'credit_card',
        currency: 'ARS',
        due_day: 9,
      });

      const currentYm = currentMonthInTimezone(TIMEZONE);
      const prevYm = addMonths(currentYm, -1);
      const overdueYm = addMonths(currentYm, -2);

      await createTransaction(db, {
        type: 'expense',
        amount: 8500,
        account_id: wallet.id,
        category_id: 'supermercado',
        description: 'Super mes pasado',
        occurred_at: `${prevYm}-12`,
        source: 'web',
      });

      // Partial overdue statement (20000 due, 5000 paid -> 15000 remaining)
      await createTransaction(db, {
        type: 'expense',
        amount: 20000,
        account_id: card.id,
        category_id: 'compras',
        description: 'Compra vencida parcial',
        occurred_at: `${addMonths(overdueYm, -1)}-10`,
        statement_month: overdueYm,
        source: 'web',
      });
      await createTransaction(db, {
        type: 'transfer',
        amount: 5000,
        account_id: wallet.id,
        to_account_id: card.id,
        description: 'Adelanto resumen',
        occurred_at: `${overdueYm}-05`,
        statement_month: overdueYm,
        source: 'web',
      });

      await createRecurringItem(db, {
        name: 'Fibra Internet',
        type: 'expense',
        amount: 25000,
        account_id: wallet.id,
        category_id: 'servicios',
        start_month: prevYm,
      });

      await handleTelegramUpdate(env, {
        update_id: 408,
        message: {
          message_id: 9401,
          from: { id: ALLOWED_USER_NUM },
          chat: { id: ALLOWED_USER_NUM },
          text: `/resumen ${prevYm}`,
        },
      });
      const cmdSummary = String(tgCalls.find((c) => c.method === 'sendMessage')?.body?.text ?? '');
      expect(cmdSummary).toContain(`Resumen ${prevYm}`);
      expect(cmdSummary).toContain('$ 8.500');
      expect(cmdSummary).toContain('$ 15.000 (parcial, total $ 20.000)');

      tgCalls.length = 0;
      mockInteractionsCreate
        .mockResolvedValueOnce({
          output_text: JSON.stringify({
            intent: 'query',
            transcribed_query: '¿Cuánto gasté el mes pasado?',
            query_month: prevYm,
            transactions: [],
            operations: [],
          }),
        })
        .mockResolvedValueOnce({
          output_text: `En ${prevYm} gastaste $ 8.500.`,
        });

      await handleTelegramUpdate(env, {
        update_id: 409,
        message: {
          message_id: 9402,
          from: { id: ALLOWED_USER_NUM },
          chat: { id: ALLOWED_USER_NUM },
          text: '¿Cuánto gasté el mes pasado?',
        },
      });

      const queryCallInput = (mockInteractionsCreate.mock.calls[1][0] as { input: string }).input;
      expect(queryCallInput).toContain(`Datos reales del mes ${prevYm}:`);
      expect(queryCallInput).toContain('Fibra Internet');
      expect(queryCallInput).toContain('pendiente $ 15.000 (parcial de $ 20.000)');
    });

    it('processes multi-photo /lote batch workflow, toggles items, and saves one consolidated transaction', async () => {
      const wallet = await createAccount(db, {
        name: 'Billetera Principal',
        type: 'wallet',
        currency: 'ARS',
        initial_balance: 100000,
        is_default: 1,
      });

      // 1. User starts batch mode with hint
      await handleTelegramUpdate(env, {
        update_id: 501,
        message: {
          message_id: 9501,
          from: { id: ALLOWED_USER_NUM },
          chat: { id: ALLOWED_USER_NUM },
          text: '/lote transporte noviembre',
        },
      });
      expect(String(tgCalls.at(-1)?.body?.text ?? '')).toContain('Modo lote activo');

      // 2. User sends 2 screenshots (e.g. parallel album webhooks)
      await Promise.all([
        handleTelegramUpdate(env, {
          update_id: 502,
          message: {
            message_id: 9502,
            from: { id: ALLOWED_USER_NUM },
            chat: { id: ALLOWED_USER_NUM },
            photo: [{ file_id: 'photo_batch_1', file_size: 40000 }],
          },
        }),
        handleTelegramUpdate(env, {
          update_id: 503,
          message: {
            message_id: 9503,
            from: { id: ALLOWED_USER_NUM },
            chat: { id: ALLOWED_USER_NUM },
            photo: [{ file_id: 'photo_batch_2', file_size: 35000 }],
          },
        }),
      ]);

      // 3. User clicks "Analizar y sumar"
      tgCalls.length = 0;
      mockInteractionsCreate.mockResolvedValueOnce({
        output_text: JSON.stringify({
          suggested_type: 'expense',
          suggested_account_id: wallet.id,
          suggested_category_id: 'transporte',
          suggested_description: 'Transporte público',
          suggested_tags: [],
          items: [
            {
              image_index: 0,
              date: '2026-11-28',
              time: '08:40',
              merchant: 'Viaje Colectivo',
              amount: 861.66,
              currency: 'ARS',
              kind: 'expense',
              status: 'approved',
              suggested_include: true,
            },
            {
              image_index: 1,
              date: '2026-11-28',
              time: '08:40',
              merchant: 'Viaje Colectivo',
              amount: 861.66,
              currency: 'ARS',
              kind: 'expense',
              status: 'approved',
              suggested_include: true,
            },
            {
              image_index: 1,
              date: '2026-11-16',
              time: '15:33',
              merchant: 'Viaje Subte',
              amount: 1887,
              currency: 'ARS',
              kind: 'expense',
              status: 'approved',
              suggested_include: true,
            },
            {
              image_index: 1,
              date: '2026-11-27',
              time: '20:35',
              merchant: 'Contacto',
              amount: 4000,
              currency: 'ARS',
              kind: 'transfer',
              status: 'approved',
              suggested_include: false,
              exclude_reason: 'Transferencia a persona',
            },
          ],
        }),
      });

      await handleTelegramUpdate(env, {
        update_id: 504,
        callback_query: {
          id: 'cb_btan',
          from: { id: ALLOWED_USER_NUM },
          message: {
            message_id: 9510,
            chat: { id: ALLOWED_USER_NUM },
          },
          data: `btan:${ALLOWED_USER_NUM}`,
        },
      });

      const previewEdit = tgCalls
        .filter((c) => c.method === 'editMessageText')
        .at(-1)?.body;
      const previewText = String(previewEdit?.text ?? '');
      // 861.66 + 1887.00 = 2748.66 (duplicate & transfer excluded), date = last day of Nov (2026-11-30)
      expect(previewText).toContain('$ 2.748,66');
      expect(previewText).toContain('(2/4 ítems)');
      expect(previewText).toContain('2026-11-30');

      // Extract draftId from btok:<draftId> button
      const replyMarkup = previewEdit?.reply_markup as {
        inline_keyboard?: Array<Array<{ callback_data?: string }>>;
      };
      const saveCb = replyMarkup?.inline_keyboard
        ?.flat()
        .find((b) => b.callback_data?.startsWith('btok:'))?.callback_data;
      expect(saveCb).toBeTruthy();
      const draftId = saveCb!.split(':')[1];

      // 4. User toggles item index 2 (1887) off and back on, then saves
      await handleTelegramUpdate(env, {
        update_id: 505,
        callback_query: {
          id: 'cb_bttg_off',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 9510, chat: { id: ALLOWED_USER_NUM } },
          data: `bttg:${draftId}:2`,
        },
      });
      expect(
        String(tgCalls.filter((c) => c.method === 'editMessageText').at(-1)?.body?.text ?? '')
      ).toContain('$ 861,66');

      await handleTelegramUpdate(env, {
        update_id: 506,
        callback_query: {
          id: 'cb_bttg_on',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 9510, chat: { id: ALLOWED_USER_NUM } },
          data: `bttg:${draftId}:2`,
        },
      });

      await handleTelegramUpdate(env, {
        update_id: 507,
        callback_query: {
          id: 'cb_btok',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 9510, chat: { id: ALLOWED_USER_NUM } },
          data: `btok:${draftId}`,
        },
      });

      const savedEdit = String(
        tgCalls.filter((c) => c.method === 'editMessageText').at(-1)?.body?.text ?? ''
      );
      expect(savedEdit).toContain('Gasto registrado');
      expect(savedEdit).toContain('$ 2.748,66');

      const accountsAfter = await listAccountsWithBalances(db);
      expect(accountsAfter.find((a) => a.id === wallet.id)?.balance).toBe(97251.34);
    });

    it('accepts a photo directly with /sumar caption and cleans up cleanly on /cancelar', async () => {
      await handleTelegramUpdate(env, {
        update_id: 510,
        message: {
          message_id: 9520,
          from: { id: ALLOWED_USER_NUM },
          chat: { id: ALLOWED_USER_NUM },
          caption: '/sumar rendimientos',
          photo: [{ file_id: 'photo_direct_1', file_size: 20000 }],
        },
      });
      const ack = String(tgCalls.at(-1)?.body?.text ?? '');
      expect(ack).toContain('Captura 1/6 agregada al lote');

      await handleTelegramUpdate(env, {
        update_id: 511,
        message: {
          message_id: 9521,
          from: { id: ALLOWED_USER_NUM },
          chat: { id: ALLOWED_USER_NUM },
          text: '/cancelar',
        },
      });
      expect(String(tgCalls.at(-1)?.body?.text ?? '')).toContain('Lote cancelado');
    });
  });

  describe('hardening: plan visibility in /ultimos & queries and incompatible account callback guards', () => {
    it('shows linked plan badge in /ultimos, includes plans & real spend in Gemini query context, and blocks incompatible card moves in accm/acc', async () => {
      const wallet = await createAccount(db, {
        name: 'Billetera ARS',
        type: 'wallet',
        currency: 'ARS',
        initial_balance: 300000,
        is_default: 1,
      });
      const card = await createAccount(db, {
        name: 'Tarjeta Visa',
        type: 'credit_card',
        currency: 'ARS',
        due_day: 10,
      });
      const currentMonth = currentMonthInTimezone(TIMEZONE);
      const plan = await createPlannedItem(db, {
        name: 'Escapada costa',
        type: 'expense',
        amount: 250000,
        currency: 'ARS',
        target_month: currentMonth,
        category_id: 'viajes',
      });

      await createTransaction(db, {
        type: 'expense',
        amount: 95000,
        account_id: wallet.id,
        category_id: 'auto',
        description: 'Combustible ruta',
        occurred_at: `${currentMonth}-06`,
        source: 'telegram_text',
        planned_item_id: plan.id,
      });

      const incomeTx = await createTransaction(db, {
        type: 'income',
        amount: 500000,
        account_id: wallet.id,
        category_id: 'sueldo',
        description: 'Sueldo mensual',
        occurred_at: `${currentMonth}-02`,
        source: 'telegram_text',
      });

      // 1. /ultimos displays 📌 plan name
      await handleTelegramUpdate(env, {
        update_id: 601,
        message: {
          message_id: 9601,
          from: { id: ALLOWED_USER_NUM },
          chat: { id: ALLOWED_USER_NUM },
          text: '/ultimos',
        },
      });
      const ultimosText = String(tgCalls.find((c) => c.method === 'sendMessage')?.body?.text ?? '');
      expect(ultimosText).toContain('Combustible ruta');
      expect(ultimosText).toContain('📌 Escapada costa');

      // 2. query intent forwards active plans + linked totals into answerFinancialQuery prompt
      tgCalls.length = 0;
      mockInteractionsCreate
        .mockResolvedValueOnce({
          output_text: JSON.stringify({
            intent: 'query',
            transcribed_query: '¿Cuánto gasté en la escapada costa?',
            query_month: currentMonth,
            transactions: [],
          }),
        })
        .mockResolvedValueOnce({
          output_text: 'Llevás gastados $ 95.000 de $ 250.000 en Escapada costa.',
        });

      await handleTelegramUpdate(env, {
        update_id: 602,
        message: {
          message_id: 9602,
          from: { id: ALLOWED_USER_NUM },
          chat: { id: ALLOWED_USER_NUM },
          text: '¿Cuánto gasté en la escapada costa?',
        },
      });
      expect(mockInteractionsCreate).toHaveBeenCalledTimes(2);
      const queryPrompt = JSON.stringify(mockInteractionsCreate.mock.calls[1][0]);
      expect(queryPrompt).toContain('Planes y presupuestos:');
      expect(queryPrompt).toContain('Escapada costa');
      expect(queryPrompt).toContain('$ 95.000');
      expect(queryPrompt).toContain('plan:Escapada costa');

      // 3. accm: omits credit_card for income tx, and direct acc: rejects assigning card to income tx
      tgCalls.length = 0;
      await handleTelegramUpdate(env, {
        update_id: 603,
        callback_query: {
          id: 'cb_accm_inc',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 9610, chat: { id: ALLOWED_USER_NUM } },
          data: `accm:${incomeTx.id}`,
        },
      });
      const accMenuMarkup = JSON.stringify(
        tgCalls.find((c) => c.method === 'editMessageText')?.body?.reply_markup ?? {}
      );
      expect(accMenuMarkup).toContain('Billetera ARS');
      expect(accMenuMarkup).not.toContain('Tarjeta Visa');

      tgCalls.length = 0;
      await handleTelegramUpdate(env, {
        update_id: 604,
        callback_query: {
          id: 'cb_acc_bad',
          from: { id: ALLOWED_USER_NUM },
          message: { message_id: 9610, chat: { id: ALLOWED_USER_NUM } },
          data: `acc:${incomeTx.id}:${card.id}`,
        },
      });
      const cbAlert = String(
        tgCalls.find((c) => c.method === 'answerCallbackQuery')?.body?.text ?? ''
      );
      expect(cbAlert).toContain('tarjeta');
      expect((await getTransactionById(db, incomeTx.id))?.account_id).toBe(wallet.id);
    });
  });

  describe('proactive credit card due alerts & /vencimientos command', () => {
    it('runs /vencimientos command and sends deduplicated proactive Telegram alerts across upcoming -> due_today -> paid lifecycle', async () => {
      const wallet = await createAccount(db, {
        name: 'Billetera ARS',
        type: 'wallet',
        currency: 'ARS',
        initial_balance: 400000,
        is_default: 1,
      });
      const card = await createAccount(db, {
        name: 'Visa ARS',
        type: 'credit_card',
        currency: 'ARS',
        closing_day: 25,
        due_day: 10,
      });
      await createAccount(db, {
        name: 'Card Sin Vencimiento',
        type: 'credit_card',
        currency: 'USD',
      });

      await createTransaction(db, {
        type: 'expense',
        amount: 125000,
        account_id: card.id,
        category_id: 'compras',
        description: 'Monitor',
        occurred_at: '2026-11-20',
        statement_month: '2026-12',
        source: 'web',
      });

      // 1. /vencimientos responds with overview + card missing due_day hint
      await handleTelegramUpdate(env, {
        update_id: 701,
        message: {
          message_id: 9701,
          from: { id: ALLOWED_USER_NUM },
          chat: { id: ALLOWED_USER_NUM },
          text: '/vencimientos',
        },
      });
      const overviewMsg = String(tgCalls.find((c) => c.method === 'sendMessage')?.body?.text ?? '');
      expect(overviewMsg).toContain('Vencimientos de tarjetas');
      expect(overviewMsg).toContain('Card Sin Vencimiento');

      // 2. Proactive run 3 days before due date (2026-12-07 -> due 2026-12-10) sends 1 alert
      tgCalls.length = 0;
      const run1 = await runScheduledCardDueAlerts(env, { today: '2026-12-07' });
      expect(run1.sentCount).toBe(1);
      expect(run1.alerts[0].level).toBe('upcoming');
      expect(tgCalls.filter((c) => c.method === 'sendMessage')).toHaveLength(1);
      const alertText1 = String(tgCalls[0].body?.text ?? '');
      expect(alertText1).toContain('Visa ARS');
      expect(alertText1).toContain('$ 125.000');
      expect(alertText1).toContain('vence en 3 días');

      // 3. Running again on 2026-12-08 (still upcoming) is idempotent -> 0 messages sent
      tgCalls.length = 0;
      const run2 = await runScheduledCardDueAlerts(env, { today: '2026-12-08' });
      expect(run2.sentCount).toBe(0);
      expect(run2.skipped).toBe('no_pending_alerts');
      expect(tgCalls).toHaveLength(0);

      // 4. On due day (2026-12-10), sends due_today alert
      const run3 = await runScheduledCardDueAlerts(env, { today: '2026-12-10' });
      expect(run3.sentCount).toBe(1);
      expect(run3.alerts[0].level).toBe('due_today');
      expect(String(tgCalls[0].body?.text ?? '')).toContain('Vencen hoy');

      // 5. After paying the statement, running on 2026-12-11 (past due) sends NOTHING
      await createTransaction(db, {
        type: 'transfer',
        amount: 125000,
        account_id: wallet.id,
        to_account_id: card.id,
        description: 'Pago resumen Dic',
        occurred_at: '2026-12-10',
        statement_month: '2026-12',
        source: 'web',
      });
      tgCalls.length = 0;
      const run4 = await runScheduledCardDueAlerts(env, { today: '2026-12-11' });
      expect(run4.sentCount).toBe(0);
      expect(run4.skipped).toBe('no_pending_alerts');
      expect(tgCalls).toHaveLength(0);
    });

    it('fails closed when Telegram config is missing and does not persist sent log when Telegram API fails', async () => {
      const card = await createAccount(db, {
        name: 'Visa ARS',
        type: 'credit_card',
        currency: 'ARS',
        due_day: 10,
      });
      await createTransaction(db, {
        type: 'expense',
        amount: 50000,
        account_id: card.id,
        category_id: 'compras',
        description: 'Compra',
        occurred_at: '2026-11-18',
        statement_month: '2026-12',
        source: 'web',
      });

      const missingCfg = await runScheduledCardDueAlerts(
        makeEnv(db, { ALLOWED_TELEGRAM_USER_ID: '' }),
        { today: '2026-12-10' }
      );
      expect(missingCfg.skipped).toBe('missing_telegram_config');
      expect(missingCfg.sentCount).toBe(0);

      // Simulate Telegram failure -> rejects and leaves app_settings empty for retry
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(JSON.stringify({ ok: false, description: 'Bad Gateway' }), { status: 502 }))
      );
      await expect(runScheduledCardDueAlerts(env, { today: '2026-12-10' })).rejects.toThrow(
        /Telegram sendMessage failed/
      );
      const savedRow = await db
        .prepare('SELECT value FROM app_settings WHERE key = ?')
        .bind(CARD_DUE_ALERTS_SENT_KEY)
        .first<{ value: string }>();
      expect(savedRow).toBeNull();
    });
  });
});
