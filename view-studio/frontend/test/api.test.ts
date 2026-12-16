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
import { ApiClient, ApiError, apiErrorFromBody, describeError, requestToken } from '../src/core/api.js';

describe('apiErrorFromBody', () => {
  it('uses the extension body when it is well formed', () => {
    const e = apiErrorFromBody(400, JSON.stringify({
      error: 'VALIDATION_FAILED', message: 'Publish failed',
      details: [{ path: 'manifest.properties.x.baseType', message: 'unknown base type' }, { message: 'no path' }, 'junk'],
    }));
    expect(e.status).toBe(400);
    expect(e.error).toBe('VALIDATION_FAILED');
    expect(e.message).toBe('Publish failed');
    expect(e.details).toEqual([{ path: 'manifest.properties.x.baseType', message: 'unknown base type' }, { path: '', message: 'no path' }]);
  });

  it.each([
    [401, 'UNAUTHENTICATED'], [403, 'FORBIDDEN'], [404, 'NOT_FOUND'], [409, 'CONFLICT'], [413, 'TOO_LARGE'], [503, 'UNAVAILABLE'], [502, 'HTTP_502'],
  ])('maps status %i without a body to %s', (status, code) => {
    const e = apiErrorFromBody(status, '<html>proxy</html>');
    expect(e.error).toBe(code);
    expect(e.message.length).toBeGreaterThan(0);
    expect(e.details).toEqual([]);
  });

  it('recognises a stale revision conflict only by the revision path', () => {
    expect(apiErrorFromBody(409, JSON.stringify({ error: 'CONFLICT', message: 'stale', details: [{ path: 'revision', message: 'changed by bob' }] })).isStaleRevision).toBe(true);
    expect(apiErrorFromBody(409, JSON.stringify({ error: 'CONFLICT', message: 'in use', details: [{ path: 'usedBy', message: 'm1' }] })).isStaleRevision).toBe(false);
  });

  it('describes errors with their details', () => {
    expect(describeError(new ApiError(400, 'X', 'Bad', [{ path: 'name', message: 'taken' }, { path: '', message: 'other' }]))).toBe('Bad\nname: taken\nother');
    expect(describeError(new Error('plain'))).toBe('plain');
  });
});

function response(status: number, body = '', headers: Record<string, string> = {}): Response {
  return new Response(status === 204 || status === 304 ? null : body, { status, headers });
}

describe('ApiClient', () => {
  it('sends the bearer token to the own origin and parses JSON', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(response(200, '[{"id":"w1"}]')));
    const api = new ApiClient({ origin: 'https://h/', realm: 'tenant a', getToken: () => Promise.resolve('tok'), fetch: fetchImpl });
    expect(await api.listWidgets({ q: 'card', status: '' })).toEqual([{ id: 'w1' }]);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://h/api/tenant%20a/view-studio/widgets?q=card');
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer tok');
    expect(init.credentials).toBe('omit');
  });

  it('refuses to send the token to another origin', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const api = new ApiClient({ origin: 'https://h', realm: 'r', getToken: () => Promise.resolve('tok'), fetch: fetchImpl });
    const e = await api.fetchText('https://evil.example/lib.js').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).error).toBe('FORBIDDEN_URL');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('maps HTTP errors and network failures to ApiError', async () => {
    const api = new ApiClient({
      origin: 'https://h', realm: 'r', getToken: () => Promise.resolve('tok'),
      fetch: vi.fn<typeof fetch>()
        .mockResolvedValueOnce(response(404, '{"error":"NOT_FOUND","message":"Widget not found"}'))
        .mockRejectedValueOnce(new TypeError('Failed to fetch')),
    });
    const notFound = await api.getWidget('x').catch((e: unknown) => e) as ApiError;
    expect([notFound.status, notFound.error, notFound.message]).toEqual([404, 'NOT_FOUND', 'Widget not found']);
    const offline = await api.info().catch((e: unknown) => e) as ApiError;
    expect([offline.status, offline.error]).toEqual([0, 'NETWORK']);
  });

  it('handles 204 and 304 answers', async () => {
    const api = new ApiClient({
      origin: 'https://h', realm: 'r', getToken: () => Promise.resolve('tok'),
      fetch: vi.fn<typeof fetch>()
        .mockResolvedValueOnce(response(204))
        .mockResolvedValueOnce(response(304, '', { ETag: '"e1"' })),
    });
    expect(await api.deleteWidget('w')).toBeUndefined();
    expect(await api.fetchText('/api/r/view-studio/libraries/files/a.js', '"e1"')).toEqual({ status: 304, text: '', etag: '"e1"' });
  });
});

describe('requestToken', () => {
  it('reports the Keycloak error code without request data', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(response(400, '{"error":"invalid_grant","error_description":"Code not valid"}')));
    const e = await requestToken('https://h/token', { code: 'secret-code' }, fetchImpl).catch((x: unknown) => x) as ApiError;
    expect(e.error).toBe('TOKEN_FAILED');
    expect(e.message).toContain('invalid_grant');
    expect(e.message).not.toContain('secret-code');
  });
});
