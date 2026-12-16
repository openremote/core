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
 * Disposal scope of one view instance: every timer and listener the runtime creates goes through it, so that
 * `destroy()` releases all of them and the diagnostics can count what is still alive (the leak tests assert zero).
 */

/** Clock, timers and document of the runtime; injectable for tests. Defaults to the global ones. */
export interface RuntimeEnvironment {
  setTimeout(cb: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
  setInterval(cb: () => void, ms: number): unknown;
  clearInterval(id: unknown): void;
  now(): number;
  document: Document | undefined;
  /** One callback before the next repaint; absent outside browsers (a 16 ms timeout is used then). */
  requestAnimationFrame?(cb: () => void): unknown;
  cancelAnimationFrame?(id: unknown): void;
}

/** Delay of the frame fallback when the environment has no `requestAnimationFrame`. */
export const FRAME_FALLBACK_MS = 16;

/**
 * The global timers, clock and document. Every member is an arrow that looks the global up at call time: a stored
 * reference to a browser function (`queueMicrotask`, `setTimeout`, `requestAnimationFrame`, `fetch`, ...) called as a
 * method of another object throws "Illegal invocation" in browsers, and fake timers installed after the instance was
 * created must be used.
 */
export function defaultEnvironment(): RuntimeEnvironment {
  const g = globalThis as { requestAnimationFrame?: (cb: () => void) => number; cancelAnimationFrame?: (id: number) => void };
  const env: RuntimeEnvironment = {
    setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
    clearTimeout: (id) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>),
    setInterval: (cb, ms) => globalThis.setInterval(cb, ms),
    clearInterval: (id) => globalThis.clearInterval(id as ReturnType<typeof setInterval>),
    now: () => Date.now(),
    document: typeof document === 'undefined' ? undefined : document,
  };
  if (typeof g.requestAnimationFrame === 'function') {
    env.requestAnimationFrame = (cb) => (globalThis as typeof g).requestAnimationFrame?.(() => cb());
    env.cancelAnimationFrame = (id) => (globalThis as typeof g).cancelAnimationFrame?.(id as number);
  }
  return env;
}

/** A monotonic clock for durations (diagnostics); `Date.now` where `performance` is missing. */
export function monotonicNow(): number {
  const p = (globalThis as { performance?: { now?: () => number } }).performance;
  return p && typeof p.now === 'function' ? p.now() : Date.now();
}

export class Scope {
  private readonly timeouts = new Set<unknown>();
  private readonly intervals = new Set<unknown>();
  private readonly frames = new Map<object, { id: unknown; viaTimeout: boolean }>();
  private readonly listeners = new Set<() => void>();
  private readonly disposers = new Set<() => void>();
  private closed = false;

  constructor(readonly env: RuntimeEnvironment = defaultEnvironment()) {}

  get isClosed(): boolean { return this.closed; }

  setTimeout(cb: () => void, ms: number): unknown {
    if (this.closed) return undefined;
    const id = this.env.setTimeout(() => {
      this.timeouts.delete(id);
      cb();
    }, ms);
    this.timeouts.add(id);
    return id;
  }

  clearTimeout(id: unknown): void {
    if (id === undefined || !this.timeouts.delete(id)) return;
    this.env.clearTimeout(id);
  }

  setInterval(cb: () => void, ms: number): unknown {
    if (this.closed) return undefined;
    const id = this.env.setInterval(cb, ms);
    this.intervals.add(id);
    return id;
  }

  clearInterval(id: unknown): void {
    if (id === undefined || !this.intervals.delete(id)) return;
    this.env.clearInterval(id);
  }

  /**
   * Runs `cb` once before the next repaint (`requestAnimationFrame`; a 16 ms timeout where the
   * environment has none). Counted as a timer; `cancelFrame` or `close` cancels it.
   */
  requestFrame(cb: () => void): unknown {
    if (this.closed) return undefined;
    const handle = {};
    const run = (): void => {
      if (!this.frames.delete(handle)) return;
      cb();
    };
    const raf = this.env.requestAnimationFrame;
    if (typeof raf === 'function' && typeof this.env.cancelAnimationFrame === 'function') {
      this.frames.set(handle, { id: undefined, viaTimeout: false });
      const id = this.env.requestAnimationFrame?.(run);
      const entry = this.frames.get(handle);
      if (entry) entry.id = id;
    } else {
      this.frames.set(handle, { id: undefined, viaTimeout: true });
      const id = this.env.setTimeout(run, FRAME_FALLBACK_MS);
      const entry = this.frames.get(handle);
      if (entry) entry.id = id;
    }
    return handle;
  }

  cancelFrame(handle: unknown): void {
    if (typeof handle !== 'object' || handle === null) return;
    const entry = this.frames.get(handle);
    if (!entry) return;
    this.frames.delete(handle);
    if (entry.viaTimeout) this.env.clearTimeout(entry.id);
    else this.env.cancelAnimationFrame?.(entry.id);
  }

  /** Adds a listener; the returned function removes it (also done by `close`). */
  listen(target: EventTarget, type: string, listener: EventListener, options?: AddEventListenerOptions): () => void {
    if (this.closed) return () => undefined;
    target.addEventListener(type, listener, options);
    const remove = (): void => {
      if (!this.listeners.delete(remove)) return;
      target.removeEventListener(type, listener, options);
    };
    this.listeners.add(remove);
    return remove;
  }

  /** Registers a clean-up function; the returned function runs it early and unregisters it. */
  add(dispose: () => void): () => void {
    if (this.closed) {
      dispose();
      return () => undefined;
    }
    const run = (): void => {
      if (!this.disposers.delete(run)) return;
      dispose();
    };
    this.disposers.add(run);
    return run;
  }

  counts(): { timers: number; listeners: number; disposers: number } {
    return { timers: this.timeouts.size + this.intervals.size + this.frames.size, listeners: this.listeners.size, disposers: this.disposers.size };
  }

  /** Releases everything; errors of clean-up functions are swallowed so that the rest is still released. */
  close(): void {
    this.closed = true;
    for (const id of this.timeouts) this.env.clearTimeout(id);
    this.timeouts.clear();
    for (const id of this.intervals) this.env.clearInterval(id);
    this.intervals.clear();
    for (const handle of [...this.frames.keys()]) this.cancelFrame(handle);
    for (const remove of [...this.listeners]) {
      try { remove(); } catch { /* keep releasing */ }
    }
    this.listeners.clear();
    for (const dispose of [...this.disposers]) {
      try { dispose(); } catch { /* keep releasing */ }
    }
    this.disposers.clear();
  }
}
