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
 * `<or-widgets-page>`: Widget Studio and Library Manager. The route (`''`, a widget id, or `libraries`) is the one
 * source of the shown view and widget. Two ways to connect it to the URL (docs/architecture.md, "Web app"):
 *
 * - event mode (stand-alone shell): the shell sets `route` and listens to `vs-route` events
 *   ({kind: 'widgets', route}) to update its URL;
 * - hash mode (`hashRouting`, Manager shell): the page itself pushes `#/widgets/...` history entries and follows
 *   the hash (back, forward, typed URLs), because the Manager keeps this element while only the sub path changes.
 *
 * Both views stay mounted while the other is shown, so unsaved editor content survives a switch.
 */
import { LitElement, css, html, type PropertyValues } from 'lit';
import type { ApiClient } from '../core/api.js';
import { apiFor, type Session } from '../core/session.js';
import { closesOpenWidget, parseHash, toHash } from '../shell/routes.js';
import { icon } from '../ui/icons.js';
import { t } from '../ui/i18n.js';
import { baseStyles } from '../ui/styles.js';
import { describeError } from '../core/api.js';
import { loadWidgetStudio } from '../lazy.js';
import { LibraryContext } from './library-context.js';
import type { VsLibraryManager } from './library-manager.js';
import type { VsWidgetStudio } from './widget-studio.js';

type View = 'studio' | 'libraries';

/** How often the hash is compared in hash mode (also catches `history.pushState` of the Manager's own router). */
const HASH_POLL_MS = 250;

export class OrWidgetsPage extends LitElement {
  static override properties = {
    session: { attribute: false },
    route: { type: String },
    hashRouting: { type: Boolean, attribute: 'hash-routing' },
    view: { state: true },
    widgetId: { state: true },
  };

  declare session: Session | undefined;
  declare route: string;
  declare hashRouting: boolean;
  declare view: View;
  declare widgetId: string;

  private api: ApiClient | undefined;
  private libraries: LibraryContext | undefined;
  private hashWatch: { stop(): void } | undefined;
  private lastHash = '';
  private following = false;

  static override styles = [baseStyles, css`
    :host { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--vs-bg); }
    .views { flex: none; padding: 0 8px; }
    .body { flex: 1 1 auto; min-height: 0; position: relative; }
    .body > * { position: absolute; inset: 0; }
  `];

  constructor() {
    super();
    this.route = '';
    this.hashRouting = false;
    this.view = 'studio';
    this.widgetId = '';
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (this.hashRouting) this.watchHash();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.hashWatch?.stop();
    this.hashWatch = undefined;
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('session') && this.session) {
      this.api = apiFor(this.session);
      this.libraries = new LibraryContext(this.api);
    }
    if (changed.has('hashRouting') && this.hashRouting && this.isConnected) this.watchHash();
    if (changed.has('route')) {
      if (this.route === 'libraries') {
        this.view = 'libraries';
      } else {
        this.view = 'studio';
        this.widgetId = this.route;
      }
    }
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (!changed.has('view') || changed.get('view') === undefined) return;
    if (this.view === 'libraries') {
      void this.libraryManager?.reload();
    } else {
      // Back from the Libraries view (tab, back button or URL): the list and the open widget follow the server.
      void this.studio?.resume(false);
    }
  }

  /** The Widget Studio chunk (`src/lazy.ts`), loaded when the page is first rendered. */
  private studioChunk: { state: 'loading' | 'failed'; message: string } | undefined;

  private get loaded(): boolean {
    return customElements.get('vs-widget-studio') !== undefined;
  }

  private get studio(): VsWidgetStudio | null {
    return this.loaded ? this.renderRoot.querySelector('vs-widget-studio') : null;
  }

  private get libraryManager(): VsLibraryManager | null {
    return this.loaded ? this.renderRoot.querySelector('vs-library-manager') : null;
  }

  private requireStudio(): void {
    if (this.loaded || this.studioChunk?.state === 'loading') return;
    this.studioChunk = { state: 'loading', message: '' };
    loadWidgetStudio().then(() => {
      this.studioChunk = undefined;
      this.requestUpdate();
    }, (e: unknown) => {
      this.studioChunk = { state: 'failed', message: describeError(e) };
      this.requestUpdate();
    });
  }

  /** True when the page may be left (asks about unsaved changes). Used by the shells before navigating. */
  confirmLeave(): Promise<boolean> {
    return this.studio?.confirmLeave() ?? Promise.resolve(true);
  }

  /** True when `route` may be shown: asks about unsaved changes only if it would close the open widget. */
  confirmRoute(route: string): Promise<boolean> {
    return closesOpenWidget(this.widgetId, route) ? this.confirmLeave() : Promise.resolve(true);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Routing

  /** Navigation inside the page (it has already asked about unsaved changes). */
  private navigate(route: string): void {
    this.route = route;
    if (this.hashRouting) {
      const hash = toHash({ kind: 'widgets', route });
      if (location.hash !== hash) history.pushState(history.state, '', hash);
      this.lastHash = location.hash;
    } else {
      this.dispatchEvent(new CustomEvent('vs-route', { detail: { kind: 'widgets', route }, bubbles: true, composed: true }));
    }
  }

  private watchHash(): void {
    if (this.hashWatch) return;
    this.lastHash = location.hash;
    const check = (): void => {
      if (location.hash === this.lastHash) return;
      this.lastHash = location.hash;
      void this.followHash();
    };
    const timer = setInterval(check, HASH_POLL_MS);
    window.addEventListener('hashchange', check);
    window.addEventListener('popstate', check);
    this.hashWatch = {
      stop: () => {
        clearInterval(timer);
        window.removeEventListener('hashchange', check);
        window.removeEventListener('popstate', check);
      },
    };
  }

  /** Back, forward, a typed URL or a link changed the hash (hash mode). */
  private async followHash(): Promise<void> {
    const next = parseHash(location.hash);
    // Another page of the Manager: the Manager replaces this element itself.
    if (next.kind !== 'widgets' || next.route === this.route || this.following) return;
    this.following = true;
    try {
      if (!(await this.confirmRoute(next.route))) {
        history.replaceState(history.state, '', toHash({ kind: 'widgets', route: this.route }));
        this.lastHash = location.hash;
        return;
      }
      this.route = next.route;
    } finally {
      this.following = false;
    }
    // The hash may have moved on while the question was open.
    if (location.hash !== this.lastHash) {
      this.lastHash = location.hash;
      void this.followHash();
    }
  }

  private setView(view: View): void {
    if (view === this.view) return;
    this.navigate(view === 'libraries' ? 'libraries' : this.widgetId);
  }

  private onTabKey(e: KeyboardEvent): void {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next: View = this.view === 'studio' ? 'libraries' : 'studio';
    this.setView(next);
    void this.updateComplete.then(() => (this.renderRoot.querySelector(`#view-${next}`) as HTMLElement | null)?.focus());
  }

  override render(): unknown {
    if (!this.session) return html`<p class="muted" style="padding:16px">${t('common.loading')}</p>`;
    if (!this.loaded) {
      this.requireStudio();
      const failed = this.studioChunk?.state === 'failed';
      return failed
        ? html`<div style="padding:16px"><div class="notice error" role="alert">${t('page.widgets.loadFailed', { message: this.studioChunk?.message ?? '' })}
          <button class="btn" @click=${() => { this.studioChunk = undefined; this.requestUpdate(); }}>${t('common.retry')}</button></div></div>`
        : html`<p class="muted" role="status" style="padding:16px">${t('common.loading')}</p>`;
    }
    return html`
      <div class="tabs views" role="tablist" aria-label=${t('page.widgets.views')} @keydown=${this.onTabKey}>
        <button role="tab" id="view-studio" aria-controls="panel-studio" aria-selected=${this.view === 'studio' ? 'true' : 'false'}
          tabindex=${this.view === 'studio' ? 0 : -1} @click=${() => this.setView('studio')}>${icon('widget')}${t('page.widgets.studio')}</button>
        <button role="tab" id="view-libraries" aria-controls="panel-libraries" aria-selected=${this.view === 'libraries' ? 'true' : 'false'}
          tabindex=${this.view === 'libraries' ? 0 : -1} @click=${() => this.setView('libraries')}>${icon('library')}${t('page.widgets.libraries')}</button>
      </div>
      <div class="body">
        <vs-widget-studio id="panel-studio" role="tabpanel" aria-labelledby="view-studio" ?hidden=${this.view !== 'studio'}
          .session=${this.session} .api=${this.api} .libraries=${this.libraries} .widgetId=${this.widgetId}
          @vs-route=${(e: CustomEvent<{ route: string }>) => {
            e.stopPropagation();
            this.navigate(e.detail.route);
          }}></vs-widget-studio>
        <vs-library-manager id="panel-libraries" role="tabpanel" aria-labelledby="view-libraries" ?hidden=${this.view !== 'libraries'}
          .session=${this.session} .api=${this.api} .libraries=${this.libraries}
          @vs-libraries-changed=${(e: Event) => {
            e.stopPropagation();
            // An upload or delete can republish built-ins: the (hidden) studio follows the server at once.
            void this.studio?.resume(true);
          }}></vs-library-manager>
      </div>
    `;
  }
}
