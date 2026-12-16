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
 * The builder's packaging parts (docs/packaging.md): the Dependencies tab (the deep list of the saved view,
 * grouped, missing ones highlighted, paths that select nodes, the "saved state" note, reload on save and on demand),
 * rule 25 (`dependency-missing`), "Where used" in the page settings, and display names in two more places: the
 * leave question and the layout picker show `[[key]]` names resolved, and the canvas's `Location.title` follows the
 * preview language.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BuilderPackagingApi, OrViewBuilder } from '../src/builder/view-builder.js';
import type { DependencyAnswer } from '../src/core/types.js';
import { clearParkedBuilders } from '../src/builder/parking.js';
import { ViewInstance } from '../src/runtime/view-instance.js';
import { refOfServerPath } from '../src/builder/model/dependencies.js';
import { FakeViews, makeBackend, makeSession, tick, until } from './builder-fakes.js';

vi.mock('../src/editor/monaco-setup.js', () => {
  throw new Error('Monaco is not loaded in unit tests');
});

await import('../src/view-studio.js');
await import('../src/builder/view-builder.js');

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
  clearParkedBuilders();
});

const CONTENT = {
  schemaVersion: 1,
  UI: { Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' }, Widgets: [
    { Properties: { Id: 'vd-1', Type: 'value-display', Label: 'x' }, Widgets: [] },
  ] },
  Data: { 'nav-1': { SourceType: 'NAVIGATE', Config: { view: 'gone-view' } } }, DataBindings: [], Events: [],
};

const ANSWER: DependencyAnswer = {
  root: { kind: 'view', name: 'machines' },
  items: [
    { kind: 'widget', ref: 'value-display', displayName: 'Value display', builtin: true, missing: false, role: 'widget',
      via: [{ kind: 'view', name: 'machines', paths: ['content.UI.Widgets[0].Properties.Type'] }] },
    { kind: 'widget', ref: 'gone-widget', missing: true, role: 'widget', via: [{ kind: 'view', name: 'machines', paths: ['content.UI.Widgets[0].Properties.Type'] }] },
    { kind: 'library', ref: 'echarts@5.5.0', missing: true, role: 'dependency', via: [{ kind: 'widget', name: 'echarts-chart', paths: ['dependencies[0]'] }] },
    { kind: 'view', ref: 'gone-view', missing: true, role: 'navigation', via: [{ kind: 'view', name: 'machines', paths: ['content.Data.nav-1.Config.view'] }] },
    { kind: 'menu', ref: 'gone-menu', missing: true, role: 'menu', via: [{ kind: 'view', name: 'machines', paths: ['content.UI.Widgets[0].Properties.Label'] }] },
  ],
  missingCount: 4,
};

const TEXTS: Record<string, Record<string, string>> = { default: { greeting: 'Hello' }, tr: { greeting: 'Merhaba' } };

async function openBuilder(options: { packaging?: BuilderPackagingApi; displayName?: string } = {}) {
  const views = new FakeViews();
  views.add('machines', options.displayName ?? 'Machines', CONTENT);
  const layout = views.add('main-layout', '[[greeting]] frame');
  views.views.get(layout.id)!.viewType = 'LAYOUT';
  const session = makeSession();
  const { backend, server } = makeBackend(session);
  server
    .on('GET', /\/view-studio\/localization\/effective(\?locale=([\w-]+))?$/, (_req, m) => {
      const locale = m[2] ?? 'default';
      return { body: { requested: locale, resolved: locale, locales: ['default', 'tr'], tokens: { ...TEXTS['default'], ...TEXTS[locale] } } };
    })
    .on('GET', /\/view-studio\/themes$/, { body: [] })
    .on('GET', /\/view-studio\/states\?full=true$/, { body: { items: [] } });
  const b = document.createElement('or-view-builder') as OrViewBuilder;
  b.session = session;
  b.api = views.api;
  b.backend = backend;
  if (options.packaging) b.packagingApi = options.packaging;
  b.view = 'machines';
  document.body.append(b);
  await until(() => !!b.canvasInstance, 4000, 'the canvas');
  await settle(b);
  return { b, views, layoutId: layout.id };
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

function fakePackaging(answer: DependencyAnswer = ANSWER) {
  const dependencies = vi.fn(async (_kind: string, _ref: string, _deep?: boolean) => structuredClone(answer));
  const usage = vi.fn(async (kind: string, ref: string) => ({ target: { kind, ref, exists: true }, count: 1,
    usedBy: [{ kind: 'menu', id: 'm1', name: 'main', displayName: 'Main', role: 'navigation' }] }));
  return { api: { dependencies, usage } as unknown as BuilderPackagingApi, dependencies, usage };
}

describe('server paths', () => {
  it('map to the node or data source of the document', () => {
    expect(refOfServerPath(CONTENT, 'content.UI.Widgets[0].Properties.Label')).toEqual({ widgetId: 'vd-1' });
    expect(refOfServerPath(CONTENT, 'content.UI.Properties.Type')).toEqual({ widgetId: 'view-root' });
    expect(refOfServerPath(CONTENT, 'content.UI.Widgets[7].Properties.Type')).toEqual({ widgetId: 'view-root' });
    expect(refOfServerPath(CONTENT, 'content.Data.nav-1.Config.view')).toEqual({ dataKey: 'nav-1' });
    expect(refOfServerPath(CONTENT, 'themeId')).toEqual({});
  });
});

describe('builder: Dependencies tab and rule 25', () => {
  it('reads the deep list after the load; rule 25 warns about what the other rules cannot see', async () => {
    const fake = fakePackaging();
    const { b } = await openBuilder({ packaging: fake.api });
    await until(() => b.deps.status === 'ready', 2000, 'the dependencies');
    expect(fake.dependencies).toHaveBeenCalledWith('view', 'machines', true);
    const r25 = b.problems.filter((p) => p.rule === 'dependency-missing');
    // The missing widget is a direct reference of the document: widget-type-unknown covers it, rule 25 does not repeat it.
    expect(r25.map((p) => p.message.split(' does not')[0])).toEqual(['Library "echarts@5.5.0"', 'View "gone-view"', 'Menu "gone-menu"']);
    expect(r25.every((p) => p.severity === 'warning' && p.number === 25)).toBe(true);
    expect(r25.find((p) => p.message.startsWith('Menu'))).toMatchObject({ widgetId: 'vd-1', path: 'content.UI.Widgets[0].Properties.Label' });
    expect(r25.find((p) => p.message.startsWith('View'))).toMatchObject({ dataKey: 'nav-1' });
    expect(r25[0]?.message).toContain('widget "echarts-chart"');
  });

  it('shows the list by kind, missing ones marked; a path into the view selects its node; says when it is the saved state', async () => {
    const fake = fakePackaging();
    const { b } = await openBuilder({ packaging: fake.api });
    await until(() => b.deps.status === 'ready', 2000, 'the dependencies');
    expect(q(b, '#rt-dependencies').textContent).toContain('4');
    q(b, '#rt-dependencies').click();
    await settle(b);
    expect(b.rightTab).toBe('dependencies');
    expect([...b.renderRoot.querySelectorAll('[data-deps] [data-group]')].map((g) => g.getAttribute('data-group'))).toEqual(['view', 'menu', 'widget', 'library']);
    expect(q(b, '[data-dep="menu:gone-menu"]').classList.contains('missing')).toBe(true);
    expect(q(b, '[data-dep="widget:value-display"]').classList.contains('missing')).toBe(false);
    expect(q(b, '[data-dep="widget:value-display"]').textContent).toContain('Built-in');
    expect(q(b, '[data-dep="library:echarts@5.5.0"] [data-via]').textContent).toContain('echarts-chart');
    expect(q(b, '[data-deps-summary]').textContent).toContain('5 objects, 4 missing');
    expect(b.renderRoot.querySelector('[data-deps-unsaved]')).toBeNull();
    q(b, '[data-dep="menu:gone-menu"] [data-path]').click();
    await settle(b);
    expect(b.selection).toEqual(['vd-1']);

    b.rightTab = 'dependencies';
    b.setProperty('vd-1', 'Label', 'changed');
    await settle(b);
    expect(b.isDirty).toBe(true);
    expect(q(b, '[data-deps-unsaved]').textContent).toContain('saved view');
    expect(await b.save()).toBe(true);
    await until(() => fake.dependencies.mock.calls.length === 2, 2000, 'the reload after save');
    await settle(b);
    expect(b.renderRoot.querySelector('[data-deps-unsaved]')).toBeNull();
    q(b, '[data-action=reload-deps]').click();
    await until(() => fake.dependencies.mock.calls.length === 3, 2000, 'the reload');
  });

  it('a failed read is shown and rule 25 is silent; without a client the tab says so and nothing is requested', async () => {
    const fake = fakePackaging();
    fake.dependencies.mockRejectedValueOnce(new Error('boom'));
    const { b } = await openBuilder({ packaging: fake.api });
    await until(() => b.deps.status === 'error', 2000, 'the error');
    b.rightTab = 'dependencies';
    await settle(b);
    expect(q(b, '[data-deps-error]').textContent).toContain('boom');
    expect(b.problems.some((p) => p.rule === 'dependency-missing')).toBe(false);

    document.body.replaceChildren();
    const { b: plain } = await openBuilder();
    expect(plain.deps.status).toBe('unavailable');
    plain.rightTab = 'dependencies';
    await settle(plain);
    expect(q(plain, '[data-deps]').textContent).toContain('not available');
  });

  it('page settings show "Where used" of the view', async () => {
    const fake = fakePackaging();
    const { b } = await openBuilder({ packaging: fake.api });
    q(b, '[data-action=page-settings]').click();
    await settle(b);
    const wu = q(b, 'dialog vs-where-used') as HTMLElement & { updateComplete: Promise<unknown> };
    expect(wu.getAttribute('kind')).toBe('view');
    expect(wu.getAttribute('ref')).toBe('machines');
    await wu.updateComplete;
    (wu.shadowRoot?.querySelector('[data-action=where-used]') as HTMLButtonElement).click();
    await until(() => !!wu.shadowRoot?.querySelector('[data-used-by] a'), 2000, 'the users');
    expect(fake.usage).toHaveBeenCalledWith('view', 'machines');
    expect(wu.shadowRoot?.querySelector('[data-used-by] a')?.getAttribute('href')).toBe('#/views/menus/main');
  });
});

describe('builder: display names with [[key]] in the page settings and the canvas', () => {
  it('the leave question and the layout picker of the page settings show the names resolved', async () => {
    const { b } = await openBuilder({ displayName: '[[greeting]] page' });
    await until(() => b.displayText('[[greeting]]') === 'Hello', 2000, 'the texts');
    b.setProperty('vd-1', 'Label', 'changed');
    await settle(b);
    const answer = b.confirmLeave();
    await settle(b);
    const text = q(b, 'dialog').textContent ?? '';
    expect(text).toContain('Hello page');
    expect(text).not.toContain('[[greeting]]');
    b.cancelDialog();
    expect(await answer).toBe(false);
    await settle(b);
    q(b, '[data-action=page-settings]').click();
    await until(() => !!b.renderRoot.querySelector('#ps-layout option + option'), 2000, 'the layouts');
    const options = [...q<HTMLSelectElement>(b, '#ps-layout').options].map((o) => o.textContent ?? '');
    expect(options.some((o) => o.startsWith('Hello frame (main-layout)'))).toBe(true);
    expect(options.some((o) => o.includes('[[greeting]]'))).toBe(false);
  });

  it('the canvas Location.title is the display name resolved in the preview language', async () => {
    const spy = vi.spyOn(ViewInstance.prototype, 'setLocation');
    const { b } = await openBuilder({ displayName: '[[greeting]] page' });
    await until(() => spy.mock.calls.some(([l]) => l.title === 'Hello page'), 2000, 'the resolved title');
    expect(spy.mock.calls.every(([l]) => !l.title.includes('[['))).toBe(true);
    await b.setPreviewLocale('tr');
    await settle(b);
    expect(spy.mock.calls.at(-1)?.[0]).toEqual({ view: 'machines', params: {}, title: 'Merhaba page' });
  });
});
