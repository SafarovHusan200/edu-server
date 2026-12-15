// Ota-ona Telegram bot havolasi (t.me/<bot>?start=p_KOD) orqali ro'yxatdan o'tadi va farzandini ulaydi
const request = require('supertest');
const app = require('../src/app');
const bot = require('../src/bot/bot');
const User = require('../src/modules/users/user.model');
const ParentLink = require('../src/modules/parents/parentLink.model');
const ParentLinkCode = require('../src/modules/parents/parentLinkCode.model');
const { createUser } = require('./helpers');

let messageId = 100;
let updateId = 1;

beforeEach(() => {
  jest.spyOn(bot, 'sendMessage').mockImplementation(async () => ({ message_id: (messageId += 1) }));
  jest.spyOn(bot, 'editMessageText').mockResolvedValue(true);
  jest.spyOn(bot, 'setChatMenuButton').mockResolvedValue(true);
});

afterEach(() => jest.restoreAllMocks());

const send = (telegramId, message) =>
  bot.processUpdate({
    update_id: (updateId += 1),
    message: {
      message_id: (messageId += 1),
      date: Math.floor(Date.now() / 1000),
      chat: { id: telegramId, type: 'private' },
      from: { id: telegramId, is_bot: false, first_name: 'Karim' },
      ...message,
    },
  });

const startWith = (telegramId, param) =>
  send(telegramId, {
    text: `/start ${param}`,
    entities: [{ type: 'bot_command', offset: 0, length: 6 }],
  });

const shareContact = (telegramId, phone) =>
  send(telegramId, { contact: { phone_number: phone, first_name: 'Karim', user_id: telegramId } });

// Bot handlerlari asinxron — shart bajarilguncha kutamiz
const waitFor = async (check, timeout = 5000) => {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > timeout) throw new Error('waitFor: vaqt tugadi');
    await new Promise((r) => setTimeout(r, 25));
  }
};

const sentTexts = (telegramId) =>
  bot.sendMessage.mock.calls.filter(([id]) => id === telegramId).map(([, text]) => text);

const makeCode = async (studentToken) =>
  (
    await request(app)
      .post('/api/v1/parents/my-code')
      .set('Authorization', `Bearer ${studentToken}`)
  ).body.data.code.code;

describe('Ota-ona Telegram bot havolasi', () => {
  test("yangi ota-ona botda ro'yxatdan o'tadi, admin tasdiqlashi bilan farzand avtomatik ulanadi", async () => {
    const { user: student, token: studentToken } = await createUser({ name: 'Ali' });
    const { token: adminToken } = await createUser({ role: 'admin' });
    const code = await makeCode(studentToken);
    const tgId = 700001;

    await startWith(tgId, `p_${code}`);
    await waitFor(() => sentTexts(tgId).some((t) => t.includes('telefon raqamingizni')));

    await shareContact(tgId, '+998901110001');
    const parent = await waitFor(() => User.findOne({ telegramId: tgId }));
    // Rol so'ralmaydi — darhol ota-ona, tasdiqlanmagan, kod kutib turadi
    expect(parent).toMatchObject({ role: 'parent', isVerified: false, pendingParentCode: code });
    expect(await ParentLink.countDocuments({ student: student._id })).toBe(0);

    const verified = await request(app)
      .patch(`/api/v1/users/${parent._id}/verify`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(verified.status).toBe(200);

    expect(await ParentLink.countDocuments({ parent: parent._id, student: student._id })).toBe(1);
    expect((await User.findById(parent._id)).pendingParentCode).toBeNull();
    // Kod bir martalik
    expect(await ParentLinkCode.countDocuments({ student: student._id })).toBe(0);
  });

  test('tasdiqlangan ota-ona havolani bossa farzand darhol ulanadi', async () => {
    const { user: student, token: studentToken } = await createUser({ name: 'Vali' });
    const tgId = 700002;
    const { user: parent } = await createUser({ role: 'parent', telegramId: tgId });
    const code = await makeCode(studentToken);

    await startWith(tgId, `p_${code}`);
    await waitFor(() => ParentLink.exists({ parent: parent._id, student: student._id }));
    await waitFor(() => sentTexts(tgId).some((t) => t.includes('Vali')));
  });

  test("noto'g'ri kod yoki ota-ona bo'lmagan foydalanuvchi — ulanmaydi", async () => {
    const tgBad = 700003;
    await startWith(tgBad, 'p_AAAAAA');
    await waitFor(() => sentTexts(tgBad).some((t) => t.includes("noto'g'ri")));
    expect(await User.exists({ telegramId: tgBad })).toBeNull();

    const { user: student, token: studentToken } = await createUser();
    const tgTeacher = 700004;
    await createUser({ role: 'teacher', telegramId: tgTeacher });
    const code = await makeCode(studentToken);
    await startWith(tgTeacher, `p_${code}`);
    await waitFor(() => sentTexts(tgTeacher).some((t) => t.includes('ota-onalar uchun')));
    expect(await ParentLink.countDocuments({ student: student._id })).toBe(0);
    // Kod ishlatilmadi — haqiqiy ota-ona hali ham ulay oladi
    expect(await ParentLinkCode.countDocuments({ student: student._id })).toBe(1);
  });
});
