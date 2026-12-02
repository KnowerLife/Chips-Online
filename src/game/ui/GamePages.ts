import { STAKE_OPTIONS, DEFAULT_STACK_PER_PLAYER, NEWBIE_SAFE_MATCHES, TURN_SECONDS } from '../Constants';
import { session } from '../State';
import { CHIPS, getChip } from '../data/Chips';
import { BITAS, getBita } from '../data/Bitas';
import { ACHIEVEMENTS } from '../data/Achievements';
import type { ChipDef, Rarity } from '../Types';
import { addChip, addChips, buyBita, canAfford, equipBita, removeChip, sellChip, spendChips, uniqueChips } from '../systems/Economy';
import { claimDaily, getLoginCalendarView, getWheelAvailability, getBitaTrainingStatus, recordLeaderboard, spinWheel, seasonRewardStatus, claimSeasonTopReward, SEASON_TOP_TIERS, SEASON_TOP_MIN_MATCHES } from '../systems/Progression';
import { claimQuest, questEvent, questSummary, questViews } from '../systems/Quests';
import { bitaLevel, craftBita, craftOptions, forgePoints, upgradeBita, upgradeCost } from '../systems/Forge';
import { seriesProgress } from '../systems/Series';
import { CHIP_CRAFT_DUP_COST, chipCraftOptions, craftMissingChip, totalDuplicateCopies } from '../systems/Workshop';
import { addFriend, isFriend, listFriends, normalizeFriendName, removeFriend } from '../systems/Friends';
import { getSettings, toggleMuted, updateSettings, cycleUiSize, cycleTableTheme, tableThemeLabel } from '../systems/Settings';
import { audio, unlockAudio } from '../ui/Audio';
import { isFullscreen, toggleFullscreen } from '../ui/Shell';
import { net } from '../net/Net';
import { DEFAULT_PACKS } from '../data/Shop';
import { shareRoom } from '../net/Telegram';
import type { FriendRequest, FriendUser, FriendsSnapshot, GiftPayload, MarketListing, TradeItem, TradePayload } from '../net/Protocol';
import { errorText } from '../net/Protocol';
import { startLocalMatch, handleMatchAction, destroyLocalMatch } from './DomLocalMatch';
import { startBitaMatch, handleBitaAction, destroyBitaMatch } from './DomBitaMatch';
import { handlePuzzleAction, destroyPuzzleMatch, openPuzzlesModal } from './DomPuzzleMatch';
import { puzzleTotals } from '../systems/PuzzleProgress';
import { openDistrictModal, handleDistrictAction, closeDistrictModal } from './DistrictCampaign';
import { districtTotals } from '../systems/DistrictProgress';
import { openTournamentsModal, handleTournamentsAction, closeTournamentsModal } from './TournamentsHub';
import { initOnlinePlay, renderOnlinePage, renderRoomPage, handleOnlineAction, getOnlineState } from './DomOnline';
import { initChat, bindChatDelegation, renderGlobalChatHtml, renderDmChatHtml, renderChatMounts, loadChatHistory, handleChatAction, openDmWithPeer, getDmUnreadThreads, getDmThreads, getDmThreadMessages, getRecentChatRecipients } from './Chat';
import { initPlayerProfileUI } from './PlayerProfile';
import { icon } from './Icons';

type ToastKind = 'info' | 'ok' | 'err';

let toastTimer: number | null = null;

function $(id: string): HTMLElement | null {
  return document.getElementById(id);
}

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}

function chipArtUrl(id: string): string {
  return `/assets/chips/${id}.webp`;
}
function bitaArtUrl(id: string): string {
  return `/assets/bitas/${id}.webp`;
}
function imgTag(src: string, alt: string, cls = '', extra = ''): string {
  const onerr = "this.onerror=null;this.remove();const p=this.parentElement;if(p){p.classList.remove('has-art');const fb=p.querySelector('.chip-face-fallback,.art-fallback');if(fb){fb.style.display='';}}";
  return `<img src="${src}" alt="${esc(alt)}" class="${cls}" loading="lazy" decoding="async" onerror="${onerr}" ${extra}>`;
}

function saveAndRefresh(): void {
  session.save();
  refreshAllPages();
  try {
    (window as unknown as { CHIPS_PORTAL?: { refresh?: () => void } }).CHIPS_PORTAL?.refresh?.();
  } catch { /* ignore */ }
}

export function showToast(msg: string, kind: ToastKind = 'info'): void {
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
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el?.classList.remove('is-show'), 2600);
}

try {
  (window as any).__chipsShowToast = showToast;
} catch { /* ignore */ }

function chipCount(defId: string): number {
  return session.profile.inventory[defId] ?? 0;
}

function rarityName(r: Rarity): string {
  return r === 'common' ? 'обычная' : r === 'rare' ? 'редкая' : r === 'epic' ? 'эпик' : 'легенда';
}

function rarityClass(r: Rarity): string {
  return `rarity-${r}`;
}

/* ───────────────── Lobby ───────────────── */

let lobbyStackPerPlayer: number = DEFAULT_STACK_PER_PLAYER;
let lobbyVsAI = true;
// legacy alias (older code paths may read it)
let lobbyStake: number = lobbyStackPerPlayer;
void lobbyStake;

const COURTYARD_TIPS = [
  'Совет двора: бей ближе к краю стопки — так проще сдвинуть верхние фишки.',
  'Перевернул лицом вверх — фишка твоя, где бы на столе она ни упала.',
  'С битой выбирай точку и силу удара, без биты — подбрось стопку с нужной силой.',
  'На ход 30 секунд: не тяни, успей сделать бросок.',
  'Лишние дубли пригодятся в кузнице и для обмена идеями на будущее.',
  'В первых матчах новичка набор на кону не разыгрывается — тренируйся спокойно.',
];
let lobbyTipsTimer: number | null = null;
let lobbyTipIndex = 0;

function startLobbyTips(): void {
  if (lobbyTipsTimer) { window.clearInterval(lobbyTipsTimer); lobbyTipsTimer = null; }
  const el = $('lobby-tip-line');
  if (!el) return;
  const render = () => { const node = $('lobby-tip-line'); if (node) node.textContent = COURTYARD_TIPS[lobbyTipIndex % COURTYARD_TIPS.length]; };
  render();
  lobbyTipsTimer = window.setInterval(() => {
    lobbyTipIndex = (lobbyTipIndex + 1) % COURTYARD_TIPS.length;
    render();
  }, 4500);
}

function renderLobby(): void {
  const host = $('page-lobby');
  if (!host) return;
  const p = session.profile;
  const qs = questSummary(p);
  const qViews = questViews(p);
  const achDone = p.achievements.length;
  const loginCal = getLoginCalendarView(p);
  const nextCalReward = loginCal.nextDay ? loginCal.rewards[loginCal.nextDay - 1] : null;
  const loginCalBtnLabel = loginCal.canClaim ? `Забрать (день ${loginCal.nextDay})` : 'Уже получено сегодня';
  const loginCalRewardText = nextCalReward
    ? [nextCalReward.coins ? `+${nextCalReward.coins} 🪙` : '', nextCalReward.packs ? `+${nextCalReward.packs} пак${nextCalReward.packs === 1 ? '' : (nextCalReward.packs >= 2 && nextCalReward.packs <= 4 ? 'а' : 'ов')} фишек` : ''].filter(Boolean).join(' · ')
    : 'Завтра — следующий подарок';
  const wheelAvail = getWheelAvailability(p);
  const wheelBtnLabel = wheelAvail.canSpin ? 'Крутить бесплатно' : 'Уже сегодня';
  const bitaTraining = getBitaTrainingStatus(p);
  const loginCalNotice = loginCal.welcomeBack
    ? 'С возвращением! Долгое отсутствие — начат новый календарь подарков.'
    : loginCal.expiredReset
      ? 'Предыдущий календарь закрылся (прошло 45 дней) — начат новый.'
      : '';

  const safeMatchesLeft = Math.max(0, NEWBIE_SAFE_MATCHES - p.stats.gamesPlayed);
  const modeLabel = lobbyVsAI ? 'Против ИИ' : 'Вдвоём';
  const puzzle = puzzleTotals();
  const district = districtTotals();

  host.innerHTML = `
    <div class="page-head page-head-simple lobby-head-compact">
      <div>
        <p class="eyebrow">Играть</p>
        <h1 class="page-title">${icon('lobby', 30)}<span>Играть</span></h1>
        <p class="page-lead">Выбери режим, настрой стопку и начни матч за пару шагов.</p>
      </div>
    </div>

    <div class="play-page">
      <section class="portal-card play-setup-card">
        <div class="play-section-head">
          <div>
            <h2 class="card-title">${icon('sword', 18)}<span>Быстрый старт</span></h2>
            <p class="muted play-section-sub">Основная партия: выбери соперника и размер стопки.</p>
          </div>
          <span class="badge-inline">${esc(modeLabel)}</span>
        </div>

        <div class="play-block">
          <div class="field-label">${icon('users', 14)} Режим</div>
          <div class="play-mode-grid" role="group" aria-label="Режим игры">
            <button class="play-mode-card ${lobbyVsAI ? 'is-active' : ''}" data-action="lobby-mode" data-value="ai">
              <span class="play-mode-icon">${icon('bot', 18)}</span>
              <span class="play-mode-title">Против ИИ</span>
              <span class="play-mode-desc">Быстрая партия с компьютером</span>
            </button>
            <button class="play-mode-card ${!lobbyVsAI ? 'is-active' : ''}" data-action="lobby-mode" data-value="hotseat">
              <span class="play-mode-icon">${icon('users', 18)}</span>
              <span class="play-mode-title">Вдвоём</span>
              <span class="play-mode-desc">На одном устройстве по очереди</span>
            </button>
            <button class="play-mode-card" data-action="go-view" data-view="online">
              <span class="play-mode-icon">${icon('online', 18)}</span>
              <span class="play-mode-title">Онлайн</span>
              <span class="play-mode-desc">Столы, комнаты и игра по сети</span>
            </button>
          </div>
          <div class="muted play-inline-note">${safeMatchesLeft > 0 ? `Режим новичка: без потери набора в первых матчах (${safeMatchesLeft}).` : 'Режим новичка завершён.'}</div>
        </div>

        <div class="play-block">
          <div class="field-label">${icon('grid', 14)} Стопка (каждый кладёт поровну)</div>
          <div class="play-stake-row">
            ${STAKE_OPTIONS.map((s) => `<button class="chip-pick ${s === lobbyStackPerPlayer ? 'is-active' : ''}" data-action="lobby-stake" data-value="${s}">${s}+${s}</button>`).join('')}
          </div>
          <div class="muted">Всего в стопке: <strong>${lobbyStackPerPlayer * 2}</strong> фишек · на ход <strong>${TURN_SECONDS} сек</strong></div>
        </div>

        <div class="play-cta-row">
          <button class="cta cta-primary cta-xl" data-action="lobby-start">${icon('play', 18)}<span>Начать партию</span></button>
          <button class="cta cta-secondary" data-action="go-view" data-view="online">${icon('online', 16)}<span>Онлайн-столы</span></button>
        </div>
        <div class="muted play-inline-note">На кон идёт набор (проигравший отдаёт по фишке каждого вида). В первых матчах новичка этого нет.</div>
      </section>

      <section class="portal-card play-help-card">
        <details class="play-details" open>
          <summary class="play-details-summary">
            <span class="card-title">${icon('info', 18)}<span>Как играть</span></span>
            <span class="muted">коротко</span>
          </summary>
          <div class="play-details-body">
            <ol class="howto rules-list rules-list-compact play-rules-list">
              <li><b>Стопка:</b> каждый кладёт поровну (обычно 5+5), рубашкой вверх.</li>
              <li><b>Ход:</b> бей по стопке с битой или подбрось стопку без биты, выбирая силу.</li>
              <li><b>Очки:</b> перевёрнутые лицом вверх фишки — твои; остальные возвращаются в стопку.</li>
              <li><b>Победа:</b> игра до опустошения стопки, побеждает тот, у кого больше очков.</li>
            </ol>
            <div class="play-help-actions">
              <button class="side-action" data-action="open-rules">${icon('info', 14)}<span>Полные правила</span></button>
            </div>
            <div class="tips-rotator play-tip-rotator">
              <div class="tip-line" id="lobby-tip-line">${COURTYARD_TIPS[lobbyTipIndex % COURTYARD_TIPS.length]}</div>
            </div>
          </div>
        </details>
      </section>

      <section class="play-section">
        <div class="play-section-title-row">
          <h2 class="play-section-title">${icon('gift', 18)}<span>Ежедневные награды</span></h2>
        </div>
        <div class="play-two-col">
          <section class="portal-card lobby-card login-calendar-card lobby-calendar-compact has-window-bg" style="--window-bg-image: url('/assets/ui/calendar-header-art.webp')">
            <div class="login-calendar-head">
              <div>
                <h3 class="card-title">${icon('gift', 18)}<span>Подарок каждый день</span></h3>
                <p class="muted" style="margin:4px 0 0">Календарь на 30 дней · прогресс ${loginCal.index}/30</p>
              </div>
              <div class="login-calendar-head-side">
                <div class="badge-inline">${loginCal.index}/30</div>
              </div>
            </div>
            ${loginCalNotice ? `<div class="calendar-notice">${icon('info', 14)}<span>${esc(loginCalNotice)}</span></div>` : ''}
            <div class="login-calendar-claimbar">
              <div>
                <div class="login-calendar-today-label">${loginCal.canClaim ? `Сегодня: день ${loginCal.nextDay}` : 'Сегодня подарок уже получен'}</div>
                <div class="muted">${loginCalRewardText}${loginCal.daysUntilExpiry !== null ? ` · до закрытия цикла: ${loginCal.daysUntilExpiry} дн.` : ''}</div>
              </div>
              <div class="calendar-actions-row">
                <button class="cta ${loginCal.canClaim ? 'cta-primary' : 'cta-ghost'}" data-action="claim-daily" ${loginCal.canClaim ? '' : 'disabled'}>${icon('gift', 14)}<span>${loginCalBtnLabel}</span></button>
                <button class="cta cta-secondary" data-action="open-gifts">${icon('grid', 14)}<span>Календарь</span></button>
              </div>
            </div>
          </section>

          <section class="portal-card lobby-card lobby-wheel-card">
            <h3 class="card-title">${icon('star', 18)}<span>Колесо фортуны</span></h3>
            <div class="lobby-wheel-visual" aria-hidden="true">
              <img class="lobby-wheel-base" src="/assets/game/wheel-fortune-base.webp" alt="" loading="lazy" decoding="async" onerror="this.parentElement?.remove()">
              <img class="lobby-wheel-pointer" src="/assets/game/wheel-fortune-pointer.webp" alt="" loading="lazy" decoding="async" onerror="this.remove()">
            </div>
            <div class="mini-card mini-card-stack">
              <div>
                <strong>Бесплатный спин раз в сутки</strong>
                <div class="muted">${!wheelAvail.canSpin ? 'Новый спин будет завтра.' : 'Можно крутить сейчас.'}</div>
              </div>
              <button class="cta ${wheelAvail.canSpin ? 'cta-secondary' : 'cta-ghost'}" data-action="spin-wheel" ${wheelAvail.canSpin ? '' : 'disabled'}>${icon('star', 14)}<span>${wheelBtnLabel}</span></button>
            </div>
          </section>
        </div>
      </section>

      <section class="play-section">
        <div class="play-section-title-row">
          <h2 class="play-section-title">${icon('bolt', 18)}<span>Задания дня</span></h2>
          <span class="badge-inline">${qs.done}/${qs.total}</span>
        </div>
        <section class="portal-card lobby-card lobby-quests-card has-window-bg" style="--window-bg-image: url('/assets/ui/quests-board-header.webp')">
          <div class="quest-list">
            ${qViews.map((q) => {
              const pct = q.target ? Math.min(100, Math.round((q.progress / q.target) * 100)) : 0;
              const btn = q.claimed
                ? `<button class="cta cta-ghost small" disabled>${icon('award', 14)}<span>Получено</span></button>`
                : q.complete
                  ? `<button class="cta cta-primary small" data-action="claim-quest" data-id="${esc(q.def.id)}">${icon('coins', 14)}<span>Забрать +${q.def.reward}</span></button>`
                  : `<span class="muted">${q.progress}/${q.target}</span>`;
              return `<div class="quest-item"><div class="quest-main"><div class="quest-title">${q.def.icon} ${esc(q.def.title)}</div><div class="progress-bar small"><span style="width:${pct}%"></span></div></div><div class="quest-side">${btn}</div></div>`;
            }).join('') || `<div class="empty-note">${icon('info', 14)} Заданий пока нет. Загляни позже во двор.</div>`}
          </div>
        </section>
      </section>

      <section class="play-section">
        <div class="play-section-title-row">
          <h2 class="play-section-title">${icon('grid', 18)}<span>Другие режимы и активности</span></h2>
        </div>
        <div class="play-activity-grid">
          <section class="portal-card lobby-card play-activity-card">
            <h3 class="card-title">${icon('target', 18)}<span>Бита (тренировка)</span></h3>
            <p class="muted">Точность по центру, серия ударов и дневные попытки с наградой.</p>
            <div class="muted">Попыток сегодня: <strong>${bitaTraining.remaining}/${bitaTraining.limit}</strong></div>
            <button class="cta cta-secondary" data-action="lobby-start-bita">${icon('target', 14)}<span>Играть</span></button>
          </section>

          <section class="portal-card lobby-card play-activity-card">
            <h3 class="card-title">${icon('grid', 18)}<span>Головоломки</span></h3>
            <p class="muted">Соло-задачки на точность за ограниченное число ударов.</p>
            <div class="muted">Прогресс: <strong>${puzzle.solved}/${puzzle.total}</strong> · <strong>${puzzle.earned}/${puzzle.max}</strong> ★</div>
            <button class="cta cta-secondary" data-action="open-puzzles">${icon('grid', 14)}<span>Открыть</span></button>
          </section>

          <section class="portal-card lobby-card play-activity-card">
            <h3 class="card-title">${icon('target', 18)}<span>Район (кампания)</span></h3>
            <p class="muted">Побеждай боссов двора, открывай уровни и условия матчей.</p>
            <div class="muted">Прогресс: <strong>${district.wins}/${district.total}</strong> · <strong>${district.stars}/${district.maxStars}</strong> ★</div>
            <button class="cta cta-secondary" data-action="open-district">${icon('target', 14)}<span>Открыть</span></button>
          </section>

          <section class="portal-card lobby-card play-activity-card">
            <h3 class="card-title">${icon('trophy', 18)}<span>Турниры</span></h3>
            <p class="muted">Расписание, форматы, сетки и призы соревнований.</p>
            <button class="cta cta-secondary" data-action="open-tournaments">${icon('trophy', 14)}<span>Открыть</span></button>
          </section>
        </div>
      </section>

      <section class="play-section">
        <div class="play-section-title-row">
          <h2 class="play-section-title">${icon('award', 18)}<span>Профиль и прогресс</span></h2>
          <span class="badge-inline">${achDone}/${ACHIEVEMENTS.length}</span>
        </div>
        <section class="portal-card lobby-card play-profile-card">
          <div class="stats-grid play-stats-grid">
            <div class="stat"><span class="stat-label">Баланс</span><strong>${p.balance} 🪙</strong></div>
            <div class="stat"><span class="stat-label">Коллекция</span><strong>${uniqueChips(p)}/${CHIPS.length}</strong></div>
            <div class="stat"><span class="stat-label">Матчей</span><strong>${p.stats.gamesPlayed}</strong></div>
            <div class="stat"><span class="stat-label">Побед</span><strong>${p.stats.gamesWon}</strong></div>
          </div>
          <div class="play-profile-actions">
            <button class="side-action" data-action="open-achievements">${icon('trophy', 16)}<span>Достижения</span></button>
            <button class="side-action" data-action="open-settings">${icon('settings', 16)}<span>Настройки</span></button>
            <button class="side-action danger-soft" data-action="reset-progress">${icon('refresh', 16)}<span>Сбросить прогресс</span></button>
          </div>
        </section>
      </section>
    </div>
  `;
  startLobbyTips();
}


/* ───────────────── Collection ───────────────── */

let collectionFilter: Rarity | 'all' = 'all';

function renderCollection(): void {
  const host = $('page-collection');
  if (!host) return;
  const p = session.profile;
  const uniq = uniqueChips(p);
  const total = CHIPS.length;
  const pct = total ? Math.round((uniq / total) * 100) : 0;
  const filters: Array<Rarity | 'all'> = ['all', 'common', 'rare', 'epic', 'legendary'];
  const list = collectionFilter === 'all' ? CHIPS : CHIPS.filter((c) => c.rarity === collectionFilter);
  const series = seriesProgress(p);

  host.innerHTML = `
    <div class="page-head page-head-simple">
      <div>
        <p class="eyebrow">Альбом</p>
        <h1 class="page-title">${icon('collection', 30)}<span>Коллекция</span></h1>
        <p class="page-lead">Собирай фишки, открывай серии и заполняй альбом двора.</p>
      </div>
      <div class="page-actions">
        <button class="cta cta-secondary" data-action="go-view" data-view="market">${icon('bag', 16)}<span>Магазин</span></button>
        <button class="cta cta-primary" data-action="go-view" data-view="lobby">${icon('play', 16)}<span>Играть</span></button>
      </div>
    </div>

    <div class="collection-page">
      <section class="portal-card collection-summary-card has-window-bg" style="--window-bg-image: url('/assets/portal/collection-banner.webp'); --window-bg-opacity: 0.16; --window-bg-overlay: linear-gradient(180deg, rgba(12,12,11,.78), rgba(12,12,11,.90));">
        <div class="collection-summary-top">
          <div>
            <div class="collection-summary-label">Прогресс альбома</div>
            <div class="collection-summary-value">Собрано ${uniq} из ${total}</div>
          </div>
          <div class="collection-summary-pct">${pct}%</div>
        </div>
        <div class="progress-bar"><span style="width:${pct}%"></span></div>
        <div class="filter-row" style="margin-top:14px">
          ${filters.map((f) => `<button class="filter-btn ${collectionFilter === f ? 'is-active' : ''}" data-action="collection-filter" data-filter="${f}">${f === 'all' ? 'Все' : rarityName(f)}</button>`).join('')}
        </div>
      </section>

      <div class="collection-layout collection-layout-sotki">
        <section class="portal-card collection-album-card">
          <div class="card-head-row">
            <h2 class="card-title">${icon('grid', 18)}<span>Альбом фишек</span></h2>
            <span class="muted">${list.length} шт.</span>
          </div>
          <div class="chips-grid chips-grid-album">
            ${list.map((c) => {
              const have = chipCount(c.id);
              const art = imgTag(chipArtUrl(c.id), c.name, 'chip-art-img');
              return `<div class="chip-card ${have ? '' : 'is-locked'} ${rarityClass(c.rarity)}">
                <div class="chip-face has-art" style="--chip-color:#${c.faceColor.toString(16).padStart(6,'0')}">${art}<span class="chip-face-fallback">${esc(c.face)}</span></div>
                <div class="chip-name">${esc(have ? c.name : '???')}</div>
                <div class="chip-meta">${esc(c.series)} · ${rarityName(c.rarity)}</div>
                <div class="chip-foot"><span>${have ? `Вес ${c.weight.toFixed(1)}` : 'Не найдено'}</span><strong>${have ? `x${have}` : '—'}</strong></div>
              </div>`;
            }).join('')}
          </div>
        </section>

        <aside class="collection-side">
          <section class="portal-card">
            <h2 class="card-title">${icon('trophy', 18)}<span>Серии</span></h2>
            <div class="series-list">
              ${series.map((s) => {
                const sp = s.total ? Math.round((s.owned / s.total) * 100) : 0;
                return `<div class="series-item ${s.complete ? 'is-complete' : ''}"><div class="series-row"><span>${esc(s.name)}</span><strong>${s.owned}/${s.total}</strong></div><div class="progress-bar small"><span style="width:${sp}%"></span></div><div class="muted" style="margin-top:4px">${s.complete ? `${icon('award', 12)} Серия собрана` : `Награда: ${s.reward} 🪙`}</div></div>`;
              }).join('')}
            </div>
          </section>
          <section class="portal-card">
            <h2 class="card-title">${icon('info', 18)}<span>Подсказка</span></h2>
            <p class="muted" style="margin:0">Фишки попадают в альбом из матчей, паков и наград. Дубликаты можно продать или использовать в мастерской.</p>
          </section>
        </aside>
      </div>
    </div>
  `;
}

/* ───────────────── Market / Forge ───────────────── */


function chipDisplay(defId: string): string {
  const d = getChipSafe(defId);
  return d ? `${d.face} ${d.name}` : defId;
}
function bitaDisplay(bitaId: string, level?: number): string {
  const b = BITAS.find((x) => x.id === bitaId) || null;
  const name = b ? `${b.face} ${b.name}` : bitaId;
  const lv = Math.max(1, Math.min(5, Math.floor(level || 1)));
  return `${name} (ур. ${lv})`;
}
function marketListingTitle(l: MarketListing): string {
  if (l.type === 'chip') {
    const item = l.item as { defId: string; count: number };
    return `${chipDisplay(item.defId)} × ${Math.max(1, Math.floor(item.count || 1))}`;
  }
  const item = l.item as { bitaId: string; level: number };
  return bitaDisplay(item.bitaId, item.level);
}

function escrowMarketItem(type: 'chip' | 'bita', item: { defId: string; count: number } | { bitaId: string; level: number }): { ok: boolean; reason?: string; level?: number } {
  const p = session.profile;
  if (type === 'chip') {
    const it = item as { defId: string; count: number };
    const count = Math.max(1, Math.floor(it.count || 0));
    const defId = String(it.defId || '');
    if (!defId || count <= 0) return { ok: false, reason: 'invalid' };
    const have = p.inventory[defId] || 0;
    if (have < count) return { ok: false, reason: 'no_chips' };
    try { getChip(defId); } catch { return { ok: false, reason: 'unknown' }; }
    removeChip(p, defId, count);
    return { ok: true };
  }
  const it = item as { bitaId: string; level: number };
  const bitaId = String(it.bitaId || '');
  if (!bitaId) return { ok: false, reason: 'invalid' };
  if (!p.ownedBitas.includes(bitaId)) return { ok: false, reason: 'no_bita' };
  const lv = bitaLevel(p, bitaId);
  p.ownedBitas = p.ownedBitas.filter((id) => id !== bitaId);
  delete p.bitaLevels[bitaId];
  if (p.equippedBita === bitaId) {
    p.equippedBita = p.ownedBitas[0] || null;
  }
  return { ok: true, level: lv };
}

function refundMarketItem(type: 'chip' | 'bita', item: { defId: string; count: number } | { bitaId: string; level: number }): void {
  const p = session.profile;
  if (type === 'chip') {
    const it = item as { defId: string; count: number };
    const count = Math.max(1, Math.floor(it.count || 0));
    if (!it.defId || count <= 0) return;
    try { addChip(p, it.defId, count); } catch { /* ignore */ }
    return;
  }
  const it = item as { bitaId: string; level: number };
  const bitaId = String(it.bitaId || '');
  if (!bitaId) return;
  if (!p.ownedBitas.includes(bitaId)) p.ownedBitas.push(bitaId);
  const lv = Math.max(1, Math.min(5, Math.floor(it.level || 1)));
  p.bitaLevels[bitaId] = lv;
  if (!p.equippedBita) p.equippedBita = bitaId;
}

function receiveMarketItem(type: 'chip' | 'bita', item: { defId: string; count: number } | { bitaId: string; level: number }): { ok: boolean; reason?: string } {
  const p = session.profile;
  if (type === 'chip') {
    const it = item as { defId: string; count: number };
    const count = Math.max(1, Math.floor(it.count || 0));
    if (!it.defId || count <= 0) return { ok: false, reason: 'invalid' };
    try { addChip(p, it.defId, count); } catch { return { ok: false, reason: 'unknown' }; }
    return { ok: true };
  }
  const it = item as { bitaId: string; level: number };
  const bitaId = String(it.bitaId || '');
  if (!bitaId) return { ok: false, reason: 'invalid' };
  if (p.ownedBitas.includes(bitaId)) return { ok: false, reason: 'owned' };
  p.ownedBitas.push(bitaId);
  p.bitaLevels[bitaId] = Math.max(1, Math.min(5, Math.floor(it.level || 1)));
  if (!p.equippedBita) p.equippedBita = bitaId;
  return { ok: true };
}

async function syncMarket(opts: { silent?: boolean } = {}): Promise<void> {
  if (net().status !== 'online') return;
  if (marketSyncInFlight) return;
  marketSyncInFlight = true;
  try {
    const res = await net().marketSync();
    if ((res as any)?.error) {
      if (!opts.silent) showToast(errorText(String((res as any).error)), 'err');
      return;
    }
    const listings = Array.isArray((res as any).listings) ? ((res as any).listings as MarketListing[]) : [];
    const mySold = Array.isArray((res as any).mySold) ? ((res as any).mySold as MarketListing[]) : [];
    marketListings = listings;
    await processMarketSellerCredits(mySold, { silent: true });
  } catch {
    if (!opts.silent) showToast('Не удалось загрузить торговую площадку', 'err');
  } finally {
    marketSyncInFlight = false;
    renderMarket();
  }
}

async function processMarketSellerCredits(sales: MarketListing[], opts: { silent?: boolean } = {}): Promise<void> {
  if (!Array.isArray(sales) || !sales.length) return;
  const toAck: string[] = [];
  let creditedTotal = 0;
  for (const l of sales) {
    if (!l || !l.id) continue;
    if (processedMarketSellerCredits.has(l.id)) { toAck.push(l.id); continue; }
    const price = Math.max(0, Math.floor(l.price || 0));
    if (price > 0) addChips(session.profile, price);
    processedMarketSellerCredits.add(l.id);
    toAck.push(l.id);
    creditedTotal += price;
  }
  if (creditedTotal > 0) {
    session.save();
    if (!opts.silent) showToast(`Получено с продаж: ${creditedTotal} 🪙`, 'ok');
  }
  if (toAck.length) {
    try { await net().marketAck(toAck); } catch { /* ignore */ }
  }
  if (creditedTotal > 0) saveAndRefresh();
}


function renderMarket(): void {
  const host = $('page-market');
  if (!host) return;
  const p = session.profile;
  const points = forgePoints(p);
  const options = craftOptions(p);
  const ownedBitas = p.ownedBitas.map((id) => ({ id, def: getBita(id), level: bitaLevel(p, id) }));

  const duplicates: Array<{ def: ChipDef; count: number; extra: number }> = CHIPS
    .map((c) => ({ def: c, count: chipCount(c.id), extra: Math.max(0, chipCount(c.id) - 1) }))
    .filter((x) => x.extra > 0)
    .sort((a, b) => b.def.value - a.def.value)
    .slice(0, 30);
  const dupTotal = totalDuplicateCopies(p);
  const chipCrafts = chipCraftOptions(p).slice(0, 20);

  const meId = meAccountId();
  const activeListings = Array.isArray(marketListings) ? marketListings : [];
  const myListings = activeListings.filter((l) => isMeAccount(l.seller?.accountId) || (meId && l.seller?.accountId === meId));
  const otherListings = activeListings.filter((l) => !myListings.includes(l));
  const netOnline = net().status === 'online';

  const listingCard = (l: MarketListing, mine: boolean): string => {
    const isChip = l.type === 'chip';
    const item = l.item as any;
    const title = esc(marketListingTitle(l));
    const price = Math.max(0, Math.floor(l.price || 0));
    const seller = esc(displayUserLabel(l.seller?.name, l.seller?.tag, l.seller?.accountId));
    let thumb = '';
    if (isChip) {
      const def = getChipSafe(String(item.defId || ''));
      thumb = def ? `<img src="${chipArtUrl(def.id)}" alt="" class="bita-thumb" loading="lazy" decoding="async" onerror="this.remove()">` : '';
    } else {
      const b = BITAS.find((x) => x.id === String(item.bitaId || ''));
      thumb = b ? `<img src="${bitaArtUrl(b.id)}" alt="" class="bita-thumb" loading="lazy" decoding="async" onerror="this.remove()">` : '';
    }
    const actions = mine
      ? `<button class="cta cta-ghost small" data-action="market-cancel" data-id="${esc(l.id)}">${icon('leave', 14)}<span>Снять</span></button>`
      : `<button class="cta cta-primary small" data-action="market-buy" data-id="${esc(l.id)}" ${netOnline ? '' : 'disabled'}>${icon('coins', 14)}<span>Купить</span></button>`;
    return `<div class="list-card market-list-card ${mine ? 'is-highlight' : ''}">
      <div class="list-card-main">
        <strong>${thumb}${title}</strong>
        <div class="muted">${mine ? 'Ваше объявление' : `Продавец: ${seller}`} · цена: <strong>${price} 🪙</strong></div>
      </div>
      <div class="list-card-actions">${actions}</div>
    </div>`;
  };

  const otherHtml = otherListings.length
    ? otherListings.slice(0, 60).map((l) => listingCard(l, false)).join('')
    : `<div class="empty-note">${icon('info', 14)} ${netOnline ? 'Пока нет объявлений от других игроков. Будь первым!' : 'Подключитесь к сети, чтобы увидеть объявления других игроков.'}</div>`;
  const mineHtml = myListings.length
    ? myListings.map((l) => listingCard(l, true)).join('')
    : `<div class="empty-note">${icon('info', 14)} У вас нет активных объявлений.</div>`;

  const chipInvOptions = inventoryChipOptionsHtml();
  const bitaSellOptions = (() => {
    if (!p.ownedBitas.length) return '<option value="">(нет бит)</option>';
    return `<option value="">— выберите биту —</option>` + p.ownedBitas.map((id) => {
      const b = BITAS.find((x) => x.id === id);
      const lv = bitaLevel(p, id);
      const name = b ? `${b.face} ${b.name}` : id;
      const eq = p.equippedBita === id ? ' · экипирована' : '';
      return `<option value="${esc(id)}">${esc(name)} (ур. ${lv}${eq})</option>`;
    }).join('');
  })();

  const tabBtn = (id: MarketTab, label: string, sub: string, badge?: string) => {
    const active = marketTab === id;
    return `<button type="button" class="market-tab ${active ? 'is-active' : ''}" data-action="market-tab" data-tab="${id}" aria-selected="${active ? 'true' : 'false'}">
      <span class="market-tab-label">${label}</span>
      <span class="market-tab-sub">${sub}</span>
      ${badge ? `<span class="market-tab-badge">${esc(badge)}</span>` : ''}
    </button>`;
  };

  const tradeTab = `
    <div class="market-tab-panel market-panel-trade">
      <div class="market-columns">
        <div class="market-col">
          <section class="portal-card market-section-card">
            <div class="card-head-row market-section-head">
              <h2 class="card-title">${icon('plus', 18)}<span>Создать объявление</span></h2>
              <span class="badge-inline">${marketListingType === 'chip' ? 'сотка' : 'бита'}</span>
            </div>
            <p class="muted market-card-lead">Выберите предмет, укажите цену и выставьте лот на продажу другим игрокам.</p>
            <div class="segmented segmented-full market-type-segment" role="group" aria-label="Тип объявления">
              <button type="button" class="seg-btn ${marketListingType === 'chip' ? 'is-active' : ''}" data-action="market-listing-type" data-type="chip">${icon('grid', 14)}<span>Сотка</span></button>
              <button type="button" class="seg-btn ${marketListingType === 'bita' ? 'is-active' : ''}" data-action="market-listing-type" data-type="bita">${icon('sword', 14)}<span>Бита</span></button>
            </div>

            <div class="market-create-form ${marketListingType === 'chip' ? 'is-chip' : 'is-bita'}">
              <div class="market-form-block market-form-chip ${marketListingType === 'chip' ? '' : 'is-hidden'}">
                <label class="auth-field"><span class="auth-label">Сотка из коллекции</span><select id="market-chip-def" class="dom-input">${chipInvOptions}</select></label>
                <div class="gift-chip-line">
                  <label class="auth-field"><span class="auth-label">Количество</span><input id="market-chip-count" class="auth-input" type="number" min="1" max="100" value="1"></label>
                  <label class="auth-field"><span class="auth-label">Цена (🪙)</span><input id="market-chip-price" class="auth-input" type="number" min="1" max="1000000" placeholder="Напр. 50"></label>
                </div>
                <button class="cta cta-primary full" data-action="market-create-chip" ${netOnline ? '' : 'disabled'}>${icon('plus', 14)}<span>Выставить сотку</span></button>
                <p class="muted market-form-note">Сотки резервируются до продажи или отмены объявления.</p>
              </div>
              <div class="market-form-block market-form-bita ${marketListingType === 'bita' ? '' : 'is-hidden'}">
                <label class="auth-field"><span class="auth-label">Бита из инвентаря</span><select id="market-bita-id" class="dom-input">${bitaSellOptions}</select></label>
                <label class="auth-field"><span class="auth-label">Цена (🪙)</span><input id="market-bita-price" class="auth-input" type="number" min="1" max="1000000" placeholder="Напр. 120"></label>
                <button class="cta cta-primary full" data-action="market-create-bita" ${netOnline ? '' : 'disabled'}>${icon('plus', 14)}<span>Выставить биту</span></button>
                <p class="muted market-form-note">Бита (с уровнем) резервируется до продажи или отмены. Экипированная бита будет снята.</p>
              </div>
            </div>
            ${!netOnline ? `<div class="empty-note market-inline-note">${icon('info', 14)} Для торговли нужна онлайн-связь.</div>` : ''}
          </section>

          <section class="portal-card market-section-card">
            <div class="card-head-row market-section-head">
              <h2 class="card-title">${icon('grid', 18)}<span>Мои объявления</span></h2>
              <span class="badge-inline">${myListings.length}</span>
            </div>
            <p class="muted market-card-lead">Ваши активные лоты. Можно снять объявление и вернуть предмет.</p>
            <div class="list-cards market-list-cards">${mineHtml}</div>
          </section>
        </div>

        <div class="market-col">
          <section class="portal-card market-section-card">
            <div class="card-head-row market-section-head">
              <h2 class="card-title">${icon('users', 18)}<span>Объявления игроков</span></h2>
              <div class="market-head-actions">
                <span class="badge-inline">${otherListings.length}</span>
                <button class="cta cta-ghost small" data-action="market-sync" ${netOnline ? '' : 'disabled'}>${icon('refresh', 14)}<span>Обновить</span></button>
              </div>
            </div>
            <p class="muted market-card-lead">${netOnline ? 'Покупайте сотки и биты у других игроков за монеты.' : 'Подключитесь к сети, чтобы увидеть объявления.'}</p>
            <div class="list-cards market-list-cards">${otherHtml}</div>
          </section>
        </div>
      </div>
    </div>`;

  const forgeTab = `
    <div class="market-tab-panel market-panel-forge">
      <div class="market-columns">
        <div class="market-col">
          <section class="portal-card market-section-card">
            <div class="card-head-row market-section-head">
              <h2 class="card-title">${icon('sword', 18)}<span>Мои биты</span></h2>
              <div class="market-head-actions">
                <span class="badge-inline">${points} очк.</span>
                <span class="badge-inline">${p.ownedBitas.length} шт.</span>
              </div>
            </div>
            <p class="muted market-card-lead">Экипируйте биту для матчей и улучшайте её очками кузницы.</p>
            <div class="list-cards market-list-cards">
              ${ownedBitas.length ? ownedBitas.map(({ id, def, level }) => {
                const cost = level >= 5 ? null : upgradeCost(level);
                const canUp = cost != null && points >= cost;
                const label = level >= 5 ? 'Макс. уровень' : `Улучшить до ${level + 1} (−${cost})`;
                return `<div class="list-card market-list-card ${p.equippedBita === id ? 'is-highlight' : ''}">
                  <div class="list-card-main"><strong><img src="${bitaArtUrl(id)}" alt="" class="bita-thumb" loading="lazy" decoding="async" onerror="this.remove()">${def ? esc(def.face + ' ' + def.name) : esc(id)}</strong><div class="muted">Уровень ${level}/5${p.equippedBita === id ? ' · экипирована' : ''}</div></div>
                  <div class="list-card-actions">
                    <button class="cta cta-ghost small" data-action="equip-bita" data-id="${esc(id)}">${p.equippedBita === id ? 'Снять' : 'Экипировать'}</button>
                    <button class="cta ${canUp ? 'cta-secondary' : 'cta-ghost'} small" data-action="upgrade-bita" data-id="${esc(id)}" ${canUp ? '' : 'disabled'}>${icon('bolt', 14)}<span>${esc(label)}</span></button>
                  </div>
                </div>`;
              }).join('') : `<div class="empty-note">${icon('info', 14)} У вас пока нет бит. Создайте первую биту справа.</div>`}
            </div>
          </section>
        </div>
        <div class="market-col">
          <section class="portal-card market-section-card">
            <div class="card-head-row market-section-head">
              <h2 class="card-title">${icon('hammer', 18)}<span>Создать биту</span></h2>
              <span class="badge-inline">за очки кузницы</span>
            </div>
            <p class="muted market-card-lead">Новые биты создаются из очков кузницы (очки получают из дубликатов и прогресса — см. «Мастерская»).</p>
            <div class="list-cards market-list-cards">
              ${options.length ? options.map((o) => `<div class="list-card market-list-card"><div class="list-card-main"><strong><img src="${bitaArtUrl(o.bita.id)}" alt="" class="bita-thumb" loading="lazy" decoding="async" onerror="this.remove()">${o.bita.face} ${esc(o.bita.name)}</strong><div class="muted">Стоимость: ${o.cost} очк. · у вас ${points}</div></div><div class="list-card-actions"><button class="cta ${o.affordable ? 'cta-secondary' : 'cta-ghost'} small" data-action="craft-bita" data-id="${esc(o.bita.id)}" ${o.affordable ? '' : 'disabled'}>${icon('hammer', 14)}<span>Создать</span></button></div></div>`).join('') : `<div class="empty-note">${icon('info', 14)} Все доступные биты уже получены.</div>`}
            </div>
          </section>
        </div>
      </div>
    </div>`;

  const workshopTab = `
    <div class="market-tab-panel market-panel-workshop">
      <div class="market-workshop-note portal-card">
        <div class="market-workshop-note-main">
          <h2 class="card-title">${icon('star', 18)}<span>Ресурсы коллекции</span></h2>
          <p class="muted market-card-lead">Дубликаты можно превратить в <strong>монеты</strong> (быстрая продажа) или в <strong>недостающие фишки серии</strong> (мастерская). Выберите, что важнее сейчас.</p>
        </div>
        <div class="market-workshop-stats">
          <span class="badge-inline">${dupTotal} дубл. в запасе</span>
          <span class="badge-inline">${CHIP_CRAFT_DUP_COST} дубл. = 1 фишка серии</span>
        </div>
      </div>
      <div class="market-columns">
        <div class="market-col">
          <section class="portal-card market-section-card">
            <div class="card-head-row market-section-head">
              <h2 class="card-title">${icon('coins', 18)}<span>Продать дубликаты</span></h2>
              <span class="badge-inline">за монеты</span>
            </div>
            <p class="muted market-card-lead">Быстро обменяйте лишние фишки на монеты в магазине.</p>
            <div class="list-cards market-list-cards">
              ${duplicates.length ? duplicates.map((d) => {
                const price = Math.floor(d.def.value * 0.5);
                return `<div class="list-card market-list-card"><div class="list-card-main"><strong><img src="${chipArtUrl(d.def.id)}" alt="" class="bita-thumb" loading="lazy" decoding="async" onerror="this.remove()">${esc(d.def.face)} ${esc(d.def.name)}</strong><div class="muted">Лишних: ${d.extra} · за 1 шт: ${price} 🪙</div></div><div class="list-card-actions"><button class="cta cta-ghost small" data-action="sell-chip" data-id="${esc(d.def.id)}">${icon('coins', 14)}<span>Продать 1</span></button></div></div>`;
              }).join('') : `<div class="empty-note">${icon('info', 14)} Дубликатов для продажи сейчас нет.</div>`}
            </div>
          </section>
        </div>
        <div class="market-col">
          <section class="portal-card market-section-card">
            <div class="card-head-row market-section-head">
              <h2 class="card-title">${icon('hammer', 18)}<span>Мастерская фишек</span></h2>
              <span class="badge-inline">закрыть серию</span>
            </div>
            <p class="muted market-card-lead">Обменяйте дубликаты на случайную недостающую фишку выбранной серии.</p>
            <div class="list-cards market-list-cards">
              ${chipCrafts.length ? chipCrafts.map((c) => {
                const can = dupTotal >= CHIP_CRAFT_DUP_COST;
                const missing = c.total - c.owned;
                return `<div class="list-card market-list-card">
                  <div class="list-card-main"><strong>${icon('grid', 14)} ${esc(c.series.name)}</strong><div class="muted">Собрано ${c.owned}/${c.total} · не хватает ${missing}</div></div>
                  <div class="list-card-actions"><button class="cta ${can ? 'cta-secondary' : 'cta-ghost'} small" data-action="craft-missing-chip" data-id="${esc(c.series.id)}" ${can ? '' : 'disabled'}>${icon('hammer', 14)}<span>Создать (−${CHIP_CRAFT_DUP_COST})</span></button></div>
                </div>`;
              }).join('') : `<div class="empty-note">${icon('award', 14)} Коллекция полная — все фишки уже есть.</div>`}
            </div>
          </section>
        </div>
      </div>
    </div>`;

  const packsTab = `
    <div class="market-tab-panel market-panel-packs">
      <section class="portal-card market-section-card">
        <div class="card-head-row market-section-head">
          <h2 class="card-title">${icon('gift', 18)}<span>Паки фишек</span></h2>
          <span class="badge-inline">скоро</span>
        </div>
        <p class="muted market-card-lead">Покупка паков появится позже. Сейчас доступны торговая площадка, кузница и мастерская.</p>
        <div class="list-cards market-list-cards">
          ${DEFAULT_PACKS.map((pack) => `<div class="list-card market-list-card"><div class="list-card-main"><strong>${esc(pack.emoji)} ${esc(pack.title)}</strong><div class="muted">${pack.chips} фишек · ${pack.stars} ⭐</div></div><div class="list-card-actions"><button class="cta cta-ghost small" data-action="buy-pack" data-id="${esc(pack.id)}">${icon('plus', 14)}<span>Купить</span></button></div></div>`).join('')}
        </div>
      </section>
    </div>`;

  const activePanel = marketTab === 'trade' ? tradeTab : marketTab === 'forge' ? forgeTab : marketTab === 'workshop' ? workshopTab : packsTab;

  host.innerHTML = `
    <div class="page-head page-head-simple">
      <div>
        <p class="eyebrow">Магазин</p>
        <h1 class="page-title">${icon('market', 30)}<span>Магазин</span></h1>
        <p class="page-lead">Торгуй с игроками, улучшай биты и управляй ресурсами коллекции — всё в одном месте, по разделам.</p>
      </div>
      <div class="page-actions">
        <button class="cta cta-secondary" data-action="go-view" data-view="collection">${icon('collection', 16)}<span>Альбом</span></button>
        <button class="cta cta-primary" data-action="go-view" data-view="lobby">${icon('play', 16)}<span>Играть</span></button>
      </div>
    </div>

    <div class="market-page market-page-v2">
      <section class="portal-card market-summary-card has-window-bg" style="--window-bg-image: url('/assets/portal/market-banner.webp'); --window-bg-opacity: 0.14; --window-bg-overlay: linear-gradient(180deg, rgba(12,12,11,.80), rgba(12,12,11,.92));">
        <div class="market-summary-grid market-summary-grid-v2">
          <div class="market-summary-item is-balance"><span class="stat-label">Баланс</span><strong>${p.balance} 🪙</strong></div>
          <div class="market-summary-item"><span class="stat-label">Очки кузницы</span><strong>${points}</strong></div>
          <div class="market-summary-item"><span class="stat-label">Дубликаты</span><strong>${dupTotal}</strong></div>
          <div class="market-summary-item"><span class="stat-label">Мои лоты</span><strong>${myListings.length}</strong></div>
        </div>
      </section>

      <nav class="market-tabs" role="tablist" aria-label="Разделы магазина">
        ${tabBtn('trade', 'Площадка', 'Торговля с игроками', myListings.length || otherListings.length ? String(otherListings.length) : '')}
        ${tabBtn('forge', 'Кузница', 'Биты и улучшения', String(p.ownedBitas.length))}
        ${tabBtn('workshop', 'Мастерская', 'Дубликаты и фишки', dupTotal ? String(dupTotal) : '')}
        ${tabBtn('packs', 'Паки', 'Скоро', '')}
      </nav>

      <div class="market-tab-content">
        ${activePanel}
      </div>
    </div>
  `;
}

/* ───────────────── Marketplace (chips/bitas) state ───────────────── */
let marketListings: MarketListing[] = [];
const processedMarketSellerCredits = new Set<string>();
const processedMarketBought = new Set<string>();
let marketSyncInFlight = false;

/* ───────────────── Leaderboard ───────────────── */

let globalLb: Array<{ name: string; chips: number; wins: number; id?: string }> = [];
let globalLbLoaded = false;
let leaderboardTab: 'all' | 'friends' = 'all';
let friendsPill: 'all' | 'online' | 'requests' | 'trades' = 'all';
let friendsSearch = '';
let social: FriendsSnapshot | null = null;
let myAccountId: string | null = null;
const seenFriendRoomIds = new Set<string>();

type MarketTab = 'trade' | 'forge' | 'workshop' | 'packs';
let marketTab: MarketTab = 'trade';
let marketListingType: 'chip' | 'bita' = 'chip';

type ProfileTab = 'overview' | 'social' | 'messages' | 'account';
let profileTab: ProfileTab = 'overview';

async function loadGlobalLeaderboard(): Promise<void> {
  try {
    const res = await net().fetchLeaderboard();
    if (res && Array.isArray(res.entries)) {
      globalLb = res.entries.map((e) => ({ name: e.name, chips: e.chips, wins: e.wins, id: e.id }));
      globalLbLoaded = true;
    }
  } catch { /* ignore */ }
}


/* ───────────────── Account tag (stable public ID) ───────────────── */

function sha1Hex(msg: string): string {
  // Minimal sync SHA-1 for short strings (accountId -> public tag). Matches server crypto.createHash('sha1').
  function rotl(n: number, s: number) { return (n << s) | (n >>> (32 - s)); }
  function toHex(n: number) { return ('00000000' + (n >>> 0).toString(16)).slice(-8); }
  const bytes: number[] = [];
  for (let i = 0; i < msg.length; i++) {
    const c = msg.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) { bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f)); }
    else if (c < 0xd800 || c >= 0xe000) { bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f)); }
    else { i++; const cp = 0x10000 + (((c & 0x3ff) << 10) | (msg.charCodeAt(i) & 0x3ff)); bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)); }
  }
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push((bitLen / Math.pow(2, i * 8)) & 0xff);
  let h0=0x67452301,h1=0xEFCDAB89,h2=0x98BADCFE,h3=0x10325476,h4=0xC3D2E1F0;
  const w = new Array(80);
  for (let i = 0; i < bytes.length; i += 64) {
    for (let j = 0; j < 16; j++) w[j] = (bytes[i+j*4]<<24)|(bytes[i+j*4+1]<<16)|(bytes[i+j*4+2]<<8)|bytes[i+j*4+3];
    for (let j = 16; j < 80; j++) w[j] = rotl(w[j-3]^w[j-8]^w[j-14]^w[j-16], 1);
    let a=h0,b=h1,c=h2,d=h3,e=h4;
    for (let j = 0; j < 80; j++) {
      let f=0,k=0;
      if (j<20){f=(b&c)|(~b&d);k=0x5A827999;} else if(j<40){f=b^c^d;k=0x6ED9EBA1;} else if(j<60){f=(b&c)|(b&d)|(c&d);k=0x8F1BBCDC;} else {f=b^c^d;k=0xCA62C1D6;}
      const temp=(rotl(a,5)+f+e+k+w[j])|0; e=d; d=c; c=rotl(b,30); b=a; a=temp;
    }
    h0=(h0+a)|0; h1=(h1+b)|0; h2=(h2+c)|0; h3=(h3+d)|0; h4=(h4+e)|0;
  }
  return toHex(h0)+toHex(h1)+toHex(h2)+toHex(h3)+toHex(h4);
}
function accountTag(accountId?: string | null): string {
  const id = String(accountId || '').trim();
  if (!id) return '';
  try { return sha1Hex(id).slice(0, 8).toUpperCase(); } catch { return ''; }
}
function formatAccountTag(tag?: string | null, accountId?: string | null): string {
  const t = String(tag || '').trim() || accountTag(accountId);
  return t ? `#${t.toUpperCase()}` : '';
}
function displayUserLabel(name?: string | null, tag?: string | null, accountId?: string | null): string {
  const n = String(name || 'Игрок').trim() || 'Игрок';
  const t = formatAccountTag(tag, accountId);
  return t ? `${n} ${t}` : n;
}


/* ───────────────── Social (friends/requests/presence/gifts/trades) ───────────────── */

const processedGiftClaims = new Set<string>();
const processedTradeApplies = new Set<string>();
const processedGiftRefunds = new Set<string>();

function allFriendNamesLower(): Set<string> {
  const set = new Set<string>();
  const p = session.profile;
  for (const f of listFriends(p)) {
    const n = normalizeFriendName(f.name).toLowerCase();
    if (n) set.add(n);
  }
  if (social?.friends) {
    for (const f of social.friends) {
      const n = normalizeFriendName(f.name).toLowerCase();
      if (n) set.add(n);
    }
  }
  const me = normalizeFriendName(p.name || '').toLowerCase();
  if (me) set.delete(me);
  return set;
}

function friendOpenRooms(): Array<{ id: string; name: string; hostName: string; locked: boolean; players: number; maxPlayers: number; stake: number }> {
  try {
    const st = getOnlineState();
    const names = allFriendNamesLower();
    if (!names.size) return [];
    const meName = normalizeFriendName(session.profile.name || '').toLowerCase();
    return (st.rooms || [])
      .filter((r) => r && r.status === 'waiting')
      .filter((r) => {
        const host = normalizeFriendName(r.hostName || '').toLowerCase();
        return !!host && host !== meName && names.has(host);
      })
      .map((r) => ({ id: r.id, name: r.name, hostName: r.hostName, locked: !!r.locked, players: r.players, maxPlayers: r.maxPlayers, stake: r.stake }));
  } catch {
    return [];
  }
}

function renderNotificationsUI(): void {
  if (typeof document === 'undefined') return;
  const badge = document.getElementById('notif-badge') as HTMLElement | null;
  const list = document.getElementById('notif-list') as HTMLElement | null;
  const btn = document.getElementById('notif-toggle') as HTMLElement | null;
  if (!badge || !list) return;

  const incomingReqs = social?.incoming || [];
  const incomingTrades = social?.tradesIncoming || [];
  const incomingGifts = (((social as any)?.giftsIncoming || []) as any[]).filter((g) => g && g.status === 'pending');
  const friendRooms = friendOpenRooms();
  const dmUnreadThreads = (() => { try { return getDmUnreadThreads(); } catch { return []; } })();
  const dmUnreadTotal = dmUnreadThreads.reduce((sum, t) => sum + Math.max(0, t.count || 0), 0);

  const total = incomingReqs.length + incomingTrades.length + incomingGifts.length + friendRooms.length + dmUnreadTotal;
  if (total > 0) {
    badge.hidden = false;
    badge.textContent = total > 99 ? '99+' : String(total);
    btn?.classList.add('has-unread');
  } else {
    badge.hidden = true;
    badge.textContent = '0';
    btn?.classList.remove('has-unread');
  }

  const items: string[] = [];
  for (const r of incomingReqs.slice(0, 8)) {
    items.push(`<button class="notif-item" type="button" data-action="notif-open-friends-requests" data-request-id="${esc(r.id)}">
      <span class="notif-item-tag">Заявка в друзья</span>
      <span class="notif-item-title">${esc(r.from.name)} хочет добавить вас в друзья</span>
      <span class="notif-item-sub">Открыть «Друзья → Заявки», чтобы принять или отклонить</span>
    </button>`);
  }
  for (const g of incomingGifts.slice(0, 8)) {
    items.push(`<button class="notif-item" type="button" data-action="notif-open-friends-trades" data-gift-id="${esc(g.id)}">
      <span class="notif-item-tag">Подарок</span>
      <span class="notif-item-title">${esc(g.from.name)} отправил подарок</span>
      <span class="notif-item-sub">Открыть «Друзья → Обмены», чтобы забрать или отклонить</span>
    </button>`);
  }
  for (const t of incomingTrades.slice(0, 8)) {
    items.push(`<button class="notif-item" type="button" data-action="notif-open-friends-trades" data-trade-id="${esc(t.id)}">
      <span class="notif-item-tag">Обмен</span>
      <span class="notif-item-title">${esc(t.from.name)} предложил обмен</span>
      <span class="notif-item-sub">Открыть «Друзья → Обмены», чтобы принять или отклонить</span>
    </button>`);
  }
  for (const r of friendRooms.slice(0, 8)) {
    items.push(`<button class="notif-item" type="button" data-action="notif-open-friend-room" data-room-id="${esc(r.id)}">
      <span class="notif-item-tag">Стол друга</span>
      <span class="notif-item-title">${esc(r.hostName)} создал стол «${esc(r.name)}»</span>
      <span class="notif-item-sub">${r.players}/${r.maxPlayers} · ставка ${r.stake} 🪙 ${r.locked ? '· 🔒 пароль' : '· открыт'} — перейти к столам</span>
    </button>`);
  }
  for (const t of dmUnreadThreads.slice(0, 8)) {
    const who = displayUserLabel(t.peer.name, (t.peer as any).tag, t.peer.accountId);
    const lastText = (t.last?.text || '').trim();
    const preview = lastText.length > 70 ? `${lastText.slice(0, 70)}…` : lastText;
    items.push(`<button class="notif-item" type="button" data-action="notif-open-dm" data-account-id="${esc(t.peer.accountId)}" data-name="${esc(t.peer.name || '')}" data-tag="${esc(String((t.peer as any).tag || '').replace(/^#/, ''))}">
      <span class="notif-item-tag">Личное сообщение${t.count > 1 ? ` · ${t.count}` : ''}</span>
      <span class="notif-item-title">${esc(who)}</span>
      <span class="notif-item-sub">${esc(preview || 'Открыть диалог в «Друзья»')}</span>
    </button>`);
  }

  if (!items.length) {
    list.innerHTML = `<div class="notif-empty muted">Нет новых уведомлений</div>`;
  } else {
    list.innerHTML = items.join('');
  }

  const friendsBadgeCount = incomingReqs.length + incomingTrades.length + incomingGifts.length + dmUnreadTotal;
  for (const id of ['friends-nav-badge', 'friends-nav-badge-bottom']) {
    const el = document.getElementById(id) as HTMLElement | null;
    if (!el) continue;
    if (friendsBadgeCount > 0) {
      el.hidden = false;
      el.textContent = friendsBadgeCount > 99 ? '99+' : String(friendsBadgeCount);
    } else {
      el.hidden = true;
      el.textContent = '0';
    }
  }
}

function meAccountIds(): string[] {
  const ids = new Set<string>();
  try {
    const serverId = net().accountId || null;
    if (serverId) {
      myAccountId = serverId;
      ids.add(String(serverId));
    } else if (myAccountId) {
      ids.add(String(myAccountId));
    }
    const cid = (net() as any)?.clientId;
    if (cid) ids.add(`web:${String(cid)}`);
  } catch { /* ignore */ }
  return [...ids];
}
function meAccountId(): string | null {
  const ids = meAccountIds();
  return ids[0] || null;
}
function isMeAccount(accountId?: string | null): boolean {
  if (!accountId) return false;
  const a = String(accountId);
  return meAccountIds().includes(a);
}
function serverFriendByAccount(accountId?: string | null): FriendUser | null {
  if (!accountId || !social) return null;
  return (social.friends || []).find((f) => f.accountId === accountId) || null;
}
function incomingReqByAccount(accountId?: string | null): FriendRequest | null {
  if (!accountId || !social) return null;
  return (social.incoming || []).find((r) => r.from.accountId === accountId) || null;
}
function outgoingReqByAccount(accountId?: string | null): FriendRequest | null {
  if (!accountId || !social) return null;
  return (social.outgoing || []).find((r) => r.to.accountId === accountId) || null;
}

function ensureLocalFriendLink(name: string, accountId?: string, status?: 'local' | 'friend' | 'outgoing' | 'incoming', requestId?: string): void {
  const n = normalizeFriendName(name);
  if (!n) return;
  if (!session.profile.friends) session.profile.friends = [];
  const lower = n.toLowerCase();
  let f = session.profile.friends.find((x) => normalizeFriendName(x.name).toLowerCase() === lower || (accountId && x.accountId === accountId));
  if (!f) {
    f = { name: n, addedAt: Date.now(), status: 'local' };
    session.profile.friends.unshift(f);
  }
  f.name = n;
  if (accountId) f.accountId = accountId;
  if (status) f.status = status;
  if (requestId) f.requestId = requestId;
}

function mergeServerFriendsToLocal(): void {
  if (!social) return;
  for (const f of social.friends || []) {
    ensureLocalFriendLink(f.name, f.accountId, 'friend');
  }
  for (const r of social.incoming || []) {
    ensureLocalFriendLink(r.from.name, r.from.accountId, 'incoming', r.id);
  }
  for (const r of social.outgoing || []) {
    ensureLocalFriendLink(r.to.name, r.to.accountId, 'outgoing', r.id);
  }
  try { session.save(); } catch { /* ignore */ }
}

function applyGiftPayload(payload: GiftPayload | undefined, dir: 'receive' | 'refund'): void {
  if (!payload) return;
  const coins = Math.max(0, Math.floor(payload.coins || 0));
  if (coins > 0) addChips(session.profile, coins);
  for (const it of payload.chips || []) {
    const count = Math.max(0, Math.floor(it.count || 0));
    if (!it.defId || count <= 0) continue;
    try {
      if (dir === 'receive') addChip(session.profile, it.defId, count);
      else addChip(session.profile, it.defId, count); // refund gives items back
    } catch { /* unknown chip id */ }
  }
}

function deductGiftPayload(payload: GiftPayload | undefined): { ok: boolean; reason?: string } {
  if (!payload) return { ok: false, reason: 'empty' };
  const coins = Math.max(0, Math.floor(payload.coins || 0));
  if (coins > 0 && !canAfford(session.profile, coins)) return { ok: false, reason: 'coins' };
  for (const it of payload.chips || []) {
    const count = Math.max(0, Math.floor(it.count || 0));
    if (!it.defId || count <= 0) continue;
    const have = session.profile.inventory[it.defId] || 0;
    if (have < count) return { ok: false, reason: 'chips' };
  }
  if (coins > 0) spendChips(session.profile, coins);
  for (const it of payload.chips || []) {
    const count = Math.max(0, Math.floor(it.count || 0));
    if (!it.defId || count <= 0) continue;
    removeChip(session.profile, it.defId, count);
  }
  return { ok: true };
}

function applyTradeForMe(trade: TradeItem): void {
  const me = meAccountId();
  if (!me) return;
  if (processedTradeApplies.has(trade.id)) return;
  processedTradeApplies.add(trade.id);
  const p = trade.payload || {};
  const giveCoins = Math.max(0, Math.floor(p.giveCoins || 0));
  const wantCoins = Math.max(0, Math.floor(p.wantCoins || 0));
  const giveChips = p.giveChips || [];
  const wantChips = p.wantChips || [];
  if (trade.from.accountId === me) {
    // I proposed: I gave give*, I receive want*
    if (wantCoins > 0) addChips(session.profile, wantCoins);
    for (const it of wantChips) { try { addChip(session.profile, it.defId, Math.max(0, Math.floor(it.count || 0))); } catch {} }
  } else if (trade.to.accountId === me) {
    // I accepted: I gave want*, I receive give*
    if (giveCoins > 0) addChips(session.profile, giveCoins);
    for (const it of giveChips) { try { addChip(session.profile, it.defId, Math.max(0, Math.floor(it.count || 0))); } catch {} }
  }
}

function onSocialState(ev: FriendsSnapshot): void {
  // Infer current accountId from snapshot (server perspective) when not yet known.
  try {
    const serverId = net().accountId || null;
    if (serverId) {
      myAccountId = serverId;
    } else if (!myAccountId) {
      const evAny = ev as any;
      const inferred =
        evAny.outgoing?.[0]?.from?.accountId ||
        evAny.incoming?.[0]?.to?.accountId ||
        evAny.tradesOutgoing?.[0]?.from?.accountId ||
        evAny.tradesIncoming?.[0]?.to?.accountId ||
        evAny.giftsOutgoing?.[0]?.from?.accountId ||
        evAny.giftsIncoming?.[0]?.to?.accountId ||
        null;
      if (inferred) {
        myAccountId = String(inferred);
      } else {
        // Last resort: match candidate ids against gift endpoints.
        const cid = (net() as any)?.clientId;
        const candidates = [cid ? `web:${String(cid)}` : null].filter(Boolean) as string[];
        const giftsAll = Array.isArray(evAny.gifts) ? evAny.gifts : [...(evAny.giftsIncoming || []), ...(evAny.giftsOutgoing || [])];
        for (const c of candidates) {
          if (giftsAll.some((g: any) => g?.from?.accountId === c || g?.to?.accountId === c)) {
            myAccountId = c;
            break;
          }
        }
      }
    }
  } catch { /* ignore */ }
  const evAny = ev as any;
  const giftsIncoming = evAny.giftsIncoming || [];
  const giftsOutgoing = evAny.giftsOutgoing || [];
  const giftsCompat = evAny.gifts || [...giftsIncoming, ...giftsOutgoing];
  social = {
    friends: ev.friends || [],
    incoming: ev.incoming || [],
    outgoing: ev.outgoing || [],
    online: ev.online || [],
    gifts: giftsCompat,
    giftsIncoming,
    giftsOutgoing,
    tradesIncoming: ev.tradesIncoming || [],
    tradesOutgoing: ev.tradesOutgoing || [],
  } as FriendsSnapshot;
  mergeServerFriendsToLocal();
  renderFriends();
  renderLeaderboard();
  renderNotificationsUI();
}

function initSocialListeners(): void {
  net().on('ready', (ev) => {
    myAccountId = ev.accountId;
    try { void net().friendsSync(); } catch {}
    try { void syncMarket({ silent: true }); } catch {}
  });
  net().on('friends:state', (ev) => { onSocialState(ev as unknown as FriendsSnapshot); });
  net().on('market:state', (ev) => {
    const anyEv = ev as any;
    marketListings = Array.isArray(anyEv.listings) ? (anyEv.listings as MarketListing[]) : [];
    if (Array.isArray(anyEv.mySold)) void processMarketSellerCredits(anyEv.mySold as MarketListing[], { silent: true });
    renderMarket();
  });
  net().on('market:event', (ev) => {
    const anyEv = ev as any;
    const kind = anyEv.kind as string;
    const listing = anyEv.listing as MarketListing | undefined;
    if (!listing) return;
    if (kind === 'sold' && isMeAccount(listing.seller?.accountId)) {
      void processMarketSellerCredits([listing], { silent: false });
    } else if (kind === 'bought' && isMeAccount(listing.buyer?.accountId)) {
      if (!processedMarketBought.has(listing.id)) {
        processedMarketBought.add(listing.id);
        // item is typically granted on successful buy action response; this is a fallback/notification
        showToast(`Покупка на площадке оформлена: ${marketListingTitle(listing)}`, 'ok');
      }
    } else if (kind === 'cancelled' && isMeAccount(listing.seller?.accountId)) {
      // refund handled by caller on explicit cancel; ignore to avoid double refunds
    }
    void syncMarket({ silent: true });
  });
  net().on('presence:update', (ev) => {
    if (!social) { try { void net().friendsSync(); } catch {} return; }
    const set = new Set(social.online || []);
    for (const id of ev.online || []) set.add(id);
    for (const id of ev.offline || []) set.delete(id);
    social.online = [...set];
    // update friend online flags
    social.friends = (social.friends || []).map((f) => ({ ...f, online: set.has(f.accountId) }));
    renderFriends();
    renderNotificationsUI();
  });
  net().on('friends:event', (ev) => {
    try { void net().friendsSync(); } catch {}
    if (ev.kind === 'request' && ev.request?.from?.name) showToast(`Заявка в друзья: ${ev.request.from.name}`, 'info');
    if (ev.kind === 'accepted' && ev.friend?.name) showToast(`Теперь вы друзья: ${ev.friend.name}`, 'ok');
    if (ev.kind === 'declined') showToast('Заявка в друзья отклонена', 'info');
    if (ev.kind === 'removed') showToast('Друг удалён', 'info');
    renderNotificationsUI();
  });
  net().on('rooms', (ev) => {
    const names = allFriendNamesLower();
    const meName = normalizeFriendName(session.profile.name || '').toLowerCase();
    const rooms = (ev as any).rooms || [];
    for (const r of rooms) {
      if (!r || r.status !== 'waiting') continue;
      const host = normalizeFriendName(r.hostName || '').toLowerCase();
      if (!host || host === meName || !names.has(host)) continue;
      if (seenFriendRoomIds.has(r.id)) continue;
      seenFriendRoomIds.add(r.id);
      showToast(`Друг ${r.hostName} создал стол «${r.name}»`, 'info');
    }
    renderNotificationsUI();
  });
  net().on('gift:event', (ev) => {
    const g = ev.gift;
    if (!g) return;
    if (ev.kind === 'incoming' && isMeAccount(g.to.accountId)) {
      showToast(`Подарок от ${g.from.name}`, 'ok');
    }
    if (ev.kind === 'claimed') {
      if (isMeAccount(g.to.accountId) && !processedGiftClaims.has(g.id)) {
        processedGiftClaims.add(g.id);
        applyGiftPayload(g.payload, 'receive');
        session.save();
        showToast('Подарок получен', 'ok');
      } else if (isMeAccount(g.from.accountId)) {
        showToast(`${g.to.name} принял подарок`, 'ok');
      }
    }
    if (ev.kind === 'declined') {
      if (isMeAccount(g.from.accountId) && !processedGiftRefunds.has(g.id)) {
        processedGiftRefunds.add(g.id);
        applyGiftPayload(g.payload, 'refund');
        session.save();
        showToast(`${g.to.name} отклонил подарок (возврат)`, 'info');
      } else if (isMeAccount(g.to.accountId)) {
        showToast('Подарок отклонён', 'info');
      }
    }
    if (ev.kind === 'sent' && isMeAccount(g.from.accountId)) {
      // sender already deducted optimistically on send action in UI flow? we'll deduct on successful send
    }
    try { void net().friendsSync(); } catch {}
    saveAndRefresh();
    renderNotificationsUI();
  });
  net().on('trade:event', (ev) => {
    const t = ev.trade;
    if (!t) return;
    if (ev.kind === 'incoming' && isMeAccount(t.to.accountId)) showToast(`Предложение обмена от ${t.from.name}`, 'info');
    if (ev.kind === 'accepted') {
      applyTradeForMe(t);
      session.save();
      showToast('Обмен завершён', 'ok');
    }
    if (ev.kind === 'declined') {
      // refund proposer (from) their offered items
      if (isMeAccount(t.from.accountId) && !processedGiftRefunds.has(`trade:${t.id}`)) {
        processedGiftRefunds.add(`trade:${t.id}`);
        const p = t.payload || {};
        if ((p.giveCoins || 0) > 0) addChips(session.profile, Math.floor(p.giveCoins || 0));
        for (const it of p.giveChips || []) { try { addChip(session.profile, it.defId, Math.max(0, Math.floor(it.count || 0))); } catch {} }
        session.save();
        showToast('Обмен отклонён (возврат)', 'info');
      } else if (isMeAccount(t.to.accountId)) {
        // refund recipient's reserved want-items? we reserve on accept attempt, not on incoming; so no refund needed
        showToast('Обмен отклонён', 'info');
      }
    }
    if (ev.kind === 'cancelled') {
      if (isMeAccount(t.from.accountId) && !processedGiftRefunds.has(`trade:${t.id}`)) {
        processedGiftRefunds.add(`trade:${t.id}`);
        const p = t.payload || {};
        if ((p.giveCoins || 0) > 0) addChips(session.profile, Math.floor(p.giveCoins || 0));
        for (const it of p.giveChips || []) { try { addChip(session.profile, it.defId, Math.max(0, Math.floor(it.count || 0))); } catch {} }
        session.save();
      }
      showToast('Обмен отменён', 'info');
    }
    try { void net().friendsSync(); } catch {}
    saveAndRefresh();
    renderNotificationsUI();
  });
}


function renderLeaderboard(): void {
  const host = $('page-leaderboard');
  if (!host) return;
  recordLeaderboard(session.profile);
  const p = session.profile;
  const local = [...p.leaderboard].sort((a, b) => b.chips - a.chips).slice(0, 10);
  const friends = listFriends(p);
  const st = seasonRewardStatus(p);
  const myNameNorm = normalizeFriendName(p.name || 'Игрок').toLowerCase();
  const meId = meAccountId();

  const friendNameBtn = (name: string, accountId?: string) => {
    const n = normalizeFriendName(name);
    if (!n) return '';
    const isMe = n.toLowerCase() === myNameNorm || (!!accountId && accountId === meId);
    if (isMe) return `<span class="muted">Вы</span>`;
    const accAttr = accountId ? ` data-account-id="${esc(accountId)}"` : '';
    if (accountId && serverFriendByAccount(accountId)) {
      return `<span class="badge-inline">Друг</span><button class="cta cta-ghost small" data-action="friend-remove-server"${accAttr} data-name="${esc(n)}">Убрать</button>`;
    }
    const outReq = accountId ? outgoingReqByAccount(accountId) : null;
    const inReq = accountId ? incomingReqByAccount(accountId) : null;
    if (outReq) return `<span class="badge-inline">Заявка</span><button class="cta cta-ghost small" data-action="friend-request-cancel" data-request-id="${esc(outReq.id)}">Отменить</button>`;
    if (inReq) return `<button class="cta cta-primary small" data-action="friend-request-accept" data-request-id="${esc(inReq.id)}">Принять</button>`;
    if (accountId && net().status === 'online') {
      return `<button class="cta cta-secondary small" data-action="friend-request-send"${accAttr} data-name="${esc(n)}">В друзья</button>`;
    }
    if (isFriend(p, n)) return `<span class="badge-inline">Друг</span><button class="cta cta-ghost small" data-action="friend-remove" data-name="${esc(n)}">Убрать</button>`;
    return `<button class="cta cta-secondary small" data-action="friend-add" data-name="${esc(n)}">В друзья</button>`;
  };

  const renderLocalRows = () => local.length ? local.map((r, i) => {
    const rank = i + 1;
    const medal = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : `#${rank}`;
    const name = r.name || 'Игрок';
    return `<div class="lb-row lb-row-board ${rank <= 3 ? 'is-top' : ''}">
      <span class="lb-rank">${medal}</span>
      <button type="button" class="lb-name player-name-btn" data-action="player-menu-open" data-name="${esc(name)}">${esc(name)}</button>
      <span class="lb-meta">локальный рекорд</span>
      <strong>${r.chips} уник.</strong>
      <div class="lb-actions">${friendNameBtn(name)}</div>
    </div>`;
  }).join('') : `<div class="empty-note">${icon('info', 14)} Пока пусто. Сыграй первый матч во дворе.</div>`;

  const renderGlobalRows = () => (globalLbLoaded && globalLb.length) ? globalLb.slice(0, 20).map((r, i) => {
    const rank = i + 1;
    const medal = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : `#${rank}`;
    const name = r.name || 'Игрок';
    const acc = r.id ? ` data-account-id="${esc(r.id)}"` : '';
    return `<div class="lb-row lb-row-board ${rank <= 3 ? 'is-top' : ''}">
      <span class="lb-rank">${medal}</span>
      <button type="button" class="lb-name player-name-btn" data-action="player-menu-open"${acc} data-name="${esc(name)}">${esc(name)}</button>
      <span class="lb-meta">${r.wins} побед</span>
      <strong>${r.chips} уник.</strong>
      <div class="lb-actions">${friendNameBtn(name, r.id)}</div>
    </div>`;
  }).join('') : `<div class="empty-note">${icon('info', 14)} Глобальный рейтинг недоступен или пока пуст.</div>`;

  const friendSet = new Set(friends.map((f) => normalizeFriendName(f.name).toLowerCase()));
  const localFriendRows = local.filter((r) => friendSet.has(normalizeFriendName(r.name || '').toLowerCase()));
  const globalFriendRows = globalLb.filter((r) => friendSet.has(normalizeFriendName(r.name || '').toLowerCase()));

  const claimLabel = st.canClaim ? `Забрать ${st.tier?.reward} 🪙` : (st.claimedTier ? 'Награда получена' : 'Недоступно');
  const yourPos = st.rank > 0 ? `#${st.rank}` : '—';
  const matchesNote = st.matchesOk ? 'условие выполнено' : `нужно ещё ${Math.max(0, SEASON_TOP_MIN_MATCHES - (p.stats.gamesPlayed || 0))} матч(ей)`;

  host.innerHTML = `
    <div class="page-head page-head-simple">
      <div>
        <p class="eyebrow">Соревнование</p>
        <h1 class="page-title">${icon('leaderboard', 30)}<span>Рейтинг</span></h1>
        <p class="page-lead">Сезон: ${esc(st.label)} · до конца ${st.daysLeft} дн.</p>
      </div>
      <div class="page-actions">
        <button class="cta cta-secondary" data-action="refresh-global-lb">${icon('refresh', 16)}<span>Обновить</span></button>
        <button class="cta cta-primary" data-action="go-view" data-view="lobby">${icon('play', 16)}<span>Играть</span></button>
      </div>
    </div>

    <section class="leaders-prizes panel-soft portal-card has-window-bg" aria-label="Награды сезона" style="--window-bg-image: url('/assets/portal/lobby-banner.webp'); --window-bg-opacity: 0.12; --window-bg-overlay: linear-gradient(180deg, rgba(12,12,11,.82), rgba(12,12,11,.92));">
      <div class="leaders-prizes-grid">
        ${SEASON_TOP_TIERS.map((t) => `<div class="leaders-prize"><span class="prize-badge">${t.label}</span><span class="prize-reward">${t.reward} 🪙</span></div>`).join('')}
        <div class="leaders-prize"><span class="prize-badge">Условие</span><span class="prize-reward small">От ${SEASON_TOP_MIN_MATCHES} матчей (локальный рейтинг)</span></div>
      </div>
      <div class="leaders-prize-claim">
        <div class="muted">Твоя позиция в локальном топе: <strong>${yourPos}</strong> · ${esc(matchesNote)}</div>
        <button class="cta ${st.canClaim ? 'cta-primary' : 'cta-ghost'}" data-action="claim-season-top-reward" ${st.canClaim ? '' : 'disabled'}>${icon('gift', 16)}<span>${esc(claimLabel)}</span></button>
      </div>
    </section>

    <div class="tabs lb-tabs" role="tablist" aria-label="Рейтинг">
      <button role="tab" aria-selected="${leaderboardTab === 'all' ? 'true' : 'false'}" class="tab ${leaderboardTab === 'all' ? 'on' : ''}" data-action="lb-tab" data-tab="all">Все</button>
      <button role="tab" aria-selected="${leaderboardTab === 'friends' ? 'true' : 'false'}" class="tab ${leaderboardTab === 'friends' ? 'on' : ''}" data-action="lb-tab" data-tab="friends">Друзья (${friends.length})</button>
    </div>

    ${leaderboardTab === 'friends' ? `
      <div class="leaderboard-page leaderboard-page-friends">
        <section class="portal-card leaderboard-board-card">
          <h2 class="card-title">${icon('users', 18)}<span>Друзья</span></h2>
          <div class="friend-add-row">
            <input id="friend-name-input" class="auth-input" type="text" maxlength="24" placeholder="Ник игрока">
            <button class="cta cta-secondary" data-action="friend-add-input">${icon('plus', 14)}<span>Добавить</span></button>
          </div>
          ${friends.length ? `<div class="list-cards friends-list" style="margin-top:12px">
            ${friends.map((f) => `<div class="list-card friend-card"><div class="list-card-main"><strong><button type="button" class="player-name-btn" data-action="player-menu-open" data-name="${esc(f.name)}">${esc(f.name)}</button></strong><div class="muted">в друзьях</div></div><div class="list-card-actions"><button class="cta cta-ghost small" data-action="friend-remove" data-name="${esc(f.name)}">Убрать</button></div></div>`).join('')}
          </div>` : `<div class="empty-note" style="margin-top:12px">${icon('info', 14)} У тебя пока нет друзей. Добавь игрока из рейтинга или по нику.</div>`}
        </section>

        <div class="leaderboard-side-grid">
          <section class="portal-card">
            <h2 class="card-title">${icon('trophy', 18)}<span>Друзья в локальном топе</span></h2>
            <div class="leaderboard-list leaderboard-list-board">
              ${localFriendRows.length ? localFriendRows.map((r) => {
                const rank = local.findIndex((x) => x === r) + 1;
                const medal = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : `#${rank}`;
                const name = r.name || 'Игрок';
                return `<div class="lb-row lb-row-board ${rank <= 3 ? 'is-top' : ''}"><span class="lb-rank">${medal}</span><button type="button" class="lb-name player-name-btn" data-action="player-menu-open" data-name="${esc(name)}">${esc(name)}</button><span class="lb-meta">локальный рекорд</span><strong>${r.chips} уник.</strong></div>`;
              }).join('') : `<div class="empty-note">${icon('info', 14)} Друзей в локальном топе пока нет.</div>`}
            </div>
          </section>
          <section class="portal-card">
            <h2 class="card-title">${icon('globe', 18)}<span>Друзья в глобальном рейтинге</span></h2>
            <div class="leaderboard-list leaderboard-list-board">
              ${globalFriendRows.length ? globalFriendRows.map((r) => {
                const rank = globalLb.findIndex((x) => x === r) + 1;
                const medal = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : `#${rank}`;
                const name = r.name || 'Игрок';
                const acc = r.id ? ` data-account-id="${esc(r.id)}"` : '';
                return `<div class="lb-row lb-row-board ${rank <= 3 ? 'is-top' : ''}"><span class="lb-rank">${medal}</span><button type="button" class="lb-name player-name-btn" data-action="player-menu-open"${acc} data-name="${esc(name)}">${esc(name)}</button><span class="lb-meta">${r.wins} побед</span><strong>${r.chips} уник.</strong></div>`;
              }).join('') : `<div class="empty-note">${icon('info', 14)} Друзей в глобальном рейтинге пока нет или рейтинг недоступен.</div>`}
            </div>
          </section>
        </div>
      </div>
    ` : `
      <div class="leaderboard-page">
        <section class="portal-card leaderboard-board-card">
          <h2 class="card-title">${icon('trophy', 18)}<span>Локальный рейтинг</span></h2>
          <div class="leaderboard-list leaderboard-list-board">${renderLocalRows()}</div>
        </section>

        <div class="leaderboard-side-grid">
          <section class="portal-card">
            <h2 class="card-title">${icon('globe', 18)}<span>Глобальный рейтинг</span></h2>
            <div class="leaderboard-list leaderboard-list-board">${renderGlobalRows()}</div>
          </section>

          <section class="portal-card">
            <h2 class="card-title">${icon('chart', 18)}<span>Твоя статистика</span></h2>
            <div class="stats-grid">
              <div class="stat"><span class="stat-label">Матчей</span><strong>${p.stats.gamesPlayed}</strong></div>
              <div class="stat"><span class="stat-label">Побед</span><strong>${p.stats.gamesWon}</strong></div>
              <div class="stat"><span class="stat-label">Серия</span><strong>${p.stats.winStreak}</strong></div>
              <div class="stat"><span class="stat-label">Лучшая серия</span><strong>${p.stats.bestWinStreak}</strong></div>
              <div class="stat"><span class="stat-label">Уникальных</span><strong>${uniqueChips(p)}</strong></div>
              <div class="stat"><span class="stat-label">Баланс</span><strong>${p.balance} 🪙</strong></div>
            </div>
          </section>
        </div>
      </div>
    `}
  `;
}

/* ───────────────── Friends ───────────────── */

function inventoryChipOptionsHtml(): string {
  const entries = Object.entries(session.profile.inventory || {})
    .filter(([, n]) => (n || 0) > 0)
    .map(([id, n]) => ({ id, n, def: getChipSafe(id) }))
    .filter((x) => x.def)
    .sort((a, b) => (a.def!.name || '').localeCompare(b.def!.name || '', 'ru'));
  if (!entries.length) return '<option value="">(нет фишек)</option>';
  return `<option value="">— не выбрано —</option>` + entries.map((e) => `<option value="${esc(e.id)}">${esc(e.def!.face + ' ' + e.def!.name)} (x${e.n})</option>`).join('');
}
function allChipOptionsHtml(): string {
  const entries = [...CHIPS].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ru'));
  return `<option value="">— не выбрано —</option>` + entries.map((c) => `<option value="${esc(c.id)}">${esc(c.face + ' ' + c.name)}</option>`).join('');
}
function getChipSafe(id: string): ChipDef | null { try { return getChip(id); } catch { return null; } }

function readChipLines(prefix: string, count: number): Array<{ defId: string; count: number }> {
  const out: Array<{ defId: string; count: number }> = [];
  for (let i = 1; i <= count; i++) {
    const id = (($(`${prefix}-chip-${i}`) as HTMLSelectElement | null)?.value || '').trim();
    const n = Math.max(0, Math.floor(Number(($(`${prefix}-count-${i}`) as HTMLInputElement | null)?.value || 0)));
    if (id && n > 0) out.push({ defId: id, count: n });
  }
  return out;
}

function openGiftModal(accountId: string, name: string): void {
  const opts = inventoryChipOptionsHtml();
  openSimpleModal(`Подарок для ${esc(name)}`, `
    <div class="modal-form">
      <p class="muted" style="margin:0 0 8px">Отправь монеты и/или фишки из коллекции. Отправленное спишется сразу.</p>
      <label class="auth-field"><span class="auth-label">Монеты</span><input id="gift-coins" class="auth-input" type="number" min="0" max="100000" value="0"></label>
      <div class="gift-chip-lines">
        ${[1,2,3].map((i) => `<div class="gift-chip-line"><label class="auth-field"><span class="auth-label">Фишка ${i}</span><select id="gift-chip-${i}" class="dom-input">${opts}</select></label><label class="auth-field"><span class="auth-label">Кол-во</span><input id="gift-count-${i}" class="auth-input" type="number" min="0" max="50" value="0"></label></div>`).join('')}
      </div>
      <label class="auth-field"><span class="auth-label">Сообщение (необязательно)</span><input id="gift-msg" class="auth-input" type="text" maxlength="120" placeholder="Например: держи подарок!"></label>
      <div class="modal-actions">
        <button class="cta cta-ghost" data-action="close-modal">Отмена</button>
        <button class="cta cta-primary" data-action="gift-send" data-account-id="${esc(accountId)}" data-name="${esc(name)}">Отправить подарок</button>
      </div>
    </div>`);
}

function openTradeModal(accountId: string, name: string): void {
  const opts = inventoryChipOptionsHtml();
  openSimpleModal(`Обмен с ${esc(name)}`, `
    <div class="modal-form">
      <p class="muted" style="margin:0 0 8px">Предложи обмен: что отдаёшь и что хочешь получить. Твоё предложение (что отдаёшь) резервируется до ответа.</p>
      <h4 style="margin:8px 0 4px">Ты отдаёшь</h4>
      <label class="auth-field"><span class="auth-label">Монеты</span><input id="trade-give-coins" class="auth-input" type="number" min="0" max="100000" value="0"></label>
      ${[1,2].map((i) => `<div class="gift-chip-line"><label class="auth-field"><span class="auth-label">Фишка ${i}</span><select id="trade-give-chip-${i}" class="dom-input">${opts}</select></label><label class="auth-field"><span class="auth-label">Кол-во</span><input id="trade-give-count-${i}" class="auth-input" type="number" min="0" max="50" value="0"></label></div>`).join('')}
      <h4 style="margin:10px 0 4px">Ты хочешь</h4>
      <label class="auth-field"><span class="auth-label">Монеты</span><input id="trade-want-coins" class="auth-input" type="number" min="0" max="100000" value="0"></label>
      ${[1,2].map((i) => `<div class="gift-chip-line"><label class="auth-field"><span class="auth-label">Фишка</span><select id="trade-want-chip-${i}" class="dom-input">${allChipOptionsHtml()}</select></label><label class="auth-field"><span class="auth-label">Кол-во</span><input id="trade-want-count-${i}" class="auth-input" type="number" min="0" max="50" value="0"></label></div>`).join('')}
      <label class="auth-field"><span class="auth-label">Сообщение (необязательно)</span><input id="trade-msg" class="auth-input" type="text" maxlength="120" placeholder="Комментарий к обмену"></label>
      <div class="modal-actions">
        <button class="cta cta-ghost" data-action="close-modal">Отмена</button>
        <button class="cta cta-primary" data-action="trade-create-submit" data-account-id="${esc(accountId)}" data-name="${esc(name)}">Предложить обмен</button>
      </div>
    </div>`);
}

function payloadSummary(p: GiftPayload | TradePayload | undefined): string {
  if (!p) return '';
  const parts: string[] = [];
  const coins = (p as any).coins ?? (p as any).giveCoins ?? 0;
  if (coins > 0) parts.push(`${Math.floor(coins)} 🪙`);
  const chips = ((p as any).chips || (p as any).giveChips || []) as Array<{ defId: string; count: number }>;
  if (chips.length) parts.push(chips.map((c) => `${Math.max(1, Math.floor(c.count || 1))}×${c.defId}`).join(', '));
  return parts.join(' · ') || '—';
}
function tradeWantSummary(p: TradePayload | undefined): string {
  if (!p) return '';
  const parts: string[] = [];
  if ((p.wantCoins || 0) > 0) parts.push(`${Math.floor(p.wantCoins || 0)} 🪙`);
  if (p.wantChips && p.wantChips.length) parts.push(p.wantChips.map((c) => `${Math.max(1, Math.floor(c.count || 1))}×${c.defId}`).join(', '));
  return parts.join(' · ') || '—';
}

function renderFriends(): void {
  const host = $('page-friends');
  if (!host) return;
  const p = session.profile;
  const onlineState = getOnlineState();
  const room = onlineState.room;
  const inRoom = !!room && (room.status === 'waiting' || room.status === 'playing');
  const q = friendsSearch.trim().toLowerCase();

  const serverFriends = social?.friends || [];
  const incoming = social?.incoming || [];
  const outgoing = social?.outgoing || [];
  const giftsIncoming = (((social as any)?.giftsIncoming || []) as any[]);
  const giftsOutgoing = (((social as any)?.giftsOutgoing || []) as any[]);
  const gifts = (giftsIncoming.length || giftsOutgoing.length ? [...giftsIncoming, ...giftsOutgoing] : (social?.gifts || [])) as any[];
  const tradesIn = social?.tradesIncoming || [];
  const tradesOut = social?.tradesOutgoing || [];
  const globalOnlineSet = new Set(social?.online || []);
  const serverFriendIds = new Set(serverFriends.map((f) => f.accountId));

  // local-only friends (no server link) kept for offline/local use
  const localOnly = (p.friends || []).filter((f) => !f.accountId || !serverFriendIds.has(f.accountId));
  // dedupe local-only by name
  const seenLocal = new Set<string>();
  const localOnlyUniq = localOnly.filter((f) => {
    const k = normalizeFriendName(f.name).toLowerCase();
    if (!k || seenLocal.has(k)) return false;
    // skip if server friend with same name exists
    if (serverFriends.some((sf) => sf.name.toLowerCase() === k)) return false;
    seenLocal.add(k); return true;
  });

  // room-online fallback for local names
  const roomOnlineNames = new Set<string>();
  if (room?.players) {
    for (const pl of room.players) {
      if (pl?.name && pl.connected !== false) roomOnlineNames.add(normalizeFriendName(pl.name).toLowerCase());
    }
  }

  type FriendRow = { name: string; accountId?: string; online: boolean; isServer: boolean };
  const rowsAll: FriendRow[] = [];
  for (const f of serverFriends) rowsAll.push({ name: f.name, accountId: f.accountId, online: !!f.online || globalOnlineSet.has(f.accountId), isServer: true });
  for (const f of localOnlyUniq) {
    const n = normalizeFriendName(f.name);
    const online = roomOnlineNames.has(n.toLowerCase());
    rowsAll.push({ name: n, accountId: f.accountId, online, isServer: !!f.accountId && !!serverFriendByAccount(f.accountId) });
  }
  rowsAll.sort((a, b) => (Number(b.online) - Number(a.online)) || a.name.localeCompare(b.name, 'ru'));
  const filteredRows = q ? rowsAll.filter((r) => r.name.toLowerCase().includes(q)) : rowsAll;
  const onlineRows = filteredRows.filter((r) => r.online);

  const pendingGiftsForCount = gifts.filter((g) => g.status === 'pending');
  const counts = {
    all: rowsAll.length,
    online: rowsAll.filter((r) => r.online).length,
    requests: incoming.length + outgoing.length,
    trades: pendingGiftsForCount.length + tradesIn.length + tradesOut.length,
  };

  const pills: Array<{ id: 'all' | 'online' | 'requests' | 'trades'; label: string; count: number }> = [
    { id: 'all', label: 'Все', count: counts.all },
    { id: 'online', label: 'Онлайн', count: counts.online },
    { id: 'requests', label: 'Заявки', count: counts.requests },
    { id: 'trades', label: 'Обмены', count: counts.trades },
  ];

  const friendActions = (r: FriendRow) => {
    const acc = r.accountId ? ` data-account-id="${esc(r.accountId)}"` : '';
    const nm = ` data-name="${esc(r.name)}"`;
    const tagAttr = r.accountId ? ` data-tag="${esc(serverFriendByAccount(r.accountId)?.tag || '')}"` : '';
    let html = '';
    if (r.accountId && serverFriendByAccount(r.accountId)) {
      html += `<button class="cta cta-primary small" data-action="friend-dm-open"${acc}${nm}${tagAttr}>Чат</button>`;
      html += `<button class="cta cta-secondary small" data-action="gift-open"${acc}${nm}>Подарок</button>`;
      html += `<button class="cta cta-secondary small" data-action="trade-open"${acc}${nm}>Обмен</button>`;
      html += `<button class="cta cta-ghost small" data-action="friend-remove-server"${acc}${nm}>Убрать</button>`;
    } else if (r.accountId) {
      const outReq = outgoingReqByAccount(r.accountId);
      const inReq = incomingReqByAccount(r.accountId);
      html += `<button class="cta cta-secondary small" data-action="friend-dm-open"${acc}${nm}${tagAttr}>Чат</button>`;
      if (outReq) html += `<span class="badge-inline">Заявка отправлена</span><button class="cta cta-ghost small" data-action="friend-request-cancel" data-request-id="${esc(outReq.id)}">Отменить</button>`;
      else if (inReq) {
        html += `<button class="cta cta-primary small" data-action="friend-request-accept" data-request-id="${esc(inReq.id)}">Принять</button>`;
        html += `<button class="cta cta-ghost small" data-action="friend-request-decline" data-request-id="${esc(inReq.id)}">Отклонить</button>`;
      } else {
        html += `<button class="cta cta-secondary small" data-action="friend-request-send"${acc}${nm}>Заявка</button>`;
      }
      html += `<button class="cta cta-ghost small" data-action="friend-remove"${nm}>Убрать лок.</button>`;
    } else {
      html += `<span class="badge-inline">локально</span>`;
      html += `<button class="cta cta-ghost small" data-action="friend-remove"${nm}>Убрать</button>`;
    }
    return html;
  };

  let listHtml = '';
  const pendingGifts = gifts.filter((g) => g.status === 'pending');
  // Use server-provided split (same principle as trades) to avoid client-side identity mismatches.
  const incomingGiftsView = (giftsIncoming.length || giftsOutgoing.length ? giftsIncoming : pendingGifts.filter((g) => isMeAccount(g.to.accountId) && !isMeAccount(g.from.accountId))).filter((g) => g && g.status === 'pending');
  const outgoingGiftsView = (giftsIncoming.length || giftsOutgoing.length ? giftsOutgoing : pendingGifts.filter((g) => isMeAccount(g.from.accountId) && !isMeAccount(g.to.accountId))).filter((g) => g && g.status === 'pending');
  const knownIds = new Set([...incomingGiftsView, ...outgoingGiftsView].map((g) => g.id));
  const unknownGifts = pendingGifts.filter((g) => !knownIds.has(g.id));
  const incomingGiftsNoticeCount = incomingGiftsView.length;

  const pendingNotice = (friendsPill === 'all' || friendsPill === 'online') && (incoming.length || incomingGiftsNoticeCount || tradesIn.length)
    ? `<div class="friends-pending-notice">
        ${incoming.length ? `<button class="notice-chip" data-action="friends-pill" data-pill="requests">Заявки в друзья: ${incoming.length}</button>` : ''}
        ${incomingGiftsNoticeCount ? `<button class="notice-chip" data-action="friends-pill" data-pill="trades">Входящие подарки: ${incomingGiftsNoticeCount}</button>` : ''}
        ${tradesIn.length ? `<button class="notice-chip" data-action="friends-pill" data-pill="trades">Входящие обмены: ${tradesIn.length}</button>` : ''}
      </div>`
    : '';

  if (friendsPill === 'all') {
    const friendNameBtnEl = (r: FriendRow) => {
      const acc = r.accountId ? ` data-account-id="${esc(r.accountId)}"` : '';
      const tag = r.accountId ? (serverFriendByAccount(r.accountId)?.tag || '') : '';
      return `<button type="button" class="player-name-btn" data-action="player-menu-open"${acc} data-name="${esc(r.name)}" data-tag="${esc(String(tag))}">${esc(r.name)}</button>`;
    };
    listHtml = `${pendingNotice}${filteredRows.length
      ? `<div class="list-cards friends-main-list">${filteredRows.map((r) => `<div class="list-card friend-card">
            <div class="list-card-main">
              <strong>${friendNameBtnEl(r)}${r.accountId ? ` <span class="id-code id-code-inline">${esc(formatAccountTag(serverFriendByAccount(r.accountId)?.tag, r.accountId))}</span>` : ''}</strong>
              <div class="muted">${r.online ? '<span class="status-online">● онлайн</span>' : 'не в сети'}${r.accountId && serverFriendByAccount(r.accountId) ? ' · друг' : (r.accountId ? ' · аккаунт найден' : ' · локально')}</div>
            </div>
            <div class="list-card-actions">${friendActions(r)}</div>
          </div>`).join('')}</div>`
      : `<p class="empty muted">${rowsAll.length ? 'Никого не найдено.' : 'Пока никого. Добавь друга по нику или отправь заявку из рейтинга/комнаты.'}</p>`}`;
  } else if (friendsPill === 'online') {
    const friendNameBtnEl = (r: FriendRow) => {
      const acc = r.accountId ? ` data-account-id="${esc(r.accountId)}"` : '';
      const tag = r.accountId ? (serverFriendByAccount(r.accountId)?.tag || '') : '';
      return `<button type="button" class="player-name-btn" data-action="player-menu-open"${acc} data-name="${esc(r.name)}" data-tag="${esc(String(tag))}">${esc(r.name)}</button>`;
    };
    listHtml = `${pendingNotice}${onlineRows.length
      ? `<div class="list-cards friends-main-list">${onlineRows.map((r) => `<div class="list-card friend-card"><div class="list-card-main"><strong>${friendNameBtnEl(r)}${r.accountId ? ` <span class="id-code id-code-inline">${esc(formatAccountTag(serverFriendByAccount(r.accountId)?.tag, r.accountId))}</span>` : ''}</strong><div class="muted"><span class="status-online">● онлайн</span></div></div><div class="list-card-actions">${friendActions(r)}</div></div>`).join('')}</div>`
      : `<p class="empty muted">${inRoom ? 'Сейчас друзей онлайн нет (кроме комнаты — проверь вкладку «Все»).' : 'Нет друзей онлайн. Глобальный статус доступен для друзей, связанных с онлайн-аккаунтом (заявки/комната/рейтинг).'}</p>`}`;
  } else if (friendsPill === 'requests') {
    const inHtml = incoming.length ? incoming.map((r) => `<div class="list-card"><div class="list-card-main"><strong><button type="button" class="player-name-btn" data-action="player-menu-open" data-account-id="${esc(r.from.accountId)}" data-name="${esc(r.from.name)}" data-tag="${esc(String(r.from.tag || ''))}">${esc(r.from.name)}</button> <span class="id-code id-code-inline">${esc(formatAccountTag(r.from.tag, r.from.accountId))}</span></strong><div class="muted">Входящая заявка</div></div><div class="list-card-actions"><button class="cta cta-primary small" data-action="friend-request-accept" data-request-id="${esc(r.id)}">Принять</button><button class="cta cta-ghost small" data-action="friend-request-decline" data-request-id="${esc(r.id)}">Отклонить</button></div></div>`).join('') : `<div class="empty-note">Входящих заявок нет.</div>`;
    const outHtml = outgoing.length ? outgoing.map((r) => `<div class="list-card"><div class="list-card-main"><strong><button type="button" class="player-name-btn" data-action="player-menu-open" data-account-id="${esc(r.to.accountId)}" data-name="${esc(r.to.name)}" data-tag="${esc(String(r.to.tag || ''))}">${esc(r.to.name)}</button> <span class="id-code id-code-inline">${esc(formatAccountTag(r.to.tag, r.to.accountId))}</span></strong><div class="muted">Исходящая заявка</div></div><div class="list-card-actions"><button class="cta cta-ghost small" data-action="friend-request-cancel" data-request-id="${esc(r.id)}">Отменить</button></div></div>`).join('') : `<div class="empty-note">Исходящих заявок нет.</div>`;
    listHtml = `<div class="friends-subsections">
      <div><h3 class="subhead">Входящие · ${incoming.length}</h3><div class="list-cards">${inHtml}</div></div>
      <div><h3 class="subhead">Исходящие · ${outgoing.length}</h3><div class="list-cards">${outHtml}</div></div>
    </div>`;
  } else {
    const myIds = meAccountIds();
    const giftsInHtml = incomingGiftsView.length ? incomingGiftsView.map((g) => `<div class="list-card"><div class="list-card-main"><strong>Подарок от ${esc(displayUserLabel(g.from?.name, g.from?.tag, g.from?.accountId))}</strong><div class="muted">${esc(payloadSummary(g.payload))}${g.payload?.message ? ` · «${esc(g.payload.message)}»` : ''}</div></div><div class="list-card-actions"><button class="cta cta-primary small" data-action="gift-claim" data-id="${esc(g.id)}">Забрать</button><button class="cta cta-ghost small" data-action="gift-decline" data-id="${esc(g.id)}">Отклонить</button></div></div>`).join('') : `<div class="empty-note">Входящих подарков нет.</div>`;
    const giftsOutHtml = outgoingGiftsView.length ? outgoingGiftsView.map((g) => `<div class="list-card"><div class="list-card-main"><strong>Подарок для ${esc(displayUserLabel(g.to?.name, g.to?.tag, g.to?.accountId))}</strong><div class="muted">${esc(payloadSummary(g.payload))} · ожидает получения</div></div><div class="list-card-actions"><button class="cta cta-ghost small" data-action="gift-decline" data-id="${esc(g.id)}">Отменить</button></div></div>`).join('') : `<div class="empty-note">Исходящих подарков нет.</div>`;
    const giftsUnknownHtml = unknownGifts.length ? unknownGifts.map((g) => `<div class="list-card"><div class="list-card-main"><strong>Подарок: ${esc(displayUserLabel(g.from?.name, g.from?.tag, g.from?.accountId))} → ${esc(displayUserLabel(g.to?.name, g.to?.tag, g.to?.accountId))}</strong><div class="muted">${esc(payloadSummary(g.payload))}${g.payload?.message ? ` · «${esc(g.payload.message)}»` : ''}</div><div class="muted" style="margin-top:4px">Не удалось автоматически определить направление. from: ${esc(g.from?.accountId || '')} · to: ${esc(g.to?.accountId || '')}${myIds.length ? ` · мой: ${esc(myIds[0])}` : ''}</div></div><div class="list-card-actions"><button class="cta cta-primary small" data-action="gift-claim" data-id="${esc(g.id)}">Забрать</button><button class="cta cta-ghost small" data-action="gift-decline" data-id="${esc(g.id)}">Отменить</button></div></div>`).join('') : '';
    const tradesInHtml = tradesIn.length ? tradesIn.map((t) => `<div class="list-card"><div class="list-card-main"><strong>Обмен от ${esc(displayUserLabel(t.from?.name, t.from?.tag, t.from?.accountId))}</strong><div class="muted">Ты получишь: ${esc(payloadSummary(t.payload as any))} · Ты отдашь: ${esc(tradeWantSummary(t.payload))}${t.payload?.message ? ` · «${esc(t.payload.message)}»` : ''}</div></div><div class="list-card-actions"><button class="cta cta-primary small" data-action="trade-accept" data-id="${esc(t.id)}">Принять</button><button class="cta cta-ghost small" data-action="trade-decline" data-id="${esc(t.id)}">Отклонить</button></div></div>`).join('') : `<div class="empty-note">Входящих обменов нет.</div>`;
    const tradesOutHtml = tradesOut.length ? tradesOut.map((t) => `<div class="list-card"><div class="list-card-main"><strong>Обмен для ${esc(displayUserLabel(t.to?.name, t.to?.tag, t.to?.accountId))}</strong><div class="muted">Ты отдаёшь: ${esc(payloadSummary(t.payload as any))} · Просишь: ${esc(tradeWantSummary(t.payload))}</div></div><div class="list-card-actions"><button class="cta cta-ghost small" data-action="trade-cancel" data-id="${esc(t.id)}">Отменить</button></div></div>`).join('') : `<div class="empty-note">Исходящих обменов нет.</div>`;
    const netHint = net().status !== 'online' ? `<div class="empty-note">Нет связи с сервером — подарки/обмены могут быть недоступны. Проверь подключение и обнови страницу.</div>` : '';
    const unknownHint = unknownGifts.length ? `<div class="empty-note">Есть ожидающие подарки (${unknownGifts.length}), направление не определено автоматически — см. блок ниже.</div>` : '';
    const diag = `<div class="muted" style="margin:0 0 8px;font-size:12px;opacity:.85">Статус: ${net().status === 'online' ? 'онлайн' : 'офлайн'} · подарков: входящих ${incomingGiftsView.length}, исходящих ${outgoingGiftsView.length}${unknownGifts.length ? `, неопределённых ${unknownGifts.length}` : ''}${myIds.length ? ` · аккаунт: ${esc(myIds[0])}` : ' · аккаунт не определён'}</div>`;
    listHtml = `<div class="friends-subsections">
      ${netHint}
      ${unknownHint}
      ${diag}
      <div><h3 class="subhead">Подарки входящие · ${incomingGiftsView.length}</h3><div class="list-cards">${giftsInHtml}</div></div>
      <div><h3 class="subhead">Подарки исходящие · ${outgoingGiftsView.length}</h3><div class="list-cards">${giftsOutHtml}</div></div>
      ${unknownGifts.length ? `<div><h3 class="subhead">Подарки (требуется действие) · ${unknownGifts.length}</h3><div class="list-cards">${giftsUnknownHtml}</div></div>` : ''}
      <div><h3 class="subhead">Обмены входящие · ${tradesIn.length}</h3><div class="list-cards">${tradesInHtml}</div></div>
      <div><h3 class="subhead">Обмены исходящие · ${tradesOut.length}</h3><div class="list-cards">${tradesOutHtml}</div></div>
      <div class="muted" style="margin-top:8px">Чтобы отправить подарок или предложить обмен, открой вкладку «Все» и выбери друга (нужен связанный онлайн-аккаунт).</div>
    </div>`;
  }

  const roomBtn = inRoom
    ? `<button class="cta cta-primary cta-xl full" data-action="go-view" data-view="room">${icon('play', 16)}<span>Вернуться в комнату</span></button>`
    : `<button class="cta cta-primary cta-xl full" data-action="friends-create-room">${icon('plus', 16)}<span>Создать комнату</span></button>`;

  host.innerHTML = `
    <div class="friends-page">
      <div class="friends-main">
        <header class="page-head page-head-simple friends-head">
          <div class="page-head-text">
            <p class="eyebrow">Сообщество</p>
            <h1 class="page-title">${icon('users', 30)}<span>Друзья</span></h1>
            <p class="page-lead">Собери свой двор. ${net().status === 'online' ? '<span class="status-online">● онлайн</span>' : '<span class="muted">офлайн-режим (часть функций недоступна)</span>'}</p>
          </div>
          <div class="page-head-aside friends-head-actions">
            <button class="cta cta-secondary" data-action="friends-add-open">${icon('plus', 16)}<span>Добавить друга</span></button>
            <button class="cta cta-ghost" data-action="friends-referral-share" title="Пригласи друга во двор и играйте вместе">${icon('share', 16)}<span>Позвать во двор</span></button>
          </div>
        </header>

        <section class="portal-card friends-list-card has-window-bg" style="--window-bg-image: url('/assets/portal/online-banner.webp'); --window-bg-opacity: 0.10; --window-bg-overlay: linear-gradient(180deg, rgba(12,12,11,.84), rgba(12,12,11,.93));">
          <div class="friends-toolbar">
            <div class="pills" role="tablist" aria-label="Друзья">
              ${pills.map((pl) => `<button role="tab" aria-selected="${friendsPill === pl.id ? 'true' : 'false'}" class="pill ${friendsPill === pl.id ? 'on' : ''}" data-action="friends-pill" data-pill="${pl.id}">${pl.label} · ${pl.count}</button>`).join('')}
            </div>
            <label class="search friends-search">
              ${icon('search', 16)}
              <input id="friends-search-input" type="text" placeholder="Найти друга" aria-label="Найти друга" value="${esc(friendsSearch)}">
            </label>
          </div>
          <div class="friends-list-body">${listHtml}</div>
        </section>

        ${renderGlobalChatHtml('chat-global-mount')}
      </div>

      <aside class="friends-side">
        ${renderDmChatHtml('chat-dm-mount')}

        <section class="portal-card promo friends-promo">
          <h2 class="card-title">${icon('play', 18)}<span>Игра с друзьями</span></h2>
          <p class="muted">Создай комнату и пригласи друзей за стол.</p>
          <div class="friends-promo-actions">
            ${roomBtn}
            ${!inRoom ? `<button class="cta cta-secondary full" data-action="go-view" data-view="online">${icon('online', 16)}<span>К онлайн-столам</span></button>` : ''}
          </div>
          <div class="join-row friends-join-row">
            <input id="friends-join-code" class="auth-input code-input" maxlength="12" placeholder="Код комнаты" value="">
            <button class="cta cta-ghost" data-action="friends-join-code">Войти</button>
          </div>
        </section>

        <section class="portal-card invite friends-invite-card">
          <h2 class="card-title">${icon('invite', 18)}<span>Приглашение в игру</span></h2>
          <p class="muted">Приглашений в комнату пока нет. Открой ссылку от друга или введи код комнаты выше.</p>
          ${net().status !== 'online' ? `<p class="muted" style="margin-top:8px">Подключись к сети, чтобы отправлять заявки, видеть глобальный онлайн-статус, обмениваться подарками и пользоваться чатом.</p>` : `<p class="muted" style="margin-top:8px">Чат: глобальный и личные сообщения доступны на этой странице. В игре используйте чат стола.</p>`}
        </section>
      </aside>
    </div>
  `;
  try { renderChatMounts(); } catch {}
  if (net().status === 'online') { void loadChatHistory('global', { silent: true }); }
}

/* ───────────────── Profile ───────────────── */

function renderProfile(): void {
  const host = $('page-profile');
  if (!host) return;
  const p = session.profile;
  const uniq = uniqueChips(p);
  const total = CHIPS.length;
  const pct = total ? Math.round((uniq / total) * 100) : 0;
  const series = seriesProgress(p);
  const seriesDone = series.filter((s) => s.complete).length;
  const achDone = p.achievements.length;
  const equipped = p.equippedBita ? (BITAS.find((b) => b.id === p.equippedBita)?.name || p.equippedBita) : 'рука';
  const winRate = p.stats.gamesPlayed ? Math.round((p.stats.gamesWon / p.stats.gamesPlayed) * 100) : 0;
  const qs = questSummary(p);
  const cal = getLoginCalendarView(p);
  const bestRank = (p.leaderboard && p.leaderboard.length)
    ? (1 + [...p.leaderboard].sort((a, b) => b.chips - a.chips).findIndex((r) => (r.name || 'Игрок') === (p.name || 'Игрок')))
    : 0;
  const avatarLetter = esc((p.name || 'И').trim().charAt(0).toUpperCase() || 'И');
  const myId = meAccountId();
  const myTag = formatAccountTag(null, myId);
  const copyValue = (myTag || myId || '').trim();
  const netStatus = net().status;
  const statusLabel = netStatus === 'online' ? 'онлайн' : netStatus === 'connecting' ? 'подключение…' : 'офлайн';
  const statusClass = netStatus === 'online' ? 'status-online' : 'status-offline';
  const friendsCount = (social?.friends?.length ?? listFriends(p).length);
  const onlineCount = social ? (social.online?.length || 0) : 0;
  const reqCount = social ? ((social.incoming?.length || 0) + (social.outgoing?.length || 0)) : 0;
  const pendingGiftsIn = ((social as any)?.giftsIncoming || []).filter((g: any) => g.status === 'pending').length;
  const pendingGiftsOut = ((social as any)?.giftsOutgoing || []).filter((g: any) => g.status === 'pending').length;
  const giftsTrades = pendingGiftsIn + pendingGiftsOut + (social?.tradesIncoming?.length || 0) + (social?.tradesOutgoing?.length || 0);

  // Direct messages block data (kept functional, shown in Messages tab)
  const threadsRaw = getDmThreads();
  const unreadOnly = getDmUnreadThreads();
  const threadById = new Map(threadsRaw.map((t) => [t.peer.accountId, t]));
  for (const u of unreadOnly) {
    if (!threadById.has(u.peer.accountId)) {
      threadById.set(u.peer.accountId, { peer: { ...u.peer }, last: u.last, unread: u.count } as any);
    }
  }
  const threads = [...threadById.values()].sort((a, b) => (b.last?.createdAt || 0) - (a.last?.createdAt || 0));
  const totalUnread = threads.reduce((s, t) => s + (t.unread || 0), 0);

  const recipientsFromChats = getRecentChatRecipients(40).filter((r) => r.source === 'global' || r.source === 'room');
  const allRecipients = getRecentChatRecipients(40);
  const fmtTime = (ts: number) => { try { return new Date(ts).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };
  const myIdsSet = new Set<string>([
    String((net() as any).accountId || ''),
    `web:${String((net() as any).clientId || '')}`,
  ].filter(Boolean));

  const pickerList = recipientsFromChats.length ? recipientsFromChats : allRecipients;
  const pickerOptions = pickerList.map((r) => {
    const label = `${r.name}${r.tag ? ` #${String(r.tag).replace(/^#/,'').toUpperCase()}` : ''}${r.source === 'global' ? ' · глобальный чат' : r.source === 'room' ? ' · чат стола' : ' · диалог'}`;
    const val = esc(JSON.stringify({ accountId: r.accountId, name: r.name, tag: r.tag || '' }));
    return `<option value="${val}">${esc(label)}</option>`;
  }).join('');

  const threadHtml = threads.length ? threads.map((t) => {
    const msgs = getDmThreadMessages(t.peer.accountId).filter((m) => m.createdAt >= (Date.now() - 24 * 60 * 60 * 1000));
    const unread = t.unread || 0;
    const peerLabel = `${esc(t.peer.name)}${t.peer.tag ? ` <span class="id-code id-code-inline">#${esc(String(t.peer.tag).replace(/^#/,'').toUpperCase())}</span>` : ''}`;
    const msgRows = msgs.length ? msgs.map((m) => {
      const mine = myIdsSet.has(String(m.from?.accountId || ''));
      const when = fmtTime(m.createdAt);
      return `<div class="profile-dm-msg ${mine ? 'is-me' : ''}"><div class="profile-dm-msg-meta"><strong>${mine ? 'Вы' : esc(m.from?.name || t.peer.name)}</strong><span>${esc(when)}</span></div><div class="profile-dm-msg-text">${esc(m.text || '')}</div></div>`;
    }).join('') : `<div class="empty-note">${unread > 0 ? 'Есть непрочитанные сообщения. Откройте диалог, чтобы загрузить и продолжить.' : 'Сообщений за последние 24 часа нет в кеше. Можно возобновить диалог.'}</div>`;
    const lastAt = t.last?.createdAt || 0;
    return `<details class="profile-dm-thread" ${unread > 0 ? 'open' : ''}>
      <summary>
        <span class="profile-dm-thread-title">${peerLabel} ${unread > 0 ? `<span class="badge-inline chat-unread-badge">${unread}</span>` : ''}</span>
        <span class="profile-dm-thread-meta">${msgs.length} сообщ.${lastAt ? ` · ${esc(fmtTime(lastAt))}` : ''}</span>
      </summary>
      <div class="profile-dm-thread-body">
        <div class="profile-dm-thread-actions">
          <button class="cta cta-primary small" data-action="profile-dm-open" data-account-id="${esc(t.peer.accountId)}" data-name="${esc(t.peer.name)}" data-tag="${esc(String(t.peer.tag || ''))}">Возобновить диалог</button>
          <button class="cta cta-ghost small" data-action="player-menu-open" data-account-id="${esc(t.peer.accountId)}" data-name="${esc(t.peer.name)}" data-tag="${esc(String(t.peer.tag || ''))}">Профиль игрока</button>
        </div>
        <div class="profile-dm-msgs">${msgRows}</div>
      </div>
    </details>`;
  }).join('') : `<div class="empty-note">Личных диалогов пока нет. Откройте диалог из чата, выберите участника ниже или перейдите на страницу друзей.</div>`;

  const messagesPanel = `
    <div class="profile-tab-panel">
      <section class="portal-card profile-card profile-dm-card">
        <div class="card-head-row"><h2 class="card-title">${icon('invite', 18)}<span>Личные сообщения</span>${totalUnread > 0 ? ` <span class="badge-inline chat-unread-badge">${totalUnread}</span>` : ''}</h2></div>
        <p class="muted profile-card-lead">Возобновите диалог, выберите собеседника из чатов или откройте переписку на странице «Друзья».</p>
        <div class="profile-dm-picker">
          <label class="auth-field" style="margin:0">
            <span class="auth-label">Выбрать получателя из чатов</span>
            <select id="profile-dm-recipient" class="dom-input">
              <option value="">— выберите участника чата —</option>
              ${pickerOptions || '<option value="" disabled>Нет участников чатов (откройте глобальный/комнатный чат)</option>'}
            </select>
          </label>
          <div class="profile-dm-picker-actions">
            <button class="cta cta-secondary" data-action="profile-dm-open-select">${icon('invite', 14)}<span>Открыть диалог</span></button>
            <button class="cta cta-ghost" data-action="go-view" data-view="friends">${icon('users', 14)}<span>Все чаты</span></button>
          </div>
          <p class="muted profile-dm-picker-note">Отправка сообщений — в открывшемся чате на странице «Друзья».</p>
        </div>
        <div class="profile-dm-threads">
          <h3 class="subhead profile-subhead">Диалоги ${threads.length ? `· ${threads.length}` : ''}</h3>
          ${threadHtml}
        </div>
      </section>
    </div>`;

  const overviewPanel = `
    <div class="profile-tab-panel profile-overview-grid">
      <section class="portal-card profile-card">
        <div class="card-head-row"><h2 class="card-title">${icon('chart', 18)}<span>Статистика и прогресс</span></h2></div>
        <div class="stats-grid profile-stats-grid">
          <div class="stat"><span class="stat-label">Матчей</span><strong>${p.stats.gamesPlayed}</strong></div>
          <div class="stat"><span class="stat-label">Побед</span><strong>${p.stats.gamesWon}</strong></div>
          <div class="stat"><span class="stat-label">Винрейт</span><strong>${winRate}%</strong></div>
          <div class="stat"><span class="stat-label">Лучшая серия</span><strong>${p.stats.bestWinStreak}</strong></div>
          <div class="stat"><span class="stat-label">Выбито / потеряно</span><strong>${p.stats.chipsWon}/${p.stats.chipsLost}</strong></div>
          <div class="stat"><span class="stat-label">Биты собраны</span><strong>${p.stats.bitsCollected}</strong></div>
        </div>
        <div class="profile-progress-block">
          <div class="progress-meta"><span>Коллекция</span><strong>${uniq}/${total} · ${pct}%</strong></div>
          <div class="progress-bar"><span style="width:${pct}%"></span></div>
        </div>
        <div class="stats-grid profile-stats-grid">
          <div class="stat"><span class="stat-label">Серии</span><strong>${seriesDone}/${series.length}</strong></div>
          <div class="stat"><span class="stat-label">Достижения</span><strong>${achDone}/${ACHIEVEMENTS.length}</strong></div>
          <div class="stat"><span class="stat-label">Задания</span><strong>${qs.done}/${qs.total}</strong></div>
          <div class="stat"><span class="stat-label">Календарь</span><strong>${cal.index}/30</strong></div>
        </div>
      </section>

      <section class="portal-card profile-card">
        <div class="card-head-row"><h2 class="card-title">${icon('sword', 18)}<span>Снаряжение и действия</span></h2></div>
        <div class="stats-grid profile-stats-grid">
          <div class="stat"><span class="stat-label">Экипировано</span><strong>${esc(equipped)}</strong></div>
          <div class="stat"><span class="stat-label">Бит в инвентаре</span><strong>${p.ownedBitas.length}</strong></div>
          <div class="stat"><span class="stat-label">Локальный рекорд</span><strong>${bestRank > 0 ? `#${bestRank}` : '—'}</strong></div>
          <div class="stat"><span class="stat-label">Баланс</span><strong>${p.balance} 🪙</strong></div>
        </div>
        <div class="profile-actions-grid">
          <button class="side-action" data-action="go-view" data-view="collection">${icon('collection', 16)}<span>Альбом</span></button>
          <button class="side-action" data-action="go-view" data-view="market">${icon('bag', 16)}<span>Магазин и кузница</span></button>
          <button class="side-action" data-action="go-view" data-view="leaderboard">${icon('trophy', 16)}<span>Топ игроков</span></button>
          <button class="side-action" data-action="open-achievements">${icon('award', 16)}<span>Достижения</span></button>
          <button class="side-action" data-action="open-gifts">${icon('gift', 16)}<span>Подарок дня</span></button>
          <button class="side-action" data-action="player-open-self-profile">${icon('profile', 16)}<span>Мой публичный профиль</span></button>
        </div>
      </section>
    </div>`;

  const socialPanel = `
    <div class="profile-tab-panel profile-social-grid">
      <section class="portal-card profile-card">
        <div class="card-head-row"><h2 class="card-title">${icon('users', 18)}<span>Друзья и активность</span></h2></div>
        <div class="stats-grid profile-stats-grid">
          <div class="stat"><span class="stat-label">Друзей</span><strong>${friendsCount}</strong></div>
          <div class="stat"><span class="stat-label">Онлайн</span><strong>${netStatus === 'online' ? onlineCount : '—'}</strong></div>
          <div class="stat"><span class="stat-label">Заявки</span><strong>${reqCount}</strong></div>
          <div class="stat"><span class="stat-label">Обмены/подарки</span><strong>${giftsTrades}</strong></div>
        </div>
        <div class="profile-inline-hint muted">Подарки: входящие ${pendingGiftsIn} · исходящие ${pendingGiftsOut}</div>
        <div class="profile-friend-add profile-friend-add-compact">
          <label class="auth-field" style="margin:0">
            <span class="auth-label">Найти и добавить друга</span>
            <input id="profile-friend-name" class="auth-input" type="text" maxlength="64" placeholder="Ник, #код или ID">
          </label>
          <div class="profile-friend-add-actions">
            <button class="cta cta-primary" data-action="profile-friend-add">${icon('plus', 14)}<span>Добавить / заявка</span></button>
            <button class="cta cta-secondary" data-action="go-view" data-view="friends">${icon('users', 14)}<span>Страница друзей</span></button>
          </div>
        </div>
      </section>

      <section class="portal-card profile-card">
        <div class="card-head-row"><h2 class="card-title">${icon('profile', 18)}<span>Публичный профиль и приватность</span></h2></div>
        <p class="muted profile-card-lead">Настройте, что видят другие игроки (статистика, инвентарь, личные данные) в карточке профиля из чата, рейтинга, друзей и комнаты.</p>
        <div class="profile-actions-grid profile-actions-grid-compact">
          <button class="side-action" data-action="player-open-self-profile">${icon('profile', 16)}<span>Открыть профиль и приватность</span></button>
          <button class="side-action" data-action="go-view" data-view="friends">${icon('invite', 16)}<span>Чат и игроки</span></button>
          <button class="side-action" data-action="go-view" data-view="leaderboard">${icon('trophy', 16)}<span>Рейтинг</span></button>
        </div>
      </section>
    </div>`;

  const accountPanel = `
    <div class="profile-tab-panel profile-account-panel">
      <section class="portal-card profile-card">
        <div class="card-head-row"><h2 class="card-title">${icon('settings', 18)}<span>Управление аккаунтом</span></h2></div>
        <p class="muted profile-card-lead">Измените ник, откройте настройки и скопируйте идентификатор аккаунта.</p>
        <div class="profile-actions-grid">
          <button class="side-action" data-action="profile-edit-name">${icon('profile', 16)}<span>Изменить ник</span></button>
          <button class="side-action" data-action="open-settings">${icon('settings', 16)}<span>Настройки</span></button>
          <button class="side-action" data-action="copy-my-id" data-copy="${esc(copyValue)}">${icon('invite', 16)}<span>Копировать ID</span></button>
          <button class="side-action" data-action="player-open-self-profile">${icon('profile', 16)}<span>Публичный профиль</span></button>
        </div>
      </section>

      <section class="portal-card profile-card profile-danger-card">
        <div class="card-head-row"><h2 class="card-title">${icon('leave', 18)}<span>Сессия и данные</span></h2></div>
        <p class="muted profile-card-lead">Выход вернёт на экран входа (данные на устройстве сохранятся). Сброс прогресса необратим.</p>
        <div class="profile-danger-actions">
          <button class="side-action side-action-logout" data-action="auth-logout">
            <svg class="ui-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path><path d="M16 17l5-5-5-5"></path><path d="M21 12H9"></path></svg>
            <span>Выйти из профиля</span>
          </button>
          <button class="side-action danger-soft" data-action="reset-progress">${icon('refresh', 16)}<span>Сбросить прогресс</span></button>
        </div>
      </section>
    </div>`;

  const activePanel = profileTab === 'overview'
    ? overviewPanel
    : profileTab === 'social'
      ? socialPanel
      : profileTab === 'messages'
        ? messagesPanel
        : accountPanel;

  const tabBtn = (id: ProfileTab, label: string, badge?: number | string) => {
    const active = profileTab === id;
    const badgeHtml = badge !== undefined && badge !== '' && badge !== 0
      ? `<span class="profile-tab-badge">${esc(String(badge))}</span>`
      : '';
    return `<button type="button" class="profile-tab ${active ? 'is-active' : ''}" data-action="profile-tab" data-tab="${id}" aria-selected="${active ? 'true' : 'false'}">${label}${badgeHtml}</button>`;
  };

  host.innerHTML = `
    <div class="page-head page-head-simple profile-page-head">
      <div>
        <p class="eyebrow">Профиль</p>
        <h1 class="page-title">${icon('profile', 28)}<span>Профиль</span></h1>
        <p class="page-lead">Аккаунт, прогресс, социальные функции и сообщения — по разделам.</p>
      </div>
      <div class="page-actions">
        <button class="cta cta-secondary" data-action="profile-edit-name">${icon('settings', 16)}<span>Ник</span></button>
        <button class="cta cta-primary" data-action="player-open-self-profile">${icon('profile', 16)}<span>Публичный профиль</span></button>
      </div>
    </div>

    <div class="profile-page profile-page-v3">
      <section class="portal-card profile-hero-v2">
        <div class="profile-hero-top">
          <div class="profile-identity-v2">
            <div class="profile-avatar profile-avatar-v2" aria-hidden="true">${avatarLetter}</div>
            <div class="profile-identity-main-v2">
              <div class="profile-name-row">
                <h2 class="profile-name">${esc(p.name || 'Игрок')}</h2>
                <span class="profile-status-badge ${statusClass}">${netStatus === 'online' ? '●' : '○'} ${statusLabel}</span>
              </div>
              <div class="profile-id-block">
                ${myId ? `
                  <div class="profile-id-line">
                    <code class="id-code id-code-hero">${esc(myTag || myId)}</code>
                    ${copyValue ? `<button class="cta cta-ghost small" data-action="copy-my-id" data-copy="${esc(copyValue)}">Копировать</button>` : ''}
                  </div>
                  ${myTag && myId !== myTag ? `<div class="profile-id-sub muted">Полный ID: <code class="id-code id-code-inline">${esc(myId)}</code></div>` : ''}
                ` : `<p class="muted" style="margin:0">ID появится после подключения к сети.</p>`}
              </div>
            </div>
          </div>
          <div class="profile-hero-side">
            <div class="profile-balance-card">
              <span class="stat-label">Баланс</span>
              <strong class="profile-balance-value">${p.balance} 🪙</strong>
            </div>
            <div class="profile-hero-actions profile-hero-actions-v2">
              <button class="cta cta-primary small" data-action="go-view" data-view="lobby">${icon('play', 14)}<span>Играть</span></button>
              <button class="cta cta-secondary small" data-action="go-view" data-view="friends">${icon('users', 14)}<span>Друзья</span></button>
              <button class="cta cta-ghost small" data-action="open-settings">${icon('settings', 14)}<span>Настройки</span></button>
            </div>
          </div>
        </div>
        <div class="profile-quick-stats">
          <div class="profile-quick-stat"><span>Матчей</span><strong>${p.stats.gamesPlayed}</strong></div>
          <div class="profile-quick-stat"><span>Побед</span><strong>${p.stats.gamesWon}</strong></div>
          <div class="profile-quick-stat"><span>Винрейт</span><strong>${winRate}%</strong></div>
          <div class="profile-quick-stat"><span>Серия</span><strong>${p.stats.winStreak}</strong></div>
          <div class="profile-quick-stat"><span>Коллекция</span><strong>${uniq}/${total}</strong></div>
          <div class="profile-quick-stat"><span>Друзей</span><strong>${friendsCount}</strong></div>
        </div>
      </section>

      <nav class="profile-tabs" role="tablist" aria-label="Разделы профиля">
        ${tabBtn('overview', 'Обзор')}
        ${tabBtn('social', 'Сообщество', (reqCount + giftsTrades) > 0 ? (reqCount + giftsTrades) : '')}
        ${tabBtn('messages', 'Сообщения', totalUnread > 0 ? totalUnread : '')}
        ${tabBtn('account', 'Аккаунт')}
      </nav>

      <div class="profile-tab-content">
        ${activePanel}
      </div>
    </div>
  `;
}

/* ───────────────── Online / Room (DOM, delegated to DomOnline) ───────────────── */

function renderOnline(): void {
  renderOnlinePage();
}

function renderRoom(): void {
  renderRoomPage();
}

function renderMatch(): void {
  // Local match is rendered/managed by DomLocalMatch; keep placeholder if empty
  const host = $('page-match');
  if (!host) return;
  if (!host.innerHTML.trim()) {
    host.innerHTML = `
      <div class="page-head">
        <div><p class="eyebrow">Портал / Матч</p><h1 class="page-title">${icon('sword', 28)}<span>Матч</span></h1><p class="page-lead">Выбери ставку и режим в лобби, чтобы начать локальный матч.</p></div>
        <div class="page-actions"><button class="cta cta-primary" data-action="go-view" data-view="lobby">${icon('lobby', 16)}<span>В лобби</span></button></div>
      </div>
      <div class="page-hero-band">${icon('target', 16)}<span>Арена готова: выбери параметры и начни партию</span></div>
      <div class="portal-card"><div class="empty-note"><img src="/assets/portal/empty-state-yard.webp" alt="" class="empty-state-art" loading="lazy" decoding="async" onerror="this.remove()">${icon('info', 14)} Матч ещё не запущен. Выбери стопку в лобби и начни игру.</div></div>`;
  }
}

/* ───────────────── Modals (achievements/settings) ───────────────── */

function openAchievementsModal(): void {
  const p = session.profile;
  const body = ACHIEVEMENTS.map((a) => {
    const ok = p.achievements.includes(a.id);
    return `<div class="list-card ${ok ? '' : 'is-dim'}"><div class="list-card-main"><strong>${ok ? '🏅' : '🔒'} ${esc(a.name)}</strong><div class="muted">${esc(a.desc)}</div></div><div class="list-card-actions"><span class="badge-inline">${ok ? 'получено' : `+${a.reward}`}</span></div></div>`;
  }).join('');
  openSimpleModal('Достижения', `<div class="list-cards modal-scroll">${body}</div>`);
}

function openSettingsModal(): void {
  const s = getSettings();
  openSimpleModal('Настройки', `
    <div class="settings-list">
      <div class="setting-row"><span>Звук</span><button class="cta cta-secondary small" data-action="toggle-sound">${s.muted ? 'Выкл' : 'Вкл'}</button></div>
      <div class="setting-row"><span>Анимации</span><button class="cta cta-secondary small" data-action="toggle-motion">${s.reduceMotion ? 'Меньше' : 'Полные'}</button></div>
      <div class="setting-row"><span>Подсказки</span><button class="cta cta-secondary small" data-action="toggle-tips">${s.tooltips ? 'Вкл' : 'Выкл'}</button></div>
      <div class="setting-row"><span>Размер UI</span><button class="cta cta-secondary small" data-action="cycle-size">${esc(s.uiSize)}</button></div>
      <div class="setting-row"><span>Тема стола</span><button class="cta cta-secondary small" data-action="cycle-table-theme">${esc(tableThemeLabel(s.tableTheme))}</button></div>
      <div class="setting-row"><span>Полный экран</span><button class="cta cta-secondary small" data-action="toggle-fullscreen">${isFullscreen() ? 'Выйти' : 'Войти'}</button></div>
    </div>`);
}

function openGiftsModal(): void {
  const loginCal = getLoginCalendarView(session.profile);
  const nextCalReward = loginCal.nextDay ? loginCal.rewards[loginCal.nextDay - 1] : null;
  const loginCalBtnLabel = loginCal.canClaim ? `Забрать (день ${loginCal.nextDay})` : 'Уже получено сегодня';
  const loginCalRewardText = nextCalReward
    ? [nextCalReward.coins ? `+${nextCalReward.coins} 🪙` : '', nextCalReward.packs ? `+${nextCalReward.packs} пак${nextCalReward.packs === 1 ? '' : (nextCalReward.packs >= 2 && nextCalReward.packs <= 4 ? 'а' : 'ов')} фишек` : ''].filter(Boolean).join(' · ')
    : 'Завтра — следующий подарок';
  const loginCalNotice = loginCal.welcomeBack
    ? 'С возвращением! Долгое отсутствие — начат новый календарь подарков.'
    : loginCal.expiredReset
      ? 'Предыдущий календарь закрылся (прошло 45 дней) — начат новый.'
      : '';
  openSimpleModal('Подарок каждый день', `
    <div class="modal-scroll gifts-modal">
      <p class="muted" style="margin:0 0 12px">Заходи каждый день и забирай подарок, всего 30. Пропуск дня не сбрасывает прогресс. Календарь действует 45 дней с начала цикла, после долгого отсутствия (7+ дней) начинается новый.</p>
      ${loginCalNotice ? `<div class="calendar-notice">${icon('info', 14)}<span>${esc(loginCalNotice)}</span></div>` : ''}
      <div class="login-calendar-claimbar" style="margin-bottom:12px">
        <div>
          <div class="login-calendar-today-label">${loginCal.canClaim ? `Сегодня: день ${loginCal.nextDay}` : 'Сегодня подарок уже получен'}</div>
          <div class="muted">${loginCalRewardText}${loginCal.daysUntilExpiry !== null ? ` · до закрытия цикла: ${loginCal.daysUntilExpiry} дн.` : ''} · собрано ${loginCal.index}/30${loginCal.cycle > 0 ? ` · цикл ${loginCal.cycle + 1}` : ''}</div>
        </div>
        <button class="cta ${loginCal.canClaim ? 'cta-primary' : 'cta-ghost'}" data-action="claim-daily" ${loginCal.canClaim ? '' : 'disabled'}>${icon('gift', 14)}<span>${loginCalBtnLabel}</span></button>
      </div>
      <div class="login-calendar-grid" aria-label="Календарь подарков на 30 дней">
        ${loginCal.days.map((d) => {
          const parts: string[] = [];
          if (d.reward.coins) parts.push(`<span>+${d.reward.coins} 🪙</span>`);
          if (d.reward.packs) parts.push(`<span>+${d.reward.packs} ${d.reward.packs === 1 ? 'пак' : (d.reward.packs >= 2 && d.reward.packs <= 4 ? 'пака' : 'паков')}</span>`);
          if ((d.reward.bonusPacks ?? 0) > 0) parts.push(`<span class="lc-bonus">+${d.reward.bonusPacks} бонус</span>`);
          const icons: string[] = [];
          if (d.reward.packs) icons.push('<span class="lc-icon lc-icon-pack" title="Пак фишек" aria-hidden="true">🎴</span>');
          if (d.reward.coins) icons.push('<span class="lc-icon" title="Монеты">🪙</span>');
          const cls = ['login-calendar-day', d.claimed ? 'is-claimed' : '', d.today ? 'is-today' : '', d.claimable ? 'is-claimable' : '', d.locked ? 'is-locked' : '', d.reward.big ? 'is-big' : ''].filter(Boolean).join(' ');
          return `<div class="${cls}">
            <span class="lc-num">День ${d.day}</span>
            <span class="lc-icons">${icons.join('')}</span>
            <span class="lc-reward">${parts.join('')}</span>
            ${d.claimed ? '<span class="lc-status">✓</span>' : d.claimable ? '<span class="lc-status">Забрать</span>' : ''}
          </div>`;
        }).join('')}
      </div>
    </div>
  `);
}

function openRulesModal(): void {
  openSimpleModal('Правила и механики', `
    <div class="modal-scroll rules-modal">
      <section class="rules-section">
        <h4>Как проходит партия (сотки / фишки)</h4>
        <img class="rules-illustration" src="/assets/ui/rules-stack.webp" alt="Схема: стопка и ход партии" loading="lazy" decoding="async" onerror="this.remove()">
        <ul class="rules-bullets">
          <li><b>Стопка:</b> каждый игрок кладёт поровну фишек изображением вниз. Обычно 5+5 (всего 10), в игре доступны стопки 6–14 фишек.</li>
          <li><b>Ход по очереди:</b> игрок бьёт по стопке, пытаясь перевернуть фишки.</li>
          <li><b>С битой:</b> выбери точку на стопке (прицел) и силу удара (зажми и отпусти в нужный момент).</li>
          <li><b>Без биты:</b> точка не выбирается — подбрось стопку с нужной силой.</li>
          <li><b>Результат удара:</b> все фишки, которые легли <b>лицом вверх</b>, забирает ударивший игрок (где бы на столе они ни оказались). Остальные возвращаются в стопку рубашкой вверх.</li>
          <li><b>Конец партии:</b> игра продолжается, пока стопка не опустеет (или не достигнут лимит ходов). Побеждает тот, у кого больше выбитых фишек.</li>
          <li><b>Время на ход:</b> ${TURN_SECONDS} секунд. Если время вышло — ход выполняется автоматически.</li>
        </ul>
      </section>

      <section class="rules-section">
        <h4>Спец-удары (CHIPS)</h4>
        <img class="rules-illustration" src="/assets/ui/rules-aim-power.webp" alt="Схема: прицел и сила удара" loading="lazy" decoding="async" onerror="this.remove()">
        <ul class="rules-bullets">
          <li>Спец-удар оплачивается <b>уже выбитыми фишками</b>: они возвращаются в стопку рубашкой вверх (стоимость позиции, а не монет).</li>
          <li><b>Точный удар:</b> усиливает попадание в выбранную зону (гарантирует минимум переворотов у прицела).</li>
          <li><b>Отбой:</b> твой удар ослабляет следующий удар соперника.</li>
          <li><b>Двойной удар:</b> два удара за один ход.</li>
          <li>Если промахнуться (ничего не перевернулось), следующий игрок получает бонус к следующему удару («переход»/фокус).</li>
        </ul>
      </section>

      <section class="rules-section">
        <h4>Режим «Бита (тренировка)»</h4>
        <ul class="rules-bullets">
          <li>Игра против бота: по 15 фишек у каждого (30 в стопке), все рубашкой вверх, ход по очереди.</li>
          <li>На своём ходу останови бегунок прицела: чем ближе к центру, тем выше точность. На точность влияет «дрожь руки» (случайный фактор).</li>
          <li>Шанс перевернуть каждую фишку в ударе: <b>8% + 55% × точность</b>.</li>
          <li>Первый удар партии (любой стороны) переворачивает не больше 10 фишек.</li>
          <li>Конец партии: стопка пуста, сделано 30 ударов, или кто-то набрал 16 переворотов (больше половины) — победа по переворотам.</li>
          <li><b>Награды и попытки (адаптация):</b> 3 попытки с наградой в сутки (победа/поражение тратят попытку, ничья — нет). Победа даёт награду, ничья даёт бонусную награду.</li>
        </ul>
      </section>

      <section class="rules-section">
        <h4>Ставка набора и режимы</h4>
        <ul class="rules-bullets">
          <li><b>На кон идёт набор:</b> в локальной игре против ИИ проигравший отдаёт по одной фишке каждого вида, участвовавшего в стопке (по правилам набора).</li>
          <li><b>Новички:</b> в первых матчах новичка набор на кону не разыгрывается (безопасные матчи).</li>
          <li><b>Режимы:</b> против ИИ, вдвоём на одном устройстве (хотсит), онлайн-столы/комнаты (при доступном сервере).</li>
        </ul>
      </section>

      <section class="rules-section">
        <h4>Ежедневные награды и активности</h4>
        <ul class="rules-bullets">
          <li><b>Подарок каждый день:</b> календарь на 30 дней, 1 подарок в сутки. Пропущенный день не сжигает прогресс — продолжишь с того же места.</li>
          <li><b>Цикл календаря:</b> после 30-го дня начинается новый календарь. Календарь закрывается через <b>45 дней</b> с начала цикла, если не собран вовремя.</li>
          <li><b>С возвращением:</b> если не заходить 7+ дней, начинается новый календарь с приветствием.</li>
          <li><b>Новичкам:</b> в первом календаре новичка к подаркам 2-го и 3-го дня добавляется бонусный пак фишек.</li>
          <li><b>Колесо фортуны:</b> 1 бесплатный спин в сутки. Шансы: 10 паков — 5%, 3 пака — 10%, 1 пак — 15%, пусто — 70%.</li>
          <li><b>Задания дня:</b> ежедневные задания с прогрессом и наградами (обновляются каждый день).</li>
        </ul>
      </section>

      <section class="rules-section">
        <h4>Коллекция, прогресс и экономика</h4>
        <ul class="rules-bullets">
          <li><b>Фишки и коллекция:</b> выбитые и полученные из паков фишки пополняют коллекцию и серии.</li>
          <li><b>Биты:</b> экипируй биту для ударов; биты можно покупать, крафтить и улучшать (кузница/маркет).</li>
          <li><b>Дубликаты:</b> лишние фишки можно продавать или обменять в мастерской фишек (3 дубля → случайная недостающая фишка выбранной серии).</li>
          <li><b>Достижения и серии:</b> дают награды за прогресс (победы, коллекция, активность и т.д.).</li>
        </ul>
      </section>

      <div class="muted" style="margin-top:8px">Правила и механики описаны для текущей версии CHIPS.</div>
    </div>
  `);
}

function openSimpleModal(title: string, innerHtml: string): void {
  closeModal();
  const wrap = document.createElement('div');
  wrap.id = 'dom-generic-modal';
  wrap.className = 'dom-modal is-open';
  wrap.innerHTML = `<div class="dom-modal-card"><div class="modal-head"><h3>${esc(title)}</h3><button class="icon-btn small" data-action="close-modal">✕</button></div>${innerHtml}</div>`;
  wrap.addEventListener('click', (e) => { if (e.target === wrap) closeModal(); });
  document.body.appendChild(wrap);
}

function closeModal(): void {
  $('dom-generic-modal')?.remove();
}

/* ───────────────── Auth ───────────────── */

const AUTH_STORAGE_KEY = 'chips:registered_v1';
function markRegistered(v = true): void {
  try { if (v) localStorage.setItem(AUTH_STORAGE_KEY, '1'); else localStorage.removeItem(AUTH_STORAGE_KEY); } catch { /* ignore */ }
}
function syncAuthForm(): void {
  const name = (session.profile?.name || '').trim();
  const login = $('auth-login-name') as HTMLInputElement | null;
  const reg = $('auth-register-name') as HTMLInputElement | null;
  if (login && !login.value) login.value = name && name !== 'Игрок' ? name : '';
  if (reg && !reg.value) reg.value = name && name !== 'Игрок' ? name : '';
}
function switchAuthTab(tab: 'login' | 'register'): void {
  const isLogin = tab === 'login';
  const tl = $('auth-tab-login');
  const tr = $('auth-tab-register');
  const pl = $('auth-panel-login');
  const pr = $('auth-panel-register');
  tl?.classList.toggle('is-active', isLogin);
  tr?.classList.toggle('is-active', !isLogin);
  tl?.setAttribute('aria-selected', isLogin ? 'true' : 'false');
  tr?.setAttribute('aria-selected', !isLogin ? 'true' : 'false');
  if (pl) { pl.classList.toggle('is-active', isLogin); (pl as HTMLElement).hidden = !isLogin; }
  if (pr) { pr.classList.toggle('is-active', !isLogin); (pr as HTMLElement).hidden = isLogin; }
}
function completeAuth(nameRaw: string): void {
  const name = (nameRaw || '').trim().slice(0, 24) || 'Игрок';
  session.profile.name = name;
  session.save();
  markRegistered(true);
  try {
    net().disconnect();
    net().connect({
      name: session.profile.name,
      bitaId: session.profile.equippedBita,
      bitaLevel: bitaLevel(session.profile, session.profile.equippedBita),
    });
  } catch { /* ignore */ }
  try { (window as any).CHIPS_PORTAL?.refresh?.(); } catch { /* ignore */ }
  (window as any).CHIPS_PORTAL?.go('home');
  showToast(`Добро пожаловать, ${name}!`, 'ok');
}

/* ───────────────── Actions / events ───────────────── */

async function handleAction(action: string, el: HTMLElement): Promise<void> {
  try {
    switch (action) {
      case 'auth-switch': {
        const tab = (el.dataset.tab === 'register' ? 'register' : 'login') as 'login' | 'register';
        switchAuthTab(tab);
        break;
      }
      case 'auth-login-submit': {
        const input = $('auth-login-name') as HTMLInputElement | null;
        const fallback = (session.profile?.name || '').trim();
        const name = (input?.value || fallback || '').trim();
        if (!name) { showToast('Введи никнейм для входа', 'err'); input?.focus(); break; }
        completeAuth(name);
        break;
      }
      case 'auth-register-submit': {
        const input = $('auth-register-name') as HTMLInputElement | null;
        const name = (input?.value || '').trim();
        if (!name) { showToast('Введи никнейм для регистрации', 'err'); input?.focus(); break; }
        if (name.length < 2) { showToast('Никнейм слишком короткий', 'err'); input?.focus(); break; }
        completeAuth(name);
        break;
      }
      case 'go-view': {
        const view = el.dataset.view;
        if (view) (window as any).CHIPS_PORTAL?.go(view);
        break;
      }
      case 'profile-tab': {
        const tab = (el.dataset.tab as ProfileTab) || 'overview';
        if (tab === 'overview' || tab === 'social' || tab === 'messages' || tab === 'account') profileTab = tab;
        renderProfile();
        break;
      }
      case 'profile-friend-add': {
        const input = $('profile-friend-name') as HTMLInputElement | null;
        const raw = (input?.value || '').trim();
        const query = raw.replace(/^@+/, '').trim();
        const isIdLike = /^#?[0-9a-fA-F]{6,}$/i.test(query) || /^(web:|tg:)/i.test(query);
        const name = isIdLike ? query : normalizeFriendName(query);
        if (!name) { showToast('Введите ник, ID или код друга', 'err'); input?.focus(); break; }
        let sentRequest = false;
        if (net().status === 'online') {
          try {
            const res = await net().friendRequest({ toName: name, toQuery: query });
            if (res && !(res as any).error) {
              sentRequest = true;
              const auto = !!(res as any).autoAccepted;
              showToast(auto ? `Теперь вы друзья: ${name}` : `Заявка отправлена: ${name}`, auto ? 'ok' : 'info');
              if (input) input.value = '';
              try { await net().friendsSync(); } catch {}
            } else {
              const code = String((res as any)?.error || '');
              if (code === 'already_friends' || code === 'already_requested') {
                showToast(errorText(code), 'info');
                sentRequest = true;
                if (input) input.value = '';
              } else if (code === 'self_action') {
                showToast('Нельзя добавить себя в друзья', 'info');
                sentRequest = true;
              } else if (code === 'account_not_found') {
                // fallback to local
              } else if (code) {
                showToast(errorText(code), 'err');
                sentRequest = true;
              }
            }
          } catch { /* fallback */ }
        }
        if (!sentRequest) {
          const lres = addFriend(session.profile, name);
          if (lres.ok) { showToast(`Добавлен локально: ${name}`, 'ok'); if (input) input.value = ''; }
          else if (lres.reason === 'self') showToast('Нельзя добавить себя в друзья', 'info');
          else if (lres.reason === 'exists') showToast('Уже в друзьях', 'info');
          else showToast('Не удалось добавить', 'err');
        }
        saveAndRefresh();
        renderFriends();
        renderLeaderboard();
        renderProfile();
        break;
      }
      case 'profile-edit-name': {
        const current = esc(session.profile?.name || 'Игрок');
        openSimpleModal('Изменить никнейм', `
          <div class="modal-form">
            <label class="auth-field">
              <span class="auth-label">Никнейм</span>
              <input id="profile-name-input" class="auth-input" type="text" maxlength="24" value="${current}" placeholder="Твой ник в игре" autocomplete="nickname">
            </label>
            <div class="modal-actions">
              <button class="cta cta-ghost" data-action="close-modal">Отмена</button>
              <button class="cta cta-primary" data-action="profile-save-name">Сохранить</button>
            </div>
          </div>`);
        window.setTimeout(() => {
          const input = $('profile-name-input') as HTMLInputElement | null;
          if (input) { input.focus(); input.select(); }
        }, 0);
        break;
      }
      case 'profile-save-name': {
        const input = $('profile-name-input') as HTMLInputElement | null;
        const name = (input?.value || '').trim().slice(0, 24);
        if (!name) { showToast('Введи никнейм', 'err'); input?.focus(); break; }
        if (name.length < 2) { showToast('Никнейм слишком короткий', 'err'); input?.focus(); break; }
        session.profile.name = name;
        session.save();
        try {
          net().disconnect();
          net().connect({
            name: session.profile.name,
            bitaId: session.profile.equippedBita,
            bitaLevel: bitaLevel(session.profile, session.profile.equippedBita),
          });
        } catch { /* ignore */ }
        closeModal();
        showToast('Никнейм обновлён', 'ok');
        saveAndRefresh();
        break;
      }
      case 'auth-logout': {
        if (!window.confirm('Выйти из профиля? Откроется экран входа/регистрации. Данные на устройстве сохранятся.')) break;
        markRegistered(false);
        try { net().disconnect(); } catch { /* ignore */ }
        try { (window as any).CHIPS_PORTAL?.go('auth'); } catch { window.location.reload(); }
        syncAuthForm();
        showToast('Вы вышли из профиля', 'info');
        break;
      }
      case 'lobby-open-play':
      case 'lobby-start': {
        // start DOM local match (set/stack rules; newbie-safe matches have no set penalty)
        try { destroyLocalMatch(); } catch { /* ignore */ }
        try { destroyBitaMatch(); } catch { /* ignore */ }
        try { destroyPuzzleMatch(); } catch { /* ignore */ }
        startLocalMatch(lobbyStackPerPlayer, lobbyVsAI);
        break;
      }
      case 'lobby-start-bita': {
        try { destroyLocalMatch(); } catch { /* ignore */ }
        try { destroyBitaMatch(); } catch { /* ignore */ }
        try { destroyPuzzleMatch(); } catch { /* ignore */ }
        startBitaMatch();
        break;
      }
      case 'open-puzzles': {
        try { destroyPuzzleMatch(); } catch { /* ignore */ }
        try { closeDistrictModal(); } catch {}
        try { closeTournamentsModal(); } catch {}
        openPuzzlesModal();
        break;
      }
      case 'open-district': {
        try { destroyPuzzleMatch(); } catch { /* ignore */ }
        try { closeTournamentsModal(); } catch {}
        openDistrictModal();
        break;
      }
      case 'open-tournaments': {
        try { destroyPuzzleMatch(); } catch { /* ignore */ }
        try { closeDistrictModal(); } catch {}
        openTournamentsModal();
        break;
      }
      case 'district-start':
      case 'tournament-info': {
        if (action.startsWith('district')) handleDistrictAction(action, el);
        else handleTournamentsAction(action, el);
        break;
      }
      case 'lobby-stake': {
        const v = Number(el.dataset.value);
        if (Number.isFinite(v)) { lobbyStackPerPlayer = v; lobbyStake = v; renderLobby(); }
        break;
      }
      case 'lobby-mode': {
        lobbyVsAI = el.dataset.value !== 'hotseat';
        renderLobby();
        break;
      }
      case 'claim-daily': {
        const giftsOpen = !!document.getElementById('dom-generic-modal')?.querySelector('.gifts-modal');
        const res = claimDaily(session.profile, session.rng);
        if (!res.ok) {
          const h = Math.floor((res.waitMs || 0) / 3600000);
          const m = Math.floor(((res.waitMs || 0) % 3600000) / 60000);
          const prefix = res.welcomeBack ? 'С возвращением! ' : res.expiredReset ? 'Календарь обновился. ' : '';
          showToast(prefix + (res.waitMs ? `Сегодня подарок уже получен. Новый — через ${h}ч ${m}мин` : 'Подарок пока недоступен'), 'info');
          audio.error?.();
        } else {
          const parts: string[] = [];
          if (res.coins) parts.push(`+${res.coins} 🪙`);
          if (res.packs) parts.push(`+${res.packs} ${res.packs === 1 ? 'пак' : (res.packs >= 2 && res.packs <= 4 ? 'пака' : 'паков')} фишек`);
          if (!parts.length && res.chipsGranted) parts.push(`+${res.chipsGranted} фишек`);
          if (res.bonusPacks) parts.push(`+${res.bonusPacks} бонус новичка`);
          const prefix = res.welcomeBack ? 'С возвращением! ' : res.expiredReset ? 'Новый календарь: ' : '';
          const tail = res.completedCycle ? ' Календарь завершён — завтра начнётся новый!' : ` (день ${res.day}/30)`;
          showToast(`${prefix}Подарок получен: ${parts.join(' · ') || 'награда'}${tail}`, 'ok');
          audio.coin?.();
        }
        saveAndRefresh();
        if (giftsOpen) openGiftsModal();
        break;
      }
      case 'spin-wheel': {
        const res = spinWheel(session.profile, session.rng);
        if (!res.ok) {
          const h = Math.floor((res.waitMs || 0) / 3600000);
          const m = Math.floor(((res.waitMs || 0) % 3600000) / 60000);
          showToast(res.waitMs ? `Колесо уже крутили сегодня. Новый спин через ${h}ч ${m}мин` : 'Спин сейчас недоступен', 'info');
          audio.error?.();
        } else if (res.prize?.kind === 'packs') {
          const packs = res.packs ?? res.prize.packs ?? 0;
          showToast(`Колесо: +${packs} ${packs === 1 ? 'пак' : (packs >= 2 && packs <= 4 ? 'пака' : 'паков')} фишек (+${res.chipsGranted ?? res.prize.chipsGranted ?? 0})`, 'ok');
          audio.win?.();
        } else if (res.prize?.kind === 'nothing') {
          showToast('Колесо: пусто. Попробуй завтра!', 'info');
        } else if (res.prize?.kind === 'chips') {
          showToast(`Колесо: +${res.prize.amount} 🪙${res.prize.jackpot ? ' ДЖЕКПОТ!' : ''}`, 'ok');
          audio.win?.();
        } else if (res.prize?.kind === 'chip') {
          const c = getChip(res.prize.defId);
          showToast(`Колесо: ${c.face} ${c.name}`, 'ok');
          audio.rare?.();
        }
        saveAndRefresh();
        break;
      }
      case 'claim-quest': {
        const id = el.dataset.id || '';
        const res = claimQuest(session.profile, id);
        if (res.ok) { showToast(`Задание выполнено: +${res.reward} 🪙`, 'ok'); audio.coin?.(); }
        else { showToast('Нельзя забрать награду', 'err'); audio.error?.(); }
        saveAndRefresh();
        break;
      }
      case 'open-achievements': openAchievementsModal(); break;
      case 'open-rules': openRulesModal(); break;
      case 'open-gifts': openGiftsModal(); break;
      case 'open-settings': openSettingsModal(); break;
      case 'close-modal': closeModal(); break;
      case 'reset-progress': {
        if (window.confirm('Сбросить весь прогресс? Это действие нельзя отменить.')) {
          session.reset(); saveAndRefresh(); showToast('Прогресс сброшен', 'info');
        }
        break;
      }
      case 'toggle-sound': {
        unlockAudio();
        const muted = toggleMuted();
        if (!muted) { try { audio.click?.(); } catch {} }
        openSettingsModal();
        showToast(muted ? 'Звук выключен' : 'Звук включен', 'ok');
        break;
      }
      case 'toggle-motion': {
        const s = updateSettings({ reduceMotion: !getSettings().reduceMotion });
        openSettingsModal();
        showToast(s.reduceMotion ? 'Анимации: уменьшены' : 'Анимации: полные', 'ok');
        break;
      }
      case 'toggle-tips': {
        const s = updateSettings({ tooltips: !getSettings().tooltips });
        openSettingsModal();
        showToast(s.tooltips ? 'Подсказки включены' : 'Подсказки выключены', 'ok');
        break;
      }
      case 'cycle-size': {
        const size = cycleUiSize();
        const label = size === 'compact' ? 'компактный' : size === 'large' ? 'крупный' : 'обычный';
        openSettingsModal();
        showToast(`Размер интерфейса: ${label}`, 'ok');
        break;
      }
      case 'cycle-table-theme': {
        const theme = cycleTableTheme();
        openSettingsModal();
        showToast(`Тема стола: ${tableThemeLabel(theme)}`, 'ok');
        break;
      }
      case 'toggle-fullscreen': {
        try { await toggleFullscreen(); } catch {}
        await new Promise<void>((resolve) => {
          let done = false;
          const finish = () => { if (done) return; done = true; document.removeEventListener('fullscreenchange', finish); resolve(); };
          document.addEventListener('fullscreenchange', finish, { once: true });
          window.setTimeout(finish, 250);
        });
        openSettingsModal();
        showToast(isFullscreen() ? 'Полноэкранный режим включен' : 'Полноэкранный режим выключен', 'ok');
        break;
      }
      case 'collection-filter': { collectionFilter = (el.dataset.filter as any) || 'all'; renderCollection(); break; }
      case 'buy-bita': {
        const res = buyBita(session.profile, el.dataset.id || '');
        showToast(res.ok ? 'Бита куплена' : res.reason === 'poor' ? 'Недостаточно фишек' : 'Нельзя купить', res.ok ? 'ok' : 'err');
        if (res.ok) audio.coin?.(); else audio.error?.();
        saveAndRefresh(); break;
      }
      case 'equip-bita': { equipBita(session.profile, (el.dataset.id || '') || null); saveAndRefresh(); showToast('Снаряжение обновлено', 'ok'); break; }
      case 'upgrade-bita': {
        const res = upgradeBita(session.profile, el.dataset.id || '');
        showToast(res.ok ? 'Бита улучшена' : 'Не удалось улучшить', res.ok ? 'ok' : 'err');
        saveAndRefresh(); break;
      }
      case 'craft-bita': {
        const res = craftBita(session.profile, el.dataset.id || '');
        showToast(res.ok ? 'Бита создана в кузнице' : 'Недостаточно очков или ошибка', res.ok ? 'ok' : 'err');
        saveAndRefresh(); break;
      }
      case 'sell-chip': {
        const r = sellChip(session.profile, el.dataset.id || '', 1);
        if (r.sold > 0) {
          questEvent(session.profile, 'sells', r.sold);
          showToast(`Продано: +${r.credited} 🪙`, 'ok');
          audio.coin?.();
        } else {
          showToast('Нечего продавать', 'err');
        }
        saveAndRefresh(); break;
      }
      case 'craft-missing-chip': {
        const res = craftMissingChip(session.profile, el.dataset.id || '', session.rng);
        if (res.ok) {
          const chip = getChip(res.defId);
          showToast(`Мастерская: получена фишка ${chip.face} ${chip.name}`, 'ok');
          audio.rare?.();
        } else {
          const msg = res.reason === 'no_duplicates' ? `Нужно ${CHIP_CRAFT_DUP_COST} дубля` : res.reason === 'complete' ? 'Серия уже собрана' : 'Не удалось создать фишку';
          showToast(msg, 'err');
          audio.error?.();
        }
        saveAndRefresh();
        break;
      }
      case 'buy-pack': {
        showToast('Покупка паков доступна в онлайн/Telegram-режиме', 'info');
        break;
      }
      case 'refresh-global-lb': { await loadGlobalLeaderboard(); renderLeaderboard(); showToast('Глобальный рейтинг обновлён', globalLbLoaded ? 'ok' : 'info'); break; }
      case 'lb-tab': {
        const tab = el.dataset.tab === 'friends' ? 'friends' : 'all';
        leaderboardTab = tab;
        renderLeaderboard();
        break;
      }
      case 'friend-add': {
        const name = el.dataset.name || '';
        const res = addFriend(session.profile, name);
        if (res.ok) showToast(`Добавлен в друзья: ${normalizeFriendName(name)}`, 'ok');
        else if (res.reason === 'self') showToast('Нельзя добавить себя в друзья', 'info');
        else if (res.reason === 'exists') showToast('Уже в друзьях', 'info');
        else showToast('Не удалось добавить друга', 'err');
        saveAndRefresh();
        renderLeaderboard();
        break;
      }
      case 'friend-add-input': {
        const input = $('friend-name-input') as HTMLInputElement | null;
        const name = (input?.value || '').trim();
        const res = addFriend(session.profile, name);
        if (res.ok) { showToast(`Добавлен в друзья: ${normalizeFriendName(name)}`, 'ok'); if (input) input.value = ''; }
        else if (res.reason === 'self') showToast('Нельзя добавить себя в друзья', 'info');
        else if (res.reason === 'exists') showToast('Уже в друзьях', 'info');
        else showToast('Введите ник игрока', 'err');
        saveAndRefresh();
        renderLeaderboard();
        break;
      }
      case 'friend-remove': {
        const name = el.dataset.name || '';
        const ok = removeFriend(session.profile, name);
        showToast(ok ? `Удалён из друзей: ${normalizeFriendName(name)}` : 'Не найден в друзьях', ok ? 'info' : 'err');
        saveAndRefresh();
        renderLeaderboard();
        break;
      }
      case 'claim-season-top-reward': {
        const res = claimSeasonTopReward(session.profile);
        if (res.ok && res.reward) {
          showToast(`Награда за ${res.tier?.label || 'топ'}: +${res.reward} 🪙`, 'ok');
          audio.coin?.();
        } else if (res.reason === 'already') {
          showToast('Награда за этот сезон уже получена', 'info');
        } else if (res.reason === 'matches') {
          showToast(`Нужно сыграть минимум ${SEASON_TOP_MIN_MATCHES} матчей`, 'info');
        } else {
          showToast('Пока нет места в топ-10 локального рейтинга', 'info');
        }
        saveAndRefresh();
        renderLeaderboard();
        break;
      }

      case 'friends-add-open': {
        openSimpleModal('Добавить друга', `
          <div class="modal-form">
            <label class="auth-field">
              <span class="auth-label">Ник, ID аккаунта или код друга</span>
              <input id="friend-add-modal-input" class="auth-input" type="text" maxlength="64" placeholder="Например, @misha, #A1B2C3D4 или web:...">
            </label>
            <p class="muted" style="margin:0 0 8px">Можно указать ник, публичный код (например #A1B2C3D4) или идентификатор аккаунта. Если аккаунт найден онлайн — отправится заявка в друзья, иначе добавим локально по нику.</p>
            <div class="modal-actions">
              <button class="cta cta-ghost" data-action="close-modal">Отмена</button>
              <button class="cta cta-primary" data-action="friend-add-modal-submit">Добавить / отправить заявку</button>
            </div>
          </div>`);
        window.setTimeout(() => ($('friend-add-modal-input') as HTMLInputElement | null)?.focus(), 0);
        break;
      }
      case 'friend-add-modal-submit': {
        const input = $('friend-add-modal-input') as HTMLInputElement | null;
        const raw = (input?.value || '').trim();
        const query = raw.replace(/^@+/, '').trim();
        const isIdLike = /^#?[0-9a-fA-F]{6,}$/i.test(query) || /^(web:|tg:)/i.test(query);
        const name = isIdLike ? query : normalizeFriendName(query);
        if (!name) { showToast('Введите ник, ID или код друга', 'err'); input?.focus(); break; }
        let sentRequest = false;
        if (net().status === 'online') {
          try {
            const res = await net().friendRequest({ toName: name, toQuery: query });
            if (res && !(res as any).error) {
              sentRequest = true;
              const auto = !!(res as any).autoAccepted;
              showToast(auto ? `Теперь вы друзья: ${name}` : `Заявка отправлена: ${name}`, auto ? 'ok' : 'info');
              closeModal();
              try { await net().friendsSync(); } catch {}
            } else {
              const code = String((res as any)?.error || '');
              if (code === 'already_friends' || code === 'already_requested') {
                showToast(errorText(code), 'info'); closeModal();
              } else if (code === 'self_action') {
                showToast('Нельзя добавить себя в друзья', 'info');
              } else if (code === 'account_not_found') {
                // fallback to local
              } else if (code) {
                showToast(errorText(code), 'err');
              }
            }
          } catch { /* fallback */ }
        }
        if (!sentRequest) {
          // local fallback
          const lres = addFriend(session.profile, name);
          if (lres.ok) { showToast(`Добавлен локально: ${name}`, 'ok'); closeModal(); }
          else if (lres.reason === 'self') showToast('Нельзя добавить себя в друзья', 'info');
          else if (lres.reason === 'exists') showToast('Уже в друзьях', 'info');
          else showToast('Не удалось добавить', 'err');
        }
        saveAndRefresh();
        renderFriends();
        renderLeaderboard();
        break;
      }
      case 'friends-pill': {
        const pill = (el.dataset.pill as 'all' | 'online' | 'requests' | 'trades') || 'all';
        friendsPill = pill;
        renderFriends();
        break;
      }
      case 'copy-my-id': {
        const val = (el.dataset.copy || meAccountId() || formatAccountTag(null, meAccountId()) || '').trim();
        if (!val) { showToast('ID аккаунта недоступен', 'err'); break; }
        try {
          if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(val);
          else window.prompt('Скопируй ID аккаунта:', val);
          showToast('ID аккаунта скопирован', 'ok');
        } catch {
          try { window.prompt('Скопируй ID аккаунта:', val); } catch {}
          showToast('Не удалось скопировать автоматически', 'info');
        }
        break;
      }
      case 'friends-referral-share': {
        try {
          const online = getOnlineState();
          const room = online.room;
          if (room) {
            const bot = net().serverConfig?.botUsername || '';
            const how = await shareRoom(room.id, bot, `Зайди за мой стол «${room.name}» в CHIPS! 🎲 Код: ${room.id}`);
            if (how === 'clipboard') showToast('Ссылка на комнату скопирована 📋', 'ok');
            else showToast('Приглашение отправлено', 'ok');
          } else {
            const url = window.location.origin + window.location.pathname;
            const text = 'Залетай во двор в CHIPS — играем в сотки онлайн!';
            if (navigator.share) {
              await navigator.share({ title: 'CHIPS', text, url });
              showToast('Приглашение отправлено', 'ok');
            } else if (navigator.clipboard?.writeText) {
              await navigator.clipboard.writeText(`${text} ${url}`);
              showToast('Ссылка скопирована 📋', 'ok');
            } else {
              window.prompt('Скопируй ссылку:', url);
            }
          }
        } catch {
          showToast('Не удалось поделиться ссылкой', 'err');
        }
        break;
      }
      case 'friends-create-room': {
        (window as any).CHIPS_PORTAL?.go('online');
        try {
          if (net().status !== 'online' && net().status !== 'connecting') {
            net().connect({ name: session.profile.name, bitaId: session.profile.equippedBita, bitaLevel: bitaLevel(session.profile, session.profile.equippedBita) });
          }
        } catch { /* ignore */ }
        window.setTimeout(() => { $('online-create-modal')?.classList.add('is-open'); }, 80);
        break;
      }
      case 'friends-join-code': {
        const input = $('friends-join-code') as HTMLInputElement | null;
        const code = (input?.value || '').trim().toUpperCase();
        if (!code) { showToast('Введите код комнаты', 'err'); input?.focus(); break; }
        try {
          if (net().status !== 'online' && net().status !== 'connecting') {
            net().connect({ name: session.profile.name, bitaId: session.profile.equippedBita, bitaLevel: bitaLevel(session.profile, session.profile.equippedBita) });
          }
          const res = await net().joinRoom(code);
          if ((res as any)?.error) {
            showToast('Не удалось войти в комнату. Проверь код.', 'err');
          } else {
            (window as any).CHIPS_PORTAL?.go('room');
          }
        } catch {
          showToast('Не удалось войти в комнату', 'err');
        }
        break;
      }

      case 'friend-request-send': {
        if (net().status !== 'online') { showToast('Нужна онлайн-связь для отправки заявки', 'err'); break; }
        const toAccountId = (el.dataset.accountId || '').trim();
        const toName = (el.dataset.name || '').trim();
        if (!toAccountId) { showToast('Аккаунт не найден', 'err'); break; }
        const res = await net().friendRequest({ toAccountId, toName });
        if ((res as any)?.error) showToast(errorText(String((res as any).error)), 'err');
        else showToast((res as any)?.autoAccepted ? `Теперь вы друзья: ${toName || 'игрок'}` : 'Заявка отправлена', (res as any)?.autoAccepted ? 'ok' : 'info');
        try { await net().friendsSync(); } catch {}
        renderFriends(); renderLeaderboard();
        break;
      }
      case 'friend-request-accept': {
        const id = el.dataset.requestId || '';
        const res = await net().friendRespond(id, true);
        if ((res as any)?.error) showToast(errorText(String((res as any).error)), 'err');
        else showToast('Заявка принята', 'ok');
        try { await net().friendsSync(); } catch {}
        renderFriends(); renderLeaderboard();
        break;
      }
      case 'friend-request-decline': {
        const id = el.dataset.requestId || '';
        const res = await net().friendRespond(id, false);
        if ((res as any)?.error) showToast(errorText(String((res as any).error)), 'err');
        else showToast('Заявка отклонена', 'info');
        try { await net().friendsSync(); } catch {}
        renderFriends(); renderLeaderboard();
        break;
      }
      case 'friend-request-cancel': {
        const id = el.dataset.requestId || '';
        const res = await net().friendCancel(id);
        if ((res as any)?.error) showToast(errorText(String((res as any).error)), 'err');
        else showToast('Заявка отменена', 'info');
        try { await net().friendsSync(); } catch {}
        renderFriends(); renderLeaderboard();
        break;
      }
      case 'friend-remove-server': {
        const accountId = (el.dataset.accountId || '').trim();
        if (!accountId) break;
        const res = await net().friendRemove(accountId);
        if ((res as any)?.error) showToast(errorText(String((res as any).error)), 'err');
        else showToast('Друг удалён', 'info');
        try { await net().friendsSync(); } catch {}
        renderFriends(); renderLeaderboard();
        break;
      }
      case 'gift-open': {
        if (net().status !== 'online') { showToast('Нужна онлайн-связь для отправки подарка', 'err'); break; }
        openGiftModal(el.dataset.accountId || '', el.dataset.name || 'другу');
        break;
      }
      case 'gift-send': {
        const toAccountId = (el.dataset.accountId || '').trim();
        const toName = (el.dataset.name || '').trim();
        if (!toAccountId) { showToast('Друг не найден', 'err'); break; }
        const coins = Math.max(0, Math.floor(Number(($('gift-coins') as HTMLInputElement | null)?.value || 0)));
        const chips = readChipLines('gift', 3);
        const message = (($('gift-msg') as HTMLInputElement | null)?.value || '').trim().slice(0, 120);
        const payload: GiftPayload = { ...(coins > 0 ? { coins } : {}), ...(chips.length ? { chips } : {}), ...(message ? { message } : {}) };
        const ded = deductGiftPayload(payload);
        if (!ded.ok) { showToast(ded.reason === 'coins' ? 'Недостаточно монет' : 'Недостаточно фишек для подарка', 'err'); break; }
        session.save();
        const res = await net().giftSend(toAccountId, toName, payload);
        if ((res as any)?.error) {
          // refund
          applyGiftPayload(payload, 'refund');
          session.save();
          showToast(errorText(String((res as any).error)), 'err');
        } else {
          closeModal();
          showToast('Подарок отправлен', 'ok');
        }
        try { await net().friendsSync(); } catch {}
        saveAndRefresh(); renderFriends();
        break;
      }
      case 'gift-claim': {
        const id = el.dataset.id || '';
        const res = await net().giftClaim(id);
        if ((res as any)?.error) { showToast(errorText(String((res as any).error)), 'err'); break; }
        const gift = (res as any)?.gift;
        if (gift && isMeAccount(gift.to?.accountId) && !processedGiftClaims.has(gift.id)) {
          processedGiftClaims.add(gift.id);
          applyGiftPayload(gift.payload, 'receive');
          session.save();
          showToast('Подарок получен', 'ok');
        } else {
          showToast('Подарок получен', 'ok');
        }
        try { await net().friendsSync(); } catch {}
        saveAndRefresh();
        renderFriends();
        renderNotificationsUI();
        break;
      }
      case 'gift-decline': {
        const id = el.dataset.id || '';
        const res = await net().giftDecline(id);
        if ((res as any)?.error) showToast(errorText(String((res as any).error)), 'err');
        else showToast('Подарок отклонён', 'info');
        try { await net().friendsSync(); } catch {}
        renderFriends();
        renderNotificationsUI();
        break;
      }
      case 'trade-open': {
        if (net().status !== 'online') { showToast('Нужна онлайн-связь для обмена', 'err'); break; }
        openTradeModal(el.dataset.accountId || '', el.dataset.name || 'другу');
        break;
      }
      case 'trade-create-submit': {
        const toAccountId = (el.dataset.accountId || '').trim();
        const toName = (el.dataset.name || '').trim();
        if (!toAccountId) { showToast('Друг не найден', 'err'); break; }
        const giveCoins = Math.max(0, Math.floor(Number(($('trade-give-coins') as HTMLInputElement | null)?.value || 0)));
        const wantCoins = Math.max(0, Math.floor(Number(($('trade-want-coins') as HTMLInputElement | null)?.value || 0)));
        const giveChips = readChipLines('trade-give', 2);
        const wantChips = readChipLines('trade-want', 2);
        const message = (($('trade-msg') as HTMLInputElement | null)?.value || '').trim().slice(0, 120);
        const hasGive = giveCoins > 0 || giveChips.length > 0;
        const hasWant = wantCoins > 0 || wantChips.length > 0;
        if (!hasGive || !hasWant) { showToast('Укажи, что отдаёшь и что хочешь получить', 'err'); break; }
        const payload: TradePayload = { ...(giveCoins > 0 ? { giveCoins } : {}), ...(wantCoins > 0 ? { wantCoins } : {}), ...(giveChips.length ? { giveChips } : {}), ...(wantChips.length ? { wantChips } : {}), ...(message ? { message } : {}) };
        // reserve/deduct offered side
        const offer: GiftPayload = { coins: giveCoins, chips: giveChips };
        const ded = deductGiftPayload(offer);
        if (!ded.ok) { showToast(ded.reason === 'coins' ? 'Недостаточно монет для предложения' : 'Недостаточно фишек для предложения', 'err'); break; }
        session.save();
        const res = await net().tradeCreate(toAccountId, toName, payload);
        if ((res as any)?.error) {
          applyGiftPayload(offer, 'refund');
          session.save();
          showToast(errorText(String((res as any).error)), 'err');
        } else {
          closeModal();
          showToast('Предложение обмена отправлено', 'ok');
        }
        try { await net().friendsSync(); } catch {}
        saveAndRefresh(); renderFriends();
        break;
      }
      case 'trade-accept': {
        const id = el.dataset.id || '';
        // ensure I can pay the "want" side (what recipient must give)
        const trade = (social?.tradesIncoming || []).find((t) => t.id === id);
        if (!trade) { showToast('Обмен не найден', 'err'); break; }
        const want: GiftPayload = { coins: trade.payload.wantCoins || 0, chips: trade.payload.wantChips || [] };
        const can = deductGiftPayload(want);
        if (!can.ok) { showToast(can.reason === 'coins' ? 'Недостаточно монет для обмена' : 'Недостаточно фишек для обмена', 'err'); break; }
        session.save();
        const res = await net().tradeAccept(id);
        if ((res as any)?.error) {
          applyGiftPayload(want, 'refund');
          session.save();
          showToast(errorText(String((res as any).error)), 'err');
        } else {
          showToast('Обмен принят, завершаем…', 'info');
        }
        try { await net().friendsSync(); } catch {}
        saveAndRefresh(); renderFriends();
        break;
      }
      case 'trade-decline': {
        const id = el.dataset.id || '';
        const res = await net().tradeDecline(id);
        if ((res as any)?.error) showToast(errorText(String((res as any).error)), 'err');
        else showToast('Обмен отклонён', 'info');
        try { await net().friendsSync(); } catch {}
        renderFriends();
        break;
      }
      case 'trade-cancel': {
        const id = el.dataset.id || '';
        const res = await net().tradeCancel(id);
        if ((res as any)?.error) showToast(errorText(String((res as any).error)), 'err');
        else showToast('Обмен отменён', 'info');
        try { await net().friendsSync(); } catch {}
        renderFriends();
        break;
      }

      case 'notif-open-friends-requests':
        friendsPill = 'requests';
        try { (window as any).CHIPS_PORTAL?.go?.('friends'); } catch {}
        renderFriends();
        renderNotificationsUI();
        break;
      case 'notif-open-friends-trades':
        friendsPill = 'trades';
        try { (window as any).CHIPS_PORTAL?.go?.('friends'); } catch {}
        renderFriends();
        renderNotificationsUI();
        break;
      case 'notif-open-friend-room':
        try { (window as any).CHIPS_PORTAL?.go?.('online'); } catch {}
        renderNotificationsUI();
        break;

      case 'notif-open-dm': {
        const accountId = (el.dataset.accountId || '').trim();
        const name = (el.dataset.name || '').trim() || 'Игрок';
        const tag = (el.dataset.tag || '').trim() || undefined;
        if (accountId) {
          try { (window as any).CHIPS_PORTAL?.go?.('friends'); } catch {}
          openDmWithPeer({ accountId, name, tag });
          renderFriends();
        }
        renderNotificationsUI();
        break;
      }

      case 'friend-dm-open': {
        const accountId = (el.dataset.accountId || '').trim();
        const name = (el.dataset.name || '').trim() || 'Игрок';
        const tag = (el.dataset.tag || '').trim() || undefined;
        if (!accountId) { showToast('Аккаунт для чата не найден', 'err'); break; }
        openDmWithPeer({ accountId, name, tag });
        renderFriends();
        break;
      }

      case 'profile-dm-open': {
        const accountId = (el.dataset.accountId || '').trim();
        const name = (el.dataset.name || '').trim() || 'Игрок';
        const tag = (el.dataset.tag || '').trim() || undefined;
        if (!accountId) { showToast('Аккаунт для чата не найден', 'err'); break; }
        try { (window as any).CHIPS_PORTAL?.go?.('friends'); } catch {}
        openDmWithPeer({ accountId, name, tag });
        renderFriends();
        renderProfile();
        break;
      }

      case 'profile-dm-open-select': {
        const sel = $('profile-dm-recipient') as HTMLSelectElement | null;
        const val = sel?.value || '';
        if (!val) { showToast('Выберите получателя из чатов', 'err'); break; }
        try {
          const peer = JSON.parse(val) as { accountId: string; name: string; tag?: string };
          if (!peer?.accountId) { showToast('Получатель недоступен', 'err'); break; }
          try { (window as any).CHIPS_PORTAL?.go?.('friends'); } catch {}
          openDmWithPeer({ accountId: peer.accountId, name: peer.name || 'Игрок', tag: peer.tag });
          renderFriends();
          renderProfile();
        } catch {
          showToast('Не удалось открыть диалог', 'err');
        }
        break;
      }

      // chat actions
      case 'chat-history':
      case 'chat-open-dm':
        await handleChatAction(action, el);
        break;

      // online/room actions handled by DomOnline
      case 'online-refresh':
      case 'online-create-open':
      case 'online-create-close':
      case 'online-stake-preset':
      case 'online-create-submit':
      case 'online-join':
      case 'online-join-code':
      case 'room-leave':
      case 'room-sync':
      case 'room-add-bot':
      case 'room-start':
      case 'room-reset':
      case 'room-kick':
      case 'room-invite':
      case 'room-settings-open':
      case 'room-settings-close':
      case 'room-settings-save':
        await handleOnlineAction(action, el);
        break;

      // marketplace (chips/bitas)
      case 'market-tab': {
        const tab = (el.dataset.tab as MarketTab) || 'trade';
        if (tab === 'trade' || tab === 'forge' || tab === 'workshop' || tab === 'packs') marketTab = tab;
        renderMarket();
        break;
      }
      case 'market-listing-type': {
        const t = el.dataset.type === 'bita' ? 'bita' : 'chip';
        marketListingType = t;
        renderMarket();
        break;
      }
      case 'market-sync':
        await syncMarket();
        if (net().status === 'online') showToast('Площадка обновлена', 'ok');
        break;
      case 'market-create-chip': {
        if (net().status !== 'online') { showToast('Нужна онлайн-связь для торговой площадки', 'err'); break; }
        const defId = (($('market-chip-def') as HTMLSelectElement | null)?.value || '').trim();
        const count = Math.max(1, Math.floor(Number(($('market-chip-count') as HTMLInputElement | null)?.value || 1)));
        const price = Math.max(1, Math.floor(Number(($('market-chip-price') as HTMLInputElement | null)?.value || 0)));
        if (!defId) { showToast('Выберите сотку для продажи', 'err'); break; }
        if (price <= 0) { showToast('Укажите цену', 'err'); break; }
        const have = session.profile.inventory[defId] || 0;
        if (have < count) { showToast('Недостаточно соток', 'err'); break; }
        const escrow = escrowMarketItem('chip', { defId, count });
        if (!escrow.ok) { showToast('Не удалось зарезервировать сотки', 'err'); break; }
        session.save();
        const res = await net().marketCreate({ type: 'chip', item: { defId, count }, price });
        if ((res as any)?.error) {
          refundMarketItem('chip', { defId, count });
          session.save();
          showToast(errorText(String((res as any).error)), 'err');
        } else {
          showToast('Объявление выставлено', 'ok');
          const inp = $('market-chip-price') as HTMLInputElement | null; if (inp) inp.value = '';
          void syncMarket({ silent: true });
        }
        saveAndRefresh();
        break;
      }
      case 'market-create-bita': {
        if (net().status !== 'online') { showToast('Нужна онлайн-связь для торговой площадки', 'err'); break; }
        const bitaId = (($('market-bita-id') as HTMLSelectElement | null)?.value || '').trim();
        const price = Math.max(1, Math.floor(Number(($('market-bita-price') as HTMLInputElement | null)?.value || 0)));
        if (!bitaId) { showToast('Выберите биту для продажи', 'err'); break; }
        if (price <= 0) { showToast('Укажите цену', 'err'); break; }
        if (!session.profile.ownedBitas.includes(bitaId)) { showToast('У вас нет этой биты', 'err'); break; }
        const escrow = escrowMarketItem('bita', { bitaId, level: 1 });
        if (!escrow.ok) { showToast('Не удалось выставить биту', 'err'); break; }
        const level = escrow.level || 1;
        session.save();
        const res = await net().marketCreate({ type: 'bita', item: { bitaId, level }, price });
        if ((res as any)?.error) {
          refundMarketItem('bita', { bitaId, level });
          session.save();
          showToast(errorText(String((res as any).error)), 'err');
        } else {
          showToast('Бита выставлена на продажу', 'ok');
          const inp = $('market-bita-price') as HTMLInputElement | null; if (inp) inp.value = '';
          void syncMarket({ silent: true });
        }
        saveAndRefresh();
        break;
      }
      case 'market-buy': {
        if (net().status !== 'online') { showToast('Нужна онлайн-связь для покупки', 'err'); break; }
        const id = (el.dataset.id || '').trim();
        if (!id) break;
        const listing = marketListings.find((l) => l.id === id);
        if (!listing) { showToast('Объявление не найдено. Обновите список.', 'err'); void syncMarket({ silent: true }); break; }
        if (isMeAccount(listing.seller?.accountId)) { showToast('Это ваше объявление', 'err'); break; }
        const price = Math.max(0, Math.floor(listing.price || 0));
        if (!canAfford(session.profile, price)) { showToast('Недостаточно монет', 'err'); break; }
        if (listing.type === 'bita') {
          const it = listing.item as { bitaId: string; level: number };
          if (session.profile.ownedBitas.includes(it.bitaId)) { showToast('У вас уже есть эта бита', 'err'); break; }
        }
        spendChips(session.profile, price);
        session.save();
        const res = await net().marketBuy(id);
        if ((res as any)?.error) {
          addChips(session.profile, price);
          session.save();
          showToast(errorText(String((res as any).error)), 'err');
          void syncMarket({ silent: true });
        } else {
          const sold = ((res as any).listing || listing) as MarketListing;
          processedMarketBought.add(sold.id);
          const got = receiveMarketItem(sold.type, sold.item as any);
          if (!got.ok) {
            // rare case (e.g. duplicate bita race) - keep coins spent? better refund coins
            addChips(session.profile, price);
            showToast('Не удалось получить предмет, монеты возвращены', 'err');
          } else {
            showToast(`Покупка успешна: ${marketListingTitle(sold)}`, 'ok');
          }
          session.save();
          void syncMarket({ silent: true });
        }
        saveAndRefresh();
        break;
      }
      case 'market-cancel': {
        if (net().status !== 'online') { showToast('Нужна онлайн-связь для отмены', 'err'); break; }
        const id = (el.dataset.id || '').trim();
        if (!id) break;
        const listing = marketListings.find((l) => l.id === id);
        if (!listing) { showToast('Объявление не найдено', 'err'); void syncMarket({ silent: true }); break; }
        if (!isMeAccount(listing.seller?.accountId)) { showToast('Это не ваше объявление', 'err'); break; }
        const res = await net().marketCancel(id);
        if ((res as any)?.error) {
          showToast(errorText(String((res as any).error)), 'err');
        } else {
          refundMarketItem(listing.type, listing.item as any);
          session.save();
          showToast('Объявление снято, предмет возвращён', 'ok');
          void syncMarket({ silent: true });
        }
        saveAndRefresh();
        break;
      }

      // local/puzzle/district/tournament match actions
      case 'match-leave':
      case 'match-again':
      case 'match-to-lobby':
        handleMatchAction(action);
        break;
      case 'bita-leave':
      case 'bita-again':
      case 'bita-to-lobby':
        handleBitaAction(action);
        break;
      case 'puzzle-leave':
      case 'puzzle-again':
      case 'puzzle-list':
      case 'puzzle-start':
        handlePuzzleAction(action, el);
        break;
      default: break;
    }
  } catch (err) {
    console.error('[GamePages] action failed', action, err);
    showToast('Ошибка действия', 'err');
  }
}

export function refreshAllPages(): void {
  syncAuthForm();
  renderLobby();
  renderCollection();
  renderMarket();
  renderLeaderboard();
  renderFriends();
  renderProfile();
  renderOnline();
  renderRoom();
  renderMatch();
}

export function renderAllPages(): void {
  refreshAllPages();
}

export function onEnterMarketView(): void {
  void syncMarket({ silent: true });
}

let initialized = false;
export function initGamePages(): void {
  if (initialized || typeof document === 'undefined') return;
  initialized = true;
  try { initOnlinePlay(); } catch { /* ignore */ }
  try { initSocialListeners(); } catch { /* ignore */ }
  try { initChat(); } catch { /* ignore */ }
  try { bindChatDelegation(document); } catch { /* ignore */ }
  try { initPlayerProfileUI(); } catch { /* ignore */ }
  try { if (net().status === 'online') { void net().friendsSync(); net().watchRooms(); void syncMarket({ silent: true }); void loadChatHistory('global', { silent: true }); } } catch { /* ignore */ }
  net().onStatus((s) => {
    if (s === 'online') {
      try { void net().friendsSync(); net().watchRooms(); void syncMarket({ silent: true }); void loadChatHistory('global', { silent: true }); } catch {}
    }
    renderNotificationsUI();
  });
  try {
    window.addEventListener('chips:dm-unread', () => {
      renderNotificationsUI();
      try {
        const activeView = document.querySelector<HTMLElement>('.view.is-active[data-view-panel]')?.dataset.viewPanel || '';
        if (activeView === 'friends') renderFriends();
        if (activeView === 'profile') renderProfile();
      } catch { /* ignore */ }
    });
  } catch { /* ignore */ }

  try {
    net().on('chat:message', (ev) => {
      try {
        if (ev.msg?.scope === 'dm') {
          const activeView = document.querySelector<HTMLElement>('.view.is-active[data-view-panel]')?.dataset.viewPanel || '';
          if (activeView === 'profile') renderProfile();
          if (activeView === 'friends') renderFriends();
        }
      } catch { /* ignore */ }
    });
  } catch { /* ignore */ }
  refreshAllPages();
  renderNotificationsUI();
  void loadGlobalLeaderboard().then(() => renderLeaderboard());
  document.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-action]');
    if (!t) return;
    const action = t.dataset.action;
    if (!action) return;
    // Chat form containers use data-action in older markup; never intercept their clicks as page actions.
    if (action === 'chat-send-form' || action === 'chat-open-dm-form') return;
    e.preventDefault();
    void handleAction(action, t);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (target.id === 'auth-login-name') {
      e.preventDefault();
      void handleAction('auth-login-submit', target);
    } else if (target.id === 'auth-register-name') {
      e.preventDefault();
      void handleAction('auth-register-submit', target);
    } else if (target.id === 'profile-name-input') {
      e.preventDefault();
      void handleAction('profile-save-name', target);
    } else if (target.id === 'friend-add-modal-input') {
      e.preventDefault();
      void handleAction('friend-add-modal-submit', target);
    } else if (target.id === 'friends-join-code') {
      e.preventDefault();
      void handleAction('friends-join-code', target);
    } else if (target.id === 'friend-name-input') {
      e.preventDefault();
      void handleAction('friend-add-input', target);
    }
  });

  document.addEventListener('input', (e) => {
    const target = e.target as HTMLInputElement | null;
    if (!target || target.id !== 'friends-search-input') return;
    friendsSearch = target.value;
    const start = target.selectionStart;
    const end = target.selectionEnd;
    renderFriends();
    const next = $('friends-search-input') as HTMLInputElement | null;
    if (next) {
      next.focus();
      try { if (start != null && end != null) next.setSelectionRange(start, end); } catch { /* ignore */ }
    }
  });
}

export function notifyMatchResult(): void {
  saveAndRefresh();
}
