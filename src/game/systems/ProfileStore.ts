import { PROFILE_STORAGE_KEY, STARTING_BALANCE } from '../Constants';
import type { PlayerProfile } from '../Types';

/** Minimal storage interface so the store is testable under Node. */
export interface KVStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Profile schema version — bump when the shape changes and migrate below. */
export const PROFILE_VERSION = 2;

/** A fresh profile for a new player. */
export function createDefaultProfile(name = 'Игрок'): PlayerProfile {
  return {
    version: PROFILE_VERSION,
    name,
    createdAt: Date.now(),
    balance: STARTING_BALANCE,
    inventory: {},
    ownedBitas: [],
    bitaLevels: {},
    equippedBita: null,
    achievements: [],
    seriesClaimed: [],
    quests: { day: '', items: [] },
    loginCalendar: { index: 0, lastClaimDay: '', cycle: 0, cycleStartedDay: '', lastSeenDay: '' },
    lastWheelDay: '',
    bitaTraining: { day: '', completed: 0 },
    stats: {
      gamesPlayed: 0,
      gamesWon: 0,
      chipsWon: 0,
      chipsLost: 0,
      bitsCollected: 0,
      dailyStreak: 0,
      lastDaily: 0,
      winStreak: 0,
      bestWinStreak: 0,
    },
    leaderboard: [],
    friends: [],
    seasonTopClaims: {},
  };
}

/** Resolve a usable storage backend, or null when unavailable (SSR/tests). */
function resolveStorage(explicit?: KVStorage): KVStorage | null {
  if (explicit) return explicit;
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* access can throw in privacy modes */
  }
  return null;
}

/** Merge a loaded (possibly partial/older) profile with defaults. */
function reconcile(raw: Partial<PlayerProfile>): PlayerProfile {
  const base = createDefaultProfile();
  const quests = raw.quests && typeof raw.quests === 'object' ? raw.quests : base.quests;
  const lc = raw.loginCalendar && typeof raw.loginCalendar === 'object' ? raw.loginCalendar : base.loginCalendar;
  const bt = raw.bitaTraining && typeof raw.bitaTraining === 'object' ? raw.bitaTraining : base.bitaTraining;
  const lcIndexRaw = Number((lc as any).index);
  const lcIndex = Number.isFinite(lcIndexRaw) ? Math.max(0, Math.min(30, Math.floor(lcIndexRaw))) : 0;
  const lcCycleRaw = Number((lc as any).cycle);
  const btCompletedRaw = Number((bt as any).completed);
  const createdAtRaw = Number((raw as any).createdAt);
  return {
    ...base,
    ...raw,
    createdAt: Number.isFinite(createdAtRaw) && createdAtRaw > 0 ? Math.floor(createdAtRaw) : base.createdAt,
    lastWheelDay: typeof (raw as any).lastWheelDay === 'string' ? (raw as any).lastWheelDay : '',
    bitaTraining: {
      day: typeof (bt as any).day === 'string' ? (bt as any).day : '',
      completed: Number.isFinite(btCompletedRaw) ? Math.max(0, Math.floor(btCompletedRaw)) : 0,
    },
    stats: { ...base.stats, ...(raw.stats ?? {}) },
    inventory: { ...(raw.inventory ?? {}) },
    ownedBitas: [...(raw.ownedBitas ?? [])],
    bitaLevels: { ...(raw.bitaLevels ?? {}) },
    achievements: [...(raw.achievements ?? [])],
    seriesClaimed: [...(raw.seriesClaimed ?? [])],
    quests: {
      day: typeof quests.day === 'string' ? quests.day : '',
      items: Array.isArray(quests.items) ? quests.items.filter((q) => q && typeof q.id === 'string') : [],
    },
    loginCalendar: {
      index: lcIndex,
      lastClaimDay: typeof (lc as any).lastClaimDay === 'string' ? (lc as any).lastClaimDay : '',
      cycle: Number.isFinite(lcCycleRaw) ? Math.max(0, Math.floor(lcCycleRaw)) : 0,
      cycleStartedDay: typeof (lc as any).cycleStartedDay === 'string' ? (lc as any).cycleStartedDay : '',
      lastSeenDay: typeof (lc as any).lastSeenDay === 'string' ? (lc as any).lastSeenDay : '',
    },
    leaderboard: [...(raw.leaderboard ?? [])],
    friends: Array.isArray((raw as any).friends)
      ? (raw as any).friends
          .filter((f: any) => f && typeof f.name === 'string' && f.name.trim())
          .map((f: any) => {
            const name = String(f.name).trim().slice(0, 24);
            const addedAt = Number.isFinite(Number(f.addedAt)) ? Math.floor(Number(f.addedAt)) : Date.now();
            const accountId = typeof f.accountId === 'string' && f.accountId.trim() ? String(f.accountId).trim() : undefined;
            const status = (f.status === 'local' || f.status === 'friend' || f.status === 'outgoing' || f.status === 'incoming') ? f.status : undefined;
            const requestId = typeof f.requestId === 'string' && f.requestId.trim() ? String(f.requestId).trim() : undefined;
            return { name, addedAt, ...(accountId ? { accountId } : {}), ...(status ? { status } : {}), ...(requestId ? { requestId } : {}) };
          })
      : [],
    seasonTopClaims: (() => {
      const src = (raw as any).seasonTopClaims;
      if (!src || typeof src !== 'object' || Array.isArray(src)) return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(src)) {
        if (typeof k === 'string' && typeof v === 'string') out[k] = v;
      }
      return out;
    })(),
    version: PROFILE_VERSION,
  };
}

/** Load the profile, creating a default one when nothing is stored. */
export function loadProfile(storage?: KVStorage): PlayerProfile {
  const store = resolveStorage(storage);
  if (!store) return createDefaultProfile();
  try {
    const raw = store.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return createDefaultProfile();
    return reconcile(JSON.parse(raw) as Partial<PlayerProfile>);
  } catch {
    return createDefaultProfile();
  }
}

/** Persist the profile. Never throws. */
export function saveProfile(profile: PlayerProfile, storage?: KVStorage): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
  } catch {
    /* quota / private mode — ignore */
  }
}

/** Wipe the saved profile. */
export function resetProfile(storage?: KVStorage): PlayerProfile {
  const store = resolveStorage(storage);
  store?.removeItem(PROFILE_STORAGE_KEY);
  return createDefaultProfile();
}
