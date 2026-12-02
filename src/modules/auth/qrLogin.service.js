// src/modules/auth/qrLogin.service.js
// QR orqali kirish (Telegram Web'dagi kabi):
//  1. Sayt POST /auth/qr → { token, pollSecret }. QR ichida faqat ochiq `token` bo'ladi:
//     https://t.me/<bot>?start=qr_<token>
//  2. Telefonda QR skanerlanadi → bot "/start qr_<token>" oladi → sessiya "scanned" bo'ladi
//     va botda ✅ Tasdiqlash / ❌ Rad etish tugmalari chiqadi. Skanerlashning o'zi kiritmaydi:
//     aks holda firibgar o'z QR'ini boshqaga skanerlatib, uning hisobiga kirib olardi.
//  3. Sayt POST /auth/qr/status { token, pollSecret } bilan holatni so'rab turadi. Tasdiqlangach
//     JWT bir marta beriladi (status → consumed). pollSecret'siz (faqat QR'ni ko'rgan odam) JWT olmaydi.

const crypto = require('crypto');
const QrLogin = require('./qrLogin.model');
const User = require('../users/user.model');
const ApiError = require('../../utils/ApiError');
const { logActivity } = require('../user-activity/userActivity.service');

const QR_LOGIN_TTL_MS = 2 * 60 * 1000; // 2 daqiqa

// randomBytes(24) → base64url'da aynan 32 belgi
const QR_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/;
const QR_START_PREFIX = 'qr_';

const DEFAULT_BOT_USERNAME = 'edu_platform_uz_bot';

const hashSecret = (secret) => crypto.createHash('sha256').update(secret).digest('hex');

const safeEqual = (a, b) => {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
};

const isActive = (session) => session.expiresAt.getTime() > Date.now();

const buildBotUrl = (token) => {
  const botUsername = process.env.TELEGRAM_BOT_USERNAME || DEFAULT_BOT_USERNAME;
  return `https://t.me/${botUsername}?start=${QR_START_PREFIX}${token}`;
};

// ─────────────── Sayt tomoni ───────────────

const createQrLogin = async ({ ip = null, userAgent = null } = {}) => {
  const token = crypto.randomBytes(24).toString('base64url');
  const pollSecret = crypto.randomBytes(24).toString('base64url');
  const expiresAt = new Date(Date.now() + QR_LOGIN_TTL_MS);

  await QrLogin.create({
    token,
    pollSecretHash: hashSecret(pollSecret),
    ip,
    userAgent: userAgent ? String(userAgent).slice(0, 300) : null,
    expiresAt,
  });

  return { token, pollSecret, botUrl: buildBotUrl(token), expiresAt };
};

const POLL_INTERVAL_MS = 1000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Long-polling: holat `knownStatus`dan farq qilguncha (yoki waitMs o'tguncha) javob ushlab
// turiladi. Maktabda butun sinf bitta IP'dan chiqadi — har 2 soniyada so'rash anonim
// apiLimiter'ni tez tugatardi; shu bilan bitta QR uchun bir necha so'rov yetadi.
const waitForChange = async (token, knownStatus, { waitMs = 0, isCancelled = () => false } = {}) => {
  const deadline = Date.now() + waitMs;
  let session = await QrLogin.findOne({ token });

  while (
    session &&
    session.status === knownStatus &&
    isActive(session) &&
    Date.now() < deadline &&
    !isCancelled()
  ) {
    await sleep(Math.min(POLL_INTERVAL_MS, Math.max(deadline - Date.now(), 0)));
    session = await QrLogin.findOne({ token });
  }
  return session;
};

// Holat: pending | scanned | rejected | expired | approved (JWT bilan, faqat bir marta)
const pollQrLogin = async ({ token, pollSecret, knownStatus }, context = {}, waitOptions = {}) => {
  const first = await QrLogin.findOne({ token });

  // Sir tekshiruvi kutishdan OLDIN — aks holda begona so'rov ham ulanishni ushlab turardi
  if (!first || !safeEqual(hashSecret(pollSecret), first.pollSecretHash)) {
    throw new ApiError(404, 'QR sessiya topilmadi');
  }

  const session = knownStatus ? await waitForChange(token, knownStatus, waitOptions) : first;
  if (!session) {
    throw new ApiError(404, 'QR sessiya topilmadi');
  }

  if (session.status === 'consumed') {
    throw new ApiError(410, 'Bu QR koddan allaqachon foydalanilgan');
  }

  if (session.status === 'rejected') return { status: 'rejected' };
  if (!isActive(session)) return { status: 'expired' };
  if (session.status !== 'approved') return { status: session.status };

  // approved → consumed atomik: parallel ikki so'rovdan faqat bittasi JWT oladi
  const consumed = await QrLogin.findOneAndUpdate(
    { _id: session._id, status: 'approved' },
    { status: 'consumed' },
    { returnDocument: 'after' }
  );
  if (!consumed) {
    throw new ApiError(410, 'Bu QR koddan allaqachon foydalanilgan');
  }

  const user = await User.findOne({ telegramId: consumed.telegramId });
  if (!user) {
    throw new ApiError(404, "Foydalanuvchi topilmadi. Avval botdan ro'yxatdan o'ting");
  }
  if (user.isBlocked) {
    throw new ApiError(403, 'Hisobingiz bloklangan');
  }
  if (!user.isVerified) {
    throw new ApiError(403, 'Hisobingiz hali administrator tomonidan tasdiqlanmagan');
  }

  user.lastLogin = new Date();
  user.downgradeIfPremiumExpired();
  await user.save();
  await logActivity({ userId: user._id, type: 'login', meta: { ...context, method: 'telegram_qr' } });

  return { status: 'approved', user, token: user.generateJwtToken() };
};

// ─────────────── Bot tomoni ───────────────

// "/start qr_<token>" → tokenni ajratib oladi (aks holda null)
const parseQrStartParam = (param) => {
  if (typeof param !== 'string' || !param.startsWith(QR_START_PREFIX)) return null;
  const token = param.slice(QR_START_PREFIX.length);
  return QR_TOKEN_PATTERN.test(token) ? token : null;
};

// Skanerlandi: pending → scanned (shu telegramId'ga bog'lanadi). Xuddi shu odam qayta
// skanerlasa ham ishlaydi; boshqa odam skanerlagan QR'ni o'zlashtirib bo'lmaydi
const markQrScanned = (token, telegramId) =>
  QrLogin.findOneAndUpdate(
    {
      token,
      expiresAt: { $gt: new Date() },
      $or: [{ status: 'pending' }, { status: 'scanned', telegramId }],
    },
    { status: 'scanned', telegramId },
    { returnDocument: 'after' }
  ).exec();

// Tasdiqlash/rad etish — faqat skanerlagan foydalanuvchidan va muddat ichida
const resolveQrScan = (token, telegramId, approve) =>
  QrLogin.findOneAndUpdate(
    { token, telegramId, status: 'scanned', expiresAt: { $gt: new Date() } },
    { status: approve ? 'approved' : 'rejected' },
    { returnDocument: 'after' }
  ).exec();

module.exports = {
  QR_LOGIN_TTL_MS,
  QR_TOKEN_PATTERN,
  createQrLogin,
  pollQrLogin,
  parseQrStartParam,
  markQrScanned,
  resolveQrScan,
};
