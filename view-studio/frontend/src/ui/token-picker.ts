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
 * `<vs-token-picker>` (docs/presentation.md, "Builder warnings"): the token button beside a localizable text field of the builder and the
 * menu editor. It opens a small panel: a search over the realm's text keys (each with its default text), and
 * "Create key from this text", which writes the field's text as a new key to `default` and puts `[[key]]` into the
 * field. Choosing sends `vs-token-pick` (`{value}`: the field's new text, which is `[[key]]`); the host commits it like
 * a typed value. The panel is a listbox driven from the search box (arrow keys, Enter, Escape) and gives the focus back
 * to the button when it closes.
 *
 * The keys come from a shared `TextKeys` (`src/presentation/text-keys.ts`), read on the first open. Texts are shown as
 * text, never as markup.
 */
import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { live } from 'lit/directives/live.js';
import { describeError } from '../core/api.js';
import { KEY_PATTERN } from '../presentation/localization-model.js';
import { isSingleToken, suggestKey, type TextKeys } from '../presentation/text-keys.js';
import { icon } from './icons.js';
import { t } from './i18n.js';
import { baseStyles } from './styles.js';

/** How many keys the list shows at most (the search narrows it). */
export const TOKEN_LIST_MAX = 100;

let uid = 0;

export class VsTokenPicker extends LitElement {
  static override properties = {
    keys: { attribute: false },
    value: { type: String },
    canCreate: { type: Boolean, attribute: 'can-create' },
    disabled: { type: Boolean },
    field: { type: String },
    open: { state: true },
    query: { state: true },
    active: { state: true },
    newKey: { state: true },
    busy: { state: true },
    error: { state: true },
  };

  /** The realm's keys (shared by the host). */
  declare keys: TextKeys | undefined;
  /** The field's current text. */
  declare value: string;
  /** May write new keys (W). */
  declare canCreate: boolean;
  declare disabled: boolean;
  /** The field's name, for the button's accessible name. */
  declare field: string;
  declare open: boolean;
  declare query: string;
  declare active: number;
  declare newKey: string;
  declare busy: boolean;
  declare error: string;

  private readonly uid = `tp${++uid}`;
  private unsubscribe: (() => void) | undefined;
  private readonly onDocPointer = (e: PointerEvent): void => {
    if (this.open && !e.composedPath().includes(this)) this.close(false);
  };

  static override styles = [baseStyles, css`
    :host { display: inline-block; position: relative; flex: none; }
    .trigger { width: 26px; height: 26px; padding: 0; justify-content: center; }
    .trigger svg { width: 16px; height: 16px; }
    .trigger[aria-expanded=true] { background: var(--vs-selected); }
    .panel { position: absolute; right: 0; top: calc(100% + 4px); z-index: 50; width: min(360px, 80vw); box-sizing: border-box;
      background: var(--vs-surface); border: 1px solid var(--vs-border); border-radius: 6px; box-shadow: 0 6px 20px rgba(0,0,0,.18);
      padding: 8px; display: grid; gap: 6px; }
    .panel input[type=search], .panel input[type=text] { width: 100%; box-sizing: border-box; }
    ul[role=listbox] { list-style: none; margin: 0; padding: 0; max-height: 220px; overflow: auto; border: 1px solid var(--vs-border); border-radius: 4px; }
    li[role=option] { padding: 4px 8px; cursor: pointer; display: grid; gap: 1px; min-width: 0; }
    li[role=option] .k { font-family: var(--vs-mono); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    li[role=option] .v { font-size: 12px; color: var(--vs-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    li[role=option][aria-selected=true] { background: var(--vs-selected); }
    li[role=option]:hover { background: var(--vs-hover); }
    .none { padding: 6px 8px; color: var(--vs-muted); font-size: 12px; }
    .create { border-top: 1px solid var(--vs-border); padding-top: 6px; display: grid; gap: 4px; }
    .create .row { display: flex; gap: 4px; align-items: center; }
    .create .row input { flex: 1 1 auto; min-width: 0; }
    .create .from { font-size: 12px; color: var(--vs-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .error-text { font-size: 12px; }
  `];

  constructor() {
    super();
    this.value = '';
    this.canCreate = false;
    this.disabled = false;
    this.field = '';
    this.open = false;
    this.query = '';
    this.active = 0;
    this.newKey = '';
    this.busy = false;
    this.error = '';
  }

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener('pointerdown', this.onDocPointer, true);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener('pointerdown', this.onDocPointer, true);
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('keys')) {
      this.unsubscribe?.();
      this.unsubscribe = this.keys?.onChange(() => this.requestUpdate());
    }
  }

  /** The keys matching the search (key or default text), at most `TOKEN_LIST_MAX`. */
  get filtered(): Array<{ key: string; text: string; from: string }> {
    const all = this.keys?.list() ?? [];
    const q = this.query.trim().toLowerCase();
    const hits = q ? all.filter((k) => k.key.toLowerCase().includes(q) || k.text.toLowerCase().includes(q)) : all;
    return hits.slice(0, TOKEN_LIST_MAX);
  }

  /** Whether "Create key from this text" applies: some text that is not just a token. */
  get canCreateFromText(): boolean {
    return this.canCreate && this.value.trim() !== '' && !isSingleToken(this.value);
  }

  toggle(): void {
    if (this.open) this.close(true);
    else this.show();
  }

  show(): void {
    if (this.disabled) return;
    this.open = true;
    this.query = '';
    this.active = 0;
    this.error = '';
    this.busy = false;
    const first = this.canCreateFromText && this.keys ? suggestKey(this.value, this.keys.keySet()) : '';
    this.newKey = first;
    void this.keys?.load().then(() => {
      // Once the keys are known the suggestion is made unique, unless the user has typed a key meanwhile.
      if (this.newKey === first && this.canCreateFromText && this.keys) this.newKey = suggestKey(this.value, this.keys.keySet());
    });
    void this.updateComplete.then(() => (this.renderRoot.querySelector('input[type=search]') as HTMLInputElement | null)?.focus());
  }

  close(focusButton: boolean): void {
    if (!this.open) return;
    this.open = false;
    if (focusButton) void this.updateComplete.then(() => (this.renderRoot.querySelector('.trigger') as HTMLElement | null)?.focus());
  }

  pick(key: string): void {
    this.dispatchEvent(new CustomEvent('vs-token-pick', { detail: { value: `[[${key}]]`, key }, bubbles: true, composed: true }));
    this.close(true);
  }

  /** "Create key from this text": writes the key to `default`, then picks it. */
  async create(): Promise<void> {
    const keys = this.keys;
    const key = this.newKey.trim();
    if (!keys || this.busy) return;
    if (!KEY_PATTERN.test(key)) { this.error = t('tp.keyInvalid'); return; }
    if (keys.keySet().has(key)) { this.error = t('tp.keyExists', { key }); return; }
    this.busy = true;
    this.error = '';
    try {
      await keys.createKey(key, this.value);
      this.busy = false;
      this.pick(key);
    } catch (e) {
      this.busy = false;
      this.error = describeError(e);
    }
  }

  private onSearchKey(e: KeyboardEvent): void {
    const list = this.filtered;
    if (e.key === 'ArrowDown') { e.preventDefault(); this.active = Math.min(list.length - 1, this.active + 1); this.scrollActive(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); this.active = Math.max(0, this.active - 1); this.scrollActive(); }
    else if (e.key === 'Home' && e.ctrlKey) { e.preventDefault(); this.active = 0; }
    else if (e.key === 'End' && e.ctrlKey) { e.preventDefault(); this.active = Math.max(0, list.length - 1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const hit = list[this.active];
      if (hit) this.pick(hit.key);
    } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(true); }
  }

  private scrollActive(): void {
    void this.updateComplete.then(() => {
      const el = this.renderRoot.querySelector(`#${this.uid}-o${this.active}`) as HTMLElement | null;
      el?.scrollIntoView?.({ block: 'nearest' });
    });
  }

  private renderPanel(): unknown {
    const keys = this.keys;
    const status = keys?.status ?? 'failed';
    const list = this.filtered;
    const active = Math.min(this.active, Math.max(0, list.length - 1));
    return html`<div class="panel" role="dialog" aria-label=${t('tp.title')} @keydown=${(e: KeyboardEvent) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(true); }
      }}>
      <input type="search" aria-label=${t('tp.search')} placeholder=${t('tp.search')} .value=${live(this.query)}
        role="combobox" aria-expanded="true" aria-controls="${this.uid}-list" aria-autocomplete="list"
        aria-activedescendant=${list.length ? `${this.uid}-o${active}` : nothing}
        @input=${(e: Event) => { this.query = (e.target as HTMLInputElement).value; this.active = 0; }}
        @keydown=${(e: KeyboardEvent) => this.onSearchKey(e)}>
      ${status === 'loading' || status === 'idle' ? html`<div class="none" role="status">${t('common.loading')}</div>` : nothing}
      ${status === 'failed' ? html`<div class="none error-text" role="alert">${t('tp.failed')}
        <button class="btn small" @click=${() => void keys?.load(true)}>${t('common.retry')}</button></div>` : nothing}
      ${status === 'ready' ? html`<ul id="${this.uid}-list" role="listbox" aria-label=${t('tp.keys')}>
        ${list.length === 0 ? html`<li class="none" role="presentation">${this.query ? t('tp.noMatch', { q: this.query }) : t('tp.noKeys')}</li>` : nothing}
        ${list.map((k, i) => html`<li role="option" id="${this.uid}-o${i}" aria-selected=${i === active ? 'true' : 'false'} data-key=${k.key}
          title=${`${k.key}: ${k.text}`} @pointerdown=${(e: Event) => e.preventDefault()} @click=${() => this.pick(k.key)}>
          <span class="k">${k.key}${k.from === 'system' ? html` <span class="muted">(${t('tp.system')})</span>` : nothing}</span>
          <span class="v">${k.text || t('tp.emptyText')}</span></li>`)}
      </ul>` : nothing}
      ${this.canCreateFromText ? html`<div class="create">
        <span class="from" title=${this.value}>${t('tp.createFrom', { text: this.value })}</span>
        <label class="sr-only" for="${this.uid}-new">${t('tp.newKey')}</label>
        <div class="row"><input id="${this.uid}-new" type="text" class="mono" spellcheck="false" autocomplete="off" .value=${live(this.newKey)}
            aria-invalid=${this.error ? 'true' : 'false'} aria-describedby=${this.error ? `${this.uid}-err` : nothing}
            @input=${(e: Event) => { this.newKey = (e.target as HTMLInputElement).value; this.error = ''; }}
            @keydown=${(e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); void this.create(); } }}>
          <button class="btn small primary" data-action="create-key" ?disabled=${this.busy || status !== 'ready'} @click=${() => void this.create()}>
            ${this.busy ? t('tp.creating') : t('tp.create')}</button></div>
        ${this.error ? html`<div id="${this.uid}-err" class="error-text" role="alert">${this.error}</div>` : nothing}
      </div>` : nothing}
    </div>`;
  }

  override render(): unknown {
    const label = this.field ? t('tp.buttonFor', { field: this.field }) : t('tp.button');
    return html`<button class="btn icon-only small trigger" type="button" aria-haspopup="dialog" aria-expanded=${this.open ? 'true' : 'false'}
        aria-label=${label} title=${label} ?disabled=${this.disabled} @click=${() => this.toggle()}>${icon('translate')}</button>
      ${this.open ? this.renderPanel() : nothing}`;
  }
}

if (!customElements.get('vs-token-picker')) customElements.define('vs-token-picker', VsTokenPicker);
