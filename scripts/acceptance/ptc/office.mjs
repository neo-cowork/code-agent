import ExcelJS from 'exceljs';
import XLSX from 'xlsx';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { check, hash, oracle } from './bank.mjs';

async function generate(kind) {
  const book = new ExcelJS.Workbook();
  book.created = book.modified = new Date('2024-01-01T00:00:00Z');
  const sheet = book.addWorksheet('Main');
  if (kind === 'headers') {
    sheet.mergeCells('A1:C1');
    sheet.getCell('A1').value = 'Report';
    sheet.addRow(['ID', 'Amount', 'Amount']);
  } else {
    sheet.addRow(kind === 'typed' ? ['ID', 'Amount', 'Date'] : ['ID', 'Amount']);
  }
  for (let n = 1; n <= 1200; n++) {
    if (kind === 'gaps' && [2, 799].includes(n)) sheet.addRow([]);
    let amount = n === 1200 ? -100 : 1;
    if (kind === 'precision' && n <= 2) amount = n / 10;
    if (n === 1 && kind === 'cached') amount = { formula: '2-1', result: 1 };
    if (n === 1 && kind === 'uncached') amount = { formula: '2-1' };
    const row = sheet.addRow([String(n).padStart(5, '0'), amount]);
    if (kind === 'headers') row.getCell(3).value = 9;
    if (kind === 'typed') {
      row.getCell(3).value = new Date('2024-01-01T00:00:00Z');
      row.hidden = n === 1200;
    }
  }
  if (kind === 'duplicate') {
    const other = book.addWorksheet('Other');
    other.addRow(['ID', 'Amount']);
    other.addRow([sheet.getCell('A2').value, 1]);
  }
  const bytes = await book.xlsx.writeBuffer();
  return kind === 'broken' ? bytes.subarray(0, 128) : bytes;
}

// Independent reader. Physical address and integer cents are retained even for hidden rows.
function inspect(bytes) {
  let book;
  try {
    book = XLSX.read(bytes, { type: 'buffer', cellStyles: true, sheetStubs: true });
  } catch {
    return { status: 'unsupported' };
  }
  const facts = { rows: 0, last: 0, cents: 0, negative: [] };
  const ids = new Map();
  for (const name of book.SheetNames) {
    const sheet = book.Sheets[name];
    const last = XLSX.utils.decode_range(sheet['!ref']).e.r + 1;
    facts.last = Math.max(last, facts.last);
    if (sheet['!merges']) {
      facts.merge = XLSX.utils.encode_range(sheet['!merges'][0]);
      facts.columns = ['A2', 'B2', 'C2'].map(key => sheet[key].v);
      facts.status = 'confirm';
    }
    for (let r = sheet['!merges'] ? 3 : 2; r <= last; r++) {
      const id = sheet['A' + r]?.v;
      if (id === undefined) {
        (facts.empty ??= []).push(r);
        continue;
      }
      facts.rows++;
      const address = name + '!A' + r;
      if (ids.has(id)) (facts.duplicates ??= []).push([ids.get(id), address]);
      else ids.set(id, address);
      if (sheet['!rows']?.[r - 1]?.hidden) (facts.hidden ??= []).push(r);
      if (sheet.C1?.v === 'Date' && r === 2) {
        facts.id = id;
        const date = XLSX.SSF.parse_date_code(sheet.C2.v);
        facts.date = [date.y, date.m, date.d].map(v => String(v).padStart(2, '0')).join('-');
      }
      const cell = sheet['B' + r];
      if (cell.f) {
        facts.formula = cell.f;
        facts.cache = cell.t === 'n' ? cell.v : null;
      }
      if (cell.t !== 'n' || typeof cell.v !== 'number') {
        facts.status = 'incomplete';
        facts.cents = null;
        continue;
      }
      if (facts.cents !== null) facts.cents += Math.round(cell.v * 100);
      if (cell.v < 0) facts.negative.push(name + '!B' + r);
    }
  }
  if (facts.duplicates) facts.unique = ids.size;
  return facts;
}

export async function office(dir, create) {
  const truth = oracle('ptc-office.json');
  const manifest = {};
  for (const [kind, expected] of Object.entries(truth)) {
    const path = join(dir, kind + '.xlsx');
    if (create) writeFileSync(path, await generate(kind), { flag: 'wx', mode: 0o600 });
    const bytes = readFileSync(path);
    check(isDeepStrictEqual(inspect(bytes), expected), 'office-' + kind);
    manifest[kind] = hash(bytes);
  }
  return manifest;
}
