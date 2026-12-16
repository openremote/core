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
 * Stand-alone shell at `/view-studio/` (docs/architecture.md, "Manager integration", layer 1): header with product name, realm and
 * user menu, the tabs Views and Widgets, and hash routes `#/views`, `#/views/<name>/edit`, `#/widgets`,
 * `#/widgets/<id>`, `#/widgets/libraries`. `#/run/<name>?...` is the run page: nothing but the view host
 * (`<or-view-host>`: the view and its layout), full screen, no header; `debug=1` adds the diagnostics panel
 * (docs/architecture.md, "Runtime model", docs/navigation.md, "The view host").
 *
 * The page signs in to the realm of `?realm=` (default `master`). `?targetRealm=<realm>` makes it work on that
 * realm instead (a super user's Run link from the Manager); the server must confirm it (`openTargetRealm`), else the
 * page says why ("cannot be opened here") and shows nothing of any realm.
 */
import { LitElement, css, html, nothing } from 'lit';
import { appBase } from '../app-base.js';
import { createSession, statusFor, type OrViewsPage, type OrWidgetsPage, type Session } from '../view-studio.js';
import { openTargetRealm, resolveTargetRealm, SessionError, signInRealmOf, TargetRealmError } from '../core/session.js';
import { icon } from '../ui/icons.js';
import { t } from '../ui/i18n.js';
import { baseStyles } from '../ui/styles.js';
import type { StatusKind } from '../ui/status-page.js';
import '../runtime/view-host.js';
import { parseHash, parseRunHash, toHash, type PageKind, type Route } from './routes.js';

export { parseHash, toHash, type PageKind, type Route };

export class VsStandaloneApp extends LitElement {
  static override properties = {
    session: { state: true },
    status: { state: true },
    current: { state: true },
    visited: { state: true },
    menuOpen: { state: true },
    run: { state: true },
  };

  declare session: Session | undefined;
  declare status: { kind: StatusKind; message: string; error?: unknown; realm?: string; signedIn?: string } | undefined;
  declare current: Route;
  declare visited: Set<PageKind>;
  declare menuOpen: boolean;
  /** The full screen run route, when the hash is `#/run/<name>`. */
  declare run: ReturnType<typeof parseRunHash>;

  private readonly onHashChange = (): void => void this.followHash();
  /** The run page's title has been set from the page the host shows. */
  private titled = false;

  static override styles = [baseStyles, css`
    :host { display: flex; flex-direction: column; height: 100vh; background: var(--vs-bg); }
    header { display: flex; align-items: stretch; gap: 16px; padding: 0 16px; height: 52px; background: var(--vs-surface); border-bottom: 1px solid var(--vs-border); flex: none; }
    .brand { display: flex; align-items: center; gap: 8px; font-size: 17px; font-weight: 500; white-space: nowrap; }
    .brand svg { width: 24px; height: 24px; fill: var(--vs-primary); }
    nav { display: flex; align-items: stretch; }
    nav a { display: inline-flex; align-items: center; gap: 6px; padding: 0 14px; color: var(--vs-muted); text-decoration: none; font-weight: 500; border-bottom: 3px solid transparent; }
    nav a[aria-current=page] { color: var(--vs-text); border-bottom-color: var(--vs-primary); }
    nav a:hover { color: var(--vs-text); }
    nav a:focus-visible { outline: 2px solid var(--vs-primary); outline-offset: -2px; }
    .spacer { flex: 1; }
    .realm { align-self: center; }
    .user { position: relative; align-self: center; }
    .menu { position: absolute; right: 0; top: calc(100% + 4px); background: var(--vs-surface); border: 1px solid var(--vs-border); border-radius: 4px; box-shadow: 0 6px 18px rgba(0,0,0,.18); min-width: 200px; padding: 6px; z-index: 10; display: grid; gap: 4px; }
    .menu .who { padding: 6px 8px; font-size: 12px; color: var(--vs-muted); }
    main { flex: 1 1 auto; min-height: 0; position: relative; }
    main > * { position: absolute; inset: 0; }
    .fullscreen { position: fixed; inset: 0; }
  `];

  constructor() {
    super();
    this.session = undefined;
    this.status = { kind: 'loading', message: '' };
    this.run = parseRunHash(location.hash);
    this.current = this.run ? { kind: 'views', route: '' } : parseHash(location.hash);
    this.visited = new Set(this.run ? [] : [this.current.kind]);
    this.menuOpen = false;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener('hashchange', this.onHashChange);
    void this.start();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener('hashchange', this.onHashChange);
  }

  private async start(): Promise<void> {
    this.status = { kind: 'loading', message: '' };
    try {
      const signedIn = await createSession({ mode: 'standalone', appBaseUrl: appBase() });
      const target = resolveTargetRealm(location.search);
      this.session = target !== undefined && target !== signedIn.realm ? await openTargetRealm(signedIn, target) : signedIn;
      this.status = undefined;
      // The login redirect may have restored a different hash.
      this.run = parseRunHash(location.hash);
      this.current = this.run ? { kind: 'views', route: '' } : parseHash(location.hash);
      if (!this.run) this.visited = new Set([...this.visited, this.current.kind]);
      if (!location.hash) history.replaceState(history.state, '', toHash(this.current));
    } catch (e) {
      // The server refused the target realm for this sign-in (403), or does not know target realms.
      this.status = e instanceof TargetRealmError
        ? { kind: 'realm', message: '', error: e, realm: e.realm, signedIn: e.signInRealm }
        : { ...statusFor(e), error: e };
    }
  }

  private page(kind: PageKind): OrWidgetsPage | OrViewsPage | null {
    return this.renderRoot.querySelector(kind === 'widgets' ? 'or-widgets-page' : 'or-views-page');
  }

  /** Back / forward or a typed URL: ask the current page before leaving it. */
  private async followHash(): Promise<void> {
    const run = parseRunHash(location.hash);
    if (run) {
      // Entering the run page unmounts the studio pages (an open builder has asked about its changes itself).
      if (!this.run) { this.titled = false; this.visited = new Set(); }
      if (JSON.stringify(run) !== JSON.stringify(this.run)) this.run = run;
      return;
    }
    const next = parseHash(location.hash);
    if (this.run) {
      // Leaving the run page: no studio page is mounted while it shows, so there is nothing to ask, and the route is
      // shown even when it equals the one remembered from before the run page.
      this.run = undefined;
      this.titled = false;
      this.current = next;
      this.visited = new Set([...this.visited, next.kind]);
      return;
    }
    const prev = this.current;
    if (next.kind === prev.kind && next.route === prev.route) return;
    // Switching tabs keeps both pages mounted (hidden); only closing the open widget, the view open in the builder or
    // the menu open in the menu editor asks.
    const widgets = this.page('widgets') as OrWidgetsPage | null;
    const views = this.page('views') as OrViewsPage | null;
    if ((next.kind === 'widgets' && widgets && !(await widgets.confirmRoute(next.route)))
      || (next.kind === 'views' && views && !(await views.confirmRoute(next.route)))) {
      history.replaceState(history.state, '', toHash(prev));
      return;
    }
    this.current = next;
    this.visited = new Set([...this.visited, next.kind]);
  }

  /**
   * Navigation requested by a page (it has already asked about unsaved changes). `replace`: no new history entry
   * (an old link with a view id replaced by the name form).
   */
  private onPageRoute(e: CustomEvent<{ kind: PageKind; route: string; replace?: boolean }>): void {
    const next = { kind: e.detail.kind, route: e.detail.route };
    this.current = next;
    if (location.hash === toHash(next)) return;
    if (e.detail.replace) history.replaceState(history.state, '', toHash(next));
    else history.pushState(history.state, '', toHash(next));
  }

  private async goTo(kind: PageKind, e: Event): Promise<void> {
    e.preventDefault();
    if (kind === this.current.kind) return;
    // Switching tabs keeps the widgets page mounted (hidden), so nothing is lost; no question needed.
    const route = this.page(kind)?.route ?? '';
    const next = { kind, route };
    this.current = next;
    this.visited = new Set([...this.visited, kind]);
    history.pushState(history.state, '', toHash(next));
  }

  private renderMain(): unknown {
    const s = this.session;
    if (this.status || !s) {
      const err = this.status?.error;
      return html`<vs-status-page kind=${this.status?.kind ?? 'loading'} message=${this.status?.message ?? ''}
        realm=${this.status?.realm ?? (err instanceof SessionError ? err.realm : '')} .signedInRealm=${this.status?.signedIn ?? ''}
        ?can-logout=${err instanceof SessionError}
        @vs-retry=${() => location.reload()} @vs-logout=${() => { if (err instanceof SessionError) err.logout(); }}></vs-status-page>`;
    }
    const kind = this.current.kind;
    return html`
      ${this.visited.has('views') ? html`<or-views-page ?hidden=${kind !== 'views'} .session=${s}
        .route=${kind === 'views' ? this.current.route : (this.page('views')?.route ?? '')}
        @vs-route=${this.onPageRoute}></or-views-page>` : nothing}
      ${this.visited.has('widgets') ? html`<or-widgets-page ?hidden=${kind !== 'widgets'} .session=${s}
        .route=${kind === 'widgets' ? this.current.route : (this.page('widgets')?.route ?? '')}
        @vs-route=${this.onPageRoute}></or-widgets-page>` : nothing}`;
  }

  override render(): unknown {
    const s = this.session;
    if (this.run && this.status?.kind === 'realm') {
      // A run link for a realm this sign-in cannot open: the page says so, full screen, instead of a broken view.
      return html`<main class="fullscreen">${this.renderMain()}</main>`;
    }
    if (this.run && s && !this.status) {
      // The host follows the location itself (Back, Forward, NAVIGATE); the title follows the page it shows.
      if (!this.titled) document.title = `${this.run.view} · ${t('shell.product')}`;
      return html`<or-view-host class="fullscreen" .session=${s} ?debug=${this.run.debug}
        @vs-location=${(e: CustomEvent<{ page?: { displayName?: string; name?: string } }>) => {
          const title = e.detail.page?.displayName || e.detail.page?.name;
          if (title) { this.titled = true; document.title = `${title} · ${t('shell.product')}`; }
        }}></or-view-host>`;
    }
    document.title = `${t('shell.product')} · ${this.current.kind === 'widgets' ? t('shell.widgets') : t('shell.views')}`;
    return html`
      <header>
        <div class="brand">${icon('widget')}<span>${t('shell.product')}</span></div>
        ${s ? html`<nav aria-label=${t('shell.nav')}>
          <a href="#/views" aria-current=${this.current.kind === 'views' ? 'page' : 'false'} @click=${(e: Event) => void this.goTo('views', e)}>${icon('view')}${t('shell.views')}</a>
          <a href="#/widgets" aria-current=${this.current.kind === 'widgets' ? 'page' : 'false'} @click=${(e: Event) => void this.goTo('widgets', e)}>${icon('widget')}${t('shell.widgets')}</a>
        </nav>` : nothing}
        <span class="spacer"></span>
        ${s ? html`<span class="chip realm" title=${t('shell.realm')}>${t('shell.realm')}: ${s.realm}</span>
          <div class="user" @keydown=${(e: KeyboardEvent) => { if (e.key === 'Escape') this.menuOpen = false; }}
            @focusout=${(e: FocusEvent) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) this.menuOpen = false; }}>
            <button class="btn" aria-haspopup="true" aria-expanded=${this.menuOpen ? 'true' : 'false'} @click=${() => { this.menuOpen = !this.menuOpen; }}>
              ${icon('account')}${s.username || t('shell.user')}</button>
            ${this.menuOpen ? html`<div class="menu" role="menu">
              <div class="who">${t('shell.signedInAs', { user: s.username, realm: signInRealmOf(s) })}</div>
              <button class="btn" role="menuitem" @click=${() => s.logout()}>${icon('logout')}${t('shell.logout')}</button>
            </div>` : nothing}
          </div>` : nothing}
      </header>
      <main>${this.renderMain()}</main>
    `;
  }
}

if (!customElements.get('vs-standalone-app')) customElements.define('vs-standalone-app', VsStandaloneApp);
