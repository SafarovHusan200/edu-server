// src/modules/parents/parentLink.model.js
// Ota-ona (role='parent') ↔ o'quvchi (role='student') bog'lanishi. Ota-ona faqat shu
// yerda bog'langan farzandlarining natijalarini ko'radi (faqat o'qish uchun).

const mongoose = require('mongoose');

// Bitta o'quvchiga ulanishi mumkin bo'lgan ota-onalar soni va bitta ota-onaning farzandlari soni
const MAX_PARENTS_PER_STUDENT = 2;
const MAX_CHILDREN_PER_PARENT = 10;

const parentLinkSchema = new mongoose.Schema(
  {
    parent: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    student: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    // 'code' — ota-ona o'quvchining kodini kiritgan; 'admin' — admin qo'lda ulagan
    via: { type: String, enum: ['code', 'admin'], required: true },
    // Kim ulagan: 'code' bo'lsa ota-onaning o'zi, 'admin' bo'lsa admin
    linkedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

parentLinkSchema.index({ parent: 1, student: 1 }, { unique: true });
parentLinkSchema.index({ student: 1 });

module.exports = mongoose.model('ParentLink', parentLinkSchema);
module.exports.MAX_PARENTS_PER_STUDENT = MAX_PARENTS_PER_STUDENT;
module.exports.MAX_CHILDREN_PER_PARENT = MAX_CHILDREN_PER_PARENT;
