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
 * Navigation in the View Builder and the shells: Run opens the stand-alone page in the view's named tab, the canvas
 * widgets get stand-in navigation (recorded, not performed) and the real menus, the `menu` property editor, the
 * NAVIGATE form (view picker, the target's parameters as inputs), the Location chips and "Page settings".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrViewBuilder } from '../src/builder/view-builder.js';
import { appBase } from '../src/app-base.js';
import { openRunWindow, runWindowName, standaloneRunUrl } from '../src/shell/run-window.js';
import { FakeViews, makeBackend, makeSession, tick, until } from './builder-fakes.js';

vi.mock('../src/editor/monaco-setup.js', () => {
  throw new Error('Monaco is not loaded in unit tests');
});

await import('../src/view-studio.js');
await import('../src/builder/view-builder.js');

interface FakeWindow { location: { href: string; reload: () => void }; focus: () => void; close: () => void; reloads: number; closed: boolean }
function fakeWindow(href = 'about:blank'): FakeWindow {
  const w: FakeWindow = {
    location: { href, reload: () => { w.reloads++; } }, focus: () => undefined, close: () => { w.closed = true; }, reloads: 0, closed: false,
  };
  return w;
}

const MENU = { name: 'main-menu', label: 'Main', defaultItemId: 'a', items: [
  { id: 'a', label: 'Alpha', linkType: 'VIEW', destination: 'alpha' },
  { id: 'b', label: 'Beta', linkType: 'VIEW', destination: 'beta', params: { assetId: 'a1' } },
] };

async function openBuilder(c?: unknown, viewType: 'PAGE' | 'LAYOUT' = 'PAGE'): Promise<{ b: OrViewBuilder; views: FakeViews; server: ReturnType<typeof makeBackend>['server'] }> {
  const views = new FakeViews();
  const meta = views.add('machines', 'Machines', c);
  views.views.get(meta.id)!.viewType = viewType;
  const target = views.add('machine-detail', 'Machine detail');
  views.views.get(target.id)!.parameters = { assetId: { baseType: 'STRING', required: true } };
  const layout = views.add('main-layout', 'Main layout');
  views.views.get(layout.id)!.viewType = 'LAYOUT';
  const session = makeSession();
  const { backend, server } = makeBackend(session);
  server.on('GET', /\/view-studio\/menus\/main-menu\/effective$/, { body: MENU })
    .on('GET', /\/view-studio\/menus$/, { body: [{ id: 'm1', name: 'main-menu', label: 'Main' }, { id: 'm2', name: 'side' }] });
  const b = document.createElement('or-view-builder') as OrViewBuilder;
  b.session = session;
  b.api = views.api;
  b.backend = backend;
  // The address form: the name.
  b.view = 'machines';
  document.body.append(b);
  await until(() => !!b.canvasInstance, 4000, 'the canvas');
  await until(() => b.realmViews !== undefined, 2000, 'the realm views');
  await settle(b);
  return { b, views, server };
}

async function settle(b: OrViewBuilder): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await b.updateComplete;
    await tick();
  }
}

const q = <T extends Element = HTMLElement>(b: OrViewBuilder, selector: string): T => {
  const el = b.renderRoot.querySelector<T>(selector);
  if (!el) throw new Error(`no ${selector}`);
  return el;
};

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('Run: the stand-alone page in the view\'s named tab', () => {
  it('standaloneRunUrl: the studio folder, the realm in the query, the name in the hash, debug only when asked', () => {
    const base = 'https://or.example/view-studio/';
    expect(standaloneRunUrl('machines', { base })).toBe('https://or.example/view-studio/#/run/machines');
    expect(standaloneRunUrl('machines', { base, realm: 'smart realm', debug: true })).toBe('https://or.example/view-studio/?realm=smart%20realm#/run/machines?debug=1');
    expect(standaloneRunUrl('machines', { base: 'https://or.example/view-studio/assets/' })).toBe('https://or.example/view-studio/assets/#/run/machines');
    expect(runWindowName('machines')).toBe('vs-run-machines');
    expect(runWindowName('a b/c')).toBe('vs-run-a_b_c');
  });

  it('openRunWindow: one named window per view; Run again reuses it and reloads; a refused window falls back to a plain open', () => {
    const tab = fakeWindow();
    const calls: unknown[][] = [];
    const win = { open: (...args: unknown[]) => { calls.push(args); return tab; } } as unknown as Window;
    const url = standaloneRunUrl('machines', { realm: 'master' });
    openRunWindow('machines', { realm: 'master', win });
    expect(calls).toEqual([['', 'vs-run-machines']]);
    expect(tab.location.href).toBe(url);
    expect(tab.reloads).toBe(0);
    openRunWindow('machines', { realm: 'master', win });
    expect(calls).toHaveLength(2);
    expect(tab.location.href).toBe(url);
    expect(tab.reloads).toBe(1);
    // A tab showing another view of the studio page: navigated and reloaded as well (same document).
    tab.location.href = standaloneRunUrl('other', { realm: 'master' });
    openRunWindow('machines', { realm: 'master', win });
    expect(tab.reloads).toBe(2);
    const refused: unknown[][] = [];
    const blocked = { open: (...args: unknown[]) => { refused.push(args); return null; } } as unknown as Window;
    openRunWindow('machines', { win: blocked, debug: true });
    expect(refused).toEqual([['', 'vs-run-machines'], [standaloneRunUrl('machines', { debug: true }), 'vs-run-machines']]);
    expect(url.startsWith(new URL('./', appBase()).href)).toBe(true);
    expect(url).not.toMatch(/token|access/i);
  });

  it('the builder\'s Run opens the named tab (no studio, no Manager); with unsaved changes it saves first', async () => {
    const { b, views } = await openBuilder();
    const tab = fakeWindow();
    const open = vi.spyOn(window, 'open').mockImplementation(() => tab as unknown as Window);
    q(b, '[data-action=run]').click();
    await tick(5);
    const url = standaloneRunUrl('machines', { realm: 'master' });
    expect(open.mock.calls).toEqual([['', 'vs-run-machines']]);
    expect(tab.location.href).toBe(url);
    expect(b.runUrl()).toBe(url);
    b.addWidget('button');
    await b.run();
    expect(views.calls.some((c) => c.startsWith('update'))).toBe(true);
    expect(b.isDirty).toBe(false);
    expect(tab.location.href).toBe(url);
    expect(tab.reloads).toBe(1);
  });

  it('a failed save before Run closes the tab it opened only when that tab was blank', async () => {
    const { b, views } = await openBuilder();
    const tab = fakeWindow();
    vi.spyOn(window, 'open').mockImplementation(() => tab as unknown as Window);
    b.addWidget('button');
    // Someone else saved: the revision is stale, the save asks (conflict) and Run does not go on.
    const id = b.meta!.id;
    views.views.get(id)!.revision += 5;
    await b.run();
    expect(b.dialog?.kind).toBe('conflict');
    expect(tab.closed).toBe(true);
    expect(tab.location.href).toBe('about:blank');
  });
});

describe('the canvas: navigation recorded, menus real', () => {
  it('a menu widget on the canvas shows the realm\'s menu; a click on an item is recorded, not performed', async () => {
    const c = {
      schemaVersion: 1,
      UI: { Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' }, Widgets: [
        { Properties: { Id: 'menu', Type: 'menu-nav', Menu: 'main-menu' }, Widgets: [] },
      ] },
      Data: {}, DataBindings: [], Events: [],
    };
    const { b, server } = await openBuilder(c);
    const menuRoot = (): ShadowRoot | null | undefined => b.canvasInstance?.elementOf('menu')?.shadowRoot;
    await until(() => (menuRoot()?.textContent ?? '').includes('Beta'), 3000, 'the menu items');
    expect(server.callsTo('GET', /\/menus\/main-menu\/effective$/).length).toBeGreaterThan(0);
    const before = location.href;
    const beta = [...(menuRoot()?.querySelectorAll('a') ?? [])].find((a) => a.textContent?.includes('Beta')) as HTMLAnchorElement;
    expect(beta.getAttribute('href')).toBe('#/run/beta?assetId=a1');
    beta.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, cancelable: true, button: 0 }));
    await until(() => /Navigation recorded/.test(b.live), 2000, 'the record');
    expect(b.live).toContain('navigate("beta", {"assetId":"a1"})');
    expect(location.href).toBe(before);
  });
});

describe('builder forms for navigation', () => {
  it('the menu property editor lists the realm\'s menus; a refusal gives a text box', async () => {
    const c = {
      schemaVersion: 1,
      UI: { Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' }, Widgets: [
        { Properties: { Id: 'menu', Type: 'menu-nav' }, Widgets: [] },
      ] },
      Data: {}, DataBindings: [], Events: [],
    };
    const { b } = await openBuilder(c);
    // The palette of these tests does not list menu-nav; its manifest comes from the canvas module.
    b.select(['menu']);
    b.rightTab = 'properties';
    await settle(b);
    await until(() => Array.isArray(b.menuChoices), 2000, 'the menus');
    await settle(b);
    const select = q<HTMLSelectElement>(b, '#prop-Menu');
    expect(select.localName).toBe('select');
    expect([...select.options].map((o) => o.value)).toEqual(['', 'main-menu', 'side']);
    select.value = 'side';
    select.dispatchEvent(new Event('change'));
    await settle(b);
    expect(b.nodeOf('menu')?.Properties['Menu']).toBe('side');
    b.menuChoices = 'refused';
    await settle(b);
    const input = q<HTMLInputElement>(b, '#prop-Menu');
    expect(input.localName).toBe('input');
    expect(input.value).toBe('side');
  });

  it('NAVIGATE: a view picker, the target\'s parameters as inputs (into Config.params), rule 18 until set', async () => {
    const { b } = await openBuilder();
    expect(b.addDataSource('Go', 'NAVIGATE')).toBe(true);
    await settle(b);
    expect(b.validateNow().filter((p) => p.dataKey === 'Go').map((p) => p.rule)).toContain('navigate-config');
    const picker = q<HTMLSelectElement>(b, '#cfg-Go-view');
    expect([...picker.options].map((o) => o.value)).toEqual(['', 'machine-detail', 'main-layout']);
    picker.value = 'machine-detail';
    picker.dispatchEvent(new Event('change'));
    await until(() => !!b.renderRoot.querySelector('input[aria-label=assetId]'), 2000, 'the target parameter');
    expect(b.document?.content.Data['Go']?.Config['view']).toBe('machine-detail');
    expect(b.validateNow().filter((p) => p.dataKey === 'Go' && p.severity === 'error').map((p) => p.rule)).toEqual(['required-input-missing']);
    // The raw params object is not shown when the target is known.
    expect(b.renderRoot.querySelector('#cfg-Go-params')).toBeNull();
    const input = q<HTMLInputElement>(b, 'input[aria-label=assetId]');
    input.value = 'a7';
    input.dispatchEvent(new Event('change'));
    await settle(b);
    expect(b.document?.content.Data['Go']?.Config['params']).toEqual({ assetId: 'a7' });
    expect(b.validateNow().filter((p) => p.dataKey === 'Go' && p.severity === 'error')).toEqual([]);
  });

  it('the Data tab offers the Location values as binding sources', async () => {
    const { b } = await openBuilder();
    b.rightTab = 'data';
    await settle(b);
    const chips = [...b.renderRoot.querySelectorAll('.dchip')].map((x) => x.textContent?.replace(/\s+/g, '').trim() ?? '');
    expect(chips).toEqual(expect.arrayContaining(['viewSTRING', 'paramsJSON', 'titleSTRING']));
  });

  it('"Page settings": the layout picker with none; saved with the revision', async () => {
    const { b, views } = await openBuilder();
    const layoutId = [...views.views.values()].find((v) => v.name === 'main-layout')!.id;
    let sent: unknown;
    const update = views.api.updateView;
    views.api.updateView = async (id, body) => { sent = body; return update(id, body); };
    q(b, '[data-action=page-settings]').click();
    await settle(b);
    const select = q<HTMLSelectElement>(b, '#ps-layout');
    expect([...select.options].map((o) => o.value)).toEqual(['', layoutId]);
    select.value = layoutId;
    select.dispatchEvent(new Event('change'));
    await settle(b);
    (q(b, 'dialog form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }));
    await until(() => b.dialog === undefined, 2000, 'the save');
    expect(sent).toEqual({ revision: 1, layoutViewId: layoutId });
    expect(b.meta?.layoutViewId).toBe(layoutId);
    expect(b.meta?.revision).toBe(2);
    // A layout has settings too, with its theme only (no layout picker, no "Use the layout's theme").
    const { b: lb } = await openBuilder(undefined, 'LAYOUT');
    const button = q(lb, '[data-action=page-settings]');
    expect(button.textContent?.trim()).toBe('Layout settings');
    button.click();
    await settle(lb);
    expect(lb.renderRoot.querySelector('#ps-layout')).toBeNull();
    expect(lb.renderRoot.querySelector('#ps-use-layout-theme')).toBeNull();
    expect(lb.renderRoot.querySelector('#ps-theme')).not.toBeNull();
  });
});

describe('the canvas of a LAYOUT shows the frame as it runs (style rules, happy-dom has no layout engine)', () => {
  it('a layout fills the frame (fixed height); the slot takes the remaining height; a page keeps its minimum height', async () => {
    const { layoutTemplate } = await import('../src/pages/views-page.js');
    const { b } = await openBuilder(layoutTemplate(), 'LAYOUT');
    const f = b.frameSize();
    const frame = q(b, '.frame');
    const stage = q(b, '.stage');
    expect(stage.style.height).toBe(`${f.height}px`);
    expect(stage.style.minHeight).toBe('');
    expect(frame.style.height).toBe(`${f.height}px`);
    const inst = b.canvasInstance;
    const view = stage.querySelector(':scope > .vs-view') as HTMLElement;
    expect(view.style.height).toBe('100%');
    expect(view.style.minHeight).toMatch(/^0(px)?$/);
    const root = inst?.elementOf('view-root') as HTMLElement;
    expect([root.style.flexGrow, root.style.flexBasis, root.style.minHeight]).toEqual(['1', '0px', '0px']);
    const body = inst?.elementOf('body') as HTMLElement;
    const slot = inst?.elementOf('slot') as HTMLElement;
    expect([body.style.flexGrow, body.style.flexBasis]).toEqual(['1', '0px']);
    expect([slot.style.flexGrow, slot.style.flexBasis, slot.style.minHeight, slot.style.minWidth]).toEqual(['1', '0px', '0px', '0px']);
    expect((inst?.elementOf('header') as HTMLElement).style.height).toBe('auto');
  });

  it('a page: the frame and the stage keep a minimum height and grow with the view', async () => {
    const { b } = await openBuilder();
    const stage = q(b, '.stage');
    expect(stage.style.minHeight).toBe(`${b.frameSize().height}px`);
    expect(stage.style.height).toBe('');
    expect((stage.querySelector(':scope > .vs-view') as HTMLElement).style.minHeight).toBe('100%');
  });
});
