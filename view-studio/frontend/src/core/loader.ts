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
 * Library and widget module loading (docs/widgets.md, "Libraries").
 *
 * `import` cannot send a bearer token, so library sources are fetched with the token (page side) or received by
 * `postMessage` (sandbox side), turned into blob URLs, and widget code is rewritten so that every bare specifier
 * that the import map knows points at such a blob URL. A document level import map is not used because it cannot
 * change after the first module load.
 *
 * This module never touches the token itself: the page side passes a `LibraryFetcher` (implemented by `api.ts`).
 */
import { isMemberAccess, isPunct, isWord, tokenize, type Token } from './js-lexer.js';
import type { ImportMap } from './types.js';

// ---------------------------------------------------------------------------------------------------------------
// Specifier scanning (mirrors ImportScanner.java on the server)

export type SpecifierKind = 'bare' | 'relative' | 'absolute' | 'url';
export type SpecifierForm = 'static' | 'side-effect' | 'export-from' | 'dynamic';

export interface ModuleSpecifier {
  value: string;
  kind: SpecifierKind;
  form: SpecifierForm;
  /** 1-based line of the literal. */
  line: number;
  /** Offsets of the literal token in the source, quotes included. */
  start: number;
  end: number;
}

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

export function classifySpecifier(specifier: string): SpecifierKind {
  if (specifier.startsWith('./') || specifier.startsWith('../') || specifier === '.' || specifier === '..') {
    return 'relative';
  }
  if (specifier.startsWith('//')) return 'url';
  if (specifier.startsWith('/')) return 'absolute';
  if (SCHEME.test(specifier)) return 'url';
  return 'bare';
}

/**
 * All module specifiers in source order. Recognised forms (the same four as the server's publish check): static
 * `import x from 'm'`, side effect `import 'm'`, `export ... from 'm'`, dynamic `import('m')` with a string literal
 * (or a template literal without substitutions). Words inside comments, strings, templates and regexes are ignored.
 */
export function scanSpecifiers(code: string, tokens: readonly Token[] = tokenize(code)): ModuleSpecifier[] {
  const out: ModuleSpecifier[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const k = tokens[i];
    if (!k || k.type !== 'word' || isMemberAccess(tokens, i)) continue;
    if (k.text === 'import') importAt(tokens, i, out);
    else if (k.text === 'export') exportFromAt(tokens, i, out);
  }
  return out;
}

function spec(token: Token, form: SpecifierForm): ModuleSpecifier {
  const value = token.value ?? '';
  return { value, kind: classifySpecifier(value), form, line: token.line, start: token.start, end: token.end };
}

function importAt(t: readonly Token[], i: number, out: ModuleSpecifier[]): void {
  const next = t[i + 1];
  if (!next) return;
  if (next.type === 'punct' && next.text === '(') {
    const arg = t[i + 2];
    const after = t[i + 3];
    if (arg && arg.value !== undefined && (arg.type === 'string' || arg.type === 'template') && after
      && after.type === 'punct' && (after.text === ')' || after.text === ',')) {
      out.push(spec(arg, 'dynamic'));
    }
    return;
  }
  if (next.type === 'string') {
    out.push(spec(next, 'side-effect'));
    return;
  }
  // Static import: an import clause of words, '*', ',' and braces (strings allowed inside braces), then 'from'.
  let depth = 0;
  for (let j = i + 1; j < t.length; j++) {
    const k = t[j];
    if (!k) return;
    if (k.type === 'word') {
      const s = t[j + 1];
      if (depth === 0 && k.text === 'from' && j > i + 1 && s && s.type === 'string') {
        out.push(spec(s, 'static'));
        return;
      }
    } else if (k.type === 'punct' && k.text === '{') {
      depth++;
    } else if (k.type === 'punct' && k.text === '}') {
      if (--depth < 0) return;
    } else if (!((k.type === 'punct' && (k.text === '*' || k.text === ',')) || (depth > 0 && k.type === 'string'))) {
      return;
    }
  }
}

function exportFromAt(t: readonly Token[], i: number, out: ModuleSpecifier[]): void {
  let j = i + 1;
  if (isPunct(t, j, '*')) {
    j++;
    if (isWord(t, j, 'as')) {
      const name = t[j + 1];
      if (!name || !(name.type === 'word' || name.type === 'string')) return;
      j += 2;
    }
  } else {
    const list = exportList(t, j);
    if (!list) return;
    j = list.end;
  }
  const s = t[j + 1];
  if (isWord(t, j, 'from') && s && s.type === 'string') out.push(spec(s, 'export-from'));
}

interface ExportList { exported: Set<string>; end: number }

function exportList(t: readonly Token[], start: number): ExportList | null {
  if (!isPunct(t, start, '{')) return null;
  const exported = new Set<string>();
  let j = start + 1;
  for (;;) {
    const k = t[j];
    if (!k) return null;
    if (k.type === 'punct' && k.text === '}') return { exported, end: j + 1 };
    if (!(k.type === 'word' || k.type === 'string')) return null;
    let name = k.type === 'word' ? k.text : (k.value ?? '');
    j++;
    if (isWord(t, j, 'as')) {
      const alias = t[j + 1];
      if (!alias || !(alias.type === 'word' || alias.type === 'string')) return null;
      name = alias.type === 'word' ? alias.text : (alias.value ?? '');
      j += 2;
    }
    exported.add(name);
    if (isPunct(t, j, ',')) j++;
    else if (!isPunct(t, j, '}')) return null;
  }
}

/** `export default ...` or an export list that exports `default` (same rule as the server). */
export function hasDefaultExport(code: string): boolean {
  const t = tokenize(code);
  for (let i = 0; i < t.length; i++) {
    if (!isWord(t, i, 'export') || isMemberAccess(t, i)) continue;
    if (isWord(t, i + 1, 'default')) return true;
    const list = exportList(t, i + 1);
    if (list && list.exported.has('default')) return true;
  }
  return false;
}

/** `export const manifest` or an export list without `from` that exports `manifest` (same rule as the server). */
export function hasManifestExport(code: string): boolean {
  const t = tokenize(code);
  for (let i = 0; i < t.length; i++) {
    if (!isWord(t, i, 'export') || isMemberAccess(t, i)) continue;
    if (isWord(t, i + 1, 'const') && isWord(t, i + 2, 'manifest')) return true;
    const list = exportList(t, i + 1);
    if (list && !isWord(t, list.end, 'from') && list.exported.has('manifest')) return true;
  }
  return false;
}

/** String literal arguments of `useStyle('name')` calls (to know which CSS libraries a widget asks for). */
export function scanUseStyle(code: string, tokens: readonly Token[] = tokenize(code)): string[] {
  const names = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    const arg = tokens[i + 2];
    if (isWord(tokens, i, 'useStyle') && isPunct(tokens, i + 1, '(') && arg && arg.type === 'string'
      && isPunct(tokens, i + 3, ')') && arg.value) {
      names.add(arg.value);
    }
  }
  return [...names];
}

// ---------------------------------------------------------------------------------------------------------------
// Rewriting

export interface ImportProblem {
  specifier: string;
  line: number;
  message: string;
}

export interface RewriteResult {
  code: string;
  problems: ImportProblem[];
  /** Bare specifiers that were rewritten, in order of first use. */
  used: string[];
}

/**
 * Replaces every bare specifier for which `resolve` returns a URL by that URL (as a JSON string literal, so line
 * numbers stay the same). Unknown bare specifiers and relative, absolute or URL specifiers are reported as problems
 * (a widget is a single module, as on the server) and left unchanged. Everything else is byte identical.
 */
export function rewriteSpecifiers(code: string, resolve: (bare: string) => string | undefined,
  specifiers: readonly ModuleSpecifier[] = scanSpecifiers(code)): RewriteResult {
  const problems: ImportProblem[] = [];
  const used: string[] = [];
  const parts: string[] = [];
  let last = 0;
  for (const s of specifiers) {
    if (s.kind !== 'bare') {
      problems.push({ specifier: s.value, line: s.line,
        message: `Import "${s.value}" is not allowed: a widget is a single module and may only import libraries by name` });
      continue;
    }
    const url = resolve(s.value);
    if (url === undefined) {
      problems.push({ specifier: s.value, line: s.line,
        message: `Unknown import "${s.value}": no ES module library with this name is uploaded` });
      continue;
    }
    if (!used.includes(s.value)) used.push(s.value);
    parts.push(code.substring(last, s.start), JSON.stringify(url));
    last = s.end;
  }
  parts.push(code.substring(last));
  return { code: parts.join(''), problems, used };
}

/** Error raised when a module cannot be prepared (unknown or forbidden imports); `problems` lists all of them. */
export class ModuleImportError extends Error {
  readonly problems: ImportProblem[];
  constructor(problems: ImportProblem[]) {
    super(problems.map((p) => (p.line > 0 ? `line ${p.line}: ${p.message}` : p.message)).join('\n'));
    this.name = 'ModuleImportError';
    this.problems = problems;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Module loader (used in the sandbox frame and in the page runtime)

/** Where library sources come from: postMessage data in the frame, token fetches in the page. */
export interface LibrarySourceProvider {
  /** Source of an ESM library by its import map key (`echarts`, `echarts@5.5.0`); undefined if unknown. */
  importSource(name: string): Promise<string | undefined> | string | undefined;
  styleSource(name: string): Promise<string | undefined> | string | undefined;
  scriptSource(name: string): Promise<string | undefined> | string | undefined;
}

/** Hooks that make the loader testable outside a browser. */
export interface LoaderEnvironment {
  createObjectUrl(text: string, type: string): string;
  revokeObjectUrl(url: string): void;
  importModule(url: string): Promise<unknown>;
  runClassicScript(url: string): Promise<void>;
  createStyleSheet(text: string): CSSStyleSheet | undefined;
}

export function browserLoaderEnvironment(doc: Document = document): LoaderEnvironment {
  return {
    createObjectUrl: (text, type) => URL.createObjectURL(new Blob([text], { type })),
    revokeObjectUrl: (url) => URL.revokeObjectURL(url),
    importModule: (url) => import(/* @vite-ignore */ url) as Promise<unknown>,
    runClassicScript: (url) => new Promise<void>((resolve, reject) => {
      const el = doc.createElement('script');
      el.src = url;
      el.onload = () => resolve();
      el.onerror = () => reject(new Error('script failed to load'));
      doc.head.append(el);
    }),
    createStyleSheet: (text) => {
      if (typeof CSSStyleSheet === 'undefined' || !('replaceSync' in CSSStyleSheet.prototype)) return undefined;
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(text);
      return sheet;
    },
  };
}

export interface ImportWidgetOptions {
  /** Applied to the widget code before the specifiers are rewritten (the sandbox inserts loop guards here). */
  transform?: (code: string) => string;
  /** Receives the blob URL of the widget module (the frame maps it to "widget.js" in stack traces). */
  onModuleUrl?: (url: string) => void;
}

export class ModuleLoader {
  private readonly libraryUrls = new Map<string, Promise<string>>();
  private readonly styles = new Map<string, CSSStyleSheet>();
  private readonly styleTexts = new Map<string, string>();
  private readonly scripts = new Map<string, Promise<void>>();
  private readonly blobUrls: string[] = [];

  constructor(private provider: LibrarySourceProvider, private readonly env: LoaderEnvironment = browserLoaderEnvironment()) {}

  /**
   * Replaces the source provider. Libraries whose source text is unchanged keep their blob URL (so the browser's
   * module map evaluates them once); changed ones get a new URL.
   */
  setProvider(provider: LibrarySourceProvider): void {
    this.provider = provider;
    this.libraryUrls.clear();
  }

  /** Blob URL of an ESM library, with its own bare imports rewritten; throws `ModuleImportError`. */
  libraryUrl(name: string): Promise<string> {
    return this.libraryUrlInternal(name, []);
  }

  private libraryUrlInternal(name: string, chain: readonly string[]): Promise<string> {
    if (chain.includes(name)) {
      return Promise.reject(new ModuleImportError([{ specifier: name, line: 0,
        message: `Import cycle between libraries: ${[...chain, name].join(' -> ')}` }]));
    }
    const cached = this.libraryUrls.get(name);
    if (cached) return cached;
    const promise = (async () => {
      const source = await this.provider.importSource(name);
      if (source === undefined) {
        throw new ModuleImportError([{ specifier: name, line: 0,
          message: `Unknown import "${name}": no ES module library with this name is uploaded` }]);
      }
      let specifiers = this.librarySpecifiers.get(name);
      if (!specifiers || specifiers.source !== source) {
        specifiers = { source, list: scanSpecifiers(source) };
        this.librarySpecifiers.set(name, specifiers);
      }
      const code = await this.rewriteWithLibraries(source, [...chain, name], `library "${name}"`, specifiers.list);
      // Keep the existing URL when the rewritten text did not change, so the module is evaluated only once.
      const existing = this.libraryBlob.get(name);
      if (existing && existing.code === code) return existing.url;
      const url = this.env.createObjectUrl(code, 'text/javascript');
      this.blobUrls.push(url);
      this.libraryBlob.set(name, { code, url });
      return url;
    })();
    this.libraryUrls.set(name, promise);
    promise.catch(() => this.libraryUrls.delete(name));
    return promise;
  }

  private readonly libraryBlob = new Map<string, { code: string; url: string }>();
  private readonly librarySpecifiers = new Map<string, { source: string; list: ModuleSpecifier[] }>();

  private async rewriteWithLibraries(code: string, chain: readonly string[], what: string,
    specifiers: readonly ModuleSpecifier[] = scanSpecifiers(code)): Promise<string> {
    const resolved = new Map<string, string>();
    const problems: ImportProblem[] = [];
    for (const s of specifiers) {
      if (s.kind !== 'bare' || resolved.has(s.value) || problems.some((p) => p.specifier === s.value)) continue;
      try {
        resolved.set(s.value, await this.libraryUrlInternal(s.value, chain));
      } catch (e) {
        if (!(e instanceof ModuleImportError)) throw e;
        // Report at the line of this module that imports the failing library.
        problems.push(...e.problems.map((p) => ({ ...p, specifier: s.value, line: s.line })));
      }
    }
    const result = rewriteSpecifiers(code, (bare) => resolved.get(bare), specifiers);
    // Unknown names were already reported above with the cause; add the forbidden forms.
    const all = [...problems, ...result.problems.filter((p) => !problems.some((q) => q.specifier === p.specifier))];
    if (all.length > 0) {
      throw new ModuleImportError(chain.length > 0
        ? all.map((p) => ({ ...p, message: `${what}: ${p.message}` }))
        : all);
    }
    return result.code;
  }

  /** Rewrites and imports widget code; resolves to the module namespace object. */
  async importWidget(code: string, options: ImportWidgetOptions = {}): Promise<unknown> {
    const transformed = options.transform ? options.transform(code) : code;
    const rewritten = await this.rewriteWithLibraries(transformed, [], 'widget');
    const url = this.env.createObjectUrl(rewritten, 'text/javascript');
    options.onModuleUrl?.(url);
    try {
      return await this.env.importModule(url);
    } finally {
      this.env.revokeObjectUrl(url);
    }
  }

  /** Loads a CSS library as a constructable stylesheet (cached); undefined if unknown or unsupported. */
  async loadStyle(name: string): Promise<CSSStyleSheet | undefined> {
    const source = await this.provider.styleSource(name);
    if (source === undefined) return undefined;
    const existing = this.styles.get(name);
    if (existing && this.styleTexts.get(name) === source) return existing;
    const sheet = this.env.createStyleSheet(source);
    if (sheet) {
      this.styles.set(name, sheet);
      this.styleTexts.set(name, source);
    }
    return sheet;
  }

  /** A stylesheet loaded before by `loadStyle`. */
  getStyle(name: string): CSSStyleSheet | undefined {
    return this.styles.get(name);
  }

  /** Evaluates a UMD library once (classic script from a blob URL). */
  runScript(name: string): Promise<void> {
    const cached = this.scripts.get(name);
    if (cached) return cached;
    const promise = (async () => {
      const source = await this.provider.scriptSource(name);
      if (source === undefined) throw new Error(`Unknown script library "${name}"`);
      const url = this.env.createObjectUrl(source, 'text/javascript');
      this.blobUrls.push(url);
      await this.env.runClassicScript(url);
    })();
    this.scripts.set(name, promise);
    promise.catch(() => this.scripts.delete(name));
    return promise;
  }

  dispose(): void {
    for (const url of this.blobUrls) this.env.revokeObjectUrl(url);
    this.blobUrls.length = 0;
    this.libraryUrls.clear();
    this.libraryBlob.clear();
    this.librarySpecifiers.clear();
    this.styles.clear();
    this.styleTexts.clear();
    this.scripts.clear();
  }
}

/** A provider over plain maps (the sandbox frame receives the sources by `postMessage`). */
export function staticSources(sources: { imports: Record<string, string>; styles: Record<string, string>;
  scripts: Record<string, string> }): LibrarySourceProvider {
  const get = (map: Record<string, string>, name: string): string | undefined =>
    Object.prototype.hasOwnProperty.call(map, name) ? map[name] : undefined;
  return {
    importSource: (name) => get(sources.imports, name),
    styleSource: (name) => get(sources.styles, name),
    scriptSource: (name) => get(sources.scripts, name),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Page side: sources fetched with the token, cached by URL plus ETag for the life of the page

export interface FetchedText {
  status: number;
  text: string;
  etag: string | undefined;
}

/** Implemented by `api.ts`; `etag` is sent as `If-None-Match`, a 304 answer has an empty `text`. */
export type LibraryFetcher = (url: string, etag?: string) => Promise<FetchedText>;

export class LibraryCache {
  private readonly entries = new Map<string, { etag: string | undefined; text: string; stale: boolean }>();
  private readonly pending = new Map<string, Promise<string>>();
  private readonly specifierScans = new Map<string, string[]>();

  constructor(private readonly fetcher: LibraryFetcher) {}

  /**
   * Text of a library URL. Library URLs are versioned and immutable, so a cached entry is reused without a request
   * unless it was marked stale (`markStale`) or `revalidate` is set; then the cached ETag is sent and a 304 keeps
   * the entry.
   */
  get(url: string, revalidate = false): Promise<string> {
    const entry = this.entries.get(url);
    if (entry && !revalidate && !entry.stale) return Promise.resolve(entry.text);
    const running = this.pending.get(url);
    if (running) return running;
    const promise = (async () => {
      const answer = await this.fetcher(url, entry?.etag);
      if (answer.status === 304 && entry) {
        entry.stale = false;
        return entry.text;
      }
      this.entries.set(url, { etag: answer.etag, text: answer.text, stale: false });
      this.specifierScans.delete(url);
      return answer.text;
    })();
    this.pending.set(url, promise);
    const clear = (): void => { this.pending.delete(url); };
    promise.then(clear, clear);
    return promise;
  }

  /** Every cached entry is revalidated on its next use (after a library was deleted or uploaded). */
  markStale(): void {
    for (const entry of this.entries.values()) entry.stale = true;
  }

  /** Bare specifiers imported by the library at `url` (scanned once per cached text). */
  async bareImportsOf(url: string): Promise<string[]> {
    const text = await this.get(url);
    let names = this.specifierScans.get(url);
    if (!names) {
      names = [...new Set(scanSpecifiers(text).filter((s) => s.kind === 'bare').map((s) => s.value))];
      this.specifierScans.set(url, names);
    }
    return names;
  }

  get size(): number {
    return this.entries.size;
  }
}

export interface CollectedSources {
  imports: Record<string, string>;
  styles: Record<string, string>;
  scripts: Record<string, string>;
}

/**
 * The library sources a widget needs, for the sandbox `load` message: every ESM library the code imports (and,
 * transitively, what those import), the CSS libraries named in `useStyle('...')` calls, and every UMD library of
 * the import map (by bare name; widgets use them through globals, which cannot be scanned). Unknown names are
 * skipped here; the frame's loader reports them with the specifier name.
 */
export async function collectLibrarySources(code: string, map: ImportMap, cache: LibraryCache,
  toUrl: (path: string) => string): Promise<CollectedSources> {
  const out: CollectedSources = { imports: {}, styles: {}, scripts: {} };
  const has = (o: Record<string, string>, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
  const tokens = tokenize(code);
  const queue = [...new Set(scanSpecifiers(code, tokens).filter((s) => s.kind === 'bare').map((s) => s.value))];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const name = queue.shift() as string;
    if (seen.has(name)) continue;
    seen.add(name);
    const path = has(map.imports, name) ? map.imports[name] : undefined;
    if (path === undefined) continue;
    const url = toUrl(path);
    out.imports[name] = await cache.get(url);
    for (const dep of await cache.bareImportsOf(url)) if (!seen.has(dep)) queue.push(dep);
  }
  for (const name of scanUseStyle(code, tokens)) {
    const path = has(map.styles, name) ? map.styles[name] : undefined;
    if (path !== undefined) out.styles[name] = await cache.get(toUrl(path));
  }
  for (const [name, path] of Object.entries(map.scripts)) {
    if (!name.includes('@', 1)) out.scripts[name] = await cache.get(toUrl(path));
  }
  return out;
}
