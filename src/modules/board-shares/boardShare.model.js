// src/modules/board-shares/boardShare.model.js
// Super-ustoz materiallarini (interaktiv dars, Zakovat, jonli viktorina) o'qituvchilar
// orasida ulashish. Ulashish = so'rov; qabul qilinganda qabul qiluvchiga mustaqil
// nusxa yaratiladi (quizShare bilan bir xil oqim). Yozuv kichik: faqat havolalar,
// material nomi va holat — materialning o'zi qabul qilinguncha nusxalanmaydi.

const mongoose = require('mongoose');

const KINDS = ['board-lesson', 'zakovat', 'live-quiz'];

const boardShareSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: KINDS, required: true },
    // Asl material (kind bo'yicha BoardLesson / ZakovatSet / LiveQuiz)
    item: { type: mongoose.Schema.Types.ObjectId, required: true },
    // Ro'yxatda ko'rsatish uchun nom (asl material keyin o'chirilsa ham qoladi)
    title: { type: String, trim: true, maxlength: 120, required: true },

    fromTeacher: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    toTeacher: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },

    status: { type: String, enum: ['pending', 'accepted', 'rejected'], default: 'pending' },

    // Qabul qilingandan keyin toTeacher'ga tegishli nusxa
    clonedItem: { type: mongoose.Schema.Types.ObjectId, default: null },
    respondedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

boardShareSchema.index({ toTeacher: 1, status: 1, createdAt: -1 });
boardShareSchema.index({ fromTeacher: 1, createdAt: -1 });

module.exports = mongoose.model('BoardShare', boardShareSchema);
module.exports.KINDS = KINDS;
