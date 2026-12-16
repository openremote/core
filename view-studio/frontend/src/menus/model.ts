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
 * The menu editor's document model (docs/navigation.md, "Menus", docs/api.md Menus): pure TypeScript, no DOM, no network.
 *
 * A `MenuDocument` is an immutable snapshot of what `PUT /menus/{id}` sends (label, icon, default roles, items).
 * Every command returns a new document and a result for the shared undo history (`builder/model/history.ts`); a
 * refused command returns the same document with `changed: false` and an `error` text that the editor shows and
 * announces. The limits of the server are enforced by the commands (depth 5, 200 items) and checked again by
 * `validateMenu`, which mirrors the server's rules (`MenuValidator`) with the same paths, so that common mistakes are
 * caught before saving; `locatePath` maps a server path (`items[2].items[0].destination`) onto the item and field.
 */
import { NAME_PATTERN, ICON_PATTERN, type MenuLinkType } from '../core/types.js';
import { urlProblem } from '../runtime/navigation.js';
import { t } from '../ui/i18n.js';

export type ParamValue = string | number | boolean;
export type MenuTarget = '_self' | '_blank';

export interface MenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly linkType: MenuLinkType;
  readonly destination?: string;
  readonly params?: Readonly<Record<string, ParamValue>>;
  readonly target?: MenuTarget;
  readonly isDefault?: boolean;
  readonly allowedRoles?: readonly string[];
  readonly items?: readonly MenuItem[];
}

export interface MenuDocument {
  /** '' = none (the server's label is optional). */
  readonly label: string;
  /** '' = none. */
  readonly icon: string;
  /** The default roles of the menu's items ([] = everyone with read access). */
  readonly allowedRoles: readonly string[];
  readonly items: readonly MenuItem[];
}

/** Limits of the server (`MenuValidator`). */
export const MENU_LIMITS = { depth: 5, items: 200, label: 120, params: 20, roles: 30, role: 100 } as const;
export const ITEM_ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
export const PARAM_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9]{0,62}$/;
/** Parameter names the run page keeps for itself (docs/navigation.md, "Location and history", docs/presentation.md, "The locale of a page"). */
export const RESERVED_PARAMS: readonly string[] = ['debug', 'realm', 'lang', 'targetRealm'];

export interface MenuCommandResult {
  document: MenuDocument;
  changed: boolean;
  /** Undo entry label. */
  label: string;
  mergeKey?: string;
  /** Why a command was refused (shown and announced). */
  error?: string;
  /** The item to select afterwards. */
  select?: string;
  /** Something to announce besides the label (the default moved, sub items removed). */
  note?: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Reading the tree

export interface Located {
  item: MenuItem;
  /** The parent item, undefined at the top level. */
  parent: MenuItem | undefined;
  siblings: readonly MenuItem[];
  index: number;
  /** 1 for the top level (the server's counting). */
  depth: number;
  /** Indexes from the top level down to the item. */
  path: readonly number[];
}

export function locate(items: readonly MenuItem[], id: string): Located | undefined {
  const walk = (list: readonly MenuItem[], parent: MenuItem | undefined, depth: number, path: number[]): Located | undefined => {
    for (let i = 0; i < list.length; i++) {
      const item = list[i] as MenuItem;
      if (item.id === id) return { item, parent, siblings: list, index: i, depth, path: [...path, i] };
      if (item.items) {
        const inner = walk(item.items, item, depth + 1, [...path, i]);
        if (inner) return inner;
      }
    }
    return undefined;
  };
  return walk(items, undefined, 1, []);
}

export function findItem(items: readonly MenuItem[], id: string): MenuItem | undefined {
  return locate(items, id)?.item;
}

/** Every item depth first (a pre-order walk). */
export function allItems(items: readonly MenuItem[]): MenuItem[] {
  const out: MenuItem[] = [];
  const walk = (list: readonly MenuItem[]): void => {
    for (const item of list) {
      out.push(item);
      if (item.items) walk(item.items);
    }
  };
  walk(items);
  return out;
}

export function countItems(items: readonly MenuItem[]): number {
  return allItems(items).length;
}

/** Levels of a sub tree: 1 for an item without inline sub items. */
export function heightOf(item: MenuItem): number {
  return 1 + Math.max(0, ...(item.items ?? []).map(heightOf));
}

/** A sub menu with inline items (the tree shows them and items can be put into it). */
export function isInlineMenu(item: MenuItem): boolean {
  return item.linkType === 'MENU' && item.destination === undefined;
}

/** `items[2].items[0]`: the server's path of an item. */
export function pathOf(items: readonly MenuItem[], id: string): string {
  const at = locate(items, id);
  return at ? at.path.map((i) => `items[${i}]`).join('.') : '';
}

export interface TreeRow {
  item: MenuItem;
  depth: number;
  parentId: string | undefined;
  /** Position among its siblings (0 based) and their number (`aria-posinset` / `aria-setsize`). */
  index: number;
  setSize: number;
  /** An inline sub menu with items: it can be expanded and collapsed. */
  expandable: boolean;
  expanded: boolean;
}

/** The rows the tree shows: items of collapsed sub menus are left out. */
export function visibleRows(items: readonly MenuItem[], collapsed: ReadonlySet<string>): TreeRow[] {
  const out: TreeRow[] = [];
  const walk = (list: readonly MenuItem[], depth: number, parentId: string | undefined): void => {
    list.forEach((item, index) => {
      const expandable = isInlineMenu(item) && (item.items?.length ?? 0) > 0;
      const expanded = expandable && !collapsed.has(item.id);
      out.push({ item, depth, parentId, index, setSize: list.length, expandable, expanded });
      if (expanded) walk(item.items ?? [], depth + 1, item.id);
    });
  };
  walk(items, 1, undefined);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Commands

function result(doc: MenuDocument, items: readonly MenuItem[], label: string, extra: Partial<MenuCommandResult> = {}): MenuCommandResult {
  return { document: { ...doc, items }, changed: true, label, ...extra };
}

function refused(doc: MenuDocument, label: string, error: string): MenuCommandResult {
  return { document: doc, changed: false, label, error };
}

/** Replaces the list of the parent at `parentPath` (indexes; [] = the top level) by `fn(list)`. */
function withList(items: readonly MenuItem[], parentPath: readonly number[], fn: (list: MenuItem[]) => MenuItem[]): MenuItem[] {
  if (parentPath.length === 0) return fn([...items]);
  const [i, ...rest] = parentPath;
  return items.map((it, k) => (k === i ? { ...it, items: withList(it.items ?? [], rest, fn) } : it));
}

/** Replaces the item `id` by `fn(item)`. */
function withItem(items: readonly MenuItem[], id: string, fn: (item: MenuItem) => MenuItem): MenuItem[] {
  return items.map((it) => (it.id === id ? fn(it) : it.items ? { ...it, items: withItem(it.items, id, fn) } : it));
}

/** A new item id: `i<n>` with n above every `i<number>` id of the menu. */
export function newItemId(items: readonly MenuItem[], taken: ReadonlySet<string> = new Set()): string {
  const ids = new Set([...allItems(items).map((i) => i.id), ...taken]);
  let n = 0;
  for (const id of ids) {
    const m = /^i(\d{1,9})$/.exec(id);
    if (m) n = Math.max(n, Number(m[1]));
  }
  let id = `i${n + 1}`;
  while (ids.has(id)) id = `i${++n + 1}`;
  return id;
}

function itemLabel(item: MenuItem): string {
  return item.label.trim() || t('menus.untitled');
}

function countRefusal(doc: MenuDocument, label: string, adding: number): MenuCommandResult | undefined {
  const total = countItems(doc.items);
  return total + adding > MENU_LIMITS.items ? refused(doc, label, t('menus.err.count', { max: MENU_LIMITS.items })) : undefined;
}

/** A new item (a view link to be chosen) after `afterId` on its level, or at the end of the top level. */
export function addItem(doc: MenuDocument, afterId?: string): MenuCommandResult {
  const label = t('menus.cmd.add');
  const full = countRefusal(doc, label, 1);
  if (full) return full;
  const item: MenuItem = { id: newItemId(doc.items), label: t('menus.newItem'), linkType: 'VIEW' };
  const at = afterId ? locate(doc.items, afterId) : undefined;
  if (!at) return result(doc, [...doc.items, item], label, { select: item.id });
  const parentPath = at.path.slice(0, -1);
  return result(doc, withList(doc.items, parentPath, (list) => { list.splice(at.index + 1, 0, item); return list; }), label, { select: item.id });
}

/** A new item as the last sub item of the inline sub menu `parentId`. */
export function addSubItem(doc: MenuDocument, parentId: string): MenuCommandResult {
  const label = t('menus.cmd.addSub');
  const at = locate(doc.items, parentId);
  if (!at) return refused(doc, label, t('menus.err.noSelection'));
  if (at.item.linkType !== 'MENU') return refused(doc, label, t('menus.err.subOfLeaf', { label: itemLabel(at.item) }));
  if (!isInlineMenu(at.item)) return refused(doc, label, t('menus.err.subOfReference', { label: itemLabel(at.item) }));
  if (at.depth + 1 > MENU_LIMITS.depth) return refused(doc, label, t('menus.err.depth', { max: MENU_LIMITS.depth }));
  const full = countRefusal(doc, label, 1);
  if (full) return full;
  const item: MenuItem = { id: newItemId(doc.items), label: t('menus.newItem'), linkType: 'VIEW' };
  return result(doc, withItem(doc.items, parentId, (p) => ({ ...p, items: [...(p.items ?? []), item] })), label, { select: item.id });
}

/** Deletes an item with its sub items. */
export function removeItem(doc: MenuDocument, id: string): MenuCommandResult {
  const at = locate(doc.items, id);
  if (!at) return refused(doc, t('menus.cmd.delete', { label: '' }), t('menus.err.noSelection'));
  const label = t('menus.cmd.delete', { label: itemLabel(at.item) });
  const inner = countItems(at.item.items ?? []);
  // The next selection: the next sibling, else the previous one, else the parent.
  const next = at.siblings[at.index + 1] ?? at.siblings[at.index - 1] ?? at.parent;
  const items = withList(doc.items, at.path.slice(0, -1), (list) => { list.splice(at.index, 1); return list; });
  return result(doc, items, label, {
    ...(next ? { select: next.id } : {}),
    ...(inner > 0 ? { note: t('menus.note.removedSub', { count: inner }) } : {}),
  });
}

/** Moves an item one place up (-1) or down (+1) among its siblings. */
export function moveItem(doc: MenuDocument, id: string, delta: -1 | 1): MenuCommandResult {
  const label = t(delta < 0 ? 'menus.cmd.moveUp' : 'menus.cmd.moveDown');
  const at = locate(doc.items, id);
  if (!at) return refused(doc, label, t('menus.err.noSelection'));
  const to = at.index + delta;
  if (to < 0) return refused(doc, label, t('menus.err.first', { label: itemLabel(at.item) }));
  if (to >= at.siblings.length) return refused(doc, label, t('menus.err.last', { label: itemLabel(at.item) }));
  const items = withList(doc.items, at.path.slice(0, -1), (list) => {
    const [it] = list.splice(at.index, 1);
    list.splice(to, 0, it as MenuItem);
    return list;
  });
  return result(doc, items, label, { select: id });
}

/** Indent: the item becomes the last sub item of the inline sub menu above it on the same level. */
export function indentItem(doc: MenuDocument, id: string): MenuCommandResult {
  const label = t('menus.cmd.indent');
  const at = locate(doc.items, id);
  if (!at) return refused(doc, label, t('menus.err.noSelection'));
  const prev = at.siblings[at.index - 1];
  if (!prev) return refused(doc, label, t('menus.err.indentFirst', { label: itemLabel(at.item) }));
  if (!isInlineMenu(prev)) return refused(doc, label, t('menus.err.indentTarget', { label: itemLabel(prev) }));
  if (at.depth + heightOf(at.item) > MENU_LIMITS.depth) return refused(doc, label, t('menus.err.depth', { max: MENU_LIMITS.depth }));
  const parentPath = at.path.slice(0, -1);
  const items = withList(doc.items, parentPath, (list) => {
    const [it] = list.splice(at.index, 1);
    const p = list[at.index - 1] as MenuItem;
    list[at.index - 1] = { ...p, items: [...(p.items ?? []), it as MenuItem] };
    return list;
  });
  return result(doc, items, label, { select: id });
}

/** Outdent: the item leaves its sub menu and follows it on the level above. */
export function outdentItem(doc: MenuDocument, id: string): MenuCommandResult {
  const label = t('menus.cmd.outdent');
  const at = locate(doc.items, id);
  if (!at) return refused(doc, label, t('menus.err.noSelection'));
  if (!at.parent) return refused(doc, label, t('menus.err.outdentTop', { label: itemLabel(at.item) }));
  const parentAt = locate(doc.items, at.parent.id) as Located;
  let items = withList(doc.items, at.path.slice(0, -1), (list) => { list.splice(at.index, 1); return list; });
  items = withList(items, parentAt.path.slice(0, -1), (list) => { list.splice(parentAt.index + 1, 0, at.item); return list; });
  return result(doc, items, label, { select: id });
}

/** Copies an item with its sub items (new ids; the copy is never the default item) and puts it after the original. */
export function duplicateItem(doc: MenuDocument, id: string): MenuCommandResult {
  const label = t('menus.cmd.duplicate');
  const at = locate(doc.items, id);
  if (!at) return refused(doc, label, t('menus.err.noSelection'));
  const full = countRefusal(doc, label, countItems([at.item]));
  if (full) return full;
  const taken = new Set<string>();
  const copy = (item: MenuItem): MenuItem => {
    const nid = newItemId(doc.items, taken);
    taken.add(nid);
    const { isDefault: _d, items, ...rest } = item;
    return { ...rest, id: nid, ...(items ? { items: items.map(copy) } : {}) };
  };
  const dup = copy(at.item);
  const items = withList(doc.items, at.path.slice(0, -1), (list) => { list.splice(at.index + 1, 0, dup); return list; });
  return result(doc, items, label, { select: dup.id });
}

export type DropPosition = 'before' | 'after' | 'inside';

/** Moves an item (with its sub items) before or after another item, or into an inline sub menu (drag and drop). */
export function moveItemTo(doc: MenuDocument, id: string, targetId: string, position: DropPosition): MenuCommandResult {
  const label = t('menus.cmd.move');
  const at = locate(doc.items, id);
  const target = locate(doc.items, targetId);
  if (!at || !target) return refused(doc, label, t('menus.err.noSelection'));
  if (id === targetId || target.path.length > at.path.length && at.path.every((v, i) => target.path[i] === v)) {
    return refused(doc, label, t('menus.err.intoItself'));
  }
  if (position === 'inside' && !isInlineMenu(target.item)) return refused(doc, label, t('menus.err.dropInto', { label: itemLabel(target.item) }));
  const depth = position === 'inside' ? target.depth + 1 : target.depth;
  if (depth + heightOf(at.item) - 1 > MENU_LIMITS.depth) return refused(doc, label, t('menus.err.depth', { max: MENU_LIMITS.depth }));
  const without = withList(doc.items, at.path.slice(0, -1), (list) => { list.splice(at.index, 1); return list; });
  let items: MenuItem[];
  if (position === 'inside') {
    items = withItem(without, targetId, (p) => ({ ...p, items: [...(p.items ?? []), at.item] }));
  } else {
    const t2 = locate(without, targetId) as Located;
    items = withList(without, t2.path.slice(0, -1), (list) => { list.splice(t2.index + (position === 'after' ? 1 : 0), 0, at.item); return list; });
  }
  return result(doc, items, label, { select: id });
}

/** Item members that a form sets; `undefined` removes the member. */
export type ItemPatch = { [K in keyof MenuItem]?: MenuItem[K] | undefined };

/** Changes members of an item (form fields). Consecutive changes with the same `mergeKey` become one undo step. */
export function updateItem(doc: MenuDocument, id: string, patch: ItemPatch, label: string, mergeKey?: string): MenuCommandResult {
  const at = locate(doc.items, id);
  if (!at) return refused(doc, label, t('menus.err.noSelection'));
  const next: Record<string, unknown> = { ...at.item };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete next[k];
    else next[k] = v;
  }
  if (sameJson(next, at.item)) return { document: doc, changed: false, label };
  return result(doc, withItem(doc.items, id, () => next as unknown as MenuItem), label, { select: id, ...(mergeKey ? { mergeKey } : {}) });
}

/**
 * The default item (at most one per menu, only a view link): setting it clears the flag of every other item; the
 * note names the item that was the default before.
 */
export function setDefaultItem(doc: MenuDocument, id: string, on: boolean): MenuCommandResult {
  const label = t(on ? 'menus.cmd.setDefault' : 'menus.cmd.clearDefault');
  const at = locate(doc.items, id);
  if (!at) return refused(doc, label, t('menus.err.noSelection'));
  if (on && at.item.linkType !== 'VIEW') return refused(doc, label, t('menus.err.defaultNotView'));
  const before = allItems(doc.items).filter((i) => i.isDefault === true && i.id !== id);
  if ((at.item.isDefault === true) === on && (!on || before.length === 0)) return { document: doc, changed: false, label };
  const clear = (list: readonly MenuItem[]): MenuItem[] => list.map((it) => {
    let n: MenuItem = it;
    if (it.id === id) n = on ? { ...it, isDefault: true } : withoutKey(it, 'isDefault');
    else if (on && it.isDefault) n = withoutKey(it, 'isDefault');
    return n.items ? { ...n, items: clear(n.items) } : n;
  });
  const prev = before[0];
  return result(doc, clear(doc.items), label, {
    select: id,
    ...(on && prev ? { note: t('menus.note.defaultMoved', { label: itemLabel(at.item), previous: itemLabel(prev) }) } : {}),
  });
}

/**
 * The type of an item: label, icon and roles stay; the members of the old type go (a view's parameters, a link's
 * URL, a sub menu's items: the note counts the removed sub items; Undo brings them back).
 */
export function setItemType(doc: MenuDocument, id: string, type: MenuLinkType): MenuCommandResult {
  const label = t('menus.cmd.type');
  const at = locate(doc.items, id);
  if (!at) return refused(doc, label, t('menus.err.noSelection'));
  if (at.item.linkType === type) return { document: doc, changed: false, label };
  const { id: iid, label: l, icon, allowedRoles } = at.item;
  const next: MenuItem = {
    id: iid, label: l, linkType: type, ...(icon ? { icon } : {}), ...(allowedRoles?.length ? { allowedRoles } : {}),
    ...(type === 'MENU' ? { items: [] } : {}),
  };
  const lost = countItems(at.item.items ?? []);
  return result(doc, withItem(doc.items, id, () => next), label, {
    select: id, ...(lost > 0 ? { note: t('menus.note.removedSub', { count: lost }) } : {}),
  });
}

/** A sub menu's source: its own items (inline) or another menu (reference, `destination`). */
export function setMenuSource(doc: MenuDocument, id: string, source: 'inline' | 'reference'): MenuCommandResult {
  const label = t('menus.cmd.source');
  const at = locate(doc.items, id);
  if (!at || at.item.linkType !== 'MENU') return refused(doc, label, t('menus.err.noSelection'));
  if ((source === 'inline') === isInlineMenu(at.item)) return { document: doc, changed: false, label };
  const { items, destination: _d, ...rest } = at.item;
  const next: MenuItem = source === 'inline' ? { ...rest, items: [] } : { ...rest, destination: '' };
  const lost = countItems(items ?? []);
  return result(doc, withItem(doc.items, id, () => next), label, {
    select: id, ...(lost > 0 ? { note: t('menus.note.removedSub', { count: lost }) } : {}),
  });
}

/** Menu settings: label, icon, default roles. */
export function updateMenu(doc: MenuDocument, patch: Partial<Pick<MenuDocument, 'label' | 'icon' | 'allowedRoles'>>, label: string, mergeKey?: string): MenuCommandResult {
  const next = { ...doc, ...patch };
  if (sameJson(next, doc)) return { document: doc, changed: false, label };
  return { document: next, changed: true, label, ...(mergeKey ? { mergeKey } : {}) };
}

function withoutKey<K extends keyof MenuItem>(item: MenuItem, key: K): MenuItem {
  const copy: Record<string, unknown> = { ...item };
  delete copy[key];
  return copy as unknown as MenuItem;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// ---------------------------------------------------------------------------------------------------------------
// Wire format

/** The stored menu as the server sends it (`GET /menus/{id}`), as far as the editor needs it. */
export interface StoredMenu {
  label?: string;
  icon?: string;
  allowedRoles?: unknown;
  items?: unknown;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function readItem(raw: unknown): MenuItem | undefined {
  if (!isObject(raw)) return undefined;
  const linkType = raw['linkType'] === 'MENU' || raw['linkType'] === 'HYPERLINK' ? raw['linkType'] : 'VIEW';
  const out: Record<string, unknown> = { id: typeof raw['id'] === 'string' ? raw['id'] : '', label: typeof raw['label'] === 'string' ? raw['label'] : '', linkType };
  if (typeof raw['icon'] === 'string' && raw['icon']) out['icon'] = raw['icon'];
  if (typeof raw['destination'] === 'string') out['destination'] = raw['destination'];
  if (isObject(raw['params'])) {
    const params: Record<string, ParamValue> = {};
    for (const [k, v] of Object.entries(raw['params'])) if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') params[k] = v;
    if (Object.keys(params).length) out['params'] = params;
  }
  if (raw['target'] === '_self' || raw['target'] === '_blank') out['target'] = raw['target'];
  if (raw['isDefault'] === true) out['isDefault'] = true;
  if (Array.isArray(raw['allowedRoles'])) {
    const roles = raw['allowedRoles'].filter((r): r is string => typeof r === 'string');
    if (roles.length) out['allowedRoles'] = roles;
  }
  if (Array.isArray(raw['items'])) out['items'] = raw['items'].map(readItem).filter((i): i is MenuItem => !!i);
  // A stored sub menu without either (data from before the rules): inline and empty.
  if (linkType === 'MENU' && out['items'] === undefined && out['destination'] === undefined) out['items'] = [];
  return out as unknown as MenuItem;
}

export function fromStored(menu: StoredMenu): MenuDocument {
  return {
    label: typeof menu.label === 'string' ? menu.label : '',
    icon: typeof menu.icon === 'string' ? menu.icon : '',
    allowedRoles: Array.isArray(menu.allowedRoles) ? menu.allowedRoles.filter((r): r is string => typeof r === 'string') : [],
    items: Array.isArray(menu.items) ? menu.items.map(readItem).filter((i): i is MenuItem => !!i) : [],
  };
}

/** One item as it is sent: empty optional members left out, the members of the item's type only. */
function writeItem(item: MenuItem): Record<string, unknown> {
  const o: Record<string, unknown> = { id: item.id, label: item.label };
  if (item.icon) o['icon'] = item.icon;
  o['linkType'] = item.linkType;
  if (item.linkType === 'MENU') {
    if (item.destination !== undefined) o['destination'] = item.destination;
    else o['items'] = (item.items ?? []).map(writeItem);
  } else if (item.destination !== undefined) {
    o['destination'] = item.destination;
  }
  if (item.linkType === 'VIEW' && item.params && Object.keys(item.params).length) o['params'] = { ...item.params };
  if (item.linkType === 'HYPERLINK' && item.target) o['target'] = item.target;
  if (item.isDefault === true) o['isDefault'] = true;
  if (item.allowedRoles?.length) o['allowedRoles'] = [...item.allowedRoles];
  return o;
}

/** The body members of `PUT /menus/{id}` besides `revision` (`""` clears label and icon). */
export function toWire(doc: MenuDocument): { label: string; icon: string; allowedRoles: string[]; items: Record<string, unknown>[] } {
  return { label: doc.label, icon: doc.icon, allowedRoles: [...doc.allowedRoles], items: doc.items.map(writeItem) };
}

// ---------------------------------------------------------------------------------------------------------------
// Validation (client side, the server's rules) and server paths

export type ProblemField = string;

export interface MenuProblem {
  severity: 'error' | 'warning';
  /** The server's path form (`items[0].label`, `label`, `items`). */
  path: string;
  /** The item the problem belongs to; undefined for the menu settings and the menu as a whole. */
  itemId?: string;
  /** The field: `label`, `icon`, `destination`, `params.<name>`, `target`, `isDefault`, `allowedRoles`, `items`, `id`. */
  field: ProblemField;
  message: string;
  source: 'client' | 'server';
}

export interface KnownView {
  name: string;
  displayName?: string;
  published: boolean;
  /** Declared parameters, when read (`GET /views/{id}`). */
  parameters?: Record<string, { baseType: string; default?: unknown; required?: boolean }>;
}

export interface ValidationContext {
  /** The realm's views by name, when listed (warnings for unknown and unpublished views). */
  views?: ReadonlyMap<string, KnownView>;
  /** The realm's menu names, when listed (warning for an unknown reference). */
  menus?: ReadonlySet<string>;
  /** Ids of reference items whose menu refers back to this one (warning: no items). */
  cycles?: ReadonlySet<string>;
}

function roleProblems(roles: readonly string[], path: string, itemId: string | undefined, out: MenuProblem[]): void {
  const base = { severity: 'error' as const, field: 'allowedRoles', source: 'client' as const, ...(itemId ? { itemId } : {}) };
  if (roles.length > MENU_LIMITS.roles) {
    out.push({ ...base, path, message: t('menus.v.rolesCount', { max: MENU_LIMITS.roles }) });
    return;
  }
  roles.forEach((r, i) => {
    if (r.trim() === '') out.push({ ...base, path: `${path}[${i}]`, message: t('menus.v.roleBlank') });
    else if ([...r].length > MENU_LIMITS.role) out.push({ ...base, path: `${path}[${i}]`, message: t('menus.v.roleLong', { max: MENU_LIMITS.role }) });
  });
}

/**
 * The server's save rules (errors: the server would refuse the menu) plus warnings about what the effective menu
 * will not show (an unpublished or unknown view, an empty sub menu, a reference that refers back).
 */
export function validateMenu(doc: MenuDocument, ctx: ValidationContext = {}): MenuProblem[] {
  const out: MenuProblem[] = [];
  const menuErr = (path: string, field: string, message: string): void => { out.push({ severity: 'error', path, field, message, source: 'client' }); };
  if (doc.label !== '' && doc.label.trim() === '') menuErr('label', 'label', t('menus.v.labelBlank'));
  else if ([...doc.label].length > MENU_LIMITS.label) menuErr('label', 'label', t('menus.v.labelLong', { max: MENU_LIMITS.label }));
  if (doc.icon !== '' && !ICON_PATTERN.test(doc.icon)) menuErr('icon', 'icon', t('menus.v.icon'));
  roleProblems(doc.allowedRoles, 'allowedRoles', undefined, out);
  const total = countItems(doc.items);
  if (total > MENU_LIMITS.items) menuErr('items', 'items', t('menus.err.count', { max: MENU_LIMITS.items }));

  const ids = new Set<string>();
  let defaultPath: string | undefined;
  const walk = (list: readonly MenuItem[], prefix: string, depth: number): void => {
    list.forEach((item, i) => {
      const path = `${prefix}[${i}]`;
      const err = (field: string, message: string, at = `${path}.${field}`): void => {
        out.push({ severity: 'error', path: at, itemId: item.id, field, message, source: 'client' });
      };
      const warn = (field: string, message: string): void => {
        out.push({ severity: 'warning', path: `${path}.${field}`, itemId: item.id, field, message, source: 'client' });
      };
      if (!ITEM_ID_PATTERN.test(item.id)) err('id', t('menus.v.id'));
      else if (ids.has(item.id)) err('id', t('menus.v.idDuplicate', { id: item.id }));
      ids.add(item.id);
      if (item.label.trim() === '') err('label', t('menus.v.labelRequired'));
      else if ([...item.label].length > MENU_LIMITS.label) err('label', t('menus.v.labelLong', { max: MENU_LIMITS.label }));
      if (item.icon !== undefined && !ICON_PATTERN.test(item.icon)) err('icon', t('menus.v.icon'));
      const dest = item.destination;
      if (item.linkType === 'VIEW') {
        if (!dest) err('destination', t('menus.v.viewRequired'));
        else if (!NAME_PATTERN.test(dest)) err('destination', t('menus.v.viewName'));
        else if (ctx.views) {
          const v = ctx.views.get(dest);
          if (!v) warn('destination', t('menus.v.viewUnknown', { name: dest }));
          else if (!v.published) warn('destination', t('menus.v.viewUnpublished'));
          for (const [name, def] of Object.entries(v?.parameters ?? {})) {
            const given = item.params?.[name];
            if (def.required && (def.default === undefined || def.default === null || def.default === '') && (given === undefined || given === '')) {
              warn(`params.${name}`, t('menus.v.paramRequired', { name }));
            }
          }
        }
        const params = item.params ?? {};
        const keys = Object.keys(params);
        if (keys.length > MENU_LIMITS.params) err('params', t('menus.v.paramsCount', { max: MENU_LIMITS.params }));
        for (const k of keys) {
          if (!PARAM_NAME_PATTERN.test(k)) err(`params.${k}`, t('menus.v.paramName'));
          else if (RESERVED_PARAMS.includes(k)) err(`params.${k}`, t('menus.v.paramReserved', { name: k }));
        }
      } else if (item.linkType === 'MENU') {
        if (dest !== undefined) {
          if (!dest) err('destination', t('menus.v.menuRequired'));
          else if (!NAME_PATTERN.test(dest)) err('destination', t('menus.v.menuName'));
          else if (ctx.menus && !ctx.menus.has(dest)) warn('destination', t('menus.v.menuUnknown', { name: dest }));
          else if (ctx.cycles?.has(item.id)) warn('destination', t('menus.v.cycle', { name: dest }));
        } else if ((item.items ?? []).length === 0) {
          warn('items', t('menus.v.emptySub'));
        }
      } else if (item.linkType === 'HYPERLINK') {
        const problem = urlProblem(dest ?? '');
        if (problem) err('destination', problem);
      }
      if (item.isDefault === true) {
        if (item.linkType !== 'VIEW') err('isDefault', t('menus.v.defaultNotView'));
        else if (defaultPath !== undefined) err('isDefault', t('menus.v.defaultTwice'));
        else defaultPath = path;
      }
      roleProblems(item.allowedRoles ?? [], `${path}.allowedRoles`, item.id, out);
      if (item.items && item.items.length > 0) {
        if (depth + 1 > MENU_LIMITS.depth) err('items', t('menus.err.depth', { max: MENU_LIMITS.depth }));
        else walk(item.items, `${path}.items`, depth + 1);
      }
    });
  };
  walk(doc.items, 'items', 1);
  return out;
}

/**
 * Where a server path points: `items[2].items[0].destination` → the item and `destination`; `items[1].params.line`
 * → `params.line`; `label`, `icon`, `allowedRoles[0]` → the menu settings; `items` (count, size) and anything else →
 * the menu as a whole. `items` must be the document that was sent.
 */
export function locatePath(items: readonly MenuItem[], path: string): { itemId?: string; field: string } {
  let rest = path;
  let list: readonly MenuItem[] | undefined = items;
  let item: MenuItem | undefined;
  for (;;) {
    const m = /^\.?items\[(\d+)\]/.exec(rest);
    if (!m || !list) break;
    item = list[Number(m[1])];
    if (!item) return { field: 'items' };
    list = item.items;
    rest = rest.substring(m[0].length);
  }
  const field = rest.replace(/^\./, '');
  if (item) return { itemId: item.id, field: field.replace(/^allowedRoles\[\d+\]$/, 'allowedRoles') || 'item' };
  const top = field.replace(/^allowedRoles\[\d+\]$/, 'allowedRoles');
  return { field: ['label', 'icon', 'allowedRoles'].includes(top) ? top : (top || 'menu') };
}

/** Maps the details of a rejected save onto the items and fields of the document that was sent. */
export function serverProblems(details: readonly { path: string; message: string }[], sent: MenuDocument, fallback: string): MenuProblem[] {
  const list = details.length ? details : [{ path: '', message: fallback }];
  return list.map((d) => {
    const at = locatePath(sent.items, d.path);
    return { severity: 'error' as const, path: d.path, field: at.field, message: d.message, source: 'server' as const, ...(at.itemId ? { itemId: at.itemId } : {}) };
  });
}

// ---------------------------------------------------------------------------------------------------------------
// References between menus

/** The menu names that the items reference (`MENU` items with a destination), depth first, without repeats. */
export function referencedMenus(items: readonly MenuItem[]): string[] {
  const out: string[] = [];
  for (const item of allItems(items)) {
    if (item.linkType === 'MENU' && item.destination && !out.includes(item.destination)) out.push(item.destination);
  }
  return out;
}

/**
 * Whether following references from menu `start` reaches the menu `target` (a cycle when `target` is the menu being
 * edited). `itemsOf(name)`: the stored items of a menu, `undefined` while unknown (not loaded yet), `null` for a
 * missing menu. Returns undefined while a menu on the way is still unknown.
 */
export function reachesMenu(start: string, target: string, itemsOf: (name: string) => readonly MenuItem[] | null | undefined): boolean | undefined {
  const seen = new Set<string>();
  const queue = [start];
  let unknown = false;
  while (queue.length > 0) {
    const name = queue.shift() as string;
    if (name === target) return true;
    if (seen.has(name)) continue;
    seen.add(name);
    const items = itemsOf(name);
    if (items === undefined) { unknown = true; continue; }
    if (items === null) continue;
    queue.push(...referencedMenus(items));
  }
  return unknown ? undefined : false;
}
