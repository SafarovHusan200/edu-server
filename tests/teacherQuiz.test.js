const request = require('supertest');
const app = require('../src/app');
const Quiz = require('../src/modules/quizzes/quiz.model');
const QuizAttempt = require('../src/modules/quiz-attempts/quizAttempt.model');
const Question = require('../src/modules/questions/question.model');
const Notification = require('../src/modules/notifications/notification.model');
const User = require('../src/modules/users/user.model');
const { createUser } = require('./helpers');

const auth = (req, token) => req.set('Authorization', `Bearer ${token}`);
const api = '/api/v1/quizzes';

describe("O'qituvchilar uchun test (audience='teachers')", () => {
  let owner;
  let taker;
  let other;
  let student;
  let admin;

  const payload = (extra = {}) => ({
    title: 'Malaka testi',
    targetType: 'standalone',
    timeLimit: 30,
    maxAttempts: 1,
    audience: 'teachers',
    targetTeachers: [String(taker.user._id)],
    ...extra,
  });
  const create = (extra) => auth(request(app).post(api), owner.token).send(payload(extra));
  const patch = (id, body) => auth(request(app).patch(`${api}/${id}`), owner.token).send(body);

  // Bitta savolli faol test
  const activeQuiz = async (questionExtra = {}) => {
    const id = (await create()).body.data.quiz._id;
    const question = await Question.create({
      quiz: id,
      text: '2 + 2 = ?',
      type: 'multiple_choice',
      options: [{ label: 'A', text: '3' }, { label: 'B', text: '4' }],
      correctAnswer: 1,
      ...questionExtra,
    });
    const res = await patch(id, { isActive: true });
    expect(res.status).toBe(200);
    return { id, question };
  };
  const start = (id, token) => auth(request(app).post(`${api}/${id}/start`), token);
  const submit = (attemptId, token, question, givenAnswer = 1) =>
    auth(request(app).post(`${api}/attempts/${attemptId}/submit`), token).send({
      answers: [{ questionId: question._id, givenAnswer }],
    });

  beforeEach(async () => {
    owner = await createUser({ role: 'teacher', name: 'Egasi' });
    taker = await createUser({ role: 'teacher', name: 'Ishlovchi' });
    other = await createUser({ role: 'teacher', name: 'Begona' });
    student = await createUser({ role: 'student' });
    admin = await createUser({ role: 'admin' });
  });

  test('sinfsiz yaratiladi, takror ID birlashtiriladi', async () => {
    const id = String(taker.user._id);
    const res = await create({ targetTeachers: [id, id] });
    expect(res.status).toBe(201);
    expect(res.body.data.quiz.audience).toBe('teachers');
    expect(res.body.data.quiz.targetGrades).toEqual([]);
    expect(res.body.data.quiz.targetTeachers).toEqual([id]);
  });

  test("noto'g'ri o'qituvchilar ro'yxati rad etiladi", async () => {
    expect((await create({ targetTeachers: [] })).status).toBe(422);
    expect((await create({ targetTeachers: ['abc'] })).status).toBe(422);
    expect((await create({ targetTeachers: [String(student.user._id)] })).status).toBe(400);
    expect((await create({ targetTeachers: [String(owner.user._id)] })).status).toBe(400);
  });

  test("o'quvchilar testi avvalgidek sinf talab qiladi", async () => {
    const res = await create({ audience: undefined, targetTeachers: undefined });
    expect(res.status).toBe(422);
  });

  test('savolsiz test yoqilmaydi, bitta savol bilan yoqiladi', async () => {
    const id = (await create()).body.data.quiz._id;
    expect((await patch(id, { isActive: true })).status).toBe(400);
    await activeQuiz();
  });

  test('tahrirda audience va sinflar o\'zgarmaydi, o\'qituvchilar o\'zgaradi', async () => {
    const id = (await create()).body.data.quiz._id;
    const res = await patch(id, {
      audience: 'students',
      targetGrades: [{ number: 5 }],
      targetTeachers: [String(other.user._id)],
    });
    expect(res.status).toBe(200);
    const quiz = await Quiz.findById(id);
    expect(quiz.audience).toBe('teachers');
    expect(quiz.targetGrades).toHaveLength(0);
    expect(quiz.targetTeachers.map(String)).toEqual([String(other.user._id)]);
    expect((await patch(id, { targetTeachers: [] })).status).toBe(400);
  });

  test("ro'yxat faqat tanlangan o'qituvchida, umumiy ro'yxatda ko'rinmaydi", async () => {
    const { id } = await activeQuiz();
    const assigned = async (token) =>
      (await auth(request(app).get(`${api}/assigned`), token)).body.data.quizzes;

    const mine = await assigned(taker.token);
    expect(mine.map((q) => q._id)).toEqual([id]);
    expect(mine[0].questionsCount).toBe(1);
    expect(mine[0].myAttempts.attemptsRemaining).toBe(1);
    expect(mine[0].targetTeachers).toBeUndefined();
    expect(await assigned(other.token)).toEqual([]);
    expect((await auth(request(app).get(`${api}/assigned`), student.token)).status).toBe(403);

    const publicList = await request(app).get(api);
    expect(publicList.body.data.quizzes).toEqual([]);
    const adminList = await auth(request(app).get(api), admin.token);
    expect(adminList.body.data.quizzes).toHaveLength(1);
  });

  test("faqat tanlangan o'qituvchi ochadi va boshlaydi, javoblar yashirin", async () => {
    const { id } = await activeQuiz({ sampleAnswer: 'maxfiy' });
    expect((await request(app).get(`${api}/${id}`)).status).toBe(403);
    for (const { token } of [other, student]) {
      expect((await auth(request(app).get(`${api}/${id}`), token)).status).toBe(403);
      expect((await start(id, token)).status).toBe(403);
    }
    expect((await start(id, owner.token)).status).toBe(403);

    const open = await auth(request(app).get(`${api}/${id}`), taker.token);
    expect(open.status).toBe(200);
    expect(open.body.data.quiz.targetTeachers).toBeUndefined();
    expect(open.body.data.questions[0].correctAnswer).toBeUndefined();
    expect(open.body.data.questions[0].sampleAnswer).toBeUndefined();
  });

  test("javoblar bilan ochish — faqat egasi va admin (o'quvchilar testida ham)", async () => {
    const { id } = await activeQuiz();
    const studentQuiz = await Quiz.create({
      title: 'Sinf testi', createdBy: owner.user._id, timeLimit: 20, targetGrades: [{ number: 5 }],
    });
    for (const quizId of [id, studentQuiz._id]) {
      const answers = (token) => auth(request(app).get(`${api}/${quizId}/answers`), token);
      expect((await answers(taker.token)).status).toBe(403);
      expect((await answers(owner.token)).status).toBe(200);
      expect((await answers(admin.token)).status).toBe(200);
    }
  });

  test('ishlash: natija saqlanadi, olmos berilmaydi, urinish limiti ishlaydi', async () => {
    const { id, question } = await activeQuiz();
    const attemptId = (await start(id, taker.token)).body.data.attempt._id;

    const draft = await auth(request(app).put(`${api}/attempts/${attemptId}/answers`), taker.token)
      .send({ answers: [{ questionId: question._id, givenAnswer: 1 }] });
    expect(draft.status).toBe(200);
    const violation = await auth(request(app).post(`${api}/attempts/${attemptId}/violations`), taker.token)
      .send({ kind: 'tab_hidden' });
    expect(violation.status).toBeLessThan(300);

    expect((await submit(attemptId, other.token, question)).status).toBe(403);
    const done = await submit(attemptId, taker.token, question);
    expect(done.status).toBe(200);
    expect(done.body.data.attempt.scorePercent).toBe(100);

    const attempt = await QuizAttempt.findById(attemptId);
    expect(attempt.diamondsAwarded).toBe(false);
    expect((await User.findById(taker.user._id)).diamonds).toBe(taker.user.diamonds);
    expect((await start(id, taker.token)).status).toBe(400);

    const result = await Notification.findOne({ user: taker.user._id, 'meta.attemptId': attempt._id });
    expect(result.meta.url).toContain(`/teacher/assigned-quizzes/${id}/attempts/${attemptId}`);
    const toOwner = await Notification.findOne({ user: owner.user._id });
    expect(toOwner.message).toContain("O'qituvchi: Ishlovchi");
  });

  test("natijani egasi, ishlagan o'qituvchi va admin ko'radi, boshqa o'qituvchi ko'rmaydi", async () => {
    const { id, question } = await activeQuiz();
    const attemptId = (await start(id, taker.token)).body.data.attempt._id;
    await submit(attemptId, taker.token, question);

    const one = (token) => auth(request(app).get(`${api}/attempts/${attemptId}`), token);
    for (const { token } of [owner, taker, admin]) expect((await one(token)).status).toBe(200);
    expect((await one(other.token)).status).toBe(403);

    const results = (token) => auth(request(app).get(`${api}/${id}/results`), token);
    expect((await results(owner.token)).status).toBe(200);
    expect((await results(taker.token)).status).toBe(403);
  });

  test("natijalar o'quvchilar statistikasiga qo'shilmaydi", async () => {
    const { id, question } = await activeQuiz();
    const attemptId = (await start(id, taker.token)).body.data.attempt._id;
    await submit(attemptId, taker.token, question);

    const director = await createUser({ role: 'director' });
    const trends = await auth(request(app).get('/api/v1/stats/teacher/quizzes?days=7'), owner.token);
    expect(trends.status).toBe(200);
    expect(trends.body.data.trends.summary.attempts).toBe(0);
    const mine = await auth(request(app).get('/api/v1/stats/teacher'), owner.token);
    expect(mine.status).toBe(200);
    expect(JSON.stringify(mine.body)).toContain('"totalAttempts":0');
    const report = await auth(request(app).get('/api/v1/reports/overview?days=30'), director.token);
    expect(report.status).toBe(200);
    expect(JSON.stringify(report.body)).toContain('"attempts":0');
    const teacher = await auth(request(app).get(`/api/v1/reports/teachers/${owner.user._id}?days=30`), director.token);
    expect(teacher.status).toBe(200);
  });

  test("xabar har bir o'qituvchiga bir marta boradi", async () => {
    const { id } = await activeQuiz();
    await patch(id, { isActive: false });
    await patch(id, { isActive: true });
    await patch(id, { targetTeachers: [String(taker.user._id), String(other.user._id)] });
    for (const { user } of [taker, other]) {
      const list = await Notification.find({ user: user._id });
      expect(list).toHaveLength(1);
      expect(list[0].meta.url).toContain(`/teacher/assigned-quizzes/${id}`);
    }
  });

  test("allTeachers: egasidan boshqa barcha o'qituvchilar ishlaydi, boshqa rollar emas", async () => {
    const res = await create({ allTeachers: true, targetTeachers: undefined });
    expect(res.status).toBe(201);
    const { _id: id } = res.body.data.quiz;
    expect(res.body.data.quiz.allTeachers).toBe(true);
    await Question.create({ quiz: id, text: 'S', type: 'true_false', correctAnswer: true });
    expect((await patch(id, { isActive: true })).status).toBe(200);

    // Keyin ro'yxatdan o'tgan o'qituvchi ham ko'radi
    const late = await createUser({ role: 'teacher' });
    const assigned = async (token) =>
      (await auth(request(app).get(`${api}/assigned`), token)).body.data.quizzes;
    for (const { token } of [taker, other, late]) {
      expect((await assigned(token)).map((q) => q._id)).toEqual([id]);
      expect((await auth(request(app).get(`${api}/${id}`), token)).status).toBe(200);
      expect((await start(id, token)).status).toBeLessThan(300);
    }
    expect(await assigned(owner.token)).toEqual([]);
    expect((await start(id, owner.token)).status).toBe(403);
    expect((await request(app).get(`${api}/${id}`)).status).toBe(403);
    expect((await auth(request(app).get(`${api}/${id}`), student.token)).status).toBe(403);
    expect((await start(id, student.token)).status).toBe(403);
    expect((await auth(request(app).get(`${api}/${id}/answers`), other.token)).status).toBe(403);

    expect(await Notification.countDocuments({ user: taker.user._id })).toBe(1);
    expect(await Notification.countDocuments({ user: { $in: [owner.user._id, student.user._id] } })).toBe(0);
  });

  test('allTeachers tahrirda yoqiladi va o\'chiriladi', async () => {
    const { id } = await activeQuiz();
    expect((await patch(id, { allTeachers: true })).status).toBe(200);
    expect((await Quiz.findById(id)).targetTeachers).toHaveLength(0);
    // Oddiy tahrir (masalan nom) sozlamani o'zgartirmaydi
    expect((await patch(id, { title: 'Yangi nom' })).status).toBe(200);
    expect((await Quiz.findById(id)).allTeachers).toBe(true);

    expect((await patch(id, { allTeachers: false })).status).toBe(400);
    const back = await patch(id, { allTeachers: false, targetTeachers: [String(taker.user._id)] });
    expect(back.status).toBe(200);
    expect((await auth(request(app).get(`${api}/${id}`), other.token)).status).toBe(403);
  });

  test("o'qituvchilar testi ulashilmaydi va kursga bog'lanmaydi", async () => {
    const { id } = await activeQuiz();
    const share = await auth(request(app).post(`${api}/${id}/share`), owner.token)
      .send({ toTeacherPhone: other.user.phone });
    expect(share.status).toBe(400);
    const res = await create({ targetType: 'course', targetId: String(owner.user._id) });
    expect(res.status).toBe(400);
  });
});
