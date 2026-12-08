// src/modules/board-shares/boardShare.service.js
// Ulashish nusxa orqali: qabul qilgan o'qituvchi materialning mustaqil nusxasiga ega
// bo'ladi va uni o'zgartirsa asl material o'zgarmaydi. Rasmlar nusxalanmaydi —
// nusxa ham o'sha /uploads fayllariga havola qiladi (materiallar o'chirilganda
// rasmlar o'chirilmaydi, shuning uchun bu xavfsiz).

const BoardLesson = require('../board-lessons/boardLesson.model');
const ZakovatSet = require('../zakovat/zakovat.model');
const LiveQuiz = require('../live-quiz/liveQuiz.model');
const BoardShare = require('./boardShare.model');
const User = require('../users/user.model');
const notificationService = require('../notifications/notification.service');
const ApiError = require('../../utils/ApiError');
const { frontendLinks } = require('../../config/frontendLinks');

const stripId = ({ _id, ...rest }) => rest;

// Har bir material turi: model, nomi va nusxa uchun maydonlar
const KIND_CONFIG = {
  'board-lesson': {
    Model: BoardLesson,
    label: 'interaktiv dars',
    copyFields: ({ title, description, subject, grade, theme, slides, exercises }) => ({
      title,
      description,
      subject,
      grade,
      theme,
      slides: slides.map(stripId),
      exercises: exercises.map(stripId),
    }),
  },
  zakovat: {
    Model: ZakovatSet,
    label: "Zakovat to'plami",
    copyFields: ({ title, subject, grade, seconds, questions }) => ({
      title,
      subject,
      grade,
      seconds,
      questions: questions.map(({ text, answer, comment }) => ({ text, answer, comment })),
    }),
  },
  'live-quiz': {
    Model: LiveQuiz,
    label: 'jonli viktorina',
    copyFields: ({ title, description, questions }) => ({
      title,
      description,
      questions: questions.map(stripId),
    }),
  },
};

const configOf = (kind) => {
  const config = KIND_CONFIG[kind];
  if (!config) throw new ApiError(400, "Noto'g'ri material turi");
  return config;
};

const isOwner = (doc, userId) => doc.createdBy.toString() === userId.toString();

// POST /board-shares — faqat material egasi ulasha oladi
const share = async (user, { kind, itemId, toTeacherPhone }) => {
  const { Model, label } = configOf(kind);
  const item = await Model.findById(itemId).select('title createdBy');
  if (!item) throw new ApiError(404, 'Material topilmadi');
  if (!isOwner(item, user._id)) {
    throw new ApiError(403, "Faqat o'zingiz yaratgan materialni ulasha olasiz");
  }

  const toTeacher = await User.findOne({ phone: toTeacherPhone, role: 'teacher' }).select('_id');
  if (!toTeacher) throw new ApiError(404, "Bu telefon raqamli o'qituvchi topilmadi");
  if (toTeacher._id.toString() === user._id.toString()) {
    throw new ApiError(400, "O'zingizga ulasha olmaysiz");
  }

  const pending = await BoardShare.exists({ kind, item: item._id, toTeacher: toTeacher._id, status: 'pending' });
  if (pending) {
    throw new ApiError(400, "Bu materialni shu o'qituvchiga allaqachon ulashgansiz, javobini kutmoqdasiz");
  }

  const created = await BoardShare.create({
    kind,
    item: item._id,
    title: item.title,
    fromTeacher: user._id,
    toTeacher: toTeacher._id,
  });

  await notificationService.createNotification({
    userId: toTeacher._id,
    type: 'system',
    title: '🔗 Sizga material ulashildi',
    message: `👨‍🏫 ${user.name ?? "Bir o'qituvchi"} sizga "${item.title}" (${label}) ulashdi. Qabul qilsangiz, o'zingizning nusxangiz yaratiladi`,
    meta: { boardShareId: created._id, kind },
    url: frontendLinks.boardShares(),
    buttonText: "📥 Ko'rib chiqish",
  });

  return created;
};

const list = (filter, { status, kind }, populate) => {
  if (status) filter.status = status;
  if (kind) filter.kind = kind;
  return BoardShare.find(filter).populate(populate, 'name phone').sort({ createdAt: -1 }).limit(200);
};

// GET /board-shares/incoming
const getIncoming = (userId, query = {}) => list({ toTeacher: userId }, query, 'fromTeacher');

// GET /board-shares/outgoing
const getOutgoing = (userId, query = {}) => list({ fromTeacher: userId }, query, 'toTeacher');

const findPendingFor = async (shareId, userId) => {
  const found = await BoardShare.findById(shareId);
  if (!found) throw new ApiError(404, "Ulashish so'rovi topilmadi");
  if (found.toTeacher.toString() !== userId.toString()) {
    throw new ApiError(403, "Bu sizga ulashilgan so'rov emas");
  }
  if (found.status !== 'pending') throw new ApiError(400, "Bu so'rovga allaqachon javob berilgan");
  return found;
};

// PATCH /board-shares/:id/accept — qabul qiluvchiga mustaqil nusxa yaratiladi
const accept = async (shareId, user) => {
  const found = await findPendingFor(shareId, user._id);
  const { Model, label, copyFields } = configOf(found.kind);

  const source = await Model.findById(found.item);
  if (!source) {
    throw new ApiError(410, "Asl material muallif tomonidan o'chirilgan — nusxa olib bo'lmaydi");
  }

  const clone = await Model.create({ ...copyFields(source.toObject()), createdBy: user._id });

  found.status = 'accepted';
  found.clonedItem = clone._id;
  found.respondedAt = new Date();
  await found.save();

  await notificationService.createNotification({
    userId: found.fromTeacher,
    type: 'system',
    title: '✅ Material qabul qilindi',
    message: `${user.name ?? "O'qituvchi"} "${found.title}" (${label}) materialingizni qabul qildi`,
    meta: { boardShareId: found._id, kind: found.kind },
  });

  return { share: found, clonedItem: { _id: clone._id, title: clone.title } };
};

// PATCH /board-shares/:id/reject
const reject = async (shareId, user) => {
  const found = await findPendingFor(shareId, user._id);
  found.status = 'rejected';
  found.respondedAt = new Date();
  await found.save();

  await notificationService.createNotification({
    userId: found.fromTeacher,
    type: 'system',
    title: '❌ Material rad etildi',
    message: `"${found.title}" materialingiz rad etildi`,
    meta: { boardShareId: found._id, kind: found.kind },
  });

  return found;
};

module.exports = { share, getIncoming, getOutgoing, accept, reject };
