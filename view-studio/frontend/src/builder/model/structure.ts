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
 * Client copy of the server's structural checks of a view: `ContentValidator.validate` (save) and
 * `ParametersValidator.validate`, same paths and messages, so that the builder knows before saving what the server
 * will answer. Kept line by line close to the Java code (view-studio/backend/.../validation/); differences are
 * listed in the comments marked "Difference".
 */
import { BASE_TYPES, conversion, type BaseType } from '../../core/base-types.js';
import {
  CUSTOM_REST_METHODS, DATA_SOURCE_KEY_PATTERN, EVENT_AREAS, EVENT_NAME_PATTERN, MAX_DEPTH, MAX_NODES,
  MAX_PARAMETERS, MAX_PROPERTY_PATH, MAX_REFRESH_SECONDS, NODE_ID_PATTERN, PARAMETER_NAME_PATTERN,
  PROPERTY_PATH_PATTERN, SCHEMA_VERSION, SESSION_ID, LOCATION_ID, SOURCE_AREAS, SOURCE_TYPES, TARGET_AREAS, WIDGET_NAME_PATTERN,
  isPlainObject,
} from './content.js';
import type { RuleCode } from './rules.js';

export interface StructureProblem {
  /** Server path, for example `content.DataBindings[0].TargetId`. */
  path: string;
  /** Server message, for example `unknown widget grid-1`. */
  message: string;
  /** The numbered rule that reports the same fact in user terms (the validator then shows that one instead). */
  covered?: RuleCode;
  bindingIndex?: number;
  eventIndex?: number;
  widgetId?: string;
  dataKey?: string;
}

export interface StructureOptions {
  /**
   * Realm of the view; `CUSTOM_REST` paths must start with `/api/<realm>/`. Difference: when absent, any single
   * realm segment is accepted (the server always knows the realm).
   */
  realm?: string;
  /** Names of the declared view parameters (the properties of the `View` area). */
  parameterNames: Iterable<string>;
}

const ROOT = 'content';
const MAX_DETAILS = 200;
const MAX_KEY_IN_PATH = 100;
const TOP_KEYS = new Set(['schemaVersion', 'UI', 'Data', 'DataBindings', 'Events']);
const NODE_KEYS = new Set(['Properties', 'Widgets']);
const SOURCE_KEYS = new Set(['Id', 'SourceType', 'Config', 'AutoLoad', 'LiveWebSocket', 'RefreshIntervalSec', 'Parameters']);
export const BINDING_MEMBERS: readonly string[] = ['Id', 'SourceArea', 'SourceId', 'SourceProperty', 'SourceBaseType',
  'TargetArea', 'TargetId', 'TargetProperty', 'TargetBaseType'];
export const EVENT_MEMBERS: readonly string[] = ['Id', 'TriggerArea', 'TriggerId', 'TriggerEvent', 'HandlerArea',
  'HandlerId', 'HandlerService'];
const BINDING_KEYS = new Set(BINDING_MEMBERS);
const EVENT_KEYS = new Set(EVENT_MEMBERS);
const PARAMETER_KEYS = new Set(['baseType', 'default', 'required']);
/** Members of a `NAVIGATE` `Config` (Java `ContentValidator.NAVIGATE_CONFIG_KEYS`). */
export const NAVIGATE_CONFIG_KEYS: readonly string[] = ['view', 'replace', 'target', 'params', 'url', 'newTab', 'back'];
const NAVIGATE_KEYS = new Set(NAVIGATE_CONFIG_KEYS);
/** Java `MenuValidator.MAX_PARAMS`: entries of `Config.params` (and of a menu item's `params`). */
export const MAX_NAVIGATE_PARAMS = 20;
/** Java `MenuValidator.RESERVED_PARAMS`: parameter names the run page keeps (see `isReservedKey` of the runtime). */
export const RESERVED_PARAMS: readonly string[] = ['debug', 'realm', 'lang', 'targetRealm'];
const INT_MIN = -2147483648;
const INT_MAX = 2147483647;

export function childPath(path: string, key: string): string {
  const k = key.length > MAX_KEY_IN_PATH ? `${key.substring(0, MAX_KEY_IN_PATH)}...` : key;
  return path === '' ? k : `${path}.${k}`;
}

export function indexPath(path: string, i: number): string {
  return `${path}[${i}]`;
}

/** Java `Json.isAbsent`: missing or JSON null. */
function isAbsent(v: unknown): boolean {
  return v === undefined || v === null;
}

/**
 * Java `isIntegralNumber() && canConvertToInt()`. Difference: JSON text `1.0` is a double for Jackson (rejected) but
 * the number 1 after `JSON.parse` (accepted here).
 */
function isInt32(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= INT_MIN && v <= INT_MAX;
}

export function isPropertyPath(path: unknown): path is string {
  return typeof path === 'string' && path.length <= MAX_PROPERTY_PATH && PROPERTY_PATH_PATTERN.test(path);
}

/** Java `ContentValidator.customRestPathProblem`; null when acceptable. */
export function customRestPathProblem(path: string, realm?: string): string | null {
  let prefix: string;
  if (realm !== undefined) {
    prefix = `/api/${realm}/`;
    if (!path.startsWith(prefix)) return `must start with ${prefix}`;
  } else {
    const m = /^\/api\/[^/]+\//.exec(path);
    if (!m) return 'must start with /api/<realm>/';
    prefix = m[0];
  }
  if (path.length === prefix.length) return `must name an endpoint after ${prefix}`;
  if (path.includes('..')) return 'must not contain ..';
  if (path.includes('//')) return 'must not contain //';
  if (path.includes('\\')) return 'must not contain a backslash';
  const lower = path.toLowerCase();
  if (lower.includes('%2e') || lower.includes('%2f') || lower.includes('%5c')) {
    return 'must not contain an encoded dot, slash or backslash';
  }
  for (let i = 0; i < path.length; i++) {
    const c = path.charCodeAt(i);
    if (c <= 0x20 || c === 0x7f) return 'must not contain whitespace or control characters';
  }
  return null;
}

/**
 * Java `ContentValidator.isLocationProperty`: a field of the Location area (`view`, `params`, `title`); only
 * `params` (JSON) has sub paths.
 */
export function isLocationProperty(property: string): boolean {
  const m = /^[^.[]*/.exec(property);
  const head = m ? m[0] : property;
  return ['view', 'params', 'title'].includes(head) && (head === property || head === 'params');
}

/** Java `MenuValidator.checkParams`: the parameter values of a `NAVIGATE` source (and of a menu item). */
export function paramsProblems(params: unknown, path: string): { path: string; message: string }[] {
  const out: { path: string; message: string }[] = [];
  if (!isPlainObject(params)) return [{ path, message: 'must be an object' }];
  const entries = Object.entries(params);
  if (entries.length > MAX_NAVIGATE_PARAMS) return [{ path, message: `at most ${MAX_NAVIGATE_PARAMS} entries` }];
  for (const [name, v] of entries) {
    const ep = childPath(path, name);
    if (!PARAMETER_NAME_PATTERN.test(name)) out.push({ path: ep, message: `parameter name must match ${PARAMETER_NAME_PATTERN.source}` });
    else if (RESERVED_PARAMS.includes(name)) out.push({ path: ep, message: 'is reserved' });
    if (!(typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean')) {
      out.push({ path: ep, message: 'must be a string, number or boolean' });
    }
  }
  return out;
}

function orderedAreas(areas: readonly string[]): string {
  return ['Data', 'UI', 'View', 'Session', 'Location'].filter((a) => areas.includes(a)).join(', ');
}

class Problems {
  readonly list: StructureProblem[] = [];
  private dropped = 0;
  add(path: string, message: string, extra: Omit<StructureProblem, 'path' | 'message'> = {}): void {
    if (this.list.length < MAX_DETAILS) this.list.push({ path, message, ...extra });
    else this.dropped++;
  }
  details(root: string): StructureProblem[] {
    return this.dropped > 0 ? [...this.list, { path: root, message: `${this.dropped} further problems not listed` }] : this.list;
  }
}

type Ref = Omit<StructureProblem, 'path' | 'message'>;

/** Structural problems of a document, exactly as the server reports them on save (empty when valid). */
export function checkStructure(content: unknown, options: StructureOptions): StructureProblem[] {
  const run = new Run(options.realm, new Set(options.parameterNames));
  run.document(content);
  return run.p.details(ROOT);
}

class Run {
  readonly p = new Problems();
  readonly nodeIds = new Set<string>();
  readonly sourceKeys = new Set<string>();
  readonly sourceIds = new Set<string>();
  readonly linkIds = new Set<string>();
  readonly eventPairs = new Map<string, number>();
  rootId: string | undefined;
  nodeCount = 0;
  nodeLimitReported = false;

  constructor(readonly realm: string | undefined, readonly parameterNames: Set<string>) {}

  document(content: unknown): void {
    if (isAbsent(content)) { this.p.add(ROOT, 'is required'); return; }
    if (!isPlainObject(content)) { this.p.add(ROOT, 'must be an object'); return; }
    this.rejectUnknown(content, TOP_KEYS, ROOT);
    const version = content['schemaVersion'];
    const vp = childPath(ROOT, 'schemaVersion');
    if (isAbsent(version)) this.p.add(vp, 'is required');
    else if (!isInt32(version)) this.p.add(vp, 'must be an integer');
    else if (version !== SCHEMA_VERSION) this.p.add(vp, `unknown schema version ${version}`);

    const ui = content['UI'];
    const up = childPath(ROOT, 'UI');
    if (isAbsent(ui)) this.p.add(up, 'is required');
    else this.node(ui, up, 1);

    this.data(content['Data']);
    this.dataBindings(content['DataBindings']);
    this.events(content['Events']);
  }

  rejectUnknown(o: Record<string, unknown>, allowed: Set<string>, path: string, ref: Ref = {}): void {
    for (const k of Object.keys(o)) if (!allowed.has(k)) this.p.add(childPath(path, k), 'unknown property', ref);
  }

  node(node: unknown, path: string, depth: number): void {
    if (this.nodeCount >= MAX_NODES) {
      if (!this.nodeLimitReported) {
        this.p.add(childPath(ROOT, 'UI'), `at most ${MAX_NODES} widgets`);
        this.nodeLimitReported = true;
      }
      return;
    }
    this.nodeCount++;
    if (!isPlainObject(node)) { this.p.add(path, 'must be an object'); return; }
    this.rejectUnknown(node, NODE_KEYS, path);
    const props = node['Properties'];
    const pp = childPath(path, 'Properties');
    if (isAbsent(props)) this.p.add(pp, 'is required');
    else if (!isPlainObject(props)) this.p.add(pp, 'must be an object');
    else this.properties(props, pp, depth === 1);

    let children = node['Widgets'];
    const cp = childPath(path, 'Widgets');
    let hasChildren = false;
    if (isAbsent(children)) this.p.add(cp, 'is required');
    else if (!Array.isArray(children)) { this.p.add(cp, 'must be an array'); children = null; }
    else hasChildren = children.length > 0;

    if (hasChildren) {
      if (depth >= MAX_DEPTH) this.p.add(cp, `tree depth exceeds ${MAX_DEPTH}`);
      else (children as unknown[]).forEach((c, i) => this.node(c, indexPath(cp, i), depth + 1));
    }
  }

  properties(props: Record<string, unknown>, pp: string, isRoot: boolean): void {
    const id = this.text(props, 'Id', pp, true);
    const ref: Ref = id !== null ? { widgetId: id } : {};
    if (id !== null) {
      if (!NODE_ID_PATTERN.test(id)) this.p.add(childPath(pp, 'Id'), `must match ${NODE_ID_PATTERN.source}`, ref);
      else if (this.nodeIds.has(id)) this.p.add(childPath(pp, 'Id'), `duplicate widget id ${id}`, ref);
      else {
        this.nodeIds.add(id);
        if (isRoot) this.rootId = id;
      }
    }
    const widget = this.text(props, 'Type', pp, true, ref);
    if (widget !== null && !WIDGET_NAME_PATTERN.test(widget)) {
      this.p.add(childPath(pp, 'Type'), `must match ${WIDGET_NAME_PATTERN.source}`, ref);
    }
    const area = this.text(props, 'Area', pp, true, ref);
    const expected = isRoot ? 'View' : 'UI';
    if (area !== null && area !== expected) {
      this.p.add(childPath(pp, 'Area'),
        isRoot ? 'must be View for the root widget' : 'must be UI (only the root widget has Area View)', ref);
    }
  }

  data(sources: unknown): void {
    const sp = childPath(ROOT, 'Data');
    if (isAbsent(sources)) return;
    if (!isPlainObject(sources)) { this.p.add(sp, 'must be an object'); return; }
    for (const [key, ds] of Object.entries(sources)) {
      const kp = childPath(sp, key);
      if (!DATA_SOURCE_KEY_PATTERN.test(key)) {
        this.p.add(kp, `data source name must match ${DATA_SOURCE_KEY_PATTERN.source}`, { dataKey: key });
      } else {
        this.sourceKeys.add(key);
      }
      this.dataSource(ds, kp, key);
    }
  }

  dataSource(ds: unknown, kp: string, key: string): void {
    const ref: Ref = { dataKey: key };
    if (!isPlainObject(ds)) { this.p.add(kp, 'must be an object', ref); return; }
    this.rejectUnknown(ds, SOURCE_KEYS, kp, ref);
    const id = this.text(ds, 'Id', kp, true, ref);
    if (id !== null) {
      if (!NODE_ID_PATTERN.test(id)) this.p.add(childPath(kp, 'Id'), `must match ${NODE_ID_PATTERN.source}`, ref);
      else if (this.sourceIds.has(id)) this.p.add(childPath(kp, 'Id'), `duplicate data source id ${id}`, ref);
      else this.sourceIds.add(id);
    }
    let type = this.text(ds, 'SourceType', kp, true, ref);
    if (type !== null && !(SOURCE_TYPES as readonly string[]).includes(type)) {
      this.p.add(childPath(kp, 'SourceType'), `unknown data source type ${type}`, ref);
      type = null;
    }
    let config: unknown = ds['Config'];
    const cp = childPath(kp, 'Config');
    if (isAbsent(config)) { this.p.add(cp, 'is required', ref); config = null; }
    else if (!isPlainObject(config)) { this.p.add(cp, 'must be an object', ref); config = null; }
    for (const flag of ['AutoLoad', 'LiveWebSocket']) {
      const v = ds[flag];
      if (!isAbsent(v) && typeof v !== 'boolean') this.p.add(childPath(kp, flag), 'must be a boolean', ref);
    }
    const refresh = ds['RefreshIntervalSec'];
    if (!isAbsent(refresh)) {
      const rp = childPath(kp, 'RefreshIntervalSec');
      if (!isInt32(refresh)) this.p.add(rp, 'must be an integer', ref);
      else if (refresh < 0 || refresh > MAX_REFRESH_SECONDS) this.p.add(rp, `must be between 0 and ${MAX_REFRESH_SECONDS}`, ref);
    }
    const parameters = ds['Parameters'];
    if (!isAbsent(parameters) && !isPlainObject(parameters)) this.p.add(childPath(kp, 'Parameters'), 'must be an object', ref);
    if (type === 'CUSTOM_REST' && config !== null) {
      const cfg = config as Record<string, unknown>;
      const path = this.text(cfg, 'path', cp, true, ref);
      if (path !== null) {
        const problem = customRestPathProblem(path, this.realm);
        if (problem !== null) this.p.add(childPath(cp, 'path'), problem, ref);
      }
      const method = this.text(cfg, 'method', cp, false, ref);
      if (method !== null && !CUSTOM_REST_METHODS.includes(method)) {
        this.p.add(childPath(cp, 'method'), 'must be one of GET, POST, PUT, DELETE', ref);
      }
    }
    if (type === 'NAVIGATE' && config !== null) this.navigateConfig(config as Record<string, unknown>, cp, ref);
  }

  /** Java `navigateConfig`: names and types of the members; the destination is rule 21 (a publish check). */
  navigateConfig(cfg: Record<string, unknown>, cp: string, ref: Ref): void {
    const nav: Ref = { ...ref, covered: 'navigate-config' };
    this.rejectUnknown(cfg, NAVIGATE_KEYS, cp, nav);
    this.text(cfg, 'view', cp, false, nav);
    this.text(cfg, 'url', cp, false, nav);
    for (const flag of ['replace', 'newTab', 'back']) {
      const v = cfg[flag];
      if (!isAbsent(v) && typeof v !== 'boolean') this.p.add(childPath(cp, flag), 'must be a boolean', nav);
    }
    const target = this.text(cfg, 'target', cp, false, nav);
    if (target !== null && target !== 'slot') this.p.add(childPath(cp, 'target'), 'must be slot', nav);
    const params = cfg['params'];
    if (!isAbsent(params)) for (const x of paramsProblems(params, childPath(cp, 'params'))) this.p.add(x.path, x.message, nav);
  }

  dataBindings(bindings: unknown): void {
    const bp = childPath(ROOT, 'DataBindings');
    if (isAbsent(bindings)) return;
    if (!Array.isArray(bindings)) { this.p.add(bp, 'must be an array'); return; }
    bindings.forEach((b: unknown, i) => {
      const ip = indexPath(bp, i);
      const ref: Ref = { bindingIndex: i };
      if (!isPlainObject(b)) { this.p.add(ip, 'must be an object', ref); return; }
      this.rejectUnknown(b, BINDING_KEYS, ip, ref);
      this.linkId(b, ip, ref);
      const source = this.bindingEndpoint(b, ip, 'Source', SOURCE_AREAS, ref);
      const target = this.bindingEndpoint(b, ip, 'Target', TARGET_AREAS, ref);
      const from = this.baseType(b, ip, 'SourceBaseType', ref);
      const to = this.baseType(b, ip, 'TargetBaseType', ref);
      if (from !== null && to !== null && conversion(from, to) === 'no') {
        this.p.add(childPath(ip, 'TargetBaseType'), `SourceBaseType ${from} cannot be converted to TargetBaseType ${to}`,
          { ...ref, covered: 'type-mismatch' });
      }
      if (source !== null && target !== null && source.every((s, k) => s === target[k])) {
        this.p.add(ip, 'source and target are the same endpoint', { ...ref, covered: 'self-binding' });
      }
    });
  }

  events(events: unknown): void {
    const ep = childPath(ROOT, 'Events');
    if (isAbsent(events)) return;
    if (!Array.isArray(events)) { this.p.add(ep, 'must be an array'); return; }
    events.forEach((e: unknown, i) => {
      const ip = indexPath(ep, i);
      const ref: Ref = { eventIndex: i };
      if (!isPlainObject(e)) { this.p.add(ip, 'must be an object', ref); return; }
      this.rejectUnknown(e, EVENT_KEYS, ip, ref);
      this.linkId(e, ip, ref);
      const trigger = this.eventEndpoint(e, ip, 'Trigger', 'TriggerEvent', ref);
      const handler = this.eventEndpoint(e, ip, 'Handler', 'HandlerService', ref);
      if (trigger !== null && handler !== null) {
        const key = `${trigger.join('\u0000')}\u0001${handler.join('\u0000')}`;
        const first = this.eventPairs.get(key);
        if (first === undefined) this.eventPairs.set(key, i);
        else {
          this.p.add(ip, `duplicate event: the same trigger and handler as Events[${first}]`,
            { ...ref, covered: 'duplicate-event' });
        }
      }
    });
  }

  linkId(link: Record<string, unknown>, ip: string, ref: Ref): void {
    const id = this.text(link, 'Id', ip, true, ref);
    if (id !== null) {
      if (!NODE_ID_PATTERN.test(id)) this.p.add(childPath(ip, 'Id'), `must match ${NODE_ID_PATTERN.source}`, ref);
      else if (this.linkIds.has(id)) this.p.add(childPath(ip, 'Id'), `duplicate binding or event id ${id}`, ref);
      else this.linkIds.add(id);
    }
  }

  bindingEndpoint(b: Record<string, unknown>, ip: string, side: string, areas: readonly string[], ref: Ref): string[] | null {
    const area = this.area(b, ip, side, areas, true, ref);
    const idKey = `${side}Id`;
    const id = this.text(b, idKey, ip, true, ref);
    const idOk = id !== null && area !== null && this.reference(area, id, childPath(ip, idKey), ref);
    const propertyKey = `${side}Property`;
    const pp = childPath(ip, propertyKey);
    const property = this.text(b, propertyKey, ip, true, ref);
    let propertyOk = false;
    if (property !== null) {
      if (!isPropertyPath(property)) {
        this.p.add(pp, `must be a non-empty dotted property path of at most ${MAX_PROPERTY_PATH} characters`, ref);
      } else if (area === 'View' && !this.parameterNames.has(property)) {
        this.p.add(pp, `unknown parameter ${property} (the View area binds declared parameters only)`,
          { ...ref, covered: 'parameter-undeclared' });
      } else if (area === 'Location' && !isLocationProperty(property)) {
        this.p.add(pp, `unknown location field ${property} (the fields are view, params, params.<name> and title)`,
          { ...ref, covered: 'session-field-unknown' });
      } else {
        propertyOk = true;
      }
    }
    return idOk && propertyOk ? [area as string, id as string, property as string] : null;
  }

  eventEndpoint(e: Record<string, unknown>, ip: string, side: string, nameKey: string, ref: Ref): string[] | null {
    const area = this.area(e, ip, side, EVENT_AREAS, false, ref);
    const idKey = `${side}Id`;
    const id = this.text(e, idKey, ip, true, ref);
    const idOk = id !== null && area !== null && this.reference(area, id, childPath(ip, idKey), ref);
    const name = this.text(e, nameKey, ip, true, ref);
    let nameOk = false;
    if (name !== null) {
      if (!EVENT_NAME_PATTERN.test(name)) this.p.add(childPath(ip, nameKey), `must match ${EVENT_NAME_PATTERN.source}`, ref);
      else nameOk = true;
    }
    return idOk && nameOk ? [area as string, id as string, name as string] : null;
  }

  area(o: Record<string, unknown>, ip: string, side: string, areas: readonly string[], binding: boolean, ref: Ref): string | null {
    const key = `${side}Area`;
    const area = this.text(o, key, ip, true, ref);
    if (area === null || areas.includes(area)) return area;
    const ap = childPath(ip, key);
    if (binding && (area === 'Session' || area === 'Location')) {
      this.p.add(ap, `${area} is only allowed as a binding source`, { ...ref, covered: 'target-read-only' });
    } else {
      this.p.add(ap, `must be one of ${orderedAreas(areas)}`, { ...ref, covered: 'endpoint-kind' });
    }
    return null;
  }

  reference(area: string, id: string, path: string, ref: Ref): boolean {
    switch (area) {
      case 'UI':
        if (!this.nodeIds.has(id)) { this.p.add(path, `unknown widget ${id}`, { ...ref, covered: 'widget-not-found' }); return false; }
        return true;
      case 'Data':
        if (!this.sourceKeys.has(id)) { this.p.add(path, `unknown data source ${id}`, { ...ref, covered: 'source-not-found' }); return false; }
        return true;
      case 'View':
        if (this.rootId === undefined || this.rootId !== id) {
          this.p.add(path, `must be the root widget id${this.rootId !== undefined ? ` ${this.rootId}` : ''} for the View area`,
            { ...ref, covered: 'widget-not-found' });
          return false;
        }
        return true;
      case 'Location':
        if (id !== LOCATION_ID) { this.p.add(path, 'must be Location for the Location area', { ...ref, covered: 'endpoint-kind' }); return false; }
        return true;
      default:
        if (id !== SESSION_ID) { this.p.add(path, 'must be Session for the Session area', { ...ref, covered: 'endpoint-kind' }); return false; }
        return true;
    }
  }

  baseType(b: Record<string, unknown>, ip: string, key: string, ref: Ref): BaseType | null {
    const name = this.text(b, key, ip, true, ref);
    if (name === null) return null;
    if (!(BASE_TYPES as readonly string[]).includes(name)) {
      this.p.add(childPath(ip, key), `unknown base type ${name}`, ref);
      return null;
    }
    return name as BaseType;
  }

  text(o: Record<string, unknown>, key: string, parent: string, required: boolean, ref: Ref = {}): string | null {
    const v = o[key];
    if (isAbsent(v)) {
      if (required) this.p.add(childPath(parent, key), 'is required', ref);
      return null;
    }
    if (typeof v !== 'string') { this.p.add(childPath(parent, key), 'must be a string', ref); return null; }
    return v;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Parameters (ParametersValidator.java)

const DATETIME_TEXT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2}(:\d{2})?)$/;

/**
 * Java `ValueTypes.matches`: is `value` acceptable as a default of this type (null always is). DATETIME: an
 * ISO-8601 date-time with offset or `Z`, or an integer of epoch milliseconds. Difference: the client checks the
 * date-time shape by pattern plus `Date.parse`; Java uses `ISO_OFFSET_DATE_TIME` (equivalent for real dates).
 */
export function defaultMatchesBaseType(value: unknown, baseType: BaseType): boolean {
  if (value === null || value === undefined) return true;
  switch (baseType) {
    case 'STRING': return typeof value === 'string';
    case 'NUMBER': return typeof value === 'number' && Number.isFinite(value);
    case 'BOOLEAN': return typeof value === 'boolean';
    case 'DATETIME':
      if (typeof value === 'number') return Number.isSafeInteger(value);
      return typeof value === 'string' && DATETIME_TEXT.test(value) && !Number.isNaN(Date.parse(value));
    case 'DATATABLE': {
      if (Array.isArray(value)) return value.every(isPlainObject);
      if (!isPlainObject(value)) return false;
      if (!Object.keys(value).every((k) => k === 'columns' || k === 'rows')) return false;
      const { columns, rows } = value;
      if (!Array.isArray(columns) || !Array.isArray(rows)) return false;
      return columns.every((c) => isPlainObject(c) && Object.keys(c).every((k) => k === 'name' || k === 'baseType')
        && typeof c['name'] === 'string'
        && (c['baseType'] === undefined || (typeof c['baseType'] === 'string' && (BASE_TYPES as readonly string[]).includes(c['baseType']))))
        && rows.every(isPlainObject);
    }
    case 'JSON':
    case 'ANY':
      return true;
  }
}

/** Problems of a view's `parameters` object, as the server reports them (paths `parameters.<name>...`). */
export function checkParameters(parameters: unknown): StructureProblem[] {
  const root = 'parameters';
  const p = new Problems();
  if (isAbsent(parameters)) return [];
  if (!isPlainObject(parameters)) { p.add(root, 'must be an object'); return p.details(root); }
  const entries = Object.entries(parameters);
  if (entries.length > MAX_PARAMETERS) p.add(root, `at most ${MAX_PARAMETERS} parameters`);
  for (const [name, def] of entries) {
    const kp = childPath(root, name);
    if (!PARAMETER_NAME_PATTERN.test(name)) p.add(kp, `parameter name must match ${PARAMETER_NAME_PATTERN.source}`);
    if (!isPlainObject(def)) { p.add(kp, 'must be an object'); continue; }
    for (const k of Object.keys(def)) if (!PARAMETER_KEYS.has(k)) p.add(childPath(kp, k), 'unknown property');
    const type = def['baseType'];
    const tp = childPath(kp, 'baseType');
    let t: BaseType | null = null;
    if (isAbsent(type)) p.add(tp, 'is required');
    else if (typeof type !== 'string') p.add(tp, 'must be a string');
    else if (!(BASE_TYPES as readonly string[]).includes(type)) p.add(tp, `unknown base type ${type}`);
    else t = type as BaseType;
    if (t !== null && !defaultMatchesBaseType(def['default'], t)) p.add(childPath(kp, 'default'), `does not match base type ${t}`);
    const required = def['required'];
    if (!isAbsent(required) && typeof required !== 'boolean') p.add(childPath(kp, 'required'), 'must be a boolean');
  }
  return p.details(root);
}
