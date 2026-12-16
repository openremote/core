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
 * `<vs-asset-picker>` (docs/packaging.md): the target of one row of the import dialog's asset mapping. A text field with
 * a suggestion list: typing searches the assets of the current realm by name (`POST /api/{realm}/asset/query`, at
 * most 20, without attributes) and offers them; choosing one puts its id into the field. An asset id can also be
 * typed or pasted. A valid id (or an empty field) sends `vs-asset-change` (`detail.value`, '' for unmapped).
 * Native controls only (an input with a `datalist`), so the keyboard works as everywhere.
 */
import { LitElement, css, html, nothing } from 'lit';
import { live } from 'lit/directives/live.js';
import type { PackagingApi } from '../core/api.js';
import type { AssetInfo } from '../core/types.js';
import { t } from '../ui/i18n.js';
import { baseStyles } from '../ui/styles.js';
import { ASSET_ID_PATTERN } from './model.js';

let uid = 0;

export class VsAssetPicker extends LitElement {
  static override properties = {
    api: { attribute: false },
    value: { type: String },
    label: { type: String },
    searchDelay: { type: Number, attribute: 'search-delay' },
    text: { state: true },
    options: { state: true },
    invalid: { state: true },
  };

  declare api: Pick<PackagingApi, 'findAssets'> | undefined;
  /** The mapped target id ('' for none). */
  declare value: string;
  /** The accessible name of the field. */
  declare label: string;
  declare searchDelay: number;
  declare text: string | undefined;
  declare options: AssetInfo[];
  declare invalid: boolean;

  private readonly uid = `ap${++uid}`;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private seq = 0;

  static override styles = [baseStyles, css`
    :host { display: block; }
    input { width: 100%; box-sizing: border-box; font-family: var(--vs-mono); font-size: 12px; }
  `];

  constructor() {
    super();
    this.value = '';
    this.label = '';
    this.searchDelay = 250;
    this.options = [];
    this.invalid = false;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.timer !== undefined) clearTimeout(this.timer);
  }

  private onInput(raw: string): void {
    this.text = raw;
    const v = raw.trim();
    if (v === '' || ASSET_ID_PATTERN.test(v)) {
      this.invalid = false;
      this.emit(v);
      return;
    }
    this.invalid = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.search(v), this.searchDelay);
  }

  private async search(text: string): Promise<void> {
    const api = this.api;
    if (!api) return;
    const seq = ++this.seq;
    try {
      const found = await api.findAssets(text, 20);
      if (seq === this.seq) this.options = found;
    } catch {
      if (seq === this.seq) this.options = [];
    }
  }

  private emit(value: string): void {
    if (value === this.value) return;
    this.dispatchEvent(new CustomEvent('vs-asset-change', { detail: { value }, bubbles: true, composed: true }));
  }

  override render(): unknown {
    const shown = this.text ?? this.value;
    return html`<input type="text" list="${this.uid}-list" autocomplete="off" spellcheck="false" aria-label=${this.label}
        placeholder=${t('imp.assetPlaceholder')} .value=${live(shown)} aria-invalid=${this.invalid ? 'true' : 'false'}
        aria-describedby=${this.invalid ? `${this.uid}-hint` : nothing}
        @input=${(e: Event) => this.onInput((e.target as HTMLInputElement).value)}>
      <datalist id="${this.uid}-list">${this.options.map((o) => html`<option value=${o.id} label=${o.name}>${o.name}</option>`)}</datalist>
      ${this.invalid ? html`<span id="${this.uid}-hint" class="hint">${t('imp.assetPickHint')}</span>` : nothing}`;
  }
}

if (!customElements.get('vs-asset-picker')) customElements.define('vs-asset-picker', VsAssetPicker);
