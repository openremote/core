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
 * What the runtime needs from the server, behind one interface so that tests can replace it: the view document,
 * published widget modules (through the loader, with library imports rewritten to token-fetched blob URLs),
 * platform requests and the shared event socket. One backend per session is cached for the page, so that widget
 * modules and libraries are loaded once.
 *
 * Widget loading is parallel end to end: the widget list, the import map and the UMD script sources are requested
 * as soon as the first type is asked for; each type then fetches its details, and its styles and ES module
 * libraries are prepared in parallel before the module is imported. Every library is fetched, scanned and rewritten
 * once per loader, that is once per page (the loader caches the blob URL per library name), never per widget.
 */
import { ApiClient, ApiError, abortError } from '../core/api.js';
import { tokenize } from '../core/js-lexer.js';
import { LibraryCache, ModuleLoader, browserLoaderEnvironment, scanSpecifiers, scanUseStyle, type LoaderEnvironment } from '../core/loader.js';
import { moduleManifestOrder, normalizeManifest, orderProperties } from '../core/manifest.js';
import type { Session } from '../core/session.js';
import type {
  EffectiveLocalization, EffectiveMenu, ImportMap, MenuSummary, RuntimeViewDetail, ThemeRef, ThemeSummary, ViewDetail, WidgetManifest,
  WidgetSummary,
} from '../core/types.js';
import { EventSocketHub, eventEndpoint, sharedEventSocket, type SocketFactory } from './event-socket.js';
import { monotonicNow } from './scope.js';

/** Milliseconds spent on one widget type when it was first loaded on the page. */
export interface WidgetLoadTiming {
  /** Widget list and details request. */
  details: number;
  /** UMD scripts, CSS libraries and ES module libraries (fetch, scan, rewrite), in parallel. */
  libraries: number;
  /** Rewriting and importing the widget module itself. */
  module: number;
}

export interface LoadedWidget {
  type: string;
  manifest: WidgetManifest;
  /** The module namespace object (user code). */
  module: unknown;
  css: string;
  getStyle(packageName: string): CSSStyleSheet | undefined;
  /** Load timing of the type (diagnostics); absent for backends that do not measure it. */
  timing?: WidgetLoadTiming;
}

export interface RuntimeBackend {
  /** The realm the backend works on (for a super user possibly a target realm). */
  readonly realm: string;
  /**
   * The realm of the sign-in when it is not `realm`. Platform requests (`request`) go to its API path and name
   * `realm` the platform's way (data sources); absent: `realm`.
   */
  readonly signInRealm?: string;
  /** A view by id or by name. */
  getView(idOrName: string, signal?: AbortSignal): Promise<ViewDetail>;
  /** The published module of a widget type (cached for the page). */
  loadWidget(type: string, signal?: AbortSignal): Promise<LoadedWidget>;
  /** A request to the page origin (`url` is an absolute path such as `/api/<realm>/asset/query`). */
  request(method: string, url: string, body: unknown, signal?: AbortSignal): Promise<{ status: number; body: unknown }>;
  /** The page wide event socket of the realm. */
  eventSocket(): EventSocketHub;
  /** Views and menus for the view host (docs/navigation.md, "Menus"); absent: derived from the calls above (`navigationOf`). */
  readonly navigation?: NavigationBackend;
  /** Texts, themes and states (docs/presentation.md); absent: derived from `request` (`presentationOf`). */
  readonly presentation?: PresentationBackend;
}

/** A conditional read: 200 with a body and an ETag, or 304 (the cached answer is still valid). */
export interface ConditionalRead<T> {
  status: number;
  body?: T;
  etag?: string;
}

/**
 * What the runtime needs for localization, themes and states (docs/presentation.md), in one place.
 * Shapes (base `/api/{realm}/view-studio`):
 * - `GET /localization/effective?locale=` → `{requested, resolved, tokens, locales}` with `ETag` (304 on match);
 * - `GET /localization` → `{locales: [{locale, …}]}`;
 * - `GET /themes` → `{items: [summary]}` (an array is accepted too), `GET /themes/by-name/{name}` → the theme,
 *   `GET /themes/default` → `{id, name, revision, tokens}` or 204;
 * - `GET /states?full=true` → `{items: [definition]}` (an array is accepted too) with `ETag`.
 * Every method rejects on a network error or a status >= 400 (callers degrade quietly).
 */
export interface PresentationBackend {
  effectiveLocalization(locale: string, etag?: string, signal?: AbortSignal): Promise<ConditionalRead<EffectiveLocalization>>;
  /** The locale ids of the realm without `system` (`default` first). */
  localeIds(signal?: AbortSignal): Promise<string[]>;
  listThemes(signal?: AbortSignal): Promise<ThemeSummary[]>;
  themeByName(name: string, signal?: AbortSignal): Promise<ThemeRef>;
  /** `GET /themes/{id}`: for a view read that has `themeId` but not `theme` (the older view read). */
  themeById?(id: string, signal?: AbortSignal): Promise<ThemeRef>;
  /** The realm default; undefined when there is none (204). */
  defaultTheme(signal?: AbortSignal): Promise<ThemeRef | undefined>;
  stateDefinitions(etag?: string, signal?: AbortSignal): Promise<ConditionalRead<unknown>>;
}

function isRecordValue(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A theme answer in the short form, or undefined. */
export function themeRefOf(body: unknown): ThemeRef | undefined {
  if (!isRecordValue(body) || typeof body['name'] !== 'string' || !isRecordValue(body['tokens'])) return undefined;
  return body as unknown as ThemeRef;
}

/** An effective localization answer, or undefined. */
export function effectiveOf(body: unknown, locale: string): EffectiveLocalization | undefined {
  if (!isRecordValue(body) || !isRecordValue(body['tokens'])) return undefined;
  const tokens: Record<string, string> = {};
  for (const [k, v] of Object.entries(body['tokens'])) if (typeof v === 'string') tokens[k] = v;
  const locales = Array.isArray(body['locales']) ? body['locales'].filter((l): l is string => typeof l === 'string') : [];
  return {
    requested: typeof body['requested'] === 'string' ? body['requested'] : locale,
    resolved: typeof body['resolved'] === 'string' ? body['resolved'] : 'default',
    tokens,
    locales,
  };
}

function localeIdsOf(body: unknown): string[] {
  const list = isRecordValue(body) && Array.isArray(body['locales']) ? body['locales'] : [];
  const ids = list.map((l) => (isRecordValue(l) ? l['locale'] : l)).filter((l): l is string => typeof l === 'string' && l !== 'system');
  return ids.includes('default') ? ['default', ...ids.filter((l) => l !== 'default')] : ['default', ...ids];
}

function themeItemsOf(body: unknown): ThemeSummary[] {
  const list = Array.isArray(body) ? body : isRecordValue(body) && Array.isArray(body['items']) ? body['items'] : [];
  return list.filter((t): t is ThemeSummary => isRecordValue(t) && typeof t['name'] === 'string');
}

/** The presentation calls of a backend: its own, or derived from `request` (test backends; no ETags). */
export function presentationOf(backend: RuntimeBackend): PresentationBackend {
  if (backend.presentation) return backend.presentation;
  const base = `/api/${encodeURIComponent(backend.realm)}/view-studio`;
  const get = async (path: string, signal?: AbortSignal): Promise<{ status: number; body: unknown }> => {
    const r = await backend.request('GET', `${base}${path}`, undefined, signal);
    if (r.status >= 400) throw new ApiError(r.status, r.status === 404 ? 'NOT_FOUND' : 'HTTP', `${path}: HTTP ${r.status}`);
    return r;
  };
  return {
    effectiveLocalization: async (locale, _etag, signal) => {
      const r = await get(`/localization/effective${locale === 'default' ? '' : `?locale=${encodeURIComponent(locale)}`}`, signal);
      const body = effectiveOf(r.body, locale);
      return body ? { status: r.status, body } : { status: r.status };
    },
    localeIds: async (signal) => localeIdsOf((await get('/localization', signal)).body),
    listThemes: async (signal) => themeItemsOf((await get('/themes', signal)).body),
    themeByName: async (name, signal) => {
      const t = themeRefOf((await get(`/themes/by-name/${encodeURIComponent(name)}`, signal)).body);
      if (!t) throw new ApiError(404, 'NOT_FOUND', `Theme "${name}" was not found.`);
      return t;
    },
    themeById: async (id, signal) => {
      const t = themeRefOf((await get(`/themes/${encodeURIComponent(id)}`, signal)).body);
      if (!t) throw new ApiError(404, 'NOT_FOUND', `Theme ${id} was not found.`);
      return t;
    },
    defaultTheme: async (signal) => {
      const r = await get('/themes/default', signal);
      return r.status === 204 ? undefined : themeRefOf(r.body);
    },
    stateDefinitions: async (_etag, signal) => {
      const r = await get('/states?full=true', signal);
      return { status: r.status, body: r.body };
    },
  };
}

/**
 * What the view host and the menu widget need from the server (docs/navigation.md, "Menus"), in one place so that a
 * correction of an endpoint's shape is made here only. Shapes (docs/api.md, base `/api/{realm}/view-studio`):
 * - `GET /views/by-name/{name}/runtime` → the full view (`ViewDetail`) plus `layout: {id, name}` when it has one;
 * - `GET /menus/{name}/effective` with `If-None-Match` → 200 `EffectiveMenu` with `ETag`, or 304; 404 for an
 *   unknown name;
 * - `GET /menus` → an array of `MenuSummary` (W only; 403 otherwise).
 */
export interface NavigationBackend {
  /** A view for running it, by name (or by id), with its layout's id and name. */
  runtimeView(nameOrId: string, signal?: AbortSignal): Promise<RuntimeViewDetail>;
  /** The effective menu; `etag` revalidates (status 304: the cached menu is still valid). */
  effectiveMenu(name: string, etag?: string, signal?: AbortSignal): Promise<{ status: number; menu?: EffectiveMenu; etag?: string }>;
  /** The realm's menus (for the builder's picker; editors only). */
  listMenus(signal?: AbortSignal): Promise<MenuSummary[]>;
}

/**
 * True for an error that may mean "this endpoint does not exist here" (an older server). A 404 for an unknown view
 * looks the same; the fallback then answers 404 as well, one request later.
 */
function isMissingEndpoint(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 404 || e.status === 405);
}

/**
 * The view read of the runtime: `GET /views/by-name/{name}/runtime`; where that endpoint is missing, the older
 * reads (name lookup through the list, then the view by id, then the layout's name by its id).
 */
async function readRuntimeView(nameOrId: string, signal: AbortSignal | undefined,
  byName: ((name: string, signal?: AbortSignal) => Promise<RuntimeViewDetail>) | undefined,
  getView: (idOrName: string, signal?: AbortSignal) => Promise<ViewDetail>): Promise<RuntimeViewDetail> {
  if (byName && !UUID.test(nameOrId)) {
    try {
      return await byName(nameOrId, signal);
    } catch (e) {
      if (!isMissingEndpoint(e)) throw e;
    }
  }
  const detail: RuntimeViewDetail = { ...await getView(nameOrId, signal) };
  if (detail.layoutViewId && !detail.layout) {
    try {
      const layout = await getView(detail.layoutViewId, signal);
      detail.layout = { id: layout.id, name: layout.name };
    } catch (e) {
      if (signal?.aborted) throw e;
      // The page then runs without its layout (reported by the host).
    }
  }
  return detail;
}

/** The navigation calls of a backend: its own, or derived from `getView` / `request` (test backends). */
export function navigationOf(backend: RuntimeBackend): NavigationBackend {
  if (backend.navigation) return backend.navigation;
  const base = `/api/${encodeURIComponent(backend.realm)}/view-studio`;
  return {
    runtimeView: (nameOrId, signal) => readRuntimeView(nameOrId, signal, undefined, (id, s) => backend.getView(id, s)),
    effectiveMenu: async (name, _etag, signal) => {
      const r = await backend.request('GET', `${base}/menus/${encodeURIComponent(name)}/effective`, undefined, signal);
      if (r.status >= 400) throw new ApiError(r.status, r.status === 404 ? 'NOT_FOUND' : 'HTTP', `Menu "${name}": HTTP ${r.status}`);
      return { status: r.status, menu: r.body as EffectiveMenu };
    },
    listMenus: async (signal) => {
      const r = await backend.request('GET', `${base}/menus`, undefined, signal);
      if (r.status >= 400) throw new ApiError(r.status, 'HTTP', `Menus: HTTP ${r.status}`);
      return Array.isArray(r.body) ? r.body as MenuSummary[] : [];
    },
  };
}

export type RuntimeSession = Pick<Session, 'realm' | 'signInRealm' | 'apiBase' | 'getToken' | 'username' | 'roles' | 'locale' | 'signal'>;

export interface BackendOptions {
  fetch?: typeof fetch;
  loaderEnvironment?: LoaderEnvironment;
  createSocket?: SocketFactory;
}

const clock = (): number => monotonicNow();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class WidgetLoadError extends Error {
  constructor(readonly type: string, message: string) {
    super(message);
    this.name = 'WidgetLoadError';
  }
}

/** A load shared by several callers: aborted when the last caller that waits for it has aborted. */
interface SharedLoad<T> {
  promise: Promise<T>;
  controller: AbortController;
  /** Callers waiting with a signal that has not aborted (callers without a signal keep it alive for good). */
  waiting: number;
  settled: boolean;
}

/** The shared load as seen by one caller: rejects with an abort error when `signal` aborts, whatever the others do. */
function follow<T>(entry: SharedLoad<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) {
    entry.waiting = Infinity;
    return entry.promise;
  }
  if (signal.aborted) return Promise.reject(abortError());
  entry.waiting++;
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const leave = (): void => {
      done = true;
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = (): void => {
      if (done) return;
      leave();
      entry.waiting--;
      if (entry.waiting <= 0 && !entry.settled) entry.controller.abort();
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    entry.promise.then((v) => { if (!done) { leave(); resolve(v); } }, (e: unknown) => { if (!done) { leave(); reject(e); } });
  });
}

class DefaultBackend implements RuntimeBackend {
  readonly realm: string;
  readonly signInRealm: string;
  private readonly api: ApiClient;
  private readonly cache: LibraryCache;
  private readonly loader: ModuleLoader;
  private importMapPromise: Promise<ImportMap> | undefined;
  private widgetList: Promise<Map<string, WidgetSummary>> | undefined;
  private readonly widgets = new Map<string, SharedLoad<LoadedWidget>>();
  private scriptsRun: Promise<void> | undefined;
  private hub: EventSocketHub | undefined;

  constructor(private readonly session: RuntimeSession, private readonly options: BackendOptions) {
    this.realm = session.realm;
    this.signInRealm = session.signInRealm ?? session.realm;
    const origin = new URL(session.apiBase).origin;
    const init: ConstructorParameters<typeof ApiClient>[0] = { origin, realm: session.realm, getToken: () => session.getToken() };
    // A target realm: every request on the sign-in realm's path, naming the target realm (`ApiClient.wireUrl`).
    if (this.signInRealm !== session.realm) init.signInRealm = this.signInRealm;
    if (options.fetch) init.fetch = options.fetch;
    // A session with a lifetime (the Manager's realm switch) ends this backend's requests with it.
    if (session.signal) init.signal = session.signal;
    this.api = new ApiClient(init);
    this.cache = new LibraryCache((url, etag) => this.api.fetchText(url, etag));
    const map = (): Promise<ImportMap> => this.importMap();
    const has = (o: Record<string, string>, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
    const source = async (kind: keyof ImportMap, name: string): Promise<string | undefined> => {
      const m = await map();
      const entries = m[kind];
      return has(entries, name) ? this.cache.get(this.api.toUrl(entries[name] as string)) : undefined;
    };
    this.loader = new ModuleLoader({
      importSource: (name) => source('imports', name),
      styleSource: (name) => source('styles', name),
      scriptSource: (name) => source('scripts', name),
    }, options.loaderEnvironment ?? browserLoaderEnvironment());
  }

  private importMap(): Promise<ImportMap> {
    if (!this.importMapPromise) {
      const p = this.api.importMap();
      this.importMapPromise = p;
      p.catch(() => { if (this.importMapPromise === p) this.importMapPromise = undefined; });
    }
    return this.importMapPromise;
  }

  async getView(idOrName: string, signal?: AbortSignal): Promise<ViewDetail> {
    if (UUID.test(idOrName)) return this.api.getView(idOrName, signal);
    const list = await this.api.listViews({ q: idOrName }, signal);
    const match = list.find((v) => v.name === idOrName);
    if (!match) throw new ApiError(404, 'NOT_FOUND', `View "${idOrName}" was not found (or is not published).`);
    return this.api.getView(match.id, signal);
  }

  readonly navigation: NavigationBackend = {
    runtimeView: (nameOrId, signal) => readRuntimeView(nameOrId, signal, (name, s) => this.api.runtimeView(name, s),
      (id, s) => this.getView(id, s)),
    effectiveMenu: (name, etag, signal) => this.api.effectiveMenu(name, etag, signal),
    listMenus: (signal) => this.api.listMenus({}, signal),
  };

  readonly presentation: PresentationBackend = {
    effectiveLocalization: async (locale, etag, signal) => {
      const r = await this.api.effectiveLocalization(locale, etag, signal);
      const out: ConditionalRead<EffectiveLocalization> = { status: r.status };
      if (r.etag) out.etag = r.etag;
      const body = r.status === 304 ? undefined : effectiveOf(r.body, locale);
      if (body) out.body = body;
      return out;
    },
    localeIds: async (signal) => localeIdsOf(await this.api.listLocalizations(signal)),
    listThemes: (signal) => this.api.listThemes({}, signal),
    themeByName: async (name, signal) => {
      const t = themeRefOf(await this.api.themeByName(name, signal));
      if (!t) throw new ApiError(404, 'NOT_FOUND', `Theme "${name}" was not found.`);
      return t;
    },
    themeById: async (id, signal) => {
      const t = themeRefOf(await this.api.themeById(id, signal));
      if (!t) throw new ApiError(404, 'NOT_FOUND', `Theme ${id} was not found.`);
      return t;
    },
    defaultTheme: async (signal) => themeRefOf(await this.api.defaultTheme(signal)),
    stateDefinitions: async (etag, signal) => {
      const r = await this.api.stateDefinitions(etag, signal);
      const out: ConditionalRead<unknown> = { status: r.status };
      if (r.etag) out.etag = r.etag;
      if (r.body !== undefined) out.body = r.body;
      return out;
    },
  };

  /** The realm's widget list, shared by every type and every view of the page: never cancelled by one of them. */
  private list(): Promise<Map<string, WidgetSummary>> {
    if (!this.widgetList) {
      const p = this.api.listWidgets({}).then((items) => new Map(items.map((w) => [w.name, w])));
      this.widgetList = p;
      p.catch(() => { if (this.widgetList === p) this.widgetList = undefined; });
    }
    return this.widgetList;
  }

  /**
   * UMD libraries are evaluated once before the first widget (widgets use them through globals). Their sources are
   * fetched in parallel; they are evaluated in import map order (one may use the globals of an earlier one).
   */
  private runScripts(): Promise<void> {
    this.scriptsRun ??= (async () => {
      const m = await this.importMap();
      const names = Object.keys(m.scripts).filter((name) => !name.includes('@', 1));
      await Promise.all(names.map((name) => this.cache.get(this.api.toUrl(m.scripts[name] as string)).catch(() => undefined)));
      for (const name of names) {
        try {
          await this.loader.runScript(name);
        } catch (e) {
          console.warn(`[view-studio] script library "${name}" failed to load`, e);
        }
      }
    })();
    return this.scriptsRun;
  }

  /**
   * One load per type for the page, shared by every view that wants it. The requests run under the load's own
   * signal, which is aborted only when every view waiting for it has gone (an aborted view must not cancel the
   * load for another view that still waits, which then showed the widget as an error box). A failed or abandoned load
   * leaves the cache, so the next view tries again.
   */
  loadWidget(type: string, signal?: AbortSignal): Promise<LoadedWidget> {
    let entry = this.widgets.get(type);
    if (!entry) {
      const controller = new AbortController();
      const created: SharedLoad<LoadedWidget> = { promise: this.fetchWidget(type, controller.signal), controller, waiting: 0, settled: false };
      entry = created;
      this.widgets.set(type, created);
      created.promise.then(() => { created.settled = true; }, () => {
        created.settled = true;
        if (this.widgets.get(type) === created) this.widgets.delete(type);
      });
    }
    return follow(entry, signal);
  }

  private async fetchWidget(type: string, signal?: AbortSignal): Promise<LoadedWidget> {
    const t0 = clock();
    // Started now and shared by every type: the list, the import map and the script libraries.
    const listed = this.list();
    const scripts = this.runScripts();
    this.importMap().catch(() => undefined);
    scripts.catch(() => undefined);
    const summary = (await listed).get(type);
    if (!summary || summary.version < 1) throw new WidgetLoadError(type, `Widget "${type}" is not published in this realm`);
    const widget = await this.api.getWidget(summary.id, signal);
    const published = widget.published;
    if (!published) throw new WidgetLoadError(type, `Widget "${type}" has no published version`);
    const t1 = clock();
    // Libraries in parallel: scripts, styles and the ES module libraries the widget imports (each library is
    // fetched, scanned and rewritten once per page; `importWidget` below then finds them ready).
    const tokens = tokenize(published.code);
    const styles = scanUseStyle(published.code, tokens).map((name) => this.loader.loadStyle(name).catch((e: unknown) => {
      console.warn(`[view-studio] style library "${name}" failed to load`, e);
    }));
    const bare = [...new Set(scanSpecifiers(published.code, tokens).filter((s) => s.kind === 'bare').map((s) => s.value))];
    // A failing library is reported by importWidget with the line of the import.
    const libraries = bare.map((name) => this.loader.libraryUrl(name).catch(() => undefined));
    await Promise.all([scripts, ...styles, ...libraries]);
    const t2 = clock();
    const module = await this.loader.importWidget(published.code);
    const t3 = clock();
    return {
      type,
      // The property order of the module's own manifest literal (the author's order), not the database's key order.
      manifest: orderProperties(normalizeManifest(published.manifest, type), moduleManifestOrder(module)),
      module,
      css: published.css ?? '',
      getStyle: (name) => this.loader.getStyle(name),
      timing: { details: Math.round(t1 - t0), libraries: Math.round(t2 - t1), module: Math.round(t3 - t2) },
    };
  }

  request(method: string, url: string, body: unknown, signal?: AbortSignal): Promise<{ status: number; body: unknown }> {
    const options: { body?: unknown; signal?: AbortSignal } = {};
    if (body !== undefined) options.body = body;
    if (signal) options.signal = signal;
    return this.api.request(method, url, options);
  }

  /**
   * The event connection. Its URL names the sign-in realm (`?Realm=`, the realm that verifies the token); with a
   * target realm every subscription's asset filter names the target realm (`filterRealm`).
   */
  eventSocket(): EventSocketHub {
    const signal = this.session.signal;
    const filterRealm = this.signInRealm !== this.realm ? this.realm : undefined;
    if (this.options.createSocket || signal) {
      // A session with a lifetime gets a connection of its own, closed when the lifetime ends: the page wide
      // hub of the realm would keep the first session's token source, which then refuses to give tokens.
      if (!this.hub) {
        const hub = new EventSocketHub({ endpoint: eventEndpoint(new URL(this.session.apiBase).origin), realm: this.signInRealm,
          getToken: () => this.session.getToken(), ...(filterRealm !== undefined ? { filterRealm } : {}),
          ...(this.options.createSocket ? { createSocket: this.options.createSocket } : {}) });
        this.hub = hub;
        if (signal) {
          if (signal.aborted) hub.dispose();
          else signal.addEventListener('abort', () => hub.dispose(), { once: true });
        }
      }
      return this.hub;
    }
    return sharedEventSocket(new URL(this.session.apiBase).origin, this.signInRealm, () => this.session.getToken(), filterRealm);
  }
}

const backends = new WeakMap<object, RuntimeBackend>();

/** The page wide backend of a session (widget modules and libraries are cached in it). */
export function runtimeBackendFor(session: RuntimeSession, options: BackendOptions = {}): RuntimeBackend {
  if (options.fetch || options.loaderEnvironment || options.createSocket) return new DefaultBackend(session, options);
  let backend = backends.get(session);
  if (!backend) {
    backend = new DefaultBackend(session, options);
    backends.set(session, backend);
  }
  return backend;
}
