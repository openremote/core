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
 * The icon picker of the studio (menus and menu items, docs/navigation.md, "Menus"; state rules, docs/presentation.md,
 * "The state editor"): a text box for the icon's name with the names of the icon set as suggestions and a preview,
 * plus a grid of the set's icons to choose from with the mouse or the keyboard (one tab stop; arrow keys, Home and
 * End move, Enter or Space chooses). Icons come from `named-icons.ts` (Material Design Icons, the source of
 * `icons.ts`); any other name that matches the icon pattern is kept. Its hint says what the built-ins draw for such a
 * name: a letter badge in `menu-nav`, the tone's marker in the state formatting of `value-display` and `data-table`.
 */
import { css, html, nothing, svg, type TemplateResult } from 'lit';
import { live } from 'lit/directives/live.js';
import { t } from './i18n.js';
import { icon } from './icons.js';
import { NAMED_ICON_NAMES, TONE_MARKERS, namedIconPath } from './named-icons.js';

/** Columns of the grid (arrow keys Up and Down move by a row). */
const COLUMNS = 10;

export interface IconPickerOptions {
  /** Id of the text box (the caller's `<label for>`). */
  id: string;
  value: string;
  /** The grid is shown. */
  open: boolean;
  /** A problem of the value (shown and linked with `aria-describedby`). */
  error?: string | undefined;
  disabled?: boolean;
  /** Where the icon is drawn, for the hint: a menu (default) or the formatting of a state rule. */
  usage?: 'menu' | 'state';
  /** Typed into the box (every key stroke). */
  onInput(value: string): void;
  /** Chosen in the grid, or cleared (''). */
  onPick(value: string): void;
  onToggle(open: boolean): void;
}

/** The icon of a name as the menu shows it: the icon itself, or the first letter of `fallback`. */
export function iconPreview(name: string, fallback = ''): TemplateResult {
  const d = namedIconPath(name);
  if (d) return html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${svg`<path d=${d}></path>`}</svg>`;
  const letter = (fallback.trim()[0] ?? name.trim()[0] ?? '').toUpperCase();
  return html`<span class="icon-badge" aria-hidden="true">${letter || '·'}</span>`;
}

/**
 * The icon of a state rule as the built-ins `value-display` and `data-table` draw it: the Manager's `or-icon` element
 * when the page defines it, else the icon of the set, else the tone's marker; nothing without any of them.
 */
export function stateIcon(name: string | undefined, tone: string | undefined): TemplateResult | typeof nothing {
  const n = name ?? '';
  if (n && globalThis.customElements?.get('or-icon')) return html`<or-icon icon=${n} aria-hidden="true" data-icon=${n}></or-icon>`;
  const d = n ? namedIconPath(n) : undefined;
  if (d) return html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" data-icon=${n}>${svg`<path d=${d}></path>`}</svg>`;
  const marker = tone && Object.prototype.hasOwnProperty.call(TONE_MARKERS, tone) ? TONE_MARKERS[tone] : undefined;
  return marker ? html`<span class="tone-marker" aria-hidden="true" data-tone-marker>${marker}</span>` : nothing;
}

function onGridKey(e: KeyboardEvent): void {
  const grid = e.currentTarget as HTMLElement;
  const buttons = [...grid.querySelectorAll<HTMLButtonElement>('button[data-icon]')];
  const at = buttons.indexOf(e.target as HTMLButtonElement);
  if (at < 0) return;
  let next = at;
  switch (e.key) {
    case 'ArrowRight': next = Math.min(buttons.length - 1, at + 1); break;
    case 'ArrowLeft': next = Math.max(0, at - 1); break;
    case 'ArrowDown': next = Math.min(buttons.length - 1, at + COLUMNS); break;
    case 'ArrowUp': next = Math.max(0, at - COLUMNS); break;
    case 'Home': next = 0; break;
    case 'End': next = buttons.length - 1; break;
    default: return;
  }
  e.preventDefault();
  buttons.forEach((b, i) => { b.tabIndex = i === next ? 0 : -1; });
  buttons[next]?.focus();
}

export function iconPicker(o: IconPickerOptions): TemplateResult {
  const hintId = `${o.id}-hint`;
  const errorId = `${o.id}-error`;
  const known = namedIconPath(o.value) !== undefined;
  const stop = Math.max(0, NAMED_ICON_NAMES.indexOf(o.value));
  return html`<div class="icon-picker">
    <div class="icon-row">
      <span class="icon-preview" title=${o.value || t('icons.none')}>${o.value ? iconPreview(o.value) : html`<span class="icon-badge" aria-hidden="true">·</span>`}</span>
      <input id=${o.id} type="text" autocomplete="off" spellcheck="false" list="${o.id}-names" placeholder=${t('icons.placeholder')}
        .value=${live(o.value)} ?disabled=${o.disabled} aria-invalid=${o.error ? 'true' : 'false'}
        aria-describedby=${o.error ? `${errorId} ${hintId}` : hintId}
        @input=${(e: Event) => o.onInput((e.target as HTMLInputElement).value.trim())}>
      <datalist id="${o.id}-names">${NAMED_ICON_NAMES.map((n) => html`<option value=${n}></option>`)}</datalist>
      <button type="button" class="btn small" aria-expanded=${o.open ? 'true' : 'false'} aria-controls="${o.id}-grid" ?disabled=${o.disabled}
        @click=${() => o.onToggle(!o.open)}>${icon(o.open ? 'expanded' : 'collapsed')}${t('icons.choose')}</button>
      ${o.value && !o.disabled ? html`<button type="button" class="btn small icon-only" aria-label=${t('icons.clear')} title=${t('icons.clear')}
        @click=${() => o.onPick('')}>${icon('close')}</button>` : nothing}
    </div>
    ${o.error ? html`<div id=${errorId} class="error-text">${o.error}</div>` : nothing}
    <div id=${hintId} class="hint" data-icon-hint>${o.usage === 'state'
      ? (o.value && !known && !o.error ? t('icons.unknownState') : t('icons.hintState'))
      : (o.value && !known && !o.error ? t('icons.unknown') : t('icons.hint'))}</div>
    <div id="${o.id}-grid" class="icon-grid" role="group" aria-label=${t('icons.grid')} ?hidden=${!o.open} @keydown=${onGridKey}>
      ${NAMED_ICON_NAMES.map((n, i) => html`<button type="button" data-icon=${n} tabindex=${i === stop ? 0 : -1} title=${n} aria-label=${n}
        aria-pressed=${n === o.value ? 'true' : 'false'} @click=${() => o.onPick(n)}>${iconPreview(n)}</button>`)}
    </div>
  </div>`;
}

export const iconPickerStyles = css`
  .icon-picker { display: grid; gap: 4px; }
  .icon-row { display: flex; gap: 6px; align-items: center; }
  .icon-row input { flex: 1 1 auto; min-width: 0; }
  .icon-preview { display: inline-flex; width: 28px; height: 28px; align-items: center; justify-content: center; border: 1px solid var(--vs-border); border-radius: 4px; flex: none; }
  .icon-badge { display: inline-flex; width: 20px; height: 20px; align-items: center; justify-content: center; border-radius: 4px; background: var(--vs-border); font-size: 11px; font-weight: 600; }
  .icon-grid { display: grid; grid-template-columns: repeat(10, 30px); gap: 4px; padding: 6px; border: 1px solid var(--vs-border); border-radius: 4px; background: var(--vs-surface); max-height: 220px; overflow: auto; }
  .icon-grid button { width: 30px; height: 30px; display: inline-flex; align-items: center; justify-content: center; border: 1px solid transparent; border-radius: 4px; background: none; cursor: pointer; padding: 0; }
  .icon-grid button:hover { background: var(--vs-hover); }
  .icon-grid button[aria-pressed=true] { border-color: var(--vs-primary); background: var(--vs-selected); }
`;
