// src/modules/courses/course.service.js

const mongoose = require('mongoose');
const Course = require('./course.model');
const pick = require('../../utils/pick');
const Category = require('../categories/category.model');
const Lesson = require('../lessons/lesson.model');
const Review = require('../reviews/review.model');
const Enrollment = require('../enrollment/enrollment.model');
const Payment = require('../payment/payment.model');
const Quiz = require('../quizzes/quiz.model');
const QuizAttempt = require('../quiz-attempts/quizAttempt.model');
const enrollmentService = require('../enrollment/enrollment.service');
const ApiError = require('../../utils/ApiError');
const { escapeRegex } = require('../../utils/escapeRegex');
const { getPagination, buildMeta } = require('../../utils/paginate');
const { countLessonsByCourse, countStudentsByCourse } = require('../../utils/lessonsCount');
const { signLessonMedia } = require('../../utils/mediaSigning');
const { deleteLessonFiles, deleteCourseThumbnail } = require('../../utils/lessonFiles');

// Har bir kursga lessonsCount (darslar soni) va studentsCount (yozilganlar soni)
// qo'shadi — courses plain object bo'lishi kerak (find().lean() orqali olingan)
const attachCourseCounts = async (courses) => {
  const courseIds = courses.map((c) => c._id);
  const [lessonsCountMap, studentsCountMap] = await Promise.all([
    countLessonsByCourse(courseIds),
    countStudentsByCourse(courseIds),
  ]);

  return courses.map((course) => ({
    ...course,
    lessonsCount: lessonsCountMap.get(course._id.toString()) ?? 0,
    studentsCount: studentsCountMap.get(course._id.toString()) ?? 0,
  }));
};

const SORT_STAGES = {
  newest: { createdAt: -1 },
  rating: { ratingAvg: -1 },
  price_asc: { price: 1 },
  price_desc: { price: -1 },
};

const isOwnerOrStaff = (course, userId, role) => {
  // course.teacher populate qilingan bo'lishi mumkin (to'liq hujjat) — bu holda
  // .toString() ID emas, "[object Object]" qaytaradi, shuning uchun _id'ni ajratib olamiz
  const teacherId = course.teacher?._id ?? course.teacher;
  const isOwner = teacherId?.toString() === userId?.toString();
  const isStaff = ['admin', 'superadmin'].includes(role);
  return isOwner || isStaff;
};

// Berilgan foydalanuvchi kursning to'liq kontentini (darslar matni/videosi) ko'ra oladimi?
// Bepul kurs — hammaga ochiq. Pullik kurs — faqat enroll bo'lgan student yoki egasi/admin.
const hasCourseAccess = async (course, userId, role) => {
  if (course.price === 0) return true;
  if (userId && isOwnerOrStaff(course, userId, role)) return true;
  return enrollmentService.hasActiveAccess(course._id, userId);
};

const createCourse = async ({ title, description, category, price, teacherId }) => {
  const categoryDoc = await Category.findById(category);
  if (!categoryDoc) throw new ApiError(400, "Ko'rsatilgan kategoriya topilmadi");

  return Course.create({
    title,
    description,
    category,
    teacher: teacherId,
    price: price ?? 0,
  });
};

const getCourses = async ({
  page,
  limit,
  category,
  teacher,
  search,
  sort,
  isFree,
  excludeEnrolled,
  userId,
  role,
}) => {
  const { skip, limit: pageLimit, page: currentPage } = getPagination({ page, limit });

  const isStaff = ['admin', 'superadmin'].includes(role);

  // Odatiy holda faqat published kurslar ko'rinadi. Admin/superadmin — hammasini,
  // login qilgan foydalanuvchi esa o'zining hali publish qilinmagan kurslarini ham ko'radi.
  const filter = isStaff
    ? {}
    : { $or: [{ isPublished: true }, ...(userId ? [{ teacher: userId }] : [])] };

  if (category) filter.category = category;
  if (teacher) filter.teacher = teacher;
  if (search) filter.title = { $regex: escapeRegex(search), $options: 'i' };
  if (isFree !== undefined) {
    const free = isFree === 'true' || isFree === true;
    filter.price = free ? 0 : { $gt: 0 };
  }

  // "Kurslarim" sahifasida katalogdan o'zi yozilgan kurslarni chiqarib tashlash uchun.
  // Faqat student uchun ma'noga ega (token yo'q yoki boshqa rol bo'lsa — e'tiborsiz
  // qoldiriladi, xato qaytarilmaydi) — filtr sahifalashdan OLDIN qo'llanadi, shuning
  // uchun total/totalPages to'g'ri chiqadi.
  if (excludeEnrolled && userId && role === 'student') {
    const exclude = excludeEnrolled === 'true' || excludeEnrolled === true;
    if (exclude) {
      const enrolledCourseIds = await Enrollment.find({
        student: userId,
        status: { $ne: 'cancelled' },
      }).distinct('course');

      if (enrolledCourseIds.length) {
        filter._id = { $nin: enrolledCourseIds };
      }
    }
  }

  // "popular" — yozilganlar soni bo'yicha saralanadi, bu Course hujjatida saqlanmagan
  // (Enrollment'dan hisoblanadi), shuning uchun oddiy find().sort() o'rniga aggregation
  // pipeline kerak. Qolgan sort turlari uchun oddiy find() yetarli va tezroq.
  if (sort === 'popular') {
    // Mongoose faqat find()/countDocuments() uchun stringlarni avtomatik ObjectId'ga
    // o'giradi — aggregate() $match'ida buni qo'lda qilish kerak, aks holda
    // category/teacher bo'yicha filtr aggregate'da hech narsaga mos kelmaydi
    const aggregateFilter = { ...filter };
    if (aggregateFilter.category) {
      aggregateFilter.category = new mongoose.Types.ObjectId(aggregateFilter.category);
    }
    if (aggregateFilter.teacher) {
      aggregateFilter.teacher = new mongoose.Types.ObjectId(aggregateFilter.teacher);
    }

    const [facetResult] = await Course.aggregate([
      { $match: aggregateFilter },
      {
        $lookup: {
          from: 'enrollments',
          let: { courseId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: { $and: [{ $eq: ['$course', '$$courseId'] }, { $ne: ['$status', 'cancelled'] }] },
              },
            },
            { $count: 'count' },
          ],
          as: 'enrollmentInfo',
        },
      },
      { $addFields: { enrollmentCount: { $ifNull: [{ $first: '$enrollmentInfo.count' }, 0] } } },
      { $sort: { enrollmentCount: -1 } },
      {
        $facet: {
          data: [{ $skip: skip }, { $limit: pageLimit }, { $project: { _id: 1 } }],
          totalCount: [{ $count: 'count' }],
        },
      },
    ]);

    const total = facetResult.totalCount[0]?.count ?? 0;
    const orderedIds = facetResult.data.map((c) => c._id);

    const courses = await Course.find({ _id: { $in: orderedIds } })
      .populate('category', 'name slug')
      .populate('teacher', 'name phone')
      .lean();

    const orderIndex = new Map(orderedIds.map((id, index) => [id.toString(), index]));
    courses.sort((a, b) => orderIndex.get(a._id.toString()) - orderIndex.get(b._id.toString()));

    return { courses: await attachCourseCounts(courses), meta: buildMeta(total, currentPage, pageLimit) };
  }

  const [courses, total] = await Promise.all([
    Course.find(filter)
      .populate('category', 'name slug')
      .populate('teacher', 'name phone')
      .sort(SORT_STAGES[sort] ?? { createdAt: -1 })
      .skip(skip)
      .limit(pageLimit)
      .lean(),

    Course.countDocuments(filter),
  ]);

  return { courses: await attachCourseCounts(courses), meta: buildMeta(total, currentPage, pageLimit) };
};

const getCourseById = async (courseId, userId, role, watermarkText) => {
  const course = await Course.findById(courseId)
    .populate('category', 'name slug')
    .populate('teacher', 'name phone')
    .lean();

  if (!course) throw new ApiError(404, 'Kurs topilmadi');

  if (!course.isPublished && !isOwnerOrStaff(course, userId, role)) {
    throw new ApiError(404, 'Kurs topilmadi');
  }

  const access = await hasCourseAccess(course, userId, role);

  const lessons = await Lesson.find({ course: courseId }).sort({ order: 1 }).lean();
  const lessonList = lessons.map((lesson) =>
    access
      ? signLessonMedia(lesson, userId, watermarkText)
      : {
          _id: lesson._id,
          title: lesson.title,
          order: lesson.order,
          locked: true,
        }
  );

  const [quizzesCount, studentsCount] = await Promise.all([
    Quiz.countDocuments({ targetType: 'course', targetId: courseId }),
    Enrollment.countDocuments({ course: courseId, status: { $ne: 'cancelled' } }),
  ]);

  course.lessonsCount = lessons.length;
  course.studentsCount = studentsCount;

  return { course, lessons: lessonList, hasAccess: access, quizzesCount };
};

const COURSE_UPDATABLE_FIELDS = ['title', 'description', 'category', 'price', 'isPublished'];

const updateCourse = async (courseId, userId, role, updateData) => {
  const course = await Course.findById(courseId);
  if (!course) throw new ApiError(404, 'Kurs topilmadi');

  if (!isOwnerOrStaff(course, userId, role)) {
    throw new ApiError(403, 'Siz bu kursni tahrirlay olmaysiz');
  }

  // teacher, ratingAvg/ratingCount, thumbnail (alohida endpoint) — o'zgartirilmaydi
  Object.assign(course, pick(updateData, COURSE_UPDATABLE_FIELDS));
  await course.save();
  return course;
};

const deleteCourse = async (courseId, userId, role) => {
  const course = await Course.findById(courseId);
  if (!course) throw new ApiError(404, 'Kurs topilmadi');

  if (!isOwnerOrStaff(course, userId, role)) {
    throw new ApiError(403, "Siz bu kursni o'chira olmaysiz");
  }

  const activeEnrollments = await Enrollment.countDocuments({
    course: courseId,
    status: { $ne: 'cancelled' },
  });

  if (activeEnrollments > 0) {
    throw new ApiError(
      400,
      "Bu kursga yozilgan studentlar bor, avval kursni yopilgan holatga o'tkazing"
    );
  }

  // Fayllarni tozalash uchun darslar o'chirishdan OLDIN olinadi (deleteMany hujjatlarni
  // qaytarmaydi), fayllar esa hujjatlar o'chirilgandan KEYIN o'chiriladi
  const lessons = await Lesson.find({ course: courseId }).select('_id videoUrl attachments').lean();

  await Lesson.deleteMany({ course: courseId });
  await Review.deleteMany({ course: courseId });
  await course.deleteOne();

  for (const lesson of lessons) {
    await deleteLessonFiles(lesson);
  }
  await deleteCourseThumbnail(course.thumbnail);
};

const setThumbnail = async (courseId, userId, role, publicPath) => {
  const course = await Course.findById(courseId);
  if (!course) throw new ApiError(404, 'Kurs topilmadi');

  if (!isOwnerOrStaff(course, userId, role)) {
    throw new ApiError(403, 'Siz bu kursni tahrirlay olmaysiz');
  }

  const previousThumbnail = course.thumbnail;
  course.thumbnail = publicPath;
  await course.save();

  if (previousThumbnail !== publicPath) await deleteCourseThumbnail(previousThumbnail);
  return course;
};

// GET /courses/:id/stats — teacher/admin uchun kurs bo'yicha statistika
const getCourseStats = async (courseId, userId, role) => {
  const course = await Course.findById(courseId);
  if (!course) throw new ApiError(404, 'Kurs topilmadi');

  if (!isOwnerOrStaff(course, userId, role)) {
    throw new ApiError(403, "Siz bu kurs statistikasini ko'ra olmaysiz");
  }

  const [activeCount, completedCount, totalEnrollments, revenueAgg, quizIds] = await Promise.all([
    Enrollment.countDocuments({ course: courseId, status: 'active' }),
    Enrollment.countDocuments({ course: courseId, status: 'completed' }),
    Enrollment.countDocuments({ course: courseId, status: { $ne: 'cancelled' } }),
    Payment.aggregate([
      { $match: { course: course._id, purpose: 'course', status: 'success' } },
      { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } },
    ]),
    Quiz.find({ targetType: 'course', targetId: courseId }).distinct('_id'),
  ]);

  const [quizStatsAgg] = await QuizAttempt.aggregate([
    { $match: { quiz: { $in: quizIds }, status: { $in: ['submitted', 'reviewed'] } } },
    {
      $group: {
        _id: null,
        avgScore: { $avg: '$scorePercent' },
        totalAttempts: { $sum: 1 },
        passedCount: { $sum: { $cond: ['$passed', 1, 0] } },
      },
    },
  ]);

  return {
    enrollment: {
      active: activeCount,
      completed: completedCount,
      total: totalEnrollments,
      completionRate:
        totalEnrollments > 0 ? Math.round((completedCount / totalEnrollments) * 100) : 0,
    },
    rating: {
      avg: course.ratingAvg,
      count: course.ratingCount,
    },
    revenue: {
      total: revenueAgg[0]?.total ?? 0,
      paymentCount: revenueAgg[0]?.count ?? 0,
    },
    quizzes: {
      totalQuizzes: quizIds.length,
      totalAttempts: quizStatsAgg?.totalAttempts ?? 0,
      avgScore: quizStatsAgg?.avgScore ? Math.round(quizStatsAgg.avgScore) : 0,
      passRate:
        quizStatsAgg?.totalAttempts > 0
          ? Math.round((quizStatsAgg.passedCount / quizStatsAgg.totalAttempts) * 100)
          : 0,
    },
  };
};

module.exports = {
  isOwnerOrStaff,
  hasCourseAccess,
  createCourse,
  getCourses,
  getCourseById,
  updateCourse,
  deleteCourse,
  setThumbnail,
  getCourseStats,
};
