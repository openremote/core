/*
 * View Studio for OpenRemote
 * Copyright (C) 2026 Can Otruş <canotrus@gmail.com>
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Colour parsing and the WCAG 2.x contrast ratio for the theme editor's warnings (docs/presentation.md, "The theme editor"). Understands
 * the forms a theme value or a state colour usually takes: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()` /
 * `rgba()` / `hsl()` / `hsla()` (comma or space syntax, `/` alpha, `%` and `deg`), `transparent`, a few common
 * names, `color-mix(in srgb, <colour> p%, transparent)` and `var(--token)` resolved through a token map. Anything else is "unknown" and is not checked. Pure.
 */

export interface Rgba {
  r: number;
  g: number;
  b: number;
  /** 0..1 */
  a: number;
}

const NAMED: Record<string, string> = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', gray: '#808080', grey: '#808080',
  silver: '#c0c0c0', yellow: '#ffff00', orange: '#ffa500', navy: '#000080', teal: '#008080', maroon: '#800000',
  purple: '#800080', lime: '#00ff00', aqua: '#00ffff', fuchsia: '#ff00ff', olive: '#808000',
};

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

function hex(v: string): Rgba | undefined {
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(v);
  if (!m) return undefined;
  let h = m[1] as string;
  if (h.length <= 4) h = [...h].map((c) => c + c).join('');
  const n = (i: number): number => parseInt(h.slice(i, i + 2), 16);
  return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
}

function channel(part: string, max: number): number | undefined {
  const p = part.trim();
  if (p === '') return undefined;
  const pct = p.endsWith('%');
  const n = Number(pct ? p.slice(0, -1) : p);
  if (!Number.isFinite(n)) return undefined;
  return pct ? (n / 100) * max : n;
}

function alpha(part: string | undefined): number | undefined {
  if (part === undefined) return 1;
  const a = channel(part, 1);
  return a === undefined ? undefined : clamp(a, 0, 1);
}

function hue(part: string): number | undefined {
  const p = part.trim().toLowerCase();
  const n = Number(p.endsWith('deg') ? p.slice(0, -3) : p);
  return Number.isFinite(n) ? ((n % 360) + 360) % 360 : undefined;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number): number => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number): number => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

function func(v: string): Rgba | undefined {
  const m = /^(rgba?|hsla?)\(\s*([^)]*)\)$/i.exec(v);
  if (!m) return undefined;
  const name = (m[1] as string).toLowerCase();
  const body = m[2] as string;
  let parts: string[];
  let a: string | undefined;
  if (body.includes(',')) {
    parts = body.split(',').map((x) => x.trim());
    if (parts.length === 4) a = parts.pop();
  } else {
    const [main, al] = body.split('/');
    parts = (main ?? '').trim().split(/\s+/);
    a = al?.trim();
  }
  if (parts.length !== 3) return undefined;
  const al = alpha(a);
  if (al === undefined) return undefined;
  if (name.startsWith('rgb')) {
    const [r, g, b] = parts.map((x) => channel(x, 255));
    if (r === undefined || g === undefined || b === undefined) return undefined;
    return { r: clamp(r, 0, 255), g: clamp(g, 0, 255), b: clamp(b, 0, 255), a: al };
  }
  const h = hue(parts[0] as string);
  const s = channel(parts[1] as string, 1);
  const l = channel(parts[2] as string, 1);
  if (h === undefined || s === undefined || l === undefined) return undefined;
  const [r, g, b] = hslToRgb(h, clamp(s, 0, 1), clamp(l, 0, 1));
  return { r, g, b, a: al };
}

/**
 * A colour value as RGBA; `tokens` resolves `var(--name)` and `var(--name, fallback)` (at most 8 levels deep).
 * Undefined when the value is not a colour this function understands (`inherit`, a gradient, an unknown token).
 */
export function parseColor(value: string | undefined, tokens: Record<string, string> = {}, depth = 0): Rgba | undefined {
  if (value === undefined || depth > 8) return undefined;
  const v = value.trim();
  const lower = v.toLowerCase();
  if (lower === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  if (NAMED[lower]) return hex(NAMED[lower] as string);
  if (v.startsWith('#')) return hex(v);
  const vm = /^var\(\s*(--[A-Za-z0-9-]+)\s*(?:,\s*(.+))?\)$/.exec(v);
  if (vm) {
    const resolved = tokens[vm[1] as string];
    if (resolved !== undefined) return parseColor(resolved, tokens, depth + 1);
    return vm[2] !== undefined ? parseColor(vm[2], tokens, depth + 1) : undefined;
  }
  const mix = /^color-mix\(\s*in\s+srgb\s*,\s*(.+?)\s+(\d{1,3}(?:\.\d+)?)%\s*,\s*transparent\s*\)$/i.exec(v);
  if (mix) {
    // `color-mix(in srgb, X p%, transparent)`: X with p% of its opacity (derived state backgrounds).
    const c = parseColor(mix[1], tokens, depth + 1);
    const p = Number(mix[2]);
    return c && p <= 100 ? { ...c, a: c.a * (p / 100) } : undefined;
  }
  return func(v);
}

/** `fg` painted over `bg` (alpha compositing); the result is opaque when `bg` is. */
export function composite(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a + bg.a * (1 - fg.a);
  if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
  const mix = (f: number, b: number): number => (f * fg.a + b * bg.a * (1 - fg.a)) / a;
  return { r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b), a };
}

/** WCAG relative luminance of an opaque colour. */
export function relativeLuminance(c: Rgba): number {
  const lin = (x: number): number => {
    const s = x / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };

/**
 * The contrast ratio (1..21) of text `fg` on `bg`. A transparent background is painted over `page` (white unless
 * given), then the text over the result.
 */
export function contrastRatio(fg: Rgba, bg: Rgba, page: Rgba = WHITE): number {
  const back = composite(bg, page);
  const front = composite(fg, back);
  const l1 = relativeLuminance(front);
  const l2 = relativeLuminance(back);
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

/** WCAG AA for normal text. */
export const AA_NORMAL = 4.5;

/** A ratio rounded down to two decimals for display (never shows a pass that is not one). */
export function formatRatio(ratio: number): string {
  return (Math.floor(ratio * 100) / 100).toFixed(2);
}

/** `#rrggbb` of an opaque colour (for `<input type="color">`, which knows no alpha). */
export function toHex(c: Rgba): string {
  const h = (x: number): string => Math.round(clamp(x, 0, 255)).toString(16).padStart(2, '0');
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}
