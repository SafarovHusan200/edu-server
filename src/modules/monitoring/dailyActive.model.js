// src/modules/monitoring/dailyActive.model.js
// Kun davomida saytni ochgan (sahifa ko'rgan) login qilgan foydalanuvchilar —
// "bugun faol foydalanuvchilar" uchun. Bir kunda bitta foydalanuvchi bitta yozuv.

const mongoose = require('mongoose');

const dailyActiveSchema = new mongoose.Schema(
  {
    date: { type: String, required: true }, // 'YYYY-MM-DD', Toshkent
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    role: { type: String, required: true },
  },
  { versionKey: false }
);

dailyActiveSchema.index({ date: 1, user: 1 }, { unique: true });

module.exports = mongoose.model('DailyActive', dailyActiveSchema);
