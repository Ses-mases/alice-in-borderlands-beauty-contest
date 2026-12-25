// public/client.js
'use strict';

const INTRO_TEXT =
  'КОРОЛЬ БУБНОВ ♦ КОНКУРС КРАСОТЫ. Правила: каждый выбирает число от 0 до 100. Среднее значение всех чисел, умноженное на 0,8, — цель раунда. Чьё число ближе всех к цели — победил. Остальные теряют одно очко. Достигнув −10, игрок казнён. Если ответ не выбран за 5 минут — дисквалификация. Игра окончена, когда останется один';

const LEVEL_LABELS = Object.freeze({
  novice: 'Новичок',
  tactician: 'Тактик',
  genius: 'Гений',
});

const PHASE_LABELS = Object.freeze({
  lobby: 'ЛОББИ',
  intro: 'ПРАВИЛА',
  vote: 'ГОЛОСОВАНИЕ',
  calc: 'РАСЧЁТ ЦЕЛИ',
  reveal: 'ИТОГИ РАУНДА',
  execution: 'КАЗНЬ',
  over: 'ИГРА ОКОНЧЕНА',
});

const SCREEN_IDS = Object.freeze([
  'screen-entry',
  'screen-lobby',
  'screen-intro',
  'screen-calc',
  'screen-game',
  'screen-over',
]);

const $ = id => document.getElementById(id);

const dom = {
  monitorRound: $('monitor-round'),
  monitorPhase: $('monitor-phase'),
  timer: $('timer'),
  entryForm: $('entry-form'),
  nameInput: $('name-input'),
  roomInput: $('room-input'),
  createButton: $('create-button'),
  lobbyLeaveButton: $('lobby-leave-button'),
  roomCode: $('room-code'),
  copyLinkButton: $('copy-link-button'),
  lobbyPlayers: $('lobby-players'),
  hostSettings: $('host-settings'),
  seatsInput: $('seats-input'),
  botSettings: $('bot-settings'),
  fillBotsButton: $('fill-bots-button'),
  applySettingsButton: $('apply-settings-button'),
  startButton: $('start-button'),
  lobbyHint: $('lobby-hint'),
  introAnnouncement: $('intro-announcement'),
  introRule: $('intro-rule'),
  introContinueButton: $('intro-continue-button'),
  calcPicks: $('calc-picks'),
  calcAvg: $('calc-avg'),
  calcTarget: $('calc-target'),
  calcNote: $('calc-note'),
  calcContinueButton: $('calc-continue-button'),
  tableStage: $('table-stage'),
  bgScale: $('bg-scale'),
  gamePlayers: $('game-players'),
  revealTargetWrap: $('reveal-target-wrap'),
  revealTarget: $('reveal-target'),
  gameAnnouncement: $('game-announcement'),
  revealContinueWrap: $('reveal-continue-wrap'),
  revealContinueButton: $('reveal-continue-button'),
  historyList: $('history-list'),
  votePanel: $('vote-panel'),
  numberGrid: $('number-grid'),
  selectedNumber: $('selected-number'),
  confirmVoteButton: $('confirm-vote-button'),
  voteStatus: $('vote-status'),
  finalTitle: $('final-title'),
  finalWinner: $('final-winner'),
  finalWinnerCard: $('final-winner-card'),
  statsBody: $('stats-body'),
  replayButton: $('replay-button'),
  finalLeaveButton: $('final-leave-button'),
  finalHint: $('final-hint'),
  toast: $('toast'),
  flash: $('flash'),
};

function makeTabId() {
  try {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
  } catch {
    // Запасной вариант для старых браузеров.
  }

  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

let tabId = sessionStorage.getItem('kod-tab-id');
if (!tabId) {
  tabId = makeTabId();
  sessionStorage.setItem('kod-tab-id', tabId);
}

const TOKEN_KEY = `kod-token-${tabId}`;
const ROOM_KEY = `kod-room-${tabId}`;
const NAME_KEY = `kod-name-${tabId}`;
const VOTE_KEY = `kod-vote-${tabId}`;

const queryRoom = new URLSearchParams(window.location.search).get('room');

const state = {
  socket: null,
  connected: false,
  helloDone: false,
  reconnectAttempts: 0,
  reconnectTimer: null,
  stableTimer: null,
  shouldReconnect: true,
  intentionalClose: false,
  pendingAction: null,
  token: localStorage.getItem(TOKEN_KEY) || '',
  room: localStorage.getItem(ROOM_KEY) || '',
  name: localStorage.getItem(NAME_KEY) || '',
  isHost: false,
  lobby: null,
  phase: null,
  ruleText: '',
  calc: null,
  reveal: null,
  executionNames: [],
  disqualifiedNames: [],
  history: [],
  currentScreen: 'entry',
  selectedNumber: null,
  submittedNumber: null,
  pendingVoteNumber: null,
  voteAccepted: false,
  submittingVote: false,
  continueSent: false,
  autoContinueTriggered: false,
  continueStatus: null,
  lastPhaseKey: '',
  toastTimer: null,
  avatarCache: new Map(),
};

const initialRoom = (queryRoom || state.room).trim().toUpperCase();
if (initialRoom) dom.roomInput.value = initialRoom;
if (state.name) dom.nameInput.value = state.name;

// Генератор случайных миниатюр (портреты участников)
function hashString(input) {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;

  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ code, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ code, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ code, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ code, 2716044179);
  }

  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);

  return (h1 ^ h2 ^ h3 ^ h4) >>> 0;
}

function createSeededRng(seedText) {
  let seed = hashString(seedText) || 1;
  return () => {
    seed |= 0;
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rgb(color, alpha = 1) {
  return `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${alpha})`;
}

function mixColor(first, second, ratio) {
  const t = Math.max(0, Math.min(1, ratio));
  return [
    Math.round(first[0] + (second[0] - first[0]) * t),
    Math.round(first[1] + (second[1] - first[1]) * t),
    Math.round(first[2] + (second[2] - first[2]) * t),
  ];
}

function generatePortraitDataUrl(seedKey) {
  const width = 180;
  const height = 240;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const rand = createSeededRng(seedKey);
  const between = (min, max) => min + rand() * (max - min);
  const pick = items => items[Math.floor(rand() * items.length)];
  const chance = probability => rand() < probability;

  const palettes = [
    {
      bgTop: [6, 11, 16],
      bgBot: [14, 24, 32],
      halo: [168, 206, 214],
      skinLight: [204, 218, 218],
      skinMid: [132, 152, 158],
      skinShadow: [32, 46, 54],
      accent: [122, 156, 168],
    },
    {
      bgTop: [8, 12, 16],
      bgBot: [18, 26, 32],
      halo: [188, 210, 216],
      skinLight: [222, 226, 222],
      skinMid: [146, 158, 162],
      skinShadow: [28, 38, 44],
      accent: [168, 92, 74],
    },
    {
      bgTop: [5, 9, 14],
      bgBot: [12, 22, 29],
      halo: [152, 194, 208],
      skinLight: [212, 212, 206],
      skinMid: [136, 146, 148],
      skinShadow: [34, 42, 48],
      accent: [98, 128, 138],
    },
  ];

  const palette = pick(palettes);
  const lightDir = pick([-1, 1, 0]);
  const headTilt = between(-0.06, 0.06);
  const faceWidth = between(29, 35);
  const craniumHeight = between(39, 45);
  const jawHeight = between(44, 52);
  const jawType = pick(['oval', 'angular', 'sharp', 'square']);
  const hairStyle = pick([
    'parted',
    'messy',
    'longWavy',
    'curtain',
    'slick',
    'bob',
    'curly',
    'buzz',
    'hooded',
  ]);
  const hairShade = pick([
    [12, 16, 20],
    [22, 28, 34],
    [42, 48, 54],
    [188, 194, 192],
  ]);
  const hairHighlight = mixColor(hairShade, [225, 236, 238], 0.28);
  const outfit = hairStyle === 'hooded'
    ? 'hoodie'
    : pick(['suit', 'striped', 'jacket', 'turtleneck', 'hoodie']);
  const isLightHoodie = outfit === 'hoodie' && chance(0.5);
  const expression = pick(['stoic', 'tense', 'glare', 'smirk', 'weary']);
  const glasses = pick(['none', 'none', 'none', 'thinRect', 'thickRect', 'round']);
  const facialHair = chance(0.24) ? pick(['stubble', 'goatee']) : 'none';
  const steepledHands = outfit === 'suit' && chance(0.28);

  const cx = width / 2;
  const hy = 98;
  const eyeY = hy + between(-1, 2);
  const eyeX = between(13.5, 16.5);
  const browY = eyeY - between(9.5, 12);

  const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
  bgGrad.addColorStop(0, rgb(palette.bgTop));
  bgGrad.addColorStop(1, rgb(palette.bgBot));
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = 'rgba(180, 215, 224, 0.04)';
  for (let x = 14; x < width; x += 28) {
    ctx.fillRect(x, 0, 1, height);
  }

  const halo = ctx.createRadialGradient(
    cx + lightDir * 12,
    hy - 4,
    8,
    cx,
    hy,
    112,
  );
  halo.addColorStop(0, rgb(palette.halo, 0.26));
  halo.addColorStop(0.55, rgb(palette.halo, 0.08));
  halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, width, height);

  const traceHeadPath = () => {
    const jawWidth = jawType === 'square'
      ? faceWidth * 0.86
      : jawType === 'sharp'
        ? faceWidth * 0.62
        : jawType === 'angular'
          ? faceWidth * 0.76
          : faceWidth * 0.72;
    const chinWidth = jawType === 'square' ? 12 : jawType === 'sharp' ? 4 : 8;

    ctx.beginPath();
    ctx.moveTo(cx, hy - craniumHeight);
    ctx.bezierCurveTo(
      cx + faceWidth * 0.9,
      hy - craniumHeight,
      cx + faceWidth,
      hy - craniumHeight * 0.35,
      cx + faceWidth * 0.96,
      hy + 8,
    );
    ctx.bezierCurveTo(
      cx + faceWidth * 0.92,
      hy + jawHeight * 0.56,
      cx + jawWidth,
      hy + jawHeight * 0.82,
      cx + chinWidth,
      hy + jawHeight,
    );
    ctx.quadraticCurveTo(cx, hy + jawHeight + 3, cx - chinWidth, hy + jawHeight);
    ctx.bezierCurveTo(
      cx - jawWidth,
      hy + jawHeight * 0.82,
      cx - faceWidth * 0.92,
      hy + jawHeight * 0.56,
      cx - faceWidth * 0.96,
      hy + 8,
    );
    ctx.bezierCurveTo(
      cx - faceWidth,
      hy - craniumHeight * 0.35,
      cx - faceWidth * 0.9,
      hy - craniumHeight,
      cx,
      hy - craniumHeight,
    );
    ctx.closePath();
  };

  ctx.save();
  ctx.translate(cx, hy + 18);
  ctx.rotate(headTilt);
  ctx.translate(-cx, -(hy + 18));

  if (hairStyle === 'hooded') {
    const hoodColor = isLightHoodie ? [188, 198, 200] : [22, 30, 36];
    ctx.fillStyle = rgb(hoodColor);
    ctx.beginPath();
    ctx.moveTo(cx - 50, hy + 52);
    ctx.bezierCurveTo(cx - 54, hy - 14, cx - 44, hy - 62, cx, hy - 64);
    ctx.bezierCurveTo(cx + 44, hy - 62, cx + 54, hy - 14, cx + 50, hy + 52);
    ctx.closePath();
    ctx.fill();
  } else if (hairStyle === 'longWavy' || hairStyle === 'bob' || hairStyle === 'curtain') {
    const hairLen = hairStyle === 'longWavy' ? 116 : hairStyle === 'bob' ? 56 : 44;
    const spread = hairStyle === 'longWavy' ? 49 : 44;
    ctx.fillStyle = rgb(hairShade);
    ctx.beginPath();
    ctx.moveTo(cx - spread, hy + hairLen);
    ctx.bezierCurveTo(
      cx - spread - 6,
      hy + 20,
      cx - faceWidth - 14,
      hy - craniumHeight - 10,
      cx,
      hy - craniumHeight - 12,
    );
    ctx.bezierCurveTo(
      cx + faceWidth + 14,
      hy - craniumHeight - 10,
      cx + spread + 6,
      hy + 20,
      cx + spread,
      hy + hairLen,
    );
    ctx.closePath();
    ctx.fill();
  } else if (hairStyle === 'curly') {
    ctx.fillStyle = rgb(hairShade);
    for (let i = 0; i < 18; i += 1) {
      const angle = Math.PI + (i / 17) * Math.PI;
      const rx = cx + Math.cos(angle) * (faceWidth + 6);
      const ry = hy - 8 + Math.sin(angle) * (craniumHeight + 8);
      ctx.beginPath();
      ctx.arc(rx, ry, between(10, 16), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const shoulderY = hy + 68;
  const shoulderW = between(68, 82);
  const clothDark = [12, 18, 24];
  const clothMid = outfit === 'hoodie' && isLightHoodie
    ? [186, 196, 198]
    : outfit === 'striped'
      ? [164, 178, 182]
      : outfit === 'jacket'
        ? mixColor([26, 36, 44], palette.accent, 0.35)
        : [18, 25, 32];

  const clothGrad = ctx.createLinearGradient(
    cx + lightDir * 60,
    shoulderY,
    cx - lightDir * 60,
    height,
  );
  clothGrad.addColorStop(0, rgb(clothMid));
  clothGrad.addColorStop(1, rgb(clothDark));

  ctx.fillStyle = clothGrad;
  ctx.beginPath();
  ctx.moveTo(cx - 20, shoulderY - 8);
  ctx.quadraticCurveTo(cx - shoulderW * 0.72, shoulderY + 4, cx - shoulderW, height + 24);
  ctx.lineTo(cx + shoulderW, height + 24);
  ctx.quadraticCurveTo(cx + shoulderW * 0.72, shoulderY + 4, cx + 20, shoulderY - 8);
  ctx.closePath();
  ctx.fill();

  if (outfit === 'striped') {
    ctx.strokeStyle = 'rgba(12, 20, 26, 0.45)';
    ctx.lineWidth = 2;
    for (let x = cx - 64; x <= cx + 64; x += 6) {
      ctx.beginPath();
      ctx.moveTo(x, shoulderY + 2);
      ctx.lineTo(x + (x - cx) * 0.08, height + 10);
      ctx.stroke();
    }
  }

  const neckW = between(14, 18);
  const neckGrad = ctx.createLinearGradient(
    cx + lightDir * 24,
    hy + 32,
    cx - lightDir * 24,
    shoulderY + 24,
  );
  neckGrad.addColorStop(0, rgb(palette.skinMid));
  neckGrad.addColorStop(1, rgb(palette.skinShadow));
  ctx.fillStyle = neckGrad;
  ctx.beginPath();
  ctx.moveTo(cx - neckW, hy + 28);
  ctx.lineTo(cx + neckW, hy + 28);
  ctx.lineTo(cx + neckW + 6, shoulderY + 28);
  ctx.quadraticCurveTo(cx, shoulderY + 40, cx - neckW - 6, shoulderY + 28);
  ctx.closePath();
  ctx.fill();

  const chinCast = ctx.createLinearGradient(0, hy + 34, 0, hy + 68);
  chinCast.addColorStop(0, 'rgba(4, 8, 12, 0.85)');
  chinCast.addColorStop(1, 'rgba(4, 8, 12, 0)');
  ctx.fillStyle = chinCast;
  ctx.fillRect(cx - neckW - 4, hy + 34, (neckW + 4) * 2, 34);

  if (outfit === 'suit') {
    ctx.fillStyle = rgb(palette.skinLight, 0.92);
    ctx.beginPath();
    ctx.moveTo(cx - 18, shoulderY - 2);
    ctx.lineTo(cx, shoulderY + 52);
    ctx.lineTo(cx + 18, shoulderY - 2);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = 'rgba(10, 16, 22, 0.95)';
    ctx.beginPath();
    ctx.moveTo(cx - 5, shoulderY + 8);
    ctx.lineTo(cx + 5, shoulderY + 8);
    ctx.lineTo(cx + 8, height + 8);
    ctx.lineTo(cx - 8, height + 8);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = 'rgba(12, 18, 24, 0.95)';
    ctx.beginPath();
    ctx.moveTo(cx - 21, shoulderY - 6);
    ctx.lineTo(cx - 32, shoulderY + 14);
    ctx.lineTo(cx, shoulderY + 54);
    ctx.closePath();
    ctx.moveTo(cx + 21, shoulderY - 6);
    ctx.lineTo(cx + 32, shoulderY + 14);
    ctx.lineTo(cx, shoulderY + 54);
    ctx.closePath();
    ctx.fill();
  } else if (outfit === 'turtleneck') {
    ctx.fillStyle = 'rgba(10, 16, 22, 0.96)';
    ctx.fillRect(cx - neckW - 4, shoulderY - 12, (neckW + 4) * 2, 24);
  } else if (outfit === 'jacket') {
    ctx.fillStyle = rgb(palette.accent, 0.45);
    ctx.beginPath();
    ctx.moveTo(cx - 24, shoulderY - 2);
    ctx.lineTo(cx, shoulderY + 46);
    ctx.lineTo(cx + 24, shoulderY - 2);
    ctx.lineTo(cx + 14, shoulderY - 6);
    ctx.lineTo(cx, shoulderY + 28);
    ctx.lineTo(cx - 14, shoulderY - 6);
    ctx.closePath();
    ctx.fill();
  }

  for (const side of [-1, 1]) {
    ctx.fillStyle = side === lightDir
      ? rgb(palette.skinMid)
      : rgb(palette.skinShadow);
    ctx.beginPath();
    ctx.ellipse(
      cx + side * (faceWidth - 1),
      hy + 6,
      4.8,
      10.5,
      side * 0.14,
      0,
      Math.PI * 2,
    );
    ctx.fill();
  }

  if (lightDir === 0) {
    const topGrad = ctx.createLinearGradient(0, hy - craniumHeight, 0, hy + jawHeight);
    topGrad.addColorStop(0, rgb(palette.skinLight));
    topGrad.addColorStop(0.55, rgb(palette.skinMid));
    topGrad.addColorStop(1, rgb(palette.skinShadow));
    ctx.fillStyle = topGrad;
  } else {
    const faceGrad = ctx.createLinearGradient(
      cx + lightDir * faceWidth * 1.1,
      hy - 28,
      cx - lightDir * faceWidth * 1.1,
      hy + 28,
    );
    faceGrad.addColorStop(0, rgb(palette.skinLight));
    faceGrad.addColorStop(0.52, rgb(palette.skinMid));
    faceGrad.addColorStop(1, rgb(palette.skinShadow));
    ctx.fillStyle = faceGrad;
  }

  traceHeadPath();
  ctx.fill();

  ctx.save();
  traceHeadPath();
  ctx.clip();

  const shadowSide = lightDir === 0 ? 1 : -lightDir;
  const cheekShadow = ctx.createRadialGradient(
    cx + shadowSide * faceWidth * 0.52,
    hy + 14,
    2,
    cx + shadowSide * faceWidth * 0.52,
    hy + 14,
    30,
  );
  cheekShadow.addColorStop(0, 'rgba(6, 11, 16, 0.55)');
  cheekShadow.addColorStop(1, 'rgba(6, 11, 16, 0)');
  ctx.fillStyle = cheekShadow;
  ctx.fillRect(cx - 46, hy - 20, 92, 84);

  const foreheadSpot = ctx.createRadialGradient(
    cx + lightDir * 10,
    hy - 24,
    2,
    cx + lightDir * 10,
    hy - 24,
    26,
  );
  foreheadSpot.addColorStop(0, rgb(palette.skinLight, 0.42));
  foreheadSpot.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = foreheadSpot;
  ctx.fillRect(cx - 40, hy - 50, 80, 48);

  for (const side of [-1, 1]) {
    const socket = ctx.createRadialGradient(
      cx + side * eyeX,
      eyeY - 2,
      2,
      cx + side * eyeX,
      eyeY,
      15,
    );
    socket.addColorStop(0, 'rgba(8, 13, 18, 0.58)');
    socket.addColorStop(1, 'rgba(8, 13, 18, 0)');
    ctx.fillStyle = socket;
    ctx.fillRect(cx + side * eyeX - 16, eyeY - 16, 32, 26);
  }

  if (facialHair === 'stubble') {
    ctx.fillStyle = 'rgba(10, 16, 22, 0.35)';
    ctx.fillRect(cx - faceWidth, hy + 22, faceWidth * 2, jawHeight - 16);
  } else if (facialHair === 'goatee') {
    ctx.fillStyle = rgb(hairShade, 0.72);
    ctx.beginPath();
    ctx.ellipse(cx, hy + jawHeight - 7, 10, 7, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  for (const side of [-1, 1]) {
    const ex = cx + side * eyeX;
    const eyeW = between(5.6, 6.8);
    const eyeH = expression === 'glare' || expression === 'weary' ? 2.4 : 3.2;

    ctx.fillStyle = 'rgba(196, 212, 214, 0.85)';
    ctx.beginPath();
    ctx.ellipse(ex, eyeY, eyeW, eyeH, side * -0.05, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgba(12, 18, 24, 0.96)';
    ctx.beginPath();
    ctx.arc(ex, eyeY, Math.min(2.8, eyeH + 0.3), 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgba(236, 246, 248, 0.92)';
    ctx.fillRect(ex + lightDir * 0.7 - 0.6, eyeY - 1.2, 1.3, 1.3);

    ctx.strokeStyle = 'rgba(6, 10, 14, 0.92)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(ex - eyeW - 0.8, eyeY + 0.5);
    ctx.quadraticCurveTo(ex, eyeY - eyeH - 1.2, ex + eyeW + 0.8, eyeY + 0.5);
    ctx.stroke();

    const browTilt = expression === 'glare' || expression === 'tense'
      ? side * -2.2
      : expression === 'weary'
        ? side * 1.4
        : side * -0.5;
    ctx.strokeStyle = rgb(hairShade, 0.92);
    ctx.lineWidth = between(2.1, 3.1);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(ex - side * 7, browY + browTilt);
    ctx.quadraticCurveTo(ex, browY - 2, ex + side * 8, browY - browTilt * 0.6);
    ctx.stroke();
  }

  const noseTipY = hy + between(17, 21);
  const noseSide = lightDir === 0 ? 1 : -lightDir;
  ctx.fillStyle = 'rgba(10, 16, 22, 0.45)';
  ctx.beginPath();
  ctx.moveTo(cx, eyeY + 1);
  ctx.lineTo(cx + noseSide * 5.5, noseTipY);
  ctx.lineTo(cx, noseTipY + 2.5);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = rgb(palette.skinLight, 0.62);
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(cx - noseSide * 1.2, eyeY + 2);
  ctx.lineTo(cx - noseSide * 0.6, noseTipY - 1);
  ctx.stroke();

  ctx.fillStyle = 'rgba(8, 13, 18, 0.85)';
  ctx.beginPath();
  ctx.ellipse(cx - 3.2, noseTipY + 1.2, 1.8, 1, 0.25, 0, Math.PI * 2);
  ctx.ellipse(cx + 3.2, noseTipY + 1.2, 1.8, 1, -0.25, 0, Math.PI * 2);
  ctx.fill();

  const mouthY = noseTipY + between(12, 15);
  const mouthW = between(8.5, 11.5);
  const cornerDy = expression === 'smirk'
    ? -1.6
    : expression === 'tense'
      ? 1.1
      : 0;

  ctx.fillStyle = 'rgba(16, 22, 28, 0.78)';
  ctx.beginPath();
  ctx.moveTo(cx - mouthW, mouthY + (expression === 'smirk' ? 0.5 : cornerDy));
  ctx.quadraticCurveTo(cx, mouthY - 2.4, cx + mouthW, mouthY + cornerDy);
  ctx.quadraticCurveTo(
    cx,
    mouthY + 1.2,
    cx - mouthW,
    mouthY + (expression === 'smirk' ? 0.5 : cornerDy),
  );
  ctx.fill();

  ctx.fillStyle = rgb(palette.skinLight, 0.35);
  ctx.beginPath();
  ctx.ellipse(cx, mouthY + 2.8, mouthW * 0.55, 1.8, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();

  const drawStrand = (x1, y1, cx1, cy1, x2, y2, thickness, color) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = thickness;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo(cx1, cy1, x2, y2);
    ctx.stroke();
  };

  if (hairStyle === 'hooded') {
    const hoodRim = isLightHoodie ? [176, 188, 190] : [20, 28, 34];
    ctx.strokeStyle = rgb(hoodRim);
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.moveTo(cx - 42, hy + 46);
    ctx.bezierCurveTo(cx - 48, hy - 14, cx - 38, hy - 54, cx, hy - 56);
    ctx.bezierCurveTo(cx + 38, hy - 54, cx + 48, hy - 14, cx + 42, hy + 46);
    ctx.stroke();

    for (let i = -3; i <= 3; i += 1) {
      drawStrand(
        cx + i * 7,
        hy - craniumHeight - 2,
        cx + i * 9,
        hy - craniumHeight + 16,
        cx + i * 8 + 4,
        hy - 12,
        5.2,
        rgb(hairShade),
      );
    }
  } else if (hairStyle === 'buzz') {
    ctx.fillStyle = rgb(hairShade, 0.92);
    ctx.beginPath();
    ctx.arc(cx, hy - 10, faceWidth + 1, Math.PI, Math.PI * 2);
    ctx.fill();
  } else if (hairStyle === 'slick') {
    ctx.fillStyle = rgb(hairShade);
    ctx.beginPath();
    ctx.moveTo(cx - faceWidth, hy - 8);
    ctx.bezierCurveTo(
      cx - faceWidth - 3,
      hy - craniumHeight - 16,
      cx + faceWidth + 3,
      hy - craniumHeight - 16,
      cx + faceWidth,
      hy - 8,
    );
    ctx.quadraticCurveTo(cx, hy - craniumHeight + 14, cx - faceWidth, hy - 8);
    ctx.fill();
  } else if (hairStyle === 'curtain' || hairStyle === 'longWavy' || hairStyle === 'bob') {
    for (const side of [-1, 1]) {
      for (let i = 0; i < 4; i += 1) {
        drawStrand(
          cx + side * (2 + i * 5),
          hy - craniumHeight - 4,
          cx + side * (faceWidth * 0.72 + i * 4),
          hy - 10,
          cx + side * (faceWidth + 2),
          hy + (hairStyle === 'longWavy' ? 68 : 34),
          6.5 - i * 0.6,
          i === 1 ? rgb(hairHighlight) : rgb(hairShade),
        );
      }
    }
  } else {
    const count = hairStyle === 'messy' ? 11 : 8;
    for (let i = 0; i < count; i += 1) {
      const startX = cx - faceWidth + (i / (count - 1)) * faceWidth * 2;
      const tipX = startX + between(-10, 12);
      const tipY = hy - craniumHeight + between(14, 34);
      drawStrand(
        startX,
        hy - craniumHeight - 6,
        (startX + tipX) * 0.5,
        tipY - 10,
        tipX,
        tipY,
        between(5, 8.5),
        i % 3 === 0 ? rgb(hairHighlight) : rgb(hairShade),
      );
    }
  }

  if (glasses !== 'none') {
    const frameW = 12.2;
    const frameH = glasses === 'round' ? 10.2 : 8;
    const strokeCol = glasses === 'thickRect'
      ? 'rgba(10, 15, 20, 0.96)'
      : 'rgba(205, 224, 228, 0.82)';
    const strokeW = glasses === 'thickRect' ? 2.4 : 1.3;

    for (const side of [-1, 1]) {
      const gx = cx + side * eyeX;
      ctx.fillStyle = 'rgba(205, 230, 236, 0.08)';
      ctx.strokeStyle = strokeCol;
      ctx.lineWidth = strokeW;
      ctx.beginPath();
      if (glasses === 'round') {
        ctx.arc(gx, eyeY, frameH * 0.85, 0, Math.PI * 2);
      } else {
        ctx.rect(gx - frameW, eyeY - frameH, frameW * 2, frameH * 2);
      }
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = 'rgba(220, 240, 244, 0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(gx - 5, eyeY - 4);
      ctx.lineTo(gx + 1, eyeY + 4);
      ctx.stroke();
    }

    ctx.strokeStyle = strokeCol;
    ctx.lineWidth = strokeW;
    ctx.beginPath();
    ctx.moveTo(cx - eyeX + frameW, eyeY - 1);
    ctx.lineTo(cx + eyeX - frameW, eyeY - 1);
    ctx.stroke();
  }

  if (steepledHands) {
    ctx.fillStyle = rgb(palette.skinMid);
    ctx.beginPath();
    ctx.moveTo(cx - 22, height + 8);
    ctx.lineTo(cx - 4, hy + jawHeight - 2);
    ctx.lineTo(cx + 4, hy + jawHeight - 2);
    ctx.lineTo(cx + 22, height + 8);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(8, 12, 16, 0.72)';
    ctx.lineWidth = 1.4;
    for (let i = -2; i <= 2; i += 1) {
      ctx.beginPath();
      ctx.moveTo(cx + i * 3, hy + jawHeight + 4);
      ctx.lineTo(cx + i * 6, height);
      ctx.stroke();
    }
  }

  ctx.restore();

  try {
    const imgData = ctx.getImageData(0, 0, width, height);
    const data = imgData.data;

    for (let y = 0; y < height; y += 1) {
      const scanMul = y % 3 === 0 ? 0.9 : 1;
      const ny = (y - height * 0.45) / (height * 0.65);

      for (let x = 0; x < width; x += 1) {
        const idx = (y * width + x) * 4;
        const nx = (x - width * 0.5) / (width * 0.58);
        const vignette = Math.max(0.42, 1 - 0.36 * (nx * nx + ny * ny));
        const grain = (rand() - 0.5) * 18;

        for (let channel = 0; channel < 3; channel += 1) {
          let value = data[idx + channel] * scanMul * vignette + grain;
          value = ((value - 128) * 1.12) + 128;
          data[idx + channel] = Math.max(0, Math.min(255, value));
        }
      }
    }

    ctx.putImageData(imgData, 0, 0);
  } catch {
    // Если чтение пикселей заблокировано, оставляем исходный canvas.
  }

  return canvas.toDataURL('image/png');
}

function getAvatarUrl(player) {
  const roomPart = state.room || 'room';
  const idPart = player && player.id != null
    ? String(player.id)
    : player && player.name
      ? player.name
      : 'anon';
  const cacheKey = `${roomPart}:${idPart}`;

  if (state.avatarCache.has(cacheKey)) {
    return state.avatarCache.get(cacheKey);
  }

  if (state.avatarCache.size > 80) {
    state.avatarCache.clear();
  }

  const url = generatePortraitDataUrl(cacheKey);
  state.avatarCache.set(cacheKey, url);
  return url;
}

function setScreen(name) {
  state.currentScreen = name;

  const activeId = {
    entry: 'screen-entry',
    lobby: 'screen-lobby',
    intro: 'screen-intro',
    calc: 'screen-calc',
    game: 'screen-game',
    over: 'screen-over',
  }[name];

  for (const id of SCREEN_IDS) {
    $(id).hidden = id !== activeId;
  }

  document.body.classList.toggle(
    'voting',
    name === 'game' &&
      state.phase?.phase === 'vote' &&
      canCurrentPlayerVote(),
  );
}

function showToast(message) {
  if (!message) return;

  dom.toast.textContent = message;
  dom.toast.hidden = false;

  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    dom.toast.hidden = true;
  }, 3500);
}

function updateRoomUrl(code) {
  if (!code) return;

  const url = new URL(window.location.href);
  url.searchParams.set('room', code);
  window.history.replaceState({}, '', url);
}

function websocketUrl() {
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${window.location.host}`;
}

function sendMessage(message) {
  const socket = state.socket;

  if (!socket || socket.readyState !== WebSocket.OPEN) {
    showToast('Нет соединения с сервером');
    return false;
  }

  try {
    socket.send(JSON.stringify(message));
    return true;
  } catch {
    showToast('Не удалось отправить сообщение');
    return false;
  }
}

function getNameForHello() {
  const enteredName = dom.nameInput.value.trim();
  return enteredName || state.name;
}

function connect() {
  if (
    state.socket &&
    (
      state.socket.readyState === WebSocket.OPEN ||
      state.socket.readyState === WebSocket.CONNECTING
    )
  ) {
    return;
  }

  state.intentionalClose = false;
  state.helloDone = false;

  let socket;
  try {
    socket = new WebSocket(websocketUrl());
  } catch {
    scheduleReconnect();
    return;
  }

  state.socket = socket;

  socket.addEventListener('open', () => {
    if (state.socket !== socket) return;

    state.connected = true;
    state.helloDone = false;

    const name = getNameForHello();
    const message = {
      t: 'hello',
      name,
      ...(state.token ? { token: state.token } : {}),
    };

    try {
      socket.send(JSON.stringify(message));
    } catch {
      socket.close();
    }

    if (state.stableTimer) clearTimeout(state.stableTimer);
    state.stableTimer = setTimeout(() => {
      state.reconnectAttempts = 0;
    }, 10_000);
  });

  socket.addEventListener('message', event => {
    if (state.socket !== socket) return;

    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      showToast('Сервер прислал некорректный ответ');
      return;
    }

    handleMessage(message);
  });

  socket.addEventListener('close', () => {
    if (state.socket !== socket) return;

    state.connected = false;
    state.helloDone = false;
    state.socket = null;

    if (state.stableTimer) {
      clearTimeout(state.stableTimer);
      state.stableTimer = null;
    }

    if (state.shouldReconnect && !state.intentionalClose) {
      scheduleReconnect();
    }
  });

  socket.addEventListener('error', () => {
    if (state.socket === socket) {
      showToast('Связь с сервером прервана');
    }
  });
}

function scheduleReconnect() {
  if (!state.shouldReconnect || state.intentionalClose) return;
  if (state.reconnectTimer) return;

  if (state.reconnectAttempts >= 3) {
    showToast('Не удалось восстановить связь. Обновите страницу для новой попытки.');
    return;
  }

  state.reconnectAttempts += 1;
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    connect();
  }, 3000);
}

function runPendingAction() {
  if (!state.pendingAction || !state.helloDone) return;

  const action = state.pendingAction;
  state.pendingAction = null;

  if (action.type === 'create') {
    sendMessage({ t: 'create' });
  } else if (action.type === 'join') {
    sendMessage({ t: 'join', code: action.code });
  }
}

function beginAction(action) {
  const name = dom.nameInput.value.trim();

  if (name.length < 2 || name.length > 12) {
    showToast('Ник должен содержать от 2 до 12 символов');
    dom.nameInput.focus();
    return;
  }

  state.name = name;
  localStorage.setItem(NAME_KEY, name);
  state.shouldReconnect = true;
  state.reconnectAttempts = 0;
  state.pendingAction = action;

  if (state.socket?.readyState === WebSocket.OPEN && state.helloDone) {
    runPendingAction();
    return;
  }

  if (
    state.socket &&
    state.socket.readyState === WebSocket.CONNECTING
  ) {
    return;
  }

  connect();
}

function formatNumber(value) {
  if (!Number.isFinite(Number(value))) return '0';

  return Number(value)
    .toFixed(2)
    .replace(/\.?0+$/, '');
}

function formatTimer(deadline) {
  const secondsLeft = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
  const minutes = Math.floor(secondsLeft / 60);
  const seconds = secondsLeft % 60;

  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function getActiveContinueButton() {
  const phase = state.phase?.phase;
  if (phase === 'intro') return dom.introContinueButton;
  if (phase === 'calc') return dom.calcContinueButton;
  if (phase === 'reveal') return dom.revealContinueButton;
  return null;
}

function updateContinueButton() {
  const button = getActiveContinueButton();
  if (!button || !state.phase) return;

  const remainingMs = Math.max(0, state.phase.deadline - Date.now());
  const secLeft = Math.max(0, Math.ceil(remainingMs / 1000));
  const status = state.continueStatus;

  if (state.continueSent) {
    button.disabled = true;
    if (status && status.total > 1) {
      button.textContent = `ОЖИДАНИЕ (${status.ready}/${status.total}) · ${secLeft}`;
    } else {
      button.textContent = `ПЕРЕХОД… (${secLeft})`;
    }
    return;
  }

  button.disabled = false;
  button.textContent = `ПРОДОЛЖИТЬ (${secLeft})`;

  if (remainingMs <= 0 && !state.autoContinueTriggered) {
    state.autoContinueTriggered = true;
    button.click();
  }
}

function updateCountdown() {
  if (!state.phase || !Number.isFinite(state.phase.deadline)) {
    dom.timer.textContent = '—:——';
    dom.timer.classList.remove('danger');
    return;
  }

  const remainingMs = Math.max(0, state.phase.deadline - Date.now());
  const remainingSeconds = Math.ceil(remainingMs / 1000);

  dom.timer.textContent = formatTimer(state.phase.deadline);
  dom.timer.classList.toggle('danger', remainingSeconds <= 30);

  updateContinueButton();
}

function updateMonitor() {
  const phase = state.phase;

  if (!phase) {
    dom.monitorRound.textContent = 'РАУНД —';
    dom.monitorPhase.textContent = state.lobby ? 'ЛОББИ' : 'ОЖИДАНИЕ';
    for (let index = 1; index <= 3; index += 1) {
      const cell = $(`rule-indicator-${index}`);
      cell.classList.remove('active');
      cell.textContent = '';
    }
    updateCountdown();
    return;
  }

  dom.monitorRound.textContent = phase.round
    ? `РАУНД ${phase.round}`
    : 'РАУНД —';
  dom.monitorPhase.textContent = PHASE_LABELS[phase.phase] || 'ОЖИДАНИЕ';

  const rules = Math.max(0, Math.min(3, Number(phase.rules) || 0));
  for (let index = 1; index <= 3; index += 1) {
    const cell = $(`rule-indicator-${index}`);
    const active = index <= rules;
    cell.classList.toggle('active', active);
    cell.textContent = active ? '♦' : '';
  }

  updateCountdown();
}

function announce(element, text) {
  element.textContent = text || '';
  element.classList.remove('is-flicker');
  void element.offsetWidth;
  element.classList.add('is-flicker');
}

function makeElement(tagName, className, text) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

function createPortraitElement(player) {
  const frame = makeElement('div', 'portrait-frame');
  const img = document.createElement('img');
  img.className = 'portrait-img';
  img.alt = player?.name || '';
  img.src = getAvatarUrl(player);
  frame.append(img);
  return frame;
}

function saveSubmittedVote(round, number) {
  if (!state.room || !round || !Number.isInteger(number)) return;
  try {
    sessionStorage.setItem(
      VOTE_KEY,
      JSON.stringify({ room: state.room, round, n: number }),
    );
  } catch {
    // Игнорируем ошибку хранилища.
  }
}

function restoreSubmittedVote(round) {
  if (!state.room || !round) return null;
  try {
    const raw = sessionStorage.getItem(VOTE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      parsed.room === state.room &&
      parsed.round === round &&
      Number.isInteger(parsed.n)
    ) {
      return parsed.n;
    }
  } catch {
    // Игнорируем ошибку разбора.
  }
  return null;
}

function clearSavedVote() {
  try {
    sessionStorage.removeItem(VOTE_KEY);
  } catch {
    // Игнорируем ошибку.
  }
}

function handleHello(message) {
  if (typeof message.token === 'string') {
    state.token = message.token;
    localStorage.setItem(TOKEN_KEY, message.token);
  }

  state.helloDone = true;

  if (message.room) {
    state.pendingAction = null;
  } else {
    runPendingAction();
  }
}

function handleEntered(message) {
  state.room = String(message.code || '').toUpperCase();
  state.isHost = Boolean(message.isHost);

  if (state.room) {
    localStorage.setItem(ROOM_KEY, state.room);
    dom.roomInput.value = state.room;
    updateRoomUrl(state.room);
  }

  setScreen('lobby');
}

function handleLobby(message) {
  state.lobby = message;
  state.phase = null;
  state.calc = null;
  state.reveal = null;
  state.executionNames = [];
  state.disqualifiedNames = [];
  state.continueSent = false;
  state.autoContinueTriggered = false;
  state.continueStatus = null;
  state.room = String(message.code || state.room).toUpperCase();

  if (state.room) {
    localStorage.setItem(ROOM_KEY, state.room);
    dom.roomCode.textContent = state.room;
    updateRoomUrl(state.room);
  }

  const ownPlayer = (message.players || []).find(player =>
    player.id === state.token
  );
  state.isHost = Boolean(ownPlayer && ownPlayer.isHost);

  renderLobby();
  updateMonitor();
  setScreen('lobby');
}

function renderLobby() {
  if (!state.lobby) return;

  const seats = Number(state.lobby.seats) || 5;
  const players = Array.isArray(state.lobby.players)
    ? state.lobby.players
    : [];

  dom.roomCode.textContent = state.room || '----';
  dom.seatsInput.value = String(seats);
  dom.hostSettings.disabled = !state.isHost;

  dom.lobbyPlayers.replaceChildren();

  for (let index = 0; index < seats; index += 1) {
    const player = players[index];

    if (!player) {
      dom.lobbyPlayers.append(
        makeElement('div', 'lobby-card empty', `МЕСТО ${index + 1} · ПУСТО`),
      );
      continue;
    }

    const card = makeElement(
      'div',
      `lobby-card${player.connected ? '' : ' disconnected'}`,
    );

    const thumbWrap = makeElement('div', 'lobby-thumb');
    thumbWrap.append(createPortraitElement(player));

    const info = makeElement('div', 'lobby-card-info');
    const name = makeElement(
      'div',
      'lobby-card-name',
      `${player.isBot ? '▲ ' : ''}${player.name}`,
    );

    const details = [];
    if (player.isHost) details.push('ХОСТ');
    if (player.isBot) {
      details.push(LEVEL_LABELS[player.level] || 'БОТ');
    } else {
      details.push(player.connected ? 'ИГРОК' : 'НЕТ СВЯЗИ');
    }

    info.append(
      name,
      makeElement('div', 'lobby-card-meta', details.join(' · ')),
    );

    card.append(thumbWrap, info);
    dom.lobbyPlayers.append(card);
  }

  renderBotSettings();

  const occupied = players.length;
  dom.startButton.disabled = !state.isHost || occupied < 2;
  dom.lobbyHint.textContent = state.isHost
    ? `Занято мест: ${occupied} из ${seats}. Для начала нужно не менее двух участников.`
    : 'Настройки меняет хост комнаты.';
}

function renderBotSettings(preservedValues = null) {
  const lobby = state.lobby;
  if (!lobby) return;

  const seats = Number(dom.seatsInput.value) || Number(lobby.seats) || 5;
  const players = Array.isArray(lobby.players) ? lobby.players : [];
  const humans = players.filter(player => !player.isBot);
  const existingBots = players.filter(player => player.isBot);
  const freeCount = Math.max(0, seats - humans.length);
  const values = preservedValues || existingBots.map(bot => bot.level || 'tactician');

  dom.botSettings.replaceChildren();

  for (let index = 0; index < freeCount; index += 1) {
    const wrapper = makeElement('div', 'bot-setting');
    const label = makeElement('label', '', `СВОБОДНОЕ МЕСТО ${index + 1}`);
    const select = document.createElement('select');
    select.dataset.botSlot = String(index);

    const options = [
      { value: '', label: 'ПУСТО' },
      { value: 'novice', label: 'БОТ · НОВИЧОК' },
      { value: 'tactician', label: 'БОТ · ТАКТИК' },
      { value: 'genius', label: 'БОТ · ГЕНИЙ' },
    ];

    for (const optionData of options) {
      const option = document.createElement('option');
      option.value = optionData.value;
      option.textContent = optionData.label;
      select.append(option);
    }

    const value = values[index];
    if (value && LEVEL_LABELS[value]) {
      select.value = value;
    }

    select.disabled = !state.isHost;
    wrapper.append(label, select);
    dom.botSettings.append(wrapper);
  }
}

function readBotDraft() {
  return [...dom.botSettings.querySelectorAll('select')]
    .map(select => select.value);
}

function renderIntro() {
  const phase = state.phase;
  if (!phase) return;

  announce(
    dom.introAnnouncement,
    phase.round === 1 ? INTRO_TEXT : `РАУНД ${phase.round}`,
  );

  if (state.ruleText && phase.round > 1) {
    dom.introRule.hidden = false;
    announce(dom.introRule, `♦ ${state.ruleText}`);
  } else {
    dom.introRule.hidden = true;
    dom.introRule.textContent = '';
  }

  updateContinueButton();
}

function renderCalc() {
  const calc = state.calc;
  dom.calcPicks.replaceChildren();

  if (!calc) {
    dom.calcAvg.textContent = '—';
    dom.calcTarget.textContent = '—';
    dom.calcNote.textContent = '';
    updateContinueButton();
    return;
  }

  const numbers = Array.isArray(calc.numbers) ? calc.numbers : [];
  for (const num of numbers) {
    dom.calcPicks.append(
      makeElement('div', 'pick-box tech-box is-revealed', String(num)),
    );
  }

  dom.calcAvg.textContent = formatNumber(calc.avg);
  dom.calcTarget.textContent = formatNumber(calc.target);

  const notes = [];
  if (calc.specialHundred) {
    notes.push('ПРАВИЛО III · 100 ПОБЕЖДАЕТ 0');
  }
  if (calc.exactHit && calc.penaltyPerLoser === 2) {
    notes.push('ТОЧНОЕ СОВПАДЕНИЕ · ШТРАФ −2');
  }
  if (Array.isArray(calc.winners) && calc.winners.length === 0) {
    notes.push('ПОБЕДИТЕЛЕЙ НЕТ · ВСЕ ТЕРЯЮТ ПО 1 ОЧКУ');
  }
  if (Array.isArray(calc.disqualified) && calc.disqualified.length > 0) {
    notes.push(`ДИСКВАЛИФИКАЦИЯ (5 МИН БЕЗ ОТВЕТА): ${calc.disqualified.join(', ')}`);
  }

  dom.calcNote.textContent = notes.join(' · ');
  updateContinueButton();
}

function renderRevealTarget() {
  const reveal = state.reveal;
  const active = Boolean(
    reveal &&
    (state.phase?.phase === 'reveal' || state.phase?.phase === 'execution'),
  );

  dom.revealTargetWrap.hidden = !active;
  if (active) {
    dom.revealTarget.textContent = formatNumber(reveal.target);
  }
}

function getPhasePlayers() {
  if (state.phase && Array.isArray(state.phase.players)) {
    return state.phase.players;
  }

  return state.lobby && Array.isArray(state.lobby.players)
    ? state.lobby.players
    : [];
}

function findRevealPick(player) {
  if (!state.reveal || !Array.isArray(state.reveal.picks)) return null;

  return state.reveal.picks.find(pick =>
    pick.id === player.id ||
    (!pick.id && pick.name === player.name)
  ) || null;
}

function liquidLevel(score) {
  return `${Math.min(100, Math.max(0, -Number(score || 0) * 10))}%`;
}

function getPlayerStatus(player, pick) {
  const isDisqualified = Boolean(player.disqualified) ||
    state.disqualifiedNames.includes(player.name);

  if (state.phase?.phase === 'execution') {
    if (state.executionNames.includes(player.name)) {
      return isDisqualified ? 'ДИСКВАЛИФИКАЦИЯ' : 'КАЗНЬ';
    }
  }

  if (isDisqualified) return 'ДИСКВАЛИФИКАЦИЯ';
  if (player.alive === false) return 'КАЗНЁН';

  if (pick && state.phase?.phase !== 'vote') {
    if (!pick.valid) return 'ДУБЛЬ · −1';
    if (pick.winner) return 'ПОБЕДА';
    return `ПРОИГРЫШ · −${pick.penalty || 1}`;
  }

  if (player.id === state.token) {
    if (state.phase?.phase === 'vote' && state.voteAccepted) {
      return 'ВЫБОР ПРИНЯТ';
    }
    if (state.phase?.phase === 'vote') return 'ВАШ ХОД';
  }

  if (!player.connected && !player.isBot) return 'НЕТ СВЯЗИ';

  if (player.isBot) {
    const level = LEVEL_LABELS[player.level] || 'БОТ';
    return `▲ ${level.toLocaleUpperCase('ru')}`;
  }

  if (state.phase?.phase === 'vote') return 'ДУМАЕТ…';
  return 'ОЖИДАНИЕ';
}

function renderGamePlayers() {
  const players = getPhasePlayers();
  const count = players.length;
  const cols = count <= 5 ? Math.max(2, count) : Math.ceil(count / 2);
  const executionNames = state.executionNames || [];
  const isExecution = state.phase?.phase === 'execution';
  const isRevealOrExec = state.phase?.phase === 'reveal' || isExecution;

  dom.gamePlayers.style.setProperty('--player-cols', String(cols));
  dom.tableStage.classList.toggle('is-execution', isExecution);
  dom.bgScale.style.setProperty('--scale-tilt', isExecution ? '-10deg' : '0deg');
  dom.gamePlayers.replaceChildren();

  for (const player of players) {
    const pick = isRevealOrExec ? findRevealPick(player) : null;
    const isDisqualified = Boolean(player.disqualified) ||
      state.disqualifiedNames.includes(player.name);
    const isWinner = Boolean(pick && pick.winner);
    const isDying = executionNames.includes(player.name);
    const isDead = player.alive === false && !isDying;
    const isInvalid = Boolean(pick && !pick.valid);

    const classes = ['seat-card'];
    if (isWinner) classes.push('is-winner');
    if (isDying) classes.push('is-dying');
    if (isDead) classes.push('is-dead');
    if (isInvalid) classes.push('is-invalid');

    const card = makeElement('article', classes.join(' '));

    let badgeText = '\u00a0';
    if (isWinner) badgeText = 'WIN';
    else if (isDisqualified && (isDying || isDead || isRevealOrExec)) badgeText = 'ДИСКВ.';
    else if (isDying) badgeText = 'КАЗНЬ';
    else if (isDead) badgeText = 'DEAD';
    else if (isInvalid) badgeText = 'ДУБЛЬ';

    const badge = makeElement('div', 'seat-badge', badgeText);
    const frame = makeElement('div', 'seat-frame');

    const portrait = createPortraitElement(player);
    if (!player.connected && !player.isBot) {
      portrait.append(makeElement('span', 'portrait-tag danger', 'НЕТ СВЯЗИ'));
    } else if (player.botControlled) {
      portrait.append(makeElement('span', 'portrait-tag', 'АВТО'));
    }

    const scoreValue = Number.isInteger(player.score) ? player.score : 0;
    const meta = makeElement('div', 'seat-meta');
    const metaTop = makeElement('div', 'seat-meta-top');
    const nameEl = makeElement(
      'div',
      'seat-name',
      `${player.isBot ? '▲ ' : ''}${player.name}`,
    );
    const scoreEl = makeElement(
      'div',
      `seat-score${scoreValue <= -8 ? ' critical' : ''}`,
      String(scoreValue),
    );
    metaTop.append(nameEl, scoreEl);

    const tank = makeElement('div', 'tank');
    const tankFill = makeElement('div', 'tank-fill');
    tankFill.style.setProperty('--liquid-level', liquidLevel(scoreValue));
    tank.append(tankFill);
    meta.append(metaTop, tank);

    const pickSlot = makeElement('div', 'pick-slot');
    let pickBoxClass = 'pick-box hidden-box';
    let pickBoxText = '?';

    if (pick) {
      pickBoxClass = pick.valid
        ? 'pick-box tech-box is-revealed'
        : 'pick-box invalid-box is-revealed';
      pickBoxText = String(pick.n);
    } else if (isDisqualified) {
      pickBoxClass = 'pick-box disqualified-box';
      pickBoxText = 'ДСК';
    } else if (player.alive === false) {
      pickBoxClass = 'pick-box dead-box';
      pickBoxText = '—';
    } else if (
      player.id === state.token &&
      state.phase?.phase === 'vote' &&
      state.voteAccepted
    ) {
      pickBoxClass = 'pick-box self-locked-box';
      pickBoxText = state.submittedNumber != null
        ? String(state.submittedNumber)
        : '✓';
    }

    const pickBox = makeElement('div', pickBoxClass, pickBoxText);
    pickSlot.append(pickBox);

    const status = makeElement('div', 'seat-status', getPlayerStatus(player, pick));

    frame.append(portrait, meta, pickSlot, status);
    card.append(badge, frame);
    dom.gamePlayers.append(card);
  }
}

function canCurrentPlayerVote() {
  if (!state.phase || state.phase.phase !== 'vote') return false;

  const ownPlayer = getPhasePlayers().find(player => player.id === state.token);
  return Boolean(
    ownPlayer &&
    ownPlayer.alive !== false &&
    !ownPlayer.botControlled
  );
}

function updateVotePanel() {
  const visible = state.phase?.phase === 'vote' && canCurrentPlayerVote();
  dom.votePanel.hidden = !visible;
  document.body.classList.toggle('voting', visible);

  if (!visible) return;

  dom.selectedNumber.textContent = state.selectedNumber == null
    ? '—'
    : String(state.selectedNumber);

  for (const button of dom.numberGrid.querySelectorAll('.number-button')) {
    const selected = Number(button.dataset.number) === state.selectedNumber;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', selected ? 'true' : 'false');
  }

  const hasSelection = Number.isInteger(state.selectedNumber);
  const isUnchanged = state.voteAccepted &&
    state.submittedNumber != null &&
    state.selectedNumber === state.submittedNumber;

  dom.confirmVoteButton.disabled =
    !hasSelection ||
    state.submittingVote ||
    isUnchanged;

  if (isUnchanged) {
    dom.confirmVoteButton.textContent = 'ВЫБОР ПРИНЯТ';
    dom.voteStatus.textContent = 'ВЫБОР ПРИНЯТ. ДО КОНЦА ТАЙМЕРА ЕГО МОЖНО ИЗМЕНИТЬ.';
  } else if (state.voteAccepted && state.selectedNumber != null) {
    dom.confirmVoteButton.textContent = 'ИЗМЕНИТЬ ВЫБОР';
    dom.voteStatus.textContent = 'НОВЫЙ ВЫБОР БУДЕТ ПРИНЯТ ПОСЛЕ ПОДТВЕРЖДЕНИЯ.';
  } else {
    dom.confirmVoteButton.textContent = 'ПОДТВЕРДИТЬ';
    dom.voteStatus.textContent = state.voteAccepted
      ? 'ВЫБОР ПРИНЯТ'
      : 'ВЫБЕРИТЕ ЧИСЛО ОТ 0 ДО 100 (ТАЙМЕР 5 МИН, ДАЛЕЕ ДИСКВАЛИФИКАЦИЯ).';
  }
}

function renderHistory() {
  dom.historyList.replaceChildren();

  if (!state.history.length) {
    dom.historyList.append(
      makeElement('p', 'small muted', 'Вскрытых раундов пока нет.'),
    );
    return;
  }

  for (const record of [...state.history].sort((a, b) => b.round - a.round)) {
    const row = makeElement('div', 'history-row');
    const winners = Array.isArray(record.winners) && record.winners.length
      ? record.winners.join(', ')
      : 'победителей нет';
    const dqNote = Array.isArray(record.disqualified) && record.disqualified.length
      ? ` · дискв.: ${record.disqualified.join(', ')}`
      : '';

    row.append(
      makeElement('div', 'history-round', `РАУНД ${record.round}`),
      makeElement(
        'div',
        'history-result',
        `Среднее ${formatNumber(record.avg)} · цель ${formatNumber(record.target)} · победа: ${winners}${dqNote}`,
      ),
    );
    dom.historyList.append(row);
  }
}

function upsertHistory(record) {
  if (!record || !Number.isInteger(record.round)) return;

  state.history = state.history.filter(item => item.round !== record.round);
  state.history.push({
    round: record.round,
    avg: record.avg,
    target: record.target,
    winners: Array.isArray(record.winners) ? record.winners.slice() : [],
    picks: Array.isArray(record.picks) ? record.picks.map(pick => ({ ...pick })) : [],
    disqualified: Array.isArray(record.disqualified)
      ? record.disqualified.slice()
      : [],
  });

  renderHistory();
}

function revealAnnouncement(message) {
  const winners = Array.isArray(message.winners) ? message.winners : [];
  const picks = Array.isArray(message.picks) ? message.picks : [];
  const losers = picks.filter(pick => pick.lost);
  const dq = Array.isArray(message.disqualified) ? message.disqualified : [];
  let text;

  if (losers.length === 0) {
    text = 'В этом раунде проигравших нет';
  } else {
    const winnerText = winners.length ? winners.join(', ') : 'никто';
    const penalty = message.penaltyPerLoser === 2 ? '−2' : '−1';
    text =
      `Цель: ${formatNumber(message.target)}. ` +
      `Победа: ${winnerText}. ` +
      `Проигрыш: ${penalty}.`;
  }

  if (dq.length > 0) {
    text += ` Дисквалификация: ${dq.join(', ')}.`;
  }

  announce(dom.gameAnnouncement, text);
}

function renderFinal(message) {
  const clear = Boolean(message.clear);

  dom.finalTitle.textContent = clear ? 'GAME CLEAR' : 'ВЫЖИВШИХ НЕТ';
  dom.finalWinner.textContent = clear && message.winner
    ? `Выжил: ${message.winner}`
    : '';

  dom.finalWinnerCard.replaceChildren();
  const stats = Array.isArray(message.stats) ? message.stats : [];

  if (clear && message.winner) {
    const winnerStat = stats.find(stat =>
      stat.eliminatedRound == null && stat.place === 1
    ) || { name: message.winner };

    dom.finalWinnerCard.append(
      makeElement('div', 'final-winner-label', 'WIN'),
      createPortraitElement({ id: winnerStat.id, name: winnerStat.name }),
    );
    dom.finalWinnerCard.hidden = false;
  } else {
    dom.finalWinnerCard.hidden = true;
  }

  dom.statsBody.replaceChildren();

  for (const stat of stats) {
    const row = document.createElement('tr');
    const place = document.createElement('td');
    const name = document.createElement('td');
    const eliminated = document.createElement('td');
    const picks = document.createElement('td');

    place.textContent = stat.place == null ? '—' : String(stat.place);
    name.textContent = stat.name || 'Игрок';
    if (stat.eliminatedRound == null) {
      eliminated.textContent = 'Выжил';
    } else if (stat.disqualified) {
      eliminated.textContent = `${stat.eliminatedRound} (дискв.)`;
    } else {
      eliminated.textContent = String(stat.eliminatedRound);
    }
    picks.textContent = Array.isArray(stat.picks)
      ? stat.picks.join(' · ')
      : '';

    row.append(place, name, eliminated, picks);
    dom.statsBody.append(row);
  }

  dom.finalHint.textContent = state.isHost
    ? '«Играть снова» вернёт комнату в лобби. Новую игру запустит хост.'
    : 'Чтобы начать заново, дождитесь действий хоста комнаты.';

  setScreen('over');
}

function resetRoundInput() {
  state.selectedNumber = null;
  state.submittedNumber = null;
  state.pendingVoteNumber = null;
  state.voteAccepted = false;
  state.submittingVote = false;
}

function resetContinueState() {
  state.continueSent = false;
  state.autoContinueTriggered = false;
  state.continueStatus = null;
}

function handlePhase(message) {
  const previousKey = state.lastPhaseKey;
  state.phase = message;

  const key = `${message.phase}:${message.round}`;
  const isNewPhase = key !== previousKey;
  state.lastPhaseKey = key;

  if (isNewPhase) {
    resetContinueState();
  }

  if (isNewPhase && message.phase === 'vote') {
    resetRoundInput();
    state.calc = null;
    state.reveal = null;
    state.executionNames = [];
    state.disqualifiedNames = [];
    dom.gameAnnouncement.textContent = '';

    const restored = restoreSubmittedVote(message.round);
    if (restored != null) {
      state.selectedNumber = restored;
      state.pendingVoteNumber = restored;
    }
  }

  if (message.phase === 'intro') {
    state.calc = null;
    state.reveal = null;
    state.executionNames = [];
    state.disqualifiedNames = [];
    clearSavedVote();
    renderIntro();
    setScreen('intro');
  } else if (message.phase === 'calc') {
    dom.votePanel.hidden = true;
    renderCalc();
    setScreen('calc');
  } else if (
    message.phase === 'vote' ||
    message.phase === 'reveal' ||
    message.phase === 'execution'
  ) {
    const isReveal = message.phase === 'reveal';
    dom.revealContinueWrap.hidden = !isReveal;

    if (message.phase !== 'vote') {
      dom.votePanel.hidden = true;
    }

    setScreen('game');
    renderGamePlayers();
    renderRevealTarget();
    updateVotePanel();
    updateContinueButton();
  } else if (message.phase === 'over') {
    clearSavedVote();
    setScreen('over');
  }

  updateMonitor();
}

function handleRule(message) {
  state.ruleText = message.text || '';
  const index = Number(message.idx);

  if (Number.isInteger(index) && index >= 1 && index <= 3) {
    const cell = $(`rule-indicator-${index}`);
    cell.classList.add('active');
    cell.textContent = '♦';
  }

  if (state.phase?.phase === 'intro') {
    renderIntro();
  } else if (state.phase?.phase === 'vote') {
    announce(dom.gameAnnouncement, state.ruleText);
  }
}

function handleCalc(message) {
  state.calc = message;
  state.disqualifiedNames = Array.isArray(message.disqualified)
    ? message.disqualified
    : [];
  renderCalc();
}

function handleReveal(message) {
  state.reveal = message;
  state.executionNames = [];
  state.disqualifiedNames = Array.isArray(message.disqualified)
    ? message.disqualified
    : [];

  const record = {
    round: message.round || state.phase?.round,
    avg: message.avg,
    target: message.target,
    winners: message.winners || [],
    picks: message.picks || [],
    disqualified: state.disqualifiedNames,
  };

  upsertHistory(record);
  revealAnnouncement(message);
  renderGamePlayers();
  renderRevealTarget();
  updateContinueButton();
}

function handleExecution(message) {
  state.executionNames = Array.isArray(message.names) ? message.names : [];
  state.disqualifiedNames = Array.isArray(message.disqualifiedNames)
    ? message.disqualifiedNames
    : [];

  const dqSet = new Set(state.disqualifiedNames);
  const executed = state.executionNames.filter(name => !dqSet.has(name));
  const parts = [];
  if (executed.length > 0) parts.push(`КАЗНЬ: ${executed.join(', ')}`);
  if (state.disqualifiedNames.length > 0) {
    parts.push(`ДИСКВАЛИФИКАЦИЯ: ${state.disqualifiedNames.join(', ')}`);
  }
  if (parts.length > 0) {
    announce(dom.gameAnnouncement, parts.join(' · '));
  }

  renderGamePlayers();
  renderRevealTarget();

  dom.flash.classList.remove('active');
  void dom.flash.offsetWidth;
  dom.flash.classList.add('active');

  setTimeout(() => {
    dom.flash.classList.remove('active');
  }, 600);
}

function handleHistory(message) {
  if (!Array.isArray(message.rounds)) return;

  state.history = [];
  for (const record of message.rounds) {
    if (!record || !Number.isInteger(record.round)) continue;
    state.history.push({
      round: record.round,
      avg: record.avg,
      target: record.target,
      winners: Array.isArray(record.winners) ? record.winners : [],
      picks: Array.isArray(record.picks) ? record.picks : [],
      disqualified: Array.isArray(record.disqualified)
        ? record.disqualified
        : [],
    });
  }

  renderHistory();
}

function handleMessage(message) {
  if (!message || typeof message.t !== 'string') return;

  switch (message.t) {
    case 'hello':
      handleHello(message);
      break;

    case 'entered':
      handleEntered(message);
      break;

    case 'lobby':
      handleLobby(message);
      break;

    case 'phase':
      handlePhase(message);
      break;

    case 'rule':
      handleRule(message);
      break;

    case 'calc':
      handleCalc(message);
      break;

    case 'reveal':
      handleReveal(message);
      break;

    case 'continueStatus':
      if (
        state.phase &&
        message.phase === state.phase.phase &&
        message.round === state.phase.round
      ) {
        state.continueStatus = message;
        updateContinueButton();
      }
      break;

    case 'voteOk':
      state.voteAccepted = true;
      state.submittingVote = false;

      if (Number.isInteger(state.pendingVoteNumber)) {
        state.submittedNumber = state.pendingVoteNumber;
        saveSubmittedVote(state.phase?.round, state.submittedNumber);
      } else {
        const restored = restoreSubmittedVote(state.phase?.round);
        if (restored != null) {
          state.submittedNumber = restored;
          state.selectedNumber = restored;
        }
      }

      state.pendingVoteNumber = null;
      updateVotePanel();
      renderGamePlayers();
      break;

    case 'execution':
      handleExecution(message);
      break;

    case 'history':
      handleHistory(message);
      break;

    case 'over':
      renderFinal(message);
      break;

    case 'left':
      state.room = '';
      state.isHost = false;
      state.lobby = null;
      state.phase = null;
      state.calc = null;
      state.reveal = null;
      state.history = [];
      state.ruleText = '';
      state.executionNames = [];
      state.disqualifiedNames = [];
      state.lastPhaseKey = '';
      resetRoundInput();
      resetContinueState();
      clearSavedVote();
      localStorage.removeItem(ROOM_KEY);

      if (message.inGame) {
        state.intentionalClose = true;
        state.shouldReconnect = false;
        localStorage.removeItem(TOKEN_KEY);
        state.token = '';
      }

      updateMonitor();
      renderHistory();
      setScreen('entry');
      showToast(message.inGame
        ? 'Вы покинули комнату. Место останется за ботом после ожидания.'
        : 'Вы вышли из комнаты.');
      break;

    case 'error':
      showToast(message.msg || 'Ошибка');
      state.submittingVote = false;
      updateVotePanel();
      break;

    default:
      break;
  }
}

function submitContinue() {
  if (!state.phase) return;
  if (!['intro', 'calc', 'reveal'].includes(state.phase.phase)) return;
  if (state.continueSent) return;

  state.continueSent = true;
  state.autoContinueTriggered = true;
  updateContinueButton();

  sendMessage({
    t: 'continue',
    phase: state.phase.phase,
    round: state.phase.round,
  });
}

function buildNumberGrid() {
  dom.numberGrid.replaceChildren();

  for (let number = 0; number <= 100; number += 1) {
    const button = makeElement('button', 'number-button', String(number));
    button.type = 'button';
    button.dataset.number = String(number);
    button.setAttribute('aria-label', `Выбрать ${number}`);
    button.setAttribute('aria-pressed', 'false');

    button.addEventListener('click', () => {
      if (!canCurrentPlayerVote()) return;

      state.selectedNumber = number;
      updateVotePanel();
    });

    dom.numberGrid.append(button);
  }
}

function confirmVote() {
  if (
    !canCurrentPlayerVote() ||
    !Number.isInteger(state.selectedNumber) ||
    state.selectedNumber < 0 ||
    state.selectedNumber > 100 ||
    state.submittingVote
  ) {
    return;
  }

  state.pendingVoteNumber = state.selectedNumber;
  state.submittingVote = true;
  updateVotePanel();

  if (!sendMessage({ t: 'vote', n: state.selectedNumber })) {
    state.submittingVote = false;
    state.pendingVoteNumber = null;
    updateVotePanel();
  }
}

function getBotSelectionsForConfig() {
  return [...dom.botSettings.querySelectorAll('select')]
    .map(select => select.value)
    .filter(Boolean)
    .map(level => ({ level }));
}

function applyLobbyConfig() {
  if (!state.isHost) {
    showToast('Настройки меняет только хост');
    return;
  }

  const seats = Number(dom.seatsInput.value);
  if (!Number.isInteger(seats) || seats < 3 || seats > 10) {
    showToast('За столом должно быть от 3 до 10 мест');
    return;
  }

  sendMessage({
    t: 'config',
    seats,
    bots: getBotSelectionsForConfig(),
  });
}

function copyRoomLink() {
  if (!state.room) return;

  const link = new URL(window.location.href);
  link.searchParams.set('room', state.room);
  link.hash = '';

  const copyFallback = () => {
    const input = document.createElement('textarea');
    input.value = link.href;
    input.setAttribute('readonly', '');
    input.style.position = 'fixed';
    input.style.opacity = '0';
    document.body.append(input);
    input.select();

    try {
      document.execCommand('copy');
      showToast('Ссылка скопирована');
    } catch {
      showToast(`Ссылка: ${link.href}`);
    }

    input.remove();
  };

  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(link.href)
      .then(() => showToast('Ссылка скопирована'))
      .catch(copyFallback);
  } else {
    copyFallback();
  }
}

function leaveRoom() {
  if (!state.room) {
    setScreen('entry');
    return;
  }

  sendMessage({ t: 'leave' });
}

dom.entryForm.addEventListener('submit', event => {
  event.preventDefault();

  const code = dom.roomInput.value.trim().toUpperCase();
  if (code.length !== 4) {
    showToast('Введите код комнаты из четырёх символов');
    dom.roomInput.focus();
    return;
  }

  dom.roomInput.value = code;
  beginAction({ type: 'join', code });
});

dom.createButton.addEventListener('click', () => {
  beginAction({ type: 'create' });
});

dom.lobbyLeaveButton.addEventListener('click', leaveRoom);
dom.finalLeaveButton.addEventListener('click', leaveRoom);
dom.copyLinkButton.addEventListener('click', copyRoomLink);
dom.confirmVoteButton.addEventListener('click', confirmVote);
dom.applySettingsButton.addEventListener('click', applyLobbyConfig);
dom.introContinueButton.addEventListener('click', submitContinue);
dom.calcContinueButton.addEventListener('click', submitContinue);
dom.revealContinueButton.addEventListener('click', submitContinue);

dom.fillBotsButton.addEventListener('click', () => {
  if (!state.isHost) return;

  for (const select of dom.botSettings.querySelectorAll('select')) {
    select.value = 'tactician';
  }
});

dom.seatsInput.addEventListener('change', () => {
  const draft = readBotDraft();
  renderBotSettings(draft);
});

dom.startButton.addEventListener('click', () => {
  sendMessage({ t: 'start' });
});

dom.replayButton.addEventListener('click', () => {
  if (!state.isHost) {
    showToast('Начать новую игру может только хост');
    return;
  }

  sendMessage({ t: 'start' });
});

buildNumberGrid();
renderHistory();
updateMonitor();

setInterval(updateCountdown, 250);

if (state.token && state.name) {
  connect();
}

window.addEventListener('online', () => {
  if (!state.connected && state.shouldReconnect) {
    state.reconnectAttempts = 0;
    connect();
  }
});

window.addEventListener('pagehide', () => {
  if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
});