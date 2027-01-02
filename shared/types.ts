export type AccountType = 'cash' | 'bank' | 'card' | 'savings';
export type CategoryType = 'income' | 'expense';
export type TransactionType = 'income' | 'expense' | 'transfer';
export type TransferDirection = 'out' | 'in';

export type SupportedCurrency = 'NPR' | 'USD' | 'INR' | 'EUR' | 'GBP' | 'CAD' | 'AUD' | 'JPY';
export type CalendarSystem = 'ad' | 'bs';
export type NumberFormatStyle = 'standard' | 'south_asian';
export type ReconciliationStatus = 'uncleared' | 'cleared' | 'reconciled';
export type ReimbursementStatus = 'none' | 'owed' | 'settled';
export type RecurringFrequency = 'daily' | 'weekly' | 'monthly';
export type RecurringPostMode = 'auto' | 'review';

export interface AppSettings {
  currency: SupportedCurrency;
  calendar_system: CalendarSystem;
  number_format: NumberFormatStyle;
}

export interface AuthUser {
  id: string;
  username: string;
  email: string | null;
  created_at: string;
  remaining_recovery_codes: number;
  totp_enabled: boolean;
}

export interface ActiveSessionInfo {
  id: string;
  device_label: string;
  ip_address: string;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  is_current: boolean;
}

export interface AuditLogEntry {
  id: string;
  event_type: string;
  ip_address: string;
  user_agent: string;
  detail: string;
  created_at: string;
}

export interface TotpSetupResponse {
  secret: string;
  otpauth_uri: string;
  qr_svg: string;
}

export interface SignupResponse {
  user: AuthUser;
  recoveryCodes: string[];
}

export interface LoginResponse {
  user?: AuthUser;
  requires_2fa?: boolean;
  challenge_token?: string;
}

export interface ResetPasswordResponse {
  user: AuthUser;
  remaining_recovery_codes: number;
}

export interface RegenerateRecoveryCodesResponse {
  recoveryCodes: string[];
  remaining_recovery_codes: number;
}

export interface UserDataExport {
  exported_at: string;
  user: {
    id: string;
    username: string;
    email: string | null;
    created_at: string;
  };
  settings: AppSettings;
  accounts: AccountWithBalance[];
  categories: CategoryWithUsage[];
  budgets: Budget[];
  transactions: TransactionDetail[];
  import_batches: ImportBatch[];
  recurring_rules: RecurringRule[];
  savings_goals: SavingsGoal[];
  fx_rates: FxRateSnapshot[];
  categorization_rules: CategorizationRule[];
}

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  currency: string;
  initial_balance_minor: number;
  is_archived: boolean;
  created_at: string;
}

export interface AccountWithBalance extends Account {
  live_balance_minor: number;
  transaction_count: number;
}

export interface Category {
  id: string;
  name: string;
  type: CategoryType;
  color: string;
  icon: string;
}

export interface CategoryWithUsage extends Category {
  transaction_count: number;
  budget_count: number;
}

export interface TransactionSplit {
  id: string;
  transaction_id: string;
  category_id: string | null;
  category_name?: string | null;
  category_color?: string | null;
  category_icon?: string | null;
  amount_minor: number;
  note: string;
}

export interface ReceiptAttachment {
  id: string;
  transaction_id: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
}

export interface Transaction {
  id: string;
  account_id: string;
  category_id: string | null;
  type: TransactionType;
  amount_minor: number; // Always strictly positive integer (> 0)
  date: string; // YYYY-MM-DD (Gregorian canonical)
  merchant: string;
  note: string;
  transfer_group_id: string | null;
  transfer_direction: TransferDirection | null;
  is_refund: boolean;
  import_batch_id: string | null;
  reconciliation_status: ReconciliationStatus;
  tags: string[];
  reimbursement_status: ReimbursementStatus;
  reimbursement_counterparty: string;
  reimbursable_minor: number;
  created_at: string;
}

export interface TransactionDetail extends Transaction {
  account_name: string;
  account_currency: string;
  category_name: string | null;
  category_color: string | null;
  category_icon: string | null;
  counterpart_account_id: string | null;
  counterpart_account_name: string | null;
  splits: TransactionSplit[];
  receipt_count: number;
}

export interface PaginatedTransactions {
  items: TransactionDetail[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface Budget {
  id: string;
  category_id: string;
  month: string; // YYYY-MM
  limit_minor: number;
  rollover_enabled: boolean;
}

export interface BudgetStatus {
  budget_id: string | null;
  category_id: string;
  category_name: string;
  category_color: string;
  category_icon: string;
  month: string;
  limit_minor: number; // Base limit for this month (0 if unset)
  rollover_enabled: boolean;
  rollover_minor: number; // Unspent surplus carried from previous month
  effective_limit_minor: number; // limit_minor + rollover_minor
  spent_minor: number; // Net expense in this category for this month (excluding transfers)
  remaining_minor: number; // effective_limit_minor - spent_minor
  percent_used: number; // 0..N (rounded to 1 decimal)
  status: 'unset' | 'ok' | 'warning' | 'over'; // <80, 80-99.9, >=100
  has_budget: boolean;
}

export interface BudgetsResponse {
  month: string;
  currency: string;
  summary: {
    total_budgeted_minor: number;
    total_rollover_minor: number;
    total_effective_budget_minor: number;
    total_spent_budgeted_minor: number;
    total_spent_all_minor: number;
    total_remaining_minor: number;
    categories_over_budget: number;
    categories_warning: number;
  };
  items: BudgetStatus[];
}

export interface DashboardResponse {
  month: string;
  previous_month: string;
  currency: string;
  kpis: {
    total_net_balance_minor: number;
    previous_net_balance_minor: number;
    net_balance_change_pct: number | null;
    monthly_income_minor: number;
    previous_income_minor: number;
    income_change_pct: number | null;
    monthly_expense_minor: number;
    previous_expense_minor: number;
    expense_change_pct: number | null;
    net_cash_flow_minor: number;
    previous_net_cash_flow_minor: number;
    net_cash_flow_change_pct: number | null;
  };
  spending_by_category: Array<{
    category_id: string | null;
    category_name: string;
    category_color: string;
    category_icon: string;
    amount_minor: number;
    share_pct: number;
    transaction_count: number;
  }>;
  recent_transactions: TransactionDetail[];
  budget_alerts: BudgetStatus[];
  upcoming_bills: UpcomingBillItem[];
  cash_flow_projection: CashFlowProjection;
  pending_recurring_count: number;
  shared_owed_summary: {
    owed_minor: number;
    owed_count: number;
    settled_minor: number;
  };
}

export interface RecurringRule {
  id: string;
  name: string;
  type: TransactionType;
  account_id: string;
  account_name?: string;
  account_currency?: string;
  to_account_id: string | null;
  to_account_name?: string | null;
  category_id: string | null;
  category_name?: string | null;
  category_color?: string | null;
  amount_minor: number;
  merchant: string;
  note: string;
  frequency: RecurringFrequency;
  interval_count: number;
  day_of_month: number | null;
  is_last_day_of_month: boolean;
  day_of_week: number | null;
  start_date: string;
  end_date: string | null;
  next_due_date: string;
  post_mode: RecurringPostMode;
  is_active: boolean;
  created_at: string;
}

export interface PendingRecurringItem {
  id: string;
  rule_id: string;
  rule_name: string;
  type: TransactionType;
  account_id: string;
  account_name: string;
  account_currency: string;
  to_account_id: string | null;
  to_account_name: string | null;
  category_id: string | null;
  category_name: string | null;
  due_date: string;
  amount_minor: number;
  merchant: string;
  note: string;
  status: 'pending' | 'posted' | 'skipped';
  created_at: string;
}

export interface UpcomingBillItem {
  rule_id: string;
  name: string;
  type: TransactionType;
  due_date: string;
  days_until: number;
  amount_minor: number;
  currency: string;
  account_name: string;
  to_account_name: string | null;
  category_name: string | null;
  post_mode: RecurringPostMode;
}

export interface CashFlowProjection {
  current_balance_minor: number;
  expected_income_minor: number;
  upcoming_bills_minor: number;
  projected_end_of_month_minor: number;
  horizon_end_date: string;
}

export interface SavingsGoal {
  id: string;
  name: string;
  target_minor: number;
  saved_minor: number;
  effective_saved_minor: number;
  remaining_minor: number;
  percent_complete: number;
  deadline_date: string | null;
  months_remaining: number | null;
  required_monthly_minor: number | null;
  linked_account_id: string | null;
  linked_account_name: string | null;
  currency: string;
  color: string;
  note: string;
  is_completed: boolean;
  created_at: string;
}

export interface FxRateSnapshot {
  id: string;
  from_currency: string;
  to_currency: string;
  rate_micros: number;
  effective_date: string;
  created_at: string;
}

export interface NetWorthPoint {
  month: string;
  label: string;
  assets_minor: number;
  liabilities_minor: number;
  net_worth_minor: number;
}

export interface CategorizationRule {
  id: string;
  name: string;
  match_field: 'merchant' | 'note' | 'any';
  match_type: 'contains' | 'starts_with' | 'exact';
  pattern: string;
  tx_type: 'income' | 'expense' | 'any';
  category_id: string | null;
  category_name?: string | null;
  tag: string;
  priority: number;
  is_active: boolean;
  created_at: string;
}

export interface ReportsResponse {
  month: string;
  previous_month: string;
  currency: string;
  six_month_series: Array<{
    month: string;
    label: string;
    income_minor: number;
    expense_minor: number;
    net_cash_flow_minor: number;
  }>;
  top_merchants: Array<{
    merchant: string;
    amount_minor: number;
    transaction_count: number;
    share_pct: number;
  }>;
  net_worth_series: NetWorthPoint[];
  net_worth_months: number;
  category_comparison: Array<{
    category_id: string | null;
    category_name: string;
    category_color: string;
    category_icon: string;
    this_month_minor: number;
    last_month_minor: number;
    delta_minor: number;
    delta_pct: number | null;
  }>;
}

export type DateFormatOption =
  | 'auto'
  | 'YYYY-MM-DD'
  | 'MM/DD/YYYY'
  | 'DD/MM/YYYY'
  | 'YYYY/MM/DD'
  | 'MMM DD, YYYY';

export type AmountSignConvention = 'negative_expense' | 'positive_expense';

export interface CsvColumnMapping {
  dateColumn: string;
  merchantColumn: string;
  amountMode: 'single' | 'split';
  amountColumn?: string;
  debitColumn?: string;
  creditColumn?: string;
  categoryColumn?: string;
  noteColumn?: string;
  dateFormat: DateFormatOption;
  signConvention: AmountSignConvention;
}

export interface CsvPreviewRow {
  rowIndex: number;
  rawDate: string;
  rawMerchant: string;
  rawAmount: string;
  date: string | null;
  merchant: string;
  normalizedMerchant: string;
  note: string;
  type: 'income' | 'expense';
  is_refund: boolean;
  amount_minor: number | null;
  suggested_category_id: string | null;
  suggested_tags: string[];
  suggestion_reason: string | null;
  is_duplicate: boolean;
  duplicate_reason: string | null;
  error: string | null;
  selected: boolean;
}

export interface CsvPreviewResponse {
  rows: CsvPreviewRow[];
  summary: {
    total: number;
    valid: number;
    duplicates: number;
    errors: number;
  };
}

export interface ImportBatch {
  id: string;
  account_id: string;
  account_name?: string;
  filename: string;
  imported_count: number;
  skipped_count: number;
  error_count: number;
  created_at: string;
}

export interface CsvCommitResponse {
  batch: ImportBatch;
  imported: number;
  skipped: number;
  errors: number;
}

export interface ParsedStatementResponse {
  file_type: 'csv' | 'xls' | 'xlsx' | 'pdf';
  headers: string[];
  rows: string[][];
  sheet_names?: string[];
  active_sheet?: string;
  page_count?: number;
  warnings: string[];
  raw_sample_lines?: string[];
}
