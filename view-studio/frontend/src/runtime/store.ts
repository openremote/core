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
 * Value store of one view instance (docs/views.md, "Bindings"): one value per endpoint (area, id, property). Writes
 * that do not change the value are ignored: by deep equality for values written by widgets and parameters (small,
 * often rebuilt with the same content), by identity for data source outputs and bound deliveries (`'identity'`:
 * the writer hands over a new array or object only when it changed, so a large DATATABLE value is never deep compared).
 * Changed endpoints are collected and flushed once per microtask. A pass hands the changed endpoints to the binding engine, whose deliveries may write again; those run in
 * the next pass. After 20 passes the flush is cut and reported as a cycle. Callbacks queued with `afterFlush` (event
 * handlers) run after the passes, so that they see the values of the same user action. Flushes that follow each other
 * by microtask are limited per task (`MAX_CHAINED_FLUSHES`), so a feedback loop through widgets or events cannot keep
 * the main thread busy.
 */
import { nextTask, sameValue } from '../core/widget-host.js';
import type { Area } from './document.js';

export type EndpointKey = string;

const SEP = '\u0000';

export function endpointKey(area: Area, id: string, property: string): EndpointKey {
  return `${area}${SEP}${id}${SEP}${property}`;
}

export function parseEndpointKey(key: EndpointKey): { area: Area; id: string; property: string } {
  const [area, id, property] = key.split(SEP);
  return { area: (area ?? 'UI') as Area, id: id ?? '', property: property ?? '' };
}

export const MAX_PASSES = 20;

/**
 * A flush can lead to the next one through a microtask (a widget's `update` writes an output, an event handler
 * writes or executes something), so a feedback loop through widgets or events never trips `MAX_PASSES` and, being
 * all microtasks, would keep the main thread busy forever. At most `MAX_CHAINED_FLUSHES` flushes run within one task;
 * past that the next flush waits for a new task (`nextTask`), so rendering, input and timers get their turn. A loading
 * page needs a dozen or so. When the flushes keep going past the limit in more than `MAX_CHAIN_TASKS` tasks in a row
 * the chain does not settle: its pending changes and event handlers are dropped and reported (`onChainCut`).
 */
export const MAX_CHAINED_FLUSHES = 200;
export const MAX_CHAIN_TASKS = 3;

/** How `write` decides whether a value changed: structural equality, or identity (`Object.is`). */
export type WriteCompare = 'deep' | 'identity';

export interface StoreHooks {
  /** One pass: the endpoints whose value changed (or that were touched) since the previous pass. */
  onPass(changed: ReadonlySet<EndpointKey>): void;
  /** After the last pass of a flush (deliveries that are batched per flush). */
  onFlushEnd(): void;
  /** The flush was cut after `MAX_PASSES`; `pending` are the endpoints that were still changing. */
  onCycle(pending: ReadonlySet<EndpointKey>): void;
  /**
   * A chain of flushes that did not settle was cut (`MAX_CHAINED_FLUSHES`): `pending` are the endpoints whose changes
   * were dropped, `handlers` the labels of the dropped event handlers (`afterFlush`).
   */
  onChainCut?(pending: ReadonlySet<EndpointKey>, handlers: readonly string[]): void;
  onError(error: unknown): void;
}

export class ValueStore {
  private readonly values = new Map<EndpointKey, unknown>();
  private dirty = new Set<EndpointKey>();
  private readonly after: Array<() => void> = [];
  private readonly afterLabels: string[] = [];
  private scheduled = false;
  private running = false;
  private closed = false;
  private idleWaiters: Array<() => void> = [];
  /** Flushes run in the current task, whether it went past the limit, and tasks in a row that did. */
  private chained = 0;
  private chainReset = false;
  private overLimit = false;
  private overLimitTasks = 0;
  /** Number of completed flushes (diagnostics). */
  flushes = 0;
  /** Number of cut cycles (diagnostics). */
  cycles = 0;
  /** Flushes moved to a new task because too many ran in one (diagnostics). */
  deferrals = 0;
  /** Chains of flushes cut because they did not settle (diagnostics). */
  chainCuts = 0;

  constructor(private readonly hooks: StoreHooks, private readonly schedule: (cb: () => void) => void = (cb) => queueMicrotask(cb)) {}

  has(key: EndpointKey): boolean {
    return this.values.has(key);
  }

  get(key: EndpointKey): unknown {
    return this.values.get(key);
  }

  get size(): number {
    return this.values.size;
  }

  keys(): IterableIterator<EndpointKey> {
    return this.values.keys();
  }

  /**
   * Sets a value; true when it changed (and a flush is scheduled). `compare` `'identity'` treats any other reference
   * as a change and never walks the value (data source outputs, docs/views.md, "Bindings").
   */
  write(key: EndpointKey, value: unknown, compare: WriteCompare = 'deep'): boolean {
    if (this.closed) return false;
    if (this.values.has(key)) {
      const old = this.values.get(key);
      if (compare === 'identity' ? Object.is(old, value) : sameValue(old, value)) return false;
    }
    this.values.set(key, value);
    this.markDirty(key);
    return true;
  }

  /** Removes a value without propagating anything (used when a widget or data source goes away). */
  delete(key: EndpointKey): void {
    this.values.delete(key);
    this.dirty.delete(key);
  }

  /** Propagates an endpoint again although its value did not change (initial push, re-registered bindings). */
  touch(key: EndpointKey): void {
    if (this.closed || !this.values.has(key)) return;
    this.markDirty(key);
  }

  /** Runs `cb` after the current (or next) flush; `label` names it when a chain is cut (an event link). */
  afterFlush(cb: () => void, label = ''): void {
    if (this.closed) return;
    this.after.push(cb);
    this.afterLabels.push(label);
    this.scheduleFlush();
  }

  /** Resolves when no flush is pending (tests and the builder use it). */
  whenIdle(): Promise<void> {
    if (!this.scheduled && !this.running && this.dirty.size === 0 && this.after.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  get pending(): boolean {
    return this.scheduled || this.running || this.dirty.size > 0 || this.after.length > 0;
  }

  private markDirty(key: EndpointKey): void {
    this.dirty.add(key);
    if (!this.running) this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.scheduled || this.closed) return;
    const run = (): void => {
      this.scheduled = false;
      this.flush();
    };
    if (this.chained < MAX_CHAINED_FLUSHES) {
      this.scheduled = true;
      this.schedule(run);
      return;
    }
    if (!this.overLimit) {
      this.overLimit = true;
      this.overLimitTasks++;
    }
    if (this.overLimitTasks > MAX_CHAIN_TASKS) {
      this.cutChain();
      return;
    }
    // Too many flushes in this task: the next one waits for a new task.
    this.scheduled = true;
    this.deferrals++;
    nextTask(run);
  }

  /** Counts a flush of the current task; the count starts again in the next task. */
  private countChained(): void {
    this.chained++;
    if (this.chainReset) return;
    this.chainReset = true;
    nextTask(() => {
      this.chainReset = false;
      this.chained = 0;
      if (!this.overLimit) this.overLimitTasks = 0;
      this.overLimit = false;
    });
  }

  /** Drops what keeps a non-settling chain going (pending changes and event handlers) and reports it. */
  private cutChain(): void {
    const pending = this.dirty;
    this.dirty = new Set();
    this.after.length = 0;
    const handlers = this.afterLabels.splice(0).filter((l) => l !== '');
    this.overLimitTasks = 0;
    this.chainCuts++;
    this.safe(() => this.hooks.onChainCut?.(pending, handlers));
    if (!this.scheduled && !this.running) {
      const waiters = this.idleWaiters.splice(0);
      for (const w of waiters) w();
    }
  }

  /** Runs the flush now (normally called from the microtask). */
  flush(): void {
    if (this.running || this.closed) return;
    this.countChained();
    this.running = true;
    try {
      let passes = 0;
      while (this.dirty.size > 0 && !this.closed) {
        if (passes >= MAX_PASSES) {
          const pending = this.dirty;
          this.dirty = new Set();
          this.cycles++;
          this.safe(() => this.hooks.onCycle(pending));
          break;
        }
        passes++;
        const batch = this.dirty;
        this.dirty = new Set();
        this.safe(() => this.hooks.onPass(batch));
      }
      if (passes > 0 && !this.closed) {
        this.safe(() => this.hooks.onFlushEnd());
        this.flushes++;
      }
    } finally {
      this.running = false;
    }
    // Event handlers run after the flush; whatever they write is flushed in a new microtask.
    const callbacks = this.after.splice(0);
    this.afterLabels.length = 0;
    for (const cb of callbacks) {
      if (this.closed) break;
      this.safe(cb);
    }
    if (this.dirty.size > 0 || this.after.length > 0) this.scheduleFlush();
    if (!this.scheduled && !this.running) {
      const waiters = this.idleWaiters.splice(0);
      for (const w of waiters) w();
    }
  }

  private safe(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      this.hooks.onError(e);
    }
  }

  close(): void {
    this.closed = true;
    this.dirty.clear();
    this.after.length = 0;
    this.afterLabels.length = 0;
    this.values.clear();
    const waiters = this.idleWaiters.splice(0);
    for (const w of waiters) w();
  }
}
