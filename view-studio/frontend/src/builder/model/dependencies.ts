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
 * The open view's dependencies (`GET /dependencies?deep=true`, docs/packaging.md, "Dependencies (outgoing)") as the builder uses them: the
 * Dependencies tab and rule 25 (`dependency-missing`). Pure: maps the server's paths (`content.UI.Widgets[2]...`,
 * `content.Data.<key>...`) to the node or data source of the document they point into.
 */
import type { DependencyItem } from '../../core/types.js';

/** What the builder knows of the open view's dependencies (as saved), for rule 25. */
export interface DependencyKnowledge {
  /** The open view's name: `via` entries of this name are references from the document itself. */
  view: string;
  items: readonly DependencyItem[];
}

/** The node (widget id) or data source (data key) a server path of the view's content points into, if any. */
export function refOfServerPath(content: unknown, path: string): { widgetId?: string; dataKey?: string } {
  const data = /^content\.Data\.([^.[\]]+)/.exec(path);
  if (data) return { dataKey: data[1] as string };
  if (!/^content\.UI(?=$|[.[])/.test(path)) return {};
  let node: unknown = (content as { UI?: unknown } | null | undefined)?.UI;
  let rest = path.slice('content.UI'.length);
  for (;;) {
    const m = /^\.Widgets\[(\d+)\]/.exec(rest);
    if (!m) break;
    const children = (node as { Widgets?: unknown } | undefined)?.Widgets;
    const next = Array.isArray(children) ? children[Number(m[1])] : undefined;
    if (next === undefined) break;
    node = next;
    rest = rest.slice(m[0].length);
  }
  const id = (node as { Properties?: { Id?: unknown } } | undefined)?.Properties?.Id;
  return typeof id === 'string' ? { widgetId: id } : {};
}

/**
 * Kinds whose direct references from the document have their own rules (widget-type-unknown, 22 to 24); rule 25
 * leaves those to them and reports only what they cannot see (references through layouts, menus, widgets).
 */
export const COVERED_DIRECT_KINDS: ReadonlySet<string> = new Set(['widget', 'localizationKey', 'state', 'theme']);
