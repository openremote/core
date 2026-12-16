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
 * The run page settles (regression test for a renderer that froze on load): `<or-view-host>` with a layout that has
 * locale-select, theme-select, menu-nav and view-slot, and a page with a data-table state column, a value-display
 * with a State, a chart, a text input and a button, through the real elements and built-in widgets, over a
 * presentation that answers asynchronously. After the load has settled, the element updates, theme applications,
 * locale switches, address reads and navigations stay within small bounds, for: no `?lang=`, `?lang=tr`, a stored
 * locale, a theme override (stored and forced), and the debug panel. Plus the cycle guard (`cycle-guard.ts`), which
 * stops a feedback loop with one console error instead of keeping the main thread busy.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/core/api.js';
import type { EffectiveMenu, RuntimeViewDetail } from '../src/core/types.js';
import type { NavigationBackend, RuntimeBackend } from '../src/runtime/backend.js';
import { CycleGuard } from '../src/runtime/cycle-guard.js';
import { standaloneLocation, type LocationAdapter } from '../src/runtime/navigation.js';
import { Localizer, Presentation } from '../src/runtime/presentation.js';
import { OrViewHost } from '../src/runtime/view-host.js';
import { OrViewRuntime } from '../src/runtime/view-runtime-element.js';
import { makeBackend, makeSession, tick, until } from './builder-fakes.js';
import { FakePresentation, theme } from './presentation-fakes.js';

if (!customElements.get('or-view-runtime')) customElements.define('or-view-runtime', OrViewRuntime);
if (!customElements.get('or-view-host')) customElements.define('or-view-host', OrViewHost);

type WNode = { Properties: Record<string, unknown>; Widgets?: WNode[] };
const w = (Id: string, Type: string, props: Record<string, unknown> = {}, Widgets?: WNode[]): WNode =>
  ({ Properties: { Id, Type, ...props }, ...(Widgets ? { Widgets } : {}) });
const content = (widgets: WNode[]): Record<string, unknown> => ({
  schemaVersion: 1, UI: { Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' }, Widgets: widgets },
  Data: {}, DataBindings: [], Events: [],
});
const LAYOUT_ID = '00000000-0000-4000-8000-000000000001';
const later = <T>(f: () => Promise<T>): Promise<T> => new Promise((resolve, reject) => setTimeout(() => { f().then(resolve, reject); }, 2));

/** The layout and the page in memory, answering after a timer. */
class Views implements NavigationBackend {
  readonly views = new Map<string, RuntimeViewDetail>();
  constructor() {
    const base = { realm: 'master', version: 1, status: 'PUBLISHED', revision: 1, hasPreview: false, createdAt: '', updatedAt: '', parameters: {} };
    this.views.set('app-shell', { ...base, id: LAYOUT_ID, name: 'app-shell', displayName: 'App shell', viewType: 'LAYOUT', content: content([
      w('top', 'flex-container', { Direction: 'row' }, [w('loc', 'locale-select'), w('thm', 'theme-select')]),
      w('body', 'flex-container', { Direction: 'row' }, [w('menu', 'menu-nav', { Menu: 'main' }), w('slot', 'view-slot')]),
    ]) } as RuntimeViewDetail);
    this.views.set('machines', { ...base, id: '00000000-0000-4000-8000-000000000002', name: 'machines', displayName: '[[title]]', viewType: 'PAGE',
      layoutViewId: LAYOUT_ID, layout: { id: LAYOUT_ID, name: 'app-shell' }, content: content([
        w('table', 'data-table', { Data: [{ name: 'Press', state: 'RUN' }, { name: 'Lathe', state: 'STOP' }],
          Columns: [{ field: 'name', title: '[[title]]' }, { field: 'state', state: 'machine-state' }] }),
        w('value', 'value-display', { Label: '[[title]]', Value: 'RUN', State: 'machine-state' }),
        w('chart', 'echarts-chart', { Data: [{ t: 1, v: 2 }], XField: 't' }),
        w('text', 'text-input'),
        w('button', 'button', { Label: '[[title]]' }),
      ]) } as RuntimeViewDetail);
  }
  runtimeView(name: string): Promise<RuntimeViewDetail> {
    return later(async () => {
      const v = this.views.get(name) ?? [...this.views.values()].find((x) => x.id === name);
      if (!v) throw new ApiError(404, 'NOT_FOUND', `There is no view ${name}`);
      return JSON.parse(JSON.stringify(v)) as RuntimeViewDetail;
    });
  }
  effectiveMenu(): Promise<{ status: number; menu?: EffectiveMenu; etag?: string }> {
    return later(async () => ({ status: 200, etag: '"m1"', menu: { name: 'main', label: 'Main', defaultItemId: 'i1',
      items: [{ id: 'i1', label: '[[title]]', linkType: 'VIEW', destination: 'machines' }] } as EffectiveMenu }));
  }
  async listMenus(): Promise<[]> { return []; }
}

/** Texts default/en/tr, a dark theme, one state definition; every answer after a timer. */
function slowPresentation(): FakePresentation {
  const p = new FakePresentation();
  p.texts = {
    default: { resolved: 'default', tokens: { title: 'Machines' } },
    en: { resolved: 'en', tokens: { title: 'Machines' } },
    tr: { resolved: 'tr', tokens: { title: 'Makineler' } },
  };
  p.locales = ['default', 'en', 'tr'];
  p.realmDefault = undefined;
  p.themes = new Map([['dark', theme('dark', { '--vs-background': '#121212', '--vs-surface': '#1e1e1e', '--vs-text': '#eeeeee' })]]);
  p.states = { items: [{ name: 'machine-state', baseType: 'STRING', rules: [
    { op: 'eq', value: 'RUN', label: '[[title]]', style: { tone: 'good' } }, { op: 'default', label: 'other' }] }] };
  const slow = p as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  for (const k of ['effectiveLocalization', 'localeIds', 'listThemes', 'themeByName', 'themeById', 'defaultTheme', 'stateDefinitions']) {
    const own = slow[k]!.bind(p);
    slow[k] = (...a: unknown[]) => later(() => own(...a));
  }
  return p;
}

function backend(): RuntimeBackend {
  const session = makeSession();
  return Object.assign(Object.create(makeBackend(session).backend) as RuntimeBackend, { navigation: new Views(), presentation: slowPresentation() });
}

const counts: Record<string, number> = {};
const count = (k: string): void => { counts[k] = (counts[k] ?? 0) + 1; };

/** Wraps a prototype method with a counter (restored by `vi.restoreAllMocks`). */
function counted<T extends object>(proto: T, name: string, key: string): void {
  const own = (proto as Record<string, (...a: unknown[]) => unknown>)[name]!;
  vi.spyOn(proto as Record<string, (...a: unknown[]) => unknown>, name).mockImplementation(function (this: unknown, ...a: unknown[]) {
    count(key);
    return own.apply(this, a);
  });
}

/** The stand-alone address, with its reads counted. */
function countedAddress(): LocationAdapter {
  const real = standaloneLocation(window);
  return Object.assign(Object.create(real) as LocationAdapter, {
    read: () => { count('address.read'); return real.read(); },
    reserved: () => { count('address.reserved'); return real.reserved(); },
  });
}

/** Nothing ran since `settled`, but the debug panel's one second refresh (at most one in the window). */
function expectQuiet(settled: Record<string, number>): void {
  const timer = new Set(['host.update', 'address.reserved']);
  const steady = (c: Record<string, number>): Record<string, number> => Object.fromEntries(Object.entries(c).filter(([k]) => !timer.has(k)));
  expect(steady(counts)).toEqual(steady(settled));
  for (const k of timer) expect((counts[k] ?? 0) - (settled[k] ?? 0)).toBeLessThanOrEqual(1);
}

let errors: string[] = [];
beforeEach(() => {
  for (const k of Object.keys(counts)) delete counts[k];
  errors = [];
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ')); });
  counted(OrViewRuntime.prototype, 'update', 'runtime.update');
  counted(OrViewRuntime.prototype, 'applyTheme', 'runtime.applyTheme');
  counted(OrViewHost.prototype, 'update', 'host.update');
  counted(Presentation.prototype, 'setLocale', 'presentation.setLocale');
  counted(Localizer.prototype, 'setLocale', 'localizer.setLocale');
  counted(Presentation.prototype, 'themeChanged', 'presentation.themeChanged');
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
  localStorage.clear();
  history.replaceState(null, '', '/');
});

interface Case { name: string; query: string; stored?: Record<string, string>; override?: boolean; expect: { locale: string; theme: string | null } }

const CASES: Case[] = [
  { name: 'no ?lang=', query: '', expect: { locale: 'en-US', theme: null } },
  { name: '?lang=tr', query: '?lang=tr', expect: { locale: 'tr', theme: null } },
  { name: 'a stored locale', query: '', stored: { 'view-studio:locale:master': 'tr' }, expect: { locale: 'tr', theme: null } },
  { name: 'a stored theme', query: '', stored: { 'view-studio:theme:master': 'dark' }, expect: { locale: 'en-US', theme: 'dark' } },
  { name: 'a forced theme override', query: '', override: true, expect: { locale: 'en-US', theme: 'dark' } },
  { name: 'the debug panel', query: '?debug=1', expect: { locale: 'en-US', theme: null } },
  { name: 'everything at once', query: '?debug=1&lang=tr', stored: { 'view-studio:locale:master': 'en', 'view-studio:theme:master': 'dark' }, override: true,
    expect: { locale: 'tr', theme: 'dark' } },
];

describe('the run page settles after the load (bounded updates)', () => {
  for (const c of CASES) {
    it(`with ${c.name}`, async () => {
      vi.spyOn(navigator, 'language', 'get').mockReturnValue('en-US');
      history.replaceState(null, '', `/view-studio/?realm=master#/run/machines${c.query}`);
      for (const [k, v] of Object.entries(c.stored ?? {})) localStorage.setItem(k, v);
      const el = document.createElement('or-view-host') as OrViewHost;
      el.session = makeSession();
      el.backend = backend();
      el.adapter = countedAddress();
      if (c.override) el.themeOverride = { name: 'dark' };
      const titles: string[] = [];
      el.addEventListener('vs-location', (e) => titles.push(String((e as CustomEvent<{ page?: { displayName?: string } }>).detail.page?.displayName)));
      document.body.append(el);
      await until(() => (el.viewHost?.diagnostics().pageMounts ?? 0) === 1 && el.viewHost?.diagnostics().presentation.states.status === 'ready', 4000, 'the page');
      // Let everything that follows the load (texts, themes, menu, debug refresh) run out.
      await tick(300);
      const settled = { ...counts };
      await tick(300);
      // Quiet once settled. The debug panel refreshes once a second (one host update and one address read each).
      expectQuiet(settled);
      const d = el.viewHost!.diagnostics();

      expect(d.presentation.locale.requested).toBe(c.expect.locale);
      expect(d.presentation.theme.name).toBe(c.expect.theme);
      expect(titles.at(-1)).toBe(c.expect.locale === 'tr' ? 'Makineler' : 'Machines');
      expect({ layoutMounts: d.layoutMounts, pageMounts: d.pageMounts, navigations: d.navigations }).toEqual({ layoutMounts: 1, pageMounts: 1, navigations: 1 });
      // Small bounds: a loop would run these into the hundreds (or never return).
      expect(counts['runtime.update'] ?? 0).toBeLessThanOrEqual(14);
      expect(counts['host.update'] ?? 0).toBeLessThanOrEqual(6);
      expect(counts['runtime.applyTheme'] ?? 0).toBeLessThanOrEqual(4);
      expect(counts['presentation.themeChanged'] ?? 0).toBeLessThanOrEqual(2);
      expect((counts['presentation.setLocale'] ?? 0) + (counts['localizer.setLocale'] ?? 0)).toBeLessThanOrEqual(2);
      expect(counts['address.read'] ?? 0).toBeLessThanOrEqual(6);
      expect(counts['address.reserved'] ?? 0).toBeLessThanOrEqual(20);
      expect(errors).toEqual([]);
    }, 15000);
  }
});

describe('cycle guard', () => {
  it('lets a step repeat up to the limit in one task, then refuses it with one console error; the next task starts again', async () => {
    const guard = new CycleGuard('test owner', 5);
    const results = Array.from({ length: 8 }, () => guard.allow('theme of x'));
    expect(results).toEqual([true, true, true, true, true, false, false, false]);
    expect(guard.allow('another step')).toBe(true);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('test owner: "theme of x" repeated more than 5 times in one task');
    await tick(5);
    expect(guard.allow('theme of x')).toBe(true);
    expect(guard.refused).toBe(3);
  });

  it('is not tripped by test fake timers (it resets on the real timer)', async () => {
    vi.useFakeTimers();
    try {
      const guard = new CycleGuard('test owner', 2);
      expect([guard.allow('a'), guard.allow('a')]).toEqual([true, true]);
      vi.useRealTimers();
      await tick(5);
      expect(guard.allow('a')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops a feedback loop between a host root and an identity-compared override (instead of hanging the tab)', async () => {
    history.replaceState(null, '', '/view-studio/?realm=master#/run/machines');
    const el = document.createElement('or-view-host') as OrViewHost;
    el.session = makeSession();
    el.backend = backend();
    el.adapter = countedAddress();
    document.body.append(el);
    await until(() => (el.viewHost?.diagnostics().pageMounts ?? 0) === 1, 4000, 'the page');
    await tick(100);
    const layout = el.viewHost!.layoutElement as OrViewRuntime;
    // A careless consumer: every theme the layout reports sets a new override object, which applies the theme again.
    layout.addEventListener('vs-theme-changed', () => { layout.themeOverride = { name: 'dark' }; });
    layout.themeOverride = { name: 'dark' };
    await until(() => errors.length > 0, 4000, 'the guard');
    await tick(50);
    // One error per step of the cycle that tripped (the loop ends there), each naming the step.
    expect(errors.length).toBeGreaterThanOrEqual(1);
    expect(errors.length).toBeLessThanOrEqual(4);
    expect(new Set(errors).size).toBe(errors.length);
    for (const e of errors) expect(e).toMatch(/^\[view-studio\] (or-view-runtime|view host|presentation): "[^"]+" repeated more than 200 times in one task; stopped/);
    expect(errors.join('\n')).toMatch(/"(update of app-shell|theme of app-shell|layout theme change|theme change)"/);
    const refusedAt = errors.length;
    await tick(200);
    expect(errors).toHaveLength(refusedAt);
    // The page is still usable: its state is intact and the host answers.
    expect(el.viewHost!.diagnostics().pageMounts).toBe(1);
    expect(el.viewHost!.diagnostics().presentation.theme.name).toBe('dark');
  }, 15000);
});
