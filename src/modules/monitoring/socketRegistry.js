// src/modules/monitoring/socketRegistry.js
// Socket.IO serveriga havola — monitoring jonli ulanishlar sonini o'qishi uchun
// (socket/index.js initSocket ichida o'rnatiladi; testlarda bo'lmasligi mumkin).

let io = null;

const setIo = (instance) => {
  io = instance;
};

const getSocketStats = () => {
  if (!io) return { connections: 0, liveQuiz: 0, typingRace: 0 };
  return {
    connections: io.engine?.clientsCount ?? 0,
    liveQuiz: io.of('/live-quiz').sockets.size,
    typingRace: io.of('/typing-race').sockets.size,
  };
};

module.exports = { setIo, getSocketStats };
