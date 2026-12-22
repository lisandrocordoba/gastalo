import { describe, expect, it } from 'vitest';
import { computeLiquidityPlan as computeBackendLiquidityPlan } from '../src/planner';
import type {
  AccountWithBalance,
  MonthProjection,
  MonthSummary,
  PaidStatementItem,
  PlannedItem,
  PlannerContext,
  RecurringItem,
  Transaction,
} from '../web/src/types';
import { computeLiquidityPlan as computeWebLiquidityPlan } from '../web/src/utils/liquidityPlanner';
import {
  buildCurrentStatusMetrics,
  buildHeadlineStatusView,
  buildProjectionMonthMeta,
  buildProjectionTitle,
  buildSavingsSubtitle,
  buildSummarySubtitles,
  formatFxEquivalent,
} from '../web/src/utils/dashboardViewModel';
import {
  formatBatchConsolidatedDescription,
  resolveBatchLastDayOfMonth,
  sumExtractedItemsExact,
} from '../web/src/utils/batchCapture';
import { addMonths, defaultCardStatementMonth } from '../web/src/utils/cardDates';
import {
  formatDateEs,
  formatMoney,
  formatMonthEs,
  formatShortDateEs,
  formatTransactionAmountDisplay,
} from '../web/src/utils/format';
import {
  effectiveTransactionDate,
  filterPaidStatementItems,
  filterTransactions,
  sortTransactions,
  summarizePaidStatementSubtotals,
  type TransactionFilterOptions,
} from '../web/src/utils/transactionFilters';

function makeTransaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 'tx_1',
    type: 'expense',
    amount: 1000,
    currency: 'ARS',
    account_id: 'acc_wallet_1',
    to_account_id: null,
    category_id: 'comida',
    description: 'Movimiento prueba',
    occurred_at: '2026-11-10',
    source: 'web',
    installments_total: null,
    first_installment_month: null,
    statement_month: null,
    budget_month: null,
    third_party_name: null,
    linked_group_id: null,
    tags: [],
    created_at: '2026-11-10T12:00:00Z',
    ...overrides,
  };
}

function makePaidItem(overrides: Partial<PaidStatementItem> = {}): PaidStatementItem {
  return {
    transaction_id: 'tx_card_1',
    payment_transaction_id: 'tx_pay_nov',
    card_account_id: 'acc_card_1',
    card_account_name: 'Tarjeta Principal',
    statement_month: '2026-11',
    paid_at: '2026-11-05',
    occurred_at: '2026-10-18',
    description: 'Compra tarjeta',
    category_id: 'compras',
    tags: [],
    installment_number: 1,
    installments_total: 1,
    installment_amount: 1000,
    prorated_amount: 1000,
    currency: 'ARS',
    ...overrides,
  };
}

function makeAccount(overrides: Partial<AccountWithBalance> = {}): AccountWithBalance {
  return {
    id: 'acc_1',
    name: 'Cuenta Principal',
    type: 'wallet',
    currency: 'ARS',
    initial_balance: 0,
    color: '#009EE3',
    is_default: 0,
    due_day: null,
    balance: 0,
    ...overrides,
  };
}

function makeFilterOptions(
  overrides: Partial<TransactionFilterOptions> = {}
): TransactionFilterOptions {
  return {
    cardAccountIds: new Set(['acc_card_1', 'acc_card_2']),
    cardPurchasesOnly: false,
    selectedAccount: '',
    selectedCategory: '',
    typeFilter: '',
    selectedTag: '',
    search: '',
    ...overrides,
  };
}

describe('transactionFilters — paid statement attribution regression', () => {
  const novPaymentTransfer = makeTransaction({
    id: 'tx_pay_nov',
    type: 'transfer',
    amount: 250393,
    account_id: 'acc_wallet_1',
    to_account_id: 'acc_card_1',
    category_id: null,
    description: 'Pago resumen Tarjeta Principal 2026-11',
    occurred_at: '2026-11-05',
    statement_month: '2026-11',
    tags: [],
  });

  const paidItems: PaidStatementItem[] = [
    makePaidItem({
      transaction_id: 'tx_oct_gpu',
      card_account_id: 'acc_card_1',
      card_account_name: 'Tarjeta Principal',
      occurred_at: '2026-10-12',
      description: 'Placa de video cuota 1/3',
      category_id: 'compras',
      tags: ['hw'],
      installment_number: 1,
      installments_total: 3,
      installment_amount: 150000,
      prorated_amount: 150000,
    }),
    makePaidItem({
      transaction_id: 'tx_oct_ssd',
      card_account_id: 'acc_card_1',
      card_account_name: 'Tarjeta Principal',
      occurred_at: '2026-10-20',
      description: 'Disco NVMe 2TB',
      category_id: 'compras',
      tags: ['hw'],
      installment_number: 1,
      installments_total: 1,
      installment_amount: 67643,
      prorated_amount: 67643,
    }),
    makePaidItem({
      transaction_id: 'tx_oct_mochila',
      card_account_id: 'acc_card_2',
      card_account_name: 'Tarjeta Secundaria',
      occurred_at: '2026-10-22',
      description: 'Mochila urbana',
      category_id: 'compras',
      tags: ['personal'],
      installment_number: 1,
      installments_total: 1,
      installment_amount: 2750,
      prorated_amount: 2750,
    }),
    makePaidItem({
      transaction_id: 'tx_oct_streaming',
      card_account_id: 'acc_card_2',
      card_account_name: 'Tarjeta Secundaria',
      occurred_at: '2026-10-25',
      description: 'Suscripción streaming',
      category_id: 'servicios',
      tags: ['fijo'],
      installment_number: 1,
      installments_total: 1,
      installment_amount: 30000,
      prorated_amount: 30000,
    }),
  ];

  it('returns Compras paid_statement_items summing 220393 when transactions only contain statement transfer', () => {
    const opts = makeFilterOptions({ selectedCategory: 'compras' });
    expect(filterTransactions([novPaymentTransfer], opts)).toEqual([]);

    const matchedItems = filterPaidStatementItems(paidItems, opts);
    expect(matchedItems).toHaveLength(3);
    const total = matchedItems.reduce((sum, item) => sum + item.prorated_amount, 0);
    expect(total).toBe(220393);
  });

  it('returns #hw paid_statement_items summing 217643 when filtering by tag hw', () => {
    const opts = makeFilterOptions({ selectedTag: 'hw' });
    expect(filterTransactions([novPaymentTransfer], opts)).toEqual([]);

    const matchedItems = filterPaidStatementItems(paidItems, opts);
    expect(matchedItems).toHaveLength(2);
    const total = matchedItems.reduce((sum, item) => sum + item.prorated_amount, 0);
    expect(total).toBe(217643);
  });

  it('returns empty paid_statement_items when no drill-down filter is active', () => {
    const opts = makeFilterOptions();
    expect(filterPaidStatementItems(paidItems, opts)).toEqual([]);
    expect(filterTransactions([novPaymentTransfer], opts)).toEqual([novPaymentTransfer]);
  });

  it('returns empty paid_statement_items when cardPurchasesOnly or non-expense typeFilter is active', () => {
    expect(
      filterPaidStatementItems(
        paidItems,
        makeFilterOptions({ selectedCategory: 'compras', cardPurchasesOnly: true })
      )
    ).toEqual([]);

    expect(
      filterPaidStatementItems(
        paidItems,
        makeFilterOptions({ selectedCategory: 'compras', typeFilter: 'income' })
      )
    ).toEqual([]);

    expect(
      filterPaidStatementItems(
        paidItems,
        makeFilterOptions({ selectedCategory: 'compras', typeFilter: 'expense' })
      )
    ).toHaveLength(3);
  });

  it('filters paid_statement_items by selectedAccount (card ID) and search query', () => {
    const byCard = filterPaidStatementItems(
      paidItems,
      makeFilterOptions({ selectedAccount: 'acc_card_2' })
    );
    expect(byCard.map((i) => i.transaction_id)).toEqual([
      'tx_oct_mochila',
      'tx_oct_streaming',
    ]);

    const bySearch = filterPaidStatementItems(
      paidItems,
      makeFilterOptions({ search: '  nvme  ' })
    );
    expect(bySearch.map((i) => i.transaction_id)).toEqual(['tx_oct_ssd']);
  });
});

describe('transactionFilters — category "otros" and sorting', () => {
  it('matches "otros" category and uncategorized expenses, excluding income/transfer with null category', () => {
    const expenseExplicitOtros = makeTransaction({
      id: 'tx_otros_explicit',
      type: 'expense',
      category_id: 'otros',
    });
    const expenseNullCat = makeTransaction({
      id: 'tx_expense_null',
      type: 'expense',
      category_id: null,
    });
    const incomeNullCat = makeTransaction({
      id: 'tx_income_null',
      type: 'income',
      category_id: null,
    });
    const transferNullCat = makeTransaction({
      id: 'tx_transfer_null',
      type: 'transfer',
      category_id: null,
      to_account_id: 'acc_card_1',
    });
    const expenseFood = makeTransaction({
      id: 'tx_food',
      type: 'expense',
      category_id: 'comida',
    });

    const filteredTxs = filterTransactions(
      [expenseExplicitOtros, expenseNullCat, incomeNullCat, transferNullCat, expenseFood],
      makeFilterOptions({ selectedCategory: 'otros' })
    );
    expect(filteredTxs.map((t) => t.id)).toEqual(['tx_otros_explicit', 'tx_expense_null']);

    const itemExplicitOtros = makePaidItem({
      transaction_id: 'item_otros',
      category_id: 'otros',
    });
    const itemNullCat = makePaidItem({
      transaction_id: 'item_null',
      category_id: null,
    });
    const itemFood = makePaidItem({
      transaction_id: 'item_food',
      category_id: 'comida',
    });

    const filteredItems = filterPaidStatementItems(
      [itemExplicitOtros, itemNullCat, itemFood],
      makeFilterOptions({ selectedCategory: 'otros' })
    );
    expect(filteredItems.map((i) => i.transaction_id)).toEqual(['item_otros', 'item_null']);
  });

  it('sorts transactions using effectiveTransactionDate (budget_month) and amount', () => {
    const salaryEarlyAssignedNextMonth = makeTransaction({
      id: 'tx_salary',
      type: 'income',
      amount: 100000,
      occurred_at: '2026-10-30',
      budget_month: '2026-11',
      created_at: '2026-10-30T10:00:00Z',
    });
    const midNovExpense = makeTransaction({
      id: 'tx_mid_nov',
      amount: 25000,
      occurred_at: '2026-11-15',
      budget_month: null,
      created_at: '2026-11-15T10:00:00Z',
    });
    const octExpense = makeTransaction({
      id: 'tx_oct',
      amount: 5000,
      occurred_at: '2026-10-29',
      budget_month: null,
      created_at: '2026-10-29T10:00:00Z',
    });

    expect(effectiveTransactionDate(salaryEarlyAssignedNextMonth)).toBe('2026-11-01');
    expect(effectiveTransactionDate(midNovExpense)).toBe('2026-11-15');
    // Same-month budget_month must preserve occurred_at (regression: avoids burying 30/11 at 01/11)
    expect(
      effectiveTransactionDate({ occurred_at: '2026-11-30', budget_month: '2026-11' })
    ).toBe('2026-11-30');

    const input = [salaryEarlyAssignedNextMonth, midNovExpense, octExpense];
    expect(sortTransactions(input, 'date_desc').map((t) => t.id)).toEqual([
      'tx_mid_nov',
      'tx_salary',
      'tx_oct',
    ]);
    expect(sortTransactions(input, 'date_asc').map((t) => t.id)).toEqual([
      'tx_oct',
      'tx_salary',
      'tx_mid_nov',
    ]);
    expect(sortTransactions(input, 'amount_desc').map((t) => t.id)).toEqual([
      'tx_salary',
      'tx_mid_nov',
      'tx_oct',
    ]);
    expect(sortTransactions(input, 'amount_asc').map((t) => t.id)).toEqual([
      'tx_oct',
      'tx_mid_nov',
      'tx_salary',
    ]);
  });
});

describe('formatMoney', () => {
  it('formats ARS, USD, and BRL prefixes and Argentine separators', () => {
    expect(formatMoney(1500)).toBe('$ 1.500');
    expect(formatMoney(1500, 'ARS')).toBe('$ 1.500');
    expect(formatMoney(250, 'usd')).toBe('US$ 250');
    expect(formatMoney(420.5, 'BRL')).toBe('R$ 420,50');
  });

  it('handles decimals, negatives, near-zero -0.001, zero, NaN, and Infinity', () => {
    expect(formatMoney(1234.56, 'ARS')).toBe('$ 1.234,56');
    expect(formatMoney(-5000, 'ARS')).toBe('-$ 5.000');
    expect(formatMoney(-12.3, 'USD')).toBe('-US$ 12,30');
    expect(formatMoney(-0.001, 'ARS')).toBe('$ 0');
    expect(formatMoney(-0.001, 'USD')).toBe('US$ 0');
    expect(formatMoney(0, 'BRL')).toBe('R$ 0');
    expect(formatMoney(Number.NaN, 'ARS')).toBe('$ 0');
    expect(formatMoney(Number.POSITIVE_INFINITY, 'USD')).toBe('US$ 0');
    expect(formatMoney(Number.NEGATIVE_INFINITY, 'BRL')).toBe('R$ 0');
  });
});

describe('dashboardViewModel helpers', () => {
  it('builds summary subtitles for zero and multi-currency foreign amounts', () => {
    const emptySummary: Pick<
      MonthSummary,
      'usd_expense' | 'brl_expense' | 'card_purchases_usd' | 'card_purchases_brl'
    > = {
      usd_expense: 0,
      brl_expense: 0,
      card_purchases_usd: 0,
      card_purchases_brl: 0,
    };
    expect(buildSummarySubtitles(emptySummary)).toEqual({
      expenseSubtitle: 'Cuentas líquidas y pagos TC',
      cardPurchasesSubtitle: 'Financiado · no resta liquidez',
    });

    expect(
      buildSummarySubtitles({
        usd_expense: 50,
        brl_expense: 120.5,
        card_purchases_usd: 30,
        card_purchases_brl: 0,
      })
    ).toEqual({
      expenseSubtitle: '+ US$ 50 · + R$ 120,50',
      cardPurchasesSubtitle: '+ US$ 30 · No resta liquidez',
    });

    expect(
      buildSummarySubtitles({
        usd_expense: 0,
        brl_expense: 80,
        card_purchases_usd: 15,
        card_purchases_brl: 45,
      })
    ).toEqual({
      expenseSubtitle: '+ R$ 80',
      cardPurchasesSubtitle: '+ US$ 15 · + R$ 45 · No resta liquidez',
    });
  });

  it('builds current status metrics for ARS-only and multi-currency ARS/USD/BRL accounts', () => {
    const arsOnlyAccounts: AccountWithBalance[] = [
      makeAccount({ id: 'w1', type: 'wallet', currency: 'ARS', balance: 500000 }),
      makeAccount({ id: 's1', type: 'savings', currency: 'ARS', balance: 200000 }),
      makeAccount({ id: 'c1', type: 'credit_card', currency: 'ARS', balance: -150000 }),
    ];

    expect(buildCurrentStatusMetrics(arsOnlyAccounts, 0)).toEqual({
      liquidArs: 700000,
      liquidUsd: 0,
      liquidBrl: 0,
      cardDebtArs: -150000,
      cardDebtUsd: 0,
      cardDebtBrl: 0,
      netWorthArs: 550000,
      netWorthUsd: 0,
      netWorthBrl: 0,
      liquiditySubtitle: 'Cuentas líquidas + Reservas',
      cardDebtSubtitle: 'Saldo acumulado en tarjetas',
      netWorthSubtitle: 'Liquidez menos deuda en TC',
    });

    const multiCurrencyAccounts: AccountWithBalance[] = [
      ...arsOnlyAccounts,
      makeAccount({ id: 'w_usd', type: 'savings', currency: 'USD', balance: 1200 }),
      makeAccount({ id: 'w_brl', type: 'cash', currency: 'BRL', balance: 600 }),
      makeAccount({ id: 'c_usd', type: 'credit_card', currency: 'USD', balance: -200 }),
      makeAccount({ id: 'c_brl', type: 'credit_card', currency: 'BRL', balance: -150 }),
    ];

    expect(buildCurrentStatusMetrics(multiCurrencyAccounts, 45000)).toEqual({
      liquidArs: 700000,
      liquidUsd: 1200,
      liquidBrl: 600,
      cardDebtArs: -150000,
      cardDebtUsd: -200,
      cardDebtBrl: -150,
      netWorthArs: 550000,
      netWorthUsd: 1000,
      netWorthBrl: 450,
      liquiditySubtitle: 'USD: US$ 1.200 · BRL: R$ 600',
      cardDebtSubtitle: 'USD: -US$ 200 · BRL: -R$ 150',
      netWorthSubtitle: 'Por cobrar de terceros: $ 45.000 · USD: US$ 1.000 · BRL: R$ 450',
    });
  });

  it('builds projection title and month meta across ARS, USD, and BRL', () => {
    expect(buildProjectionTitle([makeAccount({ type: 'wallet', name: 'Billetera' })])).toBe(
      'Próximos meses vs. Reservas / Ahorros'
    );
    expect(buildProjectionTitle([makeAccount({ type: 'savings', name: 'Fondo Emergencia' })])).toBe(
      'Próximos meses vs. Fondo Emergencia'
    );
    expect(
      buildProjectionTitle([
        makeAccount({ id: 's1', type: 'savings', name: 'Reserva ARS' }),
        makeAccount({ id: 's2', type: 'savings', name: 'Reserva USD' }),
      ])
    ).toBe('Próximos meses vs. Reservas / Ahorros');

    const baseProjection: Pick<
      MonthProjection,
      | 'installments_total_amount'
      | 'recurring_total_amount'
      | 'recurring_usd_total_amount'
      | 'recurring_brl_total_amount'
    > = {
      installments_total_amount: 120000,
      recurring_total_amount: 85000,
      recurring_usd_total_amount: 0,
      recurring_brl_total_amount: 0,
    };
    expect(buildProjectionMonthMeta(baseProjection)).toBe('Cuotas: $ 120.000 · Fijos: $ 85.000');

    expect(
      buildProjectionMonthMeta({
        installments_total_amount: 120000,
        recurring_total_amount: 85000,
        recurring_usd_total_amount: 25.5,
        recurring_brl_total_amount: 300,
      })
    ).toBe('Cuotas: $ 120.000 · Fijos: $ 85.000 · USD: US$ 25,50 · BRL: R$ 300');
  });
});

describe('defaultCardStatementMonth', () => {
  it('assigns month + 1 before or on closing_day and month + 2 after closing_day', () => {
    expect(defaultCardStatementMonth('2026-11-10', 20)).toBe('2026-12');
    expect(defaultCardStatementMonth('2026-11-20', 20)).toBe('2026-12');
    expect(defaultCardStatementMonth('2026-11-21', 20)).toBe('2027-01');
    expect(defaultCardStatementMonth('2026-12-21', 20)).toBe('2027-02');
  });

  it('clamps closing_day to February and 30-day month lengths', () => {
    expect(defaultCardStatementMonth('2026-02-27', 31)).toBe('2026-03');
    expect(defaultCardStatementMonth('2026-02-28', 31)).toBe('2026-03');
    expect(defaultCardStatementMonth('2028-02-29', 31)).toBe('2028-03');
    expect(defaultCardStatementMonth('2026-04-30', 31)).toBe('2026-05');
    expect(defaultCardStatementMonth('2026-04-30', 29)).toBe('2026-06');
  });

  it('falls back to month + 1 when closing_day is null, undefined, or out of range, and handles invalid dates safely', () => {
    expect(defaultCardStatementMonth('2026-11-25', null)).toBe('2026-12');
    expect(defaultCardStatementMonth('2026-11-25', undefined)).toBe('2026-12');
    expect(defaultCardStatementMonth('2026-12-15', 0)).toBe('2027-01');
    expect(defaultCardStatementMonth('2026-12-15', 32)).toBe('2027-01');
    expect(defaultCardStatementMonth('invalid-date', 20)).toMatch(/^\d{4}-\d{2}$/);
  });

  it('exports addMonths for shifting statement month selectors', () => {
    expect(addMonths('2026-11', -1)).toBe('2026-10');
    expect(addMonths('2026-12', 1)).toBe('2027-01');
  });
});

describe('summarizePaidStatementSubtotals', () => {
  it('returns empty array when no items are passed', () => {
    expect(summarizePaidStatementSubtotals([])).toEqual([]);
  });

  it('groups prorated amounts separately per currency without mixing ARS, USD, and BRL', () => {
    const subtotals = summarizePaidStatementSubtotals([
      makePaidItem({ currency: 'USD', prorated_amount: 19.5 }),
      makePaidItem({ currency: 'ars', prorated_amount: 98000 }),
      makePaidItem({ currency: 'BRL', prorated_amount: 120.25 }),
      makePaidItem({ currency: 'ARS', prorated_amount: 52000 }),
      makePaidItem({ currency: 'usd', prorated_amount: 30 }),
    ]);

    expect(subtotals).toEqual([
      { currency: 'ARS', total: 150000 },
      { currency: 'USD', total: 49.5 },
      { currency: 'BRL', total: 120.25 },
    ]);
  });
});

describe('es-AR date format helpers', () => {
  it('formats ISO dates and YYYY-MM months into concise Spanish labels', () => {
    expect(formatShortDateEs('2026-11-09')).toBe('9 nov');
    expect(formatShortDateEs('2026-01-25')).toBe('25 ene');
    expect(formatDateEs('2026-11-09')).toBe('09/11/2026');
    expect(formatMonthEs('2026-11')).toBe('Nov 2026');
    expect(formatMonthEs('2027-02')).toBe('Feb 2027');
  });

  it('returns invalid inputs unchanged without throwing', () => {
    expect(formatShortDateEs('not-a-date')).toBe('not-a-date');
    expect(formatDateEs('2026-11')).toBe('2026-11');
    expect(formatMonthEs('2026-13')).toBe('2026-13');
  });
});

describe('formatTransactionAmountDisplay', () => {
  it('avoids double minus on negative adjustments and formats positive adjustments cleanly', () => {
    expect(
      formatTransactionAmountDisplay({ type: 'adjustment', amount: -5000, currency: 'ARS' })
    ).toEqual({ text: '-$ 5.000', tone: 'negative' });

    expect(
      formatTransactionAmountDisplay({ type: 'adjustment', amount: 2500, currency: 'ARS' })
    ).toEqual({ text: '+$ 2.500', tone: 'positive' });
  });

  it('formats cross-currency and same-currency transfers, expenses, income, and investments', () => {
    expect(
      formatTransactionAmountDisplay(
        { type: 'transfer', amount: 120000, currency: 'ARS', to_amount: 100 },
        'USD'
      )
    ).toEqual({ text: '$ 120.000 → US$ 100', tone: 'neutral' });

    expect(
      formatTransactionAmountDisplay(
        { type: 'transfer', amount: 50000, currency: 'ARS', to_amount: null },
        'ARS'
      )
    ).toEqual({ text: '$ 50.000', tone: 'neutral' });

    expect(
      formatTransactionAmountDisplay({ type: 'expense', amount: 15000, currency: 'ARS' })
    ).toEqual({ text: '-$ 15.000', tone: 'neutral' });

    expect(
      formatTransactionAmountDisplay({ type: 'income', amount: 800, currency: 'USD' })
    ).toEqual({ text: '+US$ 800', tone: 'positive' });

    expect(
      formatTransactionAmountDisplay({ type: 'investment', amount: 200, currency: 'BRL' })
    ).toEqual({ text: '-R$ 200', tone: 'info' });
  });
});

describe('buildHeadlineStatusView — non-ARS workspaces', () => {
  it('preserves BRL subtotals and labels ARS third-party receivables when workspace only has USD and BRL', () => {
    const accounts: AccountWithBalance[] = [
      makeAccount({ id: 'w_usd', type: 'wallet', currency: 'USD', balance: 1500 }),
      makeAccount({ id: 'w_brl', type: 'cash', currency: 'BRL', balance: 400 }),
      makeAccount({ id: 'c_usd', type: 'credit_card', currency: 'USD', balance: -250 }),
      makeAccount({ id: 'c_brl', type: 'credit_card', currency: 'BRL', balance: -100 }),
    ];

    expect(buildHeadlineStatusView(accounts, 30000)).toEqual({
      headlineCurrency: 'USD',
      liquid: 1500,
      cardDebt: -250,
      netWorth: 1250,
      liquiditySubtitle: 'BRL: R$ 400',
      cardDebtSubtitle: 'BRL: -R$ 100',
      netWorthSubtitle: 'Por cobrar de terceros (ARS): $ 30.000 · BRL: R$ 300',
    });
  });

  it('uses BRL as headline currency when workspace only has BRL accounts', () => {
    const accounts: AccountWithBalance[] = [
      makeAccount({ id: 'w_brl', type: 'wallet', currency: 'BRL', balance: 1200 }),
      makeAccount({ id: 'c_brl', type: 'credit_card', currency: 'BRL', balance: -300 }),
    ];

    expect(buildHeadlineStatusView(accounts, 0)).toEqual({
      headlineCurrency: 'BRL',
      liquid: 1200,
      cardDebt: -300,
      netWorth: 900,
      liquiditySubtitle: 'Cuentas líquidas + Reservas',
      cardDebtSubtitle: 'Saldo acumulado en tarjetas',
      netWorthSubtitle: 'Liquidez menos deuda en tarjetas',
    });
  });
});

describe('FX view-model subtitles and savingsOnly filter', () => {
  it('formats FX-consolidated summary subtitles, savings subtitles, projection meta, and equivalents', () => {
    expect(
      buildSummarySubtitles({
        usd_expense: 10,
        brl_expense: 0,
        expense_fx_ars: 12500,
        card_purchases_usd: 6.69,
        card_purchases_brl: 0,
        card_purchases_fx_ars: 8362.5,
      })
    ).toEqual({
      expenseSubtitle: 'Incl. US$ 10 (≈ $ 12.500)',
      cardPurchasesSubtitle: 'Incl. US$ 6,69 (≈ $ 8.362,50) · No resta liquidez',
    });

    expect(buildSavingsSubtitle({ investment: 100000, usd_savings: 250000 })).toBe(
      'Inv. $ 100.000 · USD $ 250.000'
    );
    expect(buildSavingsSubtitle({ investment: 0, usd_savings: 250000 })).toBe(
      'Compra neta de USD'
    );
    expect(buildSavingsSubtitle({ investment: 100000, usd_savings: 0 })).toBe(
      'Inversiones · excluido de consumo'
    );
    expect(buildSavingsSubtitle({ investment: 0, usd_savings: 0 })).toBe(
      'Inversiones y compra USD'
    );

    expect(
      buildProjectionMonthMeta({
        installments_total_amount: 22605.16,
        installments_usd_total_amount: 10,
        installments_brl_total_amount: 0,
        recurring_total_amount: 0,
        recurring_usd_total_amount: 5,
        recurring_brl_total_amount: 0,
        fx_estimated_ars: 18750,
      })
    ).toBe('Cuotas: $ 22.605,16 · Fijos: $ 0 · Incl. US$ 15 (≈ $ 18.750)');

    expect(
      buildProjectionMonthMeta({
        card_one_pay_total_amount: 41600,
        card_one_pay_usd_total_amount: 6.69,
        card_one_pay_brl_total_amount: 0,
        installments_total_amount: 33871.83,
        installments_usd_total_amount: 0,
        installments_brl_total_amount: 0,
        recurring_total_amount: 101590,
        recurring_usd_total_amount: 12.83,
        recurring_brl_total_amount: 0,
        fx_estimated_ars: 32649.15,
      })
    ).toBe(
      '1 pago TC: $ 41.600 · Cuotas: $ 33.871,83 · Fijos: $ 101.590 · Incl. US$ 19,52 (≈ $ 32.649,15)'
    );

    expect(formatFxEquivalent(5, 'USD', { usd_to_ars: 1250, brl_to_ars: 210 })).toBe('≈ $ 6.250');
    expect(formatFxEquivalent(10, 'BRL', { usd_to_ars: 1250, brl_to_ars: 210 })).toBe('≈ $ 2.100');
    expect(formatFxEquivalent(100, 'ARS', { usd_to_ars: 1250, brl_to_ars: 210 })).toBeNull();
  });

  it('filters savingsOnly to investments and ARS->non-card USD transfers, excluding Reservas and card payments', () => {
    const accountCurrencyMap = new Map<string, string>([
      ['wallet_ars', 'ARS'],
      ['reservas_ars', 'ARS'],
      ['savings_usd', 'USD'],
      ['card_usd', 'USD'],
    ]);
    const cardAccountIds = new Set(['card_usd']);

    const txs: Transaction[] = [
      makeTransaction({ id: 'inv_1', type: 'investment', amount: 100000, account_id: 'wallet_ars' }),
      makeTransaction({
        id: 'buy_usd',
        type: 'transfer',
        amount: 250000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        to_account_id: 'savings_usd',
        to_amount: 200,
      }),
      makeTransaction({
        id: 'to_reservas',
        type: 'transfer',
        amount: 150000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        to_account_id: 'reservas_ars',
      }),
      makeTransaction({
        id: 'pay_card_usd',
        type: 'transfer',
        amount: 10000,
        currency: 'ARS',
        account_id: 'wallet_ars',
        to_account_id: 'card_usd',
        to_amount: 8,
      }),
    ];

    const matched = filterTransactions(txs, {
      ...makeFilterOptions(),
      cardAccountIds,
      accountCurrencyMap,
      savingsOnly: true,
    });
    expect(matched.map((t) => t.id)).toEqual(['inv_1', 'buy_usd']);
  });
});

describe('batchCapture frontend helpers', () => {
  it('sums included items in exact cents without floating-point drift and respects currency', () => {
    const items = [
      { amount: 1002.8, currency: 'ARS' as const, included: true },
      { amount: 861.66, currency: 'ARS' as const, included: true },
      { amount: 956.69, currency: 'ARS' as const, included: true },
      { amount: 1887, currency: 'ARS' as const, included: true },
      { amount: 4000, currency: 'ARS' as const, included: false },
      { amount: 10, currency: 'USD' as const, included: true },
    ];
    expect(sumExtractedItemsExact(items, 'ARS')).toBe(4708.15);
    expect(sumExtractedItemsExact(items, 'USD')).toBe(10);
  });

  it('formats consolidated descriptions without duplicating existing count suffixes', () => {
    expect(formatBatchConsolidatedDescription('Transporte público', 14)).toBe(
      'Transporte público (14 movs.)'
    );
    expect(formatBatchConsolidatedDescription('Transporte público (14 viajes)', 14)).toBe(
      'Transporte público (14 viajes)'
    );
    expect(formatBatchConsolidatedDescription('Viaje único', 1)).toBe('Viaje único');
    expect(formatBatchConsolidatedDescription('   ', 3)).toBe('Movimientos agrupados (3 movs.)');
  });

  it('resolves consolidated date to the last day of the corresponding month (28/29/30/31)', () => {
    expect(
      resolveBatchLastDayOfMonth(
        [
          { date: '2026-11-02', included: true },
          { date: '2026-11-28', included: true },
        ],
        '2026-12-02'
      )
    ).toBe('2026-11-30');
    expect(
      resolveBatchLastDayOfMonth([{ date: '2026-02-14', included: true }], '2026-03-01')
    ).toBe('2026-02-28');
    expect(
      resolveBatchLastDayOfMonth([{ date: '2028-02-14', included: true }], '2028-03-01')
    ).toBe('2028-02-29');
    expect(
      resolveBatchLastDayOfMonth([{ date: '2026-10-08', included: true }], '2026-11-01')
    ).toBe('2026-10-31');
  });
});

describe('web/backend liquidityPlanner parity', () => {
  it('produces identical KPIs, evaluations, and timeline between web and backend engines', () => {
    const accounts: AccountWithBalance[] = [
      {
        id: 'w_ars',
        name: 'Billetera',
        type: 'wallet',
        currency: 'ARS',
        initial_balance: 0,
        color: '#009EE3',
        is_default: 1,
        balance: 500000,
      },
      {
        id: 's_usd',
        name: 'Ahorro USD',
        type: 'savings',
        currency: 'USD',
        initial_balance: 0,
        color: '#22C55E',
        is_default: 0,
        balance: 300,
      },
      {
        id: 'tc_ars',
        name: 'Tarjeta ARS',
        type: 'credit_card',
        currency: 'ARS',
        initial_balance: 0,
        color: '#18181B',
        is_default: 0,
        due_day: 10,
        closing_day: 25,
        balance: -400000,
      },
    ];

    const recurring: RecurringItem[] = [
      {
        id: 'r_sueldo',
        name: 'Sueldo',
        type: 'income',
        amount: 800000,
        currency: 'ARS',
        account_id: 'w_ars',
        category_id: 'sueldo',
        day_of_month: 2,
        start_month: '2026-01',
        active: 1,
        created_at: '2026-01-01',
      },
      {
        id: 'r_net',
        name: 'Internet',
        type: 'expense',
        amount: 35000,
        currency: 'ARS',
        account_id: 'w_ars',
        category_id: 'servicios',
        day_of_month: 18,
        start_month: '2026-01',
        active: 1,
        created_at: '2026-01-01',
      },
    ];

    const planned: PlannedItem[] = [
      {
        id: 'p_1',
        name: 'Aguinaldo',
        type: 'income',
        amount: 400000,
        currency: 'ARS',
        target_month: '2026-12',
        target_date: '2026-12-18',
        account_id: 'w_ars',
        category_id: null,
        enabled: 1,
        status: 'planned',
        notes: null,
        created_at: '2026-12-01',
      },
      {
        id: 'p_2',
        name: 'Viaje',
        type: 'expense',
        amount: 500,
        currency: 'USD',
        target_month: '2027-01',
        target_date: '2027-01-12',
        account_id: null,
        category_id: null,
        enabled: 1,
        status: 'planned',
        notes: null,
        created_at: '2026-12-01',
      },
    ];

    const ctx: PlannerContext = {
      upcoming_card_statements: [
        {
          account_id: 'tc_ars',
          account_name: 'Tarjeta ARS',
          currency: 'ARS',
          statement_month: '2026-12',
          due_date: '2026-12-10',
          is_overdue: false,
          total_due: 400000,
          own_total: 400000,
          third_party_total: 0,
          remaining_due: 400000,
          unposted_recurring_total: 0,
          status: 'pending',
          one_pay_count: 2,
          installment_count: 1,
          unposted_recurring_count: 0,
          items_preview: ['Compra A', 'Compra B'],
        },
      ],
      posted_current_month_recurring_ids: [],
      planned_linked_totals: {
        p_2: { ars: 120000, usd: 100, brl: 0, count: 2 },
      },
    };

    const webRes = computeWebLiquidityPlan(accounts, recurring, planned, ctx, {
      today: '2026-12-04',
      horizonMonths: 3,
      selectedAccountIds: ['w_ars', 's_usd'],
      includeRecurringIncomes: true,
      fx: { usd_to_ars: 1200, brl_to_ars: 200 },
    });

    const backendRes = computeBackendLiquidityPlan(
      accounts.map((a) => ({ ...a, created_at: '2026-01-01' })),
      recurring,
      planned,
      ctx,
      {
        today: '2026-12-04',
        horizonMonths: 3,
        selectedAccountIds: ['w_ars', 's_usd'],
        includeRecurringIncomes: true,
        fxRates: { usd_to_ars: 1200, brl_to_ars: 200 },
      }
    );

    expect(webRes).toEqual(backendRes);
    // Verify USD Viaje = 500 * 1200 = 600k; linked = 120k + 100*1200 = 240k (2 txs); remaining = 360k!
    const viajeEval = webRes.planned_evaluations.find((e) => e.item.id === 'p_2')!;
    expect(viajeEval.amount_ars).toBe(600000);
    expect(viajeEval.linked_count).toBe(2);
    expect(viajeEval.linked_ars).toBe(240000);
    expect(viajeEval.remaining_ars).toBe(360000);
  });

  it('cross-filters transactions and paid_statement_items by Plan category when groupByPlanCategory is enabled', () => {
    const planCategoryMap = new Map<string, string>([['p_trip', 'viajes']]);
    const txs: Transaction[] = [
      makeTransaction({
        id: 'reg_auto',
        type: 'expense',
        amount: 20000,
        category_id: 'auto',
      }),
      makeTransaction({
        id: 'trip_nafta',
        type: 'expense',
        amount: 171000,
        category_id: 'auto',
        planned_item_id: 'p_trip',
      }),
    ];
    const paidItems = [
      {
        transaction_id: 'trip_cena_tc',
        payment_transaction_id: 'pay_1',
        card_account_id: 'tc_ars',
        card_account_name: 'TC',
        statement_month: '2026-12',
        paid_at: '2026-12-09',
        occurred_at: '2026-11-20',
        description: 'Cena viaje',
        category_id: 'salidas_social',
        planned_item_id: 'p_trip',
        tags: [],
        installment_number: 1,
        installments_total: 1,
        installment_amount: 142000,
        prorated_amount: 142000,
        currency: 'ARS',
      },
    ];

    // Grouped by plan (default): filtering 'viajes' finds trip_nafta + paid trip_cena_tc; filtering 'auto' finds only reg_auto!
    expect(
      filterTransactions(txs, {
        ...makeFilterOptions(),
        planCategoryMap,
        groupByPlanCategory: true,
        selectedCategory: 'viajes',
      }).map((t) => t.id)
    ).toEqual(['trip_nafta']);
    expect(
      filterTransactions(txs, {
        ...makeFilterOptions(),
        planCategoryMap,
        groupByPlanCategory: true,
        selectedCategory: 'auto',
      }).map((t) => t.id)
    ).toEqual(['reg_auto']);
    expect(
      filterPaidStatementItems(paidItems, {
        ...makeFilterOptions(),
        planCategoryMap,
        groupByPlanCategory: true,
        selectedCategory: 'viajes',
      }).map((i) => i.transaction_id)
    ).toEqual(['trip_cena_tc']);

    // Raw mode (groupByPlanCategory: false): filtering 'auto' includes both regular + trip fuel!
    expect(
      filterTransactions(txs, {
        ...makeFilterOptions(),
        planCategoryMap,
        groupByPlanCategory: false,
        selectedCategory: 'auto',
      }).map((t) => t.id)
    ).toEqual(['reg_auto', 'trip_nafta']);
  });
});
