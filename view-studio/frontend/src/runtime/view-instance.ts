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
 * `ViewInstance` (docs/architecture.md, "Runtime model"): owns everything of one loaded view (widget hosts, value store, data sources,
 * timers, live subscriptions, one `AbortController`). `destroy()` releases all of it; nothing is global except the
 * page wide event socket, which closes when its last subscriber leaves.
 *
 * Load sequence: view document, widget modules in parallel, widget tree (created and mounted top down), store
 * and data sources, bindings, event links, parameters (URL over defaults, converted), initial push, then `AutoLoad`,
 * live subscriptions and refresh timers (runtime mode, or builder mode with live data), then the view event `Loaded`.
 * A newer `load` for the same host aborts the older one.
 */
import { convert, type BaseType } from '../core/base-types.js';
import { abortError, describeError, isAbortError } from '../core/api.js';
import type { ThemeRef, ViewParameterDefinition } from '../core/types.js';
import { applyTokens, resolveTheme } from '../core/theme-tokens.js';
import { runtimeBackendFor, type LoadedWidget, type RuntimeBackend, type RuntimeSession, type WidgetLoadTiming } from './backend.js';
import { BindingEngine } from './bindings.js';
import { createDataSource, type DataSource, type DataSourceStatus } from './data-sources.js';
import { readContent, rootFills, type EventLinkDefinition, type ViewContent, type Area } from './document.js';
import type { EventSocketStats } from './event-socket.js';
import { Scope, defaultEnvironment, monotonicNow, type RuntimeEnvironment } from './scope.js';
import { MAX_CHAINED_FLUSHES, ValueStore, endpointKey, parseEndpointKey } from './store.js';
import { WidgetTree, type NodeEntry, type ReconcileResult } from './widget-tree.js';
import { ctxResources, sameValue, type CtxResources, type WidgetServices } from '../core/widget-host.js';
import { NO_THEME, intlLocale, type InstanceTheme, type Presentation, type PresentationDiagnostics } from './presentation.js';

export type RuntimeMode = 'runtime' | 'builder';

export interface ViewDefinitionInput {
  content: unknown;
  parameters?: Record<string, ViewParameterDefinition>;
  id?: string;
  name?: string;
  /** May contain `[[key]]` tokens (docs/presentation.md, "The locale of a page"). */
  displayName?: string;
  /** The view's own theme in the short form (the runtime read), or its id (docs/presentation.md, "How a theme is chosen"). */
  theme?: ThemeRef;
  themeId?: string;
  /** A page in a layout inherits the layout's theme unless this is false. */
  useLayoutTheme?: boolean;
}

export interface ViewLoadOptions {
  session: RuntimeSession;
  /** View id or name (not needed when `definition` is given). */
  view?: string;
  /** The document itself (the builder passes its working copy); skips the request. */
  definition?: ViewDefinitionInput;
  /** Parameter values. Strings (from the URL) are converted to the declared base type. */
  parameters?: Record<string, unknown>;
  host: HTMLElement;
  mode?: RuntimeMode;
  /** Builder only: execute data sources and open the event socket. */
  liveData?: boolean;
  backend?: RuntimeBackend;
  env?: RuntimeEnvironment;
  /** A token map for `ctx.theme` when no `theming` decides the theme (nothing is applied to the DOM). */
  theme?: Record<string, string>;
  /** Localization texts when there is no `presentation`. */
  tokens?: Record<string, string>;
  /**
   * Localization, themes and states of the host (docs/presentation.md): the instance takes the texts and locale from it,
   * follows its locale switches and state reloads, and offers `ctx.i18n`, `ctx.theming`, `ctx.states`.
   */
  presentation?: Presentation;
  /**
   * Decides the theme once the document is known (in parallel with the widget modules, before the first mount).
   * Absent: no theme is applied. Use `setTheme` for later changes.
   */
  theming?: (definition: ViewDefinitionInput) => Promise<InstanceTheme>;
  signal?: AbortSignal;
  /** Host services for widgets (`ctx.navigation`, `ctx.menus`) and for `NAVIGATE` (docs/navigation.md, "The `NAVIGATE` data source" and "From widget code"). */
  services?: WidgetServices;
  /** The binding source `Location` (docs/navigation.md, "The `NAVIGATE` data source"); written after the parameters. */
  location?: LocationValues;
  /**
   * The view fills its host instead of growing with its content (a LAYOUT in the view host and on the builder
   * canvas, docs/navigation.md, "`view-slot`"): the view element has the host's height, the root fills it, and flex children follow
   * `applyLayout`'s fill mode. The host must have a definite height.
   */
  fill?: boolean;
}

/** `Location.view`, `Location.params` (sub paths `params.<name>`) and `Location.title` (the page's display name). */
export interface LocationValues {
  view: string;
  params: Record<string, unknown>;
  title: string;
}

export interface ConversionFailure { bindingId: string; reason: string }

/**
 * Milliseconds per load phase (docs/architecture.md, "Performance and hardening"), wall clock from the start of `load`: `view` (the document request),
 * `widgets` (all widget types, in parallel), `libraries` (the longest library part of one type: scripts, styles and
 * ES module libraries, as measured when the type was first loaded on this page), `mount` (tree built and mounted),
 * `firstData` (from the start of `load` until the first data source call ended; null until then), `total` (until
 * the view event `Loaded`).
 */
export interface LoadTimings {
  view: number;
  widgets: number;
  libraries: number;
  mount: number;
  firstData: number | null;
  total: number | null;
  /** Per widget type: details request, libraries, module import (ms). */
  types: Record<string, WidgetLoadTiming>;
}
export interface WidgetFailure { id: string; type: string; message: string }

export interface ViewDiagnostics {
  view: string;
  mode: RuntimeMode;
  liveData: boolean;
  destroyed: boolean;
  widgets: number;
  failedWidgets: WidgetFailure[];
  bindings: number;
  events: number;
  sources: number;
  sourceStatus: DataSourceStatus[];
  /** Last error per source key (only sources whose last call failed). */
  sourceErrors: Record<string, string>;
  liveSubscriptions: number;
  flushes: number;
  cycles: string[][];
  conversionFailures: ConversionFailure[];
  bindingProblems: ConversionFailure[];
  missingParameters: string[];
  /** Given parameters the view does not declare (passed through as they are, docs/navigation.md, "Location and history"). */
  unknownParameters: string[];
  skipped: string[];
  /** Timers and DOM listeners owned by the instance. */
  timers: number;
  listeners: number;
  /** What the widgets registered through `ctx` and is still alive. */
  ctx: CtxResources;
  requestsInFlight: number;
  /** The page wide socket (shared by all instances of the realm). */
  socket: EventSocketStats | undefined;
  /** Milliseconds per load phase. */
  timings?: LoadTimings;
  /** Locale (requested and resolved), theme (name and source) and state definitions (docs/presentation.md). */
  presentation?: PresentationDiagnostics;
}

/**
 * The debug counters of one view instance (docs/architecture.md, "Performance and hardening"): read-only numbers (and the view's name, source
 * keys and asset ids as keys), never a token, a URL, a parameter or a value. After `destroy()` every count is zero.
 */
export interface ViewInstanceStats {
  view: string;
  destroyed: boolean;
  /** Widget hosts of the tree, and those whose widget is mounted. */
  widgets: number;
  mountedWidgets: number;
  /** Widget host elements of this instance that are in the document. */
  widgetElements: number;
  /** What the widgets registered through `ctx` and did not release: timers, resize observers, listeners. */
  ctx: CtxResources;
  /** Timers (timeouts, intervals, frames), DOM listeners and clean-ups of the runtime itself (data sources). */
  runtime: { timers: number; listeners: number; disposers: number };
  sources: number;
  /** Per data source key: the sizes of its internal maps and buffers. */
  sourceMaps: Record<string, Record<string, number>>;
  /** Subscriptions of this instance's data sources on the event connection: total, and per asset id. */
  subscriptions: { total: number; byAsset: Record<string, number> };
  /** Endpoint values in the store, bindings, requests in flight, presentation listeners of the instance. */
  storeValues: number;
  bindings: number;
  requestsInFlight: number;
  presentationListeners: number;
}

/** Page wide instance counts: created, destroyed, alive (`created - destroyed`). */
export interface InstanceCounts { created: number; destroyed: number; live: number }

let instancesCreated = 0;
let instancesDestroyed = 0;

export interface NodeInfo {
  id: string;
  type: string;
  parentId: string | undefined;
  element: HTMLElement;
  error: string | undefined;
  mounted: boolean;
}

const loadsByHost = new WeakMap<HTMLElement, AbortController>();
const instancesByHost = new WeakMap<HTMLElement, ViewInstance>();

const SESSION_FIELDS = ['username', 'realm', 'roles', 'locale'] as const;

/**
 * The view events (docs/views.md, "Events"): `Loaded` once after the load, `ParametersChanged` after a change of the
 * parameter values from outside (the view host for a new location of the same view, `<or-view-runtime>.parameters`).
 * The builder's list is `VIEW_EVENTS` of `builder/model/content.ts` (kept equal by a test).
 */
export const VIEW_LOADED = 'Loaded';
export const VIEW_PARAMETERS_CHANGED = 'ParametersChanged';

/** The endpoint id of an area: the view area has one (''), `Session` and `Location` have their own name. */
function fixedId(area: Area, id: string): string {
  return area === 'View' ? '' : area === 'Session' ? 'Session' : area === 'Location' ? 'Location' : id;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class ViewInstance {
  readonly mode: RuntimeMode;
  private readonly scope: Scope;
  private readonly store: ValueStore;
  private readonly engine: BindingEngine;
  private readonly tree: WidgetTree;
  private readonly sources = new Map<string, DataSource>();
  private links = new Map<string, EventLinkDefinition[]>();
  private linkCount = 0;
  private content: ViewContent | undefined;
  /** The document as received (for the debug panel's validator counts). */
  private rawContent: unknown;
  private paramDefs: Record<string, ViewParameterDefinition> = {};
  private paramValues: Record<string, unknown> = {};
  private readonly widgets = new Map<string, LoadedWidget | Error>();
  private readonly controller = new AbortController();
  private readonly element: HTMLElement;
  private live: boolean;
  private started = false;
  private destroyedFlag = false;
  private inFlight = 0;
  private viewName = '';
  private readonly conversionFailures: ConversionFailure[] = [];
  private readonly bindingProblems: ConversionFailure[] = [];
  private readonly cycles: string[][] = [];
  private chainReported = false;
  private skipped: string[] = [];
  private missingParams: string[] = [];
  private unknownParams: string[] = [];
  private readonly widgetErrors = new Map<string, string>();
  private readonly loadStart = monotonicNow();
  private readonly timings: LoadTimings = { view: 0, widgets: 0, libraries: 0, mount: 0, firstData: null, total: null, types: {} };
  private themeState: InstanceTheme = { info: NO_THEME, apply: false };
  private themed = false;
  private definitionInput: ViewDefinitionInput | undefined;
  private readonly unsubscribe: Array<() => void> = [];
  /** What the widgets of this instance registered through `ctx` (shared by the widget hosts). */
  private readonly ctxResources: CtxResources = ctxResources();

  /** Page wide: instances created and destroyed so far (debug counters; a leak shows as `live` growing). */
  static counts(): InstanceCounts {
    return { created: instancesCreated, destroyed: instancesDestroyed, live: instancesCreated - instancesDestroyed };
  }

  private constructor(private readonly options: ViewLoadOptions, readonly backend: RuntimeBackend) {
    instancesCreated++;
    this.mode = options.mode ?? 'runtime';
    this.live = this.mode === 'runtime' || options.liveData === true;
    this.scope = new Scope(options.env ?? defaultEnvironment());
    const doc = options.host.ownerDocument;
    this.element = doc.createElement('div');
    this.element.className = 'vs-view';
    // A flex column at least as high as its host (the page or the builder canvas): the root widget fills that height
    // and grows with its content, so the host scrolls instead of squeezing the widgets (docs/views.md, "Layout"). A view that
    // fills its host (a layout) is exactly as high as the host; its page scrolls inside the view-slot.
    this.applyViewFill(options.fill === true);
    this.store = new ValueStore({
      onPass: (changed) => this.engine.onPass(changed),
      onFlushEnd: () => this.engine.onFlushEnd(),
      onCycle: (pending) => this.engine.onCycle(pending),
      onChainCut: (pending, handlers) => this.chainCut(pending, handlers),
      onError: (e) => console.warn('[view-studio] binding delivery failed', e),
    });
    this.engine = new BindingEngine(this.store, {
      deliverWidget: (id, props) => this.tree.deliver(id, props),
      deliverData: (key, name, value) => this.sources.get(key)?.setParameter(name, value),
      deliverView: (name, value) => { this.paramValues[name] = value; },
    }, {
      conversionFailure: (bindingId, reason) => {
        this.conversionFailures.push({ bindingId, reason });
        console.warn(`[view-studio] binding ${bindingId}: ${reason}`);
      },
      bindingProblem: (bindingId, reason) => {
        this.bindingProblems.push({ bindingId, reason });
        console.warn(`[view-studio] binding ${bindingId}: ${reason}`);
      },
      cycle: (ids) => {
        this.cycles.push(ids);
        console.warn(`[view-studio] binding cycle cut after 20 passes: ${ids.join(', ')}`);
      },
    }, () => this.tree.rootId);
    const presentation = options.presentation;
    const services: WidgetServices | undefined = presentation ? { ...presentation.services(), ...(options.services ?? {}) } : options.services;
    this.tree = new WidgetTree(this.element, {
      mode: this.mode,
      fill: options.fill === true,
      realm: options.session.realm,
      locale: presentation ? intlLocale(presentation.localizer.locale, options.session.locale) : options.session.locale,
      theme: resolveTheme(options.theme ?? {}),
      tokens: presentation ? presentation.localizer.tokens as Record<string, string> : options.tokens ?? {},
      widget: (type) => this.widgets.get(type),
      onEmit: (id, event, payload) => this.trigger('UI', id, event, payload),
      onSetProp: (id, name, value) => { this.store.write(endpointKey('UI', id, name), value); },
      onWidgetError: (id, phase, error) => {
        const message = `${phase}: ${describeError(error)}`;
        this.widgetErrors.set(id, message);
        console.warn(`[view-studio] widget ${id} failed (${message})`);
      },
      onWarn: (id, message) => console.warn(`[view-studio] widget ${id}: ${message}`),
      resources: this.ctxResources,
      ...(services ? { services } : {}),
    });
    if (presentation) {
      this.unsubscribe.push(presentation.localizer.onChange(() => this.applyLocale()));
      this.unsubscribe.push(presentation.states.onChange(() => this.tree.statesChanged()));
    }
  }

  /** The locale of the host's localizer for every widget and `Session.locale` (docs/presentation.md, "The locale of a page"). */
  private async applyLocale(): Promise<void> {
    const p = this.options.presentation;
    if (!p || this.destroyedFlag) return;
    const locale = this.locale;
    const tokens = p.localizer.tokens as Record<string, string>;
    this.store.write(endpointKey('Session', 'Session', 'locale'), locale);
    await this.tree.setLocale(locale, tokens);
  }

  /** `ctx.locale` and `Session.locale`: the host's locale (`default` stands for the session's locale). */
  get locale(): string {
    const p = this.options.presentation;
    return p ? intlLocale(p.localizer.locale, this.options.session.locale) : this.options.session.locale;
  }

  /**
   * A theme for the instance without remounting (docs/presentation.md, "How a theme is chosen"): with `apply` its tokens are written on the
   * `.vs-view` element (exactly the properties of the previous theme are removed), else nothing is written (the
   * theme is inherited); every widget gets the resolved map as `ctx.theme` and `themeChanged`.
   */
  async setTheme(theme: InstanceTheme): Promise<void> {
    if (this.destroyedFlag) return;
    const same = (x: InstanceTheme, y: InstanceTheme): boolean => x.apply === y.apply && x.info.name === y.info.name
      && x.info.source === y.info.source && JSON.stringify(x.info.tokens) === JSON.stringify(y.info.tokens);
    if (same(theme, this.themeState) && this.themed) return;
    this.themed = true;
    this.themeState = { info: { ...theme.info, tokens: { ...theme.info.tokens } }, apply: theme.apply };
    applyTokens(this.element, theme.apply ? theme.info.tokens : null);
    await this.tree.setTheme(resolveTheme(theme.info.tokens));
  }

  /** The theme of the instance (its name, source and tokens) and whether it is written on its element. */
  get theme(): Readonly<InstanceTheme> {
    return this.themeState;
  }

  /** The `.vs-view` element (the theme is written on it). */
  get viewElement(): HTMLElement {
    return this.element;
  }

  /** The document as loaded (display name, theme fields). */
  get document(): Readonly<ViewDefinitionInput> | undefined {
    return this.definitionInput;
  }

  /** The localization, theme and state diagnostics of the instance (debug panel). */
  presentationDiagnostics(): PresentationDiagnostics | undefined {
    return this.options.presentation?.diagnostics(this.themeState.info);
  }

  /** Loads a view into `host` (docs/architecture.md, "Runtime model"). Rejects with an `ABORTED` error when a newer load took the host. */
  static async load(options: ViewLoadOptions): Promise<ViewInstance> {
    const backend = options.backend ?? runtimeBackendFor(options.session);
    loadsByHost.get(options.host)?.abort();
    const instance = new ViewInstance(options, backend);
    loadsByHost.set(options.host, instance.controller);
    const outer = options.signal;
    const onOuterAbort = (): void => instance.controller.abort();
    outer?.addEventListener('abort', onOuterAbort, { once: true });
    try {
      if (outer?.aborted) throw abortError();
      await instance.runUntilAborted();
      return instance;
    } catch (e) {
      // Decide before destroy(), which aborts the controller itself.
      const aborted = isAbortError(e) || instance.controller.signal.aborted;
      instance.destroy();
      throw aborted ? abortError() : e;
    } finally {
      outer?.removeEventListener('abort', onOuterAbort);
      if (loadsByHost.get(options.host) === instance.controller) loadsByHost.delete(options.host);
    }
  }

  private check(): void {
    if (this.controller.signal.aborted || this.destroyedFlag) throw abortError();
  }

  /**
   * `run()`, ended early by an abort: the load rejects (and the instance is destroyed) as soon as it is aborted, even
   * while a widget's `mount()` has not settled. Otherwise a mount that never ends would keep an aborted instance, its
   * mounted widgets and their timers alive. The abandoned `run()` stops at its next `check()`.
   */
  private runUntilAborted(): Promise<void> {
    const signal = this.controller.signal;
    return new Promise<void>((resolve, reject) => {
      const onAbort = (): void => reject(abortError());
      signal.addEventListener('abort', onAbort, { once: true });
      this.run().then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    });
  }

  private async run(): Promise<void> {
    const signal = this.controller.signal;
    // 1. The document.
    let def: ViewDefinitionInput;
    let t = monotonicNow();
    if (this.options.definition) {
      def = this.options.definition;
    } else {
      if (!this.options.view) throw new Error('No view given');
      const detail = await this.tracked(this.backend.getView(this.options.view, signal));
      def = { content: detail.content, parameters: detail.parameters, id: detail.id, name: detail.name };
      const d = detail as typeof detail & { theme?: ThemeRef };
      if (typeof d.displayName === 'string') def.displayName = d.displayName;
      if (d.theme) def.theme = d.theme;
      if (typeof d.themeId === 'string' && d.themeId) def.themeId = d.themeId;
      if (typeof d.useLayoutTheme === 'boolean') def.useLayoutTheme = d.useLayoutTheme;
    }
    this.definitionInput = def;
    this.timings.view = Math.round(monotonicNow() - t);
    this.check();
    this.viewName = def.name ?? def.id ?? this.options.view ?? '';
    const { content, skipped } = readContent(def.content);
    this.rawContent = def.content;
    this.content = content;
    this.skipped = skipped;
    this.paramDefs = isRecord(def.parameters) ? def.parameters : {};
    // 2. Widget modules, in parallel; with them the host's texts and state definitions and the theme.
    t = monotonicNow();
    const presentation = this.options.presentation?.ready();
    const theming = this.options.theming;
    const theme = theming ? theming(def).catch((e: unknown) => {
      if (!isAbortError(e)) console.warn(`[view-studio] the theme could not be read: ${describeError(e)}`);
      return undefined;
    }) : undefined;
    await this.loadTypes(content);
    this.timings.widgets = Math.round(monotonicNow() - t);
    await presentation;
    const chosen = await theme;
    this.check();
    if (this.options.presentation) await this.applyLocale();
    if (chosen) await this.setTheme(chosen);
    // Aborted while the locale or the theme was applied: a destroyed instance must not build its widgets.
    this.check();
    t = monotonicNow();
    // 3. The tree. A previous instance on the same host gives way now.
    const previous = instancesByHost.get(this.options.host);
    if (previous && previous !== this) previous.destroy();
    instancesByHost.set(this.options.host, this);
    this.options.host.append(this.element);
    this.syncFill(content);
    const created = this.tree.build(content.UI);
    await this.tree.mountAll(created);
    this.timings.mount = Math.round(monotonicNow() - t);
    this.check();
    this.wireDocument(content);
    // 7. Parameters, session and widget values.
    this.applyParameters(this.options.parameters ?? {});
    for (const f of SESSION_FIELDS) this.store.write(endpointKey('Session', 'Session', f), f === 'locale' ? this.locale : this.options.session[f]);
    this.writeLocation(this.options.location ?? { view: this.viewName, params: {}, title: '' });
    this.writeWidgetValues(created);
    // 8. Initial push.
    this.engine.pushAll();
    await this.store.whenIdle();
    this.check();
    // 9. AutoLoad, live subscriptions, refresh timers.
    if (this.live) this.startSources();
    // 10. The view event.
    this.timings.total = Math.round(monotonicNow() - this.loadStart);
    this.trigger('View', this.tree.rootId, VIEW_LOADED, { view: this.viewName });
  }

  private tracked<T>(promise: Promise<T>): Promise<T> {
    this.inFlight++;
    return promise.finally(() => { this.inFlight--; });
  }

  private async loadTypes(content: ViewContent): Promise<void> {
    const types = new Set<string>();
    const visit = (n: typeof content.UI): void => {
      types.add(n.Properties.Type);
      n.Widgets.forEach(visit);
    };
    visit(content.UI);
    const missing = [...types].filter((t) => !this.widgets.has(t) || this.widgets.get(t) instanceof Error);
    const signal = this.controller.signal;
    const results = await Promise.allSettled(missing.map((t) => this.tracked(this.backend.loadWidget(t, signal))));
    results.forEach((r, i) => {
      const type = missing[i] as string;
      if (r.status === 'fulfilled') {
        this.widgets.set(type, r.value);
        const timing = r.value.timing;
        if (timing) {
          this.timings.types[type] = timing;
          this.timings.libraries = Math.max(this.timings.libraries, timing.libraries);
        }
      } else {
        const reason: unknown = r.reason;
        if (!isAbortError(reason)) console.warn(`[view-studio] widget type "${type}" could not be loaded: ${describeError(reason)}`);
        this.widgets.set(type, reason instanceof Error ? reason : new Error(String(reason)));
      }
    });
  }

  /** Data sources (4), bindings (5) and event links (6) of a document. */
  private wireDocument(content: ViewContent): void {
    for (const [key, def] of Object.entries(content.Data)) {
      if (this.sources.has(key)) continue;
      const source = createDataSource(key, def, {
        realm: this.options.session.realm,
        ...(this.options.session.signInRealm !== undefined ? { signInRealm: this.options.session.signInRealm } : {}),
        scope: this.scope,
        request: (method, url, body, signal) => this.tracked(this.backend.request(method, url, body, signal)),
        // Data source outputs are compared by identity (docs/views.md, "Bindings"): sources hand over new objects only on change.
        write: (output, value) => { this.store.write(endpointKey('Data', key, output), value, 'identity'); },
        emit: (event, payload) => {
          if (this.timings.firstData === null) this.timings.firstData = Math.round(monotonicNow() - this.loadStart);
          this.trigger('Data', key, event, payload);
        },
        socket: () => (this.live && !this.destroyedFlag ? this.backend.eventSocket() : undefined),
        isHidden: () => this.scope.env.document?.visibilityState === 'hidden',
        now: () => this.scope.env.now(),
        warn: (m) => console.warn(`[view-studio] data source ${key}: ${m}`),
        navigation: this.options.services?.navigation,
      });
      source.init();
      this.sources.set(key, source);
    }
    this.engine.setBindings(content.DataBindings);
    this.links = new Map();
    for (const link of content.Events) {
      const k = `${link.TriggerArea}\u0000${link.TriggerArea === 'View' ? '' : link.TriggerId}\u0000${link.TriggerEvent}`;
      const list = this.links.get(k);
      if (list) list.push(link);
      else this.links.set(k, [link]);
    }
    this.linkCount = content.Events.length;
  }

  private writeWidgetValues(ids: readonly string[]): void {
    for (const id of ids) {
      const e = this.tree.entry(id);
      const props = e?.host?.currentProps;
      if (!props) continue;
      for (const [name, value] of Object.entries(props)) this.store.write(endpointKey('UI', id, name), value);
    }
  }

  /** Writes parameter values (declared ones only), converted to their base type; URL text over defaults. */
  private applyParameters(given: Record<string, unknown>): void {
    this.missingParams = [];
    this.unknownParams = Object.keys(given).filter((n) => !Object.prototype.hasOwnProperty.call(this.paramDefs, n));
    for (const [name, def] of Object.entries(this.paramDefs)) {
      const baseType: BaseType = def.baseType ?? 'ANY';
      let value: unknown = def.default ?? null;
      if (Object.prototype.hasOwnProperty.call(given, name) && given[name] !== undefined) {
        const raw = given[name];
        const r = convert(raw, typeof raw === 'string' ? 'STRING' : 'ANY', baseType);
        if (r.ok) value = r.value;
        else console.warn(`[view-studio] parameter ${name}: ${r.reason}; the default is used`);
      }
      if (def.required && (value === null || value === undefined || value === '')) this.missingParams.push(name);
      this.paramValues[name] = value;
      this.store.write(endpointKey('View', '', name), value);
    }
  }

  /**
   * Changes parameter values after the load (for example a changed URL); unchanged values do nothing. With
   * `replace` the given values are all there is: a parameter not given goes back to its default (the view host does
   * this for a new location of the same view, docs/navigation.md, "Location and history").
   */
  setParameters(parameters: Record<string, unknown>, replace = false): void {
    if (this.destroyedFlag) return;
    const before = { ...this.paramValues };
    this.applyParameters(replace ? { ...parameters } : { ...this.paramValues, ...parameters });
    // The view event `ParametersChanged` after the new values are in the store (its handlers run after the
    // flush that delivers them through the bindings). Only for a change made from outside (the view host, the
    // element's `parameters`), never for a binding that writes a parameter, and only when a value changed.
    const changed = Object.keys(this.paramValues).filter((n) => !sameValue(before[n], this.paramValues[n]));
    if (changed.length > 0) {
      this.trigger('View', this.tree.rootId, VIEW_PARAMETERS_CHANGED,
        { view: this.viewName, parameters: { ...this.paramValues }, changed });
    }
  }

  /** Writes the binding source `Location` (docs/navigation.md, "The `NAVIGATE` data source"); bindings propagate in the next flush. */
  setLocation(location: LocationValues): void {
    if (this.destroyedFlag) return;
    this.writeLocation(location);
  }

  private writeLocation(location: LocationValues): void {
    this.store.write(endpointKey('Location', 'Location', 'view'), location.view);
    this.store.write(endpointKey('Location', 'Location', 'params'), { ...location.params }, 'deep');
    this.store.write(endpointKey('Location', 'Location', 'title'), location.title);
  }

  get parameters(): Readonly<Record<string, unknown>> {
    return this.paramValues;
  }

  private startSources(): void {
    this.started = true;
    for (const s of this.sources.values()) s.start();
  }

  private stopSources(): void {
    this.started = false;
    for (const s of this.sources.values()) s.stop();
  }

  /** Runs the handlers of a trigger after the current store flush (docs/views.md, "Events"). */
  trigger(area: Area, id: string, event: string, payload: unknown): void {
    if (this.destroyedFlag) return;
    const list = this.links.get(`${area}\u0000${area === 'View' ? '' : id}\u0000${event}`);
    if (!list) return;
    for (const link of list) {
      this.store.afterFlush(() => this.runHandler(link, payload),
        `event ${link.Id} (${link.TriggerId}.${link.TriggerEvent} -> ${link.HandlerId}.${link.HandlerService})`);
    }
  }

  /**
   * The store cut a chain of flushes that did not settle (a feedback loop through widgets, bindings or events): kept
   * with the cycles (the bindings of the dropped endpoints and the dropped event handlers), one console warning per
   * instance that names them.
   */
  private chainCut(pending: ReadonlySet<string>, handlers: readonly string[]): void {
    const ids = this.engine.bindingIdsFor(pending);
    this.cycles.push([...ids, ...handlers]);
    if (this.chainReported) return;
    this.chainReported = true;
    const endpoints = [...pending].slice(0, 12).map((key) => {
      const e = parseEndpointKey(key);
      return e.area === 'View' ? `View ${e.property}` : `${e.area} ${e.id}.${e.property}`;
    });
    console.warn(`[view-studio] view "${this.viewName}": values kept changing for more than ${MAX_CHAINED_FLUSHES} `
      + 'updates per task without settling (a feedback loop through widgets, bindings or events); stopped to keep the '
      + `page responsive. Endpoints: ${endpoints.join(', ') || '-'}; bindings: ${ids.join(', ') || '-'}; `
      + `handlers: ${handlers.join(', ') || '-'}`);
  }

  private runHandler(link: EventLinkDefinition, payload: unknown): void {
    if (this.destroyedFlag) return;
    switch (link.HandlerArea) {
      case 'UI': {
        const host = this.tree.entry(link.HandlerId)?.host;
        if (host?.mounted) void host.invoke(link.HandlerService, payload);
        else console.warn(`[view-studio] event ${link.Id}: widget ${link.HandlerId} is not available`);
        break;
      }
      case 'Data': {
        const source = this.sources.get(link.HandlerId);
        if (!source) console.warn(`[view-studio] event ${link.Id}: data source ${link.HandlerId} does not exist`);
        else if (link.HandlerService !== 'Execute') console.warn(`[view-studio] event ${link.Id}: data sources offer Execute only`);
        else if (this.live) void source.execute();
        break;
      }
      default:
        console.warn(`[view-studio] event ${link.Id}: ${link.HandlerArea} service ${link.HandlerService} is not available yet`);
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Builder support

  /** The host element of a node (the error box element for a widget that failed). */
  elementOf(nodeId: string): HTMLElement | undefined {
    return this.tree.entry(nodeId)?.element;
  }

  /** The node at an element (any element inside a widget) or at a viewport point (deepest visible node). */
  nodeIdAt(target: Element | { x: number; y: number }): string | undefined {
    if ('x' in target && 'y' in target && !(target instanceof Element)) return this.tree.nodeIdAtPoint(target.x, target.y);
    return this.tree.nodeIdOf(target as Element);
  }

  /** Every node in tree order. */
  nodes(): NodeInfo[] {
    return this.tree.ordered().map((e: NodeEntry) => ({
      id: e.id, type: e.type, parentId: e.parentId, element: e.element, error: e.error ?? this.widgetErrors.get(e.id),
      mounted: e.host?.mounted ?? false,
    }));
  }

  /**
   * The document as received, its parameter definitions and the manifests of the widget types that loaded: what
   * the debug panel validates (docs/architecture.md, "Performance and hardening").
   */
  definition(): { content: unknown; parameters: Readonly<Record<string, ViewParameterDefinition>>; manifests: LoadedWidget['manifest'][] } {
    const manifests = [...this.widgets.values()].filter((w): w is LoadedWidget => !(w instanceof Error)).map((w) => w.manifest);
    return { content: this.rawContent, parameters: this.paramDefs, manifests };
  }

  /** The manifest of a loaded widget type. */
  manifestOf(type: string): LoadedWidget['manifest'] | undefined {
    const w = this.widgets.get(type);
    return w && !(w instanceof Error) ? w.manifest : undefined;
  }

  /** Current value of an endpoint (root property). */
  valueOf(area: Area, id: string, property: string): unknown {
    return this.store.get(endpointKey(area, fixedId(area, id), property));
  }

  /**
   * Feeds a sample value into the store as if the endpoint had produced it (builder without live data): for example
   * `('Data', 'Machines', 'rows', [...])`. Bindings deliver it in the next flush.
   */
  setSampleValue(area: Area, id: string, property: string, value: unknown): void {
    if (this.destroyedFlag) return;
    this.store.write(endpointKey(area, fixedId(area, id), property), value);
  }

  /** Builder: switches live data on (sources start, socket opens) or off (calls aborted, subscriptions left). */
  setLiveData(on: boolean): void {
    if (this.destroyedFlag || this.mode !== 'builder' || on === this.live) return;
    this.live = on;
    if (on) this.startSources();
    else this.stopSources();
  }

  get liveData(): boolean {
    return this.live;
  }

  /** The view fills its host now: the `fill` option (a layout), or a page whose root has `Fill: true`. */
  get fills(): boolean {
    return this.tree.fill;
  }

  /** The style of the view element: exactly as high as the host (fill) or at least as high, growing with content. */
  private applyViewFill(fill: boolean): void {
    this.element.style.cssText = 'position:relative;box-sizing:border-box;display:flex;flex-direction:column;width:100%;'
      + (fill ? 'height:100%;min-height:0;' : 'min-height:100%;flex:1 0 auto;');
  }

  /**
   * Page fill: the `fill` option, else the root's `Fill: true`. A page that fills gets the definite height of its
   * host (the layout's slot, the window, the builder frame), so `FlexGrow` and percentage heights inside it work and
   * only a child whose content overflows scrolls (a flex container scrolls inside itself).
   */
  private syncFill(content: ViewContent): void {
    const fill = this.options.fill === true || rootFills(content.UI);
    if (fill === this.tree.fill) return;
    this.applyViewFill(fill);
    this.tree.setFill(fill);
  }

  /** Resolves when no store flush and no event handler is pending. */
  whenIdle(): Promise<void> {
    return this.store.whenIdle();
  }

  /**
   * Applies a changed document with the smallest remount (algorithm: `widget-tree.ts`). Data sources whose definition
   * is unchanged keep their state; changed ones are recreated; bindings and event links are re-registered and every
   * bound value is pushed again (unchanged values reach no widget).
   */
  async update(rawContent: unknown, parameters?: Record<string, ViewParameterDefinition>): Promise<ReconcileResult> {
    if (this.destroyedFlag) throw abortError();
    const { content, skipped } = readContent(rawContent);
    this.rawContent = rawContent;
    this.skipped = skipped;
    await this.loadTypes(content);
    this.check();
    this.syncFill(content);
    const result = this.tree.reconcile(content.UI);
    await this.tree.mountAll(result.mounted);
    this.check();
    for (const id of result.removed) {
      if (!this.tree.entry(id)) this.forgetWidget(id);
    }
    // Data sources: keep unchanged ones.
    const previous = this.content?.Data ?? {};
    for (const [key, source] of [...this.sources]) {
      const next = content.Data[key];
      if (!next || !sameValue(previous[key], next)) {
        source.destroy();
        this.sources.delete(key);
        for (const k of [...this.store.keys()]) if (k.startsWith(endpointKey('Data', key, ''))) this.store.delete(k);
      }
    }
    this.content = content;
    this.wireDocument(content);
    if (parameters) {
      this.paramDefs = parameters;
      this.applyParameters(this.paramValues);
    }
    this.writeWidgetValues(result.mounted);
    if (this.live && this.started) for (const s of this.sources.values()) s.start();
    this.engine.pushAll();
    await this.store.whenIdle();
    return result;
  }

  private forgetWidget(id: string): void {
    this.widgetErrors.delete(id);
    for (const k of [...this.store.keys()]) if (k.startsWith(endpointKey('UI', id, ''))) this.store.delete(k);
  }

  // -------------------------------------------------------------------------------------------------------------

  diagnostics(): ViewDiagnostics {
    const statuses = [...this.sources.values()].map((s) => s.status());
    const sourceErrors: Record<string, string> = {};
    for (const s of statuses) if (s.lastError) sourceErrors[s.key] = s.lastError;
    const counts = this.scope.counts();
    const nodes = this.tree.all();
    let socket: EventSocketStats | undefined;
    try {
      socket = this.live || this.destroyedFlag ? this.backend.eventSocket().stats() : undefined;
    } catch {
      socket = undefined;
    }
    return {
      view: this.viewName,
      mode: this.mode,
      liveData: this.live,
      destroyed: this.destroyedFlag,
      widgets: nodes.length,
      failedWidgets: nodes.filter((e) => e.error !== undefined).map((e) => ({ id: e.id, type: e.type, message: e.error as string })),
      bindings: this.engine.count,
      events: this.linkCount,
      sources: this.sources.size,
      sourceStatus: statuses,
      sourceErrors,
      liveSubscriptions: statuses.reduce((n, s) => n + s.liveSubscriptions, 0),
      flushes: this.store.flushes,
      cycles: [...this.cycles],
      conversionFailures: [...this.conversionFailures],
      bindingProblems: [...this.bindingProblems],
      missingParameters: [...this.missingParams],
      unknownParameters: [...this.unknownParams],
      skipped: [...this.skipped],
      timers: counts.timers,
      listeners: counts.listeners,
      ctx: { ...this.ctxResources },
      requestsInFlight: this.inFlight,
      socket,
      timings: { ...this.timings, types: { ...this.timings.types } },
      ...(this.options.presentation ? { presentation: this.options.presentation.diagnostics(this.themeState.info) } : {}),
    };
  }

  /** The debug counters of this instance (see `ViewInstanceStats`); a new object per call. */
  stats(): ViewInstanceStats {
    const sourceMaps: Record<string, Record<string, number>> = {};
    const byAsset: Record<string, number> = {};
    let total = 0;
    for (const [key, s] of this.sources) {
      sourceMaps[key] = s.mapSizes();
      for (const id of s.subscribedAssets()) {
        byAsset[id] = (byAsset[id] ?? 0) + 1;
        total++;
      }
    }
    const scope = this.scope.counts();
    return {
      view: this.viewName,
      destroyed: this.destroyedFlag,
      widgets: this.tree.size,
      mountedWidgets: this.tree.mountedCount,
      widgetElements: this.element.isConnected ? this.element.querySelectorAll('[data-node-id]').length : 0,
      ctx: { ...this.ctxResources },
      runtime: { timers: scope.timers, listeners: scope.listeners, disposers: scope.disposers },
      sources: this.sources.size,
      sourceMaps,
      subscriptions: { total, byAsset },
      storeValues: this.store.size,
      bindings: this.engine.count,
      requestsInFlight: this.inFlight,
      presentationListeners: this.unsubscribe.length,
    };
  }

  get destroyed(): boolean {
    return this.destroyedFlag;
  }

  /** Releases widgets, data sources (calls aborted), subscriptions, timers and listeners. Idempotent. */
  destroy(): void {
    if (this.destroyedFlag) return;
    this.destroyedFlag = true;
    instancesDestroyed++;
    this.controller.abort();
    for (const u of this.unsubscribe.splice(0)) u();
    for (const s of this.sources.values()) {
      try { s.destroy(); } catch (e) { console.warn('[view-studio] data source destroy failed', e); }
    }
    this.sources.clear();
    this.links.clear();
    this.store.close();
    try { this.tree.destroy(); } catch (e) { console.warn('[view-studio] widget destroy failed', e); }
    this.scope.close();
    this.element.remove();
    if (instancesByHost.get(this.options.host) === this) instancesByHost.delete(this.options.host);
  }
}
