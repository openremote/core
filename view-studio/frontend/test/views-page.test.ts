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

/** `<or-views-page>` against the in-memory views API: list, search, create, clone, delete with 409, routes. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrViewsPage } from '../src/pages/views-page.js';
import { appBase } from '../src/app-base.js';
import { FakeViews, makeBackend, makeSession, tick, until } from './builder-fakes.js';

vi.mock('../src/editor/monaco-setup.js', () => {
  throw new Error('Monaco is not loaded in unit tests');
});

await import('../src/view-studio.js');
const { layoutTemplate } = await import('../src/pages/views-page.js');
const { checkStructure } = await import('../src/builder/model/structure.js');

function mount(views: FakeViews, writeViews = true): { page: OrViewsPage; routes: string[]; replaced: string[] } {
  const page = document.createElement('or-views-page') as OrViewsPage;
  const routes: string[] = [];
  const replaced: string[] = [];
  page.addEventListener('vs-route', (e) => {
    const { route, replace } = (e as CustomEvent<{ route: string; replace?: boolean }>).detail;
    (replace ? replaced : routes).push(route);
  });
  page.session = makeSession(writeViews);
  page.api = views.api;
  page.backend = makeBackend(page.session).backend;
  document.body.append(page);
  return { page, routes, replaced };
}

const root = (p: OrViewsPage): ShadowRoot => p.shadowRoot as ShadowRoot;
const rows = (p: OrViewsPage): string[] => [...root(p).querySelectorAll('tbody tr')].map((r) => (r.querySelector('td')?.textContent ?? '').trim());
const button = (p: OrViewsPage, selector: string, text: string): HTMLButtonElement => {
  const b = [...root(p).querySelectorAll<HTMLButtonElement>(selector)].find((x) => (x.textContent ?? '').includes(text));
  if (!b) throw new Error(`no ${selector} ${text}`);
  return b;
};
const type = (p: OrViewsPage, selector: string, value: string): void => {
  const input = root(p).querySelector(selector) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input'));
};

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('Views page', () => {
  it('lists the views with their columns and searches', async () => {
    const views = new FakeViews();
    views.add('line-overview', 'Line overview', undefined, 'PUBLISHED');
    views.add('draft-view', 'Draft view');
    const { page } = mount(views);
    await until(() => rows(page).length === 2, 2000, 'the list');
    expect(rows(page)).toEqual(['Line overview', 'Draft view']);
    const first = root(page).querySelector('tbody tr') as HTMLElement;
    expect([...first.querySelectorAll('td')].map((td) => td.textContent?.trim().replace(/\s+/g, ' ')).slice(1, 6)).toEqual(['line-overview', 'Page', 'none', 'Published', '1']);
    expect([...first.querySelectorAll('[data-action]')].map((a) => a.getAttribute('data-action'))).toEqual(['edit', 'run', 'where-used', 'export', 'clone', 'delete']);

    type(page, 'input[type=search]', 'draft');
    await until(() => rows(page).length === 1, 2000, 'the search');
    expect(rows(page)).toEqual(['Draft view']);
  });

  it('a long updatedBy (a service account) is cut with the full name as its title', async () => {
    const views = new FakeViews();
    const long = 'service-account-gateway-client-with-a-very-long-name';
    const v = views.add('line-overview', 'Line overview');
    views.views.get(v.id)!.updatedBy = long;
    const { page } = mount(views);
    await until(() => rows(page).length === 1, 2000, 'the list');
    const by = root(page).querySelector('tbody [data-col="updated-by"]') as HTMLElement;
    expect(by.textContent).toBe(long);
    expect(by.title).toBe(long);
    const { cssRule, stylesText } = await import('./css-rules.js');
    const OrViewsPage = customElements.get('or-views-page') as unknown as { styles: Parameters<typeof stylesText>[0] };
    const rule = cssRule(stylesText(OrViewsPage.styles), '.hint.by');
    expect(rule).toMatchObject({ overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' });
    expect(rule['max-width']).toBeDefined();
  });

  it('read-only users see published views, Run and Where used (no Export or Import)', async () => {
    const views = new FakeViews();
    views.add('line-overview', 'Line overview', undefined, 'PUBLISHED');
    views.add('draft-view', 'Draft view');
    const { page } = mount(views, false);
    await until(() => rows(page).length === 1, 2000, 'the list');
    expect(rows(page)).toEqual(['Line overview']);
    expect([...root(page).querySelectorAll('[data-action]')].map((a) => a.getAttribute('data-action'))).toEqual(['run', 'where-used']);
    expect(root(page).textContent).not.toContain('New view');
    expect(root(page).textContent).toContain('You can run published views.');
  });

  it('creates a view (name checked) and opens it in the builder', async () => {
    const views = new FakeViews();
    views.add('taken', 'Taken');
    const { page, routes } = mount(views);
    await until(() => rows(page).length === 1, 2000, 'the list');
    button(page, '.toolbar button', 'New view').click();
    await page.updateComplete;
    type(page, '#vd-name', 'Bad Name');
    type(page, '#vd-display', 'Machines');
    button(page, 'dialog button', 'Create and open').click();
    await page.updateComplete;
    expect(root(page).querySelector('dialog .error-text')?.textContent).toContain('lower case letters');
    type(page, '#vd-name', 'taken');
    button(page, 'dialog button', 'Create and open').click();
    await until(() => (root(page).querySelector('dialog .error-text')?.textContent ?? '').includes('exists already'), 2000, '409');
    type(page, '#vd-name', 'machines');
    const typeSelect = root(page).querySelector('#vd-type') as HTMLSelectElement;
    typeSelect.value = 'DIALOG';
    typeSelect.dispatchEvent(new Event('change'));
    button(page, 'dialog button', 'Create and open').click();
    await until(() => routes.length === 1, 2000, 'the route');
    const created = [...views.views.values()].find((v) => v.name === 'machines');
    expect(created).toMatchObject({ displayName: 'Machines', viewType: 'DIALOG', status: 'DRAFT' });
    // The address uses the name.
    expect(routes).toEqual(['machines/edit']);
    // The shell sets the route; the page shows the builder.
    page.route = routes[0] as string;
    await page.updateComplete;
    // The builder is a chunk of its own, loaded on the first edit route.
    await until(() => page.builder !== null, 3000, 'the builder chunk');
    expect(page.builder?.view).toBe('machines');
    await until(() => page.builder?.document !== undefined, 3000, 'the view by name');
    expect(page.builder?.meta?.id).toBe(created?.id);
  });

  it('refuses the reserved names menus, run and new', async () => {
    const views = new FakeViews();
    const { page } = mount(views);
    await until(() => !root(page).querySelector('[aria-busy=true]'), 2000, 'the list');
    for (const name of ['menus', 'run', 'new']) {
      page.openNew();
      await page.updateComplete;
      type(page, '#vd-name', name);
      type(page, '#vd-display', 'Reserved');
      button(page, 'dialog button', 'Create and open').click();
      await page.updateComplete;
      expect(root(page).querySelector('dialog .error-text')?.textContent).toContain('reserved');
      page.dialog = undefined;
      await page.updateComplete;
    }
    expect(views.calls.filter((c) => c.startsWith('create'))).toEqual([]);
  });

  it('a new layout starts from the template: a header bound to Location.title, a menu and a view slot', async () => {
    const views = new FakeViews();
    const { page, routes } = mount(views);
    await until(() => !root(page).querySelector('[aria-busy=true]'), 2000, 'the list');
    page.openNew();
    await page.updateComplete;
    type(page, '#vd-name', 'main-layout');
    type(page, '#vd-display', 'Main layout');
    const typeSelect = root(page).querySelector('#vd-type') as HTMLSelectElement;
    typeSelect.value = 'LAYOUT';
    typeSelect.dispatchEvent(new Event('change'));
    button(page, 'dialog button', 'Create and open').click();
    await until(() => routes.length === 1, 2000, 'the route');
    const created = [...views.views.values()].find((v) => v.name === 'main-layout');
    expect(created?.viewType).toBe('LAYOUT');
    const text = JSON.stringify(created?.content);
    expect(text).toContain('"Type":"menu-nav"');
    expect(text.match(/"Type":"view-slot"/g)).toHaveLength(1);
    expect((created?.content as { DataBindings: unknown[] }).DataBindings).toEqual([expect.objectContaining({
      SourceArea: 'Location', SourceId: 'Location', SourceProperty: 'title', TargetArea: 'UI', TargetId: 'title', TargetProperty: 'Value' })]);
  });

  it('the layout template passes the server\'s structural checks as it is sent (no Area or Widgets missing)', () => {
    expect(checkStructure(layoutTemplate(), { realm: 'master', parameterNames: [] })).toEqual([]);
  });

  it('an old edit link with the view id is replaced by the name form (no new history entry)', async () => {
    const views = new FakeViews();
    const v = views.add('edit-me', 'Edit me');
    const { page, routes, replaced } = mount(views);
    page.route = `${v.id}/edit`;
    await until(() => replaced.length === 1, 2000, 'the replace');
    expect(replaced).toEqual(['edit-me/edit']);
    expect(routes).toEqual([]);
    expect(page.route).toBe('edit-me/edit');
  });

  it('hash mode: the id link is replaced in place; history keeps its length', async () => {
    const views = new FakeViews();
    const v = views.add('edit-me', 'Edit me');
    history.replaceState(null, '', `#/views/${v.id}/edit`);
    const length = history.length;
    const page = document.createElement('or-views-page') as OrViewsPage;
    page.session = makeSession();
    page.api = views.api;
    page.backend = makeBackend(page.session).backend;
    page.hashRouting = true;
    page.route = `${v.id}/edit`;
    document.body.append(page);
    await until(() => location.hash === '#/views/edit-me/edit', 2000, 'the name in the URL');
    expect(history.length).toBe(length);
    await until(() => page.builder !== null, 3000, 'the builder');
    expect(page.builder?.view).toBe('edit-me');
  });

  it('run routes never show the view in the page: they send on to the stand-alone page (id resolved to the name)', async () => {
    const views = new FakeViews();
    const v = views.add('line-overview', 'Line overview', undefined, 'PUBLISHED');
    const { page } = mount(views);
    const sent: string[] = [];
    page.redirect = (url) => sent.push(url);
    page.runQuery = { assetId: '7', debug: '1' };
    page.route = `${v.id}/run`;
    await until(() => sent.length === 1, 2000, 'the redirect');
    expect(root(page).querySelector('or-view-runtime, or-view-host')).toBeNull();
    page.route = 'run/line-overview';
    await until(() => sent.length === 2, 2000, 'the second redirect');
    page.runQuery = {};
    page.route = 'line-overview/run';
    await until(() => sent.length === 3, 2000, 'the third redirect');
    const base = new URL('./', appBase()).href;
    expect(sent).toEqual([
      `${base}?realm=master#/run/line-overview?debug=1&assetId=7`,
      `${base}?realm=master#/run/line-overview?debug=1&assetId=7`,
      `${base}?realm=master#/run/line-overview`,
    ]);
    // An unknown id: a message, no redirect.
    page.route = '00000000-0000-4000-8000-0000000000ff/run';
    await until(() => (root(page).querySelector('.notice.error')?.textContent ?? '').includes('was not found'), 2000, 'the message');
    expect(sent).toHaveLength(3);
  });

  it('Run in the list: a link to the stand-alone page in the view\'s named tab; a click opens that tab', async () => {
    const views = new FakeViews();
    views.add('line-overview', 'Line overview', undefined, 'PUBLISHED');
    const { page } = mount(views);
    await until(() => rows(page).length === 1, 2000, 'the list');
    const opened: Array<[string, boolean]> = [];
    page.openRun = (name, debug) => opened.push([name, debug]);
    const run = root(page).querySelector('[data-action=run]') as HTMLAnchorElement;
    expect(run.getAttribute('href')).toBe(`${new URL('./', appBase()).href}?realm=master#/run/line-overview`);
    expect(run.getAttribute('target')).toBe('vs-run-line-overview');
    run.click();
    expect(opened).toEqual([['line-overview', false]]);
    // Edit links use the name.
    expect(root(page).querySelector('[data-action=edit]')?.getAttribute('href')).toBe('#/views/line-overview/edit');
  });

  it('clones a view and deletes one; a 409 shows the views that use it', async () => {
    const views = new FakeViews();
    const source = views.add('base-layout', 'Base layout');
    const { page } = mount(views);
    await until(() => rows(page).length === 1, 2000, 'the list');

    button(page, 'tbody button', 'Clone').click();
    await page.updateComplete;
    expect((root(page).querySelector('#vd-name') as HTMLInputElement).value).toBe('base-layout-copy');
    button(page, 'dialog button', 'Clone').click();
    await until(() => rows(page).length === 2, 2000, 'the clone');
    expect(views.calls).toContain(`clone ${source.id} base-layout-copy`);
    expect(rows(page)).toContain('Base layout (copy)');

    views.deleteConflict = [{ path: 'machine-page', message: 'uses it as layout' }];
    button(page, `tr[data-view="${source.id}"] button`, 'Delete').click();
    await page.updateComplete;
    button(page, 'dialog button', 'Delete').click();
    await until(() => (root(page).querySelector('dialog .notice.error')?.textContent ?? '').includes('machine-page'), 2000, 'the 409');
    expect(root(page).querySelector('dialog .notice.error')?.textContent).toContain('Other views use this view as their layout');
    expect(button(page, 'dialog button', 'Delete').disabled).toBe(true);
    expect(views.views.has(source.id)).toBe(true);
    button(page, 'dialog button', 'Cancel').click();

    views.deleteConflict = undefined;
    button(page, `tr[data-view="${source.id}"] button`, 'Delete').click();
    await page.updateComplete;
    button(page, 'dialog button', 'Delete').click();
    await until(() => rows(page).length === 1, 2000, 'the delete');
    expect(views.views.has(source.id)).toBe(false);
  });

  it('asks before the route closes a builder with unsaved changes', async () => {
    const views = new FakeViews();
    const v = views.add('edit-me', 'Edit me');
    const { page } = mount(views);
    page.route = 'edit-me/edit';
    await page.updateComplete;
    await until(() => page.builder !== null, 3000, 'the builder chunk');
    const builder = page.builder;
    expect(builder).not.toBeNull();
    if (!builder) return;
    await until(() => !!builder.document, 3000, 'the builder');
    expect(await page.confirmRoute('')).toBe(true);
    builder.addWidget('button');
    const answer = page.confirmRoute('');
    await tick(5);
    expect(builder.dialog?.kind).toBe('leave');
    builder.cancelDialog();
    expect(await answer).toBe(false);
    // Staying on the same view does not ask.
    expect(await page.confirmRoute('edit-me/edit')).toBe(true);
    expect(v.name).toBe('edit-me');
  });
});

describe('Views page: display names with [[key]] tokens', () => {
  it('the list and the dialogs show the resolved name (read once); the field keeps the raw token', async () => {
    const views = new FakeViews();
    views.add('line-overview', '[[demo.title]]', undefined, 'PUBLISHED');
    views.add('plain-view', 'Plain view');
    views.add('ghost-view', '[[demo.missing]]');
    const page = document.createElement('or-views-page') as OrViewsPage;
    page.session = makeSession();
    page.api = views.api;
    const { backend, server } = makeBackend(page.session);
    server.on('GET', /\/view-studio\/localization\/effective(\?locale=[\w-]+)?$/, { body: { requested: 'default', resolved: 'default', locales: ['default'], tokens: { 'demo.title': 'Line overview' } } });
    page.backend = backend;
    document.body.append(page);
    await until(() => rows(page).includes('Line overview'), 2000, 'the resolved names');
    // An unknown key shows the key, as at run time.
    expect(rows(page)).toEqual(['Line overview', 'Plain view', 'demo.missing']);
    expect(server.callsTo('GET', /\/localization\/effective/)).toHaveLength(1);
    const edit = root(page).querySelector('tbody tr [data-action=edit]') as HTMLElement;
    expect(edit.getAttribute('aria-label')).toContain('Line overview');

    button(page, '[data-action=clone]', 'Clone').click();
    await page.updateComplete;
    expect(root(page).querySelector('dialog header')?.textContent).toContain('Line overview');
    const field = root(page).querySelector('#vd-display') as HTMLInputElement;
    type(page, '#vd-display', '[[demo.title]]');
    await page.updateComplete;
    expect(field.value).toBe('[[demo.title]]');
    expect(root(page).querySelector('[data-resolved]')?.textContent).toBe('Shows: Line overview');
    expect(field.getAttribute('aria-describedby')).toBe('vd-display-resolved');
    expect(server.callsTo('GET', /\/localization\/effective/)).toHaveLength(1);
  });

  it('reads no texts when no name has a token', async () => {
    const views = new FakeViews();
    views.add('plain-view', 'Plain view');
    const page = document.createElement('or-views-page') as OrViewsPage;
    page.session = makeSession();
    page.api = views.api;
    const { backend, server } = makeBackend(page.session);
    page.backend = backend;
    document.body.append(page);
    await until(() => rows(page).length === 1, 2000, 'the list');
    await tick(10);
    expect(server.callsTo('GET', /\/localization\/effective/)).toEqual([]);
  });
});

describe('Views page: where used, delete protection, export and import', () => {
  function packaging(views: FakeViews) {
    const calls: string[] = [];
    const api = {
      usage: async (kind: string, ref: string) => {
        calls.push(`usage ${kind}:${ref}`);
        return { target: { kind, ref, exists: true }, count: 1, usedBy: [{ kind: 'menu', id: 'm1', name: 'main', displayName: 'Main', role: 'navigation' }] };
      },
      dependencies: async () => ({ root: { kind: 'view', name: 'x' }, items: [], missingCount: 0 }),
      exportPlan: async (body: unknown) => {
        calls.push(`exportPlan ${JSON.stringify(body)}`);
        return { items: [], requires: { builtins: [], assets: [], roles: [] }, problems: [], totalBytes: 0 };
      },
      exportBundle: async () => ({ blob: new Blob(['x']), fileName: 'x.vsbundle.zip' }),
      importPlan: async () => ({ items: [], requires: { builtins: [], assets: [], roles: [] }, problems: [], canImport: true }),
      importBundle: async () => {
        calls.push('importBundle');
        return { items: [{ kind: 'view', name: 'imported', action: 'CREATE' }], requires: { builtins: [], assets: [], roles: [] }, problems: [], canImport: true, imported: true };
      },
      listViews: views.api.listViews,
      listMenus: async () => [],
      assetsByIds: async () => [],
      findAssets: async () => [],
    };
    return { api, calls };
  }

  it('a view in use lists its users; "Delete anyway" asks once more and sends force=true', async () => {
    const views = new FakeViews();
    const target = views.add('base-layout', 'Base layout');
    views.deleteInUse = [{ kind: 'view', id: 'v9', name: 'machine-page', displayName: 'Machine page' }, { kind: 'menu', id: 'm1', name: 'main', displayName: 'Main' }];
    const { page } = mount(views);
    await until(() => rows(page).length === 1, 2000, 'the list');
    button(page, `tr[data-view="${target.id}"] button`, 'Delete').click();
    await page.updateComplete;
    (root(page).querySelector('[data-action=confirm-delete]') as HTMLButtonElement).click();
    await until(() => !!root(page).querySelector('dialog [data-in-use]'), 2000, 'the users');
    expect([...root(page).querySelectorAll('dialog [data-used-by] a')].map((a) => a.getAttribute('href'))).toEqual(['#/views/machine-page/edit', '#/views/menus/main']);
    expect(views.calls.filter((c) => c.startsWith('delete'))).toEqual([`delete ${target.id}`]);
    (root(page).querySelector('[data-action=delete-anyway]') as HTMLButtonElement).click();
    await page.updateComplete;
    expect(root(page).querySelector('[data-force-text]')?.textContent).toContain('Really delete it?');
    (root(page).querySelector('[data-action=confirm-force]') as HTMLButtonElement).click();
    await until(() => rows(page).length === 0, 2000, 'the forced delete');
    expect(views.calls.filter((c) => c.startsWith('delete'))).toEqual([`delete ${target.id}`, `delete ${target.id} force`]);
  });

  it('"Where used" of a row loads the usage lazily; Export… of a row pre-selects it; Import… opens the import dialog', async () => {
    const views = new FakeViews();
    const v = views.add('home', 'Home');
    const { page } = mount(views);
    const fake = packaging(views);
    page.packagingApi = fake.api as unknown as NonNullable<OrViewsPage['packagingApi']>;
    await until(() => rows(page).length === 1, 2000, 'the list');
    (root(page).querySelector(`tr[data-view="${v.id}"] [data-action=where-used]`) as HTMLButtonElement).click();
    await until(() => !!root(page).querySelector('dialog vs-where-used')?.shadowRoot?.querySelector('[data-used-by] a'), 3000, 'the users');
    expect(fake.calls).toContain('usage view:home');
    (root(page).querySelector('dialog vs-where-used') as Element).shadowRoot?.querySelector('a')?.addEventListener('click', (e) => e.preventDefault());
    ((root(page).querySelector('dialog vs-where-used') as Element).shadowRoot?.querySelector('a') as HTMLAnchorElement).click();
    await page.updateComplete;
    expect(page.dialog).toBeUndefined();

    (root(page).querySelector(`tr[data-view="${v.id}"] [data-action=export]`) as HTMLButtonElement).click();
    await until(() => !!root(page).querySelector('vs-export-dialog'), 3000, 'the export dialog');
    await until(() => fake.calls.some((c) => c.startsWith('exportPlan')), 3000, 'the plan');
    expect(fake.calls.find((c) => c.startsWith('exportPlan'))).toContain('"roots":[{"kind":"view","name":"home"}]');
    root(page).querySelector('vs-export-dialog')?.dispatchEvent(new CustomEvent('vs-dialog-closed', { bubbles: true, composed: true }));
    await page.updateComplete;
    expect(root(page).querySelector('vs-export-dialog')).toBeNull();

    (root(page).querySelector('[data-action=import]') as HTMLButtonElement).click();
    await until(() => !!root(page).querySelector('vs-import-dialog'), 3000, 'the import dialog');
    // The import added a view: the list is read again.
    views.add('imported', 'Imported');
    root(page).querySelector('vs-import-dialog')?.dispatchEvent(new CustomEvent('vs-imported', { bubbles: true, composed: true, detail: {} }));
    await until(() => rows(page).length === 2, 2000, 'the reload');
    expect(rows(page)).toContain('Imported');
  });
});
