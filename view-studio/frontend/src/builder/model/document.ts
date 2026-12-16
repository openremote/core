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
 * `ViewDocument`: an immutable view document (content plus parameters) with the commands of docs/views.md, "The document". Every
 * command returns a `CommandResult` with a new document; a refused command returns the unchanged document and an
 * `error` (commands never throw for user level mistakes). Untouched subtrees, bindings, events and data sources keep
 * their identity (structural sharing), so the runtime can diff by identity. Everything reachable from a document is
 * frozen.
 *
 * Every command keeps the document valid for the server's structural checks (`checkStructure`): a command that would
 * break one of them is refused. The semantic rules that need the widget manifests (docs/views.md, "Validator rules") are left to
 * `validate`, so that a binding can be drawn before every manifest is known.
 */
import { BASE_TYPES, conversion, type BaseType } from '../../core/base-types.js';
import { manifestOf, type Catalog } from './catalog.js';
import {
  DATA_SOURCE_KEY_PATTERN, EVENT_AREAS, EVENT_NAME_PATTERN, LAYOUT_PROPERTIES, MAX_DEPTH, MAX_NODES,
  MAX_REFRESH_SECONDS, NODE_ID_PATTERN, PROPERTY_NAME_PATTERN, RESERVED_PROPERTIES, SESSION_ID, SOURCE_AREAS,
  SOURCE_TYPES, TARGET_AREAS, WIDGET_NAME_PATTERN, bindingTargetKey, cloneJson, deepFreeze, emptyContent,
  eventPairKey, hasOwn, isJsonValue, isPlainObject, jsonEqual,
  type Area, type Binding, type DataSourceDef, type EventLink, type LayoutPatch, type NodeProperties,
  type ParameterDefs, type SourceType, type ViewContent, type WidgetNode,
} from './content.js';
import { canAccept, isSelfOrDescendant, treeIndex, type TreeIndex } from './selectors.js';
import { checkParameters, isPropertyPath } from './structure.js';

export type CommandErrorCode =
  /** An id, key or name that does not exist. */
  | 'not-found'
  /** A malformed argument (pattern, type, unknown member). */
  | 'invalid'
  /** Well formed but not allowed here (not a container, into itself, the root, an immutable id). */
  | 'refused'
  /** The id, key or event pair exists already. */
  | 'duplicate'
  /** 500 widgets or depth 20 exceeded. */
  | 'limit';

export interface CommandError {
  code: CommandErrorCode;
  /** A sentence for the user. */
  message: string;
}

export interface Removed {
  /** Every removed node id (whole subtrees), in document order. */
  widgets: string[];
  bindings: Binding[];
  events: EventLink[];
  dataSources: string[];
}

export interface CommandResult {
  document: ViewDocument;
  /** False for a refused command and for one that would not change anything; only changed results are recorded. */
  changed: boolean;
  /** Label of the undo entry. */
  label: string;
  /** `addBinding`: the binding that fed the same target before and was replaced. */
  replaced?: Binding;
  /** What a cascade removed in the same step. */
  removed?: Removed;
  /** New node ids (top level nodes of a duplicate or paste), the new data source key, binding id or event id. */
  created?: string[];
  /** `duplicate` and `paste`: old node id to new node id. */
  idMap?: Record<string, string>;
  /** Consecutive results with the same key within the merge window become one undo entry (`setProperty`). */
  mergeKey?: string;
  error?: CommandError;
}

/** Clipboard of `copy` / `paste`: a plain JSON object (safe to put on the system clipboard as text). */
export interface Clipboard {
  format: typeof CLIPBOARD_FORMAT;
  version: 1;
  /** Top level copied subtrees, in document order. */
  widgets: WidgetNode[];
  /**
   * Bindings whose target lies inside the copied subtrees (the source may lie outside: it is kept on paste when it
   * still exists in the destination document).
   */
  bindings: Binding[];
  /**
   * Event links whose trigger lies inside the copied subtrees and whose handler lies inside them or is a data source
   * (kept on paste when that data source exists in the destination document).
   */
  events: EventLink[];
}

export const CLIPBOARD_FORMAT = 'view-studio/widgets';

export type NewDataSource = Omit<DataSourceDef, 'Id' | 'Config'> & { Id?: string; Config?: Record<string, unknown> };
export type DataSourcePatch = Partial<Omit<DataSourceDef, 'Id'>>;
export type NewBinding = Omit<Binding, 'Id'> & { Id?: string };
export type NewEvent = Omit<EventLink, 'Id'> & { Id?: string };

export interface DocumentOptions {
  parameters?: ParameterDefs;
  catalog: Pick<Catalog, 'widgets'>;
}

const SOURCE_DEF_KEYS = ['Id', 'SourceType', 'Config', 'AutoLoad', 'LiveWebSocket', 'RefreshIntervalSec', 'Parameters'];
const BINDING_KEYS = ['Id', 'SourceArea', 'SourceId', 'SourceProperty', 'SourceBaseType', 'TargetArea', 'TargetId',
  'TargetProperty', 'TargetBaseType'];
const EVENT_KEYS = ['Id', 'TriggerArea', 'TriggerId', 'TriggerEvent', 'HandlerArea', 'HandlerId', 'HandlerService'];
const ALIGN_SELF = ['auto', 'flex-start', 'center', 'flex-end', 'stretch', 'baseline'];

// ---------------------------------------------------------------------------------------------------------------
// Tree helpers (pure, structural sharing)

function withChildren(node: WidgetNode, children: WidgetNode[]): WidgetNode {
  return { Properties: node.Properties, Widgets: children };
}

/** Rebuilds the nodes on `path` only; `fn` replaces the node at the end of the path. */
function replaceAt(node: WidgetNode, path: readonly number[], fn: (n: WidgetNode) => WidgetNode): WidgetNode {
  if (path.length === 0) return fn(node);
  const [i, ...rest] = path as [number, ...number[]];
  const children = node.Widgets.slice();
  children[i] = replaceAt(node.Widgets[i] as WidgetNode, rest, fn);
  return withChildren(node, children);
}

/** The tree without the nodes in `ids` (and their subtrees); unchanged subtrees keep their identity. */
function removeNodes(node: WidgetNode, ids: ReadonlySet<string>): WidgetNode {
  let changed = false;
  const children: WidgetNode[] = [];
  for (const c of node.Widgets) {
    if (ids.has(c.Properties.Id)) { changed = true; continue; }
    const c2 = removeNodes(c, ids);
    if (c2 !== c) changed = true;
    children.push(c2);
  }
  return changed ? withChildren(node, children) : node;
}

/** After each node whose id is a key of `copies`, its copy follows as the next sibling. */
function insertCopies(node: WidgetNode, copies: ReadonlyMap<string, WidgetNode>, onPath: ReadonlySet<string>): WidgetNode {
  if (!onPath.has(node.Properties.Id)) return node;
  const children: WidgetNode[] = [];
  for (const c of node.Widgets) {
    children.push(insertCopies(c, copies, onPath));
    const copy = copies.get(c.Properties.Id);
    if (copy) children.push(copy);
  }
  return withChildren(node, children);
}

function clampIndex(index: number | undefined, length: number): number {
  if (index === undefined || !Number.isInteger(index) || index < 0 || index > length) return length;
  return index;
}

/** Allocates `<prefix>-<n>` ids that are not in `used` (n = highest number in use for that prefix + 1). */
class IdAllocator {
  private readonly next = new Map<string, number>();
  constructor(private readonly used: Set<string>) {}

  take(prefix: string): string {
    let n = this.next.get(prefix);
    if (n === undefined) {
      n = 1;
      const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}-(\\d+)$`);
      for (const id of this.used) {
        const m = re.exec(id);
        if (m) n = Math.max(n, Number(m[1]) + 1);
      }
    }
    for (;;) {
      const digits = String(n).length;
      const id = `${prefix.substring(0, 62 - digits)}-${n}`;
      n++;
      if (!this.used.has(id)) {
        this.next.set(prefix, n);
        this.used.add(id);
        return id;
      }
    }
  }
}

function linkIds(content: ViewContent): Set<string> {
  return new Set([...content.DataBindings.map((b) => b.Id), ...content.Events.map((e) => e.Id)]);
}

function isArea(v: unknown, areas: readonly Area[]): v is Area {
  return typeof v === 'string' && (areas as readonly string[]).includes(v);
}

function isBaseTypeName(v: unknown): v is BaseType {
  return typeof v === 'string' && (BASE_TYPES as readonly string[]).includes(v);
}

function emptyRemoved(): Removed {
  return { widgets: [], bindings: [], events: [], dataSources: [] };
}

/** Validates a walkable widget tree from untrusted JSON; returns a problem text or null. */
function treeProblem(node: unknown, ids: Set<string>, depth: number): string | null {
  if (!isPlainObject(node)) return 'a widget node must be an object';
  for (const k of Object.keys(node)) if (k !== 'Properties' && k !== 'Widgets') return `unknown member ${k} in a widget node`;
  const props = node['Properties'];
  if (!isPlainObject(props)) return 'a widget node needs Properties';
  const id = props['Id'];
  if (typeof id !== 'string' || !NODE_ID_PATTERN.test(id)) return `invalid widget id ${String(id)}`;
  if (ids.has(id)) return `widget id ${id} appears twice`;
  ids.add(id);
  if (typeof props['Type'] !== 'string' || !WIDGET_NAME_PATTERN.test(props['Type'])) return `invalid widget type of ${id}`;
  if (!isJsonValue(props)) return `properties of ${id} are not plain JSON`;
  const children = node['Widgets'];
  if (!Array.isArray(children)) return `Widgets of ${id} must be an array`;
  if (depth > MAX_DEPTH) return `widgets can be nested at most ${MAX_DEPTH} levels deep`;
  for (const c of children) {
    const p = treeProblem(c, ids, depth + 1);
    if (p) return p;
  }
  return null;
}

function treeHeight(node: WidgetNode): number {
  return 1 + node.Widgets.reduce((h, c) => Math.max(h, treeHeight(c)), 0);
}

function countNodes(node: WidgetNode): number {
  return 1 + node.Widgets.reduce((n, c) => n + countNodes(c), 0);
}

function layoutValueProblem(name: string, value: unknown): string | null {
  switch (name) {
    case 'Width':
    case 'Height':
      if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? null : `${name} must be a number of pixels from 0`;
      if (typeof value === 'string') return value.trim() !== '' && value.length <= 100 ? null : `${name} must be a CSS size such as 50% or auto`;
      return `${name} must be a number of pixels or a CSS size`;
    case 'Visible':
    case 'Fill':
      return typeof value === 'boolean' ? null : `${name} must be true or false`;
    case 'FlexGrow':
    case 'FlexShrink':
      return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? null : `${name} must be a number from 0`;
    case 'AlignSelf':
      return typeof value === 'string' && ALIGN_SELF.includes(value) ? null : `AlignSelf must be one of ${ALIGN_SELF.join(', ')}`;
    case 'GridColumn':
    case 'GridRow':
    case 'GridColumnSpan':
    case 'GridRowSpan':
      return Number.isInteger(value) && (value as number) >= 1 ? null : `${name} must be a whole number from 1`;
    case 'Left':
    case 'Top':
      return typeof value === 'number' && Number.isFinite(value) ? null : `${name} must be a number of pixels`;
    case 'ZIndex':
      return Number.isInteger(value) ? null : 'ZIndex must be a whole number';
    default:
      return `${name} is not a layout property`;
  }
}

// ---------------------------------------------------------------------------------------------------------------

export class ViewDocument {
  private constructor(
    /** The content JSON (`UI`, `Data`, `DataBindings`, `Events`), frozen. */
    readonly content: ViewContent,
    /** The view parameters (`parameters`), frozen. */
    readonly parameters: Readonly<ParameterDefs>,
    readonly catalog: Pick<Catalog, 'widgets'>,
  ) {}

  /**
   * A document from content JSON (deep copied). Missing `Data`, `DataBindings` and `Events` are added empty. Throws
   * a `TypeError` when the content is not a walkable widget tree (that is a programming error, not a user mistake:
   * content from the server always is one).
   */
  static from(content: unknown, options: DocumentOptions): ViewDocument {
    if (!isPlainObject(content)) throw new TypeError('view content must be an object');
    const c = cloneJson(content) as Record<string, unknown>;
    const problem = treeProblem(c['UI'], new Set(), 1);
    if (problem) throw new TypeError(`view content: ${problem}`);
    if (!isPlainObject(c['Data'])) c['Data'] = {};
    if (!Array.isArray(c['DataBindings'])) c['DataBindings'] = [];
    if (!Array.isArray(c['Events'])) c['Events'] = [];
    const parameters = isPlainObject(options.parameters) ? cloneJson(options.parameters) : {};
    return new ViewDocument(deepFreeze(c as unknown as ViewContent), deepFreeze(parameters), options.catalog);
  }

  /** The document the server stores for a view created without content. */
  static empty(options: DocumentOptions): ViewDocument {
    return ViewDocument.from(emptyContent(), options);
  }

  get root(): WidgetNode {
    return this.content.UI;
  }

  /** `{content, parameters}`, the two members of a view that the builder saves. */
  toJSON(): { content: ViewContent; parameters: ParameterDefs } {
    return { content: this.content, parameters: this.parameters };
  }

  serialize(): string {
    return JSON.stringify(this.toJSON());
  }

  /** The same content and parameters with another catalog (the catalog is not part of the history). */
  withCatalog(catalog: Pick<Catalog, 'widgets'>): ViewDocument {
    return new ViewDocument(this.content, this.parameters, catalog);
  }

  private get index(): TreeIndex {
    return treeIndex(this.content.UI);
  }

  private next(content: ViewContent, label: string, extra: Partial<CommandResult> = {}, parameters = this.parameters): CommandResult {
    return { ...extra, document: new ViewDocument(deepFreeze(content), deepFreeze(parameters), this.catalog), changed: true, label };
  }

  private unchanged(label: string, extra: Partial<CommandResult> = {}): CommandResult {
    return { ...extra, document: this, changed: false, label };
  }

  private fail(label: string, code: CommandErrorCode, message: string): CommandResult {
    return { document: this, changed: false, label, error: { code, message } };
  }

  private nodeIds(): Set<string> {
    return new Set(this.index.order);
  }

  private displayName(type: string): string {
    return manifestOf(this.catalog, type)?.displayName ?? type;
  }

  // ------------------------------------------------------------------------------------------------- widgets

  /** Adds a widget of `type` under `parentId` at `index` (out of range or omitted = at the end). */
  addWidget(type: string, parentId: string, index?: number, props: Record<string, unknown> = {}): CommandResult {
    const label = `Add ${this.displayName(type)}`;
    if (typeof type !== 'string' || !WIDGET_NAME_PATTERN.test(type)) return this.fail(label, 'invalid', `${String(type)} is not a widget type name.`);
    if (!isPlainObject(props)) return this.fail(label, 'invalid', 'Widget properties must be an object.');
    const values: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(props)) {
      if (RESERVED_PROPERTIES.includes(k)) return this.fail(label, 'invalid', `${k} is set by the builder and cannot be given.`);
      if (!PROPERTY_NAME_PATTERN.test(k)) return this.fail(label, 'invalid', `${k} is not a valid property name.`);
      if (v === undefined) continue;
      if (!isJsonValue(v)) return this.fail(label, 'invalid', `The value of ${k} is not plain JSON.`);
      values[k] = cloneJson(v);
    }
    const parent = this.index.byId.get(parentId);
    if (!parent) return this.fail(label, 'not-found', `There is no widget ${parentId}.`);
    const accept = canAccept(this, parentId, type, this.catalog);
    if (!accept.ok) return this.fail(label, accept.code, accept.reason);
    const id = new IdAllocator(this.nodeIds()).take(type);
    const node: WidgetNode = { Properties: { Id: id, Type: type, Area: 'UI', ...values }, Widgets: [] };
    const at = clampIndex(index, parent.node.Widgets.length);
    const UI = replaceAt(this.content.UI, parent.path, (p) => {
      const children = p.Widgets.slice();
      children.splice(at, 0, node);
      return withChildren(p, children);
    });
    return this.next({ ...this.content, UI }, label, { created: [id] });
  }

  /**
   * Moves a widget (its id and bindings are kept). `index` is the position in the new parent's child list after the
   * widget was taken out of its old place; out of range or omitted = at the end. Unchanged when the widget is already
   * there.
   */
  moveWidget(id: string, parentId: string, index?: number): CommandResult {
    const label = `Move ${id}`;
    const entry = this.index.byId.get(id);
    if (!entry) return this.fail(label, 'not-found', `There is no widget ${id}.`);
    if (!this.index.byId.has(parentId)) return this.fail(label, 'not-found', `There is no widget ${parentId}.`);
    const accept = canAccept(this, parentId, entry.node.Properties.Type, this.catalog, id);
    if (!accept.ok) return this.fail(label, accept.code, accept.reason);
    const oldParent = this.index.byId.get(entry.parentId as string)!;
    const oldPos = entry.path[entry.path.length - 1] as number;
    const newParentNode = this.index.byId.get(parentId)!.node;
    const lengthWithout = newParentNode.Widgets.length - (entry.parentId === parentId ? 1 : 0);
    const at = clampIndex(index, lengthWithout);
    if (entry.parentId === parentId && at === oldPos) return this.unchanged(label);
    const without = replaceAt(this.content.UI, oldParent.path, (p) => withChildren(p, p.Widgets.filter((_c, i) => i !== oldPos)));
    const target = treeIndex(without).byId.get(parentId)!;
    const UI = replaceAt(without, target.path, (p) => {
      const children = p.Widgets.slice();
      children.splice(at, 0, entry.node);
      return withChildren(p, children);
    });
    return this.next({ ...this.content, UI }, label);
  }

  /**
   * Removes widgets with their whole subtrees and every binding and event link that touches a removed node, in one
   * step. The root cannot be removed.
   */
  removeWidgets(ids: readonly string[]): CommandResult {
    const unique = [...new Set(ids)];
    const label = unique.length === 1 ? `Delete ${unique[0]}` : `Delete ${unique.length} widgets`;
    if (unique.length === 0) return this.unchanged(label);
    for (const id of unique) {
      const entry = this.index.byId.get(id);
      if (!entry) return this.fail(label, 'not-found', `There is no widget ${id}.`);
      if (entry.parentId === undefined) return this.fail(label, 'refused', 'The root widget cannot be deleted.');
    }
    const top = new Set(unique);
    const UI = removeNodes(this.content.UI, top);
    const remaining = new Set(treeIndex(UI).order);
    const gone = this.index.order.filter((id) => !remaining.has(id));
    const goneSet = new Set(gone);
    const hits = (area: Area, id: string): boolean => area === 'UI' && goneSet.has(id);
    const removedBindings = this.content.DataBindings.filter((b) => hits(b.SourceArea, b.SourceId) || hits(b.TargetArea, b.TargetId));
    const removedEvents = this.content.Events.filter((e) => hits(e.TriggerArea, e.TriggerId) || hits(e.HandlerArea, e.HandlerId));
    const content: ViewContent = {
      ...this.content,
      UI,
      DataBindings: removedBindings.length ? this.content.DataBindings.filter((b) => !removedBindings.includes(b)) : this.content.DataBindings,
      Events: removedEvents.length ? this.content.Events.filter((e) => !removedEvents.includes(e)) : this.content.Events,
    };
    return this.next(content, label, { removed: { ...emptyRemoved(), widgets: gone, bindings: removedBindings, events: removedEvents } });
  }

  /** Sets a widget or layout property; `undefined` removes it. `Id`, `Type` and `Area` cannot be set. */
  setProperty(id: string, name: string, value: unknown): CommandResult {
    const label = `Change ${name} of ${id}`;
    const entry = this.index.byId.get(id);
    if (!entry) return this.fail(label, 'not-found', `There is no widget ${id}.`);
    if (RESERVED_PROPERTIES.includes(name)) return this.fail(label, 'refused', `${name} cannot be changed.`);
    if (typeof name !== 'string' || !PROPERTY_NAME_PATTERN.test(name)) return this.fail(label, 'invalid', `${String(name)} is not a valid property name.`);
    if (value !== undefined && !isJsonValue(value)) return this.fail(label, 'invalid', `The value of ${name} is not plain JSON.`);
    if (value !== undefined && value !== null && hasOwn(LAYOUT_PROPERTIES, name)) {
      const problem = layoutValueProblem(name, value);
      if (problem) return this.fail(label, 'invalid', `${problem}.`);
    }
    const props = entry.node.Properties;
    const had = hasOwn(props, name);
    if (value === undefined ? !had : had && jsonEqual(props[name], value)) return this.unchanged(label);
    const next: NodeProperties = { ...props };
    if (value === undefined) delete next[name];
    else next[name] = cloneJson(value);
    const UI = replaceAt(this.content.UI, entry.path, (n) => ({ Properties: next, Widgets: n.Widgets }));
    return this.next({ ...this.content, UI }, label, { mergeKey: `property:${id}:${name}` });
  }

  /**
   * Sets reserved layout properties (docs/views.md, "Layout") of a widget; `undefined` or `null` removes one (back to the
   * default). Which ones apply depends on the parent; this command stores what it is given if the value is valid.
   */
  setLayout(id: string, patch: LayoutPatch): CommandResult {
    const label = `Change layout of ${id}`;
    const entry = this.index.byId.get(id);
    if (!entry) return this.fail(label, 'not-found', `There is no widget ${id}.`);
    if (!isPlainObject(patch)) return this.fail(label, 'invalid', 'The layout must be an object.');
    const next: NodeProperties = { ...entry.node.Properties };
    for (const [k, v] of Object.entries(patch)) {
      if (!hasOwn(LAYOUT_PROPERTIES, k)) return this.fail(label, 'invalid', `${k} is not a layout property.`);
      if (v === undefined || v === null) { delete next[k]; continue; }
      if (k === 'Fill' && entry.parentId !== undefined) return this.fail(label, 'invalid', 'Fill applies to the root widget only.');
      const problem = layoutValueProblem(k, v);
      if (problem) return this.fail(label, 'invalid', `${problem}.`);
      next[k] = v;
    }
    if (jsonEqual(next, entry.node.Properties)) return this.unchanged(label);
    const UI = replaceAt(this.content.UI, entry.path, (n) => ({ Properties: next, Widgets: n.Widgets }));
    return this.next({ ...this.content, UI }, label, { mergeKey: `layout:${id}:${Object.keys(patch).sort().join(',')}` });
  }

  // ------------------------------------------------------------------------------------------------- copy, duplicate, paste

  /** The given widgets that are not inside another given widget, in document order. */
  private topLevel(ids: readonly string[]): string[] {
    const set = new Set(ids);
    return this.index.order.filter((id) => set.has(id) && ![...set].some((other) => other !== id && isSelfOrDescendant(this, id, other)));
  }

  /**
   * The subtrees of `ids` as a clipboard, with the bindings whose target lies inside them and the event links whose
   * trigger lies inside them and whose handler lies inside them or is a data source (docs/views.md, "The document").
   */
  copy(ids: readonly string[]): { clipboard?: Clipboard; error?: CommandError } {
    for (const id of ids) {
      const entry = this.index.byId.get(id);
      if (!entry) return { error: { code: 'not-found', message: `There is no widget ${id}.` } };
      if (entry.parentId === undefined) return { error: { code: 'refused', message: 'The root widget cannot be copied.' } };
    }
    const top = this.topLevel(ids);
    if (top.length === 0) return { error: { code: 'invalid', message: 'Nothing is selected.' } };
    const inside = new Set(top.flatMap((id) => this.subtree(id)));
    const isIn = (area: Area, id: string): boolean => area === 'UI' && inside.has(id);
    return {
      clipboard: {
        format: CLIPBOARD_FORMAT,
        version: 1,
        widgets: top.map((id) => cloneJson(this.index.byId.get(id)!.node)),
        bindings: cloneJson(this.content.DataBindings.filter((b) => isIn(b.TargetArea, b.TargetId))),
        events: cloneJson(this.content.Events.filter((e) => isIn(e.TriggerArea, e.TriggerId)
          && (isIn(e.HandlerArea, e.HandlerId) || e.HandlerArea === 'Data'))),
      },
    };
  }

  private subtree(id: string): string[] {
    const out: string[] = [];
    const visit = (n: WidgetNode): void => { out.push(n.Properties.Id); n.Widgets.forEach(visit); };
    const entry = this.index.byId.get(id);
    if (entry) visit(entry.node);
    return out;
  }

  /**
   * True when the source of a binding that is not copied itself still exists in this document (so that a copy of
   * the binding can keep it): a widget, a data source, a declared view parameter or the session.
   */
  private externalSourceExists(area: Area, id: string, property: string): boolean {
    switch (area) {
      case 'UI': return this.index.byId.has(id);
      case 'Data': return hasOwn(this.content.Data, id);
      case 'View': return hasOwn(this.parameters, property);
      case 'Session': return id === SESSION_ID;
      default: return false;
    }
  }

  /**
   * Copies of the nodes with new ids, and the bindings and links remapped: a binding whose target was copied keeps
   * a copied source (remapped) or a source outside the copy that exists in this document (a `View` source is
   * addressed with this document's root id); an event link whose trigger was copied keeps a copied handler
   * (remapped) or a data source handler that exists in this document. Everything else is dropped.
   */
  private remap(nodes: readonly WidgetNode[], bindings: readonly Binding[], events: readonly EventLink[]):
    { copies: WidgetNode[]; idMap: Record<string, string>; bindings: Binding[]; events: EventLink[] } {
    const nodeIds = new IdAllocator(this.nodeIds());
    const links = new IdAllocator(linkIds(this.content));
    const idMap: Record<string, string> = {};
    const copyNode = (n: WidgetNode): WidgetNode => {
      const id = nodeIds.take(n.Properties.Type);
      idMap[n.Properties.Id] = id;
      return { Properties: { ...cloneJson(n.Properties), Id: id, Area: 'UI' }, Widgets: n.Widgets.map(copyNode) };
    };
    const copies = nodes.map(copyNode);
    const mapped = (area: Area, id: string): boolean => area === 'UI' && hasOwn(idMap, id);
    const byTarget = new Map<string, Binding>();
    for (const b of bindings) {
      if (!mapped(b.TargetArea, b.TargetId)) continue;
      let sourceId: string;
      if (mapped(b.SourceArea, b.SourceId)) sourceId = idMap[b.SourceId] as string;
      else if (this.externalSourceExists(b.SourceArea, b.SourceId, b.SourceProperty)) {
        sourceId = b.SourceArea === 'View' ? this.content.UI.Properties.Id : b.SourceId;
      } else continue;
      const nb: Binding = { ...b, Id: '', SourceId: sourceId, TargetId: idMap[b.TargetId] as string };
      if (nb.SourceArea === nb.TargetArea && nb.SourceId === nb.TargetId && nb.SourceProperty === nb.TargetProperty) continue;
      byTarget.delete(bindingTargetKey(nb));
      byTarget.set(bindingTargetKey(nb), nb);
    }
    const copiedBindings = [...byTarget.values()].map((b) => ({ ...b, Id: links.take('b') }));
    const pairs = new Map<string, EventLink>();
    for (const e of events) {
      if (!mapped(e.TriggerArea, e.TriggerId)) continue;
      let handlerId: string;
      if (mapped(e.HandlerArea, e.HandlerId)) handlerId = idMap[e.HandlerId] as string;
      else if (e.HandlerArea === 'Data' && hasOwn(this.content.Data, e.HandlerId)) handlerId = e.HandlerId;
      else continue;
      const ne: EventLink = { ...e, Id: '', TriggerId: idMap[e.TriggerId] as string, HandlerId: handlerId };
      if (!pairs.has(eventPairKey(ne))) pairs.set(eventPairKey(ne), { ...ne, Id: links.take('e') });
    }
    return { copies, idMap, bindings: copiedBindings, events: [...pairs.values()] };
  }

  /**
   * Duplicates widgets: each copy (new ids) is inserted right after its original. Bindings whose target lies inside
   * the duplicated subtrees are copied (a source inside is remapped, a source outside is kept: a duplicated table
   * keeps its data source); event links whose trigger lies inside are copied when their handler lies inside
   * (remapped) or is a data source.
   */
  duplicate(ids: readonly string[]): CommandResult {
    const label = ids.length === 1 ? `Duplicate ${ids[0]}` : `Duplicate ${ids.length} widgets`;
    const copied = this.copy(ids);
    if (copied.error) return this.fail(label, copied.error.code, copied.error.message);
    const clip = copied.clipboard as Clipboard;
    const top = this.topLevel(ids);
    const added = clip.widgets.reduce((n, w) => n + countNodes(w), 0);
    if (this.index.order.length + added > MAX_NODES) return this.fail(label, 'limit', `A view holds at most ${MAX_NODES} widgets.`);
    const { copies, idMap, bindings, events } = this.remap(clip.widgets, clip.bindings, clip.events);
    const copiesByOriginal = new Map(top.map((id, i) => [id, copies[i] as WidgetNode]));
    const onPath = new Set<string>();
    for (const id of top) {
      let p = this.index.byId.get(id)!.parentId;
      while (p !== undefined) { onPath.add(p); p = this.index.byId.get(p)!.parentId; }
    }
    const UI = insertCopies(this.content.UI, copiesByOriginal, onPath);
    const content: ViewContent = {
      ...this.content,
      UI,
      DataBindings: bindings.length ? [...this.content.DataBindings, ...bindings] : this.content.DataBindings,
      Events: events.length ? [...this.content.Events, ...events] : this.content.Events,
    };
    return this.next(content, label, { created: copies.map((c) => c.Properties.Id), idMap });
  }

  /**
   * Pastes a clipboard under `parentId` at `index` (omitted = at the end) with new ids. Clipboard content is
   * untrusted (it may come from the system clipboard): it is checked. Bindings are kept when their target is a pasted
   * widget and their source is a pasted widget or exists in this document; event links when their trigger is a
   * pasted widget and their handler is a pasted widget or a data source of this document.
   */
  paste(clipboard: unknown, parentId: string, index?: number): CommandResult {
    let label = 'Paste';
    if (!isPlainObject(clipboard) || clipboard['format'] !== CLIPBOARD_FORMAT || clipboard['version'] !== 1
      || !Array.isArray(clipboard['widgets'])) {
      return this.fail(label, 'invalid', 'The clipboard does not hold widgets of a view.');
    }
    const widgets = clipboard['widgets'] as unknown[];
    label = widgets.length === 1 ? 'Paste 1 widget' : `Paste ${widgets.length} widgets`;
    if (widgets.length === 0) return this.fail(label, 'invalid', 'The clipboard is empty.');
    const ids = new Set<string>();
    for (const w of widgets) {
      const problem = treeProblem(w, ids, 1);
      if (problem) return this.fail(label, 'invalid', `The clipboard cannot be pasted: ${problem}.`);
    }
    const nodes = widgets as WidgetNode[];
    const parent = this.index.byId.get(parentId);
    if (!parent) return this.fail(label, 'not-found', `There is no widget ${parentId}.`);
    for (const n of nodes) {
      const accept = canAccept(this, parentId, n.Properties.Type, this.catalog);
      if (!accept.ok) return this.fail(label, accept.code, accept.reason);
    }
    const added = nodes.reduce((n, w) => n + countNodes(w), 0);
    if (this.index.order.length + added > MAX_NODES) return this.fail(label, 'limit', `A view holds at most ${MAX_NODES} widgets.`);
    if (parent.depth + Math.max(...nodes.map(treeHeight)) > MAX_DEPTH) {
      return this.fail(label, 'limit', `Widgets can be nested at most ${MAX_DEPTH} levels deep.`);
    }
    const notContainer = (n: WidgetNode): string | undefined => {
      const m = manifestOf(this.catalog, n.Properties.Type);
      if (n.Widgets.length > 0 && m && m.isContainer !== true) return m.displayName;
      for (const c of n.Widgets) { const r = notContainer(c); if (r) return r; }
      return undefined;
    };
    for (const n of nodes) {
      const bad = notContainer(n);
      if (bad) return this.fail(label, 'refused', `${bad} is not a container and cannot have children.`);
    }
    const validBinding = (b: unknown): b is Binding => isPlainObject(b) && Object.keys(b).every((k) => BINDING_KEYS.includes(k))
      && isArea(b['SourceArea'], SOURCE_AREAS) && b['TargetArea'] === 'UI' && typeof b['SourceId'] === 'string' && typeof b['TargetId'] === 'string'
      && isPropertyPath(b['SourceProperty']) && isPropertyPath(b['TargetProperty'])
      && isBaseTypeName(b['SourceBaseType']) && isBaseTypeName(b['TargetBaseType'])
      && conversion(b['SourceBaseType'], b['TargetBaseType']) !== 'no'
      && !(b['SourceArea'] === b['TargetArea'] && b['SourceId'] === b['TargetId'] && b['SourceProperty'] === b['TargetProperty']);
    const validEvent = (e: unknown): e is EventLink => isPlainObject(e) && Object.keys(e).every((k) => EVENT_KEYS.includes(k))
      && e['TriggerArea'] === 'UI' && (e['HandlerArea'] === 'UI' || e['HandlerArea'] === 'Data') && typeof e['TriggerId'] === 'string' && typeof e['HandlerId'] === 'string'
      && typeof e['TriggerEvent'] === 'string' && EVENT_NAME_PATTERN.test(e['TriggerEvent'])
      && typeof e['HandlerService'] === 'string' && EVENT_NAME_PATTERN.test(e['HandlerService']);
    const rawBindings = Array.isArray(clipboard['bindings']) ? (clipboard['bindings'] as unknown[]).filter(validBinding) : [];
    const rawEvents = Array.isArray(clipboard['events']) ? (clipboard['events'] as unknown[]).filter(validEvent) : [];
    const { copies, idMap, bindings, events } = this.remap(nodes, rawBindings, rawEvents);
    const at = clampIndex(index, parent.node.Widgets.length);
    const UI = replaceAt(this.content.UI, parent.path, (p) => {
      const children = p.Widgets.slice();
      children.splice(at, 0, ...copies);
      return withChildren(p, children);
    });
    const content: ViewContent = {
      ...this.content,
      UI,
      DataBindings: bindings.length ? [...this.content.DataBindings, ...bindings] : this.content.DataBindings,
      Events: events.length ? [...this.content.Events, ...events] : this.content.Events,
    };
    return this.next(content, label, { created: copies.map((c) => c.Properties.Id), idMap });
  }

  // ------------------------------------------------------------------------------------------------- data sources

  private sourceProblem(def: Record<string, unknown>, partial: boolean): string | null {
    for (const k of Object.keys(def)) if (!SOURCE_DEF_KEYS.includes(k)) return `${k} is not a member of a data source.`;
    if (!partial || hasOwn(def, 'SourceType')) {
      if (!(SOURCE_TYPES as readonly unknown[]).includes(def['SourceType'])) return `${String(def['SourceType'])} is not a data source type.`;
    }
    for (const k of ['Config', 'Parameters']) {
      const v = def[k];
      if (v !== undefined && (!isPlainObject(v) || !isJsonValue(Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined))))) {
        return `${k} must be an object of plain JSON values.`;
      }
    }
    for (const k of ['AutoLoad', 'LiveWebSocket']) {
      if (def[k] !== undefined && typeof def[k] !== 'boolean') return `${k} must be true or false.`;
    }
    const r = def['RefreshIntervalSec'];
    if (r !== undefined && !(Number.isInteger(r) && (r as number) >= 0 && (r as number) <= MAX_REFRESH_SECONDS)) {
      return `RefreshIntervalSec must be a whole number of seconds from 0 to ${MAX_REFRESH_SECONDS}.`;
    }
    return null;
  }

  /** Adds a data source under `key` (immutable afterwards). `Id` is generated when omitted; the flags default to off. */
  addDataSource(key: string, def: NewDataSource): CommandResult {
    const label = `Add data source ${key}`;
    if (typeof key !== 'string' || !DATA_SOURCE_KEY_PATTERN.test(key)) {
      return this.fail(label, 'invalid', 'A data source name starts with a letter and has only letters, digits and _ (at most 63).');
    }
    if (hasOwn(this.content.Data, key)) return this.fail(label, 'duplicate', `There is already a data source ${key}.`);
    if (!isPlainObject(def)) return this.fail(label, 'invalid', 'The data source must be an object.');
    const problem = this.sourceProblem(def, false);
    if (problem) return this.fail(label, 'invalid', problem);
    const usedIds = new Set(Object.values(this.content.Data).map((d) => d.Id));
    let id = def.Id;
    if (id !== undefined) {
      if (typeof id !== 'string' || !NODE_ID_PATTERN.test(id)) return this.fail(label, 'invalid', `${String(id)} is not a valid id.`);
      if (usedIds.has(id)) return this.fail(label, 'duplicate', `The data source id ${id} is in use.`);
    } else {
      id = new IdAllocator(usedIds).take('ds');
    }
    const strip = (o: Record<string, unknown> | undefined): Record<string, unknown> =>
      Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined).map(([k, v]) => [k, cloneJson(v)]));
    const source: DataSourceDef = {
      Id: id,
      SourceType: def.SourceType as SourceType,
      Config: strip(def.Config),
      AutoLoad: def.AutoLoad ?? false,
      LiveWebSocket: def.LiveWebSocket ?? false,
      RefreshIntervalSec: def.RefreshIntervalSec ?? 0,
      Parameters: strip(def.Parameters),
    };
    return this.next({ ...this.content, Data: { ...this.content.Data, [key]: source } }, label, { created: [key] });
  }

  /**
   * Changes members of a data source. `Config` and `Parameters` are merged member by member (`undefined` removes a
   * member, `null` is kept as a value); the other members are replaced. `Id` and the key are immutable.
   */
  updateDataSource(key: string, patch: DataSourcePatch): CommandResult {
    const label = `Edit data source ${key}`;
    const current = hasOwn(this.content.Data, key) ? this.content.Data[key] : undefined;
    if (!current) return this.fail(label, 'not-found', `There is no data source ${key}.`);
    if (!isPlainObject(patch)) return this.fail(label, 'invalid', 'The change must be an object.');
    if (hasOwn(patch, 'Id')) return this.fail(label, 'refused', 'The id of a data source cannot be changed.');
    const problem = this.sourceProblem(patch, true);
    if (problem) return this.fail(label, 'invalid', problem);
    const next: Record<string, unknown> = { ...current };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      if (k === 'Config' || k === 'Parameters') {
        const merged: Record<string, unknown> = { ...(current[k] ?? {}) };
        for (const [mk, mv] of Object.entries(v as Record<string, unknown>)) {
          if (mv === undefined) delete merged[mk];
          else merged[mk] = cloneJson(mv);
        }
        next[k] = merged;
      } else {
        next[k] = v;
      }
    }
    if (jsonEqual(next, current)) return this.unchanged(label);
    return this.next({ ...this.content, Data: { ...this.content.Data, [key]: next as unknown as DataSourceDef } }, label);
  }

  /** Removes a data source with every binding and event link that touches it, in one step. */
  removeDataSource(key: string): CommandResult {
    const label = `Remove data source ${key}`;
    if (!hasOwn(this.content.Data, key)) return this.fail(label, 'not-found', `There is no data source ${key}.`);
    const hits = (area: Area, id: string): boolean => area === 'Data' && id === key;
    const bindings = this.content.DataBindings.filter((b) => hits(b.SourceArea, b.SourceId) || hits(b.TargetArea, b.TargetId));
    const events = this.content.Events.filter((e) => hits(e.TriggerArea, e.TriggerId) || hits(e.HandlerArea, e.HandlerId));
    const Data = { ...this.content.Data };
    delete Data[key];
    const content: ViewContent = {
      ...this.content,
      Data,
      DataBindings: bindings.length ? this.content.DataBindings.filter((b) => !bindings.includes(b)) : this.content.DataBindings,
      Events: events.length ? this.content.Events.filter((e) => !events.includes(e)) : this.content.Events,
    };
    return this.next(content, label, { removed: { ...emptyRemoved(), bindings, events, dataSources: [key] } });
  }

  // ------------------------------------------------------------------------------------------------- bindings and events

  /** Problem text when `id` of `area` does not name something in the document. */
  private referenceProblem(area: Area, id: unknown): string | null {
    if (typeof id !== 'string') return 'An id must be text.';
    switch (area) {
      case 'UI': return this.index.byId.has(id) ? null : `There is no widget ${id}.`;
      case 'Data': return hasOwn(this.content.Data, id) ? null : `There is no data source ${id}.`;
      case 'View': return id === this.content.UI.Properties.Id ? null
        : `View parameters are addressed with the root widget id ${this.content.UI.Properties.Id}.`;
      default: return id === SESSION_ID ? null : 'The Session area has the single id Session.';
    }
  }

  private linkIdProblem(id: unknown): string | null {
    if (id === undefined) return null;
    if (typeof id !== 'string' || !NODE_ID_PATTERN.test(id)) return `${String(id)} is not a valid id.`;
    if (linkIds(this.content).has(id)) return `The id ${id} is in use by another binding or event link.`;
    return null;
  }

  /**
   * Adds a binding (`Id` generated when omitted). A binding to a target that already has a source replaces that
   * binding; the result reports it in `replaced` (the UI asks first, see `bindingOfTarget`). Adding a binding that
   * exists already (same source, target and types) changes nothing.
   */
  addBinding(b: NewBinding): CommandResult {
    let label = 'Add binding';
    if (!isPlainObject(b)) return this.fail(label, 'invalid', 'A binding must be an object.');
    label = `Bind ${String(b.TargetId)}.${String(b.TargetProperty)}`;
    for (const k of Object.keys(b)) if (!BINDING_KEYS.includes(k)) return this.fail(label, 'invalid', `${k} is not a member of a binding.`);
    if (!isArea(b.SourceArea, SOURCE_AREAS)) return this.fail(label, 'invalid', `${String(b.SourceArea)} is not a source area.`);
    if (b.TargetArea === 'Session') return this.fail(label, 'refused', 'Session values can only be a source.');
    if (!isArea(b.TargetArea, TARGET_AREAS)) return this.fail(label, 'invalid', `${String(b.TargetArea)} is not a target area.`);
    const r = b as unknown as Record<string, unknown>;
    for (const side of ['Source', 'Target']) {
      const area = r[`${side}Area`] as Area;
      const problem = this.referenceProblem(area, r[`${side}Id`]);
      if (problem) return this.fail(label, 'not-found', problem);
      const property = r[`${side}Property`];
      if (!isPropertyPath(property)) return this.fail(label, 'invalid', `${String(property)} is not a property path.`);
      if (area === 'View' && !hasOwn(this.parameters, property)) {
        return this.fail(label, 'not-found', `The view has no parameter ${property}.`);
      }
      const type = r[`${side}BaseType`];
      if (!isBaseTypeName(type)) return this.fail(label, 'invalid', `${String(type)} is not a base type.`);
    }
    if (conversion(b.SourceBaseType, b.TargetBaseType) === 'no') {
      return this.fail(label, 'refused', `A ${b.SourceBaseType} value cannot be converted to ${b.TargetBaseType}.`);
    }
    if (b.SourceArea === b.TargetArea && b.SourceId === b.TargetId && b.SourceProperty === b.TargetProperty) {
      return this.fail(label, 'refused', 'A binding cannot connect a property to itself.');
    }
    const idProblem = this.linkIdProblem(b.Id);
    if (idProblem) return this.fail(label, b.Id !== undefined && typeof b.Id === 'string' && NODE_ID_PATTERN.test(b.Id) ? 'duplicate' : 'invalid', idProblem);
    const key = bindingTargetKey(b as Binding);
    const existing = this.content.DataBindings.filter((x) => bindingTargetKey(x) === key);
    const same = existing.length === 1 && existing[0]!.SourceArea === b.SourceArea && existing[0]!.SourceId === b.SourceId
      && existing[0]!.SourceProperty === b.SourceProperty && existing[0]!.SourceBaseType === b.SourceBaseType
      && existing[0]!.TargetBaseType === b.TargetBaseType && (b.Id === undefined || b.Id === existing[0]!.Id);
    if (same) return this.unchanged(label);
    const id = b.Id ?? new IdAllocator(linkIds(this.content)).take('b');
    const binding: Binding = {
      Id: id, SourceArea: b.SourceArea, SourceId: b.SourceId, SourceProperty: b.SourceProperty, SourceBaseType: b.SourceBaseType,
      TargetArea: b.TargetArea, TargetId: b.TargetId, TargetProperty: b.TargetProperty, TargetBaseType: b.TargetBaseType,
    };
    let DataBindings: Binding[];
    if (existing.length) {
      const first = this.content.DataBindings.indexOf(existing[0] as Binding);
      DataBindings = this.content.DataBindings.filter((x) => !existing.includes(x));
      DataBindings.splice(first, 0, binding);
    } else {
      DataBindings = [...this.content.DataBindings, binding];
    }
    const extra: Partial<CommandResult> = { created: [id] };
    if (existing.length) {
      extra.replaced = existing[0] as Binding;
      extra.removed = { ...emptyRemoved(), bindings: existing };
    }
    return this.next({ ...this.content, DataBindings }, label, extra);
  }

  removeBinding(id: string): CommandResult {
    const label = `Remove binding ${id}`;
    const b = this.content.DataBindings.find((x) => x.Id === id);
    if (!b) return this.fail(label, 'not-found', `There is no binding ${id}.`);
    return this.next({ ...this.content, DataBindings: this.content.DataBindings.filter((x) => x !== b) }, label,
      { removed: { ...emptyRemoved(), bindings: [b] } });
  }

  /** Adds an event link (`Id` generated when omitted). The same trigger and handler pair is refused as a duplicate. */
  addEvent(e: NewEvent): CommandResult {
    let label = 'Add event link';
    if (!isPlainObject(e)) return this.fail(label, 'invalid', 'An event link must be an object.');
    label = `Link ${String(e.TriggerEvent)} to ${String(e.HandlerService)}`;
    for (const k of Object.keys(e)) if (!EVENT_KEYS.includes(k)) return this.fail(label, 'invalid', `${k} is not a member of an event link.`);
    const r = e as unknown as Record<string, unknown>;
    for (const side of ['Trigger', 'Handler']) {
      const area = r[`${side}Area`];
      if (!isArea(area, EVENT_AREAS)) return this.fail(label, 'invalid', `${String(area)} cannot be used in an event link.`);
      const problem = this.referenceProblem(area, r[`${side}Id`]);
      if (problem) return this.fail(label, 'not-found', problem);
      const name = side === 'Trigger' ? e.TriggerEvent : e.HandlerService;
      if (typeof name !== 'string' || !EVENT_NAME_PATTERN.test(name)) return this.fail(label, 'invalid', `${String(name)} is not a valid event or service name.`);
    }
    const idProblem = this.linkIdProblem(e.Id);
    if (idProblem) return this.fail(label, typeof e.Id === 'string' && NODE_ID_PATTERN.test(e.Id) ? 'duplicate' : 'invalid', idProblem);
    const link: EventLink = {
      Id: '', TriggerArea: e.TriggerArea, TriggerId: e.TriggerId, TriggerEvent: e.TriggerEvent,
      HandlerArea: e.HandlerArea, HandlerId: e.HandlerId, HandlerService: e.HandlerService,
    };
    if (this.content.Events.some((x) => eventPairKey(x) === eventPairKey(link))) {
      return this.fail(label, 'duplicate', 'This event already runs this service.');
    }
    link.Id = e.Id ?? new IdAllocator(linkIds(this.content)).take('e');
    return this.next({ ...this.content, Events: [...this.content.Events, link] }, label, { created: [link.Id] });
  }

  removeEvent(id: string): CommandResult {
    const label = `Remove event link ${id}`;
    const e = this.content.Events.find((x) => x.Id === id);
    if (!e) return this.fail(label, 'not-found', `There is no event link ${id}.`);
    return this.next({ ...this.content, Events: this.content.Events.filter((x) => x !== e) }, label,
      { removed: { ...emptyRemoved(), events: [e] } });
  }

  // ------------------------------------------------------------------------------------------------- parameters

  /**
   * Replaces the view parameters (checked as the server does). Bindings to or from a parameter that no longer exists
   * are removed in the same step and reported in `removed` (a rename is a remove plus an add).
   */
  setParameters(defs: ParameterDefs): CommandResult {
    const label = 'Edit parameters';
    const problems = checkParameters(defs);
    if (problems.length) {
      return this.fail(label, 'invalid', problems.slice(0, 3).map((p) => `${p.path} ${p.message}`).join('; '));
    }
    const next: ParameterDefs = isPlainObject(defs) ? cloneJson(defs) : {};
    if (jsonEqual(next, this.parameters)) return this.unchanged(label);
    const gone = (area: Area, property: string): boolean => area === 'View' && !hasOwn(next, property);
    const bindings = this.content.DataBindings.filter((b) => gone(b.SourceArea, b.SourceProperty) || gone(b.TargetArea, b.TargetProperty));
    const content = bindings.length
      ? { ...this.content, DataBindings: this.content.DataBindings.filter((b) => !bindings.includes(b)) }
      : this.content;
    return this.next(content, label, bindings.length ? { removed: { ...emptyRemoved(), bindings } } : {}, next);
  }
}
