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
 * Entry module with a stable file name (`view-studio.js`): defines the custom elements of the pages and the runtime
 * and exports what the shells need. The Manager shell loads it by a fixed URL, so it must never be renamed or
 * hashed. The View Builder and the Widget Studio are separate chunks loaded on first use (`src/lazy.ts`); nothing
 * here imports them or Monaco.
 */
import { mark } from './core/perf.js';
import { setAppBase } from './app-base.js';
import { ApiError } from './core/api.js';
import { createSession, SessionError, type Session, type SessionOptions } from './core/session.js';
import type { OrViewBuilder } from './builder/view-builder.js';
import { loadBuilder, loadWidgetStudio } from './lazy.js';
import { OrViewsPage } from './pages/views-page.js';
import { OrWidgetsPage } from './pages/widgets-page.js';
import { OrViewRuntime } from './runtime/view-runtime-element.js';
import { OrViewHost } from './runtime/view-host.js';
import { ViewInstance } from './runtime/view-instance.js';
import { findManagerApp, managerRealmSource, type RealmSource } from './shell/manager-realm.js';
import { ManagerStudio, type StudioPage } from './shell/manager-studio.js';
import { parseHash } from './shell/routes.js';
import { VsSplit } from './ui/split-pane.js';
import { VsStatusPage, type StatusKind } from './ui/status-page.js';

// The folder that holds sandbox.html and silent-callback.html. In development this module is
// `/src/view-studio.ts`; in the build its code sits in a shared chunk `<folder>/assets/view-studio-<hash>.js`
// (the stable `<folder>/view-studio.js` only re-exports it).
const here = new URL(import.meta.url);
setAppBase(new URL(import.meta.env.DEV || /\/assets\/[^/]*$/.test(here.pathname) ? '../' : './', here).href);

const ELEMENTS: ReadonlyArray<[string, CustomElementConstructor]> = [
  ['vs-split', VsSplit],
  ['vs-status-page', VsStatusPage],
  ['or-widgets-page', OrWidgetsPage],
  ['or-views-page', OrViewsPage],
  ['or-view-runtime', OrViewRuntime],
  ['or-view-host', OrViewHost],
];

for (const [name, ctor] of ELEMENTS) {
  // A second copy of the bundle (for example after a hot reload) must not throw.
  if (!customElements.get(name)) customElements.define(name, ctor);
}

export type PageKind = 'views' | 'widgets';

/** Creates the page element for a session and puts it into `host` (replacing what was there). */
export function mountPage(kind: PageKind, host: HTMLElement, session: Session, route = ''): OrWidgetsPage | OrViewsPage {
  const page = document.createElement(kind === 'views' ? 'or-views-page' : 'or-widgets-page') as OrWidgetsPage | OrViewsPage;
  page.session = session;
  page.route = route;
  page.style.height = '100%';
  host.replaceChildren(page);
  return page;
}

/**
 * The page for the Manager shell (docs/architecture.md, "Web app"): the initial route comes from the URL hash
 * (`#/widgets/<id>`, `#/widgets/libraries`, `#/views/<id>/edit`), and each page keeps the hash in step itself (hash mode), because
 * the Manager re-creates the page element only when its own page name changes, not when the sub path changes.
 */
export function mountManagerPage(kind: PageKind, host: HTMLElement, session: Session): OrWidgetsPage | OrViewsPage {
  mark('page-mounted');
  const r = parseHash(location.hash);
  const page = document.createElement(kind === 'views' ? 'or-views-page' : 'or-widgets-page') as OrWidgetsPage | OrViewsPage;
  page.session = session;
  page.route = r.kind === kind ? r.route : '';
  // Both pages follow the hash themselves: the Manager keeps the element while only the sub path changes.
  page.hashRouting = true;
  page.style.height = '100%';
  host.replaceChildren(page);
  return page;
}

let fixedRealmReported = false;

/**
 * The page for the Manager shell that follows the Manager's displayed realm (docs/architecture.md, "The effective realm"). For a user who
 * is not a super user (no realm picker), or when the Manager's realm cannot be read, it is `mountManagerPage` as
 * before. For a super user it is the `ManagerStudio` controller: the page on the realm the Manager displays (a
 * realm other than the sign-in realm as the target realm, confirmed by the server), and a notice only when the server
 * refuses that realm. `app` is the Manager's `or-app` element (from `manager-boot.js`;
 * looked up in the document when absent); `source` replaces the realm source (tests).
 */
export function mountManagerStudio(kind: PageKind, host: HTMLElement, session: Session,
  options: { app?: unknown; source?: RealmSource } = {}): HTMLElement {
  if (!session.superUser) return mountManagerPage(kind, host, session);
  const source = options.source ?? managerRealmSource(findManagerApp(options.app), session.realm);
  if (source.mechanism === 'fixed') {
    if (!fixedRealmReported) {
      fixedRealmReported = true;
      console.warn(`[view-studio] the Manager's displayed realm could not be read; View Studio stays on realm ${session.realm}`);
    }
    return mountManagerPage(kind, host, session);
  }
  const studio = new ManagerStudio({
    kind, host, session, source,
    mountPage: (container, s) => mountManagerPage(kind, container, s) as unknown as StudioPage,
    showRealmNotice: (container, displayed, signedIn) => {
      const el = document.createElement('vs-status-page') as VsStatusPage;
      el.kind = 'realm';
      el.realm = displayed;
      el.signedInRealm = signedIn;
      el.style.flex = '1 1 auto';
      container.replaceChildren(el);
      return el;
    },
  });
  return studio.start();
}

/** Status page for a failed start (no permission, extension unavailable, sign-in failed). */
export function statusFor(error: unknown): { kind: StatusKind; message: string } {
  const status = error instanceof SessionError ? error.status : error instanceof ApiError ? error.status : 0;
  if (status === 403) return { kind: 'forbidden', message: '' };
  if (status === 404 || status === 503) return { kind: 'unavailable', message: error instanceof Error ? error.message : '' };
  if (status === 401) return { kind: 'signin', message: error instanceof Error ? error.message : '' };
  return { kind: 'error', message: error instanceof Error ? error.message : String(error) };
}

export function showStatus(host: HTMLElement, error: unknown, realm = ''): VsStatusPage {
  const el = document.createElement('vs-status-page') as VsStatusPage;
  const s = statusFor(error);
  el.kind = s.kind;
  el.message = s.message;
  el.realm = error instanceof SessionError ? error.realm : realm;
  el.canLogout = error instanceof SessionError;
  if (error instanceof SessionError) el.addEventListener('vs-logout', () => error.logout());
  host.replaceChildren(el);
  return el;
}

export { createSession, SessionError, ApiError, OrWidgetsPage, OrViewsPage, OrViewRuntime, ViewInstance, loadBuilder, loadWidgetStudio };
export type { OrViewBuilder, Session, SessionOptions };
