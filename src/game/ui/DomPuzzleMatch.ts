import { session } from '../State';
import { getPuzzle, starsForResult, type PuzzleDef } from '../data/Puzzles';
import {
  recordPuzzleResult,
  getPuzzleStars,
  isPuzzleUnlocked,
  puzzleTotalChips,
  listPuzzlesWithProgress,
} from '../systems/PuzzleProgress';
import { questEvent } from '../systems/Quests';
import { checkAchievements } from '../systems/Progression';
import { syncSeries } from '../systems/Series';
import { audio, silenceAll } from './Audio';
import { icon } from './Icons';

const BASE_FLIP = 0.08;
const ACC_TO_FLIP = 0.55;
const PLAYER_SHAKE_MIN = 0.85;
const PLAYER_SHAKE_MAX = 1.00;
const FIRST_HIT_CAP = 10;

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}
function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

interface State {
  puzzle: PuzzleDef;
  total: number;
  remaining: number;
  collected: number;
  hits: number;
  maxHits: number;
  firstHitDone: boolean;
  finished: boolean;
  endReason: string;
}

let active = false;
let finished = false;
let busy = false;
let destroyed = false;
let state: State | null = null;

let aimT = 0;
let aimDir: 1 | -1 = 1;
let aiming = false;
let rafId: number | null = null;
let lastTs = 0;

function $(sel: string, root: ParentNode = document): HTMLElement | null {
  return root.querySelector<HTMLElement>(sel);
}
function setText(el: HTMLElement | null, text: string): void { if (el) el.textContent = text; }
function portalGo(view: string): void { try { (window as any).CHIPS_PORTAL?.go(view); } catch {} }
function refreshPortal(): void { try { (window as any).CHIPS_PORTAL?.refresh?.(); } catch {} }
function getHost(): HTMLElement | null { return document.getElementById('page-match'); }

function clearTimers(): void {
  if (rafId != null) { cancelAnimationFrame(rafId); rafId = null; }
}

export function isPuzzleMatchActive(): boolean { return active; }
export function isPuzzleMatchInProgress(): boolean { return active && !!state && !finished; }

export function destroyPuzzleMatch(): void {
  destroyed = true;
  active = false;
  clearTimers();
  aiming = false;
  try { silenceAll(); } catch {}
  const host = getHost();
  if (host) host.innerHTML = '';
  state = null;
  finished = false;
  busy = false;
}

function maxHitsForPuzzle(p: PuzzleDef): number {
  const total = puzzleTotalChips(p);
  // Challenging but fair: fewer hits than total, scaled by size.
  return Math.max(4, Math.min(10, Math.ceil(total * 0.55) + 1));
}

function renderShell(): void {
  const host = getHost();
  if (!host || !state) return;
  const { puzzle } = state;
  const best = getPuzzleStars(puzzle.n);
  const pilesHtml = puzzle.piles
    .map(([, , count], i) => `<span class="badge-inline">Кучка ${i + 1}: ${count}</span>`)
    .join(' ');
  host.innerHTML = `
    <div class="match-wrap bita-mode puzzle-mode">
      <div class="match-topbar">
        <button class="meta-btn" data-action="puzzle-leave">${icon('back', 16)}<span>К задачкам</span></button>
        <div class="match-title-block">
          <div class="eyebrow">Портал / Головоломки</div>
          <h2 class="stage-title">${icon('grid', 24)}<span>Задачка ${puzzle.n}: ${esc(puzzle.title)}</span></h2>
        </div>
        <div class="match-top-right">
          <span class="meta-pill">Стопка: <strong id="pz-stack">${state.total}</strong></span>
          <span class="meta-pill">Удары: <strong id="pz-hits">0/${state.maxHits}</strong></span>
          <span class="meta-pill">Лучшее: <strong id="pz-best">${'★'.repeat(best)}${'☆'.repeat(3 - best) || '—'}</strong></span>
        </div>
      </div>

      <div class="page-hero-band" style="margin-top:8px">${icon('info', 16)}<span>Собери как можно больше фишек за ограниченное число ударов. Целься в центр для точного броска.</span></div>

      <div class="match-layout">
        <div class="match-side">
          <div class="portal-card m-info-card">
            <h3 class="card-title">${icon('star', 18)}<span>Цели звёзд</span></h3>
            <div class="muted">★ ${puzzle.stars[0]}+ · ★★ ${puzzle.stars[1]}+ · ★★★ ${puzzle.stars[2]}+ (перевёрнуто)</div>
            <div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:6px">${pilesHtml}</div>
            <div class="muted" style="margin-top:8px">Всего фишек: <strong>${state.total}</strong> · Ударов: <strong>${state.maxHits}</strong></div>
          </div>
          <div class="m-player is-active" id="pz-p-player">
            <div class="m-player-head">
              <div class="m-avatar">P1</div>
              <div>
                <div class="m-name">${esc(session.profile?.name || 'Игрок')}</div>
                <div class="m-bita">🎯 головоломка</div>
              </div>
              <div class="m-count" id="pz-score">0</div>
            </div>
            <div class="m-mods">Перевёрнуто фишек</div>
          </div>
          <div class="portal-card m-info-card">
            <h3 class="card-title">${icon('bolt', 18)}<span>Ход</span></h3>
            <div id="pz-status" class="m-status">—</div>
            <div class="muted" style="margin-top:8px">Ударов осталось: <strong id="pz-hits-left">${state.maxHits}</strong></div>
          </div>
        </div>

        <div class="match-arena" id="pz-arena">
          <div class="m-felt bita-felt">
            <div class="bita-stack-stage">
              <div class="bita-stack-visual" id="pz-stack-visual"></div>
              <i class="bita-hit-ring" id="pz-hit-ring" aria-hidden="true"></i>
              <i class="bita-slammer" id="pz-slammer" aria-hidden="true"></i>
            </div>
          </div>

          <div class="m-controls">
            <div class="m-gauge-block m-gauge-frame">
              <div class="m-gauge-head"><span>${icon('target', 14)} Прицел (центр — лучше)</span><strong id="pz-aim-pct">50%</strong></div>
              <div class="m-gauge bita-aim-gauge"><div class="m-gauge-fill bita-aim-fill" id="pz-aim-fill" style="left:50%"></div><div class="bita-aim-center"></div></div>
            </div>
            <div id="pz-expect" class="muted" style="margin:8px 0 10px"></div>
            <button class="m-hold" id="pz-hit" type="button">
              <span class="m-hold-text" id="pz-hit-text">${icon('target', 16)} УДАР</span>
            </button>
            <div class="muted m-hint" id="pz-hint">Нажми «Удар», затем останови бегунок в центре.</div>
          </div>
          <div class="m-fx-layer" id="pz-fx" aria-hidden="true"></div>
          <div class="m-overlay" id="pz-overlay" aria-hidden="true"></div>
        </div>
      </div>
    </div>
  `;
}

function renderAll(): void {
  if (!state) return;
  const host = getHost();
  if (!host) return;
  setText($('#pz-stack', host), String(state.remaining));
  setText($('#pz-hits', host), `${state.hits}/${state.maxHits}`);
  setText($('#pz-hits-left', host), String(Math.max(0, state.maxHits - state.hits)));
  setText($('#pz-score', host), String(state.collected));
  setText($('#pz-best', host), (() => {
    const b = getPuzzleStars(state.puzzle.n);
    return b > 0 ? '★'.repeat(b) + '☆'.repeat(3 - b) : '—';
  })());
  const vis = $('#pz-stack-visual', host);
  if (vis) {
    const n = Math.max(0, state.remaining);
    const show = Math.min(24, n);
    const h = vis.clientHeight || 220;
    const chipH = 14;
    const bottomPad = 16;
    const topPad = 28;
    const available = Math.max(0, h - chipH - bottomPad - topPad);
    const step = show > 1 ? Math.min(10, Math.max(6, available / (show - 1))) : 0;
    const baseY = h - chipH - bottomPad;
    vis.innerHTML = Array.from({ length: show }, (_, i) => {
      const y = baseY - i * step;
      const w = 54 - Math.min(12, i * 0.4);
      return `<span class="bita-chip-dot" style="--y:${y.toFixed(1)}px;--w:${w.toFixed(1)}px;--i:${i}"></span>`;
    }).join('') + (n > show ? `<span class="bita-chip-more">+${n - show}</span>` : '');
  }
}

function updateAimUi(): void {
  const host = getHost();
  if (!host) return;
  const centerAcc = 1 - Math.abs(aimT - 0.5) * 2;
  const pct = Math.round(centerAcc * 100);
  setText($('#pz-aim-pct', host), `${pct}%`);
  const fill = $('#pz-aim-fill', host) as HTMLElement | null;
  if (fill) fill.style.left = `${aimT * 100}%`;
  const exp = state ? expectedFlipsForAccuracy(centerAcc * ((PLAYER_SHAKE_MIN + PLAYER_SHAKE_MAX) / 2), state.remaining) : 0;
  setText($('#pz-expect', host), `≈ ${exp.toFixed(1)} фишек за удар (средняя дрожь руки)`);
}

function expectedFlipsForAccuracy(accuracy: number, remaining: number): number {
  const p = clamp(BASE_FLIP + ACC_TO_FLIP * clamp(accuracy, 0, 1), 0, 1);
  return remaining * p;
}

function startLoop(): void {
  lastTs = performance.now();
  const tick = (ts: number) => {
    if (destroyed) return;
    const dt = ts - lastTs;
    lastTs = ts;
    if (aiming && !busy && !finished) {
      const speed = 1.15;
      aimT += aimDir * (dt / 1000) * speed;
      if (aimT >= 1) { aimT = 1; aimDir = -1; }
      if (aimT <= 0) { aimT = 0; aimDir = 1; }
      updateAimUi();
    }
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

function setStatus(msg: string): void {
  const host = getHost();
  if (host) setText($('#pz-status', host), msg);
}

export function startPuzzleMatch(puzzleNumber: number): void {
  const puzzle = getPuzzle(puzzleNumber);
  if (!puzzle) return;
  if (!isPuzzleUnlocked(puzzleNumber)) {
    openPuzzlesModal();
    return;
  }

  closePuzzlesModal();
  destroyed = false;
  clearTimers();
  session.save();
  refreshPortal();

  busy = false;
  finished = false;
  aiming = false;
  aimT = 0;
  aimDir = 1;
  active = true;

  const total = puzzleTotalChips(puzzle);
  state = {
    puzzle,
    total,
    remaining: total,
    collected: 0,
    hits: 0,
    maxHits: maxHitsForPuzzle(puzzle),
    firstHitDone: false,
    finished: false,
    endReason: '',
  };

  portalGo('match');
  renderShell();
  bindInputs();
  renderAll();
  updateAimUi();
  setStatus('Твой ход: нажми «Удар», затем останови бегунок в центре');
  startLoop();
}

function bindInputs(): void {
  const host = getHost();
  if (!host) return;
  const btn = $('#pz-hit', host) as HTMLButtonElement | null;
  btn?.addEventListener('click', () => {
    if (destroyed || !state || state.finished || busy) return;
    if (!aiming) {
      aiming = true;
      aimT = 0;
      aimDir = 1;
      const hitText = $('#pz-hit-text', host);
      if (hitText) hitText.innerHTML = `${icon('target', 16)} <span>СТОП</span>`;
      setStatus('Останови бегунок ближе к центру и нанеси удар');
      updateAimUi();
      return;
    }
    aiming = false;
    const hitText = $('#pz-hit-text', host);
    if (hitText) hitText.innerHTML = `${icon('target', 16)} <span>УДАР</span>`;
    void doPlayerHit();
  });
}

function rollFlips(accuracy: number, remaining: number, isFirstHit: boolean): number {
  const p = clamp(BASE_FLIP + ACC_TO_FLIP * clamp(accuracy, 0, 1), 0, 1);
  let flipped = 0;
  for (let i = 0; i < remaining; i++) {
    if (session.rng.chance(p)) flipped++;
  }
  if (isFirstHit) flipped = Math.min(FIRST_HIT_CAP, flipped);
  return Math.min(flipped, remaining);
}

async function doPlayerHit(): Promise<void> {
  if (!state || state.finished || busy) return;
  busy = true;
  const host = getHost();
  const btn = host ? ($('#pz-hit', host) as HTMLButtonElement | null) : null;
  btn?.setAttribute('disabled', 'true');

  const centerAcc = 1 - Math.abs(aimT - 0.5) * 2;
  const shake = PLAYER_SHAKE_MIN + session.rng.next() * (PLAYER_SHAKE_MAX - PLAYER_SHAKE_MIN);
  const accuracy = clamp(centerAcc * shake, 0, 1);
  triggerThrowFx('player', accuracy);
  await wait(220);

  const flipped = rollFlips(accuracy, state.remaining, !state.firstHitDone);
  state.firstHitDone = true;
  state.collected += flipped;
  state.remaining -= flipped;
  state.hits += 1;
  try { audio.smash(0.6 + accuracy * 0.6); } catch {}
  if (flipped > 0) { try { audio.flip(Math.min(4, flipped - 1)); } catch {} } else { try { audio.miss?.(); } catch {} }
  setStatus(`Бросок! Точность ${Math.round(accuracy * 100)}% · перевёрнуто ${flipped}`);
  renderAll();
  triggerImpactFx(flipped > 0, flipped);
  await wait(480);

  const reason = checkEndReason();
  if (reason) {
    finishMatch(reason);
    return;
  }

  busy = false;
  btn?.removeAttribute('disabled');
  const hitText = host ? $('#pz-hit-text', host) : $('#pz-hit-text', document);
  if (hitText) hitText.innerHTML = `${icon('target', 16)} <span>УДАР</span>`;
  setStatus('Следующий бросок: нажми «Удар» и останови бегунок в центре');
  updateAimUi();
}

function checkEndReason(): string | null {
  if (!state) return null;
  if (state.remaining <= 0) return 'Стопка закончилась';
  if (state.hits >= state.maxHits) return 'Удары закончились';
  return null;
}

function finishMatch(reason: string): void {
  if (!state) return;
  state.finished = true;
  finished = true;
  active = true;
  busy = true;
  clearTimers();
  aiming = false;
  try { silenceAll(); } catch {}

  const stars = starsForResult(state.puzzle, state.collected);
  const rec = recordPuzzleResult(state.puzzle.n, stars);

  // light progression hooks
  questEvent(session.profile, 'flips', state.collected);
  const newAchievements = checkAchievements(session.profile);
  const newSeries = syncSeries(session.profile);
  session.save();
  refreshPortal();

  try { if (stars >= 1) audio.win?.(); else audio.turn?.(); } catch {}

  const host = getHost();
  if (host) {
    setText($('#pz-best', host), rec.best > 0 ? '★'.repeat(rec.best) + '☆'.repeat(3 - rec.best) : '—');
  }
  const overlay = host ? $('#pz-overlay', host) : null;
  if (overlay) {
    const title = stars >= 3 ? '⭐⭐⭐ Отлично!' : stars === 2 ? '⭐⭐ Хорошо!' : stars === 1 ? '⭐ Есть звезда' : 'Попробуй ещё';
    const achHtml = newAchievements.map((a) => `<div class="m-result-line">🏅 ${esc(a.name)} (+${a.reward})</div>`).join('');
    const serHtml = newSeries.map((s) => `<div class="m-result-line">🗂 Серия «${esc(s.name)}» (+${s.reward})</div>`).join('');
    const next = getPuzzle(state.puzzle.n + 1);
    const canNext = next ? (isPuzzleUnlocked(next.n) || rec.best > 0) : false;
    overlay.innerHTML = `
      <div class="m-result-card ${stars >= 2 ? 'is-win' : stars === 1 ? 'is-draw' : 'is-loss'}">
        <div class="m-result-title">${title}</div>
        <div class="m-result-score">Перевёрнуто: ${state.collected} из ${state.total} · ${'★'.repeat(stars)}${'☆'.repeat(3 - stars)}</div>
        <div class="m-result-reward">На 3 звезды: ${state.puzzle.stars[2]} · На 2: ${state.puzzle.stars[1]} · На 1: ${state.puzzle.stars[0]}</div>
        <div class="muted">${esc(reason)} · Удары: ${state.hits}/${state.maxHits}</div>
        <div class="muted" style="margin-top:4px">Лучший результат: ${'★'.repeat(rec.best)}${'☆'.repeat(3 - rec.best)}${rec.improved ? ' (новый рекорд!)' : ''}</div>
        ${achHtml || serHtml ? `<div class="m-result-extra">${achHtml}${serHtml}</div>` : ''}
        <div class="m-result-actions">
          <button class="cta cta-primary" data-action="puzzle-again" data-puzzle="${state.puzzle.n}">${icon('refresh', 16)}<span>Ещё раз</span></button>
          ${canNext && next ? `<button class="cta cta-secondary" data-action="puzzle-start" data-puzzle="${next.n}">${icon('play', 16)}<span>Следующая</span></button>` : ''}
          <button class="cta cta-secondary" data-action="puzzle-list">${icon('grid', 16)}<span>К задачкам</span></button>
        </div>
      </div>`;
    overlay.classList.add('is-open');
    overlay.setAttribute('aria-hidden', 'false');
  }
  setStatus(`${stars > 0 ? 'Задачка пройдена' : 'Не хватило'} · ${reason}`);
}

export function forfeitPuzzleMatch(): void {
  if (!state || finished) return;
  state.hits = state.maxHits;
  finishMatch('Задачка прервана');
}

export function handlePuzzleAction(action: string, target?: HTMLElement | null): boolean {
  switch (action) {
    case 'puzzle-leave':
      if (active && state && !finished) {
        if (window.confirm('Прервать задачку? Прогресс попытки не сохранится.')) {
          forfeitPuzzleMatch();
          openPuzzlesModal();
        }
      } else {
        destroyPuzzleMatch();
        openPuzzlesModal();
      }
      return true;
    case 'puzzle-again': {
      const n = Number(target?.dataset.puzzle || state?.puzzle.n || 0);
      if (n) startPuzzleMatch(n);
      return true;
    }
    case 'puzzle-start': {
      const n = Number(target?.dataset.puzzle || 0);
      if (n) startPuzzleMatch(n);
      return true;
    }
    case 'puzzle-list':
      destroyPuzzleMatch();
      openPuzzlesModal();
      return true;
    case 'open-puzzles':
      openPuzzlesModal();
      return true;
    case 'close-modal':
      closePuzzlesModal();
      return true;
    default:
      return false;
  }
}

function triggerThrowFx(by: 'player' | 'bot', accuracy: number): void {
  const host = getHost();
  if (!host) return;
  const arena = $('#pz-arena', host);
  const slammer = $('#pz-slammer', host) as HTMLElement | null;
  const ring = $('#pz-hit-ring', host) as HTMLElement | null;
  arena?.classList.remove('is-hit', 'is-miss', 'is-hit-strong');
  if (slammer) {
    slammer.style.setProperty('--b-aim', (1 - Math.abs(aimT - 0.5) * 2).toFixed(3));
    slammer.style.setProperty('--b-power', clamp(accuracy, 0, 1).toFixed(3));
    slammer.dataset.by = by;
  }
  arena?.classList.add('is-throwing');
  ring?.classList.remove('is-pop');
  window.setTimeout(() => arena?.classList.remove('is-throwing'), 280);
}

function triggerImpactFx(hit: boolean, flipped: number): void {
  const host = getHost();
  if (!host) return;
  const arena = $('#pz-arena', host);
  const ring = $('#pz-hit-ring', host) as HTMLElement | null;
  const fx = $('#pz-fx', host) as HTMLElement | null;
  arena?.classList.add(hit ? 'is-hit' : 'is-miss');
  if (hit && flipped >= 4) arena?.classList.add('is-hit-strong');
  ring?.classList.add('is-pop');
  window.setTimeout(() => ring?.classList.remove('is-pop'), 560);

  if (fx) {
    const img = document.createElement('img');
    img.alt = '';
    img.className = hit ? 'm-fx-glow' : 'm-fx-dust';
    img.src = hit ? '/assets/game/fx-flip-glow-v2.webp' : '/assets/game/fx-hit-dust-v2.webp';
    img.style.left = '50%';
    img.style.top = '58%';
    img.onerror = () => img.remove();
    fx.appendChild(img);
    window.setTimeout(() => img.remove(), 560);
    if (hit) {
      const img2 = document.createElement('img');
      img2.alt = '';
      img2.className = 'm-fx-glow';
      img2.src = '/assets/game/fx-impact-ring.webp';
      img2.style.left = '50%';
      img2.style.top = '58%';
      img2.onerror = () => img2.remove();
      fx.appendChild(img2);
      window.setTimeout(() => img2.remove(), 560);
    }
  }
  window.setTimeout(() => arena?.classList.remove('is-hit', 'is-miss', 'is-hit-strong'), 360);
}

function wait(ms: number): Promise<void> {
  return new Promise((r) => window.setTimeout(r, ms));
}

/* ───────── Puzzles modal (list) ───────── */

export function closePuzzlesModal(): void {
  document.getElementById('chips-puzzles-modal')?.remove();
  document.getElementById('puzzles-modal-fallback')?.remove();
  // also clear if we ever used app-modal container
  const appModal = document.getElementById('app-modal');
  if (appModal && appModal.querySelector('.puzzles-modal')) appModal.innerHTML = '';
}

export function openPuzzlesModal(): void {
  closePuzzlesModal();
  const items = listPuzzlesWithProgress();
  const totals = (() => {
    let earned = 0; let solved = 0;
    for (const i of items) { earned += i.bestStars; if (i.bestStars > 0) solved++; }
    return { earned, max: items.length * 3, solved, total: items.length };
  })();

  const listHtml = items.map(({ puzzle, bestStars, unlocked, totalChips }) => {
    const starsStr = bestStars > 0 ? '★'.repeat(bestStars) + '☆'.repeat(3 - bestStars) : '☆☆☆';
    const lock = !unlocked ? ' 🔒' : '';
    const piles = puzzle.piles.map((p) => p[2]).join('+');
    const btn = unlocked
      ? `<button class="cta cta-secondary small" data-action="puzzle-start" data-puzzle="${puzzle.n}">${icon('play', 14)}<span>${bestStars > 0 ? 'Играть' : 'Начать'}</span></button>`
      : `<button class="cta cta-ghost small" disabled>Закрыто</button>`;
    return `<div class="portal-card" style="padding:10px 12px;display:flex;align-items:center;justify-content:space-between;gap:10px;opacity:${unlocked ? 1 : 0.65}">
      <div style="min-width:0">
        <div style="font-weight:600">${puzzle.n}. ${esc(puzzle.title)}${lock}</div>
        <div class="muted" style="font-size:12px">Фишек: ${totalChips} (${piles}) · Цели: ${puzzle.stars[0]}/${puzzle.stars[1]}/${puzzle.stars[2]} · ${starsStr}</div>
      </div>
      <div>${btn}</div>
    </div>`;
  }).join('');

  const wrap = document.createElement('div');
  wrap.id = 'chips-puzzles-modal';
  wrap.className = 'dom-modal is-open';
  wrap.innerHTML = `
    <div class="dom-modal-card" style="width:min(760px,100%);max-height:86vh;overflow:hidden;display:flex;flex-direction:column">
      <div class="modal-head">
        <h3>${icon('grid', 18)} Головоломки</h3>
        <button class="icon-btn small" data-action="close-modal" aria-label="Закрыть">✕</button>
      </div>
      <div class="modal-scroll" style="padding-top:0">
        <div class="puzzles-summary" style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin:4px 0 12px">
          <div class="muted">Звёзды: <strong>${totals.earned}/${totals.max}</strong> · Решено: <strong>${totals.solved}/${totals.total}</strong></div>
        </div>
        <div class="puzzles-list" style="display:grid;gap:8px;padding-bottom:4px">${listHtml}</div>
      </div>
    </div>`;
  wrap.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    if (target === wrap) closePuzzlesModal();
    if (target?.closest('[data-action="close-modal"]')) closePuzzlesModal();
  });
  document.body.appendChild(wrap);
}
