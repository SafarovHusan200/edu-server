process.env.TYPING_COUNTDOWN_MS = '0';

const http = require('http');
const { io: ioClient } = require('socket.io-client');
const app = require('../src/app');
const { initSocket } = require('../src/socket');
const manager = require('../src/modules/typing-race/typingRace.manager');
const { createUser } = require('./helpers');

jest.mock('../src/bot/telegramNotifier');

// 20 belgidan uzun, o'/g' turli tutuq belgilari bilan
const RAW = 'O‘zbekiston — bog‘ yurt.\n Salom dunyo';
const TEXT = "O'zbekiston - bog' yurt. Salom dunyo";

let server;
let io;
let url;
const sockets = [];

beforeAll(async () => {
  server = http.createServer(app);
  io = initSocket(server);
  await new Promise((r) => server.listen(0, r));
  url = `http://localhost:${server.address().port}/typing-race`;
});
afterEach(() => {
  sockets.splice(0).forEach((s) => s.disconnect());
  manager.resetAll();
});
afterAll(async () => {
  io.close();
  await new Promise((r) => server.close(r));
});

const connect = (token) =>
  new Promise((resolve, reject) => {
    const s = ioClient(url, { auth: token ? { token } : {}, transports: ['websocket'], forceNew: true });
    sockets.push(s);
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
  });
const call = (s, event, payload = {}) => new Promise((r) => s.emit(event, payload, r));
const once = (s, event) => new Promise((r) => s.once(event, r));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const setup = async (names) => {
  const { token } = await createUser({ role: 'teacher' });
  const host = await connect(token);
  const { game } = await call(host, 'host:open');
  const players = [];
  for (const name of names) {
    const socket = await connect();
    const res = await call(socket, 'player:join', { pin: game.pin, name });
    players.push({ socket, ...res });
  }
  return { host, token, pin: game.pin, players };
};

const start = async (host, player) => {
  const started = once(player.socket, 'race:start');
  const res = await call(host, 'host:start', { text: RAW, durationSec: 60 });
  expect(res.ok).toBe(true);
  return (await started).race;
};

const type = (p, race, typed, extra = {}) =>
  call(p.socket, 'player:progress', { startsAt: race.startsAt, typed, keystrokes: typed.length, errors: 0, ...extra });

describe('Tez yozish bahsi', () => {
  it("faqat o'qituvchi xona ochadi, qayta ochilganda PIN o'zgarmaydi", async () => {
    const anon = await connect();
    expect((await call(anon, 'host:open')).code).toBe('UNAUTHORIZED');
    const student = await connect((await createUser({ role: 'student' })).token);
    expect((await call(student, 'host:open')).code).toBe('UNAUTHORIZED');

    const { token, pin } = await setup([]);
    const again = await connect(token);
    expect((await call(again, 'host:open')).game.pin).toBe(pin);
  });

  it("o'quvchisiz yoki yaroqsiz matn bilan boshlanmaydi", async () => {
    const { host, pin } = await setup([]);
    expect((await call(host, 'host:start', { text: RAW, durationSec: 60 })).code).toBe('NO_PLAYERS');
    expect((await call(host, 'host:start', { text: 'qisqa', durationSec: 60 })).code).toBe('INVALID_TEXT');
    expect((await call(host, 'host:start', { text: RAW, durationSec: 1 })).code).toBe('INVALID_DURATION');
    const s = await connect();
    expect((await call(s, 'player:join', { pin: '000000', name: 'A' })).code).toBe('GAME_NOT_FOUND');
    expect((await call(s, 'player:join', { pin, name: 'Ali' })).ok).toBe(true);
    const s2 = await connect();
    expect((await call(s2, 'player:join', { pin, name: 'ali' })).code).toBe('NAME_TAKEN');
    expect((await call(s2, 'host:start', { text: RAW, durationSec: 60 })).code).toBe('NOT_HOST');
  });

  it("faqat to'g'ri prefiks hisoblanadi va doskaga real vaqtda boradi", async () => {
    const { host, players } = await setup(['Ali', 'Vali']);
    const race = await start(host, players[0]);
    expect(race.text).toBe(TEXT);

    const progress = once(host, 'race:progress');
    // Boshqa tutuq belgisi ham to'g'ri; 'X' xato — undan keyingisi hisoblanmaydi
    const res = await type(players[1], race, 'Oʻzbek', {});
    expect(res.progress).toBe(6);
    await type(players[0], race, "O'zXbek", { errors: 1 });
    const { standings } = await progress;
    expect(standings.map((s) => [s.name, s.progress])).toEqual([['Vali', 6], ['Ali', 3]]);
    expect(standings[1].accuracy).toBeLessThan(100);
  });

  it("bir zumda qo'yilgan to'liq matn qabul qilinmaydi", async () => {
    const { host, players } = await setup(['Ali']);
    const race = await start(host, players[0]);
    const res = await type(players[0], race, TEXT);
    expect(res.finished).toBe(false);
    expect(res.progress).toBeLessThan(TEXT.length);
  });

  it('hamma tugatsa poyga yakunlanadi, keyin qayta boshlash mumkin', async () => {
    const { host, players } = await setup(['Ali', 'Vali']);
    const race = await start(host, players[0]);
    await wait(900);
    const ended = once(host, 'race:end');
    const mine = once(players[0].socket, 'race:end');
    // Ikkalasi bir millisekundda tugatadi: oldin qabul qilingani (Vali) birinchi, garchi Ali oldin
    // qo'shilgan bo'lsa ham. Soat to'xtatilmasa, tez mashinada bu holat tasodifan yuz berardi.
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now());
    expect((await type(players[1], race, TEXT)).finished).toBe(true);
    expect((await type(players[0], race, TEXT)).finished).toBe(true);
    clock.mockRestore();
    expect((await ended).standings.map((s) => s.name)).toEqual(['Vali', 'Ali']);
    expect((await mine).result.rank).toBe(2);

    const race2 = await start(host, players[0]);
    // Oldingi poygadan kechikkan xabar yangisiga yozilmaydi
    expect((await type(players[0], race, 'O')).code).toBe('RACE_CLOSED');
    expect((await type(players[0], race2, 'O')).progress).toBe(1);
    await call(host, 'host:stop');
    expect((await type(players[0], race2, "O'")).code).toBe('RACE_CLOSED');
  });

  it('qayta ulangan o\'quvchi yozganini yo\'qotmaydi; chiqarilgani qayta kira olmaydi', async () => {
    const { host, pin, players } = await setup(['Ali']);
    const race = await start(host, players[0]);
    await type(players[0], race, "O'zb");
    players[0].socket.disconnect();
    const s = await connect();
    const res = await call(s, 'player:rejoin', { pin, playerKey: players[0].playerKey });
    expect(res.game).toMatchObject({ status: 'running', progress: 4 });

    const { game } = await call(host, 'host:open');
    const kicked = once(s, 'player:kicked');
    await call(host, 'host:kick', { playerId: game.players[0].id });
    await kicked;
    expect((await call(s, 'player:rejoin', { pin, playerKey: players[0].playerKey })).code).toBe('PLAYER_NOT_FOUND');
  });
});
