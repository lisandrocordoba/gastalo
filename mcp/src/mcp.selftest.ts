import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { GastiApiClient } from './client.js';
import { createGastiMcpServer } from './server.js';
import type { BootstrapResponse } from './types.js';

function makeMockBootstrap(): BootstrapResponse {
  return {
    month: '2026-12',
    from: '2026-12-01',
    to: '2026-12-31',
    basis: 'cash',
    statementMonth: '2026-12',
    today: '2026-12-22',
    timezone: 'America/Argentina/Buenos_Aires',
    accounts: [
      {
        id: 'wallet_ars',
        name: 'Billetera ARS',
        type: 'wallet',
        currency: 'ARS',
        initial_balance: 500000,
        balance: 450000,
        color: '#22C55E',
        is_default: 1,
      },
      {
        id: 'savings_ars',
        name: 'Reservas ARS',
        type: 'savings',
        currency: 'ARS',
        initial_balance: 150000,
        balance: 150000,
        color: '#0EA5E9',
        is_default: 0,
      },
      {
        id: 'card_ars',
        name: 'Tarjeta ARS',
        type: 'credit_card',
        currency: 'ARS',
        initial_balance: 0,
        balance: -80000,
        color: '#18181B',
        is_default: 0,
        closing_day: 25,
        due_day: 10,
      },
    ],
    categories: [
      { id: 'comida', name: 'Comida', icon: '🍽️', type: 'expense', color: '#F59E0B' },
      { id: 'sueldo', name: 'Sueldo', icon: '💼', type: 'income', color: '#10B981' },
      { id: 'viajes', name: 'Viajes', icon: '✈️', type: 'expense', color: '#3B82F6' },
    ],
    tags: [{ id: 'vacaciones', name: 'Vacaciones', color: '#3B82F6' }],
    summary: {
      income: 900000,
      expense: 210000,
      expense_total_ars: 210000,
      net: 690000,
      net_total_ars: 690000,
      usd_expense: 0,
      brl_expense: 0,
      investment_ars: 0,
      investment_usd: 0,
      card_purchases_ars: 80000,
      card_purchases_usd: 0,
      third_party_pending: 15000,
      third_party_by_person: [{ name: 'Persona A', lent: 15000, repaid: 0, pending: 15000 }],
      by_category: [{ category_id: 'comida', name: 'Comida', total: 120000 }],
      by_tag: [],
    },
    transactions: [],
    recurringItems: [
      {
        id: 'rec_salary',
        name: 'Sueldo',
        type: 'income',
        amount: 1000000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        category_id: 'sueldo',
        day_of_month: 30,
        start_month: '2026-12',
        active: 1,
      },
      {
        id: 'rec_net',
        name: 'Internet',
        type: 'expense',
        amount: 35000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        category_id: null,
        day_of_month: 10,
        start_month: '2027-01',
        active: 1,
      },
    ],
    plannedItems: [
      {
        id: 'plan_trip',
        name: 'Viaje Verano',
        type: 'expense',
        amount: 500000,
        currency: 'ARS',
        target_month: '2027-01',
        target_date: '2027-01-15',
        account_id: null,
        category_id: 'viajes',
        enabled: 1,
        status: 'planned',
        notes: null,
        created_at: '2026-12-01T00:00:00Z',
      },
    ],
    plannerContext: {
      upcoming_card_statements: [
        {
          account_id: 'card_ars',
          account_name: 'Tarjeta ARS',
          currency: 'ARS',
          statement_month: '2027-01',
          due_date: '2027-01-10',
          is_overdue: false,
          total_due: 80000,
          own_total: 80000,
          third_party_total: 0,
          remaining_due: 80000,
          unposted_recurring_total: 0,
          status: 'pending',
          one_pay_count: 1,
          installment_count: 0,
          unposted_recurring_count: 0,
          items_preview: ['Compra prueba'],
        },
      ],
      posted_current_month_recurring_ids: [],
      planned_linked_totals: {},
      planned_commitments: [],
      suggested_living_estimate_ars: 200000,
      suggested_living_months_count: 3,
      current_month_variable_spent_ars: 50000,
      third_party_pending_ars: 15000,
    },
    plannerSettings: {
      living_estimate_enabled: false,
      living_estimate_ars: null,
    },
    cardStatements: [],
    overdueStatements: [],
    fx: { source_label: 'MEP', usd_to_ars: 1200, brl_to_ars: 220 },
  };
}

interface RecordedCall {
  method: string;
  path: string;
  body: unknown;
  auth: string | null;
}

function makeMockFetch(recorded: RecordedCall[]): typeof fetch {
  const boot = makeMockBootstrap();
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(rawUrl);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const headers = new Headers(init?.headers);
    recorded.push({
      method,
      path: `${url.pathname}${url.search}`,
      body,
      auth: headers.get('Authorization'),
    });

    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });

    if (method === 'GET' && url.pathname === '/api/health') {
      return json({ ok: true, env: 'staging' });
    }
    if (method === 'GET' && url.pathname === '/api/bootstrap') {
      return json(boot);
    }
    if (method === 'GET' && url.pathname === '/api/accounts') {
      return json({ accounts: boot.accounts });
    }
    if (method === 'GET' && url.pathname === '/api/categories') {
      return json({ categories: boot.categories });
    }
    if (method === 'GET' && url.pathname === '/api/planned') {
      return json({ plannedItems: boot.plannedItems });
    }
    if (method === 'GET' && url.pathname === '/api/recurring') {
      return json({ recurringItems: boot.recurringItems });
    }
    if (method === 'GET' && url.pathname === '/api/transactions') {
      return json({
        transactions: [
          {
            id: 'tx_1',
            type: 'expense',
            amount: 12000,
            currency: 'ARS',
            account_id: 'wallet_ars',
            to_account_id: null,
            category_id: 'comida',
            description: 'Almuerzo',
            occurred_at: '2026-12-20',
            source: 'web',
            installments_total: null,
            first_installment_month: null,
            statement_month: null,
            third_party_name: null,
            linked_group_id: null,
            tags: [],
            created_at: '2026-12-20T12:00:00Z',
          },
        ],
      });
    }
    if (method === 'POST' && url.pathname === '/api/transactions') {
      return json({ transaction: { id: 'tx_new', ...body } }, 201);
    }
    if (method === 'POST' && url.pathname === '/api/transactions/shared') {
      return json({ ownTransaction: { id: 'tx_own' }, thirdPartyTransaction: { id: 'tx_tp' } }, 201);
    }
    if (method === 'POST' && url.pathname === '/api/cards/card_ars/pay-statement') {
      return json(
        {
          transfer: { id: 'pay_1', ...body },
          feesTx: null,
          accounts: [
            { ...boot.accounts[0], balance: 370000 },
            boot.accounts[1],
            { ...boot.accounts[2], balance: 0 },
          ],
          cardStatements: [
            {
              account_id: 'card_ars',
              account_name: 'Tarjeta ARS',
              currency: 'ARS',
              card_debt: 0,
              statement_month: '2027-01',
              due_day: 10,
              due_date: '2027-01-10',
              is_overdue: false,
              total_due: 80000,
              own_total: 80000,
              third_party_total: 0,
              status: 'paid',
              paid_amount: 80000,
              remaining_due: 0,
              items: [],
              recurring_items: [],
            },
          ],
        },
        201
      );
    }
    if (method === 'POST' && url.pathname === '/api/accounts/wallet_ars/reconcile') {
      return json({
        adjustment: { id: 'adj_1', amount: 5000, description: 'Conciliación' },
        accounts: [{ ...boot.accounts[0], balance: 455000 }, boot.accounts[1], boot.accounts[2]],
      });
    }
    if (method === 'PUT' && url.pathname === '/api/settings/planner') {
      return json({
        plannerSettings: {
          living_estimate_enabled: Boolean((body as { living_estimate_enabled?: boolean })?.living_estimate_enabled),
          living_estimate_ars: (body as { living_estimate_ars?: number | null })?.living_estimate_ars ?? null,
        },
      });
    }
    if (method === 'POST' && url.pathname === '/api/planned/plan_trip/commitments') {
      return json({ commitment: { id: 'comm_1', status: 'pending', ...body } }, 201);
    }
    if (method === 'POST' && url.pathname === '/api/alerts/cards/run') {
      return json({
        today: (body as { today?: string })?.today ?? '2026-12-22',
        sentCount: (body as { dryRun?: boolean })?.dryRun ? 0 : 1,
        skipped: (body as { dryRun?: boolean })?.dryRun ? 'dry_run' : undefined,
        alerts: [],
      });
    }
    return json({ error: `Not mocked: ${method} ${url.pathname}` }, 404);
  }) as typeof fetch;
}

async function connectPair(readOnly: boolean) {
  const recorded: RecordedCall[] = [];
  const clientApi = new GastiApiClient({
    baseUrl: 'https://example.workers.dev',
    token: 'secret-test-token',
    readOnly,
    fetchImpl: makeMockFetch(recorded),
  });
  const server = createGastiMcpServer(clientApi);
  const mcpClient = new Client({ name: 'test-client', version: '1.0.0' });
  const [cTransport, sTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(sTransport), mcpClient.connect(cTransport)]);
  return { mcpClient, server, recorded };
}

test('exposes all 13 tools in read-write mode and enforces read-only tool gating', async () => {
  const rw = await connectPair(false);
  const rwTools = await rw.mcpClient.listTools();
  assert.equal(rwTools.tools.length, 13);
  assert.ok(rwTools.tools.some((t) => t.name === 'gasti_create_transaction'));
  assert.ok(rwTools.tools.some((t) => t.name === 'gasti_manage_planned'));
  assert.ok(rwTools.tools.some((t) => t.name === 'gasti_update_planner_settings'));

  const ro = await connectPair(true);
  const roTools = await ro.mcpClient.listTools();
  assert.equal(roTools.tools.length, 5);
  assert.ok(!roTools.tools.some((t) => t.name === 'gasti_create_transaction'));
  assert.ok(!roTools.tools.some((t) => t.name === 'gasti_update_planner_settings'));

  // Calling preview_card_alerts with send=true in read-only mode returns structured error
  const blockedSend = await ro.mcpClient.callTool({
    name: 'gasti_preview_card_alerts',
    arguments: { send: true },
  });
  assert.equal(blockedSend.isError, true);
  assert.match(String((blockedSend.content as Array<{ text: string }>)[0].text), /GASTI_READ_ONLY/);
});

test('supports overview, name-to-ID resolution, liquidity simulation presets, writes, resources and prompts', async () => {
  const { mcpClient, recorded } = await connectPair(false);

  // 1. Overview
  const ovRes = await mcpClient.callTool({
    name: 'gasti_get_overview',
    arguments: { month: '2026-12' },
  });
  assert.notEqual(ovRes.isError, true);
  const ov = JSON.parse((ovRes.content as Array<{ text: string }>)[0].text);
  assert.equal(ov.env, 'staging');
  assert.equal(ov.summary.income_ars, 900000);
  assert.equal(recorded[0].auth, 'Bearer secret-test-token');

  // 2. List transactions resolving account & category by human name
  const txRes = await mcpClient.callTool({
    name: 'gasti_list_transactions',
    arguments: { account: 'billetera ars', category: 'Comida' },
  });
  assert.notEqual(txRes.isError, true);
  const txPayload = JSON.parse((txRes.content as Array<{ text: string }>)[0].text);
  assert.equal(txPayload.count, 1);
  assert.equal(txPayload.transactions[0].account_name, 'Billetera ARS');

  // 3. Liquidity simulation: default ARS vs savings_only conservative preset
  const simRes = await mcpClient.callTool({
    name: 'gasti_simulate_liquidity',
    arguments: { horizon_months: 3, preset: 'savings_only', include_recurring_incomes: false },
  });
  assert.notEqual(simRes.isError, true);
  const sim = JSON.parse((simRes.content as Array<{ text: string }>)[0].text);
  assert.equal(sim.base_liquidity_ars, 150000);
  assert.deepEqual(sim.selected_account_ids, ['savings_ars']);
  assert.equal(sim.has_cash_dip, true);

  // 4. Create transaction resolving account, category & plan by name
  const createRes = await mcpClient.callTool({
    name: 'gasti_create_transaction',
    arguments: {
      type: 'expense',
      amount: 45000,
      account: 'Billetera ARS',
      category: 'Viajes',
      planned_item: 'Viaje Verano',
      description: 'Traslado aeropuerto',
      occurred_at: '2026-12-22',
    },
  });
  assert.notEqual(createRes.isError, true);
  const postTxCall = recorded.find((r) => r.method === 'POST' && r.path === '/api/transactions');
  assert.ok(postTxCall);
  assert.equal((postTxCall.body as Record<string, unknown>).account_id, 'wallet_ars');
  assert.equal((postTxCall.body as Record<string, unknown>).category_id, 'viajes');
  assert.equal((postTxCall.body as Record<string, unknown>).planned_item_id, 'plan_trip');

  // 5. Add commitment inside plan by name
  const commRes = await mcpClient.callTool({
    name: 'gasti_manage_planned',
    arguments: {
      action: 'add_commitment',
      plan: 'Viaje Verano',
      commitment_label: 'Hotel TC prestada',
      amount: 120000,
      due_date: '2027-01-09',
    },
  });
  assert.notEqual(commRes.isError, true);

  // 6. Pay card statement by card & wallet names (compact payload)
  const payRes = await mcpClient.callTool({
    name: 'gasti_pay_card_statement',
    arguments: {
      card: 'Tarjeta ARS',
      from_account: 'Billetera ARS',
      statement_month: '2027-01',
      amount: 80000,
    },
  });
  assert.notEqual(payRes.isError, true);
  const payPayload = JSON.parse((payRes.content as Array<{ text: string }>)[0].text);
  assert.equal(payPayload.transfer.id, 'pay_1');
  assert.equal(payPayload.updated_card.balance, 0);
  assert.equal(payPayload.updated_statement.status, 'paid');
  assert.equal(payPayload.accounts, undefined);

  // 6b. Reconcile account (compact payload)
  const recRes = await mcpClient.callTool({
    name: 'gasti_reconcile_account',
    arguments: { account: 'Billetera ARS', real_balance: 455000 },
  });
  assert.notEqual(recRes.isError, true);
  const recPayload = JSON.parse((recRes.content as Array<{ text: string }>)[0].text);
  assert.equal(recPayload.adjustment.id, 'adj_1');
  assert.equal(recPayload.updated_account.balance, 455000);
  assert.equal(recPayload.accounts, undefined);

  // 6c. Update planner settings
  const psRes = await mcpClient.callTool({
    name: 'gasti_update_planner_settings',
    arguments: { living_estimate_enabled: true, living_estimate_ars: 250000 },
  });
  assert.notEqual(psRes.isError, true);
  const psPayload = JSON.parse((psRes.content as Array<{ text: string }>)[0].text);
  assert.equal(psPayload.planner_settings.living_estimate_enabled, true);
  assert.equal(psPayload.planner_settings.living_estimate_ars, 250000);

  // 7. Resources & Prompt
  const resources = await mcpClient.listResources();
  assert.equal(resources.resources.length, 2);
  const catalogRes = await mcpClient.readResource({ uri: 'gasti://catalog' });
  assert.match((catalogRes.contents[0] as { text: string }).text, /Viaje Verano/);

  const prompts = await mcpClient.listPrompts();
  assert.equal(prompts.prompts.length, 1);
  const prompt = await mcpClient.getPrompt({
    name: 'audit_monthly_finances',
    arguments: { month: '2026-12' },
  });
  const promptContent = prompt.messages[0].content;
  assert.equal(promptContent.type, 'text');
  assert.match(promptContent.text, /2026-12/);
});
