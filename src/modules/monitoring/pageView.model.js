// src/modules/monitoring/pageView.model.js
// Frontend sahifalari qanchalik ko'p ochilayotgani — kunlik yig'indi (har bir ochilish
// alohida yozilmaydi). Kalit: (Toshkent kuni, sahifa shabloni, rol).

const mongoose = require('mongoose');

const pageViewSchema = new mongoose.Schema(
  {
    date: { type: String, required: true }, // 'YYYY-MM-DD', Toshkent
    // Shablon: /courses/:id — id'lar normalizePath() bilan almashtirilgan
    path: { type: String, required: true },
    // Ko'rgan foydalanuvchi roli; login qilmagan bo'lsa 'guest'
    role: { type: String, required: true },
    count: { type: Number, default: 0 },
  },
  { versionKey: false }
);

pageViewSchema.index({ date: 1, path: 1, role: 1 }, { unique: true });

module.exports = mongoose.model('PageView', pageViewSchema);
