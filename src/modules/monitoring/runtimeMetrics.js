// src/modules/monitoring/runtimeMetrics.js
// Server ichidagi jonli ko'rsatkichlar (xotirada, server qayta ishga tushsa nolga qaytadi):
//   - API so'rovlari: daqiqalik hisob (oxirgi 60 daqiqa), javob vaqti, 5xx xatolar,
//     endpointlar kesimida hisob (server ishga tushgandan beri)
//   - Event loop kechikishi va jarayon CPU yuklamasi
// Superadmin monitoring sahifasi uchun — biznes ma'lumoti emas, bazaga yozilmaydi.

const { monitorEventLoopDelay } = require('perf_hooks');

const WINDOW_MINUTES = 60;
const LATENCY_SAMPLES = 2000; // p50/p95 uchun oxirgi N ta so'rov
const MAX_ROUTES = 300; // xotira cheksiz o'smasligi uchun

const startedAt = Date.now();

// ─────────────── So'rovlar ───────────────

const minutes = new Map(); // minuteKey → { count, errors, totalMs }
const latencies = [];
const routes = new Map(); // "GET /api/v1/courses/:id" → { count, errors, totalMs }
let totals = { count: 0, errors: 0 };

const minuteKey = (ts) => Math.floor(ts / 60000);

const pruneMinutes = (nowKey) => {
  for (const key of minutes.keys()) {
    if (key <= nowKey - WINDOW_MINUTES) minutes.delete(key);
  }
};

// Express route shabloni (/:id) — aniq URL emas, aks holda har bir id alohida qator bo'lardi
const routeLabel = (req) => {
  if (req.route?.path) {
    const routePath = req.route.path === '/' ? '' : req.route.path;
    return `${req.method} ${req.baseUrl}${routePath}`;
  }
  return null; // 404 va statik fayllar hisobga olinmaydi
};

const record = (req, statusCode, durationMs) => {
  const now = Date.now();
  const key = minuteKey(now);
  const isError = statusCode >= 500;

  const bucket = minutes.get(key) ?? { count: 0, errors: 0, totalMs: 0 };
  bucket.count += 1;
  bucket.totalMs += durationMs;
  if (isError) bucket.errors += 1;
  minutes.set(key, bucket);
  if (minutes.size > WINDOW_MINUTES + 5) pruneMinutes(key);

  latencies.push(durationMs);
  if (latencies.length > LATENCY_SAMPLES) latencies.shift();

  totals.count += 1;
  if (isError) totals.errors += 1;

  const label = routeLabel(req);
  if (label && (routes.has(label) || routes.size < MAX_ROUTES)) {
    const r = routes.get(label) ?? { count: 0, errors: 0, totalMs: 0 };
    r.count += 1;
    r.totalMs += durationMs;
    if (isError) r.errors += 1;
    routes.set(label, r);
  }
};

// app.use('/api/v1', requestMetrics, ...) — faqat API so'rovlari o'lchanadi
const requestMetrics = (req, res, next) => {
  // Monitoringning o'zi (sahifa signallari, 10 soniyalik yangilanish) statistikani buzmasin
  if (req.path.startsWith('/monitoring/')) return next();
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
    record(req, res.statusCode, durationMs);
  });
  next();
};

const percentile = (sorted, p) => {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
};

const round1 = (n) => Math.round(n * 10) / 10;

const getTraffic = () => {
  const nowKey = minuteKey(Date.now());
  pruneMinutes(nowKey);

  // Oxirgi 60 daqiqa, bo'sh daqiqalar 0 bilan — diagramma uzilmasligi uchun
  const timeline = [];
  for (let k = nowKey - WINDOW_MINUTES + 1; k <= nowKey; k += 1) {
    const b = minutes.get(k);
    timeline.push({ at: new Date(k * 60000).toISOString(), requests: b?.count ?? 0, errors: b?.errors ?? 0 });
  }

  const last5 = timeline.slice(-5);
  const last5Requests = last5.reduce((s, b) => s + b.requests, 0);
  const last5Errors = last5.reduce((s, b) => s + b.errors, 0);
  const sorted = [...latencies].sort((a, b) => a - b);

  const topRoutes = [...routes.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 10)
    .map(([route, r]) => ({
      route,
      count: r.count,
      errors: r.errors,
      avgMs: round1(r.totalMs / r.count),
    }));

  return {
    requestsPerMinute: round1(last5Requests / 5),
    errorRate: last5Requests ? round1((last5Errors / last5Requests) * 100) : 0,
    latencyMs: { p50: round1(percentile(sorted, 50)), p95: round1(percentile(sorted, 95)) },
    totalRequests: totals.count,
    totalErrors: totals.errors,
    timeline,
    topRoutes,
  };
};

// ─────────────── Event loop va CPU ───────────────

const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();

let lastCpu = process.cpuUsage();
let lastCpuAt = process.hrtime.bigint();
let cpuPercent = 0;
let loopSnapshot = { meanMs: 0, p99Ms: 0 };

// Har 10 soniyada o'lchanadi — so'rov paytida emas, aks holda natija o'lchash oralig'iga bog'liq bo'lardi
const sample = () => {
  const now = process.hrtime.bigint();
  const usage = process.cpuUsage(lastCpu);
  const elapsedUs = Number(now - lastCpuAt) / 1000;
  // Node bitta asosiy oqimda ishlaydi — 100% = bitta yadro to'liq band
  cpuPercent = elapsedUs > 0 ? round1(((usage.user + usage.system) / elapsedUs) * 100) : 0;
  lastCpu = process.cpuUsage();
  lastCpuAt = now;

  loopSnapshot = {
    meanMs: round1(loopDelay.mean / 1e6),
    p99Ms: round1(loopDelay.percentile(99) / 1e6),
  };
  loopDelay.reset();
};
const sampler = setInterval(sample, 10 * 1000);
sampler.unref?.();

const getRuntime = () => ({
  startedAt: new Date(startedAt).toISOString(),
  uptimeSec: Math.round(process.uptime()),
  cpuPercent,
  eventLoop: loopSnapshot,
});

// Testlar uchun
const reset = () => {
  minutes.clear();
  latencies.length = 0;
  routes.clear();
  totals = { count: 0, errors: 0 };
};

module.exports = { requestMetrics, getTraffic, getRuntime, reset };
