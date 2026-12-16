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
 * Runtime hardening (docs/packaging.md, "Safety and limits", items 1 to 4 and 6): the runtime does not leak and stays bounded
 * under load. Real `ViewInstance`s, `<or-view-runtime>` elements and the view host with the shipped built-in widgets,
 * plus a test widget (`probe`) that registers through `ctx` what a widget may register (timers, an interval, a resize
 * observer, a navigation listener) and whose `destroy()` can throw or whose `mount()` can wait.
 *
 * What is measured comes from outside the runtime as far as possible (the widget classes' `mount` / `destroy` calls,
 * the listeners added to `window` and `document`, the live `ResizeObserver`s, the requests of the fake server, the
 * widget elements in the document), and from the debug counters (`ViewInstance.stats()`, `ViewHost.stats()`), which
 * can also be read in a real browser for a manual check.
 *
 * Deterministic: the live data tests run on fake timers and frames (as `runtime-bench.test.ts`); the host tests run on
 * real timers but wait for events (a navigation's promise, a load) and yield one task between steps, as separate user
 * actions in a browser are separate tasks. No test waits for a duration.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, abortError, isAbortError } from '../src/core/api.js';
import type { EffectiveMenu, MenuSummary, RuntimeViewDetail } from '../src/core/types.js';
import { WidgetHost, ctxResources, type NavigationContext } from '../src/core/widget-host.js';
import { normalizeManifest } from '../src/core/manifest.js';
import type { NavigationBackend, RuntimeBackend } from '../src/runtime/backend.js';
import { MemoryLocation } from '../src/runtime/navigation.js';
import { Presentation } from '../src/runtime/presentation.js';
import { ViewHost, viewStudioStats, type ViewHostStats } from '../src/runtime/view-host.js';
import { ViewInstance, type ViewInstanceStats } from '../src/runtime/view-instance.js';
import type { OrViewRuntime } from '../src/runtime/view-runtime-element.js';
import { HOST_NAMES, NAMES, PRESENTATION_NAMES, makeBackend, makeSession, widgetRows, type WidgetRow } from './builder-fakes.js';
import { FakePresentation, MemoryStorage } from './presentation-fakes.js';
import { FakeSocket, deferred, type Deferred, type FakeServer } from './runtime-fakes.js';

// ---------------------------------------------------------------------------------------------------------------
// The probe widget

/** `Hold`: the next mount of a probe with `Hold: true` waits for this. */
const gate: { hold: Deferred<void> | undefined } = { hold: undefined };
let thrown = 0;

interface ProbeCtx {
  setTimeout(cb: () => void, ms?: number): number;
  setInterval(cb: () => void, ms: number): number;
  onResize(cb: (w: number, h: number) => void): void;
  getProp(name: string): unknown;
  navigation?: { onChange(cb: () => void): () => void };
}

class Probe {
  private ctx: ProbeCtx | undefined;
  mount(root: ShadowRoot, ctx: ProbeCtx): unknown {
    this.ctx = ctx;
    ctx.setInterval(() => undefined, 60_000);
    ctx.setTimeout(() => undefined, 600_000);
    ctx.onResize(() => undefined);
    ctx.navigation?.onChange(() => undefined);
    root.append(root.ownerDocument.createElement('span'));
    return ctx.getProp('Hold') === true && gate.hold ? gate.hold.promise : undefined;
  }
  update(): void { /* nothing to show */ }
  destroy(): void {
    if (this.ctx?.getProp('Throw') === true) {
      thrown++;
      throw new Error('probe destroy fails on purpose');
    }
  }
}

const probeManifest = (name: string): unknown => ({
  name, displayName: name, category: 'Test', isContainer: false, isFlexContainer: false,
  properties: {
    Label: { baseType: 'STRING', isBindingTarget: true, isBindingSource: false, defaultValue: '', editor: 'text' },
    Value: { baseType: 'ANY', isBindingTarget: true, isBindingSource: false, defaultValue: null },
    Throw: { baseType: 'BOOLEAN', isBindingTarget: false, isBindingSource: false, defaultValue: false, editor: 'toggle' },
    Hold: { baseType: 'BOOLEAN', isBindingTarget: false, isBindingSource: false, defaultValue: false, editor: 'toggle' },
  },
  events: [], services: [],
});

const probeModule = { default: Probe };
const PROBE_ROWS: WidgetRow[] = [
  { id: 'w-probe', name: 'probe', code: '// probe (hardening test)\nexport default class Probe {}\n', manifest: probeManifest('probe'), module: probeModule },
  { id: 'w-probe-late', name: 'probe-late', code: '// probe-late (hardening test)\nexport default class ProbeLate {}\n', manifest: probeManifest('probe-late'), module: probeModule },
];

// ---------------------------------------------------------------------------------------------------------------
// Measuring from outside

/** `mount` and `destroy` calls per widget object, over every widget class served (built-ins and the probe). */
const lifecycle = { mounts: new Map<object, number>(), destroys: new Map<object, number>() };

function watchLifecycle(): void {
  lifecycle.mounts.clear();
  lifecycle.destroys.clear();
  const rows = [...widgetRows([...NAMES, ...HOST_NAMES, ...PRESENTATION_NAMES]), ...PROBE_ROWS];
  const seen = new Set<object>();
  for (const row of rows) {
    const cls = (row.module as { default?: unknown }).default;
    if (typeof cls !== 'function') continue;
    const proto = (cls as { prototype: Record<string, unknown> }).prototype;
    if (seen.has(proto) || typeof proto['destroy'] !== 'function') continue;
    seen.add(proto);
    for (const [method, map] of [['mount', lifecycle.mounts], ['destroy', lifecycle.destroys]] as const) {
      const own = proto[method] as (...a: unknown[]) => unknown;
      vi.spyOn(proto as Record<string, (...a: unknown[]) => unknown>, method).mockImplementation(function (this: object, ...a: unknown[]) {
        map.set(this, (map.get(this) ?? 0) + 1);
        return own.apply(this, a);
      });
    }
  }
}

const sum = (m: Map<object, number>): number => [...m.values()].reduce((n, v) => n + v, 0);
const maxOf = (m: Map<object, number>): number => Math.max(0, ...m.values());

/** Listeners on `window` and `document`, counted by wrapping `addEventListener` / `removeEventListener`. */
function trackGlobalListeners(): { count(): number; byKey(): Record<string, number> } {
  const live = new Map<string, Set<unknown>>();
  for (const [name, target] of [['window', window], ['document', document]] as const) {
    const add = target.addEventListener;
    const remove = target.removeEventListener;
    const keyOf = (type: string, options: unknown): string =>
      `${name} ${type}${(typeof options === 'boolean' ? options : (options as { capture?: boolean } | undefined)?.capture === true) ? ' capture' : ''}`;
    vi.spyOn(target, 'addEventListener').mockImplementation(function (this: EventTarget, type: string, cb: unknown, options?: unknown) {
      if (cb) {
        const key = keyOf(type, options);
        const set = live.get(key) ?? new Set();
        set.add(cb);
        live.set(key, set);
        const signal = typeof options === 'object' && options !== null ? (options as { signal?: AbortSignal }).signal : undefined;
        signal?.addEventListener('abort', () => live.get(key)?.delete(cb), { once: true });
      }
      return add.call(this, type, cb as EventListener, options as AddEventListenerOptions);
    });
    vi.spyOn(target, 'removeEventListener').mockImplementation(function (this: EventTarget, type: string, cb: unknown, options?: unknown) {
      live.get(keyOf(type, options))?.delete(cb);
      return remove.call(this, type, cb as EventListener, options as EventListenerOptions);
    });
  }
  return {
    count: () => [...live.values()].reduce((n, s) => n + s.size, 0),
    byKey: () => Object.fromEntries([...live].filter(([, s]) => s.size > 0).map(([k, s]) => [k, s.size])),
  };
}

/** Live `ResizeObserver`s (observing and not disconnected), by replacing the class of the document's window. */
function trackResizeObservers(): { live(): number; restore(): void } {
  const view = document.defaultView as unknown as { ResizeObserver?: typeof ResizeObserver };
  const original = view.ResizeObserver;
  const observing = new Set<object>();
  if (typeof original !== 'function') return { live: () => 0, restore: () => undefined };
  view.ResizeObserver = class extends original {
    override observe(target: Element, options?: ResizeObserverOptions): void {
      observing.add(this);
      super.observe(target, options);
    }
    override disconnect(): void {
      observing.delete(this);
      super.disconnect();
    }
  };
  return { live: () => observing.size, restore: () => { view.ResizeObserver = original; } };
}

/** Widget host elements anywhere in the document, shadow roots included. */
function widgetElementsInDocument(root: Document | ShadowRoot | Element = document): number {
  let n = 0;
  for (const el of root.querySelectorAll('*')) {
    if (el.hasAttribute('data-node-id')) n++;
    if (el.shadowRoot) n += widgetElementsInDocument(el.shadowRoot);
  }
  return n;
}

/** Every count of an instance's stats that must be zero once it is destroyed. */
function expectReleased(s: ViewInstanceStats): void {
  expect(s).toMatchObject({
    destroyed: true, widgets: 0, mountedWidgets: 0, widgetElements: 0, sources: 0, sourceMaps: {},
    ctx: { timers: 0, resizeObservers: 0, listeners: 0 }, runtime: { timers: 0, listeners: 0, disposers: 0 },
    subscriptions: { total: 0, byAsset: {} }, storeValues: 0, requestsInFlight: 0, presentationListeners: 0,
  });
}

/** One macrotask (separate user actions are separate tasks; the cycle guard counts per task). */
const task = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });

/** How a promise settled within `tasks` macrotasks: its value, 'aborted', an error text, or 'pending'. */
async function within<T>(promise: Promise<T>, tasks = 20): Promise<T | 'aborted' | 'pending' | string> {
  let out: T | 'aborted' | 'pending' | string = 'pending';
  void promise.then((v) => { out = v; }, (e: unknown) => { out = isAbortError(e) ? 'aborted' : String(e); });
  for (let i = 0; i < tasks && out === 'pending'; i++) await task();
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Documents

type WNode = { Properties: Record<string, unknown>; Widgets?: WNode[] };
const w = (Id: string, Type: string, props: Record<string, unknown> = {}, Widgets?: WNode[]): WNode =>
  ({ Properties: { Id, Type, Area: 'UI', ...props }, Widgets: Widgets ?? [] });
const bind = (Id: string, SourceArea: string, SourceId: string, SourceProperty: string, TargetId: string, TargetProperty: string): Record<string, unknown> =>
  ({ Id, SourceArea, SourceId, SourceProperty, SourceBaseType: 'ANY', TargetArea: 'UI', TargetId, TargetProperty, TargetBaseType: 'ANY' });
const doc = (widgets: WNode[], extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  schemaVersion: 1,
  UI: { Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' }, Widgets: widgets },
  Data: {}, DataBindings: [], Events: [], ...extra,
});
const source = (SourceType: string, extra: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ Id: `ds-${SourceType}`, SourceType, Config: {}, AutoLoad: true, LiveWebSocket: false, RefreshIntervalSec: 0, Parameters: {}, ...extra });

/** 60 widgets (mixed built-ins and probes in four kinds of container) over three data sources. */
function sixtyWidgets(): Record<string, unknown> {
  const n = (prefix: string, count: number, type: string, props: (i: number) => Record<string, unknown> = () => ({})): WNode[] =>
    Array.from({ length: count }, (_, i) => w(`${prefix}${i}`, type, props(i)));
  const widgets = [
    w('header', 'flex-container', { Direction: 'row' }, n('temp', 6, 'value-display', (i) => ({ Label: `T${i}` }))),
    w('grid', 'grid-container', {}, n('cell', 16, 'value-display')),
    w('abs', 'absolute-container', {}, n('btn', 6, 'button', (i) => ({ Left: i * 10, Top: 0 }))),
    w('form', 'flex-container', {}, n('input', 6, 'text-input')),
    w('tables', 'flex-container', {}, n('table', 4, 'data-table')),
    w('probes', 'flex-container', {}, n('probe', 8, 'probe')),
    w('more', 'flex-container', {}, n('more', 6, 'value-display')),
  ];
  return doc(widgets, {
    Data: {
      Machines: source('ASSET_QUERY', { Config: { attributes: ['temperature'] } }),
      Attrs: source('ASSET_ATTRIBUTES', { LiveWebSocket: true, Config: { attributes: ['temperature'] }, Parameters: { assetId: 'a1' } }),
      Points: source('ASSET_DATAPOINTS', { RefreshIntervalSec: 30, Parameters: { assetId: 'a1', attributeName: 'temperature' } }),
    },
    DataBindings: [
      ...Array.from({ length: 4 }, (_, i) => bind(`b-t${i}`, 'Data', 'Machines', 'rows', `table${i}`, 'Data')),
      ...Array.from({ length: 6 }, (_, i) => bind(`b-v${i}`, 'Data', 'Attrs', 'values.temperature', `temp${i}`, 'Value')),
      bind('b-p', 'Data', 'Points', 'rows', 'probe0', 'Value'),
    ],
  });
}

const fakeTimers = (): void => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame'] });
};

beforeEach(() => {
  FakeSocket.reset();
  thrown = 0;
  gate.hold = undefined;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  watchLifecycle();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function liveBackend(): { backend: RuntimeBackend; server: FakeServer } {
  const r = makeBackend(makeSession(), { extraRows: PROBE_ROWS, createSocket: (url) => new FakeSocket(url) });
  r.server.on('POST', /\/api\/master\/asset\/datapoint\//, { body: [{ x: 1, y: 2 }] });
  return r;
}

// ---------------------------------------------------------------------------------------------------------------
// 1. Mount and unmount

describe('hardening 1: a view of 60 widgets mounts and unmounts to zero', () => {
  it('after destroy: no subscription, timer, resize observer, ctx listener or widget element is left (three rounds)', async () => {
    fakeTimers();
    const listeners = trackGlobalListeners();
    const observers = trackResizeObservers();
    try {
      const { backend } = liveBackend();
      const session = makeSession();
      const content = sixtyWidgets();
      const before = { listeners: listeners.count(), instances: ViewInstance.counts().live };
      for (let round = 0; round < 3; round++) {
        const host = document.createElement('div');
        document.body.append(host);
        const instance = await ViewInstance.load({ session, definition: { content, parameters: {}, id: 'sixty', name: 'sixty' }, host, backend });
        for (let i = 0; i < 4; i++) {
          await vi.advanceTimersByTimeAsync(0);
          await instance.whenIdle();
        }
        FakeSocket.last().accept();
        await vi.advanceTimersByTimeAsync(0);
        FakeSocket.last().answerPending();

        const s = instance.stats();
        expect(s).toMatchObject({ view: 'sixty', destroyed: false, widgets: 60, mountedWidgets: 60, widgetElements: 60, sources: 3 });
        // Each probe: an interval and a timeout, one resize observer; the chart-less built-ins register nothing.
        expect(s.ctx).toEqual({ timers: 16, resizeObservers: 8, listeners: 0 });
        expect(s.runtime.timers).toBe(1);   // the refresh interval of Points
        expect(s.subscriptions).toEqual({ total: 3, byAsset: { a1: 2, a2: 1 } });
        expect(backend.eventSocket().stats()).toMatchObject({ subscriptions: 2, listeners: 3, pending: 0 });
        expect(observers.live()).toBe(8);
        expect(widgetElementsInDocument()).toBe(60);
        expect(ViewInstance.counts().live).toBe(before.instances + 1);

        instance.destroy();
        const after = instance.stats();
        expectReleased(after);
        expect(instance.diagnostics()).toMatchObject({ timers: 0, listeners: 0, liveSubscriptions: 0, ctx: { timers: 0, resizeObservers: 0, listeners: 0 } });
        expect(backend.eventSocket().stats()).toMatchObject({ subscriptions: 0, listeners: 0, assets: 0, timers: 0, domListeners: 0, state: 'closed' });
        expect(backend.eventSocket().assetCounts()).toEqual({});
        expect(observers.live()).toBe(0);
        expect(widgetElementsInDocument()).toBe(0);
        expect(listeners.count()).toBe(before.listeners);
        expect(ViewInstance.counts().live).toBe(before.instances);
        // Every widget object that mounted was destroyed exactly once.
        expect(sum(lifecycle.destroys)).toBe(sum(lifecycle.mounts));
        expect(maxOf(lifecycle.destroys)).toBe(1);
        // Nothing fires afterwards.
        await vi.advanceTimersByTimeAsync(120_000);
        expect(instance.stats().ctx.timers).toBe(0);
        host.remove();
      }
      expect(lifecycle.mounts.size).toBe(3 * 60);
    } finally {
      observers.restore();
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 2. 1000 events

/** Counts `setProps` per widget node id from now on. */
function countSetProps(): Map<string, number> {
  const counts = new Map<string, number>();
  const original = WidgetHost.prototype.setProps;
  vi.spyOn(WidgetHost.prototype, 'setProps').mockImplementation(function (this: WidgetHost, changed: Record<string, unknown>) {
    const id = this.element.getAttribute('data-node-id') ?? '?';
    counts.set(id, (counts.get(id) ?? 0) + 1);
    return original.call(this, changed);
  });
  return counts;
}

/** Subscription ids of the confirmed SUBSCRIBE frames, by asset id. */
function subscriptionIds(socket: FakeSocket): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of socket.active()) for (const id of s.assetIds ?? []) out.set(id, s.id);
  return out;
}

describe('hardening 2: 1000 attribute events are coalesced, nothing is lost, nothing grows', () => {
  const EVENTS = 1000;
  const STEP_MS = 10;
  // At most one publish per 250 ms (and per frame) over the 10 simulated seconds, plus the first and the catch-up.
  const MAX_PUBLISHES = Math.ceil((EVENTS * STEP_MS) / 250) + 2;

  async function loaded(content: Record<string, unknown>, backend: RuntimeBackend): Promise<ViewInstance> {
    const host = document.createElement('div');
    document.body.append(host);
    const instance = await ViewInstance.load({ session: makeSession(), definition: { content, parameters: {}, id: 'live', name: 'live' }, host, backend });
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(0);
      await instance.whenIdle();
    }
    FakeSocket.last().accept();
    await vi.advanceTimersByTimeAsync(0);
    FakeSocket.last().answerPending();
    await vi.advanceTimersByTimeAsync(1000);
    await instance.whenIdle();
    return instance;
  }

  it('one live ASSET_ATTRIBUTES source: bounded publishes and widget updates, the last value of every attribute, constant maps', async () => {
    fakeTimers();
    const { backend, server } = liveBackend();
    const NAMES5 = ['n0', 'n1', 'n2', 'n3', 'n4'];
    const attributes = Object.fromEntries(NAMES5.map((n) => [n, { name: n, type: 'number', value: 0, timestamp: 1 }]));
    server.on('GET', /\/api\/master\/asset\/m1$/, { body: { id: 'm1', name: 'Machine', type: 'ThingAsset', attributes } });
    const content = doc([
      ...NAMES5.map((n) => w(`v-${n}`, 'value-display', { Label: n })),
      w('rows', 'data-table'),
    ], {
      Data: { Attrs: source('ASSET_ATTRIBUTES', { LiveWebSocket: true, Config: { bufferSize: 20 }, Parameters: { assetId: 'm1' } }) },
      DataBindings: [...NAMES5.map((n) => bind(`b-${n}`, 'Data', 'Attrs', `values.${n}`, `v-${n}`, 'Value')), bind('b-rows', 'Data', 'Attrs', 'rows', 'rows', 'Data')],
    });
    const instance = await loaded(content, backend);
    const socket = FakeSocket.last();
    const sub = subscriptionIds(socket).get('m1') as string;
    expect(sub).toBeDefined();
    const setProps = countSetProps();
    const flushes = instance.diagnostics().flushes;
    let mid: { maps: ViewInstanceStats['sourceMaps']; store: number } | undefined;
    const t0 = Date.now();
    for (let i = 0; i < EVENTS; i++) {
      socket.triggerTo(sub, { id: 'm1', name: NAMES5[i % 5] as string, value: i, timestamp: t0 + i + 1 });
      await vi.advanceTimersByTimeAsync(STEP_MS);
      if (i === EVENTS / 2 - 1) {
        await vi.advanceTimersByTimeAsync(1000);
        mid = { maps: instance.stats().sourceMaps, store: instance.stats().storeValues };
      }
    }
    await vi.advanceTimersByTimeAsync(1000);
    await instance.whenIdle();

    const status = instance.diagnostics().sourceStatus.find((x) => x.key === 'Attrs');
    expect(status).toMatchObject({ liveEvents: EVENTS, droppedEvents: 0 });
    const publishes = status?.publishes ?? 0;
    expect(publishes).toBeGreaterThan(0);
    expect(publishes).toBeLessThanOrEqual(MAX_PUBLISHES);
    expect(instance.diagnostics().flushes - flushes).toBeLessThanOrEqual(MAX_PUBLISHES + 2);
    for (const n of NAMES5) expect(setProps.get(`v-${n}`) ?? 0).toBeLessThanOrEqual(publishes);
    expect(setProps.get('rows') ?? 0).toBeLessThanOrEqual(publishes);
    // End state: the last event of every attribute, in the source and in the widgets.
    const last = Object.fromEntries(NAMES5.map((n, k) => [n, EVENTS - 5 + k]));
    expect(instance.valueOf('Data', 'Attrs', 'values')).toEqual(last);
    // (The widget's current properties, read through the tree of the instance.)
    const propOf = (id: string): unknown => (instance as unknown as { tree: { entry(id: string): { host?: WidgetHost } | undefined } }).tree.entry(id)?.host?.currentProps['Value'];
    for (const n of NAMES5) expect(propOf(`v-${n}`)).toBe(last[n]);
    // No growth: the maps of the source and the store are as large after 1000 events as after 500.
    expect(instance.stats().sourceMaps).toEqual(mid?.maps);
    expect(instance.stats().storeValues).toBe(mid?.store);
    expect(instance.stats().sourceMaps['Attrs']).toMatchObject({ attributes: 5, rowIndex: 5, lastTs: 5, dirty: 0, rows: 5, live: 20 });
    expect(backend.eventSocket().stats()).toMatchObject({ subscriptions: 1, listeners: 1, pending: 0 });
    expect(backend.eventSocket().queued).toBe(0);
    nodeLog('ASSET_ATTRIBUTES', { events: EVENTS, publishes, setProps: Object.fromEntries(setProps) });
    instance.destroy();
    expectReleased(instance.stats());
  });

  it('a live ASSET_QUERY of 200 rows: bounded publishes and table updates, every cell has its last event, constant maps', async () => {
    fakeTimers();
    const { backend, server } = liveBackend();
    const ROWS = 200;
    const assets = Array.from({ length: ROWS }, (_, i) => ({ id: `q${i}`, name: `Asset ${i}`, type: 'ThingAsset', createdOn: 1,
      attributes: { temperature: { value: 0, timestamp: 1 }, power: { value: 0, timestamp: 1 } } }));
    server.on('POST', /\/api\/master\/asset\/query$/, { body: assets });
    const content = doc([w('table', 'data-table'), w('count', 'value-display')], {
      Data: { Machines: source('ASSET_QUERY', { Config: { attributes: ['temperature', 'power'] } }) },
      DataBindings: [bind('b-rows', 'Data', 'Machines', 'rows', 'table', 'Data'), bind('b-count', 'Data', 'Machines', 'count', 'count', 'Value')],
    });
    const instance = await loaded(content, backend);
    const socket = FakeSocket.last();
    const subs = subscriptionIds(socket);
    expect(subs.size).toBe(ROWS);
    expect(instance.stats().subscriptions.total).toBe(ROWS);
    const setProps = countSetProps();
    const expected = new Map<string, number>();
    let mid: { maps: ViewInstanceStats['sourceMaps']; store: number } | undefined;
    const t0 = Date.now();
    for (let i = 0; i < EVENTS; i++) {
      const id = `q${(i * 7) % ROWS}`;
      const name = i % 2 === 0 ? 'temperature' : 'power';
      socket.triggerTo(subs.get(id) as string, { id, name, value: i, timestamp: t0 + i + 1 });
      expected.set(`${id} ${name}`, i);
      await vi.advanceTimersByTimeAsync(STEP_MS);
      if (i === EVENTS / 2 - 1) {
        await vi.advanceTimersByTimeAsync(1000);
        mid = { maps: instance.stats().sourceMaps, store: instance.stats().storeValues };
      }
    }
    await vi.advanceTimersByTimeAsync(1000);
    await instance.whenIdle();

    const status = instance.diagnostics().sourceStatus.find((x) => x.key === 'Machines');
    expect(status).toMatchObject({ liveEvents: EVENTS, droppedEvents: 0 });
    const publishes = status?.publishes ?? 0;
    expect(publishes).toBeGreaterThan(0);
    expect(publishes).toBeLessThanOrEqual(MAX_PUBLISHES);
    expect(setProps.get('table') ?? 0).toBeLessThanOrEqual(publishes);
    expect(setProps.get('count') ?? 0).toBe(0);
    // End state: each cell holds the last event for its asset and attribute; untouched cells keep the loaded value.
    const rows = instance.valueOf('Data', 'Machines', 'rows') as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(ROWS);
    for (const row of rows) {
      for (const name of ['temperature', 'power']) expect(row[name]).toBe(expected.get(`${String(row['id'])} ${name}`) ?? 0);
    }
    expect(instance.stats().sourceMaps).toEqual(mid?.maps);
    expect(instance.stats().storeValues).toBe(mid?.store);
    expect(instance.stats().sourceMaps['Machines']).toMatchObject({ rows: ROWS, assets: ROWS, lastTs: 2 * ROWS, pendingPatches: 0, subscriptions: ROWS });
    expect(backend.eventSocket().stats()).toMatchObject({ subscriptions: ROWS, listeners: ROWS, pending: 0 });
    expect(backend.eventSocket().queued).toBe(0);
    nodeLog('ASSET_QUERY', { events: EVENTS, rows: ROWS, publishes, tableSetProps: setProps.get('table') ?? 0 });
    instance.destroy();
    expectReleased(instance.stats());
    expect(backend.eventSocket().stats()).toMatchObject({ subscriptions: 0, listeners: 0, state: 'closed' });
  });
});

/** The numbers of a test on stdout, for reading them in the test output. */
function nodeLog(what: string, data: Record<string, unknown>): void {
  (globalThis as unknown as { process?: { stdout?: { write(t: string): void } } }).process?.stdout?.write(`\n[hardening] ${what} ${JSON.stringify(data)}\n`);
}

// ---------------------------------------------------------------------------------------------------------------
// The view host fixture

let serial = 0;
function view(name: string, viewType: 'PAGE' | 'LAYOUT', content: Record<string, unknown>, extra: Partial<RuntimeViewDetail> = {}): RuntimeViewDetail {
  return {
    id: `00000000-0000-4000-9000-${String(++serial).padStart(12, '0')}`, realm: 'master', name, displayName: name.toUpperCase(),
    viewType, version: 1, status: 'PUBLISHED', revision: 1, hasPreview: false, createdAt: '', updatedAt: '', parameters: {},
    content, ...extra,
  } as RuntimeViewDetail;
}

class Views implements NavigationBackend {
  readonly views = new Map<string, RuntimeViewDetail>();
  readonly menus = new Map<string, EffectiveMenu>();
  add(v: RuntimeViewDetail): RuntimeViewDetail { this.views.set(v.name, v); return v; }
  async runtimeView(nameOrId: string, signal?: AbortSignal): Promise<RuntimeViewDetail> {
    if (signal?.aborted) throw abortError();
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
  async listMenus(): Promise<MenuSummary[]> { return [...this.menus.values()].map((m) => ({ id: m.name, name: m.name })); }
}

interface HostFixture { views: Views; backend: RuntimeBackend; server: FakeServer; container: HTMLElement; layout: RuntimeViewDetail }

/**
 * A layout (title, menu, slot, a live source of its own) and pages with live sources and probes: `p1` (a probe whose
 * destroy throws, an ASSET_ATTRIBUTES source), `p2` (an ASSET_QUERY source with a refresh timer, a grid).
 */
function hostFixture(): HostFixture {
  const { backend: base, server } = liveBackend();
  const views = new Views();
  const backend = Object.assign(Object.create(base) as RuntimeBackend, { navigation: views });
  const layout = views.add(view('shell', 'LAYOUT', doc([
    w('title', 'value-display'),
    w('temp', 'value-display'),
    w('body', 'flex-container', { Direction: 'row' }, [w('menu', 'menu-nav', { Menu: 'main' }), w('slot', 'view-slot')]),
  ], {
    Data: { Header: source('ASSET_ATTRIBUTES', { LiveWebSocket: true, Parameters: { assetId: 'a1' } }) },
    DataBindings: [bind('b-title', 'Location', 'Location', 'title', 'title', 'Value'), bind('b-temp', 'Data', 'Header', 'values.temperature', 'temp', 'Value')],
  })));
  const page = (name: string, content: Record<string, unknown>): RuntimeViewDetail => views.add(view(name, 'PAGE', content, { layoutViewId: layout.id }));
  page('p1', doc([
    w('label', 'value-display'), w('fails', 'probe', { Throw: true }), w('probe', 'probe'), w('table', 'data-table'),
    w('input', 'text-input'), w('btn', 'button'),
  ], {
    Data: { Attrs: source('ASSET_ATTRIBUTES', { LiveWebSocket: true, Parameters: { assetId: 'a2' } }) },
    DataBindings: [bind('b-l', 'Data', 'Attrs', 'values.temperature', 'label', 'Value'), bind('b-r', 'Data', 'Attrs', 'rows', 'table', 'Data')],
  }));
  page('p2', doc([
    w('label', 'value-display'), w('probe', 'probe'), w('table', 'data-table'),
    w('grid', 'grid-container', {}, [w('g0', 'value-display'), w('g1', 'value-display'), w('g2', 'button')]),
  ], {
    Data: { Machines: source('ASSET_QUERY', { RefreshIntervalSec: 60 }) },
    DataBindings: [bind('b-r', 'Data', 'Machines', 'rows', 'table', 'Data'), bind('b-c', 'Data', 'Machines', 'count', 'label', 'Value')],
  }));
  views.menus.set('main', { name: 'main', label: 'Main', defaultItemId: 'i1', items: [
    { id: 'i1', label: 'One', linkType: 'VIEW', destination: 'p1' },
    { id: 'i2', label: 'Two', linkType: 'VIEW', destination: 'p2' },
  ] });
  const container = document.createElement('div');
  document.body.append(container);
  return { views, backend, server, container, layout };
}

const hosts: ViewHost[] = [];
afterEach(() => {
  for (const h of hosts.splice(0)) h.destroy();
});

function startHost(f: HostFixture, first: string, presentation?: Presentation): ViewHost {
  const h = new ViewHost({ container: f.container, session: makeSession(), backend: f.backend, adapter: new MemoryLocation({ view: first, params: {} }),
    ...(presentation ? { presentation } : {}) });
  hosts.push(h);
  h.start();
  return h;
}

/** Waits (task by task, bounded) until the host shows its first page, then lets the socket in. */
async function firstPage(h: ViewHost): Promise<void> {
  for (let i = 0; i < 2000 && h.diagnostics().pageMounts < 1; i++) await task();
  expect(h.diagnostics().pageMounts).toBe(1);
  await settleSocket();
}

/** Opens the fake connection when it waits, answers every SUBSCRIBE, and lets the answers settle. */
async function settleSocket(): Promise<void> {
  await task();
  const socket = FakeSocket.instances.at(-1);
  if (socket && socket.readyState === 0) socket.accept();
  socket?.answerPending();
  await task();
}

const pageInstance = (h: ViewHost): ViewInstance | undefined => (h.pageElement as OrViewRuntime | undefined)?.viewInstance;

// ---------------------------------------------------------------------------------------------------------------
// 3. 200 navigations

describe('hardening 3: 200 navigations between two pages in a layout', () => {
  it('one layout mount; every page instance released; subscriptions and window / document listeners back to their level', async () => {
    const f = hostFixture();
    const listeners = trackGlobalListeners();
    const observers = trackResizeObservers();
    const destroyed: ViewInstance[] = [];
    const ownDestroy = ViewInstance.prototype.destroy;
    vi.spyOn(ViewInstance.prototype, 'destroy').mockImplementation(function (this: ViewInstance) {
      if (!this.destroyed) destroyed.push(this);
      ownDestroy.call(this);
    });
    try {
      const baseInstances = ViewInstance.counts().live;
      const h = startHost(f, 'p1');
      await firstPage(h);
      const layoutEl = h.layoutElement;
      const layoutInstance = layoutEl?.viewInstance;
      expect(layoutInstance).toBeDefined();
      /** What each page shows when it is the current one, measured on its first visit. */
      const level = new Map<string, { socket: ViewHostStats['socket']; listeners: number; nav: number; observers: number; page: ViewInstanceStats | undefined }>();
      const snapshot = (): { socket: ViewHostStats['socket']; listeners: number; nav: number; observers: number; page: ViewInstanceStats | undefined } => {
        const s = h.stats();
        return { socket: s.socket, listeners: listeners.count(), nav: s.navigationListeners, observers: observers.live(), page: s.page };
      };
      level.set('p1', snapshot());
      expect(level.get('p1')?.socket).toMatchObject({ subscriptions: 2, listeners: 2, byAsset: { a1: 1, a2: 1 } });
      expect(level.get('p1')?.page).toMatchObject({ ctx: { timers: 4, resizeObservers: 2, listeners: 2 }, subscriptions: { total: 1, byAsset: { a2: 1 } } });

      const NAVIGATIONS = 200;
      const t0 = performance.now();
      for (let i = 0; i < NAVIGATIONS; i++) {
        const target = i % 2 === 0 ? 'p2' : 'p1';
        expect(await h.navigate(target, {})).toBe('done');
        await settleSocket();
        const s = h.stats();
        expect(s.layoutMounts).toBe(1);
        expect(s.pageMounts).toBe(i + 2);
        expect(h.layoutElement).toBe(layoutEl);
        expect(h.layoutElement?.viewInstance).toBe(layoutInstance);
        expect(pageInstance(h)?.stats().view).toBe(target);
        // Exactly the layout and the page are alive; every other instance was destroyed.
        expect(s.instances.live - baseInstances).toBe(2);
        expect(destroyed).toHaveLength(i + 1);
        expectReleased((destroyed[i] as ViewInstance).stats());
        // The level of the page shown, measured on its first visit, again.
        const now = snapshot();
        if (!level.has(target)) {
          level.set(target, now);
          expect(now.socket).toMatchObject({ subscriptions: 2, listeners: 3, byAsset: { a1: 2, a2: 1 } });
        } else {
          const want = level.get(target);
          expect(now.socket).toEqual(want?.socket);
          expect(now.listeners).toBe(want?.listeners);
          expect(now.nav).toBe(want?.nav);
          expect(now.observers).toBe(want?.observers);
          expect(now.page).toEqual(want?.page);
        }
        // Widget objects: every one that left was destroyed once, the probe that throws included.
        expect(maxOf(lifecycle.destroys)).toBe(1);
        expect(sum(lifecycle.destroys)).toBe(sum(lifecycle.mounts) - (s.layout?.mountedWidgets ?? 0) - (s.page?.mountedWidgets ?? 0));
      }
      const elapsed = performance.now() - t0;
      // The window and document listeners do not depend on the page shown.
      expect(level.get('p1')?.listeners).toBe(level.get('p2')?.listeners);
      expect(thrown).toBe(NAVIGATIONS / 2);
      nodeLog('navigations', { navigations: NAVIGATIONS, ms: Math.round(elapsed), destroyedInstances: destroyed.length, listeners: listeners.byKey() });

      // The host itself releases the rest.
      const before = listeners.count();
      h.destroy();
      await task();
      expect(ViewInstance.counts().live).toBe(baseInstances);
      expect(maxOf(lifecycle.destroys)).toBe(1);
      expect(sum(lifecycle.destroys)).toBe(sum(lifecycle.mounts));
      expect(f.backend.eventSocket().stats()).toMatchObject({ subscriptions: 0, listeners: 0, state: 'closed' });
      expect(observers.live()).toBe(0);
      expect(widgetElementsInDocument()).toBe(0);
      expect(listeners.count()).toBeLessThanOrEqual(before);
      expect(f.server.open).toBe(0);
    } finally {
      observers.restore();
    }
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------------------------
// 4. Locale and theme switches

describe('hardening 4: 100 locale switches and 100 theme switches', () => {
  it('no remount, no listener growth, the last choice shown', async () => {
    const f = hostFixture();
    (f.views.views.get('shell') as RuntimeViewDetail & { themeId?: string }).themeId = 'id-dark';
    const p1 = f.views.views.get('p1') as RuntimeViewDetail;
    const content = p1.content as { UI: { Widgets: WNode[] } };
    content.UI.Widgets.push(w('greet', 'value-display', { Label: '[[greet]]' }));
    const fake = new FakePresentation();
    const backend = Object.assign(Object.create(f.backend) as RuntimeBackend, { presentation: fake });
    const presentation = new Presentation({ backend, realm: 'master', storage: new MemoryStorage(), browserLanguage: '', managerLanguage: undefined });
    const listeners = trackGlobalListeners();
    const h = startHost(f, 'p1', presentation);
    await firstPage(h);
    const page = pageInstance(h) as ViewInstance;
    const layout = h.layoutElement?.viewInstance as ViewInstance;
    const greet = (): string => page.nodes().find((n) => n.id === 'greet')?.element.shadowRoot?.textContent ?? '';
    expect(greet()).toContain('Hello');
    const before = { stats: h.stats(), listeners: listeners.count(), mounts: sum(lifecycle.mounts), elements: widgetElementsInDocument() };
    // The host (display name), the layout and the page follow the locale; the layout and the page the states; the layout (the host root) the theme.
    expect(before.stats.presentationListeners).toEqual({ locale: 3, states: 2, theme: 1 });

    for (let i = 0; i < 100; i++) {
      await h.presentation.setLocale(i % 2 === 0 ? 'tr' : 'default');
      await task();
    }
    expect(greet()).toContain('Hello');
    for (let i = 0; i < 100; i++) {
      await h.presentation.setThemeOverride(i % 2 === 0 ? 'blue' : 'dark');
      await task();
    }
    await task();
    expect(layout.theme.info).toMatchObject({ name: 'dark', source: 'override' });
    expect(page.theme.info.name).toBe('dark');

    const after = h.stats();
    expect(pageInstance(h)).toBe(page);
    expect(h.layoutElement?.viewInstance).toBe(layout);
    expect(after).toMatchObject({ layoutMounts: 1, pageMounts: 1, navigations: before.stats.navigations });
    expect(after.instances).toEqual(before.stats.instances);
    expect(sum(lifecycle.mounts)).toBe(before.mounts);
    expect(sum(lifecycle.destroys)).toBe(0);
    expect(widgetElementsInDocument()).toBe(before.elements);
    expect(listeners.count()).toBe(before.listeners);
    expect(after.presentationListeners).toEqual(before.stats.presentationListeners);
    expect(after.navigationListeners).toBe(before.stats.navigationListeners);
    expect(after.socket).toEqual(before.stats.socket);
    expect(after.page).toEqual(before.stats.page);
    expect(after.layout).toEqual(before.stats.layout);
  }, 30_000);
});

// ---------------------------------------------------------------------------------------------------------------
// 5. Destroy while loading

describe('hardening 5: destroy during an in-flight load', () => {
  const VIEW = '00000000-0000-4000-9000-0000000000aa';

  function viewServer(content: Record<string, unknown>): { backend: RuntimeBackend; server: FakeServer } {
    const r = liveBackend();
    r.server.on('GET', /\/view-studio\/views\/00000000-0000-4000-9000-0000000000aa$/, { body: { id: VIEW, name: 'held', version: 1, status: 'PUBLISHED', parameters: {}, content } });
    return r;
  }

  const live = (): number => ViewInstance.counts().live;
  const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await task(); };

  it('while the document, a widget module, a widget mount or a data source call is pending: requests aborted, nothing mounts afterwards', async () => {
    const content = doc([w('label', 'value-display'), w('held', 'probe', { Hold: true }), w('probe', 'probe')], {
      Data: { Attrs: source('ASSET_ATTRIBUTES', { LiveWebSocket: true, Parameters: { assetId: 'a1' } }) },
    });
    const base = live();
    const stages: Array<{ name: string; hold(server: FakeServer): Deferred<unknown> | undefined; ready(server: FakeServer): boolean }> = [
      { name: 'document', hold: (s) => s.hold('GET', /\/views\/00000000-0000-4000-9000-0000000000aa$/), ready: (s) => s.open > 0 },
      { name: 'widget module', hold: (s) => s.hold('GET', /\/view-studio\/widgets\/w-probe$/), ready: (s) => s.callsTo('GET', /\/widgets\/w-probe$/).length > 0 },
      { name: 'widget mount', hold: () => { gate.hold = deferred<void>(); return undefined; }, ready: () => sum(lifecycle.mounts) >= 2 },
    ];
    for (const stage of stages) {
      const { backend, server } = viewServer(content);
      const held = stage.hold(server);
      const host = document.createElement('div');
      document.body.append(host);
      const controller = new AbortController();
      const mountsBefore = sum(lifecycle.mounts);
      const loading = ViewInstance.load({ session: makeSession(), view: VIEW, host, backend, signal: controller.signal });
      for (let i = 0; i < 200 && !stage.ready(server); i++) await task();
      expect(stage.ready(server), stage.name).toBe(true);
      controller.abort();
      // Settles at once, before anything held is released, and has released everything by then.
      expect(await within(loading.then(() => 'loaded')), stage.name).toBe('aborted');
      expect(server.open, stage.name).toBe(0);
      expect(widgetElementsInDocument(), stage.name).toBe(0);
      expect(live(), stage.name).toBe(base);
      expect(sum(lifecycle.destroys), stage.name).toBe(sum(lifecycle.mounts));
      expect(server.calls.filter((c) => c.aborted).length, stage.name).toBeGreaterThanOrEqual(held ? 1 : 0);
      // Releasing what was held changes nothing.
      (held as Deferred<unknown> | undefined)?.resolve({ body: {} });
      gate.hold?.resolve();
      await settle();
      expect(host.children, stage.name).toHaveLength(0);
      expect(widgetElementsInDocument(), stage.name).toBe(0);
      expect(live(), stage.name).toBe(base);
      // Widgets mounting at the time were destroyed once; nothing mounted afterwards.
      expect(maxOf(lifecycle.destroys), stage.name).toBeLessThanOrEqual(1);
      expect(sum(lifecycle.destroys), stage.name).toBe(sum(lifecycle.mounts));
      if (stage.name !== 'widget mount') expect(sum(lifecycle.mounts), stage.name).toBe(mountsBefore);
      expect(backend.eventSocket().stats(), stage.name).toMatchObject({ subscriptions: 0, listeners: 0 });
      gate.hold = undefined;
      host.remove();
    }

    // A data source call in flight when the instance is destroyed: aborted, its answer never written.
    const { backend, server } = viewServer(doc([w('table', 'data-table')], {
      Data: { Machines: source('ASSET_QUERY') }, DataBindings: [bind('b', 'Data', 'Machines', 'rows', 'table', 'Data')],
    }));
    const call = server.hold('POST', /\/asset\/query$/);
    const host = document.createElement('div');
    document.body.append(host);
    const instance = await ViewInstance.load({ session: makeSession(), view: VIEW, host, backend });
    for (let i = 0; i < 50 && server.callsTo('POST', /\/asset\/query$/).length === 0; i++) await task();
    expect(instance.stats().requestsInFlight).toBe(1);
    instance.destroy();
    expect(server.callsTo('POST', /\/asset\/query$/)[0]?.aborted).toBe(true);
    call.resolve({ body: [{ id: 'x', name: 'late', attributes: {} }] });
    await settle();
    expectReleased(instance.stats());
    expect(server.open).toBe(0);
    expect(live()).toBe(base);
  });

  it('two views load the same widget type; one is aborted: the other still gets the type (no error box)', async () => {
    const { backend, server } = viewServer(doc([w('label', 'value-display'), w('probe', 'probe')]));
    const held = server.hold('GET', /\/view-studio\/widgets\/w-probe$/);
    const hosts2 = [document.createElement('div'), document.createElement('div')];
    for (const x of hosts2) document.body.append(x);
    const controller = new AbortController();
    const first = ViewInstance.load({ session: makeSession(), view: VIEW, host: hosts2[0] as HTMLElement, backend, signal: controller.signal });
    const second = ViewInstance.load({ session: makeSession(), view: VIEW, host: hosts2[1] as HTMLElement, backend });
    for (let i = 0; i < 200 && server.callsTo('GET', /\/widgets\/w-probe$/).length === 0; i++) await task();
    await task();
    controller.abort();
    expect(await within(first.then(() => 'loaded'))).toBe('aborted');
    held.resolve({ body: { id: 'w-probe', name: 'probe', version: 1, published: { code: PROBE_ROWS[0]?.code, css: '', manifest: PROBE_ROWS[0]?.manifest } } });
    const instance = await second;
    expect(instance.nodes().find((n) => n.id === 'probe')).toMatchObject({ error: undefined, mounted: true });
    instance.destroy();
    expect(server.open).toBe(0);
  });

  it('<or-view-runtime> removed while loading: its load is aborted and its widgets never mount', async () => {
    const { backend, server } = viewServer(doc([w('label', 'value-display'), w('probe', 'probe')]));
    const held = server.hold('GET', /\/view-studio\/widgets\/w-probe$/);
    const base = live();
    const el = document.createElement('or-view-runtime') as OrViewRuntime;
    el.session = makeSession();
    el.backend = backend;
    el.view = VIEW;
    document.body.append(el);
    for (let i = 0; i < 200 && server.callsTo('GET', /\/widgets\/w-probe$/).length === 0; i++) await task();
    el.remove();
    await task();
    expect(server.callsTo('GET', /\/widgets\/w-probe$/)[0]?.aborted).toBe(true);
    held.resolve({ body: {} });
    await settle();
    expect(sum(lifecycle.mounts)).toBe(0);
    expect(el.viewInstance).toBeUndefined();
    expect(el.stats()).toBeUndefined();
    expect(live()).toBe(base);
    expect(server.open).toBe(0);
  });

  it('aborted while the theme is applied (just before the widgets are built): no widget is built afterwards', async () => {
    const { backend } = viewServer(doc([w('label', 'value-display'), w('probe', 'probe')]));
    const base = live();
    const host = document.createElement('div');
    document.body.append(host);
    const controller = new AbortController();
    let reads = 0;
    // The theme's tokens are read while the instance applies it: the load is aborted right there.
    const info = { name: 't', source: 'view' as const, get tokens(): Record<string, string> { if (++reads === 1) controller.abort(); return {}; } };
    const loading = ViewInstance.load({ session: makeSession(), view: VIEW, host, backend, signal: controller.signal,
      theming: () => Promise.resolve({ info, apply: true }) });
    expect(await within(loading.then(() => 'loaded'))).toBe('aborted');
    await settle();
    expect(reads).toBeGreaterThan(0);
    expect(sum(lifecycle.mounts)).toBe(0);
    expect(host.children).toHaveLength(0);
    expect(widgetElementsInDocument()).toBe(0);
    expect(live()).toBe(base);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 6. A navigation while the previous one is still loading

describe('hardening 6: navigation while the previous navigation is still loading', () => {
  it('latest wins; the abandoned page is fully released; a widget type both wanted still loads for the winner', async () => {
    const f = hostFixture();
    const page = (name: string, content: Record<string, unknown>): void => { f.views.add(view(name, 'PAGE', content, { layoutViewId: f.layout.id })); };
    // `slow` and `next` both use a widget type not loaded yet, whose module request is held.
    page('slow', doc([w('late', 'probe-late'), w('label', 'value-display')], { Data: { Attrs: source('ASSET_ATTRIBUTES', { LiveWebSocket: true, Parameters: { assetId: 'a2' } }) } }));
    page('next', doc([w('late', 'probe-late'), w('label', 'value-display')]));
    // `holding` mounts a probe that waits: its instance has live widgets and resources when it is abandoned.
    page('holding', doc([w('held', 'probe', { Hold: true }), w('probe', 'probe'), w('label', 'value-display')], {
      Data: { Attrs: source('ASSET_ATTRIBUTES', { LiveWebSocket: true, Parameters: { assetId: 'a2' } }) },
    }));
    const destroyed: ViewInstance[] = [];
    const ownDestroy = ViewInstance.prototype.destroy;
    vi.spyOn(ViewInstance.prototype, 'destroy').mockImplementation(function (this: ViewInstance) {
      if (!this.destroyed) destroyed.push(this);
      ownDestroy.call(this);
    });
    const base = ViewInstance.counts().live;
    const h = startHost(f, 'p2');
    await firstPage(h);
    const level = h.stats();

    // 1. The shared widget type.
    const held = f.server.hold('GET', /\/view-studio\/widgets\/w-probe-late$/);
    const first = h.navigate('slow', {});
    for (let i = 0; i < 200 && f.server.callsTo('GET', /\/widgets\/w-probe-late$/).length === 0; i++) await task();
    expect(f.server.callsTo('GET', /\/widgets\/w-probe-late$/)).toHaveLength(1);
    const second = h.navigate('next', {});
    expect(await first).toBe('cancelled');
    await task();
    held.resolve({ body: { id: 'w-probe-late', name: 'probe-late', version: 1, published: { code: PROBE_ROWS[1]?.code, css: '', manifest: PROBE_ROWS[1]?.manifest } } });
    expect(await second).toBe('done');
    await settleSocket();
    const next = pageInstance(h) as ViewInstance;
    expect(next.stats().view).toBe('next');
    expect(next.nodes().find((n) => n.id === 'late')).toMatchObject({ error: undefined, mounted: true });
    expect(ViewInstance.counts().live - base).toBe(2);
    for (const inst of destroyed) expectReleased(inst.stats());
    expect(h.stats()).toMatchObject({ layoutMounts: 1, cancelled: 1 });

    // 2. An abandoned page with widgets mounting (and resources registered) when the next navigation comes.
    gate.hold = deferred<void>();
    const mountsBefore = sum(lifecycle.mounts);
    const third = h.navigate('holding', {});
    for (let i = 0; i < 200 && sum(lifecycle.mounts) < mountsBefore + 2; i++) await task();
    expect(sum(lifecycle.mounts)).toBeGreaterThanOrEqual(mountsBefore + 2);
    const abandoned = destroyed.length;
    const fourth = h.navigate('p2', {});
    expect(await third).toBe('cancelled');
    expect(await fourth).toBe('done');
    await settleSocket();
    // Released while its widget's mount still waits (a mount that never ends must not keep the page alive).
    expect(destroyed.length).toBeGreaterThan(abandoned);
    for (const inst of destroyed) expectReleased(inst.stats());
    expect(ViewInstance.counts().live - base).toBe(2);
    expect(maxOf(lifecycle.destroys)).toBe(1);
    gate.hold.resolve();
    await settleSocket();
    expect(maxOf(lifecycle.destroys)).toBe(1);
    const s = h.stats();
    expect(s.instances.live - base).toBe(2);
    expect(pageInstance(h)?.stats().view).toBe('p2');
    expect(s.socket).toEqual(level.socket);
    expect(s.navigationListeners).toBe(level.navigationListeners);
    expect(s.page).toEqual(level.page);
    expect(sum(lifecycle.destroys)).toBe(sum(lifecycle.mounts) - (s.layout?.mountedWidgets ?? 0) - (s.page?.mountedWidgets ?? 0));
    expect(f.server.open).toBe(0);
  }, 30_000);
});

// ---------------------------------------------------------------------------------------------------------------
// 7. The stats surface in the browser

describe('hardening 7: the debug counters are readable in a browser and carry no secret', () => {
  it('<or-view-host>.stats(), <or-view-runtime>.stats() and viewStudioStats(): numbers, no token, no URL, no value', async () => {
    const f = hostFixture();
    const el = document.createElement('or-view-host') as HTMLElement & { session: unknown; backend: unknown; adapter: unknown; stats(): ViewHostStats | undefined; viewHost: ViewHost | undefined };
    el.session = makeSession();
    el.backend = f.backend;
    el.adapter = new MemoryLocation({ view: 'p1', params: { secretParam: 'do-not-show' } });
    document.body.append(el);
    for (let i = 0; i < 2000 && (el.viewHost?.diagnostics().pageMounts ?? 0) < 1; i++) await task();
    await settleSocket();
    const s = el.stats() as ViewHostStats;
    expect(s).toMatchObject({ layoutMounts: 1, pageMounts: 1, page: { view: 'p1', destroyed: false }, layout: { view: 'shell' } });
    const global = (globalThis as unknown as { viewStudioStats?: typeof viewStudioStats }).viewStudioStats;
    expect(typeof global).toBe('function');
    const all = global?.();
    expect(all?.hosts).toHaveLength(1);
    expect(all?.instances.live).toBeGreaterThanOrEqual(2);
    const page = el.viewHost?.pageElement as OrViewRuntime;
    expect(page.stats()).toEqual(s.page);
    const text = JSON.stringify(all);
    expect(text).not.toMatch(/tok|Bearer|Authorization|wss?:|https?:|websocket|do-not-show|secretParam|Press|Lathe/);
    el.remove();
    await task();
    expect(viewStudioStats().hosts).toHaveLength(0);
  });

  it('the debug panel shows the instance counts (host) and the ctx counters (each instance)', async () => {
    const f = hostFixture();
    const el = document.createElement('or-view-host') as HTMLElement & { session: unknown; backend: unknown; adapter: unknown; debug: boolean; viewHost: ViewHost | undefined; updateComplete: Promise<boolean> };
    el.session = makeSession();
    el.backend = f.backend;
    el.adapter = new MemoryLocation({ view: 'p1', params: {} });
    el.debug = true;
    document.body.append(el);
    for (let i = 0; i < 2000 && (el.viewHost?.diagnostics().pageMounts ?? 0) < 1; i++) await task();
    await el.updateComplete;
    for (let i = 0; i < 200 && !el.shadowRoot?.querySelector('details[data-instance="page"] [data-diag="ctx"]'); i++) await task();
    const sr = el.shadowRoot as ShadowRoot;
    expect(sr.querySelector('[data-diag="instances"]')?.textContent).toMatch(/^\d+ alive \(created \d+, destroyed \d+\)$/);
    expect(sr.querySelector('details[data-instance="page"] [data-diag="ctx"]')?.textContent).toBe('timers 4, resize observers 2, listeners 2');
    el.remove();
    await task();
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 8. One widget host

describe('hardening 8: what a widget registers through ctx is counted and released', () => {
  it('ctx.navigation.onChange subscribed and released 1000 times leaves nothing behind (no growing release list)', async () => {
    const navListeners = new Set<unknown>();
    const navigation = {
      current: () => ({ view: 'v', params: {} }), navigate: () => Promise.resolve(true), open: () => undefined,
      hrefFor: () => '#', back: () => undefined,
      onChange: (cb: unknown) => { navListeners.add(cb); return () => { navListeners.delete(cb); }; },
    } as unknown as NavigationContext;
    let ctxRef: { navigation?: NavigationContext; setTimeout(cb: () => void, ms?: number): number; clearTimer(id: number): void } | undefined;
    const shared = ctxResources();
    const parent = document.createElement('div');
    document.body.append(parent);
    const host = new WidgetHost({
      parent, module: { default: class { mount(_r: ShadowRoot, ctx: typeof ctxRef): void { ctxRef = ctx; } } },
      manifest: normalizeManifest({ name: 'nav', properties: {} }), mode: 'runtime', realm: 'r', locale: 'en',
      services: { navigation }, resources: shared,
    });
    expect(await host.mount()).toBe(true);
    for (let i = 0; i < 1000; i++) {
      const off = ctxRef?.navigation?.onChange(() => undefined);
      const id = ctxRef?.setTimeout(() => undefined, 1000) ?? 0;
      off?.();
      off?.();
      ctxRef?.clearTimer(id);
    }
    expect(navListeners.size).toBe(0);
    expect(host.resources).toEqual({ timers: 0, resizeObservers: 0, listeners: 0 });
    expect(shared).toEqual({ timers: 0, resizeObservers: 0, listeners: 0 });
    // Released registrations leave the host's release list (it used to keep every one until destroy).
    expect((host as unknown as { disposers: { size: number } }).disposers.size).toBe(0);
    ctxRef?.navigation?.onChange(() => undefined);
    ctxRef?.setTimeout(() => undefined, 1000);
    expect(shared).toEqual({ timers: 1, resizeObservers: 0, listeners: 1 });
    host.destroy();
    expect(navListeners.size).toBe(0);
    expect(shared).toEqual({ timers: 0, resizeObservers: 0, listeners: 0 });
  });
});
