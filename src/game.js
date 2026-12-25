// src/game.js
'use strict';

const INTRO_TEXT =
  'КОРОЛЬ БУБНОВ ♦ КОНКУРС КРАСОТЫ. Правила: каждый выбирает число от 0 до 100. Среднее значение всех чисел, умноженное на 0,8, — цель раунда. Чьё число ближе всех к цели — победил. Остальные теряют одно очко. Достигнув −10, игрок казнён. Если ответ не выбран за 5 минут — дисквалификация. Игра окончена, когда останется один';

const RULE_ANNOUNCEMENTS = Object.freeze([
  'НОВОЕ ПРАВИЛО: если два и более игрока выбирают одно и то же число, выбор недействителен. Они не могут победить и теряют очко, даже если их число ближе всех к цели',
  'НОВОЕ ПРАВИЛО: если победившее число совпало с целью в точности, проигравшие теряют два очка',
  'НОВОЕ ПРАВИЛО: если один игрок выбрал 0, а другой — 100, раунд выигрывает выбравший 100',
]);

const TIMING = Object.freeze({
  INTRO_MS: 10_000,
  NORMAL_ROUND_MS: 300_000,
  EXTENDED_ROUND_MS: 300_000,
  CALC_MS: 10_000,
  REVEAL_MS: 10_000,
  EXECUTION_MS: 8_000,
  DISCONNECT_GRACE_MS: 45_000,
  ROOM_OVER_TTL_MS: 600_000,
  BOT_MIN_DELAY_MS: 2_000,
  BOT_MAX_DELAY_MS: 8_000,
  AUTOPLAY_BOT_MIN_DELAY_MS: 2_000,
  AUTOPLAY_BOT_MAX_DELAY_MS: 5_000,
});

const RULE_KEYS = Object.freeze({
  1: 'I',
  2: 'II',
  3: 'III',
});

function getRuleIndex(value) {
  if (typeof value === 'number' && Number.isInteger(value)) {
    return value >= 1 && value <= 3 ? value : 0;
  }

  const token = String(value ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

  if (token === 'I' || token === '1' || token === 'RULEI' || token === 'RULE1') {
    return 1;
  }
  if (token === 'II' || token === '2' || token === 'RULEII' || token === 'RULE2') {
    return 2;
  }
  if (token === 'III' || token === '3' || token === 'RULEIII' || token === 'RULE3') {
    return 3;
  }

  return 0;
}

/**
 * Принимает номер последовательного правила, список правил или объект с флагами.
 * Число 2 означает, что введены правила I и II; массив ['III'] включает только III.
 */
function normalizeRuleFlags(rules = 0) {
  const flags = { I: false, II: false, III: false };

  if (typeof rules === 'number' && Number.isFinite(rules)) {
    const count = Math.max(0, Math.min(3, Math.trunc(rules)));
    flags.I = count >= 1;
    flags.II = count >= 2;
    flags.III = count >= 3;
    return flags;
  }

  if (Array.isArray(rules) || rules instanceof Set) {
    for (const marker of rules) {
      const index = getRuleIndex(marker);
      if (index > 0) flags[RULE_KEYS[index]] = true;
    }
    return flags;
  }

  if (typeof rules === 'string') {
    const markers = rules.match(/RULE\s*(?:III|II|I|[123])|III|II|I|[123]/gi) || [];
    for (const marker of markers) {
      const index = getRuleIndex(marker);
      if (index > 0) flags[RULE_KEYS[index]] = true;
    }
    return flags;
  }

  if (rules && typeof rules === 'object') {
    if (typeof rules.rules === 'number' || Array.isArray(rules.rules)) {
      return normalizeRuleFlags(rules.rules);
    }

    for (const [key, enabled] of Object.entries(rules)) {
      const index = getRuleIndex(key);
      if (index > 0 && Boolean(enabled)) flags[RULE_KEYS[index]] = true;
    }
  }

  return flags;
}

function roundRatioHalfUp(numerator, denominator) {
  if (denominator <= 0) return 0;
  return Math.floor((numerator * 2 + denominator) / (denominator * 2));
}

function formatHundredths(value) {
  if (!Number.isFinite(value)) return '0';

  const cents = Math.trunc(value);
  const sign = cents < 0 ? '−' : '';
  const absolute = Math.abs(cents);
  const whole = Math.floor(absolute / 100);
  const fraction = String(absolute % 100)
    .padStart(2, '0')
    .replace(/0+$/, '');

  return fraction ? `${sign}${whole}.${fraction}` : `${sign}${whole}`;
}

function normalizePick(item, index) {
  const source = typeof item === 'number'
    ? { n: item }
    : item && typeof item === 'object'
      ? item
      : {};

  const n = source.n ?? source.pick ?? source.value;
  if (!Number.isInteger(n) || n < 0 || n > 100) {
    throw new RangeError(`Пик игрока ${index + 1} должен быть целым числом от 0 до 100.`);
  }

  const scoreCandidate = source.score ?? source.scoreBefore ?? source.points;
  const scoreBefore = Number.isInteger(scoreCandidate) ? scoreCandidate : 0;

  return {
    index,
    id: source.id == null ? null : String(source.id),
    name: typeof source.name === 'string' && source.name.trim()
      ? source.name.trim()
      : `Игрок ${index + 1}`,
    n,
    scoreBefore,
    auto: Boolean(source.auto),
  };
}

/**
 * Чистый расчёт одного раунда.
 * picks может быть массивом чисел или массивом объектов с полями id, name, n и score.
 * rules может быть числом активных последовательных правил либо списком правил.
 */
function simulateRound(picks, rules = 0) {
  if (!Array.isArray(picks)) {
    throw new TypeError('Пики раунда должны быть массивом.');
  }

  const activeRules = normalizeRuleFlags(rules);
  const entries = picks.map(normalizePick);
  const countByNumber = new Map();

  let sum = 0;
  for (const entry of entries) {
    sum += entry.n;
    countByNumber.set(entry.n, (countByNumber.get(entry.n) || 0) + 1);
  }

  const avgCents = entries.length
    ? roundRatioHalfUp(sum * 100, entries.length)
    : 0;
  const targetCents = entries.length
    ? roundRatioHalfUp(sum * 80, entries.length)
    : 0;

  for (const entry of entries) {
    entry.valid = !activeRules.I || countByNumber.get(entry.n) === 1;
    entry.winner = false;
    entry.distanceCents = Math.abs(entry.n * 100 - targetCents);
  }

  let specialHundred = false;
  let winners = [];

  if (activeRules.III) {
    const validZeros = entries.filter(entry => entry.valid && entry.n === 0);
    const validHundreds = entries.filter(entry => entry.valid && entry.n === 100);

    if (validZeros.length > 0 && validHundreds.length === 1) {
      winners = validHundreds;
      specialHundred = true;
    }
  }

  if (winners.length === 0) {
    const validEntries = entries.filter(entry => entry.valid);

    if (validEntries.length > 0) {
      const nearestDistance = Math.min(...validEntries.map(entry => entry.distanceCents));
      winners = validEntries.filter(entry => entry.distanceCents === nearestDistance);
    }
  }

  for (const entry of winners) {
    entry.winner = true;
  }

  const exactHit = winners.some(entry => entry.n * 100 === targetCents);
  const penaltyPerLoser = activeRules.II && exactHit ? 2 : 1;

  for (const entry of entries) {
    entry.lost = !entry.winner;
    entry.penalty = entry.lost ? penaltyPerLoser : 0;
    entry.scoreAfter = entry.scoreBefore - entry.penalty;
    entry.died = entry.scoreAfter <= -10;
  }

  const winnerIndexes = winners.map(entry => entry.index);
  const winnerIds = winners.map(entry => entry.id ?? entry.index);
  const winnerNames = winners.map(entry => entry.name);
  const validCount = entries.filter(entry => entry.valid).length;

  return {
    avg: avgCents / 100,
    average: avgCents / 100,
    target: targetCents / 100,
    avgCents,
    targetCents,
    activeRules,
    winners: winnerNames,
    winnerNames,
    winnerIds,
    winnerIndexes,
    losers: entries.filter(entry => entry.lost).map(entry => entry.name),
    picks: entries,
    exactHit,
    specialHundred,
    penaltyPerLoser,
    allInvalid: entries.length > 0 && validCount === 0,
    validCount,
  };
}

function createGameState(players) {
  if (!Array.isArray(players)) {
    throw new TypeError('Список участников должен быть массивом.');
  }
  if (players.length > 10) {
    throw new RangeError('За столом может быть не более 10 участников.');
  }

  const usedIds = new Set();
  const gamePlayers = players.map((source, index) => {
    const input = source && typeof source === 'object' ? source : {};
    const id = input.id == null ? `player-${index + 1}` : String(input.id);

    if (usedIds.has(id)) {
      throw new Error(`Идентификатор участника ${id} повторяется.`);
    }
    usedIds.add(id);

    return {
      ...input,
      id,
      name: typeof input.name === 'string' && input.name.trim()
        ? input.name.trim()
        : `Игрок ${index + 1}`,
      isBot: Boolean(input.isBot),
      level: input.level ?? null,
      connected: input.connected !== false,
      score: 0,
      alive: true,
      disqualified: false,
      rounds: 0,
      picks: [],
      eliminatedRound: null,
      place: null,
    };
  });

  return {
    phase: 'lobby',
    round: 0,
    rules: 0,
    pendingRule: null,
    announcedRule: null,
    voteDurationSec: 0,
    deadline: 0,
    players: gamePlayers,
    votes: new Map(),
    autoVotes: new Set(),
    history: [],
    lastRound: null,
    execution: null,
    over: null,
    startedAt: null,
    endedAt: null,
  };
}

function alivePlayers(game) {
  return game.players.filter(player => player.alive);
}

function enterOver(game, now = Date.now()) {
  const survivors = alivePlayers(game);
  const stats = getFinalStats(game);

  game.phase = 'over';
  game.deadline = now + TIMING.ROOM_OVER_TTL_MS;
  game.endedAt = now;
  game.over = {
    clear: survivors.length === 1,
    ...(survivors.length === 1 ? { winner: survivors[0].name } : {}),
    stats,
  };

  return game.over;
}

function enterIntro(game, now = Date.now()) {
  if (alivePlayers(game).length <= 1) {
    return { phase: 'over', over: enterOver(game, now) };
  }

  game.round += 1;

  if (game.pendingRule != null && game.pendingRule > game.rules) {
    game.rules = Math.min(3, game.pendingRule);
    game.announcedRule = game.rules;
  } else {
    game.announcedRule = null;
  }

  game.pendingRule = null;
  game.voteDurationSec = TIMING.NORMAL_ROUND_MS / 1_000;

  game.phase = 'intro';
  game.deadline = now + TIMING.INTRO_MS;
  game.votes.clear();
  game.autoVotes.clear();
  game.execution = null;

  return {
    phase: game.phase,
    round: game.round,
    deadline: game.deadline,
    rules: game.rules,
    announcedRule: game.announcedRule,
    voteDurationSec: game.voteDurationSec,
  };
}

function startGame(game, now = Date.now()) {
  if (!game || game.phase !== 'lobby') {
    throw new Error('Игру можно начать только из лобби.');
  }
  if (alivePlayers(game).length < 2) {
    throw new Error('Для начала игры нужны как минимум два участника.');
  }

  game.startedAt = now;
  return enterIntro(game, now);
}

function enterVote(game, now = Date.now()) {
  if (!game || game.phase !== 'intro') {
    throw new Error('Голосование можно начать только после вступления раунда.');
  }

  game.phase = 'vote';
  game.deadline = now + game.voteDurationSec * 1_000;
  game.votes.clear();
  game.autoVotes.clear();

  return {
    phase: game.phase,
    round: game.round,
    deadline: game.deadline,
    timeLimitSec: game.voteDurationSec,
    rules: game.rules,
  };
}

function submitVote(game, playerId, n) {
  if (!game || game.phase !== 'vote') {
    return { ok: false, code: 'phase', msg: 'Сейчас голосование не идёт.' };
  }
  if (!Number.isInteger(n) || n < 0 || n > 100) {
    return { ok: false, code: 'number', msg: 'Выберите целое число от 0 до 100.' };
  }

  const id = String(playerId);
  const player = game.players.find(candidate => candidate.id === id);

  if (!player || !player.alive) {
    return { ok: false, code: 'player', msg: 'Участник не может голосовать в этом раунде.' };
  }

  const changed = game.votes.has(id);
  game.votes.set(id, n);
  game.autoVotes.delete(id);

  return {
    ok: true,
    changed,
    allVoted: everyoneVoted(game),
  };
}

function everyoneVoted(game) {
  if (!game || game.phase !== 'vote') return false;

  const active = alivePlayers(game);
  return active.length > 0 && active.every(player => game.votes.has(player.id));
}

function resolveCurrentRound(game, now = Date.now()) {
  if (!game || game.phase !== 'vote') {
    throw new Error('Результат можно рассчитать только после голосования.');
  }

  const active = alivePlayers(game);
  if (active.length === 0) {
    const over = enterOver(game, now);
    return { phase: 'over', over };
  }

  const voters = active.filter(player => game.votes.has(player.id));
  const nonVoters = active.filter(player => !game.votes.has(player.id));

  // Игроки, не выбравшие число за 5 минут, дисквалифицируются.
  for (const player of nonVoters) {
    player.alive = false;
    player.disqualified = true;
    player.eliminatedRound = game.round;
    player.rounds += 1;
    player.picks.push('ДСК');
  }

  const dqDeaths = nonVoters.map(player => ({
    id: player.id,
    name: player.name,
    disqualified: true,
  }));

  game.votes.clear();
  game.autoVotes.clear();

  if (voters.length === 0) {
    game.history.push({
      round: game.round,
      avg: 0,
      average: 0,
      target: 0,
      avgCents: 0,
      targetCents: 0,
      rules: game.rules,
      winners: [],
      exactHit: false,
      specialHundred: false,
      penaltyPerLoser: 1,
      picks: [],
      disqualified: nonVoters.map(player => player.name),
    });

    game.lastRound = {
      round: game.round,
      rules: game.rules,
      avg: 0,
      average: 0,
      target: 0,
      winners: [],
      penaltyPerLoser: 1,
      exactHit: false,
      specialHundred: false,
      picks: [],
      disqualified: dqDeaths,
      deaths: dqDeaths,
    };

    game.phase = 'execution';
    game.deadline = now + TIMING.EXECUTION_MS;
    game.execution = {
      names: dqDeaths.map(item => item.name),
      disqualifiedNames: dqDeaths.map(item => item.name),
      newRuleComing: false,
    };

    return game.lastRound;
  }

  const picks = voters.map(player => ({
    id: player.id,
    name: player.name,
    n: game.votes.get(player.id),
    score: player.score,
    auto: false,
  }));

  const result = simulateRound(picks, game.rules);
  const playerById = new Map(game.players.map(player => [player.id, player]));

  for (const pick of result.picks) {
    const player = playerById.get(pick.id);
    if (!player) continue;

    player.rounds += 1;
    player.picks.push(pick.n);
    player.score = pick.scoreAfter;

    if (pick.died) {
      player.alive = false;
      player.eliminatedRound = game.round;
    }
  }

  const scoreDeaths = result.picks
    .filter(pick => pick.died)
    .map(pick => ({ id: pick.id, name: pick.name, disqualified: false }));
  const allDeaths = [...scoreDeaths, ...dqDeaths];

  const roundRecord = {
    round: game.round,
    avg: result.avg,
    average: result.average,
    target: result.target,
    avgCents: result.avgCents,
    targetCents: result.targetCents,
    rules: game.rules,
    winners: result.winners.slice(),
    exactHit: result.exactHit,
    specialHundred: result.specialHundred,
    penaltyPerLoser: result.penaltyPerLoser,
    picks: result.picks.map(pick => ({ ...pick })),
    disqualified: nonVoters.map(player => player.name),
  };

  game.history.push(roundRecord);
  game.lastRound = {
    ...result,
    round: game.round,
    rules: game.rules,
    disqualified: dqDeaths,
    deaths: allDeaths,
  };

  game.phase = 'calc';
  game.deadline = now + TIMING.CALC_MS;

  return game.lastRound;
}

function finishCalc(game, now = Date.now()) {
  if (!game || game.phase !== 'calc') {
    throw new Error('Фаза расчёта сейчас не активна.');
  }

  game.phase = 'reveal';
  game.deadline = now + TIMING.REVEAL_MS;

  return {
    phase: game.phase,
    round: game.round,
    deadline: game.deadline,
  };
}

function finishReveal(game, now = Date.now()) {
  if (!game || game.phase !== 'reveal') {
    throw new Error('Вскрытие этого раунда ещё не завершено.');
  }

  const deaths = game.lastRound ? game.lastRound.deaths || [] : [];
  const survivors = alivePlayers(game);

  if (deaths.length > 0) {
    game.phase = 'execution';
    game.deadline = now + TIMING.EXECUTION_MS;
    game.execution = {
      names: deaths.map(item => item.name),
      disqualifiedNames: deaths
        .filter(item => item.disqualified)
        .map(item => item.name),
      newRuleComing: survivors.length > 1 && game.rules < 3,
    };

    return {
      kind: 'execution',
      phase: game.phase,
      deadline: game.deadline,
      names: game.execution.names.slice(),
      disqualifiedNames: game.execution.disqualifiedNames.slice(),
      newRuleComing: game.execution.newRuleComing,
    };
  }

  if (survivors.length <= 1) {
    return {
      kind: 'over',
      phase: 'over',
      deadline: enterOver(game, now) && game.deadline,
      over: game.over,
    };
  }

  return {
    kind: 'intro',
    ...enterIntro(game, now),
  };
}

function finishExecution(game, now = Date.now()) {
  if (!game || game.phase !== 'execution') {
    throw new Error('Сейчас нет фазы казни.');
  }

  if (alivePlayers(game).length <= 1) {
    const over = enterOver(game, now);
    return {
      kind: 'over',
      phase: 'over',
      deadline: game.deadline,
      over,
    };
  }

  if (game.rules < 3) {
    game.pendingRule = game.rules + 1;
  }

  return {
    kind: 'intro',
    ...enterIntro(game, now),
  };
}

function getIntroAnnouncement(game) {
  if (!game) return '';

  if (game.round === 1) {
    return INTRO_TEXT;
  }

  if (game.announcedRule != null) {
    return `РАУНД ${game.round}. ${RULE_ANNOUNCEMENTS[game.announcedRule - 1]}`;
  }

  return `РАУНД ${game.round}`;
}

function getPhaseSnapshot(game) {
  if (!game) return null;

  let timeLimitSec = 0;
  if (game.phase === 'intro') timeLimitSec = TIMING.INTRO_MS / 1_000;
  if (game.phase === 'vote') timeLimitSec = game.voteDurationSec;
  if (game.phase === 'calc') timeLimitSec = TIMING.CALC_MS / 1_000;
  if (game.phase === 'reveal') timeLimitSec = TIMING.REVEAL_MS / 1_000;
  if (game.phase === 'execution') timeLimitSec = TIMING.EXECUTION_MS / 1_000;
  if (game.phase === 'over') timeLimitSec = TIMING.ROOM_OVER_TTL_MS / 1_000;

  return {
    phase: game.phase,
    round: game.round,
    deadline: game.deadline,
    timeLimitSec,
    rules: game.rules,
    scores: game.players.map(player => ({
      id: player.id,
      name: player.name,
      score: player.score,
      alive: player.alive,
      disqualified: Boolean(player.disqualified),
    })),
    alive: alivePlayers(game).map(player => player.id),
  };
}

function getCalcPayload(game) {
  if (!game || !game.lastRound) return null;

  return {
    round: game.lastRound.round,
    numbers: game.lastRound.picks.map(pick => pick.n),
    avg: game.lastRound.avg,
    target: game.lastRound.target,
    exactHit: game.lastRound.exactHit,
    specialHundred: game.lastRound.specialHundred,
    penaltyPerLoser: game.lastRound.penaltyPerLoser,
    winners: game.lastRound.winners.slice(),
    disqualified: (game.lastRound.disqualified || []).map(item => item.name),
  };
}

function getRevealPayload(game) {
  if (!game || !game.lastRound) return null;

  return {
    round: game.lastRound.round,
    picks: game.lastRound.picks.map(pick => ({
      id: pick.id,
      name: pick.name,
      n: pick.n,
      valid: pick.valid,
      winner: pick.winner,
      lost: pick.lost,
      penalty: pick.penalty,
      died: pick.died,
      auto: pick.auto,
    })),
    avg: game.lastRound.avg,
    target: game.lastRound.target,
    winners: game.lastRound.winners.slice(),
    penaltyPerLoser: game.lastRound.penaltyPerLoser,
    exactHit: game.lastRound.exactHit,
    specialHundred: game.lastRound.specialHundred,
    disqualified: (game.lastRound.disqualified || []).map(item => item.name),
  };
}

function getExecutionPayload(game) {
  if (!game || !game.execution) return null;

  return {
    names: game.execution.names.slice(),
    disqualifiedNames: (game.execution.disqualifiedNames || []).slice(),
    newRuleComing: game.execution.newRuleComing,
  };
}

function getFinalStats(game) {
  if (!game || !Array.isArray(game.players)) return [];

  const groups = new Map();
  for (const player of game.players) {
    if (player.eliminatedRound == null) continue;
    const round = player.eliminatedRound;
    if (!groups.has(round)) groups.set(round, []);
    groups.get(round).push(player);
  }

  let remaining = game.players.length;
  const placeById = new Map();

  for (const round of [...groups.keys()].sort((a, b) => a - b)) {
    const group = groups.get(round);
    remaining -= group.length;
    const place = Math.max(1, remaining + 1);

    for (const player of group) {
      placeById.set(player.id, place);
    }
  }

  for (const player of alivePlayers(game)) {
    placeById.set(player.id, 1);
  }

  return game.players
    .map(player => ({
      id: player.id,
      name: player.name,
      rounds: player.rounds,
      eliminatedRound: player.eliminatedRound,
      disqualified: Boolean(player.disqualified),
      picks: player.picks.slice(),
      place: placeById.get(player.id) ?? null,
      score: player.score,
    }))
    .sort((a, b) => {
      if (a.place == null && b.place != null) return 1;
      if (a.place != null && b.place == null) return -1;
      if (a.place !== b.place) return (a.place ?? 0) - (b.place ?? 0);
      return a.name.localeCompare(b.name, 'ru');
    });
}

function getOverPayload(game) {
  if (!game || !game.over) return null;

  return {
    clear: game.over.clear,
    ...(game.over.winner ? { winner: game.over.winner } : {}),
    stats: game.over.stats.map(stat => ({
      ...stat,
      picks: stat.picks.slice(),
    })),
  };
}

module.exports = {
  INTRO_TEXT,
  RULE_ANNOUNCEMENTS,
  TIMING,
  normalizeRuleFlags,
  formatHundredths,
  simulateRound,
  createGameState,
  startGame,
  enterVote,
  submitVote,
  everyoneVoted,
  resolveCurrentRound,
  finishCalc,
  finishReveal,
  finishExecution,
  getIntroAnnouncement,
  getPhaseSnapshot,
  getCalcPayload,
  getRevealPayload,
  getExecutionPayload,
  getFinalStats,
  getOverPayload,
};