const request = require('supertest');

const mockCreate = jest.fn();
jest.mock('@anthropic-ai/sdk', () => {
  const actual = jest.requireActual('@anthropic-ai/sdk');
  const Client = jest.fn().mockImplementation(() => ({ beta: { messages: { create: mockCreate } } }));
  return Object.assign(Client, { APIConnectionError: actual.APIConnectionError });
});

const app = require('../src/app');
const { retryPolicy } = require('../src/modules/board-lessons/boardLesson.ai');
const { createUser } = require('./helpers');

const URL = '/api/v1/board-lessons';
const QUIZ = [
  { text: '1/2 + 1/2 = ?', options: ['1', '2', '1/4'], correctIndex: 0 },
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
  process.env.ANTHROPIC_API_KEY = 'test-key';
  mockCreate.mockReset();
  retryPolicy.delayMs = 0;
});

describe('Slayd mashqi', () => {
  test('slayd mashqi saqlanadi', async () => {
    const { token } = await createUser({ role: 'teacher' });
    const res = await create(token);
    expect(res.status).toBe(201);
    const [first, second] = res.body.data.lesson.slides;
    expect(first.quiz).toHaveLength(2);
    expect(first.quiz[1]).toMatchObject({ options: ['Ha', "Yo'q"], correctIndex: 1 });
    expect(second.quiz).toEqual([]);
  });

  test("noto'g'ri savollar 422 bilan slaydga bog'lanadi", async () => {
    const { token } = await createUser({ role: 'teacher' });
    const bad = (quiz) => create(token, { ...LESSON, slides: [{ ...LESSON.slides[0], quiz }] });

    const cases = [
      [{ text: '', options: ['a', 'b'], correctIndex: 0 }],
      [{ text: 'Savol', options: ['a'], correctIndex: 0 }],
      [{ text: 'Savol', options: ['a', 'b'], correctIndex: 2 }],
      [{ text: 'Savol', options: ['a', ' '], correctIndex: 0 }],
      Array.from({ length: 11 }, () => QUIZ[0]),
    ];
    for (const quiz of cases) {
      const res = await bad(quiz);
      expect(res.status).toBe(422);
      expect(res.body.errors.map((e) => e.field)).toContain('slides[0].quiz');
    }
  });

  test('AI slayd matnidan savollar tuzadi (saqlanmaydi)', async () => {
    const { token } = await createUser({ role: 'teacher' });
    mockCreate.mockResolvedValue({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify({
        questions: [
          { text: '1/3 + 1/3 = ?', options: ['2/3', '2/6', '1/3'], correctIndex: 0 },
          { text: 'Maxraj nima qiladi?', options: ["O'zgarmaydi", "Qo'shiladi"], correctIndex: 0 },
        ],
      }) }],
    });
    const res = await auth(request(app).post(`${URL}/slide-quiz/generate`), token).send({
      title: 'Qoida',
      body: "<p>Maxrajlar bir xil bo'lsa suratlar qo'shiladi</p>",
      grade: 5,
      count: 2,
    });
    expect(res.status).toBe(200);
    expect(res.body.data.questions).toHaveLength(2);
    expect(res.body.data.questions[0]).toMatchObject({ options: ['2/3', '2/6', '1/3'], correctIndex: 0 });
  });

  test("AI: matnsiz slayd 400, count chegaradan tashqari 422", async () => {
    const { token } = await createUser({ role: 'teacher' });
    const gen = (body) => auth(request(app).post(`${URL}/slide-quiz/generate`), token).send(body);
    expect((await gen({ body: '<p>qisqa</p>', count: 3 })).status).toBe(400);
    expect((await gen({ title: 'Qoida', count: 11 })).status).toBe(422);
    expect(mockCreate).not.toHaveBeenCalled();
  });
});
