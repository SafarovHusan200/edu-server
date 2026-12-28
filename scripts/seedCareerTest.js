// scripts/seedCareerTest.js
// "Kasblar testi (9-11 sinf)" — namuna: 6 tip, 42 savol. Keyin admin/psixolog uni paneldan
// bemalol tahrirlaydi. Idempotent: shu nomli test bazada bo'lsa, hech narsa o'zgartirilmaydi.
//
// Ishlatilishi:
//   node scripts/seedCareerTest.js

const mongoose = require('mongoose');

const PsychTest = require('../src/modules/psych-tests/psychTest.model');
const PsychTestQuestion = require('../src/modules/psych-tests/psychTestQuestion.model');
const User = require('../src/modules/users/user.model');
const { withTransaction } = require('../src/utils/transaction');

const TITLE = 'Kasblar testi (9-11 sinf)';
const DESCRIPTION =
  "Har bir juftlikdan o'zingizga ko'proq yoqqan kasbni tanlang. To'g'ri yoki noto'g'ri javob yo'q.";

const TYPES = [
  {
    code: 'R',
    name: 'Realistik tip (Ijrochilar)',
    description: "Qo'l mehnati, texnika, aniq natija bilan ishlash",
    professions: ['Avtomexanik', 'Quruvchi', 'Muhandis', 'Haydovchi'],
  },
  {
    code: 'I',
    name: 'Tadqiqotchi tip (Mutafakkirlar)',
    description: 'Tahlil, tadqiqot, mustaqil fikrlash',
    professions: ['Kimyogar', 'Dasturchi', 'Biolog', 'Shifokor'],
  },
  {
    code: 'S',
    name: 'Ijtimoiy tip (Yordamchilar)',
    description: "Odamlar bilan ishlash, yordam berish, o'qitish",
    professions: ["O'qituvchi", 'Psixolog', 'Logoped', 'Ijtimoiy xodim'],
  },
  {
    code: 'C',
    name: 'Tizimli tip (Tashkilotchilar)',
    description: 'Tartib, aniqlik, hujjat va raqamlar bilan ishlash',
    professions: ['Buxgalter', 'Iqtisodchi', 'Auditor', 'Ofis xodimi'],
  },
  {
    code: 'E',
    name: 'Tadbirkorlik tipi (Ishontiruvchilar)',
    description: 'Yetakchilik, savdo, boshqaruv, muzokara',
    professions: ['Tadbirkor', 'Menejer', 'Advokat', 'Siyosatchi'],
  },
  {
    code: 'A',
    name: 'Artistik tip (Ijodkorlar)',
    description: "Ijod, badiiy ifoda, g'ayrioddiy yechimlar",
    professions: ['Rassom', 'Dizayner', 'Yozuvchi', 'Stilist'],
  },
];

// [A varianti, A tipi, B varianti, B tipi] — tartib raqami massivdagi o'rni bo'yicha
const QUESTIONS = [
  ['Ijtimoiy xodim', 'S', 'Harbiy', 'R'],
  ['Bank kassiri', 'C', 'Prodyuser', 'A'],
  ['Siyosatchi', 'E', 'Faylasuf', 'I'],
  ['Dizayner', 'A', 'Investitsion analitik', 'C'],
  ['Haydovchi', 'R', 'Stomatolog', 'S'],
  ['Kimyogar olim', 'I', 'Rieltor', 'E'],
  ['Sport murabbiyi', 'R', 'Oshpaz', 'S'],
  ['Notarius', 'C', 'Jurnalist', 'A'],
  ["Do'kon direktori", 'E', 'Genetik', 'I'],
  ['Tilshunos (lingvist)', 'I', 'Moliyachi', 'E'],
  ['Fotograf', 'C', 'Dasturchi', 'A'],
  ['Zargar', 'R', "Qo'riqchi", 'S'],
  ["O'qituvchi", 'S', 'Quruvchi', 'R'],
  ['Muharrir-korrektor', 'C', 'Rejissyor', 'A'],
  ['Ekspert', 'I', 'Biolog', 'E'],
  ['Yozuvchi', 'C', 'Buxgalter', 'A'],
  ["Bog'bon", 'R', 'Tarbiyachi', 'S'],
  ['Rassom', 'A', 'Kutubxonachi', 'C'],
  ['Massajist', 'S', 'Duradgor', 'R'],
  ['Zoolog', 'I', 'Soliq inspektori', 'E'],
  ['Matematik', 'I', 'Top-menejer', 'E'],
  ['Logoped', 'R', 'Qandolatchi', 'S'],
  ['Teruvchi', 'C', 'Sartarosh', 'A'],
  ['Boshliq', 'C', 'Iqtisodchi', 'E'],
  ['Shifokor', 'S', 'Teleoperator', 'R'],
  ['Muharrir (redaktor)', 'C', 'Arxitektor', 'A'],
  ['Tadbirkor', 'E', 'Psixiatr', 'I'],
  ['Politsiyachi', 'R', 'Sotuvchi', 'S'],
  ['Model', 'C', 'Nanotexnolog', 'A'],
  ['Muhandis (injener)', 'I', 'Advokat', 'E'],
  ['PR-menejer', 'I', 'Nanotexnolog', 'E'],
  ['Raqqosa/raqqos', 'C', 'Ofis xodimi', 'A'],
  ['Prokuror', 'R', 'Tashkilotchi', 'S'],
  ['Florist', 'C', 'Arxivarius', 'A'],
  ['Ilmiy xodim', 'I', 'Art-direktor', 'E'],
  ['Psixolog', 'C', 'Uchuvchi (pilot)', 'A'],
  ['Auditor', 'C', 'Stilist', 'A'],
  ['Kredit analitigi', 'I', 'Xirurg', 'E'],
  ['Avtomexanik', 'I', 'Deputat', 'E'],
  ['Di-jey (DJ)', 'R', "Pojarniy (o't o'chiruvchi)", 'S'],
  ['Dekorator', 'C', 'Administrator', 'A'],
  ['Fermer', 'R', 'Boshlovchi (veduщiy)', 'S'],
];

// Bazaga ulangan holda chaqiriladi (testlar ham shuni ishlatadi)
const seedCareerTest = async (createdBy) => {
  if (await PsychTest.exists({ title: TITLE })) return null;

  return withTransaction(async (session) => {
    const [test] = await PsychTest.create(
      [{ title: TITLE, description: DESCRIPTION, types: TYPES, createdBy }],
      { session }
    );
    await PsychTestQuestion.insertMany(
      QUESTIONS.map(([a, aType, b, bType], i) => ({
        test: test._id,
        order: i + 1,
        optionA: { label: a, typeCode: aType },
        optionB: { label: b, typeCode: bType },
      })),
      { session }
    );
    return test;
  });
};

async function main() {
  require('dotenv').config();
  await mongoose.connect(process.env.MONGO_URI);
  console.log(`✅ Bazaga ulandi: ${mongoose.connection.name}\n`);
  // Kolleksiyalar tranzaksiyadan oldin yaratilgan bo'lsin
  await Promise.all([PsychTest.init(), PsychTestQuestion.init()]);

  const admin = await User.findOne({ role: { $in: ['admin', 'superadmin'] } }).sort({ createdAt: 1 });
  if (!admin) {
    console.log('❌ Bazada admin/superadmin topilmadi — createdBy uchun kerak. Avval admin yarating.');
  } else if (await seedCareerTest(admin._id)) {
    console.log(`🎉 "${TITLE}" yaratildi: ${TYPES.length} tip, ${QUESTIONS.length} savol.`);
  } else {
    console.log(`"${TITLE}" allaqachon bor — o'zgartirilmadi.`);
  }
  await mongoose.disconnect();
}

if (require.main === module) {
  main().catch((error) => {
    console.error('❌ Kutilmagan xatolik:', error);
    process.exit(1);
  });
}

module.exports = { seedCareerTest };
