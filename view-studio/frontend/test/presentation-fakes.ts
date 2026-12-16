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

/** Fakes of the presentation endpoints (docs/presentation.md) for the runtime tests. */
import { ApiError } from '../src/core/api.js';
import type { EffectiveLocalization, ThemeRef, ThemeSummary } from '../src/core/types.js';
import type { ConditionalRead, PresentationBackend } from '../src/runtime/backend.js';
import type { StorageLike } from '../src/runtime/presentation.js';

export class MemoryStorage implements StorageLike {
  readonly map = new Map<string, string>();
  getItem(k: string): string | null { return this.map.get(k) ?? null; }
  setItem(k: string, v: string): void { this.map.set(k, v); }
  removeItem(k: string): void { this.map.delete(k); }
}

export const theme = (name: string, tokens: Record<string, string>, id = `id-${name}`): ThemeRef => ({ id, name, revision: 1, tokens } as ThemeRef);

/** Texts per locale (with ETags), themes, a realm default and state definitions in memory. */
export class FakePresentation implements PresentationBackend {
  readonly calls: string[] = [];
  texts: Record<string, { resolved: string; tokens: Record<string, string> }> = {
    default: { resolved: 'default', tokens: { greet: 'Hello', only: 'Default only' } },
    tr: { resolved: 'tr', tokens: { greet: 'Merhaba', only: 'Default only' } },
  };
  locales = ['default', 'tr'];
  failLocales = new Set<string>();
  themes = new Map<string, ThemeRef>([['dark', theme('dark', { '--vs-surface': '#111111' })], ['blue', theme('blue', { '--vs-accent': '#0000ff' })]]);
  realmDefault: ThemeRef | undefined = theme('plain', { '--vs-text': '#222222' });
  states: unknown = { items: [{ name: 'level', baseType: 'NUMBER', rules: [{ op: 'gte', value: 50, label: '[[greet]]' }, { op: 'default', label: 'low' }] }] };
  statesEtag = '"s1"';

  async effectiveLocalization(locale: string, etag?: string): Promise<ConditionalRead<EffectiveLocalization>> {
    this.calls.push(`texts ${locale}${etag ? ` ${etag}` : ''}`);
    if (this.failLocales.has(locale)) throw new ApiError(500, 'HTTP', 'failed');
    const resolvedKey = this.texts[locale] ? locale : this.texts[locale.split('-')[0] as string] ? locale.split('-')[0] as string : 'default';
    const t = this.texts[resolvedKey] as { resolved: string; tokens: Record<string, string> };
    const tag = `"${locale}-${JSON.stringify(t.tokens).length}"`;
    if (etag === tag) return { status: 304, etag: tag };
    return { status: 200, etag: tag, body: { requested: locale, resolved: t.resolved, tokens: { ...t.tokens }, locales: [...this.locales] } };
  }
  async localeIds(): Promise<string[]> { return [...this.locales]; }
  async listThemes(): Promise<ThemeSummary[]> {
    this.calls.push('themes');
    return [...this.themes.values()].map((t) => ({ id: t.id, name: t.name, displayName: t.name.toUpperCase() } as ThemeSummary));
  }
  async themeByName(name: string): Promise<ThemeRef> {
    this.calls.push(`theme ${name}`);
    const t = this.themes.get(name);
    if (!t) throw new ApiError(404, 'NOT_FOUND', 'no theme');
    return t;
  }
  async themeById(id: string): Promise<ThemeRef> {
    this.calls.push(`theme-id ${id}`);
    const t = [...this.themes.values()].find((x) => x.id === id);
    if (!t) throw new ApiError(404, 'NOT_FOUND', 'no theme');
    return t;
  }
  async defaultTheme(): Promise<ThemeRef | undefined> {
    this.calls.push('default');
    return this.realmDefault;
  }
  async stateDefinitions(etag?: string): Promise<ConditionalRead<unknown>> {
    this.calls.push(`states${etag ? ` ${etag}` : ''}`);
    if (etag === this.statesEtag) return { status: 304, etag };
    return { status: 200, etag: this.statesEtag, body: JSON.parse(JSON.stringify(this.states)) };
  }
}
