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
 * App start settles (regression test for a renderer that froze on load, together with `host-settle.test.ts`): the
 * stand-alone app element started at `#/run/<name>?debug=1` (sign-in, route parsing, the run page with layout and
 * page, the debug panel), and the views page as the Manager mounts it (hash mode) at `#/views/localization` and the
 * other tabs, over fake backends. Each settles: a bounded number of element updates, nothing more once settled.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EffectiveMenu, RuntimeViewDetail } from '../src/core/types.js';
import type { NavigationBackend, RuntimeBackend } from '../src/runtime/backend.js';
import type { OrViewsPage } from '../src/pages/views-page.js';
import { FakeMenus } from './menu-fakes.js';
import { FakePresentationApi } from './presentation-api-fakes.js';
import { FakePresentation } from './presentation-fakes.js';
import { makeBackend, makeSession, tick, until } from './builder-fakes.js';

const hoisted = vi.hoisted(() => ({ backend: undefined as unknown, signIns: 0 }));

vi.mock('../src/editor/monaco-setup.js', () => {
  throw new Error('Monaco is not loaded in unit tests');
});
// The stand-alone sign-in (a redirect to Keycloak) is replaced by a ready session.
vi.mock('../src/core/session.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/core/session.js')>();
  const { makeSession: session } = await import('./builder-fakes.js');
  return { ...real, createSession: async () => { hoisted.signIns++; await new Promise((r) => setTimeout(r, 2)); return session(); } };
});
// The run page's host takes its backend from the session: the fake one here.
vi.mock('../src/runtime/backend.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/runtime/backend.js')>();
  return { ...real, runtimeBackendFor: (...a: Parameters<typeof real.runtimeBackendFor>) => (a[1] === undefined && hoisted.backend ? hoisted.backend : real.runtimeBackendFor(...a)) };
});

const { VsStandaloneApp } = await import('../src/shell/standalone.js');
const { OrViewHost } = await import('../src/runtime/view-host.js');
const { OrViewRuntime } = await import('../src/runtime/view-runtime-element.js');
const { OrViewsPage: ViewsPage } = await import('../src/pages/views-page.js');
const { parseHash } = await import('../src/shell/routes.js');

type WNode = { Properties: Record<string, unknown>; Widgets?: WNode[] };
const w = (Id: string, Type: string, props: Record<string, unknown> = {}, Widgets?: WNode[]): WNode =>
  ({ Properties: { Id, Type, ...props }, ...(Widgets ? { Widgets } : {}) });
const content = (widgets: WNode[]): Record<string, unknown> => ({
  schemaVersion: 1, UI: { Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' }, Widgets: widgets },
  Data: {}, DataBindings: [], Events: [],
});
const LAYOUT_ID = '00000000-0000-4000-8000-000000000011';
const BASE = { realm: 'master', version: 1, status: 'PUBLISHED', revision: 1, hasPreview: false, createdAt: '', updatedAt: '', parameters: {} };
const VIEWS: Record<string, RuntimeViewDetail> = {
  'app-shell': { ...BASE, id: LAYOUT_ID, name: 'app-shell', displayName: 'App shell', viewType: 'LAYOUT', content: content([
    w('top', 'flex-container', { Direction: 'row' }, [w('loc', 'locale-select'), w('thm', 'theme-select')]),
    w('body', 'flex-container', { Direction: 'row' }, [w('menu', 'menu-nav', { Menu: 'main' }), w('slot', 'view-slot')]),
  ]) } as RuntimeViewDetail,
  machines: { ...BASE, id: '00000000-0000-4000-8000-000000000012', name: 'machines', displayName: '[[title]]', viewType: 'PAGE',
    layoutViewId: LAYOUT_ID, layout: { id: LAYOUT_ID, name: 'app-shell' }, content: content([
      w('table', 'data-table', { Data: [{ name: 'Press', state: 'RUN' }], Columns: [{ field: 'name' }, { field: 'state', state: 'machine-state' }] }),
      w('value', 'value-display', { Value: 'RUN', State: 'machine-state' }),
      w('chart', 'echarts-chart', { Data: [{ t: 1, v: 2 }] }),
      w('text', 'text-input'),
      w('button', 'button'),
    ]) } as RuntimeViewDetail,
};

function runBackend(): RuntimeBackend {
  const nav: NavigationBackend = {
    runtimeView: async (name) => { await tick(2); return JSON.parse(JSON.stringify(VIEWS[name])) as RuntimeViewDetail; },
    effectiveMenu: async () => ({ status: 200, etag: '"m"', menu: { name: 'main', items: [{ id: 'i1', label: '[[title]]', linkType: 'VIEW', destination: 'machines' }] } as EffectiveMenu }),
    listMenus: async () => [],
  };
  const presentation = new FakePresentation();
  presentation.texts = { default: { resolved: 'default', tokens: { title: 'Machines' } }, tr: { resolved: 'tr', tokens: { title: 'Makineler' } } };
  presentation.realmDefault = undefined;
  presentation.states = { items: [{ name: 'machine-state', baseType: 'STRING', rules: [{ op: 'eq', value: 'RUN', label: '[[title]]', style: { tone: 'good' } }, { op: 'default', label: 'other' }] }] };
  return Object.assign(Object.create(makeBackend(makeSession()).backend) as RuntimeBackend, { navigation: nav, presentation });
}

const counts: Record<string, number> = {};
function counted(proto: object, name: string, key: string): void {
  const target = proto as Record<string, (...a: unknown[]) => unknown>;
  const own = target[name]!;
  vi.spyOn(target, name).mockImplementation(function (this: unknown, ...a: unknown[]) {
    counts[key] = (counts[key] ?? 0) + 1;
    return own.apply(this, a);
  });
}

let errors: string[] = [];
beforeEach(() => {
  for (const k of Object.keys(counts)) delete counts[k];
  errors = [];
  hoisted.backend = undefined;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ')); });
  counted(VsStandaloneApp.prototype, 'update', 'app.update');
  counted(OrViewHost.prototype, 'update', 'host.update');
  counted(OrViewRuntime.prototype, 'update', 'runtime.update');
  counted(ViewsPage.prototype, 'update', 'views.update');
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
  localStorage.clear();
  history.replaceState(null, '', '/');
  document.title = '';
});

describe('app start settles', () => {
  for (const query of ['?debug=1', '?debug=1&lang=tr']) {
    it(`the stand-alone app at #/run/machines${query}: signs in, shows the run page, titles it and goes quiet`, async () => {
      hoisted.backend = runBackend();
      localStorage.setItem('view-studio:locale:master', 'tr');
      history.replaceState(null, '', `/view-studio/?realm=master#/run/machines${query}`);
      const app = document.createElement('vs-standalone-app');
      document.body.append(app);
      const host = (): InstanceType<typeof OrViewHost> | null => app.shadowRoot?.querySelector('or-view-host') ?? null;
      await until(() => (host()?.viewHost?.diagnostics().pageMounts ?? 0) === 1, 4000, 'the run page');
      await until(() => document.title === 'Makineler · View Studio', 2000, 'the title');
      await tick(300);
      const settled = { ...counts };
      await tick(300);
      // Quiet once settled, but the debug panel's one second refresh (at most one host update in the window).
      const { 'host.update': hostNow = 0, ...rest } = counts;
      const { 'host.update': hostThen = 0, ...restThen } = settled;
      expect(rest).toEqual(restThen);
      expect(hostNow - hostThen).toBeLessThanOrEqual(1);
      const d = host()!.viewHost!.diagnostics();
      expect({ layoutMounts: d.layoutMounts, pageMounts: d.pageMounts, navigations: d.navigations }).toEqual({ layoutMounts: 1, pageMounts: 1, navigations: 1 });
      expect(host()!.shadowRoot?.querySelector('details.host-debug')).not.toBeNull();
      expect(counts['app.update'] ?? 0).toBeLessThanOrEqual(4);
      expect(counts['host.update'] ?? 0).toBeLessThanOrEqual(6);
      expect(counts['runtime.update'] ?? 0).toBeLessThanOrEqual(14);
      expect(location.hash).toBe(`#/run/machines${query}`);
      expect(errors).toEqual([]);
    }, 15000);
  }

  for (const route of ['localization', '', 'themes', 'states', 'menus']) {
    it(`the views page as the Manager mounts it (hash mode) at #/views${route ? `/${route}` : ''} goes quiet`, async () => {
      history.replaceState(null, '', `/manager/?realm=master#/views${route ? `/${route}` : ''}`);
      const menus = new FakeMenus();
      const fake = new FakePresentationApi();
      const page = document.createElement('or-views-page') as OrViewsPage;
      page.session = makeSession();
      page.api = menus.views.api;
      page.menusApi = menus.api;
      page.presentationApi = fake.api;
      page.backend = makeBackend(page.session).backend;
      const r = parseHash(location.hash);
      page.route = r.kind === 'views' ? r.route : '';
      page.hashRouting = true;
      page.style.height = '100%';
      document.body.append(page);
      await tick(400);
      if (route === 'localization') {
        await until(() => {
          const ed = page.shadowRoot?.querySelector('or-localization-editor');
          return !!ed?.shadowRoot?.textContent?.includes('Merhaba');
        }, 4000, 'the localization editor with its texts');
      }
      await tick(200);
      const settled = { ...counts };
      await tick(400);
      expect(counts).toEqual(settled);
      expect(counts['views.update'] ?? 0).toBeLessThanOrEqual(12);
      expect(location.hash).toBe(`#/views${route ? `/${route}` : ''}`);
      expect(errors).toEqual([]);
    }, 15000);
  }
});
