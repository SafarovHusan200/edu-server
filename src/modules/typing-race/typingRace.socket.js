// src/modules/typing-race/typingRace.socket.js
// "Tez yozish" bahsining real-time qismi. Namespace: /typing-race. REST yo'q.
// Har bir client hodisasi ack bilan javob oladi: { ok: true, ... } | { ok: false, code, message }
//
// HOST (doska, token majburiy):
//   host:open  {}                    → { game }  (xona yo'q bo'lsa yaratadi, bo'lsa o'shani qaytaradi)
//   host:start { text, durationSec } → poyga boshlanadi (tugagandan keyin yana chaqirish mumkin)
//   host:stop  {}                    → poygani hozir yakunlash
//   host:kick  { playerId }
// O'QUVCHI (token shart emas):
//   player:join     { pin, name, avatar? } → { playerKey, game }
//   player:rejoin   { pin, playerKey }     → { game }
//   player:check    { pin }                → xona bormi
//   player:progress { startsAt, typed, keystrokes, errors } → { progress, finished }
//
// Serverdan: lobby:players, race:progress (host); race:start, race:end; player:kicked, game:closed

const manager = require('./typingRace.manager');
const { GameError } = require('../live-quiz/liveGame.manager');
const { resolveUser } = require('../live-quiz/liveQuiz.socket');
const toolUsage = require('../tool-usage/toolUsage.service');
const ApiError = require('../../utils/ApiError');

const HOST_ROLES = ['teacher', 'admin', 'superadmin'];
// O'quvchi sekundiga ~2 marta progress yuboradi — 10 soniyada 40 ta yetarli
const RATE_WINDOW_MS = 10 * 1000;
const RATE_MAX_EVENTS = 40;

const register = (io) => {
  const nsp = io.of('/typing-race');
  const emit = (target, event, data) => nsp.to(target).emit(event, data);

  const sweeper = setInterval(() => manager.sweep(), 60 * 1000);
  sweeper.unref?.();

  nsp.use(async (socket, next) => {
    socket.data.user = await resolveUser(socket.handshake.auth?.token);
    next();
  });

  nsp.on('connection', (socket) => {
    const events = [];

    const on = (event, handler) => {
      socket.on(event, async (payload, ack) => {
        const reply = typeof ack === 'function' ? ack : () => {};
        try {
          const now = Date.now();
          while (events.length && now - events[0] > RATE_WINDOW_MS) events.shift();
          if (events.length >= RATE_MAX_EVENTS) {
            throw new GameError('RATE_LIMITED', "Juda ko'p so'rov, biroz kuting");
          }
          events.push(now);
          reply({ ok: true, ...(await handler(payload && typeof payload === 'object' ? payload : {})) });
        } catch (err) {
          if (err instanceof GameError || (err instanceof ApiError && err.code)) {
            return reply({ ok: false, code: err.code, message: err.message });
          }
          console.error('❌ Tez yozish socket xatosi:', err);
          reply({ ok: false, code: 'SERVER_ERROR', message: 'Serverda xatolik' });
        }
      });
    };

    const requireRace = (pin) => {
      const race = manager.getRace(pin);
      if (!race) throw new GameError('GAME_NOT_FOUND', "Bunday PIN bilan o'yin topilmadi");
      return race;
    };

    const hostRace = () => {
      const race = socket.data.hostPin && manager.getRace(socket.data.hostPin);
      if (!race) throw new GameError('NOT_HOST', 'Avval host:open qiling');
      return race;
    };

    const attachPlayer = (race, player) => {
      socket.data.playerPin = race.pin;
      socket.data.playerId = player.id;
      socket.join(manager.playersRoom(race.pin));
    };

    on('host:open', async () => {
      const { user } = socket.data;
      if (!user || !HOST_ROLES.includes(user.role)) {
        throw new GameError('UNAUTHORIZED', "O'qituvchi sifatida kiring");
      }
      // Ochiq xonaga qayta ulanish (sahifa yangilansa) limitdan yechilmaydi
      if (!manager.findHostRace(user._id)) {
        await toolUsage.consume(user, 'typing_race', 'room');
      }
      const race = manager.openRace({ hostId: user._id, emit });
      socket.data.hostPin = race.pin;
      socket.join(manager.hostRoom(race.pin));
      return { game: race.hostSnapshot() };
    });

    on('host:start', ({ text, durationSec }) => {
      hostRace().start({ text, durationSec });
    });

    on('host:stop', () => {
      hostRace().finish();
    });

    on('host:kick', ({ playerId }) => {
      hostRace().kick(playerId);
    });

    on('player:check', ({ pin }) => {
      requireRace(pin);
    });

    on('player:join', ({ pin, name, avatar }) => {
      const race = requireRace(pin);
      const player = race.addPlayer({ name, avatar, socketId: socket.id });
      attachPlayer(race, player);
      return { playerKey: player.key, game: race.playerSnapshot(player) };
    });

    on('player:rejoin', ({ pin, playerKey }) => {
      const race = requireRace(pin);
      const player = race.rejoin({ playerKey, socketId: socket.id });
      attachPlayer(race, player);
      return { game: race.playerSnapshot(player) };
    });

    on('player:progress', ({ startsAt, typed, keystrokes, errors }) =>
      requireRace(socket.data.playerPin).submitProgress({
        playerId: socket.data.playerId,
        startsAt,
        typed,
        keystrokes,
        errors,
      })
    );

    socket.on('disconnect', () => {
      manager.getRace(socket.data.playerPin)?.disconnectSocket(socket.id);
    });
  });

  return nsp;
};

module.exports = { register };
