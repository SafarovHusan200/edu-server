// src/modules/psych-tests/psychTestSchedule.js
// Test qaysi sinfga va qachon ochiq. Cheklov faqat o'quvchiga tegishli: boshqaruvchi
// (va boshqa xodimlar) testni istalgan payt ochib ko'ra oladi.

const ApiError = require('../../utils/ApiError');

// Muddat tugashidan oldin boshlagan o'quvchi javoblarini yo'qotmasin. Boshlangan vaqt
// saqlanmaydi, shuning uchun topshirish muddatdan keyin yana shuncha vaqt qabul qilinadi
const SUBMIT_GRACE_MS = 60 * 60 * 1000;

const formatTashkentTime = (date) =>
  new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'Asia/Tashkent',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);

const gradeLabel = ({ number, letter }) => (letter ? `${number}-${letter}` : `${number}-sinf`);

// Aniq parallel (9-A) butun sinfdan (9) ustun: 9-A uchun alohida vaqt qo'yish mumkin bo'lsin
const findTargetGrade = (test, grade) => {
  const sameNumber = test.targetGrades.filter((g) => g.number === grade?.number);
  return (
    sameNumber.find((g) => g.letter && g.letter === grade.letter) ??
    sameNumber.find((g) => !g.letter) ??
    null
  );
};

// Sinfning o'z sozlamasi, bo'lmasa testning umumiysi. null — cheklov yo'q
const settingsOf = (test, target) => ({
  availableFrom: target?.availableFrom ?? test.availableFrom ?? null,
  availableUntil: target?.availableUntil ?? test.availableUntil ?? null,
  maxAttempts: target?.maxAttempts ?? test.maxAttempts ?? null,
  timeLimit: target?.timeLimit ?? test.timeLimit ?? null,
});

/**
 * @returns {{ allowed: boolean, status: 'open'|'upcoming'|'closed', availableFrom: Date|null,
 *   availableUntil: Date|null, maxAttempts: number|null, timeLimit: number|null }}
 *   allowed=false — test o'quvchining sinfiga berilmagan. targetGrades bo'sh bo'lsa hamma sinfga ochiq
 */
const getAccess = (rawTest, user, now = new Date()) => {
  // Bu maydonlar qo'shilishidan oldin yaratilgan testda (lean) targetGrades yo'q
  const test = { ...(rawTest.toObject?.() ?? rawTest) };
  test.targetGrades ??= [];
  if (user.role !== 'student') {
    return { allowed: true, status: 'open', ...settingsOf({}, null) };
  }
  const target = findTargetGrade(test, user.grade);
  const allowed = test.targetGrades.length === 0 || Boolean(target);
  const settings = settingsOf(test, target);
  const { availableFrom, availableUntil } = settings;
  let status = 'open';
  if (!allowed || (availableUntil && now > availableUntil)) status = 'closed';
  else if (availableFrom && now < availableFrom) status = 'upcoming';
  return { allowed, status, ...settings };
};

const assertAccess = (test, user, { graceMs = 0 } = {}) => {
  const { allowed, status, availableFrom, availableUntil } = getAccess(test, user);
  if (!allowed) throw new ApiError(403, 'Bu test sizning sinfingiz uchun emas');
  if (status === 'upcoming') {
    throw new ApiError(
      400,
      `Test hali ochilmagan. Ochilish vaqti: ${formatTashkentTime(availableFrom)} (Toshkent vaqti)`
    );
  }
  if (status === 'closed' && Date.now() > availableUntil.getTime() + graceMs) {
    throw new ApiError(
      400,
      `Test muddati tugagan. Muddat: ${formatTashkentTime(availableUntil)} (Toshkent vaqti)`
    );
  }
};

// Sinfning o'z vaqti bilan umumiy vaqt aralashganda ham oraliq to'g'ri bo'lishi kerak
const assertSchedule = (test) => {
  const check = (label, { availableFrom, availableUntil }) => {
    if (availableFrom && availableUntil && availableUntil <= availableFrom) {
      throw new ApiError(400, `${label}tugash vaqti ochilish vaqtidan keyin bo'lishi kerak`);
    }
  };
  check('Test ', settingsOf(test, null));

  const seen = new Set();
  test.targetGrades.forEach((target) => {
    const label = gradeLabel(target);
    if (seen.has(label)) throw new ApiError(400, `${label} ikki marta tanlangan`);
    seen.add(label);
    check(`${label}: `, settingsOf(test, target));
  });
};

module.exports = { getAccess, assertAccess, assertSchedule, SUBMIT_GRACE_MS };
