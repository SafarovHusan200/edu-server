const request = require('supertest');
const app = require('../src/app');
const Quiz = require('../src/modules/quizzes/quiz.model');
const QuizAttempt = require('../src/modules/quiz-attempts/quizAttempt.model');
const ParentLink = require('../src/modules/parents/parentLink.model');
const ParentLinkCode = require('../src/modules/parents/parentLinkCode.model');
const Question = require('../src/modules/questions/question.model');
const Notification = require('../src/modules/notifications/notification.model');
const { sendWeeklyReports } = require('../src/modules/parents/parent.notifier');
const Reward = require('../src/modules/rewards/reward.model');
const RewardRedemption = require('../src/modules/rewards/redemption.model');
const { changeDiamonds } = require('../src/modules/diamond-ledger/diamondLedger.service');
const Certificate = require('../src/modules/certificates/certificate.model');
const { createUser, createCategory, createCourse } = require('./helpers');

const URL = '/api/v1/parents';
const auth = (req, token) => req.set('Authorization', `Bearer ${token}`);
const get = (path, token) => auth(request(app).get(`${URL}${path}`), token);
const post = (path, token, body = {}) => auth(request(app).post(`${URL}${path}`), token).send(body);
const del = (path, token) => auth(request(app).delete(`${URL}${path}`), token);

const makeAttempt = async (studentId, teacherId, overrides = {}) => {
  const quiz = await Quiz.create({
    title: overrides.title ?? 'Matematika testi',
    targetType: 'standalone',
    createdBy: teacherId,
    passingScore: 60,
    timeLimit: 30,
    targetGrades: [{ number: 5, letter: null }],
  });
  return QuizAttempt.create({
    quiz: quiz._id,
    student: studentId,
    attemptNumber: 1,
    totalPoints: 10,
    earnedPoints: overrides.earnedPoints ?? 8,
    scorePercent: overrides.scorePercent ?? 80,
    passed: overrides.passed ?? true,
    status: overrides.status ?? 'reviewed',
    startedAt: new Date(Date.now() - 10 * 60 * 1000),
    submittedAt: new Date(),
  });
};

describe('Ota-onalar', () => {
  test("ota-ona ro'yxatdan o'ta oladi (tasdiqlanmagan holda)", async () => {
    const res = await request(app)
      .post('/api/v1/auth/register')
      .send({ name: 'Ota Ona', phone: '998911112233', password: 'secret123', role: 'parent' });
    expect(res.status).toBe(201);
    expect(res.body.data.user).toMatchObject({ role: 'parent', isVerified: false });
  });

  test("o'quvchi kod yaratadi, ota-ona kod bilan ulanadi va natijalarni ko'radi", async () => {
    const { user: student, token: studentToken } = await createUser({ name: 'Ali' });
    const { user: parent, token: parentToken } = await createUser({ role: 'parent', name: 'Ota' });
    const { user: teacher } = await createUser({ role: 'teacher', name: 'Ustoz' });

    expect((await get('/my-code', studentToken)).body.data.code).toBeNull();

    const created = await post('/my-code', studentToken);
    expect(created.status).toBe(201);
    const { code } = created.body.data.code;
    expect(code).toMatch(ParentLinkCode.CODE_PATTERN);

    // Qayta yaratilsa eski kod bekor bo'ladi
    const regenerated = await post('/my-code', studentToken);
    const newCode = regenerated.body.data.code.code;
    expect(await ParentLinkCode.countDocuments({ student: student._id })).toBe(1);
    if (newCode !== code) {
      expect((await post('/link', parentToken, { code })).status).toBe(400);
    }

    const linked = await post('/link', parentToken, { code: newCode.toLowerCase() });
    expect(linked.status).toBe(201);
    expect(linked.body.data.child).toMatchObject({ name: 'Ali' });

    // Kod bir martalik
    expect(await ParentLinkCode.countDocuments({ student: student._id })).toBe(0);

    await makeAttempt(student._id, teacher._id, { scorePercent: 80, passed: true });
    await makeAttempt(student._id, teacher._id, { scorePercent: 40, passed: false, earnedPoints: 4 });
    await makeAttempt(student._id, teacher._id, { status: 'submitted', scorePercent: 0, passed: false });

    const children = await get('/children', parentToken);
    expect(children.status).toBe(200);
    expect(children.body.data.children).toHaveLength(1);
    expect(children.body.data.children[0].quizStats).toMatchObject({
      finishedCount: 3,
      gradedCount: 2,
      averageScore: 60,
      passedCount: 1,
      pendingReviewCount: 1,
    });

    const summary = await get(`/children/${student._id}`, parentToken);
    expect(summary.status).toBe(200);
    expect(summary.body.data.child.name).toBe('Ali');
    expect(summary.body.data.activity).toHaveLength(14);
    expect(summary.body.data.activity.at(-1).attempts).toBe(3);
    expect(summary.body.data.recentAttempts[0].quiz.teacher.name).toBe('Ustoz');
    expect(summary.body.data.stats).toHaveProperty('certificatesCount');
    // Ota-onaga o'quvchining javoblari yoki telefon raqami berilmaydi
    expect(summary.body.data.child.phone).toBeUndefined();
    expect(summary.body.data.recentAttempts[0].answers).toBeUndefined();

    const attempts = await get(`/children/${student._id}/attempts?limit=2`, parentToken);
    expect(attempts.body.data.attempts).toHaveLength(2);
    expect(attempts.body.data.meta).toMatchObject({ total: 3, totalPages: 2 });

    // O'quvchi ulangan ota-onani ko'radi
    const myParents = await get('/my-parents', studentToken);
    expect(myParents.body.data.parents[0].parent).toMatchObject({ name: 'Ota', phone: parent.phone });
  });

  test("ota-ona begona o'quvchining ma'lumotini ko'ra olmaydi, rollar cheklangan", async () => {
    const { user: student, token: studentToken } = await createUser();
    const { token: parentToken } = await createUser({ role: 'parent' });
    const { token: teacherToken } = await createUser({ role: 'teacher' });

    expect((await get(`/children/${student._id}`, parentToken)).status).toBe(404);
    expect((await get(`/children/${student._id}/attempts`, parentToken)).status).toBe(404);
    expect((await get('/children', studentToken)).status).toBe(403);
    expect((await post('/my-code', parentToken)).status).toBe(403);
    expect((await get('/children', teacherToken)).status).toBe(403);
    expect((await post('/link', parentToken, { code: 'ABCDEF' })).status).toBe(400);

    // Ota-ona test topshira olmaydi
    const quizStart = await auth(request(app).post(`/api/v1/quizzes/${student._id}/start`), parentToken);
    expect(quizStart.status).toBe(403);
  });

  test("admin telefon raqam orqali ulaydi va uzadi, limitlar ishlaydi", async () => {
    const { user: student } = await createUser();
    const { user: p1, token: p1Token } = await createUser({ role: 'parent' });
    const { user: p2 } = await createUser({ role: 'parent' });
    const { user: p3 } = await createUser({ role: 'parent' });
    const { token: adminToken } = await createUser({ role: 'admin' });

    const linked = await post('/links', adminToken, { parentPhone: p1.phone, studentPhone: student.phone });
    expect(linked.status).toBe(201);
    expect(linked.body.data.link).toMatchObject({ via: 'admin' });

    expect((await post('/links', adminToken, { parentId: p1._id, studentId: student._id })).status).toBe(400);
    expect((await post('/links', adminToken, { parentId: p2._id, studentId: student._id })).status).toBe(201);
    // Limit: bitta o'quvchiga 2 ta ota-ona
    expect((await post('/links', adminToken, { parentId: p3._id, studentId: student._id })).status).toBe(400);
    // Rollar tekshiriladi
    expect((await post('/links', adminToken, { parentId: student._id, studentId: p3._id })).status).toBe(400);
    expect((await post('/links', adminToken, { studentId: student._id })).status).toBe(422);
    expect((await post('/links', p1Token, { parentId: p1._id, studentId: student._id })).status).toBe(403);

    const list = await get(`/links?student=${student._id}`, adminToken);
    expect(list.body.data.links).toHaveLength(2);

    expect((await del(`/links/${linked.body.data.link._id}`, adminToken)).status).toBe(200);
    expect((await get('/children', p1Token)).body.data.children).toHaveLength(0);

    // Ota-ona o'zi ham uza oladi
    const { token: p2Token } = { token: p2.generateJwtToken() };
    expect((await del(`/children/${student._id}`, p2Token)).status).toBe(200);
    expect(await ParentLink.countDocuments({ student: student._id })).toBe(0);
  });

  test("ota-ona farzandning olmoslar tarixi va sovg'alarini ko'radi (admin izohisiz)", async () => {
    const { user: student } = await createUser({ name: 'Vali' });
    const { user: parent, token: parentToken } = await createUser({ role: 'parent' });
    const { token: strangerToken } = await createUser({ role: 'parent' });
    const { user: admin } = await createUser({ role: 'superadmin' });
    await ParentLink.create({ parent: parent._id, student: student._id, via: 'admin' });

    const reward = await Reward.create({ title: 'Daftar', cost: 30, isActive: true });
    const redemption = await RewardRedemption.create({
      student: student._id,
      reward: reward._id,
      diamondsSpent: 30,
      status: 'rejected',
      rejectReason: 'Omborda qolmagan',
      rejectedBy: admin._id,
      rejectedAt: new Date(),
    });
    await changeDiamonds({ userId: student._id, delta: 50, source: 'quiz' });
    await changeDiamonds({
      userId: student._id,
      delta: -30,
      source: 'reward',
      ref: { kind: 'redemption', id: redemption._id, title: 'Daftar' },
    });
    await changeDiamonds({
      userId: student._id,
      delta: 5,
      source: 'admin_adjust',
      note: 'Ichki izoh',
      actorId: admin._id,
    });

    const diamonds = await get(`/children/${student._id}/diamonds`, parentToken);
    expect(diamonds.status).toBe(200);
    expect(diamonds.body.data.summary).toMatchObject({ totalEarned: 55, totalSpent: 30 });
    expect(diamonds.body.data.history).toHaveLength(3);
    expect(diamonds.body.data.history[1]).toMatchObject({ type: 'spend', source: 'reward', title: 'Daftar' });
    expect(diamonds.body.data.history[0]).not.toHaveProperty('note');
    expect(diamonds.body.data.history[0]).not.toHaveProperty('actor');

    const rewards = await get(`/children/${student._id}/rewards`, parentToken);
    expect(rewards.status).toBe(200);
    expect(rewards.body.data.redemptions[0]).toMatchObject({
      reward: { title: 'Daftar' },
      diamondsSpent: 30,
      status: 'rejected',
      rejectReason: 'Omborda qolmagan',
    });
    expect(rewards.body.data.redemptions[0]).not.toHaveProperty('rejectedBy');

    // Ulanmagan ota-ona ko'rmaydi
    expect((await get(`/children/${student._id}/diamonds`, strangerToken)).status).toBe(404);
    expect((await get(`/children/${student._id}/rewards`, strangerToken)).status).toBe(404);
  });

  test("ota-ona farzandning kurslari va sertifikatlarini ko'radi, sertifikatni yuklab oladi", async () => {
    const { user: teacher, token: teacherToken } = await createUser({ role: 'teacher' });
    const { user: student, token: studentToken } = await createUser({ name: 'Sardor' });
    const { user: parent, token: parentToken } = await createUser({ role: 'parent' });
    const { token: strangerToken } = await createUser({ role: 'parent' });
    await ParentLink.create({ parent: parent._id, student: student._id, via: 'admin' });

    const category = await createCategory();
    const course = await createCourse({ teacherId: teacher._id, categoryId: category._id, price: 0 });
    const lessonRes = await auth(request(app).post(`/api/v1/courses/${course._id}/lessons`), teacherToken)
      .send({ title: 'Yagona dars' });
    await auth(
      request(app).post(`/api/v1/lessons/${lessonRes.body.data.lesson._id}/complete`),
      studentToken
    );

    const courses = await get(`/children/${student._id}/courses`, parentToken);
    expect(courses.status).toBe(200);
    expect(courses.body.data.courses).toHaveLength(1);
    expect(courses.body.data.courses[0]).toMatchObject({
      course: { title: course.title },
      progress: 100,
      completedLessonsCount: 1,
      totalLessons: 1,
    });

    const certs = await get(`/children/${student._id}/certificates`, parentToken);
    expect(certs.status).toBe(200);
    expect(certs.body.data.certificates).toHaveLength(1);
    const cert = certs.body.data.certificates[0];
    expect(cert.course.title).toBe(course.title);

    const dl = await auth(request(app).get(`/api/v1/certificates/${cert._id}/download`), parentToken);
    expect(dl.status).toBe(200);
    expect(dl.headers['content-type']).toMatch(/pdf/);

    // Ulanmagan ota-ona ko'rmaydi va yuklab ololmaydi
    expect((await get(`/children/${student._id}/courses`, strangerToken)).status).toBe(404);
    expect((await get(`/children/${student._id}/certificates`, strangerToken)).status).toBe(404);
    expect(
      (await auth(request(app).get(`/api/v1/certificates/${cert._id}/download`), strangerToken)).status
    ).toBe(403);
    expect(await Certificate.countDocuments({ student: student._id })).toBe(1);
  });

  test("o'quvchining roli o'zgarsa bog'lanishlar o'chiriladi", async () => {
    const { user: student } = await createUser();
    const { user: parent } = await createUser({ role: 'parent' });
    const { token: adminToken } = await createUser({ role: 'superadmin' });
    await ParentLink.create({ parent: parent._id, student: student._id, via: 'admin' });

    const res = await auth(request(app).patch(`/api/v1/users/${student._id}`), adminToken).send({ role: 'teacher' });
    expect(res.status).toBe(200);
    expect(await ParentLink.countDocuments({ student: student._id })).toBe(0);
  });

  describe('Ota-onaga xabarlar', () => {
    const setupQuiz = async (teacherId, withOpenEnded) => {
      const quiz = await Quiz.create({
        title: 'Kasrlar',
        targetType: 'standalone',
        createdBy: teacherId,
        passingScore: 40,
        maxAttempts: 2,
        timeLimit: 30,
        isActive: true,
        targetGrades: [{ number: 5, letter: null }],
      });
      const mcq = await Question.create({
        quiz: quiz._id,
        text: '1/2 + 1/2 = ?',
        type: 'multiple_choice',
        options: [{ label: 'A', text: '1' }, { label: 'B', text: '2' }],
        correctAnswer: 0,
        points: 1,
      });
      const open = withOpenEnded
        ? await Question.create({ quiz: quiz._id, text: 'Tushuntiring', type: 'open_ended', points: 1 })
        : null;
      return { quiz, mcq, open };
    };

    const startAndSubmit = async (quiz, token, answers) => {
      const start = await auth(request(app).post(`/api/v1/quizzes/${quiz._id}/start`), token);
      const attemptId = start.body.data.attempt._id;
      await auth(request(app).post(`/api/v1/quizzes/attempts/${attemptId}/submit`), token).send({ answers });
      return attemptId;
    };

    test("avtomatik baholangan test natijasi ulangan ota-onaga boradi", async () => {
      const { user: teacher } = await createUser({ role: 'teacher', name: 'Ustoz' });
      const { user: student, token: studentToken } = await createUser({ name: 'Ali' });
      const { user: parent } = await createUser({ role: 'parent' });
      const { user: stranger } = await createUser({ role: 'parent' });
      await ParentLink.create({ parent: parent._id, student: student._id, via: 'admin' });

      const { quiz, mcq } = await setupQuiz(teacher._id, false);
      await startAndSubmit(quiz, studentToken, [{ questionId: mcq._id.toString(), givenAnswer: 0 }]);

      const notif = await Notification.findOne({ user: parent._id });
      expect(notif).not.toBeNull();
      expect(notif.title).toMatch(/testdan o'tdi/);
      expect(notif.message).toContain('Ali');
      expect(notif.message).toContain('Kasrlar');
      expect(notif.message).toContain('100%');
      expect(notif.meta.url).toContain(`/parent/children/${student._id}`);
      expect(await Notification.countDocuments({ user: stranger._id })).toBe(0);
    });

    test("ochiq savolli testda xabar faqat ustoz baholagandan keyin boradi", async () => {
      const { user: teacher, token: teacherToken } = await createUser({ role: 'teacher' });
      const { user: student, token: studentToken } = await createUser();
      const { user: parent } = await createUser({ role: 'parent' });
      await ParentLink.create({ parent: parent._id, student: student._id, via: 'admin' });

      const { quiz, mcq, open } = await setupQuiz(teacher._id, true);
      const attemptId = await startAndSubmit(quiz, studentToken, [
        { questionId: mcq._id.toString(), givenAnswer: 1 },
        { questionId: open._id.toString(), givenAnswer: 'javob' },
      ]);
      expect(await Notification.countDocuments({ user: parent._id })).toBe(0);

      await auth(request(app).patch(`/api/v1/quizzes/attempts/${attemptId}/review`), teacherToken).send({
        reviewedAnswers: [{ questionId: open._id.toString(), pointsEarned: 0 }],
      });
      const notif = await Notification.findOne({ user: parent._id });
      expect(notif.title).toMatch(/test topshirdi/);
      expect(notif.message).toContain('0%');
    });

    test("haftalik hisobot har bir ota-onaga farzandlari bo'yicha bitta xabar yuboradi", async () => {
      const { user: teacher } = await createUser({ role: 'teacher' });
      const { user: active } = await createUser({ name: 'Faol' });
      const { user: idle } = await createUser({ name: 'Dangasa' });
      const { user: parent } = await createUser({ role: 'parent' });
      const { user: blocked } = await createUser({ role: 'parent', isBlocked: true });
      await ParentLink.create([
        { parent: parent._id, student: active._id, via: 'admin' },
        { parent: parent._id, student: idle._id, via: 'admin' },
        { parent: blocked._id, student: active._id, via: 'admin' },
      ]);
      await makeAttempt(active._id, teacher._id, { scorePercent: 90, passed: true });
      await makeAttempt(active._id, teacher._id, { scorePercent: 50, passed: false });

      const result = await sendWeeklyReports();
      expect(result).toEqual({ parents: 1, sent: 1 });

      const notifs = await Notification.find({ user: parent._id });
      expect(notifs).toHaveLength(1);
      expect(notifs[0].message).toContain('Faol');
      expect(notifs[0].message).toContain("O'rtacha ball: 70%");
      expect(notifs[0].message).toContain('Dangasa');
      // Test berilmagan — test haqida hech narsa yozilmaydi, faqat olmoslar
      const idleBlock = notifs[0].message.split('\n\n').find((b) => b.includes('Dangasa'));
      expect(idleBlock).not.toMatch(/test/i);
      expect(idleBlock).toContain("Bu hafta olmos to'plamadi");
      expect(await Notification.countDocuments({ user: blocked._id })).toBe(0);
    });

    test("haftalik hisobot: ochiq testni topshirmagani va to'plagan olmoslari yoziladi", async () => {
      const { user: teacher } = await createUser({ role: 'teacher' });
      const { user: child } = await createUser({ name: 'Bobur', grade: { number: 5, letter: 'A' } });
      const { user: quiet } = await createUser({ name: 'Jasur', grade: { number: 7, letter: 'B' } });
      const { user: parent } = await createUser({ role: 'parent' });
      await ParentLink.create([
        { parent: parent._id, student: child._id, via: 'admin' },
        { parent: parent._id, student: quiet._id, via: 'admin' },
      ]);

      const base = { targetType: 'standalone', createdBy: teacher._id, passingScore: 60, timeLimit: 30 };
      // 5-sinfga shu hafta ochilgan 2 ta test — Bobur birortasiga kirmagan
      await Quiz.create([
        { ...base, title: 'Matematika', isActive: true, targetGrades: [{ number: 5, letter: null }] },
        { ...base, title: 'Ona tili', isActive: true, targetGrades: [{ number: 5, letter: 'A' }] },
        // Boshqa parallel, nofaol va bir oy oldingi muddatsiz test — hisoblanmaydi
        { ...base, title: 'Fizika', isActive: true, targetGrades: [{ number: 5, letter: 'B' }] },
        { ...base, title: 'Kimyo', isActive: false, targetGrades: [{ number: 5, letter: null }] },
      ]);
      const old = await Quiz.create({
        ...base, title: 'Tarix', isActive: true, targetGrades: [{ number: 5, letter: null }],
      });
      await Quiz.collection.updateOne(
        { _id: old._id },
        { $set: { createdAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } }
      );

      await changeDiamonds({ userId: child._id, delta: 40, source: 'lesson' });
      await changeDiamonds({ userId: child._id, delta: 5, source: 'spin' });
      await changeDiamonds({ userId: child._id, delta: -30, source: 'reward' });

      await sendWeeklyReports();
      const { message } = await Notification.findOne({ user: parent._id });
      const [boburBlock, jasurBlock] = ['Bobur', 'Jasur'].map((n) =>
        message.split('\n\n').find((b) => b.includes(n))
      );

      expect(boburBlock).toMatch(/2 ta test ochiq edi, lekin topshirmadi: (Matematika, Ona tili|Ona tili, Matematika)/);
      expect(boburBlock).not.toMatch(/Fizika|Kimyo|Tarix/);
      expect(boburBlock).toContain("Bu hafta to'plagan olmoslari: +45 · jami: 15");
      expect(boburBlock).toContain("Sovg'alarga sarfladi: 30 olmos");
      // 7-sinfga test berilmagan — faqat olmoslar
      expect(jasurBlock).not.toMatch(/test/i);
      expect(jasurBlock).toContain("Bu hafta olmos to'plamadi");
    });
  });
});
