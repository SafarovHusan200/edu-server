const mongoose = require('mongoose');
const LiveQuiz = require('../src/modules/live-quiz/liveQuiz.model');
const LiveSession = require('../src/modules/live-quiz/liveSession.model');
const BoardLesson = require('../src/modules/board-lessons/boardLesson.model');
const { migrateRichTextHtml } = require('../src/migrations/richTextHtml');

// Eski yozuvlar model setter'isiz (to'g'ridan-to'g'ri kolleksiyaga) qo'yiladi — bazadagi
// haqiqiy markdown holatini takrorlash uchun
const owner = new mongoose.Types.ObjectId();

const seed = async () => {
  await LiveQuiz.collection.insertOne({
    title: 'Eski viktorina',
    createdBy: owner,
    questions: [
      { text: '**Rasmga** qarang:\n![shakl](/uploads/live-quiz/1.png)', options: ['a', 'b'], correctIndex: 0 },
      { text: '<p>Allaqachon HTML</p>', options: ['a', 'b'], correctIndex: 1 },
      { text: 'Tashqi ![x](https://evil.example/x.png) rasm', options: ['a', 'b'], correctIndex: 0 },
    ],
  });
  await LiveSession.collection.insertOne({
    quiz: new mongoose.Types.ObjectId(),
    host: owner,
    sessionId: 'abc',
    pin: '123456',
    quizTitle: 'Eski',
    questions: [{ text: '2 < 3 *rost*', options: ['a', 'b'], correctIndex: 0 }],
  });
  await BoardLesson.collection.insertOne({
    title: 'Eski dars',
    createdBy: owner,
    slides: [
      { title: 'Kirish', body: "- birinchi\n- **ikkinchi**", layout: 'text' },
      { title: 'Rasm', body: '', layout: 'text' },
    ],
    exercises: [{ text: '1/2 + 1/2 = ?', options: ['1', '2'], correctIndex: 0 }],
  });
};

describe('Migratsiya: markdown -> HTML', () => {
  test('eski markdown HTML ga o`tadi, HTML va bo`sh matnlar tegilmaydi, qayta ishga tushirish xavfsiz', async () => {
    await seed();

    const dry = await migrateRichTextHtml({ dryRun: true });
    expect(dry).toEqual({
      liveQuizzes: { documents: 1, fields: 2 },
      liveSessions: { documents: 1, fields: 1 },
      boardLessons: { documents: 1, fields: 2 },
    });
    // Sinov rejimi hech narsa yozmaydi
    const untouched = await LiveQuiz.collection.findOne({});
    expect(untouched.questions[0].text).toMatch(/^\*\*Rasmga/);

    await migrateRichTextHtml();

    const quiz = await LiveQuiz.collection.findOne({});
    expect(quiz.questions[0].text).toBe(
      '<p><strong>Rasmga</strong> qarang:<br /><img src="/uploads/live-quiz/1.png" alt="shakl" /></p>'
    );
    expect(quiz.questions[1].text).toBe('<p>Allaqachon HTML</p>');
    // Tashqi rasm ko'chirishda olib tashlanadi
    expect(quiz.questions[2].text).toBe('<p>Tashqi  rasm</p>');

    const session = await LiveSession.collection.findOne({});
    expect(session.questions[0].text).toBe('<p>2 &lt; 3 <em>rost</em></p>');

    const lesson = await BoardLesson.collection.findOne({});
    expect(lesson.slides[0].body).toBe('<ul>\n<li>birinchi</li>\n<li><strong>ikkinchi</strong></li>\n</ul>');
    expect(lesson.slides[1].body).toBe('');
    expect(lesson.exercises[0].text).toBe('<p>1/2 + 1/2 = ?</p>');

    // Ikkinchi marta — o'zgartiradigan narsa yo'q
    const again = await migrateRichTextHtml();
    expect(again).toEqual({
      liveQuizzes: { documents: 0, fields: 0 },
      liveSessions: { documents: 0, fields: 0 },
      boardLessons: { documents: 0, fields: 0 },
    });
  });
});
