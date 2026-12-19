// src/utils/tableExport.js
// Bitta jadval tavsifidan PDF yoki Excel (xlsx) fayl. Qatorlarda xom qiymatlar turadi
// (raqam, foiz, sana), ustun turi esa ularni har bir formatga mos ko'rsatadi:
// PDF'da matn ("85.5%", "1 200"), Excel'da esa hisoblasa bo'ladigan raqam.

const ExcelJS = require('exceljs');
const { renderTablePdf } = require('./pdfTable');

const FORMATS = ['pdf', 'xlsx'];

const FILE_TYPES = {
  pdf: { contentType: 'application/pdf', ext: 'pdf' },
  xlsx: { contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx' },
};

const tashkentDateTime = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Asia/Tashkent',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const tashkentDate = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Asia/Tashkent',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

const isEmpty = (v) => v === null || v === undefined || v === '';
const round1 = (n) => Math.round(n * 10) / 10;

const fmtDateTime = (d) => (d ? tashkentDateTime.format(new Date(d)).replace(',', '') : '—');
const fmtDate = (d) => (d ? tashkentDate.format(new Date(d)) : '—');
const fmtPercent = (n) => (isEmpty(n) ? '—' : `${round1(n)}%`);
const fmtNum = (n) => String(Math.round(n ?? 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

// Ustun turlari: text (standart), int, percent (0–100), datetime, date.
// `empty` — foiz/sana bo'lmaganda PDF'da chiqadigan belgi (standart "—").
const toText = (value, col) => {
  switch (col.type) {
    case 'int':
      return isEmpty(value) ? '' : fmtNum(value);
    case 'percent':
      return isEmpty(value) ? (col.empty ?? '—') : fmtPercent(value);
    case 'datetime':
      return isEmpty(value) ? (col.empty ?? '—') : fmtDateTime(value);
    case 'date':
      return isEmpty(value) ? (col.empty ?? '—') : fmtDate(value);
    default:
      return isEmpty(value) ? '' : String(value);
  }
};

// `pdfText(value, row)` — PDF'dagi matnni o'zi beradi; `color(value, row)` — katak matni rangi
// (PDF va Excel); `numFmt` — Excel formati; `pdfWidth` — PDF'dagi nisbiy kenglik (width o'rniga).
// Qatordagi `$style: { bold, fill }` — butun qator uslubi (masalan, jami qatori).
// `pdf: false` / `xlsx: false` — ustun faqat bitta formatda (masalan, telefon faqat Excel'da).
// `pdfLabel` — tor PDF ustuni uchun qisqa sarlavha.
// `pdfSections` — keng jadvalni PDF'da bir nechta jadvalga bo'lish: har biri o'z ustunlari (keys)
// bilan yangi sahifadan. Excel'da jadval bitta qoladi.
const renderPdf = ({ title, subtitle, pdfSections, columns: allColumns, rows, layout }) => {
  const columns = allColumns
    .filter((c) => c.pdf !== false)
    .map((c) => ({
      ...c,
      label: c.pdfLabel ?? c.label,
      width: c.pdfWidth ?? c.width,
      align: c.align ?? (c.type === 'int' || c.type === 'percent' ? 'right' : 'left'),
    }));
  const textRows = rows.map((row) => {
    const out = Object.fromEntries(
      columns.map((c) => [c.key, c.pdfText ? c.pdfText(row[c.key], row) : toText(row[c.key], c)])
    );
    out.$style = row.$style;
    out.$colors = cellColors(columns, row);
    return out;
  });
  const byKey = new Map(columns.map((c) => [c.key, c]));
  return renderTablePdf({
    title,
    subtitle: Array.isArray(subtitle) ? subtitle.filter(Boolean).join(' · ') : subtitle,
    layout,
    columns,
    rows: textRows,
    sections: pdfSections?.map(({ keys, ...section }) => ({
      ...section,
      columns: keys.map((k) => byKey.get(k)).filter(Boolean),
      rows: textRows,
    })),
  });
};

const cellColors = (columns, row) => {
  const colors = {};
  for (const c of columns) {
    const color = c.color?.(row[c.key], row);
    if (color) colors[c.key] = color;
  }
  return colors;
};

const argb = (hex) => `FF${hex.replace('#', '').toUpperCase()}`;

const renderXlsx = async ({ title, subtitle, columns: allColumns, rows, sheetName = 'Hisobot' }) => {
  const columns = allColumns.filter((c) => c.xlsx !== false);
  const workbook = new ExcelJS.Workbook();
  // Excel varaq nomi: 31 belgigacha, ayrim belgilarsiz
  const sheet = workbook.addWorksheet(sheetName.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));

  sheet.addRow([title]).font = { bold: true, size: 14 };
  const subtitleLines = (Array.isArray(subtitle) ? subtitle : String(subtitle ?? '').split('\n')).filter(Boolean);
  for (const line of subtitleLines) sheet.addRow([line]).font = { color: { argb: 'FF6B7280' } };
  sheet.addRow([]);

  const header = sheet.addRow(columns.map((c) => c.label));
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.alignment = { vertical: 'middle', wrapText: true };
  header.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
  });
  const headerRow = header.number;

  for (const row of rows) {
    const added = sheet.addRow(
      columns.map((c) => {
        const v = row[c.key];
        if (isEmpty(v)) return null;
        switch (c.type) {
          case 'int':
            return Number(v);
          case 'percent':
            return round1(Number(v)) / 100;
          case 'datetime':
            return fmtDateTime(v);
          case 'date':
            return fmtDate(v);
          default:
            return v;
        }
      })
    );
    const colors = cellColors(columns, row);
    columns.forEach((c, i) => {
      const cell = added.getCell(i + 1);
      if (row.$style?.bold || colors[c.key]) {
        cell.font = {
          ...(row.$style?.bold ? { bold: true } : {}),
          ...(colors[c.key] ? { color: { argb: argb(colors[c.key]) } } : {}),
        };
      }
      if (row.$style?.fill) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(row.$style.fill) } };
    });
  }

  columns.forEach((c, i) => {
    const column = sheet.getColumn(i + 1);
    column.width = Math.min(Math.max(c.label.length + 2, (c.width ?? 6) * 2, 8), 45);
    if (c.type === 'percent') column.numFmt = '0.0%';
    if (c.type === 'int') column.numFmt = '#,##0';
    if (c.numFmt) column.numFmt = c.numFmt;
    if (c.align === 'center') {
      column.alignment = { horizontal: 'center' };
    } else if (c.align === 'right' || c.type === 'int' || c.type === 'percent') {
      column.alignment = { horizontal: 'right' };
    }
  });
  // Sarlavha va izoh qatorlari ustun formatini olmasin
  for (let r = 1; r < headerRow; r++) sheet.getRow(r).alignment = { horizontal: 'left' };
  header.alignment = { vertical: 'middle', wrapText: true };
  columns.forEach((c, i) => {
    if (c.align === 'center') header.getCell(i + 1).alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });

  sheet.views = [{ state: 'frozen', ySplit: headerRow, xSplit: columns[0]?.key === 'no' ? 2 : 1 }];
  if (rows.length) {
    sheet.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: headerRow, column: columns.length } };
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
};

/**
 * @param {object} table
 * @param {string} table.title
 * @param {string|string[]} [table.subtitle] — massiv: PDF'da " · " bilan, Excel'da alohida qatorlarda
 * @param {{ heading?: string, note?: string, keys: string[] }[]} [table.pdfSections] — PDF'da bir nechta jadval
 * @param {{ key: string, label: string, width: number, align?: string, type?: string, empty?: string, pdf?: boolean, xlsx?: boolean, pdfLabel?: string }[]} table.columns
 * @param {Record<string, unknown>[]} table.rows
 * @param {'pdf'|'xlsx'} [format]
 * @returns {Promise<{ buffer: Buffer, contentType: string, ext: string }>}
 */
const renderTable = async (table, format = 'pdf') => {
  const type = FILE_TYPES[format] ?? FILE_TYPES.pdf;
  const buffer = format === 'xlsx' ? await renderXlsx(table) : await renderPdf(table);
  return { buffer, ...type };
};

module.exports = { renderTable, FORMATS, fmtDateTime, fmtDate, fmtPercent, fmtNum };
