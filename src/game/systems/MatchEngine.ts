import {
  AIM,
  AI,
  BARE_HAND_POWER,
  BONUS_FIND,
  LUCK,
  MAX_TURNS,
  POWER_CONTROL,
  SMASH,
} from '../Constants';
import { CHIPS, RARITY_DROP_WEIGHT, chipsByRarity, getChip } from '../data/Chips';
import { getBita, effectiveBita, clampBitaLevel } from '../data/Bitas';
import type {
  ChipDef,
  ChipInstance,
  MatchState,
  MoveKind,
  Rarity,
  SmashReport,
} from '../Types';
import type { Rng } from '../Rng';

/** Configuration for a single 1v1 match. */
export interface MatchConfig {
  /** Chips each side contributes to the stack/pot. Total stack is usually `2 * stake`. */
  stake: number;
  playerName: string;
  opponentName: string;
  opponentIsAI: boolean;
  playerBitaId: string | null;
  opponentBitaId?: string | null;
  /** Forge level of each side's bita (1…5, default 1). */
  playerBitaLevel?: number;
  opponentBitaLevel?: number;
  /**
   * First player. If omitted, decided by opening toss (2p) or rng.
   * If explicitly provided, opening toss is skipped unless `withToss` is true.
   */
  firstPlayer?: 0 | 1;
  /** Enable opening toss on a separate chip (разыгрыш первого хода). Defaults to true for 2-player matches unless firstPlayer is explicitly set. */
  withToss?: boolean;
  /** Optional explicit total stack size (overrides `stake * 2`). */
  totalStack?: number;
  /** Optional preferred chip types for the pot (e.g. from player's set), up to ~10 types. */
  preferredDefIds?: readonly string[];
}

/** Clamp helper. */
function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

/**
 * Aiming ("куда бить"): the player points the smash at a spot in the column.
 *
 * `focus` is the aimed depth in `0…1` (0 = top of the stack, 1 = bottom).
 * Without an aim the whole column is hit flat.
 */
function focusBand(depth: number, span: number, focus: number): number {
  const f = clamp(focus, 0, 1);
  if (span <= 1) return 1;
  const d = depth / (span - 1);
  const t = 1 - Math.abs(d - f) / AIM.SPREAD;
  return t > 0 ? t * t : 0;
}

/** Aim bonus at `depth`. */
export function aimBonus(
  depth: number,
  span: number,
  focus: number,
  scale: number = AIM.BONUS,
): number {
  return scale * focusBand(depth, span, focus);
}

/** Options for a single smash/throw. */
export interface SmashOptions {
  /** Power multiplier in `[SMASH.POWER_MULT_MIN, SMASH.POWER_MULT_MAX]`. Defaults to 1.0. */
  powerMultiplier?: number;
  /**
   * Aimed depth in `0…1` (0 = top of the stack, 1 = bottom).
   * Omit/undefined for no aim (flat/toss behavior).
   */
  focus?: number;
  /** Legacy move param (ignored in asset-aligned mechanics). */
  move?: MoveKind;
}

function chipLuck(chip: ChipInstance): number {
  return clamp(chip.luck ?? 0, 0, LUCK.CAP);
}

function withLuck(chip: ChipInstance, luck: number): ChipInstance {
  const l = clamp(luck, 0, LUCK.CAP);
  return l > 0 ? { ...chip, luck: l } : { defId: chip.defId, faceUp: chip.faceUp };
}

/** Build the face-down pot for a match. */
export function buildPot(
  stake: number,
  rng: Rng,
  opts?: { total?: number; preferredDefIds?: readonly string[] },
): ChipInstance[] {
  const total = Math.max(2, Math.floor(opts?.total ?? stake * 2));
  const preferred = (opts?.preferredDefIds ?? []).filter((id) => {
    try { getChip(id); return true; } catch { return false; }
  }).slice(0, 10);
  const pot: ChipInstance[] = [];
  for (let i = 0; i < total; i++) {
    let def: ChipDef;
    if (preferred.length > 0 && (preferred.length >= 2 || rng.chance(0.85))) {
      def = getChip(rng.pick(preferred));
    } else {
      def = rng.weighted(CHIPS, (c) => RARITY_DROP_WEIGHT[c.rarity]);
    }
    pot.push({ defId: def.id, faceUp: false, luck: 0 });
  }
  // Top of the stack is index 0; shuffle so pot composition is varied.
  return rng.shuffle(pot);
}

export function isTossActive(state: MatchState): boolean {
  return !!state.toss && state.toss.winner == null;
}

/** Create a fresh match. */
export function createMatch(config: MatchConfig, rng: Rng): MatchState {
  const withToss = config.withToss ?? (config.firstPlayer === undefined);
  const first: 0 | 1 = config.firstPlayer ?? (rng.chance(0.5) ? 0 : 1);
  const toss = withToss
    ? { winner: null as 0 | 1 | null, results: [null, null] as Array<'up' | 'down' | null> }
    : null;

  return {
    status: 'active',
    players: [
      {
        index: 0,
        name: config.playerName,
        isAI: false,
        bitaId: config.playerBitaId,
        bitaLevel: clampBitaLevel(config.playerBitaLevel ?? 1),
        collected: [],
        anted: config.stake,
      },
      {
        index: 1,
        name: config.opponentName,
        isAI: config.opponentIsAI,
        bitaId: config.opponentBitaId ?? null,
        bitaLevel: clampBitaLevel(config.opponentBitaLevel ?? 1),
        collected: [],
        anted: config.stake,
      },
    ],
    stack: buildPot(config.stake, rng, { total: config.totalStack, preferredDefIds: config.preferredDefIds }),
    current: withToss ? 0 : first,
    stake: config.stake,
    turn: 1,
    log: [],
    ...(toss ? { toss } : {}),
  };
}

/** Resolve which bita (if any) the given player is using. */
export function powerOf(state: MatchState, index: 0 | 1): { power: number; rareChance: number } {
  const p = state.players[index];
  if (!p.bitaId) return { power: BARE_HAND_POWER, rareChance: 0 };
  const stats = effectiveBita(getBita(p.bitaId), p.bitaLevel ?? 1);
  return { power: stats.power, rareChance: stats.rareChance };
}

function power01Of(powerMultiplier: number): number {
  const pm = clamp(powerMultiplier, SMASH.POWER_MULT_MIN, SMASH.POWER_MULT_MAX);
  const span = SMASH.POWER_MULT_MAX - SMASH.POWER_MULT_MIN;
  return span > 0 ? (pm - SMASH.POWER_MULT_MIN) / span : 0.5;
}

/**
 * Flip probability for a single chip at a given depth (0 = top of stack).
 * Includes aim (if provided) and accumulated per-chip luck.
 */
export function flipChance(
  power: number,
  weight: number,
  depth: number,
  powerMultiplier = 1.0,
  aim?: { focus?: number; span: number; luck?: number },
): number {
  const totalPower = Math.max(0, power * powerMultiplier);
  const decay = SMASH.STACK_DECAY * (1.0 + SMASH.DECAY_POWER_SCALE * (1.0 - powerMultiplier));
  const shock = Math.max(
    SMASH.SHOCK_FLOOR,
    1 - depth * decay,
  );
  const hasFocus = aim && typeof aim.focus === 'number';
  const focused = hasFocus ? aimBonus(depth, aim.span, aim.focus as number) : 0;
  const luck = clamp(aim?.luck ?? 0, 0, LUCK.CAP) * LUCK.FLIP_SCALE;

  // Base chance rises with power; very weak throws barely move the stack.
  const base =
    ((SMASH.BASE_FLIP + totalPower * SMASH.POWER_TO_FLIP - weight * SMASH.WEIGHT_PENALTY) * shock +
      focused + luck) *
    (0.85 + 0.25 * powerMultiplier);

  return clamp(base, SMASH.MIN_FLIP, SMASH.MAX_FLIP);
}

/** Roll a bonus chip for the collection (independent of the pot). */
function rollBonus(rareChance: number, rng: Rng): ChipInstance | null {
  if (rng.chance(rareChance)) {
    const pool = [
      ...chipsByRarity('rare'),
      ...chipsByRarity('epic'),
      ...chipsByRarity('legendary'),
    ];
    return { defId: rng.pick(pool).id, faceUp: true };
  }
  if (rng.chance(BONUS_FIND.COMMON_BASE)) {
    const pool = chipsByRarity('common');
    return { defId: rng.pick(pool).id, faceUp: true };
  }
  return null;
}

/* ───────────────────────── legacy move stubs ───────────────────────── */

export function moveCost(_move: MoveKind): number {
  return 0;
}

export function canUseMove(_state: MatchState, _index: 0 | 1, _move: MoveKind): boolean {
  return true;
}

export function pickAiMove(_state: MatchState, _index: 0 | 1, _rng: Rng, _chance = 0): MoveKind {
  return 'normal';
}

/** Everything a turn produces. */
export interface TurnResult {
  /** One report per turn in asset-aligned mechanics. */
  reports: SmashReport[];
  /** Legacy field. */
  move: MoveKind;
  /** Legacy field. */
  cost: number;
  /** The whole turn flipped nothing. */
  missed: boolean;
}

function playToss(state: MatchState, rng: Rng): TurnResult {
  const toss = state.toss!;
  const index = state.current;
  // Separate single chip toss: face up => 'up', face down => 'down' (50/50).
  const face: 'up' | 'down' = rng.chance(0.5) ? 'up' : 'down';
  toss.results[index] = face;

  const report: SmashReport = {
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
      // Face-up wins: whoever got 'up' goes first.
      const winner = (a === 'up' ? 0 : 1) as 0 | 1;
      toss.winner = winner;
      state.current = winner;
      // turn remains 1 for the first real smash
    } else {
      // Tie: rethrow round, starting from player 0.
      toss.results = [null, null];
      state.current = 0;
    }
  } else {
    // Next player tosses this round.
    state.current = ((index + 1) % state.players.length) as 0 | 1;
  }

  return { reports: [report], move: 'normal', cost: 0, missed: true };
}

/**
 * Play a full turn (asset-aligned):
 * - one smash/throw resolves the stack once
 * - flipped chips are collected as points
 * - too-strong hits can send some would-be flipped chips off the table and back to the stack
 * - surviving chips (including returned/fly-off chips) remain in stack and gain luck
 * - stack is shuffled, turn passes to next player unless emptied/max turns reached
 */
export function playTurn(state: MatchState, rng: Rng, opts: SmashOptions = {}): TurnResult {
  if (state.status !== 'active') {
    throw new Error('playTurn() called on a finished match');
  }

  if (isTossActive(state)) {
    return playToss(state, rng);
  }

  const index = state.current;
  const { power, rareChance } = powerOf(state, index);
  const span = state.stack.length;

  const pm = clamp(opts.powerMultiplier ?? SMASH.POWER_MULT_DEFAULT, SMASH.POWER_MULT_MIN, SMASH.POWER_MULT_MAX);
  const p01 = power01Of(pm);
  const over = clamp((p01 - POWER_CONTROL.OVERPOWER_START) / Math.max(1e-6, 1 - POWER_CONTROL.OVERPOWER_START), 0, 1);
  const flyOffChance = over * POWER_CONTROL.FLY_OFF_MAX;
  const luckGain = lerp(LUCK.GAIN_MIN, LUCK.GAIN_MAX, p01);

  const flipped: ChipInstance[] = [];
  const flippedIndices: number[] = [];
  const survivors: ChipInstance[] = [];
  let flewOff = 0;

  state.stack.forEach((chip, depth) => {
    const def = getChip(chip.defId);
    const pFlip = flipChance(power, def.weight, depth, pm, {
      focus: opts.focus,
      span,
      luck: chipLuck(chip),
    });
    if (rng.chance(pFlip)) {
      // Overpowered throw: some chips fly off the table and return to stack.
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

  const report: SmashReport = {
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
    state.current = ((index + 1) % state.players.length) as 0 | 1;
    state.turn += 1;
  }

  return { reports: [report], move: 'normal', cost: 0, missed };
}

/**
 * Back-compat single-pass smash.
 */
export function smash(state: MatchState, rng: Rng, opts: SmashOptions = {}): SmashReport {
  return playTurn(state, rng, opts).reports[0];
}

/* ───────────────────────── AI ───────────────────────── */

/**
 * Pick the aim the AI should use.
 */
export function pickAiFocus(
  state: MatchState,
  index: 0 | 1,
  rng: Rng,
  skill: number = AI.SKILL,
  powerMultiplier: number = SMASH.POWER_MULT_DEFAULT,
): number {
  const jitter = (): number => (rng.next() - 0.5) * AI.AIM_JITTER;
  if (state.stack.length <= 1) return clamp(0.5 + jitter(), 0, 1);
  if (!rng.chance(clamp(skill, 0, 1))) {
    return clamp(0.1 + rng.next() * 0.8 + jitter(), 0, 1);
  }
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

/**
 * Power the AI releases the charge at.
 * Avoids consistently maxing out (overpower has penalties in asset-aligned logic).
 */
export function pickAiPower(rng: Rng, skill: number = AI.SKILL): number {
  const s = clamp(skill, 0, 1);
  // Bias toward strong-but-controlled throws.
  const min01 = 0.35 + 0.15 * (1 - s);
  const max01 = 0.78 + 0.10 * s; // usually below overpower peak
  const t = Math.pow(rng.next(), 0.9 - 0.35 * s);
  const p01 = lerp(min01, max01, t);
  return SMASH.POWER_MULT_MIN + p01 * (SMASH.POWER_MULT_MAX - SMASH.POWER_MULT_MIN);
}

/** Winner index, or null on a tie. Only meaningful when finished. */
export function winner(state: MatchState): 0 | 1 | null {
  const [a, b] = state.players;
  if (a.collected.length === b.collected.length) return null;
  return a.collected.length > b.collected.length ? 0 : 1;
}

/** Net chips for a player: collected minus what they anted. */
export function net(state: MatchState, index: 0 | 1): number {
  return state.players[index].collected.length - state.players[index].anted;
}

/** Expected number of chips flipped by one smash (analytic, for the UI). */
export function expectedFlips(
  stack: readonly ChipInstance[],
  power: number,
  powerMultiplier = 1.0,
  focus?: number,
): number {
  const span = stack.length;
  const pm = clamp(powerMultiplier, SMASH.POWER_MULT_MIN, SMASH.POWER_MULT_MAX);
  const p01 = power01Of(pm);
  const over = clamp((p01 - POWER_CONTROL.OVERPOWER_START) / Math.max(1e-6, 1 - POWER_CONTROL.OVERPOWER_START), 0, 1);
  const flyOffChance = over * POWER_CONTROL.FLY_OFF_MAX;

  return stack.reduce((sum, chip, depth) => {
    const p = flipChance(power, getChip(chip.defId).weight, depth, pm, { focus, span, luck: chipLuck(chip) });
    return sum + p * (1 - flyOffChance);
  }, 0);
}

/** Convenience: is the given rarity considered "premium" for the collection? */
export function isPremium(rarity: Rarity): boolean {
  return rarity !== 'common';
}
