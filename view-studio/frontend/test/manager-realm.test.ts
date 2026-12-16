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
 * The studio inside the Manager follows the realm the Manager displays (realm source, switch handling, session
 * lifetime, Run URL, event connection), and nothing changes for users who are not super users.
 * A super user works on the displayed realm as the target realm; the notice remains only for a refusal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LitElement } from 'lit';
import { ApiClient, linkSignals } from '../src/core/api.js';
import { apiFor, isSuperUserClaims, scopedSession, TargetRealmError, type Session } from '../src/core/session.js';
import { DEFAULT_LIMITS } from '../src/core/types.js';
import { runtimeBackendFor } from '../src/runtime/backend.js';
import { sharedEventSocket } from '../src/runtime/event-socket.js';
import { findManagerApp, findStore, managerRealmSource, storeRealm, type RealmSource } from '../src/shell/manager-realm.js';
import { activeScope, ManagerStudio, retireScope, routeAfterRealmSwitch, routeNamesObject, type StudioPage } from '../src/shell/manager-studio.js';
import { standaloneRunUrl } from '../src/shell/run-window.js';
import { FakeSocket } from './runtime-fakes.js';
import { tick, until } from './builder-fakes.js';
import type { OrViewsPage } from '../src/pages/views-page.js';
import type { VsStatusPage } from '../src/ui/status-page.js';

vi.mock('../src/editor/monaco-setup.js', () => {
  throw new Error('Monaco is not loaded in unit tests');
});

const { mountManagerStudio } = await import('../src/view-studio.js');

// ---------------------------------------------------------------------------------------------------------------
// Fakes

/** The Manager's redux store as far as View Studio reads it (`state.app.realm`, `subscribe`). */
class FakeStore {
  state: { app: { realm?: string; page: string } } = { app: { realm: 'master', page: 'views' } };
  private readonly listeners = new Set<() => void>();
  getState(): unknown { return this.state; }
  subscribe(l: () => void): () => void {
    this.listeners.add(l);
    return () => { this.listeners.delete(l); };
  }
  dispatch(action: { type: string; payload?: unknown }): unknown {
    if (action.type === 'app/updateRealm') this.state = { app: { ...this.state.app, realm: action.payload as string } };
    else this.state = { app: { ...this.state.app } };
    for (const l of [...this.listeners]) l();
    return action;
  }
  get listenerCount(): number { return this.listeners.size; }
}

/** A realm source the test drives (`set` = the user picks a realm in the Manager's header). */
function fakeSource(initial: string): RealmSource & { set(realm: string): void; listeners: number } {
  let realm = initial;
  const listeners = new Set<(r: string) => void>();
  return {
    mechanism: 'store',
    current: () => realm,
    subscribe(l) {
      listeners.add(l);
      return () => { listeners.delete(l); };
    },
    set(r: string) {
      realm = r;
      for (const l of [...listeners]) l(r);
    },
    get listeners() { return listeners.size; },
  };
}

function session(realm = 'master', superUser = true): Session {
  return {
    realm, apiBase: `https://or.example/api/${realm}/view-studio`, managerApiBase: `https://or.example/api/${realm}`,
    getToken: async () => 'tok', username: 'admin', roles: [], locale: 'en', logout: () => undefined,
    can: { read: true, writeViews: true, writeWidgets: true }, limits: DEFAULT_LIMITS, superUser,
  };
}

interface Call { url: string; method: string; signal: AbortSignal | undefined }

const INFO_LIMITS = { ...DEFAULT_LIMITS };

/**
 * `fetch` of the page: records every request; `/views` lists answer `[]`; `hold` keeps answers pending. `GET /info`
 * answers for the realm the request names (`?targetRealm=`, else the path realm) as the current server does; a realm of
 * `refuse` gets 403 (the server refuses it for this sign-in), and `oldServer` answers for the path realm (an extension
 * without target realm support ignores the parameter).
 */
function stubFetch(options: { hold?: boolean; refuse?: string[]; oldServer?: boolean } = {}): { calls: Call[]; pending: Array<{ resolve(r: Response): void }> } {
  const calls: Call[] = [];
  const pending: Array<{ resolve(r: Response): void }> = [];
  vi.stubGlobal('fetch', (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, method: init.method ?? 'GET', signal: init.signal ?? undefined });
    const u = new URL(url);
    if (u.pathname.endsWith('/view-studio/info')) {
      const pathRealm = decodeURIComponent(u.pathname.split('/')[2] ?? '');
      const target = u.searchParams.get('targetRealm');
      if (target && options.refuse?.includes(target)) {
        return Promise.resolve(new Response(JSON.stringify({ error: 'FORBIDDEN', message: 'Only a super user may name a target realm' }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }));
      }
      const realm = options.oldServer ? pathRealm : target ?? pathRealm;
      return Promise.resolve(new Response(JSON.stringify({ name: 'view-studio', version: 'x', schemaVersion: 1, realm, limits: INFO_LIMITS,
        permissions: { read: true, writeViews: true, writeWidgets: true } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    if (options.hold) {
      return new Promise<Response>((resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
        pending.push({ resolve });
      });
    }
    return Promise.resolve(new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }));
  });
  return { calls, pending };
}

/** A page with an editor whose leave question the test answers (`answer`). */
class FakeStudioPage extends LitElement {
  static override properties = { route: { type: String } };
  declare route: string;
  session: Session | undefined;
  answer = true;
  asked = 0;
  constructor() {
    super();
    this.route = '';
  }
  confirmLeave(): Promise<boolean> {
    this.asked++;
    return Promise.resolve(this.answer);
  }
}
if (!customElements.get('vs-test-realm-page')) customElements.define('vs-test-realm-page', FakeStudioPage);

/**
 * The controller with a fake page. `openRealm` answers the server check of a target realm; by default the
 * server refuses every target realm, so another realm shows the notice.
 */
function fakeStudio(source: RealmSource, base: Session, route = 'line/edit',
  openRealm: (s: Session, realm: string) => Promise<Session> = (s, realm) => Promise.reject(new TargetRealmError(realm, s.signInRealm ?? s.realm, 403, undefined)),
): { studio: ManagerStudio; host: HTMLElement; pages: FakeStudioPage[] } {
  const host = document.createElement('div');
  document.body.append(host);
  const pages: FakeStudioPage[] = [];
  const studio = new ManagerStudio({
    kind: 'views', host, session: base, source, openRealm,
    mountPage: (container, s) => {
      const page = document.createElement('vs-test-realm-page') as FakeStudioPage;
      page.session = s;
      page.route = route;
      container.replaceChildren(page);
      pages.push(page);
      return page as unknown as StudioPage;
    },
    showRealmNotice: (container, displayed, signedIn) => {
      const el = document.createElement('vs-status-page') as VsStatusPage;
      el.kind = 'realm';
      el.realm = displayed;
      el.signedInRealm = signedIn;
      container.replaceChildren(el);
      return el;
    },
  });
  return { studio, host, pages };
}

beforeEach(() => {
  history.replaceState(null, '', '/manager/#/views');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
  FakeSocket.reset();
});

// ---------------------------------------------------------------------------------------------------------------

describe('realm source (Manager 1.36.0: redux store of or-app)', () => {
  it('reads state.app.realm of the store and reports each change once', () => {
    const store = new FakeStore();
    const app = { _store: store, appConfig: {} };
    const source = managerRealmSource(app, 'master');
    expect(source.mechanism).toBe('store');
    expect(source.current()).toBe('master');
    const seen: string[] = [];
    const off = source.subscribe((r) => seen.push(r));
    store.dispatch({ type: 'app/updateRealm', payload: 'tenant-a' });
    store.dispatch({ type: 'app/updatePage', payload: 'assets' }); // other state changes are not realm changes
    store.dispatch({ type: 'app/updateRealm', payload: 'master' });
    expect(seen).toEqual(['tenant-a', 'master']);
    off();
    expect(store.listenerCount).toBe(0);
    store.dispatch({ type: 'app/updateRealm', payload: 'other' });
    expect(seen).toEqual(['tenant-a', 'master']);
  });

  it('falls back to the sign-in realm while the store has no realm, and ignores names that are not realms', () => {
    const store = new FakeStore();
    store.state = { app: { page: 'views' } };
    expect(managerRealmSource({ _store: store }, 'master').current()).toBe('master');
    expect(storeRealm({ app: { realm: '../x' } })).toBeUndefined();
    expect(storeRealm({ app: { realm: 'site.north-1' } })).toBe('site.north-1');
    expect(storeRealm(undefined)).toBeUndefined();
  });

  it('finds the store under another property name, and only a redux store with an app state', () => {
    const store = new FakeStore();
    expect(findStore({ reduxStore: store })).toBe(store);
    expect(findStore({ _store: { getState: () => ({}), subscribe: () => () => undefined, dispatch: () => undefined } })).toBeUndefined();
    expect(findStore(null)).toBeUndefined();
  });

  it('polls the realm property when there is no store, cheaply and only reporting changes', () => {
    vi.useFakeTimers();
    try {
      const app: Record<string, unknown> = { _realm: 'master' };
      const source = managerRealmSource(app, 'master', { pollMs: 1000 });
      expect(source.mechanism).toBe('poll');
      const seen: string[] = [];
      const off = source.subscribe((r) => seen.push(r));
      vi.advanceTimersByTime(3000);
      expect(seen).toEqual([]);
      app['_realm'] = 'tenant-a';
      vi.advanceTimersByTime(1000);
      expect(seen).toEqual(['tenant-a']);
      off();
      app['_realm'] = 'master';
      vi.advanceTimersByTime(5000);
      expect(seen).toEqual(['tenant-a']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays on the sign-in realm when nothing can be read', () => {
    const source = managerRealmSource({}, 'tenant-a');
    expect(source.mechanism).toBe('fixed');
    expect(source.current()).toBe('tenant-a');
    expect(typeof source.subscribe(() => undefined)).toBe('function');
  });

  it('uses the or-app element handed over by manager-boot.js, else the one in the document', () => {
    const given = { _store: new FakeStore() };
    expect(findManagerApp(given)).toBe(given);
    const el = document.createElement('or-app');
    document.body.append(el);
    expect(findManagerApp(undefined)).toBe(el);
    expect(findManagerApp(null)).toBe(el);
  });
});

describe('routes after a realm switch', () => {
  it.each([
    ['views', '', ''],
    ['views', 'line/edit', ''],
    ['views', 'line/run', ''],
    ['views', 'run/line', ''],
    ['views', 'menus', 'menus'],
    ['views', 'menus/main', 'menus'],
    ['views', 'themes/dark', 'themes'],
    ['views', 'states/alarm', 'states'],
    ['views', 'localization', 'localization'],
    ['widgets', '', ''],
    ['widgets', '0b9c6a3e-1111-4c2d-9e0f-123456789abc', ''],
    ['widgets', 'libraries', 'libraries'],
  ] as const)('%s "%s" goes to "%s"', (kind, route, next) => {
    expect(routeAfterRealmSwitch(kind, route)).toBe(next);
  });

  it('knows which routes name an object or editor of the realm', () => {
    expect(routeNamesObject('views', 'line/edit')).toBe(true);
    expect(routeNamesObject('views', 'menus/main')).toBe(true);
    expect(routeNamesObject('views', 'localization')).toBe(true);
    expect(routeNamesObject('views', 'menus')).toBe(false);
    expect(routeNamesObject('views', '')).toBe(false);
    expect(routeNamesObject('widgets', 'abc')).toBe(true);
    expect(routeNamesObject('widgets', 'libraries')).toBe(false);
  });
});

describe('session lifetime', () => {
  it('detects the platform super user from the claims (master + realm role admin)', () => {
    expect(isSuperUserClaims('master', { realm_access: { roles: ['admin', 'offline_access'] } })).toBe(true);
    expect(isSuperUserClaims('master', { realm_access: { roles: ['offline_access'] } })).toBe(false);
    expect(isSuperUserClaims('tenant-a', { realm_access: { roles: ['admin'] } })).toBe(false);
    expect(isSuperUserClaims('master', undefined)).toBe(false);
  });

  it('a scoped session refuses tokens once it ended; the base session goes on', async () => {
    const base = session();
    const c = new AbortController();
    const s = scopedSession(base, c.signal);
    expect(s.realm).toBe('master');
    await expect(s.getToken()).resolves.toBe('tok');
    c.abort();
    await expect(s.getToken()).rejects.toMatchObject({ error: 'ABORTED' });
    await expect(base.getToken()).resolves.toBe('tok');
  });

  it('the API client sends nothing after its lifetime, aborts requests in flight and drops late answers', async () => {
    const c = new AbortController();
    const sent: Array<{ url: string; signal: AbortSignal | undefined }> = [];
    let release: ((r: Response) => void) | undefined;
    const fetchImpl = ((url: string, init: RequestInit) => {
      sent.push({ url, signal: init.signal ?? undefined });
      return new Promise<Response>((resolve, reject) => {
        release = resolve;
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    }) as unknown as typeof fetch;
    const api = new ApiClient({ origin: 'https://or.example', realm: 'master', getToken: async () => 'tok', fetch: fetchImpl, signal: c.signal });
    const inFlight = api.listViews();
    await until(() => sent.length === 1, 1000, 'the request');
    c.abort();
    await expect(inFlight).rejects.toMatchObject({ error: 'ABORTED' });
    expect(sent[0]?.signal?.aborted).toBe(true);
    await expect(api.listViews()).rejects.toMatchObject({ error: 'ABORTED' });
    expect(sent).toHaveLength(1);
    expect(release).toBeDefined();

    // An answer that arrives after the lifetime ended is dropped.
    const c2 = new AbortController();
    const late = new ApiClient({ origin: 'https://or.example', realm: 'master', getToken: async () => 'tok', signal: c2.signal,
      fetch: (async () => { c2.abort(); return new Response('[{"id":"x"}]', { status: 200 }); }) as unknown as typeof fetch });
    await expect(late.listViews()).rejects.toMatchObject({ error: 'ABORTED' });
  });

  it('links a request signal with the lifetime and releases the listeners', () => {
    const a = new AbortController();
    const b = new AbortController();
    const removed = vi.spyOn(b.signal, 'removeEventListener');
    const link = linkSignals(a.signal, b.signal);
    expect(link.signal?.aborted).toBe(false);
    link.release();
    expect(removed).toHaveBeenCalled();
    const link2 = linkSignals(a.signal, b.signal);
    b.abort();
    expect(link2.signal?.aborted).toBe(true);
    expect(linkSignals(undefined, a.signal).signal).toBe(a.signal);
  });

  it('apiFor carries the session lifetime', async () => {
    const calls = stubFetch().calls;
    const c = new AbortController();
    const api = apiFor(scopedSession(session(), c.signal));
    await api.listViews();
    expect(calls).toHaveLength(1);
    c.abort();
    await expect(api.listViews()).rejects.toMatchObject({ error: 'ABORTED' });
    expect(calls).toHaveLength(1);
  });

  it('a scoped session gets an event connection of its own that closes with it', async () => {
    const c = new AbortController();
    const s = scopedSession(session(), c.signal);
    const backend = runtimeBackendFor(s, { createSocket: (url) => new FakeSocket(url) });
    const hub = backend.eventSocket();
    hub.subscribe('a1', { onEvent: () => undefined });
    await until(() => FakeSocket.instances.length === 1, 1000, 'the connection');
    FakeSocket.last().open();
    c.abort();
    await until(() => FakeSocket.last().closed, 1000, 'the close');
    expect(hub.stats().listeners).toBe(0);
    // Without a test socket it is still not the page wide hub of the realm (that one keeps its first token source).
    const own = runtimeBackendFor(scopedSession(session(), new AbortController().signal)).eventSocket();
    expect(own).not.toBe(sharedEventSocket('https://or.example', 'master', async () => 'tok'));
  });
});

describe('Manager page following the displayed realm (super user)', () => {
  it('reloads the list on the realm shown, shows a notice for a realm the server refuses, and sends nothing for the old period', async () => {
    const { calls } = stubFetch({ refuse: ['tenant-a'] });
    const source = fakeSource('master');
    const host = document.createElement('div');
    document.body.append(host);
    const first = mountManagerStudio('views', host, session(), { source }) as OrViewsPage;
    expect(first.localName).toBe('or-views-page');
    await until(() => calls.some((c) => c.url === 'https://or.example/api/master/view-studio/views'), 2000, 'the list');
    const firstSession = first.session as Session;
    expect(firstSession.signal?.aborted).toBe(false);
    const before = calls.length;

    source.set('tenant-a');
    await until(() => host.querySelector('vs-status-page') !== null, 2000, 'the notice');
    expect(host.querySelector('or-views-page')).toBeNull();
    const notice = host.querySelector('vs-status-page') as VsStatusPage;
    await notice.updateComplete;
    expect(notice.kind).toBe('realm');
    const text = notice.shadowRoot?.textContent ?? '';
    expect(text).toContain('"tenant-a"');
    expect(text).toContain('"master"');
    expect(firstSession.signal?.aborted).toBe(true);
    // The only request for the refused realm is the server check; nothing of it is listed.
    const check = calls.slice(before);
    expect(check.map((c) => c.url)).toEqual(['https://or.example/api/master/view-studio/info?targetRealm=tenant-a']);
    // The old page cannot send anything any more, not even when asked to reload.
    await first.load();
    await tick(20);
    expect(calls.length).toBe(before + 1);
    expect(calls.every((c) => !c.url.includes('/api/tenant-a/'))).toBe(true);

    source.set('master');
    await until(() => host.querySelector('or-views-page') !== null, 2000, 'the page again');
    const second = host.querySelector('or-views-page') as OrViewsPage;
    expect(second).not.toBe(first);
    expect(second.session).not.toBe(firstSession);
    expect(second.session?.signal?.aborted).toBe(false);
    await until(() => calls.length > before + 1, 2000, 'the list of the new period');
    expect(calls.slice(before).every((c) => c.url.startsWith('https://or.example/api/master/'))).toBe(true);
    expect(calls.slice(before + 1).every((c) => !c.url.includes('targetRealm'))).toBe(true);
  });

  it('works on the realm shown as the target realm, on the sign-in path, and switches between realms cleanly', async () => {
    const { calls } = stubFetch();
    const source = fakeSource('master');
    const host = document.createElement('div');
    document.body.append(host);
    const first = mountManagerStudio('views', host, session(), { source }) as OrViewsPage;
    await until(() => calls.some((c) => c.url === 'https://or.example/api/master/view-studio/views'), 2000, 'the list');
    const firstSession = first.session as Session;
    const before = calls.length;

    source.set('tenant-a');
    await until(() => host.querySelector('or-views-page') !== null && host.querySelector('or-views-page') !== first, 2000, 'the page of the realm');
    const second = host.querySelector('or-views-page') as OrViewsPage;
    expect(host.querySelector('vs-status-page')).toBeNull();
    expect(firstSession.signal?.aborted).toBe(true);
    const s = second.session as Session;
    expect(s.realm).toBe('tenant-a');
    expect(s.signInRealm).toBe('master');
    await until(() => calls.some((c) => c.url === 'https://or.example/api/master/view-studio/views?targetRealm=tenant-a'), 2000, 'the list of the realm');
    const after = calls.slice(before).map((c) => c.url);
    expect(after[0]).toBe('https://or.example/api/master/view-studio/info?targetRealm=tenant-a');
    // Every request on the sign-in path, every one naming the target realm; none on the realm's own path.
    expect(after.every((u) => u.startsWith('https://or.example/api/master/view-studio/') && u.includes('targetRealm=tenant-a'))).toBe(true);
    expect(calls.every((c) => !c.url.includes('/api/tenant-a/'))).toBe(true);
    // Run of the page opens the view of that realm with the sign-in realm.
    expect(new URL(second.runUrl('line')).search).toBe('?realm=master&targetRealm=tenant-a');
    // The old page sends nothing any more.
    const count = calls.length;
    await first.load();
    await tick(20);
    expect(calls.slice(count).every((c) => c.url.includes('targetRealm=tenant-a'))).toBe(true);

    // Another target realm: the period of the first ends; the list of the next realm is loaded.
    source.set('third');
    await until(() => calls.some((c) => c.url === 'https://or.example/api/master/view-studio/views?targetRealm=third'), 2000, 'the list of the next realm');
    expect(s.signal?.aborted).toBe(true);
    const third = host.querySelector('or-views-page') as OrViewsPage;
    expect(third.session?.realm).toBe('third');

    // Back to the sign-in realm: the parameter is gone.
    const mark = calls.length;
    source.set('master');
    await until(() => calls.slice(mark).some((c) => c.url === 'https://or.example/api/master/view-studio/views'), 2000, 'the own list');
    expect(calls.slice(mark).every((c) => !c.url.includes('targetRealm'))).toBe(true);
  });

  it('an older server that ignores the target realm gets the notice, never the lists of the sign-in realm', async () => {
    const { calls } = stubFetch({ oldServer: true });
    const source = fakeSource('tenant-a');
    const host = document.createElement('div');
    document.body.append(host);
    mountManagerStudio('views', host, session(), { source });
    await until(() => host.querySelector('vs-status-page') !== null, 2000, 'the notice');
    expect(calls.map((c) => c.url)).toEqual(['https://or.example/api/master/view-studio/info?targetRealm=tenant-a']);
  });

  it('aborts the requests in flight of the old period', async () => {
    const { calls } = stubFetch({ hold: true });
    const source = fakeSource('master');
    const host = document.createElement('div');
    document.body.append(host);
    mountManagerStudio('views', host, session(), { source });
    await until(() => calls.length > 0, 2000, 'a request');
    expect(calls.every((c) => c.signal?.aborted === false)).toBe(true);
    const old = calls.slice();
    source.set('other');
    await until(() => old.every((c) => c.signal?.aborted === true), 2000, 'the abort');
  });

  it('sends a route that names an object of a refused realm back to its list', async () => {
    stubFetch({ refuse: ['other'] });
    history.replaceState(null, '', '/manager/#/views/menus/main');
    const host = document.createElement('div');
    document.body.append(host);
    mountManagerStudio('views', host, session(), { source: fakeSource('other') });
    await until(() => location.hash === '#/views/menus', 2000, 'the list route');
    history.replaceState(null, '', '/manager/#/widgets/0b9c6a3e-1111-4c2d-9e0f-123456789abc');
    const host2 = document.createElement('div');
    document.body.append(host2);
    mountManagerStudio('widgets', host2, session(), { source: fakeSource('other') });
    await until(() => location.hash === '#/widgets', 2000, 'the list route');
  });

  it('a route that names an object opens it on the target realm when the page starts there', async () => {
    const { calls } = stubFetch();
    history.replaceState(null, '', '/manager/#/views/menus/main');
    const host = document.createElement('div');
    document.body.append(host);
    mountManagerStudio('views', host, session(), { source: fakeSource('other') });
    await until(() => host.querySelector('or-views-page') !== null, 2000, 'the page');
    expect(location.hash).toBe('#/views/menus/main');
    expect(calls[0]?.url).toBe('https://or.example/api/master/view-studio/info?targetRealm=other');
  });

  it('Run of the page opens the view of the realm the page works on', async () => {
    stubFetch({ refuse: ['tenant-a'] });
    const source = fakeSource('master');
    const host = document.createElement('div');
    document.body.append(host);
    const page = mountManagerStudio('views', host, session(), { source }) as OrViewsPage;
    expect(new URL(page.runUrl('line')).search).toBe('?realm=master');
    expect(standaloneRunUrl('line', { realm: page.session?.realm ?? '' })).toBe(page.runUrl('line'));
    // Kept editor (Stay) while another realm is displayed: Run still runs the document's realm.
    page.confirmLeave = () => Promise.resolve(false);
    source.set('tenant-a');
    await until(() => host.querySelector('.vs-realm-bar') !== null, 2000, 'the bar');
    expect(new URL(page.runUrl('line')).search).toBe('?realm=master');
  });
});

describe('open editor on a realm switch', () => {
  it('asks the editor; "Stay" keeps the page on its realm with a bar, saving stays in that realm', async () => {
    const source = fakeSource('master');
    const { studio, host, pages } = fakeStudio(source, session());
    studio.start();
    const page = pages[0] as FakeStudioPage;
    page.answer = false;
    source.set('tenant-a');
    await until(() => host.querySelector('.vs-realm-bar') !== null, 1000, 'the bar');
    expect(page.asked).toBe(1);
    expect(page.isConnected).toBe(true);
    expect(studio.realm).toBe('master');
    expect(studio.pendingRealm).toBe('tenant-a');
    const bar = host.querySelector('.vs-realm-bar') as HTMLElement;
    expect(bar.textContent).toContain('realm "master"');
    expect(bar.textContent).toContain('"tenant-a"');
    // The document is saved where it was loaded from: the page's session is the one of its realm and still works.
    const s = page.session as Session;
    expect(s.realm).toBe('master');
    expect(apiFor(s).apiBase).toBe('https://or.example/api/master/view-studio');
    await expect(s.getToken()).resolves.toBe('tok');
    // A further change of the picker is not asked again; the bar names the new realm.
    source.set('third');
    await tick(5);
    expect(page.asked).toBe(1);
    expect(bar.textContent).toContain('"third"');
    // Closing the editor completes the switch.
    page.answer = true;
    page.route = '';
    await until(() => host.querySelector('vs-status-page') !== null, 1000, 'the notice');
    expect(page.isConnected).toBe(false);
    expect(host.querySelector('.vs-realm-bar')).toBeNull();
    expect(s.signal?.aborted).toBe(true);
    await expect(s.getToken()).rejects.toMatchObject({ error: 'ABORTED' });
    expect((host.querySelector('vs-status-page') as VsStatusPage).realm).toBe('third');
  });

  it('the bar switches on request, and a page left is never reused for another realm', async () => {
    const source = fakeSource('master');
    const { studio, host, pages } = fakeStudio(source, session());
    studio.start();
    const page = pages[0] as FakeStudioPage;
    page.answer = false;
    source.set('other');
    await until(() => host.querySelector('.vs-realm-bar') !== null, 1000, 'the bar');
    page.answer = true;
    (host.querySelector('.vs-realm-bar button') as HTMLButtonElement).click();
    await until(() => host.querySelector('vs-status-page') !== null, 1000, 'the notice');
    expect(page.asked).toBe(2);
    source.set('master');
    await until(() => pages.length === 2, 1000, 'a new page');
    expect(pages[1]).not.toBe(page);
    expect(pages[1]?.session).not.toBe(page.session);
  });

  it('back to the realm on show while the editor is kept: the bar goes, nothing is asked, the session goes on', async () => {
    const base = session();
    const source = fakeSource('master');
    const { studio, host, pages } = fakeStudio(source, base);
    studio.start();
    const page = pages[0] as FakeStudioPage;
    page.answer = false;
    source.set('other');
    await until(() => host.querySelector('.vs-realm-bar') !== null, 1000, 'the bar');
    // While another realm is displayed, a page mounted elsewhere would not get the kept period.
    expect(activeScope(base).session).not.toBe(page.session);
    retireScope(base);
    source.set('master');
    await tick(5);
    expect(host.querySelector('.vs-realm-bar')).toBeNull();
    expect(studio.pendingRealm).toBeUndefined();
    expect(page.session?.signal?.aborted).toBe(false);
    // The period goes on: a page mounted now shares it.
    expect(activeScope(base).session).toBe(page.session);
    // A later switch asks again.
    source.set('other');
    await until(() => page.asked === 2, 1000, 'the second question');
  });

  it('"Leave" removes the page at once and ends its period', async () => {
    const base = session();
    const source = fakeSource('master');
    const { studio, host, pages } = fakeStudio(source, base);
    studio.start();
    const page = pages[0] as FakeStudioPage;
    source.set('other');
    await until(() => host.querySelector('vs-status-page') !== null, 1000, 'the notice');
    expect(page.asked).toBe(1);
    expect(page.session?.signal?.aborted).toBe(true);
    expect(location.hash).toBe('#/views');
    retireScope(base);
  });

  it('an editor kept on a target realm stays bound to that realm with the bar, and follows when closed', async () => {
    const base = session();
    const source = fakeSource('tenant-a');
    const opened: string[] = [];
    const { studio, host, pages } = fakeStudio(source, base, 'line/edit', (s, realm) => {
      opened.push(realm);
      return Promise.resolve({ ...s, can: { read: true, writeViews: true, writeWidgets: false } });
    });
    studio.start();
    await until(() => pages.length === 1, 1000, 'the page of the target realm');
    const page = pages[0] as FakeStudioPage;
    const s = page.session as Session;
    expect(opened).toEqual(['tenant-a']);
    expect(s.realm).toBe('tenant-a');
    expect(s.signInRealm).toBe('master');
    expect(s.can.writeWidgets).toBe(false);
    page.answer = false;
    source.set('master');
    await until(() => host.querySelector('.vs-realm-bar') !== null, 1000, 'the bar');
    expect(studio.realm).toBe('tenant-a');
    const bar = host.querySelector('.vs-realm-bar') as HTMLElement;
    expect(bar.textContent).toContain('realm "tenant-a"');
    // Saving goes on in the realm of the document: on the sign-in path, naming the target realm.
    expect(apiFor(s).wireUrl(`${apiFor(s).apiBase}/views`)).toBe('https://or.example/api/master/view-studio/views?targetRealm=tenant-a');
    await expect(s.getToken()).resolves.toBe('tok');
    // The kept period is not handed to a new page of the target realm.
    expect(activeScope(base, 'tenant-a').session).not.toBe(s);
    page.answer = true;
    page.route = '';
    await until(() => pages.length === 2, 1000, 'the page of the sign-in realm');
    expect(s.signal?.aborted).toBe(true);
    expect(pages[1]?.session?.realm).toBe('master');
    expect(pages[1]?.session?.signInRealm).toBeUndefined();
    retireScope(base);
  });

  it('the realm is checked once per period, and a refusal never mounts a page', async () => {
    const base = session();
    const source = fakeSource('master');
    let checks = 0;
    const { studio, host, pages } = fakeStudio(source, base, '', (s, realm) => {
      checks++;
      return realm === 'closed' ? Promise.reject(new TargetRealmError(realm, 'master', 403, undefined)) : Promise.resolve(s);
    });
    studio.start();
    source.set('closed');
    await until(() => host.querySelector('vs-status-page') !== null, 1000, 'the notice');
    expect(pages).toHaveLength(1);
    expect(checks).toBe(1);
    source.set('open');
    await until(() => pages.length === 2, 1000, 'the page');
    expect(pages[1]?.session?.realm).toBe('open');
    expect(checks).toBe(2);
    retireScope(base);
  });

  it('stops following when the Manager removes the page', async () => {
    const source = fakeSource('master');
    const { studio, host } = fakeStudio(source, session());
    studio.start();
    expect(source.listeners).toBe(1);
    host.remove();
    await until(() => source.listeners === 0, 1000, 'the unsubscribe');
  });
});

describe('users without the realm picker', () => {
  it('a user who is not a super user gets the page exactly as before: no realm source, the session itself', () => {
    stubFetch();
    const source = fakeSource('master');
    const subscribe = vi.spyOn(source, 'subscribe');
    const s = session('tenant-a', false);
    const host = document.createElement('div');
    document.body.append(host);
    const page = mountManagerStudio('views', host, s, { source }) as OrViewsPage;
    expect(page.parentElement).toBe(host);
    expect(page.session).toBe(s);
    expect(subscribe).not.toHaveBeenCalled();
    expect(host.style.display).toBe('');
  });

  it('when the Manager realm cannot be read, a super user also gets the page as before', () => {
    stubFetch();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const s = session();
    const host = document.createElement('div');
    document.body.append(host);
    const page = mountManagerStudio('views', host, s, { source: managerRealmSource({}, 'master') }) as OrViewsPage;
    expect(page.session).toBe(s);
  });
});
