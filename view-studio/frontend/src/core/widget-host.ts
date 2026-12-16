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
 * Mounts one widget instance into its own open shadow root and drives `mount` / `update` / `invoke` / `destroy`
 * with a `ctx` (docs/widgets.md, "The `ctx` object"). Errors from widget code are caught and reported through `onError`; they
 * never propagate to the caller. Everything registered through `ctx` is released on `destroy`, even if the
 * widget's own `destroy()` throws.
 */
import { valueMatchesBaseType } from './manifest.js';
import type { StateDefinition, StateResult } from './states.js';
import type { EffectiveMenu, WidgetManifest } from './types.js';

/**
 * `ctx.navigation` (docs/navigation.md, "From widget code"); the view host implements it (`runtime/view-host.ts`). The host's own
 * `navigate` rejects when the target failed; the copy in a widget's `ctx` resolves false instead.
 */
export interface NavigationContext {
  current(): { view: string; params: Record<string, unknown> };
  navigate(view: string, params?: Record<string, unknown>, options?: { replace?: boolean; target?: 'slot' }): Promise<boolean>;
  open(url: string, target?: '_self' | '_blank'): void;
  hrefFor(view: string, params?: Record<string, unknown>): string;
  onChange(cb: (location: { view: string; params: Record<string, unknown> }) => void): () => void;
  back(): void;
}

/** `ctx.menus` (docs/navigation.md, "From widget code"). */
export interface MenusContext {
  effective(name: string): Promise<EffectiveMenu>;
}

/**
 * `ctx.i18n` (docs/presentation.md, "The locale of a page"): the host's locale, the locales of the realm and a switch of the whole host.
 * `setLocale` stores the choice (`localStorage`) and resolves once every widget of the host has the new texts.
 */
export interface I18nContext {
  /** The requested locale (for example `tr-TR`). */
  readonly locale: string;
  /** The most specific language row that exists for it (`tr-TR`, `tr` or `default`); addition to the contract. */
  readonly resolved: string;
  /** The locales of the realm (`default` first), as the server lists them. */
  locales(): string[];
  setLocale(locale: string): Promise<void>;
}

/** `ctx.theming` (docs/presentation.md, "How a theme is chosen"): the user's theme override of the host root. */
export interface ThemingContext {
  /** The theme shown at the host root (the override, else the view's or the realm default), null for none. */
  readonly name: string | null;
  /** The realm's themes (name and display name). */
  themes(): Promise<Array<{ name: string; displayName: string }>>;
  /** Stores the override (`null` removes it) and applies it to the host root. */
  setTheme(name: string | null): Promise<void>;
}

/** `ctx.states` (docs/presentation.md, "Evaluation"): synchronous; `evaluate` resolves a `[[key]]` label with the host's texts. */
export interface StatesContext {
  evaluate(name: string, value: unknown): StateResult | undefined;
  get(name: string): StateDefinition | undefined;
}

/** The optional host services of `ctx`. */
export interface WidgetServices {
  navigation?: NavigationContext;
  menus?: MenusContext;
  i18n?: I18nContext;
  theming?: ThemingContext;
  states?: StatesContext;
}

/**
 * What widgets registered through `ctx` and is not released yet (debug counters, docs/architecture.md, "Performance and hardening"):
 * `ctx.setTimeout` / `ctx.setInterval` timers, `ctx.onResize` observers (`ResizeObserver`), and listeners
 * (`ctx.navigation.onChange`, and the `resize` listener on the window where there is no `ResizeObserver`). The hosts of
 * one view instance share one object: they count up on registration and down on release, so a host that did not
 * release something keeps the number above zero after the instance was destroyed.
 */
export interface CtxResources {
  timers: number;
  resizeObservers: number;
  listeners: number;
}

export function ctxResources(): CtxResources {
  return { timers: 0, resizeObservers: 0, listeners: 0 };
}

export type WidgetMode = 'runtime' | 'builder' | 'preview';
export type WidgetPhase = 'import' | 'mount' | 'update' | 'invoke' | 'destroy' | 'runtime';

export interface WidgetContext {
  emit(event: string, payload?: unknown): void;
  setProp(name: string, value: unknown): void;
  getProp(name: string): unknown;
  t(key: string, fallback?: string): string;
  theme: Record<string, string>;
  onResize(cb: (width: number, height: number) => void): void;
  useStyle(packageName: string): void;
  realm: string;
  locale: string;
  mode: WidgetMode;
  /** Timers that are cleared automatically on destroy (addition to the contract, see docs/architecture.md). */
  setTimeout(cb: () => void, ms?: number): number;
  setInterval(cb: () => void, ms: number): number;
  clearTimer(id: number): void;
  /**
   * Navigation between views (docs/navigation.md, "From widget code"), present when the host offers it (the view runtime; a recording
   * stand-in in the builder and the preview). Optional: a widget that does not use it is not affected.
   */
  navigation?: NavigationContext;
  /** The effective menus of the realm (docs/navigation.md, "From widget code"), present when the host offers them. */
  menus?: MenusContext;
  /** Locale of the host (docs/presentation.md, "The locale of a page"), present when the host offers it. */
  i18n?: I18nContext;
  /** Theme override of the host root (docs/presentation.md, "How a theme is chosen"), present when the host offers it. */
  theming?: ThemingContext;
  /** State definitions of the realm (docs/presentation.md, "Evaluation"), present when the host offers them. */
  states?: StatesContext;
}

/**
 * The widget object created from the module's default export. Boundary type: widget code is user code, every
 * method is optional and called defensively.
 */
export interface WidgetInstance {
  mount?(root: ShadowRoot, ctx: WidgetContext): unknown;
  update?(changed: string[], all: Record<string, unknown>, ctx: WidgetContext): unknown;
  invoke?(service: string, args: unknown, ctx: WidgetContext): unknown;
  destroy?(): unknown;
  /** Optional (docs/presentation.md, "The locale of a page"): the host switched its locale; `ctx.locale` and `ctx.t` already follow it. */
  localeChanged?(locale: string): unknown;
  /** Optional (docs/presentation.md, "How a theme is chosen"): the theme changed; `ctx.theme` is already the new resolved map. */
  themeChanged?(theme: Record<string, string>): unknown;
  /** Optional (addition): the host's state definitions were reloaded; `ctx.states` already answers with them. */
  statesChanged?(): unknown;
}

export interface WidgetHostOptions {
  /** Element the host element is appended to. */
  parent: HTMLElement;
  /** The module namespace object (boundary: comes from user code). */
  module: unknown;
  manifest: WidgetManifest;
  css?: string;
  props?: Record<string, unknown>;
  mode: WidgetMode;
  realm: string;
  locale: string;
  theme?: Record<string, string>;
  tokens?: Record<string, string>;
  /** Stylesheets of CSS libraries for `ctx.useStyle` (loaded before mount). */
  getStyle?: (packageName: string) => CSSStyleSheet | undefined;
  onEmit?: (event: string, payload: unknown) => void;
  onSetProp?: (name: string, value: unknown) => void;
  onError?: (phase: WidgetPhase, error: unknown) => void;
  onWarn?: (message: string) => void;
  /** Host services passed into `ctx` (`ctx.navigation`, `ctx.menus`); absent ones stay absent. */
  services?: WidgetServices;
  /** The counters of the view instance this host belongs to (shared by its hosts); absent: the host's own only. */
  resources?: CtxResources;
}

type HostState = 'created' | 'mounting' | 'mounted' | 'failed' | 'destroyed';

/**
 * At most this many `update` calls of one widget run within one task; the next ones wait for a new task, so a
 * feedback loop through a widget (its output bound back to its input, directly or through other widgets and events)
 * cannot keep the main thread busy with microtasks. Past the limit in more than `MAX_UPDATE_TASKS` tasks in a row the
 * pending changes are dropped. A widget normally gets a few updates per task.
 */
export const MAX_UPDATES_PER_TASK = 200;
export const MAX_UPDATE_TASKS = 3;

const taskQueue: Array<() => void> = [];
let taskPort: MessagePort | undefined;

/**
 * Runs `cb` in a new task, after the current one and its microtasks. A message channel rather than `setTimeout`:
 * browsers throttle timers in background tabs (up to a minute), messages are not, so a task boundary is seen at
 * once. Also immune to fake timers in tests. Falls back to `setTimeout` where there is no `MessageChannel`.
 */
export function nextTask(cb: () => void): void {
  if (typeof MessageChannel !== 'function') {
    setTimeout(cb, 0);
    return;
  }
  if (!taskPort) {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      for (const f of taskQueue.splice(0)) {
        try {
          f();
        } catch (e) {
          console.error('[view-studio] task failed', e);
        }
      }
    };
    // In Node (tests) an open port with a listener would keep the process alive.
    (channel.port1 as { unref?(): void }).unref?.();
    (channel.port2 as { unref?(): void }).unref?.();
    taskPort = channel.port2;
  }
  taskQueue.push(cb);
  if (taskQueue.length === 1) taskPort.postMessage(null);
}

/** Replaces `[[key]]` tokens by their text (the key itself when there is no text). */
export function resolveTokens(value: string, tokens: Record<string, string>): string {
  return value.replace(/\[\[([^\[\]]{1,200})\]\]/g, (_m, key: string) =>
    (Object.prototype.hasOwnProperty.call(tokens, key) ? tokens[key] as string : key));
}

/** Structural equality for JSON like values (property changes are detected with it). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k)
    && sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

function createInstance(module: unknown): WidgetInstance {
  const m = module as { default?: unknown } | null;
  const def = m?.default;
  if (typeof def === 'function') {
    // Boundary: the default export is user code; it must be a class (or constructor function).
    return new (def as new () => WidgetInstance)();
  }
  if (typeof def === 'object' && def !== null && typeof (def as WidgetInstance).mount === 'function') {
    return def as WidgetInstance;
  }
  throw new TypeError('The module has no default export class (export default class { mount(root, ctx) {} ... })');
}

export class WidgetHost {
  readonly element: HTMLElement;
  readonly root: ShadowRoot;
  private readonly options: WidgetHostOptions;
  private readonly ctx: WidgetContext;
  private instance: WidgetInstance | undefined;
  private state: HostState = 'created';
  private props: Record<string, unknown> = {};
  private readonly pending = new Set<string>();
  private flushScheduled = false;
  private updating = false;
  /** The feedback loop guard of `update` (see `MAX_UPDATES_PER_TASK`). */
  private updatesInTask = 0;
  private updateReset = false;
  private updateOverLimit = false;
  private updateOverLimitTasks = 0;
  private updateTimer = false;
  private loopDeferred = false;
  private loopDropped = false;
  /** Releases of `ctx` registrations still alive (each removes itself when it runs early). */
  private readonly disposers = new Set<() => void>();
  private readonly timers = new Set<number>();
  /** This host's live `ctx` registrations; `shared` are the counters of its view instance. */
  private readonly own = ctxResources();
  private readonly shared: CtxResources | undefined;
  private readonly adopted: CSSStyleSheet[] = [];
  private widgetSheet: CSSStyleSheet | undefined;
  /** The localization texts (`ctx.t`, localizable properties); replaced by `setLocale`. */
  private tokens: Record<string, string>;
  /** The values of localizable properties as given (with their `[[key]]` tokens), to resolve them again. */
  private readonly raw: Record<string, unknown> = {};

  constructor(options: WidgetHostOptions) {
    this.options = options;
    this.shared = options.resources;
    const doc = options.parent.ownerDocument;
    this.element = doc.createElement('div');
    this.element.className = 'vs-widget-host';
    this.element.setAttribute('data-widget', options.manifest.name);
    this.root = this.element.attachShadow({ mode: 'open' });
    this.tokens = options.tokens ?? {};
    this.applyCss(options.css ?? '');
    for (const [name, def] of Object.entries(options.manifest.properties)) {
      if (def.defaultValue !== undefined) this.props[name] = this.localize(name, def.defaultValue);
    }
    for (const [name, value] of Object.entries(options.props ?? {})) {
      if (this.accept(name, value)) this.props[name] = this.localize(name, value);
    }
    const live = (): boolean => this.state !== 'destroyed';
    this.ctx = {
      emit: (event, payload) => {
        if (!live()) return;
        if (!options.manifest.events.includes(event)) this.warn(`Event "${event}" is not declared in the manifest`);
        options.onEmit?.(event, payload);
      },
      setProp: (name, value) => {
        if (!live() || !this.accept(name, value)) return;
        this.props[name] = value;
        if (Object.prototype.hasOwnProperty.call(this.raw, name)) this.raw[name] = value;
        options.onSetProp?.(name, value);
      },
      getProp: (name) => this.props[name],
      t: (key, fallback) => {
        const k = key.startsWith('[[') && key.endsWith(']]') ? key.slice(2, -2) : key;
        return Object.prototype.hasOwnProperty.call(this.tokens, k) ? this.tokens[k] as string : (fallback ?? k);
      },
      theme: { ...(options.theme ?? {}) },
      onResize: (cb) => {
        if (!live()) return;
        this.observeResize(cb);
      },
      useStyle: (packageName) => {
        if (!live()) return;
        const sheet = options.getStyle?.(packageName);
        if (!sheet) {
          this.warn(`useStyle("${packageName}"): no CSS library with this name is loaded`);
          return;
        }
        if (!this.adopted.includes(sheet)) {
          this.adopted.push(sheet);
          this.syncSheets();
        }
      },
      realm: options.realm,
      locale: options.locale,
      mode: options.mode,
      setTimeout: (cb, ms) => {
        if (!live()) return 0;
        const view = this.view();
        const id = view.setTimeout(() => {
          this.dropTimer(id);
          this.guard('runtime', () => cb());
        }, ms);
        this.addTimer(id);
        return id;
      },
      setInterval: (cb, ms) => {
        if (!live()) return 0;
        const id = this.view().setInterval(() => this.guard('runtime', () => cb()), ms);
        this.addTimer(id);
        return id;
      },
      clearTimer: (id) => {
        if (!this.dropTimer(id)) return;
        this.view().clearTimeout(id);
        this.view().clearInterval(id);
      },
    };
    const nav = options.services?.navigation;
    if (nav) {
      // Bound to this widget: nothing happens after destroy, and change listeners are removed with it.
      this.ctx.navigation = Object.freeze({
        current: () => nav.current(),
        // A failed target is shown by the host; the widget gets false, never a rejection it might not handle.
        navigate: (view: string, params?: Record<string, unknown>, opts?: { replace?: boolean; target?: 'slot' }) =>
          (live() ? nav.navigate(view, params, opts).catch(() => false) : Promise.resolve(false)),
        open: (url: string, target?: '_self' | '_blank') => { if (live()) nav.open(url, target); },
        hrefFor: (view: string, params?: Record<string, unknown>) => nav.hrefFor(view, params),
        onChange: (cb: (location: { view: string; params: Record<string, unknown> }) => void) => {
          if (!live()) return () => undefined;
          const off = nav.onChange((loc) => { void this.guard('runtime', () => cb(loc)); });
          return this.register('listeners', off);
        },
        back: () => { if (live()) nav.back(); },
      });
    }
    const menus = options.services?.menus;
    if (menus) this.ctx.menus = Object.freeze({ effective: (name: string) => menus.effective(name) });
    const i18n = options.services?.i18n;
    if (i18n) {
      // Bound to this widget: a switch requested after destroy does nothing.
      this.ctx.i18n = Object.freeze({
        get locale() { return i18n.locale; },
        get resolved() { return i18n.resolved; },
        locales: () => i18n.locales(),
        setLocale: (locale: string) => (live() ? i18n.setLocale(locale) : Promise.resolve()),
      });
    }
    const theming = options.services?.theming;
    if (theming) {
      this.ctx.theming = Object.freeze({
        get name() { return theming.name; },
        themes: () => theming.themes(),
        setTheme: (name: string | null) => (live() ? theming.setTheme(name) : Promise.resolve()),
      });
    }
    const states = options.services?.states;
    if (states) {
      this.ctx.states = Object.freeze({
        evaluate: (name: string, value: unknown) => states.evaluate(name, value),
        get: (name: string) => states.get(name),
      });
    }
    options.parent.append(this.element);
  }

  private view(): Window & typeof globalThis {
    return (this.element.ownerDocument.defaultView ?? window) as Window & typeof globalThis;
  }

  private warn(message: string): void {
    this.options.onWarn?.(message);
  }

  /** A localizable STRING value with its `[[key]]` tokens resolved (the value as given is kept for a new locale). */
  private localize(name: string, value: unknown): unknown {
    const def = this.options.manifest.properties[name];
    if (!def?.localizable) return value;
    this.raw[name] = value;
    return typeof value === 'string' ? resolveTokens(value, this.tokens) : value;
  }

  /** Validation against the manifest; unknown or mistyped values are ignored with a warning. */
  private accept(name: string, value: unknown): boolean {
    const def = this.options.manifest.properties[name];
    if (!def) {
      this.warn(`Property "${name}" is not declared in the manifest; the value is ignored`);
      return false;
    }
    if (!valueMatchesBaseType(value, def.baseType)) {
      this.warn(`Property "${name}": the value does not match base type ${def.baseType}; it is ignored`);
      return false;
    }
    return true;
  }

  private applyCss(css: string): void {
    if (typeof CSSStyleSheet !== 'undefined' && 'replaceSync' in CSSStyleSheet.prototype && 'adoptedStyleSheets' in this.root) {
      this.widgetSheet = new CSSStyleSheet();
      try {
        this.widgetSheet.replaceSync(css);
      } catch (e) {
        this.options.onError?.('mount', e);
      }
      this.syncSheets();
    } else if (css) {
      const style = this.element.ownerDocument.createElement('style');
      style.textContent = css;
      this.root.append(style);
    }
  }

  private syncSheets(): void {
    if (!('adoptedStyleSheets' in this.root)) return;
    // Library styles first, so that the widget's own CSS can override them.
    this.root.adoptedStyleSheets = this.widgetSheet ? [...this.adopted, this.widgetSheet] : [...this.adopted];
  }

  private observeResize(cb: (width: number, height: number) => void): void {
    const view = this.view();
    const call = (w: number, h: number): void => { void this.guard('runtime', () => cb(w, h)); };
    if (typeof view.ResizeObserver === 'function') {
      const observer = new view.ResizeObserver((entries) => {
        const box = entries[entries.length - 1]?.contentRect;
        if (box && this.state !== 'destroyed') call(box.width, box.height);
      });
      observer.observe(this.element);
      this.register('resizeObservers', () => observer.disconnect());
    } else {
      const listener = (): void => call(this.element.clientWidth, this.element.clientHeight);
      view.addEventListener('resize', listener);
      this.register('listeners', () => view.removeEventListener('resize', listener));
    }
  }

  private addTimer(id: number): void {
    if (this.timers.has(id)) return;
    this.timers.add(id);
    this.count('timers', 1);
  }

  /** Forgets a timer (fired or cleared); false when it was not a live timer of this host. */
  private dropTimer(id: number): boolean {
    if (!this.timers.delete(id)) return false;
    this.count('timers', -1);
    return true;
  }

  private count(kind: keyof CtxResources, delta: number): void {
    this.own[kind] += delta;
    if (this.shared) this.shared[kind] += delta;
  }

  /** Counts a `ctx` registration; the returned release (idempotent) runs `release` and counts it down. */
  private register(kind: keyof CtxResources, release: () => void): () => void {
    this.count(kind, 1);
    const dispose = (): void => {
      if (!this.disposers.delete(dispose)) return;
      this.count(kind, -1);
      release();
    };
    this.disposers.add(dispose);
    return dispose;
  }

  /** What this widget registered through `ctx` and is still alive (debug counters). */
  get resources(): Readonly<CtxResources> {
    return { ...this.own };
  }

  /** Runs widget code; reports a thrown error or a rejected promise. Returns false on a synchronous error. */
  private guard(phase: WidgetPhase, fn: () => unknown): Promise<boolean> {
    try {
      const result = fn();
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        return Promise.resolve(result).then(() => true, (e: unknown) => { this.options.onError?.(phase, e); return false; });
      }
      return Promise.resolve(true);
    } catch (e) {
      this.options.onError?.(phase, e);
      return Promise.resolve(false);
    }
  }

  get mounted(): boolean { return this.state === 'mounted'; }
  get destroyed(): boolean { return this.state === 'destroyed'; }
  get currentProps(): Readonly<Record<string, unknown>> { return this.props; }

  /** Creates the widget and calls `mount`; resolves true when it mounted without error. */
  async mount(): Promise<boolean> {
    if (this.state !== 'created') return this.state === 'mounted';
    this.state = 'mounting';
    try {
      this.instance = createInstance(this.options.module);
    } catch (e) {
      this.state = 'failed';
      this.options.onError?.('mount', e);
      return false;
    }
    const instance = this.instance;
    const ok = typeof instance.mount === 'function'
      ? await this.guard('mount', () => instance.mount?.(this.root, this.ctx))
      : true;
    // `destroy()` may have run while mount was awaited.
    if ((this.state as HostState) === 'destroyed') return false;
    if (!ok) {
      this.state = 'failed';
      return false;
    }
    // The first update delivers every property, so widgets can render from `update` alone.
    // (Changes made before mount are part of it; the names follow the property order.)
    this.pending.clear();
    for (const name of Object.keys(this.props)) this.pending.add(name);
    this.state = 'mounted';
    await this.flush();
    return true;
  }

  /** Counts an `update` of the current task (the count starts again in the next task); false past the limit. */
  private countUpdate(): boolean {
    this.updatesInTask++;
    if (!this.updateReset) {
      this.updateReset = true;
      nextTask(() => {
        this.updateReset = false;
        this.updatesInTask = 0;
        if (!this.updateOverLimit) this.updateOverLimitTasks = 0;
        this.updateOverLimit = false;
      });
    }
    return this.updatesInTask <= MAX_UPDATES_PER_TASK;
  }

  /**
   * Too many updates in one task (a feedback loop through this widget): the pending properties wait for a new task,
   * so the page stays responsive; when that keeps happening task after task they are dropped. Warned once each.
   */
  private deferUpdates(): void {
    if (!this.updateOverLimit) {
      this.updateOverLimit = true;
      this.updateOverLimitTasks++;
    }
    if (this.updateOverLimitTasks > MAX_UPDATE_TASKS) {
      this.updateOverLimitTasks = 0;
      const names = [...this.pending];
      this.pending.clear();
      if (!this.loopDropped) {
        this.loopDropped = true;
        this.warn(`update was called more than ${MAX_UPDATES_PER_TASK} times per task, task after task (a feedback loop `
          + `through this widget's outputs, bindings or events); the changes of ${names.join(', ')} were dropped`);
      }
      return;
    }
    if (!this.loopDeferred) {
      this.loopDeferred = true;
      this.warn(`update was called more than ${MAX_UPDATES_PER_TASK} times in one task; the next updates wait for a new task`);
    }
    if (this.updateTimer) return;
    this.updateTimer = true;
    nextTask(() => {
      this.updateTimer = false;
      void this.flush();
    });
  }

  /**
   * Changes property values. Calls in the same microtask are batched into one `update` with the names whose value
   * actually changed. Nothing is delivered before `mount` has finished.
   */
  setProps(changed: Record<string, unknown>): void {
    if (this.state === 'destroyed') return;
    for (const [name, value] of Object.entries(changed)) {
      if (!this.accept(name, value)) continue;
      const v = this.localize(name, value);
      if (Object.prototype.hasOwnProperty.call(this.props, name) && sameValue(this.props[name], v)) continue;
      this.props[name] = v;
      this.pending.add(name);
    }
    if (this.pending.size > 0 && this.state === 'mounted' && !this.flushScheduled) {
      this.flushScheduled = true;
      queueMicrotask(() => {
        this.flushScheduled = false;
        void this.flush();
      });
    }
  }

  private async flush(): Promise<void> {
    if (this.updating || this.state !== 'mounted') return;
    this.updating = true;
    try {
      while (this.pending.size > 0 && this.state === 'mounted') {
        if (!this.countUpdate()) {
          this.deferUpdates();
          break;
        }
        const names = [...this.pending];
        this.pending.clear();
        const instance = this.instance;
        if (instance && typeof instance.update === 'function') {
          await this.guard('update', () => instance.update?.(names, { ...this.props }, this.ctx));
        }
      }
    } finally {
      this.updating = false;
    }
  }

  /** Calls a service of the widget; resolves its return value (undefined on error, which is reported). */
  async invoke(service: string, args: unknown): Promise<unknown> {
    if (this.state !== 'mounted' || !this.instance) {
      this.options.onError?.('invoke', new Error(`Service "${service}" called while the widget is not mounted`));
      return undefined;
    }
    if (!this.options.manifest.services.includes(service)) this.warn(`Service "${service}" is not declared in the manifest`);
    const instance = this.instance;
    if (typeof instance.invoke !== 'function') {
      this.options.onError?.('invoke', new Error('The widget has no invoke(service, args, ctx) method'));
      return undefined;
    }
    let result: unknown;
    await this.guard('invoke', () => {
      result = instance.invoke?.(service, args, this.ctx);
      return result;
    });
    return result instanceof Promise ? result.catch(() => undefined) : result;
  }

  /**
   * A new locale of the host (docs/presentation.md, "The locale of a page"), without remounting: `ctx.locale` and `ctx.t` follow it, the
   * localizable properties are resolved again and `update` gets the ones whose text changed, then the optional
   * `localeChanged(locale)` is called. Resolves when the widget has seen both.
   */
  async setLocale(locale: string, tokens: Record<string, string>): Promise<void> {
    if (this.state === 'destroyed') return;
    this.tokens = tokens;
    this.ctx.locale = locale;
    for (const [name, value] of Object.entries(this.raw)) {
      const text = typeof value === 'string' ? resolveTokens(value, tokens) : value;
      if (sameValue(this.props[name], text)) continue;
      this.props[name] = text;
      this.pending.add(name);
    }
    if (this.state !== 'mounted') return;
    await this.flush();
    const instance = this.instance;
    if (this.state === 'mounted' && instance && typeof instance.localeChanged === 'function') {
      await this.guard('update', () => instance.localeChanged?.(locale));
    }
  }

  /** A new theme (docs/presentation.md, "How a theme is chosen"), without remounting: `ctx.theme` is replaced, then `themeChanged(theme)`. */
  async setTheme(theme: Record<string, string>): Promise<void> {
    if (this.state === 'destroyed') return;
    this.ctx.theme = { ...theme };
    const instance = this.instance;
    if (this.state === 'mounted' && instance && typeof instance.themeChanged === 'function') {
      await this.guard('update', () => instance.themeChanged?.({ ...theme }));
    }
  }

  /** The host's state definitions changed (an addition): calls the optional `statesChanged()`. */
  async statesChanged(): Promise<void> {
    const instance = this.instance;
    if (this.state === 'mounted' && instance && typeof instance.statesChanged === 'function') {
      await this.guard('update', () => instance.statesChanged?.());
    }
  }

  /** The current `ctx.locale` and `ctx.theme` (tests, diagnostics). */
  get context(): Readonly<Pick<WidgetContext, 'locale' | 'theme'>> {
    return { locale: this.ctx.locale, theme: this.ctx.theme };
  }

  /** Calls `destroy()`, then releases observers, timers and the element, even if `destroy()` throws. */
  destroy(): void {
    if (this.state === 'destroyed') return;
    const instance = this.instance;
    const wasStarted = this.state === 'mounted' || this.state === 'mounting' || this.state === 'failed';
    this.state = 'destroyed';
    try {
      if (wasStarted && instance && typeof instance.destroy === 'function') {
        const result = instance.destroy();
        if (result && typeof (result as Promise<unknown>).then === 'function') {
          Promise.resolve(result).catch((e: unknown) => this.options.onError?.('destroy', e));
        }
      }
    } catch (e) {
      this.options.onError?.('destroy', e);
    } finally {
      for (const dispose of [...this.disposers]) {
        try { dispose(); } catch { /* observers never throw on disconnect; be safe anyway */ }
      }
      this.disposers.clear();
      const view = this.view();
      for (const id of [...this.timers]) {
        this.dropTimer(id);
        view.clearTimeout(id);
        view.clearInterval(id);
      }
      this.pending.clear();
      this.element.remove();
    }
  }
}
