// src/socket/index.js
// Socket.IO serverini HTTP serverga ulaydi. Jonli viktorina (/live-quiz) va tez yozish (/typing-race) ishlatadi.
// Nginx orqasida bo'lsa /socket.io/ uchun WebSocket upgrade sarlavhalari yoqilishi kerak.

const { Server } = require('socket.io');
const liveQuizSocket = require('../modules/live-quiz/liveQuiz.socket');
const typingRaceSocket = require('../modules/typing-race/typingRace.socket');
const { getCorsOrigin } = require('../config/cors');
const { setIo } = require('../modules/monitoring/socketRegistry');

const initSocket = (httpServer) => {
  const io = new Server(httpServer, {
    cors: { origin: getCorsOrigin() },
    // Telefon internet uzilib qolsa ham ulanish darhol tashlab ketilmasin
    pingInterval: 20000,
    pingTimeout: 20000,
  });

  liveQuizSocket.register(io);
  typingRaceSocket.register(io);
  setIo(io);
  return io;
};

module.exports = { initSocket };
