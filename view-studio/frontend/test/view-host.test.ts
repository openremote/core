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
 * The view host (docs/navigation.md): layout kept across navigations, latest navigation wins, history, Back
 * and Forward, parameter-only changes, a layout opened directly, page errors in the slot, NAVIGATE, release on
 * destroy. Real `<or-view-runtime>` elements with the shipped built-in widgets (view-slot and menu-nav included);
 * the views and menus come from an in-memory `NavigationBackend`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, abortError } from '../src/core/api.js';
import type { EffectiveMenu, MenuSummary, RuntimeViewDetail } from '../src/core/types.js';
import type { NavigationBackend, RuntimeBackend } from '../src/runtime/backend.js';
import {
  MemoryLocation, isAllowedUrl, locationKey, sampleMenu, standInNavigation, standaloneLocation,
} from '../src/runtime/navigation.js';
import { ViewHost } from '../src/runtime/view-host.js';
import type { OrViewRuntime } from '../src/runtime/view-runtime-element.js';
import { makeBackend, makeSession, tick, until } from './builder-fakes.js';
import { deferred, type Deferred } from './runtime-fakes.js';
import { Presentation } from '../src/runtime/presentation.js';
import { appliedTokens } from '../src/core/theme-tokens.js';
import { FakePresentation, MemoryStorage } from './presentation-fakes.js';

type WNode = { Properties: Record<string, unknown>; Widgets?: WNode[] };
const w = (Id: string, Type: string, props: Record<string, unknown> = {}, Widgets?: WNode[]): WNode =>
  ({ Properties: { Id, Type, ...props }, ...(Widgets ? { Widgets } : {}) });
const content = (widgets: WNode[], extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  schemaVersion: 1,
  UI: { Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' }, Widgets: widgets },
  Data: {}, DataBindings: [], Events: [], ...extra,
});
const bind = (Id: string, SourceArea: string, SourceId: string, SourceProperty: string, TargetArea: string, TargetId: string,
  TargetProperty: string): Record<string, unknown> =>
  ({ Id, SourceArea, SourceId, SourceProperty, SourceBaseType: 'ANY', TargetArea, TargetId, TargetProperty, TargetBaseType: 'ANY' });
const link = (Id: string, TriggerId: string, HandlerId: string): Record<string, unknown> =>
  ({ Id, TriggerArea: 'UI', TriggerId, TriggerEvent: 'Clicked', HandlerArea: 'Data', HandlerId, HandlerService: 'Execute' });

let serial = 0;
function view(name: string, viewType: 'PAGE' | 'LAYOUT', c: Record<string, unknown>, extra: Partial<RuntimeViewDetail> = {}): RuntimeViewDetail {
  return {
    id: `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`, realm: 'master', name, displayName: name.toUpperCase(),
    viewType, version: 1, status: 'PUBLISHED', revision: 1, hasPreview: false, createdAt: '', updatedAt: '', parameters: {},
    content: c, ...extra,
  } as RuntimeViewDetail;
}

/** Views and menus in memory; `hold(name)` keeps the next read of a view open until released. */
class FakeNavigation implements NavigationBackend {
  readonly views = new Map<string, RuntimeViewDetail>();
  readonly menus = new Map<string, EffectiveMenu>();
  readonly calls: string[] = [];
  readonly failing = new Set<string>();
  private readonly holds = new Map<string, Deferred<void>>();

  add(v: RuntimeViewDetail): RuntimeViewDetail {
    this.views.set(v.name, v);
    return v;
  }

  hold(name: string): Deferred<void> {
    const d = deferred<void>();
    this.holds.set(name, d);
    return d;
  }

  async runtimeView(nameOrId: string, signal?: AbortSignal): Promise<RuntimeViewDetail> {
    this.calls.push(nameOrId);
    const held = this.holds.get(nameOrId);
    if (held) {
      this.holds.delete(nameOrId);
      await new Promise<void>((resolve, reject) => {
        signal?.addEventListener('abort', () => reject(abortError()), { once: true });
        void held.promise.then(resolve);
      });
    }
    if (signal?.aborted) throw abortError();
    if (this.failing.has(nameOrId)) throw new ApiError(500, 'INTERNAL', `The server failed on ${nameOrId}`);
    const v = this.views.get(nameOrId) ?? [...this.views.values()].find((x) => x.id === nameOrId);
    if (!v) throw new ApiError(404, 'NOT_FOUND', `There is no view ${nameOrId}`);
    const layout = v.layoutViewId ? [...this.views.values()].find((x) => x.id === v.layoutViewId) : undefined;
    return JSON.parse(JSON.stringify({ ...v, ...(layout ? { layout: { id: layout.id, name: layout.name } } : {}) })) as RuntimeViewDetail;
  }

  async effectiveMenu(name: string): Promise<{ status: number; menu?: EffectiveMenu; etag?: string }> {
    const m = this.menus.get(name);
    if (!m) throw new ApiError(404, 'NOT_FOUND', `There is no menu ${name}`);
    return { status: 200, menu: JSON.parse(JSON.stringify(m)) as EffectiveMenu, etag: '"1"' };
  }

  async listMenus(): Promise<MenuSummary[]> {
    return [...this.menus.values()].map((m) => ({ id: m.name, name: m.name }));
  }
}

const MENU: EffectiveMenu = {
  name: 'main-menu', label: 'Main', defaultItemId: 'i2',
  items: [
    { id: 'i1', label: 'One', linkType: 'VIEW', destination: 'p1' },
    { id: 'i2', label: 'Machine', linkType: 'VIEW', destination: 'p2', params: { assetId: 'a9' } },
  ],
};

interface Fixture {
  nav: FakeNavigation;
  backend: RuntimeBackend;
  container: HTMLElement;
  layout: RuntimeViewDetail;
}

function fixture(): Fixture {
  const session = makeSession();
  const base = makeBackend(session).backend;
  const nav = new FakeNavigation();
  const backend = Object.assign(Object.create(base) as RuntimeBackend, { navigation: nav });
  const layout = nav.add(view('main', 'LAYOUT', content([
    w('title', 'value-display'),
    w('body', 'flex-container', { Direction: 'row' }, [w('menu', 'menu-nav', { Menu: 'main-menu' }), w('slot', 'view-slot')]),
  ], { DataBindings: [bind('b-1', 'Location', 'Location', 'title', 'UI', 'title', 'Value')] })));
  const page = (name: string, extra: Partial<RuntimeViewDetail> = {}, c = content([w('label', 'value-display', { Label: name })])): RuntimeViewDetail =>
    nav.add(view(name, 'PAGE', c, { layoutViewId: layout.id, ...extra }));
  page('p1', {}, content([w('label', 'value-display', { Label: 'p1' }), w('go', 'button'), w('web', 'button'), w('bad', 'button'), w('back', 'button')], {
    Data: {
      Go: { Id: 'ds-1', SourceType: 'NAVIGATE', Config: { view: 'p2' } },
      Web: { Id: 'ds-2', SourceType: 'NAVIGATE', Config: { url: 'https://example.org/help', newTab: true } },
      Bad: { Id: 'ds-3', SourceType: 'NAVIGATE', Config: { url: 'javascript:alert(1)' } },
      Back: { Id: 'ds-4', SourceType: 'NAVIGATE', Config: { back: true } },
    },
    DataBindings: [bind('b-1', 'View', 'view-root', 'machine', 'Data', 'Go', 'Parameters.assetId')],
    Events: [link('e-1', 'go', 'Go'), link('e-2', 'web', 'Web'), link('e-3', 'bad', 'Bad'), link('e-4', 'back', 'Back')],
  }));
  nav.views.get('p1')!.parameters = { machine: { baseType: 'STRING' } };
  page('p2', { parameters: { assetId: { baseType: 'STRING' } } });
  page('p3');
  page('alone', { layoutViewId: undefined });
  nav.menus.set('main-menu', MENU);
  const container = document.createElement('div');
  document.body.append(container);
  return { nav, backend, container, layout };
}

function makeHost(f: Fixture, adapter: MemoryLocation | ReturnType<typeof standaloneLocation>, win?: Window): ViewHost {
  const host = new ViewHost({ container: f.container, session: makeSession(), backend: f.backend, adapter, ...(win ? { win } : {}) });
  hosts.push(host);
  return host;
}

const hosts: ViewHost[] = [];
const pageView = (h: ViewHost): string => ((h.pageElement as OrViewRuntime | undefined)?.view ?? '');
const slotOf = (h: ViewHost): HTMLElement | undefined => h.layoutElement?.viewInstance?.nodes().find((n) => n.type === 'view-slot')?.element;
const instanceOf = (h: ViewHost): NonNullable<OrViewRuntime['viewInstance']> => {
  const inst = (h.pageElement as OrViewRuntime | undefined)?.viewInstance;
  if (!inst) throw new Error('no page instance');
  return inst;
};

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  for (const h of hosts.splice(0)) h.destroy();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('view host: layout and pages', () => {
  it('keeps the layout (same object, one mount) over three navigations; the page sits in the slot; one history entry each', async () => {
    const f = fixture();
    const mem = new MemoryLocation({ view: 'p1', params: {} });
    const h = makeHost(f, mem);
    h.start();
    await until(() => h.diagnostics().pageMounts === 1, 4000, 'the first page');
    const layoutEl = h.layoutElement;
    const layoutInstance = layoutEl?.viewInstance;
    const id = h.diagnostics().layoutInstanceId;
    expect(id).toMatch(/^layout-\d+$/);
    expect(mem.entries).toHaveLength(1);

    expect(await h.navigation.navigate('p2', { assetId: 'a1' })).toBe(true);
    expect(await h.navigation.navigate('p3')).toBe(true);
    expect(await h.navigation.navigate('p1')).toBe(true);

    const d = h.diagnostics();
    expect(h.layoutElement).toBe(layoutEl);
    expect(h.layoutElement?.viewInstance).toBe(layoutInstance);
    expect(d.layoutInstanceId).toBe(id);
    expect(d.layoutMounts).toBe(1);
    expect(d.pageMounts).toBe(4);
    expect(pageView(h)).toBe('p1');
    expect(slotOf(h)?.contains(h.pageElement as Node)).toBe(true);
    // Exactly one page element at a time.
    expect(f.container.querySelectorAll('or-view-runtime').length + (slotOf(h)?.querySelectorAll('or-view-runtime').length ?? 0)).toBe(2);
    expect(mem.entries.map((e) => e.view)).toEqual(['p1', 'p2', 'p3', 'p1']);
    expect(mem.entries[1]).toEqual({ view: 'p2', params: { assetId: 'a1' } });
    // The layout's header shows the page title through Location.title.
    expect(layoutInstance?.valueOf('UI', 'title', 'Value')).toBe('P1');
    expect(layoutInstance?.valueOf('Location', 'Location', 'view')).toBe('p1');
  });

  it('latest navigation wins: a cancelled navigation never mounts and writes no history', async () => {
    const f = fixture();
    const mem = new MemoryLocation({ view: 'p1', params: {} });
    const h = makeHost(f, mem);
    h.start();
    await until(() => h.diagnostics().pageMounts === 1, 4000, 'the first page');
    const appended: string[] = [];
    const seen = new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) if (n instanceof HTMLElement && n.localName === 'or-view-runtime') appended.push((n as OrViewRuntime).view);
    });
    seen.observe(f.container, { childList: true, subtree: true });
    const slow = f.nav.hold('p2');
    const first = h.navigation.navigate('p2', { assetId: 'x' });
    const second = h.navigation.navigate('p3');
    expect(await second).toBe(true);
    expect(await first).toBe(false);
    slow.resolve();
    await tick(20);
    seen.disconnect();
    expect(appended).not.toContain('p2');
    expect(pageView(h)).toBe('p3');
    expect(h.diagnostics()).toMatchObject({ cancelled: 1, pageMounts: 2, layoutMounts: 1 });
    expect(mem.entries.map((e) => e.view)).toEqual(['p1', 'p3']);
  });

  it('Back and Forward show the entry\'s page; the layout stays; no new entries', async () => {
    const f = fixture();
    const mem = new MemoryLocation({ view: 'p1', params: {} });
    const h = makeHost(f, mem);
    h.start();
    await until(() => h.diagnostics().pageMounts === 1, 4000, 'the first page');
    const layoutEl = h.layoutElement;
    await h.navigation.navigate('p2', { assetId: 'a1' });
    await h.navigation.navigate('p3');
    mem.go(-1);
    await until(() => pageView(h) === 'p2', 4000, 'Back to p2');
    expect(instanceOf(h).parameters['assetId']).toBe('a1');
    mem.go(-1);
    await until(() => pageView(h) === 'p1', 4000, 'Back to p1');
    mem.go(1);
    await until(() => pageView(h) === 'p2', 4000, 'Forward to p2');
    expect(mem.entries.map((e) => e.view)).toEqual(['p1', 'p2', 'p3']);
    expect(mem.index).toBe(1);
    expect(h.layoutElement).toBe(layoutEl);
    expect(h.diagnostics().layoutMounts).toBe(1);
  });

  it('the stand-alone hash adapter: pushState per navigation, popstate follows, an id link is replaced by the name', async () => {
    const f = fixture();
    const p3 = f.nav.views.get('p3')!;
    history.replaceState(null, '', `#/run/${p3.id}?debug=1`);
    const h = makeHost(f, standaloneLocation(window));
    h.start();
    await until(() => pageView(h) === 'p3', 4000, 'the page by id');
    // Replaced, not pushed; the reserved debug flag is kept.
    expect(location.hash).toBe('#/run/p3?debug=1');
    const length = history.length;
    await h.navigation.navigate('p2', { assetId: 'a 1' });
    expect(location.hash).toBe('#/run/p2?assetId=a+1&debug=1');
    expect(history.length).toBe(length + 1);
    await h.navigation.navigate('p2', { assetId: 'a 1' });
    expect(history.length).toBe(length + 1);
    history.replaceState(null, '', '#/run/p1?debug=1');
    window.dispatchEvent(new PopStateEvent('popstate'));
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await until(() => pageView(h) === 'p1', 4000, 'p1 after popstate');
    await tick(10);
    // popstate and hashchange of one step: one navigation.
    expect(f.nav.calls.filter((c) => c === 'p1')).toHaveLength(1);
    expect(history.length).toBe(length + 1);
  });

  it('a parameter-only change updates the page in place (no remount)', async () => {
    const f = fixture();
    const mem = new MemoryLocation({ view: 'p2', params: { assetId: 'a1' } });
    const h = makeHost(f, mem);
    h.start();
    await until(() => h.diagnostics().pageMounts === 1, 4000, 'the page');
    const el = h.pageElement;
    const inst = instanceOf(h);
    expect(await h.navigation.navigate('p2', { assetId: 'a2' })).toBe(true);
    expect(h.pageElement).toBe(el);
    expect(instanceOf(h)).toBe(inst);
    expect(inst.parameters['assetId']).toBe('a2');
    expect(h.diagnostics()).toMatchObject({ pageMounts: 1, parameterUpdates: 1 });
    expect(mem.entries).toEqual([{ view: 'p2', params: { assetId: 'a1' } }, { view: 'p2', params: { assetId: 'a2' } }]);
    // The same location again: nothing at all.
    expect(await h.navigation.navigate('p2', { assetId: 'a2' })).toBe(true);
    expect(mem.entries).toHaveLength(2);
    expect(h.diagnostics().parameterUpdates).toBe(1);
    // Back: the parameters of the entry, still without a remount.
    mem.go(-1);
    await until(() => inst.parameters['assetId'] === 'a1', 3000, 'a1 again');
    expect(h.pageElement).toBe(el);
  });

  it('a parameter-only change raises the view event ParametersChanged once, after the values are applied', async () => {
    const f = fixture();
    f.nav.add(view('p4', 'PAGE', content([w('label', 'value-display')], {
      Data: { Q: { Id: 'ds-1', SourceType: 'ASSET_QUERY', Config: { limit: 5 } } },
      DataBindings: [bind('b-1', 'View', 'view-root', 'assetId', 'Data', 'Q', 'Parameters.parentId')],
      Events: [{ Id: 'e-1', TriggerArea: 'View', TriggerId: 'view-root', TriggerEvent: 'ParametersChanged', HandlerArea: 'Data', HandlerId: 'Q', HandlerService: 'Execute' }],
    }), { layoutViewId: f.layout.id, parameters: { assetId: { baseType: 'STRING' } } }));
    const mem = new MemoryLocation({ view: 'p4', params: { assetId: 'a1' } });
    const h = makeHost(f, mem);
    h.start();
    await until(() => h.diagnostics().pageMounts === 1, 4000, 'the page');
    const inst = instanceOf(h);
    await inst.whenIdle();
    // Not on the load: the source has no AutoLoad and nothing else runs it.
    expect(inst.valueOf('Data', 'Q', 'loadedAt') ?? null).toBeNull();
    const seen: Array<[string, unknown]> = [];
    const trigger = inst.trigger.bind(inst);
    inst.trigger = (area, id, event, payload): void => { if (area === 'View') seen.push([`${area}.${event}`, payload]); trigger(area, id, event, payload); };
    expect(await h.navigation.navigate('p4', { assetId: 'a2' })).toBe(true);
    expect(seen).toEqual([['View.ParametersChanged', { view: 'p4', parameters: { assetId: 'a2' }, changed: ['assetId'] }]]);
    await until(() => typeof inst.valueOf('Data', 'Q', 'loadedAt') === 'number', 3000, 'the query ran');
    expect(h.diagnostics()).toMatchObject({ pageMounts: 1, parameterUpdates: 1 });
    // The same location again, and the element's own parameters echo: no second event.
    expect(await h.navigation.navigate('p4', { assetId: 'a2' })).toBe(true);
    await inst.whenIdle();
    expect(seen).toHaveLength(1);
    // Back: one more event with the old value.
    mem.go(-1);
    await until(() => seen.length === 2, 3000, 'the event after Back');
    expect(seen[1]).toEqual(['View.ParametersChanged', { view: 'p4', parameters: { assetId: 'a1' }, changed: ['assetId'] }]);
  });

  it('a page without layout is shown alone; another layout or none replaces the layout', async () => {
    const f = fixture();
    const mem = new MemoryLocation({ view: 'p1', params: {} });
    const h = makeHost(f, mem);
    h.start();
    await until(() => h.diagnostics().pageMounts === 1, 4000, 'p1');
    await h.navigation.navigate('alone');
    expect(h.layoutElement).toBeUndefined();
    expect(h.pageElement?.parentElement).toBe(f.container);
    await h.navigation.navigate('p1');
    expect(h.layoutElement).toBeDefined();
    expect(h.diagnostics().layoutMounts).toBe(2);
  });
});

describe('view host: a layout opened directly', () => {
  it('shows the slot\'s DefaultView', async () => {
    const f = fixture();
    f.nav.add(view('framed', 'LAYOUT', content([w('slot', 'view-slot', { DefaultView: 'p3' })])));
    const mem = new MemoryLocation({ view: 'framed', params: {} });
    const h = makeHost(f, mem);
    h.start();
    await until(() => pageView(h) === 'p3', 4000, 'the default view');
    expect(slotOf(h)?.contains(h.pageElement as Node)).toBe(true);
    expect(mem.entries).toEqual([{ view: 'framed', params: {} }]);
  });

  it('else goes to the default item of its menu, replacing the history entry', async () => {
    const f = fixture();
    const mem = new MemoryLocation({ view: 'main', params: {} });
    const h = makeHost(f, mem);
    h.start();
    await until(() => pageView(h) === 'p2', 4000, 'the menu default');
    expect(mem.entries).toEqual([{ view: 'p2', params: { assetId: 'a9' } }]);
    expect(instanceOf(h).parameters['assetId']).toBe('a9');
    expect(h.diagnostics().layoutMounts).toBe(1);
    // The menu widget marks the active item.
    await until(() => !!h.layoutElement?.viewInstance?.elementOf('menu')?.shadowRoot?.querySelector('[aria-current=page]'), 3000, 'the active item');
    expect(h.layoutElement?.viewInstance?.elementOf('menu')?.shadowRoot?.querySelector('[aria-current=page]')?.textContent).toContain('Machine');
  });

  it('menu-nav marks the item whose view and params match; the most specific one wins', async () => {
    const f = fixture();
    f.nav.menus.set('main-menu', {
      name: 'main-menu', label: 'Main',
      items: [
        { id: 'all', label: 'All machines', linkType: 'VIEW', destination: 'p2' },
        { id: 'm1', label: 'Machine 1', linkType: 'VIEW', destination: 'p2', params: { assetId: 'a1' } },
        { id: 'g', label: 'More', linkType: 'MENU', items: [
          { id: 'm2', label: 'Machine 2', linkType: 'VIEW', destination: 'p2', params: { assetId: 'a2' } },
          { id: 'm2t', label: 'Machine 2 trend', linkType: 'VIEW', destination: 'p2', params: { assetId: 'a2', tab: 'trend' } },
          { id: 'n', label: 'Numbered', linkType: 'VIEW', destination: 'p2', params: { assetId: 7 } },
          { id: 'e', label: 'Empty param', linkType: 'VIEW', destination: 'p3', params: { assetId: '' } },
        ] },
      ],
    });
    const mem = new MemoryLocation({ view: 'p2', params: {} });
    const h = makeHost(f, mem);
    h.start();
    await until(() => h.diagnostics().pageMounts === 1, 4000, 'the page');
    const current = (): string | null | undefined => h.layoutElement?.viewInstance?.elementOf('menu')?.shadowRoot
      ?.querySelector('[aria-current=page]')?.getAttribute('data-item-id');
    const expectActive = async (id: string | null, what: string): Promise<void> => {
      await until(() => (current() ?? null) === id, 3000, what);
      expect(h.layoutElement?.viewInstance?.elementOf('menu')?.shadowRoot?.querySelectorAll('[aria-current=page]').length).toBe(id ? 1 : 0);
    };
    await expectActive('all', 'no params: the item without params');
    await h.navigation.navigate('p2', { assetId: 'a1' });
    await expectActive('m1', 'a1');
    await h.navigation.navigate('p2', { assetId: 'a2' });
    await expectActive('m2', 'a2, not the trend item (it needs tab)');
    await h.navigation.navigate('p2', { assetId: 'a2', tab: 'trend' });
    await expectActive('m2t', 'a2 with tab: the most specific item');
    await h.navigation.navigate('p2', { assetId: 'a2', tab: 'other' });
    await expectActive('m2', 'another tab: back to the less specific item');
    await h.navigation.navigate('p2', { assetId: 'a3' });
    await expectActive('all', 'no item names a3: the item without params');
    await h.navigation.navigate('p2', { assetId: '7' });
    await expectActive('n', 'a number param equals its URL text');
    // An empty param value of an item means "not given" (the host drops empty values when it navigates).
    await h.navigation.navigate('p3', {});
    await expectActive('e', 'empty param matches a location without it');
    const active = h.layoutElement?.viewInstance?.valueOf('UI', 'menu', 'ActiveItem') as { id?: string } | null;
    expect(active?.id).toBe('e');
  });
});

describe('view host: errors', () => {
  it('a page that cannot be read shows its error in the slot with Retry; the layout stays', async () => {
    const f = fixture();
    const mem = new MemoryLocation({ view: 'p1', params: {} });
    const h = makeHost(f, mem);
    h.start();
    await until(() => h.diagnostics().pageMounts === 1, 4000, 'p1');
    const layoutEl = h.layoutElement;
    f.nav.failing.add('p3');
    expect(await h.navigate('p3', {})).toBe('failed');
    await expect(h.navigation.navigate('p3')).rejects.toThrow(/could not be opened/);
    const box = slotOf(h)?.querySelector('.vs-host-error [role=alert]');
    expect(box?.textContent).toContain('The server failed on p3');
    expect(h.layoutElement).toBe(layoutEl);
    expect(mem.entries.at(-1)?.view).toBe('p3');
    f.nav.failing.delete('p3');
    (box?.querySelector('button') as HTMLButtonElement).click();
    await until(() => pageView(h) === 'p3', 4000, 'p3 after Retry');
    expect(slotOf(h)?.querySelector('.vs-host-error')).toBeNull();
    expect(h.layoutElement).toBe(layoutEl);
    expect(mem.entries.map((e) => e.view)).toEqual(['p1', 'p3']);
  });
});

describe('view host: NAVIGATE and ctx.navigation', () => {
  it('NAVIGATE with a bound parameter opens the target in the slot; url opens a tab (URL rule); back goes back', async () => {
    const f = fixture();
    const mem = new MemoryLocation({ view: 'p1', params: { machine: 'a7' } });
    const opened: unknown[][] = [];
    const assigned: string[] = [];
    const win = { open: (...args: unknown[]) => { opened.push(args); return null; }, location: { assign: (u: string) => assigned.push(u) } } as unknown as Window;
    const h = makeHost(f, mem, win);
    h.start();
    await until(() => h.diagnostics().pageMounts === 1, 4000, 'p1');
    let inst = instanceOf(h);

    inst.trigger('UI', 'web', 'Clicked', {});
    await until(() => opened.length === 1, 2000, 'the tab');
    expect(opened[0]).toEqual(['https://example.org/help', '_blank', 'noopener']);
    expect(inst.valueOf('Data', 'Web', 'error')).toBe('');
    expect(typeof inst.valueOf('Data', 'Web', 'navigatedAt')).toBe('number');

    inst.trigger('UI', 'bad', 'Clicked', {});
    await until(() => String(inst.valueOf('Data', 'Bad', 'error')).includes('refused'), 2000, 'the refusal');
    expect(opened).toHaveLength(1);
    expect(assigned).toEqual([]);

    inst.trigger('UI', 'go', 'Clicked', {});
    await until(() => pageView(h) === 'p2', 4000, 'p2');
    expect(instanceOf(h).parameters['assetId']).toBe('a7');
    expect(mem.entries.map((e) => [e.view, e.params])).toEqual([['p1', { machine: 'a7' }], ['p2', { assetId: 'a7' }]]);

    // Back (a NAVIGATE with back: true) from a third entry returns to p2.
    await h.navigation.navigate('p1', { machine: 'a8' });
    inst = instanceOf(h);
    inst.trigger('UI', 'back', 'Clicked', {});
    await until(() => pageView(h) === 'p2', 4000, 'back to p2');
    expect(mem.index).toBe(1);
    expect(mem.entries).toHaveLength(3);
  });

  it('ctx.navigation: hrefFor builds the run route, current is the shown location, onChange is called once per navigation', async () => {
    const f = fixture();
    const mem = new MemoryLocation({ view: 'p1', params: {} });
    const h = makeHost(f, mem);
    h.start();
    await until(() => h.diagnostics().pageMounts === 1, 4000, 'p1');
    expect(h.navigation.hrefFor('p2', { assetId: 'a/1' })).toBe('#/run/p2?assetId=a%2F1');
    expect(h.navigation.current()).toEqual({ view: 'p1', params: {} });
    const seen: string[] = [];
    const off = h.navigation.onChange((l) => seen.push(locationKey(l)));
    await h.navigation.navigate('p2', { assetId: 'a1' });
    await h.navigation.navigate('p2', { assetId: 'a1' });
    off();
    await h.navigation.navigate('p3');
    expect(seen).toEqual([locationKey({ view: 'p2', params: { assetId: 'a1' } })]);
  });

  it('releases everything on destroy: adapter subscription, navigation listeners, elements', async () => {
    const f = fixture();
    const mem = new MemoryLocation({ view: 'p1', params: {} });
    const h = makeHost(f, mem);
    h.start();
    await until(() => h.diagnostics().pageMounts === 1, 4000, 'p1');
    // The menu widget of the layout follows the location.
    await until(() => h.listenerCount > 0, 3000, 'the menu listener');
    expect(mem.listenerCount).toBe(1);
    const slow = f.nav.hold('p3');
    const pending = h.navigation.navigate('p3');
    h.destroy();
    slow.resolve();
    expect(await pending).toBe(false);
    expect(mem.listenerCount).toBe(0);
    expect(h.listenerCount).toBe(0);
    expect(f.container.children).toHaveLength(0);
    mem.push({ view: 'p2', params: {} });
    mem.go(-1);
    await tick(10);
    expect(f.container.children).toHaveLength(0);
  });

  it('the hash adapter releases its window listeners', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const off = standaloneLocation(window).subscribe(() => undefined);
    const added = add.mock.calls.map((c) => c[0]);
    off();
    expect(added).toEqual(['popstate', 'hashchange']);
    expect(remove.mock.calls.map((c) => c[0])).toEqual(['popstate', 'hashchange']);
  });
});

describe('stand-ins of the builder and the preview', () => {
  it('standInNavigation records and performs nothing; sampleMenu needs no server', async () => {
    const log: string[] = [];
    const nav = standInNavigation((x) => log.push(x), { view: 'here', params: { a: 1 } });
    expect(await nav.navigate('p2', { assetId: 'a1' }, { replace: true })).toBe(false);
    nav.open('https://example.org', '_blank');
    nav.open('javascript:alert(1)');
    nav.back();
    expect(log).toEqual([
      'navigate("p2", {"assetId":"a1"}, replace) (not performed here)',
      'open("https://example.org", _blank) (not performed here)',
      'open("javascript:alert(1)") refused: not an allowed URL',
      'back() (not performed here)',
    ]);
    expect(nav.current()).toEqual({ view: 'here', params: { a: 1 } });
    expect(nav.hrefFor('p2', { x: 'y z' })).toBe('#/run/p2?x=y+z');
    const menu = sampleMenu('main');
    expect(menu.name).toBe('main');
    expect(menu.items.length).toBeGreaterThan(1);
    for (const item of menu.items) if (item.linkType === 'HYPERLINK') expect(isAllowedUrl(item.destination)).toBe(true);
  });
});

describe('view host: localization and themes (docs/presentation.md)', () => {
  /** The fixture with texts and themes: the layout has the theme "dark"; pages `tp` (inherits) and `own` (blue). */
  function themed(): { f: Fixture; fake: FakePresentation; h: ViewHost; storage: MemoryStorage } {
    const f = fixture();
    const fake = new FakePresentation();
    const layout = f.nav.views.get('main') as RuntimeViewDetail & { themeId?: string };
    layout.themeId = 'id-dark';
    f.nav.add(view('tp', 'PAGE', content([w('label', 'value-display', { Label: '[[greet]]' }), w('loc', 'value-display')], {
      DataBindings: [bind('b-s', 'Session', 'Session', 'locale', 'UI', 'loc', 'Value')],
    }), { layoutViewId: f.layout.id, displayName: '[[greet]]' }));
    f.nav.add(view('own', 'PAGE', content([w('label', 'value-display', { Label: 'own' })]),
      { layoutViewId: f.layout.id, themeId: 'id-blue', useLayoutTheme: false } as Partial<RuntimeViewDetail>));
    const storage = new MemoryStorage();
    const backend = Object.assign(Object.create(f.backend) as RuntimeBackend, { presentation: fake });
    const presentation = new Presentation({ backend, realm: 'master', storage, browserLanguage: '', managerLanguage: undefined });
    const h = new ViewHost({ container: f.container, session: makeSession(), backend: f.backend, adapter: new MemoryLocation({ view: 'tp', params: {} }), presentation });
    hosts.push(h);
    return { f, fake, h, storage };
  }
  const textOf = (inst: NonNullable<OrViewRuntime['viewInstance']>, id: string): string =>
    inst.nodes().find((n) => n.id === id)?.element?.shadowRoot?.textContent ?? '';

  it('switches the locale without remounting: texts, Session.locale bindings and the page title follow', async () => {
    const { h, storage } = themed();
    h.start();
    await until(() => h.diagnostics().pageMounts === 1, 4000, 'the first page');
    const page = instanceOf(h);
    const layout = h.layoutElement?.viewInstance;
    const labelEl = page.nodes().find((n) => n.id === 'label')?.element;
    expect(textOf(page, 'label')).toContain('Hello');
    await until(() => page.valueOf('UI', 'loc', 'Value') === 'en', 2000, 'Session.locale');
    expect(layout?.valueOf('UI', 'title', 'Value')).toBe('Hello');

    await h.presentation.setLocale('tr');
    expect(textOf(page, 'label')).toContain('Merhaba');
    await until(() => page.valueOf('UI', 'loc', 'Value') === 'tr', 2000, 'Session.locale after the switch');
    expect(layout?.valueOf('UI', 'title', 'Value')).toBe('Merhaba');
    expect(storage.getItem('view-studio:locale:master')).toBe('tr');
    // Same instances and elements; no mount happened.
    expect(instanceOf(h)).toBe(page);
    expect(h.layoutElement?.viewInstance).toBe(layout);
    expect(page.nodes().find((n) => n.id === 'label')?.element).toBe(labelEl);
    expect(h.diagnostics()).toMatchObject({ pageMounts: 1, layoutMounts: 1 });
    expect(h.diagnostics().presentation.locale).toMatchObject({ requested: 'tr', resolved: 'tr' });
  });

  it('applies the layout theme on the layout; a page inherits it unless useLayoutTheme is false', async () => {
    const { h } = themed();
    h.start();
    await until(() => h.diagnostics().pageMounts === 1, 4000, 'the first page');
    const layout = h.layoutElement?.viewInstance;
    expect(layout?.theme.info).toMatchObject({ name: 'dark', source: 'view' });
    expect(layout?.viewElement.style.getPropertyValue('--vs-surface')).toBe('#111111');
    const pageEl = h.pageElement as OrViewRuntime;
    expect(pageEl.hasAttribute('data-inherit-theme')).toBe(true);
    expect(instanceOf(h).theme).toMatchObject({ apply: false, info: { name: 'dark', source: 'layout' } });
    expect(appliedTokens(instanceOf(h).viewElement)).toEqual([]);

    expect(await h.navigation.navigate('own')).toBe(true);
    await until(() => pageView(h) === 'own' && instanceOf(h).theme.info.name === 'blue', 4000, 'the own page');
    expect(instanceOf(h).theme).toMatchObject({ apply: true, info: { source: 'view' } });
    expect(instanceOf(h).viewElement.style.getPropertyValue('--vs-accent')).toBe('#0000ff');
    expect(instanceOf(h).viewElement.style.getPropertyValue('--vs-surface')).toBe('');
  });

  it('switches the theme without remounting; the inheriting page follows; the previous tokens are removed', async () => {
    const { h, storage } = themed();
    h.start();
    await until(() => h.diagnostics().pageMounts === 1, 4000, 'the first page');
    const page = instanceOf(h);
    const layout = h.layoutElement?.viewInstance;
    const changed = vi.fn();
    h.layoutElement?.addEventListener('vs-theme-changed', changed);

    await h.presentation.setThemeOverride('blue');
    await until(() => layout?.theme.info.name === 'blue', 2000, 'the override');
    expect(storage.getItem('view-studio:theme:master')).toBe('blue');
    expect(layout?.theme.info.source).toBe('override');
    expect(layout?.viewElement.style.getPropertyValue('--vs-accent')).toBe('#0000ff');
    expect(layout?.viewElement.style.getPropertyValue('--vs-surface')).toBe('');
    await until(() => page.theme.info.name === 'blue', 2000, 'the page following');
    expect(page.theme.apply).toBe(false);
    expect(changed).toHaveBeenCalled();
    expect(instanceOf(h)).toBe(page);
    expect(h.diagnostics()).toMatchObject({ pageMounts: 1, layoutMounts: 1 });

    // An unsaved token map from outside (the theme editor's preview) wins and is not stored.
    await h.setPreviewTheme({ tokens: { '--vs-text': '#abcdef' } });
    await until(() => layout?.theme.info.source === 'preview', 2000, 'the preview');
    expect(appliedTokens(layout!.viewElement)).toEqual(['--vs-text']);
    await h.setPreviewTheme(null);
    await until(() => layout?.theme.info.source === 'override', 2000, 'the end of the preview');
    expect(storage.getItem('view-studio:theme:master')).toBe('blue');
    expect(h.diagnostics()).toMatchObject({ pageMounts: 1, layoutMounts: 1 });
  });

  it('mirrors the applied theme on the scrolling stage of the element that applies it (scroll bars), not on an inheriting page', async () => {
    const { h } = themed();
    h.start();
    await until(() => h.diagnostics().pageMounts === 1, 4000, 'the first page');
    const stageOf = (el: OrViewRuntime | undefined): HTMLElement => el?.shadowRoot?.querySelector('.stage') as HTMLElement;
    expect(appliedTokens(stageOf(h.layoutElement))).toEqual(['--vs-surface']);
    expect(appliedTokens(stageOf(h.pageElement as OrViewRuntime))).toEqual([]);
    await h.presentation.setThemeOverride('blue');
    await until(() => h.layoutElement?.viewInstance?.theme.info.name === 'blue', 2000, 'the override');
    expect(appliedTokens(stageOf(h.layoutElement))).toEqual(['--vs-accent']);
    expect(stageOf(h.layoutElement).style.getPropertyValue('--vs-surface')).toBe('');
    expect(await h.navigation.navigate('own')).toBe(true);
    await until(() => pageView(h) === 'own' && instanceOf(h).theme.info.name === 'blue', 4000, 'the own page');
    expect(appliedTokens(stageOf(h.pageElement as OrViewRuntime))).toEqual(['--vs-accent']);
  });

  it('?lang= of the address wins whenever the host reads the address, without storing it; Back keeps a user choice', async () => {
    const f = themed().f;
    const fake = new FakePresentation();
    const storage = new MemoryStorage();
    storage.setItem('view-studio:locale:master', 'default');
    const backend = Object.assign(Object.create(f.backend) as RuntimeBackend, { presentation: fake });
    const presentation = new Presentation({ backend, realm: 'master', storage, browserLanguage: '', managerLanguage: undefined });
    // The address gets its query only after the host was created (as when a sign-in restores the address late).
    history.replaceState(null, '', '#/run/tp');
    const h = new ViewHost({ container: f.container, session: makeSession(), backend: f.backend, adapter: standaloneLocation(window), presentation });
    hosts.push(h);
    history.replaceState(null, '', '#/run/tp?lang=tr');
    h.start();
    await until(() => h.diagnostics().pageMounts === 1, 4000, 'the first page');
    expect(h.presentation.localizer.locale).toBe('tr');
    expect(storage.getItem('view-studio:locale:master')).toBe('default');
    // A changed ?lang= in the address (typed, or Back to an entry that has one) switches again, not stored.
    history.pushState(null, '', '#/run/p3?lang=en');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await until(() => pageView(h) === 'p3' && h.presentation.localizer.locale === 'en', 4000, 'p3 in en');
    expect(storage.getItem('view-studio:locale:master')).toBe('default');
    // The same ?lang= again does not undo the user's own choice.
    await h.presentation.setLocale('tr');
    expect(await h.navigation.navigate('p2')).toBe(true);
    expect(location.hash).toContain('lang=en');
    history.back();
    await until(() => pageView(h) === 'p3', 4000, 'back to p3');
    expect(h.presentation.localizer.locale).toBe('tr');
    expect(h.diagnostics().layoutMounts).toBe(1);
    history.replaceState(null, '', '#');
  });

  it('a layout opened directly keeps ?lang= when it moves on to the menu\'s default page', async () => {
    const f = themed().f;
    const backend = Object.assign(Object.create(f.backend) as RuntimeBackend, { presentation: new FakePresentation() });
    const storage = new MemoryStorage();
    const presentation = new Presentation({ backend, realm: 'master', storage, browserLanguage: '', managerLanguage: undefined });
    history.replaceState(null, '', '#/run/main?debug=1&lang=tr');
    const h = new ViewHost({ container: f.container, session: makeSession(), backend: f.backend, adapter: standaloneLocation(window), presentation });
    hosts.push(h);
    h.start();
    await until(() => pageView(h) === 'p2', 4000, 'the default page of the menu');
    expect(location.hash).toBe('#/run/p2?assetId=a9&debug=1&lang=tr');
    expect(h.presentation.localizer.locale).toBe('tr');
    expect(storage.getItem('view-studio:locale:master')).toBeNull();
    expect(h.diagnostics()).toMatchObject({ layoutMounts: 1, pageMounts: 1 });
    history.replaceState(null, '', '#');
  });

  it('or-view-runtime: localeOverride and themeOverride from outside, not stored, without remounting', async () => {
    const { h, storage } = themed();
    h.start();
    await until(() => h.diagnostics().pageMounts === 1, 4000, 'the first page');
    expect(await h.navigation.navigate('alone')).toBe(true);
    await until(() => pageView(h) === 'alone' && h.diagnostics().pageMounts === 2, 4000, 'the page without a layout');
    const el = h.pageElement as OrViewRuntime;
    const inst = instanceOf(h);
    expect(el.hasAttribute('data-inherit-theme')).toBe(false);
    expect(inst.theme.info).toMatchObject({ name: 'plain', source: 'realm default' });

    el.themeOverride = { tokens: { '--vs-accent': '#00ff00' } };
    await until(() => inst.theme.info.source === 'preview', 2000, 'the theme override');
    expect(appliedTokens(inst.viewElement)).toEqual(['--vs-accent']);
    el.localeOverride = 'tr';
    await until(() => h.presentation.localizer.locale === 'tr', 2000, 'the locale override');
    el.themeOverride = null;
    await until(() => inst.theme.info.source === 'realm default', 2000, 'the end of the override');
    expect(inst.viewElement.style.getPropertyValue('--vs-accent')).toBe('');
    expect(inst.viewElement.style.getPropertyValue('--vs-text')).toBe('#222222');
    expect(storage.getItem('view-studio:locale:master')).toBeNull();
    expect(storage.getItem('view-studio:theme:master')).toBeNull();
    expect(instanceOf(h)).toBe(inst);
    expect(h.diagnostics().pageMounts).toBe(2);
  });
});
