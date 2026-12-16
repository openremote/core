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
 * The unsaved changes guard of the View Builder (`src/builder/leave-guard.ts`, docs/views.md, "The View Builder") with the real builder
 * against the in-memory views API, and a fake router that behaves like the Manager's: it listens to `popstate` on
 * the window (registered before the builder, so the guard's capture listener must still come first) and navigates
 * with `history.pushState` followed at once by its page switch, which removes the builder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NavigationHeldError, installLeaveGuard, type LeaveLogEntry } from '../src/builder/leave-guard.js';
import { clearParkedBuilders, parkedBuilder } from '../src/builder/parking.js';
import type { OrViewBuilder } from '../src/builder/view-builder.js';
import type { OrViewsPage } from '../src/pages/views-page.js';
import { FakeViews, makeBackend, makeSession, tick, until } from './builder-fakes.js';

vi.mock('../src/editor/monaco-setup.js', () => {
  throw new Error('Monaco is not loaded in unit tests');
});

await import('../src/view-studio.js');
await import('../src/builder/view-builder.js');

/** A router like the Manager's: `navigate` pushes the hash and switches the page right away; Back resolves too. */
class FakeRouter {
  page = '';
  readonly switches: string[] = [];
  constructor(private readonly host: HTMLElement, private readonly builder: () => HTMLElement | undefined) {
    window.addEventListener('popstate', this.resolve);
  }
  readonly resolve = (): void => {
    const page = location.hash.replace(/^#\/?/, '').split(/[/?]/)[0] ?? '';
    const edit = /^#\/views\/[^/]+\/edit/.test(location.hash);
    this.switches.push(location.hash);
    this.page = edit ? 'edit' : page;
    if (!edit) this.builder()?.remove();
    else if (this.builder() && !this.builder()?.isConnected) this.host.append(this.builder() as HTMLElement);
  };
  navigate(hash: string): void {
    history.pushState({}, '', hash);
    this.resolve();
  }
  dispose(): void {
    window.removeEventListener('popstate', this.resolve);
  }
}

let router: FakeRouter | undefined;

async function setUp(): Promise<{ b: OrViewBuilder; views: FakeViews; editHash: string; router: FakeRouter }> {
  const views = new FakeViews();
  const meta = views.add('guarded', 'Guarded');
  const editHash = `#/views/${meta.id}/edit`;
  history.replaceState(null, '', '#/views');
  history.pushState(null, '', editHash);
  const session = makeSession();
  const b = document.createElement('or-view-builder') as OrViewBuilder;
  router = new FakeRouter(document.body, () => b);
  router.page = 'edit';
  b.session = session;
  b.api = views.api;
  b.backend = makeBackend(session).backend;
  b.view = meta.id;
  // The Manager shell: every page other than this edit route closes the builder.
  b.leavesHash = (hash) => !hash.startsWith(editHash);
  document.body.append(b);
  await until(() => !!b.document && !!b.canvasInstance, 4000, 'the builder');
  await tick(5);
  return { b, views, editHash, router };
}

const button = (b: OrViewBuilder, text: string): HTMLButtonElement => {
  const el = [...b.renderRoot.querySelectorAll<HTMLButtonElement>('dialog button')].find((x) => (x.textContent ?? '').includes(text));
  if (!el) throw new Error(`no dialog button ${text}`);
  return el;
};

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  router?.dispose();
  router = undefined;
  vi.restoreAllMocks();
  document.body.replaceChildren();
  // After the removal above: a dirty builder parks itself when removed (parking.ts); drop it so that its route
  // restore does not reach the next test.
  clearParkedBuilders();
  history.replaceState(null, '', '#/');
});

describe('unsaved changes guard', () => {
  it('lets a clean builder go at once (no dialog)', async () => {
    const { b, router: r } = await setUp();
    expect(b.isDirty).toBe(false);
    r.navigate('#/map');
    expect(location.hash).toBe('#/map');
    expect(r.page).toBe('map');
    expect(b.isConnected).toBe(false);
    expect(b.dialog).toBeUndefined();
  });

  it('dirty, "Stay": the Manager navigation is held, the URL and the page stay, nothing is lost', async () => {
    const { b, views, editHash, router: r } = await setUp();
    b.addWidget('button');
    expect(b.isDirty).toBe(true);
    expect(() => r.navigate('#/map')).toThrow(NavigationHeldError);
    expect(location.hash).toBe(editHash);
    expect(r.page).toBe('edit');
    await b.updateComplete;
    expect(b.dialog?.kind).toBe('leave');
    expect(b.renderRoot.querySelector('dialog')?.textContent).toContain('Save and leave');
    button(b, 'Stay').click();
    await tick(3);
    expect(b.dialog).toBeUndefined();
    expect(location.hash).toBe(editHash);
    expect(b.isConnected).toBe(true);
    expect(b.isDirty).toBe(true);
    expect(views.calls.filter((c) => c.startsWith('update'))).toEqual([]);
  });

  it('dirty, "Leave without saving": the navigation is replayed and the router switches the page', async () => {
    const { b, views, router: r } = await setUp();
    b.addWidget('button');
    expect(() => r.navigate('#/map')).toThrow(NavigationHeldError);
    await b.updateComplete;
    button(b, 'Leave without saving').click();
    await tick(3);
    expect(location.hash).toBe('#/map');
    expect(r.page).toBe('map');
    expect(b.isConnected).toBe(false);
    expect(views.calls.filter((c) => c.startsWith('update'))).toEqual([]);
  });

  it('dirty, "Save and leave": saves, then leaves; a failed save stays', async () => {
    const { b, views, router: r } = await setUp();
    b.addWidget('button');
    expect(() => r.navigate('#/assets')).toThrow(NavigationHeldError);
    await b.updateComplete;
    button(b, 'Save and leave').click();
    await until(() => location.hash === '#/assets', 2000, 'the navigation after the save');
    expect(views.calls.filter((c) => c.startsWith('update'))).toHaveLength(1);
    expect(r.page).toBe('assets');
    expect(b.isConnected).toBe(false);
  });

  it('Back: restored at once (the router does not run), asks, then goes back on "Leave without saving"', async () => {
    const { b, editHash, router: r } = await setUp();
    b.addWidget('button');
    const before = r.switches.length;
    history.back();
    await until(() => b.dialog?.kind === 'leave', 2000, 'the question');
    expect(location.hash).toBe(editHash);
    expect(r.switches.length).toBe(before);
    expect(b.isConnected).toBe(true);
    button(b, 'Leave without saving').click();
    await tick(3);
    expect(location.hash).toBe('#/views');
    expect(r.page).toBe('views');
    expect(b.isConnected).toBe(false);
  });

  it('Back with "Stay" keeps the builder and its edits', async () => {
    const { b, editHash, router: r } = await setUp();
    b.addWidget('button');
    history.back();
    await until(() => b.dialog?.kind === 'leave', 2000, 'the question');
    button(b, 'Stay').click();
    await tick(3);
    expect(location.hash).toBe(editHash);
    expect(r.page).toBe('edit');
    expect(b.isDirty).toBe(true);
  });

  it('asks once while the question is open; the last navigation wins', async () => {
    const { b, router: r } = await setUp();
    b.addWidget('button');
    const shown = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
    expect(() => r.navigate('#/map')).toThrow(NavigationHeldError);
    await b.updateComplete;
    expect(() => r.navigate('#/assets')).toThrow(NavigationHeldError);
    location.hash = '#/rules';
    await tick(3);
    await b.updateComplete;
    expect(shown).toHaveBeenCalledTimes(1);
    const again = b.confirmLeave();
    await b.updateComplete;
    expect(shown).toHaveBeenCalledTimes(1);
    button(b, 'Leave without saving').click();
    expect(await again).toBe(true);
    await tick(3);
    expect(location.hash).toBe('#/rules');
    expect(r.page).toBe('rules');
  });

  it('does not ask on the own Save then Run flow (a new tab) and within the edit route', async () => {
    const { b, views, editHash } = await setUp();
    b.addWidget('button');
    const tab = { opener: {} as unknown, location: { href: '' }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockImplementation(() => tab as unknown as Window);
    await b.run();
    expect(views.calls.filter((c) => c.startsWith('update'))).toHaveLength(1);
    expect(open).toHaveBeenCalledTimes(1);
    expect(tab.location.href).toContain('/run');
    expect(b.dialog).toBeUndefined();
    // A query change of the same route keeps the builder: no question even when dirty.
    b.addWidget('button');
    history.replaceState(null, '', `${editHash}?x=1`);
    expect(b.dialog).toBeUndefined();
  });

  it('leaves no listener and no history wrapper behind after disconnect', async () => {
    const own = (): boolean => Object.prototype.hasOwnProperty.call(history, 'pushState')
      || Object.prototype.hasOwnProperty.call(history, 'replaceState');
    expect(own()).toBe(false);
    const { b, router: r } = await setUp();
    expect(own()).toBe(true);
    b.addWidget('button');
    // A builder outside a views page (no leavesHash) is not parked when it is removed (see the Manager tests below).
    b.leavesHash = undefined;
    b.remove();
    expect(own()).toBe(false);
    expect(parkedBuilder(b.view)).toBeUndefined();
    // Dirty but disconnected: nothing is held any more.
    r.navigate('#/map');
    expect(location.hash).toBe('#/map');
    location.hash = '#/assets';
    await tick(3);
    expect(b.dialog).toBeUndefined();
    expect(b.leavePending).toBe(false);
  });
});

/**
 * A Manager whose router swaps the page before the guard can act (as measured in Chrome for a menu entry: no
 * history call, the page swapped, then `popstate` and `hashchange` with the new hash): the views page is removed in
 * the click itself. Its router follows `hashchange` / `popstate` (listeners registered before the page) and mounts
 * a new `<or-views-page>` like `mountManagerPage` for a views hash.
 */
class SwappingManager {
  page = '';
  constructor(private readonly host: HTMLElement, private readonly mount: () => HTMLElement) {
    window.addEventListener('hashchange', this.resolve);
    window.addEventListener('popstate', this.resolve);
  }
  readonly resolve = (): void => this.show(location.hash);
  show(hash: string): void {
    const page = hash.replace(/^#\/?/, '').split(/[/?]/)[0] ?? '';
    if (page === this.page) return;
    this.page = page;
    if (page === 'views') {
      this.host.replaceChildren(this.mount());
    } else {
      const other = document.createElement('div');
      other.className = `manager-page-${page}`;
      this.host.replaceChildren(other);
    }
  }
  /** A menu entry: the page is swapped in the click handler, then the browser's fragment navigation. */
  clickMenu(hash: string): void {
    this.show(hash);
    location.hash = hash;
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
  }
  dispose(): void {
    window.removeEventListener('hashchange', this.resolve);
    window.removeEventListener('popstate', this.resolve);
  }
}

describe('Manager that removes the page before the guard runs', () => {
  let manager: SwappingManager | undefined;
  afterEach(() => { manager?.dispose(); manager = undefined; });

  async function managerSetUp(): Promise<{ b: OrViewBuilder; host: HTMLElement; editHash: string; views: FakeViews; m: SwappingManager }> {
    const views = new FakeViews();
    views.add('parked', 'Parked');
    // The address uses the view's name (an old link with the id is replaced by this form, see views-page.test.ts).
    const editHash = '#/views/parked/edit';
    const session = makeSession();
    const backend = makeBackend(session).backend;
    const host = document.createElement('div');
    document.body.append(host);
    history.replaceState(null, '', '#/map');
    const mount = (): HTMLElement => {
      const page = document.createElement('or-views-page') as OrViewsPage;
      page.session = session;
      page.api = views.api;
      page.backend = backend;
      page.route = location.hash.replace(/^#\/views\/?/, '');
      page.hashRouting = true;
      return page;
    };
    const m = new SwappingManager(host, mount);
    manager = m;
    history.pushState(null, '', editHash);
    m.show(editHash);
    const page = (): OrViewsPage | null => host.querySelector('or-views-page');
    await until(() => !!page()?.builder?.document && !!page()?.builder?.canvasInstance, 4000, 'the builder');
    await tick(5);
    return { b: page()!.builder as OrViewBuilder, host, editHash, views, m };
  }

  const shownBuilder = (host: HTMLElement): OrViewBuilder | null | undefined => (host.querySelector('or-views-page') as OrViewsPage | null)?.builder;

  it('dirty: the same builder comes back with its changes, on the edit route, and asks; "Leave without saving" goes on', async () => {
    const { b, host, editHash, views, m } = await managerSetUp();
    b.addWidget('button');
    const widgets = b.document?.root.Widgets.length;
    m.clickMenu('#/assets');
    expect(host.querySelector('.manager-page-assets')).not.toBeNull();
    await until(() => shownBuilder(host) === b && b.dialog?.kind === 'leave', 3000, 'the builder back with the question');
    expect(location.hash).toBe(editHash);
    expect(b.isDirty).toBe(true);
    expect(b.document?.root.Widgets.length).toBe(widgets);
    expect(views.calls.filter((c) => c.startsWith('get'))).toHaveLength(1);
    const log = (globalThis as { viewStudioLeaveLog?: LeaveLogEntry[] }).viewStudioLeaveLog ?? [];
    expect(log.map((e) => e.what)).toEqual(expect.arrayContaining(['park', 'restore-route', 'reattach']));
    button(b, 'Leave without saving').click();
    await until(() => location.hash === '#/assets' && !!host.querySelector('.manager-page-assets'), 3000, 'the Assets page');
    await tick(3);
    expect(parkedBuilder(b.view)).toBeUndefined();
    expect(b.isConnected).toBe(false);
  });

  it('dirty, "Stay": the builder stays with its changes on the edit route', async () => {
    const { b, host, editHash, m } = await managerSetUp();
    b.addWidget('button');
    m.clickMenu('#/assets');
    await until(() => shownBuilder(host) === b && b.dialog?.kind === 'leave', 3000, 'the question');
    button(b, 'Stay').click();
    await tick(5);
    expect(location.hash).toBe(editHash);
    expect(shownBuilder(host)).toBe(b);
    expect(b.isDirty).toBe(true);
  });

  it('clean: the Manager just goes (nothing parked, no question)', async () => {
    const { b, host, m } = await managerSetUp();
    m.clickMenu('#/assets');
    await tick(5);
    expect(host.querySelector('.manager-page-assets')).not.toBeNull();
    expect(location.hash).toBe('#/assets');
    expect(parkedBuilder(b.view)).toBeUndefined();
  });
});

describe('leave guard (unit)', () => {
  it('dispose during an open question drops the held navigation', async () => {
    history.replaceState(null, '', '#/home');
    let answer: (v: boolean) => void = () => undefined;
    const guard = installLeaveGuard({ isDirty: () => true, leaves: (u) => u.hash !== '#/home', ask: () => new Promise((r) => { answer = r; }) });
    expect(() => history.pushState(null, '', '#/away')).toThrow(NavigationHeldError);
    expect(guard.pending).toBe(true);
    guard.dispose();
    answer(true);
    await tick(2);
    expect(location.hash).toBe('#/home');
    history.pushState(null, '', '#/away');
    expect(location.hash).toBe('#/away');
  });

  it('a wrapper installed after ours survives our dispose; ours then passes through', () => {
    history.replaceState(null, '', '#/home');
    const guard = installLeaveGuard({ isDirty: () => true, leaves: (u) => u.hash !== '#/home', ask: () => new Promise(() => undefined) });
    const ours = history.pushState;
    const calls: string[] = [];
    history.pushState = function (this: History, ...args: Parameters<History['pushState']>) { calls.push(String(args[2])); ours.apply(this, args); };
    guard.dispose();
    history.pushState(null, '', '#/away');
    expect(calls).toEqual(['#/away']);
    expect(location.hash).toBe('#/away');
    delete (history as unknown as Record<string, unknown>)['pushState'];
    delete (history as unknown as Record<string, unknown>)['replaceState'];
  });
});

describe('views page: what closes the builder', () => {
  it('Manager (hash mode): every other page and route; stand-alone: the Widgets tab keeps it', () => {
    const page = document.createElement('or-views-page') as OrViewsPage;
    page.hashRouting = true;
    expect(page.leavesBuilder('v1', '#/views/v1/edit')).toBe(false);
    expect(page.leavesBuilder('v1', '#/views/v1/edit?x=1')).toBe(false);
    expect(page.leavesBuilder('v1', '#/views')).toBe(true);
    expect(page.leavesBuilder('v1', '#/views/v1/run')).toBe(true);
    expect(page.leavesBuilder('v1', '#/views/v2/edit')).toBe(true);
    expect(page.leavesBuilder('v1', '#/map')).toBe(true);
    expect(page.leavesBuilder('v1', '#/widgets')).toBe(true);
    page.hashRouting = false;
    expect(page.leavesBuilder('v1', '#/widgets/abc')).toBe(false);
    expect(page.leavesBuilder('v1', '#/views')).toBe(true);
    expect(page.leavesBuilder('v1', '#/run/machine-overview')).toBe(true);
  });

  it('stand-alone (event mode): a hash change to the list is held while dirty, then followed', async () => {
    const views = new FakeViews();
    const v = views.add('standalone', 'Stand-alone');
    history.replaceState(null, '', `#/views/${v.id}/edit`);
    const page = document.createElement('or-views-page') as OrViewsPage;
    const session = makeSession();
    page.session = session;
    page.api = views.api;
    page.backend = makeBackend(session).backend;
    page.route = `${v.id}/edit`;
    // The stand-alone shell follows the hash with a (bubbling) hashchange listener on the window.
    const shellSaw: string[] = [];
    const shell = (): void => { shellSaw.push(location.hash); };
    window.addEventListener('hashchange', shell);
    document.body.append(page);
    await until(() => !!page.builder?.document, 4000, 'the builder');
    const builder = page.builder as OrViewBuilder;
    builder.addWidget('button');
    location.hash = '#/views';
    await until(() => builder.dialog?.kind === 'leave', 2000, 'the question');
    expect(location.hash).toBe(`#/views/${v.id}/edit`);
    // (happy-dom also fires hashchange for history.replaceState, unlike browsers: the shell only ever saw the edit route.)
    expect(shellSaw.filter((h) => h === '#/views')).toEqual([]);
    [...builder.renderRoot.querySelectorAll<HTMLButtonElement>('dialog button')].find((x) => x.textContent?.includes('Leave without saving'))?.click();
    await tick(3);
    expect(location.hash).toBe('#/views');
    expect(shellSaw).toContain('#/views');
    window.removeEventListener('hashchange', shell);
  });
});
