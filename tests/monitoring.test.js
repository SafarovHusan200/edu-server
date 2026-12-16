// Superadmin monitoringi: sahifa ko'rishlari, server holati, platforma faolligi

const request = require('supertest');
const app = require('../src/app');
const UserActivity = require('../src/modules/user-activity/userActivity.model');
const PageView = require('../src/modules/monitoring/pageView.model');
const runtimeMetrics = require('../src/modules/monitoring/runtimeMetrics');
const { normalizePath, MAX_DAILY_PATHS } = require('../src/modules/monitoring/monitoring.service');
const { getTashkentDateString } = require('../src/utils/tashkentDate');
const { createUser } = require('./helpers');

jest.mock('../src/bot/telegramNotifier');

const auth = (token) => ({ Authorization: `Bearer ${token}` });
const pageview = (path, token) => {
  const req = request(app).post('/api/v1/monitoring/pageview');
  if (token) req.set(auth(token));
  return req.send({ path });
};

beforeEach(() => runtimeMetrics.reset());

describe('normalizePath', () => {
  test("id'larni shablonga aylantiradi, query va katta harflarni tozalaydi", () => {
    expect(normalizePath('/courses/665f1a2b3c4d5e6f7a8b9c0d?tab=1')).toBe('/courses/:id');
    expect(normalizePath('/Student/Courses/')).toBe('/student/courses');
    expect(normalizePath('/typing?pin=123456')).toBe('/typing');
    expect(normalizePath('/payment/1234567')).toBe('/payment/:id');
    expect(normalizePath('/')).toBe('/');
    expect(normalizePath('courses')).toBeNull();
    expect(normalizePath(`/${'a'.repeat(250)}`)).toBeNull();
    expect(normalizePath(42)).toBeNull();
    expect(normalizePath('/a/b/c/d/e/f/g/h/i')).toBeNull();
  });
});

describe('POST /monitoring/pageview', () => {
  test("mehmon va login qilgan foydalanuvchi ko'rishlari kunlik yig'iladi", async () => {
    const { token } = await createUser();

    expect((await pageview('/courses/665f1a2b3c4d5e6f7a8b9c0d')).status).toBe(204);
    expect((await pageview('/courses/765f1a2b3c4d5e6f7a8b9c0d')).status).toBe(204);
    expect((await pageview('/courses/665f1a2b3c4d5e6f7a8b9c0d', token)).status).toBe(204);

    const rows = await PageView.find({ path: '/courses/:id' }).lean();
    const byRole = Object.fromEntries(rows.map((r) => [r.role, r.count]));
    expect(byRole).toEqual({ guest: 2, student: 1 });
    expect(rows[0].date).toBe(getTashkentDateString());
  });

  test("kunlik yo'llar chegarasidan keyin yangi yo'l saqlanmaydi, mavjudi sanalaveradi", async () => {
    const date = getTashkentDateString();
    await PageView.insertMany(
      Array.from({ length: MAX_DAILY_PATHS }, (_, i) => ({ date, path: `/p${i}`, role: 'guest', count: 1 }))
    );

    expect((await pageview('/yangi-sahifa')).status).toBe(204);
    expect(await PageView.exists({ path: '/yangi-sahifa' })).toBeNull();

    await pageview('/p0');
    expect((await PageView.findOne({ path: '/p0' })).count).toBe(2);
  });

  test("noto'g'ri path 400", async () => {
    expect((await pageview('not-a-path')).status).toBe(400);
    expect((await request(app).post('/api/v1/monitoring/pageview').send({})).status).toBe(400);
  });
});

describe('GET /monitoring/server', () => {
  test('faqat superadmin ko\'radi', async () => {
    const { token: admin } = await createUser({ role: 'admin' });
    expect((await request(app).get('/api/v1/monitoring/server').set(auth(admin))).status).toBe(403);
  });

  test("server holati va API trafigi qaytadi, monitoring so'rovlari sanalmaydi", async () => {
    const { token } = await createUser({ role: 'superadmin' });
    await request(app).get('/api/v1/courses');
    await request(app).get('/api/v1/courses');
    await pageview('/');

    const res = await request(app).get('/api/v1/monitoring/server').set(auth(token));
    expect(res.status).toBe(200);
    const { health } = res.body.data;

    expect(['ok', 'warn', 'critical']).toContain(health.status);
    expect(health.database.state).toBe('connected');
    expect(health.process.memory.rssMb).toBeGreaterThan(0);
    expect(health.system.cpus).toBeGreaterThan(0);
    expect(health.traffic.timeline).toHaveLength(60);
    expect(health.traffic.totalRequests).toBe(2);
    expect(health.traffic.topRoutes[0]).toMatchObject({ route: 'GET /api/v1/courses', count: 2 });
  });
});

describe('GET /monitoring/overview', () => {
  test('kirishlar, faol foydalanuvchilar va top sahifalar', async () => {
    const { token } = await createUser({ role: 'superadmin' });
    const { user: student, token: studentToken } = await createUser();
    const { user: teacher } = await createUser({ role: 'teacher' });

    await UserActivity.create([
      { user: student._id, type: 'login', meta: { method: 'password' } },
      { user: student._id, type: 'login', meta: { method: 'password' } },
      { user: teacher._id, type: 'login', meta: { method: 'telegram_otp' } },
    ]);
    await pageview('/student', studentToken);
    await pageview('/student', studentToken);
    await pageview('/courses');

    const res = await request(app).get('/api/v1/monitoring/overview?days=7').set(auth(token));
    expect(res.status).toBe(200);
    const { overview } = res.body.data;

    expect(overview.series).toHaveLength(7);
    expect(overview.today).toMatchObject({ logins: 3, uniqueLogins: 2, activeUsers: 1, pageViews: 3 });
    expect(overview.today.registrations).toBeGreaterThanOrEqual(3);
    expect(overview.loginMethods).toEqual([
      { method: 'password', count: 2 },
      { method: 'telegram_otp', count: 1 },
    ]);
    expect(overview.activeByRoleToday).toEqual([{ role: 'student', count: 1 }]);
    expect(overview.topPages.items[0]).toMatchObject({
      path: '/student',
      views: 2,
      roles: [{ role: 'student', views: 2 }],
    });
  });

  test('top sahifalar va kirish usullari tanlangan davrga mos keladi', async () => {
    const { token } = await createUser({ role: 'superadmin' });
    const { user: student } = await createUser();
    const tenDaysAgo = getTashkentDateString(-10);

    await PageView.create({ date: tenDaysAgo, path: '/old-page', role: 'student', count: 5 });
    const [old] = await UserActivity.create([{ user: student._id, type: 'login', meta: { method: 'telegram_qr' } }]);
    await UserActivity.collection.updateOne(
      { _id: old._id },
      { $set: { createdAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000) } }
    );

    const week = (await request(app).get('/api/v1/monitoring/overview?days=7').set(auth(token))).body.data.overview;
    expect(week.topPages.days).toBe(7);
    expect(week.topPages.items.map((p) => p.path)).not.toContain('/old-page');
    expect(week.loginMethods).toEqual([]);

    const month = (await request(app).get('/api/v1/monitoring/overview?days=30').set(auth(token))).body.data.overview;
    expect(month.topPages.days).toBe(30);
    expect(month.topPages.items.map((p) => p.path)).toContain('/old-page');
    expect(month.loginMethods).toEqual([{ method: 'telegram_qr', count: 1 }]);
  });
});
