export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  GEMINI_API_KEY: string;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  ALLOWED_TELEGRAM_USER_ID: string;
  DASHBOARD_TOKEN: string;
  DASHBOARD_URL?: string;
  APP_ENV: string;
  DEFAULT_CURRENCY: string;
  TIMEZONE: string;
}

export const SUPPORTED_CURRENCIES = ['ARS', 'USD', 'BRL'] as const;
export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

export type FxQuoteSource = 'mep' | 'oficial' | 'tarjeta' | 'blue' | 'manual';

export interface FxRatesInput {
  usd_to_ars?: number | null;
  brl_to_ars?: number | null;
}

export interface FxQuoteOption {
  compra: number | null;
  venta: number;
  updated_at: string | null;
}

export interface FxSnapshot {
  usd_source: FxQuoteSource;
  usd_to_ars: number | null;
  brl_to_ars: number | null;
  usd_manual_rate: number | null;
  brl_manual_rate: number | null;
  available_usd_rates: Partial<Record<'mep' | 'oficial' | 'tarjeta' | 'blue', FxQuoteOption>>;
  available_brl_rate: FxQuoteOption | null;
  fetched_at: string | null;
  is_manual: boolean;
  is_stale: boolean;
  source_label: string;
}

export interface FxSettingsPatch {
  usd_source?: FxQuoteSource;
  usd_manual_rate?: number | null;
  brl_manual_rate?: number | null;
  refresh?: boolean;
}

export type AccountType = 'wallet' | 'savings' | 'credit_card' | 'cash';

export type AccountingBasis = 'cash' | 'accrual';

export type TransactionType =
  | 'expense'
  | 'income'
  | 'transfer'
  | 'investment'
  | 'third_party'
  | 'third_party_repayment'
  | 'adjustment';

export type CategoryType = 'expense' | 'income' | 'both';

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  currency: string;
  initial_balance: number;
  color: string;
  is_default: number;
  due_day?: number | null;
  closing_day?: number | null;
  created_at: string;
}

export interface AccountInput {
  id?: string;
  name: string;
  type: AccountType;
  currency?: string;
  initial_balance?: number;
  color?: string;
  is_default?: number;
  due_day?: number | null;
  closing_day?: number | null;
}

export type AccountPatch = Partial<
  Pick<
    Account,
    'name' | 'type' | 'currency' | 'initial_balance' | 'color' | 'is_default' | 'due_day' | 'closing_day'
  >
>;

export interface AccountWithBalance extends Account {
  balance: number;
}

export interface Category {
  id: string;
  name: string;
  icon: string;
  type: CategoryType;
  color: string;
}

export interface CategoryInput {
  id?: string;
  name: string;
  icon: string;
  type: CategoryType;
  color: string;
}

export type CategoryPatch = Partial<Pick<Category, 'name' | 'icon' | 'type' | 'color'>>;

export interface Tag {
  id: string;
  name: string;
  color: string;
}

export type TagPatch = Partial<Pick<Tag, 'name' | 'color'>>;

export interface Transaction {
  id: string;
  type: TransactionType;
  amount: number;
  currency: string;
  account_id: string;
  to_account_id: string | null;
  to_amount?: number | null;
  category_id: string | null;
  description: string;
  occurred_at: string;
  source: string;
  raw_input: string | null;
  telegram_message_id: number | null;
  installments_total: number | null;
  first_installment_month: string | null;
  statement_month: string | null;
  budget_month: string | null;
  third_party_name: string | null;
  linked_group_id: string | null;
  planned_item_id?: string | null;
  tags: string[];
  created_at: string;
}

export interface TransactionInput {
  id?: string;
  type: TransactionType;
  amount: number;
  currency?: string;
  account_id: string;
  to_account_id?: string | null;
  to_amount?: number | null;
  category_id?: string | null;
  description: string;
  occurred_at: string;
  source: string;
  raw_input?: string | null;
  telegram_message_id?: number | null;
  installments_total?: number | null;
  first_installment_month?: string | null;
  statement_month?: string | null;
  budget_month?: string | null;
  third_party_name?: string | null;
  linked_group_id?: string | null;
  planned_item_id?: string | null;
  tags?: string[];
}

export interface SharedPurchaseInput {
  account_id: string;
  currency?: string;
  category_id?: string | null;
  description: string;
  occurred_at: string;
  own_amount: number;
  third_party_amount: number;
  third_party_name: string;
  installments_total?: number | null;
  first_installment_month?: string | null;
  statement_month?: string | null;
  planned_item_id?: string | null;
  tags?: string[];
  source: string;
  raw_input?: string | null;
  telegram_message_id?: number | null;
}

export interface ParsedTransactionDraft {
  type: TransactionType;
  amount: number;
  currency: string;
  account_id: string;
  to_account_id: string | null;
  to_amount?: number | null;
  category_id: string | null;
  description: string;
  occurred_at: string;
  tags: string[];
  installments_total: number | null;
  first_installment_month: string | null;
  statement_month: string | null;
  budget_month: string | null;
  third_party_name: string | null;
  shared_third_party_amount: number | null;
  planned_item_id?: string | null;
}

export type ManageOperation =
  | {
      action: 'create_account';
      name: string;
      account_type: AccountType;
      currency: string;
      initial_balance: number;
      is_default: boolean;
      due_day: number | null;
      closing_day?: number | null;
    }
  | {
      action: 'create_category';
      name: string;
      icon: string;
      category_type: CategoryType;
      color: string;
    }
  | {
      action: 'create_tag';
      name: string;
      color: string;
    }
  | {
      action: 'create_recurring';
      name: string;
      recurring_type: 'expense' | 'income';
      amount: number;
      currency: string;
      account_id: string;
      category_id: string | null;
      day_of_month: number | null;
      start_month: string | null;
    };

export interface ParsedIntent {
  intent: 'record' | 'query' | 'manage' | 'unsupported' | 'unknown';
  reply_text?: string;
  transcribed_query?: string | null;
  query_month?: string | null;
  transactions: ParsedTransactionDraft[];
  operations: ManageOperation[];
}

export interface CategoryBreakdown {
  category_id: string;
  name: string;
  icon: string;
  color: string;
  total: number;
  percentage: number;
}

export interface TagBreakdown {
  tag_id: string;
  name: string;
  color: string;
  total: number;
  percentage: number;
}

export interface ThirdPartyBalance {
  person: string;
  pending: number;
}

export interface CardStatementItem {
  transaction_id: string;
  description: string;
  type: 'expense' | 'third_party';
  category_id: string | null;
  planned_item_id?: string | null;
  tags: string[];
  installment_number: number;
  installments_total: number;
  installment_amount: number;
  third_party_name: string | null;
  occurred_at: string;
}

export interface CardStatementRecurringItem {
  recurring_id: string;
  name: string;
  amount: number;
  currency: string;
  category_id: string | null;
  day_of_month: number | null;
  start_month: string | null;
  posted_transaction_id: string | null;
}

export interface CardStatement {
  account_id: string;
  account_name: string;
  currency: string;
  card_debt: number;
  statement_month: string;
  due_day: number | null;
  due_date: string | null;
  is_overdue: boolean;
  total_due: number;
  own_total: number;
  third_party_total: number;
  status: 'pending' | 'partial' | 'paid';
  paid_transaction_id: string | null;
  paid_transaction_ids: string[];
  paid_at: string | null;
  paid_amount: number | null;
  remaining_due: number;
  items: CardStatementItem[];
  recurring_items: CardStatementRecurringItem[];
}

export interface OverdueCardAlert {
  account_id: string;
  account_name: string;
  currency: string;
  statement_month: string;
  due_date: string;
  total_due: number;
  remaining_due: number;
  status: 'pending' | 'partial';
}

export type CardDueAlertLevel = 'overdue' | 'due_today' | 'upcoming';

export interface CardDueNotification {
  account_id: string;
  account_name: string;
  currency: string;
  statement_month: string;
  due_date: string;
  days_until_due: number;
  level: CardDueAlertLevel;
  total_due: number;
  remaining_due: number;
  unposted_recurring_total: number;
  unposted_recurring_count: number;
  status: 'pending' | 'partial';
}

export interface PayStatementInput {
  card_account_id: string;
  statement_month: string;
  from_account_id: string;
  amount: number;
  source_amount?: number;
  fees_amount?: number;
  occurred_at: string;
  description?: string;
}

export interface PaidStatementItem {
  transaction_id: string;
  payment_transaction_id: string;
  card_account_id: string;
  card_account_name: string;
  statement_month: string;
  paid_at: string;
  occurred_at: string;
  description: string;
  category_id: string | null;
  planned_item_id?: string | null;
  tags: string[];
  installment_number: number;
  installments_total: number;
  installment_amount: number;
  prorated_amount: number;
  currency: string;
  original_currency?: string;
  original_amount?: number;
}

export interface MonthSummary {
  month: string;
  from: string;
  to: string;
  basis: AccountingBasis;
  income: number;
  expense: number;
  expense_fx_ars: number;
  card_purchases: number;
  card_purchases_ars: number;
  card_purchases_fx_ars: number;
  card_purchases_usd: number;
  card_purchases_brl: number;
  investment: number;
  usd_savings: number;
  savings_total: number;
  savings_rate: number | null;
  net: number;
  net_after_investment: number;
  usd_expense: number;
  brl_expense: number;
  by_category: CategoryBreakdown[];
  by_category_raw?: CategoryBreakdown[];
  by_tag: TagBreakdown[];
  third_party_pending: number;
  third_party_by_person: ThirdPartyBalance[];
  accounts: AccountWithBalance[];
  card_statements: CardStatement[];
  overdue_card_alerts: OverdueCardAlert[];
  paid_statement_items: PaidStatementItem[];
}

export interface MonthlyHistoryPoint {
  month: string;
  income: number;
  expense: number;
  investment: number;
  usd_savings: number;
  saved: number;
  savings_capacity: number;
  savings_rate: number | null;
}

export interface RecurringItem {
  id: string;
  name: string;
  type: 'expense' | 'income';
  amount: number;
  currency: string;
  account_id: string;
  category_id: string | null;
  day_of_month: number | null;
  start_month: string | null;
  active: number;
  created_at: string;
}

export interface RecurringItemInput {
  name: string;
  type?: 'expense' | 'income';
  amount: number;
  currency?: string;
  account_id: string;
  category_id?: string | null;
  day_of_month?: number | null;
  start_month?: string | null;
  active?: number;
}

export interface ProjectedCardCharge {
  transaction_id: string;
  description: string;
  account_id: string;
  currency: string;
  amount: number;
  occurred_at: string;
  third_party_name: string | null;
}

export interface ProjectedInstallment {
  transaction_id: string;
  description: string;
  account_id: string;
  currency: string;
  installment_number: number;
  installments_total: number;
  installment_amount: number;
  third_party_name: string | null;
}

export interface MonthProjection {
  month: string;
  card_one_pay: ProjectedCardCharge[];
  card_one_pay_total_amount: number;
  card_one_pay_usd_total_amount: number;
  card_one_pay_brl_total_amount: number;
  installments: ProjectedInstallment[];
  installments_total_amount: number;
  installments_usd_total_amount: number;
  installments_brl_total_amount: number;
  recurring: RecurringItem[];
  recurring_total_amount: number;
  recurring_usd_total_amount: number;
  recurring_brl_total_amount: number;
  fx_estimated_ars: number;
  total_committed: number;
}

export interface FutureProjection {
  start_month: string;
  reservas_balance: number;
  next_month_coverage_delta: number;
  months: MonthProjection[];
}

export type BatchImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp';

export interface BatchImageInput {
  base64: string;
  mimeType: BatchImageMimeType;
}

export interface ExtractedBatchItem {
  id: string;
  image_index: number;
  date: string | null;
  time: string | null;
  merchant: string;
  detail: string | null;
  amount: number;
  currency: SupportedCurrency;
  kind: 'expense' | 'income' | 'transfer';
  status: 'approved' | 'rejected' | 'pending';
  included: boolean;
  exclude_reason: string | null;
  is_duplicate: boolean;
}

export interface BatchExtractionResult {
  items: ExtractedBatchItem[];
  suggested_type: 'expense' | 'income';
  suggested_currency: SupportedCurrency;
  suggested_account_id: string | null;
  suggested_category_id: string | null;
  suggested_description: string;
  suggested_occurred_at: string;
  suggested_tags: string[];
  included_count: number;
  excluded_count: number;
  duplicate_count: number;
  total_amount: number;
  warnings: string[];
}

export type PlannedItemType = 'income' | 'expense';
export type PlannedItemStatus = 'planned' | 'completed';

export interface PlannedItem {
  id: string;
  name: string;
  type: PlannedItemType;
  amount: number;
  currency: SupportedCurrency;
  target_month: string;
  target_date: string | null;
  account_id: string | null;
  category_id: string | null;
  enabled: number;
  status: PlannedItemStatus;
  notes: string | null;
  created_at: string;
}

export interface PlannedItemInput {
  name: string;
  type: PlannedItemType;
  amount: number;
  currency?: string;
  target_month: string;
  target_date?: string | null;
  account_id?: string | null;
  category_id?: string | null;
  enabled?: number;
  status?: PlannedItemStatus;
  notes?: string | null;
}

export type PlannedItemPatch = Partial<PlannedItemInput>;

export interface RealizePlannedItemInput {
  account_id?: string;
  amount?: number;
  currency?: string;
  category_id?: string | null;
  description?: string;
  occurred_at?: string;
  budget_month?: string | null;
  statement_month?: string | null;
  installments_total?: number | null;
  first_installment_month?: string | null;
  tags?: string[];
  close_plan?: boolean;
}

export type PlannedCommitmentStatus = 'pending' | 'paid';

export interface PlannedCommitment {
  id: string;
  planned_item_id: string;
  label: string;
  amount: number;
  currency: SupportedCurrency;
  due_date: string;
  status: PlannedCommitmentStatus;
  paid_transaction_id: string | null;
  created_at: string;
}

export interface PlannedCommitmentInput {
  label: string;
  amount: number;
  currency?: string;
  due_date: string;
}

export type PlannedCommitmentPatch = Partial<PlannedCommitmentInput> & {
  status?: PlannedCommitmentStatus;
  paid_transaction_id?: string | null;
};

export interface PlannerSettings {
  living_estimate_enabled: boolean;
  living_estimate_ars: number | null;
}

export interface PlannerRecurringMatchInfo {
  recurring_id: string;
  matched_tx_id: string;
  matched_description: string;
  matched_occurred_at: string;
  matched_amount: number;
  matched_currency: string;
}

export interface PlannedLinkedTotals {
  ars: number;
  usd: number;
  brl: number;
  count: number;
}

export type PlannerCardBreakdownKind = 'one_pay' | 'installment' | 'recurring';

export interface PlannerCardStatementBreakdownItem {
  kind: PlannerCardBreakdownKind;
  label: string;
  amount: number;
  installment_number?: number;
  installments_total?: number;
  is_third_party?: boolean;
  third_party_name?: string | null;
}

export interface PlannerCardStatementEntry {
  account_id: string;
  account_name: string;
  currency: string;
  statement_month: string;
  due_date: string;
  is_overdue: boolean;
  total_due: number;
  own_total: number;
  third_party_total: number;
  remaining_due: number;
  unposted_recurring_total: number;
  status: 'pending' | 'partial';
  one_pay_count: number;
  installment_count: number;
  unposted_recurring_count: number;
  items_preview: string[];
  breakdown?: PlannerCardStatementBreakdownItem[];
}

export interface PlannerContext {
  upcoming_card_statements: PlannerCardStatementEntry[];
  posted_current_month_recurring_ids: string[];
  matched_current_month_recurring?: PlannerRecurringMatchInfo[];
  planned_linked_totals: Record<string, PlannedLinkedTotals>;
  planned_commitments?: PlannedCommitment[];
  suggested_living_estimate_ars?: number;
  suggested_living_months_count?: number;
  current_month_variable_spent_ars?: number;
  third_party_pending_ars?: number;
}

export type LiquidityTimelineEventKind =
  | 'card_statement'
  | 'recurring_expense'
  | 'recurring_income'
  | 'planned_expense'
  | 'planned_income'
  | 'planned_commitment'
  | 'living_estimate';

export interface LiquidityTimelineEvent {
  id: string;
  date: string;
  month: string;
  kind: LiquidityTimelineEventKind;
  label: string;
  subtitle: string;
  amount_original: number;
  currency: string;
  amount_ars: number;
  running_balance_ars: number;
  is_overdue: boolean;
  is_undated: boolean;
  is_past_due?: boolean;
  original_date?: string;
  source_id?: string;
}

export interface LiquidityMonthlyGroup {
  month: string;
  events: LiquidityTimelineEvent[];
  month_inflows_ars: number;
  month_outflows_ars: number;
  month_net_ars: number;
  closing_balance_ars: number;
}

export interface PlannedItemEvaluation {
  item: PlannedItem;
  amount_ars: number;
  linked_count: number;
  linked_ars: number;
  remaining_ars: number;
  pending_commitments_count: number;
  pending_commitments_ars: number;
  floating_remaining_ars: number;
  commitments: PlannedCommitment[];
  progress_pct: number | null;
  is_over_budget: boolean;
  over_budget_ars: number;
  in_horizon: boolean;
  missing_fx: boolean;
}

export interface LiquidityPlanOptions {
  today: string;
  horizonMonths?: 1 | 3 | 6;
  selectedAccountIds?: string[];
  includeRecurringIncomes?: boolean;
  excludedRecurringIds?: string[];
  includedPastIncomeRecurringIds?: string[];
  livingEstimateEnabled?: boolean;
  livingEstimateArs?: number | null;
  fxRates?: FxRatesInput | null;
}

export interface LiquidityPlanResult {
  today: string;
  current_month: string;
  horizon_months: 1 | 3 | 6;
  horizon_end_month: string;
  base_liquidity_ars: number;
  selected_account_ids: string[];
  card_statements_total_ars: number;
  recurring_expenses_total_ars: number;
  recurring_incomes_total_ars: number;
  planned_expenses_remaining_ars: number;
  planned_incomes_total_ars: number;
  living_estimate_total_ars: number;
  total_expected_incomes_ars: number;
  total_expected_outflows_ars: number;
  current_month_outflows_ars: number;
  current_month_free_without_future_income_ars: number;
  free_today_conservative_ars: number;
  projected_with_plan_ars: number;
  min_balance_ars: number;
  min_balance_date: string;
  min_balance_event_label: string;
  has_cash_dip: boolean;
  beyond_horizon_card_ars: number;
  beyond_horizon_card_count: number;
  beyond_horizon_planned_count: number;
  beyond_horizon_planned_ars: number;
  missing_fx_currencies: SupportedCurrency[];
  planned_evaluations: PlannedItemEvaluation[];
  timeline: LiquidityTimelineEvent[];
  monthly_groups: LiquidityMonthlyGroup[];
}
