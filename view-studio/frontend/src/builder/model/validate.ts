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
 * The builder's validator (docs/views.md, "Validator rules"): the 26 rules (19 to 21: docs/navigation.md, "`view-slot`"
 * and "The `NAVIGATE` data source"; 22 to 24: docs/presentation.md, "Builder warnings"; 25: docs/packaging.md; 26: table
 * columns), the reminders, and the server's structural checks (`checkStructure`) for everything no numbered rule covers. Also the endpoint queries of drag to bind: `endpointsOf`, `compatibleTargets`,
 * `compatibleSources`. Never changes the document.
 */
import { BASE_TYPES, type BaseType, type Conversion } from '../../core/base-types.js';
import type { WidgetManifest } from '../../core/types.js';
import { manifestOf, sourceTypeOf, type Catalog, type PresentationKnowledge } from './catalog.js';
import {
  EVENT_NAME_PATTERN, LAYOUT_PROPERTIES, LOCATION_FIELDS, LOCATION_ID, SESSION_FIELDS, SESSION_ID, VIEW_EVENTS,
  VIEW_SERVICES, WIDGET_NAME_PATTERN, endpointKey, eventPairKey, hasOwn, headOfPath, isPlainObject,
  type Area, type Binding, type DataSourceDef, type EventLink, type ParameterDefs, type ViewContent, type WidgetNode,
} from './content.js';
import { outputOf, parametersOf, type DataSourceTypeDescriptor } from './data-sources.js';
import { COVERED_DIRECT_KINDS, refOfServerPath } from './dependencies.js';
import { ViewDocument } from './document.js';
import { ruleInfo, type RuleCode } from './rules.js';
import { bindingOfTarget } from './selectors.js';
import { checkParameters, checkStructure, isPropertyPath, type StructureProblem } from './structure.js';
import { isAllowedUrl } from '../../runtime/navigation.js';

export interface ValidationResult {
  rule: RuleCode;
  /** Number of the rule in docs/views.md, "Validator rules" (1..26); absent for structure results and reminders. */
  number?: number;
  kind: 'rule' | 'structure' | 'reminder';
  severity: 'error' | 'warning';
  message: string;
  bindingId?: string;
  eventId?: string;
  widgetId?: string;
  dataKey?: string;
  parameter?: string;
  /** Server path of a structure result (`content.DataBindings[0].TargetId`). */
  path?: string;
  /** Rule 17: the binding ids that form the cycle, in order. */
  cycle?: string[];
}

type Severity = ValidationResult['severity'];
type Refs = Pick<ValidationResult, 'bindingId' | 'eventId' | 'widgetId' | 'dataKey' | 'parameter' | 'path' | 'cycle'>;

interface Ctx {
  content: ViewContent;
  parameters: ParameterDefs;
  catalog: Catalog;
  nodes: Map<string, WidgetNode>;
  rootId: string | undefined;
  sources: Record<string, DataSourceDef>;
}

function list(names: readonly string[]): string {
  return names.length ? names.join(', ') : 'none';
}

function make(rule: RuleCode, severity: Severity, message: string, refs: Refs = {}): ValidationResult {
  const info = ruleInfo(rule);
  const r: ValidationResult = { rule, kind: info.kind, severity, message };
  if (info.number !== undefined) r.number = info.number;
  for (const [k, v] of Object.entries(refs)) if (v !== undefined) (r as unknown as Record<string, unknown>)[k] = v;
  return r;
}

function contextOf(document: ViewDocument | ViewContent, catalog: Catalog): Ctx {
  const content = document instanceof ViewDocument ? document.content : document;
  const parameters = document instanceof ViewDocument ? document.parameters : catalog.parameters ?? {};
  const nodes = new Map<string, WidgetNode>();
  let rootId: string | undefined;
  const visit = (n: unknown, depth: number): void => {
    if (!isPlainObject(n) || !isPlainObject(n['Properties'])) return;
    const id = n['Properties']['Id'];
    if (typeof id === 'string' && !nodes.has(id)) {
      nodes.set(id, n as unknown as WidgetNode);
      if (depth === 1) rootId = id;
    }
    if (Array.isArray(n['Widgets'])) for (const c of n['Widgets']) visit(c, depth + 1);
  };
  visit(isPlainObject(content) ? content.UI : undefined, 1);
  const sources: Record<string, DataSourceDef> = {};
  if (isPlainObject(content) && isPlainObject(content.Data)) {
    for (const [k, v] of Object.entries(content.Data)) if (isPlainObject(v)) sources[k] = v as DataSourceDef;
  }
  return { content, parameters: isPlainObject(parameters) ? parameters : {}, catalog, nodes, rootId, sources };
}

function manifestOfNode(ctx: Ctx, id: string): WidgetManifest | undefined {
  const node = ctx.nodes.get(id);
  const type = node?.Properties['Type'];
  return typeof type === 'string' ? manifestOf(ctx.catalog, type) : undefined;
}

function widgetLabel(ctx: Ctx, id: string): string {
  const m = manifestOfNode(ctx, id);
  return m ? `${m.displayName} "${id}"` : `widget "${id}"`;
}

function descriptorOf(ctx: Ctx, key: string): DataSourceTypeDescriptor | undefined {
  const def = ctx.sources[key];
  return def && typeof def.SourceType === 'string' ? sourceTypeOf(ctx.catalog, def.SourceType) : undefined;
}

function arr<T>(v: unknown): T[] {
  return Array.isArray(v) ? v as T[] : [];
}

// ---------------------------------------------------------------------------------------------------------------
// Endpoint resolution

type Resolved = { ok: true; baseType: BaseType | undefined } | { ok: false; rule: RuleCode; message: string };

const CONTAINER_TYPES: readonly BaseType[] = ['JSON', 'DATATABLE', 'ANY'];

function subPathAllowed(type: BaseType): boolean {
  return CONTAINER_TYPES.includes(type);
}

function resolveSource(ctx: Ctx, area: string, id: string, property: string): Resolved {
  const head = headOfPath(property);
  const exact = head === property;
  switch (area) {
    case 'UI': {
      if (!ctx.nodes.has(id)) return { ok: false, rule: 'widget-not-found', message: `The source widget "${id}" does not exist.` };
      const m = manifestOfNode(ctx, id);
      if (!m) return { ok: true, baseType: undefined };
      const prop = hasOwn(m.properties, head) ? m.properties[head] : undefined;
      if (!prop) {
        if (hasOwn(LAYOUT_PROPERTIES, head)) {
          return { ok: false, rule: 'property-direction', message: `The layout property ${head} of ${widgetLabel(ctx, id)} cannot be the source of a binding.` };
        }
        return { ok: false, rule: 'property-undeclared', message: `${widgetLabel(ctx, id)} has no property ${head}.` };
      }
      if (prop.isBindingSource !== true) {
        return { ok: false, rule: 'property-direction', message: `${head} of ${widgetLabel(ctx, id)} cannot be the source of a binding (it is not marked as a binding source).` };
      }
      if (!exact && !subPathAllowed(prop.baseType)) {
        return { ok: false, rule: 'property-undeclared', message: `${head} of ${widgetLabel(ctx, id)} is ${prop.baseType} and has no fields, so ${property} does not exist.` };
      }
      return { ok: true, baseType: exact ? prop.baseType : undefined };
    }
    case 'Data': {
      if (!hasOwn(ctx.sources, id)) return { ok: false, rule: 'source-not-found', message: `The data source ${id} does not exist.` };
      const d = descriptorOf(ctx, id);
      if (!d) return { ok: true, baseType: undefined };
      if (head === 'Parameters') {
        return { ok: false, rule: 'property-direction', message: `${property} is an input of ${id}; bind one of its outputs (${list(d.outputs.map((o) => o.name))}) as a source.` };
      }
      const out = outputOf(d, head);
      if (!out) {
        return { ok: false, rule: 'source-output-unknown', message: `A ${d.label} source has no output ${head}. Its outputs are ${list(d.outputs.map((o) => o.name))}.` };
      }
      if (!exact && !subPathAllowed(out.baseType)) {
        return { ok: false, rule: 'source-output-unknown', message: `The output ${head} of ${id} is ${out.baseType} and has no fields, so ${property} does not exist.` };
      }
      return { ok: true, baseType: exact ? out.baseType : undefined };
    }
    case 'View': {
      if (id !== ctx.rootId) {
        return { ok: false, rule: 'widget-not-found', message: `View parameters are addressed with the root widget id "${ctx.rootId ?? ''}", not "${id}".` };
      }
      const p = hasOwn(ctx.parameters, property) ? ctx.parameters[property] : undefined;
      if (!p) return { ok: false, rule: 'parameter-undeclared', message: `The view has no parameter ${property}. Declare it in the parameters dialog first.` };
      return { ok: true, baseType: p.baseType };
    }
    case 'Session': {
      if (id !== SESSION_ID) return { ok: false, rule: 'endpoint-kind', message: `The Session area has the single id Session, not "${id}".` };
      const t = hasOwn(SESSION_FIELDS, head) ? SESSION_FIELDS[head] : undefined;
      if (!t) return { ok: false, rule: 'session-field-unknown', message: `There is no session field ${head}. The fields are ${list(Object.keys(SESSION_FIELDS))}.` };
      if (!exact && !subPathAllowed(t)) {
        return { ok: false, rule: 'session-field-unknown', message: `The session field ${head} is ${t} and has no fields, so ${property} does not exist.` };
      }
      return { ok: true, baseType: exact ? t : undefined };
    }
    case 'Location': {
      if (id !== LOCATION_ID) return { ok: false, rule: 'endpoint-kind', message: `The Location area has the single id Location, not "${id}".` };
      const t = hasOwn(LOCATION_FIELDS, head) ? LOCATION_FIELDS[head] : undefined;
      if (!t) return { ok: false, rule: 'session-field-unknown', message: `There is no location field ${head}. The fields are ${list(Object.keys(LOCATION_FIELDS))}.` };
      if (!exact && !subPathAllowed(t)) {
        return { ok: false, rule: 'session-field-unknown', message: `The location field ${head} is ${t} and has no fields, so ${property} does not exist.` };
      }
      return { ok: true, baseType: exact ? t : undefined };
    }
    default:
      return { ok: false, rule: 'endpoint-kind', message: `${area} is not a kind of source. A source is a widget (UI), a data source (Data), a view parameter (View), the session (Session) or the location (Location).` };
  }
}

function resolveTarget(ctx: Ctx, area: string, id: string, property: string): Resolved {
  switch (area) {
    case 'UI': {
      if (!ctx.nodes.has(id)) return { ok: false, rule: 'widget-not-found', message: `The target widget "${id}" does not exist.` };
      const m = manifestOfNode(ctx, id);
      if (!m) return { ok: true, baseType: undefined };
      const prop = hasOwn(m.properties, property) ? m.properties[property] : undefined;
      if (!prop) {
        const layout = hasOwn(LAYOUT_PROPERTIES, property) ? LAYOUT_PROPERTIES[property] : undefined;
        if (layout) {
          return layout.bindable ? { ok: true, baseType: layout.baseType }
            : { ok: false, rule: 'property-direction', message: `The layout property ${property} of ${widgetLabel(ctx, id)} cannot be bound; only Visible can.` };
        }
        if (headOfPath(property) !== property && hasOwn(m.properties, headOfPath(property))) {
          return { ok: false, rule: 'property-undeclared', message: `A binding sets a whole property: use ${headOfPath(property)} of ${widgetLabel(ctx, id)}, not ${property}.` };
        }
        return { ok: false, rule: 'property-undeclared', message: `${widgetLabel(ctx, id)} has no property ${property}.` };
      }
      if (prop.isBindingTarget !== true) {
        return { ok: false, rule: 'property-direction', message: `${property} of ${widgetLabel(ctx, id)} cannot be the target of a binding (it is not marked as a binding target).` };
      }
      return { ok: true, baseType: prop.baseType };
    }
    case 'Data': {
      if (!hasOwn(ctx.sources, id)) return { ok: false, rule: 'source-not-found', message: `The data source ${id} does not exist.` };
      const d = descriptorOf(ctx, id);
      if (!d) return { ok: true, baseType: undefined };
      const params = parametersOf(ctx.sources[id] as DataSourceDef, ctx.catalog.dataSourceTypes, ctx.catalog.views);
      const names = list(params.map((p) => p.name));
      if (property.startsWith('Parameters.')) {
        const name = property.substring('Parameters.'.length);
        if (headOfPath(name) !== name) {
          return { ok: false, rule: 'source-input-unknown', message: `A binding sets a whole input: use Parameters.${headOfPath(name)} of ${id}, not ${property}.` };
        }
        const p = params.find((x) => x.name === name);
        if (p) return { ok: true, baseType: p.baseType };
        if (d.anyParameter) return { ok: true, baseType: 'ANY' };
        return { ok: false, rule: 'source-input-unknown', message: `A ${d.label} source has no input ${name}. Its inputs are ${names}.` };
      }
      if (outputOf(d, headOfPath(property))) {
        return { ok: false, rule: 'property-direction', message: `${headOfPath(property)} is an output of ${id} and cannot be a target; bind Parameters.<input> instead (inputs: ${names}).` };
      }
      return { ok: false, rule: 'source-input-unknown', message: `${property} is not an input of ${id}. Inputs are bound as Parameters.<name> (inputs: ${names}).` };
    }
    case 'View': {
      if (id !== ctx.rootId) {
        return { ok: false, rule: 'widget-not-found', message: `View parameters are addressed with the root widget id "${ctx.rootId ?? ''}", not "${id}".` };
      }
      const p = hasOwn(ctx.parameters, property) ? ctx.parameters[property] : undefined;
      if (!p) return { ok: false, rule: 'parameter-undeclared', message: `The view has no parameter ${property}. Declare it in the parameters dialog first.` };
      return { ok: true, baseType: p.baseType };
    }
    case 'Session':
      return { ok: false, rule: 'target-read-only', message: 'Session values are read only; they can be a source but not a target.' };
    case 'Location':
      return { ok: false, rule: 'target-read-only', message: 'Location values are read only; they can be a source but not a target. Use a NAVIGATE data source to change the location.' };
    default:
      return { ok: false, rule: 'endpoint-kind', message: `${area} is not a kind of target. A target is a widget (UI), a data source input (Data) or a view parameter (View).` };
  }
}

function describeEndpoint(area: string, id: string, property: string): string {
  switch (area) {
    case 'UI': return `${id}.${property}`;
    case 'Data': return `${id}.${property}`;
    case 'View': return `parameter ${property}`;
    case 'Session': return `session ${property}`;
    case 'Location': return `location ${property}`;
    default: return `${area} ${id}.${property}`;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// validate

function isEligibleBinding(b: unknown): b is Binding {
  if (!isPlainObject(b)) return false;
  const strings = ['SourceArea', 'SourceId', 'TargetArea', 'TargetId'].every((k) => typeof b[k] === 'string');
  return strings && isPropertyPath(b['SourceProperty']) && isPropertyPath(b['TargetProperty'])
    && typeof b['SourceBaseType'] === 'string' && typeof b['TargetBaseType'] === 'string'
    && (BASE_TYPES as readonly string[]).includes(b['SourceBaseType'])
    && (BASE_TYPES as readonly string[]).includes(b['TargetBaseType']);
}

function isEligibleEvent(e: unknown): e is EventLink {
  if (!isPlainObject(e)) return false;
  return ['TriggerArea', 'TriggerId', 'HandlerArea', 'HandlerId'].every((k) => typeof e[k] === 'string')
    && typeof e['TriggerEvent'] === 'string' && EVENT_NAME_PATTERN.test(e['TriggerEvent'])
    && typeof e['HandlerService'] === 'string' && EVENT_NAME_PATTERN.test(e['HandlerService']);
}

function idOf(o: unknown): string | undefined {
  return isPlainObject(o) && typeof o['Id'] === 'string' ? o['Id'] : undefined;
}

export interface ValidateOptions {
  /** Skip the reminders (default: included). */
  reminders?: boolean;
}

/**
 * All problems of a document: the 24 rules, the structural checks of the server that no rule covers, the publish
 * checks that need the manifests, and the reminders. Ordered: structure, widgets, bindings, events, cycles,
 * reminders. `document` may be a `ViewDocument` (its parameters are used) or bare content (then
 * `catalog.parameters`).
 */
export function validate(document: ViewDocument | ViewContent, catalog: Catalog, options: ValidateOptions = {}): ValidationResult[] {
  const ctx = contextOf(document, catalog);
  const out: ValidationResult[] = [];
  const bindings = arr<unknown>(isPlainObject(ctx.content) ? ctx.content.DataBindings : undefined);
  const events = arr<unknown>(isPlainObject(ctx.content) ? ctx.content.Events : undefined);

  // Structure (server rules); the ones a numbered rule covers are reported by that rule below.
  const structure: StructureProblem[] = [
    ...checkParameters(ctx.parameters),
    ...checkStructure(ctx.content, { realm: catalog.realm, parameterNames: Object.keys(ctx.parameters) }),
  ];
  for (const p of structure) {
    const binding = p.bindingIndex !== undefined ? bindings[p.bindingIndex] : undefined;
    const event = p.eventIndex !== undefined ? events[p.eventIndex] : undefined;
    if (p.covered && ((binding !== undefined && isEligibleBinding(binding)) || (event !== undefined && isEligibleEvent(event)))) continue;
    const refs: Refs = { path: p.path, bindingId: idOf(binding), eventId: idOf(event), widgetId: p.widgetId, dataKey: p.dataKey };
    if (p.path.startsWith('parameters.')) refs.parameter = p.path.split('.')[1];
    out.push(make(p.covered ?? 'structure', 'error', `${p.path}: ${p.message}`, refs));
  }

  // Widgets: types known to the catalog, children only under containers (server publish checks).
  for (const [id, node] of ctx.nodes) {
    const type = node.Properties['Type'];
    if (typeof type !== 'string') continue;
    const m = manifestOf(catalog, type);
    if (!m) {
      out.push(make('widget-type-unknown', 'warning',
        `The widget type ${type} of "${id}" is not available (not published, deprecated or deleted); the view cannot be published like this.`,
        { widgetId: id }));
    } else if (Array.isArray(node.Widgets) && node.Widgets.length > 0 && m.isContainer !== true) {
      out.push(make('not-a-container', 'error', `${widgetLabel(ctx, id)} is not a container but has child widgets.`, { widgetId: id }));
    }
  }

  // Bindings
  const eligible: { b: Binding; src: Resolved; tgt: Resolved }[] = [];
  for (const raw of bindings) {
    if (!isEligibleBinding(raw)) continue;
    const b = raw;
    const refs: Refs = { bindingId: idOf(b) };
    const src = resolveSource(ctx, b.SourceArea, b.SourceId, b.SourceProperty);
    const tgt = resolveTarget(ctx, b.TargetArea, b.TargetId, b.TargetProperty);
    eligible.push({ b, src, tgt });
    const sourceRefs = { ...refs, ...(b.SourceArea === 'UI' ? { widgetId: b.SourceId } : b.SourceArea === 'Data' ? { dataKey: b.SourceId } : {}) };
    const targetRefs = { ...refs, ...(b.TargetArea === 'UI' ? { widgetId: b.TargetId } : b.TargetArea === 'Data' ? { dataKey: b.TargetId } : {}) };
    if (!src.ok) out.push(make(src.rule, 'error', `Binding ${b.Id}: ${src.message}`, sourceRefs));
    if (!tgt.ok) out.push(make(tgt.rule, 'error', `Binding ${b.Id}: ${tgt.message}`, targetRefs));
    if (b.SourceArea === b.TargetArea && b.SourceId === b.TargetId && b.SourceProperty === b.TargetProperty) {
      out.push(make('self-binding', 'error', `Binding ${b.Id} connects ${describeEndpoint(b.SourceArea, b.SourceId, b.SourceProperty)} to itself.`, targetRefs));
    }
    const from = describeEndpoint(b.SourceArea, b.SourceId, b.SourceProperty);
    const to = describeEndpoint(b.TargetArea, b.TargetId, b.TargetProperty);
    if (catalog.conversion(b.SourceBaseType, b.TargetBaseType) === 'no') {
      out.push(make('type-mismatch', 'error', `Binding ${b.Id}: a ${b.SourceBaseType} value cannot be converted to ${b.TargetBaseType} (${from} to ${to}).`, targetRefs));
    } else if (src.ok && tgt.ok) {
      const s = src.baseType;
      const t = tgt.baseType;
      if (s !== undefined && t !== undefined && catalog.conversion(s, t) === 'no') {
        out.push(make('type-mismatch', 'error', `Binding ${b.Id}: ${from} is ${s} and cannot be converted to ${to}, which is ${t}.`, targetRefs));
      } else if ((s !== undefined && s !== b.SourceBaseType) || (t !== undefined && t !== 'ANY' && t !== b.TargetBaseType)) {
        // A target of base type ANY takes any recorded TargetBaseType: it asks for a conversion before delivery
        // ("deliver as", docs/views.md, "The View Builder"), for example a text input's Text written as a NUMBER attribute value.
        out.push(make('type-mismatch', 'warning',
          `Binding ${b.Id} records ${b.SourceBaseType} to ${b.TargetBaseType}, but ${from} is ${s ?? b.SourceBaseType} and ${to} is ${t ?? b.TargetBaseType}; create the binding again.`,
          targetRefs));
      }
    }
  }

  // Rule 7: one source per target
  const byTarget = new Map<string, Binding[]>();
  for (const { b } of eligible) {
    const k = endpointKey(b.TargetArea, b.TargetId, b.TargetProperty);
    byTarget.set(k, [...(byTarget.get(k) ?? []), b]);
  }
  for (const group of byTarget.values()) {
    const first = group[0] as Binding;
    for (const b of group.slice(1)) {
      out.push(make('target-has-source', 'error',
        `${describeEndpoint(b.TargetArea, b.TargetId, b.TargetProperty)} already gets its value from binding ${first.Id}; binding ${b.Id} is a second source. Remove one of them.`,
        { bindingId: b.Id, ...(b.TargetArea === 'UI' ? { widgetId: b.TargetId } : b.TargetArea === 'Data' ? { dataKey: b.TargetId } : {}) }));
    }
  }

  // Events
  const pairs = new Map<string, string>();
  for (const raw of events) {
    if (!isEligibleEvent(raw)) continue;
    const e = raw;
    const refs: Refs = { eventId: idOf(e) };
    const trig = checkEventSide(ctx, e.TriggerArea, e.TriggerId, e.TriggerEvent, 'event');
    if (trig) out.push(make(trig.rule, 'error', `Event link ${e.Id}: ${trig.message}`, { ...refs, ...areaRef(e.TriggerArea, e.TriggerId) }));
    const hand = checkEventSide(ctx, e.HandlerArea, e.HandlerId, e.HandlerService, 'service');
    if (hand) out.push(make(hand.rule, 'error', `Event link ${e.Id}: ${hand.message}`, { ...refs, ...areaRef(e.HandlerArea, e.HandlerId) }));
    const key = eventPairKey(e);
    const first = pairs.get(key);
    if (first !== undefined) {
      out.push(make('duplicate-event', 'error', `Event link ${e.Id} repeats ${first}: ${e.TriggerEvent} of ${e.TriggerId} already runs ${e.HandlerService} of ${e.HandlerId}.`, refs));
    } else {
      pairs.set(key, e.Id);
    }
  }

  // Rule 17: cycles
  out.push(...cycles(ctx, eligible.filter(({ b, src, tgt }) => src.ok && tgt.ok
    && !(b.SourceArea === b.TargetArea && b.SourceId === b.TargetId && b.SourceProperty === b.TargetProperty)).map(({ b }) => b)));

  // Rule 18 (all bindings count: a binding with another problem is reported by its own rule).
  out.push(...requiredInputs(ctx, bindings.filter(isBindingLike)));
  // Rules 19 to 21 (docs/navigation.md, "`view-slot`" and "The `NAVIGATE` data source").
  out.push(...slotRules(ctx), ...navigateRules(ctx), ...presentationRules(ctx), ...dependencyRules(ctx), ...columnRules(ctx));
  if (options.reminders !== false) out.push(...reminders(ctx, eligible.map(({ b }) => b), events.filter(isEligibleEvent)));
  return out;
}

function areaRef(area: Area, id: string): Refs {
  return area === 'UI' ? { widgetId: id } : area === 'Data' ? { dataKey: id } : {};
}

function checkEventSide(ctx: Ctx, area: string, id: string, name: string, kind: 'event' | 'service'):
  { rule: RuleCode; message: string } | null {
  const rule: RuleCode = kind === 'event' ? 'trigger-event-unknown' : 'handler-service-unknown';
  const role = kind === 'event' ? 'trigger' : 'handler';
  switch (area) {
    case 'UI': {
      if (!ctx.nodes.has(id)) return { rule: 'widget-not-found', message: `the ${role} widget "${id}" does not exist.` };
      const m = manifestOfNode(ctx, id);
      if (!m) return null;
      const names = kind === 'event' ? m.events : m.services;
      if (!names.includes(name)) {
        return { rule, message: `${widgetLabel(ctx, id)} has no ${kind} ${name}. Its ${kind}s are ${list(names)}.` };
      }
      return null;
    }
    case 'Data': {
      if (!hasOwn(ctx.sources, id)) return { rule: 'source-not-found', message: `the data source ${id} does not exist.` };
      const d = descriptorOf(ctx, id);
      if (!d) return null;
      const names = kind === 'event' ? d.events : d.services;
      if (!names.includes(name)) return { rule, message: `a ${d.label} source has no ${kind} ${name}. Its ${kind}s are ${list(names)}.` };
      return null;
    }
    case 'View': {
      if (id !== ctx.rootId) return { rule: 'widget-not-found', message: `the view is addressed with the root widget id "${ctx.rootId ?? ''}", not "${id}".` };
      const names = kind === 'event' ? VIEW_EVENTS : VIEW_SERVICES;
      if (!names.includes(name)) return { rule, message: `the view has no ${kind} ${name}. Its ${kind}s are ${list(names)}.` };
      return null;
    }
    default:
      return { rule: 'endpoint-kind', message: `${area} cannot be the ${role} of an event link; use UI, Data or View.` };
  }
}

/**
 * Rule 17. Graph nodes: a widget (its inputs can change its outputs), a view parameter, and a data source split in
 * inputs and outputs (a parameter change reloads a source only for live `ASSET_ATTRIBUTES` on `assetId`, docs/views.md,
 * "Data sources"; other sources run on load, timers and events, which do not loop through bindings). One warning per strongly
 * connected component.
 */
function cycles(ctx: Ctx, bindings: Binding[]): ValidationResult[] {
  const nodeOf = (area: Area, id: string, property: string, side: 'source' | 'target'): string => {
    if (area === 'View') return `View:${property}`;
    if (area === 'Data') return `Data:${id}:${side === 'source' ? 'out' : 'in'}`;
    return `${area}:${id}`;
  };
  const edges = new Map<string, { to: string; binding: string }[]>();
  const add = (from: string, to: string, binding: string): void => {
    edges.set(from, [...(edges.get(from) ?? []), { to, binding }]);
    if (!edges.has(to)) edges.set(to, []);
  };
  for (const b of bindings) add(nodeOf(b.SourceArea, b.SourceId, b.SourceProperty, 'source'), nodeOf(b.TargetArea, b.TargetId, b.TargetProperty, 'target'), b.Id);
  for (const [key, def] of Object.entries(ctx.sources)) {
    if (def.SourceType === 'ASSET_ATTRIBUTES' && def.LiveWebSocket === true
      && bindings.some((b) => b.TargetArea === 'Data' && b.TargetId === key && b.TargetProperty === 'Parameters.assetId')) {
      add(`Data:${key}:in`, `Data:${key}:out`, '');
    }
  }
  // Tarjan
  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const components: string[][] = [];
  const strong = (v: string): void => {
    index.set(v, counter);
    low.set(v, counter);
    counter++;
    stack.push(v);
    onStack.add(v);
    for (const { to } of edges.get(v) ?? []) {
      if (!index.has(to)) {
        strong(to);
        low.set(v, Math.min(low.get(v) as number, low.get(to) as number));
      } else if (onStack.has(to)) {
        low.set(v, Math.min(low.get(v) as number, index.get(to) as number));
      }
    }
    if (low.get(v) === index.get(v)) {
      const comp: string[] = [];
      let w: string;
      do { w = stack.pop() as string; onStack.delete(w); comp.push(w); } while (w !== v);
      components.push(comp);
    }
  };
  for (const v of edges.keys()) if (!index.has(v)) strong(v);
  const out: ValidationResult[] = [];
  for (const comp of components) {
    const set = new Set(comp);
    const inside = [...set].flatMap((v) => (edges.get(v) ?? []).filter((e) => set.has(e.to)).map((e) => e.binding));
    if (comp.length === 1 && inside.length === 0) continue;
    const ids = bindings.filter((b) => inside.includes(b.Id)).map((b) => b.Id);
    if (ids.length === 0) continue;
    const steps = bindings.filter((b) => ids.includes(b.Id))
      .map((b) => `${describeEndpoint(b.SourceArea, b.SourceId, b.SourceProperty)} -> ${describeEndpoint(b.TargetArea, b.TargetId, b.TargetProperty)}`);
    out.push(make('binding-cycle', 'warning',
      `These bindings form a loop: ${steps.join(', ')}. A value can go round until the runtime cuts the loop after 20 passes.`,
      { bindingId: ids[0], cycle: ids }));
  }
  return out;
}

function hasValue(v: unknown): boolean {
  if (v === undefined || v === null) return false;
  if (typeof v === 'string') return v.trim() !== '';
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

/** Names of the parameters of data source `key` that a binding feeds. */
function boundInputs(bindings: readonly Pick<Binding, 'TargetArea' | 'TargetId' | 'TargetProperty'>[], key: string): Set<string> {
  return new Set(bindings.filter((b) => b.TargetArea === 'Data' && b.TargetId === key && b.TargetProperty.startsWith('Parameters.'))
    .map((b) => b.TargetProperty.substring('Parameters.'.length).split('.')[0] as string));
}

function isBindingLike(b: unknown): b is Pick<Binding, 'TargetArea' | 'TargetId' | 'TargetProperty'> {
  return isPlainObject(b) && typeof b['TargetArea'] === 'string' && typeof b['TargetId'] === 'string' && typeof b['TargetProperty'] === 'string';
}

/**
 * Rule 18: a required data source input (ASSET_ATTRIBUTES assetId; ASSET_DATAPOINTS and ATTRIBUTE_WRITE assetId and
 * attributeName; CUSTOM_REST path placeholders) with no configuration value, no `Parameters` default and no binding
 * is an error: such a source can never run. The server checks the same at publish (ContentValidator).
 */
function requiredInputs(ctx: Ctx, bindings: readonly Pick<Binding, 'TargetArea' | 'TargetId' | 'TargetProperty'>[]): ValidationResult[] {
  const out: ValidationResult[] = [];
  for (const [key, def] of Object.entries(ctx.sources)) {
    if (typeof def.SourceType !== 'string' || !sourceTypeOf(ctx.catalog, def.SourceType)) continue;
    const bound = boundInputs(bindings, key);
    const config = isPlainObject(def.Config) ? def.Config : {};
    const defaults = isPlainObject(def.Parameters) ? def.Parameters : {};
    const literals = isPlainObject(config['params']) ? config['params'] : {};
    for (const p of parametersOf(def, ctx.catalog.dataSourceTypes, ctx.catalog.views)) {
      if (!p.required || bound.has(p.name) || hasValue(defaults[p.name]) || (p.config !== undefined && hasValue(config[p.config]))
        || (p.literal !== undefined && hasValue(literals[p.literal]))) continue;
      const where = p.config !== undefined ? `set ${p.config} in its configuration, give Parameters.${p.name} a default or bind it`
        : p.literal !== undefined ? `set it in Config.params, give Parameters.${p.name} a default or bind it`
          : `give Parameters.${p.name} a default or bind it`;
      const hint = p.name === 'assetId' ? ' (for example to a table\'s selected row)' : '';
      out.push(make('required-input-missing', 'error',
        `The data source ${key} needs ${p.name} (${p.description}) and nothing gives it a value: ${where}${hint}. Publishing is blocked until then.`,
        { dataKey: key, parameter: p.name, path: `content.Data.${key}.Parameters.${p.name}` }));
    }
  }
  return out;
}

const TEXT_TOKEN = /\[\[([^\[\]]{1,200})\]\]/g;
/** The fixed states of value-display that work without a definition (docs/presentation.md, "Evaluation"): not reported. */
const FIXED_STATES = new Set(['good', 'warning', 'critical']);

function has(set: ReadonlySet<string> | readonly string[] | undefined, value: string): boolean | undefined {
  if (set === undefined) return undefined;
  return set instanceof Set ? set.has(value) : (set as readonly string[]).includes(value);
}

/** The `[[key]]` keys of a text. */
function textKeys(text: string): string[] {
  return [...text.matchAll(TEXT_TOKEN)].map((m) => m[1] as string);
}

/** The entries of a columns value (an array, or its JSON text). */
function columnEntries(value: unknown): Record<string, unknown>[] {
  let v = value;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v) as unknown;
    } catch {
      return [];
    }
  }
  return Array.isArray(v) ? v.filter(isPlainObject) : [];
}

/** A view, menu, theme or state name (the server's `Names.isWidgetName`). */
const REFERENCE_NAME = /^[a-z][a-z0-9-]{2,62}$/;

/**
 * The strings of a property value with the manifest hint `references`, as the server's dependency scan reads them:
 * array elements and object member values at any depth (member names are not references), only valid names.
 */
export function referencedNames(value: unknown, depth = 0): string[] {
  if (depth > 64) return [];
  if (typeof value === 'string') return REFERENCE_NAME.test(value) ? [value] : [];
  if (Array.isArray(value)) return value.flatMap((v) => referencedNames(v, depth + 1));
  if (isPlainObject(value)) return Object.values(value).flatMap((v) => referencedNames(v, depth + 1));
  return [];
}

/**
 * Rules 22 to 24 (docs/presentation.md, "Builder warnings"), warnings: a `[[key]]` in neither `default` nor `system` (localizable literal
 * properties, column titles, the view's display name); a state definition name that does not exist (properties
 * with the editor hint `state`, column `state`, every string of a property with the manifest hint
 * `references: "state"`); a theme that does not exist (the view's `themeId`, properties with the editor hint `theme`,
 * every string of a property with `references: "theme"`). Silent for what `catalog.presentation` does not know.
 */
function presentationRules(ctx: Ctx): ValidationResult[] {
  const known: PresentationKnowledge | undefined = ctx.catalog.presentation?.();
  if (!known) return [];
  const out: ValidationResult[] = [];
  const keyRule = (text: string, where: string, refs: Refs): void => {
    for (const key of new Set(textKeys(text))) {
      if (has(known.keys, key) === false) {
        out.push(make('localization-key-unknown', 'warning',
          `${where} uses the text key "${key}", which is in neither the default texts nor the system texts; it shows as "${key}".`, refs));
      }
    }
  };
  const stateRule = (name: string, where: string, refs: Refs): void => {
    if (name === '' || FIXED_STATES.has(name) || has(known.stateNames, name) !== false) return;
    out.push(make('state-unknown', 'warning', `${where} names the state definition "${name}", which does not exist; nothing is formatted.`, refs));
  };
  const view = ctx.catalog.view;
  if (view?.displayName) keyRule(view.displayName, 'The display name of the view', { path: 'displayName' });
  if (view?.themeId && has(known.themeIds, view.themeId) === false) {
    out.push(make('theme-unknown', 'warning', 'The theme of the view does not exist any more; the realm default (or no theme) is used.', { path: 'themeId' }));
  }
  for (const [id, node] of ctx.nodes) {
    const type = node.Properties['Type'];
    const m = typeof type === 'string' ? manifestOf(ctx.catalog, type) : undefined;
    if (!m) continue;
    for (const [name, def] of Object.entries(m.properties)) {
      if (!hasOwn(node.Properties, name)) continue;
      const value = node.Properties[name];
      const where = `${widgetLabel(ctx, id)}, property ${name},`;
      if (def.localizable && typeof value === 'string') keyRule(value, where, { widgetId: id });
      if (def.editor === 'state' && typeof value === 'string') stateRule(value.trim(), where, { widgetId: id });
      if (def.editor === 'theme' && typeof value === 'string' && value.trim() !== '' && has(known.themeNames, value.trim()) === false) {
        out.push(make('theme-unknown', 'warning', `${where} names the theme "${value.trim()}", which does not exist.`, { widgetId: id }));
      }
      // The manifest hint `references` (docs/packaging.md, "References"): every string of the value that is a name, at any depth.
      if (def.references === 'state' && def.editor !== 'state') {
        for (const n of new Set(referencedNames(value))) stateRule(n, where, { widgetId: id });
      }
      if (def.references === 'theme' && def.editor !== 'theme') {
        for (const n of new Set(referencedNames(value))) {
          if (has(known.themeNames, n) === false) {
            out.push(make('theme-unknown', 'warning', `${where} names the theme "${n}", which does not exist.`, { widgetId: id }));
          }
        }
      }
      if (def.editor === 'columns') {
        columnEntries(value).forEach((c, i) => {
          const col = `${widgetLabel(ctx, id)}, column ${i + 1},`;
          if (typeof c['title'] === 'string') keyRule(c['title'], col, { widgetId: id });
          if (typeof c['state'] === 'string') stateRule(c['state'].trim(), col, { widgetId: id });
        });
      }
    }
  }
  return out;
}

const COLUMN_ALIGN_VALUES = ['left', 'center', 'right'];
const COLUMN_DISPLAY_VALUES = ['value', 'label', 'both'];
const COLUMN_DATE_FORMATS = ['date', 'time', 'datetime', 'relative'];
const COLUMN_FORMAT_MEMBERS = ['decimals', 'thousands', 'unit', 'percent', 'date'];

/** The problems of one column's `display`, `format` and `marker` members (and `align`); [] when it is fine. */
export function columnProblems(c: Readonly<Record<string, unknown>>): string[] {
  const out: string[] = [];
  if (c['align'] !== undefined && !COLUMN_ALIGN_VALUES.includes(c['align'] as string)) out.push(`align must be one of ${COLUMN_ALIGN_VALUES.join(', ')}`);
  if (c['display'] !== undefined) {
    if (!COLUMN_DISPLAY_VALUES.includes(c['display'] as string)) out.push(`display must be one of ${COLUMN_DISPLAY_VALUES.join(', ')}`);
    else if (c['display'] !== 'value' && !(typeof c['state'] === 'string' && c['state'].trim() !== '')) out.push(`display "${String(c['display'])}" needs a state definition (state)`);
  }
  if (c['marker'] !== undefined && typeof c['marker'] !== 'boolean') out.push('marker must be true or false');
  const f = c['format'];
  if (f !== undefined && f !== null) {
    if (typeof f === 'string') {
      if (!COLUMN_DATE_FORMATS.includes(f) && f !== 'percent') out.push(`format as text must be one of ${[...COLUMN_DATE_FORMATS, 'percent'].join(', ')}`);
    } else if (!isPlainObject(f)) {
      out.push('format must be an object or one of date, time, datetime, relative, percent');
    } else {
      for (const k of Object.keys(f)) if (!COLUMN_FORMAT_MEMBERS.includes(k)) out.push(`format has no member ${k}`);
      const d = f['decimals'];
      if (d !== undefined && !(typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 10)) out.push('format.decimals must be a whole number from 0 to 10');
      if (f['thousands'] !== undefined && typeof f['thousands'] !== 'boolean') out.push('format.thousands must be true or false');
      if (f['percent'] !== undefined && typeof f['percent'] !== 'boolean') out.push('format.percent must be true or false');
      const u = f['unit'];
      if (u !== undefined && !(typeof u === 'string' && u.trim().length <= 20)) out.push('format.unit must be a text of at most 20 characters');
      if (f['date'] !== undefined) {
        if (!COLUMN_DATE_FORMATS.includes(f['date'] as string)) out.push(`format.date must be one of ${COLUMN_DATE_FORMATS.join(', ')}`);
        else if (['decimals', 'thousands', 'unit', 'percent'].some((k) => f[k] !== undefined)) out.push('format.date does not go with the number members (decimals, thousands, unit, percent)');
      }
    }
  }
  return out;
}

/**
 * Rule 26 (docs/views.md, "The document"), a warning: a column of a property with the editor hint `columns` whose `align`,
 * `display`, `format` or `marker` the data-table cannot use (it ignores the member and shows the value as it is).
 * The server does not check columns.
 */
function columnRules(ctx: Ctx): ValidationResult[] {
  const out: ValidationResult[] = [];
  for (const [id, node] of ctx.nodes) {
    const type = node.Properties['Type'];
    const m = typeof type === 'string' ? manifestOf(ctx.catalog, type) : undefined;
    if (!m) continue;
    for (const [name, def] of Object.entries(m.properties)) {
      if (def.editor !== 'columns' || !hasOwn(node.Properties, name)) continue;
      columnEntries(node.Properties[name]).forEach((c, i) => {
        for (const problem of columnProblems(c)) {
          out.push(make('column-invalid', 'warning', `${widgetLabel(ctx, id)}, property ${name}, column ${i + 1}: ${problem}; it is ignored.`, { widgetId: id }));
        }
      });
    }
  }
  return out;
}

const DEPENDENCY_KIND_WORDS: Record<string, string> = {
  view: 'View', widget: 'Widget', library: 'Library', menu: 'Menu', theme: 'Theme', state: 'State definition', localizationKey: 'Text key',
};

/**
 * Rule 25 (docs/packaging.md): an object the saved view needs, directly or through its layout, menus and widgets, that
 * the server reports as missing (`GET /dependencies?deep=true`, `missing: true`). Direct references of the document
 * to widgets, text keys, states and themes are left to widget-type-unknown and rules 22 to 24. A warning: the server
 * saves the view; what is missing shows empty or as its name at run time. Silent while nothing is known.
 */
function dependencyRules(ctx: Ctx): ValidationResult[] {
  const known = ctx.catalog.dependencies?.();
  if (!known) return [];
  const out: ValidationResult[] = [];
  for (const item of known.items) {
    if (item.missing !== true) continue;
    const direct = item.via.filter((v) => v.kind === 'view' && v.name === known.view);
    const indirect = item.via.filter((v) => !(v.kind === 'view' && v.name === known.view));
    if (COVERED_DIRECT_KINDS.has(item.kind) && indirect.length === 0) continue;
    const what = `${DEPENDENCY_KIND_WORDS[item.kind] ?? item.kind} "${item.ref}"`;
    const path = direct[0]?.paths?.[0];
    const refs: Refs = path ? { ...refOfServerPath(ctx.content, path), path } : {};
    const through = indirect.map((v) => `${DEPENDENCY_KIND_WORDS[v.kind]?.toLowerCase() ?? v.kind} "${v.name}"`);
    const where = direct.length && through.length ? `the view and ${through.join(', ')}` : direct.length ? 'the view' : through.join(', ');
    out.push(make('dependency-missing', 'warning',
      `${what} does not exist in this realm (or you may not see it); it is used by ${where}. Saved state; see the Dependencies tab.`, refs));
  }
  return out;
}

/** Rules 19 and 20 (docs/navigation.md, "`view-slot`"): a layout has exactly one `view-slot`; a page or dialog has none. */
function slotRules(ctx: Ctx): ValidationResult[] {
  const type = ctx.catalog.viewType;
  if (!type) return [];
  const slots = [...ctx.nodes.entries()].filter(([, n]) => n.Properties['Type'] === 'view-slot').map(([id]) => id);
  if (type === 'LAYOUT') {
    if (slots.length === 1) return [];
    return [make('layout-slot-count', 'error', slots.length === 0
      ? 'A layout needs one View Slot: the place where its pages are shown. Add one from the palette.'
      : `A layout needs exactly one View Slot; this one has ${slots.length} (${slots.join(', ')}). Remove the extra ones.`,
    slots.length > 1 ? { widgetId: slots[1] } : {})];
  }
  return slots.map((id) => make('slot-outside-layout', 'error',
    `The View Slot "${id}" only works in a layout; this view is a ${type === 'DIALOG' ? 'dialog' : 'page'}. Remove it, or make the view a layout.`,
    { widgetId: id }));
}

/**
 * Rule 21 (docs/navigation.md, "The `NAVIGATE` data source"): a `NAVIGATE` source names exactly one destination: a view (a view name), an allowed
 * URL, or `back: true`. The server checks the same at publish (Java `ContentValidator.navigateProblems`); the members'
 * names and types are structural checks (`structure.ts`, reported under this rule too). An unknown view is a warning.
 */
function navigateRules(ctx: Ctx): ValidationResult[] {
  const out: ValidationResult[] = [];
  for (const [key, def] of Object.entries(ctx.sources)) {
    if (def.SourceType !== 'NAVIGATE') continue;
    const c = isPlainObject(def.Config) ? def.Config : {};
    const refs = { dataKey: key, path: `content.Data.${key}.Config` };
    const view = typeof c['view'] === 'string' && c['view'].trim() !== '' ? c['view'] : undefined;
    const url = typeof c['url'] === 'string' && c['url'] !== '' ? c['url'] : undefined;
    const back = c['back'] === true;
    const count = (view !== undefined ? 1 : 0) + (url !== undefined ? 1 : 0) + (back ? 1 : 0);
    if (count === 0) {
      out.push(make('navigate-config', 'error', `${key} does not say where to go: choose a view, enter a URL or tick "back".`, refs));
    } else if (count > 1) {
      out.push(make('navigate-config', 'error', `${key} names more than one destination: keep only one of the view, the URL and "back".`, refs));
    }
    if (url !== undefined && !isAllowedUrl(url)) {
      out.push(make('navigate-config', 'error', `The URL of ${key} is refused: use http, https, mailto, or a path starting with / or #.`, { ...refs, path: `${refs.path}.url` }));
    }
    if (view !== undefined) {
      if (!WIDGET_NAME_PATTERN.test(view)) {
        out.push(make('navigate-config', 'error', `${key} opens "${view}", which is not a view name (lower case letters, digits and -, 3 to 63 characters).`, { ...refs, path: `${refs.path}.view` }));
      } else if (count === 1 && ctx.catalog.views && !hasOwn(ctx.catalog.views, view)) {
        out.push(make('navigate-config', 'warning', `${key} opens the view "${view}", which the builder does not know (not published, or not visible to you).`, refs));
      }
    }
  }
  return out;
}

function reminders(ctx: Ctx, bindings: Binding[], events: EventLink[]): ValidationResult[] {
  const out: ValidationResult[] = [];
  for (const [key, def] of Object.entries(ctx.sources)) {
    const d = typeof def.SourceType === 'string' ? sourceTypeOf(ctx.catalog, def.SourceType) : undefined;
    if (!d) continue;
    const bound = boundInputs(bindings, key);
    const runByEvent = events.some((e) => e.HandlerArea === 'Data' && e.HandlerId === key && e.HandlerService === 'Execute');
    const runByItself = d.autoExecute && (def.AutoLoad === true || (typeof def.RefreshIntervalSec === 'number' && def.RefreshIntervalSec > 0));
    const runByLive = def.SourceType === 'ASSET_ATTRIBUTES' && def.LiveWebSocket === true && bound.has('assetId');
    if (!runByEvent && !runByItself && !runByLive) {
      out.push(make('source-never-loaded', 'warning', d.autoExecute
        ? `Nothing runs the data source ${key}: switch on AutoLoad, set a refresh interval or link an event to its Execute service.`
        : `Nothing runs the data source ${key}: link an event (for example a button's Clicked) to its Execute service.`,
      { dataKey: key }));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Endpoints for drag to bind

export interface BindableEndpoint {
  area: Area;
  id: string;
  /** `rows`, `Data`, `Parameters.assetId`, a parameter or session field name. */
  property: string;
  baseType: BaseType;
  direction: 'source' | 'target';
  /** For the UI: `Data table "grid-1" . Data`. */
  label: string;
  widgetType?: string;
  /** Known fields of a DATATABLE or JSON output (offered as sub paths). */
  fields?: readonly string[];
  /** A data source input without which the source stays idle. */
  required?: boolean;
}

export interface ActionEndpoint {
  area: Area;
  id: string;
  name: string;
  kind: 'event' | 'service';
  label: string;
  widgetType?: string;
}

export interface Endpoints {
  sources: BindableEndpoint[];
  targets: BindableEndpoint[];
  events: ActionEndpoint[];
  services: ActionEndpoint[];
}

/** Every bindable source and target, every event and every service of the document, with base types. */
export function endpointsOf(document: ViewDocument | ViewContent, catalog: Catalog): Endpoints {
  const ctx = contextOf(document, catalog);
  const out: Endpoints = { sources: [], targets: [], events: [], services: [] };
  for (const [id, node] of ctx.nodes) {
    const type = node.Properties['Type'];
    const m = typeof type === 'string' ? manifestOf(catalog, type) : undefined;
    if (!m) continue;
    const who = widgetLabel(ctx, id);
    const base = { area: 'UI' as const, id, widgetType: m.name };
    for (const [name, p] of Object.entries(m.properties)) {
      if (p.isBindingSource === true) out.sources.push({ ...base, property: name, baseType: p.baseType, direction: 'source', label: `${who} . ${name}` });
      if (p.isBindingTarget === true) out.targets.push({ ...base, property: name, baseType: p.baseType, direction: 'target', label: `${who} . ${name}` });
    }
    if (id !== ctx.rootId && !hasOwn(m.properties, 'Visible')) {
      out.targets.push({ ...base, property: 'Visible', baseType: 'BOOLEAN', direction: 'target', label: `${who} . Visible` });
    }
    for (const name of m.events) out.events.push({ ...base, name, kind: 'event', label: `${who} . ${name}` });
    for (const name of m.services) out.services.push({ ...base, name, kind: 'service', label: `${who} . ${name}` });
  }
  for (const [key, def] of Object.entries(ctx.sources)) {
    const d = typeof def.SourceType === 'string' ? sourceTypeOf(catalog, def.SourceType) : undefined;
    if (!d) continue;
    const base = { area: 'Data' as const, id: key };
    for (const o of d.outputs) {
      const e: BindableEndpoint = { ...base, property: o.name, baseType: o.baseType, direction: 'source', label: `${key} . ${o.name}` };
      if (o.fields) e.fields = o.fields;
      out.sources.push(e);
    }
    for (const p of parametersOf(def, catalog.dataSourceTypes, catalog.views)) {
      out.targets.push({ ...base, property: `Parameters.${p.name}`, baseType: p.baseType, direction: 'target', label: `${key} . ${p.name}`, required: p.required });
    }
    for (const name of d.events) out.events.push({ ...base, name, kind: 'event', label: `${key} . ${name}` });
    for (const name of d.services) out.services.push({ ...base, name, kind: 'service', label: `${key} . ${name}` });
  }
  if (ctx.rootId !== undefined) {
    for (const [name, p] of Object.entries(ctx.parameters)) {
      const e = { area: 'View' as const, id: ctx.rootId, property: name, baseType: p.baseType, label: `parameter ${name}` };
      out.sources.push({ ...e, direction: 'source' });
      out.targets.push({ ...e, direction: 'target' });
    }
    for (const name of VIEW_EVENTS) out.events.push({ area: 'View', id: ctx.rootId, name, kind: 'event', label: `view . ${name}` });
    for (const name of VIEW_SERVICES) out.services.push({ area: 'View', id: ctx.rootId, name, kind: 'service', label: `view . ${name}` });
  }
  for (const [name, t] of Object.entries(SESSION_FIELDS)) {
    out.sources.push({ area: 'Session', id: SESSION_ID, property: name, baseType: t, direction: 'source', label: `session . ${name}` });
  }
  for (const [name, t] of Object.entries(LOCATION_FIELDS)) {
    out.sources.push({ area: 'Location', id: LOCATION_ID, property: name, baseType: t, direction: 'source', label: `location . ${name}` });
  }
  return out;
}

export interface EndpointRef {
  area: Area;
  id: string;
  property: string;
  /** Base type of the chosen (sub) path; default: the declared type of the property, ANY for a sub path. */
  baseType?: BaseType;
}

export interface Candidate extends BindableEndpoint {
  conversion: Conversion;
  /** The binding that feeds this target now (`compatibleTargets`): adding replaces it, so ask first. */
  boundBy?: Binding;
}

function baseTypeOfRef(ctx: Ctx, ref: EndpointRef, side: 'source' | 'target'): BaseType {
  if (ref.baseType) return ref.baseType;
  const r = side === 'source' ? resolveSource(ctx, ref.area, ref.id, ref.property) : resolveTarget(ctx, ref.area, ref.id, ref.property);
  return r.ok && r.baseType !== undefined ? r.baseType : 'ANY';
}

/** Targets a source can be bound to (`isBindingTarget` and `conversion != 'no'`), the source itself excluded. */
export function compatibleTargets(source: EndpointRef, catalog: Catalog, document: ViewDocument | ViewContent): Candidate[] {
  const ctx = contextOf(document, catalog);
  const from = baseTypeOfRef(ctx, source, 'source');
  return endpointsOf(document, catalog).targets
    .filter((t) => !(t.area === source.area && t.id === source.id && t.property === source.property))
    .map((t) => {
      const c: Candidate = { ...t, conversion: catalog.conversion(from, t.baseType) };
      const bound = bindingOfTarget(ctx.content, t.area, t.id, t.property);
      if (bound) c.boundBy = bound;
      return c;
    })
    .filter((c) => c.conversion !== 'no');
}

/** Sources that can feed a target (`isBindingSource` and `conversion != 'no'`), the target itself excluded. */
export function compatibleSources(target: EndpointRef, catalog: Catalog, document: ViewDocument | ViewContent): Candidate[] {
  const ctx = contextOf(document, catalog);
  const to = baseTypeOfRef(ctx, target, 'target');
  return endpointsOf(document, catalog).sources
    .filter((s) => !(s.area === target.area && s.id === target.id && s.property === target.property))
    .map((s) => ({ ...s, conversion: catalog.conversion(s.baseType, to) }))
    .filter((c) => c.conversion !== 'no');
}

/** Events and services for drag of an event onto a widget or a data source. */
export function servicesOf(document: ViewDocument | ViewContent, catalog: Catalog, area: Area, id: string): ActionEndpoint[] {
  return endpointsOf(document, catalog).services.filter((s) => s.area === area && s.id === id);
}

/** Counts for the Problems tab badge. */
export function summarize(results: readonly ValidationResult[]): { errors: number; warnings: number } {
  return {
    errors: results.filter((r) => r.severity === 'error').length,
    warnings: results.filter((r) => r.severity === 'warning').length,
  };
}
