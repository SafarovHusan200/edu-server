// Standart o'qituvchi haftasiga 2 ta YANGI testni faollashtiradi; premium va admin cheklovsiz

const request = require('supertest');
const app = require('../src/app');
const Quiz = require('../src/modules/quizzes/quiz.model');
const Question = require('../src/modules/questions/question.model');
const QuizAttempt = require('../src/modules/quiz-attempts/quizAttempt.model');
const QuizActivation = require('../src/modules/quizzes/quizActivation.model');
const { currentWeek } = require('../src/modules/quizzes/quizActivation.service');
const { createUser } = require('./helpers');

jest.mock('../src/bot/telegramNotifier');

const auth = (token) => ({ Authorization: `Bearer ${token}` });

const createReadyQuiz = async (teacher, { questions = 10, ...overrides } = {}) => {
  const quiz = await Quiz.create({
    title: 'Test',
    targetType: 'standalone',
    createdBy: teacher._id,
    timeLimit: 20,
    targetGrades: [{ number: 3, letter: null }],
    ...overrides,
  });
  await Question.insertMany(
    Array.from({ length: questions }, (_, i) => ({
      quiz: quiz._id,
      text: `Savol ${i}`,
      type: 'true_false',
      correctAnswer: true,
      points: 1,
      order: i,
    }))
  );
  return quiz;
};

const setActive = (token, quiz, isActive = true) =>
  request(app).patch(`/api/v1/quizzes/${quiz._id}`).set(auth(token)).send({ isActive });
const getUsage = async (token) =>
  (await request(app).get('/api/v1/quizzes/activation-usage').set(auth(token))).body.data.usage;

describe('Testlarni faollashtirish haftalik limiti', () => {
  test("uchinchi yangi test 403 PREMIUM_REQUIRED, qoralama bo'lib qoladi", async () => {
    const { user, token } = await createUser({ role: 'teacher' });
    const b = await createReadyQuiz(user);

    expect(await getUsage(token)).toMatchObject({ unlimited: false, limit: 2, used: 0, remaining: 2 });
    expect((await setActive(token, await createReadyQuiz(user))).status).toBe(200);
    expect(await getUsage(token)).toMatchObject({ used: 1, remaining: 1 });
    expect((await setActive(token, await createReadyQuiz(user))).status).toBe(200);
    expect(await getUsage(token)).toMatchObject({ used: 2, remaining: 0 });

    const blocked = await setActive(token, b);
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('PREMIUM_REQUIRED');
    expect((await Quiz.findById(b._id)).isActive).toBe(false);

    // Satr ko'rinishidagi qiymat bilan ham aylanib o'tib bo'lmaydi
    expect((await setActive(token, b, 'true')).status).toBe(403);
    // Boshqa maydonlarni tahrirlash cheklanmaydi
    const edit = await request(app).patch(`/api/v1/quizzes/${b._id}`).set(auth(token)).send({ title: 'Yangi' });
    expect(edit.status).toBe(200);
  });

  test("o'chirib qayta yoqish sanalmaydi; testni o'chirish limitni qaytarmaydi", async () => {
    const { user, token } = await createUser({ role: 'teacher' });
    const [a, b] = [await createReadyQuiz(user), await createReadyQuiz(user)];
    await setActive(token, a);
    await setActive(token, a, false);
    expect((await setActive(token, a)).status).toBe(200);
    expect((await getUsage(token)).used).toBe(1);

    await setActive(token, await createReadyQuiz(user));
    await request(app).delete(`/api/v1/quizzes/${a._id}`).set(auth(token));
    expect((await setActive(token, b)).status).toBe(403);
  });

  test('savoli yetmagan urinish limitni yemaydi', async () => {
    const { user, token } = await createUser({ role: 'teacher' });
    const quiz = await createReadyQuiz(user, { questions: 2 });
    expect((await setActive(token, quiz)).status).toBe(400);
    expect((await getUsage(token)).used).toBe(0);
  });

  test("limitdan oldingi testlar yangi hisoblanmaydi", async () => {
    const { user, token } = await createUser({ role: 'teacher' });
    const wasOn = await createReadyQuiz(user, { isActive: true });
    const attempted = await createReadyQuiz(user);
    await QuizAttempt.create({ quiz: attempted._id, student: user._id, attemptNumber: 1, status: 'reviewed' });

    await setActive(token, wasOn, false);
    expect((await setActive(token, wasOn)).status).toBe(200);
    expect((await setActive(token, attempted)).status).toBe(200);
    expect((await getUsage(token)).used).toBe(0);
    expect((await setActive(token, await createReadyQuiz(user))).status).toBe(200);
  });

  test("yangi haftada limit yangilanadi; boshqa o'qituvchiga ta'sir qilmaydi", async () => {
    const { user, token } = await createUser({ role: 'teacher' });
    const other = await createUser({ role: 'teacher' });
    await setActive(token, await createReadyQuiz(user));
    await setActive(token, await createReadyQuiz(user));
    expect((await setActive(token, await createReadyQuiz(user))).status).toBe(403);
    expect((await setActive(other.token, await createReadyQuiz(other.user))).status).toBe(200);

    const lastWeek = currentWeek(Date.now() - 7 * 86400000).key;
    await QuizActivation.updateMany({ user: user._id }, { week: lastWeek });
    expect((await setActive(token, await createReadyQuiz(user))).status).toBe(200);
  });

  test("premium va admin cheklovsiz, muddati o'tgan premium cheklangan", async () => {
    const activateThree = async (overrides) => {
      const { user, token } = await createUser(overrides);
      await setActive(token, await createReadyQuiz(user));
      await setActive(token, await createReadyQuiz(user));
      return (await setActive(token, await createReadyQuiz(user))).status;
    };
    const inDays = (days) => new Date(Date.now() + days * 86400000);
    expect(await activateThree({ role: 'teacher', tarif: 'premium', premiumExpiresAt: inDays(5) })).toBe(200);
    expect(await activateThree({ role: 'admin' })).toBe(200);
    expect(await activateThree({ role: 'teacher', tarif: 'premium', premiumExpiresAt: inDays(-1) })).toBe(403);
  });

  test('hafta dushanba 00:00 da (Toshkent) almashadi', () => {
    const before = currentWeek(Date.parse('2026-12-27T23:59:59+05:00')); // yakshanba
    const after = currentWeek(Date.parse('2026-12-28T00:00:00+05:00')); // dushanba
    expect(before.key).toBe('2026-12-21');
    expect(before.resetsAt.toISOString()).toBe('2026-12-27T19:00:00.000Z');
    expect(after.key).toBe('2026-12-28');
  });

  test("o'quvchi limitni ko'ra olmaydi", async () => {
    const { token } = await createUser({ role: 'student' });
    const res = await request(app).get('/api/v1/quizzes/activation-usage').set(auth(token));
    expect(res.status).toBe(403);
  });
});
