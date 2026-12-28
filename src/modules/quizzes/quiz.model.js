// src/modules/quizzes/quiz.model.js

const mongoose = require('mongoose');

const quizSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
    },

    description: {
      type: String,
      trim: true,
    },

    // 'course' | 'lesson' | 'standalone'
    targetType: {
      type: String,
      enum: ['course', 'lesson', 'standalone'],
      required: true,
      default: 'standalone',
    },

    // targetType = 'course'  → Course ID
    // targetType = 'lesson'  → Lesson ID
    // targetType = 'standalone' → null
    targetId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },

    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },

    passingScore: {
      type: Number,
      default: 60,
      min: 0,
      max: 100,
    },

    // targetGrades ichidagi biror yozuvda alohida maxAttempts ko'rsatilmagan bo'lsa,
    // shu sinf uchun qo'llaniladigan standart (fallback) qiymat
    maxAttempts: {
      type: Number,
      default: 3,
      min: 1,
    },

    // Vaqt limiti (daqiqada) — majburiy. targetGrades ichidagi biror yozuvda
    // alohida timeLimit ko'rsatilmagan bo'lsa, shu sinf uchun standart (fallback) qiymat
    timeLimit: {
      type: Number,
      required: true,
      min: 10,
    },

    // Testni kimlar ishlaydi: 'students' — targetGrades'dagi sinflar,
    // 'teachers' — targetTeachers'dagi aniq o'qituvchilar. Yaratilgandan keyin o'zgarmaydi.
    // Eski testlarda bu maydon yo'q — ular 'students' hisoblanadi ({ $ne: 'teachers' } bilan izlang)
    audience: {
      type: String,
      enum: ['students', 'teachers'],
      default: 'students',
    },

    // audience='teachers' bo'lganda testni ishlay oladigan o'qituvchilar
    targetTeachers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],

    // true — testni egasidan boshqa BARCHA o'qituvchilar ishlaydi (keyin ro'yxatdan
    // o'tganlari ham); bunda targetTeachers bo'sh bo'ladi
    allTeachers: { type: Boolean, default: false },

    // Test berilgani haqida xabar olgan o'qituvchilar — test o'chirib-yoqilganda
    // xabar takror ketmasligi uchun
    notifiedTeachers: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
      select: false,
    },

    // Quiz qaysi sinf(lar) uchun mo'ljallangan — bir nechta sinf/parallel bo'lishi mumkin
    // (masalan 3-A, 3-B, 4-A). letter bo'sh bo'lsa — shu grade raqamining BARCHA
    // parallellari nazarda tutiladi. Har bir yozuv o'zining availableFrom/availableUntil,
    // maxAttempts va timeLimit'iga ega bo'lishi mumkin (masalan 3-A soat 9:00da 30 daqiqa,
    // 2 marta; 3-B soat 10:00da 45 daqiqa, 1 marta) — yozuvda ko'rsatilmagan maydon uchun
    // pastdagi quiz darajasidagi umumiy qiymat qo'llaniladi.
    targetGrades: {
      type: [
        {
          number: { type: Number, required: true, min: 1, max: 11 },
          letter: { type: String, enum: ['A', 'B', 'V', 'C', 'D', 'E', 'F', null], default: null },
          availableFrom: { type: Date, default: null },
          availableUntil: { type: Date, default: null },
          maxAttempts: { type: Number, default: null, min: 1 },
          timeLimit: { type: Number, default: null, min: 1 },
        },
      ],
      validate: {
        // findByIdAndUpdate'da `this` — Query, u yerda quiz.service o'zi tekshiradi
        validator(arr) {
          if (this instanceof mongoose.Query || this.audience === 'teachers') return true;
          return Array.isArray(arr) && arr.length > 0;
        },
        message: 'Kamida 1 ta sinf tanlanishi shart',
      },
    },

    //comments
    // Quiz darajasidagi umumiy sana-vaqt oralig'i — targetGrades ichidagi biror
    // yozuvda o'zining availableFrom/availableUntil'i bo'lmasa, shu oraliq qo'llaniladi.
    // Ikkalasi ham ixtiyoriy — bo'sh bo'lsa cheklov yo'q. Faqat "boshlash" (start)
    // amalini cheklaydi, allaqachon boshlangan attempt oraliq tugagach ham submit qilinaveradi.
    availableFrom: {
      type: Date,
      default: null,
    },

    availableUntil: {
      type: Date,
      default: null,
    },

    isActive: {
      type: Boolean,
      default: false,
    },

    // Test vaqtida ko'chirishga qarshi nazorat (anti-cheat). Brauzer Alt+Tab / Ctrl+T'ni
    // bloklay olmaydi — shuning uchun frontend o'quvchi test oynasidan chiqqanini
    // (boshqa tab/oyna, to'liq ekrandan chiqish) aniqlaydi va attempt.violations'ga yozadi.
    // maxViolations — shuncha qoidabuzarlikdan keyin test avtomatik yakunlanadi
    // (0 — avtomatik yakunlanmaydi, faqat ogohlantiriladi va o'qituvchiga ko'rsatiladi)
    // Har bir urinishda o'quvchiga tushadigan savollar soni: testdagi savollardan
    // tasodifiy tanlanadi (o'quvchilar bir-biridan ko'chirmasligi uchun).
    // null — barcha savollar beriladi
    questionsPerAttempt: { type: Number, default: null, min: 1 },

    antiCheat: {
      enabled: { type: Boolean, default: true },
      maxViolations: { type: Number, default: 3, min: 0, max: 20 },
    },
  },
  { timestamps: true }
);

quizSchema.pre('save', async function () {
  if (this.targetType !== 'standalone' && !this.targetId) {
    throw new Error('Course yoki Lesson uchun targetId kiritilishi shart');
  }
  if (this.targetType === 'standalone') {
    this.targetId = null;
  }
});

module.exports = mongoose.model('Quiz', quizSchema);
