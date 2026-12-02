import type { ChipInstance, GlobalLeaderboardEntry } from '../Types';

export type { GlobalLeaderboardEntry };

/**
 * Wire protocol between the CHIPS client and `server/index.mjs`.
 *
 * Transport: Server-Sent Events for server→client, `POST /api/cmd` for
 * client→server. Every event/command name is a plain string so it stays easy to
 * trace in devtools; the types below are the contract.
 */

/* ───────────────────────── server → client events ───────────────────────── */

export interface EvReady {
  t: 'ready';
  clientId: string;
  accountId: string;
  devMode: boolean;
}

export interface EvRooms {
  t: 'rooms';
  rooms: RoomSummary[];
}

export interface EvRoomJoined {
  t: 'room:joined';
  room: RoomState;
  youId: string;
}

export interface EvRoomState {
  t: 'room:state';
  room: RoomState;
}

export interface EvRoomKicked {
  t: 'room:kicked';
  roomId: string;
  reason?: string;
}

export interface EvMatchStart {
  t: 'match:start';
  roomId: string;
  match: OnlineMatchView;
}

export interface EvMatchSmash {
  t: 'match:smash';
  roomId: string;
  reports: SmashReport[];
  state: OnlineMatchView;
}

export interface EvMatchEnd {
  t: 'match:end';
  roomId: string;
  result: MatchResult;
}

export interface EvMatchSync {
  t: 'match:sync';
  roomId: string;
  match: OnlineMatchView;
  result: MatchResult | null;
}

export interface EvWalletGrant {
  t: 'wallet:grant';
  amount: number;
  reason: string;
  orderId?: string;
}

export interface EvHelloAck {
  t: 'hello:ack';
  profile: { id: string; name: string; photo: string | null; bitaId: string | null };
}

export interface FriendUser {
  accountId: string;
  name: string;
  tag?: string;
  online?: boolean;
}

export interface FriendRequest {
  id: string;
  from: FriendUser;
  to: FriendUser;
  createdAt: number;
}

export interface GiftPayload {
  coins?: number;
  chips?: Array<{ defId: string; count: number }>;
  message?: string;
}

export interface GiftItem {
  id: string;
  from: FriendUser;
  to: FriendUser;
  payload: GiftPayload;
  createdAt: number;
  status: 'pending' | 'claimed' | 'declined';
}

export interface TradePayload {
  giveCoins?: number;
  giveChips?: Array<{ defId: string; count: number }>;
  wantCoins?: number;
  wantChips?: Array<{ defId: string; count: number }>;
  message?: string;
}

export interface TradeItem {
  id: string;
  from: FriendUser;
  to: FriendUser;
  payload: TradePayload;
  createdAt: number;
  status: 'pending' | 'accepted' | 'declined' | 'cancelled';
}

export type MarketListingType = 'chip' | 'bita';
export interface MarketChipItem { defId: string; count: number }
export interface MarketBitaItem { bitaId: string; level: number }
export interface MarketListing {
  id: string;
  seller: FriendUser;
  buyer?: FriendUser | null;
  type: MarketListingType;
  item: MarketChipItem | MarketBitaItem;
  price: number;
  createdAt: number;
  soldAt?: number | null;
  status: 'active' | 'sold' | 'cancelled';
}

export interface EvFriendsState {
  t: 'friends:state';
  friends: FriendUser[];
  incoming: FriendRequest[];
  outgoing: FriendRequest[];
  online: string[];
  gifts?: GiftItem[]; // compat (combined)
  giftsIncoming: GiftItem[];
  giftsOutgoing: GiftItem[];
  tradesIncoming: TradeItem[];
  tradesOutgoing: TradeItem[];
}

export interface EvPresenceUpdate {
  t: 'presence:update';
  online: string[];
  offline?: string[];
}

export interface EvFriendEvent {
  t: 'friends:event';
  kind: 'request' | 'accepted' | 'declined' | 'removed' | 'cancelled';
  request?: FriendRequest;
  friend?: FriendUser;
  accountId?: string;
}

export interface EvGiftEvent {
  t: 'gift:event';
  kind: 'incoming' | 'claimed' | 'declined' | 'sent';
  gift: GiftItem;
}

export interface EvTradeEvent {
  t: 'trade:event';
  kind: 'incoming' | 'accepted' | 'declined' | 'cancelled';
  trade: TradeItem;
}

export interface EvMarketState {
  t: 'market:state';
  listings: MarketListing[];
  mySold?: MarketListing[];
}

export interface EvMarketEvent {
  t: 'market:event';
  kind: 'sold' | 'bought' | 'cancelled';
  listing: MarketListing;
}

export type ChatScope = 'global' | 'room' | 'dm';
export interface ChatMessage {
  id: string;
  scope: ChatScope;
  roomId: string | null;
  dmKey: string | null;
  from: FriendUser;
  to: FriendUser | null;
  text: string;
  createdAt: number;
}

export interface EvChatMessage {
  t: 'chat:message';
  msg: ChatMessage;
}

export interface EvError {
  t: 'error';
  message?: string;
  code?: string;
}

export type ServerEvent =
  | EvReady
  | EvRooms
  | EvRoomJoined
  | EvRoomState
  | EvRoomKicked
  | EvMatchStart
  | EvMatchSmash
  | EvMatchEnd
  | EvMatchSync
  | EvWalletGrant
  | EvHelloAck
  | EvFriendsState
  | EvPresenceUpdate
  | EvFriendEvent
  | EvGiftEvent
  | EvTradeEvent
  | EvMarketState
  | EvMarketEvent
  | EvChatMessage
  | EvError;

/* ───────────────────────── domain shapes ───────────────────────── */

export type RoomStatus = 'waiting' | 'playing' | 'finished';

export interface RoomSummary {
  id: string;
  name: string;
  hostName: string;
  players: number;
  maxPlayers: number;
  stake: number;
  locked: boolean;
  status: RoomStatus;
}

export interface RoomPlayer {
  id: string;
  name: string;
  photo: string | null;
  bitaId: string | null;
  bitaLevel: number;
  isBot: boolean;
  isHost: boolean;
  connected: boolean;
}

export interface RoomState {
  id: string;
  name: string;
  hostId: string;
  stake: number;
  maxPlayers: number;
  isPublic: boolean;
  locked: boolean;
  status: RoomStatus;
  players: RoomPlayer[];
}

export type TossFace = 'up' | 'down';
export interface TossState {
  winner: number | null;
  results: Array<TossFace | null>;
}

export interface OnlineMatchPlayer {
  id: string;
  name: string;
  photo: string | null;
  isBot: boolean;
  bitaId: string | null;
  bitaLevel: number;
  connected: boolean;
  count: number;
  collected?: ChipInstance[];
}

export interface OnlineMatchView {
  status: 'active' | 'finished';
  current: number;
  stake: number;
  turn: number;
  players: OnlineMatchPlayer[];
  stackCount: number;
  stack?: ChipInstance[];
  /** Opening toss state while deciding first player. */
  toss?: TossState | null;
}

export interface SmashReport {
  kind?: 'smash' | 'toss';
  playerIndex: number;
  flipped: ChipInstance[];
  flippedIndices: number[];
  bonus: ChipInstance | null;
  remaining: number;
  outcome: 'flipped' | 'none';
  flewOff?: number;
  toss?: TossFace;
}

export interface MatchResult {
  summary: Array<{
    id: string;
    name: string;
    won: number;
    anted: number;
    byRarity: Record<string, number>;
  }>;
  ranking: Array<{ i: number; won: number }>;
  winners: number[];
  stake: number;
  turns: number;
}

export interface ChipPack {
  id: string;
  title: string;
  chips: number;
  stars: number;
  emoji: string;
  bonus?: number;
}

export interface ServerConfig {
  devMode: boolean;
  botUsername: string;
  webappUrl: string;
  packages: ChipPack[];
  limits: { minPlayers: number; maxPlayers: number; maxStake: number };
}

/** The server's global leaderboard, as returned by `GET /api/leaderboard`. */
export interface LeaderboardResponse {
  entries: GlobalLeaderboardEntry[];
  /** True when the table is served from a live server. */
  online: boolean;
}

export interface FriendsSnapshot {
  friends: FriendUser[];
  incoming: FriendRequest[];
  outgoing: FriendRequest[];
  online: string[];
  gifts?: GiftItem[]; // compat (combined)
  giftsIncoming: GiftItem[];
  giftsOutgoing: GiftItem[];
  tradesIncoming: TradeItem[];
  tradesOutgoing: TradeItem[];
}

/* ───────────────────────── create-room payload ───────────────────────── */

export interface CreateRoomCfg {
  name: string;
  stake: number;
  maxPlayers: number;
  isPublic: boolean;
  password?: string | null;
}

export interface UpdateRoomCfg {
  name?: string;
  stake?: number;
  maxPlayers?: number;
  isPublic?: boolean;
  password?: string | null;
}

/* ───────────────────────── error codes ───────────────────────── */

/** Human-readable (ru) messages for server error codes. */
export function errorText(code: string | undefined): string {
  switch (code) {
    case 'not_found':
      return 'Не найдено';
    case 'in_progress':
      return 'Игра уже идёт';
    case 'finished':
      return 'Игра завершена';
    case 'full':
      return 'Стол заполнен';
    case 'bad_password':
      return 'Неверный пароль';
    case 'need_players':
      return 'Нужно минимум 2 игрока';
    case 'not_host':
      return 'Только хозяин стола';
    case 'no_stream':
      return 'Нет связи с сервером';
    case 'no_target':
      return 'Игрок не найден';
    case 'cannot_kick_host':
      return 'Нельзя выгнать хозяина';
    case 'not_member':
      return 'Вы не за столом';
    case 'not_active':
      return 'Матч не активен';
    case 'not_your_turn':
      return 'Сейчас не ваш ход';
    case 'unknown_package':
      return 'Товар не найден';
    case 'already_friends':
      return 'Уже в друзьях';
    case 'already_requested':
      return 'Заявка уже отправлена';
    case 'request_not_found':
      return 'Заявка не найдена';
    case 'self_action':
      return 'Нельзя выполнить действие с собой';
    case 'not_friends':
      return 'Вы не друзья';
    case 'gift_not_found':
      return 'Подарок не найден';
    case 'trade_not_found':
      return 'Обмен не найден';
    case 'invalid_gift':
      return 'Некорректный подарок';
    case 'invalid_trade':
      return 'Некорректный обмен';
    case 'invalid_listing':
      return 'Некорректное объявление';
    case 'invalid_price':
      return 'Некорректная цена';
    case 'cannot_buy_own':
      return 'Нельзя купить своё объявление';
    case 'not_seller':
      return 'Вы не продавец';
    case 'listing_not_found':
      return 'Объявление не найдено';
    case 'empty_message':
      return 'Сообщение пустое';
    case 'invalid_scope':
      return 'Некорректный чат';
    case 'invalid_room':
      return 'Комната не найдена';
    case 'invalid_target':
      return 'Некорректный получатель';
    case 'not_in_room':
      return 'Вы не в этой комнате';
    case 'chat_target_not_found':
      return 'Пользователь для чата не найден';
    case 'account_not_found':
      return 'Аккаунт не найден';
    default:
      return 'Ошибка сервера';
  }
}
