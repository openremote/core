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
 * The widget tree of a view instance (docs/views.md, "Layout"): one `WidgetHost` per node, child host elements as light
 * DOM children of the parent's host element (containers project them through a `<slot>`), reserved layout
 * properties applied to the child host element, an inline error box (with a slot, so children stay visible) for a
 * widget that fails to load or to mount.
 *
 * `reconcile` applies a changed document with the smallest remount (builder):
 * 1. Nodes are matched by id. A node whose id exists with the same `Type` (and that is not switching between root and
 *    child) keeps its host: changed widget properties are sent with one `setProps`, removed ones fall back to the
 *    manifest default (or null); changed layout properties or a changed parent kind re-apply the layout style.
 * 2. New ids and nodes whose `Type` changed get a new host (created now, mounted after the walk, top down).
 * 3. The new tree is walked top down; every child element is put into its parent's element at its index with
 *    `insertBefore`, and only if it is not already there. Moving an element in the DOM does not remount the widget;
 *    untouched siblings are not touched at all.
 * 4. Hosts of ids that are gone (or replaced) are destroyed last, after every surviving child was moved out of them.
 */
import { WidgetHost, sameValue, type CtxResources, type WidgetMode, type WidgetServices } from '../core/widget-host.js';
import type { WidgetManifest } from '../core/types.js';
import type { LoadedWidget } from './backend.js';
import { NODE_KEYS, isLayoutProperty, type WidgetNode } from './document.js';
import { applyLayout, flexDirectionOf, layoutKindOf, type FlexDirection, type LayoutKind } from './layout.js';

export interface NodeEntry {
  id: string;
  type: string;
  node: WidgetNode;
  parentId: string | undefined;
  depth: number;
  element: HTMLElement;
  host: WidgetHost | undefined;
  manifest: WidgetManifest | undefined;
  /** Why the widget is shown as an error box (load or mount failure). */
  error: string | undefined;
  layout: Record<string, unknown>;
  kind: LayoutKind;
  /** Main axis of the parent when the layout was applied (decides the `flex-shrink` default in flex parents). */
  axis: FlexDirection;
}

export interface TreeCallbacks {
  mode: WidgetMode;
  realm: string;
  locale: string;
  theme?: Record<string, string>;
  tokens?: Record<string, string>;
  widget(type: string): LoadedWidget | Error | undefined;
  onEmit(nodeId: string, event: string, payload: unknown): void;
  onSetProp(nodeId: string, name: string, value: unknown): void;
  onWidgetError(nodeId: string, phase: string, error: unknown): void;
  onWarn(nodeId: string, message: string): void;
  /** Host services for `ctx.navigation` / `ctx.menus` (docs/navigation.md, "From widget code"). */
  services?: WidgetServices;
  /** The view fills its host (a LAYOUT in the view host or on the builder canvas): `applyLayout`'s fill mode. */
  fill?: boolean;
  /** The instance's counters of what widgets registered through `ctx` (shared by every host of the tree). */
  resources?: CtxResources;
}

export interface ReconcileResult {
  /** Ids that got a new host (mounted). */
  mounted: string[];
  /** Ids whose host was destroyed. */
  removed: string[];
  /** Ids whose element was moved to another parent or index. */
  moved: string[];
  /** Ids that received changed widget or layout properties. */
  updated: string[];
}

/** Widget properties of a node (everything except `Id`, `Type`, `Area` and the reserved layout properties). */
export function widgetProps(node: WidgetNode): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node.Properties)) {
    if (!NODE_KEYS.includes(k) && !isLayoutProperty(k)) out[k] = v;
  }
  return out;
}

export function layoutProps(node: WidgetNode): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node.Properties)) if (isLayoutProperty(k)) out[k] = v;
  return out;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const ERROR_STYLE = 'box-sizing:border-box;display:block;padding:8px 10px;margin:2px;border:1px dashed #c62828;'
  + 'border-radius:4px;color:#b71c1c;background:#fff5f5;font:13px/1.4 sans-serif;white-space:pre-wrap;overflow:hidden;';

/** Puts an error box plus a slot (children stay visible) into a widget's shadow root. */
export function showErrorBox(root: ShadowRoot, title: string, message: string): void {
  const doc = root.ownerDocument;
  const box = doc.createElement('div');
  box.setAttribute('role', 'alert');
  box.setAttribute('part', 'error');
  box.setAttribute('style', ERROR_STYLE);
  const strong = doc.createElement('strong');
  strong.textContent = title;
  box.append(strong, doc.createElement('br'), doc.createTextNode(message));
  root.replaceChildren(box, doc.createElement('slot'));
}

/** Main axis of a container entry's children: its current `Direction` (bound values included), else its manifest's. */
function axisOf(parent: NodeEntry | undefined): FlexDirection {
  if (!parent) return 'column';
  const value = parent.host?.currentProps['Direction'] ?? parent.node.Properties['Direction'];
  return flexDirectionOf(value, parent.manifest);
}

export class WidgetTree {
  private entries = new Map<string, NodeEntry>();
  private readonly byElement = new WeakMap<Element, string>();
  private rootIdValue = '';
  /** `applyLayout`'s fill mode (the callbacks' `fill`; a page whose root has `Fill: true` turns it on). */
  private fillMode: boolean;

  constructor(private readonly container: HTMLElement, private readonly cb: TreeCallbacks) {
    this.fillMode = cb.fill === true;
  }

  get fill(): boolean { return this.fillMode; }

  /** Switches the fill mode and lays out every entry again (a page's root `Fill` changed). */
  setFill(fill: boolean): void {
    if (fill === this.fillMode) return;
    this.fillMode = fill;
    for (const e of this.entries.values()) this.applyLayoutOf(e);
  }

  get rootId(): string { return this.rootIdValue; }
  get size(): number { return this.entries.size; }
  /** Hosts whose widget is mounted now. */
  get mountedCount(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.host?.mounted) n++;
    return n;
  }
  entry(id: string): NodeEntry | undefined { return this.entries.get(id); }
  all(): NodeEntry[] { return [...this.entries.values()]; }

  /** Entries in tree order (pre-order). */
  ordered(): NodeEntry[] {
    const out: NodeEntry[] = [];
    const visit = (id: string): void => {
      const e = this.entries.get(id);
      if (!e) return;
      out.push(e);
      for (const c of e.node.Widgets) visit(c.Properties.Id);
    };
    visit(this.rootIdValue);
    return out;
  }

  /** Builds the tree for `root` (hosts created top down); call `mountAll` afterwards. */
  build(root: WidgetNode): string[] {
    this.rootIdValue = root.Properties.Id;
    const created: string[] = [];
    const visit = (node: WidgetNode, parent: NodeEntry | undefined, depth: number): void => {
      const e = this.create(node, parent, depth);
      created.push(e.id);
      for (const child of node.Widgets) visit(child, e, depth + 1);
    };
    visit(root, undefined, 1);
    return created;
  }

  private parentElement(parent: NodeEntry | undefined): HTMLElement {
    return parent ? parent.element : this.container;
  }

  private create(node: WidgetNode, parent: NodeEntry | undefined, depth: number): NodeEntry {
    const id = node.Properties.Id;
    const type = node.Properties.Type;
    const loaded = this.cb.widget(type);
    const into = this.parentElement(parent);
    let entry: NodeEntry;
    const base = { id, type, node, parentId: parent?.id, depth, layout: layoutProps(node), kind: layoutKindOf(parent?.manifest), axis: axisOf(parent) };
    if (loaded && !(loaded instanceof Error)) {
      const host = new WidgetHost({
        parent: into,
        module: loaded.module,
        manifest: loaded.manifest,
        css: loaded.css,
        props: this.acceptedProps(widgetProps(node), loaded.manifest, id),
        mode: this.cb.mode,
        realm: this.cb.realm,
        locale: this.cb.locale,
        theme: this.cb.theme ?? {},
        tokens: this.cb.tokens ?? {},
        getStyle: (name) => loaded.getStyle(name),
        onEmit: (event, payload) => this.cb.onEmit(id, event, payload),
        onSetProp: (name, value) => this.cb.onSetProp(id, name, value),
        onError: (phase, error) => {
          if (phase === 'mount') entry.error = errorText(error);
          this.cb.onWidgetError(id, phase, error);
        },
        onWarn: (message) => this.cb.onWarn(id, message),
        ...(this.cb.services ? { services: this.cb.services } : {}),
        ...(this.cb.resources ? { resources: this.cb.resources } : {}),
      });
      host.element.setAttribute('data-node-id', id);
      entry = { ...base, element: host.element, host, manifest: loaded.manifest, error: undefined };
    } else {
      const doc = into.ownerDocument;
      const element = doc.createElement('div');
      element.className = 'vs-widget-host vs-widget-error';
      element.setAttribute('data-widget', type);
      element.setAttribute('data-node-id', id);
      const message = loaded instanceof Error ? loaded.message : `Widget "${type}" is not available`;
      showErrorBox(element.attachShadow({ mode: 'open' }), `${type} (${id})`, message);
      into.append(element);
      entry = { ...base, element, host: undefined, manifest: undefined, error: message };
    }
    this.byElement.set(entry.element, id);
    this.entries.set(id, entry);
    this.applyLayoutOf(entry);
    return entry;
  }

  /** The layout style of an entry: the root fills the view and grows with its content; children by their parent. */
  private applyLayoutOf(e: NodeEntry): void {
    applyLayout(e.element, e.layout, e.parentId === undefined ? 'root' : e.kind, e.manifest?.defaultSize, e.axis, this.fillMode);
  }

  /** Re-applies the layout of the children of a flex container whose main axis changed (a bound `Direction`). */
  private reapplyChildren(parent: NodeEntry): void {
    const axis = axisOf(parent);
    for (const c of parent.node.Widgets) {
      const child = this.entries.get(c.Properties.Id);
      if (!child || child.axis === axis) continue;
      child.axis = axis;
      if (child.kind === 'flex') this.applyLayoutOf(child);
    }
  }

  /** Values the manifest declares (unknown ones are reported once and dropped, as the host would). */
  private acceptedProps(props: Record<string, unknown>, manifest: WidgetManifest, id: string): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(props)) {
      if (Object.prototype.hasOwnProperty.call(manifest.properties, k)) out[k] = v;
      else this.cb.onWarn(id, `Property "${k}" is not declared in the manifest of "${manifest.name}"; it is ignored`);
    }
    return out;
  }

  /** Mounts the given hosts in the given (top down) order; a failed mount becomes an error box. */
  async mountAll(ids: readonly string[]): Promise<void> {
    const pending: Array<Promise<void>> = [];
    for (const id of ids) {
      const e = this.entries.get(id);
      if (!e?.host) continue;
      const host = e.host;
      pending.push(host.mount().then((ok) => {
        if (ok || host.destroyed) return;
        e.error ??= 'mount failed';
        showErrorBox(host.root, `${e.type} (${e.id})`, `The widget failed to mount: ${e.error}`);
      }));
    }
    await Promise.all(pending);
  }

  /** Delivers bound values: reserved layout properties to the element style, the rest with one `setProps`. */
  deliver(id: string, props: Record<string, unknown>): void {
    const e = this.entries.get(id);
    if (!e) return;
    const widget: Record<string, unknown> = {};
    let layoutChanged = false;
    for (const [k, v] of Object.entries(props)) {
      if (isLayoutProperty(k)) {
        if (!sameValue(e.layout[k], v)) {
          e.layout = { ...e.layout, [k]: v };
          layoutChanged = true;
        }
      } else {
        widget[k] = v;
      }
    }
    if (layoutChanged) this.applyLayoutOf(e);
    if (Object.keys(widget).length > 0) e.host?.setProps(widget);
    if ('Direction' in widget && e.manifest?.isFlexContainer === true) this.reapplyChildren(e);
  }

  /** Node id of an element inside the tree (walks up through shadow roots). */
  nodeIdOf(element: Element | null): string | undefined {
    let el: Element | null = element;
    while (el) {
      const id = this.byElement.get(el);
      if (id !== undefined && this.entries.get(id)?.element === el) return id;
      if (el.parentElement) {
        el = el.parentElement;
      } else {
        const root = el.getRootNode();
        el = root instanceof ShadowRoot ? root.host : null;
      }
    }
    return undefined;
  }

  /** Deepest visible node whose box contains the point (later siblings win ties: they paint on top). */
  nodeIdAtPoint(x: number, y: number): string | undefined {
    let best: NodeEntry | undefined;
    for (const e of this.ordered()) {
      if (e.element.style.display === 'none') continue;
      const r = e.element.getBoundingClientRect();
      if (x < r.left || x > r.right || y < r.top || y > r.bottom || r.width === 0 || r.height === 0) continue;
      if (!best || e.depth >= best.depth) best = e;
    }
    return best?.id;
  }

  /**
   * Applies a changed tree with the smallest remount (algorithm in the module comment). New hosts are created but
   * not mounted: the caller mounts `result.mounted` (in that top down order) once the types are loaded.
   */
  reconcile(root: WidgetNode): ReconcileResult {
    const old = this.entries;
    const result: ReconcileResult = { mounted: [], removed: [], moved: [], updated: [] };
    this.entries = new Map();
    this.rootIdValue = root.Properties.Id;
    const visit = (node: WidgetNode, parent: NodeEntry | undefined, depth: number): NodeEntry => {
      const id = node.Properties.Id;
      const prev = old.get(id);
      const reusable = prev && prev.type === node.Properties.Type && (prev.parentId === undefined) === (parent === undefined);
      let e: NodeEntry;
      if (prev && reusable) {
        e = prev;
        old.delete(id);
        this.entries.set(id, e);
        const kind = layoutKindOf(parent?.manifest);
        const axis = axisOf(parent);
        if (e.parentId !== parent?.id) result.moved.push(id);
        this.updateProps(e, node, kind, axis, result);
        e.node = node;
        e.parentId = parent?.id;
        e.depth = depth;
        e.kind = kind;
      } else {
        e = this.create(node, parent, depth);
        result.mounted.push(id);
      }
      const children = node.Widgets.map((c) => visit(c, e, depth + 1));
      this.order(e.element, children, result, new Set(result.mounted));
      return e;
    };
    const rootEntry = visit(root, undefined, 1);
    if (rootEntry.element.parentElement !== this.container) this.container.append(rootEntry.element);
    for (const gone of old.values()) {
      result.removed.push(gone.id);
      this.destroyEntry(gone);
    }
    return result;
  }

  /** Puts the children's elements into `parent` in order, moving only those that are out of place. */
  private order(parent: HTMLElement, children: NodeEntry[], result: ReconcileResult, fresh: ReadonlySet<string>): void {
    let index = 0;
    for (const child of children) {
      const current = parent.children[index] ?? null;
      if (current !== child.element) {
        parent.insertBefore(child.element, current);
        if (!fresh.has(child.id) && !result.moved.includes(child.id)) result.moved.push(child.id);
      }
      index++;
    }
  }

  private updateProps(e: NodeEntry, node: WidgetNode, kind: LayoutKind, axis: FlexDirection, result: ReconcileResult): void {
    const before = widgetProps(e.node);
    const after = widgetProps(node);
    const changed: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(after)) if (!sameValue(before[k], v)) changed[k] = v;
    for (const k of Object.keys(before)) {
      if (Object.prototype.hasOwnProperty.call(after, k)) continue;
      const def = e.manifest?.properties[k];
      changed[k] = def && def.defaultValue !== undefined ? def.defaultValue : null;
    }
    const layout = layoutProps(node);
    const layoutChanged = !sameValue(layoutProps(e.node), layout) || kind !== e.kind || (kind === 'flex' && axis !== e.axis);
    e.kind = kind;
    e.axis = axis;
    if (layoutChanged) {
      e.layout = layout;
      this.applyLayoutOf(e);
    }
    const accepted = e.manifest ? this.acceptedProps(changed, e.manifest, e.id) : {};
    if (Object.keys(accepted).length > 0) e.host?.setProps(accepted);
    if (Object.keys(changed).length > 0 || layoutChanged) result.updated.push(e.id);
  }

  private destroyEntry(e: NodeEntry): void {
    if (e.host) e.host.destroy();
    else e.element.remove();
  }

  /**
   * A new locale for every host (docs/presentation.md, "The locale of a page"), top down, without remounting; hosts created later get it
   * too. Resolves when every widget has seen its `update` and `localeChanged`.
   */
  async setLocale(locale: string, tokens: Record<string, string>): Promise<void> {
    this.cb.locale = locale;
    this.cb.tokens = tokens;
    await Promise.all(this.ordered().map((e) => e.host?.setLocale(locale, tokens)));
  }

  /** A new resolved theme (`ctx.theme`) for every host (docs/presentation.md, "How a theme is chosen"), without remounting. */
  async setTheme(theme: Record<string, string>): Promise<void> {
    this.cb.theme = theme;
    await Promise.all(this.ordered().map((e) => e.host?.setTheme(theme)));
  }

  /** The state definitions changed: every host's optional `statesChanged`. */
  async statesChanged(): Promise<void> {
    await Promise.all(this.ordered().map((e) => e.host?.statesChanged()));
  }

  /** Destroys every host (children first, so that each widget's destroy sees its own DOM). */
  destroy(): void {
    for (const e of this.ordered().reverse()) this.destroyEntry(e);
    for (const e of this.entries.values()) this.destroyEntry(e);
    this.entries.clear();
  }
}
