// package.json points two transitive dependencies at packages/internal: the patched releases
// changed what Cheerio and ExcelJS load. These cases run both libraries through the adapters.
import { Readable } from 'node:stream';
import * as cheerio from 'cheerio';
import { Element, Text } from 'domhandler';
import { build } from 'esbuild';
import ExcelJS from 'exceljs';
import { expect, it } from 'vitest';
// @ts-expect-error -- the local adapter ships no type declarations
import { isTag } from 'domutils';
// @ts-expect-error -- the local adapter ships no type declarations
import { Parse } from 'unzipper';

it('gives Cheerio the isTag that domutils 4 no longer exports', () => {
  expect(isTag(new Element('p', {}))).toBe(true);
  expect(isTag(new Text('p'))).toBe(false);
  const $ = cheerio.load('<ul><li class="a">1</li><li>2</li></ul><p>3</p>');
  expect($('ul > li.a + li').text()).toBe('2');
  expect($('li:not(.a), p').map((_, node) => $(node).text()).get()).toEqual(['2', '3']);
});

it('reads every entry of an ExcelJS workbook through the patched unzipper', async () => {
  const book = new ExcelJS.Workbook();
  book.addWorksheet('Data').addRows([['项目', '金额'], ['差旅费', 1200]]);
  // The same call ExcelJS's workbook reader makes.
  const zip = Readable.from([Buffer.from(await book.xlsx.writeBuffer())]).pipe(Parse({ forceStream: true }));
  const entries = new Map<string, string>();
  for await (const entry of zip) entries.set(entry.path, (await entry.buffer()).toString('utf8'));
  expect([...entries.keys()]).toEqual(expect.arrayContaining(['xl/workbook.xml', 'xl/worksheets/sheet1.xml']));
  expect(entries.get('xl/sharedStrings.xml')).toContain('差旅费');
  expect(entries.get('xl/worksheets/sheet1.xml')).toContain('1200');
});

it('bundles ExcelJS without the S3 client that the unzipper root entry requires', async () => {
  const result = await build({
    stdin: { contents: "import ExcelJS from 'exceljs'; console.log(typeof ExcelJS.Workbook);", resolveDir: process.cwd() },
    bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent', metafile: true,
  });
  expect(result.errors).toEqual([]);
  expect(Object.keys(result.metafile.inputs)).toContain('node_modules/unzipper/index.js');
});
