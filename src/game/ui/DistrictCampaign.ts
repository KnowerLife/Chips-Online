import { describeDistrictExtraGoal, getDistrictLevel, type DistrictLevel } from '../data/District';
import {
  districtTotals,
  isDistrictUnlocked,
  listDistrictLevels,
  recordDistrictResult,
} from '../systems/DistrictProgress';
import { icon } from './Icons';
import { startLocalMatch, isLocalMatchInProgress } from './DomLocalMatch';
import { session } from '../State';

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}

export interface ActiveDistrictRun {
  level: number;
  mode: DistrictLevel['mode'];
  margin: number;
}

let activeRun: ActiveDistrictRun | null = null;

export function getActiveDistrictRun(): ActiveDistrictRun | null {
  return activeRun;
}

export function clearActiveDistrictRun(): void {
  activeRun = null;
}

export function setActiveDistrictRun(level: DistrictLevel): void {
  activeRun = { level: level.n, mode: level.mode, margin: level.margin };
}

export function recordActiveDistrictRunResult(playerScore: number, opponentScore: number): { recorded: boolean; won: boolean; stars: number; level?: DistrictLevel } {
  if (!activeRun) return { recorded: false, won: false, stars: 0 };
  const lvl = getDistrictLevel(activeRun.level);
  const run = activeRun;
  activeRun = null;
  if (!lvl) return { recorded: false, won: false, stars: 0 };

  const diff = playerScore - opponentScore;
  const won = diff >= run.margin;
  let stars = 0;
  if (won) {
    stars = 1;
    if (diff >= run.margin + 1) stars = 2;
    if (diff >= Math.max(run.margin + 2, run.margin * 2)) stars = 3;
  }
  const res = recordDistrictResult(lvl.n, won, stars);
  return { recorded: true, won, stars: res.bestStars, level: lvl };
}

export function openDistrictModal(): void {
  closeDistrictModal();
  const totals = districtTotals();
  const items = listDistrictLevels();

  const chapters = [1, 2, 3];
  const chapterTitles: Record<number, string> = {
    1: 'Глава 1. Район',
    2: 'Глава 2. Город',
    3: 'Глава 3. Олимп',
  };

  const sections = chapters.map((ch) => {
    const rows = items.filter((i) => i.level.chapter === ch).map(({ level, unlocked, won, stars }) => {
      const lock = !unlocked ? ' 🔒' : '';
      const starStr = stars > 0 ? '★'.repeat(stars) + '☆'.repeat(3 - stars) : '☆☆☆';
      const extras = (level.extra || []).map((e) => describeDistrictExtraGoal(e.goal)).join(', ');
      const meta = [
        `${level.mode === 'throw' ? 'Без биты' : 'С битой'}`,
        `Стопка ${level.stackSize}`,
        `Сложность: ${level.botLevel}`,
        level.margin > 1 ? `Нужен отрыв +${level.margin}` : 'Нужна победа',
      ].join(' · ');
      const btn = unlocked
        ? `<button class="cta cta-secondary small" data-action="district-start" data-level="${level.n}">${icon('play', 14)}<span>${won ? 'Переиграть' : 'Играть'}</span></button>`
        : `<button class="cta cta-ghost small" disabled>Закрыто</button>`;
      return `<div class="portal-card" style="padding:10px 12px;display:grid;gap:6px;opacity:${unlocked ? 1 : 0.68}">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">
          <div style="min-width:0">
            <div style="font-weight:700">${level.n}. ${esc(level.title)}${lock}</div>
            <div class="muted" style="font-size:12px">${esc(level.boss)} · ${starStr}</div>
          </div>
          <div>${btn}</div>
        </div>
        <div class="muted" style="font-size:12px;line-height:1.35">«${esc(level.line)}»</div>
        <div class="muted" style="font-size:12px">${esc(meta)}</div>
        ${extras ? `<div class="muted" style="font-size:12px">Доп. цели: ${esc(extras)}</div>` : ''}
      </div>`;
    }).join('');
    return `<section style="display:grid;gap:8px">
      <h4 style="margin:4px 0 0">${esc(chapterTitles[ch] || `Глава ${ch}`)}</h4>
      ${rows || `<div class="muted">Нет уровней</div>`}
    </section>`;
  }).join('');

  const wrap = document.createElement('div');
  wrap.id = 'chips-district-modal';
  wrap.className = 'dom-modal is-open';
  wrap.innerHTML = `
    <div class="dom-modal-card" style="width:min(860px,100%);max-height:88vh;overflow:hidden;display:flex;flex-direction:column">
      <div class="modal-head">
        <h3>${icon('target', 18)} Район (кампания)</h3>
        <button class="icon-btn small" data-action="close-modal" aria-label="Закрыть">✕</button>
      </div>
      <div class="modal-scroll" style="padding-top:0">
        <div class="muted" style="margin:4px 0 12px">Побеждай боссов двора и открывай новые уровни. Прогресс: <strong>${totals.wins}/${totals.total}</strong> побед · <strong>${totals.stars}/${totals.maxStars}</strong> ★</div>
        <div style="display:grid;gap:14px">${sections}</div>
        <div class="muted" style="margin-top:12px;font-size:12px">Адаптация режима: уровни запускаются как локальные матчи против ИИ (размер стопки и условия упрощены под текущий движок CHIPS). Полные правила доп. целей/режимов будут дорабатываться.</div>
      </div>
    </div>`;
  wrap.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    if (target === wrap) closeDistrictModal();
    if (target?.closest('[data-action="close-modal"]')) closeDistrictModal();
  });
  document.body.appendChild(wrap);
}

export function closeDistrictModal(): void {
  document.getElementById('chips-district-modal')?.remove();
}

export function startDistrictLevel(n: number): boolean {
  const level = getDistrictLevel(n);
  if (!level) return false;
  if (!isDistrictUnlocked(level.n)) {
    openDistrictModal();
    return false;
  }
  if (isLocalMatchInProgress()) return false;

  // District adaptation: map SOTKI stackSize to per-player stack for CHIPS local match.
  // "throw" levels are started without player bita when possible (extra option supported by local match).
  const stackPerPlayer = Math.max(3, Math.min(7, Math.round(level.stackSize / 2)));
  const playerBitaId = level.mode === 'throw' ? null : (session.profile.equippedBita ?? null);

  closeDistrictModal();
  setActiveDistrictRun(level);
  try {
    (window as any).CHIPS_PORTAL?.go?.('match');
  } catch { /* ignore */ }
  startLocalMatch(stackPerPlayer, true, { playerBitaId, district: { level: level.n, margin: level.margin } });
  return true;
}

export function handleDistrictAction(action: string, target?: HTMLElement | null): boolean {
  switch (action) {
    case 'open-district':
      openDistrictModal();
      return true;
    case 'district-start': {
      const n = Number(target?.dataset.level || 0);
      if (n) startDistrictLevel(n);
      return true;
    }
    case 'close-modal':
      closeDistrictModal();
      return true;
    default:
      return false;
  }
}
