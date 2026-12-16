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
 * The stand-alone page with `?targetRealm=` (a super user's Run link). The server decides: a refusal (the
 * sign-in is not a super user, or the realm is unknown or disabled) gives a clear page, never a broken view and never
 * the views of the sign-in realm instead; a confirmed realm runs the view of that realm.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VsStatusPage } from '../src/ui/status-page.js';
import { until } from './builder-fakes.js';

vi.mock('../src/editor/monaco-setup.js', () => {
  throw new Error('Monaco is not loaded in unit tests');
});
// The stand-alone sign-in (a redirect to Keycloak) is replaced by a ready session of realm master.
vi.mock('../src/core/session.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/core/session.js')>();
  const { makeSession } = await import('./builder-fakes.js');
  return { ...real, createSession: async () => makeSession() };
});

const { VsStandaloneApp } = await import('../src/shell/standalone.js');

function stubInfo(answer: (target: string | null) => Response): string[] {
  const urls: string[] = [];
  vi.stubGlobal('fetch', (input: string) => {
    const url = String(input);
    urls.push(url);
    if (new URL(url).pathname.endsWith('/view-studio/info')) return Promise.resolve(answer(new URL(url).searchParams.get('targetRealm')));
    return Promise.resolve(new Response('{"error":"NOT_FOUND","message":"x"}', { status: 404 }));
  });
  return urls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  history.replaceState(null, '', '/');
});

describe('stand-alone run page with a target realm', () => {
  it('a refused target realm gives a clear full page and no request for any view', async () => {
    const urls = stubInfo(() => new Response(JSON.stringify({ error: 'FORBIDDEN', message: 'Only a super user may name a target realm' }), { status: 403 }));
    history.replaceState(null, '', '/view-studio/?realm=master&targetRealm=tenant-a#/run/line');
    const app = new VsStandaloneApp();
    document.body.append(app);
    await until(() => app.shadowRoot?.querySelector('vs-status-page') !== null && app.status?.kind === 'realm', 2000, 'the realm page');
    await app.updateComplete;
    const page = app.shadowRoot?.querySelector('vs-status-page') as VsStatusPage;
    await page.updateComplete;
    expect(page.kind).toBe('realm');
    expect(page.realm).toBe('tenant-a');
    expect(page.signedInRealm).toBe('master');
    const text = page.shadowRoot?.textContent ?? '';
    expect(text).toContain('Realm "tenant-a" cannot be opened here');
    expect(text).toContain('only a super user');
    expect(app.shadowRoot?.querySelector('or-view-host')).toBeNull();
    expect(urls).toEqual(['https://or.example/api/master/view-studio/info?targetRealm=tenant-a']);
  });

  it('a confirmed target realm runs the view of that realm on the sign-in path', async () => {
    const urls = stubInfo((target) => new Response(JSON.stringify({ realm: target ?? 'master', limits: {},
      permissions: { read: true, writeViews: false, writeWidgets: false } }), { status: 200 }));
    history.replaceState(null, '', '/view-studio/?realm=master&targetRealm=tenant-a#/run/line');
    const app = new VsStandaloneApp();
    document.body.append(app);
    await until(() => app.session !== undefined, 2000, 'the session');
    expect(app.session?.realm).toBe('tenant-a');
    expect(app.session?.signInRealm).toBe('master');
    await until(() => urls.length > 1, 2000, 'the view request');
    expect(urls.every((u) => u.startsWith('https://or.example/api/master/view-studio/') && u.includes('targetRealm=tenant-a'))).toBe(true);
  });
});
