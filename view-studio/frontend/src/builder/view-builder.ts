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
 * `<or-view-builder view="<id>">` (docs/views.md, "The View Builder"): the View Builder. Top bar (name, status, save, publish,
 * undo / redo with history, parameters, run), left Widgets palette and Explorer tree, centre canvas (the real view
 * in a `ViewInstance` in builder mode plus an overlay for selection, resize handles and drop indicators), right
 * Properties / Data / Bindings / Problems.
 *
 * How the parts work together (settled by reading the runtime):
 * - Every edit is a command of the document model (`ViewDocument`); the result is recorded in the `History` and the
 *   new content goes to `ViewInstance.update(content)`, which reconciles by node id: a changed widget property goes
 *   out as one `setProps` (`update` of the widget), layout properties are re-applied to the host element, moved
 *   nodes are re-inserted without a remount. The builder never calls `setProps` itself.
 * - The overlay lies over the canvas content (inside the scroll area, so it scrolls with it). Boxes are computed
 *   from `getBoundingClientRect` of the node host elements relative to the canvas content, once per animation frame
 *   when something changed: a `ResizeObserver` on every node element and on the canvas, scroll listeners (also
 *   inside the containers' shadow roots), document changes, selection and zoom.
 * - Pointer events never reach the widgets: the stage is `inert` and the overlay captures the pointer. Hit testing
 *   uses the node list of the instance (`nodes()`, the same tree as `nodeIdAt`) with bounding rectangles, so it
 *   works through shadow roots. The "Interact" switch makes the stage live (overlay transparent for the pointer),
 *   for example to select a table row and watch bindings flow.
 */
import { mark } from '../core/perf.js';
import { LitElement, html, nothing, render, type PropertyValues, type TemplateResult } from 'lit';
import { ApiError, describeError, isAbortError, type ApiClient, type ViewsApi } from '../core/api.js';
import type { BaseType } from '../core/base-types.js';
import { normalizeManifest, orderProperties } from '../core/manifest.js';
import { apiFor, signInRealmOf, type Session } from '../core/session.js';
import type { DependencyAnswer, MenuSummary, ThemeSummary, ViewDetail, ViewSummary, WidgetManifest, WidgetSummary } from '../core/types.js';
import { navigationOf, presentationOf, runtimeBackendFor, type RuntimeBackend } from '../runtime/backend.js';
import { TextKeys, textKeysBackendOf } from '../presentation/text-keys.js';
import '../ui/token-picker.js';
import { Presentation } from '../runtime/presentation.js';
import { MenuCache, standInNavigation, type WidgetServices } from '../runtime/navigation.js';
import { createDataSource } from '../runtime/data-sources.js';
import { rootFills, type DataSourceDefinition } from '../runtime/document.js';
import { layoutKindOf } from '../runtime/layout.js';
import { Scope } from '../runtime/scope.js';
import { ViewInstance, type ViewLoadOptions } from '../runtime/view-instance.js';
import { isViewId } from '../shell/routes.js';
import { openRunWindow, runRealms, runWindowName, standaloneRunUrl } from '../shell/run-window.js';
import { LiveAnnouncer, dialogEscape, type EscapeArm } from '../ui/a11y.js';
import { icon } from '../ui/icons.js';
import { t } from '../ui/i18n.js';
import { baseStyles } from '../ui/styles.js';
import {
  acceptingWidgets, assetOriginOf, attributeFieldsOf, bindingFor, customPath, eventLinkFor, fieldInfoOfValue, knownFieldInfo, pathOptions,
  type BindDrag, type FieldInfo, type LoadedFields, type PathOption, type SampleOutputs, type ValueDrag,
} from './bind.js';
import { builderStyles } from './builder-styles.js';
import { refOfServerPath, type DependencyKnowledge } from './model/dependencies.js';
import type { ColumnEditorState } from './columns-editor.js';
import { renderDialog, renderPopover, type Dialog, type Popover } from './dialogs.js';
import {
  DRAG_THRESHOLD, SNAP, absolutePosition, beyondThreshold, columnCount, contains, dropDefaults, equalTracks, flexIndicator,
  flexInsertIndex, gridCellAt, intersectBounds, layoutCleanup, nodeAt, parseTracks, pickDropContainer, placePopover, rect,
  relativeTo, resizeBox, revealDelta, spanFor, type Direction, type GridGeometry, type Handle, type HitNode, type LayoutKind, type Point, type Rect,
} from './geometry.js';
import {
  CLIPBOARD_FORMAT, History, ViewDocument, canAccept, createCatalog, manifestOf, parametersOf, summarize, validate,
  type ActionEndpoint, type Candidate, type Catalog, type Clipboard, type CommandResult, type NewBinding, type NewEvent,
  type KnownView, type ParameterDefs, type PresentationKnowledge, type SourceType, type ValidationResult, type WidgetNode,
} from './model/index.js';
import { UnsavedGuard } from './unsaved-guard.js';
import { renderLeft, renderRight } from './panels.js';
import { mapServerProblems, type ServerProblem } from './server-problems.js';

export type LeftTab = 'widgets' | 'explorer';
export type RightTab = 'properties' | 'data' | 'bindings' | 'problems' | 'dependencies';

/** The calls of the Dependencies tab and "Where used" (tests pass a fake; default: `api` when it has them). */
export type BuilderPackagingApi = Pick<ApiClient, 'dependencies' | 'usage'>;

/** The Dependencies tab (docs/packaging.md): the deep dependency list of the saved view. */
export interface DependencyState {
  status: 'idle' | 'loading' | 'ready' | 'error' | 'unavailable';
  answer: DependencyAnswer | undefined;
  error: string;
  /** The revision the list was read for (the view as saved). */
  revision: number | undefined;
}
export type CanvasSize = 'fit' | 'desktop' | 'tablet' | 'phone';

export const CANVAS_SIZES: Readonly<Record<Exclude<CanvasSize, 'fit'>, { width: number; height: number }>> = {
  desktop: { width: 1280, height: 800 },
  tablet: { width: 768, height: 1024 },
  phone: { width: 390, height: 844 },
};
const CANVAS_PAD = 24;
const VALIDATE_DELAY_MS = 150;
const SPRING_MS = 450;
const HINT_KEY = 'view-studio.builder.hint-dismissed';
/** How long a parked builder waits for its host to change the URL before it gives up restoring the route. */
/** Width of the bind popover (CSS) and the most it grows before it scrolls inside. */
const POPOVER_WIDTH = 320;
const POPOVER_MAX_HEIGHT = 460;
/** Frames a new widget is tried to be scrolled into view (the canvas may still be growing). */
const REVEAL_TRIES = 10;

/** Builder state stored with every undo entry. */
interface EntryState { selection: string[] }

export interface TestState {
  running: boolean;
  error: string;
  at: number;
  outputs: Record<string, unknown>;
  /** Test values of inputs (`assetId`, ...) entered in the Data panel. */
  inputs: Record<string, string>;
}

/** Fields loaded on request for an `ASSET_ATTRIBUTES` source ("Load fields"), cached for the life of the builder. */
export interface FieldLoad {
  state: 'loading' | 'done' | 'error';
  fields: FieldInfo[];
  /** Name of the asset the fields were read from. */
  asset: string;
  message: string;
  /** Read from an asset query (its first row) rather than from an asset's attributes. */
  query?: boolean;
}

type DragWhat =
  | { kind: 'new'; type: string; label: string }
  | { kind: 'move'; ids: string[]; primary: string; grab: Point; size: { width: number; height: number }; label: string }
  | { kind: 'resize'; id: string; handle: Handle; start: { width: number; height: number }; parentKind: LayoutKind; restore: { width: string; height: string } }
  | { kind: 'bind'; payload: BindDrag };

export type DropTarget =
  | { kind: 'flex' | 'other'; parentId: string; index: number; indicator: Rect; container: Rect }
  | { kind: 'grid'; parentId: string; column: number; row: number; indicator: Rect; container: Rect }
  | { kind: 'absolute'; parentId: string; left: number; top: number; indicator: Rect; container: Rect }
  | { kind: 'tree'; parentId: string; index: number; line: Rect }
  | { kind: 'bind-widget'; id: string; box: Rect }
  | { kind: 'bind-data'; key: string; box: Rect }
  | { kind: 'bind-params'; box: Rect };

interface DragSession {
  pointerId: number;
  start: Point;
  point: Point;
  started: boolean;
  what: DragWhat;
  target: DropTarget | undefined;
  reason: string | undefined;
  spring: { tab: string; since: number; timer: ReturnType<typeof setTimeout> } | undefined;
  accepting: Set<string>;
  size?: { width: number; height: number };
}

/** In-memory clipboard of the page (shared by builder instances, so widgets can be pasted into another view). */
let clipboard: Clipboard | undefined;

function isEditable(target: EventTarget | null | undefined): boolean {
  if (!(target instanceof Element)) return false;
  const tag = target.localName;
  return tag === 'input' || tag === 'textarea' || tag === 'select' || (target as HTMLElement).isContentEditable;
}

export class OrViewBuilder extends LitElement {
  static override properties = {
    session: { attribute: false },
    view: { type: String },
    api: { attribute: false },
    backend: { attribute: false },
    loadState: { state: true },
    meta: { state: true },
    doc: { state: true },
    selection: { state: true },
    selectedData: { state: true },
    leftTab: { state: true },
    rightTab: { state: true },
    problems: { state: true },
    serverProblems: { state: true },
    busy: { state: true },
    live: { state: true },
    liveIsError: { state: true },
    dialog: { state: true },
    bindPopover: { state: true },
    liveData: { state: true },
    interact: { state: true },
    snap: { state: true },
    canvasSize: { state: true },
    zoomChoice: { state: true },
    viewport: { state: true },
    paletteQuery: { state: true },
    paletteSelected: { state: true },
    palette: { state: true },
    realmViews: { state: true },
    menuChoices: { state: true },
    stateNames: { state: true },
    themeChoices: { state: true },
    previewLocale: { state: true },
    previewTheme: { state: true },
    tests: { state: true },
    collapsed: { state: true },
    renaming: { state: true },
    historyOpen: { state: true },
    hintDismissed: { state: true },
    bindingsFilter: { state: true },
    bindDrag: { state: true },
    canvasError: { state: true },
    fieldErrors: { state: true },
    newSourceError: { state: true },
    contentHeight: { state: true },
    expandedData: { state: true },
    fieldLoads: { state: true },
    columnEditors: { state: true },
    columnDraft: { state: true },
    leavesHash: { attribute: false },
    packagingApi: { attribute: false },
    deps: { state: true },
  };

  declare session: Session | undefined;
  /** The view: its name (the address form, `#/views/<name>/edit`) or its id (UUID). */
  declare view: string;
  /** API client (default: from the session); tests pass a fake. */
  declare api: ViewsApi | undefined;
  /** Runtime backend of the canvas (default: the page wide backend of the session). */
  declare backend: RuntimeBackend | undefined;
  /** Client of the Dependencies tab and "Where used" (default: `api` when it has the calls, else from the session). */
  declare packagingApi: BuilderPackagingApi | undefined;
  declare deps: DependencyState;
  declare loadState: { kind: 'idle' | 'loading' | 'ready' | 'error' | 'forbidden'; message: string };
  declare meta: ViewDetail | undefined;
  declare doc: ViewDocument | undefined;
  declare selection: string[];
  declare selectedData: string | undefined;
  declare leftTab: LeftTab;
  declare rightTab: RightTab;
  declare problems: ValidationResult[];
  declare serverProblems: ServerProblem[];
  declare busy: 'save' | 'publish' | undefined;
  declare live: string;
  declare liveIsError: boolean;
  declare dialog: Dialog | undefined;
  declare bindPopover: Popover | undefined;
  declare liveData: boolean;
  declare interact: boolean;
  declare snap: boolean;
  declare canvasSize: CanvasSize;
  declare zoomChoice: 'auto' | '0.5' | '0.75' | '1' | '1.25';
  declare viewport: { width: number; height: number };
  declare paletteQuery: string;
  /** The palette entry a click selected (its description is shown); clicks never add a widget. */
  declare paletteSelected: string | undefined;
  declare palette: WidgetSummary[];
  /** The realm's views (view pickers of NAVIGATE and of the page settings); undefined until loaded or when refused. */
  declare realmViews: ViewSummary[] | undefined;
  /** The realm's menus for the `menu` property editor; 'refused' when the session may not list them (text box). */
  declare menuChoices: MenuSummary[] | 'loading' | 'refused' | undefined;
  /** The realm's state definition names (the columns editor's datalist, rule 23); undefined until read. */
  declare stateNames: string[] | undefined;
  /**
   * What the validator knows of the realm's texts, states and themes (rules 22 to 24, docs/presentation.md, "Builder warnings"). The
   * builder fills `stateNames`, `keys`, `themeIds` and `themeNames` as it reads them from the realm (each time it calls
   * `validateNow`).
   */
  presentationKnowledge: PresentationKnowledge = {};
  /** The realm's themes (theme pickers, "Preview theme", rule 24); 'refused' when they cannot be listed. */
  declare themeChoices: ThemeSummary[] | 'loading' | 'refused' | undefined;
  /** "Preview language" of the canvas ('' = the canvas's own start locale); never stored. */
  declare previewLocale: string;
  /** "Preview theme" of the canvas ('' = the view's own theme or the realm default); never stored. */
  declare previewTheme: string;
  declare tests: Record<string, TestState>;
  declare collapsed: Set<string>;
  declare renaming: string | undefined;
  declare historyOpen: boolean;
  declare hintDismissed: boolean;
  declare bindingsFilter: boolean;
  /** The bind drag in progress (the Data panel shows its drop zones). */
  declare bindDrag: BindDrag | undefined;
  declare canvasError: string;
  /** Input errors of the property and configuration forms, by `<node>.<property>` or `data:<key>.<field>`. */
  declare fieldErrors: Record<string, string>;
  declare newSourceError: string;
  /** Height of the canvas content (unscaled; the frame grows with the view, the canvas scrolls). */
  declare contentHeight: number;
  /** Data source cards that are open in the Data tab. */
  declare expandedData: Set<string>;
  /** "Load fields" results by data source key. */
  declare fieldLoads: Record<string, FieldLoad>;
  /** UI state of the column editors (Properties panel, `editor: "columns"`), by `<node>.<property>`. */
  declare columnEditors: Record<string, ColumnEditorState>;
  /** The field being typed for a new column ("Add column"). */
  declare columnDraft: { key: string; field: string } | undefined;
  /**
   * Whether showing a hash route closes the builder (set by the views page, which knows its shell); default: every
   * hash other than the one the builder was opened on. A different path or query always closes it.
   */
  declare leavesHash: ((hash: string) => boolean) | undefined;

  /** Widget manifests by type (published widgets of the realm; the catalog holds this map by reference). */
  readonly manifests = new Map<string, WidgetManifest>();
  readonly catalog: Catalog;
  history: History<EntryState> | undefined;
  /** Bounding rectangle of an element (viewport). Tests replace it, happy-dom has no layout. */
  rectOf: (element: Element) => Rect = (element) => {
    const r = element.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  };

  private instance: ViewInstance | undefined;
  private mountSeq = 0;
  private pendingDoc: ViewDocument | undefined;
  private updating: Promise<void> | undefined;
  private validateTimer: ReturnType<typeof setTimeout> | undefined;
  private frame = 0;
  private resizeObserver: ResizeObserver | undefined;
  private readonly observed = new Set<Element>();
  private readonly scrollRoots = new WeakSet<ShadowRoot>();
  private drag: DragSession | undefined;
  private dragJustEnded = false;
  private hoverId: string | undefined;
  private loadSeq = 0;
  /** A popover was just opened: its first choice gets the focus after the next render (only then). */
  private focusPopover = false;
  /** A widget to scroll into view once the canvas shows it, and how many frames are left to try. */
  private reveal: { id: string; tries: number } | undefined;
  private escapeArm: EscapeArm | undefined;
  /** `beforeunload`, the leave guard and the parking (`unsaved-guard.ts`), while connected. */
  private readonly unsaved = new UnsavedGuard(this, { key: () => this.view, detail: () => ({ view: this.view }) });
  /** The open "unsaved changes" question: a second request gets the same answer (never a second dialog). */
  private leaveQuestion: Promise<boolean> | undefined;
  private readonly announcer = new LiveAnnouncer((text) => { this.live = text; });
  private readonly onScroll = (): void => this.scheduleOverlay();
  private readonly onWindowResize = (): void => { this.measureViewport(); this.scheduleOverlay(); this.placePopover(); };

  static override styles = [baseStyles, builderStyles];

  constructor() {
    super();
    this.view = '';
    this.loadState = { kind: 'idle', message: '' };
    this.selection = [];
    this.selectedData = undefined;
    this.leftTab = 'widgets';
    this.rightTab = 'properties';
    this.problems = [];
    this.serverProblems = [];
    this.busy = undefined;
    this.live = '';
    this.liveIsError = false;
    this.dialog = undefined;
    this.bindPopover = undefined;
    this.liveData = false;
    this.interact = false;
    this.snap = true;
    this.canvasSize = 'fit';
    this.zoomChoice = 'auto';
    this.viewport = { width: 0, height: 0 };
    this.paletteQuery = '';
    this.paletteSelected = undefined;
    this.palette = [];
    this.realmViews = undefined;
    this.menuChoices = undefined;
    this.stateNames = undefined;
    this.themeChoices = undefined;
    this.previewLocale = '';
    this.previewTheme = '';
    this.tests = {};
    this.collapsed = new Set();
    this.renaming = undefined;
    this.historyOpen = false;
    this.bindingsFilter = true;
    this.bindDrag = undefined;
    this.canvasError = '';
    this.fieldErrors = {};
    this.newSourceError = '';
    this.contentHeight = 0;
    this.expandedData = new Set();
    this.fieldLoads = {};
    this.columnEditors = {};
    this.columnDraft = undefined;
    let dismissed = false;
    try { dismissed = localStorage.getItem(HINT_KEY) === '1'; } catch { /* storage disabled */ }
    this.hintDismissed = dismissed;
    this.deps = { status: 'idle', answer: undefined, error: '', revision: undefined };
    this.catalog = createCatalog({ widgets: this.manifests, presentation: () => this.presentationKnowledge, dependencies: () => this.dependencyKnowledge });
  }

  // -------------------------------------------------------------------------------------------------------------
  // Lifecycle

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener('resize', this.onWindowResize);
    this.unsaved.connect();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.measureViewport();
        this.measureContent();
        this.scheduleOverlay();
      });
    }
    if (this.hasUpdated && this.doc && !this.instance) void this.mountCanvas();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener('resize', this.onWindowResize);
    this.unsaved.disconnect();
    this.endDrag(true);
    this.announcer.dispose();
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    this.observed.clear();
    if (this.validateTimer !== undefined) clearTimeout(this.validateTimer);
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.destroyCanvas();
  }

  protected override updated(changed: PropertyValues<this>): void {
    if ((changed.has('view') || changed.has('session')) && this.view && this.session && this.view !== this.meta?.id
      && this.view !== this.meta?.name) void this.load();
    if (changed.has('dialog')) {
      const dlg = this.renderRoot.querySelector('dialog');
      if (dlg && this.dialog && !dlg.open) {
        dlg.showModal();
        (dlg.querySelector('[autofocus]') as HTMLElement | null)?.focus();
      }
      if (dlg && !this.dialog && dlg.open) dlg.close();
    }
    if (this.bindPopover) {
      // Placed after every render (its content and so its height may have changed), focused only when it opened:
      // re-focusing on every change moved the focus out of the field name box at each key stroke.
      this.placePopover();
      if (this.focusPopover) {
        this.focusPopover = false;
        (this.renderRoot.querySelector('.popover input[type=radio]:checked, .popover .opt:not([disabled]), .popover button') as HTMLElement | null)?.focus();
      }
    }
    if (changed.has('interact')) this.applyInteract();
    if (changed.has('canvasSize') || changed.has('zoomChoice') || changed.has('viewport')) this.scheduleOverlay();
    if (changed.has('selection') || changed.has('doc') || changed.has('liveData')) this.scheduleOverlay();
    const scroller = this.scroller;
    if (scroller && !this.observed.has(scroller)) {
      this.observed.add(scroller);
      this.resizeObserver?.observe(scroller);
      scroller.addEventListener('scroll', this.onScroll, { passive: true });
      this.measureViewport();
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Loading

  get apiClient(): ViewsApi | undefined {
    return this.api ?? (this.session ? apiFor(this.session) : undefined);
  }

  /** The client of the Dependencies tab and "Where used"; undefined when there is none (a test fake without them). */
  get packagingClient(): BuilderPackagingApi | undefined {
    if (this.packagingApi) return this.packagingApi;
    const api = this.apiClient as Partial<BuilderPackagingApi> | undefined;
    return api && typeof api.dependencies === 'function' && typeof api.usage === 'function' ? api as BuilderPackagingApi : undefined;
  }

  /** What rule 25 knows: the missing objects of the saved view (`GET /dependencies?deep=true`). */
  private dependencyKnowledge: DependencyKnowledge | undefined;
  private depsSeq = 0;

  /**
   * Reads the deep dependencies of the view as saved (after the load, after each save, and on "Reload"); the
   * Dependencies tab shows them and rule 25 warns about the missing ones. An older answer is dropped.
   */
  async loadDependencies(): Promise<void> {
    const api = this.packagingClient;
    const meta = this.meta;
    const seq = ++this.depsSeq;
    if (!meta) return;
    if (!api) {
      this.deps = { status: 'unavailable', answer: undefined, error: '', revision: undefined };
      return;
    }
    this.deps = { ...this.deps, status: 'loading', error: '' };
    try {
      const answer = await api.dependencies('view', meta.name, true);
      if (seq !== this.depsSeq) return;
      this.deps = { status: 'ready', answer, error: '', revision: meta.revision };
      this.dependencyKnowledge = { view: meta.name, items: answer.items };
    } catch (e) {
      if (seq !== this.depsSeq) return;
      this.deps = { status: 'error', answer: this.deps.answer, error: describeError(e), revision: this.deps.revision };
      this.dependencyKnowledge = undefined;
    }
    this.validateNow();
  }

  /**
   * Selects what a server path of the open view points to (a widget node or a data source); false when the path is
   * not in the document as it is now.
   */
  selectServerPath(path: string): boolean {
    const doc = this.doc;
    if (!doc) return false;
    const ref = refOfServerPath(doc.content, path);
    if (ref.widgetId && this.nodeOf(ref.widgetId)) {
      this.select([ref.widgetId]);
      return true;
    }
    if (ref.dataKey && Object.prototype.hasOwnProperty.call(doc.content.Data, ref.dataKey)) {
      this.selectData(ref.dataKey);
      this.rightTab = 'data';
      return true;
    }
    return false;
  }

  get canWrite(): boolean {
    return this.session?.can.writeViews === true;
  }

  get isDirty(): boolean {
    return this.history?.isDirty() ?? false;
  }

  get errorCount(): number {
    return summarize(this.problems).errors;
  }

  get rootId(): string {
    return this.doc?.root.Properties.Id ?? '';
  }

  /** The current document (for tests and the shells). */
  get document(): ViewDocument | undefined {
    return this.doc;
  }

  /** Loads the view, the widget manifests and mounts the canvas. */
  async load(): Promise<void> {
    const api = this.apiClient;
    if (!api || !this.session || !this.view) return;
    const seq = ++this.loadSeq;
    if (!this.canWrite) {
      this.loadState = { kind: 'forbidden', message: '' };
      return;
    }
    this.loadState = { kind: 'loading', message: '' };
    this.destroyCanvas();
    mark('builder-load');
    try {
      const [detail, widgets] = await Promise.all([this.viewByNameOrId(api, this.view), api.listWidgets()]);
      mark('builder-view-and-list');
      const usable = widgets.filter((w) => w.version > 0 && w.status !== 'DEPRECATED');
      const full = await Promise.allSettled(usable.map((w) => api.getWidget(w.id)));
      mark('builder-manifests');
      if (seq !== this.loadSeq) return;
      this.manifests.clear();
      full.forEach((r, i) => {
        const w = usable[i] as WidgetSummary;
        // Alphabetical until the widget's module is loaded on the canvas; then the module's own order (adoptModuleOrder).
        if (r.status === 'fulfilled' && r.value.published) this.manifests.set(w.name, orderProperties(normalizeManifest(r.value.published.manifest, w.name)));
      });
      this.palette = usable.filter((w) => this.manifests.has(w.name));
      Object.assign(this.catalog, { realm: this.session.realm, viewType: detail.viewType,
        view: { displayName: detail.displayName, ...(detail.themeId ? { themeId: detail.themeId } : {}) } });
      this.open(detail);
      void this.loadRealmViews(seq);
      this.loadPresentationChoices();
      this.loadState = { kind: 'ready', message: '' };
      await this.updateComplete;
      await this.mountCanvas();
    } catch (e) {
      if (seq !== this.loadSeq) return;
      this.loadState = { kind: 'error', message: e instanceof ApiError && e.status === 404 ? t('b.notFound') : describeError(e) };
    }
  }

  /** The view of the route: by id, or by its name (looked up in the list; the name is unique in the realm). */
  private async viewByNameOrId(api: ViewsApi, view: string): Promise<ViewDetail> {
    if (isViewId(view)) return api.getView(view);
    const hit = (await api.listViews({ q: view })).find((v) => v.name === view);
    if (!hit) throw new ApiError(404, 'NOT_FOUND', t('views.notFound', { name: view }));
    return api.getView(hit.id);
  }

  /**
   * The realm's views for the pickers and for `NAVIGATE` (rules 18 and 21): the list first, then the parameters of
   * every view a `NAVIGATE` source names. A refused or failed list leaves the pickers as text boxes and the rules
   * without the view checks.
   */
  private async loadRealmViews(seq = this.loadSeq): Promise<void> {
    const api = this.apiClient;
    if (!api) return;
    try {
      const rows = await api.listViews({});
      if (seq !== this.loadSeq) return;
      this.realmViews = rows;
      const known: Record<string, KnownView> = {};
      for (const r of rows) known[r.name] = { viewType: r.viewType, parameters: this.catalog.views?.[r.name]?.parameters ?? {} };
      Object.assign(this.catalog, { views: known });
      await this.loadTargetParameters();
    } catch {
      if (seq === this.loadSeq) this.realmViews = undefined;
    }
  }

  private readonly targetsLoaded = new Set<string>();

  /** Reads the parameters of the views `NAVIGATE` sources name (once per view), then validates again. */
  async loadTargetParameters(): Promise<void> {
    const api = this.apiClient;
    const known = this.catalog.views as Record<string, KnownView> | undefined;
    if (!api || !known || !this.doc) return;
    const names = new Set<string>();
    for (const def of Object.values(this.doc.content.Data)) {
      const v = def.SourceType === 'NAVIGATE' ? def.Config['view'] : undefined;
      if (typeof v === 'string' && Object.prototype.hasOwnProperty.call(known, v) && !this.targetsLoaded.has(v)) names.add(v);
    }
    if (names.size === 0) return;
    await Promise.all([...names].map(async (name) => {
      this.targetsLoaded.add(name);
      const row = this.realmViews?.find((r) => r.name === name);
      if (!row) return;
      try {
        const d = await api.getView(row.id);
        known[name] = { viewType: d.viewType, parameters: d.parameters as KnownView['parameters'] };
      } catch {
        this.targetsLoaded.delete(name);
      }
    }));
    this.validateNow();
    this.requestUpdate();
  }

  /** The realm's menus for the `menu` editor (once); a refusal (403) or failure gives the text box. */
  loadMenuChoices(): void {
    if (this.menuChoices !== undefined || !this.session) return;
    this.menuChoices = 'loading';
    const nav = navigationOf(this.backend ?? runtimeBackendFor(this.session));
    nav.listMenus().then((rows) => { this.menuChoices = rows; }, () => { this.menuChoices = 'refused'; });
  }

  /**
   * Texts, themes and state definitions of the canvas (docs/presentation.md): one per builder and session. The canvas
   * shows the view's own theme (or the realm default), not the user's run-time choice; "Preview language" and
   * "Preview theme" act on it (`canvasPresentation().setLocale(.., {persist: false})`, `.setPreview(..)`).
   */
  canvasPresentation(): Presentation | undefined {
    const session = this.session;
    if (!session) return undefined;
    if (!this.presentation || this.presentationOf !== session) {
      this.presentation = new Presentation({ backend: this.backend ?? runtimeBackendFor(session), realm: session.realm });
      this.presentationOf = session;
      this.presentationUnsubscribe?.();
      const p = this.presentation;
      this.presentationUnsubscribe = p.onThemeChange(async () => {
        const instance = this.instance;
        if (instance && this.presentation === p) await instance.setTheme({ info: await p.rootTheme(this.themedView(), { userOverride: false }), apply: true });
      });
    }
    return this.presentation;
  }

  private presentation: Presentation | undefined;
  private presentationOf: Session | undefined;
  private presentationUnsubscribe: (() => void) | undefined;

  private themedView(): { themeId?: string } {
    return this.meta?.themeId ? { themeId: this.meta.themeId } : {};
  }

  /** The realm's state definition names for the columns editor and rule 23 (once per session). */
  loadStateNames(): void {
    const p = this.canvasPresentation();
    if (this.stateNames !== undefined || !p || this.stateNamesLoading) return;
    this.stateNamesLoading = true;
    void p.ready().then(() => {
      this.stateNamesLoading = false;
      if (p.states.status !== 'ready') return;
      this.stateNames = p.states.names();
      this.presentationKnowledge = { ...this.presentationKnowledge, stateNames: new Set(this.stateNames) };
      this.validateNow();
    });
  }

  private stateNamesLoading = false;

  /**
   * The realm's text keys (`default` and `system`) for the token button and rule 22: read once per builder through
   * the runtime backend; a key created from the token button is added at once.
   */
  get textKeys(): TextKeys | undefined {
    const session = this.session;
    if (!session) return undefined;
    if (!this.textKeys_ || this.textKeysOf !== session) {
      this.textKeysUnsubscribe?.();
      const keys = new TextKeys(textKeysBackendOf(this.backend ?? runtimeBackendFor(session)));
      this.textKeys_ = keys;
      this.textKeysOf = session;
      this.textKeysUnsubscribe = keys.onChange(() => {
        if (this.textKeys_ !== keys) return;
        if (keys.status === 'ready') {
          this.presentationKnowledge = { ...this.presentationKnowledge, keys: keys.keySet() };
          this.validateNow();
        }
        this.requestUpdate();
      });
    }
    return this.textKeys_;
  }

  private textKeys_: TextKeys | undefined;
  private textKeysOf: Session | undefined;
  private textKeysUnsubscribe: (() => void) | undefined;

  /** What the presentation pickers and rules 22 to 24 need: text keys, themes, state names (each once). */
  loadPresentationChoices(): void {
    void this.textKeys?.load();
    this.loadThemeChoices();
    this.loadStateNames();
  }

  /** The realm's themes for the theme pickers and rule 24 (once); a refusal or failure leaves the pickers as text. */
  loadThemeChoices(): void {
    if (this.themeChoices !== undefined || !this.session) return;
    this.themeChoices = 'loading';
    presentationOf(this.backend ?? runtimeBackendFor(this.session)).listThemes().then((rows) => {
      this.themeChoices = [...rows].sort((a, b) => (a.displayName || a.name).localeCompare(b.displayName || b.name));
      this.presentationKnowledge = { ...this.presentationKnowledge, themeIds: new Set(rows.map((r) => r.id)), themeNames: new Set(rows.map((r) => r.name)) };
      this.validateNow();
    }, () => { this.themeChoices = 'refused'; });
  }

  /** The locales the "Preview language" picker offers (the canvas's localizer, `default` first). */
  get previewLocales(): string[] {
    return this.canvasPresentation()?.localizer.locales() ?? ['default'];
  }

  /**
   * The canvas's `Location.title` (a layout's title widget binds it): the view's display name with its `[[key]]`
   * tokens resolved in the preview language, as the run page shows it.
   */
  syncLocationTitle(): void {
    const instance = this.instance;
    const meta = this.meta;
    if (!instance || !meta) return;
    instance.setLocation({ view: meta.name, params: {}, title: this.displayText(meta.displayName ?? '') });
  }

  /** "Preview language": switches the canvas only (`persist: false`); the fields' resolved texts follow. */
  async setPreviewLocale(locale: string): Promise<void> {
    this.previewLocale = locale;
    const p = this.canvasPresentation();
    if (!p) return;
    try {
      await p.ready();
      await p.setLocale(locale || p.initialLocale, { persist: false });
    } catch (e) {
      this.announce(describeError(e), true);
    }
    this.syncLocationTitle();
    this.requestUpdate();
    this.announce(t('b.previewLocaleSet', { locale: locale || t('b.previewDefault') }));
  }

  /** "Preview theme": a stored theme on the canvas only ('' = the view's own theme); never stored. */
  async setPreviewTheme(name: string): Promise<void> {
    this.previewTheme = name;
    const p = this.canvasPresentation();
    if (!p) return;
    await p.setPreview(name ? { name } : null);
    this.announce(t('b.previewThemeSet', { theme: name || t('b.previewViewTheme') }));
  }

  /** A text with `[[key]]` tokens as the canvas shows it in the preview language; undefined for text without tokens. */
  resolvedText(text: string): string | undefined {
    if (!text.includes('[[')) return undefined;
    const p = this.canvasPresentation();
    return p ? p.localizer.resolve(text) : undefined;
  }

  /**
   * A view's display name as a label of the builder's chrome (header, view pickers): its `[[key]]` tokens resolved in
   * the preview language (an unknown key shows the key); editable fields keep the raw text.
   */
  displayText(text: string): string {
    return this.resolvedText(text) ?? text;
  }

  /**
   * Services of the canvas widgets (docs/widgets.md, docs/navigation.md, "`menu-nav`"): navigation is a stand-in that records
   * the call (nothing navigates inside the builder); `menus.effective` is real, so a menu widget shows the menu.
   */
  private canvasServices(): WidgetServices {
    const backend = this.backend ?? (this.session ? runtimeBackendFor(this.session) : undefined);
    this.menuCache ??= backend ? new MenuCache(navigationOf(backend)) : undefined;
    const cache = this.menuCache;
    return {
      navigation: standInNavigation((what) => {
        console.info(`[view-studio] ${what}`);
        this.announce(t('b.navigationRecorded', { what }));
      }, { view: this.meta?.name ?? '', params: {} }),
      ...(cache ? { menus: { effective: (name: string) => cache.effective(name) } } : {}),
    };
  }

  private menuCache: MenuCache | undefined;

  /** Takes a view from the server as the new state (open, reload after a conflict). */
  private open(detail: ViewDetail): void {
    const doc = ViewDocument.from(detail.content, { catalog: this.catalog, parameters: detail.parameters as ParameterDefs });
    this.meta = detail;
    this.history = new History<EntryState>(doc, {}, { selection: [] });
    this.doc = doc;
    this.selection = [];
    this.selectedData = undefined;
    this.expandedData = new Set();
    this.serverProblems = [];
    this.dependencyKnowledge = undefined;
    this.validateNow();
    void this.loadDependencies();
  }

  private get stage(): HTMLElement | null {
    return this.renderRoot.querySelector('.stage');
  }

  get scroller(): HTMLElement | null {
    return this.renderRoot.querySelector('.scroller');
  }

  get sizer(): HTMLElement | null {
    return this.renderRoot.querySelector('.sizer');
  }

  get overlayElement(): HTMLElement | null {
    return this.renderRoot.querySelector('.overlay');
  }

  /** The canvas instance (tests). */
  get canvasInstance(): ViewInstance | undefined {
    return this.instance;
  }

  private canvasPresentationOptions(): Pick<ViewLoadOptions, 'presentation' | 'theming'> {
    const p = this.canvasPresentation();
    if (!p) return {};
    return { presentation: p, theming: async () => ({ info: await p.rootTheme(this.themedView(), { userOverride: false }), apply: true }) };
  }

  private async mountCanvas(): Promise<void> {
    const stage = this.stage;
    const doc = this.doc;
    if (!stage || !doc || !this.session) return;
    const seq = ++this.mountSeq;
    this.canvasError = '';
    try {
      const instance = await ViewInstance.load({
        session: this.session,
        definition: { content: doc.content, parameters: doc.parameters, id: this.meta?.id ?? '', name: this.meta?.name ?? '' },
        host: stage,
        mode: 'builder',
        liveData: this.liveData,
        // A layout is shown as it runs: it fills the frame, the slot takes the remaining height (docs/navigation.md, "`view-slot`").
        ...(this.isLayout ? { fill: true } : {}),
        backend: this.backend ?? runtimeBackendFor(this.session),
        services: this.canvasServices(),
        location: { view: this.meta?.name ?? '', params: {}, title: this.displayText(this.meta?.displayName ?? '') },
        ...this.canvasPresentationOptions(),
      });
      if (seq !== this.mountSeq || !this.isConnected) {
        instance.destroy();
        return;
      }
      this.instance = instance;
      // The canvas's texts are there now: the labels resolved with them (the header's display name) render again,
      // and the layout's title (`Location.title`) shows the display name resolved, not its `[[key]]`.
      this.requestUpdate();
      this.syncLocationTitle();
      void this.canvasPresentation()?.ready().then(() => { if (this.instance === instance) this.syncLocationTitle(); }, () => undefined);
      mark('builder-canvas');
      this.applyInteract();
      this.adoptModuleOrder();
      // Edits made while the canvas loaded.
      if (this.doc !== doc) this.syncCanvas();
      this.reapplySamples();
      this.observeNodes();
      this.measureContent();
      this.scheduleOverlay();
    } catch (e) {
      if (isAbortError(e)) return;
      this.canvasError = describeError(e);
    }
  }

  private destroyCanvas(): void {
    this.mountSeq++;
    this.menuCache?.close();
    this.menuCache = undefined;
    this.instance?.destroy();
    this.instance = undefined;
    this.pendingDoc = undefined;
  }

  /** Sends the current document to the canvas (serialised: one update at a time, the latest wins). */
  private syncCanvas(): void {
    const inst = this.instance;
    if (!inst || !this.doc) return;
    this.pendingDoc = this.doc;
    if (this.updating) return;
    this.updating = (async () => {
      while (this.pendingDoc && this.instance === inst && !inst.destroyed) {
        const d = this.pendingDoc;
        this.pendingDoc = undefined;
        try {
          await inst.update(d.content, d.parameters);
        } catch (e) {
          if (!isAbortError(e)) this.announce(describeError(e), true);
        }
        this.reapplySamples();
      }
      this.updating = undefined;
      this.adoptModuleOrder();
      this.observeNodes();
      this.measureContent();
      this.scheduleOverlay();
    })();
  }

  /**
   * Puts the properties of every widget type on the canvas into the order of its module's own manifest literal
   * (the author's order; the manifest JSON from the API comes in the database's key order).
   */
  private adoptModuleOrder(): void {
    const inst = this.instance;
    if (!inst) return;
    let changed = false;
    for (const type of new Set(inst.nodes().map((n) => n.type))) {
      const loaded = inst.manifestOf(type);
      const current = this.manifests.get(type);
      if (!loaded || !current) continue;
      const order = Object.keys(loaded.properties);
      if (Object.keys(current.properties).join('\u0000') === order.join('\u0000')) continue;
      this.manifests.set(type, orderProperties(current, order));
      changed = true;
    }
    if (changed) this.requestUpdate();
  }

  /** Resolves when the canvas shows the current document and no flush is pending (tests). */
  async whenCanvasIdle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
      await this.updateComplete;
      if (this.updating) await this.updating;
      if (this.instance) await this.instance.whenIdle();
    }
  }

  private reapplySamples(): void {
    const inst = this.instance;
    if (!inst || this.liveData) return;
    for (const [key, test] of Object.entries(this.tests)) {
      if (!this.doc?.content.Data[key]) continue;
      for (const [name, value] of Object.entries(test.outputs)) inst.setSampleValue('Data', key, name, value);
    }
  }

  private applyInteract(): void {
    const stage = this.stage;
    if (stage) stage.inert = !this.interact;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Commands

  /** Status messages go to the top bar's aria-live region. */
  announce(text: string, isError = false): void {
    this.liveIsError = isError;
    this.announcer.announce(text);
  }

  /** Records a command result (one undo entry) and shows it; refused results are announced. */
  apply(result: CommandResult, selection?: string[]): boolean {
    if (!this.history) return false;
    if (result.error) {
      this.announce(result.error.message, true);
      return false;
    }
    if (!result.changed) return false;
    const sel = (selection ?? this.selection).filter((id) => result.document.content && this.nodeExists(result.document, id));
    this.history.record(result, { selection: sel });
    this.selection = sel;
    if (sel.length) this.selectedData = undefined;
    this.setDoc(result.document);
    if (result.removed && (result.removed.bindings.length || result.removed.events.length) && result.label.startsWith('Delete')) {
      this.announce(t('b.deletedCascade', { label: result.label, bindings: result.removed.bindings.length, events: result.removed.events.length }));
    }
    return true;
  }

  /** Several commands as one undo entry: each step gets the document of the previous one. */
  compose(label: string, first: CommandResult, ...steps: Array<(d: ViewDocument) => CommandResult>): CommandResult {
    let r = first;
    if (r.error) return r;
    let changed = r.changed;
    const created = r.created;
    for (const step of steps) {
      const n = step(r.document);
      if (n.error) return { ...n, document: first.document, changed: false };
      if (n.changed) {
        r = n;
        changed = true;
      }
    }
    const out: CommandResult = { ...r, label, changed };
    delete out.mergeKey;
    if (created) out.created = created;
    return out;
  }

  private nodeExists(doc: ViewDocument, id: string): boolean {
    const stack: WidgetNode[] = [doc.root];
    while (stack.length) {
      const n = stack.pop() as WidgetNode;
      if (n.Properties.Id === id) return true;
      stack.push(...n.Widgets);
    }
    return false;
  }

  private setDoc(doc: ViewDocument): void {
    this.doc = doc;
    if (this.selectedData !== undefined && !doc.content.Data[this.selectedData]) this.selectedData = undefined;
    this.scheduleValidate();
    this.syncCanvas();
  }

  undo(): void {
    const d = this.history?.undo();
    if (!d) return;
    this.restoreSelection(d);
    this.setDoc(d);
    this.announce(t('b.undone'));
  }

  redo(): void {
    const d = this.history?.redo();
    if (!d) return;
    this.restoreSelection(d);
    this.setDoc(d);
    this.announce(t('b.redone'));
  }

  goToHistory(index: number): void {
    const d = this.history?.goTo(index);
    this.historyOpen = false;
    if (!d) return;
    this.restoreSelection(d);
    this.setDoc(d);
  }

  private restoreSelection(d: ViewDocument): void {
    this.selection = (this.history?.state?.selection ?? []).filter((id) => this.nodeExists(d, id));
    if (this.selection.length) this.selectedData = undefined;
  }

  private scheduleValidate(): void {
    if (this.validateTimer !== undefined) clearTimeout(this.validateTimer);
    this.validateTimer = setTimeout(() => {
      this.validateTimer = undefined;
      this.validateNow();
    }, VALIDATE_DELAY_MS);
  }

  /** Runs the validator now (it also runs debounced after every command). */
  validateNow(): ValidationResult[] {
    if (this.validateTimer !== undefined) clearTimeout(this.validateTimer);
    this.validateTimer = undefined;
    this.problems = this.doc ? validate(this.doc, this.catalog) : [];
    return this.problems;
  }

  // ------------------------------------------------------------------------------------------------- structure helpers

  manifestFor(type: string): WidgetManifest | undefined {
    return manifestOf(this.catalog, type) ?? this.instance?.manifestOf(type);
  }

  nodeOf(id: string): WidgetNode | undefined {
    if (!this.doc) return undefined;
    const stack: WidgetNode[] = [this.doc.root];
    while (stack.length) {
      const n = stack.pop() as WidgetNode;
      if (n.Properties.Id === id) return n;
      stack.push(...n.Widgets);
    }
    return undefined;
  }

  parentOf(id: string): WidgetNode | undefined {
    if (!this.doc) return undefined;
    const stack: WidgetNode[] = [this.doc.root];
    while (stack.length) {
      const n = stack.pop() as WidgetNode;
      if (n.Widgets.some((c) => c.Properties.Id === id)) return n;
      stack.push(...n.Widgets);
    }
    return undefined;
  }

  isContainer(id: string): boolean {
    const n = this.nodeOf(id);
    return !!n && this.manifestFor(n.Properties.Type)?.isContainer === true;
  }

  kindOfContainer(id: string | undefined): LayoutKind {
    if (id === undefined) return 'other';
    const n = this.nodeOf(id);
    const m = n ? this.manifestFor(n.Properties.Type) : undefined;
    return layoutKindOf(m);
  }

  directionOf(id: string): Direction {
    const n = this.nodeOf(id);
    const m = n ? this.manifestFor(n.Properties.Type) : undefined;
    const v = n?.Properties['Direction'] ?? m?.properties['Direction']?.defaultValue;
    return v === 'row' ? 'row' : 'column';
  }

  /** Name of a node for messages: "the page" for the root, else its `DisplayLabel`, else the widget's display name. */
  displayNameOf(id: string): string {
    if (id === this.rootId) return t('b.thePage');
    const n = this.nodeOf(id);
    const l = n?.Properties['DisplayLabel'];
    if (typeof l === 'string' && l.trim()) return l;
    return (n ? this.manifestFor(n.Properties.Type)?.displayName : undefined) ?? id;
  }

  /** Display name of a node: its `DisplayLabel`, else its id. */
  labelOf(id: string): string {
    const n = this.nodeOf(id);
    const l = n?.Properties['DisplayLabel'];
    return typeof l === 'string' && l.trim() ? l : id;
  }

  /** Where "Add to selected container" and paste put widgets: the selected container, else after the selected widget. */
  insertionPoint(): { parentId: string; index?: number } {
    const id = this.selection.length === 1 ? this.selection[0] as string : undefined;
    if (!id || !this.doc) return { parentId: this.rootId };
    if (this.isContainer(id)) return { parentId: id };
    const parent = this.parentOf(id);
    if (!parent) return { parentId: this.rootId };
    return { parentId: parent.Properties.Id, index: parent.Widgets.findIndex((c) => c.Properties.Id === id) + 1 };
  }

  // ------------------------------------------------------------------------------------------------- edit operations

  /**
   * Selects widgets. There is one selection in the builder: widgets on the canvas and in the Explorer, or one data
   * source (`selectData`); selecting one clears the other.
   */
  select(ids: string[], focusPanel = false): void {
    this.selection = ids.filter((id) => this.nodeOf(id));
    this.selectedData = undefined;
    this.bindPopover = undefined;
    if (focusPanel && this.selection.length) this.rightTab = 'properties';
  }

  /** Selects a data source (clears the widget selection) and opens its card in the Data tab. */
  selectData(key: string | undefined, openCard = true): void {
    this.selectedData = key !== undefined && this.doc?.content.Data[key] ? key : undefined;
    if (this.selectedData === undefined) return;
    this.selection = [];
    this.bindPopover = undefined;
    if (openCard && !this.expandedData.has(this.selectedData)) this.expandedData = new Set([...this.expandedData, this.selectedData]);
  }

  /** Opens or closes the card of a data source in the Data tab (opening selects it). */
  toggleDataCard(key: string): void {
    const next = new Set(this.expandedData);
    if (next.has(key)) {
      next.delete(key);
      this.expandedData = next;
      return;
    }
    this.selectData(key);
  }

  /** What "only the selection" filters to, for titles and labels; undefined without a selection. */
  selectionText(): string | undefined {
    if (this.selectedData !== undefined) return t('b.selectionSource', { key: this.selectedData });
    if (this.selection.length === 1) return this.displayNameOf(this.selection[0] as string);
    if (this.selection.length > 1) return t('b.selectionWidgets', { count: this.selection.length });
    return undefined;
  }

  /** "Add to selected container" (palette, keyboard alternative of a drag). */
  addWidget(type: string, parentId?: string, index?: number): string | undefined {
    if (!this.doc) return undefined;
    const at = parentId === undefined ? this.insertionPoint() : { parentId, index };
    const m = this.manifestFor(type);
    const kind = this.kindOfContainer(at.parentId);
    const props = dropDefaults(m, kind, this.directionOf(at.parentId));
    if (kind === 'absolute') Object.assign(props, { Left: SNAP * 2, Top: SNAP * 2 });
    const r = this.doc.addWidget(type, at.parentId, at.index, props);
    const id = r.created?.[0];
    if (!this.apply(r, id ? [id] : undefined)) return undefined;
    this.announce(t('b.added', { name: m?.displayName ?? type, parent: this.displayNameOf(at.parentId) }));
    this.rightTab = 'properties';
    if (id) this.revealNode(id);
    return id;
  }

  deleteSelection(): void {
    if (!this.doc) return;
    const ids = this.selection.filter((id) => id !== this.rootId);
    if (ids.length === 0) {
      if (this.selection.includes(this.rootId)) this.announce(t('b.rootFixed'), true);
      return;
    }
    const parent = ids.length === 1 ? this.parentOf(ids[0] as string)?.Properties.Id : undefined;
    this.apply(this.doc.removeWidgets(ids), parent ? [parent] : []);
  }

  copySelection(): boolean {
    if (!this.doc) return false;
    const ids = this.selection.filter((id) => id !== this.rootId);
    if (ids.length === 0) return false;
    const r = this.doc.copy(ids);
    if (r.error || !r.clipboard) {
      this.announce(r.error?.message ?? '', true);
      return false;
    }
    clipboard = r.clipboard;
    try { void navigator.clipboard?.writeText(JSON.stringify(r.clipboard)).catch(() => undefined); } catch { /* not allowed */ }
    this.announce(t('b.copied', { count: r.clipboard.widgets.length }));
    return true;
  }

  get canPaste(): boolean {
    return clipboard?.format === CLIPBOARD_FORMAT;
  }

  paste(): void {
    if (!this.doc || !clipboard) {
      this.announce(t('b.clipboardEmpty'), true);
      return;
    }
    const at = this.insertionPoint();
    const r = this.doc.paste(clipboard, at.parentId, at.index);
    this.apply(r, r.created);
  }

  duplicateSelection(): void {
    if (!this.doc) return;
    const ids = this.selection.filter((id) => id !== this.rootId);
    if (ids.length === 0) return;
    const r = this.doc.duplicate(ids);
    this.apply(r, r.created);
  }

  setProperty(id: string, name: string, value: unknown): void {
    if (!this.doc) return;
    this.apply(this.doc.setProperty(id, name, value));
  }

  setLayout(id: string, patch: Record<string, unknown>): void {
    if (!this.doc) return;
    this.apply(this.doc.setLayout(id, patch));
  }

  /** Moves a widget (Explorer "Move up / down / into / out", tree drag); layout properties of the old parent kind go. */
  moveWidget(id: string, parentId: string, index?: number, layout: Record<string, unknown> = {}): boolean {
    if (!this.doc) return false;
    const node = this.nodeOf(id);
    if (!node) return false;
    const kind = this.kindOfContainer(parentId);
    const cleanup = { ...layoutCleanup(node.Properties, kind), ...layout };
    const r = this.compose(t('b.moveLabel', { id }), this.doc.moveWidget(id, parentId, index),
      (d) => (Object.keys(cleanup).length ? d.setLayout(id, cleanup) : { document: d, changed: false, label: '' }));
    return this.apply(r, [id]);
  }

  moveSelected(direction: 'up' | 'down' | 'into' | 'out'): void {
    const id = this.selection.length === 1 ? this.selection[0] as string : undefined;
    if (!id || id === this.rootId) return;
    const parent = this.parentOf(id);
    if (!parent) return;
    const index = parent.Widgets.findIndex((c) => c.Properties.Id === id);
    const pid = parent.Properties.Id;
    if (direction === 'up' && index > 0) this.moveWidget(id, pid, index - 1);
    else if (direction === 'down' && index < parent.Widgets.length - 1) this.moveWidget(id, pid, index + 1);
    else if (direction === 'into') {
      const prev = parent.Widgets[index - 1];
      if (prev && this.isContainer(prev.Properties.Id)) this.moveWidget(id, prev.Properties.Id);
      else this.announce(t('b.noContainerBefore'), true);
    } else if (direction === 'out') {
      const grand = this.parentOf(pid);
      if (!grand) { this.announce(t('b.alreadyTop'), true); return; }
      this.moveWidget(id, grand.Properties.Id, grand.Widgets.findIndex((c) => c.Properties.Id === pid) + 1);
    }
  }

  /** Arrow keys on the canvas: nudges widgets in an absolute container by 1 px (Shift: 8 px). */
  nudge(dx: number, dy: number): boolean {
    if (!this.doc) return false;
    const ids = this.selection.filter((id) => id !== this.rootId && this.kindOfContainer(this.parentOf(id)?.Properties.Id) === 'absolute');
    if (ids.length === 0) return false;
    let first: CommandResult | undefined;
    const steps: Array<(d: ViewDocument) => CommandResult> = [];
    for (const id of ids) {
      const p: Record<string, unknown> = this.nodeOf(id)?.Properties ?? {};
      const patch = { Left: Math.max(0, Number(p['Left'] ?? 0) + dx), Top: Math.max(0, Number(p['Top'] ?? 0) + dy) };
      if (!first) first = this.doc.setLayout(id, patch);
      else steps.push((d) => d.setLayout(id, patch));
    }
    const r = this.compose(t('b.nudgeLabel'), first as CommandResult, ...steps);
    r.mergeKey = `nudge:${ids.join(',')}`;
    return this.apply(r);
  }

  addDataSource(key: string, type: SourceType, config: Record<string, unknown> = {}): boolean {
    if (!this.doc) return false;
    const d = this.catalog.dataSourceTypes[type];
    const ok = this.apply(this.doc.addDataSource(key, {
      SourceType: type, Config: config, AutoLoad: d.autoExecute, LiveWebSocket: d.live, RefreshIntervalSec: 0, Parameters: {},
    }));
    if (ok) {
      this.selectData(key);
      this.rightTab = 'data';
      this.announce(t('b.sourceAdded', { key }));
    }
    return ok;
  }

  updateDataSource(key: string, patch: Parameters<ViewDocument['updateDataSource']>[1]): void {
    if (!this.doc) return;
    if (this.apply(this.doc.updateDataSource(key, patch)) && this.doc.content.Data[key]?.SourceType === 'NAVIGATE') void this.loadTargetParameters();
  }

  removeDataSource(key: string): void {
    if (!this.doc) return;
    if (this.apply(this.doc.removeDataSource(key))) {
      const tests = { ...this.tests };
      delete tests[key];
      this.tests = tests;
      this.announce(t('b.sourceRemoved', { key }));
    }
  }

  setParameters(defs: ParameterDefs): boolean {
    if (!this.doc) return false;
    const r = this.doc.setParameters(defs);
    if (r.error) {
      this.announce(r.error.message, true);
      return false;
    }
    this.apply(r);
    return true;
  }

  /**
   * Adds a binding (the replaced one is reported). Returns false when refused. The UI asks before replacing (see
   * `Candidate.boundBy`).
   */
  addBinding(b: NewBinding): boolean {
    if (!this.doc) return false;
    const r = this.doc.addBinding(b);
    if (!this.apply(r)) return false;
    this.announce(r.replaced ? t('b.bindingReplaced', { target: `${b.TargetId}.${b.TargetProperty}` })
      : t('b.bindingAdded', { source: `${b.SourceId}.${b.SourceProperty}`, target: `${b.TargetId}.${b.TargetProperty}` }));
    return true;
  }

  removeBinding(id: string): void {
    if (this.doc) this.apply(this.doc.removeBinding(id));
  }

  addEvent(e: NewEvent): boolean {
    if (!this.doc) return false;
    const r = this.doc.addEvent(e);
    if (!this.apply(r)) return false;
    this.announce(t('b.eventAdded', { trigger: `${e.TriggerId}.${e.TriggerEvent}`, handler: `${e.HandlerId}.${e.HandlerService}` }));
    return true;
  }

  removeEvent(id: string): void {
    if (this.doc) this.apply(this.doc.removeEvent(id));
  }

  // ------------------------------------------------------------------------------------------------- data source test

  /** Known fields of a dragged value (for sub paths), with their base types when known. */
  fieldInfoFor(v: ValueDrag): FieldInfo[] {
    if (!this.doc) return [];
    return knownFieldInfo(this.doc, this.catalog, v.area, v.id, v.property, this.samples(), this.loadedFields());
  }

  /** Names of the known fields of a dragged value. */
  fieldsFor(v: ValueDrag): string[] {
    return this.fieldInfoFor(v).map((f) => f.name);
  }

  /** The ways to read a dragged value: the whole value and every known field (popover and dialog). */
  pathOptionsFor(v: ValueDrag): PathOption[] {
    return pathOptions(v, this.fieldInfoFor(v));
  }

  /**
   * The known fields of a widget's table property for its column editor (the same fields as the bind popover: the
   * bound source's Test result, its declared or loaded attribute names), and the source "Load fields" would read.
   */
  columnFieldsOf(id: string, property: string): { fields: FieldInfo[]; loadKey: string | undefined; rows: unknown[] | undefined } {
    const drag: ValueDrag = { kind: 'value', area: 'UI', id, property, baseType: 'DATATABLE', label: `${id}.${property}` };
    // The rows of the last Test of the data source output bound to it as a whole (for the automatic columns).
    const feed = this.doc?.content.DataBindings.find((x) => x.TargetArea === 'UI' && x.TargetId === id && x.TargetProperty === property
      && x.SourceArea === 'Data' && !x.SourceProperty.includes('.'));
    const sample = feed ? this.tests[feed.SourceId]?.outputs[feed.SourceProperty] : undefined;
    return { fields: this.fieldInfoFor(drag), loadKey: this.loadableSource(drag), rows: Array.isArray(sample) ? sample : undefined };
  }

  /** Fields loaded with "Load fields", by data source key. */
  loadedFields(): LoadedFields {
    const out: Record<string, FieldInfo[]> = {};
    for (const [key, l] of Object.entries(this.fieldLoads)) if (l.state === 'done') out[key] = l.fields;
    return out;
  }

  /**
   * The `ASSET_ATTRIBUTES` source whose attribute names "Load fields" would add for a dragged value: its `values`
   * or `live` output, or a widget whose table is fed from one of them. Undefined when the builder cannot find the
   * asset (no asset id, no asset query behind it).
   */
  loadableSource(v: ValueDrag): string | undefined {
    const doc = this.doc;
    if (!doc) return undefined;
    const isLoadable = (key: string, property: string): boolean => {
      const type = doc.content.Data[key]?.SourceType;
      // An asset query: its first row (the query run once with a limit of 1) names the row fields.
      if (type === 'ASSET_QUERY') return property === 'rows';
      return type === 'ASSET_ATTRIBUTES' && (property === 'values' || property === 'live') && !!assetOriginOf(doc, key, this.tests[key]?.inputs);
    };
    if (v.area === 'Data') return isLoadable(v.id, v.property) ? v.id : undefined;
    if (v.area !== 'UI') return undefined;
    const feed = doc.content.DataBindings.find((b) => b.TargetArea === 'UI' && b.TargetId === v.id && b.SourceArea === 'Data'
      && isLoadable(b.SourceId, b.SourceProperty));
    return feed?.SourceId;
  }

  /**
   * "Load fields": reads the attribute names (and types) of the asset an `ASSET_ATTRIBUTES` source would show, with
   * the user's session: its configured or test asset id, or the first asset of the asset query its `assetId` comes
   * from (the query's last test result, else the query run once with a limit of 1). Cached for the builder's life.
   */
  async loadFields(key: string): Promise<void> {
    const doc = this.doc;
    const session = this.session;
    if (!doc || !session) return;
    const set = (l: FieldLoad): void => { this.fieldLoads = { ...this.fieldLoads, [key]: l }; };
    const prev = this.fieldLoads[key];
    const def = doc.content.Data[key];
    if (def?.SourceType === 'ASSET_QUERY') {
      // The row fields the query gives (descriptor fields and the attribute columns), from one row with its types.
      set({ state: 'loading', fields: prev?.fields ?? [], asset: prev?.asset ?? '', message: '', query: true });
      try {
        const run = await this.runSource(key, { ...def, Config: { ...def.Config, limit: 1 } }, this.tests[key]?.inputs ?? {});
        if (run.error) throw new Error(run.error);
        const rows = Array.isArray(run.outputs['rows']) ? run.outputs['rows'] as unknown[] : [];
        if (rows.length === 0) throw new Error(t('b.loadFieldsEmpty', { key }));
        const first = rows[0] as Record<string, unknown>;
        const asset = typeof first['name'] === 'string' && first['name'] ? first['name'] : String(first['id'] ?? key);
        const fields = fieldInfoOfValue(rows, 'DATATABLE');
        set({ state: 'done', fields, asset, message: '', query: true });
        this.announce(t('b.queryFieldsLoaded', { count: fields.length, asset }));
      } catch (e) {
        const message = describeError(e);
        set({ state: 'error', fields: prev?.fields ?? [], asset: prev?.asset ?? '', message, query: true });
        this.announce(message, true);
      }
      return;
    }
    const origin = assetOriginOf(doc, key, this.tests[key]?.inputs);
    if (!origin) {
      set({ state: 'error', fields: prev?.fields ?? [], asset: '', message: t('b.loadFieldsNoAsset') });
      return;
    }
    set({ state: 'loading', fields: prev?.fields ?? [], asset: prev?.asset ?? '', message: '' });
    try {
      const assetId = origin.kind === 'asset' ? origin.assetId : await this.firstAssetOf(origin.key);
      if (!assetId) throw new Error(t('b.loadFieldsEmpty', { key: origin.kind === 'query' ? origin.key : key }));
      const backend = this.backend ?? runtimeBackendFor(session);
      // The platform's asset read on the sign-in realm's path (a super user reads any realm's asset there).
      const answer = await backend.request('GET', `/api/${encodeURIComponent(signInRealmOf(session))}/asset/${encodeURIComponent(assetId)}`, undefined);
      if (answer.status >= 400) throw new Error(t('b.loadFieldsHttp', { status: answer.status }));
      const fields = attributeFieldsOf(answer.body);
      const body = answer.body as { name?: unknown } | undefined;
      const asset = typeof body?.name === 'string' && body.name ? body.name : assetId;
      set({ state: 'done', fields, asset, message: '' });
      this.announce(t('b.fieldsLoaded', { count: fields.length, asset }));
    } catch (e) {
      const message = describeError(e);
      set({ state: 'error', fields: prev?.fields ?? [], asset: prev?.asset ?? '', message });
      this.announce(message, true);
    }
  }

  /** Id of the first asset of an asset query: from its last test result, else from one run with a limit of 1. */
  private async firstAssetOf(key: string): Promise<string | undefined> {
    const idOf = (rows: unknown): string | undefined => {
      const first = Array.isArray(rows) ? rows[0] as Record<string, unknown> | undefined : undefined;
      return first && typeof first['id'] === 'string' ? first['id'] : undefined;
    };
    const tested = idOf(this.tests[key]?.outputs['rows']);
    if (tested) return tested;
    const def = this.doc?.content.Data[key];
    if (!def) return undefined;
    const run = await this.runSource(key, { ...def, Config: { ...def.Config, limit: 1 } }, this.tests[key]?.inputs ?? {});
    if (run.error) throw new Error(run.error);
    return idOf(run.outputs['rows']);
  }

  samples(): SampleOutputs {
    const out: Record<string, Record<string, unknown>> = {};
    for (const [key, test] of Object.entries(this.tests)) out[key] = test.outputs;
    if (this.liveData && this.instance && this.doc) {
      for (const [key, def] of Object.entries(this.doc.content.Data)) {
        const d = this.catalog.dataSourceTypes[def.SourceType];
        if (!d) continue;
        const values: Record<string, unknown> = { ...(out[key] ?? {}) };
        for (const o of d.outputs) {
          const v = this.instance.valueOf('Data', key, o.name);
          if (v !== undefined && v !== null) values[o.name] = v;
        }
        out[key] = values;
      }
    }
    return out;
  }

  setTestInput(key: string, name: string, value: string): void {
    const cur = this.tests[key] ?? { running: false, error: '', at: 0, outputs: {}, inputs: {} };
    this.tests = { ...this.tests, [key]: { ...cur, inputs: { ...cur.inputs, [name]: value } } };
  }

  /** Inputs a test run needs that have no value in the configuration (they are asked in the Data panel). */
  testInputsOf(key: string): string[] {
    const def = this.doc?.content.Data[key];
    if (!def) return [];
    const literals = def.Config['params'] !== null && typeof def.Config['params'] === 'object' ? def.Config['params'] as Record<string, unknown> : {};
    return parametersOf(def, this.catalog.dataSourceTypes, this.catalog.views)
      .filter((p) => p.required || p.name === 'value')
      .filter((p) => {
        const v = def.Parameters?.[p.name] ?? (p.config ? def.Config[p.config] : undefined) ?? (p.literal ? literals[p.literal] : undefined);
        return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
      })
      .map((p) => p.name);
  }

  /**
   * "Test": executes the data source once with the user's session and shows its outputs; the outputs become sample
   * values on the canvas (bindings deliver them), and their fields are offered as sub paths.
   */
  async testSource(key: string, confirmed = false): Promise<void> {
    const def = this.doc?.content.Data[key];
    if (!def || !this.session) return;
    if (def.SourceType === 'ATTRIBUTE_WRITE' && !confirmed) {
      this.dialog = { kind: 'confirm-write', key };
      return;
    }
    const prev = this.tests[key] ?? { running: false, error: '', at: 0, outputs: {}, inputs: {} };
    this.tests = { ...this.tests, [key]: { ...prev, running: true, error: '' } };
    const { outputs, error } = await this.runSource(key, def, prev.inputs);
    const cur = this.tests[key] ?? prev;
    this.tests = { ...this.tests, [key]: { ...cur, running: false, error, at: Date.now(), outputs } };
    if (!this.liveData) for (const [name, value] of Object.entries(outputs)) this.instance?.setSampleValue('Data', key, name, value);
    this.announce(error ? t('b.testError', { key, error }) : t('b.testDone', { key }), !!error);
  }

  /** Executes a data source once with the user's session (Test, Load fields); never writes into the canvas. */
  private async runSource(key: string, def: NonNullable<ViewDocument['content']['Data'][string]>, inputs: Readonly<Record<string, string>>):
    Promise<{ outputs: Record<string, unknown>; error: string }> {
    const outputs: Record<string, unknown> = {};
    let error = '';
    if (!this.session) return { outputs, error: t('b.testFailed') };
    const backend = this.backend ?? runtimeBackendFor(this.session);
    const scope = new Scope();
    const source = createDataSource(key, def as unknown as DataSourceDefinition, {
      realm: this.session.realm,
      // On a target realm the platform requests go to the sign-in realm's path (DataSourceHost.signInRealm).
      ...(this.session.signInRealm !== undefined ? { signInRealm: this.session.signInRealm } : {}),
      scope,
      request: (method, url, body, signal) => backend.request(method, url, body, signal),
      write: (output, value) => { outputs[output] = value; },
      emit: (event, payload) => {
        if (event === 'Failed') error = String((payload as { error?: unknown } | undefined)?.error ?? t('b.testFailed'));
      },
      socket: () => undefined,
      isHidden: () => false,
      now: () => Date.now(),
      warn: () => undefined,
      navigation: this.canvasServices().navigation as NonNullable<WidgetServices['navigation']>,
    });
    try {
      source.init();
      for (const [name, value] of Object.entries(inputs)) {
        if (value.trim() !== '') source.setParameter(name, name === 'value' ? parseLoose(value) : value.trim());
      }
      const missing = this.testInputsOf(key).filter((n) => n !== 'value' && !(inputs[n] ?? '').trim());
      await source.execute();
      if (!error && missing.length) error = t('b.testNeeds', { names: missing.join(', ') });
    } catch (e) {
      error = describeError(e);
    } finally {
      source.destroy();
      scope.close();
    }
    return { outputs, error };
  }

  /** Assets of the last test run of any asset query (for the "pick from test result" helper of asset id fields). */
  assetChoices(): Array<{ id: string; name: string }> {
    const out: Array<{ id: string; name: string }> = [];
    for (const [key, test] of Object.entries(this.tests)) {
      if (this.doc?.content.Data[key]?.SourceType !== 'ASSET_QUERY') continue;
      const rows = test.outputs['rows'];
      if (!Array.isArray(rows)) continue;
      for (const r of rows.slice(0, 300)) {
        if (r && typeof r === 'object' && typeof (r as Record<string, unknown>)['id'] === 'string') {
          const row = r as Record<string, unknown>;
          if (!out.some((x) => x.id === row['id'])) out.push({ id: row['id'] as string, name: String(row['name'] ?? row['id']) });
        }
      }
    }
    return out;
  }

  // ------------------------------------------------------------------------------------------------- save, publish, run

  /** Saves the document (`PUT /views/{id}` with the revision). Allowed with validator errors. */
  async save(): Promise<boolean> {
    const api = this.apiClient;
    const meta = this.meta;
    const doc = this.doc;
    if (!api || !meta || !doc || !this.history || this.busy) return false;
    this.busy = 'save';
    try {
      const saved = await api.updateView(meta.id, { revision: meta.revision, content: doc.content, parameters: doc.parameters });
      this.meta = { ...saved };
      this.history.markSaved(doc);
      this.serverProblems = [];
      this.requestUpdate();
      void this.loadDependencies();
      this.announce(t('b.saved'));
      this.dispatchEvent(new CustomEvent('vs-view-saved', { detail: { view: saved }, bubbles: true, composed: true }));
      return true;
    } catch (e) {
      await this.writeFailed(e, 'save');
      return false;
    } finally {
      this.busy = undefined;
    }
  }

  /** Publishes (saves first when there are unsaved changes). Refused while the validator reports errors. */
  async publish(): Promise<boolean> {
    const api = this.apiClient;
    if (!api || !this.meta || !this.doc || this.busy) return false;
    this.validateNow();
    if (this.errorCount > 0) {
      this.rightTab = 'problems';
      this.announce(t('b.publishBlocked', { count: this.errorCount }), true);
      return false;
    }
    if (this.isDirty && !(await this.save())) return false;
    this.busy = 'publish';
    try {
      const published = await api.publishView(this.meta.id, this.meta.revision);
      this.meta = { ...published };
      this.serverProblems = [];
      this.announce(t('b.published', { version: published.version }));
      return true;
    } catch (e) {
      await this.writeFailed(e, 'publish');
      return false;
    } finally {
      this.busy = undefined;
    }
  }

  private async writeFailed(e: unknown, action: 'save' | 'publish'): Promise<void> {
    const api = this.apiClient;
    if (e instanceof ApiError && e.isStaleRevision && this.meta && api) {
      try {
        const latest = await api.getView(this.meta.id);
        this.dialog = { kind: 'conflict', action, updatedBy: latest.updatedBy ?? '?', updatedAt: latest.updatedAt, revision: latest.revision };
      } catch (inner) {
        this.announce(describeError(inner), true);
      }
      return;
    }
    if (e instanceof ApiError && (e.status === 400 || e.status === 413) && this.doc) {
      this.serverProblems = mapServerProblems(e.details, this.doc.content, e.message);
      this.rightTab = 'problems';
      this.announce(t(action === 'publish' ? 'b.publishRejected' : 'b.saveRejected', { count: Math.max(1, e.details.length) }), true);
      return;
    }
    this.announce(describeError(e), true);
  }

  async resolveConflict(choice: 'reload' | 'overwrite'): Promise<void> {
    const d = this.dialog;
    if (!d || d.kind !== 'conflict' || !this.meta) return;
    this.dialog = undefined;
    if (choice === 'reload') {
      const api = this.apiClient;
      if (!api) return;
      try {
        const latest = await api.getView(this.meta.id);
        this.open(latest);
        this.destroyCanvas();
        await this.updateComplete;
        await this.mountCanvas();
        this.announce(t('b.reloaded'));
      } catch (e) {
        this.announce(describeError(e), true);
      }
      return;
    }
    this.meta = { ...this.meta, revision: d.revision };
    if (d.action === 'save') await this.save();
    else await this.publish();
  }

  /** URL of the stand-alone run page of this view (`/view-studio/#/run/<name>`). */
  runUrl(): string {
    return standaloneRunUrl(this.meta?.name ?? this.view, runRealms(this.session));
  }

  /**
   * Run: the stand-alone page of the view in the view's own named tab (Run again reuses and reloads it), saving
   * first when there are unsaved changes. Nothing of the studio or the Manager is shown there.
   */
  async run(): Promise<void> {
    if (!this.meta) return;
    const name = this.meta.name;
    const options = runRealms(this.session);
    if (!this.isDirty) {
      openRunWindow(name, options);
      return;
    }
    // Opened now (inside the click), filled after the save: a window opened later would be blocked.
    const w = window.open('', runWindowName(name));
    let blank = false;
    try { blank = !w || w.location.href === 'about:blank'; } catch { blank = false; }
    if (await this.save()) openRunWindow(name, { ...options, target: w });
    else if (w && blank) w.close();
  }

  /** "Page settings": the layout of this page (docs/navigation.md, "`view-slot`"). */
  openPageSettings(): void {
    if (!this.meta) return;
    if (this.realmViews === undefined) void this.loadRealmViews();
    this.loadThemeChoices();
    this.dialog = { kind: 'page-settings', layout: this.meta.layoutViewId ?? '', themeId: this.meta.themeId ?? '',
      useLayoutTheme: this.meta.useLayoutTheme !== false, error: '', busy: false };
  }

  /**
   * Stores the page settings with the view's revision: the layout (`layoutViewId`, "" for none; pages only), the
   * view's theme (`themeId`, "" clears it) and "Use the layout's theme" (`useLayoutTheme`). Only what changed is
   * sent. A 409 shows the conflict text.
   */
  async savePageSettings(layout: string, theme?: { themeId: string; useLayoutTheme: boolean }): Promise<boolean> {
    const api = this.apiClient;
    const meta = this.meta;
    const d = this.dialog;
    if (!api || !meta || d?.kind !== 'page-settings') return false;
    const themeId = theme?.themeId ?? d.themeId;
    const useLayoutTheme = theme?.useLayoutTheme ?? d.useLayoutTheme;
    const isLayout = meta.viewType === 'LAYOUT';
    const body: { revision: number; layoutViewId?: string; themeId?: string; useLayoutTheme?: boolean } = { revision: meta.revision };
    if (!isLayout && layout !== (meta.layoutViewId ?? '')) body.layoutViewId = layout;
    if (themeId !== (meta.themeId ?? '')) body.themeId = themeId;
    if (!isLayout && useLayoutTheme !== (meta.useLayoutTheme !== false)) body.useLayoutTheme = useLayoutTheme;
    if (Object.keys(body).length === 1) {
      this.dialog = undefined;
      return true;
    }
    this.dialog = { ...d, layout, themeId, useLayoutTheme, busy: true, error: '' };
    try {
      const saved = await api.updateView(meta.id, body);
      const next: ViewDetail = { ...meta, revision: saved.revision };
      if (body.layoutViewId !== undefined) { if (layout) next.layoutViewId = layout; else delete next.layoutViewId; }
      if (body.themeId !== undefined) { if (themeId) next.themeId = themeId; else delete next.themeId; }
      if (body.useLayoutTheme !== undefined) next.useLayoutTheme = useLayoutTheme;
      this.meta = next;
      // The layout and theme are references of the view: the dependency list changes with them.
      void this.loadDependencies();
      if (body.themeId !== undefined) {
        Object.assign(this.catalog, { view: { displayName: next.displayName, ...(themeId ? { themeId } : {}) } });
        this.validateNow();
        // The canvas shows the view's own theme: resolve it again.
        void this.canvasPresentation()?.themeChanged();
      }
      this.dialog = undefined;
      this.announce(t('b.pageSettingsSaved'));
      return true;
    } catch (e) {
      const cur = this.dialog;
      if (cur?.kind === 'page-settings') {
        this.dialog = { ...cur, busy: false, error: e instanceof ApiError && e.status === 409 ? t('b.pageSettingsConflict') : describeError(e) };
      }
      return false;
    }
  }

  /** @internal A click on a palette entry: selects it (shows what it is); it never adds a widget. */
  selectPaletteItem(name: string): void {
    this.paletteSelected = name;
  }

  /**
   * @internal Keyboard on a palette entry: Enter or Space adds the widget to the selected container. Read from the
   * key event, not from `click`: a button turns Enter into a click, so the default is prevented here.
   */
  onPaletteKey(e: KeyboardEvent, w: WidgetSummary): void {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.repeat) { e.preventDefault(); return; }
    e.preventDefault();
    this.paletteSelected = w.name;
    this.addWidget(w.name);
  }

  /**
   * True when it is fine to leave (no unsaved changes, or the user chose "Save and leave" with a successful save or
   * "Leave without saving"); false for "Stay". While the question is open, further calls get the same answer.
   */
  confirmLeave(): Promise<boolean> {
    if (this.leaveQuestion) return this.leaveQuestion;
    if (!this.isDirty) return Promise.resolve(true);
    const question = new Promise<boolean>((resolve) => {
      this.dialog = { kind: 'leave', resolve };
    }).finally(() => {
      if (this.leaveQuestion === question) this.leaveQuestion = undefined;
    });
    this.leaveQuestion = question;
    return question;
  }

  /** True while a navigation is held by the unsaved changes guard (for tests). */
  get leavePending(): boolean {
    return this.unsaved.pending;
  }

  /** Discards unsaved changes (after "Discard" in the leave dialog). */
  discardChanges(): void {
    this.history?.markSaved();
  }

  setLiveData(on: boolean): void {
    this.liveData = on;
    this.instance?.setLiveData(on);
    if (!on) this.reapplySamples();
    this.announce(on ? t('b.liveOn') : t('b.liveOff'));
  }

  dismissHint(): void {
    this.hintDismissed = true;
    try { localStorage.setItem(HINT_KEY, '1'); } catch { /* storage disabled */ }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Canvas geometry and overlay

  /** Height of the canvas content (the frame grows with the view; unscaled, so the transform does not count). */
  private measureContent(): void {
    const stage = this.stage;
    const h = stage ? Math.round(stage.offsetHeight) : 0;
    if (h > 0 && h !== this.contentHeight) this.contentHeight = h;
  }

  /** Scrolls a widget into view once the canvas shows it (after it was added). */
  revealNode(id: string): void {
    this.reveal = { id, tries: REVEAL_TRIES };
    this.scheduleOverlay();
  }

  private revealPending(byId: ReadonlyMap<string, HitNode>): void {
    const r = this.reveal;
    const scroller = this.scroller;
    if (!r || !scroller) return;
    const n = byId.get(r.id);
    r.tries--;
    if (n && !n.hidden && n.rect.height > 0) {
      const d = revealDelta(n.rect, this.rectOf(scroller));
      if (d.x === 0 && d.y === 0) {
        this.reveal = undefined;
        return;
      }
      const before = { top: scroller.scrollTop, left: scroller.scrollLeft };
      scroller.scrollTop = before.top + d.y;
      scroller.scrollLeft = before.left + d.x;
      // The canvas may not have grown yet (its height follows the view a frame later): try again then.
      const moved = scroller.scrollTop !== before.top || scroller.scrollLeft !== before.left;
      if (moved || r.tries <= 0) this.reveal = undefined;
    }
    if (this.reveal && r.tries > 0) this.scheduleOverlay();
    else this.reveal = undefined;
  }

  /**
   * Places the bind popover next to its anchor point, inside the visible part of the builder (never under the
   * Manager header above it, never past the window): below the point when it fits, else above, else on the side
   * with more room with a maximum height (it scrolls inside). Again on every render and on window resize.
   */
  placePopover(): void {
    const p = this.bindPopover;
    const el = this.renderRoot.querySelector('.popover') as HTMLElement | null;
    if (!p || !el) return;
    const vw = window.innerWidth || 1200;
    const vh = window.innerHeight || 800;
    const view = { left: 0, top: 0, right: vw, bottom: vh };
    const host = this.rectOf(this);
    const bounds = host.width > 0 && host.height > 0
      ? intersectBounds({ left: host.left, top: host.top, right: host.left + host.width, bottom: host.top + host.height }, view) : view;
    const width = el.offsetWidth || POPOVER_WIDTH;
    const natural = el.scrollHeight || POPOVER_MAX_HEIGHT;
    const place = placePopover({ x: p.x, y: p.y }, { width, height: Math.min(natural, POPOVER_MAX_HEIGHT) }, bounds);
    el.style.left = `${place.left}px`;
    el.style.top = `${place.top}px`;
    el.style.maxHeight = `${Math.min(place.maxHeight, POPOVER_MAX_HEIGHT)}px`;
    el.dataset['side'] = place.side;
  }

  private measureViewport(): void {
    const s = this.scroller;
    if (!s) return;
    const r = this.rectOf(s);
    const w = Math.round(s.clientWidth || r.width);
    const h = Math.round(s.clientHeight || r.height);
    if (w !== this.viewport.width || h !== this.viewport.height) this.viewport = { width: w, height: h };
  }

  /**
   * Size of the view frame (unscaled) and the zoom. The height is a minimum: the frame grows with the view and the
   * canvas scrolls ("Fit to window" sets the width and that minimum height).
   */
  frameSize(): { width: number; height: number; zoom: number } {
    const availW = Math.max(200, this.viewport.width - CANVAS_PAD * 2);
    const availH = Math.max(200, this.viewport.height - CANVAS_PAD * 2);
    if (this.canvasSize === 'fit') {
      const zoom = this.zoomChoice === 'auto' ? 1 : Number(this.zoomChoice);
      return { width: Math.round(availW / zoom), height: Math.round(availH / zoom), zoom };
    }
    const size = CANVAS_SIZES[this.canvasSize];
    const zoom = this.zoomChoice === 'auto' ? Math.min(1, availW / size.width) : Number(this.zoomChoice);
    return { ...size, zoom: Math.max(0.1, zoom) };
  }

  get zoom(): number {
    return this.frameSize().zoom;
  }

  /** Hit test nodes of the canvas: id, parent, depth, bounding rectangle (viewport). */
  hitNodes(): HitNode[] {
    const inst = this.instance;
    if (!inst) return [];
    const depth = new Map<string, number>();
    return inst.nodes().map((n) => {
      const d = n.parentId === undefined ? 1 : (depth.get(n.parentId) ?? 1) + 1;
      depth.set(n.id, d);
      return { id: n.id, parentId: n.parentId, depth: d, rect: this.rectOf(n.element), hidden: n.element.style.display === 'none' };
    });
  }

  private observeNodes(): void {
    const inst = this.instance;
    if (!inst) return;
    const stage = this.stage;
    if (stage && !this.observed.has(stage)) {
      this.observed.add(stage);
      this.resizeObserver?.observe(stage);
    }
    for (const n of inst.nodes()) {
      if (!this.observed.has(n.element)) {
        this.observed.add(n.element);
        this.resizeObserver?.observe(n.element);
      }
      const root = n.element.shadowRoot;
      if (root && !this.scrollRoots.has(root)) {
        this.scrollRoots.add(root);
        root.addEventListener('scroll', this.onScroll, { capture: true, passive: true });
      }
    }
    for (const el of [...this.observed]) {
      if (!el.isConnected) {
        this.resizeObserver?.unobserve(el);
        this.observed.delete(el);
      }
    }
  }

  /** Recomputes the overlay at the next animation frame (at most once per frame). */
  scheduleOverlay(): void {
    if (this.frame) return;
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb: FrameRequestCallback) => setTimeout(() => cb(0), 16) as unknown as number;
    this.frame = raf(() => {
      this.frame = 0;
      this.renderOverlay();
    });
  }

  /** Draws selection, hover, handles, drop indicators and empty-container hints into the overlay. */
  renderOverlay(): void {
    const overlay = this.overlayElement;
    const sizer = this.sizer;
    if (!overlay || !sizer) return;
    const origin = this.rectOf(sizer);
    const nodes = this.hitNodes();
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const box = (r: Rect): string => {
      const b = relativeTo(r, origin);
      return `left:${b.left}px;top:${b.top}px;width:${b.width}px;height:${b.height}px`;
    };
    const parts: TemplateResult[] = [];
    const drag = this.drag?.started ? this.drag : undefined;
    // Empty containers: "Drag a widget here".
    for (const n of nodes) {
      const node = this.nodeOf(n.id);
      if (!node || node.Widgets.length > 0 || !this.isContainer(n.id) || n.hidden || n.rect.width < 24 || n.rect.height < 24) continue;
      const inset = rect(n.rect.left + 6, n.rect.top + 6, Math.max(0, n.rect.width - 12), Math.max(0, n.rect.height - 12));
      parts.push(html`<div class="ov empty" style=${box(inset)}>${n.id === this.rootId ? t('b.dropHereRoot') : t('b.dropHere')}</div>`);
    }
    for (const n of nodes) {
      if (this.instance?.nodes().find((x) => x.id === n.id)?.error) parts.push(html`<div class="ov failed" style=${box(n.rect)}></div>`);
    }
    if (drag?.what.kind === 'bind') {
      for (const id of drag.accepting) {
        const n = byId.get(id);
        if (n && !n.hidden) parts.push(html`<div class="ov ${drag.target?.kind === 'bind-widget' && drag.target.id === id ? 'bind-hot' : 'bind-ok'}" style=${box(n.rect)}></div>`);
      }
    }
    const target = drag?.target;
    if (target && (target.kind === 'flex' || target.kind === 'other' || target.kind === 'grid' || target.kind === 'absolute')) {
      parts.push(html`<div class="ov drop-container" style=${box(target.container)}></div>`);
      const cls = target.kind === 'grid' ? 'drop-cell' : target.kind === 'absolute' ? 'drop-ghost' : 'drop-line';
      parts.push(html`<div class="ov ${cls}" style=${box(target.indicator)}></div>`);
    }
    if (!drag && this.hoverId && !this.selection.includes(this.hoverId)) {
      const n = byId.get(this.hoverId);
      if (n) parts.push(html`<div class="ov hover" style=${box(n.rect)}></div>`);
    }
    const primary = this.selection.at(-1);
    for (const id of this.selection) {
      const n = byId.get(id);
      if (!n || n.hidden) continue;
      let r = n.rect;
      if (drag?.what.kind === 'resize' && drag.what.id === id && drag.size) {
        r = rect(r.left, r.top, drag.size.width * this.zoom, drag.size.height * this.zoom);
      }
      parts.push(html`<div class="ov sel ${id === primary ? '' : 'secondary'}" style=${box(r)}></div>`);
      if (id === primary) {
        const b = relativeTo(r, origin);
        const node = this.nodeOf(id);
        const m = node ? this.manifestFor(node.Properties.Type) : undefined;
        const below = b.top < 18;
        parts.push(html`<div class="ov tag ${below ? 'below' : ''}" style="left:${b.left}px;top:${below ? b.top + b.height : b.top}px">${this.labelOf(id)}${m ? ` · ${m.displayName}` : ''}</div>`);
        if (id !== this.rootId && this.selection.length === 1 && !drag) {
          const handles: Array<[Handle, number, number]> = [['e', b.left + b.width - 5, b.top + b.height / 2 - 5],
            ['s', b.left + b.width / 2 - 5, b.top + b.height - 5], ['se', b.left + b.width - 5, b.top + b.height - 5]];
          for (const [h, x, y] of handles) {
            parts.push(html`<div class="ov handle ${h}" data-handle=${h} style="left:${x}px;top:${y}px" title=${t('b.resize')}
              @pointerdown=${(e: PointerEvent) => this.onHandleDown(e, id, h)}></div>`);
          }
        }
      }
    }
    render(html`${parts}`, overlay);
    this.renderDragLayer();
    if (this.reveal) this.revealPending(byId);
  }

  /** The ghost at the pointer, the refusal reason, tree and panel drop indicators (fixed layer). */
  private renderDragLayer(): void {
    const layer = this.renderRoot.querySelector('.drag-layer') as HTMLElement | null;
    if (!layer) return;
    const d = this.drag?.started ? this.drag : undefined;
    if (!d) {
      render(nothing, layer);
      return;
    }
    const p = d.point;
    const parts: TemplateResult[] = [];
    if (d.what.kind !== 'resize') {
      const label = d.what.kind === 'bind' ? d.what.payload.label : d.what.label;
      parts.push(html`<div class="ghost ${d.what.kind === 'bind' ? 'bind' : ''}" style="left:${p.x}px;top:${p.y}px">
        ${icon(d.what.kind === 'bind' ? (d.what.payload.kind === 'event' ? 'event' : 'link') : 'drag')}${label}</div>`);
    }
    if (d.reason && !d.target) parts.push(html`<div class="reason" role="status" style="left:${p.x}px;top:${p.y}px">${d.reason}</div>`);
    const tg = d.target;
    if (tg?.kind === 'tree') parts.push(html`<div class="tree-line" style="left:${tg.line.left}px;top:${tg.line.top}px;width:${tg.line.width}px"></div>`);
    if (tg?.kind === 'bind-data' || tg?.kind === 'bind-params') {
      parts.push(html`<div class="zone-hot" style="left:${tg.box.left}px;top:${tg.box.top}px;width:${tg.box.width}px;height:${tg.box.height}px"></div>`);
    }
    render(html`${parts}`, layer);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Pointer: canvas

  private pointFrom(e: PointerEvent | MouseEvent): Point {
    return { x: e.clientX, y: e.clientY };
  }

  /** @internal Overlay pointer down: select (Ctrl / Shift toggles) and prepare a move. */
  onCanvasDown(e: PointerEvent): void {
    if (e.button !== 0 || this.interact) return;
    this.bindPopover = undefined;
    this.overlayElement?.focus({ preventScroll: true });
    const p = this.pointFrom(e);
    const hit = nodeAt(this.hitNodes(), p);
    if (!hit) {
      this.select([]);
      return;
    }
    const toggle = e.ctrlKey || e.metaKey || e.shiftKey;
    if (toggle) {
      this.select(this.selection.includes(hit.id) ? this.selection.filter((x) => x !== hit.id) : [...this.selection, hit.id]);
      return;
    }
    if (!this.selection.includes(hit.id)) this.select([hit.id]);
    else this.selection = [...this.selection.filter((x) => x !== hit.id), hit.id];
    if (hit.id === this.rootId) return;
    const zoom = this.zoom;
    const ids = this.selection.filter((x) => x !== this.rootId);
    this.beginDrag(e, {
      kind: 'move', ids, primary: hit.id, label: this.labelOf(hit.id),
      grab: { x: (p.x - hit.rect.left) / zoom, y: (p.y - hit.rect.top) / zoom },
      size: { width: hit.rect.width / zoom, height: hit.rect.height / zoom },
    });
  }

  /** @internal */
  onCanvasMove(e: PointerEvent): void {
    if (this.drag || this.interact) return;
    const hit = nodeAt(this.hitNodes(), this.pointFrom(e));
    if (hit?.id !== this.hoverId) {
      this.hoverId = hit?.id;
      this.scheduleOverlay();
    }
  }

  /** @internal */
  onCanvasLeave(): void {
    if (this.hoverId !== undefined) {
      this.hoverId = undefined;
      this.scheduleOverlay();
    }
  }

  private onHandleDown(e: PointerEvent, id: string, handle: Handle): void {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const el = this.instance?.elementOf(id);
    if (!el) return;
    const r = this.rectOf(el);
    const zoom = this.zoom;
    this.beginDrag(e, {
      kind: 'resize', id, handle, start: { width: r.width / zoom, height: r.height / zoom },
      parentKind: this.kindOfContainer(this.parentOf(id)?.Properties.Id),
      restore: { width: el.style.width, height: el.style.height },
    });
  }

  // -------------------------------------------------------------------------------------------------------------
  // Pointer: drag sessions (palette, canvas, tree, binding chips)

  /** @internal Starts a potential drag (it begins after the 4 px threshold). */
  beginDrag(e: PointerEvent, what: DragWhat): void {
    if (e.button !== 0) return;
    this.endDrag(true);
    this.drag = {
      pointerId: e.pointerId, start: this.pointFrom(e), point: this.pointFrom(e), started: false, what,
      target: undefined, reason: undefined, spring: undefined, accepting: new Set(),
    };
    // Capture keeps the moves and the release coming when the pointer leaves the window; the events still bubble
    // to the window listeners below.
    const source = e.target as Element | null;
    try { if (e.pointerId !== undefined) source?.setPointerCapture?.(e.pointerId); } catch { /* not capturable */ }
    window.addEventListener('pointermove', this.onDragMove);
    window.addEventListener('pointerup', this.onDragUp);
    window.addEventListener('pointercancel', this.onDragCancel);
    window.addEventListener('blur', this.onDragCancel);
    window.addEventListener('keydown', this.onDragKey, true);
  }

  /** True right after a drag ended (the click that follows the pointer up is not a click). */
  justDragged(): boolean {
    return this.dragJustEnded;
  }

  /** @internal Palette item pointer down. */
  onPaletteDown(e: PointerEvent, w: WidgetSummary): void {
    this.beginDrag(e, { kind: 'new', type: w.name, label: this.manifestFor(w.name)?.displayName ?? w.displayName });
  }

  /** @internal Tree row pointer down. */
  onTreeDown(e: PointerEvent, id: string): void {
    if (id === this.rootId || this.renaming) return;
    this.beginDrag(e, { kind: 'move', ids: [id], primary: id, label: this.labelOf(id), grab: { x: 0, y: 0 }, size: { width: 0, height: 0 } });
  }

  /** @internal Binding chip pointer down. */
  onChipDown(e: PointerEvent, payload: BindDrag): void {
    this.beginDrag(e, { kind: 'bind', payload });
  }

  private readonly onDragMove = (e: PointerEvent): void => {
    const d = this.drag;
    if (!d || (e.pointerId !== undefined && d.pointerId !== undefined && e.pointerId !== d.pointerId)) return;
    d.point = this.pointFrom(e);
    if (!d.started) {
      if (!beyondThreshold(d.start, d.point, DRAG_THRESHOLD)) return;
      d.started = true;
      this.classList.add('dragging');
      this.bindPopover = undefined;
      if (d.what.kind === 'bind' && this.doc) {
        d.accepting = acceptingWidgets(this.doc, this.catalog, d.what.payload);
        this.bindDrag = d.what.payload;
      }
    }
    e.preventDefault();
    this.updateDrag(d);
    this.scheduleOverlay();
  };

  private readonly onDragUp = (e: PointerEvent): void => {
    const d = this.drag;
    if (!d) return;
    d.point = this.pointFrom(e);
    if (d.started) {
      this.updateDrag(d);
      this.drop(d);
    }
    this.endDrag(!d.started);
  };

  private readonly onDragCancel = (): void => this.endDrag(true);

  private readonly onDragKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.drag?.started) {
      e.preventDefault();
      e.stopPropagation();
      this.endDrag(true);
      this.announce(t('b.dragCancelled'));
    }
  };

  private endDrag(cancelled: boolean): void {
    const d = this.drag;
    window.removeEventListener('pointermove', this.onDragMove);
    window.removeEventListener('pointerup', this.onDragUp);
    window.removeEventListener('pointercancel', this.onDragCancel);
    window.removeEventListener('blur', this.onDragCancel);
    window.removeEventListener('keydown', this.onDragKey, true);
    if (!d) return;
    if (d.spring) clearTimeout(d.spring.timer);
    if (cancelled && d.what.kind === 'resize') {
      const el = this.instance?.elementOf(d.what.id);
      if (el) {
        el.style.width = d.what.restore.width;
        el.style.height = d.what.restore.height;
      }
    }
    this.drag = undefined;
    if (d.started) {
      // The click that the browser sends right after the pointer up of a drag is not a click.
      this.dragJustEnded = true;
      setTimeout(() => { this.dragJustEnded = false; }, 0);
    }
    this.classList.remove('dragging');
    if (this.bindDrag) this.bindDrag = undefined;
    this.scheduleOverlay();
  }

  /** Drop zones outside the canvas (`data-drop-*`, `data-spring-tab`) under the pointer. */
  private zoneAt(p: Point, selector: string): HTMLElement | undefined {
    for (const el of this.renderRoot.querySelectorAll<HTMLElement>(selector)) {
      if (contains(this.rectOf(el), p)) return el;
    }
    return undefined;
  }

  private overCanvas(p: Point): boolean {
    const s = this.scroller;
    return !!s && contains(this.rectOf(s), p);
  }

  private updateDrag(d: DragSession): void {
    const p = d.point;
    d.target = undefined;
    d.reason = undefined;
    this.springTabs(d);
    const w = d.what;
    if (w.kind === 'resize') {
      const zoom = this.zoom;
      d.size = resizeBox(w.start, w.handle, { x: p.x - d.start.x, y: p.y - d.start.y }, zoom, this.snap ? SNAP : 0);
      const el = this.instance?.elementOf(w.id);
      if (el && w.parentKind !== 'grid') {
        if (w.handle !== 's') el.style.width = `${d.size.width}px`;
        if (w.handle !== 'e') el.style.height = `${d.size.height}px`;
      }
      return;
    }
    if (w.kind === 'bind') {
      if (this.overCanvas(p)) {
        const hit = nodeAt(this.hitNodes().filter((n) => d.accepting.has(n.id)), p);
        if (hit) d.target = { kind: 'bind-widget', id: hit.id, box: hit.rect };
        else d.reason = t('b.noTargetHere');
        return;
      }
      const data = this.zoneAt(p, '[data-drop-data]');
      if (data) {
        d.target = { kind: 'bind-data', key: data.dataset['dropData'] as string, box: this.rectOf(data) };
        return;
      }
      const params = this.zoneAt(p, '[data-drop-params]');
      if (params && w.payload.kind === 'value') d.target = { kind: 'bind-params', box: this.rectOf(params) };
      return;
    }
    // New widget or move
    if (this.overCanvas(p)) {
      this.canvasTarget(d);
      return;
    }
    const row = this.zoneAt(p, '[data-tree-id]');
    if (row) this.treeTarget(d, row);
  }

  /** Hovering a tab while dragging switches to it after a short pause (spring loaded tabs). */
  private springTabs(d: DragSession): void {
    const tab = this.zoneAt(d.point, '[data-spring-tab]');
    const name = tab?.dataset['springTab'];
    if (!name) {
      if (d.spring) clearTimeout(d.spring.timer);
      d.spring = undefined;
      return;
    }
    if (d.spring?.tab === name) return;
    if (d.spring) clearTimeout(d.spring.timer);
    d.spring = {
      tab: name, since: Date.now(),
      timer: setTimeout(() => {
        if (this.drag !== d) return;
        if (name === 'widgets' || name === 'explorer') this.leftTab = name;
        else this.rightTab = name as RightTab;
      }, SPRING_MS),
    };
  }

  private typeOfDrag(w: DragWhat): string | undefined {
    if (w.kind === 'new') return w.type;
    if (w.kind === 'move') return this.nodeOf(w.primary)?.Properties.Type;
    return undefined;
  }

  private canvasTarget(d: DragSession): void {
    const w = d.what;
    const type = this.typeOfDrag(w);
    if (!this.doc || !type) return;
    const nodes = this.hitNodes();
    const doc = this.doc;
    const movingId = w.kind === 'move' ? w.primary : undefined;
    const skip = new Set<string>();
    if (w.kind === 'move') {
      const visit = (n: WidgetNode): void => { skip.add(n.Properties.Id); n.Widgets.forEach(visit); };
      for (const id of w.ids) { const n = this.nodeOf(id); if (n) visit(n); }
    }
    const pick = pickDropContainer(nodes, d.point, (id) => this.isContainer(id), (id) => {
      const a = canAccept(doc, id, type, this.catalog, movingId);
      return a.ok ? { ok: true } : { ok: false, reason: a.reason };
    }, skip);
    d.reason = pick.reason;
    if (!pick.targetId) {
      d.reason ??= t('b.noContainer');
      return;
    }
    const parentId = pick.targetId;
    const container = nodes.find((n) => n.id === parentId);
    if (!container) return;
    const kind = this.kindOfContainer(parentId);
    const node = this.nodeOf(parentId) as WidgetNode;
    const children = node.Widgets.map((c) => c.Properties.Id).filter((id) => id !== movingId);
    const childRects = children.map((id) => nodes.find((n) => n.id === id)?.rect ?? rect(0, 0, 0, 0));
    const zoom = this.zoom;
    if (kind === 'grid') {
      const g = this.gridGeometry(parentId, container.rect, childRects);
      const cell = gridCellAt(g, d.point);
      d.target = { kind: 'grid', parentId, column: cell.column, row: cell.row, indicator: cell.rect, container: container.rect };
      return;
    }
    if (kind === 'absolute') {
      const el = this.instance?.elementOf(parentId);
      const inner = el?.shadowRoot?.querySelector('slot')?.parentElement;
      const size = w.kind === 'move' ? w.size : (() => { const m = this.manifestFor(type); return m?.defaultSize ?? { width: 240, height: 120 }; })();
      const grab = w.kind === 'move' ? w.grab : { x: 8, y: 8 };
      const pos = absolutePosition({
        container: container.rect, scroll: { x: inner?.scrollLeft ?? 0, y: inner?.scrollTop ?? 0 }, zoom, pointer: d.point, grab, size,
        snap: this.snap ? SNAP : 0,
      });
      const indicator = rect(container.rect.left + (pos.left - (inner?.scrollLeft ?? 0)) * zoom,
        container.rect.top + (pos.top - (inner?.scrollTop ?? 0)) * zoom, size.width * zoom, size.height * zoom);
      d.target = { kind: 'absolute', parentId, left: pos.left, top: pos.top, indicator, container: container.rect };
      return;
    }
    const direction = kind === 'flex' ? this.directionOf(parentId) : 'column';
    const wrap = kind === 'flex' && node.Properties['Wrap'] === true;
    const index = flexInsertIndex(childRects, d.point, direction, wrap);
    d.target = { kind: kind === 'flex' ? 'flex' : 'other', parentId, index, indicator: flexIndicator(container.rect, childRects, index, direction), container: container.rect };
  }

  /** Grid tracks from the computed style of the grid element (real browsers), else from the `Columns` property. */
  private gridGeometry(id: string, box: Rect, childRects: Rect[]): GridGeometry {
    const zoom = this.zoom;
    const node = this.nodeOf(id);
    const m = node ? this.manifestFor(node.Properties.Type) : undefined;
    const prop = (name: string, fallback: number): number => {
      const v = node?.Properties[name] ?? m?.properties[name]?.defaultValue;
      return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
    };
    const el = this.instance?.elementOf(id);
    const inner = el?.shadowRoot?.querySelector('slot')?.parentElement ?? undefined;
    let columns: number[] | undefined;
    let rows: number[] | undefined;
    let colGap = prop('Gap', 8);
    let rowGap = colGap;
    let padLeft = prop('Padding', 8);
    let padTop = padLeft;
    if (inner && typeof getComputedStyle === 'function') {
      const cs = getComputedStyle(inner);
      columns = parseTracks(cs.gridTemplateColumns);
      rows = parseTracks(cs.gridTemplateRows);
      const px = (v: string, f: number): number => { const n = parseFloat(v); return Number.isFinite(n) ? n : f; };
      colGap = px(cs.columnGap, colGap);
      rowGap = px(cs.rowGap, rowGap);
      padLeft = px(cs.paddingLeft, padLeft);
      padTop = px(cs.paddingTop, padTop);
    }
    const contentWidth = box.width / zoom - padLeft * 2;
    columns ??= equalTracks(columnCount(node?.Properties['Columns'] ?? m?.properties['Columns']?.defaultValue), contentWidth, colGap);
    if (!rows) {
      const tops = [...new Set(childRects.filter((r) => r.height > 0).map((r) => Math.round(r.top)))].sort((a, b) => a - b);
      rows = tops.map((top) => Math.max(...childRects.filter((r) => Math.round(r.top) === top).map((r) => r.height)) / zoom);
    }
    return {
      origin: { x: box.left + padLeft * zoom, y: box.top + padTop * zoom },
      columns: columns.map((c) => c * zoom), rows: rows.map((r) => r * zoom), columnGap: colGap * zoom, rowGap: rowGap * zoom,
      defaultRow: 96 * zoom,
    };
  }

  private treeTarget(d: DragSession, row: HTMLElement): void {
    const w = d.what;
    const type = this.typeOfDrag(w);
    const id = row.dataset['treeId'];
    if (!id || !type || !this.doc) return;
    const r = this.rectOf(row);
    const movingId = w.kind === 'move' ? w.primary : undefined;
    const rel = (d.point.y - r.top) / Math.max(1, r.height);
    const container = this.isContainer(id);
    const parent = this.parentOf(id);
    const line = (y: number, indent = 0): Rect => rect(r.left + indent, y - 1, Math.max(0, r.width - indent), 3);
    const tryInto = (): boolean => {
      const a = canAccept(this.doc as ViewDocument, id, type, this.catalog, movingId);
      if (!a.ok) { d.reason = a.reason; return false; }
      const n = this.nodeOf(id) as WidgetNode;
      d.target = { kind: 'tree', parentId: id, index: n.Widgets.filter((c) => c.Properties.Id !== movingId).length, line: line(r.top + r.height, 20) };
      return true;
    };
    if (!parent || (container && rel > 0.25 && rel < 0.75)) {
      tryInto();
      return;
    }
    const a = canAccept(this.doc, parent.Properties.Id, type, this.catalog, movingId);
    if (!a.ok) { d.reason = a.reason; return; }
    const siblings = parent.Widgets.map((c) => c.Properties.Id).filter((x) => x !== movingId);
    let index = siblings.indexOf(id);
    if (index < 0) return;
    if (rel >= 0.5) index++;
    d.target = { kind: 'tree', parentId: parent.Properties.Id, index, line: line(rel >= 0.5 ? r.top + r.height : r.top) };
  }

  private drop(d: DragSession): void {
    const w = d.what;
    const tg = d.target;
    if (!this.doc) return;
    if (w.kind === 'resize') {
      if (!d.size) return;
      this.finishResize(w.id, w.handle, w.parentKind, d.size);
      return;
    }
    if (w.kind === 'bind') {
      if (!tg) return;
      const on = tg.kind === 'bind-widget' ? { kind: 'widget' as const, id: tg.id }
        : tg.kind === 'bind-data' ? { kind: 'data' as const, key: tg.key } : tg.kind === 'bind-params' ? { kind: 'params' as const } : undefined;
      if (on) this.openPopover(w.payload, on, d.point);
      return;
    }
    if (!tg) {
      if (d.reason) this.announce(d.reason, true);
      return;
    }
    if (w.kind === 'new') {
      const m = this.manifestFor(w.type);
      if (tg.kind === 'tree') {
        this.addWidget(w.type, tg.parentId, tg.index);
        return;
      }
      if (tg.kind === 'bind-widget' || tg.kind === 'bind-data' || tg.kind === 'bind-params') return;
      const kind = this.kindOfContainer(tg.parentId);
      const props: Record<string, unknown> = dropDefaults(m, kind, this.directionOf(tg.parentId));
      let index: number | undefined;
      if (tg.kind === 'grid') Object.assign(props, { GridColumn: tg.column, GridRow: tg.row });
      else if (tg.kind === 'absolute') Object.assign(props, { Left: tg.left, Top: tg.top });
      else index = tg.index;
      const r = this.doc.addWidget(w.type, tg.parentId, index, props);
      const id = r.created?.[0];
      if (this.apply(r, id ? [id] : undefined)) {
        this.announce(t('b.added', { name: m?.displayName ?? w.type, parent: this.displayNameOf(tg.parentId) }));
        this.rightTab = 'properties';
        if (id) this.revealNode(id);
      }
      return;
    }
    // Move
    if (tg.kind === 'tree') {
      this.moveWidget(w.primary, tg.parentId, tg.index);
      return;
    }
    if (tg.kind === 'absolute') {
      const parentId = tg.parentId;
      const node = this.nodeOf(w.primary);
      if (!node) return;
      if (this.parentOf(w.primary)?.Properties.Id === parentId) {
        // Selected siblings in the same container move together.
        const dx = tg.left - Number(node.Properties['Left'] ?? 0);
        const dy = tg.top - Number(node.Properties['Top'] ?? 0);
        const ids = w.ids.filter((id) => this.parentOf(id)?.Properties.Id === parentId);
        const [firstId, ...rest] = ids;
        const patch = (id: string): Record<string, unknown> => {
          const p: Record<string, unknown> = this.nodeOf(id)?.Properties ?? {};
          return { Left: Math.max(0, Number(p['Left'] ?? 0) + dx), Top: Math.max(0, Number(p['Top'] ?? 0) + dy) };
        };
        const r = this.compose(t('b.moveLabel', { id: w.primary }), this.doc.setLayout(firstId as string, patch(firstId as string)),
          ...rest.map((id) => (doc: ViewDocument) => doc.setLayout(id, patch(id))));
        this.apply(r, ids);
        return;
      }
      const size = this.nodeOf(w.primary)?.Properties;
      this.moveWidget(w.primary, parentId, undefined, {
        Left: tg.left, Top: tg.top,
        ...(size?.['Width'] === undefined ? { Width: Math.round(w.size.width) } : {}),
        ...(size?.['Height'] === undefined ? { Height: Math.round(w.size.height) } : {}),
      });
      return;
    }
    if (tg.kind === 'grid') {
      this.moveWidget(w.primary, tg.parentId, undefined, { GridColumn: tg.column, GridRow: tg.row });
      return;
    }
    if (tg.kind === 'flex' || tg.kind === 'other') {
      const currentParent = this.parentOf(w.primary)?.Properties.Id;
      const extra: Record<string, unknown> = {};
      if (currentParent !== tg.parentId) {
        // Sensible size in the new parent when the widget had none for it.
        const m = this.manifestFor(this.nodeOf(w.primary)?.Properties.Type ?? '');
        const defaults = dropDefaults(m, this.kindOfContainer(tg.parentId), this.directionOf(tg.parentId));
        const props: Record<string, unknown> = this.nodeOf(w.primary)?.Properties ?? {};
        for (const [k, v] of Object.entries(defaults)) if (props[k] === undefined) extra[k] = v;
      }
      this.moveWidget(w.primary, tg.parentId, tg.index, extra);
    }
  }

  private finishResize(id: string, handle: Handle, parentKind: LayoutKind, size: { width: number; height: number }): void {
    if (!this.doc) return;
    if (parentKind === 'grid') {
      const parentId = this.parentOf(id)?.Properties.Id as string;
      const el = this.instance?.elementOf(parentId);
      const box = el ? this.rectOf(el) : rect(0, 0, 0, 0);
      const g = this.gridGeometry(parentId, box, []);
      const props: Record<string, unknown> = this.nodeOf(id)?.Properties ?? {};
      const zoom = this.zoom;
      const patch: Record<string, unknown> = {};
      if (handle !== 's') {
        patch['GridColumnSpan'] = spanFor(g.columns, g.columnGap, Number(props['GridColumn'] ?? 1) || 1, size.width * zoom);
        if (props['GridColumn'] === undefined) patch['GridColumn'] = 1;
      }
      if (handle !== 'e') {
        if (g.rows.length) {
          patch['GridRowSpan'] = spanFor(g.rows, g.rowGap, Number(props['GridRow'] ?? 1) || 1, size.height * zoom);
          if (props['GridRow'] === undefined) patch['GridRow'] = 1;
        } else {
          patch['Height'] = Math.round(size.height);
        }
      }
      this.setLayout(id, patch);
      return;
    }
    const patch: Record<string, unknown> = {};
    if (handle !== 's') patch['Width'] = Math.round(size.width);
    if (handle !== 'e') patch['Height'] = Math.round(size.height);
    const r = this.doc.setLayout(id, patch);
    if (!r.changed) {
      // Nothing changed: put the style of the drag back.
      void this.syncCanvasAfterNoop(id);
    }
    this.apply(r);
  }

  private async syncCanvasAfterNoop(id: string): Promise<void> {
    const el = this.instance?.elementOf(id);
    const n = this.nodeOf(id);
    if (!el || !n) return;
    const w = n.Properties['Width'];
    const h = n.Properties['Height'];
    el.style.width = typeof w === 'number' ? `${w}px` : typeof w === 'string' ? w : '';
    el.style.height = typeof h === 'number' ? `${h}px` : typeof h === 'string' ? h : '';
  }

  // -------------------------------------------------------------------------------------------------------------
  // Drag to bind popover

  /** Opens the popover at a drop point (it is placed inside the visible area after rendering, see `placePopover`). */
  openPopover(drag: BindDrag, on: Popover['on'], at: Point): void {
    this.focusPopover = true;
    this.bindPopover = { x: at.x, y: at.y, drag, on, pathIndex: 0, custom: '', deliverAs: 'ANY', confirm: undefined, message: '' };
  }

  /** Popover choice: binds (asking first when the target has a source) or links an event. */
  choose(target: Candidate | ActionEndpoint, confirmed = false): boolean {
    const p = this.bindPopover;
    if (!p || !this.doc) return false;
    if (p.drag.kind === 'event') {
      const ok = this.addEvent(eventLinkFor(p.drag, target as ActionEndpoint));
      if (ok) this.bindPopover = undefined;
      return ok;
    }
    const c = target as Candidate;
    const path = this.popoverPath();
    if (!path) {
      this.bindPopover = { ...p, message: t('b.badPath') };
      return false;
    }
    if (c.boundBy && !confirmed) {
      const same = c.boundBy.SourceArea === p.drag.area && c.boundBy.SourceId === p.drag.id && c.boundBy.SourceProperty === path.path;
      if (!same) {
        this.bindPopover = { ...p, confirm: c };
        return false;
      }
    }
    const ok = this.addBinding(bindingFor(p.drag, path, c, c.baseType === 'ANY' ? p.deliverAs : undefined));
    if (ok) this.bindPopover = undefined;
    return ok;
  }

  /** The path chosen in the popover (an offered option or the custom text). */
  popoverPath(): PathOption | undefined {
    const p = this.bindPopover;
    if (!p || p.drag.kind !== 'value') return undefined;
    if (p.pathIndex === -1) return customPath(p.drag, p.custom);
    return this.pathOptionsFor(p.drag)[p.pathIndex];
  }

  /** Keyboard alternative of drag to bind: opens the "Configure bindings" dialog. */
  configureBindings(source?: { area: string; id: string; property: string }, event?: { area: string; id: string; name: string }): void {
    this.escapeArm = undefined;
    this.dialog = {
      kind: 'bindings', sourceKey: source ? `${source.area}|${source.id}|${source.property}` : '', pathIndex: 0, custom: '', targetKey: '',
      onlySelection: this.selection.length > 0 || this.selectedData !== undefined, deliverAs: 'ANY' as BaseType,
      triggerKey: event ? `${event.area}|${event.id}|${event.name}` : '', serviceKey: '', confirm: false, message: '',
    };
  }

  // -------------------------------------------------------------------------------------------------------------
  // Keyboard

  private onKeyDown(e: KeyboardEvent): void {
    const target = e.composedPath()[0];
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && !e.altKey && key === 's') {
      e.preventDefault();
      void this.save();
      return;
    }
    if (this.dialog || isEditable(target)) return;
    if (e.key === 'Escape' && this.bindPopover) {
      e.preventDefault();
      this.bindPopover = undefined;
      return;
    }
    if (mod && !e.altKey && key === 'z' && !e.shiftKey) { e.preventDefault(); this.undo(); return; }
    if (mod && !e.altKey && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); this.redo(); return; }
    const inTree = target instanceof Element && !!target.closest('[role=tree]');
    const onCanvas = target === this.overlayElement;
    if (!onCanvas && !inTree) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); this.deleteSelection(); return; }
    if (mod && key === 'c') { e.preventDefault(); this.copySelection(); return; }
    if (mod && key === 'v') { e.preventDefault(); this.paste(); return; }
    if (mod && key === 'd') { e.preventDefault(); this.duplicateSelection(); return; }
    if (!onCanvas) return;
    const step = e.shiftKey ? SNAP : 1;
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const a = arrows[e.key];
    if (a) {
      e.preventDefault();
      if (!this.nudge(a[0], a[1])) this.selectNeighbour(e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (e.key === 'Escape') {
      const id = this.selection.at(-1);
      const parent = id ? this.parentOf(id) : undefined;
      this.select(parent ? [parent.Properties.Id] : []);
    }
  }

  /** Arrow keys on the canvas outside absolute containers: select the previous / next widget in tree order. */
  private selectNeighbour(delta: number): void {
    const order = this.instance?.nodes().map((n) => n.id) ?? [];
    if (order.length === 0) return;
    const cur = this.selection.at(-1);
    const i = cur ? order.indexOf(cur) : -1;
    const next = order[Math.max(0, Math.min(order.length - 1, i + delta))];
    if (next) {
      this.select([next]);
      this.announce(this.labelOf(next));
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Rendering

  private renderTopBar(): unknown {
    const m = this.meta;
    const h = this.history;
    const errors = this.errorCount;
    const warnings = summarize(this.problems).warnings;
    const dirty = this.isDirty;
    return html`<div class="topbar">
      <a class="btn" href="#/views" @click=${(e: Event) => this.onBack(e)}>${icon('back')}${t('b.backToViews')}</a>
      <div class="title">
        <h2 title=${m?.displayName ?? ''} data-title>${m ? this.displayText(m.displayName) : t('b.title')}</h2>
        ${m ? html`<span class="mono muted">${m.name}</span>
          <span class="chip ${m.status === 'PUBLISHED' ? 'published' : 'draft'}">${m.status === 'PUBLISHED' ? t('status.published', { version: m.version }) : t('status.draft')}</span>` : nothing}
        ${dirty ? html`<span class="chip">${t('studio.unsaved')}</span>` : nothing}
      </div>
      <span class="spacer"></span>
      <span class="live ${this.liveIsError ? 'error' : ''}" role="status" aria-live="polite" aria-atomic="true">${this.live}</span>
      <div class="group">
        <button class="btn icon-only" ?disabled=${!h?.canUndo()} @click=${() => this.undo()}
          title=${h?.undoLabel() ? t('b.undoWhat', { label: h.undoLabel() ?? '' }) : t('b.undo')} aria-label=${t('b.undo')}>${icon('undo')}</button>
        <button class="btn icon-only" ?disabled=${!h?.canRedo()} @click=${() => this.redo()}
          title=${h?.redoLabel() ? t('b.redoWhat', { label: h.redoLabel() ?? '' }) : t('b.redo')} aria-label=${t('b.redo')}>${icon('redo')}</button>
        <div class="rel" @focusout=${(e: FocusEvent) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) this.historyOpen = false; }}
          @keydown=${(e: KeyboardEvent) => { if (e.key === 'Escape') this.historyOpen = false; }}>
          <button class="btn icon-only" aria-haspopup="true" aria-expanded=${this.historyOpen ? 'true' : 'false'} ?disabled=${!h}
            @click=${() => { this.historyOpen = !this.historyOpen; }} title=${t('b.history')} aria-label=${t('b.history')}>${icon('history')}</button>
          ${this.historyOpen && h ? html`<div class="menu" role="menu" aria-label=${t('b.history')}>
            ${h.entries().slice().reverse().map((x) => html`<button role="menuitem" class=${x.undone ? 'undone' : ''} aria-current=${x.current ? 'true' : 'false'}
              @click=${() => this.goToHistory(x.index)}>${x.label}${x.saved ? html` <span class="chip">${t('b.savedMark')}</span>` : nothing}</button>`)}
          </div>` : nothing}
        </div>
      </div>
      <span class="sep"></span>
      <button class="btn" @click=${() => this.openParameters()}>${icon('tune')}${t('b.parameters')}</button>
      ${this.meta ? html`<button class="btn" data-action="page-settings" @click=${() => this.openPageSettings()}>${icon('view')}${t(this.meta.viewType === 'LAYOUT' ? 'b.layoutSettings' : 'b.pageSettings')}</button>` : nothing}
      <button class="btn" ?disabled=${!!this.busy} @click=${() => void this.save()} title="Ctrl+S">${icon('save')}${this.busy === 'save' ? t('studio.saving') : t('b.save')}</button>
      <button class="btn primary" ?disabled=${!!this.busy || errors > 0} @click=${() => void this.publish()}
        aria-describedby="publish-rule">${icon('publish')}${this.busy === 'publish' ? t('studio.publishing') : t('studio.publish')}</button>
      <span id="publish-rule" class="publish-rule ${errors > 0 ? 'blocked' : ''}">${errors > 0 ? t('b.publishRuleBlocked', { count: errors })
        : warnings > 0 ? t('b.publishRuleWarnings', { count: warnings }) : t('b.publishRule')}</span>
      <button class="btn" data-action="run" @click=${() => void this.run()} title=${t('b.runHint')}>${icon('play')}${t('views.run')}${icon('openNew')}</button>
    </div>`;
  }

  /** "Preview language" and "Preview theme" of the canvas (not stored; docs/presentation.md, "Builder warnings"). */
  private renderPreviewPickers(): TemplateResult {
    const locales = this.previewLocales;
    const themes = Array.isArray(this.themeChoices) ? this.themeChoices : [];
    return html`<label for="cv-locale" class="sr-only">${t('b.previewLocale')}</label>
      <select id="cv-locale" class="preview-pick" title=${t('b.previewLocale')} .value=${this.previewLocale} @focus=${() => this.requestUpdate()}
        @change=${(e: Event) => void this.setPreviewLocale((e.target as HTMLSelectElement).value)}>
        <option value="" ?selected=${this.previewLocale === ''}>${t('b.previewLocaleAuto')}</option>
        ${locales.map((l) => html`<option value=${l} ?selected=${this.previewLocale === l}>${l === 'default' ? t('b.previewLocaleDefault') : l}</option>`)}
        ${this.previewLocale && !locales.includes(this.previewLocale) ? html`<option value=${this.previewLocale} selected>${this.previewLocale}</option>` : nothing}
      </select>
      <label for="cv-theme" class="sr-only">${t('b.previewTheme')}</label>
      <select id="cv-theme" class="preview-pick" title=${t('b.previewTheme')} .value=${this.previewTheme}
        @change=${(e: Event) => void this.setPreviewTheme((e.target as HTMLSelectElement).value)}>
        <option value="" ?selected=${this.previewTheme === ''}>${t('b.previewViewTheme')}</option>
        ${themes.map((th) => html`<option value=${th.name} ?selected=${this.previewTheme === th.name}>${th.displayName || th.name}</option>`)}
      </select>`;
  }

  private onBack(e: Event): void {
    e.preventDefault();
    this.dispatchEvent(new CustomEvent('vs-builder-close', { bubbles: true, composed: true }));
  }

  openParameters(): void {
    const defs = this.doc?.parameters ?? {};
    this.dialog = {
      kind: 'parameters', error: '',
      rows: Object.entries(defs).map(([name, d]) => ({
        name, baseType: d.baseType, def: d.default === undefined ? '' : typeof d.default === 'string' ? d.default : JSON.stringify(d.default),
        required: d.required === true,
      })),
    };
  }

  /** The view is a LAYOUT: the canvas frame has a fixed height and the view fills it (as in the view host). */
  get isLayout(): boolean {
    return this.meta?.viewType === 'LAYOUT';
  }

  /** The view fills the frame: a LAYOUT, or a page whose root has `Fill: true`; the frame has a fixed height. */
  get fillsFrame(): boolean {
    return this.isLayout || rootFills(this.doc?.root);
  }

  private renderCanvas(): unknown {
    const f = this.frameSize();
    // A page grows with its content (minimum height); a layout or a page with Fill fills exactly the frame ("Fit to
    // window": the canvas).
    const frameHeight = this.fillsFrame ? `height:${f.height}px` : `min-height:${f.height}px`;
    const sizerW = Math.round(f.width * f.zoom + CANVAS_PAD * 2);
    const sizerH = Math.round(Math.max(f.height, this.contentHeight) * f.zoom + CANVAS_PAD * 2);
    const empty = this.doc && this.doc.root.Widgets.length === 0;
    return html`<div class="centre">
      <div class="canvas-bar" role="toolbar" aria-label=${t('b.canvasTools')}>
        <label for="cv-size" class="sr-only">${t('b.canvasSize')}</label>
        <select id="cv-size" .value=${this.canvasSize} @change=${(e: Event) => { this.canvasSize = (e.target as HTMLSelectElement).value as CanvasSize; }}>
          <option value="fit">${t('b.size.fit')}</option>
          <option value="desktop">${t('b.size.desktop')}</option>
          <option value="tablet">${t('b.size.tablet')}</option>
          <option value="phone">${t('b.size.phone')}</option>
        </select>
        <label for="cv-zoom" class="sr-only">${t('b.zoom')}</label>
        <select id="cv-zoom" .value=${this.zoomChoice} @change=${(e: Event) => { this.zoomChoice = (e.target as HTMLSelectElement).value as OrViewBuilder['zoomChoice']; }}>
          <option value="auto">${t('b.zoom.auto', { pct: Math.round(f.zoom * 100) })}</option>
          <option value="0.5">50 %</option><option value="0.75">75 %</option><option value="1">100 %</option><option value="1.25">125 %</option>
        </select>
        <button class="toggle" aria-pressed=${this.snap ? 'true' : 'false'} @click=${() => { this.snap = !this.snap; }} title=${t('b.snapHint')}>${icon('snap')}${t('b.snap')}</button>
        ${this.renderPreviewPickers()}
        <span class="spacer"></span>
        <button class="toggle" aria-pressed=${this.interact ? 'true' : 'false'} @click=${() => { this.interact = !this.interact; this.announce(this.interact ? t('b.interactOn') : t('b.interactOff')); }}
          title=${t('b.interactHint')}>${icon('interact')}${t('b.interact')}</button>
        <button class="toggle" aria-pressed=${this.liveData ? 'true' : 'false'} @click=${() => this.setLiveData(!this.liveData)}
          title=${t('b.liveHint')}>${icon('live')}${t('b.liveData')}</button>
      </div>
      <div class="scroller">
        <div class="sizer" style="width:${sizerW}px;height:${sizerH}px">
          <div class="frame" style="width:${f.width}px;${frameHeight};transform:scale(${f.zoom})">
            <div class="stage" style=${frameHeight}></div>
          </div>
          <div class="overlay ${this.interact ? 'interact' : ''}" tabindex="0" role="application" aria-roledescription=${t('b.canvas')}
            aria-label=${t('b.canvasLabel')} aria-describedby="canvas-keys"
            @pointerdown=${(e: PointerEvent) => this.onCanvasDown(e)} @pointermove=${(e: PointerEvent) => this.onCanvasMove(e)}
            @pointerleave=${() => this.onCanvasLeave()}></div>
          <span id="canvas-keys" class="sr-only">${t('b.canvasKeys')}</span>
        </div>
        ${empty && !this.hintDismissed ? html`<div class="hint-card" role="note">
          <h3>${t('b.hint.title')}</h3>
          <ol><li>${t('b.hint.1')}</li><li>${t('b.hint.2')}</li><li>${t('b.hint.3')}</li><li>${t('b.hint.4')}</li></ol>
          <div class="row"><button class="btn small" @click=${() => this.dismissHint()}>${t('b.hint.dismiss')}</button></div>
        </div>` : nothing}
        ${this.canvasError ? html`<div class="canvas-state"><div class="notice error" role="alert">${t('b.canvasFailed')}<br>${this.canvasError}
          <div class="row" style="margin-top:6px"><button class="btn small" @click=${() => void this.mountCanvas()}>${t('common.retry')}</button></div></div></div>` : nothing}
      </div>
    </div>`;
  }

  override render(): unknown {
    const s = this.loadState;
    if (s.kind === 'forbidden') {
      return html`<div class="panel-pad"><div class="notice" role="alert">${t('b.forbidden')}</div>
        <div><a class="btn" href=${standaloneRunUrl(this.view, runRealms(this.session))}
          target=${runWindowName(this.view)}>${icon('play')}${t('views.run')}</a></div></div>`;
    }
    if (s.kind === 'loading' || s.kind === 'idle' || !this.doc) {
      return html`<div class="panel-pad">${s.kind === 'error'
        ? html`<div class="notice error" role="alert">${s.message}</div><div><button class="btn" @click=${() => void this.load()}>${t('common.retry')}</button></div>`
        : html`<span class="muted">${t('common.loading')}</span>`}</div>`;
    }
    return html`
      <div @keydown=${(e: KeyboardEvent) => this.onKeyDown(e)} style="display:contents">
        ${this.renderTopBar()}
        <vs-split class="main" storage-key="builder-left" .size=${270} .min=${200} .max=${480} label=${t('b.split.left')}>
          <div slot="start" style="height:100%">${renderLeft(this)}</div>
          <vs-split slot="end" storage-key="builder-right" size-end .size=${360} .min=${280} .max=${720} label=${t('b.split.right')} style="height:100%">
            <div slot="start" style="height:100%">${this.renderCanvas()}</div>
            <div slot="end" style="height:100%">${renderRight(this)}</div>
          </vs-split>
        </vs-split>
      </div>
      ${renderPopover(this)}
      <div class="drag-layer" aria-hidden="true"></div>
      <dialog class=${this.dialog?.kind === 'bindings' ? 'wide' : ''} aria-label=${t('dialog.aria')} @close=${() => this.cancelDialog()}
        @cancel=${(e: Event) => e.preventDefault()} @keydown=${(e: KeyboardEvent) => this.onDialogKey(e)}>${renderDialog(this)}</dialog>
    `;
  }

  /** Closes the dialog as "cancel" (a pending leave question resolves false). */
  cancelDialog(): void {
    const d = this.dialog;
    if (!d) return;
    this.dialog = undefined;
    if (d.kind === 'leave') d.resolve(false);
  }

  /**
   * Escape in a dialog (rule in `dialogEscape`): closes it, except on a control with a list of its own (a drop-down
   * select): there the first Escape belongs to the control and a second one within 1.5 s closes the dialog. The
   * browser's own `cancel` of the modal dialog is suppressed, so that only this rule decides.
   */
  private onDialogKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    const target = e.composedPath()[0] ?? null;
    const now = Date.now();
    if (dialogEscape(target, this.escapeArm, now) === 'control') {
      this.escapeArm = target ? { target, at: now } : undefined;
      return;
    }
    e.preventDefault();
    this.escapeArm = undefined;
    this.cancelDialog();
  }
}

/** A test value typed by the user: JSON when it parses (numbers, booleans), else the text. */
function parseLoose(text: string): unknown {
  const t2 = text.trim();
  try {
    return JSON.parse(t2) as unknown;
  } catch {
    return t2;
  }
}

// The builder is a chunk of its own (`loadBuilder` in `src/lazy.ts`): it defines its element when it is loaded.
if (!customElements.get('or-view-builder')) customElements.define('or-view-builder', OrViewBuilder);
