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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../src/core/api.js';
import { AssetAttributesSource, AssetQuerySource, LiveBuffer, QUERY_LIVE_MAX_ASSETS, createDataSource, shareStructure, whereConditions, whereMatches, type DataSource } from '../src/runtime/data-sources.js';
import type { DataSourceDefinition, SourceType } from '../src/runtime/document.js';
import { EventSocketHub } from '../src/runtime/event-socket.js';
import { Scope } from '../src/runtime/scope.js';
import { FakeDocument, FakeServer, FakeSocket, timerEnvironment } from './runtime-fakes.js';

const ORIGIN = 'https://or.example';
const REALM = 'master';

interface Harness {
  source: DataSource;
  outputs: Map<string, unknown>;
  /** Every write, in order. */
  writes: Array<[string, unknown]>;
  events: Array<[string, unknown]>;
  server: FakeServer;
  scope: Scope;
  hub: EventSocketHub;
  doc: FakeDocument;
  /** Messages of `host.warn`. */
  warnings: string[];
}

function def(type: SourceType, patch: Partial<DataSourceDefinition> = {}): DataSourceDefinition {
  return { Id: 'ds', SourceType: type, Config: {}, AutoLoad: false, LiveWebSocket: false, RefreshIntervalSec: 0, Parameters: {}, ...patch };
}

function harness(definition: DataSourceDefinition, server = new FakeServer(), clock: () => number = () => 1_000_000,
  live = true): Harness {
  const api = new ApiClient({ origin: ORIGIN, realm: REALM, getToken: () => Promise.resolve('tok'), fetch: server.fetch });
  const outputs = new Map<string, unknown>();
  const writes: Array<[string, unknown]> = [];
  const events: Array<[string, unknown]> = [];
  const warnings: string[] = [];
  const doc = new FakeDocument();
  const env = timerEnvironment({ document: doc as unknown as Document, now: clock });
  const scope = new Scope(env);
  const hub = new EventSocketHub({
    endpoint: 'wss://or.example/websocket/events', realm: REALM, getToken: () => Promise.resolve('tok'),
    createSocket: (url) => new FakeSocket(url), env, log: () => undefined,
  });
  const source = createDataSource('Src', definition, {
    realm: REALM,
    scope,
    request: (method, url, body, signal) => {
      const options: { body?: unknown; signal?: AbortSignal } = { signal };
      if (body !== undefined) options.body = body;
      return api.request(method, url, options);
    },
    write: (name, value) => { outputs.set(name, value); writes.push([name, value]); },
    emit: (event, payload) => { events.push([event, payload]); },
    socket: () => (live ? hub : undefined),
    isHidden: () => doc.visibilityState === 'hidden',
    now: clock,
    warn: (m) => { warnings.push(m); },
  });
  source.init();
  return { source, outputs, writes, events, server, scope, hub, doc, warnings };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => FakeSocket.reset());

describe('ASSET_QUERY', () => {
  it('builds the asset query from Config and parameters and maps the rows', async () => {
    const server = new FakeServer().on('POST', /\/api\/master\/asset\/query$/, {
      body: [
        { id: 'a1', name: 'Press', type: 'ThingAsset', parentId: 'p', createdOn: 5, attributes: { temperature: { name: 'temperature', value: 21, timestamp: 9 }, notes: { value: 'x' } } },
        { id: 'a2', name: 'Lathe', type: 'ThingAsset', createdOn: 6, attributes: {} },
      ],
    });
    const h = harness(def('ASSET_QUERY', { Config: { assetTypes: ['ThingAsset'], recursive: true, attributes: ['temperature'], limit: 50 } }), server);
    h.source.setParameter('parentId', 'p');
    h.source.setParameter('namePattern', 'ess');
    await h.source.execute();
    expect(server.calls[0]?.body).toEqual({
      types: ['ThingAsset'], parents: [{ id: 'p' }], recursive: true,
      names: [{ predicateType: 'string', match: 'CONTAINS', value: 'ess', caseSensitive: false }],
      select: { attributes: ['temperature'] }, limit: 50,
    });
    expect(h.outputs.get('rows')).toEqual([
      { temperature: 21, id: 'a1', name: 'Press', type: 'ThingAsset', parentId: 'p', createdOn: 5 },
      { temperature: null, id: 'a2', name: 'Lathe', type: 'ThingAsset', parentId: null, createdOn: 6 },
    ]);
    expect(h.outputs.get('count')).toBe(2);
    expect(h.outputs.get('loading')).toBe(false);
    expect(h.outputs.get('loadedAt')).toBe(1_000_000);
    expect(h.events).toEqual([['Loaded', { source: 'Src' }]]);
  });

  it('nameMatch exact / startsWith, orderBy name or createdOn with descending; defaults as before', async () => {
    const server = new FakeServer().on('POST', /asset\/query$/, { body: [] });
    const body = async (config: Record<string, unknown>): Promise<unknown> => {
      const h = harness(def('ASSET_QUERY', { Config: config }), server);
      h.source.setParameter('namePattern', 'Pre');
      await h.source.execute();
      return server.calls.at(-1)?.body;
    };
    expect(await body({ nameMatch: 'exact' })).toEqual({ names: [{ predicateType: 'string', match: 'EXACT', value: 'Pre', caseSensitive: false }] });
    expect(await body({ nameMatch: 'startsWith', orderBy: 'name' }))
      .toEqual({ names: [{ predicateType: 'string', match: 'BEGIN', value: 'Pre', caseSensitive: false }], orderBy: { property: 'NAME', descending: false } });
    expect(await body({ nameMatch: 'regex', orderBy: 'createdOn', orderDescending: true }))
      .toEqual({ names: [{ predicateType: 'string', match: 'CONTAINS', value: 'Pre', caseSensitive: false }], orderBy: { property: 'CREATED_ON', descending: true } });
    expect(await body({ orderBy: 'type' })).toEqual({ names: [{ predicateType: 'string', match: 'CONTAINS', value: 'Pre', caseSensitive: false }] });
  });

  it('Config.where keeps the matching rows in the browser; count follows', async () => {
    const server = new FakeServer().on('POST', /asset\/query$/, { body: [
      { id: 'a1', name: 'Press', type: 'T', attributes: { temperature: { value: 21 }, mode: { value: 'Auto' } } },
      { id: 'a2', name: 'Lathe', type: 'T', attributes: { temperature: { value: '35' }, mode: { value: 'manual' } } },
      { id: 'a3', name: 'Mill', type: 'T', attributes: { temperature: { value: null }, mode: { value: 'auto' } } },
    ] });
    const h = harness(def('ASSET_QUERY', { Config: { where: [{ attribute: 'temperature', op: 'gte', value: 21 }, { attribute: 'mode', op: 'contains', value: 'AUTO' }] } }), server);
    await h.source.execute();
    expect((h.outputs.get('rows') as Array<{ id: string }>).map((r) => r.id)).toEqual(['a1']);
    expect(h.outputs.get('count')).toBe(1);
    expect(server.calls[0]?.body).toEqual({});
    // The helpers: one object or a list; invalid entries are left out.
    expect(whereConditions({ attribute: 'x', op: 'eq', value: 1 })).toEqual([{ attribute: 'x', op: 'eq', value: 1 }]);
    expect(whereConditions([{ attribute: 'x', op: 'like' }, { op: 'eq' }, 'x'])).toEqual([]);
    const row = { n: 5, s: 'b', t: '10', z: null };
    expect(['eq', 'ne', 'lt', 'lte', 'gt', 'gte'].map((op) => whereMatches(row, { attribute: 'n', op, value: '5' }))).toEqual([true, false, false, true, false, true]);
    expect(whereMatches(row, { attribute: 't', op: 'gt', value: 9 })).toBe(true);
    expect(whereMatches(row, { attribute: 's', op: 'lt', value: 'c' })).toBe(true);
    expect(whereMatches(row, { attribute: 'z', op: 'ne', value: 1 })).toBe(true);
    expect(whereMatches(row, { attribute: 'z', op: 'gt', value: 1 })).toBe(false);
    expect(whereMatches(row, { attribute: 'missing', op: 'eq', value: null })).toBe(true);
  });

  it('latest wins: a second call aborts the request in flight', async () => {
    const server = new FakeServer();
    server.on('POST', /asset\/query/, { body: [{ id: 'new', name: 'New', type: 'T', createdOn: 1 }] });
    const first = server.hold('POST', /asset\/query/);
    const h = harness(def('ASSET_QUERY'), server);
    const p1 = h.source.execute();
    await flush();
    expect(h.outputs.get('loading')).toBe(true);
    const p2 = h.source.execute();
    await Promise.all([p1, p2]);
    expect(server.calls).toHaveLength(2);
    expect(server.calls[0]?.aborted).toBe(true);
    first.resolve({ body: [{ id: 'old' }] });
    await flush();
    expect((h.outputs.get('rows') as Array<{ id: string }>).map((r) => r.id)).toEqual(['new']);
    expect(h.events.map((e) => e[0])).toEqual(['Loaded']);
    expect(h.outputs.get('loading')).toBe(false);
    expect(server.open).toBe(0);
  });

  it('keeps the previous data on failure and reports Failed', async () => {
    const server = new FakeServer().on('POST', /asset\/query/, { body: [{ id: 'a1', name: 'A' }] });
    const h = harness(def('ASSET_QUERY'), server);
    await h.source.execute();
    server.on('POST', /asset\/query/, { status: 500, body: { error: 'BOOM', message: 'database down' } });
    await h.source.execute();
    expect((h.outputs.get('rows') as unknown[]).length).toBe(1);
    expect(h.outputs.get('error')).toBe('database down');
    expect(h.source.lastError).toBe('database down');
    expect(h.events.map((e) => e[0])).toEqual(['Loaded', 'Failed']);
    server.on('POST', /asset\/query/, { body: [] });
    await h.source.execute();
    expect(h.outputs.get('error')).toBe('');
  });

  it('a refresh with unchanged data keeps the identity of rows; a changed row is the only new object', async () => {
    const answer = (temperature: number) => ({ body: [
      { id: 'a1', name: 'Press', type: 'T', createdOn: 1, attributes: { temperature: { value: temperature } } },
      { id: 'a2', name: 'Lathe', type: 'T', createdOn: 2, attributes: { temperature: { value: 30 } } },
    ] });
    const server = new FakeServer().on('POST', /asset\/query/, answer(20));
    const h = harness(def('ASSET_QUERY'), server);
    await h.source.execute();
    const first = h.outputs.get('rows') as Array<Record<string, unknown>>;
    await h.source.execute();
    expect(h.outputs.get('rows')).toBe(first);
    server.on('POST', /asset\/query/, answer(21));
    await h.source.execute();
    const third = h.outputs.get('rows') as Array<Record<string, unknown>>;
    expect(third).not.toBe(first);
    expect(third[0]).toEqual({ temperature: 21, id: 'a1', name: 'Press', type: 'T', parentId: null, createdOn: 1 });
    expect(third[1]).toBe(first[1]);
  });

  describe('refresh timer', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('re-executes every RefreshIntervalSec, skipped while loading or hidden; stop clears it', async () => {
      const server = new FakeServer().on('POST', /asset\/query/, { body: [] });
      const h = harness(def('ASSET_QUERY', { RefreshIntervalSec: 10 }), server);
      h.source.start();
      expect(server.calls).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(server.calls).toHaveLength(1);
      const held = server.hold('POST', /asset\/query/);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(server.calls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(server.calls).toHaveLength(2);
      held.resolve({ body: [] });
      await vi.advanceTimersByTimeAsync(0);
      h.doc.setHidden(true);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(server.calls).toHaveLength(2);
      h.doc.setHidden(false);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(server.calls).toHaveLength(3);
      expect(h.scope.counts().timers).toBe(1);
      h.source.destroy();
      expect(h.scope.counts().timers).toBe(0);
    });

    it('AutoLoad executes once on start', async () => {
      const server = new FakeServer().on('POST', /asset\/query/, { body: [] });
      const h = harness(def('ASSET_QUERY', { AutoLoad: true }), server);
      h.source.start();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(server.calls).toHaveLength(1);
    });
  });
});

describe('ASSET_QUERY live rows', () => {
  type Row = Record<string, unknown>;
  const machine = (id: string, pressure: number, ts = 100): Record<string, unknown> => ({
    id, name: `Machine ${id}`, type: 'ThingAsset', createdOn: 1,
    attributes: { pressure: { type: 'number', value: pressure, timestamp: ts }, temperature: { type: 'number', value: 20, timestamp: ts } },
  });
  const rowsOf = (h: Harness): Row[] => h.outputs.get('rows') as Row[];
  const writesOf = (h: Harness, name: string): number => h.writes.filter((w) => w[0] === name).length;

  /** A started live query with AutoLoad over `assets`, its socket open and the subscriptions confirmed. */
  async function liveQuery(assets: Array<Record<string, unknown>>, config: Record<string, unknown> = {}) {
    const server = new FakeServer().on('POST', /asset\/query/, { body: assets });
    const h = harness(def('ASSET_QUERY', { AutoLoad: true, Config: config }), server, () => Date.now());
    h.source.start();
    await vi.advanceTimersByTimeAsync(0);
    const socket = FakeSocket.instances.length > 0 ? FakeSocket.last() : undefined;
    socket?.accept();
    return { h, server, socket };
  }

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('subscribes the assets of the result and patches one cell: a new rows array, only that row is a new object', async () => {
    const { h, socket } = await liveQuery([machine('a1', 1), machine('a2', 2), machine('a3', 3)]);
    expect(socket).toBeDefined();
    const s = socket as FakeSocket;
    // One subscription per asset on the shared connection; without Config.attributes every attribute is a column.
    expect(s.subscribeFrames()).toEqual([
      { id: expect.any(String) as string, assetIds: ['a1'], attributeNames: undefined },
      { id: expect.any(String) as string, assetIds: ['a2'], attributeNames: undefined },
      { id: expect.any(String) as string, assetIds: ['a3'], attributeNames: undefined },
    ]);
    expect(h.source.liveSubscriptions).toBe(3);
    const before = rowsOf(h);
    const counts = writesOf(h, 'count');

    s.trigger({ id: 'a2', name: 'pressure', value: 7.5, timestamp: 200 });
    // Applied at once, published at the next frame.
    expect(rowsOf(h)).toBe(before);
    await vi.advanceTimersByTimeAsync(16);
    const after = rowsOf(h);
    expect(after).not.toBe(before);
    expect(after[0]).toBe(before[0]);
    expect(after[2]).toBe(before[2]);
    expect(after[1]).not.toBe(before[1]);
    expect(after[1]).toEqual({ ...before[1], pressure: 7.5 });
    expect(Object.keys(after[1] as Row)).toEqual(Object.keys(before[1] as Row));
    // count does not change by events; no Loaded per event.
    expect(writesOf(h, 'count')).toBe(counts);
    expect(h.events.map((e) => e[0])).toEqual(['Loaded']);
    expect(h.source.status()).toMatchObject({ liveEvents: 1, publishes: 1, rowsCreated: 1, liveSubscriptions: 3 });

    // An older event is dropped; an event of an attribute that is not a column, or of another asset, is ignored.
    s.trigger({ id: 'a2', name: 'pressure', value: 1, timestamp: 150 });
    s.triggerTo(s.subscribeFrames()[0]!.id, { id: 'a1', name: 'notes', value: 'x', timestamp: 300 });
    s.triggerTo(s.subscribeFrames()[0]!.id, { id: 'zz', name: 'pressure', value: 9, timestamp: 300 });
    await vi.advanceTimersByTimeAsync(300);
    expect(rowsOf(h)).toBe(after);
    expect(h.source.droppedEvents).toBe(1);
    // An event with the value the row already shows publishes nothing.
    s.trigger({ id: 'a3', name: 'pressure', value: 3, timestamp: 300 });
    await vi.advanceTimersByTimeAsync(300);
    expect(rowsOf(h)).toBe(after);
    h.source.destroy();
  });

  it('with Config.where an event moves a row out of rows and back in (result order); count follows', async () => {
    const { h, socket } = await liveQuery([machine('a1', 1), machine('a2', 5), machine('a3', 9)],
      { attributes: ['pressure'], where: { attribute: 'pressure', op: 'gt', value: 3 } });
    const s = socket as FakeSocket;
    // Every asset of the result is followed, also the ones that do not match now.
    expect(h.source.liveSubscriptions).toBe(3);
    expect(rowsOf(h).map((r) => r['id'])).toEqual(['a2', 'a3']);
    expect(h.outputs.get('count')).toBe(2);
    const before = rowsOf(h);
    s.trigger({ id: 'a1', name: 'pressure', value: 4, timestamp: 200 });
    await vi.advanceTimersByTimeAsync(300);
    expect(rowsOf(h).map((r) => r['id'])).toEqual(['a1', 'a2', 'a3']);
    expect(rowsOf(h)[1]).toBe(before[0]);
    expect(h.outputs.get('count')).toBe(3);
    s.trigger({ id: 'a3', name: 'pressure', value: 2, timestamp: 300 });
    await vi.advanceTimersByTimeAsync(300);
    expect(rowsOf(h).map((r) => r['id'])).toEqual(['a1', 'a2']);
    expect(h.outputs.get('count')).toBe(2);
    // A change of a row that stays out publishes nothing.
    const now = rowsOf(h);
    const writes = writesOf(h, 'rows');
    s.trigger({ id: 'a3', name: 'pressure', value: 1, timestamp: 400 });
    await vi.advanceTimersByTimeAsync(300);
    expect(rowsOf(h)).toBe(now);
    expect(writesOf(h, 'rows')).toBe(writes);
    // A change inside a visible row: a new array, the count stays.
    const counts = writesOf(h, 'count');
    s.trigger({ id: 'a2', name: 'pressure', value: 6, timestamp: 500 });
    await vi.advanceTimersByTimeAsync(300);
    expect(rowsOf(h)[1]).toMatchObject({ id: 'a2', pressure: 6 });
    expect(writesOf(h, 'count')).toBe(counts);
    h.source.destroy();
  });

  it('coalesces a burst into one publish, at most one per 250 ms with many rows and events', async () => {
    const assets = Array.from({ length: 300 }, (_, i) => machine(`m${i}`, i));
    const { h, socket } = await liveQuery(assets, { attributes: ['pressure'] });
    const s = socket as FakeSocket;
    expect(s.subscribeFrames()).toHaveLength(300);
    expect(s.subscribeFrames()[0]?.attributeNames).toEqual(['pressure']);
    const base = writesOf(h, 'rows');
    const before = rowsOf(h);
    // A burst of 60 events within one frame: one publish carrying all of them.
    for (let i = 0; i < 60; i++) s.trigger({ id: `m${i % 20}`, name: 'pressure', value: 1000 + i, timestamp: 200 + i });
    await vi.advanceTimersByTimeAsync(16);
    expect(writesOf(h, 'rows')).toBe(base + 1);
    const after = rowsOf(h);
    expect(after[0]?.['pressure']).toBe(1040);
    expect(after[19]?.['pressure']).toBe(1059);
    expect(after[20]).toBe(before[20]);
    expect(h.source.status()).toMatchObject({ liveEvents: 60, publishes: 1, rowsCreated: 20 });

    // 10 s at 100 events per second over all rows: about 4 publishes per second.
    const mid = writesOf(h, 'rows');
    for (let i = 0; i < 1000; i++) {
      s.trigger({ id: `m${(i * 7) % 300}`, name: 'pressure', value: i, timestamp: Date.now() + 1000 });
      await vi.advanceTimersByTimeAsync(10);
    }
    await vi.advanceTimersByTimeAsync(300);
    const published = writesOf(h, 'rows') - mid;
    expect(published).toBeGreaterThanOrEqual(36);
    expect(published).toBeLessThanOrEqual(42);
    expect(h.source.executions).toBe(1);
    h.source.destroy();
  });

  it('a re-query replaces the subscriptions (new ones first) and keeps event values newer than the answer', async () => {
    const { h, server, socket } = await liveQuery([machine('a1', 1), machine('a2', 2), machine('a3', 3)]);
    const s = socket as FakeSocket;
    const a2Subscription = s.subscribeFrames()[1]!.id;
    // The answer of the re-query is held: an event arrives meanwhile and is newer than the answer's value.
    const held = server.hold('POST', /asset\/query/);
    const call = h.source.execute();
    await vi.advanceTimersByTimeAsync(0);
    s.trigger({ id: 'a2', name: 'pressure', value: 55, timestamp: 500 });
    held.resolve({ body: [machine('a2', 2, 100), machine('a4', 4, 100)] });
    await call;
    s.answerPending();
    expect(h.hub.refCount('a1')).toBe(0);
    expect(h.hub.refCount('a3')).toBe(0);
    expect(h.hub.refCount('a2')).toBe(1);
    expect(h.hub.refCount('a4')).toBe(1);
    expect(h.source.liveSubscriptions).toBe(2);
    // a2 kept its server subscription; a4 is new; a1 and a3 were left.
    expect(s.active().map((x) => x.assetIds)).toEqual([['a2'], ['a4']]);
    expect(s.active()[0]?.id).toBe(a2Subscription);
    const rows = rowsOf(h);
    expect(rows.map((r) => [r['id'], r['pressure']])).toEqual([['a2', 55], ['a4', 4]]);
    expect(h.outputs.get('count')).toBe(2);
    // Events of a left asset change nothing; events of the new one do.
    s.triggerTo(s.subscribeFrames()[0]!.id, { id: 'a1', name: 'pressure', value: 9, timestamp: 900 });
    s.trigger({ id: 'a4', name: 'pressure', value: 44, timestamp: 900 });
    await vi.advanceTimersByTimeAsync(300);
    expect(rowsOf(h).map((r) => [r['id'], r['pressure']])).toEqual([['a2', 55], ['a4', 44]]);
    expect(rowsOf(h)[0]).toBe(rows[0]);
    h.source.destroy();
  });

  it('a reconnect re-queries once for all assets', async () => {
    const { h, server, socket } = await liveQuery([machine('a1', 1), machine('a2', 2), machine('a3', 3)]);
    expect(server.callsTo('POST', /asset\/query/)).toHaveLength(1);
    const rows = rowsOf(h);
    (socket as FakeSocket).drop();
    await vi.advanceTimersByTimeAsync(1000);
    FakeSocket.last().accept();
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.callsTo('POST', /asset\/query/)).toHaveLength(2);
    // The same answer keeps the identity of the rows.
    expect(rowsOf(h)).toBe(rows);
    h.source.destroy();
  });

  it('destroy unsubscribes everything and ignores late events; nothing is left behind', async () => {
    const { h, socket } = await liveQuery([machine('a1', 1), machine('a2', 2)]);
    const s = socket as FakeSocket;
    s.trigger({ id: 'a1', name: 'pressure', value: 10, timestamp: 200 });
    const rows = rowsOf(h);
    const writes = h.writes.length;
    // Destroyed with a publish pending: it never runs.
    h.source.destroy();
    expect(h.hub.stats()).toMatchObject({ assets: 0, listeners: 0, timers: 0, domListeners: 0, state: 'closed' });
    expect(s.closed).toBe(true);
    expect(h.source.liveSubscriptions).toBe(0);
    expect(h.scope.counts()).toMatchObject({ timers: 0, listeners: 0 });
    expect(h.doc.listenerCount).toBe(0);
    (h.source as AssetQuerySource).onEvent({ assetId: 'a1', attributeName: 'pressure', value: 11, timestamp: 300, raw: {} });
    (h.source as AssetQuerySource).publish();
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.writes.length).toBe(writes);
    expect(rowsOf(h)).toBe(rows);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stop leaves the subscriptions; start subscribes the current rows again', async () => {
    const { h } = await liveQuery([machine('a1', 1)]);
    expect(h.hub.refCount('a1')).toBe(1);
    h.source.stop();
    expect(h.hub.refCount('a1')).toBe(0);
    h.source.start();
    expect(h.hub.refCount('a1')).toBe(1);
    h.source.destroy();
  });

  it('Config.live false, or no live data (builder), loads the rows without subscribing', async () => {
    const off = await liveQuery([machine('a1', 1)], { live: false });
    expect(off.socket).toBeUndefined();
    expect((off.h.source as AssetQuerySource).followsLive).toBe(false);
    expect(rowsOf(off.h)).toHaveLength(1);
    expect(off.h.source.liveSubscriptions).toBe(0);
    expect(off.h.source.status().liveEvents).toBeUndefined();
    off.h.source.destroy();

    const server = new FakeServer().on('POST', /asset\/query/, { body: [machine('a1', 1)] });
    const builder = harness(def('ASSET_QUERY', { AutoLoad: true }), server, () => Date.now(), false);
    builder.source.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(rowsOf(builder)).toHaveLength(1);
    expect(FakeSocket.instances).toHaveLength(0);
    expect(builder.source.liveSubscriptions).toBe(0);
    builder.source.destroy();
  });

  it(`a result of more than ${QUERY_LIVE_MAX_ASSETS} assets is loaded but not followed, with a warning`, async () => {
    const many = Array.from({ length: QUERY_LIVE_MAX_ASSETS + 1 }, (_, i) => machine(`m${i}`, i));
    const { h, server, socket } = await liveQuery(many);
    expect(socket).toBeUndefined();
    expect(rowsOf(h)).toHaveLength(QUERY_LIVE_MAX_ASSETS + 1);
    expect(h.outputs.get('count')).toBe(QUERY_LIVE_MAX_ASSETS + 1);
    expect(h.outputs.get('error')).toBe('');
    expect(h.source.liveSubscriptions).toBe(0);
    const status = h.source.status();
    expect(status.warning).toContain(`more than ${QUERY_LIVE_MAX_ASSETS}`);
    expect(h.warnings).toHaveLength(1);
    // The same again: no second console warning.
    await h.source.execute();
    expect(h.warnings).toHaveLength(1);
    // A smaller result goes live again and clears the warning.
    server.on('POST', /asset\/query/, { body: many.slice(0, 2) });
    await h.source.execute();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.source.liveSubscriptions).toBe(2);
    expect(h.source.status().warning).toBeUndefined();
    h.source.destroy();
  });

  it('a live query keeps its refresh timer (for the row set)', async () => {
    const server = new FakeServer().on('POST', /asset\/query/, { body: [machine('a1', 1)] });
    const h = harness(def('ASSET_QUERY', { RefreshIntervalSec: 10 }), server, () => Date.now());
    h.source.start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(server.callsTo('POST', /asset\/query/)).toHaveLength(2);
    expect(h.hub.refCount('a1')).toBe(1);
    h.source.destroy();
  });
});

describe('ASSET_ATTRIBUTES', () => {
  it('stays idle without assetId: no request, outputs cleared, no error', async () => {
    const server = new FakeServer();
    const h = harness(def('ASSET_ATTRIBUTES'), server);
    h.outputs.set('values', { stale: 1 });
    await h.source.execute();
    expect(server.calls).toHaveLength(0);
    expect(h.outputs.get('values')).toEqual({});
    expect(h.outputs.get('rows')).toEqual([]);
    expect(h.outputs.get('error')).toBe('');
    expect(h.events).toEqual([]);
  });

  it('loads one asset; parameters: bound value, else Parameters, else Config', async () => {
    const server = new FakeServer().on('GET', /\/asset\/(a[0-9])$/, (_req, m) => ({ body: {
      id: m[1], name: `Asset ${m[1]}`, type: 'ThingAsset',
      attributes: { temperature: { name: 'temperature', type: 'number', value: 20, timestamp: 100 }, power: { type: 'number', value: 3, timestamp: 90 } },
    } }));
    const h = harness(def('ASSET_ATTRIBUTES', { Config: { assetId: 'a1', attributes: ['temperature'] }, Parameters: { assetId: 'a2' } }), server);
    await h.source.execute();
    expect(server.calls[0]?.url).toBe('/api/master/asset/a2');
    h.source.setParameter('assetId', 'a3');
    await h.source.execute();
    expect(server.calls[1]?.url).toBe('/api/master/asset/a3');
    expect(h.outputs.get('asset')).toEqual({ id: 'a3', name: 'Asset a3', type: 'ThingAsset' });
    expect(h.outputs.get('values')).toEqual({ temperature: 20 });
    expect(h.outputs.get('rows')).toEqual([{ name: 'temperature', value: 20, timestamp: 100, type: 'number' }]);
  });

  describe('live', () => {
    const assetAnswer = (id: string, temperature: number, ts: number) => ({ body: {
      id, name: id, type: 'ThingAsset', attributes: {
        temperature: { type: 'number', value: temperature, timestamp: ts }, power: { type: 'number', value: 1, timestamp: ts },
      },
    } });

    it('merges events, drops older ones, publishes coalesced, switches the asset and restores after a reconnect', async () => {
      vi.useFakeTimers();
      try {
        const server = new FakeServer()
          .on('GET', /\/asset\/a1$/, assetAnswer('a1', 20, 100))
          .on('GET', /\/asset\/a2$/, assetAnswer('a2', 50, 100));
        const h = harness(def('ASSET_ATTRIBUTES', { LiveWebSocket: true, AutoLoad: true, RefreshIntervalSec: 5, Config: { bufferSize: 3 } }), server, () => Date.now());
        h.source.setParameter('assetId', 'a1');
        h.source.start();
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeSocket.instances).toHaveLength(1);
        const socket = FakeSocket.last();
        expect(socket.url).toBe('wss://or.example/websocket/events?Realm=master&Authorization=Bearer%20tok');
        socket.accept();
        expect(socket.subscribeFrames()).toEqual([{ id: socket.subscriptionId(), assetIds: ['a1'], attributeNames: undefined }]);
        expect(h.hub.refCount('a1')).toBe(1);
        expect(h.outputs.get('values')).toEqual({ temperature: 20, power: 1 });
        expect(h.outputs.get('live')).toEqual([{ temperature: 20, power: 1, timestamp: 100 }]);

        socket.trigger({ id: 'a1', name: 'temperature', value: 21, timestamp: 200 });
        socket.trigger({ id: 'a1', name: 'temperature', value: 19, timestamp: 150 });   // older: dropped
        socket.triggerTo(socket.subscriptionId(), { id: 'zz', name: 'temperature', value: 99, timestamp: 300 });   // another asset
        // Applied at once, published at the next frame.
        expect(h.outputs.get('values')).toEqual({ temperature: 20, power: 1 });
        await vi.advanceTimersByTimeAsync(16);
        expect(h.outputs.get('values')).toEqual({ temperature: 21, power: 1 });
        expect(h.source.droppedEvents).toBe(1);
        expect(h.outputs.get('lastEvent')).toEqual({ assetId: 'a1', attributeName: 'temperature', value: 21, timestamp: 200 });
        expect((h.outputs.get('rows') as Array<{ name: string; value: unknown }>).find((r) => r.name === 'temperature')?.value).toBe(21);
        // Three events within the interval: one publish, one live row (the snapshot at that moment).
        const rowsBefore = h.outputs.get('rows') as Array<Record<string, unknown>>;
        for (let i = 1; i <= 3; i++) socket.trigger({ id: 'a1', name: 'power', value: i * 10, timestamp: 200 + i });
        await vi.advanceTimersByTimeAsync(200);
        expect((h.outputs.get('values') as Record<string, unknown>)['power']).toBe(1);
        await vi.advanceTimersByTimeAsync(100);
        const live = h.outputs.get('live') as Array<Record<string, unknown>>;
        expect(live).toHaveLength(3);
        expect(live.at(-1)).toEqual({ temperature: 21, power: 30, timestamp: 203 });
        expect(Object.keys(live.at(-1) as object)[0]).toBe('timestamp');
        expect(h.source.status()).toMatchObject({ liveEvents: 4, publishes: 2, droppedEvents: 1 });
        // Rows of untouched attributes keep their identity.
        const rowsAfter = h.outputs.get('rows') as Array<Record<string, unknown>>;
        const temperatureRow = (r: Array<Record<string, unknown>>) => r.find((x) => x['name'] === 'temperature');
        expect(temperatureRow(rowsAfter)).toBe(temperatureRow(rowsBefore));

        // A live source ignores RefreshIntervalSec.
        await vi.advanceTimersByTimeAsync(20_000);
        expect(server.callsTo('GET', /asset\/a1/)).toHaveLength(1);

        // Switch: subscribe the new asset, then leave the old one; the live buffer starts again.
        h.source.setParameter('assetId', 'a2');
        expect(h.hub.refCount('a1')).toBe(0);
        expect(h.outputs.get('live')).toEqual([]);
        await vi.advanceTimersByTimeAsync(0);
        expect(h.hub.refCount('a2')).toBe(1);
        expect(FakeSocket.instances).toHaveLength(1);
        socket.answerPending();
        expect(socket.active().map((x) => x.assetIds)).toEqual([['a2']]);
        expect(h.outputs.get('values')).toEqual({ temperature: 50, power: 1 });
        expect(h.outputs.get('live')).toEqual([{ temperature: 50, power: 1, timestamp: 100 }]);
        socket.trigger({ id: 'a1', name: 'temperature', value: 1, timestamp: 999 });
        await vi.advanceTimersByTimeAsync(300);
        expect(h.outputs.get('values')).toEqual({ temperature: 50, power: 1 });

        // Reconnect: the subscription is restored and the source reloads once; equal data keeps its identity.
        const valuesBefore = h.outputs.get('values');
        const rowsOfA2 = h.outputs.get('rows');
        socket.drop();
        await vi.advanceTimersByTimeAsync(1000);
        expect(FakeSocket.instances).toHaveLength(2);
        FakeSocket.last().accept();
        await vi.advanceTimersByTimeAsync(0);
        expect(server.callsTo('GET', /asset\/a2/)).toHaveLength(2);
        expect(h.outputs.get('values')).toBe(valuesBefore);
        expect(h.outputs.get('rows')).toBe(rowsOfA2);
        FakeSocket.last().trigger({ id: 'a2', name: 'temperature', value: 51, timestamp: 400 });
        await vi.advanceTimersByTimeAsync(300);
        expect(h.outputs.get('values')).toEqual({ temperature: 51, power: 1 });

        h.source.destroy();
        expect(h.hub.stats()).toMatchObject({ assets: 0, listeners: 0, timers: 0, domListeners: 0, state: 'closed' });
        expect(FakeSocket.last().closed).toBe(true);
        expect(h.doc.listenerCount).toBe(0);
        expect(h.scope.counts()).toMatchObject({ timers: 0, listeners: 0 });
      } finally {
        vi.useRealTimers();
      }
    });

    it('publishes at most once per liveIntervalMs; a hidden tab publishes nothing and catches up once', async () => {
      vi.useFakeTimers();
      try {
        const server = new FakeServer().on('GET', /\/asset\/a1$/, assetAnswer('a1', 20, 100));
        const h = harness(def('ASSET_ATTRIBUTES', { LiveWebSocket: true, AutoLoad: true, Config: { liveIntervalMs: 500 } }), server, () => Date.now());
        h.source.setParameter('assetId', 'a1');
        h.source.start();
        await vi.advanceTimersByTimeAsync(0);
        FakeSocket.last().accept();
        const s = FakeSocket.last();
        const liveWrites = (): number => h.writes.filter((w) => w[0] === 'live').length;
        const base = liveWrites();
        // 10 s at 30 events per second.
        for (let i = 0; i < 300; i++) {
          s.trigger({ id: 'a1', name: 'temperature', value: i, timestamp: Date.now() });
          await vi.advanceTimersByTimeAsync(33);
        }
        await vi.advanceTimersByTimeAsync(600);
        const published = liveWrites() - base;
        expect(published).toBeGreaterThanOrEqual(18);
        expect(published).toBeLessThanOrEqual(21);
        expect((h.outputs.get('values') as Record<string, unknown>)['temperature']).toBe(299);

        h.doc.setHidden(true);
        const hiddenBase = liveWrites();
        for (let i = 0; i < 60; i++) {
          s.trigger({ id: 'a1', name: 'temperature', value: 1000 + i, timestamp: Date.now() });
          await vi.advanceTimersByTimeAsync(33);
        }
        await vi.advanceTimersByTimeAsync(5000);
        expect(liveWrites()).toBe(hiddenBase);
        h.doc.setHidden(false);
        await vi.advanceTimersByTimeAsync(600);
        expect(liveWrites()).toBe(hiddenBase + 1);
        expect((h.outputs.get('values') as Record<string, unknown>)['temperature']).toBe(1059);
        expect((h.source as AssetAttributesSource).liveIntervalMs).toBe(500);
        h.source.destroy();
        expect(h.scope.counts()).toMatchObject({ timers: 0, listeners: 0 });
      } finally {
        vi.useRealTimers();
      }
    });

    it('Config.attributes: the subscription names them, the live buffer holds them; otherwise numbers and booleans', async () => {
      vi.useFakeTimers();
      try {
        const answer = { body: { id: 'a1', name: 'a1', type: 'ThingAsset', attributes: {
          temperature: { type: 'number', value: 20, timestamp: 100 }, running: { type: 'boolean', value: true, timestamp: 100 },
          notes: { type: 'text', value: 'x', timestamp: 100 }, location: { type: 'GEO_JSONPoint', value: { type: 'Point' }, timestamp: 100 },
        } } };
        const server = new FakeServer().on('GET', /\/asset\/a1$/, answer);
        const all = harness(def('ASSET_ATTRIBUTES', { LiveWebSocket: true, AutoLoad: true }), server);
        all.source.setParameter('assetId', 'a1');
        all.source.start();
        await vi.advanceTimersByTimeAsync(0);
        expect(all.outputs.get('live')).toEqual([{ timestamp: 100, temperature: 20, running: true }]);
        expect(Object.keys(all.outputs.get('values') as object)).toEqual(['temperature', 'running', 'notes', 'location']);
        all.source.destroy();

        FakeSocket.reset();
        const some = harness(def('ASSET_ATTRIBUTES', { LiveWebSocket: true, AutoLoad: true, Config: { attributes: ['notes', 'temperature'] } }), server);
        some.source.setParameter('assetId', 'a1');
        some.source.start();
        await vi.advanceTimersByTimeAsync(0);
        FakeSocket.last().accept();
        expect(FakeSocket.last().subscribeFrames()[0]).toMatchObject({ assetIds: ['a1'], attributeNames: ['notes', 'temperature'] });
        expect(some.outputs.get('live')).toEqual([{ timestamp: 100, notes: 'x', temperature: 20 }]);
        some.source.destroy();
      } finally {
        vi.useRealTimers();
      }
    });

    it('a missing assetId leaves the subscription', async () => {
      const server = new FakeServer().on('GET', /\/asset\/a1$/, assetAnswer('a1', 20, 100));
      const h = harness(def('ASSET_ATTRIBUTES', { LiveWebSocket: true, AutoLoad: true }), server);
      h.source.setParameter('assetId', 'a1');
      h.source.start();
      await flush();
      expect(h.hub.refCount('a1')).toBe(1);
      h.source.setParameter('assetId', null);
      await flush();
      expect(h.hub.refCount('a1')).toBe(0);
      expect(h.outputs.get('values')).toEqual({});
      expect(h.source.liveSubscriptions).toBe(0);
    });
  });
});

describe('structural sharing and the live buffer', () => {
  it('shareStructure keeps equal parts and returns the previous value when nothing changed', () => {
    const prev = { a: [{ x: 1 }, { x: 2 }], b: { c: 1 } };
    expect(shareStructure(prev, { a: [{ x: 1 }, { x: 2 }], b: { c: 1 } })).toBe(prev);
    const next = shareStructure(prev, { a: [{ x: 1 }, { x: 3 }], b: { c: 1 } });
    expect(next).not.toBe(prev);
    expect(next.a[0]).toBe(prev.a[0]);
    expect(next.b).toBe(prev.b);
    expect(next.a[1]).toEqual({ x: 3 });
    // Nothing to share: the new value itself.
    const fresh = { q: [5] };
    expect(shareStructure({ z: 1 }, fresh)).toBe(fresh);
    expect(shareStructure([1, 2], [1, 2, 3])).toEqual([1, 2, 3]);
  });

  it('LiveBuffer appends in O(1) amortised, keeps the newest rows and shares them between snapshots', () => {
    const buffer = new LiveBuffer(120);
    const rows = Array.from({ length: 10_000 }, (_, i) => ({ timestamp: i }));
    let previous: Array<Record<string, unknown>> = [];
    for (const row of rows) {
      buffer.push(row);
      const snapshot = buffer.snapshot();
      expect(snapshot).not.toBe(previous);
      if (previous.length === 120) expect(snapshot[118]).toBe(previous[119]);
      previous = snapshot;
    }
    expect(buffer.length).toBe(120);
    expect(previous[0]).toBe(rows[10_000 - 120]);
    expect(previous.at(-1)).toBe(rows.at(-1));
  });
});

describe('ASSET_DATAPOINTS', () => {
  it('asks for raw points (all) by default and sorts them ascending', async () => {
    const server = new FakeServer().on('POST', /\/asset\/datapoint\/a1\/temperature$/, { body: [{ x: 3, y: 30 }, { x: 1, y: 10 }, { x: 2, y: 20 }] });
    const h = harness(def('ASSET_DATAPOINTS', { Config: { lastMinutes: 10 } }), server);
    h.source.setParameter('assetId', 'a1');
    h.source.setParameter('attributeName', 'temperature');
    await h.source.execute();
    expect(server.calls[0]?.body).toEqual({ type: 'all', fromTimestamp: 1_000_000 - 600_000, toTimestamp: 1_000_000 });
    expect(h.outputs.get('rows')).toEqual([{ timestamp: 1, value: 10 }, { timestamp: 2, value: 20 }, { timestamp: 3, value: 30 }]);
    expect(h.outputs.get('count')).toBe(3);
  });

  it('uses lttb with maxPoints and converts from / to', async () => {
    const server = new FakeServer().on('POST', /datapoint/, { body: [] });
    const h = harness(def('ASSET_DATAPOINTS', { Config: { assetId: 'a1', attributeName: 'power', maxPoints: 100 } }), server);
    h.source.setParameter('from', '2026-12-15T00:00:00Z');
    h.source.setParameter('to', Date.UTC(2026, 11, 15, 1));
    await h.source.execute();
    expect(server.calls[0]?.body).toEqual({ type: 'lttb', fromTimestamp: Date.UTC(2026, 11, 15), toTimestamp: Date.UTC(2026, 11, 15, 1), amountOfPoints: 100 });
  });

  it('is idle without attributeName', async () => {
    const server = new FakeServer();
    const h = harness(def('ASSET_DATAPOINTS', { Config: { assetId: 'a1' } }), server);
    await h.source.execute();
    expect(server.calls).toHaveLength(0);
  });
});

describe('ATTRIBUTE_WRITE', () => {
  it('never executes on AutoLoad or a refresh timer, only through Execute', async () => {
    vi.useFakeTimers();
    try {
      const server = new FakeServer().on('PUT', /\/asset\/a1\/attribute\/setpoint$/, { status: 204 });
      const h = harness(def('ATTRIBUTE_WRITE', { AutoLoad: true, RefreshIntervalSec: 1, Config: { assetId: 'a1', attributeName: 'setpoint' } }), server);
      h.source.setParameter('value', 42);
      h.source.start();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(server.calls).toHaveLength(0);
      expect(h.scope.counts().timers).toBe(0);
      await h.source.execute();
      expect(server.calls).toHaveLength(1);
      expect(server.calls[0]?.body).toBe(42);
      expect(h.outputs.get('writtenAt')).toBe(1_000_000);
      expect(h.outputs.get('result')).toBeNull();
      expect(h.events.map((e) => e[0])).toEqual(['Loaded']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a refused write (failure in the answer) is Failed', async () => {
    const server = new FakeServer().on('PUT', /attribute/, { body: { ref: { id: 'a1', name: 'x' }, failure: 'INSUFFICIENT_ACCESS' } });
    const h = harness(def('ATTRIBUTE_WRITE', { Config: { assetId: 'a1', attributeName: 'x' } }), server);
    h.source.setParameter('value', 'v');
    await h.source.execute();
    expect(h.events.map((e) => e[0])).toEqual(['Failed']);
    expect(h.outputs.get('error')).toContain('INSUFFICIENT_ACCESS');
  });

  it('an empty value is missing (no request)', async () => {
    const server = new FakeServer();
    const h = harness(def('ATTRIBUTE_WRITE', { Config: { assetId: 'a1', attributeName: 'x' } }), server);
    h.source.setParameter('value', '');
    await h.source.execute();
    expect(server.calls).toHaveLength(0);
  });
});

describe('CUSTOM_REST', () => {
  it('fills path placeholders, query entries and body members; rows from items', async () => {
    const server = new FakeServer().on('POST', /\/api\/master\/ext\/orders\/o%2F1/, { body: { items: [{ a: 1 }, { a: 2 }] } });
    const h = harness(def('CUSTOM_REST', { Config: { path: '/api/master/ext/orders/{orderId}', method: 'POST', query: { lang: 'en' }, body: { fixed: true } } }), server);
    h.source.setParameter('orderId', 'o/1');
    h.source.setParameter('lang', 'de');
    h.source.setParameter('amount', 3);
    await h.source.execute();
    expect(server.calls[0]?.url).toBe('/api/master/ext/orders/o%2F1?lang=de');
    expect(server.calls[0]?.body).toEqual({ fixed: true, amount: 3 });
    expect(h.outputs.get('rows')).toEqual([{ a: 1 }, { a: 2 }]);
    expect(h.outputs.get('status')).toBe(200);
  });

  it('is idle while a path placeholder is missing and refuses paths outside the realm API', async () => {
    const server = new FakeServer();
    const h = harness(def('CUSTOM_REST', { Config: { path: '/api/master/ext/{id}' } }), server);
    await h.source.execute();
    expect(server.calls).toHaveLength(0);
    const bad = harness(def('CUSTOM_REST', { Config: { path: '/api/other/ext' } }), server);
    await bad.source.execute();
    expect(server.calls).toHaveLength(0);
    expect(bad.events.map((e) => e[0])).toEqual(['Failed']);
  });
});
