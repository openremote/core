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
 * The theme editor's model (docs/presentation.md, "Themes" and "The theme editor"): the edited document, commands for the undo history, the
 * server's rules mirrored in the client, the `PUT` body of a save and the contrast checks. Pure, no DOM.
 *
 * Token values are untrusted text. The document keeps what the user typed, also a value the server would refuse (the
 * editor shows the problem beside the field and Save stays blocked); the preview only ever gets `previewTokens`, which
 * drops every entry that does not pass the client mirror of the server's rule.
 */
import {
  THEME_MAX_TOKENS, THEME_TOKENS, THEME_TOKEN_NAME_MAX, deriveTokens, isThemeTokenName, sanitizeTokens, themeToken, themeValueProblem,
  tokenValue, type ThemeTokenGroup,
} from '../core/theme-tokens.js';
import { NAME_PATTERN, type ThemeChange, type ThemeDetail } from '../core/types.js';
import { AA_NORMAL, composite, contrastRatio, parseColor } from './color.js';

export interface ThemeDoc {
  displayName: string;
  description: string;
  isDefault: boolean;
  /** As typed, in the order of entry; may hold refused values. */
  tokens: Readonly<Record<string, string>>;
}

export interface ThemeCommandResult {
  document: ThemeDoc;
  changed: boolean;
  label: string;
  mergeKey?: string;
  error?: string;
}

export const DISPLAY_NAME_MAX = 120;
export const DESCRIPTION_MAX = 2000;
/** Reserved theme and state definition names (route segments). */
export const RESERVED_NAMES: readonly string[] = ['new'];

/** The problem of a new theme's (or state definition's) name, or undefined. */
export function definitionNameProblem(name: string, existing: readonly string[] = []): string | undefined {
  const n = name.trim();
  if (!NAME_PATTERN.test(n)) return 'Use 3 to 63 characters: lower case letters, digits and "-", starting with a letter.';
  if (RESERVED_NAMES.includes(n)) return `"${n}" is reserved.`;
  if (existing.includes(n)) return `The name ${n} is already taken.`;
  return undefined;
}

/** A free name for a copy: `<name>-copy`, `<name>-copy-2`, ... within the name rule. */
export function copyName(name: string, existing: readonly string[]): string {
  const base = `${name.slice(0, 55)}-copy`;
  if (!existing.includes(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const c = `${base}-${i}`;
    if (!existing.includes(c)) return c;
  }
  return `${base}-${Date.now() % 100000}`;
}

export function displayNameProblem(v: string): string | undefined {
  if (v.trim() === '') return 'Enter a display name.';
  if ([...v].length > DISPLAY_NAME_MAX) return `At most ${DISPLAY_NAME_MAX} characters.`;
  return undefined;
}

export function descriptionProblem(v: string): string | undefined {
  return [...v].length > DESCRIPTION_MAX ? `At most ${DESCRIPTION_MAX} characters.` : undefined;
}

/** The problem of a custom token name, or undefined (`self`: the name being renamed). */
export function tokenNameProblem(name: string, tokens: Readonly<Record<string, string>>, self?: string): string | undefined {
  if (name === '') return 'Enter a name such as --vs-brand-color.';
  if (name.length > THEME_TOKEN_NAME_MAX) return `At most ${THEME_TOKEN_NAME_MAX} characters.`;
  if (!isThemeTokenName(name)) return 'Start with --vs- or --or-, then lower case words joined by "-".';
  if (name !== self && Object.prototype.hasOwnProperty.call(tokens, name)) return `${name} is already set.`;
  return undefined;
}

/** The problem of a token value, as a sentence for the field (the server's rule). */
export function tokenValueProblem(value: string): string | undefined {
  const p = themeValueProblem(value);
  return p ? `${p.charAt(0).toUpperCase()}${p.slice(1)}.` : undefined;
}

export function fromStored(detail: Pick<ThemeDetail, 'displayName' | 'description' | 'isDefault' | 'tokens'>): ThemeDoc {
  const tokens: Record<string, string> = {};
  if (detail.tokens && typeof detail.tokens === 'object') {
    for (const [k, v] of Object.entries(detail.tokens)) if (typeof v === 'string') tokens[k] = v;
  }
  return { displayName: detail.displayName ?? '', description: detail.description ?? '', isDefault: detail.isDefault === true, tokens };
}

const unchanged = (doc: ThemeDoc, label: string, error?: string): ThemeCommandResult =>
  ({ document: doc, changed: false, label, ...(error ? { error } : {}) });

/** Sets a token's value (typing: one undo step per token within the merge window). */
export function setToken(doc: ThemeDoc, name: string, value: string): ThemeCommandResult {
  const label = `Change ${name}`;
  if (doc.tokens[name] === value) return unchanged(doc, label);
  if (!(name in doc.tokens) && Object.keys(doc.tokens).length >= THEME_MAX_TOKENS) {
    return unchanged(doc, label, `A theme holds at most ${THEME_MAX_TOKENS} tokens.`);
  }
  return { document: { ...doc, tokens: { ...doc.tokens, [name]: value } }, changed: true, label, mergeKey: `token:${name}` };
}

/** Removes a token: a catalogue token goes back to its default, a custom token goes away. */
export function resetToken(doc: ThemeDoc, name: string): ThemeCommandResult {
  const label = themeToken(name) ? `Reset ${name}` : `Remove ${name}`;
  if (!(name in doc.tokens)) return unchanged(doc, label);
  const tokens = { ...doc.tokens };
  delete tokens[name];
  return { document: { ...doc, tokens }, changed: true, label };
}

/** Adds a custom token (a name outside the catalogue, or a catalogue name not set yet). */
export function addToken(doc: ThemeDoc, name: string, value: string): ThemeCommandResult {
  const label = `Add ${name}`;
  const problem = tokenNameProblem(name, doc.tokens);
  if (problem) return unchanged(doc, label, problem);
  if (Object.keys(doc.tokens).length >= THEME_MAX_TOKENS) return unchanged(doc, label, `A theme holds at most ${THEME_MAX_TOKENS} tokens.`);
  return { document: { ...doc, tokens: { ...doc.tokens, [name]: value } }, changed: true, label };
}

/** Renames a custom token, keeping its place and value. */
export function renameToken(doc: ThemeDoc, from: string, to: string): ThemeCommandResult {
  const label = `Rename ${from}`;
  if (from === to || !(from in doc.tokens)) return unchanged(doc, label);
  const problem = tokenNameProblem(to, doc.tokens, from);
  if (problem) return unchanged(doc, label, problem);
  const tokens: Record<string, string> = {};
  for (const [k, v] of Object.entries(doc.tokens)) tokens[k === from ? to : k] = v;
  return { document: { ...doc, tokens }, changed: true, label };
}

export function setMeta(doc: ThemeDoc, patch: Partial<Pick<ThemeDoc, 'displayName' | 'description' | 'isDefault'>>): ThemeCommandResult {
  const key = Object.keys(patch)[0] ?? 'meta';
  const label = key === 'displayName' ? 'Change display name' : key === 'description' ? 'Change description' : 'Change default theme';
  const next = { ...doc, ...patch };
  if (next.displayName === doc.displayName && next.description === doc.description && next.isDefault === doc.isDefault) return unchanged(doc, label);
  return { document: next, changed: true, label, ...(key === 'isDefault' ? {} : { mergeKey: `meta:${key}` }) };
}

export interface ThemeProblem {
  /** `displayName`, `description`, `tokens`, or `tokens.<name>` (the server's paths). */
  path: string;
  message: string;
}

/** Every problem that keeps the document from being saved. */
export function themeProblems(doc: ThemeDoc): ThemeProblem[] {
  const out: ThemeProblem[] = [];
  const dn = displayNameProblem(doc.displayName);
  if (dn) out.push({ path: 'displayName', message: dn });
  const ds = descriptionProblem(doc.description);
  if (ds) out.push({ path: 'description', message: ds });
  const names = Object.keys(doc.tokens);
  if (names.length > THEME_MAX_TOKENS) out.push({ path: 'tokens', message: `At most ${THEME_MAX_TOKENS} tokens.` });
  for (const name of names) {
    if (!isThemeTokenName(name)) out.push({ path: `tokens.${name}`, message: 'Not a valid token name.' });
    const vp = tokenValueProblem(doc.tokens[name] as string);
    if (vp) out.push({ path: `tokens.${name}`, message: vp });
  }
  return out;
}

/** The tokens the preview may apply (refused entries dropped). */
export function previewTokens(doc: ThemeDoc): Record<string, string> {
  return sanitizeTokens(doc.tokens);
}

/** The `PUT` body: only members that differ from what was read. */
export function changeFor(base: ThemeDoc, doc: ThemeDoc, revision: number): ThemeChange {
  const out: ThemeChange = { revision };
  if (doc.displayName !== base.displayName) out.displayName = doc.displayName.trim();
  if (doc.description !== base.description) out.description = doc.description;
  if (doc.isDefault !== base.isDefault) out.isDefault = doc.isDefault;
  const a = JSON.stringify(Object.entries(base.tokens).sort());
  const b = JSON.stringify(Object.entries(doc.tokens).sort());
  if (a !== b) out.tokens = { ...doc.tokens };
  return out;
}

/** The `PUT` body with every member (after "Overwrite" in the conflict dialog). */
export function fullChange(doc: ThemeDoc, revision: number): ThemeChange {
  return { revision, displayName: doc.displayName.trim(), description: doc.description, isDefault: doc.isDefault, tokens: { ...doc.tokens } };
}

/** Catalogue tokens by group, in the catalogue's order. */
export function catalogueGroups(): Array<{ group: ThemeTokenGroup; tokens: typeof THEME_TOKENS[number][] }> {
  const groups: ThemeTokenGroup[] = ['Colours', 'State colours', 'Typography', 'Shape'];
  return groups.map((group) => ({ group, tokens: THEME_TOKENS.filter((t) => t.group === group) }));
}

/** Set tokens that are not in the catalogue (the "Custom tokens" section). */
export function customTokenNames(doc: ThemeDoc): string[] {
  return Object.keys(doc.tokens).filter((n) => !themeToken(n));
}

// ---- Contrast ----

/**
 * The value a widget uses for `name` under this theme: the token or the first token of its fallback chain the theme
 * sets (`TOKEN_FALLBACKS`, derived tokens included), else the chain's last value (the catalogue default).
 */
export function effectiveValue(tokens: Readonly<Record<string, string>>, name: string): string | undefined {
  return tokenValue(tokens, name);
}

export interface ContrastCheck {
  id: string;
  /** What is checked, for example "Text on surface". */
  label: string;
  fg: string;
  bg: string;
  /** Undefined when a colour is not one the editor can compute (`inherit`, a gradient). */
  ratio?: number;
  pass?: boolean;
}

const PAIRS: ReadonlyArray<[string, string, string, string]> = [
  ['text-surface', 'Text on surface', '--vs-text', '--vs-surface'],
  ['muted-surface', 'Secondary text on surface', '--vs-text-muted', '--vs-surface'],
  ['text-header', 'Text on table header', '--vs-header-text', '--vs-header-background'],
  ['accent', 'Text on accent (primary button)', '--vs-on-accent-color', '--vs-accent'],
  ['good', 'State "good"', '--vs-state-good', '--vs-state-good-bg'],
  ['warning', 'State "warning"', '--vs-state-warning', '--vs-state-warning-bg'],
  ['critical', 'State "critical"', '--vs-state-critical', '--vs-state-critical-bg'],
  ['info', 'State "info"', '--vs-state-info', '--vs-state-info-bg'],
  ['neutral', 'State "neutral"', '--vs-state-neutral', '--vs-state-neutral-bg'],
];

/**
 * The WCAG AA checks (4.5:1 for normal text) of the theme as it would show: text on surface and each state's text on
 * its background. Each colour is computed with the fallback chain the built-in widgets use (`TOKEN_FALLBACKS`, the
 * derived state backgrounds of `deriveTokens`); a background that is not opaque is painted over the surface. Only
 * valid values count (a refused value is not applied either).
 */
export function contrastChecks(doc: ThemeDoc): ContrastCheck[] {
  const tokens = deriveTokens(previewTokens(doc));
  const lookup: Record<string, string> = {};
  for (const t of THEME_TOKENS) lookup[t.name] = effectiveValue(tokens, t.name) ?? t.default;
  for (const [k, v] of Object.entries(tokens)) lookup[k] = v;
  const surface = parseColor(effectiveValue(tokens, '--vs-surface'), lookup);
  const page = surface ? composite(surface, WHITE) : WHITE;
  return PAIRS.map(([id, label, fgName, bgName]) => {
    const fgValue = effectiveValue(tokens, fgName) ?? '';
    const bgValue = effectiveValue(tokens, bgName) ?? '';
    const fg = parseColor(fgValue, lookup);
    const bg = parseColor(bgValue, lookup);
    const check: ContrastCheck = { id, label, fg: fgName, bg: bgName };
    if (fg && bg) {
      check.ratio = contrastRatio(fg, bg, page);
      check.pass = check.ratio >= AA_NORMAL;
    }
    return check;
  });
}

const WHITE = { r: 255, g: 255, b: 255, a: 1 };
