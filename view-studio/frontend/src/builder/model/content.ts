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
 * The view document (`content`, docs/views.md, "The document") as TypeScript types, the fixed vocabulary of the areas
 * (docs/views.md) and small JSON helpers shared by the document model, the validator and the structural check.
 * Pure TypeScript, no DOM.
 */
import type { BaseType } from '../../core/base-types.js';

export type { BaseType };

export type SourceType = 'ASSET_QUERY' | 'ASSET_ATTRIBUTES' | 'ASSET_DATAPOINTS' | 'ATTRIBUTE_WRITE' | 'CUSTOM_REST' | 'NAVIGATE';
export const SOURCE_TYPES: readonly SourceType[] = ['ASSET_QUERY', 'ASSET_ATTRIBUTES', 'ASSET_DATAPOINTS', 'ATTRIBUTE_WRITE',
  'CUSTOM_REST', 'NAVIGATE'];

/** Properties of a widget node: `Id`, `Type`, `Area` plus widget and layout property values. */
export interface NodeProperties {
  Id: string;
  Type: string;
  Area: 'View' | 'UI';
  [name: string]: unknown;
}

export interface WidgetNode {
  Properties: NodeProperties;
  Widgets: WidgetNode[];
}

export interface DataSourceDef {
  Id: string;
  SourceType: SourceType;
  Config: Record<string, unknown>;
  AutoLoad?: boolean;
  LiveWebSocket?: boolean;
  RefreshIntervalSec?: number;
  Parameters?: Record<string, unknown>;
}

/** `Location`: the view host's current location (docs/navigation.md, "The `NAVIGATE` data source"), a source only, with the single id `Location`. */
export type Area = 'UI' | 'Data' | 'View' | 'Session' | 'Location';
export const SOURCE_AREAS: readonly Area[] = ['Data', 'UI', 'View', 'Session', 'Location'];
export const TARGET_AREAS: readonly Area[] = ['Data', 'UI', 'View'];
export const EVENT_AREAS: readonly Area[] = ['Data', 'UI', 'View'];

export interface Binding {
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

export interface EventLink {
  Id: string;
  TriggerArea: Area;
  TriggerId: string;
  TriggerEvent: string;
  HandlerArea: Area;
  HandlerId: string;
  HandlerService: string;
}

export interface ViewContent {
  schemaVersion: 1;
  UI: WidgetNode;
  Data: Record<string, DataSourceDef>;
  DataBindings: Binding[];
  Events: EventLink[];
}

/** One entry of the view's `parameters` (docs/api.md, Parameters). */
export interface ParameterDef {
  baseType: BaseType;
  default?: unknown;
  required?: boolean;
}

export type ParameterDefs = Record<string, ParameterDef>;

// ---------------------------------------------------------------------------------------------------------------
// Names and limits (the server's Names.java and ContentValidator.java)

export const NODE_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,62}$/;
export const WIDGET_NAME_PATTERN = /^[a-z][a-z0-9-]{2,62}$/;
export const DATA_SOURCE_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,62}$/;
export const PROPERTY_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9]{0,62}$/;
export const EVENT_NAME_PATTERN = /^[A-Z][A-Za-z0-9]{0,62}$/;
export const PARAMETER_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9]{0,62}$/;
export const PROPERTY_PATH_PATTERN = /^[A-Za-z0-9_-]+(\[[0-9]{1,9}\])*(\.[A-Za-z0-9_-]+(\[[0-9]{1,9}\])*)*$/;
export const MAX_PROPERTY_PATH = 255;
export const MAX_DEPTH = 20;
export const MAX_NODES = 500;
export const MAX_REFRESH_SECONDS = 86_400;
export const MAX_PARAMETERS = 50;
export const SCHEMA_VERSION = 1;
export const SESSION_ID = 'Session';
export const LOCATION_ID = 'Location';
export const DEFAULT_ROOT_ID = 'view-root';
export const DEFAULT_ROOT_TYPE = 'flex-container';
export const CUSTOM_REST_METHODS: readonly string[] = ['GET', 'POST', 'PUT', 'DELETE'];

/** Members of `Properties` that are not widget or layout properties. */
export const RESERVED_PROPERTIES: readonly string[] = ['Id', 'Type', 'Area'];

/**
 * Builder only members of `Properties` (docs/views.md, "Layout"): never passed to the widget. `DisplayLabel` is the name the
 * Explorer shows for a node (ids are immutable, the label is free text).
 */
export const BUILDER_PROPERTIES: readonly string[] = ['DisplayLabel'];

/** Session fields (docs/views.md, "Bindings"), source only. */
export const SESSION_FIELDS: Readonly<Record<string, BaseType>> = {
  username: 'STRING',
  realm: 'STRING',
  roles: 'JSON',
  locale: 'STRING',
};

/**
 * Location fields (docs/navigation.md, "The `NAVIGATE` data source"), source only: in a layout they describe the current page. `params` has a sub
 * path per parameter (`params.assetId`).
 */
export const LOCATION_FIELDS: Readonly<Record<string, BaseType>> = {
  view: 'STRING',
  params: 'JSON',
  title: 'STRING',
};

/**
 * Events of the `View` area (docs/views.md, "Events"): `Loaded` after the load, `ParametersChanged` after the parameter
 * values changed from outside (a navigation to the same view with other parameters). Same names as the runtime's
 * `VIEW_LOADED` / `VIEW_PARAMETERS_CHANGED`.
 */
export const VIEW_EVENTS: readonly string[] = ['Loaded', 'ParametersChanged'];
/** Services of the `View` area: none (navigation is the data source type `NAVIGATE`, docs/navigation.md, "The `NAVIGATE` data source"). */
export const VIEW_SERVICES: readonly string[] = [];

/** Where a layout property applies: under any parent, under one kind of container, or on the root only (`Fill`). */
export type LayoutParent = 'any' | 'flex-container' | 'grid-container' | 'absolute-container' | 'root';

export interface LayoutPropertyDef {
  /** Base type for binding; `ANY` where both numbers and CSS strings are accepted. */
  baseType: BaseType;
  appliesUnder: LayoutParent;
  /** Only `Visible` may be the target of a binding (docs/views.md, "Layout"). */
  bindable: boolean;
}

/** Reserved layout properties of a child node (docs/views.md, "Layout"); never passed to the widget. */
export const LAYOUT_PROPERTIES: Readonly<Record<string, LayoutPropertyDef>> = {
  Width: { baseType: 'ANY', appliesUnder: 'any', bindable: false },
  Height: { baseType: 'ANY', appliesUnder: 'any', bindable: false },
  Visible: { baseType: 'BOOLEAN', appliesUnder: 'any', bindable: true },
  FlexGrow: { baseType: 'NUMBER', appliesUnder: 'flex-container', bindable: false },
  FlexShrink: { baseType: 'NUMBER', appliesUnder: 'flex-container', bindable: false },
  AlignSelf: { baseType: 'STRING', appliesUnder: 'flex-container', bindable: false },
  GridColumn: { baseType: 'NUMBER', appliesUnder: 'grid-container', bindable: false },
  GridRow: { baseType: 'NUMBER', appliesUnder: 'grid-container', bindable: false },
  GridColumnSpan: { baseType: 'NUMBER', appliesUnder: 'grid-container', bindable: false },
  GridRowSpan: { baseType: 'NUMBER', appliesUnder: 'grid-container', bindable: false },
  Left: { baseType: 'NUMBER', appliesUnder: 'absolute-container', bindable: false },
  Top: { baseType: 'NUMBER', appliesUnder: 'absolute-container', bindable: false },
  ZIndex: { baseType: 'NUMBER', appliesUnder: 'absolute-container', bindable: false },
  /** The page fills its host (slot, window, builder frame) instead of growing with its content. Root only. */
  Fill: { baseType: 'BOOLEAN', appliesUnder: 'root', bindable: false },
};

/** Layout properties to set; `undefined` or `null` removes a property (back to its default). */
export type LayoutPatch = Record<string, unknown>;

// ---------------------------------------------------------------------------------------------------------------
// JSON helpers

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
export { hasOwn };

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/** True for a value that survives `JSON.stringify` / `JSON.parse` unchanged (finite numbers, plain objects). */
export function isJsonValue(value: unknown, depth = 0): boolean {
  if (depth > 64) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((v) => isJsonValue(v, depth + 1));
  if (isPlainObject(value)) return Object.values(value).every((v) => v !== undefined && isJsonValue(v, depth + 1));
  return false;
}

/** Deep equality of JSON values (member order ignored). */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => jsonEqual(v, b[i]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    return ka.every((k) => hasOwn(b, k) && jsonEqual(a[k], b[k]));
  }
  return false;
}

/** A deep copy of a JSON value. */
export function cloneJson<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Freezes a value and everything under it, stopping at objects that are already frozen (so that a new document
 * built around shared, already frozen subtrees costs only its new parts).
 */
export function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value;
  for (const v of Object.values(value as object)) deepFreeze(v);
  return Object.freeze(value);
}

/** The first segment of a property path: `SelectedRow` of `SelectedRow.id`, `rows` of `rows[0].name`. */
export function headOfPath(path: string): string {
  const m = /^[^.[]*/.exec(path);
  return m ? m[0] : path;
}

/** The empty document the server stores for a view created without content. */
export function emptyContent(rootType = DEFAULT_ROOT_TYPE, rootId = DEFAULT_ROOT_ID): ViewContent {
  return {
    schemaVersion: 1,
    UI: { Properties: { Id: rootId, Type: rootType, Area: 'View' }, Widgets: [] },
    Data: {},
    DataBindings: [],
    Events: [],
  };
}

export function endpointKey(area: string, id: string, property: string): string {
  return `${area}\u0000${id}\u0000${property}`;
}

export function bindingSourceKey(b: Binding): string {
  return endpointKey(b.SourceArea, b.SourceId, b.SourceProperty);
}

export function bindingTargetKey(b: Binding): string {
  return endpointKey(b.TargetArea, b.TargetId, b.TargetProperty);
}

export function eventPairKey(e: EventLink): string {
  return `${e.TriggerArea}\u0000${e.TriggerId}\u0000${e.TriggerEvent}\u0001${e.HandlerArea}\u0000${e.HandlerId}\u0000${e.HandlerService}`;
}
