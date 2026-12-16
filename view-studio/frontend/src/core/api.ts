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
 * Typed client for the View Studio REST API (docs/api.md).
 *
 * Every network request of the package goes through this module: the API calls, library downloads for the
 * loader, library uploads (XMLHttpRequest, for upload progress) and the Keycloak token requests of `session.ts`.
 * The bearer token is only ever sent to the page's own origin.
 *
 * Target realm (docs/api.md Conventions): a client whose `realm` is not its `signInRealm` (a super user of `master`
 * working on another realm) sends every request to the API path of the sign-in realm, because the platform verifies
 * the token against the path realm. Every View Studio request then carries `?targetRealm=<realm>`; `wireUrl` adds it
 * in one place for every call (JSON calls, `request`, library and module texts, the raw ZIP upload, the export
 * download and the library upload), and also turns a URL written for the target realm
 * (`/api/<realm>/view-studio/...`) into that form. The platform calls of this client name the realm the platform's
 * way (`assetsByIds`, `findAssets`, `realmClientRoles`).
 */
import type { FetchedText } from './loader.js';
import type {
  AssetInfo, DependencyAnswer, DraftChange, EffectiveMenu, ExportPlan, ExportRequest, ImportMap, ImportOptions, ImportPlan, Info, Library,
  LibraryFormat, LocaleDetail, LocalePatch, MenuChange, MenuDetail, MenuSummary, NewMenu, NewState, NewTheme, NewView, RoleInfo,
  RuntimeViewDetail, StateChange, StateDetail, StateSummary, ThemeChange, ThemeDetail, ThemeRef, ThemeSummary, ThemeUser, UsageAnswer,
  UsageUser, ViewChange, ViewDetail, ViewSummary, NewWidget, Widget, WidgetSummary,
} from './types.js';

export interface ErrorDetail {
  path: string;
  message: string;
}

/** The one error type of the package for HTTP and network failures. */
export class ApiError extends Error {
  /** HTTP status; 0 for a network failure. */
  readonly status: number;
  /** `VALIDATION_FAILED`, `NOT_FOUND`, `CONFLICT`, `TOO_LARGE`, `UNAVAILABLE`, or a status based code. */
  readonly error: string;
  readonly details: ErrorDetail[];
  /** The extension's whole error body when it was JSON (members beyond the problem format, e.g. `usedBy` of `IN_USE`). */
  readonly body: Record<string, unknown> | undefined;

  constructor(status: number, error: string, message: string, details: ErrorDetail[] = [], body?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.error = error;
    this.details = details;
    this.body = body;
  }

  /** 409 for a stale `revision` (the server names the path `revision`). */
  get isStaleRevision(): boolean {
    return this.status === 409 && this.details.some((d) => d.path === 'revision');
  }
}

const STATUS_CODES: Record<number, [string, string]> = {
  400: ['VALIDATION_FAILED', 'The request was rejected by the server.'],
  401: ['UNAUTHENTICATED', 'Your session is not valid any more. Please sign in again.'],
  403: ['FORBIDDEN', 'You do not have permission for this action.'],
  404: ['NOT_FOUND', 'The object was not found.'],
  409: ['CONFLICT', 'The action conflicts with the current state on the server.'],
  413: ['TOO_LARGE', 'The data is larger than the server accepts.'],
  503: ['UNAVAILABLE', 'The View Studio extension is not available.'],
};

/**
 * Maps an HTTP error answer to `ApiError`. The extension's body `{error, message, details}` is used when present
 * and well formed; platform answers (401, 403, proxies) have no body contract and get a status based text.
 */
export function apiErrorFromBody(status: number, bodyText: string): ApiError {
  const fallback = STATUS_CODES[status] ?? [`HTTP_${status}`, `The server answered with HTTP status ${status}.`];
  let code = fallback[0];
  let message = fallback[1];
  let details: ErrorDetail[] = [];
  let whole: Record<string, unknown> | undefined;
  try {
    const body = JSON.parse(bodyText) as unknown;
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
      const b = body as Record<string, unknown>;
      whole = b;
      if (typeof b['error'] === 'string' && b['error'].length > 0) code = b['error'];
      if (typeof b['message'] === 'string' && b['message'].length > 0) message = b['message'];
      if (Array.isArray(b['details'])) {
        details = b['details']
          .filter((d): d is Record<string, unknown> => typeof d === 'object' && d !== null)
          .map((d) => ({ path: typeof d['path'] === 'string' ? d['path'] : '', message: typeof d['message'] === 'string' ? d['message'] : String(d['message'] ?? '') }));
      }
    }
  } catch {
    // Not JSON: keep the status based text.
  }
  return new ApiError(status, code, message, details, whole);
}

/** The error of a request cancelled through its `AbortSignal`. */
export function abortError(): ApiError {
  return new ApiError(0, 'ABORTED', 'The request was cancelled.');
}

/** True for a request cancelled through its `AbortSignal` (never shown to users). */
export function isAbortError(e: unknown): boolean {
  return (e instanceof ApiError && e.error === 'ABORTED')
    || (typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'AbortError');
}

export function networkError(cause: unknown): ApiError {
  const reason = cause instanceof Error ? cause.message : String(cause);
  return new ApiError(0, 'NETWORK', `The server could not be reached (${reason}).`);
}

/** Readable one paragraph text of an error, with its details (for dialogs and the aria-live region). */
export function describeError(e: unknown): string {
  if (e instanceof ApiError) {
    const lines = e.details.map((d) => (d.path ? `${d.path}: ${d.message}` : d.message));
    return [e.message, ...lines].join('\n');
  }
  return e instanceof Error ? e.message : String(e);
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  expires_in: number;
  refresh_expires_in?: number;
}

/** POST to a Keycloak token endpoint (form encoded); throws `ApiError`. */
export async function requestToken(tokenUrl: string, params: Record<string, string>,
  fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis)): Promise<TokenResponse> {
  let response: Response;
  try {
    response = await fetchImpl(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
      credentials: 'omit',
    });
  } catch (e) {
    throw networkError(e);
  }
  const text = await response.text();
  if (!response.ok) {
    // Keycloak answers {error, error_description}; never include request data in the message.
    let reason = `HTTP ${response.status}`;
    try {
      const b = JSON.parse(text) as Record<string, unknown>;
      if (typeof b['error'] === 'string') reason = b['error'];
    } catch { /* keep the status */ }
    throw new ApiError(response.status, 'TOKEN_FAILED', `Sign-in failed (${reason}).`);
  }
  const body = JSON.parse(text) as Partial<TokenResponse>;
  if (typeof body.access_token !== 'string' || typeof body.expires_in !== 'number') {
    throw new ApiError(response.status, 'TOKEN_FAILED', 'Sign-in failed (unexpected answer).');
  }
  return body as TokenResponse;
}

export interface ApiClientOptions {
  origin: string;
  /** The realm the client works on (for a super user possibly a target realm). */
  realm: string;
  /** The realm of the sign-in, when it is not `realm`; every request goes to its API path. */
  signInRealm?: string;
  getToken: () => Promise<string>;
  fetch?: typeof fetch;
  createXhr?: () => XMLHttpRequest;
  /**
   * The client's lifetime: once it aborts, no request is sent any more (`ABORTED`) and the requests in
   * flight are aborted, so their answers are dropped. The Manager shell aborts it when the studio stops working on
   * the realm (a realm switch).
   */
  signal?: AbortSignal;
}

/**
 * One signal that aborts when either of `a` and `b` aborts; `release` removes the listeners again (the lifetime
 * signal of a client lives long, a request's listeners must not pile up on it).
 */
export function linkSignals(a: AbortSignal | undefined, b: AbortSignal | undefined): { signal: AbortSignal | undefined; release(): void } {
  if (!a || !b) return { signal: a ?? b, release: () => undefined };
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  if (a.aborted || b.aborted) {
    controller.abort();
    return { signal: controller.signal, release: () => undefined };
  }
  a.addEventListener('abort', abort, { once: true });
  b.addEventListener('abort', abort, { once: true });
  return {
    signal: controller.signal,
    release: () => {
      a.removeEventListener('abort', abort);
      b.removeEventListener('abort', abort);
    },
  };
}

export interface UploadInput {
  packageName: string;
  version: string;
  fileName: string;
  format: LibraryFormat;
  body: Blob;
}

const enc = encodeURIComponent;

/** The query parameter of a target realm (`session.ts` `TARGET_REALM_PARAM`, Java `RequestRealm.PARAMETER`). */
const TARGET_REALM = 'targetRealm';

/** `?force=true` when forcing a delete, nothing otherwise (the server's default is false). */
function forceQuery(force: boolean): string {
  return force ? '?force=true' : '';
}

/** The query of the import calls: `mode`, `publish` and one `asset=<bundleId>:<targetId>` per mapping. */
export function importQuery(options: ImportOptions): string {
  const q = new URLSearchParams();
  if (options.mode) q.set('mode', options.mode);
  if (options.publish !== undefined) q.set('publish', options.publish ? 'true' : 'false');
  for (const [from, to] of Object.entries(options.assets ?? {})) if (from && to) q.append('asset', `${from}:${to}`);
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** The file name of a `Content-Disposition: attachment; filename="..."` header (no path parts), else undefined. */
export function attachmentName(header: string | null | undefined): string | undefined {
  if (!header) return undefined;
  const star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(header);
  let name: string | undefined;
  if (star) {
    try { name = decodeURIComponent((star[1] as string).trim().replace(/^"|"$/g, '')); } catch { name = undefined; }
  }
  if (!name) {
    const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(header);
    name = plain ? (plain[2] ?? (plain[1] as string)).trim() : undefined;
  }
  const base = name?.split(/[\\/]/).pop()?.trim();
  return base ? base : undefined;
}

function assetRows(body: unknown): AssetInfo[] {
  if (!Array.isArray(body)) return [];
  return body.filter((a): a is Record<string, unknown> => typeof a === 'object' && a !== null && typeof (a as { id?: unknown }).id === 'string')
    .map((a) => ({ id: a['id'] as string, name: typeof a['name'] === 'string' ? a['name'] : (a['id'] as string),
      ...(typeof a['type'] === 'string' ? { type: a['type'] } : {}) }));
}

function query(params: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** Removes every `name=` entry of a query string (`?a=1&b=2`), keeping the others byte for byte. */
function withoutParam(search: string, name: string): string {
  if (!search || search === '?') return '';
  const kept = search.substring(1).split('&').filter((part) => {
    const key = part.split('=')[0] ?? '';
    let decoded = key;
    try { decoded = decodeURIComponent(key.replace(/\+/g, ' ')); } catch { decoded = key; }
    return decoded !== name && part !== '';
  });
  return kept.length ? `?${kept.join('&')}` : '';
}

export class ApiClient {
  readonly origin: string;
  /** The realm the client works on. */
  readonly realm: string;
  /** The realm of the sign-in: the realm of every API path the client calls. */
  readonly signInRealm: string;
  /** `${origin}/api/${signInRealm}/view-studio`. */
  readonly apiBase: string;
  private readonly getToken: () => Promise<string>;
  private readonly fetchImpl: typeof fetch;
  private readonly createXhr: () => XMLHttpRequest;
  private readonly lifetime: AbortSignal | undefined;

  constructor(options: ApiClientOptions) {
    this.origin = options.origin.replace(/\/+$/, '');
    this.realm = options.realm;
    this.signInRealm = options.signInRealm ?? options.realm;
    this.apiBase = `${this.origin}/api/${enc(this.signInRealm)}/view-studio`;
    this.getToken = options.getToken;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.createXhr = options.createXhr ?? (() => new XMLHttpRequest());
    this.lifetime = options.signal;
  }

  /** Absolute URL of a server path (`/api/...`); refuses anything outside the page's origin (token safety). */
  toUrl(pathOrUrl: string): string {
    const url = new URL(pathOrUrl, `${this.origin}/`);
    if (url.origin !== this.origin) throw new ApiError(0, 'FORBIDDEN_URL', `Refusing to send credentials to ${url.origin}`);
    return url.href;
  }

  /** The realm this client names as the target realm, or undefined when it works on its sign-in realm. */
  get targetRealm(): string | undefined {
    return this.realm !== this.signInRealm ? this.realm : undefined;
  }

  /**
   * The URL as it is sent: `toUrl`, and for a client with a target realm every View Studio URL on the
   * sign-in realm's path with exactly one `targetRealm=<realm>` (any other value is dropped). A View Studio URL
   * written for the target realm (`/api/<realm>/view-studio/...`) is moved to the sign-in realm's path first. Other
   * URLs are not changed: a platform URL of the target realm's path is answered 401 by the platform, never served
   * for another realm.
   */
  wireUrl(pathOrUrl: string): string {
    const href = this.toUrl(pathOrUrl);
    const target = this.targetRealm;
    if (target === undefined) return href;
    const url = new URL(href);
    const own = `/api/${enc(this.signInRealm)}/view-studio`;
    const theirs = `/api/${enc(target)}/view-studio`;
    const under = (path: string, base: string): boolean => path === base || path.startsWith(`${base}/`);
    if (under(url.pathname, theirs)) url.pathname = own + url.pathname.substring(theirs.length);
    if (!under(url.pathname, own)) return url.href;
    const rest = withoutParam(url.search, TARGET_REALM);
    url.search = `${rest ? `${rest}&` : '?'}${TARGET_REALM}=${enc(target)}`;
    return url.href;
  }

  /** `${origin}/api/${signInRealm}${rest}`: a platform endpoint on the path the token is valid for. */
  private platformUrl(rest: string): string {
    return `${this.origin}/api/${enc(this.signInRealm)}${rest}`;
  }

  private async send(method: string, url: string,
    init: { body?: string | Blob; headers?: Record<string, string>; signal?: AbortSignal | undefined } = {}): Promise<Response> {
    if (init.signal?.aborted || this.lifetime?.aborted) throw abortError();
    const token = await this.getToken();
    if (init.signal?.aborted || this.lifetime?.aborted) throw abortError();
    const headers: Record<string, string> = { Accept: 'application/json', Authorization: `Bearer ${token}`, ...init.headers };
    const link = linkSignals(init.signal, this.lifetime);
    let response: Response;
    try {
      const request: RequestInit = { method, headers, credentials: 'omit', cache: 'no-store' };
      if (init.body !== undefined) request.body = init.body;
      if (link.signal) request.signal = link.signal;
      response = await this.fetchImpl(this.wireUrl(url), request);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      if (link.signal?.aborted || isAbortError(e)) throw abortError();
      throw networkError(e);
    } finally {
      link.release();
    }
    this.alive();
    if (!response.ok && response.status !== 304) {
      const text = await response.text().catch(() => '');
      this.alive();
      throw apiErrorFromBody(response.status, text);
    }
    return response;
  }

  /** Drops an answer that arrives after the client's lifetime ended: throws `ABORTED`. */
  private alive(): void {
    if (this.lifetime?.aborted) throw abortError();
  }

  /**
   * A JSON request to any API path of the page origin (the View Runtime uses it for the platform endpoints under
   * `/api/{realm}`). The body is sent as JSON when given; the answer is parsed as JSON when it is JSON, else returned
   * as text (`undefined` for an empty body). Throws `ApiError` (`ABORTED` when `signal` fired).
   */
  async request(method: string, url: string, options: { body?: unknown; signal?: AbortSignal | undefined } = {}): Promise<{ status: number; body: unknown }> {
    const init: { body?: string; headers?: Record<string, string>; signal?: AbortSignal | undefined } = { signal: options.signal };
    if (options.body !== undefined) {
      init.body = JSON.stringify(options.body);
      init.headers = { 'Content-Type': 'application/json' };
    }
    const response = await this.send(method, url, init);
    let text: string;
    try {
      text = await response.text();
    } catch (e) {
      if (options.signal?.aborted || isAbortError(e)) throw abortError();
      throw networkError(e);
    }
    if (options.signal?.aborted) throw abortError();
    this.alive();
    if (response.status === 204 || text === '') return { status: response.status, body: undefined };
    try {
      return { status: response.status, body: JSON.parse(text) as unknown };
    } catch {
      return { status: response.status, body: text };
    }
  }

  private async json<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const init: { body?: string; headers?: Record<string, string>; signal?: AbortSignal | undefined } = { signal };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers = { 'Content-Type': 'application/json' };
    }
    const response = await this.send(method, `${this.apiBase}${path}`, init);
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    this.alive();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  info(): Promise<Info> { return this.json('GET', '/info'); }

  // Widgets
  listWidgets(filter: { q?: string; status?: string; category?: string } = {}, signal?: AbortSignal): Promise<WidgetSummary[]> {
    return this.json('GET', `/widgets${query(filter)}`, undefined, signal);
  }
  getWidget(id: string, signal?: AbortSignal): Promise<Widget> { return this.json('GET', `/widgets/${enc(id)}`, undefined, signal); }
  createWidget(body: NewWidget): Promise<Widget> { return this.json('POST', '/widgets', body); }
  saveDraft(id: string, body: DraftChange): Promise<Widget> { return this.json('PUT', `/widgets/${enc(id)}/draft`, body); }
  publishWidget(id: string, revision: number): Promise<Widget> { return this.json('POST', `/widgets/${enc(id)}/publish`, { revision }); }
  deprecateWidget(id: string, revision: number): Promise<Widget> { return this.json('POST', `/widgets/${enc(id)}/deprecate`, { revision }); }
  cloneWidget(id: string, name: string, displayName?: string): Promise<Widget> {
    return this.json('POST', `/widgets/${enc(id)}/clone`, displayName ? { name, displayName } : { name });
  }
  /** `DELETE /widgets/{id}?force=` (A): 409 `IN_USE` while views use it (`inUseOf`); `force` deletes anyway. */
  deleteWidget(id: string, force = false): Promise<void> { return this.json('DELETE', `/widgets/${enc(id)}${forceQuery(force)}`); }

  // Libraries
  listLibraries(): Promise<Library[]> { return this.json('GET', '/libraries'); }
  /** `DELETE /libraries/{id}?force=` (A): 409 `IN_USE` while widgets list it; `force` deletes anyway. */
  deleteLibrary(id: string, force = false): Promise<void> { return this.json('DELETE', `/libraries/${enc(id)}${forceQuery(force)}`); }
  importMap(): Promise<ImportMap> { return this.json('GET', '/importmap.json'); }

  /** Library file text with the token; `etag` is sent as `If-None-Match` (304 gives an empty text). */
  async fetchText(url: string, etag?: string): Promise<FetchedText> {
    const headers: Record<string, string> = { Accept: '*/*' };
    if (etag) headers['If-None-Match'] = etag;
    const response = await this.send('GET', url, { headers });
    const text = response.status === 304 ? '' : await response.text();
    this.alive();
    return { status: response.status, text, etag: response.headers.get('ETag') ?? undefined };
  }

  /** Raw body upload with progress (`PUT /libraries/{package}/{version}/{file}?format=`). */
  async uploadLibrary(input: UploadInput, onProgress?: (loaded: number, total: number) => void,
    signal?: AbortSignal): Promise<Library> {
    this.alive();
    const token = await this.getToken();
    this.alive();
    const lifetime = this.lifetime;
    const url = this.wireUrl(`${this.apiBase}/libraries/${enc(input.packageName)}/${enc(input.version)}/${enc(input.fileName)}?format=${enc(input.format)}`);
    return new Promise<Library>((resolve, reject) => {
      const xhr = this.createXhr();
      xhr.open('PUT', url);
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.setRequestHeader('Accept', 'application/json');
      xhr.setRequestHeader('Content-Type', `${input.format === 'CSS' ? 'text/css' : 'text/javascript'}; charset=utf-8`);
      if (onProgress) xhr.upload.onprogress = (e) => onProgress(e.loaded, e.lengthComputable ? e.total : input.body.size);
      const onLifetimeEnd = (): void => xhr.abort();
      lifetime?.addEventListener('abort', onLifetimeEnd, { once: true });
      xhr.onloadend = () => lifetime?.removeEventListener('abort', onLifetimeEnd);
      xhr.onload = () => {
        if (lifetime?.aborted) {
          reject(abortError());
        } else if (xhr.status >= 200 && xhr.status < 300) {
          try { resolve(JSON.parse(xhr.responseText) as Library); } catch (e) { reject(networkError(e)); }
        } else {
          reject(apiErrorFromBody(xhr.status, xhr.responseText));
        }
      };
      xhr.onerror = () => reject(networkError(new Error('upload failed')));
      xhr.onabort = () => reject(new ApiError(0, 'ABORTED', 'The upload was cancelled.'));
      signal?.addEventListener('abort', () => xhr.abort(), { once: true });
      xhr.send(input.body);
    });
  }

  // Views
  listViews(filter: { q?: string; type?: string; status?: string } = {}, signal?: AbortSignal): Promise<ViewSummary[]> {
    return this.json('GET', `/views${query(filter)}`, undefined, signal);
  }
  getView(id: string, signal?: AbortSignal): Promise<ViewDetail> { return this.json('GET', `/views/${enc(id)}`, undefined, signal); }
  createView(body: NewView): Promise<ViewDetail> { return this.json('POST', '/views', body); }
  /** `PUT /views/{id}`: absent members stay unchanged; a stale `revision` gives 409 (`isStaleRevision`). */
  updateView(id: string, body: ViewChange): Promise<ViewDetail> { return this.json('PUT', `/views/${enc(id)}`, body); }
  publishView(id: string, revision: number): Promise<ViewDetail> { return this.json('POST', `/views/${enc(id)}/publish`, { revision }); }
  cloneView(id: string, name: string, displayName?: string): Promise<ViewDetail> {
    return this.json('POST', `/views/${enc(id)}/clone`, displayName ? { name, displayName } : { name });
  }
  /** `DELETE /views/{id}?force=` (W): 409 `IN_USE` while views or menus use it; `force` deletes anyway. */
  deleteView(id: string, force = false): Promise<void> { return this.json('DELETE', `/views/${enc(id)}${forceQuery(force)}`); }
  /** `GET /views/by-name/{name}/runtime` (docs/navigation.md, "Layouts and the view slot"): the view plus `layout: {id, name}` when it has one. */
  runtimeView(name: string, signal?: AbortSignal): Promise<RuntimeViewDetail> {
    return this.json('GET', `/views/by-name/${enc(name)}/runtime`, undefined, signal);
  }

  // Menus (docs/navigation.md, "Menus")
  /** `GET /menus?q=` (W only; 403 for readers): `q` matches name or label, case-insensitive. */
  listMenus(filter: { q?: string } = {}, signal?: AbortSignal): Promise<MenuSummary[]> {
    return this.json('GET', `/menus${query(filter)}`, undefined, signal);
  }
  /**
   * `GET /menus/{name}/effective`; `etag` is sent as `If-None-Match` (a 304 gives no menu: the cached one is still
   * valid).
   */
  async effectiveMenu(name: string, etag?: string, signal?: AbortSignal): Promise<{ status: number; menu?: EffectiveMenu; etag?: string }> {
    const headers: Record<string, string> = {};
    if (etag) headers['If-None-Match'] = etag;
    const response = await this.send('GET', `${this.apiBase}/menus/${enc(name)}/effective`, { headers, signal });
    const tag = response.headers.get('ETag') ?? undefined;
    if (response.status === 304) return tag ? { status: 304, etag: tag } : { status: 304 };
    const text = await response.text();
    this.alive();
    const menu = (text ? JSON.parse(text) : undefined) as EffectiveMenu | undefined;
    const out: { status: number; menu?: EffectiveMenu; etag?: string } = { status: response.status };
    if (menu) out.menu = menu;
    if (tag) out.etag = tag;
    return out;
  }
  /** `GET /menus/{id}` (W): the stored menu with its items. */
  getMenu(id: string, signal?: AbortSignal): Promise<MenuDetail> { return this.json('GET', `/menus/${enc(id)}`, undefined, signal); }
  /** `POST /menus` (W): 409 for a name that exists (path `name`). */
  createMenu(body: NewMenu): Promise<MenuDetail> { return this.json('POST', '/menus', body); }
  /** `PUT /menus/{id}` (W): a stale `revision` gives 409 (`isStaleRevision`). */
  updateMenu(id: string, body: MenuChange): Promise<MenuDetail> { return this.json('PUT', `/menus/${enc(id)}`, body); }
  /** `DELETE /menus/{id}?force=` (W): 409 `IN_USE` while views or menus use it (`details[].path` = their names). */
  deleteMenu(id: string, force = false): Promise<void> { return this.json('DELETE', `/menus/${enc(id)}${forceQuery(force)}`); }
  /** `GET /menus/by-name/{name}` (W): the stored menu with its items; 404 for an unknown name. */
  menuByName(name: string, signal?: AbortSignal): Promise<MenuDetail> {
    return this.json('GET', `/menus/by-name/${enc(name)}`, undefined, signal);
  }
  /** `POST /menus/preview` (W): the effective menu of an unsaved menu for a role set (paths `menu.<...>`). */
  previewUnsavedMenu(body: { menu: Record<string, unknown>; roles: string[]; superUser: boolean }): Promise<EffectiveMenu> {
    return this.json('POST', '/menus/preview', body);
  }
  /** `POST /menus/{id}/preview` (W): the effective menu of the stored menu for a role set. */
  previewMenu(id: string, body: { roles: string[]; superUser: boolean }): Promise<EffectiveMenu> {
    return this.json('POST', `/menus/${enc(id)}/preview`, body);
  }

  // Presentation (docs/presentation.md): the reads of the runtime and of the Widget Studio's test console
  /** A GET with `If-None-Match`; 304 gives no body. */
  private async conditional(path: string, etag: string | undefined, signal?: AbortSignal): Promise<{ status: number; body?: unknown; etag?: string }> {
    const headers: Record<string, string> = {};
    if (etag) headers['If-None-Match'] = etag;
    const response = await this.send('GET', `${this.apiBase}${path}`, { headers, signal });
    const tag = response.headers.get('ETag') ?? undefined;
    const out: { status: number; body?: unknown; etag?: string } = { status: response.status };
    if (tag) out.etag = tag;
    if (response.status === 304 || response.status === 204) return out;
    const text = await response.text();
    this.alive();
    if (text) out.body = JSON.parse(text) as unknown;
    return out;
  }
  /** `GET /localization/effective?locale=` (R) with the ETag of the last answer for that locale (304: unchanged). */
  effectiveLocalization(locale: string, etag?: string, signal?: AbortSignal): Promise<{ status: number; body?: unknown; etag?: string }> {
    return this.conditional(`/localization/effective${query({ locale: locale === 'default' ? undefined : locale })}`, etag, signal);
  }
  /** `GET /localization` (R): the locales of the realm (`system`, `default`, then the languages). */
  listLocalizations(signal?: AbortSignal): Promise<{ locales: Array<{ locale: string; keys?: number; readOnly?: boolean; revision?: number; updatedAt?: string; updatedBy?: string }> }> {
    return this.json('GET', '/localization', undefined, signal);
  }
  /** `GET /localization/{locale}` (R): the stored texts of one locale (`system` and `default` always answer). */
  getLocale(locale: string, signal?: AbortSignal): Promise<LocaleDetail> {
    return this.json('GET', `/localization/${enc(locale)}`, undefined, signal);
  }
  /**
   * `GET /localization/system?locale=` (R): the system texts as the lookup of `locale` uses them (the English texts with
   * the shipped translations of the locale's fallback chain over them).
   */
  getSystemTexts(locale: string, signal?: AbortSignal): Promise<LocaleDetail> {
    return this.json('GET', `/localization/system${query({ locale })}`, undefined, signal);
  }
  /** `PATCH /localization/{locale}` (W): `remove`, then `set`; revision 0 creates the row; a stale revision gives 409. */
  patchLocale(locale: string, body: LocalePatch): Promise<LocaleDetail> {
    return this.json('PATCH', `/localization/${enc(locale)}`, body);
  }
  /** `DELETE /localization/{locale}?revision=` (W); 400 for `system` and `default`. */
  deleteLocale(locale: string, revision: number): Promise<void> {
    return this.json('DELETE', `/localization/${enc(locale)}${query({ revision: String(revision) })}`);
  }
  /** `POST /themes` (W): 409 on a duplicate name. */
  createTheme(body: NewTheme): Promise<ThemeDetail> { return this.json('POST', '/themes', body); }
  /** `PUT /themes/{id}` (W): a stale `revision` gives 409 (`isStaleRevision`). */
  updateTheme(id: string, body: ThemeChange): Promise<ThemeDetail> { return this.json('PUT', `/themes/${enc(id)}`, body); }
  /** `DELETE /themes/{id}?revision=&force=` (W): 409 `IN_USE` (the error's `body.usedBy`) while views use it. */
  deleteTheme(id: string, revision: number, force = false): Promise<void> {
    return this.json('DELETE', `/themes/${enc(id)}${query({ revision: String(revision), force: force ? 'true' : undefined })}`);
  }
  /** `GET /themes/by-name/{name}` (R) as the full object (the editor's read). */
  getThemeByName(name: string, signal?: AbortSignal): Promise<ThemeDetail> {
    return this.json('GET', `/themes/by-name/${enc(name)}`, undefined, signal);
  }
  /** `GET /themes/{id}` (R) as the full object. */
  getTheme(id: string, signal?: AbortSignal): Promise<ThemeDetail> {
    return this.json('GET', `/themes/${enc(id)}`, undefined, signal);
  }
  /** `GET /states?q=` (R): summaries with `ruleCount`. */
  async listStates(filter: { q?: string } = {}, signal?: AbortSignal): Promise<StateSummary[]> {
    const body = await this.json<unknown>('GET', `/states${query(filter)}`, undefined, signal);
    const items = Array.isArray(body) ? body : typeof body === 'object' && body !== null && Array.isArray((body as { items?: unknown }).items)
      ? (body as { items: unknown[] }).items : [];
    return items.filter((x): x is StateSummary => typeof x === 'object' && x !== null && typeof (x as StateSummary).name === 'string');
  }
  /** `GET /states/by-name/{name}` (R): the full definition. */
  getStateByName(name: string, signal?: AbortSignal): Promise<StateDetail> {
    return this.json('GET', `/states/by-name/${enc(name)}`, undefined, signal);
  }
  /** `GET /states/{id}` (R): the full definition. */
  getState(id: string, signal?: AbortSignal): Promise<StateDetail> {
    return this.json('GET', `/states/${enc(id)}`, undefined, signal);
  }
  /** `POST /states` (W): 409 on a duplicate name. */
  createState(body: NewState): Promise<StateDetail> { return this.json('POST', '/states', body); }
  /** `PUT /states/{id}` (W): a stale `revision` gives 409 (`isStaleRevision`). */
  updateState(id: string, body: StateChange): Promise<StateDetail> { return this.json('PUT', `/states/${enc(id)}`, body); }
  /** `DELETE /states/{id}?revision=&force=` (W): 409 `IN_USE` while views use it; `force` deletes anyway. */
  deleteState(id: string, revision: number, force = false): Promise<void> {
    return this.json('DELETE', `/states/${enc(id)}${query({ revision: String(revision), force: force ? 'true' : undefined })}`);
  }
  /** `GET /themes?q=` (R): summaries without tokens. */
  async listThemes(filter: { q?: string } = {}, signal?: AbortSignal): Promise<ThemeSummary[]> {
    const body = await this.json<unknown>('GET', `/themes${query(filter)}`, undefined, signal);
    const items = Array.isArray(body) ? body : typeof body === 'object' && body !== null && Array.isArray((body as { items?: unknown }).items)
      ? (body as { items: unknown[] }).items : [];
    return items.filter((x): x is ThemeSummary => typeof x === 'object' && x !== null && typeof (x as ThemeSummary).name === 'string');
  }
  /** `GET /themes/by-name/{name}` (R): the full theme (404 when there is none). */
  themeByName(name: string, signal?: AbortSignal): Promise<ThemeRef & Partial<ThemeSummary>> {
    return this.json('GET', `/themes/by-name/${enc(name)}`, undefined, signal);
  }
  /** `GET /themes/{id}` (R): the full theme. */
  themeById(id: string, signal?: AbortSignal): Promise<ThemeRef & Partial<ThemeSummary>> {
    return this.json('GET', `/themes/${enc(id)}`, undefined, signal);
  }
  /** `GET /themes/default` (R): the realm's default theme in the short form; undefined for 204 (none). */
  defaultTheme(signal?: AbortSignal): Promise<ThemeRef | undefined> {
    return this.json('GET', '/themes/default', undefined, signal);
  }
  /** `GET /states?full=true` (R) with the ETag of the last answer (304: unchanged). */
  stateDefinitions(etag?: string, signal?: AbortSignal): Promise<{ status: number; body?: unknown; etag?: string }> {
    return this.conditional('/states?full=true', etag, signal);
  }

  // Dependencies, usage, export and import (docs/packaging.md, docs/api.md "Dependencies and usage", "Export and import")
  /** `GET /dependencies?kind=&ref=&deep=` (R): the outgoing references of a view, menu, widget or state definition. */
  dependencies(kind: string, ref: string, deep = false, signal?: AbortSignal): Promise<DependencyAnswer> {
    return this.json('GET', `/dependencies${query({ kind, ref, deep: deep ? 'true' : undefined })}`, undefined, signal);
  }
  /** `GET /usage?kind=&ref=` (R): the objects of the realm that reference the target directly. */
  usage(kind: string, ref: string, signal?: AbortSignal): Promise<UsageAnswer> {
    return this.json('GET', `/usage${query({ kind, ref })}`, undefined, signal);
  }
  /** `POST /export/plan` (W): what an export would pack, without building the bundle. */
  exportPlan(body: ExportRequest, signal?: AbortSignal): Promise<ExportPlan> {
    return this.json('POST', '/export/plan', body, signal);
  }
  /**
   * `POST /export` (W): the bundle as a `Blob` (`application/zip`; never parsed here) and its file name from
   * `Content-Disposition` (else `<name>.vsbundle.zip`).
   */
  async exportBundle(body: ExportRequest, signal?: AbortSignal): Promise<{ blob: Blob; fileName: string }> {
    const response = await this.send('POST', `${this.apiBase}/export`, {
      body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Accept: 'application/zip' }, signal,
    });
    let blob: Blob;
    try {
      blob = await response.blob();
    } catch (e) {
      if (signal?.aborted || isAbortError(e)) throw abortError();
      throw networkError(e);
    }
    this.alive();
    const fallback = `${body.name || 'view-studio-bundle'}.vsbundle.zip`;
    return { blob, fileName: attachmentName(response.headers.get('Content-Disposition')) ?? fallback };
  }
  /** `POST /import/plan?mode=&publish=&asset=` (W): the plan of importing the raw bundle (nothing is written). */
  importPlan(bundle: Blob, options: ImportOptions = {}, signal?: AbortSignal): Promise<ImportPlan> {
    return this.rawZip(`/import/plan${importQuery(options)}`, bundle, signal);
  }
  /**
   * `POST /import?mode=&publish=&asset=` (W; widgets and libraries need A): writes in one transaction. A refused
   * import (400, 403, 409) is an `ApiError` whose `body` also carries the plan's `items` and `problems`.
   */
  importBundle(bundle: Blob, options: ImportOptions = {}, signal?: AbortSignal): Promise<ImportPlan> {
    return this.rawZip(`/import${importQuery(options)}`, bundle, signal);
  }
  private async rawZip<T>(path: string, bundle: Blob, signal?: AbortSignal): Promise<T> {
    const response = await this.send('POST', `${this.apiBase}${path}`, { body: bundle, headers: { 'Content-Type': 'application/zip' }, signal });
    const text = await response.text();
    this.alive();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  // Platform: assets (the asset references of export and import)
  /**
   * An asset query body for this client's realm: with a target realm the query names it (`realm: {name}`;
   * OpenRemote 1.36.0 `AssetStorageService.authorizeAssetQuery` lets a super user query any active realm that way,
   * and without it a super user's query is not limited to one realm).
   */
  assetQueryBody(body: Record<string, unknown>): Record<string, unknown> {
    const target = this.targetRealm;
    return target === undefined ? body : { ...body, realm: { name: target } };
  }
  /** The assets of `ids` the caller may read (`POST /api/{realm}/asset/query` with `ids`, no attributes). */
  async assetsByIds(ids: readonly string[], signal?: AbortSignal): Promise<AssetInfo[]> {
    if (ids.length === 0) return [];
    return assetRows((await this.request('POST', this.platformUrl('/asset/query'),
      { body: this.assetQueryBody({ ids: [...ids], select: { attributes: [] } }), signal })).body);
  }
  /** Assets of the realm whose name contains `text` (at most `limit`), for the asset pickers. */
  async findAssets(text: string, limit = 20, signal?: AbortSignal): Promise<AssetInfo[]> {
    const body: Record<string, unknown> = { select: { attributes: [] }, limit };
    if (text.trim()) body['names'] = [{ predicateType: 'string', match: 'CONTAINS', value: text.trim(), caseSensitive: false }];
    return assetRows((await this.request('POST', this.platformUrl('/asset/query'), { body: this.assetQueryBody(body), signal })).body);
  }

  // Platform: roles (docs/navigation.md, "Menus", verified on 1.36.0)
  /**
   * The client roles of the realm (`GET /api/{sign-in realm}/user/{realm}/openremote/roles`: the realm to list is a
   * path parameter of its own, which the platform checks with `throwIfCannotAdminRealm`); needs user administration
   * rights, so ordinary editors get 403.
   */
  async realmClientRoles(signal?: AbortSignal): Promise<RoleInfo[]> {
    const body = (await this.request('GET', this.platformUrl(`/user/${enc(this.realm)}/openremote/roles`), { signal })).body;
    return Array.isArray(body) ? body.filter((x): x is RoleInfo => typeof x === 'object' && x !== null && typeof (x as RoleInfo).name === 'string') : [];
  }
  /**
   * The caller's own client roles of `openremote` (`GET /api/{sign-in realm}/user/userRoles/openremote`, names): the
   * roles of the sign-in, also while working on a target realm.
   */
  async ownClientRoles(signal?: AbortSignal): Promise<string[]> {
    const body = (await this.request('GET', this.platformUrl('/user/userRoles/openremote'), { signal })).body;
    return Array.isArray(body) ? body.filter((x): x is string => typeof x === 'string') : [];
  }
}

/** The view calls of the client (the views page and the builder take this subset, so tests can pass a fake). */
export type ViewsApi = Pick<ApiClient, 'listViews' | 'getView' | 'createView' | 'updateView' | 'publishView' | 'cloneView'
  | 'deleteView' | 'listWidgets' | 'getWidget'>;

/** The calls of the menus list and the menu editor (tests pass a fake). */
export type MenusApi = Pick<ApiClient, 'listMenus' | 'getMenu' | 'createMenu' | 'updateMenu' | 'deleteMenu' | 'previewMenu'
  | 'listViews' | 'getView' | 'realmClientRoles' | 'ownClientRoles' | 'menuByName' | 'previewUnsavedMenu' | 'usage'>;

/**
 * The calls of the localization, theme and state editors and of the builder's text keys (docs/presentation.md; tests
 * pass a fake).
 */
export type PresentationApi = Pick<ApiClient, 'listLocalizations' | 'getLocale' | 'getSystemTexts' | 'patchLocale' | 'deleteLocale'
  | 'listThemes' | 'getTheme' | 'getThemeByName' | 'createTheme' | 'updateTheme' | 'deleteTheme'
  | 'listStates' | 'getState' | 'getStateByName' | 'createState' | 'updateState' | 'deleteState' | 'listViews'>;

/** The calls of the export and import dialogs and of "Where used" (tests pass a fake). */
export type PackagingApi = Pick<ApiClient, 'exportPlan' | 'exportBundle' | 'importPlan' | 'importBundle' | 'usage' | 'dependencies'
  | 'listViews' | 'listMenus' | 'assetsByIds' | 'findAssets'>;

/** The call of the "Where used" panel. */
export type UsageApi = Pick<ApiClient, 'usage'>;

/** A 409 `IN_USE` answer of a delete (docs/api.md "Delete protection"): the users (at most 50) and their number. */
export interface InUse {
  count: number;
  users: UsageUser[];
}

/**
 * The users of a 409 `IN_USE` answer, or undefined for any other error. `usedBy` entries are read as far as they are
 * well formed; without them the detail paths (the users' names) stand in.
 */
export function inUseOf(e: unknown): InUse | undefined {
  if (!(e instanceof ApiError) || e.status !== 409 || e.error !== 'IN_USE') return undefined;
  const list = e.body?.['usedBy'];
  let users: UsageUser[] = [];
  if (Array.isArray(list)) {
    users = list.filter((u): u is Record<string, unknown> => typeof u === 'object' && u !== null && typeof (u as { name?: unknown }).name === 'string')
      .map((u) => {
        const out: UsageUser = { kind: typeof u['kind'] === 'string' ? u['kind'] : 'view', name: u['name'] as string };
        for (const k of ['id', 'displayName', 'viewType', 'status', 'role'] as const) if (typeof u[k] === 'string' && u[k]) out[k] = u[k] as string;
        if (u['builtin'] === true) out.builtin = true;
        if (Array.isArray(u['paths'])) out.paths = u['paths'].filter((p): p is string => typeof p === 'string');
        return out;
      });
  }
  if (users.length === 0) users = [...new Set(e.details.map((d) => d.path).filter(Boolean))].map((name) => ({ kind: '', name }));
  const count = typeof e.body?.['count'] === 'number' ? e.body['count'] as number : users.length;
  return { count: Math.max(count, users.length), users };
}

/** The views that use a theme, from a 409 `IN_USE` answer of `DELETE /themes/{id}` (empty for any other error). */
export function themeUsersOf(e: unknown): ThemeUser[] {
  if (!(e instanceof ApiError) || e.error !== 'IN_USE') return [];
  const list = e.body?.['usedBy'];
  if (Array.isArray(list)) {
    return list.filter((u): u is ThemeUser => typeof u === 'object' && u !== null && typeof (u as ThemeUser).name === 'string')
      .map((u) => ({ id: String(u.id ?? ''), name: u.name, displayName: typeof u.displayName === 'string' && u.displayName ? u.displayName : u.name }));
  }
  return e.details.filter((d) => d.path).map((d) => ({ id: '', name: d.path, displayName: d.path }));
}
