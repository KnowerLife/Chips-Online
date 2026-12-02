import { net } from '../net/Net';
import { errorText, type ChatMessage, type ChatScope } from '../net/Protocol';
import { icon } from './Icons';

function $(id: string): HTMLElement | null { return typeof document === 'undefined' ? null : document.getElementById(id); }
function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}

function toast(msg: string, kind: 'info' | 'ok' | 'err' = 'info'): void {
  try { (window as any).__chipsShowToast?.(msg, kind); } catch { /* ignore */ }
}

export interface DmPeer { accountId: string; name: string; tag?: string; }

const globalMessages: ChatMessage[] = [];
const roomMessagesById = new Map<string, ChatMessage[]>();
const dmThreads = new Map<string, { peer: DmPeer; messages: ChatMessage[] }>();
let activeDmKey: string | null = null; // peer accountId
let activeDmPeer: DmPeer | null = null;
let globalUnread = 0;
let inited = false;
const loadedHistory = new Set<string>(); // scope keys
const seenMsgIds = new Set<string>();

const DM_UNREAD_STORAGE_KEY = 'chips:dm-unread_v1';
const dmUnreadByPeer = new Map<string, number>();

function loadDmUnreadState(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(DM_UNREAD_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { byPeer?: Record<string, number> } | null;
    const byPeer = parsed && parsed.byPeer && typeof parsed.byPeer === 'object' ? parsed.byPeer : null;
    if (!byPeer) return;
    for (const [k, v] of Object.entries(byPeer)) {
      const id = String(k || '').trim();
      const n = Math.max(0, Math.floor(Number(v) || 0));
      if (id && n > 0) dmUnreadByPeer.set(id, n);
    }
  } catch { /* ignore */ }
}

function saveDmUnreadState(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const byPeer: Record<string, number> = {};
    for (const [k, v] of dmUnreadByPeer.entries()) {
      if (v > 0) byPeer[k] = v;
    }
    localStorage.setItem(DM_UNREAD_STORAGE_KEY, JSON.stringify({ byPeer }));
  } catch { /* ignore */ }
}

function notifyDmUnreadChanged(): void {
  if (typeof window === 'undefined') return;
  try { window.dispatchEvent(new CustomEvent('chips:dm-unread')); } catch { /* ignore */ }
}

export function getDmUnreadTotal(): number {
  let total = 0;
  for (const v of dmUnreadByPeer.values()) total += Math.max(0, v | 0);
  return total;
}

export function getDmUnreadByPeer(accountId: string): number {
  const id = String(accountId || '').trim();
  return id ? (dmUnreadByPeer.get(id) || 0) : 0;
}

export function getDmUnreadThreads(): Array<{ peer: DmPeer; count: number; last?: ChatMessage }> {
  const out: Array<{ peer: DmPeer; count: number; last?: ChatMessage }> = [];
  for (const [id, count] of dmUnreadByPeer.entries()) {
    if (count <= 0) continue;
    const t = dmThreads.get(id);
    const last = t?.messages?.[t.messages.length - 1];
    const peer = t?.peer ? { ...t.peer } : { accountId: id, name: 'Игрок' };
    out.push({ peer, count, last });
  }
  out.sort((a, b) => (b.last?.createdAt || 0) - (a.last?.createdAt || 0));
  return out;
}

export function markDmRead(accountId: string): void {
  const id = String(accountId || '').trim();
  if (!id) return;
  if (!dmUnreadByPeer.has(id)) return;
  dmUnreadByPeer.delete(id);
  saveDmUnreadState();
  notifyDmUnreadChanged();
}

export function markAllDmRead(): void {
  if (dmUnreadByPeer.size === 0) return;
  dmUnreadByPeer.clear();
  saveDmUnreadState();
  notifyDmUnreadChanged();
}

function incDmUnread(peer: DmPeer): void {
  const id = String(peer?.accountId || '').trim();
  if (!id) return;
  dmUnreadByPeer.set(id, (dmUnreadByPeer.get(id) || 0) + 1);
  saveDmUnreadState();
  notifyDmUnreadChanged();
  const who = displayUserLabel(peer.name, (peer as any).tag, peer.accountId);
  toast(`Новое личное сообщение от ${who}`, 'info');
}

function now24hCutoff(): number { return Date.now() - 24 * 60 * 60 * 1000; }
function pruneLocal(): void {
  const cutoff = now24hCutoff();
  const g = globalMessages.filter((m) => m.createdAt >= cutoff);
  globalMessages.length = 0; globalMessages.push(...g);
  for (const [rid, arr] of roomMessagesById) {
    roomMessagesById.set(rid, arr.filter((m) => m.createdAt >= cutoff));
  }
  for (const [k, t] of dmThreads) {
    t.messages = t.messages.filter((m) => m.createdAt >= cutoff);
    if (!t.messages.length && activeDmKey !== k) dmThreads.delete(k);
  }
}

function pushUnique(list: ChatMessage[], msg: ChatMessage): boolean {
  if (!msg || !msg.id) return false;
  if (seenMsgIds.has(msg.id)) return false;
  // dedupe by id if already present
  if (list.some((m) => m.id === msg.id)) { seenMsgIds.add(msg.id); return false; }
  seenMsgIds.add(msg.id);
  list.push(msg);
  list.sort((a, b) => a.createdAt - b.createdAt);
  // keep bounded
  if (list.length > 300) list.splice(0, list.length - 300);
  return true;
}

function myAccountIds(): string[] {
  try {
    const ids = new Set<string>();
    const n: any = net();
    if (n.accountId) ids.add(String(n.accountId));
    if (n.clientId) ids.add(`web:${String(n.clientId)}`);
    return [...ids];
  } catch { return []; }
}
function isMe(accountId?: string | null): boolean {
  if (!accountId) return false;
  return myAccountIds().includes(String(accountId));
}

function dmPeerFromMessage(msg: ChatMessage): DmPeer | null {
  if (msg.scope !== 'dm') return null;
  if (isMe(msg.from?.accountId)) return msg.to ? { accountId: msg.to.accountId, name: msg.to.name, tag: (msg.to as any).tag } : null;
  return msg.from ? { accountId: msg.from.accountId, name: msg.from.name, tag: (msg.from as any).tag } : null;
}

function ensureDmThread(peer: DmPeer): { peer: DmPeer; messages: ChatMessage[] } {
  const id = String(peer.accountId || '').trim();
  let t = dmThreads.get(id);
  if (!t) { t = { peer: { ...peer }, messages: [] }; dmThreads.set(id, t); }
  else { t.peer = { ...t.peer, ...peer }; }
  return t;
}

export function getActiveDmPeer(): DmPeer | null { return activeDmPeer; }
export function setActiveDmPeer(peer: DmPeer | null): void {
  if (!peer || !peer.accountId) { activeDmKey = null; activeDmPeer = null; return; }
  const t = ensureDmThread(peer);
  activeDmKey = t.peer.accountId;
  activeDmPeer = { ...t.peer };
}
export function getDmThreads(): Array<{ peer: DmPeer; last?: ChatMessage; unread: number }> {
  const out: Array<{ peer: DmPeer; last?: ChatMessage; unread: number }> = [];
  for (const t of dmThreads.values()) {
    const last = t.messages[t.messages.length - 1];
    out.push({ peer: { ...t.peer }, last, unread: getDmUnreadByPeer(t.peer.accountId) });
  }
  out.sort((a, b) => (b.last?.createdAt || 0) - (a.last?.createdAt || 0));
  return out;
}

function handleIncoming(msg: ChatMessage): void {
  if (!msg) return;
  pruneLocal();
  if (msg.scope === 'global') {
    const added = pushUnique(globalMessages, msg);
    if (added && !isMe(msg.from?.accountId)) globalUnread++;
  } else if (msg.scope === 'room') {
    const rid = String(msg.roomId || '').toUpperCase();
    if (!rid) return;
    const arr = roomMessagesById.get(rid) || [];
    if (!roomMessagesById.has(rid)) roomMessagesById.set(rid, arr);
    pushUnique(arr, msg);
  } else if (msg.scope === 'dm') {
    const peer = dmPeerFromMessage(msg);
    if (!peer || !peer.accountId) return;
    const t = ensureDmThread(peer);
    const added = pushUnique(t.messages, msg);
    if (added && !isMe(msg.from?.accountId) && activeDmKey !== peer.accountId) {
      incDmUnread(t.peer);
    }
  }
  renderChatMounts();
}

export function initChat(): void {
  if (inited || typeof document === 'undefined') return;
  inited = true;
  loadDmUnreadState();
  net().on('chat:message', (ev: any) => {
    try { handleIncoming(ev.msg as ChatMessage); } catch { /* ignore */ }
  });
  net().onStatus((s) => {
    if (s === 'online') {
      void loadChatHistory('global', { silent: true });
    }
  });
  if (net().status === 'online') void loadChatHistory('global', { silent: true });
  // periodic local prune
  window.setInterval(() => { pruneLocal(); renderChatMounts(); }, 5 * 60 * 1000);
  // notify listeners once after loading persisted unread state
  notifyDmUnreadChanged();
}

export async function loadChatHistory(scope: ChatScope, opts: { roomId?: string; withAccountId?: string; withQuery?: string; peer?: DmPeer; silent?: boolean } = {}): Promise<void> {
  if (net().status !== 'online') {
    if (!opts.silent) toast('Нужна онлайн-связь для чата', 'err');
    return;
  }
  try {
    let res: Record<string, unknown>;
    if (scope === 'global') {
      res = await net().chatHistory({ scope: 'global', limit: 120 });
    } else if (scope === 'room') {
      const roomId = String(opts.roomId || '').toUpperCase();
      if (!roomId) return;
      res = await net().chatHistory({ scope: 'room', roomId, limit: 120 });
    } else {
      const peer = opts.peer;
      const withAccountId = opts.withAccountId || peer?.accountId || '';
      const withQuery = opts.withQuery || (peer?.name ? peer.name : '');
      if (!withAccountId && !withQuery) return;
      if (peer && peer.accountId) ensureDmThread(peer);
      res = await net().chatHistory({ scope: 'dm', withAccountId: withAccountId || undefined, withQuery: withQuery || undefined, limit: 120 });
    }
    if ((res as any)?.error) {
      if (!opts.silent) toast(errorText(String((res as any).error)), 'err');
      return;
    }
    const msgs = Array.isArray((res as any).messages) ? ((res as any).messages as ChatMessage[]) : [];
    for (const m of msgs) handleIncoming(m);
    // mark loaded (avoid refetch loops)
    if (scope === 'global') loadedHistory.add('global');
    if (scope === 'room') loadedHistory.add(`room:${String(opts.roomId||'').toUpperCase()}`);
    if (scope === 'dm') {
      const pid = opts.peer?.accountId || opts.withAccountId || '';
      if (pid) loadedHistory.add(`dm:${pid}`);
    }
  } catch {
    if (!opts.silent) toast('Не удалось загрузить чат', 'err');
  }
}

function formatTime(ts: number): string {
  try {
    const d = new Date(ts);
    return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  } catch { return ''; }
}

function renderTextWithMentions(text: string): string {
  const s = esc(text);
  // mentions: @#TAG, @web:..., @nick (letters/numbers/_/.-)
  const re = /(^|[\s(])(@[#A-Za-z0-9_:\-\.А-Яа-яЁё]+)/g;
  return s.replace(re, (_m, pre, token) => {
    const q = String(token).slice(1);
    return `${pre}<button type="button" class="chat-mention" data-action="chat-open-dm" data-query="${esc(q)}">${esc(token)}</button>`;
  });
}

function msgAuthorLabel(m: ChatMessage): string {
  const name = m.from?.name || 'Игрок';
  const tag = (m.from as any)?.tag ? String((m.from as any).tag) : '';
  return tag ? `${name} #${tag}` : name;
}

function displayUserLabel(name?: string | null, tag?: string | null, _accountId?: string | null): string {
  const n = String(name || 'Игрок').trim() || 'Игрок';
  const t = String(tag || '').trim().replace(/^#/, '').toUpperCase();
  return t ? `${n} #${t}` : n;
}

function renderMessages(list: ChatMessage[], emptyText: string): string {
  pruneLocal();
  const msgs = list.filter((m) => m.createdAt >= now24hCutoff()).slice(-120);
  if (!msgs.length) return `<div class="chat-empty muted">${esc(emptyText)}</div>`;
  return msgs.map((m) => {
    const mine = isMe(m.from?.accountId);
    const dmTo = m.scope === 'dm' && m.to ? ` <span class="chat-dm-arrow">→</span> <span class="chat-to">${esc(m.to.name || '')}</span>` : '';
    return `<div class="chat-msg ${mine ? 'is-me' : ''}">
      <div class="chat-msg-meta">
        <button type="button" class="chat-author" data-action="chat-open-dm" data-query="${esc(m.from?.accountId || '')}" data-name="${esc(m.from?.name || '')}" title="Написать в личку">${esc(msgAuthorLabel(m))}</button>${dmTo}
        <span class="chat-time">${esc(formatTime(m.createdAt))}</span>
      </div>
      <div class="chat-msg-text">${renderTextWithMentions(m.text || '')}</div>
    </div>`;
  }).join('');
}

export function renderGlobalChatHtml(mountId = 'chat-global-mount'): string {
  return `
    <section class="portal-card chat-card chat-card-global" id="${esc(mountId)}">
      <div class="card-head-row">
        <h2 class="card-title">${icon('news', 18)}<span>Глобальный чат</span></h2>
        <div class="chat-head-actions">
          <button class="cta cta-ghost small" data-action="chat-history" data-scope="global" title="Обновить">${icon('refresh', 14)}</button>
        </div>
      </div>
      <div class="chat-messages" id="chat-global-messages">${renderMessages(globalMessages, net().status === 'online' ? 'Пока нет сообщений. Напиши первым!' : 'Подключись к сети, чтобы увидеть глобальный чат.')}</div>
      <form class="chat-compose" data-chat-form="send" data-scope="global">
        <input class="dom-input chat-input" name="text" maxlength="500" placeholder="Сообщение всем… (упомяни @ник или @#код)" autocomplete="off" ${net().status === 'online' ? '' : 'disabled'} />
        <button class="cta cta-primary small chat-send" type="submit" ${net().status === 'online' ? '' : 'disabled'}>Отправить</button>
      </form>
      <div class="muted chat-hint">Сообщения хранятся до 24 часов. Нажми на @упоминание, чтобы открыть личку.</div>
    </section>`;
}

export function renderRoomChatHtml(roomId: string, mountId = 'chat-room-mount'): string {
  const rid = String(roomId || '').toUpperCase();
  const list = roomMessagesById.get(rid) || [];
  const inRoom = !!rid;
  return `
    <section class="portal-card chat-card chat-card-room" id="${esc(mountId)}" data-room-id="${esc(rid)}">
      <div class="card-head-row">
        <h2 class="card-title">${icon('users', 18)}<span>Чат стола</span></h2>
        <div class="chat-head-actions">
          <button class="cta cta-ghost small" data-action="chat-history" data-scope="room" data-room-id="${esc(rid)}" title="Обновить" ${inRoom ? '' : 'disabled'}>${icon('refresh', 14)}</button>
        </div>
      </div>
      <div class="chat-messages" id="chat-room-messages" data-room-id="${esc(rid)}">${renderMessages(list, 'Чат стола пуст. Поздоровайся с игроками!')}</div>
      <form class="chat-compose" data-chat-form="send" data-scope="room" data-room-id="${esc(rid)}">
        <input class="dom-input chat-input" name="text" maxlength="500" placeholder="Сообщение в комнату…" autocomplete="off" ${net().status === 'online' && inRoom ? '' : 'disabled'} />
        <button class="cta cta-primary small chat-send" type="submit" ${net().status === 'online' && inRoom ? '' : 'disabled'}>Отправить</button>
      </form>
      <div class="muted chat-hint">Чат комнаты виден игрокам за столом. Сообщения до 24 часов.</div>
    </section>`;
}

export function renderDmChatHtml(mountId = 'chat-dm-mount'): string {
  const peer = activeDmPeer;
  const msgs = peer ? (dmThreads.get(peer.accountId)?.messages || []) : [];
  const title = peer ? `Личные сообщения: ${esc(peer.name)}${peer.tag ? ` <span class="id-code id-code-inline">#${esc(String(peer.tag).replace(/^#/,'').toUpperCase())}</span>` : ''}` : 'Личные сообщения';
  const empty = peer ? 'История пуста. Напишите сообщение.' : 'Выберите друга или откройте диалог по @ник/#код/ID.';
  const disabled = !(net().status === 'online');
  const dmUnreadTotal = getDmUnreadTotal();
  return `
    <section class="portal-card chat-card chat-card-dm" id="${esc(mountId)}">
      <div class="card-head-row">
        <h2 class="card-title">${icon('invite', 18)}<span>${title}</span>${dmUnreadTotal > 0 ? ` <span class="badge-inline chat-unread-badge" title="Непрочитанные личные сообщения">${dmUnreadTotal}</span>` : ''}</h2>
        <div class="chat-head-actions">
          ${peer ? `<button class="cta cta-ghost small" data-action="chat-history" data-scope="dm" data-account-id="${esc(peer.accountId)}" title="Обновить">${icon('refresh', 14)}</button>` : ''}
        </div>
      </div>
      <form class="chat-dm-target" data-chat-form="open-dm">
        <input class="dom-input chat-input" name="target" maxlength="64" placeholder="Открыть ЛС: @ник, #код или ID" value="${peer ? esc(peer.name) : ''}" autocomplete="off" ${disabled ? 'disabled' : ''} />
        <button class="cta cta-secondary small" type="submit" ${disabled ? 'disabled' : ''}>Открыть</button>
      </form>
      <div class="chat-messages" id="chat-dm-messages">${renderMessages(msgs, empty)}</div>
      <form class="chat-compose" data-chat-form="send" data-scope="dm" ${peer ? `data-account-id="${esc(peer.accountId)}"` : ''}>
        <input class="dom-input chat-input" name="text" maxlength="500" placeholder="${peer ? `Сообщение для ${esc(peer.name)}…` : 'Сначала откройте диалог'}" autocomplete="off" ${(!peer || disabled) ? 'disabled' : ''} />
        <button class="cta cta-primary small chat-send" type="submit" ${(!peer || disabled) ? 'disabled' : ''}>Отправить</button>
      </form>
      <div class="muted chat-hint">Личные сообщения по @ник, #коду или ID аккаунта. Сообщения до 24 часов.</div>
    </section>`;
}

function scrollChatToBottom(el: HTMLElement | null): void {
  if (!el) return;
  try { el.scrollTop = el.scrollHeight; } catch {}
}

export function renderChatMounts(): void {
  if (typeof document === 'undefined') return;
  const online = net().status === 'online';
  const g = $('chat-global-messages');
  if (g) { g.innerHTML = renderMessages(globalMessages, online ? 'Пока нет сообщений. Напиши первым!' : 'Подключись к сети, чтобы увидеть глобальный чат.'); scrollChatToBottom(g); }
  const dm = $('chat-dm-messages');
  if (dm) {
    const peer = activeDmPeer;
    const msgs = peer ? (dmThreads.get(peer.accountId)?.messages || []) : [];
    dm.innerHTML = renderMessages(msgs, peer ? 'История пуста. Напишите сообщение.' : 'Выберите друга или откройте диалог по @ник/#код/ID.');
    scrollChatToBottom(dm);
  }
  // update DM unread badge in header (if DM card is mounted but not fully re-rendered)
  document.querySelectorAll<HTMLElement>('.chat-card-dm .chat-unread-badge').forEach((el) => {
    const total = getDmUnreadTotal();
    if (total > 0) { el.hidden = false; el.textContent = String(total); }
    else { el.remove(); }
  });
  // if badge missing but should exist, do a light refresh by injecting into DM card title
  if (getDmUnreadTotal() > 0) {
    document.querySelectorAll<HTMLElement>('.chat-card-dm .card-title').forEach((el) => {
      if (!el.querySelector('.chat-unread-badge')) {
        const b = document.createElement('span');
        b.className = 'badge-inline chat-unread-badge';
        b.title = 'Непрочитанные личные сообщения';
        b.textContent = String(getDmUnreadTotal());
        el.appendChild(b);
      }
    });
  }
  const roomEls = document.querySelectorAll<HTMLElement>('#chat-room-messages[data-room-id]');
  roomEls.forEach((el) => {
    const rid = String(el.dataset.roomId || '').toUpperCase();
    const msgs = roomMessagesById.get(rid) || [];
    el.innerHTML = renderMessages(msgs, 'Чат стола пуст. Поздоровайся с игроками!');
    scrollChatToBottom(el);
  });

  // sync form enabled/disabled states (pages may render while offline/connecting)
  document.querySelectorAll<HTMLFormElement>('form[data-chat-form="send"][data-scope="global"]').forEach((form) => {
    form.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement>('input, button, textarea').forEach((el) => { el.disabled = !online; });
  });
  document.querySelectorAll<HTMLFormElement>('form[data-chat-form="send"][data-scope="room"]').forEach((form) => {
    const rid = String(form.dataset.roomId || '').trim();
    const enabled = online && !!rid;
    form.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement>('input, button, textarea').forEach((el) => { el.disabled = !enabled; });
  });
  document.querySelectorAll<HTMLFormElement>('form[data-chat-form="open-dm"]').forEach((form) => {
    form.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement>('input, button, textarea').forEach((el) => { el.disabled = !online; });
  });
  document.querySelectorAll<HTMLFormElement>('form[data-chat-form="send"][data-scope="dm"]').forEach((form) => {
    const peer = activeDmPeer;
    const enabled = online && !!peer;
    const input = form.querySelector<HTMLInputElement>('input[name="text"], textarea[name="text"]');
    if (input) {
      input.disabled = !enabled;
      input.placeholder = peer ? `Сообщение для ${peer.name}…` : 'Сначала откройте диалог';
    }
    form.querySelectorAll<HTMLButtonElement>('button[type="submit"], .chat-send').forEach((btn) => { btn.disabled = !enabled; });
  });
}

export async function openDmByQuery(query: string, opts: { sendPrefill?: string } = {}): Promise<void> {
  const q = String(query || '').trim().replace(/^@/, '');
  if (!q) return;
  if (net().status !== 'online') { toast('Нужна онлайн-связь для личных сообщений', 'err'); return; }
  // Try to resolve via history fetch (server resolves target); also optimistically set peer if query looks like known accountId? server will return messages and we can infer peer from them
  // We don't have a dedicated "resolve user" command; use chat:history dm with withQuery
  const res = await net().chatHistory({ scope: 'dm', withQuery: q, limit: 120 });
  if ((res as any)?.error) { toast(errorText(String((res as any).error)), 'err'); return; }
  const msgs = Array.isArray((res as any).messages) ? ((res as any).messages as ChatMessage[]) : [];
  let peer: DmPeer | null = null;
  // infer peer from messages
  for (const m of msgs) {
    const p = dmPeerFromMessage(m);
    if (p && p.accountId && !isMe(p.accountId)) { peer = p; break; }
  }
  // if no history, we still need a peer target to send; ask server by sending? not possible. Try to set a placeholder peer using query as name/accountId guess for UI, but sending must go through withQuery/accountId.
  // Better: attempt to store minimal peer info if query is an accountId-like token we can keep; but to be robust, keep active target query.
  // We'll support activeDmPeer being null-but-with-targetQuery by storing separately.
  if (peer) {
    setActiveDmPeer(peer);
  } else {
    // no messages yet: create a synthetic peer shell so UI can send by query
    const synthetic: DmPeer & { query?: string } = { accountId: q.startsWith('web:') || q.length > 12 ? q : `q:${q}`, name: q, tag: q.startsWith('#') ? q.replace(/^#/, '') : undefined } as any;
    // if it looks like a tag-only query, keep as query target
    setActiveDmPeer(synthetic);
    (activeDmPeer as any)._query = q;
  }
  for (const m of msgs) handleIncoming(m);
  const resolvedPeerId = activeDmPeer?.accountId && !String(activeDmPeer.accountId).startsWith('q:') ? activeDmPeer.accountId : peer?.accountId;
  if (resolvedPeerId) markDmRead(resolvedPeerId);
  renderDmPanelFull();
  if (opts.sendPrefill) {
    const inp = document.querySelector<HTMLInputElement>('#chat-dm-mount input[name="text"], .chat-card-dm input[name="text"]');
    if (inp) { inp.value = opts.sendPrefill; inp.focus(); }
  }
}

export function openDmWithPeer(peer: DmPeer): void {
  if (!peer || !peer.accountId) return;
  setActiveDmPeer(peer);
  markDmRead(peer.accountId);
  void loadChatHistory('dm', { peer, silent: true });
  renderDmPanelFull();
}

function renderDmPanelFull(): void {
  const mount = $('chat-dm-mount');
  if (mount) {
    const parent = mount.parentElement;
    if (parent) {
      // replace whole card to update title/disabled state
      const html = renderDmChatHtml('chat-dm-mount');
      const tmp = document.createElement('div');
      tmp.innerHTML = html;
      const next = tmp.firstElementChild;
      if (next) { mount.replaceWith(next); renderChatMounts(); return; }
    }
  }
  renderChatMounts();
}

export async function sendChatFromForm(form: HTMLFormElement): Promise<void> {
  if (net().status !== 'online') { toast('Нужна онлайн-связь для чата', 'err'); return; }
  const scope = (form.dataset.scope || '') as ChatScope;
  const input = form.querySelector<HTMLInputElement>('input[name="text"], textarea[name="text"]');
  const raw = String(input?.value || '').trim();
  if (!raw) return;

  // convenience: "/w @nick msg" or "/msg @nick msg" from any scope -> DM
  const dmCmd = raw.match(/^\/(?:w|msg|dm|pm)\s+(@?\S+)\s+([\s\S]+)/i);
  if (dmCmd) {
    const target = dmCmd[1];
    const text = dmCmd[2].trim();
    if (!text) return;
    const res = await net().chatSend({ scope: 'dm', text, toQuery: target });
    if ((res as any)?.error) { toast(errorText(String((res as any).error)), 'err'); return; }
    if (input) input.value = '';
    const msg = (res as any).message as ChatMessage | undefined;
    if (msg) handleIncoming(msg);
    // open that DM thread if possible
    const peer = msg ? dmPeerFromMessage(msg) : null;
    if (peer) openDmWithPeer(peer);
    return;
  }

  try {
    let res: Record<string, unknown>;
    if (scope === 'global') {
      res = await net().chatSend({ scope: 'global', text: raw });
    } else if (scope === 'room') {
      const roomId = String(form.dataset.roomId || '').toUpperCase();
      if (!roomId) { toast('Комната не найдена', 'err'); return; }
      res = await net().chatSend({ scope: 'room', roomId, text: raw });
    } else if (scope === 'dm') {
      const peer = activeDmPeer;
      const q = (peer as any)?._query || peer?.accountId || peer?.name || '';
      if (!q) { toast('Выберите получателя', 'err'); return; }
      const payload: any = { scope: 'dm', text: raw };
      if (peer?.accountId && !String(peer.accountId).startsWith('q:')) payload.toAccountId = peer.accountId;
      else payload.toQuery = String(q).replace(/^@/, '');
      res = await net().chatSend(payload);
    } else {
      return;
    }
    if ((res as any)?.error) { toast(errorText(String((res as any).error)), 'err'); return; }
    if (input) input.value = '';
    const msg = (res as any).message as ChatMessage | undefined;
    if (msg) {
      handleIncoming(msg);
      if (msg.scope === 'dm') {
        const p = dmPeerFromMessage(msg);
        if (p) {
          setActiveDmPeer(p);
          if (p.accountId && !String(p.accountId).startsWith('q:')) markDmRead(p.accountId);
          renderDmPanelFull();
        }
      }
    }
  } catch {
    toast('Не удалось отправить сообщение', 'err');
  }
}

export async function handleChatAction(action: string, el: HTMLElement): Promise<boolean> {
  if (action === 'chat-history') {
    const scope = (el.dataset.scope || '') as ChatScope;
    if (scope === 'global') await loadChatHistory('global');
    else if (scope === 'room') await loadChatHistory('room', { roomId: el.dataset.roomId || '' });
    else if (scope === 'dm') await loadChatHistory('dm', { withAccountId: el.dataset.accountId || undefined, withQuery: el.dataset.query || undefined, peer: activeDmPeer || undefined });
    return true;
  }
  if (action === 'chat-open-dm') {
    const q = el.dataset.query || el.dataset.accountId || el.dataset.name || '';
    if (q) await openDmByQuery(q);
    return true;
  }
  return false;
}

export function bindChatDelegation(root: Document | HTMLElement = document): void {
  // submit forms
  root.addEventListener('submit', (e) => {
    const form = (e.target as HTMLElement | null)?.closest('form[data-chat-form="send"]') as HTMLFormElement | null;
    if (form) { e.preventDefault(); void sendChatFromForm(form); return; }
    const dmForm = (e.target as HTMLElement | null)?.closest('form[data-chat-form="open-dm"]') as HTMLFormElement | null;
    if (dmForm) {
      e.preventDefault();
      const inp = dmForm.querySelector<HTMLInputElement>('input[name="target"]');
      const q = String(inp?.value || '').trim();
      if (q) void openDmByQuery(q);
    }
  });
}

export async function ensureRoomChat(roomId: string): Promise<void> {
  const rid = String(roomId || '').toUpperCase();
  if (!rid) return;
  if (!roomMessagesById.has(rid)) roomMessagesById.set(rid, []);
  if (!loadedHistory.has(`room:${rid}`)) await loadChatHistory('room', { roomId: rid, silent: true });
  renderChatMounts();
}

export function getGlobalMessages(): ChatMessage[] { return globalMessages; }

export function getDmThreadMessages(accountId: string): ChatMessage[] {
  const id = String(accountId || '').trim();
  if (!id) return [];
  pruneLocal();
  const t = dmThreads.get(id);
  return t ? [...t.messages] : [];
}

export function getRecentChatRecipients(limit = 30): Array<DmPeer & { source: 'global' | 'room' | 'dm'; lastAt: number }> {
  pruneLocal();
  const cutoff = now24hCutoff();
  const byId = new Map<string, DmPeer & { source: 'global' | 'room' | 'dm'; lastAt: number }>();

  const upsert = (peer: DmPeer | null | undefined, source: 'global' | 'room' | 'dm', at: number) => {
    if (!peer || !peer.accountId || isMe(peer.accountId)) return;
    const id = String(peer.accountId);
    const prev = byId.get(id);
    // Prefer DM as source label if we have it, but keep latest timestamp
    if (!prev || at >= prev.lastAt) {
      byId.set(id, { accountId: id, name: peer.name || 'Игрок', tag: peer.tag, source: prev?.source === 'dm' ? 'dm' : source, lastAt: at });
    } else if (source === 'dm') {
      prev.source = 'dm';
    }
  };

  for (const t of dmThreads.values()) {
    const last = t.messages[t.messages.length - 1];
    if (last) upsert(t.peer, 'dm', last.createdAt);
  }

  for (const m of globalMessages) {
    if (m.createdAt < cutoff) continue;
    upsert(m.from ? { accountId: m.from.accountId, name: m.from.name, tag: (m.from as any).tag } : null, 'global', m.createdAt);
  }
  for (const arr of roomMessagesById.values()) {
    for (const m of arr) {
      if (m.createdAt < cutoff) continue;
      upsert(m.from ? { accountId: m.from.accountId, name: m.from.name, tag: (m.from as any).tag } : null, 'room', m.createdAt);
    }
  }

  return [...byId.values()]
    .sort((a, b) => b.lastAt - a.lastAt)
    .slice(0, Math.max(1, Math.min(100, limit)));
}
