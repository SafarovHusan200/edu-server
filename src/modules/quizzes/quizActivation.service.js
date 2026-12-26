// src/modules/quizzes/quizActivation.service.js
// Standart tarifdagi o'qituvchi haftasiga STANDARD_WEEKLY_QUIZ_ACTIVATIONS ta YANGI testni
// faollashtira oladi. Premium o'qituvchi va admin/superadmin uchun cheklov yo'q.
// Har bir test umrida bir marta sanaladi — o'chirib qayta yoqish limitni yemaydi.

const QuizActivation = require('./quizActivation.model');
const QuizAttempt = require('../quiz-attempts/quizAttempt.model');
const User = require('../users/user.model');
const ApiError = require('../../utils/ApiError');
const { isUnlimited } = require('../tool-usage/toolUsage.service');
const { STANDARD_WEEKLY_QUIZ_ACTIVATIONS } = require('../../config/quizRules');

const DAY_MS = 24 * 60 * 60 * 1000;
const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000; // UTC+5, yozgi vaqt yo'q

// Joriy hafta (dushanba–yakshanba) Toshkent vaqti bo'yicha
const currentWeek = (now = Date.now()) => {
  const today = Math.floor((now + TASHKENT_OFFSET_MS) / DAY_MS) * DAY_MS;
  const daysSinceMonday = (new Date(today).getUTCDay() + 6) % 7;
  const monday = today - daysSinceMonday * DAY_MS;
  return {
    key: new Date(monday).toISOString().slice(0, 10),
    resetsAt: new Date(monday + 7 * DAY_MS - TASHKENT_OFFSET_MS),
  };
};

const getActivationUsage = async (user) => {
  const { key, resetsAt } = currentWeek();
  const unlimited = isUnlimited(user);
  const used = await QuizActivation.countDocuments({ user: user._id, week: key });
  return {
    unlimited,
    limit: STANDARD_WEEKLY_QUIZ_ACTIVATIONS,
    used,
    remaining: unlimited ? null : Math.max(0, STANDARD_WEEKLY_QUIZ_ACTIVATIONS - used),
    resetsAt,
  };
};

const record = (quiz, week) =>
  QuizActivation.updateOne(
    { quiz: quiz._id },
    { $setOnInsert: { user: quiz.createdBy, quiz: quiz._id, week } },
    { upsert: true }
  );

// Yozuvi yo'q, lekin urinishi bor test limitdan oldin faol bo'lgan — yangi emas
const wasActivatedBefore = async (quiz) =>
  Boolean(
    (await QuizActivation.exists({ quiz: quiz._id })) || (await QuizAttempt.exists({ quiz: quiz._id }))
  );

// Test faollashtirilishidan OLDIN chaqiriladi. Limit tugagan bo'lsa 403 PREMIUM_REQUIRED.
const assertCanActivate = async (quiz) => {
  if (await wasActivatedBefore(quiz)) return;
  const user = await User.findById(quiz.createdBy).select('role tarif premiumExpiresAt');
  const usage = await getActivationUsage(user);
  if (usage.unlimited || usage.remaining > 0) return;

  const [year, month, day] = new Date(usage.resetsAt.getTime() + TASHKENT_OFFSET_MS)
    .toISOString()
    .slice(0, 10)
    .split('-');
  throw new ApiError(
    403,
    `Standart tarifda haftasiga ${usage.limit} ta yangi testni faollashtirish mumkin. Keyingisini ${day}.${month}.${year} dan yoqasiz, Premium bilan esa hoziroq`,
    'PREMIUM_REQUIRED'
  );
};

// Faollashtirish muvaffaqiyatli saqlangandan KEYIN chaqiriladi
const recordActivation = async (quiz) => {
  if (await wasActivatedBefore(quiz)) return;
  await record(quiz, currentWeek().key);
};

// Limitdan oldin yoqilgan (yozuvsiz) test o'chirilganda: keyin qayta yoqilsa yangi sanalmasin
const recordLegacy = (quiz) => record(quiz, null);

module.exports = { currentWeek, getActivationUsage, assertCanActivate, recordActivation, recordLegacy };
