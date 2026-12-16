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
 * Navigation between views (docs/navigation.md): the location of the view host, its location adapters (the
 * stand-alone run route `#/run/<name>?...`, the only place a view runs; and
 * one in memory), the URL rule of menu hyperlinks and
 * `NAVIGATE`, the menu cache of a host, and the services widgets receive through `ctx.navigation` / `ctx.menus`.
 *
 * One navigation is one history entry: the adapters call `history.pushState` (or `replaceState`) with the hash
 * route, which changes the URL without `hashchange` or `popstate`; Back and Forward fire `popstate` (and
 * `hashchange`), which the host follows. The adapters never set `location.hash`, so a navigation never produces two
 * entries. A guarded `pushState` (the builder's unsaved changes guard, `leave-guard.ts`) throws; the adapter reports
 * it as not performed.
 */
import type { EffectiveMenu } from '../core/types.js';
import { t } from '../ui/i18n.js';
import type { NavigationBackend } from './backend.js';

/** Where the host is: a view name and its parameters (query values are strings until converted by the view). */
export interface RunLocation {
  view: string;
  params: Record<string, unknown>;
}

/** What the location says, with the id form of the Manager (`#/views/<id>/run`) marked. */
export interface ReadLocation extends RunLocation {
  /** True when `view` is an id from the older id route (the host replaces it by the name route). */
  byId?: boolean;
}

export interface NavigateOptions {
  /** Replace the current history entry instead of adding one. */
  replace?: boolean;
  /** Only `slot` (the page in the layout's slot) exists. */
  target?: 'slot';
}

/**
 * `ctx.navigation` and `ctx.menus` (docs/navigation.md, "From widget code"), declared with the widget host (`core/widget-host.ts`):
 * `navigate` resolves true when the navigation completed (false: cancelled by a newer one, held, or failed); `open`
 * refuses URLs outside the URL rule; `onChange` is called after every completed navigation; `back` (an addition)
 * is used by `NAVIGATE` with `back`. `menus.effective` is cached per host and revalidated with the ETag.
 */
export type { MenusContext, NavigationContext, WidgetServices } from '../core/widget-host.js';
import type { NavigationContext } from '../core/widget-host.js';

/**
 * Query keys that belong to the shell, not to the view (docs/navigation.md, "Location and history", docs/presentation.md, "The locale of a page", docs/api.md): `debug`,
 * `realm`, `lang`, `targetRealm` and the `vs.` prefix.
 */
export function isReservedKey(key: string): boolean {
  return key === 'debug' || key === 'realm' || key === 'lang' || key === 'targetRealm' || key.startsWith('vs.');
}

/** Longest accepted URL (Java `MenuValidator.URL_MAX`). */
export const URL_MAX = 2000;

/** A white space, control character, Unicode separator or byte order mark (Java `MenuValidator.urlProblem`). */
const URL_SPACE = /[\u0000- \u007f-\u009f\ufeff]|\p{Z}/u;

/**
 * The URL rule of menu hyperlinks and `NAVIGATE` (docs/navigation.md, "Menus"), the server's `MenuValidator.urlProblem`
 * character for character, with its messages: an absolute `http://` or `https://` URL with a host, a `mailto:` URL,
 * or a path starting with `/` (not `//`, which would name another host) or `#`; at most 2000 characters; no white
 * space, control characters (C0, DEL, C1), Unicode separators, byte order mark or backslash anywhere (browsers read
 * `/\host` as `//host`). Anything else (`javascript:`, `data:`, relative words, `http:host`) is refused. Returns
 * undefined when the URL is acceptable, else the problem (the server's text).
 */
export function urlProblem(url: string): string | undefined {
  if (url === '') return t('url.empty');
  if (url.length > URL_MAX) return t('url.long', { max: URL_MAX });
  for (let i = 0; i < url.length; i++) {
    const ch = url.charAt(i);
    if (URL_SPACE.test(ch)) return t('url.space');
    if (ch === '\\') return t('url.backslash');
  }
  if (url.startsWith('#')) return undefined;
  if (url.startsWith('/')) return url.startsWith('//') ? t('url.slashes') : undefined;
  const lower = url.toLowerCase();
  for (const scheme of ['https://', 'http://']) {
    if (lower.startsWith(scheme)) {
      const rest = url.substring(scheme.length);
      return rest === '' || '/?#'.includes(rest.charAt(0)) ? t('url.host') : undefined;
    }
  }
  if (lower.startsWith('mailto:')) return url.length > 'mailto:'.length ? undefined : t('url.address');
  return t('url.scheme');
}

/** True when `url` is a string that passes the URL rule (`urlProblem`). */
export function isAllowedUrl(url: unknown): url is string {
  return typeof url === 'string' && urlProblem(url) === undefined;
}

/** A parameter value as query text: strings as they are, numbers and booleans as text, objects as JSON. */
function paramText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

/** The query of a location: the view parameters (reserved keys dropped), then the reserved keys carried over. */
export function locationQuery(params: Record<string, unknown>, reserved: Record<string, string> = {}): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (isReservedKey(k)) continue;
    const text = paramText(v);
    if (text !== undefined) q.append(k, text);
  }
  for (const [k, v] of Object.entries(reserved)) q.append(k, v);
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** The query part of a hash split into view parameters and reserved keys (first value wins). */
export function splitQuery(hash: string): { params: Record<string, string>; reserved: Record<string, string> } {
  const at = hash.indexOf('?');
  const params: Record<string, string> = {};
  const reserved: Record<string, string> = {};
  if (at < 0) return { params, reserved };
  for (const [k, v] of new URLSearchParams(hash.substring(at + 1))) {
    const into = isReservedKey(k) ? reserved : params;
    if (!Object.prototype.hasOwnProperty.call(into, k)) into[k] = v;
  }
  return { params, reserved };
}

function pathParts(hash: string): string[] {
  return hash.replace(/^#\/?/, '').split('?')[0]!.split('/').filter(Boolean).map((p) => {
    try { return decodeURIComponent(p); } catch { return p; }
  });
}

/**
 * Where a navigation is written and read back. `read()` is undefined when the URL is not a run route of this
 * adapter (the host then does nothing). `push` / `replace` return false when the navigation was held (guard).
 */
export interface LocationAdapter {
  readonly kind: 'standalone' | 'memory';
  read(): ReadLocation | undefined;
  href(location: RunLocation): string;
  push(location: RunLocation): boolean;
  replace(location: RunLocation): boolean;
  /** The reserved keys of the current URL (for example `debug`). */
  reserved(): Record<string, string>;
  back(): void;
  /** Called on Back / Forward and typed URLs (deduplicated); returns the unsubscribe function. */
  subscribe(cb: () => void): () => void;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The run route `#/run/<name>?<params>` of the stand-alone page. */
class HashLocationAdapter implements LocationAdapter {
  readonly kind = 'standalone' as const;
  constructor(private readonly win: Window) {}

  /** `#/run/<name>`; an id in place of the name (older links) is marked, the host replaces it by the name. */
  read(): ReadLocation | undefined {
    const hash = this.win.location.hash;
    const parts = pathParts(hash);
    if (parts[0] !== 'run' || parts.length !== 2 || !parts[1]) return undefined;
    const { params } = splitQuery(hash);
    return UUID.test(parts[1]) ? { view: parts[1], params, byId: true } : { view: parts[1], params };
  }

  reserved(): Record<string, string> {
    return splitQuery(this.win.location.hash).reserved;
  }

  href(location: RunLocation): string {
    return `#/run/${encodeURIComponent(location.view)}${locationQuery(location.params, this.reserved())}`;
  }

  private write(method: 'pushState' | 'replaceState', location: RunLocation): boolean {
    const href = this.href(location);
    try {
      if (method === 'pushState' && this.win.location.hash === href) return true;
      this.win.history[method](this.win.history.state, '', href);
      return true;
    } catch (e) {
      // The builder's unsaved changes guard holds the navigation (it replays it after "leave").
      if (e instanceof Error && e.name === 'NavigationHeldError') return false;
      throw e;
    }
  }

  push(location: RunLocation): boolean { return this.write('pushState', location); }
  replace(location: RunLocation): boolean { return this.write('replaceState', location); }
  back(): void { this.win.history.back(); }

  /** Back / Forward fire `popstate` and then `hashchange`: both call `cb` (the host ignores a location it shows). */
  subscribe(cb: () => void): () => void {
    const check = (): void => cb();
    this.win.addEventListener('popstate', check);
    this.win.addEventListener('hashchange', check);
    return () => {
      this.win.removeEventListener('popstate', check);
      this.win.removeEventListener('hashchange', check);
    };
  }
}

/** Stand-alone run page: `#/run/<name>?...`. */
export function standaloneLocation(win: Window = window): LocationAdapter {
  return new HashLocationAdapter(win);
}

/** In memory (embedding without URL, tests): a history list of its own. */
export class MemoryLocation implements LocationAdapter {
  readonly kind = 'memory' as const;
  readonly entries: RunLocation[] = [];
  index = -1;
  private readonly listeners = new Set<() => void>();

  constructor(initial?: RunLocation) {
    if (initial) {
      this.entries.push(initial);
      this.index = 0;
    }
  }

  read(): ReadLocation | undefined {
    const e = this.entries[this.index];
    return e ? { view: e.view, params: { ...e.params } } : undefined;
  }

  reserved(): Record<string, string> { return {}; }
  href(location: RunLocation): string { return `#/run/${encodeURIComponent(location.view)}${locationQuery(location.params)}`; }

  push(location: RunLocation): boolean {
    this.entries.splice(this.index + 1);
    this.entries.push({ view: location.view, params: { ...location.params } });
    this.index = this.entries.length - 1;
    return true;
  }

  replace(location: RunLocation): boolean {
    if (this.index < 0) return this.push(location);
    this.entries[this.index] = { view: location.view, params: { ...location.params } };
    return true;
  }

  /** Moves in the history like Back / Forward and notifies (as `popstate` would). */
  go(delta: number): void {
    const next = this.index + delta;
    if (next < 0 || next >= this.entries.length) return;
    this.index = next;
    for (const l of [...this.listeners]) l();
  }

  back(): void { this.go(-1); }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  get listenerCount(): number { return this.listeners.size; }
}

/** A comparable key of a location (view, then the parameters in key order, as text). */
export function locationKey(location: RunLocation): string {
  // As the URL would carry it: absent and empty values are the same.
  const params = Object.keys(location.params).filter((k) => !isReservedKey(k) && paramText(location.params[k]) !== undefined)
    .sort().map((k) => [k, paramText(location.params[k])]);
  return JSON.stringify([location.view, params]);
}

// ---------------------------------------------------------------------------------------------------------------
// Menu cache

export interface MenuCacheStats {
  /** Menu name → number of items at the top level of the last answer (-1: failed). */
  menus: Record<string, number>;
  requests: number;
  notModified: number;
}

/**
 * The effective menus of one host: concurrent calls for a name share one request; every later call revalidates
 * with the ETag (304 keeps the cached menu), so roles changed on the server show up on the next layout mount.
 */
export class MenuCache {
  private readonly entries = new Map<string, { menu: EffectiveMenu; etag: string | undefined }>();
  private readonly inFlight = new Map<string, Promise<EffectiveMenu>>();
  private readonly failed = new Set<string>();
  private requests = 0;
  private notModified = 0;
  private readonly controller = new AbortController();

  constructor(private readonly backend: NavigationBackend) {}

  effective(name: string): Promise<EffectiveMenu> {
    const running = this.inFlight.get(name);
    if (running) return running;
    const cached = this.entries.get(name);
    this.requests++;
    const p = this.backend.effectiveMenu(name, cached?.etag, this.controller.signal).then((r) => {
      if (r.status === 304 && cached) {
        this.notModified++;
        return cached.menu;
      }
      const menu = normalizeMenu(r.menu, name);
      this.entries.set(name, { menu, etag: r.etag });
      this.failed.delete(name);
      return menu;
    }, (e: unknown) => {
      this.failed.add(name);
      throw e;
    }).finally(() => { this.inFlight.delete(name); });
    this.inFlight.set(name, p);
    return p;
  }

  stats(): MenuCacheStats {
    const menus: Record<string, number> = {};
    for (const [name, e] of this.entries) menus[name] = e.menu.items.length;
    for (const name of this.failed) menus[name] = -1;
    return { menus, requests: this.requests, notModified: this.notModified };
  }

  /** Aborts running requests. */
  close(): void {
    this.controller.abort();
  }
}

/** A defensive copy of a menu answer: an unusable one becomes an empty menu. */
function normalizeMenu(raw: unknown, name: string): EffectiveMenu {
  const m = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const items = Array.isArray(m['items']) ? m['items'] as EffectiveMenu['items'] : [];
  const out: EffectiveMenu = { name: typeof m['name'] === 'string' ? m['name'] : name, items };
  if (typeof m['label'] === 'string') out.label = m['label'];
  if (typeof m['icon'] === 'string') out.icon = m['icon'];
  if (typeof m['defaultItemId'] === 'string') out.defaultItemId = m['defaultItemId'];
  return out;
}

/** The item with `id` anywhere in the menu (depth first). */
export function findMenuItem(items: EffectiveMenu['items'], id: string): EffectiveMenu['items'][number] | undefined {
  for (const item of items) {
    if (item.id === id) return item;
    const inner = item.items ? findMenuItem(item.items, id) : undefined;
    if (inner) return inner;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Stand-ins (builder canvas and sandboxed preview, docs/navigation.md, "From widget code")

/**
 * The navigation stand-in of the builder canvas and the Widget Studio preview: `navigate` and `open` only record the
 * call (`record`), `hrefFor` gives the stand-alone route (harmless as a link target), `current` is `current`.
 */
export function standInNavigation(record: (what: string) => void, current: RunLocation = { view: '', params: {} }): NavigationContext {
  return {
    current: () => ({ view: current.view, params: { ...current.params } }),
    navigate: (view, params, options) => {
      record(`navigate("${view}"${params && Object.keys(params).length ? `, ${safeJson(params)}` : ''}${options?.replace ? ', replace' : ''}) (not performed here)`);
      return Promise.resolve(false);
    },
    open: (url, target) => {
      record(isAllowedUrl(url) ? `open("${url}"${target === '_blank' ? ', _blank' : ''}) (not performed here)` : `open("${String(url)}") refused: not an allowed URL`);
    },
    hrefFor: (view, params) => `#/run/${encodeURIComponent(view)}${locationQuery(params ?? {})}`,
    onChange: () => () => undefined,
    back: () => record('back() (not performed here)'),
  };
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** The sample menu of the sandboxed preview (no network, no token). */
export function sampleMenu(name: string): EffectiveMenu {
  return {
    name: name || 'sample',
    label: 'Sample menu',
    defaultItemId: 'overview',
    items: [
      { id: 'overview', label: 'Overview', icon: 'view-dashboard', linkType: 'VIEW', destination: 'overview', isDefault: true },
      { id: 'reports', label: 'Reports', icon: 'file-chart', linkType: 'MENU', items: [
        { id: 'daily', label: 'Daily', linkType: 'VIEW', destination: 'report', params: { period: 'day' } },
        { id: 'weekly', label: 'Weekly', linkType: 'VIEW', destination: 'report', params: { period: 'week' } },
      ] },
      { id: 'docs', label: 'Documentation', icon: 'open-in-new', linkType: 'HYPERLINK', destination: 'https://example.org/', target: '_blank' },
    ],
  };
}
