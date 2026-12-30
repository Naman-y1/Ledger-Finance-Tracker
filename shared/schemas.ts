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

export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters');

export const signupSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  currency: z
    .enum(['NPR', 'USD', 'INR', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY'])
    .optional()
    .default('NPR'),
});

export const loginSchema = z.object({
  username: z.string().trim().min(1, 'Username is required').max(64),
  password: z.string().min(1, 'Password is required').max(128),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required').max(128),
  newPassword: passwordSchema,
});

export const resetPasswordSchema = z.object({
  username: z.string().trim().min(1, 'Username is required').max(64),
  recoveryCode: z.string().trim().min(4, 'Recovery code is required').max(64),
  newPassword: passwordSchema,
});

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
  currency: supportedCurrencySchema,
  applyToAccounts: z.boolean().optional().default(true),
});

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
  })
  .superRefine((data, ctx) => {
    if (data.type === 'transfer') {
      if (!data.to_account_id) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['to_account_id'],
          message: 'Destination account is required for transfers',
        });
      } else if (data.to_account_id === data.account_id) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['to_account_id'],
          message: 'Source and destination accounts must be different',
        });
      }
    }
    if (data.is_refund && data.type !== 'expense') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['is_refund'],
        message: 'Only expense transactions can be marked as refunds',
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
  })
  .superRefine((data, ctx) => {
    if (data.type === 'transfer' && data.to_account_id && data.account_id) {
      if (data.to_account_id === data.account_id) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['to_account_id'],
          message: 'Source and destination accounts must be different',
        });
      }
    }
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
  headers: z.array(z.string()),
  rows: z.array(z.array(z.string())),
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
});

export const csvCommitRequestSchema = z.object({
  account_id: z.string().min(1, 'Target account is required'),
  filename: z.string().trim().min(1).max(200).default('import.csv'),
  rows: z.array(csvCommitRowSchema),
  skipped_count: z.number().int().min(0).default(0),
  error_count: z.number().int().min(0).default(0),
});
