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
 * "Run" opens a view on the stand-alone page in its own browser tab: the page shows
 * only the view and its layout, never the Manager or the studio around it. The address is the view's name,
 * `<studio folder>/#/run/<name>` (`?debug=1` only when asked). One named window per view: Run again reuses that tab
 * and reloads it. The stand-alone page signs in silently with the session it shares with the studio.
 */
import { appBase } from '../app-base.js';

/** The realms of a run link: the realm to sign in to, and the realm to show when that is another one. */
export interface RunRealms {
  /** The realm of the sign-in (`?realm=`). */
  realm?: string;
  /** The realm the page shows, when it is not the sign-in realm (`?targetRealm=`, super users only). */
  targetRealm?: string;
}

/**
 * The run link realms of a session: `realm` = the sign-in realm, `targetRealm` = the realm the session works on when
 * that is another one (a super user on the realm the Manager displays). Empty without a session.
 */
export function runRealms(session: { realm: string; signInRealm?: string | undefined } | undefined): RunRealms {
  if (!session?.realm) return {};
  const signIn = session.signInRealm ?? session.realm;
  return signIn !== session.realm ? { realm: signIn, targetRealm: session.realm } : { realm: signIn };
}

/**
 * `/view-studio/[?realm=<realm>[&targetRealm=<target>]]#/run/<name>` (absolute), with `?debug=1` in the hash when
 * `debug`. The realms go into the page's query, where the stand-alone page reads them (`resolveRealm`: the sign-in;
 * `resolveTargetRealm`: the realm a super user's page shows, checked by the server); they are not secrets. No
 * token is ever part of the URL.
 */
export function standaloneRunUrl(name: string, options: { debug?: boolean; base?: string } & RunRealms = {}): string {
  const url = new URL('./', options.base ?? appBase());
  const query: string[] = [];
  if (options.realm) query.push(`realm=${encodeURIComponent(options.realm)}`);
  if (options.realm && options.targetRealm && options.targetRealm !== options.realm) {
    query.push(`targetRealm=${encodeURIComponent(options.targetRealm)}`);
  }
  url.search = query.length ? `?${query.join('&')}` : '';
  url.hash = `#/run/${encodeURIComponent(name)}${options.debug ? '?debug=1' : ''}`;
  return url.href;
}

/** The window name of a view's run tab. */
export function runWindowName(name: string): string {
  return `vs-run-${name.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

/** Shows `url` in `w` and reloads it there (a tab that already shows the page would otherwise only change its hash). */
export function showInRunWindow(w: Window, url: string): void {
  let current = '';
  try {
    current = w.location.href;
  } catch {
    // Another origin: just navigate.
  }
  const strip = (u: string): string => u.split('#')[0] ?? u;
  const loaded = current !== '' && current !== 'about:blank' && strip(current) === strip(url);
  w.location.href = url;
  if (loaded) w.location.reload();
  try {
    w.focus();
  } catch {
    // Focus is a hint.
  }
}

/**
 * Opens (or reuses and reloads) the run tab of a view. `target` is a window opened earlier inside the click (the
 * builder opens it before it saves, so that the browser does not block it). Returns the window, or null when the
 * browser refused to open one.
 */
export function openRunWindow(name: string,
  options: { debug?: boolean; win?: Window; target?: Window | null } & RunRealms = {}): Window | null {
  const win = options.win ?? window;
  const url = standaloneRunUrl(name, { ...(options.debug ? { debug: true } : {}), ...(options.realm ? { realm: options.realm } : {}),
    ...(options.targetRealm ? { targetRealm: options.targetRealm } : {}) });
  const w = options.target ?? win.open('', runWindowName(name));
  if (!w) return win.open(url, runWindowName(name));
  showInRunWindow(w, url);
  return w;
}
