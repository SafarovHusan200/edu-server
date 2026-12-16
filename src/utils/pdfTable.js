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

/**
 * @param {object} opts
 * @param {string} opts.title
 * @param {string} [opts.subtitle]
 * @param {{ key: string, label: string, width: number, align?: 'left'|'right'|'center' }[]} opts.columns
 *   width — nisbiy og'irlik, sahifa kengligiga moslab taqsimlanadi
 * @param {Record<string, unknown>[]} opts.rows
 * @param {'portrait'|'landscape'} [opts.layout]
 * @returns {Promise<Buffer>}
 */
const renderTablePdf = ({ title, subtitle, columns, rows, layout = 'landscape' }) =>
  new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout, margin: 36, bufferPages: true, info: { Title: title } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.registerFont('regular', FONT_REGULAR);
    doc.registerFont('bold', FONT_BOLD);

    const left = doc.page.margins.left;
    const tableWidth = doc.page.width - left - doc.page.margins.right;
    const bottom = () => doc.page.height - doc.page.margins.bottom - 14; // pastda sahifa raqami uchun joy
    const totalWeight = columns.reduce((s, c) => s + c.width, 0);
    const widths = columns.map((c) => (c.width / totalWeight) * tableWidth);

    const cellText = (row, col) => {
      const v = row[col.key];
      return v === null || v === undefined || v === '' ? '' : String(v);
    };

    const rowHeight = (texts, font) => {
      doc.font(font).fontSize(FONT_SIZE);
      const h = Math.max(
        ...texts.map((t, i) => doc.heightOfString(t || ' ', { width: widths[i] - PAD_X * 2 }))
      );
      return h + PAD_Y * 2;
    };

    const drawRow = (texts, y, { font, color, fill }) => {
      const h = rowHeight(texts, font);
      if (fill) doc.rect(left, y, tableWidth, h).fill(fill);
      let x = left;
      doc.font(font).fontSize(FONT_SIZE).fillColor(color);
      texts.forEach((t, i) => {
        doc.text(t, x + PAD_X, y + PAD_Y, {
          width: widths[i] - PAD_X * 2,
          align: columns[i].align ?? 'left',
          lineBreak: true,
        });
        x += widths[i];
      });
      return h;
    };

    const header = columns.map((c) => c.label);
    const drawHeader = (y) => y + drawRow(header, y, { font: 'bold', color: COLORS.headText, fill: COLORS.headBg });

    // Sarlavha
    doc.font('bold').fontSize(15).fillColor(COLORS.text).text(title, left, doc.page.margins.top, { width: tableWidth });
    if (subtitle) {
      doc.moveDown(0.2).font('regular').fontSize(9).fillColor(COLORS.muted).text(subtitle, { width: tableWidth });
    }

    let y = drawHeader(doc.y + 10);

    rows.forEach((row, index) => {
      const texts = columns.map((c) => cellText(row, c));
      const h = rowHeight(texts, 'regular');
      if (y + h > bottom()) {
        doc.addPage();
        y = drawHeader(doc.page.margins.top);
      }
      drawRow(texts, y, { font: 'regular', color: COLORS.text, fill: index % 2 === 1 ? COLORS.zebra : null });
      doc.moveTo(left, y + h).lineTo(left + tableWidth, y + h).lineWidth(0.5).strokeColor(COLORS.border).stroke();
      y += h;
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

module.exports = { renderTablePdf };
