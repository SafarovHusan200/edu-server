const request = require('supertest');

// Claude SDK mock — haqiqiy tarmoq so'rovi ketmaydi. Xato klassi asl SDK'dan olinadi.
const mockCreate = jest.fn();
jest.mock('@anthropic-ai/sdk', () => {
  const actual = jest.requireActual('@anthropic-ai/sdk');
  const Client = jest.fn().mockImplementation(() => ({ beta: { messages: { create: mockCreate } } }));
  return Object.assign(Client, { APIConnectionError: actual.APIConnectionError });
});

const app = require('../src/app');
const { createUser } = require('./helpers');

const URL = '/api/v1/board-lessons/generate';
const BODY = { topic: "Oddiy kasrlarni qo'shish", grade: 5, subject: 'Matematika', slideCount: 4, exerciseCount: 5 };

const GOOD = {
  title: "Oddiy kasrlarni qo'shish",
  description: "Bir xil maxrajli kasrlarni qo'shishni o'rganamiz.",
  subject: 'Matematika',
  theme: 'sunset',
  slides: [
    { title: 'Pitsa savoli', body: "Pitsaning **1/4** qismi va yana 1/4 qismi — jami qancha?", icon: 'lightbulb' },
    { title: 'Qoida', body: "- Maxrajlar bir xil bo'lsa\n- **suratlar** qo'shiladi", icon: 'book' },
    { title: 'Misol', body: '3/4 + 1/4 = 4/4 = 1', icon: 'calculator' },
    { title: 'Xulosa', body: "Maxraj o'zgarmaydi", icon: 'trophy' },
  ],
  exercises: [
    { text: '1/5 + 2/5 = ?', options: ['3/5', '3/10', '2/5'], correctIndex: 0 },
    { text: '2/7 + 3/7 = ?', options: ['5/14', '5/7'], correctIndex: 1 },
  ],
};

const reply = (obj, stop_reason = 'end_turn') => ({
  stop_reason,
  content: [
    { type: 'thinking', thinking: '', signature: 'x' },
    { type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj) },
  ],
});
const overloaded = () => Object.assign(new Error('529 overloaded_error: Overloaded'), { status: 529 });

// Qayta urinishlar orasidagi kutish testlarni sekinlashtirmasin
const { retryPolicy } = require('../src/modules/board-lessons/boardLesson.ai');
const RETRY_DEFAULTS = { ...retryPolicy };
beforeEach(() => Object.assign(retryPolicy, RETRY_DEFAULTS, { delayMs: 0 }));
const post = (token, body = BODY) => request(app).post(URL).set('Authorization', `Bearer ${token}`).send(body);

let teacherToken;
const ENV = { ...process.env };

beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = 'test-key';
  process.env.ANTHROPIC_MODEL = 'test-main-model';
  delete process.env.ANTHROPIC_FALLBACK_MODEL;
  mockCreate.mockReset();
  ({ token: teacherToken } = await createUser({ role: 'teacher' }));
});

// AI qatlami xatolarni console.error'ga yozadi — test logini toza saqlash uchun
let consoleSpy;
beforeAll(() => {
  consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterAll(() => {
  consoleSpy.mockRestore();
  process.env = ENV;
});

describe('POST /board-lessons/generate (AI qoralama)', () => {
  test('student 403 oladi, Claude chaqirilmaydi', async () => {
    const { token } = await createUser({ role: 'student' });
    const res = await post(token);
    expect(res.status).toBe(403);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("teacher qoralama oladi, bazaga saqlanmaydi; Claude to'g'ri parametrlar bilan chaqiriladi", async () => {
    mockCreate.mockResolvedValue(reply(GOOD));

    const res = await post(teacherToken);
    expect(res.status).toBe(200);
    const { draft } = res.body.data;
    expect(draft).toMatchObject({ title: GOOD.title, grade: 5, subject: 'Matematika', theme: 'sunset' });
    expect(draft.slides).toHaveLength(4);
    // AI markdown yozadi — server uni HTML'ga o'giradi
    expect(draft.slides[0]).toEqual({
      ...GOOD.slides[0],
      body: '<p>Pitsaning <strong>1/4</strong> qismi va yana 1/4 qismi — jami qancha?</p>',
      layout: 'text',
      image: null,
      theme: null,
    });
    expect(draft.slides[1].body).toBe(
      "<ul>\n<li>Maxrajlar bir xil bo'lsa</li>\n<li><strong>suratlar</strong> qo'shiladi</li>\n</ul>"
    );
    expect(draft.exercises[1]).toEqual({ ...GOOD.exercises[1], text: '<p>2/7 + 3/7 = ?</p>', image: null });

    const [args] = mockCreate.mock.calls[0];
    expect(args.model).toBe('test-main-model');
    expect(args.output_config.format.type).toBe('json_schema');
    expect(args.fallbacks).toBe('default');
    expect(args.system).toMatch(/5-sinf/);
    // O'qituvchi matni alohida ma'lumot blokida
    expect(args.messages[0].content).toMatch(/aniq 4 ta slayd va 5 ta mashq/);
    expect(args.messages[0].content).toMatch(/O'QITUVCHI KIRITGAN MA'LUMOT/);

    const list = await request(app).get('/api/v1/board-lessons').set('Authorization', `Bearer ${teacherToken}`);
    expect(list.body.data.meta.total).toBe(0);
  });

  test('buzilgan AI javobi serverda tozalanadi', async () => {
    mockCreate.mockResolvedValue(
      reply({
        title: 'T'.repeat(300),
        description: 'Tavsif <script>alert(1)</script> [havola](https://x.uz)',
        theme: 'neon',
        slides: [
          { title: 'Rasmli', body: 'Matn ![r](https://evil.com/a.png) <img src=x> https://spam.uz oxiri', icon: 'dragon' },
          { title: '', body: '   ' }, // bo'sh — tashlanadi
          { title: 'Uchinchi', body: 'ok', icon: 'atom', layout: 'split', image: '/x.png' },
        ],
        exercises: [
          { text: 'Index chegaradan tashqarida', options: ['a', 'b'], correctIndex: 5 }, // tashlanadi
          { text: '5 ta variant', options: ['A', 'B', 'C', 'D', 'E'], correctIndex: 4 },
          { text: "Bo'sh variant", options: ['', 'x', ' '], correctIndex: 1 }, // 1 ta qoladi — tashlanadi
          { text: "Bo'sh variant 2", options: ['', 'x', 'y'], correctIndex: 2 },
          { text: 'Index manfiy', options: ['a', 'b'], correctIndex: -1 }, // tashlanadi
        ],
      })
    );

    const res = await post(teacherToken);
    expect(res.status).toBe(200);
    const { draft } = res.body.data;

    expect(draft.title).toHaveLength(120);
    expect(draft.theme).toBe('ocean');
    expect(draft.description).not.toMatch(/<|https?:/);
    expect(draft.description).toMatch(/havola/);

    expect(draft.slides).toHaveLength(2);
    expect(draft.slides[0].icon).toBe('lightbulb');
    expect(draft.slides[0].body).not.toMatch(/!\[|<img|https?:|spam\.uz/);
    expect(draft.slides[1]).toMatchObject({ icon: 'atom', layout: 'text', image: null });

    expect(draft.exercises).toEqual([
      { text: '<p>5 ta variant</p>', options: ['A', 'B', 'C', 'E'], correctIndex: 3, image: null },
      { text: "<p>Bo'sh variant 2</p>", options: ['x', 'y'], correctIndex: 1, image: null },
    ]);
  });

  test("JSON buzilgan bo'lsa 1 marta qayta urinadi", async () => {
    mockCreate.mockResolvedValueOnce(reply('{"title": "yarim')).mockResolvedValueOnce(reply(GOOD));

    const res = await post(teacherToken);
    expect(res.status).toBe(200);
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  test.each(['max_tokens', 'schema_enforcement_failed'])('stop_reason %s — javob tashlanadi va qayta uriniladi', async (reason) => {
    mockCreate.mockResolvedValueOnce(reply(GOOD, reason)).mockResolvedValueOnce(reply(GOOD));
    expect((await post(teacherToken)).status).toBe(200);
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  test('AI rad etsa (refusal) — 422, qayta urinilmaydi', async () => {
    mockCreate.mockResolvedValue({ stop_reason: 'refusal', stop_details: { category: null }, content: [] });
    const res = await post(teacherToken);
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/Mavzuni boshqacha/);
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  test('ulanish uzilsa — qayta uriniladi', async () => {
    const { APIConnectionError } = require('@anthropic-ai/sdk');
    mockCreate.mockRejectedValueOnce(new APIConnectionError({ message: 'reset' })).mockResolvedValueOnce(reply(GOOD));
    expect((await post(teacherToken)).status).toBe(200);
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  test("ikki marta buzilgan JSON — 502", async () => {
    mockCreate.mockResolvedValue(reply('bu JSON emas'));

    const res = await post(teacherToken);
    expect(res.status).toBe(502);
    expect(res.body.message).toMatch(/AI javobini o'qib bo'lmadi/);
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  test("yaroqli slayd ham mashq ham qolmasa — 502", async () => {
    mockCreate.mockResolvedValue(reply({ title: 'X', slides: [], exercises: [{ text: 'a', options: ['a'], correctIndex: 0 }] }));
    expect((await post(teacherToken)).status).toBe(502);
  });

  test("kalit yo'q — 503 'AI xizmati sozlanmagan', Claude chaqirilmaydi", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const res = await post(teacherToken);
    expect(res.status).toBe(503);
    expect(res.body.message).toBe('AI xizmati sozlanmagan');
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test('provayder 429 (rate limit) — bizda ham 429, tafsilot ko\'rinmaydi', async () => {
    mockCreate.mockRejectedValue(Object.assign(new Error('rate_limit_error key=test-key'), { status: 429 }));

    const res = await post(teacherToken);
    expect(res.status).toBe(429);
    expect(res.body.message).toMatch(/AI limiti vaqtincha tugadi/);
    expect(JSON.stringify(res.body)).not.toMatch(/test-key|rate_limit_error/);
  });

  test("model band (529 overloaded) — qayta uriniladi, keyin muvaffaqiyat", async () => {
    mockCreate
      .mockRejectedValueOnce(overloaded())
      .mockRejectedValueOnce(overloaded())
      .mockResolvedValueOnce(reply(GOOD));

    expect((await post(teacherToken)).status).toBe(200);
    expect(mockCreate).toHaveBeenCalledTimes(3);
    expect(mockCreate.mock.calls.every(([args]) => args.model === 'test-main-model')).toBe(true);
  });

  test("asosiy model band — darhol ANTHROPIC_FALLBACK_MODEL'ga o'tiladi", async () => {
    process.env.ANTHROPIC_FALLBACK_MODEL = 'test-fallback-model';
    mockCreate.mockImplementation(async ({ model }) => {
      if (model === 'test-main-model') throw overloaded();
      return reply(GOOD);
    });

    expect((await post(teacherToken)).status).toBe(200);
    const models = mockCreate.mock.calls.map(([args]) => args.model);
    expect(models).toEqual(['test-main-model', 'test-fallback-model']);
  });

  test("hammasi band — 503 va aniq xabar, tafsilot ko'rinmaydi", async () => {
    process.env.ANTHROPIC_FALLBACK_MODEL = 'test-fallback-model';
    mockCreate.mockRejectedValue(overloaded());

    const res = await post(teacherToken);
    expect(res.status).toBe(503);
    expect(res.body.message).toMatch(/AI hozir juda band/);
    expect(JSON.stringify(res.body)).not.toMatch(/overloaded/i);
    // asosiy → zaxira → asosiy (maxAttempts = 3)
    expect(mockCreate.mock.calls.map(([args]) => args.model)).toEqual([
      'test-main-model',
      'test-fallback-model',
      'test-main-model',
    ]);
  });

  test("asosiy model javob bermasa (timeout) — zaxiraga o'tiladi, umumiy vaqt cheklangan", async () => {
    process.env.ANTHROPIC_FALLBACK_MODEL = 'test-fallback-model';
    Object.assign(retryPolicy, { attemptTimeoutMs: 100, budgetMs: 1000, minAttemptMs: 0 });
    mockCreate.mockImplementation(({ model }) =>
      model === 'test-main-model' ? new Promise(() => {}) : Promise.resolve(reply(GOOD))
    );

    expect((await post(teacherToken)).status).toBe(200);
    expect(mockCreate.mock.calls.map(([args]) => args.model)).toEqual(['test-main-model', 'test-fallback-model']);
  });

  test("biri band, keyingisi timeout — 'band' xabari ko'rsatiladi", async () => {
    Object.assign(retryPolicy, { attemptTimeoutMs: 100, budgetMs: 1000, minAttemptMs: 0, maxAttempts: 2 });
    mockCreate.mockRejectedValueOnce(overloaded()).mockImplementationOnce(() => new Promise(() => {}));

    const res = await post(teacherToken);
    expect(res.status).toBe(503);
    expect(res.body.message).toMatch(/AI hozir juda band/);
  });

  test("vaqt tugasa — yangi urinish boshlanmaydi, 504", async () => {
    Object.assign(retryPolicy, { budgetMs: 200, minAttemptMs: 150 });
    mockCreate.mockImplementation(() => new Promise(() => {}));

    expect((await post(teacherToken)).status).toBe(504);
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  test("boshqa 5xx xatolar qayta urinilmaydi", async () => {
    mockCreate.mockRejectedValue(Object.assign(new Error('Internal'), { status: 500 }));
    expect((await post(teacherToken)).status).toBe(503);
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  test('validatsiya xatolari — 422, Claude chaqirilmaydi', async () => {
    const res = await post(teacherToken, {
      topic: 'ab',
      grade: 12,
      slideCount: 5,
      exerciseCount: 7,
      notes: 'x'.repeat(301),
      subject: 'y'.repeat(61),
    });
    expect(res.status).toBe(422);
    expect(res.body.errors.map((e) => e.field)).toEqual(
      expect.arrayContaining(['topic', 'grade', 'slideCount', 'exerciseCount', 'notes', 'subject'])
    );
    expect(mockCreate).not.toHaveBeenCalled();
  });
});

describe('Claude client', () => {
  const Anthropic = require('@anthropic-ai/sdk');

  test("kalit bilan yaratiladi, SDK'ning o'z qayta urinishi o'chiq, model standart qiymatga ega", async () => {
    mockCreate.mockResolvedValue(reply(GOOD));
    process.env.ANTHROPIC_API_KEY = 'other-test-key';
    delete process.env.ANTHROPIC_MODEL;
    Anthropic.mockClear();

    expect((await post(teacherToken)).status).toBe(200);
    expect(Anthropic).toHaveBeenCalledWith({ apiKey: 'other-test-key', maxRetries: 0 });
    expect(mockCreate.mock.calls[0][0].model).toBe('claude-sonnet-5-6');
  });
});

describe('AI dars oylik limiti', () => {
  const inDays = (days) => new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  const usage = async (token) =>
    (await request(app).get('/api/v1/tool-usage').set('Authorization', `Bearer ${token}`)).body.data.usage.tools;

  test("standart o'qituvchi oyiga 3 ta tuzadi, 4-si PREMIUM_REQUIRED va Claude chaqirilmaydi", async () => {
    mockCreate.mockResolvedValue(reply(GOOD));
    // Bir xil mavzu qayta so'ralsa ham har biri alohida sanaladi
    for (let i = 0; i < 3; i += 1) expect((await post(teacherToken)).status).toBe(200);
    expect(mockCreate).toHaveBeenCalledTimes(3);

    const blocked = await post(teacherToken);
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('PREMIUM_REQUIRED');
    expect(mockCreate).toHaveBeenCalledTimes(3);

    const tools = await usage(teacherToken);
    expect(tools.ai_lesson).toEqual({ used: 3, remaining: 0 });
    // Doskada ko'rsatish limiti alohida
    expect(tools.board_lesson).toEqual({ used: 0, remaining: 3 });
  });

  test("AI xatosi va noto'g'ri so'rov urinishni kuydirmaydi", async () => {
    retryPolicy.attempts = 1;
    mockCreate.mockRejectedValue(overloaded());
    expect((await post(teacherToken)).status).toBe(503);
    expect((await post(teacherToken, { ...BODY, topic: '' })).status).toBe(422);
    expect((await usage(teacherToken)).ai_lesson).toEqual({ used: 0, remaining: 3 });
  });

  test('javob kelmasdan bekor qilingan so\'rov sanalmaydi', async () => {
    let finish;
    const started = new Promise((resolve) => {
      mockCreate.mockImplementation(() => {
        resolve();
        return new Promise((r) => { finish = () => r(reply(GOOD)); });
      });
    });
    const server = app.listen(0);
    try {
      const controller = new AbortController();
      const pending = fetch(`http://localhost:${server.address().port}${URL}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${teacherToken}` },
        body: JSON.stringify(BODY),
        signal: controller.signal,
      }).catch((e) => e.name);
      await started;
      expect((await usage(teacherToken)).ai_lesson.used).toBe(1);
      controller.abort();
      expect(await pending).toBe('AbortError');
      for (let i = 0; i < 40 && (await usage(teacherToken)).ai_lesson.used; i += 1) await new Promise((r) => setTimeout(r, 25));
      expect((await usage(teacherToken)).ai_lesson.used).toBe(0);
      finish();
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  test('premium va admin cheklanmaydi', async () => {
    mockCreate.mockResolvedValue(reply(GOOD));
    const { token: premium } = await createUser({ role: 'teacher', tarif: 'premium', premiumExpiresAt: inDays(30) });
    const { token: admin } = await createUser({ role: 'admin' });
    for (const token of [premium, admin]) {
      for (let i = 0; i < 4; i += 1) expect((await post(token)).status).toBe(200);
      expect((await usage(token)).ai_lesson).toEqual({ used: 4, remaining: null });
    }
  });
});
