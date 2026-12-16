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
 * The role picker of the menu editor (docs/navigation.md, "Menus"). When the session may list the realm's client roles
 * (`GET /api/{realm}/user/{realm}/openremote/roles`, which needs user administration rights) it is a list of check
 * boxes with the roles' descriptions; otherwise (403, or any failure) it is a list of chips with a text box that
 * suggests the well-known role names of OpenRemote. Roles of the value that the realm does not list stay visible
 * (checked) so they can be removed.
 */
import { css, html, nothing, type TemplateResult } from 'lit';
import { live } from 'lit/directives/live.js';
import type { RoleInfo } from '../core/types.js';
import { icon } from '../ui/icons.js';
import { t } from '../ui/i18n.js';

/** Client roles of `openremote` that every 1.36.0 realm has (suggestions for the text box). */
export const WELL_KNOWN_ROLES: readonly string[] = [
  'read', 'write', 'read:admin', 'read:alarms', 'read:assets', 'read:insights', 'read:logs', 'read:map', 'read:rules',
  'read:services', 'read:users', 'write:admin', 'write:alarms', 'write:assets', 'write:attributes', 'write:insights',
  'write:logs', 'write:rules', 'write:services', 'write:user',
];

/** The realm's roles: the list, still loading, or refused (the text box is used). */
export type RealmRoles = RoleInfo[] | 'loading' | 'refused';

export interface RolePickerOptions {
  id: string;
  /** Text of the fieldset's legend. */
  legend: string;
  value: readonly string[];
  roles: RealmRoles;
  /** What an empty list means ("inherits the menu's roles"). */
  emptyText: string;
  /** Text typed in the box (free text mode). */
  draft: string;
  error?: string | undefined;
  onDraft(text: string): void;
  onChange(roles: string[]): void;
}

/** Role names typed in the box: separated by commas or white space, trimmed, without repeats. */
export function parseRoles(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];
}

export function rolePicker(o: RolePickerOptions): TemplateResult {
  const errorId = `${o.id}-error`;
  const emptyId = `${o.id}-empty`;
  const describedBy = [o.error ? errorId : '', o.value.length === 0 ? emptyId : ''].filter(Boolean).join(' ') || nothing;
  const status = o.value.length === 0
    ? html`<div id=${emptyId} class="hint">${o.emptyText}</div>`
    : nothing;
  if (Array.isArray(o.roles)) {
    const listed = new Set(o.roles.map((r) => r.name));
    const extra = o.value.filter((r) => !listed.has(r));
    const toggle = (name: string, on: boolean): void => {
      o.onChange(on ? [...o.value, name] : o.value.filter((r) => r !== name));
    };
    return html`<fieldset class="roles" aria-describedby=${describedBy}><legend>${o.legend}</legend>
      <div class="role-list">
        ${[...o.roles].sort((a, b) => a.name.localeCompare(b.name)).map((r) => html`<label class="role-option">
          <input type="checkbox" .checked=${live(o.value.includes(r.name))} @change=${(e: Event) => toggle(r.name, (e.target as HTMLInputElement).checked)}>
          <span class="mono">${r.name}</span>${r.description ? html`<span class="hint">${r.description}</span>` : nothing}
          ${r.composite ? html`<span class="chip">${t('roles.composite')}</span>` : nothing}</label>`)}
        ${extra.map((name) => html`<label class="role-option">
          <input type="checkbox" checked @change=${() => toggle(name, false)}>
          <span class="mono">${name}</span><span class="hint">${t('roles.notListed')}</span></label>`)}
      </div>
      ${status}
      ${o.error ? html`<div id=${errorId} class="error-text">${o.error}</div>` : nothing}
    </fieldset>`;
  }
  // The text of the box itself: several events can come before the next render.
  const add = (text: string): void => {
    const names = parseRoles(text);
    if (names.length === 0) return;
    o.onChange([...o.value, ...names.filter((n) => !o.value.includes(n))]);
    o.onDraft('');
  };
  return html`<fieldset class="roles" aria-describedby=${describedBy}><legend>${o.legend}</legend>
    ${o.value.length ? html`<ul class="chips" aria-label=${o.legend}>${o.value.map((r) => html`<li class="chip role-chip"><span class="mono">${r}</span>
      <button type="button" class="chip-remove" aria-label=${t('roles.remove', { role: r })} title=${t('roles.remove', { role: r })}
        @click=${() => o.onChange(o.value.filter((x) => x !== r))}>${icon('close')}</button></li>`)}</ul>` : nothing}
    ${status}
    <div class="role-add">
      <input id=${o.id} type="text" autocomplete="off" spellcheck="false" list="${o.id}-known" aria-label=${t('roles.addLabel')}
        placeholder=${t('roles.placeholder')} .value=${live(o.draft)}
        @input=${(e: Event) => o.onDraft((e.target as HTMLInputElement).value)}
        @keydown=${(e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); add((e.target as HTMLInputElement).value); } }}>
      <datalist id="${o.id}-known">${WELL_KNOWN_ROLES.filter((r) => !o.value.includes(r)).map((r) => html`<option value=${r}></option>`)}</datalist>
      <button type="button" class="btn small" ?disabled=${parseRoles(o.draft).length === 0} @click=${(e: Event) => add(((e.currentTarget as HTMLElement).parentElement?.querySelector('input') as HTMLInputElement | null)?.value ?? o.draft)}>${icon('add')}${t('roles.add')}</button>
    </div>
    <div class="hint">${o.roles === 'loading' ? t('common.loading') : t('roles.freeText')}</div>
    ${o.error ? html`<div id=${errorId} class="error-text">${o.error}</div>` : nothing}
  </fieldset>`;
}

export const rolePickerStyles = css`
  fieldset.roles { border: 1px solid var(--vs-border); border-radius: 4px; padding: 6px 10px 8px; margin: 0; display: grid; gap: 6px; min-width: 0; }
  fieldset.roles legend { font-size: 12px; font-weight: 500; padding: 0 4px; }
  .role-list { display: grid; gap: 2px; max-height: 200px; overflow: auto; }
  .role-option { display: flex; gap: 6px; align-items: baseline; font-weight: 400; font-size: 13px; flex-wrap: wrap; }
  ul.chips { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 4px; }
  .role-chip { gap: 2px; padding-right: 2px; }
  .chip-remove { border: 0; background: none; cursor: pointer; padding: 0; display: inline-flex; color: inherit; }
  .chip-remove svg { width: 14px; height: 14px; fill: currentColor; }
  .role-add { display: flex; gap: 6px; }
  .role-add input { flex: 1 1 auto; min-width: 0; }
`;
