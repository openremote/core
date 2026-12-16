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
 * Shapes of a view document (`content`, docs/views.md, "The document", docs/api.md Views) as the runtime reads them, and a
 * defensive reader: the server has checked the structure on save, but the runtime never trusts it blindly.
 */
import { isBaseType, type BaseType } from '../core/base-types.js';

/** `Location` (docs/navigation.md, "The `NAVIGATE` data source"): the host's current location, a binding source only (id `Location`). */
export type Area = 'UI' | 'Data' | 'View' | 'Session' | 'Location';
export type SourceType = 'ASSET_QUERY' | 'ASSET_ATTRIBUTES' | 'ASSET_DATAPOINTS' | 'ATTRIBUTE_WRITE' | 'CUSTOM_REST' | 'NAVIGATE';
export const SOURCE_TYPES: readonly SourceType[] = ['ASSET_QUERY', 'ASSET_ATTRIBUTES', 'ASSET_DATAPOINTS', 'ATTRIBUTE_WRITE', 'CUSTOM_REST', 'NAVIGATE'];

export interface WidgetNode {
  Properties: Record<string, unknown> & { Id: string; Type: string; Area: string };
  Widgets: WidgetNode[];
}

export interface DataSourceDefinition {
  Id: string;
  SourceType: SourceType;
  Config: Record<string, unknown>;
  AutoLoad?: boolean;
  LiveWebSocket?: boolean;
  RefreshIntervalSec?: number;
  Parameters?: Record<string, unknown>;
}

export interface BindingDefinition {
  Id: string;
  SourceArea: Area;
  SourceId: string;
  SourceProperty: string;
  SourceBaseType: BaseType;
  TargetArea: Area;
  TargetId: string;
  TargetProperty: string;
  TargetBaseType: BaseType;
}

export interface EventLinkDefinition {
  Id: string;
  TriggerArea: Area;
  TriggerId: string;
  TriggerEvent: string;
  HandlerArea: Area;
  HandlerId: string;
  HandlerService: string;
}

export interface ViewContent {
  schemaVersion: number;
  UI: WidgetNode;
  Data: Record<string, DataSourceDefinition>;
  DataBindings: BindingDefinition[];
  Events: EventLinkDefinition[];
}

/** Members of `Properties` that are not widget properties (`DisplayLabel` is the builder's label of a node). */
export const NODE_KEYS: readonly string[] = ['Id', 'Type', 'Area', 'DisplayLabel'];

/**
 * Reserved layout properties of a node (docs/views.md, "Layout"); never passed to the widget. `Fill` is read on
 * the root only: `true` makes a page fill its host (the layout's slot, the window, the builder frame) instead of
 * growing with its content.
 */
export const LAYOUT_PROPERTIES: readonly string[] = ['Width', 'Height', 'FlexGrow', 'FlexShrink', 'AlignSelf',
  'GridColumn', 'GridRow', 'GridColumnSpan', 'GridRowSpan', 'Left', 'Top', 'ZIndex', 'Visible', 'Fill'];

/** The root of `content` asks to fill its host (`Fill: true`). */
export function rootFills(root: { Properties: Readonly<Record<string, unknown>> } | undefined): boolean {
  return root?.Properties['Fill'] === true;
}

export function isLayoutProperty(name: string): boolean {
  return LAYOUT_PROPERTIES.includes(name);
}

const AREAS: readonly Area[] = ['UI', 'Data', 'View', 'Session', 'Location'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class ViewDocumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ViewDocumentError';
  }
}

function readNode(raw: unknown, path: string, depth: number): WidgetNode {
  if (!isRecord(raw) || !isRecord(raw['Properties'])) throw new ViewDocumentError(`${path}: widget node without Properties`);
  const p = raw['Properties'];
  if (typeof p['Id'] !== 'string' || p['Id'] === '') throw new ViewDocumentError(`${path}.Properties.Id is missing`);
  if (typeof p['Type'] !== 'string' || p['Type'] === '') throw new ViewDocumentError(`${path}.Properties.Type is missing`);
  if (depth > 20) throw new ViewDocumentError(`${path}: nesting deeper than 20`);
  const children = Array.isArray(raw['Widgets']) ? raw['Widgets'] : [];
  return {
    Properties: { ...p, Id: p['Id'], Type: p['Type'], Area: typeof p['Area'] === 'string' ? p['Area'] : 'UI' },
    Widgets: children.map((c, i) => readNode(c, `${path}.Widgets[${i}]`, depth + 1)),
  };
}

function readArea(value: unknown): Area | undefined {
  return typeof value === 'string' && (AREAS as readonly string[]).includes(value) ? value as Area : undefined;
}

/**
 * Reads a view document. Throws `ViewDocumentError` when the widget tree is unusable; bindings, event links and
 * data sources with a wrong shape are skipped and returned in `skipped` (the runtime reports them).
 */
export function readContent(raw: unknown): { content: ViewContent; skipped: string[] } {
  if (!isRecord(raw)) throw new ViewDocumentError('The view has no content');
  const skipped: string[] = [];
  const ui = readNode(raw['UI'], 'UI', 1);
  const ids = new Set<string>();
  const visit = (n: WidgetNode): void => {
    if (ids.has(n.Properties.Id)) throw new ViewDocumentError(`Widget id "${n.Properties.Id}" is used twice`);
    ids.add(n.Properties.Id);
    n.Widgets.forEach(visit);
  };
  visit(ui);
  const data: Record<string, DataSourceDefinition> = {};
  if (isRecord(raw['Data'])) {
    for (const [key, def] of Object.entries(raw['Data'])) {
      if (!isRecord(def) || typeof def['SourceType'] !== 'string' || !(SOURCE_TYPES as readonly string[]).includes(def['SourceType'])) {
        skipped.push(`Data.${key}: unknown SourceType`);
        continue;
      }
      const refresh = typeof def['RefreshIntervalSec'] === 'number' && Number.isFinite(def['RefreshIntervalSec'])
        ? Math.max(0, Math.min(86400, Math.floor(def['RefreshIntervalSec']))) : 0;
      data[key] = {
        Id: typeof def['Id'] === 'string' ? def['Id'] : key,
        SourceType: def['SourceType'] as SourceType,
        Config: isRecord(def['Config']) ? def['Config'] : {},
        AutoLoad: def['AutoLoad'] === true,
        LiveWebSocket: def['LiveWebSocket'] === true,
        RefreshIntervalSec: refresh,
        Parameters: isRecord(def['Parameters']) ? def['Parameters'] : {},
      };
    }
  }
  const bindings: BindingDefinition[] = [];
  for (const [i, b] of (Array.isArray(raw['DataBindings']) ? raw['DataBindings'] : []).entries()) {
    const sa = isRecord(b) ? readArea(b['SourceArea']) : undefined;
    const ta = isRecord(b) ? readArea(b['TargetArea']) : undefined;
    if (!isRecord(b) || !sa || !ta || typeof b['Id'] !== 'string' || typeof b['SourceId'] !== 'string'
      || typeof b['TargetId'] !== 'string' || typeof b['SourceProperty'] !== 'string' || b['SourceProperty'] === ''
      || typeof b['TargetProperty'] !== 'string' || b['TargetProperty'] === ''
      || !isBaseType(b['SourceBaseType']) || !isBaseType(b['TargetBaseType'])) {
      skipped.push(`DataBindings[${i}]: malformed binding`);
      continue;
    }
    bindings.push({
      Id: b['Id'], SourceArea: sa, SourceId: b['SourceId'], SourceProperty: b['SourceProperty'],
      SourceBaseType: b['SourceBaseType'], TargetArea: ta, TargetId: b['TargetId'], TargetProperty: b['TargetProperty'],
      TargetBaseType: b['TargetBaseType'],
    });
  }
  const events: EventLinkDefinition[] = [];
  for (const [i, e] of (Array.isArray(raw['Events']) ? raw['Events'] : []).entries()) {
    const ta = isRecord(e) ? readArea(e['TriggerArea']) : undefined;
    const ha = isRecord(e) ? readArea(e['HandlerArea']) : undefined;
    if (!isRecord(e) || !ta || !ha || typeof e['Id'] !== 'string' || typeof e['TriggerId'] !== 'string'
      || typeof e['TriggerEvent'] !== 'string' || typeof e['HandlerId'] !== 'string' || typeof e['HandlerService'] !== 'string') {
      skipped.push(`Events[${i}]: malformed event link`);
      continue;
    }
    events.push({
      Id: e['Id'], TriggerArea: ta, TriggerId: e['TriggerId'], TriggerEvent: e['TriggerEvent'],
      HandlerArea: ha, HandlerId: e['HandlerId'], HandlerService: e['HandlerService'],
    });
  }
  return {
    content: { schemaVersion: typeof raw['schemaVersion'] === 'number' ? raw['schemaVersion'] : 1, UI: ui, Data: data, DataBindings: bindings, Events: events },
    skipped,
  };
}

/** Splits a property path into its root member and the sub path: `SelectedRow.id` to `['SelectedRow', 'id']`. */
export function splitProperty(path: string): [string, string] {
  const m = /^([^.[\]]+)(.*)$/.exec(path);
  if (!m) return [path, ''];
  const rest = (m[2] ?? '').replace(/^\./, '');
  return [m[1] ?? path, rest];
}
