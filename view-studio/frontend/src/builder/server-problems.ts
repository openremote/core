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
 * Maps the problem details of a rejected save or publish (`{path, message}`, docs/api.md Errors) onto the document: a
 * path such as `content.UI.Widgets[1].Widgets[0].Properties.Type` names a widget, `content.DataBindings[3].TargetId`
 * a binding, `content.Data.Machines.Config` a data source, `content.Events[0]` an event link, `parameters.assetId` a
 * view parameter. The Problems tab shows them and selects the node on click.
 */
import type { ErrorDetail } from '../core/api.js';
import type { ViewContent, WidgetNode } from './model/index.js';

export interface ServerProblem {
  path: string;
  message: string;
  widgetId?: string;
  bindingId?: string;
  eventId?: string;
  dataKey?: string;
  parameter?: string;
}

export function mapServerProblems(details: readonly ErrorDetail[], content: ViewContent, fallback: string): ServerProblem[] {
  const list = details.length ? details : [{ path: '', message: fallback }];
  return list.map((d) => ({ ...locate(d.path, content), path: d.path, message: d.message }));
}

function locate(path: string, content: ViewContent): Omit<ServerProblem, 'path' | 'message'> {
  const param = /^parameters\.([A-Za-z0-9]+)/.exec(path);
  if (param) return { parameter: param[1] as string };
  const binding = /^content\.DataBindings\[(\d+)\]/.exec(path);
  if (binding) {
    const b = content.DataBindings[Number(binding[1])];
    if (!b) return {};
    return { bindingId: b.Id, ...(b.TargetArea === 'UI' ? { widgetId: b.TargetId } : b.TargetArea === 'Data' ? { dataKey: b.TargetId } : {}) };
  }
  const event = /^content\.Events\[(\d+)\]/.exec(path);
  if (event) {
    const e = content.Events[Number(event[1])];
    return e ? { eventId: e.Id, ...(e.TriggerArea === 'UI' ? { widgetId: e.TriggerId } : {}) } : {};
  }
  const data = /^content\.Data\.([A-Za-z0-9_]+)/.exec(path);
  if (data) return { dataKey: data[1] as string };
  if (path.startsWith('content.UI')) {
    let node: WidgetNode | undefined = content.UI;
    let rest = path.substring('content.UI'.length);
    for (;;) {
      const m = /^\.Widgets\[(\d+)\]/.exec(rest);
      if (!m || !node) break;
      node = node.Widgets[Number(m[1])];
      rest = rest.substring(m[0].length);
    }
    return node ? { widgetId: node.Properties.Id } : {};
  }
  return {};
}
