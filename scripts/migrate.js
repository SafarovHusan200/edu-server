// scripts/migrate.js — `npm run migrate`
// Deploy'da (.github/workflows/deploy.yml) har safar, server qayta ishga tushishidan OLDIN
// ishga tushadi. Shuning uchun bu yerga faqat QAYTA ISHGA TUSHIRISH XAVFSIZ (idempotent) va
// ma'lumotni o'chirmaydigan migratsiyalar qo'shiladi. Bir martalik / o'chiruvchi skriptlar
// (masalan unsetPaymentGatewayDebug, migrateDiamondLedger) bu yerga qo'shilmaydi —
// ular qo'lda, --yes bilan ishga tushiriladi.
//
// Xato bo'lsa — 1 kod bilan chiqadi va deploy to'xtaydi (eski versiya ishlashda davom etadi).

require('dotenv').config();
const mongoose = require('mongoose');

const { migrateRewardOrder } = require('../src/migrations/rewardOrder');
const { migrateRichTextHtml } = require('../src/migrations/richTextHtml');

const MIGRATIONS = [
  {
    name: 'quiz-attempt-unique-indexes',
    run: async () => {
      // Existing duplicates must be reconciled manually before deployment.
      await require('../src/modules/quiz-attempts/quizAttempt.model').createIndexes();
      return 'OK';
    },
  },
  {
    name: 'reward-order',
    run: async () => {
      const r = await migrateRewardOrder();
      return r.skipped ? "allaqachon qilingan" : `${r.updated} ta sovg'aga tartib berildi`;
    },
  },
  {
    // Jonli viktorina / sessiya / interaktiv dars matnlari: markdown -> HTML (qayta ishga tushirish xavfsiz)
    name: 'rich-text-html',
    run: async () => {
      const r = await migrateRichTextHtml();
      return Object.entries(r)
        .map(([name, { fields }]) => `${name}: ${fields} ta matn`)
        .join(', ');
    },
  },
];

async function main() {
  await mongoose.connect(process.env.MONGO_URI);
  console.log(`✅ Migratsiyalar: ${mongoose.connection.name} bazasi`);

  for (const migration of MIGRATIONS) {
    const summary = await migration.run();
    console.log(`   • ${migration.name}: ${summary}`);
  }
}

main()
  .catch((err) => {
    console.error('❌ Migratsiya xatosi:', err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
