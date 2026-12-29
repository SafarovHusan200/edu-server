// src/modules/tool-usage/toolUsage.service.js
// Super-ustoz asboblari limiti: standart tarifdagi o'qituvchi har bir asbobni
// (Jonli viktorina, Tez yoz, Interaktiv dars, AI bilan dars tuzish) oyiga TOOL_MONTHLY_LIMIT marta ishlatadi.
// Premium o'qituvchi va admin/superadmin uchun cheklov yo'q.

const ToolUse = require('./toolUse.model');
const ApiError = require('../../utils/ApiError');
const { getTashkentDateString } = require('../../utils/tashkentDate');

const { TOOLS } = ToolUse;

const TOOL_MONTHLY_LIMIT = 3;

// Sahifa yangilansa, ulanish uzilib qayta ochilsa yoki o'yin xato bilan qayta
// boshlansa — bitta dars davomida qo'shimcha urinish yechilmasin
const REPEAT_WINDOW_MS = 2 * 60 * 60 * 1000;

const STAFF_ROLES = ['admin', 'superadmin'];

const TOOL_LABELS = {
  live_quiz: 'Jonli viktorina',
  typing_race: 'Tez yoz',
  board_lesson: 'Interaktiv dars',
  ai_lesson: 'AI bilan dars tuzish',
};

const isPremiumActive = (user) =>
  user.tarif === 'premium' && (!user.premiumExpiresAt || new Date(user.premiumExpiresAt) > new Date());

const isUnlimited = (user) => STAFF_ROLES.includes(user.role) || isPremiumActive(user);

const currentMonth = () => getTashkentDateString().slice(0, 7);

// Keyingi oyning 1-kuni, 00:00 Toshkent vaqti (UTC+5, yozgi vaqt yo'q)
const nextResetAt = () => {
  const [year, month] = currentMonth().split('-').map(Number);
  return new Date(Date.UTC(year, month, 1) - 5 * 60 * 60 * 1000);
};

const getUsage = async (user) => {
  const unlimited = isUnlimited(user);
  const counts = await ToolUse.aggregate([
    { $match: { user: user._id, month: currentMonth() } },
    { $group: { _id: '$tool', count: { $sum: 1 } } },
  ]);
  const byTool = Object.fromEntries(counts.map((c) => [c._id, c.count]));

  return {
    unlimited,
    limit: TOOL_MONTHLY_LIMIT,
    resetsAt: nextResetAt(),
    tools: Object.fromEntries(
      TOOLS.map((tool) => {
        const used = byTool[tool] ?? 0;
        return [tool, { used, remaining: unlimited ? null : Math.max(0, TOOL_MONTHLY_LIMIT - used) }];
      })
    ),
  };
};

// Asbob ishga tushishidan OLDIN chaqiriladi. Limit tugagan bo'lsa 403 PREMIUM_REQUIRED.
// Yangi yozuvni qaytaradi (yaqinda ochilgani qayta ochilsa — null).
const consume = async (user, tool, ref) => {
  if (!TOOLS.includes(tool)) throw new Error(`Noma'lum asbob: ${tool}`);
  ref = String(ref);

  const recent = await ToolUse.exists({
    user: user._id,
    tool,
    ref,
    createdAt: { $gte: new Date(Date.now() - REPEAT_WINDOW_MS) },
  });
  if (recent) return null;

  const month = currentMonth();
  if (!isUnlimited(user)) {
    const used = await ToolUse.countDocuments({ user: user._id, tool, month });
    if (used >= TOOL_MONTHLY_LIMIT) {
      throw new ApiError(
        403,
        `${TOOL_LABELS[tool]}: bu oy uchun ${TOOL_MONTHLY_LIMIT} ta bepul foydalanish tugadi. Cheklovsiz ishlatish uchun Premium oling`,
        'PREMIUM_REQUIRED'
      );
    }
  }

  return ToolUse.create({ user: user._id, tool, ref, month });
};

// Asbob natija bermadi (AI xatosi, bekor qilindi) — band qilingan urinish qaytariladi
const refund = async (use) => {
  if (use) await ToolUse.deleteOne({ _id: use._id });
};

module.exports = { TOOL_MONTHLY_LIMIT, REPEAT_WINDOW_MS, getUsage, consume, refund, isUnlimited };
