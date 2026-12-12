// src/modules/parents/parentLinkCode.model.js
// O'quvchi ota-onasiga beradigan bir martalik ulanish kodi. Har bir o'quvchida bittadan
// ko'p faol kod bo'lmaydi: yangisi yaratilsa eskisi o'rniga yoziladi. Ishlatilgach o'chiriladi,
// muddati o'tganlarini MongoDB TTL indeksi o'zi tozalaydi.

const mongoose = require('mongoose');

const CODE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 kun
// Adashtiradigan belgilar (0/O, 1/I/L) chiqarib tashlangan
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

const parentLinkCodeSchema = new mongoose.Schema(
  {
    student: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    code: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

parentLinkCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('ParentLinkCode', parentLinkCodeSchema);
module.exports.CODE_TTL_MS = CODE_TTL_MS;
module.exports.CODE_ALPHABET = CODE_ALPHABET;
module.exports.CODE_LENGTH = CODE_LENGTH;
module.exports.CODE_PATTERN = CODE_PATTERN;
