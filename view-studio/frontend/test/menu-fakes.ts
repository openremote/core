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
 * An in-memory menus API (docs/api.md, Menus) for the menus list and menu editor tests: revisions with 409 on a stale
 * write (path `revision`), 409 on a duplicate name (path `name`), delete refused with 409 `IN_USE` while other menus
 * reference the menu (`details[].path` = their names, `usedBy`; `force` deletes anyway), `by-name`, the preview of an
 * unsaved menu, `GET /usage` of a menu (other menus only), a preview that filters by roles like the server, the realm's roles (or 403)
 * and the caller's own roles. Views come from a `FakeViews`.
 */
import { ApiError, type ErrorDetail, type MenusApi } from '../src/core/api.js';
import type { EffectiveMenu, EffectiveMenuItem, MenuChange, MenuDetail, NewMenu, RoleInfo, UsageAnswer } from '../src/core/types.js';
import { FakeViews } from './builder-fakes.js';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const countItems = (items: Array<{ items?: unknown[] }> | undefined): number =>
  (items ?? []).reduce((n, i) => n + 1 + countItems(i.items as Array<{ items?: unknown[] }> | undefined), 0);

interface RawItem {
  id: string; label: string; icon?: string; linkType: string; destination?: string; params?: Record<string, unknown>;
  target?: string; isDefault?: boolean; allowedRoles?: string[]; items?: RawItem[];
}

export class FakeMenus {
  readonly menus = new Map<string, MenuDetail>();
  readonly calls: string[] = [];
  /** The realm's roles; 'forbidden' answers 403 like the Manager for a user without user administration rights. */
  realmRoles: RoleInfo[] | 'forbidden' = [
    { id: 'r1', name: 'read', description: 'Read all data', composite: true },
    { id: 'r2', name: 'read:assets', description: 'Read asset data', composite: false },
    { id: 'r3', name: 'write:assets', description: 'Write asset data', composite: false },
  ];
  ownRoles = ['read', 'read:assets'];
  /** The next update fails with 400 and these details. */
  updateProblems: ErrorDetail[] | undefined;
  readonly previewBodies: Array<{ roles: string[]; superUser: boolean }> = [];
  /** Bodies of `POST /menus/preview` (an unsaved menu). */
  readonly unsavedPreviewBodies: Array<{ menu: Record<string, unknown>; roles: string[]; superUser: boolean }> = [];
  private n = 0;

  constructor(readonly views: FakeViews = new FakeViews()) {}

  add(name: string, items: unknown[] = [], extra: Partial<MenuDetail> = {}): MenuDetail {
    const id = `10000000-0000-4000-8000-${String(++this.n).padStart(12, '0')}`;
    const now = '2026-12-15T10:00:00Z';
    const m: MenuDetail = { id, realm: 'master', name, allowedRoles: [], revision: 1, createdAt: now, updatedAt: now, updatedBy: 'alice', items: clone(items), ...extra };
    this.menus.set(id, m);
    return clone(m);
  }

  byName(name: string): MenuDetail | undefined {
    return [...this.menus.values()].find((m) => m.name === name);
  }

  private get(id: string): MenuDetail {
    const m = this.menus.get(id);
    if (!m) throw new ApiError(404, 'NOT_FOUND', 'The object was not found.');
    return m;
  }

  /** The server's effective menu: items the roles may not see are left out, references resolved (ids prefixed). */
  effective(menu: MenuDetail, roles: string[], superUser: boolean): EffectiveMenu {
    const visible = (r: RawItem, inherited: string[]): boolean => {
      const need = r.allowedRoles?.length ? r.allowedRoles : inherited;
      return superUser || need.length === 0 || need.some((x) => roles.includes(x));
    };
    const walk = (items: RawItem[], inherited: string[], prefix: string, seen: Set<string>): EffectiveMenuItem[] => items.filter((r) => visible(r, inherited)).map((r) => {
      const out: Record<string, unknown> = { id: `${prefix}${r.id}`, label: r.label, linkType: r.linkType };
      if (r.icon) out['icon'] = r.icon;
      if (r.linkType !== 'MENU' && r.destination) out['destination'] = r.destination;
      if (r.params) out['params'] = r.params;
      if (r.target) out['target'] = r.target;
      if (r.isDefault) out['isDefault'] = true;
      if (r.linkType === 'MENU') {
        if (r.destination) {
          const ref = this.byName(r.destination);
          out['items'] = ref && !seen.has(ref.name) ? walk(ref.items as RawItem[], ref.allowedRoles, `${prefix}${r.id}/`, new Set([...seen, ref.name])) : [];
        } else {
          out['items'] = walk(r.items ?? [], inherited, prefix, seen);
        }
      }
      return out as unknown as EffectiveMenuItem;
    });
    return { name: menu.name, ...(menu.label ? { label: menu.label } : {}), items: walk(menu.items as RawItem[], menu.allowedRoles, '', new Set([menu.name])) } as EffectiveMenu;
  }

  readonly api: MenusApi = {
    listMenus: async (filter: { q?: string } = {}) => {
      this.calls.push(`list${filter.q ? ` ${filter.q}` : ''}`);
      return [...this.menus.values()].filter((m) => !filter.q || m.name.includes(filter.q) || (m.label ?? '').includes(filter.q))
        .map(({ items, ...s }) => ({ ...clone(s), itemCount: countItems(items as RawItem[]),
          usedBy: [...this.menus.values()].filter((o) => o.name !== s.name && JSON.stringify(o.items).includes(`"destination":"${s.name}"`)).length }));
    },
    getMenu: async (id: string) => { this.calls.push(`get ${id}`); return clone(this.get(id)); },
    menuByName: async (name: string) => {
      this.calls.push(`by-name ${name}`);
      const m = this.byName(name);
      if (!m) throw new ApiError(404, 'NOT_FOUND', 'The object was not found.');
      return clone(m);
    },
    previewUnsavedMenu: async (body: { menu: Record<string, unknown>; roles: string[]; superUser: boolean }) => {
      this.calls.push('preview unsaved');
      this.unsavedPreviewBodies.push(clone(body));
      const menu = { ...(clone(body.menu) as unknown as MenuDetail), name: String(body.menu['name'] ?? 'unsaved') };
      return this.effective(menu, body.roles, body.superUser);
    },
    usage: async (kind: string, ref: string): Promise<UsageAnswer> => {
      this.calls.push(`usage ${kind} ${ref}`);
      const users = [...this.menus.values()].filter((o) => o.name !== ref && JSON.stringify(o.items).includes(`"destination":"${ref}"`))
        .map((o) => ({ kind: 'menu', id: o.id, name: o.name, displayName: o.label ?? o.name, role: 'menu', paths: ['items'] }));
      return { target: { kind, ref, exists: !!this.byName(ref) }, usedBy: users, count: users.length };
    },
    createMenu: async (body: NewMenu) => {
      this.calls.push(`create ${body.name}`);
      if (this.byName(body.name)) throw new ApiError(409, 'CONFLICT', 'A menu with this name exists.', [{ path: 'name', message: 'exists' }]);
      const m = this.add(body.name, body.items ?? [], {
        ...(body.label ? { label: body.label } : {}), ...(body.icon ? { icon: body.icon } : {}), allowedRoles: body.allowedRoles ?? [],
      });
      return clone(this.get(m.id));
    },
    updateMenu: async (id: string, body: MenuChange) => {
      this.calls.push(`update ${id}`);
      const m = this.get(id);
      if (body.revision !== m.revision) throw new ApiError(409, 'CONFLICT', 'stale', [{ path: 'revision', message: `is ${m.revision}` }]);
      if (this.updateProblems) {
        const details = this.updateProblems;
        this.updateProblems = undefined;
        throw new ApiError(400, 'VALIDATION_FAILED', 'The menu is not valid.', details);
      }
      if (body.label !== undefined) { if (body.label) m.label = body.label; else delete m.label; }
      if (body.icon !== undefined) { if (body.icon) m.icon = body.icon; else delete m.icon; }
      if (body.allowedRoles !== undefined) m.allowedRoles = clone(body.allowedRoles);
      if (body.items !== undefined) m.items = clone(body.items);
      m.revision++;
      m.updatedAt = '2026-12-15T11:00:00Z';
      return clone(m);
    },
    deleteMenu: async (id: string, force = false) => {
      this.calls.push(`delete ${id}${force ? ' force' : ''}`);
      const m = this.get(id);
      const refs = [...this.menus.values()].filter((o) => o.id !== id && JSON.stringify(o.items).includes(`"destination":"${m.name}"`));
      if (refs.length && !force) {
        throw new ApiError(409, 'IN_USE', 'Menu is used', refs.map((o) => ({ path: o.name, message: 'references this menu' })), {
          error: 'IN_USE', usedBy: refs.map((o) => ({ kind: 'menu', id: o.id, name: o.name, displayName: o.label ?? o.name, role: 'menu', paths: ['items'] })), count: refs.length,
        });
      }
      this.menus.delete(id);
    },
    previewMenu: async (id: string, body: { roles: string[]; superUser: boolean }) => {
      this.calls.push(`preview ${id}`);
      this.previewBodies.push(clone(body));
      return this.effective(this.get(id), body.roles, body.superUser);
    },
    listViews: async (filter = {}) => this.views.api.listViews(filter),
    getView: async (id: string) => this.views.api.getView(id),
    realmClientRoles: async () => {
      this.calls.push('roles');
      if (this.realmRoles === 'forbidden') throw new ApiError(403, 'FORBIDDEN', 'Forbidden');
      return clone(this.realmRoles);
    },
    ownClientRoles: async () => { this.calls.push('own roles'); return [...this.ownRoles]; },
  };
}
