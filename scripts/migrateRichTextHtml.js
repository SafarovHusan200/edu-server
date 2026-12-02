// scripts/migrateRichTextHtml.js
// Jonli viktorina / jonli sessiya / interaktiv dars matnlarini markdown'dan HTML'ga o'tkazadi.
// Mantiq: src/migrations/richTextHtml.js (deploy'da `npm run migrate` ham shuni ishlatadi)
//
// Ishlatilishi:
//   node scripts/migrateRichTextHtml.js          — faqat sanaydi (hech narsa yozilmaydi)
//   node scripts/migrateRichTextHtml.js --yes    — yozadi

require('dotenv').config();
const mongoose = require('mongoose');

const { migrateRichTextHtml } = require('../src/migrations/richTextHtml');

async function main() {
  const confirmed = process.argv.includes('--yes');

  await mongoose.connect(process.env.MONGO_URI);
  console.log(`✅ Bazaga ulandi: ${mongoose.connection.name}`);
  console.log(confirmed ? '✍️  Rejim: YOZISH\n' : "👀 Rejim: sinov (hech narsa yozilmaydi)\n");

  const result = await migrateRichTextHtml({ dryRun: !confirmed });
  for (const [name, r] of Object.entries(result)) {
    console.log(`   • ${name}: ${r.documents} ta hujjat, ${r.fields} ta matn`);
  }

  if (!confirmed) console.log('\nℹ️ Yozish uchun: node scripts/migrateRichTextHtml.js --yes');
}

main()
  .catch((err) => {
    console.error('❌ Migratsiya xatosi:', err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
