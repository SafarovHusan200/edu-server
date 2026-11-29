// src/jobs/quizAttemptExpiry.scheduler.js
// Vaqti o'tgan, lekin yuborilmay qolgan test urinishlarini 'expired' qilib yopadigan
// cron vazifasi (logika — quizAttempt.service.js expireOverdueAttempts).
// server.js'da bir marta chaqiriladi.
//
// QUIZ_ATTEMPT_EXPIRY_ENABLED=false — o'chirish; QUIZ_ATTEMPT_EXPIRY_CRON — jadval
// (standart: har 5 daqiqada).

const cron = require('node-cron');
const { expireOverdueAttempts } = require('../modules/quiz-attempts/quizAttempt.service');

const ENABLED = process.env.QUIZ_ATTEMPT_EXPIRY_ENABLED !== 'false';
const CRON = process.env.QUIZ_ATTEMPT_EXPIRY_CRON || '*/5 * * * *';

let running = false;

const runAttemptExpiry = async () => {
  if (running) return;
  running = true;

  try {
    const result = await expireOverdueAttempts();
    if (result.expired + result.graded + result.failed > 0) {
      console.log(
        `⏰ Vaqti o'tgan test urinishlari yopildi — saqlangan javoblar bo'yicha baholandi: ` +
          `${result.graded}, javobsiz (expired): ${result.expired}, xato: ${result.failed}`
      );
    }
  } catch (error) {
    console.error('❌ Test urinishlarini yopish xatosi:', error.message);
  } finally {
    running = false;
  }
};

const startQuizAttemptExpiryScheduler = () => {
  if (!ENABLED) {
    console.log("ℹ️ Vaqti o'tgan urinishlarni yopish o'chirilgan (QUIZ_ATTEMPT_EXPIRY_ENABLED=false)");
    return;
  }

  cron.schedule(CRON, runAttemptExpiry, { timezone: 'Asia/Tashkent' });
  console.log(`⏰ Vaqti o'tgan test urinishlarini yopish jadvali: "${CRON}"`);
  // Server qayta ishga tushganda yig'ilib qolganlarini darhol yopamiz
  runAttemptExpiry();
};

module.exports = { startQuizAttemptExpiryScheduler, runAttemptExpiry };
