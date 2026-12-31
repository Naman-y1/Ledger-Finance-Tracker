import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import type {
  AccountWithBalance,
  CalendarSystem,
  CategoryWithUsage,
  NumberFormatStyle,
  SupportedCurrency,
  TransactionDetail,
  TransactionType,
} from '@shared/types';
import {
  DEFAULT_CURRENCY,
  formatMinor,
  type FormatMoneyOptions,
} from '@shared/money';
import { formatDisplayDate, getCurrentMonth } from '@shared/dates';
import { formatBsDate, getCurrentBsMonth } from '@shared/bsCalendar';
import { api } from './api';
import { useAuth } from './authContext';
import { useToast } from './toast';

export interface TransactionModalInitial {
  type?: TransactionType;
  accountId?: string;
  categoryId?: string;
  editTransaction?: TransactionDetail;
}

interface LedgerContextValue {
  currency: SupportedCurrency;
  calendarSystem: CalendarSystem;
  numberFormat: NumberFormatStyle;
  updatingCurrency: boolean;
  setCurrency: (next: SupportedCurrency) => Promise<void>;
  setCalendarSystem: (next: CalendarSystem) => Promise<void>;
  setNumberFormat: (next: NumberFormatStyle) => Promise<void>;
  formatMoney: (minor: number, cur?: string, opts?: FormatMoneyOptions) => string;
  formatDate: (adDateStr: string) => string;
  currentPeriodMonth: string;
  accounts: AccountWithBalance[];
  activeAccounts: AccountWithBalance[];
  categories: CategoryWithUsage[];
  loadingMeta: boolean;
  revision: number;
  bumpRevision: () => void;
  refreshMeta: () => Promise<void>;
  txModalOpen: boolean;
  txModalInitial: TransactionModalInitial | null;
  openAddTransaction: (initial?: TransactionModalInitial) => void;
  closeTxModal: () => void;
}

const LedgerContext = createContext<LedgerContextValue | null>(null);

export function LedgerProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const toast = useToast();
  const [currency, setCurrencyState] = useState<SupportedCurrency>(DEFAULT_CURRENCY);
  const [calendarSystem, setCalendarSystemState] = useState<CalendarSystem>('ad');
  const [numberFormat, setNumberFormatState] = useState<NumberFormatStyle>('standard');
  const [updatingCurrency, setUpdatingCurrency] = useState(false);
  const [accounts, setAccounts] = useState<AccountWithBalance[]>([]);
  const [categories, setCategories] = useState<CategoryWithUsage[]>([]);
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [revision, setRevision] = useState(0);
  const [txModalOpen, setTxModalOpen] = useState(false);
  const [txModalInitial, setTxModalInitial] = useState<TransactionModalInitial | null>(null);

  const refreshMeta = useCallback(async () => {
    if (!user) {
      setAccounts([]);
      setCategories([]);
      setCurrencyState(DEFAULT_CURRENCY);
      setCalendarSystemState('ad');
      setNumberFormatState('standard');
      setTxModalOpen(false);
      setTxModalInitial(null);
      setLoadingMeta(false);
      return;
    }
    setLoadingMeta(true);
    try {
      const [settingsRes, accRes, catRes] = await Promise.all([
        api.getSettings(),
        api.getAccounts(true),
        api.getCategories(),
      ]);
      if (settingsRes?.currency) setCurrencyState(settingsRes.currency);
      if (settingsRes?.calendar_system) setCalendarSystemState(settingsRes.calendar_system);
      if (settingsRes?.number_format) setNumberFormatState(settingsRes.number_format);
      setAccounts(accRes.items);
      setCategories(catRes.items);
    } finally {
      setLoadingMeta(false);
    }
  }, [user]);

  useEffect(() => {
    void refreshMeta();
  }, [refreshMeta, revision]);

  const bumpRevision = useCallback(() => {
    setRevision((r) => r + 1);
  }, []);

  const setCurrency = useCallback(
    async (next: SupportedCurrency) => {
      setUpdatingCurrency(true);
      try {
        const res = await api.updateSettings({ currency: next, applyToAccounts: true });
        setCurrencyState(res.currency);
        bumpRevision();
        toast.success(`Currency updated to ${res.currency}`);
      } catch {
        toast.error('Could not update currency');
      } finally {
        setUpdatingCurrency(false);
      }
    },
    [bumpRevision, toast]
  );

  const setCalendarSystem = useCallback(
    async (next: CalendarSystem) => {
      if (next === calendarSystem) return;
      setUpdatingCurrency(true);
      try {
        const res = await api.updateSettings({ calendar_system: next });
        setCalendarSystemState(res.calendar_system);
        bumpRevision();
        toast.success(
          res.calendar_system === 'bs'
            ? 'Switched to Bikram Sambat (BS) calendar'
            : 'Switched to Gregorian (AD) calendar'
        );
      } catch {
        toast.error('Could not update calendar system');
      } finally {
        setUpdatingCurrency(false);
      }
    },
    [bumpRevision, calendarSystem, toast]
  );

  const setNumberFormat = useCallback(
    async (next: NumberFormatStyle) => {
      if (next === numberFormat) return;
      setUpdatingCurrency(true);
      try {
        const res = await api.updateSettings({ number_format: next });
        setNumberFormatState(res.number_format);
        toast.success(
          res.number_format === 'south_asian'
            ? 'Enabled Lakh / Crore number grouping'
            : 'Enabled standard international grouping'
        );
      } catch {
        toast.error('Could not update number formatting');
      } finally {
        setUpdatingCurrency(false);
      }
    },
    [numberFormat, toast]
  );

  const formatMoney = useCallback(
    (minor: number, cur?: string, opts?: FormatMoneyOptions) =>
      formatMinor(minor, cur ?? currency, { numberFormat, ...opts }),
    [currency, numberFormat]
  );

  const formatDate = useCallback(
    (adDateStr: string) =>
      calendarSystem === 'bs' ? formatBsDate(adDateStr, true) : formatDisplayDate(adDateStr),
    [calendarSystem]
  );

  const currentPeriodMonth =
    calendarSystem === 'bs' ? getCurrentBsMonth() : getCurrentMonth();

  const openAddTransaction = useCallback((initial?: TransactionModalInitial) => {
    setTxModalInitial(initial ?? null);
    setTxModalOpen(true);
  }, []);

  const closeTxModal = useCallback(() => {
    setTxModalOpen(false);
    setTxModalInitial(null);
  }, []);

  // Global keyboard shortcut: Cmd/Ctrl + K or N (when authenticated and not editing a field)
  useEffect(() => {
    if (!user) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const isCmdK = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k';
      if (isCmdK) {
        e.preventDefault();
        openAddTransaction();
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (!isEditable && e.key.toLowerCase() === 'n' && !txModalOpen) {
        e.preventDefault();
        openAddTransaction();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openAddTransaction, txModalOpen, user]);

  const activeAccounts = accounts.filter((a) => !a.is_archived);

  return (
    <LedgerContext.Provider
      value={{
        currency,
        calendarSystem,
        numberFormat,
        updatingCurrency,
        setCurrency,
        setCalendarSystem,
        setNumberFormat,
        formatMoney,
        formatDate,
        currentPeriodMonth,
        accounts,
        activeAccounts,
        categories,
        loadingMeta,
        revision,
        bumpRevision,
        refreshMeta,
        txModalOpen,
        txModalInitial,
        openAddTransaction,
        closeTxModal,
      }}
    >
      {children}
    </LedgerContext.Provider>
  );
}

export function useLedger(): LedgerContextValue {
  const ctx = useContext(LedgerContext);
  if (!ctx) throw new Error('useLedger must be used inside LedgerProvider');
  return ctx;
}
