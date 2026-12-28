// src/modules/psych-tests/psychTestImport.js
// Excel (.xlsx) fayldan savollarni o'qish. Faqat o'qiydi va tekshiradi — bazaga yozmaydi.

const XLSX = require('xlsx');
const { TYPE_CODE_RE, MAX_TYPES } = require('./psychTest.model');

const COLUMNS = ['order', 'optionA_label', 'optionA_type', 'optionB_label', 'optionB_type'];
const MAX_ROWS = 500;
const MAX_LABEL = 200;

const text = (value) => String(value ?? '').trim();

/**
 * @param {Buffer} buffer
 * @param {string[]} typeCodes — testdagi tip kodlari; bo'sh bo'lsa kodlar fayldan olinadi
 * @returns {{ rows: object[], codes: string[], errors: { field: string, message: string }[] }}
 *   errors bo'sh bo'lmasa hech bir qator import qilinmasligi kerak
 */
const parseQuestionsXlsx = (buffer, typeCodes) => {
  const fail = (message) => ({ rows: [], codes: [], errors: [{ field: 'file', message }] });

  // .xlsx — zip arxiv ("PK"). Aks holda XLSX.read oddiy matnni ham CSV deb o'qib yuboradi
  if (buffer.subarray(0, 2).toString('latin1') !== 'PK') return fail("Fayl .xlsx formatida emas");

  let table;
  try {
    const workbook = XLSX.read(buffer, { type: 'buffer', sheetRows: MAX_ROWS + 2 });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    // blankrows: qator raqami Excel'dagi bilan bir xil chiqishi uchun
    table = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: true, defval: '', range: 0 });
  } catch {
    return fail("Faylni o'qib bo'lmadi. U buzilmagan .xlsx ekanini tekshiring");
  }

  const header = (table[0] ?? []).map((cell) => text(cell).toLowerCase());
  const missing = COLUMNS.filter((name) => !header.includes(name.toLowerCase()));
  if (missing.length) {
    return fail(
      `Ustun topilmadi: ${missing.join(', ')}. Birinchi qatorda shu nomlar bo'lishi kerak: ${COLUMNS.join(', ')}`
    );
  }
  const indexOf = Object.fromEntries(COLUMNS.map((name) => [name, header.indexOf(name.toLowerCase())]));

  const fromFile = typeCodes.length === 0;
  const codes = new Set(typeCodes);
  const rowByOrder = new Map();
  const rows = [];
  const errors = [];

  table.slice(1).forEach((cells, i) => {
    const line = i + 2;
    const get = (name) => text(cells[indexOf[name]]);
    if (COLUMNS.every((name) => get(name) === '')) return;

    const add = (column, message) =>
      errors.push({ field: `${line}-qator, ${column}`, message: `${line}-qator, ${column}: ${message}` });

    const order = Number(get('order'));
    if (get('order') === '' || !Number.isInteger(order) || order < 1) {
      add('order', "musbat butun son bo'lishi kerak");
    } else if (rowByOrder.has(order)) {
      add('order', `${order} raqami ${rowByOrder.get(order)}-qatorda ham bor`);
    } else {
      rowByOrder.set(order, line);
    }

    const readOption = (side) => {
      const label = get(`option${side}_label`);
      const typeCode = get(`option${side}_type`).toUpperCase();
      if (!label) add(`option${side}_label`, "bo'sh");
      else if (label.length > MAX_LABEL) add(`option${side}_label`, `${MAX_LABEL} belgidan oshmasin`);
      if (fromFile) {
        if (TYPE_CODE_RE.test(typeCode)) codes.add(typeCode);
        else add(`option${side}_type`, "1-10 ta lotin harfi yoki raqam bo'lishi kerak (masalan R)");
      } else if (!codes.has(typeCode)) {
        add(
          `option${side}_type`,
          `"${typeCode}" tipi testda yo'q. Mavjudlari (lotin harfida): ${typeCodes.join(', ')}`
        );
      }
      return { label, typeCode };
    };

    rows.push({ order, optionA: readOption('A'), optionB: readOption('B') });
  });

  if (rows.length > MAX_ROWS) return fail(`Bitta faylda ko'pi bilan ${MAX_ROWS} ta savol bo'lishi mumkin`);
  if (!rows.length) return fail("Faylda savol yo'q");
  if (fromFile && !errors.length && (codes.size < 2 || codes.size > MAX_TYPES)) {
    return fail(`Faylda 2-${MAX_TYPES} xil tip bo'lishi kerak, hozir: ${codes.size}`);
  }
  return { rows, codes: [...codes], errors };
};

module.exports = { parseQuestionsXlsx, COLUMNS };
