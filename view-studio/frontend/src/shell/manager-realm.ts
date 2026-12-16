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
 * The realm the OpenRemote Manager displays (docs/architecture.md, "The effective realm"): what its realm picker shows. Only a super
 * user has the picker; for everybody else it is the realm they signed in to.
 *
 * Manager 1.36.0 keeps the displayed realm in its redux store (`state.app.realm`, set by the header's realm picker
 * through the `updateRealm` action; `or-app` copies it into `manager.displayRealm` of `@openremote/core`). The store
 * is the `or-app` element's store (`_store`); `manager-boot.js` hands that element over, else it is looked up in the
 * document. Ways of reading, in order:
 *
 * 1. `store`: the redux store's `subscribe()` (documented redux API): every change of `state.app.realm` is reported
 *    at once, nothing is polled;
 * 2. `poll`: no store found, but the element has the realm as a property (`_realm`, the state `or-app` renders the
 *    header with): read every `POLL_MS` (one property read);
 * 3. `fixed`: nothing found: the sign-in realm, never changing.
 *
 * Nothing of the Manager is changed or re-bundled; the store is only read.
 */
import { REALM_PATTERN } from '../core/session.js';

export type RealmMechanism = 'store' | 'poll' | 'fixed';

export interface RealmSource {
  readonly mechanism: RealmMechanism;
  /** The displayed realm (the fallback while the Manager has not set one). */
  current(): string;
  /** Called with the new realm after every change; returns the unsubscribe function. */
  subscribe(listener: (realm: string) => void): () => void;
}

/** How often the `poll` mechanism reads the realm property. */
export const POLL_MS = 1000;

interface StoreLike {
  getState(): unknown;
  subscribe(listener: () => void): () => void;
  dispatch(action: unknown): unknown;
}

function isStore(v: unknown): v is StoreLike {
  if (typeof v !== 'object' || v === null) return false;
  const s = v as Record<string, unknown>;
  if (typeof s['getState'] !== 'function' || typeof s['subscribe'] !== 'function' || typeof s['dispatch'] !== 'function') return false;
  try {
    const state = (v as StoreLike).getState() as Record<string, unknown> | undefined;
    return typeof state === 'object' && state !== null && typeof state['app'] === 'object' && state['app'] !== null;
  } catch {
    return false;
  }
}

function validRealm(v: unknown): string | undefined {
  return typeof v === 'string' && REALM_PATTERN.test(v) ? v : undefined;
}

/** `state.app.realm` of the Manager's store, if it is a realm name. */
export function storeRealm(state: unknown): string | undefined {
  if (typeof state !== 'object' || state === null) return undefined;
  const app = (state as Record<string, unknown>)['app'];
  if (typeof app !== 'object' || app === null) return undefined;
  return validRealm((app as Record<string, unknown>)['realm']);
}

/** The redux store of the `or-app` element: `_store`, `store`, else any own property that is one. */
export function findStore(app: unknown): StoreLike | undefined {
  if (typeof app !== 'object' || app === null) return undefined;
  const o = app as Record<string, unknown>;
  const read = (key: string): unknown => {
    try {
      return o[key];
    } catch {
      return undefined;
    }
  };
  for (const key of ['_store', 'store']) {
    const v = read(key);
    if (isStore(v)) return v;
  }
  for (const key of Object.keys(o)) {
    const v = read(key);
    if (isStore(v)) return v;
  }
  return undefined;
}

/** The `or-app` element: the one `manager-boot.js` handed over, else the first in the document. */
export function findManagerApp(given: unknown, doc: Document | undefined = typeof document === 'undefined' ? undefined : document): unknown {
  if (typeof given === 'object' && given !== null) return given;
  return doc?.querySelector('or-app') ?? undefined;
}

/**
 * The realm source of the Manager page. `fallback` is the sign-in realm: it stands in while the Manager has not set
 * a realm yet, and for good when nothing can be read.
 */
export function managerRealmSource(app: unknown, fallback: string, options: { pollMs?: number } = {}): RealmSource {
  const store = findStore(app);
  if (store) {
    return {
      mechanism: 'store',
      current: () => {
        try {
          return storeRealm(store.getState()) ?? fallback;
        } catch {
          return fallback;
        }
      },
      subscribe(listener) {
        let last = this.current();
        const off = store.subscribe(() => {
          const next = this.current();
          if (next === last) return;
          last = next;
          listener(next);
        });
        return typeof off === 'function' ? off : () => undefined;
      },
    };
  }
  const element = typeof app === 'object' && app !== null ? app as Record<string, unknown> : undefined;
  const property = (): string | undefined => {
    try {
      return validRealm(element?.['_realm']);
    } catch {
      return undefined;
    }
  };
  if (element && property() !== undefined) {
    const pollMs = options.pollMs ?? POLL_MS;
    return {
      mechanism: 'poll',
      current: () => property() ?? fallback,
      subscribe(listener) {
        let last = this.current();
        const timer = setInterval(() => {
          const next = this.current();
          if (next === last) return;
          last = next;
          listener(next);
        }, pollMs);
        return () => clearInterval(timer);
      },
    };
  }
  return { mechanism: 'fixed', current: () => fallback, subscribe: () => () => undefined };
}
