// src/modules/monitoring/monitoring.service.js
// Superadmin monitoring sahifasi: server holati (jonli) va platforma faolligi (bazadan).

const os = require('os');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const PageView = require('./pageView.model');
const DailyActive = require('./dailyActive.model');
const UserActivity = require('../user-activity/userActivity.model');
const User = require('../users/user.model');
const QuizAttempt = require('../quiz-attempts/quizAttempt.model');
const runtimeMetrics = require('./runtimeMetrics');
const { getSocketStats } = require('./socketRegistry');
const { getTashkentDateString } = require('../../utils/tashkentDate');

const TZ = 'Asia/Tashkent';
const UPLOADS_DIR = path.join(__dirname, '..', '..', '..', 'uploads');

// ─────────────── Sahifa ko'rishlari ───────────────

const MAX_PATH_LENGTH = 200;
const MAX_SEGMENTS = 8;
// Endpoint ochiq — har xil yo'l yuborib bazani to'ldirib bo'lmasligi uchun kunlik chegara.
// Haqiqiy sahifalar soni bundan ancha kam; chegaraga yetgach yangi yo'llar tashlab yuboriladi.
const MAX_DAILY_PATHS = 500;
const ID_SEGMENT = [
  /^[0-9a-f]{24}$/i, // Mongo ObjectId
  /^\d+$/, // PIN, invoice raqami
  /^[0-9a-f-]{32,36}$/i, // UUID
  /^[A-Za-z0-9_-]{20,}$/, // token, uzun slug
];

// "/courses/665f.../lessons/42?x=1" → "/courses/:id/lessons/:id"
const normalizePath = (raw) => {
  if (typeof raw !== 'string') return null;
  const pathname = raw.split(/[?#]/)[0].trim();
  if (!pathname.startsWith('/') || pathname.length > MAX_PATH_LENGTH) return null;
  const segments = pathname
    .split('/')
    .filter(Boolean)
    .map((seg) => (ID_SEGMENT.some((re) => re.test(seg)) ? ':id' : seg.toLowerCase()));
  if (segments.length > MAX_SEGMENTS) return null;
  return `/${segments.join('/')}`;
};

const recordPageView = async (user, rawPath) => {
  const normalized = normalizePath(rawPath);
  if (!normalized) return false;

  const date = getTashkentDateString();
  const role = user?.role ?? 'guest';

  const key = { date, path: normalized, role };
  const { matchedCount } = await PageView.updateOne(key, { $inc: { count: 1 } });
  if (matchedCount === 0) {
    // Yangi yo'l — kunlik chegaradan oshmagan bo'lsagina yaratiladi
    const pathsToday = (await PageView.distinct('path', { date })).length;
    if (pathsToday < MAX_DAILY_PATHS) {
      await PageView.updateOne(key, { $inc: { count: 1 } }, { upsert: true });
    }
  }
  if (user) {
    await DailyActive.updateOne(
      { date, user: user._id },
      { $setOnInsert: { role: user.role } },
      { upsert: true }
    );
  }
  return true;
};

// ─────────────── Server holati ───────────────

const toMb = (bytes) => Math.round(bytes / 1024 / 1024);

const getDisk = async () => {
  try {
    const stats = await fs.promises.statfs(UPLOADS_DIR);
    const total = stats.blocks * stats.bsize;
    const free = stats.bavail * stats.bsize;
    const toGb = (bytes) => Math.round((bytes / 1024 ** 3) * 10) / 10;
    return {
      totalGb: toGb(total),
      freeGb: toGb(free),
      usedPercent: total ? Math.round(((total - free) / total) * 100) : 0,
    };
  } catch {
    return null; // papka yo'q yoki statfs qo'llab-quvvatlanmaydi
  }
};

const getDatabase = async () => {
  const states = ['disconnected', 'connected', 'connecting', 'disconnecting'];
  const state = states[mongoose.connection.readyState] ?? 'unknown';
  if (state !== 'connected') return { state, pingMs: null, dataSizeMb: null };
  try {
    const start = process.hrtime.bigint();
    await mongoose.connection.db.admin().ping();
    const pingMs = Math.round((Number(process.hrtime.bigint() - start) / 1e6) * 10) / 10;
    const dbStats = await mongoose.connection.db.stats();
    return { state, pingMs, dataSizeMb: toMb(dbStats.dataSize ?? 0), collections: dbStats.collections ?? 0 };
  } catch {
    return { state: 'error', pingMs: null, dataSizeMb: null };
  }
};

// Har bir ko'rsatkich uchun: 'ok' | 'warn' | 'critical'. Umumiy holat — eng yomoni.
const level = (value, warn, critical) => (value >= critical ? 'critical' : value >= warn ? 'warn' : 'ok');
const LEVEL_ORDER = { ok: 0, warn: 1, critical: 2 };

const getServerHealth = async () => {
  const runtime = runtimeMetrics.getRuntime();
  const traffic = runtimeMetrics.getTraffic();
  const [database, disk] = await Promise.all([getDatabase(), getDisk()]);
  const mem = process.memoryUsage();
  const systemUsedPercent = Math.round(((os.totalmem() - os.freemem()) / os.totalmem()) * 100);

  const checks = {
    cpu: level(runtime.cpuPercent, 60, 85),
    eventLoop: level(runtime.eventLoop.p99Ms, 100, 300),
    memory: level(systemUsedPercent, 85, 95),
    errors: level(traffic.errorRate, 1, 5),
    latency: level(traffic.latencyMs.p95, 800, 2000),
    database: database.state === 'connected' ? level(database.pingMs ?? 0, 100, 500) : 'critical',
    disk: disk ? level(disk.usedPercent, 85, 95) : 'ok',
  };
  const status = Object.values(checks).reduce((worst, c) => (LEVEL_ORDER[c] > LEVEL_ORDER[worst] ? c : worst), 'ok');

  return {
    status,
    checks,
    checkedAt: new Date().toISOString(),
    process: {
      ...runtime,
      nodeVersion: process.version,
      memory: { rssMb: toMb(mem.rss), heapUsedMb: toMb(mem.heapUsed), heapTotalMb: toMb(mem.heapTotal) },
    },
    system: {
      platform: `${os.type()} ${os.release()}`,
      cpus: os.cpus().length,
      // Windows'da loadavg doim 0 — bu holda frontend ko'rsatmaydi
      loadAvg: os.loadavg().map((n) => Math.round(n * 100) / 100),
      memory: { totalMb: toMb(os.totalmem()), freeMb: toMb(os.freemem()), usedPercent: systemUsedPercent },
    },
    database,
    disk,
    sockets: getSocketStats(),
    traffic,
  };
};

// ─────────────── Platforma faolligi ───────────────

// Oxirgi `days` kunlik Toshkent sanalari, eskisidan yangisiga
const lastDays = (days) => Array.from({ length: days }, (_, i) => getTashkentDateString(i - (days - 1)));

const dayExpr = (field) => ({ $dateToString: { format: '%Y-%m-%d', date: field, timezone: TZ } });

// Sahifadagi barcha kartalar bitta davrni ko'rsatadi: grafik, top sahifalar va kirish usullari
const getOverview = async ({ days = 14 } = {}) => {
  const dates = lastDays(days);
  const since = new Date(Date.now() - (days + 1) * 24 * 60 * 60 * 1000);
  const today = dates[dates.length - 1];

  const [loginRows, loginMethods, registrationRows, attemptRows, activeRows, activeRolesToday, pageRows, pageTotalsRows] =
    await Promise.all([
      UserActivity.aggregate([
        { $match: { type: 'login', createdAt: { $gte: since } } },
        { $group: { _id: dayExpr('$createdAt'), logins: { $sum: 1 }, users: { $addToSet: '$user' } } },
        { $project: { logins: 1, uniqueUsers: { $size: '$users' } } },
      ]),
      UserActivity.aggregate([
        { $match: { type: 'login', createdAt: { $gte: since } } },
        // `since` bir kun zaxira bilan olinadi — aniq Toshkent kunlari bo'yicha qirqamiz
        { $match: { $expr: { $in: [dayExpr('$createdAt'), dates] } } },
        { $group: { _id: { $ifNull: ['$meta.method', 'password'] }, count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      User.aggregate([
        { $match: { createdAt: { $gte: since } } },
        { $group: { _id: dayExpr('$createdAt'), registrations: { $sum: 1 } } },
      ]),
      QuizAttempt.aggregate([
        { $match: { submittedAt: { $gte: since } } },
        { $group: { _id: dayExpr('$submittedAt'), quizAttempts: { $sum: 1 } } },
      ]),
      DailyActive.aggregate([
        { $match: { date: { $in: dates } } },
        { $group: { _id: '$date', activeUsers: { $sum: 1 } } },
      ]),
      DailyActive.aggregate([
        { $match: { date: today } },
        { $group: { _id: '$role', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      PageView.aggregate([
        { $match: { date: { $in: dates } } },
        { $group: { _id: { path: '$path', role: '$role' }, views: { $sum: '$count' } } },
        { $group: { _id: '$_id.path', views: { $sum: '$views' }, roles: { $push: { role: '$_id.role', views: '$views' } } } },
        { $sort: { views: -1 } },
        { $limit: 15 },
      ]),
      PageView.aggregate([
        { $match: { date: { $in: dates } } },
        { $group: { _id: '$date', pageViews: { $sum: '$count' } } },
      ]),
    ]);

  const series = dates.map((date) => {
    const pick = (rows, field) => rows.find((r) => r._id === date)?.[field] ?? 0;
    return {
      date,
      logins: pick(loginRows, 'logins'),
      uniqueLogins: pick(loginRows, 'uniqueUsers'),
      activeUsers: pick(activeRows, 'activeUsers'),
      registrations: pick(registrationRows, 'registrations'),
      quizAttempts: pick(attemptRows, 'quizAttempts'),
      pageViews: pick(pageTotalsRows, 'pageViews'),
    };
  });

  return {
    days,
    today: series[series.length - 1],
    yesterday: series[series.length - 2] ?? null,
    series,
    loginMethods: loginMethods.map((m) => ({ method: m._id, count: m.count })),
    activeByRoleToday: activeRolesToday.map((r) => ({ role: r._id, count: r.count })),
    topPages: {
      days,
      items: pageRows.map((p) => ({
        path: p._id,
        views: p.views,
        roles: p.roles.sort((a, b) => b.views - a.views),
      })),
    },
  };
};

module.exports = { normalizePath, recordPageView, getServerHealth, getOverview, MAX_DAILY_PATHS };
