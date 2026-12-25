// server.js
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { randomUUID, randomInt } = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');

const {
  RULE_ANNOUNCEMENTS,
  TIMING,
  normalizeRuleFlags,
  createGameState,
  startGame: startGameState,
  enterVote,
  submitVote,
  everyoneVoted,
  resolveCurrentRound,
  finishCalc,
  finishReveal,
  finishExecution,
  getPhaseSnapshot,
  getCalcPayload,
  getRevealPayload,
  getExecutionPayload,
  getOverPayload,
} = require('./src/game');

const {
  normalizeBotLevel,
  getBotName,
  chooseBotVote,
  getBotDelay,
} = require('./src/bots');

const PORT = process.env.PORT || 3000;
const PUBLIC_ROOT = path.join(__dirname, 'public');
const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const rooms = new Map();
const sessions = new Map();

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
});

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end();
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400);
    res.end();
    return;
  }

  const relativePath = pathname === '/'
    ? 'index.html'
    : pathname.replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_ROOT, relativePath);

  if (
    filePath !== PUBLIC_ROOT &&
    !filePath.startsWith(`${PUBLIC_ROOT}${path.sep}`)
  ) {
    res.writeHead(403);
    res.end();
    return;
  }

  fs.readFile(filePath, (readError, data) => {
    if (readError) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Не найдено');
      return;
    }

    res.writeHead(200, {
      'Content-Type': MIME_TYPES[path.extname(filePath)] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });

    res.end(req.method === 'HEAD' ? undefined : data);
  });
});

const wss = new WebSocketServer({
  server,
  maxPayload: 16_384,
});

function send(ws, message) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;

  try {
    ws.send(JSON.stringify(message));
  } catch {
    try {
      ws.terminate();
    } catch {
      // Сокет уже мог закрыться.
    }
  }
}

function sendError(ws, msg) {
  send(ws, { t: 'error', msg, deadline: 0 });
}

function broadcast(room, message, exceptWs = null) {
  if (!room) return;

  for (const player of room.players) {
    if (player.isBot || !player.ws || player.ws === exceptWs) continue;
    send(player.ws, message);
  }
}

function generateRoomCode() {
  for (let attempt = 0; attempt < 10_000; attempt += 1) {
    let code = '';

    for (let index = 0; index < 4; index += 1) {
      code += ROOM_ALPHABET[randomInt(0, ROOM_ALPHABET.length)];
    }

    if (!rooms.has(code)) return code;
  }

  throw new Error('Не удалось подобрать свободный код комнаты.');
}

function isValidName(name) {
  return typeof name === 'string' &&
    name.trim().length >= 2 &&
    name.trim().length <= 12 &&
    !/[\u0000-\u001f\u007f]/.test(name);
}

function makeUniqueName(room, requestedName) {
  const occupied = new Set(room.players.map(player => player.name));
  if (!occupied.has(requestedName)) return requestedName;

  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const ending = `·${suffix}`;
    const baseLength = Math.max(1, 12 - ending.length);
    const candidate = `${requestedName.slice(0, baseLength)}${ending}`;

    if (!occupied.has(candidate)) return candidate;
  }

  return `${requestedName.slice(0, 8)}·${randomInt(10, 99)}`;
}

function getRoom(code) {
  if (typeof code !== 'string') return null;
  return rooms.get(code.trim().toUpperCase()) || null;
}

function getGamePlayer(room, id) {
  if (!room || !room.game) return null;
  return room.game.players.find(player => player.id === String(id)) || null;
}

function getLobbyMessage(room) {
  return {
    t: 'lobby',
    code: room.code,
    deadline: room.game ? room.game.deadline : 0,
    seats: room.seats,
    players: room.players.map(player => ({
      id: player.id,
      name: player.name,
      isBot: player.isBot,
      level: player.isBot ? player.level : null,
      isHost: player.id === room.host,
      connected: player.isBot || player.connected,
    })),
  };
}

function broadcastLobby(room) {
  broadcast(room, getLobbyMessage(room));
}

function getPublicPlayers(room) {
  return room.players.map(player => {
    const gamePlayer = getGamePlayer(room, player.id);
    const temporarilyBot = !player.isBot && player.botControlled;

    return {
      id: player.id,
      name: player.name,
      isBot: player.isBot || temporarilyBot,
      botControlled: temporarilyBot,
      level: player.isBot
        ? player.level
        : temporarilyBot
          ? 'tactician'
          : null,
      isHost: player.id === room.host,
      connected: player.isBot || player.connected,
      score: gamePlayer ? gamePlayer.score : 0,
      alive: gamePlayer ? gamePlayer.alive : true,
      disqualified: gamePlayer ? Boolean(gamePlayer.disqualified) : false,
    };
  });
}

function makePhaseMessage(room) {
  const snapshot = getPhaseSnapshot(room.game);

  return {
    t: 'phase',
    ...snapshot,
    deadline: room.game.deadline,
    players: getPublicPlayers(room),
  };
}

function broadcastPhase(room, exceptWs = null) {
  if (!room || !room.game) return;
  broadcast(room, makePhaseMessage(room), exceptWs);
}

function clearPhaseTimer(room) {
  if (!room || !room.phaseTimer) return;
  clearTimeout(room.phaseTimer);
  room.phaseTimer = null;
}

function clearBotTimers(room) {
  if (!room) return;

  for (const timer of room.botTimers.values()) {
    clearTimeout(timer);
  }
  room.botTimers.clear();
}

function setPhaseTimer(room, callback) {
  clearPhaseTimer(room);

  const game = room.game;
  if (!game) return;

  const delay = Math.max(0, game.deadline - Date.now());
  room.phaseTimer = setTimeout(() => {
    room.phaseTimer = null;
    if (room.game !== game) return;
    callback(game);
  }, delay);
}

function clearDisconnectTimer(player) {
  if (!player || !player.disconnectTimer) return;
  clearTimeout(player.disconnectTimer);
  player.disconnectTimer = null;
}

function transferHost(room) {
  const currentHost = room.players.find(player =>
    player.id === room.host &&
    !player.isBot &&
    player.connected
  );

  if (currentHost) return;

  const nextHost = room.players.find(player =>
    !player.isBot && player.connected
  );

  room.host = nextHost ? nextHost.id : null;
}

function applyBotControl(room, player, enabled) {
  if (!room || !player || player.isBot) return;

  player.botControlled = Boolean(enabled);
  player.pendingReturn = false;

  const gamePlayer = getGamePlayer(room, player.id);
  if (!gamePlayer) return;

  gamePlayer.isBot = player.botControlled;
  gamePlayer.level = player.botControlled ? 'tactician' : null;
  gamePlayer.connected = player.connected;
}

function activatePendingReturns(room) {
  if (!room || !room.game) return;
  if (!['intro', 'calc', 'reveal'].includes(room.game.phase)) return;

  for (const player of room.players) {
    if (
      !player.isBot &&
      player.pendingReturn &&
      player.connected
    ) {
      applyBotControl(room, player, false);
    }
  }
}

function getRoomHistory(room) {
  if (!room.game) return [];

  return room.game.history.map(record => ({
    round: record.round,
    avg: record.avg,
    target: record.target,
    winners: record.winners.slice(),
    picks: record.picks.map(pick => ({ ...pick })),
    disqualified: Array.isArray(record.disqualified)
      ? record.disqualified.slice()
      : [],
  }));
}

function sendRule(ws, room) {
  const index = room.game && room.game.announcedRule;

  if (!index || index < 1 || index > RULE_ANNOUNCEMENTS.length) return;

  send(ws, {
    t: 'rule',
    idx: index,
    text: RULE_ANNOUNCEMENTS[index - 1],
    deadline: room.game.deadline,
  });
}

function getContinueRequiredIds(room) {
  if (!room || !room.game) return [];

  const aliveHumans = room.players.filter(player => {
    if (player.isBot || !player.connected || player.botControlled) return false;
    const gamePlayer = getGamePlayer(room, player.id);
    return Boolean(gamePlayer && gamePlayer.alive);
  });

  if (aliveHumans.length > 0) {
    return aliveHumans.map(player => player.id);
  }

  return room.players
    .filter(player => !player.isBot && player.connected)
    .map(player => player.id);
}

function getContinueStatusMessage(room) {
  const required = getContinueRequiredIds(room);
  const readySet = room.continueReady || new Set();
  const readyCount = required.filter(id => readySet.has(id)).length;

  return {
    t: 'continueStatus',
    phase: room.game.phase,
    round: room.game.round,
    ready: readyCount,
    total: required.length,
    deadline: room.game.deadline,
  };
}

function broadcastContinueStatus(room) {
  if (!room || !room.game) return;
  if (!['intro', 'calc', 'reveal'].includes(room.game.phase)) return;
  broadcast(room, getContinueStatusMessage(room));
}

function advanceContinuePhase(room) {
  if (!room || !room.game) return;

  if (room.game.phase === 'intro') {
    beginVote(room);
  } else if (room.game.phase === 'calc') {
    enterRevealPhase(room);
  } else if (room.game.phase === 'reveal') {
    finishRevealPhase(room);
  }
}

function checkContinueReady(room) {
  if (!room || !room.game) return;
  if (!['intro', 'calc', 'reveal'].includes(room.game.phase)) return;

  const required = getContinueRequiredIds(room);
  const readySet = room.continueReady || new Set();

  if (
    required.length > 0 &&
    required.every(id => readySet.has(id))
  ) {
    advanceContinuePhase(room);
  }
}

function sendCurrentSnapshot(ws, room, player) {
  if (!room.game) {
    send(ws, getLobbyMessage(room));
    return;
  }

  send(ws, makePhaseMessage(room));
  sendRule(ws, room);

  send(ws, {
    t: 'history',
    rounds: getRoomHistory(room),
    deadline: room.game.deadline,
  });

  if (room.game.phase === 'calc') {
    const calc = getCalcPayload(room.game);
    if (calc) send(ws, { t: 'calc', ...calc, deadline: room.game.deadline });
  }

  if (room.game.phase === 'reveal') {
    const reveal = getRevealPayload(room.game);
    if (reveal) send(ws, { t: 'reveal', ...reveal, deadline: room.game.deadline });
  }

  if (['intro', 'calc', 'reveal'].includes(room.game.phase)) {
    send(ws, getContinueStatusMessage(room));
  }

  if (room.game.phase === 'execution') {
    const execution = getExecutionPayload(room.game);
    if (execution) {
      send(ws, {
        t: 'execution',
        ...execution,
        deadline: room.game.deadline,
      });
    }
  }

  if (room.game.phase === 'over') {
    const over = getOverPayload(room.game);
    if (over) send(ws, { t: 'over', ...over, deadline: room.game.deadline });
  }

  if (
    room.game.phase === 'vote' &&
    player &&
    room.game.votes.has(player.id)
  ) {
    send(ws, { t: 'voteOk', deadline: room.game.deadline });
  }
}

function sendEntered(session, room) {
  send(session.ws, {
    t: 'entered',
    code: room.code,
    token: session.token,
    isHost: room.host === session.token,
    deadline: room.game ? room.game.deadline : 0,
  });
}

function createHuman(session, room) {
  return {
    id: session.token,
    token: session.token,
    name: makeUniqueName(room, session.name),
    isBot: false,
    level: null,
    ws: session.ws,
    connected: true,
    botControlled: false,
    pendingReturn: false,
    disconnectTimer: null,
  };
}

function createBot(room, level) {
  const usedNames = room.players.map(player => player.name);
  const suggestedName = getBotName(usedNames);
  const fallback = `Бот ${room.players.length + 1}`;
  const id = randomUUID();

  return {
    id,
    name: makeUniqueName(room, suggestedName || fallback),
    isBot: true,
    level: normalizeBotLevel(level),
    connected: true,
    botControlled: true,
    pendingReturn: false,
    disconnectTimer: null,
  };
}

function sendOver(room) {
  if (!room || !room.game || room.game.phase !== 'over') return;

  room.continueReady = new Set();
  broadcastPhase(room);

  const over = getOverPayload(room.game);
  if (over) {
    broadcast(room, {
      t: 'over',
      ...over,
      deadline: room.game.deadline,
    });
  }

  if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
  room.cleanupTimer = setTimeout(() => {
    deleteRoom(room);
  }, TIMING.ROOM_OVER_TTL_MS);
}

function announceIntro(room) {
  room.continueReady = new Set();
  broadcastPhase(room);

  const index = room.game.announcedRule;
  if (index && index >= 1 && index <= RULE_ANNOUNCEMENTS.length) {
    broadcast(room, {
      t: 'rule',
      idx: index,
      text: RULE_ANNOUNCEMENTS[index - 1],
      deadline: room.game.deadline,
    });
  }

  broadcastContinueStatus(room);
  setPhaseTimer(room, () => beginVote(room));
}

function beginVote(room) {
  if (!room || !room.game || room.game.phase !== 'intro') return;

  clearPhaseTimer(room);
  room.continueReady = new Set();
  enterVote(room.game);
  broadcastPhase(room);

  setPhaseTimer(room, () => resolveRound(room));
  scheduleBotVotes(room);
}

function resolveRound(room) {
  if (!room || !room.game || room.game.phase !== 'vote') return;

  clearPhaseTimer(room);
  clearBotTimers(room);
  room.continueReady = new Set();

  resolveCurrentRound(room.game, Date.now());

  if (room.game.phase === 'over') {
    sendOver(room);
    return;
  }

  if (room.game.phase === 'execution') {
    broadcastPhase(room);

    const execution = getExecutionPayload(room.game);
    if (execution) {
      broadcast(room, {
        t: 'execution',
        ...execution,
        deadline: room.game.deadline,
      });
    }

    setPhaseTimer(room, () => finishExecutionPhase(room));
    return;
  }

  broadcastPhase(room);

  const calc = getCalcPayload(room.game);
  if (calc) {
    broadcast(room, {
      t: 'calc',
      ...calc,
      deadline: room.game.deadline,
    });
  }

  broadcastContinueStatus(room);
  setPhaseTimer(room, () => enterRevealPhase(room));
}

function enterRevealPhase(room) {
  if (!room || !room.game || room.game.phase !== 'calc') return;

  clearPhaseTimer(room);
  room.continueReady = new Set();
  finishCalc(room.game);
  activatePendingReturns(room);

  broadcastPhase(room);

  const reveal = getRevealPayload(room.game);
  if (reveal) {
    broadcast(room, {
      t: 'reveal',
      ...reveal,
      deadline: room.game.deadline,
    });
  }

  broadcastContinueStatus(room);
  setPhaseTimer(room, () => finishRevealPhase(room));
}

function finishRevealPhase(room) {
  if (!room || !room.game || room.game.phase !== 'reveal') return;

  clearPhaseTimer(room);
  room.continueReady = new Set();
  const transition = finishReveal(room.game);

  if (transition.phase === 'execution') {
    broadcastPhase(room);

    const execution = getExecutionPayload(room.game);
    if (execution) {
      broadcast(room, {
        t: 'execution',
        ...execution,
        deadline: room.game.deadline,
      });
    }

    setPhaseTimer(room, () => finishExecutionPhase(room));
    return;
  }

  if (transition.phase === 'over') {
    sendOver(room);
    return;
  }

  activatePendingReturns(room);
  announceIntro(room);
}

function finishExecutionPhase(room) {
  if (!room || !room.game || room.game.phase !== 'execution') return;

  clearPhaseTimer(room);
  room.continueReady = new Set();
  const transition = finishExecution(room.game);

  if (transition.phase === 'over') {
    sendOver(room);
    return;
  }

  activatePendingReturns(room);
  announceIntro(room);
}

function hasConnectedHuman(room, game) {
  return room.players.some(player =>
    !player.isBot &&
    player.connected &&
    getGamePlayer(room, player.id)?.alive &&
    game.players.some(gamePlayer => gamePlayer.id === player.id)
  );
}

function scheduleBotVotes(room) {
  if (!room || !room.game || room.game.phase !== 'vote') return;

  clearBotTimers(room);

  const game = room.game;
  const autoPlay = !hasConnectedHuman(room, game);
  const candidates = room.players.filter(player => {
    const gamePlayer = getGamePlayer(room, player.id);
    const controlled = player.isBot || player.botControlled;

    return controlled &&
      gamePlayer &&
      gamePlayer.alive &&
      !game.votes.has(player.id);
  });

  for (const player of candidates) {
    const delay = getBotDelay(autoPlay);

    const timer = setTimeout(() => {
      room.botTimers.delete(player.id);

      if (
        room.game !== game ||
        game.phase !== 'vote' ||
        game.votes.has(player.id)
      ) {
        return;
      }

      const botPlayer = getGamePlayer(room, player.id);
      if (!botPlayer || !botPlayer.alive) return;
      if (!player.isBot && !player.botControlled) return;

      const number = chooseBotVote(botPlayer, {
        players: game.players,
        history: game.history,
        rules: normalizeRuleFlags(game.rules),
      });

      const result = submitVote(game, player.id, number);
      if (!result.ok) return;

      if (everyoneVoted(game)) resolveRound(room);
    }, delay);

    room.botTimers.set(player.id, timer);
  }
}

function createGameForRoom(room) {
  clearBotTimers(room);
  room.continueReady = new Set();

  const participants = room.players.map(player => ({
    id: player.id,
    name: player.name,
    isBot: player.isBot || player.botControlled,
    level: player.isBot
      ? player.level
      : player.botControlled
        ? 'tactician'
        : null,
    connected: player.isBot || player.connected,
  }));

  room.game = createGameState(participants);
  startGameState(room.game);
  announceIntro(room);
}

function createRoom(session) {
  const room = {
    code: generateRoomCode(),
    seats: 5,
    players: [],
    host: session.token,
    game: null,
    phaseTimer: null,
    botTimers: new Map(),
    cleanupTimer: null,
    continueReady: new Set(),
  };

  room.players.push(createHuman(session, room));
  rooms.set(room.code, room);
  session.room = room.code;

  sendEntered(session, room);
  broadcastLobby(room);
}

function joinRoom(session, code) {
  const room = getRoom(code);

  if (!room || room.game) {
    sendError(session.ws, 'Комната не найдена или игра уже началась');
    return false;
  }

  if (room.players.length >= room.seats) {
    sendError(session.ws, 'В комнате нет свободных мест');
    return false;
  }

  const player = createHuman(session, room);
  room.players.push(player);
  session.room = room.code;

  sendEntered(session, room);
  broadcastLobby(room);
  return true;
}

function deleteRoom(room) {
  if (!room) return;

  clearPhaseTimer(room);
  clearBotTimers(room);

  if (room.cleanupTimer) {
    clearTimeout(room.cleanupTimer);
    room.cleanupTimer = null;
  }

  for (const player of room.players) {
    clearDisconnectTimer(player);

    if (player.isBot) continue;

    const session = sessions.get(player.token);
    if (session && session.room === room.code) {
      session.room = null;
    }
  }

  rooms.delete(room.code);
}

function removeHuman(room, player) {
  if (!room || !player || player.isBot) return;

  clearDisconnectTimer(player);
  room.players = room.players.filter(candidate => candidate !== player);

  const session = sessions.get(player.token);
  if (session && session.room === room.code) {
    session.room = null;
  }

  transferHost(room);

  const humansRemain = room.players.some(candidate => !candidate.isBot);
  if (!humansRemain && (!room.game || room.game.phase === 'over')) {
    deleteRoom(room);
    return;
  }

  if (!room.game) {
    broadcastLobby(room);
  } else if (room.game.phase === 'over') {
    broadcastPhase(room);
  }
}

function markDisconnected(room, player) {
  if (!room || !player || player.isBot) return;

  player.connected = false;
  player.ws = null;

  const gamePlayer = getGamePlayer(room, player.id);
  if (gamePlayer) gamePlayer.connected = false;

  if (!room.game) {
    transferHost(room);
    broadcastLobby(room);
  } else if (room.game.phase !== 'over') {
    broadcastPhase(room);
    broadcastContinueStatus(room);
    checkContinueReady(room);
  }

  clearDisconnectTimer(player);
  player.disconnectTimer = setTimeout(() => {
    player.disconnectTimer = null;

    if (
      rooms.get(room.code) !== room ||
      player.connected ||
      !room.players.includes(player)
    ) {
      return;
    }

    if (!room.game || room.game.phase === 'over') {
      removeHuman(room, player);
      return;
    }

    const currentGamePlayer = getGamePlayer(room, player.id);
    if (!currentGamePlayer || !currentGamePlayer.alive) return;

    applyBotControl(room, player, true);
    broadcastPhase(room);

    if (room.game.phase === 'vote') {
      scheduleBotVotes(room);
    } else {
      broadcastContinueStatus(room);
      checkContinueReady(room);
    }
  }, TIMING.DISCONNECT_GRACE_MS);
}

function attachSession(session, room, player) {
  if (player.ws && player.ws !== session.ws) {
    player.ws.session = null;
    try {
      player.ws.close(4001, 'Подключение заменено');
    } catch {
      // Старый сокет уже мог завершиться.
    }
  }

  clearDisconnectTimer(player);

  player.ws = session.ws;
  player.connected = true;
  session.room = room.code;

  if (room.host === null && !player.isBot) {
    room.host = player.id;
  }

  if (room.game) {
    const gamePlayer = getGamePlayer(room, player.id);
    if (gamePlayer) gamePlayer.connected = true;

    if (!player.isBot && player.botControlled) {
      if (['intro', 'calc', 'reveal', 'over'].includes(room.game.phase)) {
        applyBotControl(room, player, false);
      } else {
        player.pendingReturn = true;
      }
    }
  }

  sendEntered(session, room);

  if (!room.game) {
    broadcastLobby(room);
    return;
  }

  sendCurrentSnapshot(session.ws, room, player);
  broadcastPhase(room, session.ws);
  broadcastContinueStatus(room);
}

function disconnectSession(session, ws) {
  if (!session || session.ws !== ws) return;

  session.ws = null;
  if (!session.room) return;

  const room = rooms.get(session.room);
  if (!room) {
    session.room = null;
    return;
  }

  const player = room.players.find(candidate =>
    !candidate.isBot && candidate.token === session.token
  );

  if (!player) {
    session.room = null;
    return;
  }

  markDisconnected(room, player);
}

function handleLeave(session, ws, room, player) {
  if (!room || !player) return;

  const activeGame = room.game && room.game.phase !== 'over';

  if (activeGame) {
    send(ws, {
      t: 'left',
      inGame: true,
      deadline: room.game.deadline,
    });

    player.ws = null;
    player.connected = false;

    if (session.ws === ws) session.ws = null;

    markDisconnected(room, player);

    try {
      ws.close(1000, 'Вы вышли из игры');
    } catch {
      // Сокет уже мог закрыться.
    }

    return;
  }

  send(ws, { t: 'left', inGame: false, deadline: 0 });
  removeHuman(room, player);
}

function isValidBotLevel(value) {
  return [
    'novice',
    'tactician',
    'genius',
    'Новичок',
    'Тактик',
    'Гений',
    1,
    2,
    3,
  ].includes(value);
}

function handleConfig(session, room, player, message) {
  if (room.game || room.host !== player.id) {
    sendError(session.ws, 'Настройки доступны только хосту в лобби');
    return;
  }

  if (
    !Number.isInteger(message.seats) ||
    message.seats < 3 ||
    message.seats > 10 ||
    !Array.isArray(message.bots) ||
    message.bots.some(bot =>
      !bot ||
      !Object.prototype.hasOwnProperty.call(bot, 'level') ||
      !isValidBotLevel(bot.level)
    )
  ) {
    sendError(session.ws, 'Неверные настройки стола');
    return;
  }

  const humans = room.players.filter(candidate => !candidate.isBot);

  if (
    humans.length > message.seats ||
    humans.length + message.bots.length > message.seats
  ) {
    sendError(session.ws, 'Участников больше, чем мест');
    return;
  }

  room.seats = message.seats;
  room.players = humans;

  for (const bot of message.bots) {
    room.players.push(createBot(room, bot.level));
  }

  broadcastLobby(room);
}

function startRoomGame(room) {
  if (room.cleanupTimer) {
    clearTimeout(room.cleanupTimer);
    room.cleanupTimer = null;
  }

  for (const player of room.players) {
    if (!player.isBot) {
      player.botControlled = false;
      player.pendingReturn = false;
    }
  }

  createGameForRoom(room);
}

function handleStart(session, room, player) {
  if (room.host !== player.id) {
    sendError(session.ws, 'Начать игру может только хост');
    return;
  }

  if (room.game && room.game.phase === 'over') {
    clearPhaseTimer(room);
    clearBotTimers(room);
    room.game = null;
    room.continueReady = new Set();

    for (const participant of room.players) {
      if (!participant.isBot) {
        participant.botControlled = false;
        participant.pendingReturn = false;
      }
    }

    broadcastLobby(room);
    return;
  }

  if (room.game || room.players.length < 2) {
    sendError(session.ws, 'Для старта нужны хотя бы два участника');
    return;
  }

  startRoomGame(room);
}

function handleContinue(room, player, message) {
  if (!room.game) return;
  if (!['intro', 'calc', 'reveal'].includes(room.game.phase)) return;
  if (message.phase && message.phase !== room.game.phase) return;
  if (Number.isInteger(message.round) && message.round !== room.game.round) return;
  if (player.botControlled || !player.connected) return;

  if (!room.continueReady) room.continueReady = new Set();
  room.continueReady.add(player.id);

  broadcastContinueStatus(room);
  checkContinueReady(room);
}

function handleHello(ws, message) {
  if (ws.session) {
    sendError(ws, 'Подключение уже зарегистрировано');
    return;
  }

  let session = typeof message.token === 'string'
    ? sessions.get(message.token)
    : null;

  if (!session) {
    if (!isValidName(message.name)) {
      sendError(ws, 'Ник должен содержать от 2 до 12 символов');
      return;
    }

    session = {
      token: randomUUID(),
      name: message.name.trim(),
      room: null,
      ws: null,
    };

    sessions.set(session.token, session);
  }

  if (session.ws && session.ws !== ws) {
    const oldSocket = session.ws;
    oldSocket.session = null;

    try {
      oldSocket.close(4001, 'Подключение заменено');
    } catch {
      // Старый сокет уже мог закрыться.
    }
  }

  session.ws = ws;
  ws.session = session;

  if (session.room && !rooms.has(session.room)) {
    session.room = null;
  }

  send(ws, {
    t: 'hello',
    token: session.token,
    room: session.room,
    deadline: 0,
  });

  if (session.room) {
    const room = rooms.get(session.room);
    const player = room && room.players.find(candidate =>
      !candidate.isBot && candidate.token === session.token
    );

    if (room && player) {
      attachSession(session, room, player);
      return;
    }

    session.room = null;
  }

  if (typeof message.room === 'string' && message.room.trim()) {
    joinRoom(session, message.room);
  }
}

function handleMessage(ws, message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    sendError(ws, 'Неверное сообщение');
    return;
  }

  if (message.t === 'hello') {
    handleHello(ws, message);
    return;
  }

  const session = ws.session;
  if (!session || session.ws !== ws) {
    sendError(ws, 'Сначала представьтесь');
    return;
  }

  if (session.room && !rooms.has(session.room)) {
    session.room = null;
  }

  if (message.t === 'create') {
    if (session.room) {
      sendError(ws, 'Вы уже находитесь в комнате');
      return;
    }

    createRoom(session);
    return;
  }

  if (message.t === 'join') {
    if (session.room) {
      sendError(ws, 'Вы уже находитесь в комнате');
      return;
    }

    if (typeof message.code !== 'string') {
      sendError(ws, 'Введите код комнаты');
      return;
    }

    joinRoom(session, message.code);
    return;
  }

  const room = session.room ? rooms.get(session.room) : null;
  const player = room && room.players.find(candidate =>
    !candidate.isBot && candidate.token === session.token
  );

  if (!room || !player) {
    sendError(ws, 'Вы не находитесь в комнате');
    return;
  }

  if (message.t === 'leave') {
    handleLeave(session, ws, room, player);
    return;
  }

  if (message.t === 'config') {
    handleConfig(session, room, player, message);
    return;
  }

  if (message.t === 'start') {
    handleStart(session, room, player);
    return;
  }

  if (message.t === 'continue') {
    handleContinue(room, player, message);
    return;
  }

  if (message.t === 'vote') {
    if (!room.game || player.botControlled || player.pendingReturn) {
      sendError(ws, 'Сейчас выбор недоступен');
      return;
    }

    const result = submitVote(room.game, player.id, message.n);
    if (!result.ok) {
      sendError(ws, result.msg || 'Выбор не принят');
      return;
    }

    send(ws, { t: 'voteOk', deadline: room.game.deadline });

    if (everyoneVoted(room.game)) {
      resolveRound(room);
    }

    return;
  }

  sendError(ws, 'Неизвестная команда');
}

wss.on('connection', ws => {
  ws.on('message', data => {
    try {
      const message = JSON.parse(data.toString());
      handleMessage(ws, message);
    } catch {
      sendError(ws, 'Не удалось обработать сообщение');
    }
  });

  ws.on('close', () => {
    disconnectSession(ws.session, ws);
  });

  ws.on('error', () => {
    // Закрытие сокета обработает событие close.
  });
});

server.listen(PORT, () => {
  console.log(`Сервер запущен: http://localhost:${PORT}`);
});