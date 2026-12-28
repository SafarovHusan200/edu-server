// src/modules/reports/report.service.js
// Direktor hisobotlari (faqat o'qish): o'quvchilar va o'qituvchilar ko'rsatkichlari,
// sinf bo'yicha jamlanma, sinf test jurnali va ularning PDF / Excel ko'rinishi.
//
// Davr (`days`) test natijalari va faollikka qo'llanadi; kurs o'zlashtirishi va yaratilgan
// kontent — hozirgi holat (davrdan qat'i nazar).

const mongoose = require('mongoose');
const User = require('../users/user.model');
const Quiz = require('../quizzes/quiz.model');
const QuizAttempt = require('../quiz-attempts/quizAttempt.model');
const Enrollment = require('../enrollment/enrollment.model');
const Course = require('../courses/course.model');
const Lesson = require('../lessons/lesson.model');
const Certificate = require('../certificates/certificate.model');
const DailyActive = require('../monitoring/dailyActive.model');
const ToolUse = require('../tool-usage/toolUse.model');
const LiveQuiz = require('../live-quiz/liveQuiz.model');
const BoardLesson = require('../board-lessons/boardLesson.model');
const ZakovatSet = require('../zakovat/zakovat.model');
const ApiError = require('../../utils/ApiError');
const { escapeRegex } = require('../../utils/escapeRegex');
const { getPagination, buildMeta } = require('../../utils/paginate');
const { getTashkentDateString } = require('../../utils/tashkentDate');
const { renderTable, fmtDateTime, fmtDate, fmtPercent, fmtNum } = require('../../utils/tableExport');
const { textWidth, pageTableWidth } = require('../../utils/pdfTable');

const DAY_MS = 24 * 60 * 60 * 1000;
const DONE_STATUSES = ['submitted', 'reviewed'];
const EXPORT_MAX = 3000;

// ---------- yordamchilar ----------

const period = (days) => ({
  days,
  since: new Date(Date.now() - days * DAY_MS),
  sinceDate: getTashkentDateString(-(days - 1)),
});

const round1 = (n) => (n === null || n === undefined ? null : Math.round(n * 10) / 10);

const gradeLabel = (grade) => (grade?.number ? `${grade.number}-${grade.letter ?? ''}` : '');

// "5-A" / "5" ko'rinishidagi sinf filtri
const gradeFilter = ({ gradeNumber, gradeLetter }) => {
  const filter = {};
  if (gradeNumber) filter['grade.number'] = Number(gradeNumber);
  if (gradeLetter) filter['grade.letter'] = gradeLetter;
  return filter;
};

const searchFilter = (search) => {
  const term = typeof search === 'string' ? search.trim() : '';
  if (!term) return {};
  const regex = { $regex: escapeRegex(term), $options: 'i' };
  return { $or: [{ name: regex }, { phone: regex }] };
};

const toMap = (rows, key = '_id') => new Map(rows.map((r) => [String(r[key]), r]));

// ---------- o'quvchi ko'rsatkichlari ----------

// Berilgan o'quvchilar uchun: testlar (davr ichida), kurslar (hozirgi holat), sertifikatlar,
// faol kunlar (davr ichida). Natija — Map<studentId, metrics>
const studentMetrics = async (studentIds, { since, sinceDate }) => {
  if (studentIds.length === 0) return new Map();
  const ids = studentIds.map((id) => new mongoose.Types.ObjectId(String(id)));

  const [attempts, enrollments, certificates, active] = await Promise.all([
    QuizAttempt.aggregate([
      { $match: { student: { $in: ids }, status: { $in: DONE_STATUSES }, submittedAt: { $gte: since } } },
      {
        $group: {
          _id: '$student',
          attempts: { $sum: 1 },
          avgScore: { $avg: '$scorePercent' },
          passed: { $sum: { $cond: ['$passed', 1, 0] } },
          lastAt: { $max: '$submittedAt' },
        },
      },
    ]),
    Enrollment.aggregate([
      { $match: { student: { $in: ids }, status: { $ne: 'cancelled' } } },
      {
        $group: {
          _id: '$student',
          courses: { $sum: 1 },
          avgProgress: { $avg: '$progress' },
          completed: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } },
        },
      },
    ]),
    Certificate.aggregate([{ $match: { student: { $in: ids } } }, { $group: { _id: '$student', n: { $sum: 1 } } }]),
    DailyActive.aggregate([
      { $match: { user: { $in: ids }, date: { $gte: sinceDate } } },
      { $group: { _id: '$user', days: { $sum: 1 } } },
    ]),
  ]);

  const a = toMap(attempts);
  const e = toMap(enrollments);
  const c = toMap(certificates);
  const d = toMap(active);

  return new Map(
    studentIds.map((id) => {
      const key = String(id);
      const at = a.get(key);
      const en = e.get(key);
      return [
        key,
        {
          attempts: at?.attempts ?? 0,
          avgScore: at ? round1(at.avgScore) : null,
          passed: at?.passed ?? 0,
          lastAttemptAt: at?.lastAt ?? null,
          courses: en?.courses ?? 0,
          avgProgress: en ? round1(en.avgProgress) : null,
          completedCourses: en?.completed ?? 0,
          certificates: c.get(key)?.n ?? 0,
          activeDays: d.get(key)?.days ?? 0,
        },
      ];
    })
  );
};

const studentRow = (user, m) => ({
  _id: user._id,
  name: user.name,
  phone: user.phone,
  grade: user.grade ?? null,
  diamonds: user.diamonds ?? 0,
  lastLogin: user.lastLogin ?? null,
  isBlocked: !!user.isBlocked,
  ...m,
});

const STUDENT_SELECT = 'name phone grade diamonds lastLogin isBlocked';
const STUDENT_SORT = { 'grade.number': 1, 'grade.letter': 1, name: 1 };

// Hisobotlarda faqat amaldagi o'quvchilar: admin tasdiqlagan va bloklanmagan
const ACTIVE_STUDENT = { role: 'student', isVerified: true, isBlocked: { $ne: true } };

// GET /reports/students
const listStudents = async ({ page, limit, search, gradeNumber, gradeLetter, days }) => {
  const p = period(days);
  const { skip, limit: pageLimit, page: currentPage } = getPagination({ page, limit });
  const filter = { ...ACTIVE_STUDENT, ...gradeFilter({ gradeNumber, gradeLetter }), ...searchFilter(search) };

  const [users, total] = await Promise.all([
    User.find(filter).select(STUDENT_SELECT).sort(STUDENT_SORT).skip(skip).limit(pageLimit).lean(),
    User.countDocuments(filter),
  ]);
  const metrics = await studentMetrics(users.map((u) => u._id), p);

  return {
    students: users.map((u) => studentRow(u, metrics.get(String(u._id)))),
    meta: buildMeta(total, currentPage, pageLimit),
    days: p.days,
  };
};

// GET /reports/students/:id
const getStudentReport = async (studentId, { days }) => {
  const p = period(days);
  const user = await User.findOne({ _id: studentId, role: 'student' }).select(`${STUDENT_SELECT} createdAt`).lean();
  if (!user) throw new ApiError(404, "O'quvchi topilmadi");

  const [metrics, attempts, enrollments] = await Promise.all([
    studentMetrics([user._id], p),
    QuizAttempt.find({ student: user._id, status: { $in: DONE_STATUSES }, submittedAt: { $gte: p.since } })
      .select('quiz scorePercent passed submittedAt attemptNumber status')
      .populate({ path: 'quiz', select: 'title createdBy', populate: { path: 'createdBy', select: 'name' } })
      .sort({ submittedAt: -1 })
      .limit(50)
      .lean(),
    Enrollment.find({ student: user._id, status: { $ne: 'cancelled' } })
      .select('course status progress enrolledAt')
      .populate({ path: 'course', select: 'title teacher', populate: { path: 'teacher', select: 'name' } })
      .sort({ enrolledAt: -1 })
      .lean(),
  ]);

  return {
    student: { ...studentRow(user, metrics.get(String(user._id))), createdAt: user.createdAt },
    attempts: attempts.map((a) => ({
      _id: a._id,
      quiz: a.quiz ? { _id: a.quiz._id, title: a.quiz.title, teacher: a.quiz.createdBy?.name ?? null } : null,
      scorePercent: round1(a.scorePercent),
      passed: !!a.passed,
      status: a.status,
      attemptNumber: a.attemptNumber,
      submittedAt: a.submittedAt,
    })),
    courses: enrollments.map((en) => ({
      _id: en._id,
      course: en.course ? { _id: en.course._id, title: en.course.title, teacher: en.course.teacher?.name ?? null } : null,
      status: en.status,
      progress: round1(en.progress ?? 0),
      enrolledAt: en.enrolledAt,
    })),
    days: p.days,
  };
};

// ---------- sinf bo'yicha jamlanma ----------

// GET /reports/overview — umumiy raqamlar va har bir sinf bo'yicha o'rtacha ko'rsatkichlar
const getOverview = async ({ days }) => {
  const p = period(days);
  const students = await User.find(ACTIVE_STUDENT).select('grade').lean();
  const metrics = await studentMetrics(students.map((s) => s._id), p);

  const classes = new Map();
  for (const s of students) {
    const label = gradeLabel(s.grade) || '—';
    if (!classes.has(label)) {
      classes.set(label, {
        grade: s.grade?.number ? { number: s.grade.number, letter: s.grade.letter ?? null } : null,
        label,
        students: 0,
        activeStudents: 0,
        attempts: 0,
        scoreSum: 0,
        scoreN: 0,
        progressSum: 0,
        progressN: 0,
        certificates: 0,
      });
    }
    const row = classes.get(label);
    const m = metrics.get(String(s._id));
    row.students += 1;
    if (m.activeDays > 0) row.activeStudents += 1;
    row.attempts += m.attempts;
    // O'rtacha — o'quvchilar o'rtachalarining o'rtachasi (har bir o'quvchi teng og'irlikda)
    if (m.avgScore !== null) {
      row.scoreSum += m.avgScore;
      row.scoreN += 1;
    }
    if (m.avgProgress !== null) {
      row.progressSum += m.avgProgress;
      row.progressN += 1;
    }
    row.certificates += m.certificates;
  }

  const classRows = [...classes.values()]
    .map(({ scoreSum, scoreN, progressSum, progressN, ...row }) => ({
      ...row,
      avgScore: scoreN ? round1(scoreSum / scoreN) : null,
      avgProgress: progressN ? round1(progressSum / progressN) : null,
    }))
    .sort(
      (a, b) =>
        (a.grade?.number ?? 99) - (b.grade?.number ?? 99) ||
        String(a.grade?.letter ?? '').localeCompare(String(b.grade?.letter ?? ''))
    );

  // O'qituvchilarga berilgan testlar o'quvchilar natijasiga qo'shilmaydi
  const teacherQuizIds = await Quiz.find({ audience: 'teachers' }).distinct('_id');
  const [teachers, activeTeachers, attemptTotals] = await Promise.all([
    User.countDocuments({ role: 'teacher' }),
    DailyActive.distinct('user', { role: 'teacher', date: { $gte: p.sinceDate } }).then((r) => r.length),
    QuizAttempt.aggregate([
      { $match: { quiz: { $nin: teacherQuizIds }, status: { $in: DONE_STATUSES }, submittedAt: { $gte: p.since } } },
      { $group: { _id: null, n: { $sum: 1 }, avg: { $avg: '$scorePercent' } } },
    ]),
  ]);

  return {
    days: p.days,
    totals: {
      students: students.length,
      activeStudents: classRows.reduce((s, r) => s + r.activeStudents, 0),
      teachers,
      activeTeachers,
      attempts: attemptTotals[0]?.n ?? 0,
      avgScore: attemptTotals[0] ? round1(attemptTotals[0].avg) : null,
    },
    classes: classRows,
  };
};

// ---------- o'qituvchi ko'rsatkichlari ----------

const countBy = async (Model, field, ids, extra = {}) =>
  toMap(await Model.aggregate([{ $match: { [field]: { $in: ids }, ...extra } }, { $group: { _id: `$${field}`, n: { $sum: 1 } } }]));

// Berilgan o'qituvchilar uchun: kontent (hozirgi holat), o'quvchilari natijasi va faollik (davr ichida)
const teacherMetrics = async (teacherIds, { since, sinceDate }) => {
  if (teacherIds.length === 0) return new Map();
  const ids = teacherIds.map((id) => new mongoose.Types.ObjectId(String(id)));

  const [courses, quizzes] = await Promise.all([
    Course.find({ teacher: { $in: ids } }).select('teacher isPublished').lean(),
    Quiz.find({ createdBy: { $in: ids } }).select('createdBy audience').lean(),
  ]);
  const courseOwner = new Map(courses.map((c) => [String(c._id), String(c.teacher)]));
  const quizOwner = new Map(quizzes.map((q) => [String(q._id), String(q.createdBy)]));
  const courseIds = courses.map((c) => c._id);
  const quizIds = quizzes.filter((q) => q.audience !== 'teachers').map((q) => q._id);

  const [lessons, enrollments, attempts, live, board, zakovat, tools, active] = await Promise.all([
    Lesson.aggregate([{ $match: { course: { $in: courseIds } } }, { $group: { _id: '$course', n: { $sum: 1 } } }]),
    Enrollment.aggregate([
      { $match: { course: { $in: courseIds }, status: { $ne: 'cancelled' } } },
      { $group: { _id: '$course', students: { $addToSet: '$student' }, progressSum: { $sum: '$progress' }, n: { $sum: 1 } } },
    ]),
    QuizAttempt.aggregate([
      { $match: { quiz: { $in: quizIds }, status: { $in: DONE_STATUSES }, submittedAt: { $gte: since } } },
      {
        $group: {
          _id: '$quiz',
          attempts: { $sum: 1 },
          scoreSum: { $sum: '$scorePercent' },
          passed: { $sum: { $cond: ['$passed', 1, 0] } },
          students: { $addToSet: '$student' },
        },
      },
    ]),
    countBy(LiveQuiz, 'createdBy', ids),
    countBy(BoardLesson, 'createdBy', ids),
    countBy(ZakovatSet, 'createdBy', ids),
    countBy(ToolUse, 'user', ids, { createdAt: { $gte: since } }),
    countBy(DailyActive, 'user', ids, { date: { $gte: sinceDate } }),
  ]);

  const base = () => ({
    courses: 0,
    publishedCourses: 0,
    lessons: 0,
    quizzes: 0,
    liveQuizzes: 0,
    boardLessons: 0,
    zakovatSets: 0,
    courseStudents: new Set(),
    progressSum: 0,
    progressN: 0,
    attempts: 0,
    scoreSum: 0,
    passed: 0,
    quizStudents: new Set(),
  });
  const acc = new Map(teacherIds.map((id) => [String(id), base()]));

  for (const c of courses) {
    const t = acc.get(String(c.teacher));
    t.courses += 1;
    if (c.isPublished) t.publishedCourses += 1;
  }
  for (const q of quizzes) acc.get(String(q.createdBy)).quizzes += 1;
  for (const l of lessons) {
    const t = acc.get(courseOwner.get(String(l._id)));
    if (t) t.lessons += l.n;
  }
  for (const e of enrollments) {
    const t = acc.get(courseOwner.get(String(e._id)));
    if (!t) continue;
    e.students.forEach((s) => t.courseStudents.add(String(s)));
    t.progressSum += e.progressSum ?? 0;
    t.progressN += e.n;
  }
  for (const a of attempts) {
    const t = acc.get(quizOwner.get(String(a._id)));
    if (!t) continue;
    t.attempts += a.attempts;
    t.scoreSum += a.scoreSum ?? 0;
    t.passed += a.passed;
    a.students.forEach((s) => t.quizStudents.add(String(s)));
  }

  return new Map(
    [...acc.entries()].map(([key, t]) => [
      key,
      {
        courses: t.courses,
        publishedCourses: t.publishedCourses,
        lessons: t.lessons,
        quizzes: t.quizzes,
        liveQuizzes: live.get(key)?.n ?? 0,
        boardLessons: board.get(key)?.n ?? 0,
        zakovatSets: zakovat.get(key)?.n ?? 0,
        courseStudents: t.courseStudents.size,
        avgCourseProgress: t.progressN ? round1(t.progressSum / t.progressN) : null,
        quizAttempts: t.attempts,
        quizStudents: t.quizStudents.size,
        avgQuizScore: t.attempts ? round1(t.scoreSum / t.attempts) : null,
        passRate: t.attempts ? round1((t.passed / t.attempts) * 100) : null,
        toolUses: tools.get(key)?.n ?? 0,
        activeDays: active.get(key)?.n ?? 0,
      },
    ])
  );
};

const TEACHER_SELECT = 'name phone lastLogin isBlocked tarif';

const teacherRow = (user, m) => ({
  _id: user._id,
  name: user.name,
  phone: user.phone,
  lastLogin: user.lastLogin ?? null,
  isBlocked: !!user.isBlocked,
  tarif: user.tarif,
  ...m,
});

// GET /reports/teachers
const listTeachers = async ({ page, limit, search, days }) => {
  const p = period(days);
  const { skip, limit: pageLimit, page: currentPage } = getPagination({ page, limit });
  const filter = { role: 'teacher', ...searchFilter(search) };

  const [users, total] = await Promise.all([
    User.find(filter).select(TEACHER_SELECT).sort({ name: 1 }).skip(skip).limit(pageLimit).lean(),
    User.countDocuments(filter),
  ]);
  const metrics = await teacherMetrics(users.map((u) => u._id), p);

  return {
    teachers: users.map((u) => teacherRow(u, metrics.get(String(u._id)))),
    meta: buildMeta(total, currentPage, pageLimit),
    days: p.days,
  };
};

// GET /reports/teachers/:id
const getTeacherReport = async (teacherId, { days }) => {
  const p = period(days);
  const user = await User.findOne({ _id: teacherId, role: 'teacher' }).select(`${TEACHER_SELECT} createdAt`).lean();
  if (!user) throw new ApiError(404, "O'qituvchi topilmadi");

  const [metrics, courses, quizzes] = await Promise.all([
    teacherMetrics([user._id], p),
    Course.find({ teacher: user._id }).select('title isPublished createdAt').sort({ createdAt: -1 }).lean(),
    Quiz.find({ createdBy: user._id }).select('title isActive targetGrades audience createdAt').sort({ createdAt: -1 }).lean(),
  ]);

  const [lessonCounts, enrollmentStats, attemptStats] = await Promise.all([
    Lesson.aggregate([{ $match: { course: { $in: courses.map((c) => c._id) } } }, { $group: { _id: '$course', n: { $sum: 1 } } }]),
    Enrollment.aggregate([
      { $match: { course: { $in: courses.map((c) => c._id) }, status: { $ne: 'cancelled' } } },
      {
        $group: {
          _id: '$course',
          students: { $sum: 1 },
          avgProgress: { $avg: '$progress' },
          completed: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } },
        },
      },
    ]),
    QuizAttempt.aggregate([
      { $match: { quiz: { $in: quizzes.filter((q) => q.audience !== 'teachers').map((q) => q._id) }, status: { $in: DONE_STATUSES }, submittedAt: { $gte: p.since } } },
      {
        $group: {
          _id: '$quiz',
          attempts: { $sum: 1 },
          avgScore: { $avg: '$scorePercent' },
          passed: { $sum: { $cond: ['$passed', 1, 0] } },
          students: { $addToSet: '$student' },
        },
      },
    ]),
  ]);
  const lc = toMap(lessonCounts);
  const es = toMap(enrollmentStats);
  const as = toMap(attemptStats);

  return {
    teacher: { ...teacherRow(user, metrics.get(String(user._id))), createdAt: user.createdAt },
    courses: courses.map((c) => {
      const e = es.get(String(c._id));
      return {
        _id: c._id,
        title: c.title,
        isPublished: !!c.isPublished,
        lessons: lc.get(String(c._id))?.n ?? 0,
        students: e?.students ?? 0,
        completed: e?.completed ?? 0,
        avgProgress: e ? round1(e.avgProgress) : null,
      };
    }),
    quizzes: quizzes.map((q) => {
      const a = as.get(String(q._id));
      return {
        _id: q._id,
        title: q.title,
        isActive: q.isActive !== false,
        targetGrades: (q.targetGrades ?? []).map(gradeLabel).filter(Boolean),
        attempts: a?.attempts ?? 0,
        students: a?.students.length ?? 0,
        avgScore: a ? round1(a.avgScore) : null,
        passRate: a ? round1((a.passed / a.attempts) * 100) : null,
      };
    }),
    days: p.days,
  };
};

// ---------- eksport (PDF / Excel) ----------
// Har bir eksport jadval tavsifini quradi, renderTable uni so'ralgan formatga aylantiradi.

const periodText = (days) => `Davr: oxirgi ${days} kun (testlar va faollik) · ${fmtDateTime(new Date())}`;

const classScope = ({ gradeNumber, gradeLetter }) =>
  gradeNumber ? `${gradeNumber}${gradeLetter ? `-${gradeLetter}` : ''} sinf` : 'Barcha sinflar';

// Sinf jamlanmasi
const exportOverview = async ({ days, format }) => {
  const o = await getOverview({ days });
  const t = o.totals;
  return renderTable(
    {
      title: "Maktab hisoboti — sinflar bo'yicha",
      subtitle: [
        `${fmtNum(t.students)} o'quvchi (${fmtNum(t.activeStudents)} faol)`,
        `${fmtNum(t.teachers)} o'qituvchi (${fmtNum(t.activeTeachers)} faol)`,
        `${fmtNum(t.attempts)} ta test, o'rtacha ${fmtPercent(t.avgScore)}`,
        periodText(o.days),
      ],
      sheetName: 'Sinflar',
      columns: [
        { key: 'label', label: 'Sinf', width: 6 },
        { key: 'students', label: "O'quvchilar", width: 8, type: 'int' },
        { key: 'activeStudents', label: 'Faol', width: 6, type: 'int' },
        { key: 'attempts', label: 'Testlar', width: 6, type: 'int' },
        { key: 'avgScore', label: "O'rtacha ball", width: 8, type: 'percent' },
        { key: 'avgProgress', label: "Kurs o'zlashtirish", width: 9, type: 'percent' },
        { key: 'certificates', label: 'Sertifikatlar', width: 8, type: 'int' },
      ],
      rows: o.classes.map((c) => ({ ...c, label: c.label === '—' ? "Sinfi yo'q" : c.label })),
    },
    format
  );
};

// O'quvchilar ro'yxati: bitta sinf, parallel yoki butun maktab (sinflar tartibida)
const exportStudents = async ({ search, gradeNumber, gradeLetter, days, format }) => {
  const p = period(days);
  const filter = { ...ACTIVE_STUDENT, ...gradeFilter({ gradeNumber, gradeLetter }), ...searchFilter(search) };
  const users = await User.find(filter).select(STUDENT_SELECT).sort(STUDENT_SORT).limit(EXPORT_MAX).lean();
  const metrics = await studentMetrics(users.map((u) => u._id), p);

  return renderTable(
    {
      title: `O'quvchilar hisoboti — ${classScope({ gradeNumber, gradeLetter })}`,
      subtitle: [
        `${fmtNum(users.length)} o'quvchi`,
        search ? `Qidiruv: «${String(search).trim()}»` : null,
        periodText(p.days),
      ],
      sheetName: "O'quvchilar",
      columns: [
        { key: 'no', label: '#', width: 3, type: 'int' },
        { key: 'name', label: "O'quvchi", width: 15 },
        { key: 'phone', label: 'Telefon', width: 8, pdf: false },
        { key: 'grade', label: 'Sinf', width: 4 },
        { key: 'attempts', label: 'Testlar', width: 5, type: 'int' },
        { key: 'avgScore', label: "O'rtacha ball", width: 7, type: 'percent' },
        { key: 'passed', label: "O'tgan", width: 5, type: 'int' },
        { key: 'courses', label: 'Kurslar', width: 5, type: 'int' },
        { key: 'avgProgress', label: "O'zlashtirish", width: 7, type: 'percent' },
        { key: 'certificates', label: 'Sertifikat', width: 6, type: 'int' },
        { key: 'activeDays', label: 'Faol kun', width: 5, type: 'int' },
        { key: 'lastLogin', label: 'Oxirgi kirish', width: 9, type: 'datetime', empty: 'Kirmagan' },
      ],
      rows: users.map((u, i) => ({
        no: i + 1,
        name: u.name,
        phone: u.phone,
        grade: gradeLabel(u.grade),
        lastLogin: u.lastLogin,
        ...metrics.get(String(u._id)),
      })),
    },
    format
  );
};

// Jurnaldagi testlar chegarasi (eng oxirgilari qoladi)
const JOURNAL_MAX_QUIZZES = 100;

// Sinf test jurnali: qatorlar — o'quvchilar, ustunlar — davr ichida topshirilgan testlar,
// katakda o'quvchining shu testdagi eng yaxshi natijasi. Oxirgi qator — sinf o'rtachasi.
const buildClassJournal = async ({ gradeNumber, gradeLetter, days, quizIds: only }) => {
  const p = period(days);
  const users = await User.find({ ...ACTIVE_STUDENT, ...gradeFilter({ gradeNumber, gradeLetter }) })
    .select('name phone grade')
    .sort(STUDENT_SORT)
    .limit(EXPORT_MAX)
    .lean();
  const ids = users.map((u) => u._id);

  const best = ids.length
    ? await QuizAttempt.aggregate([
        { $match: { student: { $in: ids }, status: { $in: DONE_STATUSES }, submittedAt: { $gte: p.since } } },
        {
          $group: {
            _id: { student: '$student', quiz: '$quiz' },
            score: { $max: '$scorePercent' },
            firstAt: { $min: '$submittedAt' },
          },
        },
      ])
    : [];

  // Testlar birinchi topshirilgan sanasi bo'yicha; sig'maganda — eng oxirgilari qoladi
  const quizFirst = new Map();
  for (const b of best) {
    const key = String(b._id.quiz);
    if (!quizFirst.has(key) || b.firstAt < quizFirst.get(key)) quizFirst.set(key, b.firstAt);
  }
  // Tanlangan testlar berilsa — faqat ular (o'rtacha ham shular bo'yicha)
  const wanted = only?.length ? new Set(only.map(String)) : null;
  const allQuizIds = [...quizFirst.keys()]
    .filter((q) => !wanted || wanted.has(q))
    .sort((a, b) => quizFirst.get(a) - quizFirst.get(b));
  const quizIds = allQuizIds.slice(-JOURNAL_MAX_QUIZZES);
  const quizzes = toMap(await Quiz.find({ _id: { $in: quizIds } }).select('title').lean());

  const scores = new Map(best.map((b) => [`${b._id.student}:${b._id.quiz}`, b.score]));
  const avg = (list) => (list.length ? list.reduce((s, n) => s + n, 0) / list.length : null);

  const rows = users.map((u, i) => {
    const row = { no: i + 1, name: u.name, phone: u.phone, grade: gradeLabel(u.grade) };
    for (const q of quizIds) {
      const score = scores.get(`${u._id}:${q}`);
      if (score !== undefined) row[`q${q}`] = score;
    }
    // O'rtacha va soni — davrdagi barcha testlar bo'yicha (chegaradan tashqaridagilari ham)
    const all = allQuizIds.map((q) => scores.get(`${u._id}:${q}`)).filter((s) => s !== undefined);
    row.taken = all.length;
    row.avg = avg(all);
    return row;
  });

  const summary = { name: "Sinf o'rtachasi" };
  for (const q of quizIds) {
    summary[`q${q}`] = avg(users.map((u) => scores.get(`${u._id}:${q}`)).filter((s) => s !== undefined));
  }
  summary.avg = avg(rows.map((r) => r.avg).filter((s) => s !== null));
  if (users.length) rows.push(summary);

  const quizTitle = (q) => quizzes.get(q)?.title ?? "O'chirilgan test";
  return { p, users, rows, summary, quizIds, allQuizIds, quizTitle };
};

// Sinf test jurnali — sahifada ko'rsatish uchun (JSON)
const getClassJournal = async ({ gradeNumber, gradeLetter, days }) => {
  const j = await buildClassJournal({ gradeNumber, gradeLetter, days });
  const quizKeys = j.quizIds.map((q) => `q${q}`);
  const pick = (r) => Object.fromEntries(quizKeys.filter((k) => r[k] !== undefined).map((k) => [k.slice(1), r[k]]));
  return {
    days: j.p.days,
    totalQuizzes: j.allQuizIds.length,
    quizzes: j.quizIds.map((q) => ({ _id: q, title: j.quizTitle(q) })),
    students: j.users.map((u, i) => ({
      _id: u._id,
      name: u.name,
      grade: u.grade,
      scores: pick(j.rows[i]),
      taken: j.rows[i].taken,
      avg: j.rows[i].avg,
    })),
    average: j.users.length ? { scores: pick(j.summary), avg: j.summary.avg } : null,
  };
};

// Jurnal PDF'i: ustunlar kengligi (pt). Test ustuni sarlavhadagi eng uzun so'z sig'adigan kenglikda,
// sahifaga sig'maganlari keyingi jadvalga (sahifaga) o'tadi — har birida o'quvchilar ismi takrorlanadi.
const JOURNAL_PDF = { no: 24, name: 150, grade: 40, taken: 46, avg: 62, minTest: 44, maxTest: 110 };
const SCORE_COLORS = { good: '#15803d', weak: '#dc2626', empty: '#9ca3af' };

// Sahifadagi jadval bilan bir xil: 80+ — yashil, 60 dan past — qizil
const scoreColor = (value, row) => {
  if (row.$style) return null;
  if (value === null || value === undefined) return SCORE_COLORS.empty;
  if (value >= 80) return SCORE_COLORS.good;
  return value < 60 ? SCORE_COLORS.weak : null;
};

const exportClassJournal = async ({ gradeNumber, gradeLetter, days, format, quizIds: only }) => {
  const { p, users, rows, quizIds, allQuizIds, quizTitle } = await buildClassJournal({
    gradeNumber,
    gradeLetter,
    days,
    quizIds: only,
  });
  const hidden = allQuizIds.length - quizIds.length;

  // O'quvchilar umumiy ball bo'yicha (sahifadagidek), oxirida — test bo'yicha o'rtacha
  const students = rows
    .slice(0, users.length)
    .sort((a, b) => (b.avg ?? -1) - (a.avg ?? -1) || String(a.name).localeCompare(String(b.name)));
  students.forEach((r, i) => {
    r.no = i + 1;
  });
  const tableRows = [...students];
  if (users.length) {
    tableRows.push({ ...rows[users.length], name: "Test bo'yicha o'rtacha", $style: { bold: true, fill: '#e5e7eb' } });
  }

  // PDF: test ustunlarini sahifa kengligiga qarab jadvallarga bo'lish
  const fixedKeys = ['no', 'name', ...(gradeLetter ? [] : ['grade'])];
  const fixedWidth = [...fixedKeys, 'taken', 'avg'].reduce((s, k) => s + JOURNAL_PDF[k], 0);
  const room = pageTableWidth() - fixedWidth;
  const testWidth = new Map(
    quizIds.map((q) => {
      const longest = Math.max(...quizTitle(q).split(/\s+/).map((w) => textWidth(w, { bold: true })));
      return [q, Math.min(Math.max(Math.ceil(longest) + 14, JOURNAL_PDF.minTest), JOURNAL_PDF.maxTest)];
    })
  );
  // Eng kam jadval soni, testlar ular orasida teng (oxirgi sahifada 1–2 ta ustun qolib ketmasin)
  const fits = (part) => part.reduce((s, q) => s + testWidth.get(q), 0) <= room;
  const split = (count) => {
    const size = Math.ceil(quizIds.length / count);
    return Array.from({ length: Math.ceil(quizIds.length / size) || 1 }, (_, k) =>
      quizIds.slice(k * size, (k + 1) * size)
    );
  };
  let chunks = split(1);
  for (let count = 1; count <= quizIds.length; count++) {
    chunks = split(count);
    if (chunks.every(fits)) break;
  }

  let from = 0;
  const pdfSections = chunks.map((part, k) => {
    const last = k === chunks.length - 1;
    const section = {
      heading:
        chunks.length > 1 ? `${from + 1}–${from + part.length}-testlar (${k + 1} / ${chunks.length})` : undefined,
      keys: [...fixedKeys, ...part.map((q) => `q${q}`), ...(last ? ['taken', 'avg'] : [])],
    };
    from += part.length;
    return section;
  });

  const rounded = (v) => (v === null || v === undefined ? '—' : String(Math.round(v)));
  const roundedPercent = (v) => (v === null || v === undefined ? '—' : `${Math.round(v)}%`);

  return renderTable(
    {
      title: `Test natijalari — ${classScope({ gradeNumber, gradeLetter })}`,
      subtitle: [
        `${fmtNum(users.length)} o'quvchi`,
        `${fmtNum(allQuizIds.length)} ta test`,
        hidden > 0 ? `jadvalda oxirgi ${quizIds.length} tasi (umumiy ball barchasidan)` : null,
        "katakda — eng yaxshi natija (%), «—» — topshirmagan; umumiy ball — topshirgan testlari o'rtachasi",
        periodText(p.days),
      ],
      sheetName: 'Test natijalari',
      columns: [
        { key: 'no', label: '#', width: 3, pdfWidth: JOURNAL_PDF.no, type: 'int' },
        { key: 'name', label: "O'quvchi", width: 14, pdfWidth: JOURNAL_PDF.name },
        { key: 'phone', label: 'Telefon', width: 8, pdf: false },
        ...(gradeLetter ? [] : [{ key: 'grade', label: 'Sinf', width: 4, pdfWidth: JOURNAL_PDF.grade }]),
        ...quizIds.map((q) => ({
          key: `q${q}`,
          label: quizTitle(q),
          width: 8,
          pdfWidth: testWidth.get(q),
          type: 'percent',
          numFmt: '0%',
          align: 'center',
          // Katakda — ball, jami qatorida — foiz (sahifadagidek)
          pdfText: (v, row) => (row.$style ? roundedPercent(v) : rounded(v)),
          color: scoreColor,
        })),
        { key: 'taken', label: 'Testlar', width: 6, pdfWidth: JOURNAL_PDF.taken, type: 'int', align: 'center' },
        {
          key: 'avg',
          label: 'Umumiy ball',
          width: 7,
          pdfWidth: JOURNAL_PDF.avg,
          type: 'percent',
          numFmt: '0%',
          align: 'center',
          pdfText: roundedPercent,
          color: scoreColor,
        },
      ],
      pdfSections,
      rows: tableRows,
    },
    format
  );
};

// Bitta o'quvchi: ko'rsatkichlar, kurslar va testlar
const exportStudent = async (studentId, { days, format }) => {
  const r = await getStudentReport(studentId, { days });
  const s = r.student;
  const summary = [
    `Sinf: ${gradeLabel(s.grade) || '—'}`,
    `Telefon: ${s.phone}`,
    `Testlar: ${s.attempts} ta, o'rtacha ${fmtPercent(s.avgScore)}, o'tgan ${s.passed}`,
    `Kurslar: ${s.courses} ta, o'zlashtirish ${fmtPercent(s.avgProgress)}, tugatgan ${s.completedCourses}`,
    `Sertifikatlar: ${s.certificates} · Olmos: ${fmtNum(s.diamonds)}`,
    `Faol kunlar: ${s.activeDays} · Oxirgi kirish: ${fmtDateTime(s.lastLogin)}`,
    periodText(r.days),
  ].join('\n');

  const rows = [
    ...r.courses.map((c) => ({
      kind: 'Kurs',
      title: c.course?.title ?? '—',
      teacher: c.course?.teacher ?? '—',
      result: c.progress,
      status: c.status === 'completed' ? 'Tugatilgan' : "O'qimoqda",
      date: fmtDate(c.enrolledAt),
    })),
    ...r.attempts.map((a) => ({
      kind: 'Test',
      title: a.quiz?.title ?? '—',
      teacher: a.quiz?.teacher ?? '—',
      result: a.scorePercent,
      status: a.passed ? "O'tgan" : "O'tmagan",
      date: fmtDateTime(a.submittedAt),
    })),
  ];

  return renderTable(
    {
      title: `O'quvchi hisoboti — ${s.name}`,
      subtitle: summary,
      sheetName: "O'quvchi",
      columns: [
        { key: 'kind', label: 'Turi', width: 5 },
        { key: 'title', label: 'Nomi', width: 24 },
        { key: 'teacher', label: "O'qituvchi", width: 13 },
        { key: 'result', label: 'Natija', width: 7, type: 'percent' },
        { key: 'status', label: 'Holat', width: 8 },
        { key: 'date', label: 'Sana', width: 10 },
      ],
      rows,
    },
    format
  );
};

// O'qituvchilar ro'yxati
const exportTeachers = async ({ search, days, format }) => {
  const p = period(days);
  const users = await User.find({ role: 'teacher', ...searchFilter(search) })
    .select(TEACHER_SELECT)
    .sort({ name: 1 })
    .limit(EXPORT_MAX)
    .lean();
  const metrics = await teacherMetrics(users.map((u) => u._id), p);

  return renderTable(
    {
      title: "O'qituvchilar hisoboti",
      subtitle: [
        `${fmtNum(users.length)} o'qituvchi`,
        search ? `Qidiruv: «${String(search).trim()}»` : null,
        periodText(p.days),
      ],
      sheetName: "O'qituvchilar",
      columns: [
        { key: 'no', label: '#', width: 3, type: 'int' },
        { key: 'name', label: "O'qituvchi", width: 15 },
        { key: 'phone', label: 'Telefon', width: 8, pdf: false },
        { key: 'courses', label: 'Kurslar', width: 5, type: 'int' },
        { key: 'lessons', label: 'Darslar', width: 5, type: 'int' },
        { key: 'quizzes', label: 'Testlar', width: 5, type: 'int' },
        { key: 'boardTools', label: 'Super-ustoz', width: 7, type: 'int' },
        { key: 'courseStudents', label: "Kurs o'quvchilari", width: 8, type: 'int' },
        { key: 'quizAttempts', label: 'Test urinishlari', width: 7, type: 'int' },
        { key: 'avgQuizScore', label: "O'rtacha ball", width: 7, type: 'percent' },
        { key: 'activeDays', label: 'Faol kun', width: 5, type: 'int' },
        { key: 'lastLogin', label: 'Oxirgi kirish', width: 9, type: 'datetime', empty: 'Kirmagan' },
      ],
      rows: users.map((u, i) => {
        const m = metrics.get(String(u._id));
        return {
          no: i + 1,
          name: u.name,
          phone: u.phone,
          lastLogin: u.lastLogin,
          ...m,
          boardTools: m.liveQuizzes + m.boardLessons + m.zakovatSets,
        };
      }),
    },
    format
  );
};

// Bitta o'qituvchi: kurslari va testlari natijalari
const exportTeacher = async (teacherId, { days, format }) => {
  const r = await getTeacherReport(teacherId, { days });
  const t = r.teacher;
  const summary = [
    `Telefon: ${t.phone}`,
    `Kontent: ${t.courses} kurs (${t.publishedCourses} nashr qilingan), ${t.lessons} dars, ${t.quizzes} test`,
    `Super-ustoz: ${t.liveQuizzes} jonli viktorina, ${t.boardLessons} interaktiv dars, ${t.zakovatSets} zakovat · ${t.toolUses} marta ishlatilgan`,
    `O'quvchilar: kurslarda ${t.courseStudents}, testlarda ${t.quizStudents} · test urinishlari ${t.quizAttempts}, o'rtacha ${fmtPercent(t.avgQuizScore)}, o'tish ${fmtPercent(t.passRate)}`,
    `Faol kunlar: ${t.activeDays} · Oxirgi kirish: ${fmtDateTime(t.lastLogin)}`,
    periodText(r.days),
  ].join('\n');

  const rows = [
    ...r.courses.map((c) => ({
      kind: 'Kurs',
      title: c.title,
      info: `${c.lessons} dars${c.isPublished ? '' : ' · nashr qilinmagan'}`,
      students: c.students,
      count: c.completed,
      result: c.avgProgress,
    })),
    ...r.quizzes.map((q) => ({
      kind: 'Test',
      title: q.title,
      info: q.targetGrades.length ? `${q.targetGrades.join(', ')} sinf` : '',
      students: q.students,
      count: q.attempts,
      result: q.avgScore,
    })),
  ];

  return renderTable(
    {
      title: `O'qituvchi hisoboti — ${t.name}`,
      subtitle: summary,
      sheetName: "O'qituvchi",
      columns: [
        { key: 'kind', label: 'Turi', width: 5 },
        { key: 'title', label: 'Nomi', width: 24 },
        { key: 'info', label: 'Izoh', width: 14 },
        { key: 'students', label: "O'quvchilar", width: 7, type: 'int' },
        { key: 'count', label: 'Tugatgan / urinish', width: 9, type: 'int' },
        { key: 'result', label: "O'zlashtirish / ball", width: 9, type: 'percent' },
      ],
      rows,
    },
    format
  );
};

module.exports = {
  getOverview,
  listStudents,
  getStudentReport,
  listTeachers,
  getTeacherReport,
  exportOverview,
  exportStudents,
  exportClassJournal,
  getClassJournal,
  exportStudent,
  exportTeachers,
  exportTeacher,
};
