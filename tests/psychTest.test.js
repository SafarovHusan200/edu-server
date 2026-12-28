// Psixologik testlar: ruxsatlar, savollar, Excel import, hisoblash, snapshot va statistika
const request = require('supertest');
const XLSX = require('xlsx');
const app = require('../src/app');
const PsychTest = require('../src/modules/psych-tests/psychTest.model');
const PsychTestQuestion = require('../src/modules/psych-tests/psychTestQuestion.model');
const PsychTestResult = require('../src/modules/psych-tests/psychTestResult.model');
const PsychTestAttempt = require('../src/modules/psych-tests/psychTestAttempt.model');
const { seedCareerTest } = require('../scripts/seedCareerTest');
const { createUser } = require('./helpers');

const BASE = '/api/v1/psych-tests';
const call = (method, path, token, body) => {
  const req = request(app)[method](`${BASE}${path}`).set('Authorization', `Bearer ${token}`);
  return body === undefined ? req : req.send(body);
};

const TYPES = [
  { code: 'x', name: 'Iks', description: 'tavsif', professions: ['Kasb 1', 'Kasb 2'] },
  { code: 'Y', name: 'Igrek' },
  { code: 'Z', name: 'Zet' },
];
const question = (order, a = 'X', b = 'Y') => ({
  order,
  optionA: { label: `A${order}`, typeCode: a },
  optionB: { label: `B${order}`, typeCode: b },
});

const psychologist = () => createUser({ role: 'teacher', subRole: 'psychologist' });

const createTest = async (token, questions = []) => {
  const res = await call('post', '', token, { title: 'Sinov testi', types: TYPES });
  expect(res.status).toBe(201);
  const id = res.body.data.test._id;
  for (const q of questions) {
    expect((await call('post', `/${id}/questions`, token, q)).status).toBe(201);
  }
  return id;
};

const xlsx = (rows) => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'Savollar');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
};
const HEADER = ['order', 'optionA_label', 'optionA_type', 'optionB_label', 'optionB_type'];
const upload = (id, token, buffer, name = 'savollar.xlsx') =>
  request(app)
    .post(`${BASE}/${id}/questions/bulk-import`)
    .set('Authorization', `Bearer ${token}`)
    .attach('file', buffer, name);

const answerAll = async (id, token, choose) => {
  const { body } = await call('get', `/${id}`, token);
  return body.data.questions.map((q) => ({ question: q._id, choice: choose(q) }));
};

describe('Psixologik testlar: ruxsatlar', () => {
  test("oddiy o'qituvchi va o'quvchi boshqaruvga kira olmaydi, tokensiz 401", async () => {
    const { token: owner } = await psychologist();
    const id = await createTest(owner, [question(1)]);
    const q = await PsychTestQuestion.findOne({ test: id });

    for (const overrides of [{ role: 'teacher' }, { role: 'student' }]) {
      const { token } = await createUser(overrides);
      const statuses = [
        (await call('post', '', token, { title: 'Test', types: TYPES })).status,
        (await call('get', '/manage', token)).status,
        (await call('get', `/${id}/manage`, token)).status,
        (await call('get', `/${id}/stats`, token)).status,
        (await call('put', `/${id}`, token, { title: 'Boshqa' })).status,
        (await call('delete', `/${id}`, token)).status,
        (await call('post', `/${id}/questions`, token, question(2))).status,
        (await upload(id, token, xlsx([HEADER]))).status,
        (await call('put', `/${id}/questions/${q._id}`, token, question(1))).status,
        (await call('delete', `/${id}/questions/${q._id}`, token)).status,
      ];
      expect(statuses).toEqual(Array(10).fill(403));
    }
    expect((await request(app).get(BASE)).status).toBe(401);
  });

  test("psixolog boshqaning testini ko'radi, lekin o'zgartira olmaydi; adminlar o'zgartira oladi", async () => {
    const { token: owner } = await psychologist();
    const { token: other } = await psychologist();
    const id = await createTest(owner, [question(1)]);
    const q = await PsychTestQuestion.findOne({ test: id });

    expect((await call('get', '/manage', other)).body.data.tests).toHaveLength(1);
    expect((await call('get', `/${id}/stats`, other)).status).toBe(200);
    expect((await call('put', `/${id}`, other, { title: 'Boshqa' })).status).toBe(403);
    expect((await call('post', `/${id}/questions`, other, question(2))).status).toBe(403);
    expect((await upload(id, other, xlsx([HEADER, [2, 'a', 'X', 'b', 'Y']]))).status).toBe(403);
    expect((await call('put', `/${id}/questions/${q._id}`, other, question(1))).status).toBe(403);
    expect((await call('delete', `/${id}/questions/${q._id}`, other)).status).toBe(403);
    expect((await call('delete', `/${id}`, other)).status).toBe(403);

    const { token: admin } = await createUser({ role: 'admin' });
    const { token: superadmin } = await createUser({ role: 'superadmin' });
    expect((await call('put', `/${id}`, admin, { title: 'Admin nomi' })).status).toBe(200);
    expect((await call('delete', `/${id}`, superadmin)).status).toBe(200);
    expect(await PsychTestQuestion.countDocuments({ test: id })).toBe(0);
  });

  test("createdBy ni so'rov orqali o'zgartirib bo'lmaydi", async () => {
    const { user, token } = await psychologist();
    const { user: other } = await psychologist();
    const id = await createTest(token);
    await call('put', `/${id}`, token, { title: 'Yangi nom', createdBy: other._id });
    const saved = await PsychTest.findById(id);
    expect(saved.title).toBe('Yangi nom');
    expect(saved.createdBy.toString()).toBe(user._id.toString());
    expect(saved.types).toHaveLength(3);
  });
});

describe('Psixologik testlar: test va savollar', () => {
  test('validatsiya: tiplar soni, takror va yaroqsiz kod', async () => {
    const { token } = await psychologist();
    const post = (types) => call('post', '', token, { title: 'Test', types });
    expect((await post([TYPES[0]])).status).toBe(422);
    expect((await post([{ code: 'a', name: '1' }, { code: 'A', name: '2' }])).status).toBe(422);
    expect((await post([{ code: 'a.b', name: '1' }, { code: '$c', name: '2' }])).status).toBe(422);
    expect((await call('post', '', token, { types: TYPES })).status).toBe(422);
  });

  test("yo'q tip, band tartib raqami va begona testdagi savol rad etiladi", async () => {
    const { token } = await psychologist();
    const id = await createTest(token, [question(1), question(2)]);
    const second = await createTest(token);
    const q = await PsychTestQuestion.findOne({ test: id, order: 2 });

    expect((await call('post', `/${id}/questions`, token, question(3, 'Q'))).status).toBe(400);
    expect((await call('post', `/${id}/questions`, token, question(1))).status).toBe(400);
    expect((await call('put', `/${id}/questions/${q._id}`, token, question(1))).status).toBe(400);
    expect((await call('put', `/${id}/questions/${q._id}`, token, question(2, 'z'))).body.data.question.optionA.typeCode).toBe('Z');
    expect((await call('delete', `/${second}/questions/${q._id}`, token)).status).toBe(404);
    expect((await call('get', '/notanid', token)).status).toBe(422);
  });

  test("ishlatilgan tipni o'chirib bo'lmaydi, ishlatilmaganini bo'ladi", async () => {
    const { token } = await psychologist();
    const id = await createTest(token, [question(1)]);
    const bad = await call('put', `/${id}`, token, { types: [TYPES[0], TYPES[2]] });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toContain('Y');
    expect((await call('put', `/${id}`, token, { types: [TYPES[0], TYPES[1]] })).status).toBe(200);
  });
});

describe('Psixologik testlar: Excel import', () => {
  test("to'g'ri fayl qo'shiladi, takror yuklash rad etiladi", async () => {
    const { token } = await psychologist();
    const id = await createTest(token);
    const file = xlsx([HEADER, [1, 'Harbiy', 'x', 'Oshpaz', 'Y'], [], [2, 'Rassom', 'Z', 'Notarius', 'X']]);
    const res = await upload(id, token, file);
    expect(res.status).toBe(201);
    expect(res.body.data.added).toBe(2);

    const again = await upload(id, token, file);
    expect(again.status).toBe(422);
    expect(again.body.message).toContain('1, 2');
    expect(await PsychTestQuestion.countDocuments({ test: id })).toBe(2);
  });

  test("tipsiz testga tiplar fayldan olinadi, keyingi fayl shu tiplarga tekshiriladi", async () => {
    const { token } = await psychologist();
    const created = await call('post', '', token, { title: 'Tipsiz' });
    expect(created.status).toBe(201);
    const id = created.body.data.test._id;
    expect((await call('post', `/${id}/questions`, token, question(1))).status).toBe(400);

    // xato kod (kirillcha) va bitta tip: na savol, na tip yoziladi
    const cyrillic = await upload(id, token, xlsx([HEADER, [1, 'a', 'Х', 'b', 'Y']]));
    expect(cyrillic.status).toBe(422);
    expect(cyrillic.body.errors[0].field).toBe('2-qator, optionA_type');
    expect((await upload(id, token, xlsx([HEADER, [1, 'a', 'X', 'b', 'x']]))).status).toBe(422);
    expect((await PsychTest.findById(id)).types).toHaveLength(0);

    expect((await upload(id, token, xlsx([HEADER, [1, 'a', 'x', 'b', 'Y'], [2, 'c', 'Z', 'd', 'X']]))).status).toBe(201);
    const { test, questions } = (await call('get', `/${id}/manage`, token)).body.data;
    expect(test.types.map((t) => [t.code, t.name])).toEqual([['X', 'X'], ['Y', 'Y'], ['Z', 'Z']]);
    expect(questions).toHaveLength(2);

    expect((await upload(id, token, xlsx([HEADER, [3, 'a', 'X', 'b', 'Q']]))).status).toBe(422);
    expect((await call('put', `/${id}`, token, { types: [] })).status).toBe(400);
  });

  test('ustun nomi xato bo\'lsa qaysi ustun ekani aytiladi', async () => {
    const { token } = await psychologist();
    const id = await createTest(token);
    const res = await upload(id, token, xlsx([['order', 'A', 'optionA_type', 'optionB_label', 'optionB_type'], [1, 'a', 'X', 'b', 'Y']]));
    expect(res.status).toBe(422);
    expect(res.body.message).toContain('Ustun topilmadi: optionA_label');
  });

  test("bitta qator xato bo'lsa hech narsa yozilmaydi, xatolar qator raqami bilan", async () => {
    const { token } = await psychologist();
    const id = await createTest(token);
    const res = await upload(id, token, xlsx([
      HEADER,
      [1, 'a', 'X', 'b', 'Y'],
      [1, 'a', 'X', '', 'Q'],
      ['bir', 'a', 'X', 'b', 'Y'],
    ]));
    expect(res.status).toBe(422);
    expect(res.body.errors.map((e) => e.field)).toEqual([
      '3-qator, order',
      '3-qator, optionB_label',
      '3-qator, optionB_type',
      '4-qator, order',
    ]);
    expect(await PsychTestQuestion.countDocuments({ test: id })).toBe(0);
  });

  test("fayl yo'q, boshqa turdagi, soxta va juda katta fayl", async () => {
    const { token } = await psychologist();
    const id = await createTest(token);
    expect((await call('post', `/${id}/questions/bulk-import`, token, {})).status).toBe(400);
    expect((await upload(id, token, Buffer.from('order'), 'savollar.csv')).status).toBe(400);
    expect((await upload(id, token, Buffer.from(HEADER.join(',')))).status).toBe(422);
    const big = await upload(id, token, Buffer.alloc(1024 * 1024 + 1));
    expect(big.status).toBe(400);
    expect(big.body.message).toContain('1 MB');
  });
});

describe('Psixologik testlar: topshirish va natija', () => {
  test("o'quvchiga typeCode va tiplar berilmaydi; nofaol test ko'rinmaydi", async () => {
    const { token } = await psychologist();
    const { token: student } = await createUser();
    const id = await createTest(token, [question(2), question(1)]);
    await createTest(token); // savolsiz — ro'yxatda chiqmaydi

    const list = await call('get', '', student);
    expect(list.body.data.tests).toHaveLength(1);
    expect(list.body.data.tests[0]).toMatchObject({ questionCount: 2, lastResult: null });
    const one = await call('get', `/${id}`, student);
    expect(one.body.data.questions.map((q) => q.order)).toEqual([1, 2]);
    expect(one.body.data.questions[0].optionA).toEqual({ label: 'A1' });
    expect(JSON.stringify([list.body, one.body])).not.toMatch(/typeCode|types/);

    await call('put', `/${id}`, token, { isActive: false });
    expect((await call('get', '', student)).body.data.tests).toHaveLength(0);
    expect((await call('get', `/${id}`, student)).status).toBe(404);
  });

  test("ball hisoblanadi, natija savol va test o'zgarsa ham o'zgarmaydi", async () => {
    const { token } = await psychologist();
    const { token: student } = await createUser();
    const { token: stranger } = await createUser();
    const id = await createTest(token, [question(1, 'X', 'Y'), question(2, 'Y', 'Z'), question(3, 'Z', 'X')]);

    // 1:A→X, 2:A→Y, 3:B→X
    const answers = await answerAll(id, student, (q) => (q.order === 3 ? 'B' : 'A'));
    const res = await call('post', `/${id}/submit`, student, { answers });
    expect(res.status).toBe(201);
    const { result } = res.body.data;
    expect(result.scores).toEqual({ X: 2, Y: 1, Z: 0 });
    expect(result.topTypeCode).toBe('X');
    expect(result.ranked.map((r) => r.code)).toEqual(['X', 'Y', 'Z']);
    expect(result.ranked[0].professions).toEqual(['Kasb 1', 'Kasb 2']);

    const view = (t) => call('get', `/${id}/results/${result._id}`, t);
    const before = (await view(student)).body.data.result;
    const q = await PsychTestQuestion.findOne({ test: id, order: 1 });
    await call('put', `/${id}/questions/${q._id}`, token, question(1, 'Z', 'Z'));
    await call('put', `/${id}`, token, { types: TYPES.map((t) => ({ ...t, name: 'Yangi' })) });
    expect((await view(student)).body.data.result).toEqual(before);
    const { token: otherPsychologist } = await psychologist();
    const { token: admin } = await createUser({ role: 'admin' });
    const statuses = async () => [
      (await view(stranger)).status,
      (await view(otherPsychologist)).status,
      (await view(token)).status,
      (await view(admin)).status,
    ];
    expect(await statuses()).toEqual([403, 403, 200, 200]);

    // Test o'chsa kim yaratgani ham noma'lum: natija o'quvchining o'ziga va adminga qoladi
    await call('delete', `/${id}`, token);
    expect((await view(student)).body.data.result).toEqual(before);
    expect(await statuses()).toEqual([403, 403, 403, 200]);
  });

  test("chala, takror, begona va yaroqsiz javoblar rad etiladi", async () => {
    const { token } = await psychologist();
    const { token: student } = await createUser();
    const id = await createTest(token, [question(1), question(2)]);
    const [a, b] = await answerAll(id, student, () => 'A');
    const submit = (answers) => call('post', `/${id}/submit`, student, { answers });

    expect((await submit([a])).body.message).toContain('1 ta savol');
    expect((await submit([a, a])).status).toBe(400);
    const gone = await submit([a, { question: id, choice: 'A' }]);
    expect(gone.status).toBe(400);
    expect(gone.body.code).toBe('PSYCH_TEST_CHANGED');
    expect((await submit([a, { ...b, choice: 'C' }])).status).toBe(422);
    expect((await submit([])).status).toBe(422);
    expect(await PsychTestResult.countDocuments()).toBe(0);
  });

  test("statistika: sinf filtri, har o'quvchining oxirgi natijasi, xodimlar sanalmaydi", async () => {
    const { token } = await psychologist();
    const id = await createTest(token, [question(1)]);
    const { token: s1 } = await createUser({ grade: { number: 9, letter: 'A' } });
    const { token: s2 } = await createUser({ grade: { number: 9, letter: 'B' } });
    const { token: s3 } = await createUser({ grade: { number: 10, letter: 'A' } });
    const submit = async (t, choice) =>
      call('post', `/${id}/submit`, t, { answers: await answerAll(id, t, () => choice) });

    await submit(s1, 'B');
    await submit(s1, 'A');
    await submit(s2, 'B');
    await submit(s3, 'A');
    await submit(token, 'B'); // psixologning o'zi

    const stats = async (qs) => (await call('get', `/${id}/stats${qs}`, token)).body.data;
    const all = await stats('');
    expect(all.participants).toBe(3);
    expect(all.types.map((t) => [t.code, t.topCount, t.avgScore])).toEqual([['X', 2, 0.7], ['Y', 1, 0.3], ['Z', 0, 0]]);
    expect((await stats('?grade=9')).participants).toBe(2);
    expect((await stats('?grade=9&gradeLetter=B')).types[1].topCount).toBe(1);
    expect((await stats('?grade=5')).participants).toBe(0);
    expect((await call('get', `/${id}/stats?grade=99`, token)).status).toBe(422);
    expect((await call('get', '/manage', token)).body.data.tests[0]).toMatchObject({ questionCount: 1, participants: 3 });
    expect((await call('get', '', s1)).body.data.tests[0].lastResult._id).toBeDefined();
  });
});

describe('Psixologik testlar: sinf va muddat', () => {
  const HOUR = 3600 * 1000;
  const at = (hours) => new Date(Date.now() + hours * HOUR).toISOString();

  test("faqat tanlangan sinf ko'radi va topshiradi, bo'sh bo'lsa hamma", async () => {
    const { token } = await psychologist();
    const id = await createTest(token, [question(1)]);
    const { token: a9 } = await createUser({ grade: { number: 9, letter: 'A' } });
    const { token: b9 } = await createUser({ grade: { number: 9, letter: 'B' } });
    const { token: a10 } = await createUser({ grade: { number: 10, letter: 'A' } });
    const count = async (t) => (await call('get', '', t)).body.data.tests.length;
    expect([await count(a9), await count(a10)]).toEqual([1, 1]);
    const answers = await answerAll(id, a10, () => 'A');

    const put = await call('put', `/${id}`, token, { targetGrades: [{ number: 9, letter: 'A' }, { number: 11, letter: '' }] });
    expect(put.status).toBe(200);
    expect(put.body.data.test.types).toHaveLength(3);
    expect([await count(a9), await count(b9), await count(a10)]).toEqual([1, 0, 0]);
    expect((await call('get', `/${id}`, a10)).status).toBe(403);
    expect((await call('post', `/${id}/submit`, a10, { answers })).status).toBe(403);
    expect((await call('post', `/${id}/submit`, a9, { answers })).status).toBe(201);
    expect((await call('get', `/${id}`, token)).status).toBe(200); // psixolog o'zi ko'ra oladi
    expect(JSON.stringify((await call('get', '', a9)).body)).not.toContain('targetGrades');

    // topshirgan o'quvchi sinfdan chiqarilsa ham natijasini topadi, lekin qayta topshira olmaydi
    await call('put', `/${id}`, token, { targetGrades: [{ number: 11 }] });
    expect((await call('get', '', a9)).body.data.tests[0]).toMatchObject({ status: 'closed' });
  });

  test('ochilish vaqti va muddat, sinfning o\'z vaqti ustun, muddatdan keyin 1 soat imkon', async () => {
    const { token } = await psychologist();
    const id = await createTest(token, [question(1)]);
    const { token: a9 } = await createUser({ grade: { number: 9, letter: 'A' } });
    const { token: b9 } = await createUser({ grade: { number: 9, letter: 'B' } });
    const answers = await answerAll(id, a9, () => 'A');
    const set = async (body) => expect((await call('put', `/${id}`, token, body)).status).toBe(200);
    const statusOf = async (t) => (await call('get', '', t)).body.data.tests[0].status;
    const submit = async (t) => (await call('post', `/${id}/submit`, t, { answers })).status;

    // 9-A yozuvi butun 9-sinf yozuvidan ustun, tartibi muhim emas
    await set({ availableFrom: at(1), targetGrades: [{ number: 9 }, { number: 9, letter: 'A', availableFrom: at(-1) }] });
    expect([await statusOf(a9), await statusOf(b9)]).toEqual(['open', 'upcoming']);
    const early = await call('get', `/${id}`, b9);
    expect(early.status).toBe(400);
    expect(early.body.message).toContain('hali ochilmagan');
    expect([await submit(b9), await submit(a9)]).toEqual([400, 201]);

    await set({ availableFrom: null, availableUntil: at(-0.5), targetGrades: [] });
    expect(await statusOf(b9)).toBe('closed');
    expect((await call('get', `/${id}`, b9)).status).toBe(400);
    expect(await submit(b9)).toBe(201);
    await set({ availableUntil: at(-1.1) });
    expect(await submit(b9)).toBe(400);
  });

  test("noto'g'ri oraliq, sinf va takror rad etiladi", async () => {
    const { token } = await psychologist();
    const id = await createTest(token);
    const put = async (body) => (await call('put', `/${id}`, token, body)).status;
    expect(await put({ availableFrom: at(2), availableUntil: at(1) })).toBe(400);
    expect(await put({ availableUntil: at(1), targetGrades: [{ number: 9, availableFrom: at(2) }] })).toBe(400);
    expect(await put({ targetGrades: [{ number: 9 }, { number: 9, letter: null }] })).toBe(400);
    expect(await put({ targetGrades: [{ number: 12 }] })).toBe(422);
    expect(await put({ targetGrades: [{ number: 9, letter: 'Z' }] })).toBe(422);
    expect(await put({ availableUntil: 'ertaga' })).toBe(422);
    expect((await call('post', '', token, { title: 'Test', availableFrom: at(2), availableUntil: at(1) })).status).toBe(400);
    expect((await PsychTest.findById(id)).targetGrades).toHaveLength(0);
  });
});

describe('Psixologik testlar: urinishlar soni va ishlash vaqti', () => {
  const setup = async (settings) => {
    const { token } = await psychologist();
    const id = await createTest(token, [question(1), question(2)]);
    const { user, token: student } = await createUser({ grade: { number: 9, letter: 'A' } });
    const all = await answerAll(id, token, () => 'A');
    const set = async (body) => expect((await call('put', `/${id}`, token, body)).status).toBe(200);
    await set(settings);
    return {
      id, token, user, student, all, set,
      submit: (answers = all, t = student) => call('post', `/${id}/submit`, t, { answers }),
      start: (t = student) => call('post', `/${id}/start`, t),
      open: (t = student) => call('get', `/${id}`, t),
      item: async () => (await call('get', '', student)).body.data.tests[0],
      expire: (ms) => PsychTestAttempt.updateOne({ student: user._id }, { expiresAt: new Date(Date.now() - ms) }),
    };
  };

  test("urinishlar soni: tugagach ochib ham, topshirib ham bo'lmaydi; sinfniki ustun", async () => {
    const t = await setup({ maxAttempts: 1 });
    expect(await t.item()).toMatchObject({ maxAttempts: 1, attemptsLeft: 1, timeLimit: null });
    expect((await t.start()).status).toBe(400); // vaqt cheklanmagan
    expect((await t.submit()).status).toBe(201);
    expect((await t.item()).attemptsLeft).toBe(0);
    expect((await t.open()).status).toBe(400);
    const again = await t.submit();
    expect(again.status).toBe(400);
    expect(again.body.message).toContain('Urinishlar tugagan');
    expect([(await t.submit(t.all, t.token)).status, (await t.submit(t.all, t.token)).status]).toEqual([201, 201]);

    await t.set({ targetGrades: [{ number: 9, maxAttempts: 2 }] });
    expect((await t.submit()).status).toBe(201);
    expect((await t.submit()).status).toBe(400);
    await t.set({ targetGrades: [], maxAttempts: null });
    expect((await t.submit()).status).toBe(201);
  });

  test("ishlash vaqti: savollar boshlangach beriladi, qayta kirsa taymer davom etadi", async () => {
    const t = await setup({ timeLimit: 10, maxAttempts: 1 });
    const before = (await t.open()).body.data;
    expect(before).toMatchObject({ questions: [], test: { questionCount: 2, timeLimit: 10, attemptsLeft: 1, inProgress: false } });
    expect((await t.submit()).body.code).toBe('PSYCH_ATTEMPT_EXPIRED');

    const [first, second] = await Promise.all([t.start(), t.start()]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(first.body.data.attempt._id).toBe(second.body.data.attempt._id);
    expect(first.body.data.questions).toHaveLength(2);
    expect(JSON.stringify(first.body)).not.toContain('typeCode');
    expect(first.body.data.attempt.remainingMs).toBeGreaterThan(9 * 60 * 1000);

    // deadline o'tsa ham boshlangan urinish davom etadi, limit o'zgarsa ham vaqti cho'zilmaydi
    await t.set({ timeLimit: 60, availableUntil: new Date(Date.now() - 2 * 3600 * 1000).toISOString() });
    expect(await t.item()).toMatchObject({ inProgress: true, status: 'closed' });
    const resumed = (await t.start()).body.data.attempt;
    expect(resumed._id).toBe(first.body.data.attempt._id);
    expect(resumed.remainingMs).toBeLessThanOrEqual(10 * 60 * 1000);

    expect((await t.submit([t.all[0]])).status).toBe(400); // vaqt bor — chala bo'lmaydi
    expect((await t.submit()).status).toBe(201);
    expect((await t.submit()).status).toBe(400);
    expect(await PsychTestAttempt.countDocuments()).toBe(0);
  });

  test("vaqt tugasa bor javoblar saqlanadi; kechiksa rad etiladi va urinish ishlatilgan bo'ladi", async () => {
    const t = await setup({ timeLimit: 5, maxAttempts: 2 });
    await t.start();
    await t.expire(1000);
    const partial = await t.submit([t.all[0]]);
    expect(partial.status).toBe(201);
    expect(partial.body.data.result).toMatchObject({ questionCount: 2, scores: { X: 1, Y: 0, Z: 0 } });
    expect((await call('get', `/${t.id}/results`, t.token)).body.data.results[0]).toMatchObject({ questionCount: 2, answeredCount: 1 });
    expect((await t.item()).attemptsLeft).toBe(1);

    await t.start();
    await t.expire(2 * 60 * 1000);
    expect((await t.submit()).body.code).toBe('PSYCH_ATTEMPT_EXPIRED');
    expect(await t.item()).toMatchObject({ attemptsLeft: 0, inProgress: false });
    expect((await t.start()).status).toBe(400);
  });

  test("noto'g'ri qiymatlar rad etiladi", async () => {
    const { token } = await psychologist();
    const id = await createTest(token);
    for (const body of [{ maxAttempts: 0 }, { timeLimit: 1.5 }, { timeLimit: 601 }, { targetGrades: [{ number: 9, maxAttempts: 'a' }] }]) {
      expect((await call('put', `/${id}`, token, body)).status).toBe(422);
    }
  });
});

test("o'quvchilar natijalari: faqat egasi va admin, oxirgi natija, filtr, qidiruv, sahifa", async () => {
  const { user: owner, token } = await psychologist();
  const id = await createTest(token, [question(1)]);
  const make = (name, number, letter) => createUser({ name, grade: { number, letter } });
  const { token: ali } = await make('Ali Valiyev', 9, 'A');
  const { token: bek } = await make('Bek (Aliyev)', 9, 'B');
  const { user: gone, token: goneToken } = await make('Ketgan', 10, 'A');
  const submit = async (t, choice) =>
    (await call('post', `/${id}/submit`, t, { answers: await answerAll(id, t, () => choice) })).body.data.result._id;
  await submit(ali, 'A');
  const last = await submit(ali, 'B');
  await submit(bek, 'A');
  await submit(goneToken, 'A');
  await submit(token, 'A'); // psixologning o'zi ro'yxatga kirmaydi
  await gone.deleteOne();

  const list = (qs, t = token) => call('get', `/${id}/results${qs}`, t);
  const { token: other } = await psychologist();
  const { token: teacher } = await createUser({ role: 'teacher' });
  const { token: admin } = await createUser({ role: 'admin' });
  for (const t of [other, teacher, ali]) expect((await list('', t)).status).toBe(403);
  expect((await list('', admin)).status).toBe(200);
  const canView = async (t) => (await call('get', `/${id}/stats`, t)).body.data.canViewResults;
  expect([await canView(token), await canView(other), await canView(admin)]).toEqual([true, false, true]);

  const { results, meta } = (await list('')).body.data;
  expect(meta.total).toBe(3);
  expect(results.map((r) => r.student?.name ?? null)).toEqual(['Ali Valiyev', 'Bek (Aliyev)', null]);
  expect(results[0]).toMatchObject({ _id: last, grade: { number: 9, letter: 'A' } });
  expect(results[0].ranked[0]).toEqual({ code: 'Y', name: 'Igrek', score: 1 });

  const names = async (qs) => (await list(qs)).body.data.results.map((r) => r.student?.name);
  expect(await names('?grade=9&gradeLetter=B')).toEqual(['Bek (Aliyev)']);
  expect(await names('?search=ALI')).toHaveLength(2);
  expect(await names('?search=(')).toEqual(['Bek (Aliyev)']);
  expect(await names('?limit=1&page=2')).toEqual(['Bek (Aliyev)']);
  expect((await list('?grade=99')).status).toBe(422);

  // Sub-roli olib tashlangan o'qituvchi o'zi yaratgan testning natijalarini ham ko'rmaydi
  owner.subRole = null;
  await owner.save();
  expect((await list('')).status).toBe(403);
  expect((await call('get', `/${id}/results/${last}`, token)).status).toBe(403);
});

test('seed: 6 tip, 42 savol, ikkinchi marta takrorlanmaydi, topshirsa bo\'ladi', async () => {
  const { user } = await createUser({ role: 'admin' });
  const { token: student } = await createUser({ grade: { number: 9, letter: 'A' } });
  const test = await seedCareerTest(user._id);
  expect(await seedCareerTest(user._id)).toBeNull();
  expect(test.types).toHaveLength(6);
  expect(await PsychTestQuestion.countDocuments({ test: test._id })).toBe(42);

  const answers = await answerAll(test._id, student, () => 'A');
  const res = await call('post', `/${test._id}/submit`, student, { answers });
  expect(res.status).toBe(201);
  expect(Object.values(res.body.data.result.scores).reduce((a, b) => a + b)).toBe(42);
});
