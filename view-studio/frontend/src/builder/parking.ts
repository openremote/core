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
 * Parking of an editor (the View Builder, the menu editor) that its host removed while it had unsaved changes
 * (docs/views.md, "The View Builder", docs/architecture.md, "Web app").
 *
 * The leave guard (`leave-guard.ts`) holds a navigation before a router acts on it, as long as it runs first. A host
 * may still remove the editor before that: the Manager can swap its page in a click handler, or in a `popstate`
 * listener that runs before ours. Then the editor keeps itself (the element with its document, history and
 * selection) here by its key, puts the URL back to its route with `location.replace` (the router follows it and
 * shows the views page again), and the new views page adopts the parked element instead of creating a new editor.
 * Re-attached, the editor asks the usual question and goes on to the URL the user wanted, or stays.
 *
 * Keys: a builder is parked under its view (name or id, the `view` property), the menu editor under
 * `menu:<name>`, the presentation editors `localization`, `theme:<name>` and `state:<name>` (`:` never occurs in a
 * view name, and `localization` is a reserved view name, so none can collide).
 */

/** What a parked editor needs; the element type is kept abstract so the module stays free of the editors. */
export type Parkable = HTMLElement;

export interface ParkedBuilder<T extends Parkable = Parkable> {
  element: T;
  /** The route URL to restore. */
  home: string;
  /** Where the host went (known once the URL changed). */
  target?: string;
  /** The key it is parked under; default: the element's `view` property (the builder). */
  key?: string;
}

const parked = new Map<string, ParkedBuilder>();

function keyOf(entry: ParkedBuilder): string {
  return entry.key ?? String((entry.element as unknown as { view?: unknown }).view ?? '');
}

export function parkBuilder<T extends Parkable>(entry: ParkedBuilder<T>): void {
  parked.set(keyOf(entry as ParkedBuilder), entry as ParkedBuilder);
}

/** The editor parked under `key` (a builder: its view), if any (it stays parked until `unparkBuilder`). */
export function parkedBuilder<T extends Parkable = Parkable>(key: string): ParkedBuilder<T> | undefined {
  return parked.get(key) as ParkedBuilder<T> | undefined;
}

export function unparkBuilder(element: Parkable): void {
  for (const [key, p] of parked) if (p.element === element) parked.delete(key);
}

/** Drops every parked editor (tests). */
export function clearParkedBuilders(): void {
  parked.clear();
}

/** The parking key of the menu editor of `menu`. */
export function menuParkKey(menu: string): string {
  return `menu:${menu}`;
}

/**
 * The parking key of a presentation editor (docs/presentation.md): `localization` for the localization editor,
 * `theme:<name>` and `state:<name>` for the theme and state editors (`:` never occurs in a view name).
 */
export function presentationParkKey(kind: 'localization' | 'theme' | 'state', name = ''): string {
  return kind === 'localization' ? 'localization' : `${kind}:${name}`;
}
