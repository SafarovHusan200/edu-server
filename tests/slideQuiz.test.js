const request = require('supertest');

const mockGenerateContent = jest.fn();
jest.mock('@google/genai', () => {
  const actual = jest.requireActual('@google/genai');
  return {
    Type: actual.Type,
    GoogleGenAI: jest.fn().mockImplementation(() => ({ models: { generateContent: mockGenerateContent } })),
  };
});
jest.mock('../src/bot/telegramNotifier');

const app = require('../src/app');
const gameManager = require('../src/modules/live-quiz/liveGame.manager');
const { retryPolicy } = require('../src/modules/board-lessons/boardLesson.ai');
const { createUser } = require('./helpers');

const URL = '/api/v1/board-lessons';
const QUIZ = [
  { text: '1/2 + 1/2 = ?', options: ['1', '2', '1/4'], correctIndex: 0, timeLimit: 20 },
  { text: "Maxraj o'zgaradimi?", options: ['Ha', "Yo'q"], correctIndex: 1 },
];
const LESSON = {
  title: 'Kasrlar',
  grade: 5,
  theme: 'ocean',
  slides: [
    { title: 'Qoida', body: "Maxrajlar bir xil bo'lsa suratlar qo'shiladi", layout: 'text', quiz: QUIZ },
    { title: 'Xulosa', body: 'Tamom', layout: 'text' },
  ],
  exercises: [],
};

const auth = (req, token) => req.set('Authorization', `Bearer ${token}`);
const create = (token, body = LESSON) => auth(request(app).post(URL), token).send(body);

const ENV = { ...process.env };
let consoleSpy;
beforeAll(() => {
  consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(() => {
  consoleSpy.mockRestore();
  process.env = ENV;
});
beforeEach(() => {
  process.env.GEMINI_API_KEY = 'test-key';
  process.env.GEMINI_MODEL = 'test-flash-model';
  mockGenerateContent.mockReset();
  retryPolicy.delayMs = 0;
});
afterEach(() => gameManager.resetAll());

describe('Slayd jonli testi', () => {
  test('slayd testi saqlanadi, vaqt standart 20 soniya', async () => {
    const { token } = await createUser({ role: 'teacher' });
    const res = await create(token);
    expect(res.status).toBe(201);
    const [first, second] = res.body.data.lesson.slides;
    expect(first.quiz).toHaveLength(2);
    expect(first.quiz[1]).toMatchObject({ options: ['Ha', "Yo'q"], correctIndex: 1, timeLimit: 20 });
    expect(second.quiz).toEqual([]);
  });

  test("noto'g'ri savollar 422 bilan slaydga bog'lanadi", async () => {
    const { token } = await createUser({ role: 'teacher' });
    const bad = (quiz) => create(token, { ...LESSON, slides: [{ ...LESSON.slides[0], quiz }] });

    const cases = [
      [{ text: '', options: ['a', 'b'], correctIndex: 0 }],
      [{ text: 'Savol', options: ['a'], correctIndex: 0 }],
      [{ text: 'Savol', options: ['a', 'b'], correctIndex: 2 }],
      [{ text: 'Savol', options: ['a', 'b'], correctIndex: 0, timeLimit: 500 }],
      Array.from({ length: 11 }, () => QUIZ[0]),
    ];
    for (const quiz of cases) {
      const res = await bad(quiz);
      expect(res.status).toBe(422);
      expect(res.body.errors.map((e) => e.field)).toContain('slides[0].quiz');
    }
  });

  test("slayddan jonli o'yin boshlanadi, savollar slayddan olinadi", async () => {
    const { token } = await createUser({ role: 'teacher' });
    const lesson = (await create(token)).body.data.lesson;
    const slideId = lesson.slides[0]._id;

    const res = await auth(request(app).post(`${URL}/${lesson._id}/slides/${slideId}/live`), token);
    expect(res.status).toBe(201);
    const { session } = res.body.data;
    expect(session).toMatchObject({ quizTitle: 'Kasrlar: Qoida', totalQuestions: 2 });

    const game = gameManager.getGame(session.pin);
    expect(game.boardLessonId).toBe(lesson._id);
    expect(game.questions.map((q) => q.options)).toEqual([QUIZ[0].options, QUIZ[1].options]);
  });

  test("savolsiz slayd 400, begona o'qituvchi 403, noma'lum slayd 404", async () => {
    const { token } = await createUser({ role: 'teacher' });
    const { token: other } = await createUser({ role: 'teacher' });
    const lesson = (await create(token)).body.data.lesson;
    const live = (slideId, t = token) => auth(request(app).post(`${URL}/${lesson._id}/slides/${slideId}/live`), t);

    expect((await live(lesson.slides[1]._id)).status).toBe(400);
    expect((await live(lesson.slides[0]._id, other)).status).toBe(403);
    expect((await live('6b0d5d76c96b9f5a97db7600')).status).toBe(404);
    expect((await live('xyz')).status).toBe(404);
  });

  test('AI slayd matnidan savollar tuzadi (saqlanmaydi)', async () => {
    const { token } = await createUser({ role: 'teacher' });
    mockGenerateContent.mockResolvedValue({
      text: JSON.stringify({
        questions: [
          { text: '1/3 + 1/3 = ?', options: ['2/3', '2/6', '1/3'], correctIndex: 0 },
          { text: 'Maxraj nima qiladi?', options: ["O'zgarmaydi", "Qo'shiladi"], correctIndex: 0 },
        ],
      }),
    });
    const res = await auth(request(app).post(`${URL}/slide-quiz/generate`), token).send({
      title: 'Qoida',
      body: "<p>Maxrajlar bir xil bo'lsa suratlar qo'shiladi</p>",
      grade: 5,
      count: 2,
    });
    expect(res.status).toBe(200);
    expect(res.body.data.questions).toHaveLength(2);
    expect(res.body.data.questions[0]).toMatchObject({ options: ['2/3', '2/6', '1/3'], correctIndex: 0, timeLimit: 20 });
  });

  test("AI: matnsiz slayd 400, count chegaradan tashqari 422", async () => {
    const { token } = await createUser({ role: 'teacher' });
    const gen = (body) => auth(request(app).post(`${URL}/slide-quiz/generate`), token).send(body);
    expect((await gen({ body: '<p>qisqa</p>', count: 3 })).status).toBe(400);
    expect((await gen({ title: 'Qoida', count: 11 })).status).toBe(422);
    expect(mockGenerateContent).not.toHaveBeenCalled();
  });
});
