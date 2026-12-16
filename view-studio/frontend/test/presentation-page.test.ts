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
 * The Localization, Themes and States tabs of the views page (docs/presentation.md): routes by name, the
 * tabs' keyboard, the lists, the lazy editor chunks, opening an editor from a list and from the builder's events, the
 * unsaved changes guard on leaving an editor, and read-only access.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrViewsPage } from '../src/pages/views-page.js';
import type { OrThemeEditor } from '../src/presentation/theme-editor.js';
import type { OrStateEditor } from '../src/presentation/state-editor.js';
import type { OrLocalizationEditor } from '../src/presentation/localization-editor.js';
import type { OrThemesList } from '../src/pages/presentation-lists.js';
import { clearParkedBuilders, presentationParkKey } from '../src/builder/parking.js';
import {
  isReservedPresentationName, localizationHash, parseViewsRoute, stateEditHash, statesHash, themeEditHash, themesHash,
} from '../src/shell/routes.js';
import { FakeMenus } from './menu-fakes.js';
import { FakePresentationApi } from './presentation-api-fakes.js';
import { makeBackend, makeSession, tick, until } from './builder-fakes.js';

vi.mock('../src/editor/monaco-setup.js', () => {
  throw new Error('Monaco is not loaded in unit tests');
});

await import('../src/view-studio.js');

const litWarnings: string[] = [];
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    const text = args.map(String).join(' ');
    // or-views-page is left out: its views list starts loading in updated(); only the elements under test are checked here.
    if (/^Element (or-theme-editor|or-state-editor|or-localization-editor|or-themes-list|or-states-list) scheduled an update/.test(text)) litWarnings.push(text);
  });
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  expect(litWarnings.splice(0)).toEqual([]);
  vi.restoreAllMocks();
  document.body.replaceChildren();
  clearParkedBuilders();
});

function mount(route = '', options: { writeViews?: boolean; fake?: FakePresentationApi } = {}) {
  const menus = new FakeMenus();
  const fake = options.fake ?? new FakePresentationApi();
  const page = document.createElement('or-views-page') as OrViewsPage;
  const routes: string[] = [];
  page.addEventListener('vs-route', (e) => {
    const { route: r } = (e as CustomEvent<{ route: string }>).detail;
    routes.push(r);
    page.route = r;
  });
  page.session = makeSession(options.writeViews ?? true);
  page.api = menus.views.api;
  page.menusApi = menus.api;
  page.presentationApi = fake.api;
  page.backend = makeBackend(page.session).backend;
  page.route = route;
  page.hashRouting = false;
  document.body.append(page);
  return { page, routes, fake };
}

const root = (p: OrViewsPage): ShadowRoot => p.shadowRoot as ShadowRoot;
const tabs = (p: OrViewsPage): Array<[string, string | null]> =>
  [...root(p).querySelectorAll('[role=tab]')].map((x) => [x.textContent?.trim() ?? '', x.getAttribute('aria-selected')]);

describe('presentation routes', () => {
  it('parses the routes by name; "new" is never a name', () => {
    expect(parseViewsRoute('localization')).toEqual({ action: 'localization' });
    expect(parseViewsRoute('themes')).toEqual({ action: 'themes' });
    expect(parseViewsRoute('themes/plant-dark')).toEqual({ action: 'themes', theme: 'plant-dark' });
    expect(parseViewsRoute('themes/new')).toEqual({ action: 'themes' });
    expect(parseViewsRoute('states/level?x=1')).toEqual({ action: 'states', state: 'level' });
    expect(parseViewsRoute('states/a/b')).toEqual({ action: 'states' });
    expect(isReservedPresentationName('New')).toBe(true);
    expect([localizationHash(), themesHash(), themeEditHash('plant-dark'), statesHash(), stateEditHash('level')])
      .toEqual(['#/views/localization', '#/views/themes', '#/views/themes/plant-dark', '#/views/states', '#/views/states/level']);
  });
});

describe('views page: presentation tabs', () => {
  it('five tabs; arrow keys, Home and End move between them with the routes', async () => {
    const { page, routes } = mount();
    await until(() => !!root(page).querySelector('[role=tablist]'), 2000, 'the tabs');
    expect(tabs(page).map((x) => x[0])).toEqual(['Views', 'Menus', 'Localization', 'Themes', 'States']);
    const list = root(page).querySelector('[role=tablist]') as HTMLElement;
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    await until(() => routes.at(-1) === 'states', 1000, 'the states route');
    await page.updateComplete;
    await tick(5);
    expect(root(page).activeElement?.id).toBe('tab-states');
    expect(tabs(page).find((x) => x[0] === 'States')?.[1]).toBe('true');
    (root(page).querySelector('[role=tablist]') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await until(() => routes.at(-1) === '', 1000, 'the wrap to Views');
    (root(page).querySelector('[role=tablist]') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    await until(() => routes.at(-1) === 'states', 1000, 'the wrap back');
    (root(page).querySelector('#tab-localization') as HTMLButtonElement).click();
    await until(() => routes.at(-1) === 'localization', 1000, 'the localization route');
  });

  it('Localization: the editor (a lazy chunk) inside the tab panel', async () => {
    const { page } = mount('localization');
    await until(() => !!root(page).querySelector('or-localization-editor') && !!customElements.get('or-localization-editor'), 4000, 'the chunk');
    const e = root(page).querySelector('or-localization-editor') as OrLocalizationEditor;
    await until(() => e.loadState.kind === 'ready', 2000, 'the texts');
    expect(e.closest('[role=tabpanel]')?.getAttribute('aria-labelledby')).toBe('tab-localization');
    expect(tabs(page).find((x) => x[0] === 'Localization')?.[1]).toBe('true');
    expect(page.presentationEditor).toBe(e);
  });

  it('Themes: the list opens the editor by name; Back goes to the list; unsaved changes are asked about', async () => {
    const { page, routes } = mount('themes');
    await until(() => ((root(page).querySelector('or-themes-list') as OrThemesList | null)?.items.length ?? 0) > 0, 2000, 'the list');
    const list = root(page).querySelector('or-themes-list') as OrThemesList;
    await list.updateComplete;
    (list.renderRoot.querySelector('tr[data-theme=plant-dark] [data-action=edit]') as HTMLAnchorElement).click();
    await until(() => routes.at(-1) === 'themes/plant-dark', 1000, 'the editor route');
    await until(() => (root(page).querySelector('or-theme-editor') as OrThemeEditor | null)?.loadState.kind === 'ready', 4000, 'the editor');
    const e = root(page).querySelector('or-theme-editor') as OrThemeEditor;
    // The editor route has no tabs.
    expect(root(page).querySelector('[role=tablist]')).toBeNull();
    e.setToken('--vs-text', '#123456');
    const asked = page.confirmRoute('themes');
    await e.updateComplete;
    expect(e.dialog?.kind).toBe('leave');
    (e.renderRoot.querySelector('[data-action=stay]') as HTMLButtonElement).click();
    expect(await asked).toBe(false);
    // Another state of the same editor does not ask.
    expect(await page.confirmRoute('themes/plant-dark')).toBe(true);
    (e.renderRoot.querySelector('.topbar a.btn') as HTMLAnchorElement).click();
    await until(() => e.dialog?.kind === 'leave', 1000, 'the question');
    (e.renderRoot.querySelector('[data-action=discard]') as HTMLButtonElement).click();
    await until(() => routes.at(-1) === 'themes', 1000, 'the list route');
  });

  it('States: the builder\'s "Edit" event opens the state editor', async () => {
    const { page, routes } = mount('');
    page.dispatchEvent(new CustomEvent('vs-open-state', { detail: { state: 'level' }, bubbles: true, composed: true, cancelable: true }));
    await until(() => routes.at(-1) === 'states/level', 1000, 'the route');
    await until(() => (root(page).querySelector('or-state-editor') as OrStateEditor | null)?.loadState.kind === 'ready', 4000, 'the editor');
    expect(page.presentationEditor?.localName).toBe('or-state-editor');
  });

  it('readers: lists with View links, editors read only', async () => {
    const { page } = mount('themes/light', { writeViews: false });
    await until(() => (root(page).querySelector('or-theme-editor') as OrThemeEditor | null)?.loadState.kind === 'ready', 4000, 'the editor');
    const e = root(page).querySelector('or-theme-editor') as OrThemeEditor;
    expect(e.renderRoot.querySelector('[data-action=save]')).toBeNull();
  });

  it('knows which addresses leave an editor (the guard and the parking use it)', () => {
    const { page } = mount('themes/plant-dark');
    const key = presentationParkKey('theme', 'plant-dark');
    expect(page.leavesPresentationEditor(key, '#/views/themes/plant-dark')).toBe(false);
    expect(page.leavesPresentationEditor(key, '#/views/themes/plant-dark?x=1')).toBe(false);
    expect(page.leavesPresentationEditor(key, '#/views/themes')).toBe(true);
    expect(page.leavesPresentationEditor(key, '#/views/states/plant-dark')).toBe(true);
    expect(page.leavesPresentationEditor(key, '#/run/home')).toBe(true);
    expect(page.leavesPresentationEditor(presentationParkKey('localization'), '#/views/localization')).toBe(false);
  });
});
