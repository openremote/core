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
 * Descriptors of the data source types (docs/views.md, "Data sources"; `NAVIGATE`: docs/navigation.md, "The `NAVIGATE` data source"), as data: configuration fields, bindable parameters,
 * outputs with their base types, events and services. The runtime, the builder UI and the validator import this one
 * table. Pure TypeScript, no DOM.
 */
import type { BaseType } from '../../core/base-types.js';
import type { DataSourceDef, SourceType } from './content.js';
import { isPlainObject } from './content.js';

export type ConfigFieldKind = 'string' | 'string[]' | 'boolean' | 'integer' | 'datetime' | 'select' | 'json';

export interface ConfigFieldDescriptor {
  name: string;
  kind: ConfigFieldKind;
  required?: boolean;
  default?: unknown;
  options?: readonly string[];
  description: string;
}

export interface ParameterDescriptor {
  name: string;
  baseType: BaseType;
  /** Without a value (binding, `Parameters` default or `Config`) the source stays idle (docs/views.md, "Data sources"). */
  required: boolean;
  /** The `Config` member the parameter falls back to. */
  config?: string;
  /** `NAVIGATE`: the literal `Config.params.<name>` the parameter falls back to. */
  literal?: string;
  description: string;
}

export interface OutputDescriptor {
  name: string;
  baseType: BaseType;
  /** Known columns (DATATABLE) or members (JSON); offered as sub paths by drag to bind. */
  fields?: readonly string[];
  description: string;
}

export interface DataSourceTypeDescriptor {
  type: SourceType;
  label: string;
  config: readonly ConfigFieldDescriptor[];
  parameters: readonly ParameterDescriptor[];
  /** `CUSTOM_REST`: any parameter name is accepted (path placeholder, query entry or body member). */
  anyParameter: boolean;
  outputs: readonly OutputDescriptor[];
  events: readonly string[];
  services: readonly string[];
  /** False for `ATTRIBUTE_WRITE`: it runs only through an event link, never on `AutoLoad` or a timer. */
  autoExecute: boolean;
  /** Supports `LiveWebSocket`. */
  live: boolean;
}

/** Outputs, events and services every type has (docs/views.md, "Data sources"). */
export const COMMON_OUTPUTS: readonly OutputDescriptor[] = [
  { name: 'loading', baseType: 'BOOLEAN', description: 'true while a call is in flight' },
  { name: 'error', baseType: 'STRING', description: 'message of the last failure, empty when fine' },
  { name: 'loadedAt', baseType: 'DATETIME', description: 'time of the last successful call' },
];
export const COMMON_EVENTS: readonly string[] = ['Loaded', 'Failed'];
export const COMMON_SERVICES: readonly string[] = ['Execute'];

const ASSET_ID: ParameterDescriptor = { name: 'assetId', baseType: 'STRING', required: true, config: 'assetId',
  description: 'asset id' };
const ATTRIBUTE_NAME: ParameterDescriptor = { name: 'attributeName', baseType: 'STRING', required: true,
  config: 'attributeName', description: 'attribute name' };

function type(d: Omit<DataSourceTypeDescriptor, 'events' | 'services'> & { outputs: readonly OutputDescriptor[] }):
  DataSourceTypeDescriptor {
  return Object.freeze({ ...d, outputs: [...d.outputs, ...COMMON_OUTPUTS], events: COMMON_EVENTS, services: COMMON_SERVICES });
}

export const DATA_SOURCE_TYPES: Readonly<Record<SourceType, DataSourceTypeDescriptor>> = Object.freeze({
  ASSET_QUERY: type({
    type: 'ASSET_QUERY',
    label: 'Asset query',
    config: [
      { name: 'assetTypes', kind: 'string[]', default: [], description: 'asset types to include (empty = all)' },
      { name: 'parentId', kind: 'string', description: 'only children of this asset' },
      { name: 'recursive', kind: 'boolean', default: false, description: 'include all descendants of the parent' },
      { name: 'namePattern', kind: 'string', description: 'name to match (case insensitive)' },
      { name: 'nameMatch', kind: 'select', default: 'contains', options: ['contains', 'exact', 'startsWith'], description: 'how the name pattern matches' },
      { name: 'attributes', kind: 'string[]', default: [], description: 'attribute columns (empty = none)' },
      { name: 'orderBy', kind: 'select', default: '', options: ['', 'name', 'createdOn'], description: 'sort order of the platform (empty = its own order)' },
      { name: 'orderDescending', kind: 'boolean', default: false, description: 'sort descending' },
      { name: 'limit', kind: 'integer', description: 'maximum number of assets' },
      { name: 'where', kind: 'json', description: 'rows kept in the browser: {attribute, op, value} or a list (all must hold); op eq ne lt lte gt gte contains' },
      // Absent means true (docs/views.md, "Data sources"); the builder shows it under Behaviour, not with the query fields.
      { name: 'live', kind: 'boolean', default: true,
        description: 'the attribute columns follow value changes over the event connection (results up to 500 assets)' },
    ],
    parameters: [
      { name: 'parentId', baseType: 'STRING', required: false, config: 'parentId', description: 'parent asset id' },
      { name: 'assetType', baseType: 'STRING', required: false, config: 'assetTypes', description: 'one asset type' },
      { name: 'namePattern', baseType: 'STRING', required: false, config: 'namePattern', description: 'name to match (Config.nameMatch)' },
    ],
    anyParameter: false,
    outputs: [
      { name: 'rows', baseType: 'DATATABLE', fields: ['id', 'name', 'type', 'parentId', 'createdOn'],
        description: 'one row per asset, plus one column per selected attribute' },
      { name: 'count', baseType: 'NUMBER', description: 'number of rows' },
    ],
    autoExecute: true,
    live: false,
  }),
  ASSET_ATTRIBUTES: type({
    type: 'ASSET_ATTRIBUTES',
    label: 'Asset attributes',
    config: [
      { name: 'assetId', kind: 'string', description: 'asset id' },
      { name: 'attributes', kind: 'string[]', default: [], description: 'attributes to read (empty = all)' },
      { name: 'bufferSize', kind: 'integer', default: 300, description: 'rows kept in the live buffer' },
    ],
    parameters: [ASSET_ID],
    anyParameter: false,
    outputs: [
      { name: 'asset', baseType: 'JSON', fields: ['id', 'name', 'type'], description: 'the asset' },
      { name: 'values', baseType: 'JSON', description: 'attribute name to value (bind values.<attribute>)' },
      { name: 'rows', baseType: 'DATATABLE', fields: ['name', 'value', 'timestamp', 'type'],
        description: 'one row per attribute' },
      { name: 'live', baseType: 'DATATABLE', fields: ['timestamp'],
        description: 'rolling buffer of live values, newest last' },
      { name: 'lastEvent', baseType: 'JSON', description: 'the last attribute event' },
    ],
    autoExecute: true,
    live: true,
  }),
  ASSET_DATAPOINTS: type({
    type: 'ASSET_DATAPOINTS',
    label: 'Attribute history',
    config: [
      { name: 'assetId', kind: 'string', description: 'asset id' },
      { name: 'attributeName', kind: 'string', description: 'attribute name' },
      { name: 'lastMinutes', kind: 'integer', default: 60, description: 'period up to now, unless from / to are set' },
      { name: 'from', kind: 'datetime', description: 'start of the period' },
      { name: 'to', kind: 'datetime', description: 'end of the period' },
      { name: 'maxPoints', kind: 'integer', description: 'downsample to at most this many points' },
    ],
    parameters: [
      ASSET_ID,
      ATTRIBUTE_NAME,
      { name: 'from', baseType: 'DATETIME', required: false, config: 'from', description: 'start of the period' },
      { name: 'to', baseType: 'DATETIME', required: false, config: 'to', description: 'end of the period' },
    ],
    anyParameter: false,
    outputs: [
      { name: 'rows', baseType: 'DATATABLE', fields: ['timestamp', 'value'], description: 'data points, oldest first' },
      { name: 'count', baseType: 'NUMBER', description: 'number of points' },
    ],
    autoExecute: true,
    live: false,
  }),
  ATTRIBUTE_WRITE: type({
    type: 'ATTRIBUTE_WRITE',
    label: 'Attribute write',
    config: [
      { name: 'assetId', kind: 'string', description: 'asset id' },
      { name: 'attributeName', kind: 'string', description: 'attribute name' },
    ],
    parameters: [
      ASSET_ID,
      ATTRIBUTE_NAME,
      { name: 'value', baseType: 'ANY', required: false, description: 'the value to write' },
    ],
    anyParameter: false,
    outputs: [
      { name: 'result', baseType: 'JSON', description: 'response of the write' },
      { name: 'writtenAt', baseType: 'DATETIME', description: 'time of the last successful write' },
    ],
    autoExecute: false,
    live: false,
  }),
  // An action: no request; its parameters are the target view's (`parametersOf` with the known views).
  NAVIGATE: Object.freeze<DataSourceTypeDescriptor>({
    type: 'NAVIGATE',
    label: 'Navigate',
    config: [
      { name: 'view', kind: 'string', description: 'name of the view to open (in the slot of its layout)' },
      { name: 'replace', kind: 'boolean', default: false, description: 'replace the current history entry' },
      { name: 'target', kind: 'select', default: 'slot', options: ['slot'], description: 'where the view opens' },
      { name: 'params', kind: 'json', default: {}, description: 'parameter values {name: value} of the target view' },
      { name: 'url', kind: 'string', description: 'instead of a view: http, https, mailto, or a path starting with / or #' },
      { name: 'newTab', kind: 'boolean', default: false, description: 'open the URL in a new tab' },
      { name: 'back', kind: 'boolean', default: false, description: 'instead of a view or URL: one step back' },
    ],
    parameters: [],
    anyParameter: true,
    outputs: [
      { name: 'navigatedAt', baseType: 'DATETIME', description: 'time of the last completed navigation' },
      { name: 'error', baseType: 'STRING', description: 'message of the last failure, empty when fine' },
    ],
    events: ['Failed'],
    services: ['Execute'],
    autoExecute: false,
    live: false,
  }),
  CUSTOM_REST: type({
    type: 'CUSTOM_REST',
    label: 'Extension endpoint',
    config: [
      { name: 'path', kind: 'string', required: true, description: '/api/<realm>/..., may contain {name} placeholders' },
      { name: 'method', kind: 'select', default: 'GET', options: ['GET', 'POST', 'PUT', 'DELETE'], description: 'HTTP method' },
      { name: 'query', kind: 'json', default: {}, description: 'query parameters {name: value}' },
      { name: 'body', kind: 'json', description: 'request body (POST, PUT)' },
    ],
    parameters: [],
    anyParameter: true,
    outputs: [
      { name: 'result', baseType: 'JSON', description: 'the response' },
      { name: 'rows', baseType: 'DATATABLE', description: 'the response as a table, when it is one' },
      { name: 'status', baseType: 'NUMBER', description: 'HTTP status' },
    ],
    autoExecute: true,
    live: false,
  }),
});

/** Output of a type by name. */
export function outputOf(d: DataSourceTypeDescriptor, name: string): OutputDescriptor | undefined {
  return d.outputs.find((o) => o.name === name);
}

/** `{name}` placeholders of a `CUSTOM_REST` path. */
export function pathPlaceholders(path: unknown): string[] {
  if (typeof path !== 'string') return [];
  const out: string[] = [];
  // The runtime's placeholder pattern (runtime/data-sources.ts): a name of at most 63 characters.
  for (const m of path.matchAll(/\{([A-Za-z][A-Za-z0-9_]{0,62})\}/g)) {
    if (m[1] !== undefined && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/** What the builder knows about a view of the realm (for `NAVIGATE`: its parameters). */
export interface KnownView {
  viewType?: string;
  parameters: Readonly<Record<string, { baseType: BaseType; required?: boolean; default?: unknown }>>;
}

/**
 * The parameters a data source offers as binding targets: the type's own list, and for `CUSTOM_REST` the path
 * placeholders (required), the query entries and the names already present in `Parameters` (base type ANY). For
 * `NAVIGATE` the target view's declared parameters when `views` knows the view (required when the view marks them
 * required and gives no default), plus the names in `Config.params` and `Parameters`.
 */
export function parametersOf(def: Pick<DataSourceDef, 'SourceType' | 'Config' | 'Parameters'>,
  table: Readonly<Record<string, DataSourceTypeDescriptor>> = DATA_SOURCE_TYPES,
  views?: Readonly<Record<string, KnownView>>): ParameterDescriptor[] {
  const d = table[def.SourceType];
  if (!d) return [];
  if (!d.anyParameter) return [...d.parameters];
  const out: ParameterDescriptor[] = [...d.parameters];
  const add = (name: string, required: boolean, description: string): void => {
    if (!out.some((p) => p.name === name)) out.push({ name, baseType: 'ANY', required, description });
  };
  const config = isPlainObject(def.Config) ? def.Config : {};
  if (def.SourceType === 'NAVIGATE') {
    const view = typeof config['view'] === 'string' ? config['view'] : '';
    const target = view && views && Object.prototype.hasOwnProperty.call(views, view) ? views[view] : undefined;
    for (const [name, p] of Object.entries(target?.parameters ?? {})) {
      const required = p.required === true && (p.default === undefined || p.default === null || p.default === '');
      out.push({ name, baseType: p.baseType, required, literal: name, description: `parameter of ${view}` });
    }
    if (isPlainObject(config['params'])) for (const name of Object.keys(config['params'])) add(name, false, 'target parameter');
    if (isPlainObject(def.Parameters)) for (const name of Object.keys(def.Parameters)) add(name, false, 'target parameter');
    for (const p of out) if (p.literal === undefined && p.config === undefined) p.literal = p.name;
    return out;
  }
  for (const name of pathPlaceholders(config['path'])) add(name, true, `path placeholder {${name}}`);
  if (isPlainObject(config['query'])) for (const name of Object.keys(config['query'])) add(name, false, 'query entry');
  if (isPlainObject(def.Parameters)) for (const name of Object.keys(def.Parameters)) add(name, false, 'parameter');
  return out;
}
