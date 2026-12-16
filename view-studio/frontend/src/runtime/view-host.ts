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
 * The view host (docs/navigation.md, "The view host" and "Location and history"): runs a page in its layout and navigates between pages. `<or-view-runtime>`
 * stays the single-view element; the host uses one for the layout and one per page.
 *
 * - The layout instance is created once and kept while the pages that follow name the same layout; only the page
 *   instance in the layout's `view-slot` is replaced. Another layout, or none, replaces it.
 * - The latest navigation wins: a newer one aborts the older one; an aborted load never mounts its widgets.
 * - A parameter change on the same view updates the page's parameters in its store; nothing is remounted.
 * - One navigation is one history entry (`LocationAdapter.push`, or `replace`); Back and Forward run the host with
 *   the location of the entry.
 * - A `LAYOUT` opened directly shows its slot's `DefaultView`, else navigates (with replace) to the default item of
 *   the menu of its first `menu-nav`.
 * - Errors of the page are shown inside the slot with a retry; the layout stays usable.
 *
 * - Presentation (docs/presentation.md): one `Presentation` per host, shared by the layout and the page. The layout (or a
 *   page without layout) is the host root of the theme; a page in a layout inherits the layout's theme unless it has
 *   `useLayoutTheme: false`. A display name with `[[key]]` tokens is resolved for `Location.title` and `vs-location`,
 *   again after a locale switch.
 *
 * `ViewHost` is the logic (no Lit), `<or-view-host>` the element of the stand-alone run route `#/run/<name>`.
 */
import { LitElement, css, html, nothing } from 'lit';
import { abortError, describeError, isAbortError } from '../core/api.js';
import type { Session } from '../core/session.js';
import type { RuntimeViewDetail } from '../core/types.js';
import { t } from '../ui/i18n.js';
import { baseStyles } from '../ui/styles.js';
import { navigationOf, runtimeBackendFor, type NavigationBackend, type RuntimeBackend } from './backend.js';
import {
  MenuCache, findMenuItem, isAllowedUrl, isReservedKey, locationKey, standaloneLocation, type LocationAdapter,
  type MenuCacheStats, type MenusContext, type NavigateOptions, type NavigationContext, type RunLocation, type WidgetServices,
} from './navigation.js';
import { CycleGuard } from './cycle-guard.js';
import { debugListStyles, renderPresentation, renderViewDiagnostics, type ViewDebugSnapshot } from './debug-panel.js';
import { ViewInstance, type InstanceCounts, type LocationValues, type ViewDefinitionInput, type ViewInstanceStats } from './view-instance.js';
import { NO_THEME, Presentation, normalizeLocale, type PresentationDiagnostics, type ThemeInfo, type ThemeOverride } from './presentation.js';
import './view-runtime-element.js';
import type { OrViewRuntime } from './view-runtime-element.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let layoutSerial = 0;

export interface ViewHostOptions {
  /** Where the layout (or a page without layout) is placed; the host fills it. */
  container: HTMLElement;
  session: Session;
  backend?: RuntimeBackend;
  /** Default: the stand-alone hash route. */
  adapter?: LocationAdapter;
  /**
   * Diagnostics are on (`<or-view-host debug>`): the host element shows one panel with a section per instance; the
   * runtime elements show none of their own (docs/navigation.md, "`view-slot`").
   */
  debug?: boolean;
  /** The window for `open` (tests pass their own). */
  win?: Window;
  /** Called after every change of state (the element re-renders its diagnostics). */
  onState?: () => void;
  /** Called after every completed navigation (and after a locale switch: the display name is a text). */
  onLocation?: (location: RunLocation, page: { id: string; name: string; displayName: string } | undefined) => void;
  /** Texts, themes and states (default: one for the host, `?lang=` of the adapter's reserved keys first). */
  presentation?: Presentation;
}

/** The document the runtime element runs, with the fields of the theme and the display name. */
function definitionOf(detail: RuntimeViewDetail): ViewDefinitionInput {
  const def: ViewDefinitionInput = { content: detail.content, parameters: detail.parameters, id: detail.id, name: detail.name };
  if (typeof detail.displayName === 'string') def.displayName = detail.displayName;
  if (detail.theme) def.theme = detail.theme;
  if (typeof detail.themeId === 'string' && detail.themeId) def.themeId = detail.themeId;
  if (typeof detail.useLayoutTheme === 'boolean') def.useLayoutTheme = detail.useLayoutTheme;
  return def;
}

export interface ViewHostDiagnostics {
  /** Id of the current layout instance (changes only when the layout is re-created). */
  layoutInstanceId: string;
  layout: string;
  page: string;
  location: string;
  layoutMounts: number;
  pageMounts: number;
  navigations: number;
  cancelled: number;
  parameterUpdates: number;
  menus: MenuCacheStats;
  warnings: string[];
  /** Locale, the theme of the host root, state definitions. */
  presentation: PresentationDiagnostics;
  /** View instances of the page: created, destroyed, alive. */
  instances: InstanceCounts;
}

/**
 * The debug counters of a view host (docs/architecture.md, "Performance and hardening"): `<or-view-host>.stats()` and `viewStudioStats()` in the
 * browser console. Numbers only (with view names, data source keys and asset ids as keys); never a token, a URL, the
 * location's parameters or a value.
 */
export interface ViewHostStats {
  layoutMounts: number;
  pageMounts: number;
  navigations: number;
  cancelled: number;
  parameterUpdates: number;
  /** `ctx.navigation.onChange` listeners of the widgets (the layout's menu, ...). */
  navigationListeners: number;
  /** Listeners of the host's presentation (locale, state definitions, theme). */
  presentationListeners: { locale: number; states: number; theme: number };
  /** View instances of the page (all hosts and runtime elements): created, destroyed, alive. */
  instances: InstanceCounts;
  /** The realm's event connection (shared by the page): state, subscriptions, listeners, per asset id. */
  socket: { state: string; subscriptions: number; assets: number; listeners: number; byAsset: Record<string, number>;
    queued: number; timers: number; domListeners: number } | undefined;
  /** The instances of the layout and of the page shown. */
  layout: ViewInstanceStats | undefined;
  page: ViewInstanceStats | undefined;
}

/** The started hosts of this page (for `viewStudioStats()`); a host leaves the set when it is destroyed. */
const liveHosts = new Set<ViewHost>();

/**
 * `viewStudioStats()` in the browser console: the page wide instance counts and the stats of every view host on the
 * page (a memory check can read it between navigations). Read-only numbers, see `ViewHostStats`.
 */
export function viewStudioStats(): { instances: InstanceCounts; hosts: ViewHostStats[] } {
  return { instances: ViewInstance.counts(), hosts: [...liveHosts].map((h) => h.stats()) };
}

if (typeof globalThis === 'object' && !Object.prototype.hasOwnProperty.call(globalThis, 'viewStudioStats')) {
  Object.defineProperty(globalThis, 'viewStudioStats', { value: viewStudioStats, configurable: true, enumerable: false, writable: false });
}

interface LayoutState {
  name: string;
  id: string;
  instanceId: string;
  el: OrViewRuntime;
  ready: Promise<boolean>;
}

interface PageState {
  name: string;
  id: string;
  displayName: string;
  /** The page element, or the error box when the page could not be read. */
  el: HTMLElement;
  params: Record<string, unknown>;
  error: boolean;
}

/** Resolves when a runtime element has loaded (true) or failed (false); rejects when `signal` aborts. */
function settled(el: OrViewRuntime, signal: AbortSignal): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    const done = (ok: boolean): void => {
      el.removeEventListener('vs-view-loaded', onLoaded);
      el.removeEventListener('vs-view-error', onError);
      signal.removeEventListener('abort', onAbort);
      resolve(ok);
    };
    // Only the element's own events: a page inside the layout's slot bubbles its events through the layout.
    // (`target` is retargeted to the layout element outside its shadow root, `composedPath()[0]` is not.)
    const own = (e: Event): boolean => e.composedPath()[0] === el;
    const onLoaded = (e: Event): void => { if (own(e)) done(true); };
    const onError = (e: Event): void => { if (own(e)) done(false); };
    const onAbort = (): void => {
      el.removeEventListener('vs-view-loaded', onLoaded);
      el.removeEventListener('vs-view-error', onError);
      reject(abortError());
    };
    if (signal.aborted) { onAbort(); return; }
    el.addEventListener('vs-view-loaded', onLoaded);
    el.addEventListener('vs-view-error', onError);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export class ViewHost {
  private readonly options: ViewHostOptions;
  private readonly adapter: LocationAdapter;
  private readonly backend: RuntimeBackend;
  private readonly nav: NavigationBackend;
  private readonly menuCache: MenuCache;
  private readonly listeners = new Set<(location: RunLocation) => void>();
  private readonly warnings: string[] = [];
  private layout: LayoutState | undefined;
  private page: PageState | undefined;
  /** The location shown (after the last completed navigation). */
  private shown: RunLocation | undefined;
  private shownKey = '';
  private pending: { seq: number; controller: AbortController; key: string } | undefined;
  private seq = 0;
  private unsubscribe: (() => void) | undefined;
  private destroyed = false;
  private counts = { layoutMounts: 0, pageMounts: 0, navigations: 0, cancelled: 0, parameterUpdates: 0 };
  /** Shared by the layout and the page instances (`ctx.navigation`, `NAVIGATE`). */
  readonly navigation: NavigationContext;
  readonly menus: MenusContext;
  /** Texts, themes and states of the host (layout and page). */
  readonly presentation: Presentation;
  private readonly unsubscribeLocale: () => void;
  /** Stops an endless cycle of address reads, navigations, locale or theme applications (see `cycle-guard.ts`). */
  private readonly guard = new CycleGuard('view host');

  constructor(options: ViewHostOptions) {
    this.options = options;
    this.adapter = options.adapter ?? standaloneLocation();
    this.backend = options.backend ?? runtimeBackendFor(options.session);
    this.addressLang = this.adapter.reserved()['lang'];
    this.presentation = options.presentation
      ?? new Presentation({ backend: this.backend, realm: options.session.realm, lang: this.addressLang });
    this.unsubscribeLocale = this.presentation.localizer.onChange(() => this.localeChanged());
    this.nav = navigationOf(this.backend);
    this.menuCache = new MenuCache(this.nav);
    this.navigation = {
      current: () => {
        const l = this.shown ?? { view: '', params: {} };
        return { view: l.view, params: { ...l.params } };
      },
      navigate: async (view, params, opts) => {
        const r = await this.navigate(view, params ?? {}, opts ?? {});
        if (r === 'failed') throw new Error(`The view "${view}" could not be opened`);
        return r === 'done';
      },
      open: (url, target) => this.open(url, target),
      hrefFor: (view, params) => this.adapter.href({ view, params: params ?? {} }),
      onChange: (cb) => {
        this.listeners.add(cb);
        return () => { this.listeners.delete(cb); };
      },
      back: () => this.adapter.back(),
    };
    this.menus = { effective: (name) => this.menuCache.effective(name) };
  }

  private get services(): WidgetServices {
    return { navigation: this.navigation, menus: this.menus };
  }

  /** Shows the location of the adapter and follows Back / Forward from then on. */
  start(): void {
    if (this.destroyed || this.unsubscribe) return;
    liveHosts.add(this);
    this.unsubscribe = this.adapter.subscribe(() => this.followAdapter());
    this.followAdapter();
  }

  private followAdapter(): void {
    if (this.destroyed || !this.guard.allow('address read')) return;
    this.followAddressLang();
    const loc = this.adapter.read();
    if (!loc) return;
    const key = locationKey(loc);
    // popstate and hashchange of one Back both arrive; the second finds the location already on its way.
    if (key === (this.pending?.key ?? this.shownKey)) return;
    void this.navigate(loc.view, loc.params, { replace: true }, loc.byId === true || UUID.test(loc.view) ? 'id' : 'history');
  }

  /**
   * `?lang=` of the address (docs/presentation.md, "The locale of a page") wins over the stored choice: read when the host starts and again
   * whenever it follows the address (Back, Forward, a typed address), so an address that carries it only after the
   * host was created (a sign-in that restores the address late) still counts. Applied only when it differs from the
   * one seen last, so Back to an entry with the same `?lang=` keeps a choice the user made since; never stored.
   */
  private followAddressLang(): void {
    const lang = this.adapter.reserved()['lang'];
    const id = lang === undefined ? undefined : normalizeLocale(lang);
    if (!id || this.previewLocale || (lang === this.addressLang && this.addressLangApplied)) return;
    this.addressLang = lang;
    this.addressLangApplied = true;
    void this.presentation.setLocale(id, { persist: false }).catch((e: unknown) => console.warn(`[view-studio] ${describeError(e)}`));
  }

  private addressLang: string | undefined;
  private addressLangApplied = false;
  /** A locale forced from outside (`setPreviewLocale`) wins over the address. */
  private previewLocale = false;

  /**
   * Navigates. `how`: `api` (a widget, `NAVIGATE`, the menu: writes one history entry, or replaces it),
   * `history` (Back / Forward, the first location: writes nothing), `id` (an id route: replaced by the name).
   */
  async navigate(view: string, params: Record<string, unknown>, opts: NavigateOptions = {},
    how: 'api' | 'history' | 'id' = 'api'): Promise<'done' | 'cancelled' | 'failed'> {
    if (this.destroyed || !this.guard.allow(`navigation to ${view}`)) return 'cancelled';
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(params)) if (!isReservedKey(k) && v !== undefined && v !== null && v !== '') clean[k] = v;
    const target: RunLocation = { view, params: clean };
    const key = locationKey(target);
    this.counts.navigations++;
    if (this.pending) {
      this.pending.controller.abort();
      this.counts.cancelled++;
    }
    const seq = ++this.seq;
    const controller = new AbortController();
    this.pending = { seq, controller, key };
    const current = (): boolean => seq === this.seq && !this.destroyed;
    try {
      // The same view: only the parameters change (no remount).
      const page = this.page;
      if (page && !page.error && page.name === view && this.shown && this.shown.view === view) {
        if (key !== this.shownKey) {
          const el = page.el as OrViewRuntime;
          el.viewInstance?.setParameters(clean, true);
          el.parameters = { ...clean };
          page.params = clean;
          this.counts.parameterUpdates++;
        }
        this.commit(target, opts, how);
        return 'done';
      }
      let detail: RuntimeViewDetail;
      try {
        detail = await this.nav.runtimeView(view, controller.signal);
      } catch (e) {
        if (!current() || isAbortError(e)) return 'cancelled';
        this.showPageError(view, describeError(e), target);
        this.commit(target, opts, how);
        return 'failed';
      }
      if (!current()) return 'cancelled';
      const shownTarget: RunLocation = { view: detail.name || view, params: clean };
      if (detail.viewType === 'LAYOUT') return await this.openLayout(detail, shownTarget, opts, how, controller.signal, current);
      const layoutName = detail.viewType === 'PAGE' ? detail.layout?.name : undefined;
      if (detail.viewType === 'PAGE' && detail.layoutViewId && !layoutName) this.warn(`The layout of "${detail.name}" could not be read; the page is shown alone`);
      const slot = layoutName ? await this.useLayout(layoutName, controller.signal) : this.dropLayout();
      if (!current()) return 'cancelled';
      const ok = await this.mountPage(detail, clean, slot, controller.signal, shownTarget);
      if (!current()) return 'cancelled';
      this.commit(shownTarget, opts, how);
      return ok ? 'done' : 'failed';
    } catch (e) {
      if (!current() || isAbortError(e)) return 'cancelled';
      this.showPageError(view, describeError(e), target);
      this.commit(target, opts, how);
      return 'failed';
    } finally {
      if (this.pending?.seq === seq) this.pending = undefined;
      this.options.onState?.();
    }
  }

  /** A layout opened directly: its slot's `DefaultView`, else the default item of its menu (with replace). */
  private async openLayout(detail: RuntimeViewDetail, target: RunLocation, opts: NavigateOptions,
    how: 'api' | 'history' | 'id', signal: AbortSignal, current: () => boolean): Promise<'done' | 'cancelled' | 'failed'> {
    const slot = await this.useLayout(detail.name, signal, detail);
    if (!current()) return 'cancelled';
    this.removePage();
    this.commit(target, opts, how);
    const inst = this.layout?.el.viewInstance;
    if (!inst) return 'failed';
    const nodes = inst.nodes();
    const slotNode = nodes.find((n) => n.type === 'view-slot');
    const def = slotNode ? inst.valueOf('UI', slotNode.id, 'DefaultView') : undefined;
    if (typeof def === 'string' && def.trim() !== '' && slot) {
      try {
        const pageDetail = await this.nav.runtimeView(def.trim(), signal);
        if (!current()) return 'cancelled';
        const ok = await this.mountPage(pageDetail, {}, slot, signal, target);
        return current() ? (ok ? 'done' : 'failed') : 'cancelled';
      } catch (e) {
        if (!current() || isAbortError(e)) return 'cancelled';
        this.showPageError(def.trim(), describeError(e), target);
        return 'failed';
      }
    }
    const menuNode = nodes.find((n) => n.type === 'menu-nav');
    const menuName = menuNode ? inst.valueOf('UI', menuNode.id, 'Menu') : undefined;
    if (typeof menuName !== 'string' || menuName === '') return 'done';
    let item: ReturnType<typeof findMenuItem>;
    try {
      const menu = await this.menuCache.effective(menuName);
      item = menu.defaultItemId ? findMenuItem(menu.items, menu.defaultItemId) : undefined;
    } catch (e) {
      if (!current()) return 'cancelled';
      this.warn(`Menu "${menuName}": ${describeError(e)}`);
      return 'done';
    }
    if (!current() || !item || item.linkType !== 'VIEW' || !item.destination) return current() ? 'done' : 'cancelled';
    // The default page of the menu replaces the layout's own location (Back does not return to the bare layout).
    if (this.pending?.seq === this.seq) this.pending = undefined;
    return this.navigate(item.destination, { ...(item.params ?? {}) }, { replace: true });
  }

  /** Keeps the layout when it is the same, else creates it; resolves the element of its slot. */
  private async useLayout(name: string, signal: AbortSignal, known?: RuntimeViewDetail): Promise<HTMLElement | undefined> {
    let layout = this.layout;
    if (!layout || layout.name !== name) {
      const detail = known ?? await this.nav.runtimeView(name, signal);
      if (signal.aborted) throw abortError();
      if (detail.viewType !== 'LAYOUT') this.warn(`"${name}" is used as a layout but is a ${detail.viewType}`);
      this.dropLayout();
      const el = document.createElement('or-view-runtime') as OrViewRuntime;
      el.className = 'vs-host-layout';
      el.style.cssText = 'position:absolute;inset:0;';
      // The layout fills the host (header and menu stay, the page scrolls inside the slot; docs/navigation.md, "`view-slot`").
      el.fill = true;
      el.session = this.options.session;
      el.backend = this.backend;
      el.services = this.services;
      el.presentation = this.presentation;
      el.definition = definitionOf(detail);
      el.view = detail.name;
      el.location = this.locationValues();
      // The layout is the host root of the theme: a change (ctx.theming, the preview) reaches the page in its slot.
      el.addEventListener('vs-theme-changed', (e) => this.layoutThemeChanged(el, (e as CustomEvent<ThemeInfo>).detail));
      const instanceId = `layout-${++layoutSerial}`;
      el.setAttribute('data-layout-instance', instanceId);
      // Not tied to one navigation: a newer one that wants the same layout waits for the same load.
      const own = new AbortController();
      const ready = settled(el, own.signal).then((ok) => {
        if (ok && this.layout?.el === el) this.counts.layoutMounts++;
        return ok;
      }, () => false);
      layout = { name, id: detail.id, instanceId, el, ready };
      this.layout = layout;
      this.options.container.append(el);
    }
    const ok = await layout.ready;
    if (signal.aborted) throw abortError();
    if (this.layout !== layout) return undefined;
    if (!ok) {
      // The page is shown alone; the next navigation tries the layout again.
      this.warn(`The layout "${name}" could not be loaded; the page is shown without it`);
      this.dropLayout();
      return undefined;
    }
    const inst = layout.el.viewInstance;
    const slots = inst?.nodes().filter((n) => n.type === 'view-slot') ?? [];
    if (slots.length !== 1) this.warn(`The layout "${name}" has ${slots.length} view-slot widgets (exactly one is needed)`);
    return slots[0]?.element;
  }

  private dropLayout(): undefined {
    if (this.layout) {
      this.removePage();
      this.layout.el.remove();
      this.layout = undefined;
    }
    return undefined;
  }

  private removePage(): void {
    this.page?.el.remove();
    this.page = undefined;
  }

  /** Mounts the page into the slot (or the container); the previous page stays until the new one has settled. */
  private async mountPage(detail: RuntimeViewDetail, params: Record<string, unknown>, slot: HTMLElement | undefined,
    signal: AbortSignal, target: RunLocation): Promise<boolean> {
    const el = document.createElement('or-view-runtime') as OrViewRuntime;
    el.className = 'vs-host-page';
    el.style.cssText = 'position:absolute;inset:0;visibility:hidden;';
    el.session = this.options.session;
    el.backend = this.backend;
    el.services = this.services;
    el.presentation = this.presentation;
    // A page in the layout's slot inherits the layout's theme (unless its view says otherwise).
    if (slot && this.layout) el.layoutTheme = this.layout.el.viewInstance?.theme.info ?? NO_THEME;
    el.parameters = { ...params };
    el.definition = definitionOf(detail);
    el.view = detail.name;
    el.location = { view: target.view, params: { ...target.params }, title: this.text(detail.displayName ?? detail.name) };
    const done = settled(el, signal);
    (slot ?? this.options.container).append(el);
    let ok: boolean;
    try {
      ok = await done;
    } catch (e) {
      // A newer navigation: the element is removed, its load aborted before its widgets are built.
      el.remove();
      throw e;
    }
    if (signal.aborted) {
      el.remove();
      throw abortError();
    }
    this.removePage();
    el.style.visibility = '';
    // A page that failed to load shows its own message with "Retry" (inside the slot).
    this.page = { name: detail.name, id: detail.id, displayName: detail.displayName ?? detail.name, el, params, error: !ok };
    if (ok) this.counts.pageMounts++;
    return ok;
  }

  /** A page that could not be read: a message with "Retry" in the slot (or the host), the layout stays. */
  private showPageError(view: string, message: string, target: RunLocation): void {
    const slot = this.slotElement();
    const box = document.createElement('div');
    box.className = 'vs-host-error';
    box.style.cssText = 'position:absolute;inset:0;display:grid;place-items:center;padding:16px;';
    const note = document.createElement('div');
    note.className = 'notice error';
    note.setAttribute('role', 'alert');
    const title = document.createElement('strong');
    title.textContent = t('host.pageFailed', { view });
    const text = document.createElement('div');
    text.textContent = message;
    const retry = document.createElement('button');
    retry.className = 'btn';
    retry.type = 'button';
    retry.textContent = t('common.retry');
    retry.addEventListener('click', () => void this.retry());
    note.append(title, text, retry);
    box.append(note);
    this.removePage();
    (slot ?? this.options.container).append(box);
    this.page = { name: view, id: '', displayName: view, el: box, params: target.params, error: true };
  }

  private slotElement(): HTMLElement | undefined {
    const inst = this.layout?.el.viewInstance;
    return inst?.nodes().find((n) => n.type === 'view-slot')?.element;
  }

  /** Runs the current location again (the error box's "Retry"). */
  async retry(): Promise<void> {
    const loc = this.shown ?? this.adapter.read();
    if (!loc) return;
    this.page = this.page ? { ...this.page, error: true } : undefined;
    await this.navigate(loc.view, loc.params, { replace: true }, 'history');
  }

  /** Records the location: history (unless it came from there), the binding source `Location`, listeners. */
  private commit(target: RunLocation, opts: NavigateOptions, how: 'api' | 'history' | 'id'): void {
    const key = locationKey(target);
    const changed = key !== this.shownKey;
    if (how === 'api' && changed) {
      if (opts.replace) this.adapter.replace(target);
      else this.adapter.push(target);
    } else if (how === 'id') {
      this.adapter.replace(target);
    }
    this.shown = { view: target.view, params: { ...target.params } };
    this.shownKey = key;
    const values = this.locationValues();
    if (this.layout) this.layout.el.location = values;
    if (this.page && !this.page.error) (this.page.el as OrViewRuntime).location = values;
    if (!changed && how !== 'id') return;
    this.options.onLocation?.(this.navigation.current(), this.shownPage());
    for (const cb of [...this.listeners]) {
      try {
        cb(this.navigation.current());
      } catch (e) {
        console.warn('[view-studio] navigation listener failed', e);
      }
    }
  }

  private locationValues(): LocationValues {
    const l = this.shown ?? { view: '', params: {} };
    const title = this.page && !this.page.error ? this.text(this.page.displayName) : l.view;
    return { view: l.view, params: { ...l.params }, title };
  }

  /** A text of the host with its `[[key]]` tokens resolved (display names). */
  private text(value: string): string {
    return this.presentation.localizer.resolve(value);
  }

  /** The page of `vs-location`: its display name resolved. */
  private shownPage(): { id: string; name: string; displayName: string } | undefined {
    return this.page && !this.page.error ? { id: this.page.id, name: this.page.name, displayName: this.text(this.page.displayName) } : undefined;
  }

  /** After a locale switch: `Location.title` and the document title follow the display name's new text. */
  private localeChanged(): void {
    if (this.destroyed || !this.shown || !this.guard.allow('locale change')) return;
    const values = this.locationValues();
    if (this.layout) this.layout.el.location = values;
    if (this.page && !this.page.error) (this.page.el as OrViewRuntime).location = values;
    this.options.onLocation?.(this.navigation.current(), this.shownPage());
  }

  /** The layout applied another theme: the page in its slot follows (it inherits unless its view says otherwise). */
  private layoutThemeChanged(layout: OrViewRuntime, theme: ThemeInfo): void {
    if (this.layout?.el !== layout || !this.guard.allow('layout theme change')) return;
    const page = this.page && !this.page.error ? this.page.el as OrViewRuntime : undefined;
    if (page && page.layoutTheme !== undefined) page.layoutTheme = theme;
    this.options.onState?.();
  }

  /** The builder's "Preview language" for this host (not stored). */
  setPreviewLocale(locale: string): Promise<void> {
    this.previewLocale = true;
    return this.presentation.setLocale(locale, { persist: false });
  }

  /** A theme forced on the host root (not stored): `{name}`, an unsaved `{tokens}` map, or null to end it. */
  setPreviewTheme(override: ThemeOverride | null): Promise<void> {
    return this.presentation.setPreview(override);
  }

  /** `ctx.navigation.open`: URLs of the URL rule only (docs/navigation.md, "Menus"). */
  private open(url: string, target?: '_self' | '_blank'): void {
    if (!isAllowedUrl(url)) {
      console.warn('[view-studio] navigation.open refused a URL that is not http, https, mailto or a path');
      return;
    }
    const win = this.options.win ?? window;
    if (target === '_blank') win.open(url, '_blank', 'noopener');
    else win.location.assign(url);
  }

  private warn(message: string): void {
    if (this.warnings.includes(message)) return;
    this.warnings.push(message);
    if (this.warnings.length > 20) this.warnings.shift();
    console.warn(`[view-studio] ${message}`);
  }

  diagnostics(): ViewHostDiagnostics {
    return {
      layoutInstanceId: this.layout?.instanceId ?? '',
      layout: this.layout?.name ?? '',
      page: this.page ? `${this.page.name}${this.page.error ? ' (failed)' : ''}` : '',
      location: this.shown ? this.adapter.href(this.shown) : '',
      ...this.counts,
      menus: this.menuCache.stats(),
      warnings: [...this.warnings],
      presentation: this.presentation.diagnostics(),
      instances: ViewInstance.counts(),
    };
  }

  /** The debug counters of the host and its two instances (see `ViewHostStats`); a new object per call. */
  stats(): ViewHostStats {
    let socket: ViewHostStats['socket'];
    try {
      const hub = this.backend.eventSocket();
      const s = hub.stats();
      socket = { state: s.state, subscriptions: s.subscriptions ?? 0, assets: s.assets, listeners: s.listeners,
        byAsset: hub.assetCounts(), queued: hub.queued, timers: s.timers, domListeners: s.domListeners };
    } catch {
      socket = undefined;
    }
    const of = (el: HTMLElement | undefined): ViewInstanceStats | undefined => (el as OrViewRuntime | undefined)?.viewInstance?.stats();
    const { layoutMounts, pageMounts, navigations, cancelled, parameterUpdates } = this.counts;
    return {
      layoutMounts, pageMounts, navigations, cancelled, parameterUpdates,
      navigationListeners: this.listeners.size,
      presentationListeners: this.presentation.listenerCounts(),
      instances: ViewInstance.counts(),
      socket,
      layout: of(this.layout?.el),
      page: this.page && !this.page.error ? of(this.page.el) : undefined,
    };
  }

  /** The current layout element and page element (tests, diagnostics). */
  get layoutElement(): OrViewRuntime | undefined { return this.layout?.el; }
  get pageElement(): HTMLElement | undefined { return this.page?.el; }
  get listenerCount(): number { return this.listeners.size; }

  /** Releases everything: the adapter subscription, a running navigation, both instances, the menu requests. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    liveHosts.delete(this);
    this.unsubscribeLocale();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.pending?.controller.abort();
    this.pending = undefined;
    this.removePage();
    this.layout?.el.remove();
    this.layout = undefined;
    this.listeners.clear();
    this.menuCache.close();
  }
}

/**
 * `<or-view-host>`: the run page (stand-alone `#/run/<name>?...`). Shows only the view and its layout; with
 * `debug` (or `debug=1` in the URL) one diagnostics panel: the host's, with a collapsible section per instance
 * (layout, page) that shows what `<or-view-runtime debug>` shows for a view running alone.
 *
 * Event: `vs-location` (detail: `{location, page}`) after every completed navigation.
 */
export class OrViewHost extends LitElement {
  static override properties = {
    session: { attribute: false },
    backend: { attribute: false },
    adapter: { attribute: false },
    debug: { type: Boolean },
    localeOverride: { attribute: false },
    themeOverride: { attribute: false },
    diag: { state: true },
    sections: { state: true },
  };

  declare session: Session | undefined;
  declare backend: RuntimeBackend | undefined;
  /** Default: the stand-alone hash route. */
  declare adapter: LocationAdapter | undefined;
  declare debug: boolean;
  /** A locale forced from outside (not stored; docs/presentation.md, "Builder warnings" "Preview language"). */
  declare localeOverride: string | undefined;
  /** A theme forced on the host root (not stored): `{name}` or an unsaved `{tokens}` map. */
  declare themeOverride: ThemeOverride | null | undefined;
  declare diag: ViewHostDiagnostics | undefined;
  /** The diagnostics of the layout and the page instance (with `debug`). */
  declare sections: { layout?: { view: string; snapshot: ViewDebugSnapshot }; page?: { view: string; snapshot: ViewDebugSnapshot } };

  private host: ViewHost | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly guard = new CycleGuard('or-view-host');

  static override styles = [baseStyles, debugListStyles, css`
    :host { display: block; position: relative; width: 100%; height: 100%; min-height: 0; overflow: hidden; }
    .frame { position: absolute; inset: 0; }
    details.host-debug { position: absolute; left: 8px; bottom: 8px; z-index: 1001; max-width: min(420px, 90%); max-height: 50%;
      overflow: auto; background: var(--vs-surface, #fff); border: 1px solid var(--vs-border, #ccc); border-radius: 4px;
      box-shadow: 0 4px 14px rgba(0,0,0,.18); font: 12px/1.4 var(--vs-font-family, sans-serif); }
    details.host-debug summary { cursor: pointer; padding: 4px 8px; font-weight: 600; }
    details.host-debug details { border-top: 1px solid var(--vs-border, #ccc); }
    details.host-debug details > summary { font-weight: 500; }
  `];

  constructor() {
    super();
    this.session = undefined;
    this.backend = undefined;
    this.adapter = undefined;
    this.debug = false;
    this.diag = undefined;
    this.sections = {};
  }

  /** The host logic (tests, diagnostics). */
  get viewHost(): ViewHost | undefined {
    return this.host;
  }

  /**
   * The debug counters of the host (docs/architecture.md, "Performance and hardening"), also without `debug`; undefined before the host
   * started. In the console of a run page: `viewStudioStats()`, or this method on the element.
   */
  stats(): ViewHostStats | undefined {
    return this.host?.stats();
  }

  private get debugOn(): boolean {
    const reserved = (this.adapter ?? standaloneLocation()).reserved();
    return this.debug || reserved['debug'] === '1' || reserved['debug'] === 'true';
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (this.hasUpdated) this.startHost();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.stopHost();
  }

  protected override firstUpdated(): void {
    this.startHost();
  }

  protected override shouldUpdate(changed: Map<PropertyKey, unknown>): boolean {
    return super.shouldUpdate(changed) && this.guard.allow('update');
  }

  protected override updated(changed: Map<PropertyKey, unknown>): void {
    if (this.hasUpdated && (changed.has('session') || changed.has('backend') || changed.has('adapter')) && changed.size > 0
      && !changed.has('diag') && this.host) {
      this.stopHost();
      this.startHost();
      return;
    }
    if (changed.has('localeOverride') && this.localeOverride && this.host) void this.host.setPreviewLocale(this.localeOverride).catch(() => undefined);
    if (changed.has('themeOverride') && this.host) void this.host.setPreviewTheme(this.themeOverride ?? null);
  }

  private startHost(): void {
    const frame = this.renderRoot.querySelector('.frame') as HTMLElement | null;
    if (this.host || !this.session || !frame || !this.isConnected) return;
    const debug = this.debugOn;
    this.host = new ViewHost({
      container: frame, session: this.session, debug,
      ...(this.backend ? { backend: this.backend } : {}),
      ...(this.adapter ? { adapter: this.adapter } : {}),
      onState: () => { if (debug) this.refreshDebug(); },
      onLocation: (location, page) => {
        this.dispatchEvent(new CustomEvent('vs-location', { detail: { location, page }, bubbles: true, composed: true }));
      },
    });
    if (this.localeOverride) void this.host.setPreviewLocale(this.localeOverride).catch(() => undefined);
    if (this.themeOverride) this.host.presentation.preview = this.themeOverride;
    this.host.start();
    if (debug) {
      this.timer = setInterval(() => this.refreshDebug(), 1000);
      this.refreshDebug();
    }
  }

  /** The host's diagnostics and a snapshot of each instance (layout, page). */
  private refreshDebug(): void {
    const host = this.host;
    if (!host) return;
    this.diag = host.diagnostics();
    const of = (el: HTMLElement | undefined): { view: string; snapshot: ViewDebugSnapshot } | undefined => {
      const runtime = el as OrViewRuntime | undefined;
      return runtime && typeof runtime.debugSnapshot === 'function' ? { view: runtime.view, snapshot: runtime.debugSnapshot() } : undefined;
    };
    const layout = of(host.layoutElement);
    const page = of(host.pageElement);
    this.sections = { ...(layout ? { layout } : {}), ...(page ? { page } : {}) };
  }

  private stopHost(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    this.host?.destroy();
    this.host = undefined;
  }

  override render(): unknown {
    const d = this.diag;
    const section = (kind: 'layout' | 'page'): unknown => {
      const s = this.sections[kind];
      return s ? html`<details data-instance=${kind}><summary>${t(kind === 'layout' ? 'host.debugLayout' : 'host.debugPage', { view: s.view })}</summary>
        ${renderViewDiagnostics(s.snapshot)}</details>` : nothing;
    };
    return html`<div class="frame" part="frame"></div>
      ${d ? html`<details class="host-debug" open><summary>${t('host.debug')}</summary>
      <details data-instance="host" open><summary>${t('host.debugHost')}</summary><dl class="debug-list">
        <dt>location</dt><dd data-diag="location">${d.location || '-'}</dd>
        <dt>layout</dt><dd data-diag="layout">${d.layout || '-'}${d.layoutInstanceId ? ` (${d.layoutInstanceId})` : ''}</dd>
        <dt>page</dt><dd>${d.page || '-'}</dd>
        ${renderPresentation(d.presentation)}
        <dt>mounts</dt><dd data-diag="mounts">layout ${d.layoutMounts}, page ${d.pageMounts}</dd>
        <dt>navigations</dt><dd>${d.navigations} (cancelled ${d.cancelled}, parameter updates ${d.parameterUpdates})</dd>
        <dt>instances</dt><dd data-diag="instances">${d.instances.live} alive (created ${d.instances.created}, destroyed ${d.instances.destroyed})</dd>
        <dt>menus</dt><dd>${Object.keys(d.menus.menus).length ? Object.entries(d.menus.menus).map(([n, c]) => `${n}: ${c < 0 ? 'failed' : `${c} items`}`).join(', ') : '-'}
          (requests ${d.menus.requests}, not modified ${d.menus.notModified})</dd>
        ${d.warnings.length ? html`<dt>warnings</dt><dd>${d.warnings.join('; ')}</dd>` : nothing}
      </dl></details>
      ${section('layout')}${section('page')}
      </details>` : nothing}`;
  }
}

if (!customElements.get('or-view-host')) customElements.define('or-view-host', OrViewHost);
