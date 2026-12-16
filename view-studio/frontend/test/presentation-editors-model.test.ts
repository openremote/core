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
 * The pure models of the presentation editors: CSV, the localization grid model and its import
 * planning, colour and contrast maths, the theme and state models, and the text keys of the token button.
 */
import { describe, expect, it } from 'vitest';
import { ApiError, themeUsersOf } from '../src/core/api.js';
import { parseCsv, writeCsv, detectDelimiter, csvField } from '../src/presentation/csv.js';
import {
  addKey, addLocale, cellValue, changedLocales, contextOf, createState, csvRecords, deleteKeys, dropLocale, fallbackOf,
  flatMap, gridRows, isCellDirty, isContextDirty, isDirty, keyProblem, localeIdProblem, localeSuggestions, lookupChain, patchFor,
  rebaseLocale, renameKey, saveProblems, savedLocale, setCell, setContext, systemEntryOf, type LayerBase, type TokenMap,
} from '../src/presentation/localization-model.js';
import { applyImport, isEmptyPlan, planCsvImport, planJsonImport, planSummary } from '../src/presentation/localization-import.js';
import { AA_NORMAL, composite, contrastRatio, formatRatio, parseColor, relativeLuminance, toHex } from '../src/presentation/color.js';
import {
  addToken, catalogueGroups, changeFor as themeChange, contrastChecks, copyName, customTokenNames, definitionNameProblem,
  effectiveValue, fromStored as themeFromStored, fullChange, previewTokens, renameToken, resetToken, setMeta, setToken,
  themeProblems, tokenNameProblem, tokenValueProblem, type ThemeDoc,
} from '../src/presentation/theme-model.js';
import {
  addDefaultRule, addRule, changeFor as stateChange, duplicateRule, emptyRule, fromStored as stateFromStored, moveRule,
  removeRule, ruleToWire, setBaseType, setStyleMode, starterRules, stateProblems, testValue, updateRule, type StateDoc,
} from '../src/presentation/state-model.js';
import { TextKeys, isSingleToken, suggestKey, textKeysBackendOf, tokensIn, type TextKeysBackend } from '../src/presentation/text-keys.js';

const layer = (locale: string, revision: number, tokens: TokenMap): LayerBase => ({ locale, revision, exists: revision > 0, tokens });

function sample() {
  return createState({ 'sys.ok': { value: 'OK', context: 'Buttons' }, 'sys.cancel': { value: 'Cancel' } }, [
    layer('default', 3, { greeting: { value: 'Hello', context: 'Header' }, bye: { value: 'Bye' } }),
    layer('tr', 2, { greeting: { value: 'Merhaba', context: 'Header' } }),
  ]);
}

describe('CSV', () => {
  it('reads quotes, doubled quotes, commas and line breaks inside fields, CRLF, LF and a BOM', () => {
    const text = '﻿key,context,default\r\n"a.b","say ""hi"", then",Hello\r\nc,"two\nlines",x\n';
    const r = parseCsv(text);
    expect(r.error).toBeUndefined();
    expect(r.rows).toEqual([['key', 'context', 'default'], ['a.b', 'say "hi", then', 'Hello'], ['c', 'two\nlines', 'x']]);
  });

  it('keeps an empty last field and a lone CR; no empty record from the trailing line break', () => {
    expect(parseCsv('a,b,\rc,d,e').rows).toEqual([['a', 'b', ''], ['c', 'd', 'e']]);
    expect(parseCsv('a\n\n').rows).toEqual([['a'], ['']]);
  });

  it('reports an unclosed quote with its line', () => {
    const r = parseCsv('key,default\nx,"open\nmore');
    expect(r.error?.line).toBe(2);
  });

  it('detects a semicolon file (spreadsheet programs in many locales)', () => {
    expect(detectDelimiter('key;context;default\nx;;y')).toBe(';');
    expect(detectDelimiter('key,context,default')).toBe(',');
    expect(parseCsv('key;default\n"a;b";c').rows).toEqual([['key', 'default'], ['a;b', 'c']]);
  });

  it('writes what it reads (BOM, CRLF, quoting only where needed)', () => {
    const rows = [['key', 'default'], ['a', 'x, y'], ['b', 'say "hi"'], ['c', 'two\nlines'], ['d', ' lead']];
    const text = writeCsv(rows);
    expect(text.startsWith('﻿')).toBe(true);
    expect(text).toContain('\r\na,"x, y"\r\n');
    expect(csvField('plain')).toBe('plain');
    expect(csvField('a"b')).toBe('"a""b"');
    expect(parseCsv(text).rows).toEqual(rows);
    expect(writeCsv([['a']], { bom: false, eol: '\n' })).toBe('a\n');
  });
});

describe('localization model', () => {
  it('validates language ids, keys and offers suggestions', () => {
    expect(localeIdProblem('tr', ['default'])).toBeUndefined();
    expect(localeIdProblem('zh-Hant-TW', [])).toBeUndefined();
    expect(localeIdProblem('TR', [])).toMatch(/lower case/);
    expect(localeIdProblem('system', [])).toMatch(/reserved/);
    expect(localeIdProblem('tr', ['default', 'tr'])).toMatch(/already/);
    expect(localeIdProblem(' ', [])).toMatch(/Enter/);
    expect(keyProblem('a.b-c_d', [])).toBeUndefined();
    expect(keyProblem('-a', [])).toMatch(/Letters/);
    expect(keyProblem('a'.repeat(121), [])).toMatch(/120/);
    expect(keyProblem('greeting', new Set(['greeting']))).toMatch(/exists/);
    expect(keyProblem('greeting', new Set(['greeting']), 'greeting')).toBeUndefined();
    expect(localeSuggestions('p', ['default', 'pt'])).toEqual(['pt-BR', 'pl']);
  });

  it('builds rows from the realm keys; system keys only with "Show system keys"; filters by text and "missing in"', () => {
    const s = sample();
    expect(s.locales).toEqual(['default', 'tr']);
    expect(gridRows(s).map((r) => r.key)).toEqual(['bye', 'greeting']);
    expect(gridRows(s, { showSystem: true }).map((r) => `${r.key}:${r.kind}`)).toEqual(['bye:realm', 'greeting:realm', 'sys.cancel:system', 'sys.ok:system']);
    expect(gridRows(s, { missingIn: 'tr' }).map((r) => r.key)).toEqual(['bye']);
    expect(gridRows(s, { text: 'merhaba' }).map((r) => r.key)).toEqual(['greeting']);
    expect(gridRows(s, { text: 'header' }).map((r) => r.key)).toEqual(['greeting']);
    expect(gridRows(s, { text: 'buttons', showSystem: true }).map((r) => r.key)).toEqual(['sys.ok']);
  });

  it('falls back to default, then to system; the context comes from the first layer that has one', () => {
    const s = sample();
    expect(fallbackOf(s, 'tr', 'bye')).toEqual({ value: 'Bye', from: 'default' });
    expect(fallbackOf(s, 'default', 'sys.ok')).toEqual({ value: 'OK', from: 'system' });
    expect(fallbackOf(s, 'tr', 'nope')).toBeUndefined();
    expect(contextOf(s, 'greeting')).toBe('Header');
    expect(contextOf(s, 'sys.ok')).toBe('Buttons');
  });

  it('falls back as the runtime looks up: the less specific language rows, default, then system in that language', () => {
    expect(lookupChain('default')).toEqual(['default']);
    expect(lookupChain('pt-BR')).toEqual(['pt-BR', 'pt', 'default']);
    expect(lookupChain('zh-Hant-TW')).toEqual(['zh-Hant-TW', 'zh-Hant', 'zh', 'default']);
    const s = createState({ 'sys.ok': { value: 'OK', context: 'Buttons' }, 'sys.cancel': { value: 'Cancel' } }, [
      layer('default', 3, { bye: { value: 'Bye' } }),
      layer('tr', 2, { greeting: { value: 'Merhaba' } }),
      layer('tr-TR', 1, {}),
      layer('de', 1, {}),
    ], { tr: { 'sys.ok': { value: 'Tamam', context: 'Buttons' }, 'sys.cancel': { value: 'Cancel' } } });
    // The system text in the column's language where a translation is shipped, through the chain; English elsewhere.
    expect(fallbackOf(s, 'tr', 'sys.ok')).toEqual({ value: 'Tamam', from: 'system' });
    expect(fallbackOf(s, 'tr-TR', 'sys.ok')).toEqual({ value: 'Tamam', from: 'system' });
    expect(fallbackOf(s, 'de', 'sys.ok')).toEqual({ value: 'OK', from: 'system' });
    expect(fallbackOf(s, 'default', 'sys.ok')).toEqual({ value: 'OK', from: 'system' });
    expect(systemEntryOf(s, 'tr', 'sys.ok')).toEqual({ value: 'Tamam', context: 'Buttons' });
    // A realm row wins over the system text, the less specific language row first.
    expect(fallbackOf(s, 'tr-TR', 'greeting')).toEqual({ value: 'Merhaba', from: 'tr' });
    expect(fallbackOf(s, 'tr-TR', 'bye')).toEqual({ value: 'Bye', from: 'default' });
    // Kept by a fresh state from the same reads.
    expect(createState(s.system, Object.values(s.base), s.systemTranslations).systemTranslations).toEqual(s.systemTranslations);
  });

  it('edits cells: dirty marks, one PATCH body per changed language (remove before set), revision 0 for a new one', () => {
    let s = sample();
    expect(isDirty(s)).toBe(false);
    s = setCell(s, 'tr', 'bye', 'Hoşça kal');
    s = setCell(s, 'default', 'greeting', undefined);
    expect(isCellDirty(s, 'tr', 'bye')).toBe(true);
    expect(isCellDirty(s, 'tr', 'greeting')).toBe(false);
    expect(changedLocales(s)).toEqual(['default', 'tr']);
    expect(patchFor(s, 'default')).toEqual({ revision: 3, remove: ['greeting'] });
    expect(patchFor(s, 'tr')).toEqual({ revision: 2, set: { bye: { value: 'Hoşça kal' } } });
    s = addLocale(s, 'de');
    expect(s.locales).toEqual(['default', 'de', 'tr']);
    expect(changedLocales(s)).toContain('de');
    s = setCell(s, 'de', 'bye', 'Tschüss');
    expect(patchFor(s, 'de')).toEqual({ revision: 0, set: { bye: { value: 'Tschüss' } } });
    // Setting the same text again is no change.
    expect(setCell(s, 'de', 'bye', 'Tschüss')).toBe(s);
  });

  it('sets the context in every layer with the key; a key in no layer gets an empty default entry', () => {
    let s = setContext(sample(), 'greeting', 'Page title');
    expect(s.work['default']?.['greeting']).toEqual({ value: 'Hello', context: 'Page title' });
    expect(s.work['tr']?.['greeting']).toEqual({ value: 'Merhaba', context: 'Page title' });
    expect(isContextDirty(s, 'greeting')).toBe(true);
    s = setContext(s, 'sys.cancel', 'Dialogs');
    expect(s.work['default']?.['sys.cancel']).toEqual({ value: '', context: 'Dialogs' });
  });

  it('adds, renames and deletes keys in every layer; refuses invalid or taken keys', () => {
    let s = addKey(sample(), 'menu.home', 'Home', 'Menu');
    expect(cellValue(s, 'default', 'menu.home')).toBe('Home');
    expect(addKey(s, 'menu.home')).toBe(s);
    expect(addKey(s, 'bad key')).toBe(s);
    s = renameKey(s, 'greeting', 'hello');
    expect(cellValue(s, 'tr', 'hello')).toBe('Merhaba');
    expect(cellValue(s, 'tr', 'greeting')).toBeUndefined();
    expect(renameKey(s, 'hello', 'bye')).toBe(s);
    s = deleteKeys(s, ['hello', 'bye']);
    expect(gridRows(s).map((r) => r.key)).toEqual(['menu.home']);
    expect(patchFor(s, 'tr')).toEqual({ revision: 2, remove: ['greeting'] });
  });

  it('drops a language; never default', () => {
    const s = sample();
    expect(dropLocale(s, 'tr').locales).toEqual(['default']);
    expect(dropLocale(s, 'default')).toBe(s);
  });

  it('takes the saved answer as the new base; a stale answer keeps the unsaved cells on top of the fresh layer', () => {
    let s = setCell(sample(), 'tr', 'bye', 'Güle güle');
    s = savedLocale(s, layer('tr', 3, { greeting: { value: 'Merhaba' }, bye: { value: 'Güle güle' } }));
    expect(isDirty(s)).toBe(false);
    expect(s.base['tr']?.revision).toBe(3);

    s = setCell(s, 'tr', 'greeting', 'Selam');
    // Someone else added "title" and changed "bye" meanwhile.
    s = rebaseLocale(s, layer('tr', 5, { greeting: { value: 'Merhaba' }, bye: { value: 'Hoşça kal' }, title: { value: 'Başlık' } }));
    expect(cellValue(s, 'tr', 'greeting')).toBe('Selam');
    expect(cellValue(s, 'tr', 'bye')).toBe('Hoşça kal');
    expect(cellValue(s, 'tr', 'title')).toBe('Başlık');
    expect(isCellDirty(s, 'tr', 'greeting')).toBe(true);
    // The entry carries the key's context (from default).
    expect(patchFor(s, 'tr')).toEqual({ revision: 5, set: { greeting: { value: 'Selam', context: 'Header' } } });
  });

  it('refuses a save the server would refuse (text length)', () => {
    const s = setCell(sample(), 'tr', 'bye', 'x'.repeat(2001));
    expect(saveProblems(s)).toEqual([expect.stringContaining('2000')]);
    // Code points count, not UTF-16 units: 2000 emoji are fine.
    expect(saveProblems(setCell(sample(), 'tr', 'bye', '😀'.repeat(2000)))).toEqual([]);
  });

  it('exports flat JSON and CSV records', () => {
    const s = sample();
    expect(flatMap(s, 'default')).toEqual({ bye: 'Bye', greeting: 'Hello' });
    expect(Object.keys(flatMap(s, 'default'))).toEqual(['bye', 'greeting']);
    expect(csvRecords(s)).toEqual([['key', 'context', 'default', 'tr'], ['bye', '', 'Bye', ''], ['greeting', 'Header', 'Hello', 'Merhaba']]);
  });
});

describe('localization import', () => {
  it('JSON: plans added, changed, unchanged and refused entries before anything is sent', () => {
    const r = planJsonImport(sample(), 'tr', JSON.stringify({ greeting: 'Selam', bye: 'Hoşça kal', 'bad key': 'x', n: 5, same: { value: 'S', context: 'C' } }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.changes).toEqual([
      { locale: 'tr', key: 'greeting', kind: 'changed', value: 'Selam', before: 'Merhaba' },
      { locale: 'tr', key: 'bye', kind: 'added', value: 'Hoşça kal' },
      { locale: 'tr', key: 'same', kind: 'added', value: 'S' },
    ]);
    expect(r.plan.refused.map((x) => x.where)).toEqual(['bad key', 'n']);
    expect(r.plan.contexts).toEqual([{ key: 'same', context: 'C' }]);
    expect(planSummary(r.plan)).toEqual([{ locale: 'tr', added: 2, changed: 1 }]);
    const s = applyImport(sample(), r.plan);
    expect(cellValue(s, 'tr', 'greeting')).toBe('Selam');
    expect(contextOf(s, 'same')).toBe('C');
  });

  it('JSON: a new language is added as a column; not an object, invalid JSON and system are errors', () => {
    const r = planJsonImport(sample(), 'de', '{"bye":"Tschüss"}');
    expect(r.ok && r.plan.newLocales).toEqual(['de']);
    if (r.ok) expect(applyImport(sample(), r.plan).locales).toEqual(['default', 'de', 'tr']);
    expect(planJsonImport(sample(), 'tr', '[1]').ok).toBe(false);
    expect(planJsonImport(sample(), 'tr', '{').ok).toBe(false);
    expect(planJsonImport(sample(), 'system', '{}').ok).toBe(false);
    const same = planJsonImport(sample(), 'tr', '{"greeting":"Merhaba"}');
    expect(same.ok && same.plan.unchanged).toBe(1);
    expect(same.ok && isEmptyPlan(same.plan)).toBe(true);
  });

  it('CSV: header columns, empty fields change nothing, refused columns and rows are listed', () => {
    const text = 'key,context,default,tr,system,xx_YY,de\n'
      + 'greeting,Header,Hello,Selam,S,,Hallo\n'
      + 'bye,,,"Hoşça, kal",,,\n'
      + 'bad key,,x,,,,\n'
      + 'greeting,,again,,,,\n';
    const r = planCsvImport(sample(), text);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.newLocales).toEqual(['de']);
    expect(r.plan.refused).toEqual([
      { where: 'column "system"', reason: 'the system texts are read-only' },
      { where: 'column "xx_YY"', reason: expect.stringContaining('language id') },
      { where: 'line 4', reason: expect.stringContaining('not a valid key') },
      { where: 'line 5', reason: 'the key greeting is there twice' },
    ]);
    expect(r.plan.changes.map((c) => `${c.locale}:${c.key}:${c.kind}`)).toEqual(['tr:greeting:changed', 'de:greeting:added', 'tr:bye:added']);
    expect(r.plan.unchanged).toBe(1);
    expect(r.plan.contexts).toEqual([]);
  });

  it('CSV: the header must start with key', () => {
    const r = planCsvImport(sample(), 'name,default\nx,y');
    expect(r.ok).toBe(false);
  });

  it('round trip: the export imports as no change', () => {
    const s = sample();
    const r = planCsvImport(s, writeCsv(csvRecords(s)));
    expect(r.ok && isEmptyPlan(r.plan)).toBe(true);
  });
});

describe('colour and contrast', () => {
  it('parses hex, rgb(), hsl(), transparent and var() with the theme\'s tokens', () => {
    expect(parseColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor('#00000080')?.a).toBeCloseTo(0.5, 2);
    expect(parseColor('rgb(10 20 30 / 50%)')).toEqual({ r: 10, g: 20, b: 30, a: 0.5 });
    expect(parseColor('rgba(10, 20, 30, 0.25)')).toEqual({ r: 10, g: 20, b: 30, a: 0.25 });
    expect(toHex(parseColor('hsl(120, 100%, 25%)')!)).toBe('#008000');
    expect(parseColor('transparent')?.a).toBe(0);
    expect(parseColor('var(--x)', { '--x': '#123456' })).toEqual({ r: 0x12, g: 0x34, b: 0x56, a: 1 });
    expect(parseColor('var(--missing, #000)')).toEqual({ r: 0, g: 0, b: 0, a: 1 });
    expect(parseColor('color-mix(in srgb, var(--x) 15%, transparent)', { '--x': '#123456' })).toEqual({ r: 0x12, g: 0x34, b: 0x56, a: 0.15 });
    expect(parseColor('color-mix(in srgb, #fff 50%, #000)')).toBeUndefined();
    expect(parseColor('linear-gradient(red, blue)')).toBeUndefined();
    expect(parseColor('inherit')).toBeUndefined();
  });

  it('computes WCAG ratios (black on white 21:1, #767676 on white just above 4.5:1)', () => {
    const white = parseColor('#ffffff')!;
    expect(relativeLuminance(white)).toBeCloseTo(1, 5);
    expect(contrastRatio(parseColor('#000')!, white)).toBeCloseTo(21, 5);
    const grey = contrastRatio(parseColor('#767676')!, white);
    expect(grey).toBeGreaterThanOrEqual(AA_NORMAL);
    expect(contrastRatio(parseColor('#777777')!, white)).toBeLessThan(AA_NORMAL);
    expect(formatRatio(grey)).toBe('4.54');
    expect(composite({ r: 0, g: 0, b: 0, a: 0.5 }, white)).toEqual({ r: 127.5, g: 127.5, b: 127.5, a: 1 });
  });
});

describe('theme model', () => {
  const doc = (tokens: Record<string, string> = {}): ThemeDoc => themeFromStored({ displayName: 'Dark', description: '', isDefault: false, tokens });

  it('checks names (new themes and states, custom tokens) and values like the server', () => {
    expect(definitionNameProblem('plant-dark')).toBeUndefined();
    expect(definitionNameProblem('new')).toMatch(/reserved/);
    expect(definitionNameProblem('Dark')).toMatch(/lower case/);
    expect(definitionNameProblem('ab')).toBeDefined();
    expect(definitionNameProblem('dark', ['dark'])).toMatch(/taken/);
    expect(copyName('dark', ['dark-copy'])).toBe('dark-copy-2');
    expect(tokenNameProblem('--vs-brand', {})).toBeUndefined();
    expect(tokenNameProblem('color', {})).toBeDefined();
    expect(tokenNameProblem('--vs-brand', { '--vs-brand': 'x' })).toMatch(/already/);
    expect(tokenValueProblem('#fff')).toBeUndefined();
    expect(tokenValueProblem('')).toBe('Must not be empty.');
    expect(tokenValueProblem(' red')).toMatch(/white space/);
    expect(tokenValueProblem('url(x)')).toMatch(/^Must not contain/);
    expect(tokenValueProblem('red; color: blue')).toMatch(/^Must not contain/);
  });

  it('edits tokens with undo friendly results; reset removes a catalogue token, a custom one goes away', () => {
    let d = doc();
    const r = setToken(d, '--vs-text', '#111');
    expect(r).toMatchObject({ changed: true, mergeKey: 'token:--vs-text' });
    d = r.document;
    expect(setToken(d, '--vs-text', '#111').changed).toBe(false);
    d = addToken(d, '--vs-brand', 'teal').document;
    expect(customTokenNames(d)).toEqual(['--vs-brand']);
    expect(addToken(d, 'nope', 'x').error).toBeDefined();
    d = renameToken(d, '--vs-brand', '--vs-brand-color').document;
    expect(Object.keys(d.tokens)).toEqual(['--vs-text', '--vs-brand-color']);
    expect(resetToken(d, '--vs-text').label).toBe('Reset --vs-text');
    expect(resetToken(d, '--vs-brand-color').label).toBe('Remove --vs-brand-color');
    expect(resetToken(resetToken(d, '--vs-text').document, '--vs-brand-color').document.tokens).toEqual({});
    expect(setMeta(d, { isDefault: true }).document.isDefault).toBe(true);
  });

  it('lists problems with server paths; the preview drops refused values; the PUT body has the changed members only', () => {
    const base = doc({ '--vs-text': '#111' });
    const d = { ...base, displayName: ' ', tokens: { '--vs-text': '#222', '--vs-surface': 'url(x)' } };
    expect(themeProblems(d).map((p) => p.path)).toEqual(['displayName', 'tokens.--vs-surface']);
    expect(previewTokens(d)).toEqual({ '--vs-text': '#222' });
    expect(themeChange(base, { ...base, tokens: { '--vs-text': '#222' } }, 4)).toEqual({ revision: 4, tokens: { '--vs-text': '#222' } });
    expect(themeChange(base, { ...base, description: 'x' }, 4)).toEqual({ revision: 4, description: 'x' });
    expect(fullChange(base, 7)).toEqual({ revision: 7, displayName: 'Dark', description: '', isDefault: false, tokens: { '--vs-text': '#111' } });
  });

  it('groups the catalogue; the effective value falls back to the Manager colour, then the default', () => {
    expect(catalogueGroups().map((g) => g.group)).toEqual(['Colours', 'State colours', 'Typography', 'Shape']);
    expect(catalogueGroups().every((g) => g.tokens.length > 0)).toBe(true);
    expect(effectiveValue({ '--or-app-color3': '#010203' }, '--vs-text')).toBe('#010203');
    expect(effectiveValue({}, '--vs-text')).toBe('#4c4c4c');
  });

  it('checks contrast: text on surface and each state pair; a pale text fails; an uncomputable colour is not checked', () => {
    const ok = contrastChecks(doc());
    expect(ok.map((c) => c.id)).toEqual(['text-surface', 'muted-surface', 'text-header', 'accent', 'good', 'warning', 'critical', 'info', 'neutral']);
    expect(ok.find((c) => c.id === 'text-surface')?.pass).toBe(true);
    const pale = contrastChecks(doc({ '--vs-text': '#cccccc' }));
    expect(pale.find((c) => c.id === 'text-surface')).toMatchObject({ pass: false });
    const viaVar = contrastChecks(doc({ '--vs-text': 'var(--vs-brand)', '--vs-brand': '#000' }));
    expect(viaVar.find((c) => c.id === 'text-surface')?.ratio).toBeCloseTo(21, 1);
    const unknown = contrastChecks(doc({ '--vs-surface': 'linear-gradient(red, blue)' }));
    expect(unknown.find((c) => c.id === 'text-surface')?.ratio).toBeUndefined();
  });

  // The pairs use the fallback chains of the built-ins (TOKEN_FALLBACKS), not a chain of their own.
  const pair = (tokens: Record<string, string>, id: string) => contrastChecks(doc(tokens)).find((c) => c.id === id);
  const ratioOf = (fg: string, bg: string): number => contrastRatio(parseColor(fg)!, parseColor(bg)!);

  it('text on table header: header text and header background with the data-table chains', () => {
    // A dark theme that sets only surface and text: the header is the surface with the text (it used to check the
    // light text against the light catalogue header background and fail).
    const dark = { '--vs-surface': '#1e1e1e', '--vs-text': '#eeeeee' };
    expect(pair(dark, 'text-header')).toMatchObject({ fg: '--vs-header-text', bg: '--vs-header-background', pass: true });
    expect(pair(dark, 'text-header')?.ratio).toBeCloseTo(ratioOf('#eeeeee', '#1e1e1e'), 5);
    // Without a surface the header background falls back to Manager colour 2, then #f5f5f5.
    expect(pair({ '--or-app-color2': '#000000', '--vs-text': '#ffffff' }, 'text-header')?.ratio).toBeCloseTo(21, 5);
    expect(pair({}, 'text-header')?.ratio).toBeCloseTo(ratioOf('#4c4c4c', '#f5f5f5'), 5);
    // The header tokens win over the chain.
    const own = pair({ ...dark, '--vs-header-text': '#777777', '--vs-header-background': '#ffffff' }, 'text-header');
    expect(own?.ratio).toBeCloseTo(ratioOf('#777777', '#ffffff'), 5);
    expect(own?.pass).toBe(false);
  });

  it('secondary text without --vs-text-muted is the inherited text colour, as the built-ins show it', () => {
    const dark = { '--vs-surface': '#1e1e1e', '--vs-text': '#eeeeee' };
    expect(pair(dark, 'muted-surface')?.ratio).toBeCloseTo(ratioOf('#eeeeee', '#1e1e1e'), 5);
    expect(pair({ ...dark, '--vs-text-muted': '#555555' }, 'muted-surface')?.pass).toBe(false);
    expect(effectiveValue({ '--vs-text': '#010203' }, '--vs-text-muted')).toBe('#010203');
    expect(effectiveValue({ '--vs-surface': '#222222' }, '--vs-header-background')).toBe('#222222');
    expect(effectiveValue({ '--vs-text': '#333333' }, '--vs-header-text')).toBe('#333333');
  });

  it('a state tone set without its background is checked on the derived background over the surface', () => {
    const dark = { '--vs-surface': '#1e1e1e', '--vs-text': '#eeeeee', '--vs-state-good': '#81c784' };
    const good = pair(dark, 'good');
    expect(good?.pass).toBe(true);
    // The tone at 15 % over the dark surface, not the light catalogue default (#e8f5e9, about 1.6:1 with this text).
    const tinted = composite({ ...parseColor('#81c784')!, a: 0.15 }, parseColor('#1e1e1e')!);
    expect(good?.ratio).toBeCloseTo(contrastRatio(parseColor('#81c784')!, tinted), 5);
    expect(pair({ ...dark, '--vs-state-good-bg': '#e8f5e9' }, 'good')?.pass).toBe(false);
    // No theme: the catalogue pair as before.
    expect(pair({}, 'good')?.ratio).toBeCloseTo(ratioOf('#2e7d32', '#e8f5e9'), 5);
  });
});

describe('state model', () => {
  const doc = (baseType: StateDoc['baseType'] = 'NUMBER', rules: unknown[] = []): StateDoc =>
    stateFromStored({ displayName: 'Level', description: '', baseType, rules } as never);

  it('reads stored rules defensively and writes them back unchanged', () => {
    const stored = [
      { op: 'lt', value: 10, label: 'Low', style: { tone: 'critical', icon: 'alert', badge: true } },
      { op: 'between', value: 10, value2: 20, style: { color: '#123', background: 'var(--vs-surface)' } },
      { op: 'default', style: { tone: 'neutral' } },
    ];
    const d = doc('NUMBER', stored);
    expect(d.rules.map((r) => ruleToWire(r, 'NUMBER'))).toEqual(stored);
    expect(doc('NUMBER', [{ op: 'bogus' }, 42]).rules.map((r) => r.op)).toEqual(['default', 'default']);
  });

  it('mirrors the server validator with paths per field', () => {
    const d = doc('NUMBER', [
      { op: 'lt', value: 'x' },
      { op: 'between', value: 5, value2: 5 },
      { op: 'default' },
      { op: 'eq', value: 1, label: 'l'.repeat(121), style: { color: 'url(x)', icon: 'Bad Icon' } },
    ]);
    expect(stateProblems(d).map((p) => p.path)).toEqual([
      'rules[0].value', 'rules[1].value2', 'rules[2].op', 'rules[3].label', 'rules[3].style.color', 'rules[3].style.icon',
    ]);
    expect(stateProblems(doc('NUMBER', []))).toEqual([{ path: 'rules', message: 'Add at least one rule.' }]);
    const s = doc('STRING', [{ op: 'in', value: [] }, { op: 'gt', value: 'a' }]);
    expect(stateProblems(s).map((p) => p.path)).toEqual(['rules[0].value', 'rules[1].op']);
    expect(stateProblems(doc('BOOLEAN', [{ op: 'eq', value: true }]))).toEqual([]);
  });

  it('adds rules before "otherwise", one "otherwise" only; duplicates, removes and moves', () => {
    let d: StateDoc = { ...doc(), rules: starterRules('NUMBER') };
    expect(d.rules.map((r) => r.op)).toEqual(['lt', 'default']);
    const added = addRule(d);
    expect(added.select).toBe(1);
    d = added.document;
    expect(d.rules.map((r) => r.op)).toEqual(['lt', 'lt', 'default']);
    expect(addDefaultRule(d).error).toBeDefined();
    expect(duplicateRule(d, 2).error).toBeDefined();
    d = duplicateRule(d, 0).document;
    expect(d.rules).toHaveLength(4);
    const moved = moveRule(d, 3, 0);
    expect(moved.select).toBe(0);
    expect(moved.document.rules[0]?.op).toBe('default');
    expect(stateProblems(moved.document).some((p) => p.message.includes('last'))).toBe(true);
    d = removeRule(d, 3).document;
    expect(addDefaultRule(d).document.rules.at(-1)?.op).toBe('default');
  });

  it('changes a rule: typing merges, the operator change clears what no longer applies; style modes', () => {
    const d: StateDoc = { ...doc('STRING'), rules: [{ ...emptyRule('in', 'STRING'), value: 'a\nb' }] };
    const typed = updateRule(d, 0, { label: 'X' });
    expect(typed.mergeKey).toMatch(/^rule:r\d+:label$/);
    const op = updateRule(d, 0, { op: 'eq' }).document.rules[0];
    expect(op?.value).toBe('a');
    const def = updateRule(d, 0, { op: 'default' }).document.rules[0];
    expect(def?.value).toBe('');
    const custom = setStyleMode(d, 0, 'custom').document.rules[0];
    expect(custom?.color).not.toBe('');
    const tone = setStyleMode({ ...d, rules: [custom!] }, 0, 'tone').document.rules[0];
    expect(tone).toMatchObject({ tone: 'neutral', color: '', background: '' });
  });

  it('changing the base type converts rules and says how many changed', () => {
    const d = doc('NUMBER', [{ op: 'lt', value: 3 }, { op: 'eq', value: 1 }, { op: 'default' }]);
    const r = setBaseType(d, 'BOOLEAN');
    expect(r.document.rules.map((x) => `${x.op}:${x.value}`)).toEqual(['eq:true', 'eq:true', 'default:']);
    expect(r.note).toBe('2 rules got a new operator or value.');
    expect(stateChange(d, r.document, 2)).toMatchObject({ revision: 2, baseType: 'BOOLEAN', rules: expect.any(Array) });
    expect(stateChange(d, d, 2)).toEqual({ revision: 2 });
  });

  it('tests a value: the first matching rule wins; invalid input only matches "otherwise"', () => {
    const d = doc('NUMBER', [{ op: 'lt', value: 10, label: 'Low' }, { op: 'lt', value: 20, label: 'Mid' }, { op: 'default', label: 'High' }]);
    expect(testValue(d, '5')).toMatchObject({ rule: 0, result: { label: 'Low' } });
    expect(testValue(d, '15')).toMatchObject({ rule: 1 });
    expect(testValue(d, '25')).toMatchObject({ rule: 2 });
    expect(testValue(d, 'abc')).toMatchObject({ rule: 2, note: expect.stringContaining('Not a number') });
    expect(testValue(doc('NUMBER', [{ op: 'lt', value: 1 }]), '')).toMatchObject({ rule: -1 });
    const s = doc('STRING', [{ op: 'eq', value: 'RUN', ignoreCase: true, label: 'Running' }]);
    expect(testValue(s, 'run')).toMatchObject({ rule: 0 });
  });
});

describe('text keys of the token button', () => {
  function fakeBackend(): TextKeysBackend & { revision: number; defaults: TokenMap; patches: unknown[]; staleOnce: boolean } {
    const b = {
      revision: 2,
      defaults: { greeting: { value: 'Hello' } } as TokenMap,
      patches: [] as unknown[],
      staleOnce: false,
      readLocale: async (locale: 'default' | 'system') => (locale === 'default'
        ? { revision: b.revision, tokens: { ...b.defaults } }
        : { revision: 1, tokens: { 'vs.ok': { value: 'OK' }, greeting: { value: 'Hi' } } }),
      patchDefault: async (body: { revision: number; set?: TokenMap }) => {
        b.patches.push(body);
        if (b.staleOnce) {
          b.staleOnce = false;
          b.revision++;
          throw new ApiError(409, 'CONFLICT', 'stale', [{ path: 'revision', message: 'stale' }]);
        }
        if (body.revision !== b.revision) throw new ApiError(409, 'CONFLICT', 'stale', [{ path: 'revision', message: 'stale' }]);
        b.defaults = { ...b.defaults, ...body.set };
        b.revision++;
        return { revision: b.revision, tokens: { ...b.defaults } };
      },
    };
    return b;
  }

  it('lists default before system texts, sorted; creates a key once, retrying a stale revision once', async () => {
    const backend = fakeBackend();
    const keys = new TextKeys(backend);
    let changes = 0;
    keys.onChange(() => { changes++; });
    await keys.load();
    expect(keys.status).toBe('ready');
    expect(keys.list()).toEqual([{ key: 'greeting', text: 'Hello', from: 'default' }, { key: 'vs.ok', text: 'OK', from: 'system' }]);
    expect(keys.keySet()).toEqual(new Set(['greeting', 'vs.ok']));
    backend.staleOnce = true;
    await keys.createKey('page.title', 'Overview');
    expect(backend.patches).toEqual([
      { revision: 2, set: { 'page.title': { value: 'Overview' } } },
      { revision: 3, set: { 'page.title': { value: 'Overview' } } },
    ]);
    expect(keys.textOf('page.title')).toBe('Overview');
    await expect(keys.createKey('page.title', 'x')).rejects.toThrow(/exists/);
    await expect(keys.createKey('bad key', 'x')).rejects.toThrow(/Letters/);
    expect(changes).toBeGreaterThan(2);
  });

  it('reads through the runtime backend; errors carry the server message', async () => {
    const calls: string[] = [];
    const backend = textKeysBackendOf({
      realm: 'my realm',
      request: async (method: string, url: string) => {
        calls.push(`${method} ${url}`);
        return url.endsWith('/system') ? { status: 403, body: { error: 'FORBIDDEN', message: 'No.' } } : { status: 200, body: { revision: 4, tokens: { a: 'A' } } };
      },
    } as never);
    expect(await backend.readLocale('default')).toEqual({ revision: 4, tokens: { a: { value: 'A' } } });
    await expect(backend.readLocale('system')).rejects.toThrow('No.');
    expect(calls).toEqual(['GET /api/my%20realm/view-studio/localization/default', 'GET /api/my%20realm/view-studio/localization/system']);
  });

  it('suggests keys from texts and finds tokens', () => {
    expect(suggestKey('Total Energy (kWh)', new Set())).toBe('total-energy-kwh');
    expect(suggestKey('Total energy', new Set(['total-energy']))).toBe('total-energy-2');
    expect(suggestKey('Größe', new Set())).toBe('gro-e');
    expect(suggestKey('!!!', new Set())).toBe('text');
    expect(isSingleToken('[[a.b]]')).toBe(true);
    expect(isSingleToken('x [[a.b]]')).toBe(false);
    expect(tokensIn('[[a]] and [[b.c]] [[bad key]]')).toEqual(['a', 'b.c']);
  });
});

describe('theme users of an IN_USE answer', () => {
  it('reads usedBy of the body, else the detail paths', () => {
    const e = new ApiError(409, 'IN_USE', 'in use', [], { usedBy: [{ id: '1', name: 'home', displayName: 'Home' }, { bogus: true }] });
    expect(themeUsersOf(e)).toEqual([{ id: '1', name: 'home', displayName: 'Home' }]);
  });
});
