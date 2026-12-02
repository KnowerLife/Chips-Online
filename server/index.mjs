/**
 * CHIPS online service — HTTP (REST + static) + Server-Sent Events transport.
 *
 * Why SSE instead of WebSockets?
 *   The game is turn-based, so one push channel (server → client) plus plain
 *   POSTs (client → server) is plenty, needs **zero dependencies**, passes
 *   through every proxy and is trivially deployable on a free PaaS. If realtime
 *   twitch gameplay is ever added, swap this file for a WS server — the
 *   `RoomManager` is transport-agnostic.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { RoomManager, MAX_PLAYERS, MIN_PLAYERS, MAX_STAKE, serializeMatch } from './rooms.mjs';
import {
  CHIP_PACKAGES,
  createInvoiceLink,
  findPackage,
  getConfig,
  sendMessage,
  answerPreCheckout,
  setWebhook,
  validateInitData,
  webAppKeyboard,
} from './telegram.mjs';
import {
  addPending,
  completeOrder,
  createOrder,
  drainPending,
  ensureAccount,
  getAccount,
  getOrder,
  getLeaderboard,
  flushNow,
  submitScore,
  accountPublic,
  areFriends,
  addFriendship,
  removeFriendship,
  listFriends,
  createFriendRequest,
  respondFriendRequest,
  cancelFriendRequest,
  listFriendRequests,
  createGift,
  listGifts,
  respondGift,
  createTrade,
  listTrades,
  respondTrade,
  cancelTrade,
  findAccountByName,
  findAccount,
  accountTag,
  listMarketListings,
  listMySoldMarketListings,
  createMarketListing,
  buyMarketListing,
  cancelMarketListing,
  ackMarketSellerCredits,
  addChatMessage,
  listChatMessages,
  chatDmKey,
  setAccountPrivacy,
  setSharedProfile,
  getProfileView,
} from './store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '..', 'dist');
const cfg = getConfig();

/* ───────────────────────── client registry ───────────────────────── */

/** clientId -> { res, profile, accountId, tgUser, lastSeen } */
const clients = new Map();

function send(clientId, event) {
  const c = clients.get(clientId);
  if (!c || !c.res) return;
  try {
    c.res.write(`data: ${JSON.stringify(event)}\n\n`);
  } catch {
    /* connection is going away; cleanup happens on 'close' */
  }
}

function emitToAccount(accountId, event) {
  const id = String(accountId);
  for (const [cid, c] of clients) if (c.accountId === id && c.res) send(cid, event);
}

function isAccountOnline(accountId) {
  const id = String(accountId);
  for (const c of clients.values()) if (c.accountId === id && c.res) return true;
  return false;
}

function broadcast(event) {
  for (const [cid, c] of clients) if (c.res) send(cid, event);
}

function sendToRoom(roomId, event) {
  const ridRoom = String(roomId || '').toUpperCase();
  for (const [cid, c] of clients) {
    if (!c.res) continue;
    if (String(rooms.membership.get(cid) || '').toUpperCase() === ridRoom) send(cid, event);
  }
}

function pushMarketState() {
  broadcast({ t: 'market:state', listings: listMarketListings() });
}

function onlineIdsFor(ids) {
  const out = [];
  for (const id of ids || []) if (isAccountOnline(id)) out.push(String(id));
  return out;
}

function profileFor(client) {
  return {
    id: client.accountId,
    name: client.profile.name,
    photo: client.profile.photo,
    bitaId: client.profile.bitaId,
    bitaLevel: client.profile.bitaLevel,
  };
}

const rooms = new RoomManager(send, () => rooms.pushLobby());

/* ───────────────────────── helpers ───────────────────────── */

function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
  });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) req.destroy();
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function clampLevel(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(5, n);
}

function resolveAccount(body) {
  const clientId = String(body.clientId || '').slice(0, 64) || crypto.randomUUID();
  let accountId = `web:${clientId}`;
  let tgUser = null;
  if (body.initData) {
    const data = validateInitData(body.initData);
    if (data && data.user && data.user.id) {
      tgUser = data.user;
      accountId = `tg:${data.user.id}`;
    }
  }
  return { clientId, accountId, tgUser };
}

function toReqView(r) {
  return { id: r.id, from: accountPublic(r.from, r.fromName), to: accountPublic(r.to, r.toName), createdAt: r.createdAt };
}
function toGiftView(g) {
  return { id: g.id, from: accountPublic(g.from, g.fromName), to: accountPublic(g.to, g.toName), payload: g.payload, createdAt: g.createdAt, status: g.status };
}
function toTradeView(t) {
  return { id: t.id, from: accountPublic(t.from, t.fromName), to: accountPublic(t.to, t.toName), payload: t.payload, createdAt: t.createdAt, status: t.status };
}

function toMarketListingView(l) {
  return {
    id: l.id,
    seller: accountPublic(l.sellerId, l.sellerName),
    type: l.type,
    item: l.item,
    price: l.price,
    createdAt: l.createdAt,
    status: l.status,
    buyer: l.buyerId ? accountPublic(l.buyerId, l.buyerName) : null,
  };
}

function friendsSnapshot(accountId) {
  const friends = listFriends(accountId).map((f) => ({ ...f, online: isAccountOnline(f.accountId) }));
  const reqs = listFriendRequests(accountId);
  const gifts = listGifts(accountId);
  const trades = listTrades(accountId);
  const online = friends.filter((f) => f.online).map((f) => f.accountId);
  const giftsIncoming = (gifts.incoming || []).map(toGiftView);
  const giftsOutgoing = (gifts.outgoing || []).map(toGiftView);
  return {
    friends,
    incoming: reqs.incoming,
    outgoing: reqs.outgoing,
    online,
    gifts: [...giftsIncoming, ...giftsOutgoing], // compat
    giftsIncoming,
    giftsOutgoing,
    tradesIncoming: (trades.incoming || []).map(toTradeView),
    tradesOutgoing: (trades.outgoing || []).map(toTradeView),
  };
}

function pushFriendsState(accountId) {
  emitToAccount(accountId, { t: 'friends:state', ...friendsSnapshot(accountId) });
}

function notifyFriendshipPresence(accountId, becameOnline) {
  const id = String(accountId);
  const friends = listFriends(id);
  for (const f of friends) {
    if (!isAccountOnline(f.accountId)) continue;
    emitToAccount(f.accountId, { t: 'presence:update', online: becameOnline ? [id] : [], offline: becameOnline ? [] : [id] });
    // also refresh friends snapshot so online flags/counts stay consistent
    pushFriendsState(f.accountId);
  }
}

function ensureKnownAccount(accountId, fallbackName) {
  let a = getAccount(accountId);
  if (!a) a = ensureAccount(accountId, fallbackName || 'Игрок');
  return a;
}

/* ───────────────────────── SSE ───────────────────────── */

function handleStream(req, res, url) {
  const clientId = String(url.searchParams.get('clientId') || '').slice(0, 64) || crypto.randomUUID();
  const initData = url.searchParams.get('initData') || '';
  const { accountId, tgUser } = resolveAccount({ clientId, initData });

  const wasOnline = isAccountOnline(accountId);
  const client = clients.get(clientId) || { profile: {} };
  client.res = res;
  client.accountId = accountId;
  client.tgUser = tgUser;
  client.profile = {
    name: decodeURIComponent(url.searchParams.get('name') || '') || (tgUser ? `${tgUser.first_name || ''} ${tgUser.last_name || ''}`.trim() : '') || 'Игрок',
    photo: url.searchParams.get('photo') || (tgUser && tgUser.photo_url) || null,
    bitaId: url.searchParams.get('bitaId') || client.profile.bitaId || null,
    bitaLevel: clampLevel(url.searchParams.get('bitaLevel') || client.profile.bitaLevel),
  };
  client.lastSeen = Date.now();
  clients.set(clientId, client);
  ensureKnownAccount(accountId, client.profile.name);

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'access-control-allow-origin': '*',
    'x-accel-buffering': 'no',
  });
  res.write(': connected\n\n');
  send(clientId, { t: 'ready', clientId, accountId, devMode: cfg.devMode });

  // Deliver any chips bought while offline.
  const pending = drainPending(accountId);
  if (pending > 0) send(clientId, { t: 'wallet:grant', amount: pending, reason: 'purchase' });

  // Push social snapshot on connect.
  try { pushFriendsState(accountId); } catch { /* ignore */ }
  if (!wasOnline) {
    try { notifyFriendshipPresence(accountId, true); } catch { /* ignore */ }
  }

  const ping = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { /* ignore */ }
  }, 25_000);
  if (ping.unref) ping.unref();

  const cleanup = () => {
    clearInterval(ping);
    rooms.unwatch(clientId);
    const cur = clients.get(clientId);
    if (cur === client) {
      client.res = null;
      // keep account/profile info briefly not necessary; remove client entry
      clients.delete(clientId);
    }
    rooms.leave(clientId);
    if (!isAccountOnline(accountId)) {
      try { notifyFriendshipPresence(accountId, false); } catch { /* ignore */ }
    }
  };
  req.on('close', cleanup);
  res.on('error', cleanup);
}

/* ───────────────────────── commands ───────────────────────── */

async function handleCommand(body) {
  const { clientId, accountId } = resolveAccount(body);
  let client = clients.get(clientId);
  const p = body.payload || {};
  // Allow commands even when SSE stream is temporarily unavailable/disconnected.
  // This avoids breaking chat and other actions on flaky connections/timeouts.
  // Some room/stateful operations may still legitimately fail (e.g. not_in_room).
  if (!client) {
    const acc = ensureKnownAccount(accountId, String(p.name || body.name || 'Игрок'));
    client = {
      res: null,
      accountId,
      profile: {
        name: acc?.name || String(p.name || body.name || 'Игрок'),
        photo: acc?.photo || null,
        bitaId: p.bitaId || null,
        bitaLevel: clampLevel(p.bitaLevel || 1),
      },
      lastSeen: Date.now(),
    };
  } else if (!client.accountId) {
    client.accountId = accountId;
  }
  const profile = profileFor(client);

  switch (body.type) {
    case 'hello':
      send(clientId, { t: 'hello:ack', profile });
      return { ok: true };

    case 'rooms:watch':
      rooms.watch(clientId);
      return { ok: true };
    case 'rooms:unwatch':
      rooms.unwatch(clientId);
      return { ok: true };

    case 'room:create':
      return rooms.create(clientId, p.cfg, profile);
    case 'room:join':
      return rooms.join(clientId, p.roomId, p.password, profile);
    case 'room:leave':
      return rooms.leave(clientId);
    case 'room:kick':
      return rooms.kick(clientId, p.roomId, p.targetId);
    case 'room:update':
      return rooms.update(clientId, p.roomId, p.cfg);
    case 'room:addBot':
      return rooms.addBot(clientId, p.roomId, p.name);
    case 'room:start':
      return rooms.start(clientId, p.roomId);
    case 'room:reset':
      return rooms.reset(clientId, p.roomId);
    case 'room:sync':
      return rooms.sync(clientId);
    case 'match:smash':
      return rooms.smash(clientId, p.roomId, p.powerMultiplier, p.focus, p.move);
    case 'leaderboard:submit': {
      const score = submitScore(accountId, profile.name, p.chips, p.wins);
      return { ok: true, chips: score.chips, wins: score.wins };
    }

    /* ───── friends / presence ───── */
    case 'friends:sync': {
      pushFriendsState(accountId);
      return { ok: true, ...friendsSnapshot(accountId) };
    }
    case 'presence:query': {
      const ids = Array.isArray(p.accountIds) ? p.accountIds.slice(0, 200) : [];
      return { ok: true, online: onlineIdsFor(ids) };
    }
    case 'friend:request': {
      let toId = String(p.toAccountId || '').trim();
      let toName = String(p.toName || p.toQuery || '').trim();
      const query = String(p.toQuery || p.toName || p.toTag || p.toAccountId || '').trim();
      if (toId) {
        const foundById = findAccount(toId);
        if (foundById) { toId = foundById.id; toName = foundById.name || toName; }
      }
      if (!toId && query) {
        const found = findAccount(query);
        if (found) { toId = found.id; toName = found.name || toName; }
      }
      if (!toId) return { error: 'account_not_found' };
      if (toId === accountId) return { error: 'self_action' };
      ensureKnownAccount(toId, toName || 'Игрок');
      const res = createFriendRequest(accountId, toId, profile.name, toName);
      if (res.error) return { error: res.error };
      if (res.autoAccepted) {
        const friendA = accountPublic(toId, toName);
        const friendB = accountPublic(accountId, profile.name);
        emitToAccount(accountId, { t: 'friends:event', kind: 'accepted', friend: friendA });
        emitToAccount(toId, { t: 'friends:event', kind: 'accepted', friend: friendB });
      } else {
        emitToAccount(toId, { t: 'friends:event', kind: 'request', request: toReqView(res.request) });
      }
      pushFriendsState(accountId);
      pushFriendsState(toId);
      return { ok: true, request: toReqView(res.request), autoAccepted: !!res.autoAccepted };
    }
    case 'friend:respond': {
      const res = respondFriendRequest(accountId, p.requestId, !!p.accept);
      if (res.error) return { error: res.error };
      const r = res.request;
      const fromPub = accountPublic(r.from, r.fromName);
      const toPub = accountPublic(r.to, r.toName);
      emitToAccount(r.from, { t: 'friends:event', kind: p.accept ? 'accepted' : 'declined', request: toReqView(r), friend: p.accept ? toPub : undefined });
      emitToAccount(r.to, { t: 'friends:event', kind: p.accept ? 'accepted' : 'declined', request: toReqView(r), friend: p.accept ? fromPub : undefined });
      pushFriendsState(r.from); pushFriendsState(r.to);
      return { ok: true };
    }
    case 'friend:cancel': {
      const res = cancelFriendRequest(accountId, p.requestId);
      if (res.error) return { error: res.error };
      const r = res.request;
      emitToAccount(r.to, { t: 'friends:event', kind: 'cancelled', request: toReqView(r) });
      pushFriendsState(r.from); pushFriendsState(r.to);
      return { ok: true };
    }
    case 'friend:remove': {
      const other = String(p.accountId || '').trim();
      if (!other) return { error: 'not_found' };
      if (!areFriends(accountId, other)) return { error: 'not_friends' };
      removeFriendship(accountId, other);
      emitToAccount(other, { t: 'friends:event', kind: 'removed', accountId });
      emitToAccount(accountId, { t: 'friends:event', kind: 'removed', accountId: other });
      pushFriendsState(accountId); pushFriendsState(other);
      return { ok: true };
    }

    /* ───── gifts ───── */
    case 'gift:send': {
      let toId = String(p.toAccountId || '').trim();
      let toName = String(p.toName || p.toQuery || '').trim();
      const query = String(p.toQuery || p.toName || p.toTag || p.toAccountId || '').trim();
      if (toId) {
        const foundById = findAccount(toId);
        if (foundById) { toId = foundById.id; toName = foundById.name || toName; }
      }
      if (!toId && query) {
        const found = findAccount(query);
        if (found) { toId = found.id; toName = found.name || toName; }
      }
      if (!toId) return { error: 'account_not_found' };
      const res = createGift(accountId, toId, profile.name, toName, p.payload || {});
      if (res.error) return { error: res.error };
      const gv = toGiftView(res.gift);
      emitToAccount(toId, { t: 'gift:event', kind: 'incoming', gift: gv });
      emitToAccount(accountId, { t: 'gift:event', kind: 'sent', gift: gv });
      pushFriendsState(accountId); pushFriendsState(toId);
      return { ok: true, gift: gv };
    }
    case 'gift:claim': {
      const res = respondGift(accountId, p.giftId, true);
      if (res.error) return { error: res.error };
      const gv = toGiftView(res.gift);
      emitToAccount(res.gift.from, { t: 'gift:event', kind: 'claimed', gift: gv });
      emitToAccount(res.gift.to, { t: 'gift:event', kind: 'claimed', gift: gv });
      pushFriendsState(res.gift.from); pushFriendsState(res.gift.to);
      return { ok: true, gift: gv };
    }
    case 'gift:decline': {
      const res = respondGift(accountId, p.giftId, false);
      if (res.error) return { error: res.error };
      const gv = toGiftView(res.gift);
      // refund sender (best-effort): send back payload as claimable gift event? simpler: emit declined and let sender client refund locally
      emitToAccount(res.gift.from, { t: 'gift:event', kind: 'declined', gift: gv });
      emitToAccount(res.gift.to, { t: 'gift:event', kind: 'declined', gift: gv });
      pushFriendsState(res.gift.from); pushFriendsState(res.gift.to);
      return { ok: true, gift: gv };
    }

    /* ───── trades ───── */
    case 'trade:create': {
      let toId = String(p.toAccountId || '').trim();
      let toName = String(p.toName || p.toQuery || '').trim();
      const query = String(p.toQuery || p.toName || p.toTag || p.toAccountId || '').trim();
      if (toId) {
        const foundById = findAccount(toId);
        if (foundById) { toId = foundById.id; toName = foundById.name || toName; }
      }
      if (!toId && query) {
        const found = findAccount(query);
        if (found) { toId = found.id; toName = found.name || toName; }
      }
      if (!toId) return { error: 'account_not_found' };
      const res = createTrade(accountId, toId, profile.name, toName, p.payload || {});
      if (res.error) return { error: res.error };
      const tv = toTradeView(res.trade);
      emitToAccount(toId, { t: 'trade:event', kind: 'incoming', trade: tv });
      pushFriendsState(accountId); pushFriendsState(toId);
      return { ok: true, trade: tv };
    }
    case 'trade:accept': {
      const res = respondTrade(accountId, p.tradeId, true);
      if (res.error) return { error: res.error };
      const tv = toTradeView(res.trade);
      emitToAccount(res.trade.from, { t: 'trade:event', kind: 'accepted', trade: tv });
      emitToAccount(res.trade.to, { t: 'trade:event', kind: 'accepted', trade: tv });
      pushFriendsState(res.trade.from); pushFriendsState(res.trade.to);
      return { ok: true, trade: tv };
    }
    case 'trade:decline': {
      const res = respondTrade(accountId, p.tradeId, false);
      if (res.error) return { error: res.error };
      const tv = toTradeView(res.trade);
      emitToAccount(res.trade.from, { t: 'trade:event', kind: 'declined', trade: tv });
      emitToAccount(res.trade.to, { t: 'trade:event', kind: 'declined', trade: tv });
      pushFriendsState(res.trade.from); pushFriendsState(res.trade.to);
      return { ok: true, trade: tv };
    }
    case 'trade:cancel': {
      const res = cancelTrade(accountId, p.tradeId);
      if (res.error) return { error: res.error };
      const tv = toTradeView(res.trade);
      emitToAccount(res.trade.to, { t: 'trade:event', kind: 'cancelled', trade: tv });
      pushFriendsState(res.trade.from); pushFriendsState(res.trade.to);
      return { ok: true, trade: tv };
    }

    /* ───── marketplace ───── */
    case 'market:list':
    case 'market:sync': {
      return { ok: true, listings: listMarketListings(), mySold: listMySoldMarketListings(accountId) };
    }
    case 'market:create': {
      const res = createMarketListing(accountId, profile.name, p || {});
      if (res.error) return { error: res.error };
      const lv = toMarketListingView(res.listing);
      pushMarketState();
      return { ok: true, listing: lv };
    }
    case 'market:buy': {
      const res = buyMarketListing(accountId, profile.name, p.listingId);
      if (res.error) return { error: res.error };
      const lv = toMarketListingView(res.listing);
      // notify seller and broadcast update
      emitToAccount(res.listing.sellerId, { t: 'market:event', kind: 'sold', listing: lv });
      emitToAccount(accountId, { t: 'market:event', kind: 'bought', listing: lv });
      pushMarketState();
      return { ok: true, listing: lv };
    }
    case 'market:cancel': {
      const res = cancelMarketListing(accountId, p.listingId);
      if (res.error) return { error: res.error };
      const lv = toMarketListingView(res.listing);
      pushMarketState();
      return { ok: true, listing: lv };
    }
    case 'market:ack': {
      const ids = Array.isArray(p.listingIds) ? p.listingIds : (p.listingId ? [p.listingId] : []);
      return ackMarketSellerCredits(accountId, ids);
    }

    /* ───── chat ───── */
    case 'chat:send': {
      const scope = String(p.scope || '').trim();
      const text = String(p.text || '');
      if (scope === 'global') {
        const res = addChatMessage({ scope: 'global', fromId: accountId, fromName: profile.name, text });
        if (res.error) return { error: res.error };
        const msg = res.message;
        broadcast({ t: 'chat:message', msg });
        return { ok: true, message: msg };
      }
      if (scope === 'room') {
        const ridRoom = String(p.roomId || rooms.membership.get(clientId) || '').trim().toUpperCase();
        if (!ridRoom) return { error: 'invalid_room' };
        const memberRoom = String(rooms.membership.get(clientId) || '').toUpperCase();
        if (memberRoom !== ridRoom) return { error: 'not_in_room' };
        const res = addChatMessage({ scope: 'room', roomId: ridRoom, fromId: accountId, fromName: profile.name, text });
        if (res.error) return { error: res.error };
        const msg = res.message;
        sendToRoom(ridRoom, { t: 'chat:message', msg });
        return { ok: true, message: msg };
      }
      if (scope === 'dm') {
        const qRaw = String(p.toQuery || p.to || p.toTag || p.toName || '').trim();
        const q = qRaw.replace(/^@/, '');
        const target = q ? findAccount(q) : (p.toAccountId ? findAccount(String(p.toAccountId)) : null);
        if (!target) return { error: 'chat_target_not_found' };
        if (String(target.id) === String(accountId)) return { error: 'invalid_target' };
        const res = addChatMessage({ scope: 'dm', fromId: accountId, fromName: profile.name, toId: target.id, toName: target.name, text });
        if (res.error) return { error: res.error };
        const msg = res.message;
        emitToAccount(accountId, { t: 'chat:message', msg });
        emitToAccount(target.id, { t: 'chat:message', msg });
        return { ok: true, message: msg };
      }
      return { error: 'invalid_scope' };
    }

    case 'chat:history': {
      const scope = String(p.scope || '').trim();
      const limit = p.limit;
      if (scope === 'global') {
        return listChatMessages({ scope: 'global', limit });
      }
      if (scope === 'room') {
        const ridRoom = String(p.roomId || rooms.membership.get(clientId) || '').trim().toUpperCase();
        if (!ridRoom) return { error: 'invalid_room' };
        const memberRoom = String(rooms.membership.get(clientId) || '').toUpperCase();
        if (memberRoom !== ridRoom) return { error: 'not_in_room' };
        return listChatMessages({ scope: 'room', roomId: ridRoom, limit });
      }
      if (scope === 'dm') {
        const qRaw = String(p.withQuery || p.with || p.withTag || p.withName || '').trim();
        const q = qRaw.replace(/^@/, '');
        const target = q ? findAccount(q) : (p.withAccountId ? findAccount(String(p.withAccountId)) : null);
        if (!target) return { error: 'chat_target_not_found' };
        return listChatMessages({ scope: 'dm', accountId, withAccountId: target.id, dmKey: chatDmKey(accountId, target.id), limit });
      }
      return { error: 'invalid_scope' };
    }

    /* ───── profiles / privacy ───── */
    case 'profile:sync': {
      const privacy = p.privacy || null;
      const profile = p.profile || {};
      const res = setSharedProfile(accountId, profile, privacy);
      if (res.error) return { error: res.error };
      return { ok: true, privacy: res.privacy, profileUpdatedAt: res.profileUpdatedAt };
    }
    case 'profile:privacy': {
      const privacy = setAccountPrivacy(accountId, p.privacy || {});
      return { ok: true, privacy };
    }
    case 'profile:get': {
      const qRaw = String(p.query || p.accountId || p.tag || p.name || '').trim();
      let target = qRaw ? findAccount(qRaw) : null;
      if (!target && p.accountId) target = findAccount(String(p.accountId));
      if (!target) return { error: 'account_not_found' };
      const res = getProfileView(target.id, accountId);
      if (res.error) return { error: res.error };
      return { ok: true, profile: res.profile };
    }

    default:
      return { error: 'unknown_command' };
  }
}

/* ───────────────────────── shop ───────────────────────── */

async function handleInvoice(body) {
  const { clientId, accountId } = resolveAccount(body);
  const pack = findPackage(body.packageId);
  if (!pack) return { error: 'unknown_package' };

  const orderId = crypto.randomUUID();
  const customStars = body.stars ? Math.max(1, Math.floor(Number(body.stars))) : undefined;
  const chips = body.chips ? Math.max(1, Math.floor(Number(body.chips))) : pack.chips;
  const price = customStars ?? pack.stars;

  createOrder({
    id: orderId,
    accountId,
    clientId,
    packageId: pack.id,
    chips,
    stars: price,
    title: pack.title,
  });
  ensureAccount(accountId, body.name);

  if (cfg.devMode) {
    return { ok: true, orderId, devMode: true, chips, stars: price, link: null };
  }
  try {
    const link = await createInvoiceLink({ ...pack, chips }, orderId, price);
    return { ok: true, orderId, link, chips, stars: price, devMode: false };
  } catch (err) {
    return { error: 'invoice_failed', message: String(err.message || err) };
  }
}

function grantOrder(orderId, meta) {
  const order = getOrder(orderId);
  if (!order) return null;
  if (order.status === 'paid') return order;
  completeOrder(orderId);
  const connected = [...clients.values()].some((c) => c.accountId === order.accountId && c.res);
  if (connected) {
    emitToAccount(order.accountId, { t: 'wallet:grant', amount: order.chips, reason: 'purchase', orderId });
  } else {
    addPending(order.accountId, order.chips, { orderId, packageId: order.packageId });
  }
  return order;
}

async function handleWebhook(update) {
  try {
    if (update.pre_checkout_query) {
      await answerPreCheckout(update.pre_checkout_query.id, true);
      return;
    }
    const msg = update.message || update.edited_message;
    if (msg && msg.successful_payment) {
      const sp = msg.successful_payment;
      const order = grantOrder(sp.invoice_payload, sp);
      if (order && msg.chat) {
        await sendMessage(msg.chat.id, `✅ Оплата получена! Зачислено <b>${order.chips}</b> фишек. Вернитесь в игру.`);
      }
      return;
    }
    if (msg && typeof msg.text === 'string' && msg.text.startsWith('/start')) {
      const { webappUrl } = getConfig();
      const text = [
        '<b>CHIPS</b> — дворовая игра «Сотки/Фишки» 🎮',
        '',
        'Собирай коллекцию кэпсов, обыгрывай друзей и играй онлайн до 10 человек за столом.',
      ].join('\n');
      if (webappUrl) await sendMessage(msg.chat.id, text, webAppKeyboard(webappUrl));
      else await sendMessage(msg.chat.id, text);
    }
  } catch (err) {
    console.warn('[webhook] error:', err.message);
  }
}

/* ───────────────────────── static files ───────────────────────── */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
};

function serveStatic(req, res, url) {
  if (!fs.existsSync(DIST_DIR)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Frontend build not found. Run `npm run build` first (dist/).');
    return;
  }
  const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const safe = path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '');
  let filePath = path.join(DIST_DIR, safe);
  if (!filePath.startsWith(DIST_DIR)) filePath = path.join(DIST_DIR, 'index.html');
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, 'index.html');
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
}

/* ───────────────────────── server ───────────────────────── */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const { pathname } = url;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-allow-headers': 'content-type',
    });
    return res.end();
  }

  if (pathname === '/api/health') return json(res, 200, { ok: true, rooms: rooms.rooms.size, uptime: process.uptime() });

  if (pathname === '/api/config') {
    return json(res, 200, {
      devMode: cfg.devMode,
      botUsername: cfg.botUsername,
      webappUrl: cfg.webappUrl,
      packages: CHIP_PACKAGES,
      limits: { minPlayers: MIN_PLAYERS, maxPlayers: MAX_PLAYERS, maxStake: MAX_STAKE },
    });
  }

  if (pathname === '/api/leaderboard') {
    return json(res, 200, { entries: getLeaderboard(20), online: true });
  }

  if (pathname === '/api/stream' && req.method === 'GET') return handleStream(req, res, url);

  if (pathname === '/api/cmd' && req.method === 'POST') {
    const body = await readBody(req);
    const result = await handleCommand(body);
    return json(res, 200, result);
  }

  if (pathname === '/api/shop/invoice' && req.method === 'POST') {
    const body = await readBody(req);
    const result = await handleInvoice(body);
    return json(res, 200, result);
  }

  if (pathname.startsWith('/api/shop/order/')) {
    const id = pathname.split('/').pop();
    const order = getOrder(id);
    if (!order) return json(res, 200, { error: 'not_found' });
    return json(res, 200, { id: order.id, status: order.status, chips: order.chips });
  }

  if (pathname === '/api/dev/grant' && req.method === 'POST') {
    if (!cfg.devMode) return json(res, 403, { error: 'dev_only' });
    const body = await readBody(req);
    const order = getOrder(body.orderId);
    if (!order) return json(res, 404, { error: 'not_found' });
    const paid = grantOrder(body.orderId, { dev: true });
    return json(res, 200, { ok: true, chips: paid ? paid.chips : 0 });
  }

  if (pathname === '/api/telegram/webhook' && req.method === 'POST') {
    const update = await readBody(req);
    await handleWebhook(update);
    return json(res, 200, { ok: true });
  }

  return serveStatic(req, res, url);
});

server.listen(cfg.port, () => {
  const mode = cfg.devMode ? 'DEV (no BOT_TOKEN — mock payments enabled)' : 'PRODUCTION';
  console.log(`[chips] server on http://localhost:${cfg.port} — ${mode}`);
  if (!cfg.devMode && cfg.publicUrl && !cfg.publicUrl.includes('localhost')) {
    setWebhook(cfg.publicUrl)
      .then(() => console.log('[chips] telegram webhook registered →', `${cfg.publicUrl}/api/telegram/webhook`))
      .catch((err) => console.warn('[chips] setWebhook failed:', err.message));
  }
});

function shutdown() {
  console.log('\n[chips] shutting down…');
  rooms.dispose();
  flushNow();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

export { server, rooms, serializeMatch };
