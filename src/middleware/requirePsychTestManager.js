// src/middleware/requirePsychTestManager.js

const ApiError = require('../utils/ApiError');

// Psixologik testlarni boshqarish: admin/superadmin yoki sub-roli "psychologist" bo'lgan
// o'qituvchi. authenticate'dan KEYIN qo'yiladi. Sub-rol tokendan emas, bazadan o'qilgan
// req.user'dan olinadi — admin uni olib tashlasa, ruxsat keyingi so'rovdayoq yopiladi.
const requirePsychTestManager = (req, res, next) => {
  const { role, subRole } = req.user;
  const isAdmin = role === 'admin' || role === 'superadmin';
  const isPsychologist = role === 'teacher' && subRole === 'psychologist';

  if (!isAdmin && !isPsychologist) {
    return next(new ApiError(403, "Ruxsat yo'q"));
  }
  next();
};

module.exports = requirePsychTestManager;
