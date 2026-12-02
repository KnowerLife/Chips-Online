/**
 * Shared domain types for CHIPS.
 *
 * These are engine-agnostic: the pure simulation in `src/game/systems/*` never
 * imports Phaser, which keeps it unit-testable (see coding standards).
 */

/** Rarity ladder for collectible chips. */
export type Rarity = 'common' | 'rare' | 'epic' | 'legendary';

/** A collectible chip definition (a "сотка"/"кэпс"). */
export interface ChipDef {
  /** Stable id used in inventories and saves. */
  id: string;
  /** Display name (ru). */
  name: string;
  /** Collector series, e.g. "Chupa Caps", "Mortal Kombat". */
  series: string;
  rarity: Rarity;
  /** Face background colour (0xRRGGBB). */
  faceColor: number;
  /** Symbol/glyph drawn on the face (emoji or letter). */
  face: string;
  /**
   * Resistance to flipping — heavier/thicker chips flip less. Baseline 1.0.
   * Feeds `SMASH.WEIGHT_PENALTY` in the flip formula.
   */
  weight: number;
  /** Collector value used for trading/forging/economy. */
  value: number;
}

/** A "бита" (slammer) — the heavy tool used to smash the stack. */
export interface BitaDef {
  id: string;
  name: string;
  /** Face glyph. */
  face: string;
  rarity: Rarity;
  /** Market price in ordinary chips. */
  price: number;
  /** Added to flip chance via `SMASH.POWER_TO_FLIP`. */
  power: number;
  /** Extra chance per smash to knock out a rare/unique chip into the collection. */
  rareChance: number;
  /** Face colour for rendering. */
  color: number;
}

/** A concrete chip sitting in a stack or a collection. */
export interface ChipInstance {
  /** Reference to a `ChipDef.id`. */
  defId: string;
  /** true = face up (перевёрнута, "выбита"); false = рубашкой вверх. */
  faceUp: boolean;
  /**
   * Accumulated "удача" while this chip remains in the stack.
   * In asset mechanics: each throw after which the chip stayed in the stack
   * increases its luck/chance on future throws.
   */
  luck?: number;
}

export type MatchStatus = 'active' | 'finished';

export type SmashOutcome = 'flipped' | 'none';
export type TossFace = 'up' | 'down';

/** Opening toss (разыгрыш первого хода) — hit a separate chip to decide who goes first. */
export interface TossState {
  /** Winner seat index once decided, else null while tossing/rethrowing. */
  winner: number | null;
  /** Toss result per player for the current toss round. */
  results: Array<TossFace | null>;
}

/** Per-action record, useful for the battle log, replays and UI. */
export interface SmashReport {
  /** 'smash' for normal stack play, 'toss' for opening toss on a separate chip. */
  kind?: 'smash' | 'toss';
  playerIndex: 0 | 1;
  /** Chips that flipped face-up this smash (collected by the smasher). Empty for toss. */
  flipped: ChipInstance[];
  /** Stack indices that flipped — lets the renderer animate the right chips. Empty for toss. */
  flippedIndices: number[];
  /** Bonus chip routed to the collection (not the pot), if any. */
  bonus: ChipInstance | null;
  /** Chips still face-down after the action. */
  remaining: number;
  outcome: SmashOutcome;
  /** How many chips flew off the table/field on an overpowered hit and returned to the stack. */
  flewOff?: number;
  /** Toss result when kind === 'toss'. */
  toss?: TossFace;
}

/** Legacy move kind kept for compatibility in old UI/protocol code paths. */
export type MoveKind = 'normal';

export interface PlayerState {
  index: 0 | 1;
  name: string;
  isAI: boolean;
  /** Bita id used this match (null = bare hand / throw mode). */
  bitaId: string | null;
  /** Bita upgrade level (1…5) — carries the forge bonus into a match. */
  bitaLevel: number;
  /** Chips won during this match. */
  collected: ChipInstance[];
  /** Total chips anted at match start. */
  anted: number;
}

/** Everything needed to render and drive a match. */
export interface MatchState {
  status: MatchStatus;
  players: [PlayerState, PlayerState];
  /** The pot: chips face-down (рубашкой вверх). */
  stack: ChipInstance[];
  current: 0 | 1;
  /** How many chips each player anted. */
  stake: number;
  turn: number;
  log: SmashReport[];
  /** Opening toss state (separate chip) while deciding first player. */
  toss?: TossState | null;
}

/** Persisted player profile. */
export interface PlayerProfile {
  version: number;
  name: string;
  /** Epoch ms when this local profile was created. */
  createdAt: number;
  balance: number;
  /** defId -> count of owned chips. */
  inventory: Record<string, number>;
  /** Bita ids owned. */
  ownedBitas: string[];
  /** bitaId -> forge level (1…5). Missing = 1. */
  bitaLevels: Record<string, number>;
  /** Currently equipped bita id, or null. */
  equippedBita: string | null;
  achievements: string[];
  /** Series ids whose completion reward was already paid. */
  seriesClaimed: string[];
  /** Today's daily quests (rolled on first use of the day). */
  quests: QuestsState;
  /** 30-day login gift calendar progress (misses do not reset progress). */
  loginCalendar: LoginCalendarState;
  /** Local YYYY-MM-DD of the last free daily wheel spin (once per day). */
  lastWheelDay: string;
  /** Daily "Бита (тренировка)" attempts (rewarded attempts per day). */
  bitaTraining: BitaTrainingState;
  stats: PlayerStats;
  /** Persisted local leaderboard (best results). */
  leaderboard: LeaderboardEntry[];
  /** Friends added by the player (local). */
  friends: FriendEntry[];
  /** Season top-reward claims by season key (YYYY-MM) -> tier id. */
  seasonTopClaims: Record<string, string>;
}

/** Daily "Бита (тренировка)" state. */
export interface BitaTrainingState {
  /** Local YYYY-MM-DD day key. */
  day: string;
  /** Rewarded attempts consumed today (draws do not consume). */
  completed: number;
}

/** 30-day login gift calendar state. */
export interface LoginCalendarState {
  /** Number of rewards claimed in the current 30-day cycle (0..30). */
  index: number;
  /** Local YYYY-MM-DD date of the last claim, or '' if never claimed. */
  lastClaimDay: string;
  /** Number of fully completed 30-day cycles. */
  cycle: number;
  /** Local YYYY-MM-DD when the current cycle started (for 45-day expiry). */
  cycleStartedDay: string;
  /** Local YYYY-MM-DD of the last day the player was seen/opened the calendar. */
  lastSeenDay: string;
}

/** One daily quest of the three offered each day. */
export interface QuestProgress {
  /** `QuestDef.id`. */
  id: string;
  progress: number;
  /** Reward already collected. */
  claimed: boolean;
}

/** Daily quest slate. `day` is a local `YYYY-MM-DD` key. */
export interface QuestsState {
  day: string;
  items: QuestProgress[];
}

export interface PlayerStats {
  gamesPlayed: number;
  gamesWon: number;
  chipsWon: number;
  chipsLost: number;
  bitsCollected: number;
  dailyStreak: number;
  /** Epoch ms of the last daily claim. */
  lastDaily: number;
  winStreak: number;
  bestWinStreak: number;
}

export interface LeaderboardEntry {
  name: string;
  chips: number;
  at: number;
}

/** Local friend entry (by display name, optionally linked to online account). */
export interface FriendEntry {
  name: string;
  addedAt: number;
  /** Online account id (tg:* or web:*) when known/linked. */
  accountId?: string;
  /** Local relationship state: local-only or linked/accepted. */
  status?: 'local' | 'friend' | 'outgoing' | 'incoming';
  requestId?: string;
}

/** Global leaderboard row (server-side, per account). */
export interface GlobalLeaderboardEntry {
  id: string;
  name: string;
  /** Unique chips collected — the primary metric. */
  chips: number;
  /** Match wins. */
  wins: number;
  at: number;
}
