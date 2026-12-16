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
 * The theme token catalogue and the one place where theme values reach the DOM (docs/presentation.md, "How a theme is chosen").
 *
 * A theme is a set of CSS custom properties. The runtime writes them as inline custom properties on a view's
 * `.vs-view` element (`applyTokens`); they inherit through every shadow root. Only names that pass the contract's
 * name pattern and values that pass its value rule are written, always with `style.setProperty` (a value is
 * untrusted text: it never becomes markup or a style sheet). Removing a theme removes exactly the properties it set.
 *
 * The catalogue lists the documented tokens with group, type, default and description; the theme editor shows
 * it, `resolveTheme` overlays a theme over the defaults (`ctx.theme`). The defaults are the values the built-in
 * widgets show without a theme; where a widget's own fallback chain keeps the Manager's colours
 * (`var(--vs-text, var(--or-app-color3, #4c4c4c))`), the default is that colour.
 */

export type ThemeTokenGroup = 'Colours' | 'State colours' | 'Typography' | 'Shape';
export type ThemeTokenType = 'color' | 'length' | 'font' | 'text';

export interface ThemeToken {
  /** The custom property, for example `--vs-surface`. */
  name: string;
  group: ThemeTokenGroup;
  type: ThemeTokenType;
  /** The value the built-in widgets use when no theme sets the token. */
  default: string;
  description: string;
}

/** Token names (docs/presentation.md, "Themes"): `--vs-…` or `--or-…`, lower case words joined by `-`. */
export const THEME_TOKEN_NAME = /^--(vs|or)-[a-z0-9]+(-[a-z0-9]+)*$/;
export const THEME_TOKEN_NAME_MAX = 64;
export const THEME_TOKEN_VALUE_MAX = 200;
export const THEME_MAX_TOKENS = 200;

/** Parts a token value must not contain (docs/presentation.md, "Themes"; compared case-insensitively). */
// The contract's list plus what the server also refuses (docs/presentation.md, the server's additions): `image(`,
// `image-set(` and `src(` load a plain string as an address.
const FORBIDDEN_PARTS = [';', '{', '}', '<', '>', '\\', '\n', '\r', 'url(', 'expression(', '@import', 'javascript:', 'image(', 'image-set(', 'src('];
const CONTROL = /[\u0000-\u001f\u007f]/;

const token = (name: string, group: ThemeTokenGroup, type: ThemeTokenType, def: string, description: string): ThemeToken =>
  ({ name, group, type, default: def, description });

/** The state tones (docs/presentation.md, "State definitions"); each has `--vs-state-<tone>` (text) and `--vs-state-<tone>-bg`. */
const TONES = ['good', 'warning', 'critical', 'info', 'neutral'] as const;

/** How much of a tone colour its derived background takes (`deriveTokens`), in per cent. */
export const TONE_TINT = 15;

/**
 * The documented tokens. The six Manager colours (`--or-app-color1..6`) are the base of everything; the `--vs-*`
 * tokens refine them (a widget reads `--vs-text` first and falls back to `--or-app-color3`).
 */
export const THEME_TOKENS: readonly ThemeToken[] = Object.freeze([
  token('--or-app-color1', 'Colours', 'color', '#ffffff', 'Manager colour 1: surfaces (cards, inputs, tables).'),
  token('--or-app-color2', 'Colours', 'color', '#f9f9f9', 'Manager colour 2: secondary background (table header).'),
  token('--or-app-color3', 'Colours', 'color', '#4c4c4c', 'Manager colour 3: text.'),
  token('--or-app-color4', 'Colours', 'color', '#4d9d2a', 'Manager colour 4: accent (buttons, selection, first chart series).'),
  token('--or-app-color5', 'Colours', 'color', '#cccccc', 'Manager colour 5: borders and lines.'),
  token('--or-app-color6', 'Colours', 'color', '#be0000', 'Manager colour 6: errors.'),
  token('--vs-background', 'Colours', 'color', '#f9f9f9', 'Page background behind the widgets: the whole view, containers and empty areas included. A dark theme sets it together with --vs-surface and --vs-text.'),
  token('--vs-surface', 'Colours', 'color', '#ffffff', 'Background of widgets with a surface (value display, table, input, menu).'),
  token('--vs-text', 'Colours', 'color', '#4c4c4c', 'Text colour of the widgets.'),
  token('--vs-text-muted', 'Colours', 'color', '#6b6b6b', 'Secondary text (labels, hints, pager; not set: the text colour, in charts this default).'),
  token('--vs-border', 'Colours', 'color', '#cccccc', 'Borders and grid lines.'),
  token('--vs-accent', 'Colours', 'color', '#4d9d2a', 'Accent of buttons, the selected row and the active menu item.'),
  token('--vs-on-accent-color', 'Colours', 'color', '#ffffff', 'Text on the accent colour (primary button).'),
  token('--vs-focus-color', 'Colours', 'color', '#4d9d2a', 'Keyboard focus outline.'),
  token('--vs-hover-background', 'Colours', 'color', 'rgba(0, 0, 0, 0.06)', 'Background of a hovered row, item or button.'),
  token('--vs-selected-background', 'Colours', 'color', 'rgba(77, 157, 42, 0.16)', 'Background of a selected row or the active menu item.'),
  token('--vs-header-background', 'Colours', 'color', '#f5f5f5', 'Background of the table header (not set: --vs-surface, then --or-app-color2, then this default).'),
  token('--vs-header-text', 'Colours', 'color', '#4c4c4c', 'Text of the table header (not set: --vs-text, then --or-app-color3).'),
  token('--vs-scrollbar-color', 'Colours', 'text', 'auto', 'Scroll bars: thumb and track colour, for example "#2c3742 #12181f" (auto: the browser\'s).'),
  token('--vs-chart-palette', 'Colours', 'text', '#5470c6, #fac858, #ee6666, #73c0de, #9a60b4, #fc8452, #3ba272, #ea7ccc', 'Chart series colours after the accent (the first series), separated by commas.'),
  token('--vs-state-good', 'State colours', 'color', '#2e7d32', 'Text of the tone "good".'),
  token('--vs-state-good-bg', 'State colours', 'color', '#e8f5e9', `Background of the tone "good" (badge, table cell). Not set while a theme sets --vs-state-good: that colour at ${TONE_TINT}% over what is behind it (readable on light and dark pages); else this default.`),
  token('--vs-state-warning', 'State colours', 'color', '#8a5300', 'Text of the tone "warning".'),
  token('--vs-state-warning-bg', 'State colours', 'color', '#fff4e0', `Background of the tone "warning" (badge, table cell). Not set while a theme sets --vs-state-warning: that colour at ${TONE_TINT}% over what is behind it (readable on light and dark pages); else this default.`),
  token('--vs-state-critical', 'State colours', 'color', '#b00020', 'Text of the tone "critical".'),
  token('--vs-state-critical-bg', 'State colours', 'color', '#fdecea', `Background of the tone "critical" (badge, table cell). Not set while a theme sets --vs-state-critical: that colour at ${TONE_TINT}% over what is behind it (readable on light and dark pages); else this default.`),
  token('--vs-state-info', 'State colours', 'color', '#1f6fb2', 'Text of the tone "info".'),
  token('--vs-state-info-bg', 'State colours', 'color', '#e3f0fb', `Background of the tone "info" (badge, table cell). Not set while a theme sets --vs-state-info: that colour at ${TONE_TINT}% over what is behind it (readable on light and dark pages); else this default.`),
  token('--vs-state-neutral', 'State colours', 'color', '#555555', 'Text of the tone "neutral".'),
  token('--vs-state-neutral-bg', 'State colours', 'color', '#f0f0f0', `Background of the tone "neutral" (badge, table cell). Not set while a theme sets --vs-state-neutral: that colour at ${TONE_TINT}% over what is behind it (readable on light and dark pages); else this default.`),
  token('--vs-font-family', 'Typography', 'font', 'inherit', 'Font of the widgets (inherit: the page\'s font).'),
  token('--vs-font-size', 'Typography', 'length', 'inherit', 'Base font size of the widgets (inherit: the page\'s size).'),
  token('--vs-label-font-size', 'Typography', 'length', '0.85em', 'Size of labels and small texts.'),
  token('--vs-value-font-size', 'Typography', 'length', '1.8em', 'Size of the value of a value display.'),
  token('--vs-radius', 'Shape', 'length', '4px', 'Corner radius of widgets, inputs, buttons and badges.'),
  token('--vs-spacing', 'Shape', 'length', '8px', 'Inner spacing of widgets with a surface.'),
]);

const BY_NAME = new Map(THEME_TOKENS.map((t) => [t.name, t]));

/** The catalogue entry of a token name. */
export function themeToken(name: string): ThemeToken | undefined {
  return BY_NAME.get(name);
}

/** True for a token name of the contract's pattern (at most 64 characters). */
export function isThemeTokenName(name: unknown): name is string {
  return typeof name === 'string' && name.length <= THEME_TOKEN_NAME_MAX && THEME_TOKEN_NAME.test(name);
}

/**
 * The problem of a token value, or undefined when it is acceptable. The server's rule (docs/presentation.md, "Themes" and the
 * server's additions): 1..200 characters, no leading or trailing white space (the server does not trim), no
 * control character, none of `;`, `{`, `}`, `<`, `>`, `\`, `url(`, `expression(`, `@import`, `javascript:`,
 * `image(`, `image-set(`, `src(` (case insensitive).
 */
export function themeValueProblem(value: unknown): string | undefined {
  if (typeof value !== 'string') return 'must be a text';
  if (value.trim().length === 0) return 'must not be empty';
  if (value.length > THEME_TOKEN_VALUE_MAX) return `at most ${THEME_TOKEN_VALUE_MAX} characters`;
  if (value !== value.trim()) return 'must not start or end with white space';
  const lower = value.toLowerCase();
  const bad = FORBIDDEN_PARTS.find((p) => lower.includes(p));
  if (bad !== undefined) return `must not contain ${bad === '\n' || bad === '\r' ? 'a line break' : bad}`;
  if (CONTROL.test(value)) return 'must not contain a control character';
  return undefined;
}

export function isThemeTokenValue(value: unknown): value is string {
  return themeValueProblem(value) === undefined;
}

/**
 * The usable entries of an untrusted token map (a server answer, an editor's unsaved state): valid names and values
 * only, at most 200 entries. Anything else is dropped.
 */
export function sanitizeTokens(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  let n = 0;
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (n >= THEME_MAX_TOKENS) break;
    if (!isThemeTokenName(name) || !isThemeTokenValue(value)) continue;
    out[name] = value as string;
    n++;
  }
  return out;
}

/** The catalogue defaults as a map. */
export function catalogueDefaults(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of THEME_TOKENS) out[t.name] = t.default;
  return out;
}

/**
 * The tokens a theme implies without setting them: a state tone whose text colour the theme sets but whose
 * background it does not gets `--vs-state-<tone>-bg: color-mix(in srgb, var(--vs-state-<tone>) 15%, transparent)`,
 * the tone colour over whatever is behind the badge, so that a dark theme that sets only the tone colours keeps its
 * badges readable. An explicit `-bg` wins; a theme that sets neither keeps the catalogue default. A new map.
 */
export function deriveTokens(tokens: Readonly<Record<string, string>>): Record<string, string> {
  const out = { ...tokens };
  for (const tone of TONES) {
    const color = `--vs-state-${tone}`;
    const background = `${color}-bg`;
    if (out[color] !== undefined && out[background] === undefined) out[background] = `color-mix(in srgb, var(${color}) ${TONE_TINT}%, transparent)`;
  }
  return out;
}

/** `ctx.theme`: the catalogue defaults overlaid by the (sanitized, derived) tokens of a theme. A new object every call. */
export function resolveTheme(tokens?: Record<string, string> | null): Record<string, string> {
  return { ...catalogueDefaults(), ...deriveTokens(sanitizeTokens(tokens ?? {})) };
}

/** The names each element got from `applyTokens` (so that exactly those are removed again). */
const applied = new WeakMap<HTMLElement, Set<string>>();

/**
 * Writes a token map as inline custom properties on `element` and removes the ones an earlier call set that the new
 * map does not have; `null` / `undefined` / `{}` removes them all. Properties not set by this function are never
 * touched. Invalid names and values are skipped; the tokens the map implies (`deriveTokens`) are written with it.
 * Returns the names now set.
 */
export function applyTokens(element: HTMLElement, tokens: Record<string, string> | null | undefined): string[] {
  const next = deriveTokens(sanitizeTokens(tokens ?? {}));
  const before = applied.get(element) ?? new Set<string>();
  for (const name of before) {
    if (!Object.prototype.hasOwnProperty.call(next, name)) element.style.removeProperty(name);
  }
  const now = new Set<string>();
  for (const [name, value] of Object.entries(next)) {
    if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
    now.add(name);
  }
  if (now.size > 0) applied.set(element, now);
  else applied.delete(element);
  return [...now];
}

/** Removes every property `applyTokens` set on `element`. */
export function clearTokens(element: HTMLElement): void {
  applyTokens(element, null);
}

/** The names `applyTokens` has set on `element` (diagnostics, tests). */
export function appliedTokens(element: HTMLElement): string[] {
  return [...(applied.get(element) ?? [])];
}

/** How a built-in widget reads a colour token after the token itself (`TOKEN_FALLBACKS`). */
export interface TokenFallback {
  /** The tokens read in turn when the token is not set. */
  after: readonly string[];
  /** The value when none of them is set. */
  last: string;
  /** The CSS writes `var(<token>, inherit)`: the inherited colour is the widget's text, which is `after` and `last`. */
  inherit?: true;
}

/**
 * The fallback chains of the colours the built-in widgets use (their `widget.css`, for example
 * `var(--vs-header-text, var(--vs-text, var(--or-app-color3, #4c4c4c)))`): the one definition the theme editor's
 * contrast checks and effective values are computed from. A token not listed here falls back to its catalogue
 * default directly. A test compares these chains with the built-ins' CSS, so the two cannot drift apart unnoticed.
 */
export const TOKEN_FALLBACKS: Readonly<Record<string, TokenFallback>> = Object.freeze({
  '--vs-text': { after: ['--or-app-color3'], last: '#4c4c4c' },
  '--vs-text-muted': { after: ['--vs-text', '--or-app-color3'], last: '#4c4c4c', inherit: true },
  '--vs-surface': { after: ['--or-app-color1'], last: '#ffffff' },
  '--vs-border': { after: ['--or-app-color5'], last: '#cccccc' },
  '--vs-accent': { after: ['--or-app-color4'], last: '#4d9d2a' },
  '--vs-on-accent-color': { after: [], last: '#ffffff' },
  '--vs-header-background': { after: ['--vs-surface', '--or-app-color2'], last: '#f5f5f5' },
  '--vs-header-text': { after: ['--vs-text', '--or-app-color3'], last: '#4c4c4c' },
});

function fallbackOf(name: string): TokenFallback | undefined {
  const f = TOKEN_FALLBACKS[name];
  if (f) return f;
  const t = themeToken(name);
  return t ? { after: [], last: t.default } : undefined;
}

/** The CSS a widget writes for a token with its fallback chain (`var(--a, var(--b, #fff))`); '' for an unknown name. */
export function tokenVar(name: string): string {
  const f = fallbackOf(name);
  if (!f) return '';
  if (f.inherit) return `var(${name}, inherit)`;
  return [name, ...f.after].reduceRight((inner, n) => `var(${n}, ${inner})`, f.last);
}

/**
 * The value a built-in widget uses for a token under a theme's tokens: the first of the token and its chain that the
 * theme sets (derived tokens included, `deriveTokens`), else the chain's last value. Undefined for an unknown name
 * the theme does not set.
 */
export function tokenValue(tokens: Readonly<Record<string, string>>, name: string): string | undefined {
  const all = deriveTokens(tokens);
  const f = fallbackOf(name);
  for (const n of [name, ...(f?.after ?? [])]) if (all[n] !== undefined) return all[n];
  return f?.last;
}

/** The text colour token of a state tone (`var(--vs-state-<tone>)`) with the catalogue default as fallback. */
export function toneColor(tone: string): string {
  return themeToken(`--vs-state-${tone}`) ? tokenVar(`--vs-state-${tone}`) : '';
}

/**
 * The background token of a state tone (`var(--vs-state-<tone>-bg)`) with the catalogue default as fallback. A theme
 * that sets only the tone colour gets a background derived from it (`deriveTokens`, written with the theme).
 */
export function toneBackground(tone: string): string {
  return themeToken(`--vs-state-${tone}-bg`) ? tokenVar(`--vs-state-${tone}-bg`) : '';
}
