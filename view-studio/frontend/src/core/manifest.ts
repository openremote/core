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

/** Widget manifest helpers: value checks, defaults, parsing and locating server problem paths in JSON text. */
import { BASE_TYPES, PROPERTY_REFERENCE_KINDS, type BaseType, type PropertyDefinition, type PropertyReferenceKind, type WidgetManifest } from './types.js';

const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isBaseType(value: unknown): value is BaseType {
  return typeof value === 'string' && (BASE_TYPES as readonly string[]).includes(value);
}

/** ISO-8601 date or date-time string (the form the server accepts for DATETIME). */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

export function isDataTable(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(isPlainObject);
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 2 || !has(value, 'columns') || !has(value, 'rows')) return false;
  const { columns, rows } = value;
  return Array.isArray(columns) && Array.isArray(rows) && rows.every(isPlainObject)
    && columns.every((c) => isPlainObject(c) && typeof c['name'] === 'string'
      && Object.keys(c).every((k) => k === 'name' || k === 'baseType')
      && (c['baseType'] === undefined || isBaseType(c['baseType'])));
}

function isJsonValue(value: unknown, depth = 0): boolean {
  if (depth > 64) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((v) => isJsonValue(v, depth + 1));
  if (isPlainObject(value)) return Object.values(value).every((v) => isJsonValue(v, depth + 1));
  return false;
}

/** True if `value` matches `baseType` (docs/api.md: `null` always matches). */
export function valueMatchesBaseType(value: unknown, baseType: BaseType): boolean {
  if (value === null) return true;
  switch (baseType) {
    case 'STRING': return typeof value === 'string';
    case 'NUMBER': return typeof value === 'number' && Number.isFinite(value);
    case 'BOOLEAN': return typeof value === 'boolean';
    case 'DATETIME':
      return (typeof value === 'number' && Number.isFinite(value))
        || (typeof value === 'string' && ISO_DATE.test(value) && !Number.isNaN(Date.parse(value)));
    case 'DATATABLE': return isDataTable(value);
    case 'JSON': return isJsonValue(value);
    case 'ANY': return value !== undefined;
  }
}

/**
 * A usable manifest from untrusted JSON (best effort, for the preview and the test console): wrong members are
 * replaced by empty defaults. The server performs the real validation.
 */
export function normalizeManifest(raw: unknown, fallbackName = 'widget'): WidgetManifest {
  const m = isPlainObject(raw) ? raw : {};
  const properties: Record<string, PropertyDefinition> = {};
  if (isPlainObject(m['properties'])) {
    for (const [name, def] of Object.entries(m['properties'])) {
      if (!isPlainObject(def) || !isBaseType(def['baseType'])) continue;
      const p: PropertyDefinition = { baseType: def['baseType'] };
      if (typeof def['isBindingTarget'] === 'boolean') p.isBindingTarget = def['isBindingTarget'];
      if (typeof def['isBindingSource'] === 'boolean') p.isBindingSource = def['isBindingSource'];
      if (has(def, 'defaultValue')) p.defaultValue = def['defaultValue'];
      if (typeof def['localizable'] === 'boolean') p.localizable = def['localizable'];
      const editor = def['editor'];
      if (editor === 'text' || editor === 'number' || editor === 'toggle' || editor === 'color' || editor === 'select'
        || editor === 'code' || editor === 'columns' || editor === 'menu' || editor === 'state' || editor === 'theme') p.editor = editor;
      if (Array.isArray(def['options'])) p.options = def['options'];
      const references = def['references'];
      if ((PROPERTY_REFERENCE_KINDS as readonly unknown[]).includes(references) && (p.baseType === 'STRING' || p.baseType === 'JSON')) {
        p.references = references as PropertyReferenceKind;
      }
      properties[name] = p;
    }
  }
  const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const result: WidgetManifest = {
    name: typeof m['name'] === 'string' ? m['name'] : fallbackName,
    displayName: typeof m['displayName'] === 'string' ? m['displayName'] : fallbackName,
    category: typeof m['category'] === 'string' ? m['category'] : '',
    properties,
    events: names(m['events']),
    services: names(m['services']),
  };
  if (Array.isArray(m['localizationKeys'])) {
    result.localizationKeys = [...new Set(m['localizationKeys'].filter((k): k is string => typeof k === 'string' && isLocalizationKeyEntry(k)))];
  }
  if (typeof m['icon'] === 'string') result.icon = m['icon'];
  if (typeof m['isContainer'] === 'boolean') result.isContainer = m['isContainer'];
  if (typeof m['isFlexContainer'] === 'boolean') result.isFlexContainer = m['isFlexContainer'];
  const size = m['defaultSize'];
  if (isPlainObject(size) && typeof size['width'] === 'number' && typeof size['height'] === 'number') {
    result.defaultSize = { width: size['width'], height: size['height'] };
  }
  return result;
}

/** A localization key (the server's `LocalizationValidator.KEY`). */
export const LOCALIZATION_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

/** An entry of the manifest's `localizationKeys`: a key, or a prefix form `<key>.*`. */
export function isLocalizationKeyEntry(entry: string): boolean {
  return LOCALIZATION_KEY.test(entry.endsWith('.*') ? entry.slice(0, -2) : entry);
}

/**
 * The property names of a widget module's exported `manifest` literal, in source order (the order the author wrote
 * them in; the manifest JSON from the API comes back in the database's key order). Undefined when the module has no
 * such export.
 */
export function moduleManifestOrder(module: unknown): string[] | undefined {
  // A module namespace object is not a plain object (its prototype is null and it has a toStringTag).
  const m = typeof module === 'object' && module !== null ? (module as Record<string, unknown>)['manifest'] : undefined;
  const props = isPlainObject(m) ? m['properties'] : undefined;
  return isPlainObject(props) ? Object.keys(props) : undefined;
}

/**
 * The manifest with its properties in the author's order: the names of `order` first (the module's manifest
 * literal), then the others alphabetically. Without an order the properties are sorted alphabetically.
 */
export function orderProperties(manifest: WidgetManifest, order?: readonly string[]): WidgetManifest {
  const names = Object.keys(manifest.properties);
  const first = (order ?? []).filter((n, i, all) => names.includes(n) && all.indexOf(n) === i);
  const rest = names.filter((n) => !first.includes(n)).sort((a, b) => a.localeCompare(b));
  const sorted = [...first, ...rest];
  if (sorted.every((n, i) => names[i] === n)) return manifest;
  const properties: WidgetManifest['properties'] = {};
  for (const n of sorted) properties[n] = manifest.properties[n] as WidgetManifest['properties'][string];
  return { ...manifest, properties };
}

/** Initial property values: every `defaultValue` that is defined. */
export function defaultProps(manifest: WidgetManifest): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, def] of Object.entries(manifest.properties)) {
    if (def.defaultValue !== undefined) out[name] = def.defaultValue;
  }
  return out;
}

export interface ParseResult {
  ok: boolean;
  value?: unknown;
  error?: string;
}

export function parseJson(text: string): ParseResult {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Canonical form: the one formatter of the Manifest tab and of the generated block in widget.js

/** Order of the top level members (docs/api.md, Manifest). Unknown members follow in alphabetical order. */
export const MANIFEST_KEY_ORDER: readonly string[] = ['name', 'displayName', 'category', 'icon', 'isContainer',
  'isFlexContainer', 'defaultSize', 'properties', 'events', 'services'];
/** Order of the members of a property definition. Unknown members follow in alphabetical order. */
export const PROPERTY_KEY_ORDER: readonly string[] = ['baseType', 'isBindingTarget', 'isBindingSource', 'defaultValue',
  'localizable', 'editor', 'options'];
const SIZE_KEY_ORDER: readonly string[] = ['width', 'height'];

/** Plain UTF-16 code unit order (locale independent, so every browser and Node sort the same way). */
function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** `first` (those present, in that order), then every other key alphabetically. */
function orderedKeys(obj: Record<string, unknown>, first: readonly string[]): string[] {
  const own = Object.keys(obj);
  const lead = first.filter((k, i) => has(obj, k) && first.indexOf(k) === i);
  const leadSet = new Set(lead);
  return [...lead, ...own.filter((k) => !leadSet.has(k)).sort(compareKeys)];
}

function pick(obj: Record<string, unknown>, keys: readonly string[], value: (key: string, v: unknown) => unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = value(k, obj[k]);
  return out;
}

/** A JSON value with the members of every object sorted (values inside `defaultValue` and `options`). */
function sortedDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedDeep);
  if (!isPlainObject(value)) return value;
  return pick(value, Object.keys(value).sort(compareKeys), (_k, v) => sortedDeep(v));
}

/** Property names in the order of `manifest.properties` (the order of the text it was parsed from). */
export function propertyOrderOf(manifest: unknown): string[] {
  return isPlainObject(manifest) && isPlainObject(manifest['properties']) ? Object.keys(manifest['properties']) : [];
}

/**
 * The canonical copy of a manifest:
 * - top level members in `MANIFEST_KEY_ORDER`, `defaultSize` as `width, height`, property definitions in
 *   `PROPERTY_KEY_ORDER`; unknown members after the known ones, alphabetically;
 * - the property entries in `propertyOrder` (names that are not present are ignored), then every other property
 *   alphabetically. Pass `propertyOrderOf(value)` to keep the order of the user's text; omit it for alphabetical;
 * - objects inside `defaultValue` and `options` with sorted members (their order cannot survive the server's `jsonb`
 *   storage, so it is never taken from the input); array order is always kept.
 * A value that is not an object (invalid JSON for a manifest) is returned unchanged. As in every JavaScript object,
 * integer-like member names ("0", "12") would come first; the manifest patterns never allow them.
 */
export function canonicalManifest(value: unknown, propertyOrder: readonly string[] = []): unknown {
  if (!isPlainObject(value)) return value;
  return pick(value, orderedKeys(value, MANIFEST_KEY_ORDER), (key, v) => {
    if (key === 'defaultSize') return isPlainObject(v) ? pick(v, orderedKeys(v, SIZE_KEY_ORDER), (_k, x) => sortedDeep(x)) : v;
    if (key === 'properties') {
      if (!isPlainObject(v)) return v;
      return pick(v, orderedKeys(v, propertyOrder), (_name, def) => (isPlainObject(def)
        ? pick(def, orderedKeys(def, PROPERTY_KEY_ORDER), (_k, x) => sortedDeep(x))
        : sortedDeep(def)));
    }
    return sortedDeep(v);
  });
}

/** The JSON text of the canonical manifest (two space indentation, no trailing newline). */
export function manifestJson(value: unknown, propertyOrder: readonly string[] = propertyOrderOf(value)): string {
  return JSON.stringify(canonicalManifest(value, propertyOrder), null, 2);
}

/**
 * The manifest as the Manifest tab shows it: the canonical JSON plus a trailing newline. `propertyOrder` defaults to
 * the order of `manifest.properties`; for a manifest that comes from the server pass `serverPropertyOrder`.
 */
export function formatManifest(manifest: unknown, propertyOrder: readonly string[] = propertyOrderOf(manifest)): string {
  return `${manifestJson(manifest, propertyOrder)}\n`;
}

// ---------------------------------------------------------------------------------------------------------------
// Locating a server problem path (`manifest.properties.title.baseType`, `manifest.services[1]`) in JSON text

export type PathSegment = string | number;

/** `manifest.properties.title.baseType` to `['properties', 'title', 'baseType']` (the `manifest` prefix dropped). */
export function parseProblemPath(path: string, root = 'manifest'): PathSegment[] | undefined {
  if (path !== root && !path.startsWith(`${root}.`) && !path.startsWith(`${root}[`)) return undefined;
  const rest = path.substring(root.length);
  const out: PathSegment[] = [];
  const re = /\.([^.[\]]+)|\[(\d+)\]/g;
  let m: RegExpExecArray | null;
  let consumed = 0;
  while ((m = re.exec(rest)) !== null) {
    if (m.index !== consumed) return out;
    consumed = m.index + m[0].length;
    if (m[1] !== undefined) out.push(m[1]);
    else if (m[2] !== undefined) out.push(Number(m[2]));
  }
  return out;
}

interface JsonNode {
  start: number;
  end: number;
  members?: Map<string, { keyStart: number; keyEnd: number; value: JsonNode }>;
  items?: JsonNode[];
}

/** A tiny position tracking JSON parser; undefined for invalid JSON. */
function parseJsonTree(text: string): JsonNode | undefined {
  let pos = 0;
  const ws = (): void => { while (pos < text.length && /\s/.test(text.charAt(pos))) pos++; };
  const fail = (): never => { throw new Error('invalid'); };
  const str = (): void => {
    if (text.charAt(pos) !== '"') fail();
    pos++;
    while (pos < text.length && text.charAt(pos) !== '"') pos += text.charAt(pos) === '\\' ? 2 : 1;
    if (pos >= text.length) fail();
    pos++;
  };
  const value = (): JsonNode => {
    ws();
    const start = pos;
    const c = text.charAt(pos);
    if (c === '{') {
      pos++;
      const members = new Map<string, { keyStart: number; keyEnd: number; value: JsonNode }>();
      ws();
      if (text.charAt(pos) === '}') { pos++; return { start, end: pos, members }; }
      for (;;) {
        ws();
        const keyStart = pos;
        str();
        const keyEnd = pos;
        const key = JSON.parse(text.substring(keyStart, keyEnd)) as string;
        ws();
        if (text.charAt(pos) !== ':') fail();
        pos++;
        members.set(key, { keyStart, keyEnd, value: value() });
        ws();
        if (text.charAt(pos) === ',') { pos++; continue; }
        if (text.charAt(pos) === '}') { pos++; return { start, end: pos, members }; }
        fail();
      }
    }
    if (c === '[') {
      pos++;
      const items: JsonNode[] = [];
      ws();
      if (text.charAt(pos) === ']') { pos++; return { start, end: pos, items }; }
      for (;;) {
        items.push(value());
        ws();
        if (text.charAt(pos) === ',') { pos++; continue; }
        if (text.charAt(pos) === ']') { pos++; return { start, end: pos, items }; }
        fail();
      }
    }
    if (c === '"') { str(); return { start, end: pos }; }
    const m = /^(-?\d+(\.\d+)?([eE][+-]?\d+)?|true|false|null)/.exec(text.substring(pos, pos + 64));
    if (!m) fail();
    pos += (m as RegExpExecArray)[0].length;
    return { start, end: pos };
  };
  try {
    const root = value();
    ws();
    return pos === text.length ? root : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Offsets of the deepest existing node on `path` in the JSON `text` (the member key when the last segment names a
 * member); undefined for invalid JSON. A missing member resolves to its parent, so a problem is never lost.
 */
export function locateJsonPath(text: string, path: readonly PathSegment[]): { start: number; end: number } | undefined {
  const root = parseJsonTree(text);
  if (!root) return undefined;
  let node = root;
  let range = { start: root.start, end: Math.min(root.end, root.start + 1) };
  for (const seg of path) {
    if (typeof seg === 'number' && node.items && node.items[seg]) {
      node = node.items[seg] as JsonNode;
      range = { start: node.start, end: node.end };
    } else if (typeof seg === 'string' && node.members?.has(seg)) {
      const member = node.members.get(seg) as { keyStart: number; keyEnd: number; value: JsonNode };
      node = member.value;
      range = { start: member.keyStart, end: member.keyEnd };
    } else {
      break;
    }
  }
  return range;
}

/** 1-based line and column of an offset. */
export function positionAt(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) { line++; lineStart = i + 1; }
  }
  return { line, column: offset - lineStart + 1 };
}
