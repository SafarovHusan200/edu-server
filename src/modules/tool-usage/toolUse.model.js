// src/modules/tool-usage/toolUse.model.js
// Super-ustoz asboblaridan foydalanish jurnali. Standart tarifdagi o'qituvchi har bir
// asbobni oyiga TOOL_MONTHLY_LIMIT marta ishlata oladi — hisob shu yozuvlar soni bo'yicha.
// Premium va admin foydalanishlari ham yoziladi (statistika uchun), lekin cheklanmaydi.

const mongoose = require('mongoose');

const TOOLS = ['live_quiz', 'typing_race', 'board_lesson', 'ai_lesson'];

const toolUseSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },

    tool: {
      type: String,
      enum: TOOLS,
      required: true,
    },

    // Nima ishga tushirildi: viktorina/dars id'si yoki "room" (Tez yoz xonasi).
    // AI dars uchun har so'rovga yangi id — har biri alohida sanaladi.
    // Bir xil ref qisqa vaqt ichida qayta ishga tushirilsa yangi urinish hisoblanmaydi.
    ref: {
      type: String,
      required: true,
    },

    // 'YYYY-MM', Toshkent kalendar oyi — oylik limit shu bo'yicha sanaladi
    month: {
      type: String,
      required: true,
    },
  },
  { timestamps: true }
);

toolUseSchema.index({ user: 1, tool: 1, month: 1 });
toolUseSchema.index({ user: 1, tool: 1, ref: 1, createdAt: -1 });

module.exports = mongoose.model('ToolUse', toolUseSchema);
module.exports.TOOLS = TOOLS;
