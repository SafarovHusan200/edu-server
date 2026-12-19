// src/utils/pdfTable.js
// Jadvalli PDF hisobot (pdfkit). DejaVu Sans shrifti lotin, kirill va o'zbek harflarini
// (oʻ, gʻ, ʼ) to'g'ri chiqaradi — pdfkit'ning standart Helvetica'si kirillni buzadi.

const path = require('path');
const PDFDocument = require('pdfkit');

const FONT_DIR = path.join(__dirname, '..', 'assets', 'fonts');
const FONT_REGULAR = path.join(FONT_DIR, 'DejaVuSans.ttf');
const FONT_BOLD = path.join(FONT_DIR, 'DejaVuSans-Bold.ttf');

const COLORS = {
  text: '#1f2937',
  muted: '#6b7280',
  headBg: '#2563eb',
  headText: '#ffffff',
  zebra: '#f3f4f6',
  border: '#e5e7eb',
};

const FONT_SIZE = 8.5;
const PAD_X = 5;
const PAD_Y = 4;
const MARGIN = 36;
const A4 = { portrait: 595.28, landscape: 841.89 }; // sahifa kengligi (pt)

// Jadval uchun mavjud kenglik (pt) — ustunlarni oldindan hisoblash uchun
const pageTableWidth = (layout = 'landscape') => A4[layout] - MARGIN * 2;

// Matn kengligini (pt) o'lchash: masalan, ustun sarlavhasidagi eng uzun so'z sig'ishi uchun
let measurer;
const textWidth = (text, { bold = false, size = FONT_SIZE } = {}) => {
  if (!measurer) {
    measurer = new PDFDocument({ size: 'A4' });
    measurer.registerFont('regular', FONT_REGULAR);
    measurer.registerFont('bold', FONT_BOLD);
  }
  return measurer.font(bold ? 'bold' : 'regular').fontSize(size).widthOfString(String(text));
};

/**
 * @param {object} opts
 * @param {string} opts.title
 * @param {string} [opts.subtitle]
 * @param {{ key: string, label: string, width: number, align?: 'left'|'right'|'center' }[]} [opts.columns]
 *   width — nisbiy og'irlik, sahifa kengligiga moslab taqsimlanadi
 * @param {Record<string, unknown>[]} [opts.rows]
 *   qatorda ixtiyoriy `$style: { bold, fill }` va `$colors: { [key]: '#rrggbb' }` (katak matni rangi)
 * @param {{ heading?: string, note?: string, columns: object[], rows: object[] }[]} [opts.sections]
 *   bir nechta jadval (masalan, keng jadval bo'laklari): har biri yangi sahifadan, o'z sarlavhasi bilan.
 *   Berilmasa — columns/rows'dan bitta jadval.
 * @param {'portrait'|'landscape'} [opts.layout]
 * @returns {Promise<Buffer>}
 */
const renderTablePdf = ({ title, subtitle, columns, rows, sections, layout = 'landscape' }) =>
  new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout, margin: MARGIN, bufferPages: true, info: { Title: title } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.registerFont('regular', FONT_REGULAR);
    doc.registerFont('bold', FONT_BOLD);

    const left = doc.page.margins.left;
    const tableWidth = doc.page.width - left - doc.page.margins.right;
    const bottom = () => doc.page.height - doc.page.margins.bottom - 14; // pastda sahifa raqami uchun joy

    const cellText = (row, col) => {
      const v = row[col.key];
      return v === null || v === undefined || v === '' ? '' : String(v);
    };

    // Bitta jadval: sahifaga sig'maganda keyingi sahifada sarlavha qatori takrorlanadi
    const drawTable = (cols, tableRows, startY) => {
      const totalWeight = cols.reduce((s, c) => s + c.width, 0);
      const widths = cols.map((c) => (c.width / totalWeight) * tableWidth);

      const rowHeight = (texts, font) => {
        doc.font(font).fontSize(FONT_SIZE);
        const h = Math.max(
          ...texts.map((t, i) => doc.heightOfString(t || ' ', { width: widths[i] - PAD_X * 2 }))
        );
        return h + PAD_Y * 2;
      };

      const drawRow = (texts, y, { font, color, fill, colors }) => {
        const h = rowHeight(texts, font);
        if (fill) doc.rect(left, y, tableWidth, h).fill(fill);
        let x = left;
        doc.font(font).fontSize(FONT_SIZE);
        texts.forEach((t, i) => {
          doc.fillColor(colors?.[cols[i].key] ?? color);
          doc.text(t, x + PAD_X, y + PAD_Y, {
            width: widths[i] - PAD_X * 2,
            align: cols[i].align ?? 'left',
            lineBreak: true,
          });
          x += widths[i];
        });
        return h;
      };

      const header = cols.map((c) => c.label);
      const drawHeader = (y) => y + drawRow(header, y, { font: 'bold', color: COLORS.headText, fill: COLORS.headBg });

      let y = drawHeader(startY);
      tableRows.forEach((row, index) => {
        const texts = cols.map((c) => cellText(row, c));
        const font = row.$style?.bold ? 'bold' : 'regular';
        const h = rowHeight(texts, font);
        if (y + h > bottom()) {
          doc.addPage();
          y = drawHeader(doc.page.margins.top);
        }
        drawRow(texts, y, {
          font,
          color: COLORS.text,
          fill: row.$style?.fill ?? (index % 2 === 1 ? COLORS.zebra : null),
          colors: row.$colors,
        });
        doc.moveTo(left, y + h).lineTo(left + tableWidth, y + h).lineWidth(0.5).strokeColor(COLORS.border).stroke();
        y += h;
      });
    };

    // Sarlavha
    doc.font('bold').fontSize(15).fillColor(COLORS.text).text(title, left, doc.page.margins.top, { width: tableWidth });
    if (subtitle) {
      doc.moveDown(0.2).font('regular').fontSize(9).fillColor(COLORS.muted).text(subtitle, { width: tableWidth });
    }

    (sections ?? [{ columns, rows }]).forEach((section, i) => {
      if (i > 0) doc.addPage();
      const top = i > 0 ? doc.page.margins.top : doc.y + 10;
      if (section.heading) {
        doc.font('bold').fontSize(11).fillColor(COLORS.text).text(section.heading, left, top, { width: tableWidth });
      }
      if (section.note) {
        doc
          .font('regular')
          .fontSize(8.5)
          .fillColor(COLORS.muted)
          .text(section.note, left, section.heading ? doc.y + 2 : top, { width: tableWidth });
      }
      drawTable(section.columns, section.rows, section.heading || section.note ? doc.y + 6 : top);
    });

    // Sahifa raqamlari: "1 / 3"
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      const { margins } = doc.page;
      const prevBottom = margins.bottom;
      margins.bottom = 0; // pastki chegaradan tashqarida yozilganda yangi sahifa ochilmasin
      doc
        .font('regular')
        .fontSize(8)
        .fillColor(COLORS.muted)
        .text(`${i + 1} / ${range.count}`, left, doc.page.height - prevBottom + 6, {
          width: tableWidth,
          align: 'right',
          lineBreak: false,
        });
      margins.bottom = prevBottom;
    }

    doc.end();
  });

module.exports = { renderTablePdf, textWidth, pageTableWidth };
