// Dars/kurs o'chirilganda yoki fayli almashtirilganda diskdagi fayllar tozalanishi
// (src/utils/lessonFiles.js)

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const request = require('supertest');
const app = require('../src/app');
const Lesson = require('../src/modules/lessons/lesson.model');
const Course = require('../src/modules/courses/course.model');
const { LESSONS_STORAGE_DIR, UPLOADS_ROOT } = require('../src/middleware/upload');
const { lessonHlsDir } = require('../src/utils/hlsConverter');
const { createUser, createCategory, createCourse } = require('./helpers');

const created = [];

const uniqueName = (ext) => `cleanup-test_${crypto.randomBytes(6).toString('hex')}${ext}`;

// storage/lessons'da fayl yaratadi va DB'da saqlanadigan "/uploads/lessons/<fayl>" yo'lini qaytaradi
const makeLessonFile = async (ext = '.mp4') => {
  const name = uniqueName(ext);
  const full = path.join(LESSONS_STORAGE_DIR, name);
  await fs.promises.mkdir(LESSONS_STORAGE_DIR, { recursive: true });
  await fs.promises.writeFile(full, 'fake');
  created.push(full);
  return { rawPath: `/uploads/lessons/${name}`, full };
};

const makeThumbnail = async () => {
  const name = uniqueName('.png');
  const dir = path.join(UPLOADS_ROOT, 'courses');
  const full = path.join(dir, name);
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(full, 'fake');
  created.push(full);
  return { publicPath: `/uploads/courses/${name}`, full };
};

const makeHlsDir = async (lessonId) => {
  const dir = lessonHlsDir(lessonId);
  await fs.promises.mkdir(path.join(dir, '480p'), { recursive: true });
  await fs.promises.writeFile(path.join(dir, 'master.m3u8'), '#EXTM3U\n');
  created.push(dir);
  return dir;
};

const exists = (target) => fs.existsSync(target);

const setupCourse = async (overrides = {}) => {
  const { user: teacher, token } = await createUser({ role: 'teacher' });
  const category = await createCategory();
  const course = await createCourse({ teacherId: teacher._id, categoryId: category._id, ...overrides });
  return { teacher, token, course };
};

afterAll(async () => {
  await Promise.all(created.map((p) => fs.promises.rm(p, { recursive: true, force: true })));
});

describe("Dars o'chirilganda fayllar tozalanadi", () => {
  test("DELETE /lessons/:id — asl mp4, materiallar va HLS papkasi o'chadi", async () => {
    const { token, course } = await setupCourse();
    const video = await makeLessonFile('.mp4');
    const material = await makeLessonFile('.pdf');
    const lesson = await Lesson.create({
      course: course._id,
      title: 'Dars',
      videoUrl: video.rawPath,
      videoStatus: 'ready',
      attachments: [material.rawPath],
    });
    const hlsDir = await makeHlsDir(lesson._id);

    const res = await request(app).delete(`/api/v1/lessons/${lesson._id}`).set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(exists(video.full)).toBe(false);
    expect(exists(material.full)).toBe(false);
    expect(exists(hlsDir)).toBe(false);
  });

  test("boshqa dars ham ishlatayotgan fayl o'chirilmaydi", async () => {
    const { token, course } = await setupCourse();
    const shared = await makeLessonFile('.pdf');
    const lesson = await Lesson.create({ course: course._id, title: 'A', attachments: [shared.rawPath] });
    await Lesson.create({ course: course._id, title: 'B', attachments: [shared.rawPath] });

    const res = await request(app).delete(`/api/v1/lessons/${lesson._id}`).set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(exists(shared.full)).toBe(true);
  });

  test('tashqi havola (YouTube) bo\'lsa xatosiz o\'chiriladi', async () => {
    const { token, course } = await setupCourse();
    const lesson = await Lesson.create({ course: course._id, title: 'YT', videoUrl: 'https://youtu.be/abc' });

    const res = await request(app).delete(`/api/v1/lessons/${lesson._id}`).set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(await Lesson.findById(lesson._id)).toBeNull();
  });
});

describe("Kurs o'chirilganda fayllar tozalanadi", () => {
  test("DELETE /courses/:id — barcha darslarning fayllari va kurs muqovasi o'chadi", async () => {
    const thumb = await makeThumbnail();
    const { token, course } = await setupCourse({ thumbnail: thumb.publicPath });
    const video1 = await makeLessonFile('.mp4');
    const video2 = await makeLessonFile('.mp4');
    const material = await makeLessonFile('.pdf');
    const lesson1 = await Lesson.create({ course: course._id, title: '1', videoUrl: video1.rawPath });
    const lesson2 = await Lesson.create({
      course: course._id,
      title: '2',
      videoUrl: video2.rawPath,
      attachments: [material.rawPath],
    });
    const hls1 = await makeHlsDir(lesson1._id);
    const hls2 = await makeHlsDir(lesson2._id);

    const res = await request(app).delete(`/api/v1/courses/${course._id}`).set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    for (const target of [video1.full, video2.full, material.full, hls1, hls2, thumb.full]) {
      expect(exists(target)).toBe(false);
    }
  });

  test("boshqa kurs darsi ishlatayotgan fayl va boshqa kurs muqovasi saqlanib qoladi", async () => {
    const thumb = await makeThumbnail();
    const shared = await makeLessonFile('.mp4');
    const { token, course } = await setupCourse({ thumbnail: thumb.publicPath });
    const { course: otherCourse } = await setupCourse({ thumbnail: thumb.publicPath });
    await Lesson.create({ course: course._id, title: 'A', videoUrl: shared.rawPath });
    await Lesson.create({ course: otherCourse._id, title: 'B', videoUrl: shared.rawPath });

    const res = await request(app).delete(`/api/v1/courses/${course._id}`).set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(exists(shared.full)).toBe(true);
    expect(exists(thumb.full)).toBe(true);
  });
});

describe('Fayl almashtirilganda eskisi tozalanadi', () => {
  test("POST /courses/:id/thumbnail — eski muqova o'chadi", async () => {
    const oldThumb = await makeThumbnail();
    const { token, course } = await setupCourse({ thumbnail: oldThumb.publicPath });

    const res = await request(app)
      .post(`/api/v1/courses/${course._id}/thumbnail`)
      .set('Authorization', `Bearer ${token}`)
      .attach('thumbnail', Buffer.from('fake png'), { filename: 'yangi.png', contentType: 'image/png' });

    expect(res.status).toBe(200);
    expect(exists(oldThumb.full)).toBe(false);

    const updated = await Course.findById(course._id);
    const newFull = path.join(UPLOADS_ROOT, 'courses', path.basename(updated.thumbnail));
    created.push(newFull);
    expect(exists(newFull)).toBe(true);
  });

  test("PATCH /lessons/:id — yuklangan video tashqi havolaga almashtirilsa eski mp4/HLS o'chadi, videoStatus='none'", async () => {
    const { token, course } = await setupCourse();
    const video = await makeLessonFile('.mp4');
    const lesson = await Lesson.create({ course: course._id, title: 'Dars', videoUrl: video.rawPath, videoStatus: 'ready' });
    const hlsDir = await makeHlsDir(lesson._id);

    const res = await request(app)
      .patch(`/api/v1/lessons/${lesson._id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ videoUrl: 'https://youtu.be/xyz' });

    expect(res.status).toBe(200);
    expect(exists(video.full)).toBe(false);
    expect(exists(hlsDir)).toBe(false);

    const updated = await Lesson.findById(lesson._id);
    expect(updated.videoUrl).toBe('https://youtu.be/xyz');
    expect(updated.videoStatus).toBe('none');
  });

  test("POST /lessons/:id/video — yangi video yuklanganda eski mp4 o'chadi", async () => {
    const { token, course } = await setupCourse();
    const oldVideo = await makeLessonFile('.mp4');
    const lesson = await Lesson.create({ course: course._id, title: 'Dars', videoUrl: oldVideo.rawPath });

    const res = await request(app)
      .post(`/api/v1/lessons/${lesson._id}/video`)
      .set('Authorization', `Bearer ${token}`)
      .attach('video', Buffer.from('fake mp4 bytes'), { filename: 'yangi.mp4', contentType: 'video/mp4' });

    expect(res.status).toBe(200);
    expect(exists(oldVideo.full)).toBe(false);

    const updated = await Lesson.findById(lesson._id);
    const newFull = path.join(LESSONS_STORAGE_DIR, path.basename(updated.videoUrl));
    created.push(newFull);
    expect(exists(newFull)).toBe(true);
  });
});
