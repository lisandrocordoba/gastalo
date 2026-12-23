import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { GastiApiClient, resolveNamedEntity } from './client.js';
import { simulateLiquidityFromBootstrap } from './liquidity.js';
import type { AccountWithBalance, CardStatement } from './types.js';

const YEAR_MONTH_RE = /^\d{4}-\d{2}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_ENUM = z.enum(['ARS', 'USD', 'BRL']);

function okJson(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function errResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify({ error: message }, null, 2) }],
  };
}

async function runTool(fn: () => Promise<unknown>) {
  try {
    return okJson(await fn());
  } catch (err) {
    return errResult(err);
  }
}

export function createGastiMcpServer(client: GastiApiClient): McpServer {
  const server = new McpServer({
    name: 'gasti-personal',
    version: '1.0.0',
  });

  // =========================================================================
  // READ TOOLS (always registered, safe in GASTI_READ_ONLY=true mode)
  // =========================================================================

  server.tool(
    'gasti_get_overview',
    'Obtiene el resumen financiero del período (cuentas con saldo, KPIs de ingresos/gastos, categorías principales, resúmenes de tarjetas, alertas vencidas, FX y configuración del simulador).',
    {
      month: z.string().regex(YEAR_MONTH_RE).optional().describe('Mes YYYY-MM (por defecto el mes actual).'),
      from: z.string().regex(ISO_DATE_RE).optional().describe('Fecha inicio YYYY-MM-DD (sobrescribe month).'),
      to: z.string().regex(ISO_DATE_RE).optional().describe('Fecha fin YYYY-MM-DD (sobrescribe month).'),
      statement_month: z
        .string()
        .regex(YEAR_MONTH_RE)
        .optional()
        .describe('Mes de resumen de tarjeta YYYY-MM a consultar.'),
      basis: z.enum(['cash', 'accrual']).optional().describe('Criterio contable: cash (defecto) o accrual.'),
    },
    async (args) =>
      runTool(async () => {
        const [health, boot] = await Promise.all([
          client.getHealth().catch(() => ({ ok: true, env: 'unknown' })),
          client.getBootstrap({
            month: args.month,
            from: args.from,
            to: args.to,
            basis: args.basis,
            statementMonth: args.statement_month,
          }),
        ]);
        return {
          env: health.env,
          read_only: client.readOnly,
          today: boot.today,
          period: { from: boot.from, to: boot.to, basis: boot.basis, statement_month: boot.statementMonth },
          accounts: boot.accounts.map((a) => ({
            id: a.id,
            name: a.name,
            type: a.type,
            currency: a.currency,
            balance: a.balance,
            is_default: a.is_default === 1,
            closing_day: a.closing_day ?? null,
            due_day: a.due_day ?? null,
          })),
          summary: {
            income_ars: boot.summary.income,
            expense_ars: boot.summary.expense,
            expense_total_ars: boot.summary.expense_total_ars ?? boot.summary.expense,
            net_ars: boot.summary.net,
            usd_expense: boot.summary.usd_expense,
            brl_expense: boot.summary.brl_expense ?? 0,
            card_purchases_ars: boot.summary.card_purchases_ars,
            card_purchases_usd: boot.summary.card_purchases_usd,
            third_party_pending_ars: boot.summary.third_party_pending,
            third_party_by_person: boot.summary.third_party_by_person,
            top_categories: boot.summary.by_category.slice(0, 10),
          },
          overdue_statements: boot.overdueStatements,
          card_statements: boot.cardStatements.map((s) => ({
            account_id: s.account_id,
            account_name: s.account_name,
            currency: s.currency,
            statement_month: s.statement_month,
            due_date: s.due_date,
            status: s.status,
            is_overdue: s.is_overdue,
            total_due: s.total_due,
            remaining_due: s.remaining_due,
            own_total: s.own_total,
            third_party_total: s.third_party_total,
            items_count: s.items.length,
            unposted_recurring_count: s.recurring_items.filter((r) => !r.posted_transaction_id).length,
          })),
          fx: boot.fx ?? null,
          planner_settings: boot.plannerSettings ?? null,
          counts: {
            transactions_in_period: boot.transactions.length,
            recurring_items: boot.recurringItems.length,
            planned_items_active: boot.plannedItems.filter((p) => p.status === 'planned').length,
          },
        };
      })
  );

  server.tool(
    'gasti_list_catalog',
    'Lista todas las cuentas (con saldos), categorías, etiquetas, gastos/ingresos fijos y planes (con pagos agendados) en una sola llamada.',
    {},
    async () =>
      runTool(async () => {
        const boot = await client.getBootstrap();
        return {
          today: boot.today,
          accounts: boot.accounts,
          categories: boot.categories,
          tags: boot.tags,
          recurring_items: boot.recurringItems,
          planned_items: boot.plannedItems,
          planned_commitments: boot.plannerContext?.planned_commitments ?? [],
        };
      })
  );

  server.tool(
    'gasti_list_transactions',
    'Lista movimientos con filtros opcionales por fecha, cuenta (ID o nombre), categoría (ID o nombre), etiqueta, tipo o texto libre.',
    {
      month: z.string().regex(YEAR_MONTH_RE).optional().describe('Mes YYYY-MM.'),
      from: z.string().regex(ISO_DATE_RE).optional().describe('Fecha inicio YYYY-MM-DD.'),
      to: z.string().regex(ISO_DATE_RE).optional().describe('Fecha fin YYYY-MM-DD.'),
      account: z.string().optional().describe('ID o nombre de cuenta (ej. "Billetera ARS").'),
      category: z.string().optional().describe('ID o nombre de categoría.'),
      tag: z.string().optional().describe('ID o slug de etiqueta.'),
      type: z
        .enum([
          'expense',
          'income',
          'transfer',
          'investment',
          'third_party',
          'third_party_repayment',
          'adjustment',
        ])
        .optional(),
      search: z.string().optional().describe('Texto libre sobre descripción o tercero.'),
      limit: z.number().int().min(1).max(500).optional().describe('Máximo de filas (defecto 50).'),
    },
    async (args) =>
      runTool(async () => {
        const [accounts, categories] = await Promise.all([
          client.listAccounts(),
          client.listCategories(),
        ]);
        const accountId = args.account
          ? resolveNamedEntity(accounts, args.account, 'cuenta').id
          : undefined;
        const categoryId = args.category
          ? resolveNamedEntity(categories, args.category, 'categoría').id
          : undefined;
        const txs = await client.listTransactions({
          month: args.month,
          from: args.from,
          to: args.to,
          accountId,
          categoryId,
          tagId: args.tag,
          type: args.type,
          search: args.search,
          limit: args.limit ?? 50,
        });
        const accMap = new Map(accounts.map((a) => [a.id, a.name]));
        const catMap = new Map(categories.map((c) => [c.id, c.name]));
        return {
          count: txs.length,
          transactions: txs.map((tx) => ({
            ...tx,
            account_name: accMap.get(tx.account_id) ?? tx.account_id,
            to_account_name: tx.to_account_id
              ? (accMap.get(tx.to_account_id) ?? tx.to_account_id)
              : null,
            category_name: tx.category_id ? (catMap.get(tx.category_id) ?? tx.category_id) : null,
          })),
        };
      })
  );

  server.tool(
    'gasti_simulate_liquidity',
    'Ejecuta el simulador de liquidez (Futuro) con horizonte 1/3/6 meses, selección de cuentas base (o preset "savings_only"), modo conservador sin ingresos y gastos diarios estimados.',
    {
      horizon_months: z
        .union([z.literal(1), z.literal(3), z.literal(6)])
        .optional()
        .describe('Horizonte en meses: 1, 3 (defecto) o 6.'),
      accounts: z
        .array(z.string())
        .optional()
        .describe('IDs o nombres de cuentas líquidas base. Omitir para usar todas las cuentas ARS.'),
      preset: z
        .enum(['default_ars', 'savings_only'])
        .optional()
        .describe('Preset rápido de cuentas base (savings_only usa solo cuentas de ahorro/reservas).'),
      include_recurring_incomes: z
        .boolean()
        .optional()
        .describe('Incluir ingresos fijos futuros (defecto true; false = modo conservador).'),
      living_estimate_enabled: z
        .boolean()
        .optional()
        .describe('Sobrescribe si incluir gastos diarios variables.'),
      living_estimate_ars: z
        .number()
        .positive()
        .optional()
        .describe('Sobrescribe el monto mensual en ARS de gastos diarios variables.'),
    },
    async (args) =>
      runTool(async () => {
        const boot = await client.getBootstrap();
        const liquidAccounts = boot.accounts.filter((a) => a.type !== 'credit_card');
        let selectedAccountIds: string[] | undefined;
        if (args.accounts && args.accounts.length > 0) {
          selectedAccountIds = args.accounts.map(
            (q) => resolveNamedEntity(liquidAccounts, q, 'cuenta líquida').id
          );
        } else if (args.preset === 'savings_only') {
          selectedAccountIds = liquidAccounts.filter((a) => a.type === 'savings').map((a) => a.id);
        }
        return simulateLiquidityFromBootstrap(boot, {
          horizonMonths: args.horizon_months ?? 3,
          selectedAccountIds,
          includeRecurringIncomes: args.include_recurring_incomes ?? true,
          livingEstimateEnabled: args.living_estimate_enabled,
          livingEstimateArs: args.living_estimate_ars,
        });
      })
  );

  server.tool(
    'gasti_preview_card_alerts',
    'Simula (o envía si send=true y no está en solo lectura) las alertas proactivas de vencimiento de tarjetas para cualquier fecha.',
    {
      today: z
        .string()
        .regex(ISO_DATE_RE)
        .optional()
        .describe('Fecha simulada YYYY-MM-DD (por defecto hoy).'),
      lead_days: z.number().int().min(1).max(31).optional().describe('Días de anticipación (defecto 3).'),
      force: z.boolean().optional().describe('Ignorar registro previo de idempotencia.'),
      send: z
        .boolean()
        .optional()
        .describe('Enviar mensaje real por Telegram (defecto false = dryRun; bloqueado en modo solo lectura).'),
    },
    async (args) =>
      runTool(async () => {
        const dryRun = !args.send;
        return client.runCardAlerts({
          dryRun,
          force: args.force,
          today: args.today,
          leadDays: args.lead_days,
        });
      })
  );

  // =========================================================================
  // WRITE TOOLS (omitted completely when client.readOnly === true)
  // =========================================================================

  if (!client.readOnly) {
    server.tool(
      'gasti_create_transaction',
      'Crea un movimiento (expense, income, transfer, investment, third_party, third_party_repayment o compra compartida si se pasa shared_third_party_amount). Acepta IDs o nombres para cuenta, categoría y plan.',
      {
        type: z
          .enum([
            'expense',
            'income',
            'transfer',
            'investment',
            'third_party',
            'third_party_repayment',
            'adjustment',
          ])
          .describe('Tipo de movimiento.'),
        amount: z.number().describe('Monto en la moneda de la cuenta (o porción propia en compra compartida).'),
        account: z.string().describe('ID o nombre de la cuenta origen.'),
        description: z.string().min(1).describe('Descripción breve del movimiento.'),
        occurred_at: z.string().regex(ISO_DATE_RE).optional().describe('Fecha real YYYY-MM-DD (defecto hoy).'),
        currency: CURRENCY_ENUM.optional(),
        to_account: z.string().optional().describe('ID o nombre de cuenta destino (obligatorio para transfer).'),
        to_amount: z
          .number()
          .positive()
          .optional()
          .describe('Monto acreditado en cuenta destino cuando cambia de moneda.'),
        category: z.string().optional().describe('ID o nombre de categoría.'),
        planned_item: z.string().optional().describe('ID o nombre del plan al que asociar el movimiento.'),
        installments_total: z.number().int().min(2).max(48).optional().describe('Cuotas (solo tarjeta).'),
        first_installment_month: z.string().regex(YEAR_MONTH_RE).optional().describe('Primer resumen YYYY-MM.'),
        statement_month: z.string().regex(YEAR_MONTH_RE).optional().describe('Mes de resumen YYYY-MM.'),
        budget_month: z.string().regex(YEAR_MONTH_RE).optional().describe('Mes contable YYYY-MM (ej. sueldo fin de mes).'),
        third_party_name: z.string().optional().describe('Nombre del tercero (en third_party, repayment o compra compartida).'),
        shared_third_party_amount: z
          .number()
          .positive()
          .optional()
          .describe('Si se informa junto a third_party_name, registra compra compartida vía /api/transactions/shared.'),
        tags: z.array(z.string()).optional().describe('Lista de etiquetas (slugs o nombres).'),
      },
      async (args) =>
        runTool(async () => {
          const [accounts, categories, planned] = await Promise.all([
            client.listAccounts(),
            args.category ? client.listCategories() : Promise.resolve([]),
            args.planned_item ? client.listPlanned() : Promise.resolve([]),
          ]);
          const acc = resolveNamedEntity(accounts, args.account, 'cuenta');
          const toAcc = args.to_account
            ? resolveNamedEntity(accounts, args.to_account, 'cuenta destino')
            : null;
          const cat = args.category
            ? resolveNamedEntity(categories, args.category, 'categoría')
            : null;
          const plan = args.planned_item
            ? resolveNamedEntity(planned, args.planned_item, 'plan')
            : null;

          if (args.shared_third_party_amount !== undefined) {
            if (!args.third_party_name?.trim()) {
              throw new Error('third_party_name es obligatorio para compra compartida');
            }
            return client.createSharedPurchase({
              account_id: acc.id,
              currency: args.currency ?? acc.currency,
              category_id: cat?.id ?? null,
              description: args.description,
              occurred_at: args.occurred_at,
              own_amount: args.amount,
              third_party_amount: args.shared_third_party_amount,
              third_party_name: args.third_party_name.trim(),
              installments_total: args.installments_total ?? null,
              first_installment_month: args.first_installment_month ?? null,
              statement_month: args.statement_month ?? null,
              planned_item_id: plan?.id ?? null,
              tags: args.tags,
            });
          }

          const tx = await client.createTransaction({
            type: args.type,
            amount: args.amount,
            currency: args.currency ?? acc.currency,
            account_id: acc.id,
            to_account_id: toAcc?.id ?? null,
            to_amount: args.to_amount ?? null,
            category_id: cat?.id ?? null,
            description: args.description,
            occurred_at: args.occurred_at,
            installments_total: args.installments_total ?? null,
            first_installment_month: args.first_installment_month ?? null,
            statement_month: args.statement_month ?? null,
            budget_month: args.budget_month ?? null,
            third_party_name: args.third_party_name ?? null,
            planned_item_id: plan?.id ?? null,
            tags: args.tags,
          });
          return { transaction: tx };
        })
    );

    server.tool(
      'gasti_update_transaction',
      'Edita campos de un movimiento existente por ID (monto, descripción, cuenta, categoría, fecha, mes contable/resumen, plan o etiquetas).',
      {
        id: z.string().min(1).describe('ID exacto del movimiento.'),
        amount: z.number().optional(),
        description: z.string().min(1).optional(),
        account: z.string().optional().describe('ID o nombre de cuenta.'),
        category: z.string().nullable().optional().describe('ID o nombre de categoría, o null para quitarla.'),
        planned_item: z.string().nullable().optional().describe('ID o nombre de plan, o null para desvincular.'),
        occurred_at: z.string().regex(ISO_DATE_RE).optional(),
        budget_month: z.string().regex(YEAR_MONTH_RE).nullable().optional(),
        statement_month: z.string().regex(YEAR_MONTH_RE).nullable().optional(),
        tags: z.array(z.string()).optional(),
      },
      async (args) =>
        runTool(async () => {
          const patch: Record<string, unknown> = {};
          if (args.amount !== undefined) patch.amount = args.amount;
          if (args.description !== undefined) patch.description = args.description;
          if (args.occurred_at !== undefined) patch.occurred_at = args.occurred_at;
          if (args.budget_month !== undefined) patch.budget_month = args.budget_month;
          if (args.statement_month !== undefined) patch.statement_month = args.statement_month;
          if (args.tags !== undefined) patch.tags = args.tags;

          if (args.account !== undefined) {
            const accounts = await client.listAccounts();
            patch.account_id = resolveNamedEntity(accounts, args.account, 'cuenta').id;
          }
          if (args.category !== undefined) {
            if (args.category === null) {
              patch.category_id = null;
            } else {
              const categories = await client.listCategories();
              patch.category_id = resolveNamedEntity(categories, args.category, 'categoría').id;
            }
          }
          if (args.planned_item !== undefined) {
            if (args.planned_item === null) {
              patch.planned_item_id = null;
            } else {
              const planned = await client.listPlanned();
              patch.planned_item_id = resolveNamedEntity(planned, args.planned_item, 'plan').id;
            }
          }
          const tx = await client.updateTransaction(args.id, patch);
          return { transaction: tx };
        })
    );

    server.tool(
      'gasti_delete_transaction',
      'Elimina un movimiento por ID (útil para corregir errores o limpiar datos de prueba en staging).',
      {
        id: z.string().min(1).describe('ID exacto del movimiento a eliminar.'),
      },
      async (args) => runTool(() => client.deleteTransaction(args.id))
    );

    server.tool(
      'gasti_pay_card_statement',
      'Registra el pago (total o parcial) de un resumen de tarjeta de crédito, con soporte para comisiones y pagos multimoneda (source_amount).',
      {
        card: z.string().describe('ID o nombre de la tarjeta de crédito.'),
        statement_month: z.string().regex(YEAR_MONTH_RE).describe('Mes del resumen YYYY-MM.'),
        from_account: z.string().describe('ID o nombre de la cuenta líquida desde la que se paga.'),
        amount: z.number().min(0).describe('Monto acreditado en la moneda de la tarjeta.'),
        source_amount: z
          .number()
          .positive()
          .optional()
          .describe('Monto debitado en moneda origen cuando difiere de la moneda de la tarjeta.'),
        fees_amount: z.number().min(0).optional().describe('Intereses/impuestos/comisiones adicionales.'),
        occurred_at: z.string().regex(ISO_DATE_RE).optional().describe('Fecha del pago YYYY-MM-DD (defecto hoy).'),
        description: z.string().optional(),
      },
      async (args) =>
        runTool(async () => {
          const accounts = await client.listAccounts();
          const cards = accounts.filter((a) => a.type === 'credit_card');
          const liquids = accounts.filter((a) => a.type !== 'credit_card');
          const card = resolveNamedEntity(cards, args.card, 'tarjeta de crédito');
          const from = resolveNamedEntity(liquids, args.from_account, 'cuenta origen');
          const res = await client.payCardStatement(card.id, {
            statement_month: args.statement_month,
            from_account_id: from.id,
            amount: args.amount,
            source_amount: args.source_amount,
            fees_amount: args.fees_amount,
            occurred_at: args.occurred_at,
            description: args.description,
          });
          const accountsList = Array.isArray(res.accounts)
            ? (res.accounts as AccountWithBalance[])
            : [];
          const statementsList = Array.isArray(res.cardStatements)
            ? (res.cardStatements as CardStatement[])
            : [];
          const updatedCard = accountsList.find((a) => a.id === card.id) ?? null;
          const updatedFrom = accountsList.find((a) => a.id === from.id) ?? null;
          const updatedStmt = statementsList.find((s) => s.account_id === card.id) ?? null;
          return {
            transfer: res.transfer ?? null,
            fees_tx: res.feesTx ?? null,
            updated_card: updatedCard
              ? {
                  id: updatedCard.id,
                  name: updatedCard.name,
                  currency: updatedCard.currency,
                  balance: updatedCard.balance,
                }
              : null,
            updated_from_account: updatedFrom
              ? {
                  id: updatedFrom.id,
                  name: updatedFrom.name,
                  currency: updatedFrom.currency,
                  balance: updatedFrom.balance,
                }
              : null,
            updated_statement: updatedStmt
              ? {
                  account_id: updatedStmt.account_id,
                  account_name: updatedStmt.account_name,
                  currency: updatedStmt.currency,
                  statement_month: updatedStmt.statement_month,
                  status: updatedStmt.status,
                  is_overdue: updatedStmt.is_overdue,
                  total_due: updatedStmt.total_due,
                  paid_amount: updatedStmt.paid_amount,
                  remaining_due: updatedStmt.remaining_due,
                }
              : null,
          };
        })
    );

    server.tool(
      'gasti_reconcile_account',
      'Concilia el saldo real de una cuenta creando el ajuste exacto necesario.',
      {
        account: z.string().describe('ID o nombre de la cuenta a conciliar.'),
        real_balance: z.number().describe('Saldo real actual de la cuenta.'),
        occurred_at: z.string().regex(ISO_DATE_RE).optional(),
        description: z.string().optional(),
      },
      async (args) =>
        runTool(async () => {
          const accounts = await client.listAccounts();
          const acc = resolveNamedEntity(accounts, args.account, 'cuenta');
          const res = await client.reconcileAccount(acc.id, {
            real_balance: args.real_balance,
            occurred_at: args.occurred_at,
            description: args.description,
          });
          const accountsList = Array.isArray(res.accounts)
            ? (res.accounts as AccountWithBalance[])
            : [];
          const updatedAccount = accountsList.find((a) => a.id === acc.id) ?? null;
          return {
            adjustment: res.adjustment ?? null,
            updated_account: updatedAccount
              ? {
                  id: updatedAccount.id,
                  name: updatedAccount.name,
                  currency: updatedAccount.currency,
                  balance: updatedAccount.balance,
                }
              : null,
          };
        })
    );

    server.tool(
      'gasti_manage_planned',
      'Administra planes futuros y sus pagos agendados (create, update, delete, add_commitment, delete_commitment, realize_commitment, list_transactions).',
      {
        action: z.enum([
          'create',
          'update',
          'delete',
          'add_commitment',
          'delete_commitment',
          'realize_commitment',
          'list_transactions',
        ]),
        plan: z.string().optional().describe('ID o nombre del plan (requerido excepto en create).'),
        name: z.string().optional().describe('Nombre del plan (create/update).'),
        type: z.enum(['income', 'expense']).optional().describe('Tipo de plan (create/update).'),
        amount: z.number().positive().optional().describe('Monto del plan o del pago agendado.'),
        currency: CURRENCY_ENUM.optional(),
        target_month: z.string().regex(YEAR_MONTH_RE).optional(),
        target_date: z.string().regex(ISO_DATE_RE).nullable().optional(),
        category: z.string().nullable().optional().describe('ID o nombre de categoría.'),
        account: z.string().nullable().optional().describe('ID o nombre de cuenta (sugerida o real en realize_commitment).'),
        enabled: z.union([z.literal(0), z.literal(1)]).optional(),
        status: z.enum(['planned', 'completed']).optional(),
        notes: z.string().nullable().optional(),
        commitment_id: z.string().optional().describe('ID del pago agendado (delete_commitment/realize_commitment).'),
        commitment_label: z.string().optional().describe('Detalle del pago agendado (add_commitment).'),
        due_date: z.string().regex(ISO_DATE_RE).optional().describe('Fecha del pago agendado YYYY-MM-DD.'),
        occurred_at: z.string().regex(ISO_DATE_RE).optional().describe('Fecha real en realize_commitment.'),
      },
      async (args) =>
        runTool(async () => {
          if (args.action === 'create') {
            if (!args.name || !args.type || args.amount === undefined) {
              throw new Error('Para action="create" son obligatorios name, type y amount');
            }
            const [accounts, categories] = await Promise.all([
              args.account ? client.listAccounts() : Promise.resolve([]),
              args.category ? client.listCategories() : Promise.resolve([]),
            ]);
            const plannedItem = await client.createPlannedItem({
              name: args.name,
              type: args.type,
              amount: args.amount,
              currency: args.currency,
              target_month: args.target_month,
              target_date: args.target_date,
              account_id: args.account
                ? resolveNamedEntity(accounts, args.account, 'cuenta').id
                : null,
              category_id: args.category
                ? resolveNamedEntity(categories, args.category, 'categoría').id
                : null,
              enabled: args.enabled,
              notes: args.notes,
            });
            return { planned_item: plannedItem };
          }

          if (!args.plan) {
            throw new Error(`plan (ID o nombre) es obligatorio para action="${args.action}"`);
          }
          const allPlans = await client.listPlanned();
          const targetPlan = resolveNamedEntity(allPlans, args.plan, 'plan');

          if (args.action === 'list_transactions') {
            const transactions = await client.listPlannedTransactions(targetPlan.id);
            return { plan: targetPlan, count: transactions.length, transactions };
          }
          if (args.action === 'delete') {
            return client.deletePlannedItem(targetPlan.id);
          }
          if (args.action === 'update') {
            const patch: Record<string, unknown> = {};
            if (args.name !== undefined) patch.name = args.name;
            if (args.type !== undefined) patch.type = args.type;
            if (args.amount !== undefined) patch.amount = args.amount;
            if (args.currency !== undefined) patch.currency = args.currency;
            if (args.target_month !== undefined) patch.target_month = args.target_month;
            if (args.target_date !== undefined) patch.target_date = args.target_date;
            if (args.enabled !== undefined) patch.enabled = args.enabled;
            if (args.status !== undefined) patch.status = args.status;
            if (args.notes !== undefined) patch.notes = args.notes;
            if (args.category !== undefined) {
              patch.category_id =
                args.category === null
                  ? null
                  : resolveNamedEntity(await client.listCategories(), args.category, 'categoría').id;
            }
            if (args.account !== undefined) {
              patch.account_id =
                args.account === null
                  ? null
                  : resolveNamedEntity(await client.listAccounts(), args.account, 'cuenta').id;
            }
            return { planned_item: await client.updatePlannedItem(targetPlan.id, patch) };
          }
          if (args.action === 'add_commitment') {
            if (!args.commitment_label || args.amount === undefined || !args.due_date) {
              throw new Error(
                'Para action="add_commitment" son obligatorios commitment_label, amount y due_date'
              );
            }
            const commitment = await client.createPlannedCommitment(targetPlan.id, {
              label: args.commitment_label,
              amount: args.amount,
              currency: args.currency ?? targetPlan.currency,
              due_date: args.due_date,
            });
            return { commitment };
          }
          if (args.action === 'delete_commitment') {
            if (!args.commitment_id) {
              throw new Error('commitment_id es obligatorio para delete_commitment');
            }
            return client.deletePlannedCommitment(targetPlan.id, args.commitment_id);
          }
          if (args.action === 'realize_commitment') {
            if (!args.commitment_id) {
              throw new Error('commitment_id es obligatorio para realize_commitment');
            }
            const payload: Record<string, unknown> = {};
            if (args.amount !== undefined) payload.amount = args.amount;
            if (args.occurred_at !== undefined) payload.occurred_at = args.occurred_at;
            if (args.account) {
              const accounts = await client.listAccounts();
              payload.account_id = resolveNamedEntity(accounts, args.account, 'cuenta').id;
            }
            return client.realizePlannedCommitment(targetPlan.id, args.commitment_id, payload);
          }
          throw new Error(`Acción no soportada: ${String(args.action)}`);
        })
    );

    server.tool(
      'gasti_manage_recurring',
      'Crea, edita (incl. pausar/activar) o elimina gastos fijos, suscripciones e ingresos mensuales recurrentes.',
      {
        action: z.enum(['create', 'update', 'delete']),
        recurring: z.string().optional().describe('ID o nombre del ítem fijo (update/delete).'),
        name: z.string().optional().describe('Nombre (create/update).'),
        type: z.enum(['expense', 'income']).optional().describe('Tipo (defecto expense en create).'),
        amount: z.number().positive().optional(),
        account: z.string().optional().describe('ID o nombre de cuenta.'),
        category: z.string().nullable().optional().describe('ID o nombre de categoría.'),
        day_of_month: z.number().int().min(1).max(31).nullable().optional(),
        start_month: z.string().regex(YEAR_MONTH_RE).nullable().optional(),
        active: z.union([z.literal(0), z.literal(1)]).optional(),
      },
      async (args) =>
        runTool(async () => {
          if (args.action === 'create') {
            if (!args.name || !args.account || args.amount === undefined) {
              throw new Error('Para action="create" son obligatorios name, account y amount');
            }
            const [accounts, categories] = await Promise.all([
              client.listAccounts(),
              args.category ? client.listCategories() : Promise.resolve([]),
            ]);
            const acc = resolveNamedEntity(accounts, args.account, 'cuenta');
            const recurringItem = await client.createRecurringItem({
              name: args.name,
              type: args.type ?? 'expense',
              amount: args.amount,
              currency: acc.currency,
              account_id: acc.id,
              category_id: args.category
                ? resolveNamedEntity(categories, args.category, 'categoría').id
                : null,
              day_of_month: args.day_of_month ?? null,
              start_month: args.start_month,
              active: args.active ?? 1,
            });
            return { recurring_item: recurringItem };
          }

          if (!args.recurring) {
            throw new Error(`recurring (ID o nombre) es obligatorio para action="${args.action}"`);
          }
          const allRec = await client.listRecurring();
          const target = resolveNamedEntity(allRec, args.recurring, 'ítem fijo');
          if (args.action === 'delete') {
            return client.deleteRecurringItem(target.id);
          }

          const patch: Record<string, unknown> = {};
          if (args.name !== undefined) patch.name = args.name;
          if (args.type !== undefined) patch.type = args.type;
          if (args.amount !== undefined) patch.amount = args.amount;
          if (args.day_of_month !== undefined) patch.day_of_month = args.day_of_month;
          if (args.start_month !== undefined) patch.start_month = args.start_month;
          if (args.active !== undefined) patch.active = args.active;
          if (args.account !== undefined) {
            patch.account_id = resolveNamedEntity(await client.listAccounts(), args.account, 'cuenta').id;
          }
          if (args.category !== undefined) {
            patch.category_id =
              args.category === null
                ? null
                : resolveNamedEntity(await client.listCategories(), args.category, 'categoría').id;
          }
          return { recurring_item: await client.updateRecurringItem(target.id, patch) };
        })
    );

    server.tool(
      'gasti_update_planner_settings',
      'Actualiza los supuestos persistidos del simulador de liquidez (habilitar/deshabilitar gastos diarios estimados y su monto mensual en ARS).',
      {
        living_estimate_enabled: z
          .boolean()
          .optional()
          .describe('Activa o desactiva la estimación de gastos diarios variables en Futuro.'),
        living_estimate_ars: z
          .number()
          .positive()
          .nullable()
          .optional()
          .describe('Monto mensual estimado en ARS (o null para volver al valor sugerido automático).'),
      },
      async (args) =>
        runTool(async () => {
          const patch: {
            living_estimate_enabled?: boolean;
            living_estimate_ars?: number | null;
          } = {};
          if (args.living_estimate_enabled !== undefined) {
            patch.living_estimate_enabled = args.living_estimate_enabled;
          }
          if (args.living_estimate_ars !== undefined) {
            patch.living_estimate_ars = args.living_estimate_ars;
          }
          if (Object.keys(patch).length === 0) {
            throw new Error(
              'Indicá al menos living_estimate_enabled o living_estimate_ars para actualizar.'
            );
          }
          const plannerSettings = await client.savePlannerSettings(patch);
          return { planner_settings: plannerSettings };
        })
    );
  }

  // =========================================================================
  // RESOURCES (read-only context URIs)
  // =========================================================================

  server.resource(
    'overview_current',
    'gasti://overview/current',
    {
      description: 'Resumen financiero actual de Gasti Personal (saldos, KPIs, resúmenes y alertas).',
      mimeType: 'application/json',
    },
    async (uri) => {
      const boot = await client.getBootstrap();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                today: boot.today,
                period: { from: boot.from, to: boot.to, statementMonth: boot.statementMonth },
                accounts: boot.accounts,
                summary: boot.summary,
                overdueStatements: boot.overdueStatements,
                cardStatements: boot.cardStatements,
                fx: boot.fx ?? null,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.resource(
    'catalog',
    'gasti://catalog',
    {
      description: 'Catálogo completo de cuentas, categorías, etiquetas, fijos y planes de Gasti Personal.',
      mimeType: 'application/json',
    },
    async (uri) => {
      const boot = await client.getBootstrap();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                accounts: boot.accounts,
                categories: boot.categories,
                tags: boot.tags,
                recurringItems: boot.recurringItems,
                plannedItems: boot.plannedItems,
                plannedCommitments: boot.plannerContext?.planned_commitments ?? [],
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  // =========================================================================
  // PROMPTS (reusable agent workflow templates)
  // =========================================================================

  server.prompt(
    'audit_monthly_finances',
    'Audita saldos actuales, vencimientos de tarjetas, flujo proyectado a 3 meses y mayores rubros de gasto.',
    {
      month: z
        .string()
        .regex(YEAR_MONTH_RE)
        .optional()
        .describe('Mes YYYY-MM a auditar (opcional, por defecto mes actual).'),
    },
    ({ month }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `Hacé una auditoría financiera clara en español rioplatense${month ? ` para el mes ${month}` : ' del mes actual'}:`,
              '1. Llamá a `gasti_get_overview` y revisá saldos líquidos, deuda de tarjetas, resúmenes vencidos y top categorías.',
              '2. Llamá a `gasti_simulate_liquidity` (horizonte 3 meses) para verificar si hay baches de caja (`has_cash_dip`) y cuál es el disponible seguro.',
              '3. Llamá a `gasti_preview_card_alerts` (dryRun) para detectar vencimientos inminentes.',
              '4. Cerrá con 3 conclusiones accionables y concretas basadas solo en los números obtenidos.',
            ].join('\n'),
          },
        },
      ],
    })
  );

  return server;
}
