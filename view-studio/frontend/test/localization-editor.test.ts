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
 * `<or-localization-editor>` (docs/presentation.md, "The localization editor") against the in-memory presentation API: the ARIA grid and its
 * keyboard model, editing, languages and keys, save with one PATCH per language and STALE handling, import with the
 * summary first, export, system keys and the read-only mode. happy-dom has no layout: virtual scrolling is checked by
 * the rows rendered for a fixed viewport, not by real scrolling.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrLocalizationEditor } from '../src/presentation/localization-editor.js';
import { clearParkedBuilders } from '../src/builder/parking.js';
import { FakePresentationApi } from './presentation-api-fakes.js';
import { makeSession, tick, until } from './builder-fakes.js';

vi.mock('../src/editor/monaco-setup.js', () => {
  throw new Error('Monaco is not loaded in unit tests');
});

await import('../src/presentation/localization-editor.js');

const litWarnings: string[] = [];
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    const text = args.map(String).join(' ');
    if (/^Element (or-localization-editor) scheduled an update/.test(text)) litWarnings.push(text);
  });
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  expect(litWarnings.splice(0)).toEqual([]);
  vi.restoreAllMocks();
  document.body.replaceChildren();
  clearParkedBuilders();
});

async function mount(fake = new FakePresentationApi(), writeViews = true): Promise<{ e: OrLocalizationEditor; fake: FakePresentationApi }> {
  const e = document.createElement('or-localization-editor') as OrLocalizationEditor;
  e.session = makeSession(writeViews);
  e.api = fake.api;
  document.body.append(e);
  await until(() => e.loadState.kind === 'ready', 2000, 'the texts');
  await e.updateComplete;
  return { e, fake };
}

const $ = <T extends Element = HTMLElement>(e: OrLocalizationEditor, sel: string): T => {
  const el = e.renderRoot.querySelector(sel);
  if (!el) throw new Error(`no ${sel}`);
  return el as T;
};
const cell = (e: OrLocalizationEditor, key: string, col: number): HTMLElement => $(e, `[role=row][data-key="${key}"] [role=gridcell][data-col="${col}"]`);
const rowKeys = (e: OrLocalizationEditor): string[] => [...e.renderRoot.querySelectorAll('[role=row][data-key]')].map((r) => r.getAttribute('data-key') ?? '');
const key = (target: Element, k: string, init: KeyboardEventInit = {}): void => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, cancelable: true, ...init }));
};
const settle = async (e: OrLocalizationEditor): Promise<void> => { await tick(0); await e.updateComplete; };
const grid = (e: OrLocalizationEditor): HTMLElement => $(e, '[role=grid]');

describe('localization editor: grid', () => {
  it('reads the language list, system and every language; shows an ARIA grid with one tab stop', async () => {
    const { e, fake } = await mount();
    expect(fake.callsOf('getLocale').map((a) => a[0]).sort()).toEqual(['default', 'system', 'tr']);
    const g = grid(e);
    expect(g.getAttribute('aria-rowcount')).toBe('3');
    expect(g.getAttribute('aria-colcount')).toBe('5');
    expect([...e.renderRoot.querySelectorAll('[role=columnheader][data-locale]')].map((h) => h.getAttribute('data-locale'))).toEqual(['default', 'tr']);
    expect(rowKeys(e)).toEqual(['bye', 'greeting']);
    expect([...e.renderRoot.querySelectorAll('[role=gridcell][tabindex="0"]')]).toHaveLength(1);
    expect(cell(e, 'bye', 1).getAttribute('tabindex')).toBe('0');
    // tr has no text for "bye": the default text is shown as a placeholder, and said.
    const fb = cell(e, 'bye', 4);
    expect(fb.querySelector('.ph')?.textContent).toBe('Bye');
    expect(fb.textContent).toContain('from default');
    expect(cell(e, 'greeting', 2).textContent?.trim()).toBe('Header');
    expect(grid(e).getAttribute('aria-describedby')).toBe('loc-keys');
  });

  it('moves with the arrow keys, Home / End and Ctrl+Home / Ctrl+End', async () => {
    const { e } = await mount();
    const g = grid(e);
    key(g, 'ArrowRight');
    await settle(e);
    expect(e.active).toEqual({ row: 0, col: 2 });
    key(g, 'ArrowDown');
    key(g, 'End');
    await settle(e);
    expect(e.active).toEqual({ row: 1, col: 4 });
    key(g, 'Home', { ctrlKey: true });
    await settle(e);
    expect(e.active).toEqual({ row: 0, col: 4 });
    key(g, 'Home');
    await settle(e);
    expect(e.active).toEqual({ row: 0, col: 0 });
    expect(e.renderRoot.querySelector('[role=gridcell][tabindex="0"]')?.getAttribute('data-col')).toBe('0');
  });

  it('typing starts an edit with the typed text; Enter commits and moves down; Escape cancels; Delete clears', async () => {
    const { e } = await mount();
    e.moveTo({ row: 0, col: 4 });
    await settle(e);
    key(grid(e), 'H');
    await settle(e);
    const box = $<HTMLTextAreaElement>(e, '[role=gridcell] textarea');
    expect(box.value).toBe('H');
    expect(box.getAttribute('aria-label')).toBe('tr of bye');
    box.value = 'Hoşça kal';
    box.dispatchEvent(new Event('input'));
    key(box, 'Enter');
    await settle(e);
    expect(e.editing).toBeUndefined();
    expect(e.active).toEqual({ row: 1, col: 4 });
    expect(cell(e, 'bye', 4).classList.contains('dirty')).toBe(true);
    expect(cell(e, 'bye', 4).textContent).toContain('Unsaved');
    expect(e.renderRoot.querySelector('[data-unsaved]')).not.toBeNull();

    key(grid(e), 'F2');
    await settle(e);
    const again = $<HTMLTextAreaElement>(e, '[role=gridcell] textarea');
    expect(again.value).toBe('Merhaba');
    again.value = 'changed';
    again.dispatchEvent(new Event('input'));
    key(again, 'Escape');
    await settle(e);
    expect(cell(e, 'greeting', 4).textContent).toContain('Merhaba');

    key(grid(e), 'Delete');
    await settle(e);
    // No text of its own: falls back to default.
    expect(cell(e, 'greeting', 4).querySelector('.ph')?.textContent).toBe('Hello');
    await until(() => e.live.includes('cleared'), 1000, 'the announcement');
  });

  it('Alt+Enter adds a line break in a text; Tab commits and moves right; a key rename is checked', async () => {
    const { e } = await mount();
    e.moveTo({ row: 0, col: 3 });
    e.startEdit();
    await settle(e);
    const box = $<HTMLTextAreaElement>(e, '[role=gridcell] textarea');
    box.setSelectionRange(3, 3);
    key(box, 'Enter', { altKey: true });
    await settle(e);
    expect(e.editing?.text).toBe('Bye\n');
    key($(e, '[role=gridcell] textarea'), 'Tab');
    await settle(e);
    expect(e.active).toEqual({ row: 0, col: 4 });
    expect(e.data?.work['default']?.['bye']?.value).toBe('Bye\n');

    e.moveTo({ row: 0, col: 1 });
    e.startEdit();
    await settle(e);
    e.editing = { ...e.editing!, text: 'greeting' };
    expect(e.commitEdit()).toBe(false);
    await settle(e);
    expect($(e, '#loc-keys').textContent).toContain('already exists');
    expect($(e, '#loc-keys').classList.contains('error')).toBe(true);
    e.editing = { ...e.editing!, text: 'farewell' };
    expect(e.commitEdit()).toBe(true);
    await settle(e);
    expect(rowKeys(e)).toEqual(['farewell', 'greeting']);
  });

  it('filters by text and "missing in"; "Show system keys" adds read-only rows', async () => {
    const { e } = await mount();
    const search = $<HTMLInputElement>(e, '.bar2 input[type=search]');
    search.value = 'merhaba';
    search.dispatchEvent(new Event('input'));
    await settle(e);
    expect(rowKeys(e)).toEqual(['greeting']);
    search.value = '';
    search.dispatchEvent(new Event('input'));
    const missing = $<HTMLSelectElement>(e, '[data-filter=missing]');
    missing.value = 'tr';
    missing.dispatchEvent(new Event('change'));
    await settle(e);
    expect(rowKeys(e)).toEqual(['bye']);
    missing.value = '';
    missing.dispatchEvent(new Event('change'));
    const sys = $<HTMLInputElement>(e, '[data-filter=system]');
    sys.checked = true;
    sys.dispatchEvent(new Event('change'));
    await settle(e);
    expect(rowKeys(e)).toEqual(['bye', 'greeting', 'vs.ok']);
    const keyCell = cell(e, 'vs.ok', 1);
    expect(keyCell.getAttribute('aria-readonly')).toBe('true');
    expect(cell(e, 'vs.ok', 4).getAttribute('aria-readonly')).toBe('false');
    e.moveTo({ row: 2, col: 1 });
    e.startEdit();
    await settle(e);
    expect(e.editing).toBeUndefined();
    expect(e.cellMessage.text).toBe('This cell cannot be changed.');
    // The default column falls back to the system text.
    expect(cell(e, 'vs.ok', 3).querySelector('.ph')?.textContent).toBe('OK');
  });

  it('"Show system keys": each language column shows the system text the runtime shows in that language', async () => {
    const fake = new FakePresentationApi();
    fake.systemTranslations = { tr: { 'vs.ok': 'Tamam' } };
    fake.locales.set('de', { revision: 1, tokens: { greeting: { value: 'Hallo' } } });
    const { e } = await mount(fake);
    // The English table, then the system texts of each shipped translation.
    expect(fake.callsOf('getLocale').filter((a) => a[0] === 'system')).toHaveLength(1);
    expect(fake.callsOf('getSystemTexts')).toEqual([['tr']]);
    const sys = $<HTMLInputElement>(e, '[data-filter=system]');
    sys.checked = true;
    sys.dispatchEvent(new Event('change'));
    await settle(e);
    expect([...e.renderRoot.querySelectorAll('[role=columnheader][data-locale]')].map((h) => h.getAttribute('data-locale'))).toEqual(['default', 'de', 'tr']);
    const ph = (col: number): string | null | undefined => cell(e, 'vs.ok', col).querySelector('.ph')?.textContent;
    expect(ph(3)).toBe('OK');
    expect(ph(4)).toBe('OK');
    expect(ph(5)).toBe('Tamam');
    expect(cell(e, 'vs.ok', 5).getAttribute('title')).toContain('Tamam');
    // A language added in the editor (not saved yet) follows its chain too.
    $(e, '[data-action=add-locale]').click();
    await settle(e);
    const id = $<HTMLInputElement>(e, '#al-id');
    id.value = 'tr-TR';
    id.dispatchEvent(new Event('input'));
    await settle(e);
    $(e, '[data-action=confirm-add-locale]').click();
    await settle(e);
    expect(e.data?.locales).toEqual(['default', 'de', 'tr', 'tr-TR']);
    expect(cell(e, 'vs.ok', 6).querySelector('.ph')?.textContent).toBe('Tamam');
  });

  it('a system table without translations (an older server) keeps the English placeholders', async () => {
    const { e, fake } = await mount();
    expect(fake.callsOf('getSystemTexts')).toEqual([]);
    const sys = $<HTMLInputElement>(e, '[data-filter=system]');
    sys.checked = true;
    sys.dispatchEvent(new Event('change'));
    await settle(e);
    expect(cell(e, 'vs.ok', 4).querySelector('.ph')?.textContent).toBe('OK');
  });

  it('renders only the rows in view (virtual rows with spacers)', async () => {
    const fake = new FakePresentationApi();
    const tokens: Record<string, { value: string }> = {};
    for (let i = 0; i < 400; i++) tokens[`k${String(i).padStart(3, '0')}`] = { value: `v${i}` };
    fake.locales.set('default', { revision: 1, tokens });
    const { e } = await mount(fake);
    e.viewport = 320;
    await settle(e);
    const shown = rowKeys(e);
    expect(shown.length).toBeLessThan(40);
    // 400 keys of default and "greeting" of tr, plus the header row.
    expect(grid(e).getAttribute('aria-rowcount')).toBe('402');
    expect(rowKeys(e)).not.toContain('k399');
    e.moveTo({ row: 400, col: 3 }, false);
    await settle(e);
    expect(rowKeys(e)).toContain('k399');
    expect(rowKeys(e)).not.toContain('k000');
    expect(cell(e, 'k399', 3).closest('[role=row]')?.getAttribute('aria-rowindex')).toBe('402');
  });

  it('selects rows with Space and the checkboxes; deletes the selected keys after confirmation', async () => {
    const { e, fake } = await mount();
    e.moveTo({ row: 0, col: 0 });
    key(grid(e), ' ');
    await settle(e);
    expect(cell(e, 'bye', 0).getAttribute('aria-selected')).toBe('true');
    expect($(e, '[data-action=delete-keys]').textContent).toContain('Delete 1 keys');
    $(e, '[data-action=delete-keys]').click();
    await settle(e);
    expect($(e, 'dialog').textContent).toContain('bye');
    $(e, '[data-action=confirm-delete-keys]').click();
    await settle(e);
    expect(rowKeys(e)).toEqual(['greeting']);
    expect(await e.save()).toBe(true);
    expect(fake.callsOf('patchLocale')).toEqual([['default', { revision: 3, remove: ['bye'] }]]);
  });
});

describe('localization editor: saving', () => {
  it('sends one PATCH per changed language, default first; nothing for an unchanged one', async () => {
    const { e, fake } = await mount();
    e.data = { ...e.data! };
    e.moveTo({ row: 1, col: 3 });
    e.startEdit('Hi');
    e.commitEdit();
    e.moveTo({ row: 0, col: 4 });
    e.startEdit('Güle güle');
    e.commitEdit();
    await settle(e);
    $(e, '[data-action=save]').click();
    await until(() => !e.busy, 2000, 'the save');
    expect(fake.callsOf('patchLocale')).toEqual([
      ['default', { revision: 3, set: { greeting: { value: 'Hi', context: 'Header' } } }],
      ['tr', { revision: 2, set: { bye: { value: 'Güle güle' } } }],
    ]);
    expect(e.isDirty).toBe(false);
    await until(() => e.live === 'Saved (2 languages).', 1000, 'the announcement');
  });

  it('STALE: reloads that language, keeps the unsaved cells marked, and the second save wins', async () => {
    const { e, fake } = await mount();
    e.moveTo({ row: 0, col: 4 });
    e.startEdit('Güle güle');
    e.commitEdit();
    fake.bumpLocale('tr', { title: { value: 'Başlık' } });
    expect(await e.save()).toBe(false);
    await settle(e);
    expect(e.staleLocales).toEqual(['tr']);
    expect($(e, '[data-notice]').textContent).toContain('Someone else changed tr');
    expect(rowKeys(e)).toEqual(['bye', 'greeting', 'title']);
    expect(cell(e, 'bye', 4).classList.contains('dirty')).toBe(true);
    expect(cell(e, 'title', 4).classList.contains('dirty')).toBe(false);
    expect(await e.save()).toBe(true);
    expect(fake.callsOf('patchLocale').at(-1)).toEqual(['tr', { revision: 3, set: { bye: { value: 'Güle güle' } } }]);
  });

  it('Ctrl+S saves; a text over 2000 characters is refused beside the field', async () => {
    const { e, fake } = await mount();
    e.moveTo({ row: 0, col: 3 });
    e.startEdit('x'.repeat(2001));
    expect(e.commitEdit()).toBe(false);
    await settle(e);
    expect($(e, '[role=gridcell] textarea').getAttribute('aria-invalid')).toBe('true');
    e.editing = { ...e.editing!, text: 'ok' };
    key($(e, '.frame'), 's', { ctrlKey: true });
    await until(() => fake.callsOf('patchLocale').length === 1, 2000, 'the save');
  });
});

describe('localization editor: languages', () => {
  it('adds a language (validated, with suggestions); it is stored with the next save (revision 0)', async () => {
    const { e, fake } = await mount();
    $(e, '[data-action=add-locale]').click();
    await settle(e);
    const id = $<HTMLInputElement>(e, '#al-id');
    id.value = 'TR';
    id.dispatchEvent(new Event('input'));
    await settle(e);
    expect($(e, '#al-err').textContent).toMatch(/lower case/);
    expect(id.getAttribute('aria-invalid')).toBe('true');
    id.value = 'd';
    id.dispatchEvent(new Event('input'));
    await settle(e);
    expect([...e.renderRoot.querySelectorAll('[data-suggest]')].map((b) => b.textContent)).toEqual(['de', 'da', 'de-AT', 'de-CH']);
    $(e, '[data-suggest="de"]').click();
    await settle(e);
    $(e, '[data-action=confirm-add-locale]').click();
    await settle(e);
    expect(e.data?.locales).toEqual(['default', 'de', 'tr']);
    expect($(e, '[role=columnheader][data-locale=de]').textContent).toContain('new');
    expect(e.active.col).toBe(4);
    e.startEdit('Tschüss');
    e.commitEdit();
    expect(await e.save()).toBe(true);
    expect(fake.callsOf('patchLocale')).toEqual([['de', { revision: 0, set: { bye: { value: 'Tschüss' } } }]]);
  });

  it('removes a stored language after confirmation with its revision', async () => {
    const { e, fake } = await mount();
    $(e, '[role=columnheader][data-locale=tr] [data-action=remove-locale]').click();
    await settle(e);
    expect($(e, 'dialog').textContent).toContain('All 1 texts of tr are deleted');
    $(e, '[data-action=confirm-remove-locale]').click();
    await until(() => !e.dialog, 2000, 'the delete');
    expect(fake.callsOf('deleteLocale')).toEqual([['tr', 2]]);
    expect(e.data?.locales).toEqual(['default']);
  });

  it('adds a key from the dialog and focuses its default cell', async () => {
    const { e } = await mount();
    $(e, '[data-action=add-key]').click();
    await settle(e);
    const k = $<HTMLInputElement>(e, '#ak-key');
    k.value = 'bye';
    k.dispatchEvent(new Event('input'));
    await settle(e);
    expect($(e, '#ak-key-err').textContent).toContain('already exists');
    k.value = 'menu.home';
    k.dispatchEvent(new Event('input'));
    const v = $<HTMLTextAreaElement>(e, '#ak-value');
    v.value = 'Home';
    v.dispatchEvent(new Event('input'));
    await settle(e);
    $(e, '[data-action=confirm-add-key]').click();
    await settle(e);
    expect(rowKeys(e)).toEqual(['bye', 'greeting', 'menu.home']);
    expect(e.active).toEqual({ row: 2, col: 3 });
  });
});

describe('localization editor: import and export', () => {
  it('CSV import shows added, changed and refused first; nothing changes until "Take over"', async () => {
    const { e } = await mount();
    $(e, '[data-action=import]').click();
    await settle(e);
    e.planImport('texts.csv', '﻿key,context,default,tr,de\r\ngreeting,Header,Hello,Selam,Hallo\r\nbad key,,x,,\r\nbye,,"Bye, bye",,\r\n');
    await settle(e);
    const rows = [...e.renderRoot.querySelectorAll('[data-import-summary] tbody tr')]
      .map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent?.replace(/\s+/g, ' ').trim()).join('|'));
    expect(rows).toEqual(['default|0|1', 'de new|1|0', 'tr|0|1']);
    expect($(e, '[data-import-refused]').textContent).toContain('line 3');
    expect(e.isDirty).toBe(false);
    $(e, '[data-action=apply-import]').click();
    await settle(e);
    expect(e.data?.locales).toEqual(['default', 'de', 'tr']);
    expect(cell(e, 'bye', 3).textContent).toContain('Bye, bye');
    expect(cell(e, 'greeting', 5).classList.contains('dirty')).toBe(true);
  });

  it('a JSON import is for one language; a broken file is an error beside the file field', async () => {
    const { e } = await mount();
    e.openImport();
    await settle(e);
    e.planImport('tr.json', '{"bye": "Hoşça kal"');
    await settle(e);
    expect($(e, '[data-import-error]').textContent).toContain('not valid JSON');
    expect($<HTMLButtonElement>(e, '[data-action=apply-import]').disabled).toBe(true);
    e.planImport('tr.json', '{"bye": "Hoşça kal"}');
    await settle(e);
    $(e, '[data-action=apply-import]').click();
    await settle(e);
    expect(e.data?.work['tr']?.['bye']?.value).toBe('Hoşça kal');
  });

  it('exports CSV of every key (with BOM) and JSON of one language, unsaved cells included', async () => {
    const { e } = await mount();
    const files: Array<{ name: string; text: string; mime: string }> = [];
    e.download = (name, text, mime) => { files.push({ name, text, mime }); };
    e.moveTo({ row: 0, col: 4 });
    e.startEdit('Güle, güle');
    e.commitEdit();
    $(e, '[data-action=export]').click();
    await settle(e);
    $(e, '[data-action=run-export]').click();
    expect(files[0]?.name).toBe('master-texts.csv');
    expect(files[0]?.text).toBe('﻿key,context,default,tr\r\nbye,,Bye,"Güle, güle"\r\ngreeting,Header,Hello,Merhaba\r\n');
    e.openExport();
    await settle(e);
    e.dialog = { kind: 'export', format: 'json', locale: 'tr' };
    await settle(e);
    $(e, '[data-action=run-export]').click();
    expect(files[1]).toEqual({ name: 'master-tr.json', text: '{\n  "bye": "Güle, güle",\n  "greeting": "Merhaba"\n}\n', mime: 'application/json' });
  });
});

describe('localization editor: read only and leaving', () => {
  it('without W: no Save, no add or delete, every cell read only; Export stays', async () => {
    const { e } = await mount(new FakePresentationApi(), false);
    expect(e.renderRoot.querySelector('[data-action=save]')).toBeNull();
    expect(e.renderRoot.querySelector('[data-action=add-key]')).toBeNull();
    expect(e.renderRoot.querySelector('[data-action=remove-locale]')).toBeNull();
    expect($<HTMLButtonElement>(e, '[data-action=import]').disabled).toBe(true);
    expect($<HTMLButtonElement>(e, '[data-action=export]').disabled).toBe(false);
    expect([...e.renderRoot.querySelectorAll('[role=gridcell]')].every((c) => c.getAttribute('aria-readonly') === 'true')).toBe(true);
    e.moveTo({ row: 0, col: 3 });
    key(grid(e), 'x');
    await settle(e);
    expect(e.editing).toBeUndefined();
    expect(e.renderRoot.querySelector('.notices .notice')?.textContent).toContain('not change them');
  });

  it('asks before leaving with unsaved changes: Stay keeps them, Leave without saving restores what was read', async () => {
    const { e } = await mount();
    expect(await e.confirmLeave()).toBe(true);
    e.moveTo({ row: 0, col: 3 });
    e.startEdit('Ciao');
    e.commitEdit();
    let answer = e.confirmLeave();
    await settle(e);
    $(e, '[data-action=stay]').click();
    expect(await answer).toBe(false);
    expect(e.isDirty).toBe(true);
    answer = e.confirmLeave();
    await settle(e);
    $(e, '[data-action=discard]').click();
    expect(await answer).toBe(true);
    expect(e.isDirty).toBe(false);
    expect(e.data?.work['default']?.['bye']?.value).toBe('Bye');
  });
});

describe('localization editor: where a key is used', () => {
  it('"Where used" of the active row opens GET /usage for that key', async () => {
    const fake = new FakePresentationApi();
    const asked: string[] = [];
    (fake.api as unknown as { usage: unknown }).usage = async (kind: string, ref: string) => {
      asked.push(`${kind}:${ref}`);
      return { target: { kind, ref, exists: true }, count: 1, usedBy: [{ kind: 'view', id: 'v1', name: 'home', displayName: 'Home', role: 'text', paths: ['displayName'] }] };
    };
    const { e } = await mount(fake);
    const first = rowKeys(e)[0] as string;
    $(e, '[data-action=key-usage]').click();
    await settle(e);
    const wu = $(e, 'dialog vs-where-used');
    expect(wu.getAttribute('kind')).toBe('localizationKey');
    expect(wu.getAttribute('ref')).toBe(first);
    await until(() => !!wu.shadowRoot?.querySelector('[data-used-by] a'), 2000, 'the users');
    expect(asked).toEqual([`localizationKey:${first}`]);
    expect(wu.shadowRoot?.querySelector('[data-used-by] a')?.getAttribute('href')).toBe('#/views/home/edit');
  });
});
