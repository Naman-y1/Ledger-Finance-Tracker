export type AccountType = 'cash' | 'bank' | 'card' | 'savings';
export type CategoryType = 'income' | 'expense';
export type TransactionType = 'income' | 'expense' | 'transfer';
export type TransferDirection = 'out' | 'in';

export type SupportedCurrency = 'NPR' | 'USD' | 'INR' | 'EUR' | 'GBP' | 'CAD' | 'AUD' | 'JPY';

export interface AppSettings {
  currency: SupportedCurrency;
}

export interface AuthUser {
  id: string;
  username: string;
  created_at: string;
  remaining_recovery_codes: number;
}

export interface SignupResponse {
  user: AuthUser;
  recoveryCodes: string[];
}

export interface LoginResponse {
  user: AuthUser;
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
    created_at: string;
  };
  settings: AppSettings;
  accounts: AccountWithBalance[];
  categories: CategoryWithUsage[];
  budgets: Budget[];
  transactions: TransactionDetail[];
  import_batches: ImportBatch[];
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

export interface Transaction {
  id: string;
  account_id: string;
  category_id: string | null;
  type: TransactionType;
  amount_minor: number; // Always strictly positive integer (> 0)
  date: string; // YYYY-MM-DD
  merchant: string;
  note: string;
  transfer_group_id: string | null;
  transfer_direction: TransferDirection | null;
  is_refund: boolean;
  import_batch_id: string | null;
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
