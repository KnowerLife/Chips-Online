/**
 * Puzzle progress stored separately from the player profile/save.
 *
 * Tracks best star count per puzzle (1..3). This avoids touching profile
 * schema/migrations while letting us add puzzle content progressively.
 */

import { PUZZLES, getPuzzle, type PuzzleDef } from '../data/Puzzles';

export const PUZZLE_PROGRESS_KEY = 'chips:puzzles_v1';

export interface PuzzleProgressState {
  /** puzzle number -> best stars (0..3) */
  stars: Record<number, number>;
}

function empty(): PuzzleProgressState {
  return { stars: {} };
}

function canUseStorage(): boolean {
  try {
    return typeof localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function clampStars(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(3, Math.floor(n)));
}

export function loadPuzzleProgress(): PuzzleProgressState {
  if (!canUseStorage()) return empty();
  try {
    const raw = localStorage.getItem(PUZZLE_PROGRESS_KEY);
    if (!raw) return empty();
    const parsed = JSON.parse(raw) as Partial<PuzzleProgressState> | null;
    const stars: Record<number, number> = {};
    const src = parsed?.stars && typeof parsed.stars === 'object' ? parsed.stars : {};
    for (const [k, v] of Object.entries(src)) {
      const n = Number(k);
      if (!Number.isFinite(n) || n < 1) continue;
      const s = clampStars(Number(v));
      if (s > 0) stars[n] = s;
    }
    return { stars };
  } catch {
    return empty();
  }
}

export function savePuzzleProgress(state: PuzzleProgressState): void {
  if (!canUseStorage()) return;
  try {
    localStorage.setItem(PUZZLE_PROGRESS_KEY, JSON.stringify({ stars: state.stars || {} }));
  } catch {
    /* ignore */
  }
}

export function getPuzzleStars(n: number, state = loadPuzzleProgress()): number {
  return clampStars(state.stars[n] ?? 0);
}

export function isPuzzleUnlocked(n: number, state = loadPuzzleProgress()): boolean {
  if (n <= 1) return true;
  return getPuzzleStars(n - 1, state) > 0;
}

export function recordPuzzleResult(n: number, stars: number): { state: PuzzleProgressState; improved: boolean; prev: number; best: number } {
  const state = loadPuzzleProgress();
  const prev = getPuzzleStars(n, state);
  const next = clampStars(stars);
  const best = Math.max(prev, next);
  if (best > 0) state.stars[n] = best;
  savePuzzleProgress(state);
  return { state, improved: best > prev, prev, best };
}

export function puzzleTotals(state = loadPuzzleProgress()): { earned: number; max: number; solved: number; total: number } {
  const total = PUZZLES.length;
  let earned = 0;
  let solved = 0;
  for (const p of PUZZLES) {
    const s = getPuzzleStars(p.n, state);
    earned += s;
    if (s > 0) solved += 1;
  }
  return { earned, max: total * 3, solved, total };
}

export function puzzleTotalChips(p: PuzzleDef): number {
  return p.piles.reduce((sum, [, , count]) => sum + count, 0);
}

export function listPuzzlesWithProgress(state = loadPuzzleProgress()): Array<{
  puzzle: PuzzleDef;
  bestStars: number;
  unlocked: boolean;
  totalChips: number;
}> {
  return PUZZLES.map((puzzle) => ({
    puzzle,
    bestStars: getPuzzleStars(puzzle.n, state),
    unlocked: isPuzzleUnlocked(puzzle.n, state),
    totalChips: puzzleTotalChips(puzzle),
  }));
}

export function firstUnlockedUnsolvedPuzzle(state = loadPuzzleProgress()): PuzzleDef | null {
  for (const item of listPuzzlesWithProgress(state)) {
    if (item.unlocked && item.bestStars < 3) return item.puzzle;
  }
  return getPuzzle(PUZZLES.length) ?? null;
}
