// Super-ustoz asboblari limiti: standart o'qituvchi har bir asbobni oyiga 3 marta,
// premium va admin cheklovsiz. Bir xil narsa 2 soat ichida qayta ochilsa sanalmaydi.

const http = require('http');
const request = require('supertest');
const { io: ioClient } = require('socket.io-client');
const app = require('../src/app');
const { initSocket } = require('../src/socket');
const ToolUse = require('../src/modules/tool-usage/toolUse.model');
const typingManager = require('../src/modules/typing-race/typingRace.manager');
const liveGameManager = require('../src/modules/live-quiz/liveGame.manager');
const { getTashkentDateString } = require('../src/utils/tashkentDate');
const { createUser } = require('./helpers');

const thisMonth = () => getTashkentDateString().slice(0, 7);

jest.mock('../src/bot/telegramNotifier');

const auth = (token) => ({ Authorization: `Bearer ${token}` });
const LIVE_QUESTIONS = [{ text: '2 + 2 = ?', options: ['3', '4'], correctIndex: 1, timeLimit: 20 }];
const inDays = (days) => new Date(Date.now() + days * 24 * 60 * 60 * 1000);

const createLesson = async (token, title = 'Kasrlar') => {
  const res = await request(app)
    .post('/api/v1/board-lessons')
    .set(auth(token))
    .send({ title, slides: [{ title: 'Kirish', body: 'Salom', layout: 'text' }] });
  return res.body.data.lesson._id;
};

const createLiveQuiz = async (token, title = 'Viktorina') => {
  const res = await request(app)
    .post('/api/v1/live-quizzes')
    .set(auth(token))
    .send({ title, questions: LIVE_QUESTIONS });
  return res.body.data.quiz._id;
};

const present = (token, id) => request(app).post(`/api/v1/board-lessons/${id}/present`).set(auth(token));
const startLive = (token, id) => request(app).post(`/api/v1/live-quizzes/${id}/sessions`).set(auth(token));
const getUsage = async (token) =>
  (await request(app).get('/api/v1/tool-usage').set(auth(token))).body.data.usage;

afterEach(() => liveGameManager.resetAll());

describe('Super-ustoz limiti — Interaktiv dars', () => {
  test("standart o'qituvchi 3 ta darsni ko'rsatadi, 4-si PREMIUM_REQUIRED", async () => {
    const { token } = await createUser({ role: 'teacher' });
    const ids = [];
    for (let i = 0; i < 4; i += 1) ids.push(await createLesson(token, `Dars ${i}`));

    for (const id of ids.slice(0, 3)) {
      const res = await present(token, id);
      expect(res.status).toBe(200);
      expect(res.body.data.lesson._id).toBe(id);
    }

    const blocked = await present(token, ids[3]);
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('PREMIUM_REQUIRED');

    // Muharrir uchun GET cheklanmaydi
    const edit = await request(app).get(`/api/v1/board-lessons/${ids[3]}`).set(auth(token));
    expect(edit.status).toBe(200);
  });

  test("bir xil dars 2 soat ichida qayta ochilsa yangi urinish sanalmaydi", async () => {
    const { token } = await createUser({ role: 'teacher' });
    const id = await createLesson(token);

    for (let i = 0; i < 5; i += 1) expect((await present(token, id)).status).toBe(200);

    const usage = await getUsage(token);
    expect(usage.tools.board_lesson).toEqual({ used: 1, remaining: 2 });
  });

  test("2 soatdan keyin o'sha dars yana bitta urinish sanaladi", async () => {
    const { token, user } = await createUser({ role: 'teacher' });
    const id = await createLesson(token);
    await present(token, id);
    await ToolUse.collection.updateMany({ user: user._id }, { $set: { createdAt: new Date(Date.now() - 3 * 60 * 60 * 1000) } });

    await present(token, id);
    expect((await getUsage(token)).tools.board_lesson.used).toBe(2);
  });

  test("o'tgan oydagi foydalanishlar hisobga olinmaydi", async () => {
    const { token, user } = await createUser({ role: 'teacher' });
    await ToolUse.create(
      [1, 2, 3].map((i) => ({ user: user._id, tool: 'board_lesson', ref: `old-${i}`, month: '2000-01' }))
    );
    const id = await createLesson(token);
    expect((await present(token, id)).status).toBe(200);
  });

  test('premium va admin cheklanmaydi', async () => {
    const { token: premium } = await createUser({ role: 'teacher', tarif: 'premium', premiumExpiresAt: inDays(30) });
    const { token: admin } = await createUser({ role: 'admin' });

    for (const token of [premium, admin]) {
      for (let i = 0; i < 4; i += 1) {
        expect((await present(token, await createLesson(token, `Dars ${i}`))).status).toBe(200);
      }
      const usage = await getUsage(token);
      expect(usage.unlimited).toBe(true);
      expect(usage.tools.board_lesson).toEqual({ used: 4, remaining: null });
    }
  });

  test("premium muddati tugagan o'qituvchi standart limitga tushadi", async () => {
    const { token } = await createUser({ role: 'teacher', tarif: 'premium', premiumExpiresAt: inDays(-1) });
    for (let i = 0; i < 3; i += 1) await present(token, await createLesson(token, `Dars ${i}`));
    const res = await present(token, await createLesson(token, 'Oxirgi'));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('PREMIUM_REQUIRED');
  });
});

describe('Super-ustoz limiti — Jonli viktorina', () => {
  test('3 ta seansdan keyin yangi viktorina boshlanmaydi, asboblar alohida sanaladi', async () => {
    const { token } = await createUser({ role: 'teacher' });
    const ids = [];
    for (let i = 0; i < 4; i += 1) ids.push(await createLiveQuiz(token, `V ${i}`));

    for (const id of ids.slice(0, 3)) expect((await startLive(token, id)).status).toBe(201);
    const blocked = await startLive(token, ids[3]);
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('PREMIUM_REQUIRED');

    // Viktorina limiti tugasa ham Interaktiv dars o'z limiti bilan ishlaydi
    expect((await present(token, await createLesson(token))).status).toBe(200);

    const usage = await getUsage(token);
    expect(usage.limit).toBe(3);
    expect(usage.unlimited).toBe(false);
    expect(usage.tools.live_quiz).toEqual({ used: 3, remaining: 0 });
    expect(usage.tools.board_lesson).toEqual({ used: 1, remaining: 2 });
    expect(usage.tools.typing_race).toEqual({ used: 0, remaining: 3 });
    expect(new Date(usage.resetsAt).getTime()).toBeGreaterThan(Date.now());
  });

  test("o'quvchi /tool-usage'ni ko'ra olmaydi", async () => {
    const { token } = await createUser();
    const res = await request(app).get('/api/v1/tool-usage').set(auth(token));
    expect(res.status).toBe(403);
  });
});

describe('Super-ustoz limiti — Tez yoz', () => {
  let server;
  let io;
  let url;
  const sockets = [];

  beforeAll(async () => {
    server = http.createServer(app);
    io = initSocket(server);
    await new Promise((r) => server.listen(0, r));
    url = `http://localhost:${server.address().port}/typing-race`;
  });
  afterEach(() => {
    sockets.splice(0).forEach((s) => s.disconnect());
    typingManager.resetAll();
  });
  afterAll(async () => {
    io.close();
    await new Promise((r) => server.close(r));
  });

  const connect = (token) =>
    new Promise((resolve, reject) => {
      const s = ioClient(url, { auth: { token }, transports: ['websocket'], forceNew: true });
      sockets.push(s);
      s.on('connect', () => resolve(s));
      s.on('connect_error', reject);
    });
  const call = (s, event, payload = {}) => new Promise((r) => s.emit(event, payload, r));

  test("xonaga qayta ulanish sanalmaydi, limit tugagach yangi xona ochilmaydi", async () => {
    const { token, user } = await createUser({ role: 'teacher' });
    const host = await connect(token);

    const first = await call(host, 'host:open');
    expect(first.ok).toBe(true);
    const again = await call(await connect(token), 'host:open');
    expect(again.game.pin).toBe(first.game.pin);
    expect((await getUsage(token)).tools.typing_race.used).toBe(1);

    // Oyning qolgan 2 urinishi ham ishlatilgan, xona yopilgan
    await ToolUse.create(['a', 'b'].map((ref) => ({ user: user._id, tool: 'typing_race', ref, month: thisMonth() })));
    await ToolUse.collection.updateMany({ user: user._id }, { $set: { createdAt: new Date(Date.now() - 3 * 60 * 60 * 1000) } });
    typingManager.resetAll();

    const blocked = await call(await connect(token), 'host:open');
    expect(blocked).toMatchObject({ ok: false, code: 'PREMIUM_REQUIRED' });
  });

  test('premium o\'qituvchi uchun cheklov yo\'q', async () => {
    const { token, user } = await createUser({ role: 'teacher', tarif: 'premium', premiumExpiresAt: inDays(30) });
    await ToolUse.create(['a', 'b', 'c'].map((ref) => ({ user: user._id, tool: 'typing_race', ref, month: thisMonth() })));

    const res = await call(await connect(token), 'host:open');
    expect(res.ok).toBe(true);
  });
});
