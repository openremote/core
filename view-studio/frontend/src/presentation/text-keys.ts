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
 * The text keys of a realm for the token button of the builder and the menu editor (docs/presentation.md, "Builder warnings"): the keys of
 * `default` and `system` with their default text, and "Create key from this text" (`PATCH /localization/default`
 * with the revision; a stale revision is read again and the write tried once more). Reads go through the runtime
 * backend's `request`, like the builder's other side reads, so the builder needs no second API client.
 */
import { ApiError, apiErrorFromBody } from '../core/api.js';
import type { LocaleDetail, LocalePatch } from '../core/types.js';
import type { RuntimeBackend } from '../runtime/backend.js';
import { KEY_PATTERN, compareKeys, normalizeTokenMap, type TokenMap } from './localization-model.js';

export interface TextKey {
  key: string;
  /** The `default` text, else the `system` text. */
  text: string;
  /** Where the text comes from. */
  from: 'default' | 'system';
}

/** What the token picker needs from the server. */
export interface TextKeysBackend {
  /** `GET /localization/{locale}` (`default` and `system` always answer). */
  readLocale(locale: 'default' | 'system'): Promise<{ revision: number; tokens: TokenMap }>;
  /** `PATCH /localization/default`. */
  patchDefault(body: LocalePatch): Promise<{ revision: number; tokens: TokenMap }>;
}

/** The token picker's backend over a runtime backend (`/api/{realm}/view-studio/localization/...`). */
export function textKeysBackendOf(backend: Pick<RuntimeBackend, 'realm' | 'request'>): TextKeysBackend {
  const base = `/api/${encodeURIComponent(backend.realm)}/view-studio/localization`;
  const answer = (r: { status: number; body: unknown }): { revision: number; tokens: TokenMap } => {
    if (r.status >= 400) throw apiErrorFromBody(r.status, typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? null));
    const b = (typeof r.body === 'object' && r.body !== null ? r.body : {}) as Partial<LocaleDetail>;
    return { revision: typeof b.revision === 'number' ? b.revision : 0, tokens: normalizeTokenMap(b.tokens) };
  };
  return {
    readLocale: async (locale) => answer(await backend.request('GET', `${base}/${locale}`, undefined)),
    patchDefault: async (body) => answer(await backend.request('PATCH', `${base}/default`, body)),
  };
}

/** A key suggested for a text: its words in lower case joined by `-`, made unique (`-2`, `-3`, ...). */
export function suggestKey(text: string, existing: ReadonlySet<string>, prefix = ''): string {
  const words = text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\[\[[^\]]*\]\]/g, ' ')
    .split(/[^a-z0-9]+/).filter(Boolean);
  let stem = `${prefix}${words.join('-')}`.slice(0, 60).replace(/[-.]+$/, '');
  if (!stem || !KEY_PATTERN.test(stem)) stem = `${prefix}text`.replace(/[-.]+$/, '') || 'text';
  if (!existing.has(stem)) return stem;
  for (let i = 2; i < 10000; i++) {
    const k = `${stem}-${i}`;
    if (!existing.has(k)) return k;
  }
  return `${stem}-${Date.now()}`;
}

/** True when the whole text is one `[[key]]` token. */
export function isSingleToken(text: string): boolean {
  return /^\[\[[A-Za-z0-9][A-Za-z0-9._-]{0,119}\]\]$/.test(text.trim());
}

/** The keys `[[key]]` of a text. */
export function tokensIn(text: string): string[] {
  const out: string[] = [];
  const re = /\[\[([A-Za-z0-9][A-Za-z0-9._-]{0,119})\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.push(m[1] as string);
  return out;
}

export type TextKeysStatus = 'idle' | 'loading' | 'ready' | 'failed';

/**
 * The keys of a realm as the picker shows them, read once (`load`) and kept up to date by `createKey`. Listeners hear
 * every change (the builder re-validates rule 22 and re-renders).
 */
export class TextKeys {
  status: TextKeysStatus = 'idle';
  message = '';
  private defaults: TokenMap = {};
  private system: TokenMap = {};
  private revision = 0;
  private loading: Promise<void> | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly backend: TextKeysBackend) {}

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(): void {
    for (const cb of this.listeners) cb();
  }

  /** Reads `default` and `system` (once; `force` reads again). A failure leaves the status `failed`. */
  load(force = false): Promise<void> {
    if (this.loading && !force) return this.loading;
    if (this.status === 'ready' && !force) return Promise.resolve();
    this.status = 'loading';
    this.emit();
    this.loading = Promise.all([this.backend.readLocale('default'), this.backend.readLocale('system').catch(() => ({ revision: 0, tokens: {} }))])
      .then(([d, s]) => {
        this.defaults = d.tokens;
        this.revision = d.revision;
        this.system = s.tokens;
        this.status = 'ready';
        this.message = '';
      }, (e: unknown) => {
        this.status = 'failed';
        this.message = e instanceof Error ? e.message : String(e);
      })
      .finally(() => {
        this.loading = undefined;
        this.emit();
      });
    return this.loading;
  }

  /** Every key of `default` and `system`, sorted. */
  list(): TextKey[] {
    const out: TextKey[] = [];
    const seen = new Set<string>();
    for (const [key, e] of Object.entries(this.defaults)) { out.push({ key, text: e.value, from: 'default' }); seen.add(key); }
    for (const [key, e] of Object.entries(this.system)) if (!seen.has(key)) out.push({ key, text: e.value, from: 'system' });
    return out.sort((a, b) => compareKeys(a.key, b.key));
  }

  /** The keys as a set (rule 22 of the validator). */
  keySet(): Set<string> {
    return new Set([...Object.keys(this.defaults), ...Object.keys(this.system)]);
  }

  /** The default text of a key, if known. */
  textOf(key: string): string | undefined {
    return this.defaults[key]?.value ?? this.system[key]?.value;
  }

  /**
   * Writes `key` with `text` to `default`. Refused when the key is not valid or exists already; a stale revision is
   * read again and tried once more.
   */
  async createKey(key: string, text: string): Promise<void> {
    if (!KEY_PATTERN.test(key)) throw new Error('Letters, digits, ".", "_" and "-", starting with a letter or digit, at most 120 characters.');
    if (this.status !== 'ready') await this.load();
    for (let attempt = 0; attempt < 2; attempt++) {
      if (this.defaults[key]) throw new Error(`The key ${key} already exists.`);
      try {
        const r = await this.backend.patchDefault({ revision: this.revision, set: { [key]: { value: text } } });
        this.defaults = r.tokens;
        this.revision = r.revision;
        this.emit();
        return;
      } catch (e) {
        if (attempt === 0 && e instanceof ApiError && e.isStaleRevision) {
          await this.load(true);
          continue;
        }
        throw e;
      }
    }
  }
}
