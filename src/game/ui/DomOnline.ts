import { ONLINE, SMASH, BARE_HAND_POWER } from '../Constants';
import { session } from '../State';
import { getBita } from '../data/Bitas';
import { getChip } from '../data/Chips';
import { addChips, spendChips, uniqueChips } from '../systems/Economy';
import { questEvent } from '../systems/Quests';
import { expectedFlips } from '../systems/MatchEngine';
import { net } from '../net/Net';
import { errorText, type MatchResult, type OnlineMatchView, type RoomState, type RoomSummary, type SmashReport } from '../net/Protocol';
import { shareRoom, startParam } from '../net/Telegram';
import { audio } from './Audio';
import { icon } from './Icons';
import { renderRoomChatHtml, ensureRoomChat } from './Chat';
import { isFriend } from '../systems/Friends';

const PM_MIN = SMASH.POWER_MULT_MIN;
const PM_MAX = SMASH.POWER_MULT_MAX;
const PULL_MAX_PX = 240;
const PULL_MIN_FIRE_PX = 6;

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}
function clamp(v: number, min: number, max: number): number { return Math.max(min, Math.min(max, v)); }
function $(id: string): HTMLElement | null { return document.getElementById(id); }

function portalGo(view: string): void {
  try { (window as any).CHIPS_PORTAL?.go(view); } catch { /* ignore */ }
}
function refreshPortal(): void {
  try { (window as any).CHIPS_PORTAL?.refresh?.(); } catch { /* ignore */ }
}

let wired = false;
let rooms: RoomSummary[] = [];
let room: RoomState | null = null;
let match: OnlineMatchView | null = null;
let matchResult: MatchResult | null = null;
let antePaidFor: string | null = null;
let wonAppliedFor: string | null = null;

// smash UI state
let pulling = false;
let pull: { id: number; x0: number; y0: number; x: number; y: number } | null = null;
let aimT = 0.5;
let pm: number = SMASH.POWER_MULT_DEFAULT;
let globalInputBound = false;

function myId(): string {
  return net().accountId || net().clientId || '';
}

function showToastLocal(msg: string, kind: 'info' | 'ok' | 'err' = 'info'): void {
  try {
    const gp = (window as any).__chipsShowToast;
    if (typeof gp === 'function') { gp(msg, kind); return; }
  } catch { /* ignore */ }
  let el = $('dom-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'dom-toast';
    el.className = 'dom-toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.dataset.kind = kind;
  el.classList.add('is-show');
  window.setTimeout(() => el?.classList.remove('is-show'), 2600);
}

function ensureConnected(): void {
  if (net().status === 'online' || net().status === 'connecting') return;
  net().connect({ name: session.profile.name, bitaId: session.profile.equippedBita });
}

function ensureLoop(): void {
  // no-op: drag-pull input does not use an oscillation loop
}

export function initOnlinePlay(): void {
  if (wired) return;
  wired = true;

  net().on('rooms', (ev) => {
    rooms = ev.rooms || [];
    renderOnlinePage();
  });
  net().on('room:joined', (ev) => {
    room = ev.room;
    match = null;
    matchResult = null;
    antePaidFor = null;
    wonAppliedFor = null;
    renderOnlinePage();
    renderRoomPage();
    portalGo('room');
  });
  net().on('room:state', (ev) => {
    room = ev.room;
    if (room.status === 'waiting') {
      match = null;
      matchResult = null;
      antePaidFor = null;
      wonAppliedFor = null;
    }
    renderOnlinePage();
    renderRoomPage();
  });
  net().on('room:kicked', () => {
    room = null; match = null; matchResult = null; antePaidFor = null; wonAppliedFor = null;
    portalGo('online');
    showToastLocal('Вас убрали со стола', 'err');
    renderOnlinePage(); renderRoomPage();
  });
  net().on('match:start', (ev) => {
    match = ev.match;
    matchResult = null;
    if (room) room.status = 'playing';
    payAnte();
    renderRoomPage();
    announceTurn();
  });
  net().on('match:sync', (ev) => {
    match = ev.match;
    matchResult = ev.result;
    if (match?.status === 'active') payAnte();
    renderRoomPage();
  });
  net().on('match:smash', (ev) => {
    const reports = ev.reports || [];
    if ($('om-stack')) {
      animateOnlineSmash(reports);
      playSmashFeedback(reports);
      window.setTimeout(() => {
        match = ev.state;
        renderRoomPage();
      }, 900);
    } else {
      match = ev.state;
      renderRoomPage();
      playSmashFeedback(reports);
    }
  });
  net().on('match:end', (ev) => {
    matchResult = ev.result;
    if (match) match.status = 'finished';
    settleOnline();
    renderRoomPage();
  });
  net().on('error', (ev) => {
    showToastLocal(errorText((ev as any).code), 'err');
  });
  net().on('wallet:grant', () => {
    renderOnlinePage();
    renderRoomPage();
    refreshPortal();
  });
  net().onStatus(() => {
    renderOnlinePage();
    renderRoomPage();
  });

  ensureLoop();
}

export function onEnterOnlineView(): void {
  initOnlinePlay();
  ensureConnected();
  net().watchRooms();
  renderOnlinePage();
  const code = startParam().replace(/^room_/i, '').toUpperCase();
  if (code && /^[A-Z0-9]{3,8}$/.test(code)) {
    void tryJoinByCode(code);
  }
}

export function onEnterRoomView(): void {
  initOnlinePlay();
  ensureConnected();
  if (!room) void net().syncRoom();
  renderRoomPage();
}

async function tryJoinByCode(code: string, password?: string): Promise<void> {
  ensureConnected();
  if (net().status !== 'online') {
    showToastLocal('Подключаемся к серверу…', 'info');
    window.setTimeout(() => {
      void net().joinRoom(code, password).then((res) => {
        if (res.error) showToastLocal(errorText(res.error as string), 'err');
      });
    }, 900);
    return;
  }
  const res = await net().joinRoom(code, password);
  if (res.error) showToastLocal(errorText(res.error as string), 'err');
}

function payAnte(): void {
  if (!room || !match || match.status !== 'active') return;
  if (antePaidFor === room.id) return;
  antePaidFor = room.id;
  spendChips(session.profile, room.stake);
  session.save();
  refreshPortal();
}

function settleOnline(): void {
  if (!room || !matchResult) return;
  const key = `${room.id}:${matchResult.turns}`;
  if (wonAppliedFor === key) return;
  wonAppliedFor = key;
  const me = myId();
  const mine = matchResult.summary.find((s) => s.id === me);
  if (mine && mine.won > 0) {
    const wonNow = matchResult.winners.some((i) => matchResult!.summary[i]?.id === me);
    addChips(session.profile, mine.won);
    session.profile.stats.chipsWon += mine.won;
    session.profile.stats.gamesPlayed += 1;
    if (wonNow) {
      session.profile.stats.gamesWon += 1;
      questEvent(session.profile, 'wins', 1);
      questEvent(session.profile, 'flips', mine.won);
    }
    void net().submitScore(uniqueChips(session.profile), session.profile.stats.gamesWon);
    session.save();
    refreshPortal();
  }
}

function announceTurn(): void {
  if (!match) return;
  const cur = match.players[match.current];
  if (!cur) return;
  const mine = cur.id === myId();
  try { audio.turn?.(); } catch { /* ignore */ }
  const inToss = isOnlineTossActive(match);
  if (inToss) {
    showToastLocal(mine ? 'Жеребьёвка: киньте фишку!' : `Жеребьёвка: ${cur.name} кидает фишку`, mine ? 'ok' : 'info');
  } else {
    showToastLocal(mine ? '⚡ Ваш ход!' : `Ходит ${cur.name}`, mine ? 'ok' : 'info');
  }
}

export function renderOnlinePage(): void {
  const host = $('page-online');
  if (!host) return;
  initOnlinePlay();
  const status = net().status;
  const statusLabel = status === 'online' ? 'онлайн' : status === 'connecting' ? 'подключение…' : 'нет связи';
  const sortedRooms = [...rooms];

  host.innerHTML = `
    <div class="page-head page-head-simple">
      <div>
        <p class="eyebrow">Онлайн</p>
        <h1 class="page-title">${icon('online', 30)}<span>Онлайн-столы</span></h1>
        <p class="page-lead">Создавай стол, приглашай друзей и играй в реальном времени. Статус: <strong>${esc(statusLabel)}</strong>.</p>
      </div>
      <div class="page-actions">
        <button class="cta cta-secondary" data-action="online-refresh">${icon('refresh', 16)}<span>Обновить</span></button>
        <button class="cta cta-primary" data-action="online-create-open">${icon('plus', 16)}<span>Создать стол</span></button>
      </div>
    </div>

    <div class="online-layout">
      <section class="portal-card online-rooms-card has-window-bg" style="--window-bg-image: url('/assets/portal/online-banner.webp'); --window-bg-opacity: 0.14; --window-bg-overlay: linear-gradient(180deg, rgba(12,12,11,.80), rgba(12,12,11,.92));">
        <div class="card-head-row">
          <h2 class="card-title">${icon('globe', 18)}<span>Открытые столы</span></h2>
          <span class="badge-inline">${sortedRooms.length}</span>
        </div>
        <p class="muted" style="margin:0 0 10px">Список столов, которые сейчас открыты и ждут игроков (с паролем 🔒 и без).</p>
        <div class="list-cards rooms-list">
          ${sortedRooms.length ? sortedRooms.map((r) => `
            <div class="list-card room-card">
              <div class="list-card-main">
                <strong>${esc(r.name)} ${r.locked ? '🔒' : ''}</strong>
                <div class="muted">Хост: ${esc(r.hostName)} · ${r.players}/${r.maxPlayers} · ставка ${r.stake} 🪙 · ${r.status === 'playing' ? 'идёт игра' : 'ожидание'}${r.locked ? ' · вход по паролю' : ''}</div>
              </div>
              <div class="list-card-actions">
                <button class="cta cta-primary small" data-action="online-join" data-id="${esc(r.id)}" data-locked="${r.locked ? '1' : '0'}">${icon('play', 14)}<span>Войти</span></button>
              </div>
            </div>`).join('') : `<div class="empty-note"><img src="/assets/portal/empty-state-yard.webp" alt="" class="empty-state-art" loading="lazy" decoding="async" onerror="this.remove()">${icon('info', 14)} Сейчас нет открытых столов. Создай свой стол — с паролем или без — и он появится здесь.</div>`}
        </div>
      </section>

      <aside class="online-side">
        <section class="portal-card">
          <h2 class="card-title">${icon('invite', 18)}<span>Вход по коду</span></h2>
          <p class="muted">Если друг прислал код или ссылку — введи код стола.</p>
          <div class="inline-form">
            <input id="online-code" class="dom-input" placeholder="КОД СТОЛА" maxlength="12" />
            <button class="cta cta-secondary" data-action="online-join-code">${icon('play', 14)}<span>Войти</span></button>
          </div>
        </section>
        <section class="portal-card">
          <h2 class="card-title">${icon('users', 18)}<span>Текущая комната</span></h2>
          ${room ? `<p class="muted">Ты в столе: <strong>${esc(room.name)}</strong> (${room.players.length}/${room.maxPlayers})</p><button class="cta cta-primary full" style="margin-top:10px" data-action="go-view" data-view="room">${icon('play', 14)}<span>Открыть комнату</span></button>`
            : `<p class="muted">Ты сейчас не за столом.</p><button class="cta cta-ghost full" style="margin-top:10px" data-action="go-view" data-view="room">${icon('info', 14)}<span>Открыть комнату</span></button>`}
        </section>
      </aside>
    </div>

    <div id="online-create-modal" class="dom-modal" aria-hidden="true">
      <div class="dom-modal-card">
        <div class="modal-head"><h3>${icon('plus', 16)}<span>Создать стол</span></h3><button class="icon-btn small" data-action="online-create-close">✕</button></div>
        <label>Название<input id="create-name" class="dom-input" value="Стол ${esc(session.profile.name)}" maxlength="24" /></label>
        <label>Ставка (🪙)<input id="create-stake" class="dom-input" type="number" value="100" min="1" max="${ONLINE.MAX_STAKE}" /></label>
        <div class="preset-row">
          ${ONLINE.STAKE_PRESETS.map((v) => `<button class="chip-pick small" data-action="online-stake-preset" data-value="${v}">${v}</button>`).join('')}
        </div>
        <label>Игроков<input id="create-max" class="dom-input" type="number" value="4" min="2" max="10" /></label>
        <label>Пароль (необязательно)<input id="create-pass" class="dom-input" maxlength="32" placeholder="без пароля" /></label>
        <label class="check"><input id="create-public" type="checkbox" checked /> Публичный стол</label>
        <div class="modal-actions">
          <button class="cta cta-primary" data-action="online-create-submit">${icon('plus', 14)}<span>Создать</span></button>
          <button class="cta cta-ghost" data-action="online-create-close">Отмена</button>
        </div>
      </div>
    </div>
  `;
}

export function renderRoomPage(): void {
  const host = $('page-room');
  if (!host) return;
  initOnlinePlay();
  const status = net().status;
  const statusLabel = status === 'online' ? 'онлайн' : status === 'connecting' ? 'подключение…' : 'нет связи';

  if (!room) {
    host.innerHTML = `
      <div class="page-head page-head-simple">
        <div><p class="eyebrow">Комната</p><h1 class="page-title">${icon('users', 30)}<span>Комната</span></h1><p class="page-lead">Ты не за столом. Статус: ${esc(statusLabel)}.</p></div>
        <div class="page-actions"><button class="cta cta-primary" data-action="go-view" data-view="online">${icon('online', 16)}<span>К столам</span></button></div>
      </div>
      <div class="portal-card"><div class="empty-note"><img src="/assets/portal/empty-state-yard.webp" alt="" class="empty-state-art" loading="lazy" decoding="async" onerror="this.remove()">${icon('info', 14)} Создай стол или присоединись к существующему в разделе «Онлайн».</div></div>`;
    return;
  }

  if (room.status === 'waiting') {
    renderWaitingRoom(host);
  } else {
    renderOnlineMatch(host);
  }
  if (room?.id) { void ensureRoomChat(room.id); }
}

function renderWaitingRoom(host: HTMLElement): void {
  if (!room) return;
  const you = myId();
  const isHost = room.hostId === you;
  host.innerHTML = `
    <div class="page-head page-head-simple">
      <div>
        <p class="eyebrow">Комната · ожидание</p>
        <h1 class="page-title">${icon('users', 30)}<span>${esc(room.name)}</span></h1>
        <p class="page-lead">Код: <strong>${esc(room.id)}</strong> · Ставка ${room.stake} 🪙 · ${room.players.length}/${room.maxPlayers} · ${room.locked ? '🔒' : 'открыт'}</p>
      </div>
      <div class="page-actions">
        ${isHost ? `<button class="cta cta-primary" data-action="room-start">${icon('play', 16)}<span>Старт</span></button>` : ''}
        <button class="cta cta-secondary" data-action="room-invite">${icon('invite', 16)}<span>Пригласить</span></button>
        <button class="cta cta-ghost" data-action="room-leave">${icon('leave', 16)}<span>Выйти</span></button>
      </div>
    </div>
    <div class="room-layout">
      <section class="portal-card room-players-card">
        <h2 class="card-title">${icon('users', 18)}<span>Игроки</span></h2>
        <div class="list-cards">
          ${(room.players || []).map((pl) => {
            const isMe = pl.id === you;
            const canKick = isHost && !isMe && !pl.isHost;
            const canFriend = !isMe && !pl.isBot && pl.name;
            let friendBtn = '';
            if (canFriend) {
              if (isFriend(session.profile, pl.name)) {
                friendBtn = `<span class="badge-inline">Друг</span>`;
              } else if (net().status === 'online' && pl.id) {
                friendBtn = `<button class="cta cta-secondary small" data-action="friend-request-send" data-account-id="${esc(pl.id)}" data-name="${esc(pl.name)}">Заявка</button>`;
              } else {
                friendBtn = `<button class="cta cta-secondary small" data-action="friend-add" data-name="${esc(pl.name)}">В друзья</button>`;
              }
            }
            const nameBtn = pl.isBot
              ? esc(pl.name || 'Игрок')
              : `<button type="button" class="player-name-btn" data-action="player-menu-open" data-account-id="${esc(pl.id || '')}" data-name="${esc(pl.name || 'Игрок')}">${esc(pl.name || 'Игрок')}</button>`;
            return `<div class="list-card ${isMe ? 'is-me' : ''}">
              <div class="list-card-main">
                <strong>${nameBtn}${pl.isBot ? ' 🤖' : ''}${pl.isHost ? ' · 👑 хост' : ''}${isMe ? ' · вы' : ''}</strong>
                <div class="muted">${pl.connected ? 'в сети' : 'не в сети'} · бита: ${esc(pl.bitaId || 'нет')}</div>
              </div>
              <div class="list-card-actions">${friendBtn}${canKick ? `<button class="cta cta-ghost small danger-soft" data-action="room-kick" data-id="${esc(pl.id)}">Убрать</button>` : ''}</div>
            </div>`;
          }).join('')}
        </div>
      </section>
      <aside class="room-side">
        <section class="portal-card">
          <h2 class="card-title">${icon('bolt', 18)}<span>Действия</span></h2>
          ${isHost ? `<div class="stack-actions">
              <button class="side-action" data-action="room-add-bot">${icon('bot', 16)}<span>Добавить бота</span></button>
              <button class="side-action" data-action="room-settings-open">${icon('settings', 16)}<span>Настройки стола</span></button>
            </div>` : `<p class="muted">Ожидаем, пока хост начнёт матч.</p>`}
          <button class="side-action" style="margin-top:10px" data-action="room-sync">${icon('refresh', 16)}<span>Обновить состояние</span></button>
        </section>
        ${renderRoomChatHtml(room.id, 'chat-room-mount')}
        <section class="portal-card">
          <h2 class="card-title">${icon('info', 18)}<span>Инфо</span></h2>
          <div class="muted">Минимум 2 игрока для старта. Ставка списывается у каждого при начале матча. Побеждает тот, кто перевернёт больше фишек.</div>
        </section>
      </aside>
    </div>

    <div id="room-settings-modal" class="dom-modal" aria-hidden="true">
      <div class="dom-modal-card">
        <div class="modal-head"><h3>Настройки стола</h3><button class="icon-btn small" data-action="room-settings-close">✕</button></div>
        <label>Ставка<input id="rs-stake" class="dom-input" type="number" value="${room.stake}" min="1" max="${ONLINE.MAX_STAKE}" /></label>
        <label>Игроков<input id="rs-max" class="dom-input" type="number" value="${room.maxPlayers}" min="2" max="10" /></label>
        <label class="check"><input id="rs-public" type="checkbox" ${room.isPublic ? 'checked' : ''} /> Публичный стол</label>
        <label>Пароль<input id="rs-pass" class="dom-input" value="" placeholder="${room.locked ? '(задан — введите новый или оставьте пустым, чтобы снять)' : 'без пароля'}" /></label>
        <div class="modal-actions">
          <button class="cta cta-primary" data-action="room-settings-save">Сохранить</button>
          <button class="cta cta-ghost" data-action="room-settings-close">Отмена</button>
        </div>
      </div>
    </div>
  `;
}

function isMyTurn(): boolean {
  if (!room || !match || match.status !== 'active' || matchResult) return false;
  const cur = match.players[match.current];
  return !!cur && cur.id === myId();
}

function renderOnlineMatch(host: HTMLElement): void {
  if (!room) return;
  const you = myId();
  const isHost = room.hostId === you;
  const m = match;
  const finishedMatch = !!(m && (m.status === 'finished' || matchResult));
  const curPlayer = m ? m.players[m.current] : null;
  const myTurn = isMyTurn();

  const playersData: Array<any> = m
    ? m.players
    : room.players.map((p) => ({ id: p.id, name: p.name, count: 0, isBot: p.isBot, connected: p.connected }));

  const playersHtml = playersData.map((p: any, i: number) => {
    const active = !!(m && m.current === i && m.status === 'active');
    const youMark = p.id === you ? ' · вы' : '';
    const botMark = p.isBot ? ' 🤖' : '';
    const statusText = active ? 'ходит сейчас' : (p.connected === false ? 'не в сети' : 'в игре');

    const isMe = p.id === you;
    const canFriend = !isMe && !p.isBot && p.name;
    let friendBtn = '';
    if (canFriend) {
      if (isFriend(session.profile, p.name)) {
        friendBtn = `<span class="badge-inline">Друг</span>`;
      } else if (net().status === 'online' && p.id) {
        friendBtn = `<button class="cta cta-secondary small" data-action="friend-request-send" data-account-id="${esc(p.id)}" data-name="${esc(p.name)}">Заявка</button>`;
      } else {
        friendBtn = `<button class="cta cta-secondary small" data-action="friend-add" data-name="${esc(p.name)}">В друзья</button>`;
      }
    }

    const nameBtn = p.isBot
      ? esc(p.name || 'Игрок')
      : `<button type="button" class="player-name-btn" data-action="player-menu-open" data-account-id="${esc(p.id || '')}" data-name="${esc(p.name || 'Игрок')}">${esc(p.name || 'Игрок')}</button>`;
    return `<div class="om-player ${active ? 'is-active' : ''} ${isMe ? 'is-me' : ''}">
      <div class="om-player-main"><strong>${nameBtn}${youMark}${botMark}</strong><span class="om-count">${p.count ?? 0}</span></div>
      <div class="om-player-sub muted">${statusText}</div>
      ${friendBtn ? `<div class="om-player-actions">${friendBtn}</div>` : ''}
    </div>`;
  }).join('');

  const inToss = isOnlineTossActive(m);
  const turnText = finishedMatch
    ? 'Матч завершён'
    : inToss
      ? (myTurn ? 'Жеребьёвка: киньте фишку' : `Жеребьёвка: ${esc(curPlayer?.name || '…')} кидает фишку`)
      : (myTurn ? '⚡ Ваш ход — нажмите и тяните для удара' : `Ходит: ${esc(curPlayer?.name || '…')}`);
  const pct = Math.round(((pm - PM_MIN) / (PM_MAX - PM_MIN)) * 100);
  const stackHtml = renderOnlineStack(m);

  host.innerHTML = `
    <div class="page-head page-head-simple page-head-compact">
      <div>
        <p class="eyebrow">Онлайн матч</p>
        <h1 class="page-title">${icon('sword', 28)}<span>${esc(room.name)}</span></h1>
        <p class="page-lead">Ставка ${room.stake} 🪙 · код ${esc(room.id)} · ${finishedMatch ? 'завершён' : 'идёт матч'}</p>
      </div>
      <div class="page-actions">
        ${isHost && finishedMatch ? `<button class="cta cta-primary" data-action="room-reset">${icon('refresh', 16)}<span>Ещё раз</span></button>` : ''}
        <button class="cta cta-secondary" data-action="room-sync">${icon('refresh', 16)}<span>Синхронизировать</span></button>
        <button class="cta cta-ghost" data-action="room-leave">${icon('leave', 16)}<span>Выйти</span></button>
      </div>
    </div>

    <div class="room-match-layout">
      <section class="portal-card om-arena-card">
        <div class="om-turn-banner ${myTurn ? 'is-player' : 'is-opponent'} ${m && m.status === 'active' && !finishedMatch ? 'is-visible' : ''}" id="om-turn-banner" aria-hidden="true"></div>
        <div class="om-status-line"><strong>${esc(turnText)}</strong>${m ? `<span class="muted">${inToss ? 'жеребьёвка' : `ход ${m.turn}`}</span>` : ''}</div>
        <div class="m-felt online-arena-felt mm-felt ${inToss ? 'is-toss' : ''}" id="om-felt">
          <i class="m-table-front-rim" aria-hidden="true"></i>
          <div class="m-column-wrap ${inToss ? 'is-toss' : ''}" id="om-column-wrap" style="--aim: ${aimT.toFixed(3)};">
            <div class="m-reticle" id="om-reticle" style="display:${myTurn ? 'block' : 'none'}"></div>
            <div class="m-aim-ghost ${myTurn ? 'is-visible' : ''}" id="om-aim-ghost" aria-hidden="true"><i class="m-aim-sweetspot" aria-hidden="true"></i></div>
            <i class="m-slammer-trail" id="om-slammer-trail" aria-hidden="true"></i>
            <div class="m-stack-scene" aria-hidden="true">
              <div class="m-stack-table">
                <i class="m-stack-base-ring"></i>
                <i class="m-stack-ghost-outline" id="om-stack-ghost"></i>
                <i class="m-stack-shadow"></i>
                <div class="m-field-chips" id="om-field-chips"></div>
                <div class="m-stack" id="om-stack">${stackHtml}</div>
                <i class="m-hit-ring"></i>
                <i class="m-slammer" id="om-slammer"></i>
              </div>
            </div>
          </div>
          <div class="mm-pull-layer" id="om-pull-layer" aria-hidden="true">
            <svg class="mm-pull-band" id="om-pull-band"></svg>
            <div class="mm-pull-label" id="om-pull-label"></div>
          </div>
          <div class="m-fx-layer" id="om-fx" aria-hidden="true"></div>
          <div class="m-hit-flash" id="om-hit-flash" aria-hidden="true"></div>
        </div>
        <div class="om-controls">
          <div class="m-gauge-block m-gauge-frame">
            <div class="m-gauge-head"><span>${icon('bolt', 14)} Сила удара</span><strong id="om-gauge-pct">${pct}%</strong></div>
            <div class="m-gauge"><div class="m-gauge-fill" id="om-gauge-fill" style="width:${pct}%"></div></div>
          </div>
          <button class="m-hold ${myTurn ? '' : 'is-disabled'}" id="om-hold" type="button" ${myTurn ? '' : 'disabled'}>
            <span class="m-hold-fill" id="om-hold-fill"></span>
            <span class="m-hold-text" id="om-hold-text">${myTurn ? `${icon(inToss ? 'bolt' : 'target', 16)} <span>${inToss ? 'КИНУТЬ ФИШКУ' : 'УДАР'}</span>` : `${icon('bot', 16)} <span>${inToss ? 'Жеребьёвка' : 'Ход соперника'}</span>`}</span>
          </button>
          <div class="muted m-hint" id="om-hint">${myTurn ? (inToss ? 'Нажмите и потяните, чтобы кинуть отдельную фишку. Кому выпадет лицом вверх — тот ходит первым.' : 'Нажмите и тяните вниз по столу — дальше сильнее. Отпустите для удара, верните к началу — отмена.') : (finishedMatch ? 'Матч завершён. Можно начать новую игру или выйти.' : (inToss ? 'Ожидайте, соперник бросает фишку для жеребьёвки…' : 'Ожидайте ход соперника...'))}</div>
          <div class="muted" id="om-expect" style="margin-top:6px"></div>
          <div class="muted" id="om-status" style="margin-top:4px;min-height:1.2em"></div>
          <div class="muted" id="om-sync-badge" style="margin-top:4px;min-height:1.2em;opacity:.8"></div>
        </div>
        ${renderResultOverlay()}
      </section>

      <aside class="om-side">
        <section class="portal-card">
          <h2 class="card-title">${icon('users', 18)}<span>Игроки</span></h2>
          <div class="om-players">${playersHtml}</div>
        </section>
        <section class="portal-card">
          <h2 class="card-title">${icon('grid', 18)}<span>Стол</span></h2>
          <div class="om-meta-grid">
            <div><span class="muted">Стопка</span><strong id="om-stack-count">${m ? m.stackCount : room.stake * room.players.length}</strong></div>
            <div><span class="muted">Ставка</span><strong>${room.stake}</strong></div>
            <div><span class="muted">Ход</span><strong>${m ? m.turn : '—'}</strong></div>
          </div>
        </section>
      </aside>
    </div>
  `;

  bindOnlineMatchInputs();
  updateOnlineExpect();
  layoutOnlineStack();
  positionOnlineReticle();
  updateTurnVisuals();
}

function isOnlineTossActive(m: OnlineMatchView | null): boolean {
  return !!(m && m.toss && m.toss.winner == null);
}

function renderOnlineStack(m: OnlineMatchView | null): string {
  const inToss = isOnlineTossActive(m);
  if (!m || !m.stack || !m.stack.length) {
    const n = m ? m.stackCount : 0;
    if (n <= 0) return `<div class="m-empty-stack">Стопка пуста</div>`;
    const chips = Array.from({ length: Math.min(n, 24) }, (_, i) => `<div class="m-chip" style="--chip-color:#666;z-index:${200 - i}"><i class="m-chip-rim"></i></div>`).join('');
    return chips + (inToss ? `<div class="m-toss-chip"><i class="m-toss-chip-inner"></i><span class="m-toss-chip-label">Жеребьёвка</span></div>` : '');
  }
  const chips = m.stack.map((chip, i) => {
    let color = '#666';
    try { color = `#${getChip(chip.defId).faceColor.toString(16).padStart(6, '0')}`; } catch { /* ignore */ }
    return `<div class="m-chip" data-index="${i}" data-def="${esc(chip.defId)}" style="--chip-color:${color};--chip-art:url('/assets/chips/${esc(chip.defId)}.webp');z-index:${200 - i}" aria-hidden="true"><i class="m-chip-rim"></i><i class="m-chip-spec"></i><i class="m-chip-flipfx"></i><i class="m-chip-collect"></i></div>`;
  }).join('');
  return chips + (inToss ? `<div class="m-toss-chip"><i class="m-toss-chip-inner"></i><span class="m-toss-chip-label">Жеребьёвка</span></div>` : '');
}

function layoutOnlineStack(): void {
  const cont = $('om-stack');
  if (!cont) return;
  const chips = Array.from(cont.querySelectorAll<HTMLElement>('.m-chip'));
  const n = chips.length;
  if (!n) return;
  const h = Math.max(140, cont.clientHeight || 260);
  const chipSize = clamp(72 - Math.max(0, n - 10) * 0.8, 50, 72);
  const radius = chipSize / 2;
  const bottomPad = 92;
  const topPad = 12;
  const available = Math.max(0, h - chipSize - bottomPad - topPad);
  const maxStep = n > 1 ? available / (n - 1) : 0;
  const step = n > 1 ? clamp(maxStep, 4.5, n <= 12 ? 9.5 : 7.0) : 0;
  const baseY = h - chipSize - bottomPad;
  chips.forEach((el, i) => {
    const y = baseY - (n - 1 - i) * step;
    el.style.width = `${chipSize}px`;
    el.style.height = `${chipSize}px`;
    el.style.left = `calc(50% - ${radius}px)`;
    el.style.top = `${y}px`;
    const stackZ = (i + 1) * 0.6;
    el.style.setProperty('--stack-z', `${stackZ}px`);
    el.style.transform = `rotateY(180deg) rotateZ(180deg) translateZ(${stackZ}px)`;
  });
}

function renderResultOverlay(): string {
  if (!matchResult || !room) return '';
  const me = myId();
  const winners = new Set((matchResult.winners || []).map((i) => matchResult!.summary[i]?.id).filter(Boolean));
  const won = winners.has(me);
  const draw = (matchResult.winners?.length || 0) > 1 || (!winners.has(me) && !winners.size);
  const title = won ? '🏆 Победа!' : draw ? '🤝 Ничья' : '😞 Поражение';
  const rows = matchResult.summary.map((s) => `<div class="m-result-line">${esc(s.name)}: <strong>${s.won}</strong> фишек</div>`).join('');
  const isHost = room.hostId === me;
  return `<div class="m-overlay" id="om-overlay" aria-hidden="false" style="display:flex;align-items:center;justify-content:center;">
    <div class="m-result-card ${won ? 'is-win' : draw ? 'is-draw' : 'is-loss'}">
      <div class="m-result-title">${title}</div>
      <div class="m-result-score">Итоги матча</div>
      <div class="m-result-extra">${rows}</div>
      <div class="m-result-actions">
        ${isHost ? `<button class="cta cta-primary" data-action="room-reset">${icon('refresh', 16)}<span>Ещё раз</span></button>` : ''}
        <button class="cta cta-secondary" data-action="room-leave">${icon('leave', 16)}<span>Выйти</span></button>
      </div>
    </div>
  </div>`;
}

function omArenaPoint(e: PointerEvent): { x: number; y: number } {
  const arena = document.querySelector<HTMLElement>('.online-arena-felt') || $('om-felt');
  if (!arena) return { x: e.clientX, y: e.clientY };
  const r = arena.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

function omPullDist(): number {
  return pull ? Math.hypot(pull.x - pull.x0, pull.y - pull.y0) : 0;
}
function omPullP01(): number {
  return clamp(omPullDist() / PULL_MAX_PX, 0, 1);
}

function clearOmPullVisual(): void {
  const band = $('om-pull-band');
  const label = $('om-pull-label');
  const holdFill = $('om-hold-fill');
  const holdText = $('om-hold-text');
  if (band) band.innerHTML = '';
  if (label) { label.textContent = ''; label.style.display = 'none'; }
  if (holdFill) { holdFill.style.opacity = '0'; holdFill.style.width = '0%'; }
  if (holdText && isMyTurn()) holdText.innerHTML = `${icon('target', 16)} <span>УДАР</span>`;
  $('om-column-wrap')?.classList.remove('is-charging');
  $('om-felt')?.classList.remove('is-pulling');
}

function updateOmPullVisual(): void {
  if (!pull) return;
  const p01 = omPullP01();
  pm = PM_MIN + p01 * (PM_MAX - PM_MIN);
  const pct = Math.round(p01 * 100);
  const fill = $('om-gauge-fill');
  const pctEl = $('om-gauge-pct');
  const vfill = $('om-gauge-v-fill') as HTMLElement | null;
  const holdFill = $('om-hold-fill');
  const holdText = $('om-hold-text');
  const band = $('om-pull-band');
  const label = $('om-pull-label');
  if (fill) fill.style.width = `${pct}%`;
  if (pctEl) pctEl.textContent = `${pct}%`;
  if (vfill) vfill.style.height = `${pct}%`;
  if (holdFill) { holdFill.style.width = `${pct}%`; holdFill.style.opacity = '1'; }
  if (holdText) holdText.textContent = `${pct}%`;
  if (band) {
    const dist = omPullDist();
    const steps = Math.max(1, Math.floor(Math.min(dist, PULL_MAX_PX) / 12));
    let circles = '';
    for (let i = 0; i <= steps; i++) {
      const t = i / Math.max(1, steps);
      const x = pull.x0 + (pull.x - pull.x0) * t;
      const y = pull.y0 + (pull.y - pull.y0) * t;
      const r = 3 + t * 7;
      const hue = Math.round(120 * (1 - t));
      circles += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="hsla(${hue},90%,55%,.85)" stroke="rgba(0,0,0,.35)" stroke-width="1" />`;
    }
    band.innerHTML = circles;
  }
  if (label) {
    label.style.display = 'block';
    label.style.left = `${pull.x}px`;
    label.style.top = `${pull.y}px`;
    label.textContent = `${pct}%`;
  }
  const wrap = $('om-column-wrap');
  if (wrap) {
    wrap.classList.add('is-charging');
    wrap.classList.toggle('is-hand-mode', !myPlayerHasBita());
    wrap.style.setProperty('--charge', p01.toFixed(3));
    wrap.style.setProperty('--power01', p01.toFixed(3));
    wrap.style.setProperty('--aim', aimT.toFixed(3));
  }
  $('om-felt')?.classList.add('is-pulling');
  positionOnlineReticle();
  updateOnlineExpect();
  try { audio.chargeSet?.(p01); } catch {}
}

function beginOmPull(e: PointerEvent): void {
  if (!isMyTurn() || matchResult || pulling) return;
  if ((e.target as HTMLElement)?.closest('.m-result-card')) return;
  if (myPlayerHasBita()) {
    const wrap = $('om-column-wrap');
    if (wrap) {
      const rect = wrap.getBoundingClientRect();
      aimT = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    }
  } else {
    aimT = 0.5;
  }
  const pt = omArenaPoint(e);
  pull = { id: e.pointerId, x0: pt.x, y0: pt.y, x: pt.x, y: pt.y };
  pulling = true;
  pm = PM_MIN;
  try { (e.target as HTMLElement)?.setPointerCapture?.(e.pointerId); } catch {}
  try { audio.chargeStart?.(); } catch {}
  updateOmPullVisual();
}

function moveOmPull(e: PointerEvent): void {
  if (!pulling || !pull || e.pointerId !== pull.id) return;
  const pt = omArenaPoint(e);
  pull.x = pt.x;
  pull.y = pt.y;
  updateOmPullVisual();
}

function cancelOmPull(): void {
  if (!pulling) { clearOmPullVisual(); return; }
  pulling = false;
  pull = null;
  pm = PM_MIN;
  try { audio.chargeStop?.(); } catch {}
  clearOmPullVisual();
  positionOnlineReticle();
  updateOnlineExpect();
}

function endOmPull(e: PointerEvent): void {
  if (!pulling || !pull || e.pointerId !== pull.id) return;
  const dist = omPullDist();
  const p01 = omPullP01();
  pulling = false;
  pull = null;
  try { audio.chargeStop?.(); } catch {}
  clearOmPullVisual();
  if (dist < PULL_MIN_FIRE_PX) {
    pm = PM_MIN;
    positionOnlineReticle();
    updateOnlineExpect();
    return;
  }
  pm = PM_MIN + p01 * (PM_MAX - PM_MIN);
  releaseOnlineSmash();
}

function bindOnlineMatchInputs(): void {
  const hold = $('om-hold');
  const arena = document.querySelector<HTMLElement>('.online-arena-felt') || $('om-felt');
  if (!hold || !arena) return;

  if (!hold.dataset.bound) {
    hold.dataset.bound = '1';
    hold.addEventListener('pointerdown', (e) => beginOmPull(e as PointerEvent));
    arena.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement)?.closest('#om-hold')) return;
      if ((e.target as HTMLElement)?.closest('.m-result-card')) return;
      if ((e.target as HTMLElement)?.closest('.om-result-overlay')) return;
      beginOmPull(e as PointerEvent);
    });
  }

  if (!globalInputBound) {
    globalInputBound = true;
    window.addEventListener('pointermove', (e) => moveOmPull(e as PointerEvent));
    window.addEventListener('pointerup', (e) => endOmPull(e as PointerEvent));
    window.addEventListener('pointercancel', (e) => { if (pull && (e as PointerEvent).pointerId === pull.id) cancelOmPull(); });
  }
}

function myPlayerHasBita(): boolean {
  const you = myId();
  const p = room?.players.find((x) => x.id === you);
  return !!p?.bitaId;
}

function positionOnlineReticle(): void {
  const reticle = $('om-reticle');
  const ghost = $('om-aim-ghost');
  const wrap = $('om-column-wrap');
  if (!reticle || !wrap) return;
  const inToss = isOnlineTossActive(match);
  const show = isMyTurn() && !matchResult && !inToss;
  reticle.style.display = show ? 'block' : 'none';
  ghost?.classList.toggle('is-visible', show);
  if (!show) return;
  const h = Math.max(160, wrap.clientHeight || 260);
  const y = 20 + aimT * Math.max(1, h - 40);
  reticle.style.top = `${y}px`;
  if (ghost) ghost.style.top = `${y}px`;
}

function updateOnlineExpect(): void {
  const el = $('om-expect');
  if (!el || !match) { if (el) el.textContent = ''; return; }
  if (isOnlineTossActive(match)) {
    el.textContent = 'Жеребьёвка: киньте отдельную фишку. Кому выпадет лицом вверх — тот ходит первым.';
    return;
  }
  if (!match.stack) { el.textContent = ''; return; }
  const you = myId();
  const p = room?.players.find((x) => x.id === you);
  const b = p?.bitaId ? getBita(p.bitaId) : null;
  const power = b ? b.power : BARE_HAND_POWER;
  const focus = p?.bitaId ? aimT : 0.5;
  const exp = expectedFlips(match.stack as any, power, pm, focus);
  if (p?.bitaId) {
    const zone = aimT < 0.34 ? 'верх' : aimT < 0.67 ? 'центр' : 'низ';
    el.textContent = `≈ ${exp.toFixed(1)} фишек · прицел: ${zone}`;
  } else {
    el.textContent = `≈ ${exp.toFixed(1)} фишек · подброс стопки (без прицела)`;
  }
}

function updateTurnVisuals(): void {
  const banner = $('om-turn-banner');
  const myTurn = isMyTurn();
  const inToss = isOnlineTossActive(match);
  if (banner) {
    banner.classList.toggle('is-player', myTurn);
    banner.classList.toggle('is-opponent', !myTurn);
    banner.classList.toggle('is-visible', !!match && match.status === 'active' && !matchResult);
  }
  const arena = $('om-felt');
  arena?.classList.toggle('is-toss', inToss);
  $('om-column-wrap')?.classList.toggle('is-toss', inToss);
}

function releaseOnlineSmash(): void {
  if (!room || !match || !isMyTurn()) return;
  try { audio.chargeStop?.(); } catch {}
  const holdFill = $('om-hold-fill');
  const holdText = $('om-hold-text');
  const wrap = $('om-column-wrap');
  const syncBadge = $('om-sync-badge');
  if (holdFill) holdFill.style.opacity = '0';
  if (holdText) holdText.textContent = 'Ожидание…';

  const p01 = clamp((pm - PM_MIN) / (PM_MAX - PM_MIN), 0, 1);
  const throwDur = Math.round(160 + p01 * 120);
  if (wrap) {
    const hasBita = myPlayerHasBita();
    wrap.classList.remove('is-charging', 'is-slamming');
    wrap.classList.add('is-throwing');
    wrap.classList.toggle('is-hand-mode', !hasBita);
    wrap.style.setProperty('--charge', p01.toFixed(3));
    wrap.style.setProperty('--power01', p01.toFixed(3));
    wrap.style.setProperty('--aim', aimT.toFixed(3));
    wrap.style.setProperty('--throw-dur', `${throwDur}ms`);
    syncBadge?.classList.add('is-visible');
    window.setTimeout(() => {
      if (!wrap.isConnected) return;
      wrap.classList.remove('is-throwing');
      wrap.classList.remove('is-slamming');
      void wrap.offsetWidth;
      wrap.classList.add('is-slamming');
      window.setTimeout(() => wrap.classList.remove('is-slamming'), 620);
    }, throwDur);
  }

  positionOnlineReticle();
  updateTurnVisuals();
  void net().smash(room.id, pm, myPlayerHasBita() ? aimT : 0.5).then((res) => {
    if (res.error) {
      showToastLocal(errorText(res.error as string), 'err');
      $('om-sync-badge')?.classList.remove('is-visible');
      renderRoomPage();
    }
  });
}

function spawnOnlineFx(kind: 'dust' | 'glow', opts?: { x?: number; y?: number; gx?: string; gy?: string }): void {
  const arena = document.querySelector<HTMLElement>('.online-arena-felt');
  const felt = arena?.querySelector<HTMLElement>('.m-felt') || arena;
  const layer = arena?.querySelector<HTMLElement>('#om-fx') || arena?.querySelector<HTMLElement>('.m-fx-layer');
  if (!arena || !felt || !layer) return;
  const arenaRect = arena.getBoundingClientRect();
  const feltRect = felt.getBoundingClientRect();
  const img = document.createElement('img');
  img.alt = '';
  img.decoding = 'async';
  img.className = kind === 'dust' ? 'm-fx-dust' : 'm-fx-glow';
  img.src = kind === 'dust'
    ? (Math.random() < 0.5 ? '/assets/game/fx-hit-dust-v2.webp' : '/assets/game/fx-hit-dust-burst.webp')
    : '/assets/game/fx-flip-glow-v2.webp';
  const x = opts?.x ?? (feltRect.left - arenaRect.left + feltRect.width / 2);
  const y = opts?.y ?? (feltRect.top - arenaRect.top + feltRect.height * 0.62);
  img.style.left = `${Math.round(x)}px`;
  img.style.top = `${Math.round(y)}px`;
  if (opts?.gx) img.style.setProperty('--gx', opts.gx);
  if (opts?.gy) img.style.setProperty('--gy', opts.gy);
  img.onerror = () => img.remove();
  layer.appendChild(img);
  window.setTimeout(() => img.remove(), kind === 'dust' ? 520 : 620);
}

function animateOnlineSmash(reports: SmashReport[]): void {
  const stack = $('om-stack');
  const first = reports[0];
  if (!first) return;

  $('om-sync-badge')?.classList.remove('is-visible');

  // Toss animation
  if (first.kind === 'toss') {
    const tossChip = document.querySelector<HTMLElement>('#om-stack .m-toss-chip, .online-arena-felt .m-toss-chip');
    if (tossChip) {
      tossChip.classList.remove('is-up', 'is-down', 'is-anim');
      void tossChip.offsetWidth;
      tossChip.classList.add('is-anim');
      window.setTimeout(() => {
        tossChip.classList.remove('is-anim');
        tossChip.classList.toggle('is-up', first.toss === 'up');
        tossChip.classList.toggle('is-down', first.toss === 'down');
      }, 420);
    }
    return;
  }

  if (!stack) return;
  const chips = Array.from(stack.querySelectorAll<HTMLElement>('.m-chip'));
  if (!chips.length) return;

  const hit = first.flipped.length > 0;
  window.setTimeout(() => {
    for (const r of reports) {
      if (r.kind === 'toss') continue;
      const flippedSet = new Set(r.flippedIndices || []);
      const targets = chips.filter((el) => flippedSet.has(Number(el.dataset.index || -1)));
      const flyEls = targets.length ? targets : chips.slice(0, Math.min(r.flipped?.length || 0, chips.length));
      const dirX = r.playerIndex % 2 === 0 ? -1 : 1;
      for (const el of flyEls) el.classList.add('is-flipping');
      for (let i = 0; i < flyEls.length; i++) {
        const el = flyEls[i];
        if (el.classList.contains('is-flying')) continue;
        const spread = flyEls.length > 1 ? (i - (flyEls.length - 1) / 2) : 0;
        const dx = dirX * (110 + Math.random() * 90) + spread * 20;
        const dy = (dirX < 0 ? 1 : -1) * (120 + Math.random() * 70);
        const rz = (dirX * (10 + Math.random() * 22) + spread * 5).toFixed(1);
        const spins = [540, 720, 900];
        const spin = spins[(i + (r.flipped?.length || 0)) % spins.length] * (dirX < 0 ? -1 : 1);
        const dur = 620 + Math.random() * 160;
        el.style.setProperty('--dx', `${dx.toFixed(1)}px`);
        el.style.setProperty('--dy', `${dy.toFixed(1)}px`);
        el.style.setProperty('--rz', `${rz}deg`);
        el.style.setProperty('--spin', `${spin}deg`);
        el.style.setProperty('--fly-dur', `${dur.toFixed(0)}ms`);
        window.setTimeout(() => {
          el.classList.remove('is-flipping');
          el.classList.add('is-flying');
        }, 150 + i * 28);
      }
    }
  }, 150);

  const arena = document.querySelector<HTMLElement>('.online-arena-felt');
  const hitFlash = $('om-hit-flash');
  const fxLayer = arena?.querySelector<HTMLElement>('#om-fx');
  const felt = arena?.querySelector<HTMLElement>('.m-felt') || arena;
  if (hitFlash && hit && (first.flipped.length >= 3)) {
    hitFlash.classList.add('is-on');
    window.setTimeout(() => hitFlash.classList.remove('is-on'), 140);
  }
  if (arena) {
    arena.classList.toggle('is-hit', hit);
    arena.classList.toggle('is-miss', !hit);
    arena.classList.toggle('is-hit-strong', hit && (first.flipped.length >= 3));
    window.setTimeout(() => arena.classList.remove('is-hit', 'is-miss', 'is-hit-strong'), 360);
  }
  if (arena && felt) {
    const a = arena.getBoundingClientRect();
    const f = felt.getBoundingClientRect();
    const px = f.left - a.left + f.width / 2;
    const py = f.top - a.top + f.height * 0.62;
    spawnOnlineFx('dust', { x: px, y: py });
    if (fxLayer && hit) {
      const debris = document.createElement('i');
      debris.className = 'm-fx-debris';
      debris.style.left = `${Math.round(px)}px`;
      debris.style.top = `${Math.round(py)}px`;
      fxLayer.appendChild(debris);
      window.setTimeout(() => debris.remove(), 520);
    }
    if (hit) {
      const nGlow = Math.min(4, first.flipped.length);
      for (let i = 0; i < nGlow; i++) {
        const ox = (Math.random() - 0.5) * 90;
        const oy = (Math.random() - 0.5) * 40;
        window.setTimeout(() => spawnOnlineFx('glow', { x: px + ox, y: py - 10 + oy, gx: `${-50 + (Math.random() - 0.5) * 80}%`, gy: `${-120 - Math.random() * 40}%` }), i * 40);
      }
    }
  }
}

function playSmashFeedback(reports: SmashReport[]): void {
  const r = reports[0];
  if (!r) return;
  if (r.kind === 'toss') {
    try { audio.smash?.(0.5); } catch {}
    const faceText = r.toss === 'up' ? 'лицом вверх' : 'лицом вниз';
    let msg = `Жеребьёвка: ${faceText}`;
    // Try to infer result from current match state after server state is applied later; keep simple now.
    const status = $('om-status');
    if (status) status.textContent = msg;
    return;
  }
  const hit = r.flipped.length > 0;
  try { audio.smash?.(0.6); } catch {}
  if (hit) {
    for (let i = 0; i < Math.min(4, r.flipped.length); i++) {
      window.setTimeout(() => { try { audio.flip?.(i); } catch {} }, i * 35);
    }
  } else {
    try { audio.miss?.(); } catch {}
  }
  if (r.flipped.length >= 4) { try { audio.crit?.(); } catch {} }
  let msg = hit ? `+${r.flipped.length}` : 'Мимо';
  if (r.flewOff) msg += ` · ${r.flewOff} улетело`;
  const status = $('om-status');
  if (status) status.textContent = msg;
}

export async function handleOnlineAction(action: string, el: HTMLElement): Promise<boolean> {
  initOnlinePlay();
  switch (action) {
    case 'online-refresh':
      ensureConnected();
      void net().watchRooms();
      showToastLocal('Обновляем список столов…', 'info');
      return true;
    case 'online-create-open':
      $('online-create-modal')?.classList.add('is-open');
      return true;
    case 'online-create-close':
      $('online-create-modal')?.classList.remove('is-open');
      return true;
    case 'online-stake-preset': {
      const v = el.dataset.value || '100';
      const input = $('create-stake') as HTMLInputElement | null;
      if (input) input.value = v;
      return true;
    }
    case 'online-create-submit': {
      ensureConnected();
      const name = (($('create-name') as HTMLInputElement | null)?.value || `Стол ${session.profile.name}`).slice(0, 24);
      const stake = Math.max(1, Math.floor(Number(($('create-stake') as HTMLInputElement | null)?.value || 100)));
      const maxPlayers = Math.max(2, Math.min(10, Math.floor(Number(($('create-max') as HTMLInputElement | null)?.value || 4))));
      const password = (($('create-pass') as HTMLInputElement | null)?.value || '').trim() || null;
      const isPublic = !!($('create-public') as HTMLInputElement | null)?.checked;
      if (stake > session.profile.balance) { showToastLocal('Недостаточно фишек для такой ставки', 'err'); return true; }
      const res = await net().createRoom({ name, stake, maxPlayers, isPublic, password } as any);
      if (res.error) showToastLocal(errorText(res.error as string), 'err');
      else { $('online-create-modal')?.classList.remove('is-open'); portalGo('room'); }
      return true;
    }
    case 'online-join': {
      const id = el.dataset.id || '';
      const locked = el.dataset.locked === '1';
      let pass: string | undefined;
      if (locked) pass = window.prompt('Пароль стола:') || undefined;
      if (locked && pass == null) return true;
      await tryJoinByCode(id, pass);
      return true;
    }
    case 'online-join-code': {
      const code = (($('online-code') as HTMLInputElement | null)?.value || '').trim().toUpperCase();
      if (!code) { showToastLocal('Введите код', 'err'); return true; }
      await tryJoinByCode(code);
      return true;
    }
    case 'room-leave':
      await net().leaveRoom();
      room = null; match = null; matchResult = null; antePaidFor = null; wonAppliedFor = null;
      portalGo('online');
      renderOnlinePage(); renderRoomPage();
      return true;
    case 'room-sync':
      await net().syncRoom();
      renderRoomPage();
      return true;
    case 'room-add-bot':
      if (room) await net().addBot(room.id);
      return true;
    case 'room-start': {
      if (!room) return true;
      if (room.players.length < 2) { showToastLocal('Нужно минимум 2 игрока', 'err'); return true; }
      const res = await net().startMatch(room.id);
      if (res.error) showToastLocal(errorText(res.error as string), 'err');
      return true;
    }
    case 'room-reset':
      if (room) await net().resetRoom(room.id);
      return true;
    case 'room-kick': {
      const id = el.dataset.id || '';
      if (room && id) await net().kick(room.id, id);
      return true;
    }
    case 'room-invite': {
      if (!room) return true;
      const botUsername = net().serverConfig?.botUsername || '';
      const kind = await shareRoom(room.id, botUsername, `Зайди за мой стол «${room.name}» в CHIPS! 🎲 Код: ${room.id}`);
      showToastLocal(kind === 'clipboard' ? 'Ссылка скопирована 📋' : 'Приглашение отправлено', 'ok');
      return true;
    }
    case 'room-settings-open':
      $('room-settings-modal')?.classList.add('is-open');
      return true;
    case 'room-settings-close':
      $('room-settings-modal')?.classList.remove('is-open');
      return true;
    case 'room-settings-save': {
      if (!room) return true;
      const stake = Math.max(1, Math.floor(Number(($('rs-stake') as HTMLInputElement | null)?.value || room.stake)));
      const maxPlayers = Math.max(2, Math.min(10, Math.floor(Number(($('rs-max') as HTMLInputElement | null)?.value || room.maxPlayers))));
      const isPublic = !!($('rs-public') as HTMLInputElement | null)?.checked;
      const pass = (($('rs-pass') as HTMLInputElement | null)?.value ?? '').trim();
      const password = pass || null;
      const res = await net().updateRoom(room.id, { stake, maxPlayers, isPublic, password } as any);
      if (res.error) showToastLocal(errorText(res.error as string), 'err');
      else { $('room-settings-modal')?.classList.remove('is-open'); showToastLocal('Настройки сохранены', 'ok'); }
      return true;
    }
    default:
      return false;
  }
}

export function getOnlineState() {
  return { rooms, room, match, matchResult };
}
