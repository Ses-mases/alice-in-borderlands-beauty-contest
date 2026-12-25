// src/bots.js
'use strict';

const {
  TIMING,
  normalizeRuleFlags,
  simulateRound,
} = require('./game');

const BOT_LEVELS = Object.freeze([
  Object.freeze({ id: 'novice', label: 'Новичок' }),
  Object.freeze({ id: 'tactician', label: 'Тактик' }),
  Object.freeze({ id: 'genius', label: 'Гений' }),
]);

const BOT_NAMES = Object.freeze([
  'Чисия',
  'Куина',
  'Нираци',
  'Яба',
  'Оки',
  'Мацусита',
  'Арису',
  'Усаги',
  'Агуни',
  'Хэйя',
]);

function normalizeBotLevel(level) {
  if (level === 1) return 'novice';
  if (level === 2) return 'tactician';
  if (level === 3) return 'genius';

  const value = String(level ?? 'tactician')
    .trim()
    .toLocaleLowerCase('ru')
    .replace(/[\s_-]+/g, '');

  if ([
    'novice',
    'beginner',
    'easy',
    'новичок',
    'легкий',
    'лёгкий',
  ].includes(value)) {
    return 'novice';
  }

  if ([
    'tactician',
    'tactical',
    'medium',
    'normal',
    'тактик',
    'средний',
  ].includes(value)) {
    return 'tactician';
  }

  if ([
    'genius',
    'hard',
    'expert',
    'гений',
    'сложный',
  ].includes(value)) {
    return 'genius';
  }

  return 'tactician';
}

function getBotLevelLabel(level) {
  const normalized = normalizeBotLevel(level);
  const entry = BOT_LEVELS.find(item => item.id === normalized);
  return entry ? entry.label : 'Тактик';
}

function getBotName(usedNames = []) {
  const source = usedNames instanceof Set
    ? [...usedNames]
    : Array.isArray(usedNames)
      ? usedNames
      : usedNames == null
        ? []
        : [usedNames];

  const used = new Set(
    source
      .map(name => String(name).trim().toLocaleLowerCase('ru'))
      .filter(Boolean),
  );

  return BOT_NAMES.find(name => !used.has(name.toLocaleLowerCase('ru'))) || null;
}

function randomUnit(random = Math.random) {
  try {
    const value = Number(random());
    if (!Number.isFinite(value)) return 0.5;
    return Math.max(0, Math.min(0.9999999999999999, value));
  } catch {
    return 0.5;
  }
}

function randomInt(min, max, random = Math.random) {
  return min + Math.floor(randomUnit(random) * (max - min + 1));
}

function clampInt(value, min = 0, max = 100) {
  return Math.max(min, Math.min(max, Math.round(value)));
}

function gaussian(random = Math.random) {
  const first = Math.max(Number.MIN_VALUE, randomUnit(random));
  const second = randomUnit(random);
  return Math.sqrt(-2 * Math.log(first)) * Math.cos(2 * Math.PI * second);
}

function normalInt(center, radius, random = Math.random) {
  const deviation = gaussian(random) * (radius / 2.5);
  return clampInt(center + Math.max(-radius, Math.min(radius, deviation)));
}

function getScore(player) {
  return Number.isInteger(player && player.score) ? player.score : 0;
}

function getPickNumber(pick) {
  if (Number.isInteger(pick)) return pick;
  if (!pick || typeof pick !== 'object') return null;

  const value = pick.n ?? pick.pick ?? pick.value;
  return Number.isInteger(value) ? value : null;
}

function getRecordPicks(record) {
  return record && Array.isArray(record.picks) ? record.picks : [];
}

function findRecordPick(record, player) {
  if (!player) return null;

  const picks = getRecordPicks(record);
  const playerId = player.id == null ? null : String(player.id);

  if (playerId != null) {
    const byId = picks.find(pick =>
      pick &&
      typeof pick === 'object' &&
      pick.id != null &&
      String(pick.id) === playerId,
    );
    if (byId) return byId;
  }

  if (typeof player.name === 'string') {
    return picks.find(pick =>
      pick &&
      typeof pick === 'object' &&
      pick.name === player.name,
    ) || null;
  }

  return null;
}

function getRecentPicks(player, history, limit = 5) {
  if (!player || !Array.isArray(history) || limit <= 0) return [];

  const values = [];
  for (const record of history) {
    const pick = findRecordPick(record, player);
    const value = getPickNumber(pick);
    if (value != null) values.push(value);
  }

  return values.slice(-limit);
}

function getHistory(context) {
  return Array.isArray(context && context.history) ? context.history : [];
}

function getPlayers(context) {
  return Array.isArray(context && context.players) ? context.players : [];
}

function findBot(botInput, context) {
  if (botInput && typeof botInput === 'object') return botInput;

  const players = getPlayers(context);
  const wantedId = botInput == null ? null : String(botInput);

  if (wantedId != null) {
    const byId = players.find(player =>
      player &&
      player.id != null &&
      String(player.id) === wantedId,
    );
    if (byId) return byId;
  }

  if (context && context.bot && typeof context.bot === 'object') {
    return context.bot;
  }

  if (context && context.player && typeof context.player === 'object') {
    return context.player;
  }

  return {
    id: wantedId ?? 'bot',
    name: 'Бот',
    isBot: true,
    level: 'tactician',
    score: 0,
  };
}

function getLivingPlayers(context, bot) {
  const players = getPlayers(context)
    .filter(player => player && player.alive !== false);

  const botId = bot && bot.id != null ? String(bot.id) : null;
  const botIsPresent = players.some(player => {
    if (player === bot) return true;
    return botId != null &&
      player.id != null &&
      String(player.id) === botId;
  });

  if (!botIsPresent) players.push(bot);
  return players;
}

function getActiveRules(context) {
  if (context && context.rules != null) {
    return normalizeRuleFlags(context.rules);
  }
  if (context && context.activeRules != null) {
    return normalizeRuleFlags(context.activeRules);
  }
  return normalizeRuleFlags(0);
}

function chooseNoviceVote(bot, history, random) {
  const roll = randomUnit(random);

  if (roll < 0.6) {
    return randomInt(0, 100, random);
  }

  if (roll < 0.9) {
    return normalInt(50, 15, random);
  }

  const previous = getRecentPicks(bot, history, 1);
  if (previous.length === 0) {
    return randomInt(0, 100, random);
  }

  return clampInt(previous[0] + randomInt(-10, 10, random));
}

function getTacticianOrder(bot, random) {
  let order = Number(bot && bot.tacticianOrder);

  if (order !== 2 && order !== 3) {
    order = randomInt(2, 3, random);

    // Порядок рассуждения сохраняется в памяти участника на всю партию.
    try {
      bot.tacticianOrder = order;
    } catch {
      // Замороженный снимок участника остаётся пригодным для выбора числа.
    }
  }

  return order;
}

function getPopularNumbers(bot, opponents, history) {
  const recentRounds = history.slice(-3);
  const opponentIds = new Set(
    opponents
      .filter(player => player && player.id != null)
      .map(player => String(player.id)),
  );
  const opponentNames = new Set(
    opponents
      .filter(player => player && typeof player.name === 'string')
      .map(player => player.name),
  );
  const frequencies = new Map();
  const roundCounts = new Map();

  for (const record of recentRounds) {
    const appearedThisRound = new Set();

    for (const pick of getRecordPicks(record)) {
      if (!pick || typeof pick !== 'object') continue;

      let belongsToOpponent = false;
      if (pick.id != null) {
        belongsToOpponent = opponentIds.has(String(pick.id));
      } else if (typeof pick.name === 'string') {
        belongsToOpponent = opponentNames.has(pick.name);
      }

      if (!belongsToOpponent) continue;

      const value = getPickNumber(pick);
      if (value == null) continue;

      frequencies.set(value, (frequencies.get(value) || 0) + 1);
      appearedThisRound.add(value);
    }

    for (const value of appearedThisRound) {
      roundCounts.set(value, (roundCounts.get(value) || 0) + 1);
    }
  }

  const popular = new Set();
  for (const [value, frequency] of frequencies) {
    if (frequency >= 2 || (roundCounts.get(value) || 0) >= 2) {
      popular.add(value);
    }
  }

  return popular;
}

function moveAwayFromPopularNumber(value, popular, random) {
  let adjusted = clampInt(value);

  for (let attempt = 0; attempt < 4 && popular.has(adjusted); attempt += 1) {
    const step = randomInt(1, 3, random);
    adjusted = adjusted === 0
      ? clampInt(adjusted + step)
      : clampInt(adjusted - step);
  }

  if (!popular.has(adjusted)) return adjusted;

  for (let distance = 1; distance <= 100; distance += 1) {
    const lower = adjusted - distance;
    if (lower >= 0 && !popular.has(lower)) return lower;

    const higher = adjusted + distance;
    if (higher <= 100 && !popular.has(higher)) return higher;
  }

  return adjusted;
}

function historyContainsHighPick(history) {
  return history.some(record =>
    getRecordPicks(record).some(pick => {
      const value = getPickNumber(pick);
      return value != null && value > 70;
    }),
  );
}

function chooseTacticianVote(bot, opponents, history, rules, random) {
  const order = getTacticianOrder(bot, random);
  const anchor = Math.round(50 * Math.pow(0.8, order));
  let vote = clampInt(anchor + randomInt(-8, 8, random));

  if (rules.I) {
    const popular = getPopularNumbers(bot, opponents, history);
    vote = moveAwayFromPopularNumber(vote, popular, random);
  }

  if (rules.III && vote === 0 && historyContainsHighPick(history)) {
    vote = randomInt(1, 5, random);
  }

  return vote;
}

function getOpponentModel(player, history) {
  const level = player && player.isBot
    ? normalizeBotLevel(player.level ?? player.difficulty)
    : 'human';

  const defaults = {
    novice: { mean: 50, spread: 18, maximum: 28 },
    tactician: { mean: 29, spread: 6, maximum: 18 },
    genius: { mean: 29, spread: 9, maximum: 22 },
    human: { mean: 50, spread: 18, maximum: 28 },
  };

  const prior = defaults[level] || defaults.human;
  const recent = getRecentPicks(player, history, 5);

  if (recent.length === 0) {
    return {
      mean: prior.mean,
      spread: prior.spread,
      level,
    };
  }

  const mean = recent.reduce((total, value) => total + value, 0) / recent.length;
  const variance = recent.reduce(
    (total, value) => total + Math.pow(value - mean, 2),
    0,
  ) / recent.length;
  const observedSpread = Math.sqrt(variance);

  return {
    mean: Math.max(0, Math.min(100, mean)),
    spread: Math.max(prior.spread, Math.min(prior.maximum, observedSpread)),
    level,
  };
}

function drawOpponentPick(model, random) {
  return clampInt(model.mean + gaussian(random) * model.spread);
}

function isTableLockedOnZero(history) {
  if (history.length < 2) return false;

  const lastTwoRounds = history.slice(-2);
  return lastTwoRounds.every(record => {
    const picks = getRecordPicks(record);
    return picks.length > 0 && picks.every(pick => {
      const value = getPickNumber(pick);
      return value != null && value <= 1;
    });
  });
}

function isZeroPlayer(player, history) {
  const recent = getRecentPicks(player, history, 3);
  if (recent.length < 2) return false;

  const zeroCount = recent.filter(value => value === 0).length;
  return zeroCount >= Math.ceil(recent.length * 2 / 3);
}

function chooseGeniusVote(bot, players, history, rules, random) {
  const botId = bot && bot.id != null ? String(bot.id) : '__genius__';
  const botScore = getScore(bot);
  const opponents = players.filter(player =>
    player &&
    player.alive !== false &&
    !(player.id != null && String(player.id) === botId) &&
    player !== bot,
  );

  // При Правиле I можно пожертвовать очком, чтобы добить лидера на −8 или −9.
  if (rules.I && opponents.length > 0) {
    const leaderScore = Math.max(...players.map(getScore));
    if (botScore < leaderScore && leaderScore >= -9 && leaderScore <= -8) {
      const leader = players.find(player =>
        player &&
        player.alive !== false &&
        getScore(player) === leaderScore &&
        !(player.id != null && String(player.id) === botId),
      );

      if (leader) {
        const prediction = getOpponentModel(leader, history);
        return clampInt(prediction.mean);
      }
    }
  }

  // Если две последние вскрытые партии закончились выбором около нуля,
  // иногда используется ответ 100 по Правилу III.
  if (rules.III && isTableLockedOnZero(history) && randomUnit(random) < 0.4) {
    return 100;
  }

  const singleOpponent = opponents.length === 1 ? opponents[0] : null;
  let candidates = Array.from({ length: 101 }, (_, index) => index);

  if (singleOpponent) {
    if (isZeroPlayer(singleOpponent, history)) {
      candidates = [1, 2, 3];
    } else if (
      rules.III &&
      getScore(singleOpponent) >= -9 &&
      getScore(singleOpponent) <= -8
    ) {
      candidates = candidates.filter(value => value !== 0);
    }
  }

  const models = opponents.map(player => ({
    player,
    model: getOpponentModel(player, history),
  }));

  const sampleCount = 200;
  const scenarios = [];

  for (let sample = 0; sample < sampleCount; sample += 1) {
    scenarios.push(models.map(({ player, model }, index) => ({
      id: player.id == null ? `opponent-${index + 1}` : String(player.id),
      name: player.name || `Игрок ${index + 1}`,
      score: getScore(player),
      n: drawOpponentPick(model, random),
    })));
  }

  let bestUtility = -Infinity;
  let bestCandidates = [];

  for (const candidate of candidates) {
    let wins = 0;
    let duplicates = 0;
    let deaths = 0;

    for (const scenario of scenarios) {
      if (scenario.some(pick => pick.n === candidate)) {
        duplicates += 1;
      }

      const simulated = simulateRound([
        ...scenario,
        {
          id: botId,
          name: bot.name || 'Бот',
          score: botScore,
          n: candidate,
        },
      ], rules);

      const ownPick = simulated.picks.find(pick => pick.id === botId);
      if (ownPick && ownPick.winner) wins += 1;
      if (ownPick && ownPick.died) deaths += 1;
    }

    const winProbability = wins / sampleCount;
    const duplicateProbability = duplicates / sampleCount;
    const deathRisk = deaths / sampleCount;
    const utility = winProbability - 0.3 * duplicateProbability - deathRisk;

    if (utility > bestUtility + 1e-12) {
      bestUtility = utility;
      bestCandidates = [candidate];
    } else if (Math.abs(utility - bestUtility) <= 1e-12) {
      bestCandidates.push(candidate);
    }
  }

  if (bestCandidates.length === 0) {
    return randomInt(0, 100, random);
  }

  return bestCandidates[randomInt(0, bestCandidates.length - 1, random)];
}

function chooseBotVote(botInput, context = {}) {
  if (
    botInput &&
    typeof botInput === 'object' &&
    Array.isArray(botInput.players) &&
    !Array.isArray(context.players)
  ) {
    context = botInput;
    botInput = context.bot ?? context.player ?? null;
  }

  const bot = findBot(botInput, context);
  const history = getHistory(context);
  const livingPlayers = getLivingPlayers(context, bot);
  const opponents = livingPlayers.filter(player => {
    if (player === bot) return false;
    if (bot.id == null || player.id == null) return true;
    return String(player.id) !== String(bot.id);
  });
  const rules = getActiveRules(context);
  const random = typeof context.random === 'function'
    ? context.random
    : typeof context.rng === 'function'
      ? context.rng
      : Math.random;
  const level = normalizeBotLevel(bot.level ?? bot.difficulty ?? context.level);

  if (level === 'novice') {
    return chooseNoviceVote(bot, history, random);
  }

  if (level === 'genius') {
    return chooseGeniusVote(bot, livingPlayers, history, rules, random);
  }

  return chooseTacticianVote(bot, opponents, history, rules, random);
}

function getBotDelay(autoPlay = false, random = Math.random) {
  if (autoPlay && typeof autoPlay === 'object') {
    const options = autoPlay;
    autoPlay = Boolean(options.autoPlay);
    random = options.random || options.rng || Math.random;
  }

  const minimum = autoPlay
    ? TIMING.AUTOPLAY_BOT_MIN_DELAY_MS
    : TIMING.BOT_MIN_DELAY_MS;
  const maximum = autoPlay
    ? TIMING.AUTOPLAY_BOT_MAX_DELAY_MS
    : TIMING.BOT_MAX_DELAY_MS;

  return randomInt(minimum, maximum, random);
}

module.exports = {
  BOT_LEVELS,
  BOT_NAMES,
  normalizeBotLevel,
  getBotLevelLabel,
  getBotName,
  chooseBotVote,
  getBotDelay,
};