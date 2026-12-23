import { describe, expect, it } from 'vitest';
import { isAuthorizedRequest, timingSafeEqual, verifyTelegramInitData } from '../src/auth';
import {
  computeAccountBalances,
  computeCardStatements,
  computeFutureProjection,
  computeMonthlyHistory,
  computeOverdueCardAlerts,
  computePeriodMetrics,
  computeSavingsBalance,
  computeThirdPartyBalances,
  effectiveTransactionDate,
  getTransactionsByIds,
  listTransactions,
  pickDefaultLiquidAccount,
} from '../src/db';
import {
  resolveBatchOccurredAt,
  sanitizeBatchExtraction,
  sanitizeParsedIntent,
  sumBatchItemsExact,
} from '../src/gemini';
import {
  cardAlertKey,
  computeCardDueNotifications,
  diffCalendarDays,
  filterUnsentCardDueAlerts,
  formatCardDueOverviewHtml,
  formatProactiveCardDueAlertHtml,
  mergeSentCardDueAlerts,
} from '../src/cardAlerts';
import { computeLiquidityPlan, computePlannerContext } from '../src/planner';
import { computeLiquidityPlan as webComputeLiquidityPlan } from '../web/src/utils/liquidityPlanner';
import type {
  Account,
  Category,
  PlannedItem,
  PlannerContext,
  RecurringItem,
  Tag,
  Transaction,
} from '../src/types';
import {
  addMonths,
  arrayBufferToBase64,
  defaultCardStatementMonth,
  defaultColorForAccountType,
  formatCurrency,
  getMonthDateRange,
  isSupportedCurrency,
  isValidIsoDate,
  isValidYearMonth,
  monthDiff,
  normalizeCurrency,
  previousMonths,
  shortId,
  slugifyId,
  slugifyTag,
} from '../src/utils';

describe('utils', () => {
  it('shortId generates 12-char hex strings', () => {
    const id = shortId();
    expect(id).toMatch(/^[0-9a-f]{12}$/);
  });

  it('arrayBufferToBase64 encodes binary buffers cleanly', () => {
    const bytes = new Uint8Array([72, 111, 108, 97]); // "Hola"
    expect(arrayBufferToBase64(bytes.buffer)).toBe('SG9sYQ==');
  });

  it('formatCurrency formats ARS, USD, BRL and normalizes -0 / non-finite values', () => {
    expect(formatCurrency(12500, 'ARS')).toBe('$ 12.500');
    expect(formatCurrency(-3500.5, 'ARS')).toBe('-$ 3.500,50');
    expect(formatCurrency(50, 'USD')).toBe('US$ 50');
    expect(formatCurrency(120.75, 'BRL')).toBe('R$ 120,75');
    expect(formatCurrency(-0.001, 'ARS')).toBe('$ 0');
    expect(formatCurrency(-0.004, 'USD')).toBe('US$ 0');
    expect(formatCurrency(-0, 'BRL')).toBe('R$ 0');
    expect(formatCurrency(Number.NaN, 'ARS')).toBe('$ 0');
    expect(formatCurrency(Number.POSITIVE_INFINITY, 'USD')).toBe('US$ 0');
  });

  it('validates ISO dates, year-months, and supported currencies strictly', () => {
    expect(isValidIsoDate('2026-11-26')).toBe(true);
    expect(isValidIsoDate('2024-02-29')).toBe(true);
    expect(isValidIsoDate('2025-02-29')).toBe(false);
    expect(isValidIsoDate('2026-02-31')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
    expect(isValidIsoDate('2026-00-10')).toBe(false);

    expect(isValidYearMonth('2026-01')).toBe(true);
    expect(isValidYearMonth('2026-12')).toBe(true);
    expect(isValidYearMonth('2026-13')).toBe(false);
    expect(isValidYearMonth('2026-00')).toBe(false);
    expect(isValidYearMonth('26-11')).toBe(false);

    expect(isSupportedCurrency('ARS')).toBe(true);
    expect(isSupportedCurrency('USD')).toBe(true);
    expect(isSupportedCurrency('BRL')).toBe(true);
    expect(isSupportedCurrency('EUR')).toBe(false);

    expect(normalizeCurrency(' brl ')).toBe('BRL');
    expect(normalizeCurrency('EUR')).toBeNull();
    expect(normalizeCurrency('EUR', 'ARS')).toBeNull();
    expect(normalizeCurrency(undefined, 'ARS')).toBe('ARS');
  });

  it('getMonthDateRange, addMonths, monthDiff and previousMonths handle month boundaries', () => {
    expect(getMonthDateRange('2026-02')).toEqual({ start: '2026-02-01', end: '2026-02-28' });
    expect(addMonths('2026-11', 2)).toBe('2027-01');
    expect(addMonths('2026-01', -1)).toBe('2025-12');
    expect(monthDiff('2026-11', '2027-02')).toBe(3);
    expect(previousMonths('2026-02', 4)).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
  });

  it('slugifyTag normalizes accents, hashtags, spaces, and caps length at 32 chars', () => {
    expect(slugifyTag('#Hormiga')).toBe('hormiga');
    expect(slugifyTag('Vacaciones Año Nuevo')).toBe('vacaciones_ano_nuevo');
    const longTag = slugifyTag('vacaciones_verano_brasil_florianopolis_2027');
    expect(longTag.length).toBeLessThanOrEqual(32);
    expect(longTag).toBe('vacaciones_verano_brasil_florian');
    expect(slugifyTag('a'.repeat(31) + '_extra')).toBe('a'.repeat(31));
  });

  it('slugifyId and defaultColorForAccountType build agnostic account identifiers and colors', () => {
    expect(slugifyId('Banco Galicia (Sueldo)')).toBe('banco_galicia_sueldo');
    expect(slugifyId('Visa Crédito #1')).toBe('visa_credito_1');
    expect(defaultColorForAccountType('wallet')).toBe('#009EE3');
    expect(defaultColorForAccountType('savings')).toBe('#0EA5E9');
    expect(defaultColorForAccountType('cash')).toBe('#22C55E');
    expect(defaultColorForAccountType('credit_card')).toBe('#18181B');
  });

  it('defaultCardStatementMonth resolves statement month based on closing_day and month-end clamping', () => {
    // closing_day: 27 -> before/on 27 goes to M+1, after 27 goes to M+2
    expect(defaultCardStatementMonth('2026-10-15', 27)).toBe('2026-11');
    expect(defaultCardStatementMonth('2026-10-27', 27)).toBe('2026-11');
    expect(defaultCardStatementMonth('2026-10-28', 27)).toBe('2026-12');
    expect(defaultCardStatementMonth('2026-12-30', 27)).toBe('2027-02');

    // February & 30-day month clamping
    expect(defaultCardStatementMonth('2026-02-28', 31)).toBe('2026-03');
    expect(defaultCardStatementMonth('2026-02-28', 25)).toBe('2026-04');
    expect(defaultCardStatementMonth('2026-04-30', 31)).toBe('2026-05');
    expect(defaultCardStatementMonth('2026-04-30', 28)).toBe('2026-06');

    // Null/invalid fallback defaults to M+1
    expect(defaultCardStatementMonth('2026-10-30', null)).toBe('2026-11');
    expect(defaultCardStatementMonth('2026-10-30', undefined)).toBe('2026-11');
    expect(defaultCardStatementMonth('2026-10-30', 0)).toBe('2026-11');
  });
});

describe('agnostic account selection and savings aggregation', () => {
  it('picks default liquid account by currency and aggregates savings balances', () => {
    const customAccounts = [
      { id: 'visa', name: 'Visa', type: 'credit_card' as const, currency: 'ARS', initial_balance: 0, color: '#18181B', is_default: 0, created_at: '2026-01-01', balance: -50000 },
      { id: 'galicia', name: 'Galicia', type: 'wallet' as const, currency: 'ARS', initial_balance: 0, color: '#009EE3', is_default: 1, created_at: '2026-01-01', balance: 200000 },
      { id: 'ahorro_ars', name: 'Reserva ARS', type: 'savings' as const, currency: 'ARS', initial_balance: 0, color: '#0EA5E9', is_default: 0, created_at: '2026-01-01', balance: 60000 },
      { id: 'frasco_ars', name: 'Frasco Viaje', type: 'savings' as const, currency: 'ARS', initial_balance: 0, color: '#0EA5E9', is_default: 0, created_at: '2026-01-01', balance: 25000 },
      { id: 'ahorro_usd', name: 'Caja USD', type: 'savings' as const, currency: 'USD', initial_balance: 0, color: '#0EA5E9', is_default: 0, created_at: '2026-01-01', balance: 500 },
    ];

    expect(pickDefaultLiquidAccount(customAccounts, 'ARS')?.id).toBe('galicia');
    expect(pickDefaultLiquidAccount(customAccounts, 'USD')?.id).toBe('ahorro_usd');
    expect(pickDefaultLiquidAccount([customAccounts[0]])).toBeNull();
    expect(computeSavingsBalance(customAccounts, 'ARS')).toBe(85000);
    expect(computeSavingsBalance(customAccounts, 'USD')).toBe(500);
  });
});

describe('double-entry accounting v2 balances', () => {
  const accounts: Account[] = [
    { id: 'wallet_main', name: 'Billetera', type: 'wallet', currency: 'ARS', initial_balance: 100000, color: '#009EE3', is_default: 1, created_at: '2026-01-01' },
    { id: 'savings_main', name: 'Reservas', type: 'savings', currency: 'ARS', initial_balance: 50000, color: '#0EA5E9', is_default: 0, created_at: '2026-01-01' },
    { id: 'card_ars', name: 'Tarjeta Crédito', type: 'credit_card', currency: 'ARS', initial_balance: 0, color: '#18181B', is_default: 0, created_at: '2026-01-01' },
    { id: 'cash', name: 'Efectivo', type: 'cash', currency: 'ARS', initial_balance: 10000, color: '#22C55E', is_default: 0, created_at: '2026-01-01' },
  ];

  it('handles negative credit card balance, card payment transfer, and savings transfer', () => {
    const txs = [
      { type: 'income' as const, amount: 1000000, account_id: 'wallet_main', to_account_id: null },
      { type: 'expense' as const, amount: 150000, account_id: 'card_ars', to_account_id: null },
      { type: 'expense' as const, amount: 4000, account_id: 'cash', to_account_id: null },
      { type: 'transfer' as const, amount: 300000, account_id: 'wallet_main', to_account_id: 'savings_main' },
      { type: 'transfer' as const, amount: 150000, account_id: 'wallet_main', to_account_id: 'card_ars' },
    ];

    const result = computeAccountBalances(accounts, txs);
    const byId = Object.fromEntries(result.map((a) => [a.id, a.balance]));

    expect(byId.wallet_main).toBe(650000);
    expect(byId.savings_main).toBe(350000);
    expect(byId.card_ars).toBe(0);
    expect(byId.cash).toBe(6000);
  });

  it('handles investment, third-party split in installments, repayment to savings, and adjustments', () => {
    const txs = [
      { type: 'expense' as const, amount: 22000, account_id: 'card_ars', to_account_id: null, third_party_name: null },
      { type: 'third_party' as const, amount: 22000, account_id: 'card_ars', to_account_id: null, third_party_name: 'Ana' },
      { type: 'third_party_repayment' as const, amount: 22000, account_id: 'wallet_main', to_account_id: null, third_party_name: 'Ana' },
      { type: 'transfer' as const, amount: 22000, account_id: 'wallet_main', to_account_id: 'savings_main', third_party_name: null },
      { type: 'investment' as const, amount: 80000, account_id: 'wallet_main', to_account_id: null, third_party_name: null },
      { type: 'adjustment' as const, amount: -1500, account_id: 'cash', to_account_id: null, third_party_name: null },
      { type: 'adjustment' as const, amount: 500, account_id: 'cash', to_account_id: null, third_party_name: null },
    ];

    const balances = Object.fromEntries(
      computeAccountBalances(accounts, txs).map((a) => [a.id, a.balance])
    );
    expect(balances.card_ars).toBe(-44000);
    expect(balances.wallet_main).toBe(20000);
    expect(balances.savings_main).toBe(72000);
    expect(balances.cash).toBe(9000);

    const tp = computeThirdPartyBalances(txs);
    expect(tp.total_pending).toBe(0);
    expect(tp.by_person).toEqual([]);
  });

  it('tracks remaining third-party balances when partially repaid', () => {
    const tp = computeThirdPartyBalances([
      { type: 'third_party', amount: 109341, third_party_name: 'Luis' },
      { type: 'third_party_repayment', amount: 109000, third_party_name: 'luis' },
      { type: 'third_party', amount: 15000, third_party_name: 'Sofía' },
    ]);
    expect(tp.total_pending).toBe(15341);
    expect(tp.by_person).toEqual([
      { person: 'Sofía', pending: 15000 },
      { person: 'Luis', pending: 341 },
    ]);
  });
});

describe('future projection (installments + recurring vs savings)', () => {
  it('projects overlapping installments and active recurring expenses against savings balance', () => {
    const txs = [
      {
        id: 't1',
        type: 'expense' as const,
        amount: 22000,
        currency: 'ARS',
        account_id: 'card_ars',
        description: 'Regalo (mi parte)',
        installments_total: 3,
        first_installment_month: '2026-12',
        third_party_name: null,
      },
      {
        id: 't2',
        type: 'third_party' as const,
        amount: 22000,
        currency: 'ARS',
        account_id: 'card_ars',
        description: 'Regalo (parte Ana)',
        installments_total: 3,
        first_installment_month: '2026-12',
        third_party_name: 'Ana',
      },
      {
        id: 't3',
        type: 'expense' as const,
        amount: 60000,
        currency: 'ARS',
        account_id: 'card_ars',
        description: 'Auriculares',
        installments_total: 2,
        first_installment_month: '2026-12',
        third_party_name: null,
      },
    ];

    const recurring: RecurringItem[] = [
      {
        id: 'r1',
        name: 'Plan móvil',
        type: 'expense',
        amount: 12000,
        currency: 'ARS',
        account_id: 'wallet_main',
        category_id: 'suscripciones',
        day_of_month: 5,
        start_month: null,
        active: 1,
        created_at: '2026-01-01',
      },
      {
        id: 'r2',
        name: 'Pausado',
        type: 'expense',
        amount: 50000,
        currency: 'ARS',
        account_id: 'wallet_main',
        category_id: 'otros',
        day_of_month: 10,
        start_month: null,
        active: 0,
        created_at: '2026-01-01',
      },
      {
        id: 'r_future_ars',
        name: 'Seguro hogar',
        type: 'expense',
        amount: 10000,
        currency: 'ARS',
        account_id: 'wallet_main',
        category_id: 'servicios',
        day_of_month: 15,
        start_month: '2027-01',
        active: 1,
        created_at: '2026-12-01',
      },
      {
        id: 'r_usd',
        name: 'Suscripción USD',
        type: 'expense',
        amount: 5,
        currency: 'USD',
        account_id: 'card_ars',
        category_id: 'suscripciones',
        day_of_month: null,
        start_month: '2026-12',
        active: 1,
        created_at: '2026-12-01',
      },
    ];

    const proj = computeFutureProjection(txs, recurring, 60000, '2026-12', 3);
    expect(proj.months.map((m) => m.month)).toEqual(['2026-12', '2027-01', '2027-02']);
    expect(proj.months[0].installments_total_amount).toBe(44666.66);
    expect(proj.months[0].recurring_total_amount).toBe(12000);
    expect(proj.months[0].recurring_usd_total_amount).toBe(5);
    expect(proj.months[0].total_committed).toBe(56666.66);
    expect(proj.next_month_coverage_delta).toBe(3333.34);
    expect(proj.months[1].recurring_total_amount).toBe(22000);
    expect(proj.months[2].installments_total_amount).toBe(14666.66);
    expect(proj.months[2].recurring_total_amount).toBe(22000);
    expect(proj.months[2].recurring_usd_total_amount).toBe(5);
    expect(proj.months[2].total_committed).toBe(36666.66);
  });
});

describe('agnostic gemini intent sanitization', () => {
  const accounts = [
    { id: 'galicia', type: 'wallet' as const, currency: 'ARS', is_default: 1 },
    { id: 'ahorro', type: 'savings' as const, currency: 'ARS', is_default: 0 },
    { id: 'efectivo', type: 'cash' as const, currency: 'ARS', is_default: 0 },
    { id: 'visa_ars', type: 'credit_card' as const, currency: 'ARS', is_default: 0 },
    { id: 'visa_usd', type: 'credit_card' as const, currency: 'USD', is_default: 0 },
  ];
  const categories = [
    { id: 'supermercado', type: 'expense' as const },
    { id: 'kiosco', type: 'expense' as const },
    { id: 'regalos', type: 'expense' as const },
    { id: 'otros', type: 'expense' as const },
    { id: 'otros_ingresos', type: 'income' as const },
  ];

  it('normalizes tags, investment category nulling, and next-month installment default on cards', () => {
    const out = sanitizeParsedIntent(
      {
        intent: 'record',
        transactions: [
          {
            type: 'investment',
            amount: 150000,
            currency: 'ARS',
            account_id: 'galicia',
            category_id: 'otros',
            description: 'Compra BTC',
            occurred_at: '2026-11-25',
            tags: ['#BTC', 'Ahorro'],
          },
          {
            type: 'expense',
            amount: 44000,
            currency: 'ARS',
            account_id: 'visa_ars',
            category_id: 'regalos',
            description: 'Regalo',
            occurred_at: '2026-11-25',
            tags: ['#Familia', 'familia'],
            installments_total: 3,
            third_party_name: 'Alex',
            shared_third_party_amount: 22000,
          },
        ],
      },
      { accounts, categories, today: '2026-11-25' }
    );

    expect(out.intent).toBe('record');
    expect(out.transactions).toHaveLength(2);
    expect(out.transactions[0].category_id).toBeNull();
    expect(out.transactions[0].tags).toEqual(['btc', 'ahorro']);

    expect(out.transactions[1].first_installment_month).toBe('2026-12');
    expect(out.transactions[1].tags).toEqual(['familia']);
    expect(out.transactions[1].shared_third_party_amount).toBe(22000);
  });

  it('routes USD card expenses to a USD credit card and falls back to is_default liquid account', () => {
    const out = sanitizeParsedIntent(
      {
        intent: 'record',
        transactions: [
          {
            type: 'expense',
            amount: 5,
            currency: 'USD',
            account_id: 'visa_ars',
            category_id: 'categoria_inexistente',
            description: 'App premium',
            occurred_at: 'bad-date',
            tags: ['#Hormiga'],
            shared_third_party_amount: 10, // invalid >= amount
            third_party_name: 'Alex',
          },
          {
            type: 'expense',
            amount: 1000,
            currency: 'ARS',
            account_id: 'cuenta_inexistente',
            category_id: 'kiosco',
            description: 'Alfajor',
            occurred_at: '2026-11-25',
            tags: [],
          },
          {
            type: 'transfer',
            amount: 20000,
            currency: 'ARS',
            account_id: 'galicia',
            to_account_id: 'galicia',
            description: 'Ahorro mensual',
            occurred_at: '2026-11-25',
            tags: [],
          },
        ],
      },
      { accounts, categories, today: '2026-11-25' }
    );

    expect(out.transactions[0].account_id).toBe('visa_usd');
    expect(out.transactions[0].category_id).toBe('otros');
    expect(out.transactions[0].occurred_at).toBe('2026-11-25');
    expect(out.transactions[0].tags).toEqual(['hormiga']);
    expect(out.transactions[0].shared_third_party_amount).toBeNull();

    expect(out.transactions[1].account_id).toBe('galicia');
    expect(out.transactions[2].to_account_id).toBe('ahorro');
    expect(out.transactions[2].statement_month).toBeNull();
  });

  it('populates statement_month automatically on card statement payment transfers via Telegram', () => {
    const out = sanitizeParsedIntent(
      {
        intent: 'record',
        transactions: [
          {
            type: 'transfer',
            amount: 120000,
            currency: 'ARS',
            account_id: 'galicia',
            to_account_id: 'visa_ars',
            description: 'Pago resumen Visa',
            occurred_at: '2026-11-10',
            tags: [],
          },
          {
            type: 'transfer',
            amount: 95000,
            currency: 'ARS',
            account_id: 'galicia',
            to_account_id: 'visa_ars',
            description: 'Pago resumen octubre',
            occurred_at: '2026-11-02',
            statement_month: '2026-10',
            tags: [],
          },
        ],
      },
      { accounts, categories, today: '2026-11-25' }
    );

    expect(out.transactions[0].statement_month).toBe('2026-11');
    expect(out.transactions[1].statement_month).toBe('2026-10');
  });

  it('returns empty transactions when accounts list is empty and sanitizes manage operations', () => {
    const emptyOut = sanitizeParsedIntent(
      {
        intent: 'record',
        transactions: [
          {
            type: 'expense',
            amount: 5000,
            currency: 'ARS',
            account_id: 'cualquiera',
            description: 'Café',
            occurred_at: '2026-11-25',
            tags: [],
          },
        ],
      },
      { accounts: [], categories, today: '2026-11-25' }
    );
    expect(emptyOut.transactions).toEqual([]);

    const manageOut = sanitizeParsedIntent(
      {
        intent: 'manage',
        operations: [
          {
            action: 'create_account',
            name: 'Visa Santander',
            account_type: 'credit_card',
            currency: 'usd',
            initial_balance: 0,
            is_default: true, // credit cards can never be default
            due_day: 10,
            closing_day: 25,
          },
          {
            action: 'create_account',
            name: 'Caja Ahorro',
            account_type: 'wallet',
            currency: 'ars',
            initial_balance: 0,
            is_default: false,
            due_day: 15, // ignored for non-card accounts
            closing_day: 20, // ignored for non-card accounts
          },
          {
            action: 'create_category',
            name: 'Gimnasio',
            icon: '🏋️',
            category_type: 'expense',
            color: '#00E676',
          },
          {
            action: 'create_tag',
            name: '#Viaje',
            color: 'invalid-color',
          },
        ],
      },
      { accounts: [], categories, today: '2026-11-25' }
    );

    expect(manageOut.intent).toBe('manage');
    expect(manageOut.operations).toEqual([
      {
        action: 'create_account',
        name: 'Visa Santander',
        account_type: 'credit_card',
        currency: 'USD',
        initial_balance: 0,
        is_default: false,
        due_day: 10,
        closing_day: 25,
      },
      {
        action: 'create_account',
        name: 'Caja Ahorro',
        account_type: 'wallet',
        currency: 'ARS',
        initial_balance: 0,
        is_default: false,
        due_day: null,
        closing_day: null,
      },
      {
        action: 'create_category',
        name: 'Gimnasio',
        icon: '🏋️',
        category_type: 'expense',
        color: '#00E676',
      },
      {
        action: 'create_tag',
        name: 'Viaje',
        color: '#71717a',
      },
    ]);
  });

  it('hardens currency alignment, BRL support, invalid transfers, calendar dates, non-card installments, and transcribed_query', () => {
    const multiCurrencyAccounts = [
      ...accounts,
      { id: 'conta_brl', type: 'wallet' as const, currency: 'BRL', is_default: 0 },
    ];

    const out = sanitizeParsedIntent(
      {
        intent: 'record',
        transcribed_query: '  ¿Cuánto gasté este mes?  ',
        transactions: [
          {
            type: 'expense',
            amount: 120,
            currency: 'BRL',
            account_id: 'galicia', // ARS wallet -> aligns to conta_brl
            category_id: 'supermercado',
            description: 'Mercado BRL',
            occurred_at: '2026-02-31', // invalid calendar date -> fallback to today
            tags: [],
          },
          {
            type: 'expense',
            amount: 5000,
            currency: 'ARS',
            account_id: 'galicia', // non-card -> installments stripped
            category_id: 'compras',
            description: 'Compra débito',
            occurred_at: '2026-11-25',
            installments_total: 3,
            first_installment_month: '2026-13',
            budget_month: '2026-00',
            tags: [],
          },
          {
            type: 'expense',
            amount: 50,
            currency: 'USD',
            account_id: 'galicia', // USD card exists (visa_usd) -> aligns to visa_usd
            category_id: 'otros',
            description: 'Suscripción USD',
            occurred_at: '2026-11-25',
            tags: [],
          },
          {
            type: 'transfer',
            amount: 100,
            currency: 'BRL',
            account_id: 'conta_brl',
            to_account_id: 'galicia', // cross-currency and no second BRL account -> dropped!
            description: 'Transferencia inválida',
            occurred_at: '2026-11-25',
            tags: [],
          },
        ],
      },
      { accounts: multiCurrencyAccounts, categories, today: '2026-11-25' }
    );

    expect(out.transcribed_query).toBe('¿Cuánto gasté este mes?');
    expect(out.transactions).toHaveLength(3);

    expect(out.transactions[0].account_id).toBe('conta_brl');
    expect(out.transactions[0].currency).toBe('BRL');
    expect(out.transactions[0].occurred_at).toBe('2026-11-25');

    expect(out.transactions[1].installments_total).toBeNull();
    expect(out.transactions[1].first_installment_month).toBeNull();
    expect(out.transactions[1].budget_month).toBeNull();

    expect(out.transactions[2].account_id).toBe('visa_usd');
    expect(out.transactions[2].currency).toBe('USD');

    // Redundant same-month budget_month is normalized to null and preserves occurred_at sorting
    const sameMonthBudget = sanitizeParsedIntent(
      {
        intent: 'record',
        transactions: [
          {
            type: 'income',
            amount: 7000,
            currency: 'ARS',
            account_id: 'galicia',
            category_id: 'otros_ingresos',
            description: 'Rendimientos mensuales',
            occurred_at: '2026-11-30',
            budget_month: '2026-11',
            tags: [],
          },
        ],
      },
      { accounts, categories, today: '2026-12-03' }
    );
    expect(sameMonthBudget.transactions[0].budget_month).toBeNull();
    expect(
      effectiveTransactionDate({ occurred_at: '2026-11-30', budget_month: '2026-11' })
    ).toBe('2026-11-30');
    expect(
      effectiveTransactionDate({ occurred_at: '2026-10-30', budget_month: '2026-11' })
    ).toBe('2026-11-01');

    // When no account exists in requested currency, currency aligns to chosenAcc.currency
    const noBrlOut = sanitizeParsedIntent(
      {
        intent: 'record',
        transactions: [
          {
            type: 'expense',
            amount: 80,
            currency: 'BRL',
            account_id: 'galicia',
            description: 'Sin cuenta BRL',
            occurred_at: '2026-11-25',
            tags: [],
          },
        ],
      },
      { accounts, categories, today: '2026-11-25' }
    );
    expect(noBrlOut.transactions[0].account_id).toBe('galicia');
    expect(noBrlOut.transactions[0].currency).toBe('ARS');

    // Supports create_recurring, cross-currency transfers with to_amount, query_month, and unsupported intent
    const level1Out = sanitizeParsedIntent(
      {
        intent: 'manage',
        query_month: '2026-10',
        operations: [
          {
            action: 'create_recurring',
            name: 'Cloud AI Pro',
            recurring_type: 'expense',
            amount: 5,
            currency: 'USD',
            account_id: 'galicia', // USD card exists -> resolves to visa_usd
            category_id: 'otros',
            day_of_month: 15,
            start_month: '2026-12',
          },
          {
            action: 'create_recurring',
            name: 'Monto inválido',
            amount: 0,
            account_id: 'galicia',
          },
        ],
      },
      { accounts: multiCurrencyAccounts, categories, today: '2026-11-26' }
    );
    expect(level1Out.query_month).toBe('2026-10');
    expect(level1Out.operations).toEqual([
      {
        action: 'create_recurring',
        name: 'Cloud AI Pro',
        recurring_type: 'expense',
        amount: 5,
        currency: 'USD',
        account_id: 'visa_usd',
        category_id: 'otros',
        day_of_month: 15,
        start_month: '2026-12',
      },
    ]);

    const fxTransferOut = sanitizeParsedIntent(
      {
        intent: 'record',
        transactions: [
          {
            type: 'transfer',
            amount: 10350,
            to_amount: 6.69,
            currency: 'ARS',
            account_id: 'galicia',
            to_account_id: 'visa_usd',
            description: 'Pago resumen Tarjeta USD',
            occurred_at: '2026-11-26',
            statement_month: '2026-12',
            tags: [],
          },
        ],
      },
      { accounts: multiCurrencyAccounts, categories, today: '2026-11-26' }
    );
    expect(fxTransferOut.transactions).toHaveLength(1);
    expect(fxTransferOut.transactions[0].amount).toBe(10350);
    expect(fxTransferOut.transactions[0].to_amount).toBe(6.69);
    expect(fxTransferOut.transactions[0].to_account_id).toBe('visa_usd');
    expect(fxTransferOut.transactions[0].statement_month).toBe('2026-12');

    const unsupportedOut = sanitizeParsedIntent(
      {
        intent: 'unsupported',
        reply_text: 'Editá movimientos históricos desde Movimientos en el Dashboard.',
        transactions: [],
        operations: [],
      },
      { accounts: multiCurrencyAccounts, categories, today: '2026-11-26' }
    );
    expect(unsupportedOut.intent).toBe('unsupported');
    expect(unsupportedOut.reply_text).toContain('Movimientos');
  });
});

describe('auth verification', () => {
  it('timingSafeEqual compares strings in constant time regardless of length', async () => {
    expect(await timingSafeEqual('secret-123', 'secret-123')).toBe(true);
    expect(await timingSafeEqual('secret-123', 'secret-124')).toBe(false);
    expect(await timingSafeEqual('secret-123', 'short')).toBe(false);
    expect(await timingSafeEqual('', '')).toBe(true);
    expect(await timingSafeEqual('', 'a')).toBe(false);
  });

  it('accepts valid Bearer token and rejects wrong token', async () => {
    const env = {
      APP_ENV: 'production',
      DASHBOARD_TOKEN: 'secret-123',
      TELEGRAM_BOT_TOKEN: 'bot-token',
      ALLOWED_TELEGRAM_USER_ID: '12345',
    };

    const ok = await isAuthorizedRequest(new Headers({ Authorization: 'Bearer secret-123' }), env);
    const bad = await isAuthorizedRequest(new Headers({ Authorization: 'Bearer wrong' }), env);
    const diffLen = await isAuthorizedRequest(new Headers({ Authorization: 'Bearer s' }), env);
    expect(ok).toBe(true);
    expect(bad).toBe(false);
    expect(diffLen).toBe(false);
  });

  async function signTelegramInitData(
    fields: Record<string, string>,
    botToken: string
  ): Promise<string> {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) {
      params.set(k, v);
    }
    const pairs: string[] = [];
    params.forEach((v, k) => pairs.push(`${k}=${v}`));
    pairs.sort();
    const dataCheckString = pairs.join('\n');

    const webAppKey = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode('WebAppData'),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const secret = await crypto.subtle.sign('HMAC', webAppKey, new TextEncoder().encode(botToken));
    const hmacKey = await crypto.subtle.importKey(
      'raw',
      secret,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sig = await crypto.subtle.sign('HMAC', hmacKey, new TextEncoder().encode(dataCheckString));
    const hash = Array.from(new Uint8Array(sig))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

    params.set('hash', hash);
    return params.toString();
  }

  it('verifies valid Telegram WebApp initData HMAC-SHA256 and enforces fail-closed auth_date & allowedUserId', async () => {
    const botToken = '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11';
    const nowSec = Math.floor(Date.now() / 1000);
    const userJson = JSON.stringify({ id: 998877, first_name: 'Usuario' });

    const validInitData = await signTelegramInitData(
      {
        auth_date: String(nowSec),
        query_id: 'AAHdF6IQAAAAAN0XohDhrOrc',
        user: userJson,
      },
      botToken
    );

    expect(await verifyTelegramInitData(validInitData, botToken, '998877')).toBe(true);
    expect(await verifyTelegramInitData(validInitData, botToken, '111111')).toBe(false);
    expect(await verifyTelegramInitData(validInitData, botToken, undefined)).toBe(false);
    expect(await verifyTelegramInitData(validInitData, botToken, '')).toBe(false);
    expect(await verifyTelegramInitData(validInitData, botToken, '   ')).toBe(false);

    const missingAuthDate = await signTelegramInitData(
      {
        query_id: 'AAHdF6IQAAAAAN0XohDhrOrc',
        user: userJson,
      },
      botToken
    );
    expect(await verifyTelegramInitData(missingAuthDate, botToken, '998877')).toBe(false);

    const expiredAuthDate = await signTelegramInitData(
      {
        auth_date: String(nowSec - 86401),
        query_id: 'AAHdF6IQAAAAAN0XohDhrOrc',
        user: userJson,
      },
      botToken
    );
    expect(await verifyTelegramInitData(expiredAuthDate, botToken, '998877')).toBe(false);

    const futureAuthDate = await signTelegramInitData(
      {
        auth_date: String(nowSec + 301),
        query_id: 'AAHdF6IQAAAAAN0XohDhrOrc',
        user: userJson,
      },
      botToken
    );
    expect(await verifyTelegramInitData(futureAuthDate, botToken, '998877')).toBe(false);
  });
});

describe('credit card Opción B (cash flow on statement payment)', () => {
  const accounts: Account[] = [
    { id: 'wallet_main', name: 'Billetera', type: 'wallet', currency: 'ARS', initial_balance: 1000000, color: '#009EE3', is_default: 1, created_at: '2026-01-01' },
    { id: 'card_ars', name: 'Tarjeta Crédito', type: 'credit_card', currency: 'ARS', initial_balance: 0, color: '#18181B', is_default: 0, created_at: '2026-01-01' },
  ];
  const categories: Category[] = [
    { id: 'salud', name: 'Salud', icon: '💊', type: 'expense', color: '#26A69A' },
    { id: 'regalos', name: 'Regalos', icon: '🎁', type: 'expense', color: '#4FC3F7' },
    { id: 'otros', name: 'Otros / Trámites', icon: '📦', type: 'expense', color: '#9E9E9E' },
  ];
  const tags: Tag[] = [{ id: 'familia', name: 'familia', color: '#64DD17' }];

  const makeTx = (partial: Partial<Transaction> & Pick<Transaction, 'id' | 'type' | 'amount' | 'account_id' | 'description' | 'occurred_at'>): Transaction => ({
    currency: 'ARS',
    to_account_id: null,
    category_id: null,
    source: 'test',
    raw_input: null,
    telegram_message_id: null,
    installments_total: null,
    first_installment_month: null,
    statement_month: null,
    budget_month: null,
    third_party_name: null,
    linked_group_id: null,
    tags: [],
    created_at: '2026-01-01T00:00:00Z',
    ...partial,
  });

  it('keeps card purchase out of April cash expenses and reflects exact paid installment in May without duplication', () => {
    const txsBeforePayment: Transaction[] = [
      makeTx({
        id: 'dentist',
        type: 'expense',
        amount: 632640,
        account_id: 'card_ars',
        category_id: 'salud',
        description: 'Odontología',
        occurred_at: '2026-04-23',
        installments_total: 6,
        first_installment_month: '2026-05',
      }),
      makeTx({
        id: 'gift_own',
        type: 'expense',
        amount: 22000,
        account_id: 'card_ars',
        category_id: 'regalos',
        description: 'Regalo (mi parte)',
        occurred_at: '2026-04-25',
        installments_total: 2,
        first_installment_month: '2026-05',
        tags: ['familia'],
      }),
      makeTx({
        id: 'gift_third',
        type: 'third_party',
        amount: 22000,
        account_id: 'card_ars',
        description: 'Regalo (parte Ana)',
        occurred_at: '2026-04-25',
        installments_total: 2,
        first_installment_month: '2026-05',
        third_party_name: 'Ana',
      }),
    ];

    // April in cash mode: $0 card expenses, $654,640 own card purchases swiped, card debt is full -676,640
    const aprilCash = computePeriodMetrics(accounts, txsBeforePayment, categories, tags, {
      from: '2026-04-01',
      to: '2026-04-30',
      basis: 'cash',
      statementMonth: '2026-04',
    });
    expect(aprilCash.expense).toBe(0);
    expect(aprilCash.card_purchases).toBe(654640);
    expect(aprilCash.card_purchases_usd).toBe(0);
    expect(aprilCash.accounts.find((a) => a.id === 'wallet_main')?.balance).toBe(1000000);
    expect(aprilCash.accounts.find((a) => a.id === 'card_ars')?.balance).toBe(-676640);

    // April in accrual mode: shows own purchases (632640 + 22000 = 654640)
    const aprilAccrual = computePeriodMetrics(accounts, txsBeforePayment, categories, tags, {
      from: '2026-04-01',
      to: '2026-04-30',
      basis: 'accrual',
      statementMonth: '2026-04',
    });
    expect(aprilAccrual.expense).toBe(654640);

    // May statement before paying: pending 105440 + 11000 (own) + 11000 (Ana) = 127440
    const mayPending = computeCardStatements(accounts, txsBeforePayment, '2026-05')[0];
    expect(mayPending.status).toBe('pending');
    expect(mayPending.own_total).toBe(116440);
    expect(mayPending.third_party_total).toBe(11000);
    expect(mayPending.total_due).toBe(127440);

    // Before May 5 payment, May cash expense is still 0
    const mayBeforePay = computePeriodMetrics(accounts, txsBeforePayment, categories, tags, {
      from: '2026-05-01',
      to: '2026-05-31',
      basis: 'cash',
      statementMonth: '2026-05',
    });
    expect(mayBeforePay.expense).toBe(0);

    // User pays May statement on 2026-05-05 from liquid wallet
    const txsAfterPayment: Transaction[] = [
      ...txsBeforePayment,
      makeTx({
        id: 'pay_may',
        type: 'transfer',
        amount: 127440,
        account_id: 'wallet_main',
        to_account_id: 'card_ars',
        description: 'Pago resumen Tarjeta Crédito 2026-05',
        occurred_at: '2026-05-05',
        statement_month: '2026-05',
      }),
    ];

    const mayAfterPay = computePeriodMetrics(accounts, txsAfterPayment, categories, tags, {
      from: '2026-05-01',
      to: '2026-05-31',
      basis: 'cash',
      statementMonth: '2026-05',
    });

    // Wallet decreased by 127440, Card debt decreased by 127440 -> -549200
    expect(mayAfterPay.accounts.find((a) => a.id === 'wallet_main')?.balance).toBe(872560);
    expect(mayAfterPay.accounts.find((a) => a.id === 'card_ars')?.balance).toBe(-549200);
    // Personal cash expense equals own share only (105440 Salud + 11000 Regalos = 116440)
    expect(mayAfterPay.expense).toBe(116440);
    expect(mayAfterPay.card_purchases).toBe(0);
    expect(mayAfterPay.by_category.map((c) => [c.category_id, c.total])).toEqual([
      ['salud', 105440],
      ['regalos', 11000],
    ]);
    expect(mayAfterPay.by_tag.map((t) => [t.tag_id, t.total])).toEqual([['familia', 11000]]);
    expect(mayAfterPay.card_statements[0].status).toBe('paid');
  });

  it('allocates income with budget_month to the target accounting period without changing real balances', () => {
    const octSalary = makeTx({
      id: 'sal_oct',
      type: 'income',
      amount: 950000,
      account_id: 'wallet_main',
      category_id: 'sueldo',
      description: 'Sueldo',
      occurred_at: '2026-10-29',
      budget_month: '2026-11',
    });

    const oct = computePeriodMetrics(accounts, [octSalary], categories, tags, {
      from: '2026-10-01',
      to: '2026-10-31',
      basis: 'cash',
    });
    const nov = computePeriodMetrics(accounts, [octSalary], categories, tags, {
      from: '2026-11-01',
      to: '2026-11-30',
      basis: 'cash',
    });

    expect(oct.income).toBe(0);
    expect(nov.income).toBe(950000);
    expect(oct.accounts.find((a) => a.id === 'wallet_main')?.balance).toBe(1950000);
  });

  it('attaches active credit card recurring items respecting start_month and avoiding cross-month double matching', () => {
    const recurring: RecurringItem[] = [
      {
        id: 'rec_ai',
        name: 'Google AI Pro',
        type: 'expense',
        amount: 24000,
        currency: 'ARS',
        account_id: 'card_ars',
        category_id: 'suscripciones',
        day_of_month: 15,
        start_month: '2026-10',
        active: 1,
        created_at: '2026-01-01',
      },
      {
        id: 'rec_club',
        name: 'Cuota socio',
        type: 'expense',
        amount: 34800,
        currency: 'ARS',
        account_id: 'card_ars',
        category_id: 'deporte',
        day_of_month: 12,
        start_month: '2026-11',
        active: 1,
        created_at: '2026-01-01',
      },
    ];

    const txs = [
      makeTx({
        id: 'tx_ai_oct_swipe',
        type: 'expense',
        amount: 24000,
        account_id: 'card_ars',
        category_id: 'suscripciones',
        description: 'Google AI Pro',
        occurred_at: '2026-10-15',
        // No statement_month -> default dueMonth is next month (2026-11)
      }),
      makeTx({
        id: 'tx_club',
        type: 'expense',
        amount: 34800,
        account_id: 'card_ars',
        category_id: 'deporte',
        description: 'Cuota socio',
        occurred_at: '2026-11-12',
        statement_month: '2026-11',
      }),
    ];

    // Historical month before any start_month should show zero recurring items
    const aug = computeCardStatements(accounts, txs, '2026-08', recurring)[0];
    expect(aug.recurring_items).toHaveLength(0);

    // October matches only rec_ai (start_month 2026-10), and tx_ai_oct_swipe (due 2026-11) must NOT match October
    const oct = computeCardStatements(accounts, txs, '2026-10', recurring)[0];
    expect(oct.recurring_items).toHaveLength(1);
    expect(oct.recurring_items[0].recurring_id).toBe('rec_ai');
    expect(oct.recurring_items[0].posted_transaction_id).toBeNull();

    // November shows both and detects both posted transactions cleanly
    const nov = computeCardStatements(accounts, txs, '2026-11', recurring)[0];
    expect(nov.recurring_items).toHaveLength(2);
    expect(nov.recurring_items.find((r) => r.recurring_id === 'rec_club')?.posted_transaction_id).toBe('tx_club');
    expect(nov.recurring_items.find((r) => r.recurring_id === 'rec_ai')?.posted_transaction_id).toBe('tx_ai_oct_swipe');

    // December shows both as unposted templates
    const dec = computeCardStatements(accounts, txs, '2026-12', recurring)[0];
    expect(dec.recurring_items).toHaveLength(2);
    expect(dec.recurring_items.every((r) => r.posted_transaction_id === null)).toBe(true);
  });

  it('flags unpaid credit card statements as overdue only after due_day when total_due > 0', () => {
    const cardsWithDue: Account[] = [
      { ...accounts[0] },
      { ...accounts[1], due_day: 10 },
      { id: 'card_31', name: 'Visa 31', type: 'credit_card', currency: 'ARS', initial_balance: 0, color: '#18181B', is_default: 0, due_day: 31, created_at: '2026-01-01' },
    ];
    const txs = [
      makeTx({
        id: 'nov_charge',
        type: 'expense',
        amount: 50000,
        account_id: 'card_ars',
        category_id: 'otros',
        description: 'Compra octubre',
        occurred_at: '2026-10-18',
      }),
    ];

    expect(computeCardStatements(cardsWithDue, txs, '2026-11', [], '2026-11-09')[0].is_overdue).toBe(false);
    expect(computeCardStatements(cardsWithDue, txs, '2026-11', [], '2026-11-10')[0].is_overdue).toBe(false);
    const overdue = computeCardStatements(cardsWithDue, txs, '2026-11', [], '2026-11-11')[0];
    expect(overdue.due_day).toBe(10);
    expect(overdue.due_date).toBe('2026-11-10');
    expect(overdue.is_overdue).toBe(true);

    // Zero balance card should not be overdue even past due date
    const zeroCardFeb = computeCardStatements(cardsWithDue, txs, '2027-02', [], '2027-03-05')[1];
    expect(zeroCardFeb.due_date).toBe('2027-02-28');
    expect(zeroCardFeb.is_overdue).toBe(false);

    // Paid statement clears overdue state
    const paidTxs = [
      ...txs,
      makeTx({
        id: 'pay_nov',
        type: 'transfer',
        amount: 50000,
        account_id: 'wallet_main',
        to_account_id: 'card_ars',
        description: 'Pago resumen',
        occurred_at: '2026-11-12',
        statement_month: '2026-11',
      }),
    ];
    const afterPay = computeCardStatements(cardsWithDue, paidTxs, '2026-11', [], '2026-11-15')[0];
    expect(afterPay.status).toBe('paid');
    expect(afterPay.is_overdue).toBe(false);

    // Global period-independent alerts keep flagging 2026-11 even when viewing October 2026
    const octViewingWithOverdueNov = computePeriodMetrics(cardsWithDue, txs, categories, tags, {
      from: '2026-10-01',
      to: '2026-10-31',
      basis: 'cash',
      statementMonth: '2026-10',
      today: '2026-11-26',
    });
    expect(octViewingWithOverdueNov.overdue_card_alerts).toEqual([
      {
        account_id: 'card_ars',
        account_name: 'Tarjeta Crédito',
        currency: 'ARS',
        statement_month: '2026-11',
        due_date: '2026-11-10',
        total_due: 50000,
        remaining_due: 50000,
        status: 'pending',
      },
    ]);
    expect(computeOverdueCardAlerts(cardsWithDue, paidTxs, '2026-11-26')).toEqual([]);

    // Older unpaid statement (e.g., 4+ months back in 2026-08) is also detected when viewing 2026-09 or 2026-11
    const oldUnpaidTxs = [
      ...paidTxs,
      makeTx({
        id: 'aug_charge',
        type: 'expense',
        amount: 12000,
        account_id: 'card_ars',
        category_id: 'otros',
        description: 'Compra julio',
        occurred_at: '2026-07-15',
        statement_month: '2026-08',
      }),
    ];
    const sepViewingWithOldOverdue = computePeriodMetrics(cardsWithDue, oldUnpaidTxs, categories, tags, {
      from: '2026-09-01',
      to: '2026-09-30',
      basis: 'cash',
      statementMonth: '2026-09',
      today: '2026-11-26',
    });
    expect(sepViewingWithOldOverdue.overdue_card_alerts).toEqual([
      {
        account_id: 'card_ars',
        account_name: 'Tarjeta Crédito',
        currency: 'ARS',
        statement_month: '2026-08',
        due_date: '2026-08-10',
        total_due: 12000,
        remaining_due: 12000,
        status: 'pending',
      },
    ]);
  });

  it('populates paid_statement_items in cash mode for 1-pay and multi-installment October purchases paid in November, reconciling categories and tags', () => {
    const extCategories: Category[] = [
      ...categories,
      { id: 'compras', name: 'Compras', icon: '🛍️', type: 'expense', color: '#FF7043' },
    ];
    const extTags: Tag[] = [
      ...tags,
      { id: 'hw', name: 'hw', color: '#3B82F6' },
    ];

    const txs: Transaction[] = [
      makeTx({
        id: 'oct_one_pay',
        type: 'expense',
        amount: 30000,
        account_id: 'card_ars',
        category_id: 'compras',
        description: 'Teclado mecánico',
        occurred_at: '2026-10-12',
        tags: ['hw'],
      }),
      makeTx({
        id: 'oct_installments',
        type: 'expense',
        amount: 90000,
        account_id: 'card_ars',
        category_id: 'compras',
        description: 'Monitor',
        occurred_at: '2026-10-15',
        installments_total: 3,
        first_installment_month: '2026-11',
        tags: ['hw'],
      }),
      makeTx({
        id: 'oct_uncategorized',
        type: 'expense',
        amount: 15000,
        account_id: 'card_ars',
        category_id: null,
        description: 'Cargo sin categoría',
        occurred_at: '2026-10-20',
      }),
      makeTx({
        id: 'pay_nov_stmt',
        type: 'transfer',
        amount: 75000, // 30000 + 30000 (cuota 1/3) + 15000
        account_id: 'wallet_main',
        to_account_id: 'card_ars',
        description: 'Pago resumen Tarjeta Crédito 2026-11',
        occurred_at: '2026-11-08',
        statement_month: '2026-11',
      }),
    ];

    const novSummary = computePeriodMetrics(accounts, txs, extCategories, extTags, {
      from: '2026-11-01',
      to: '2026-11-30',
      basis: 'cash',
      statementMonth: '2026-11',
    });

    expect(novSummary.expense).toBe(75000);
    expect(novSummary.paid_statement_items).toEqual([
      {
        transaction_id: 'oct_one_pay',
        payment_transaction_id: 'pay_nov_stmt',
        card_account_id: 'card_ars',
        card_account_name: 'Tarjeta Crédito',
        statement_month: '2026-11',
        paid_at: '2026-11-08',
        occurred_at: '2026-10-12',
        description: 'Teclado mecánico',
        category_id: 'compras',
        tags: ['hw'],
        installment_number: 1,
        installments_total: 1,
        installment_amount: 30000,
        prorated_amount: 30000,
        currency: 'ARS',
      },
      {
        transaction_id: 'oct_installments',
        payment_transaction_id: 'pay_nov_stmt',
        card_account_id: 'card_ars',
        card_account_name: 'Tarjeta Crédito',
        statement_month: '2026-11',
        paid_at: '2026-11-08',
        occurred_at: '2026-10-15',
        description: 'Monitor',
        category_id: 'compras',
        tags: ['hw'],
        installment_number: 1,
        installments_total: 3,
        installment_amount: 30000,
        prorated_amount: 30000,
        currency: 'ARS',
      },
      {
        transaction_id: 'oct_uncategorized',
        payment_transaction_id: 'pay_nov_stmt',
        card_account_id: 'card_ars',
        card_account_name: 'Tarjeta Crédito',
        statement_month: '2026-11',
        paid_at: '2026-11-08',
        occurred_at: '2026-10-20',
        description: 'Cargo sin categoría',
        category_id: null,
        tags: [],
        installment_number: 1,
        installments_total: 1,
        installment_amount: 15000,
        prorated_amount: 15000,
        currency: 'ARS',
      },
    ]);

    const comprasPaidSum = novSummary.paid_statement_items
      .filter((i) => i.category_id === 'compras')
      .reduce((s, i) => s + i.prorated_amount, 0);
    const hwPaidSum = novSummary.paid_statement_items
      .filter((i) => i.tags.includes('hw'))
      .reduce((s, i) => s + i.prorated_amount, 0);
    const uncategorizedPaidSum = novSummary.paid_statement_items
      .filter((i) => i.category_id === null)
      .reduce((s, i) => s + i.prorated_amount, 0);

    expect(comprasPaidSum).toBe(60000);
    expect(novSummary.by_category.find((c) => c.category_id === 'compras')?.total).toBe(comprasPaidSum);
    expect(hwPaidSum).toBe(60000);
    expect(novSummary.by_tag.find((t) => t.tag_id === 'hw')?.total).toBe(hwPaidSum);
    expect(uncategorizedPaidSum).toBe(15000);
    expect(novSummary.by_category.find((c) => c.category_id === 'otros')?.total).toBe(uncategorizedPaidSum);
  });
});

describe('D1 query helpers (listTransactions and getTransactionsByIds)', () => {
  it('uses safe budget_month GLOB predicate and matches raw/slugified tagId in listTransactions', async () => {
    const captured: Array<{ sql: string; args: unknown[] }> = [];
    const mockDb = {
      prepare(sql: string) {
        return {
          bind(...args: unknown[]) {
            return {
              async all() {
                captured.push({ sql, args });
                return { results: [] };
              },
            };
          },
        };
      },
    } as unknown as D1Database;

    await listTransactions(mockDb, {
      from: '2026-11-01',
      to: '2026-11-30',
      tagId: '#Mi_Tag',
    });

    expect(captured).toHaveLength(1);
    expect(captured[0].sql).toContain(
      "CASE WHEN t.budget_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' AND t.budget_month != substr(t.occurred_at, 1, 7) THEN t.budget_month || '-01' ELSE t.occurred_at END >= ?"
    );
    expect(captured[0].sql).toContain('(tt.tag_id = ? OR tt.tag_id = ?)');
    expect(captured[0].args).toEqual(['2026-11-01', '2026-11-30', 'Mi_Tag', 'mi_tag', 300]);
  });

  it('deduplicates ids, skips empty input, and chunks queries at 80 placeholders in getTransactionsByIds', async () => {
    const queries: Array<{ sql: string; args: unknown[] }> = [];
    const mockDb = {
      prepare(sql: string) {
        const exec = async (args: unknown[]) => {
          queries.push({ sql, args });
          if (sql.includes('FROM transactions')) {
            return {
              results: args.map((id) => ({
                id,
                type: 'expense',
                amount: 100,
                currency: 'ARS',
                account_id: 'wallet_main',
                to_account_id: null,
                category_id: 'otros',
                description: `tx ${id}`,
                occurred_at: '2026-10-01',
                source: 'test',
                raw_input: null,
                telegram_message_id: null,
                installments_total: null,
                first_installment_month: null,
                statement_month: null,
                budget_month: null,
                third_party_name: null,
                linked_group_id: null,
                created_at: '2026-10-01T00:00:00Z',
              })),
            };
          }
          return {
            results: [{ transaction_id: 'id_1', tag_id: 'hw' }],
          };
        };
        return {
          bind(...args: unknown[]) {
            return {
              all: () => exec(args),
            };
          },
          all: () => exec([]),
        };
      },
    } as unknown as D1Database;

    expect(await getTransactionsByIds(mockDb, [])).toEqual([]);
    expect(await getTransactionsByIds(mockDb, ['', '   '])).toEqual([]);
    expect(queries).toHaveLength(0);

    const ids = Array.from({ length: 85 }, (_, i) => `id_${i + 1}`);
    ids.push('id_1', '  id_2  ');
    const txs = await getTransactionsByIds(mockDb, ids);

    expect(txs).toHaveLength(85);
    expect(txs.find((t) => t.id === 'id_1')?.tags).toEqual(['hw']);

    const txQueries = queries.filter((q) => q.sql.includes('FROM transactions'));
    expect(txQueries).toHaveLength(2);
    expect(txQueries[0].args).toHaveLength(80);
    expect(txQueries[1].args).toHaveLength(5);
  });
});

describe('Lote 2: partial/multiple payments, BRL/USD accounting, recurring matching, and monthly history', () => {
  const accounts: Account[] = [
    { id: 'wallet_ars', name: 'Billetera ARS', type: 'wallet', currency: 'ARS', initial_balance: 500000, color: '#009EE3', is_default: 1, created_at: '2026-01-01' },
    { id: 'wallet_usd', name: 'Caja USD', type: 'wallet', currency: 'USD', initial_balance: 1000, color: '#0EA5E9', is_default: 0, created_at: '2026-01-01' },
    { id: 'wallet_brl', name: 'Conta BRL', type: 'wallet', currency: 'BRL', initial_balance: 2000, color: '#22C55E', is_default: 0, created_at: '2026-01-01' },
    { id: 'card_ars', name: 'Visa ARS', type: 'credit_card', currency: 'ARS', initial_balance: 0, color: '#18181B', is_default: 0, due_day: 10, created_at: '2026-01-01' },
    { id: 'card_usd', name: 'Visa USD', type: 'credit_card', currency: 'USD', initial_balance: 0, color: '#18181B', is_default: 0, due_day: 10, created_at: '2026-01-01' },
    { id: 'card_brl', name: 'Visa BRL', type: 'credit_card', currency: 'BRL', initial_balance: 0, color: '#18181B', is_default: 0, due_day: 10, created_at: '2026-01-01' },
  ];
  const categories: Category[] = [
    { id: 'compras', name: 'Compras', icon: '🛍️', type: 'expense', color: '#29B6F6' },
    { id: 'servicios', name: 'Servicios', icon: '💡', type: 'expense', color: '#FB8C00' },
    { id: 'otros', name: 'Otros / Trámites', icon: '📦', type: 'expense', color: '#9E9E9E' },
  ];
  const tags: Tag[] = [{ id: 'viaje', name: 'viaje', color: '#29B6F6' }];

  const makeTx = (
    partial: Partial<Transaction> & Pick<Transaction, 'id' | 'type' | 'amount' | 'account_id' | 'description' | 'occurred_at'>
  ): Transaction => ({
    currency: 'ARS',
    to_account_id: null,
    category_id: null,
    source: 'test',
    raw_input: null,
    telegram_message_id: null,
    installments_total: null,
    first_installment_month: null,
    statement_month: null,
    budget_month: null,
    third_party_name: null,
    linked_group_id: null,
    tags: [],
    created_at: '2026-01-01T00:00:00Z',
    ...partial,
  });

  it('guards account balances against cross-currency transactions', () => {
    const mismatched = [
      makeTx({
        id: 'bad_tx',
        type: 'expense',
        amount: 500,
        currency: 'USD',
        account_id: 'wallet_ars',
        description: 'Mismatched currency',
        occurred_at: '2026-05-01',
      }),
    ];
    const balances = Object.fromEntries(computeAccountBalances(accounts, mismatched).map((a) => [a.id, a.balance]));
    expect(balances.wallet_ars).toBe(500000);
  });

  it('handles partial and multiple payments for the same statement_month without double-subtracting third_party_total', () => {
    const baseTxs: Transaction[] = [
      makeTx({
        id: 'c_own_1',
        type: 'expense',
        amount: 60000,
        account_id: 'card_ars',
        category_id: 'compras',
        description: 'Zapatillas',
        occurred_at: '2026-04-10',
        statement_month: '2026-05',
        tags: ['viaje'],
      }),
      makeTx({
        id: 'c_own_2',
        type: 'expense',
        amount: 40000,
        account_id: 'card_ars',
        category_id: 'servicios',
        description: 'Internet',
        occurred_at: '2026-04-12',
        statement_month: '2026-05',
      }),
      makeTx({
        id: 'c_third',
        type: 'third_party',
        amount: 20000,
        account_id: 'card_ars',
        description: 'Compra tercero',
        occurred_at: '2026-04-15',
        statement_month: '2026-05',
        third_party_name: 'Ana',
      }),
    ];

    // Partial payment #1 on 2026-05-08: 50000 (absorbs 20000 third-party + 30000 own)
    const afterPartial = [
      ...baseTxs,
      makeTx({
        id: 'pay_1',
        type: 'transfer',
        amount: 50000,
        account_id: 'wallet_ars',
        to_account_id: 'card_ars',
        description: 'Pago parcial 1',
        occurred_at: '2026-05-08',
        statement_month: '2026-05',
      }),
    ];

    // After due_date (2026-05-10), partial payment still keeps status 'partial' and is_overdue true
    const partialStmt = computeCardStatements(accounts, afterPartial, '2026-05', [], '2026-05-12').find(
      (s) => s.account_id === 'card_ars'
    )!;
    expect(partialStmt.status).toBe('partial');
    expect(partialStmt.is_overdue).toBe(true);
    expect(partialStmt.paid_amount).toBe(50000);
    expect(partialStmt.remaining_due).toBe(70000);
    expect(partialStmt.paid_transaction_ids).toEqual(['pay_1']);

    // Partial payment #2 in SAME month (2026-05-15): 70000 (thirdRemaining is already 0, so full 70000 counts as own)
    const sameMonthFull = [
      ...afterPartial,
      makeTx({
        id: 'pay_2',
        type: 'transfer',
        amount: 70000,
        account_id: 'wallet_ars',
        to_account_id: 'card_ars',
        description: 'Pago parcial 2',
        occurred_at: '2026-05-15',
        statement_month: '2026-05',
      }),
    ];

    const paidStmt = computeCardStatements(accounts, sameMonthFull, '2026-05', [], '2026-05-16').find(
      (s) => s.account_id === 'card_ars'
    )!;
    expect(paidStmt.status).toBe('paid');
    expect(paidStmt.is_overdue).toBe(false);
    expect(paidStmt.paid_amount).toBe(120000);
    expect(paidStmt.remaining_due).toBe(0);
    expect(paidStmt.paid_transaction_ids).toEqual(['pay_1', 'pay_2']);

    const maySameMonth = computePeriodMetrics(accounts, sameMonthFull, categories, tags, {
      from: '2026-05-01',
      to: '2026-05-31',
      basis: 'cash',
      statementMonth: '2026-05',
    });
    // Must be exactly 100000 (not 120000 - 20000 twice = 80000!)
    expect(maySameMonth.expense).toBe(100000);
    expect(maySameMonth.by_category.map((c) => [c.category_id, c.total])).toEqual([
      ['compras', 60000],
      ['servicios', 40000],
    ]);
    expect(maySameMonth.by_tag.map((t) => [t.tag_id, t.total])).toEqual([['viaje', 60000]]);

    // Now test split across two different months: pay_1 in April (2026-04-28), pay_2 in May (2026-05-15)
    const splitMonthTxs = [
      ...baseTxs,
      makeTx({
        id: 'pay_apr',
        type: 'transfer',
        amount: 50000,
        account_id: 'wallet_ars',
        to_account_id: 'card_ars',
        description: 'Adelanto abril',
        occurred_at: '2026-04-28',
        statement_month: '2026-05',
      }),
      makeTx({
        id: 'pay_may',
        type: 'transfer',
        amount: 70000,
        account_id: 'wallet_ars',
        to_account_id: 'card_ars',
        description: 'Saldo mayo',
        occurred_at: '2026-05-15',
        statement_month: '2026-05',
      }),
    ];

    const aprSummary = computePeriodMetrics(accounts, splitMonthTxs, categories, tags, {
      from: '2026-04-01',
      to: '2026-04-30',
      basis: 'cash',
      statementMonth: '2026-05',
    });
    const maySummary = computePeriodMetrics(accounts, splitMonthTxs, categories, tags, {
      from: '2026-05-01',
      to: '2026-05-31',
      basis: 'cash',
      statementMonth: '2026-05',
    });
    expect(aprSummary.expense).toBe(30000);
    expect(maySummary.expense).toBe(70000);
    expect(aprSummary.expense + maySummary.expense).toBe(100000);
  });

  it('tracks BRL and USD metrics, card purchases, projections, and card statement payments excluding third-party share', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'brl_cash',
        type: 'expense',
        amount: 150,
        currency: 'BRL',
        account_id: 'wallet_brl',
        description: 'Almuerzo Florianópolis',
        occurred_at: '2026-05-02',
      }),
      makeTx({
        id: 'brl_card_own',
        type: 'expense',
        amount: 200,
        currency: 'BRL',
        account_id: 'card_brl',
        description: 'Hotel BRL',
        occurred_at: '2026-04-20',
        statement_month: '2026-05',
      }),
      makeTx({
        id: 'brl_card_third',
        type: 'third_party',
        amount: 100,
        currency: 'BRL',
        account_id: 'card_brl',
        description: 'Hotel amigo',
        occurred_at: '2026-04-20',
        statement_month: '2026-05',
        third_party_name: 'Juan',
      }),
      makeTx({
        id: 'brl_pay',
        type: 'transfer',
        amount: 300,
        currency: 'BRL',
        account_id: 'wallet_brl',
        to_account_id: 'card_brl',
        description: 'Pago resumen BRL',
        occurred_at: '2026-05-05',
        statement_month: '2026-05',
      }),
      makeTx({
        id: 'brl_card_swipe_may',
        type: 'expense',
        amount: 80,
        currency: 'BRL',
        account_id: 'card_brl',
        description: 'Uber BRL',
        occurred_at: '2026-05-10',
        statement_month: '2026-06',
      }),
      makeTx({
        id: 'usd_card_own',
        type: 'expense',
        amount: 40,
        currency: 'USD',
        account_id: 'card_usd',
        description: 'Hosting USD',
        occurred_at: '2026-04-15',
        statement_month: '2026-05',
      }),
      makeTx({
        id: 'usd_card_third',
        type: 'third_party',
        amount: 20,
        currency: 'USD',
        account_id: 'card_usd',
        description: 'Dominio amigo',
        occurred_at: '2026-04-15',
        statement_month: '2026-05',
        third_party_name: 'Juan',
      }),
      makeTx({
        id: 'usd_pay',
        type: 'transfer',
        amount: 60,
        currency: 'USD',
        account_id: 'wallet_usd',
        to_account_id: 'card_usd',
        description: 'Pago resumen USD',
        occurred_at: '2026-05-06',
        statement_month: '2026-05',
      }),
    ];

    const mayCash = computePeriodMetrics(accounts, txs, categories, tags, {
      from: '2026-05-01',
      to: '2026-05-31',
      basis: 'cash',
      statementMonth: '2026-05',
    });

    expect(mayCash.brl_expense).toBe(350); // 150 direct BRL + 200 own BRL from card payment
    expect(mayCash.card_purchases_brl).toBe(80);
    expect(mayCash.usd_expense).toBe(40); // 40 own USD from card payment (excludes 20 third-party)

    const recurring: RecurringItem[] = [
      {
        id: 'rec_brl',
        name: 'Seguro BRL',
        type: 'expense',
        amount: 75.5,
        currency: 'BRL',
        account_id: 'wallet_brl',
        category_id: 'servicios',
        day_of_month: 5,
        start_month: '2026-06',
        active: 1,
        created_at: '2026-01-01',
      },
    ];
    const proj = computeFutureProjection(txs, recurring, 0, '2026-06', 2);
    expect(proj.months[0].recurring_brl_total_amount).toBe(75.5);
    expect(proj.months[1].recurring_brl_total_amount).toBe(75.5);
  });

  it('matches computeMonthlyHistory income and expense identically to computePeriodMetrics', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'inc_1',
        type: 'income',
        amount: 900000,
        account_id: 'wallet_ars',
        description: 'Sueldo',
        occurred_at: '2026-03-30',
        budget_month: '2026-04',
      }),
      makeTx({
        id: 'exp_1',
        type: 'expense',
        amount: 45000,
        account_id: 'wallet_ars',
        category_id: 'compras',
        description: 'Super',
        occurred_at: '2026-04-05',
      }),
      makeTx({
        id: 'card_1',
        type: 'expense',
        amount: 30000,
        account_id: 'card_ars',
        category_id: 'servicios',
        description: 'Luz',
        occurred_at: '2026-04-12',
        statement_month: '2026-05',
      }),
      makeTx({
        id: 'card_third',
        type: 'third_party',
        amount: 10000,
        account_id: 'card_ars',
        description: 'Luz vecino',
        occurred_at: '2026-04-12',
        statement_month: '2026-05',
        third_party_name: 'Vecino',
      }),
      makeTx({
        id: 'pay_part_apr',
        type: 'transfer',
        amount: 15000,
        account_id: 'wallet_ars',
        to_account_id: 'card_ars',
        description: 'Adelanto',
        occurred_at: '2026-04-29',
        statement_month: '2026-05',
      }),
      makeTx({
        id: 'pay_rest_may',
        type: 'transfer',
        amount: 25000,
        account_id: 'wallet_ars',
        to_account_id: 'card_ars',
        description: 'Saldo',
        occurred_at: '2026-05-09',
        statement_month: '2026-05',
      }),
    ];

    for (const basis of ['cash', 'accrual'] as const) {
      const history = computeMonthlyHistory(accounts, txs, {
        from: '2026-03-01',
        to: '2026-05-31',
        basis,
      });
      expect(history.map((h) => h.month)).toEqual(['2026-03', '2026-04', '2026-05']);

      for (const point of history) {
        const { start, end } = getMonthDateRange(point.month);
        const summary = computePeriodMetrics(accounts, txs, categories, tags, {
          from: start,
          to: end,
          basis,
          statementMonth: point.month,
        });
        expect(point.income).toBe(summary.income);
        expect(point.expense).toBe(summary.expense);
      }
    }
  });

  it('improves cardRecurring matching: accent-insensitive, word-boundary, currency-matched, and excludes installments', () => {
    const recurring: RecurringItem[] = [
      {
        id: 'rec_ai',
        name: 'AI',
        type: 'expense',
        amount: 20,
        currency: 'USD',
        account_id: 'card_usd',
        category_id: 'servicios',
        day_of_month: 5,
        start_month: '2026-05',
        active: 1,
        created_at: '2026-01-01',
      },
      {
        id: 'rec_cafe',
        name: 'Café',
        type: 'expense',
        amount: 8000,
        currency: 'ARS',
        account_id: 'card_ars',
        category_id: 'compras',
        day_of_month: 8,
        start_month: '2026-05',
        active: 1,
        created_at: '2026-01-01',
      },
      {
        id: 'rec_tv',
        name: 'TV',
        type: 'expense',
        amount: 10000,
        currency: 'ARS',
        account_id: 'card_ars',
        category_id: 'servicios',
        day_of_month: 12,
        start_month: '2026-05',
        active: 1,
        created_at: '2026-01-01',
      },
    ];

    const txs: Transaction[] = [
      // "Mail" contains "ai" as a substring — must NOT match "AI"
      makeTx({
        id: 'tx_mail',
        type: 'expense',
        amount: 5,
        currency: 'USD',
        account_id: 'card_usd',
        description: 'Proton Mail',
        occurred_at: '2026-04-10',
      }),
      // Accent-insensitive match: "Cafe Martinez" matches "Café"
      makeTx({
        id: 'tx_cafe',
        type: 'expense',
        amount: 8000,
        currency: 'ARS',
        account_id: 'card_ars',
        description: 'Cafe Martinez',
        occurred_at: '2026-04-12',
      }),
      // Installment purchase must NOT match recurring item "TV"
      makeTx({
        id: 'tx_tv_installment',
        type: 'expense',
        amount: 300000,
        currency: 'ARS',
        account_id: 'card_ars',
        description: 'Smart TV Samsung',
        occurred_at: '2026-04-15',
        installments_total: 6,
        first_installment_month: '2026-05',
      }),
    ];

    const stmts = computeCardStatements(accounts, txs, '2026-05', recurring, '2026-05-05');
    const usdStmt = stmts.find((s) => s.account_id === 'card_usd')!;
    const arsStmt = stmts.find((s) => s.account_id === 'card_ars')!;

    expect(usdStmt.recurring_items.find((r) => r.recurring_id === 'rec_ai')?.posted_transaction_id).toBeNull();
    expect(arsStmt.recurring_items.find((r) => r.recurring_id === 'rec_cafe')?.posted_transaction_id).toBe('tx_cafe');
    expect(arsStmt.recurring_items.find((r) => r.recurring_id === 'rec_tv')?.posted_transaction_id).toBeNull();

    // Now add an actual word-boundary match for "AI" in USD ("Google AI Pro")
    const withAi = [
      ...txs,
      makeTx({
        id: 'tx_ai_real',
        type: 'expense',
        amount: 20,
        currency: 'USD',
        account_id: 'card_usd',
        description: 'Google AI Pro',
        occurred_at: '2026-05-03',
        statement_month: '2026-05',
      }),
    ];
    const stmts2 = computeCardStatements(accounts, withAi, '2026-05', recurring, '2026-05-05');
    const usdStmt2 = stmts2.find((s) => s.account_id === 'card_usd')!;
    expect(usdStmt2.recurring_items.find((r) => r.recurring_id === 'rec_ai')?.posted_transaction_id).toBe('tx_ai_real');
  });

  it('assigns statements using card closing_day and reports partial remaining_due in overdue alerts', () => {
    const cards: Account[] = [
      { ...accounts[0] },
      { ...accounts[3], closing_day: 25, due_day: 10 },
    ];
    const txs: Transaction[] = [
      makeTx({
        id: 'before_close',
        type: 'expense',
        amount: 20000,
        account_id: 'card_ars',
        category_id: 'compras',
        description: 'Compra antes cierre',
        occurred_at: '2026-04-25', // <= 25 -> 2026-05 statement
      }),
      makeTx({
        id: 'after_close',
        type: 'expense',
        amount: 35000,
        account_id: 'card_ars',
        category_id: 'compras',
        description: 'Compra después cierre',
        occurred_at: '2026-04-28', // > 25 -> 2026-06 statement
      }),
      makeTx({
        id: 'partial_may',
        type: 'transfer',
        amount: 8000,
        account_id: 'wallet_ars',
        to_account_id: 'card_ars',
        description: 'Pago parcial mayo',
        occurred_at: '2026-05-08',
        statement_month: '2026-05',
      }),
    ];

    const mayStmt = computeCardStatements(cards, txs, '2026-05', [], '2026-05-12').find(
      (s) => s.account_id === 'card_ars'
    )!;
    expect(mayStmt.total_due).toBe(20000);
    expect(mayStmt.remaining_due).toBe(12000);
    expect(mayStmt.status).toBe('partial');
    expect(mayStmt.is_overdue).toBe(true);

    const junStmt = computeCardStatements(cards, txs, '2026-06', [], '2026-05-12').find(
      (s) => s.account_id === 'card_ars'
    )!;
    expect(junStmt.total_due).toBe(35000);
    expect(junStmt.items.map((i) => i.transaction_id)).toEqual(['after_close']);

    const alerts = computeOverdueCardAlerts(cards, txs, '2026-05-12');
    expect(alerts).toEqual([
      {
        account_id: 'card_ars',
        account_name: 'Visa ARS',
        currency: 'ARS',
        statement_month: '2026-05',
        due_date: '2026-05-10',
        total_due: 20000,
        remaining_due: 12000,
        status: 'partial',
      },
    ]);
  });

  it('settles USD credit card statement from ARS wallet via to_amount without double-counting usd_expense', () => {
    const fxAccounts: Account[] = [
      { ...accounts[0], initial_balance: 100000 }, // wallet_ars
      { ...accounts[4], closing_day: 25, due_day: 10 }, // card_usd
    ];
    const txs: Transaction[] = [
      makeTx({
        id: 'usd_purchase',
        type: 'expense',
        amount: 6.69,
        currency: 'USD',
        account_id: 'card_usd',
        category_id: 'servicios',
        description: 'Cloud Hosting',
        occurred_at: '2026-10-15',
        tags: ['viaje'],
      }),
      makeTx({
        id: 'ars_to_usd_card_pay',
        type: 'transfer',
        amount: 10350,
        currency: 'ARS',
        account_id: 'wallet_ars',
        to_account_id: 'card_usd',
        to_amount: 6.69,
        description: 'Pago resumen Visa USD 2026-11 (US$ 6,69)',
        occurred_at: '2026-11-10',
        statement_month: '2026-11',
      }),
    ];

    const novSummary = computePeriodMetrics(fxAccounts, txs, categories, tags, {
      from: '2026-11-01',
      to: '2026-11-30',
      basis: 'cash',
      statementMonth: '2026-11',
    });

    const balances = Object.fromEntries(novSummary.accounts.map((a) => [a.id, a.balance]));
    expect(balances.wallet_ars).toBe(89650);
    expect(balances.card_usd).toBe(0);

    const usdStmt = novSummary.card_statements.find((s) => s.account_id === 'card_usd')!;
    expect(usdStmt.status).toBe('paid');
    expect(usdStmt.paid_amount).toBe(6.69);
    expect(usdStmt.remaining_due).toBe(0);

    expect(novSummary.expense).toBe(10350);
    expect(novSummary.usd_expense).toBe(0);
    expect(novSummary.by_category).toEqual([
      expect.objectContaining({ category_id: 'servicios', total: 10350 }),
    ]);
    expect(novSummary.by_tag).toEqual([
      expect.objectContaining({ tag_id: 'viaje', total: 10350 }),
    ]);
    expect(novSummary.paid_statement_items).toEqual([
      expect.objectContaining({
        transaction_id: 'usd_purchase',
        payment_transaction_id: 'ars_to_usd_card_pay',
        prorated_amount: 10350,
        installment_amount: 6.69,
        currency: 'ARS',
      }),
    ]);

    const history = computeMonthlyHistory(fxAccounts, txs, {
      from: '2026-11-01',
      to: '2026-11-30',
      basis: 'cash',
    });
    expect(history.find((h) => h.month === '2026-11')?.expense).toBe(10350);
  });

  it('computes single-pass overdue card alerts identically across 2,500 synthetic transactions', () => {
    const bulkTxs: Transaction[] = [];
    for (let i = 0; i < 2450; i++) {
      const yr = 2022 + Math.floor(i / 650);
      const mo = String((i % 12) + 1).padStart(2, '0');
      const day = String((i % 28) + 1).padStart(2, '0');
      bulkTxs.push(
        makeTx({
          id: `bulk_${i}`,
          type: i % 9 === 0 ? 'income' : 'expense',
          amount: 1000 + (i % 500),
          currency: 'ARS',
          account_id: 'wallet_ars',
          category_id: i % 9 === 0 ? 'sueldo' : 'compras',
          description: `Bulk tx ${i}`,
          occurred_at: `${yr}-${mo}-${day}`,
        })
      );
    }

    const cards: Account[] = [
      accounts[0],
      { ...accounts[3], id: 'card_ars', name: 'Card ARS', due_day: 9, closing_day: 25 },
      { ...accounts[4], id: 'card_usd', name: 'Card USD', due_day: 12, closing_day: 25 },
    ];

    bulkTxs.push(
      // Paid historical statement (2026-04)
      makeTx({
        id: 'card_paid_exp',
        type: 'expense',
        amount: 20000,
        account_id: 'card_ars',
        description: 'Paid historical card purchase',
        occurred_at: '2026-03-10',
        statement_month: '2026-04',
      }),
      makeTx({
        id: 'card_paid_pay',
        type: 'transfer',
        amount: 20000,
        account_id: 'wallet_ars',
        to_account_id: 'card_ars',
        description: 'Pay April statement',
        occurred_at: '2026-04-08',
        statement_month: '2026-04',
      }),
      // Partial overdue statement (2026-09): own 30000 + third_party 10000 - paid 14000 = 26000 remaining
      makeTx({
        id: 'card_part_own',
        type: 'expense',
        amount: 30000,
        account_id: 'card_ars',
        description: 'September card own charge',
        occurred_at: '2026-08-10',
        statement_month: '2026-09',
      }),
      makeTx({
        id: 'card_part_tp',
        type: 'third_party',
        amount: 10000,
        account_id: 'card_ars',
        description: 'September card shared charge',
        occurred_at: '2026-08-11',
        statement_month: '2026-09',
        third_party_name: 'Friend',
      }),
      makeTx({
        id: 'card_part_pay',
        type: 'transfer',
        amount: 14000,
        account_id: 'wallet_ars',
        to_account_id: 'card_ars',
        description: 'Partial pay September statement',
        occurred_at: '2026-09-09',
        statement_month: '2026-09',
      }),
      // Pending overdue USD installment starting 2026-11 (overdue as of 2026-11-26)
      makeTx({
        id: 'card_usd_inst',
        type: 'expense',
        amount: 30,
        currency: 'USD',
        account_id: 'card_usd',
        description: 'USD installment purchase',
        occurred_at: '2026-10-10',
        installments_total: 3,
        first_installment_month: '2026-11',
      })
    );

    const today = '2026-11-26';
    const alerts = computeOverdueCardAlerts(cards, bulkTxs, today);
    expect(alerts).toEqual([
      {
        account_id: 'card_ars',
        account_name: 'Card ARS',
        currency: 'ARS',
        statement_month: '2026-09',
        due_date: '2026-09-09',
        total_due: 40000,
        remaining_due: 26000,
        status: 'partial',
      },
      {
        account_id: 'card_usd',
        account_name: 'Card USD',
        currency: 'USD',
        statement_month: '2026-11',
        due_date: '2026-11-12',
        total_due: 10,
        remaining_due: 10,
        status: 'pending',
      },
    ]);

    const summary = computePeriodMetrics(cards, bulkTxs, categories, tags, {
      from: '2026-11-01',
      to: '2026-11-30',
      basis: 'cash',
      statementMonth: '2026-11',
      today,
    });
    expect(summary.overdue_card_alerts).toEqual(alerts);
  });
});

describe('FX consolidation and savings capacity (v3.2)', () => {
  const makeTx = (overrides: Partial<Transaction>): Transaction => ({
    id: 'tx',
    type: 'expense',
    amount: 0,
    currency: 'ARS',
    account_id: 'wallet_ars',
    to_account_id: null,
    to_amount: null,
    category_id: null,
    description: 'Movimiento',
    occurred_at: '2026-11-10',
    source: 'web',
    raw_input: null,
    telegram_message_id: null,
    installments_total: null,
    first_installment_month: null,
    statement_month: null,
    budget_month: null,
    third_party_name: null,
    linked_group_id: null,
    tags: [],
    created_at: '2026-11-10T10:00:00Z',
    ...overrides,
  });

  const accounts: Account[] = [
    {
      id: 'wallet_ars',
      name: 'Billetera ARS',
      type: 'wallet',
      currency: 'ARS',
      initial_balance: 0,
      color: '#009EE3',
      is_default: 1,
      due_day: null,
      created_at: '2026-01-01',
    },
    {
      id: 'reservas_ars',
      name: 'Reservas ARS',
      type: 'savings',
      currency: 'ARS',
      initial_balance: 0,
      color: '#10B981',
      is_default: 0,
      due_day: null,
      created_at: '2026-01-01',
    },
    {
      id: 'wallet_usd',
      name: 'Caja USD',
      type: 'savings',
      currency: 'USD',
      initial_balance: 500,
      color: '#22C55E',
      is_default: 0,
      due_day: null,
      created_at: '2026-01-01',
    },
    {
      id: 'card_ars',
      name: 'Tarjeta ARS',
      type: 'credit_card',
      currency: 'ARS',
      initial_balance: 0,
      color: '#6366F1',
      is_default: 0,
      due_day: 9,
      closing_day: 27,
      created_at: '2026-01-01',
    },
    {
      id: 'card_usd',
      name: 'Tarjeta USD',
      type: 'credit_card',
      currency: 'USD',
      initial_balance: 0,
      color: '#8B5CF6',
      is_default: 0,
      due_day: 9,
      closing_day: 27,
      created_at: '2026-01-01',
    },
  ];

  const categories: Category[] = [
    { id: 'suscripciones', name: 'Suscripciones', icon: '📱', type: 'expense', color: '#6366F1' },
    { id: 'compras', name: 'Compras', icon: '🛍️', type: 'expense', color: '#0EA5E9' },
    { id: 'otros', name: 'Otros', icon: '📦', type: 'both', color: '#9E9E9E' },
  ];

  const tags: Tag[] = [{ id: 'cloud', name: 'cloud', color: '#0EA5E9' }];

  it('consolidates USD/BRL recurring and USD installments into ARS projection totals using FX rates', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'inst_ars',
        type: 'expense',
        amount: 60000,
        currency: 'ARS',
        account_id: 'card_ars',
        description: 'Compra ARS 3x',
        occurred_at: '2026-11-05',
        installments_total: 3,
        first_installment_month: '2026-12',
      }),
      makeTx({
        id: 'inst_usd',
        type: 'expense',
        amount: 30,
        currency: 'USD',
        account_id: 'card_usd',
        description: 'Compra USD 3x',
        occurred_at: '2026-11-06',
        installments_total: 3,
        first_installment_month: '2026-12',
      }),
    ];

    const recurring: RecurringItem[] = [
      {
        id: 'rec_usd',
        name: 'Cloud AI',
        type: 'expense',
        amount: 5,
        currency: 'USD',
        account_id: 'card_usd',
        category_id: 'suscripciones',
        day_of_month: null,
        start_month: '2026-11',
        active: 1,
        created_at: '2026-11-01',
      },
      {
        id: 'rec_brl',
        name: 'Servicio BRL',
        type: 'expense',
        amount: 20,
        currency: 'BRL',
        account_id: 'wallet_ars',
        category_id: 'suscripciones',
        day_of_month: 10,
        start_month: '2026-12',
        active: 1,
        created_at: '2026-11-01',
      },
    ];

    const proj = computeFutureProjection(txs, recurring, 35000, '2026-12', 2, {
      usd_to_ars: 1200,
      brl_to_ars: 210,
    });

    const dec = proj.months[0];
    // ARS installments: 20,000; USD installments: 10 USD; USD recurring: 5 USD -> 15 USD * 1200 = 18,000
    // BRL recurring: 20 BRL * 210 = 4,200 -> fx_estimated_ars = 22,200 -> total_committed = 42,200
    expect(dec.installments_total_amount).toBe(20000);
    expect(dec.installments_usd_total_amount).toBe(10);
    expect(dec.recurring_usd_total_amount).toBe(5);
    expect(dec.recurring_brl_total_amount).toBe(20);
    expect(dec.fx_estimated_ars).toBe(22200);
    expect(dec.total_committed).toBe(42200);
    expect(proj.next_month_coverage_delta).toBe(-7200);
    expect(dec.installments.map((i) => i.currency)).toEqual(['ARS', 'USD']);
    expect(dec.recurring.map((r) => r.id)).toEqual(['rec_usd', 'rec_brl']);
  });

  it('prevents double-counting on 2-step pass-through USD card payment and ignores ARS Reservas transfers in savings', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'inc_nov',
        type: 'income',
        amount: 1000000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        description: 'Sueldo',
        occurred_at: '2026-11-01',
      }),
      // ARS -> ARS Reservas transfer MUST NOT count as savings
      makeTx({
        id: 'to_reservas',
        type: 'transfer',
        amount: 200000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        to_account_id: 'reservas_ars',
        description: 'Reserva cuotas',
        occurred_at: '2026-11-02',
      }),
      // Investment counts as savings
      makeTx({
        id: 'inv_nov',
        type: 'investment',
        amount: 150000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        description: 'CEDEARs',
        occurred_at: '2026-11-03',
      }),
      // USD card purchase in Oct for Nov statement
      makeTx({
        id: 'usd_sub',
        type: 'expense',
        amount: 6.69,
        currency: 'USD',
        account_id: 'card_usd',
        category_id: 'suscripciones',
        description: 'Hosting Cloud',
        occurred_at: '2026-10-15',
        statement_month: '2026-11',
        tags: ['cloud'],
      }),
      // Step 1: Buy exact US$ 6.69 for $ 8,362.50 (effective rate $ 1,250/USD)
      makeTx({
        id: 'buy_usd_exact',
        type: 'transfer',
        amount: 8362.5,
        currency: 'ARS',
        account_id: 'wallet_ars',
        to_account_id: 'wallet_usd',
        to_amount: 6.69,
        description: 'Compra USD para pagar tarjeta',
        occurred_at: '2026-11-08',
      }),
      // Step 2: Pay USD card from USD account
      makeTx({
        id: 'pay_usd_from_usd',
        type: 'transfer',
        amount: 6.69,
        currency: 'USD',
        account_id: 'wallet_usd',
        to_account_id: 'card_usd',
        description: 'Pago resumen Tarjeta USD',
        occurred_at: '2026-11-09',
        statement_month: '2026-11',
      }),
      // New USD card purchase in Nov (affects card_purchases, NOT Nov cash expense)
      makeTx({
        id: 'usd_nov_card',
        type: 'expense',
        amount: 10,
        currency: 'USD',
        account_id: 'card_usd',
        category_id: 'suscripciones',
        description: 'App Pro',
        occurred_at: '2026-11-12',
        statement_month: '2026-12',
      }),
    ];

    // Even though reference MEP is 1200, pass-through USD uses exact bought rate (1250) -> 8362.50 and usd_savings = 0
    const fxRates = { usd_to_ars: 1200, brl_to_ars: 210 };
    const summary = computePeriodMetrics(accounts, txs, categories, tags, {
      from: '2026-11-01',
      to: '2026-11-30',
      basis: 'cash',
      statementMonth: '2026-11',
      fxRates,
    });

    expect(summary.income).toBe(1000000);
    expect(summary.expense).toBe(8362.5);
    expect(summary.expense_fx_ars).toBe(8362.5);
    expect(summary.usd_expense).toBe(6.69);
    expect(summary.investment).toBe(150000);
    expect(summary.usd_savings).toBe(0);
    expect(summary.savings_total).toBe(150000);
    expect(summary.net).toBe(991637.5);
    expect(summary.net_after_investment).toBe(841637.5);
    expect(summary.savings_rate).toBe(99.2);
    // Card purchases in Nov consolidates US$ 10 at ref MEP 1200 -> $ 12,000
    expect(summary.card_purchases).toBe(12000);
    expect(summary.card_purchases_ars).toBe(0);
    expect(summary.card_purchases_fx_ars).toBe(12000);
    expect(summary.card_purchases_usd).toBe(10);
    // Paid statement item attributed in ARS with original USD metadata
    expect(summary.paid_statement_items).toHaveLength(1);
    expect(summary.paid_statement_items[0]).toMatchObject({
      transaction_id: 'usd_sub',
      prorated_amount: 8362.5,
      currency: 'ARS',
      original_currency: 'USD',
      original_amount: 6.69,
    });
    expect(summary.by_category).toEqual([
      expect.objectContaining({ category_id: 'suscripciones', total: 8362.5 }),
    ]);
    expect(summary.by_tag).toEqual([
      expect.objectContaining({ tag_id: 'cloud', total: 8362.5 }),
    ]);

    // Parity with computeMonthlyHistory
    const history = computeMonthlyHistory(accounts, txs, {
      from: '2026-11-01',
      to: '2026-11-30',
      basis: 'cash',
      fxRates,
    });
    expect(history.find((h) => h.month === '2026-11')).toEqual({
      month: '2026-11',
      income: 1000000,
      expense: 8362.5,
      investment: 150000,
      usd_savings: 0,
      saved: 150000,
      savings_capacity: 991637.5,
      savings_rate: 99.2,
    });
  });

  it('reconciles partial USD purchase + spend, old-savings USD spend, and USD round-trip sales accurately', () => {
    const fxRates = { usd_to_ars: 1200, brl_to_ars: 210 };

    // Month 1 (2026-09): Buy US$ 500 at 1250 ($ 625,000), spend US$ 10 directly -> expense $ 12,500 + usd_savings $ 612,500 = $ 625,000
    // Month 2 (2026-10): Spend US$ 50 from old savings (no purchase) -> expense $ 60,000 (at MEP 1200), usd_savings = $ 0
    // Month 3 (2026-11): Buy US$ 100 for $ 120,000, sell US$ 100 for $ 118,000 -> net USD = 0 -> usd_savings = $ 0
    const txs: Transaction[] = [
      makeTx({
        id: 'inc_sep',
        type: 'income',
        amount: 1000000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        description: 'Sueldo Sep',
        occurred_at: '2026-09-01',
      }),
      makeTx({
        id: 'buy_500_sep',
        type: 'transfer',
        amount: 625000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        to_account_id: 'wallet_usd',
        to_amount: 500,
        description: 'Compra USD',
        occurred_at: '2026-09-05',
      }),
      makeTx({
        id: 'exp_10_sep',
        type: 'expense',
        amount: 10,
        currency: 'USD',
        account_id: 'wallet_usd',
        category_id: 'compras',
        description: 'Compra directa USD',
        occurred_at: '2026-09-10',
      }),
      makeTx({
        id: 'inc_oct',
        type: 'income',
        amount: 800000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        description: 'Sueldo Oct',
        occurred_at: '2026-10-01',
      }),
      makeTx({
        id: 'exp_50_oct',
        type: 'expense',
        amount: 50,
        currency: 'USD',
        account_id: 'wallet_usd',
        category_id: 'compras',
        description: 'Gasto desde ahorros USD',
        occurred_at: '2026-10-12',
      }),
      makeTx({
        id: 'inc_nov',
        type: 'income',
        amount: 900000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        description: 'Sueldo Nov',
        occurred_at: '2026-11-01',
      }),
      makeTx({
        id: 'buy_100_nov',
        type: 'transfer',
        amount: 120000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        to_account_id: 'wallet_usd',
        to_amount: 100,
        description: 'Compra 100 USD',
        occurred_at: '2026-11-03',
      }),
      makeTx({
        id: 'sell_100_nov',
        type: 'transfer',
        amount: 100,
        currency: 'USD',
        account_id: 'wallet_usd',
        to_account_id: 'wallet_ars',
        to_amount: 118000,
        description: 'Venta 100 USD',
        occurred_at: '2026-11-15',
      }),
    ];

    const history = computeMonthlyHistory(accounts, txs, {
      from: '2026-09-01',
      to: '2026-11-30',
      basis: 'cash',
      fxRates,
    });

    expect(history).toEqual([
      {
        month: '2026-09',
        income: 1000000,
        expense: 12500,
        investment: 0,
        usd_savings: 612500,
        saved: 612500,
        savings_capacity: 987500,
        savings_rate: 98.8,
      },
      {
        month: '2026-10',
        income: 800000,
        expense: 60000,
        investment: 0,
        usd_savings: 0,
        saved: 0,
        savings_capacity: 740000,
        savings_rate: 92.5,
      },
      {
        month: '2026-11',
        income: 900000,
        expense: 0,
        investment: 0,
        usd_savings: 0,
        saved: 0,
        savings_capacity: 900000,
        savings_rate: 100,
      },
    ]);

    for (const point of history) {
      const { start, end } = getMonthDateRange(point.month);
      const summary = computePeriodMetrics(accounts, txs, categories, tags, {
        from: start,
        to: end,
        basis: 'cash',
        statementMonth: point.month,
        fxRates,
      });
      expect(summary.income).toBe(point.income);
      expect(summary.expense).toBe(point.expense);
      expect(summary.investment).toBe(point.investment);
      expect(summary.usd_savings).toBe(point.usd_savings);
      expect(summary.savings_total).toBe(point.saved);
      expect(summary.net).toBe(point.savings_capacity);
      expect(summary.savings_rate).toBe(point.savings_rate);
    }
  });
});

describe('batch capture extraction sanitization and exact summation', () => {
  const accounts = [
    { id: 'wallet_ars', type: 'wallet' as const, currency: 'ARS', is_default: 1 },
    { id: 'wallet_usd', type: 'savings' as const, currency: 'USD', is_default: 0 },
  ];
  const categories = [
    { id: 'transporte', type: 'expense' as const },
    { id: 'otros', type: 'expense' as const },
    { id: 'intereses', type: 'income' as const },
    { id: 'otros_ingresos', type: 'income' as const },
  ];

  it('deduplicates overlapping screenshots, excludes transfers/rejected rows, and sums exact cents', () => {
    const res = sanitizeBatchExtraction(
      {
        suggested_type: 'expense',
        suggested_account_id: 'wallet_ars',
        suggested_category_id: 'transporte',
        suggested_description: 'Transporte público',
        suggested_tags: ['#transporte'],
        items: [
          // Image 0 (top scroll)
          {
            image_index: 0,
            date: '2026-11-28',
            time: '00:11',
            merchant: 'Bus Urbano',
            amount: 861.66,
            currency: 'ARS',
            kind: 'expense',
            status: 'approved',
            suggested_include: true,
          },
          {
            image_index: 0,
            date: '2026-11-18',
            time: '17:03',
            merchant: 'Bus Urbano',
            amount: 1002.8,
            currency: 'ARS',
            kind: 'expense',
            status: 'approved',
            suggested_include: true,
          },
          // Image 1 overlaps 18 Nov 17:03 -> MUST be flagged as duplicate
          {
            image_index: 1,
            date: '2026-11-18',
            time: '17:03',
            merchant: 'bus urbano',
            amount: 1002.8,
            currency: 'ARS',
            kind: 'expense',
            status: 'approved',
            suggested_include: true,
          },
          // Same day, DIFFERENT time & same amount -> MUST NOT be flagged as duplicate
          {
            image_index: 1,
            date: '2026-11-18',
            time: '08:38',
            merchant: 'Bus Urbano',
            amount: 1002.8,
            currency: 'ARS',
            kind: 'expense',
            status: 'approved',
            suggested_include: true,
          },
          // Rejected charge -> auto-excluded
          {
            image_index: 1,
            date: '2026-11-17',
            time: '07:40',
            merchant: 'Bus Urbano',
            amount: 861.66,
            currency: 'ARS',
            kind: 'expense',
            status: 'rejected',
            suggested_include: true,
          },
          // Image 2 (subway search): 1 real ride + 1 false-positive person transfer
          {
            image_index: 2,
            date: '2026-11-27',
            time: '20:35',
            merchant: 'Persona Ejemplo',
            detail: 'Transferencia enviada',
            amount: 4000,
            currency: 'ARS',
            kind: 'transfer',
            status: 'approved',
            suggested_include: true,
          },
          {
            image_index: 2,
            date: '2026-11-16',
            time: '15:33',
            merchant: 'Subte Metro',
            amount: 1887,
            currency: 'ARS',
            kind: 'expense',
            status: 'approved',
            suggested_include: true,
          },
        ],
      },
      { accounts, categories, today: '2026-12-02', defaultCurrency: 'ARS' }
    );

    // Included: 861.66 + 1002.80 + 1002.80 + 1887.00 = 4754.26 exact
    expect(res.included_count).toBe(4);
    expect(res.duplicate_count).toBe(1);
    expect(res.excluded_count).toBe(3);
    expect(res.total_amount).toBe(4754.26);
    // Lands on the last day of November (2026-11-30) even though today is 2026-12-02 and last item is Nov 28
    expect(res.suggested_occurred_at).toBe('2026-11-30');
    expect(res.suggested_type).toBe('expense');
    expect(res.suggested_account_id).toBe('wallet_ars');
    expect(res.suggested_category_id).toBe('transporte');
    expect(res.suggested_tags).toEqual(['transporte']);

    expect(res.items[2].is_duplicate).toBe(true);
    expect(res.items[2].included).toBe(false);
    expect(res.items[3].is_duplicate).toBe(false);
    expect(res.items[3].included).toBe(true);
    expect(res.items[4].included).toBe(false);
    expect(res.items[4].exclude_reason).toBe('Rechazado / cancelado');
    expect(res.items[5].included).toBe(false);
    expect(res.items[5].exclude_reason).toBe('Transferencia (distinto al resto)');
  });

  it('keeps untimed identical rows within the same image, deduplicates across images, and handles income batches', () => {
    const res = sanitizeBatchExtraction(
      {
        suggested_type: 'income',
        suggested_category_id: 'intereses',
        suggested_description: 'Rendimientos mensuales',
        items: [
          {
            image_index: 0,
            date: '2026-11-29',
            time: null,
            merchant: 'Rendimiento diario',
            amount: 312.45,
            currency: 'ARS',
            kind: 'income',
            status: 'approved',
            suggested_include: true,
          },
          // Same image, same day, no time -> keep both
          {
            image_index: 0,
            date: '2026-11-29',
            time: null,
            merchant: 'Rendimiento diario',
            amount: 312.45,
            currency: 'ARS',
            kind: 'income',
            status: 'approved',
            suggested_include: true,
          },
          // Different image, same day/merchant/amount -> duplicate across screenshots
          {
            image_index: 1,
            date: '2026-11-29',
            time: null,
            merchant: 'Rendimiento diario',
            amount: 312.45,
            currency: 'ARS',
            kind: 'income',
            status: 'approved',
            suggested_include: true,
          },
          // Mixed currency item -> adds warning and excluded from ARS sum
          {
            image_index: 1,
            date: '2026-11-30',
            time: null,
            merchant: 'Interes USD',
            amount: 5.5,
            currency: 'USD',
            kind: 'income',
            status: 'approved',
            suggested_include: true,
          },
        ],
      },
      { accounts, categories, today: '2026-12-02', defaultCurrency: 'ARS' }
    );

    expect(res.suggested_type).toBe('income');
    expect(res.suggested_category_id).toBe('intereses');
    expect(res.duplicate_count).toBe(1);
    expect(res.total_amount).toBe(624.9);
    expect(res.suggested_occurred_at).toBe('2026-11-30');
    expect(res.warnings.length).toBeGreaterThan(0);
    expect(sumBatchItemsExact(res.items, 'USD')).toBe(5.5);
  });

  it('resolves last calendar day of the target month across 28/29/30/31-day months and majority month', () => {
    expect(
      resolveBatchOccurredAt(
        [
          { date: '2026-02-05', included: true },
          { date: '2026-02-18', included: true },
        ],
        '2026-03-02'
      )
    ).toBe('2026-02-28');

    expect(
      resolveBatchOccurredAt([{ date: '2028-02-10', included: true }], '2028-03-01')
    ).toBe('2028-02-29');

    expect(
      resolveBatchOccurredAt(
        [
          { date: '2026-11-05', included: true },
          { date: '2026-11-18', included: true },
          { date: '2026-12-01', included: true },
        ],
        '2026-12-02'
      )
    ).toBe('2026-11-30');

    expect(
      resolveBatchOccurredAt([{ date: '2027-01-12', included: true }], '2027-02-01')
    ).toBe('2027-01-31');
  });
});

describe('liquidity planner & simulator (computePlannerContext + computeLiquidityPlan)', () => {
  const baseAccounts: Account[] = [
    {
      id: 'wallet_ars',
      name: 'Billetera ARS',
      type: 'wallet',
      currency: 'ARS',
      initial_balance: 600000,
      color: '#009EE3',
      is_default: 1,
      created_at: '2026-01-01',
    },
    {
      id: 'savings_ars',
      name: 'Reservas ARS',
      type: 'savings',
      currency: 'ARS',
      initial_balance: 400000,
      color: '#0EA5E9',
      is_default: 0,
      created_at: '2026-01-01',
    },
    {
      id: 'savings_usd',
      name: 'Ahorro USD',
      type: 'savings',
      currency: 'USD',
      initial_balance: 500,
      color: '#22C55E',
      is_default: 0,
      created_at: '2026-01-01',
    },
    {
      id: 'card_ars',
      name: 'Tarjeta ARS',
      type: 'credit_card',
      currency: 'ARS',
      initial_balance: 0,
      color: '#18181B',
      is_default: 0,
      closing_day: 25,
      due_day: 10,
      created_at: '2026-01-01',
    },
    {
      id: 'card_usd',
      name: 'Tarjeta USD',
      type: 'credit_card',
      currency: 'USD',
      initial_balance: 0,
      color: '#18181B',
      is_default: 0,
      closing_day: 25,
      due_day: 10,
      created_at: '2026-01-01',
    },
  ];

  const makeTx = (
    overrides: Partial<Transaction> &
      Pick<Transaction, 'id' | 'type' | 'amount' | 'account_id' | 'description' | 'occurred_at'>
  ): Transaction => ({
    currency: 'ARS',
    to_account_id: null,
    to_amount: null,
    category_id: null,
    source: 'test',
    raw_input: null,
    telegram_message_id: null,
    installments_total: null,
    first_installment_month: null,
    statement_month: null,
    budget_month: null,
    third_party_name: null,
    linked_group_id: null,
    tags: [],
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  });

  const makePlanned = (
    overrides: Partial<PlannedItem> &
      Pick<PlannedItem, 'id' | 'name' | 'type' | 'amount' | 'target_month'>
  ): PlannedItem => ({
    currency: 'ARS',
    target_date: null,
    account_id: null,
    category_id: null,
    enabled: 1,
    status: 'planned',
    notes: null,
    created_at: '2026-12-01T00:00:00Z',
    ...overrides,
  });

  it('includes 1-pay credit card purchases, deducts directly linked expenses & partial incomes without double-counting, and reconciles final running balance', () => {
    const today = '2026-12-04';
    const txs: Transaction[] = [
      // 1-pay card purchase before closing -> Dec statement (due 2026-12-10)
      makeTx({
        id: 'tc_dec_1',
        type: 'expense',
        amount: 200000,
        account_id: 'card_ars',
        description: 'Supermercado 1 pago',
        occurred_at: '2026-11-10',
      }),
      // 1-pay card purchase AFTER closing (day 28 > 25) -> Jan statement (due 2027-01-10), directly linked to p_vacaciones
      makeTx({
        id: 'tc_jan_flights',
        type: 'expense',
        amount: 300000,
        account_id: 'card_ars',
        description: 'Vuelos 1 pago',
        occurred_at: '2026-11-28',
        planned_item_id: 'p_vacaciones',
      }),
      // Third-party tx must NEVER reduce personal budget even if mistakenly referencing a plan
      makeTx({
        id: 'tc_third_vac',
        type: 'third_party',
        amount: 50000,
        account_id: 'card_ars',
        description: 'Pasaje tercero',
        occurred_at: '2026-11-28',
        third_party_name: 'Tercero A',
        planned_item_id: 'p_vacaciones',
      }),
      // Unlinked liquid expense tagged #vacaciones (another trip) must NOT affect p_vacaciones!
      makeTx({
        id: 'liq_vac_old',
        type: 'expense',
        amount: 80000,
        account_id: 'wallet_ars',
        description: 'Valija otro viaje',
        occurred_at: '2026-10-15',
        tags: ['vacaciones'],
      }),
      // Another unlinked card expense tagged #vacaciones (overlapping trip) must NOT affect p_vacaciones!
      makeTx({
        id: 'tc_vac_later',
        type: 'expense',
        amount: 95000,
        account_id: 'card_ars',
        description: 'Viaje posterior',
        occurred_at: '2026-12-03',
        statement_month: '2027-02',
        tags: ['vacaciones'],
      }),
      // Partial advance on Aguinaldo (100k already received -> reduces remaining Aguinaldo from 450k to 350k)
      makeTx({
        id: 'inc_aguinaldo_part',
        type: 'income',
        amount: 100000,
        account_id: 'wallet_ars',
        description: 'Adelanto aguinaldo',
        occurred_at: '2026-12-02',
        planned_item_id: 'p_aguinaldo',
      }),
      // 6-installment purchase starting 2026-12 -> cuotas 4-6 fall beyond 3-month horizon!
      makeTx({
        id: 'tc_inst_6',
        type: 'expense',
        amount: 300000,
        account_id: 'card_ars',
        description: 'Electrodomestico',
        occurred_at: '2026-11-20',
        installments_total: 6,
        first_installment_month: '2026-12',
      }),
    ];

    const recurring: RecurringItem[] = [
      {
        id: 'rec_net',
        name: 'Internet',
        type: 'expense',
        amount: 30000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        category_id: 'servicios',
        day_of_month: 15,
        start_month: '2026-01',
        active: 1,
        created_at: '2026-01-01',
      },
      {
        id: 'rec_stream',
        name: 'Streaming',
        type: 'expense',
        amount: 15000,
        currency: 'ARS',
        account_id: 'card_ars',
        category_id: 'suscripciones',
        day_of_month: 20,
        start_month: '2026-01',
        active: 1,
        created_at: '2026-01-01',
      },
      {
        id: 'rec_salary',
        name: 'Sueldo',
        type: 'income',
        amount: 900000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        category_id: 'sueldo',
        day_of_month: 1, // day 1 < today (day 4) -> should NOT double-count in Dec!
        start_month: '2026-01',
        active: 1,
        created_at: '2026-01-01',
      },
    ];

    const planned: PlannedItem[] = [
      makePlanned({
        id: 'p_aguinaldo',
        name: 'Aguinaldo',
        type: 'income',
        amount: 450000,
        target_month: '2026-12',
        target_date: '2026-12-18',
      }),
      makePlanned({
        id: 'p_vacaciones',
        name: 'Vacaciones',
        type: 'expense',
        amount: 800000,
        target_month: '2027-01',
        target_date: '2027-01-15',
      }),
      makePlanned({
        id: 'p_regalos',
        name: 'Regalos',
        type: 'expense',
        amount: 120000,
        target_month: '2026-12',
        target_date: '2026-12-22',
      }),
    ];

    const accountsWithBalances = computeAccountBalances(baseAccounts, txs);
    // Wallet ARS = 600k - 80k + 100k = 620k; Reservas ARS = 400k => Base ARS = 1,020,000
    const ctx = computePlannerContext({
      accounts: baseAccounts,
      accountsWithBalances,
      transactions: txs,
      recurringItems: recurring,
      plannedItems: planned,
      today,
    });

    const plan = computeLiquidityPlan(accountsWithBalances, recurring, planned, ctx, {
      today,
      horizonMonths: 3,
      includeRecurringIncomes: false,
      fxRates: { usd_to_ars: 1200, brl_to_ars: 210 },
    });

    expect(plan.base_liquidity_ars).toBe(1020000);
    expect(plan.selected_account_ids).toEqual(['wallet_ars', 'savings_ars']);

    // Check Vacaciones evaluation: linked = 300k (1 tx, ignores third_party & unlinked #vacaciones), remaining = 500k
    const vacEval = plan.planned_evaluations.find((e) => e.item.id === 'p_vacaciones')!;
    expect(vacEval.linked_count).toBe(1);
    expect(vacEval.linked_ars).toBe(300000);
    expect(vacEval.remaining_ars).toBe(500000);
    expect(vacEval.progress_pct).toBe(38);
    expect(vacEval.is_over_budget).toBe(false);

    // Check Aguinaldo evaluation: linked = 100k (1 tx), remaining = 350k (symmetric deduction!)
    const agEval = plan.planned_evaluations.find((e) => e.item.id === 'p_aguinaldo')!;
    expect(agEval.linked_count).toBe(1);
    expect(agEval.linked_ars).toBe(100000);
    expect(agEval.remaining_ars).toBe(350000);
    expect(agEval.is_over_budget).toBe(false);

    // Card statements in 3m horizon (Dec, Jan, Feb): 265k + 415k + 160k = 840k
    expect(plan.card_statements_total_ars).toBe(840000);

    // Card statement structured breakdown includes 1-pay (incl. third-party), installments and unposted recurring
    const janCardStmt = ctx.upcoming_card_statements.find(
      (s) => s.account_id === 'card_ars' && s.statement_month === '2027-01'
    )!;
    expect(janCardStmt.breakdown).toEqual([
      { kind: 'one_pay', label: 'Vuelos 1 pago', amount: 300000 },
      {
        kind: 'one_pay',
        label: 'Pasaje tercero',
        amount: 50000,
        is_third_party: true,
        third_party_name: 'Tercero A',
      },
      {
        kind: 'installment',
        label: 'Electrodomestico',
        amount: 50000,
        installment_number: 2,
        installments_total: 6,
      },
      { kind: 'recurring', label: 'Streaming', amount: 15000 },
    ]);

    // Beyond horizon (Mar, Apr, May): 3 statements * (50k inst + 15k Streaming) = 195k
    expect(plan.beyond_horizon_card_count).toBe(3);
    expect(plan.beyond_horizon_card_ars).toBe(195000);

    // Liquid recurring expenses (Internet 30k on day 15 in Dec, Jan, Feb) = 90k
    expect(plan.recurring_expenses_total_ars).toBe(90000);
    expect(plan.recurring_incomes_total_ars).toBe(0);

    // Planned expenses remaining = 500k (Vacaciones) + 120k (Regalos) = 620k
    expect(plan.planned_expenses_remaining_ars).toBe(620000);
    // Planned incomes remaining = 350k (450k - 100k already received!)
    expect(plan.planned_incomes_total_ars).toBe(350000);

    // Conservative free today = 1,020k - 840k - 90k - 620k = -530k
    expect(plan.free_today_conservative_ars).toBe(-530000);
    // Projected with plan = -530k + 350k = -180k (exact same net projection — zero double-counting of the 100k advance!)
    expect(plan.projected_with_plan_ars).toBe(-180000);
    expect(plan.timeline[plan.timeline.length - 1].running_balance_ars).toBe(
      plan.projected_with_plan_ars
    );

    // Now turn ON recurring incomes -> Sueldo (day 1) adds Jan & Feb ONLY (+1.8M, NOT Dec!)
    const withSalary = computeLiquidityPlan(accountsWithBalances, recurring, planned, ctx, {
      today,
      horizonMonths: 3,
      includeRecurringIncomes: true,
      fxRates: { usd_to_ars: 1200, brl_to_ars: 210 },
    });
    expect(withSalary.recurring_incomes_total_ars).toBe(1800000);
    // Conservative free today MUST remain identical (-530k)!
    expect(withSalary.free_today_conservative_ars).toBe(-530000);
    expect(withSalary.projected_with_plan_ars).toBe(1620000);
    expect(withSalary.timeline[withSalary.timeline.length - 1].running_balance_ars).toBe(1620000);
  });

  it('detects chronological cash dips before an expected income and handles over-budget linked expenses & USD account opt-in', () => {
    const today = '2026-12-04';
    const txs: Transaction[] = [
      makeTx({
        id: 'big_card',
        type: 'expense',
        amount: 1100000,
        account_id: 'card_ars',
        description: 'Resumen alto',
        occurred_at: '2026-11-15',
      }),
      makeTx({
        id: 'over_plan_tx',
        type: 'expense',
        amount: 250000,
        account_id: 'wallet_ars',
        description: 'Compra excedida',
        occurred_at: '2026-12-02',
        planned_item_id: 'p_regalos_over',
      }),
    ];

    const planned: PlannedItem[] = [
      makePlanned({
        id: 'p_aguinaldo',
        name: 'Aguinaldo',
        type: 'income',
        amount: 600000,
        target_month: '2026-12',
        target_date: '2026-12-18',
      }),
      makePlanned({
        id: 'p_regalos_over',
        name: 'Regalos',
        type: 'expense',
        amount: 200000,
        target_month: '2026-12',
      }),
      // Disabled USD item should NOT trigger missing_fx_currencies when USD rate is absent
      makePlanned({
        id: 'p_disabled_usd',
        name: 'Opcional USD',
        type: 'expense',
        amount: 100,
        currency: 'USD',
        target_month: '2026-12',
        enabled: 0,
      }),
    ];

    const accountsWithBalances = computeAccountBalances(baseAccounts, txs);
    // Base ARS = (600k - 250k) + 400k = 750k
    const ctx = computePlannerContext({
      accounts: baseAccounts,
      accountsWithBalances,
      transactions: txs,
      recurringItems: [],
      plannedItems: planned,
      today,
    });

    const plan = computeLiquidityPlan(accountsWithBalances, [], planned, ctx, {
      today,
      horizonMonths: 1,
      fxRates: null,
    });

    // Over-budget plan has 0 remaining and is flagged over budget
    const overEval = plan.planned_evaluations.find((e) => e.item.id === 'p_regalos_over')!;
    expect(overEval.linked_count).toBe(1);
    expect(overEval.linked_ars).toBe(250000);
    expect(overEval.remaining_ars).toBe(0);
    expect(overEval.is_over_budget).toBe(true);
    expect(overEval.over_budget_ars).toBe(50000);
    expect(plan.missing_fx_currencies).toEqual([]);

    // Dec 10 card (-1.1M) drops balance from 750k to -350k; Dec 18 Aguinaldo (+600k) brings it to +250k!
    expect(plan.projected_with_plan_ars).toBe(250000);
    expect(plan.has_cash_dip).toBe(true);
    expect(plan.min_balance_ars).toBe(-350000);
    expect(plan.min_balance_date).toBe('2026-12-10');

    // Opting in USD savings (500 USD * 1200 = +600k -> base 1.35M) eliminates the dip!
    const withUsd = computeLiquidityPlan(accountsWithBalances, [], planned, ctx, {
      today,
      horizonMonths: 1,
      selectedAccountIds: ['wallet_ars', 'savings_ars', 'savings_usd'],
      fxRates: { usd_to_ars: 1200 },
    });
    expect(withUsd.base_liquidity_ars).toBe(1350000);
    expect(withUsd.has_cash_dip).toBe(false);
    expect(withUsd.min_balance_ars).toBe(250000);
    expect(withUsd.projected_with_plan_ars).toBe(850000);
  });

  it('sanitizes planned_item_id in Gemini intents strictly by active status and matching type', () => {
    const activePlans: PlannedItem[] = [
      makePlanned({
        id: 'p_costa',
        name: 'Finde largo costa',
        type: 'expense',
        amount: 300000,
        target_month: '2026-12',
      }),
      makePlanned({
        id: 'p_aguinaldo',
        name: 'Aguinaldo',
        type: 'income',
        amount: 500000,
        target_month: '2026-12',
      }),
      makePlanned({
        id: 'p_closed',
        name: 'Viaje cerrado',
        type: 'expense',
        amount: 100000,
        target_month: '2026-11',
        status: 'completed',
      }),
    ];
    const cats: Category[] = [
      { id: 'viajes', name: 'Viajes / Vacaciones', icon: '✈️', type: 'expense', color: '#38BDF8' },
      { id: 'otros', name: 'Otros', icon: '📦', type: 'both', color: '#9E9E9E' },
    ];

    const res = sanitizeParsedIntent(
      {
        intent: 'record',
        transactions: [
          {
            type: 'expense',
            amount: 45000,
            currency: 'ARS',
            account_id: 'wallet_ars',
            category_id: 'viajes',
            description: 'Nafta ruta',
            planned_item_id: 'p_costa',
          },
          {
            type: 'expense',
            amount: 10000,
            currency: 'ARS',
            account_id: 'wallet_ars',
            category_id: 'viajes',
            description: 'Tipo incompatible',
            planned_item_id: 'p_aguinaldo',
          },
          {
            type: 'expense',
            amount: 12000,
            currency: 'ARS',
            account_id: 'wallet_ars',
            category_id: 'viajes',
            description: 'Plan cerrado',
            planned_item_id: 'p_closed',
          },
        ],
      },
      {
        accounts: baseAccounts,
        categories: cats,
        plannedItems: activePlans,
        today: '2026-12-06',
      }
    );

    expect(res.transactions[0].planned_item_id).toBe('p_costa');
    expect(res.transactions[1].planned_item_id).toBeNull();
    expect(res.transactions[2].planned_item_id).toBeNull();
  });

  it('rolls up plan-linked liquid & card-paid expenses into the Plan category in by_category while preserving raw breakdown in by_category_raw', () => {
    const cats: Category[] = [
      { id: 'viajes', name: 'Viajes / Vacaciones', icon: '✈️', type: 'expense', color: '#38BDF8' },
      { id: 'auto', name: 'Auto', icon: '🚗', type: 'expense', color: '#A855F7' },
      { id: 'salidas_social', name: 'Salidas / Social', icon: '🥂', type: 'expense', color: '#84CC16' },
      { id: 'compras', name: 'Compras', icon: '🛍️', type: 'expense', color: '#0EA5E9' },
      { id: 'otros', name: 'Otros', icon: '📦', type: 'both', color: '#9E9E9E' },
    ];

    const plans: PlannedItem[] = [
      // Completed plan with category_id = 'viajes' MUST still roll up historically!
      makePlanned({
        id: 'p_trip',
        name: 'Finde costa',
        type: 'expense',
        amount: 300000,
        target_month: '2026-12',
        category_id: 'viajes',
        status: 'completed',
      }),
      // Plan with category_id = null MUST keep each transaction's own category
      makePlanned({
        id: 'p_uncat',
        name: 'Varios hogar',
        type: 'expense',
        amount: 50000,
        target_month: '2026-12',
        category_id: null,
      }),
    ];

    const txs: Transaction[] = [
      // Regular non-plan auto expense in Dec
      makeTx({
        id: 'reg_auto',
        type: 'expense',
        amount: 20000,
        account_id: 'wallet_ars',
        category_id: 'auto',
        description: 'Lavado auto',
        occurred_at: '2026-12-03',
      }),
      // Trip liquid expense (auto) linked to p_trip -> rolls up to viajes
      makeTx({
        id: 'trip_nafta',
        type: 'expense',
        amount: 171000,
        account_id: 'wallet_ars',
        category_id: 'auto',
        description: 'Nafta ruta',
        occurred_at: '2026-12-08',
        planned_item_id: 'p_trip',
      }),
      // Trip card expense (salidas_social) in Nov paid in Dec statement -> rolls up to viajes in cash mode!
      makeTx({
        id: 'trip_cena_tc',
        type: 'expense',
        amount: 142000,
        account_id: 'card_ars',
        category_id: 'salidas_social',
        description: 'Salidas a comer',
        occurred_at: '2026-11-20',
        statement_month: '2026-12',
        planned_item_id: 'p_trip',
      }),
      makeTx({
        id: 'pay_dec_stmt',
        type: 'transfer',
        amount: 142000,
        account_id: 'wallet_ars',
        to_account_id: 'card_ars',
        description: 'Pago resumen Dic',
        occurred_at: '2026-12-09',
        statement_month: '2026-12',
      }),
      // Expense linked to plan WITHOUT category_id -> stays in compras
      makeTx({
        id: 'uncat_plan_tx',
        type: 'expense',
        amount: 38000,
        account_id: 'wallet_ars',
        category_id: 'compras',
        description: 'Herramienta',
        occurred_at: '2026-12-08',
        planned_item_id: 'p_uncat',
      }),
    ];

    const summary = computePeriodMetrics(baseAccounts, txs, cats, [], {
      from: '2026-12-01',
      to: '2026-12-31',
      basis: 'cash',
      statementMonth: '2026-12',
      plannedItems: plans,
      today: '2026-12-10',
    });

    // Rolled-up default: viajes = 171k + 142k = 313k; compras = 38k; auto = 20k (regular only!)
    expect(summary.by_category.map((c) => [c.category_id, c.total])).toEqual([
      ['viajes', 313000],
      ['compras', 38000],
      ['auto', 20000],
    ]);

    // Raw internal breakdown preserved for toggle
    expect(summary.by_category_raw?.map((c) => [c.category_id, c.total])).toEqual([
      ['auto', 191000],
      ['salidas_social', 142000],
      ['compras', 38000],
    ]);

    // Card-paid statement item carries planned_item_id for cross-filtering
    expect(summary.paid_statement_items).toHaveLength(1);
    expect(summary.paid_statement_items[0].planned_item_id).toBe('p_trip');
    expect(summary.paid_statement_items[0].category_id).toBe('salidas_social');
  });

  it('does not flag foreign-currency plan as over-budget when FX rate is missing (backend + web parity)', () => {
    const usdPlan = makePlanned({
      id: 'p_usd_trip',
      name: 'Viaje exterior',
      type: 'expense',
      amount: 500,
      currency: 'USD',
      target_month: '2026-12',
    });

    const ctx: PlannerContext = {
      upcoming_card_statements: [],
      posted_current_month_recurring_ids: [],
      planned_linked_totals: {
        p_usd_trip: { ars: 150000, usd: 0, brl: 0, count: 1 },
      },
    };

    const opts = {
      today: '2026-12-08',
      horizonMonths: 3 as const,
      selectedAccountIds: ['wallet_ars'],
      fx: {
        usd_to_ars: null,
        brl_to_ars: null,
        usd_source: 'mep' as const,
        usd_manual_rate: null,
        brl_manual_rate: null,
        source_label: 'Sin cotización',
        updated_at: null,
        is_fallback: false,
      },
    };

    const accountsWithBal = computeAccountBalances(baseAccounts, []);
    const be = computeLiquidityPlan(accountsWithBal, [], [usdPlan], ctx, opts);
    const fe = webComputeLiquidityPlan(accountsWithBal, [], [usdPlan], ctx, opts);

    expect(be.planned_evaluations).toHaveLength(1);
    expect(be.planned_evaluations[0].missing_fx).toBe(true);
    expect(be.planned_evaluations[0].is_over_budget).toBe(false);
    expect(be.planned_evaluations[0].over_budget_ars).toBe(0);
    expect(be.planned_evaluations[0].progress_pct).toBeNull();
    expect(fe.planned_evaluations[0]).toEqual(be.planned_evaluations[0]);
  });

  it('uses strict occurred_at for recurring cashflow, keeps unpaid undated liquid expenses, supports scheduled plan commitments, and deducts living estimate cleanly (backend + web parity)', () => {
    const today = '2026-12-21';
    const recurring: RecurringItem[] = [
      {
        id: 'rec_sueldo',
        name: 'Sueldo',
        type: 'income',
        amount: 1800000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        category_id: 'sueldo',
        day_of_month: 30,
        start_month: '2026-12',
        active: 1,
        created_at: '2026-12-01',
      },
      {
        id: 'rec_pelu',
        name: 'Peluqueria',
        type: 'expense',
        amount: 20000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        category_id: 'cuidado_personal',
        day_of_month: null,
        start_month: '2026-12',
        active: 1,
        created_at: '2026-12-01',
      },
      {
        id: 'rec_wifi',
        name: 'Wifi hogar',
        type: 'expense',
        amount: 35000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        category_id: 'servicios',
        day_of_month: null,
        start_month: '2026-12',
        active: 1,
        created_at: '2026-12-01',
      },
    ];

    const planned: PlannedItem[] = [
      makePlanned({
        id: 'p_aguinaldo',
        name: 'Aguinaldo',
        type: 'income',
        amount: 475000,
        target_month: '2026-12',
        target_date: '2026-12-11',
      }),
      makePlanned({
        id: 'p_trip',
        name: 'Viaje Verano 2027',
        type: 'expense',
        amount: 2000000,
        target_month: '2027-03',
      }),
    ];

    const commitments = [
      {
        id: 'c_hotel2',
        planned_item_id: 'p_trip',
        label: 'Hotel 2 (TC prestada)',
        amount: 350000,
        currency: 'ARS' as const,
        due_date: '2027-01-09',
        status: 'pending' as const,
        paid_transaction_id: null,
        created_at: '2026-12-20',
      },
    ];

    const txs: Transaction[] = [
      // Prior month salary with budget_month = 2026-12 MUST NOT suppress Dec 30 Sueldo!
      makeTx({
        id: 'tx_nov_sal',
        type: 'income',
        amount: 950000,
        account_id: 'wallet_ars',
        category_id: 'sueldo',
        description: 'Sueldo',
        occurred_at: '2026-11-26',
        budget_month: '2026-12',
      }),
      // Plan-linked Aguinaldo in category 'sueldo' MUST NOT suppress Sueldo either!
      makeTx({
        id: 'tx_agui',
        type: 'income',
        amount: 475000,
        account_id: 'wallet_ars',
        category_id: 'sueldo',
        description: 'Aguinaldo',
        occurred_at: '2026-12-16',
        planned_item_id: 'p_aguinaldo',
      }),
      // Peluqueria already paid in Dec -> matched & excluded from Dec pending expenses
      makeTx({
        id: 'tx_pelu',
        type: 'expense',
        amount: 23000,
        account_id: 'wallet_ars',
        category_id: 'cuidado_personal',
        description: 'peluqueria',
        occurred_at: '2026-12-04',
      }),
      // Hotel 1 paid in Dec linked to p_trip (439k) -> excluded from variable living spend!
      makeTx({
        id: 'tx_hotel1',
        type: 'expense',
        amount: 439000,
        account_id: 'wallet_ars',
        category_id: 'viajes',
        description: 'Hotel 1 PIX',
        occurred_at: '2026-12-10',
        planned_item_id: 'p_trip',
      }),
      // Variable spending in prior months (Oct 180k, Nov 220k -> avg 200k) and Dec (80k)
      makeTx({
        id: 'tx_var_oct',
        type: 'expense',
        amount: 180000,
        account_id: 'wallet_ars',
        category_id: 'supermercado',
        description: 'Super octubre',
        occurred_at: '2026-10-12',
      }),
      makeTx({
        id: 'tx_var_nov',
        type: 'expense',
        amount: 220000,
        account_id: 'wallet_ars',
        category_id: 'supermercado',
        description: 'Super noviembre',
        occurred_at: '2026-11-12',
      }),
      makeTx({
        id: 'tx_var_dec',
        type: 'expense',
        amount: 80000,
        account_id: 'wallet_ars',
        category_id: 'supermercado',
        description: 'Super diciembre',
        occurred_at: '2026-12-12',
      }),
    ];

    const accountsWithBal = computeAccountBalances(baseAccounts, txs);
    const ctx = computePlannerContext({
      accounts: baseAccounts,
      accountsWithBalances: accountsWithBal,
      transactions: txs,
      recurringItems: recurring,
      plannedItems: planned,
      plannedCommitments: commitments,
      thirdPartyPendingArs: 50000,
      fxRates: { usd_to_ars: 1200, brl_to_ars: 210 },
      today,
    });

    // Only rec_pelu matched in Dec; rec_sueldo (Dec 30) and rec_wifi (unpaid undated) did NOT match!
    expect(ctx.posted_current_month_recurring_ids).toEqual(['rec_pelu']);
    expect(ctx.matched_current_month_recurring).toHaveLength(1);
    expect(ctx.matched_current_month_recurring?.[0].matched_occurred_at).toBe('2026-12-04');
    expect(ctx.suggested_living_estimate_ars).toBe(200000);
    expect(ctx.suggested_living_months_count).toBe(2);
    expect(ctx.current_month_variable_spent_ars).toBe(80000);
    expect(ctx.third_party_pending_ars).toBe(50000);

    // 3-month horizon (Dec, Jan, Feb) with living estimate ON (200k/mo):
    const opts3m = {
      today,
      horizonMonths: 3 as const,
      includeRecurringIncomes: true,
      livingEstimateEnabled: true,
      livingEstimateArs: 200000,
      fxRates: { usd_to_ars: 1200, brl_to_ars: 210 },
      fx: { usd_to_ars: 1200, brl_to_ars: 210 },
    };
    const be3 = computeLiquidityPlan(accountsWithBal, recurring, planned, ctx, opts3m);
    const fe3 = webComputeLiquidityPlan(accountsWithBal, recurring, planned, ctx, opts3m);

    // Dec 30 + Jan 30 + Feb 28 Sueldo = 5,400,000 (Dec Sueldo IS included!)
    expect(be3.recurring_incomes_total_ars).toBe(5400000);
    // Unpaid undated Wifi IS included in Dec (35k) + Jan (35k+20k) + Feb (35k+20k) = 145k
    expect(be3.recurring_expenses_total_ars).toBe(145000);
    // Hotel 2 scheduled commitment (350k on 2027-01-09) appears in 3m horizon; floating 1,211,000 (Mar 2027) is beyond 3m!
    expect(be3.planned_expenses_remaining_ars).toBe(350000);
    expect(be3.beyond_horizon_planned_count).toBe(1);
    expect(be3.beyond_horizon_planned_ars).toBe(1211000);
    // Living estimate: Dec remaining (200k - 80k = 120k) + Jan (200k) + Feb (200k) = 520k
    expect(be3.living_estimate_total_ars).toBe(520000);
    // Current month outflows = Wifi (35k) + Dec living remaining (120k) = 155k
    expect(be3.current_month_outflows_ars).toBe(155000);
    expect(be3.monthly_groups.map((g) => g.month)).toEqual(['2026-12', '2027-01', '2027-02']);
    expect(be3.monthly_groups[2].closing_balance_ars).toBe(be3.projected_with_plan_ars);
    expect(fe3).toEqual(be3);

    // 6-month horizon includes BOTH Hotel 2 (Jan 9: 350k) AND floating remainder (Mar 2027: 1,211k) = 1,561k!
    const be6 = computeLiquidityPlan(accountsWithBal, recurring, planned, ctx, {
      ...opts3m,
      horizonMonths: 6,
    });
    expect(be6.planned_expenses_remaining_ars).toBe(1561000);
    expect(be6.beyond_horizon_planned_count).toBe(0);
    expect(be6.beyond_horizon_planned_ars).toBe(0);
  });

  it('includes 1-pago credit card purchases in computeFutureProjection, deduplicates posted card recurrings, and skips paid statements', () => {
    const accounts: Account[] = [
      {
        id: 'wallet_ars',
        name: 'Billetera',
        type: 'wallet',
        currency: 'ARS',
        initial_balance: 500000,
        closing_day: null,
        due_day: null,
        is_default: 1,
        color: '#22c55e',
        created_at: '2026-01-01',
      },
      {
        id: 'card_ars',
        name: 'Tarjeta ARS',
        type: 'credit_card',
        currency: 'ARS',
        initial_balance: 0,
        closing_day: 25,
        due_day: 9,
        is_default: 0,
        color: '#a855f7',
        created_at: '2026-01-01',
      },
      {
        id: 'card_usd',
        name: 'Tarjeta USD',
        type: 'credit_card',
        currency: 'USD',
        initial_balance: 0,
        closing_day: 25,
        due_day: 9,
        is_default: 0,
        color: '#3b82f6',
        created_at: '2026-01-01',
      },
      {
        id: 'card_paid',
        name: 'Tarjeta Prepaga',
        type: 'credit_card',
        currency: 'ARS',
        initial_balance: 0,
        closing_day: 25,
        due_day: 9,
        is_default: 0,
        color: '#f59e0b',
        created_at: '2026-01-01',
      },
    ];

    const txs: Transaction[] = [
      // 1-pago ARS with explicit statement_month = 2027-01
      makeTx({
        id: 'tx_gift_1pay',
        type: 'expense',
        amount: 16000,
        currency: 'ARS',
        account_id: 'card_ars',
        description: 'Regalo juego',
        occurred_at: '2026-12-16',
        statement_month: '2027-01',
      }),
      // 1-pago ARS without explicit statement_month: occurred Dec 10 (<= closing 25) -> 2027-01
      makeTx({
        id: 'tx_cinema_1pay',
        type: 'expense',
        amount: 24500,
        currency: 'ARS',
        account_id: 'card_ars',
        description: 'Entradas cine',
        occurred_at: '2026-12-10',
      }),
      // 1-pago ARS after closing_day (Dec 28 > 25) -> 2027-02
      makeTx({
        id: 'tx_after_close',
        type: 'expense',
        amount: 10000,
        currency: 'ARS',
        account_id: 'card_ars',
        description: 'Compra fin de año',
        occurred_at: '2026-12-28',
      }),
      // 3-installment purchase starting 2027-01
      makeTx({
        id: 'tx_gift_3q',
        type: 'expense',
        amount: 30000,
        currency: 'ARS',
        account_id: 'card_ars',
        description: 'Regalo cuotas',
        occurred_at: '2026-12-16',
        installments_total: 3,
        first_installment_month: '2027-01',
      }),
      // Already-posted USD card recurring for 2027-01 (must NOT be double-counted with recurring!)
      makeTx({
        id: 'tx_stream_usd',
        type: 'expense',
        amount: 5,
        currency: 'USD',
        account_id: 'card_usd',
        description: 'Streaming Pro',
        occurred_at: '2026-12-05',
        statement_month: '2027-01',
      }),
      // Extra 1-pago USD charge for 2027-01
      makeTx({
        id: 'tx_domain_usd',
        type: 'expense',
        amount: 7,
        currency: 'USD',
        account_id: 'card_usd',
        description: 'Dominio anual',
        occurred_at: '2026-12-12',
        statement_month: '2027-01',
      }),
      // Card whose 2027-01 statement is already fully paid
      makeTx({
        id: 'tx_prepaid_charge',
        type: 'expense',
        amount: 12000,
        currency: 'ARS',
        account_id: 'card_paid',
        description: 'Cargo adelantado',
        occurred_at: '2026-12-02',
        statement_month: '2027-01',
      }),
      makeTx({
        id: 'tx_prepaid_pay',
        type: 'transfer',
        amount: 12000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        to_account_id: 'card_paid',
        description: 'Pago adelantado Ene',
        occurred_at: '2026-12-18',
        statement_month: '2027-01',
      }),
    ];

    const recurring: RecurringItem[] = [
      {
        id: 'rec_stream_usd',
        name: 'Streaming Pro',
        type: 'expense',
        amount: 5,
        currency: 'USD',
        account_id: 'card_usd',
        category_id: 'suscripciones',
        day_of_month: 5,
        start_month: '2027-01',
        active: 1,
        created_at: '2026-11-01',
      },
      {
        id: 'rec_wifi',
        name: 'Internet hogar',
        type: 'expense',
        amount: 35000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        category_id: 'servicios',
        day_of_month: 10,
        start_month: '2027-01',
        active: 1,
        created_at: '2026-11-01',
      },
    ];

    const proj = computeFutureProjection(
      txs,
      recurring,
      100000,
      '2027-01',
      2,
      { usd_to_ars: 1500 },
      accounts
    );

    const jan = proj.months[0];
    const feb = proj.months[1];

    // Jan 2027:
    // - 1-pago ARS: 16,000 + 24,500 = 40,500 (excludes paid card_paid 12,000 and after-close 10,000)
    // - 1-pago USD: 5 (Streaming Pro) + 7 (Dominio anual) = 12 USD
    // - Installments ARS: 10,000
    // - Recurring ARS: 35,000 (Internet hogar)
    // - Recurring USD: 0 (Streaming Pro already posted as 1-pago -> deduplicated!)
    // - FX estimated ARS: 12 * 1500 = 18,000
    // - Total committed: 40,500 + 10,000 + 35,000 + 18,000 = 103,500
    expect(jan.card_one_pay.map((c) => c.transaction_id).sort()).toEqual([
      'tx_cinema_1pay',
      'tx_domain_usd',
      'tx_gift_1pay',
      'tx_stream_usd',
    ]);
    expect(jan.card_one_pay_total_amount).toBe(40500);
    expect(jan.card_one_pay_usd_total_amount).toBe(12);
    expect(jan.installments_total_amount).toBe(10000);
    expect(jan.recurring.map((r) => r.id)).toEqual(['rec_wifi']);
    expect(jan.recurring_usd_total_amount).toBe(0);
    expect(jan.fx_estimated_ars).toBe(18000);
    expect(jan.total_committed).toBe(103500);
    expect(proj.next_month_coverage_delta).toBe(-3500);

    // Feb 2027:
    // - 1-pago ARS: 10,000 (after closing_day)
    // - Installments ARS: 10,000
    // - Recurring: Internet hogar (35,000 ARS) + Streaming Pro (5 USD -> 7,500 ARS)
    // - Total committed: 10,000 + 10,000 + 35,000 + 7,500 = 62,500
    expect(feb.card_one_pay.map((c) => c.transaction_id)).toEqual(['tx_after_close']);
    expect(feb.card_one_pay_total_amount).toBe(10000);
    expect(feb.recurring.map((r) => r.id).sort()).toEqual(['rec_stream_usd', 'rec_wifi']);
    expect(feb.fx_estimated_ars).toBe(7500);
    expect(feb.total_committed).toBe(62500);
  });

  it('does not attach unposted card recurring items to overdue statements in computePlannerContext (parity with overdue alerts)', () => {
    const today = '2026-12-22';
    const accounts: Account[] = [
      {
        id: 'wallet_ars',
        name: 'Billetera ARS',
        type: 'wallet',
        currency: 'ARS',
        initial_balance: 500000,
        closing_day: null,
        due_day: null,
        is_default: 1,
        color: '#22c55e',
        created_at: '2026-01-01',
      },
      {
        id: 'card_ars',
        name: 'Tarjeta ARS',
        type: 'credit_card',
        currency: 'ARS',
        initial_balance: 0,
        closing_day: 23,
        due_day: 9,
        is_default: 0,
        color: '#2563eb',
        created_at: '2026-01-01',
      },
    ];

    // Dec statement (due 2026-12-09) has 22,605.16 billed and a 10,000 partial payment -> 12,605.16 overdue
    const txs: Transaction[] = [
      makeTx({
        id: 'tx_nov_charge',
        type: 'expense',
        amount: 22605.16,
        currency: 'ARS',
        account_id: 'card_ars',
        description: 'Consumo noviembre',
        occurred_at: '2026-11-15',
        statement_month: '2026-12',
      }),
      makeTx({
        id: 'tx_dec_partial',
        type: 'transfer',
        amount: 10000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        to_account_id: 'card_ars',
        description: 'Pago parcial dic',
        occurred_at: '2026-12-21',
        statement_month: '2026-12',
      }),
    ];

    // Active card recurring starting Dec 2026 that was never posted to Dec statement
    const recurring: RecurringItem[] = [
      {
        id: 'rec_club',
        name: 'Cuota club',
        type: 'expense',
        amount: 23600,
        currency: 'ARS',
        account_id: 'card_ars',
        category_id: 'suscripciones',
        day_of_month: 10,
        start_month: '2026-12',
        active: 1,
        created_at: '2026-11-01',
      },
    ];

    const accountsWithBal = computeAccountBalances(accounts, txs);
    const overdueAlerts = computeOverdueCardAlerts(accounts, txs, today);
    const ctx = computePlannerContext({
      accounts,
      accountsWithBalances: accountsWithBal,
      transactions: txs,
      recurringItems: recurring,
      plannedItems: [],
      plannedCommitments: [],
      thirdPartyPendingArs: 0,
      fxRates: { usd_to_ars: 1500, brl_to_ars: 250 },
      today,
    });

    const decEntry = ctx.upcoming_card_statements.find(
      (s) => s.account_id === 'card_ars' && s.statement_month === '2026-12'
    );
    expect(decEntry).toBeDefined();
    expect(decEntry!.is_overdue).toBe(true);
    expect(decEntry!.remaining_due).toBe(12605.16);
    expect(decEntry!.unposted_recurring_total).toBe(0);
    expect(decEntry!.unposted_recurring_count).toBe(0);
    expect(decEntry!.remaining_due).toBe(overdueAlerts[0].remaining_due);

    // Future non-overdue statement (2027-01, due 2027-01-09) STILL projects the unposted recurring item!
    const janEntry = ctx.upcoming_card_statements.find(
      (s) => s.account_id === 'card_ars' && s.statement_month === '2027-01'
    );
    expect(janEntry).toBeDefined();
    expect(janEntry!.is_overdue).toBe(false);
    expect(janEntry!.unposted_recurring_total).toBe(23600);
    expect(janEntry!.unposted_recurring_count).toBe(1);
  });
});

describe('proactive credit card due-date alerts (src/cardAlerts)', () => {
  it('detects overdue, due_today, cross-month upcoming, unposted USD subscriptions, and deduplicates with 90-day pruning', () => {
    const accounts: Account[] = [
      {
        id: 'wallet_ars',
        name: 'Billetera ARS',
        type: 'wallet',
        currency: 'ARS',
        initial_balance: 500000,
        color: '#009EE3',
        is_default: 1,
        due_day: null,
        closing_day: null,
        created_at: '2026-01-01',
      },
      {
        id: 'card_jan1',
        name: 'Visa ARS',
        type: 'credit_card',
        currency: 'ARS',
        initial_balance: 0,
        color: '#2563EB',
        is_default: 0,
        due_day: 1,
        closing_day: 20,
        created_at: '2026-01-01',
      },
      {
        id: 'card_today',
        name: 'Mastercard ARS',
        type: 'credit_card',
        currency: 'ARS',
        initial_balance: 0,
        color: '#7C3AED',
        is_default: 0,
        due_day: 29,
        closing_day: 15,
        created_at: '2026-01-01',
      },
      {
        id: 'card_usd',
        name: 'Visa USD',
        type: 'credit_card',
        currency: 'USD',
        initial_balance: 0,
        color: '#0D9488',
        is_default: 0,
        due_day: 31,
        closing_day: 20,
        created_at: '2026-01-01',
      },
      {
        id: 'card_nodue',
        name: 'Tarjeta Sin Vto',
        type: 'credit_card',
        currency: 'ARS',
        initial_balance: 0,
        color: '#64748B',
        is_default: 0,
        due_day: null,
        closing_day: null,
        created_at: '2026-01-01',
      },
    ];

    const txs: Transaction[] = [
      // Overdue November statement on card_jan1 (due 2026-11-01, unpaid)
      {
        id: 'tx_ov',
        type: 'expense',
        amount: 45000,
        currency: 'ARS',
        account_id: 'card_jan1',
        to_account_id: null,
        to_amount: null,
        category_id: 'compras',
        description: 'Compra vieja',
        occurred_at: '2026-10-10',
        source: 'web',
        raw_input: null,
        telegram_message_id: null,
        installments_total: null,
        first_installment_month: null,
        statement_month: '2026-11',
        budget_month: null,
        third_party_name: null,
        linked_group_id: null,
        tags: [],
        created_at: '2026-10-10',
      },
      // Cross-month upcoming statement on card_jan1 (due 2027-01-01 -> 3 days from 2026-12-29)
      {
        id: 'tx_next_m',
        type: 'expense',
        amount: 80000,
        currency: 'ARS',
        account_id: 'card_jan1',
        to_account_id: null,
        to_amount: null,
        category_id: 'supermercado',
        description: 'Compra dic',
        occurred_at: '2026-12-05',
        source: 'web',
        raw_input: null,
        telegram_message_id: null,
        installments_total: null,
        first_installment_month: null,
        statement_month: '2027-01',
        budget_month: null,
        third_party_name: null,
        linked_group_id: null,
        tags: [],
        created_at: '2026-12-05',
      },
      // Due today (2026-12-29) on card_today with partial payment (100k - 40k = 60k remaining)
      {
        id: 'tx_today_exp',
        type: 'expense',
        amount: 100000,
        currency: 'ARS',
        account_id: 'card_today',
        to_account_id: null,
        to_amount: null,
        category_id: 'ropa',
        description: 'Ropa',
        occurred_at: '2026-11-25',
        source: 'web',
        raw_input: null,
        telegram_message_id: null,
        installments_total: null,
        first_installment_month: null,
        statement_month: '2026-12',
        budget_month: null,
        third_party_name: null,
        linked_group_id: null,
        tags: [],
        created_at: '2026-11-25',
      },
      {
        id: 'tx_today_part',
        type: 'transfer',
        amount: 40000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        to_account_id: 'card_today',
        to_amount: null,
        category_id: null,
        description: 'Pago parcial',
        occurred_at: '2026-12-20',
        source: 'web',
        raw_input: null,
        telegram_message_id: null,
        installments_total: null,
        first_installment_month: null,
        statement_month: '2026-12',
        budget_month: null,
        third_party_name: null,
        linked_group_id: null,
        tags: [],
        created_at: '2026-12-20',
      },
    ];

    const recurring: RecurringItem[] = [
      // Unposted USD subscription due 2026-12-31 (2 days away)
      {
        id: 'rec_cloud',
        name: 'Cloud Pro',
        type: 'expense',
        amount: 20,
        currency: 'USD',
        account_id: 'card_usd',
        category_id: 'suscripciones',
        day_of_month: 5,
        start_month: '2026-12',
        active: 1,
        created_at: '2026-11-01',
      },
    ];

    const evalRes = computeCardDueNotifications(accounts, txs, recurring, {
      today: '2026-12-29',
      leadDays: 3,
    });

    expect(diffCalendarDays('2026-12-29', '2027-01-01')).toBe(3);
    expect(evalRes.cards_without_due_day.map((c) => c.id)).toEqual(['card_nodue']);

    // Sorted: overdue -> due_today -> upcoming (by due_date)
    expect(
      evalRes.alerts.map((a) => [a.account_id, a.statement_month, a.level, a.days_until_due, a.remaining_due])
    ).toEqual([
      ['card_jan1', '2026-11', 'overdue', -58, 45000],
      ['card_today', '2026-12', 'due_today', 0, 60000],
      ['card_usd', '2026-12', 'upcoming', 2, 0],
      ['card_jan1', '2027-01', 'upcoming', 3, 80000],
    ]);
    expect(evalRes.alerts[1].status).toBe('partial');
    expect(evalRes.alerts[2].unposted_recurring_total).toBe(20);
    expect(evalRes.alerts[2].unposted_recurring_count).toBe(1);

    // Formatters render clean grouped HTML
    const proactiveHtml = formatProactiveCardDueAlertHtml(evalRes.alerts);
    expect(proactiveHtml).toContain('Vencidos sin pagar');
    expect(proactiveHtml).toContain('Vencen hoy');
    expect(proactiveHtml).toContain('Próximos a vencer');
    expect(proactiveHtml).toContain('parcial de $ 100.000');
    expect(proactiveHtml).toContain('US$ 20');

    const overviewHtml = formatCardDueOverviewHtml(evalRes);
    expect(overviewHtml).toContain('Tarjeta Sin Vto');

    // Deduplication skips already-sent entries and prunes entries older than 90 days
    const existingLog = {
      'old_card:2026-08:overdue': '2026-08-15',
      [cardAlertKey(evalRes.alerts[0])]: '2026-11-02',
    };
    const unsent = filterUnsentCardDueAlerts(evalRes.alerts, existingLog);
    expect(unsent).toHaveLength(3);
    expect(unsent.some((a) => a.account_id === 'card_jan1' && a.level === 'overdue')).toBe(false);

    const merged = mergeSentCardDueAlerts(existingLog, unsent, '2026-12-29', 90);
    expect(merged['old_card:2026-08:overdue']).toBeUndefined();
    expect(merged[cardAlertKey(evalRes.alerts[0])]).toBe('2026-11-02');
    expect(merged[cardAlertKey(evalRes.alerts[1])]).toBe('2026-12-29');
  });
});
