import type { ReportsResponse, TransactionDetail } from '@shared/types';
import { minorToInputString } from '@shared/money';
import { formatBsDate } from '@shared/bsCalendar';

const UTF8_BOM = '\uFEFF';

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  // Neutralize spreadsheet formula triggers on exported text cells
  const safe = /^[=+\-@\t\r]/.test(raw) && !/^-\d+(\.\d+)?$/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function downloadBlob(content: string, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

export function exportTransactionsCsv(items: TransactionDetail[], filename = 'transactions.csv') {
  const headers = [
    'Date (AD)',
    'Date (BS)',
    'Merchant',
    'Type',
    'Direction',
    'Refund',
    'Account',
    'Counterpart Account',
    'Category',
    'Splits',
    'Amount',
    'Amount Minor',
    'Currency',
    'Status',
    'Tags',
    'Reimbursement',
    'Counterparty',
    'Reimbursable Amount',
    'Note',
    'Transfer Group ID',
    'Import Batch ID',
  ];

  const rows = items.map((t) => [
    t.date,
    formatBsDate(t.date, true),
    t.merchant,
    t.type,
    t.transfer_direction ?? '',
    t.is_refund ? 'true' : 'false',
    t.account_name,
    t.counterpart_account_name ?? '',
    t.splits.length > 0 ? 'Split' : t.category_name ?? '',
    t.splits.length > 0
      ? t.splits
          .map((s) => `${s.category_name ?? 'Uncategorized'}: ${minorToInputString(s.amount_minor)}`)
          .join(' | ')
      : '',
    minorToInputString(t.amount_minor),
    t.amount_minor,
    t.account_currency,
    t.reconciliation_status,
    t.tags.join('; '),
    t.reimbursement_status,
    t.reimbursement_counterparty,
    t.reimbursable_minor > 0 ? minorToInputString(t.reimbursable_minor) : '',
    t.note,
    t.transfer_group_id ?? '',
    t.import_batch_id ?? '',
  ]);

  const csv = [headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
  // Prepend UTF-8 BOM so currency glyphs like रू open cleanly in Excel
  downloadBlob(`${UTF8_BOM}${csv}`, filename, 'text/csv;charset=utf-8');
}

export function exportTransactionsJson(items: TransactionDetail[], filename = 'transactions.json') {
  const payload = {
    exported_at: new Date().toISOString(),
    count: items.length,
    transactions: items,
  };
  downloadBlob(JSON.stringify(payload, null, 2), filename, 'application/json;charset=utf-8');
}

export function exportReportCsv(report: ReportsResponse, filename?: string) {
  const lines: string[] = [];

  lines.push(['Section', 'Label', 'Metric 1', 'Metric 2', 'Metric 3', 'Metric 4'].join(','));

  for (const s of report.six_month_series) {
    lines.push(
      [
        'Six Month Summary',
        s.month,
        `Income: ${minorToInputString(s.income_minor)}`,
        `Expense: ${minorToInputString(s.expense_minor)}`,
        `Net Cash Flow: ${minorToInputString(s.net_cash_flow_minor)}`,
        report.currency,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  for (const nw of report.net_worth_series) {
    lines.push(
      [
        'Net Worth History',
        nw.month,
        `Assets: ${minorToInputString(nw.assets_minor)}`,
        `Liabilities: ${minorToInputString(nw.liabilities_minor)}`,
        `Net Worth: ${minorToInputString(nw.net_worth_minor)}`,
        report.currency,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  for (const c of report.category_comparison) {
    lines.push(
      [
        'Category Comparison',
        c.category_name,
        `This Month (${report.month}): ${minorToInputString(c.this_month_minor)}`,
        `Last Month (${report.previous_month}): ${minorToInputString(c.last_month_minor)}`,
        `Delta: ${minorToInputString(c.delta_minor)}`,
        c.delta_pct === null ? 'Delta %: N/A' : `Delta %: ${c.delta_pct}%`,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  for (const m of report.top_merchants) {
    lines.push(
      [
        'Top Merchants',
        m.merchant,
        `Spent: ${minorToInputString(m.amount_minor)}`,
        `Transactions: ${m.transaction_count}`,
        `Share %: ${m.share_pct}%`,
        report.currency,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  downloadBlob(
    `${UTF8_BOM}${lines.join('\r\n')}`,
    filename ?? `ledger-report-${report.month}.csv`,
    'text/csv;charset=utf-8'
  );
}

export function exportReportJson(report: ReportsResponse, filename?: string) {
  const payload = {
    exported_at: new Date().toISOString(),
    ...report,
  };
  downloadBlob(
    JSON.stringify(payload, null, 2),
    filename ?? `ledger-report-${report.month}.json`,
    'application/json;charset=utf-8'
  );
}
