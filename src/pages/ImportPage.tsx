import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  FileSpreadsheet,
  RotateCcw,
  Sparkles,
  Upload,
} from 'lucide-react';
import type {
  AmountSignConvention,
  CsvColumnMapping,
  CsvCommitResponse,
  CsvPreviewRow,
  DateFormatOption,
  ImportBatch,
} from '@shared/types';
import { WALLET_CSV_PRESETS, type WalletCsvPreset } from '@shared/walletParser';
import { api, ApiError } from '../lib/api';
import {
  autoDetectMapping,
  buildSampleCsv,
  parseCsvText,
  type ParsedCsvFile,
} from '../lib/csvParser';
import { useLedger } from '../lib/ledgerContext';
import { useToast } from '../lib/toast';
import { EmptyState } from '../components/ui/EmptyState';

type Step = 1 | 2 | 3;

interface EditablePreviewRow extends CsvPreviewRow {
  selectedCategoryId: string;
}

const DATE_FORMAT_OPTIONS: Array<{ value: DateFormatOption; label: string }> = [
  { value: 'auto', label: 'Auto-detect' },
  { value: 'YYYY-MM-DD', label: 'YYYY-MM-DD (2026-12-27)' },
  { value: 'MM/DD/YYYY', label: 'MM/DD/YYYY (12/27/2026)' },
  { value: 'DD/MM/YYYY', label: 'DD/MM/YYYY (27/12/2026)' },
  { value: 'YYYY/MM/DD', label: 'YYYY/MM/DD (2026/12/27)' },
  { value: 'MMM DD, YYYY', label: 'MMM DD, YYYY (Dec 27, 2026)' },
];

export function ImportPage() {
  const {
    activeAccounts,
    categories,
    currency: workspaceCurrency,
    formatMoney,
    formatDate,
    bumpRevision,
    revision,
  } = useLedger();
  const toast = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [step, setStep] = useState<Step>(1);
  const [filename, setFilename] = useState('');
  const [fileType, setFileType] = useState<'csv' | 'xls' | 'xlsx' | 'pdf' | null>(null);
  const [parsingFile, setParsingFile] = useState(false);
  const [sheetNames, setSheetNames] = useState<string[]>([]);
  const [activeSheet, setActiveSheet] = useState('');
  const [pageCount, setPageCount] = useState<number | null>(null);
  const [parseWarnings, setParseWarnings] = useState<string[]>([]);
  const [rawPdfLines, setRawPdfLines] = useState<string[]>([]);
  const [showRawPdf, setShowRawPdf] = useState(false);
  const [rawUploadBase64, setRawUploadBase64] = useState<string | null>(null);
  const [parsed, setParsed] = useState<ParsedCsvFile | null>(null);
  const [accountId, setAccountId] = useState('');
  const [mapping, setMapping] = useState<CsvColumnMapping>({
    dateColumn: '',
    merchantColumn: '',
    amountMode: 'single',
    amountColumn: '',
    debitColumn: '',
    creditColumn: '',
    categoryColumn: '',
    noteColumn: '',
    dateFormat: 'auto',
    signConvention: 'negative_expense',
  });

  const [reviewRows, setReviewRows] = useState<EditablePreviewRow[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [commitResult, setCommitResult] = useState<CsvCommitResponse | null>(null);

  const [batches, setBatches] = useState<ImportBatch[]>([]);
  const [undoingBatchId, setUndoingBatchId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  // Default target account once loaded
  useEffect(() => {
    if (!accountId && activeAccounts.length > 0) {
      setAccountId(activeAccounts[0].id);
    }
  }, [activeAccounts, accountId]);

  useEffect(() => {
    api
      .getImportBatches()
      .then((res) => setBatches(res.items))
      .catch(() => setBatches([]));
  }, [revision]);

  const loadCsvContent = (name: string, text: string) => {
    const result = parseCsvText(text);
    if (result.headers.length === 0 || result.rows.length === 0) {
      toast.error('CSV file has no readable header or data rows');
      return;
    }
    setFilename(name);
    setFileType('csv');
    setSheetNames([]);
    setActiveSheet('');
    setPageCount(null);
    setParseWarnings([]);
    setRawPdfLines([]);
    setShowRawPdf(false);
    setRawUploadBase64(null);
    setParsed(result);
    setMapping(autoDetectMapping(result.headers));
    setCommitResult(null);
    setReviewRows([]);
    setStep(1);
    toast.success(`Loaded ${result.rows.length} rows from ${name}`);
  };

  const parseUploadedBinaryStatement = async (
    name: string,
    base64: string,
    requestedSheet?: string
  ) => {
    setParsingFile(true);
    try {
      const res = await api.parseStatementFile({
        filename: name,
        data_base64: base64,
        sheet_name: requestedSheet,
      });
      setFilename(name);
      setFileType(res.file_type);
      setSheetNames(res.sheet_names ?? []);
      setActiveSheet(res.active_sheet ?? '');
      setPageCount(res.page_count ?? null);
      setParseWarnings(res.warnings ?? []);
      setRawPdfLines(res.raw_sample_lines ?? []);
      setShowRawPdf(false);
      setRawUploadBase64(base64);
      setParsed({ headers: res.headers, rows: res.rows });
      setMapping(autoDetectMapping(res.headers));
      setCommitResult(null);
      setReviewRows([]);
      setStep(1);
      toast.success(
        `Extracted ${res.rows.length} rows from ${name} (${res.file_type.toUpperCase()})`
      );
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to parse statement file');
    } finally {
      setParsingFile(false);
    }
  };

  const handleFileSelected = (file: File | null | undefined) => {
    if (!file) return;
    const lower = file.name.toLowerCase();
    const isCsv = lower.endsWith('.csv') || file.type === 'text/csv';
    const isExcel =
      lower.endsWith('.xls') ||
      lower.endsWith('.xlsx') ||
      file.type === 'application/vnd.ms-excel' ||
      file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const isPdf = lower.endsWith('.pdf') || file.type === 'application/pdf';

    if (!isCsv && !isExcel && !isPdf) {
      toast.error('Please select a .csv, .xls, .xlsx, or .pdf statement file');
      return;
    }

    if (file.size > 10 * 1024 * 1024) {
      toast.error('Statement file must be 10 MB or smaller');
      return;
    }

    if (isCsv) {
      const reader = new FileReader();
      reader.onload = () => {
        loadCsvContent(file.name, String(reader.result ?? ''));
      };
      reader.onerror = () => toast.error('Failed to read CSV file');
      reader.readAsText(file);
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const resultStr = String(reader.result ?? '');
      const commaIdx = resultStr.indexOf(',');
      const base64 = commaIdx >= 0 ? resultStr.slice(commaIdx + 1) : resultStr;
      void parseUploadedBinaryStatement(file.name, base64);
    };
    reader.onerror = () => toast.error('Failed to read statement file');
    reader.readAsDataURL(file);
  };

  const handleSheetChange = (nextSheet: string) => {
    if (!rawUploadBase64 || !filename || nextSheet === activeSheet) return;
    void parseUploadedBinaryStatement(filename, rawUploadBase64, nextSheet);
  };

  const handleLoadSample = () => {
    const sample = buildSampleCsv();
    // Pick the card account if available so duplicate matching fires against seeded Trader Joe's entry
    const cardAcc = activeAccounts.find((a) => a.type === 'card');
    if (cardAcc) setAccountId(cardAcc.id);
    loadCsvContent('sample-bank-statement.csv', sample);
  };

  const handleRunPreview = async () => {
    if (!parsed || !accountId) {
      toast.error('Select a CSV file and target account first');
      return;
    }
    if (!mapping.dateColumn || !mapping.merchantColumn) {
      toast.error('Map both Date and Description/Merchant columns');
      return;
    }
    if (mapping.amountMode === 'single' && !mapping.amountColumn) {
      toast.error('Select an Amount column');
      return;
    }
    if (mapping.amountMode === 'split' && !mapping.debitColumn && !mapping.creditColumn) {
      toast.error('Select at least a Debit or Credit column');
      return;
    }

    setPreviewLoading(true);
    try {
      const res = await api.previewCsvImport({
        account_id: accountId,
        headers: parsed.headers,
        rows: parsed.rows,
        mapping,
      });
      setReviewRows(
        res.rows.map((r) => ({
          ...r,
          selectedCategoryId: r.suggested_category_id ?? '',
        }))
      );
      setStep(3);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Preview failed');
    } finally {
      setPreviewLoading(false);
    }
  };

  const toggleRow = (rowIndex: number) => {
    setReviewRows((prev) =>
      prev.map((r) =>
        r.rowIndex === rowIndex && !r.error ? { ...r, selected: !r.selected } : r
      )
    );
  };

  const updateRowCategory = (rowIndex: number, catId: string) => {
    setReviewRows((prev) =>
      prev.map((r) =>
        r.rowIndex === rowIndex ? { ...r, selectedCategoryId: catId } : r
      )
    );
  };

  const setSelectionPreset = (mode: 'non-duplicates' | 'all-valid' | 'none') => {
    setReviewRows((prev) =>
      prev.map((r) => {
        if (r.error) return { ...r, selected: false };
        if (mode === 'none') return { ...r, selected: false };
        if (mode === 'all-valid') return { ...r, selected: true };
        return { ...r, selected: !r.is_duplicate };
      })
    );
  };

  const selectedRows = reviewRows.filter(
    (r) => r.selected && !r.error && r.date && r.amount_minor
  );
  const errorRowsCount = reviewRows.filter((r) => Boolean(r.error)).length;
  const duplicateRowsCount = reviewRows.filter((r) => r.is_duplicate && !r.error).length;
  const skippedRowsCount = reviewRows.filter((r) => !r.error && !r.selected).length;

  const applyWalletPreset = (preset: WalletCsvPreset) => {
    if (!parsed) return;
    const findHeader = (target?: string) => {
      if (!target) return '';
      const exact = parsed.headers.find((h) => h.toLowerCase() === target.toLowerCase());
      if (exact) return exact;
      const partial = parsed.headers.find((h) =>
        h.toLowerCase().includes(target.replace('.', '').toLowerCase())
      );
      return partial ?? '';
    };
    setMapping((prev) => ({
      ...prev,
      dateColumn: findHeader(preset.mapping.dateColumn) || prev.dateColumn,
      merchantColumn: findHeader(preset.mapping.merchantColumn) || prev.merchantColumn,
      amountMode: preset.mapping.amountMode ?? prev.amountMode,
      debitColumn: findHeader(preset.mapping.debitColumn) || prev.debitColumn,
      creditColumn: findHeader(preset.mapping.creditColumn) || prev.creditColumn,
      dateFormat: preset.mapping.dateFormat ?? prev.dateFormat,
    }));
    toast.info(`Applied ${preset.label} preset`);
  };

  const handleCommitImport = async () => {
    if (!accountId || selectedRows.length === 0) {
      toast.error('Select at least one valid row to import');
      return;
    }

    setCommitting(true);
    try {
      const res = await api.commitCsvImport({
        account_id: accountId,
        filename: filename || 'import.csv',
        rows: selectedRows.map((r) => ({
          date: r.date!,
          merchant: r.merchant,
          note: r.note,
          type: r.type,
          is_refund: r.is_refund,
          amount_minor: r.amount_minor!,
          category_id: r.selectedCategoryId || null,
          tags: r.suggested_tags ?? [],
        })),
        skipped_count: skippedRowsCount,
        error_count: errorRowsCount,
      });
      setCommitResult(res);
      bumpRevision();
      toast.success(`Imported ${res.imported} transactions`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Import failed');
    } finally {
      setCommitting(false);
    }
  };

  const handleUndoBatch = async (batchId: string) => {
    setUndoingBatchId(batchId);
    try {
      const res = await api.undoImportBatch(batchId);
      if (commitResult?.batch.id === batchId) {
        setCommitResult(null);
      }
      bumpRevision();
      toast.success(
        `Import undone — removed ${res.deleted_transactions} ${
          res.deleted_transactions === 1 ? 'transaction' : 'transactions'
        }`
      );
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not undo import batch');
    } finally {
      setUndoingBatchId(null);
    }
  };

  const resetWizard = () => {
    setParsed(null);
    setFilename('');
    setFileType(null);
    setSheetNames([]);
    setActiveSheet('');
    setPageCount(null);
    setParseWarnings([]);
    setRawPdfLines([]);
    setShowRawPdf(false);
    setRawUploadBase64(null);
    setReviewRows([]);
    setCommitResult(null);
    setStep(1);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const targetAccount = activeAccounts.find((a) => a.id === accountId);
  const currency = targetAccount?.currency ?? workspaceCurrency;

  return (
    <div className="space-y-6 animate-fade-rise">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            Import statements
          </h1>
          <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
            Upload CSV, Excel (.xls, .xlsx), or PDF statements, map columns, catch duplicates, and undo batches safely
          </p>
        </div>

        <button
          type="button"
          onClick={handleLoadSample}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] self-start"
        >
          <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />
          <span>Load sample CSV</span>
        </button>
      </div>

      {/* Stepper */}
      <ol className="grid grid-cols-3 gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2 shadow-[var(--shadow-sm)]">
        {[
          { num: 1 as Step, label: 'Upload & account' },
          { num: 2 as Step, label: 'Map columns' },
          { num: 3 as Step, label: 'Review & import' },
        ].map((s) => {
          const isActive = step === s.num;
          const isComplete = step > s.num || Boolean(commitResult);
          return (
            <li
              key={s.num}
              className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs sm:text-sm ${
                isActive
                  ? 'bg-[var(--surface-subtle)] font-medium text-[var(--text-primary)] border border-[var(--border)]'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              <span
                className={`font-mono-num flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-medium ${
                  isComplete
                    ? 'bg-[var(--positive-bg)] text-[var(--positive)]'
                    : isActive
                      ? 'bg-[var(--btn-primary-bg)] text-[var(--btn-primary-text)]'
                      : 'border border-[var(--border-strong)] text-[var(--text-muted)]'
                }`}
              >
                {isComplete ? <Check className="h-3 w-3" strokeWidth={2} /> : s.num}
              </span>
              <span className="truncate">{s.label}</span>
            </li>
          );
        })}
      </ol>

      {/* Post-import summary card */}
      {commitResult && (
        <section className="rounded-xl border border-[var(--positive)]/35 bg-[var(--surface)] p-6 shadow-[var(--shadow-sm)] space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--positive-bg)] text-[var(--positive)]">
                <CheckCircle2 className="h-5 w-5" strokeWidth={1.75} />
              </div>
              <div>
                <h2 className="text-base font-semibold text-[var(--text-primary)]">
                  Import complete
                </h2>
                <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
                  {commitResult.batch.filename} imported into{' '}
                  {commitResult.batch.account_name ?? 'selected account'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={undoingBatchId === commitResult.batch.id}
                onClick={() => handleUndoBatch(commitResult.batch.id)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--danger)]/40 bg-[var(--danger-bg)] px-3.5 text-xs font-medium text-[var(--danger)] hover:opacity-90 disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Undo this import</span>
              </button>
              <button
                type="button"
                onClick={resetWizard}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-3.5 text-xs font-medium text-[var(--btn-primary-text)]"
              >
                <span>Import another file</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-4">
              <p className="text-xs text-[var(--text-secondary)]">Imported</p>
              <p className="font-mono-num mt-1 text-2xl font-semibold text-[var(--positive)]">
                {commitResult.imported}
              </p>
            </div>
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-4">
              <p className="text-xs text-[var(--text-secondary)]">Skipped / Duplicates</p>
              <p className="font-mono-num mt-1 text-2xl font-semibold text-[var(--warning)]">
                {commitResult.skipped}
              </p>
            </div>
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-4">
              <p className="text-xs text-[var(--text-secondary)]">Errors</p>
              <p className="font-mono-num mt-1 text-2xl font-semibold text-[var(--danger)]">
                {commitResult.errors}
              </p>
            </div>
          </div>
        </section>
      )}

      {/* STEP 1: Upload & Raw Preview */}
      {!commitResult && step === 1 && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-[var(--shadow-sm)] space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-2">
                Statement file (.csv, .xls, .xlsx, .pdf)
              </label>
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  handleFileSelected(e.dataTransfer.files?.[0]);
                }}
                className={`flex flex-col items-center justify-center rounded-xl border border-dashed px-6 py-8 text-center transition-colors ${
                  dragOver
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'border-[var(--border-strong)] bg-[var(--surface-subtle)]'
                }`}
              >
                <Upload className="h-6 w-6 text-[var(--text-muted)]" strokeWidth={1.5} />
                <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2">
                  <p className="text-sm font-medium text-[var(--text-primary)]">
                    {parsingFile
                      ? 'Extracting statement rows...'
                      : filename
                        ? filename
                        : 'Drop a .csv, .xls, .xlsx, or .pdf statement here'}
                  </p>
                  {fileType && !parsingFile && (
                    <span className="font-mono-num rounded bg-[var(--surface)] border border-[var(--border-strong)] px-1.5 py-0.5 text-[10px] font-medium uppercase text-[var(--text-secondary)]">
                      {fileType}
                      {fileType === 'pdf' && pageCount ? ` · ${pageCount}p` : ''}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  {parsed
                    ? `${parsed.rows.length} rows and ${parsed.headers.length} columns detected`
                    : 'Supports CSV, Excel (.xls / .xlsx), and text-based PDF bank statements (max 10 MB)'}
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,.xls,.xlsx,.pdf,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/pdf"
                  onChange={(e) => handleFileSelected(e.target.files?.[0])}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={parsingFile}
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-4 inline-flex h-8 items-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
                >
                  {parsingFile
                    ? 'Parsing file...'
                    : parsed
                      ? 'Choose different file'
                      : 'Browse statement file'}
                </button>
              </div>

              {sheetNames.length > 1 && (
                <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3.5 py-2 text-xs">
                  <span className="font-medium text-[var(--text-secondary)]">
                    Excel worksheet
                  </span>
                  <select
                    value={activeSheet}
                    disabled={parsingFile}
                    onChange={(e) => handleSheetChange(e.target.value)}
                    className="h-7 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs text-[var(--text-primary)]"
                  >
                    {sheetNames.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {parseWarnings.length > 0 && (
                <div className="mt-3 rounded-lg border border-[var(--warning)]/35 bg-[var(--warning-bg)] px-3.5 py-2.5 text-xs text-[var(--warning)] space-y-1">
                  {parseWarnings.map((w, i) => (
                    <p key={i}>{w}</p>
                  ))}
                </div>
              )}

              {fileType === 'pdf' && rawPdfLines.length > 0 && (
                <div className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3.5 py-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setShowRawPdf((v) => !v)}
                    className="font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    {showRawPdf ? 'Hide raw PDF text (Page 1)' : 'Inspect raw PDF text (Page 1)'}
                  </button>
                  {showRawPdf && (
                    <pre className="font-mono-num mt-2 max-h-40 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed text-[var(--text-muted)]">
                      {rawPdfLines.join('\n')}
                    </pre>
                  )}
                </div>
              )}
            </div>

            <div className="lg:col-span-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-2">
                  Target account
                </label>
                <select
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                  className="h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm text-[var(--text-primary)]"
                >
                  <option value="">Select target account</option>
                  {activeAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({acc.currency})
                    </option>
                  ))}
                </select>
                <p className="mt-2 text-xs text-[var(--text-muted)] leading-relaxed">
                  Duplicate detection matches existing entries in this account by date,
                  exact minor-unit amount, and normalized merchant name.
                </p>
              </div>
            </div>
          </div>

          {/* Preview first 20 raw rows */}
          {parsed && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                <span className="font-medium text-[var(--text-primary)]">
                  File preview (first {Math.min(20, parsed.rows.length)} of {parsed.rows.length}{' '}
                  rows)
                </span>
              </div>
              <div className="overflow-x-auto rounded-lg border border-[var(--border)] max-h-[300px]">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="sticky top-0 bg-[var(--surface-subtle)] border-b border-[var(--border)] text-[var(--text-secondary)]">
                    <tr>
                      <th className="px-3 py-2 font-mono-num w-10">#</th>
                      {parsed.headers.map((h) => (
                        <th key={h} className="px-3 py-2 font-medium whitespace-nowrap">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {parsed.rows.slice(0, 20).map((row, rIdx) => (
                      <tr key={rIdx}>
                        <td className="px-3 py-2 font-mono-num text-[var(--text-muted)]">
                          {rIdx + 1}
                        </td>
                        {row.map((cell, cIdx) => (
                          <td
                            key={cIdx}
                            className="px-3 py-2 text-[var(--text-primary)] whitespace-nowrap max-w-[220px] truncate"
                          >
                            {cell || <span className="text-[var(--text-muted)]">—</span>}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="flex justify-end pt-2 border-t border-[var(--border)]">
            <button
              type="button"
              disabled={!parsed || !accountId}
              onClick={() => setStep(2)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-4 text-sm font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45"
            >
              <span>Continue to column mapping</span>
              <ArrowRight className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>
        </section>
      )}

      {/* STEP 2: Map Columns */}
      {!commitResult && step === 2 && parsed && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-[var(--shadow-sm)] space-y-6">
          {/* Nepal Wallet / Local Bank CSV Presets */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs">
            <span className="font-medium text-[var(--text-secondary)]">
              Quick wallet presets:
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {WALLET_CSV_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  title={preset.description}
                  onClick={() => applyWalletPreset(preset)}
                  className="rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1 font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                Date column *
              </label>
              <select
                value={mapping.dateColumn}
                onChange={(e) => setMapping({ ...mapping, dateColumn: e.target.value })}
                className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm"
              >
                <option value="">Select column</option>
                {parsed.headers.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                Date format
              </label>
              <select
                value={mapping.dateFormat}
                onChange={(e) =>
                  setMapping({ ...mapping, dateFormat: e.target.value as DateFormatOption })
                }
                className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm"
              >
                {DATE_FORMAT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                Description / Merchant column *
              </label>
              <select
                value={mapping.merchantColumn}
                onChange={(e) => setMapping({ ...mapping, merchantColumn: e.target.value })}
                className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm"
              >
                <option value="">Select column</option>
                {parsed.headers.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                Category column (optional)
              </label>
              <select
                value={mapping.categoryColumn ?? ''}
                onChange={(e) => setMapping({ ...mapping, categoryColumn: e.target.value })}
                className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm"
              >
                <option value="">None (auto-suggest from history)</option>
                {parsed.headers.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Amount mapping mode */}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs font-medium text-[var(--text-primary)]">
                Amount columns
              </span>
              <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setMapping({ ...mapping, amountMode: 'single' })}
                  className={`rounded-md px-3 py-1 font-medium transition-colors ${
                    mapping.amountMode === 'single'
                      ? 'bg-[var(--surface-subtle)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  Single Amount column
                </button>
                <button
                  type="button"
                  onClick={() => setMapping({ ...mapping, amountMode: 'split' })}
                  className={`rounded-md px-3 py-1 font-medium transition-colors ${
                    mapping.amountMode === 'split'
                      ? 'bg-[var(--surface-subtle)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  Separate Debit / Credit
                </button>
              </div>
            </div>

            {mapping.amountMode === 'single' ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                    Amount column *
                  </label>
                  <select
                    value={mapping.amountColumn ?? ''}
                    onChange={(e) => setMapping({ ...mapping, amountColumn: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm"
                  >
                    <option value="">Select column</option>
                    {parsed.headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                    Sign convention
                  </label>
                  <select
                    value={mapping.signConvention}
                    onChange={(e) =>
                      setMapping({
                        ...mapping,
                        signConvention: e.target.value as AmountSignConvention,
                      })
                    }
                    className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm"
                  >
                    <option value="negative_expense">
                      Negative = Expense, Positive = Income (bank standard)
                    </option>
                    <option value="positive_expense">
                      Positive = Expense, Negative = Refund (card statement)
                    </option>
                  </select>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                    Debit / Outflow column
                  </label>
                  <select
                    value={mapping.debitColumn ?? ''}
                    onChange={(e) => setMapping({ ...mapping, debitColumn: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm"
                  >
                    <option value="">None</option>
                    {parsed.headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                    Credit / Inflow column
                  </label>
                  <select
                    value={mapping.creditColumn ?? ''}
                    onChange={(e) => setMapping({ ...mapping, creditColumn: e.target.value })}
                    className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm"
                  >
                    <option value="">None</option>
                    {parsed.headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                Note / Memo column (optional)
              </label>
              <select
                value={mapping.noteColumn ?? ''}
                onChange={(e) => setMapping({ ...mapping, noteColumn: e.target.value })}
                className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm"
              >
                <option value="">None</option>
                {parsed.headers.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-[var(--border)]">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] px-3.5 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
            >
              <ArrowLeft className="h-4 w-4" strokeWidth={1.6} />
              <span>Back</span>
            </button>

            <button
              type="button"
              disabled={previewLoading}
              onClick={handleRunPreview}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-4 text-sm font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-50"
            >
              <span>{previewLoading ? 'Checking duplicates...' : 'Review & detect duplicates'}</span>
              <ArrowRight className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>
        </section>
      )}

      {/* STEP 3: Review & Import */}
      {!commitResult && step === 3 && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-sm)] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-4">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="font-medium text-[var(--text-primary)]">
                Ready to import:{' '}
                <strong className="font-mono-num text-[var(--positive)]">
                  {selectedRows.length}
                </strong>
              </span>
              <span className="text-[var(--text-muted)]">·</span>
              <span className="text-[var(--text-secondary)]">
                Possible duplicates:{' '}
                <strong className="font-mono-num text-[var(--warning)]">
                  {duplicateRowsCount}
                </strong>
              </span>
              <span className="text-[var(--text-muted)]">·</span>
              <span className="text-[var(--text-secondary)]">
                Errors:{' '}
                <strong className="font-mono-num text-[var(--danger)]">
                  {errorRowsCount}
                </strong>
              </span>
            </div>

            <div className="flex items-center gap-2 text-xs">
              <button
                type="button"
                onClick={() => setSelectionPreset('non-duplicates')}
                className="rounded-md border border-[var(--border-strong)] px-2.5 py-1 font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
              >
                Skip duplicates
              </button>
              <button
                type="button"
                onClick={() => setSelectionPreset('all-valid')}
                className="rounded-md border border-[var(--border-strong)] px-2.5 py-1 font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
              >
                Select all valid
              </button>
              <button
                type="button"
                onClick={() => setSelectionPreset('none')}
                className="rounded-md border border-[var(--border-strong)] px-2.5 py-1 font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
              >
                Clear all
              </button>
            </div>
          </div>

          <div className="overflow-x-auto max-h-[460px]">
            <table className="w-full min-w-[780px] text-left text-xs border-collapse">
              <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-2.5 w-10">Use</th>
                  <th className="px-4 py-2.5 w-28">Date</th>
                  <th className="px-4 py-2.5">Merchant & status</th>
                  <th className="px-4 py-2.5 w-48">Category</th>
                  <th className="px-4 py-2.5 w-28 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {reviewRows.map((row) => {
                  const rowCats = categories.filter((c) => c.type === row.type);
                  const isCredit = row.type === 'income' || row.is_refund;
                  const signed =
                    row.amount_minor !== null
                      ? isCredit
                        ? row.amount_minor
                        : -row.amount_minor
                      : 0;

                  return (
                    <tr
                      key={row.rowIndex}
                      className={
                        row.error
                          ? 'bg-[var(--danger-bg)]/45 opacity-80'
                          : !row.selected
                            ? 'opacity-60'
                            : ''
                      }
                    >
                      <td className="px-4 py-3">
                        <input
                          type="checkbox"
                          checked={row.selected}
                          disabled={Boolean(row.error)}
                          onChange={() => toggleRow(row.rowIndex)}
                          className="h-4 w-4 rounded accent-[var(--accent)]"
                          aria-label={`Include row ${row.rowIndex}`}
                        />
                      </td>
                      <td className="px-4 py-3 font-mono-num text-[var(--text-secondary)] whitespace-nowrap">
                        {row.date ? formatDate(row.date) : row.rawDate}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-[var(--text-primary)]">
                            {row.merchant}
                          </span>
                          {row.is_refund && (
                            <span className="rounded bg-[var(--positive-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--positive)]">
                              Refund
                            </span>
                          )}
                          {row.is_duplicate && !row.error && (
                            <span
                              title={row.duplicate_reason ?? undefined}
                              className="inline-flex items-center gap-1 rounded bg-[var(--warning-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--warning)]"
                            >
                              <AlertTriangle className="h-3 w-3" strokeWidth={1.75} />
                              <span>Possible duplicate</span>
                            </span>
                          )}
                          {row.error && (
                            <span className="inline-flex items-center gap-1 rounded bg-[var(--danger-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--danger)]">
                              <AlertCircle className="h-3 w-3" strokeWidth={1.75} />
                              <span>{row.error}</span>
                            </span>
                          )}
                        </div>
                        {(row.note || (row.suggested_tags && row.suggested_tags.length > 0)) && (
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                            {row.suggested_tags?.map((tg) => (
                              <span
                                key={tg}
                                className="rounded bg-[var(--surface-subtle)] border border-[var(--border)] px-1.5 py-0.25 text-[10px] text-[var(--text-secondary)]"
                              >
                                #{tg}
                              </span>
                            ))}
                            {row.note && (
                              <span className="text-[11px] text-[var(--text-muted)]">
                                {row.note}
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {row.error ? (
                          <span className="text-[var(--text-muted)]">—</span>
                        ) : (
                          <div className="space-y-1">
                            <select
                              value={row.selectedCategoryId}
                              onChange={(e) =>
                                updateRowCategory(row.rowIndex, e.target.value)
                              }
                              className="h-7 w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs text-[var(--text-primary)]"
                            >
                              <option value="">Uncategorized</option>
                              {rowCats.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </select>
                            {row.suggested_category_id &&
                              row.selectedCategoryId === row.suggested_category_id &&
                              row.suggestion_reason && (
                                <p className="inline-flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
                                  <Sparkles className="h-2.5 w-2.5" strokeWidth={1.6} />
                                  <span>{row.suggestion_reason}</span>
                                </p>
                              )}
                          </div>
                        )}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono-num font-medium whitespace-nowrap ${
                          row.error
                            ? 'text-[var(--danger)]'
                            : isCredit
                              ? 'text-[var(--positive)]'
                              : 'text-[var(--text-primary)]'
                        }`}
                      >
                        {row.amount_minor !== null
                          ? formatMoney(signed, currency, { showPlus: true })
                          : row.rawAmount || '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] px-5 py-4">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] px-3.5 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
            >
              <ArrowLeft className="h-4 w-4" strokeWidth={1.6} />
              <span>Adjust mapping</span>
            </button>

            <button
              type="button"
              disabled={committing || selectedRows.length === 0}
              onClick={handleCommitImport}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-4 text-sm font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45"
            >
              <span>
                {committing
                  ? 'Importing...'
                  : `Import ${selectedRows.length} ${
                      selectedRows.length === 1 ? 'transaction' : 'transactions'
                    }`}
              </span>
            </button>
          </div>
        </section>
      )}

      {/* Recent Import Batches with Undo */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-sm)] overflow-hidden">
        <div className="border-b border-[var(--border)] px-5 py-4">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Import history
          </h2>
          <p className="text-xs text-[var(--text-muted)]">
            Undo any previous CSV batch to remove all transactions imported in that run
          </p>
        </div>

        {batches.length > 0 ? (
          <div className="divide-y divide-[var(--border)]">
            {batches.map((batch) => (
              <div
                key={batch.id}
                className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 text-sm"
              >
                <div className="min-w-0">
                  <p className="font-medium text-[var(--text-primary)] truncate">
                    {batch.filename}
                  </p>
                  <p className="text-xs text-[var(--text-muted)]">
                    {batch.account_name ?? 'Account'} ·{' '}
                    <span className="font-mono-num">
                      {batch.imported_count} imported, {batch.skipped_count} skipped,{' '}
                      {batch.error_count} errors
                    </span>{' '}
                    · {new Date(batch.created_at).toLocaleString()}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={undoingBatchId === batch.id}
                  onClick={() => handleUndoBatch(batch.id)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] px-3 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--danger)]/40 hover:bg-[var(--danger-bg)] hover:text-[var(--danger)] disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.6} />
                  <span>{undoingBatchId === batch.id ? 'Undoing...' : 'Undo batch'}</span>
                </button>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState
            compact
            icon={FileSpreadsheet}
            title="No CSV batches imported yet"
            description="Completed CSV imports appear here with one-click batch rollback."
          />
        )}
      </section>
    </div>
  );
}
