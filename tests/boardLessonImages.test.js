const fs = require('fs');
const path = require('path');
const request = require('supertest');
const sharp = require('sharp');

const mockCreate = jest.fn();
jest.mock('@anthropic-ai/sdk', () => {
  const actual = jest.requireActual('@anthropic-ai/sdk');
  const Client = jest.fn().mockImplementation(() => ({ beta: { messages: { create: mockCreate } } }));
  return Object.assign(Client, { APIConnectionError: actual.APIConnectionError });
});

const app = require('../src/app');
const { searchCache } = require('../src/modules/board-lessons/boardLesson.images');
const { UPLOADS_ROOT } = require('../src/middleware/upload');
const { createUser } = require('./helpers');

const URL_PATH = '/api/v1/board-lessons/generate';
const BODY = { topic: 'Suvning aylanishi', grade: 5, slideCount: 4, exerciseCount: 5, withImages: true };
// Haqiqiy Pixabay id'lari bilan to'qnashmaydigan raqamlar
const IDS = [990000000001, 990000000002, 990000000003];
const fileOf = (id) => path.join(UPLOADS_ROOT, 'board-lessons', `pixabay_${id}.webp`);
const cleanFiles = () => IDS.forEach((id) => fs.rmSync(fileOf(id), { force: true }));

const slide = (title, imageQuery) => ({ title, body: 'Matn', icon: 'book', imageQuery });
const aiReply = (slides) => ({
  stop_reason: 'end_turn',
  content: [
    {
      type: 'text',
      text: JSON.stringify({ title: 'Suv', description: 'x', subject: null, theme: 'ocean', slides, exercises: [] }),
    },
  ],
});
const hit = (id, tags, extra = {}) => ({ id, tags, largeImageURL: `https://pixabay.com/get/${id}.jpg`, ...extra });

const realFetch = global.fetch;
const ENV = { ...process.env };
let consoleSpy;
let token;
let jpeg;
let hits;

const mockFetch = jest.fn(async (input) => {
  const url = new URL(input);
  if (url.pathname === '/api/') return Response.json({ hits });
  return new Response(jpeg);
});
const searches = () => mockFetch.mock.calls.filter(([u]) => new URL(u).pathname === '/api/');
const post = (body = BODY) => request(app).post(URL_PATH).set('Authorization', `Bearer ${token}`).send(body);

beforeAll(async () => {
  consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  jpeg = await sharp({ create: { width: 1600, height: 900, channels: 3, background: '#38a' } }).jpeg().toBuffer();
});
afterAll(() => {
  consoleSpy.mockRestore();
  global.fetch = realFetch;
  process.env = ENV;
  cleanFiles();
});
beforeEach(async () => {
  cleanFiles();
  searchCache.clear();
  global.fetch = mockFetch;
  mockFetch.mockClear();
  mockCreate.mockReset();
  process.env.ANTHROPIC_API_KEY = 'test-key';
  process.env.PIXABAY_API_KEY = 'pix-key';
  ({ token } = await createUser({ role: 'teacher' }));
});

describe('AI qoralama rasmlari (Pixabay)', () => {
  test("mos surat saqlanadi, null so'rovli slayd rasmsiz, imageQuery javobda yo'q", async () => {
    hits = [hit(IDS[0], 'bicycle, water'), hit(IDS[1], 'rain, clouds, sky')];
    mockCreate.mockResolvedValue(aiReply([slide('Yomgir', 'rain cloud'), slide('Qoida', null)]));

    const res = await post();
    expect(res.status).toBe(200);
    const [first, second] = res.body.data.draft.slides;
    expect(first).toMatchObject({ image: `/uploads/board-lessons/pixabay_${IDS[1]}.webp`, layout: 'split' });
    expect(second).toMatchObject({ image: null, layout: 'text' });
    expect(first).not.toHaveProperty('imageQuery');

    const meta = await sharp(fs.readFileSync(fileOf(IDS[1]))).metadata();
    expect(meta).toMatchObject({ format: 'webp', width: 1280 });
    expect(new URL(searches()[0][0]).searchParams.get('safesearch')).toBe('true');
    expect(mockCreate.mock.calls[0][0].system).toMatch(/imageQuery/);
  });

  test("teglari to'liq mos kelmasa yoki AI yaratgan bo'lsa — rasm qo'yilmaydi", async () => {
    hits = [hit(IDS[0], 'bicycle, water'), hit(IDS[1], 'water, cycle', { isAiGenerated: true })];
    mockCreate.mockResolvedValue(aiReply([slide('Suv', 'water cycle')]));
    expect((await post()).body.data.draft.slides[0]).toMatchObject({ image: null, layout: 'text' });
  });

  test("maktabga mos bo'lmagan tegli surat o'tkazib yuboriladi", async () => {
    hits = [hit(IDS[0], 'pizza, slice, beer'), hit(IDS[1], 'pizza, slices, cheese')];
    mockCreate.mockResolvedValue(aiReply([slide('Pitsa', 'pizza slices')]));
    expect((await post()).body.data.draft.slides[0].image).toMatch(String(IDS[1]));
  });

  test('bitta surat ikki slaydda takrorlanmaydi, qidiruv keshlanadi', async () => {
    hits = [hit(IDS[0], 'river'), hit(IDS[1], 'river, forest')];
    mockCreate.mockResolvedValue(aiReply([slide('A', 'river'), slide('B', 'river')]));
    const images = (await post()).body.data.draft.slides.map((s) => s.image);
    expect(new Set(images).size).toBe(2);
    const before = mockFetch.mock.calls.length;
    await post();
    expect(mockFetch.mock.calls.length).toBe(before); // qidiruv ham, fayl ham qayta yuklanmaydi
  });

  test.each([
    ['Pixabay xatosi', async () => new Response('limit', { status: 429 })],
    ['tarmoq uzilishi', async () => { throw new Error('ECONNRESET'); }],
    ['buzilgan rasm', async (u) => (new URL(u).pathname === '/api/' ? Response.json({ hits }) : new Response('rasm emas'))],
  ])('%s — dars baribir rasmsiz qaytadi', async (_name, impl) => {
    hits = [hit(IDS[0], 'river')];
    global.fetch = jest.fn(impl);
    mockCreate.mockResolvedValue(aiReply([slide('A', 'river')]));
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.body.data.draft.slides[0].image).toBeNull();
    expect(fs.existsSync(fileOf(IDS[0]))).toBe(false);
  });

  test('boshqa domendagi rasm yuklanmaydi', async () => {
    hits = [hit(IDS[0], 'river', { largeImageURL: 'https://evil.example/x.jpg' })];
    mockCreate.mockResolvedValue(aiReply([slide('A', 'river')]));
    expect((await post()).body.data.draft.slides[0].image).toBeNull();
    expect(mockFetch.mock.calls.every(([u]) => new URL(u).hostname === 'pixabay.com')).toBe(true);
  });

  test("withImages berilmasa yoki kalit yo'q bo'lsa — Pixabay chaqirilmaydi", async () => {
    mockCreate.mockResolvedValue(aiReply([slide('A', 'river')]));
    expect((await post({ ...BODY, withImages: undefined })).status).toBe(200);
    delete process.env.PIXABAY_API_KEY;
    expect((await post()).status).toBe(200);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockCreate.mock.calls[1][0].system).not.toMatch(/imageQuery/);
  });

  test('withImages boolean bo\'lmasa — 422', async () => {
    expect((await post({ ...BODY, withImages: 'ha' })).status).toBe(422);
  });
});
