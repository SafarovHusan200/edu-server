// src/modules/payment/payment.service.js
// Biznes logika: DB bilan ishlash + multicard.service orqali Multicard API'ga murojaat

const crypto = require('crypto');
const Payment = require('./payment.model');
const Course = require('../courses/course.model');
const Enrollment = require('../enrollment/enrollment.model');
const User = require('../users/user.model');
const PromoCode = require('../promocodes/promocode.model');
const promocodeService = require('../promocodes/promocode.service');
const notificationService = require('../notifications/notification.service');
const multicardService = require('./multicard.service');
const ApiError = require('../../utils/ApiError');
const { PREMIUM_PLANS } = require('../../config/pricing');
const { getPagination, buildMeta } = require('../../utils/paginate');
const { frontendLinks } = require('../../config/frontendLinks');
const { logActivity } = require('../user-activity/userActivity.service');
const { DRAFT_REUSE_MINUTES, DRAFT_EXPIRE_MINUTES, DRAFT_CLEANUP_BATCH } = require('../../config/payment');

const MIN_WALLET_TOPUP = 1000; // tiyin
const MULTICARD_MIN_AMOUNT = 10000; // tiyin (100 so'm) — Multicard'ning o'zi talab qiladigan minimal summa

// Bildirishnomalarda summani tiyindan so'mga, minglik ajratgich bilan ko'rsatish uchun
const formatSom = (tiyin) => Math.round(tiyin / 100).toLocaleString('uz-UZ');

// Bildirishnomalarda muddatni "27.08.2026" ko'rinishida, Toshkent vaqti bo'yicha ko'rsatish uchun
const formatSomDate = (date) =>
  date.toLocaleDateString('uz-UZ', { timeZone: 'Asia/Tashkent', day: '2-digit', month: '2-digit', year: 'numeric' });

// ─────────────────────────────────────────
// TO'LOV YARATISH
// ─────────────────────────────────────────
const createPayment = async ({
  userId,
  purpose = 'wallet',
  courseId,
  amount,
  promoCode,
  returnUrl,
  ofd,
  plan,
  useBalance,
}) => {
  if (useBalance && purpose === 'wallet') {
    throw new ApiError(400, "Hamyonni hamyonning o'zidan to'ldirib bo'lmaydi");
  }

  let finalAmount = amount;
  let course = null;

  if (purpose === 'course') {
    if (!courseId) throw new ApiError(400, "purpose='course' uchun courseId kiritilishi shart");

    course = await Course.findById(courseId);
    if (!course || !course.isPublished) throw new ApiError(404, 'Kurs topilmadi');
    if (course.price <= 0) throw new ApiError(400, 'Bu kurs bepul — to\'lov shart emas');

    const existingEnrollment = await Enrollment.findOne({ student: userId, course: courseId });
    if (existingEnrollment && existingEnrollment.status !== 'cancelled') {
      throw new ApiError(400, 'Siz bu kursga allaqachon yozilgansiz');
    }

    // Summani clientdan emas, serverdagi kurs narxidan olamiz — bo'lmasa client
    // to'lov summasini o'zgartirib yuborishi mumkin edi.
    finalAmount = course.price;
  } else if (purpose === 'premium') {
    // Diqqat: allaqachon premium bo'lgan userga ham to'lov ruxsat etiladi — bu holda
    // muddat cho'zib (uzaytirib) beriladi (grantPaymentOutcome'da hisoblanadi),
    // bloklab qo'yilmaydi — chunki muddati tugashidan oldin qayta sotib olish normal holat.
    const plan_ = PREMIUM_PLANS[plan];
    if (!plan_) {
      throw new ApiError(
        400,
        `Noto'g'ri reja. Mavjud rejalar: ${Object.keys(PREMIUM_PLANS).join(', ')}`
      );
    }

    finalAmount = plan_.price;
  } else if (purpose === 'donation') {
    if (!amount || amount < MIN_WALLET_TOPUP) {
      throw new ApiError(400, `Xayriya summasi kamida ${MIN_WALLET_TOPUP} tiyin bo'lishi kerak`);
    }
  } else {
    if (!amount || amount < MIN_WALLET_TOPUP) {
      throw new ApiError(400, `Hisobni to'ldirish summasi kamida ${MIN_WALLET_TOPUP} tiyin bo'lishi kerak`);
    }
  }

  let promoCodeDoc = null;
  let discountPercent = null;

  if (promoCode) {
    // Promokod faqat premium yoki kurs sotib olishda amal qiladi (wallet/donation
    // uchun emas) — boshqa purpose bilan yuborilsa aniq xato qaytariladi
    // (jimgina e'tiborsiz qoldirilmaydi)
    if (!['premium', 'course'].includes(purpose)) {
      throw new ApiError(400, "Promokod faqat premium yoki kurs sotib olishda ishlatiladi");
    }

    // Chegirma foizi ham serverda, promo koddan olinadi — client foizni o'zi yubormaydi
    promoCodeDoc = await promocodeService.validatePromoCode(promoCode);
    discountPercent = promoCodeDoc.discountPercent;
    finalAmount = Math.round(finalAmount * (1 - discountPercent / 100));
  }

  // Har bir to'lov uchun o'ziga xos invoiceId generatsiya qilamiz
  const invoiceId = `ord_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

  // 100% chegirmali promokod summani 0 ga tushirib qo'yishi mumkin — bunda Multicard'ga
  // umuman chiqilmaydi (invoys ochish o'zi xato beradi) va balansdan ham hech narsa
  // yechilmaydi, to'lov useBalance=true dagi kabi darhol muvaffaqiyatli deb belgilanadi
  if (finalAmount === 0) {
    const payment = await Payment.create({
      user: userId,
      invoiceId,
      method: 'balance',
      amount: 0,
      purpose,
      plan: purpose === 'premium' ? plan : null,
      course: course?._id ?? null,
      promoCode: promoCodeDoc?._id ?? null,
      discountPercent,
      status: 'success',
      paymentTime: new Date(),
    });

    await grantPaymentOutcome(payment);

    return { payment, checkoutUrl: null, paidWithBalance: true };
  }

  // Balansdan to'lash — Multicard'ga umuman chiqilmaydi, natija shu zahoti beriladi
  if (useBalance) {
    // Atomik: balans yetarli bo'lgan hujjatnigina yangilaydi (bir vaqtda kelgan
    // ikkita so'rov balansni ikki marta yechib qo'ymasligi uchun — redeemReward'dagi
    // bilan bir xil naqsh)
    const updatedUser = await User.findOneAndUpdate(
      { _id: userId, balance: { $gte: finalAmount } },
      { $inc: { balance: -finalAmount } },
      { returnDocument: 'after' }
    );

    if (!updatedUser) {
      throw new ApiError(400, "Balansingizda mablag' yetarli emas");
    }

    const payment = await Payment.create({
      user: userId,
      invoiceId,
      method: 'balance',
      amount: finalAmount,
      purpose,
      plan: purpose === 'premium' ? plan : null,
      course: course?._id ?? null,
      promoCode: promoCodeDoc?._id ?? null,
      discountPercent,
      status: 'success',
      paymentTime: new Date(),
    });

    await grantPaymentOutcome(payment);

    return { payment, checkoutUrl: null, paidWithBalance: true };
  }

  // Multicard'ning o'zi bu summadan kichik invoys ochmaydi (masalan arzon kursga
  // 99% chegirma qo'llanganda) — bu holatni oldindan aniq xabar bilan rad etamiz,
  // Multicard'dan tushunarsiz 502 qaytishining oldini olamiz
  if (finalAmount < MULTICARD_MIN_AMOUNT) {
    throw new ApiError(
      400,
      `To'lov summasi juda kichik — to'lov tizimi kamida ${MULTICARD_MIN_AMOUNT / 100} so'm talab qiladi`
    );
  }

  // Foydalanuvchi aynan shu to'lovni yaqinda boshlab, to'lamasdan qaytib kelgan bo'lsa
  // ("To'lash"ni qayta-qayta bosish) — yangi invoys ochmaymiz, eski draftni qaytaramiz.
  // Shu bilan bir xil to'lov uchun o'nlab draft yozuvlar paydo bo'lishining oldi olinadi.
  const reusable = await Payment.findOne({
    user: userId,
    method: 'multicard',
    status: 'draft',
    purpose,
    amount: finalAmount,
    plan: purpose === 'premium' ? plan : null,
    course: course?._id ?? null,
    promoCode: promoCodeDoc?._id ?? null,
    returnUrl: returnUrl ?? null,
    checkoutUrl: { $ne: null },
    createdAt: { $gte: new Date(Date.now() - DRAFT_REUSE_MINUTES * 60 * 1000) },
  }).sort({ createdAt: -1 });

  if (reusable) {
    return { payment: reusable, checkoutUrl: reusable.checkoutUrl, paidWithBalance: false };
  }

  const invoice = await multicardService.createInvoice({
    amount: finalAmount,
    invoiceId,
    callbackUrl: process.env.MULTICARD_CALLBACK_URL,
    returnUrl,
    ofd,
  });

  const payment = await Payment.create({
    user: userId,
    invoiceId,
    multicardUuid: invoice.uuid,
    amount: finalAmount,
    purpose,
    plan: purpose === 'premium' ? plan : null,
    course: course?._id ?? null,
    promoCode: promoCodeDoc?._id ?? null,
    discountPercent,
    status: 'draft',
    checkoutUrl: invoice.checkoutUrl ?? null,
    returnUrl: returnUrl ?? null,
  });

  return { payment, checkoutUrl: invoice.checkoutUrl, paidWithBalance: false };
};

// ─────────────────────────────────────────
// CALLBACK SIGN TEKSHIRISH
// Multicard hujjatiga ko'ra: md5(store_id + invoice_id + amount + secret)
// ─────────────────────────────────────────
const isSignValid = ({ invoiceId, amount, sign }) => {
  const raw = `${process.env.MULTICARD_STORE_ID}${invoiceId}${amount}${process.env.MULTICARD_SECRET}`;
  const expectedSign = crypto.createHash('md5').update(raw).digest('hex');
  return expectedSign === sign;
};

// To'lov muvaffaqiyatli bo'lganda maqsadiga qarab natija yaratadi (idempotent)
const grantPaymentOutcome = async (payment) => {
  if (payment.purpose === 'course' && payment.course) {
    const [existing, course] = await Promise.all([
      Enrollment.findOne({ student: payment.user, course: payment.course }),
      Course.findById(payment.course).select('title teacher').populate('teacher', 'name'),
    ]);

    if (!existing || existing.status === 'cancelled') {
      await (existing
        ? Enrollment.findByIdAndUpdate(existing._id, {
            status: 'active',
            paymentRef: payment._id,
            enrolledAt: new Date(),
          })
        : Enrollment.create({
            student: payment.user,
            course: payment.course,
            paymentRef: payment._id,
          }));
    }

    await notificationService.createNotification({
      userId: payment.user,
      type: 'payment',
      title: "✅ To'lov muvaffaqiyatli!",
      message: `📚 Kurs: "${course?.title ?? '—'}"\n👨‍🏫 O'qituvchi: ${course?.teacher?.name ?? '—'}\n💳 To'langan summa: ${formatSom(payment.amount)} so'm\n🎓 Siz ushbu kursga muvaffaqiyatli yozildingiz!`,
      meta: { paymentId: payment._id, courseId: payment.course },
      url: frontendLinks.course(payment.course),
      buttonText: '📖 Kursni boshlash',
    });
  } else if (payment.purpose === 'premium') {
    const user = await User.findById(payment.user).select('tarif premiumExpiresAt role');
    const plan = PREMIUM_PLANS[payment.plan];
    const daysToAdd = plan?.days ?? 30; // amalda payment.plan har doim to'g'ri saqlangan bo'ladi

    // Hali muddati tugamagan premium bo'lsa — qolgan muddat ustiga QO'SHILADI (uzaytiriladi),
    // aks holda (birinchi marta yoki muddati o'tgan) bugundan boshlab hisoblanadi.
    // Kun (setDate) bilan qo'shiladi — oy uzunligi turlicha (28/30/31) bo'lgani uchun
    // setMonth() aniq bo'lmagan natija berishi mumkin edi.
    const now = new Date();
    const baseDate =
      user.tarif === 'premium' && user.premiumExpiresAt && user.premiumExpiresAt > now
        ? user.premiumExpiresAt
        : now;

    const newExpiry = new Date(baseDate);
    newExpiry.setDate(newExpiry.getDate() + daysToAdd);

    await User.findByIdAndUpdate(payment.user, { tarif: 'premium', premiumExpiresAt: newExpiry });
    // To'lov — foydalanuvchining o'z amali, shuning uchun actor null. Muddat uzaytirilsa
    // ham (premium → premium) yoziladi: expiresAt o'zgaradi
    const wasActivePremium = baseDate !== now;
    await logActivity({
      userId: payment.user,
      type: 'tarif_changed',
      meta: {
        from: wasActivePremium ? 'premium' : 'standart',
        to: 'premium',
        expiresAt: newExpiry,
        paymentId: payment._id,
      },
    });

    // Rolga qarab imkoniyatlar ro'yxati farqlanadi — student diamond/spin/sovg'a
    // foydasini ko'radi, teacher esa faqat urinishlar sonini ko'paytira olishini
    // ko'radi (diamond multiplikatori — 1.5x — HAR DOIM shu testni YECHAYOTGAN
    // studentning O'Z tarifiga bog'liq, o'qituvchining tarifiga emas — shuning
    // uchun bu yerda diamond haqida va'da berilmaydi, chalg'itmaslik uchun)
    const benefits =
      user.role === 'teacher'
        ? [
            "📝 Testlaringizda o'quvchilarga ko'proq urinish (1 martadan ko'p) taklif qila olasiz — bu barcha testlaringizga darhol qo'llanadi",
          ]
        : [
            "💎 Testlar va darslarda 1.5x ko'proq diamond",
            '🎰 Kunlik barabonni kuniga 3 martagacha aylantirish',
            "🎁 Faqat Premium uchun mo'ljallangan maxsus sovg'alar",
          ];

    await notificationService.createNotification({
      userId: payment.user,
      type: 'payment',
      title: "🎉 Tabriklaymiz! Siz endi Premium egasisiz!",
      message:
        `💳 To'langan summa: ${formatSom(payment.amount)} so'm\n` +
        `📅 Amal qilish muddati: ${formatSomDate(newExpiry)} gacha\n\n` +
        `⭐ Sizga ochilgan imkoniyatlar:\n${benefits.join('\n')}\n\n` +
        `Siz endi platformamizdagi eng imtiyozli foydalanuvchilardan birisiz — buning uchun faxrlanishga haqlisiz! 🏆`,
      meta: { paymentId: payment._id, premiumExpiresAt: newExpiry },
      url: frontendLinks.premium(),
      buttonText: '⭐ Premium sahifasi',
    });
  } else if (payment.purpose === 'donation') {
    // Xayriya — foydalanuvchiga hech narsa berilmaydi, faqat rahmat xabari yuboriladi
    await notificationService.createNotification({
      userId: payment.user,
      type: 'payment',
      title: '❤️ Xayriya uchun rahmat!',
      message: `💳 Xayriya summasi: ${formatSom(payment.amount)} so'm\n🙏 Sizning hissangiz biz uchun juda muhim!`,
      meta: { paymentId: payment._id, amount: payment.amount },
    });
  } else {
    await User.findByIdAndUpdate(payment.user, { $inc: { balance: payment.amount } });

    await notificationService.createNotification({
      userId: payment.user,
      type: 'payment',
      title: "💰 Hisobingiz to'ldirildi",
      message: `💳 To'ldirilgan summa: ${formatSom(payment.amount)} so'm\n✅ Balansingizga muvaffaqiyatli qo'shildi`,
      meta: { paymentId: payment._id, amount: payment.amount },
      url: frontendLinks.wallet(),
      buttonText: '💰 Hamyonni ko\'rish',
    });
  }

  // Draft/muvaffaqiyatsiz to'lovlar promokodni "sarflab" qo'ymasligi uchun
  // usedCount faqat shu yerda, muvaffaqiyatli natija berilgandan keyin oshiriladi
  if (payment.promoCode) {
    await PromoCode.findByIdAndUpdate(payment.promoCode, { $inc: { usedCount: 1 } });
  }
};

// ─────────────────────────────────────────
// HOLATNI SAQLASH VA NATIJA BERISH — callback'dan ham, pastdagi reconciliation
// (Multicard'dan faol so'rash)dan ham chaqiriladi. Ikkalasi deyarli bir vaqtda
// kelib qolishi mumkin (masalan foydalanuvchi status sahifasini yangilagan zahoti
// callback ham kelsa) — shuning uchun oddiy "o'qish → tekshirish → yozish" emas,
// ATOMIK findOneAndUpdate ishlatiladi: status='success'ga o'tish faqat bitta
// so'rov uchun "yutib olinadi", shu bilan balans/premium/enrollment ikki marta
// berilib ketishining oldi olinadi (poyga holati — race condition himoyasi).
// ─────────────────────────────────────────
const applyStatusUpdate = async (payment, { uuid, status, receiptUrl, cardPan, paymentTime }) => {
  const update = {
    multicardUuid: uuid ?? payment.multicardUuid,
    status,
    callbackReceivedAt: new Date(),
  };

  if (status === 'success') {
    update.receiptUrl = receiptUrl ?? payment.receiptUrl;
    update.cardPan = cardPan ?? payment.cardPan;
    update.paymentTime = paymentTime ? new Date(paymentTime) : new Date();
  }

  // status hali 'success' bo'lmagan hujjatnigina yangilaydi — agar parallel so'rov
  // ulgurib "success" qilib bo'lgan bo'lsa, bu yerda 0 ta hujjat topiladi (updated=null)
  // va grantPaymentOutcome QAYTA chaqirilmaydi.
  const updated = await Payment.findOneAndUpdate(
    { _id: payment._id, status: { $ne: 'success' } },
    update,
    { returnDocument: 'after' }
  );

  if (!updated) {
    // Boshqa so'rov (yoki shu holatning o'zi) allaqachon 'success' qilib ulgurgan —
    // eng so'nggi holatni qaytaramiz, qayta ishlov bermaymiz
    return Payment.findById(payment._id);
  }

  if (status === 'success') {
    await grantPaymentOutcome(updated);
  }

  return updated;
};

// ─────────────────────────────────────────
// CALLBACK'NI QAYTA ISHLASH — Multicard "push" qiladi, imzo tekshiriladi
// ─────────────────────────────────────────
const applyCallback = async ({
  invoiceId,
  uuid,
  amount,
  status,
  receiptUrl,
  cardPan,
  paymentTime,
  sign,
}) => {
  if (!isSignValid({ invoiceId, amount, sign })) {
    throw new ApiError(400, "Sign noto'g'ri — callback ishonchsiz");
  }

  const payment = await Payment.findOne({ invoiceId });
  if (!payment) {
    throw new ApiError(404, "Bunday invoiceId bilan to'lov topilmadi");
  }

  return applyStatusUpdate(payment, {
    uuid,
    status,
    receiptUrl,
    cardPan,
    paymentTime,
  });
};

// ─────────────────────────────────────────
// TO'LOV HOLATINI OLISH (frontend uchun)
// Reconciliation: callback (webhook) yo'qolgan/kelmagan bo'lishi mumkin — shu
// sababli, agar to'lov hali 'success' bo'lmasa, Multicard'ning o'zidan ("pull",
// bizning autentifikatsiya qilingan so'rovimiz — sign tekshiruvi shart emas)
// haqiqiy holat so'raladi va agar u yerda muvaffaqiyatli bo'lsa, shu yerning
// o'zida darhol qo'llaniladi. Alohida cron/job kerak emas — foydalanuvchi
// checkoutdan qaytib shu endpointni chaqirganda o'zi "tuzatib" ketadi.
// ─────────────────────────────────────────
const getStatusByInvoiceId = async (invoiceId, userId, role) => {
  const payment = await Payment.findOne({ invoiceId });
  if (!payment) {
    throw new ApiError(404, "Bunday invoiceId bilan to'lov topilmadi");
  }

  const isOwner = payment.user.toString() === userId.toString();
  const isAdmin = ['admin', 'superadmin'].includes(role);

  if (!isOwner && !isAdmin) {
    throw new ApiError(403, "Siz bu to'lovni ko'ra olmaysiz");
  }

  if (payment.status !== 'success' && payment.multicardUuid) {
    try {
      return await reconcileWithGateway(payment);
    } catch (err) {
      // Multicard vaqtincha javob bermasa ham, foydalanuvchiga oxirgi ma'lum
      // holatni qaytaramiz — bu so'rovni butunlay muvaffaqiyatsiz qilib qo'ymaydi.
      // TRANS_NOT_READY / NOT_FOUND — to'lanmagan/yopilgan invoys, nosozlik emas
      if (!isClosedInvoiceError(err)) {
        console.error('⚠️ Multicard status reconciliation xatosi:', err.message);
      }
    }
  }

  return payment;
};

// Multicard'dan invoysning haqiqiy holatini so'rab, bizdagi yozuvga qo'llaydi.
// Multicard javob bermasa xato OTADI — chaqiruvchi o'zi hal qiladi (status endpointi
// oxirgi ma'lum holatni qaytaradi, cleanup job esa bu draftni keyingi safarga qoldiradi).
const reconcileWithGateway = async (payment) => {
  const invoice = await multicardService.getInvoiceStatus(payment.multicardUuid);

  // TASDIQLANGAN (production loglaridan): GET /payment/invoice/:uuid javobida
  // haqiqiy to'lov holati eng yuqori darajada emas, balki invoice.payment.status
  // ichida keladi (invoice.payment — hali urinish bo'lmagan bo'lsa null bo'lishi
  // mumkin). invoice.status/state/payment_status — pastdagilar shunchaki ehtiyot
  // uchun qoldirilgan, real javobda kelmaydi.
  const paymentInfo = invoice?.payment;
  const resolvedStatus =
    paymentInfo?.status ?? invoice?.status ?? invoice?.state ?? invoice?.payment_status;

  // 'expired' bizning statusimiz — Multicard'da hali "draft" turgan bo'lsa uni
  // qaytadan 'draft'ga tushirib yubormaymiz (aks holda cleanup qayta-qayta aylanadi).
  // Haqiqiy to'lov harakati (success/progress/hold...) bo'lsa — albatta qo'llanadi.
  const isStaleDraft = payment.status === 'expired' && resolvedStatus === 'draft';

  if (resolvedStatus && resolvedStatus !== payment.status && !isStaleDraft) {
    return applyStatusUpdate(payment, {
      uuid: payment.multicardUuid,
      status: resolvedStatus,
      receiptUrl: paymentInfo?.receipt_url ?? invoice?.receipt_url,
      cardPan: paymentInfo?.card_pan ?? invoice?.card_pan,
      paymentTime: paymentInfo?.payment_time ?? invoice?.payment_time,
    });
  }

  // Status topilmadi yoki o'zgarmadi — hech narsa yozilmaydi
  return payment;
};

// Invoys to'lanmagan va Multicard tomonida yopilgan/yo'q — nosozlik emas, kutilgan holat
const isClosedInvoiceError = (err) =>
  err?.gatewayCode === multicardService.TRANS_NOT_READY ||
  err?.gatewayCode === multicardService.INVOICE_NOT_FOUND;

// ─────────────────────────────────────────
// ESKI DRAFTLARNI TOZALASH — jobs/paymentDraft.scheduler.js chaqiradi.
// DRAFT_EXPIRE_MINUTES'dan eski har bir draft avval Multicard'da tekshiriladi:
//  - aslida to'langan bo'lsa (callback yo'qolgan) → 'success', natija beriladi;
//  - to'lov jarayonida bo'lsa (progress/billing/hold) → tegilmaydi;
//  - hali ham to'lanmagan bo'lsa → 'expired' (yozuv o'chirilmaydi);
//  - Multicard ERROR_TRANS_NOT_READY qaytarsa (to'lov urinishi bo'lmagan, invoys Multicard
//    tomonida yopilgan) → ham 'expired'. Oldin bu xato hisoblanib, draft har safar abadiy
//    qayta tekshirilardi va eng eskilari batch'ni egallab, yangi draftlar navbatda qolardi.
//    ERROR_NOT_FOUND (invoys Multicard'da umuman yo'q) ham xuddi shunday hisoblanadi.
//    'expired' qaytariladigan holat: kechikkan success callback baribir qo'llanadi
//    (applyStatusUpdate faqat 'success'ni himoya qiladi).
// Boshqa xatoda (Multicard javob bermasa) draft o'zgarishsiz qoladi, keyingi safar qayta tekshiriladi.
// ─────────────────────────────────────────
const expireStaleDrafts = async ({ dryRun = false, olderThanMinutes = DRAFT_EXPIRE_MINUTES, batch = DRAFT_CLEANUP_BATCH } = {}) => {
  const cutoff = new Date(Date.now() - olderThanMinutes * 60 * 1000);
  const drafts = await Payment.find({ status: 'draft', createdAt: { $lt: cutoff } })
    .sort({ createdAt: 1 })
    .limit(batch);

  const result = { checked: drafts.length, expired: 0, succeeded: 0, otherStatus: 0, failed: 0 };

  for (const draft of drafts) {
    let current = draft;

    if (draft.multicardUuid) {
      try {
        current = dryRun ? draft : await reconcileWithGateway(draft);
      } catch (err) {
        if (!isClosedInvoiceError(err)) {
          result.failed += 1;
          console.error(`⚠️ Draft tekshirib bo'lmadi (${draft.invoiceId}):`, err.message);
          continue;
        }
        // To'lanmagan va Multicard'da yopilgan — pastda 'expired' qilinadi
      }
    }

    if (current.status === 'success') {
      result.succeeded += 1;
      continue;
    }
    if (current.status !== 'draft') {
      result.otherStatus += 1;
      continue;
    }

    if (!dryRun) {
      // Atomik: shu orada callback kelib statusni o'zgartirgan bo'lsa — tegmaymiz
      await Payment.updateOne({ _id: draft._id, status: 'draft' }, { status: 'expired' });
    }
    result.expired += 1;
  }

  return result;
};

// GET /payment/premium-plans — frontend narxlar jadvalini shu yerdan oladi
const getPremiumPlans = () => PREMIUM_PLANS;

// Frontend karta/balans ekanini `cardPan` bor-yo'qligidan taxmin qilib kelgan —
// bu allaqachon saqlanayotgan `method` ('multicard'/'balance') asosida aniq qiymat
// qo'shamiz. Mavjud `method` maydoni o'zgarishsiz qoladi, bu faqat qo'shimcha.
const withPaymentMethod = (payment) => {
  const obj = payment.toObject();
  obj.paymentMethod = obj.method === 'balance' ? 'balance' : 'card';
  return obj;
};

// status query'sini filtrga aylantiradi:
//  - berilmasa → 'expired' (tashlab ketilgan urinishlar) ko'rsatilmaydi;
//  - 'all' → barcha holatlar, expired ham;
//  - 'draft' yoki 'success,error' kabi vergul bilan bir nechtasi → aynan shular.
const buildStatusFilter = (status) => {
  if (!status) return { $ne: 'expired' };
  if (status === 'all') return undefined;
  return status.includes(',') ? { $in: status.split(',') } : status;
};

// GET /payment/my — foydalanuvchining o'z to'lovlar tarixi
const getMyPayments = async (userId, { page, limit, purpose, status }) => {
  const { skip, limit: pageLimit, page: currentPage } = getPagination({ page, limit });

  const filter = { user: userId };
  if (purpose) filter.purpose = purpose;
  const statusFilter = buildStatusFilter(status);
  if (statusFilter !== undefined) filter.status = statusFilter;

  const [payments, total] = await Promise.all([
    Payment.find(filter)
      .populate('course', 'title')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageLimit),
    Payment.countDocuments(filter),
  ]);

  return { payments: payments.map(withPaymentMethod), meta: buildMeta(total, currentPage, pageLimit) };
};

// GET /payment — admin/superadmin: barcha to'lovlar (masalan "draft" holatida
// tiqilib qolganlarni topish uchun ham foydali)
const getAllPayments = async ({ page, limit, purpose, status, userId, from, to }) => {
  const { skip, limit: pageLimit, page: currentPage } = getPagination({ page, limit });

  const filter = {};
  if (purpose) filter.purpose = purpose;
  const statusFilter = buildStatusFilter(status);
  if (statusFilter !== undefined) filter.status = statusFilter;
  if (userId) filter.user = userId;
  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = new Date(from);
    if (to) filter.createdAt.$lte = new Date(to);
  }

  const [payments, total] = await Promise.all([
    Payment.find(filter)
      .populate('user', 'name phone grade role')
      .populate('course', 'title')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageLimit),
    Payment.countDocuments(filter),
  ]);

  return { payments: payments.map(withPaymentMethod), meta: buildMeta(total, currentPage, pageLimit) };
};

module.exports = {
  createPayment,
  applyCallback,
  getStatusByInvoiceId,
  getPremiumPlans,
  getMyPayments,
  getAllPayments,
  expireStaleDrafts,
};
