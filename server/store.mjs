/**
 * Tiny JSON-file store for accounts, chip balances, pending grants and orders.
 *
 * Deliberately dependency-free (no DB) — good enough for a hobby Mini App and
 * trivially deployable to a free PaaS. Set `DATA_DIR` to a mounted volume to
 * persist across restarts (Amvera: mount a persistent volume at /data).
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DATA_DIR = process.env.DATA_DIR || path.resolve(process.cwd(), 'server', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

let db = { accounts: {}, orders: {}, scores: {}, friendRequests: {}, friendships: [], gifts: {}, trades: {}, marketListings: {}, chatMessages: [] };
let dirty = false;
let flushTimer = null;

function load() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(DB_FILE)) {
      db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      db.accounts ||= {};
      db.orders ||= {};
      db.scores ||= {};
      db.friendRequests ||= {};
      db.friendships ||= [];
      db.gifts ||= {};
      db.trades ||= {};
      db.marketListings ||= {};
      db.chatMessages ||= [];
    }
  } catch (err) {
    console.warn('[store] failed to load db, starting empty:', err.message);
  }
}

function flush() {
  if (!dirty) return;
  dirty = false;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${DB_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, DB_FILE);
  } catch (err) {
    console.warn('[store] failed to persist db:', err.message);
  }
}

function markDirty() {
  dirty = true;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flush();
  }, 500);
  if (flushTimer.unref) flushTimer.unref();
}

load();

const CHAT_TTL_MS = 24 * 60 * 60 * 1000;

function pruneChatMessages(now = nowTs()) {
  const cutoff = now - CHAT_TTL_MS;
  const before = Array.isArray(db.chatMessages) ? db.chatMessages.length : 0;
  if (!Array.isArray(db.chatMessages)) db.chatMessages = [];
  db.chatMessages = db.chatMessages.filter((m) => m && Number(m.createdAt) >= cutoff);
  if (db.chatMessages.length !== before) markDirty();
  return db.chatMessages.length;
}

pruneChatMessages();
const chatPruneTimer = setInterval(() => { try { pruneChatMessages(); } catch {} }, 10 * 60 * 1000);
if (chatPruneTimer.unref) chatPruneTimer.unref();

function defaultPrivacy() {
  return { inventory: 'friends', personal: 'private', stats: 'friends' };
}
function normalizePrivacy(p) {
  const d = defaultPrivacy();
  if (!p || typeof p !== 'object') return d;
  const ok = (v) => (v === 'public' || v === 'friends' || v === 'private');
  return {
    inventory: ok(p.inventory) ? p.inventory : d.inventory,
    personal: ok(p.personal) ? p.personal : d.personal,
    stats: ok(p.stats) ? p.stats : d.stats,
  };
}
function normalizeAccount(acc) {
  if (!acc) return acc;
  acc.privacy = normalizePrivacy(acc.privacy);
  if (!acc.sharedProfile || typeof acc.sharedProfile !== 'object') acc.sharedProfile = null;
  return acc;
}

export function ensureAccount(id, name) {
  const key = String(id);
  if (!db.accounts[key]) {
    db.accounts[key] = {
      id: key,
      name: name || 'Игрок',
      chips: 0,
      pending: 0,
      purchases: [],
      createdAt: Date.now(),
      privacy: defaultPrivacy(),
      sharedProfile: null,
      profileUpdatedAt: 0,
    };
    markDirty();
  } else {
    const acc = db.accounts[key];
    if (name && acc.name !== name) {
      acc.name = name;
      markDirty();
    }
    const before = JSON.stringify(acc.privacy || null);
    acc.privacy = normalizePrivacy(acc.privacy);
    if (acc.sharedProfile === undefined) acc.sharedProfile = null;
    if (acc.profileUpdatedAt === undefined) acc.profileUpdatedAt = 0;
    if (before !== JSON.stringify(acc.privacy)) markDirty();
  }
  // keep score name in sync if exists
  if (db.scores[key] && name && db.scores[key].name !== name) {
    db.scores[key].name = name;
    markDirty();
  }
  return db.accounts[key];
}

export function getAccount(id) {
  const acc = db.accounts[String(id)] || null;
  return acc ? normalizeAccount(acc) : null;
}

export function findAccountByName(name) {
  const n = String(name || '').trim().toLowerCase();
  if (!n) return null;
  // prefer exact match in accounts, then scores
  const acc = Object.values(db.accounts).find((a) => String(a.name || '').trim().toLowerCase() === n);
  if (acc) return acc;
  const sc = Object.values(db.scores).find((s) => String(s.name || '').trim().toLowerCase() === n);
  if (sc) return db.accounts[sc.id] || { id: sc.id, name: sc.name };
  return null;
}

export function findAccount(query) {
  const q = String(query || '').trim();
  if (!q) return null;
  const qNorm = q.replace(/^#/, '').trim();
  // exact accountId
  const byId = getAccount(qNorm) || getAccount(q);
  if (byId) return byId;
  // by tag (stable short id)
  const qTag = qNorm.toUpperCase();
  const byTag = Object.values(db.accounts).find((a) => a && accountTag(a.id) === qTag);
  if (byTag) return byTag;
  // by tag from scores-only account ids
  const byTagScore = Object.values(db.scores).find((s) => s && accountTag(s.id) === qTag);
  if (byTagScore) return db.accounts[byTagScore.id] || { id: byTagScore.id, name: byTagScore.name };
  // by name
  return findAccountByName(q);
}

/** Credit chips immediately. */
export function addChips(id, amount, meta) {
  const acc = ensureAccount(id);
  acc.chips += Math.floor(amount);
  if (meta) acc.purchases.push({ ...meta, at: Date.now() });
  markDirty();
  return acc;
}

/** Record chips that could not be delivered (recipient offline). */
export function addPending(id, amount, meta) {
  const acc = ensureAccount(id);
  acc.pending += Math.floor(amount);
  if (meta) acc.purchases.push({ ...meta, at: Date.now(), pending: true });
  markDirty();
  return acc;
}

/** Take everything pending (called when a client connects). */
export function drainPending(id) {
  const acc = getAccount(id);
  if (!acc || !acc.pending) return 0;
  const amount = acc.pending;
  acc.pending = 0;
  markDirty();
  return amount;
}

export function createOrder(order) {
  db.orders[order.id] = { ...order, status: 'pending', createdAt: Date.now() };
  markDirty();
  return db.orders[order.id];
}

export function getOrder(id) {
  return db.orders[String(id)] || null;
}

export function completeOrder(id) {
  const o = db.orders[String(id)];
  if (!o) return null;
  o.status = 'paid';
  o.paidAt = Date.now();
  markDirty();
  return o;
}

/** Force a synchronous write (used on shutdown). */
export function flushNow() {
  flush();
}

/* ───────────────────────── global leaderboard ───────────────────────── */

function clampScore(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(n, 1_000_000);
}

/**
 * Publish the best score of an account. Only the better of the stored/new
 * value is kept, so replaying an old match cannot lower a player's rank.
 */
export function submitScore(accountId, name, chips, wins) {
  const id = String(accountId);
  const score = db.scores[id] || {
    id,
    name: name || 'Игрок',
    chips: 0,
    wins: 0,
    at: 0,
  };
  if (name && name !== score.name) score.name = name;
  score.chips = Math.max(score.chips, clampScore(chips));
  score.wins = Math.max(score.wins, clampScore(wins));
  score.at = Date.now();
  db.scores[id] = score;
  ensureAccount(id, name);
  markDirty();
  return score;
}

export function getLeaderboard(limit = 20) {
  return Object.values(db.scores)
    .sort((a, b) => b.chips - a.chips || b.wins - a.wins || a.at - b.at)
    .slice(0, Math.max(1, Math.floor(limit) || 20));
}

/* ───────────────────────── friends / presence helpers ───────────────────────── */

function normId(id) { return String(id || '').trim(); }
function pairKey(a, b) { const x = normId(a), y = normId(b); return x < y ? `${x}|${y}` : `${y}|${x}`; }
function nowTs() { return Date.now(); }
function rid(prefix) { return `${prefix}_${crypto.randomUUID ? crypto.randomUUID() : (Date.now().toString(36) + Math.random().toString(36).slice(2, 10))}`; }

export function accountTag(id) {
  const raw = normId(id);
  if (!raw) return '';
  // Stable short public identifier (8 hex chars) derived from accountId.
  return crypto.createHash('sha1').update(raw).digest('hex').slice(0, 8).toUpperCase();
}

export function accountPublic(id, fallbackName) {
  const a = getAccount(id);
  const s = db.scores[normId(id)];
  const accountId = normId(id);
  return {
    accountId,
    name: (a && a.name) || (s && s.name) || fallbackName || 'Игрок',
    tag: accountTag(accountId),
  };
}

export function areFriends(a, b) {
  const k = pairKey(a, b);
  return db.friendships.includes(k);
}

export function addFriendship(a, b) {
  const k = pairKey(a, b);
  if (!db.friendships.includes(k)) db.friendships.push(k);
  markDirty();
}

export function removeFriendship(a, b) {
  const k = pairKey(a, b);
  const before = db.friendships.length;
  db.friendships = db.friendships.filter((x) => x !== k);
  if (db.friendships.length !== before) markDirty();
  return before !== db.friendships.length;
}

export function listFriends(accountId) {
  const id = normId(accountId);
  const out = [];
  for (const k of db.friendships) {
    const [a, b] = String(k).split('|');
    if (a === id) out.push(accountPublic(b));
    else if (b === id) out.push(accountPublic(a));
  }
  out.sort((x, y) => x.name.localeCompare(y.name, 'ru'));
  return out;
}

export function findPendingRequest(from, to) {
  const f = normId(from), t = normId(to);
  return Object.values(db.friendRequests).find((r) => r && r.status === 'pending' && normId(r.from) === f && normId(r.to) === t) || null;
}

export function createFriendRequest(fromId, toId, fromName, toName) {
  const from = normId(fromId), to = normId(toId);
  if (!from || !to || from === to) return { error: 'invalid' };
  if (areFriends(from, to)) return { error: 'already_friends' };
  if (findPendingRequest(from, to)) return { error: 'already_requested' };
  const reverse = findPendingRequest(to, from);
  if (reverse) {
    // auto-accept mutual request
    reverse.status = 'accepted';
    reverse.respondedAt = nowTs();
    addFriendship(from, to);
    markDirty();
    return { ok: true, request: reverse, autoAccepted: true };
  }
  const req = {
    id: rid('fr'),
    from,
    to,
    fromName: fromName || accountPublic(from).name,
    toName: toName || accountPublic(to).name,
    createdAt: nowTs(),
    status: 'pending',
  };
  db.friendRequests[req.id] = req;
  markDirty();
  return { ok: true, request: req };
}

export function respondFriendRequest(accountId, requestId, accept) {
  const r = db.friendRequests[String(requestId)];
  if (!r || r.status !== 'pending') return { error: 'request_not_found' };
  if (normId(r.to) !== normId(accountId)) return { error: 'request_not_found' };
  r.status = accept ? 'accepted' : 'declined';
  r.respondedAt = nowTs();
  if (accept) addFriendship(r.from, r.to);
  markDirty();
  return { ok: true, request: r };
}

export function cancelFriendRequest(accountId, requestId) {
  const r = db.friendRequests[String(requestId)];
  if (!r || r.status !== 'pending') return { error: 'request_not_found' };
  if (normId(r.from) !== normId(accountId)) return { error: 'request_not_found' };
  r.status = 'cancelled';
  r.respondedAt = nowTs();
  markDirty();
  return { ok: true, request: r };
}

export function listFriendRequests(accountId) {
  const id = normId(accountId);
  const incoming = [];
  const outgoing = [];
  for (const r of Object.values(db.friendRequests)) {
    if (!r || r.status !== 'pending') continue;
    const item = {
      id: r.id,
      from: accountPublic(r.from, r.fromName),
      to: accountPublic(r.to, r.toName),
      createdAt: r.createdAt,
    };
    if (normId(r.to) === id) incoming.push(item);
    else if (normId(r.from) === id) outgoing.push(item);
  }
  incoming.sort((a, b) => b.createdAt - a.createdAt);
  outgoing.sort((a, b) => b.createdAt - a.createdAt);
  return { incoming, outgoing };
}

/* ───────────────────────── gifts ───────────────────────── */

function sanitizeChipItems(items) {
  if (!Array.isArray(items)) return [];
  const out = [];
  for (const it of items) {
    const defId = String(it && it.defId || '').trim().slice(0, 64);
    const count = Math.max(1, Math.min(50, Math.floor(Number(it && it.count) || 0)));
    if (defId && count > 0) out.push({ defId, count });
  }
  return out.slice(0, 20);
}

function sanitizeGiftPayload(payload) {
  const coins = Math.max(0, Math.min(100000, Math.floor(Number(payload && payload.coins) || 0)));
  const chips = sanitizeChipItems(payload && payload.chips);
  const message = String((payload && payload.message) || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 120);
  if (coins <= 0 && chips.length === 0) return null;
  const out = {};
  if (coins > 0) out.coins = coins;
  if (chips.length) out.chips = chips;
  if (message) out.message = message;
  return out;
}

export function createGift(fromId, toId, fromName, toName, payload) {
  const from = normId(fromId), to = normId(toId);
  if (!from || !to || from === to) return { error: 'invalid' };
  if (!areFriends(from, to)) return { error: 'not_friends' };
  const clean = sanitizeGiftPayload(payload);
  if (!clean) return { error: 'invalid_gift' };
  const gift = {
    id: rid('gift'),
    from,
    to,
    fromName: fromName || accountPublic(from).name,
    toName: toName || accountPublic(to).name,
    payload: clean,
    createdAt: nowTs(),
    status: 'pending',
  };
  db.gifts[gift.id] = gift;
  markDirty();
  return { ok: true, gift };
}

export function listGifts(accountId) {
  const id = normId(accountId);
  const incoming = [];
  const outgoing = [];
  for (const g of Object.values(db.gifts)) {
    if (!g || g.status !== 'pending') continue;
    const item = {
      id: g.id,
      from: accountPublic(g.from, g.fromName),
      to: accountPublic(g.to, g.toName),
      payload: g.payload,
      createdAt: g.createdAt,
      status: g.status,
    };
    if (normId(g.to) === id) incoming.push(item);
    else if (normId(g.from) === id) outgoing.push(item);
  }
  incoming.sort((a, b) => b.createdAt - a.createdAt);
  outgoing.sort((a, b) => b.createdAt - a.createdAt);
  return { incoming, outgoing };
}

export function respondGift(accountId, giftId, claim) {
  const g = db.gifts[String(giftId)];
  if (!g || g.status !== 'pending') return { error: 'gift_not_found' };
  const isTo = normId(g.to) === normId(accountId);
  const isFrom = normId(g.from) === normId(accountId);
  if (claim) {
    if (!isTo) return { error: 'gift_not_found' };
  } else {
    // recipient can decline, sender can cancel
    if (!isTo && !isFrom) return { error: 'gift_not_found' };
  }
  g.status = claim ? 'claimed' : 'declined';
  g.respondedAt = nowTs();
  markDirty();
  return { ok: true, gift: g };
}

/* ───────────────────────── trades ───────────────────────── */

function sanitizeTradePayload(payload) {
  const giveCoins = Math.max(0, Math.min(100000, Math.floor(Number(payload && payload.giveCoins) || 0)));
  const wantCoins = Math.max(0, Math.min(100000, Math.floor(Number(payload && payload.wantCoins) || 0)));
  const giveChips = sanitizeChipItems(payload && payload.giveChips);
  const wantChips = sanitizeChipItems(payload && payload.wantChips);
  const message = String((payload && payload.message) || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 120);
  const hasGive = giveCoins > 0 || giveChips.length > 0;
  const hasWant = wantCoins > 0 || wantChips.length > 0;
  if (!hasGive || !hasWant) return null;
  const out = {};
  if (giveCoins > 0) out.giveCoins = giveCoins;
  if (wantCoins > 0) out.wantCoins = wantCoins;
  if (giveChips.length) out.giveChips = giveChips;
  if (wantChips.length) out.wantChips = wantChips;
  if (message) out.message = message;
  return out;
}

export function createTrade(fromId, toId, fromName, toName, payload) {
  const from = normId(fromId), to = normId(toId);
  if (!from || !to || from === to) return { error: 'invalid' };
  if (!areFriends(from, to)) return { error: 'not_friends' };
  const clean = sanitizeTradePayload(payload);
  if (!clean) return { error: 'invalid_trade' };
  const trade = {
    id: rid('trade'),
    from,
    to,
    fromName: fromName || accountPublic(from).name,
    toName: toName || accountPublic(to).name,
    payload: clean,
    createdAt: nowTs(),
    status: 'pending',
  };
  db.trades[trade.id] = trade;
  markDirty();
  return { ok: true, trade };
}

export function listTrades(accountId) {
  const id = normId(accountId);
  const incoming = [];
  const outgoing = [];
  for (const t of Object.values(db.trades)) {
    if (!t || t.status !== 'pending') continue;
    const item = {
      id: t.id,
      from: accountPublic(t.from, t.fromName),
      to: accountPublic(t.to, t.toName),
      payload: t.payload,
      createdAt: t.createdAt,
      status: t.status,
    };
    if (normId(t.to) === id) incoming.push(item);
    else if (normId(t.from) === id) outgoing.push(item);
  }
  incoming.sort((a, b) => b.createdAt - a.createdAt);
  outgoing.sort((a, b) => b.createdAt - a.createdAt);
  return { incoming, outgoing };
}

export function respondTrade(accountId, tradeId, accept) {
  const t = db.trades[String(tradeId)];
  if (!t || t.status !== 'pending') return { error: 'trade_not_found' };
  if (normId(t.to) !== normId(accountId)) return { error: 'trade_not_found' };
  t.status = accept ? 'accepted' : 'declined';
  t.respondedAt = nowTs();
  markDirty();
  return { ok: true, trade: t };
}

export function cancelTrade(accountId, tradeId) {
  const t = db.trades[String(tradeId)];
  if (!t || t.status !== 'pending') return { error: 'trade_not_found' };
  if (normId(t.from) !== normId(accountId)) return { error: 'trade_not_found' };
  t.status = 'cancelled';
  t.respondedAt = nowTs();
  markDirty();
  return { ok: true, trade: t };
}


/* ───────────────────────── marketplace ───────────────────────── */

function sanitizeMarketItem(type, item) {
  if (type === 'chip') {
    const defId = String(item && item.defId || '').trim().slice(0, 64);
    const count = Math.max(1, Math.min(100, Math.floor(Number(item && item.count) || 0)));
    if (!defId || count <= 0) return null;
    return { defId, count };
  }
  if (type === 'bita') {
    const bitaId = String(item && item.bitaId || '').trim().slice(0, 64);
    let level = Math.floor(Number(item && item.level) || 1);
    if (!Number.isFinite(level) || level < 1) level = 1;
    if (level > 5) level = 5;
    if (!bitaId) return null;
    return { bitaId, level };
  }
  return null;
}

export function listMarketListings() {
  const out = [];
  for (const l of Object.values(db.marketListings || {})) {
    if (!l || l.status !== 'active') continue;
    out.push({
      id: l.id,
      seller: accountPublic(l.sellerId, l.sellerName),
      type: l.type,
      item: l.item,
      price: l.price,
      createdAt: l.createdAt,
      status: l.status,
    });
  }
  out.sort((a, b) => b.createdAt - a.createdAt);
  return out;
}

export function listMySoldMarketListings(sellerId) {
  const sid = normId(sellerId);
  const out = [];
  for (const l of Object.values(db.marketListings || {})) {
    if (!l || l.status !== 'sold') continue;
    if (normId(l.sellerId) !== sid) continue;
    if (l.sellerCredited) continue;
    out.push({
      id: l.id,
      seller: accountPublic(l.sellerId, l.sellerName),
      buyer: accountPublic(l.buyerId, l.buyerName),
      type: l.type,
      item: l.item,
      price: l.price,
      createdAt: l.createdAt,
      soldAt: l.soldAt || null,
      status: l.status,
    });
  }
  out.sort((a, b) => (b.soldAt || b.createdAt || 0) - (a.soldAt || a.createdAt || 0));
  return out;
}

export function ackMarketSellerCredits(sellerId, listingIds) {
  const sid = normId(sellerId);
  const ids = Array.isArray(listingIds) ? listingIds : [];
  let changed = 0;
  for (const id of ids) {
    const l = db.marketListings[String(id || '')];
    if (!l || l.status !== 'sold') continue;
    if (normId(l.sellerId) !== sid) continue;
    if (l.sellerCredited) continue;
    l.sellerCredited = true;
    l.sellerCreditedAt = nowTs();
    changed++;
  }
  if (changed) markDirty();
  return { ok: true, credited: changed };
}

export function createMarketListing(sellerId, sellerName, payload) {
  const sid = normId(sellerId);
  if (!sid) return { error: 'invalid' };
  const type = String(payload && payload.type || '').trim();
  if (type !== 'chip' && type !== 'bita') return { error: 'invalid_listing' };
  const item = sanitizeMarketItem(type, payload && payload.item);
  if (!item) return { error: 'invalid_listing' };
  const price = Math.max(1, Math.min(1000000, Math.floor(Number(payload && payload.price) || 0)));
  if (price <= 0) return { error: 'invalid_price' };
  const listing = {
    id: rid('mkt'),
    sellerId: sid,
    sellerName: sellerName || accountPublic(sid).name,
    type,
    item,
    price,
    createdAt: nowTs(),
    status: 'active',
  };
  db.marketListings[listing.id] = listing;
  markDirty();
  return { ok: true, listing };
}

export function buyMarketListing(buyerId, buyerName, listingId) {
  const bid = normId(buyerId);
  const l = db.marketListings[String(listingId || '')];
  if (!l || l.status !== 'active') return { error: 'listing_not_found' };
  if (normId(l.sellerId) === bid) return { error: 'cannot_buy_own' };
  l.status = 'sold';
  l.buyerId = bid;
  l.buyerName = buyerName || accountPublic(bid).name;
  l.soldAt = nowTs();
  l.sellerCredited = false;
  markDirty();
  return { ok: true, listing: l };
}

export function cancelMarketListing(sellerId, listingId) {
  const sid = normId(sellerId);
  const l = db.marketListings[String(listingId || '')];
  if (!l || l.status !== 'active') return { error: 'listing_not_found' };
  if (normId(l.sellerId) !== sid) return { error: 'not_seller' };
  l.status = 'cancelled';
  l.cancelledAt = nowTs();
  markDirty();
  return { ok: true, listing: l };
}

export function getMarketListing(listingId) {
  const l = db.marketListings[String(listingId || '')];
  return l || null;
}


/* ───────────────────────── chat ───────────────────────── */

export function chatDmKey(a, b) {
  const x = normId(a);
  const y = normId(b);
  if (!x || !y) return '';
  return x < y ? `${x}|${y}` : `${y}|${x}`;
}

function sanitizeChatText(text) {
  const s = String(text || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.slice(0, 500);
}

export function addChatMessage({ scope, roomId, fromId, fromName, toId, toName, text }) {
  pruneChatMessages();
  const clean = sanitizeChatText(text);
  if (!clean) return { error: 'empty_message' };
  const from = accountPublic(fromId, fromName);
  const base = {
    id: rid('msg'),
    scope,
    text: clean,
    createdAt: nowTs(),
    from,
  };
  if (scope === 'global') {
    const msg = { ...base, scope: 'global', roomId: null, dmKey: null, to: null };
    db.chatMessages.push(msg);
    markDirty();
    return { ok: true, message: msg };
  }
  if (scope === 'room') {
    const ridRoom = String(roomId || '').trim().toUpperCase();
    if (!ridRoom) return { error: 'invalid_room' };
    const msg = { ...base, scope: 'room', roomId: ridRoom, dmKey: null, to: null };
    db.chatMessages.push(msg);
    markDirty();
    return { ok: true, message: msg };
  }
  if (scope === 'dm') {
    const to = accountPublic(toId, toName);
    const dmKey = chatDmKey(from.accountId, to.accountId);
    if (!dmKey || from.accountId === to.accountId) return { error: 'invalid_target' };
    const msg = { ...base, scope: 'dm', roomId: null, dmKey, to };
    db.chatMessages.push(msg);
    markDirty();
    return { ok: true, message: msg };
  }
  return { error: 'invalid_scope' };
}

function chatMsgView(m) {
  return {
    id: m.id,
    scope: m.scope,
    roomId: m.roomId || null,
    dmKey: m.dmKey || null,
    from: m.from,
    to: m.to || null,
    text: m.text,
    createdAt: m.createdAt,
  };
}

export function listChatMessages({ scope, roomId, dmKey, accountId, withAccountId, limit = 100 }) {
  pruneChatMessages();
  const lim = Math.max(1, Math.min(200, Math.floor(Number(limit) || 100)));
  let msgs = Array.isArray(db.chatMessages) ? db.chatMessages : [];
  if (scope === 'global') {
    msgs = msgs.filter((m) => m && m.scope === 'global');
  } else if (scope === 'room') {
    const ridRoom = String(roomId || '').trim().toUpperCase();
    msgs = msgs.filter((m) => m && m.scope === 'room' && String(m.roomId || '') === ridRoom);
  } else if (scope === 'dm') {
    const key = dmKey || chatDmKey(accountId, withAccountId);
    const me = normId(accountId);
    msgs = msgs.filter((m) => m && m.scope === 'dm' && m.dmKey === key && key && (String(m.from?.accountId) === me || String(m.to?.accountId) === me || (key.includes('|') && key.split('|').includes(me))));
  } else {
    return { error: 'invalid_scope' };
  }
  msgs = msgs.slice(-lim).map(chatMsgView);
  return { ok: true, messages: msgs };
}

/* ───────────────────────── shared profiles / privacy ───────────────────────── */

function canViewByPrivacy(level, viewerId, targetId) {
  const v = level === 'public' || level === 'friends' || level === 'private' ? level : 'private';
  if (v === 'public') return true;
  if (!viewerId) return false;
  const viewer = normId(viewerId);
  const target = normId(targetId);
  if (viewer && target && viewer === target) return true;
  if (v === 'friends') return areFriends(viewer, target);
  return false;
}

function sanitizeSharedPersonal(personal) {
  if (!personal || typeof personal !== 'object') return null;
  const cleanText = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
  const out = {};
  const about = cleanText(personal.about, 280);
  const city = cleanText(personal.city, 64);
  const contact = cleanText(personal.contact, 120);
  const status = cleanText(personal.status, 80);
  if (about) out.about = about;
  if (city) out.city = city;
  if (contact) out.contact = contact;
  if (status) out.status = status;
  const showBalance = !!personal.showBalance;
  if (showBalance) out.showBalance = true;
  const birthday = cleanText(personal.birthday, 32);
  if (birthday) out.birthday = birthday;
  return Object.keys(out).length ? out : null;
}

function sanitizeSharedInventory(inv) {
  if (!inv || typeof inv !== 'object') return null;
  const safeInt = (v, max = 1000000) => {
    const n = Math.floor(Number(v) || 0);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(n, max);
  };
  const out = {};
  if (inv.summary && typeof inv.summary === 'object') {
    out.summary = {
      uniqueChips: safeInt(inv.summary.uniqueChips, 10000),
      totalChipsOwned: safeInt(inv.summary.totalChipsOwned, 1000000),
      duplicateCopies: safeInt(inv.summary.duplicateCopies, 1000000),
      ownedBitas: safeInt(inv.summary.ownedBitas, 1000),
      achievements: safeInt(inv.summary.achievements, 1000),
    };
  }
  if (Array.isArray(inv.topChips)) {
    out.topChips = inv.topChips.slice(0, 24).map((x) => ({
      defId: String(x && x.defId || '').trim().slice(0, 64),
      count: safeInt(x && x.count, 100000),
    })).filter((x) => x.defId && x.count > 0);
  }
  if (Array.isArray(inv.ownedBitaIds)) {
    out.ownedBitaIds = inv.ownedBitaIds.slice(0, 60).map((x) => String(x || '').trim().slice(0, 64)).filter(Boolean);
  }
  const equippedBita = String(inv.equippedBita || '').trim().slice(0, 64);
  if (equippedBita) out.equippedBita = equippedBita;
  if (Array.isArray(inv.series)) {
    out.series = inv.series.slice(0, 30).map((s) => ({
      id: String(s && s.id || '').trim().slice(0, 64),
      name: String(s && s.name || '').trim().slice(0, 80),
      owned: safeInt(s && s.owned, 1000),
      total: safeInt(s && s.total, 1000),
      complete: !!(s && s.complete),
    })).filter((s) => s.id || s.name);
  }
  return Object.keys(out).length ? out : null;
}

function sanitizeSharedStats(stats) {
  if (!stats || typeof stats !== 'object') return null;
  const safeInt = (v, max = 100000000) => {
    const n = Math.floor(Number(v) || 0);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(n, max);
  };
  return {
    gamesPlayed: safeInt(stats.gamesPlayed),
    gamesWon: safeInt(stats.gamesWon),
    winStreak: safeInt(stats.winStreak),
    bestWinStreak: safeInt(stats.bestWinStreak),
    chipsWon: safeInt(stats.chipsWon),
    chipsLost: safeInt(stats.chipsLost),
    balance: safeInt(stats.balance, 1000000000),
  };
}

function sanitizeSharedProfileInput(profile) {
  const p = profile && typeof profile === 'object' ? profile : {};
  const out = {};
  const name = String(p.name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 24);
  if (name) out.name = name;
  const inv = sanitizeSharedInventory(p.inventory);
  if (inv) out.inventory = inv;
  const personal = sanitizeSharedPersonal(p.personal);
  if (personal) out.personal = personal;
  const stats = sanitizeSharedStats(p.stats);
  if (stats) out.stats = stats;
  return out;
}

export function setAccountPrivacy(accountId, privacy) {
  const acc = ensureAccount(accountId);
  acc.privacy = normalizePrivacy(privacy);
  markDirty();
  return acc.privacy;
}

export function setSharedProfile(accountId, profile, privacy) {
  const acc = ensureAccount(accountId);
  if (privacy) acc.privacy = normalizePrivacy(privacy);
  acc.sharedProfile = sanitizeSharedProfileInput(profile);
  acc.profileUpdatedAt = nowTs();
  if (acc.sharedProfile && acc.sharedProfile.name) {
    acc.name = acc.sharedProfile.name;
    if (db.scores[acc.id]) db.scores[acc.id].name = acc.name;
  }
  markDirty();
  return { ok: true, privacy: acc.privacy, profileUpdatedAt: acc.profileUpdatedAt };
}

export function getProfileView(targetAccountId, viewerAccountId) {
  const targetId = normId(targetAccountId);
  if (!targetId) return { error: 'not_found' };
  const target = getAccount(targetId) || (db.scores[targetId] ? { id: targetId, name: db.scores[targetId].name, privacy: defaultPrivacy(), sharedProfile: null, profileUpdatedAt: 0, createdAt: 0 } : null);
  if (!target) return { error: 'not_found' };
  const viewerId = normId(viewerAccountId);
  const isSelf = viewerId && viewerId === targetId;
  const friend = !isSelf && viewerId ? areFriends(viewerId, targetId) : false;
  const privacy = normalizePrivacy(target.privacy);
  const score = db.scores[targetId] || null;
  const shared = target.sharedProfile || null;

  const base = {
    accountId: targetId,
    name: target.name || (score && score.name) || 'Игрок',
    tag: accountTag(targetId),
    isSelf,
    isFriend: friend,
    privacy,
    profileUpdatedAt: target.profileUpdatedAt || 0,
    createdAt: target.createdAt || 0,
    leaderboard: score ? { chips: score.chips || 0, wins: score.wins || 0, at: score.at || 0 } : null,
  };

  const canInv = isSelf || canViewByPrivacy(privacy.inventory, viewerId, targetId);
  const canPersonal = isSelf || canViewByPrivacy(privacy.personal, viewerId, targetId);
  const canStats = isSelf || canViewByPrivacy(privacy.stats, viewerId, targetId);

  if (canStats && shared && shared.stats) base.stats = shared.stats;
  if (canPersonal && shared && shared.personal) base.personal = shared.personal;
  if (canInv && shared && shared.inventory) base.inventory = shared.inventory;

  base.access = {
    inventory: canInv ? 'granted' : 'denied',
    personal: canPersonal ? 'granted' : 'denied',
    stats: canStats ? 'granted' : 'denied',
  };
  base.hasSharedProfile = !!shared;
  return { ok: true, profile: base };
}

