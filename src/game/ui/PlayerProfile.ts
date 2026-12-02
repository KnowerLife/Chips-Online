import { session } from '../State';
import { net } from '../net/Net';
import { CHIPS, getChip } from '../data/Chips';
import { BITAS } from '../data/Bitas';
import { ACHIEVEMENTS } from '../data/Achievements';
import { uniqueChips } from '../systems/Economy';
import { totalDuplicateCopies } from '../systems/Workshop';
import { seriesProgress } from '../systems/Series';
import { questSummary } from '../systems/Quests';
import { getLoginCalendarView } from '../systems/Progression';
import { isFriend, normalizeFriendName } from '../systems/Friends';
import { errorText } from '../net/Protocol';
import { icon } from './Icons';
import { openDmWithPeer } from './Chat';

export interface PlayerRef {
  accountId?: string | null;
  name?: string | null;
  tag?: string | null;
  online?: boolean | null;
  isBot?: boolean;
  photo?: string | null;
}

const PROFILE_SETTINGS_KEY = 'chips:profile-settings_v1';

export interface LocalProfileSettings {
  privacy: { inventory: 'public' | 'friends' | 'private'; personal: 'public' | 'friends' | 'private'; stats: 'public' | 'friends' | 'private' };
  personal: { about: string; city: string; contact: string; status: string; birthday: string };
}

function defaultProfileSettings(): LocalProfileSettings {
  return {
    privacy: { inventory: 'friends', personal: 'private', stats: 'friends' },
    personal: { about: '', city: '', contact: '', status: '', birthday: '' },
  };
}

export function getProfileSettings(): LocalProfileSettings {
  try {
    const raw = localStorage.getItem(PROFILE_SETTINGS_KEY);
    if (!raw) return defaultProfileSettings();
    const p = JSON.parse(raw) as Partial<LocalProfileSettings> | null;
    const d = defaultProfileSettings();
    const ok = (v: any) => v === 'public' || v === 'friends' || v === 'private';
    return {
      privacy: {
        inventory: ok(p?.privacy?.inventory) ? (p!.privacy!.inventory as any) : d.privacy.inventory,
        personal: ok(p?.privacy?.personal) ? (p!.privacy!.personal as any) : d.privacy.personal,
        stats: ok(p?.privacy?.stats) ? (p!.privacy!.stats as any) : d.privacy.stats,
      },
      personal: {
        about: String(p?.personal?.about || '').slice(0, 280),
        city: String(p?.personal?.city || '').slice(0, 64),
        contact: String(p?.personal?.contact || '').slice(0, 120),
        status: String(p?.personal?.status || '').slice(0, 80),
        birthday: String(p?.personal?.birthday || '').slice(0, 32),
      },
    };
  } catch {
    return defaultProfileSettings();
  }
}

export function saveProfileSettings(s: LocalProfileSettings): void {
  try { localStorage.setItem(PROFILE_SETTINGS_KEY, JSON.stringify(s)); } catch {}
}

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}

function toast(msg: string, kind: 'info' | 'ok' | 'err' = 'info'): void {
  try { (window as any).__chipsShowToast?.(msg, kind); } catch {}
}

export function myAccountIdSafe(): string | null {
  try { return (net() as any).accountId || null; } catch { return null; }
}

export function isMeRef(ref: PlayerRef): boolean {
  const myId = myAccountIdSafe();
  if (ref.accountId && myId && String(ref.accountId) === String(myId)) return true;
  try {
    const myName = normalizeFriendName(session.profile?.name || '').toLowerCase();
    const n = normalizeFriendName(String(ref.name || '')).toLowerCase();
    if (n && myName && n === myName && !ref.accountId) return true;
  } catch {}
  return false;
}

export function buildSharedProfilePayload(): { privacy: LocalProfileSettings['privacy']; profile: Record<string, unknown> } {
  const p = session.profile;
  const settings = getProfileSettings();
  const uniq = uniqueChips(p);
  const total = CHIPS.length;
  const series = seriesProgress(p).map((s) => ({ id: s.id, name: s.name, owned: s.owned, total: s.total, complete: s.complete }));
  const topChips = Object.entries(p.inventory || {})
    .filter(([, c]) => (c || 0) > 0)
    .sort((a, b) => (b[1] || 0) - (a[1] || 0))
    .slice(0, 24)
    .map(([defId, count]) => ({ defId, count }));
  const inventory = {
    summary: {
      uniqueChips: uniq,
      totalChipsOwned: total,
      duplicateCopies: totalDuplicateCopies(p),
      ownedBitas: (p.ownedBitas || []).length,
      achievements: (p.achievements || []).length,
    },
    topChips,
    ownedBitaIds: [...(p.ownedBitas || [])].slice(0, 60),
    equippedBita: p.equippedBita || null,
    series,
  };
  const stats = {
    gamesPlayed: p.stats?.gamesPlayed || 0,
    gamesWon: p.stats?.gamesWon || 0,
    winStreak: p.stats?.winStreak || 0,
    bestWinStreak: p.stats?.bestWinStreak || 0,
    chipsWon: p.stats?.chipsWon || 0,
    chipsLost: p.stats?.chipsLost || 0,
    balance: p.balance || 0,
  };
  const personal = { ...settings.personal };
  return {
    privacy: settings.privacy,
    profile: {
      name: p.name || 'Игрок',
      inventory,
      stats,
      personal,
    },
  };
}

let lastSyncAt = 0;
let syncInFlight = false;
export async function syncMySharedProfile(force = false): Promise<void> {
  try {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  } catch {}
  if (net().status !== 'online') return;
  const now = Date.now();
  if (!force && now - lastSyncAt < 15000) return;
  if (syncInFlight) return;
  syncInFlight = true;
  try {
    const payload = buildSharedProfilePayload();
    await net().profileSync(payload);
    lastSyncAt = Date.now();
  } catch { /* ignore */ }
  finally { syncInFlight = false; }
}

function chipLabel(defId: string): string {
  try { const c = getChip(defId); return `${c.face} ${c.name}`; } catch { return defId; }
}
function bitaLabel(id: string): string {
  const b = BITAS.find((x) => x.id === id);
  return b ? `${b.face} ${b.name}` : id;
}

function formatTag(tag?: string | null, accountId?: string | null): string {
  const t = String(tag || '').trim().replace(/^#/, '').toUpperCase();
  if (t) return `#${t}`;
  const id = String(accountId || '').trim();
  return id ? `#${id.slice(-8).toUpperCase()}` : '';
}

function closePlayerMenu(): void {
  document.getElementById('player-menu-popover')?.remove();
}

function closePlayerProfileModal(): void {
  document.getElementById('player-profile-modal')?.remove();
}

function openSimpleModalDom(id: string, title: string, innerHtml: string): HTMLElement {
  closePlayerProfileModal();
  const wrap = document.createElement('div');
  wrap.id = id;
  wrap.className = 'dom-modal is-open';
  wrap.innerHTML = `<div class="dom-modal-card player-profile-modal-card"><div class="modal-head"><h3>${esc(title)}</h3><button class="icon-btn small" data-action="close-player-modal">✕</button></div><div class="modal-scroll">${innerHtml}</div></div>`;
  wrap.addEventListener('click', (e) => {
    if (e.target === wrap) closePlayerProfileModal();
    const closeBtn = (e.target as HTMLElement | null)?.closest('[data-action="close-player-modal"]');
    if (closeBtn) closePlayerProfileModal();
  });
  document.body.appendChild(wrap);
  return wrap;
}

async function copyText(text: string): Promise<void> {
  const v = String(text || '').trim();
  if (!v) return;
  try { await navigator.clipboard.writeText(v); toast('Скопировано', 'ok'); return; } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = v; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.focus(); ta.select();
    document.execCommand('copy'); ta.remove();
    toast('Скопировано', 'ok');
  } catch { toast('Не удалось скопировать', 'err'); }
}

function renderOwnProfileHtml(): string {
  const p = session.profile;
  const settings = getProfileSettings();
  const uniq = uniqueChips(p);
  const total = CHIPS.length;
  const pct = total ? Math.round((uniq / total) * 100) : 0;
  const series = seriesProgress(p);
  const seriesDone = series.filter((s) => s.complete).length;
  const achDone = p.achievements.length;
  const winRate = p.stats.gamesPlayed ? Math.round((p.stats.gamesWon / p.stats.gamesPlayed) * 100) : 0;
  const qs = questSummary(p);
  const cal = getLoginCalendarView(p);
  const equipped = p.equippedBita ? bitaLabel(p.equippedBita) : 'рука';
  const topChips = Object.entries(p.inventory || {})
    .filter(([, c]) => c > 0)
    .sort((a, b) => (b[1] || 0) - (a[1] || 0))
    .slice(0, 12);

  const privacyOpt = (name: string, val: keyof LocalProfileSettings['privacy'], hint: string) => `
    <label class="auth-field profile-privacy-field">
      <span class="auth-label">${esc(name)}</span>
      <select class="dom-input" data-profile-setting="${esc(val)}">
        <option value="public" ${settings.privacy[val] === 'public' ? 'selected' : ''}>Публично</option>
        <option value="friends" ${settings.privacy[val] === 'friends' ? 'selected' : ''}>Только друзья</option>
        <option value="private" ${settings.privacy[val] === 'private' ? 'selected' : ''}>Приватно</option>
      </select>
      <span class="muted profile-field-hint">${esc(hint)}</span>
    </label>`;

  return `
    <div class="player-profile-view player-profile-view-v2">
      <section class="player-profile-hero">
        <div class="profile-hero-avatar">${esc((p.name || 'И').trim().charAt(0).toUpperCase() || 'И')}</div>
        <div class="profile-hero-meta">
          <div class="profile-hero-title">${esc(p.name || 'Игрок')} <span class="id-code id-code-inline">${esc(formatTag(null, myAccountIdSafe()))}</span></div>
          <div class="profile-hero-sub">Это ваш публичный профиль: статистика, коллекция, личные данные и настройки видимости.</div>
        </div>
      </section>

      <section class="portal-card profile-card player-profile-section">
        <div class="card-head-row"><h2 class="card-title">${icon('chart', 18)}<span>Статистика и прогресс</span></h2></div>
        <div class="stats-grid profile-stats-grid player-stats-grid">
          <div class="stat"><span class="stat-label">Матчей</span><strong>${p.stats.gamesPlayed}</strong></div>
          <div class="stat"><span class="stat-label">Побед</span><strong>${p.stats.gamesWon}</strong></div>
          <div class="stat"><span class="stat-label">Винрейт</span><strong>${winRate}%</strong></div>
          <div class="stat"><span class="stat-label">Баланс</span><strong>${p.balance} 🪙</strong></div>
          <div class="stat"><span class="stat-label">Серия</span><strong>${p.stats.winStreak}</strong></div>
          <div class="stat"><span class="stat-label">Лучшая серия</span><strong>${p.stats.bestWinStreak}</strong></div>
          <div class="stat"><span class="stat-label">Задания сегодня</span><strong>${qs.done}/${qs.total}</strong></div>
          <div class="stat"><span class="stat-label">Календарь</span><strong>${cal.index}/30</strong></div>
        </div>
        <div class="player-section-divider"></div>
        <div class="card-head-row"><h2 class="card-title">${icon('collection', 18)}<span>Коллекция и снаряжение</span></h2></div>
        <div class="profile-progress-block">
          <div class="progress-meta"><span>Уникальные фишки</span><strong>${uniq}/${total} · ${pct}%</strong></div>
          <div class="progress-bar"><span style="width:${pct}%"></span></div>
        </div>
        <div class="stats-grid profile-stats-grid player-stats-grid" style="margin-top:10px">
          <div class="stat"><span class="stat-label">Серии</span><strong>${seriesDone}/${series.length}</strong></div>
          <div class="stat"><span class="stat-label">Достижения</span><strong>${achDone}/${ACHIEVEMENTS.length}</strong></div>
          <div class="stat"><span class="stat-label">Дубли</span><strong>${totalDuplicateCopies(p)}</strong></div>
          <div class="stat"><span class="stat-label">Биты</span><strong>${(p.ownedBitas || []).length}</strong></div>
        </div>
        <p class="profile-section-note">Экипировано: <strong>${esc(equipped)}</strong></p>
        <div class="player-subsection">
          <h3 class="player-subtitle">Топ фишек в инвентаре</h3>
          <div class="list-cards compact chips-list-compact">
            ${topChips.length ? topChips.map(([id, c]) => `<div class="list-card"><div class="list-card-main"><strong>${esc(chipLabel(id))}</strong></div><div class="list-card-actions"><span class="badge-inline">x${c}</span></div></div>`).join('') : '<div class="empty-note">Инвентарь пуст.</div>'}
          </div>
        </div>
      </section>

      <section class="portal-card profile-card player-profile-section">
        <div class="card-head-row"><h2 class="card-title">${icon('profile', 18)}<span>Личные данные</span></h2></div>
        <p class="profile-section-note">Заполняйте только то, чем готовы делиться. Видимость каждого раздела настраивается ниже.</p>
        <div class="profile-form-grid player-form-grid">
          <label class="auth-field"><span class="auth-label">Статус</span><input class="auth-input" data-personal="status" maxlength="80" value="${esc(settings.personal.status)}" placeholder="Напр.: играю вечерами"></label>
          <label class="auth-field"><span class="auth-label">Город</span><input class="auth-input" data-personal="city" maxlength="64" value="${esc(settings.personal.city)}" placeholder="Город"></label>
          <label class="auth-field span-2"><span class="auth-label">О себе</span><input class="auth-input" data-personal="about" maxlength="280" value="${esc(settings.personal.about)}" placeholder="Коротко о себе"></label>
          <label class="auth-field span-2"><span class="auth-label">Контакт / ссылка</span><input class="auth-input" data-personal="contact" maxlength="120" value="${esc(settings.personal.contact)}" placeholder="Только если хотите делиться"></label>
        </div>
      </section>

      <section class="portal-card profile-card player-profile-section">
        <div class="card-head-row"><h2 class="card-title">${icon('settings', 18)}<span>Приватность и синхронизация</span></h2></div>
        <p class="profile-section-note">Выберите, кто видит разделы вашего профиля при просмотре другими игроками.</p>
        <div class="privacy-grid player-privacy-grid">
          ${privacyOpt('Статистика', 'stats', 'Матчи, победы, прогресс')}
          ${privacyOpt('Инвентарь', 'inventory', 'Коллекция, фишки, биты')}
          ${privacyOpt('Личные данные', 'personal', 'Статус, город, о себе, контакт')}
        </div>
        <div class="player-save-row">
          <button class="cta cta-primary" data-action="save-profile-settings">${icon('settings', 14)}<span>Сохранить и синхронизировать</span></button>
          <p class="profile-section-note">Синхронизация доступна при онлайн-подключении. Настройки сохраняются локально.</p>
        </div>
      </section>
    </div>`;
}

function renderRemoteProfileHtml(prof: any): string {
  const name = esc(prof?.name || 'Игрок');
  const tag = esc(formatTag(prof?.tag, prof?.accountId));
  const isFriendRemote = !!prof?.isFriend;
  const access = prof?.access || {};
  const stats = prof?.stats || null;
  const inventory = prof?.inventory || null;
  const personal = prof?.personal || null;
  const lb = prof?.leaderboard || null;

  const accessLine = (k: string, label: string) => {
    const granted = access[k] === 'granted';
    return `<span class="player-access-pill ${granted ? 'is-open' : 'is-closed'}">${esc(label)}: ${granted ? 'открыто' : 'ограничено'}</span>`;
  };

  const actions: string[] = [];
  if (prof?.accountId) {
    actions.push(`<button class="cta cta-primary small" data-action="player-dm" data-account-id="${esc(String(prof.accountId))}" data-name="${esc(String(prof.name || 'Игрок'))}" data-tag="${esc(String(prof.tag || ''))}">${icon('invite', 14)}<span>Написать</span></button>`);
    if (!isFriendRemote) actions.push(`<button class="cta cta-secondary small" data-action="player-friend-request" data-account-id="${esc(String(prof.accountId))}" data-name="${esc(String(prof.name || 'Игрок'))}">${icon('plus', 14)}<span>В друзья</span></button>`);
    actions.push(`<button class="cta cta-ghost small" data-action="player-copy-id" data-copy="${esc(String(prof.tag || prof.accountId))}">${icon('grid', 14)}<span>Копировать ID</span></button>`);
  }

  const invBlock = inventory ? `
    <section class="portal-card profile-card player-profile-section">
      <div class="card-head-row"><h2 class="card-title">${icon('collection', 18)}<span>Инвентарь</span></h2></div>
      ${inventory.summary ? `<div class="stats-grid profile-stats-grid player-stats-grid">
        <div class="stat"><span class="stat-label">Уникальных</span><strong>${inventory.summary.uniqueChips || 0}/${inventory.summary.totalChipsOwned || CHIPS.length}</strong></div>
        <div class="stat"><span class="stat-label">Дубли</span><strong>${inventory.summary.duplicateCopies || 0}</strong></div>
        <div class="stat"><span class="stat-label">Биты</span><strong>${inventory.summary.ownedBitas || 0}</strong></div>
        <div class="stat"><span class="stat-label">Достижения</span><strong>${inventory.summary.achievements || 0}</strong></div>
      </div>` : ''}
      ${inventory.equippedBita ? `<p class="profile-section-note">Экипировано: <strong>${esc(bitaLabel(String(inventory.equippedBita)))}</strong></p>` : ''}
      ${Array.isArray(inventory.topChips) && inventory.topChips.length ? `<div class="player-subsection"><h3 class="player-subtitle">Фишки в коллекции</h3><div class="list-cards compact chips-list-compact">${inventory.topChips.slice(0, 12).map((x: any) => `<div class="list-card"><div class="list-card-main"><strong>${esc(chipLabel(String(x.defId || '')))}</strong></div><div class="list-card-actions"><span class="badge-inline">x${Math.max(1, Number(x.count || 1))}</span></div></div>`).join('')}</div></div>` : `<div class="empty-note">Детали коллекции не переданы.</div>`}
    </section>` : `
    <section class="portal-card profile-card player-profile-section">
      <div class="card-head-row"><h2 class="card-title">${icon('collection', 18)}<span>Инвентарь</span></h2></div>
      <div class="empty-note">Инвентарь недоступен: раздел ограничен приватностью или профиль ещё не синхронизирован.</div>
    </section>`;

  const statsBlock = stats ? `
    <section class="portal-card profile-card player-profile-section">
      <div class="card-head-row"><h2 class="card-title">${icon('chart', 18)}<span>Статистика</span></h2></div>
      <div class="stats-grid profile-stats-grid player-stats-grid">
        <div class="stat"><span class="stat-label">Матчей</span><strong>${stats.gamesPlayed || 0}</strong></div>
        <div class="stat"><span class="stat-label">Побед</span><strong>${stats.gamesWon || 0}</strong></div>
        <div class="stat"><span class="stat-label">Серия</span><strong>${stats.winStreak || 0}</strong></div>
        <div class="stat"><span class="stat-label">Лучшая серия</span><strong>${stats.bestWinStreak || 0}</strong></div>
        <div class="stat"><span class="stat-label">Выбито</span><strong>${stats.chipsWon || 0}</strong></div>
        <div class="stat"><span class="stat-label">Баланс</span><strong>${stats.balance || 0} 🪙</strong></div>
      </div>
    </section>` : `
    <section class="portal-card profile-card player-profile-section">
      <div class="card-head-row"><h2 class="card-title">${icon('chart', 18)}<span>Статистика</span></h2></div>
      <div class="empty-note">Статистика недоступна: раздел ограничен приватностью или профиль ещё не синхронизирован.</div>
    </section>`;

  const personalFields = personal ? [
    personal.status ? `<div class="list-card player-info-row"><div class="list-card-main"><strong>Статус</strong><div class="muted">${esc(String(personal.status))}</div></div></div>` : '',
    personal.about ? `<div class="list-card player-info-row"><div class="list-card-main"><strong>О себе</strong><div class="muted">${esc(String(personal.about))}</div></div></div>` : '',
    personal.city ? `<div class="list-card player-info-row"><div class="list-card-main"><strong>Город</strong><div class="muted">${esc(String(personal.city))}</div></div></div>` : '',
    personal.contact ? `<div class="list-card player-info-row"><div class="list-card-main"><strong>Контакт</strong><div class="muted">${esc(String(personal.contact))}</div></div></div>` : '',
  ].filter(Boolean).join('') : '';
  const personalBlock = personal ? `
    <section class="portal-card profile-card player-profile-section">
      <div class="card-head-row"><h2 class="card-title">${icon('profile', 18)}<span>Личные данные</span></h2></div>
      <div class="list-cards compact">${personalFields || `<div class="empty-note">Личные данные не заполнены.</div>`}</div>
    </section>` : `
    <section class="portal-card profile-card player-profile-section">
      <div class="card-head-row"><h2 class="card-title">${icon('profile', 18)}<span>Личные данные</span></h2></div>
      <div class="empty-note">Личные данные недоступны: раздел ограничен приватностью или профиль ещё не синхронизирован.</div>
    </section>`;

  return `
    <div class="player-profile-view player-profile-view-v2">
      <section class="player-profile-hero">
        <div class="profile-hero-avatar">${esc((prof?.name || 'И').trim().charAt(0).toUpperCase() || 'И')}</div>
        <div class="profile-hero-meta">
          <div class="profile-hero-title">${name} ${tag ? `<span class="id-code id-code-inline">${tag}</span>` : ''}</div>
          <div class="profile-hero-sub">${isFriendRemote ? 'В друзьях' : 'Игрок'}${prof?.hasSharedProfile ? ' · профиль синхронизирован' : ' · профиль не синхронизирован'}${lb ? ` · рейтинг: ${lb.chips || 0} уник., ${lb.wins || 0} побед` : ''}</div>
          <div class="player-access-row">${accessLine('stats', 'Статистика')}${accessLine('inventory', 'Инвентарь')}${accessLine('personal', 'Личные')}</div>
        </div>
        ${actions.length ? `<div class="profile-hero-actions">${actions.join('')}</div>` : ''}
      </section>

      ${statsBlock}
      ${invBlock}
      ${personalBlock}
    </div>`;
}

export async function openPlayerProfile(ref: PlayerRef): Promise<void> {
  closePlayerMenu();
  const me = isMeRef(ref);
  if (me || !ref.accountId) {
    openSimpleModalDom('player-profile-modal', 'Профиль игрока', renderOwnProfileHtml());
    void syncMySharedProfile(false);
    return;
  }
  const modal = openSimpleModalDom('player-profile-modal', 'Профиль игрока', `<div class="empty-note">Загрузка профиля…</div>`);
  if (net().status !== 'online') {
    const body = modal.querySelector('.modal-scroll');
    if (body) body.innerHTML = `<div class="empty-note">Нет подключения к серверу. Профиль другого игрока доступен только онлайн.</div>
      <div class="list-card-actions" style="margin-top:10px"><button class="cta cta-secondary small" data-action="player-dm" data-account-id="${esc(String(ref.accountId))}" data-name="${esc(String(ref.name || 'Игрок'))}" data-tag="${esc(String(ref.tag || ''))}">Написать</button></div>`;
    return;
  }
  try {
    const res = await net().profileGet({ accountId: String(ref.accountId), query: String(ref.accountId) });
    if ((res as any)?.error) {
      // fallback for older running server without profile:get support
      if (String((res as any).error) === 'unknown_command') {
        const body = modal.querySelector('.modal-scroll');
        const acc = esc(String(ref.accountId));
        const nm = esc(String(ref.name || 'Игрок'));
        const tg = esc(String(ref.tag || ''));
        if (body) body.innerHTML = `<div class="empty-note">Сервер ещё не поддерживает просмотр чужого профиля/инвентаря. Перезапустите backend (dev:all) после обновления.</div>
          <div class="list-card-actions" style="margin-top:10px;flex-wrap:wrap">
            <button class="cta cta-secondary small" data-action="player-dm" data-account-id="${acc}" data-name="${nm}" data-tag="${tg}">Написать</button>
            <button class="cta cta-ghost small" data-action="player-friend-request" data-account-id="${acc}" data-name="${nm}">В друзья</button>
          </div>`;
        return;
      }
      const body = modal.querySelector('.modal-scroll');
      if (body) body.innerHTML = `<div class="empty-note">${esc(errorText(String((res as any).error)))}</div>`;
      return;
    }
    const prof = (res as any).profile || null;
    const body = modal.querySelector('.modal-scroll');
    if (body) body.innerHTML = prof ? renderRemoteProfileHtml(prof) : `<div class="empty-note">Профиль не найден.</div>`;
  } catch {
    const body = modal.querySelector('.modal-scroll');
    if (body) body.innerHTML = `<div class="empty-note">Не удалось загрузить профиль.</div>`;
  }
}

function isAlreadyFriend(accountId: string, name: string): boolean {
  try {
    if (accountId) {
      const social = (window as any).__chipsGetSocialState?.();
      if (social?.friends?.some((f: any) => String(f.accountId) === String(accountId))) return true;
    }
  } catch {}
  try {
    return isFriend(session.profile, normalizeFriendName(name));
  } catch { return false; }
}

export function openPlayerMenu(ref: PlayerRef, anchor: HTMLElement): void {
  closePlayerMenu();
  if (ref.isBot) return;
  const me = isMeRef(ref);
  const rect = anchor.getBoundingClientRect();
  const menu = document.createElement('div');
  menu.id = 'player-menu-popover';
  menu.className = 'me-menu panel player-menu-popover is-open';
  menu.setAttribute('role', 'menu');
  const name = String(ref.name || 'Игрок');
  const tag = formatTag(ref.tag, ref.accountId);
  const id = String(ref.accountId || '').trim();
  const canAdd = !me && !!id && !isAlreadyFriend(id, name);

  const items: string[] = [];
  items.push(`<div class="player-menu-head"><strong title="${esc(name)}">${esc(name)}</strong>${tag ? `<span class="id-code id-code-inline">${esc(tag)}</span>` : ''}</div>`);
  items.push(`<button role="menuitem" type="button" data-action="player-open-profile" data-account-id="${esc(id)}" data-name="${esc(name)}" data-tag="${esc(String(ref.tag || ''))}">${icon('profile', 16)} Профиль</button>`);
  if (!me && id) items.push(`<button role="menuitem" type="button" data-action="player-dm" data-account-id="${esc(id)}" data-name="${esc(name)}" data-tag="${esc(String(ref.tag || ''))}">${icon('invite', 16)} Написать</button>`);
  if (canAdd) items.push(`<button role="menuitem" type="button" data-action="player-friend-request" data-account-id="${esc(id)}" data-name="${esc(name)}">${icon('plus', 16)} В друзья</button>`);
  if (id || tag) items.push(`<button role="menuitem" type="button" data-action="player-copy-id" data-copy="${esc(tag || id)}">${icon('grid', 16)} Копировать ID</button>`);
  if (me) {
    items.push(`<button role="menuitem" type="button" data-action="player-open-self-profile">${icon('profile', 16)} Мой профиль</button>`);
    items.push(`<button role="menuitem" type="button" data-action="go-view" data-view="profile">${icon('settings', 16)} Страница профиля</button>`);
  }

  menu.innerHTML = items.join('');
  menu.style.position = 'fixed';
  menu.style.zIndex = '4000';
  menu.style.left = '8px';
  menu.style.top = `${Math.min(window.innerHeight - 20, rect.bottom + 6)}px`;
  menu.removeAttribute('hidden');
  document.body.appendChild(menu);

  // position within viewport using measured width
  const mr = menu.getBoundingClientRect();
  const width = mr.width || 240;
  const preferredLeft = rect.left + (rect.width / 2) - (width / 2);
  const left = Math.max(8, Math.min(window.innerWidth - width - 8, preferredLeft));
  menu.style.left = `${left}px`;
  if (mr.bottom > window.innerHeight - 8) {
    menu.style.top = `${Math.max(8, rect.top - mr.height - 6)}px`;
  }

  const onDoc = (e: MouseEvent) => {
    const t = e.target as Node | null;
    if (t && menu.contains(t)) return;
    closePlayerMenu();
    document.removeEventListener('mousedown', onDoc, true);
    window.removeEventListener('scroll', onScroll, true);
  };
  const onScroll = () => { closePlayerMenu(); window.removeEventListener('scroll', onScroll, true); document.removeEventListener('mousedown', onDoc, true); };
  window.setTimeout(() => {
    document.addEventListener('mousedown', onDoc, true);
    window.addEventListener('scroll', onScroll, true);
  }, 0);
}

export async function handlePlayerMenuAction(action: string, el: HTMLElement): Promise<boolean> {
  if (action === 'player-open-profile') {
    const ref: PlayerRef = { accountId: el.dataset.accountId || null, name: el.dataset.name || null, tag: el.dataset.tag || null };
    closePlayerMenu();
    await openPlayerProfile(ref);
    return true;
  }
  if (action === 'player-open-self-profile') {
    closePlayerMenu();
    await openPlayerProfile({ accountId: myAccountIdSafe(), name: session.profile?.name || 'Игрок' });
    return true;
  }
  if (action === 'player-dm') {
    const accountId = String(el.dataset.accountId || '').trim();
    const name = String(el.dataset.name || 'Игрок').trim() || 'Игрок';
    const tag = String(el.dataset.tag || '').trim() || undefined;
    if (accountId) {
      closePlayerMenu();
      closePlayerProfileModal();
      try { (window as any).CHIPS_PORTAL?.go?.('friends'); } catch {}
      openDmWithPeer({ accountId, name, tag });
    }
    return true;
  }
  if (action === 'player-copy-id') {
    const copy = String(el.dataset.copy || el.dataset.accountId || '').trim();
    closePlayerMenu();
    await copyText(copy);
    return true;
  }
  if (action === 'player-friend-request') {
    closePlayerMenu();
    const accountId = String(el.dataset.accountId || '').trim();
    const name = String(el.dataset.name || '').trim();
    if (!accountId) return true;
    if (isAlreadyFriend(accountId, name)) { toast('Уже в друзьях', 'info'); return true; }
    if (net().status !== 'online') { toast('Нужна онлайн-связь, чтобы отправить заявку', 'err'); return true; }
    try {
      const res = await net().friendRequest({ toAccountId: accountId, toName: name, toQuery: accountId });
      if ((res as any)?.error) toast(errorText(String((res as any).error)), 'err');
      else toast((res as any).autoAccepted ? 'Теперь вы друзья' : 'Заявка отправлена', 'ok');
      try { void net().friendsSync(); } catch {}
    } catch { toast('Не удалось отправить заявку', 'err'); }
    return true;
  }
  if (action === 'save-profile-settings') {
    const modal = document.getElementById('player-profile-modal');
    if (modal) {
      const s = getProfileSettings();
      modal.querySelectorAll<HTMLInputElement>('[data-personal]').forEach((inp) => {
        const k = inp.dataset.personal as keyof LocalProfileSettings['personal'] | undefined;
        if (!k) return;
        (s.personal as any)[k] = String(inp.value || '').slice(0, 280);
      });
      modal.querySelectorAll<HTMLSelectElement>('[data-profile-setting]').forEach((sel) => {
        const k = sel.dataset.profileSetting as keyof LocalProfileSettings['privacy'] | undefined;
        const v = sel.value;
        if (!k) return;
        if (v === 'public' || v === 'friends' || v === 'private') (s.privacy as any)[k] = v;
      });
      saveProfileSettings(s);
      await syncMySharedProfile(true);
      toast('Профиль и настройки сохранены', 'ok');
    }
    return true;
  }
  if (action === 'close-player-modal') {
    closePlayerProfileModal();
    return true;
  }
  return false;
}

export function initPlayerProfileUI(): void {
  // Delegate clicks for player menu/profile actions globally (modal/menu buttons)
  document.addEventListener('click', (e) => {
    const t = e.target as HTMLElement | null;
    if (!t) return;
    // Chat author click -> open player menu instead of immediate DM
    const chatAuthor = t.closest<HTMLElement>('.chat-author');
    if (chatAuthor) {
      e.preventDefault();
      e.stopPropagation();
      const ref: PlayerRef = {
        accountId: chatAuthor.dataset.accountId || chatAuthor.dataset.query || null,
        name: chatAuthor.dataset.name || chatAuthor.textContent || 'Игрок',
        tag: null,
      };
      openPlayerMenu(ref, chatAuthor);
      return;
    }
    // Generic player name clickable elements
    const playerOpen = t.closest<HTMLElement>('[data-action="player-menu-open"]');
    if (playerOpen) {
      e.preventDefault();
      e.stopPropagation();
      const ref: PlayerRef = {
        accountId: playerOpen.dataset.accountId || null,
        name: playerOpen.dataset.name || 'Игрок',
        tag: playerOpen.dataset.tag || null,
      };
      openPlayerMenu(ref, playerOpen);
      return;
    }

    // Close popover menu when clicking navigation/action items inside it that are handled elsewhere
    const menu = document.getElementById('player-menu-popover');
    if (menu && menu.contains(t)) {
      const navEl = t.closest<HTMLElement>('[data-action="go-view"]');
      if (navEl) {
        closePlayerMenu();
        return; // allow default/global handlers to process navigation
      }
    }

    const actionEl = t.closest<HTMLElement>('[data-action^="player-"], [data-action="save-profile-settings"], [data-action="close-player-modal"]');
    if (actionEl) {
      const action = actionEl.dataset.action || '';
      if (action.startsWith('player-') || action === 'save-profile-settings' || action === 'close-player-modal') {
        e.preventDefault();
        e.stopPropagation();
        void handlePlayerMenuAction(action, actionEl);
      }
    }
  }, true);

  // Periodic sync of own shared profile when online
  try { window.setInterval(() => { void syncMySharedProfile(false); }, 45000); } catch {}
  try { net().onStatus((s) => { if (s === 'online') void syncMySharedProfile(true); }); } catch {}
  if (net().status === 'online') void syncMySharedProfile(true);
}
