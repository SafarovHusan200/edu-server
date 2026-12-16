// Direktor hisobotlari: o'quvchi/o'qituvchi ko'rsatkichlari, sinf jamlanmasi, PDF va ruxsatlar

const request = require('supertest');
const app = require('../src/app');
const Quiz = require('../src/modules/quizzes/quiz.model');
const QuizAttempt = require('../src/modules/quiz-attempts/quizAttempt.model');
const Enrollment = require('../src/modules/enrollment/enrollment.model');
const Lesson = require('../src/modules/lessons/lesson.model');
const DailyActive = require('../src/modules/monitoring/dailyActive.model');
const { getTashkentDateString } = require('../src/utils/tashkentDate');
const { createUser, createCategory, createCourse } = require('./helpers');

jest.mock('../src/bot/telegramNotifier');

const auth = (token) => ({ Authorization: `Bearer ${token}` });
const binary = (res, cb) => {
  const chunks = [];
  res.on('data', (c) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

const DAY = 24 * 60 * 60 * 1000;

const seed = async () => {
  const { token } = await createUser({ role: 'director', name: 'Direktor' });
  const { user: teacher } = await createUser({ role: 'teacher', name: 'Karimova Dilnoza' });
  const { user: ali } = await createUser({ name: 'Aliyev Ali', grade: { number: 5, letter: 'A' } });
  const { user: vali } = await createUser({ name: 'Валиев Вали', grade: { number: 5, letter: 'A' } });
  const { user: olim } = await createUser({ name: 'Olimov Olim', grade: { number: 6, letter: 'B' } });

  const category = await createCategory();
  const course = await createCourse({ teacherId: teacher._id, categoryId: category._id, isPublished: true });
  await Lesson.create([
    { course: course._id, title: '1-dars', order: 1 },
    { course: course._id, title: '2-dars', order: 2 },
  ]);
  await Enrollment.create([
    { student: ali._id, course: course._id, progress: 100, status: 'completed' },
    { student: vali._id, course: course._id, progress: 50 },
  ]);

  const quiz = await Quiz.create({
    title: 'Matematika',
    createdBy: teacher._id,
    timeLimit: 30,
    targetGrades: [{ number: 5, letter: 'A' }],
  });
  const attempt = (student, scorePercent, passed, ago = 0) => ({
    quiz: quiz._id,
    student,
    attemptNumber: 1,
    status: 'submitted',
    scorePercent,
    passed,
    submittedAt: new Date(Date.now() - ago),
  });
  await QuizAttempt.create([
    attempt(ali._id, 80, true),
    attempt(vali._id, 40, false),
    // 40 kun oldin — 30 kunlik davrga kirmaydi
    { ...attempt(olim._id, 100, true, 40 * DAY) },
  ]);

  await DailyActive.create([
    { date: getTashkentDateString(), user: ali._id, role: 'student' },
    { date: getTashkentDateString(-1), user: ali._id, role: 'student' },
    { date: getTashkentDateString(), user: teacher._id, role: 'teacher' },
  ]);

  return { token, teacher, ali, vali, olim, course, quiz };
};

describe('GET /reports', () => {
  test("sinflar jamlanmasi: o'quvchilar, faollik, o'rtacha ball va o'zlashtirish", async () => {
    const { token } = await seed();
    const res = await request(app).get('/api/v1/reports/overview').set(auth(token));
    expect(res.status).toBe(200);
    const { overview } = res.body.data;

    expect(overview.days).toBe(30);
    expect(overview.totals).toMatchObject({
      students: 3,
      activeStudents: 1,
      teachers: 1,
      activeTeachers: 1,
      attempts: 2,
      avgScore: 60,
    });
    expect(overview.classes.map((c) => c.label)).toEqual(['5-A', '6-B']);
    expect(overview.classes[0]).toMatchObject({
      students: 2,
      activeStudents: 1,
      attempts: 2,
      avgScore: 60,
      avgProgress: 75,
    });
    expect(overview.classes[1]).toMatchObject({ students: 1, attempts: 0, avgScore: null });

    // 90 kunlik davrda eski urinish ham hisoblanadi
    const wide = await request(app).get('/api/v1/reports/overview?days=90').set(auth(token));
    expect(wide.body.data.overview.totals.attempts).toBe(3);
  });

  test("o'quvchilar ro'yxati sinf filtri bilan va bitta o'quvchi hisoboti", async () => {
    const { token, ali } = await seed();
    const list = await request(app).get('/api/v1/reports/students?gradeNumber=5&gradeLetter=A').set(auth(token));
    expect(list.status).toBe(200);
    expect(list.body.data.meta.total).toBe(2);
    const aliRow = list.body.data.students.find((s) => s._id === String(ali._id));
    expect(aliRow).toMatchObject({
      attempts: 1,
      avgScore: 80,
      passed: 1,
      courses: 1,
      avgProgress: 100,
      completedCourses: 1,
      activeDays: 2,
    });

    const detail = await request(app).get(`/api/v1/reports/students/${ali._id}`).set(auth(token));
    expect(detail.status).toBe(200);
    const { report } = detail.body.data;
    expect(report.attempts[0]).toMatchObject({ scorePercent: 80, passed: true, quiz: { title: 'Matematika', teacher: 'Karimova Dilnoza' } });
    expect(report.courses[0]).toMatchObject({ progress: 100, status: 'completed' });
  });

  test("o'qituvchi: kontent, o'quvchilari natijasi va faollik", async () => {
    const { token, teacher, quiz } = await seed();
    const list = await request(app).get('/api/v1/reports/teachers').set(auth(token));
    expect(list.status).toBe(200);
    expect(list.body.data.teachers[0]).toMatchObject({
      courses: 1,
      publishedCourses: 1,
      lessons: 2,
      quizzes: 1,
      courseStudents: 2,
      avgCourseProgress: 75,
      quizAttempts: 2,
      quizStudents: 2,
      avgQuizScore: 60,
      passRate: 50,
      activeDays: 1,
    });

    const detail = await request(app).get(`/api/v1/reports/teachers/${teacher._id}`).set(auth(token));
    expect(detail.body.data.report.quizzes[0]).toMatchObject({
      _id: String(quiz._id),
      attempts: 2,
      students: 2,
      avgScore: 60,
      passRate: 50,
      targetGrades: ['5-A'],
    });
    expect(detail.body.data.report.courses[0]).toMatchObject({ lessons: 2, students: 2, completed: 1, avgProgress: 75 });
  });

  test('barcha PDF hisobotlar yuklanadi', async () => {
    const { token, ali, teacher } = await seed();
    const paths = [
      '/api/v1/reports/overview/export',
      '/api/v1/reports/students/export?gradeNumber=5',
      `/api/v1/reports/students/${ali._id}/export`,
      '/api/v1/reports/teachers/export',
      `/api/v1/reports/teachers/${teacher._id}/export`,
    ];
    for (const path of paths) {
      const res = await request(app).get(path).set(auth(token)).buffer(true).parse(binary);
      expect([path, res.status]).toEqual([path, 200]);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.body.subarray(0, 5).toString()).toBe('%PDF-');
    }
  });

  test("ruxsatlar: o'qituvchi, o'quvchi va admin kira olmaydi; direktor admin bo'limiga kira olmaydi", async () => {
    const { token: directorToken, ali } = await seed();
    const { token: teacherToken } = await createUser({ role: 'teacher' });
    const { token: studentToken } = await createUser();
    const { token: adminToken } = await createUser({ role: 'admin' });

    expect((await request(app).get('/api/v1/reports/overview').set(auth(teacherToken))).status).toBe(403);
    expect((await request(app).get('/api/v1/reports/overview').set(auth(adminToken))).status).toBe(403);
    expect((await request(app).get('/api/v1/reports/students').set(auth(studentToken))).status).toBe(403);
    expect((await request(app).get('/api/v1/users').set(auth(directorToken))).status).toBe(403);
    expect((await request(app).get('/api/v1/stats/admin').set(auth(directorToken))).status).toBe(403);

    // O'quvchi ID'si o'qituvchi hisobotida — 404
    expect((await request(app).get(`/api/v1/reports/teachers/${ali._id}`).set(auth(directorToken))).status).toBe(404);
    expect((await request(app).get('/api/v1/reports/overview?days=5').set(auth(directorToken))).status).toBe(422);
  });

  test("superadmin direktor accountini ocha oladi, ro'yxatdan o'tishda esa direktor tanlab bo'lmaydi", async () => {
    const { token } = await createUser({ role: 'superadmin' });
    const created = await request(app)
      .post('/api/v1/users')
      .set(auth(token))
      .send({ name: 'Yangi Direktor', phone: '998900000777', password: 'secret123', role: 'director' });
    expect(created.status).toBe(201);

    const login = await request(app).post('/api/v1/auth/login').send({ phone: '998900000777', password: 'secret123' });
    expect(login.status).toBe(200);

    const register = await request(app)
      .post('/api/v1/auth/register')
      .send({ name: 'Soxta', phone: '998900000778', password: 'secret123', role: 'director' });
    expect(register.status).toBe(422);
  });
});
