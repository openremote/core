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
 * `<vs-widget-studio>`: widget list, code editor, live preview and test console (the "Widget Studio" view of
 * `<or-widgets-page>`). The page never executes draft code: the preview runs in the sandboxed frame.
 */
import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { ApiError, describeError, inUseOf, type ApiClient, type ErrorDetail, type InUse } from '../core/api.js';
import { hasDefaultExport, scanSpecifiers } from '../core/loader.js';
import { locateJsonPath, normalizeManifest, parseJson, parseProblemPath, positionAt } from '../core/manifest.js';
import { adoptManifestExport, manifestTabText, writeManifestBlock } from '../core/manifest-block.js';
import { buildFormFields, reconcileValues, type FormField } from '../core/props-form.js';
import type { Session } from '../core/session.js';
import { NAME_PATTERN, type ImportMap, type Widget, type WidgetManifest, type WidgetSummary } from '../core/types.js';
import type { EditorMarker, VsCodeEditor } from '../editor/code-editor.js';
import { PreviewController, type PreviewStatus } from '../sandbox/preview-controller.js';
import { PreviewPresentation } from '../sandbox/preview-presentation.js';
import type { RequestMethod } from '../sandbox/protocol.js';
import { appFileUrl } from '../app-base.js';
import { dialogKeyAction, LiveAnnouncer } from '../ui/a11y.js';
import { icon } from '../ui/icons.js';
import { renderInUse, renderInUseFooter } from '../ui/in-use.js';
import { t } from '../ui/i18n.js';
import { usageApiOf } from '../packaging/where-used.js';
import { baseStyles } from '../ui/styles.js';
import type { LibraryContext } from './library-context.js';
import { createFromTemplate, TEMPLATE_IDS, type TemplateId } from './templates.js';
import type { ConsoleEntry, EventEntry, PreviewLook, VsTestConsole, Problem } from './test-console.js';

const MAX_LOG = 1000;
const THEME_DEFAULTS = ['#ffffff', '#f9f9f9', '#4c4c4c', '#4d9d2a', '#cccccc', '#be0000'];
const SERVER_OWNER = 'view-studio-server';

type Busy = 'save' | 'publish' | 'deprecate' | 'create' | 'clone' | 'delete' | undefined;
type StageMode = 'auto' | 'manifest' | 'custom';
type WriteAction = 'save' | 'publish' | 'deprecate';

type Dialog =
  | { kind: 'new'; name: string; displayName: string; category: string; template: TemplateId; error: string; details: ErrorDetail[] }
  | { kind: 'clone'; name: string; displayName: string; error: string; details: ErrorDetail[] }
  | { kind: 'delete'; error: string; details: ErrorDetail[]; inUse?: InUse; confirming?: boolean }
  | { kind: 'deprecate' }
  | { kind: 'conflict'; action: WriteAction; updatedBy: string; updatedAt: string; revision: number }
  | { kind: 'leave'; resolve: (ok: boolean) => void }
  | { kind: 'adopt' };

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Problems from a stack trace line `widget.js:LINE:COL` (the frame maps the module URL to that name). */
function stackPosition(stack: string): { line: number; column: number } | undefined {
  const m = /widget\.js:(\d+):(\d+)/.exec(stack);
  return m ? { line: Number(m[1]), column: Number(m[2]) } : undefined;
}

export function nameProblem(name: string, existing: readonly WidgetSummary[]): string {
  if (name === '') return t('dialog.name.required');
  if (!NAME_PATTERN.test(name)) return t('dialog.name.pattern');
  if (existing.some((w) => w.name === name)) return t('dialog.name.taken');
  return '';
}

export class VsWidgetStudio extends LitElement {
  static override properties = {
    session: { attribute: false },
    api: { attribute: false },
    libraries: { attribute: false },
    widgetId: { type: String, attribute: 'widget-id' },
    widgets: { state: true },
    listState: { state: true },
    query: { state: true },
    collapsed: { state: true },
    current: { state: true },
    openState: { state: true },
    manifest: { state: true },
    fields: { state: true },
    values: { state: true },
    setByWidget: { state: true },
    events: { state: true },
    entries: { state: true },
    problems: { state: true },
    previewStatus: { state: true },
    previewMessage: { state: true },
    mountedMs: { state: true },
    stageMode: { state: true },
    customSize: { state: true },
    busy: { state: true },
    live: { state: true },
    liveIsError: { state: true },
    dialog: { state: true },
    blockConflict: { state: true },
    look: { state: true },
  };

  declare session: Session | undefined;
  declare api: ApiClient | undefined;
  /** Locale and theme of the preview for the test console's pickers (docs/presentation.md). */
  declare look: PreviewLook | undefined;
  declare libraries: LibraryContext | undefined;
  declare widgetId: string;
  declare widgets: WidgetSummary[];
  declare listState: { loading: boolean; error: string };
  declare query: string;
  declare collapsed: Set<string>;
  declare current: Widget | undefined;
  declare openState: { loading: boolean; error: string };
  declare manifest: WidgetManifest | undefined;
  declare fields: FormField[];
  declare values: Record<string, unknown>;
  declare setByWidget: Set<string>;
  declare events: EventEntry[];
  declare entries: ConsoleEntry[];
  declare problems: Problem[];
  declare previewStatus: PreviewStatus;
  declare previewMessage: string;
  declare mountedMs: number | undefined;
  declare stageMode: StageMode;
  declare customSize: { width: number; height: number };
  declare busy: Busy;
  declare live: string;
  declare liveIsError: boolean;
  declare dialog: Dialog | undefined;
  /** widget.js exports `manifest` outside the generated block. */
  declare blockConflict: boolean;

  private preview: PreviewController | undefined;
  private presentation: PreviewPresentation | undefined;
  private previewTimer: ReturnType<typeof setTimeout> | undefined;
  private previewGeneration = 0;
  private manifestRaw: unknown = {};
  /** Problems by group; `problems` is their concatenation. */
  private problemGroups = { editor: [] as Problem[], local: [] as Problem[], server: [] as Problem[], runtime: [] as Problem[] };
  private importMapCache: ImportMap | undefined;
  private openSeq = 0;
  private openingId = '';
  private readonly announcer = new LiveAnnouncer((text) => { this.live = text; });
  private readonly beforeUnload = (e: BeforeUnloadEvent): void => {
    if (this.isDirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  };

  static override styles = [baseStyles, css`
    :host { display: flex; flex-direction: column; min-height: 0; height: 100%; background: var(--vs-bg); }
    .toolbar { display: flex; align-items: center; gap: 8px; padding: 6px 12px; background: var(--vs-surface); border-bottom: 1px solid var(--vs-border); min-height: 46px; flex-wrap: wrap; }
    .toolbar .title { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
    .toolbar .title h2 { font-size: 16px; font-weight: 500; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .toolbar .spacer { flex: 1; }
    .live { font-size: 12px; max-width: 40ch; white-space: pre-line; }
    .live.error { color: var(--vs-error); }
    vs-split.main { flex: 1 1 auto; }
    .list { display: flex; flex-direction: column; min-height: 0; height: 100%; background: var(--vs-surface); }
    .list-head { display: grid; gap: 6px; padding: 8px; border-bottom: 1px solid var(--vs-border); }
    .list-head input { width: 100%; }
    .list-body { flex: 1 1 auto; overflow: auto; }
    .group-head { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 4px; width: 100%; padding: 6px 8px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--vs-muted); cursor: pointer; }
    .group-head:focus-visible { outline: 2px solid var(--vs-primary); outline-offset: -2px; }
    .group-head svg { width: 16px; height: 16px; fill: currentColor; }
    ul.items { list-style: none; margin: 0; padding: 0; }
    ul.items button { all: unset; box-sizing: border-box; display: grid; gap: 2px; width: 100%; padding: 6px 10px 6px 24px; cursor: pointer; border-left: 3px solid transparent; }
    ul.items button:hover { background: var(--vs-hover); }
    ul.items button[aria-current=true] { background: var(--vs-selected); border-left-color: var(--vs-primary); }
    ul.items button:focus-visible { outline: 2px solid var(--vs-primary); outline-offset: -2px; }
    .item-name { font-size: 13px; font-weight: 500; }
    .item-meta { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; font-size: 11px; }
    .empty { padding: 16px; color: var(--vs-muted); font-size: 13px; }
    .centre { display: flex; flex-direction: column; height: 100%; min-height: 0; }
    .centre vs-code-editor { flex: 1 1 auto; }
    .banner { padding: 6px 12px; font-size: 12px; display: flex; gap: 8px; align-items: center; border-bottom: 1px solid var(--vs-border); }
    .banner.warn { background: color-mix(in srgb, var(--vs-warn) 8%, var(--vs-surface)); }
    .banner.info { background: var(--vs-bg); }
    .preview { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--vs-surface); }
    .preview-head { display: flex; gap: 6px; align-items: center; padding: 4px 8px; border-bottom: 1px solid var(--vs-border); flex-wrap: wrap; font-size: 12px; }
    .preview-head .label { font-weight: 500; font-size: 13px; }
    .preview-head input[type=number] { width: 72px; }
    .status { font-size: 12px; }
    .status.failed, .status.stopped { color: var(--vs-error); }
    .stage-host { flex: 1 1 auto; min-height: 0; position: relative; overflow: auto; background:
      repeating-conic-gradient(color-mix(in srgb, var(--vs-border) 25%, transparent) 0% 25%, transparent 0% 50%) 50% / 16px 16px; }
    .stage-host iframe { display: block; border: 0; width: 100%; height: 100%; background: transparent; }
    .stage-host.fixed iframe { width: var(--frame-w); height: var(--frame-h); margin: 12px; box-shadow: 0 0 0 1px var(--vs-border); background: var(--vs-surface); }
    .overlay { position: absolute; inset: 0; display: grid; place-content: center; gap: 10px; padding: 20px; text-align: center; background: color-mix(in srgb, var(--vs-surface) 92%, transparent); }
    .placeholder { display: grid; place-content: center; height: 100%; color: var(--vs-muted); padding: 24px; text-align: center; gap: 6px; }
    vs-test-console { height: 100%; }
    .radio { display: flex; gap: 6px; align-items: flex-start; font-weight: 400; font-size: 13px; }
    .radio small { display: block; color: var(--vs-muted); }
  `];

  constructor() {
    super();
    this.widgetId = '';
    this.widgets = [];
    this.listState = { loading: false, error: '' };
    this.query = '';
    this.collapsed = new Set();
    this.current = undefined;
    this.openState = { loading: false, error: '' };
    this.manifest = undefined;
    this.fields = [];
    this.values = {};
    this.setByWidget = new Set();
    this.events = [];
    this.entries = [];
    this.problems = [];
    this.previewStatus = 'idle';
    this.previewMessage = '';
    this.mountedMs = undefined;
    this.stageMode = 'auto';
    this.customSize = { width: 480, height: 300 };
    this.busy = undefined;
    this.live = '';
    this.liveIsError = false;
    this.dialog = undefined;
    this.blockConflict = false;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Lifecycle

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener('beforeunload', this.beforeUnload);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener('beforeunload', this.beforeUnload);
    this.announcer.dispose();
    this.preview?.dispose();
    this.preview = undefined;
    if (this.previewTimer !== undefined) clearTimeout(this.previewTimer);
  }

  protected override firstUpdated(): void {
    void this.loadList();
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has('widgetId') && this.widgetId && this.widgetId !== this.current?.id && this.widgetId !== this.openingId) void this.open(this.widgetId);
    if (changed.has('widgetId') && !this.widgetId && this.current) this.closeWidget();
    if (changed.has('dialog')) {
      const dlg = this.renderRoot.querySelector('dialog');
      if (dlg && this.dialog && !dlg.open) dlg.showModal();
      if (dlg && !this.dialog && dlg.open) dlg.close();
    }
    if (changed.has('current') || changed.has('stageMode') || changed.has('customSize') || changed.has('manifest')) this.applyStage();
  }

  private get editor(): VsCodeEditor | null {
    return this.renderRoot.querySelector('vs-code-editor');
  }

  private get testConsole(): VsTestConsole | null {
    return this.renderRoot.querySelector('vs-test-console');
  }

  get readOnly(): boolean {
    return !this.session?.can.writeWidgets || this.current?.isBuiltin === true;
  }

  get isDirty(): boolean {
    return !this.readOnly && this.current !== undefined && (this.editor?.anyDirty ?? false);
  }

  /** Status messages go through the toolbar's aria-live region ("Draft saved.", "Published version 2.", errors). */
  private announce(text: string, isError = false): void {
    this.liveIsError = isError;
    this.announcer.announce(text);
  }

  private emitRoute(id: string): void {
    this.dispatchEvent(new CustomEvent('vs-route', { detail: { route: id }, bubbles: true, composed: true }));
  }

  /** Resolves true when it is fine to leave the current widget (no unsaved changes, or the user chose). */
  confirmLeave(): Promise<boolean> {
    if (!this.isDirty) return Promise.resolve(true);
    return new Promise((resolve) => { this.dialog = { kind: 'leave', resolve }; });
  }

  // -------------------------------------------------------------------------------------------------------------
  // List

  async loadList(): Promise<void> {
    if (!this.api) return;
    this.listState = { loading: true, error: '' };
    try {
      this.widgets = await this.api.listWidgets();
      this.listState = { loading: false, error: '' };
    } catch (e) {
      this.listState = { loading: false, error: describeError(e) };
    }
  }

  private upsertSummary(w: WidgetSummary): void {
    const i = this.widgets.findIndex((x) => x.id === w.id);
    const next = [...this.widgets];
    if (i >= 0) next[i] = w; else next.push(w);
    next.sort((a, b) => a.name.localeCompare(b.name));
    this.widgets = next;
  }

  private async select(id: string): Promise<void> {
    if (id === this.current?.id) return;
    if (!(await this.confirmLeave())) return;
    this.emitRoute(id);
    await this.open(id);
  }

  private renderList(): unknown {
    const q = this.query.trim().toLowerCase();
    const visible = this.widgets.filter((w) => !q || w.name.includes(q) || w.displayName.toLowerCase().includes(q));
    const groups = new Map<string, WidgetSummary[]>();
    for (const w of visible) {
      const c = w.category?.trim() || t('list.uncategorized');
      groups.set(c, [...(groups.get(c) ?? []), w]);
    }
    const names = [...groups.keys()].sort((a, b) => a.localeCompare(b));
    return html`<div class="list">
      <div class="list-head">
        <input type="search" aria-label=${t('list.search')} placeholder=${t('list.search')} .value=${this.query}
          @input=${(e: Event) => { this.query = (e.target as HTMLInputElement).value; }}>
        ${this.session?.can.writeWidgets ? html`<button class="btn primary" @click=${this.openNewDialog}>${icon('add')}${t('list.new')}</button>` : nothing}
      </div>
      <div class="list-body" aria-busy=${this.listState.loading ? 'true' : 'false'}>
        ${this.listState.error ? html`<div class="notice error" role="alert">${this.listState.error}
          <button class="btn small" @click=${() => void this.loadList()}>${t('common.retry')}</button></div>` : nothing}
        ${this.listState.loading && this.widgets.length === 0 ? html`<div class="empty">${t('common.loading')}</div>` : nothing}
        ${!this.listState.loading && !this.listState.error && visible.length === 0
          ? html`<div class="empty">${this.widgets.length === 0 ? t('list.empty') : t('list.noMatch')}</div>` : nothing}
        <nav aria-label=${t('list.aria')}>
          ${names.map((name) => {
            const open = !this.collapsed.has(name) || q !== '';
            const items = groups.get(name) ?? [];
            return html`<div>
              <button class="group-head" aria-expanded=${open ? 'true' : 'false'} @click=${() => {
                const next = new Set(this.collapsed);
                if (next.has(name)) next.delete(name); else next.add(name);
                this.collapsed = next;
              }}>${icon(open ? 'expanded' : 'collapsed')}${name} (${items.length})</button>
              ${open ? html`<ul class="items">${items.map((w) => html`<li><button aria-current=${w.id === this.current?.id ? 'true' : 'false'}
                @click=${() => void this.select(w.id)}>
                <span class="item-name">${w.displayName}</span>
                <span class="item-meta"><span class="mono muted">${w.name}</span>${this.renderChips(w)}</span>
              </button></li>`)}</ul>` : nothing}
            </div>`;
          })}
        </nav>
      </div>
    </div>`;
  }

  private renderChips(w: WidgetSummary): unknown {
    return html`
      ${w.isBuiltin ? html`<span class="chip builtin">${t('status.builtin')}</span>` : nothing}
      ${w.status === 'DRAFT' ? html`<span class="chip draft">${t('status.draft')}</span>` : nothing}
      ${w.status === 'PUBLISHED' ? html`<span class="chip published">${t('status.published', { version: w.version })}</span>` : nothing}
      ${w.status === 'DEPRECATED' ? html`<span class="chip deprecated">${t('status.deprecated', { version: w.version })}</span>` : nothing}`;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Opening a widget

  private closeWidget(): void {
    this.current = undefined;
    this.manifest = undefined;
    this.fields = [];
    this.values = {};
    this.preview?.dispose();
    this.preview = undefined;
  }

  /** Opens a widget (`prefetched`: the full object, if the caller has just read it). */
  async open(id: string, prefetched?: Widget): Promise<void> {
    if (!this.api) return;
    const seq = ++this.openSeq;
    this.openingId = id;
    this.openState = { loading: true, error: '' };
    let w: Widget;
    try {
      w = prefetched && prefetched.id === id ? prefetched : await this.api.getWidget(id);
    } catch (e) {
      if (seq !== this.openSeq) return;
      this.openingId = '';
      this.openState = { loading: false, error: e instanceof ApiError && e.status === 404 ? t('studio.notFound') : describeError(e) };
      this.current = undefined;
      return;
    }
    if (seq !== this.openSeq) return;
    this.openingId = '';
    this.openState = { loading: false, error: '' };
    this.current = w;
    // The list shows what the header shows.
    this.upsertSummary(w);
    this.events = [];
    this.entries = [];
    this.setByWidget = new Set();
    this.problemGroups = { editor: [], local: [], server: [], runtime: [] };
    this.syncProblems();
    const editable = !this.readOnly;
    const src = (editable ? (w.draft ?? w.published) : (w.published ?? w.draft)) ?? { code: '', css: '', manifest: {} };
    // Canonical text; the property order comes from the block in widget.js (the server's jsonb does not keep it).
    const manifestText = manifestTabText(src.manifest, src.code);
    const tab = parseJson(manifestText);
    this.manifestRaw = tab.ok ? tab.value : src.manifest;
    this.manifest = normalizeManifest(this.manifestRaw, w.name);
    this.fields = buildFormFields(this.manifest);
    this.values = reconcileValues(this.fields, {}, []);
    await this.updateComplete;
    this.editor?.setDocuments(w.id, { js: src.code, css: src.css, manifest: manifestText });
    this.ensurePreview();
    void this.loadImportMap().then(() => this.runLocalChecks());
    this.schedulePreview(true);
  }

  private async loadImportMap(): Promise<void> {
    try {
      this.importMapCache = await this.libraries?.importMap();
    } catch {
      this.importMapCache = undefined;
    }
  }

  /**
   * Called by the page when the studio is shown again and when the server changed things behind it: a library upload
   * or delete can republish built-ins. `librariesChanged`: the import map and the preview are reloaded as well.
   */
  async resume(librariesChanged: boolean): Promise<void> {
    if (librariesChanged) {
      await this.loadImportMap();
      this.runLocalChecks();
      this.schedulePreview(true);
    }
    await this.refreshFromServer();
  }

  /** The widget list and the open widget's header show the server's current version and status. */
  async refreshFromServer(): Promise<void> {
    await this.loadList();
    const before = this.current;
    if (!before || !this.api || this.busy) return;
    let latest: Widget;
    try {
      latest = await this.api.getWidget(before.id);
    } catch {
      return; // gone or unreachable: the list shows it, the next action reports it
    }
    const now = this.current;
    if (!now || now.id !== latest.id || this.busy) return;
    if (latest.revision === now.revision) {
      this.current = latest;
    } else if (!this.isDirty) {
      // Changed on the server (for example a built-in republished by the sync), nothing unsaved here: show it.
      await this.open(latest.id, latest);
      return;
    } else {
      // Unsaved edits stay, with the revision they are based on: a save then offers "reload" or "overwrite".
      this.current = { ...latest, revision: now.revision, draft: now.draft };
    }
    this.upsertSummary(latest);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Preview

  private ensurePreview(): void {
    if (this.preview) return;
    const container = this.renderRoot.querySelector('.stage-host') as HTMLElement | null;
    if (!container) return;
    this.preview = new PreviewController({
      sandboxUrl: appFileUrl('sandbox.html'),
      container,
      callbacks: {
        onStatus: (status, message) => {
          this.previewStatus = status;
          this.previewMessage = message ?? '';
          if (status === 'stopped') this.addRuntimeProblem({ source: 'runtime', severity: 'error', message: message ?? '' });
        },
        onMounted: (_seq, ms) => { this.mountedMs = ms; },
        onEvent: (name, payload) => { this.events = [...this.events, { time: Date.now(), name, payload }].slice(-MAX_LOG); },
        onProp: (name, value) => {
          this.values = { ...this.values, [name]: value };
          this.setByWidget = new Set([...this.setByWidget, name]);
        },
        // origin 'extension': a browser extension's script in the frame; the Console groups it apart, uncounted.
        onConsole: (level, args, origin) => { this.entries = [...this.entries, { time: Date.now(), level, text: args.join(' '), ...(origin ? { origin } : {}) }].slice(-MAX_LOG); },
        onRequest: (id, method, args) => void this.answerRequest(id, method, args),
        onError: (err) => {
          const pos = stackPosition(err.stack) ?? stackPosition(err.message);
          const problem: Problem = { source: err.phase, severity: 'error', message: err.message };
          if (pos) Object.assign(problem, { doc: 'js', line: pos.line, column: pos.column });
          this.addRuntimeProblem(problem);
          this.entries = [...this.entries, { time: Date.now(), level: 'error' as const, text: `[${err.phase}] ${err.message}` }].slice(-MAX_LOG);
        },
      },
    });
    this.applyStage();
  }

  private schedulePreview(immediate = false): void {
    if (this.previewTimer !== undefined) clearTimeout(this.previewTimer);
    this.previewTimer = setTimeout(() => void this.refreshPreview(), immediate ? 0 : 300);
  }

  private theme(): Record<string, string> {
    const cs = getComputedStyle(this);
    const out: Record<string, string> = {};
    THEME_DEFAULTS.forEach((fallback, i) => {
      const name = `--or-app-color${i + 1}`;
      out[name] = cs.getPropertyValue(name).trim() || fallback;
    });
    return out;
  }

  /** Texts, themes and state definitions of the realm for the preview; read once (quietly without the endpoints). */
  private previewPresentation(): PreviewPresentation | undefined {
    if (!this.session) return undefined;
    this.presentation ??= new PreviewPresentation(this.api ?? {}, this.session.locale, () => this.theme());
    return this.presentation;
  }

  private syncLook(): void {
    const p = this.presentation;
    this.look = p ? { locale: p.locale, locales: [...p.locales], themes: p.themes.map((x) => ({ ...x })), themeName: p.themeName } : undefined;
  }

  /** A locale or theme switch of the widget (`ctx.i18n.setLocale`, `ctx.theming.setTheme`) or of the pickers. */
  private async answerRequest(id: number | undefined, method: RequestMethod, args: string | null): Promise<void> {
    const p = this.previewPresentation();
    if (!p) return;
    if (method === 'setLocale') {
      if (args) await p.setLocale(args);
      this.preview?.setLocale(p.locale, p.tokens, p.resolved, id);
    } else {
      await p.setTheme(args);
      this.preview?.setTheme(p.theme(), p.themeName ?? undefined, id);
    }
    this.syncLook();
  }

  private async refreshPreview(): Promise<void> {
    const editor = this.editor;
    if (!this.current || !editor || !this.session) return;
    this.ensurePreview();
    const generation = ++this.previewGeneration;
    const presentation = this.previewPresentation();
    await presentation?.init();
    this.syncLook();
    const code = editor.getValue('js');
    const cssText = editor.getValue('css');
    this.applyManifestText(editor.getValue('manifest'));
    this.runLocalChecks();
    let libraries = { imports: {}, styles: {}, scripts: {} };
    try {
      if (this.libraries) libraries = await this.libraries.sourcesFor(code);
    } catch (e) {
      this.entries = [...this.entries, { time: Date.now(), level: 'error' as const, text: t('studio.librariesFailed', { reason: describeError(e) }) }];
    }
    if (generation !== this.previewGeneration || !this.preview) return;
    this.problemGroups.runtime = [];
    this.syncProblems();
    this.mountedMs = undefined;
    this.preview.load({
      code, css: cssText, manifest: this.manifestRaw, props: { ...this.values }, libraries,
      theme: this.theme(), locale: this.session.locale, tokens: {}, ...(presentation?.payload() ?? {}), realm: this.session.realm,
    });
  }

  private restartPreview(): void {
    this.libraries?.invalidate();
    void this.loadImportMap().then(() => {
      this.preview?.restart();
      this.schedulePreview(true);
    });
  }

  private stageSize(): { width: number; height: number } {
    if (this.stageMode === 'manifest') return this.manifest?.defaultSize ?? { width: 480, height: 300 };
    if (this.stageMode === 'custom') return this.customSize;
    return { width: 0, height: 0 };
  }

  private applyStage(): void {
    const host = this.renderRoot.querySelector('.stage-host') as HTMLElement | null;
    if (!host) return;
    const size = this.stageSize();
    const fixed = size.width > 0 && size.height > 0;
    host.classList.toggle('fixed', fixed);
    host.style.setProperty('--frame-w', `${size.width}px`);
    host.style.setProperty('--frame-h', `${size.height}px`);
    this.preview?.resize(size.width, size.height);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Manifest, problems and local checks

  private applyManifestText(text: string): void {
    const parsed = parseJson(text);
    const local: Problem[] = this.problemGroups.local.filter((p) => p.source !== 'manifest');
    if (!parsed.ok) {
      local.push({ source: 'manifest', severity: 'error', doc: 'manifest', message: t('studio.manifestJson', { reason: parsed.error ?? '' }) });
    } else {
      const previousFields = this.fields;
      this.manifestRaw = parsed.value;
      this.manifest = normalizeManifest(parsed.value, this.current?.name);
      const nextFields = buildFormFields(this.manifest);
      if (JSON.stringify(nextFields) !== JSON.stringify(previousFields)) {
        this.values = reconcileValues(nextFields, this.values, previousFields);
        this.fields = nextFields;
      }
      const name = (parsed.value as { name?: unknown } | null)?.name;
      if (this.current && name !== this.current.name) {
        const at = locateJsonPath(text, ['name']);
        const pos = at ? positionAt(text, at.start) : undefined;
        local.push({ source: 'manifest', severity: 'error', doc: 'manifest', path: 'manifest.name', message: t('studio.manifestName', { name: this.current.name }), ...(pos ? { line: pos.line, column: pos.column } : {}) });
      }
    }
    this.problemGroups.local = local;
    this.syncProblems();
  }

  /** The server's publish checks, run locally as warnings so that problems show up while typing. */
  private runLocalChecks(): void {
    const editor = this.editor;
    if (!editor || !this.current || !this.session) return;
    const code = editor.getValue('js');
    const local = this.problemGroups.local.filter((p) => p.source === 'manifest');
    const limits = this.session.limits;
    if (code.trim() === '') local.push({ source: 'code', severity: 'warning', doc: 'js', message: t('check.empty') });
    else if (!hasDefaultExport(code)) local.push({ source: 'code', severity: 'warning', doc: 'js', message: t('check.noDefault') });
    const block = writeManifestBlock(code, this.manifestRaw);
    this.blockConflict = block.status === 'conflict';
    if (this.blockConflict) local.push({ source: 'code', severity: 'warning', doc: 'js', message: t('check.blockConflict') });
    const map = this.importMapCache;
    for (const s of scanSpecifiers(code)) {
      if (s.kind !== 'bare') {
        local.push({ source: 'code', severity: 'warning', doc: 'js', line: s.line, message: t('check.notBare', { specifier: s.value }) });
      } else if (map && !Object.prototype.hasOwnProperty.call(map.imports, s.value)) {
        local.push({ source: 'code', severity: 'warning', doc: 'js', line: s.line, message: t('check.unknownImport', { specifier: s.value }) });
      }
    }
    if (byteLength(code) > limits.widgetCodeBytes) local.push({ source: 'code', severity: 'error', doc: 'js', message: t('check.tooLarge', { file: 'widget.js' }) });
    if (byteLength(editor.getValue('css')) > limits.widgetCssBytes) local.push({ source: 'code', severity: 'error', doc: 'css', message: t('check.tooLarge', { file: 'widget.css' }) });
    if (byteLength(editor.getValue('manifest')) > limits.manifestBytes) local.push({ source: 'manifest', severity: 'error', doc: 'manifest', message: t('check.tooLarge', { file: 'manifest.json' }) });
    this.problemGroups.local = local;
    this.syncProblems();
  }

  private syncEditorMarkers(): void {
    const editor = this.editor;
    if (!editor) return;
    const out: Problem[] = [];
    for (const m of editor.errorMarkers('js', [SERVER_OWNER])) out.push({ source: 'syntax', severity: 'error', doc: 'js', line: m.line, column: m.column, message: m.message });
    for (const m of editor.errorMarkers('manifest', [SERVER_OWNER])) out.push({ source: 'manifest', severity: 'error', doc: 'manifest', line: m.line, column: m.column, message: m.message });
    for (const m of editor.errorMarkers('css', [SERVER_OWNER])) out.push({ source: 'syntax', severity: 'error', doc: 'css', line: m.line, column: m.column, message: m.message });
    this.problemGroups.editor = out;
    this.syncProblems();
  }

  private addRuntimeProblem(p: Problem): void {
    this.problemGroups.runtime = [...this.problemGroups.runtime, p].slice(-50);
    this.syncProblems();
  }

  private syncProblems(): void {
    const g = this.problemGroups;
    this.problems = [...g.server, ...g.editor, ...g.local, ...g.runtime];
  }

  /** Server problem details to Problems entries and editor markers (`manifest.*` paths are located in the JSON). */
  private applyServerDetails(details: readonly ErrorDetail[], fallback: string): void {
    const editor = this.editor;
    const manifestText = editor?.getValue('manifest') ?? '';
    const code = editor?.getValue('js') ?? '';
    const problems: Problem[] = [];
    const markers: EditorMarker[] = [];
    const codeMarkers: EditorMarker[] = [];
    for (const d of details.length ? details : [{ path: '', message: fallback }]) {
      const segments = parseProblemPath(d.path);
      if (segments) {
        const at = locateJsonPath(manifestText, segments);
        const start = at ? positionAt(manifestText, at.start) : undefined;
        const end = at ? positionAt(manifestText, at.end) : undefined;
        problems.push({ source: 'server', severity: 'error', doc: 'manifest', path: d.path, message: d.message, ...(start ? { line: start.line, column: start.column } : {}) });
        if (start && end) markers.push({ line: start.line, column: start.column, endLine: end.line, endColumn: end.column, message: d.message, severity: 'error' });
      } else if (d.path === 'code') {
        // Point at the specifier the message names, if any.
        const quoted = /["'`]([^"'`]+)["'`]/.exec(d.message)?.[1];
        const offset = quoted ? code.indexOf(quoted) : -1;
        const pos = offset >= 0 ? positionAt(code, offset) : undefined;
        problems.push({ source: 'server', severity: 'error', doc: 'js', path: 'code', message: d.message, ...(pos ? { line: pos.line, column: pos.column } : {}) });
        if (pos) codeMarkers.push({ line: pos.line, column: pos.column, message: d.message, severity: 'error' });
      } else {
        problems.push({ source: 'server', severity: 'error', ...(d.path ? { path: d.path } : {}), message: d.message });
      }
    }
    editor?.setMarkers('manifest', SERVER_OWNER, markers);
    editor?.setMarkers('js', SERVER_OWNER, codeMarkers);
    this.problemGroups.server = problems;
    this.syncProblems();
    this.testConsole?.show('problems');
  }

  private clearServerProblems(): void {
    this.editor?.setMarkers('manifest', SERVER_OWNER, []);
    this.editor?.setMarkers('js', SERVER_OWNER, []);
    this.problemGroups.server = [];
    this.syncProblems();
  }

  private onProblem(e: CustomEvent<{ problem: Problem }>): void {
    const p = e.detail.problem;
    if (p.doc && p.line) this.editor?.reveal(p.doc, p.line, p.column ?? 1);
    else if (p.doc) this.editor?.reveal(p.doc, 1, 1);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Save, publish, deprecate

  /** Parses the manifest tab and writes it into widget.js between the markers. */
  private prepareSources(): { code: string; css: string; manifest: unknown } | undefined {
    const editor = this.editor;
    if (!editor || !this.current) return undefined;
    const manifestText = editor.getValue('manifest');
    const parsed = parseJson(manifestText);
    if (!parsed.ok) {
      this.applyManifestText(manifestText);
      this.announce(t('studio.manifestInvalid'), true);
      this.testConsole?.show('problems');
      return undefined;
    }
    const block = writeManifestBlock(editor.getValue('js'), parsed.value);
    if (block.status === 'replaced' || block.status === 'inserted') editor.setValue('js', block.code);
    return { code: block.code, css: editor.getValue('css'), manifest: parsed.value };
  }

  private async save(): Promise<boolean> {
    if (this.readOnly || !this.current || !this.api || this.busy) return false;
    const sources = this.prepareSources();
    if (!sources) return false;
    const w = this.current;
    const m = normalizeManifest(sources.manifest, w.name);
    this.busy = 'save';
    try {
      const saved = await this.api.saveDraft(w.id, {
        revision: w.revision, displayName: m.displayName, category: m.category, ...(m.icon ? { icon: m.icon } : {}),
        code: sources.code, css: sources.css, manifest: sources.manifest,
      });
      this.afterWrite(saved);
      const editor = this.editor;
      // Only documents that still hold what was sent become clean (typing during the request keeps them dirty).
      if (editor?.getValue('js') === sources.code) editor.markClean('js');
      if (editor?.getValue('css') === sources.css) editor.markClean('css');
      if (editor && parseJson(editor.getValue('manifest')).ok && JSON.stringify(parseJson(editor.getValue('manifest')).value) === JSON.stringify(sources.manifest)) editor.markClean('manifest');
      this.clearServerProblems();
      this.announce(t('studio.saved'));
      return true;
    } catch (e) {
      await this.writeFailed(e, 'save');
      return false;
    } finally {
      this.busy = undefined;
    }
  }

  private afterWrite(w: Widget): void {
    this.current = { ...w, draft: w.draft ?? this.current?.draft, published: w.published ?? this.current?.published } as Widget;
    this.upsertSummary(w);
  }

  private async publish(): Promise<void> {
    const editor = this.editor;
    if (this.readOnly || !this.current || !this.api || this.busy || !editor) return;
    const syntax = editor.errorMarkers('js', [SERVER_OWNER]);
    if (syntax.length > 0) {
      this.syncEditorMarkers();
      this.announce(t('studio.publishSyntax', { count: syntax.length }), true);
      this.testConsole?.show('problems');
      return;
    }
    if (this.blockConflict) {
      this.announce(t('check.blockConflict'), true);
      this.testConsole?.show('problems');
      return;
    }
    if (!this.prepareSources()) return;
    if (editor.anyDirty && !(await this.save())) return;
    const w = this.current;
    this.busy = 'publish';
    try {
      const published = await this.api.publishWidget(w.id, w.revision);
      this.afterWrite(published);
      this.clearServerProblems();
      this.announce(t('studio.published', { version: published.version }));
      void this.loadList();
    } catch (e) {
      await this.writeFailed(e, 'publish');
    } finally {
      this.busy = undefined;
    }
  }

  private async deprecate(): Promise<void> {
    if (!this.current || !this.api) return;
    const w = this.current;
    this.dialog = undefined;
    this.busy = 'deprecate';
    try {
      this.afterWrite(await this.api.deprecateWidget(w.id, w.revision));
      this.announce(t('studio.deprecated'));
    } catch (e) {
      await this.writeFailed(e, 'deprecate');
    } finally {
      this.busy = undefined;
    }
  }

  private async writeFailed(e: unknown, action: WriteAction): Promise<void> {
    if (e instanceof ApiError && e.isStaleRevision && this.current && this.api) {
      try {
        const latest = await this.api.getWidget(this.current.id);
        this.dialog = { kind: 'conflict', action, updatedBy: latest.updatedBy ?? '?', updatedAt: latest.updatedAt, revision: latest.revision };
      } catch (inner) {
        this.announce(describeError(inner), true);
      }
      return;
    }
    if (e instanceof ApiError && (e.status === 400 || e.status === 413)) {
      this.applyServerDetails(e.details, e.message);
      this.announce(t(action === 'publish' ? 'studio.publishRejected' : 'studio.saveRejected', { count: Math.max(1, e.details.length) }), true);
      return;
    }
    if (e instanceof ApiError && e.status === 404) {
      this.announce(t('studio.goneOnServer'), true);
      void this.loadList();
      return;
    }
    this.announce(describeError(e), true);
  }

  private async resolveConflict(choice: 'reload' | 'overwrite'): Promise<void> {
    const d = this.dialog;
    if (!d || d.kind !== 'conflict' || !this.current) return;
    this.dialog = undefined;
    if (choice === 'reload') {
      const id = this.current.id;
      this.current = undefined;
      await this.open(id);
      this.announce(t('studio.reloaded'));
      return;
    }
    // Overwrite: continue from the server's revision with our content.
    this.current = { ...this.current, revision: d.revision };
    if (d.action === 'save') await this.save();
    // Publishing after an overwrite saves our draft first, so that our content (not theirs) is published.
    else if (d.action === 'publish') {
      if (await this.save()) await this.publish();
    } else await this.deprecate();
  }

  // -------------------------------------------------------------------------------------------------------------
  // New, clone, delete

  private openNewDialog(): void {
    this.dialog = { kind: 'new', name: '', displayName: '', category: 'Custom', template: 'value-card', error: '', details: [] };
  }

  private async createWidget(): Promise<void> {
    const d = this.dialog;
    if (!d || d.kind !== 'new' || !this.api) return;
    const problem = nameProblem(d.name, this.widgets);
    if (problem || !d.displayName.trim() || !d.category.trim()) {
      this.dialog = { ...d, error: problem || t('dialog.required') };
      return;
    }
    if (!(await this.confirmLeave())) return;
    const src = createFromTemplate(d.template, d.name, d.displayName.trim(), d.category.trim());
    this.busy = 'create';
    try {
      const created = await this.api.createWidget({
        name: d.name, displayName: d.displayName.trim(), category: d.category.trim(),
        ...(src.manifest.icon ? { icon: src.manifest.icon } : {}), code: src.code, css: src.css, manifest: src.manifest,
      });
      this.dialog = undefined;
      this.upsertSummary(created);
      this.announce(t('studio.created', { name: created.name }));
      this.current = undefined;
      this.emitRoute(created.id);
      await this.open(created.id);
    } catch (e) {
      this.dialog = { ...d, error: e instanceof Error ? e.message : String(e), details: e instanceof ApiError ? e.details : [] };
    } finally {
      this.busy = undefined;
    }
  }

  private async cloneWidget(): Promise<void> {
    const d = this.dialog;
    if (!d || d.kind !== 'clone' || !this.api || !this.current) return;
    const problem = nameProblem(d.name, this.widgets);
    if (problem) {
      this.dialog = { ...d, error: problem };
      return;
    }
    if (!(await this.confirmLeave())) return;
    this.busy = 'clone';
    try {
      const created = await this.api.cloneWidget(this.current.id, d.name, d.displayName.trim() || undefined);
      this.dialog = undefined;
      this.upsertSummary(created);
      this.announce(t('studio.cloned', { name: created.name }));
      this.current = undefined;
      this.emitRoute(created.id);
      await this.open(created.id);
    } catch (e) {
      this.dialog = { ...d, error: e instanceof Error ? e.message : String(e), details: e instanceof ApiError ? e.details : [] };
    } finally {
      this.busy = undefined;
    }
  }

  /**
   * Delete. A 409 `IN_USE` lists the views that use the widget and offers "Delete anyway" behind a second
   * confirmation (`force`); a built-in answers 409 `CONFLICT` as before.
   */
  private async deleteWidget(force = false): Promise<void> {
    const d = this.dialog;
    if (!d || d.kind !== 'delete' || !this.api || !this.current || this.busy) return;
    const w = this.current;
    this.busy = 'delete';
    try {
      await (force ? this.api.deleteWidget(w.id, true) : this.api.deleteWidget(w.id));
      this.dialog = undefined;
      this.widgets = this.widgets.filter((x) => x.id !== w.id);
      this.closeWidget();
      this.announce(t('studio.deleted', { name: w.name }));
      this.emitRoute('');
    } catch (e) {
      const inUse = inUseOf(e);
      if (inUse) {
        this.dialog = { kind: 'delete', error: '', details: [], inUse, confirming: false };
        return;
      }
      this.dialog = { kind: 'delete', error: e instanceof ApiError && e.status === 409
        ? (w.isBuiltin ? t('dialog.delete.builtin') : t('dialog.delete.inUse')) : describeError(e),
        details: e instanceof ApiError ? e.details : [] };
    } finally {
      this.busy = undefined;
    }
  }

  private adoptManifest(): void {
    const editor = this.editor;
    this.dialog = undefined;
    if (!editor) return;
    const adopted = adoptManifestExport(editor.getValue('js'), this.manifestRaw);
    if (adopted === undefined) {
      this.announce(t('studio.adoptFailed'), true);
      return;
    }
    editor.setValue('js', adopted);
    this.runLocalChecks();
    this.announce(t('studio.adopted'));
  }

  // -------------------------------------------------------------------------------------------------------------
  // Rendering

  private onKeyDown(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void this.save();
    }
  }

  private renderToolbar(): unknown {
    const w = this.current;
    const canWrite = !this.readOnly;
    const dirty = this.isDirty;
    return html`<div class="toolbar">
      <div class="title">
        ${w ? html`<h2>${w.displayName}</h2><span class="mono muted">${w.name}</span>${this.renderChips(w)}
          ${this.readOnly ? html`<span class="chip" title=${w.isBuiltin ? t('studio.readOnlyBuiltin') : t('studio.readOnlyRole')}>${icon('lock')}${t('studio.readOnly')}</span>` : nothing}
          ${dirty ? html`<span class="chip">${t('studio.unsaved')}</span>` : nothing}`
        : html`<h2>${t('studio.title')}</h2>`}
      </div>
      <span class="spacer"></span>
      <span class="live ${this.liveIsError ? 'error' : ''}" role="status" aria-live="polite" aria-atomic="true">${this.live}</span>
      ${w && canWrite ? html`
        <button class="btn" ?disabled=${!!this.busy} @click=${() => void this.save()} title="Ctrl+S">${icon('save')}${this.busy === 'save' ? t('studio.saving') : t('studio.save')}</button>
        <button class="btn primary" ?disabled=${!!this.busy} @click=${() => void this.publish()}>${icon('publish')}${this.busy === 'publish' ? t('studio.publishing') : t('studio.publish')}</button>
        <button class="btn" ?disabled=${!!this.busy || w.version === 0 || w.status === 'DEPRECATED'} @click=${() => { this.dialog = { kind: 'deprecate' }; }}>${icon('deprecate')}${t('studio.deprecate')}</button>` : nothing}
      ${w && this.session?.can.writeWidgets ? html`
        <button class="btn" ?disabled=${!!this.busy} @click=${() => { this.dialog = { kind: 'clone', name: `${w.name}-copy`.slice(0, 63), displayName: `${w.displayName} (copy)`.slice(0, 120), error: '', details: [] }; }}>${icon('clone')}${t('studio.clone')}</button>
        <button class="btn danger" data-action="delete" ?disabled=${!!this.busy} @click=${() => { this.dialog = { kind: 'delete', error: '', details: [] }; }}>${icon('delete')}${t('studio.delete')}</button>` : nothing}
    </div>`;
  }

  private renderCentre(): unknown {
    if (!this.current) {
      return html`<div class="placeholder">
        ${this.openState.loading ? t('common.loading') : this.openState.error
          ? html`<div class="notice error" role="alert">${this.openState.error}</div>`
          : html`<strong>${t('studio.pick')}</strong><span>${t('studio.pickHint')}</span>`}
      </div>`;
    }
    return html`<div class="centre">
      <div class="usage-row"><vs-where-used kind="widget" ref=${this.current.name} .api=${usageApiOf(this.api)}></vs-where-used></div>
      ${this.readOnly ? html`<div class="banner info">${icon('lock')}${this.current.isBuiltin ? t('studio.readOnlyBuiltin') : t('studio.readOnlyRole')}</div>` : nothing}
      ${this.blockConflict && !this.readOnly ? html`<div class="banner warn" role="status">${icon('alert')}${t('check.blockConflict')}
        <button class="btn small" @click=${() => { this.dialog = { kind: 'adopt' }; }}>${t('studio.adopt')}</button></div>` : nothing}
      <vs-code-editor ?read-only=${this.readOnly}
        @vs-doc-change=${() => { this.schedulePreview(); this.requestUpdate(); }}
        @vs-markers=${() => this.syncEditorMarkers()}
        @vs-save=${() => void this.save()}></vs-code-editor>
    </div>`;
  }

  private renderPreview(): unknown {
    const size = this.manifest?.defaultSize;
    const statusText = this.previewStatus === 'running' ? t('preview.running', { ms: this.mountedMs ?? 0 })
      : this.previewStatus === 'loading' || this.previewStatus === 'starting' ? t('preview.loading')
      : this.previewStatus === 'failed' ? t('preview.failed')
      : this.previewStatus === 'stopped' ? t('preview.stopped') : '';
    return html`<div class="preview">
      <div class="preview-head">
        <span class="label">${t('preview.title')}</span>
        <label for="stage-mode" class="sr-only">${t('preview.stage')}</label>
        <select id="stage-mode" .value=${this.stageMode} @change=${(e: Event) => { this.stageMode = (e.target as HTMLSelectElement).value as StageMode; }}>
          <option value="auto">${t('preview.auto')}</option>
          <option value="manifest">${t('preview.manifestSize', { size: size ? `${size.width} × ${size.height}` : '480 × 300' })}</option>
          <option value="custom">${t('preview.custom')}</option>
        </select>
        ${this.stageMode === 'custom' ? html`
          <input type="number" min="16" max="4000" aria-label=${t('preview.width')} .value=${String(this.customSize.width)}
            @change=${(e: Event) => { this.customSize = { ...this.customSize, width: Math.max(16, Number((e.target as HTMLInputElement).value) || 16) }; }}>
          <span aria-hidden="true">×</span>
          <input type="number" min="16" max="4000" aria-label=${t('preview.height')} .value=${String(this.customSize.height)}
            @change=${(e: Event) => { this.customSize = { ...this.customSize, height: Math.max(16, Number((e.target as HTMLInputElement).value) || 16) }; }}>` : nothing}
        <button class="btn small" ?disabled=${!this.current} @click=${() => this.restartPreview()}>${icon('restart')}${t('preview.restart')}</button>
        <span class="status ${this.previewStatus}">${statusText}</span>
      </div>
      <div class="stage-host" aria-label=${t('preview.title')}>
        ${!this.current ? html`<div class="placeholder">${t('preview.none')}</div>` : nothing}
        ${this.current && (this.previewStatus === 'stopped' || (this.previewStatus === 'failed' && !this.preview?.hasFrame)) ? html`
          <div class="overlay" role="alert"><strong>${this.previewMessage}</strong>
            <span>${t('preview.restartHint')}</span>
            <div><button class="btn primary" @click=${() => this.restartPreview()}>${icon('restart')}${t('preview.restart')}</button></div></div>` : nothing}
      </div>
    </div>`;
  }

  private renderDialog(): unknown {
    const d = this.dialog;
    if (!d) return nothing;
    const details = (list: readonly ErrorDetail[]): unknown => list.length
      ? html`<ul class="details">${list.map((x) => html`<li>${x.path ? html`<code>${x.path}</code>: ` : nothing}${x.message}</li>`)}</ul>` : nothing;
    switch (d.kind) {
      case 'new': {
        const nameError = d.name ? nameProblem(d.name, this.widgets) : '';
        const categories = [...new Set(this.widgets.map((w) => w.category).filter((c): c is string => !!c))];
        return html`<header>${t('dialog.new.title')}</header>
          <form class="body" @submit=${(e: Event) => { e.preventDefault(); void this.createWidget(); }}>
            <div class="field"><label for="nw-name">${t('dialog.name')}</label>
              <input id="nw-name" type="text" autocomplete="off" spellcheck="false" required autofocus .value=${d.name} aria-invalid=${nameError ? 'true' : 'false'} aria-describedby="nw-name-hint"
                @input=${(e: Event) => { this.dialog = { ...d, name: (e.target as HTMLInputElement).value, error: '' }; }}>
              <span id="nw-name-hint" class=${nameError ? 'error-text' : 'hint'}>${nameError || t('dialog.name.pattern')}</span></div>
            <div class="field"><label for="nw-display">${t('dialog.displayName')}</label>
              <input id="nw-display" type="text" maxlength="120" required .value=${d.displayName} @input=${(e: Event) => { this.dialog = { ...d, displayName: (e.target as HTMLInputElement).value, error: '' }; }}></div>
            <div class="field"><label for="nw-category">${t('dialog.category')}</label>
              <input id="nw-category" type="text" maxlength="60" required list="nw-categories" .value=${d.category} @input=${(e: Event) => { this.dialog = { ...d, category: (e.target as HTMLInputElement).value, error: '' }; }}>
              <datalist id="nw-categories">${categories.map((c) => html`<option value=${c}></option>`)}</datalist></div>
            <fieldset class="field" style="border:0;padding:0;margin:0"><legend style="font-size:12px;font-weight:500">${t('dialog.template')}</legend>
              ${TEMPLATE_IDS.map((id) => html`<label class="radio"><input type="radio" name="tpl" .checked=${d.template === id}
                @change=${() => { this.dialog = { ...d, template: id }; }}><span>${t(`template.${id}`)}<small>${t(`template.${id}.hint`)}</small></span></label>`)}
            </fieldset>
            ${d.error ? html`<div class="notice error" role="alert">${d.error}${details(d.details)}</div>` : nothing}
            <footer style="padding:0">
              <button type="button" class="btn" @click=${() => { this.dialog = undefined; }}>${t('common.cancel')}</button>
              <button type="submit" class="btn primary" ?disabled=${!!this.busy || !!nameError}>${t('dialog.create')}</button>
            </footer>
          </form>`;
      }
      case 'clone': {
        const nameError = d.name ? nameProblem(d.name, this.widgets) : '';
        return html`<header>${t('dialog.clone.title', { name: this.current?.name ?? '' })}</header>
          <form class="body" @submit=${(e: Event) => { e.preventDefault(); void this.cloneWidget(); }}>
            <div class="field"><label for="cl-name">${t('dialog.name')}</label>
              <input id="cl-name" type="text" autocomplete="off" spellcheck="false" autofocus .value=${d.name} aria-invalid=${nameError ? 'true' : 'false'} aria-describedby="cl-name-hint"
                @input=${(e: Event) => { this.dialog = { ...d, name: (e.target as HTMLInputElement).value, error: '' }; }}>
              <span id="cl-name-hint" class=${nameError ? 'error-text' : 'hint'}>${nameError || t('dialog.name.pattern')}</span></div>
            <div class="field"><label for="cl-display">${t('dialog.displayName')}</label>
              <input id="cl-display" type="text" maxlength="120" .value=${d.displayName} @input=${(e: Event) => { this.dialog = { ...d, displayName: (e.target as HTMLInputElement).value }; }}></div>
            ${d.error ? html`<div class="notice error" role="alert">${d.error}${details(d.details)}</div>` : nothing}
            <footer style="padding:0">
              <button type="button" class="btn" @click=${() => { this.dialog = undefined; }}>${t('common.cancel')}</button>
              <button type="submit" class="btn primary" ?disabled=${!!this.busy || !!nameError || !d.name}>${t('studio.clone')}</button>
            </footer>
          </form>`;
      }
      case 'delete': {
        const inUse = d.inUse;
        return html`<header>${t('dialog.delete.title', { name: this.current?.name ?? '' })}</header>
          <div class="body"><p>${t('dialog.delete.text')}</p>
            ${inUse ? renderInUse(inUse, !!d.confirming, { onNavigate: () => { this.dialog = undefined; } }) : nothing}
            ${d.error ? html`<div class="notice error" role="alert">${d.error}${d.details.length ? html`<ul class="details">${d.details.map((x) => html`<li><code>${x.path}</code>${x.message ? `: ${x.message}` : ''}</li>`)}</ul>` : nothing}</div>` : nothing}</div>
          <footer>${inUse
            ? renderInUseFooter({ busy: !!this.busy, confirming: !!d.confirming, cancel: () => { this.dialog = undefined; },
              arm: () => { const cur = this.dialog; if (cur?.kind === 'delete') this.dialog = { ...cur, confirming: true }; },
              force: () => void this.deleteWidget(true) })
            : html`<button class="btn" @click=${() => { this.dialog = undefined; }}>${t('common.cancel')}</button>
            <button class="btn danger" data-action="confirm-delete" ?disabled=${!!this.busy || !!d.error} @click=${() => void this.deleteWidget()}>${icon('delete')}${t('studio.delete')}</button>`}</footer>`;
      }
      case 'deprecate':
        return html`<header>${t('dialog.deprecate.title')}</header>
          <div class="body"><p>${t('dialog.deprecate.text')}</p></div>
          <footer><button class="btn" @click=${() => { this.dialog = undefined; }}>${t('common.cancel')}</button>
            <button class="btn primary" @click=${() => void this.deprecate()}>${t('studio.deprecate')}</button></footer>`;
      case 'conflict':
        return html`<header>${t('dialog.conflict.title')}</header>
          <div class="body"><p>${t('dialog.conflict.text', { user: d.updatedBy, time: new Date(d.updatedAt).toLocaleString() })}</p>
            <p class="hint">${t('dialog.conflict.hint')}</p></div>
          <footer><button class="btn" @click=${() => { this.dialog = undefined; }}>${t('common.cancel')}</button>
            <button class="btn" @click=${() => void this.resolveConflict('reload')}>${t('dialog.conflict.reload')}</button>
            <button class="btn danger" @click=${() => void this.resolveConflict('overwrite')}>${t('dialog.conflict.overwrite')}</button></footer>`;
      case 'leave': {
        const finish = (ok: boolean): void => { this.dialog = undefined; d.resolve(ok); };
        return html`<header>${t('dialog.leave.title')}</header>
          <div class="body"><p>${t('dialog.leave.text', { name: this.current?.name ?? '' })}</p></div>
          <footer><button class="btn" @click=${() => finish(false)}>${t('common.cancel')}</button>
            <button class="btn danger" @click=${() => { this.editor?.markClean(); finish(true); }}>${t('dialog.leave.discard')}</button>
            <button class="btn primary" @click=${async () => { this.dialog = undefined; d.resolve(await this.save()); }}>${t('dialog.leave.save')}</button></footer>`;
      }
      case 'adopt':
        return html`<header>${t('studio.adopt')}</header>
          <div class="body"><p>${t('dialog.adopt.text')}</p></div>
          <footer><button class="btn" @click=${() => { this.dialog = undefined; }}>${t('common.cancel')}</button>
            <button class="btn primary" @click=${() => this.adoptManifest()}>${t('studio.adopt')}</button></footer>`;
    }
  }

  /** Closes the dialog as "cancel" (a pending leave question resolves false). */
  private cancelDialog(): void {
    const d = this.dialog;
    if (!d) return;
    this.dialog = undefined;
    if (d.kind === 'leave') d.resolve(false);
  }

  private onDialogClose(): void {
    // The native dialog closed by itself: keep the state in step.
    this.cancelDialog();
  }

  /** Escape cancels every dialog; Enter submits the New and Clone forms (they validate and show what is wrong). */
  private onDialogKey(e: KeyboardEvent): void {
    const action = dialogKeyAction(e);
    const d = this.dialog;
    if (!action || !d) return;
    if (action === 'cancel') {
      e.preventDefault();
      e.stopPropagation();
      this.cancelDialog();
    } else if (d.kind === 'new' || d.kind === 'clone') {
      e.preventDefault();
      if (!this.busy) void (d.kind === 'new' ? this.createWidget() : this.cloneWidget());
    }
  }

  override render(): unknown {
    return html`
      <div @keydown=${this.onKeyDown} style="display:contents">
        ${this.renderToolbar()}
        <vs-split class="main" storage-key="studio-list" .size=${260} .min=${180} .max=${480} label=${t('split.list')}>
          <div slot="start" style="height:100%">${this.renderList()}</div>
          <vs-split slot="end" storage-key="studio-preview" size-end .size=${460} .min=${260} .max=${1400} label=${t('split.preview')} style="height:100%">
            <div slot="start" style="height:100%">${this.renderCentre()}</div>
            <vs-split slot="end" vertical storage-key="studio-console" size-end .size=${260} .min=${120} .max=${900} label=${t('split.console')} style="height:100%">
              <div slot="start" style="height:100%">${this.renderPreview()}</div>
              <vs-test-console slot="end" .fields=${this.fields} .values=${this.values} .setByWidget=${this.setByWidget}
                .events=${this.events} .services=${this.manifest?.services ?? []} .entries=${this.entries} .problems=${this.problems}
                @vs-prop-change=${(e: CustomEvent<{ name: string; value: unknown }>) => {
                  this.values = { ...this.values, [e.detail.name]: e.detail.value };
                  const rest = new Set(this.setByWidget);
                  rest.delete(e.detail.name);
                  this.setByWidget = rest;
                  this.preview?.props({ [e.detail.name]: e.detail.value });
                }}
                @vs-invoke=${(e: CustomEvent<{ service: string; args: unknown }>) => this.preview?.invoke(e.detail.service, e.detail.args)}
                .look=${this.look}
                @vs-preview-locale=${(e: CustomEvent<{ locale: string }>) => void this.answerRequest(undefined, 'setLocale', e.detail.locale)}
                @vs-preview-theme=${(e: CustomEvent<{ name: string | null }>) => void this.answerRequest(undefined, 'setTheme', e.detail.name)}
                @vs-clear=${(e: CustomEvent<{ what: string }>) => { if (e.detail.what === 'events') this.events = []; else this.entries = []; }}
                @vs-problem=${this.onProblem}></vs-test-console>
            </vs-split>
          </vs-split>
        </vs-split>
      </div>
      <dialog aria-label=${t('dialog.aria')} @close=${this.onDialogClose} @keydown=${this.onDialogKey}>${this.renderDialog()}</dialog>
    `;
  }
}
