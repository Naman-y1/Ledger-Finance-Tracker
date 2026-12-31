/**
 * Zero-dependency, ReDoS-free, prototype-pollution-free Excel parser for Node.js.
 * Supports:
 *  - Modern .xlsx (OOXML ZIP via built-in node:zlib)
 *  - Legacy binary .xls (OLE2 Compound File Binary + BIFF8)
 *  - Excel 2003 XML SpreadsheetML (.xls)
 */
import zlib from 'node:zlib';
import { formatIsoDate } from '../../shared/dates.js';

const MAX_ZIP_ENTRIES = 256;
const MAX_UNCOMPRESSED_ENTRY_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 40 * 1024 * 1024;
const MAX_EXCEL_ROWS = 10_000;
const MAX_EXCEL_COLS = 128;

export interface ParsedExcelWorkbook {
  sheetNames: string[];
  activeSheet: string;
  grid: string[][];
}

// Built-in Excel date format IDs (ECMA-376 / BIFF8)
const BUILTIN_DATE_FMT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function isDateNumberFormat(numFmtId: number, customFormat?: string): boolean {
  if (BUILTIN_DATE_FMT_IDS.has(numFmtId)) return true;
  if (!customFormat) return false;
  // Strip quoted literal text and bracketed locale/color tokens
  const stripped = customFormat
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '')
    .toLowerCase();
  if (/[#0?%]/.test(stripped)) return false;
  return /(yy|dd|mmm|mm[/-]|[/-]mm|yyyy)/.test(stripped);
}

/**
 * Converts an Excel serial date number into a Gregorian YYYY-MM-DD string.
 * Handles Excel's 1900 leap-year bug (serial >= 60) and Mac 1904 date mode cleanly.
 */
function excelSerialToIsoDate(serial: number, date1904: boolean): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2_958_465) return null;
  const wholeDays = Math.floor(serial + 1e-9);
  const epochMs = date1904
    ? Date.UTC(1904, 0, 1)
    : Date.UTC(1899, 11, 30); // Dec 30, 1899 compensates for Excel's fake 1900-02-29
  const dt = new Date(epochMs + wholeDays * 86_400_000);
  const y = dt.getUTCFullYear();
  if (y < 1900 || y > 2100) return null;
  return formatIsoDate(y, dt.getUTCMonth() + 1, dt.getUTCDate());
}

function formatExcelNumber(val: number, isDate: boolean, date1904: boolean): string {
  if (!Number.isFinite(val)) return '';
  if (isDate) {
    const iso = excelSerialToIsoDate(val, date1904);
    if (iso) return iso;
  }
  if (Object.is(val, -0)) return '0';
  // Clean floating representation artifacts like 1450.5000000000002
  const rounded = Number(val.toPrecision(15));
  return String(rounded);
}

function safeFromCodePoint(cp: number): string {
  return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_m, hex) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d{1,7});/g, (_m, dec) => safeFromCodePoint(Number(dec)))
    .replace(/&amp;/g, '&');
}

/**
 * Linear-time O(N) XML/HTML element scanner immune to polynomial ReDoS on
 * malformed or unclosed tags. Immediately stops scanning when no matching closing
 * tag exists anywhere in the remainder of the document.
 */
export function iterateTagElements(
  input: string,
  localNamesLower: string[],
  allowNamespacePrefix: boolean,
  cb: (tagLower: string, attrs: string, body: string, selfClosing: boolean) => boolean | void
): void {
  const targetSet = new Set(localNamesLower);
  const lower = input.toLowerCase();
  const len = input.length;
  const exhaustedClosing = new Set<string>();
  let pos = 0;

  while (pos < len) {
    const lt = lower.indexOf('<', pos);
    if (lt === -1) break;

    const nextCh = lower.charCodeAt(lt + 1);
    if (nextCh === 47 || nextCh === 33 || nextCh === 63) {
      pos = lt + 2;
      continue;
    }

    let nameEnd = lt + 1;
    while (nameEnd < len) {
      const c = lower.charCodeAt(nameEnd);
      if (c === 32 || c === 9 || c === 10 || c === 13 || c === 62 || c === 47) break;
      nameEnd++;
    }

    const fullTag = lower.slice(lt + 1, nameEnd);
    let localTag = fullTag;
    if (allowNamespacePrefix) {
      const colonIdx = fullTag.indexOf(':');
      if (colonIdx > 0) localTag = fullTag.slice(colonIdx + 1);
    }

    if (!targetSet.has(localTag)) {
      pos = nameEnd > lt + 1 ? nameEnd : lt + 1;
      continue;
    }

    const gt = lower.indexOf('>', nameEnd);
    if (gt === -1) break;

    const selfClosing = lower.charCodeAt(gt - 1) === 47;
    const attrs = input.slice(nameEnd, selfClosing ? gt - 1 : gt);

    if (selfClosing) {
      pos = gt + 1;
      if (cb(localTag, attrs, '', true) === false) break;
      continue;
    }

    if (exhaustedClosing.has(fullTag)) {
      pos = gt + 1;
      continue;
    }

    const closePrefix = `</${fullTag}`;
    let searchFrom = gt + 1;
    let closeStart = -1;
    let closeEnd = -1;

    while (searchFrom < len) {
      const idx = lower.indexOf(closePrefix, searchFrom);
      if (idx === -1) break;
      const afterName = idx + closePrefix.length;
      const afterCh = lower.charCodeAt(afterName);
      if (afterCh === 62) {
        closeStart = idx;
        closeEnd = afterName + 1;
        break;
      }
      if (afterCh === 32 || afterCh === 9 || afterCh === 10 || afterCh === 13) {
        const closeGt = lower.indexOf('>', afterName);
        if (closeGt !== -1) {
          closeStart = idx;
          closeEnd = closeGt + 1;
          break;
        }
      }
      searchFrom = afterName;
    }

    if (closeStart === -1) {
      exhaustedClosing.add(fullTag);
      if (targetSet.size === 1 && !allowNamespacePrefix) break;
      pos = gt + 1;
      continue;
    }

    const body = input.slice(gt + 1, closeStart);
    pos = closeEnd;
    if (cb(localTag, attrs, body, false) === false) break;
  }
}

function stripTagBlocks(input: string, localNameLower: string): string {
  const lower = input.toLowerCase();
  const openNeedle = `<${localNameLower}`;
  const closeNeedle = `</${localNameLower}>`;
  let out = '';
  let pos = 0;

  while (pos < input.length) {
    const start = lower.indexOf(openNeedle, pos);
    if (start === -1) {
      out += input.slice(pos);
      break;
    }
    const afterChar = lower.charCodeAt(start + openNeedle.length);
    if (
      afterChar !== 32 &&
      afterChar !== 9 &&
      afterChar !== 10 &&
      afterChar !== 13 &&
      afterChar !== 62 &&
      afterChar !== 47
    ) {
      out += input.slice(pos, start + openNeedle.length);
      pos = start + openNeedle.length;
      continue;
    }
    out += input.slice(pos, start);
    const closeIdx = lower.indexOf(closeNeedle, start);
    if (closeIdx === -1) break;
    pos = closeIdx + closeNeedle.length;
  }
  return out;
}

function isRelevantXlsxEntry(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower === 'xl/workbook.xml' ||
    lower === 'xl/_rels/workbook.xml.rels' ||
    lower === 'xl/sharedstrings.xml' ||
    lower === 'xl/styles.xml' ||
    (lower.startsWith('xl/worksheets/') && lower.endsWith('.xml'))
  );
}

function extractAttr(tag: string, attrName: string): string {
  const rx = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = rx.exec(tag);
  return m ? decodeXmlEntities(m[1] ?? m[2] ?? '') : '';
}

function colLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    const c = letters.charCodeAt(i);
    const upper = c >= 97 ? c - 32 : c;
    if (upper < 65 || upper > 90) return -1;
    idx = idx * 26 + (upper - 64);
  }
  return idx - 1;
}

// ============================================================================
// 1. Modern .xlsx (OOXML ZIP) Parser via built-in node:zlib
// ============================================================================

function readZipEntries(buf: Buffer): Map<string, Buffer> {
  // Locate End of Central Directory (PK\x05\x06) scanning backwards from end of file
  let eocdOffset = -1;
  const minPos = Math.max(0, buf.length - 65_557);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (
      buf[i] === 0x50 &&
      buf[i + 1] === 0x4b &&
      buf[i + 2] === 0x05 &&
      buf[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid .xlsx archive (missing ZIP central directory).');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error('Excel workbook contains too many internal archive entries.');
  }

  const entries = new Map<string, Buffer>();
  let totalUncompressed = 0;
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > buf.length) break;
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;

    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);

    const name = buf
      .subarray(pos + 46, pos + 46 + nameLen)
      .toString('utf8')
      .replace(/^\/+/, '');
    pos += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/') || !isRelevantXlsxEntry(name)) continue;
    if (uncompSize > MAX_UNCOMPRESSED_ENTRY_BYTES) {
      throw new Error('Excel worksheet XML exceeds safe decompression size limit.');
    }

    const remainingBudget = MAX_TOTAL_UNCOMPRESSED_BYTES - totalUncompressed;
    if (remainingBudget <= 0 || uncompSize > remainingBudget) {
      throw new Error('Excel workbook exceeds safe total decompression limit.');
    }

    if (localHeaderOffset + 30 > buf.length) continue;
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;

    const lNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) continue;

    const rawSlice = buf.subarray(dataStart, dataEnd);
    if (method === 0) {
      if (rawSlice.length > remainingBudget) {
        throw new Error('Excel workbook exceeds safe total decompression limit.');
      }
      totalUncompressed += rawSlice.length;
      entries.set(name, rawSlice);
    } else if (method === 8) {
      const maxForEntry = Math.min(MAX_UNCOMPRESSED_ENTRY_BYTES, remainingBudget);
      let inflated: Buffer;
      try {
        inflated = zlib.inflateRawSync(rawSlice, {
          maxOutputLength: maxForEntry,
        });
      } catch {
        throw new Error('Excel workbook exceeds safe total decompression limit.');
      }
      totalUncompressed += inflated.length;
      entries.set(name, inflated);
    }
  }

  return entries;
}

function parseSharedStringsXml(xml: string): string[] {
  const strings: string[] = [];
  iterateTagElements(xml, ['si'], false, (_tag, _attrs, inner) => {
    const cleaned = stripTagBlocks(inner, 'rph');
    let combined = '';
    iterateTagElements(cleaned, ['t'], false, (_tTag, _tAttrs, tBody) => {
      combined += decodeXmlEntities(tBody);
    });
    strings.push(combined);
  });
  return strings;
}

function parseStylesDateFlags(xml: string): boolean[] {
  const customFmts = new Map<number, string>();
  const numFmtRegex = /<numFmt\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = numFmtRegex.exec(xml)) !== null) {
    const id = Number(extractAttr(m[0], 'numFmtId'));
    const code = extractAttr(m[0], 'formatCode');
    if (Number.isFinite(id) && code) customFmts.set(id, code);
  }

  let cellXfsBody = '';
  iterateTagElements(xml, ['cellxfs'], false, (_tag, _attrs, body) => {
    cellXfsBody = body;
    return false;
  });
  if (!cellXfsBody) return [];

  const flags: boolean[] = [];
  const xfRegex = /<xf\b[^>]*>/gi;
  let xm: RegExpExecArray | null;
  while ((xm = xfRegex.exec(cellXfsBody)) !== null) {
    const numFmtId = Number(extractAttr(xm[0], 'numFmtId') || '0');
    flags.push(isDateNumberFormat(numFmtId, customFmts.get(numFmtId)));
  }
  return flags;
}

function parseWorksheetXml(
  xml: string,
  sharedStrings: string[],
  dateXfFlags: boolean[],
  date1904: boolean
): string[][] {
  const grid: string[][] = [];

  iterateTagElements(xml, ['row'], false, (_rTag, _rAttrs, rowContent) => {
    if (grid.length >= MAX_EXCEL_ROWS) return false;
    const rowArr: string[] = [];
    let autoCol = 0;

    iterateTagElements(rowContent, ['c'], false, (_cTag, attrs, body) => {
      const ref = extractAttr(attrs, 'r');
      const colMatch = /^([A-Za-z]+)/.exec(ref);
      const colIdx = colMatch ? colLettersToIndex(colMatch[1]) : autoCol;
      autoCol = colIdx + 1;

      if (colIdx < 0 || colIdx >= MAX_EXCEL_COLS) return;

      const cellType = extractAttr(attrs, 't');
      const styleIdx = Number(extractAttr(attrs, 's') || '-1');
      let value = '';

      if (cellType === 'inlineStr') {
        iterateTagElements(body, ['t'], false, (_tTag, _tAttrs, tBody) => {
          value += decodeXmlEntities(tBody);
        });
      } else {
        let rawVal = '';
        iterateTagElements(body, ['v'], false, (_vTag, _vAttrs, vBody) => {
          rawVal = decodeXmlEntities(vBody);
          return false;
        });
        if (cellType === 's') {
          const sIdx = Number(rawVal);
          value =
            Number.isInteger(sIdx) && sIdx >= 0 && sIdx < sharedStrings.length
              ? sharedStrings[sIdx]
              : '';
        } else if (cellType === 'str' || cellType === 'e') {
          value = rawVal;
        } else if (cellType === 'b') {
          value = rawVal === '1' ? 'TRUE' : 'FALSE';
        } else if (rawVal !== '') {
          const num = Number(rawVal);
          const isDate = styleIdx >= 0 && styleIdx < dateXfFlags.length && dateXfFlags[styleIdx];
          value = Number.isFinite(num)
            ? formatExcelNumber(num, isDate, date1904)
            : rawVal;
        }
      }

      while (rowArr.length <= colIdx) rowArr.push('');
      rowArr[colIdx] = value;
    });

    if (rowArr.some((c) => c.trim().length > 0)) {
      grid.push(rowArr);
    }
  });

  return grid;
}

export function parseXlsxBuffer(
  buffer: Buffer,
  requestedSheet?: string
): ParsedExcelWorkbook {
  const entries = readZipEntries(buffer);
  const workbookBuf = entries.get('xl/workbook.xml');
  if (!workbookBuf) {
    throw new Error('Invalid .xlsx workbook (missing xl/workbook.xml).');
  }
  const workbookXml = workbookBuf.toString('utf8');
  const date1904 = /\bdate1904\s*=\s*"(?:1|true)"/i.test(workbookXml);

  // Map relationship IDs -> worksheet file paths
  const relsXml = entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';
  const relTargets = new Map<string, string>();
  const relRegex = /<Relationship\b[^>]*>/gi;
  let rlm: RegExpExecArray | null;
  while ((rlm = relRegex.exec(relsXml)) !== null) {
    const id = extractAttr(rlm[0], 'Id');
    const target = extractAttr(rlm[0], 'Target');
    if (id && target) {
      const normalized = target.startsWith('/')
        ? target.slice(1)
        : target.startsWith('xl/')
          ? target
          : `xl/${target.replace(/^\.\//, '')}`;
      relTargets.set(id, normalized);
    }
  }

  const sheets: Array<{ name: string; path: string }> = [];
  const sheetRegex = /<sheet\b[^>]*>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = sheetRegex.exec(workbookXml)) !== null) {
    const name = extractAttr(sm[0], 'name');
    const rId = extractAttr(sm[0], 'r:id') || extractAttr(sm[0], 'id');
    const targetPath = relTargets.get(rId) ?? `xl/worksheets/sheet${sheets.length + 1}.xml`;
    if (name) sheets.push({ name, path: targetPath });
  }

  if (sheets.length === 0) {
    throw new Error('Excel workbook contains no worksheets.');
  }

  const sharedStringsXml = entries.get('xl/sharedStrings.xml')?.toString('utf8') ?? '';
  const sharedStrings = sharedStringsXml ? parseSharedStringsXml(sharedStringsXml) : [];

  const stylesXml = entries.get('xl/styles.xml')?.toString('utf8') ?? '';
  const dateXfFlags = stylesXml ? parseStylesDateFlags(stylesXml) : [];

  const readSheet = (s: { name: string; path: string }): string[][] => {
    const wsBuf = entries.get(s.path);
    if (!wsBuf) return [];
    return parseWorksheetXml(wsBuf.toString('utf8'), sharedStrings, dateXfFlags, date1904);
  };

  let chosen = requestedSheet
    ? sheets.find((s) => s.name === requestedSheet) ?? sheets[0]
    : sheets[0];
  let grid = readSheet(chosen);

  if (!requestedSheet && grid.length === 0) {
    for (const candidate of sheets) {
      const candidateGrid = readSheet(candidate);
      if (candidateGrid.length > 0) {
        chosen = candidate;
        grid = candidateGrid;
        break;
      }
    }
  }

  return {
    sheetNames: sheets.map((s) => s.name),
    activeSheet: chosen.name,
    grid,
  };
}

// ============================================================================
// 2. Excel 2003 XML SpreadsheetML (.xls) Parser
// ============================================================================

export function parseSpreadsheetMlXml(
  xml: string,
  requestedSheet?: string
): ParsedExcelWorkbook {
  const sheets: Array<{ name: string; grid: string[][] }> = [];

  iterateTagElements(xml, ['worksheet'], true, (_wTag, wAttrs, body) => {
    const name = extractAttr(wAttrs, 'ss:Name') || extractAttr(wAttrs, 'Name') || `Sheet${sheets.length + 1}`;
    const grid: string[][] = [];

    iterateTagElements(body, ['row'], true, (_rTag, _rAttrs, rBody) => {
      if (grid.length >= MAX_EXCEL_ROWS) return false;
      const rowCells: string[] = [];
      let colIdx = 0;

      iterateTagElements(rBody, ['cell'], true, (_cTag, cAttrs, cBody) => {
        const idxAttr = extractAttr(cAttrs, 'ss:Index') || extractAttr(cAttrs, 'Index');
        if (idxAttr) {
          const parsedIdx = Number(idxAttr) - 1;
          if (parsedIdx >= 0 && parsedIdx < MAX_EXCEL_COLS) colIdx = parsedIdx;
        }
        let text = '';
        iterateTagElements(cBody, ['data'], true, (_dTag, _dAttrs, dBody) => {
          text = decodeXmlEntities(dBody).trim();
          return false;
        });
        while (rowCells.length <= colIdx) rowCells.push('');
        rowCells[colIdx] = text;
        colIdx += 1;
      });

      if (rowCells.some((c) => c.length > 0)) {
        grid.push(rowCells);
      }
    });

    sheets.push({ name, grid });
  });

  if (sheets.length === 0) {
    throw new Error('Spreadsheet XML contains no worksheets.');
  }

  const chosen =
    (requestedSheet ? sheets.find((s) => s.name === requestedSheet) : sheets.find((s) => s.grid.length > 0)) ??
    sheets[0];

  return {
    sheetNames: sheets.map((s) => s.name),
    activeSheet: chosen.name,
    grid: chosen.grid,
  };
}

// ============================================================================
// 3. Legacy Binary .xls (OLE2 Compound File Binary + BIFF8) Parser
// ============================================================================

const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;

function extractOle2WorkbookStream(buf: Buffer): Buffer {
  if (buf.length < 512) {
    throw new Error('Invalid .xls file (too short).');
  }

  const sectorShift = buf.readUInt16LE(30);
  const miniSectorShift = buf.readUInt16LE(32);
  if (sectorShift !== 9 && sectorShift !== 12) {
    throw new Error('Unsupported OLE2 sector size in .xls file.');
  }

  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << (miniSectorShift || 6);
  const numFatSectors = buf.readUInt32LE(44);
  const firstDirSector = buf.readUInt32LE(48);
  const miniStreamCutoff = buf.readUInt32LE(56) || 4096;
  const firstMiniFatSector = buf.readUInt32LE(60);
  const firstDifatSector = buf.readUInt32LE(68);
  const numDifatSectors = buf.readUInt32LE(72);

  const getSectorSlice = (secId: number): Buffer => {
    const start = (secId + 1) * sectorSize;
    if (start < 0 || start + sectorSize > buf.length) {
      return Buffer.alloc(sectorSize);
    }
    return buf.subarray(start, start + sectorSize);
  };

  // Collect FAT sector IDs from header DIFAT (109 entries at offset 76) + extra DIFAT chain
  const fatSectorIds: number[] = [];
  for (let i = 0; i < 109 && fatSectorIds.length < numFatSectors; i++) {
    const id = buf.readUInt32LE(76 + i * 4);
    if (id !== FREESECT && id !== ENDOFCHAIN) fatSectorIds.push(id);
  }

  let difatSec = firstDifatSector;
  const seenDifat = new Set<number>();
  for (let d = 0; d < numDifatSectors && difatSec !== ENDOFCHAIN && difatSec !== FREESECT; d++) {
    if (seenDifat.has(difatSec)) break;
    seenDifat.add(difatSec);
    const slice = getSectorSlice(difatSec);
    const entriesPerSec = sectorSize / 4 - 1;
    for (let i = 0; i < entriesPerSec && fatSectorIds.length < numFatSectors; i++) {
      const id = slice.readUInt32LE(i * 4);
      if (id !== FREESECT && id !== ENDOFCHAIN) fatSectorIds.push(id);
    }
    difatSec = slice.readUInt32LE(entriesPerSec * 4);
  }

  // Build flat FAT table
  const fatEntriesPerSec = sectorSize / 4;
  const fat = new Uint32Array(fatSectorIds.length * fatEntriesPerSec);
  for (let i = 0; i < fatSectorIds.length; i++) {
    const slice = getSectorSlice(fatSectorIds[i]);
    for (let j = 0; j < fatEntriesPerSec; j++) {
      fat[i * fatEntriesPerSec + j] = slice.readUInt32LE(j * 4);
    }
  }

  const readChain = (startSector: number, maxBytes?: number): Buffer => {
    const chunks: Buffer[] = [];
    let cur = startSector;
    let total = 0;
    const visited = new Set<number>();
    while (cur !== ENDOFCHAIN && cur !== FREESECT && cur < fat.length && !visited.has(cur)) {
      visited.add(cur);
      const slice = getSectorSlice(cur);
      chunks.push(slice);
      total += slice.length;
      if (maxBytes !== undefined && total >= maxBytes) break;
      cur = fat[cur];
    }
    const merged = Buffer.concat(chunks);
    return maxBytes !== undefined ? merged.subarray(0, maxBytes) : merged;
  };

  // Read Directory Stream (128 bytes per entry)
  const dirBuf = readChain(firstDirSector);
  let rootStartSector = ENDOFCHAIN;
  let rootSize = 0;
  let wbEntry: { startSector: number; size: number } | null = null;

  for (let off = 0; off + 128 <= dirBuf.length; off += 128) {
    const objType = dirBuf[off + 66];
    const nameLen = dirBuf.readUInt16LE(off + 64);
    if (objType === 0 || nameLen < 2 || nameLen > 64) continue;

    const entryName = dirBuf
      .subarray(off, off + nameLen - 2)
      .toString('utf16le')
      .trim();
    const startSec = dirBuf.readUInt32LE(off + 116);
    const size = dirBuf.readUInt32LE(off + 120);

    if (objType === 5) {
      rootStartSector = startSec;
      rootSize = size;
    } else if (
      objType === 2 &&
      (entryName.toLowerCase() === 'workbook' || entryName.toLowerCase() === 'book')
    ) {
      wbEntry = { startSector: startSec, size };
    }
  }

  if (!wbEntry) {
    throw new Error('Could not locate Excel Workbook stream inside .xls file.');
  }

  if (wbEntry.size < miniStreamCutoff && rootStartSector !== ENDOFCHAIN && firstMiniFatSector !== ENDOFCHAIN) {
    const miniStream = readChain(rootStartSector, rootSize);
    const miniFatBuf = readChain(firstMiniFatSector);
    const miniFat = new Uint32Array(Math.floor(miniFatBuf.length / 4));
    for (let i = 0; i < miniFat.length; i++) {
      miniFat[i] = miniFatBuf.readUInt32LE(i * 4);
    }

    const chunks: Buffer[] = [];
    let cur = wbEntry.startSector;
    let total = 0;
    const visited = new Set<number>();
    while (cur !== ENDOFCHAIN && cur !== FREESECT && cur < miniFat.length && !visited.has(cur)) {
      visited.add(cur);
      const start = cur * miniSectorSize;
      if (start + miniSectorSize <= miniStream.length) {
        chunks.push(miniStream.subarray(start, start + miniSectorSize));
        total += miniSectorSize;
        if (total >= wbEntry.size) break;
      }
      cur = miniFat[cur];
    }
    return Buffer.concat(chunks).subarray(0, wbEntry.size);
  }

  return readChain(wbEntry.startSector, wbEntry.size);
}

function decodeRkValue(rk: number): number {
  const div100 = (rk & 0x01) !== 0;
  const isInt = (rk & 0x02) !== 0;
  let val: number;
  if (isInt) {
    val = rk >> 2; // Signed 30-bit integer
  } else {
    const tmp = Buffer.alloc(8);
    tmp.writeUInt32LE((rk & 0xfffffffc) >>> 0, 4);
    val = tmp.readDoubleLE(0);
  }
  return div100 ? val / 100 : val;
}

interface BiffRecord {
  opcode: number;
  data: Buffer;
  continues: Buffer[];
}

function readBiffString(buf: Buffer, offset: number, charCount: number): { str: string; nextOffset: number } {
  if (offset >= buf.length) return { str: '', nextOffset: offset };
  const flags = buf[offset];
  let pos = offset + 1;
  const isUtf16 = (flags & 0x01) !== 0;
  const hasExt = (flags & 0x04) !== 0;
  const hasRich = (flags & 0x08) !== 0;

  let richRuns = 0;
  let extSize = 0;
  if (hasRich && pos + 2 <= buf.length) {
    richRuns = buf.readUInt16LE(pos);
    pos += 2;
  }
  if (hasExt && pos + 4 <= buf.length) {
    extSize = buf.readUInt32LE(pos);
    pos += 4;
  }

  const byteLen = isUtf16 ? charCount * 2 : charCount;
  const end = Math.min(buf.length, pos + byteLen);
  const str = isUtf16
    ? buf.subarray(pos, end).toString('utf16le')
    : buf.subarray(pos, end).toString('latin1');
  pos = end + richRuns * 4 + extSize;

  return { str, nextOffset: pos };
}

function parseSstRecord(rec: BiffRecord): string[] {
  const chunks = [rec.data, ...rec.continues];
  if (chunks[0].length < 8) return [];
  const uniqueCount = Math.min(chunks[0].readUInt32LE(4), 200_000);

  let chunkIdx = 0;
  let pos = 8;

  const ensureBytes = (n: number): boolean => {
    while (chunkIdx < chunks.length && pos >= chunks[chunkIdx].length) {
      chunkIdx += 1;
      pos = 0;
    }
    return chunkIdx < chunks.length && pos + n <= chunks[chunkIdx].length;
  };

  const readU8 = (): number => {
    if (!ensureBytes(1)) return 0;
    return chunks[chunkIdx][pos++];
  };

  const readU16 = (): number => {
    if (!ensureBytes(2)) return 0;
    const v = chunks[chunkIdx].readUInt16LE(pos);
    pos += 2;
    return v;
  };

  const readU32 = (): number => {
    if (!ensureBytes(4)) return 0;
    const v = chunks[chunkIdx].readUInt32LE(pos);
    pos += 4;
    return v;
  };

  const skipBytes = (count: number) => {
    let rem = count;
    while (rem > 0 && chunkIdx < chunks.length) {
      const avail = chunks[chunkIdx].length - pos;
      if (rem <= avail) {
        pos += rem;
        rem = 0;
      } else {
        rem -= avail;
        chunkIdx += 1;
        pos = 0;
      }
    }
  };

  const strings: string[] = [];
  for (let i = 0; i < uniqueCount; i++) {
    if (!ensureBytes(3)) break;
    const charCount = readU16();
    let flags = readU8();
    let isUtf16 = (flags & 0x01) !== 0;
    const hasExt = (flags & 0x04) !== 0;
    const hasRich = (flags & 0x08) !== 0;

    const richRuns = hasRich ? readU16() : 0;
    const extSize = hasExt ? readU32() : 0;

    let charsRemaining = charCount;
    let out = '';

    while (charsRemaining > 0 && chunkIdx < chunks.length) {
      if (pos >= chunks[chunkIdx].length) {
        chunkIdx += 1;
        pos = 0;
        if (chunkIdx >= chunks.length) break;
        // CONTINUE record starts with a 1-byte encoding flag for continued characters
        flags = chunks[chunkIdx][pos++];
        isUtf16 = (flags & 0x01) !== 0;
      }
      const bytesPerChar = isUtf16 ? 2 : 1;
      const availChars = Math.floor((chunks[chunkIdx].length - pos) / bytesPerChar);
      const takeChars = Math.min(charsRemaining, availChars);
      if (takeChars <= 0) {
        chunkIdx += 1;
        pos = 0;
        continue;
      }
      const slice = chunks[chunkIdx].subarray(pos, pos + takeChars * bytesPerChar);
      out += isUtf16 ? slice.toString('utf16le') : slice.toString('latin1');
      pos += takeChars * bytesPerChar;
      charsRemaining -= takeChars;
    }

    if (richRuns > 0) skipBytes(richRuns * 4);
    if (extSize > 0) skipBytes(extSize);

    strings.push(out);
  }

  return strings;
}

export function parseBiff8XlsBuffer(
  buffer: Buffer,
  requestedSheet?: string
): ParsedExcelWorkbook {
  const stream = extractOle2WorkbookStream(buffer);

  // Collect BIFF records along with their byte offsets
  const readRecordsAt = (startPos: number): BiffRecord[] => {
    const records: BiffRecord[] = [];
    let pos = startPos;
    while (pos + 4 <= stream.length) {
      const opcode = stream.readUInt16LE(pos);
      const len = stream.readUInt16LE(pos + 2);
      pos += 4;
      if (pos + len > stream.length) break;
      const data = stream.subarray(pos, pos + len);
      pos += len;

      if (opcode === 0x003c && records.length > 0) {
        // CONTINUE record attaches to preceding record
        records[records.length - 1].continues.push(data);
      } else {
        records.push({ opcode, data, continues: [] });
        if (opcode === 0x000a) break; // EOF of current substream
      }
    }
    return records;
  };

  // Parse Workbook Globals substream
  const globalRecords = readRecordsAt(0);
  let date1904 = false;
  let sst: string[] = [];
  const customFormats = new Map<number, string>();
  const xfIsDate: boolean[] = [];
  const sheets: Array<{ name: string; offset: number }> = [];

  for (const rec of globalRecords) {
    if (rec.opcode === 0x0022 && rec.data.length >= 2) {
      // DATEMODE
      date1904 = rec.data.readUInt16LE(0) === 1;
    } else if (rec.opcode === 0x041e && rec.data.length >= 5) {
      // FORMAT
      const fmtId = rec.data.readUInt16LE(0);
      const charCount = rec.data.readUInt16LE(2);
      const { str } = readBiffString(rec.data, 4, charCount);
      customFormats.set(fmtId, str);
    } else if (rec.opcode === 0x00e0 && rec.data.length >= 4) {
      // XF
      const numFmtId = rec.data.readUInt16LE(2);
      xfIsDate.push(isDateNumberFormat(numFmtId, customFormats.get(numFmtId)));
    } else if (rec.opcode === 0x00fc) {
      // SST
      sst = parseSstRecord(rec);
    } else if (rec.opcode === 0x0085 && rec.data.length >= 8) {
      // BOUNDSHEET
      const offset = rec.data.readUInt32LE(0);
      const sheetType = rec.data[5]; // 0x00 = worksheet
      const charCount = rec.data[6];
      const { str: name } = readBiffString(rec.data, 7, charCount);
      if (sheetType === 0 && offset < stream.length) {
        sheets.push({ name: name || `Sheet${sheets.length + 1}`, offset });
      }
    }
  }

  if (sheets.length === 0) {
    throw new Error('Could not find any worksheets inside this .xls file.');
  }

  const parseSheetAt = (sheetOffset: number): string[][] => {
    const recs = readRecordsAt(sheetOffset);
    const rowMap = new Map<number, Map<number, string>>();
    let pendingFormulaCell: { row: number; col: number } | null = null;

    const setCell = (r: number, c: number, val: string) => {
      if (r < 0 || r >= MAX_EXCEL_ROWS || c < 0 || c >= MAX_EXCEL_COLS) return;
      let cols = rowMap.get(r);
      if (!cols) {
        cols = new Map();
        rowMap.set(r, cols);
      }
      cols.set(c, val);
    };

    for (const rec of recs) {
      const d = rec.data;
      if (rec.opcode === 0x00fd && d.length >= 10) {
        // LABELSST
        const r = d.readUInt16LE(0);
        const c = d.readUInt16LE(2);
        const sstIdx = d.readUInt32LE(6);
        setCell(r, c, sstIdx < sst.length ? sst[sstIdx] : '');
        pendingFormulaCell = null;
      } else if ((rec.opcode === 0x0204 || rec.opcode === 0x00d6) && d.length >= 8) {
        // LABEL / RSTRING
        const r = d.readUInt16LE(0);
        const c = d.readUInt16LE(2);
        const charCount = d.readUInt16LE(6);
        const { str } = readBiffString(d, 8, charCount);
        setCell(r, c, str);
        pendingFormulaCell = null;
      } else if (rec.opcode === 0x0203 && d.length >= 14) {
        // NUMBER
        const r = d.readUInt16LE(0);
        const c = d.readUInt16LE(2);
        const xf = d.readUInt16LE(4);
        const val = d.readDoubleLE(6);
        const isDate = xf < xfIsDate.length && xfIsDate[xf];
        setCell(r, c, formatExcelNumber(val, isDate, date1904));
        pendingFormulaCell = null;
      } else if (rec.opcode === 0x027e && d.length >= 10) {
        // RK
        const r = d.readUInt16LE(0);
        const c = d.readUInt16LE(2);
        const xf = d.readUInt16LE(4);
        const rk = d.readInt32LE(6);
        const isDate = xf < xfIsDate.length && xfIsDate[xf];
        setCell(r, c, formatExcelNumber(decodeRkValue(rk), isDate, date1904));
        pendingFormulaCell = null;
      } else if (rec.opcode === 0x00bd && d.length >= 10) {
        // MULRK
        const r = d.readUInt16LE(0);
        const firstCol = d.readUInt16LE(2);
        const lastCol = d.readUInt16LE(d.length - 2);
        let pos = 4;
        for (let c = firstCol; c <= lastCol && pos + 6 <= d.length - 2; c++) {
          const xf = d.readUInt16LE(pos);
          const rk = d.readInt32LE(pos + 2);
          const isDate = xf < xfIsDate.length && xfIsDate[xf];
          setCell(r, c, formatExcelNumber(decodeRkValue(rk), isDate, date1904));
          pos += 6;
        }
        pendingFormulaCell = null;
      } else if (rec.opcode === 0x0006 && d.length >= 14) {
        // FORMULA (cached result)
        const r = d.readUInt16LE(0);
        const c = d.readUInt16LE(2);
        const xf = d.readUInt16LE(4);
        const byte6 = d[12];
        const byte7 = d[13];
        if (byte6 === 0xff && byte7 === 0xff) {
          const kind = d[6];
          if (kind === 0) {
            // Cached string follows in next STRING (0x0207) record
            pendingFormulaCell = { row: r, col: c };
          } else if (kind === 1) {
            setCell(r, c, d[8] ? 'TRUE' : 'FALSE');
            pendingFormulaCell = null;
          } else {
            pendingFormulaCell = null;
          }
        } else {
          const val = d.readDoubleLE(6);
          const isDate = xf < xfIsDate.length && xfIsDate[xf];
          setCell(r, c, formatExcelNumber(val, isDate, date1904));
          pendingFormulaCell = null;
        }
      } else if (rec.opcode === 0x0207 && pendingFormulaCell && d.length >= 3) {
        // STRING cached result for FORMULA
        const charCount = d.readUInt16LE(0);
        const { str } = readBiffString(d, 2, charCount);
        setCell(pendingFormulaCell.row, pendingFormulaCell.col, str);
        pendingFormulaCell = null;
      } else if (rec.opcode === 0x0205 && d.length >= 8) {
        // BOOLERR
        const r = d.readUInt16LE(0);
        const c = d.readUInt16LE(2);
        const isErr = d[7] === 1;
        if (!isErr) setCell(r, c, d[6] ? 'TRUE' : 'FALSE');
        pendingFormulaCell = null;
      }
    }

    const sortedRows = Array.from(rowMap.keys()).sort((a, b) => a - b);
    const grid: string[][] = [];
    for (const rIdx of sortedRows) {
      const cols = rowMap.get(rIdx)!;
      const maxCol = Math.max(...Array.from(cols.keys()));
      const rowArr = new Array<string>(maxCol + 1).fill('');
      for (const [cIdx, val] of cols.entries()) {
        rowArr[cIdx] = val;
      }
      if (rowArr.some((cell) => cell.trim().length > 0)) {
        grid.push(rowArr);
      }
    }
    return grid;
  };

  let chosen = requestedSheet
    ? sheets.find((s) => s.name === requestedSheet) ?? sheets[0]
    : sheets[0];
  let grid = parseSheetAt(chosen.offset);

  if (!requestedSheet && grid.length === 0) {
    for (const candidate of sheets) {
      const g = parseSheetAt(candidate.offset);
      if (g.length > 0) {
        chosen = candidate;
        grid = g;
        break;
      }
    }
  }

  return {
    sheetNames: sheets.map((s) => s.name),
    activeSheet: chosen.name,
    grid,
  };
}
