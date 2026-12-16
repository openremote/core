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
 * The Menus tab of the views page (docs/navigation.md, "Menus", docs/views.md, "The View Builder"): tabs, routes by name, the menus list (search,
 * New with the live name check, Delete with 409), the lazy menu editor chunk, the unsaved changes guard and parking
 * of the menu editor, the type filter and Layout column of the views list, and "Edit menu" from the builder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrViewsPage } from '../src/pages/views-page.js';
import type { OrMenusList } from '../src/pages/menus-list.js';
import type { OrMenuEditor } from '../src/menus/menu-editor.js';
import type { OrViewBuilder } from '../src/builder/view-builder.js';
import { NavigationHeldError, type LeaveLogEntry } from '../src/builder/leave-guard.js';
import { clearParkedBuilders, menuParkKey, parkedBuilder } from '../src/builder/parking.js';
import { FakeMenus } from './menu-fakes.js';
import { makeBackend, makeSession, tick, until } from './builder-fakes.js';

vi.mock('../src/editor/monaco-setup.js', () => {
  throw new Error('Monaco is not loaded in unit tests');
});

await import('../src/view-studio.js');

const ITEMS = [{ id: 'i1', label: 'Overview', linkType: 'VIEW', destination: 'overview' }];

function fixture(): FakeMenus {
  const menus = new FakeMenus();
  menus.views.add('overview', 'Overview', undefined, 'PUBLISHED');
  menus.add('main', ITEMS, { label: 'Main menu' });
  menus.add('side', [{ id: 's1', label: 'Main', linkType: 'MENU', destination: 'main' }]);
  return menus;
}

function mount(menus: FakeMenus, route = '', options: { hashRouting?: boolean; writeViews?: boolean } = {}): { page: OrViewsPage; routes: string[]; replaced: string[] } {
  const page = document.createElement('or-views-page') as OrViewsPage;
  const routes: string[] = [];
  const replaced: string[] = [];
  page.addEventListener('vs-route', (e) => {
    const { route: r, replace } = (e as CustomEvent<{ route: string; replace?: boolean }>).detail;
    (replace ? replaced : routes).push(r);
    page.route = r;
  });
  page.session = makeSession(options.writeViews ?? true);
  page.api = menus.views.api;
  page.menusApi = menus.api;
  page.backend = makeBackend(page.session).backend;
  page.route = route;
  page.hashRouting = options.hashRouting ?? false;
  document.body.append(page);
  return { page, routes, replaced };
}

const root = (p: OrViewsPage): ShadowRoot => p.shadowRoot as ShadowRoot;
const list = (p: OrViewsPage): OrMenusList => root(p).querySelector('or-menus-list') as OrMenusList;
const listRoot = (p: OrViewsPage): ShadowRoot => list(p).shadowRoot as ShadowRoot;
const menuRows = (p: OrViewsPage): string[] => [...(list(p)?.shadowRoot?.querySelectorAll('tbody tr') ?? [])].map((r) => r.getAttribute('data-menu') ?? '');
const editor = (p: OrViewsPage): OrMenuEditor | null => p.menuEditor;

async function readyEditor(p: OrViewsPage): Promise<OrMenuEditor> {
  await until(() => editor(p)?.loadState.kind === 'ready', 4000, 'the menu editor');
  const e = editor(p) as OrMenuEditor;
  await e.updateComplete;
  return e;
}

function dialogButton(host: { renderRoot: ParentNode }, text: string): HTMLButtonElement {
  const el = [...host.renderRoot.querySelectorAll<HTMLButtonElement>('dialog button')].find((x) => (x.textContent ?? '').includes(text));
  if (!el) throw new Error(`no dialog button ${text}`);
  return el;
}

function type(el: HTMLInputElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
}

/** Lit's "update scheduled after an update" warning must not appear for the elements under test. */
const litWarnings: string[] = [];
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    const text = args.map(String).join(' ');
    if (/^Element (or-menu-editor|or-menus-list|vs-menu-preview) scheduled an update/.test(text)) litWarnings.push(text);
  });
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  expect(litWarnings.splice(0)).toEqual([]);
  vi.restoreAllMocks();
  document.body.replaceChildren();
  clearParkedBuilders();
  history.replaceState(null, '', '#/');
});

describe('Views / Menus tabs', () => {
  it('the views list and the menus list do not load the menu editor chunk; the editor route does', async () => {
    const menus = fixture();
    const { page } = mount(menus);
    await until(() => !!root(page).querySelector('tbody tr'), 2000, 'the views');
    page.route = 'menus';
    await until(() => !!list(page) && menuRows(page).length === 2, 2000, 'the menus');
    expect(customElements.get('or-menu-editor')).toBeUndefined();
    page.route = 'menus/main';
    await readyEditor(page);
    expect(customElements.get('or-menu-editor')).toBeDefined();
  });

  it('shows the tabs with the widgets page pattern; clicks and arrow keys switch with the name routes', async () => {
    const { page, routes } = mount(fixture());
    await until(() => !!root(page).querySelector('[role=tablist]'), 2000, 'the tabs');
    const tabs = [...root(page).querySelectorAll<HTMLButtonElement>('[role=tab]')];
    // Localization, Themes and States follow Menus.
    expect(tabs.map((x) => [x.textContent?.trim(), x.getAttribute('aria-selected'), x.tabIndex])).toEqual([
      ['Views', 'true', 0], ['Menus', 'false', -1], ['Localization', 'false', -1], ['Themes', 'false', -1], ['States', 'false', -1]]);
    expect(root(page).querySelector('#panel-views')?.getAttribute('role')).toBe('tabpanel');
    tabs[1]?.click();
    await until(() => routes.includes('menus'), 1000, 'the menus route');
    await page.updateComplete;
    expect(root(page).querySelector('#tab-menus')?.getAttribute('aria-selected')).toBe('true');
    root(page).querySelector('[role=tablist]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    await until(() => routes.at(-1) === '', 1000, 'the views route');
    await tick(5);
    expect(root(page).activeElement?.id).toBe('tab-views');
  });

  it('resolves an old id link to the name form without a new history entry', async () => {
    const menus = fixture();
    const id = menus.byName('main')?.id as string;
    const { page, replaced } = mount(menus, `menus/${id}`);
    await until(() => replaced.includes('menus/main'), 2000, 'the name form');
    await readyEditor(page);
    expect(editor(page)?.menu).toBe('main');
  });

  it('works in hash mode (Manager): the page pushes #/views/menus/<name>', async () => {
    history.replaceState(null, '', '#/views/menus');
    const { page } = mount(fixture(), 'menus', { hashRouting: true });
    await until(() => menuRows(page).length === 2, 2000, 'the menus');
    (listRoot(page).querySelector('tr[data-menu=main] [data-action=edit]') as HTMLAnchorElement).click();
    await readyEditor(page);
    expect(location.hash).toBe('#/views/menus/main');
  });
});

describe('menus list', () => {
  it('lists name, label and updated; searches with q; links use the name form', async () => {
    const menus = fixture();
    const { page } = mount(menus, 'menus');
    await until(() => menuRows(page).length === 2, 2000, 'the menus');
    expect([...listRoot(page).querySelectorAll('thead th')].map((x) => x.textContent?.trim())).toEqual(['Name', 'Label', 'Items', 'Used by', 'Updated', 'Actions']);
    const first = listRoot(page).querySelector('tbody tr') as HTMLElement;
    expect([...first.querySelectorAll('td')].slice(0, 2).map((td) => td.textContent?.trim())).toEqual(['main', 'Main menu']);
    // The counts of GET /menus: items at every depth, and the menus that reference it.
    expect((first.querySelector('[data-col=items]') as HTMLElement).textContent?.trim()).toBe(String(menus.byName('main')?.items.length ?? 0));
    expect((first.querySelector('[data-col=used-by]') as HTMLElement).textContent?.trim()).toBe('1');
    expect(first.querySelector('a')?.getAttribute('href')).toBe('#/views/menus/main');
    // updatedBy is cut by CSS; the full name is the title.
    const by = first.querySelector('[data-col="updated-by"]') as HTMLElement;
    expect(by.title).toBe('alice');
    expect(by.classList.contains('by')).toBe(true);
    type(listRoot(page).querySelector('input[type=search]') as HTMLInputElement, 'sid');
    await until(() => menuRows(page).length === 1, 2000, 'the search');
    expect(menus.calls).toContain('list sid');
  });

  it('New: live name check (pattern, reserved), label and icon; creates and opens the editor', async () => {
    const menus = fixture();
    const { page, routes } = mount(menus, 'menus');
    await until(() => menuRows(page).length === 2, 2000, 'the menus');
    (listRoot(page).querySelector('[data-action=new-menu]') as HTMLButtonElement).click();
    await list(page).updateComplete;
    const name = listRoot(page).querySelector('#md-name') as HTMLInputElement;
    type(name, 'Ab');
    await list(page).updateComplete;
    expect(listRoot(page).querySelector('#md-error')?.textContent).toContain('3 to 63 lower case letters');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    type(name, 'new');
    await list(page).updateComplete;
    expect(listRoot(page).querySelector('#md-error')?.textContent).toBe('The name "new" is reserved.');
    type(name, 'main');
    type(listRoot(page).querySelector('#md-label') as HTMLInputElement, 'Dup');
    await list(page).updateComplete;
    (listRoot(page).querySelector('[data-action=create]') as HTMLButtonElement).click();
    await until(() => (listRoot(page).querySelector('#md-error')?.textContent ?? '') === 'A menu with this name exists.', 2000, 'the 409');
    type(name, 'footer');
    type(listRoot(page).querySelector('#md-icon') as HTMLInputElement, 'home');
    await list(page).updateComplete;
    (listRoot(page).querySelector('[data-action=create]') as HTMLButtonElement).click();
    await until(() => routes.includes('menus/footer'), 2000, 'the editor route');
    expect(menus.byName('footer')).toMatchObject({ icon: 'home', label: 'Dup', items: [] });
    await readyEditor(page);
  });

  it('Delete: IN_USE lists the users and keeps the menu; "Delete anyway" needs a second confirmation (force)', async () => {
    const menus = fixture();
    const mainId = menus.byName('main')?.id;
    const { page } = mount(menus, 'menus');
    await until(() => menuRows(page).length === 2, 2000, 'the menus');
    (listRoot(page).querySelector('tr[data-menu=main] [data-action=delete]') as HTMLButtonElement).click();
    await list(page).updateComplete;
    (listRoot(page).querySelector('[data-action=confirm-delete]') as HTMLButtonElement).click();
    await until(() => !!listRoot(page).querySelector('[data-in-use]'), 2000, 'the 409');
    const err = listRoot(page).querySelector('[data-in-use]') as HTMLElement;
    expect(err.textContent).toContain('It is still used by 1');
    expect([...err.querySelectorAll('li a')].map((a) => [a.textContent, a.getAttribute('href')])).toEqual([['side', '#/views/menus/side']]);
    expect(listRoot(page).querySelector('[data-action=confirm-delete]')).toBeNull();
    expect(menus.byName('main')).toBeDefined();
    // The first press only asks again; nothing is sent.
    (listRoot(page).querySelector('[data-action=delete-anyway]') as HTMLButtonElement).click();
    await list(page).updateComplete;
    expect(menus.calls.filter((c) => c.endsWith(' force'))).toEqual([]);
    expect(listRoot(page).querySelector('[data-force-text]')?.textContent).toContain('Really delete it?');
    dialogButton(list(page), 'Cancel').click();
    await list(page).updateComplete;
    (listRoot(page).querySelector('tr[data-menu=main] [data-action=delete]') as HTMLButtonElement).click();
    await list(page).updateComplete;
    (listRoot(page).querySelector('[data-action=confirm-delete]') as HTMLButtonElement).click();
    await until(() => !!listRoot(page).querySelector('[data-action=delete-anyway]'), 2000, 'the 409 again');
    (listRoot(page).querySelector('[data-action=delete-anyway]') as HTMLButtonElement).click();
    await list(page).updateComplete;
    (listRoot(page).querySelector('[data-action=confirm-force]') as HTMLButtonElement).click();
    await until(() => !menus.byName('main'), 2000, 'the forced delete');
    expect(menus.calls).toContain(`delete ${mainId} force`);
    await until(() => menuRows(page).length === 1, 2000, 'the list');
    await list(page).updateComplete;
    // A menu nobody uses is deleted at once.
    (listRoot(page).querySelector('tr[data-menu=side] [data-action=delete]') as HTMLButtonElement).click();
    await list(page).updateComplete;
    (listRoot(page).querySelector('[data-action=confirm-delete]') as HTMLButtonElement).click();
    await until(() => menuRows(page).length === 0, 2000, 'the delete');
    expect(menus.byName('side')).toBeUndefined();
  });

  it('read-only users see the menus without actions; the editor route says why', async () => {
    const { page } = mount(fixture(), 'menus', { writeViews: false });
    await until(() => menuRows(page).length === 2, 2000, 'the menus');
    expect(listRoot(page).querySelector('[data-action]')).toBeNull();
    page.route = 'menus/main';
    await page.updateComplete;
    expect(root(page).textContent).toContain('write:admin');
    expect(page.menuEditor).toBeNull();
  });
});

describe('menu editor under the views page: unsaved changes', () => {
  it('leaving the editor route asks first; "Stay" keeps the editor and its changes', async () => {
    const { page, routes } = mount(fixture(), 'menus/main');
    const e = await readyEditor(page);
    e.addItem();
    expect(e.isDirty).toBe(true);
    // The editor route has no tabs (a back link instead); the shells and the page ask through confirmRoute.
    const asked = page.confirmRoute('');
    await e.updateComplete;
    expect(e.dialog?.kind).toBe('leave');
    expect(e.renderRoot.querySelector('dialog')?.textContent).toContain('Menu main has unsaved changes');
    dialogButton(e, 'Stay').click();
    expect(await asked).toBe(false);
    expect(page.route).toBe('menus/main');
    expect(routes).toEqual([]);
    // Another menu route asks too; the same menu route does not.
    expect(await page.confirmRoute('menus/main')).toBe(true);
  });

  it('"Back to menus" with "Save and leave" saves, then shows the list', async () => {
    const menus = fixture();
    const { page, routes } = mount(menus, 'menus/main');
    const e = await readyEditor(page);
    e.updateSettings({ label: 'Renamed' }, 'label');
    (e.renderRoot.querySelector('.topbar a') as HTMLAnchorElement).click();
    await until(() => e.dialog?.kind === 'leave', 1000, 'the question');
    await e.updateComplete;
    dialogButton(e, 'Save and leave').click();
    await until(() => routes.includes('menus'), 2000, 'the list route');
    expect(menus.byName('main')?.label).toBe('Renamed');
  });

  it('hash mode: a Manager navigation by history is held by the guard while dirty', async () => {
    history.replaceState(null, '', '#/views/menus/main');
    const { page } = mount(fixture(), 'menus/main', { hashRouting: true });
    const e = await readyEditor(page);
    e.addItem();
    expect(() => history.pushState({}, '', '#/map')).toThrow(NavigationHeldError);
    await e.updateComplete;
    expect(e.leavePending).toBe(true);
    expect(e.dialog?.kind).toBe('leave');
    dialogButton(e, 'Leave without saving').click();
    await until(() => location.hash === '#/map', 2000, 'the replayed navigation');
  });

  it('parking: a Manager that removes the page first gets the same dirty editor back, which asks', async () => {
    const menus = fixture();
    const session = makeSession();
    const backend = makeBackend(session).backend;
    const host = document.createElement('div');
    document.body.append(host);
    history.replaceState(null, '', '#/map');
    const mountPage = (): HTMLElement => {
      const page = document.createElement('or-views-page') as OrViewsPage;
      page.session = session;
      page.api = menus.views.api;
      page.menusApi = menus.api;
      page.backend = backend;
      page.route = location.hash.replace(/^#\/views\/?/, '');
      page.hashRouting = true;
      return page;
    };
    let current = '';
    const show = (hash: string): void => {
      const pageName = hash.replace(/^#\/?/, '').split(/[/?]/)[0] ?? '';
      if (pageName === current) return;
      current = pageName;
      host.replaceChildren(pageName === 'views' ? mountPage() : Object.assign(document.createElement('div'), { className: `manager-page-${pageName}` }));
    };
    const resolve = (): void => show(location.hash);
    window.addEventListener('hashchange', resolve);
    window.addEventListener('popstate', resolve);
    try {
      history.pushState(null, '', '#/views/menus/main');
      show('#/views/menus/main');
      const page = (): OrViewsPage => host.querySelector('or-views-page') as OrViewsPage;
      const e = await readyEditor(page());
      e.addItem();
      const items = e.doc?.items.length;
      // A Manager menu entry: the page is swapped in the click, then the fragment navigation.
      show('#/assets');
      location.hash = '#/assets';
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
      expect(parkedBuilder(menuParkKey('main'))?.element).toBe(e);
      await until(() => page()?.menuEditor === e && e.dialog?.kind === 'leave', 3000, 'the editor back with the question');
      expect(location.hash).toBe('#/views/menus/main');
      expect(e.doc?.items.length).toBe(items);
      const log = (globalThis as { viewStudioLeaveLog?: LeaveLogEntry[] }).viewStudioLeaveLog ?? [];
      expect(log.filter((x) => x['menu'] === 'main').map((x) => x.what)).toEqual(expect.arrayContaining(['park', 'restore-route', 'reattach']));
      dialogButton(e, 'Leave without saving').click();
      await until(() => location.hash === '#/assets' && !!host.querySelector('.manager-page-assets'), 3000, 'the Assets page');
      expect(parkedBuilder(menuParkKey('main'))).toBeUndefined();
    } finally {
      window.removeEventListener('hashchange', resolve);
      window.removeEventListener('popstate', resolve);
    }
  });
});

describe('views list additions', () => {
  it('type filter (All, Pages, Layouts, Dialogs) and the layout of a page', async () => {
    const menus = fixture();
    const v = menus.views;
    const frame = v.add('frame', 'Frame');
    v.views.get(frame.id)!.viewType = 'LAYOUT';
    const dlg = v.add('confirm', 'Confirm');
    v.views.get(dlg.id)!.viewType = 'DIALOG';
    const framed = v.add('framed', 'Framed page');
    (v.views.get(framed.id) as { layoutViewId?: string }).layoutViewId = frame.id;
    const { page } = mount(menus);
    const rows = (): string[] => [...root(page).querySelectorAll('tbody tr td.mono')].map((x) => x.textContent ?? '');
    await until(() => rows().length === 4, 2000, 'the views');
    const select = root(page).querySelector('select[data-filter=type]') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['All', 'Pages', 'Layouts', 'Dialogs']);
    expect(select.closest('label')?.textContent).toContain('Type');
    const layoutOf = (name: string): string | undefined => root(page).querySelector(`tbody tr[data-view="${v.views.size && [...v.views.values()].find((x) => x.name === name)?.id}"] [data-col=layout]`)?.textContent?.trim();
    expect(layoutOf('framed')).toBe('frame');
    expect(layoutOf('overview')).toBe('none');
    expect(layoutOf('frame')).toBe('');
    select.value = 'LAYOUT';
    select.dispatchEvent(new Event('change'));
    await page.updateComplete;
    expect(rows()).toEqual(['frame']);
    select.value = 'DIALOG';
    select.dispatchEvent(new Event('change'));
    await page.updateComplete;
    expect(rows()).toEqual(['confirm']);
    select.value = 'PAGE';
    select.dispatchEvent(new Event('change'));
    await page.updateComplete;
    expect(rows().sort()).toEqual(['framed', 'overview']);
  });
});

describe('"Edit menu" from the builder', () => {
  async function builderPage(): Promise<{ page: OrViewsPage; routes: string[]; b: OrViewBuilder }> {
    const menus = fixture();
    const c = { schemaVersion: 1, UI: { Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' }, Widgets: [
      { Properties: { Id: 'menu', Type: 'menu-nav', Area: 'UI', Menu: 'main' }, Widgets: [] }] }, Data: {}, DataBindings: [], Events: [] };
    const meta = menus.views.add('frame', 'Frame', c);
    menus.views.views.get(meta.id)!.viewType = 'LAYOUT';
    const session = makeSession();
    const { backend, server } = makeBackend(session);
    server.on('GET', /\/view-studio\/menus$/, { body: [{ id: 'm1', name: 'main', label: 'Main menu' }] })
      .on('GET', /\/view-studio\/menus\/main\/effective$/, { body: { name: 'main', items: [] } });
    const page = document.createElement('or-views-page') as OrViewsPage;
    const routes: string[] = [];
    page.addEventListener('vs-route', (ev) => { const r = (ev as CustomEvent<{ route: string }>).detail.route; routes.push(r); page.route = r; });
    page.session = session;
    page.api = menus.views.api;
    page.menusApi = menus.api;
    page.backend = backend;
    page.route = 'frame/edit';
    document.body.append(page);
    await until(() => !!page.builder?.canvasInstance, 4000, 'the builder');
    const b = page.builder as OrViewBuilder;
    b.select(['menu']);
    b.rightTab = 'properties';
    await until(() => Array.isArray(b.menuChoices) && !!b.renderRoot.querySelector('[data-action=edit-menu]'), 3000, 'the menu picker');
    return { page, routes, b };
  }

  it('opens the menu editor in the name route', async () => {
    const { page, routes, b } = await builderPage();
    const link = b.renderRoot.querySelector('[data-action=edit-menu]') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('#/views/menus/main');
    const click = new MouseEvent('click', { bubbles: true, composed: true, cancelable: true, button: 0 });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    await until(() => routes.includes('menus/main'), 2000, 'the menu route');
    await readyEditor(page);
  });

  it('goes through the leave guard when the view has unsaved changes', async () => {
    const { routes, b } = await builderPage();
    b.addWidget('button');
    expect(b.isDirty).toBe(true);
    b.select(['menu']);
    await until(() => !!b.renderRoot.querySelector('[data-action=edit-menu]'), 2000, 'the link');
    (b.renderRoot.querySelector('[data-action=edit-menu]') as HTMLAnchorElement).click();
    await until(() => b.dialog?.kind === 'leave', 2000, 'the question');
    await b.updateComplete;
    dialogButton(b, 'Stay').click();
    await tick(5);
    expect(routes).toEqual([]);
    (b.renderRoot.querySelector('[data-action=edit-menu]') as HTMLAnchorElement).click();
    await until(() => b.dialog?.kind === 'leave', 2000, 'the question again');
    await b.updateComplete;
    dialogButton(b, 'Leave without saving').click();
    await until(() => routes.includes('menus/main'), 2000, 'the menu route');
  });

  it('Page settings: the layout is offered as "Run in layout" with a hint', async () => {
    const menus = fixture();
    const meta = menus.views.add('page-a', 'Page A');
    void meta;
    const { page } = mount(menus, 'page-a/edit');
    await until(() => !!page.builder?.canvasInstance && page.builder.realmViews !== undefined, 4000, 'the builder');
    const b = page.builder as OrViewBuilder;
    b.openPageSettings();
    await b.updateComplete;
    const label = b.renderRoot.querySelector('label[for=ps-layout]');
    expect(label?.textContent).toBe('Run in layout');
    const hint = b.renderRoot.querySelector('[data-hint=run-in-layout]');
    expect(hint?.textContent).toContain('Run opens this page inside the chosen layout');
    expect(b.renderRoot.querySelector('#ps-layout')?.getAttribute('aria-describedby')).toBe('ps-layout-hint');
  });
});

describe('Menus list: labels with [[key]] tokens', () => {
  it('shows the resolved label (the token as its title), read once through the page backend', async () => {
    const menus = new FakeMenus();
    menus.add('main', ITEMS, { label: '[[menu.main]]' });
    menus.add('plain', ITEMS, { label: 'Plain' });
    const { page } = mount(menus, 'menus');
    // The page's backend with the effective texts (the list reads them through it).
    const { backend, server } = makeBackend(page.session as never);
    server.on('GET', /\/view-studio\/localization\/effective(\?locale=[\w-]+)?$/, { body: { requested: 'default', resolved: 'default', locales: ['default'], tokens: { 'menu.main': 'Main menu' } } });
    page.backend = backend;
    await until(() => !!page.shadowRoot?.querySelector('or-menus-list'), 2000, 'the list');
    const list = page.shadowRoot?.querySelector('or-menus-list') as OrMenusList;
    const label = (name: string): HTMLElement | null | undefined => list.shadowRoot?.querySelector(`tr[data-menu="${name}"] [data-col=label]`);
    await until(() => label('main')?.textContent === 'Main menu', 2000, 'the resolved label');
    expect(label('main')?.getAttribute('title')).toBe('[[menu.main]]');
    expect(label('plain')?.textContent).toBe('Plain');
    expect(server.callsTo('GET', /\/localization\/effective/)).toHaveLength(1);
  });
});
