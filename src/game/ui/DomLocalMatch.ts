import { AI, NEWBIE_SAFE_MATCHES, SMASH, TURN_SECONDS } from '../Constants';
import { session } from '../State';
import { getBita } from '../data/Bitas';
import { getChip } from '../data/Chips';
import { addChip, removeChip, uniqueChips } from '../systems/Economy';
import { bitaLevel } from '../systems/Forge';
import {
  createMatch,
  expectedFlips,
  isTossActive,
  pickAiFocus,
  pickAiPower,
  playTurn,
  powerOf,
  type MatchConfig,
} from '../systems/MatchEngine';
import { recordLeaderboard, checkAchievements } from '../systems/Progression';
import { recordDistrictResult, getDistrictStars } from '../systems/DistrictProgress';
import { getDistrictLevel } from '../data/District';
import { syncSeries } from '../systems/Series';
import { questEvent } from '../systems/Quests';
import { net } from '../net/Net';
import type { MatchState, SmashReport } from '../Types';
import { audio, silenceAll } from './Audio';
import { icon } from './Icons';

const PM_MIN = SMASH.POWER_MULT_MIN;
const PM_MAX = SMASH.POWER_MULT_MAX;
const PULL_MAX_PX = 240;
const PULL_MIN_FIRE_PX = 6;

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function getBitaSafe(id: string | null | undefined) {
  if (!id) return null;
  try {
    return getBita(id);
  } catch {
    return null;
  }
}

function chipFaceColor(defId: string): string {
  try {
    const c = getChip(defId);
    return `#${c.faceColor.toString(16).padStart(6, '0')}`;
  } catch {
    return '#666';
  }
}

type LocalMatchOpts = {
  stackPerPlayer: number;
  opponentIsAI: boolean;
  /** Override player's bita for this match (null = no bita/throw mode). */
  playerBitaId?: string | null;
  /** District campaign context for progress recording. */
  district?: { level: number; margin: number };
};

interface DomRefs {
  root: HTMLElement;
  status: HTMLElement;
  stackCount: HTMLElement;
  stackColumn: HTMLElement;
  fieldChips: HTMLElement;
  reticle: HTMLElement;
  p0: HTMLElement;
  p1: HTMLElement;
  p0Count: HTMLElement;
  p1Count: HTMLElement;
  p0Mods: HTMLElement;
  p1Mods: HTMLElement;
  gaugeFill: HTMLElement;
  gaugePct: HTMLElement;
  gaugeVFill: HTMLElement | null;
  expect: HTMLElement;
  holdPad: HTMLElement;
  holdFill: HTMLElement;
  overlay: HTMLElement;
  arena: HTMLElement;
  timer: HTMLElement | null;
  pullBand: HTMLElement | null;
  pullLabel: HTMLElement | null;
  hint: HTMLElement | null;
}

type PullState = { id: number; x0: number; y0: number; x: number; y: number };

let active = false;
let opts: LocalMatchOpts = { stackPerPlayer: 5, opponentIsAI: true };
let state: MatchState | null = null;
let rng = session.rng;
let refs: DomRefs | null = null;

let busy = false;
let finished = false;
let pulling = false;
let pull: PullState | null = null;
let aimT = 0.5;
let powerMultiplier: number = PM_MIN;
let rafId: number | null = null;
let aiTimer: number | null = null;
let destroyed = false;

let turnTimerId: number | null = null;
let turnDeadline = 0;
let initialPotTypes: string[] = [];
let gamesPlayedBeforeMatch = 0;

let globalMoveHandler: ((e: PointerEvent) => void) | null = null;
let globalUpHandler: ((e: PointerEvent) => void) | null = null;
let globalCancelHandler: ((e: PointerEvent) => void) | null = null;

function $(sel: string, root: ParentNode = document): HTMLElement | null {
  return root.querySelector<HTMLElement>(sel);
}

function setText(el: HTMLElement | null, text: string): void {
  if (el) el.textContent = text;
}

function portalGo(view: string): void {
  try {
    (window as any).CHIPS_PORTAL?.go(view);
  } catch { /* ignore */ }
}

function refreshPortal(): void {
  try {
    (window as any).CHIPS_PORTAL?.refresh?.();
  } catch { /* ignore */ }
}

function getHost(): HTMLElement | null {
  return document.getElementById('page-match');
}

function clearTurnTimer(): void {
  if (turnTimerId != null) { window.clearInterval(turnTimerId); turnTimerId = null; }
  turnDeadline = 0;
}

function clearTimers(): void {
  if (rafId != null) { cancelAnimationFrame(rafId); rafId = null; }
  if (aiTimer != null) { window.clearTimeout(aiTimer); aiTimer = null; }
  clearTurnTimer();
}

function unbindGlobalInputs(): void {
  if (globalMoveHandler) window.removeEventListener('pointermove', globalMoveHandler);
  if (globalUpHandler) window.removeEventListener('pointerup', globalUpHandler);
  if (globalCancelHandler) window.removeEventListener('pointercancel', globalCancelHandler);
  globalMoveHandler = null;
  globalUpHandler = null;
  globalCancelHandler = null;
}

export function isLocalMatchActive(): boolean {
  return active;
}

export function isLocalMatchInProgress(): boolean {
  return active && !!state && !finished;
}

export function destroyLocalMatch(): void {
  destroyed = true;
  active = false;
  clearTimers();
  unbindGlobalInputs();
  pulling = false;
  pull = null;
  try { silenceAll(); } catch { /* ignore */ }
  const host = getHost();
  if (host) host.innerHTML = '';
  refs = null;
  state = null;
  finished = false;
  busy = false;
}

function renderShell(): void {
  const host = getHost();
  if (!host) return;
  host.innerHTML = `
    <div class="match-wrap">
      <div class="match-topbar">
        <button class="meta-btn" data-action="match-leave">${icon('back', 16)}<span>В лобби</span></button>
        <div class="match-title-block">
          <div class="eyebrow">Портал / Матч</div>
          <h2 class="stage-title">${icon('sword', 24)}<span>Матч во дворе</span></h2>
        </div>
        <div class="match-top-right">
          <span class="meta-pill">${icon('grid', 14)} Стопка: <strong id="m-stake">—</strong></span>
          <span class="meta-pill meta-pill-timer">${icon('target', 14)} Ход: <strong id="m-timer">—</strong></span>
          <span class="meta-pill">Баланс: <strong id="m-balance">—</strong></span>
        </div>
      </div>

      <div class="page-hero-band" style="margin-top:2px" id="m-rules-band">${icon('target', 16)}<span>Нажмите и тяните по столу для удара. На ход ${TURN_SECONDS} с.</span></div>

      <div class="match-layout">
        <div class="match-side">
          <div class="m-player" id="m-p0">
            <div class="m-player-head">
              <div class="m-avatar">P1</div>
              <div>
                <div class="m-name" id="m-p0-name">Игрок</div>
                <div class="m-bita" id="m-p0-bita">✊ без биты</div>
              </div>
              <div class="m-count" id="m-p0-count">0</div>
            </div>
            <div class="m-mods" id="m-p0-mods"></div>
          </div>
          <div class="m-player" id="m-p1">
            <div class="m-player-head">
              <div class="m-avatar">P2</div>
              <div>
                <div class="m-name" id="m-p1-name">Соперник</div>
                <div class="m-bita" id="m-p1-bita">✊ без биты</div>
              </div>
              <div class="m-count" id="m-p1-count">0</div>
            </div>
            <div class="m-mods" id="m-p1-mods"></div>
          </div>
          <div class="portal-card m-info-card">
            <h3 class="card-title">${icon('bolt', 18)}<span>Ход</span></h3>
            <div id="m-status" class="m-status">—</div>
            <div id="m-stack-count" class="muted" style="margin-top:6px">стопка: —</div>
            <div id="m-expect" class="muted" style="margin-top:8px"></div>
          </div>
        </div>

        <div class="match-arena" id="m-arena">
          <div class="m-turn-banner" id="m-turn-banner" aria-hidden="true"></div>

          <div class="m-felt mm-felt">
            <i class="m-table-front-rim" aria-hidden="true"></i>
            <div class="m-column-wrap">
              <div class="m-reticle" id="m-reticle"></div>
              <div class="m-aim-ghost" id="m-aim-ghost" aria-hidden="true"><i class="m-aim-sweetspot" aria-hidden="true"></i></div>
              <div class="m-throw-arc" id="m-throw-arc" aria-hidden="true"><i class="m-throw-arc-dot" aria-hidden="true"></i></div>
              <i class="m-slammer-trail" id="m-slammer-trail" aria-hidden="true"></i>
              <div class="m-stack-scene" aria-hidden="true">
                <div class="m-stack-table">
                  <i class="m-stack-base-ring"></i>
                  <i class="m-stack-ghost-outline" id="m-stack-ghost"></i>
                  <i class="m-stack-shadow"></i>
                  <div class="m-field-chips" id="m-field-chips"></div>
                  <div class="m-stack" id="m-stack"></div>
                  <i class="m-hit-ring"></i>
                  <i class="m-slammer" id="m-slammer"></i>
                </div>
              </div>
            </div>
            <div class="mm-pull-layer" id="m-pull-layer" aria-hidden="true">
              <svg class="mm-pull-band" id="m-pull-band"></svg>
              <div class="mm-pull-label" id="m-pull-label"></div>
            </div>
          </div>

          <div class="m-controls">
            <div class="m-gauge-block m-gauge-frame">
              <div class="m-gauge-head"><span>${icon('bolt', 14)} Сила удара</span><strong id="m-gauge-pct">0%</strong></div>
              <div class="m-gauge"><div class="m-gauge-fill" id="m-gauge-fill" style="width:0%"></div></div>
            </div>
            <button class="m-hold" id="m-hold" type="button">
              <span class="m-hold-fill" id="m-hold-fill"></span>
              <span class="m-hold-text" id="m-hold-text">${icon('target', 16)} <span>УДАР</span></span>
            </button>
            <div class="muted m-hint" id="m-hint">Нажмите и тяните вниз по столу — дальше сильнее. Отпустите для удара, верните к началу — отмена.</div>
          </div>

          <div class="m-fx-layer" id="m-fx" aria-hidden="true"></div>
          <div class="m-hit-flash" id="m-hit-flash" aria-hidden="true"></div>
          <div class="m-overlay" id="m-overlay" aria-hidden="true"></div>
        </div>
      </div>
    </div>
  `;

  refs = {
    root: host,
    status: host.querySelector('#m-status')!,
    stackCount: host.querySelector('#m-stack-count')!,
    stackColumn: host.querySelector('#m-stack')!,
    fieldChips: host.querySelector('#m-field-chips')!,
    reticle: host.querySelector('#m-reticle')!,
    p0: host.querySelector('#m-p0')!,
    p1: host.querySelector('#m-p1')!,
    p0Count: host.querySelector('#m-p0-count')!,
    p1Count: host.querySelector('#m-p1-count')!,
    p0Mods: host.querySelector('#m-p0-mods')!,
    p1Mods: host.querySelector('#m-p1-mods')!,
    gaugeFill: host.querySelector('#m-gauge-fill')!,
    gaugePct: host.querySelector('#m-gauge-pct')!,
    gaugeVFill: null,
    expect: host.querySelector('#m-expect')!,
    holdPad: host.querySelector('#m-hold')!,
    holdFill: host.querySelector('#m-hold-fill')!,
    overlay: host.querySelector('#m-overlay')!,
    arena: host.querySelector('#m-arena')!,
    timer: host.querySelector('#m-timer'),
    pullBand: host.querySelector('#m-pull-band'),
    pullLabel: host.querySelector('#m-pull-label'),
    hint: host.querySelector('#m-hint'),
  };
}

function currentPlayerHasBita(): boolean {
  if (!state) return false;
  return !!state.players[state.current]?.bitaId;
}

function startTurnTimer(): void {
  clearTurnTimer();
  if (!state || finished || destroyed) return;
  const cur = state.players[state.current];
  if (cur.isAI) {
    if (refs?.timer) setText(refs.timer, '—');
    return;
  }
  turnDeadline = Date.now() + TURN_SECONDS * 1000;
  const tick = () => {
    if (destroyed || !state || finished) { clearTurnTimer(); return; }
    const leftMs = Math.max(0, turnDeadline - Date.now());
    const sec = Math.ceil(leftMs / 1000);
    if (refs?.timer) setText(refs.timer, `${sec}с`);
    if (leftMs <= 0) {
      clearTurnTimer();
      if (!busy && !finished && state && !state.players[state.current].isAI) {
        // time over: auto-resolve turn
        cancelPull();
        powerMultiplier = PM_MIN;
        if (!currentPlayerHasBita()) aimT = 0.5;
        flashStatus(`⏱ Время вышло — автоход`);
        void performSmash();
      }
    }
  };
  tick();
  turnTimerId = window.setInterval(tick, 250);
}

export function startLocalMatch(
  stackPerPlayer: number,
  opponentIsAI: boolean,
  extra?: { playerBitaId?: string | null; district?: { level: number; margin: number } },
): void {
  destroyed = false;
  clearTimers();
  opts = { stackPerPlayer, opponentIsAI, playerBitaId: extra?.playerBitaId, district: extra?.district };
  const p = session.profile;
  session.save();
  refreshPortal();

  rng = session.rng;
  busy = false;
  finished = false;
  pulling = false;
  pull = null;
  aimT = 0.5;
  powerMultiplier = PM_MIN;
  active = true;
  gamesPlayedBeforeMatch = p.stats.gamesPlayed;

  const preferred = Object.keys(p.inventory).filter((id) => (p.inventory[id] ?? 0) > 0).slice(0, 10);
  const playerBitaId = extra?.playerBitaId !== undefined ? extra.playerBitaId : p.equippedBita;
  const aiBita = opponentIsAI ? (p.equippedBita ?? (rng.chance(0.35) ? 'bit_plastic' : null)) : null;
  const config: MatchConfig = {
    stake: stackPerPlayer,
    totalStack: stackPerPlayer * 2,
    preferredDefIds: preferred,
    playerName: p.name,
    opponentName: opponentIsAI ? '🤖 ИИ' : 'Игрок 2',
    opponentIsAI,
    playerBitaId,
    opponentBitaId: aiBita,
    playerBitaLevel: bitaLevel(p, playerBitaId),
    opponentBitaLevel: 1,
  };
  state = createMatch(config, rng);
  initialPotTypes = Array.from(new Set(state.stack.map((c) => c.defId)));

  portalGo('match');
  renderShell();
  if (refs?.fieldChips) refs.fieldChips.innerHTML = '';
  bindInputs();
  renderAll();
  updateTurnUi();
  maybeAiTurn();
}

function getArenaPoint(e: PointerEvent): { x: number; y: number } {
  const arena = refs?.arena;
  if (!arena) return { x: e.clientX, y: e.clientY };
  const r = arena.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

function pullDistance(p: PullState): number {
  return Math.hypot(p.x - p.x0, p.y - p.y0);
}

function pullPower01(p: PullState): number {
  return clamp(pullDistance(p) / PULL_MAX_PX, 0, 1);
}

function canShootNow(): boolean {
  return !!state && state.status === 'active' && !finished && !busy && !pulling && !state.players[state.current].isAI;
}

function beginPull(e: PointerEvent): void {
  if (!canShootNow() || !refs) return;
  if ((e.target as HTMLElement)?.closest('.m-result-card')) return;
  if ((e.target as HTMLElement)?.closest('.meta-btn')) return;
  // Aim: set from press position on stack for bita mode (1D focus 0..1)
  if (currentPlayerHasBita()) {
    const wrap = refs.stackColumn.parentElement as HTMLElement | null;
    if (wrap) {
      const rect = wrap.getBoundingClientRect();
      aimT = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    }
  } else {
    aimT = 0.5;
  }
  const pt = getArenaPoint(e);
  pull = { id: e.pointerId, x0: pt.x, y0: pt.y, x: pt.x, y: pt.y };
  pulling = true;
  powerMultiplier = PM_MIN;
  try { (e.target as HTMLElement)?.setPointerCapture?.(e.pointerId); } catch {}
  try { audio.chargeStart?.(); } catch {}
  refs.arena.classList.add('is-pulling');
  updatePullVisual();
}

function movePull(e: PointerEvent): void {
  if (!pulling || !pull || e.pointerId !== pull.id) return;
  const pt = getArenaPoint(e);
  pull.x = pt.x;
  pull.y = pt.y;
  const p01 = pullPower01(pull);
  powerMultiplier = PM_MIN + p01 * (PM_MAX - PM_MIN);
  updatePullVisual();
  try { audio.chargeSet?.(p01); } catch {}
}

function cancelPull(): void {
  if (!pulling) {
    clearPullVisual();
    return;
  }
  pulling = false;
  pull = null;
  powerMultiplier = PM_MIN;
  try { audio.chargeStop?.(); } catch {}
  if (refs) refs.arena.classList.remove('is-pulling');
  clearPullVisual();
  updateChargeUiStatic();
}

function endPull(e: PointerEvent): void {
  if (!pulling || !pull || e.pointerId !== pull.id) return;
  const dist = pullDistance(pull);
  const p01 = pullPower01(pull);
  pulling = false;
  pull = null;
  try { audio.chargeStop?.(); } catch {}
  if (refs) refs.arena.classList.remove('is-pulling');
  clearPullVisual();
  if (dist < PULL_MIN_FIRE_PX) {
    // cancel (верни палец — отмена / tap)
    powerMultiplier = PM_MIN;
    updateChargeUiStatic();
    return;
  }
  powerMultiplier = PM_MIN + p01 * (PM_MAX - PM_MIN);
  updateChargeUiStatic();
  void performSmash();
}

function bindInputs(): void {
  if (!refs) return;
  const { arena } = refs;

  arena.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement)?.closest('#m-hold')) {
      beginPull(e);
      return;
    }
    if ((e.target as HTMLElement)?.closest('.m-result-card')) return;
    if ((e.target as HTMLElement)?.closest('.meta-btn')) return;
    beginPull(e);
  });

  unbindGlobalInputs();
  globalMoveHandler = (e: PointerEvent) => movePull(e);
  globalUpHandler = (e: PointerEvent) => endPull(e);
  globalCancelHandler = (e: PointerEvent) => {
    if (pull && e.pointerId === pull.id) cancelPull();
  };
  window.addEventListener('pointermove', globalMoveHandler);
  window.addEventListener('pointerup', globalUpHandler);
  window.addEventListener('pointercancel', globalCancelHandler);
}

function renderAll(): void {
  if (!refs || !state) return;
  const p0 = state.players[0];
  const p1 = state.players[1];
  const per = opts.stackPerPlayer;
  setText($('#m-stake', refs.root), `${per}+${per} (${per * 2})`);
  setText($('#m-balance', refs.root), String(session.profile.balance));
  setText($('#m-p0-name', refs.root), p0.name);
  setText($('#m-p1-name', refs.root), p1.name);
  const b0 = getBitaSafe(p0.bitaId);
  const b1 = getBitaSafe(p1.bitaId);
  const b0El = $('#m-p0-bita', refs.root);
  const b1El = $('#m-p1-bita', refs.root);
  if (b0El) b0El.innerHTML = b0 ? `<span class="bita-art-wrap"><img src="/assets/bitas/${b0.id}.webp" alt="" class="bita-thumb" loading="lazy" decoding="async" onerror="this.remove()"><span>${esc(b0.face)} ${esc(b0.name)}</span></span>` : '✊ без биты (подброс)';
  if (b1El) b1El.innerHTML = b1 ? `<span class="bita-art-wrap"><img src="/assets/bitas/${b1.id}.webp" alt="" class="bita-thumb" loading="lazy" decoding="async" onerror="this.remove()"><span>${esc(b1.face)} ${esc(b1.name)}</span></span>` : '✊ без биты (подброс)';
  setText($('#m-p0-count', refs.p0), String(p0.collected.length));
  setText($('#m-p1-count', refs.p1), String(p1.collected.length));
  setText(refs.stackCount, `стопка: ${state.stack.length} фишек`);
  renderStack();
  renderMods();
  drawGauge();
  drawReticle();
  updateExpect();
  highlightCurrent();
  updateScoreHud();
}

function updateTurnBanner(): void {
  if (!refs || !state) return;
  const banner = refs.arena.querySelector<HTMLElement>('#m-turn-banner');
  if (!banner) return;
  if (finished || state.status !== 'active') {
    banner.classList.remove('is-visible', 'is-player', 'is-opponent');
    return;
  }
  const mine = state.current === 0;
  banner.classList.toggle('is-player', mine);
  banner.classList.toggle('is-opponent', !mine);
  banner.classList.add('is-visible');
}

function highlightCurrent(): void {
  if (!refs || !state) return;
  refs.p0.classList.toggle('is-active', state.current === 0);
  refs.p1.classList.toggle('is-active', state.current === 1);
  updateTurnBanner();
}

function renderMods(): void {
  if (!refs || !state) return;
  // Asset-aligned mechanics: no persistent "переход/отбой" move modifiers.
  setText(refs.p0Mods, '');
  setText(refs.p1Mods, '');
}

function renderStack(): void {
  if (!refs || !state) return;
  const inToss = isTossActive(state);
  refs.arena.classList.toggle('is-toss', inToss);
  const stack = state.stack;
  const n = stack.length;
  const cont = refs.stackColumn;
  cont.innerHTML = '';
  if (n === 0) {
    cont.innerHTML = `<div class="m-empty-stack">Стопка пуста</div>`;
    return;
  }
  // stack[0] is top of stack (visually highest)
  for (let i = 0; i < n; i++) {
    const chip = stack[i];
    const el = document.createElement('div');
    el.className = 'm-chip';
    el.dataset.index = String(i);
    el.dataset.def = chip.defId;
    const c = chipFaceColor(chip.defId);
    el.style.setProperty('--chip-color', c);
    el.style.setProperty('--chip-art', `url('/assets/chips/${chip.defId}.webp')`);
    el.style.zIndex = String(200 - i);
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<i class="m-chip-rim"></i><i class="m-chip-spec"></i><i class="m-chip-flipfx"></i><i class="m-chip-collect"></i>';
    cont.appendChild(el);
  }
  if (inToss) {
    const tossEl = document.createElement('div');
    tossEl.className = 'm-toss-chip';
    tossEl.setAttribute('aria-hidden', 'true');
    tossEl.innerHTML = '<i class="m-toss-chip-inner"></i><span class="m-toss-chip-label">Жеребьёвка</span>';
    cont.appendChild(tossEl);
  }
  layoutStack();
}

function layoutStack(): void {
  if (!refs || !state) return;
  const cont = refs.stackColumn;
  const chips = Array.from(cont.querySelectorAll<HTMLElement>('.m-chip'));
  const n = chips.length;
  if (n === 0) return;
  const h = Math.max(140, cont.clientHeight || 260);
  const chipSize = clamp(72 - Math.max(0, n - 10) * 0.8, 50, 72);
  const radius = chipSize / 2;
  // Anchor pile to the base so it grows upward (not downward / upside-down feel)
  const bottomPad = 92;
  const topPad = 12;
  const available = Math.max(0, h - chipSize - bottomPad - topPad);
  const maxStep = n > 1 ? available / (n - 1) : 0;
  // Sotki/caps stack: neat, 3D vertical pile
  const step = n > 1 ? clamp(maxStep, 4.5, n <= 12 ? 9.5 : 7.0) : 0;
  const baseY = h - chipSize - bottomPad; // bottom chip sits near table/base
  chips.forEach((el, i) => {
    // i=0 is top chip of stack -> highest on screen; i=n-1 is bottom chip near base
    const y = baseY - (n - 1 - i) * step;
    el.style.width = `${chipSize}px`;
    el.style.height = `${chipSize}px`;
    el.style.left = `calc(50% - ${radius}px)`;
    el.style.top = `${y}px`;
    // Flip vertical depth so the top of the stack recedes away from the viewer (like a real pile/house), not toward us
    const stackZ = (i + 1) * 0.6;
    el.style.setProperty('--stack-z', `${stackZ}px`);
    // rotateZ(180deg) keeps the stack face-down while orienting the top surface "up"
    el.style.transform = `rotateY(180deg) rotateZ(180deg) translateZ(${stackZ}px)`;
  });
}

/* Special moves removed in asset-aligned mechanics. */

function power01(): number {
  return clamp((powerMultiplier - PM_MIN) / (PM_MAX - PM_MIN), 0, 1);
}

function drawGauge(): void {
  if (!refs) return;
  const t = power01();
  const pct = Math.round(t * 100);
  refs.gaugeFill.style.width = `${pct}%`;
  setText(refs.gaugePct, `${pct}%`);
  if (refs.gaugeVFill) refs.gaugeVFill.style.height = `${pct}%`;
}

function updateScoreHud(): void {
  // Score is shown in the side player cards and top meta; kept as hook for future HUD tweaks.
}

function drawReticle(): void {
  if (!refs || !state) return;
  const cur = state.players[state.current];
  const inToss = isTossActive(state);
  const show = !inToss && !finished && state.status === 'active' && !cur.isAI && !!cur.bitaId;
  refs.reticle.style.display = show ? 'block' : 'none';
  const ghost = refs.arena.querySelector<HTMLElement>('#m-aim-ghost');
  if (ghost) {
    ghost.classList.toggle('is-visible', show);
    ghost.classList.toggle('is-charging', show && pulling);
  }
  if (!show) return;
  const h = Math.max(120, refs.stackColumn.clientHeight || 220);
  const y = 20 + aimT * Math.max(1, h - 40);
  refs.reticle.style.top = `${y}px`;
  refs.reticle.classList.toggle('is-charging', pulling);
  if (ghost) ghost.style.top = `${y}px`;
}

function updateExpect(): void {
  if (!refs || !state) return;
  if (isTossActive(state)) {
    setText(refs.expect, 'Жеребьёвка: киньте отдельную фишку. Кому выпадет лицом вверх — тот ходит первым.');
    return;
  }
  const me = state.players[state.current];
  const p = powerOf(state, state.current).power;
  const useAim = !!me.bitaId;
  const exp = expectedFlips(state.stack, p, powerMultiplier, useAim ? aimT : 0.5);
  const zone = aimT < 0.34 ? 'верх' : aimT < 0.67 ? 'центр' : 'низ';
  if (useAim) {
    setText(refs.expect, `≈ ${exp.toFixed(1)} фишек · прицел: ${zone} (слишком сильно — часть может улететь)`);
  } else {
    setText(refs.expect, `≈ ${exp.toFixed(1)} фишек · подброс стопки (без прицела). Сила влияет на шанс; слишком сильно — фишки могут улететь.`);
  }
}



function clearPullVisual(): void {
  if (!refs) return;
  if (refs.pullBand) refs.pullBand.innerHTML = '';
  if (refs.pullLabel) { refs.pullLabel.textContent = ''; refs.pullLabel.style.display = 'none'; }
  if (refs.holdFill) { refs.holdFill.style.opacity = '0'; refs.holdFill.style.width = '0%'; }
  const holdText = refs.root.querySelector('#m-hold-text') as HTMLElement | null;
  if (holdText && state && !finished && state.status === 'active' && !state.players[state.current].isAI) {
    const hasBita = !!state.players[state.current].bitaId;
    holdText.innerHTML = `${icon('target', 16)} <span>${hasBita ? 'УДАР' : 'БРОСОК'}</span>`;
  }
  const wrap = refs.arena.querySelector<HTMLElement>('.m-column-wrap');
  if (wrap) {
    wrap.classList.remove('is-charging');
    wrap.style.setProperty('--charge', '0');
  }
  refs.reticle?.classList.remove('is-charging');
  refs.arena.querySelector<HTMLElement>('#m-aim-ghost')?.classList.remove('is-charging');
}

function updatePullVisual(): void {
  if (!refs || !pull) return;
  const p01 = pullPower01(pull);
  drawGauge();
  drawReticle();
  updateExpect();
  const pct = Math.round(p01 * 100);
  if (refs.pullBand) {
    const dist = pullDistance(pull);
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
    refs.pullBand.innerHTML = circles;
  }
  if (refs.pullLabel) {
    refs.pullLabel.style.display = 'block';
    refs.pullLabel.style.left = `${pull.x}px`;
    refs.pullLabel.style.top = `${pull.y}px`;
    refs.pullLabel.textContent = `${pct}%`;
  }
  if (refs.holdFill) {
    refs.holdFill.style.width = `${pct}%`;
    refs.holdFill.style.opacity = '1';
  }
  const holdText = refs.root.querySelector('#m-hold-text') as HTMLElement | null;
  if (holdText) holdText.textContent = `${Math.round(p01 * 100)}%`;
  const wrap = refs.arena.querySelector<HTMLElement>('.m-column-wrap');
  if (wrap) {
    const hasBita = !!state && currentPlayerHasBita();
    wrap.classList.toggle('is-charging', true);
    wrap.classList.toggle('is-hand-mode', !hasBita);
    wrap.style.setProperty('--charge', p01.toFixed(3));
    wrap.style.setProperty('--power01', p01.toFixed(3));
    wrap.style.setProperty('--aim', aimT.toFixed(3));
    const slammer = refs.arena.querySelector<HTMLElement>('#m-slammer');
    if (slammer) {
      slammer.style.setProperty('--slammer-art', hasBita
        ? `url('/assets/game/hand-slammer-windup.webp') center/contain no-repeat`
        : `url('/assets/game/hand-bare-ready.webp') center/contain no-repeat`);
    }
  }
}

function updateChargeUiStatic(): void {
  drawGauge();
  drawReticle();
  updateExpect();
}

function flashStatus(msg: string): void {
  if (refs) setText(refs.status, msg);
}

function updateTurnUi(): void {
  if (!refs || !state) return;
  highlightCurrent();
  renderMods();
  const cur = state.current;
  const pl = state.players[cur];
  const human = !pl.isAI;
  const inToss = isTossActive(state);
  const hintEl = refs.root.querySelector('#m-hint') as HTMLElement | null;
  const rulesBand = refs.root.querySelector('#m-rules-band') as HTMLElement | null;
  refs.arena.classList.toggle('is-toss', inToss);

  if (human) {
    powerMultiplier = PM_MIN;
    cancelPull();
    if (!pl.bitaId || inToss) aimT = 0.5;
    const wrap = refs.arena.querySelector<HTMLElement>('.m-column-wrap');
    if (wrap) {
      wrap.classList.remove('is-charging');
      wrap.classList.toggle('is-hand-mode', !pl.bitaId);
      wrap.classList.toggle('is-toss', inToss);
      wrap.style.setProperty('--charge', '0');
      wrap.style.setProperty('--power01', '0');
    }
    refs.reticle?.classList.remove('is-charging');
    if (inToss) {
      setText(refs.status, `Жеребьёвка: ${pl.name} · киньте фишку · ${TURN_SECONDS}с`);
      const holdText = $('#m-hold-text', refs.root);
      if (holdText) holdText.innerHTML = `${icon('bolt', 16)} <span>КИНУТЬ ФИШКУ</span>`;
      if (hintEl) hintEl.textContent = 'Нажмите и потяните, чтобы кинуть отдельную фишку. Кому выпадет лицом вверх — тот ходит первым.';
      if (rulesBand) rulesBand.innerHTML = `${icon('info', 16)}<span>Жеребьёвка: бросьте отдельную фишку. Лицом вверх — ходите первым. При одинаковом результате — перекидываем.</span>`;
    } else {
      const actionText = pl.bitaId ? 'нажмите на стопку и тяните вниз для удара' : 'нажмите и тяните, чтобы бросить стопку';
      setText(refs.status, `Ход: ${pl.name} · ${actionText} · ${TURN_SECONDS}с`);
      const holdText = $('#m-hold-text', refs.root);
      if (holdText) holdText.innerHTML = `${icon(pl.bitaId ? 'target' : 'bolt', 16)} <span>${pl.bitaId ? 'УДАР' : 'БРОСОК'}</span>`;
      if (hintEl) hintEl.textContent = pl.bitaId
        ? 'Нажмите на стопку и потяните (дальше — сильнее). Отпустите для удара. Верните к началу — отмена.'
        : 'Нажмите и потяните, чтобы бросить стопку с нужной силой. Отпустите для броска. Верните к началу — отмена.';
      if (rulesBand) rulesBand.innerHTML = `${icon('target', 16)}<span>${pl.bitaId ? 'С битой: нажмите на стопку и тяните для удара.' : 'Без биты: нажмите и тяните, чтобы бросить стопку.'} Перевёрнутые фишки — твои. Слишком сильный удар может отбросить фишки. На ход ${TURN_SECONDS} секунд.</span>`;
    }
    refs.holdPad.removeAttribute('disabled');
    refs.holdPad.classList.remove('is-disabled');
    refs.holdFill.style.width = '0%';
    refs.holdFill.style.opacity = '0';
  } else {
    clearTurnTimer();
    if (refs.timer) setText(refs.timer, '—');
    refs.holdPad.setAttribute('disabled', 'true');
    refs.holdPad.classList.add('is-disabled');
    const holdText = $('#m-hold-text', refs.root);
    if (holdText) holdText.innerHTML = `${icon('bot', 16)} <span>${inToss ? 'Соперник кидает фишку' : 'Ход соперника'}</span>`;
    if (hintEl) hintEl.textContent = inToss ? 'Соперник бросает фишку для жеребьёвки…' : 'Соперник делает ход...';
    if (rulesBand) rulesBand.innerHTML = `${icon('info', 16)}<span>${inToss ? 'Жеребьёвка: соперник бросает отдельную фишку…' : 'Ход соперника…'}</span>`;
  }
  drawGauge();
  drawReticle();
  updateExpect();
  updateScoreHud();
  if (human) startTurnTimer();
}

function maybeAiTurn(): void {
  if (!state || finished || state.status !== 'active') return;
  const idx = state.current;
  if (!state.players[idx].isAI) return;
  busy = true;
  if (refs) {
    refs.holdPad.setAttribute('disabled', 'true');
    refs.holdPad.classList.add('is-disabled');
    setText(refs.status, '🤖 соперник замахивается…');
  }
  aiTimer = window.setTimeout(() => {
    if (destroyed || !state || finished) return;
    powerMultiplier = pickAiPower(rng, AI.SKILL);
    aimT = pickAiFocus(state, idx, rng, AI.SKILL, powerMultiplier);
    drawGauge();
    updateExpect();
    void performSmash();
  }, AI.THINK_MS + rng.int(120, 260));
}

async function performSmash(): Promise<void> {
  if (!state || finished) return;
  busy = true;
  cancelPull();
  clearTurnTimer();
  try { audio.chargeStop?.(); } catch {}
  if (refs) {
    refs.holdPad.setAttribute('disabled', 'true');
    refs.holdPad.classList.add('is-disabled');
    refs.reticle?.classList.remove('is-charging');
    refs.arena.querySelector<HTMLElement>('#m-aim-ghost')?.classList.remove('is-charging');
    refs.arena.classList.remove('is-pulling');
  }
  // no-bita toss: aim is not chosen on top chip
  if (!state.players[state.current].isAI && !state.players[state.current].bitaId) {
    aimT = 0.5;
  }

  const wrap = refs?.arena.querySelector<HTMLElement>('.m-column-wrap') || null;
  const power01 = clamp((powerMultiplier - PM_MIN) / (PM_MAX - PM_MIN), 0, 1);
  const throwDur = Math.round(180 + power01 * 120);

  const actingIndex = state.current;
  const wasToss = isTossActive(state);
  // Resolve turn immediately (logic), but present as a visible throw before impact.
  const turn = playTurn(state, rng, { powerMultiplier, focus: aimT });

  if (wrap) {
    const hasBita = !!state.players[actingIndex]?.bitaId;
    wrap.classList.remove('is-charging', 'is-slamming');
    wrap.classList.add('is-throwing');
    wrap.classList.toggle('is-hand-mode', !hasBita);
    wrap.style.setProperty('--charge', power01.toFixed(3));
    wrap.style.setProperty('--power01', power01.toFixed(3));
    wrap.style.setProperty('--aim', aimT.toFixed(3));
    wrap.style.setProperty('--throw-dur', `${throwDur}ms`);
    const slammer = refs?.arena.querySelector<HTMLElement>('#m-slammer');
    if (slammer) {
      slammer.style.setProperty('--slammer-art', hasBita
        ? `url('/assets/game/hand-slammer-release.webp') center/contain no-repeat`
        : `url('/assets/game/hand-bare-toss.webp') center/contain no-repeat`);
    }
  }
  try { audio.click?.(); } catch {}
  await wait(throwDur);
  if (wrap) wrap.classList.remove('is-throwing');

  for (let i = 0; i < turn.reports.length; i++) {
    if (i > 0) await wait(240);
    await animateReport(turn.reports[i], i === 0, { tossAction: wasToss });
  }

  // resync stack and UI
  renderStack();
  renderMods();
  updateHudAfterTurn();
  if (refs) setText($('#m-balance', refs.root), String(session.profile.balance));

  // If toss just finished, announce who starts
  if (wasToss && !isTossActive(state) && state.status === 'active' && turn.reports.length) {
    const winnerIdx = state.toss?.winner ?? state.current;
    const winnerName = state.players[winnerIdx]?.name || 'Игрок';
    flashStatus(`Жеребьёвка: первым ходит ${winnerName}`);
  }

  if (state.status === 'finished') {
    updateTurnBanner();
    finishMatch(false);
    return;
  }

  busy = false;
  updateTurnUi();
  if (state.players[state.current].isAI) maybeAiTurn();
}

function wait(ms: number): Promise<void> {
  return new Promise((r) => window.setTimeout(r, ms));
}

function spawnMatchFx(kind: 'dust' | 'glow', opts?: { x?: number; y?: number; gx?: string; gy?: string }): void {
  if (!refs) return;
  const layer = refs.arena.querySelector<HTMLElement>('#m-fx') || refs.arena.querySelector<HTMLElement>('.m-fx-layer');
  const felt = refs.arena.querySelector<HTMLElement>('.m-felt');
  if (!layer || !felt) return;
  const arenaRect = refs.arena.getBoundingClientRect();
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

function updateHudAfterTurn(): void {
  if (!refs || !state) return;
  setText(refs.p0Count, String(state.players[0].collected.length));
  setText(refs.p1Count, String(state.players[1].collected.length));
  setText(refs.stackCount, `стопка: ${state.stack.length} фишек`);
  refs.arena.classList.toggle('is-toss', isTossActive(state));
  drawReticle();
  updateExpect();
  highlightCurrent();
  updateScoreHud();
}

async function animateReport(report: SmashReport, _first: boolean, ctx?: { tossAction?: boolean }): Promise<void> {
  if (!refs || !state) return;
  const pIdx = report.playerIndex;

  // Toss animation/result (separate chip, no stack flips)
  if (report.kind === 'toss' || ctx?.tossAction) {
    const power01 = clamp((powerMultiplier - PM_MIN) / (PM_MAX - PM_MIN), 0, 1);
    const impact = 0.45 + power01 * 0.7;
    const wrap = refs.arena.querySelector<HTMLElement>('.m-column-wrap');
    const slammer = refs.arena.querySelector<HTMLElement>('#m-slammer');
    const hitter = state.players[pIdx];
    const hitterBita = getBitaSafe(hitter?.bitaId);
    if (slammer) {
      slammer.style.setProperty('--slammer-art', hitterBita
        ? `url('/assets/game/hand-slammer-release.webp') center/contain no-repeat`
        : `url('/assets/game/hand-bare-toss.webp') center/contain no-repeat`);
    }
    if (wrap) {
      wrap.classList.remove('is-throwing');
      wrap.style.setProperty('--power01', power01.toFixed(3));
      wrap.style.setProperty('--impact', impact.toFixed(3));
      wrap.classList.remove('is-slamming');
      void wrap.offsetWidth;
      wrap.classList.add('is-slamming');
      window.setTimeout(() => wrap.classList.remove('is-slamming'), 520);
    }
    try { audio.smash(power01); } catch {}

    const tossChip = refs.arena.querySelector<HTMLElement>('.m-toss-chip');
    if (tossChip) {
      tossChip.classList.remove('is-up', 'is-down', 'is-anim');
      void tossChip.offsetWidth;
      tossChip.classList.add('is-anim');
      await wait(420);
      if (report.toss === 'up') tossChip.classList.add('is-up');
      else tossChip.classList.add('is-down');
      await wait(260);
      tossChip.classList.remove('is-anim');
    } else {
      await wait(520);
    }

    const faceText = report.toss === 'up' ? 'лицом вверх' : 'лицом вниз';
    const t = state.toss;
    if (t && t.winner != null) {
      flashStatus(`Жеребьёвка: ${state.players[pIdx].name} — ${faceText}. Первым ходит ${state.players[t.winner].name}`);
    } else if (t && t.results[0] != null && t.results[1] != null && t.results[0] === t.results[1]) {
      flashStatus(`Жеребьёвка: ${state.players[pIdx].name} — ${faceText}. Ничья — перекидываем`);
    } else {
      flashStatus(`Жеребьёвка: ${state.players[pIdx].name} — ${faceText}`);
    }
    await wait(420);
    return;
  }

  const strong = report.flipped.length > 0;
  const power01 = clamp((powerMultiplier - PM_MIN) / (PM_MAX - PM_MIN), 0, 1);
  const impact = 0.45 + power01 * 0.85;

  // boot-like slam: trigger slammer/impact ring/shade on the stack scene
  const wrap = refs.arena.querySelector<HTMLElement>('.m-column-wrap');
  const slammer = refs.arena.querySelector<HTMLElement>('#m-slammer');
  const hitter = state.players[pIdx];
  const hitterBita = getBitaSafe(hitter?.bitaId);
  if (slammer) {
    const throwImpact = hitterBita
      ? `url('/assets/game/slammer-hero-impact.webp') center/contain no-repeat`
      : `url('/assets/game/hand-bare-strike.webp') center/contain no-repeat`;
    slammer.style.setProperty('--slammer-art', throwImpact);
  }
  if (wrap) {
    wrap.classList.remove('is-throwing');
    wrap.classList.toggle('is-hand-mode', !hitterBita);
    wrap.style.setProperty('--power01', power01.toFixed(3));
    wrap.style.setProperty('--impact', impact.toFixed(3));
    wrap.classList.remove('is-slamming');
    wrap.style.setProperty('--slam-dur', `${Math.round(420 + power01 * 220)}ms`);
    // force reflow to restart animation if hits happen quickly
    void wrap.offsetWidth;
    wrap.classList.add('is-slamming');
    window.setTimeout(() => wrap.classList.remove('is-slamming'), 720);
  }

  try { audio.smash(power01); } catch {}
  if (!strong) { try { audio.miss?.(); } catch {} }
  else {
    for (let i = 0; i < Math.min(6, report.flipped.length); i++) {
      window.setTimeout(() => { try { audio.flip(i); } catch {} }, 170 + i * 34);
    }
  }
  if (report.flipped.length >= 4) { try { audio.crit?.(); } catch {} }

  // impact/flip FX (dust on impact, glow bursts on flipped chips)
  const felt = refs.arena.querySelector<HTMLElement>('.m-felt');
  const fxLayer = refs.arena.querySelector<HTMLElement>('#m-fx');
  const arenaRect = refs.arena.getBoundingClientRect();
  const feltRect = felt?.getBoundingClientRect();
  const hitFlash = refs.arena.querySelector<HTMLElement>('#m-hit-flash');
  if (hitFlash && (strong && (report.flipped.length >= 3 || power01 > 0.72))) {
    hitFlash.classList.add('is-on');
    window.setTimeout(() => hitFlash.classList.remove('is-on'), 140);
  }
  window.setTimeout(() => {
    if (destroyed || !refs) return;
    if (feltRect) {
      const baseX = feltRect.left - arenaRect.left + feltRect.width * (0.42 + power01 * 0.16);
      const baseY = feltRect.top - arenaRect.top + feltRect.height * 0.62;
      spawnMatchFx('dust', { x: baseX, y: baseY });
      if (fxLayer && strong) {
        const debris = document.createElement('i');
        debris.className = 'm-fx-debris';
        debris.style.left = `${Math.round(baseX)}px`;
        debris.style.top = `${Math.round(baseY)}px`;
        fxLayer.appendChild(debris);
        window.setTimeout(() => debris.remove(), 520);
      }
      if (fxLayer && report.flipped.length >= 3) {
        const combo = document.createElement('i');
        combo.className = 'm-fx-combo';
        combo.style.left = `${Math.round(baseX)}px`;
        combo.style.top = `${Math.round(baseY - 70)}px`;
        fxLayer.appendChild(combo);
        window.setTimeout(() => combo.remove(), 620);
      }
      if (strong) {
        const nGlow = Math.min(5, Math.max(2, report.flipped.length));
        for (let i = 0; i < nGlow; i++) {
          const ox = (Math.random() - 0.5) * (80 + power01 * 70);
          const oy = (Math.random() - 0.5) * (30 + power01 * 40);
          window.setTimeout(() => {
            spawnMatchFx('glow', {
              x: baseX + ox,
              y: baseY - 10 + oy,
              gx: `${-50 + (Math.random() - 0.5) * 90}%`,
              gy: `${-130 - Math.random() * 60}%`,
            });
          }, i * 36);
        }
      }
    }
  }, 150);

  // visual feedback on stack: flipped caps fly out and spin (boot-like arc/flip)
  const cont = refs.stackColumn;
  const chips = Array.from(cont.querySelectorAll<HTMLElement>('.m-chip'));
  const flippedSet = new Set(report.flippedIndices);
  const toFly = chips.filter((el) => flippedSet.has(Number(el.dataset.index || -1)));
  // if indices mismatch due to DOM rebuild timing, fallback to take from top-ish
  const flyEls = toFly.length ? toFly : chips.slice(0, Math.min(report.flipped.length, chips.length));

  // pre-impact highlight: clearly show which chips are about to flip
  if (strong && flyEls.length) {
    for (const el of flyEls) {
      el.classList.add('is-flipping');
      el.style.setProperty('--impact', impact.toFixed(3));
    }
  }

  for (let k = 0; k < flyEls.length; k++) {
    const el = flyEls[k];
    const dirX = pIdx === 0 ? -1 : 1;
    const spread = flyEls.length > 1 ? (k - (flyEls.length - 1) / 2) : 0;
    const dx = dirX * (110 + power01 * 120 + Math.random() * 70) + spread * (18 + power01 * 10);
    const dyBase = 130 + power01 * 90 + Math.random() * 60;
    const dy = pIdx === 0 ? dyBase : -dyBase;
    const rz = (dirX * (10 + power01 * 18 + Math.random() * 10) + spread * 4).toFixed(1);
    // choose spins that end showing the front face clearly (180deg + 540/900 -> front)
    const spins = [540, 900, 540, 900, 720, 900];
    const spinMag = spins[(k + report.flipped.length) % spins.length];
    const spin = spinMag * (dirX < 0 ? -1 : 1);
    const dur = 720 + power01 * 180 + Math.random() * 120;
    // preserve base stack transform as starting offset reference via inline vars
    el.style.setProperty('--dx', `${dx.toFixed(1)}px`);
    el.style.setProperty('--dy', `${dy.toFixed(1)}px`);
    el.style.setProperty('--rz', `${rz}deg`);
    el.style.setProperty('--spin', `${spin}deg`);
    el.style.setProperty('--fly-dur', `${dur.toFixed(0)}ms`);
    // start flying around impact moment for boot-like sync
    window.setTimeout(() => {
      if (destroyed) return;
      el.classList.remove('is-flipping');
      el.classList.add('is-flying');
    }, 160 + k * 28);
  }
  refs.arena.classList.toggle('is-hit', strong);
  refs.arena.classList.toggle('is-miss', !strong);
  refs.arena.classList.toggle('is-hit-strong', strong && (report.flipped.length >= 3 || power01 > 0.75));
  window.setTimeout(() => refs?.arena.classList.remove('is-hit', 'is-miss', 'is-hit-strong'), 320);

  let msg = '';
  if (!strong) msg = 'МИМО';
  if (strong) msg = `+${report.flipped.length}`;
  if (report.flewOff) msg = msg ? `${msg} · ${report.flewOff} улетело` : `${report.flewOff} улетело`;
  flashStatus(msg || (strong ? `+${report.flipped.length}` : 'Мимо'));

  // wait long enough to see flipped chips fly and reveal their faces
  await wait(strong ? 760 : 520);

  // keep flipped chips on the field (do not let them disappear with stack rerender)
  if (refs?.fieldChips && flyEls.length) {
    for (const el of flyEls) {
      if (destroyed) break;
      el.classList.remove('is-flying', 'is-flipping');
      el.classList.add('is-landed');
      el.style.animation = 'none';
      el.style.opacity = '1';
      const dx = el.style.getPropertyValue('--dx') || '0px';
      const dy = el.style.getPropertyValue('--dy') || '0px';
      const rz = el.style.getPropertyValue('--rz') || '0deg';
      const spin = el.style.getPropertyValue('--spin') || '720deg';
      // land on the table surface, face-up and clearly visible
      el.style.transform = `translate3d(calc(${dx} * 1.05), calc(${dy} + 24px), 2px) rotateZ(${rz}) rotateY(calc(180deg + ${spin})) scale(0.94)`;
      el.style.filter = 'drop-shadow(0 4px 8px rgba(0,0,0,.28)) saturate(1.05)';
      try { refs.fieldChips.appendChild(el); } catch { /* ignore */ }
    }
  }
  // after animation, re-render stack from state in performSmash
}

function finishMatch(forced = false, forcedWinner?: 0 | 1): void {
  if (!state || !refs) return;
  finished = true;
  busy = true;
  pulling = false;
  pull = null;
  clearTimers();
  try { silenceAll(); } catch {}
  updateTurnBanner();

  const profile = session.profile;
  const uniqueBefore = uniqueChips(profile);

  // Winner by score (flipped chips). Null on tie.
  let w: 0 | 1 | null;
  if (forced) {
    w = forcedWinner ?? (state.players[0].collected.length >= state.players[1].collected.length ? 0 : 1);
  } else {
    const a = state.players[0].collected.length;
    const b = state.players[1].collected.length;
    w = a === b ? null : (a > b ? 0 : 1);
  }
  const won = w === 0;

  // New rules: add flipped chips and bonuses to collection/progress
  for (const chip of state.players[0].collected) {
    try { getChip(chip.defId); addChip(profile, chip.defId, 1); } catch { /* ignore */ }
  }
  let bonusCount = 0;
  for (const report of state.log) {
    if (report.playerIndex === 0 && report.bonus) {
      try { getChip(report.bonus.defId); addChip(profile, report.bonus.defId, 1); bonusCount += 1; } catch { /* ignore */ }
    }
  }
  if (bonusCount > 0) profile.stats.bitsCollected += bonusCount;

  // "На кон идёт набор: проигравший отдаёт по фишке каждого вида. В первых матчах новичка этого нет."
  const isNewbieSafe = gamesPlayedBeforeMatch < NEWBIE_SAFE_MATCHES;
  const canTransfer = opts.opponentIsAI && !isNewbieSafe && w !== null && !opts.district;
  let setTransferred = 0;
  let setTransferDir: 'gain' | 'loss' | 'none' = 'none';
  if (canTransfer) {
    for (const defId of initialPotTypes) {
      try { getChip(defId); } catch { continue; }
      if (w === 0) {
        addChip(profile, defId, 1);
        setTransferred++;
      } else if (w === 1) {
        const removed = removeChip(profile, defId, 1);
        if (removed > 0) setTransferred++;
      }
    }
    if (setTransferred > 0) setTransferDir = w === 0 ? 'gain' : 'loss';
  } else if (opts.district) {
    // District campaign adaptation: don't transfer set chips in local campaign runs.
  }

  const stats = profile.stats;
  stats.gamesPlayed += 1;
  if (won) {
    stats.gamesWon += 1;
    stats.winStreak += 1;
    stats.bestWinStreak = Math.max(stats.bestWinStreak, stats.winStreak);
  } else {
    stats.winStreak = 0;
  }
  const netScore = state.players[0].collected.length - state.players[1].collected.length;
  if (netScore >= 0) stats.chipsWon += netScore; else stats.chipsLost += -netScore;

  const uniqueAfter = uniqueChips(profile);
  questEvent(profile, 'wins', won ? 1 : 0);
  questEvent(profile, 'flips', state.players[0].collected.length);
  questEvent(profile, 'special', 0);
  if (uniqueAfter > uniqueBefore) questEvent(profile, 'unique', uniqueAfter - uniqueBefore);

  const newAchievements = checkAchievements(profile);
  const newSeries = syncSeries(profile);

  recordLeaderboard(profile);
  session.save();
  void net().submitScore(uniqueChips(profile), profile.stats.gamesWon);
  refreshPortal();

  let districtHtml = '';
  if (opts.district) {
    const lvl = getDistrictLevel(opts.district.level);
    const diff = state.players[0].collected.length - state.players[1].collected.length;
    const dWon = diff >= opts.district.margin;
    let stars = 0;
    if (dWon) {
      stars = 1;
      if (diff >= opts.district.margin + 1) stars = 2;
      if (diff >= Math.max(opts.district.margin + 2, opts.district.margin * 2)) stars = 3;
    }
    const rec = recordDistrictResult(opts.district.level, dWon, stars);
    const bestStars = rec.bestStars || getDistrictStars(opts.district.level);
    const starStr = bestStars > 0 ? '★'.repeat(bestStars) + '☆'.repeat(3 - bestStars) : '☆☆☆';
    districtHtml = `<div class="m-result-reward" style="margin-top:6px">Район ${opts.district.level}${lvl ? `: ${esc(lvl.title)}` : ''} · ${dWon ? 'пройден' : 'не пройден'} · ${starStr}${rec.improved ? ' (новый рекорд!)' : ''}</div>`;
  }

  const title = w === 0 ? '🏆 Победа!' : w === 1 ? '😞 Поражение' : '🤝 Ничья';
  try { if (won) audio.win?.(); else if (w === 1) audio.lose?.(); else audio.turn?.(); } catch {}

  const achHtml = newAchievements.map((a) => `<div class="m-result-line">🏅 ${esc(a.name)} (+${a.reward})</div>`).join('');
  const serHtml = newSeries.map((s) => `<div class="m-result-line">🗂 Серия «${esc(s.name)}» (+${s.reward})</div>`).join('');

  let stakeLine = '';
  if (opts.district) {
    stakeLine = 'Режим кампании «Район»: прогресс уровня сохранён локально.';
  } else if (opts.opponentIsAI) {
    if (isNewbieSafe) stakeLine = 'Новичок: набор на кону не разыгрывался.';
    else if (w === null) stakeLine = 'Ничья: набор остаётся при своих.';
    else if (setTransferDir === 'gain') stakeLine = `На кону набор: получено по фишке каждого вида (+${setTransferred}).`;
    else if (setTransferDir === 'loss') stakeLine = `На кону набор: отдано по фишке каждого вида (-${setTransferred}).`;
    else stakeLine = 'На кону набор: передача не потребовалась.';
  } else {
    stakeLine = isNewbieSafe ? 'Новичок: набор на кону не разыгрывался.' : 'На кон идёт набор: проигравший отдаёт по фишке каждого вида.';
  }

  refs.overlay.innerHTML = `
    <div class="m-result-card ${won ? 'is-win' : w === 1 ? 'is-loss' : 'is-draw'}">
      <div class="m-result-title">${title}</div>
      <div class="m-result-score">${esc(state.players[0].name)} ${state.players[0].collected.length} — ${state.players[1].collected.length} ${esc(state.players[1].name)}</div>
      <div class="m-result-reward">Стопка ${opts.stackPerPlayer}+${opts.stackPerPlayer} · очков: ${state.players[0].collected.length}</div>
      ${districtHtml}
      <div class="muted">${esc(stakeLine)}</div>
      <div class="muted" style="margin-top:4px">Баланс: ${session.profile.balance} 🪙</div>
      ${achHtml || serHtml ? `<div class="m-result-extra">${achHtml}${serHtml}</div>` : ''}
      <div class="m-result-actions">
        <button class="cta cta-primary" data-action="match-again">${icon('refresh', 16)}<span>Ещё раз</span></button>
        ${opts.district ? `<button class="cta cta-secondary" data-action="open-district">${icon('target', 16)}<span>К району</span></button>` : ''}
        <button class="cta cta-secondary" data-action="match-to-lobby">${icon('lobby', 16)}<span>В лобби</span></button>
      </div>
    </div>
  `;
  refs.overlay.classList.add('is-open');
  refs.overlay.setAttribute('aria-hidden', 'false');
  active = true; // still showing result in match view
}

export function forfeitLocalMatch(): void {
  if (!state || finished) return;
  const win: 0 | 1 = state.current === 0 ? 1 : 0;
  state.stack = [];
  state.status = 'finished';
  finishMatch(true, win);
}

export function handleMatchAction(action: string): boolean {
  switch (action) {
    case 'match-leave':
      // confirm if active
      if (active && state && !finished) {
        if (window.confirm('Покинуть партию? Будет засчитано поражение.')) {
          forfeitLocalMatch();
        }
      } else {
        destroyLocalMatch();
        portalGo('lobby');
      }
      return true;
    case 'match-again':
      if (opts) startLocalMatch(opts.stackPerPlayer, opts.opponentIsAI, { playerBitaId: opts.playerBitaId, district: opts.district });
      return true;
    case 'match-to-lobby':
      destroyLocalMatch();
      portalGo('lobby');
      return true;
    default:
      return false;
  }
}