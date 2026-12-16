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
 * The localization editor's model (docs/presentation.md, "The localization editor"): the stored layers as read, the working copy, the grid's rows
 * and filters, the server's rules mirrored in the client, and the `PATCH` bodies of a save. Pure, no DOM.
 *
 * Layers: `system` (read-only, shown as placeholders and optional read-only rows), `default` and the languages. The
 * working copy holds per layer `key -> {value, context?}`; a missing key is "no text" (the runtime falls back). The
 * context is a note per key: the grid shows one Context column and a change writes it to every layer that has the
 * key. Saving sends one `PATCH` per changed layer (`remove` the keys that went, `set` the ones that are new or changed).
 */
import type { LocaleEntry, LocalePatch } from '../core/types.js';

export const DEFAULT_LOCALE = 'default';
export const SYSTEM_LOCALE = 'system';
/** Language ids (docs/presentation.md, "Layers and lookup"): language, optional script, optional region. */
export const LOCALE_PATTERN = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-[A-Z]{2})?$/;
export const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
export const VALUE_MAX = 2000;
export const CONTEXT_MAX = 500;
export const KEYS_PER_LOCALE = 5000;
export const LOCALES_PER_REALM = 200;

export type TokenMap = Record<string, LocaleEntry>;

/** One stored layer as last read (or created by this editor and not saved yet: `exists` false, revision 0). */
export interface LayerBase {
  locale: string;
  revision: number;
  exists: boolean;
  tokens: TokenMap;
}

export interface LocalizationState {
  /** The read-only layer: the English texts. */
  system: TokenMap;
  /**
   * The read-only layer as the lookup of a language with a shipped translation uses it (`GET
   * /localization/system?locale=<language>`), per language.
   */
  systemTranslations: Record<string, TokenMap>;
  /** `default` first, then the languages in the order shown. */
  locales: string[];
  /** As last read from the server, per locale. */
  base: Record<string, LayerBase>;
  /** The working copy, per locale. */
  work: Record<string, TokenMap>;
}

/** Code points, as the server counts. */
export function codePoints(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

/** The problem of a language id the user wants to add, or undefined. */
export function localeIdProblem(id: string, existing: readonly string[]): string | undefined {
  const v = id.trim();
  if (v === '') return 'Enter a language id, for example tr or pt-BR.';
  if (v === SYSTEM_LOCALE || v === DEFAULT_LOCALE) return `"${v}" is reserved.`;
  if (!LOCALE_PATTERN.test(v)) return 'Use a language code in lower case, optionally a script and a region: tr, en-GB, zh-Hant-TW.';
  if (existing.includes(v)) return `The language ${v} is already there.`;
  return undefined;
}

/** The problem of a key, or undefined (`others` are the keys that exist; the key itself may be in it when renaming). */
export function keyProblem(key: string, others: ReadonlySet<string> | readonly string[], self?: string): string | undefined {
  if (key === '') return 'Enter a key.';
  if (!KEY_PATTERN.test(key)) return 'Letters, digits, ".", "_" and "-", starting with a letter or digit, at most 120 characters.';
  const has = Array.isArray(others) ? (others as readonly string[]).includes(key) : (others as ReadonlySet<string>).has(key);
  if (has && key !== self) return `The key ${key} already exists.`;
  return undefined;
}

export function valueProblem(value: string): string | undefined {
  return codePoints(value) > VALUE_MAX ? `At most ${VALUE_MAX} characters.` : undefined;
}

export function contextProblem(context: string): string | undefined {
  return codePoints(context) > CONTEXT_MAX ? `At most ${CONTEXT_MAX} characters.` : undefined;
}

/** Suggestions for the add-language field: common ids that are not there yet and start with what was typed. */
export const COMMON_LOCALES: readonly string[] = ['en', 'tr', 'de', 'fr', 'es', 'it', 'nl', 'pt', 'pt-BR', 'pl', 'cs', 'sv', 'da',
  'fi', 'nb', 'ru', 'uk', 'ar', 'he', 'zh-Hans', 'zh-Hant', 'ja', 'ko', 'en-GB', 'en-US', 'de-AT', 'de-CH', 'fr-CA', 'es-MX'];

export function localeSuggestions(typed: string, existing: readonly string[], limit = 8): string[] {
  const q = typed.trim().toLowerCase();
  return COMMON_LOCALES.filter((l) => !existing.includes(l) && (q === '' || l.toLowerCase().startsWith(q))).slice(0, limit);
}

function cloneMap(m: TokenMap): TokenMap {
  const out: TokenMap = {};
  for (const [k, e] of Object.entries(m)) out[k] = e.context !== undefined ? { value: e.value, context: e.context } : { value: e.value };
  return out;
}

/** An entry of an untrusted server map, or undefined. */
function entryOf(raw: unknown): LocaleEntry | undefined {
  if (typeof raw === 'string') return { value: raw };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r['value'] !== 'string') return undefined;
  return typeof r['context'] === 'string' && r['context'] !== '' ? { value: r['value'], context: r['context'] } : { value: r['value'] };
}

/** The usable entries of a server token map. */
export function normalizeTokenMap(raw: unknown): TokenMap {
  const out: TokenMap = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const e = entryOf(v);
    if (e) out[k] = e;
  }
  return out;
}

/** Orders locales: `default` first, then the languages by id. */
export function orderLocales(locales: Iterable<string>): string[] {
  const set = new Set(locales);
  set.delete(SYSTEM_LOCALE);
  set.delete(DEFAULT_LOCALE);
  return [DEFAULT_LOCALE, ...[...set].sort()];
}

/** A fresh state from what was read (`layers` must include `default`). */
export function createState(system: TokenMap, layers: readonly LayerBase[], systemTranslations: Record<string, TokenMap> = {}): LocalizationState {
  const base: Record<string, LayerBase> = {};
  const work: Record<string, TokenMap> = {};
  for (const l of layers) {
    if (l.locale === SYSTEM_LOCALE) continue;
    base[l.locale] = { ...l, tokens: cloneMap(l.tokens) };
    work[l.locale] = cloneMap(l.tokens);
  }
  if (!base[DEFAULT_LOCALE]) {
    base[DEFAULT_LOCALE] = { locale: DEFAULT_LOCALE, revision: 0, exists: false, tokens: {} };
    work[DEFAULT_LOCALE] = {};
  }
  const translations: Record<string, TokenMap> = {};
  for (const [l, m] of Object.entries(systemTranslations)) translations[l] = cloneMap(m);
  return { system: cloneMap(system), systemTranslations: translations, locales: orderLocales(Object.keys(base)), base, work };
}

/** Every realm key (in any writable layer), sorted. */
export function realmKeys(s: LocalizationState): string[] {
  const keys = new Set<string>();
  for (const l of s.locales) for (const k of Object.keys(s.work[l] ?? {})) keys.add(k);
  return [...keys].sort(compareKeys);
}

export function compareKeys(a: string, b: string): number {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
}

/** The context of a key: the first non-empty one of `default`, then the languages, then `system`. */
export function contextOf(s: LocalizationState, key: string): string {
  for (const l of s.locales) {
    const c = s.work[l]?.[key]?.context;
    if (c) return c;
  }
  return s.system[key]?.context ?? '';
}

/**
 * The lookup chain of a locale, most specific first, as the runtime's (docs/presentation.md, "Layers and lookup"):
 * `pt-BR`, `pt`, `default`; `zh-Hant-TW`, `zh-Hant`, `zh`, `default`; `default` alone for `default`.
 */
export function lookupChain(locale: string): string[] {
  const out: string[] = [];
  for (let l = locale; l && l !== DEFAULT_LOCALE; l = l.includes('-') ? l.substring(0, l.lastIndexOf('-')) : '') out.push(l);
  out.push(DEFAULT_LOCALE);
  return out;
}

/**
 * The system text of a key as the lookup of `locale` uses it: from the shipped translation of the most specific
 * language of its chain that has one, else the English text.
 */
export function systemEntryOf(s: LocalizationState, locale: string, key: string): LocaleEntry | undefined {
  for (const l of lookupChain(locale)) {
    const translated = s.systemTranslations[l]?.[key];
    if (translated) return translated;
  }
  return s.system[key];
}

/**
 * What a layer falls back to when it has no text, as the runtime would show it: the less specific language rows of
 * its chain (`pt` for `pt-BR`), then `default`, then `system` in that language (for `default`: `system` in English).
 */
export function fallbackOf(s: LocalizationState, locale: string, key: string): { value: string; from: string } | undefined {
  for (const l of lookupChain(locale).slice(1)) {
    const e = s.work[l]?.[key];
    if (e) return { value: e.value, from: l };
  }
  const sys = systemEntryOf(s, locale, key);
  return sys ? { value: sys.value, from: SYSTEM_LOCALE } : undefined;
}

export type RowKind = 'realm' | 'system';

export interface GridRow {
  key: string;
  kind: RowKind;
}

export interface GridFilter {
  text?: string;
  /** A locale: only rows without a text in that layer. */
  missingIn?: string;
  showSystem?: boolean;
}

/**
 * The rows of the grid: the realm keys, and with `showSystem` the system keys no layer has yet (read-only rows),
 * filtered by text (key, context and every value, case-insensitive) and by "missing in".
 */
export function gridRows(s: LocalizationState, filter: GridFilter = {}): GridRow[] {
  const realm = realmKeys(s);
  const rows: GridRow[] = realm.map((key) => ({ key, kind: 'realm' as const }));
  if (filter.showSystem) {
    const known = new Set(realm);
    for (const key of Object.keys(s.system)) if (!known.has(key)) rows.push({ key, kind: 'system' });
    rows.sort((a, b) => compareKeys(a.key, b.key));
  }
  const q = (filter.text ?? '').trim().toLowerCase();
  const missing = filter.missingIn && s.locales.includes(filter.missingIn) ? filter.missingIn : undefined;
  return rows.filter((r) => {
    if (missing && s.work[missing]?.[r.key] !== undefined) return false;
    if (!q) return true;
    if (r.key.toLowerCase().includes(q) || contextOf(s, r.key).toLowerCase().includes(q)) return true;
    if (s.system[r.key]?.value.toLowerCase().includes(q)) return true;
    return s.locales.some((l) => s.work[l]?.[r.key]?.value.toLowerCase().includes(q));
  });
}

/** The text of a cell, or undefined when the layer has none. */
export function cellValue(s: LocalizationState, locale: string, key: string): string | undefined {
  return s.work[locale]?.[key]?.value;
}

function sameEntry(a: LocaleEntry | undefined, b: LocaleEntry | undefined): boolean {
  if (!a || !b) return a === b;
  return a.value === b.value && (a.context ?? '') === (b.context ?? '');
}

/** True when the cell differs from what was read (the grid marks it). */
export function isCellDirty(s: LocalizationState, locale: string, key: string): boolean {
  const before = s.base[locale]?.tokens[key];
  const now = s.work[locale]?.[key];
  if (!before || !now) return before !== now;
  return before.value !== now.value;
}

/** True when the key's context differs in any layer. */
export function isContextDirty(s: LocalizationState, key: string): boolean {
  return s.locales.some((l) => {
    const before = s.base[l]?.tokens[key];
    const now = s.work[l]?.[key];
    return before !== undefined && now !== undefined && (before.context ?? '') !== (now.context ?? '');
  });
}

/** The locales whose working copy differs from what was read (and new languages not stored yet). */
export function changedLocales(s: LocalizationState): string[] {
  return s.locales.filter((l) => {
    const base = s.base[l];
    if (!base) return true;
    if (!base.exists && l !== DEFAULT_LOCALE) return true;
    const work = s.work[l] ?? {};
    const keys = new Set([...Object.keys(base.tokens), ...Object.keys(work)]);
    for (const k of keys) if (!sameEntry(base.tokens[k], work[k])) return true;
    return false;
  });
}

export function isDirty(s: LocalizationState): boolean {
  return changedLocales(s).length > 0;
}

/** The `PATCH` body that turns what was read into the working copy of one locale. */
export function patchFor(s: LocalizationState, locale: string): LocalePatch {
  const base = s.base[locale] ?? { locale, revision: 0, exists: false, tokens: {} };
  const work = s.work[locale] ?? {};
  const set: TokenMap = {};
  const remove: string[] = [];
  for (const k of Object.keys(base.tokens)) if (!(k in work)) remove.push(k);
  for (const [k, e] of Object.entries(work)) {
    if (!sameEntry(base.tokens[k], e)) set[k] = e.context ? { value: e.value, context: e.context } : { value: e.value };
  }
  const body: LocalePatch = { revision: base.exists ? base.revision : 0 };
  if (remove.length) body.remove = remove.sort();
  if (Object.keys(set).length) body.set = set;
  return body;
}

/** Problems that keep a save from being sent (they would be refused): per locale and key. */
export function saveProblems(s: LocalizationState): string[] {
  const out: string[] = [];
  for (const l of changedLocales(s)) {
    const work = s.work[l] ?? {};
    const n = Object.keys(work).length;
    if (n > KEYS_PER_LOCALE) out.push(`${l}: ${n} keys, at most ${KEYS_PER_LOCALE}.`);
    for (const [k, e] of Object.entries(work)) {
      if (!KEY_PATTERN.test(k)) out.push(`${l}: the key "${k}" is not a valid key.`);
      if (valueProblem(e.value)) out.push(`${l}, ${k}: the text has more than ${VALUE_MAX} characters.`);
      if (e.context && contextProblem(e.context)) out.push(`${l}, ${k}: the context has more than ${CONTEXT_MAX} characters.`);
    }
  }
  return out;
}

// ---- Commands (each returns a new state; the input is not changed) ----

function withWork(s: LocalizationState, locale: string, map: TokenMap): LocalizationState {
  return { ...s, work: { ...s.work, [locale]: map } };
}

/**
 * Sets the text of a cell; `undefined` removes the layer's text (the runtime then falls back). The entry keeps the
 * key's context.
 */
export function setCell(s: LocalizationState, locale: string, key: string, value: string | undefined): LocalizationState {
  if (!s.locales.includes(locale)) return s;
  const map = { ...(s.work[locale] ?? {}) };
  if (value === undefined) {
    if (!(key in map)) return s;
    delete map[key];
  } else {
    const context = contextOf(s, key);
    const prev = map[key];
    if (prev && prev.value === value) return s;
    map[key] = context ? { value, context } : { value };
  }
  return withWork(s, locale, map);
}

/** Sets the context of a key in every layer that has it; a key in no layer gets an empty `default` entry. */
export function setContext(s: LocalizationState, key: string, context: string): LocalizationState {
  const c = context;
  let next = s;
  let found = false;
  for (const l of s.locales) {
    const e = s.work[l]?.[key];
    if (!e) continue;
    found = true;
    if ((e.context ?? '') === c) continue;
    const map = { ...next.work[l] };
    map[key] = c ? { value: e.value, context: c } : { value: e.value };
    next = withWork(next, l, map);
  }
  if (!found) next = withWork(next, DEFAULT_LOCALE, { ...next.work[DEFAULT_LOCALE], [key]: c ? { value: '', context: c } : { value: '' } });
  return next;
}

/** Adds a key to `default` (text may be empty). Refused (state unchanged) when the key exists or is not valid. */
export function addKey(s: LocalizationState, key: string, value = '', context = ''): LocalizationState {
  if (keyProblem(key, realmKeys(s))) return s;
  const entry: LocaleEntry = context ? { value, context } : { value };
  return withWork(s, DEFAULT_LOCALE, { ...s.work[DEFAULT_LOCALE], [key]: entry });
}

/** Renames a key in every layer. Refused when the new key exists or is not valid. */
export function renameKey(s: LocalizationState, from: string, to: string): LocalizationState {
  if (from === to || keyProblem(to, realmKeys(s), from)) return s;
  let next = s;
  for (const l of s.locales) {
    const map = next.work[l] ?? {};
    if (!(from in map)) continue;
    const out: TokenMap = {};
    for (const [k, e] of Object.entries(map)) out[k === from ? to : k] = e;
    next = withWork(next, l, out);
  }
  return next;
}

/** Removes keys from every layer. */
export function deleteKeys(s: LocalizationState, keys: Iterable<string>): LocalizationState {
  const drop = new Set(keys);
  let next = s;
  for (const l of s.locales) {
    const map = next.work[l] ?? {};
    if (!Object.keys(map).some((k) => drop.has(k))) continue;
    const out: TokenMap = {};
    for (const [k, e] of Object.entries(map)) if (!drop.has(k)) out[k] = e;
    next = withWork(next, l, out);
  }
  return next;
}

/** Adds a language column (stored with the next save, `PATCH` with revision 0). */
export function addLocale(s: LocalizationState, locale: string): LocalizationState {
  if (localeIdProblem(locale, s.locales)) return s;
  return {
    ...s,
    locales: orderLocales([...s.locales, locale]),
    base: { ...s.base, [locale]: { locale, revision: 0, exists: false, tokens: {} } },
    work: { ...s.work, [locale]: {} },
  };
}

/** Drops a language column (after the server deleted it, or a new one that was never stored). */
export function dropLocale(s: LocalizationState, locale: string): LocalizationState {
  if (locale === DEFAULT_LOCALE || !s.locales.includes(locale)) return s;
  const base = { ...s.base };
  const work = { ...s.work };
  delete base[locale];
  delete work[locale];
  return { ...s, locales: s.locales.filter((l) => l !== locale), base, work };
}

/** After a successful save of one locale: what the server answered becomes the base and the working copy. */
export function savedLocale(s: LocalizationState, layer: LayerBase): LocalizationState {
  return {
    ...s,
    base: { ...s.base, [layer.locale]: { ...layer, exists: true, tokens: cloneMap(layer.tokens) } },
    work: { ...s.work, [layer.locale]: cloneMap(layer.tokens) },
  };
}

/**
 * After a stale answer: `fresh` is the layer as now stored. The user's unsaved changes of that layer (the difference
 * between the old base and the working copy) are applied on top of it, so they stay marked and a second Save sends
 * them against the new revision.
 */
export function rebaseLocale(s: LocalizationState, fresh: LayerBase): LocalizationState {
  const locale = fresh.locale;
  const oldBase = s.base[locale]?.tokens ?? {};
  const work = s.work[locale] ?? {};
  const merged = cloneMap(fresh.tokens);
  for (const k of new Set([...Object.keys(oldBase), ...Object.keys(work)])) {
    if (sameEntry(oldBase[k], work[k])) continue;
    const e = work[k];
    if (e) merged[k] = { ...e };
    else delete merged[k];
  }
  return {
    ...s,
    base: { ...s.base, [locale]: { ...fresh, tokens: cloneMap(fresh.tokens) } },
    work: { ...s.work, [locale]: merged },
  };
}

/** A layer of the working copy as a flat `{key: value}` map (the JSON export), keys sorted. */
export function flatMap(s: LocalizationState, locale: string): Record<string, string> {
  const map = locale === SYSTEM_LOCALE ? s.system : s.work[locale] ?? {};
  const out: Record<string, string> = {};
  for (const k of Object.keys(map).sort(compareKeys)) out[k] = (map[k] as LocaleEntry).value;
  return out;
}

/** Every realm key as CSV records: `key,context,default,<languages>` (an empty field: no text). */
export function csvRecords(s: LocalizationState): string[][] {
  const rows: string[][] = [['key', 'context', ...s.locales]];
  for (const key of realmKeys(s)) rows.push([key, contextOf(s, key), ...s.locales.map((l) => cellValue(s, l, key) ?? '')]);
  return rows;
}
