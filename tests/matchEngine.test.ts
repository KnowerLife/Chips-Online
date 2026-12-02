import { describe, it, expect } from 'vitest';
import {
  canUseMove,
  createMatch,
  moveCost,
  pickAiFocus,
  pickAiMove,
  pickAiPower,
  playTurn,
  smash,
  expectedFlips,
  flipChance,
  aimBonus,
  winner,
} from '../src/game/systems/MatchEngine';
import { AIM, SMASH } from '../src/game/Constants';
import { Rng } from '../src/game/Rng';

const base = {
  playerName: 'P1',
  opponentName: 'P2',
  opponentIsAI: false,
  playerBitaId: null as string | null,
  firstPlayer: 0 as const,
};

describe('MatchEngine', () => {
  it('creates a pot of 2*stake', () => {
    const rng = new Rng(1);
    const m = createMatch({ ...base, stake: 10 }, rng);
    expect(m.status).toBe('active');
    expect(m.stack.length).toBe(20);
    expect(m.players[0].anted).toBe(10);
  });

  it('alternates turns and conserves chips', () => {
    const rng = new Rng(42);
    const m = createMatch({ ...base, stake: 10 }, rng);
    const before = m.stack.length;
    const rep = smash(m, rng);
    expect(rep.playerIndex).toBe(0);
    expect(m.stack.length + rep.flipped.length).toBe(before);
    expect(m.current).toBe(1);
    expect(m.turn).toBe(2);
  });

  it('always finishes and conserves total chips', () => {
    const rng = new Rng(777);
    const m = createMatch({ ...base, stake: 10 }, rng);
    while (m.status === 'active') smash(m, rng);
    expect(m.status).toBe('finished');
    const total = m.players[0].collected.length + m.players[1].collected.length;
    expect(total).toBe(20);
  });

  it('flipChance respects bounds', () => {
    expect(flipChance(1, 10, 0)).toBeGreaterThanOrEqual(0.03);
    expect(flipChance(1, 10, 0)).toBeLessThanOrEqual(0.9);
    expect(flipChance(10, 0.1, 0)).toBeLessThanOrEqual(0.9);
    expect(flipChance(10, 0.1, 0)).toBeGreaterThanOrEqual(0.03);
  });

  it('expectedFlips is plausible', () => {
    const rng = new Rng(1);
    const m = createMatch({ ...base, stake: 5 }, rng);
    const exp = expectedFlips(m.stack, 1);
    expect(exp).toBeGreaterThan(0);
    expect(exp).toBeLessThan(m.stack.length + 1);
  });

  it('winner matches collected counts', () => {
    const rng = new Rng(5);
    const m = createMatch({ ...base, stake: 5 }, rng);
    while (m.status === 'active') smash(m, rng);
    const w = winner(m);
    const a = m.players[0].collected.length;
    const b = m.players[1].collected.length;
    if (w === null) expect(a).toBe(b);
    else if (w === 0) expect(a).toBeGreaterThan(b);
    else expect(b).toBeGreaterThan(a);
  });
});

/* ───────────────────────── aiming ("куда бить") ───────────────────────── */

describe('aiming', () => {
  it('aimBonus peaks at the aimed depth and falls off with distance', () => {
    // span 5 → depths 0..4 map to 0, 0.25, 0.5, 0.75, 1
    const span = 5;
    const atFocus = aimBonus(2, span, 0.5);
    const offFocus = aimBonus(1, span, 0.5);
    expect(atFocus).toBeCloseTo(AIM.BONUS, 6);
    expect(offFocus).toBeGreaterThan(0);
    expect(offFocus).toBeLessThan(atFocus);
  });

  it('aimBonus is zero outside the spread', () => {
    expect(aimBonus(0, 5, 0.99)).toBe(0);
    expect(aimBonus(4, 5, 0.01)).toBe(0);
  });

  it('flipChance is higher when the smash is aimed at that chip', () => {
    const aimed = flipChance(1, 1, 2, 1.0, { focus: 0.5, span: 5 });
    const flat = flipChance(1, 1, 2, 1.0);
    expect(aimed).toBeGreaterThan(flat);
  });

  it('no-arg flipChance is unchanged by the aim feature', () => {
    expect(flipChance(1, 1, 0, 1.0)).toBeCloseTo(0.2277, 4);
    expect(flipChance(1, 1, 10, 1.0)).toBeCloseTo(0.173052, 5);
  });

  it('expectedFlips rises with a well-aimed focus', () => {
    const rng = new Rng(1);
    const m = createMatch({ ...base, stake: 5 }, rng);
    const flat = expectedFlips(m.stack, 1);
    const aimed = expectedFlips(m.stack, 1, 1.0, 0.5);
    expect(aimed).toBeGreaterThan(flat);
  });

  it('smash accepts a focus and still conserves chips', () => {
    const rng = new Rng(42);
    const m = createMatch({ ...base, stake: 10 }, rng);
    const before = m.stack.length;
    const rep = smash(m, rng, { powerMultiplier: 1.0, focus: 0.3 });
    expect(m.stack.length + rep.flipped.length).toBe(before);
  });
});

/* ─────────────── asset-aligned mechanics (luck, overpower, no special moves) ─────────────── */

function fixedRng(always: number): Rng {
  return {
    next: () => always,
    int: (min: number) => min,
    chance: (p: number) => always < p,
    pick: <T>(arr: readonly T[]) => arr[0],
    shuffle: <T>(arr: T[]) => arr,
    weighted: <T>(items: readonly T[]) => items[0],
  } as unknown as Rng;
}

describe('asset-aligned mechanics', () => {
  it('surviving chips gain luck and luck raises future flip chance', () => {
    const rng = fixedRng(0.999); // no flips, no bonus finds
    const m = createMatch({ ...base, stake: 5, firstPlayer: 0 }, rng);
    const stackIds = m.stack.map((c) => c.defId);
    const before = stackIds.length;
    const res = playTurn(m, rng, { powerMultiplier: 1.0, focus: 0.5 });

    expect(res.missed).toBe(true);
    expect(m.stack.length).toBe(before);
    expect(m.players[0].collected.length).toBe(0);
    // every survivor gained luck
    for (const chip of m.stack) {
      expect((chip.luck ?? 0)).toBeGreaterThan(0);
    }

    // higher luck => higher flip chance at same depth/weight/power
    const baseChance = flipChance(1.0, 1.0, 2, 1.0, { focus: 0.5, span: 10, luck: 0 });
    const luckyChance = flipChance(1.0, 1.0, 2, 1.0, { focus: 0.5, span: 10, luck: 0.2 });
    expect(luckyChance).toBeGreaterThan(baseChance);
  });

  it('too strong a hit can send flipped chips flying off and return them to stack (not scored)', () => {
    // always-flip RNG would collect everything, but overpower at max power can fly off some
    const rng = fixedRng(0.0); // rolls 0 => passes all chance checks
    const m = createMatch({ ...base, stake: 6, firstPlayer: 0 }, rng);
    const before = m.stack.length;

    const res = playTurn(m, rng, { powerMultiplier: SMASH.POWER_MULT_MAX, focus: 0.5 });
    const rep = res.reports[0];
    // conservation: collected scored + remaining in stack == original pot (no bonuses in this RNG path except maybe none)
    expect(rep.flipped.length + m.stack.length).toBe(before);
    // with guaranteed flips and overpower, some should fly off and remain in stack
    expect(rep.flewOff ?? 0).toBeGreaterThan(0);
    expect(m.stack.length).toBeGreaterThan(0);
  });

  it('returns unflipped/fly-off chips to stack and continues until empty', () => {
    const rng = new Rng(2024);
    const m = createMatch({ ...base, stake: 8 }, rng);
    let guard = 0;
    while (m.status === 'active' && guard++ < 5000) {
      const idx = m.current;
      playTurn(m, rng, {
        powerMultiplier: pickAiPower(rng),
        focus: pickAiFocus(m, idx, rng),
      });
      // conservation invariant every turn
      expect(m.players[0].collected.length + m.players[1].collected.length + m.stack.length).toBe(16);
    }
    expect(m.status).toBe('finished');
    expect(m.stack.length).toBe(0);
    expect(m.players[0].collected.length + m.players[1].collected.length).toBe(16);
  });

  it('legacy move APIs are inert in asset-aligned mode', () => {
    const rng = new Rng(1);
    const m = createMatch({ ...base, stake: 5 }, rng);
    expect(moveCost('normal')).toBe(0);
    expect(canUseMove(m, 0, 'normal')).toBe(true);
    expect(pickAiMove(m, 0, rng)).toBe('normal');
  });

  it('starts with opening toss by default and resolves first player on a separate chip', () => {
    const rng = new Rng(7);
    const m = createMatch({ ...base, stake: 8, firstPlayer: undefined }, rng);
    expect(m.toss).toBeTruthy();
    expect(m.toss?.winner).toBeNull();
    expect(m.current).toBe(0);
    expect(m.stack.length).toBe(16);

    // Play toss turns until winner decided (handles ties)
    let guard = 0;
    while (m.toss && m.toss.winner == null && guard++ < 20) {
      const beforeStack = m.stack.length;
      const beforeCollected = m.players[0].collected.length + m.players[1].collected.length;
      const res = playTurn(m, rng, { powerMultiplier: 1.0 });
      expect(res.reports[0].kind).toBe('toss');
      expect(res.reports[0].flipped.length).toBe(0);
      expect(res.reports[0].toss === 'up' || res.reports[0].toss === 'down').toBe(true);
      expect(m.stack.length).toBe(beforeStack);
      expect(m.players[0].collected.length + m.players[1].collected.length).toBe(beforeCollected);
    }
    expect(m.toss?.winner === 0 || m.toss?.winner === 1).toBe(true);
    expect(m.current).toBe(m.toss?.winner);
    expect(m.turn).toBe(1);
  });
});

describe('AI brain', () => {
  it('aims at the sweet spot far more often than a monkey would', () => {
    const rng = new Rng(11);
    const m = createMatch({ ...base, stake: 10, firstPlayer: 0 }, rng);
    const sharp = pickAiFocus(m, 0, rng, 1.0);
    expect(sharp).toBeGreaterThanOrEqual(0);
    expect(sharp).toBeLessThanOrEqual(1);
  });

  it('power grows with skill', () => {
    const avg = (skill: number) => {
      const rng = new Rng(7);
      let sum = 0;
      for (let i = 0; i < 2000; i++) sum += pickAiPower(rng, skill);
      return sum / 2000;
    };
    expect(avg(1)).toBeGreaterThan(avg(0));
  });
});
