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
 * `<or-view-runtime view="<id or name>">` (docs/architecture.md, "Runtime model"): runs a view with the given session and
 * parameters. A change of `view` or `session` loads again (the older load is aborted); a change of `parameters` only
 * updates the view parameters. With `debug` a small diagnostics panel is shown. Removing the element destroys the
 * instance.
 *
 * Events: `vs-view-loaded` (detail: the instance), `vs-view-error` (detail: {message}).
 *
 * For the view host (docs/navigation.md, "The view host"): `definition` runs a document the host has already read (no second
 * request), `services` are passed to the widgets (`ctx.navigation`, `ctx.menus`) and to `NAVIGATE`, `location` is
 * the binding source `Location`. A removed element aborts its load: a load that has not built its widgets yet never
 * mounts them. `fill` runs the view filling the element (a layout in the view host, docs/navigation.md, "`view-slot`"). Inside the view
 * host, `debug` is the host's: the elements collect nothing themselves and `debugSnapshot()` gives the host what the
 * panel shows (one panel, a section per instance).
 *
 * Presentation (docs/presentation.md): the element runs with the host's `presentation` (texts, themes, states), or
 * creates its own. Without `layoutTheme` it is a host root: its theme is the preview override, the user's override,
 * the view's own theme, the realm default or none, and it follows `ctx.theming.setTheme` (event `vs-theme-changed`,
 * detail: the `ThemeInfo`). With `layoutTheme` (a page in a layout) it inherits that theme unless the view has
 * `useLayoutTheme: false`. `localeOverride` and `themeOverride` force a locale and a theme from outside (the
 * builder's preview pickers, the theme editor's live preview: `{tokens}` applies an unsaved map); neither is stored.
 */
import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { describeError, isAbortError } from '../core/api.js';
import type { Session } from '../core/session.js';
import { t } from '../ui/i18n.js';
import { baseStyles } from '../ui/styles.js';
import { applyTokens } from '../core/theme-tokens.js';
import { runtimeBackendFor, type RuntimeBackend } from './backend.js';
import { CycleGuard } from './cycle-guard.js';
import { Presentation, type ThemeInfo, type ThemeOverride } from './presentation.js';
import type { WidgetServices } from '../core/widget-host.js';
import { debugListStyles, renderViewDiagnostics, type ViewDebugSnapshot } from './debug-panel.js';
import type { InstanceTheme } from './presentation.js';
import { ViewInstance, type LocationValues, type RuntimeMode, type ViewDefinitionInput, type ViewDiagnostics, type ViewInstanceStats } from './view-instance.js';

const DEBUG_REFRESH_MS = 1000;

export class OrViewRuntime extends LitElement {
  static override properties = {
    view: { type: String },
    session: { attribute: false },
    parameters: { attribute: false },
    mode: { type: String },
    debug: { type: Boolean },
    backend: { attribute: false },
    definition: { attribute: false },
    services: { attribute: false },
    location: { attribute: false },
    fill: { type: Boolean },
    presentation: { attribute: false },
    layoutTheme: { attribute: false },
    localeOverride: { attribute: false },
    themeOverride: { attribute: false },
    loadState: { state: true },
    diag: { state: true },
    validation: { state: true },
  };

  declare view: string;
  declare session: Session | undefined;
  declare parameters: Record<string, unknown>;
  declare mode: RuntimeMode;
  declare debug: boolean;
  /** Runtime backend (default: the page wide backend of the session); tests pass a fake. */
  declare backend: RuntimeBackend | undefined;
  /** The document to run instead of reading `view` (the view host passes what it has read). */
  declare definition: ViewDefinitionInput | undefined;
  /** Host services for the widgets and `NAVIGATE` (the view host). */
  declare services: WidgetServices | undefined;
  /** The binding source `Location` (the view host). */
  declare location: LocationValues | undefined;
  /** The view fills this element instead of growing with its content (a layout in the view host). */
  declare fill: boolean;
  /** Texts, themes and states of the host (the view host passes its own); absent: the element creates one. */
  declare presentation: Presentation | undefined;
  /** The theme of the layout around this page (the view host sets it); absent: the element is a host root. */
  declare layoutTheme: ThemeInfo | undefined;
  /** A locale forced from outside (not stored): the builder's "Preview language". */
  declare localeOverride: string | undefined;
  /** A theme forced from outside (not stored): `{name}` or an unsaved `{tokens}` map; null or absent: none. */
  declare themeOverride: ThemeOverride | null | undefined;
  declare loadState: { kind: 'idle' | 'loading' | 'ready' | 'error'; message: string };
  declare diag: ViewDiagnostics | undefined;
  /** Debug panel: the validator's counts for the running document (errors -1: the validator failed). */
  declare validation: { errors: number; warnings: number; rules: string[] } | undefined;
  private checkedInstance: ViewInstance | undefined;

  private instance: ViewInstance | undefined;
  private own: { presentation: Presentation; session: Session; backend: RuntimeBackend | undefined } | undefined;
  private themeUnsubscribe: (() => void) | undefined;
  private themeSeq = 0;
  /** Stops an endless update or theme cycle of this element (see `cycle-guard.ts`). */
  private readonly guard = new CycleGuard('or-view-runtime');
  private loadSeq = 0;
  private loadController: AbortController | undefined;
  private debugTimer: ReturnType<typeof setInterval> | undefined;

  static override styles = [baseStyles, debugListStyles, css`
    :host { display: block; position: relative; width: 100%; height: 100%; min-height: 0; box-sizing: border-box; }
    .stage { position: absolute; inset: 0; overflow: auto; }
    /* The view boundary (docs/presentation.md, "How a theme is chosen"): the studio's own surface, text and border colours do not leak into the
       view; a theme on the view, the Manager's colours or the widgets' fallbacks decide. A page in a layout inherits
       the layout's values instead. */
    .stage { --vs-surface: initial; --vs-text: initial; --vs-border: initial; }
    :host([data-inherit-theme]), :host([data-inherit-theme]) .stage { --vs-surface: inherit; --vs-text: inherit; --vs-border: inherit; }
    /* The page background: a host root paints --vs-background (default: the page colour of today) over the whole
       view, which is at least as high as the stage; containers stay transparent, so the header row, the gaps and the
       empty rest of the slot show it. A page in a layout paints only a theme's background (the same as the layout's,
       or its own with useLayoutTheme off). The scroll bar colours are inherited by every scroller in the view; the
       stage, the scroller of a page, gets the applied tokens too (OrViewRuntime.syncStage). */
    .stage { scrollbar-color: var(--vs-scrollbar-color, auto); }
    .stage > .vs-view { color: var(--vs-text, var(--or-app-color3, inherit)); font-family: var(--vs-font-family, inherit);
      font-size: var(--vs-font-size, inherit); background-color: var(--vs-background, var(--or-app-color2, #f9f9f9));
      scrollbar-color: var(--vs-scrollbar-color, auto); }
    :host([data-inherit-theme]) .stage > .vs-view { background-color: var(--vs-background, transparent); }
    .state { position: absolute; inset: 0; display: grid; place-items: center; padding: 16px; pointer-events: none; }
    .state .notice { pointer-events: auto; max-width: 560px; }
    details.debug { position: absolute; right: 8px; bottom: 8px; z-index: 1000; max-width: min(420px, 90%); max-height: 60%;
      overflow: auto; background: var(--vs-surface, #fff); border: 1px solid var(--vs-border, #ccc); border-radius: 4px;
      box-shadow: 0 4px 14px rgba(0,0,0,.18); font: 12px/1.4 var(--vs-font-family, sans-serif); }
    details.debug summary { cursor: pointer; padding: 4px 8px; font-weight: 600; }
  `];

  constructor() {
    super();
    this.view = '';
    this.session = undefined;
    this.parameters = {};
    this.mode = 'runtime';
    this.debug = false;
    this.fill = false;
    this.loadState = { kind: 'idle', message: '' };
    this.diag = undefined;
  }

  /** The running instance (undefined while loading or after an error). */
  get viewInstance(): ViewInstance | undefined {
    return this.instance;
  }

  /** The debug counters of the running instance (docs/architecture.md, "Performance and hardening"); undefined while none runs. */
  stats(): ViewInstanceStats | undefined {
    return this.instance?.stats();
  }

  override connectedCallback(): void {
    super.connectedCallback();
    // Re-attached after a removal: load again.
    if (this.hasUpdated && !this.instance && (this.view || this.definition) && this.session) void this.reload();
    this.syncDebugTimer();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.themeUnsubscribe?.();
    this.themeUnsubscribe = undefined;
    this.loadSeq++;
    this.loadController?.abort();
    this.loadController = undefined;
    this.instance?.destroy();
    this.instance = undefined;
    this.stopDebugTimer();
    // An unfinished load sees the new sequence number and destroys its result.
  }

  /** The presentation in use: the host's, else the element's own (one per session and backend). */
  get activePresentation(): Presentation | undefined {
    if (this.presentation) return this.presentation;
    const session = this.session;
    if (!session) return undefined;
    if (!this.own || this.own.session !== session || this.own.backend !== this.backend) {
      const backend = this.backend ?? runtimeBackendFor(session);
      this.own = { presentation: new Presentation({ backend, realm: session.realm }), session, backend: this.backend };
    }
    return this.own.presentation;
  }

  protected override shouldUpdate(changed: PropertyValues<this>): boolean {
    return super.shouldUpdate(changed) && this.guard.allow(`update of ${this.view || 'an unnamed view'}`);
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('layoutTheme')) this.toggleAttribute('data-inherit-theme', this.layoutTheme !== undefined);
  }

  protected override updated(changed: PropertyValues<this>): void {
    const reload = changed.has('view') || changed.has('session') || changed.has('mode') || changed.has('definition') || changed.has('fill')
      || changed.has('presentation');
    if (changed.has('localeOverride') && this.localeOverride) {
      const p = this.activePresentation;
      void p?.setLocale(this.localeOverride, { persist: false }).catch((e: unknown) => console.warn(`[view-studio] ${describeError(e)}`));
    }
    if (changed.has('themeOverride')) {
      const p = this.activePresentation;
      if (p) {
        p.preview = this.themeOverride ?? null;
        if (!reload && this.instance) void p.themeChanged();
      }
    }
    if (reload) {
      void this.reload();
    } else {
      if (changed.has('layoutTheme') && this.instance) void this.applyTheme();
      if (changed.has('parameters') && this.instance) this.instance.setParameters(this.parameters);
      if (changed.has('location') && this.instance && this.location) this.instance.setLocation(this.location);
    }
    if (changed.has('debug')) this.syncDebugTimer();
  }

  private stage(): HTMLElement | null {
    return this.renderRoot.querySelector('.stage');
  }

  /**
   * The stage scrolls the view: it gets the same tokens as the view when this element applies a theme (so that its
   * scroll bars and anything else painted on it follow), none when the view inherits its theme.
   */
  private syncStage(): void {
    const stage = this.stage();
    const theme = this.instance?.theme;
    if (stage) applyTokens(stage, theme?.apply ? theme.info.tokens : null);
  }

  /** Loads the view again (also used by a "Retry"). */
  async reload(): Promise<void> {
    const seq = ++this.loadSeq;
    this.loadController?.abort();
    const controller = new AbortController();
    this.loadController = controller;
    this.instance?.destroy();
    this.instance = undefined;
    this.syncStage();
    this.validation = undefined;
    this.checkedInstance = undefined;
    if ((!this.view && !this.definition) || !this.session || !this.isConnected) {
      this.loadState = { kind: 'idle', message: this.view || this.definition ? '' : t('runtime.noView') };
      return;
    }
    await this.updateComplete;
    const host = this.stage();
    if (!host || seq !== this.loadSeq) return;
    this.loadState = { kind: 'loading', message: '' };
    const presentation = this.activePresentation;
    this.themeUnsubscribe?.();
    this.themeUnsubscribe = undefined;
    try {
      const instance = await ViewInstance.load({
        session: this.session, parameters: { ...this.parameters }, host, mode: this.mode, signal: controller.signal,
        ...(this.fill ? { fill: true } : {}),
        ...(this.definition ? { definition: this.definition } : { view: this.view }),
        ...(this.backend ? { backend: this.backend } : {}),
        ...(this.services ? { services: this.services } : {}),
        ...(this.location ? { location: this.location } : {}),
        ...(presentation ? { presentation, theming: (def: ViewDefinitionInput) => this.chooseTheme(presentation, def) } : {}),
      });
      if (seq !== this.loadSeq || !this.isConnected) {
        instance.destroy();
        return;
      }
      this.instance = instance;
      this.syncStage();
      if (presentation && !this.layoutTheme) {
        presentation.root = instance.theme.info;
        this.themeUnsubscribe = presentation.onThemeChange(() => this.applyTheme());
      }
      this.loadState = { kind: 'ready', message: '' };
      this.refreshDiag();
      this.dispatchEvent(new CustomEvent('vs-view-loaded', { detail: instance, bubbles: true, composed: true }));
    } catch (e) {
      if (seq !== this.loadSeq || isAbortError(e)) return;
      const message = describeError(e);
      this.loadState = { kind: 'error', message };
      this.dispatchEvent(new CustomEvent('vs-view-error', { detail: { message }, bubbles: true, composed: true }));
    }
  }

  /** The theme of this element's instance: a page in a layout, or a host root. */
  private async chooseTheme(presentation: Presentation, def: ViewDefinitionInput): Promise<InstanceTheme> {
    if (this.layoutTheme) return presentation.pageTheme(def, this.layoutTheme);
    return { info: await presentation.rootTheme(def), apply: true };
  }

  /**
   * Resolves the theme again and applies it without reloading (the user's or the preview override changed, or the
   * layout's theme). A host root reports the new theme with `vs-theme-changed`.
   */
  async applyTheme(): Promise<void> {
    const instance = this.instance;
    const presentation = this.activePresentation;
    const def = instance?.document;
    if (!instance || !presentation || !def || !this.guard.allow(`theme of ${this.view || 'an unnamed view'}`)) return;
    const seq = ++this.themeSeq;
    const theme = await this.chooseTheme(presentation, def);
    if (seq !== this.themeSeq || this.instance !== instance || instance.destroyed) return;
    await instance.setTheme(theme);
    this.syncStage();
    if (this.layoutTheme) return;
    presentation.root = theme.info;
    this.dispatchEvent(new CustomEvent('vs-theme-changed', { detail: theme.info, bubbles: false, composed: false }));
  }

  private syncDebugTimer(): void {
    if (this.debug && this.isConnected) {
      if (this.debugTimer === undefined) this.debugTimer = setInterval(() => this.refreshDiag(), DEBUG_REFRESH_MS);
      this.refreshDiag();
    } else {
      this.stopDebugTimer();
    }
  }

  private stopDebugTimer(): void {
    if (this.debugTimer !== undefined) clearInterval(this.debugTimer);
    this.debugTimer = undefined;
  }

  /**
   * What the diagnostics show now (the view host's panel calls this every second). Starts the validator once per
   * loaded instance; its counts follow in a later snapshot.
   */
  debugSnapshot(): ViewDebugSnapshot {
    if (this.instance && this.checkedInstance !== this.instance) void this.runValidator(this.instance);
    return { diag: this.instance?.diagnostics(), validation: this.validation, loadState: this.loadState.kind };
  }

  private refreshDiag(): void {
    if (!this.debug) return;
    this.diag = this.instance?.diagnostics();
    if (this.instance && this.checkedInstance !== this.instance) void this.runValidator(this.instance);
  }

  /**
   * The builder's validator over the running document (docs/architecture.md, "Performance and hardening"): error and warning counts for the debug panel.
   * Loaded on demand, so a page without `debug` does not download it. Once per loaded instance.
   */
  private async runValidator(instance: ViewInstance): Promise<void> {
    this.checkedInstance = instance;
    try {
      const { createCatalog, summarize, validate } = await import('../builder/model/index.js');
      const def = instance.definition();
      const catalog = createCatalog({ widgets: def.manifests, parameters: def.parameters, ...(this.session ? { realm: this.session.realm } : {}) });
      const results = validate(def.content as Parameters<typeof validate>[0], catalog);
      if (this.instance !== instance) return;
      this.validation = { ...summarize(results), rules: [...new Set(results.map((r) => (r.number ? `${r.number}` : r.rule)))] };
    } catch (e) {
      if (this.instance === instance) this.validation = { errors: -1, warnings: -1, rules: [describeError(e)] };
    }
  }

  private renderDebug(): unknown {
    if (!this.debug) return nothing;
    return html`<details class="debug" open>
      <summary>${t('runtime.debug')}</summary>
      ${renderViewDiagnostics({ diag: this.diag, validation: this.validation, loadState: this.loadState.kind })}
    </details>`;
  }

  override render(): unknown {
    const s = this.loadState;
    return html`
      <div class="stage" part="stage"></div>
      ${s.kind === 'loading' ? html`<div class="state" role="status"><span class="hint">${t('runtime.loading')}</span></div>` : nothing}
      ${s.kind === 'error' ? html`<div class="state"><div class="notice error" role="alert"><strong>${t('runtime.failed')}</strong><br>${s.message}
        <div><button class="btn" @click=${() => void this.reload()}>${t('common.retry')}</button></div></div></div>` : nothing}
      ${s.kind === 'idle' && s.message ? html`<div class="state"><span class="hint">${s.message}</span></div>` : nothing}
      ${this.renderDebug()}
    `;
  }
}

if (!customElements.get('or-view-runtime')) customElements.define('or-view-runtime', OrViewRuntime);
