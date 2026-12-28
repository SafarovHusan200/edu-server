// src/modules/stats/stats.service.js
// Bir nechta resurs (Course, Enrollment, Payment, Quiz) kesib o'tadigan agregat
// statistika — shu sababli alohida modul, biror bitta resursga tegishli emas.

const mongoose = require('mongoose');
const Course = require('../courses/course.model');
const Enrollment = require('../enrollment/enrollment.model');
const Payment = require('../payment/payment.model');
const Quiz = require('../quizzes/quiz.model');
const QuizAttempt = require('../quiz-attempts/quizAttempt.model');
const Lesson = require('../lessons/lesson.model');
const Book = require('../books/book.model');
const User = require('../users/user.model');
const RewardRedemption = require('../rewards/redemption.model');
const Certificate = require('../certificates/certificate.model');
const { getPagination, buildMeta } = require('../../utils/paginate');
const { ACTIVITY_WEIGHTS } = require('../../config/teacherActivity');
const {
  buildStudentGradeFilter,
  findMatchingTargetGrade,
  getEffectiveAvailability,
  getEffectiveMaxAttempts,
} = require('../quizzes/quiz.service');

const toObjectId = (id) => new mongoose.Types.ObjectId(String(id));

// Asia/Tashkent — doim UTC+5, DST yo'q — shuning uchun oddiy soat qo'shish/ayirish
// bilan "Toshkent oyi boshlanishi"ning haqiqiy UTC lahzasini aniq hisoblash mumkin
const getTashkentMonthStart = (date = new Date()) => {
  const shifted = new Date(date.getTime() + 5 * 60 * 60 * 1000);
  const monthStartShifted = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), 1));
  return new Date(monthStartShifted.getTime() - 5 * 60 * 60 * 1000);
};

// GET /stats/teacher — login qilgan teacherning barcha kurslari bo'yicha umumiy dashboard
const getTeacherStats = async (teacherId) => {
  const courses = await Course.find({ teacher: teacherId }).select('_id isPublished ratingAvg ratingCount');
  const courseIds = courses.map((c) => c._id);

  const totalCourses = courses.length;
  const totalPublished = courses.filter((c) => c.isPublished).length;

  const ratedCourses = courses.filter((c) => c.ratingCount > 0);
  const ratingWeightSum = ratedCourses.reduce((sum, c) => sum + c.ratingAvg * c.ratingCount, 0);
  const ratingCountSum = ratedCourses.reduce((sum, c) => sum + c.ratingCount, 0);
  const avgRating = ratingCountSum > 0 ? Math.round((ratingWeightSum / ratingCountSum) * 10) / 10 : 0;

  const [totalStudents, revenueAgg, myQuizzes] = await Promise.all([
    Enrollment.distinct('student', { course: { $in: courseIds }, status: { $ne: 'cancelled' } }),
    Payment.aggregate([
      { $match: { course: { $in: courseIds }, purpose: 'course', status: 'success' } },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]),
    Quiz.find({ createdBy: teacherId }).select('audience').lean(),
  ]);

  // Natijalar — faqat o'quvchilarniki (o'qituvchilarga berilgan testlar kirmaydi)
  const quizIds = myQuizzes.filter((q) => q.audience !== 'teachers').map((q) => q._id);
  const [quizStatsAgg] = await QuizAttempt.aggregate([
    { $match: { quiz: { $in: quizIds }, status: { $in: ['submitted', 'reviewed'] } } },
    {
      $group: {
        _id: null,
        avgScore: { $avg: '$scorePercent' },
        totalAttempts: { $sum: 1 },
        passedCount: { $sum: { $cond: ['$passed', 1, 0] } },
      },
    },
  ]);

  return {
    courses: {
      total: totalCourses,
      published: totalPublished,
    },
    students: {
      total: totalStudents.length,
    },
    rating: {
      avg: avgRating,
      count: ratingCountSum,
    },
    revenue: {
      total: revenueAgg[0]?.total ?? 0,
    },
    quizzes: {
      totalQuizzes: myQuizzes.length,
      totalAttempts: quizStatsAgg?.totalAttempts ?? 0,
      avgScore: quizStatsAgg?.avgScore ? Math.round(quizStatsAgg.avgScore) : 0,
      passRate:
        quizStatsAgg?.totalAttempts > 0
          ? Math.round((quizStatsAgg.passedCount / quizStatsAgg.totalAttempts) * 100)
          : 0,
    },
  };
};

// GET /stats/top-teachers — platformadagi eng faol o'qituvchilar reytingi.
// "Faollik balli" (activityScore) — yaratilgan kurs/test/dars/kitob sonining
// og'irliklangan yig'indisi (config/teacherActivity.js'dagi ACTIVITY_WEIGHTS).
// O'quvchilar soni va o'rtacha reyting balga KIRMAYDI — ular faqat qo'shimcha
// ko'rsatkich sifatida ko'rsatiladi (sifat/ta'sir haqida tasavvur berish uchun).
// Har bir kontent turi bo'yicha alohida $group orqali hisoblanadi (N+1 emas —
// teacherlar soni qancha bo'lishidan qat'i nazar, doim sobit son so'rov).
const getTopTeachers = async ({ page, limit }, requesterId, requesterRole) => {
  const { skip, limit: pageLimit, page: currentPage } = getPagination({ page, limit });

  const [courseCounts, quizCounts, bookCounts, lessonCounts, studentCounts, ratingAgg, teachers] =
    await Promise.all([
      Course.aggregate([{ $group: { _id: '$teacher', count: { $sum: 1 } } }]),
      Quiz.aggregate([{ $group: { _id: '$createdBy', count: { $sum: 1 } } }]),
      Book.aggregate([{ $group: { _id: '$uploadedBy', count: { $sum: 1 } } }]),
      // Lesson'da teacher maydoni yo'q — Course orqali $lookup bilan topiladi
      Lesson.aggregate([
        { $lookup: { from: 'courses', localField: 'course', foreignField: '_id', as: 'c' } },
        { $unwind: '$c' },
        { $group: { _id: '$c.teacher', count: { $sum: 1 } } },
      ]),
      // Har bir teacher uchun NOYOB o'quvchilar soni (bir student bir nechta
      // kursga yozilgan bo'lsa ham bir marta hisoblanadi)
      Enrollment.aggregate([
        { $match: { status: { $in: ['active', 'completed'] } } },
        { $lookup: { from: 'courses', localField: 'course', foreignField: '_id', as: 'c' } },
        { $unwind: '$c' },
        { $group: { _id: '$c.teacher', students: { $addToSet: '$student' } } },
        { $project: { count: { $size: '$students' } } },
      ]),
      Course.aggregate([
        { $match: { ratingCount: { $gt: 0 } } },
        {
          $group: {
            _id: '$teacher',
            weightedSum: { $sum: { $multiply: ['$ratingAvg', '$ratingCount'] } },
            totalRatings: { $sum: '$ratingCount' },
          },
        },
      ]),
      User.find({ role: 'teacher' }).select('name avatar'),
    ]);

  const toCountMap = (arr) => new Map(arr.map((x) => [x._id?.toString(), x.count]));
  const courseMap = toCountMap(courseCounts);
  const quizMap = toCountMap(quizCounts);
  const bookMap = toCountMap(bookCounts);
  const lessonMap = toCountMap(lessonCounts);
  const studentMap = toCountMap(studentCounts);
  const ratingMap = new Map(
    ratingAgg.map((r) => [r._id?.toString(), Math.round((r.weightedSum / r.totalRatings) * 10) / 10])
  );

  const rows = teachers.map((teacher) => {
    const id = teacher._id.toString();
    const coursesCount = courseMap.get(id) ?? 0;
    const quizzesCount = quizMap.get(id) ?? 0;
    const lessonsCount = lessonMap.get(id) ?? 0;
    const booksCount = bookMap.get(id) ?? 0;

    const activityScore =
      coursesCount * ACTIVITY_WEIGHTS.course +
      quizzesCount * ACTIVITY_WEIGHTS.quiz +
      lessonsCount * ACTIVITY_WEIGHTS.lesson +
      booksCount * ACTIVITY_WEIGHTS.book;

    return {
      _id: teacher._id,
      name: teacher.name,
      avatar: teacher.avatar,
      coursesCount,
      quizzesCount,
      lessonsCount,
      booksCount,
      studentsCount: studentMap.get(id) ?? 0,
      avgRating: ratingMap.get(id) ?? 0,
      activityScore,
    };
  });

  // Ball bo'yicha, teng bo'lsa o'quvchilar soni bo'yicha ajratiladi
  rows.sort((a, b) => b.activityScore - a.activityScore || b.studentsCount - a.studentsCount);

  const total = rows.length;
  const paged = rows.slice(skip, skip + pageLimit).map((row, index) => ({
    rank: skip + index + 1,
    ...row,
  }));

  // "Mening o'rnim" — ro'yxat qaysi sahifada bo'lishidan qat'i nazar, o'qituvchi
  // o'z o'rnini ko'rishi uchun (rows allaqachon activityScore bo'yicha saralangan)
  let me = null;
  if (requesterRole === 'teacher') {
    const index = rows.findIndex((row) => row._id.toString() === requesterId?.toString());
    if (index !== -1) {
      me = { rank: index + 1, activityScore: rows[index].activityScore };
    }
  }

  return { teachers: paged, me, meta: buildMeta(total, currentPage, pageLimit) };
};

// GET /stats/admin — admin/superadmin dashboard: 7 ta alohida so'rov o'rniga bitta chaqiruv
const getAdminStats = async () => {
  const now = new Date();
  const monthStart = getTashkentMonthStart(now);

  const [students, teachers, pendingUsers, pendingRedemptions, activePremium, paymentsAgg] =
    await Promise.all([
      User.countDocuments({ role: 'student' }),
      User.countDocuments({ role: 'teacher' }),
      User.countDocuments({ isVerified: false }),
      RewardRedemption.countDocuments({ status: 'pending' }),
      // tarif='premium' bo'lsa-da, muddati chindan ham o'tmagan bo'lishi kerak —
      // downgradeIfPremiumExpired faqat login/authenticate vaqtida ishlaydi, shuning
      // uchun bazadagi tarif maydoni ba'zi userlarda eskirgan (stale) bo'lishi mumkin
      User.countDocuments({
        tarif: 'premium',
        $or: [{ premiumExpiresAt: null }, { premiumExpiresAt: { $gt: now } }],
      }),
      // Faqat tashqaridan (Multicard orqali) kirgan haqiqiy pul. Balansdan qilingan
      // to'lovlar (method='balance') — avval hamyonni to'ldirishda (purpose='wallet')
      // allaqachon hisoblangan pulning ichki sarfi, ularni qo'shsak ikki marta sanaladi.
      Payment.aggregate([
        { $match: { status: 'success', method: { $ne: 'balance' }, createdAt: { $gte: monthStart } } },
        { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } },
      ]),
    ]);

  return {
    students,
    teachers,
    pendingUsers,
    pendingRedemptions,
    activePremium,
    paymentsThisMonth: {
      total: paymentsAgg[0]?.total ?? 0,
      count: paymentsAgg[0]?.count ?? 0,
    },
  };
};

// To'lovlar diagrammasi uchun: oxirgi N ta Toshkent kalendar oyi (yoki kuni) bo'yicha
// muvaffaqiyatli to'lovlar (tiyinda), maqsad (purpose) kesimida. getAdminStats bilan bir xil
// qoida: balansdan qilingan to'lovlar hisobga olinmaydi (ikki marta sanalmasligi uchun).
// To'lovsiz davrlar ham 0 bilan qaytadi — diagramma uzilmasligi uchun.
const PAYMENT_PURPOSES = ['wallet', 'course', 'premium', 'donation'];
const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;
const pad2 = (n) => String(n).padStart(2, '0');

// unit: 'month' → kalitlar "2026-12", 'day' → "2026-12-04"
const getPaymentsTimeline = async (unit, count) => {
  const shiftedNow = new Date(Date.now() + TASHKENT_OFFSET_MS);
  const y = shiftedNow.getUTCFullYear();
  const m = shiftedNow.getUTCMonth();
  const d = shiftedNow.getUTCDate();
  // "Toshkent vaqti UTC sifatida" ko'rinishidagi i-davr boshlanishi
  const periodStart = (i) =>
    unit === 'month'
      ? new Date(Date.UTC(y, m - (count - 1) + i, 1))
      : new Date(Date.UTC(y, m, d - (count - 1) + i));
  const keyOf = (date) =>
    unit === 'month'
      ? `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}`
      : `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;

  const from = new Date(periodStart(0).getTime() - TASHKENT_OFFSET_MS);
  const format = unit === 'month' ? '%Y-%m' : '%Y-%m-%d';

  const agg = await Payment.aggregate([
    { $match: { status: 'success', method: { $ne: 'balance' }, createdAt: { $gte: from } } },
    {
      $group: {
        _id: {
          key: { $dateToString: { format, date: '$createdAt', timezone: '+05:00' } },
          purpose: '$purpose',
        },
        total: { $sum: '$amount' },
        count: { $sum: 1 },
      },
    },
  ]);

  const field = unit === 'month' ? 'month' : 'date';
  const rows = [];
  const byKey = new Map();
  for (let i = 0; i < count; i += 1) {
    const key = keyOf(periodStart(i));
    const row = { [field]: key, total: 0, count: 0 };
    PAYMENT_PURPOSES.forEach((p) => {
      row[p] = 0;
    });
    rows.push(row);
    byKey.set(key, row);
  }

  agg.forEach(({ _id, total, count: c }) => {
    const row = byKey.get(_id.key);
    if (!row) return;
    const purpose = PAYMENT_PURPOSES.includes(_id.purpose) ? _id.purpose : 'wallet';
    row[purpose] += total;
    row.total += total;
    row.count += c;
  });

  return rows;
};

// GET /stats/payments-monthly?months=12 — 1..36 oy
const getMonthlyPayments = async ({ months } = {}) =>
  getPaymentsTimeline('month', Math.min(Math.max(parseInt(months, 10) || 12, 1), 36));

// GET /stats/payments-daily?days=30 — 1..90 kun
const getDailyPayments = async ({ days } = {}) =>
  getPaymentsTimeline('day', Math.min(Math.max(parseInt(days, 10) || 30, 1), 90));

// GET /stats/teacher/quizzes?days=30 — o'qituvchi testlarining davr bo'yicha natijalari:
// jamlanma, undan oldingi xuddi shunday davr, grafik nuqtalari va har bir test kesimi.
// Qoida getTeacherStats bilan bir xil: faqat topshirilgan urinishlar; kun — submittedAt,
// Toshkent kalendari bo'yicha. Davr bugunni ham o'z ichiga oladi.
const TEACHER_QUIZ_PERIODS = [7, 30, 90];
const DAY_MS = 24 * 60 * 60 * 1000;

const emptyTally = () => ({ attempts: 0, scoreSum: 0, passed: 0 });
const addToTally = (tally, row) => {
  tally.attempts += row.attempts;
  tally.scoreSum += row.scoreSum;
  tally.passed += row.passed;
};
// Urinish bo'lmasa null: "0%" bilan "ma'lumot yo'q" farqlanishi kerak
const tallyResult = ({ attempts, scoreSum, passed }) => ({
  attempts,
  avgScore: attempts ? Math.round(scoreSum / attempts) : null,
  passRate: attempts ? Math.round((passed / attempts) * 100) : null,
});

const getTeacherQuizTrends = async (teacherId, days) => {
  // "Toshkent vaqti UTC sifatida" ko'rinishidagi bugungi kun boshi
  const today = Math.floor((Date.now() + TASHKENT_OFFSET_MS) / DAY_MS) * DAY_MS;
  const start = today - (days - 1) * DAY_MS;
  const previousStart = start - days * DAY_MS;
  const keyOf = (ms) => new Date(ms).toISOString().slice(0, 10);

  const quizIds = await Quiz.find({ createdBy: teacherId, audience: { $ne: 'teachers' } }).distinct('_id');
  const rows = await QuizAttempt.aggregate([
    {
      $match: {
        quiz: { $in: quizIds },
        status: { $in: ['submitted', 'reviewed'] },
        submittedAt: { $gte: new Date(previousStart - TASHKENT_OFFSET_MS) },
      },
    },
    {
      $group: {
        _id: {
          quiz: '$quiz',
          date: { $dateToString: { format: '%Y-%m-%d', date: '$submittedAt', timezone: '+05:00' } },
        },
        attempts: { $sum: 1 },
        scoreSum: { $sum: '$scorePercent' },
        passed: { $sum: { $cond: ['$passed', 1, 0] } },
      },
    },
  ]);

  // 90 kun haftalarga bo'linadi (oxirgisi bugun tugaydi, birinchisi qisqaroq bo'lishi mumkin)
  const bucket = days > 30 ? 'week' : 'day';
  const size = bucket === 'week' ? 7 : 1;
  const buckets = [];
  for (let end = today; end >= start; end -= size * DAY_MS) {
    const from = Math.max(start, end - (size - 1) * DAY_MS);
    buckets.unshift({ from, to: end, tally: emptyTally() });
  }

  const summary = emptyTally();
  const previous = emptyTally();
  const byQuiz = new Map();
  rows.forEach((row) => {
    const day = Date.parse(`${row._id.date}T00:00:00Z`);
    if (day < start) {
      addToTally(previous, row);
      return;
    }
    const target = buckets.find((b) => day >= b.from && day <= b.to);
    if (!target) return;
    addToTally(target.tally, row);
    addToTally(summary, row);
    const quizKey = row._id.quiz.toString();
    if (!byQuiz.has(quizKey)) byQuiz.set(quizKey, emptyTally());
    addToTally(byQuiz.get(quizKey), row);
  });

  return {
    days,
    bucket,
    summary: tallyResult(summary),
    previous: tallyResult(previous),
    timeline: buckets.map((b) => ({ from: keyOf(b.from), to: keyOf(b.to), ...tallyResult(b.tally) })),
    // Faqat shu davrda ishlangan testlar
    quizzes: [...byQuiz].map(([quiz, tally]) => ({ quiz, ...tallyResult(tally) })),
  };
};

// Studentning sinfiga mos, hozir ochiq (isActive + availableFrom/Until) va urinishi
// qolgan testlar soni. Oraliq va maxAttempts har bir targetGrades yozuvida alohida
// bo'lishi mumkin, shuning uchun nomzodlar DB'da sinf bo'yicha filtrlanib, qolgani
// startAttempt bilan bir xil qoidalar asosida JS'da hisoblanadi.
const countActiveQuizzesForStudent = async (studentId, studentGrade) => {
  const gradeFilter = buildStudentGradeFilter(studentGrade);
  if (!gradeFilter) return 0;

  const quizzes = await Quiz.find({ isActive: true, ...gradeFilter })
    .select('targetGrades availableFrom availableUntil maxAttempts createdBy')
    .populate('createdBy', 'tarif');
  if (quizzes.length === 0) return 0;

  const attemptCounts = await QuizAttempt.aggregate([
    { $match: { quiz: { $in: quizzes.map((q) => q._id) }, student: toObjectId(studentId) } },
    { $group: { _id: '$quiz', count: { $sum: 1 } } },
  ]);
  const attemptMap = new Map(attemptCounts.map((a) => [a._id.toString(), a.count]));

  const now = new Date();
  return quizzes.filter((quiz) => {
    const matchedGrade = findMatchingTargetGrade(quiz, studentGrade);
    if (!matchedGrade) return false;
    const { availableFrom, availableUntil } = getEffectiveAvailability(quiz, matchedGrade);
    if (availableFrom && now < availableFrom) return false;
    if (availableUntil && now > availableUntil) return false;
    const maxAttempts = getEffectiveMaxAttempts(quiz, quiz.createdBy?.tarif, matchedGrade);
    return (attemptMap.get(quiz._id.toString()) ?? 0) < maxAttempts;
  }).length;
};

// GET /stats/student — o'quvchi dashboard
const getStudentStats = async (studentId) => {
  const [enrollments, certificatesCount, student] = await Promise.all([
    Enrollment.find({ student: studentId }).select('completedLessons'),
    Certificate.countDocuments({ student: studentId }),
    User.findById(studentId).select('grade diamonds'),
  ]);

  const completedLessons = enrollments.reduce((sum, e) => sum + e.completedLessons.length, 0);

  const rank = student
    ? (await User.countDocuments({ role: 'student', diamonds: { $gt: student.diamonds } })) + 1
    : null;

  const activeQuizzesCount = await countActiveQuizzesForStudent(studentId, student?.grade);

  return { completedLessons, certificatesCount, rank, activeQuizzesCount };
};

module.exports = {
  getTeacherStats,
  getTopTeachers,
  getAdminStats,
  getMonthlyPayments,
  getDailyPayments,
  TEACHER_QUIZ_PERIODS,
  getTeacherQuizTrends,
  getStudentStats,
};
