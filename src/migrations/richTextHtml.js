// src/migrations/richTextHtml.js
// Jonli viktorina savollari, jonli sessiya tarixi va interaktiv dars (slayd/mashq) matnlari
// markdown'dan HTML'ga o'tkaziladi (frontend muharriri @uiw/react-md-editor -> Jodit).
//
// Qayta ishga tushirish xavfsiz: faqat HTML bo'lmagan (birinchi belgisi "<" emas) bo'sh
// bo'lmagan matnlar o'zgartiriladi, HTML'ga o'tganlari tegilmaydi. Ma'lumot o'chirilmaydi.
// Model setter'lari chetlab o'tiladi (to'g'ridan-to'g'ri $set) — markdownToHtml o'zi tozalaydi.

const LiveQuiz = require('../modules/live-quiz/liveQuiz.model');
const LiveSession = require('../modules/live-quiz/liveSession.model');
const BoardLesson = require('../modules/board-lessons/boardLesson.model');
const { isHtml, markdownToHtml } = require('../utils/richText');

const LIVE_PREFIX = '/uploads/live-quiz/';
const LESSON_PREFIX = '/uploads/board-lessons/';

const needsConversion = (text) => typeof text === 'string' && text.trim() !== '' && !isHtml(text);

// items[i][field] markdown bo'lsa — { 'path.i.field': html } qo'shadi
const collect = (set, items, path, field, imagePrefix) => {
  (items ?? []).forEach((item, i) => {
    const value = item?.[field];
    if (needsConversion(value)) set[`${path}.${i}.${field}`] = markdownToHtml(value, { imagePrefix });
  });
};

const migrateModel = async (Model, select, buildSet, dryRun) => {
  let documents = 0;
  let fields = 0;
  let ops = [];

  const flush = async () => {
    if (!dryRun && ops.length) await Model.bulkWrite(ops, { ordered: false });
    ops = [];
  };

  for await (const doc of Model.find().select(select).lean().cursor()) {
    const set = buildSet(doc);
    const count = Object.keys(set).length;
    if (!count) continue;
    documents += 1;
    fields += count;
    ops.push({ updateOne: { filter: { _id: doc._id }, update: { $set: set } } });
    if (ops.length >= 200) await flush();
  }
  await flush();

  return { documents, fields };
};

const migrateRichTextHtml = async ({ dryRun = false } = {}) => {
  const liveQuizzes = await migrateModel(
    LiveQuiz,
    'questions.text',
    (doc) => {
      const set = {};
      collect(set, doc.questions, 'questions', 'text', LIVE_PREFIX);
      return set;
    },
    dryRun
  );

  const liveSessions = await migrateModel(
    LiveSession,
    'questions.text',
    (doc) => {
      const set = {};
      collect(set, doc.questions, 'questions', 'text', LIVE_PREFIX);
      return set;
    },
    dryRun
  );

  const boardLessons = await migrateModel(
    BoardLesson,
    'slides.body exercises.text',
    (doc) => {
      const set = {};
      collect(set, doc.slides, 'slides', 'body', LESSON_PREFIX);
      collect(set, doc.exercises, 'exercises', 'text', LESSON_PREFIX);
      return set;
    },
    dryRun
  );

  return { liveQuizzes, liveSessions, boardLessons };
};

module.exports = { migrateRichTextHtml };
