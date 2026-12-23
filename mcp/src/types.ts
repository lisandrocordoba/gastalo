export type SupportedCurrency = 'ARS' | 'USD' | 'BRL';

export type AccountType = 'wallet' | 'savings' | 'cash' | 'credit_card';

export type TransactionType =
  | 'expense'
  | 'income'
  | 'transfer'
  | 'investment'
  | 'third_party'
  | 'third_party_repayment'
  | 'adjustment';

export interface AccountWithBalance {
  id: string;
  name: string;
  type: AccountType;
  currency: SupportedCurrency;
  initial_balance: number;
  balance: number;
  color: string;
  is_default: number;
  due_day?: number | null;
  closing_day?: number | null;
}

export interface Category {
  id: string;
  name: string;
  icon: string;
  type: 'expense' | 'income' | 'both';
  color: string;
}

export interface Tag {
  id: string;
  name: string;
  color: string;
}

export interface Transaction {
  id: string;
  type: TransactionType;
  amount: number;
  currency: SupportedCurrency;
  account_id: string;
  to_account_id: string | null;
  to_amount?: number | null;
  category_id: string | null;
  description: string;
  occurred_at: string;
  source: string;
  installments_total: number | null;
  first_installment_month: string | null;
  statement_month: string | null;
  budget_month?: string | null;
  third_party_name: string | null;
  linked_group_id: string | null;
  planned_item_id?: string | null;
  tags: string[];
  created_at: string;
}

export interface RecurringItem {
  id: string;
  name: string;
  type: 'expense' | 'income';
  amount: number;
  currency: SupportedCurrency;
  account_id: string;
  category_id: string | null;
  day_of_month: number | null;
  start_month?: string | null;
  active: number;
}

export interface PlannedItem {
  id: string;
  name: string;
  type: 'income' | 'expense';
  amount: number;
  currency: SupportedCurrency;
  target_month: string;
  target_date: string | null;
  account_id: string | null;
  category_id: string | null;
  enabled: number;
  status: 'planned' | 'completed';
  notes: string | null;
  created_at: string;
}

export interface PlannedCommitment {
  id: string;
  planned_item_id: string;
  label: string;
  amount: number;
  currency: SupportedCurrency;
  due_date: string;
  status: 'pending' | 'paid';
  paid_transaction_id: string | null;
  created_at: string;
}

export interface PlannerCardStatementBreakdownItem {
  kind: 'one_pay' | 'installment' | 'recurring';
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

export interface PlannedLinkedTotals {
  ars: number;
  usd: number;
  brl: number;
  count: number;
}

export interface PlannerContext {
  upcoming_card_statements: PlannerCardStatementEntry[];
  posted_current_month_recurring_ids: string[];
  planned_linked_totals: Record<string, PlannedLinkedTotals>;
  planned_commitments?: PlannedCommitment[];
  suggested_living_estimate_ars?: number;
  suggested_living_months_count?: number;
  current_month_variable_spent_ars?: number;
  third_party_pending_ars?: number;
}

export interface PlannerSettings {
  living_estimate_enabled: boolean;
  living_estimate_ars: number | null;
}

export interface FxSnapshot {
  source_label: string;
  usd_to_ars: number | null;
  brl_to_ars: number | null;
  is_stale?: boolean;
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
  paid_amount: number | null;
  remaining_due: number;
  items: Array<{
    transaction_id: string;
    description: string;
    installment_number: number;
    installments_total: number;
    installment_amount: number;
    type: 'expense' | 'third_party';
    third_party_name: string | null;
  }>;
  recurring_items: Array<{
    recurring_id: string;
    name: string;
    amount: number;
    currency: string;
    posted_transaction_id: string | null;
  }>;
}

export interface OverdueCardAlert {
  account_id: string;
  account_name: string;
  currency: string;
  statement_month: string;
  due_date: string;
  total_due: number;
  remaining_due?: number;
  status?: 'pending' | 'partial';
}

export interface BootstrapResponse {
  month: string;
  from: string;
  to: string;
  basis: 'cash' | 'accrual';
  statementMonth: string;
  today: string;
  timezone: string;
  accounts: AccountWithBalance[];
  categories: Category[];
  tags: Tag[];
  summary: {
    income: number;
    expense: number;
    expense_total_ars?: number;
    net: number;
    net_total_ars?: number;
    usd_expense: number;
    brl_expense?: number;
    investment_ars: number;
    investment_usd: number;
    card_purchases_ars: number;
    card_purchases_usd: number;
    third_party_pending: number;
    third_party_by_person: Array<{ name: string; lent: number; repaid: number; pending: number }>;
    by_category: Array<{ category_id: string; name: string; total: number }>;
    by_tag: Array<{ tag_id: string; name: string; total: number }>;
  };
  transactions: Transaction[];
  recurringItems: RecurringItem[];
  plannedItems: PlannedItem[];
  plannerContext?: PlannerContext;
  plannerSettings?: PlannerSettings;
  cardStatements: CardStatement[];
  overdueStatements: OverdueCardAlert[];
  fx?: FxSnapshot | null;
}

export interface CardAlertsRunResponse {
  today: string;
  sentCount: number;
  alerts: Array<{
    account_id: string;
    account_name: string;
    currency: string;
    statement_month: string;
    due_date: string;
    days_until_due: number;
    level: 'overdue' | 'due_today' | 'upcoming';
    total_due: number;
    remaining_due: number;
    unposted_recurring_total: number;
    unposted_recurring_count: number;
    status: 'pending' | 'partial';
  }>;
  skipped?: string;
  previewHtml?: string;
}
