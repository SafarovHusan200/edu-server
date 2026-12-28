// src/modules/psych-tests/scorePsychTest.js
// Universal hisoblash: tiplar ham, savollar ham bazadan olinadi, soni ahamiyatsiz.

const PsychTest = require('./psychTest.model');
const PsychTestQuestion = require('./psychTestQuestion.model');
const ApiError = require('../../utils/ApiError');

/**
 * @param {string} testId
 * @param {{ question: string, choice: 'A'|'B' }[]} answers — testning HAR BIR savoliga bittadan
 * @param {{ allowPartial?: boolean }} [options] — vaqt tugagan: javobsiz savollar hisobga olinmaydi
 * @returns {Promise<{ questionCount: number, scores: Record<string, number>, topTypeCode: string, ranked: object[] }>}
 *   ranked — ball kamayishi bo'yicha; ball teng bo'lsa testdagi tiplar tartibi saqlanadi
 */
const scorePsychTest = async (testId, answers, { allowPartial = false } = {}) => {
  const [test, questions] = await Promise.all([
    PsychTest.findById(testId).lean(),
    PsychTestQuestion.find({ test: testId }).lean(),
  ]);
  if (!test) throw new ApiError(404, 'Test topilmadi');
  if (!questions.length) throw new ApiError(400, "Testda hali savol yo'q");

  const questionById = new Map(questions.map((q) => [q._id.toString(), q]));
  const scores = Object.fromEntries(test.types.map((t) => [t.code, 0]));
  const answered = new Set();

  for (const { question: questionId, choice } of answers) {
    const id = String(questionId);
    const question = questionById.get(id);
    if (!question) {
      throw new ApiError(400, "Test savollari o'zgargan. Testni qaytadan boshlang", 'PSYCH_TEST_CHANGED');
    }
    if (answered.has(id)) throw new ApiError(400, 'Bitta savolga ikki marta javob berilgan');
    answered.add(id);

    const { typeCode } = choice === 'A' ? question.optionA : question.optionB;
    scores[typeCode] = (scores[typeCode] ?? 0) + 1;
  }

  const missing = questions.length - answered.size;
  if (missing > 0 && !allowPartial) throw new ApiError(400, `Hamma savolga javob bering: ${missing} ta savol qoldi`);

  const typeByCode = new Map(test.types.map((t) => [t.code, t]));
  const ranked = Object.entries(scores)
    .map(([code, score]) => {
      const type = typeByCode.get(code);
      return {
        code,
        name: type?.name ?? code,
        description: type?.description ?? '',
        professions: type?.professions ?? [],
        score,
      };
    })
    .sort((a, b) => b.score - a.score);

  return { questionCount: questions.length, scores, topTypeCode: ranked[0].code, ranked };
};

module.exports = scorePsychTest;
