/**
 * Authoritative online (2–10 player) match engine — plain ESM, no deps.
 *
 * Asset-aligned mechanics (SOTKI): players take turns smashing/throwing the
 * stack, flipped chips are collected as points, survivors (and chips that flew
 * off the table on overpowered hits) return to the stack and gain "luck".
 * No special moves / no miss-carryover / no brace weakening.
 *
 * The server is the single source of truth: clients only animate the reports it
 * broadcasts, so the outcome cannot be forged client-side.
 */

import {
  AIM,
  AI,
  BARE_HAND_POWER,
  BITA_BY_ID,
  BONUS_FIND,
  CHIP_BY_ID,
  CHIP_RARITY,
  COMMON_BONUS_POOL,
  effectiveBita,
  LUCK,
  POWER_CONTROL,
  RARE_BONUS_POOL,
  RARITY_DROP_WEIGHT,
  SEEDS,
  SMASH,
} from './gamedata.mjs';

/** Never let a stuck stack run forever — games are capped by turn count. */
export const MAX_TURNS = 600;

/** Deterministic mulberry32 PRNG — byte-for-byte the same as `src/game/Rng.ts`. */
export class Rng {
  constructor(seed = 0x9e3779b9) {
    this.state = (seed >>> 0) || 0x9e3779b9;
  }

  next() {
    this.state |= 0;
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  int(min, max) {
    return Math.floor(this.next() * (max - min + 1)) + min;
  }

  chance(p) {
    if (p <= 0) return false;
    if (p >= 1) return true;
    return this.next() < p;
  }

  pick(arr) {
    if (arr.length === 0) throw new Error('Rng.pick: empty array');
    return arr[this.int(0, arr.length - 1)];
  }

  shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  weighted(items, weight) {
    const total = items.reduce((sum, it) => sum + Math.max(0, weight(it)), 0);
    if (total <= 0) return this.pick(items);
    let roll = this.next() * total;
    for (const it of items) {
      roll -= Math.max(0, weight(it));
      if (roll <= 0) return it;
    }
    return items[items.length - 1];
  }
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function lerp(a, b, t) {
  return a + (b - a) * clamp(t, 0, 1);
}

function focusBand(depth, span, focus) {
  const f = clamp(focus, 0, 1);
  if (span <= 1) return 1;
  const d = depth / (span - 1);
  const t = 1 - Math.abs(d - f) / AIM.SPREAD;
  return t > 0 ? t * t : 0;
}

export function aimBonus(depth, span, focus, scale = AIM.BONUS) {
  return scale * focusBand(depth, span, focus);
}

function power01Of(powerMultiplier) {
  const pm = clamp(powerMultiplier, SMASH.POWER_MULT_MIN, SMASH.POWER_MULT_MAX);
  const span = SMASH.POWER_MULT_MAX - SMASH.POWER_MULT_MIN;
  return span > 0 ? (pm - SMASH.POWER_MULT_MIN) / span : 0.5;
}

function chipLuck(chip) {
  return clamp(Number(chip && chip.luck) || 0, 0, LUCK.CAP);
}

function withLuck(chip, luck) {
  const l = clamp(luck, 0, LUCK.CAP);
  return l > 0 ? { defId: chip.defId, faceUp: !!chip.faceUp, luck: l } : { defId: chip.defId, faceUp: !!chip.faceUp };
}

/**
 * Flip probability for a single chip at a given depth (0 = top of stack).
 * @param {number} power
 * @param {number} weight
 * @param {number} depth
 * @param {number} [powerMultiplier]
 * @param {{focus?:number, span:number, luck?:number}|undefined} [aim]
 */
export function flipChance(power, weight, depth, powerMultiplier = 1.0, aim) {
  const totalPower = Math.max(0, power * powerMultiplier);
  const decay = SMASH.STACK_DECAY * (1.0 + SMASH.DECAY_POWER_SCALE * (1.0 - powerMultiplier));
  const shock = Math.max(SMASH.SHOCK_FLOOR, 1 - depth * decay);
  const hasFocus = aim && typeof aim.focus === 'number';
  const focused = hasFocus ? aimBonus(depth, aim.span, aim.focus) : 0;
  const luck = clamp(aim?.luck ?? 0, 0, LUCK.CAP) * LUCK.FLIP_SCALE;
  const raw =
    ((SMASH.BASE_FLIP + totalPower * SMASH.POWER_TO_FLIP - weight * SMASH.WEIGHT_PENALTY) * shock +
      focused + luck) *
    (0.85 + 0.25 * powerMultiplier);
  return clamp(raw, SMASH.MIN_FLIP, SMASH.MAX_FLIP);
}

/** Build the pot for an N-player match (each antes `stake`). */
export function buildPot(stake, playerCount, rng) {
  const total = Math.max(1, Math.floor(stake * playerCount));
  const pot = [];
  for (let i = 0; i < total; i++) {
    const seed = rng.weighted(SEEDS, ([, rarity]) => RARITY_DROP_WEIGHT[rarity]);
    pot.push({ defId: seed[0], faceUp: false, luck: 0 });
  }
  return rng.shuffle(pot);
}

/** Roll a bonus chip for the collection (independent of the pot). */
export function rollBonus(rareChance, rng) {
  if (rng.chance(rareChance)) {
    return { defId: rng.pick(RARE_BONUS_POOL), faceUp: true };
  }
  if (rng.chance(BONUS_FIND.COMMON_BASE)) {
    return { defId: rng.pick(COMMON_BONUS_POOL), faceUp: true };
  }
  return null;
}

export function isTossActive(state) {
  return !!(state.toss && state.toss.winner == null);
}

/**
 * Create a fresh N-player match.
 * @param {{stake:number, players:OnlinePlayerSeed[], firstPlayerIndex?:number, seed?:number, withToss?:boolean}} cfg
 */
export function createMatch(cfg) {
  const players = cfg.players.map((p) => ({
    id: p.id,
    name: p.name,
    photo: p.photo ?? null,
    isBot: !!p.isBot,
    bitaId: p.bitaId ?? null,
    bitaLevel: Math.max(1, Math.min(5, Math.floor(p.bitaLevel) || 1)),
    collected: [],
    anted: cfg.stake,
    connected: true,
  }));
  const rng = cfg.rng ?? new Rng(cfg.seed ?? ((Date.now() ^ 0x5f3759df) >>> 0));
  const withToss = cfg.withToss ?? (players.length === 2 && typeof cfg.firstPlayerIndex !== 'number');
  const first =
    typeof cfg.firstPlayerIndex === 'number'
      ? cfg.firstPlayerIndex % players.length
      : rng.int(0, players.length - 1);
  const toss = withToss && players.length === 2
    ? { winner: null, results: [null, null] }
    : null;

  return {
    rng,
    status: 'active',
    seed: cfg.seed ?? null,
    players,
    stack: buildPot(cfg.stake, players.length, rng),
    current: toss ? 0 : first,
    stake: cfg.stake,
    turn: 1,
    log: [],
    ...(toss ? { toss } : {}),
  };
}

/** Resolve a player's bita power (including forge level). */
export function powerOf(state, index) {
  const player = state.players[index];
  if (!player.bitaId || !BITA_BY_ID[player.bitaId]) return { power: BARE_HAND_POWER, rareChance: 0 };
  const stats = effectiveBita(BITA_BY_ID[player.bitaId], player.bitaLevel ?? 1);
  return { power: stats.power, rareChance: stats.rareChance };
}

/** Expected flips for the UI preview (deterministic, no RNG consumption). */
export function expectedFlips(stack, power, powerMultiplier = 1.0, focus) {
  const span = stack.length;
  const pm = clamp(powerMultiplier, SMASH.POWER_MULT_MIN, SMASH.POWER_MULT_MAX);
  const p01 = power01Of(pm);
  const over = clamp((p01 - POWER_CONTROL.OVERPOWER_START) / Math.max(1e-6, 1 - POWER_CONTROL.OVERPOWER_START), 0, 1);
  const flyOffChance = over * POWER_CONTROL.FLY_OFF_MAX;
  return stack.reduce((sum, chip, depth) => {
    const w = CHIP_BY_ID[chip.defId] ? CHIP_BY_ID[chip.defId].weight : 1.0;
    const p = flipChance(power, w, depth, pm, { focus, span, luck: chipLuck(chip) });
    return sum + p * (1 - flyOffChance);
  }, 0);
}

/* ───────────────────────── legacy move stubs ───────────────────────── */

export function moveCost(_move) {
  return 0;
}

export function canUseMove(_state, _index, _move) {
  return true;
}

function playToss(state) {
  const toss = state.toss;
  const rng = state.rng;
  const index = state.current;
  const face = rng.chance(0.5) ? 'up' : 'down';
  toss.results[index] = face;

  const report = {
    kind: 'toss',
    playerIndex: index,
    flipped: [],
    flippedIndices: [],
    bonus: null,
    remaining: state.stack.length,
    outcome: 'none',
    toss: face,
  };
  state.log.push(report);

  const a = toss.results[0];
  const b = toss.results[1];
  if (a != null && b != null) {
    if (a !== b) {
      const winner = a === 'up' ? 0 : 1;
      toss.winner = winner;
      state.current = winner;
    } else {
      toss.results = [null, null];
      state.current = 0;
    }
  } else {
    state.current = (index + 1) % state.players.length;
  }

  return { reports: [report], move: 'normal', cost: 0, missed: true };
}

/**
 * Play a full turn (asset-aligned, server-authoritative).
 */
export function playTurn(state, opts = {}) {
  if (state.status !== 'active') throw new Error('playTurn() on a finished match');

  if (isTossActive(state)) {
    return playToss(state);
  }

  const index = state.current;
  const { power, rareChance } = powerOf(state, index);
  const span = state.stack.length;

  const pm = clamp(opts.powerMultiplier ?? SMASH.POWER_MULT_DEFAULT, SMASH.POWER_MULT_MIN, SMASH.POWER_MULT_MAX);
  const p01 = power01Of(pm);
  const over = clamp((p01 - POWER_CONTROL.OVERPOWER_START) / Math.max(1e-6, 1 - POWER_CONTROL.OVERPOWER_START), 0, 1);
  const flyOffChance = over * POWER_CONTROL.FLY_OFF_MAX;
  const luckGain = lerp(LUCK.GAIN_MIN, LUCK.GAIN_MAX, p01);
  const rng = state.rng;

  const flipped = [];
  const flippedIndices = [];
  const survivors = [];
  let flewOff = 0;

  state.stack.forEach((chip, depth) => {
    const weight = CHIP_BY_ID[chip.defId] ? CHIP_BY_ID[chip.defId].weight : 1.0;
    const pFlip = flipChance(power, weight, depth, pm, {
      focus: opts.focus,
      span,
      luck: chipLuck(chip),
    });
    if (rng.chance(pFlip)) {
      if (flyOffChance > 0 && rng.chance(flyOffChance)) {
        flewOff += 1;
        survivors.push(withLuck({ defId: chip.defId, faceUp: false }, chipLuck(chip) + luckGain));
      } else {
        flipped.push({ defId: chip.defId, faceUp: true });
        flippedIndices.push(depth);
      }
    } else {
      survivors.push(withLuck({ defId: chip.defId, faceUp: false }, chipLuck(chip) + luckGain));
    }
  });

  state.players[index].collected.push(...flipped);
  const bonus = rollBonus(rareChance, rng);

  state.stack = rng.shuffle(survivors);

  const report = {
    kind: 'smash',
    playerIndex: index,
    flipped,
    flippedIndices,
    bonus,
    remaining: state.stack.length,
    outcome: flipped.length > 0 ? 'flipped' : 'none',
    flewOff: flewOff || undefined,
  };
  state.log.push(report);

  const emptied = state.stack.length === 0 || state.turn >= MAX_TURNS;
  const missed = flipped.length === 0;

  if (emptied) {
    state.status = 'finished';
  } else {
    state.current = (index + 1) % state.players.length;
    state.turn += 1;
  }

  return { reports: [report], move: 'normal', cost: 0, missed };
}

/**
 * Back-compat single-pass smash.
 */
export function smash(state, opts = {}) {
  return playTurn(state, opts).reports[0];
}

/* ───────────────────────── bot brain ───────────────────────── */

export function pickAiFocus(state, index, skill = AI.SKILL, powerMultiplier = SMASH.POWER_MULT_DEFAULT) {
  const rng = state.rng;
  const jitter = () => (rng.next() - 0.5) * AI.AIM_JITTER;
  if (state.stack.length <= 1) return clamp(0.5 + jitter(), 0, 1);
  if (!rng.chance(clamp(skill, 0, 1))) return clamp(0.1 + rng.next() * 0.8 + jitter(), 0, 1);

  const power = powerOf(state, index).power;
  let bestFocus = 0.5;
  let bestEv = -1;
  for (let i = 0; i <= 10; i++) {
    const f = i / 10;
    const ev = expectedFlips(state.stack, power, powerMultiplier, f);
    if (ev > bestEv) {
      bestEv = ev;
      bestFocus = f;
    }
  }
  return clamp(bestFocus + jitter(), 0, 1);
}

export function pickAiPower(rng, skill = AI.SKILL) {
  const s = clamp(skill, 0, 1);
  const min01 = 0.35 + 0.15 * (1 - s);
  const max01 = 0.78 + 0.10 * s;
  const t = Math.pow(rng.next(), 0.9 - 0.35 * s);
  const p01 = lerp(min01, max01, t);
  return SMASH.POWER_MULT_MIN + p01 * (SMASH.POWER_MULT_MAX - SMASH.POWER_MULT_MIN);
}

/** Legacy move picker (unused). */
export function pickAiMove(_state, _index, _rng, _chance = 0) {
  return 'normal';
}

/** Indices ranked by chips collected (desc). */
export function ranking(state) {
  return state.players
    .map((p, i) => ({ i, won: p.collected.length }))
    .sort((a, b) => b.won - a.won || a.i - b.i);
}

/** Winner indices (everyone tied on the top collected count). */
export function winners(state) {
  if (state.players.length === 0) return [];
  const best = Math.max(...state.players.map((p) => p.collected.length));
  return state.players.map((p, i) => (p.collected.length === best ? i : -1)).filter((i) => i >= 0);
}

/** How many chips each player ends with (for the results UI). */
export function collectSummary(state) {
  return state.players.map((p) => {
    const byRarity = { common: 0, rare: 0, epic: 0, legendary: 0 };
    for (const c of p.collected) {
      const r = CHIP_RARITY[c.defId];
      if (r) byRarity[r] += 1;
    }
    return { id: p.id, name: p.name, won: p.collected.length, anted: p.anted, byRarity };
  });
}
