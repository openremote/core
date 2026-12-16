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
 * `<vs-where-used kind ref>` (docs/packaging.md, docs/api.md "Dependencies and usage"): the one "Where used" panel of the
 * studio. A button (with the cheap count the host already has, when it has one) loads `GET /usage` on demand and
 * lists the objects that reference the target, each with a link to its editor (view → builder, menu → menu editor,
 * widget → Widget Studio, theme and state → their editors). `auto` loads at once (the views page dialog).
 *
 * The host passes `api` (anything with `usage`); without one the panel says that the list is not available. A click
 * on a link sends `vs-usage-navigate` (bubbles, composed; `detail` the user) before the browser follows the hash, so a
 * dialog can close itself. Part of the packaging chunk; the editors that are lazy themselves import it statically.
 */
import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { describeError, type UsageApi } from '../core/api.js';
import type { UsageAnswer, UsageUser } from '../core/types.js';
import { icon } from '../ui/icons.js';
import { renderUsers } from '../ui/in-use.js';
import { t } from '../ui/i18n.js';
import { baseStyles } from '../ui/styles.js';

/** The client of a host when it can answer `GET /usage` (test fakes without it give undefined). */
export function usageApiOf(client: unknown): UsageApi | undefined {
  return client && typeof (client as Partial<UsageApi>).usage === 'function' ? client as UsageApi : undefined;
}

type Status = 'idle' | 'loading' | 'ready' | 'error';

let uid = 0;

export class VsWhereUsed extends LitElement {
  static override properties = {
    kind: { type: String },
    ref: { type: String },
    api: { attribute: false },
    count: { type: Number },
    auto: { type: Boolean },
    label: { attribute: false },
    open: { state: true },
    status: { state: true },
    answer: { state: true },
    error: { state: true },
  };

  declare kind: string;
  declare ref: string;
  declare api: UsageApi | undefined;
  /** The count the host's list already has (`usedBy`, `itemCount`); shown on the button before loading. */
  declare count: number | undefined;
  /** Load at once and show the list without the button. */
  declare auto: boolean;
  /** Resolves `[[key]]` display names (the host's labels); default as written. */
  declare label: ((text: string) => string) | undefined;
  declare open: boolean;
  declare status: Status;
  declare answer: UsageAnswer | undefined;
  declare error: string;

  private seq = 0;
  private readonly uid = `wu${++uid}`;

  static override styles = [baseStyles, css`
    :host { display: block; }
    .panel { display: grid; gap: 6px; margin-top: 6px; }
    .row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    .used-by { padding-left: 18px; }
    .used-by li { margin: 2px 0; }
    .chip.kind { font-size: 11px; }
    a { color: var(--vs-primary); }
  `];

  constructor() {
    super();
    this.kind = '';
    this.ref = '';
    this.auto = false;
    this.open = false;
    this.status = 'idle';
    this.error = '';
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if ((changed.has('kind') || changed.has('ref')) && (changed.get('kind') !== undefined || changed.get('ref') !== undefined)) {
      // Another target: forget the list (a pending answer of the old target is dropped by `seq`).
      this.seq++;
      this.answer = undefined;
      this.status = 'idle';
      this.error = '';
      if (!this.auto) this.open = false;
    }
    if (this.auto && this.status === 'idle' && this.kind && this.ref) {
      this.open = true;
      void this.load();
    }
  }

  /** Loads (or reloads) the list. */
  async load(): Promise<void> {
    const api = this.api;
    const seq = ++this.seq;
    if (!api || !this.kind || !this.ref) {
      this.status = 'error';
      this.error = t('use.unavailable');
      return;
    }
    this.status = 'loading';
    this.error = '';
    try {
      const answer = await api.usage(this.kind, this.ref);
      if (seq !== this.seq) return;
      this.answer = answer;
      this.status = 'ready';
    } catch (e) {
      if (seq !== this.seq) return;
      this.status = 'error';
      this.error = describeError(e);
    }
  }

  private toggle(): void {
    this.open = !this.open;
    if (this.open && (this.status === 'idle' || this.status === 'error')) void this.load();
  }

  private navigate(u: UsageUser): void {
    this.dispatchEvent(new CustomEvent('vs-usage-navigate', { detail: u, bubbles: true, composed: true }));
  }

  private renderList(): unknown {
    if (this.status === 'loading' || this.status === 'idle') return html`<span class="muted" role="status">${t('common.loading')}</span>`;
    if (this.status === 'error') {
      return html`<div class="notice error" role="alert" data-usage-error>${t('use.loadFailed', { message: this.error })}</div>
        ${this.api ? html`<div><button class="btn small" @click=${() => void this.load()}>${t('common.retry')}</button></div>` : nothing}`;
    }
    const a = this.answer as UsageAnswer;
    const more = a.count - a.usedBy.length;
    return html`<div data-usage-count=${a.count} role="status">${a.count === 0
        ? html`<span class="muted">${a.target.exists === false ? t('use.noneMissing') : t('use.none')}</span>`
        : html`<span>${t('use.usedBy', { count: a.count })}</span>`}</div>
      ${a.usedBy.length ? renderUsers(a.usedBy, { label: this.label, onNavigate: (u) => this.navigate(u) }) : nothing}
      ${more > 0 ? html`<p class="hint">${t('use.andMore', { count: more })}</p>` : nothing}
      <div class="row"><button class="btn small" data-action="reload-usage" @click=${() => void this.load()}>${icon('restart')}${t('use.reload')}</button></div>`;
  }

  override render(): unknown {
    if (this.auto) return html`<div class="panel" id=${this.uid}>${this.renderList()}</div>`;
    const known = typeof this.count === 'number' && Number.isFinite(this.count);
    return html`<button class="btn small" type="button" data-action="where-used" aria-expanded=${this.open ? 'true' : 'false'}
        aria-controls=${this.uid} @click=${() => this.toggle()}>${icon('link')}${known ? t('use.buttonCount', { count: this.count as number }) : t('use.button')}</button>
      ${this.open ? html`<div class="panel" id=${this.uid}>${this.renderList()}</div>` : nothing}`;
  }
}

if (!customElements.get('vs-where-used')) customElements.define('vs-where-used', VsWhereUsed);
