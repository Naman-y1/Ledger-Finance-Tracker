import type {
  AccountType,
  AccountWithBalance,
  ActiveSessionInfo,
  AppSettings,
  AuditLogEntry,
  AuthUser,
  BudgetsResponse,
  CalendarSystem,
  CategorizationRule,
  CategoryType,
  CategoryWithUsage,
  CsvColumnMapping,
  CsvCommitResponse,
  CsvPreviewResponse,
  DashboardResponse,
  FxRateSnapshot,
  ImportBatch,
  LoginResponse,
  NumberFormatStyle,
  PaginatedTransactions,
  ParsedStatementResponse,
  PendingRecurringItem,
  ReceiptAttachment,
  ReconciliationStatus,
  RecurringFrequency,
  RecurringPostMode,
  RecurringRule,
  RegenerateRecoveryCodesResponse,
  ReimbursementStatus,
  ReportsResponse,
  ResetPasswordResponse,
  SavingsGoal,
  SignupResponse,
  SupportedCurrency,
  TotpSetupResponse,
  TransactionDetail,
  TransactionType,
  UserDataExport,
} from '@shared/types';

export class ApiError extends Error {
  status: number;
  fieldErrors?: Record<string, string[] | undefined>;

  constructor(
    message: string,
    status: number,
    fieldErrors?: Record<string, string[] | undefined>
  ) {
    super(message);
    this.status = status;
    this.fieldErrors = fieldErrors;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/') && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ledger:unauthorized'));
    }
    const errObj = data as {
      error?: string;
      fieldErrors?: Record<string, string[] | undefined>;
    } | null;
    throw new ApiError(
      errObj?.error ?? `Request failed (${res.status})`,
      res.status,
      errObj?.fieldErrors
    );
  }

  return data as T;
}

export interface TransactionSplitInput {
  category_id: string | null;
  amount_minor: number;
  note?: string;
}

export const api = {
  // Auth
  getMe(): Promise<{ user: AuthUser }> {
    return request('/api/auth/me');
  },
  signup(body: {
    username: string;
    email: string;
    password: string;
    currency?: SupportedCurrency;
  }): Promise<SignupResponse> {
    return request('/api/auth/signup', { method: 'POST', body: JSON.stringify(body) });
  },
  login(body: { identifier: string; password: string }): Promise<LoginResponse> {
    return request('/api/auth/login', { method: 'POST', body: JSON.stringify(body) });
  },
  verify2faLogin(body: {
    challenge_token: string;
    code: string;
  }): Promise<{ user: AuthUser; used_recovery_code: boolean }> {
    return request('/api/auth/login/2fa', { method: 'POST', body: JSON.stringify(body) });
  },
  logout(): Promise<{ loggedOut: boolean }> {
    return request('/api/auth/logout', { method: 'POST' });
  },
  resetPassword(body: {
    identifier: string;
    recoveryCode: string;
    newPassword: string;
  }): Promise<ResetPasswordResponse> {
    return request('/api/auth/reset-password', { method: 'POST', body: JSON.stringify(body) });
  },
  changePassword(body: {
    currentPassword: string;
    newPassword: string;
  }): Promise<{ user: AuthUser }> {
    return request('/api/auth/change-password', { method: 'POST', body: JSON.stringify(body) });
  },
  addEmail(body: { email: string }): Promise<{ user: AuthUser }> {
    return request('/api/auth/email', { method: 'POST', body: JSON.stringify(body) });
  },
  regenerateRecoveryCodes(body: {
    password: string;
  }): Promise<RegenerateRecoveryCodesResponse> {
    return request('/api/auth/recovery-codes/regenerate', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  deleteAccount(body: { password: string }): Promise<{ deleted: boolean }> {
    return request('/api/auth/account', { method: 'DELETE', body: JSON.stringify(body) });
  },

  // Active Sessions, 2FA, Audit Log
  getSessions(): Promise<{ items: ActiveSessionInfo[] }> {
    return request('/api/auth/sessions');
  },
  revokeSession(id: string): Promise<{ revoked: boolean }> {
    return request(`/api/auth/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  setup2fa(): Promise<TotpSetupResponse> {
    return request('/api/auth/2fa/setup', { method: 'POST' });
  },
  verify2fa(body: { code: string }): Promise<{ user: AuthUser }> {
    return request('/api/auth/2fa/verify', { method: 'POST', body: JSON.stringify(body) });
  },
  disable2fa(body: { password: string; code: string }): Promise<{ user: AuthUser }> {
    return request('/api/auth/2fa/disable', { method: 'POST', body: JSON.stringify(body) });
  },
  getAuditLogs(limit = 60): Promise<{ items: AuditLogEntry[] }> {
    return request(`/api/auth/audit-logs?limit=${encodeURIComponent(String(limit))}`);
  },

  // Settings & personal export
  getSettings(): Promise<AppSettings> {
    return request('/api/settings');
  },
  updateSettings(body: {
    currency?: SupportedCurrency;
    calendar_system?: CalendarSystem;
    number_format?: NumberFormatStyle;
    applyToAccounts?: boolean;
  }): Promise<AppSettings> {
    return request('/api/settings', { method: 'PATCH', body: JSON.stringify(body) });
  },
  loadSampleData(): Promise<{
    accountsCreated: number;
    transactionsCreated: number;
    budgetsCreated: number;
  }> {
    return request('/api/settings/sample-data', { method: 'POST' });
  },
  exportMyData(): Promise<UserDataExport> {
    return request('/api/settings/export');
  },

  // Accounts
  getAccounts(includeArchived = true): Promise<{ items: AccountWithBalance[] }> {
    return request(`/api/accounts?includeArchived=${includeArchived ? 'true' : 'false'}`);
  },
  createAccount(body: {
    name: string;
    type: AccountType;
    currency: string;
    initial_balance_minor: number;
  }): Promise<AccountWithBalance> {
    return request('/api/accounts', { method: 'POST', body: JSON.stringify(body) });
  },
  updateAccount(
    id: string,
    body: Partial<{
      name: string;
      type: AccountType;
      currency: string;
      initial_balance_minor: number;
      is_archived: boolean;
    }>
  ): Promise<AccountWithBalance> {
    return request(`/api/accounts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  // Categories
  getCategories(): Promise<{ items: CategoryWithUsage[] }> {
    return request('/api/categories');
  },
  createCategory(body: {
    name: string;
    type: CategoryType;
    color: string;
    icon: string;
  }): Promise<CategoryWithUsage> {
    return request('/api/categories', { method: 'POST', body: JSON.stringify(body) });
  },
  updateCategory(
    id: string,
    body: Partial<{ name: string; color: string; icon: string }>
  ): Promise<CategoryWithUsage> {
    return request(`/api/categories/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },
  deleteCategory(
    id: string,
    opts: { mode: 'uncategorize' | 'reassign'; targetCategoryId?: string }
  ): Promise<{ deleted: boolean; affected_transactions: number }> {
    const params = new URLSearchParams({ mode: opts.mode });
    if (opts.targetCategoryId) params.set('targetCategoryId', opts.targetCategoryId);
    return request(`/api/categories/${encodeURIComponent(id)}?${params.toString()}`, {
      method: 'DELETE',
    });
  },

  // Transactions
  getTransactions(params: {
    search?: string;
    accountId?: string;
    categoryId?: string;
    type?: TransactionType | '';
    from?: string;
    to?: string;
    reconciliationStatus?: ReconciliationStatus | '';
    reimbursementStatus?: ReimbursementStatus | '';
    tag?: string;
    page?: number;
    pageSize?: number;
  }): Promise<PaginatedTransactions> {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.accountId) qs.set('accountId', params.accountId);
    if (params.categoryId) qs.set('categoryId', params.categoryId);
    if (params.type) qs.set('type', params.type);
    if (params.from) qs.set('from', params.from);
    if (params.to) qs.set('to', params.to);
    if (params.reconciliationStatus) qs.set('reconciliationStatus', params.reconciliationStatus);
    if (params.reimbursementStatus) qs.set('reimbursementStatus', params.reimbursementStatus);
    if (params.tag) qs.set('tag', params.tag);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    return request(`/api/transactions?${qs.toString()}`);
  },
  createTransaction(body: {
    type: TransactionType;
    account_id: string;
    to_account_id?: string | null;
    category_id?: string | null;
    amount_minor: number;
    date: string;
    merchant: string;
    note: string;
    is_refund?: boolean;
    reconciliation_status?: ReconciliationStatus;
    tags?: string[];
    reimbursement_status?: ReimbursementStatus;
    reimbursement_counterparty?: string;
    reimbursable_minor?: number;
    splits?: TransactionSplitInput[];
  }): Promise<{ transaction: TransactionDetail; linked?: TransactionDetail }> {
    return request('/api/transactions', { method: 'POST', body: JSON.stringify(body) });
  },
  updateTransaction(
    id: string,
    body: Partial<{
      type: TransactionType;
      account_id: string;
      to_account_id: string | null;
      category_id: string | null;
      amount_minor: number;
      date: string;
      merchant: string;
      note: string;
      is_refund: boolean;
      reconciliation_status: ReconciliationStatus;
      tags: string[];
      reimbursement_status: ReimbursementStatus;
      reimbursement_counterparty: string;
      reimbursable_minor: number;
      splits: TransactionSplitInput[];
    }>
  ): Promise<{ transaction: TransactionDetail }> {
    return request(`/api/transactions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },
  deleteTransaction(id: string): Promise<{ deleted: boolean; deleted_count: number }> {
    return request(`/api/transactions/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  bulkTransactions(body: {
    ids: string[];
    action: 'categorize' | 'add_tag' | 'set_status' | 'set_reimbursement' | 'delete';
    category_id?: string | null;
    tag?: string;
    reconciliation_status?: ReconciliationStatus;
    reimbursement_status?: ReimbursementStatus;
  }): Promise<{ action: string; updated?: number; deleted?: number }> {
    return request('/api/transactions/bulk', { method: 'POST', body: JSON.stringify(body) });
  },
  reconcileAccount(body: {
    account_id: string;
    statement_date: string;
    statement_balance_minor: number;
    transaction_ids: string[];
  }): Promise<{
    reconciled_count: number;
    reconciled_balance_minor: number;
    statement_balance_minor: number;
    difference_minor: number;
  }> {
    return request('/api/transactions/reconcile', { method: 'POST', body: JSON.stringify(body) });
  },

  // Receipts Vault
  getTransactionReceipts(transactionId: string): Promise<{ items: ReceiptAttachment[] }> {
    return request(`/api/receipts/transaction/${encodeURIComponent(transactionId)}`);
  },
  uploadReceipt(
    transactionId: string,
    body: { filename: string; data_base64: string }
  ): Promise<ReceiptAttachment> {
    return request(`/api/receipts/transaction/${encodeURIComponent(transactionId)}`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  deleteReceipt(id: string): Promise<{ deleted: boolean }> {
    return request(`/api/receipts/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  getReceiptFileUrl(id: string): string {
    return `/api/receipts/${encodeURIComponent(id)}/file`;
  },

  // Budgets
  getBudgets(month: string, calendar: CalendarSystem = 'ad'): Promise<BudgetsResponse> {
    return request(
      `/api/budgets?month=${encodeURIComponent(month)}&calendar=${encodeURIComponent(calendar)}`
    );
  },
  upsertBudget(body: {
    category_id: string;
    month: string;
    limit_minor: number;
    rollover_enabled: boolean;
    calendar?: CalendarSystem;
  }): Promise<BudgetsResponse> {
    return request('/api/budgets', { method: 'PUT', body: JSON.stringify(body) });
  },
  copyPreviousBudgets(
    month: string,
    calendar: CalendarSystem = 'ad'
  ): Promise<{ copied: number; budgets: BudgetsResponse }> {
    return request('/api/budgets/copy-previous', {
      method: 'POST',
      body: JSON.stringify({ month, calendar }),
    });
  },
  deleteBudget(id: string): Promise<{ deleted: boolean }> {
    return request(`/api/budgets/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  // Dashboard & Reports
  getDashboard(month: string, calendar: CalendarSystem = 'ad'): Promise<DashboardResponse> {
    return request(
      `/api/dashboard?month=${encodeURIComponent(month)}&calendar=${encodeURIComponent(calendar)}`
    );
  },
  getReports(
    month: string,
    calendar: CalendarSystem = 'ad',
    netWorthMonths = 12
  ): Promise<ReportsResponse> {
    return request(
      `/api/reports?month=${encodeURIComponent(month)}&calendar=${encodeURIComponent(calendar)}&netWorthMonths=${encodeURIComponent(String(netWorthMonths))}`
    );
  },

  // Recurring Transactions
  getRecurring(
    asOf?: string
  ): Promise<{ rules: RecurringRule[]; pending: PendingRecurringItem[] }> {
    const qs = asOf ? `?asOf=${encodeURIComponent(asOf)}` : '';
    return request(`/api/recurring${qs}`);
  },
  runRecurring(upToDate?: string): Promise<{
    autoPosted: number;
    queuedForReview: number;
    rules: RecurringRule[];
    pending: PendingRecurringItem[];
  }> {
    return request('/api/recurring/run', {
      method: 'POST',
      body: JSON.stringify(upToDate ? { upToDate } : {}),
    });
  },
  createRecurringRule(body: {
    name: string;
    type: TransactionType;
    account_id: string;
    to_account_id?: string | null;
    category_id?: string | null;
    amount_minor: number;
    merchant?: string;
    note?: string;
    frequency: RecurringFrequency;
    interval_count?: number;
    day_of_month?: number | null;
    is_last_day_of_month?: boolean;
    day_of_week?: number | null;
    start_date: string;
    end_date?: string | null;
    post_mode: RecurringPostMode;
    is_active?: boolean;
  }): Promise<RecurringRule> {
    return request('/api/recurring', { method: 'POST', body: JSON.stringify(body) });
  },
  updateRecurringRule(
    id: string,
    body: Partial<{
      name: string;
      amount_minor: number;
      merchant: string;
      note: string;
      category_id: string | null;
      post_mode: RecurringPostMode;
      is_active: boolean;
      next_due_date: string;
      end_date: string | null;
    }>
  ): Promise<RecurringRule> {
    return request(`/api/recurring/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },
  deleteRecurringRule(id: string): Promise<{ deleted: boolean }> {
    return request(`/api/recurring/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  approvePendingRecurring(
    id: string,
    body?: { amount_minor?: number; date?: string; merchant?: string; note?: string }
  ): Promise<{ transactionId: string }> {
    return request(`/api/recurring/pending/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  },
  skipPendingRecurring(id: string): Promise<{ skipped: boolean }> {
    return request(`/api/recurring/pending/${encodeURIComponent(id)}/skip`, {
      method: 'POST',
    });
  },

  // Savings Goals
  getGoals(): Promise<{ items: SavingsGoal[] }> {
    return request('/api/goals');
  },
  createGoal(body: {
    name: string;
    target_minor: number;
    saved_minor?: number;
    deadline_date?: string | null;
    linked_account_id?: string | null;
    currency?: SupportedCurrency;
    color?: string;
    note?: string;
  }): Promise<SavingsGoal> {
    return request('/api/goals', { method: 'POST', body: JSON.stringify(body) });
  },
  updateGoal(
    id: string,
    body: Partial<{
      name: string;
      target_minor: number;
      saved_minor: number;
      deadline_date: string | null;
      linked_account_id: string | null;
      color: string;
      note: string;
      is_completed: boolean;
    }>
  ): Promise<SavingsGoal> {
    return request(`/api/goals/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },
  contributeGoal(id: string, delta_minor: number): Promise<SavingsGoal> {
    return request(`/api/goals/${encodeURIComponent(id)}/contribute`, {
      method: 'POST',
      body: JSON.stringify({ delta_minor }),
    });
  },
  deleteGoal(id: string): Promise<{ deleted: boolean }> {
    return request(`/api/goals/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  // FX Rate Snapshots
  getFxRates(): Promise<{ items: FxRateSnapshot[] }> {
    return request('/api/fx');
  },
  upsertFxRate(body: {
    from_currency: SupportedCurrency;
    to_currency: SupportedCurrency;
    rate_micros: number;
    effective_date: string;
  }): Promise<FxRateSnapshot> {
    return request('/api/fx', { method: 'PUT', body: JSON.stringify(body) });
  },
  deleteFxRate(id: string): Promise<{ deleted: boolean }> {
    return request(`/api/fx/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  // Auto-Categorization Rules
  getRules(): Promise<{ items: CategorizationRule[] }> {
    return request('/api/rules');
  },
  evaluateRules(body: {
    merchant: string;
    note?: string;
    type: 'income' | 'expense';
  }): Promise<{
    match: {
      rule_id: string;
      rule_name: string;
      category_id: string | null;
      tag: string;
    } | null;
  }> {
    return request('/api/rules/evaluate', { method: 'POST', body: JSON.stringify(body) });
  },
  createRule(body: {
    name: string;
    match_field: 'merchant' | 'note' | 'any';
    match_type: 'contains' | 'starts_with' | 'exact';
    pattern: string;
    tx_type: 'income' | 'expense' | 'any';
    category_id?: string | null;
    tag?: string;
    priority?: number;
    is_active?: boolean;
  }): Promise<CategorizationRule> {
    return request('/api/rules', { method: 'POST', body: JSON.stringify(body) });
  },
  updateRule(
    id: string,
    body: Partial<{
      name: string;
      match_field: 'merchant' | 'note' | 'any';
      match_type: 'contains' | 'starts_with' | 'exact';
      pattern: string;
      tx_type: 'income' | 'expense' | 'any';
      category_id: string | null;
      tag: string;
      priority: number;
      is_active: boolean;
    }>
  ): Promise<CategorizationRule> {
    return request(`/api/rules/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },
  deleteRule(id: string): Promise<{ deleted: boolean }> {
    return request(`/api/rules/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  // CSV / Excel / PDF Imports
  getImportBatches(): Promise<{ items: ImportBatch[] }> {
    return request('/api/imports/batches');
  },
  parseStatementFile(body: {
    filename: string;
    data_base64: string;
    sheet_name?: string;
  }): Promise<ParsedStatementResponse> {
    return request('/api/imports/parse-file', { method: 'POST', body: JSON.stringify(body) });
  },
  previewCsvImport(body: {
    account_id: string;
    headers: string[];
    rows: string[][];
    mapping: CsvColumnMapping;
  }): Promise<CsvPreviewResponse> {
    return request('/api/imports/preview', { method: 'POST', body: JSON.stringify(body) });
  },
  commitCsvImport(body: {
    account_id: string;
    filename: string;
    rows: Array<{
      date: string;
      merchant: string;
      note: string;
      type: 'income' | 'expense';
      is_refund: boolean;
      amount_minor: number;
      category_id?: string | null;
      tags?: string[];
    }>;
    skipped_count: number;
    error_count: number;
  }): Promise<CsvCommitResponse> {
    return request('/api/imports/commit', { method: 'POST', body: JSON.stringify(body) });
  },
  undoImportBatch(batchId: string): Promise<{ undone: boolean; deleted_transactions: number }> {
    return request(`/api/imports/batches/${encodeURIComponent(batchId)}`, {
      method: 'DELETE',
    });
  },
};
