const request = require('supertest');
const app = require('../src/app');
const { createUser } = require('./helpers');

const URL = '/api/v1/zakovat';

const QUESTIONS = [
  { text: 'Eng katta sayyora?', answer: 'Yupiter', comment: 'Gaz giganti' },
  { text: 'Kabisa yilida fevral necha kun?', answer: '29' },
];
const SET = { title: 'Umumiy bilim', subject: 'Tabiiy fanlar', grade: 7, seconds: 90, questions: QUESTIONS };

const auth = (req, token) => req.set('Authorization', `Bearer ${token}`);
const create = (token, body = SET) => auth(request(app).post(URL), token).send(body);
const fieldsOf = (res) => res.body.errors.map((e) => e.field);

describe("Zakovat savollar to'plamlari", () => {
  test('student 403, tokensiz 401', async () => {
    const { token } = await createUser({ role: 'student' });
    expect((await auth(request(app).get(URL), token)).status).toBe(403);
    expect((await create(token)).status).toBe(403);
    expect((await request(app).get(URL)).status).toBe(401);
  });

  test("teacher to'plam yaratadi va savollari bilan oladi", async () => {
    const { user, token } = await createUser({ role: 'teacher' });

    const res = await create(token);
    expect(res.status).toBe(201);
    const { set } = res.body.data;
    expect(set).toMatchObject({
      title: 'Umumiy bilim',
      subject: 'Tabiiy fanlar',
      grade: 7,
      seconds: 90,
      questionCount: 2,
      createdBy: user._id.toString(),
    });
    expect(set.questions[0]).toMatchObject({ text: 'Eng katta sayyora?', answer: 'Yupiter', comment: 'Gaz giganti' });
    expect(set.questions[1].comment).toBe('');
    expect(set.questions[0]._id).toBeDefined();

    const one = await auth(request(app).get(`${URL}/${set._id}`), token);
    expect(one.status).toBe(200);
    expect(one.body.data.set.questions).toHaveLength(2);
  });

  test("seconds berilmasa 60, keraksiz maydonlar saqlanmaydi", async () => {
    const { token } = await createUser({ role: 'teacher' });
    const res = await create(token, {
      title: 'Oddiy',
      questions: [{ text: 'Savol', answer: 'Javob', extra: 'x' }],
      createdBy: '000000000000000000000000',
    });
    expect(res.status).toBe(201);
    expect(res.body.data.set.seconds).toBe(60);
    expect(res.body.data.set.questions[0]).not.toHaveProperty('extra');
  });

  test("ro'yxatda savollar qaytmaydi, questionCount va meta bor, qidiruv ishlaydi", async () => {
    const { token } = await createUser({ role: 'teacher' });
    await create(token);
    await create(token, { title: 'Tarix', grade: 9, questions: [QUESTIONS[0]] });

    const res = await auth(request(app).get(URL), token);
    expect(res.status).toBe(200);
    const { sets, meta } = res.body.data;
    expect(meta).toMatchObject({ total: 2, page: 1, totalPages: 1 });
    expect(sets[0]).toMatchObject({ title: 'Tarix', questionCount: 1, grade: 9 });
    expect(sets[1]).toMatchObject({ title: 'Umumiy bilim', questionCount: 2, seconds: 90 });
    sets.forEach((s) => expect(s).not.toHaveProperty('questions'));

    const filtered = await auth(request(app).get(URL).query({ search: 'tar', grade: 9 }), token);
    expect(filtered.body.data.sets.map((s) => s.title)).toEqual(['Tarix']);
  });

  test("validatsiya: nom, savollar soni, bo'sh javob va noto'g'ri vaqt", async () => {
    const { token } = await createUser({ role: 'teacher' });

    const noQuestions = await create(token, { title: 'X', questions: [] });
    expect(noQuestions.status).toBe(422);
    expect(fieldsOf(noQuestions)).toContain('questions');

    const bad = await create(token, {
      title: ' ',
      seconds: 45,
      questions: [QUESTIONS[0], { text: 'Savol', answer: '  ' }, { text: '', answer: 'J' }],
    });
    expect(bad.status).toBe(422);
    expect(fieldsOf(bad)).toEqual(
      expect.arrayContaining(['title', 'seconds', 'questions[1].answer', 'questions[2].text'])
    );
    expect(fieldsOf(bad)).not.toContain('questions[0].text');
  });

  test("boshqa teacher to'plamni ko'ra/tahrirlay/o'chira olmaydi, admin esa ko'radi", async () => {
    const { token: ownerToken } = await createUser({ role: 'teacher' });
    const { token: otherToken } = await createUser({ role: 'teacher' });
    const { token: adminToken } = await createUser({ role: 'admin' });
    const id = (await create(ownerToken)).body.data.set._id;

    expect((await auth(request(app).get(`${URL}/${id}`), otherToken)).status).toBe(403);
    expect((await auth(request(app).patch(`${URL}/${id}`), otherToken).send(SET)).status).toBe(403);
    expect((await auth(request(app).delete(`${URL}/${id}`), otherToken)).status).toBe(403);
    expect((await auth(request(app).get(URL), otherToken)).body.data.sets).toHaveLength(0);

    expect((await auth(request(app).get(`${URL}/${id}`), adminToken)).status).toBe(200);
    expect((await auth(request(app).get(URL), adminToken)).body.data.sets).toHaveLength(0);
    expect((await auth(request(app).get(URL).query({ all: 'true' }), adminToken)).body.data.sets).toHaveLength(1);
  });

  test("PATCH savollarni to'liq almashtiradi, DELETE o'chiradi", async () => {
    const { token } = await createUser({ role: 'teacher' });
    const id = (await create(token)).body.data.set._id;

    const upd = await auth(request(app).patch(`${URL}/${id}`), token).send({
      title: 'Yangi nom',
      seconds: 30,
      questions: [{ text: 'Bitta savol', answer: 'Bitta javob' }],
    });
    expect(upd.status).toBe(200);
    expect(upd.body.data.set).toMatchObject({ title: 'Yangi nom', seconds: 30, questionCount: 1 });

    expect((await auth(request(app).delete(`${URL}/${id}`), token)).status).toBe(200);
    expect((await auth(request(app).get(`${URL}/${id}`), token)).status).toBe(404);
  });

  test("nusxa joriy foydalanuvchi nomiga, '(nusxa)' qo'shimchasi bilan", async () => {
    const { token: ownerToken } = await createUser({ role: 'teacher' });
    const { user: admin, token: adminToken } = await createUser({ role: 'admin' });
    const id = (await create(ownerToken, { ...SET, title: 'A'.repeat(120) })).body.data.set._id;

    const res = await auth(request(app).post(`${URL}/${id}/duplicate`), adminToken);
    expect(res.status).toBe(201);
    const copy = res.body.data.set;
    expect(copy._id).not.toBe(id);
    expect(copy.title).toHaveLength(120);
    expect(copy.title.endsWith(' (nusxa)')).toBe(true);
    expect(copy.createdBy).toBe(admin._id.toString());
    expect(copy.questions.map((q) => q.answer)).toEqual(['Yupiter', '29']);
  });
});
