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
 * The builder's presentation parts (docs/presentation.md, "Builder warnings"): the token button on localizable fields (pick a
 * key, create one from the text), the resolved text under the field, the state picker with its "Edit" link, the
 * canvas's "Preview language" and "Preview theme", the theme in the page settings, and what rules 22 to 24 know.
 * The platform side runs through the real runtime backend over the fake server.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrViewBuilder } from '../src/builder/view-builder.js';
import type { VsTokenPicker } from '../src/ui/token-picker.js';
import { clearParkedBuilders } from '../src/builder/parking.js';
import { FakeViews, makeBackend, makeSession, tick, until } from './builder-fakes.js';

vi.mock('../src/editor/monaco-setup.js', () => {
  throw new Error('Monaco is not loaded in unit tests');
});

await import('../src/view-studio.js');
await import('../src/builder/view-builder.js');

const litWarnings: string[] = [];
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    const text = args.map(String).join(' ');
    // The builder itself is left out: its first canvas measure runs in updated(); only the token picker is checked here.
    if (/^Element (vs-token-picker) scheduled an update/.test(text)) litWarnings.push(text);
  });
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  localStorage.clear();
});
afterEach(() => {
  expect(litWarnings.splice(0)).toEqual([]);
  vi.restoreAllMocks();
  document.body.replaceChildren();
  clearParkedBuilders();
});

const TEXTS: Record<string, Record<string, string>> = { default: { greeting: 'Hello', bye: 'Bye' }, tr: { greeting: 'Merhaba' } };

async function openBuilder(viewType: 'PAGE' | 'LAYOUT' = 'PAGE', displayName = 'Machines') {
  const views = new FakeViews();
  const meta = views.add('machines', displayName);
  views.views.get(meta.id)!.viewType = viewType;
  const layout = views.add('main-layout', 'Main layout');
  views.views.get(layout.id)!.viewType = 'LAYOUT';
  const session = makeSession();
  const { backend, server } = makeBackend(session);
  let defaults: Record<string, { value: string }> = { greeting: { value: 'Hello' }, bye: { value: 'Bye' } };
  let revision = 3;
  server
    .on('GET', /\/view-studio\/localization\/effective(\?locale=([\w-]+))?$/, (_req, m) => {
      const locale = m[2] ?? 'default';
      return { body: { requested: locale, resolved: locale, locales: ['default', 'tr'], tokens: { ...TEXTS['default'], ...TEXTS[locale] } } };
    })
    .on('GET', /\/view-studio\/localization\/default$/, () => ({ body: { locale: 'default', revision, readOnly: false, tokens: defaults } }))
    .on('GET', /\/view-studio\/localization\/system$/, { body: { locale: 'system', revision: 0, readOnly: true, tokens: { 'vs.ok': { value: 'OK' } } } })
    .on('PATCH', /\/view-studio\/localization\/default$/, (req) => {
      const body = req.body as { revision: number; set: Record<string, { value: string }> };
      if (body.revision !== revision) return { status: 409, body: { error: 'CONFLICT', message: 'stale', details: [{ path: 'revision', message: 'stale' }] } };
      defaults = { ...defaults, ...body.set };
      revision++;
      return { body: { locale: 'default', revision, readOnly: false, tokens: defaults } };
    })
    .on('GET', /\/view-studio\/themes$/, { body: [{ id: 't1', name: 'dark', displayName: 'Dark', isDefault: false }, { id: 't2', name: 'light', displayName: 'Light', isDefault: true }] })
    .on('GET', /\/view-studio\/themes\/by-name\/dark$/, { body: { id: 't1', name: 'dark', displayName: 'Dark', revision: 1, tokens: { '--vs-text': '#eeeeee' } } })
    .on('GET', /\/view-studio\/states\?full=true$/, { body: { items: [
      { name: 'level', baseType: 'NUMBER', rules: [{ op: 'default', label: 'OK' }] },
      { name: 'mode', baseType: 'STRING', rules: [{ op: 'default' }] },
    ] } });
  const b = document.createElement('or-view-builder') as OrViewBuilder;
  b.session = session;
  b.api = views.api;
  b.backend = backend;
  b.view = 'machines';
  document.body.append(b);
  await until(() => !!b.canvasInstance, 4000, 'the canvas');
  await until(() => Array.isArray(b.themeChoices), 2000, 'the themes');
  await settle(b);
  return { b, views, server, layoutId: layout.id };
}

async function settle(b: OrViewBuilder): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await b.updateComplete;
    await tick();
  }
}

const q = <T extends HTMLElement = HTMLElement>(b: OrViewBuilder, sel: string): T => {
  const el = b.renderRoot.querySelector(sel);
  if (!el) throw new Error(`no ${sel}`);
  return el as T;
};

async function selectValueDisplay(b: OrViewBuilder): Promise<string> {
  const id = b.addWidget('value-display') as string;
  b.selection = [id];
  b.rightTab = 'properties';
  await settle(b);
  return id;
}

describe('builder: text keys', () => {
  it('a localizable field has the token button; picking a key puts [[key]] into the field and shows the resolved text', async () => {
    const { b } = await openBuilder();
    const id = await selectValueDisplay(b);
    const picker = q<VsTokenPicker>(b, 'vs-token-picker');
    expect(picker.field).toBe('Label');
    const trigger = picker.renderRoot.querySelector('.trigger') as HTMLButtonElement;
    expect(trigger.getAttribute('aria-label')).toBe('Insert a text key into Label');
    trigger.click();
    await until(() => !!picker.renderRoot.querySelector('[role=option]'), 2000, 'the keys');
    await picker.updateComplete;
    expect([...picker.renderRoot.querySelectorAll('[role=option]')].map((o) => o.getAttribute('data-key'))).toEqual(['bye', 'greeting', 'vs.ok']);
    const search = picker.renderRoot.querySelector('input[type=search]') as HTMLInputElement;
    expect(search.getAttribute('role')).toBe('combobox');
    search.value = 'hell';
    search.dispatchEvent(new Event('input'));
    await picker.updateComplete;
    expect([...picker.renderRoot.querySelectorAll('[role=option]')].map((o) => o.getAttribute('data-key'))).toEqual(['greeting']);
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle(b);
    expect(b.nodeOf(id)?.Properties['Label']).toBe('[[greeting]]');
    expect(picker.open).toBe(false);
    await until(() => !!b.renderRoot.querySelector('[data-resolved]'), 2000, 'the resolved text');
    expect(q(b, '[data-resolved]').textContent).toBe('Shows: Hello');
    expect(q<HTMLInputElement>(b, '#prop-Label').getAttribute('aria-describedby')).toBe('prop-Label-resolved');
  });

  it('"Create key from this text" writes the key to default and puts [[key]] into the field', async () => {
    const { b, server } = await openBuilder();
    const id = await selectValueDisplay(b);
    b.setProperty(id, 'Label', 'Total energy');
    await settle(b);
    const picker = q<VsTokenPicker>(b, 'vs-token-picker');
    (picker.renderRoot.querySelector('.trigger') as HTMLButtonElement).click();
    await until(() => picker.newKey === 'total-energy' && !!picker.renderRoot.querySelector('[data-action=create-key]:not([disabled])'), 2000, 'the suggestion');
    (picker.renderRoot.querySelector('[data-action=create-key]') as HTMLButtonElement).click();
    await until(() => b.nodeOf(id)?.Properties['Label'] === '[[total-energy]]', 2000, 'the new key');
    expect(server.callsTo('PATCH', /\/localization\/default$/).map((c) => c.body)).toEqual([{ revision: 3, set: { 'total-energy': { value: 'Total energy' } } }]);
    // Rule 22 knows the new key at once.
    expect(b.validateNow().filter((p) => p.rule === 'localization-key-unknown')).toEqual([]);
    b.setProperty(id, 'Label', '[[nope]]');
    expect(b.validateNow().filter((p) => p.rule === 'localization-key-unknown')).toHaveLength(1);
  });
});

describe('builder: state and theme pickers', () => {
  it('the State property is a picker of the realm\'s definitions with an Edit link', async () => {
    const { b } = await openBuilder();
    const id = await selectValueDisplay(b);
    await until(() => !!b.stateNames, 2000, 'the state names');
    await settle(b);
    const select = q<HTMLSelectElement>(b, '#prop-State');
    expect(select.localName).toBe('select');
    expect([...select.options].map((o) => o.value)).toEqual(['', 'level', 'mode', 'good', 'warning', 'critical']);
    select.value = 'level';
    select.dispatchEvent(new Event('change'));
    await settle(b);
    expect(b.nodeOf(id)?.Properties['State']).toBe('level');
    const link = q<HTMLAnchorElement>(b, '[data-action=edit-state]');
    expect(link.getAttribute('href')).toBe('#/views/states/level');
    const opened = vi.fn((e: Event) => e.preventDefault());
    b.addEventListener('vs-open-state', opened);
    link.click();
    expect((opened.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({ state: 'level' });
    expect(b.presentationKnowledge.themeNames).toEqual(new Set(['dark', 'light']));
  });
});

describe('builder: preview language and theme (canvas only)', () => {
  it('"Preview language" switches the canvas and the resolved texts without storing the choice', async () => {
    const { b } = await openBuilder();
    const id = await selectValueDisplay(b);
    b.setProperty(id, 'Label', '[[greeting]]');
    await settle(b);
    await until(() => (b.canvasPresentation()?.localizer.locales().length ?? 0) > 1, 2000, 'the locales');
    b.requestUpdate();
    await settle(b);
    const pick = q<HTMLSelectElement>(b, '#cv-locale');
    expect([...pick.options].map((o) => o.value)).toEqual(['', 'default', 'tr']);
    pick.value = 'tr';
    pick.dispatchEvent(new Event('change'));
    await until(() => b.canvasPresentation()?.localizer.locale === 'tr', 2000, 'the preview language');
    await settle(b);
    expect(q(b, '[data-resolved]').textContent).toBe('Shows: Merhaba');
    expect(Object.keys(localStorage).filter((k) => k.includes('locale'))).toEqual([]);
  });

  it('"Preview theme" applies a stored theme to the canvas only', async () => {
    const { b } = await openBuilder();
    const pick = q<HTMLSelectElement>(b, '#cv-theme');
    expect([...pick.options].map((o) => o.textContent)).toEqual(["Theme: the view's own", 'Dark', 'Light']);
    pick.value = 'dark';
    pick.dispatchEvent(new Event('change'));
    await until(() => b.canvasPresentation()?.preview !== null, 2000, 'the preview theme');
    expect(b.canvasPresentation()?.preview).toEqual({ name: 'dark' });
    expect(b.meta?.themeId).toBeUndefined();
  });
});

describe('builder: a display name with [[key]] tokens', () => {
  it('the header shows it resolved in the preview language (an unknown key shows the key); the raw text is its title', async () => {
    const { b } = await openBuilder('PAGE', '[[greeting]] · [[nope]]');
    const h2 = (): HTMLElement => q(b, '.topbar h2');
    await until(() => h2().textContent === 'Hello · nope', 2000, 'the resolved header');
    expect(h2().getAttribute('title')).toBe('[[greeting]] · [[nope]]');
    await b.setPreviewLocale('tr');
    await settle(b);
    expect(h2().textContent).toBe('Merhaba · nope');
    // The stored name keeps the raw text (it is what the author edits).
    expect(b.meta?.displayName).toBe('[[greeting]] · [[nope]]');
  });

  it('a name without tokens is shown as it is', async () => {
    const { b } = await openBuilder();
    expect(q(b, '.topbar h2').textContent).toBe('Machines');
    expect(b.displayText('Plain [text]')).toBe('Plain [text]');
  });
});

describe('builder: theme in the page settings', () => {
  it('sends themeId and useLayoutTheme only when changed; "" clears the theme', async () => {
    const { b, views } = await openBuilder();
    const sent: unknown[] = [];
    const update = views.api.updateView;
    views.api.updateView = async (id, body) => { sent.push(body); return update(id, body); };
    q(b, '[data-action=page-settings]').click();
    await settle(b);
    const theme = q<HTMLSelectElement>(b, '#ps-theme');
    expect([...theme.options].map((o) => o.value)).toEqual(['', 't1', 't2']);
    expect(theme.options[2]?.textContent).toBe('Light (Default)');
    theme.value = 't1';
    theme.dispatchEvent(new Event('change'));
    await settle(b);
    expect(q(b, '[data-action=edit-theme]').getAttribute('href')).toBe('#/views/themes/dark');
    const use = q<HTMLInputElement>(b, '#ps-use-layout-theme');
    expect(use.checked).toBe(true);
    use.checked = false;
    use.dispatchEvent(new Event('change'));
    await settle(b);
    (q(b, 'dialog form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }));
    await until(() => b.dialog === undefined, 2000, 'the save');
    expect(sent).toEqual([{ revision: 1, themeId: 't1', useLayoutTheme: false }]);
    expect(b.meta).toMatchObject({ themeId: 't1', useLayoutTheme: false, revision: 2 });

    q(b, '[data-action=page-settings]').click();
    await settle(b);
    const again = q<HTMLSelectElement>(b, '#ps-theme');
    expect(again.value).toBe('t1');
    again.value = '';
    again.dispatchEvent(new Event('change'));
    await settle(b);
    (q(b, 'dialog form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }));
    await until(() => b.dialog === undefined, 2000, 'the second save');
    expect(sent[1]).toEqual({ revision: 2, themeId: '' });
    expect(b.meta?.themeId).toBeUndefined();
  });

  it('rule 24 warns about a view theme that no longer exists', async () => {
    const { b } = await openBuilder();
    Object.assign(b.catalog, { view: { displayName: 'Machines', themeId: 'gone' } });
    expect(b.validateNow().filter((p) => p.rule === 'theme-unknown')).toHaveLength(1);
  });
});

describe('the token picker on its own', () => {
  it('arrow keys move the active option (aria-activedescendant); Escape closes and gives the focus back; no create for a token', async () => {
    const { TextKeys } = await import('../src/presentation/text-keys.js');
    await import('../src/ui/token-picker.js');
    const keys = new TextKeys({
      readLocale: async (locale) => ({ revision: 1, tokens: locale === 'default' ? { a: { value: 'A' }, b: { value: 'B' } } as Record<string, { value: string }> : {} }),
      patchDefault: async () => { throw new Error('not here'); },
    });
    const p = document.createElement('vs-token-picker') as VsTokenPicker;
    p.keys = keys;
    p.value = '[[a]]';
    p.canCreate = true;
    document.body.append(p);
    await p.updateComplete;
    const trigger = p.renderRoot.querySelector('.trigger') as HTMLButtonElement;
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    trigger.click();
    await until(() => !!p.renderRoot.querySelector('[role=option]'), 1000, 'the options');
    await p.updateComplete;
    const search = p.renderRoot.querySelector('input[type=search]') as HTMLInputElement;
    expect(search.getAttribute('aria-activedescendant')).toMatch(/-o0$/);
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await p.updateComplete;
    expect(search.getAttribute('aria-activedescendant')).toMatch(/-o1$/);
    expect(p.renderRoot.querySelector('[role=option][aria-selected=true]')?.getAttribute('data-key')).toBe('b');
    // The field is one token already: no "Create key from this text".
    expect(p.renderRoot.querySelector('[data-action=create-key]')).toBeNull();
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await p.updateComplete;
    await tick();
    expect(p.open).toBe(false);
    expect((p.renderRoot as ShadowRoot).activeElement).toBe(trigger);
  });
});
