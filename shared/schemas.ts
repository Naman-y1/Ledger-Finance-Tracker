import { z } from 'zod';
import { isValidDateString, isValidMonthString } from './dates.js';

export const accountTypeSchema = z.enum(['cash', 'bank', 'card', 'savings']);
export const categoryTypeSchema = z.enum(['income', 'expense']);
export const transactionTypeSchema = z.enum(['income', 'expense', 'transfer']);

export const dateStringSchema = z
  .string()
  .refine(isValidDateString, { message: 'Enter a valid calendar date (YYYY-MM-DD)' });

export const monthStringSchema = z
  .string()
  .refine(isValidMonthString, { message: 'Enter a valid month (YYYY-MM)' });

export const positiveMinorSchema = z
  .number()
  .int('Amount must be an integer minor unit')
  .positive('Amount must be greater than 0');

export const safeMinorSchema = z
  .number()
  .int('Balance must be an integer minor unit')
  .refine(Number.isSafeInteger, 'Amount is out of safe range');

export const usernameSchema = z
  .string()
  .trim()
  .min(3, 'Username must be at least 3 characters')
  .max(32, 'Username must be at most 32 characters')
  .regex(
    /^[a-zA-Z0-9._-]+$/,
    'Username may only contain letters, numbers, dots, hyphens, and underscores'
  );

export const emailSchema = z
  .string()
  .trim()
  .min(3, 'Email address is required')
  .max(254, 'Email address is too long')
  .email('Enter a valid email address');

export const addEmailSchema = z.object({
  email: emailSchema,
});

export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters');

export const signupSchema = z.object({
  username: usernameSchema,
  email: emailSchema,
  password: passwordSchema,
  currency: z
    .enum(['NPR', 'USD', 'INR', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY'])
    .optional()
    .default('NPR'),
});

export const loginSchema = z
  .object({
    identifier: z.string().trim().max(254).optional(),
    username: z.string().trim().max(254).optional(),
    password: z.string().min(1, 'Password is required').max(128),
  })
  .superRefine((data, ctx) => {
    const value = (data.identifier || data.username || '').trim();
    if (!value) {
      ctx.addIssue({
        code: 'custom',
        path: ['identifier'],
        message: 'Email or username is required',
      });
    }
  })
  .transform((data) => ({
    identifier: (data.identifier || data.username || '').trim(),
    password: data.password,
  }));

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required').max(128),
  newPassword: passwordSchema,
});

export const resetPasswordSchema = z
  .object({
    identifier: z.string().trim().max(254).optional(),
    username: z.string().trim().max(254).optional(),
    recoveryCode: z.string().trim().min(4, 'Recovery code is required').max(64),
    newPassword: passwordSchema,
  })
  .superRefine((data, ctx) => {
    const value = (data.identifier || data.username || '').trim();
    if (!value) {
      ctx.addIssue({
        code: 'custom',
        path: ['identifier'],
        message: 'Email or username is required',
      });
    }
  })
  .transform((data) => ({
    identifier: (data.identifier || data.username || '').trim(),
    recoveryCode: data.recoveryCode,
    newPassword: data.newPassword,
  }));

export const passwordConfirmSchema = z.object({
  password: z.string().min(1, 'Password is required').max(128),
});

export const supportedCurrencySchema = z.enum([
  'NPR',
  'USD',
  'INR',
  'EUR',
  'GBP',
  'CAD',
  'AUD',
  'JPY',
]);

export const updateSettingsSchema = z.object({
  currency: supportedCurrencySchema.optional(),
  applyToAccounts: z.boolean().optional().default(true),
  calendar_system: z.enum(['ad', 'bs']).optional(),
  number_format: z.enum(['standard', 'south_asian']).optional(),
});

export const verify2faLoginSchema = z.object({
  challenge_token: z.string().min(10, 'Challenge token is required'),
  code: z.string().trim().min(4, 'Verification or recovery code is required').max(64),
});

export const totpVerifySchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit authenticator code'),
});

export const totpDisableSchema = z.object({
  password: z.string().min(1, 'Password is required').max(128),
  code: z.string().trim().min(6, 'Enter a 6-digit authenticator code or recovery code').max(64),
});

export const transactionSplitInputSchema = z.object({
  category_id: z.string().nullable().optional(),
  amount_minor: positiveMinorSchema,
  note: z.string().trim().max(240).optional().default(''),
});

export const reconciliationStatusSchema = z.enum(['uncleared', 'cleared', 'reconciled']);
export const reimbursementStatusSchema = z.enum(['none', 'owed', 'settled']);

export const createAccountSchema = z.object({
  name: z.string().trim().min(1, 'Account name is required').max(80, 'Account name is too long'),
  type: accountTypeSchema,
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .min(3, 'Currency code must be 3 letters')
    .max(3, 'Currency code must be 3 letters')
    .default('NPR'),
  initial_balance_minor: safeMinorSchema.default(0),
});

export const updateAccountSchema = z.object({
  name: z.string().trim().min(1, 'Account name is required').max(80).optional(),
  type: accountTypeSchema.optional(),
  currency: z.string().trim().toUpperCase().min(3).max(3).optional(),
  initial_balance_minor: safeMinorSchema.optional(),
  is_archived: z.boolean().optional(),
});

export const createCategorySchema = z.object({
  name: z.string().trim().min(1, 'Category name is required').max(60),
  type: categoryTypeSchema,
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Color must be a 6-digit hex code')
    .default('#334155'),
  icon: z.string().trim().min(1).max(40).default('tag'),
});

export const updateCategorySchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  icon: z.string().trim().min(1).max(40).optional(),
});

export const createTransactionSchema = z
  .object({
    type: transactionTypeSchema,
    account_id: z.string().min(1, 'Account is required'),
    to_account_id: z.string().optional().nullable(),
    category_id: z.string().optional().nullable(),
    amount_minor: positiveMinorSchema,
    date: dateStringSchema,
    merchant: z.string().trim().max(120).default(''),
    note: z.string().trim().max(500).default(''),
    is_refund: z.boolean().optional().default(false),
    reconciliation_status: reconciliationStatusSchema.optional().default('uncleared'),
    tags: z.array(z.string().trim().min(1).max(32)).max(12).optional().default([]),
    reimbursement_status: reimbursementStatusSchema.optional().default('none'),
    reimbursement_counterparty: z.string().trim().max(80).optional().default(''),
    reimbursable_minor: z.number().int().min(0).optional().default(0),
    splits: z.array(transactionSplitInputSchema).max(20).optional().default([]),
  })
  .superRefine((data, ctx) => {
    if (data.type === 'transfer') {
      if (!data.to_account_id) {
        ctx.addIssue({
          code: 'custom',
          path: ['to_account_id'],
          message: 'Destination account is required for transfers',
        });
      } else if (data.to_account_id === data.account_id) {
        ctx.addIssue({
          code: 'custom',
          path: ['to_account_id'],
          message: 'Source and destination accounts must be different',
        });
      }
      if (data.splits.length > 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['splits'],
          message: 'Transfers cannot have category splits',
        });
      }
    }
    if (data.is_refund && data.type !== 'expense') {
      ctx.addIssue({
        code: 'custom',
        path: ['is_refund'],
        message: 'Only expense transactions can be marked as refunds',
      });
    }
    if (data.splits.length > 0) {
      const splitSum = data.splits.reduce((acc, s) => acc + s.amount_minor, 0);
      if (splitSum !== data.amount_minor) {
        ctx.addIssue({
          code: 'custom',
          path: ['splits'],
          message: 'Split amounts must sum exactly to the transaction total',
        });
      }
    }
    if (data.reimbursable_minor > data.amount_minor) {
      ctx.addIssue({
        code: 'custom',
        path: ['reimbursable_minor'],
        message: 'Reimbursable amount cannot exceed total transaction amount',
      });
    }
  });

export const updateTransactionSchema = z
  .object({
    type: transactionTypeSchema.optional(),
    account_id: z.string().min(1).optional(),
    to_account_id: z.string().optional().nullable(),
    category_id: z.string().optional().nullable(),
    amount_minor: positiveMinorSchema.optional(),
    date: dateStringSchema.optional(),
    merchant: z.string().trim().max(120).optional(),
    note: z.string().trim().max(500).optional(),
    is_refund: z.boolean().optional(),
    reconciliation_status: reconciliationStatusSchema.optional(),
    tags: z.array(z.string().trim().min(1).max(32)).max(12).optional(),
    reimbursement_status: reimbursementStatusSchema.optional(),
    reimbursement_counterparty: z.string().trim().max(80).optional(),
    reimbursable_minor: z.number().int().min(0).optional(),
    splits: z.array(transactionSplitInputSchema).max(20).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.type === 'transfer' && data.to_account_id && data.account_id) {
      if (data.to_account_id === data.account_id) {
        ctx.addIssue({
          code: 'custom',
          path: ['to_account_id'],
          message: 'Source and destination accounts must be different',
        });
      }
    }
    if (data.splits && data.splits.length > 0 && data.amount_minor !== undefined) {
      const splitSum = data.splits.reduce((acc, s) => acc + s.amount_minor, 0);
      if (splitSum !== data.amount_minor) {
        ctx.addIssue({
          code: 'custom',
          path: ['splits'],
          message: 'Split amounts must sum exactly to the transaction total',
        });
      }
    }
  });

export const bulkUpdateTransactionsSchema = z.object({
  ids: z.array(z.string().min(1)).min(1, 'Select at least one transaction').max(500),
  action: z.enum(['categorize', 'add_tag', 'set_status', 'set_reimbursement', 'delete']),
  category_id: z.string().nullable().optional(),
  tag: z.string().trim().min(1).max(32).optional(),
  reconciliation_status: reconciliationStatusSchema.optional(),
  reimbursement_status: reimbursementStatusSchema.optional(),
});

export const reconcileFinishSchema = z.object({
  account_id: z.string().min(1, 'Account is required'),
  statement_date: dateStringSchema,
  statement_balance_minor: safeMinorSchema,
  transaction_ids: z
    .array(z.string().min(1).max(64))
    .max(2000, 'Too many transactions in a single reconciliation batch'),
});

export const runRecurringSchema = z.object({
  upToDate: dateStringSchema.optional(),
});

export const evaluateRuleSchema = z.object({
  merchant: z.string().max(200).default(''),
  note: z.string().max(500).default(''),
  type: z.enum(['income', 'expense']).default('expense'),
});

export const deleteCategoryOptionsSchema = z.object({
  mode: z.enum(['uncategorize', 'reassign']).default('uncategorize'),
  targetCategoryId: z.string().min(1).max(64).nullable().optional(),
});

export const createRecurringRuleSchema = z
  .object({
    name: z.string().trim().min(1, 'Rule name is required').max(100),
    type: transactionTypeSchema,
    account_id: z.string().min(1, 'Account is required'),
    to_account_id: z.string().nullable().optional(),
    category_id: z.string().nullable().optional(),
    amount_minor: positiveMinorSchema,
    merchant: z.string().trim().max(120).default(''),
    note: z.string().trim().max(500).default(''),
    frequency: z.enum(['daily', 'weekly', 'monthly']),
    interval_count: z.number().int().min(1).max(12).default(1),
    day_of_month: z.number().int().min(1).max(31).nullable().optional(),
    is_last_day_of_month: z.boolean().optional().default(false),
    day_of_week: z.number().int().min(0).max(6).nullable().optional(),
    start_date: dateStringSchema,
    end_date: dateStringSchema.nullable().optional(),
    post_mode: z.enum(['auto', 'review']).default('review'),
    is_active: z.boolean().optional().default(true),
  })
  .superRefine((data, ctx) => {
    if (data.type === 'transfer') {
      if (!data.to_account_id) {
        ctx.addIssue({
          code: 'custom',
          path: ['to_account_id'],
          message: 'Destination account is required for recurring transfers',
        });
      } else if (data.to_account_id === data.account_id) {
        ctx.addIssue({
          code: 'custom',
          path: ['to_account_id'],
          message: 'Source and destination accounts must be different',
        });
      }
    }
  });

export const updateRecurringRuleSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  amount_minor: positiveMinorSchema.optional(),
  merchant: z.string().trim().max(120).optional(),
  note: z.string().trim().max(500).optional(),
  category_id: z.string().nullable().optional(),
  post_mode: z.enum(['auto', 'review']).optional(),
  is_active: z.boolean().optional(),
  next_due_date: dateStringSchema.optional(),
  end_date: dateStringSchema.nullable().optional(),
});

export const approvePendingRecurringSchema = z.object({
  amount_minor: positiveMinorSchema.optional(),
  date: dateStringSchema.optional(),
  merchant: z.string().trim().max(120).optional(),
  note: z.string().trim().max(500).optional(),
  category_id: z.string().nullable().optional(),
});

export const createGoalSchema = z.object({
  name: z.string().trim().min(1, 'Goal name is required').max(100),
  target_minor: positiveMinorSchema,
  saved_minor: z.number().int().min(0).default(0),
  deadline_date: dateStringSchema.nullable().optional(),
  linked_account_id: z.string().nullable().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#15803d'),
  note: z.string().trim().max(300).default(''),
});

export const updateGoalSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  target_minor: positiveMinorSchema.optional(),
  saved_minor: z.number().int().min(0).optional(),
  deadline_date: dateStringSchema.nullable().optional(),
  linked_account_id: z.string().nullable().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  note: z.string().trim().max(300).optional(),
  is_completed: z.boolean().optional(),
});

export const contributeGoalSchema = z.object({
  delta_minor: safeMinorSchema.refine((v) => v !== 0, 'Contribution amount cannot be zero'),
});

export const upsertFxRateSchema = z.object({
  from_currency: supportedCurrencySchema,
  to_currency: supportedCurrencySchema,
  rate_micros: z.number().int().positive('Exchange rate must be positive'),
  effective_date: dateStringSchema,
});

export const createCategorizationRuleSchema = z.object({
  name: z.string().trim().min(1, 'Rule name is required').max(80),
  match_field: z.enum(['merchant', 'note', 'any']).default('merchant'),
  match_type: z.enum(['contains', 'starts_with', 'exact']).default('contains'),
  pattern: z.string().trim().min(1, 'Match pattern is required').max(100),
  tx_type: z.enum(['income', 'expense', 'any']).default('any'),
  category_id: z.string().nullable().optional(),
  tag: z.string().trim().max(32).default(''),
  priority: z.number().int().min(1).max(1000).default(100),
  is_active: z.boolean().optional().default(true),
});

export const updateCategorizationRuleSchema = createCategorizationRuleSchema.partial();

export const uploadReceiptSchema = z.object({
  filename: z.string().trim().min(1).max(180),
  data_base64: z
    .string()
    .min(16, 'Receipt file content is required')
    .max(7_200_000, 'Receipt exceeds maximum 5 MB file size'),
});

export const upsertBudgetSchema = z.object({
  category_id: z.string().min(1, 'Category is required'),
  month: monthStringSchema,
  limit_minor: z.number().int().min(0, 'Budget limit cannot be negative'),
  rollover_enabled: z.boolean().default(false),
});

export const csvMappingSchema = z.object({
  dateColumn: z.string().min(1, 'Date column is required'),
  merchantColumn: z.string().min(1, 'Description/Merchant column is required'),
  amountMode: z.enum(['single', 'split']),
  amountColumn: z.string().optional(),
  debitColumn: z.string().optional(),
  creditColumn: z.string().optional(),
  categoryColumn: z.string().optional(),
  noteColumn: z.string().optional(),
  dateFormat: z
    .enum(['auto', 'YYYY-MM-DD', 'MM/DD/YYYY', 'DD/MM/YYYY', 'YYYY/MM/DD', 'MMM DD, YYYY'])
    .default('auto'),
  signConvention: z.enum(['negative_expense', 'positive_expense']).default('negative_expense'),
});

export const csvPreviewRequestSchema = z.object({
  account_id: z.string().min(1, 'Target account is required'),
  headers: z.array(z.string().max(120)).max(64, 'Too many columns in import'),
  rows: z
    .array(z.array(z.string().max(1000)).max(64, 'Too many columns in row'))
    .max(5000, 'Maximum 5,000 rows per import preview'),
  mapping: csvMappingSchema,
});

export const csvCommitRowSchema = z.object({
  date: dateStringSchema,
  merchant: z.string().trim().max(120),
  note: z.string().trim().max(500).default(''),
  type: z.enum(['income', 'expense']),
  is_refund: z.boolean().default(false),
  amount_minor: positiveMinorSchema,
  category_id: z.string().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).optional().default([]),
});

export const parseStatementFileSchema = z.object({
  filename: z.string().trim().min(1, 'Filename is required').max(240),
  data_base64: z
    .string()
    .min(4, 'File content is required')
    .max(14_500_000, 'Statement file exceeds the 10 MB size limit'),
  sheet_name: z.string().trim().max(120).optional(),
});

export const csvCommitRequestSchema = z.object({
  account_id: z.string().min(1, 'Target account is required'),
  filename: z.string().trim().min(1).max(200).default('import.csv'),
  rows: z.array(csvCommitRowSchema).max(5000, 'Maximum 5,000 rows per import batch'),
  skipped_count: z.number().int().min(0).default(0),
  error_count: z.number().int().min(0).default(0),
});
