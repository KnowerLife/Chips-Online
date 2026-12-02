import type { Rarity } from '../Types';

/**
 * Central palette + typography for all scenes — the single source of truth for
 * the game's look (CHIPS / Сотки).
 *
 * Design language (yard / sotki-dvor inspired, adapted for play):
 *  - Warm near-black "yard" backgrounds with subtle grain and restrained glow.
 *  - Cream typography and lime accent for primary actions and highlights.
 *  - Purple as secondary accent; muted graphite panels with honest borders.
 *  - Bold display faces (Dela Gothic One / Oswald) and readable body (Manrope).
 *
 * Numeric entries (0x…) feed Phaser Graphics; string entries ('#…') feed text.
 * Token names are kept stable for compatibility across scenes/components.
 */
export const COLORS = {
  /* ── surfaces ───────────────────────────────────────────── */
  bg: 0x0c0c0b,
  bg0: 0x0c0c0b,
  bg1: 0x141412,
  bg2: 0x1a1b17,
  bg3: 0x23241f,
  panel: 0x1c1d19,
  panelAlt: 0x23241f,
  panelHi: 0x2b2d26,
  panelGlass: 0x1f201b,

  /* ── lines / strokes ────────────────────────────────────── */
  stroke: 0x3b3c36,
  strokeHi: 0x5a5c52,
  strokeGold: 0xd5ff45,

  /* ── accents ────────────────────────────────────────────── */
  accent: 0xd5ff45,
  accent2: 0xb48cff,
  accent3: 0x7fe37b,
  accent4: 0xff8f6b,

  // "gold*" tokens map to the primary lime accent for a cohesive yard look.
  goldNum: 0xd5ff45,
  goldDeep: 0x8fb62a,
  goldDark: 0x465a14,
  emerald: 0x7fe37b,
  emeraldDeep: 0x3f8f4a,
  emeraldDark: 0x1f4a26,
  cyan: 0x9edcff,
  cyanDeep: 0x3f7fa8,
  magenta: 0xff8fdb,
  magentaDeep: 0xa83a7a,
  violet: 0xb48cff,
  violetDeep: 0x6a49b8,
  orange: 0xffb04d,
  red: 0xff6b6b,
  redDeep: 0xb23a3a,
  redDark: 0x611d1d,

  /* ── semantic ───────────────────────────────────────────── */
  danger: 0xff6b6b,
  warning: 0xffb04d,
  success: 0x7fe37b,

  /* ── text (CSS colours) ─────────────────────────────────── */
  text: '#f6f1e4',
  textBright: '#fffdf7',
  dim: '#a39d90',
  gold: '#d5ff45',
  goldText: '#d5ff45',
} as const;

/** String (text-style) colours. */
export const TEXT_COLORS = {
  green: '#8ef08a',
  red: '#ff8a8a',
  gold: '#d5ff45',
  blue: '#9edcff',
  violet: '#c7a6ff',
  cyan: '#9edcff',
  magenta: '#ff9fe3',
};

/**
 * Display face first, then body stack. Fonts are loaded from Google Fonts in
 * index.html; fallbacks keep the UI readable if loading is delayed/offline.
 */
export const FONT_FAMILY =
  '"Manrope", "Trebuchet MS", system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif';

/** Strong display face for big headings/titles. */
export const DISPLAY_FONT_FAMILY =
  '"Dela Gothic One", "Oswald", "Impact", "Arial Black", sans-serif';

/* ───────────────────────── colour helpers ───────────────────────── */

/** 0xRRGGBB → '#rrggbb'. */
export function css(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`;
}

/** Linear blend between two packed colours. `t`=0 → a, `t`=1 → b. */
export function mix(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 0xff;
  const ag = (a >> 8) & 0xff;
  const ab = a & 0xff;
  const br = (b >> 16) & 0xff;
  const bg = (b >> 8) & 0xff;
  const bb = b & 0xff;
  const r = Math.round(ar + (br - ar) * t);
  const g = Math.round(ag + (bg - ag) * t);
  const bl = Math.round(ab + (bb - ab) * t);
  return (r << 16) | (g << 8) | bl;
}

/** Lighten toward white. */
export function lighten(color: number, t: number): number {
  return mix(color, 0xffffff, t);
}

/** Darken toward black. */
export function darken(color: number, t: number): number {
  return mix(color, 0x000000, t);
}

/**
 * Green → yellow → red "heat" ramp for power/streak meters. `t` is clamped to
 * `0…1`; the palette keys off the neon accents so it stays on-brand.
 */
export function heatColor(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  if (x < 0.45) return COLORS.cyan;
  if (x < 0.72) return COLORS.emerald;
  if (x < 0.88) return COLORS.orange;
  return COLORS.magenta;
}

/** Vivid rarity colour (numeric, for fills). */
export function rarityColor(rarity: Rarity): number {
  switch (rarity) {
    case 'common':
      return 0x9aa4c8;
    case 'rare':
      return 0x4fa3ff;
    case 'epic':
      return 0xb06bff;
    case 'legendary':
      return 0xffc94d;
  }
}

/** Bright aura colour used for rare+ glows. */
export function rarityGlow(rarity: Rarity): number {
  switch (rarity) {
    case 'common':
      return 0x6f7bb0;
    case 'rare':
      return 0x4fa3ff;
    case 'epic':
      return 0xb06bff;
    case 'legendary':
      return 0xffd76a;
  }
}

/** Localized rarity label. */
export function rarityLabel(rarity: Rarity): string {
  switch (rarity) {
    case 'common':
      return 'обычная';
    case 'rare':
      return 'редкая';
    case 'epic':
      return 'эпик';
    case 'legendary':
      return 'легенда';
  }
}

/** Short rarity label for tight chips/badges. */
export function rarityShort(rarity: Rarity): string {
  switch (rarity) {
    case 'common':
      return 'об';
    case 'rare':
      return 'ред';
    case 'epic':
      return 'эпик';
    case 'legendary':
      return 'легенд';
  }
}
