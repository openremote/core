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
 * Session and login (docs/architecture.md, "Sessions and tokens"): OpenID Connect authorization code flow with PKCE (S256) against
 * `${origin}/auth/realms/${realm}` and the public client `openremote`.
 *
 * - Tokens live in memory only. `state` and the PKCE verifier are kept in `sessionStorage` for the duration of the
 *   redirect and removed when the code is exchanged.
 * - The page URL (with its hash route) is restored after the redirect.
 * - In the Manager shell the login is tried silently first (hidden frame, `prompt=none`) and falls back to the
 *   redirect.
 */
import { versioned } from '../build-id.js';
import { abortError, ApiClient, ApiError, isAbortError, requestToken, type TokenResponse } from './api.js';
import { DEFAULT_LIMITS, type InfoLimits } from './types.js';

export const CLIENT_ID = 'openremote';
/** `getToken()` always returns a token that is valid for at least this long. */
export const MIN_TOKEN_VALIDITY_MS = 20_000;

export interface Session {
  /**
   * The realm the session works on: every list, editor, cache, `localStorage` key, `ctx.realm` and Run link of the
   * session is this realm's. For a super user that is the realm the Manager displays (`signInRealm` then names
   * the realm of the sign-in).
   */
  realm: string;
  /**
   * The realm of the sign-in when it is not `realm` (a super user of `master` working on another realm). Every
   * request then goes to the API path of this realm (the platform verifies the token against the path realm) and
   * names `realm` as the target (`?targetRealm=` for View Studio, the platform's own way for its endpoints; docs/api.md
   * Conventions). Absent: the session works on the realm it signed in to.
   */
  signInRealm?: string;
  /** `${origin}/api/${sign-in realm}/view-studio`: the base the browser calls (also for a target realm). */
  apiBase: string;
  /** `${origin}/api/${sign-in realm}`. */
  managerApiBase: string;
  getToken(): Promise<string>;
  username: string;
  roles: string[];
  can: { read: boolean; writeViews: boolean; writeWidgets: boolean };
  locale: string;
  logout(): void;
  /** Limits from `/info` (addition to the contract, used for client side checks). */
  limits: InfoLimits;
  /**
   * The platform's super user (signed in to `master` with the realm role `admin`, as `AuthContext.isSuperUser()`
   * decides). Only a super user has the Manager's realm picker; absent counts as false.
   */
  superUser?: boolean;
  /**
   * The session's lifetime inside the Manager. When it aborts (the studio stops working on this realm after a
   * realm switch), `getToken()` rejects with `ABORTED`, so no request of the realm is sent any more, and the clients
   * of `apiFor` abort their requests in flight. Absent: the session lives as long as the page.
   */
  signal?: AbortSignal;
}

// ---------------------------------------------------------------------------------------------------------------
// PKCE helpers

export type RandomFill = (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>;
const cryptoRandom: RandomFill = (bytes) => crypto.getRandomValues(bytes);

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** RFC 7636 code verifier: 48 random bytes, 64 characters of the unreserved set. */
export function createVerifier(random: RandomFill = cryptoRandom): string {
  return base64UrlEncode(random(new Uint8Array(48)));
}

/** S256 challenge: BASE64URL(SHA-256(ASCII(verifier))). */
export async function createChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64UrlEncode(new Uint8Array(digest));
}

export function createState(random: RandomFill = cryptoRandom): string {
  return base64UrlEncode(random(new Uint8Array(16)));
}

export function oidcBase(origin: string, realm: string): string {
  return `${origin}/auth/realms/${encodeURIComponent(realm)}/protocol/openid-connect`;
}

export interface AuthorizeParams {
  origin: string;
  realm: string;
  redirectUri: string;
  state: string;
  challenge: string;
  prompt?: 'none' | 'login';
  clientId?: string;
}

export function buildAuthorizeUrl(p: AuthorizeParams): string {
  const params = new URLSearchParams({
    client_id: p.clientId ?? CLIENT_ID,
    redirect_uri: p.redirectUri,
    response_type: 'code',
    response_mode: 'query',
    scope: 'openid',
    state: p.state,
    code_challenge: p.challenge,
    code_challenge_method: 'S256',
  });
  if (p.prompt) params.set('prompt', p.prompt);
  return `${oidcBase(p.origin, p.realm)}/auth?${params.toString()}`;
}

export function buildLogoutUrl(origin: string, realm: string, redirectUri: string, idToken?: string): string {
  const params = new URLSearchParams({ client_id: CLIENT_ID, post_logout_redirect_uri: redirectUri });
  if (idToken) params.set('id_token_hint', idToken);
  return `${oidcBase(origin, realm)}/logout?${params.toString()}`;
}

export interface CallbackParams {
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
}

/** The authorization response in a URL's query, or undefined if the URL carries none. */
export function parseCallback(url: string): CallbackParams | undefined {
  const q = new URL(url).searchParams;
  const state = q.get('state') ?? undefined;
  const code = q.get('code') ?? undefined;
  const error = q.get('error') ?? undefined;
  if (!state || (!code && !error)) return undefined;
  const out: CallbackParams = { state };
  if (code) out.code = code;
  if (error) out.error = error;
  const description = q.get('error_description');
  if (description) out.errorDescription = description;
  return out;
}

/** URL without the authorization response parameters (`code`, `state`, `session_state`, `iss`, `error*`). */
export function stripCallbackParams(url: string): string {
  const u = new URL(url);
  for (const k of ['code', 'state', 'session_state', 'iss', 'error', 'error_description', 'error_uri']) u.searchParams.delete(k);
  return u.href;
}

/** Claims of a JWT, decoded without verification (only used to show the user name and roles). */
export function decodeJwtPayload(token: string): Record<string, unknown> | undefined {
  const part = token.split('.')[1];
  if (!part) return undefined;
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const json = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    return typeof json === 'object' && json !== null && !Array.isArray(json) ? json as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

export function rolesFromClaims(claims: Record<string, unknown> | undefined, clientId = CLIENT_ID): string[] {
  const access = claims?.['resource_access'];
  if (typeof access !== 'object' || access === null) return [];
  const client = (access as Record<string, unknown>)[clientId];
  if (typeof client !== 'object' || client === null) return [];
  const roles = (client as Record<string, unknown>)['roles'];
  return Array.isArray(roles) ? roles.filter((r): r is string => typeof r === 'string') : [];
}

/**
 * The platform's super user check on the token's claims (`AuthContext.isSuperUser()` of 1.36.0: authenticated realm
 * `master` and the realm role `admin`, read from `realm_access.roles`). Only used to decide whether the Manager's
 * realm picker can show another realm; the server decides every access itself.
 */
export function isSuperUserClaims(realm: string, claims: Record<string, unknown> | undefined): boolean {
  if (realm !== 'master') return false;
  const access = claims?.['realm_access'];
  if (typeof access !== 'object' || access === null) return false;
  const roles = (access as Record<string, unknown>)['roles'];
  return Array.isArray(roles) && roles.includes('admin');
}

/**
 * A view of `base` that ends with `signal` (Manager realm switch): the same user and realm, but `getToken()`
 * rejects with `ABORTED` once `signal` has aborted, and the API clients made from it (`apiFor`, the runtime backend)
 * abort their requests in flight. Caches keyed by the session object (the runtime backend) are therefore per view.
 */
export function scopedSession(base: Session, signal: AbortSignal): Session {
  return { ...base, signal, getToken: () => (signal.aborted ? Promise.reject(abortError()) : base.getToken()) };
}

export const REALM_PATTERN = /^[A-Za-z0-9._-]{1,255}$/;

/** The query parameter that names the target realm (docs/api.md Conventions; Java `RequestRealm.PARAMETER`). */
export const TARGET_REALM_PARAM = 'targetRealm';

/** The realm of the sign-in of a session: the realm of every API path it calls. */
export function signInRealmOf(session: Pick<Session, 'realm' | 'signInRealm'>): string {
  return session.signInRealm ?? session.realm;
}

/** The target realm of a session: its realm when that is not the sign-in realm, else undefined. */
export function targetRealmOf(session: Pick<Session, 'realm' | 'signInRealm'>): string | undefined {
  return session.signInRealm !== undefined && session.signInRealm !== session.realm ? session.realm : undefined;
}

/** `?targetRealm=` of a URL's query, when it is a realm name (else undefined). */
export function resolveTargetRealm(search: string): string | undefined {
  const value = new URLSearchParams(search).get(TARGET_REALM_PARAM);
  return value && REALM_PATTERN.test(value) ? value : undefined;
}

/**
 * A view of `base` that works on `realm`: the same sign-in and token, `realm` = the target realm,
 * `signInRealm` = the sign-in realm. `can` and `limits` are the sign-in realm's until `openTargetRealm` has read them
 * from the server. For `realm` = the sign-in realm it is `base` itself.
 */
export function targetSession(base: Session, realm: string): Session {
  const signIn = signInRealmOf(base);
  if (realm === signIn) {
    if (base.realm === signIn) return base;
    const own: Session = { ...base, realm: signIn };
    delete own.signInRealm;
    return own;
  }
  if (!REALM_PATTERN.test(realm)) throw new ApiError(0, 'VALIDATION_FAILED', `"${realm}" is not a realm name.`);
  return { ...base, realm, signInRealm: signIn };
}

/** The server does not work on the target realm (it refused it, or does not know the parameter). */
export class TargetRealmError extends Error {
  constructor(readonly realm: string, readonly signInRealm: string, readonly status: number, readonly reason: unknown) {
    super(`Realm "${realm}" cannot be opened with the sign-in of realm "${signInRealm}".`);
    this.name = 'TargetRealmError';
  }
}

/**
 * The session of `base` on the target realm `realm`, checked with the server: `GET /info?targetRealm=` must
 * answer for exactly that realm; its permissions and limits become the session's. A refusal (403: not a super user,
 * or the realm is unknown or disabled; 401), and a server that answers for another realm (an older View Studio
 * extension that ignores the parameter) throw `TargetRealmError`; nothing is then read or written on any realm.
 * `ABORTED` passes through.
 */
export async function openTargetRealm(base: Session, realm: string): Promise<Session> {
  const session = targetSession(base, realm);
  if (targetRealmOf(session) === undefined) return session;
  let info;
  try {
    info = await apiFor(session).info();
  } catch (e) {
    if (isAbortError(e)) throw e;
    throw new TargetRealmError(realm, signInRealmOf(base), e instanceof ApiError ? e.status : 0, e);
  }
  if (info.realm !== realm) throw new TargetRealmError(realm, signInRealmOf(base), 0, undefined);
  return { ...session, can: { ...info.permissions }, limits: { ...DEFAULT_LIMITS, ...info.limits } };
}

/** `?realm=` of the URL, else the Manager's realm, else `master`. */
export function resolveRealm(search: string, managerRealm?: string): string {
  const fromUrl = new URLSearchParams(search).get('realm');
  if (fromUrl && REALM_PATTERN.test(fromUrl)) return fromUrl;
  if (managerRealm && REALM_PATTERN.test(managerRealm)) return managerRealm;
  return 'master';
}

// ---------------------------------------------------------------------------------------------------------------
// Token lifetime

export interface TokenManagerOptions {
  /** Exchanges a refresh token. */
  refresh: (refreshToken: string) => Promise<TokenResponse>;
  /** Obtains fresh tokens without a refresh token (silent login, else redirect; may never resolve). */
  reauthenticate: () => Promise<TokenResponse>;
  now?: () => number;
}

export class TokenManager {
  private access: string | undefined;
  private refreshToken: string | undefined;
  private idTokenValue: string | undefined;
  private accessExpiresAt = 0;
  private refreshExpiresAt = 0;
  private renewing: Promise<string> | undefined;
  private readonly now: () => number;

  constructor(private readonly options: TokenManagerOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  set(response: TokenResponse): void {
    const t = this.now();
    this.access = response.access_token;
    this.accessExpiresAt = t + response.expires_in * 1000;
    if (response.refresh_token) {
      this.refreshToken = response.refresh_token;
      // Keycloak sends refresh_expires_in; 0 means an offline token without expiry.
      const r = response.refresh_expires_in;
      this.refreshExpiresAt = r === undefined || r === 0 ? Number.POSITIVE_INFINITY : t + r * 1000;
    }
    if (response.id_token) this.idTokenValue = response.id_token;
  }

  get idToken(): string | undefined { return this.idTokenValue; }
  get accessToken(): string | undefined { return this.access; }

  /** True if the access token is valid for at least `MIN_TOKEN_VALIDITY_MS`. */
  isFresh(): boolean {
    return this.access !== undefined && this.now() + MIN_TOKEN_VALIDITY_MS < this.accessExpiresAt;
  }

  canRefresh(): boolean {
    return this.refreshToken !== undefined && this.now() + MIN_TOKEN_VALIDITY_MS < this.refreshExpiresAt;
  }

  /** A token valid for at least 20 s; concurrent callers share one renewal. */
  getToken(): Promise<string> {
    if (this.isFresh()) return Promise.resolve(this.access as string);
    if (!this.renewing) {
      this.renewing = this.renew().finally(() => { this.renewing = undefined; });
    }
    return this.renewing;
  }

  private async renew(): Promise<string> {
    if (this.canRefresh()) {
      try {
        this.set(await this.options.refresh(this.refreshToken as string));
        return this.access as string;
      } catch {
        this.refreshToken = undefined;
      }
    }
    this.set(await this.options.reauthenticate());
    return this.access as string;
  }

  clear(): void {
    this.access = undefined;
    this.refreshToken = undefined;
    this.idTokenValue = undefined;
    this.accessExpiresAt = 0;
    this.refreshExpiresAt = 0;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Login flows

const PKCE_KEY = 'view-studio.pkce';

interface PendingLogin {
  state: string;
  verifier: string;
  realm: string;
  redirectUri: string;
  returnUrl: string;
}

export class SessionError extends Error {
  readonly status: number;
  /** The underlying error (an `ApiError` for HTTP failures). */
  readonly reason: unknown;
  readonly realm: string;
  private readonly doLogout: () => void;
  constructor(message: string, status: number, realm: string, cause: unknown, logout: () => void) {
    super(message);
    this.name = 'SessionError';
    this.status = status;
    this.reason = cause;
    this.realm = realm;
    this.doLogout = logout;
  }
  logout(): void { this.doLogout(); }
}

export interface SessionOptions {
  mode: 'standalone' | 'manager';
  /** Realm given by the Manager shell; the stand-alone shell reads `?realm=`. */
  realm?: string;
  /** URL of the folder that contains `silent-callback.html` (the deployed `view-studio/` folder). */
  appBaseUrl: string;
  win?: Window;
  fetch?: typeof fetch;
}

function readPending(storage: Storage): PendingLogin | undefined {
  try {
    const raw = storage.getItem(PKCE_KEY);
    if (!raw) return undefined;
    const v = JSON.parse(raw) as Partial<PendingLogin>;
    if (typeof v.state === 'string' && typeof v.verifier === 'string' && typeof v.realm === 'string'
      && typeof v.redirectUri === 'string' && typeof v.returnUrl === 'string') return v as PendingLogin;
  } catch { /* ignore */ }
  return undefined;
}

/** Same origin only: the restored URL must never leave the page's origin. */
function safeReturnUrl(url: string, origin: string, fallback: string): string {
  try {
    return new URL(url).origin === origin ? url : fallback;
  } catch {
    return fallback;
  }
}

/** Runs the authorization request in a hidden frame with `prompt=none`; resolves the callback parameters. */
function silentAuthorize(win: Window, url: string, timeoutMs = 10_000): Promise<CallbackParams> {
  return new Promise((resolve, reject) => {
    const doc = win.document;
    const frame = doc.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.setAttribute('tabindex', '-1');
    frame.title = 'View Studio sign-in';
    frame.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden';
    let timer = 0;
    const done = (): void => {
      win.removeEventListener('message', onMessage);
      win.clearTimeout(timer);
      frame.remove();
    };
    const onMessage = (event: MessageEvent): void => {
      if (event.origin !== win.location.origin || event.source !== frame.contentWindow) return;
      const data = event.data as unknown;
      if (typeof data !== 'object' || data === null || (data as Record<string, unknown>)['type'] !== 'view-studio:silent-callback') return;
      const href = (data as Record<string, unknown>)['url'];
      done();
      const params = typeof href === 'string' ? parseCallback(href) : undefined;
      if (params) resolve(params);
      else reject(new Error('silent sign-in returned no answer'));
    };
    win.addEventListener('message', onMessage);
    timer = win.setTimeout(() => { done(); reject(new Error('silent sign-in timed out')); }, timeoutMs);
    frame.src = url;
    doc.body.append(frame);
  });
}

export async function createSession(options: SessionOptions): Promise<Session> {
  const win = options.win ?? window;
  const origin = win.location.origin;
  const storage = win.sessionStorage;
  const fetchImpl = options.fetch ?? win.fetch.bind(win);
  // Returning from the login redirect? The callback URL has no `?realm=`; the pending login remembers it.
  const callback = parseCallback(win.location.href);
  const stored = readPending(storage);
  const pending = callback && stored && callback.state === stored.state ? stored : undefined;
  const realm = pending ? pending.realm
    : options.mode === 'manager' ? resolveRealm('', options.realm)
    : resolveRealm(win.location.search, options.realm);
  const tokenUrl = `${oidcBase(origin, realm)}/token`;
  const pageRedirectUri = `${origin}${win.location.pathname}`;
  const afterLogoutUri = options.mode === 'manager' ? pageRedirectUri : `${pageRedirectUri}?realm=${encodeURIComponent(realm)}`;
  // With `?v=<build id>` like every stable-named file (docs/architecture.md, "Manager integration"); Keycloak appends its parameters.
  const silentRedirectUri = versioned(new URL('silent-callback.html', options.appBaseUrl));

  const exchange = (code: string, verifier: string, redirectUri: string): Promise<TokenResponse> =>
    requestToken(tokenUrl, { grant_type: 'authorization_code', client_id: CLIENT_ID, code, redirect_uri: redirectUri, code_verifier: verifier }, fetchImpl);

  const redirectToLogin = async (): Promise<never> => {
    const verifier = createVerifier();
    const state = createState();
    const pending: PendingLogin = { state, verifier, realm, redirectUri: pageRedirectUri, returnUrl: win.location.href };
    storage.setItem(PKCE_KEY, JSON.stringify(pending));
    win.location.assign(buildAuthorizeUrl({ origin, realm, redirectUri: pageRedirectUri, state, challenge: await createChallenge(verifier) }));
    return new Promise<never>(() => { /* the page navigates away */ });
  };

  const silentLogin = async (): Promise<TokenResponse> => {
    const verifier = createVerifier();
    const state = createState();
    const url = buildAuthorizeUrl({ origin, realm, redirectUri: silentRedirectUri, state, challenge: await createChallenge(verifier), prompt: 'none' });
    const answer = await silentAuthorize(win, url);
    if (answer.state !== state || !answer.code) throw new Error(answer.error ?? 'silent sign-in failed');
    return exchange(answer.code, verifier, silentRedirectUri);
  };

  const reauthenticate = async (): Promise<TokenResponse> => {
    try {
      return await silentLogin();
    } catch {
      return redirectToLogin();
    }
  };

  const tokens = new TokenManager({
    refresh: (refreshToken) => requestToken(tokenUrl, { grant_type: 'refresh_token', client_id: CLIENT_ID, refresh_token: refreshToken }, fetchImpl),
    reauthenticate,
  });

  const logout = (): void => {
    const idToken = tokens.idToken;
    tokens.clear();
    win.location.assign(buildLogoutUrl(origin, realm, afterLogoutUri, idToken));
  };

  // 1. Returning from the login redirect?
  if (callback && pending) {
    storage.removeItem(PKCE_KEY);
    const restore = safeReturnUrl(pending.returnUrl, origin, stripCallbackParams(win.location.href));
    win.history.replaceState(win.history.state, '', restore);
    if (callback.error || !callback.code) {
      throw new SessionError(`Sign-in failed: ${callback.errorDescription ?? callback.error ?? 'no code'}`, 401, realm, undefined, logout);
    }
    tokens.set(await exchange(callback.code, pending.verifier, pending.redirectUri));
  } else if (options.mode === 'manager') {
    // 2. Inside the Manager: silent first, redirect as fallback.
    tokens.set(await reauthenticate());
  } else {
    // 3. Stand-alone: the redirect returns at once when Keycloak already has a session.
    tokens.set(await redirectToLogin());
  }

  const claims = decodeJwtPayload(tokens.accessToken ?? '');
  const api = new ApiClient({ origin, realm, getToken: () => tokens.getToken(), fetch: fetchImpl });
  let info;
  try {
    info = await api.info();
  } catch (e) {
    const status = e instanceof ApiError ? e.status : 0;
    throw new SessionError(e instanceof Error ? e.message : String(e), status, realm, e, logout);
  }
  return {
    realm,
    apiBase: api.apiBase,
    managerApiBase: `${origin}/api/${encodeURIComponent(realm)}`,
    getToken: () => tokens.getToken(),
    username: typeof claims?.['preferred_username'] === 'string' ? claims['preferred_username'] : '',
    roles: rolesFromClaims(claims),
    can: { ...info.permissions },
    locale: typeof claims?.['locale'] === 'string' ? claims['locale'] : (win.navigator.language || 'en'),
    logout,
    limits: { ...DEFAULT_LIMITS, ...info.limits },
    superUser: isSuperUserClaims(realm, claims),
  };
}

/** The API client for a session (the origin is the one of `apiBase`; it ends with the session's `signal`). */
export function apiFor(session: Pick<Session, 'apiBase' | 'realm' | 'signInRealm' | 'getToken' | 'signal'>): ApiClient {
  return new ApiClient({ origin: new URL(session.apiBase).origin, realm: session.realm, getToken: () => session.getToken(),
    ...(session.signInRealm !== undefined ? { signInRealm: session.signInRealm } : {}),
    ...(session.signal ? { signal: session.signal } : {}) });
}
