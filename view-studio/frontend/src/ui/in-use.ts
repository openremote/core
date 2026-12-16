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
 * The delete dialogs' answer to a 409 `IN_USE` (docs/packaging.md, "Delete protection", docs/api.md "Delete protection"): the users of the
 * object with links to their editors, and "Delete anyway" behind a second, explicit confirmation (`force=true`). The
 * same helpers serve the six kinds (view, widget, library, menu, theme, state definition); each dialog keeps two bits
 * of state: the `InUse` it got and whether "Delete anyway" was pressed once (`confirming`). Small and without
 * requests, so the lists of the main chunk use it directly ("Where used" itself is the lazily loaded
 * `<vs-where-used>`).
 */
import { html, nothing, type TemplateResult } from 'lit';
import type { InUse } from '../core/api.js';
import type { UsageUser } from '../core/types.js';
import { editHash, menuEditHash, stateEditHash, themeEditHash, toHash } from '../shell/routes.js';
import { icon } from './icons.js';
import { t, type StringKey } from './i18n.js';

/** The editor of a user: view → builder, menu → menu editor, widget → Widget Studio, theme and state → their editors. */
export function usageHref(u: Pick<UsageUser, 'kind' | 'name' | 'id' | 'builtin'>): string | undefined {
  switch (u.kind) {
    case 'view': return editHash(u.name);
    case 'menu': return menuEditHash(u.name);
    case 'widget': return u.id ? toHash({ kind: 'widgets', route: u.id }) : undefined;
    case 'theme': return themeEditHash(u.name);
    case 'state': return stateEditHash(u.name);
    default: return undefined;
  }
}

const KIND_KEYS: Record<string, StringKey> = {
  view: 'use.kind.view', widget: 'use.kind.widget', library: 'use.kind.library', menu: 'use.kind.menu', theme: 'use.kind.theme',
  state: 'use.kind.state', localizationKey: 'use.kind.localizationKey', localization: 'use.kind.localization', asset: 'use.kind.asset',
};

/** A kind as a word ("View", "Menu", ...); the kind itself when it is not one of docs/packaging.md, "References". */
export function kindLabel(kind: string): string {
  const key = KIND_KEYS[kind];
  return key ? t(key) : kind;
}

export interface UserListOptions {
  /** A display name as a label (tokens resolved); default: as written. */
  label?: (text: string) => string;
  /** Called on a plain click on a link (before the browser follows it): a dialog closes itself. */
  onNavigate?: (u: UsageUser) => void;
}

/** One user: kind, display name (a link to its editor when it has one), name, draft and built-in marks. */
export function renderUser(u: UsageUser, options: UserListOptions = {}): TemplateResult {
  const href = usageHref(u);
  const shown = u.displayName ? (options.label ? options.label(u.displayName) : u.displayName) : u.name;
  const click = (e: MouseEvent): void => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    options.onNavigate?.(u);
  };
  return html`${u.kind ? html`<span class="chip kind">${kindLabel(u.kind)}</span> ` : nothing}${href
    ? html`<a href=${href} @click=${click}>${shown}</a>` : html`<span>${shown}</span>`}${shown !== u.name ? html` <span class="mono muted">${u.name}</span>` : nothing}${
    u.status === 'DRAFT' ? html` <span class="chip draft">${t('status.draft')}</span>` : nothing}${u.builtin ? html` <span class="chip builtin">${t('status.builtin')}</span>` : nothing}`;
}

/** The users of a delete answer as a list (`data-used-by`). */
export function renderUsers(users: readonly UsageUser[], options: UserListOptions = {}): TemplateResult {
  return html`<ul class="details used-by" data-used-by>${users.map((u) => html`<li data-user=${u.name} data-kind=${u.kind}>${renderUser(u, options)}</li>`)}</ul>`;
}

/**
 * The notice of an `IN_USE` answer: how many objects use it, who (at most 50 are sent), what "Delete anyway" does,
 * and, once it was pressed, the question that the second press answers.
 */
export function renderInUse(inUse: InUse, confirming: boolean, options: UserListOptions = {}): TemplateResult {
  const more = inUse.count - inUse.users.length;
  return html`<div class="notice warn" role="alert" data-delete-error data-in-use>
    <strong>${t('use.inUse', { count: inUse.count })}</strong>
    ${renderUsers(inUse.users, options)}
    ${more > 0 ? html`<p class="hint">${t('use.andMore', { count: more })}</p>` : nothing}
    <p class=${confirming ? '' : 'hint'} data-force-text>${confirming ? t('use.forceConfirm', { count: inUse.count }) : t('use.forceHint')}</p>
  </div>`;
}

export interface InUseFooter {
  busy: boolean;
  confirming: boolean;
  cancel: () => void;
  /** The first press of "Delete anyway…": the dialog asks once more. */
  arm: () => void;
  /** The second press: the delete with `force=true`. */
  force: () => void;
}

/**
 * The footer of a dialog that has an `IN_USE` answer: Cancel and one danger button, which first reads "Delete
 * anyway…" (`data-action="delete-anyway"`) and, after that press, "Yes, delete anyway" (`data-action="confirm-force"`).
 * It stays the same element, so the focus stays on it.
 */
export function renderInUseFooter(f: InUseFooter): TemplateResult {
  return html`<button class="btn" autofocus @click=${() => f.cancel()}>${t('common.cancel')}</button>
    <button class="btn danger" data-action=${f.confirming ? 'confirm-force' : 'delete-anyway'} ?disabled=${f.busy}
      @click=${() => (f.confirming ? f.force() : f.arm())}>${icon('delete')}${f.confirming ? t('use.forceYes') : t('use.deleteAnyway')}</button>`;
}
