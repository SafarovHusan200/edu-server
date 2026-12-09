const request = require('supertest');
const app = require('../src/app');
const Quiz = require('../src/modules/quizzes/quiz.model');
const Question = require('../src/modules/questions/question.model');
const { createUser } = require('./helpers');

const auth = (req, token) => req.set('Authorization', `Bearer ${token}`);

// 4-sinf: faollashtirish uchun kamida 10 savol
const setupQuiz = async (teacherId, { count = 30, questionsPerAttempt = null, isActive = true } = {}) => {
  const quiz = await Quiz.create({
    title: 'Matematika monitoring',
    targetType: 'standalone',
    createdBy: teacherId,
    passingScore: 60,
    maxAttempts: 3,
    timeLimit: 25,
    isActive,
    questionsPerAttempt,
    targetGrades: [{ number: 4, letter: null }],
  });
  const questions = await Question.insertMany(
    Array.from({ length: count }, (_, i) => ({
      quiz: quiz._id,
      text: `${i} + 1 = ?`,
      type: 'multiple_choice',
      options: [{ label: 'A', text: String(i) }, { label: 'B', text: String(i + 1) }],
      correctAnswer: 1,
      points: 1,
      order: i + 1,
    }))
  );
  return { quiz, questions };
};

const start = (quizId, token) => auth(request(app).post(`/api/v1/quizzes/${quizId}/start`), token);

describe("Har bir o'quvchiga tasodifiy savollar", () => {
  test("30 savoldan har bir urinishga 15 ta tasodifiy savol tushadi va faqat ular baholanadi", async () => {
    const { user: teacher } = await createUser({ role: 'teacher' });
    const { quiz, questions } = await setupQuiz(teacher._id, { questionsPerAttempt: 15 });
    const quizIds = new Set(questions.map((q) => q._id.toString()));

    const picks = [];
    for (let i = 0; i < 3; i += 1) {
      const { token } = await createUser({ role: 'student', grade: { number: 4, letter: 'A' } });
      const res = await start(quiz._id, token);
      expect(res.status).toBe(201);
      const ids = res.body.data.attempt.questions;
      expect(ids).toHaveLength(15);
      expect(new Set(ids).size).toBe(15);
      ids.forEach((id) => expect(quizIds.has(id)).toBe(true));
      picks.push({ token, attemptId: res.body.data.attempt._id, ids });
    }
    // Uchta o'quvchiga aynan bir xil to'plam tushishi amalda imkonsiz
    expect(new Set(picks.map((p) => [...p.ids].sort().join(','))).size).toBeGreaterThan(1);

    // Tanlangan 15 tadan 12 tasiga to'g'ri, yana tanlanmagan savolga ham javob yuboriladi
    const { token, attemptId, ids } = picks[0];
    const notPicked = questions.find((q) => !ids.includes(q._id.toString()));
    const answers = [
      ...ids.slice(0, 12).map((id) => ({ questionId: id, givenAnswer: 1 })),
      { questionId: notPicked._id.toString(), givenAnswer: 1 },
    ];
    const submit = await auth(request(app).post(`/api/v1/quizzes/attempts/${attemptId}/submit`), token).send({ answers });
    expect(submit.status).toBe(200);
    const { attempt } = submit.body.data;
    expect(attempt.totalPoints).toBe(15);
    expect(attempt.earnedPoints).toBe(12);
    expect(attempt.scorePercent).toBe(80);
    expect(attempt.answers).toHaveLength(15);
  });

  test("sozlanmagan yoki savollar yetarli bo'lmasa barcha savollar beriladi", async () => {
    const { user: teacher } = await createUser({ role: 'teacher' });
    const { token } = await createUser({ role: 'student', grade: { number: 4, letter: 'A' } });
    const { quiz: plain } = await setupQuiz(teacher._id, { count: 12 });
    const { quiz: big } = await setupQuiz(teacher._id, { count: 12, questionsPerAttempt: 20 });

    expect((await start(plain._id, token)).body.data.attempt.questions).toBeUndefined();
    expect((await start(big._id, token)).body.data.attempt.questions).toBeUndefined();
  });

  test("o'qituvchi sonni o'zgartiradi; faol testda minimal sondan kam bo'lmaydi", async () => {
    const { user: teacher, token } = await createUser({ role: 'teacher' });
    const { quiz } = await setupQuiz(teacher._id);
    const patch = (body) => auth(request(app).patch(`/api/v1/quizzes/${quiz._id}`), token).send(body);

    expect((await patch({ questionsPerAttempt: 15 })).status).toBe(200);
    expect((await Quiz.findById(quiz._id)).questionsPerAttempt).toBe(15);

    // 4-sinf uchun kamida 10 ta
    expect((await patch({ questionsPerAttempt: 5 })).status).toBe(400);
    expect((await patch({ questionsPerAttempt: 2.5 })).status).toBe(400);

    expect((await patch({ questionsPerAttempt: null })).status).toBe(200);
    expect((await Quiz.findById(quiz._id)).questionsPerAttempt).toBeNull();
  });
});
