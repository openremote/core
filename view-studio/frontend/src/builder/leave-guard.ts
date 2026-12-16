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
 * Unsaved changes guard of the View Builder (docs/views.md, "The View Builder"). While the builder has unsaved changes, a navigation that
 * would close it is held, the URL is put back, the builder's own dialog asks ("Save and leave", "Leave without
 * saving", "Stay"), and once the user decided to leave the navigation is replayed. Closing or reloading the tab is
 * left to `beforeunload` (the builder handles it).
 *
 * Two ways a navigation reaches the page, both covered without knowing the router that reacts to it:
 * - An event: Back / Forward, a typed URL, a link with a hash. The browser changes the URL and then fires
 *   `popstate` and / or `hashchange` on the window. The guard listens in the capture phase, which runs before the
 *   listeners of the routers on the window (the Manager's, our pages'): it stops the event (no router reacts),
 *   restores the previous URL with `history.replaceState` (no event, so no loop), and asks.
 * - A `history.pushState` / `replaceState` call with a hash route, which fires no event: a router that navigates this
 *   way switches its page right after the call. The guard wraps both methods while it is installed; a call that would
 *   close the builder is not performed and throws `NavigationHeldError`, so that the caller (the router) stops before
 *   it switches the page.
 * Replay after "leave": the URL change is applied with the original method, then `popstate` and (for a new hash)
 * `hashchange` are dispatched, as for a browser navigation, so every router follows it. While it replays, the guard
 * lets everything through.
 *
 * At most one question at a time: navigations while it is open are held as well and only update the target (the
 * last one wins). Nothing happens while the builder is not dirty.
 *
 * A host that removes the builder before any of this runs (a router that swaps the page in a click handler or in a
 * listener that runs before ours) is covered by the builder itself: it parks its instance and puts the route back
 * (`parking.ts`). Every decision is recorded in `globalThis.viewStudioLeaveLog` (the last 100, no console output);
 * with `localStorage['view-studio:debug'] = '1'` or `debug=1` in the URL also as `performance.mark`s
 * (`view-studio:leave:<what>`).
 */

/** One recorded decision of the guard or the parking (see `leaveLog`). */
export interface LeaveLogEntry {
  at: number;
  what: string;
  [detail: string]: unknown;
}

const LOG_MAX = 100;

function debugMarks(): boolean {
  try {
    if (globalThis.localStorage?.getItem('view-studio:debug') === '1') return true;
  } catch {
    // Storage disabled.
  }
  try {
    return /[?&]debug=1(?:&|$)/.test(`${location.search}&${location.hash.split('?')[1] ?? ''}`);
  } catch {
    return false;
  }
}

/** Records a decision: always in `globalThis.viewStudioLeaveLog` (bounded), as a performance mark when debugging. */
export function leaveLog(what: string, detail: Record<string, unknown> = {}): void {
  try {
    const g = globalThis as Record<string, unknown>;
    const log = (Array.isArray(g['viewStudioLeaveLog']) ? g['viewStudioLeaveLog'] : (g['viewStudioLeaveLog'] = [])) as LeaveLogEntry[];
    log.push({ at: Math.round(globalThis.performance?.now?.() ?? Date.now()), what, ...detail });
    if (log.length > LOG_MAX) log.splice(0, log.length - LOG_MAX);
    if (debugMarks()) globalThis.performance?.mark?.(`view-studio:leave:${what}`, { detail });
  } catch {
    // Diagnostics only.
  }
}

/** Thrown by the wrapped `history.pushState` / `replaceState` when a navigation is held. */
export class NavigationHeldError extends Error {
  constructor() {
    super('View Studio: navigation held until the unsaved changes of the view are saved or discarded');
    this.name = 'NavigationHeldError';
  }
}

export interface LeaveGuardOptions {
  /** The window to guard (tests may pass their own). */
  win?: Window;
  isDirty(): boolean;
  /** True when showing `url` closes the builder (another route, another Manager page). */
  leaves(url: URL): boolean;
  /** Asks the user. Resolves true to leave (after saving or discarding), false to stay. */
  ask(): Promise<boolean>;
}

type HistoryMethod = 'pushState' | 'replaceState';

interface Target {
  url: string;
  state: unknown;
  /** How the navigation came: an event (the URL had changed already) or a history call. */
  via: 'event' | HistoryMethod;
}

export interface LeaveGuard {
  /** Removes every listener and restores `history.pushState` / `replaceState`. Idempotent. */
  dispose(): void;
  /** True while a held navigation waits for the user's answer. */
  readonly pending: boolean;
  /** The last URL that keeps the builder (where a held navigation puts the page back). */
  readonly home: string;
}

export function installLeaveGuard(options: LeaveGuardOptions): LeaveGuard {
  const win = options.win ?? window;
  const history = win.history;
  const methods: HistoryMethod[] = ['pushState', 'replaceState'];
  const original: Record<HistoryMethod, History['pushState']> = {
    pushState: history.pushState,
    replaceState: history.replaceState,
  };
  const ownBefore: Record<HistoryMethod, boolean> = {
    pushState: Object.prototype.hasOwnProperty.call(history, 'pushState'),
    replaceState: Object.prototype.hasOwnProperty.call(history, 'replaceState'),
  };
  let disposed = false;
  let bypass = false;
  let pending: Target | undefined;
  /** The last URL (and its history state) that keeps the builder: where a held navigation puts the page back. */
  let home = { url: win.location.href, state: history.state as unknown };

  const call = (method: HistoryMethod, state: unknown, url: string | URL | null | undefined): void => {
    original[method].call(history, state, '', url);
  };

  const remember = (): void => {
    let here: URL;
    try { here = new URL(win.location.href); } catch { return; }
    if (!options.leaves(here)) home = { url: here.href, state: history.state as unknown };
  };

  const replay = (target: Target): void => {
    const before = win.location.href;
    bypass = true;
    try {
      call(target.via === 'pushState' ? 'pushState' : 'replaceState', target.state, target.url);
      win.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
      if (new URL(before).hash !== new URL(win.location.href).hash) {
        win.dispatchEvent(new HashChangeEvent('hashchange', { oldURL: before, newURL: win.location.href }));
      }
    } finally {
      bypass = false;
    }
  };

  const hold = (target: Target): void => {
    if (pending) {
      pending = target;
      return;
    }
    pending = target;
    void options.ask().then((leave) => {
      const t = pending;
      pending = undefined;
      leaveLog(leave ? 'answer-leave' : 'answer-stay', { url: t?.url });
      if (leave && t) replay(t);
    }, () => {
      pending = undefined;
    });
  };

  const onNavigationEvent = (e: Event): void => {
    if (disposed || bypass) return;
    let here: URL;
    try { here = new URL(win.location.href); } catch { return; }
    if (pending) {
      // The question is open: hold this one too (the last navigation wins) and stay where we are.
      e.stopImmediatePropagation();
      leaveLog('event-while-asking', { type: e.type, url: here.href });
      if (here.href !== home.url) {
        pending = { url: here.href, state: history.state as unknown, via: 'event' };
        call('replaceState', home.state, home.url);
      }
      return;
    }
    if (!options.leaves(here)) {
      home = { url: here.href, state: history.state as unknown };
      leaveLog('event-stays', { type: e.type, url: here.href });
      return;
    }
    if (!options.isDirty()) {
      leaveLog('event-clean', { type: e.type, url: here.href });
      return;
    }
    leaveLog('event-held', { type: e.type, url: here.href, home: home.url });
    e.stopImmediatePropagation();
    const target: Target = { url: here.href, state: history.state as unknown, via: 'event' };
    call('replaceState', home.state, home.url);
    hold(target);
  };

  const wrap = (method: HistoryMethod): History['pushState'] => function guarded(this: History, data: unknown, unused: string, url?: string | URL | null) {
    if (disposed || bypass || url === undefined || url === null) {
      original[method].call(history, data, unused, url);
      return;
    }
    let next: URL;
    try { next = new URL(String(url), win.location.href); } catch {
      original[method].call(history, data, unused, url);
      return;
    }
    if (!options.leaves(next) || (!pending && !options.isDirty())) {
      original[method].call(history, data, unused, url);
      remember();
      return;
    }
    leaveLog('call-held', { method, url: next.href, home: home.url });
    hold({ url: next.href, state: data, via: method });
    throw new NavigationHeldError();
  };

  win.addEventListener('popstate', onNavigationEvent, { capture: true });
  win.addEventListener('hashchange', onNavigationEvent, { capture: true });
  leaveLog('install', { url: home.url });
  const wrappers: Record<HistoryMethod, History['pushState']> = { pushState: wrap('pushState'), replaceState: wrap('replaceState') };
  for (const m of methods) {
    try {
      (history as unknown as Record<string, unknown>)[m] = wrappers[m];
    } catch {
      // A frozen history object: the event side of the guard still works.
    }
  }

  return {
    get pending(): boolean {
      return pending !== undefined;
    },
    get home(): string {
      return home.url;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      leaveLog('dispose', { url: win.location.href, dirty: options.isDirty(), pending: pending !== undefined });
      pending = undefined;
      win.removeEventListener('popstate', onNavigationEvent, { capture: true });
      win.removeEventListener('hashchange', onNavigationEvent, { capture: true });
      for (const m of methods) {
        const h = history as unknown as Record<string, unknown>;
        // Only undo our own wrapper; if someone wrapped it after us, ours stays as a pass-through (disposed).
        if (h[m] !== wrappers[m]) continue;
        try {
          if (ownBefore[m]) h[m] = original[m];
          else delete h[m];
        } catch {
          // Ignore: the wrapper is a pass-through once disposed.
        }
      }
    },
  };
}
