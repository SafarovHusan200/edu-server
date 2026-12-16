// src/utils/escapeRegex.js
// Foydalanuvchi qidiruv matnini MongoDB $regex'ga xavfsiz qo'yish uchun: maxsus belgilar
// oddiy belgiga aylanadi. Busiz "(" kabi matn 500 xato beradi, maxsus tuzilgan
// ifoda esa bazani sekinlashtiradi (ReDoS).
const escapeRegex = (str) => String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

module.exports = { escapeRegex };
