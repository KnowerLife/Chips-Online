import {
  OPEN_TOURNAMENTS_SEED,
  formatTournamentPrize,
  formatTournamentSchedule,
  tournamentModeLabel,
  tournamentTierLabel,
  type OpenTournament,
} from '../data/Tournaments';
import { icon } from './Icons';

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}

function nowTs(): number { return Date.now(); }

function statusText(t: OpenTournament): string {
  const now = nowTs();
  if (t.tournamentId && t.joined) return 'Вы записаны';
  if (t.tournamentId) return 'Идёт набор';
  if (t.opensAt && t.opensAt > now) return 'Скоро откроется';
  return 'Открытый набор';
}

function card(t: OpenTournament): string {
  const tier = tournamentTierLabel(t.tier);
  const mode = tournamentModeLabel(t.mode);
  const schedule = formatTournamentSchedule(t);
  const prize = formatTournamentPrize(t.prizes);
  const status = statusText(t);
  const meta = [
    `${t.size} игроков`,
    mode,
    tier || '',
  ].filter(Boolean).join(' · ');
  return `<article class="portal-card" style="padding:12px;display:grid;gap:8px">
    <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">
      <div>
        <div style="font-weight:700">${esc(t.title)}</div>
        <div class="muted" style="font-size:12px">${esc(meta)}</div>
      </div>
      <span class="badge-inline">${esc(status)}</span>
    </div>
    <div class="muted" style="font-size:13px">${icon('grid', 14)} ${esc(schedule)}</div>
    <div class="muted" style="font-size:13px">${icon('trophy', 14)} ${esc(prize)}</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between">
      <span class="muted" style="font-size:12px">Слот #${t.slot}${t.art ? ` · арт: ${esc(t.art)}` : ''}</span>
      <button class="cta cta-ghost small" data-action="tournament-info" data-slot="${t.slot}" title="Онлайн-участие появится при поддержке турниров на сервере">Подробнее</button>
    </div>
  </article>`;
}

export function openTournamentsModal(): void {
  closeTournamentsModal();
  const list = [...OPEN_TOURNAMENTS_SEED].sort((a, b) => {
    const ao = a.opensAt ?? Number.MAX_SAFE_INTEGER;
    const bo = b.opensAt ?? Number.MAX_SAFE_INTEGER;
    if (ao !== bo) return ao - bo;
    return a.slot - b.slot;
  });

  const wrap = document.createElement('div');
  wrap.id = 'chips-tournaments-modal';
  wrap.className = 'dom-modal is-open';
  wrap.innerHTML = `
    <div class="dom-modal-card" style="width:min(960px,100%);max-height:88vh;overflow:hidden;display:flex;flex-direction:column">
      <div class="modal-head">
        <h3>${icon('trophy', 18)} Турниры</h3>
        <button class="icon-btn small" data-action="close-modal" aria-label="Закрыть">✕</button>
      </div>
      <div class="modal-scroll" style="padding-top:0">
        <div class="portal-card" style="padding:10px 12px;margin:4px 0 12px">
          <div style="font-weight:600">Расписание и форматы (из добавленных данных)</div>
          <div class="muted" style="font-size:12px;margin-top:4px">Сетка/запись/онлайн-проведение турниров зависят от серверной поддержки. Сейчас доступен просмотр расписания, призов и режимов.</div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px">${list.map(card).join('')}</div>
      </div>
    </div>`;
  wrap.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    if (target === wrap) closeTournamentsModal();
    if (target?.closest('[data-action="close-modal"]')) closeTournamentsModal();
  });
  document.body.appendChild(wrap);
}

export function closeTournamentsModal(): void {
  document.getElementById('chips-tournaments-modal')?.remove();
}

export function handleTournamentsAction(action: string, _target?: HTMLElement | null): boolean {
  switch (action) {
    case 'open-tournaments':
      openTournamentsModal();
      return true;
    case 'tournament-info':
      openTournamentsModal();
      return true;
    case 'close-modal':
      closeTournamentsModal();
      return true;
    default:
      return false;
  }
}
