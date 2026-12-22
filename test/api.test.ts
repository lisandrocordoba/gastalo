import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  computeAccountBalances,
  computeFutureProjection,
  computeMonthlyHistory,
  computePeriodMetrics,
  computeSavingsBalance,
  effectiveTransactionDate,
  listAccountsWithBalances,
  loadAllDataSnapshot,
} from '../src/db';
import worker, { app } from '../src/index';
import { fxSnapshotToRates, resolveFxSnapshot } from '../src/fx';
import type {
  AccountWithBalance,
  CardStatement,
  Env,
  FutureProjection,
  FxSnapshot,
  MonthSummary,
  MonthlyHistoryPoint,
  OverdueCardAlert,
  PlannedItem,
  PlannerContext,
  RecurringItem,
  Transaction,
} from '../src/types';
import { addMonths } from '../src/utils';
import { createTestD1 } from './helpers/d1Mock';

const DASHBOARD_TOKEN = 'test-dashboard-token-secret';
const BOT_TOKEN = '123456:TEST_TELEGRAM_BOT_TOKEN';
const WEBHOOK_SECRET = 'test-webhook-secret-token';
const ALLOWED_USER_ID = '987654321';

function makeEnv(db: D1Database, overrides: Partial<Env> = {}): Env {
  return {
    DB: db,
    ASSETS: {
      fetch: async () => new Response('Not Found', { status: 404 }),
    } as unknown as Fetcher,
    GEMINI_API_KEY: 'test-gemini-key',
    TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    ALLOWED_TELEGRAM_USER_ID: ALLOWED_USER_ID,
    DASHBOARD_TOKEN,
    DASHBOARD_URL: 'https://wallet.example.test',
    APP_ENV: 'production',
    DEFAULT_CURRENCY: 'ARS',
    TIMEZONE: 'America/Argentina/Buenos_Aires',
    ...overrides,
  };
}

function makeExecutionCtx(): {
  ctx: ExecutionContext;
  waitAll: () => Promise<unknown[]>;
} {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(promise: Promise<unknown>) {
      pending.push(promise);
    },
    passThroughOnException() {},
    exports: {} as Cloudflare.Exports,
    props: {},
  } as unknown as ExecutionContext;
  return {
    ctx,
    waitAll: () => Promise.all(pending),
  };
}

async function buildSignedInitData(
  botToken: string,
  userId: string | number,
  options: { authDate?: number; includeAuthDate?: boolean } = {}
): Promise<string> {
  const params = new URLSearchParams();
  params.set('user', JSON.stringify({ id: Number(userId), first_name: 'Tester' }));
  if (options.includeAuthDate !== false) {
    const authDate = options.authDate ?? Math.floor(Date.now() / 1000);
    params.set('auth_date', String(authDate));
  }

  const pairs: string[] = [];
  params.forEach((value, key) => {
    pairs.push(`${key}=${value}`);
  });
  pairs.sort();
  const dataCheckString = pairs.join('\n');

  const encoder = new TextEncoder();
  const webAppKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode('WebAppData'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const secretKeyBytes = await crypto.subtle.sign('HMAC', webAppKey, encoder.encode(botToken));
  const secretKey = await crypto.subtle.importKey(
    'raw',
    secretKeyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', secretKey, encoder.encode(dataCheckString));
  const hash = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  params.set('hash', hash);
  return params.toString();
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${DASHBOARD_TOKEN}`,
    ...extra,
  };
}

async function apiJson<T = Record<string, unknown>>(
  env: Env,
  path: string,
  init: RequestInit = {}
): Promise<{ status: number; data: T }> {
  const headers = new Headers(init.headers);
  if (!headers.has('Authorization') && !headers.has('X-Telegram-Init-Data')) {
    headers.set('Authorization', `Bearer ${DASHBOARD_TOKEN}`);
  }
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await app.request(path, { ...init, headers }, env);
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

describe('Backend HTTP/D1 API integration', () => {
  let db: D1Database;
  let closeDb: () => void;
  let env: Env;

  beforeEach(() => {
    const testD1 = createTestD1();
    db = testD1.db;
    closeDb = testD1.close;
    env = makeEnv(db);
  });

  afterEach(() => {
    closeDb();
  });

  describe('D1 test mock integrity', () => {
    it('rolls back entire batch atomically when a later statement fails', async () => {
      const accountStmt = db
        .prepare(
          `INSERT INTO accounts (id, name, type, currency, initial_balance, color, is_default, due_day, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind('acc_rollback_ok', 'Rollback Test', 'wallet', 'ARS', 0, '#009EE3', 1, null, '2026-11-01T00:00:00.000Z');
      const invalidFkTxStmt = db
        .prepare(
          `INSERT INTO transactions (id, type, amount, currency, account_id, description, occurred_at, source, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind('tx_bad_fk', 'expense', 100, 'ARS', 'nonexistent_account', 'Should fail FK', '2026-11-01', 'web', '2026-11-01T00:00:00.000Z');

      await expect(db.batch([accountStmt, invalidFkTxStmt])).rejects.toThrow();

      const accAfter = await db
        .prepare('SELECT id FROM accounts WHERE id = ?')
        .bind('acc_rollback_ok')
        .first();
      expect(accAfter).toBeNull();
    });
  });

  describe('health, auth middleware, and telegram webhook secret', () => {
    it('allows GET /api/health without authentication', async () => {
      const res = await app.request('/api/health', {}, env);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, env: 'production' });
    });

    it('enforces Bearer token and signed Telegram initData fail-closed rules', async () => {
      const noAuth = await app.request('/api/accounts', {}, env);
      expect(noAuth.status).toBe(401);

      const wrongBearer = await app.request(
        '/api/accounts',
        { headers: { Authorization: 'Bearer invalid-token' } },
        env
      );
      expect(wrongBearer.status).toBe(401);

      const validBearer = await app.request(
        '/api/accounts',
        { headers: authHeaders() },
        env
      );
      expect(validBearer.status).toBe(200);

      const validInitData = await buildSignedInitData(BOT_TOKEN, ALLOWED_USER_ID);
      const validTg = await app.request(
        '/api/accounts',
        { headers: { 'X-Telegram-Init-Data': validInitData } },
        env
      );
      expect(validTg.status).toBe(200);

      const missingAuthDate = await buildSignedInitData(BOT_TOKEN, ALLOWED_USER_ID, {
        includeAuthDate: false,
      });
      const resMissingDate = await app.request(
        '/api/accounts',
        { headers: { 'X-Telegram-Init-Data': missingAuthDate } },
        env
      );
      expect(resMissingDate.status).toBe(401);

      const nowSec = Math.floor(Date.now() / 1000);
      const expiredInitData = await buildSignedInitData(BOT_TOKEN, ALLOWED_USER_ID, {
        authDate: nowSec - 90000,
      });
      const resExpired = await app.request(
        '/api/accounts',
        { headers: { 'X-Telegram-Init-Data': expiredInitData } },
        env
      );
      expect(resExpired.status).toBe(401);

      const futureInitData = await buildSignedInitData(BOT_TOKEN, ALLOWED_USER_ID, {
        authDate: nowSec + 600,
      });
      const resFuture = await app.request(
        '/api/accounts',
        { headers: { 'X-Telegram-Init-Data': futureInitData } },
        env
      );
      expect(resFuture.status).toBe(401);

      const emptyAllowedEnv = makeEnv(db, { ALLOWED_TELEGRAM_USER_ID: '' });
      const resEmptyAllowed = await app.request(
        '/api/accounts',
        { headers: { 'X-Telegram-Init-Data': validInitData } },
        emptyAllowedEnv
      );
      expect(resEmptyAllowed.status).toBe(401);
    });

    it('enforces TELEGRAM_WEBHOOK_SECRET fail-closed on POST /webhook/telegram', async () => {
      const noSecretEnv = makeEnv(db, { TELEGRAM_WEBHOOK_SECRET: '' });
      const { ctx: ctx1 } = makeExecutionCtx();
      const resUnset = await app.request(
        '/webhook/telegram',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Telegram-Bot-Api-Secret-Token': WEBHOOK_SECRET,
          },
          body: JSON.stringify({ update_id: 1 }),
        },
        noSecretEnv,
        ctx1
      );
      expect(resUnset.status).toBe(403);

      const { ctx: ctx2 } = makeExecutionCtx();
      const resWrong = await app.request(
        '/webhook/telegram',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Telegram-Bot-Api-Secret-Token': 'wrong-secret',
          },
          body: JSON.stringify({ update_id: 2 }),
        },
        env,
        ctx2
      );
      expect(resWrong.status).toBe(403);

      const { ctx: ctx3, waitAll } = makeExecutionCtx();
      const resOk = await app.request(
        '/webhook/telegram',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Telegram-Bot-Api-Secret-Token': WEBHOOK_SECRET,
          },
          body: JSON.stringify({ update_id: 3 }),
        },
        env,
        ctx3
      );
      expect(resOk.status).toBe(200);
      expect(await resOk.json()).toEqual({ ok: true });
      await waitAll();
    });
  });

  describe('full accounting & production-bug lifecycle', () => {
    it('supports ARS/USD/BRL accounts, rejects EUR, handles partial/full card statement payments without double-subtracting third_party_total, and reconciles bootstrap paid_statement_items', async () => {
      // 1. Create ARS, USD, BRL accounts and reject EUR
      const eurRes = await apiJson(env, '/api/accounts', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Euro Wallet',
          type: 'wallet',
          currency: 'EUR',
          initial_balance: 100,
        }),
      });
      expect(eurRes.status).toBe(400);

      const arsWalletRes = await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Cuenta Principal ARS',
          type: 'wallet',
          currency: 'ARS',
          initial_balance: 100000,
          is_default: 1,
        }),
      });
      expect(arsWalletRes.status).toBe(201);
      const arsWallet = arsWalletRes.data.account;

      const cardArsRes = await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Tarjeta Crédito ARS',
          type: 'credit_card',
          currency: 'ARS',
          due_day: 10,
        }),
      });
      expect(cardArsRes.status).toBe(201);
      const cardArs = cardArsRes.data.account;

      const usdRes = await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Caja USD',
          type: 'savings',
          currency: 'USD',
          initial_balance: 500,
        }),
      });
      expect(usdRes.status).toBe(201);
      expect(usdRes.data.account.currency).toBe('USD');

      const brlRes = await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Cuenta Brasil BRL',
          type: 'wallet',
          currency: 'BRL',
          initial_balance: 800,
        }),
      });
      expect(brlRes.status).toBe(201);
      expect(brlRes.data.account.currency).toBe('BRL');

      // 2. Create October card expenses (single-payment + multi-installment in Compras with #hw) + third_party
      const onePayRes = await apiJson<{ transaction: Transaction }>(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'expense',
          amount: 10000,
          account_id: cardArs.id,
          category_id: 'compras',
          description: 'Mouse inalámbrico',
          occurred_at: '2026-10-10',
          tags: ['hw'],
        }),
      });
      expect(onePayRes.status).toBe(201);
      const onePayTx = onePayRes.data.transaction;

      const instRes = await apiJson<{ transaction: Transaction }>(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'expense',
          amount: 30000,
          account_id: cardArs.id,
          category_id: 'compras',
          description: 'Monitor 27 pulgadas',
          occurred_at: '2026-10-15',
          installments_total: 3,
          first_installment_month: '2026-11',
          tags: ['hw'],
        }),
      });
      expect(instRes.status).toBe(201);
      const instTx = instRes.data.transaction;

      const thirdPartyRes = await apiJson<{ transaction: Transaction }>(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'third_party',
          amount: 5000,
          account_id: cardArs.id,
          description: 'Compra para amigo',
          occurred_at: '2026-10-20',
          third_party_name: 'Amigo',
        }),
      });
      expect(thirdPartyRes.status).toBe(201);

      // Total due on November 2026 statement: 10000 (1-pay) + 10000 (1/3) + 5000 (third_party) = 25000
      // 3. Partial payment #1: 15000 -> status 'partial', remaining_due = 10000
      const pay1Res = await apiJson<{
        transfer: Transaction;
        cardStatements: CardStatement[];
      }>(env, `/api/cards/${cardArs.id}/pay-statement`, {
        method: 'POST',
        body: JSON.stringify({
          statement_month: '2026-11',
          from_account_id: arsWallet.id,
          amount: 15000,
          occurred_at: '2026-11-10',
        }),
      });
      expect(pay1Res.status).toBe(201);
      const stmtAfterPay1 = pay1Res.data.cardStatements.find((s) => s.account_id === cardArs.id)!;
      expect(stmtAfterPay1.total_due).toBe(25000);
      expect(stmtAfterPay1.own_total).toBe(20000);
      expect(stmtAfterPay1.third_party_total).toBe(5000);
      expect(stmtAfterPay1.status).toBe('partial');
      expect(stmtAfterPay1.paid_amount).toBe(15000);
      expect(stmtAfterPay1.remaining_due).toBe(10000);

      // 4. Second payment for remaining 10000 -> status 'paid', remaining_due = 0
      const pay2Res = await apiJson<{
        transfer: Transaction;
        cardStatements: CardStatement[];
      }>(env, `/api/cards/${cardArs.id}/pay-statement`, {
        method: 'POST',
        body: JSON.stringify({
          statement_month: '2026-11',
          from_account_id: arsWallet.id,
          amount: 10000,
          occurred_at: '2026-11-20',
        }),
      });
      expect(pay2Res.status).toBe(201);
      const stmtAfterPay2 = pay2Res.data.cardStatements.find((s) => s.account_id === cardArs.id)!;
      expect(stmtAfterPay2.status).toBe('paid');
      expect(stmtAfterPay2.paid_amount).toBe(25000);
      expect(stmtAfterPay2.remaining_due).toBe(0);
      expect(stmtAfterPay2.paid_transaction_ids).toHaveLength(2);

      // 5. Bootstrap for November 2026 in cash mode
      const bootRes = await apiJson<{
        today: string;
        timezone: string;
        summary: MonthSummary;
        transactions: Transaction[];
        referencedTransactions: Transaction[];
      }>(env, '/api/bootstrap?from=2026-11-01&to=2026-11-30&basis=cash&statementMonth=2026-11');
      expect(bootRes.status).toBe(200);

      const { today, timezone, summary, transactions, referencedTransactions } = bootRes.data;
      expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(timezone).toBe('America/Argentina/Buenos_Aires');

      // third_party_total (5000) was absorbed once on pay1, so own counted across pay1 (10000) + pay2 (10000) = 20000
      expect(summary.expense).toBe(20000);

      const paidItemsSum = summary.paid_statement_items.reduce((s, i) => s + i.prorated_amount, 0);
      expect(paidItemsSum).toBe(20000);
      expect(summary.paid_statement_items.every((i) => i.category_id === 'compras')).toBe(true);
      expect(summary.paid_statement_items.every((i) => i.tags.includes('hw'))).toBe(true);

      const comprasTotal = summary.by_category.find((c) => c.category_id === 'compras')?.total;
      const hwTotal = summary.by_tag.find((t) => t.tag_id === 'hw')?.total;
      expect(comprasTotal).toBe(20000);
      expect(hwTotal).toBe(20000);

      // Source October card transactions are outside Nov 1..30 so they appear in referencedTransactions
      expect(transactions.some((t) => t.id === onePayTx.id)).toBe(false);
      expect(transactions.some((t) => t.id === instTx.id)).toBe(false);
      const refIds = new Set(referencedTransactions.map((t) => t.id));
      expect(refIds.has(onePayTx.id)).toBe(true);
      expect(refIds.has(instTx.id)).toBe(true);
    });
  });

  describe('hardening and error paths (400 / 404 / 409)', () => {
    it('rejects mismatched currency, cross-currency transfer, invalid calendar date, and malformed JSON on POST /api/transactions', async () => {
      const arsAcc = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ name: 'ARS Wallet', type: 'wallet', currency: 'ARS' }),
        })
      ).data.account;
      const usdAcc = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ name: 'USD Wallet', type: 'wallet', currency: 'USD' }),
        })
      ).data.account;

      const mismatchRes = await apiJson(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'expense',
          amount: 100,
          currency: 'USD',
          account_id: arsAcc.id,
          description: 'Mismatched currency',
          occurred_at: '2026-11-05',
        }),
      });
      expect(mismatchRes.status).toBe(400);

      const crossTransferRes = await apiJson(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'transfer',
          amount: 100,
          account_id: arsAcc.id,
          to_account_id: usdAcc.id,
          description: 'Cross currency transfer',
          occurred_at: '2026-11-05',
        }),
      });
      expect(crossTransferRes.status).toBe(400);

      const badDateRes = await apiJson(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'expense',
          amount: 100,
          account_id: arsAcc.id,
          description: 'Impossible Feb date',
          occurred_at: '2026-02-31',
        }),
      });
      expect(badDateRes.status).toBe(400);

      const malformedRes = await app.request(
        '/api/transactions',
        {
          method: 'POST',
          headers: authHeaders({ 'Content-Type': 'application/json' }),
          body: '{invalid-json',
        },
        env
      );
      expect(malformedRes.status).toBe(400);
    });

    it('auto-syncs currency, cleans stale type fields, and validates fields on PATCH /api/transactions/:id', async () => {
      const cardArs = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ name: 'Card ARS', type: 'credit_card', currency: 'ARS' }),
        })
      ).data.account;
      const usdWallet = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ name: 'Wallet USD', type: 'wallet', currency: 'USD' }),
        })
      ).data.account;

      const createdRes = await apiJson<{ transaction: Transaction }>(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'third_party',
          amount: 12000,
          account_id: cardArs.id,
          description: 'Compra cuotas tercero',
          occurred_at: '2026-11-05',
          third_party_name: 'Carlos',
          installments_total: 3,
          first_installment_month: '2026-12',
        }),
      });
      expect(createdRes.status).toBe(201);
      const tx = createdRes.data.transaction;
      expect(tx.currency).toBe('ARS');
      expect(tx.third_party_name).toBe('Carlos');
      expect(tx.installments_total).toBe(3);

      // Change account_id to USD wallet AND type to investment -> currency becomes USD and stale fields clear
      const patchRes = await apiJson<{ transaction: Transaction }>(env, `/api/transactions/${tx.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          account_id: usdWallet.id,
          type: 'investment',
        }),
      });
      expect(patchRes.status).toBe(200);
      expect(patchRes.data.transaction.currency).toBe('USD');
      expect(patchRes.data.transaction.type).toBe('investment');
      expect(patchRes.data.transaction.third_party_name).toBeNull();
      expect(patchRes.data.transaction.installments_total).toBeNull();
      expect(patchRes.data.transaction.first_installment_month).toBeNull();

      // Reject invalid values
      const badAmount = await apiJson(env, `/api/transactions/${tx.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ amount: -50 }),
      });
      expect(badAmount.status).toBe(400);

      const badDate = await apiJson(env, `/api/transactions/${tx.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ occurred_at: '2026-02-30' }),
      });
      expect(badDate.status).toBe(400);
    });

    it('rejects cross-currency statement payment and succeeds with fees_amount > 0 even after deleting category otros', async () => {
      const arsWallet = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ name: 'ARS Wallet', type: 'wallet', currency: 'ARS', initial_balance: 50000 }),
        })
      ).data.account;
      const usdWallet = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ name: 'USD Wallet', type: 'wallet', currency: 'USD', initial_balance: 500 }),
        })
      ).data.account;
      const cardArs = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ name: 'Visa ARS', type: 'credit_card', currency: 'ARS' }),
        })
      ).data.account;

      const crossPay = await apiJson(env, `/api/cards/${cardArs.id}/pay-statement`, {
        method: 'POST',
        body: JSON.stringify({
          statement_month: '2026-11',
          from_account_id: usdWallet.id,
          amount: 10000,
          occurred_at: '2026-11-10',
        }),
      });
      expect(crossPay.status).toBe(400);

      const delOtros = await apiJson(env, '/api/categories/otros', { method: 'DELETE' });
      expect(delOtros.status).toBe(200);

      const payWithFees = await apiJson<{ transfer: Transaction; feesTx: Transaction | null }>(
        env,
        `/api/cards/${cardArs.id}/pay-statement`,
        {
          method: 'POST',
          body: JSON.stringify({
            statement_month: '2026-11',
            from_account_id: arsWallet.id,
            amount: 10000,
            fees_amount: 850,
            occurred_at: '2026-11-10',
          }),
        }
      );
      expect(payWithFees.status).toBe(201);
      expect(payWithFees.data.feesTx).not.toBeNull();
      expect(payWithFees.data.feesTx?.amount).toBe(850);
      expect(payWithFees.data.feesTx?.category_id).toBeNull();
      expect(payWithFees.data.transfer.amount).toBe(10850);
    });

    it('returns 409 on DELETE /api/accounts/:id when referenced by transactions', async () => {
      const acc = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ name: 'Referenced Wallet', type: 'wallet', currency: 'ARS' }),
        })
      ).data.account;

      await apiJson(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'expense',
          amount: 500,
          account_id: acc.id,
          description: 'Coffee',
          occurred_at: '2026-11-02',
        }),
      });

      const delRes = await apiJson(env, `/api/accounts/${acc.id}`, { method: 'DELETE' });
      expect(delRes.status).toBe(409);
    });

    it('syncs currency on PATCH /api/recurring/:id when changing account_id even if stale currency is passed', async () => {
      const arsAcc = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ name: 'ARS Acc', type: 'wallet', currency: 'ARS' }),
        })
      ).data.account;
      const usdAcc = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ name: 'USD Acc', type: 'wallet', currency: 'USD' }),
        })
      ).data.account;

      const created = await apiJson<{ recurringItem: { id: string; currency: string } }>(
        env,
        '/api/recurring',
        {
          method: 'POST',
          body: JSON.stringify({
            name: 'Cloud Hosting',
            type: 'expense',
            amount: 20,
            account_id: arsAcc.id,
            start_month: '2026-11',
          }),
        }
      );
      expect(created.status).toBe(201);
      expect(created.data.recurringItem.currency).toBe('ARS');

      const patched = await apiJson<{
        recurringItem: { id: string; account_id: string; currency: string };
      }>(env, `/api/recurring/${created.data.recurringItem.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          account_id: usdAcc.id,
          currency: 'ARS', // stale currency
        }),
      });
      expect(patched.status).toBe(200);
      expect(patched.data.recurringItem.account_id).toBe(usdAcc.id);
      expect(patched.data.recurringItem.currency).toBe('USD');
    });

    it('returns 404 on reconcile for nonexistent account and creates adjustment transaction on valid account', async () => {
      const missingRes = await apiJson(env, '/api/accounts/nonexistent_id/reconcile', {
        method: 'POST',
        body: JSON.stringify({ real_balance: 5000, occurred_at: '2026-11-15' }),
      });
      expect(missingRes.status).toBe(404);

      const acc = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ name: 'Cash Box', type: 'cash', currency: 'ARS', initial_balance: 1000 }),
        })
      ).data.account;

      const recRes = await apiJson<{
        adjustment: Transaction | null;
        accounts: AccountWithBalance[];
      }>(env, `/api/accounts/${acc.id}/reconcile`, {
        method: 'POST',
        body: JSON.stringify({ real_balance: 1750, occurred_at: '2026-11-15' }),
      });
      expect(recRes.status).toBe(200);
      expect(recRes.data.adjustment).not.toBeNull();
      expect(recRes.data.adjustment?.type).toBe('adjustment');
      expect(recRes.data.adjustment?.amount).toBe(750);
      expect(recRes.data.accounts.find((a) => a.id === acc.id)?.balance).toBe(1750);
    });

    it('neutralizes spreadsheet formula injection in GET /api/export.csv', async () => {
      const acc = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ name: 'CSV Wallet', type: 'wallet', currency: 'ARS' }),
        })
      ).data.account;

      const payloads = ['=SUM(A1)', '+cmd', '-1+1', '@evil'];
      for (const desc of payloads) {
        const res = await apiJson(env, '/api/transactions', {
          method: 'POST',
          body: JSON.stringify({
            type: 'expense',
            amount: 100,
            account_id: acc.id,
            description: desc,
            occurred_at: '2026-11-12',
          }),
        });
        expect(res.status).toBe(201);
      }

      const csvRes = await app.request(
        '/api/export.csv?from=2026-11-01&to=2026-11-30',
        { headers: authHeaders() },
        env
      );
      expect(csvRes.status).toBe(200);
      const csvText = await csvRes.text();
      expect(csvText).toContain("'=SUM(A1)");
      expect(csvText).toContain("'+cmd");
      expect(csvText).toContain("'-1+1");
      expect(csvText).toContain("'@evil");
    });

    it('creates and updates credit card closing_day and rejects invalid closing_day with 400', async () => {
      const invalidCreate = await apiJson(env, '/api/accounts', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Card Invalid Closing',
          type: 'credit_card',
          currency: 'ARS',
          closing_day: 32,
        }),
      });
      expect(invalidCreate.status).toBe(400);

      const created = await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Visa Closing Test',
          type: 'credit_card',
          currency: 'ARS',
          due_day: 10,
          closing_day: 25,
        }),
      });
      expect(created.status).toBe(201);
      expect(created.data.account.closing_day).toBe(25);

      const invalidPatch = await apiJson(env, `/api/accounts/${created.data.account.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ closing_day: 0 }),
      });
      expect(invalidPatch.status).toBe(400);

      const updated = await apiJson<{ account: AccountWithBalance }>(
        env,
        `/api/accounts/${created.data.account.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ closing_day: 27 }),
        }
      );
      expect(updated.status).toBe(200);
      expect(updated.data.account.closing_day).toBe(27);
    });

    it('settles a USD credit card purchase from an ARS wallet via source_amount and supports cross-currency transfers with to_amount', async () => {
      const arsWallet = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Billetera ARS',
            type: 'wallet',
            currency: 'ARS',
            initial_balance: 100000,
            is_default: 1,
          }),
        })
      ).data.account;

      const usdSavings = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Caja USD',
            type: 'savings',
            currency: 'USD',
            initial_balance: 0,
          }),
        })
      ).data.account;

      const usdCard = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Tarjeta USD',
            type: 'credit_card',
            currency: 'USD',
            closing_day: 25,
            due_day: 10,
          }),
        })
      ).data.account;

      // Cross-currency transfer without to_amount -> 400
      const missingToAmount = await apiJson(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'transfer',
          amount: 15000,
          account_id: arsWallet.id,
          to_account_id: usdSavings.id,
          description: 'Compra USD sin monto destino',
          occurred_at: '2026-11-05',
        }),
      });
      expect(missingToAmount.status).toBe(400);

      // Cross-currency transfer with to_amount -> 201
      const fxTransfer = await apiJson<{ transaction: Transaction }>(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'transfer',
          amount: 15000,
          to_amount: 10,
          account_id: arsWallet.id,
          to_account_id: usdSavings.id,
          description: 'Compra 10 USD',
          occurred_at: '2026-11-05',
        }),
      });
      expect(fxTransfer.status).toBe(201);
      expect(fxTransfer.data.transaction.to_amount).toBe(10);

      // USD card purchase before closing_day (2026-10-15 <= 25 -> 2026-11 statement)
      const usdPurchase = await apiJson<{ transaction: Transaction }>(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'expense',
          amount: 6.69,
          account_id: usdCard.id,
          category_id: 'servicios',
          description: 'Hosting USD',
          occurred_at: '2026-10-15',
        }),
      });
      expect(usdPurchase.status).toBe(201);

      // Paying USD card from ARS wallet without source_amount -> 400
      const missingSourceAmount = await apiJson(env, `/api/cards/${usdCard.id}/pay-statement`, {
        method: 'POST',
        body: JSON.stringify({
          statement_month: '2026-11',
          from_account_id: arsWallet.id,
          amount: 6.69,
          occurred_at: '2026-11-10',
        }),
      });
      expect(missingSourceAmount.status).toBe(400);

      // Paying USD card from ARS wallet with source_amount -> 201
      const fxPay = await apiJson<{
        transfer: Transaction;
        accounts: AccountWithBalance[];
        cardStatements: CardStatement[];
      }>(env, `/api/cards/${usdCard.id}/pay-statement`, {
        method: 'POST',
        body: JSON.stringify({
          statement_month: '2026-11',
          from_account_id: arsWallet.id,
          amount: 6.69,
          source_amount: 10350,
          occurred_at: '2026-11-10',
        }),
      });
      expect(fxPay.status).toBe(201);
      expect(fxPay.data.transfer.currency).toBe('ARS');
      expect(fxPay.data.transfer.amount).toBe(10350);
      expect(fxPay.data.transfer.to_amount).toBe(6.69);

      const bootRes = await apiJson<{
        accounts: AccountWithBalance[];
        cardStatements: CardStatement[];
        summary: MonthSummary;
      }>(env, '/api/bootstrap?from=2026-11-01&to=2026-11-30&basis=cash&statementMonth=2026-11');
      expect(bootRes.status).toBe(200);

      const balances = Object.fromEntries(bootRes.data.accounts.map((a) => [a.id, a.balance]));
      expect(balances[arsWallet.id]).toBe(74650); // 100000 - 15000 - 10350
      expect(balances[usdSavings.id]).toBe(10);
      expect(balances[usdCard.id]).toBe(0);

      const stmt = bootRes.data.cardStatements.find((s) => s.account_id === usdCard.id)!;
      expect(stmt.status).toBe('paid');
      expect(stmt.paid_amount).toBe(6.69);
      expect(stmt.remaining_due).toBe(0);

      expect(bootRes.data.summary.expense).toBe(10350);
      expect(bootRes.data.summary.usd_expense).toBe(0);
      expect(bootRes.data.summary.paid_statement_items).toEqual([
        expect.objectContaining({
          transaction_id: usdPurchase.data.transaction.id,
          prorated_amount: 10350,
          currency: 'ARS',
        }),
      ]);
    });

    it('produces identical bootstrap metrics, balances, card statements, alerts, history, projection, and transactions vs full snapshot', async () => {
      const wallet = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Primary Wallet',
            type: 'wallet',
            currency: 'ARS',
            initial_balance: 50000,
            is_default: 1,
          }),
        })
      ).data.account;

      const usdSavings = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: 'USD Reserve',
            type: 'savings',
            currency: 'USD',
            initial_balance: 50,
          }),
        })
      ).data.account;

      const arsSavings = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: 'ARS Reserve',
            type: 'savings',
            currency: 'ARS',
            initial_balance: 25000,
          }),
        })
      ).data.account;

      const cardArs = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Card ARS Main',
            type: 'credit_card',
            currency: 'ARS',
            closing_day: 25,
            due_day: 9,
          }),
        })
      ).data.account;

      const cardUsd = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Card USD Main',
            type: 'credit_card',
            currency: 'USD',
            closing_day: 25,
            due_day: 9,
          }),
        })
      ).data.account;

      // Historical and shifted-budget transactions across years
      const txPayloads = [
        {
          type: 'income',
          amount: 120000,
          account_id: wallet.id,
          category_id: 'sueldo',
          description: 'Old 2024 salary',
          occurred_at: '2024-06-01',
        },
        {
          type: 'expense',
          amount: 45000,
          account_id: wallet.id,
          category_id: 'supermercado',
          description: 'Old 2024 market',
          occurred_at: '2024-06-15',
          tags: ['casa'],
        },
        {
          type: 'income',
          amount: 300000,
          account_id: wallet.id,
          category_id: 'sueldo',
          description: 'September shifted salary',
          occurred_at: '2026-08-29',
          budget_month: '2026-09',
        },
        {
          type: 'income',
          amount: 400000,
          account_id: wallet.id,
          category_id: 'sueldo',
          description: 'November shifted salary',
          occurred_at: '2026-10-30',
          budget_month: '2026-11',
        },
        {
          type: 'expense',
          amount: 18500,
          account_id: wallet.id,
          category_id: 'compras',
          description: 'Mid-Nov wallet purchase',
          occurred_at: '2026-11-12',
          tags: ['casa', 'gustos'],
        },
        {
          type: 'transfer',
          amount: 30000,
          account_id: wallet.id,
          to_account_id: arsSavings.id,
          description: 'Move to ARS reserve',
          occurred_at: '2026-11-05',
        },
        {
          type: 'transfer',
          amount: 20000,
          to_amount: 14,
          account_id: wallet.id,
          to_account_id: usdSavings.id,
          description: 'FX transfer to USD reserve',
          occurred_at: '2026-10-10',
        },
        {
          type: 'third_party',
          amount: 12000,
          account_id: wallet.id,
          description: 'Advance Person A',
          occurred_at: '2026-09-10',
          third_party_name: 'Person A',
        },
        {
          type: 'third_party_repayment',
          amount: 5000,
          account_id: wallet.id,
          description: 'Repay Person A',
          occurred_at: '2026-11-08',
          third_party_name: 'Person A',
        },
        // Card ARS overdue partial statement (statement 2026-08)
        {
          type: 'expense',
          amount: 32000,
          account_id: cardArs.id,
          category_id: 'ropa',
          description: 'July card expense',
          occurred_at: '2026-07-10',
          tags: ['viaje'],
        },
        {
          type: 'third_party',
          amount: 8000,
          account_id: cardArs.id,
          description: 'Shared card item',
          occurred_at: '2026-07-12',
          third_party_name: 'Person B',
        },
        // Card ARS 6-installment purchase starting 2026-09
        {
          type: 'expense',
          amount: 60000,
          account_id: cardArs.id,
          category_id: 'compras',
          description: 'Appliance 6x',
          occurred_at: '2026-08-10',
          installments_total: 6,
          first_installment_month: '2026-09',
          tags: ['casa'],
        },
        // Card USD purchase for statement 2026-10
        {
          type: 'expense',
          amount: 15,
          account_id: cardUsd.id,
          category_id: 'suscripciones',
          description: 'Cloud Suite',
          occurred_at: '2026-09-14',
          tags: ['suscripcion'],
        },
      ];

      for (const payload of txPayloads) {
        const res = await apiJson(env, '/api/transactions', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        expect(res.status).toBe(201);
      }

      // Partial payment on 2026-08 statement & full FX settlement on USD statement 2026-10
      const payAug = await apiJson(env, `/api/cards/${cardArs.id}/pay-statement`, {
        method: 'POST',
        body: JSON.stringify({
          statement_month: '2026-08',
          from_account_id: wallet.id,
          amount: 15000,
          occurred_at: '2026-08-12',
        }),
      });
      expect(payAug.status).toBe(201);

      const payUsd = await apiJson(env, `/api/cards/${cardUsd.id}/pay-statement`, {
        method: 'POST',
        body: JSON.stringify({
          statement_month: '2026-10',
          from_account_id: wallet.id,
          amount: 15,
          source_amount: 21000,
          occurred_at: '2026-10-08',
        }),
      });
      expect(payUsd.status).toBe(201);

      await apiJson(env, '/api/recurring', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Streaming Service',
          amount: 9500,
          account_id: cardArs.id,
          category_id: 'suscripciones',
          day_of_month: 15,
          start_month: '2026-09',
        }),
      });

      const full = await loadAllDataSnapshot(db);
      const fastAccounts = await listAccountsWithBalances(db);
      expect(fastAccounts).toEqual(computeAccountBalances(full.accounts, full.transactions));

      const scenarios = [
        { from: '2026-11-01', to: '2026-11-30', basis: 'cash' as const, statementMonth: '2026-11' },
        { from: '2026-10-01', to: '2026-10-31', basis: 'cash' as const, statementMonth: '2026-10' },
        { from: '2026-10-01', to: '2026-10-31', basis: 'accrual' as const, statementMonth: '2026-10' },
        { from: '2026-11-05', to: '2026-11-20', basis: 'cash' as const, statementMonth: '2026-11' },
      ];

      for (const sc of scenarios) {
        const bootRes = await apiJson<{
          today: string;
          accounts: AccountWithBalance[];
          summary: MonthSummary;
          monthlyHistory: MonthlyHistoryPoint[];
          transactions: Transaction[];
          referencedTransactions: Transaction[];
          projection: FutureProjection;
          cardStatements: CardStatement[];
          overdueStatements: OverdueCardAlert[];
        }>(
          env,
          `/api/bootstrap?from=${sc.from}&to=${sc.to}&basis=${sc.basis}&statementMonth=${sc.statementMonth}`
        );
        expect(bootRes.status).toBe(200);
        const boot = bootRes.data;

        const expectedSummary = computePeriodMetrics(
          full.accounts,
          full.transactions,
          full.categories,
          full.tags,
          {
            from: sc.from,
            to: sc.to,
            basis: sc.basis,
            statementMonth: sc.statementMonth,
            recurringItems: full.recurringItems,
            today: boot.today,
          }
        );
        const expectedHistory = computeMonthlyHistory(full.accounts, full.transactions, {
          from: sc.from,
          to: sc.to,
          basis: sc.basis,
        });
        const expectedMatched = full.transactions
          .filter((tx) => {
            const eff = effectiveTransactionDate(tx);
            return eff >= sc.from && eff <= sc.to;
          })
          .slice(0, 2500);
        const matchedIds = new Set(expectedMatched.map((t) => t.id));
        const refIds = new Set(
          expectedSummary.paid_statement_items
            .map((i) => i.transaction_id)
            .filter((id) => !matchedIds.has(id))
        );
        const expectedReferenced = full.transactions.filter((t) => refIds.has(t.id));
        const expectedReservas = computeSavingsBalance(expectedSummary.accounts, 'ARS');
        const expectedProjection = computeFutureProjection(
          full.transactions,
          full.recurringItems,
          expectedReservas,
          addMonths(boot.today.slice(0, 7), 1),
          3,
          undefined,
          full.accounts
        );

        expect(boot.accounts).toEqual(expectedSummary.accounts);
        expect(boot.summary).toEqual(expectedSummary);
        expect(boot.monthlyHistory).toEqual(expectedHistory);
        expect(boot.transactions).toEqual(expectedMatched);
        expect(boot.referencedTransactions).toEqual(expectedReferenced);
        expect(boot.cardStatements).toEqual(expectedSummary.card_statements);
        expect(boot.overdueStatements).toEqual(expectedSummary.overdue_card_alerts);
        expect(boot.projection).toEqual(expectedProjection);
      }
    });

    it('validates /api/settings/fx, persists manual FX, and keeps SQL pushdown parity with FX & savings', async () => {
      const initialFx = await apiJson<{ fx: FxSnapshot }>(env, '/api/settings/fx');
      expect(initialFx.status).toBe(200);
      expect(initialFx.data.fx.usd_source).toBe('mep');

      // Rejects invalid source and manual source without rate
      const badSource = await apiJson(env, '/api/settings/fx', {
        method: 'PUT',
        body: JSON.stringify({ usd_source: 'crypto' }),
      });
      expect(badSource.status).toBe(400);

      const missingManualRate = await apiJson(env, '/api/settings/fx', {
        method: 'PUT',
        body: JSON.stringify({ usd_source: 'manual', usd_manual_rate: null }),
      });
      expect(missingManualRate.status).toBe(400);

      const negBrl = await apiJson(env, '/api/settings/fx', {
        method: 'PUT',
        body: JSON.stringify({ brl_manual_rate: -10 }),
      });
      expect(negBrl.status).toBe(400);

      // Save manual USD + BRL rates
      const savedFx = await apiJson<{ fx: FxSnapshot }>(env, '/api/settings/fx', {
        method: 'PUT',
        body: JSON.stringify({
          usd_source: 'manual',
          usd_manual_rate: 1250,
          brl_manual_rate: 215,
        }),
      });
      expect(savedFx.status).toBe(200);
      expect(savedFx.data.fx).toMatchObject({
        usd_source: 'manual',
        usd_to_ars: 1250,
        brl_to_ars: 215,
        is_manual: true,
        source_label: 'Manual',
      });

      // Set up accounts: ARS wallet, ARS reservas, USD savings, USD card
      const wArs = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ name: 'Billetera', type: 'wallet', currency: 'ARS', initial_balance: 1500000 }),
        })
      ).data.account;
      const rArs = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ name: 'Reservas', type: 'savings', currency: 'ARS', initial_balance: 10000 }),
        })
      ).data.account;
      const wUsd = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ name: 'Ahorro USD', type: 'savings', currency: 'USD', initial_balance: 100 }),
        })
      ).data.account;
      const cUsd = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ name: 'Tarjeta USD', type: 'credit_card', currency: 'USD', closing_day: 27, due_day: 9 }),
        })
      ).data.account;

      // Income, investment, ARS->Reservas (NOT savings), ARS->USD purchase (savings), USD card purchase + recurring
      const txList = [
        { type: 'income', amount: 1200000, account_id: wArs.id, description: 'Sueldo', occurred_at: '2026-11-01' },
        { type: 'investment', amount: 100000, account_id: wArs.id, description: 'FCI', occurred_at: '2026-11-02' },
        { type: 'transfer', amount: 150000, account_id: wArs.id, to_account_id: rArs.id, description: 'A reservas', occurred_at: '2026-11-03' },
        { type: 'transfer', amount: 260000, account_id: wArs.id, to_account_id: wUsd.id, to_amount: 200, description: 'Compra MEP', occurred_at: '2026-11-04' },
        { type: 'expense', amount: 20, account_id: cUsd.id, category_id: 'suscripciones', description: 'Cloud Pro', occurred_at: '2026-11-05', statement_month: '2026-12' },
        { type: 'expense', amount: 10, account_id: wUsd.id, category_id: 'compras', description: 'App USD', occurred_at: '2026-11-06' },
      ];
      for (const payload of txList) {
        const res = await apiJson(env, '/api/transactions', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        expect(res.status).toBe(201);
      }

      await apiJson(env, '/api/recurring', {
        method: 'POST',
        body: JSON.stringify({
          name: 'AI Pro',
          amount: 5,
          account_id: cUsd.id,
          category_id: 'suscripciones',
          start_month: '2026-11',
        }),
      });

      const bootRes = await apiJson<{
        today: string;
        fx: FxSnapshot;
        summary: MonthSummary;
        monthlyHistory: MonthlyHistoryPoint[];
        projection: FutureProjection;
      }>(env, '/api/bootstrap?from=2026-11-01&to=2026-11-30&basis=cash&statementMonth=2026-11');
      expect(bootRes.status).toBe(200);
      const boot = bootRes.data;
      const fxRates = fxSnapshotToRates(boot.fx);
      expect(fxRates).toEqual({ usd_to_ars: 1250, brl_to_ars: 215 });

      const full = await loadAllDataSnapshot(db);
      const expectedSummary = computePeriodMetrics(full.accounts, full.transactions, full.categories, full.tags, {
        from: '2026-11-01',
        to: '2026-11-30',
        basis: 'cash',
        statementMonth: '2026-11',
        recurringItems: full.recurringItems,
        today: boot.today,
        fxRates,
      });
      const expectedHistory = computeMonthlyHistory(full.accounts, full.transactions, {
        from: '2026-11-01',
        to: '2026-11-30',
        basis: 'cash',
        fxRates,
      });
      const expectedReservas = computeSavingsBalance(expectedSummary.accounts, 'ARS');
      const expectedProjection = computeFutureProjection(
        full.transactions,
        full.recurringItems,
        expectedReservas,
        addMonths(boot.today.slice(0, 7), 1),
        3,
        fxRates,
        full.accounts
      );

      expect(boot.summary).toEqual(expectedSummary);
      expect(boot.monthlyHistory).toEqual(expectedHistory);
      expect(boot.projection).toEqual(expectedProjection);

      // Verify exact values: bought 200 USD at 1300 ($260k), spent 10 USD -> expense = $13,000, usd_savings = 190 * 1300 = $247,000
      // investment = $100,000 -> savings_total = $347,000 (ARS->Reservas $150k NOT counted!)
      // card_purchases = 20 USD * 1250 = $25,000
      expect(boot.summary.expense).toBe(13000);
      expect(boot.summary.usd_savings).toBe(247000);
      expect(boot.summary.savings_total).toBe(347000);
      expect(boot.summary.card_purchases).toBe(25000);
      expect(boot.projection.months[0].fx_estimated_ars).toBe(6250);
      expect(boot.projection.months[0].total_committed).toBe(6250);

      // /api/projection also uses active FX and includes 1-pago card charges due in 2026-12 (Cloud Pro 20 USD + AI Pro 5 USD = 25 USD -> 31,250 ARS)
      const projRes = await apiJson<FutureProjection & { fx: FxSnapshot }>(
        env,
        '/api/projection?startMonth=2026-12&months=2'
      );
      expect(projRes.status).toBe(200);
      expect(projRes.data.months[0].card_one_pay_usd_total_amount).toBe(20);
      expect(projRes.data.months[0].card_one_pay.map((c) => c.description)).toEqual(['Cloud Pro']);
      expect(projRes.data.months[0].fx_estimated_ars).toBe(31250);
      expect(projRes.data.months[0].total_committed).toBe(31250);
      expect(projRes.data.months[1].card_one_pay).toEqual([]);
      expect(projRes.data.months[1].fx_estimated_ars).toBe(6250);
      expect(projRes.data.fx.usd_to_ars).toBe(1250);
    });

    it('caches DolarAPI quotes in D1 for 6h and degrades gracefully to stale cache on network outage', async () => {
      let fetchCalls = 0;
      const okFetcher = (async (input: RequestInfo | URL) => {
        fetchCalls++;
        const url = String(input);
        if (url.includes('/v1/dolares')) {
          return new Response(
            JSON.stringify([
              { casa: 'oficial', compra: 1050, venta: 1090, fechaActualizacion: '2026-11-30T15:00:00Z' },
              { casa: 'bolsa', compra: 1180, venta: 1205.5, fechaActualizacion: '2026-11-30T15:00:00Z' },
              { casa: 'tarjeta', compra: 1365, venta: 1417, fechaActualizacion: '2026-11-30T15:00:00Z' },
              { casa: 'blue', compra: 1210, venta: 1230, fechaActualizacion: '2026-11-30T15:00:00Z' },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ compra: 195, venta: 212.5, fechaActualizacion: '2026-11-30T15:00:00Z' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const t0 = Date.parse('2026-11-30T16:00:00Z');
      const snap1 = await resolveFxSnapshot(db, { fetcher: okFetcher, nowMs: t0 });
      expect(fetchCalls).toBe(2);
      expect(snap1.usd_source).toBe('mep');
      expect(snap1.usd_to_ars).toBe(1205.5);
      expect(snap1.brl_to_ars).toBe(212.5);
      expect(snap1.source_label).toBe('MEP');
      expect(snap1.is_stale).toBe(false);
      expect(snap1.available_usd_rates.tarjeta?.venta).toBe(1417);

      // Within 6h TTL: should hit D1 cache without calling fetcher again
      const snap2 = await resolveFxSnapshot(db, {
        fetcher: okFetcher,
        nowMs: t0 + 2 * 60 * 60 * 1000,
      });
      expect(fetchCalls).toBe(2);
      expect(snap2.usd_to_ars).toBe(1205.5);
      expect(snap2.is_stale).toBe(false);

      // After 6h TTL with failing network: keeps cached rates and flags is_stale = true
      const failingFetcher = (async () => {
        throw new Error('Network down');
      }) as unknown as typeof fetch;
      const snap3 = await resolveFxSnapshot(db, {
        fetcher: failingFetcher,
        nowMs: t0 + 7 * 60 * 60 * 1000,
      });
      expect(snap3.usd_to_ars).toBe(1205.5);
      expect(snap3.brl_to_ars).toBe(212.5);
      expect(snap3.is_stale).toBe(true);
    });

    it('validates POST /api/transactions/extract-batch payloads strictly', async () => {
      const noImages = await apiJson(env, '/api/transactions/extract-batch', {
        method: 'POST',
        body: JSON.stringify({ images: [] }),
      });
      expect(noImages.status).toBe(400);

      const tooMany = await apiJson(env, '/api/transactions/extract-batch', {
        method: 'POST',
        body: JSON.stringify({
          images: Array.from({ length: 7 }, () => ({ base64: 'AAAA', mimeType: 'image/png' })),
        }),
      });
      expect(tooMany.status).toBe(400);

      const badMime = await apiJson(env, '/api/transactions/extract-batch', {
        method: 'POST',
        body: JSON.stringify({
          images: [{ base64: 'AAAA', mimeType: 'image/gif' }],
        }),
      });
      expect(badMime.status).toBe(400);

      const badBase64 = await apiJson(env, '/api/transactions/extract-batch', {
        method: 'POST',
        body: JSON.stringify({
          images: [{ base64: '***not-base64***', mimeType: 'image/png' }],
        }),
      });
      expect(badBase64.status).toBe(400);

      const missingKeyEnv = makeEnv(db, { GEMINI_API_KEY: '' });
      const noKeyRes = await apiJson(missingKeyEnv, '/api/transactions/extract-batch', {
        method: 'POST',
        body: JSON.stringify({
          images: [{ base64: 'AAAA', mimeType: 'image/png' }],
        }),
      });
      expect(noKeyRes.status).toBe(503);
    });

    it('supports full /api/planned CRUD, direct planned_item_id linkage across months, shared purchase own-only linkage, realize close_plan, and viajeros category seed', async () => {
      // Seeded base category "viajes" from migration 0005_liquidity_planner.sql
      const catsRes = await apiJson<{ categories: Array<{ id: string; name: string }> }>(
        env,
        '/api/categories'
      );
      expect(catsRes.status).toBe(200);
      expect(catsRes.data.categories.some((c) => c.id === 'viajes')).toBe(true);

      // Setup accounts
      const walletRes = await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Cuenta Principal',
          type: 'wallet',
          currency: 'ARS',
          initial_balance: 500000,
          is_default: 1,
        }),
      });
      expect(walletRes.status).toBe(201);
      const walletId = walletRes.data.account.id;

      const cardRes = await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Tarjeta Principal',
          type: 'credit_card',
          currency: 'ARS',
          closing_day: 25,
          due_day: 10,
        }),
      });
      expect(cardRes.status).toBe(201);
      const cardId = cardRes.data.account.id;

      // Income recurring succeeds on wallet, rejected on credit_card
      const badRecIncome = await apiJson(env, '/api/recurring', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Sueldo',
          type: 'income',
          amount: 1000000,
          account_id: cardId,
        }),
      });
      expect(badRecIncome.status).toBe(400);

      const okRecIncome = await apiJson<{ recurringItem: RecurringItem }>(env, '/api/recurring', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Sueldo',
          type: 'income',
          amount: 1000000,
          account_id: walletId,
          day_of_month: 5,
          start_month: '2026-12',
        }),
      });
      expect(okRecIncome.status).toBe(201);
      expect(okRecIncome.data.recurringItem.type).toBe('income');

      // Validation errors on /api/planned
      const badCur = await apiJson(env, '/api/planned', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Viaje EUR',
          type: 'expense',
          amount: 500,
          currency: 'EUR',
          target_month: '2027-01',
        }),
      });
      expect(badCur.status).toBe(400);

      const badDateMonth = await apiJson(env, '/api/planned', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Mismatched',
          type: 'expense',
          amount: 10000,
          target_month: '2027-01',
          target_date: '2026-12-20',
        }),
      });
      expect(badDateMonth.status).toBe(400);

      const badIncomeCard = await apiJson(env, '/api/planned', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Aguinaldo',
          type: 'income',
          amount: 400000,
          target_month: '2026-12',
          account_id: cardId,
        }),
      });
      expect(badIncomeCard.status).toBe(400);

      // Create planned expense & planned income
      const vacPlanRes = await apiJson<{ plannedItem: PlannedItem }>(env, '/api/planned', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Presupuesto Vacaciones',
          type: 'expense',
          amount: 800000,
          currency: 'ARS',
          target_month: '2027-01',
          target_date: '2027-01-15',
          category_id: 'viajes',
        }),
      });
      expect(vacPlanRes.status).toBe(201);
      const vacPlanId = vacPlanRes.data.plannedItem.id;

      const bonusPlanRes = await apiJson<{ plannedItem: PlannedItem }>(env, '/api/planned', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Aguinaldo',
          type: 'income',
          amount: 450000,
          currency: 'ARS',
          target_month: '2026-12',
          target_date: '2026-12-18',
          account_id: walletId,
        }),
      });
      expect(bonusPlanRes.status).toBe(201);
      const bonusPlanId = bonusPlanRes.data.plannedItem.id;

      // Reject linking transaction with mismatched type (income tx -> expense plan)
      const mismatchTx = await apiJson(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'income',
          amount: 10000,
          account_id: walletId,
          description: 'Tipo cruzado',
          occurred_at: '2026-10-12',
          planned_item_id: vacPlanId,
        }),
      });
      expect(mismatchTx.status).toBe(400);

      // Record an expense in OCTOBER with internal category 'auto' linked to vacPlanId (category 'viajes')
      const octExpense = await apiJson<{ transaction: Transaction }>(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'expense',
          amount: 220000,
          account_id: walletId,
          category_id: 'auto',
          description: 'Nafta ruta',
          occurred_at: '2026-10-12',
          planned_item_id: vacPlanId,
        }),
      });
      expect(octExpense.status).toBe(201);
      expect(octExpense.data.transaction.planned_item_id).toBe(vacPlanId);

      // Verify October bootstrap rolls 'auto' trip fuel into plan category 'viajes' while preserving raw breakdown
      const octBoot = await apiJson<{ summary: MonthSummary }>(
        env,
        '/api/bootstrap?from=2026-10-01&to=2026-10-31&basis=cash&statementMonth=2026-10'
      );
      expect(octBoot.status).toBe(200);
      expect(octBoot.data.summary.by_category.map((c) => [c.category_id, c.total])).toEqual([
        ['viajes', 220000],
      ]);
      expect(octBoot.data.summary.by_category_raw?.map((c) => [c.category_id, c.total])).toEqual([
        ['auto', 220000],
      ]);

      // Shared purchase linked to vacPlanId links ONLY the own expense (80k), NOT third_party (70k)
      const sharedVac = await apiJson<{ transactions: Transaction[] }>(
        env,
        '/api/transactions/shared',
        {
          method: 'POST',
          body: JSON.stringify({
            account_id: cardId,
            currency: 'ARS',
            category_id: 'viajes',
            description: 'Cena viaje',
            occurred_at: '2026-12-05',
            own_amount: 80000,
            third_party_amount: 70000,
            third_party_name: 'Acompañante',
            planned_item_id: vacPlanId,
          }),
        }
      );
      expect(sharedVac.status).toBe(201);
      const ownShared = sharedVac.data.transactions.find((t) => t.type === 'expense')!;
      const tpShared = sharedVac.data.transactions.find((t) => t.type === 'third_party')!;
      expect(ownShared.planned_item_id).toBe(vacPlanId);
      expect(tpShared.planned_item_id).toBeNull();

      // Changing plan type when linked transactions exist must fail with 409 Conflict
      const badTypeFlip = await apiJson(env, `/api/planned/${vacPlanId}`, {
        method: 'PATCH',
        body: JSON.stringify({ type: 'income' }),
      });
      expect(badTypeFlip.status).toBe(409);

      // Bootstrap queried for NOVEMBER still receives exact linked totals (220k + 80k = 300k, count = 2)
      const bootRes = await apiJson<{
        plannedItems: PlannedItem[];
        plannerContext: PlannerContext;
      }>(env, '/api/bootstrap?from=2026-11-01&to=2026-11-30&basis=cash&statementMonth=2026-11');
      expect(bootRes.status).toBe(200);
      expect(bootRes.data.plannedItems).toHaveLength(2);
      expect(bootRes.data.plannerContext.planned_linked_totals[vacPlanId]).toEqual({
        ars: 300000,
        usd: 0,
        brl: 0,
        count: 2,
      });

      // GET /api/planned/:id/transactions returns the 2 linked txs
      const linkedList = await apiJson<{ transactions: Transaction[] }>(
        env,
        `/api/planned/${vacPlanId}/transactions`
      );
      expect(linkedList.status).toBe(200);
      expect(linkedList.data.transactions).toHaveLength(2);

      // Realize expense with close_plan: false keeps plan open & links tx
      const partialRealize = await apiJson<{ transaction: Transaction; plannedItem: PlannedItem }>(
        env,
        `/api/planned/${vacPlanId}/realize`,
        {
          method: 'POST',
          body: JSON.stringify({
            account_id: walletId,
            amount: 50000,
            description: 'Nafta ruta',
            occurred_at: '2026-12-06',
            close_plan: false,
          }),
        }
      );
      expect(partialRealize.status).toBe(201);
      expect(partialRealize.data.transaction.planned_item_id).toBe(vacPlanId);
      expect(partialRealize.data.plannedItem.status).toBe('planned');

      // Toggle enabled OFF via PATCH
      const patchRes = await apiJson<{ plannedItem: PlannedItem }>(
        env,
        `/api/planned/${vacPlanId}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ enabled: 0, amount: 900000 }),
        }
      );
      expect(patchRes.status).toBe(200);
      expect(patchRes.data.plannedItem.enabled).toBe(0);
      expect(patchRes.data.plannedItem.amount).toBe(900000);

      // Realize Aguinaldo with default close_plan (true) -> creates linked tx & marks completed
      const realizeRes = await apiJson<{ transaction: Transaction; plannedItem: PlannedItem }>(
        env,
        `/api/planned/${bonusPlanId}/realize`,
        {
          method: 'POST',
          body: JSON.stringify({
            amount: 465000,
            occurred_at: '2026-12-18',
          }),
        }
      );
      expect(realizeRes.status).toBe(201);
      expect(realizeRes.data.transaction.type).toBe('income');
      expect(realizeRes.data.transaction.amount).toBe(465000);
      expect(realizeRes.data.transaction.planned_item_id).toBe(bonusPlanId);
      expect(realizeRes.data.plannedItem.status).toBe('completed');

      // Double-realize must return 409 Conflict
      const secondRealize = await apiJson(env, `/api/planned/${bonusPlanId}/realize`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      expect(secondRealize.status).toBe(409);

      // Deleting planned item preserves linked transactions with planned_item_id = NULL (ON DELETE SET NULL)
      const delRes = await apiJson<{ ok: boolean }>(env, `/api/planned/${vacPlanId}`, {
        method: 'DELETE',
      });
      expect(delRes.status).toBe(200);
      expect(delRes.data.ok).toBe(true);

      const listRes = await apiJson<{ plannedItems: PlannedItem[] }>(env, '/api/planned');
      expect(listRes.status).toBe(200);
      expect(listRes.data.plannedItems.map((i) => i.id)).toEqual([bonusPlanId]);
    });

    it('enforces domain integrity across accounts, categories, transactions, recurring items, planned items, and CSV export', async () => {
      const wallet = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Billetera ARS',
            type: 'wallet',
            currency: 'ARS',
            initial_balance: 500000,
            is_default: 1,
          }),
        })
      ).data.account;
      const usdWallet = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Ahorro USD',
            type: 'savings',
            currency: 'USD',
            initial_balance: 100,
          }),
        })
      ).data.account;
      const card = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: 'TC Visa',
            type: 'credit_card',
            currency: 'ARS',
            closing_day: 25,
            due_day: 10,
          }),
        })
      ).data.account;

      // 1. Reject income / transfer / investment on credit_card
      for (const badPayload of [
        { type: 'income', amount: 1000, account_id: card.id, description: 'Bad inc', occurred_at: '2026-12-05' },
        {
          type: 'transfer',
          amount: 1000,
          account_id: card.id,
          to_account_id: wallet.id,
          description: 'Bad trf',
          occurred_at: '2026-12-05',
        },
        { type: 'investment', amount: 1000, account_id: card.id, description: 'Bad inv', occurred_at: '2026-12-05' },
      ]) {
        const res = await apiJson(env, '/api/transactions', {
          method: 'POST',
          body: JSON.stringify(badPayload),
        });
        expect(res.status).toBe(400);
      }

      // 2. Reject installments on non-card account
      const badInst = await apiJson(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'expense',
          amount: 30000,
          account_id: wallet.id,
          category_id: 'compras',
          description: 'Cuotas en débito',
          occurred_at: '2026-12-05',
          installments_total: 3,
        }),
      });
      expect(badInst.status).toBe(400);

      // 3. Moving an existing card installment tx to a liquid wallet strips card-only fields cleanly
      const cardInstTx = (
        await apiJson<{ transaction: Transaction }>(env, '/api/transactions', {
          method: 'POST',
          body: JSON.stringify({
            type: 'expense',
            amount: 60000,
            account_id: card.id,
            category_id: 'compras',
            description: 'Auriculares',
            occurred_at: '2026-12-05',
            installments_total: 6,
            statement_month: '2027-01',
          }),
        })
      ).data.transaction;
      expect(cardInstTx.installments_total).toBe(6);
      expect(cardInstTx.statement_month).toBe('2027-01');

      const movedToWallet = await apiJson<{ transaction: Transaction }>(
        env,
        `/api/transactions/${cardInstTx.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ account_id: wallet.id }),
        }
      );
      expect(movedToWallet.status).toBe(200);
      expect(movedToWallet.data.transaction.installments_total).toBeNull();
      expect(movedToWallet.data.transaction.first_installment_month).toBeNull();
      expect(movedToWallet.data.transaction.statement_month).toBeNull();

      // 4. Reject nonexistent or type-mismatched category on tx, recurring, planned, shared
      const badCatTx = await apiJson(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'expense',
          amount: 5000,
          account_id: wallet.id,
          category_id: 'sueldo',
          description: 'Wrong cat type',
          occurred_at: '2026-12-05',
        }),
      });
      expect(badCatTx.status).toBe(400);

      const missingCatTx = await apiJson(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'expense',
          amount: 5000,
          account_id: wallet.id,
          category_id: 'no_existe',
          description: 'Missing cat',
          occurred_at: '2026-12-05',
        }),
      });
      expect(missingCatTx.status).toBe(400);

      const badCatRec = await apiJson(env, '/api/recurring', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Sueldo mal categorizado',
          type: 'income',
          amount: 100000,
          account_id: wallet.id,
          category_id: 'supermercado',
        }),
      });
      expect(badCatRec.status).toBe(400);

      const badCatPlan = await apiJson(env, '/api/planned', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Aguinaldo mal categorizado',
          type: 'income',
          amount: 200000,
          target_month: '2026-12',
          category_id: 'viajes',
        }),
      });
      expect(badCatPlan.status).toBe(400);

      // 5. Account currency change blocked by recurring_items (even with 0 txs) & type->credit_card blocked by income recurring
      const recOnlyAcc = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ name: 'Solo Fijos', type: 'wallet', currency: 'ARS' }),
        })
      ).data.account;
      const recIncome = await apiJson(env, '/api/recurring', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Ingreso fijo',
          type: 'income',
          amount: 100000,
          account_id: recOnlyAcc.id,
          category_id: 'sueldo',
        }),
      });
      expect(recIncome.status).toBe(201);

      const badAccCcy = await apiJson(env, `/api/accounts/${recOnlyAcc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ currency: 'USD' }),
      });
      expect(badAccCcy.status).toBe(409);

      const badAccToCard = await apiJson(env, `/api/accounts/${recOnlyAcc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ type: 'credit_card' }),
      });
      expect(badAccToCard.status).toBe(409);

      // 6. deleteCategory blocked when referenced by planned_items, and GET /api/planned/:id/transactions returns 404 on unknown id
      const customCat = (
        await apiJson<{ category: { id: string } }>(env, '/api/categories', {
          method: 'POST',
          body: JSON.stringify({ name: 'Escapadas', icon: '🏕️', type: 'expense', color: '#22c55e' }),
        })
      ).data.category;
      const plan = (
        await apiJson<{ plannedItem: PlannedItem }>(env, '/api/planned', {
          method: 'POST',
          body: JSON.stringify({
            name: '=Escapada Sierra',
            type: 'expense',
            amount: 150000,
            target_month: '2026-12',
            category_id: customCat.id,
          }),
        })
      ).data.plannedItem;

      const blockedCatDel = await apiJson(env, `/api/categories/${customCat.id}`, {
        method: 'DELETE',
      });
      expect(blockedCatDel.status).toBe(409);

      const missingPlanTxs = await apiJson(env, '/api/planned/nonexistent_plan/transactions');
      expect(missingPlanTxs.status).toBe(404);

      // 7. CSV export includes Monto Recibido (to_amount) and Plan (with formula neutralization)
      const linkedTx = await apiJson(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'expense',
          amount: 40000,
          account_id: wallet.id,
          category_id: 'auto',
          description: 'Peajes',
          occurred_at: '2026-12-08',
          planned_item_id: plan.id,
        }),
      });
      expect(linkedTx.status).toBe(201);

      const fxTrf = await apiJson(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'transfer',
          amount: 150000,
          account_id: wallet.id,
          to_account_id: usdWallet.id,
          to_amount: 100,
          description: 'Compra USD',
          occurred_at: '2026-12-08',
        }),
      });
      expect(fxTrf.status).toBe(201);

      const csvRes = await app.request(
        '/api/export.csv?from=2026-12-01&to=2026-12-31',
        { headers: authHeaders() },
        env
      );
      expect(csvRes.status).toBe(200);
      const csvText = await csvRes.text();
      expect(csvText).toContain('Monto Recibido');
      expect(csvText).toContain('Plan');
      expect(csvText).toContain("'=Escapada Sierra");
      expect(csvText).toContain(',100,');
    });

    it('manages planned commitments, planner settings persistence, and strict occurred_at recurring cashflow in bootstrap', async () => {
      const wallet = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Billetera ARS',
            type: 'wallet',
            currency: 'ARS',
            initial_balance: 500000,
            is_default: 1,
          }),
        })
      ).data.account;

      // Recurring salary on day 30 starting Dec 2026
      await apiJson(env, '/api/recurring', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Sueldo',
          type: 'income',
          amount: 1800000,
          account_id: wallet.id,
          category_id: 'sueldo',
          day_of_month: 30,
          start_month: '2026-12',
        }),
      });

      // Nov 26 salary attributed to budget_month 2026-12 MUST NOT suppress Dec 30 salary in plannerContext
      await apiJson(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'income',
          amount: 950000,
          account_id: wallet.id,
          category_id: 'sueldo',
          description: 'Sueldo',
          occurred_at: '2026-11-26',
          budget_month: '2026-12',
        }),
      });

      // Create multi-month vacation plan + scheduled commitment (lent card payment in Jan)
      const plan = (
        await apiJson<{ plannedItem: PlannedItem }>(env, '/api/planned', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Viaje Verano',
            type: 'expense',
            amount: 2000000,
            target_month: '2027-03',
            category_id: 'viajes',
          }),
        })
      ).data.plannedItem;

      const createdComm = await apiJson<{ commitment: { id: string; status: string; amount: number } }>(
        env,
        `/api/planned/${plan.id}/commitments`,
        {
          method: 'POST',
          body: JSON.stringify({
            label: 'Hotel 2 (TC prestada)',
            amount: 350000,
            currency: 'ARS',
            due_date: '2027-01-09',
          }),
        }
      );
      expect(createdComm.status).toBe(201);
      const commId = createdComm.data.commitment.id;
      expect(createdComm.data.commitment.status).toBe('pending');

      // Persist planner living estimate settings
      const putSettings = await apiJson<{
        plannerSettings: { living_estimate_enabled: boolean; living_estimate_ars: number | null };
      }>(env, '/api/settings/planner', {
        method: 'PUT',
        body: JSON.stringify({ living_estimate_enabled: true, living_estimate_ars: 250000 }),
      });
      expect(putSettings.status).toBe(200);
      expect(putSettings.data.plannerSettings).toEqual({
        living_estimate_enabled: true,
        living_estimate_ars: 250000,
      });

      // Bootstrap returns plannerSettings, commitments, and does NOT falsely mark Sueldo as posted in Dec
      const boot = await apiJson<{
        plannerSettings: { living_estimate_enabled: boolean; living_estimate_ars: number | null };
        plannerContext: PlannerContext;
      }>(env, '/api/bootstrap?from=2026-12-01&to=2026-12-31&basis=cash&statementMonth=2026-12');
      expect(boot.status).toBe(200);
      expect(boot.data.plannerSettings).toEqual({
        living_estimate_enabled: true,
        living_estimate_ars: 250000,
      });
      expect(boot.data.plannerContext.planned_commitments).toHaveLength(1);
      expect(boot.data.plannerContext.posted_current_month_recurring_ids).toEqual([]);

      // Realize commitment -> creates linked tx & marks commitment paid (plan stays open)
      const realized = await apiJson<{
        transaction: Transaction;
        commitment: { id: string; status: string; paid_transaction_id: string | null };
        plannedItem: PlannedItem;
      }>(env, `/api/planned/${plan.id}/commitments/${commId}/realize`, {
        method: 'POST',
        body: JSON.stringify({
          account_id: wallet.id,
          amount: 360000,
          occurred_at: '2027-01-09',
        }),
      });
      expect(realized.status).toBe(201);
      expect(realized.data.transaction.planned_item_id).toBe(plan.id);
      expect(realized.data.commitment.status).toBe('paid');
      expect(realized.data.commitment.paid_transaction_id).toBe(realized.data.transaction.id);
      expect(realized.data.plannedItem.status).toBe('planned');

      // Double-realize returns 409 Conflict
      const dupRealize = await apiJson(env, `/api/planned/${plan.id}/commitments/${commId}/realize`, {
        method: 'POST',
        body: JSON.stringify({ account_id: wallet.id }),
      });
      expect(dupRealize.status).toBe(409);

      // Deleting the paid transaction automatically reopens commitment to pending
      const delTx = await apiJson(env, `/api/transactions/${realized.data.transaction.id}`, {
        method: 'DELETE',
      });
      expect(delTx.status).toBe(200);
      const listAfterDel = await apiJson<{
        commitments: Array<{ id: string; status: string; paid_transaction_id: string | null }>;
      }>(env, `/api/planned/${plan.id}/commitments`);
      expect(listAfterDel.data.commitments[0].status).toBe('pending');
      expect(listAfterDel.data.commitments[0].paid_transaction_id).toBeNull();
    });

    it('supports authenticated POST /api/alerts/cards/run dryRun and Cloudflare Worker scheduled() trigger', async () => {
      const unauth = await app.request('/api/alerts/cards/run', { method: 'POST' }, env);
      expect(unauth.status).toBe(401);

      const card = (
        await apiJson<{ account: AccountWithBalance }>(env, '/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Mastercard ARS',
            type: 'credit_card',
            currency: 'ARS',
            due_day: 12,
          }),
        })
      ).data.account;

      await apiJson(env, '/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'expense',
          amount: 75000,
          account_id: card.id,
          category_id: 'compras',
          description: 'Teclado',
          occurred_at: '2026-11-20',
          statement_month: '2026-12',
        }),
      });

      const badDate = await apiJson(env, '/api/alerts/cards/run', {
        method: 'POST',
        body: JSON.stringify({ today: '2026-02-30' }),
      });
      expect(badDate.status).toBe(400);

      const dryRes = await apiJson<{
        sentCount: number;
        skipped?: string;
        alerts: Array<{ account_id: string; level: string }>;
        previewHtml?: string;
      }>(env, '/api/alerts/cards/run', {
        method: 'POST',
        body: JSON.stringify({ dryRun: true, today: '2026-12-10' }),
      });
      expect(dryRes.status).toBe(200);
      expect(dryRes.data.skipped).toBe('dry_run');
      expect(dryRes.data.sentCount).toBe(0);
      expect(dryRes.data.alerts).toHaveLength(1);
      expect(dryRes.data.alerts[0].level).toBe('upcoming');
      expect(dryRes.data.previewHtml).toContain('Mastercard ARS');

      // Exercise module worker scheduled() handler cleanly
      const { ctx, waitAll } = makeExecutionCtx();
      await worker.scheduled(
        { scheduledTime: Date.now(), cron: '0 12 * * *', noRetry() {} } as ScheduledController,
        makeEnv(db, { ALLOWED_TELEGRAM_USER_ID: '' }),
        ctx
      );
      await waitAll();
    });
  });
});
