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
 * `<or-views-page>` (docs/views.md, "The View Builder", docs/presentation.md): the tabs Views, Menus, Localization, Themes and States.
 * - Views: the view list (display name, name, type, layout of a page, status, version, updated) with search, a type
 *   filter, New, Clone, Delete, Open in builder and Run, and the builder route `#/views/<name>/edit`
 *   (`<or-view-builder>`). Users without `write:admin` see only published views and only "Run".
 * - Menus (`#/views/menus`): the menus list (`<or-menus-list>`, main chunk), and the menu editor route
 *   `#/views/menus/<name>` (`<or-menu-editor>`, a lazy chunk of its own, see `src/lazy.ts`). An old link with the
 *   menu's id is resolved and replaced by the name form; `new` is reserved.
 * Opening a menu (from the list, or "Edit menu" in the builder) is the composed `vs-open-menu` event (`{menu}`): the
 * page asks the open editor about unsaved changes first, then shows the menu editor's route.
 * - Localization (`#/views/localization`): the localization editor under the tabs (`<or-localization-editor>`, a lazy
 *   chunk). Themes (`#/views/themes`, `#/views/themes/<name>`) and States (`#/views/states`, `#/views/states/<name>`):
 *   the lists (`<or-themes-list>`, `<or-states-list>`, main chunk) and the editors (`<or-theme-editor>`,
 *   `<or-state-editor>`, lazy chunks). Opening one is `vs-open-theme` (`{theme}`) / `vs-open-state` (`{state}`). The
 *   editors are read-only without W; their unsaved changes are guarded and parked like the menu editor's.
 *
 * Run never shows inside the page or the Manager: it opens the stand-alone page `#/run/<name>` in a named tab
 * (`run-window.ts`). The run routes `#/views/<name>/run` and `#/views/run/<name>` (old links) send the browser on to
 * that page, replacing the history entry. Addresses use the view's name; an old link with the id (UUID) is resolved
 * and replaced by the name form without a new history entry. `menus`, `run` and `new` are reserved names.
 *
 * Routing works like the widgets page:
 * - event mode (stand-alone shell): the shell sets `route` and listens to `vs-route` events; before it follows a
 *   hash change it asks `confirmRoute(route)`;
 * - hash mode (`hashRouting`, Manager shell): the page pushes `#/views/...` itself and follows the hash, asking the
 *   builder about unsaved changes before it closes it.
 * The query part (view parameters, `debug=1`) is always followed by the page itself.
 */
import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { ApiError, describeError, inUseOf, type ErrorDetail, type InUse, type MenusApi, type PackagingApi, type PresentationApi, type ViewsApi } from '../core/api.js';
import { apiFor, type Session } from '../core/session.js';
import type { ExportRoot, ViewSummary, ViewType } from '../core/types.js';
import type { OrViewBuilder } from '../builder/view-builder.js';
import type { OrMenuEditor } from '../menus/menu-editor.js';
import { menuParkKey, parkedBuilder, presentationParkKey } from '../builder/parking.js';
import type { GuardedEditor } from '../builder/unsaved-guard.js';
import { runtimeBackendFor, type RuntimeBackend } from '../runtime/backend.js';
import { loadBuilder, loadLocalizationEditor, loadMenuEditor, loadPackaging, loadStateEditor, loadThemeEditor } from '../lazy.js';
import {
  editHash, hashQuery, isDebug, isReservedViewName, isViewId, menuEditHash, menusHash, parseHash, parseRunHash, parseViewsRoute,
  runParameters, statesHash, themesHash, toHash, type ViewsRoute,
} from '../shell/routes.js';
import './menus-list.js';
import './presentation-lists.js';
import { openRunWindow, runRealms, runWindowName, standaloneRunUrl } from '../shell/run-window.js';
import { dialogKeyAction } from '../ui/a11y.js';
import { DisplayTexts, hasToken } from '../ui/display-texts.js';
import { icon } from '../ui/icons.js';
import { renderInUse, renderInUseFooter } from '../ui/in-use.js';
import { t } from '../ui/i18n.js';
import { baseStyles } from '../ui/styles.js';

/** How often the hash is compared in hash mode (also catches `history.pushState` of the Manager's own router). */
const HASH_POLL_MS = 250;
const VIEW_NAME_PATTERN = /^[a-z][a-z0-9-]{2,62}$/;
const VIEW_TYPES: readonly ViewType[] = ['PAGE', 'LAYOUT', 'DIALOG'];

/** The tabs of the page, in order. */
export type ViewsTab = 'views' | 'menus' | 'localization' | 'themes' | 'states';
const TABS: readonly ViewsTab[] = ['views', 'menus', 'localization', 'themes', 'states'];
const TAB_ROUTE: Record<ViewsTab, string> = { views: '', menus: 'menus', localization: 'localization', themes: 'themes', states: 'states' };

/** The tab a route belongs to. */
export function tabOf(route: ViewsRoute): ViewsTab {
  return route.action === 'menus' || route.action === 'localization' || route.action === 'themes' || route.action === 'states' ? route.action : 'views';
}

/** A presentation editor open on a route: its tag, parking key and how it is told what to edit. */
interface PresentationEditorRoute {
  tag: 'or-localization-editor' | 'or-theme-editor' | 'or-state-editor';
  key: string;
  /** The property naming the edited object (`theme`, `state`), none for the localization editor. */
  prop?: 'theme' | 'state';
  name?: string;
  list: string;
  load: () => Promise<void>;
}

function presentationEditorOf(r: ViewsRoute): PresentationEditorRoute | undefined {
  if (r.action === 'localization') return { tag: 'or-localization-editor', key: presentationParkKey('localization'), list: 'localization', load: loadLocalizationEditor };
  if (r.action === 'themes' && r.theme) {
    return { tag: 'or-theme-editor', key: presentationParkKey('theme', r.theme), prop: 'theme', name: r.theme, list: 'themes', load: loadThemeEditor };
  }
  if (r.action === 'states' && r.state) {
    return { tag: 'or-state-editor', key: presentationParkKey('state', r.state), prop: 'state', name: r.state, list: 'states', load: loadStateEditor };
  }
  return undefined;
}

/** A presentation editor element as the page needs it. */
type PresentationEditorElement = GuardedEditor & { session?: Session; api?: PresentationApi; backend?: RuntimeBackend; theme?: string; state?: string };

export { editHash, menuEditHash };

/**
 * The start of a new layout (docs/navigation.md, "`view-slot`"): a column with a header row (a Label bound to `Location.title`), and
 * a row with a menu (`menu-nav`) and the view slot. Widgets the realm does not have are reported by the builder. It
 * is sent as it is (`POST /views`), so it has the full shape the server checks (`Area` and `Widgets` on every node).
 * The title grows (`FlexGrow: 1`): in the header row it spans the layout's width; without it the fill rule of a
 * layout gives a row child its content width, so the header bar looked as wide as the title text.
 */
export function layoutTemplate(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    UI: {
      Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View', Direction: 'column', Gap: 0 },
      Widgets: [
        {
          Properties: { Id: 'header', Type: 'flex-container', Area: 'UI', DisplayLabel: 'Header', Direction: 'row', Gap: 8, Padding: 12 },
          Widgets: [{ Properties: { Id: 'title', Type: 'value-display', Area: 'UI', DisplayLabel: 'Page title', Label: '', FlexGrow: 1 }, Widgets: [] }],
        },
        {
          Properties: { Id: 'body', Type: 'flex-container', Area: 'UI', DisplayLabel: 'Body', Direction: 'row', Gap: 0, FlexGrow: 1 },
          Widgets: [
            { Properties: { Id: 'menu', Type: 'menu-nav', Area: 'UI', DisplayLabel: 'Menu', Width: '220px' }, Widgets: [] },
            { Properties: { Id: 'slot', Type: 'view-slot', Area: 'UI', DisplayLabel: 'View slot', FlexGrow: 1 }, Widgets: [] },
          ],
        },
      ],
    },
    Data: {},
    DataBindings: [{ Id: 'b-title', SourceArea: 'Location', SourceId: 'Location', SourceProperty: 'title', SourceBaseType: 'STRING',
      TargetArea: 'UI', TargetId: 'title', TargetProperty: 'Value', TargetBaseType: 'ANY' }],
    Events: [],
  };
}

/** The type filter of the views list. */
export type TypeFilter = 'ALL' | ViewType;
const TYPE_FILTERS: ReadonlyArray<[TypeFilter, 'views.filter.all' | 'views.filter.pages' | 'views.filter.layouts' | 'views.filter.dialogs']> = [
  ['ALL', 'views.filter.all'], ['PAGE', 'views.filter.pages'], ['LAYOUT', 'views.filter.layouts'], ['DIALOG', 'views.filter.dialogs'],
];

type PageDialog =
  | { kind: 'new'; name: string; displayName: string; viewType: ViewType; error: string; busy: boolean }
  | { kind: 'clone'; source: ViewSummary; name: string; displayName: string; error: string; busy: boolean }
  | { kind: 'delete'; view: ViewSummary; error: string; details: ErrorDetail[]; busy: boolean; inUse?: InUse; confirming?: boolean }
  | { kind: 'usage'; view: ViewSummary };

/** The export or import dialog of the packaging chunk (docs/packaging.md), open over any list of the page. */
type PackagingDialog = { kind: 'export'; roots: ExportRoot[] } | { kind: 'import' };

export class OrViewsPage extends LitElement {
  static override properties = {
    session: { attribute: false },
    api: { attribute: false },
    menusApi: { attribute: false },
    presentationApi: { attribute: false },
    backend: { attribute: false },
    route: { type: String },
    typeFilter: { state: true },
    hashRouting: { type: Boolean, attribute: 'hash-routing' },
    items: { state: true },
    query: { state: true },
    state: { state: true },
    runQuery: { state: true },
    dialog: { state: true },
    notice: { state: true },
    packagingApi: { attribute: false },
    packaging: { state: true },
    packagingChunk: { state: true },
  };

  declare session: Session | undefined;
  /** API client (default: from the session); tests pass a fake. */
  declare api: ViewsApi | undefined;
  /** API client of the menus list and the menu editor (default: from the session); tests pass a fake. */
  declare menusApi: MenusApi | undefined;
  /** API client of the localization, theme and state lists and editors (default: from the session); tests pass a fake. */
  declare presentationApi: PresentationApi | undefined;
  /** The type filter of the views list. */
  declare typeFilter: TypeFilter;
  /** Runtime backend of the builder canvas (default: the page wide backend of the session); tests pass a fake. */
  declare backend: RuntimeBackend | undefined;
  declare route: string;
  declare hashRouting: boolean;
  declare items: ViewSummary[];
  declare query: string;
  declare state: { loading: boolean; error: string };
  declare runQuery: Record<string, string>;
  declare dialog: PageDialog | undefined;
  declare notice: string;
  /** API client of the export and import dialogs and "Where used" (default: `api` when it has them, else from the session). */
  declare packagingApi: PackagingApi | undefined;
  declare packaging: PackagingDialog | undefined;
  /** The packaging chunk (`loadPackaging`): idle until first used. */
  declare packagingChunk: { state: 'idle' | 'loading' | 'ready' | 'failed'; message: string };
  /** Leaves the page for the stand-alone run page (replacing the history entry); tests replace it. */
  redirect: (url: string) => void = (url) => location.replace(url);
  /** Opens the run tab of a view; tests replace it. */
  openRun: (name: string, debug: boolean) => void = (name, debug) => {
    openRunWindow(name, { debug, ...runRealms(this.session) });
  };
  /** Display names with `[[key]]` tokens as labels (read once per page, only when a name has a token). */
  private readonly texts = new DisplayTexts(() => this.backend ?? (this.session ? runtimeBackendFor(this.session) : undefined), () => this.requestUpdate());
  /** A view's display name as a label (its tokens resolved); the dialogs' fields keep the raw text. */
  private label(v: ViewSummary): string {
    return this.texts.resolve(v.displayName);
  }
  /** Names of layout views by id (the Layout column; kept across searches). */
  private layoutNames = new Map<string, string>();
  /** An id route being resolved to the name form: the id and what came of it. */
  private resolving: { id: string; error: string } | undefined;

  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  private requestSeq = 0;
  private hashWatch: (() => void) | undefined;
  private lastHash = '';
  private following = false;

  static override styles = [baseStyles, css`
    /* A long account name (a service account) is cut, the full name is its title: it cannot push the actions. */
    .hint.by { max-width: 18ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    :host { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--vs-bg); }
    .toolbar { display: flex; gap: 8px; align-items: center; padding: 6px 12px; background: var(--vs-surface); border-bottom: 1px solid var(--vs-border); min-height: 46px; flex-wrap: wrap; }
    .toolbar h2 { font-size: 16px; font-weight: 500; margin: 0; }
    .toolbar .spacer { flex: 1; }
    .toolbar input { width: min(320px, 40vw); }
    .content { flex: 1 1 auto; overflow: auto; padding: 12px; display: grid; gap: 12px; align-content: start; }
    .card { background: var(--vs-surface); border: 1px solid var(--vs-border); border-radius: 4px; }
    .empty { padding: 14px 12px; color: var(--vs-muted); display: grid; gap: 8px; justify-items: start; }
    or-view-builder, or-menu-editor, or-menus-list, or-localization-editor, or-theme-editor, or-state-editor, or-themes-list,
      or-states-list { flex: 1 1 auto; min-height: 0; }
    .tabs.views-tabs { flex: none; padding: 0 8px; }
    .tabpanel { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
    .filter { display: inline-flex; gap: 6px; align-items: center; font-size: 13px; }
    .actions { display: flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
    td.name a { color: inherit; font-weight: 500; }
  `];

  constructor() {
    super();
    this.route = '';
    this.hashRouting = false;
    this.items = [];
    this.query = '';
    this.state = { loading: false, error: '' };
    this.runQuery = hashQuery(typeof location === 'undefined' ? '' : location.hash);
    this.dialog = undefined;
    this.notice = '';
    this.typeFilter = 'ALL';
    this.packagingChunk = { state: 'idle', message: '' };
    // "Export…" of a menu row (`<or-menus-list>`): the page owns the dialog.
    this.addEventListener('vs-export-request', (e) => {
      const roots = (e as CustomEvent<{ roots?: ExportRoot[] }>).detail?.roots;
      if (!Array.isArray(roots) || !this.canWrite) return;
      e.preventDefault();
      this.openExport(roots);
    });
    this.addEventListener('vs-open-menu', (e) => {
      const menu = (e as CustomEvent<{ menu?: unknown }>).detail?.menu;
      if (typeof menu !== 'string' || !menu) return;
      e.preventDefault();
      void this.openMenu(menu);
    });
    this.addEventListener('vs-open-theme', (e) => {
      const theme = (e as CustomEvent<{ theme?: unknown }>).detail?.theme;
      if (typeof theme !== 'string' || !theme) return;
      e.preventDefault();
      void this.openRoute(`themes/${theme}`);
    });
    this.addEventListener('vs-open-state', (e) => {
      const state = (e as CustomEvent<{ state?: unknown }>).detail?.state;
      if (typeof state !== 'string' || !state) return;
      e.preventDefault();
      void this.openRoute(`states/${state}`);
    });
  }

  private get client(): ViewsApi | undefined {
    return this.api ?? (this.session ? apiFor(this.session) : undefined);
  }

  get canWrite(): boolean {
    return this.session?.can.writeViews === true;
  }

  /** The client of the packaging dialogs: `packagingApi`, else `api` when it has the calls, else from the session. */
  private get packagingClient(): PackagingApi | undefined {
    if (this.packagingApi) return this.packagingApi;
    const api = this.api as Partial<PackagingApi> | undefined;
    if (api && typeof api.exportPlan === 'function' && typeof api.usage === 'function') return api as PackagingApi;
    return this.session ? apiFor(this.session) : undefined;
  }

  /** Loads the packaging chunk once (the dialogs and "Where used"); a failure is shown and may be retried. */
  private requirePackaging(): void {
    if (this.packagingChunk.state === 'loading' || this.packagingChunk.state === 'ready') return;
    this.packagingChunk = { state: 'loading', message: '' };
    loadPackaging().then(() => {
      this.packagingChunk = { state: 'ready', message: '' };
    }, (e: unknown) => {
      this.packagingChunk = { state: 'failed', message: describeError(e) };
    });
  }

  /** Opens the export dialog with these roots chosen (none from the toolbar). */
  openExport(roots: ExportRoot[] = []): void {
    if (!this.canWrite) return;
    this.packaging = { kind: 'export', roots };
    this.requirePackaging();
  }

  openImport(): void {
    if (!this.canWrite) return;
    this.packaging = { kind: 'import' };
    this.requirePackaging();
  }

  /** "Where used" of a view row. */
  openUsage(view: ViewSummary): void {
    this.dialog = { kind: 'usage', view };
    this.requirePackaging();
  }

  private closePackaging(): void {
    this.packaging = undefined;
  }

  private renderPackaging(): unknown {
    const p = this.packaging;
    if (!p) return nothing;
    const chunk = this.packagingChunk;
    if (chunk.state === 'failed') {
      return html`<div class="notices"><div class="notice error" role="alert" data-packaging-error>${t('pk.loadFailed', { message: chunk.message })}
        <button class="btn small" @click=${() => { this.packagingChunk = { state: 'idle', message: '' }; this.requirePackaging(); }}>${t('common.retry')}</button>
        <button class="btn small" @click=${() => this.closePackaging()}>${t('common.cancel')}</button></div></div>`;
    }
    if (chunk.state !== 'ready') return html`<span class="sr-only" role="status">${t('pk.loading')}</span>`;
    const label = (text: string): string => this.texts.resolve(text);
    return p.kind === 'export'
      ? html`<vs-export-dialog .api=${this.packagingClient} .realm=${this.session?.realm ?? ''} .roots=${p.roots} .label=${label}
          @vs-dialog-closed=${() => this.closePackaging()}></vs-export-dialog>`
      : html`<vs-import-dialog .api=${this.packagingClient} .realm=${this.session?.realm ?? ''} @vs-imported=${() => void this.load()}
          @vs-dialog-closed=${() => this.closePackaging()}></vs-import-dialog>`;
  }

  /** The builder chunk: loaded on the first edit route (`src/lazy.ts`); `failed` holds the message of a failed load. */
  private builderChunk: { state: 'loading' | 'failed'; message: string } | undefined;

  /** The builder of the edit route, when open (and its chunk loaded). */
  get builder(): OrViewBuilder | null {
    const el = this.renderRoot.querySelector('or-view-builder');
    return el && customElements.get('or-view-builder') ? el as OrViewBuilder : null;
  }

  private requireBuilder(): void {
    if (customElements.get('or-view-builder') || this.builderChunk?.state === 'loading') return;
    this.builderChunk = { state: 'loading', message: '' };
    loadBuilder().then(() => {
      this.builderChunk = undefined;
      this.requestUpdate();
    }, (e: unknown) => {
      this.builderChunk = { state: 'failed', message: describeError(e) };
      this.requestUpdate();
    });
  }

  private get menusClient(): MenusApi | undefined {
    return this.menusApi ?? (this.session ? apiFor(this.session) : undefined);
  }

  /** The menu editor chunk, like the builder's. */
  private menuEditorChunk: { state: 'loading' | 'failed'; message: string } | undefined;

  /** The menu editor of the menu route, when open (and its chunk loaded). */
  get menuEditor(): OrMenuEditor | null {
    const el = this.renderRoot.querySelector('or-menu-editor');
    return el && customElements.get('or-menu-editor') ? el as OrMenuEditor : null;
  }

  private requireMenuEditor(): void {
    if (customElements.get('or-menu-editor') || this.menuEditorChunk?.state === 'loading') return;
    this.menuEditorChunk = { state: 'loading', message: '' };
    loadMenuEditor().then(() => {
      this.menuEditorChunk = undefined;
      this.requestUpdate();
    }, (e: unknown) => {
      this.menuEditorChunk = { state: 'failed', message: describeError(e) };
      this.requestUpdate();
    });
  }

  /** The localization, theme or state editor of the route, when open (and its chunk loaded). */
  get presentationEditor(): PresentationEditorElement | null {
    const el = this.renderRoot.querySelector('or-localization-editor, or-theme-editor, or-state-editor');
    return el && customElements.get(el.localName) ? el as unknown as PresentationEditorElement : null;
  }

  /** True when the page may be left (asks about unsaved changes in the open editor). Used by the shells. */
  confirmLeave(): Promise<boolean> {
    return this.builder?.confirmLeave() ?? this.menuEditor?.confirmLeave() ?? this.presentationEditor?.confirmLeave() ?? Promise.resolve(true);
  }

  /** True when `route` may be shown: asks only if it would close the view or the menu that is open in an editor. */
  confirmRoute(route: string): Promise<boolean> {
    const now = parseViewsRoute(this.route);
    const next = parseViewsRoute(route);
    const closesView = now.action === 'edit' && !(next.action === 'edit' && next.view === now.view);
    const closesMenu = now.action === 'menus' && !!now.menu && !(next.action === 'menus' && next.menu === now.menu);
    const open = presentationEditorOf(now);
    const closesPresentation = !!open && presentationEditorOf(next)?.key !== open.key;
    return closesView || closesMenu || closesPresentation ? this.confirmLeave() : Promise.resolve(true);
  }

  /** Shows a route of the page, asking the open editor first. */
  async openRoute(route: string): Promise<void> {
    if (route === this.route) return;
    if (await this.confirmRoute(route)) this.navigate(route);
  }

  /** Opens a menu in the menu editor (list, "Edit menu" in the builder), asking the open editor first. */
  async openMenu(menu: string): Promise<void> {
    const route = `menus/${menu}`;
    if (route === this.route) return;
    if (await this.confirmRoute(route)) this.navigate(route);
  }

  /** A tab of the page (`#/views`, `#/views/menus`, `#/views/localization`, ...), asking an open editor first. */
  async showTab(tab: ViewsTab): Promise<void> {
    await this.openRoute(TAB_ROUTE[tab]);
  }

  /** The tabs' keys (the widgets page's pattern): arrow keys move between them, Home / End to the first / last. */
  private onTabKey(e: KeyboardEvent): void {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const at = TABS.indexOf(tabOf(parseViewsRoute(this.route)));
    const n = TABS.length;
    const next = TABS[e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (at + (e.key === 'ArrowRight' ? 1 : -1) + n) % n] as ViewsTab;
    void this.showTab(next).then(() => this.updateComplete).then(() => {
      (this.renderRoot.querySelector(`#tab-${next}`) as HTMLElement | null)?.focus();
    });
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.watchHash();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
    this.hashWatch?.();
    this.hashWatch = undefined;
  }

  protected override updated(changed: PropertyValues<this>): void {
    const route = parseViewsRoute(this.route);
    const list = route.action === 'list';
    if ((changed.has('route') || changed.has('session') || changed.has('api')) && this.session) {
      if (route.action === 'run') void this.followRunRoute(route.view);
      else if (route.action === 'edit' && isViewId(route.view) && this.canWrite) void this.resolveEditRoute(route.view);
      else if (route.action === 'menus' && route.menu && isViewId(route.menu) && this.canWrite) void this.resolveMenuRoute(route.menu);
    }
    if ((changed.has('session') || changed.has('api')) && this.session && list) void this.load();
    else if (changed.has('route') && list && this.session) void this.load();
    if (changed.has('hashRouting') && this.hashRouting && this.isConnected) {
      this.hashWatch?.();
      this.hashWatch = undefined;
      this.watchHash();
    }
    if (changed.has('dialog')) {
      const dlg = this.renderRoot.querySelector('dialog');
      if (dlg && this.dialog && !dlg.open) {
        dlg.showModal();
        (dlg.querySelector('[autofocus]') as HTMLElement | null)?.focus();
      }
      if (dlg && !this.dialog && dlg.open) dlg.close();
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Routing

  /**
   * Navigation inside the page (it has already asked about unsaved changes). `replace`: no new history entry (the
   * id of an old link replaced by the name).
   */
  navigate(route: string, replace = false): void {
    this.route = route;
    if (this.hashRouting) {
      const hash = toHash({ kind: 'views', route });
      if (location.hash !== hash) {
        if (replace) history.replaceState(history.state, '', hash);
        else history.pushState(history.state, '', hash);
      }
      this.lastHash = location.hash;
    } else {
      this.dispatchEvent(new CustomEvent('vs-route', { detail: { kind: 'views', route, replace }, bubbles: true, composed: true }));
    }
  }

  /** The stand-alone run page of a view (the absolute URL, with the realm of the session). */
  runUrl(name: string, debug = false): string {
    return standaloneRunUrl(name, { debug, ...runRealms(this.session) });
  }

  /** A run route of the page: on to the stand-alone page (an id is resolved to the name first). */
  private async followRunRoute(view: string): Promise<void> {
    const debug = isDebug(this.runQuery);
    let name = view;
    if (isViewId(view)) {
      const api = this.client;
      if (!api) return;
      this.resolving = { id: view, error: '' };
      this.requestUpdate();
      try {
        name = (await api.getView(view)).name;
      } catch (e) {
        this.resolving = { id: view, error: e instanceof ApiError && e.status === 404 ? t('views.notFound', { name: view }) : describeError(e) };
        this.requestUpdate();
        return;
      }
    }
    const params = runParameters(this.runQuery);
    const url = new URL(this.runUrl(name, debug));
    const q = new URLSearchParams(params).toString();
    if (q) url.hash = `${url.hash}${url.hash.includes('?') ? '&' : '?'}${q}`;
    this.resolving = undefined;
    this.redirect(url.href);
  }

  /** An edit route with the view's id: resolved to the name and replaced (no new history entry). */
  private async resolveEditRoute(id: string): Promise<void> {
    const api = this.client;
    if (!api || this.resolving?.id === id) return;
    this.resolving = { id, error: '' };
    this.requestUpdate();
    try {
      const v = await api.getView(id);
      const r = parseViewsRoute(this.route);
      if (r.action !== 'edit' || r.view !== id) return;
      this.resolving = undefined;
      this.navigate(`${v.name}/edit`, true);
    } catch (e) {
      this.resolving = { id, error: e instanceof ApiError && e.status === 404 ? t('views.notFound', { name: id }) : describeError(e) };
      this.requestUpdate();
    }
  }

  /** A menu route with the menu's id: resolved to the name and replaced (no new history entry). */
  private async resolveMenuRoute(id: string): Promise<void> {
    const api = this.menusClient;
    if (!api || this.resolving?.id === id) return;
    this.resolving = { id, error: '' };
    this.requestUpdate();
    try {
      const m = await api.getMenu(id);
      const r = parseViewsRoute(this.route);
      if (r.action !== 'menus' || r.menu !== id) return;
      this.resolving = undefined;
      this.navigate(`menus/${m.name}`, true);
    } catch (e) {
      this.resolving = { id, error: e instanceof ApiError && e.status === 404 ? t('menus.notFound', { name: id }) : describeError(e) };
      this.requestUpdate();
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
    window.addEventListener('hashchange', check);
    window.addEventListener('popstate', check);
    const timer = this.hashRouting ? setInterval(check, HASH_POLL_MS) : undefined;
    this.hashWatch = () => {
      window.removeEventListener('hashchange', check);
      window.removeEventListener('popstate', check);
      if (timer !== undefined) clearInterval(timer);
    };
  }

  private async followHash(): Promise<void> {
    const next = parseHash(location.hash);
    if (next.kind !== 'views') return;
    const query = hashQuery(location.hash);
    if (JSON.stringify(query) !== JSON.stringify(this.runQuery)) this.runQuery = query;
    if (!this.hashRouting || next.route === this.route || this.following) return;
    this.following = true;
    try {
      if (!(await this.confirmRoute(next.route))) {
        history.replaceState(history.state, '', toHash({ kind: 'views', route: this.route }));
        this.lastHash = location.hash;
        return;
      }
      this.route = next.route;
    } finally {
      this.following = false;
    }
    if (location.hash !== this.lastHash) {
      this.lastHash = location.hash;
      void this.followHash();
    }
  }

  private async leaveBuilder(): Promise<void> {
    if (await this.confirmLeave()) this.navigate('');
  }

  private async leaveMenuEditor(): Promise<void> {
    if (await this.confirmLeave()) this.navigate('menus');
  }

  /** The back link of the theme and state editors: their list. */
  private async leavePresentationEditor(): Promise<void> {
    const open = presentationEditorOf(parseViewsRoute(this.route));
    if (await this.confirmLeave()) this.navigate(open?.list ?? '');
  }

  // -------------------------------------------------------------------------------------------------------------
  // List and actions

  /** Loads the list (read-only users: published views only). */
  async load(): Promise<void> {
    const api = this.client;
    if (!api) return;
    const seq = ++this.requestSeq;
    this.state = { loading: true, error: '' };
    try {
      const q = this.query.trim();
      const items = await api.listViews(q ? { q } : {});
      if (seq !== this.requestSeq) return;
      for (const v of items) if (v.viewType === 'LAYOUT') this.layoutNames.set(v.id, v.name);
      this.items = this.canWrite ? items : items.filter((v) => v.status === 'PUBLISHED');
      this.state = { loading: false, error: '' };
    } catch (e) {
      if (seq !== this.requestSeq) return;
      this.state = { loading: false, error: describeError(e) };
    }
  }

  private onSearch(e: Event): void {
    this.query = (e.target as HTMLInputElement).value;
    if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => void this.load(), 300);
  }

  openNew(): void {
    this.dialog = { kind: 'new', name: '', displayName: '', viewType: 'PAGE', error: '', busy: false };
  }

  openClone(source: ViewSummary): void {
    this.dialog = { kind: 'clone', source, name: `${source.name}-copy`.slice(0, 63), displayName: t('views.copyOf', { name: source.displayName }), error: '', busy: false };
  }

  openDelete(view: ViewSummary): void {
    this.dialog = { kind: 'delete', view, error: '', details: [], busy: false };
  }

  /** "Delete anyway…" of an `IN_USE` answer: the dialog asks once more before `force=true`. */
  private armForce(): void {
    const d = this.dialog;
    if (d?.kind === 'delete') this.dialog = { ...d, confirming: true };
  }

  private nameProblem(name: string, displayName: string): string {
    if (!VIEW_NAME_PATTERN.test(name)) return t('views.namePattern');
    if (isReservedViewName(name)) return t('views.nameReserved', { name });
    if (!displayName.trim()) return t('views.displayNameRequired');
    return '';
  }

  /** New: creates the view (`POST /views`) and opens it in the builder. */
  async create(): Promise<void> {
    const d = this.dialog;
    const api = this.client;
    if (!d || d.kind !== 'new' || !api) return;
    const problem = this.nameProblem(d.name.trim(), d.displayName);
    if (problem) { this.dialog = { ...d, error: problem }; return; }
    this.dialog = { ...d, busy: true, error: '' };
    try {
      const view = await api.createView({ name: d.name.trim(), displayName: d.displayName.trim(), viewType: d.viewType,
        ...(d.viewType === 'LAYOUT' ? { content: layoutTemplate() } : {}) });
      this.dialog = undefined;
      this.notice = t('views.created', { name: this.label(view) });
      this.navigate(`${view.name}/edit`);
    } catch (e) {
      this.dialog = { ...d, busy: false, error: e instanceof ApiError && e.status === 409 ? t('views.nameTaken') : describeError(e) };
    }
  }

  async clone(): Promise<void> {
    const d = this.dialog;
    const api = this.client;
    if (!d || d.kind !== 'clone' || !api) return;
    const problem = this.nameProblem(d.name.trim(), d.displayName);
    if (problem) { this.dialog = { ...d, error: problem }; return; }
    this.dialog = { ...d, busy: true, error: '' };
    try {
      const view = await api.cloneView(d.source.id, d.name.trim(), d.displayName.trim());
      this.dialog = undefined;
      this.notice = t('views.cloned', { name: this.label(view) });
      await this.load();
    } catch (e) {
      this.dialog = { ...d, busy: false, error: e instanceof ApiError && e.status === 409 ? t('views.nameTaken') : describeError(e) };
    }
  }

  /**
   * Delete. A 409 `IN_USE` lists the users (views, menus) and offers "Delete anyway" behind a second confirmation
   * (`force`); another 409 shows the names from the details.
   */
  async deleteView(force = false): Promise<void> {
    const d = this.dialog;
    const api = this.client;
    if (!d || d.kind !== 'delete' || !api || d.busy) return;
    this.dialog = { ...d, busy: true, error: '', details: [] };
    try {
      await (force ? api.deleteView(d.view.id, true) : api.deleteView(d.view.id));
      this.dialog = undefined;
      this.notice = t('views.deleted', { name: this.label(d.view) });
      await this.load();
    } catch (e) {
      const inUse = inUseOf(e);
      if (inUse) {
        this.dialog = { ...d, busy: false, error: '', details: [], inUse, confirming: false };
      } else if (e instanceof ApiError && e.status === 409) {
        this.dialog = { ...d, busy: false, error: t('views.inUse'), details: e.details };
      } else {
        this.dialog = { ...d, busy: false, error: describeError(e), details: [] };
      }
    }
  }

  private cancelDialog(): void {
    this.dialog = undefined;
  }

  private onDialogKey(e: KeyboardEvent): void {
    const action = dialogKeyAction(e);
    const d = this.dialog;
    if (!action || !d) return;
    e.preventDefault();
    e.stopPropagation();
    if (action === 'cancel') this.cancelDialog();
    else if (d.kind === 'new') void this.create();
    else if (d.kind === 'clone') void this.clone();
  }

  // -------------------------------------------------------------------------------------------------------------
  // Rendering

  /** A run route: only a note while the browser is sent on (or why it was not). */
  private renderRun(view: string): unknown {
    const failed = this.resolving?.id === view && this.resolving.error;
    return html`<div class="content">${failed
      ? html`<div class="notice error" role="alert">${failed}</div>
        <div><a class="btn" href="#/views" @click=${(e: Event) => { e.preventDefault(); this.navigate(''); }}>${icon('back')}${t('views.back')}</a></div>`
      : html`<p class="muted" role="status">${t('views.runOpening')}
        ${isViewId(view) ? nothing : html`<a href=${this.runUrl(view, isDebug(this.runQuery))}>${t('views.runOpen')}</a>`}</p>`}</div>`;
  }

  /** The run link of a row: a real link to the stand-alone page; a plain click opens (or reloads) the view's tab. */
  private runLink(m: ViewSummary): unknown {
    return html`<a class="btn small" href=${this.runUrl(m.name)} target=${runWindowName(m.name)} data-action="run"
      aria-label=${t('views.runWhat', { name: this.label(m) })} @click=${(e: MouseEvent) => {
        if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        this.openRun(m.name, false);
      }}>${icon('play')}${t('views.run')}${icon('openNew')}</a>`;
  }

  /** A builder this page took over from the parking (`parking.ts`): rendered as the element itself. */
  private adopted: OrViewBuilder | undefined;
  private readonly onAdoptedClose = (): void => { void this.leaveBuilder(); };

  /** The parked builder of `view` (removed by the host with unsaved changes), prepared for this page. */
  private adoptParked(view: string): OrViewBuilder | undefined {
    if (this.adopted?.view === view) return this.adopted;
    if (this.adopted) this.adopted.removeEventListener('vs-builder-close', this.onAdoptedClose);
    this.adopted = undefined;
    const parked = parkedBuilder<OrViewBuilder>(view);
    if (!parked) return undefined;
    const el = parked.element;
    if (this.session) el.session = this.session;
    if (this.api) el.api = this.api;
    if (this.backend) el.backend = this.backend;
    el.leavesHash = (hash: string) => this.leavesBuilder(view, hash);
    el.addEventListener('vs-builder-close', this.onAdoptedClose);
    this.adopted = el;
    return el;
  }

  /** A menu editor this page took over from the parking, like `adopted`. */
  private adoptedMenu: OrMenuEditor | undefined;
  private readonly onAdoptedMenuClose = (): void => { void this.leaveMenuEditor(); };

  private adoptParkedMenu(menu: string): OrMenuEditor | undefined {
    if (this.adoptedMenu?.menu === menu) return this.adoptedMenu;
    if (this.adoptedMenu) this.adoptedMenu.removeEventListener('vs-menu-editor-close', this.onAdoptedMenuClose);
    this.adoptedMenu = undefined;
    const parked = parkedBuilder<OrMenuEditor>(menuParkKey(menu));
    if (!parked) return undefined;
    const el = parked.element;
    if (this.session) el.session = this.session;
    if (this.menusApi) el.api = this.menusApi;
    if (this.backend) el.backend = this.backend;
    el.leavesHash = (hash: string) => this.leavesMenuEditor(menu, hash);
    el.addEventListener('vs-menu-editor-close', this.onAdoptedMenuClose);
    this.adoptedMenu = el;
    return el;
  }

  /** Whether showing `hash` closes the menu editor of `menu` (as `leavesBuilder`). */
  leavesMenuEditor(menu: string, hash: string): boolean {
    if (parseRunHash(hash)) return true;
    if (/^#\/?views(?:[/?]|$)/.test(hash)) {
      const r = parseViewsRoute(parseHash(hash).route);
      return !(r.action === 'menus' && r.menu === menu);
    }
    return this.hashRouting;
  }

  /** The Menus tab: the list, or the menu editor of `menu`. */
  private renderMenus(menu: string | undefined): unknown {
    if (!menu) return html`${this.renderTabs('menus')}<or-menus-list id="panel-menus" role="tabpanel" aria-labelledby="tab-menus"
      .session=${this.session} .api=${this.menusApi} .backend=${this.backend}></or-menus-list>`;
    const back = html`<div><a class="btn" href=${menusHash()} @click=${(e: Event) => { e.preventDefault(); this.navigate('menus'); }}>${icon('back')}${t('menus.back')}</a></div>`;
    if (isViewId(menu)) {
      const failed = this.resolving?.id === menu && this.resolving.error;
      return html`<div class="content">${failed ? html`<div class="notice error" role="alert">${failed}</div>${back}`
        : html`<p class="muted" role="status">${t('views.resolving')}</p>`}</div>`;
    }
    if (!this.canWrite) return html`<div class="content"><div class="notice" role="alert">${t('menus.forbidden')}</div>${back}</div>`;
    const adopted = this.adoptParkedMenu(menu);
    if (adopted) return adopted;
    if (!customElements.get('or-menu-editor')) {
      this.requireMenuEditor();
      const failed = this.menuEditorChunk?.state === 'failed';
      return html`<div class="content">${failed
        ? html`<div class="notice error" role="alert">${t('views.builderLoadFailed', { message: this.menuEditorChunk?.message ?? '' })}
          <button class="btn" @click=${() => { this.menuEditorChunk = undefined; this.requestUpdate(); }}>${t('common.retry')}</button></div>`
        : html`<p class="muted" role="status">${t('common.loading')}</p>`}</div>`;
    }
    return html`<or-menu-editor .session=${this.session} .api=${this.menusApi} .backend=${this.backend} menu=${menu}
      .leavesHash=${(hash: string) => this.leavesMenuEditor(menu, hash)}
      @vs-menu-editor-close=${() => void this.leaveMenuEditor()}></or-menu-editor>`;
  }

  /** The tabs (the widgets page's pattern: arrow keys move between them). */
  private renderTabs(current: ViewsTab): unknown {
    const tab = (k: ViewsTab, label: string): unknown => html`<button role="tab" id="tab-${k}" aria-selected=${current === k ? 'true' : 'false'}
      aria-controls="panel-${k}" tabindex=${current === k ? 0 : -1} @click=${() => void this.showTab(k)}>${label}</button>`;
    return html`<div class="tabs views-tabs" role="tablist" aria-label=${t('views.tabs')} @keydown=${this.onTabKey}>
      ${tab('views', t('views.tab.views'))}${tab('menus', t('views.tab.menus'))}${tab('localization', t('views.tab.localization'))}${tab('themes', t('views.tab.themes'))}${tab('states', t('views.tab.states'))}</div>`;
  }

  /** The presentation editor chunks, like the builder's (by tag). */
  private presentationChunks = new Map<string, { state: 'loading' | 'failed'; message: string }>();

  private requirePresentationEditor(open: PresentationEditorRoute): void {
    if (customElements.get(open.tag) || this.presentationChunks.get(open.tag)?.state === 'loading') return;
    this.presentationChunks.set(open.tag, { state: 'loading', message: '' });
    open.load().then(() => {
      this.presentationChunks.delete(open.tag);
      this.requestUpdate();
    }, (e: unknown) => {
      this.presentationChunks.set(open.tag, { state: 'failed', message: describeError(e) });
      this.requestUpdate();
    });
  }

  /** A presentation editor this page took over from the parking, like `adopted`. */
  private adoptedPresentation: { key: string; element: PresentationEditorElement } | undefined;
  private readonly onAdoptedPresentationClose = (): void => { void this.leavePresentationEditor(); };

  private adoptParkedPresentation(open: PresentationEditorRoute): PresentationEditorElement | undefined {
    if (this.adoptedPresentation?.key === open.key) return this.adoptedPresentation.element;
    this.dropAdoptedPresentation();
    const parked = parkedBuilder<PresentationEditorElement>(open.key);
    if (!parked) return undefined;
    const el = parked.element;
    if (this.session) el.session = this.session;
    if (this.presentationApi) el.api = this.presentationApi;
    if (this.backend && open.tag !== 'or-localization-editor') el.backend = this.backend;
    el.leavesHash = (hash: string) => this.leavesPresentationEditor(open.key, hash);
    el.addEventListener('vs-presentation-editor-close', this.onAdoptedPresentationClose);
    this.adoptedPresentation = { key: open.key, element: el };
    return el;
  }

  private dropAdoptedPresentation(): void {
    this.adoptedPresentation?.element.removeEventListener('vs-presentation-editor-close', this.onAdoptedPresentationClose);
    this.adoptedPresentation = undefined;
  }

  /** Whether showing `hash` closes the presentation editor with parking key `key` (as `leavesBuilder`). */
  leavesPresentationEditor(key: string, hash: string): boolean {
    if (parseRunHash(hash)) return true;
    if (/^#\/?views(?:[/?]|$)/.test(hash)) return presentationEditorOf(parseViewsRoute(parseHash(hash).route))?.key !== key;
    return this.hashRouting;
  }

  /** The Localization, Themes and States tabs: a list, or an editor (a lazy chunk). */
  private renderPresentation(r: ViewsRoute): unknown {
    const tab = tabOf(r);
    const open = presentationEditorOf(r);
    if (!open) {
      if (r.action === 'themes') {
        return html`${this.renderTabs('themes')}<or-themes-list id="panel-themes" role="tabpanel" aria-labelledby="tab-themes"
          .session=${this.session} .api=${this.presentationApi}></or-themes-list>`;
      }
      return html`${this.renderTabs('states')}<or-states-list id="panel-states" role="tabpanel" aria-labelledby="tab-states"
        .session=${this.session} .api=${this.presentationApi}></or-states-list>`;
    }
    const withTabs = (content: unknown): unknown => (open.tag === 'or-localization-editor'
      ? html`${this.renderTabs(tab)}<div class="tabpanel" id="panel-${tab}" role="tabpanel" aria-labelledby="tab-${tab}">${content}</div>` : content);
    const adopted = this.adoptParkedPresentation(open);
    if (adopted) return withTabs(adopted);
    if (!customElements.get(open.tag)) {
      this.requirePresentationEditor(open);
      const chunk = this.presentationChunks.get(open.tag);
      const back = open.tag === 'or-localization-editor' ? nothing
        : html`<div><a class="btn" href=${open.list === 'themes' ? themesHash() : statesHash()}
          @click=${(e: Event) => { e.preventDefault(); this.navigate(open.list); }}>${icon('back')}${t(open.list === 'themes' ? 'th.back' : 'st.back')}</a></div>`;
      return withTabs(html`<div class="content">${chunk?.state === 'failed'
        ? html`<div class="notice error" role="alert">${t('pl.loadFailed', { message: chunk.message })}
          <button class="btn" @click=${() => { this.presentationChunks.delete(open.tag); this.requestUpdate(); }}>${t('common.retry')}</button></div>${back}`
        : html`<p class="muted" role="status">${t('common.loading')}</p>`}</div>`);
    }
    const leaves = (hash: string): boolean => this.leavesPresentationEditor(open.key, hash);
    const close = (): void => { void this.leavePresentationEditor(); };
    if (open.tag === 'or-localization-editor') {
      return withTabs(html`<or-localization-editor .session=${this.session} .api=${this.presentationApi} .leavesHash=${leaves}></or-localization-editor>`);
    }
    if (open.tag === 'or-theme-editor') {
      return html`<or-theme-editor .session=${this.session} .api=${this.presentationApi} .backend=${this.backend} theme=${open.name ?? ''}
        .leavesHash=${leaves} @vs-presentation-editor-close=${close}></or-theme-editor>`;
    }
    return html`<or-state-editor .session=${this.session} .api=${this.presentationApi} .backend=${this.backend} state=${open.name ?? ''}
      .leavesHash=${leaves} @vs-presentation-editor-close=${close}></or-state-editor>`;
  }

  private renderEdit(view: string): unknown {
    if (this.canWrite && isViewId(view)) {
      const failed = this.resolving?.id === view && this.resolving.error;
      return html`<div class="content">${failed
        ? html`<div class="notice error" role="alert">${failed}</div>
          <div><a class="btn" href="#/views" @click=${(e: Event) => { e.preventDefault(); this.navigate(''); }}>${icon('back')}${t('views.back')}</a></div>`
        : html`<p class="muted" role="status">${t('views.resolving')}</p>`}</div>`;
    }
    const adopted = this.canWrite ? this.adoptParked(view) : undefined;
    if (adopted) return adopted;
    if (!this.canWrite) {
      return html`<div class="content"><div class="notice" role="alert">${t('b.forbidden')}</div>
        ${isViewId(view) ? nothing : html`<div><a class="btn" href=${this.runUrl(view)} target=${runWindowName(view)}>${icon('play')}${t('views.run')}</a></div>`}</div>`;
    }
    if (!customElements.get('or-view-builder')) {
      this.requireBuilder();
      const failed = this.builderChunk?.state === 'failed';
      return html`<div class="content">${failed
        ? html`<div class="notice error" role="alert">${t('views.builderLoadFailed', { message: this.builderChunk?.message ?? '' })}
          <button class="btn" @click=${() => { this.builderChunk = undefined; this.requestUpdate(); }}>${t('common.retry')}</button></div>`
        : html`<p class="muted" role="status">${t('views.builderLoading')}</p>`}</div>`;
    }
    return html`<or-view-builder .session=${this.session} .api=${this.api} .backend=${this.backend} view=${view}
      .leavesHash=${(hash: string) => this.leavesBuilder(view, hash)}
      @vs-builder-close=${() => void this.leaveBuilder()}></or-view-builder>`;
  }

  /**
   * Whether showing `hash` closes the builder of `view` (its unsaved changes guard asks first): another views route,
   * the stand-alone full screen run route, and inside the Manager every other page. In the stand-alone shell the
   * Widgets tab keeps the views page, and so the builder, mounted.
   */
  leavesBuilder(view: string, hash: string): boolean {
    if (parseRunHash(hash)) return true;
    const isViews = /^#\/?views(?:[/?]|$)/.test(hash);
    if (isViews) {
      const r = parseViewsRoute(parseHash(hash).route);
      return !(r.action === 'edit' && r.view === view);
    }
    return this.hashRouting;
  }

  private renderDialog(): unknown {
    const d = this.dialog;
    if (!d) return nothing;
    if (d.kind === 'usage') {
      const ready = this.packagingChunk.state === 'ready';
      return html`<header>${t('use.title', { name: this.label(d.view) })}</header>
        <div class="body" @vs-usage-navigate=${() => this.cancelDialog()}>${ready
          ? html`<vs-where-used kind="view" ref=${d.view.name} auto .api=${this.packagingClient} .label=${(x: string) => this.texts.resolve(x)}></vs-where-used>`
          : this.packagingChunk.state === 'failed' ? html`<div class="notice error" role="alert">${t('pk.loadFailed', { message: this.packagingChunk.message })}</div>`
            : html`<span class="muted" role="status">${t('common.loading')}</span>`}</div>
        <footer><button class="btn" autofocus @click=${() => this.cancelDialog()}>${t('use.close')}</button></footer>`;
    }
    if (d.kind === 'delete') {
      const inUse = d.inUse;
      return html`<header>${t('views.deleteTitle', { name: this.label(d.view) })}</header>
        <div class="body"><p>${t('views.deleteText')}</p>
          ${inUse ? renderInUse(inUse, !!d.confirming, { label: (x) => this.texts.resolve(x), onNavigate: () => this.cancelDialog() }) : nothing}
          ${d.error ? html`<div class="notice error" role="alert">${d.error}
            ${d.details.length ? html`<ul class="details">${d.details.map((x) => html`<li><code>${x.path}</code>${x.message ? ` ${x.message}` : ''}</li>`)}</ul>` : nothing}</div>` : nothing}</div>
        <footer>${inUse ? renderInUseFooter({ busy: d.busy, confirming: !!d.confirming, cancel: () => this.cancelDialog(), arm: () => this.armForce(), force: () => void this.deleteView(true) })
          : html`<button class="btn" autofocus @click=${() => this.cancelDialog()}>${t('common.cancel')}</button>
          <button class="btn danger" data-action="confirm-delete" ?disabled=${d.busy || d.details.length > 0} @click=${() => void this.deleteView()}>${icon('delete')}${t('common.delete')}</button>`}</footer>`;
    }
    const isNew = d.kind === 'new';
    // The current dialog, not the one of this render: several events can come before the next render.
    const set = (patch: Record<string, unknown>): void => {
      const cur = this.dialog;
      if (cur && cur.kind === d.kind) this.dialog = { ...cur, ...patch, error: '' } as PageDialog;
    };
    return html`<header>${isNew ? t('views.newTitle') : t('views.cloneTitle', { name: this.label(d.source) })}</header>
      <div class="body">
        <div class="field"><label for="vd-name">${t('dialog.name')}</label>
          <input id="vd-name" type="text" autofocus autocomplete="off" .value=${d.name} aria-describedby="vd-name-hint"
            @input=${(e: Event) => set({ name: (e.target as HTMLInputElement).value })}>
          <span id="vd-name-hint" class="hint">${t('views.nameHint')}</span></div>
        <div class="field"><label for="vd-display">${t('dialog.displayName')}</label>
          <input id="vd-display" type="text" .value=${d.displayName} aria-describedby=${hasToken(d.displayName) ? 'vd-display-resolved' : nothing}
            @input=${(e: Event) => set({ displayName: (e.target as HTMLInputElement).value })}>
          ${hasToken(d.displayName) ? html`<span id="vd-display-resolved" class="hint" data-resolved>${t('b.resolvedAs', { text: this.texts.resolve(d.displayName) })}</span>` : nothing}</div>
        ${isNew ? html`<div class="field"><label for="vd-type">${t('views.col.type')}</label>
          <select id="vd-type" .value=${d.viewType} @change=${(e: Event) => set({ viewType: (e.target as HTMLSelectElement).value })}>
            ${VIEW_TYPES.map((v) => html`<option value=${v} ?selected=${v === d.viewType}>${t(`views.type.${v}` as 'views.type.PAGE')}</option>`)}</select>
          <span class="hint">${t('views.typeHint')}</span></div>` : nothing}
        ${d.error ? html`<div class="error-text" role="alert">${d.error}</div>` : nothing}
      </div>
      <footer><button class="btn" @click=${() => this.cancelDialog()}>${t('common.cancel')}</button>
        <button class="btn primary" ?disabled=${d.busy} @click=${() => void (isNew ? this.create() : this.clone())}>
          ${isNew ? t('views.createOpen') : t('views.clone')}</button></footer>`;
  }

  /** The layout of a page for the list: its name, or a note. */
  private layoutOf(v: ViewSummary): unknown {
    if (v.viewType !== 'PAGE') return nothing;
    if (!v.layoutViewId) return html`<span class="muted">${t('views.layoutNone')}</span>`;
    const name = this.layoutNames.get(v.layoutViewId);
    return name ? html`<span class="mono">${name}</span>` : html`<span class="muted">${t('views.layoutUnknown')}</span>`;
  }

  private renderList(): unknown {
    const w = this.canWrite;
    const shown = this.typeFilter === 'ALL' ? this.items : this.items.filter((v) => v.viewType === this.typeFilter);
    return html`
      ${this.renderTabs('views')}
      <div class="tabpanel" id="panel-views" role="tabpanel" aria-labelledby="tab-views">
      <div class="toolbar">
        <h2>${t('views.title')}</h2>
        <span class="spacer"></span>
        <label class="filter">${t('views.filter.type')}
          <select data-filter="type" .value=${this.typeFilter} @change=${(e: Event) => { this.typeFilter = (e.target as HTMLSelectElement).value as TypeFilter; }}>
            ${TYPE_FILTERS.map(([v, key]) => html`<option value=${v} ?selected=${v === this.typeFilter}>${t(key)}</option>`)}
          </select></label>
        <input type="search" aria-label=${t('views.search')} placeholder=${t('views.search')} .value=${this.query} @input=${this.onSearch}>
        <button class="btn" @click=${() => void this.load()}>${icon('restart')}${t('common.refresh')}</button>
        ${w ? html`<button class="btn" data-action="import" @click=${() => this.openImport()}>${icon('upload')}${t('pk.import')}</button>
          <button class="btn" data-action="export" @click=${() => this.openExport()}>${icon('download')}${t('pk.export')}</button>
          <button class="btn primary" @click=${() => this.openNew()}>${icon('add')}${t('views.new')}</button>` : nothing}
      </div>
      <div class="content">
        <div class="sr-only" role="status" aria-live="polite">${this.notice}</div>
        ${!w ? html`<div class="notice" role="note">${icon('info')} ${t('views.readOnly')}</div>` : nothing}
        ${this.state.error ? html`<div class="notice error" role="alert">${this.state.error}</div>` : nothing}
        <div class="card" aria-busy=${this.state.loading ? 'true' : 'false'}>
          ${shown.length === 0
            ? html`<div class="empty">${this.state.loading ? t('common.loading') : this.query ? t('views.noMatch') : this.items.length ? t('views.filterEmpty') : w ? t('views.emptyWrite') : t('views.empty')}
              ${!this.state.loading && !this.query && !this.items.length && w ? html`<button class="btn primary" @click=${() => this.openNew()}>${icon('add')}${t('views.new')}</button>` : nothing}</div>`
            : html`<table class="grid">
              <caption class="sr-only">${t('views.title')}</caption>
              <thead><tr><th scope="col">${t('views.col.displayName')}</th><th scope="col">${t('views.col.name')}</th><th scope="col">${t('views.col.type')}</th>
                <th scope="col">${t('views.col.layout')}</th><th scope="col">${t('views.col.status')}</th><th scope="col">${t('views.col.version')}</th><th scope="col">${t('views.col.updated')}</th>
                <th scope="col"><span class="sr-only">${t('views.col.actions')}</span></th></tr></thead>
              <tbody>${shown.map((m) => html`<tr data-view=${m.id}>
                <td class="name">${w ? html`<a href=${editHash(m.name)} @click=${(e: Event) => { e.preventDefault(); this.navigate(`${m.name}/edit`); }}>${this.label(m)}</a>` : this.label(m)}</td>
                <td class="mono">${m.name}</td>
                <td>${t(`views.type.${m.viewType}` as 'views.type.PAGE')}</td>
                <td data-col="layout">${this.layoutOf(m)}</td>
                <td><span class="chip ${m.status === 'PUBLISHED' ? 'published' : 'draft'}">${m.status === 'PUBLISHED' ? t('status.publishedShort') : t('status.draft')}</span></td>
                <td>${m.version}</td>
                <td>${new Date(m.updatedAt).toLocaleString()}${m.updatedBy ? html`<div class="hint by" data-col="updated-by" title=${m.updatedBy}>${m.updatedBy}</div>` : nothing}</td>
                <td><div class="actions">
                  ${w ? html`<a class="btn small" href=${editHash(m.name)} data-action="edit" aria-label=${t('views.openWhat', { name: this.label(m) })}
                    @click=${(e: Event) => { e.preventDefault(); this.navigate(`${m.name}/edit`); }}>${icon('edit')}${t('views.open')}</a>` : nothing}
                  ${this.runLink(m)}
                  <button class="btn small" data-action="where-used" aria-label=${t('use.title', { name: this.label(m) })} @click=${() => this.openUsage(m)}>${icon('link')}${t('use.button')}</button>
                  ${w ? html`<button class="btn small" data-action="export" aria-label=${t('pk.exportWhat', { name: this.label(m) })} @click=${() => this.openExport([{ kind: 'view', name: m.name }])}>${icon('download')}${t('pk.export')}</button>` : nothing}
                  ${w ? html`<button class="btn small" data-action="clone" aria-label=${t('views.cloneWhat', { name: this.label(m) })} @click=${() => this.openClone(m)}>${icon('clone')}${t('views.clone')}</button>
                    <button class="btn small danger" data-action="delete" aria-label=${t('views.deleteWhat', { name: this.label(m) })} @click=${() => this.openDelete(m)}>${icon('delete')}${t('common.delete')}</button>` : nothing}
                </div></td>
              </tr>`)}</tbody>
            </table>`}
        </div>
      </div>
      </div>
      <dialog aria-label=${t('dialog.aria')} @close=${() => this.cancelDialog()} @keydown=${(e: KeyboardEvent) => this.onDialogKey(e)}>${this.renderDialog()}</dialog>
    `;
  }

  override render(): unknown {
    const r = parseViewsRoute(this.route);
    if (r.action !== 'edit' && this.adopted) {
      this.adopted.removeEventListener('vs-builder-close', this.onAdoptedClose);
      this.adopted = undefined;
    }
    if (!(r.action === 'menus' && r.menu) && this.adoptedMenu) {
      this.adoptedMenu.removeEventListener('vs-menu-editor-close', this.onAdoptedMenuClose);
      this.adoptedMenu = undefined;
    }
    if (this.adoptedPresentation && presentationEditorOf(r)?.key !== this.adoptedPresentation.key) this.dropAdoptedPresentation();
    if (r.action === 'run') return this.renderRun(r.view);
    if (r.action === 'edit') return this.renderEdit(r.view);
    const body = r.action === 'menus' ? this.renderMenus(r.menu)
      : r.action === 'localization' || r.action === 'themes' || r.action === 'states' ? this.renderPresentation(r)
        : this.renderList();
    return html`${body}${this.renderPackaging()}`;
  }
}
