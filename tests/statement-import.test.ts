import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import { createApp } from '../server/app.js';
import { createTestDb, type TestDbHandle } from './helpers/createTestDb.js';

let handle: TestDbHandle;
let server: Server;
let baseUrl: string;
let cookie = '';
let accountId = '';

function extractCookie(res: Response): string {
  const raw = res.headers.get('set-cookie') ?? '';
  return raw.split(';')[0] ?? '';
}

async function reqJson<T>(
  urlPath: string,
  opts?: { method?: string; body?: unknown; authCookie?: string }
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: opts?.method ?? 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(opts?.authCookie ? { Cookie: opts.authCookie } : {}),
    },
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

/**
 * Minimal standard ZIP builder (DEFLATE) to construct genuine .xlsx workbooks in tests
 * without pulling in vulnerable third-party Excel libraries.
 */
function buildZip(files: Array<{ name: string; content: string }>): Buffer {
  const localChunks: Buffer[] = [];
  const cdChunks: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const rawBuf = Buffer.from(f.content, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(compBuf.length, 18);
    local.writeUInt32LE(rawBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);

    localChunks.push(local, nameBuf, compBuf);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(compBuf.length, 20);
    cd.writeUInt32LE(rawBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);

    cdChunks.push(cd, nameBuf);
    offset += local.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

function buildTestXlsxBuffer(sheets: Array<{ name: string; rows: string[][] }>): Buffer {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const colName = (idx: number) => String.fromCharCode(65 + idx);

  const files: Array<{ name: string; content: string }> = [
    {
      name: 'xl/workbook.xml',
      content: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
        .map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join('')}</sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
        .map(
          (_s, i) =>
            `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
        )
        .join('')}</Relationships>`,
    },
  ];

  sheets.forEach((s, i) => {
    const rowsXml = s.rows
      .map(
        (r, rIdx) =>
          `<row r="${rIdx + 1}">${r
            .map(
              (cell, cIdx) =>
                `<c r="${colName(cIdx)}${rIdx + 1}" t="inlineStr"><is><t>${esc(cell)}</t></is></c>`
            )
            .join('')}</row>`
      )
      .join('');
    files.push({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      content: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`,
    });
  });

  return buildZip(files);
}

/**
 * Builds a genuine OLE2 Compound File Binary + BIFF8 legacy .xls workbook in memory.
 */
function buildTestBiff8XlsBuffer(sheetName: string, rows: string[][]): Buffer {
  const biffRec = (opcode: number, payload: Buffer): Buffer => {
    const hdr = Buffer.alloc(4);
    hdr.writeUInt16LE(opcode, 0);
    hdr.writeUInt16LE(payload.length, 2);
    return Buffer.concat([hdr, payload]);
  };

  // Build SST (Shared String Table)
  const sstList: string[] = [];
  const sstIndex = new Map<string, number>();
  const intern = (s: string): number => {
    const existing = sstIndex.get(s);
    if (existing !== undefined) return existing;
    const idx = sstList.length;
    sstList.push(s);
    sstIndex.set(s, idx);
    return idx;
  };
  for (const r of rows) {
    for (const c of r) {
      if (c) intern(c);
    }
  }

  const sstParts: Buffer[] = [Buffer.alloc(8)];
  sstParts[0].writeUInt32LE(sstList.length, 0);
  sstParts[0].writeUInt32LE(sstList.length, 4);
  for (const str of sstList) {
    const strBytes = Buffer.from(str, 'latin1');
    const hdr = Buffer.alloc(3);
    hdr.writeUInt16LE(str.length, 0);
    hdr[2] = 0; // compressed latin1
    sstParts.push(hdr, strBytes);
  }
  const sstRec = biffRec(0x00fc, Buffer.concat(sstParts));

  // BOF (Workbook globals)
  const bofGlobal = Buffer.alloc(16);
  bofGlobal.writeUInt16LE(0x0600, 0);
  bofGlobal.writeUInt16LE(0x0005, 2);

  // Placeholder BOUNDSHEET (offset filled once global length is known)
  const nameBytes = Buffer.from(sheetName, 'latin1');
  const bsPayload = Buffer.alloc(8 + nameBytes.length);
  bsPayload[6] = sheetName.length;
  bsPayload[7] = 0;
  nameBytes.copy(bsPayload, 8);

  const eofRec = biffRec(0x000a, Buffer.alloc(0));

  const bofGlobalRec = biffRec(0x0809, bofGlobal);
  const bsRecTemp = biffRec(0x0085, bsPayload);
  const sheetOffset = bofGlobalRec.length + bsRecTemp.length + sstRec.length + eofRec.length;
  bsPayload.writeUInt32LE(sheetOffset, 0);
  const bsRec = biffRec(0x0085, bsPayload);

  // Sheet substream
  const bofSheet = Buffer.alloc(16);
  bofSheet.writeUInt16LE(0x0600, 0);
  bofSheet.writeUInt16LE(0x0010, 2);
  const sheetParts: Buffer[] = [biffRec(0x0809, bofSheet)];

  rows.forEach((r, rIdx) => {
    r.forEach((cell, cIdx) => {
      if (!cell) return;
      const p = Buffer.alloc(10);
      p.writeUInt16LE(rIdx, 0);
      p.writeUInt16LE(cIdx, 2);
      p.writeUInt16LE(0, 4); // xf
      p.writeUInt32LE(intern(cell), 6);
      sheetParts.push(biffRec(0x00fd, p));
    });
  });
  sheetParts.push(eofRec);

  const wbStream = Buffer.concat([bofGlobalRec, bsRec, sstRec, eofRec, ...sheetParts]);

  // Wrap BIFF8 stream inside an OLE2 Compound File Binary container (>= 4096 bytes for regular FAT)
  const sectorSize = 512;
  const paddedWbSize = Math.max(4096, Math.ceil(wbStream.length / sectorSize) * sectorSize);
  const wbSectors = paddedWbSize / sectorSize;
  const wbPadded = Buffer.alloc(paddedWbSize);
  wbStream.copy(wbPadded, 0);

  // Layout: Header(512) | Sector 0 = FAT | Sector 1 = Directory | Sectors 2..(2+wbSectors-1) = Workbook
  const fatSector = Buffer.alloc(sectorSize, 0xff);
  fatSector.writeUInt32LE(0xfffffffd, 0); // Sector 0 = FATSECT
  fatSector.writeUInt32LE(0xfffffffe, 4); // Sector 1 = Directory ENDOFCHAIN
  for (let i = 0; i < wbSectors; i++) {
    const secId = 2 + i;
    fatSector.writeUInt32LE(i === wbSectors - 1 ? 0xfffffffe : secId + 1, secId * 4);
  }

  const dirSector = Buffer.alloc(sectorSize);
  // Entry 0: Root Entry
  const rootName = Buffer.from('Root Entry\0', 'utf16le');
  rootName.copy(dirSector, 0);
  dirSector.writeUInt16LE(rootName.length, 64);
  dirSector[66] = 5; // Root Storage
  dirSector.writeUInt32LE(0xffffffff, 68);
  dirSector.writeUInt32LE(0xffffffff, 72);
  dirSector.writeUInt32LE(1, 76); // child = Entry 1
  dirSector.writeUInt32LE(0xfffffffe, 116);

  // Entry 1: Workbook
  const wbName = Buffer.from('Workbook\0', 'utf16le');
  wbName.copy(dirSector, 128);
  dirSector.writeUInt16LE(wbName.length, 128 + 64);
  dirSector[128 + 66] = 2; // Stream
  dirSector.writeUInt32LE(0xffffffff, 128 + 68);
  dirSector.writeUInt32LE(0xffffffff, 128 + 72);
  dirSector.writeUInt32LE(0xffffffff, 128 + 76);
  dirSector.writeUInt32LE(2, 128 + 116); // start sector = 2
  dirSector.writeUInt32LE(wbStream.length, 128 + 120);

  const header = Buffer.alloc(sectorSize, 0xff);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
  header.fill(0, 8, 76);
  header.writeUInt16LE(0x003e, 24); // minor version
  header.writeUInt16LE(0x0003, 26); // major version 3
  header.writeUInt16LE(0xfffe, 28); // little-endian
  header.writeUInt16LE(9, 30); // 512-byte sectors
  header.writeUInt16LE(6, 32); // 64-byte mini sectors
  header.writeUInt32LE(1, 44); // 1 FAT sector
  header.writeUInt32LE(1, 48); // first directory sector = 1
  header.writeUInt32LE(4096, 56); // mini stream cutoff
  header.writeUInt32LE(0xfffffffe, 60); // no miniFAT
  header.writeUInt32LE(0xfffffffe, 68); // no DIFAT chain
  header.writeUInt32LE(0, 76); // DIFAT[0] = FAT sector 0

  return Buffer.concat([header, fatSector, dirSector, wbPadded]);
}

/**
 * Builds a minimal valid multi-page text PDF in memory for deterministic PDF parsing tests.
 */
function buildMultiPagePdfBuffer(
  pages: Array<Array<{ y: number; cols: Array<{ x: number; text: string }> }>>
): Buffer {
  const safePages = pages.length > 0 ? pages : [[]];
  const pageCount = safePages.length;
  // Obj 1 = Catalog, Obj 2 = Pages, Obj 3 = Font
  // For each page i (0..N-1): Page obj = 4 + i*2, Content obj = 5 + i*2
  const pageObjNums = safePages.map((_p, i) => 4 + i * 2);
  const objs: string[] = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    `2 0 obj << /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageCount} >> endobj`,
    '3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
  ];

  safePages.forEach((lines, i) => {
    const pageObjNum = 4 + i * 2;
    const contentObjNum = 5 + i * 2;
    const streamParts: string[] = ['BT', '/F1 9 Tf'];
    for (const line of lines) {
      for (const col of line.cols) {
        const escaped = col.text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
        streamParts.push(`1 0 0 1 ${col.x} ${line.y} Tm (${escaped}) Tj`);
      }
    }
    streamParts.push('ET');
    const streamBody = streamParts.join('\n');

    objs.push(
      `${pageObjNum} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentObjNum} 0 R /Resources << /Font << /F1 3 0 R >> >> >> endobj`
    );
    objs.push(
      `${contentObjNum} 0 obj << /Length ${Buffer.byteLength(streamBody, 'utf8')} >> stream\n${streamBody}\nendstream endobj`
    );
  });

  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(out, 'utf8'));
    out += `${obj}\n`;
  }
  const xrefPos = Buffer.byteLength(out, 'utf8');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
  return Buffer.from(out, 'utf8');
}

function buildTestPdfBuffer(lines: Array<{ y: number; cols: Array<{ x: number; text: string }> }>): Buffer {
  return buildMultiPagePdfBuffer([lines]);
}

beforeAll(async () => {
  handle = await createTestDb();
  const app = createApp(handle.db, {
    rateLimits: {
      signup: { windowMs: 60_000, maxRequests: 100 },
      login: { windowMs: 60_000, maxRequests: 100 },
      resetPassword: { windowMs: 60_000, maxRequests: 100 },
    },
  });

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'importer',
      email: 'importer@example.com',
      password: 'StrongPassword123!',
      currency: 'NPR',
    }),
  });
  expect(signupRes.status).toBe(201);
  cookie = extractCookie(signupRes);

  const acc = await reqJson<{ id: string }>('/api/accounts', {
    method: 'POST',
    authCookie: cookie,
    body: { name: 'Nabil Bank', type: 'bank', currency: 'NPR', initial_balance_minor: 5_000_000 },
  });
  expect(acc.status).toBe(201);
  accountId = acc.data.id;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await handle.cleanup();
});

describe('Excel (.xls / .xlsx) and PDF Statement Import Parsing', () => {
  it('blocks unauthenticated access and rejects spoofed binaries', async () => {
    const unauth = await reqJson('/api/imports/parse-file', {
      method: 'POST',
      body: { filename: 'stmt.pdf', data_base64: Buffer.from('%PDF-1.4').toString('base64') },
    });
    expect(unauth.status).toBe(401);

    const spoofed = await reqJson<{ error: string }>('/api/imports/parse-file', {
      method: 'POST',
      authCookie: cookie,
      body: {
        filename: 'fake.pdf',
        data_base64: Buffer.from('<script>alert(1)</script>').toString('base64'),
      },
    });
    expect(spoofed.status).toBe(400);
    expect(spoofed.data.error).toContain('Unsupported');
  });

  it('parses legacy binary .xls (OLE2 BIFF8) with top bank letterhead rows and flows into preview', async () => {
    const xlsBuf = buildTestBiff8XlsBuffer('Statement', [
      ['Nabil Bank Limited'],
      ['Account Statement - 0011223344'],
      [''],
      ['Txn Date', 'Particulars', 'Debit', 'Credit', 'Balance'],
      ['2026-12-18', 'WorldLink Communications', '1,450.00', '', '48,550.00'],
      ['2026-12-20', 'Acme Tech Payroll', '', '75,000.00', '1,23,550.00'],
    ]);

    expect(xlsBuf[0]).toBe(0xd0);
    expect(xlsBuf[1]).toBe(0xcf);

    const parsed = await reqJson<{
      file_type: string;
      headers: string[];
      rows: string[][];
      sheet_names: string[];
    }>('/api/imports/parse-file', {
      method: 'POST',
      authCookie: cookie,
      body: {
        filename: 'nabil-statement.xls',
        data_base64: xlsBuf.toString('base64'),
      },
    });

    expect(parsed.status).toBe(200);
    expect(parsed.data.file_type).toBe('xls');
    expect(parsed.data.headers).toEqual(['Txn Date', 'Particulars', 'Debit', 'Credit', 'Balance']);
    expect(parsed.data.rows).toHaveLength(2);

    const preview = await reqJson<{
      rows: Array<{ type: string; amount_minor: number; date: string; merchant: string }>;
    }>('/api/imports/preview', {
      method: 'POST',
      authCookie: cookie,
      body: {
        account_id: accountId,
        headers: parsed.data.headers,
        rows: parsed.data.rows,
        mapping: {
          dateColumn: 'Txn Date',
          merchantColumn: 'Particulars',
          amountMode: 'split',
          debitColumn: 'Debit',
          creditColumn: 'Credit',
          dateFormat: 'YYYY-MM-DD',
          signConvention: 'negative_expense',
        },
      },
    });
    expect(preview.status).toBe(200);
    expect(preview.data.rows[0]).toMatchObject({
      date: '2026-12-18',
      merchant: 'WorldLink Communications',
      type: 'expense',
      amount_minor: 145_000,
    });
    expect(preview.data.rows[1]).toMatchObject({
      date: '2026-12-20',
      merchant: 'Acme Tech Payroll',
      type: 'income',
      amount_minor: 7_500_000,
    });
  });

  it('parses HTML-table disguised .xls statements (common Nepali bank portal format)', async () => {
    const htmlXls = `
      <html><body>
        <table>
          <tr><td colspan="4">eSewa Statement</td></tr>
          <tr><th>Date</th><th>Description</th><th>Dr.</th><th>Cr.</th></tr>
          <tr><td>20-Dec-2026</td><td>Daraz Nepal</td><td>2,500.50</td><td></td></tr>
          <tr><td>21-Dec-2026</td><td>Cashback Reward</td><td></td><td>100.00</td></tr>
        </table>
      </body></html>
    `;

    const parsed = await reqJson<{
      file_type: string;
      headers: string[];
      rows: string[][];
    }>('/api/imports/parse-file', {
      method: 'POST',
      authCookie: cookie,
      body: {
        filename: 'esewa-export.xls',
        data_base64: Buffer.from(htmlXls, 'utf8').toString('base64'),
      },
    });

    expect(parsed.status).toBe(200);
    expect(parsed.data.file_type).toBe('xls');
    expect(parsed.data.headers).toEqual(['Date', 'Description', 'Dr.', 'Cr.']);
    expect(parsed.data.rows).toHaveLength(2);
    expect(parsed.data.rows[0][1]).toBe('Daraz Nepal');
  });

  it('parses multi-sheet .xlsx workbooks and allows switching active worksheet', async () => {
    const xlsxBuf = buildTestXlsxBuffer([
      { name: 'Cover', rows: [['Summary Only']] },
      {
        name: 'Transactions',
        rows: [
          ['Date', 'Merchant', 'Amount'],
          ['2026-12-22', 'Bhat-Bhateni', '-3250.75'],
        ],
      },
    ]);

    const parsed = await reqJson<{
      file_type: string;
      headers: string[];
      rows: string[][];
      sheet_names: string[];
      active_sheet: string;
    }>('/api/imports/parse-file', {
      method: 'POST',
      authCookie: cookie,
      body: {
        filename: 'statement.xlsx',
        data_base64: xlsxBuf.toString('base64'),
        sheet_name: 'Transactions',
      },
    });

    expect(parsed.status).toBe(200);
    expect(parsed.data.file_type).toBe('xlsx');
    expect(parsed.data.sheet_names).toEqual(['Cover', 'Transactions']);
    expect(parsed.data.active_sheet).toBe('Transactions');
    expect(parsed.data.rows).toHaveLength(1);
    expect(parsed.data.rows[0]).toEqual(['2026-12-22', 'Bhat-Bhateni', '-3250.75']);
  });

  it('extracts column-aligned transactions from a text-based PDF bank statement', async () => {
    const pdfBuf = buildTestPdfBuffer([
      { y: 740, cols: [{ x: 40, text: 'Global IME Bank Statement' }] },
      {
        y: 700,
        cols: [
          { x: 40, text: 'Date' },
          { x: 140, text: 'Description' },
          { x: 350, text: 'Debit' },
          { x: 430, text: 'Credit' },
          { x: 510, text: 'Balance' },
        ],
      },
      {
        y: 680,
        cols: [
          { x: 40, text: '2026-12-15' },
          { x: 140, text: 'Himalayan Java Coffee' },
          { x: 350, text: '650.00' },
          { x: 510, text: '49,350.00' },
        ],
      },
      {
        y: 660,
        cols: [
          { x: 40, text: '2026-12-19' },
          { x: 140, text: 'Freelance Client Deposit' },
          { x: 430, text: '25,000.00' },
          { x: 510, text: '74,350.00' },
        ],
      },
    ]);

    const parsed = await reqJson<{
      file_type: string;
      headers: string[];
      rows: string[][];
      page_count: number;
    }>('/api/imports/parse-file', {
      method: 'POST',
      authCookie: cookie,
      body: {
        filename: 'bank-statement.pdf',
        data_base64: pdfBuf.toString('base64'),
      },
    });

    expect(parsed.status).toBe(200);
    expect(parsed.data.file_type).toBe('pdf');
    expect(parsed.data.page_count).toBe(1);
    expect(parsed.data.headers).toEqual(['Date', 'Description', 'Debit', 'Credit', 'Balance']);
    expect(parsed.data.rows).toHaveLength(2);
    expect(parsed.data.rows[0][0]).toBe('2026-12-15');
    expect(parsed.data.rows[0][1]).toBe('Himalayan Java Coffee');
    expect(parsed.data.rows[0][2]).toBe('650.00');
    expect(parsed.data.rows[0][3]).toBe('');
    expect(parsed.data.rows[1][3]).toBe('25,000.00');

    const preview = await reqJson<{
      rows: Array<{ type: string; amount_minor: number; date: string; merchant: string }>;
    }>('/api/imports/preview', {
      method: 'POST',
      authCookie: cookie,
      body: {
        account_id: accountId,
        headers: parsed.data.headers,
        rows: parsed.data.rows,
        mapping: {
          dateColumn: 'Date',
          merchantColumn: 'Description',
          amountMode: 'split',
          debitColumn: 'Debit',
          creditColumn: 'Credit',
          dateFormat: 'YYYY-MM-DD',
          signConvention: 'negative_expense',
        },
      },
    });
    expect(preview.status).toBe(200);
    expect(preview.data.rows[0]).toMatchObject({
      type: 'expense',
      amount_minor: 65_000,
    });
    expect(preview.data.rows[1]).toMatchObject({
      type: 'income',
      amount_minor: 2_500_000,
    });
  });

  it('extracts all transactions from a 6-page bank PDF with repeated headers, comma-less amounts, 0.00 cells, and wrapped lines', async () => {
    const pages = Array.from({ length: 6 }, (_, idx) => {
      const day = String(10 + idx * 2).padStart(2, '0');
      const day2 = String(11 + idx * 2).padStart(2, '0');
      return [
        // Repeated page header containing dates & rates (must NOT be extracted as transactions!)
        {
          y: 760,
          cols: [
            { x: 40, text: 'Nabil Bank Statement' },
            { x: 250, text: 'From: 2026-10-02 To: 2026-12-31' },
            { x: 460, text: '9.58' },
            { x: 520, text: '9.40' },
          ],
        },
        // 2-line wrapped table header repeated on every page
        {
          y: 720,
          cols: [
            { x: 40, text: 'Txn' },
            { x: 120, text: 'Particulars' },
            { x: 340, text: 'Withdraw' },
            { x: 420, text: 'Deposit' },
            { x: 500, text: 'Running' },
          ],
        },
        {
          y: 709,
          cols: [
            { x: 40, text: 'Date' },
            { x: 340, text: '(Dr)' },
            { x: 420, text: '(Cr)' },
            { x: 500, text: 'Balance' },
          ],
        },
        // Row 1: comma-less amount 5000.00 + 0.00 in Credit + wrapped description on line 2
        {
          y: 685,
          cols: [
            { x: 40, text: `2026-11-${day}` },
            { x: 120, text: `IPS Transfer Merchant ${idx + 1}` },
            { x: 340, text: '5000.00' },
            { x: 420, text: '0.00' },
            { x: 500, text: '1,25,000.00' },
          ],
        },
        {
          y: 674,
          cols: [{ x: 120, text: `Ref #TXN-${idx + 1}` }],
        },
        // Row 2: credit with Lakh grouping & Date on line 1, amount slightly offset on line 2
        {
          y: 650,
          cols: [
            { x: 40, text: `2026-11-${day2}` },
            { x: 120, text: `Salary Deposit P${idx + 1}` },
          ],
        },
        {
          y: 640,
          cols: [
            { x: 340, text: '0.00' },
            { x: 420, text: '1,25,000' },
            { x: 500, text: '2,50,000.00' },
          ],
        },
        // Page footer
        { y: 40, cols: [{ x: 260, text: `Page ${idx + 1} of 6` }] },
      ];
    });

    const pdfBuf = buildMultiPagePdfBuffer(pages);
    const parsed = await reqJson<{
      file_type: string;
      headers: string[];
      rows: string[][];
      page_count: number;
    }>('/api/imports/parse-file', {
      method: 'POST',
      authCookie: cookie,
      body: {
        filename: 'six-page-bank.pdf',
        data_base64: pdfBuf.toString('base64'),
      },
    });

    expect(parsed.status).toBe(200);
    expect(parsed.data.page_count).toBe(6);
    expect(parsed.data.headers).toEqual([
      'Txn Date',
      'Particulars',
      'Withdraw (Dr)',
      'Deposit (Cr)',
      'Running Balance',
    ]);
    // 2 transactions per page x 6 pages = 12 rows (and ZERO repeated header rows!)
    expect(parsed.data.rows).toHaveLength(12);
    expect(parsed.data.rows[0][0]).toBe('2026-11-10');
    expect(parsed.data.rows[0][1]).toContain('IPS Transfer Merchant 1');
    expect(parsed.data.rows[0][1]).toContain('Ref #TXN-1');
    expect(parsed.data.rows[0][2]).toBe('5000.00');
    expect(parsed.data.rows[1][3]).toBe('1,25,000');
    // Confirm the repeated header values 9.58 / 9.40 never leaked into rows
    expect(parsed.data.rows.some((r) => r.join(' ').includes('9.58'))).toBe(false);
  });

  it('converts Bikram Sambat (BS) dates in PDF bank statements to Gregorian YYYY-MM-DD', async () => {
    const pdfBuf = buildTestPdfBuffer([
      {
        y: 700,
        cols: [
          { x: 40, text: 'Date' },
          { x: 140, text: 'Description' },
          { x: 360, text: 'Debit' },
          { x: 460, text: 'Balance' },
        ],
      },
      {
        y: 680,
        cols: [
          { x: 40, text: '2083-09-01' },
          { x: 140, text: 'Poush Rent' },
          { x: 360, text: '25000.00' },
          { x: 460, text: '75000.00' },
        ],
      },
    ]);

    const parsed = await reqJson<{ rows: string[][]; warnings: string[] }>('/api/imports/parse-file', {
      method: 'POST',
      authCookie: cookie,
      body: { filename: 'bs-statement.pdf', data_base64: pdfBuf.toString('base64') },
    });

    expect(parsed.status).toBe(200);
    expect(parsed.data.rows).toHaveLength(1);
    expect(parsed.data.rows[0][0]).toBe('2026-12-16'); // 2083-09-01 BS == 2026-12-16 AD
    expect(parsed.data.warnings.some((w) => w.includes('Bikram Sambat'))).toBe(true);
  });

  it('extracts all rows from a /Rotate 90 NIC Asia style PDF with centered columns, timestamps, and dash placeholders', async () => {
    // Build a real /Rotate 90 PDF where text is drawn with rotated CTM [0, 1, -1, 0, px, py]
    // so raw PDF y (py) is constant along vertical columns — the exact layout that broke naive y-grouping!
    const buildRotated90Pdf = (
      pages: Array<Array<{ visualY: number; cols: Array<{ visualX: number; text: string }> }>>
    ): Buffer => {
      const pageObjNums = pages.map((_p, i) => 4 + i * 2);
      const objs: string[] = [
        '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
        `2 0 obj << /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pages.length} >> endobj`,
        '3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
      ];
      pages.forEach((lines, i) => {
        const pageObjNum = 4 + i * 2;
        const contentObjNum = 5 + i * 2;
        const parts: string[] = ['BT', '/F1 9 Tf'];
        for (const line of lines) {
          for (const col of line.cols) {
            const escaped = col.text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
            // Under /Rotate 90 with vp.transform=[0,1,1,0,0,0]:
            // raw [0, 1, -1, 0, visualY, visualX] maps to upright visual (visualX, visualY)!
            parts.push(`0 1 -1 0 ${line.visualY} ${col.visualX} Tm (${escaped}) Tj`);
          }
        }
        parts.push('ET');
        const body = parts.join('\n');
        objs.push(
          `${pageObjNum} 0 obj << /Type /Page /Parent 2 0 R /Rotate 90 /MediaBox [0 0 612 792] /Contents ${contentObjNum} 0 R /Resources << /Font << /F1 3 0 R >> >> >> endobj`
        );
        objs.push(
          `${contentObjNum} 0 obj << /Length ${Buffer.byteLength(body, 'utf8')} >> stream\n${body}\nendstream endobj`
        );
      });
      let out = '%PDF-1.4\n';
      const offsets: number[] = [0];
      for (const obj of objs) {
        offsets.push(Buffer.byteLength(out, 'utf8'));
        out += `${obj}\n`;
      }
      const xrefPos = Buffer.byteLength(out, 'utf8');
      out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
      for (let i = 1; i <= objs.length; i++) {
        out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
      }
      out += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
      return Buffer.from(out, 'utf8');
    };

    const makeHeaderBlock = () => [
      { visualY: 70, cols: [{ visualX: 40, text: "Account Holder's" }, { visualX: 160, text: 'NAMAN YADAV' }, { visualX: 460, text: 'From Date :' }, { visualX: 580, text: '2026-10-02' }] },
      { visualY: 85, cols: [{ visualX: 40, text: 'Account Number :' }, { visualX: 160, text: '1487863972524001' }, { visualX: 460, text: 'To Date :' }, { visualX: 580, text: '2026-12-31' }] },
      { visualY: 110, cols: [{ visualX: 40, text: 'Account Interest Rate:' }, { visualX: 160, text: '2.75%' }, { visualX: 460, text: 'Opening Balance :' }, { visualX: 580, text: '9.58' }] },
      { visualY: 125, cols: [{ visualX: 40, text: 'Accrued Interest :' }, { visualX: 160, text: '3.78' }, { visualX: 460, text: 'Closing Balance :' }, { visualX: 580, text: '9.40' }] },
      {
        visualY: 160,
        cols: [
          { visualX: 55, text: 'S.N' },
          { visualX: 130, text: 'Transaction Date' },
          { visualX: 295, text: 'Description' },
          { visualX: 440, text: 'Withdraw' },
          { visualX: 540, text: 'Deposit' },
          { visualX: 650, text: 'Balance' },
        ],
      },
    ];

    const pdfBuf = buildRotated90Pdf([
      [
        ...makeHeaderBlock(),
        { visualY: 180, cols: [{ visualX: 140, text: '2026-10-02' }, { visualX: 285, text: 'Opening Balance' }, { visualX: 455, text: '-' }, { visualX: 555, text: '-' }, { visualX: 660, text: '9.58' }] },
        { visualY: 196, cols: [{ visualX: 60, text: '1' }, { visualX: 125, text: '2026-12-31 09:25:09' }, { visualX: 290, text: 'QR PAYMENT-' }, { visualX: 448, text: '25.00' }, { visualX: 555, text: '-' }, { visualX: 660, text: '9.40' }] },
        { visualY: 212, cols: [{ visualX: 60, text: '2' }, { visualX: 125, text: '2026-12-28 11:39:16' }, { visualX: 275, text: 'WD:1798437255751:' }, { visualX: 455, text: '-' }, { visualX: 545, text: '600.00' }, { visualX: 652, text: '1,378.40' }] },
      ],
      [
        ...makeHeaderBlock(),
        { visualY: 180, cols: [{ visualX: 58, text: '3' }, { visualX: 125, text: '2026-12-21 20:39:22' }, { visualX: 305, text: 'Khalti' }, { visualX: 445, text: '260.00' }, { visualX: 555, text: '-' }, { visualX: 652, text: '5,746.40' }] },
        { visualY: 196, cols: [{ visualX: 58, text: '4' }, { visualX: 125, text: '2026-10-17 21:09:55' }, { visualX: 275, text: '1487863972524001:' }, { visualX: 450, text: '1.54' }, { visualX: 555, text: '-' }, { visualX: 656, text: '-0.96' }] },
        { visualY: 212, cols: [{ visualX: 140, text: '2026-12-31' }, { visualX: 285, text: 'Closing Balance' }, { visualX: 455, text: '-' }, { visualX: 555, text: '-' }, { visualX: 660, text: '9.40' }] },
      ],
    ]);

    const parsed = await reqJson<{
      file_type: string;
      headers: string[];
      rows: string[][];
      page_count: number;
    }>('/api/imports/parse-file', {
      method: 'POST',
      authCookie: cookie,
      body: { filename: 'nic-asia-statement.pdf', data_base64: pdfBuf.toString('base64') },
    });

    expect(parsed.status).toBe(200);
    expect(parsed.data.page_count).toBe(2);
    expect(parsed.data.headers).toEqual([
      'S.N',
      'Transaction Date',
      'Description',
      'Withdraw',
      'Deposit',
      'Balance',
    ]);
    // Exactly 4 real transactions (Opening Balance and Closing Balance excluded!)
    expect(parsed.data.rows).toHaveLength(4);
    expect(parsed.data.rows[0]).toEqual(['1', '2026-12-31', 'QR PAYMENT-', '25.00', '', '9.40']);
    expect(parsed.data.rows[1]).toEqual(['2', '2026-12-28', 'WD:1798437255751:', '', '600.00', '1,378.40']);
    expect(parsed.data.rows[2]).toEqual(['3', '2026-12-21', 'Khalti', '260.00', '', '5,746.40']);
    expect(parsed.data.rows[3]).toEqual(['4', '2026-10-17', '1487863972524001:', '1.54', '', '-0.96']);
  });

  it('returns a helpful error for scanned image-only PDFs with no selectable text', async () => {
    const emptyPdf = buildTestPdfBuffer([]);
    const parsed = await reqJson<{ error: string }>('/api/imports/parse-file', {
      method: 'POST',
      authCookie: cookie,
      body: {
        filename: 'scanned-statement.pdf',
        data_base64: emptyPdf.toString('base64'),
      },
    });
    expect(parsed.status).toBe(400);
    expect(parsed.data.error).toContain('no selectable text');
  });
});
