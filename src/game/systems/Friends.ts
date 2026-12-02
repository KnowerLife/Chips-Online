import type { FriendEntry, PlayerProfile } from '../Types';

export function normalizeFriendName(name: string): string {
  return String(name || '').trim().replace(/\s+/g, ' ').slice(0, 24);
}

export function isFriend(profile: PlayerProfile, name: string): boolean {
  const n = normalizeFriendName(name).toLowerCase();
  if (!n) return false;
  return (profile.friends || []).some((f) => normalizeFriendName(f.name).toLowerCase() === n);
}

export function addFriend(profile: PlayerProfile, name: string, now = Date.now()): { ok: boolean; reason?: 'empty' | 'self' | 'exists' } {
  const n = normalizeFriendName(name);
  if (!n) return { ok: false, reason: 'empty' };
  if (n.toLowerCase() === normalizeFriendName(profile.name || '').toLowerCase()) return { ok: false, reason: 'self' };
  if (!profile.friends) profile.friends = [];
  if (profile.friends.some((f) => normalizeFriendName(f.name).toLowerCase() === n.toLowerCase())) return { ok: false, reason: 'exists' };
  const entry: FriendEntry = { name: n, addedAt: now };
  profile.friends.unshift(entry);
  profile.friends = profile.friends.slice(0, 100);
  return { ok: true };
}

export function removeFriend(profile: PlayerProfile, name: string): boolean {
  const n = normalizeFriendName(name).toLowerCase();
  if (!n || !Array.isArray(profile.friends)) return false;
  const before = profile.friends.length;
  profile.friends = profile.friends.filter((f) => normalizeFriendName(f.name).toLowerCase() !== n);
  return profile.friends.length !== before;
}

export function listFriends(profile: PlayerProfile): FriendEntry[] {
  return [...(profile.friends || [])].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}
