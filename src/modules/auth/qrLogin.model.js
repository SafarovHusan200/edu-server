// src/modules/auth/qrLogin.model.js
// Saytdagi "QR orqali kirish" sessiyasi (qrLogin.service.js'ga qarang).

const mongoose = require('mongoose');

const QR_LOGIN_STATUSES = ['pending', 'scanned', 'approved', 'rejected', 'consumed'];

const qrLoginSchema = new mongoose.Schema(
  {
    // Ochiq token — QR ichidagi bot havolasida (?start=qr_<token>) ketadi
    token: { type: String, required: true, unique: true },

    // Yopiq sir — faqat QR'ni yaratgan brauzerda turadi; JWT'ni faqat u ola oladi.
    // Bazada xom holda emas, sha256 xeshi saqlanadi
    pollSecretHash: { type: String, required: true },

    status: { type: String, enum: QR_LOGIN_STATUSES, default: 'pending' },

    // QR'ni skanerlagan Telegram foydalanuvchisi — tasdiqlash faqat undan qabul qilinadi
    telegramId: { type: Number, default: null },

    // Botda "qaysi qurilmadan kirilmoqda" deb ko'rsatish uchun
    ip: { type: String, default: null },
    userAgent: { type: String, default: null },

    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

// Muddati o'tgan sessiyalarni MongoDB bir soatdan keyin o'zi o'chiradi (statusni
// "expired" deb ko'rsatish uchun darhol o'chirilmaydi)
qrLoginSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 60 * 60 });

module.exports = mongoose.model('QrLogin', qrLoginSchema);
module.exports.QR_LOGIN_STATUSES = QR_LOGIN_STATUSES;
