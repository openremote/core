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
 * `<vs-status-page>`: friendly full page messages (signing in, no permission, extension unavailable, errors, and in
 * the Manager a displayed realm that this sign-in cannot open).
 */
import { LitElement, css, html, nothing } from 'lit';
import { icon } from './icons.js';
import { t } from './i18n.js';
import { baseStyles } from './styles.js';

export type StatusKind = 'loading' | 'forbidden' | 'unavailable' | 'signin' | 'error' | 'realm';

export class VsStatusPage extends LitElement {
  static override properties = {
    kind: { type: String },
    message: { type: String },
    realm: { type: String },
    canLogout: { type: Boolean, attribute: 'can-logout' },
    signedInRealm: { type: String, attribute: 'signed-in-realm' },
  };

  declare kind: StatusKind;
  declare message: string;
  declare realm: string;
  declare canLogout: boolean;
  /** Kind `realm`: the realm of the sign-in (`realm` is the one the Manager displays). */
  declare signedInRealm: string;

  static override styles = [baseStyles, css`
    :host { display: grid; place-items: center; height: 100%; min-height: 240px; padding: 24px; background: var(--vs-bg); }
    .box { max-width: 520px; background: var(--vs-surface); border: 1px solid var(--vs-border); border-radius: 6px; padding: 24px; display: grid; gap: 12px; }
    h2 { margin: 0; font-size: 18px; font-weight: 500; display: flex; gap: 8px; align-items: center; }
    h2 svg { width: 24px; height: 24px; fill: var(--vs-muted); }
    p { margin: 0; }
    .actions { display: flex; gap: 8px; }
    .detail { font-family: var(--vs-mono); font-size: 12px; color: var(--vs-muted); white-space: pre-wrap; }
  `];

  constructor() {
    super();
    this.kind = 'loading';
    this.message = '';
    this.realm = '';
    this.canLogout = false;
    this.signedInRealm = '';
  }

  private fire(type: string): void {
    this.dispatchEvent(new CustomEvent(type, { bubbles: true, composed: true }));
  }

  override render(): unknown {
    if (this.kind === 'loading') {
      return html`<div class="box" role="status" aria-live="polite"><p>${this.message || t('shell.signingIn')}</p></div>`;
    }
    if (this.kind === 'realm') {
      // No action: switching the Manager's realm picker back is the way out (and the page follows it by itself).
      return html`<div class="box" role="status" aria-live="polite" data-kind="realm">
        <h2>${icon('lock')}${t('shell.realm.title', { realm: this.realm })}</h2>
        <p>${t('shell.realm.text', { realm: this.realm, signedIn: this.signedInRealm })}</p>
        <p>${t('shell.realm.hint', { realm: this.realm, signedIn: this.signedInRealm })}</p>
      </div>`;
    }
    const title = this.kind === 'forbidden' ? t('shell.forbidden.title')
      : this.kind === 'unavailable' ? t('shell.unavailable.title')
      : this.kind === 'signin' ? t('shell.signin.title') : t('shell.error.title');
    const text = this.kind === 'forbidden' ? t('shell.forbidden.text', { realm: this.realm })
      : this.kind === 'unavailable' ? t('shell.unavailable.text')
      : this.kind === 'signin' ? t('shell.signin.text') : t('shell.error.text');
    return html`<div class="box" role="alert">
      <h2>${icon(this.kind === 'forbidden' ? 'lock' : 'alert')}${title}</h2>
      <p>${text}</p>
      ${this.message ? html`<p class="detail">${this.message}</p>` : nothing}
      <div class="actions">
        ${this.kind !== 'forbidden' ? html`<button class="btn primary" @click=${() => this.fire('vs-retry')}>${icon('restart')}${t('common.retry')}</button>` : nothing}
        ${this.canLogout ? html`<button class="btn" @click=${() => this.fire('vs-logout')}>${icon('logout')}${t('shell.logout')}</button>` : nothing}
      </div>
    </div>`;
  }
}
