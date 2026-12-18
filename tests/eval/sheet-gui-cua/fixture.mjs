import ExcelJS from 'exceljs';
import { URL, fileURLToPath } from 'node:url';

const book = new ExcelJS.Workbook();
for (const name of ['Sales', 'Summary']) {
  const sheet = book.addWorksheet(name);
  sheet.columns = Array.from({ length: 4 }, () => ({ width: 16 }));
  for (let i = 1; i <= 8; i++) sheet.getRow(i).height = 22;
  if (name === 'Sales') {
    [
      ['SKU', 'Units', 'Price', 'Total'],
      ['R03', 3, 7.5],
      ['R01', 1, 12],
      ['R04', 4, 2.25],
      ['R02', 2, 5],
      [],
      ['Review'],
    ].forEach((row, i) => { sheet.getRow(i + 1).values = row; });
  }
  // Keep the empty extent on native import, including on Summary.
  sheet.getCell('A8').alignment = { vertical: 'middle' };
  sheet.getCell('D8').alignment = { vertical: 'middle' };
}
await book.xlsx.writeFile(fileURLToPath(new URL('./fixtures/sales-start.xlsx', import.meta.url)));
