import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { ParsedStatementResponse } from '../../shared/types.js';
import { parseFlexibleDate } from '../../shared/dates.js';
import { bsToAd } from '../../shared/bsCalendar.js';
import { parseMoneyToMinor } from '../../shared/money.js';
import {
  iterateTagElements,
  parseBiff8XlsBuffer,
  parseSpreadsheetMlXml,
  parseXlsxBuffer,
} from './excelParser.js';

export const MAX_STATEMENT_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_PARSED_ROWS = 5000;
const MAX_PDF_PAGES = 50;

const HEADER_KEYWORDS: RegExp[] = [
  /\bdate\b/i,
  /txn\s*date|trans(action)?\s*date|post(ed)?\s*date|value\s*date|tran\.?\s*date|entry\s*date/i,
  /description|particular|merchant|narration|remark|details|payee|memo|channel/i,
  /\bdebit\b|\bdr\.?\b|withdraw(al)?|outflow|paid\s*out/i,
  /\bcredit\b|\bcr\.?\b|deposit|inflow|paid\s*in/i,
  /\bamount\b|\btotal\b/i,
  /\bbalance\b|\bcategory\b|\bref(erence)?\b|\bchq\b|\bcheque\b|\bs\.?\s*n\.?\b/i,
];

function dedupeHeaders(rawHeaders: string[]): string[] {
  const seen = new Map<string, number>();
  return rawHeaders.map((raw, idx) => {
    const base = raw.replace(/\s+/g, ' ').trim() || `Column ${idx + 1}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base} (${count + 1})`;
  });
}

function normalizeGrid(rawGrid: string[][]): { headers: string[]; rows: string[][] } {
  const nonEmpty = rawGrid
    .map((r) => r.map((c) => String(c ?? '').replace(/\u00A0/g, ' ').trim()))
    .filter((r) => r.some((c) => c.length > 0));

  if (nonEmpty.length === 0) {
    return { headers: [], rows: [] };
  }

  // Scan top 30 non-empty rows to locate the true statement column header row
  // (skips bank letterhead / account number / statement date banner lines)
  const scanLimit = Math.min(30, nonEmpty.length);
  let headerIdx = 0;
  let bestScore = -1;

  for (let i = 0; i < scanLimit; i++) {
    const row = nonEmpty[i];
    const filled = row.filter((c) => c.length > 0);
    if (filled.length < 2) continue;

    let kwHits = 0;
    for (const cell of filled) {
      if (cell.length > 48) continue;
      if (HEADER_KEYWORDS.some((rx) => rx.test(cell))) {
        kwHits += 1;
      }
    }

    const score = kwHits * 100 + Math.min(filled.length, 10) * 2 - i * 0.2;
    if (kwHits >= 2 && score > bestScore) {
      bestScore = score;
      headerIdx = i;
    }
  }

  if (bestScore < 0) {
    const firstMulti = nonEmpty.findIndex((r) => r.filter((c) => c.length > 0).length >= 2);
    headerIdx = firstMulti >= 0 ? firstMulti : 0;
  }

  const headerRow = nonEmpty[headerIdx];
  let colCount = headerRow.length;
  for (let i = headerIdx + 1; i < Math.min(nonEmpty.length, headerIdx + 25); i++) {
    if (nonEmpty[i].length > colCount) colCount = nonEmpty[i].length;
  }

  while (
    colCount > 1 &&
    nonEmpty.slice(headerIdx, Math.min(nonEmpty.length, headerIdx + 50)).every((r) => !r[colCount - 1])
  ) {
    colCount -= 1;
  }

  const paddedHeader = headerRow.slice(0, colCount);
  while (paddedHeader.length < colCount) paddedHeader.push('');
  const headers = dedupeHeaders(paddedHeader);

  const rows: string[][] = [];
  for (let i = headerIdx + 1; i < nonEmpty.length && rows.length < MAX_PARSED_ROWS; i++) {
    const r = nonEmpty[i].slice(0, colCount);
    while (r.length < colCount) r.push('');
    if (r.every((cell, idx) => cell.toLowerCase() === (paddedHeader[idx] ?? '').toLowerCase())) {
      continue;
    }
    rows.push(r);
  }

  return { headers, rows };
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d{1,7});/g, (_m, code) => {
      const cp = Number(code);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function stripHtmlTagsLinear(html: string): string {
  let out = '';
  let inTag = false;
  for (let i = 0; i < html.length; i++) {
    const ch = html.charCodeAt(i);
    if (ch === 60) {
      inTag = true;
      out += ' ';
    } else if (ch === 62) {
      inTag = false;
    } else if (!inTag) {
      out += html[i];
    }
  }
  return out;
}

/**
 * Parses HTML-table disguised `.xls` files (widely exported by Nepali banks & wallets)
 * using a linear-time tag scanner immune to ReDoS on unclosed tags.
 */
function parseHtmlTableXls(html: string): { headers: string[]; rows: string[][] } {
  const grid: string[][] = [];

  iterateTagElements(html, ['tr'], false, (_trTag, _trAttrs, trBody) => {
    if (grid.length >= MAX_PARSED_ROWS + 35) return false;
    const cells: string[] = [];
    iterateTagElements(trBody, ['td', 'th'], false, (_cellTag, _cAttrs, cellBody) => {
      if (cells.length >= 128) return false;
      cells.push(decodeHtmlEntities(stripHtmlTagsLinear(cellBody)));
    });
    if (cells.some((c) => c.length > 0)) {
      grid.push(cells);
    }
  });

  return normalizeGrid(grid);
}

function parseExcelBuffer(
  buffer: Buffer,
  fileType: 'xls' | 'xlsx',
  requestedSheet?: string
): ParsedStatementResponse {
  const headText = buffer.subarray(0, 1024).toString('utf8').trimStart().toLowerCase();
  if (
    fileType === 'xls' &&
    (headText.startsWith('<html') ||
      headText.startsWith('<!doctype') ||
      headText.startsWith('<table') ||
      headText.includes('<table'))
  ) {
    const htmlParsed = parseHtmlTableXls(buffer.toString('utf8'));
    if (htmlParsed.headers.length === 0 || htmlParsed.rows.length === 0) {
      throw new Error('Could not find a readable transaction table inside this .xls file.');
    }
    return {
      file_type: 'xls',
      headers: htmlParsed.headers,
      rows: htmlParsed.rows,
      sheet_names: ['Statement'],
      active_sheet: 'Statement',
      warnings: [],
    };
  }

  let workbook: { sheetNames: string[]; activeSheet: string; grid: string[][] };
  try {
    if (fileType === 'xlsx') {
      workbook = parseXlsxBuffer(buffer, requestedSheet);
    } else if (headText.startsWith('<?xml') || headText.includes('<workbook')) {
      workbook = parseSpreadsheetMlXml(buffer.toString('utf8'), requestedSheet);
    } else {
      workbook = parseBiff8XlsBuffer(buffer, requestedSheet);
    }
  } catch (err) {
    throw new Error(
      err instanceof Error
        ? err.message
        : 'Could not read Excel workbook. Ensure the file is a valid .xls or .xlsx spreadsheet.'
    );
  }

  const { headers, rows } = normalizeGrid(workbook.grid);
  if (headers.length === 0 || rows.length === 0) {
    throw new Error(`Worksheet "${workbook.activeSheet}" has no readable transaction rows.`);
  }

  const warnings: string[] = [];
  if (workbook.grid.length > MAX_PARSED_ROWS + 1) {
    warnings.push(`Only the first ${MAX_PARSED_ROWS} rows were loaded from this worksheet.`);
  }

  return {
    file_type: fileType,
    headers,
    rows,
    sheet_names: workbook.sheetNames,
    active_sheet: workbook.activeSheet,
    warnings,
  };
}

// ============================================================================
// Multi-Page Bank PDF Table & Statement Extractor
// ============================================================================

interface PdfCellItem {
  str: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
}

interface PdfCell {
  text: string;
  x: number;
  xEnd: number;
}

interface PdfVisualLine {
  page: number;
  y: number;
  fontSize: number;
  cells: PdfCell[];
  fullText: string;
}

function buildVisualLines(page: number, items: PdfCellItem[]): PdfVisualLine[] {
  // Split single PDF spans containing 2+ consecutive spaces into separate positioned tokens
  const expanded: PdfCellItem[] = [];
  for (const it of items) {
    const normalized = it.str.replace(/\u00A0/g, ' ');
    if (!normalized.trim()) continue;
    if (/\s{2,}/.test(normalized)) {
      const totalLen = Math.max(1, normalized.length);
      const totalWidth =
        it.width > 0 ? it.width : totalLen * Math.max(2.8, it.fontSize * 0.46);
      const partRegex = /\S+(?: \S+)*/g;
      let pm: RegExpExecArray | null;
      while ((pm = partRegex.exec(normalized)) !== null) {
        const startRatio = pm.index / totalLen;
        const widthRatio = pm[0].length / totalLen;
        expanded.push({
          str: pm[0],
          x: it.x + startRatio * totalWidth,
          y: it.y,
          width: widthRatio * totalWidth,
          fontSize: it.fontSize,
        });
      }
    } else {
      expanded.push({ ...it, str: normalized });
    }
  }

  const clean = expanded.filter((it) => it.str.trim().length > 0);
  if (clean.length === 0) return [];

  // Visual viewport Y increases TOP-TO-BOTTOM (0 at top -> pageHeight at bottom), then left-to-right
  clean.sort((a, b) => a.y - b.y || a.x - b.x);

  const rowBuckets: Array<{ y: number; fontSize: number; items: PdfCellItem[] }> = [];
  for (const item of clean) {
    const last = rowBuckets[rowBuckets.length - 1];
    const tol = Math.max(2.2, Math.min(4.2, (last?.fontSize ?? item.fontSize) * 0.38));
    if (last && Math.abs(last.y - item.y) <= tol) {
      last.items.push(item);
    } else {
      rowBuckets.push({ y: item.y, fontSize: item.fontSize, items: [item] });
    }
  }

  return rowBuckets.map((bucket) => {
    bucket.items.sort((a, b) => a.x - b.x);

    // Proportional gap threshold prevents gluing adjacent table columns on compact 7-9pt bank PDFs
    const mergeGap = Math.max(2.5, Math.min(5.5, bucket.fontSize * 0.45));

    const cells: PdfCell[] = [];
    for (const it of bucket.items) {
      const piece = it.str.trim();
      if (!piece) continue;
      const estimatedWidth =
        it.width > 0 ? it.width : piece.length * Math.max(2.8, it.fontSize * 0.46);
      const itemEnd = it.x + estimatedWidth;
      const prev = cells[cells.length - 1];

      if (prev && it.x - prev.xEnd <= mergeGap) {
        const needsSpace = it.x - prev.xEnd > Math.max(0.8, it.fontSize * 0.12);
        prev.text = needsSpace
          ? `${prev.text} ${piece}`.replace(/\s+/g, ' ').trim()
          : `${prev.text}${piece}`;
        prev.xEnd = Math.max(prev.xEnd, itemEnd);
      } else {
        cells.push({ text: piece, x: it.x, xEnd: itemEnd });
      }
    }

    return {
      page,
      y: bucket.y,
      fontSize: bucket.fontSize,
      cells,
      fullText: cells.map((c) => c.text).join(' ').trim(),
    };
  });
}

// Supports ISO (YYYY-MM-DD, YYYY/MM/DD), DMY/MDY (DD/MM/YYYY, DD-MM-YY), named months (20-Dec-2026, Dec 20 2026, 20-Dec-26)
const DATE_TOKEN_REGEX =
  /(?:\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b|\b\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}\b|\b\d{1,2}[\s/-](?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?[\s/-]\d{2,4}\b|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},?\s+\d{2,4}\b)/i;

// Matches: 5000.00, 1,450.00, 1,25,000.00, 1,25,000, -450.50, (450.00), Rs. 500.00, 500.00 DR/CR, 0.00
const MONEY_TOKEN_REGEX =
  /(?:^|\s)(\(?[+-]?(?:NPR|NRs\.?|Rs\.?|USD|INR|EUR|GBP|\$|€|£|₹)?\s*(?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d{1,2})?\)?(?:\s*(?:DR\.?|CR\.?))?)(?=\s|$)/gi;

const STATEMENT_METADATA_LINE =
  /(?:statement\s+period|from\s*date|to\s*date|period\s*[:|-]|account\s*(?:no|number|name|holder|type)|a\/c\s*(?:no|number|name)|customer\s*id|interest\s*rate|printed\s*(?:on|date|by)|generated\s*(?:on|at|date)|statement\s+date|branch\s*[:|-]|opening\s+balance|closing\s+balance|available\s+balance|ledger\s+balance|balance\s*(?:b\/f|c\/f|brought\s+forward|carried\s+forward)|total\s+(?:debit|credit|dr|cr|withdrawal|deposit)|grand\s+total|^page\s+\d+\s*(?:of\s+\d+)?$|^\d+\s*\/\s*\d+$)/i;

interface ParsedDateHit {
  raw: string;
  normalized: string; // YYYY-MM-DD (Gregorian; BS dates converted automatically)
  wasBs: boolean;
  index: number;
}

/**
 * Recognizes both Gregorian dates and Bikram Sambat dates (years 2070..2090, including 31/32-day BS months).
 */
function parseStatementDateToken(raw: string): { normalized: string; wasBs: boolean } | null {
  const cleaned = raw.trim();
  // Check explicit YYYY-MM-DD or YYYY/MM/DD in Bikram Sambat range 2070..2090 first
  const bsYmd = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(cleaned);
  if (bsYmd) {
    const y = Number(bsYmd[1]);
    const m = Number(bsYmd[2]);
    const d = Number(bsYmd[3]);
    if (y >= 2070 && y <= 2090) {
      const ad = bsToAd(y, m, d);
      if (ad) return { normalized: ad, wasBs: true };
    }
  }
  // Check DD/MM/YYYY or DD-MM-YYYY in Bikram Sambat range 2070..2090
  const bsDmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(cleaned);
  if (bsDmy) {
    const y = Number(bsDmy[3]);
    if (y >= 2070 && y <= 2090) {
      const ad = bsToAd(y, Number(bsDmy[2]), Number(bsDmy[1]));
      if (ad) return { normalized: ad, wasBs: true };
    }
  }

  const adDate = parseFlexibleDate(cleaned, 'auto');
  if (adDate) return { normalized: adDate, wasBs: false };
  return null;
}

function extractDateFromText(text: string): ParsedDateHit | null {
  const m = DATE_TOKEN_REGEX.exec(text);
  if (!m) return null;
  const parsed = parseStatementDateToken(m[0]);
  if (!parsed) return null;
  return {
    raw: m[0],
    normalized: parsed.normalized,
    wasBs: parsed.wasBs,
    index: m.index,
  };
}

function isLikelyMoneyToken(
  text: string,
  opts: { allowZero?: boolean; allowPlainInteger?: boolean } = {}
): boolean {
  const cleaned = text.trim();
  if (!cleaned) return false;
  // Never confuse dates, timestamps, or account numbers with money
  if (/\d{1,2}[:/]\d{2}/.test(cleaned)) return false;
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(cleaned)) return false;
  if (/^\d{8,}$/.test(cleaned)) return false; // 8+ plain digits without commas/decimals = ref/account ID

  const hasDecimal = /\.\d{1,2}\)?(?:\s*(?:DR\.?|CR\.?))?$/i.test(cleaned);
  const hasComma = /,/.test(cleaned);
  const hasCurrencyOrTag =
    /^(?:\(?[+-]?(?:NPR|NRs\.?|Rs\.?|\$|₹|€|£))/i.test(cleaned) ||
    /\b(?:DR\.?|CR\.?)$/i.test(cleaned);

  if (!hasDecimal && !hasComma && !hasCurrencyOrTag) {
    if (!opts.allowPlainInteger) return false;
    if (!/^\(?[+-]?\d{1,7}\)?$/.test(cleaned)) return false;
  }

  const parsed = parseMoneyToMinor(cleaned);
  if (!parsed) return false;
  return opts.allowZero ? parsed.minor >= 0 : parsed.minor > 0;
}

function isNumericHeaderName(name: string): boolean {
  return /\b(debit|credit|dr\.?|cr\.?|withdraw|deposit|amount|balance|outflow|inflow|paid\s*out|paid\s*in)\b/i.test(
    name
  );
}

function isDateHeaderName(name: string): boolean {
  return /\bdate\b/i.test(name);
}

function isSerialHeaderName(name: string): boolean {
  return /^(s\.?\s*n\.?|sr\.?\s*no\.?|no\.?|#)$/i.test(name.trim());
}

function isDescriptionHeaderName(name: string): boolean {
  return /description|particular|merchant|narration|remark|details|payee|memo|channel/i.test(name);
}

interface DetectedPdfHeader {
  lineIdx: number;
  endLineIdx: number;
  yTop: number;
  yBottom: number;
  columns: Array<{
    name: string;
    x: number;
    xEnd: number;
    center: number;
    isNumeric: boolean;
    isDate: boolean;
    isSerial: boolean;
    isDescription: boolean;
  }>;
}

function scoreHeaderCells(cells: PdfCell[]): number {
  let hits = 0;
  let hasDate = false;
  let hasMoney = false;
  for (const c of cells) {
    if (c.text.length > 44) continue;
    if (extractDateFromText(c.text)) return 0; // A real header row never contains a date value
    if (isLikelyMoneyToken(c.text, { allowZero: true })) return 0;
    if (HEADER_KEYWORDS.some((rx) => rx.test(c.text))) {
      hits += 1;
      if (isDateHeaderName(c.text)) hasDate = true;
      if (isNumericHeaderName(c.text)) hasMoney = true;
    }
  }
  if (hits < 2) return 0;
  return hits * 100 + (hasDate ? 40 : 0) + (hasMoney ? 40 : 0) + cells.length * 3;
}

function detectPdfTableHeader(page1Lines: PdfVisualLine[]): DetectedPdfHeader | null {
  const limit = Math.min(page1Lines.length, 60);
  let best: DetectedPdfHeader | null = null;
  let bestScore = 0;

  for (let i = 0; i < limit; i++) {
    const line = page1Lines[i];
    if (STATEMENT_METADATA_LINE.test(line.fullText) && line.cells.length <= 2) continue;

    // Candidate A: single-line header
    if (line.cells.length >= 3) {
      const score = scoreHeaderCells(line.cells);
      if (score > bestScore) {
        bestScore = score;
        best = {
          lineIdx: i,
          endLineIdx: i,
          yTop: line.y,
          yBottom: line.y,
          columns: line.cells.map((c) => ({
            name: c.text,
            x: c.x,
            xEnd: c.xEnd,
            center: (c.x + c.xEnd) / 2,
            isNumeric: isNumericHeaderName(c.text),
            isDate: isDateHeaderName(c.text),
            isSerial: isSerialHeaderName(c.text),
            isDescription: isDescriptionHeaderName(c.text),
          })),
        };
      }
    }

    // Candidate B: 2-line wrapped header (e.g. "Txn" over "Date", "Withdraw" over "(Dr)")
    // In viewport coordinates, Y increases top-to-bottom so next.y > line.y
    if (i + 1 < limit) {
      const next = page1Lines[i + 1];
      const yDiff = next.y - line.y;
      if (
        yDiff > 0 &&
        yDiff <= 18 &&
        !extractDateFromText(line.fullText) &&
        !extractDateFromText(next.fullText) &&
        !line.cells.some((c) => isLikelyMoneyToken(c.text, { allowZero: true })) &&
        !next.cells.some((c) => isLikelyMoneyToken(c.text, { allowZero: true }))
      ) {
        const merged: PdfCell[] = line.cells.map((c) => ({ ...c }));
        for (const nc of next.cells) {
          const ncCenter = (nc.x + nc.xEnd) / 2;
          let targetIdx = -1;
          let minDist = 32;
          for (let ci = 0; ci < merged.length; ci++) {
            const mc = merged[ci];
            const overlaps = nc.x <= mc.xEnd + 12 && nc.xEnd >= mc.x - 12;
            const dist = Math.abs(ncCenter - (mc.x + mc.xEnd) / 2);
            if (overlaps && dist < minDist) {
              minDist = dist;
              targetIdx = ci;
            }
          }
          if (targetIdx >= 0) {
            merged[targetIdx].text = `${merged[targetIdx].text} ${nc.text}`.trim();
            merged[targetIdx].x = Math.min(merged[targetIdx].x, nc.x);
            merged[targetIdx].xEnd = Math.max(merged[targetIdx].xEnd, nc.xEnd);
          } else {
            merged.push({ ...nc });
          }
        }
        merged.sort((a, b) => a.x - b.x);
        if (merged.length >= 3) {
          const score = scoreHeaderCells(merged);
          // Only prefer 2-line header if it meaningfully beats the single-line score
          if (score > bestScore + 25) {
            bestScore = score;
            best = {
              lineIdx: i,
              endLineIdx: i + 1,
              yTop: line.y,
              yBottom: next.y,
              columns: merged.map((c) => ({
                name: c.text,
                x: c.x,
                xEnd: c.xEnd,
                center: (c.x + c.xEnd) / 2,
                isNumeric: isNumericHeaderName(c.text),
                isDate: isDateHeaderName(c.text),
                isSerial: isSerialHeaderName(c.text),
                isDescription: isDescriptionHeaderName(c.text),
              })),
            };
          }
        }
      }
    }
  }

  return best;
}

function assignCellToColumn(
  cell: PdfCell,
  columns: DetectedPdfHeader['columns']
): number {
  const cellCenter = (cell.x + cell.xEnd) / 2;
  const trimmed = cell.text.trim();
  const isDashPlaceholder = /^[-–—]$/.test(trimmed);
  const isMoney = isLikelyMoneyToken(trimmed, { allowZero: true, allowPlainInteger: false });

  // If this cell is clearly a monetary value (or a "-" placeholder in a numeric column), match numeric columns cleanly
  if (isMoney || isDashPlaceholder) {
    const numericIndices = columns
      .map((c, idx) => (c.isNumeric ? idx : -1))
      .filter((idx) => idx >= 0);

    if (numericIndices.length > 0) {
      let bestIdx = numericIndices[0];
      let bestDist = Infinity;
      for (const idx of numericIndices) {
        const col = columns[idx];
        const dist = Math.min(
          Math.abs(cellCenter - col.center),
          Math.abs(cell.xEnd - col.xEnd),
          Math.abs(cell.x - col.x)
        );
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = idx;
        }
      }
      if (bestDist <= 75) return bestIdx;
    }
  }

  // Assign by midpoint boundaries between adjacent column centers (works cleanly for centered AND left-aligned tables)
  let chosen = columns.length - 1;
  for (let i = 0; i < columns.length; i++) {
    const rightMid =
      i === columns.length - 1 ? Infinity : (columns[i].center + columns[i + 1].center) / 2;
    if (cellCenter < rightMid) {
      chosen = i;
      break;
    }
  }

  // Guard: never drop wide non-numeric description text into an adjacent numeric column
  if (
    !isMoney &&
    !isDashPlaceholder &&
    columns[chosen].isNumeric &&
    chosen > 0 &&
    columns[chosen - 1].isDescription &&
    cell.x < columns[chosen].x - 8
  ) {
    return chosen - 1;
  }

  return chosen;
}

async function parsePdfBuffer(buffer: Buffer): Promise<ParsedStatementResponse> {
  let loadingTask: pdfjs.PDFDocumentLoadingTask;
  let doc: pdfjs.PDFDocumentProxy;
  try {
    loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      disableFontFace: true,
      verbosity: 0,
    });
    doc = await loadingTask.promise;
  } catch {
    throw new Error(
      'Could not open PDF file. Ensure it is a valid, unencrypted (non-password-protected) PDF.'
    );
  }

  const totalPages = doc.numPages;
  const pagesToRead = Math.min(totalPages, MAX_PDF_PAGES);
  const warnings: string[] = [];
  if (totalPages > MAX_PDF_PAGES) {
    warnings.push(`Processed the first ${MAX_PDF_PAGES} of ${totalPages} pages.`);
  }

  const linesByPage: PdfVisualLine[][] = [];
  const pageHeights: number[] = [];
  let totalChars = 0;

  try {
    for (let p = 1; p <= pagesToRead; p++) {
      const page = await doc.getPage(p);
      const viewport = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();

      interface RawTransformedItem {
        str: string;
        vx: number;
        vy: number;
        a: number;
        b: number;
        width: number;
        fontSize: number;
      }

      const transformed: RawTransformedItem[] = [];
      let verticalCount = 0;
      let verticalPosB = 0;

      for (const rawItem of tc.items) {
        if (!('str' in rawItem) || !rawItem.str) continue;
        const trimmedLen = rawItem.str.trim().length;
        if (trimmedLen === 0) continue;
        totalChars += trimmedLen;

        // Transform raw PDF user-space matrix into upright visual viewport coordinates
        // (automatically handles /Rotate 90, 180, 270 and MediaBox/CropBox offsets!)
        const m = pdfjs.Util.transform(viewport.transform, rawItem.transform);
        const fontSize = Math.max(
          6,
          Math.hypot(Number(m[0] ?? 10), Number(m[1] ?? 0)) || Number(rawItem.height ?? 10)
        );
        if (Math.abs(m[1]) > Math.abs(m[0]) * 1.2) {
          verticalCount += 1;
          if (m[1] > 0) verticalPosB += 1;
        }
        transformed.push({
          str: rawItem.str,
          vx: Number(m[4] ?? 0),
          vy: Number(m[5] ?? 0),
          a: Number(m[0] ?? 10),
          b: Number(m[1] ?? 0),
          width: Number(rawItem.width ?? 0),
          fontSize,
        });
      }

      // Secondary safeguard: if a PDF sets /Rotate 0 yet draws all text sideways with a rotated text matrix
      const mostlySideways = transformed.length >= 6 && verticalCount / transformed.length > 0.7;
      let effectiveHeight = viewport.height;
      const pageItems: PdfCellItem[] = [];

      if (mostlySideways) {
        const readingDown = verticalPosB >= verticalCount / 2;
        effectiveHeight = viewport.width;
        for (const t of transformed) {
          const x = readingDown ? t.vy : viewport.height - t.vy;
          const y = readingDown ? viewport.width - t.vx : t.vx;
          pageItems.push({ str: t.str, x, y, width: t.width, fontSize: t.fontSize });
        }
      } else {
        for (const t of transformed) {
          pageItems.push({
            str: t.str,
            x: t.vx,
            y: t.vy,
            width: t.width,
            fontSize: t.fontSize,
          });
        }
      }

      pageHeights.push(effectiveHeight);
      linesByPage.push(buildVisualLines(p, pageItems));
    }
  } finally {
    await loadingTask.destroy();
  }

  if (totalChars < 10) {
    throw new Error(
      'This PDF contains no selectable text (it appears to be a scanned image). Export a text-based PDF, Excel (.xls/.xlsx), or CSV statement from your bank.'
    );
  }

  const rawSampleLines = (linesByPage[0] ?? []).slice(0, 15).map((l) => l.fullText);

  // Detect lines that repeat verbatim at the EXACT same vertical band across multiple pages
  // (only header/footer bands, never suppressing identical transactions inside the table body)
  const repeatedBandKeys = new Set<string>();
  if (pagesToRead >= 2) {
    const bandPageCounts = new Map<string, Set<number>>();
    for (const pLines of linesByPage) {
      const candidates = [...pLines.slice(0, 8), ...pLines.slice(-4)];
      for (const l of candidates) {
        const yBand = Math.round(l.y / 6);
        const key = `${yBand}|${l.fullText.toLowerCase().replace(/\s+/g, ' ').trim()}`;
        let pageSet = bandPageCounts.get(key);
        if (!pageSet) {
          pageSet = new Set();
          bandPageCounts.set(key, pageSet);
        }
        pageSet.add(l.page);
      }
    }
    const minPagesForHeader = pagesToRead >= 3 ? Math.ceil(pagesToRead * 0.6) : 2;
    for (const [key, pSet] of bandPageCounts.entries()) {
      if (pSet.size >= minPagesForHeader) {
        repeatedBandKeys.add(key);
      }
    }
  }

  const isPageChromeLine = (line: PdfVisualLine, tableBottomY?: number): boolean => {
    const norm = line.fullText.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!norm) return true;
    if (STATEMENT_METADATA_LINE.test(norm)) return true;
    const bandKey = `${Math.round(line.y / 6)}|${norm}`;
    if (repeatedBandKeys.has(bandKey)) {
      const pHeight = pageHeights[line.page - 1] ?? 792;
      // In top-to-bottom viewport Y: header band is y <= tableBottomY + 2, footer band is y >= pHeight - 85
      if (tableBottomY === undefined || line.y <= tableBottomY + 2 || line.y >= pHeight - 85) {
        return true;
      }
    }
    return false;
  };

  let convertedBsDates = false;

  // ==========================================================================
  // TIER 1: Coordinate-aligned multi-page bank table extraction
  // ==========================================================================
  let headerStartPageIdx = 0;
  let detectedHeader = detectPdfTableHeader(linesByPage[0] ?? []);
  if (!detectedHeader) {
    for (let pIdx = 1; pIdx < Math.min(linesByPage.length, 3); pIdx++) {
      const found = detectPdfTableHeader(linesByPage[pIdx] ?? []);
      if (found) {
        detectedHeader = found;
        headerStartPageIdx = pIdx;
        break;
      }
    }
  }
  if (detectedHeader) {
    const cols = detectedHeader.columns;
    const headers = dedupeHeaders(cols.map((c) => c.name));
    const dateColIdx = cols.findIndex((c) => c.isDate);
    const descColIdx = cols.findIndex((c) => c.isDescription);
    const numericColIndices = cols
      .map((c, idx) => (c.isNumeric ? idx : -1))
      .filter((idx) => idx >= 0);

    const headerFingerprint = cols.map((c) => c.name.toLowerCase()).join('|');
    const assembledRows: string[][] = [];

    for (let pIdx = headerStartPageIdx; pIdx < linesByPage.length; pIdx++) {
      const pLines = linesByPage[pIdx];
      let startIdx = pIdx === headerStartPageIdx ? detectedHeader.endLineIdx + 1 : 0;

      // On subsequent pages (page 2..N), find where the repeated table header ends so we skip page letterhead!
      if (pIdx > headerStartPageIdx) {
        const pageHeader = detectPdfTableHeader(pLines);
        if (pageHeader) {
          startIdx = pageHeader.endLineIdx + 1;
        }
      }

      let activeRowOnPage: string[] | null = null;
      let activeRowLineCount = 0;

      for (let i = startIdx; i < pLines.length && assembledRows.length < MAX_PARSED_ROWS; i++) {
        const line = pLines[i];
        if (!line.fullText) continue;

        // Skip repeated header line or page footer / statement totals
        const lineLower = line.cells.map((c) => c.text.toLowerCase()).join('|');
        if (lineLower === headerFingerprint) continue;
        if (isPageChromeLine(line, detectedHeader.yBottom)) {
          activeRowOnPage = null;
          continue;
        }

        // Map all cells on this line to their aligned columns
        const lineCellsByCol = new Array<string>(headers.length).fill('');
        for (const cell of line.cells) {
          const ci = assignCellToColumn(cell, cols);
          lineCellsByCol[ci] = lineCellsByCol[ci]
            ? `${lineCellsByCol[ci]} ${cell.text}`
            : cell.text;
        }

        // Check if this line starts a new dated transaction row
        let dateHit: ParsedDateHit | null = null;
        if (dateColIdx >= 0 && lineCellsByCol[dateColIdx]) {
          dateHit = extractDateFromText(lineCellsByCol[dateColIdx]);
        }
        if (!dateHit) {
          // Check first 2 cells (handles S.N. + Date combined or slight left shift)
          const firstCouple = line.cells.slice(0, 2).map((c) => c.text).join(' ');
          dateHit = extractDateFromText(firstCouple);
        }

        if (dateHit) {
          if (dateHit.wasBs) convertedBsDates = true;

          // Normalize the date cell cleanly (strip time suffix, convert BS -> AD)
          const targetDateCol = dateColIdx >= 0 ? dateColIdx : 0;
          const remainingInDateCell = lineCellsByCol[targetDateCol]
            .replace(dateHit.raw, '')
            .replace(/\b\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?\b/gi, '')
            .trim();
          lineCellsByCol[targetDateCol] = dateHit.normalized;

          // If part of Description leaked into Date cell due to tight spacing, move it to Description
          if (remainingInDateCell && descColIdx >= 0 && descColIdx !== targetDateCol) {
            lineCellsByCol[descColIdx] = lineCellsByCol[descColIdx]
              ? `${remainingInDateCell} ${lineCellsByCol[descColIdx]}`
              : remainingInDateCell;
          }

          assembledRows.push(lineCellsByCol);
          activeRowOnPage = lineCellsByCol;
          activeRowLineCount = 1;
        } else if (activeRowOnPage && activeRowLineCount < 5) {
          // Wrapped multi-line continuation of the current transaction row:
          // Merge description text AND fill any numeric columns (Debit/Credit/Balance) that sat on a lower y line!
          activeRowLineCount += 1;
          for (let ci = 0; ci < headers.length; ci++) {
            const extra = lineCellsByCol[ci].trim();
            if (!extra) continue;
            if (cols[ci].isNumeric) {
              if (!activeRowOnPage[ci] && isLikelyMoneyToken(extra, { allowZero: true, allowPlainInteger: true })) {
                activeRowOnPage[ci] = extra;
              }
            } else if (!cols[ci].isDate && !cols[ci].isSerial) {
              if (activeRowOnPage[ci].length < 220) {
                activeRowOnPage[ci] = activeRowOnPage[ci]
                  ? `${activeRowOnPage[ci]} ${extra}`
                  : extra;
              }
            }
          }
        }
      }
    }

    // Clean "-" / "—" placeholders in numeric columns and keep rows that have a real transaction amount
    const txAmountColIndices = cols
      .map((c, idx) => (c.isNumeric && !/\bbalance\b/i.test(c.name) ? idx : -1))
      .filter((idx) => idx >= 0);

    for (const row of assembledRows) {
      for (const ci of numericColIndices) {
        if (/^[-–—]+$/.test(row[ci].trim())) {
          row[ci] = '';
        }
      }
    }

    const validRows = assembledRows.filter((row) => {
      const joined = row.join(' ');
      if (STATEMENT_METADATA_LINE.test(joined)) return false;
      const checkCols =
        txAmountColIndices.length > 0
          ? txAmountColIndices.map((idx) => row[idx])
          : numericColIndices.length > 0
            ? numericColIndices.map((idx) => row[idx])
            : row.slice(1);
      return checkCols.some((val) =>
        isLikelyMoneyToken(val, { allowZero: false, allowPlainInteger: true })
      );
    });

    if (validRows.length > 0) {
      if (convertedBsDates) {
        warnings.push('Detected Bikram Sambat (BS) dates and converted them to Gregorian (YYYY-MM-DD).');
      }
      return {
        file_type: 'pdf',
        headers,
        rows: validRows,
        page_count: totalPages,
        warnings,
        raw_sample_lines: rawSampleLines,
      };
    }
  }

  // ==========================================================================
  // TIER 2: Multi-line heuristic transaction extractor (fallback if no header row)
  // ==========================================================================
  const blocks: Array<{ date: string; text: string }> = [];

  for (const pLines of linesByPage) {
    let currentBlock: { date: string; text: string; lines: number } | null = null;
    for (const line of pLines) {
      if (!line.fullText) continue;
      if (isPageChromeLine(line)) {
        currentBlock = null;
        continue;
      }

      // Require date near the start of the line (first 25 chars, allowing optional S.N.)
      const leading = line.fullText.slice(0, 28);
      const dateHit = extractDateFromText(leading);

      if (dateHit) {
        if (dateHit.wasBs) convertedBsDates = true;
        const afterDate = line.fullText
          .slice(dateHit.index + dateHit.raw.length)
          .replace(/^\s*\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?\b/i, '')
          .trim();

        // Skip date-range lines like "2026-10-02 to 2026-12-31" or "2026-10-02 2026-12-31" when no real description exists
        const secondDate = extractDateFromText(afterDate.slice(0, 20));
        if (
          secondDate &&
          afterDate.slice(0, secondDate.index).replace(/[\sto:-]/gi, '').length === 0 &&
          afterDate.slice(secondDate.index + secondDate.raw.length).trim().length < 24
        ) {
          currentBlock = null;
          continue;
        }

        currentBlock = { date: dateHit.normalized, text: afterDate, lines: 1 };
        blocks.push(currentBlock);
      } else if (currentBlock && currentBlock.lines < 4) {
        currentBlock.text = `${currentBlock.text} ${line.fullText}`.trim();
        currentBlock.lines += 1;
      }
    }
  }

  const extracted: Array<{
    date: string;
    description: string;
    amount: string;
    debit: string;
    credit: string;
    balance: string;
  }> = [];

  let sawSplitDrCr = false;

  for (const block of blocks) {
    if (extracted.length >= MAX_PARSED_ROWS) break;
    if (STATEMENT_METADATA_LINE.test(block.text)) continue;

    // Strip secondary value-date if bank prints [Txn Date] [Value Date] side by side
    let body = block.text;
    const valueDate = extractDateFromText(body.slice(0, 20));
    if (valueDate && valueDate.index <= 4) {
      body = body.slice(valueDate.index + valueDate.raw.length).trim();
    }

    const moneyMatches: Array<{ raw: string; index: number }> = [];
    MONEY_TOKEN_REGEX.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = MONEY_TOKEN_REGEX.exec(body)) !== null) {
      const candidate = m[1].trim();
      if (isLikelyMoneyToken(candidate, { allowZero: true, allowPlainInteger: false })) {
        moneyMatches.push({ raw: candidate, index: m.index });
      }
    }

    // Must have at least one strictly positive monetary amount
    const nonZeroMoney = moneyMatches.filter((mm) => (parseMoneyToMinor(mm.raw)?.minor ?? 0) > 0);
    if (nonZeroMoney.length === 0) continue;

    const firstMoneyPos = moneyMatches[0].index;
    const description = body
      .slice(0, firstMoneyPos)
      .replace(/^[\s|:-]+/, '')
      .replace(/[\s|:-]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (
      /^(opening\s+balance|closing\s+balance|balance\s+b\/f|balance\s+c\/f|total)$/i.test(description)
    ) {
      continue;
    }

    if (moneyMatches.length === 1) {
      const tok = moneyMatches[0].raw;
      const isCr = /\bCR\.?$/i.test(tok);
      const isDr = /\bDR\.?$/i.test(tok);
      if (isCr || isDr) {
        sawSplitDrCr = true;
        const cleanAmt = tok.replace(/\s*(DR\.?|CR\.?)$/i, '').trim();
        extracted.push({
          date: block.date,
          description: description || 'PDF statement entry',
          amount: isDr ? `-${cleanAmt}` : cleanAmt,
          debit: isDr ? cleanAmt : '',
          credit: isCr ? cleanAmt : '',
          balance: '',
        });
      } else {
        extracted.push({
          date: block.date,
          description: description || 'PDF statement entry',
          amount: tok,
          debit: '',
          credit: '',
          balance: '',
        });
      }
    } else if (moneyMatches.length === 2) {
      const amtTok = moneyMatches[0].raw;
      const balTok = moneyMatches[1].raw;
      const isCr = /\bCR\.?$/i.test(amtTok);
      const isDr = /\bDR\.?$/i.test(amtTok);
      const cleanAmt = amtTok.replace(/\s*(DR\.?|CR\.?)$/i, '').trim();
      if (isCr || isDr) sawSplitDrCr = true;
      extracted.push({
        date: block.date,
        description: description || 'PDF statement entry',
        amount: isDr ? `-${cleanAmt}` : cleanAmt,
        debit: isDr ? cleanAmt : '',
        credit: isCr ? cleanAmt : '',
        balance: balTok.replace(/\s*(DR\.?|CR\.?)$/i, '').trim(),
      });
    } else {
      // 3+ money tokens: take the last 3 numeric columns as [Debit, Credit, Balance]
      sawSplitDrCr = true;
      const tail = moneyMatches.slice(-3);
      const d = tail[0].raw.replace(/\s*(DR\.?|CR\.?)$/i, '').trim();
      const c = tail[1].raw.replace(/\s*(DR\.?|CR\.?)$/i, '').trim();
      const b = tail[2].raw.replace(/\s*(DR\.?|CR\.?)$/i, '').trim();
      const dMinor = parseMoneyToMinor(d)?.minor ?? 0;
      const cMinor = parseMoneyToMinor(c)?.minor ?? 0;
      extracted.push({
        date: block.date,
        description: description || 'PDF statement entry',
        amount: dMinor > 0 ? `-${d}` : cMinor > 0 ? c : '',
        debit: dMinor > 0 ? d : '',
        credit: cMinor > 0 ? c : '',
        balance: b,
      });
    }
  }

  if (extracted.length === 0) {
    throw new Error(
      'No transaction rows with dates and amounts were detected in this PDF. Try downloading the Excel (.xls/.xlsx) or CSV export from your bank.'
    );
  }

  if (convertedBsDates) {
    warnings.push('Detected Bikram Sambat (BS) dates and converted them to Gregorian (YYYY-MM-DD).');
  }
  warnings.push(
    'Extracted transactions automatically from PDF layout — please verify dates, columns, and Debit/Credit signs in Step 2 & Step 3.'
  );

  if (sawSplitDrCr) {
    return {
      file_type: 'pdf',
      headers: ['Date', 'Description', 'Debit', 'Credit', 'Balance'],
      rows: extracted.map((e) => [e.date, e.description, e.debit, e.credit, e.balance]),
      page_count: totalPages,
      warnings,
      raw_sample_lines: rawSampleLines,
    };
  }

  return {
    file_type: 'pdf',
    headers: ['Date', 'Description', 'Amount', 'Balance'],
    rows: extracted.map((e) => [e.date, e.description, e.amount, e.balance]),
    page_count: totalPages,
    warnings,
    raw_sample_lines: rawSampleLines,
  };
}

function detectStatementFileType(
  buffer: Buffer,
  filename: string
): 'xls' | 'xlsx' | 'pdf' {
  const ext = filename.toLowerCase().split('.').pop() ?? '';

  if (
    buffer.length >= 5 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return 'pdf';
  }

  if (
    buffer.length >= 4 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0
  ) {
    return 'xls';
  }

  if (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04 &&
    (ext === 'xlsx' || ext === 'xls')
  ) {
    return 'xlsx';
  }

  if (ext === 'xls' || ext === 'xlsx') {
    const sample = buffer.subarray(0, 1024).toString('utf8').trimStart().toLowerCase();
    if (
      sample.startsWith('<html') ||
      sample.startsWith('<!doctype') ||
      sample.startsWith('<table') ||
      sample.startsWith('<?xml') ||
      sample.includes('<table')
    ) {
      return 'xls';
    }
  }

  throw new Error(
    'Unsupported or invalid file format. Upload a valid .csv, .xls, .xlsx, or .pdf bank statement.'
  );
}

export async function parseStatementFile(params: {
  filename: string;
  data_base64: string;
  sheet_name?: string;
}): Promise<ParsedStatementResponse> {
  const cleanBase64 = params.data_base64.replace(/^data:[^;]+;base64,/i, '').trim();
  const buffer = Buffer.from(cleanBase64, 'base64');

  if (buffer.length === 0) {
    throw new Error('Uploaded file is empty.');
  }
  if (buffer.length > MAX_STATEMENT_BYTES) {
    throw new Error('Statement file exceeds the 10 MB size limit.');
  }

  const fileType = detectStatementFileType(buffer, params.filename);

  if (fileType === 'pdf') {
    return parsePdfBuffer(buffer);
  }

  return parseExcelBuffer(buffer, fileType, params.sheet_name);
}
