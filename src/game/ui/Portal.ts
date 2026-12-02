import type Phaser from 'phaser';
import { SCENE_KEYS } from '../Constants';
import { session } from '../State';
import { CHIPS } from '../data/Chips';
import { BITA_BY_ID } from '../data/Bitas';
import { uniqueChips } from '../systems/Economy';
import { seriesProgress } from '../systems/Series';
import { initGamePages, refreshAllPages, onEnterMarketView } from './GamePages';
import { onEnterOnlineView, onEnterRoomView } from './DomOnline';
import { net } from '../net/Net';
import { isLocalMatchInProgress, forfeitLocalMatch, destroyLocalMatch } from './DomLocalMatch';
import { isBitaMatchInProgress, forfeitBitaMatch, destroyBitaMatch } from './DomBitaMatch';
import { isPuzzleMatchInProgress, forfeitPuzzleMatch, destroyPuzzleMatch } from './DomPuzzleMatch';

export type ViewId = 'auth' | 'home' | 'lobby' | 'collection' | 'market' | 'leaderboard' | 'friends' | 'online' | 'room' | 'match' | 'profile';

const AUTH_STORAGE_KEY = 'chips:registered_v1';

let currentView: ViewId = 'auth';
let gameRef: Phaser.Game | null = null;

export function isRegistered(): boolean {
  try {
    return localStorage.getItem(AUTH_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setRegistered(value: boolean): void {
  try {
    if (value) localStorage.setItem(AUTH_STORAGE_KEY, '1');
    else localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch { /* ignore */ }
}

function setText(id: string, value: string): void {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}

export function getCurrentView(): ViewId {
  return currentView;
}

const SIDEBAR_COLLAPSED_KEY = 'chips:sidebar-collapsed_v1';

function initSidebarToggle(): void {
  const portal = document.getElementById('portal');
  const btn = document.getElementById('sidebar-toggle') as HTMLButtonElement | null;
  if (!portal || !btn) return;

  const apply = (collapsed: boolean) => {
    portal.classList.toggle('sidebar-collapsed', collapsed);
    btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    btn.setAttribute('aria-label', collapsed ? 'Развернуть меню' : 'Свернуть меню');
    btn.setAttribute('title', collapsed ? 'Развернуть меню' : 'Свернуть меню');
  };

  let collapsed = false;
  try { collapsed = localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1'; } catch { /* ignore */ }
  apply(collapsed);

  btn.addEventListener('click', () => {
    const next = !portal.classList.contains('sidebar-collapsed');
    apply(next);
    try { localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0'); } catch { /* ignore */ }
  });
}

function initProfileMenu(): void {
  const wrap = document.getElementById('me-wrap');
  const toggle = document.getElementById('me-toggle') as HTMLButtonElement | null;
  const menu = document.getElementById('me-menu') as HTMLElement | null;
  if (!wrap || !toggle || !menu) return;

  const setOpen = (open: boolean) => {
    menu.classList.toggle('is-open', open);
    if (open) menu.removeAttribute('hidden');
    else menu.setAttribute('hidden', '');
    toggle.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  };

  const isOpen = () => menu.classList.contains('is-open');

  toggle.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    setOpen(!isOpen());
  });

  // Close when selecting any menu item (navigation/actions handled elsewhere)
  menu.addEventListener('click', (e) => {
    const item = (e.target as HTMLElement | null)?.closest<HTMLElement>('[role="menuitem"]');
    if (!item) return;
    setOpen(false);
  });

  document.addEventListener('click', (e) => {
    if (!isOpen()) return;
    const t = e.target as Node | null;
    if (t && wrap.contains(t)) return;
    setOpen(false);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) {
      setOpen(false);
      toggle.focus();
    }
  });

  // Close menu when app view changes programmatically
  const portal = document.getElementById('portal');
  if (portal) {
    const obs = new MutationObserver(() => { if (isOpen()) setOpen(false); });
    obs.observe(portal, { attributes: true, attributeFilter: ['class'] });
  }
}

function initNotifMenu(): void {
  const wrap = document.getElementById('notif-wrap');
  const toggle = document.getElementById('notif-toggle') as HTMLButtonElement | null;
  const menu = document.getElementById('notif-menu') as HTMLElement | null;
  if (!wrap || !toggle || !menu) return;

  const setOpen = (open: boolean) => {
    menu.classList.toggle('is-open', open);
    if (open) menu.removeAttribute('hidden');
    else menu.setAttribute('hidden', '');
    toggle.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  };

  const isOpen = () => menu.classList.contains('is-open');

  toggle.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    setOpen(!isOpen());
  });

  menu.addEventListener('click', (e) => {
    const item = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-notif-action], [data-action], [data-view]');
    if (!item) return;
    // allow action handlers to run, then close
    window.setTimeout(() => setOpen(false), 0);
  });

  document.addEventListener('click', (e) => {
    if (!isOpen()) return;
    const t = e.target as Node | null;
    if (t && wrap.contains(t)) return;
    setOpen(false);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) {
      setOpen(false);
      toggle.focus();
    }
  });

  const portal = document.getElementById('portal');
  if (portal) {
    const obs = new MutationObserver(() => { if (isOpen()) setOpen(false); });
    obs.observe(portal, { attributes: true, attributeFilter: ['class'] });
  }
}

function renderHubSections(): void {
  try {
    const p = session.profile;
    const uniq = uniqueChips(p);
    const total = CHIPS.length;
    const pct = total ? Math.round((uniq / total) * 100) : 0;

    setText('hub-collection-unique', String(uniq));
    setText('hub-collection-total', String(total));
    setText('hub-collection-balance', `${p.balance} 🪙`);
    setText('hub-collection-pct', `${pct}%`);
    const bar = document.getElementById('hub-collection-bar') as HTMLElement | null;
    if (bar) bar.style.width = `${pct}%`;

    const seriesHost = document.getElementById('hub-series');
    if (seriesHost) {
      const series = seriesProgress(p).slice(0, 6);
      seriesHost.innerHTML = series
        .map((s) => {
          const sp = s.total ? Math.round((s.owned / s.total) * 100) : 0;
          return `<div class="series-item"><div class="series-row"><span>${escapeHtml(s.name)}</span><strong>${s.owned}/${s.total}</strong></div><div class="progress-bar small"><span style="width:${sp}%"></span></div></div>`;
        })
        .join('');
    }

    setText('hub-stat-games', String(p.stats?.gamesPlayed ?? 0));
    setText('hub-stat-wins', String(p.stats?.gamesWon ?? 0));
    setText('hub-stat-streak', String(p.stats?.winStreak ?? 0));
    setText('hub-stat-best', String(p.stats?.bestWinStreak ?? 0));
    setText('hub-stat-chips-won', String(p.stats?.chipsWon ?? 0));
    setText('hub-stat-collection', `${uniq}/${total}`);

    const lbHost = document.getElementById('hub-local-leaderboard');
    if (lbHost) {
      const rows = [...(p.leaderboard || [])].sort((a, b) => b.chips - a.chips).slice(0, 8);
      if (!rows.length) {
        lbHost.innerHTML = `<div class="empty-note">Пока нет записей. Сыграй матч — и твой результат появится здесь.</div>`;
      } else {
        lbHost.innerHTML = rows
          .map((r, i) => `<div class="lb-row"><span class="lb-rank">#${i + 1}</span><span class="lb-name">${escapeHtml(r.name || 'Игрок')}</span><strong>${r.chips} 🪙</strong></div>`)
          .join('');
      }
    }

    setText('hub-market-balance', `${p.balance} 🪙`);
    setText('hub-market-bitas', String(p.ownedBitas?.length ?? 0));
    const equipped = p.equippedBita ? BITA_BY_ID[p.equippedBita]?.name || p.equippedBita : 'рука';
    setText('hub-market-equipped', equipped);

    setText('hub-online-name', p.name || 'Игрок');
    setText('hub-online-balance', `${p.balance} 🪙`);
  } catch {
    /* ignore */
  }
}

export function refreshPortalStats(): void {
  try {
    const p = session.profile;
    const uniq = uniqueChips(p);
    const name = p.name || 'Игрок';
    const initial = (name.trim().charAt(0) || '•').toUpperCase();
    setText('portal-name', name);
    setText('portal-header-name', name);
    setText('portal-header-avatar', initial);
    const meBtn = document.getElementById('me-toggle');
    if (meBtn) {
      meBtn.setAttribute('title', `Профиль: ${name}`);
      meBtn.setAttribute('aria-label', `Профиль: ${name}`);
    }
    setText('portal-balance', String(p.balance));
    setText('portal-balance-hero', String(p.balance));
    setText('portal-collection', `${uniq}/${CHIPS.length}`);
    setText('portal-wins', String(p.stats?.gamesWon ?? 0));
  } catch {
    /* profile not ready yet */
  }
  renderHubSections();
}

function activateView(view: ViewId, activeEl?: HTMLElement | null): void {
  // Gate: require auth for portal views
  if (!isRegistered() && view !== 'auth') {
    view = 'auth';
  }

  // Guard: leaving an in-progress local/bita/puzzle match
  if (currentView === 'match' && view !== 'match') {
    try {
      if (isLocalMatchInProgress()) {
        const ok = window.confirm('Покинуть партию? Ставка не вернётся, засчитается поражение.');
        if (!ok) return;
        forfeitLocalMatch();
      } else if (isBitaMatchInProgress()) {
        const ok = window.confirm('Покинуть тренировку «Бита»? Будет засчитано поражение.');
        if (!ok) return;
        forfeitBitaMatch();
      } else if (isPuzzleMatchInProgress()) {
        const ok = window.confirm('Прервать задачку? Прогресс попытки не сохранится.');
        if (!ok) return;
        forfeitPuzzleMatch();
      } else {
        // finished match overlay still open -> clean up
        try { destroyLocalMatch(); } catch {}
        try { destroyBitaMatch(); } catch {}
        try { destroyPuzzleMatch(); } catch {}
      }
    } catch { /* ignore */ }
  }

  currentView = view;
  for (const panel of document.querySelectorAll<HTMLElement>('[data-view-panel]')) {
    panel.classList.toggle('is-active', panel.dataset.viewPanel === view);
  }
  for (const link of document.querySelectorAll<HTMLElement>('.nav-link')) {
    if (activeEl && link === activeEl) {
      link.classList.add('is-active');
    } else if (activeEl) {
      link.classList.remove('is-active');
    } else {
      link.classList.toggle('is-active', link.dataset.view === view);
    }
  }

  const portal = document.getElementById('portal');
  portal?.classList.toggle('mode-match', view === 'match');
  portal?.classList.toggle('mode-auth', view === 'auth');
  portal?.classList.toggle('mode-room', view === 'room');

  if (view === 'auth') {
    try {
      const name = (session.profile?.name || '').trim();
      const v = name && name !== 'Игрок' ? name : '';
      const login = document.getElementById('auth-login-name') as HTMLInputElement | null;
      const reg = document.getElementById('auth-register-name') as HTMLInputElement | null;
      if (login && !login.value) login.value = v;
      if (reg && !reg.value) reg.value = v;
    } catch { /* ignore */ }
  }

  if (view === 'online') {
    try { onEnterOnlineView(); } catch { /* ignore */ }
  } else if (view === 'room') {
    try { onEnterRoomView(); } catch { /* ignore */ }
  } else if (view === 'friends') {
    try { if (net().status === 'online') void net().friendsSync(); } catch { /* ignore */ }
  } else if (view === 'market') {
    try { onEnterMarketView(); } catch { /* ignore */ }
  }

  refreshPortalStats();
  if (view !== 'auth') refreshAllPages();
}

function ensureGameReady(): Promise<Phaser.Game | null> {
  return new Promise((resolve) => {
    if (gameRef) return resolve(gameRef);
    let tries = 0;
    const tick = (): void => {
      const g = (window as unknown as { CHIPS?: { game?: Phaser.Game } }).CHIPS?.game || null;
      if (g) {
        gameRef = g;
        resolve(g);
        return;
      }
      tries += 1;
      if (tries > 120) return resolve(null);
      window.setTimeout(tick, 50);
    };
    tick();
  });
}

/**
 * Legacy scene opener (kept for compatibility). With DOM match/online this is
 * rarely used, but it can still start a Phaser scene if explicitly requested.
 */
export async function openScene(sceneKey: string, data?: unknown): Promise<void> {
  const game = await ensureGameReady();
  if (!game) return;
  try {
    const manager = game.scene;
    const active = manager.getScenes(true).map((s) => s.scene.key);
    for (const key of active) {
      if (key !== SCENE_KEYS.BOOT && key !== sceneKey) manager.stop(key);
    }
    if (manager.isSleeping(sceneKey)) manager.wake(sceneKey);
    manager.start(sceneKey, data as any);
    manager.bringToTop(sceneKey);
  } catch {
    try { (game.scene as any).start(sceneKey, data); } catch { /* ignore */ }
  }
}

async function handleAction(target: HTMLElement): Promise<void> {
  const view = target.dataset.view as ViewId | undefined;
  const scene = target.dataset.scene;
  const navTarget = target.closest<HTMLElement>('.nav-link');

  // Legacy explicit scene navigation (e.g. old links) - open in hidden canvas if needed.
  if (scene) {
    await openScene(scene);
    refreshPortalStats();
    return;
  }
  if (view) {
    activateView(view, navTarget || target);
  }
  refreshPortalStats();
}

export function initPortal(): void {
  if (typeof document === 'undefined') return;
  initGamePages();
  refreshPortalStats();
  window.setInterval(refreshPortalStats, 1500);

  document.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-view],[data-scene]');
    if (!target) return;
    if (target.hasAttribute('data-fullscreen') || target.id === 'btn-install') return;
    // elements with data-action are handled by GamePages unless they also explicitly navigate
    if (target.hasAttribute('data-action') && !target.hasAttribute('data-view') && !target.hasAttribute('data-scene')) return;
    event.preventDefault();
    void handleAction(target);
  });

  (window as unknown as { CHIPS_PORTAL?: unknown }).CHIPS_PORTAL = {
    go(view: ViewId, scene?: string, data?: unknown) {
      activateView(view);
      if (scene) void openScene(scene, data);
      refreshPortalStats();
    },
    refresh() {
      refreshPortalStats();
      refreshAllPages();
    },
    view: () => currentView,
  };

  initSidebarToggle();
  initProfileMenu();
  initNotifMenu();

  // Existing local profiles should not be blocked by new auth gate
  try {
    const p = session.profile;
    const hasProgress = (p.stats?.gamesPlayed ?? 0) > 0 || (p.balance ?? 0) !== 80 || Object.keys(p.inventory || {}).length > 0 || (p.achievements || []).length > 0 || (p.ownedBitas || []).length > 0;
    if (!isRegistered() && hasProgress) setRegistered(true);
  } catch { /* ignore */ }

  if (!isRegistered()) {
    activateView('auth');
  } else {
    activateView('home');
    if (location.hash === '#lobby') activateView('lobby');
    if (location.hash === '#online') activateView('online');
    if (location.hash === '#room') activateView('room');
    if (location.hash === '#match') activateView('match');
    if (location.hash === '#profile') activateView('profile');
    if (location.hash === '#friends') activateView('friends');
    if (location.hash === '#leaderboard') activateView('leaderboard');
  }
}