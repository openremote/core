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
 * Hash routes of both shells (docs/architecture.md, "Web app"): `#/views`, `#/views/<name>/edit`, `#/views/<name>/run` and
 * `#/views/run/<name>` (both only send on to the stand-alone page), `#/views/menus[/<menu>]` (reserved),
 * `#/views/localization`, `#/views/themes[/<theme>]`, `#/views/states[/<state>]` (docs/presentation.md),
 * `#/widgets`, `#/widgets/<id>`, `#/widgets/libraries`, and the stand-alone route `#/run/<name>?<parameters>`
 * (docs/architecture.md, "Runtime model"), which shows nothing but the view and its layout. No UI here, so the stand-alone shell, the Manager shell and the
 * tests share it.
 */
export type PageKind = 'views' | 'widgets';
export interface Route { kind: PageKind; route: string }

/** `#/widgets/abc` → {kind: 'widgets', route: 'abc'}; anything unknown → the widgets page. */
export function parseHash(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('?')[0]!.split('/').filter(Boolean).map((p) => {
    try { return decodeURIComponent(p); } catch { return p; }
  });
  if (parts[0] === 'views') return { kind: 'views', route: parts.slice(1).join('/') };
  return { kind: 'widgets', route: parts[0] === 'widgets' ? parts.slice(1).join('/') : '' };
}

export function toHash(r: Route): string {
  return `#/${r.kind}${r.route ? `/${r.route.split('/').map(encodeURIComponent).join('/')}` : ''}`;
}

/** URL parameters that belong to the shell, not to the view. */
export const RESERVED_RUN_PARAMETERS: readonly string[] = ['debug', 'realm', 'lang', 'targetRealm'];

/** The query part of a hash (`#/views/x/run?assetId=1&debug=1`) as a plain object (first value wins). */
export function hashQuery(hash: string): Record<string, string> {
  const at = hash.indexOf('?');
  const out: Record<string, string> = {};
  if (at < 0) return out;
  for (const [k, v] of new URLSearchParams(hash.substring(at + 1))) {
    if (!Object.prototype.hasOwnProperty.call(out, k)) out[k] = v;
  }
  return out;
}

/** View parameters of a run route: the query without the shell's own parameters. */
export function runParameters(query: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(query)) if (!RESERVED_RUN_PARAMETERS.includes(k)) out[k] = v;
  return out;
}

export function isDebug(query: Record<string, string>): boolean {
  return query['debug'] === '1' || query['debug'] === 'true';
}

/**
 * View names that are route segments of the views page and can never name a view (docs/navigation.md, Deviations:
 * `#/views/menus` belongs to the menu editor, `#/views/run/<name>` and `#/views/new` to the page itself).
 */
export const RESERVED_VIEW_NAMES: readonly string[] = ['menus', 'run', 'new', 'localization', 'themes', 'states'];

export function isReservedViewName(name: string): boolean {
  return RESERVED_VIEW_NAMES.includes(name.trim().toLowerCase());
}

/** A view id (UUID) rather than a name: old links carry the id and are replaced by the name form. */
export function isViewId(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}

/**
 * What the views page shows for its sub route. `edit`: the builder (`<name>/edit`); `run`: the run routes of the
 * page (`<name>/run`, `run/<name>`), which only send the browser on to the stand-alone page (Run never shows inside
 * the Manager); `menus`: the menus list (`menus`) or the menu editor (`menus/<menu name>`; `menus/new` is reserved and
 * shows the list); `localization`, `themes` (`themes/<name>`: the theme editor) and `states` (`states/<name>`: the
 * state editor), docs/presentation.md, `new` reserved in both; anything else the list.
 */
export type ViewsRoute = { action: 'list' } | { action: 'menus'; menu?: string } | { action: 'run' | 'edit'; view: string }
  | { action: 'localization' } | { action: 'themes'; theme?: string } | { action: 'states'; state?: string };

/**
 * The order matters: reserved first segments are matched before a segment is taken for a view, so `run/<name>` is
 * never "the view run" and `menus/x` never "the view menus".
 */
export function parseViewsRoute(route: string): ViewsRoute {
  const parts = route.split('?')[0]!.split('/').filter(Boolean);
  const first = parts[0];
  if (!first) return { action: 'list' };
  if (first === 'menus') {
    const menu = parts.length === 2 ? decodeSegment(parts[1] as string) : undefined;
    return menu && !isReservedMenuName(menu) ? { action: 'menus', menu } : { action: 'menus' };
  }
  if (first === 'localization') return { action: 'localization' };
  if (first === 'themes') {
    const theme = parts.length === 2 ? decodeSegment(parts[1] as string) : undefined;
    return theme && !isReservedPresentationName(theme) ? { action: 'themes', theme } : { action: 'themes' };
  }
  if (first === 'states') {
    const state = parts.length === 2 ? decodeSegment(parts[1] as string) : undefined;
    return state && !isReservedPresentationName(state) ? { action: 'states', state } : { action: 'states' };
  }
  if (first === 'run') return parts.length === 2 ? { action: 'run', view: parts[1] as string } : { action: 'list' };
  if (first === 'new' || isReservedViewName(first)) return { action: 'list' };
  if (parts.length === 2 && (parts[1] === 'run' || parts[1] === 'edit')) return { action: parts[1], view: first };
  return { action: 'list' };
}

/** Menu names that are route segments (`#/views/menus/new`) and can never name a menu (docs/navigation.md, "Menus"). */
export const RESERVED_MENU_NAMES: readonly string[] = ['new'];

export function isReservedMenuName(name: string): boolean {
  return RESERVED_MENU_NAMES.includes(name.trim().toLowerCase());
}

function decodeSegment(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Theme and state definition names that are route segments (`#/views/themes/new`) and can never name one. */
export const RESERVED_PRESENTATION_NAMES: readonly string[] = ['new'];

export function isReservedPresentationName(name: string): boolean {
  return RESERVED_PRESENTATION_NAMES.includes(name.trim().toLowerCase());
}

/** `#/views/localization`: the localization editor. */
export function localizationHash(): string {
  return toHash({ kind: 'views', route: 'localization' });
}

/** `#/views/themes`: the themes list. */
export function themesHash(): string {
  return toHash({ kind: 'views', route: 'themes' });
}

/** `#/views/themes/<name>`: the theme editor. */
export function themeEditHash(theme: string): string {
  return toHash({ kind: 'views', route: `themes/${theme}` });
}

/** `#/views/states`: the state definitions list. */
export function statesHash(): string {
  return toHash({ kind: 'views', route: 'states' });
}

/** `#/views/states/<name>`: the state editor. */
export function stateEditHash(state: string): string {
  return toHash({ kind: 'views', route: `states/${state}` });
}

/** `#/views/menus`: the menus list. */
export function menusHash(): string {
  return toHash({ kind: 'views', route: 'menus' });
}

/** `#/views/menus/<name>`: the menu editor (names, not ids, in every link the studio builds). */
export function menuEditHash(menu: string): string {
  return toHash({ kind: 'views', route: `menus/${menu}` });
}

/** `#/views/<name>/edit` */
export function editHash(view: string): string {
  return toHash({ kind: 'views', route: `${view}/edit` });
}

/** The stand-alone full screen route `#/run/<name>?...` (no header), or undefined. */
export function parseRunHash(hash: string): { view: string; parameters: Record<string, string>; debug: boolean } | undefined {
  const parts = hash.replace(/^#\/?/, '').split('?')[0]!.split('/').filter(Boolean).map((p) => {
    try { return decodeURIComponent(p); } catch { return p; }
  });
  if (parts[0] !== 'run' || !parts[1] || parts.length !== 2) return undefined;
  const query = hashQuery(hash);
  return { view: parts[1], parameters: runParameters(query), debug: isDebug(query) };
}

/**
 * `#/run/<name>?<parameters>`: the stand-alone run route (relative to the studio page). Run from the Manager opens
 * the absolute form, `standaloneRunUrl` in `run-window.ts`.
 */
export function runHash(view: string, parameters: Record<string, string> = {}): string {
  const q = new URLSearchParams(parameters).toString();
  return `#/run/${encodeURIComponent(view)}${q ? `?${q}` : ''}`;
}

/**
 * True if showing `nextRoute` on the widgets page would close the widget that is open in the studio (`openId`,
 * '' for none): a different widget or the bare list. The Libraries view keeps the studio mounted, so it closes
 * nothing.
 */
export function closesOpenWidget(openId: string, nextRoute: string): boolean {
  return openId !== '' && nextRoute !== 'libraries' && nextRoute !== openId;
}
