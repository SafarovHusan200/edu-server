const request = require('supertest');
const app = require('../src/app');
const BoardLesson = require('../src/modules/board-lessons/boardLesson.model');
const ZakovatSet = require('../src/modules/zakovat/zakovat.model');
const LiveQuiz = require('../src/modules/live-quiz/liveQuiz.model');
const BoardShare = require('../src/modules/board-shares/boardShare.model');
const { createUser } = require('./helpers');

const URL = '/api/v1/board-shares';
const auth = (req, token) => req.set('Authorization', `Bearer ${token}`);
const share = (token, body) => auth(request(app).post(URL), token).send(body);

const makeZakovat = (ownerId) =>
  ZakovatSet.create({
    title: 'Umumiy bilim',
    seconds: 90,
    questions: [{ text: 'Eng katta sayyora?', answer: 'Yupiter', comment: '' }],
    createdBy: ownerId,
  });

const makeLesson = (ownerId) =>
  BoardLesson.create({
    title: 'Kasrlar',
    subject: 'Matematika',
    slides: [{ title: 'Kasr nima?', body: '<p>Butunning qismi</p>', image: '/uploads/board-lessons/a.png', layout: 'split' }],
    exercises: [{ text: '<p>1/2 + 1/2 = ?</p>', options: ['1', '2'], correctIndex: 0 }],
    createdBy: ownerId,
  });

const makeLiveQuiz = (ownerId) =>
  LiveQuiz.create({
    title: 'Poytaxtlar',
    questions: [{ text: '<p>Fransiya poytaxti?</p>', options: ['Parij', 'Rim'], correctIndex: 0, timeLimit: 20 }],
    createdBy: ownerId,
  });

describe('Super-ustoz materiallarini ulashish', () => {
  test("Zakovat to'plami ulashiladi, qabul qilinganda mustaqil nusxa yaratiladi", async () => {
    const { user: a, token: tokenA } = await createUser({ role: 'teacher', name: 'Ali' });
    const { user: b, token: tokenB } = await createUser({ role: 'teacher' });
    const set = await makeZakovat(a._id);

    const res = await share(tokenA, { kind: 'zakovat', itemId: set._id, toTeacherPhone: b.phone });
    expect(res.status).toBe(201);
    expect(res.body.data.share).toMatchObject({ kind: 'zakovat', title: 'Umumiy bilim', status: 'pending' });

    const incoming = await auth(request(app).get(`${URL}/incoming`).query({ status: 'pending' }), tokenB);
    expect(incoming.status).toBe(200);
    expect(incoming.body.data.shares).toHaveLength(1);
    expect(incoming.body.data.shares[0].fromTeacher).toMatchObject({ name: 'Ali', phone: a.phone });

    const shareId = res.body.data.share._id;
    const accepted = await auth(request(app).patch(`${URL}/${shareId}/accept`), tokenB);
    expect(accepted.status).toBe(200);
    const cloneId = accepted.body.data.clonedItem._id;

    const clone = await ZakovatSet.findById(cloneId);
    expect(clone.createdBy.toString()).toBe(b._id.toString());
    expect(clone.title).toBe('Umumiy bilim');
    expect(clone.seconds).toBe(90);
    expect(clone.questions[0].answer).toBe('Yupiter');
    expect(clone.questions[0]._id.toString()).not.toBe(set.questions[0]._id.toString());

    // B nusxani ocha oladi, A'ning asl to'plamini emas
    expect((await auth(request(app).get(`/api/v1/zakovat/${cloneId}`), tokenB)).status).toBe(200);
    expect((await auth(request(app).get(`/api/v1/zakovat/${set._id}`), tokenB)).status).toBe(403);

    // Qayta qabul qilib bo'lmaydi
    expect((await auth(request(app).patch(`${URL}/${shareId}/accept`), tokenB)).status).toBe(400);

    const outgoing = await auth(request(app).get(`${URL}/outgoing`), tokenA);
    expect(outgoing.body.data.shares[0]).toMatchObject({ status: 'accepted', clonedItem: cloneId });
  });

  test("interaktiv dars va jonli viktorina nusxalanadi, rasm havolasi saqlanadi", async () => {
    const { user: a, token: tokenA } = await createUser({ role: 'teacher' });
    const { user: b, token: tokenB } = await createUser({ role: 'teacher' });
    const lesson = await makeLesson(a._id);
    const quiz = await makeLiveQuiz(a._id);

    const s1 = await share(tokenA, { kind: 'board-lesson', itemId: lesson._id, toTeacherPhone: b.phone });
    const s2 = await share(tokenA, { kind: 'live-quiz', itemId: quiz._id, toTeacherPhone: b.phone });
    expect(s1.status).toBe(201);
    expect(s2.status).toBe(201);

    const r1 = await auth(request(app).patch(`${URL}/${s1.body.data.share._id}/accept`), tokenB);
    const r2 = await auth(request(app).patch(`${URL}/${s2.body.data.share._id}/accept`), tokenB);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);

    const lessonCopy = await BoardLesson.findById(r1.body.data.clonedItem._id);
    expect(lessonCopy.createdBy.toString()).toBe(b._id.toString());
    expect(lessonCopy.slides[0].image).toBe('/uploads/board-lessons/a.png');
    expect(lessonCopy.exercises[0].options).toEqual(['1', '2']);

    const quizCopy = await LiveQuiz.findById(r2.body.data.clonedItem._id);
    expect(quizCopy.createdBy.toString()).toBe(b._id.toString());
    expect(quizCopy.questions[0].options).toEqual(['Parij', 'Rim']);

    const kindFilter = await auth(request(app).get(`${URL}/incoming`).query({ kind: 'live-quiz' }), tokenB);
    expect(kindFilter.body.data.shares.map((s) => s.kind)).toEqual(['live-quiz']);
  });

  test("cheklovlar: begona material, o'ziga, takroriy, noma'lum raqam, student", async () => {
    const { user: a, token: tokenA } = await createUser({ role: 'teacher' });
    const { user: b, token: tokenB } = await createUser({ role: 'teacher' });
    const { user: student, token: studentToken } = await createUser({ role: 'student' });
    const set = await makeZakovat(a._id);

    expect((await share(tokenB, { kind: 'zakovat', itemId: set._id, toTeacherPhone: a.phone })).status).toBe(403);
    expect((await share(tokenA, { kind: 'zakovat', itemId: set._id, toTeacherPhone: a.phone })).status).toBe(400);
    expect((await share(tokenA, { kind: 'zakovat', itemId: set._id, toTeacherPhone: student.phone })).status).toBe(404);
    expect((await share(tokenA, { kind: 'lesson', itemId: set._id, toTeacherPhone: b.phone })).status).toBe(422);
    expect((await share(tokenA, { kind: 'live-quiz', itemId: set._id, toTeacherPhone: b.phone })).status).toBe(404);

    expect((await share(tokenA, { kind: 'zakovat', itemId: set._id, toTeacherPhone: b.phone })).status).toBe(201);
    expect((await share(tokenA, { kind: 'zakovat', itemId: set._id, toTeacherPhone: b.phone })).status).toBe(400);

    expect((await auth(request(app).get(`${URL}/incoming`), studentToken)).status).toBe(403);
  });

  test("faqat qabul qiluvchi javob beradi; rad etish; asl o'chirilgan bo'lsa 410", async () => {
    const { user: a, token: tokenA } = await createUser({ role: 'teacher' });
    const { user: b, token: tokenB } = await createUser({ role: 'teacher' });
    const set = await makeZakovat(a._id);
    const other = await makeZakovat(a._id);

    const s1 = (await share(tokenA, { kind: 'zakovat', itemId: set._id, toTeacherPhone: b.phone })).body.data.share;
    expect((await auth(request(app).patch(`${URL}/${s1._id}/accept`), tokenA)).status).toBe(403);
    const rejected = await auth(request(app).patch(`${URL}/${s1._id}/reject`), tokenB);
    expect(rejected.status).toBe(200);
    expect(rejected.body.data.share.status).toBe('rejected');

    const s2 = (await share(tokenA, { kind: 'zakovat', itemId: other._id, toTeacherPhone: b.phone })).body.data.share;
    await ZakovatSet.deleteOne({ _id: other._id });
    expect((await auth(request(app).patch(`${URL}/${s2._id}/accept`), tokenB)).status).toBe(410);
    expect((await BoardShare.findById(s2._id)).status).toBe('pending');
  });
});
