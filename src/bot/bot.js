const TelegramBot = require('node-telegram-bot-api');
const { issueLoginOtp } = require('../modules/auth/otp.service');
const TelegramLinkToken = require('../modules/auth/telegramLinkToken.model');
const User = require('../modules/users/user.model');
const Quiz = require('../modules/quizzes/quiz.model');
const QuizAttempt = require('../modules/quiz-attempts/quizAttempt.model');
const quizAttemptService = require('../modules/quiz-attempts/quizAttempt.service');
const notificationService = require('../modules/notifications/notification.service');
const { frontendLinks } = require('../config/frontendLinks');
const { logActivity } = require('../modules/user-activity/userActivity.service');
const {
  canUseMiniApp,
  buildOpenButton,
  buildBrowserButton,
  isHttps,
  MINI_APP_URL,
} = require('./miniApp');
const { syncMiniAppMenu } = require('./telegramNotifier');
const parentService = require('../modules/parents/parent.service');
const {
  parseQrStartParam,
  markQrScanned,
  resolveQrScan,
} = require('../modules/auth/qrLogin.service');

// Test muhitida polling boshlanmaydi — aks holda testlar haqiqiy Telegram
// serveriga ulanib, jarayon ochiq qolib ketishiga (hanging) sabab bo'lardi.
const bot = new TelegramBot(process.env.TELEGRAM_BOT_TOKEN, {
  polling: process.env.NODE_ENV !== 'test',
});

// Foydalanuvchi ma'lumotlarini vaqtincha xotirada ushlab turish uchun state
const userState = {};

// Frontend saytining bosh manzili — tg_code bilan to'g'ridan-to'g'ri kirish havolasi uchun
const FRONTEND_URL = process.env.FRONTEND_URL || 'https://edu-platform.uz';

// Havolada 6 xonali kod emas, uzun linkToken ketadi (otp.service.js) — frontend tg_code'ni
// o'zgarishsiz POST /auth/telegram'ga `code` sifatida yuboradi
const buildLoginLink = (linkToken) => `${FRONTEND_URL}/login?tg_code=${linkToken}`;

const buildOtpKeyboard = ({ linkToken }) => ({
  inline_keyboard: [
    [{ text: '🔗 Saytda kirish', url: buildLoginLink(linkToken) }],
    [{ text: '🔄 Havolani yangilash', callback_data: 'refresh_otp' }],
  ],
});

const hasMiniApp = (user) => canUseMiniApp(user) && isHttps(MINI_APP_URL);

// "Ilovani ochish" xabari. Brauzer tugmasi tg_code'li login havolasini ochadi — sayt shu
// bilan avtomatik kiritadi (6 xonali kod ko'rsatilmaydi: saytda QR yoki havola bilan kiriladi).
// Mini App tugmasi faqat o'qituvchi/admin uchun. Havola 3 daqiqa amal qiladi —
// "Havolani yangilash" shu xabarni yangilaydi.
const buildAppMessage = async (telegramId, user) => {
  const otp = await issueLoginOtp(telegramId);
  const miniApp = hasMiniApp(user);

  const intro = miniApp
    ? "📱 Baholash, testlar va boshqaruv endi Telegram'ning o'zida — pastdagi «Ilova» tugmasi yoki quyidagi tugmalar orqali oching (Mini App yoki brauzerda):"
    : '🌐 Saytni brauzerda ochish uchun quyidagi tugmani bosing:';

  const text = `${intro}\n\n⏳ Brauzerda kirish havolasi 3 daqiqa amal qiladi.`;

  const rows = [];
  if (miniApp) rows.push([buildOpenButton()]);
  rows.push([buildBrowserButton(`/login?tg_code=${otp.linkToken}`)]);
  rows.push([{ text: '🔄 Havolani yangilash', callback_data: 'refresh_app_otp' }]);

  return { text, options: { parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } } };
};

// Menyu tugmasini rolga moslab, o'qituvchi/admin'ga Mini App + brauzer (kirish havolasi bilan) tugmalarini yuboradi
const offerMiniApp = async (telegramId, user) => {
  syncMiniAppMenu({ ...user, telegramId });
  if (!hasMiniApp(user)) return;
  const { text, options } = await buildAppMessage(telegramId, user);
  await bot.sendMessage(telegramId, text, options);
};

const otpMessageText = ({ linkToken }) =>
  `🔐 <b>Saytga kirish</b>\n\n` +
  `«🔗 Saytda kirish» tugmasini bosing yoki havolani brauzerda oching:\n${buildLoginLink(linkToken)}\n\n` +
  `⏳ Havola 3 daqiqa amal qiladi.`;

// Profil sahifasidan "Telegramni ulash" bosilganda olingan deep-link tokenini
// tasdiqlab, hisobga telegramId/telegramUsername'ni bog'laydi
async function handleTelegramLink(telegramId, telegramUsername, token) {
  try {
    const linkToken = await TelegramLinkToken.findOne({
      token,
      isUsed: false,
      expiresAt: { $gt: new Date() },
    });

    if (!linkToken) {
      return bot.sendMessage(
        telegramId,
        "Havola yaroqsiz yoki muddati tugagan. Profilingizdan qayta urinib ko'ring."
      );
    }

    const alreadyLinked = await User.findOne({ telegramId });
    if (alreadyLinked && alreadyLinked._id.toString() !== linkToken.user.toString()) {
      return bot.sendMessage(
        telegramId,
        "Bu Telegram hisob allaqachon boshqa profilga ulangan. Avval o'sha profildan uzing."
      );
    }

    const user = await User.findByIdAndUpdate(
      linkToken.user,
      { telegramId, telegramUsername: telegramUsername || null, isVerified: true },
      { returnDocument: 'after' }
    );

    linkToken.isUsed = true;
    await linkToken.save();

    bot.sendMessage(
      telegramId,
      `✅ Profilingiz muvaffaqiyatli ulandi, <b>${user.name}</b>! Endi tizimdagi bildirishnomalar shu yerga ham keladi.`,
      { parse_mode: 'HTML' }
    );
    await offerMiniApp(telegramId, user.toObject());
  } catch (error) {
    console.error('Telegram ulash xatosi:', error.message);
    bot.sendMessage(telegramId, "Xatolik yuz berdi. Qayta urinib ko'ring.").catch(() => {});
  }
}

// --- QR ORQALI SAYTGA KIRISH ---
// Saytdagi QR → "/start qr_<token>". Skanerlashning o'zi kiritmaydi: foydalanuvchi qaysi
// qurilmadan kirilayotganini ko'rib, tugma bilan tasdiqlaydi (qrLogin.service.js).

// User-Agent'dan qisqa "Chrome, Windows" ko'rinishi
const describeDevice = (userAgent = '') => {
  const ua = String(userAgent);
  const browser =
    (/Edg\//.test(ua) && 'Edge') ||
    (/OPR\/|Opera/.test(ua) && 'Opera') ||
    (/YaBrowser/.test(ua) && 'Yandex') ||
    (/Firefox\//.test(ua) && 'Firefox') ||
    (/Chrome\//.test(ua) && 'Chrome') ||
    (/Safari\//.test(ua) && 'Safari') ||
    null;
  const os =
    (/Windows/.test(ua) && 'Windows') ||
    (/Android/.test(ua) && 'Android') ||
    (/iPhone|iPad/.test(ua) && 'iOS') ||
    (/Mac OS X/.test(ua) && 'macOS') ||
    (/Linux/.test(ua) && 'Linux') ||
    null;
  return [browser, os].filter(Boolean).join(', ') || "Noma'lum qurilma";
};

async function handleQrScan(telegramId, token) {
  try {
    const user = await User.findOne({ telegramId });
    if (!user) {
      return bot.sendMessage(
        telegramId,
        "Siz hali ro'yxatdan o'tmagansiz. Avval /start bosib ro'yxatdan o'ting, keyin QR kodni qayta skanerlang."
      );
    }
    if (user.isBlocked) {
      return bot.sendMessage(telegramId, 'Kechirasiz, profilingiz bloklangan.');
    }
    if (!user.isVerified) {
      return bot.sendMessage(telegramId, 'Hisobingiz hali administrator tomonidan tasdiqlanmagan.');
    }

    const session = await markQrScanned(token, telegramId);
    if (!session) {
      return bot.sendMessage(
        telegramId,
        "⌛ QR kod eskirgan yoki allaqachon ishlatilgan. Saytda QR kodni yangilab, qayta skanerlang."
      );
    }

    return bot.sendMessage(
      telegramId,
      `🔐 <b>Saytga kirish so'rovi</b>\n\n` +
        `👤 Hisob: <b>${user.name}</b>\n` +
        `💻 Qurilma: ${describeDevice(session.userAgent)}\n\n` +
        `Agar QR kodni hozir o'zingiz skanerlagan bo'lsangiz — tasdiqlang.\n` +
        `⚠️ Kimdir sizdan QR kodni skanerlashni so'ragan bo'lsa — <b>rad eting</b>.`,
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              { text: '✅ Tasdiqlash', callback_data: `qr_ok_${token}` },
              { text: '❌ Rad etish', callback_data: `qr_no_${token}` },
            ],
          ],
        },
      }
    );
  } catch (error) {
    console.error('QR skanerlash xatosi:', error.message);
    bot.sendMessage(telegramId, "Xatolik yuz berdi. Qayta urinib ko'ring.").catch(() => {});
  }
}

// --- 1. START BUYRUG'I ---
const escapeHtml = (text) =>
  String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const CONTACT_KEYBOARD = {
  keyboard: [[{ text: '📱 Telefon raqamni yuborish', request_contact: true }]],
  resize_keyboard: true,
  one_time_keyboard: true,
};

const ROLE_NAMES = { student: "o'quvchi", teacher: "o'qituvchi", admin: 'admin', superadmin: 'admin' };

// Ota-ona havolasi (t.me/<bot>?start=p_KOD) orqali kelgan, botga allaqachon ulangan foydalanuvchi
async function applyParentCode(telegramId, user, code) {
  if (user.isBlocked) {
    return bot.sendMessage(telegramId, 'Kechirasiz, profilingiz bloklangan.');
  }
  if (user.role !== 'parent') {
    return bot.sendMessage(
      telegramId,
      `Bu havola ota-onalar uchun. Siz bu Telegram orqali ${ROLE_NAMES[user.role] ?? user.role} sifatida ro'yxatdan o'tgansiz.`
    );
  }
  if (!user.isVerified) {
    await parentService.savePendingCode(user._id, code);
    return bot.sendMessage(
      telegramId,
      "✅ Kod saqlandi. Hisobingiz administrator tomonidan tasdiqlanishi bilan farzandingiz avtomatik ulanadi va natijalari shu yerga keladi."
    );
  }
  try {
    const { child } = await parentService.linkByCode(user, code);
    return bot.sendMessage(
      telegramId,
      `✅ <b>${escapeHtml(child.name)}</b> hisobingizga ulandi!\n\nTest natijalari va har yakshanba haftalik hisobot shu yerga keladi.`,
      { parse_mode: 'HTML' }
    );
  } catch (error) {
    return bot.sendMessage(
      telegramId,
      `❌ ${error.message || "Farzandni ulab bo'lmadi"}. Farzandingizdan yangi QR kod so'rang.`
    );
  }
}

async function handleParentStart(telegramId, code) {
  try {
    if (!(await parentService.isActiveCode(code))) {
      return bot.sendMessage(
        telegramId,
        "Bu kod noto'g'ri yoki muddati tugagan. Farzandingizdan profilidagi yangi QR kodni so'rang."
      );
    }

    const user = await User.findOne({ telegramId });
    if (user) return applyParentCode(telegramId, user, code);

    // Hali ro'yxatdan o'tmagan — kod eslab qolinadi, telefon raqami so'raladi
    userState[telegramId] = { parentCode: code };
    return bot.sendMessage(
      telegramId,
      "Assalomu alaykum! 👨‍👩‍👧\n\nFarzandingiz natijalarini shu yerda kuzatish uchun ro'yxatdan o'ting — telefon raqamingizni yuboring:",
      { reply_markup: CONTACT_KEYBOARD }
    );
  } catch (error) {
    console.error('Ota-ona havolasi xatosi:', error.message);
    return bot.sendMessage(telegramId, "Xatolik yuz berdi. Havolani qayta oching.");
  }
}

// Ikki xil ishlatilishi bor: oddiy "/start" (ro'yxatdan o'tish/salomlashish) va
// "/start <token>" — profildan olingan Telegram-ulash havolasi bosilganda keladi.
bot.onText(/\/start(?:\s+(.+))?/, async (msg, match) => {
  const telegramId = msg.from.id;
  const linkToken = match?.[1]?.trim();

  const qrToken = parseQrStartParam(linkToken);
  if (qrToken) {
    return handleQrScan(telegramId, qrToken);
  }

  const parentCode = parentService.parseParentStartParam(linkToken);
  if (parentCode !== null) {
    return handleParentStart(telegramId, parentCode);
  }

  if (linkToken) {
    return handleTelegramLink(telegramId, msg.from.username, linkToken);
  }

  try {
    const user = await User.findOne({ telegramId });

    if (!user) {
      return bot.sendMessage(
        telegramId,
        'Xush kelibsiz! Botdan foydalanish uchun iltimos telefon raqamingizni yuboring:',
        {
          reply_markup: {
            keyboard: [[{ text: '📱 Telefon raqamni yuborish', request_contact: true }]],
            resize_keyboard: true,
            one_time_keyboard: true,
          },
        }
      );
    }

    if (!user.isVerified) {
      return bot.sendMessage(
        telegramId,
        `Xush kelibsiz, ${user.name}! Hisobingiz hali administrator tomonidan tasdiqlanmagan. Tasdiqlangandan keyin /login orqali kirishingiz mumkin bo'ladi.`
      );
    }

    await bot.sendMessage(
      telegramId,
      `Xush kelibsiz, ${user.name}! Kirish uchun /login buyrug'ini bosing.`
    );
    await offerMiniApp(telegramId, user.toObject());
  } catch (error) {
    console.error(error);
  }
});

// --- 2. TELEFON RAQAMINI QABUL QILISH ---
bot.on('contact', async (msg) => {
  const telegramId = msg.from.id;
  const phone = msg.contact.phone_number.startsWith('+')
    ? msg.contact.phone_number.slice(1)
    : msg.contact.phone_number;

  // Ota-ona havolasi orqali kelgan bo'lsa — farzand kodi
  const parentCode = userState[telegramId]?.parentCode ?? null;

  try {
    // Bazadan telefon orqali qidirish
    const existingUser = await User.findOne({ phone });

    if (existingUser) {
      // User bor — faqat telegramId va telegramUsername yangilash
      if (existingUser.isBlocked) {
        return bot.sendMessage(telegramId, 'Kechirasiz, profilingiz bloklangan.', {
          reply_markup: { remove_keyboard: true },
        });
      }

      // isVerified'ga TEGINILMAYDI — mavjud holati (tasdiqlangan/tasdiqlanmagan)
      // o'zgarishsiz qoladi, Telegram ulash orqali tasdiqlanish chetlab o'tilmasligi uchun
      await User.findByIdAndUpdate(existingUser._id, {
        telegramId,
        telegramUsername: msg.from.username || null,
        lastLogin: new Date(),
      });

      if (parentCode) {
        delete userState[telegramId];
        await bot.sendMessage(telegramId, `Xush kelibsiz, ${existingUser.name}!`, {
          reply_markup: { remove_keyboard: true },
        });
        return applyParentCode(telegramId, existingUser, parentCode);
      }

      if (!existingUser.isVerified) {
        return bot.sendMessage(
          telegramId,
          `Xush kelibsiz, <b>${existingUser.name}</b>! Hisobingiz hali administrator tomonidan tasdiqlanmagan. Tasdiqlangandan keyin /login orqali kirishingiz mumkin bo'ladi.`,
          {
            parse_mode: 'HTML',
            reply_markup: { remove_keyboard: true },
          }
        );
      }

      await bot.sendMessage(
        telegramId,
        `✅ Xush kelibsiz, <b>${existingUser.name}</b>!\n\n` +
          `Kirish uchun /login buyrug'ini bosing.`,
        {
          parse_mode: 'HTML',
          reply_markup: { remove_keyboard: true },
        }
      );
      return offerMiniApp(telegramId, existingUser.toObject());
    }

    // User yo'q — to'liq ro'yxatdan o'tkazish
    userState[telegramId] = {
      phone,
      name: msg.from.first_name,
      telegramUsername: msg.from.username || null,
      parentCode,
    };

    // Ota-ona havolasidan kelgan — rol so'ralmaydi, darhol ota-ona sifatida ro'yxatdan o'tadi
    if (parentCode) {
      userState[telegramId].role = 'parent';
      const sent = await bot.sendMessage(telegramId, "⏳ Ro'yxatdan o'tkazilmoqda...", {
        reply_markup: { remove_keyboard: true },
      });
      return registerUserToDB(telegramId, sent.message_id);
    }

    bot.sendMessage(telegramId, "Kim sifatida ro'yxatdan o'tasiz?", {
      reply_markup: {
        inline_keyboard: [
          [{ text: "O'quvchi (Student) 🎓", callback_data: 'role_student' }],
          [{ text: "O'qituvchi (Teacher) 👨‍🏫", callback_data: 'role_teacher' }],
          [{ text: 'Ota-ona (Parent) 👨‍👩‍👧', callback_data: 'role_parent' }],
        ],
        remove_keyboard: true,
      },
    });
  } catch (error) {
    console.error('Contact xatosi:', error.message);
    bot.sendMessage(telegramId, "Xatolik yuz berdi. Qayta urinib ko'ring: /start");
  }
});

// --- 3. INLINE TUGMALAR BOSILGANDA ---
bot.on('callback_query', async (query) => {
  const telegramId = query.from.id;
  const data = query.data;

  // QR orqali kirishni tasdiqlash/rad etish — registratsiya state'idan mustaqil
  const qrMatch = /^qr_(ok|no)_(.+)$/.exec(data || '');
  if (qrMatch) {
    const approve = qrMatch[1] === 'ok';
    const target = { chat_id: telegramId, message_id: query.message.message_id };
    try {
      const session = await resolveQrScan(qrMatch[2], telegramId, approve);
      if (!session) {
        await bot.editMessageText(
          "⌛ QR kod eskirgan yoki allaqachon ishlatilgan. Saytda QR kodni yangilab, qayta skanerlang.",
          target
        );
        return bot.answerCallbackQuery(query.id);
      }
      await bot.editMessageText(
        approve
          ? '✅ Kirish tasdiqlandi. Saytga qayting — u avtomatik ochiladi.'
          : '❌ Kirish rad etildi. Hisobingizga hech kim kirmadi.',
        target
      );
      return bot.answerCallbackQuery(query.id, { text: approve ? 'Tasdiqlandi ✅' : 'Rad etildi' });
    } catch (error) {
      console.error('QR tasdiqlash xatosi:', error.message);
      return bot.answerCallbackQuery(query.id, { text: "Xatolik yuz berdi, qayta urinib ko'ring" });
    }
  }

  // "Havolani yangilash" — registratsiya state'idan mustaqil, shuning uchun eng boshda tekshiriladi
  if (data === 'refresh_otp' || data === 'refresh_app_otp') {
    try {
      const user = await User.findOne({ telegramId });

      if (!user) {
        return bot.answerCallbackQuery(query.id, {
          text: "Ro'yxatdan o'tmagansiz. /start bosing.",
        });
      }
      if (user.isBlocked) {
        return bot.answerCallbackQuery(query.id, { text: 'Profilingiz bloklangan.' });
      }
      if (!user.isVerified) {
        return bot.answerCallbackQuery(query.id, {
          text: 'Hisobingiz hali tasdiqlanmagan.',
          show_alert: true,
        });
      }

      const target = { chat_id: telegramId, message_id: query.message.message_id };

      if (data === 'refresh_app_otp') {
        // Mini App/brauzer xabari — o'sha ko'rinishda, yangi havola bilan qayta chiziladi
        const { text, options } = await buildAppMessage(telegramId, user);
        await bot.editMessageText(text, { ...target, ...options });
      } else {
        const otp = await issueLoginOtp(telegramId);
        await bot.editMessageText(otpMessageText(otp), {
          ...target,
          parse_mode: 'HTML',
          reply_markup: buildOtpKeyboard(otp),
        });
      }
      bot.answerCallbackQuery(query.id, { text: 'Havola yangilandi ✅' });
    } catch (error) {
      console.error('OTP yangilash xatosi:', error.message);
      bot.answerCallbackQuery(query.id, { text: "Xatolik yuz berdi, qayta urinib ko'ring" });
    }
    return;
  }

  // Ochiq savolni botda tekshirishni boshlash — registratsiya state'idan mustaqil
  // (bildirishnoma tugmasidan yoki /tekshir ro'yxatidan kelishi mumkin, ikkalasida
  // ham oldindan userState mavjud bo'lishi shart emas)
  if (data.startsWith('startreview_')) {
    const attemptId = data.slice('startreview_'.length);
    bot.answerCallbackQuery(query.id);
    return startReviewFlow(telegramId, attemptId);
  }

  // Ochiq savolga ball qo'yish — faqat startReviewFlow orqali boshlangan sessiyada ishlaydi
  if (data.startsWith('setpoints_')) {
    const flow = userState[telegramId]?.reviewFlow;

    if (!flow) {
      return bot.answerCallbackQuery(query.id, {
        text: "Bu tekshirish sessiyasi tugagan. /tekshir bilan qayta boshlang.",
      });
    }

    const points = Number(data.slice('setpoints_'.length));
    const question = flow.questions[flow.currentIndex];

    flow.reviewedAnswers.push({
      questionId: question.questionId,
      pointsEarned: points,
      isCorrect: points >= question.maxPoints,
    });
    flow.currentIndex += 1;

    bot.answerCallbackQuery(query.id, { text: `${points} ball qo'yildi ✅` });
    return advanceReviewFlow(telegramId);
  }

  // Agar foydalanuvchi state-da bo'lmasa, qayta /start qilishini so'raymiz
  if (!userState[telegramId]) {
    bot.answerCallbackQuery(query.id, { text: 'Sessiya muddati tugadi. Iltimos, /start bosing.' });
    return bot.sendMessage(telegramId, 'Iltimos, qaytadan boshlang: /start');
  }

  // A. Rol: O'qituvchi tanlasa
  if (data === 'role_teacher') {
    userState[telegramId].role = 'teacher';
    await registerUserToDB(telegramId, query.message.message_id);
    bot.answerCallbackQuery(query.id);
  }

  // A2. Rol: Ota-ona tanlasa — sinf kerak emas, darhol ro'yxatdan o'tadi
  if (data === 'role_parent') {
    userState[telegramId].role = 'parent';
    await registerUserToDB(telegramId, query.message.message_id);
    bot.answerCallbackQuery(query.id);
  }

  // B. Rol: O'quvchi tanlasa -> Sinf raqamini so'rash
  if (data === 'role_student') {
    userState[telegramId].role = 'student';

    const gradeButtons = [];
    for (let i = 1; i <= 11; i++) {
      gradeButtons.push({ text: `${i}-sinf`, callback_data: `gNum_${i}` });
    }

    // Tugmalarni 3 tadan qilib chiroyli qatorlash
    const chunkedGrades = [];
    while (gradeButtons.length) chunkedGrades.push(gradeButtons.splice(0, 3));

    bot.editMessageText('Sinfingiz raqamini tanlang:', {
      chat_id: telegramId,
      message_id: query.message.message_id,
      reply_markup: { inline_keyboard: chunkedGrades },
    });
    bot.answerCallbackQuery(query.id);
  }

  // C. Sinf raqami tanlanganda -> Sinf harfini so'rash
  if (data.startsWith('gNum_')) {
    userState[telegramId].gradeNumber = parseInt(data.split('_')[1], 10);

    const letters = ['A', 'B', 'V', 'C', 'D', 'E', 'F'];
    const letterButtons = letters.map((l) => ({ text: l, callback_data: `gLet_${l}` }));

    bot.editMessageText('Sinfingiz harfini tanlang:', {
      chat_id: telegramId,
      message_id: query.message.message_id,
      reply_markup: { inline_keyboard: [letterButtons] },
    });
    bot.answerCallbackQuery(query.id);
  }

  // D. Sinf harfi tanlanganda -> Yakuniy bazaga yozish
  if (data.startsWith('gLet_')) {
    userState[telegramId].gradeLetter = data.split('_')[1];
    await registerUserToDB(telegramId, query.message.message_id);
    bot.answerCallbackQuery(query.id);
  }
});

// --- 4. BAZAGA SAQLASH FUNKSIYASI ---
async function registerUserToDB(telegramId, messageId) {
  const state = userState[telegramId];

  try {
    // Telefon orqali bazadan qidirish
    const user = await User.findOne({ phone: state.phone });

    const updateData = {
      name: state.name,
      telegramId: telegramId, // state.telegramId emas, funksiya argumentidagi telegramId
      telegramUsername: state.telegramUsername,
      role: state.role,
      // isVerified ataylab berilmaydi — schema default'i (false) qoladi, admin/superadmin
      // PATCH /users/:id/verify orqali tasdiqlamaguncha /login ishlamaydi
    };

    // Agar student bo'lsa, grade ma'lumotlarini qo'shamiz
    if (state.role === 'student') {
      updateData.grade = {
        number: state.gradeNumber,
        letter: state.gradeLetter,
      };
    } else {
      // Agar o'qituvchi bo'lsa, grade ni null qilish yoki o'chirish (ixtiyoriy)
      updateData.grade = { number: null, letter: null };
    }

    let newUser;
    if (!user) {
      // Yangi foydalanuvchi yaratish (phone ham qo'shiladi)
      newUser = await User.create({
        ...updateData,
        phone: state.phone,
        pendingParentCode: state.role === 'parent' ? state.parentCode ?? null : null,
      });
      await logActivity({ userId: newUser._id, type: 'register', meta: { via: 'telegram_bot' } });

      // Web orqali ro'yxatdan o'tishdagi kabi — admin/superadmin'larga tasdiqlash
      // kerakligi haqida bildirishnoma yuboriladi (auth.service.js register() bilan bir xil)
      const admins = await User.find({ role: { $in: ['admin', 'superadmin'] } }).select('_id');
      await Promise.all(
        admins.map((admin) =>
          notificationService.createNotification({
            userId: admin._id,
            type: 'system',
            title: 'Yangi foydalanuvchi tasdiqlashni kutmoqda',
            message: `${newUser.name} (${newUser.phone}, ${newUser.role}) Telegram bot orqali ro'yxatdan o'tdi va tasdiqlanishini kutmoqda`,
            meta: { userId: newUser._id },
            url: frontendLinks.adminPendingUsers(),
            buttonText: "👤 Ko'rib chiqish",
          })
        )
      );
    } else {
      // Mavjud foydalanuvchini yangilash
      newUser = await User.findByIdAndUpdate(
        user._id,
        { telegramId: telegramId, telegramUsername: state.telegramUsername },
        { returnDocument: 'after', runValidators: true } // validatorlarni ham ishlatish
      );
    }

    await bot.editMessageText(
      `Muvaffaqiyatli ro'yxatdan o'tdingiz! 🎉\n\n` +
        `Ism: <b>${newUser.name}</b>\n` +
        `Rol: <b>${newUser.role}</b>\n` +
        (newUser.role === 'student' && newUser.grade?.number
          ? `Sinf: <b>${newUser.grade.number}-${newUser.grade.letter}</b>\n`
          : '') +
        (newUser.role === 'parent'
          ? state.parentCode
            ? `👨‍👩‍👧 Hisobingiz tasdiqlanishi bilan farzandingiz avtomatik ulanadi — test natijalari va haftalik hisobot shu yerga keladi.\n`
            : `👨‍👩‍👧 Farzandingiz natijalari va haftalik hisobot shu yerga keladi. Tasdiqlangach saytga kirib, farzandingiz profilidagi 6 belgili kod bilan uni ulang.\n`
          : '') +
        (newUser.isVerified
          ? `Kirish uchun: /login buyrug'ini bosing.`
          : `⏳ Hisobingiz administrator tomonidan tasdiqlanishini kutmoqda. Tasdiqlangandan keyin /login orqali kirishingiz mumkin bo'ladi.`),
      {
        chat_id: telegramId,
        message_id: messageId,
        parse_mode: 'HTML',
      }
    );

    delete userState[telegramId];
  } catch (error) {
    console.error('Registratsiya xatosi:', error.message);
    bot
      .sendMessage(
        telegramId,
        "Xatolik yuz berdi. Ehtimol, bu raqam yoki ID banddir. Qayta urinib ko'ring: /start"
      )
      .catch(() => {});
    delete userState[telegramId];
  }
}

// --- 5. LOGIN (OTP GENERATSIYASI) ---
bot.onText(/\/login/, async (msg) => {
  const telegramId = msg.from.id;

  try {
    const user = await User.findOne({ telegramId });

    if (!user) {
      return bot.sendMessage(
        telegramId,
        "Siz hali ro'yxatdan o'tmadingiz. Iltimos, /start bosing."
      );
    }

    if (user.isBlocked) {
      return bot.sendMessage(telegramId, 'Kechirasiz, profilingiz bloklangan.');
    }

    if (!user.isVerified) {
      return bot.sendMessage(
        telegramId,
        'Hisobingiz hali administrator tomonidan tasdiqlanmagan. Tasdiqlangandan keyin qayta urinib ko\'ring.'
      );
    }

    const otp = await issueLoginOtp(telegramId);

    bot.sendMessage(telegramId, otpMessageText(otp), {
      parse_mode: 'HTML',
      reply_markup: buildOtpKeyboard(otp),
    });
  } catch (error) {
    bot.sendMessage(telegramId, "Xatolik yuz berdi. Qayta urinib ko'ring.");
  }
});

// --- 6. OCHIQ SAVOLLARNI BOTDA TEKSHIRISH ---
// Ba'zi o'qituvchilar uchun saytga kirishdan ko'ra botda javob berish qulayroq —
// shuning uchun /tekshir buyrug'i (yoki "🤖 Botda tekshirish" tugmasi) orqali
// ochiq savolli urinishlarni to'g'ridan-to'g'ri shu yerda baholash mumkin.

// Bitta savol uchun ball tanlash tugmalari — max 10 ball bo'lsa har biri alohida
// tugma, undan ko'p bo'lsa 0/25%/50%/75%/100% oralig'ida taklif qilinadi
function pointsKeyboard(maxPoints) {
  const values =
    maxPoints <= 10
      ? Array.from({ length: maxPoints + 1 }, (_, i) => i)
      : [0, Math.round(maxPoints * 0.25), Math.round(maxPoints * 0.5), Math.round(maxPoints * 0.75), maxPoints];

  const row = [...new Set(values)].map((v) => ({ text: `${v}`, callback_data: `setpoints_${v}` }));
  return [row];
}

async function sendCurrentReviewQuestion(telegramId) {
  const flow = userState[telegramId]?.reviewFlow;
  if (!flow) return;

  const q = flow.questions[flow.currentIndex];
  const text =
    `📚 <b>${flow.quizTitle}</b> — ${flow.studentName}\n` +
    `❓ Savol ${flow.currentIndex + 1}/${flow.questions.length}:\n${q.text}\n\n` +
    `✍️ Javobi: <i>${q.givenAnswer || "(bo'sh qoldirilgan)"}</i>\n\n` +
    `Necha ball qo'yasiz? (maksimal: ${q.maxPoints})`;

  bot.sendMessage(telegramId, text, {
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: pointsKeyboard(q.maxPoints) },
  });
}

// Joriy savol baholangach — keyingisiga o'tadi yoki, agar oxirgisi bo'lsa,
// reviewOpenEnded orqali yakuniy natijani saqlaydi (diamond/bildirishnoma
// mavjud servis logikasi orqali avtomatik ishlaydi — bu yerda takrorlanmaydi)
async function advanceReviewFlow(telegramId) {
  const flow = userState[telegramId]?.reviewFlow;
  if (!flow) return;

  if (flow.currentIndex < flow.questions.length) {
    return sendCurrentReviewQuestion(telegramId);
  }

  try {
    const teacher = await User.findOne({ telegramId });
    const attempt = await quizAttemptService.reviewOpenEnded(
      flow.attemptId,
      teacher._id,
      flow.reviewedAnswers,
      // Servis o'qituvchiga Telegram nusxasini yubormaydi — natijani shu yerda
      // /tekshir eslatmasi bilan bitta xabarda yuboramiz (ikki marta kelmasligi uchun)
      { fromBot: true }
    );

    // Saytda baholanganda keladigan "📥 Yangi natija" xabari bilan bir xil matn
    const student = await User.findById(attempt.student).select('name grade');
    const message = quizAttemptService.formatTeacherResultMessage({
      student,
      quizTitle: attempt.quiz.title,
      correctCount: attempt.answers.filter((a) => a.isCorrect).length,
      totalQuestions: attempt.answers.length,
      scorePercent: attempt.scorePercent,
      passed: attempt.passed,
    });

    await bot.sendMessage(
      telegramId,
      // parse_mode yo'q — o'quvchi ismi/test nomidagi "<", "&" xabarni buzmasligi uchun
      `${quizAttemptService.TEACHER_RESULT_TITLE}\n${message}\n\n` +
        `O'quvchiga natija yuborildi. Boshqa tekshiriladigan ishlar: /tekshir`
    );
  } catch (error) {
    console.error('Botda review yakunlash xatosi:', error.message);
    bot.sendMessage(
      telegramId,
      "Baholashni saqlashda xatolik yuz berdi. Iltimos, saytda qayta urinib ko'ring."
    );
  } finally {
    delete userState[telegramId];
  }
}

// Bildirishnoma tugmasidan yoki /tekshir ro'yxatidan bitta urinishni tanlaganda chaqiriladi
async function startReviewFlow(telegramId, attemptId) {
  try {
    const teacher = await User.findOne({ telegramId });
    if (!teacher || teacher.role !== 'teacher') {
      return bot.sendMessage(telegramId, "Bu imkoniyat faqat o'qituvchilar uchun.");
    }

    const attempt = await QuizAttempt.findById(attemptId)
      .populate('student', 'name')
      .populate('answers.question', 'text type points')
      .populate('quiz', 'title createdBy');

    if (!attempt) {
      return bot.sendMessage(telegramId, "Bu urinish topilmadi.");
    }
    if (attempt.quiz.createdBy.toString() !== teacher._id.toString()) {
      return bot.sendMessage(telegramId, "Siz bu urinishni tekshira olmaysiz.");
    }
    if (attempt.status !== 'submitted') {
      return bot.sendMessage(telegramId, "Bu urinish allaqachon baholab bo'lingan.");
    }

    const openEnded = attempt.answers.filter((a) => a.question?.type === 'open_ended');
    if (openEnded.length === 0) {
      return bot.sendMessage(telegramId, "Bu urinishda ochiq (qo'lda baholanadigan) savol yo'q.");
    }

    userState[telegramId] = {
      reviewFlow: {
        attemptId: attempt._id.toString(),
        studentName: attempt.student?.name ?? 'Talaba',
        quizTitle: attempt.quiz.title,
        questions: openEnded.map((a) => ({
          questionId: a.question._id.toString(),
          text: a.question.text,
          givenAnswer: a.givenAnswer,
          maxPoints: a.question.points,
        })),
        currentIndex: 0,
        reviewedAnswers: [],
      },
    };

    await sendCurrentReviewQuestion(telegramId);
  } catch (error) {
    console.error('startReviewFlow xatosi:', error.message);
    bot.sendMessage(telegramId, "Xatolik yuz berdi. Qayta urinib ko'ring.").catch(() => {});
  }
}

// /tekshir — o'qituvchining hali tekshirilmagan (ochiq savolli, status='submitted')
// barcha urinishlarini ro'yxat qilib, har biri uchun boshlash tugmasini beradi
bot.onText(/\/tekshir/, async (msg) => {
  const telegramId = msg.from.id;

  try {
    const teacher = await User.findOne({ telegramId });
    if (!teacher || teacher.role !== 'teacher') {
      return bot.sendMessage(telegramId, "Bu buyruq faqat o'qituvchilar uchun.");
    }

    const quizzes = await Quiz.find({ createdBy: teacher._id }).select('_id title');
    const quizTitleById = Object.fromEntries(quizzes.map((q) => [q._id.toString(), q.title]));

    const attempts = await QuizAttempt.find({
      quiz: { $in: quizzes.map((q) => q._id) },
      status: 'submitted',
    })
      .populate('student', 'name')
      .sort({ submittedAt: 1 })
      .limit(10);

    if (attempts.length === 0) {
      return bot.sendMessage(telegramId, "Hozircha tekshirilishi kerak bo'lgan ochiq savol yo'q. 🎉");
    }

    const buttons = attempts.map((a) => [
      {
        text: `📚 ${quizTitleById[a.quiz.toString()] ?? 'Test'} — ${a.student?.name ?? 'Talaba'}`,
        callback_data: `startreview_${a._id}`,
      },
    ]);

    bot.sendMessage(
      telegramId,
      `📝 Tekshirilishi kerak bo'lgan ${attempts.length} ta urinish bor. Birini tanlang:`,
      { reply_markup: { inline_keyboard: buttons } }
    );
  } catch (error) {
    console.error('/tekshir xatosi:', error.message);
    bot.sendMessage(telegramId, "Xatolik yuz berdi. Qayta urinib ko'ring.");
  }
});

// --- 7. MINI APP ---
// /app — o'qituvchi/admin uchun Telegram Mini App'ni ochish tugmasi (menyu tugmasini ham tiklaydi)
bot.onText(/^\/app(?:@\w+)?$/, async (msg) => {
  const telegramId = msg.from.id;

  try {
    const user = await User.findOne({ telegramId });
    if (!user) {
      return bot.sendMessage(telegramId, "Siz hali ro'yxatdan o'tmadingiz. Iltimos, /start bosing.");
    }

    syncMiniAppMenu(user);

    if (user.isBlocked) {
      return bot.sendMessage(telegramId, 'Kechirasiz, profilingiz bloklangan.');
    }

    if (!user.isVerified) {
      return bot.sendMessage(telegramId, 'Hisobingiz hali administrator tomonidan tasdiqlanmagan.');
    }

    // O'qituvchi/admin — Mini App + brauzer; qolganlar (masalan o'quvchi) — faqat brauzer.
    // Ikkalasida ham tg_code'li login havolasi bo'ladi.
    const { text, options } = await buildAppMessage(telegramId, user);
    return bot.sendMessage(telegramId, text, options);
  } catch (error) {
    console.error('/app xatosi:', error.message);
    bot.sendMessage(telegramId, "Xatolik yuz berdi. Qayta urinib ko'ring.").catch(() => {});
  }
});

// /backup — DB zaxirasini darhol olish (faqat DB_BACKUP_TELEGRAM_CHAT_ID chatidan)
require('./backupCommand').registerBackupCommand(bot);

module.exports = bot;
