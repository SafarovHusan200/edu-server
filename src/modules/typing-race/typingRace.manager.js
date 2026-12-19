// src/modules/typing-race/typingRace.manager.js
// "Tez yozish" bahsi — jonli viktorina kabi XOTIRADA (bitta Node jarayoni) saqlanadi, DB'ga yozilmaydi.
// Bitta xonada (PIN) ketma-ket bir nechta poyga o'tkazish mumkin: o'quvchilar qayta kirmaydi.
// Matn doim to'g'ri prefiks bo'yicha hisoblanadi: xato tuzatilmaguncha o'quvchi oldinga siljimaydi.

const crypto = require('crypto');
const { GameError, normalizeName, LIVE_AVATAR_KEYS } = require('../live-quiz/liveGame.manager');

const MAX_PLAYERS = 200;
const NAME_MAX_LENGTH = 24;
const TEXT_MIN = 20;
const TEXT_MAX = 1000;
const DURATION_MIN_SEC = 30;
const DURATION_MAX_SEC = 600;
const IDLE_TTL_MS = 60 * 60 * 1000;
// Shuncha vaqt uzilib turgan o'quvchi yangi poyga boshlanganda ro'yxatdan tushadi
const STALE_PLAYER_MS = 2 * 60 * 1000;
// Uzilgan o'quvchi shuncha vaqtdan keyin "hamma tugatdi" tekshiruvida kutilmaydi
const WAIT_DISCONNECTED_MS = 15 * 1000;
// Odam yoza olmaydigan tezlik (nusxa qo'yish, skript) — siljish shu chegaradan oshmaydi.
// Zaxira: telefondagi so'z tavsiyasi bir bosishda butun so'zni qo'yadi.
const MAX_CHARS_PER_SEC = 25;
const CHARS_SLACK = 20;
const BROADCAST_MS = 400;

const countdownMs = () => {
  const v = process.env.TYPING_COUNTDOWN_MS;
  return v !== undefined && Number(v) >= 0 ? Number(v) : 5000;
};

const hostRoom = (pin) => `typing:${pin}:host`;
const playersRoom = (pin) => `typing:${pin}:players`;

// Telefon klaviaturalari o'/g' tutug'i, qo'shtirnoq va tireni turlicha yozadi — bittaga keltiramiz.
// Frontend: lib/typing-race.ts dagi normalizeTyped bilan bir xil bo'lishi kerak.
const normalizeTyped = (raw) =>
  String(raw ?? '')
    .normalize('NFC')
    .replace(/[‘’‛ʻʼ`´′]/g, "'")
    .replace(/[“”„«»]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/\s/g, ' ');

const normalizeText = (raw) =>
  normalizeTyped(raw)
    .replace(/[\u0000-\u001f\u007f​-‏­﻿]/g, '')
    .replace(/…/g, '...')
    .replace(/ +/g, ' ')
    .trim();

const correctPrefix = (text, typed) => {
  const n = Math.min(text.length, typed.length);
  let i = 0;
  while (i < n && text[i] === typed[i]) i += 1;
  return i;
};

const toCount = (v) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

class TypingRace {
  constructor({ pin, hostId, emit }) {
    this.pin = pin;
    this.hostId = String(hostId);
    this.emit = emit;
    this.status = 'lobby'; // lobby → running → finished → running → ...
    this.players = new Map();
    this.text = '';
    this.startsAt = null;
    this.endsAt = null;
    this.endTimer = null;
    this.flushTimer = null;
    // Tugatish tartibi: bir millisekundda tugatganlarni server qabul qilgan tartibda ajratadi
    this.finishSeq = 0;
    this.touch();
  }

  touch() {
    this.lastActivity = Date.now();
  }

  // ─────────────── O'quvchilar ───────────────

  addPlayer({ name, avatar = null, socketId }) {
    if (this.players.size >= MAX_PLAYERS) throw new GameError('GAME_FULL', "O'yinda joy qolmadi");
    const clean = normalizeName(name);
    if (!clean) throw new GameError('NAME_REQUIRED', 'Ismingizni kiriting');
    if (clean.length > NAME_MAX_LENGTH) {
      throw new GameError('NAME_TOO_LONG', `Ism ${NAME_MAX_LENGTH} ta belgidan oshmasligi kerak`);
    }
    if (avatar != null && !LIVE_AVATAR_KEYS.has(avatar)) {
      throw new GameError('INVALID_AVATAR', "Bunday ikonka yo'q");
    }
    const nameKey = clean.toLocaleLowerCase('uz');
    for (const p of this.players.values()) {
      if (p.nameKey === nameKey) throw new GameError('NAME_TAKEN', 'Bu ism band, boshqa ism tanlang');
    }

    const player = {
      id: crypto.randomUUID(),
      key: crypto.randomBytes(16).toString('hex'), // qayta ulanish kaliti — faqat o'quvchining o'ziga
      name: clean,
      nameKey,
      avatar,
      socketId,
      connected: true,
      disconnectedAt: null,
      joinedAt: Date.now(),
    };
    this.resetProgress(player);
    this.players.set(player.id, player);
    this.touch();
    this.broadcastPlayers();
    if (this.status === 'running') this.scheduleFlush();
    return player;
  }

  resetProgress(player) {
    player.progress = 0;
    player.keystrokes = 0;
    player.errors = 0;
    player.finishedMs = null;
    player.finishOrder = null;
  }

  rejoin({ playerKey, socketId }) {
    const player = [...this.players.values()].find((p) => p.key === playerKey);
    if (!player) throw new GameError('PLAYER_NOT_FOUND', "O'yinchi topilmadi, qaytadan qo'shiling");
    player.socketId = socketId;
    player.connected = true;
    player.disconnectedAt = null;
    this.touch();
    this.broadcastPlayers();
    return player;
  }

  disconnectSocket(socketId) {
    for (const p of this.players.values()) {
      if (p.socketId === socketId) {
        p.connected = false;
        p.disconnectedAt = Date.now();
        this.broadcastPlayers();
      }
    }
  }

  kick(playerId) {
    const player = this.players.get(playerId);
    if (!player) throw new GameError('PLAYER_NOT_FOUND', "O'yinchi topilmadi");
    this.players.delete(playerId);
    this.emit(player.socketId, 'player:kicked', {});
    this.broadcastPlayers();
    if (this.status === 'running') {
      this.scheduleFlush();
      this.finishIfAllDone();
    }
  }

  playerList() {
    return [...this.players.values()].map(({ id, name, avatar, connected }) => ({ id, name, avatar, connected }));
  }

  broadcastPlayers() {
    this.emit(hostRoom(this.pin), 'lobby:players', { players: this.playerList() });
  }

  // ─────────────── Poyga ───────────────

  start({ text, durationSec }) {
    if (this.status === 'running') throw new GameError('INVALID_STATE', 'Poyga allaqachon boshlangan');
    const clean = normalizeText(text);
    if (clean.length < TEXT_MIN || clean.length > TEXT_MAX) {
      throw new GameError('INVALID_TEXT', `Matn ${TEXT_MIN}–${TEXT_MAX} belgi bo'lishi kerak`);
    }
    if (!Number.isInteger(durationSec) || durationSec < DURATION_MIN_SEC || durationSec > DURATION_MAX_SEC) {
      throw new GameError('INVALID_DURATION', "Vaqt noto'g'ri tanlangan");
    }

    const now = Date.now();
    for (const p of this.players.values()) {
      if (!p.connected && now - p.disconnectedAt > STALE_PLAYER_MS) this.players.delete(p.id);
    }
    if (this.players.size === 0) {
      this.broadcastPlayers();
      throw new GameError('NO_PLAYERS', "Hali hech kim qo'shilmagan");
    }
    for (const p of this.players.values()) this.resetProgress(p);

    this.text = clean;
    this.status = 'running';
    this.startsAt = now + countdownMs();
    this.endsAt = this.startsAt + durationSec * 1000;
    this.touch();

    clearTimeout(this.endTimer);
    this.endTimer = setTimeout(() => this.finish(), this.endsAt - now);
    this.endTimer.unref?.();

    this.broadcastPlayers();
    this.emit(hostRoom(this.pin), 'race:start', { race: this.publicRace(), standings: this.standings() });
    this.emit(playersRoom(this.pin), 'race:start', { race: this.publicRace() });
  }

  publicRace() {
    return { text: this.text, startsAt: this.startsAt, endsAt: this.endsAt, serverNow: Date.now() };
  }

  submitProgress({ playerId, startsAt, typed, keystrokes, errors }) {
    const player = this.players.get(playerId);
    if (!player) throw new GameError('PLAYER_NOT_FOUND', "O'yinchi topilmadi");
    const elapsed = Date.now() - this.startsAt;
    // startsAt — kechikib kelgan xabar keyingi poygaga yozilib qolmasligi uchun
    if (this.status !== 'running' || startsAt !== this.startsAt || elapsed < 0) {
      throw new GameError('RACE_CLOSED', 'Hozir yozish mumkin emas');
    }
    if (player.finishedMs === null) {
      const value = normalizeTyped(String(typed ?? '').slice(0, TEXT_MAX * 2));
      const limit = Math.floor((elapsed / 1000) * MAX_CHARS_PER_SEC) + CHARS_SLACK;
      // O'chirib qayta yozsa siljish kamayadi — doskada haqiqiy holat ko'rinadi
      player.progress = Math.min(correctPrefix(this.text, value), limit);
      player.keystrokes = Math.max(toCount(keystrokes), player.progress);
      player.errors = Math.min(toCount(errors), player.keystrokes);
      if (player.progress === this.text.length) {
        player.finishedMs = elapsed;
        player.finishOrder = ++this.finishSeq;
      }
      this.touch();
      this.scheduleFlush();
      if (player.finishedMs !== null) this.finishIfAllDone();
    }
    return { progress: player.progress, finished: player.finishedMs !== null };
  }

  finishIfAllDone() {
    const now = Date.now();
    const players = [...this.players.values()];
    if (players.length === 0) return;
    const done = players.every(
      (p) =>
        p.finishedMs !== null || (!p.connected && now - p.disconnectedAt > WAIT_DISCONNECTED_MS)
    );
    if (done) this.finish();
  }

  // Doskaga har bir bosishda emas, BROADCAST_MS da bir marta yuboriladi
  scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      if (this.status === 'running') {
        this.emit(hostRoom(this.pin), 'race:progress', { standings: this.standings() });
      }
    }, BROADCAST_MS);
    this.flushTimer.unref?.();
  }

  // Avval tugatganlar (vaqti, teng bo'lsa — qabul qilingan tartibi bo'yicha), keyin ko'proq to'g'ri yozganlar, teng bo'lsa — aniqrog'i
  standings() {
    const now = this.status === 'finished' ? this.finishedAt : Date.now();
    const elapsedAll = Math.max(0, now - this.startsAt);
    return [...this.players.values()]
      .map((p) => {
        const elapsed = p.finishedMs ?? elapsedAll;
        return {
          id: p.id,
          name: p.name,
          avatar: p.avatar,
          connected: p.connected,
          progress: p.progress,
          percent: this.text ? Math.floor((p.progress / this.text.length) * 100) : 0,
          // Boshidagi soniyalarda tezlik sakrab ketmasin
          cpm: p.progress ? Math.round(p.progress / (Math.max(elapsed, 1000) / 60000)) : 0,
          accuracy: p.keystrokes ? Math.round((1 - p.errors / p.keystrokes) * 100) : 100,
          finishedMs: p.finishedMs,
          joinedAt: p.joinedAt,
          finishOrder: p.finishOrder,
        };
      })
      .sort(
        (a, b) =>
          (a.finishedMs ?? Infinity) - (b.finishedMs ?? Infinity) ||
          (a.finishOrder ?? Infinity) - (b.finishOrder ?? Infinity) ||
          b.progress - a.progress ||
          b.accuracy - a.accuracy ||
          a.joinedAt - b.joinedAt
      )
      .map(({ joinedAt: _j, finishOrder: _f, ...entry }, i) => ({ ...entry, rank: i + 1 }));
  }

  finish() {
    if (this.status !== 'running') return;
    clearTimeout(this.endTimer);
    clearTimeout(this.flushTimer);
    this.endTimer = null;
    this.flushTimer = null;
    this.status = 'finished';
    this.finishedAt = Date.now();
    this.touch();
    const standings = this.standings();
    this.emit(hostRoom(this.pin), 'race:end', { standings });
    for (const entry of standings) {
      const player = this.players.get(entry.id);
      if (player.connected) {
        this.emit(player.socketId, 'race:end', { result: entry, totalPlayers: standings.length });
      }
    }
  }

  // ─────────────── Qayta ulanish ───────────────

  hostSnapshot() {
    return {
      pin: this.pin,
      status: this.status,
      players: this.playerList(),
      race: this.status === 'lobby' ? null : this.publicRace(),
      standings: this.status === 'lobby' ? [] : this.standings(),
    };
  }

  playerSnapshot(player) {
    const standings = this.status === 'finished' ? this.standings() : [];
    return {
      status: this.status,
      name: player.name,
      avatar: player.avatar,
      race: this.status === 'running' ? this.publicRace() : null,
      progress: player.progress,
      keystrokes: player.keystrokes,
      errors: player.errors,
      finished: player.finishedMs !== null,
      // Poyga tugagach kirgan o'quvchida natija yo'q — kutish ekrani ko'rinadi
      result:
        player.joinedAt < this.finishedAt ? (standings.find((s) => s.id === player.id) ?? null) : null,
      totalPlayers: this.players.size,
    };
  }

  dispose() {
    clearTimeout(this.endTimer);
    clearTimeout(this.flushTimer);
  }
}

// ─────────────── Xonalar ───────────────

const races = new Map(); // pin → TypingRace

const getRace = (pin) => races.get(String(pin ?? '').trim()) ?? null;

// Bitta o'qituvchida bitta xona: sahifa yangilansa yoki qayta ochilsa o'sha PIN qoladi
const findHostRace = (hostId) => {
  for (const race of races.values()) {
    if (race.hostId === String(hostId)) return race;
  }
  return null;
};

const openRace = ({ hostId, emit }) => {
  const existing = findHostRace(hostId);
  if (existing) {
    existing.touch();
    return existing;
  }
  for (let i = 0; i < 50; i += 1) {
    const pin = String(crypto.randomInt(100000, 1000000));
    if (!races.has(pin)) {
      const race = new TypingRace({ pin, hostId, emit });
      races.set(pin, race);
      return race;
    }
  }
  throw new GameError('PIN_UNAVAILABLE', "PIN yaratib bo'lmadi, qayta urinib ko'ring");
};

const removeRace = (race) => {
  race.dispose();
  races.delete(race.pin);
  race.emit(playersRoom(race.pin), 'game:closed', {});
};

const sweep = (now = Date.now()) => {
  for (const race of races.values()) {
    if (now - race.lastActivity > IDLE_TTL_MS) removeRace(race);
  }
};

const resetAll = () => {
  for (const race of races.values()) race.dispose();
  races.clear();
};

module.exports = { openRace, findHostRace, getRace, sweep, resetAll, normalizeText, hostRoom, playersRoom };
