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

import { describe, expect, it, vi } from 'vitest';
import {
  SessionError, createSession, MIN_TOKEN_VALIDITY_MS, TokenManager, base64UrlEncode, buildAuthorizeUrl, buildLogoutUrl, createChallenge, createState,
  createVerifier, decodeJwtPayload, parseCallback, resolveRealm, rolesFromClaims, stripCallbackParams,
} from '../src/core/session.js';
import type { TokenResponse } from '../src/core/api.js';

describe('PKCE helpers', () => {
  it('encodes base64url without padding', () => {
    expect(base64UrlEncode(new Uint8Array([251, 255, 191]))).toBe('-_-_');
    expect(base64UrlEncode(new Uint8Array([1]))).toBe('AQ');
  });

  it('creates a 64 character verifier of unreserved characters from 48 random bytes', () => {
    const fill = vi.fn((b: Uint8Array<ArrayBuffer>) => b.fill(7));
    const v = createVerifier(fill);
    expect(fill).toHaveBeenCalledOnce();
    expect(fill.mock.calls[0]?.[0].length).toBe(48);
    expect(v).toMatch(/^[A-Za-z0-9_-]{64}$/);
    expect(createVerifier()).not.toBe(createVerifier());
  });

  it('computes the S256 challenge of RFC 7636 appendix B', async () => {
    expect(await createChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  it('creates distinct states', () => {
    expect(createState()).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(createState()).not.toBe(createState());
  });
});

describe('URLs', () => {
  it('builds the authorize URL', () => {
    const url = new URL(buildAuthorizeUrl({
      origin: 'https://or.example', realm: 'tenant a', redirectUri: 'https://or.example/view-studio/', state: 's1', challenge: 'c1', prompt: 'none',
    }));
    expect(url.origin + url.pathname).toBe('https://or.example/auth/realms/tenant%20a/protocol/openid-connect/auth');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'openremote', redirect_uri: 'https://or.example/view-studio/', response_type: 'code', response_mode: 'query',
      scope: 'openid', state: 's1', code_challenge: 'c1', code_challenge_method: 'S256', prompt: 'none',
    });
  });

  it('builds the logout URL with the id token hint', () => {
    const url = new URL(buildLogoutUrl('https://or.example', 'master', 'https://or.example/view-studio/', 'idt'));
    expect(url.pathname).toBe('/auth/realms/master/protocol/openid-connect/logout');
    expect(url.searchParams.get('id_token_hint')).toBe('idt');
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe('https://or.example/view-studio/');
  });

  it('parses and strips the callback parameters', () => {
    const cb = 'https://h/view-studio/?realm=x&state=s&session_state=z&code=abc&iss=i#/widgets';
    expect(parseCallback(cb)).toEqual({ state: 's', code: 'abc' });
    expect(parseCallback('https://h/?state=s&error=login_required&error_description=d')).toEqual({ state: 's', error: 'login_required', errorDescription: 'd' });
    expect(parseCallback('https://h/?code=abc')).toBeUndefined();
    expect(stripCallbackParams(cb)).toBe('https://h/view-studio/?realm=x#/widgets');
  });

  it('resolves the realm from the URL, then the Manager, then master', () => {
    expect(resolveRealm('?realm=tenant-a', 'other')).toBe('tenant-a');
    expect(resolveRealm('?realm=bad/realm', 'other')).toBe('other');
    expect(resolveRealm('', undefined)).toBe('master');
  });
});

describe('claims', () => {
  const jwt = (claims: unknown): string => `h.${base64UrlEncode(new TextEncoder().encode(JSON.stringify(claims)))}.sig`;

  it('decodes the payload (UTF-8 safe) and reads client roles', () => {
    const claims = decodeJwtPayload(jwt({ preferred_username: 'Çağla', resource_access: { openremote: { roles: ['read:insights', 'write:admin', 3] } } }));
    expect(claims?.['preferred_username']).toBe('Çağla');
    expect(rolesFromClaims(claims)).toEqual(['read:insights', 'write:admin']);
    expect(decodeJwtPayload('garbage')).toBeUndefined();
    expect(rolesFromClaims(undefined)).toEqual([]);
  });
});

describe('TokenManager', () => {
  const token = (id: string, expiresIn = 300, refresh = true): TokenResponse => ({
    access_token: id, expires_in: expiresIn, ...(refresh ? { refresh_token: `r-${id}`, refresh_expires_in: 1800 } : {}),
  });

  it('returns the cached token while it is valid for at least 20 s', async () => {
    let now = 1_000_000;
    const refresh = vi.fn(() => Promise.resolve(token('t2')));
    const tm = new TokenManager({ refresh, reauthenticate: () => Promise.reject(new Error('no')), now: () => now });
    tm.set(token('t1', 60));
    expect(await tm.getToken()).toBe('t1');
    now += 60_000 - MIN_TOKEN_VALIDITY_MS - 1;
    expect(await tm.getToken()).toBe('t1');
    now += 2;
    expect(tm.isFresh()).toBe(false);
    expect(await tm.getToken()).toBe('t2');
    expect(refresh).toHaveBeenCalledWith('r-t1');
  });

  it('shares one renewal between concurrent callers', async () => {
    let now = 0;
    let resolveRefresh: (t: TokenResponse) => void = () => undefined;
    const refresh = vi.fn(() => new Promise<TokenResponse>((r) => { resolveRefresh = r; }));
    const tm = new TokenManager({ refresh, reauthenticate: () => Promise.reject(new Error('no')), now: () => now });
    tm.set(token('t1', 10));
    now = 1;
    const a = tm.getToken();
    const b = tm.getToken();
    resolveRefresh(token('t2'));
    expect(await Promise.all([a, b])).toEqual(['t2', 't2']);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('falls back to reauthentication when the refresh fails or the refresh token expired', async () => {
    let now = 0;
    const reauthenticate = vi.fn(() => Promise.resolve(token('t3')));
    const tm = new TokenManager({ refresh: () => Promise.reject(new Error('expired')), reauthenticate, now: () => now });
    tm.set(token('t1', 10));
    now = 1;
    expect(await tm.getToken()).toBe('t3');
    tm.set(token('t4', 10));
    now += 3_600_000; // refresh token (1800 s) expired too
    expect(tm.canRefresh()).toBe(false);
    expect(await tm.getToken()).toBe('t3');
    expect(reauthenticate).toHaveBeenCalledTimes(2);
  });
});

describe('createSession', () => {
  function fakeWindow(href: string, pending?: object): { win: Window; assigned: string[]; replaced: string[]; store: Map<string, string> } {
    const url = new URL(href);
    const store = new Map<string, string>();
    if (pending) store.set('view-studio.pkce', JSON.stringify(pending));
    const assigned: string[] = [];
    const replaced: string[] = [];
    const win = {
      location: { origin: url.origin, href: url.href, search: url.search, pathname: url.pathname, assign: (u: string) => assigned.push(u), reload: () => undefined },
      sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
      history: { state: null, replaceState: (_s: unknown, _t: string, u: string) => replaced.push(u) },
      navigator: { language: 'en' },
      fetch: () => Promise.reject(new Error('use options.fetch')),
    };
    // Boundary: a minimal stand-in for the parts of Window the session uses.
    return { win: win as unknown as Window, assigned, replaced, store };
  }

  const jwt = (claims: unknown): string => `h.${base64UrlEncode(new TextEncoder().encode(JSON.stringify(claims)))}.sig`;

  it('exchanges the code in the realm of the pending login and restores the return URL', async () => {
    const { win, replaced, store } = fakeWindow('https://h/view-studio/?state=s1&code=c1&session_state=x', {
      state: 's1', verifier: 'v1', realm: 'tenant-a', redirectUri: 'https://h/view-studio/', returnUrl: 'https://h/view-studio/?realm=tenant-a#/widgets',
    });
    const requests: Array<[string, string]> = [];
    const fetchImpl = vi.fn<typeof fetch>((input, init) => {
      const u = String(input);
      requests.push([u, typeof init?.body === 'string' ? init.body : '']);
      if (u.endsWith('/token')) {
        return Promise.resolve(new Response(JSON.stringify({ access_token: jwt({ preferred_username: 'ana', resource_access: { openremote: { roles: ['write:admin'] } } }), expires_in: 300, refresh_token: 'r' })));
      }
      return Promise.resolve(new Response(JSON.stringify({ permissions: { readInsights: true, writeInsights: true, writeWidgets: true }, limits: {} })));
    });
    const session = await createSession({ mode: 'standalone', appBaseUrl: 'https://h/view-studio/', win, fetch: fetchImpl });
    expect(session.realm).toBe('tenant-a');
    expect(session.username).toBe('ana');
    expect(session.can.writeWidgets).toBe(true);
    expect(requests[0]?.[0]).toBe('https://h/auth/realms/tenant-a/protocol/openid-connect/token');
    expect(new URLSearchParams(requests[0]?.[1]).get('code_verifier')).toBe('v1');
    expect(requests[1]?.[0]).toBe('https://h/api/tenant-a/view-studio/info');
    expect(replaced).toEqual(['https://h/view-studio/?realm=tenant-a#/widgets']);
    expect(store.size).toBe(0);
    // Only master with the realm role admin is the super user (the Manager's realm picker).
    expect(session.superUser).toBe(false);
    expect(session.signal).toBeUndefined();
  });

  it('marks the super user of master (realm role admin)', async () => {
    const { win } = fakeWindow('https://h/view-studio/?state=s1&code=c1', {
      state: 's1', verifier: 'v1', realm: 'master', redirectUri: 'https://h/view-studio/', returnUrl: 'https://h/view-studio/',
    });
    const fetchImpl = vi.fn<typeof fetch>((input) => Promise.resolve(String(input).endsWith('/token')
      ? new Response(JSON.stringify({ access_token: jwt({ preferred_username: 'admin', realm_access: { roles: ['admin'] } }), expires_in: 300 }))
      : new Response(JSON.stringify({ permissions: { readInsights: true, writeInsights: true, writeWidgets: true }, limits: {} }))));
    const session = await createSession({ mode: 'standalone', appBaseUrl: 'https://h/view-studio/', win, fetch: fetchImpl });
    expect(session.realm).toBe('master');
    expect(session.superUser).toBe(true);
  });

  it('turns a 403 from /info into a SessionError with the status', async () => {
    const { win } = fakeWindow('https://h/view-studio/?state=s1&code=c1', {
      state: 's1', verifier: 'v1', realm: 'master', redirectUri: 'https://h/view-studio/', returnUrl: 'https://h/view-studio/',
    });
    const fetchImpl = vi.fn<typeof fetch>((input) => Promise.resolve(String(input).endsWith('/token')
      ? new Response(JSON.stringify({ access_token: jwt({}), expires_in: 300 }))
      : new Response('', { status: 403 })));
    const error = await createSession({ mode: 'standalone', appBaseUrl: 'https://h/view-studio/', win, fetch: fetchImpl }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SessionError);
    expect((error as SessionError).status).toBe(403);
  });

  it('redirects to Keycloak with PKCE when there is no callback (stand-alone)', async () => {
    const { win, assigned, store } = fakeWindow('https://h/view-studio/?realm=plant#/widgets');
    void createSession({ mode: 'standalone', appBaseUrl: 'https://h/view-studio/', win, fetch: vi.fn<typeof fetch>() });
    await vi.waitFor(() => expect(assigned).toHaveLength(1));
    const target = new URL(assigned[0] as string);
    expect(target.pathname).toBe('/auth/realms/plant/protocol/openid-connect/auth');
    expect(target.searchParams.get('code_challenge_method')).toBe('S256');
    const saved = JSON.parse(store.get('view-studio.pkce') as string) as { state: string; realm: string; returnUrl: string };
    expect(saved.state).toBe(target.searchParams.get('state'));
    expect(saved.realm).toBe('plant');
    expect(saved.returnUrl).toBe('https://h/view-studio/?realm=plant#/widgets');
  });
});
