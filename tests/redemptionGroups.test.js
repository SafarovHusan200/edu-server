// Mukofot so'rovlari o'quvchi bo'yicha guruhlash va birdaniga tasdiqlash/topshirish
// (taqdirlash marosimida o'quvchini bir marta chaqirish uchun)

const request = require('supertest');
const app = require('../src/app');
const Reward = require('../src/modules/rewards/reward.model');
const RewardRedemption = require('../src/modules/rewards/redemption.model');
const Notification = require('../src/modules/notifications/notification.model');
const { createUser } = require('./helpers');

jest.mock('../src/bot/telegramNotifier');

const auth = (token) => ({ Authorization: `Bearer ${token}` });

const seed = async () => {
  const { token } = await createUser({ role: 'admin' });
  const { user: rayona } = await createUser({ name: 'Omonulaeva Rayona' });
  const { user: soliha } = await createUser({ name: 'Azizova Soliha' });
  const znachok = await Reward.create({ title: 'Znachok', cost: 10, isActive: true });
  const daftar = await Reward.create({ title: 'Daftar', cost: 100, isActive: true });

  const at = (min) => new Date(Date.now() - min * 60 * 1000);
  const docs = await RewardRedemption.create([
    { student: rayona._id, reward: znachok._id, diamondsSpent: 10, createdAt: at(50) },
    { student: soliha._id, reward: daftar._id, diamondsSpent: 100, createdAt: at(40) },
    { student: rayona._id, reward: znachok._id, diamondsSpent: 10, createdAt: at(30) },
    { student: rayona._id, reward: daftar._id, diamondsSpent: 100, createdAt: at(5) },
  ]);
  return { token, rayona, soliha, docs };
};

describe('GET /rewards/redemptions/grouped', () => {
  test("bitta o'quvchining barcha so'rovlari bitta guruhda, eng so'nggisi birinchi", async () => {
    const { token, rayona, soliha } = await seed();

    const res = await request(app).get('/api/v1/rewards/redemptions/grouped?status=pending').set(auth(token));
    expect(res.status).toBe(200);
    const { groups, meta } = res.body.data;

    expect(meta.total).toBe(2);
    expect(groups.map((g) => g.student._id)).toEqual([String(rayona._id), String(soliha._id)]);
    expect(groups[0]).toMatchObject({ count: 3, totalDiamonds: 120 });
    expect(groups[0].redemptions).toHaveLength(3);
    expect(groups[0].student.grade).toMatchObject({ number: 5 });
    expect(groups[1]).toMatchObject({ count: 1, totalDiamonds: 100 });
  });

  test("sahifalash o'quvchilar bo'yicha — guruh ikki sahifaga bo'linmaydi", async () => {
    const { token, soliha } = await seed();

    const res = await request(app)
      .get('/api/v1/rewards/redemptions/grouped?status=pending&page=2&limit=1')
      .set(auth(token));
    expect(res.body.data.meta).toMatchObject({ total: 2, totalPages: 2 });
    expect(res.body.data.groups).toHaveLength(1);
    expect(res.body.data.groups[0].student._id).toBe(String(soliha._id));
  });
});

describe('POST /rewards/redemptions/bulk', () => {
  test("o'quvchining hamma so'rovlari tasdiqlanadi, keyin topshiriladi, bitta bildirishnoma bilan", async () => {
    const { token, rayona, docs } = await seed();
    const ids = docs.filter((d) => String(d.student) === String(rayona._id)).map((d) => d._id);

    const approve = await request(app)
      .post('/api/v1/rewards/redemptions/bulk')
      .set(auth(token))
      .send({ action: 'approve', ids });
    expect(approve.status).toBe(200);
    expect(approve.body.data).toEqual({ updated: 3, skipped: 0 });

    const deliver = await request(app)
      .post('/api/v1/rewards/redemptions/bulk')
      .set(auth(token))
      .send({ action: 'deliver', ids, note: 'Marosimda' });
    expect(deliver.body.data).toEqual({ updated: 3, skipped: 0 });

    const after = await RewardRedemption.find({ _id: { $in: ids } });
    expect(after.every((r) => r.status === 'delivered' && r.deliveryNote === 'Marosimda')).toBe(true);

    const notes = await Notification.find({ user: rayona._id }).sort({ createdAt: 1 });
    expect(notes).toHaveLength(2);
    expect(notes[1].message).toContain('"Znachok", "Znachok", "Daftar"');
  });

  test("holati mos kelmaganlar o'tkaziladi, noto'g'ri so'rov — 422, student — 403", async () => {
    const { token, docs } = await seed();

    // Hali tasdiqlanmagan so'rovni topshirib bo'lmaydi
    const skip = await request(app)
      .post('/api/v1/rewards/redemptions/bulk')
      .set(auth(token))
      .send({ action: 'deliver', ids: [docs[0]._id] });
    expect(skip.body.data).toEqual({ updated: 0, skipped: 1 });

    const bad = await request(app)
      .post('/api/v1/rewards/redemptions/bulk')
      .set(auth(token))
      .send({ action: 'reject', ids: ['nope'] });
    expect(bad.status).toBe(422);

    const { token: studentToken } = await createUser();
    const denied = await request(app)
      .post('/api/v1/rewards/redemptions/bulk')
      .set(auth(studentToken))
      .send({ action: 'approve', ids: [docs[0]._id] });
    expect(denied.status).toBe(403);
  });
});
