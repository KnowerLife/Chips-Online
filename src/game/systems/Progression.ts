import { ACHIEVEMENTS, type Achievement } from '../data/Achievements';
import { CHIPS, getChip } from '../data/Chips';
import type { ChipInstance, LoginCalendarState, MatchState, PlayerProfile, SmashReport } from '../Types';
import type { Rng } from '../Rng';
import { addChip, addChips, uniqueChips } from './Economy';
import { syncSeries } from './Series';
import { questEvent } from './Quests';
import type { SeriesDef } from '../data/Series';

/* ───────────────────────── Login gift calendar (30 days) ───────────────────────── */

export interface LoginCalendarReward {
  day: number;
  coins?: number;
  /** Number of chip packs (each pack grants several random chips). */
  packs?: number;
  /** Extra packs for newcomer first calendar (days 2-3), applied dynamically. */
  bonusPacks?: number;
  big?: boolean;
}

export interface DailyResult {
  ok: boolean;
  /** Coins granted by this claim (for compatibility/UI). */
  reward: number;
  /** Claimed days in current cycle after this action/result (for compatibility/UI). */
  streak: number;
  /** ms until the next claim is available (0 when claimed now). */
  waitMs: number;
  day?: number;
  cycle?: number;
  coins?: number;
  packs?: number;
  bonusPacks?: number;
  chipsGranted?: number;
  completedCycle?: boolean;
  /** Calendar was reset due to 45-day expiry before this claim/view. */
  expiredReset?: boolean;
  /** Calendar was reset after 7+ days absence ("welcome back"). */
  welcomeBack?: boolean;
}

export interface LoginCalendarDayView {
  day: number;
  reward: LoginCalendarReward;
  claimed: boolean;
  today: boolean;
  claimable: boolean;
  locked: boolean;
}

export interface LoginCalendarView {
  rewards: LoginCalendarReward[];
  index: number;
  cycle: number;
  lastClaimDay: string;
  today: string;
  canClaim: boolean;
  nextDay: number | null;
  days: LoginCalendarDayView[];
  cycleStartedDay: string;
  daysUntilExpiry: number | null;
  welcomeBack: boolean;
  expiredReset: boolean;
}

export const LOGIN_CALENDAR_REWARDS: LoginCalendarReward[] = [
  { day: 1, coins: 150 },
  { day: 2, packs: 1 },
  { day: 3, packs: 1, coins: 250 },
  { day: 4, packs: 1 },
  { day: 5, coins: 300 },
  { day: 6, packs: 2 },
  { day: 7, packs: 3, big: true },
  { day: 8, coins: 250 },
  { day: 9, packs: 1 },
  { day: 10, coins: 400 },
  { day: 11, packs: 1 },
  { day: 12, coins: 500 },
  { day: 13, packs: 2 },
  { day: 14, packs: 5, coins: 500, big: true },
  { day: 15, coins: 300 },
  { day: 16, packs: 1 },
  { day: 17, coins: 450 },
  { day: 18, packs: 2 },
  { day: 19, coins: 600 },
  { day: 20, packs: 2 },
  { day: 21, packs: 5, coins: 800, big: true },
  { day: 22, coins: 350 },
  { day: 23, packs: 2 },
  { day: 24, coins: 500 },
  { day: 25, packs: 2 },
  { day: 26, coins: 750 },
  { day: 27, packs: 3 },
  { day: 28, coins: 1000 },
  { day: 29, packs: 3 },
  { day: 30, packs: 10, coins: 1500, big: true },
];

const CALENDAR_CYCLE_DAYS = 30;
const CALENDAR_EXPIRE_DAYS = 45;
const WELCOME_BACK_ABSENCE_DAYS = 7;

function pad2(n: number): string { return n < 10 ? `0${n}` : String(n); }

export function localDayKey(now = Date.now()): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseDayKey(day: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const [y, m, d] = day.split('-').map((n) => Number(n));
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return null;
  const dt = new Date(y, m - 1, d);
  return Number.isFinite(dt.getTime()) ? dt : null;
}

function dayDiff(fromDay: string, toDay: string): number | null {
  const a = parseDayKey(fromDay);
  const b = parseDayKey(toDay);
  if (!a || !b) return null;
  const ms = b.getTime() - a.getTime();
  return Math.round(ms / 86400000);
}

function msUntilNextLocalDay(now = Date.now()): number {
  const d = new Date(now);
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  return Math.max(0, next - now);
}

function ensureLoginCalendar(profile: PlayerProfile): LoginCalendarState {
  if (!profile.loginCalendar) profile.loginCalendar = { index: 0, lastClaimDay: '', cycle: 0, cycleStartedDay: '', lastSeenDay: '' };
  profile.loginCalendar.index = Math.max(0, Math.min(CALENDAR_CYCLE_DAYS, Math.floor(profile.loginCalendar.index || 0)));
  profile.loginCalendar.cycle = Math.max(0, Math.floor(profile.loginCalendar.cycle || 0));
  profile.loginCalendar.lastClaimDay = typeof profile.loginCalendar.lastClaimDay === 'string' ? profile.loginCalendar.lastClaimDay : '';
  profile.loginCalendar.cycleStartedDay = typeof profile.loginCalendar.cycleStartedDay === 'string' ? profile.loginCalendar.cycleStartedDay : '';
  profile.loginCalendar.lastSeenDay = typeof profile.loginCalendar.lastSeenDay === 'string' ? profile.loginCalendar.lastSeenDay : '';
  return profile.loginCalendar;
}

function resetCalendarCycle(cal: LoginCalendarState, today: string, keepCycleCount: boolean): void {
  if (!keepCycleCount) cal.cycle = Math.max(0, cal.cycle);
  cal.index = 0;
  cal.cycleStartedDay = today;
  // lastClaimDay intentionally left as-is for "already claimed today" checks (handled separately)
}

function applyCalendarLifecycle(profile: PlayerProfile, now = Date.now()): { welcomeBack: boolean; expiredReset: boolean } {
  const cal = ensureLoginCalendar(profile);
  const today = localDayKey(now);
  let welcomeBack = false;
  let expiredReset = false;

  // Long absence: 7+ days since last seen/claim -> new calendar with welcome back
  const lastSeen = cal.lastSeenDay || cal.lastClaimDay || '';
  if (lastSeen && lastSeen !== today) {
    const absent = dayDiff(lastSeen, today);
    if (absent !== null && absent >= WELCOME_BACK_ABSENCE_DAYS) {
      resetCalendarCycle(cal, today, true);
      cal.lastClaimDay = ''; // allow claiming on welcome-back day
      welcomeBack = true;
    }
  }

  // Ensure cycle start is set for active/in-progress cycle
  if (!cal.cycleStartedDay) {
    cal.cycleStartedDay = cal.lastClaimDay || cal.lastSeenDay || today;
  }

  // 45-day expiry: if not completed in time, close and start a new calendar (next cycle)
  if (!welcomeBack && cal.index < CALENDAR_CYCLE_DAYS) {
    const sinceStart = dayDiff(cal.cycleStartedDay, today);
    if (sinceStart !== null && sinceStart >= CALENDAR_EXPIRE_DAYS) {
      cal.cycle += 1;
      resetCalendarCycle(cal, today, true);
      if (cal.lastClaimDay === today) cal.lastClaimDay = '';
      expiredReset = true;
    }
  }

  cal.lastSeenDay = today;
  return { welcomeBack, expiredReset };
}

function grantChipPacks(rng: Rng, profile: PlayerProfile, packs: number): number {
  let chipsGranted = 0;
  const perPack = 3;
  for (let i = 0; i < packs; i++) {
    for (let j = 0; j < perPack; j++) {
      const def = rng.pick(CHIPS);
      addChip(profile, def.id, 1);
      chipsGranted += 1;
    }
  }
  return chipsGranted;
}

function isNewcomerFirstCalendar(profile: PlayerProfile, cal: LoginCalendarState, now = Date.now()): boolean {
  if (cal.cycle !== 0) return false;
  const ageDays = (now - (profile.createdAt || 0)) / 86400000;
  return ageDays <= 7.5;
}

function effectiveReward(profile: PlayerProfile, cal: LoginCalendarState, reward: LoginCalendarReward, now = Date.now()): LoginCalendarReward {
  let bonusPacks = 0;
  if (isNewcomerFirstCalendar(profile, cal, now) && (reward.day === 2 || reward.day === 3)) {
    bonusPacks = 1;
  }
  if (!bonusPacks) return reward;
  return { ...reward, bonusPacks, packs: (reward.packs || 0) + bonusPacks };
}

export function getLoginCalendarView(profile: PlayerProfile, now = Date.now()): LoginCalendarView {
  const { welcomeBack, expiredReset } = applyCalendarLifecycle(profile, now);
  const cal = ensureLoginCalendar(profile);
  const today = localDayKey(now);

  // After completing day 30 on a previous day, cycle is reset to index 0; claimable as day 1 of new cycle today.
  const canClaim = cal.lastClaimDay !== today && cal.index < CALENDAR_CYCLE_DAYS;
  const nextDay = canClaim ? cal.index + 1 : null;
  const sinceStart = cal.cycleStartedDay ? dayDiff(cal.cycleStartedDay, today) : null;
  const daysUntilExpiry = sinceStart === null ? null : Math.max(0, CALENDAR_EXPIRE_DAYS - sinceStart);

  const days = LOGIN_CALENDAR_REWARDS.map((base, i) => {
    const reward = effectiveReward(profile, cal, base, now);
    const claimed = i < cal.index;
    const isToday = canClaim && i === cal.index;
    const claimable = isToday;
    const locked = !claimed && !claimable;
    return { day: reward.day, reward, claimed, today: isToday, claimable, locked };
  });

  return {
    rewards: LOGIN_CALENDAR_REWARDS,
    index: cal.index,
    cycle: cal.cycle,
    lastClaimDay: cal.lastClaimDay,
    today,
    canClaim,
    nextDay,
    days,
    cycleStartedDay: cal.cycleStartedDay,
    daysUntilExpiry,
    welcomeBack,
    expiredReset,
  };
}

/**
 * Claim the next login calendar gift (30-day cycle).
 * Missing days do not reset progress; calendar closes after 45 days from cycle start.
 * After 7+ days absence a new calendar starts with a welcome-back reset.
 * After day 30 a new calendar cycle starts.
 */
export function claimDaily(
  profile: PlayerProfile,
  rng: Rng,
  now = Date.now(),
): DailyResult {
  const { welcomeBack, expiredReset } = applyCalendarLifecycle(profile, now);
  const cal = ensureLoginCalendar(profile);
  const today = localDayKey(now);

  if (cal.lastClaimDay === today) {
    return {
      ok: false,
      reward: 0,
      streak: cal.index,
      waitMs: msUntilNextLocalDay(now),
      day: cal.index || CALENDAR_CYCLE_DAYS,
      cycle: cal.cycle,
      welcomeBack,
      expiredReset,
    };
  }

  if (cal.index >= CALENDAR_CYCLE_DAYS) {
    cal.cycle += 1;
    resetCalendarCycle(cal, today, true);
  }
  if (!cal.cycleStartedDay) cal.cycleStartedDay = today;

  const baseReward = LOGIN_CALENDAR_REWARDS[cal.index];
  const rewardDef = effectiveReward(profile, cal, baseReward, now);
  const coins = Math.max(0, Math.floor(rewardDef.coins ?? 0));
  const packs = Math.max(0, Math.floor(rewardDef.packs ?? 0));
  const bonusPacks = Math.max(0, Math.floor(rewardDef.bonusPacks ?? 0));
  let chipsGranted = 0;

  if (coins > 0) addChips(profile, coins);
  if (packs > 0) chipsGranted = grantChipPacks(rng, profile, packs);

  cal.index += 1;
  cal.lastClaimDay = today;
  cal.lastSeenDay = today;

  let completedCycle = false;
  if (cal.index >= CALENDAR_CYCLE_DAYS) {
    completedCycle = true;
    // New cycle becomes available next day (index reset now, claim blocked today by lastClaimDay)
    cal.cycle += 1;
    resetCalendarCycle(cal, today, true);
  }

  // Keep legacy stats roughly in sync for existing UI/logic expectations
  profile.stats.lastDaily = now;
  profile.stats.dailyStreak = completedCycle ? CALENDAR_CYCLE_DAYS : cal.index;

  return {
    ok: true,
    reward: coins,
    streak: completedCycle ? CALENDAR_CYCLE_DAYS : cal.index,
    waitMs: 0,
    day: rewardDef.day,
    cycle: cal.cycle,
    coins,
    packs,
    bonusPacks,
    chipsGranted,
    completedCycle,
    welcomeBack,
    expiredReset,
  };
}

/* ───────────────────────── Fortune wheel (daily, free) ───────────────────────── */

export type WheelPrize =
  | { kind: 'packs'; packs: number; chipsGranted: number }
  | { kind: 'nothing' }
  | { kind: 'chips'; amount: number; jackpot: boolean }
  | { kind: 'chip'; defId: string };

export interface WheelResult {
  ok: boolean;
  prize?: WheelPrize;
  reason?: 'already';
  waitMs?: number;
  packs?: number;
  chipsGranted?: number;
}

export const WHEEL_PACK_ODDS = [
  { packs: 10, weight: 1 }, // 5%
  { packs: 3, weight: 2 },  // 10%
  { packs: 1, weight: 3 },  // 15%
  { packs: 0, weight: 14 }, // 70%
] as const;

export function getWheelAvailability(profile: PlayerProfile, now = Date.now()): { canSpin: boolean; waitMs: number; lastWheelDay: string; today: string } {
  const today = localDayKey(now);
  const lastWheelDay = typeof profile.lastWheelDay === 'string' ? profile.lastWheelDay : '';
  const canSpin = lastWheelDay !== today;
  return { canSpin, waitMs: canSpin ? 0 : msUntilNextLocalDay(now), lastWheelDay, today };
}

/** Spin the fortune wheel once per day (free). */
export function spinWheel(profile: PlayerProfile, rng: Rng, now = Date.now()): WheelResult {
  const avail = getWheelAvailability(profile, now);
  if (!avail.canSpin) {
    return { ok: false, reason: 'already', waitMs: avail.waitMs };
  }

  profile.lastWheelDay = avail.today;
  questEvent(profile, 'wheel', 1, now);

  const entry = rng.weighted([...WHEEL_PACK_ODDS], (e) => e.weight);
  if (entry.packs <= 0) {
    return { ok: true, prize: { kind: 'nothing' }, packs: 0, chipsGranted: 0 };
  }

  const chipsGranted = grantChipPacks(rng, profile, entry.packs);
  syncSeries(profile);
  return {
    ok: true,
    prize: { kind: 'packs', packs: entry.packs, chipsGranted },
    packs: entry.packs,
    chipsGranted,
  };
}

/* ───────────────────────── Bita training (daily, guide-inspired) ───────────────────────── */

export const BITA_TRAINING_DAILY_LIMIT = 3;
export const BITA_TRAINING_WIN_REWARD = 300;
export const BITA_TRAINING_DRAW_REWARD = 50;

export interface BitaTrainingStatus {
  day: string;
  completed: number;
  limit: number;
  remaining: number;
}

export function getBitaTrainingStatus(profile: PlayerProfile, now = Date.now()): BitaTrainingStatus {
  const today = localDayKey(now);
  const state = profile.bitaTraining ?? { day: '', completed: 0 };
  const completed = state.day === today ? Math.max(0, Math.floor(state.completed || 0)) : 0;
  const remaining = Math.max(0, BITA_TRAINING_DAILY_LIMIT - completed);
  return { day: today, completed, limit: BITA_TRAINING_DAILY_LIMIT, remaining };
}

function ensureBitaTrainingDay(profile: PlayerProfile, now = Date.now()): void {
  const today = localDayKey(now);
  if (!profile.bitaTraining) profile.bitaTraining = { day: today, completed: 0 };
  if (profile.bitaTraining.day !== today) {
    profile.bitaTraining.day = today;
    profile.bitaTraining.completed = 0;
  }
}

/** Record a finished Bita training result. Draw does not consume a rewarded attempt. */
export function settleBitaTrainingReward(
  profile: PlayerProfile,
  winner: 'player' | 'bot' | 'draw',
  now = Date.now(),
): { rewarded: boolean; consumedAttempt: boolean; reward: number; remaining: number } {
  ensureBitaTrainingDay(profile, now);
  const status = getBitaTrainingStatus(profile, now);
  let rewarded = false;
  let consumedAttempt = false;
  let reward = 0;

  if (winner === 'draw') {
    // Guide: draw does not consume attempt, bonus reward
    if (status.remaining > 0 || status.completed >= 0) {
      reward = BITA_TRAINING_DRAW_REWARD;
      addChips(profile, reward);
      rewarded = true;
    }
  } else if (winner === 'player') {
    if (status.remaining > 0) {
      profile.bitaTraining.completed += 1;
      consumedAttempt = true;
      reward = BITA_TRAINING_WIN_REWARD;
      addChips(profile, reward);
      rewarded = true;
    }
  } else {
    if (status.remaining > 0) {
      profile.bitaTraining.completed += 1;
      consumedAttempt = true;
    }
  }

  const after = getBitaTrainingStatus(profile, now);
  return { rewarded, consumedAttempt, reward, remaining: after.remaining };
}

/* ───────────────────────── Achievements ───────────────────────── */

/** Grant any newly-earned achievements; returns the ones granted. */
export function checkAchievements(profile: PlayerProfile): Achievement[] {
  const granted: Achievement[] = [];
  for (const ach of ACHIEVEMENTS) {
    if (profile.achievements.includes(ach.id)) continue;
    if (ach.check(profile)) {
      profile.achievements.push(ach.id);
      addChips(profile, ach.reward);
      granted.push(ach);
    }
  }
  return granted;
}

/* ───────────────────────── Match settlement ───────────────────────── */

export interface SettlementResult {
  won: boolean;
  tie: boolean;
  /** Chips flipped by the player this match (credited to balance + collection). */
  flipped: number;
  balanceDelta: number;
  newAchievements: Achievement[];
  /** Series completed (and paid) for the first time by this settlement. */
  newSeries: SeriesDef[];
}

/** Add collected chips (and any bonus) to the collection. */
function collectToInventory(profile: PlayerProfile, chips: ChipInstance[]): void {
  for (const chip of chips) {
    // Validate id defensively; unknown ids are skipped.
    try {
      getChip(chip.defId);
      addChip(profile, chip.defId);
    } catch {
      /* ignore unknown */
    }
  }
}

/**
 * Settle a finished match against the player's profile.
 *
 * Currency model (see `design/gdd/economy.md`):
 * each side antes `stake`; the chips a player flips are theirs — credited back
 * to balance 1:1 **and** added to the collection as trophies. So a match is
 * zero-sum in chips and the long-term faucets are the daily reward, the wheel
 * and achievements.
 */
export function settleMatch(
  profile: PlayerProfile,
  state: MatchState,
  playerIndex: 0 | 1,
  wonOverride?: boolean,
  now = Date.now(),
): SettlementResult {
  const me = state.players[playerIndex];
  const opponent = state.players[playerIndex === 0 ? 1 : 0];

  const flipped = me.collected.length;
  const tie = flipped === opponent.collected.length;
  const won = wonOverride ?? flipped > opponent.collected.length;

  const uniqueBefore = uniqueChips(profile);
  const specialBefore = countSpecials(state.log, playerIndex);

  addChips(profile, flipped);
  collectToInventory(profile, me.collected);

  // Bonus chips knocked out during the match go to the collection.
  for (const report of state.log) {
    if (report.playerIndex === playerIndex && report.bonus) {
      collectToInventory(profile, [report.bonus]);
      profile.stats.bitsCollected += 1;
    }
  }

  const stats = profile.stats;
  stats.gamesPlayed += 1;
  if (won) {
    stats.gamesWon += 1;
    stats.winStreak += 1;
    stats.bestWinStreak = Math.max(stats.bestWinStreak, stats.winStreak);
  } else {
    stats.winStreak = 0;
  }
  const netChips = flipped - me.anted;
  if (netChips >= 0) stats.chipsWon += netChips;
  else stats.chipsLost += -netChips;

  // Daily quests: a match advances wins/flips/specials and (newly found chips)
  // the collection goal.
  questEvent(profile, 'wins', won ? 1 : 0, now);
  questEvent(profile, 'flips', flipped, now);
  questEvent(profile, 'special', specialBefore, now);
  const uniqueAfter = uniqueChips(profile);
  if (uniqueAfter > uniqueBefore) questEvent(profile, 'unique', uniqueAfter - uniqueBefore, now);

  const newAchievements = checkAchievements(profile);
  const newSeries = syncSeries(profile);

  return {
    won,
    tie,
    flipped,
    balanceDelta: flipped - me.anted,
    newAchievements,
    newSeries,
  };
}

/** Number of special strikes the player already recorded in this match. */
function countSpecials(log: SmashReport[], playerIndex: 0 | 1): number {
  void log; void playerIndex;
  // Special moves removed in asset-aligned mechanics.
  return 0;
}

/** Snapshot used by the leaderboard scene. */
export function recordLeaderboard(profile: PlayerProfile): void {
  profile.leaderboard.push({
    name: profile.name,
    chips: uniqueChips(profile),
    at: Date.now(),
  });
  profile.leaderboard.sort((a, b) => b.chips - a.chips);
  profile.leaderboard = profile.leaderboard.slice(0, 10);
}

/* ───────────────────────── Season top rewards ───────────────────────── */

export type SeasonTopTierId = 'top1' | 'top3' | 'top10';

export interface SeasonTopTier {
  id: SeasonTopTierId;
  label: string;
  reward: number;
  minRank: number;
  maxRank: number;
}

export const SEASON_TOP_TIERS: SeasonTopTier[] = [
  { id: 'top1', label: '1 место', reward: 500, minRank: 1, maxRank: 1 },
  { id: 'top3', label: '2–3 места', reward: 350, minRank: 2, maxRank: 3 },
  { id: 'top10', label: '4–10 места', reward: 200, minRank: 4, maxRank: 10 },
];

export const SEASON_TOP_MIN_MATCHES = 5;

const RU_MONTHS_NOM = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];

export function seasonKey(now = Date.now()): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function seasonLabel(now = Date.now()): string {
  const d = new Date(now);
  return `${RU_MONTHS_NOM[d.getMonth()].toLowerCase()} ${d.getFullYear()} г.`;
}

export function seasonDaysLeft(now = Date.now()): number {
  const d = new Date(now);
  const end = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  return Math.max(0, end - d.getDate() + 1);
}

export function playerLocalRank(profile: PlayerProfile): number {
  const list = [...(profile.leaderboard || [])].sort((a, b) => b.chips - a.chips).slice(0, 10);
  const name = (profile.name || 'Игрок').trim().toLowerCase();
  const idx = list.findIndex((r) => (r.name || '').trim().toLowerCase() === name);
  return idx >= 0 ? idx + 1 : 0;
}

export function tierForRank(rank: number): SeasonTopTier | null {
  if (!Number.isFinite(rank) || rank <= 0) return null;
  for (const t of SEASON_TOP_TIERS) {
    if (rank >= t.minRank && rank <= t.maxRank) return t;
  }
  return null;
}

export function seasonRewardStatus(profile: PlayerProfile, now = Date.now()): {
  season: string;
  label: string;
  daysLeft: number;
  rank: number;
  tier: SeasonTopTier | null;
  matchesOk: boolean;
  claimedTier: string;
  canClaim: boolean;
} {
  const season = seasonKey(now);
  const rank = playerLocalRank(profile);
  const tier = tierForRank(rank);
  const matchesOk = (profile.stats?.gamesPlayed || 0) >= SEASON_TOP_MIN_MATCHES;
  const claimedTier = String((profile.seasonTopClaims || {})[season] || '');
  const canClaim = !!tier && matchesOk && !claimedTier;
  return { season, label: seasonLabel(now), daysLeft: seasonDaysLeft(now), rank, tier, matchesOk, claimedTier, canClaim };
}

export function claimSeasonTopReward(profile: PlayerProfile, now = Date.now()): { ok: boolean; reward?: number; tier?: SeasonTopTier; reason?: string } {
  const st = seasonRewardStatus(profile, now);
  if (!profile.seasonTopClaims) profile.seasonTopClaims = {};
  if (st.claimedTier) return { ok: false, reason: 'already' };
  if ((profile.stats?.gamesPlayed || 0) < SEASON_TOP_MIN_MATCHES) return { ok: false, reason: 'matches' };
  if (!st.tier) return { ok: false, reason: 'rank' };
  addChips(profile, st.tier.reward);
  profile.seasonTopClaims[st.season] = st.tier.id;
  return { ok: true, reward: st.tier.reward, tier: st.tier };
}

