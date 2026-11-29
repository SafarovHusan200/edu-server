// src/modules/lessons/lesson.service.js

const path = require('path');
const Lesson = require('./lesson.model');
const pick = require('../../utils/pick');
const Course = require('../courses/course.model');
const Enrollment = require('../enrollment/enrollment.model');
const User = require('../users/user.model');
const { changeDiamonds } = require('../diamond-ledger/diamondLedger.service');
const courseService = require('../courses/course.service');
const notificationService = require('../notifications/notification.service');
const certificateService = require('../certificates/certificate.service');
const ApiError = require('../../utils/ApiError');
const { LESSON_COMPLETE_REWARD } = require('../../config/gamification');
const { applyDiamondMultiplier } = require('../../utils/diamonds');
const { frontendLinks } = require('../../config/frontendLinks');
const { LESSONS_STORAGE_DIR } = require('../../middleware/upload');
const { signLessonMedia } = require('../../utils/mediaSigning');
const { convertLessonVideo } = require('../../utils/hlsConverter');
const { deleteLessonFiles, deleteLessonStorageFile, deleteHlsDir, isLessonStoragePath } = require('../../utils/lessonFiles');
const { enqueueConversion } = require('../../utils/conversionQueue');

// setVideo'da yangi mp4 yuklangandan keyin fonda (navbatda) HLS+AES-128'ga o'tkazadi.
// Natija lesson.videoStatus="ready"/"failed" sifatida DB'ga yoziladi — javob tayyor
// bo'lgandan keyin keyingi GET /lessons/:id so'rovida avtomatik aks etadi.
const queueHlsConversion = (lessonId, sourceAbsolutePath) => {
  // Testlarda ffmpeg odatda o'rnatilmagan va bu fon ishi deterministik bo'lmagan tarzda
  // DB'ni o'zgartirib yuboradi — shuning uchun test muhitida butunlay o'tkazib yuboriladi.
  // hls.controller.js testlari (tests/hls.test.js) videoStatus:"ready" holatini va kerakli
  // fayllarni to'g'ridan-to'g'ri (ffmpeg'siz) tayyorlab qo'yadi.
  if (process.env.NODE_ENV === 'test') return;

  enqueueConversion(async () => {
    try {
      await convertLessonVideo(lessonId, sourceAbsolutePath);
      await Lesson.findByIdAndUpdate(lessonId, { videoStatus: 'ready' });
    } catch (error) {
      console.error(`Dars ${lessonId} videosini HLS'ga o'tkazishda xato:`, error.message);
      await Lesson.findByIdAndUpdate(lessonId, { videoStatus: 'failed' });
    }
  });
};

const findCourseOrThrow = async (courseId) => {
  const course = await Course.findById(courseId);
  if (!course) throw new ApiError(404, 'Kurs topilmadi');
  return course;
};

// Kursga dars qo'shilsa/o'chirilsa, darslar soni (maxraj) o'zgaradi — shu kursdagi
// (bekor qilinmagan) barcha enrollment'larning progress'i qayta hisoblanadi
const recalcProgressForCourse = async (courseId) => {
  const totalLessons = await Lesson.countDocuments({ course: courseId });
  const enrollments = await Enrollment.find({ course: courseId, status: { $ne: 'cancelled' } });

  await Promise.all(
    enrollments.map((enrollment) => {
      const progress =
        totalLessons > 0 ? Math.round((enrollment.completedLessons.length / totalLessons) * 100) : 0;
      if (progress === enrollment.progress) return null;
      enrollment.progress = progress;
      return enrollment.save();
    })
  );
};

const createLesson = async (
  courseId,
  userId,
  role,
  { title, description, content, videoUrl, order, durationMinutes }
) => {
  const course = await findCourseOrThrow(courseId);

  if (!courseService.isOwnerOrStaff(course, userId, role)) {
    throw new ApiError(403, 'Siz bu kursga dars qo\'sha olmaysiz');
  }

  const lesson = await Lesson.create({
    course: courseId,
    title,
    description,
    content,
    videoUrl,
    order,
    durationMinutes,
  });

  await recalcProgressForCourse(courseId);

  return lesson;
};

// GET /courses/:id/lessons — ruxsatga qarab to'liq yoki qulflangan ko'rinishda qaytaradi.
// Qulflanmagan darslarda videoUrl/attachments xom yo'l o'rniga imzolangan havola bo'ladi.
const getLessonsByCourse = async (courseId, userId, role, watermarkText) => {
  const course = await findCourseOrThrow(courseId);
  const access = await courseService.hasCourseAccess(course, userId, role);

  const lessons = await Lesson.find({ course: courseId }).sort({ order: 1 }).lean();

  return lessons.map((lesson) =>
    access
      ? signLessonMedia(lesson, userId, watermarkText)
      : { _id: lesson._id, title: lesson.title, order: lesson.order, course: lesson.course, locked: true }
  );
};

const getLessonById = async (lessonId, userId, role, watermarkText) => {
  const lesson = await Lesson.findById(lessonId).lean();
  if (!lesson) throw new ApiError(404, 'Dars topilmadi');

  const course = await findCourseOrThrow(lesson.course);
  const access = await courseService.hasCourseAccess(course, userId, role);

  if (!access) {
    return { _id: lesson._id, title: lesson.title, order: lesson.order, course: lesson.course, locked: true };
  }

  return signLessonMedia(lesson, userId, watermarkText);
};

// course (darsni boshqa kursga ko'chirish), attachments/videoStatus (yuklash endpointlari) —
// o'zgartirilmaydi. videoUrl faqat tashqi havola (YouTube va h.k.) yoki null bo'lishi mumkin:
// /uploads/lessons/... yo'lini qo'lda yozib, boshqa kursning himoyalangan videosini o'z
// (masalan bepul) darsiga ulab bo'lmasligi uchun
const LESSON_UPDATABLE_FIELDS = ['title', 'description', 'content', 'order', 'durationMinutes', 'videoUrl'];
const isExternalUrl = (value) => typeof value === 'string' && /^https?:\/\//i.test(value.trim());

const updateLesson = async (lessonId, userId, role, updateData) => {
  const lesson = await Lesson.findById(lessonId);
  if (!lesson) throw new ApiError(404, 'Dars topilmadi');

  const course = await findCourseOrThrow(lesson.course);
  if (!courseService.isOwnerOrStaff(course, userId, role)) {
    throw new ApiError(403, 'Siz bu darsni tahrirlay olmaysiz');
  }

  const changes = pick(updateData, LESSON_UPDATABLE_FIELDS);
  if ('videoUrl' in changes && changes.videoUrl !== lesson.videoUrl) {
    if (changes.videoUrl !== null && !isExternalUrl(changes.videoUrl)) {
      throw new ApiError(400, "videoUrl to'liq havola (https://...) bo'lishi kerak — fayl yuklash uchun alohida endpoint bor");
    }
  }

  const previousVideoUrl = lesson.videoUrl;
  const videoReplaced = 'videoUrl' in changes && changes.videoUrl !== previousVideoUrl;
  // O'zimiz yuklagan video tashqi havola/null bilan almashtirilsa, eski HLS endi
  // ishlatilmaydi — aks holda videoStatus="ready" bo'lib qolib, yangi havola o'rniga
  // eski (o'chiriladigan) HLS qaytarilardi
  if (videoReplaced && isLessonStoragePath(previousVideoUrl)) {
    lesson.videoStatus = 'none';
  }

  Object.assign(lesson, changes);
  await lesson.save();

  if (videoReplaced && isLessonStoragePath(previousVideoUrl)) {
    await deleteLessonStorageFile(previousVideoUrl);
    await deleteHlsDir(lesson._id);
  }

  return lesson;
};

// PATCH /courses/:id/lessons/reorder — darslarni sudrab tartiblash (drag & drop) uchun.
// lessonIds — kursdagi barcha darslarning ID'lari, yangi tartibda. Ro'yxat kursdagi
// darslar bilan AYNAN bir xil to'plam bo'lishi shart (yo'q qolgan/ortiqcha bo'lmasligi uchun).
const reorderLessons = async (courseId, userId, role, lessonIds) => {
  const course = await findCourseOrThrow(courseId);

  if (!courseService.isOwnerOrStaff(course, userId, role)) {
    throw new ApiError(403, "Siz bu kursning darslarini tartiblay olmaysiz");
  }

  const existingLessons = await Lesson.find({ course: courseId }).select('_id');
  const existingIds = new Set(existingLessons.map((l) => l._id.toString()));
  const providedIds = lessonIds.map(String);

  const sameSet =
    existingIds.size === providedIds.length &&
    providedIds.every((id) => existingIds.has(id)) &&
    new Set(providedIds).size === providedIds.length;

  if (!sameSet) {
    throw new ApiError(
      400,
      "lessonIds kursdagi barcha darslarni, aynan bittadan va takrorlanmasdan o'z ichiga olishi kerak"
    );
  }

  await Promise.all(
    providedIds.map((lessonId, index) => Lesson.findByIdAndUpdate(lessonId, { order: index }))
  );

  return Lesson.find({ course: courseId }).sort({ order: 1 });
};

const deleteLesson = async (lessonId, userId, role) => {
  const lesson = await Lesson.findById(lessonId);
  if (!lesson) throw new ApiError(404, 'Dars topilmadi');

  const course = await findCourseOrThrow(lesson.course);
  if (!courseService.isOwnerOrStaff(course, userId, role)) {
    throw new ApiError(403, "Siz bu darsni o'chira olmaysiz");
  }

  await lesson.deleteOne();
  await deleteLessonFiles(lesson);
  await recalcProgressForCourse(course._id);
};

const addMaterial = async (lessonId, userId, role, publicPath) => {
  const lesson = await Lesson.findById(lessonId);
  if (!lesson) throw new ApiError(404, 'Dars topilmadi');

  const course = await findCourseOrThrow(lesson.course);
  if (!courseService.isOwnerOrStaff(course, userId, role)) {
    throw new ApiError(403, 'Siz bu darsni tahrirlay olmaysiz');
  }

  lesson.attachments.push(publicPath);
  await lesson.save();
  return lesson;
};

// POST /lessons/:id/video — darsning ASOSIY videosini yuklash (lesson.videoUrl'ni
// belgilaydi). addMaterial'dan farqli: attachments'ga qo'shilmaydi, va eski video
// fayl bo'lsa (tashqi havola emas, o'zimiz yuklagan bo'lsa) almashtirishda o'chiriladi.
const setVideo = async (lessonId, userId, role, publicPath, durationMinutes) => {
  const lesson = await Lesson.findById(lessonId);
  if (!lesson) throw new ApiError(404, 'Dars topilmadi');

  const course = await findCourseOrThrow(lesson.course);
  if (!courseService.isOwnerOrStaff(course, userId, role)) {
    throw new ApiError(403, 'Siz bu darsni tahrirlay olmaysiz');
  }

  const previousVideoUrl = lesson.videoUrl;
  lesson.videoUrl = publicPath;
  lesson.videoStatus = 'processing';
  if (durationMinutes !== undefined) {
    lesson.durationMinutes = durationMinutes;
  }

  await lesson.save();

  // Eski fayl yangi videoUrl saqlangandan KEYIN o'chiriladi — deleteLessonStorageFile
  // boshqa hujjat hali ham shu faylga havola qilmayotganini bazadan tekshiradi
  if (previousVideoUrl !== publicPath) await deleteLessonStorageFile(previousVideoUrl);
  await deleteHlsDir(lesson._id);

  const absolutePath = path.join(LESSONS_STORAGE_DIR, path.basename(publicPath));
  queueHlsConversion(lesson._id, absolutePath);

  return lesson;
};

// POST /lessons/:id/complete — student darsni tugatgani uchun diamond oladi (idempotent)
const completeLesson = async (lessonId, studentId) => {
  const lesson = await Lesson.findById(lessonId);
  if (!lesson) throw new ApiError(404, 'Dars topilmadi');

  const course = await findCourseOrThrow(lesson.course);
  const access = await courseService.hasCourseAccess(course, studentId, 'student');
  if (!access) throw new ApiError(403, 'Sizda bu darsga kirish huquqi yo\'q');

  let enrollment = await Enrollment.findOne({ student: studentId, course: course._id });

  if (!enrollment) {
    // Faqat bepul kursda enrollmentsiz kirish mumkin — shu yerda yaratib olamiz
    enrollment = await Enrollment.create({ student: studentId, course: course._id });
  }

  const alreadyCompleted = enrollment.completedLessons.some(
    (entry) => entry.lesson.toString() === lessonId.toString()
  );

  if (alreadyCompleted) {
    return { enrollment, alreadyCompleted: true };
  }

  enrollment.completedLessons.push({ lesson: lessonId });

  const totalLessons = await Lesson.countDocuments({ course: course._id });
  enrollment.progress = totalLessons > 0
    ? Math.round((enrollment.completedLessons.length / totalLessons) * 100)
    : 0;

  const justCompletedCourse =
    enrollment.status !== 'completed' && enrollment.completedLessons.length >= totalLessons;

  if (justCompletedCourse) {
    enrollment.status = 'completed';
  }

  await enrollment.save();

  const student = await User.findById(studentId).select('tarif');
  const diamondAmount = applyDiamondMultiplier(LESSON_COMPLETE_REWARD, student?.tarif);
  await changeDiamonds({
    userId: studentId,
    delta: diamondAmount,
    source: 'lesson',
    ref: { kind: 'lesson', id: lesson._id, title: lesson.title ?? null },
  });

  await notificationService.createNotification({
    userId: studentId,
    type: 'lesson',
    title: '💎 Diamond qo\'lga kiritdingiz!',
    message: `📖 Kurs: "${course.title}"\n✅ Dars: "${lesson.title}"\n💎 Mukofot: ${diamondAmount} diamond`,
    meta: { lessonId: lesson._id, courseId: course._id, diamonds: diamondAmount },
    url: frontendLinks.course(course._id),
    buttonText: '📖 Davom etish',
  });

  if (justCompletedCourse) {
    await certificateService.issueCertificate(studentId, course._id);
  }

  return { enrollment, alreadyCompleted: false };
};

module.exports = {
  createLesson,
  getLessonsByCourse,
  getLessonById,
  updateLesson,
  reorderLessons,
  deleteLesson,
  addMaterial,
  setVideo,
  completeLesson,
};
