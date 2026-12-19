// Mukofot so'rovlarini PDF qilib eksport qilish (backendda pdfkit + DejaVu shrifti)

const request = require('supertest');
const app = require('../src/app');
const Reward = require('../src/modules/rewards/reward.model');
const RewardRedemption = require('../src/modules/rewards/redemption.model');
const { createUser } = require('./helpers');

jest.mock('../src/bot/telegramNotifier');

const auth = (token) => ({ Authorization: `Bearer ${token}` });

// supertest PDF'ni Buffer qilib yig'ishi uchun
const binary = (res, cb) => {
  const chunks = [];
  res.on('data', (c) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

describe('GET /rewards/redemptions/export', () => {
  test('kirill ismli o\'quvchi bilan PDF qaytaradi', async () => {
    const { token } = await createUser({ role: 'admin' });
    const { user: student } = await createUser({ name: 'Махмудова Муизза' });
    const reward = await Reward.create({ title: 'Daftar', cost: 100, isActive: true });
    await RewardRedemption.create({ student: student._id, reward: reward._id, diamondsSpent: 100 });

    const res = await request(app)
      .get('/api/v1/rewards/redemptions/export?status=pending')
      .set(auth(token))
      .buffer(true)
      .parse(binary);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="mukofot-sorovlari-pending-\d{4}-\d{2}-\d{2}\.pdf"$/);
    expect(res.body.subarray(0, 5).toString()).toBe('%PDF-');
    // Kirillni chiqara oladigan shrift PDF ichiga joylangan
    expect(res.body.toString('latin1')).toMatch(/DejaVuSans/);
  });

  test("bir nechta holat (Tarix) va bo'sh natija ham ishlaydi", async () => {
    const { token } = await createUser({ role: 'superadmin' });
    const res = await request(app)
      .get('/api/v1/rewards/redemptions/export?status=delivered,rejected&search=yo%27q')
      .set(auth(token))
      .buffer(true)
      .parse(binary);

    expect(res.status).toBe(200);
    expect(res.body.subarray(0, 5).toString()).toBe('%PDF-');
  });

  test("noto'g'ri status — 422, student — 403", async () => {
    const { token } = await createUser({ role: 'admin' });
    const bad = await request(app).get('/api/v1/rewards/redemptions/export?status=hammasi').set(auth(token));
    expect(bad.status).toBe(422);

    const { token: studentToken } = await createUser();
    const denied = await request(app).get('/api/v1/rewards/redemptions/export').set(auth(studentToken));
    expect(denied.status).toBe(403);
  });
});

describe('mukofot rasmi PDF jadvalida', () => {
  const fs = require('fs');
  const path = require('path');
  const sharp = require('sharp');
  const dir = path.join(__dirname, '..', 'uploads', 'rewards');
  const file = path.join(dir, `test-export-${process.pid}.webp`);

  afterAll(() => fs.rmSync(file, { force: true }));

  test("sovg'a rasmi (WebP ham) PDF'ga joylanadi, rasmi yo'q sovg'a xato bermaydi", async () => {
    fs.mkdirSync(dir, { recursive: true });
    await sharp({ create: { width: 300, height: 200, channels: 3, background: '#ff8800' } }).webp().toFile(file);

    const { token } = await createUser({ role: 'admin' });
    const { user: student } = await createUser({ name: 'Rasmli Talaba' });
    const withImage = await Reward.create({
      title: 'Rasmli',
      cost: 10,
      isActive: true,
      image: `/uploads/rewards/${path.basename(file)}`,
    });
    const missing = await Reward.create({ title: 'Yoq', cost: 10, isActive: true, image: '/uploads/rewards/yoq.jpg' });
    const outside = await Reward.create({ title: 'Tashqi', cost: 10, isActive: true, image: '/uploads/../package.json' });
    await RewardRedemption.create(
      [withImage, missing, outside].map((r) => ({ student: student._id, reward: r._id, diamondsSpent: 10 }))
    );

    const res = await request(app)
      .get('/api/v1/rewards/redemptions/export?status=pending')
      .set(auth(token))
      .buffer(true)
      .parse(binary);
    expect(res.status).toBe(200);
    // Faqat bitta rasm (qolgan ikkitasi — bo'sh kvadrat)
    expect(res.body.toString('latin1').match(/\/Subtype \/Image/g)).toHaveLength(1);
  });
});
