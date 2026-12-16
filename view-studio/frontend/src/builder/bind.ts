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
 * Drag to bind (docs/views.md, "The View Builder") as pure functions: what can be dragged (data outputs, view parameters, session fields,
 * widget source properties, events), which widgets accept a drag, the sub paths a popover offers, the compatible
 * targets and services at a drop point, and the binding or event link a choice creates. The canvas and the
 * "Configure bindings" dialog use the same functions.
 */
import { baseTypeOf, type BaseType } from '../core/base-types.js';
import {
  compatibleTargets, endpointsOf, headOfPath, isPlainObject, manifestOf, outputOf, sourceTypeOf,
  type ActionEndpoint, type Area, type Candidate, type Catalog, type NewBinding, type NewEvent, type ViewDocument,
} from './model/index.js';

/** A bindable value being dragged. */
export interface ValueDrag {
  kind: 'value';
  area: Area;
  id: string;
  /** Root property (`rows`, `SelectedRow`, a parameter or session field name). */
  property: string;
  baseType: BaseType;
  label: string;
}

/** An event being dragged (widget event or data source event). */
export interface EventDrag {
  kind: 'event';
  area: Area;
  id: string;
  event: string;
  label: string;
}

export type BindDrag = ValueDrag | EventDrag;

/** One way to read a dragged value: the whole value or a single field (a sub path). */
export interface PathOption {
  /** Full source property path: `rows`, `rows[0].name`, `SelectedRow.id`, `values.temperature`. */
  path: string;
  /** Base type recorded as `SourceBaseType`: the declared type for the whole value, ANY for a field. */
  baseType: BaseType;
  label: string;
  whole: boolean;
  /** Base type of the field when known (shown next to it; the binding still records ANY for a sub path). */
  fieldType?: BaseType;
}

/** A known field of a DATATABLE or JSON value, with its base type when known. */
export interface FieldInfo {
  name: string;
  baseType?: BaseType;
}

/**
 * Fields loaded on request ("Load fields" in the popover and the column editor): for an `ASSET_ATTRIBUTES` source,
 * the attributes of an asset it would show; for an `ASSET_QUERY`, the fields of its first row; by data source key.
 */
export type LoadedFields = Readonly<Record<string, readonly FieldInfo[] | undefined>>;

/** Sample outputs of data sources (from a test run or live data), by data source key and output name. */
export type SampleOutputs = Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>;

function rowsOf(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(isPlainObject);
  if (isPlainObject(value) && Array.isArray(value['rows'])) return (value['rows'] as unknown[]).filter(isPlainObject);
  return [];
}

/** Field names of a sample value: the columns of a table (first 20 rows) or the members of an object. */
export function fieldsOfValue(value: unknown, baseType: BaseType): string[] {
  const out: string[] = [];
  const add = (k: string): void => { if (!out.includes(k)) out.push(k); };
  if (baseType === 'DATATABLE' || Array.isArray(value)) {
    if (isPlainObject(value) && Array.isArray(value['columns'])) {
      for (const c of value['columns'] as unknown[]) if (isPlainObject(c) && typeof c['name'] === 'string') add(c['name']);
    }
    for (const row of rowsOf(value).slice(0, 20)) Object.keys(row).forEach(add);
  } else if (isPlainObject(value)) {
    Object.keys(value).forEach(add);
  }
  return out.filter((k) => /^[A-Za-z0-9_-]+$/.test(k));
}

/** Field names with their types, from a sample value: the first non-empty value of each column or member. */
export function fieldInfoOfValue(value: unknown, baseType: BaseType): FieldInfo[] {
  const names = fieldsOfValue(value, baseType);
  const rows = baseType === 'DATATABLE' || Array.isArray(value) ? rowsOf(value).slice(0, 20) : isPlainObject(value) ? [value] : [];
  return names.map((name) => {
    const v = rows.map((r) => r[name]).find((x) => x !== undefined && x !== null);
    const t = v === undefined ? undefined : baseTypeOf(v);
    return t && t !== 'ANY' ? { name, baseType: t } : { name };
  });
}

/** Types of the fields the data source descriptors name (`rows` of an asset query, `asset`, `live`, data points). */
const DESCRIPTOR_FIELD_TYPES: Readonly<Record<string, BaseType>> = {
  id: 'STRING', name: 'STRING', type: 'STRING', parentId: 'STRING', createdOn: 'DATETIME', timestamp: 'DATETIME',
};

/**
 * Base type of an OpenRemote attribute from its value type name (`number`, `positiveInteger`, `text`, `boolean`,
 * `timestamp`, `GEO_JSONPoint`, ...), else from its value.
 */
export function attributeBaseType(valueType: unknown, value: unknown): BaseType | undefined {
  const t = typeof valueType === 'string' ? valueType : '';
  if (/^(timestamp|dateAndTime|timestampISO8601|datetime)$/i.test(t)) return 'DATETIME';
  if (/boolean/i.test(t)) return 'BOOLEAN';
  if (/(number|integer|long|double|float|percentage|byte|direction)/i.test(t) && !/array/i.test(t)) return 'NUMBER';
  if (/^(text|string|email|uuid|assetID|hostOrIPAddress|hostname|ipAddress|colourRGB|HTTP_URL|WS_URL|URL)$/i.test(t)) return 'STRING';
  if (t) return 'JSON';
  const b = value === undefined || value === null ? undefined : baseTypeOf(value);
  return b === 'ANY' ? undefined : b;
}

/** Attribute names and types of an asset (`GET /asset/{id}`: `attributes` is a map of name to attribute). */
export function attributeFieldsOf(asset: unknown): FieldInfo[] {
  if (!isPlainObject(asset) || !isPlainObject(asset['attributes'])) return [];
  const out: FieldInfo[] = [];
  for (const [name, a] of Object.entries(asset['attributes'])) {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) continue;
    const attr = isPlainObject(a) ? a : {};
    const t = attributeBaseType(attr['type'], attr['value']);
    out.push(t ? { name, baseType: t } : { name });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : [];
}

/**
 * Known fields of a source endpoint, with their base types when known: the descriptor's fields of a data output,
 * attribute names from the source's configuration, the fields of a sample value (test run or live data), fields
 * loaded on request (the attributes of an asset for `ASSET_ATTRIBUTES`), and for a widget's source property (such
 * as a table's `SelectedRow`) the fields of the table data bound into that widget.
 */
export function knownFieldInfo(doc: ViewDocument, catalog: Catalog, area: Area, id: string, property: string,
  samples: SampleOutputs = {}, loaded: LoadedFields = {}, depth = 0): FieldInfo[] {
  const out: FieldInfo[] = [];
  const add = (list: readonly (string | FieldInfo)[]): void => {
    for (const f of list) {
      const info = typeof f === 'string' ? { name: f } : f;
      const have = out.find((x) => x.name === info.name);
      if (!have) out.push({ ...info });
      else if (!have.baseType && info.baseType) have.baseType = info.baseType;
    }
  };
  if (area === 'Data') {
    const def = doc.content.Data[id];
    const d = def ? sourceTypeOf(catalog, def.SourceType) : undefined;
    const o = d ? outputOf(d, property) : undefined;
    if (!def || !o) return out;
    if (o.fields) add(o.fields.map((name) => (DESCRIPTOR_FIELD_TYPES[name] ? { name, baseType: DESCRIPTOR_FIELD_TYPES[name] } : { name })));
    const attributes = strings(def.Config['attributes']);
    const assetFields = def.SourceType === 'ASSET_ATTRIBUTES' && (property === 'values' || property === 'live');
    if (def.SourceType === 'ASSET_QUERY' && property === 'rows') add(attributes);
    if (assetFields) add(attributes);
    const sample = samples[id]?.[property];
    if (sample !== undefined && sample !== null) add(fieldInfoOfValue(sample, o.baseType));
    const extra = loaded[id];
    // "Load fields" of an asset query: the fields of its first row (descriptor fields and attribute columns).
    if (def.SourceType === 'ASSET_QUERY' && property === 'rows' && extra) add(extra);
    if (assetFields && extra) {
      // Only the configured attributes when the source is limited to some.
      add(attributes.length ? extra.filter((f) => attributes.includes(f.name)) : extra);
    }
    return out;
  }
  if (area === 'Location' && property === 'params') {
    // The parameters a page could have: those of the views the builder knows (a layout shows any of them).
    for (const v of Object.values(catalog.views ?? {})) {
      add(Object.entries(v.parameters).map(([name, p]) => ({ name, baseType: p.baseType })));
    }
    return out;
  }
  if (area === 'UI' && depth < 4) {
    // The fields of the table this widget shows: sources bound to its DATATABLE targets.
    const node = doc.content.UI && findNode(doc, id);
    const m = node ? manifestOf(catalog, node.Properties.Type) : undefined;
    const prop = m?.properties[property];
    if (!m || !prop || (prop.baseType !== 'JSON' && prop.baseType !== 'DATATABLE')) return out;
    for (const b of doc.content.DataBindings) {
      if (b.TargetArea !== 'UI' || b.TargetId !== id) continue;
      const target = m.properties[b.TargetProperty];
      if (target?.baseType !== 'DATATABLE' || headOfPath(b.SourceProperty) !== b.SourceProperty) continue;
      add(knownFieldInfo(doc, catalog, b.SourceArea, b.SourceId, b.SourceProperty, samples, loaded, depth + 1));
    }
  }
  return out;
}

/** Names of the known fields (see `knownFieldInfo`). */
export function knownFields(doc: ViewDocument, catalog: Catalog, area: Area, id: string, property: string,
  samples: SampleOutputs = {}, loaded: LoadedFields = {}): string[] {
  return knownFieldInfo(doc, catalog, area, id, property, samples, loaded).map((f) => f.name);
}

/** Where the asset of an `ASSET_ATTRIBUTES` source comes from, as far as the builder can tell without running it. */
export type AssetOrigin =
  | { kind: 'asset'; assetId: string }
  /** The first asset of an asset query (the source's `assetId` is fed from that query, directly or through a table). */
  | { kind: 'query'; key: string };

/**
 * The asset whose attributes an `ASSET_ATTRIBUTES` source would show: `Config.assetId` or a `Parameters` default,
 * a test value typed in the Data panel, a view parameter default, or, when `assetId` is bound from an asset query
 * (its rows directly, or a widget such as a table that shows those rows, `SelectedRow.id`), that query.
 */
export function assetOriginOf(doc: ViewDocument, key: string, testInputs: Readonly<Record<string, string>> = {}): AssetOrigin | undefined {
  const def = doc.content.Data[key];
  if (!def || def.SourceType !== 'ASSET_ATTRIBUTES') return undefined;
  const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const binding = doc.content.DataBindings.find((b) => b.TargetArea === 'Data' && b.TargetId === key && b.TargetProperty === 'Parameters.assetId');
  if (!binding) {
    const fixed = text(def.Parameters?.['assetId']) || text(def.Config['assetId']) || text(testInputs['assetId']);
    return fixed ? { kind: 'asset', assetId: fixed } : undefined;
  }
  const isQuery = (k: string): boolean => doc.content.Data[k]?.SourceType === 'ASSET_QUERY';
  if (binding.SourceArea === 'Data' && isQuery(binding.SourceId)) return { kind: 'query', key: binding.SourceId };
  if (binding.SourceArea === 'View') {
    const d = text(doc.parameters[binding.SourceProperty]?.default);
    if (d) return { kind: 'asset', assetId: d };
  }
  if (binding.SourceArea === 'UI') {
    const feed = doc.content.DataBindings.find((b) => b.TargetArea === 'UI' && b.TargetId === binding.SourceId && b.SourceArea === 'Data'
      && isQuery(b.SourceId) && headOfPath(b.SourceProperty) === 'rows');
    if (feed) return { kind: 'query', key: feed.SourceId };
  }
  const typed = text(testInputs['assetId']);
  return typed ? { kind: 'asset', assetId: typed } : undefined;
}

function findNode(doc: ViewDocument, id: string): { Properties: { Type: string } } | undefined {
  const stack = [doc.content.UI];
  while (stack.length) {
    const n = stack.pop()!;
    if (n.Properties.Id === id) return n;
    stack.push(...n.Widgets);
  }
  return undefined;
}

/**
 * The ways a dragged value can be bound: always the whole value; for DATATABLE a field of the first row
 * (`rows[0].name`) and for JSON or ANY a member (`SelectedRow.id`), for every known field. Fields are recorded as
 * ANY (their runtime type decides the conversion); the known type is kept in `fieldType` for display.
 */
export function pathOptions(v: ValueDrag, fields: readonly (string | FieldInfo)[]): PathOption[] {
  const out: PathOption[] = [{ path: v.property, baseType: v.baseType, label: `${v.property} (whole value)`, whole: true }];
  const infos = fields.map((f) => (typeof f === 'string' ? { name: f } : f));
  const option = (path: string, label: string, f: FieldInfo): PathOption => {
    const o: PathOption = { path, baseType: 'ANY', label, whole: false };
    if (f.baseType) o.fieldType = f.baseType;
    return o;
  };
  if (v.baseType === 'DATATABLE') {
    for (const f of infos) out.push(option(`${v.property}[0].${f.name}`, `first row . ${f.name}`, f));
  } else if (v.baseType === 'JSON' || v.baseType === 'ANY') {
    for (const f of infos) out.push(option(`${v.property}.${f.name}`, `. ${f.name}`, f));
  }
  return out;
}

/** A sub path typed by the user: `field`, `a.b`, `[0].x` relative to the dragged property. */
export function customPath(v: ValueDrag, text: string): PathOption | undefined {
  const t = text.trim().replace(/^\./, '');
  if (t === '') return undefined;
  const path = t.startsWith('[') ? `${v.property}${t}` : `${v.property}.${t}`;
  if (!/^[A-Za-z0-9_-]+(\[[0-9]{1,9}\])*(\.[A-Za-z0-9_-]+(\[[0-9]{1,9}\])*)*$/.test(path) || path.length > 255) return undefined;
  return { path, baseType: 'ANY', label: path, whole: false };
}

function ref(v: ValueDrag, path: PathOption | undefined): { area: Area; id: string; property: string; baseType: BaseType } {
  const p = path ?? { path: v.property, baseType: v.baseType };
  return { area: v.area, id: v.id, property: p.path, baseType: p.baseType };
}

/** Compatible targets of a value (whole value unless `path` is given). */
export function targetsFor(doc: ViewDocument, catalog: Catalog, v: ValueDrag, path?: PathOption): Candidate[] {
  return compatibleTargets(ref(v, path), catalog, doc);
}

/** Compatible target properties on one widget (`isBindingTarget`, conversion not "no"). */
export function targetsOnWidget(doc: ViewDocument, catalog: Catalog, v: ValueDrag, widgetId: string, path?: PathOption): Candidate[] {
  return targetsFor(doc, catalog, v, path).filter((c) => c.area === 'UI' && c.id === widgetId);
}

/** Compatible inputs (`Parameters.<name>`) of one data source. */
export function targetsOnData(doc: ViewDocument, catalog: Catalog, v: ValueDrag, key: string, path?: PathOption): Candidate[] {
  return targetsFor(doc, catalog, v, path).filter((c) => c.area === 'Data' && c.id === key);
}

/** Compatible view parameters. */
export function targetsOnParameters(doc: ViewDocument, catalog: Catalog, v: ValueDrag, path?: PathOption): Candidate[] {
  return targetsFor(doc, catalog, v, path).filter((c) => c.area === 'View');
}

/** Services of a widget or a data source (event drags). */
export function servicesOn(doc: ViewDocument, catalog: Catalog, area: Area, id: string): ActionEndpoint[] {
  return endpointsOf(doc, catalog).services.filter((s) => s.area === area && s.id === id);
}

/**
 * Widgets highlighted while a drag is over the canvas: for a value, widgets with at least one compatible target
 * for the whole value (sub paths are offered in the popover); for an event, widgets with at least one service.
 * The widget that owns the dragged property or event is included when it qualifies.
 */
export function acceptingWidgets(doc: ViewDocument, catalog: Catalog, drag: BindDrag): Set<string> {
  if (drag.kind === 'event') {
    return new Set(endpointsOf(doc, catalog).services.filter((s) => s.area === 'UI').map((s) => s.id));
  }
  return new Set(targetsFor(doc, catalog, drag).filter((c) => c.area === 'UI').map((c) => c.id));
}

/**
 * Types a value may be delivered as to a target of base type ANY ("deliver as"): unchanged (ANY), or a concrete
 * type the source converts to. Other targets get their own type only.
 */
export function deliverAsOptions(sourceType: BaseType, target: Candidate, conversion: Catalog['conversion']): BaseType[] {
  if (target.baseType !== 'ANY') return [target.baseType];
  const out: BaseType[] = ['ANY'];
  for (const t of ['NUMBER', 'STRING', 'BOOLEAN', 'JSON'] as const) if (conversion(sourceType, t) !== 'no') out.push(t);
  return out;
}

/** The binding a popover choice creates. */
export function bindingFor(v: ValueDrag, path: PathOption, target: Candidate, deliverAs?: BaseType): NewBinding {
  return {
    SourceArea: v.area, SourceId: v.id, SourceProperty: path.path, SourceBaseType: path.baseType,
    TargetArea: target.area, TargetId: target.id, TargetProperty: target.property,
    TargetBaseType: target.baseType === 'ANY' && deliverAs ? deliverAs : target.baseType,
  };
}

/** The event link a popover choice creates. */
export function eventLinkFor(e: EventDrag, service: ActionEndpoint): NewEvent {
  return {
    TriggerArea: e.area, TriggerId: e.id, TriggerEvent: e.event,
    HandlerArea: service.area, HandlerId: service.id, HandlerService: service.name,
  };
}

/** Readable text of an endpoint for lists ("Data table data-table-1 . Data", "Machines . rows"). */
export function endpointText(doc: ViewDocument, catalog: Catalog, area: Area, id: string, property: string): string {
  switch (area) {
    case 'UI': {
      const n = findNode(doc, id);
      const m = n ? manifestOf(catalog, n.Properties.Type) : undefined;
      const label = (n as { Properties: Record<string, unknown> } | undefined)?.Properties['DisplayLabel'];
      return `${typeof label === 'string' && label ? label : id}${m ? ` (${m.displayName})` : ''} . ${property}`;
    }
    case 'Data': return `${id} . ${property}`;
    case 'View': return `parameter ${property}`;
    case 'Location': return `location . ${property}`;
    default: return `session . ${property}`;
  }
}
