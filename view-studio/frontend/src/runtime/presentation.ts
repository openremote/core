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
 * Localization, themes and state definitions of one host (docs/presentation.md): the view host, a single
 * `<or-view-runtime>`, or the builder canvas each have one `Presentation`.
 *
 * - `Localizer`: the locale, the effective token map (`GET /localization/effective`, ETag kept in memory per
 *   locale) and the realm's locales; listeners are awaited, so `setLocale` resolves when every widget has its texts.
 * - `StateCatalog`: `GET /states?full=true` once, again when a name is asked for that is unknown (at most
 *   once per 30 s); `evaluate` is synchronous.
 * - `ThemeCatalog`: themes by name (cached), the realm default, the list, and the user's override
 *   (`localStorage` `view-studio:theme:<realm>`).
 * - The theme of an instance is decided by `rootTheme` (the host root: preview, override, own, realm default, none)
 *   or `pageTheme` (a page in a layout: the layout's, or with `useLayoutTheme: false` its own or the realm default).
 *
 * Every read fails quietly: without the endpoints (an older server) texts show their keys, no theme is applied and
 * no state formatting happens. Nothing here logs a token or puts it into a URL.
 */
import { resolveTokens, type I18nContext, type StatesContext, type ThemingContext, type WidgetServices } from '../core/widget-host.js';
import { evaluateState, normalizeStateDefinitions, type StateDefinition, type StateResult } from '../core/states.js';
import { sanitizeTokens } from '../core/theme-tokens.js';
import type { EffectiveLocalization, ThemeRef, ThemeSummary } from '../core/types.js';
import { presentationOf, type PresentationBackend, type RuntimeBackend } from './backend.js';
import { CycleGuard } from './cycle-guard.js';

/** Locale ids (docs/presentation.md, "Layers and lookup"): `default`, or language, optional script, optional region. */
export const LOCALE_ID = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-[A-Z]{2})?$/;

/** The smallest part of `Storage` that is used (tests pass a map). */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** `localStorage`, or undefined where it is not available (private mode, sandboxed frames). */
export function browserStorage(): StorageLike | undefined {
  try {
    const s = (globalThis as { localStorage?: StorageLike }).localStorage;
    return s ?? undefined;
  } catch {
    return undefined;
  }
}

function read(storage: StorageLike | null | undefined, key: string): string | undefined {
  try {
    return storage?.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

function write(storage: StorageLike | null | undefined, key: string, value: string | null): void {
  try {
    if (value === null) storage?.removeItem(key);
    else storage?.setItem(key, value);
  } catch {
    // Storage full or blocked: the choice lasts for this page only.
  }
}

export const localeStorageKey = (realm: string): string => `view-studio:locale:${realm}`;
export const themeStorageKey = (realm: string): string => `view-studio:theme:${realm}`;

/**
 * A locale id in the contract's form, from a browser or user value (`en-us`, `tr_TR`, `zh-Hant-TW`, `en-US-u-ca-x`);
 * undefined when it cannot be one. `default` stays `default`.
 */
export function normalizeLocale(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const v = value.trim();
  if (v === 'default') return v;
  const parts = v.split(/[-_]/);
  const lang = (parts[0] ?? '').toLowerCase();
  if (!/^[a-z]{2,3}$/.test(lang)) return undefined;
  let out = lang;
  let i = 1;
  const script = parts[i];
  if (script && /^[a-zA-Z]{4}$/.test(script)) {
    out += `-${script[0]?.toUpperCase()}${script.slice(1).toLowerCase()}`;
    i++;
  }
  const region = parts[i];
  if (region && /^[a-zA-Z]{2}$/.test(region)) out += `-${region.toUpperCase()}`;
  return LOCALE_ID.test(out) ? out : undefined;
}

export interface InitialLocaleInput {
  realm: string;
  /** `?lang=` of the run page (a reserved key of the hash query). */
  lang?: string | undefined;
  storage?: StorageLike | null | undefined;
  /** The Manager's current language when embedded (`manager.language`). */
  managerLanguage?: string | undefined;
  /** The browser's language (`navigator.language`). */
  browserLanguage?: string | undefined;
}

/** The Manager's language when the studio runs inside it: `manager.language` of the page, if there is one. */
export function managerLanguage(): string | undefined {
  try {
    const m = (globalThis as { manager?: { language?: unknown } }).manager;
    return typeof m?.language === 'string' ? m.language : undefined;
  } catch {
    return undefined;
  }
}

/** The first locale of docs/presentation.md, "The locale of a page": `?lang=`, `localStorage`, the Manager's language, the browser's, `default`. */
export function initialLocale(input: InitialLocaleInput): string {
  const candidates = [input.lang, read(input.storage, localeStorageKey(input.realm)), input.managerLanguage, input.browserLanguage];
  for (const c of candidates) {
    const id = normalizeLocale(c);
    if (id) return id;
  }
  return 'default';
}

type Listener = () => void | Promise<void>;

async function notify(listeners: Iterable<Listener>, what: string): Promise<void> {
  await Promise.all([...listeners].map(async (l) => {
    try {
      await l();
    } catch (e) {
      console.warn(`[view-studio] ${what} listener failed`, e);
    }
  }));
}

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'failed';

/** Localization of a host (docs/presentation.md, "The locale of a page"). */
export class Localizer {
  private requested = 'default';
  private resolvedValue = 'default';
  private map: Record<string, string> = {};
  private list: string[] = ['default'];
  private readonly cache = new Map<string, { etag?: string; value: EffectiveLocalization }>();
  private readonly listeners = new Set<Listener>();
  private seq = 0;
  private readonly guard = new CycleGuard('localizer');
  status: LoadStatus = 'idle';
  /** Requests made and answers 304 (diagnostics). */
  readonly counts = { requests: 0, notModified: 0 };

  constructor(private readonly backend: PresentationBackend, private readonly realm: string,
    private readonly storage?: StorageLike | null) {}

  /** The requested locale (for example `tr-TR`, or `default`). */
  get locale(): string { return this.requested; }
  /** The most specific language row that exists for it (`tr-TR`, `tr` or `default`). */
  get resolved(): string { return this.resolvedValue; }
  /** The effective token map (a copy is not made: treat it as read-only). */
  get tokens(): Readonly<Record<string, string>> { return this.map; }
  /** The realm's locales (`default` first). */
  locales(): string[] { return [...this.list]; }

  /** A text by key (`[[key]]` accepted); unknown: `fallback`, else the key without brackets. */
  t(key: string, fallback?: string): string {
    const k = key.startsWith('[[') && key.endsWith(']]') ? key.slice(2, -2) : key;
    return Object.prototype.hasOwnProperty.call(this.map, k) ? this.map[k] as string : (fallback ?? k);
  }

  /** Every `[[key]]` of a text resolved (an unknown key renders as the key). */
  resolve(text: string): string {
    return resolveTokens(text, this.map);
  }

  /**
   * Loads the effective map of `locale` (304: the cached map) and makes it current; listeners are not called.
   * A failed request keeps the locale with an empty map (texts show their keys). False when a newer call won.
   */
  async load(locale: string): Promise<boolean> {
    const id = normalizeLocale(locale) ?? 'default';
    const seq = ++this.seq;
    this.status = 'loading';
    const cached = this.cache.get(id);
    try {
      this.counts.requests++;
      const r = await this.backend.effectiveLocalization(id, cached?.etag);
      if (seq !== this.seq) return false;
      let value: EffectiveLocalization | undefined;
      if (r.status === 304 && cached) {
        this.counts.notModified++;
        value = cached.value;
      } else if (r.body) {
        value = r.body;
        this.cache.set(id, r.etag ? { etag: r.etag, value } : { value });
      }
      this.requested = id;
      this.resolvedValue = value?.resolved ?? 'default';
      this.map = value?.tokens ?? {};
      if (value && value.locales.length > 0) this.list = value.locales.includes('default') ? [...value.locales] : ['default', ...value.locales];
      this.status = value ? 'ready' : 'failed';
    } catch {
      if (seq !== this.seq) return false;
      this.requested = id;
      this.resolvedValue = cached?.value.resolved ?? 'default';
      this.map = cached?.value.tokens ?? {};
      this.status = 'failed';
    }
    return true;
  }

  /**
   * Switches the host to `locale` (`persist`: stored in `localStorage` for the realm, the default); resolves when
   * every listener (every instance of the host) has applied it. Rejects for an id that is not a locale id.
   */
  async setLocale(locale: string, options: { persist?: boolean } = {}): Promise<void> {
    const id = normalizeLocale(locale);
    if (!id) throw new Error(`"${String(locale)}" is not a locale id`);
    if (!this.guard.allow(`locale ${id}`)) return;
    if (options.persist !== false) write(this.storage, localeStorageKey(this.realm), id);
    if (!(await this.load(id))) return;
    await notify(this.listeners, 'locale');
  }

  /** Called after every switch (awaited); returns the unsubscribe function. */
  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Change listeners registered now (debug counters). */
  get listenerCount(): number {
    return this.listeners.size;
  }
}

export const STATE_RELOAD_MS = 30_000;

/** The state definitions of a host (docs/presentation.md, "Evaluation"). */
export class StateCatalog {
  private defs = new Map<string, StateDefinition>();
  private etag: string | undefined;
  private signature = '';
  private lastLoad = Number.NEGATIVE_INFINITY;
  private loading: Promise<void> | undefined;
  private readonly listeners = new Set<Listener>();
  status: LoadStatus = 'idle';
  readonly counts = { requests: 0, notModified: 0 };

  constructor(private readonly backend: PresentationBackend, private readonly now: () => number = () => Date.now()) {}

  /** Loads (or revalidates) the definitions; concurrent calls share one request. Listeners run when they changed. */
  load(): Promise<void> {
    this.loading ??= this.fetch().finally(() => { this.loading = undefined; });
    return this.loading;
  }

  private async fetch(): Promise<void> {
    this.lastLoad = this.now();
    if (this.status === 'idle') this.status = 'loading';
    try {
      this.counts.requests++;
      const r = await this.backend.stateDefinitions(this.etag);
      if (r.status === 304) {
        this.counts.notModified++;
        this.status = 'ready';
        return;
      }
      if (r.etag) this.etag = r.etag;
      const list = normalizeStateDefinitions(r.body);
      this.status = 'ready';
      const signature = JSON.stringify(list);
      if (signature === this.signature) return;
      const first = this.signature === '' && this.defs.size === 0;
      this.signature = signature;
      this.defs = new Map(list.map((d) => [d.name, d]));
      if (!first) await notify(this.listeners, 'states');
    } catch {
      if (this.status !== 'ready') this.status = 'failed';
    }
  }

  /** A definition by name; an unknown name starts a reload (at most once per 30 s). */
  get(name: string): StateDefinition | undefined {
    const d = this.defs.get(name);
    if (!d && name && this.status !== 'idle' && !this.loading && this.now() - this.lastLoad >= STATE_RELOAD_MS) void this.load();
    return d;
  }

  /** The formatting of `value` by the named definition; `label` resolves `[[key]]` labels. */
  evaluate(name: string, value: unknown, label?: (text: string) => string): StateResult | undefined {
    const r = evaluateState(this.get(name), value);
    if (r?.label !== undefined && label) r.label = label(r.label);
    return r;
  }

  names(): string[] { return [...this.defs.keys()].sort(); }
  get size(): number { return this.defs.size; }

  /** Called after a reload that changed the definitions (awaited); returns the unsubscribe function. */
  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Change listeners registered now (debug counters). */
  get listenerCount(): number {
    return this.listeners.size;
  }
}

/** The realm's themes (docs/presentation.md, "How a theme is chosen"): by name (cached), the realm default, the list, the user's override. */
export class ThemeCatalog {
  private readonly byName = new Map<string, Promise<ThemeRef | undefined>>();
  private defaultTheme: Promise<ThemeRef | undefined> | undefined;
  private listing: Promise<ThemeSummary[]> | undefined;

  constructor(private readonly backend: PresentationBackend, private readonly realm: string,
    private readonly storage?: StorageLike | null) {}

  /** The user's override (a theme name) or null. */
  get override(): string | null {
    return read(this.storage, themeStorageKey(this.realm)) ?? null;
  }

  setOverride(name: string | null): void {
    write(this.storage, themeStorageKey(this.realm), name && name.trim() ? name.trim() : null);
  }

  /** A theme by name; undefined when it does not exist or cannot be read (a failed read is tried again later). */
  theme(name: string): Promise<ThemeRef | undefined> {
    let p = this.byName.get(name);
    if (!p) {
      p = this.backend.themeByName(name).then((t) => t, (e: unknown) => {
        if ((e as { status?: number }).status !== 404) this.byName.delete(name);
        return undefined;
      });
      this.byName.set(name, p);
    }
    return p;
  }

  /** The realm default (read once per host). */
  realmDefault(): Promise<ThemeRef | undefined> {
    this.defaultTheme ??= this.backend.defaultTheme().catch(() => undefined);
    return this.defaultTheme;
  }

  /** The realm's themes (read once per host; failure: an empty list, tried again on the next call). */
  list(): Promise<ThemeSummary[]> {
    if (!this.listing) {
      const p = this.backend.listThemes().catch(() => {
        if (this.listing === p) this.listing = undefined;
        return [] as ThemeSummary[];
      });
      this.listing = p;
    }
    return this.listing;
  }

  /** Forgets the cached themes (a theme was saved; the theme editor's preview). */
  invalidate(): void {
    this.byName.clear();
    this.defaultTheme = undefined;
    this.listing = undefined;
  }
}

/** Where the theme of an instance comes from (debug panel). */
export type ThemeSource = 'preview' | 'override' | 'view' | 'layout' | 'realm default' | 'none';

/** The theme of an instance: its name (null for none or an unsaved preview), source and token map. */
export interface ThemeInfo {
  name: string | null;
  source: ThemeSource;
  tokens: Record<string, string>;
}

/** What an instance does with its theme: `apply` writes the tokens on its `.vs-view` (false: inherited). */
export interface InstanceTheme {
  info: ThemeInfo;
  apply: boolean;
}

/**
 * A theme forced from outside (docs/presentation.md, "The theme editor" and "Builder warnings": the builder's "Preview theme", the theme editor's live
 * preview): a stored theme by name, or a token map (unsaved). It wins over the user's override; not stored.
 */
export type ThemeOverride = { name: string } | { tokens: Record<string, string>; name?: string };

/** What decides a theme: the view's own theme (short form) or its id, and for pages `useLayoutTheme`. */
export interface ThemedView {
  theme?: ThemeRef | undefined;
  themeId?: string | undefined;
  useLayoutTheme?: boolean | undefined;
}

export const NO_THEME: ThemeInfo = Object.freeze({ name: null, source: 'none', tokens: Object.freeze({}) as Record<string, string> }) as ThemeInfo;

const info = (theme: ThemeRef, source: ThemeSource): ThemeInfo => ({ name: theme.name, source, tokens: sanitizeTokens(theme.tokens) });

export interface PresentationOptions {
  backend: RuntimeBackend;
  realm: string;
  /** `?lang=` of the run page. */
  lang?: string | undefined;
  /** Default: `localStorage`; `null`: nothing is stored. */
  storage?: StorageLike | null;
  /** Default: `manager.language` of the page. */
  managerLanguage?: string | undefined;
  /** Default: `navigator.language`. */
  browserLanguage?: string | undefined;
  /** `Date.now` (tests). */
  now?: () => number;
}

export interface PresentationDiagnostics {
  locale: { requested: string; resolved: string; status: LoadStatus; keys: number; locales: string[] };
  theme: { name: string | null; source: ThemeSource; tokens: number };
  states: { status: LoadStatus; count: number; names: string[] };
}

/** Localization, themes and states of one host (see the module comment). */
export class Presentation {
  readonly localizer: Localizer;
  readonly states: StateCatalog;
  readonly themes: ThemeCatalog;
  readonly backend: PresentationBackend;
  private readonly storage: StorageLike | null | undefined;
  private readonly realm: string;
  private initial: string;
  private started: Promise<void> | undefined;
  private readonly themeListeners = new Set<Listener>();
  private readonly guard = new CycleGuard('presentation');
  /** The theme of the host root as last applied (`ctx.theming.name`, debug panel). */
  root: ThemeInfo = NO_THEME;
  /** The external override (`themeOverride` of the runtime and the host; the builder's preview). */
  preview: ThemeOverride | null = null;

  constructor(options: PresentationOptions) {
    this.backend = presentationOf(options.backend);
    const storage = options.storage === undefined ? browserStorage() : options.storage;
    this.storage = storage;
    this.realm = options.realm;
    this.localizer = new Localizer(this.backend, options.realm, storage);
    this.states = new StateCatalog(this.backend, options.now);
    this.themes = new ThemeCatalog(this.backend, options.realm, storage);
    this.initial = initialLocale({
      realm: options.realm,
      lang: options.lang,
      storage,
      managerLanguage: options.managerLanguage ?? managerLanguage(),
      browserLanguage: options.browserLanguage ?? (globalThis as { navigator?: { language?: string } }).navigator?.language,
    });
  }

  /** The first locale (before `ready`) and the current one after it. */
  get initialLocale(): string { return this.initial; }

  /**
   * Switches the locale of the host; before the first load it replaces the initial locale (so that an external
   * choice, the builder's "Preview language", is not overwritten by the first load). `persist: false` for previews.
   */
  async setLocale(locale: string, options: { persist?: boolean } = {}): Promise<void> {
    const id = normalizeLocale(locale);
    if (!id) throw new Error(`"${String(locale)}" is not a locale id`);
    if (!this.started) {
      this.initial = id;
      if (options.persist !== false) write(this.storage, localeStorageKey(this.realm), id);
      return;
    }
    await this.started;
    await this.localizer.setLocale(id, options);
  }

  /** The first load (texts of the initial locale and the state definitions, in parallel); never rejects. */
  ready(): Promise<void> {
    this.started ??= Promise.all([this.localizer.load(this.initial), this.states.load()]).then(() => undefined, () => undefined);
    return this.started;
  }

  /**
   * The theme of the host root (docs/presentation.md, "How a theme is chosen"): the preview override; the user's override when that theme
   * exists (not with `userOverride: false`: the builder canvas shows the view's own look); the view's own theme;
   * the realm default; none.
   */
  async rootTheme(view: ThemedView, options: { userOverride?: boolean } = {}): Promise<ThemeInfo> {
    const preview = this.preview;
    if (preview) {
      if ('tokens' in preview) return { name: preview.name ?? null, source: 'preview', tokens: sanitizeTokens(preview.tokens) };
      const t = await this.themes.theme(preview.name);
      if (t) return info(t, 'preview');
    }
    const override = options.userOverride === false ? null : this.themes.override;
    if (override) {
      const t = await this.themes.theme(override);
      if (t) return info(t, 'override');
    }
    const own = await this.ownTheme(view);
    if (own) return own;
    const d = await this.themes.realmDefault();
    return d ? info(d, 'realm default') : NO_THEME;
  }

  /**
   * The theme of a page in a layout: the layout's (inherited, nothing applied) unless `useLayoutTheme` is false;
   * then its own theme or the realm default, applied on the page.
   */
  async pageTheme(view: ThemedView, layout: ThemeInfo): Promise<InstanceTheme> {
    if (view.useLayoutTheme !== false) return { info: { name: layout.name, source: 'layout', tokens: { ...layout.tokens } }, apply: false };
    const own = await this.ownTheme(view);
    if (own) return { info: own, apply: true };
    const d = await this.themes.realmDefault();
    return { info: d ? info(d, 'realm default') : NO_THEME, apply: true };
  }

  private async ownTheme(view: ThemedView): Promise<ThemeInfo | undefined> {
    if (view.theme && typeof view.theme.name === 'string') return info(view.theme, 'view');
    if (view.themeId) {
      const t = await this.backend.themeById?.(view.themeId).catch(() => undefined);
      if (t) return info(t, 'view');
    }
    return undefined;
  }

  /** Stores (or removes) the user's override and asks the host root to apply it. */
  async setThemeOverride(name: string | null): Promise<void> {
    this.themes.setOverride(name);
    await this.themeChanged();
  }

  /** Sets (or clears) the external preview override and asks the host root to apply it. */
  async setPreview(override: ThemeOverride | null): Promise<void> {
    this.preview = override;
    await this.themeChanged();
  }

  /** Asks the host root to resolve its theme again (listeners are awaited). */
  themeChanged(): Promise<void> {
    if (!this.guard.allow('theme change')) return Promise.resolve();
    return notify(this.themeListeners, 'theme');
  }

  /** The host root listens: it resolves its theme again and applies it. */
  onThemeChange(listener: Listener): () => void {
    this.themeListeners.add(listener);
    return () => { this.themeListeners.delete(listener); };
  }

  /** Listeners of the locale, the state definitions and the theme registered now (debug counters). */
  listenerCounts(): { locale: number; states: number; theme: number } {
    return { locale: this.localizer.listenerCount, states: this.states.listenerCount, theme: this.themeListeners.size };
  }

  /** `ctx.i18n`, `ctx.theming`, `ctx.states` for the widgets of the host. */
  services(): Required<Pick<WidgetServices, 'i18n' | 'theming' | 'states'>> {
    const loc = this.localizer;
    const i18n: I18nContext = {
      get locale() { return loc.locale; },
      get resolved() { return loc.resolved; },
      locales: () => loc.locales(),
      setLocale: (locale: string) => loc.setLocale(locale),
    };
    const self = this;
    const theming: ThemingContext = {
      get name() { return self.root.name; },
      themes: async () => (await this.themes.list()).map((t) => ({ name: t.name, displayName: t.displayName || t.name })),
      setTheme: (name: string | null) => this.setThemeOverride(name),
    };
    const states: StatesContext = {
      evaluate: (name: string, value: unknown) => this.states.evaluate(name, value, (s) => loc.resolve(s)),
      get: (name: string) => this.states.get(name),
    };
    return { i18n, theming, states };
  }

  diagnostics(theme: ThemeInfo = this.root): PresentationDiagnostics {
    const loc = this.localizer;
    return {
      locale: { requested: loc.locale, resolved: loc.resolved, status: loc.status, keys: Object.keys(loc.tokens).length, locales: loc.locales() },
      theme: { name: theme.name, source: theme.source, tokens: Object.keys(theme.tokens).length },
      states: { status: this.states.status, count: this.states.size, names: this.states.names() },
    };
  }
}

/** A locale for `Intl` and `ctx.locale`: `default` is not one, the session's (browser) locale stands in. */
export function intlLocale(locale: string, fallback: string | undefined): string {
  if (locale !== 'default') return locale;
  return normalizeLocale(fallback) ?? 'en';
}
