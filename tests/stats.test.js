const request = require('supertest');
const app = require('../src/app');
const Enrollment = require('../src/modules/enrollment/enrollment.model');
const Payment = require('../src/modules/payment/payment.model');
const Quiz = require('../src/modules/quizzes/quiz.model');
const QuizAttempt = require('../src/modules/quiz-attempts/quizAttempt.model');
const Lesson = require('../src/modules/lessons/lesson.model');
const Book = require('../src/modules/books/book.model');
const BookCategory = require('../src/modules/book-categories/bookCategory.model');
const RewardRedemption = require('../src/modules/rewards/redemption.model');
const Reward = require('../src/modules/rewards/reward.model');
const Certificate = require('../src/modules/certificates/certificate.model');
const User = require('../src/modules/users/user.model');
const { createUser, createCategory, createCourse } = require('./helpers');

describe('Stats', () => {
  const setupCourseWithData = async () => {
    const { user: teacher, token: teacherToken } = await createUser({ role: 'teacher' });
    const { user: activeStudent } = await createUser({ role: 'student' });
    const { user: completedStudent } = await createUser({ role: 'student' });
    const category = await createCategory();
    const course = await createCourse({
      teacherId: teacher._id,
      categoryId: category._id,
      price: 50000,
    });

    await Enrollment.create({ student: activeStudent._id, course: course._id, status: 'active' });
    await Enrollment.create({
      student: completedStudent._id,
      course: course._id,
      status: 'completed',
    });

    await Payment.create({
      user: activeStudent._id,
      invoiceId: `ord_stats_${Date.now()}`,
      amount: 50000,
      purpose: 'course',
      course: course._id,
      status: 'success',
    });

    const quiz = await Quiz.create({
      title: 'Kurs testi',
      targetType: 'course',
      targetId: course._id,
      createdBy: teacher._id,
      passingScore: 50,
      timeLimit: 30,
      targetGrades: [{ number: 5, letter: null }],
    });

    await QuizAttempt.create({
      quiz: quiz._id,
      student: activeStudent._id,
      attemptNumber: 1,
      status: 'reviewed',
      scorePercent: 80,
      passed: true,
    });

    return { teacher, teacherToken, course };
  };

  test('GET /courses/:id/stats to\'g\'ri hisoblaydi, egasi bo\'lmagan teacher 403 oladi', async () => {
    const { teacherToken, course } = await setupCourseWithData();
    const { token: otherTeacherToken } = await createUser({ role: 'teacher' });

    const res = await request(app)
      .get(`/api/v1/courses/${course._id}/stats`)
      .set('Authorization', `Bearer ${teacherToken}`);

    expect(res.status).toBe(200);
    const { stats } = res.body.data;

    expect(stats.enrollment).toEqual({ active: 1, completed: 1, total: 2, completionRate: 50 });
    expect(stats.revenue.total).toBe(50000);
    expect(stats.quizzes.totalQuizzes).toBe(1);
    expect(stats.quizzes.totalAttempts).toBe(1);
    expect(stats.quizzes.avgScore).toBe(80);
    expect(stats.quizzes.passRate).toBe(100);

    const forbiddenRes = await request(app)
      .get(`/api/v1/courses/${course._id}/stats`)
      .set('Authorization', `Bearer ${otherTeacherToken}`);
    expect(forbiddenRes.status).toBe(403);
  });

  test('GET /stats/teacher bir nechta kurs bo\'yicha jamlaydi', async () => {
    const { teacher, teacherToken, course } = await setupCourseWithData();
    const category2 = await createCategory();
    await createCourse({
      teacherId: teacher._id,
      categoryId: category2._id,
      price: 0,
      isPublished: false,
    });

    const res = await request(app)
      .get('/api/v1/stats/teacher')
      .set('Authorization', `Bearer ${teacherToken}`);

    expect(res.status).toBe(200);
    const { stats } = res.body.data;

    expect(stats.courses.total).toBe(2);
    expect(stats.courses.published).toBe(1);
    expect(stats.students.total).toBe(2);
    expect(stats.revenue.total).toBe(50000);
    expect(stats.quizzes.totalAttempts).toBe(1);
  });

  describe('GET /stats/teacher/quizzes', () => {
    const DAY = 86400000;
    // Toshkent kalendari bo'yicha n kun oldingi kunning berilgan soati
    const tashkentTime = (daysAgo, time = '00:00:00') => {
      const date = new Date(Date.now() + 5 * 3600000 - daysAgo * DAY).toISOString().slice(0, 10);
      return new Date(`${date}T${time}+05:00`);
    };
    const createQuiz = (teacher, title) =>
      Quiz.create({
        title,
        targetType: 'standalone',
        createdBy: teacher._id,
        timeLimit: 20,
        targetGrades: [{ number: 5, letter: null }],
      });
    const get = (token, qs = '') =>
      request(app).get(`/api/v1/stats/teacher/quizzes${qs}`).set('Authorization', `Bearer ${token}`);

    const setup = async () => {
      const { user: teacher, token } = await createUser({ role: 'teacher' });
      const { user: other } = await createUser({ role: 'teacher' });
      const { user: student } = await createUser({ role: 'student' });
      const [a, b, foreign] = await Promise.all([
        createQuiz(teacher, 'A'),
        createQuiz(teacher, 'B'),
        createQuiz(other, 'Begona'),
      ]);
      let attemptNumber = 0;
      const attempt = (quiz, scorePercent, submittedAt, status = 'reviewed') =>
        QuizAttempt.create({
          quiz: quiz._id,
          student: student._id,
          attemptNumber: (attemptNumber += 1),
          status,
          scorePercent,
          passed: scorePercent >= 60,
          submittedAt,
        });
      return { token, a, b, foreign, attempt };
    };

    test("davr, oldingi davr va testlar kesimini to'g'ri ajratadi", async () => {
      const { token, a, b, foreign, attempt } = await setup();
      await attempt(a, 90, tashkentTime(0));
      await attempt(a, 40, tashkentTime(0), 'submitted');
      await attempt(b, 80, tashkentTime(6)); // davrning birinchi lahzasi
      await attempt(b, 20, tashkentTime(7, '23:59:59')); // oldingi davrning oxiri
      await attempt(b, 60, tashkentTime(13)); // oldingi davrning boshi
      await attempt(b, 100, tashkentTime(14, '23:59:59')); // ikkalasidan ham tashqarida
      await attempt(a, 0, tashkentTime(0), 'expired');
      await attempt(foreign, 0, tashkentTime(0));

      const res = await get(token, '?days=7');
      expect(res.status).toBe(200);
      const { trends } = res.body.data;

      expect(trends.bucket).toBe('day');
      expect(trends.summary).toEqual({ attempts: 3, avgScore: 70, passRate: 67 });
      expect(trends.previous).toEqual({ attempts: 2, avgScore: 40, passRate: 50 });
      expect(trends.timeline).toHaveLength(7);
      expect(trends.timeline[0]).toMatchObject({ attempts: 1, avgScore: 80, passRate: 100 });
      expect(trends.timeline[1]).toMatchObject({ attempts: 0, avgScore: null, passRate: null });
      expect(trends.timeline[6]).toMatchObject({ attempts: 2, avgScore: 65, passRate: 50 });
      expect(trends.quizzes).toHaveLength(2);
      expect(trends.quizzes).toEqual(
        expect.arrayContaining([
          { quiz: a._id.toString(), attempts: 2, avgScore: 65, passRate: 50 },
          { quiz: b._id.toString(), attempts: 1, avgScore: 80, passRate: 100 },
        ])
      );
    });

    test('90 kun haftalarga uzilishsiz va takrorsiz bo\'linadi', async () => {
      const { token, a, attempt } = await setup();
      await attempt(a, 50, tashkentTime(89));
      await attempt(a, 70, tashkentTime(6));
      await attempt(a, 90, tashkentTime(7));

      const { trends } = (await get(token, '?days=90')).body.data;
      expect(trends.bucket).toBe('week');
      expect(trends.timeline).toHaveLength(13);
      trends.timeline.slice(1).forEach((row, i) => {
        expect(Date.parse(row.from) - Date.parse(trends.timeline[i].to)).toBe(DAY);
      });
      expect(trends.timeline[0].avgScore).toBe(50);
      expect(trends.timeline[11].avgScore).toBe(90);
      expect(trends.timeline[12].avgScore).toBe(70);
      expect(trends.summary.attempts).toBe(3);
    });

    test("standart 30 kun; bo'sh natija null; noto'g'ri davr 422; o'quvchiga 403", async () => {
      const { token } = await createUser({ role: 'teacher' });
      const { trends } = (await get(token)).body.data;
      expect(trends.days).toBe(30);
      expect(trends.timeline).toHaveLength(30);
      expect(trends.summary).toEqual({ attempts: 0, avgScore: null, passRate: null });
      expect(trends.quizzes).toEqual([]);

      expect((await get(token, '?days=5')).status).toBe(422);
      const { token: studentToken } = await createUser({ role: 'student' });
      expect((await get(studentToken)).status).toBe(403);
    });
  });

  test('GET /stats/top-teachers kontent soniga qarab saralaydi', async () => {
    // Faolroq teacher: 1 kurs (setupCourseWithData) + 1 dars + 1 kitob
    const { teacher: activeTeacher, teacherToken, course } = await setupCourseWithData();

    await Lesson.create({ course: course._id, title: 'Birinchi dars' });

    const bookCategory = await BookCategory.create({ name: 'Adabiyot', slug: `adabiyot-${Date.now()}` });
    await Book.create({
      title: 'Test kitobi',
      author: 'Muallif',
      category: bookCategory._id,
      uploadedBy: activeTeacher._id,
    });

    // Kamroq faol teacher: hech narsa yaratmagan
    const { token: idleTeacherToken } = await createUser({ role: 'teacher' });

    const res = await request(app)
      .get('/api/v1/stats/top-teachers')
      .set('Authorization', `Bearer ${idleTeacherToken}`);

    expect(res.status).toBe(200);
    const { teachers } = res.body.data;

    const activeRow = teachers.find((t) => t._id === activeTeacher._id.toString());
    const idleRow = teachers.find((t) => t.name === 'Test User' && t.coursesCount === 0);

    expect(activeRow).toBeDefined();
    expect(activeRow.coursesCount).toBe(1);
    expect(activeRow.quizzesCount).toBe(1);
    expect(activeRow.lessonsCount).toBe(1);
    expect(activeRow.booksCount).toBe(1);
    expect(activeRow.studentsCount).toBe(2);
    // 1*3 (course) + 1*2 (quiz) + 1*1 (lesson) + 1*2 (book) = 8
    expect(activeRow.activityScore).toBe(8);
    expect(activeRow.rank).toBe(1);

    if (idleRow) {
      expect(idleRow.activityScore).toBe(0);
      expect(activeRow.rank).toBeLessThan(idleRow.rank);
    }
  });

  test('GET /stats/top-teachers — data.me so\'ragan teacherning o\'z o\'rnini beradi', async () => {
    const { teacherToken } = await setupCourseWithData();
    await createUser({ role: 'teacher' }); // boshqa, faolroq emas teacher

    const res = await request(app)
      .get('/api/v1/stats/top-teachers')
      .set('Authorization', `Bearer ${teacherToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.me).not.toBeNull();
    expect(res.body.data.me.rank).toBe(1);
    expect(res.body.data.me.activityScore).toBeGreaterThan(0);

    const { token: studentToken } = await createUser({ role: 'student' });
    const studentRes = await request(app)
      .get('/api/v1/stats/top-teachers')
      .set('Authorization', `Bearer ${studentToken}`);
    expect(studentRes.body.data.me).toBeNull();
  });

  test('GET /stats/admin — 7 ta ko\'rsatkichni bitta chaqiruvda beradi', async () => {
    await createUser({ role: 'student' });
    await createUser({ role: 'student', isVerified: false });
    await createUser({ role: 'teacher' });
    const { user: premiumStudent } = await createUser({ role: 'student' });
    await User.findByIdAndUpdate(premiumStudent._id, {
      tarif: 'premium',
      premiumExpiresAt: new Date(Date.now() + 86400000),
    });
    const { user: expiredPremiumStudent } = await createUser({ role: 'student' });
    await User.findByIdAndUpdate(expiredPremiumStudent._id, {
      tarif: 'premium',
      premiumExpiresAt: new Date(Date.now() - 86400000),
    });

    const { user: rewardStudent } = await createUser({ role: 'student' });
    const reward = await Reward.create({ title: 'Sovga', cost: 10 });
    await RewardRedemption.create({ student: rewardStudent._id, reward: reward._id, diamondsSpent: 10 });

    await Payment.create({
      user: rewardStudent._id,
      invoiceId: `ord_admin_stats_${Date.now()}`,
      amount: 100000,
      purpose: 'wallet',
      status: 'success',
    });

    const { token: adminToken } = await createUser({ role: 'admin' });

    const res = await request(app)
      .get('/api/v1/stats/admin')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    const { stats } = res.body.data;

    expect(stats.students).toBeGreaterThanOrEqual(5);
    expect(stats.teachers).toBeGreaterThanOrEqual(1);
    expect(stats.pendingUsers).toBeGreaterThanOrEqual(1);
    expect(stats.pendingRedemptions).toBe(1);
    expect(stats.activePremium).toBe(1); // faqat muddati o'tmagani hisoblanadi
    expect(stats.paymentsThisMonth.total).toBeGreaterThanOrEqual(100000);
    expect(stats.paymentsThisMonth.count).toBeGreaterThanOrEqual(1);

    const { token: teacherToken } = await createUser({ role: 'teacher' });
    const forbidden = await request(app)
      .get('/api/v1/stats/admin')
      .set('Authorization', `Bearer ${teacherToken}`);
    expect(forbidden.status).toBe(403);
  });

  test('GET /stats/payments-monthly — oylar kesimida, balans to\'lovlarsiz', async () => {
    const { user } = await createUser({ role: 'student' });
    const now = Date.now();
    const twoMonthsAgo = new Date();
    twoMonthsAgo.setUTCDate(10);
    twoMonthsAgo.setUTCMonth(twoMonthsAgo.getUTCMonth() - 2);

    await Payment.create([
      { user: user._id, invoiceId: `ord_m1_${now}`, amount: 100000, purpose: 'wallet', status: 'success' },
      { user: user._id, invoiceId: `ord_m2_${now}`, amount: 50000, purpose: 'premium', status: 'success' },
      // balansdan — hisoblanmaydi
      { user: user._id, invoiceId: `ord_m3_${now}`, amount: 70000, purpose: 'course', status: 'success', method: 'balance' },
      // muvaffaqiyatsiz — hisoblanmaydi
      { user: user._id, invoiceId: `ord_m4_${now}`, amount: 90000, purpose: 'wallet', status: 'error' },
    ]);
    const old = await Payment.create({
      user: user._id, invoiceId: `ord_m5_${now}`, amount: 30000, purpose: 'donation', status: 'success',
    });
    await Payment.collection.updateOne({ _id: old._id }, { $set: { createdAt: twoMonthsAgo } });

    const { token: adminToken } = await createUser({ role: 'admin' });
    const res = await request(app)
      .get('/api/v1/stats/payments-monthly?months=6')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    const { months } = res.body.data;
    expect(months).toHaveLength(6);

    const current = months[5];
    expect(current.wallet).toBeGreaterThanOrEqual(100000);
    expect(current.premium).toBeGreaterThanOrEqual(50000);
    expect(current.course).toBe(0);
    expect(current.total).toBe(current.wallet + current.course + current.premium + current.donation);
    expect(months[3].donation).toBeGreaterThanOrEqual(30000);

    const { token: teacherToken } = await createUser({ role: 'teacher' });
    const forbidden = await request(app)
      .get('/api/v1/stats/payments-monthly')
      .set('Authorization', `Bearer ${teacherToken}`);
    expect(forbidden.status).toBe(403);
  });

  test('GET /stats/payments-daily — kunlar kesimida', async () => {
    const { user } = await createUser({ role: 'student' });
    const now = Date.now();
    await Payment.create([
      { user: user._id, invoiceId: `ord_d1_${now}`, amount: 40000, purpose: 'course', status: 'success' },
      { user: user._id, invoiceId: `ord_d2_${now}`, amount: 60000, purpose: 'course', status: 'success', method: 'balance' },
    ]);
    const old = await Payment.create({
      user: user._id, invoiceId: `ord_d3_${now}`, amount: 25000, purpose: 'wallet', status: 'success',
    });
    await Payment.collection.updateOne(
      { _id: old._id },
      { $set: { createdAt: new Date(now - 3 * 86400000) } }
    );

    const { token: adminToken } = await createUser({ role: 'admin' });
    const res = await request(app)
      .get('/api/v1/stats/payments-daily?days=7')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    const { days } = res.body.data;
    expect(days).toHaveLength(7);
    expect(days[6].date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(days[6].course).toBeGreaterThanOrEqual(40000);
    expect(days[6].course).toBeLessThan(100000); // balansdan to'langan qo'shilmagan
    expect(days[3].wallet).toBeGreaterThanOrEqual(25000);
  });

  test('GET /stats/student — o\'quvchi o\'z dashboard statistikasini oladi', async () => {
    const { user: teacher } = await createUser({ role: 'teacher' });
    const { user: student, token: studentToken } = await createUser({
      role: 'student',
      grade: { number: 7, letter: 'A' },
    });
    const category = await createCategory();
    const course = await createCourse({ teacherId: teacher._id, categoryId: category._id });

    await Enrollment.create({
      student: student._id,
      course: course._id,
      status: 'active',
      completedLessons: [
        { lesson: new (require('mongoose').Types.ObjectId)() },
        { lesson: new (require('mongoose').Types.ObjectId)() },
      ],
    });

    await Certificate.create({
      student: student._id,
      course: course._id,
      certificateNumber: `CERT-STATS-${Date.now()}`,
      pdfPath: '/uploads/certificates/test.pdf',
    });

    await Quiz.create({
      title: 'Faol test',
      targetType: 'standalone',
      createdBy: teacher._id,
      timeLimit: 20,
      isActive: true,
      targetGrades: [{ number: 7, letter: null }],
    });

    const res = await request(app)
      .get('/api/v1/stats/student')
      .set('Authorization', `Bearer ${studentToken}`);

    expect(res.status).toBe(200);
    const { stats } = res.body.data;

    expect(stats.completedLessons).toBe(2);
    expect(stats.certificatesCount).toBe(1);
    expect(stats.rank).toBeGreaterThan(0);
    expect(stats.activeQuizzesCount).toBe(1);
  });
});
