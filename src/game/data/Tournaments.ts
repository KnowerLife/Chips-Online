/**
 * Tournament schedule/data extracted from SOTKI reference data
 * (`vendor/sotki-new/friends`, openTournaments snapshot).
 *
 * This is a schedule/hub data source for CHIPS UI. Actual online bracket
 * participation depends on server-side tournament support.
 */

export type TournamentMode = 'bat' | 'throw';
export type TournamentTier = 'day' | 'evening' | 'main' | 'major' | 'event';

export interface TournamentPrize {
  coins?: number;
  packs?: number;
  discs?: string[];
}

export interface TournamentScheduleDef {
  slot: number;
  title: string;
  mode: TournamentMode;
  size: number;
  art: string;
  bots?: { minPlayers: number };
  recruitMs?: number;
  startsAt?: number | null;
  opensAt?: number | null;
  tier?: TournamentTier;
  trophy?: 'yard' | 'main' | 'week';
  fullFrom?: number;
  prizes?: Record<string, TournamentPrize>;
  schedule?: { opens: number; starts: number };
}

export interface OpenTournament extends TournamentScheduleDef {
  tournamentId: string | null;
  players: number;
  recruitUntil: number | null;
  joined: boolean;
}

// Seed schedule from reference snapshot (vendor/sotki-new/friends)
export const OPEN_TOURNAMENTS_SEED: readonly OpenTournament[] = [
  {
    slot: 1, title: 'Дворовый кубок', mode: 'bat', size: 4, art: 'yard-cup',
    bots: { minPlayers: 1 }, tournamentId: null, players: 0, recruitUntil: null, joined: false, opensAt: null,
  },
  {
    slot: 2, title: 'Блиц без биты', mode: 'throw', size: 4, art: 'no-bat-blitz',
    bots: { minPlayers: 1 }, tournamentId: null, players: 0, recruitUntil: null, joined: false, opensAt: null,
  },
  {
    slot: 3, title: 'Большой двор', mode: 'bat', size: 8, art: 'big-yard',
    bots: { minPlayers: 1 }, tournamentId: null, players: 0, recruitUntil: null, joined: false, opensAt: null,
  },
  {
    slot: 4, title: 'Быстрый кубок', mode: 'bat', size: 4, art: 'quick-cup',
    bots: { minPlayers: 1 }, recruitMs: 120000, tournamentId: null, players: 0, recruitUntil: null, joined: false, opensAt: null,
  },
  {
    slot: 116, title: 'Полуденный блиц', mode: 'throw', size: 8, art: 'noon-blitz',
    bots: { minPlayers: 1 }, startsAt: 1795093200000, tier: 'day', trophy: 'yard', fullFrom: 2,
    prizes: { '1': { coins: 300, packs: 1 }, '2': { coins: 100 } },
    schedule: { opens: 15, starts: 16 }, tournamentId: null, players: 0, recruitUntil: null, joined: false, opensAt: 1795089600000,
  },
  {
    slot: 118, title: 'Гаражный кубок', mode: 'bat', size: 8, art: 'garage-cup',
    bots: { minPlayers: 1 }, startsAt: 1795100400000, tier: 'day', trophy: 'yard', fullFrom: 2,
    prizes: { '1': { coins: 300, packs: 1 }, '2': { coins: 100 } },
    schedule: { opens: 17, starts: 18 }, tournamentId: null, players: 0, recruitUntil: null, joined: false, opensAt: 1795096800000,
  },
  {
    slot: 120, title: 'Кубок фонарей', mode: 'bat', size: 8, art: 'lantern-cup',
    bots: { minPlayers: 1 }, startsAt: 1795107600000, tier: 'evening', trophy: 'yard', fullFrom: 3,
    prizes: { '1': { coins: 400, discs: ['robots-chronos'] }, '2': { coins: 150, packs: 1 } },
    schedule: { opens: 19, starts: 20 }, tournamentId: null, players: 0, recruitUntil: null, joined: false, opensAt: 1795104000000,
  },
  {
    slot: 121, title: 'Кубок района', mode: 'bat', size: 16, art: 'district-cup',
    bots: { minPlayers: 1 }, startsAt: 1795111200000, tier: 'main', trophy: 'main', fullFrom: 4,
    prizes: { '1': { coins: 1000, discs: ['ninety-mobile'] }, '2': { coins: 300, packs: 1 }, '3': { coins: 100 } },
    schedule: { opens: 20, starts: 21 }, tournamentId: null, players: 0, recruitUntil: null, joined: false, opensAt: 1795107600000,
  },
  {
    slot: 122, title: 'Вечерний кубок', mode: 'bat', size: 8, art: 'evening-cup',
    bots: { minPlayers: 1 }, startsAt: 1795114800000, tier: 'evening', trophy: 'yard', fullFrom: 3,
    prizes: { '1': { coins: 500, packs: 2 }, '2': { coins: 150, packs: 1 } },
    schedule: { opens: 21, starts: 22 }, tournamentId: null, players: 0, recruitUntil: null, joined: false, opensAt: 1795111200000,
  },
  {
    slot: 112, title: 'Кубок песочницы', mode: 'throw', size: 8, art: 'sandbox-cup',
    bots: { minPlayers: 1 }, startsAt: 1795165200000, tier: 'day', trophy: 'yard', fullFrom: 2,
    prizes: { '1': { coins: 300, packs: 1 }, '2': { coins: 100 } },
    schedule: { opens: 11, starts: 12 }, tournamentId: null, players: 0, recruitUntil: null, joined: false, opensAt: 1795161600000,
  },
  {
    slot: 114, title: 'Дневной кубок', mode: 'bat', size: 8, art: 'day-cup',
    bots: { minPlayers: 1 }, startsAt: 1795172400000, tier: 'day', trophy: 'yard', fullFrom: 2,
    prizes: { '1': { coins: 300, packs: 1 }, '2': { coins: 100 } },
    schedule: { opens: 13, starts: 14 }, tournamentId: null, players: 0, recruitUntil: null, joined: false, opensAt: 1795168800000,
  },
] as const;

export function tournamentModeLabel(mode: TournamentMode): string {
  return mode === 'throw' ? 'Без биты' : 'С битой';
}

export function tournamentTierLabel(tier?: TournamentTier): string {
  switch (tier) {
    case 'day': return 'Дневной';
    case 'evening': return 'Вечерний';
    case 'main': return 'Главный';
    case 'major': return 'Кубок недели';
    case 'event': return 'Событие';
    default: return '';
  }
}

export function formatTournamentPrize(p?: Record<string, TournamentPrize>): string {
  if (!p) return 'Призы уточняются';
  const parts: string[] = [];
  const p1 = p['1'];
  if (p1) {
    const bits: string[] = [];
    if (p1.coins) bits.push(`${p1.coins} 🪙`);
    if (p1.packs) bits.push(`${p1.packs} пак`);
    if (p1.discs?.length) bits.push(`диск: ${p1.discs.join(', ')}`);
    if (bits.length) parts.push(`1-е: ${bits.join(' · ')}`);
  }
  const p2 = p['2'];
  if (p2) {
    const bits: string[] = [];
    if (p2.coins) bits.push(`${p2.coins} 🪙`);
    if (p2.packs) bits.push(`${p2.packs} пак`);
    if (p2.discs?.length) bits.push(`диск: ${p2.discs.join(', ')}`);
    if (bits.length) parts.push(`2-е: ${bits.join(' · ')}`);
  }
  const p3 = p['3'];
  if (p3?.coins) parts.push(`3-е: ${p3.coins} 🪙`);
  return parts.join(' · ') || 'Призы уточняются';
}

export function formatTournamentSchedule(t: OpenTournament): string {
  if (t.opensAt || t.startsAt || t.schedule) {
    const o = t.schedule?.opens;
    const s = t.schedule?.starts;
    if (o != null && s != null) return `Набор ${String(o).padStart(2, '0')}:00 · старт ${String(s).padStart(2, '0')}:00 (МСК)`;
    if (t.opensAt) return `Открытие: ${new Date(t.opensAt).toLocaleString('ru-RU')}`;
  }
  return t.recruitMs ? 'Быстрый набор после старта' : 'Открытый набор';
}
