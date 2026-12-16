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

import { afterEach, describe, expect, it, vi } from 'vitest';
import { BindingEngine, writePath } from '../src/runtime/bindings.js';
import type { BindingDefinition } from '../src/runtime/document.js';
import { Scope, defaultEnvironment } from '../src/runtime/scope.js';
import { MAX_PASSES, ValueStore, endpointKey } from '../src/runtime/store.js';

const tick = (): Promise<void> => new Promise((r) => queueMicrotask(r));

function binding(id: string, from: [BindingDefinition['SourceArea'], string, string, BindingDefinition['SourceBaseType']],
  to: [BindingDefinition['TargetArea'], string, string, BindingDefinition['TargetBaseType']]): BindingDefinition {
  return {
    Id: id, SourceArea: from[0], SourceId: from[1], SourceProperty: from[2], SourceBaseType: from[3],
    TargetArea: to[0], TargetId: to[1], TargetProperty: to[2], TargetBaseType: to[3],
  };
}

function harness(bindings: BindingDefinition[]) {
  const widgetCalls: Array<[string, Record<string, unknown>]> = [];
  const dataCalls: Array<[string, string, unknown]> = [];
  const viewCalls: Array<[string, unknown]> = [];
  const failures: Array<[string, string]> = [];
  const cycles: string[][] = [];
  const passes: number[] = [];
  let engine: BindingEngine;
  const store = new ValueStore({
    onPass: (changed) => { passes.push(changed.size); engine.onPass(changed); },
    onFlushEnd: () => engine.onFlushEnd(),
    onCycle: (pending) => engine.onCycle(pending),
    onError: (e) => { throw e; },
  });
  engine = new BindingEngine(store, {
    deliverWidget: (id, props) => widgetCalls.push([id, props]),
    deliverData: (key, name, value) => dataCalls.push([key, name, value]),
    deliverView: (name, value) => viewCalls.push([name, value]),
  }, {
    conversionFailure: (id, reason) => failures.push([id, reason]),
    bindingProblem: (id, reason) => failures.push([id, reason]),
    cycle: (ids) => cycles.push(ids),
  }, () => 'root');
  engine.setBindings(bindings);
  return { store, engine, widgetCalls, dataCalls, viewCalls, failures, cycles, passes };
}

describe('value store', () => {
  it('flushes once per microtask and ignores writes that do not change the value', async () => {
    const onPass = vi.fn();
    const store = new ValueStore({ onPass, onFlushEnd: vi.fn(), onCycle: vi.fn(), onError: vi.fn() });
    expect(store.write('k', { a: [1, 2] })).toBe(true);
    expect(store.write('k2', 1)).toBe(true);
    expect(onPass).not.toHaveBeenCalled();
    await tick();
    expect(onPass).toHaveBeenCalledTimes(1);
    expect([...(onPass.mock.calls[0]?.[0] as Set<string>)].sort()).toEqual(['k', 'k2']);
    expect(store.write('k', { a: [1, 2] })).toBe(false);
    await tick();
    expect(onPass).toHaveBeenCalledTimes(1);
    expect(store.flushes).toBe(1);
  });

  it('runs afterFlush callbacks after the passes, in order', async () => {
    const order: string[] = [];
    const store = new ValueStore({ onPass: () => order.push('pass'), onFlushEnd: () => order.push('end'), onCycle: vi.fn(), onError: vi.fn() });
    store.afterFlush(() => order.push('handler 1'));
    store.write('a', 1);
    store.afterFlush(() => order.push('handler 2'));
    await tick();
    expect(order).toEqual(['pass', 'end', 'handler 1', 'handler 2']);
    await store.whenIdle();
  });

  it(`cuts a cycle after ${MAX_PASSES} passes and reports the bindings involved`, async () => {
    // A divergent cycle: each side writes the other's value into a sub path of its own, so it never settles.
    const h = harness([
      binding('b-1', ['UI', 'x', 'Value', 'JSON'], ['UI', 'y', 'Value.inner', 'JSON']),
      binding('b-2', ['UI', 'y', 'Value', 'JSON'], ['UI', 'x', 'Value.inner', 'JSON']),
    ]);
    h.store.write(endpointKey('UI', 'x', 'Value'), { n: 1 });
    await h.store.whenIdle();
    expect(h.passes).toHaveLength(MAX_PASSES);
    expect(h.cycles).toHaveLength(1);
    expect(h.cycles[0]?.length).toBeGreaterThan(0);
    for (const id of h.cycles[0] ?? []) expect(['b-1', 'b-2']).toContain(id);
    expect(h.store.cycles).toBe(1);
  });

  it('a converging chain is not a cycle', async () => {
    const h = harness([
      binding('b-1', ['UI', 'a', 'Text', 'STRING'], ['UI', 'b', 'Text', 'STRING']),
      binding('b-2', ['UI', 'b', 'Text', 'STRING'], ['UI', 'a', 'Text', 'STRING']),
    ]);
    h.store.write(endpointKey('UI', 'a', 'Text'), 'hello');
    await h.store.whenIdle();
    expect(h.cycles).toEqual([]);
    expect(h.store.get(endpointKey('UI', 'b', 'Text'))).toBe('hello');
  });
});

describe('identity writes (data source outputs)', () => {
  it('a different reference is a change, the same reference is not; nothing is walked', async () => {
    const onPass = vi.fn();
    const store = new ValueStore({ onPass, onFlushEnd: vi.fn(), onCycle: vi.fn(), onError: vi.fn() });
    const rows = [{ a: 1 }];
    expect(store.write('k', rows, 'identity')).toBe(true);
    expect(store.write('k', rows, 'identity')).toBe(false);
    expect(store.write('k', [{ a: 1 }], 'identity')).toBe(true);
    // A value whose comparison would throw if it were walked.
    const trap = new Proxy({}, { ownKeys: () => { throw new Error('walked'); } });
    expect(store.write('t', trap, 'identity')).toBe(true);
    expect(store.write('t', trap, 'identity')).toBe(false);
    await store.whenIdle();
    expect(onPass).toHaveBeenCalledTimes(1);
  });

  it('a bound DATATABLE reaches its target by identity: the same rows again deliver nothing new to the store', async () => {
    const h = harness([binding('b-1', ['Data', 'Q', 'rows', 'DATATABLE'], ['UI', 'table', 'Data', 'DATATABLE'])]);
    const rows = [{ id: 1 }];
    h.store.write(endpointKey('Data', 'Q', 'rows'), rows, 'identity');
    await h.store.whenIdle();
    expect(h.widgetCalls).toEqual([['table', { Data: rows }]]);
    expect(h.store.get(endpointKey('UI', 'table', 'Data'))).toBe(rows);
    h.store.write(endpointKey('Data', 'Q', 'rows'), rows, 'identity');
    await h.store.whenIdle();
    expect(h.widgetCalls).toHaveLength(1);
  });
});

/**
 * Browsers throw "Illegal invocation" when a host function (queueMicrotask, setTimeout, requestAnimationFrame, fetch,
 * ...) is called with a `this` other than the global object, which happens when a stored reference is called as a
 * method (`this.schedule(cb)`). These strict stand-ins throw the same way, so a detached reference fails here.
 */
describe('no detached browser functions', () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const names = ['queueMicrotask', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const saved = new Map<string, unknown>();
  const strict = (): void => {
    for (const name of names) {
      const original = g[name] as ((...args: unknown[]) => unknown) | undefined;
      saved.set(name, original);
      g[name] = function strictHost(this: unknown, ...args: unknown[]): unknown {
        if (this !== undefined && this !== globalThis) throw new TypeError(`Illegal invocation (${name})`);
        return original ? original.apply(globalThis, args) : undefined;
      };
    }
  };
  afterEach(() => {
    for (const [name, fn] of saved) g[name] = fn;
    saved.clear();
  });

  it('the store schedules its flush without an injected scheduler', async () => {
    strict();
    const onPass = vi.fn();
    const store = new ValueStore({ onPass, onFlushEnd: vi.fn(), onCycle: vi.fn(), onError: (e) => { throw e; } });
    expect(() => store.write('k', 1)).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
    expect(onPass).toHaveBeenCalledTimes(1);
  });

  it('the default environment and the scope call timers and animation frames as plain functions', async () => {
    strict();
    const env = defaultEnvironment();
    expect(typeof env.requestAnimationFrame).toBe('function');
    const scope = new Scope(env);
    let ran = 0;
    expect(() => {
      scope.clearTimeout(scope.setTimeout(() => { ran++; }, 1));
      scope.clearInterval(scope.setInterval(() => { ran++; }, 1));
      scope.cancelFrame(scope.requestFrame(() => { ran++; }));
      scope.setTimeout(() => { ran++; }, 0);
      scope.requestFrame(() => { ran++; });
    }).not.toThrow();
    await new Promise((r) => setTimeout(r, 50));
    expect(ran).toBe(2);
    scope.close();
    expect(scope.counts()).toMatchObject({ timers: 0 });
  });
});

describe('binding engine', () => {
  it('reads sub paths, converts and delivers one setProps per widget per flush', async () => {
    const h = harness([
      binding('b-1', ['UI', 'table', 'SelectedRow.id', 'JSON'], ['UI', 'label', 'Value', 'STRING']),
      binding('b-2', ['UI', 'table', 'SelectedRow.temp', 'JSON'], ['UI', 'label', 'Unit', 'STRING']),
      binding('b-3', ['Data', 'Attrs', 'values.temperature', 'JSON'], ['UI', 'label', 'Decimals', 'STRING']),
      binding('b-4', ['UI', 'table', 'SelectedRow.id', 'JSON'], ['Data', 'Attrs', 'Parameters.assetId', 'STRING']),
      binding('b-5', ['View', 'root', 'machine', 'STRING'], ['UI', 'label', 'Label', 'STRING']),
    ]);
    h.store.write(endpointKey('UI', 'table', 'SelectedRow'), { id: 'a1', temp: 21.5 });
    h.store.write(endpointKey('Data', 'Attrs', 'values'), { temperature: 3 });
    h.store.write(endpointKey('View', '', 'machine'), 'M1');
    await h.store.whenIdle();
    expect(h.widgetCalls).toEqual([['label', { Value: 'a1', Unit: '21.5', Decimals: '3', Label: 'M1' }]]);
    expect(h.dataCalls).toEqual([['Attrs', 'assetId', 'a1']]);
    // A missing sub path delivers null (the target is cleared).
    h.store.write(endpointKey('UI', 'table', 'SelectedRow'), null);
    await h.store.whenIdle();
    expect(h.widgetCalls.at(-1)).toEqual(['label', { Value: null, Unit: null }]);
    expect(h.dataCalls.at(-1)).toEqual(['Attrs', 'assetId', null]);
  });

  it('a failed conversion delivers nothing and is reported once per binding', async () => {
    const h = harness([binding('b-1', ['UI', 'in', 'Text', 'STRING'], ['UI', 'out', 'Value', 'NUMBER'])]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    h.store.write(endpointKey('UI', 'in', 'Text'), 'abc');
    await h.store.whenIdle();
    h.store.write(endpointKey('UI', 'in', 'Text'), 'xyz');
    await h.store.whenIdle();
    expect(h.widgetCalls).toEqual([]);
    expect(h.failures).toHaveLength(1);
    expect(h.failures[0]?.[0]).toBe('b-1');
    h.store.write(endpointKey('UI', 'in', 'Text'), ' 12 ');
    await h.store.whenIdle();
    expect(h.widgetCalls).toEqual([['out', { Value: 12 }]]);
    warn.mockRestore();
  });

  it('chains propagate through widget properties in later passes of the same flush', async () => {
    const h = harness([
      binding('b-1', ['View', 'root', 'p', 'STRING'], ['UI', 'a', 'Text', 'STRING']),
      binding('b-2', ['UI', 'a', 'Text', 'STRING'], ['UI', 'b', 'Text', 'STRING']),
    ]);
    h.store.write(endpointKey('View', '', 'p'), 'v');
    await h.store.whenIdle();
    expect(h.passes).toHaveLength(3);
    expect(h.widgetCalls).toEqual([['a', { Text: 'v' }], ['b', { Text: 'v' }]]);
  });

  it('a data target other than Parameters.<name> is a reported problem', async () => {
    const h = harness([binding('b-1', ['View', 'root', 'p', 'STRING'], ['Data', 'Q', 'rows', 'STRING'])]);
    h.store.write(endpointKey('View', '', 'p'), 'v');
    await h.store.whenIdle();
    expect(h.dataCalls).toEqual([]);
    expect(h.failures.map((f) => f[0])).toEqual(['b-1']);
  });

  it('writePath builds nested values immutably', () => {
    const base = { a: { b: 1, c: 2 } };
    const next = writePath(base, 'a.b', 5);
    expect(next).toEqual({ a: { b: 5, c: 2 } });
    expect(base.a.b).toBe(1);
    expect(writePath(undefined, 'x.y', 1)).toEqual({ x: { y: 1 } });
  });
});
