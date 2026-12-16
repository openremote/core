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
 * Feedback loops that never settle cannot starve the event loop: flushes of the value store that follow each other by
 * microtask are limited per task (`MAX_CHAINED_FLUSHES`), and so are the `update` calls of one widget host
 * (`MAX_UPDATES_PER_TASK`). Past the limit the work waits for a new task; a chain that keeps going task after task is
 * cut and reported. Covered: a binding cycle through two widgets, an event cycle through a widget's service, the same
 * cycles on the bare store, a host fed back by its own output, and a long but finite chain (deferred, nothing lost).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_UPDATES_PER_TASK, WidgetHost } from '../src/core/widget-host.js';
import { normalizeManifest } from '../src/core/manifest.js';
import { MAX_CHAINED_FLUSHES, ValueStore } from '../src/runtime/store.js';
import { ViewInstance } from '../src/runtime/view-instance.js';
import { makeBackend, makeSession, type WidgetRow } from './builder-fakes.js';

/** One macrotask (what a looping microtask chain would never let run). */
const task = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });

let updates = 0;
let invokes = 0;

interface EchoCtx {
  setProp(name: string, value: unknown): void;
  emit(event: string, payload?: unknown): void;
}

/** Writes `Out = In + 1` on every update (bound back, it never settles); its service `Ping` emits `Ping`. */
class Echo {
  private ctx: EchoCtx | undefined;
  mount(_root: ShadowRoot, ctx: EchoCtx): void { this.ctx = ctx; }
  update(changed: string[], all: Record<string, unknown>): void {
    updates++;
    if (changed.includes('In')) this.ctx?.setProp('Out', (typeof all['In'] === 'number' ? all['In'] : 0) + 1);
  }
  invoke(service: string): void {
    invokes++;
    if (service === 'Ping') this.ctx?.emit('Ping');
  }
}

const ECHO_MANIFEST = {
  name: 'echo', displayName: 'Echo', category: 'Test', isContainer: false, isFlexContainer: false,
  properties: {
    In: { baseType: 'NUMBER', isBindingTarget: true, isBindingSource: false, defaultValue: 0 },
    Out: { baseType: 'NUMBER', isBindingTarget: false, isBindingSource: true, defaultValue: 0 },
  },
  events: ['Ping'], services: ['Ping'],
};
const ECHO_ROWS: WidgetRow[] = [
  { id: 'w-echo', name: 'echo', code: '// echo (feedback guard test)\nexport default class Echo {}\n', manifest: ECHO_MANIFEST, module: { default: Echo } },
];

type WNode = { Properties: Record<string, unknown>; Widgets: WNode[] };
const w = (Id: string, props: Record<string, unknown> = {}): WNode => ({ Properties: { Id, Type: 'echo', Area: 'UI', ...props }, Widgets: [] });
const bind = (Id: string, from: string, to: string): Record<string, unknown> => ({
  Id, SourceArea: 'UI', SourceId: from, SourceProperty: 'Out', SourceBaseType: 'NUMBER', TargetArea: 'UI', TargetId: to,
  TargetProperty: 'In', TargetBaseType: 'NUMBER',
});
const doc = (widgets: WNode[], extra: Record<string, unknown>): Record<string, unknown> => ({
  schemaVersion: 1, UI: { Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' }, Widgets: widgets },
  Data: {}, DataBindings: [], Events: [], ...extra,
});

let warnings: string[] = [];
beforeEach(() => {
  updates = 0;
  invokes = 0;
  warnings = [];
  vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => { warnings.push(a.map(String).join(' ')); });
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

async function load(name: string, content: Record<string, unknown>): Promise<ViewInstance> {
  const host = document.createElement('div');
  document.body.append(host);
  const { backend } = makeBackend(makeSession(), { extraRows: ECHO_ROWS });
  return ViewInstance.load({ session: makeSession(), definition: { content, parameters: {}, id: name, name }, host, backend });
}

/** Counts macrotasks that run while `n` tasks are awaited (each one proves that the event loop is alive). */
async function tasksAlive(n: number): Promise<number> {
  let ran = 0;
  for (let i = 0; i < n; i++) {
    await task();
    ran++;
  }
  return ran;
}

describe('feedback loop guard (view)', () => {
  it('a binding cycle through two widgets: the page keeps getting tasks, the chain is cut and reported once', async () => {
    const instance = await load('binding-loop', doc([w('a'), w('b')], { DataBindings: [bind('b-1', 'a', 'b'), bind('b-2', 'b', 'a')] }));
    // The first update of each widget starts the loop (Out = In + 1 travels a -> b -> a ...).
    expect(await tasksAlive(12)).toBe(12);
    const afterCut = updates;
    expect(afterCut).toBeGreaterThan(MAX_CHAINED_FLUSHES);
    // Cut: no more updates once it stopped.
    await tasksAlive(5);
    expect(updates).toBe(afterCut);
    const report = warnings.filter((m) => m.includes('values kept changing'));
    expect(report).toHaveLength(1);
    expect(report[0]).toContain('view "binding-loop"');
    expect(report[0]).toMatch(/UI (a|b)\.Out/);
    expect(report[0]).toMatch(/bindings: b-[12]/);
    expect(instance.diagnostics().cycles.length).toBeGreaterThanOrEqual(1);
    instance.destroy();
  });

  it('an event cycle (an event whose handler is a service that emits the same event): cut and reported with the handler', async () => {
    const events = [{ Id: 'e-1', TriggerArea: 'UI', TriggerId: 'p', TriggerEvent: 'Ping', HandlerArea: 'UI', HandlerId: 'p', HandlerService: 'Ping' }];
    const instance = await load('event-loop', doc([w('p')], { Events: events }));
    await tasksAlive(2);
    // A user action starts it (the widget emits Ping; the handler calls its service Ping, which emits Ping ...).
    instance.trigger('UI', 'p', 'Ping', {});
    expect(await tasksAlive(12)).toBe(12);
    const afterCut = invokes;
    expect(afterCut).toBeGreaterThan(10);
    await tasksAlive(5);
    expect(invokes).toBe(afterCut);
    const report = warnings.filter((m) => m.includes('values kept changing'));
    expect(report).toHaveLength(1);
    expect(report[0]).toContain('handlers: event e-1 (p.Ping -> p.Ping)');
    instance.destroy();
  });
});

describe('feedback loop guard (store)', () => {
  it('a write that comes back by microtask after every flush (a widget hop): deferred, then cut, the event loop alive', async () => {
    const cuts: Array<{ pending: string[]; handlers: readonly string[] }> = [];
    let n = 0;
    const store: ValueStore = new ValueStore({
      onPass: () => undefined,
      onFlushEnd: () => { queueMicrotask(() => { store.write('UI\u0000a\u0000Out', ++n); }); },
      onCycle: vi.fn(),
      onChainCut: (pending, handlers) => cuts.push({ pending: [...pending], handlers }),
      onError: (e) => { throw e; },
    });
    store.write('UI\u0000a\u0000Out', 0);
    expect(await tasksAlive(10)).toBe(10);
    expect(cuts).toHaveLength(1);
    expect(cuts[0]?.pending).toEqual(['UI\u0000a\u0000Out']);
    expect(store.deferrals).toBeGreaterThanOrEqual(1);
    expect(store.chainCuts).toBe(1);
    const stopped = n;
    await tasksAlive(3);
    expect(n).toBe(stopped);
  });

  it('an event handler that queues itself again: the handlers are dropped and named', async () => {
    const cuts: Array<readonly string[]> = [];
    let runs = 0;
    const store = new ValueStore({ onPass: vi.fn(), onFlushEnd: vi.fn(), onCycle: vi.fn(), onChainCut: (_p, h) => cuts.push(h), onError: vi.fn() });
    const again = (): void => { runs++; queueMicrotask(() => store.afterFlush(again, 'event e-9')); };
    store.afterFlush(again, 'event e-9');
    expect(await tasksAlive(10)).toBe(10);
    expect(cuts).toEqual([['event e-9']]);
    const stopped = runs;
    await tasksAlive(3);
    expect(runs).toBe(stopped);
  });

  it('many flushes in many tasks, each task below the limit (a busy page): nothing deferred or cut, also under fake timers', async () => {
    vi.useFakeTimers();
    try {
      const store = new ValueStore({ onPass: vi.fn(), onFlushEnd: vi.fn(), onCycle: vi.fn(), onChainCut: vi.fn(), onError: vi.fn() });
      let n = 0;
      for (let t = 0; t < 10; t++) {
        for (let i = 0; i < MAX_CHAINED_FLUSHES - 10; i++) {
          store.write('k', ++n);
          await Promise.resolve();
        }
        // A real task boundary (the fake clock does not move; the guard does not depend on it).
        await new Promise<void>((resolve) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); resolve(); }; c.port2.postMessage(null); });
      }
      await store.whenIdle();
      expect(store.flushes).toBe(10 * (MAX_CHAINED_FLUSHES - 10));
      expect(store.deferrals).toBe(0);
      expect(store.chainCuts).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a long chain that ends: deferred to later tasks, every value delivered, nothing cut', async () => {
    const seen: number[] = [];
    let n = 0;
    const LENGTH = MAX_CHAINED_FLUSHES + 50;
    const store: ValueStore = new ValueStore({
      onPass: () => { seen.push(store.get('k') as number); },
      onFlushEnd: () => { if (n < LENGTH) queueMicrotask(() => { store.write('k', ++n); }); },
      onCycle: vi.fn(),
      onChainCut: vi.fn(),
      onError: (e) => { throw e; },
    });
    store.write('k', 0);
    await tasksAlive(6);
    await store.whenIdle();
    expect(seen.at(-1)).toBe(LENGTH);
    expect(seen).toHaveLength(LENGTH + 1);
    expect(store.deferrals).toBe(1);
    expect(store.chainCuts).toBe(0);
  });
});

describe('feedback loop guard (widget host)', () => {
  it('a host whose output is fed straight back: updates wait for later tasks, then the changes are dropped, warned', async () => {
    const hostWarnings: string[] = [];
    let host: WidgetHost;
    const parent = document.createElement('div');
    document.body.append(parent);
    host = new WidgetHost({
      parent, module: { default: Echo }, manifest: normalizeManifest(ECHO_MANIFEST), mode: 'runtime', realm: 'master', locale: 'en',
      // The output goes straight back into the input (as a binding would, without a store in between).
      onSetProp: (name, value) => { if (name === 'Out') host.setProps({ In: value }); },
      onWarn: (m) => hostWarnings.push(m),
    });
    await host.mount();
    expect(await tasksAlive(10)).toBe(10);
    const stopped = updates;
    expect(stopped).toBeGreaterThan(MAX_UPDATES_PER_TASK);
    await tasksAlive(3);
    expect(updates).toBe(stopped);
    expect(hostWarnings.some((m) => m.includes('the next updates wait for a new task'))).toBe(true);
    expect(hostWarnings.filter((m) => m.includes('were dropped'))).toHaveLength(1);
    host.destroy();
  });
});
