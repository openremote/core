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
 * A super user of `master` works on another realm (the target realm). Every request goes to the sign-in realm's
 * API path; View Studio requests carry `?targetRealm=<realm>` (docs/api.md Conventions), platform requests name the realm
 * the platform's way, and everything realm scoped on the page (storage keys, run links, dialogs) uses the target realm.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../src/core/api.js';
import {
  apiFor, openTargetRealm, resolveTargetRealm, signInRealmOf, targetRealmOf, TargetRealmError, targetSession, type Session,
} from '../src/core/session.js';
import { DEFAULT_LIMITS } from '../src/core/types.js';
import { runtimeBackendFor, type RuntimeSession } from '../src/runtime/backend.js';
import { createDataSource } from '../src/runtime/data-sources.js';
import type { DataSourceDefinition, SourceType } from '../src/runtime/document.js';
import { EventSocketHub, sharedEventSocket, subscribeMessage } from '../src/runtime/event-socket.js';
import { localeStorageKey, Presentation, themeStorageKey, type StorageLike } from '../src/runtime/presentation.js';
import { Scope } from '../src/runtime/scope.js';
import { isReservedKey } from '../src/runtime/navigation.js';
import { RESERVED_RUN_PARAMETERS } from '../src/shell/routes.js';
import { RESERVED_PARAMS as MENU_RESERVED } from '../src/menus/model.js';
import { RESERVED_PARAMS as VIEW_RESERVED } from '../src/builder/model/structure.js';
import { openRunWindow, runRealms, standaloneRunUrl } from '../src/shell/run-window.js';
import { FakeDocument, FakeServer, FakeSocket, timerEnvironment } from './runtime-fakes.js';

const ORIGIN = 'https://or.example';

function fetchRecorder(body = '[]', headers: Record<string, string> = { 'Content-Type': 'application/json' }) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = vi.fn<typeof fetch>((input, init = {}) => {
    calls.push({ url: String(input), init });
    return Promise.resolve(new Response(body, { status: 200, headers }));
  });
  return { calls, fetchImpl };
}

function targetClient(fetchImpl: typeof fetch, createXhr?: () => XMLHttpRequest): ApiClient {
  return new ApiClient({ origin: ORIGIN, realm: 'tenant-a', signInRealm: 'master', getToken: () => Promise.resolve('tok'),
    fetch: fetchImpl, ...(createXhr ? { createXhr } : {}) });
}

function session(realm = 'master'): Session {
  return {
    realm, apiBase: `${ORIGIN}/api/${realm}/view-studio`, managerApiBase: `${ORIGIN}/api/${realm}`,
    getToken: async () => 'tok', username: 'admin', roles: [], locale: 'en', logout: () => undefined,
    can: { read: true, writeViews: true, writeWidgets: true }, limits: DEFAULT_LIMITS, superUser: true,
  };
}

beforeEach(() => FakeSocket.reset());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------------------------------------------

describe('ApiClient on a target realm', () => {
  it('calls the sign-in realm path and names the target realm on every View Studio call', async () => {
    const { calls, fetchImpl } = fetchRecorder();
    const api = targetClient(fetchImpl);
    expect(api.apiBase).toBe(`${ORIGIN}/api/master/view-studio`);
    expect(api.targetRealm).toBe('tenant-a');
    await api.listViews({ q: 'line a+b:c' });
    await api.listWidgets();
    await api.listLibraries();
    await api.importMap();
    await api.listMenus();
    expect(calls.map((c) => c.url)).toEqual([
      `${ORIGIN}/api/master/view-studio/views?q=line+a%2Bb%3Ac&targetRealm=tenant-a`,
      `${ORIGIN}/api/master/view-studio/widgets?targetRealm=tenant-a`,
      `${ORIGIN}/api/master/view-studio/libraries?targetRealm=tenant-a`,
      `${ORIGIN}/api/master/view-studio/importmap.json?targetRealm=tenant-a`,
      `${ORIGIN}/api/master/view-studio/menus?targetRealm=tenant-a`,
    ]);
    expect((calls[0]?.init.headers as Record<string, string>)['Authorization']).toBe('Bearer tok');
  });

  it('wireUrl: moves a URL written for the target realm, keeps other query entries byte for byte, never doubles the parameter', () => {
    const api = targetClient(fetchRecorder().fetchImpl);
    expect(api.wireUrl('/api/tenant-a/view-studio/localization/effective?locale=de'))
      .toBe(`${ORIGIN}/api/master/view-studio/localization/effective?locale=de&targetRealm=tenant-a`);
    expect(api.wireUrl('/api/master/view-studio/libs/a%40b/1.0.0/x.js?targetRealm=tenant-a'))
      .toBe(`${ORIGIN}/api/master/view-studio/libs/a%40b/1.0.0/x.js?targetRealm=tenant-a`);
    expect(api.wireUrl('/api/master/view-studio/views?a=x+y%3A&targetRealm=evil&targetRealm=other'))
      .toBe(`${ORIGIN}/api/master/view-studio/views?a=x+y%3A&targetRealm=tenant-a`);
    expect(api.wireUrl('/api/master/view-studio')).toBe(`${ORIGIN}/api/master/view-studio?targetRealm=tenant-a`);
    // Not View Studio: unchanged (a platform path of the target realm is refused by the platform, never redirected).
    expect(api.wireUrl('/api/tenant-a/asset/a1')).toBe(`${ORIGIN}/api/tenant-a/asset/a1`);
    expect(api.wireUrl('/api/master/asset/a1')).toBe(`${ORIGIN}/api/master/asset/a1`);
    // A path that only starts like View Studio is not View Studio.
    expect(api.wireUrl('/api/master/view-studiox/a')).toBe(`${ORIGIN}/api/master/view-studiox/a`);
    // Same realm: nothing added.
    const own = new ApiClient({ origin: ORIGIN, realm: 'master', getToken: async () => 'tok' });
    expect(own.targetRealm).toBeUndefined();
    expect(own.wireUrl('/api/master/view-studio/views?targetRealm=x')).toBe(`${ORIGIN}/api/master/view-studio/views?targetRealm=x`);
    expect(new ApiClient({ origin: ORIGIN, realm: 'master', signInRealm: 'master', getToken: async () => 'tok' }).targetRealm).toBeUndefined();
  });

  it('adds the target realm to module and library texts, the raw ZIP upload and the bundle download', async () => {
    const { calls, fetchImpl } = fetchRecorder('{}', { 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="b.vsbundle.zip"' });
    const api = targetClient(fetchImpl);
    await api.fetchText('/api/tenant-a/view-studio/widgets/w1/module.js');
    await api.fetchText(`${ORIGIN}/api/master/view-studio/libs/echarts/5.5.0/echarts.min.js?targetRealm=tenant-a`, '"e1"');
    await api.importPlan(new Blob(['PK']), { mode: 'skip' });
    await api.importBundle(new Blob(['PK']));
    const exported = await api.exportBundle({ name: 'b', roots: [] } as unknown as Parameters<ApiClient['exportBundle']>[0]);
    expect(exported.fileName).toBe('b.vsbundle.zip');
    const urls = calls.map((c) => c.url);
    expect(urls[0]).toBe(`${ORIGIN}/api/master/view-studio/widgets/w1/module.js?targetRealm=tenant-a`);
    expect(urls[1]).toBe(`${ORIGIN}/api/master/view-studio/libs/echarts/5.5.0/echarts.min.js?targetRealm=tenant-a`);
    expect(urls[2]).toMatch(/^https:\/\/or\.example\/api\/master\/view-studio\/import\/plan\?.*mode=skip.*&targetRealm=tenant-a$/);
    expect(urls[3]).toBe(`${ORIGIN}/api/master/view-studio/import?targetRealm=tenant-a`);
    expect(urls[4]).toBe(`${ORIGIN}/api/master/view-studio/export?targetRealm=tenant-a`);
    expect(calls[2]?.init.body).toBeInstanceOf(Blob);
  });

  it('the library upload (XMLHttpRequest) names the target realm', async () => {
    const opened: string[] = [];
    class Xhr {
      status = 201;
      responseText = '{"id":"l1"}';
      upload: { onprogress?: unknown } = {};
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      onloadend: (() => void) | null = null;
      open(_m: string, url: string) { opened.push(url); }
      setRequestHeader() { /* recorded elsewhere */ }
      abort() { /* not used */ }
      send() { setTimeout(() => { this.onload?.(); this.onloadend?.(); }, 0); }
    }
    const api = targetClient(fetchRecorder().fetchImpl, () => new Xhr() as unknown as XMLHttpRequest);
    await api.uploadLibrary({ packageName: 'echarts', version: '5.5.0', fileName: 'echarts.min.js', format: 'ESM', body: new Blob(['x']) } as Parameters<ApiClient['uploadLibrary']>[0]);
    expect(opened).toEqual([`${ORIGIN}/api/master/view-studio/libraries/echarts/5.5.0/echarts.min.js?format=ESM&targetRealm=tenant-a`]);
  });

  it('platform calls: asset query names the realm, roles of the realm by path parameter, own roles of the sign-in', async () => {
    const { calls, fetchImpl } = fetchRecorder();
    const api = targetClient(fetchImpl);
    await api.findAssets('press', 5);
    await api.assetsByIds(['a1']);
    await api.realmClientRoles();
    await api.ownClientRoles();
    expect(calls.map((c) => c.url)).toEqual([
      `${ORIGIN}/api/master/asset/query`,
      `${ORIGIN}/api/master/asset/query`,
      `${ORIGIN}/api/master/user/tenant-a/openremote/roles`,
      `${ORIGIN}/api/master/user/userRoles/openremote`,
    ]);
    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({ realm: { name: 'tenant-a' }, limit: 5 });
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({ ids: ['a1'], select: { attributes: [] }, realm: { name: 'tenant-a' } });
    // On the own realm the query stays as before (no realm member).
    const own = fetchRecorder();
    await new ApiClient({ origin: ORIGIN, realm: 'tenant-a', getToken: async () => 'tok', fetch: own.fetchImpl }).assetsByIds(['a1']);
    expect(own.calls[0]?.url).toBe(`${ORIGIN}/api/tenant-a/asset/query`);
    expect(JSON.parse(String(own.calls[0]?.init.body))).toEqual({ ids: ['a1'], select: { attributes: [] } });
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('session bound to (sign-in realm, target realm)', () => {
  it('targetSession, the realm helpers and apiFor', () => {
    const base = session();
    expect(targetSession(base, 'master')).toBe(base);
    const s = targetSession(base, 'tenant-a');
    expect(s.realm).toBe('tenant-a');
    expect(s.signInRealm).toBe('master');
    expect(signInRealmOf(s)).toBe('master');
    expect(targetRealmOf(s)).toBe('tenant-a');
    expect(targetRealmOf(base)).toBeUndefined();
    const back = targetSession(s, 'master');
    expect(back.realm).toBe('master');
    expect('signInRealm' in back).toBe(false);
    expect(() => targetSession(base, 'bad realm/x')).toThrow(/not a realm name/);
    const api = apiFor(s);
    expect(api.realm).toBe('tenant-a');
    expect(api.signInRealm).toBe('master');
    expect(api.apiBase).toBe(`${ORIGIN}/api/master/view-studio`);
  });

  it('resolveTargetRealm reads ?targetRealm= when it is a realm name', () => {
    expect(resolveTargetRealm('?realm=master&targetRealm=tenant-a')).toBe('tenant-a');
    expect(resolveTargetRealm('?realm=master')).toBeUndefined();
    expect(resolveTargetRealm('?targetRealm=a%2Fb')).toBeUndefined();
    expect(resolveTargetRealm('?targetRealm=')).toBeUndefined();
  });

  it('openTargetRealm: the server must answer for that realm; its permissions become the session\'s', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', (input: string) => {
      urls.push(String(input));
      const target = new URL(String(input)).searchParams.get('targetRealm');
      if (target === 'closed') return Promise.resolve(new Response('{"error":"FORBIDDEN","message":"no"}', { status: 403 }));
      const realm = target === 'old' ? 'master' : target;
      return Promise.resolve(new Response(JSON.stringify({ realm, limits: { viewsPerRealm: 7 }, permissions: { read: true, writeViews: true, writeWidgets: false } }), { status: 200 }));
    });
    const s = await openTargetRealm(session(), 'tenant-a');
    expect(urls).toEqual([`${ORIGIN}/api/master/view-studio/info?targetRealm=tenant-a`]);
    expect(s.realm).toBe('tenant-a');
    expect(s.signInRealm).toBe('master');
    expect(s.can).toEqual({ read: true, writeViews: true, writeWidgets: false });
    expect(s.limits.viewsPerRealm).toBe(7);
    await expect(openTargetRealm(session(), 'closed')).rejects.toBeInstanceOf(TargetRealmError);
    await expect(openTargetRealm(session(), 'closed')).rejects.toMatchObject({ status: 403, realm: 'closed', signInRealm: 'master' });
    // An older extension ignores the parameter and answers for master: refused, nothing of master is shown instead.
    await expect(openTargetRealm(session(), 'old')).rejects.toBeInstanceOf(TargetRealmError);
    // The sign-in realm needs no check.
    const before = urls.length;
    expect((await openTargetRealm(session(), 'master')).realm).toBe('master');
    expect(urls.length).toBe(before);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('Run on a target realm', () => {
  it('run links carry the sign-in realm and the target realm as separate parameters', () => {
    const base = 'https://or.example/view-studio/';
    expect(runRealms(undefined)).toEqual({});
    expect(runRealms(session())).toEqual({ realm: 'master' });
    expect(runRealms(targetSession(session(), 'tenant-a'))).toEqual({ realm: 'master', targetRealm: 'tenant-a' });
    expect(standaloneRunUrl('line', { base, ...runRealms(targetSession(session(), 'tenant-a')) }))
      .toBe('https://or.example/view-studio/?realm=master&targetRealm=tenant-a#/run/line');
    expect(standaloneRunUrl('line', { base, realm: 'master', targetRealm: 'master' })).toBe('https://or.example/view-studio/?realm=master#/run/line');
    expect(standaloneRunUrl('line', { base, targetRealm: 'x' })).toBe('https://or.example/view-studio/#/run/line');
    expect(standaloneRunUrl('line', { base, debug: true, realm: 'master', targetRealm: 'site.north' }))
      .toBe('https://or.example/view-studio/?realm=master&targetRealm=site.north#/run/line?debug=1');
  });

  it('openRunWindow opens the link with both realms', () => {
    const open = vi.fn(() => null);
    openRunWindow('line', { win: { open } as unknown as Window, realm: 'master', targetRealm: 'tenant-a' });
    expect(String((open.mock.calls.at(-1) as unknown as [string])[0])).toContain('?realm=master&targetRealm=tenant-a#/run/line');
  });

  it('targetRealm is reserved like lang in every validator of the client', () => {
    expect(isReservedKey('targetRealm')).toBe(true);
    expect(RESERVED_RUN_PARAMETERS).toContain('targetRealm');
    expect([...MENU_RESERVED]).toContain('targetRealm');
    expect([...VIEW_RESERVED]).toContain('targetRealm');
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('runtime on a target realm', () => {
  function runtimeSession(signal?: AbortSignal): RuntimeSession {
    const s = targetSession(session(), 'tenant-a');
    return { ...s, ...(signal ? { signal } : {}) };
  }

  it('event subscriptions: the connection names the sign-in realm, every asset filter the target realm', async () => {
    const c = new AbortController();
    const backend = runtimeBackendFor(runtimeSession(c.signal), { createSocket: (url) => new FakeSocket(url) });
    expect(backend.signInRealm).toBe('master');
    const hub = backend.eventSocket();
    hub.subscribe('a1', { onEvent: () => undefined });
    await vi.waitFor(() => expect(FakeSocket.instances.length).toBe(1));
    const socket = FakeSocket.last();
    expect(new URL(socket.url).searchParams.get('Realm')).toBe('master');
    socket.open();
    await vi.waitFor(() => expect(socket.sent.some((f) => f.startsWith('SUBSCRIBE:'))).toBe(true));
    const frame = JSON.parse((socket.sent.find((f) => f.startsWith('SUBSCRIBE:')) as string).substring('SUBSCRIBE:'.length)) as { filter: Record<string, unknown> };
    expect(frame.filter).toMatchObject({ filterType: 'asset', assetIds: ['a1'], realm: 'tenant-a' });
    c.abort();
  });

  it('subscribeMessage names the realm only when asked; page wide hubs are kept per target realm', () => {
    expect((subscribeMessage('s1', 'a1') as { filter: unknown }).filter).toEqual({ filterType: 'asset', assetIds: ['a1'] });
    expect((subscribeMessage('s1', 'a1', ['x'], 'tenant-a') as { filter: unknown }).filter)
      .toEqual({ filterType: 'asset', assetIds: ['a1'], realm: 'tenant-a', attributeNames: ['x'] });
    const token = async (): Promise<string> => 'tok';
    const own = sharedEventSocket('https://p5f.example', 'master', token);
    const target = sharedEventSocket('https://p5f.example', 'master', token, 'tenant-a');
    expect(target).not.toBe(own);
    expect(sharedEventSocket('https://p5f.example', 'master', token, 'tenant-a')).toBe(target);
    expect(sharedEventSocket('https://p5f.example', 'master', token)).toBe(own);
  });

  it('view requests of the runtime (presentation) go to the sign-in path with the target realm; storage keys use the target realm', async () => {
    const server = new FakeServer();
    const backend = runtimeBackendFor(runtimeSession(), { fetch: server.fetch });
    const store = new Map<string, string>();
    const storage: StorageLike = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: (k) => { store.delete(k); } };
    const p = new Presentation({ backend, realm: 'tenant-a', storage, managerLanguage: 'en', browserLanguage: 'en' });
    await p.setLocale('de');
    p.themes.setOverride('dark');
    expect([...store.keys()].sort()).toEqual([localeStorageKey('tenant-a'), themeStorageKey('tenant-a')].sort());
    expect(localeStorageKey('tenant-a')).toBe('view-studio:locale:tenant-a');
    await p.ready();
    expect(server.calls.length).toBeGreaterThan(0);
    expect(server.calls.every((c) => c.url.startsWith('/api/master/view-studio/') && c.url.endsWith('targetRealm=tenant-a'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('data sources on a target realm', () => {
  function def(type: SourceType, patch: Partial<DataSourceDefinition> = {}): DataSourceDefinition {
    return { Id: 'ds', SourceType: type, Config: {}, AutoLoad: false, LiveWebSocket: false, RefreshIntervalSec: 0, Parameters: {}, ...patch };
  }

  /** `signInRealm` null: signed in to the realm itself. */
  function harness(definition: DataSourceDefinition, server: FakeServer, signIn: string | null = 'master') {
    const signInRealm = signIn ?? undefined;
    const api = new ApiClient({ origin: ORIGIN, realm: 'tenant-a', ...(signInRealm ? { signInRealm } : {}), getToken: () => Promise.resolve('tok'), fetch: server.fetch });
    const outputs = new Map<string, unknown>();
    const events: Array<[string, unknown]> = [];
    const doc = new FakeDocument();
    const env = timerEnvironment({ document: doc as unknown as Document, now: () => 1_000_000 });
    const hub = new EventSocketHub({ endpoint: 'wss://or.example/websocket/events', realm: 'master', filterRealm: 'tenant-a',
      getToken: () => Promise.resolve('tok'), createSocket: (url) => new FakeSocket(url), env, log: () => undefined });
    const source = createDataSource('Src', definition, {
      realm: 'tenant-a', signInRealm, scope: new Scope(env),
      request: (method, url, body, signal) => api.request(method, url, { ...(body !== undefined ? { body } : {}), ...(signal ? { signal } : {}) }),
      write: (name, value) => { outputs.set(name, value); },
      emit: (event, payload) => { events.push([event, payload]); },
      socket: () => hub,
      isHidden: () => false,
      now: () => 1_000_000,
      warn: () => undefined,
    });
    source.init();
    return { source, outputs, events };
  }

  it('ASSET_QUERY: on the sign-in path, naming the target realm', async () => {
    const server = new FakeServer().on('POST', /asset\/query$/, { body: [] });
    const h = harness(def('ASSET_QUERY', { Config: { assetTypes: ['ThingAsset'] } }), server);
    await h.source.execute();
    expect(server.calls[0]?.url).toBe('/api/master/asset/query');
    expect(server.calls[0]?.body).toMatchObject({ types: ['ThingAsset'], realm: { name: 'tenant-a' } });
  });

  it('asset read, datapoints and attribute write: on the sign-in path by asset id', async () => {
    const server = new FakeServer()
      .on('GET', /\/asset\/a1$/, { body: { id: 'a1', realm: 'tenant-a', attributes: {} } })
      .on('GET', /\/asset\/a2$/, { body: { id: 'a2', realm: 'elsewhere', attributes: {} } })
      .on('POST', /\/asset\/datapoint\/a1\/t$/, { body: [] })
      .on('PUT', /\/asset\/a1\/attribute\/t$/, { status: 204 });
    const read = harness(def('ASSET_ATTRIBUTES', { Config: { assetId: 'a1' } }), server);
    await read.source.execute();
    const points = harness(def('ASSET_DATAPOINTS', { Config: { assetId: 'a1', attributeName: 't' } }), server);
    await points.source.execute();
    const write = harness(def('ATTRIBUTE_WRITE', { Config: { assetId: 'a1', attributeName: 't' } }), server);
    write.source.setParameter('value', 1);
    await write.source.execute();
    expect(server.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /api/master/asset/a1', 'POST /api/master/asset/datapoint/a1/t', 'PUT /api/master/asset/a1/attribute/t',
    ]);
    // An asset of another realm is not shown, although a super user could read it on this path.
    const other = harness(def('ASSET_ATTRIBUTES', { Config: { assetId: 'a2' } }), server);
    await other.source.execute();
    expect(other.events.map((e) => e[0])).toEqual(['Failed']);
    expect(String(other.outputs.get('error'))).toContain('not an asset of realm tenant-a');
  });

  it('CUSTOM_REST refuses to run with a clear message, and sends nothing', async () => {
    const server = new FakeServer();
    const h = harness(def('CUSTOM_REST', { Config: { path: '/api/tenant-a/ext/orders' } }), server);
    await h.source.execute();
    expect(server.calls).toHaveLength(0);
    expect(h.events.map((e) => e[0])).toEqual(['Failed']);
    expect(String(h.outputs.get('error'))).toMatch(/CUSTOM_REST data source cannot run while you work on realm tenant-a with the sign-in of realm master/);
    // Signed in to the realm itself it runs as before.
    const ok = new FakeServer().on('GET', /\/api\/tenant-a\/ext\/orders$/, { body: { items: [] } });
    const own = harness(def('CUSTOM_REST', { Config: { path: '/api/tenant-a/ext/orders' } }), ok, null);
    await own.source.execute();
    expect([own.events, own.outputs.get('error')]).toEqual([[['Loaded', { source: 'Src' }]], '']);
    expect(ok.calls.map((c) => c.url)).toEqual(['/api/tenant-a/ext/orders']);
  });
});
