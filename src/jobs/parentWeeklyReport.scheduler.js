// src/jobs/parentWeeklyReport.scheduler.js
// Ota-onalarga har hafta farzandlari bo'yicha qisqa hisobot (ilova + Telegram).
// Logika — parents/parent.notifier.js sendWeeklyReports. server.js'da bir marta chaqiriladi.
//
// PARENT_WEEKLY_REPORT_ENABLED=false — o'chirish
// PARENT_WEEKLY_REPORT_CRON — jadval (Toshkent vaqti), default: yakshanba 19:00

const cron = require('node-cron');
const { sendWeeklyReports } = require('../modules/parents/parent.notifier');

const ENABLED = process.env.PARENT_WEEKLY_REPORT_ENABLED !== 'false';
const CRON = process.env.PARENT_WEEKLY_REPORT_CRON || '0 19 * * 0';

let running = false;

const runParentWeeklyReport = async () => {
  if (running) return;
  running = true;
  try {
    const { parents, sent } = await sendWeeklyReports();
    if (parents > 0) console.log(`📅 Ota-onalarga haftalik hisobot: ${sent}/${parents} ta yuborildi`);
  } catch (error) {
    console.error('❌ Haftalik hisobot xatosi:', error.message);
  } finally {
    running = false;
  }
};

const startParentWeeklyReportScheduler = () => {
  if (!ENABLED) {
    console.log("ℹ️ Ota-onalarga haftalik hisobot o'chirilgan (PARENT_WEEKLY_REPORT_ENABLED=false)");
    return;
  }
  if (!cron.validate(CRON)) {
    console.error(`❌ PARENT_WEEKLY_REPORT_CRON noto'g'ri: "${CRON}" — haftalik hisobot ishga tushmadi`);
    return;
  }
  cron.schedule(CRON, runParentWeeklyReport, { timezone: 'Asia/Tashkent' });
  console.log(`📅 Ota-onalarga haftalik hisobot jadvali: "${CRON}"`);
};

module.exports = { startParentWeeklyReportScheduler, runParentWeeklyReport };
