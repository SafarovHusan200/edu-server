const mongoose = require('mongoose');
const Reward = require('../src/modules/rewards/reward.model');
const Quiz = require('../src/modules/quizzes/quiz.model');
const QuizAttempt = require('../src/modules/quiz-attempts/quizAttempt.model');
const {
  migrateQuizAttemptUniqueIndexes,
} = require('../src/migrations/quizAttemptUniqueIndexes');
const { migrateRewardOrder } = require('../src/migrations/rewardOrder');

describe('Migratsiyalar (deploy har safar ishga tushiradi — idempotent bo\'lishi shart)', () => {
  test('reward-order: eski sovg\'alarga createdAt bo\'yicha tartib, qayta ishga tushirish hech narsani buzmaydi', async () => {
    // order maydonisiz eski yozuvlar (sxemadan tashqarida)
    const now = Date.now();
    await mongoose.connection.collection('rewards').insertMany([
      { title: 'Eski', cost: 1, isActive: true, createdAt: new Date(now - 3000) },
      { title: "O'rta", cost: 1, isActive: true, createdAt: new Date(now - 2000) },
      { title: 'Yangi', cost: 1, isActive: true, createdAt: new Date(now - 1000) },
    ]);

    const first = await migrateRewardOrder();
    expect(first).toMatchObject({ skipped: false, updated: 3 });
    const ordered = await Reward.find().sort({ order: 1 }).lean();
    expect(ordered.map((r) => r.title)).toEqual(['Yangi', "O'rta", 'Eski']);

    // Admin tartibni o'zgartirdi — keyingi deploy'dagi migratsiya uni buzmasligi kerak
    await Reward.updateOne({ title: 'Eski' }, { order: 0 });
    await Reward.updateOne({ title: 'Yangi' }, { order: 2 });

    const second = await migrateRewardOrder();
    expect(second.skipped).toBe(true);
    expect((await Reward.findOne({ title: 'Eski' })).order).toBe(0);
    expect((await Reward.findOne({ title: 'Yangi' })).order).toBe(2);
  });

  test('reward-order: dryRun hech narsa yozmaydi', async () => {
    await mongoose.connection.collection('rewards').insertOne({ title: 'A', cost: 1, createdAt: new Date() });
    await mongoose.connection.collection('rewards').insertOne({ title: 'B', cost: 1, createdAt: new Date() });

    const result = await migrateRewardOrder({ dryRun: true });
    expect(result).toMatchObject({ skipped: false, updated: 0 });
    expect(await Reward.countDocuments({ order: { $exists: true } })).toBe(0);
  });
});

describe('quiz-attempt-unique-indexes: indeksdan oldingi takror urinishlar', () => {
  const oid = () => new mongoose.Types.ObjectId();
  const DAY = 24 * 60 * 60 * 1000;
  const attempt = (fields) => ({
    _id: oid(),
    attemptNumber: 1,
    status: 'reviewed',
    startedAt: new Date(Date.now() - 5 * DAY),
    __v: 0,
    ...fields,
  });
  const insert = (docs) => QuizAttempt.collection.insertMany(docs);
  const numberOf = async ({ _id }) => (await QuizAttempt.findById(_id).lean()).attemptNumber;
  const uniqueCount = async () =>
    (await QuizAttempt.collection.indexes()).filter((i) => i.unique).length;

  beforeEach(async () => {
    await QuizAttempt.init();
    await QuizAttempt.collection.dropIndexes();
  });

  test("takrorlar qayta raqamlanadi, hech narsa yo'qolmaydi, qayta ishga tushirish xavfsiz", async () => {
    const pair = { quiz: oid(), student: oid() };
    const pending = attempt({ ...pair, status: 'submitted', startedAt: new Date(Date.now() - 6 * DAY) });
    const awarded = attempt({ ...pair, diamondsAwarded: true, diamondsEarned: 7, scorePercent: 70 });
    const second = attempt({ ...pair, attemptNumber: 2 });
    const gap = attempt({ ...pair, attemptNumber: 5 });
    const other = attempt({ quiz: pair.quiz, student: oid(), attemptNumber: 3 });
    await insert([pending, awarded, second, gap, other]);
    await expect(QuizAttempt.collection.createIndex(
      { quiz: 1, student: 1, attemptNumber: -1 }, { unique: true }
    )).rejects.toMatchObject({ code: 11000 });

    expect(await migrateQuizAttemptUniqueIndexes()).toEqual({ renumbered: 2, closed: 0, doubleAwarded: 0 });
    expect(await QuizAttempt.countDocuments()).toBe(5);
    // Olmos berilgani 1-raqamda qoladi — ikkinchisi baholanganda yana olmos berilmaydi
    expect(await Promise.all([awarded, pending, second, gap, other].map(numberOf))).toEqual([1, 2, 3, 5, 3]);
    expect(await QuizAttempt.findById(awarded._id).lean()).toMatchObject({ scorePercent: 70, diamondsEarned: 7 });
    expect(await uniqueCount()).toBe(2);

    expect(await migrateQuizAttemptUniqueIndexes()).toEqual({ renumbered: 0, closed: 0, doubleAwarded: 0 });
  });

  test("ortiqcha ochiq urinish: bo'sh va eskisi yopiladi, javobi borligi qoladi", async () => {
    const quiz = oid();
    await Quiz.collection.insertOne({ _id: quiz, title: 'T' });
    const pair = { quiz, student: oid(), status: 'in_progress' };
    const saved = attempt({ ...pair, draftAnswers: [{ question: oid(), givenAnswer: 1 }] });
    const empty = attempt({ ...pair, startedAt: new Date(Date.now() - 2 * DAY) });
    await insert([saved, empty]);

    expect(await migrateQuizAttemptUniqueIndexes()).toMatchObject({ renumbered: 1, closed: 1 });
    expect((await QuizAttempt.findById(saved._id)).status).toBe('in_progress');
    expect((await QuizAttempt.findById(empty._id)).status).toBe('expired');
    expect(await uniqueCount()).toBe(2);
  });

  test("hali ishlanayotgan ikki urinishga tegilmaydi — tushunarli xato bilan to'xtaydi", async () => {
    const quiz = oid();
    await Quiz.collection.insertOne({ _id: quiz, title: 'T' });
    const pair = { quiz, student: oid(), status: 'in_progress', startedAt: new Date() };
    await insert([attempt(pair), attempt(pair)]);

    await expect(migrateQuizAttemptUniqueIndexes()).rejects.toThrow('ikkita ochiq urinish');
    expect(await QuizAttempt.countDocuments({ status: 'in_progress', attemptNumber: 1 })).toBe(2);
  });
});
