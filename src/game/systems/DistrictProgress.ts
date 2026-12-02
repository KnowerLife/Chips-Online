/**
 * Local district/campaign progress storage.
 * Kept separate from profile to avoid save schema migrations.
 */

import { DISTRICT_LEVELS, type DistrictLevel } from '../data/District';

export const DISTRICT_PROGRESS_KEY = 'chips:district_v1';

export interface DistrictProgressState {
  /** best stars per level (0..3) */
  stars: Record<number, number>;
  /** completed (won) levels */
  wins: Record<number, boolean>;
}

function empty(): DistrictProgressState {
  return { stars: {}, wins: {} };
}

function canUseStorage(): boolean {
  try { return typeof localStorage !== 'undefined'; } catch { return false; }
}

function clampStars(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(3, Math.floor(n)));
}

export function loadDistrictProgress(): DistrictProgressState {
  if (!canUseStorage()) return empty();
  try {
    const raw = localStorage.getItem(DISTRICT_PROGRESS_KEY);
    if (!raw) return empty();
    const parsed = JSON.parse(raw) as Partial<DistrictProgressState> | null;
    const stars: Record<number, number> = {};
    const wins: Record<number, boolean> = {};
    const ssrc = parsed?.stars && typeof parsed.stars === 'object' ? parsed.stars : {};
    const wsrc = parsed?.wins && typeof parsed.wins === 'object' ? parsed.wins : {};
    for (const [k, v] of Object.entries(ssrc)) {
      const n = Number(k);
      if (!Number.isFinite(n) || n < 1) continue;
      const s = clampStars(Number(v));
      if (s > 0) stars[n] = s;
    }
    for (const [k, v] of Object.entries(wsrc)) {
      const n = Number(k);
      if (!Number.isFinite(n) || n < 1) continue;
      if (v) wins[n] = true;
    }
    return { stars, wins };
  } catch {
    return empty();
  }
}

export function saveDistrictProgress(state: DistrictProgressState): void {
  if (!canUseStorage()) return;
  try { localStorage.setItem(DISTRICT_PROGRESS_KEY, JSON.stringify(state)); } catch { /* ignore */ }
}

export function getDistrictStars(n: number, state = loadDistrictProgress()): number {
  return clampStars(state.stars[n] ?? 0);
}

export function isDistrictWon(n: number, state = loadDistrictProgress()): boolean {
  return !!state.wins[n] || getDistrictStars(n, state) > 0;
}

export function isDistrictUnlocked(n: number, state = loadDistrictProgress()): boolean {
  if (n <= 1) return true;
  return isDistrictWon(n - 1, state);
}

export function districtTotals(state = loadDistrictProgress()): { wins: number; total: number; stars: number; maxStars: number } {
  let wins = 0;
  let stars = 0;
  for (const lvl of DISTRICT_LEVELS) {
    if (isDistrictWon(lvl.n, state)) wins += 1;
    stars += getDistrictStars(lvl.n, state);
  }
  return { wins, total: DISTRICT_LEVELS.length, stars, maxStars: DISTRICT_LEVELS.length * 3 };
}

export function recordDistrictResult(n: number, won: boolean, stars: number): { state: DistrictProgressState; improved: boolean; prevStars: number; bestStars: number } {
  const state = loadDistrictProgress();
  const prevStars = getDistrictStars(n, state);
  const nextStars = won ? Math.max(1, clampStars(stars)) : 0;
  const bestStars = Math.max(prevStars, nextStars);
  if (won) state.wins[n] = true;
  if (bestStars > 0) state.stars[n] = bestStars;
  saveDistrictProgress(state);
  return { state, improved: bestStars > prevStars || (won && !state.wins[n]), prevStars, bestStars };
}

export function listDistrictLevels(state = loadDistrictProgress()): Array<{
  level: DistrictLevel;
  unlocked: boolean;
  won: boolean;
  stars: number;
}> {
  return DISTRICT_LEVELS.map((level) => ({
    level,
    unlocked: isDistrictUnlocked(level.n, state),
    won: isDistrictWon(level.n, state),
    stars: getDistrictStars(level.n, state),
  }));
}
