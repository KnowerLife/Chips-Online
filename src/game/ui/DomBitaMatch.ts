import { session } from '../State';
import { uniqueChips } from '../systems/Economy';
import { questEvent } from '../systems/Quests';
import {
  recordLeaderboard,
  checkAchievements,
  getBitaTrainingStatus,
  settleBitaTrainingReward,
  BITA_TRAINING_DAILY_LIMIT,
} from '../systems/Progression';
import { syncSeries } from '../systems/Series';
import { net } from '../net/Net';
import { audio, silenceAll } from './Audio';
import { icon } from './Icons';

const STACK_PER_SIDE = 15;
const MAX_HITS = 30;
const WIN_TARGET = 16; // majority of 30
const BASE_FLIP = 0.08;
const ACC_TO_FLIP = 0.55;
const BOT_ACC_MIN = 0.70;
const BOT_ACC_MAX = 1.00;
const PLAYER_SHAKE_MIN = 0.85;
const PLAYER_SHAKE_MAX = 1.00;
const FIRST_HIT_CAP = 10;

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}
function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

type Turn = 'player' | 'bot';

interface State {
  player: number;
  bot: number;
  remaining: number;
  hits: number;
  current: Turn;
  firstHitDone: boolean;
  finished: boolean;
  winner: 'player' | 'bot' | 'draw' | null;
  endReason: string;
}

let active = false;
let finished = false;
let busy = false;
let destroyed = false;
let state: State | null = null;

let aimT = 0; // 0..1 position on meter, 0.5 is center
let aimDir: 1 | -1 = 1;
let aiming = false;
let rafId: number | null = null;
let lastTs = 0;
let aiTimer: number | null = null;

function $(sel: string, root: ParentNode = document): HTMLElement | null {
  return root.querySelector<HTMLElement>(sel);
}
function setText(el: HTMLElement | null, text: string): void { if (el) el.textContent = text; }
function portalGo(view: string): void { try { (window as any).CHIPS_PORTAL?.go(view); } catch {} }
function refreshPortal(): void { try { (window as any).CHIPS_PORTAL?.refresh?.(); } catch {} }
function getHost(): HTMLElement | null { return document.getElementById('page-match'); }

function clearTimers(): void {
  if (rafId != null) { cancelAnimationFrame(rafId); rafId = null; }
  if (aiTimer != null) { window.clearTimeout(aiTimer); aiTimer = null; }
}

export function isBitaMatchActive(): boolean { return active; }
export function isBitaMatchInProgress(): boolean { return active && !!state && !finished; }

export function destroyBitaMatch(): void {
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

function renderShell(): void {
  const host = getHost();
  if (!host) return;
  const st = getBitaTrainingStatus(session.profile);
  host.innerHTML = `
    <div class="match-wrap bita-mode">
      <div class="match-topbar">
        <button class="meta-btn" data-action="bita-leave">${icon('back', 16)}<span>В лобби</span></button>
        <div class="match-title-block">
          <div class="eyebrow">Портал / Тренировка</div>
          <h2 class="stage-title">${icon('target', 24)}<span>Бита (тренировка)</span></h2>
        </div>
        <div class="match-top-right">
          <span class="meta-pill">Стопка: <strong id="b-stack">30</strong></span>
          <span class="meta-pill">Удары: <strong id="b-hits">0/30</strong></span>
          <span class="meta-pill">Попытки: <strong id="b-attempts">${st.remaining}/${st.limit}</strong></span>
          <span class="meta-pill">Баланс: <strong id="b-balance">—</strong></span>
        </div>
      </div>

      <div class="page-hero-band" style="margin-top:8px">${icon('info', 16)}<span>Целься в центр: шанс переворота каждой фишки = 8% + 55% × точность. Первый удар партии — не больше 10 фишек. Ничья не тратит попытку.</span></div>

      <div class="match-layout">
        <div class="match-side">
          <div class="m-player" id="b-p-player">
            <div class="m-player-head">
              <div class="m-avatar">P1</div>
              <div>
                <div class="m-name">${esc(session.profile?.name || 'Игрок')}</div>
                <div class="m-bita">🎯 тренировка</div>
              </div>
              <div class="m-count" id="b-p-score">0</div>
            </div>
            <div class="m-mods" id="b-p-mods">Твои перевороты</div>
          </div>
          <div class="m-player" id="b-p-bot">
            <div class="m-player-head">
              <div class="m-avatar">AI</div>
              <div>
                <div class="m-name">🤖 Бот</div>
                <div class="m-bita">точность 70–100%</div>
              </div>
              <div class="m-count" id="b-b-score">0</div>
            </div>
            <div class="m-mods" id="b-b-mods">Перевороты бота</div>
          </div>
          <div class="portal-card m-info-card">
            <h3 class="card-title">${icon('bolt', 18)}<span>Ход</span></h3>
            <div id="b-status" class="m-status">—</div>
            <div class="muted" style="margin-top:8px" id="b-rule-note">Победа при 16 переворотах или по итогам 30 ударов/стопки.</div>
          </div>
        </div>

        <div class="match-arena" id="b-arena">
          <div class="m-felt bita-felt">
            <div class="bita-stack-stage">
              <div class="bita-stack-visual" id="b-stack-visual"></div>
              <i class="bita-hit-ring" id="b-hit-ring" aria-hidden="true"></i>
              <i class="bita-slammer" id="b-slammer" aria-hidden="true"></i>
            </div>
          </div>

          <div class="m-controls">
            <div class="m-gauge-block m-gauge-frame">
              <div class="m-gauge-head"><span>${icon('target', 14)} Прицел (центр — лучше)</span><strong id="b-aim-pct">50%</strong></div>
              <div class="m-gauge bita-aim-gauge"><div class="m-gauge-fill bita-aim-fill" id="b-aim-fill" style="left:50%"></div><div class="bita-aim-center"></div></div>
            </div>
            <div id="b-expect" class="muted" style="margin:8px 0 10px"></div>
            <button class="m-hold" id="b-hit" type="button">
              <span class="m-hold-text" id="b-hit-text">${icon('target', 16)} УДАР</span>
            </button>
            <div class="muted m-hint" id="b-hint">Нажми «Удар», чтобы остановить бегунок в центре и бросить биту по стопке.</div>
          </div>
          <div class="m-fx-layer" id="b-fx" aria-hidden="true"></div>
          <div class="m-overlay" id="b-overlay" aria-hidden="true"></div>
        </div>
      </div>
    </div>
  `;
}

function renderAll(): void {
  if (!state) return;
  const host = getHost();
  if (!host) return;
  const st = getBitaTrainingStatus(session.profile);
  setText($('#b-stack', host), String(state.remaining));
  setText($('#b-hits', host), `${state.hits}/${MAX_HITS}`);
  setText($('#b-balance', host), String(session.profile.balance));
  setText($('#b-attempts', host), `${st.remaining}/${st.limit}`);
  setText($('#b-p-score', host), String(state.player));
  setText($('#b-b-score', host), String(state.bot));
  const vis = $('#b-stack-visual', host);
  if (vis) {
    const n = Math.max(0, state.remaining);
    const show = Math.min(24, n);
    const h = vis.clientHeight || 220;
    const chipH = 14;
    // Anchor to base and grow upward so the stack doesn't feel upside down
    const bottomPad = 16;
    const topPad = 28;
    const available = Math.max(0, h - chipH - bottomPad - topPad);
    const step = show > 1 ? Math.min(10, Math.max(6, available / (show - 1))) : 0;
    const baseY = h - chipH - bottomPad;
    vis.innerHTML = Array.from({ length: show }, (_, i) => {
      // i=0 is bottom (near base), higher i goes upward (top of pile at largest i)
      const y = baseY - i * step;
      const w = 54 - Math.min(12, i * 0.4);
      return `<span class="bita-chip-dot" style="--y:${y.toFixed(1)}px;--w:${w.toFixed(1)}px;--i:${i}"></span>`;
    }).join('') + (n > show ? `<span class="bita-chip-more">+${n - show}</span>` : '');
  }
  $('#b-p-player', host)?.classList.toggle('is-active', state.current === 'player' && !state.finished);
  $('#b-p-bot', host)?.classList.toggle('is-active', state.current === 'bot' && !state.finished);
}

function updateAimUi(): void {
  const host = getHost();
  if (!host) return;
  const centerAcc = 1 - Math.abs(aimT - 0.5) * 2; // 1 at center
  const pct = Math.round(centerAcc * 100);
  setText($('#b-aim-pct', host), `${pct}%`);
  const fill = $('#b-aim-fill', host) as HTMLElement | null;
  if (fill) fill.style.left = `${aimT * 100}%`;
  const exp = state ? expectedFlipsForAccuracy(centerAcc * ((PLAYER_SHAKE_MIN + PLAYER_SHAKE_MAX) / 2), state.remaining) : 0;
  setText($('#b-expect', host), `≈ ${exp.toFixed(1)} фишек за удар (средняя дрожь руки)`);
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
      const speed = 1.15; // sweeps per second-ish factor via normalized t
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
  if (host) setText($('#b-status', host), msg);
}

export function startBitaMatch(): void {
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

  const first: Turn = session.rng.chance(0.5) ? 'player' : 'bot';
  state = {
    player: 0,
    bot: 0,
    remaining: STACK_PER_SIDE * 2,
    hits: 0,
    current: first,
    firstHitDone: false,
    finished: false,
    winner: null,
    endReason: '',
  };

  portalGo('match');
  renderShell();
  bindInputs();
  renderAll();
  updateAimUi();
  if (state.current === 'player') {
    startPlayerTurn();
  } else {
    setStatus('Цу-е-фа: первым бьёт бот…');
    scheduleBotTurn(700);
  }
  startLoop();
}

function bindInputs(): void {
  const host = getHost();
  if (!host) return;
  const btn = $('#b-hit', host) as HTMLButtonElement | null;
  btn?.addEventListener('click', () => {
    if (destroyed || !state || state.finished || busy) return;
    if (state.current !== 'player') return;
    if (!aiming) {
      // start aiming
      aiming = true;
      aimT = 0;
      aimDir = 1;
      const hitText = $('#b-hit-text', host);
      if (hitText) hitText.innerHTML = `${icon('target', 16)} <span>СТОП</span>`;
      setStatus('Останови бегунок ближе к центру и нанеси удар');
      updateAimUi();
      return;
    }
    // strike
    aiming = false;
    const hitText = $('#b-hit-text', host);
    if (hitText) hitText.innerHTML = `${icon('target', 16)} <span>УДАР</span>`;
    void doPlayerHit();
  });
}

function startPlayerTurn(): void {
  if (!state || state.finished) return;
  aiming = false;
  const host = getHost();
  if (host) {
    const btn = $('#b-hit', host) as HTMLButtonElement | null;
    if (btn) btn.removeAttribute('disabled');
    const hitText = $('#b-hit-text', host);
    if (hitText) hitText.innerHTML = `${icon('target', 16)} <span>УДАР</span>`;
  }
  setStatus('Твой ход: нажми «Удар», затем останови бегунок в центре');
  updateAimUi();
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
  const centerAcc = 1 - Math.abs(aimT - 0.5) * 2; // 0..1
  const shake = PLAYER_SHAKE_MIN + session.rng.next() * (PLAYER_SHAKE_MAX - PLAYER_SHAKE_MIN);
  const accuracy = clamp(centerAcc * shake, 0, 1);
  triggerBitaThrowFx('player', accuracy);
  await wait(220);
  const flipped = rollFlips(accuracy, state.remaining, !state.firstHitDone);
  state.firstHitDone = true;
  state.player += flipped;
  state.remaining -= flipped;
  state.hits += 1;
  try { audio.smash(0.6 + accuracy * 0.6); } catch {}
  if (flipped > 0) { try { audio.flip(Math.min(4, flipped - 1)); } catch {} } else { try { audio.miss?.(); } catch {} }
  setStatus(`Бросок! Точность ${Math.round(accuracy * 100)}% · перевёрнуто ${flipped}`);
  renderAll();
  triggerBitaImpactFx(flipped > 0, flipped);
  await wait(520);
  endTurnOrFinish();
}

function scheduleBotTurn(delay = 650): void {
  busy = true;
  const host = getHost();
  if (host) {
    const btn = $('#b-hit', host) as HTMLButtonElement | null;
    btn?.setAttribute('disabled', 'true');
  }
  aiTimer = window.setTimeout(() => {
    if (destroyed || !state || state.finished) return;
    void doBotHit();
  }, delay);
}

async function doBotHit(): Promise<void> {
  if (!state || state.finished) return;
  const accuracy = BOT_ACC_MIN + session.rng.next() * (BOT_ACC_MAX - BOT_ACC_MIN);
  setStatus('🤖 Бот замахивается…');
  triggerBitaThrowFx('bot', accuracy);
  await wait(220);
  const flipped = rollFlips(accuracy, state.remaining, !state.firstHitDone);
  state.firstHitDone = true;
  state.bot += flipped;
  state.remaining -= flipped;
  state.hits += 1;
  try { audio.smash(0.55); } catch {}
  if (flipped > 0) { try { audio.flip(Math.min(3, flipped - 1)); } catch {} } else { try { audio.miss?.(); } catch {} }
  setStatus(`🤖 Бот бросил: точность ${Math.round(accuracy * 100)}% · перевёрнуто ${flipped}`);
  renderAll();
  triggerBitaImpactFx(flipped > 0, flipped);
  await wait(520);
  endTurnOrFinish();
}

function endTurnOrFinish(): void {
  if (!state) return;
  const reason = checkEndReason();
  if (reason) {
    finishMatch(reason);
    return;
  }
  state.current = state.current === 'player' ? 'bot' : 'player';
  busy = false;
  renderAll();
  if (state.current === 'player') startPlayerTurn();
  else scheduleBotTurn();
}

function checkEndReason(): string | null {
  if (!state) return null;
  if (state.player >= WIN_TARGET) return 'Игрок набрал 16 переворотов';
  if (state.bot >= WIN_TARGET) return 'Бот набрал 16 переворотов';
  if (state.remaining <= 0) return 'Стопка закончилась';
  if (state.hits >= MAX_HITS) return 'Сделано 30 ударов';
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

  let winner: 'player' | 'bot' | 'draw';
  if (state.player > state.bot) winner = 'player';
  else if (state.bot > state.player) winner = 'bot';
  else winner = 'draw';
  state.winner = winner;
  state.endReason = reason;

  // Rewards/progression (guide-inspired daily attempts)
  const settle = settleBitaTrainingReward(session.profile, winner);
  questEvent(session.profile, 'wins', winner === 'player' ? 1 : 0);
  questEvent(session.profile, 'flips', state.player);
  const newAchievements = checkAchievements(session.profile);
  const newSeries = syncSeries(session.profile);
  recordLeaderboard(session.profile);
  session.save();
  void net().submitScore(uniqueChips(session.profile), session.profile.stats.gamesWon);
  refreshPortal();

  try { if (winner === 'player') audio.win?.(); else if (winner === 'bot') audio.lose?.(); else audio.turn?.(); } catch {}

  const host = getHost();
  if (host) setText($('#b-attempts', host), `${settle.remaining}/${BITA_TRAINING_DAILY_LIMIT}`);
  const overlay = host ? $('#b-overlay', host) : null;
  if (overlay) {
    const title = winner === 'player' ? '🏆 Победа!' : winner === 'bot' ? '😞 Поражение' : '🤝 Ничья';
    const achHtml = newAchievements.map((a) => `<div class="m-result-line">🏅 ${esc(a.name)} (+${a.reward})</div>`).join('');
    const serHtml = newSeries.map((s) => `<div class="m-result-line">🗂 Серия «${esc(s.name)}» (+${s.reward})</div>`).join('');
    let rewardLine = 'Без награды';
    if (settle.reward > 0) {
      rewardLine = `Награда: +${settle.reward} 🪙`;
      if (winner === 'draw') rewardLine += ' (ничья, попытка не потрачена)';
      if (winner === 'player' && settle.consumedAttempt) rewardLine += ' (попытка засчитана)';
    } else if (winner === 'player') {
      rewardLine = 'Награда недоступна (дневные попытки закончились)';
    } else if (winner === 'bot' && settle.consumedAttempt) {
      rewardLine = 'Без награды (попытка засчитана)';
    } else if (winner === 'bot') {
      rewardLine = 'Без награды (дневные попытки закончились)';
    }
    overlay.innerHTML = `
      <div class="m-result-card ${winner === 'player' ? 'is-win' : winner === 'bot' ? 'is-loss' : 'is-draw'}">
        <div class="m-result-title">${title}</div>
        <div class="m-result-score">${esc(session.profile.name || 'Игрок')} ${state.player} — ${state.bot} 🤖 Бот</div>
        <div class="m-result-reward">${esc(rewardLine)}</div>
        <div class="muted">${esc(reason)}</div>
        <div class="muted" style="margin-top:4px">Удары: ${state.hits}/${MAX_HITS} · Осталось в стопке: ${state.remaining} · Попыток сегодня: ${settle.remaining}/${BITA_TRAINING_DAILY_LIMIT}</div>
        ${achHtml || serHtml ? `<div class="m-result-extra">${achHtml}${serHtml}</div>` : ''}
        <div class="m-result-actions">
          <button class="cta cta-primary" data-action="bita-again">${icon('refresh', 16)}<span>Ещё раз</span></button>
          <button class="cta cta-secondary" data-action="bita-to-lobby">${icon('lobby', 16)}<span>В лобби</span></button>
        </div>
      </div>`;
    overlay.classList.add('is-open');
    overlay.setAttribute('aria-hidden', 'false');
  }
  setStatus(`${winner === 'player' ? 'Победа' : winner === 'bot' ? 'Поражение' : 'Ничья'} · ${reason}`);
}

export function forfeitBitaMatch(): void {
  if (!state || finished) return;
  state.bot = Math.max(state.bot, state.player + 1);
  state.remaining = 0;
  state.hits = Math.max(state.hits, 1);
  finishMatch('Партия покинута');
}

export function handleBitaAction(action: string): boolean {
  switch (action) {
    case 'bita-leave':
      if (active && state && !finished) {
        if (window.confirm('Покинуть тренировку «Бита»? Будет засчитано поражение.')) {
          forfeitBitaMatch();
        }
      } else {
        destroyBitaMatch();
        portalGo('lobby');
      }
      return true;
    case 'bita-again':
      startBitaMatch();
      return true;
    case 'bita-to-lobby':
      destroyBitaMatch();
      portalGo('lobby');
      return true;
    default:
      return false;
  }
}

function triggerBitaThrowFx(by: 'player' | 'bot', accuracy: number): void {
  const host = getHost();
  if (!host) return;
  const arena = $('#b-arena', host);
  const slammer = $('#b-slammer', host) as HTMLElement | null;
  const ring = $('#b-hit-ring', host) as HTMLElement | null;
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

function triggerBitaImpactFx(hit: boolean, flipped: number): void {
  const host = getHost();
  if (!host) return;
  const arena = $('#b-arena', host);
  const ring = $('#b-hit-ring', host) as HTMLElement | null;
  const fx = $('#b-fx', host) as HTMLElement | null;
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
