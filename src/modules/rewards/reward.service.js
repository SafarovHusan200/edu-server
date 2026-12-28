// src/modules/rewards/reward.service.js

const Reward = require('./reward.model');
const RewardRedemption = require('./redemption.model');
const mongoose = require('mongoose');
const User = require('../users/user.model');
const { changeDiamonds } = require('../diamond-ledger/diamondLedger.service');
const notificationService = require('../notifications/notification.service');
const ApiError = require('../../utils/ApiError');
const { getPagination, buildMeta } = require('../../utils/paginate');
const { frontendLinks } = require('../../config/frontendLinks');
const { renderTablePdf } = require('../../utils/pdfTable');
const { thumbLoader } = require('../../utils/pdfThumb');

// Qidiruv matnidagi regex maxsus belgilarini ekranlaydi ("(", "*" va h.k. xato bermasligi uchun)
const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Katalog tartibi: order o'sish, teng bo'lsa yangisi oldinda
const CATALOG_SORT = { order: 1, createdAt: -1 };

const createReward = async ({ title, description, cost, stock, premiumOnly }) => {
  // Yangi sovg'a ro'yxat oxiriga tushadi
  const last = await Reward.findOne().sort({ order: -1 }).select('order').lean();

  return Reward.create({
    title,
    description,
    cost,
    stock: stock ?? null,
    premiumOnly: premiumOnly ?? false,
    // Migratsiyadan oldingi yozuvlarda order umuman bo'lmasligi mumkin — shunda 0
    order: (last?.order ?? -1) + 1,
  });
};

// PATCH /rewards/reorder — rewardIds to'liqligi validatsiyada tekshirilgan
// (reorderRewardsValidation), shu yerda har biriga order = indeks beriladi
const reorderRewards = async (rewardIds) => {
  await Reward.bulkWrite(
    rewardIds.map((id, index) => ({
      updateOne: { filter: { _id: id }, update: { $set: { order: index } } },
    }))
  );
};

const getRewards = async ({ page, limit, includeInactive = false, isActive, search }) => {
  const { skip, limit: pageLimit, page: currentPage } = getPagination({ page, limit });
  let filter = { isActive: true };
  if (includeInactive) {
    filter = typeof isActive === 'boolean' ? { isActive } : {};
  }
  // Nomi yoki tavsifi bo'yicha qidiruv (katta-kichik harf farqsiz)
  const term = typeof search === 'string' ? search.trim() : '';
  if (term) {
    const regex = { $regex: escapeRegex(term), $options: 'i' };
    filter.$or = [{ title: regex }, { description: regex }];
  }

  const [rewards, total] = await Promise.all([
    Reward.find(filter).sort(CATALOG_SORT).skip(skip).limit(pageLimit),
    Reward.countDocuments(filter),
  ]);

  return { rewards, meta: buildMeta(total, currentPage, pageLimit) };
};

const getRewardById = async (id) => {
  const reward = await Reward.findById(id);
  if (!reward) throw new ApiError(404, "Sovg'a topilmadi");
  return reward;
};

const updateReward = async (id, updateData) => {
  const reward = await Reward.findById(id);
  if (!reward) throw new ApiError(404, "Sovg'a topilmadi");

  Object.assign(reward, updateData);
  await reward.save();
  return reward;
};

const setImage = async (id, publicPath) => {
  const reward = await Reward.findById(id);
  if (!reward) throw new ApiError(404, "Sovg'a topilmadi");

  reward.image = publicPath;
  await reward.save();
  return reward;
};

const deleteReward = async (id) => {
  const reward = await Reward.findById(id);
  if (!reward) throw new ApiError(404, "Sovg'a topilmadi");

  const pendingCount = await RewardRedemption.countDocuments({
    reward: id,
    status: { $in: ['pending', 'approved'] },
  });
  if (pendingCount > 0) {
    throw new ApiError(
      400,
      "Bu sovg'a bo'yicha kutilayotgan so'rovlar bor, avval ularni yakunlang"
    );
  }

  await reward.deleteOne();
};

// POST /rewards/:id/redeem — diamond atomik yechiladi (race condition yo'q)
const redeemReward = async (studentId, rewardId) => {
  const reward = await Reward.findById(rewardId);
  if (!reward || !reward.isActive) throw new ApiError(404, "Sovg'a topilmadi");

  if (reward.stock !== null && reward.stock <= 0) {
    throw new ApiError(400, "Bu sovg'a tugagan");
  }

  if (reward.premiumOnly) {
    const student = await User.findById(studentId).select('tarif');
    if (student?.tarif !== 'premium') {
      throw new ApiError(403, "Bu sovg'a faqat premium foydalanuvchilar uchun mo'ljallangan");
    }
  }

  // Jurnal yozuvi redemption'ga havola qilishi uchun _id oldindan yaratiladi
  const redemptionId = new mongoose.Types.ObjectId();

  // cost 0 bo'lgan sovg'ada balans o'zgarmaydi — jurnalga ham yozilmaydi
  if (reward.cost > 0) {
    const charged = await changeDiamonds({
      userId: studentId,
      delta: -reward.cost,
      source: 'reward',
      ref: { kind: 'redemption', id: redemptionId, title: reward.title },
      mode: 'requireBalance',
    });

    if (!charged) {
      throw new ApiError(400, 'Diamondlaringiz yetarli emas');
    }
  }

  if (reward.stock !== null) {
    await Reward.findByIdAndUpdate(rewardId, { $inc: { stock: -1 } });
  }

  const redemption = await RewardRedemption.create({
    _id: redemptionId,
    student: studentId,
    reward: rewardId,
    diamondsSpent: reward.cost,
  });

  await notificationService.createNotification({
    userId: studentId,
    type: 'reward',
    title: "🎁 Sovg'a so'rovi yuborildi",
    message: `Nomi: "${reward.title}"\n💎 Sarflangan diamond: ${reward.cost}\n⏳ Holat: admin tasdig'ini kutmoqda`,
    meta: { rewardId: reward._id, redemptionId: redemption._id },
    url: frontendLinks.myRedemptions(),
    buttonText: '📦 Holatni kuzatish',
  });

  return redemption;
};

const getMyRedemptions = async (studentId, { page, limit }) => {
  const { skip, limit: pageLimit, page: currentPage } = getPagination({ page, limit });
  const filter = { student: studentId };

  const [redemptions, total] = await Promise.all([
    RewardRedemption.find(filter)
      .populate('reward', 'title image cost')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageLimit),
    RewardRedemption.countDocuments(filter),
  ]);

  return { redemptions, meta: buildMeta(total, currentPage, pageLimit) };
};

// Ro'yxat va PDF eksport uchun umumiy filtr
const buildRedemptionFilter = async ({ status, search, userId }) => {
  const filter = {};
  if (userId) filter.student = userId;
  // "status=delivered,rejected" kabi bir nechta holatni ham qabul qiladi (Arxiv tabi uchun)
  if (status) filter.status = status.includes(',') ? { $in: status.split(',') } : status;

  // Student ismi/telefoni yoki sovg'a nomi bo'yicha qidiruv
  const term = typeof search === 'string' ? search.trim() : '';
  if (term) {
    const regex = { $regex: escapeRegex(term), $options: 'i' };
    const [studentIds, rewardIds] = await Promise.all([
      User.find({ $or: [{ name: regex }, { phone: regex }] }).distinct('_id'),
      Reward.find({ title: regex }).distinct('_id'),
    ]);
    filter.$or = [{ student: { $in: studentIds } }, { reward: { $in: rewardIds } }];
  }
  return filter;
};

const getAllRedemptions = async ({ page, limit, status, search, userId }) => {
  const { skip, limit: pageLimit, page: currentPage } = getPagination({ page, limit });
  const filter = await buildRedemptionFilter({ status, search, userId });

  const [redemptions, total] = await Promise.all([
    RewardRedemption.find(filter)
      .populate('reward', 'title image cost')
      .populate('student', 'name phone')
      .populate('approvedBy', 'name phone')
      .populate('rejectedBy', 'name phone')
      .populate('deliveredBy', 'name phone')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageLimit),
    RewardRedemption.countDocuments(filter),
  ]);

  return { redemptions, meta: buildMeta(total, currentPage, pageLimit) };
};

const GROUP_POPULATE = [
  ['reward', 'title image cost'],
  ['student', 'name phone grade tarif'],
  ['approvedBy', 'name phone'],
  ['rejectedBy', 'name phone'],
  ['deliveredBy', 'name phone'],
];

// GET /rewards/redemptions/grouped — admin: so'rovlar o'quvchi bo'yicha guruhlangan.
// Sahifalash o'quvchilar bo'yicha, shuning uchun bitta o'quvchining sovg'alari hech qachon
// ikki sahifaga bo'linib ketmaydi. Eng so'nggi so'rov bergan o'quvchi birinchi.
const getGroupedRedemptions = async ({ page, limit, status, search }) => {
  const { skip, limit: pageLimit, page: currentPage } = getPagination({ page, limit });
  const filter = await buildRedemptionFilter({ status, search });

  const [result] = await RewardRedemption.aggregate([
    { $match: filter },
    { $group: { _id: '$student', lastAt: { $max: '$createdAt' } } },
    { $sort: { lastAt: -1, _id: 1 } },
    { $facet: { page: [{ $skip: skip }, { $limit: pageLimit }], total: [{ $count: 'n' }] } },
  ]);
  const studentIds = result.page.map((g) => g._id);
  const total = result.total[0]?.n ?? 0;

  let query = RewardRedemption.find({ ...filter, student: { $in: studentIds } }).sort({ createdAt: -1 });
  for (const [pathName, select] of GROUP_POPULATE) query = query.populate(pathName, select);
  const redemptions = await query;

  const byStudent = new Map(studentIds.map((id) => [String(id), []]));
  for (const r of redemptions) byStudent.get(String(r.student?._id ?? r.student))?.push(r);

  const groups = studentIds.map((id) => {
    const items = byStudent.get(String(id)) ?? [];
    return {
      student: items[0]?.student ?? null,
      redemptions: items,
      count: items.length,
      totalDiamonds: items.reduce((sum, r) => sum + (r.diamondsSpent ?? 0), 0),
    };
  });

  return { groups, meta: buildMeta(total, currentPage, pageLimit) };
};

const BULK_MAX = 100;

const BULK_ACTIONS = {
  approve: {
    from: 'pending',
    set: (adminId) => ({ status: 'approved', approvedBy: adminId, approvedAt: new Date() }),
    notify: (titles) => ({
      title: titles.length > 1 ? "Tabriklaymiz, so'rovlaringiz tasdiqlandi✅" : "Tabriklaymiz, so'rovingiz tasdiqlandi✅",
      message: `🎁 ${titles.length > 1 ? "Sovg'alar" : "Sovg'a"}: ${titles.join(', ')}\n So'rovingiz admin tomonidan tasdiqlandi, yetkazib berilishini kuting`,
    }),
  },
  deliver: {
    from: 'approved',
    set: (adminId, note) => ({ status: 'delivered', deliveredBy: adminId, deliveredAt: new Date(), deliveryNote: note ?? '' }),
    notify: (titles) => ({
      title: titles.length > 1 ? "📦 Sovg'alaringiz yetkazildi!" : "📦 Sovg'angiz yetkazildi!",
      message: `🎁 ${titles.length > 1 ? "Sovg'alar" : "Sovg'a"}: ${titles.join(', ')}\n✅ Sizga topshirildi`,
    }),
  },
};

// POST /rewards/redemptions/bulk — admin: bir o'quvchining (yoki bir nechta) so'rovlarini
// birdaniga tasdiqlash yoki topshirish. Holati mos kelmaydiganlari o'tkazib yuboriladi.
// Har bir o'quvchiga bitta umumiy bildirishnoma yuboriladi.
const bulkUpdateRedemptions = async ({ action, ids, adminId, note }) => {
  const config = BULK_ACTIONS[action];
  if (!config) throw new ApiError(400, "Noma'lum amal");
  const uniqueIds = [...new Set(ids.map(String))].slice(0, BULK_MAX);

  const updated = [];
  for (const id of uniqueIds) {
    // Holat sharti bilan — parallel bosilgan tugma ikki marta o'zgartirmaydi
    const doc = await RewardRedemption.findOneAndUpdate(
      { _id: id, status: config.from },
      { $set: config.set(adminId, note) },
      { returnDocument: 'after' }
    ).populate('reward', 'title');
    if (doc) updated.push(doc);
  }

  const byStudent = new Map();
  for (const r of updated) {
    const key = String(r.student);
    if (!byStudent.has(key)) byStudent.set(key, []);
    byStudent.get(key).push(r);
  }
  for (const [studentId, items] of byStudent) {
    const titles = items.map((r) => `"${r.reward?.title ?? "Noma'lum sovg'a"}"`);
    await notificationService.createNotification({
      userId: studentId,
      type: 'reward',
      ...config.notify(titles),
      meta: { redemptionIds: items.map((r) => r._id) },
      url: frontendLinks.myRedemptions(),
      buttonText: '📦 Yutuqlarim',
    });
  }

  return { updated: updated.length, skipped: uniqueIds.length - updated.length };
};

const EXPORT_MAX_ROWS = 5000;

const REDEMPTION_STATUS_LABELS = {
  pending: 'Kutilmoqda',
  approved: 'Tasdiqlangan',
  delivered: 'Topshirilgan',
  rejected: 'Rad etilgan',
};

const tashkentDateTime = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Asia/Tashkent',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const formatDateTime = (d) => (d ? tashkentDateTime.format(new Date(d)).replace(',', '') : '');
const formatNumber = (n) => String(Math.round(n ?? 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

const exportTitle = (status) => {
  if (status === 'pending') return 'Kutilmoqda';
  if (status === 'approved') return 'Tasdiqlangan';
  if (status === 'delivered') return 'Topshirilganlar';
  if (status === 'rejected') return 'Rad etilganlar';
  if (status === 'delivered,rejected') return 'Tarix';
  return 'Barchasi';
};

const gradeLabel = (student) =>
  student?.grade?.number ? `${student.grade.number}-${student.grade.letter ?? ''}` : '';

// Bir xil sovg'alarni birlashtiradi: "Znachok × 3", yonida sovg'a rasmi. Bir nechta holat
// tanlangan bo'lsa (Tarix), har bir qatorga holati qo'shiladi.
const rewardItems = async (items, withStatus, thumb) => {
  const counts = new Map();
  for (const r of items) {
    const title = r.reward?.title ?? '—';
    const id = String(r.reward?._id ?? title);
    const key = withStatus ? `${id}\u0000${r.status}` : id;
    const entry = counts.get(key) ?? { title, image: r.reward?.image, status: r.status, n: 0 };
    entry.n += 1;
    counts.set(key, entry);
  }
  return Promise.all(
    [...counts.values()].map(async (e) => {
      const base = e.n > 1 ? `${e.title} × ${e.n}` : e.title;
      const text = withStatus
        ? `${base} (${REDEMPTION_STATUS_LABELS[e.status]?.toLowerCase() ?? e.status})`
        : base;
      return { text, image: await thumb(e.image) };
    })
  );
};

// GET /rewards/redemptions/export — admin: filtrdagi so'rovlar PDF ko'rinishida.
// Har bir o'quvchi bitta qatorda (barcha sovg'alari bilan), sinf va ism bo'yicha tartiblangan —
// taqdirlash marosimida o'quvchini bir marta chaqirib, hammasini topshirish uchun.
const exportRedemptionsPdf = async ({ status, search }) => {
  const filter = await buildRedemptionFilter({ status, search });
  const redemptions = await RewardRedemption.find(filter)
    .populate('reward', 'title image')
    .populate('student', 'name phone grade')
    .sort({ createdAt: -1 })
    .limit(EXPORT_MAX_ROWS)
    .lean();

  const groups = new Map();
  for (const r of redemptions) {
    const key = String(r.student?._id ?? r.student);
    if (!groups.has(key)) groups.set(key, { student: r.student, items: [] });
    groups.get(key).items.push(r);
  }

  const sorted = [...groups.values()].sort((a, b) => {
    const ga = a.student?.grade ?? {};
    const gb = b.student?.grade ?? {};
    return (
      (ga.number ?? 99) - (gb.number ?? 99) ||
      String(ga.letter ?? '').localeCompare(String(gb.letter ?? '')) ||
      String(a.student?.name ?? '').localeCompare(String(b.student?.name ?? ''))
    );
  });

  const multiStatus = typeof status !== 'string' || !status || status.includes(',');
  const forCeremony = status === 'pending' || status === 'approved';
  const totalDiamonds = redemptions.reduce((s, r) => s + (r.diamondsSpent ?? 0), 0);
  const term = typeof search === 'string' ? search.trim() : '';
  const subtitle = [
    term ? `Qidiruv: «${term}»` : null,
    `${sorted.length} ta o'quvchi`,
    `${redemptions.length} ta sovg'a`,
    `jami ${formatNumber(totalDiamonds)} olmos`,
    formatDateTime(new Date()),
  ]
    .filter(Boolean)
    .join(' · ');

  const thumb = thumbLoader();
  const rewardsByGroup = await Promise.all(sorted.map((g) => rewardItems(g.items, multiStatus, thumb)));
  const rows = sorted.map((g, i) => ({
    no: i + 1,
    student: g.student?.name ?? '—',
    grade: gradeLabel(g.student),
    phone: g.student?.phone ?? '',
    rewards: rewardsByGroup[i],
    count: g.items.length,
    diamonds: formatNumber(g.items.reduce((s, r) => s + (r.diamondsSpent ?? 0), 0)),
    mark: '',
  }));

  // Kitob (portrait) sahifa: kengliklar pt'da — telefon raqami va sarlavhalar bir qatorga sig'adi,
  // qolgan joy rasmli sovg'alar ustuniga
  const columns = [
    { key: 'no', label: '#', width: 20, align: 'right' },
    { key: 'student', label: "O'quvchi", width: 115 },
    { key: 'grade', label: 'Sinf', width: 32 },
    { key: 'phone', label: 'Telefon', width: 76 },
    { key: 'rewards', label: "Sovg'alar", width: 155, type: 'items' },
    { key: 'count', label: 'Soni', width: 32, align: 'right' },
    { key: 'diamonds', label: 'Olmos', width: 42, align: 'right' },
  ];
  // Marosimda topshirilganini qo'lda belgilash uchun bo'sh ustun
  if (forCeremony) columns.push({ key: 'mark', label: 'Berildi ✓', width: 52 });

  return renderTablePdf({
    title: `Mukofot so'rovlari — ${exportTitle(status)}`,
    subtitle,
    columns,
    rows,
    layout: 'portrait',
  });
};

// PATCH /rewards/redemptions/:id/approve — admin: bosqich 1, so'rovni ko'rib chiqib tasdiqlaydi
// (mukofot hali qo'lga topshirilmagan — haftalik/oylik yetkazish navbatiga qo'yiladi)
const approveRedemption = async (redemptionId, adminId) => {
  const redemption = await RewardRedemption.findById(redemptionId);
  if (!redemption) throw new ApiError(404, "So'rov topilmadi");

  if (redemption.status !== 'pending') {
    throw new ApiError(400, "Bu so'rov ko'rib chiqish bosqichida emas");
  }

  redemption.status = 'approved';
  redemption.approvedBy = adminId;
  redemption.approvedAt = new Date();
  await redemption.save();

  const reward = await Reward.findById(redemption.reward).select('title');

  await notificationService.createNotification({
    userId: redemption.student,
    type: 'reward',
    title: "Tabriklaymiz, so'rovingiz tasdiqlandi✅",
    message: `🎁 Sovg'a: "${reward?.title ?? "Noma'lum sovg'a"}"\n So'rovingiz admin tomonidan tasdiqlandi, yetkazib berilishini kuting`,
    meta: { redemptionId: redemption._id },
    url: frontendLinks.myRedemptions(),
    buttonText: '📦 Holatni ko\'rish',
  });

  return redemption;
};

// PATCH /rewards/redemptions/:id/reject — admin: pending yoki approved holatidan rad etadi,
// diamond va (agar cheklangan bo'lsa) stock studentga/omborga qaytariladi
const rejectRedemption = async (redemptionId, adminId, reason) => {
  const redemption = await RewardRedemption.findById(redemptionId);
  if (!redemption) throw new ApiError(404, "So'rov topilmadi");

  if (!['pending', 'approved'].includes(redemption.status)) {
    throw new ApiError(400, "Bu so'rovni endi rad etib bo'lmaydi");
  }

  redemption.status = 'rejected';
  redemption.rejectedBy = adminId;
  redemption.rejectedAt = new Date();
  redemption.rejectReason = reason ?? '';
  await redemption.save();

  const reward = await Reward.findById(redemption.reward).select('title stock');

  await changeDiamonds({
    userId: redemption.student,
    delta: redemption.diamondsSpent,
    source: 'reward_refund',
    ref: { kind: 'redemption', id: redemption._id, title: reward?.title ?? null },
    note: reason || null,
    actorId: adminId,
  });

  if (reward && reward.stock !== null) {
    await Reward.findByIdAndUpdate(redemption.reward, { $inc: { stock: 1 } });
  }

  await notificationService.createNotification({
    userId: redemption.student,
    type: 'reward',
    title: "❌ So'rovingiz rad etildi",
    message: `🎁 Sovg'a: "${reward?.title ?? "Noma'lum sovg'a"}"\n💎 ${redemption.diamondsSpent} diamond hisobingizga qaytarildi${reason ? `\n📝 Sabab: ${reason}` : ''}`,
    meta: { redemptionId: redemption._id },
    url: frontendLinks.rewards(),
    buttonText: "🎁 Boshqa sovg'alarni ko'rish",
  });

  return redemption;
};

// PATCH /rewards/redemptions/:id/deliver — admin: bosqich 2 (yakuniy), faqat 'approved'
// holatidan — mukofot studentga jismonan topshirilgandan so'ng chaqiriladi
const deliverRedemption = async (redemptionId, adminId, note) => {
  const redemption = await RewardRedemption.findById(redemptionId);
  if (!redemption) throw new ApiError(404, "So'rov topilmadi");

  if (redemption.status !== 'approved') {
    throw new ApiError(400, "Avval so'rov tasdiqlangan (approved) bo'lishi kerak");
  }

  redemption.status = 'delivered';
  redemption.deliveredBy = adminId;
  redemption.deliveredAt = new Date();
  redemption.deliveryNote = note ?? '';
  await redemption.save();

  const reward = await Reward.findById(redemption.reward).select('title');

  await notificationService.createNotification({
    userId: redemption.student,
    type: 'reward',
    title: "📦 Sovg'angiz yetkazildi!",
    message: `🎁 Sovg'a: "${reward?.title ?? "Noma'lum sovg'a"}"\n✅ Sizga topshirildi`,
    meta: { redemptionId: redemption._id },
    url: frontendLinks.myRedemptions(),
    buttonText: '📦 Yutuqlarim',
  });

  return redemption;
};

module.exports = {
  createReward,
  reorderRewards,
  getRewards,
  getRewardById,
  updateReward,
  setImage,
  deleteReward,
  redeemReward,
  getMyRedemptions,
  getAllRedemptions,
  getGroupedRedemptions,
  bulkUpdateRedemptions,
  exportRedemptionsPdf,
  approveRedemption,
  rejectRedemption,
  deliverRedemption,
};
