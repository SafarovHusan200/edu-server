// scripts/cleanupOrphanLessonFiles.js
// 2026-11-29 tuzatishidan OLDIN dars/kurs o'chirilganda diskda qolib ketgan fayllarni
// topadi va o'chiradi (src/utils/lessonFiles.js). Bazadagi hech bir hujjat havola
// qilmaydigan fayllar "egasiz" hisoblanadi:
//   storage/lessons/<fayl>   — Lesson.videoUrl / Lesson.attachments'da yo'q
//   storage/hls/<lessonId>/  — bunday _id'li Lesson yo'q
//   uploads/courses/<fayl>   — Course.thumbnail'da yo'q
//
// Hozirgina yuklanayotgan fayllar (multer faylni bazaga yozilishidan oldin saqlaydi) va
// konvertatsiya qilinayotgan HLS papkalari tegilmasligi uchun --min-age soatdan (standart:
// 24) yangi fayllar o'tkazib yuboriladi.
//
// Ishlatilishi:
//   node scripts/cleanupOrphanLessonFiles.js                 — faqat ro'yxat va hajmni ko'rsatadi
//   node scripts/cleanupOrphanLessonFiles.js --yes           — haqiqatan o'chiradi
//   node scripts/cleanupOrphanLessonFiles.js --min-age=48    — 48 soatdan eski fayllar
//
// MUHIM: .env'dagi MONGO_URI haqiqiy (production) bazaga ulanganiga ishonch hosil qiling.
// Noto'g'ri/bo'sh bazaga ulansa, barcha fayllar egasiz ko'rinadi — shuning uchun bazada
// birorta ham dars yoki kurs bo'lmasa, skript --force'siz hech narsa o'chirmaydi.

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const Lesson = require('../src/modules/lessons/lesson.model');
const Course = require('../src/modules/courses/course.model');
const { LESSONS_STORAGE_DIR } = require('../src/middleware/upload');
const { HLS_STORAGE_DIR } = require('../src/utils/hlsConverter');
const { LESSON_FILE_PREFIX } = require('../src/utils/mediaSigning');
const { COURSE_THUMBNAIL_PREFIX, COURSE_THUMBNAILS_DIR } = require('../src/utils/lessonFiles');

const parseMinAgeHours = () => {
  const arg = process.argv.find((a) => a.startsWith('--min-age='));
  if (!arg) return 24;
  const value = Number(arg.split('=')[1]);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error("--min-age musbat son (soat) bo'lishi kerak, masalan --min-age=24");
  }
  return value;
};

const formatSize = (bytes) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
};

const dirSize = (dir) => {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirSize(full) : fs.statSync(full).size;
  }
  return total;
};

// Papka ichidagi eng yangi o'zgarish vaqti (HLS konvertatsiyasi hali davom etayotgan
// bo'lsa, ichidagi segmentlar yangi bo'ladi)
const newestMtime = (target) => {
  const stat = fs.statSync(target);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = stat.mtimeMs;
  for (const entry of fs.readdirSync(target)) {
    newest = Math.max(newest, newestMtime(path.join(target, entry)));
  }
  return newest;
};

const listEntries = (dir, { directories }) => {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => (directories ? entry.isDirectory() : entry.isFile()))
    .map((entry) => entry.name);
};

// Bitta papka bo'yicha egasiz elementlarni topadi
const findOrphans = ({ dir, directories, isReferenced, cutoffMs }) => {
  const orphans = [];
  let skippedRecent = 0;

  for (const name of listEntries(dir, { directories })) {
    if (isReferenced(name)) continue;
    const full = path.join(dir, name);
    if (newestMtime(full) > cutoffMs) {
      skippedRecent += 1;
      continue;
    }
    const size = directories ? dirSize(full) : fs.statSync(full).size;
    orphans.push({ name, full, size, directories });
  }

  return { orphans, skippedRecent };
};

async function main() {
  const confirmed = process.argv.includes('--yes');
  const force = process.argv.includes('--force');
  const minAgeHours = parseMinAgeHours();
  const cutoffMs = Date.now() - minAgeHours * 60 * 60 * 1000;

  await mongoose.connect(process.env.MONGO_URI);
  console.log(`✅ Bazaga ulandi: ${mongoose.connection.name}\n`);

  const [lessons, courses] = await Promise.all([
    Lesson.find({}).select('_id videoUrl attachments').lean(),
    Course.find({}).select('thumbnail').lean(),
  ]);

  console.log(`ℹ️  Bazada: ${lessons.length} ta dars, ${courses.length} ta kurs`);
  console.log(`ℹ️  ${minAgeHours} soatdan yangi fayllar tekshirilmaydi\n`);

  const referencedLessonFiles = new Set();
  const lessonIds = new Set();
  for (const lesson of lessons) {
    lessonIds.add(String(lesson._id));
    for (const raw of [lesson.videoUrl, ...(lesson.attachments || [])]) {
      if (typeof raw === 'string' && raw.startsWith(LESSON_FILE_PREFIX)) {
        referencedLessonFiles.add(path.basename(raw));
      }
    }
  }

  const referencedThumbnails = new Set(
    courses
      .map((c) => c.thumbnail)
      .filter((t) => typeof t === 'string' && t.startsWith(COURSE_THUMBNAIL_PREFIX))
      .map((t) => path.basename(t))
  );

  const groups = [
    {
      label: 'storage/lessons (asl video va materiallar)',
      ...findOrphans({
        dir: LESSONS_STORAGE_DIR,
        directories: false,
        isReferenced: (name) => referencedLessonFiles.has(name),
        cutoffMs,
      }),
    },
    {
      label: 'storage/hls (HLS papkalari)',
      ...findOrphans({
        dir: HLS_STORAGE_DIR,
        directories: true,
        isReferenced: (name) => lessonIds.has(name),
        cutoffMs,
      }),
    },
    {
      label: 'uploads/courses (kurs muqovalari)',
      ...findOrphans({
        dir: COURSE_THUMBNAILS_DIR,
        directories: false,
        isReferenced: (name) => referencedThumbnails.has(name),
        cutoffMs,
      }),
    },
  ];

  let totalCount = 0;
  let totalSize = 0;

  for (const group of groups) {
    const groupSize = group.orphans.reduce((sum, o) => sum + o.size, 0);
    totalCount += group.orphans.length;
    totalSize += groupSize;

    console.log(`📁 ${group.label}: ${group.orphans.length} ta egasiz (${formatSize(groupSize)})`);
    for (const orphan of group.orphans) {
      console.log(`   - ${orphan.name}${orphan.directories ? '/' : ''} (${formatSize(orphan.size)})`);
    }
    if (group.skippedRecent) {
      console.log(`   ⏭  ${group.skippedRecent} ta yangi element o'tkazib yuborildi`);
    }
    console.log('');
  }

  if (!totalCount) {
    console.log("🎉 Egasiz fayl topilmadi — tozalash shart emas.");
    await mongoose.disconnect();
    return;
  }

  console.log(`📊 Jami: ${totalCount} ta, ${formatSize(totalSize)}\n`);

  if (!confirmed) {
    console.log("ℹ️  Hech narsa o'chirilmadi (quruq ishga tushirish). O'chirish uchun oxiriga --yes qo'shing.");
    await mongoose.disconnect();
    return;
  }

  if ((!lessons.length || !courses.length) && !force) {
    console.log(
      "⛔ Bazada dars yoki kurs umuman yo'q — MONGO_URI noto'g'ri bazaga ulangan bo'lishi mumkin.\n" +
        "   Hech narsa o'chirilmadi. Rostdan ham shunday bo'lsa, --yes --force bilan qayta ishga tushiring."
    );
    await mongoose.disconnect();
    process.exitCode = 1;
    return;
  }

  console.log("🔧 O'chirilyapti...");
  let deleted = 0;
  for (const group of groups) {
    for (const orphan of group.orphans) {
      try {
        await fs.promises.rm(orphan.full, { recursive: true, force: true });
        deleted += 1;
      } catch (error) {
        console.error(`  ❌ ${orphan.full}: ${error.message}`);
      }
    }
  }

  console.log(`\n🎉 ${deleted} ta element o'chirildi, ~${formatSize(totalSize)} bo'shadi.`);
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error('❌ Xato:', error.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
