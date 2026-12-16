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
 * Import of texts into the localization editor (docs/presentation.md, "The localization editor"): one language as flat JSON (`{key: value}`; an
 * entry `{value, context?}` is accepted too) and everything as CSV (`key,context,default,en,tr`). The input is checked
 * with the server's rules before anything changes; the result is a plan the editor shows as a summary (added,
 * changed, refused) and applies to the working copy only when the user confirms. Nothing is sent until Save.
 *
 * An empty CSV field changes nothing (it never removes a text). Pure, no DOM.
 */
import { parseCsv } from './csv.js';
import {
  CONTEXT_MAX, DEFAULT_LOCALE, KEYS_PER_LOCALE, KEY_PATTERN, LOCALES_PER_REALM, LOCALE_PATTERN, SYSTEM_LOCALE, VALUE_MAX,
  addLocale, codePoints, contextOf, setContext, setCell, type LocalizationState,
} from './localization-model.js';

export interface ImportChange {
  locale: string;
  key: string;
  kind: 'added' | 'changed';
  value: string;
  before?: string;
}

export interface ImportRefusal {
  /** Where: `line 4`, `column "xx"`, or the key of a JSON entry. */
  where: string;
  reason: string;
}

export interface ImportPlan {
  changes: ImportChange[];
  /** Context notes that change (CSV only). */
  contexts: Array<{ key: string; context: string }>;
  refused: ImportRefusal[];
  /** Entries that are already as imported. */
  unchanged: number;
  /** Languages the import adds as columns. */
  newLocales: string[];
}

export type ImportResult = { ok: true; plan: ImportPlan } | { ok: false; error: string };

/** Per locale: how many texts are added and changed (the summary table). */
export function planSummary(plan: ImportPlan): Array<{ locale: string; added: number; changed: number }> {
  const by = new Map<string, { locale: string; added: number; changed: number }>();
  for (const c of plan.changes) {
    const row = by.get(c.locale) ?? { locale: c.locale, added: 0, changed: 0 };
    row[c.kind]++;
    by.set(c.locale, row);
  }
  return [...by.values()].sort((a, b) => (a.locale === DEFAULT_LOCALE ? -1 : b.locale === DEFAULT_LOCALE ? 1 : a.locale < b.locale ? -1 : 1));
}

export function isEmptyPlan(plan: ImportPlan): boolean {
  return plan.changes.length === 0 && plan.contexts.length === 0 && plan.newLocales.length === 0;
}

class Planner {
  readonly plan: ImportPlan = { changes: [], contexts: [], refused: [], unchanged: 0, newLocales: [] };
  /** Keys per locale after the plan (for the 5000 key limit). */
  private readonly counts = new Map<string, Set<string>>();

  constructor(private readonly s: LocalizationState) {}

  private keysOf(locale: string): Set<string> {
    let set = this.counts.get(locale);
    if (!set) {
      set = new Set(Object.keys(this.s.work[locale] ?? {}));
      this.counts.set(locale, set);
    }
    return set;
  }

  value(locale: string, key: string, value: string, where: string): void {
    if (codePoints(value) > VALUE_MAX) {
      this.plan.refused.push({ where, reason: `the text for ${locale} has more than ${VALUE_MAX} characters` });
      return;
    }
    const before = this.s.work[locale]?.[key]?.value;
    if (before === value) {
      this.plan.unchanged++;
      return;
    }
    const keys = this.keysOf(locale);
    if (before === undefined && !keys.has(key) && keys.size >= KEYS_PER_LOCALE) {
      this.plan.refused.push({ where, reason: `${locale} would hold more than ${KEYS_PER_LOCALE} keys` });
      return;
    }
    keys.add(key);
    this.plan.changes.push(before === undefined ? { locale, key, kind: 'added', value } : { locale, key, kind: 'changed', value, before });
  }

  context(key: string, context: string, where: string): boolean {
    if (codePoints(context) > CONTEXT_MAX) {
      this.plan.refused.push({ where, reason: `the context has more than ${CONTEXT_MAX} characters` });
      return false;
    }
    if (contextOf(this.s, key) !== context) this.plan.contexts.push({ key, context });
    return true;
  }
}

function keyReason(key: string): string | undefined {
  if (key === '') return 'the key is empty';
  if (!KEY_PATTERN.test(key)) return `"${key.length > 60 ? `${key.slice(0, 60)}…` : key}" is not a valid key`;
  return undefined;
}

/**
 * A flat JSON map for one locale. Values are strings (or `{value, context?}`); anything else is refused per entry.
 */
export function planJsonImport(s: LocalizationState, locale: string, text: string): ImportResult {
  if (locale === SYSTEM_LOCALE) return { ok: false, error: 'The system texts are read-only.' };
  if (locale !== DEFAULT_LOCALE && !LOCALE_PATTERN.test(locale)) return { ok: false, error: `"${locale}" is not a language id.` };
  let raw: unknown;
  try {
    raw = JSON.parse(text.startsWith('﻿') ? text.slice(1) : text);
  } catch (e) {
    return { ok: false, error: `The file is not valid JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: 'The file must hold one object of keys and texts, for example {"greeting": "Hello"}.' };
  }
  const p = new Planner(s);
  if (!s.locales.includes(locale)) {
    if (s.locales.length >= LOCALES_PER_REALM) return { ok: false, error: `A realm holds at most ${LOCALES_PER_REALM} languages.` };
    p.plan.newLocales.push(locale);
  }
  for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
    const bad = keyReason(key);
    if (bad) {
      p.plan.refused.push({ where: key || '(empty key)', reason: bad });
      continue;
    }
    let value: string | undefined;
    let context: string | undefined;
    if (typeof v === 'string') value = v;
    else if (typeof v === 'object' && v !== null && !Array.isArray(v) && typeof (v as Record<string, unknown>)['value'] === 'string') {
      value = (v as Record<string, unknown>)['value'] as string;
      const c = (v as Record<string, unknown>)['context'];
      if (typeof c === 'string') context = c;
    }
    if (value === undefined) {
      p.plan.refused.push({ where: key, reason: 'the text must be a string' });
      continue;
    }
    if (context !== undefined && context !== '' && !p.context(key, context, key)) continue;
    p.value(locale, key, value, key);
  }
  return { ok: true, plan: p.plan };
}

/**
 * A CSV of the export's shape. The header names the columns: `key` (required, the first), `context` (optional), then
 * `default` and language ids. Columns with any other header are refused as a whole; `system` is read-only.
 */
export function planCsvImport(s: LocalizationState, text: string): ImportResult {
  const parsed = parseCsv(text);
  if (parsed.error) return { ok: false, error: `The CSV file cannot be read: ${parsed.error.message}.` };
  const rows = parsed.rows;
  const header = rows[0]?.map((h) => h.trim());
  if (!header || header[0]?.toLowerCase() !== 'key') {
    return { ok: false, error: 'The first line must name the columns, starting with "key", for example key,context,default,en,tr.' };
  }
  const p = new Planner(s);
  let contextCol = -1;
  const cols: Array<{ index: number; locale: string }> = [];
  const seen = new Set<string>();
  let localeCount = s.locales.length;
  header.forEach((h, index) => {
    if (index === 0) return;
    if (h.toLowerCase() === 'context' && contextCol < 0) {
      contextCol = index;
      return;
    }
    if (h === '' && rows.every((r) => (r[index] ?? '') === '')) return;
    if (seen.has(h)) {
      p.plan.refused.push({ where: `column "${h}"`, reason: 'the column is there twice' });
      return;
    }
    seen.add(h);
    if (h === SYSTEM_LOCALE) {
      p.plan.refused.push({ where: `column "${h}"`, reason: 'the system texts are read-only' });
      return;
    }
    if (h !== DEFAULT_LOCALE && !LOCALE_PATTERN.test(h)) {
      p.plan.refused.push({ where: `column "${h}"`, reason: 'not default and not a language id (for example tr or pt-BR)' });
      return;
    }
    if (!s.locales.includes(h)) {
      if (localeCount >= LOCALES_PER_REALM) {
        p.plan.refused.push({ where: `column "${h}"`, reason: `a realm holds at most ${LOCALES_PER_REALM} languages` });
        return;
      }
      localeCount++;
      p.plan.newLocales.push(h);
    }
    cols.push({ index, locale: h });
  });
  if (cols.length === 0 && contextCol < 0) return { ok: false, error: 'The file has no language column (default, en, tr, ...).' };
  const keys = new Set<string>();
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r] as string[];
    if (row.every((f) => f.trim() === '')) continue;
    const where = `line ${r + 1}`;
    const key = (row[0] ?? '').trim();
    const bad = keyReason(key);
    if (bad) {
      p.plan.refused.push({ where, reason: bad });
      continue;
    }
    if (keys.has(key)) {
      p.plan.refused.push({ where, reason: `the key ${key} is there twice` });
      continue;
    }
    keys.add(key);
    if (contextCol >= 0) {
      const c = row[contextCol] ?? '';
      if (c !== '') p.context(key, c, where);
    }
    for (const col of cols) {
      const v = row[col.index] ?? '';
      if (v !== '') p.value(col.locale, key, v, where);
    }
  }
  // A context for a key that gets no text anywhere still needs an entry; setContext gives it an empty default.
  return { ok: true, plan: p.plan };
}

/** The working copy with the plan applied (new languages first, then texts, then contexts). */
export function applyImport(s: LocalizationState, plan: ImportPlan): LocalizationState {
  let next = s;
  for (const l of plan.newLocales) next = addLocale(next, l);
  for (const c of plan.changes) next = setCell(next, c.locale, c.key, c.value);
  for (const c of plan.contexts) next = setContext(next, c.key, c.context);
  return next;
}
