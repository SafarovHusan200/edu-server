const request = require('supertest');
const app = require('../src/app');
const Quiz = require('../src/modules/quizzes/quiz.model');
const Question = require('../src/modules/questions/question.model');
const QuizAttempt = require('../src/modules/quiz-attempts/quizAttempt.model');
const { createUser } = require('./helpers');

const setupQuiz = async (teacherId, overrides = {}) => {
  const quiz = await Quiz.create({
    title: 'Matematika testi',
    targetType: 'standalone',
    createdBy: teacherId,
    passingScore: 50,
    maxAttempts: 1,
    timeLimit: 30,
    isActive: true,
    // createUser({role:'student'}) helperning standart grade'i {number:5, letter:'A'} —
    // shu sinf uchun mo'ljallanmasa startAttempt 403 qaytaradi (letter:null — 5-sinfning
    // barcha parallellari, ya'ni 'A' ham shu ichiga kiradi)
    targetGrades: [{ number: 5, letter: null }],
    ...overrides,
  });

  const mcq = await Question.create({
    quiz: quiz._id,
    text: '2 + 2 = ?',
    type: 'multiple_choice',
    options: [{ label: 'A', text: '3' }, { label: 'B', text: '4' }],
    correctAnswer: 1,
    points: 1,
    order: 1,
  });

  const tf = await Question.create({
    quiz: quiz._id,
    text: 'Yer dumaloqmi?',
    type: 'true_false',
    correctAnswer: true,
    points: 1,
    order: 2,
  });

  return { quiz, mcq, tf };
};

describe('Quiz attempt concurrency', () => {
  const service = require('../src/modules/quiz-attempts/quizAttempt.service');
  const User = require('../src/modules/users/user.model');
  const Ledger = require('../src/modules/diamond-ledger/diamondTransaction.model');
  const parallel = (fn) => Promise.all(Array.from({ length: 8 }, () => fn()));

  const fixture = async () => {
    const { user: teacher } = await createUser({ role: 'teacher', tarif: 'premium' });
    const { user: student, token } = await createUser();
    const { quiz, mcq, tf } = await setupQuiz(teacher._id, { maxAttempts: 2 });
    const answers = [
      { questionId: String(mcq._id), givenAnswer: 1 },
      { questionId: String(tf._id), givenAnswer: true },
    ];
    const start = () => service.startAttempt(quiz._id, student._id);
    return { teacher, student, token, quiz, start, answers };
  };

  const checkAward = async (student, id) => {
    expect((await User.findById(student._id)).diamonds).toBe(10);
    const entries = await Ledger.find({ user: student._id, source: 'quiz' });
    expect(entries).toHaveLength(1);
    expect(String(entries[0].ref.id)).toBe(String(id));
    expect(entries[0].amount).toBe(10);
  };

  test('parallel starts and HTTP submits preserve the second attempt and award only once', async () => {
    const { start, token, student, answers } = await fixture();
    const first = await parallel(start);
    expect(new Set(first.map(a => a.id)).size).toBe(1);
    const submit = () => request(app)
      .post('/api/v1/quizzes/attempts/' + first[0].id + '/submit')
      .set('Authorization', 'Bearer ' + token).send({ answers });
    const responses = await parallel(submit);
    expect(responses.map(r => r.status).sort()).toEqual([200, 400, 400, 400, 400, 400, 400, 400]);
    expect((await submit()).status).toBe(400);
    expect((await QuizAttempt.findById(first[0].id)).scorePercent).toBe(100);
    const second = await parallel(start);
    expect(new Set(second.map(a => a.id)).size).toBe(1);
    expect(second[0].attemptNumber).toBe(2);
    expect(await QuizAttempt.countDocuments()).toBe(2);
    await service.submitAttempt(second[0]._id, student._id, answers);
    await expect(start()).rejects.toMatchObject({ statusCode: 400 });
    await checkAward(student, first[0]._id);
  });

  test('overdue submit and concurrent cron runs grade the draft once', async () => {
    const { start, student, answers } = await fixture();
    const attempt = await start();
    await service.saveDraftAnswers(attempt._id, student._id, answers);
    await QuizAttempt.updateOne({ _id: attempt._id }, { startedAt: new Date(Date.now() - 3600000) });
    const [submit, ...jobs] = await Promise.all([
      service.submitAttempt(attempt._id, student._id, []).catch(error => error),
      service.expireOverdueAttempts(), service.expireOverdueAttempts(),
    ]);
    expect(jobs.every(j => j.failed === 0)).toBe(true);
    expect(jobs.reduce((n, j) => n + j.graded, submit.status === 'reviewed' ? 1 : 0)).toBe(1);
    expect((await QuizAttempt.findById(attempt.id)).scorePercent).toBe(100);
    await checkAward(student, attempt._id);
  });

  test('parallel teacher reviews and later corrections never duplicate diamonds', async () => {
    const { start, teacher, student, quiz, answers } = await fixture();
    const open = await Question.create({ quiz: quiz._id, text: 'Explain', type: 'open_ended', points: 1, order: 3 });
    const attempt = await start();
    await service.submitAttempt(attempt._id, student._id, [...answers, { questionId: String(open._id), givenAnswer: 'OK' }]);
    const review = pointsEarned => service.reviewOpenEnded(attempt._id, teacher._id, [
      { questionId: String(open._id), pointsEarned, isCorrect: pointsEarned > 0 },
    ]);
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => review(1)));
    expect(results.some(r => r.status === 'fulfilled')).toBe(true);
    for (const r of results) if (r.status === 'rejected') expect(r.reason.code).toBe('ATTEMPT_CONFLICT');
    expect((await review(0)).scorePercent).toBe(67);
    await checkAward(student, attempt._id);
  });
});

describe('Quiz attempts', () => {
  test('to\'g\'ri javoblar bilan submit qilinsa ball to\'g\'ri hisoblanadi', async () => {
    const { user: teacher } = await createUser({ role: 'teacher' });
    const { token: studentToken } = await createUser({ role: 'student' });
    const { quiz, mcq, tf } = await setupQuiz(teacher._id);

    const startRes = await request(app)
      .post(`/api/v1/quizzes/${quiz._id}/start`)
      .set('Authorization', `Bearer ${studentToken}`);

    expect(startRes.status).toBe(201);
    const attemptId = startRes.body.data.attempt._id;

    const submitRes = await request(app)
      .post(`/api/v1/quizzes/attempts/${attemptId}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        answers: [
          { questionId: mcq._id.toString(), givenAnswer: 1 },
          { questionId: tf._id.toString(), givenAnswer: true },
        ],
      });

    expect(submitRes.status).toBe(200);
    expect(submitRes.body.data.attempt.scorePercent).toBe(100);
    expect(submitRes.body.data.attempt.passed).toBe(true);
  });

  test('maxAttempts dan ko\'p marta boshlab bo\'lmaydi', async () => {
    const { user: teacher } = await createUser({ role: 'teacher' });
    const { token: studentToken } = await createUser({ role: 'student' });
    const { quiz, mcq, tf } = await setupQuiz(teacher._id, { maxAttempts: 1 });

    const startRes = await request(app)
      .post(`/api/v1/quizzes/${quiz._id}/start`)
      .set('Authorization', `Bearer ${studentToken}`);

    const attemptId = startRes.body.data.attempt._id;

    await request(app)
      .post(`/api/v1/quizzes/attempts/${attemptId}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        answers: [
          { questionId: mcq._id.toString(), givenAnswer: 1 },
          { questionId: tf._id.toString(), givenAnswer: true },
        ],
      });

    const secondStartRes = await request(app)
      .post(`/api/v1/quizzes/${quiz._id}/start`)
      .set('Authorization', `Bearer ${studentToken}`);

    expect(secondStartRes.status).toBe(400);
  });

  test('vaqt limiti tugagandan so\'ng submit qilinsa attempt "expired" bo\'ladi', async () => {
    const { user: teacher } = await createUser({ role: 'teacher' });
    const { token: studentToken } = await createUser({ role: 'student' });
    const { quiz, mcq, tf } = await setupQuiz(teacher._id, { timeLimit: 10 });

    const startRes = await request(app)
      .post(`/api/v1/quizzes/${quiz._id}/start`)
      .set('Authorization', `Bearer ${studentToken}`);

    const attemptId = startRes.body.data.attempt._id;

    // Boshlangan vaqtni orqaga suramiz — 10 daqiqalik limit allaqachon tugagan bo'lsin
    await QuizAttempt.findByIdAndUpdate(attemptId, {
      startedAt: new Date(Date.now() - 20 * 60 * 1000),
    });

    const submitRes = await request(app)
      .post(`/api/v1/quizzes/attempts/${attemptId}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        answers: [
          { questionId: mcq._id.toString(), givenAnswer: 1 },
          { questionId: tf._id.toString(), givenAnswer: true },
        ],
      });

    expect(submitRes.status).toBe(400);

    const attempt = await QuizAttempt.findById(attemptId);
    expect(attempt.status).toBe('expired');
    expect(attempt.scorePercent).toBe(0);
    // Davomiylik — o'quvchi qaytgan payt emas, vaqt limiti
    expect(attempt.durationSeconds).toBe(10 * 60);
  });

  describe('saqlangan javoblar (draft)', () => {
    const startQuiz = async (quizOverrides) => {
      const { user: teacher } = await createUser({ role: 'teacher' });
      const { token } = await createUser({ role: 'student' });
      const { quiz, mcq, tf } = await setupQuiz(teacher._id, quizOverrides);
      const startRes = await request(app)
        .post(`/api/v1/quizzes/${quiz._id}/start`)
        .set('Authorization', `Bearer ${token}`);
      return { token, quiz, mcq, tf, attemptId: startRes.body.data.attempt._id };
    };
    const save = (attemptId, token, answers) =>
      request(app)
        .put(`/api/v1/quizzes/attempts/${attemptId}/answers`)
        .set('Authorization', `Bearer ${token}`)
        .send({ answers });

    test('qayta boshlanganda (resume) saqlangan javoblar qaytadi', async () => {
      const { token, quiz, mcq, attemptId } = await startQuiz();
      await save(attemptId, token, [{ questionId: mcq._id.toString(), givenAnswer: 0 }]);

      const resumeRes = await request(app)
        .post(`/api/v1/quizzes/${quiz._id}/start`)
        .set('Authorization', `Bearer ${token}`);
      expect(resumeRes.body.data.attempt._id).toBe(attemptId);
      expect(resumeRes.body.data.attempt.draftAnswers).toEqual([
        { question: mcq._id.toString(), givenAnswer: 0 },
      ]);
    });

    test('kech yuborilsa — yuborilgan emas, vaqt ichida saqlangan javoblar baholanadi', async () => {
      const { token, mcq, tf, attemptId } = await startQuiz({ timeLimit: 10 });
      // Vaqt ichida faqat bitta to'g'ri javob saqlangan
      await save(attemptId, token, [{ questionId: mcq._id.toString(), givenAnswer: 1 }]);
      await QuizAttempt.findByIdAndUpdate(attemptId, {
        startedAt: new Date(Date.now() - 20 * 60 * 1000),
      });

      // Vaqt tugagach ikkala to'g'ri javob bilan yuboradi — ikkinchisi hisoblanmaydi
      const submitRes = await request(app)
        .post(`/api/v1/quizzes/attempts/${attemptId}/submit`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          answers: [
            { questionId: mcq._id.toString(), givenAnswer: 1 },
            { questionId: tf._id.toString(), givenAnswer: true },
          ],
        });

      expect(submitRes.status).toBe(200);
      const attempt = await QuizAttempt.findById(attemptId);
      expect(attempt.status).toBe('reviewed');
      expect(attempt.scorePercent).toBe(50);
      expect(attempt.autoSubmitReason).toBe('time');
      expect(attempt.durationSeconds).toBe(10 * 60);
    });

    test('vaqt tugagach javob saqlab bo\'lmaydi', async () => {
      const { token, mcq, attemptId } = await startQuiz({ timeLimit: 10 });
      await QuizAttempt.findByIdAndUpdate(attemptId, {
        startedAt: new Date(Date.now() - 20 * 60 * 1000),
      });

      const res = await save(attemptId, token, [{ questionId: mcq._id.toString(), givenAnswer: 1 }]);
      expect(res.status).toBe(400);
      expect((await QuizAttempt.findById(attemptId)).draftAnswers).toHaveLength(0);
    });

    test('boshqa o\'quvchining urinishiga saqlab bo\'lmaydi', async () => {
      const { mcq, attemptId } = await startQuiz();
      const { token: otherToken } = await createUser({ role: 'student' });
      const res = await save(attemptId, otherToken, [
        { questionId: mcq._id.toString(), givenAnswer: 1 },
      ]);
      expect(res.status).toBe(403);
    });
  });

  describe('expireOverdueAttempts (cron)', () => {
    const { expireOverdueAttempts } = require('../src/modules/quiz-attempts/quizAttempt.service');

    const startAndBackdate = async (minutesAgo, quizOverrides) => {
      const { user: teacher } = await createUser({ role: 'teacher' });
      const { token } = await createUser({ role: 'student' });
      const { quiz } = await setupQuiz(teacher._id, quizOverrides);
      const startRes = await request(app)
        .post(`/api/v1/quizzes/${quiz._id}/start`)
        .set('Authorization', `Bearer ${token}`);
      const attemptId = startRes.body.data.attempt._id;
      const startedAt = new Date(Date.now() - minutesAgo * 60 * 1000);
      await QuizAttempt.findByIdAndUpdate(attemptId, { startedAt });
      return { attemptId, startedAt, quiz };
    };

    test('vaqti o\'tib ketgan tashlab ketilgan urinish expired bo\'ladi', async () => {
      const { attemptId, startedAt } = await startAndBackdate(60, { timeLimit: 30 });

      const result = await expireOverdueAttempts();
      expect(result.expired).toBeGreaterThanOrEqual(1);

      const attempt = await QuizAttempt.findById(attemptId);
      expect(attempt.status).toBe('expired');
      expect(attempt.autoSubmitReason).toBe('time');
      expect(attempt.submittedAt.getTime()).toBe(startedAt.getTime() + 30 * 60 * 1000);
      expect(attempt.scorePercent).toBe(0);
    });

    test('vaqti hali tugamagan urinishga tegmaydi', async () => {
      const { attemptId } = await startAndBackdate(10, { timeLimit: 30 });
      await expireOverdueAttempts();
      expect((await QuizAttempt.findById(attemptId)).status).toBe('in_progress');
    });

    test('vaqt endigina tugagan (frontend yuborayotgan) urinishga tegmaydi', async () => {
      // 30 daqiqa limit, 30 daqiqa 30 soniya o'tgan — GRACE + zahira ichida
      const { attemptId } = await startAndBackdate(30.5, { timeLimit: 30 });
      await expireOverdueAttempts();
      expect((await QuizAttempt.findById(attemptId)).status).toBe('in_progress');
    });

    test('saqlangan javoblar bo\'lsa cron ular bo\'yicha baholaydi', async () => {
      const { user: teacher } = await createUser({ role: 'teacher' });
      const { token } = await createUser({ role: 'student' });
      const { quiz, mcq, tf } = await setupQuiz(teacher._id, { timeLimit: 30 });
      const startRes = await request(app)
        .post(`/api/v1/quizzes/${quiz._id}/start`)
        .set('Authorization', `Bearer ${token}`);
      const attemptId = startRes.body.data.attempt._id;

      // Test davomida: 1 ta to'g'ri, 1 ta noto'g'ri javob saqlandi
      const saveRes = await request(app)
        .put(`/api/v1/quizzes/attempts/${attemptId}/answers`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          answers: [
            { questionId: mcq._id.toString(), givenAnswer: 1 },
            { questionId: tf._id.toString(), givenAnswer: false },
          ],
        });
      expect(saveRes.status).toBe(200);
      expect(saveRes.body.data.savedCount).toBe(2);

      // O'quvchi tabni yopib ketdi — vaqt o'tdi
      const startedAt = new Date(Date.now() - 60 * 60 * 1000);
      await QuizAttempt.findByIdAndUpdate(attemptId, { startedAt });

      const result = await expireOverdueAttempts();
      expect(result.graded).toBeGreaterThanOrEqual(1);

      const attempt = await QuizAttempt.findById(attemptId);
      expect(attempt.status).toBe('reviewed');
      expect(attempt.scorePercent).toBe(50);
      expect(attempt.passed).toBe(true);
      expect(attempt.autoSubmitReason).toBe('time');
      expect(attempt.submittedAt.getTime()).toBe(startedAt.getTime() + 30 * 60 * 1000);
      expect(attempt.draftAnswers).toHaveLength(0);
    });

    test('sinf uchun alohida timeLimit hisobga olinadi', async () => {
      // Umumiy 30, 5-sinf uchun 60 daqiqa — 45 daqiqa o'tgan urinish hali ochiq
      const { attemptId } = await startAndBackdate(45, {
        timeLimit: 30,
        targetGrades: [{ number: 5, letter: null, timeLimit: 60 }],
      });
      await expireOverdueAttempts();
      expect((await QuizAttempt.findById(attemptId)).status).toBe('in_progress');
    });
  });

  test('boshqa teacher quiz natijalarini ko\'ra olmaydi', async () => {
    const { user: teacher } = await createUser({ role: 'teacher' });
    const { token: otherTeacherToken } = await createUser({ role: 'teacher' });
    const { quiz } = await setupQuiz(teacher._id);

    const res = await request(app)
      .get(`/api/v1/quizzes/${quiz._id}/results`)
      .set('Authorization', `Bearer ${otherTeacherToken}`);

    expect(res.status).toBe(403);
  });

  test('o\'chirilgan o\'quvchining urinishlarida student ID saqlanadi va attempt ochiladi', async () => {
    const User = require('../src/modules/users/user.model');
    const { user: teacher, token: teacherToken } = await createUser({ role: 'teacher' });
    const { user: student } = await createUser({ role: 'student' });
    const { quiz } = await setupQuiz(teacher._id, { maxAttempts: 2 });

    const attempts = await QuizAttempt.create(
      [1, 2].map((attemptNumber) => ({
        quiz: quiz._id,
        student: student._id,
        attemptNumber,
        status: 'reviewed',
        startedAt: new Date(),
        submittedAt: new Date(),
      }))
    );
    const attemptIds = attempts.map((a) => a._id.toString());

    await User.deleteOne({ _id: student._id });

    const resultsRes = await request(app)
      .get(`/api/v1/quizzes/${quiz._id}/results`)
      .set('Authorization', `Bearer ${teacherToken}`);
    expect(resultsRes.status).toBe(200);
    const results = resultsRes.body.data.attempts ?? resultsRes.body.data;
    expect(results).toHaveLength(2);
    for (const attempt of results) {
      expect(attempt.student).toBe(student._id.toString());
    }

    const attemptRes = await request(app)
      .get(`/api/v1/quizzes/attempts/${attemptIds[0]}`)
      .set('Authorization', `Bearer ${teacherToken}`);
    expect(attemptRes.status).toBe(200);
    const attempt = attemptRes.body.data.attempt ?? attemptRes.body.data;
    expect(attempt.student).toBe(student._id.toString());
  });

  test('egasi yoki boshqa student attemptni ko\'rolmaydi, lekin admin ko\'ra oladi', async () => {
    const { user: teacher } = await createUser({ role: 'teacher' });
    const { token: studentToken } = await createUser({ role: 'student' });
    const { token: otherStudentToken } = await createUser({ role: 'student' });
    const { token: adminToken } = await createUser({ role: 'admin' });
    const { quiz } = await setupQuiz(teacher._id);

    const startRes = await request(app)
      .post(`/api/v1/quizzes/${quiz._id}/start`)
      .set('Authorization', `Bearer ${studentToken}`);
    const attemptId = startRes.body.data.attempt._id;

    const ownerRes = await request(app)
      .get(`/api/v1/quizzes/attempts/${attemptId}`)
      .set('Authorization', `Bearer ${studentToken}`);
    expect(ownerRes.status).toBe(200);

    const otherRes = await request(app)
      .get(`/api/v1/quizzes/attempts/${attemptId}`)
      .set('Authorization', `Bearer ${otherStudentToken}`);
    expect(otherRes.status).toBe(403);

    const adminRes = await request(app)
      .get(`/api/v1/quizzes/attempts/${attemptId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminRes.status).toBe(200);
  });

  test('superadmin xato ketgan urinishni o\'chira oladi, berilgan diamond qaytariladi, student qayta urinishi mumkin', async () => {
    const { user: teacher } = await createUser({ role: 'teacher' });
    const { user: student, token: studentToken } = await createUser({ role: 'student' });
    const { token: superadminToken } = await createUser({ role: 'superadmin' });
    const { quiz, mcq, tf } = await setupQuiz(teacher._id, { maxAttempts: 1 });

    const startRes = await request(app)
      .post(`/api/v1/quizzes/${quiz._id}/start`)
      .set('Authorization', `Bearer ${studentToken}`);
    const attemptId = startRes.body.data.attempt._id;

    await request(app)
      .post(`/api/v1/quizzes/attempts/${attemptId}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        answers: [
          { questionId: mcq._id.toString(), givenAnswer: 1 },
          { questionId: tf._id.toString(), givenAnswer: true },
        ],
      });

    const studentAfterSubmit = await require('../src/modules/users/user.model').findById(student._id);
    expect(studentAfterSubmit.diamonds).toBeGreaterThan(0);

    const deleteRes = await request(app)
      .delete(`/api/v1/quizzes/attempts/${attemptId}`)
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(deleteRes.status).toBe(200);

    const deletedAttempt = await QuizAttempt.findById(attemptId);
    expect(deletedAttempt).toBeNull();

    const studentAfterDelete = await require('../src/modules/users/user.model').findById(student._id);
    expect(studentAfterDelete.diamonds).toBe(0);

    const secondStartRes = await request(app)
      .post(`/api/v1/quizzes/${quiz._id}/start`)
      .set('Authorization', `Bearer ${studentToken}`);
    expect(secondStartRes.status).toBe(201);
  });

  test('teacher/admin urinishni o\'chira olmaydi, faqat superadmin', async () => {
    const { user: teacher, token: teacherToken } = await createUser({ role: 'teacher' });
    const { token: studentToken } = await createUser({ role: 'student' });
    const { quiz, mcq, tf } = await setupQuiz(teacher._id);

    const startRes = await request(app)
      .post(`/api/v1/quizzes/${quiz._id}/start`)
      .set('Authorization', `Bearer ${studentToken}`);
    const attemptId = startRes.body.data.attempt._id;

    const res = await request(app)
      .delete(`/api/v1/quizzes/attempts/${attemptId}`)
      .set('Authorization', `Bearer ${teacherToken}`);

    expect(res.status).toBe(403);
  });

  test('vaqt tugashi xatosida code: "ATTEMPT_EXPIRED" keladi', async () => {
    const { user: teacher } = await createUser({ role: 'teacher' });
    const { token: studentToken } = await createUser({ role: 'student' });
    const { quiz, mcq, tf } = await setupQuiz(teacher._id, { timeLimit: 10 });

    const startRes = await request(app)
      .post(`/api/v1/quizzes/${quiz._id}/start`)
      .set('Authorization', `Bearer ${studentToken}`);
    const attemptId = startRes.body.data.attempt._id;

    await QuizAttempt.findByIdAndUpdate(attemptId, {
      startedAt: new Date(Date.now() - 20 * 60 * 1000),
    });

    const submitRes = await request(app)
      .post(`/api/v1/quizzes/attempts/${attemptId}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        answers: [
          { questionId: mcq._id.toString(), givenAnswer: 1 },
          { questionId: tf._id.toString(), givenAnswer: true },
        ],
      });

    expect(submitRes.status).toBe(400);
    expect(submitRes.body.code).toBe('ATTEMPT_EXPIRED');
  });

  test('GET /quizzes — har bir test uchun questionsCount va student uchun myAttempts qaytadi', async () => {
    // premium teacher — aks holda maxAttempts standart tarifda 1gacha cheklanadi
    const { user: teacher } = await createUser({ role: 'teacher', tarif: 'premium' });
    const { token: studentToken } = await createUser({ role: 'student' });
    const { quiz, mcq, tf } = await setupQuiz(teacher._id, { maxAttempts: 3 });

    const beforeRes = await request(app)
      .get('/api/v1/quizzes')
      .set('Authorization', `Bearer ${studentToken}`);

    expect(beforeRes.status).toBe(200);
    const beforeQuiz = beforeRes.body.data.quizzes.find((q) => q._id === quiz._id.toString());
    expect(beforeQuiz.questionsCount).toBe(2);
    expect(beforeQuiz.myAttempts).toEqual({
      attemptsUsed: 0,
      attemptsRemaining: 3,
      maxAttempts: 3,
      bestScorePercent: null,
      hasInProgress: false,
      lastStatus: null,
    });

    const startRes = await request(app)
      .post(`/api/v1/quizzes/${quiz._id}/start`)
      .set('Authorization', `Bearer ${studentToken}`);
    const attemptId = startRes.body.data.attempt._id;

    await request(app)
      .post(`/api/v1/quizzes/attempts/${attemptId}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        answers: [
          { questionId: mcq._id.toString(), givenAnswer: 1 },
          { questionId: tf._id.toString(), givenAnswer: true },
        ],
      });

    const afterRes = await request(app)
      .get('/api/v1/quizzes')
      .set('Authorization', `Bearer ${studentToken}`);
    const afterQuiz = afterRes.body.data.quizzes.find((q) => q._id === quiz._id.toString());

    expect(afterQuiz.myAttempts).toEqual({
      attemptsUsed: 1,
      attemptsRemaining: 2,
      maxAttempts: 3,
      bestScorePercent: 100,
      hasInProgress: false,
      lastStatus: 'reviewed',
    });

    // Login qilinmagan (anonim) so'rovda myAttempts umuman bo'lmasligi kerak
    const anonRes = await request(app).get('/api/v1/quizzes');
    const anonQuiz = anonRes.body.data.quizzes.find((q) => q._id === quiz._id.toString());
    expect(anonQuiz.myAttempts).toBeUndefined();
  });

  test('GET /quizzes/my — har bir testga stats qo\'shiladi', async () => {
    const { user: teacher, token: teacherToken } = await createUser({ role: 'teacher' });
    const { token: studentToken } = await createUser({ role: 'student' });
    const { quiz, mcq, tf } = await setupQuiz(teacher._id, { maxAttempts: 3 });

    const startRes = await request(app)
      .post(`/api/v1/quizzes/${quiz._id}/start`)
      .set('Authorization', `Bearer ${studentToken}`);
    const attemptId = startRes.body.data.attempt._id;

    await request(app)
      .post(`/api/v1/quizzes/attempts/${attemptId}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        answers: [
          { questionId: mcq._id.toString(), givenAnswer: 1 },
          { questionId: tf._id.toString(), givenAnswer: true },
        ],
      });

    const res = await request(app)
      .get('/api/v1/quizzes/my')
      .set('Authorization', `Bearer ${teacherToken}`);

    expect(res.status).toBe(200);
    const myQuiz = res.body.data.quizzes.find((q) => q._id === quiz._id.toString());

    expect(myQuiz.stats).toEqual({
      attemptsCount: 1,
      avgScorePercent: 100,
      passRate: 100,
      pendingReviews: 0,
    });
  });

  test('GET /quizzes/pending-reviews — ochiq savolli urinishlar navbati, eng eskisi birinchi', async () => {
    const { user: teacher, token: teacherToken } = await createUser({ role: 'teacher' });
    const { token: otherTeacherToken } = await createUser({ role: 'teacher' });
    const { token: studentToken } = await createUser({ role: 'student' });

    const quiz = await Quiz.create({
      title: 'Ochiq savolli test',
      targetType: 'standalone',
      createdBy: teacher._id,
      timeLimit: 30,
      isActive: true,
      targetGrades: [{ number: 5, letter: null }],
    });

    const openQ = await Question.create({
      quiz: quiz._id,
      text: 'Fikringizni yozing',
      type: 'open_ended',
      points: 5,
      order: 1,
    });

    const startRes = await request(app)
      .post(`/api/v1/quizzes/${quiz._id}/start`)
      .set('Authorization', `Bearer ${studentToken}`);
    const attemptId = startRes.body.data.attempt._id;

    const submitRes = await request(app)
      .post(`/api/v1/quizzes/attempts/${attemptId}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ answers: [{ questionId: openQ._id.toString(), givenAnswer: 'mening fikrim' }] });

    expect(submitRes.body.data.attempt.status).toBe('submitted');

    const countRes = await request(app)
      .get('/api/v1/quizzes/pending-reviews/count')
      .set('Authorization', `Bearer ${teacherToken}`);
    expect(countRes.status).toBe(200);
    expect(countRes.body.data.count).toBe(1);

    const listRes = await request(app)
      .get('/api/v1/quizzes/pending-reviews')
      .set('Authorization', `Bearer ${teacherToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.total).toBe(1);
    expect(listRes.body.data.items).toHaveLength(1);
    expect(listRes.body.data.items[0].quiz.title).toBe('Ochiq savolli test');
    expect(listRes.body.data.items[0].student.name).toBeDefined();

    // Boshqa teacher (bu testning egasi emas) — navbatida ko'rinmaydi
    const otherListRes = await request(app)
      .get('/api/v1/quizzes/pending-reviews')
      .set('Authorization', `Bearer ${otherTeacherToken}`);
    expect(otherListRes.body.data.total).toBe(0);

    const otherCountRes = await request(app)
      .get('/api/v1/quizzes/pending-reviews/count')
      .set('Authorization', `Bearer ${otherTeacherToken}`);
    expect(otherCountRes.body.data.count).toBe(0);
  });

  test("anti-cheat: qoidabuzarliklar qayd etiladi va submit'da autoSubmitReason saqlanadi", async () => {
    const { user: teacher } = await createUser({ role: 'teacher' });
    const { token: studentToken } = await createUser({ role: 'student' });
    const { token: otherStudentToken } = await createUser({ role: 'student' });
    const { quiz, mcq, tf } = await setupQuiz(teacher._id);

    expect(quiz.antiCheat.enabled).toBe(true);
    expect(quiz.antiCheat.maxViolations).toBe(3);

    const startRes = await request(app)
      .post(`/api/v1/quizzes/${quiz._id}/start`)
      .set('Authorization', `Bearer ${studentToken}`);
    const attemptId = startRes.body.data.attempt._id;

    const first = await request(app)
      .post(`/api/v1/quizzes/attempts/${attemptId}/violations`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ kind: 'tab_hidden', durationMs: 4200 });
    expect(first.status).toBe(200);
    expect(first.body.data.violationCount).toBe(1);

    const second = await request(app)
      .post(`/api/v1/quizzes/attempts/${attemptId}/violations`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ kind: 'window_blur' });
    expect(second.body.data.violationCount).toBe(2);

    const badKind = await request(app)
      .post(`/api/v1/quizzes/attempts/${attemptId}/violations`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ kind: 'hack' });
    expect(badKind.status).toBe(422);

    const foreign = await request(app)
      .post(`/api/v1/quizzes/attempts/${attemptId}/violations`)
      .set('Authorization', `Bearer ${otherStudentToken}`)
      .send({ kind: 'tab_hidden' });
    expect(foreign.status).toBe(403);

    const submitRes = await request(app)
      .post(`/api/v1/quizzes/attempts/${attemptId}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        answers: [
          { questionId: mcq._id.toString(), givenAnswer: 1 },
          { questionId: tf._id.toString(), givenAnswer: true },
        ],
        autoSubmitReason: 'violations',
      });
    expect(submitRes.status).toBe(200);
    expect(submitRes.body.data.attempt.autoSubmitReason).toBe('violations');
    expect(submitRes.body.data.attempt.violations).toHaveLength(2);
    expect(submitRes.body.data.attempt.violations[0]).toMatchObject({
      kind: 'tab_hidden',
      durationMs: 4200,
    });

    // Yakunlangan urinishga qoidabuzarlik yozib bo'lmaydi
    const afterSubmit = await request(app)
      .post(`/api/v1/quizzes/attempts/${attemptId}/violations`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ kind: 'tab_hidden' });
    expect(afterSubmit.status).toBe(400);

    const saved = await QuizAttempt.findById(attemptId);
    expect(saved.violations).toHaveLength(2);
  });

  test("anti-cheat: o'qituvchi sozlamani qisman yangilasa qolgan maydon saqlanadi", async () => {
    const { user: teacher, token: teacherToken } = await createUser({ role: 'teacher' });
    const { quiz } = await setupQuiz(teacher._id, {
      antiCheat: { enabled: true, maxViolations: 5 },
    });

    const res = await request(app)
      .patch(`/api/v1/quizzes/${quiz._id}`)
      .set('Authorization', `Bearer ${teacherToken}`)
      .send({ antiCheat: { enabled: false } });

    expect(res.status).toBe(200);
    const updated = await Quiz.findById(quiz._id);
    expect(updated.antiCheat.enabled).toBe(false);
    expect(updated.antiCheat.maxViolations).toBe(5);
  });
});
