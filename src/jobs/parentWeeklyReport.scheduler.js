// src/jobs/parentWeeklyReport.scheduler.js
// Ota-onalarga har hafta farzandlari bo'yicha qisqa hisobot (ilova + Telegram).
// Logika — parents/parent.notifier.js sendWeeklyReports. server.js'da bir marta chaqiriladi.
//
// Jadval: har yakshanba 19:00 (Toshkent)

const cron = require('node-cron');
const { sendWeeklyReports } = require('../modules/parents/parent.notifier');

const CRON = '0 19 * * 0';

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
  cron.schedule(CRON, runParentWeeklyReport, { timezone: 'Asia/Tashkent' });
  console.log(`📅 Ota-onalarga haftalik hisobot jadvali: "${CRON}"`);
};

module.exports = { startParentWeeklyReportScheduler, runParentWeeklyReport };
