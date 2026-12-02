import type { PlayerProfile } from '../Types';
import { SERIES, type SeriesDef } from '../data/Series';
import { CHIPS, getChip } from '../data/Chips';
import { addChip, removeChip } from './Economy';
import { syncSeries } from './Series';
import { questEvent } from './Quests';
import type { Rng } from '../Rng';

export const CHIP_CRAFT_DUP_COST = 3;

export interface ChipCraftOption {
  series: SeriesDef;
  missingDefIds: string[];
  owned: number;
  total: number;
}

export function totalDuplicateCopies(profile: PlayerProfile): number {
  let total = 0;
  for (const def of CHIPS) {
    const have = profile.inventory[def.id] ?? 0;
    if (have > 1) total += have - 1;
  }
  return total;
}

/** Spend `count` duplicate copies total (extras beyond 1), preferring lowest-value chips first. */
export function consumeDuplicateCopies(profile: PlayerProfile, count: number): number {
  let need = Math.max(0, Math.floor(count));
  if (need <= 0) return 0;
  const candidates = CHIPS
    .map((def) => ({ def, extra: Math.max(0, (profile.inventory[def.id] ?? 0) - 1) }))
    .filter((x) => x.extra > 0)
    .sort((a, b) => a.def.value - b.def.value || a.def.id.localeCompare(b.def.id));

  let removed = 0;
  for (const c of candidates) {
    if (need <= 0) break;
    const take = Math.min(need, c.extra);
    const did = removeChip(profile, c.def.id, take);
    removed += did;
    need -= did;
  }
  return removed;
}

export function chipCraftOptions(profile: PlayerProfile): ChipCraftOption[] {
  const options: ChipCraftOption[] = [];
  for (const series of SERIES) {
    const missingDefIds = series.chips
      .filter((c) => (profile.inventory[c.id] ?? 0) <= 0)
      .map((c) => c.id);
    if (missingDefIds.length === 0) continue;
    const owned = series.chips.length - missingDefIds.length;
    options.push({ series, missingDefIds, owned, total: series.chips.length });
  }
  return options.sort((a, b) => (a.total - a.owned) - (b.total - b.owned) || a.series.name.localeCompare(b.series.name));
}

export type ChipCraftResult =
  | { ok: true; defId: string; seriesId: string }
  | { ok: false; reason: 'no_duplicates' | 'complete' | 'unknown' };

/** Convert duplicate chips into one random missing chip from the selected series. */
export function craftMissingChip(profile: PlayerProfile, seriesId: string, rng: Rng): ChipCraftResult {
  const option = chipCraftOptions(profile).find((o) => o.series.id === seriesId);
  if (!option) {
    // series may be complete or unknown
    const series = SERIES.find((s) => s.id === seriesId);
    if (!series) return { ok: false, reason: 'unknown' };
    const missing = series.chips.some((c) => (profile.inventory[c.id] ?? 0) <= 0);
    return { ok: false, reason: missing ? 'unknown' : 'complete' };
  }
  if (totalDuplicateCopies(profile) < CHIP_CRAFT_DUP_COST) {
    return { ok: false, reason: 'no_duplicates' };
  }

  const removed = consumeDuplicateCopies(profile, CHIP_CRAFT_DUP_COST);
  if (removed < CHIP_CRAFT_DUP_COST) {
    // should not happen after check, but be safe
    return { ok: false, reason: 'no_duplicates' };
  }

  const defId = rng.pick(option.missingDefIds);
  getChip(defId); // validate
  addChip(profile, defId, 1);
  questEvent(profile, 'unique', 1);
  syncSeries(profile);
  return { ok: true, defId, seriesId };
}
