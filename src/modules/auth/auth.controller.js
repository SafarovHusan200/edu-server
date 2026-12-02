const authService = require('./auth.service');
const qrLoginService = require('./qrLogin.service');
const asyncHandler = require('../../utils/asyncHandler');
const ApiResponse = require('../../utils/ApiResponse');
const { requestContext } = require('../user-activity/userActivity.service');

// ─────────────────────────────────────────
// POST /api/v1/auth/register
// ─────────────────────────────────────────
const register = asyncHandler(async (req, res) => {
  const { name, phone, password, role, grade } = req.body;

  const { user } = await authService.register({
    name,
    phone,
    password,
    role,
    grade,
  });

  res
    .status(201)
    .json(
      new ApiResponse(
        201,
        "Ro'yxatdan o'tdingiz. Hisobingiz administrator tomonidan tasdiqlangach tizimga kira olasiz",
        { user }
      )
    );
});

// ─────────────────────────────────────────
// POST /api/v1/auth/login
// ─────────────────────────────────────────
const login = asyncHandler(async (req, res) => {
  const { phone, password } = req.body;

  const { user, token } = await authService.login({ phone, password }, requestContext(req));

  res.status(200).json(new ApiResponse(200, 'Tizimga muvaffaqiyatli kirdingiz', { user, token }));
});

// ─────────────────────────────────────────
// GET /api/v1/auth/me
// ─────────────────────────────────────────
const getMe = asyncHandler(async (req, res) => {
  const user = await authService.getMe(req.user.id);

  res.status(200).json(new ApiResponse(200, "Profil ma'lumotlari", { user }));
});

const verifyTelegramOtp = asyncHandler(async (req, res) => {
  const { telegramId, code } = req.body;

  // Servisni chaqiramiz
  const { user, token } = await authService.verifyTelegramOtp(
    { telegramId, code },
    requestContext(req)
  );

  res.status(200).json(new ApiResponse(200, 'Muvaffaqiyatli kirdingiz', { user, token }));
});

// ─────────────────────────────────────────
// POST /api/v1/auth/telegram-webapp
// ─────────────────────────────────────────
const verifyTelegramWebApp = asyncHandler(async (req, res) => {
  const { initData } = req.body;

  const { user, token } = await authService.verifyTelegramWebApp(
    { initData },
    requestContext(req)
  );

  res.status(200).json(new ApiResponse(200, 'Muvaffaqiyatli kirdingiz', { user, token }));
});

// ─────────────────────────────────────────
// POST /api/v1/auth/qr — QR orqali kirish sessiyasini yaratish
// ─────────────────────────────────────────
const createQrLogin = asyncHandler(async (req, res) => {
  const data = await qrLoginService.createQrLogin(requestContext(req));

  res.status(201).json(new ApiResponse(201, 'QR kod yaratildi', data));
});

// ─────────────────────────────────────────
// POST /api/v1/auth/qr/status — holatni so'rash (long-polling)
// ─────────────────────────────────────────
const QR_LONG_POLL_DEFAULT_MS = 25 * 1000;

const pollQrLogin = asyncHandler(async (req, res) => {
  const { token, pollSecret, knownStatus } = req.body;

  // Brauzer so'rovni bekor qilsa (sahifa yopildi) — kutishni to'xtatamiz
  let cancelled = false;
  res.on('close', () => {
    cancelled = true;
  });

  const envWait = Number(process.env.QR_LONG_POLL_MS);
  const waitMs = Number.isFinite(envWait) && envWait >= 0 ? envWait : QR_LONG_POLL_DEFAULT_MS;

  const data = await qrLoginService.pollQrLogin(
    { token, pollSecret, knownStatus },
    requestContext(req),
    { waitMs, isCancelled: () => cancelled }
  );

  if (cancelled) return;
  res.status(200).json(new ApiResponse(200, 'QR holati', data));
});

// ─────────────────────────────────────────
// POST /api/v1/auth/logout
// ─────────────────────────────────────────
const logout = asyncHandler(async (req, res) => {
  await authService.logout(req.user.id);

  res.status(200).json(new ApiResponse(200, 'Tizimdan chiqdingiz'));
});

module.exports = {
  register,
  login,
  getMe,
  logout,
  verifyTelegramOtp, // ← qo'shildi
  verifyTelegramWebApp,
  createQrLogin,
  pollQrLogin,
};
