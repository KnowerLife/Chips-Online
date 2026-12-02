/**
 * Puzzle definitions extracted from the bundled SOTKI build assets
 * (`vendor/sotki-build-assets/puzzles-Dpl_pjxz.js`).
 *
 * Each puzzle describes one or more chip piles on the table:
 * - piles: [x, z, count] tuples
 * - stars thresholds: number of collected chips needed for 1/2/3 stars
 */

export interface PuzzleDef {
  n: number;
  title: string;
  seed: number;
  /** [x, z, count] */
  piles: [number, number, number][];
  /** star thresholds (chips collected), ascending */
  stars: [number, number, number];
}

export const PUZZLES: readonly PuzzleDef[] = [
  { n: 1, title: 'Хвостик', seed: 1001, piles: [[0, 0, 8], [5, 0, 2]], stars: [1, 3, 6] },
  { n: 2, title: 'Рядышком', seed: 1002, piles: [[0, 0, 6], [5, 0, 4]], stars: [1, 3, 5] },
  { n: 3, title: 'Близнецы', seed: 1003, piles: [[0, 0, 5], [-5, 0, 5]], stars: [1, 2, 4] },
  { n: 4, title: 'Три кучки', seed: 1004, piles: [[0, 0, 4], [5, 0, 3], [-5, 0, 3]], stars: [1, 3, 5] },
  { n: 5, title: 'Вдоль', seed: 1005, piles: [[0, 0, 4], [0, 5, 3], [0, -5, 3]], stars: [1, 2, 4] },
  { n: 6, title: 'Малышка в центре', seed: 1006, piles: [[0, 0, 2], [5, 0, 4], [-5, 0, 4]], stars: [1, 3, 5] },
  { n: 7, title: 'Крест', seed: 1007, piles: [[0, 0, 1], [5, 0, 3], [-5, 0, 3], [0, 5, 3]], stars: [1, 3, 4] },
  { n: 8, title: 'Наискосок', seed: 1008, piles: [[0, 0, 7], [4.6, 4.6, 3]], stars: [1, 2, 4] },
  { n: 9, title: 'Россыпь', seed: 1009, piles: [[0, 0, 3], [5, 3, 2], [-5, 3, 2], [0, -5, 3]], stars: [1, 3, 5] },
  { n: 10, title: 'Пять кучек', seed: 1010, piles: [[0, 0, 2], [5, 0, 2], [-5, 0, 2], [0, 5, 2], [0, -5, 2]], stars: [1, 3, 5] },
] as const;

export function getPuzzle(n: number): PuzzleDef | undefined {
  return PUZZLES[n - 1];
}

export function starsForResult(puzzle: PuzzleDef, collected: number): number {
  return puzzle.stars.filter((s) => collected >= s).length;
}

export function pileAtIndex(piles: readonly [number, number, number][], stackIndex: number): { x: number; z: number; level: number } {
  let n = stackIndex;
  for (const [x, z, count] of piles) {
    if (n < count) return { x, z, level: n };
    n -= count;
  }
  throw new Error('В кучках меньше фишек, чем в стопке');
}

export function isPuzzleUnlocked(n: number, starsByPuzzle: Record<number, number> | number[]): boolean {
  if (n === 1) return true;
  const prev = Array.isArray(starsByPuzzle) ? (starsByPuzzle[n - 2] ?? 0) : (starsByPuzzle[n - 1] ?? 0);
  return prev > 0;
}
