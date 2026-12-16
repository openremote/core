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
 * The stand-alone app serves the studio and the run page from one hash: every change between a run route and a
 * studio route shows the right thing (the run page alone, or the header with the page of the route and its content),
 * in both directions and with Back / Forward across the boundary.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tick, until } from './builder-fakes.js';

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
type App = InstanceType<typeof VsStandaloneApp>;

let paths: string[] = [];
beforeEach(() => {
  paths = [];
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubGlobal('fetch', (input: string) => {
    const url = new URL(String(input));
    paths.push(url.pathname);
    if (url.pathname.endsWith('/view-studio/views') || url.pathname.endsWith('/view-studio/widgets')) {
      return Promise.resolve(new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    return Promise.resolve(new Response('{"error":"NOT_FOUND","message":"x"}', { status: 404, headers: { 'Content-Type': 'application/json' } }));
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
  history.replaceState(null, '', '/');
  document.title = '';
});

const q = (app: App, sel: string): HTMLElement | null => app.shadowRoot?.querySelector<HTMLElement>(sel) ?? null;

async function start(hash: string): Promise<App> {
  history.replaceState(null, '', `/view-studio/?realm=master${hash}`);
  const app = new VsStandaloneApp();
  document.body.append(app);
  await until(() => app.session !== undefined, 2000, 'the session');
  await app.updateComplete;
  return app;
}

function showsRunPage(app: App): boolean {
  return q(app, 'or-view-host') !== null && q(app, 'header') === null && q(app, 'or-views-page') === null;
}

/** The studio with the views page visible and its list requested (`/views` after `since` requests). */
async function untilViewsList(app: App, since: number): Promise<void> {
  await until(() => {
    const page = q(app, 'or-views-page');
    return !!page && !page.hidden && q(app, 'header') !== null && q(app, 'or-view-host') === null;
  }, 2000, 'the views page');
  await until(() => paths.slice(since).some((p) => p.endsWith('/view-studio/views')), 2000, 'the views request');
}

describe('stand-alone app: run routes and studio routes', () => {
  it('run → studio: a hash change from the run page to #/views shows the views page and loads its list', async () => {
    const app = await start('#/run/line');
    expect(showsRunPage(app)).toBe(true);
    const before = paths.length;
    location.hash = '#/views';
    await untilViewsList(app, before);
    expect(app.current).toEqual({ kind: 'views', route: '' });
    expect(q(app, 'nav a[aria-current=page]')?.getAttribute('href')).toBe('#/views');
    // Only the page of the route is mounted; the widgets page was never visited.
    expect(q(app, 'or-widgets-page')).toBeNull();
  });

  it('run → studio: a hash change from the run page to #/widgets shows the widgets page', async () => {
    const app = await start('#/run/line');
    location.hash = '#/widgets';
    await until(() => { const p = q(app, 'or-widgets-page'); return !!p && !p.hidden; }, 2000, 'the widgets page');
    expect(q(app, 'or-view-host')).toBeNull();
    expect(app.current).toEqual({ kind: 'widgets', route: '' });
  });

  it('studio → run: a hash change from the views page to a run route shows the run page alone', async () => {
    const app = await start('#/views');
    await untilViewsList(app, 0);
    location.hash = '#/run/line?debug=1';
    await until(() => showsRunPage(app), 2000, 'the run page');
    expect(app.run).toEqual({ view: 'line', parameters: {}, debug: true });
  });

  it('Back and Forward across the boundary: studio → run → Back → studio → Forward → run', async () => {
    const app = await start('#/views');
    await untilViewsList(app, 0);
    history.pushState(null, '', '#/run/line');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await until(() => showsRunPage(app), 2000, 'the run page');
    const before = paths.length;
    history.back();
    await until(() => location.hash === '#/views', 2000, 'the hash after Back');
    await untilViewsList(app, before);
    history.forward();
    await until(() => location.hash === '#/run/line', 2000, 'the hash after Forward');
    await until(() => showsRunPage(app), 2000, 'the run page after Forward');
  });

  it('Back across the boundary into a run route that was the first page: run → studio → Back → run → Forward → studio', async () => {
    const app = await start('#/run/line');
    history.pushState(null, '', '#/views');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await untilViewsList(app, 0);
    history.back();
    await until(() => location.hash === '#/run/line', 2000, 'the hash after Back');
    await until(() => showsRunPage(app), 2000, 'the run page after Back');
    const before = paths.length;
    history.forward();
    await until(() => location.hash === '#/views', 2000, 'the hash after Forward');
    await untilViewsList(app, before);
    await tick(5);
    expect(app.current).toEqual({ kind: 'views', route: '' });
  });
});
