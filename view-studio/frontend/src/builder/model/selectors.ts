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
 * Read-only queries over a view document for the builder UI. All functions accept a `ViewDocument` or bare
 * `ViewContent`; the tree index is computed once per root object and cached (documents are immutable).
 */
import { manifestOf, type Catalog } from './catalog.js';
import {
  MAX_DEPTH, MAX_NODES, WIDGET_NAME_PATTERN, type Area, type Binding, type EventLink, type ViewContent, type WidgetNode,
} from './content.js';

export type DocLike = ViewContent | { readonly content: ViewContent };

export function contentOf(doc: DocLike): ViewContent {
  return 'content' in doc && !('UI' in doc) ? doc.content : doc as ViewContent;
}

export interface NodeEntry {
  node: WidgetNode;
  parentId: string | undefined;
  /** Child indexes from the root to the node; empty for the root. */
  path: readonly number[];
  /** Root = 1. */
  depth: number;
  /** Levels of the subtree, the node included (a leaf has 1). */
  height: number;
}

export interface TreeIndex {
  byId: ReadonlyMap<string, NodeEntry>;
  /** Node ids in document order (depth first, parents before children). */
  order: readonly string[];
}

const cache = new WeakMap<WidgetNode, TreeIndex>();

export function treeIndex(root: WidgetNode): TreeIndex {
  const hit = cache.get(root);
  if (hit) return hit;
  const byId = new Map<string, NodeEntry>();
  const order: string[] = [];
  const visit = (node: WidgetNode, parentId: string | undefined, path: number[], depth: number): number => {
    const id = node.Properties.Id;
    const entry: NodeEntry = { node, parentId, path, depth, height: 1 };
    if (!byId.has(id)) byId.set(id, entry);
    order.push(id);
    let height = 0;
    node.Widgets.forEach((c, i) => { height = Math.max(height, visit(c, id, [...path, i], depth + 1)); });
    entry.height = height + 1;
    return entry.height;
  };
  visit(root, undefined, [], 1);
  const index: TreeIndex = { byId, order };
  if (Object.isFrozen(root)) cache.set(root, index);
  return index;
}

function indexOf(doc: DocLike): TreeIndex {
  return treeIndex(contentOf(doc).UI);
}

export function rootOf(doc: DocLike): WidgetNode {
  return contentOf(doc).UI;
}

export function nodeById(doc: DocLike, id: string): WidgetNode | undefined {
  return indexOf(doc).byId.get(id)?.node;
}

export function parentOf(doc: DocLike, id: string): WidgetNode | undefined {
  const parentId = indexOf(doc).byId.get(id)?.parentId;
  return parentId === undefined ? undefined : nodeById(doc, parentId);
}

/** The nodes from the root down to `id`, both included; empty when `id` is unknown. */
export function pathTo(doc: DocLike, id: string): WidgetNode[] {
  const index = indexOf(doc);
  const out: WidgetNode[] = [];
  let entry = index.byId.get(id);
  while (entry) {
    out.unshift(entry.node);
    entry = entry.parentId === undefined ? undefined : index.byId.get(entry.parentId);
  }
  return out;
}

export function childrenOf(doc: DocLike, id: string): readonly WidgetNode[] {
  return nodeById(doc, id)?.Widgets ?? [];
}

/** True when `id` is `ancestorId` or lies below it. */
export function isSelfOrDescendant(doc: DocLike, id: string, ancestorId: string): boolean {
  const index = indexOf(doc);
  let entry = index.byId.get(id);
  let current: string | undefined = id;
  while (entry && current !== undefined) {
    if (current === ancestorId) return true;
    current = entry.parentId;
    entry = current === undefined ? undefined : index.byId.get(current);
  }
  return false;
}

/** Every node id of the subtree of `id` (the node included), in document order. */
export function subtreeIds(doc: DocLike, id: string): string[] {
  const node = nodeById(doc, id);
  if (!node) return [];
  const out: string[] = [];
  const visit = (n: WidgetNode): void => { out.push(n.Properties.Id); n.Widgets.forEach(visit); };
  visit(node);
  return out;
}

/**
 * Something bindings and event links can touch: a widget node (`UI`), a data source (`Data`), the view parameters
 * (`View`, id = root id) or the session. A plain string matches a widget id or a data source key.
 */
export type EntityRef = string | { area: Area; id: string };

function touches(area: string, id: string, ref: EntityRef): boolean {
  if (typeof ref === 'string') return (area === 'UI' || area === 'Data') && id === ref;
  return area === ref.area && id === ref.id;
}

/** Bindings that have `ref` as source or target. */
export function bindingsOf(doc: DocLike, ref: EntityRef): Binding[] {
  return contentOf(doc).DataBindings.filter((b) => touches(b.SourceArea, b.SourceId, ref) || touches(b.TargetArea, b.TargetId, ref));
}

/** Event links that have `ref` as trigger or handler. */
export function eventsOf(doc: DocLike, ref: EntityRef): EventLink[] {
  return contentOf(doc).Events.filter((e) => touches(e.TriggerArea, e.TriggerId, ref) || touches(e.HandlerArea, e.HandlerId, ref));
}

/** The binding that currently feeds a target endpoint, if any (to ask before `addBinding` replaces it). */
export function bindingOfTarget(doc: DocLike, area: Area, id: string, property: string): Binding | undefined {
  return contentOf(doc).DataBindings.find((b) => b.TargetArea === area && b.TargetId === id && b.TargetProperty === property);
}

export type Acceptance = { ok: true } | { ok: false; reason: string; code: 'not-found' | 'refused' | 'limit' };

/**
 * Whether the widget `parentId` can take a child of `type`: the parent exists and its manifest has `isContainer`,
 * the limits of 500 nodes and depth 20 hold. With `movingId` the check is for a move of that node: it must not be
 * the root, and the parent must not be the node itself or one of its descendants.
 */
export function canAccept(doc: DocLike, parentId: string, type: string, catalog: Pick<Catalog, 'widgets'>,
  movingId?: string): Acceptance {
  const index = indexOf(doc);
  if (!WIDGET_NAME_PATTERN.test(type)) return { ok: false, code: 'refused', reason: `${type} is not a widget type name.` };
  const parent = index.byId.get(parentId);
  if (!parent) return { ok: false, code: 'not-found', reason: `There is no widget ${parentId}.` };
  const parentType = parent.node.Properties.Type;
  const manifest = manifestOf(catalog, parentType);
  if (!manifest) return { ok: false, code: 'refused', reason: `The widget type ${parentType} is not available, so ${parentId} cannot take children.` };
  if (manifest.isContainer !== true) return { ok: false, code: 'refused', reason: `${manifest.displayName} is not a container.` };
  let height = 1;
  if (movingId !== undefined) {
    const moving = index.byId.get(movingId);
    if (!moving) return { ok: false, code: 'not-found', reason: `There is no widget ${movingId}.` };
    if (moving.parentId === undefined) return { ok: false, code: 'refused', reason: 'The root widget cannot be moved.' };
    if (isSelfOrDescendant(doc, parentId, movingId)) {
      return { ok: false, code: 'refused', reason: 'A widget cannot be moved into itself or into one of its own children.' };
    }
    height = moving.height;
  } else if (index.order.length >= MAX_NODES) {
    return { ok: false, code: 'limit', reason: `A view holds at most ${MAX_NODES} widgets.` };
  }
  if (parent.depth + height > MAX_DEPTH) return { ok: false, code: 'limit', reason: `Widgets can be nested at most ${MAX_DEPTH} levels deep.` };
  return { ok: true };
}
