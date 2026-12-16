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
 * `<vs-menu-preview>`: the "Preview as" rendering of the menu editor (docs/navigation.md, "Menus"). It shows an effective menu
 * (the answer of `POST /menus/{id}/preview`) with the real `menu-nav` built-in, mounted through the widget host as
 * the runtime does, with a context whose `menus.effective` returns that answer and whose navigation only records
 * what would happen (the recorded calls are listed below the menu and announced).
 */
import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { describeError } from '../core/api.js';
import type { EffectiveMenu } from '../core/types.js';
import { WidgetHost } from '../core/widget-host.js';
import type { RuntimeBackend } from '../runtime/backend.js';
import { standInNavigation } from '../runtime/navigation.js';
import { t } from '../ui/i18n.js';
import { baseStyles } from '../ui/styles.js';

export class VsMenuPreview extends LitElement {
  static override properties = {
    menu: { attribute: false },
    backend: { attribute: false },
    realm: { type: String },
    locale: { type: String },
    orientation: { type: String, reflect: true },
    recorded: { state: true },
    failure: { state: true },
  };

  declare menu: EffectiveMenu | undefined;
  declare backend: RuntimeBackend | undefined;
  declare realm: string;
  declare locale: string;
  declare orientation: 'vertical' | 'horizontal';
  declare recorded: string[];
  declare failure: string;

  private host: WidgetHost | undefined;
  private mountSeq = 0;

  static override styles = [baseStyles, css`
    :host { display: grid; gap: 8px; min-width: 0; }
    .stage { border: 1px dashed var(--vs-border); border-radius: 4px; min-height: 120px; padding: 6px; background: var(--vs-bg); overflow: auto; }
    .stage .vs-widget-host { display: block; min-height: 100px; }
    :host([orientation=vertical]) .stage .vs-widget-host { max-width: 280px; }
    ol { margin: 0; padding-left: 20px; font-size: 12px; }
  `];

  constructor() {
    super();
    this.menu = undefined;
    this.backend = undefined;
    this.realm = '';
    this.locale = 'en';
    this.orientation = 'vertical';
    this.recorded = [];
    this.failure = '';
  }

  /** The mounted widget (tests). */
  get widgetHost(): WidgetHost | undefined {
    return this.host;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.mountSeq++;
    this.host?.destroy();
    this.host = undefined;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (this.hasUpdated && this.menu && !this.host) void this.mountMenu();
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has('menu') || changed.has('backend')) void this.mountMenu();
    else if (changed.has('orientation')) this.host?.setProps({ Orientation: this.orientation });
  }

  private async mountMenu(): Promise<void> {
    const seq = ++this.mountSeq;
    this.host?.destroy();
    this.host = undefined;
    if (this.recorded.length) this.recorded = [];
    if (this.failure) this.failure = '';
    const menu = this.menu;
    const stage = this.renderRoot.querySelector('.stage') as HTMLElement | null;
    if (!menu || !this.backend || !stage) return;
    try {
      const loaded = await this.backend.loadWidget('menu-nav');
      if (seq !== this.mountSeq || !this.isConnected) return;
      const record = (what: string): void => { this.recorded = [...this.recorded, what].slice(-5); };
      const host = new WidgetHost({
        parent: stage,
        module: loaded.module,
        manifest: loaded.manifest,
        css: loaded.css,
        getStyle: (name) => loaded.getStyle(name),
        props: { Menu: menu.name, Orientation: this.orientation, ShowIcons: true },
        mode: 'preview',
        realm: this.realm,
        locale: this.locale,
        services: {
          navigation: standInNavigation(record),
          menus: { effective: () => Promise.resolve(menu) },
        },
        onError: (_phase, e) => { this.failure = describeError(e); },
      });
      this.host = host;
      await host.mount();
    } catch (e) {
      if (seq === this.mountSeq) this.failure = t('menus.preview.widgetFailed', { message: describeError(e) });
    }
  }

  override render(): unknown {
    return html`
      <div class="stage" aria-label=${t('menus.preview.stage')} role="region"></div>
      ${this.failure ? html`<div class="notice error" role="alert">${this.failure}</div>` : nothing}
      <div>
        <div class="hint">${t('menus.preview.recordedHint')}</div>
        <ol aria-live="polite" aria-label=${t('menus.preview.recorded')}>${this.recorded.map((r) => html`<li class="mono">${r}</li>`)}</ol>
      </div>`;
  }
}
