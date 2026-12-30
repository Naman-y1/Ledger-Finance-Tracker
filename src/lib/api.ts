import type {
  AccountType,
  AccountWithBalance,
  AppSettings,
  AuthUser,
  BudgetsResponse,
  CategoryType,
  CategoryWithUsage,
  CsvColumnMapping,
  CsvCommitResponse,
  CsvPreviewResponse,
  DashboardResponse,
  ImportBatch,
  LoginResponse,
  PaginatedTransactions,
  RegenerateRecoveryCodesResponse,
  ReportsResponse,
  ResetPasswordResponse,
  SignupResponse,
  SupportedCurrency,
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

export const api = {
  // Auth
  getMe(): Promise<{ user: AuthUser }> {
    return request('/api/auth/me');
  },
  signup(body: {
    username: string;
    password: string;
    currency?: SupportedCurrency;
  }): Promise<SignupResponse> {
    return request('/api/auth/signup', { method: 'POST', body: JSON.stringify(body) });
  },
  login(body: { username: string; password: string }): Promise<LoginResponse> {
    return request('/api/auth/login', { method: 'POST', body: JSON.stringify(body) });
  },
  logout(): Promise<{ loggedOut: boolean }> {
    return request('/api/auth/logout', { method: 'POST' });
  },
  resetPassword(body: {
    username: string;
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

  // Settings & personal export
  getSettings(): Promise<AppSettings> {
    return request('/api/settings');
  },
  updateSettings(body: {
    currency: SupportedCurrency;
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

  // Budgets
  getBudgets(month: string): Promise<BudgetsResponse> {
    return request(`/api/budgets?month=${encodeURIComponent(month)}`);
  },
  upsertBudget(body: {
    category_id: string;
    month: string;
    limit_minor: number;
    rollover_enabled: boolean;
  }): Promise<BudgetsResponse> {
    return request('/api/budgets', { method: 'PUT', body: JSON.stringify(body) });
  },
  copyPreviousBudgets(month: string): Promise<{ copied: number; budgets: BudgetsResponse }> {
    return request('/api/budgets/copy-previous', {
      method: 'POST',
      body: JSON.stringify({ month }),
    });
  },
  deleteBudget(id: string): Promise<{ deleted: boolean }> {
    return request(`/api/budgets/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  // Dashboard & Reports
  getDashboard(month: string): Promise<DashboardResponse> {
    return request(`/api/dashboard?month=${encodeURIComponent(month)}`);
  },
  getReports(month: string): Promise<ReportsResponse> {
    return request(`/api/reports?month=${encodeURIComponent(month)}`);
  },

  // CSV Imports
  getImportBatches(): Promise<{ items: ImportBatch[] }> {
    return request('/api/imports/batches');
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
