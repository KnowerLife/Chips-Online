export type IconName =
  | 'home' | 'lobby' | 'collection' | 'market' | 'leaderboard' | 'friends' | 'online'
  | 'play' | 'trophy' | 'bag' | 'grid' | 'users' | 'settings' | 'award'
  | 'refresh' | 'plus' | 'invite' | 'bot' | 'leave' | 'back' | 'sword'
  | 'star' | 'gift' | 'coins' | 'chart' | 'globe' | 'info' | 'target'
  | 'hammer' | 'bolt' | 'news' | 'profile' | 'search' | 'share';

const base = (body: string, size = 18) =>
  `<svg class="ui-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const bodies: Record<IconName, string> = {
  home: '<path d="M3 10.5 12 3l9 7.5"></path><path d="M5 9v11h5v-6h4v6h5V9"></path>',
  lobby: '<circle cx="12" cy="12" r="9"></circle><path d="m10 8 6 4-6 4V8Z" fill="currentColor" stroke="none"></path>',
  collection: '<rect x="3" y="3" width="8" height="8" rx="2"></rect><rect x="13" y="3" width="8" height="8" rx="2"></rect><rect x="3" y="13" width="8" height="8" rx="2"></rect><rect x="13" y="13" width="8" height="8" rx="2"></rect>',
  market: '<path d="M6 7h12l-1 12H7L6 7Z"></path><path d="M9 7a3 3 0 0 1 6 0"></path><path d="M9 11h6"></path>',
  leaderboard: '<path d="M8 21h8"></path><path d="M12 17v4"></path><path d="M7 4h10v4a5 5 0 0 1-10 0V4Z"></path><path d="M7 7H4a2 2 0 0 0 2 3"></path><path d="M17 7h3a2 2 0 0 1-2 3"></path>',
  friends: '<circle cx="8" cy="8" r="3"></circle><circle cx="16" cy="8" r="3"></circle><path d="M3 20a5 5 0 0 1 10 0"></path><path d="M11 20a5 5 0 0 1 10 0"></path>',
  online: '<circle cx="12" cy="8" r="3"></circle><path d="M5 19a7 7 0 0 1 14 0"></path><path d="M17.5 5.5a4 4 0 0 1 0 5"></path><path d="M19.5 3.5a7 7 0 0 1 0 9"></path>',
  play: '<circle cx="12" cy="12" r="9"></circle><path d="m10 8 6 4-6 4V8Z" fill="currentColor" stroke="none"></path>',
  trophy: '<path d="M8 21h8"></path><path d="M12 17v4"></path><path d="M7 4h10v4a5 5 0 0 1-10 0V4Z"></path><path d="M7 7H4a2 2 0 0 0 2 3"></path><path d="M17 7h3a2 2 0 0 1-2 3"></path>',
  bag: '<path d="M6 7h12l-1 12H7L6 7Z"></path><path d="M9 7a3 3 0 0 1 6 0"></path>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"></rect><rect x="14" y="3" width="7" height="7" rx="1.5"></rect><rect x="3" y="14" width="7" height="7" rx="1.5"></rect><rect x="14" y="14" width="7" height="7" rx="1.5"></rect>',
  users: '<circle cx="9" cy="8" r="3"></circle><path d="M3.5 19a5.5 5.5 0 0 1 11 0"></path><circle cx="17" cy="9" r="2.5"></circle><path d="M15 19a4 4 0 0 1 6 0"></path>',
  settings: '<circle cx="12" cy="12" r="3"></circle><path d="M19 12a7.8 7.8 0 0 0-.1-1l2-1.5-2-3.5-2.4 1a7.7 7.7 0 0 0-1.7-1l-.3-2.6h-4l-.3 2.6a7.7 7.7 0 0 0-1.7 1l-2.4-1-2 3.5 2 1.5a7.8 7.8 0 0 0 0 2l-2 1.5 2 3.5 2.4-1a7.7 7.7 0 0 0 1.7 1l.3 2.6h4l.3-2.6a7.7 7.7 0 0 0 1.7-1l2.4 1 2-3.5-2-1.5c.1-.3.1-.7.1-1Z"></path>',
  award: '<circle cx="12" cy="9" r="5"></circle><path d="M9.5 13.5 8 21l4-2 4 2-1.5-7.5"></path>',
  refresh: '<path d="M20 11a8 8 0 1 0 2.2 5.5"></path><path d="M20 4v7h-7"></path>',
  plus: '<path d="M12 5v14"></path><path d="M5 12h14"></path>',
  invite: '<path d="M22 2 11 13"></path><path d="M22 2 15 22l-4-9-9-4 20-7Z"></path>',
  bot: '<rect x="4" y="7" width="16" height="11" rx="3"></rect><path d="M12 3v4"></path><circle cx="9" cy="12" r="1"></circle><circle cx="15" cy="12" r="1"></circle><path d="M9 16h6"></path>',
  leave: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path><path d="M16 17l5-5-5-5"></path><path d="M21 12H9"></path>',
  back: '<path d="M15 18l-6-6 6-6"></path>',
  sword: '<path d="M14.5 4.5 19.5 9.5 11 18l-3 1 1-3 8.5-8.5Z"></path><path d="M4 20l3-3"></path><path d="M12.5 6.5 17.5 11.5"></path>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9L12 3Z"></path>',
  gift: '<rect x="3" y="8" width="18" height="13" rx="2"></rect><path d="M12 8v13"></path><path d="M3 12h18"></path><path d="M12 8c-1.5 0-4-1-4-3s2-2 4 3c2-5 4-5 4-3s-2.5 3-4 3Z"></path>',
  coins: '<circle cx="9" cy="12" r="4"></circle><path d="M13 8.5A4 4 0 1 1 13 15.5"></path><path d="M17 7.5A4 4 0 1 1 17 16.5"></path>',
  chart: '<path d="M4 19V5"></path><path d="M4 19h16"></path><rect x="7" y="11" width="3" height="6" rx="1"></rect><rect x="12" y="8" width="3" height="9" rx="1"></rect><rect x="17" y="6" width="3" height="11" rx="1"></rect>',
  globe: '<circle cx="12" cy="12" r="9"></circle><path d="M3 12h18"></path><path d="M12 3a14 14 0 0 1 0 18"></path><path d="M12 3a14 14 0 0 0 0 18"></path>',
  info: '<circle cx="12" cy="12" r="9"></circle><path d="M12 10v6"></path><path d="M12 7h.01"></path>',
  target: '<circle cx="12" cy="12" r="9"></circle><circle cx="12" cy="12" r="5"></circle><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"></circle>',
  hammer: '<path d="M14 4 20 10l-2.5 2.5-6-6L14 4Z"></path><path d="M11.5 6.5 5 13l3 3 6.5-6.5"></path><path d="M4 20h6"></path>',
  bolt: '<path d="M13 2 4 14h6l-1 8 9-12h-6l1-8Z"></path>',
  news: '<rect x="4" y="5" width="16" height="14" rx="2"></rect><path d="M8 9h8M8 13h8M8 17h5"></path>',
  profile: '<circle cx="12" cy="8" r="4"></circle><path d="M4 20a8 8 0 0 1 16 0"></path>',
  search: '<circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.5-3.5"></path>',
  share: '<path d="M12 15V3"></path><path d="M7.5 7.5 12 3l4.5 4.5"></path><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"></path>',
};

export const ICONS: Record<IconName, string> = Object.fromEntries(
  (Object.keys(bodies) as IconName[]).map((k) => [k, base(bodies[k])])
) as Record<IconName, string>;

export function icon(name: IconName, size = 18): string {
  return base(bodies[name], size);
}

export function iconSvg(name: IconName, size = 18): string {
  return icon(name, size);
}

export function navLabel(name: IconName, label: string): string {
  return `${icon(name, 18)}<span>${label}</span>`;
}
