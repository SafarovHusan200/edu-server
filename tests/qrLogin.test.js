const request = require('supertest');
const app = require('../src/app');
const QrLogin = require('../src/modules/auth/qrLogin.model');
const {
  parseQrStartParam,
  markQrScanned,
  resolveQrScan,
} = require('../src/modules/auth/qrLogin.service');
const { createUser } = require('./helpers');

const create = () => request(app).post('/api/v1/auth/qr').send();
const poll = (body) => request(app).post('/api/v1/auth/qr/status').send(body);

let telegramCounter = 700000;
const createTelegramUser = (overrides = {}) => {
  telegramCounter += 1;
  return createUser({ telegramId: telegramCounter, ...overrides });
};

describe('QR orqali kirish', () => {
  beforeEach(() => {
    process.env.QR_LONG_POLL_MS = '0';
  });
  afterAll(() => {
    delete process.env.QR_LONG_POLL_MS;
  });

  test('sessiya yaratiladi: token, pollSecret va bot havolasi', async () => {
    const res = await create();

    expect(res.status).toBe(201);
    const { token, pollSecret, botUrl, expiresAt } = res.body.data;
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(pollSecret).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(pollSecret).not.toBe(token);
    expect(botUrl).toBe(`https://t.me/edu_platform_uz_bot?start=qr_${token}`);
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());

    // Sir bazada xom holda saqlanmaydi
    const saved = await QrLogin.findOne({ token });
    expect(saved.pollSecretHash).not.toBe(pollSecret);
  });

  test('skanerlanmagan sessiya — pending; noto\'g\'ri sir bilan 404', async () => {
    const { token, pollSecret } = (await create()).body.data;

    const ok = await poll({ token, pollSecret });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toEqual({ status: 'pending' });

    const wrong = await poll({ token, pollSecret: 'x'.repeat(32) });
    expect(wrong.status).toBe(404);

    const invalid = await poll({ token, pollSecret: 'short' });
    expect(invalid.status).toBe(422);
  });

  test('skanerlab tasdiqlangach JWT bir marta beriladi', async () => {
    const { user } = await createTelegramUser();
    const { token, pollSecret } = (await create()).body.data;

    expect(await markQrScanned(token, user.telegramId)).not.toBeNull();
    expect((await poll({ token, pollSecret })).body.data).toEqual({ status: 'scanned' });

    expect(await resolveQrScan(token, user.telegramId, true)).not.toBeNull();

    const res = await poll({ token, pollSecret });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('approved');
    expect(res.body.data.token).toEqual(expect.any(String));
    expect(res.body.data.user._id).toBe(user._id.toString());

    const me = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${res.body.data.token}`);
    expect(me.status).toBe(200);

    const again = await poll({ token, pollSecret });
    expect(again.status).toBe(410);
  });

  test('pollSecret\'siz (faqat QR\'ni ko\'rgan odam) JWT ololmaydi', async () => {
    const { user } = await createTelegramUser();
    const { token } = (await create()).body.data;
    await markQrScanned(token, user.telegramId);
    await resolveQrScan(token, user.telegramId, true);

    const res = await poll({ token, pollSecret: 'A'.repeat(32) });
    expect(res.status).toBe(404);
    expect(res.body.data?.token).toBeUndefined();
  });

  test('boshqa odam skanerlangan QR\'ni o\'zlashtira olmaydi va tasdiqlay olmaydi', async () => {
    const { user: owner } = await createTelegramUser();
    const { user: other } = await createTelegramUser();
    const { token } = (await create()).body.data;

    await markQrScanned(token, owner.telegramId);
    expect(await markQrScanned(token, other.telegramId)).toBeNull();
    expect(await resolveQrScan(token, other.telegramId, true)).toBeNull();

    // Egasining o'zi qayta skanerlasa — ishlaydi
    expect(await markQrScanned(token, owner.telegramId)).not.toBeNull();
  });

  test('skanerlamasdan tasdiqlab bo\'lmaydi', async () => {
    const { user } = await createTelegramUser();
    const { token } = (await create()).body.data;

    expect(await resolveQrScan(token, user.telegramId, true)).toBeNull();
  });

  test('rad etilgan sessiya — rejected, JWT yo\'q', async () => {
    const { user } = await createTelegramUser();
    const { token, pollSecret } = (await create()).body.data;
    await markQrScanned(token, user.telegramId);
    await resolveQrScan(token, user.telegramId, false);

    const res = await poll({ token, pollSecret });
    expect(res.body.data).toEqual({ status: 'rejected' });
  });

  test('muddati o\'tgan sessiya — expired, skanerlab ham bo\'lmaydi', async () => {
    const { user } = await createTelegramUser();
    const { token, pollSecret } = (await create()).body.data;
    await QrLogin.updateOne({ token }, { expiresAt: new Date(Date.now() - 1000) });

    expect((await poll({ token, pollSecret })).body.data).toEqual({ status: 'expired' });
    expect(await markQrScanned(token, user.telegramId)).toBeNull();
  });

  test('bloklangan foydalanuvchiga JWT berilmaydi', async () => {
    const { user } = await createTelegramUser();
    const { token, pollSecret } = (await create()).body.data;
    await markQrScanned(token, user.telegramId);
    await resolveQrScan(token, user.telegramId, true);
    user.isBlocked = true;
    await user.save();

    const res = await poll({ token, pollSecret });
    expect(res.status).toBe(403);
  });

  test('long-polling: holat o\'zgarishi bilan darhol javob qaytadi', async () => {
    process.env.QR_LONG_POLL_MS = '5000';
    const { user } = await createTelegramUser();
    const { token, pollSecret } = (await create()).body.data;

    setTimeout(() => {
      markQrScanned(token, user.telegramId);
    }, 300);

    const startedAt = Date.now();
    const res = await poll({ token, pollSecret, knownStatus: 'pending' });
    expect(res.body.data).toEqual({ status: 'scanned' });
    expect(Date.now() - startedAt).toBeLessThan(4000);
  });

  test('bot /start parametri: faqat qr_<32 belgi> QR deb tan olinadi', () => {
    const token = 'a'.repeat(32);
    expect(parseQrStartParam(`qr_${token}`)).toBe(token);
    expect(parseQrStartParam(token)).toBeNull();
    expect(parseQrStartParam('qr_short')).toBeNull();
    expect(parseQrStartParam(undefined)).toBeNull();
  });
});
