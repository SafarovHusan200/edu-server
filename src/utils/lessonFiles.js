// src/utils/lessonFiles.js
// Dars/kurs o'chirilganda yoki fayli almashtirilganda diskdagi fayllarni tozalash.
// Oldin deleteLesson faqat HLS papkasini, deleteCourse esa hech narsani o'chirmas edi —
// asl mp4, materiallar va kurs muqovalari diskda egasiz qolib ketardi.
//
// Har bir fayl o'chirishdan OLDIN bazada boshqa hujjat hali ham shu yo'lga havola
// qilmayotgani tekshiriladi — shuning uchun bu funksiyalar hujjat o'chirilgandan/
// saqlangandan KEYIN chaqirilishi kerak. Xatolar faqat log qilinadi: fayl tozalanmay
// qolsa ham asosiy amal (o'chirish/yangilash) muvaffaqiyatli tugashi kerak.

const fs = require('fs');
const path = require('path');
const Lesson = require('../modules/lessons/lesson.model');
const Course = require('../modules/courses/course.model');
const { UPLOADS_ROOT, LESSONS_STORAGE_DIR } = require('../middleware/upload');
const { LESSON_FILE_PREFIX } = require('./mediaSigning');
const { lessonHlsDir } = require('./hlsConverter');

const COURSE_THUMBNAIL_PREFIX = '/uploads/courses/';
const COURSE_THUMBNAILS_DIR = path.join(UPLOADS_ROOT, 'courses');

const logError = (message, error) => console.error(`${message}:`, error.message);

const removeFile = async (absolutePath) => {
  try {
    await fs.promises.unlink(absolutePath);
  } catch (error) {
    if (error.code !== 'ENOENT') logError("Faylni o'chirishda xato", error);
  }
};

const isLessonStoragePath = (value) => typeof value === 'string' && value.startsWith(LESSON_FILE_PREFIX);

// "/uploads/lessons/<fayl>" -> storage/lessons/<fayl>. Boshqa dars shu faylga hali ham
// havola qilsa (videoUrl yoki attachments orqali) — o'chirilmaydi. Tashqi havolalar
// (YouTube va h.k.) e'tiborsiz qoldiriladi.
const deleteLessonStorageFile = async (rawPath) => {
  if (!isLessonStoragePath(rawPath)) return;

  const stillUsed = await Lesson.exists({ $or: [{ videoUrl: rawPath }, { attachments: rawPath }] });
  if (stillUsed) return;

  await removeFile(path.join(LESSONS_STORAGE_DIR, path.basename(rawPath)));
};

const deleteHlsDir = async (lessonId) => {
  try {
    await fs.promises.rm(lessonHlsDir(lessonId), { recursive: true, force: true });
  } catch (error) {
    logError("HLS papkasini o'chirishda xato", error);
  }
};

// Bazadan o'chirilgan darsning barcha fayllari: asosiy video, materiallar, HLS papkasi
const deleteLessonFiles = async (lesson) => {
  try {
    const rawPaths = [lesson.videoUrl, ...(lesson.attachments || [])];
    await Promise.all(rawPaths.map(deleteLessonStorageFile));
    await deleteHlsDir(lesson._id);
  } catch (error) {
    logError(`Dars ${lesson._id} fayllarini tozalashda xato`, error);
  }
};

// Kurs muqovasi (uploads/courses/<fayl>) — boshqa kurs shu rasmni ishlatmasa o'chiriladi
const deleteCourseThumbnail = async (thumbnail) => {
  if (typeof thumbnail !== 'string' || !thumbnail.startsWith(COURSE_THUMBNAIL_PREFIX)) return;

  try {
    const stillUsed = await Course.exists({ thumbnail });
    if (stillUsed) return;
    await removeFile(path.join(COURSE_THUMBNAILS_DIR, path.basename(thumbnail)));
  } catch (error) {
    logError("Kurs muqovasini o'chirishda xato", error);
  }
};

module.exports = {
  deleteLessonStorageFile,
  deleteLessonFiles,
  deleteHlsDir,
  deleteCourseThumbnail,
  isLessonStoragePath,
  COURSE_THUMBNAIL_PREFIX,
  COURSE_THUMBNAILS_DIR,
};
