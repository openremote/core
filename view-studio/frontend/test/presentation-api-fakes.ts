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
 * An in-memory `PresentationApi` for the presentation editor tests: languages with revisions, themes with `IN_USE`,
 * state definitions. Answers like the extension (409 for a stale revision with the path `revision`, 404, 409 for a
 * taken name). Every call is logged.
 */
import { ApiError, type PresentationApi } from '../src/core/api.js';
import type {
  LocaleDetail, LocaleEntry, LocalePatch, NewState, NewTheme, StateChange, StateDetail, ThemeChange, ThemeDetail, ThemeUser, ViewSummary,
} from '../src/core/types.js';

const stale = (): ApiError => new ApiError(409, 'CONFLICT', 'The revision is stale.', [{ path: 'revision', message: 'stale' }]);
const notFound = (): ApiError => new ApiError(404, 'NOT_FOUND', 'Not found.');
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export interface FakeLocale { revision: number; tokens: Record<string, LocaleEntry> }

export class FakePresentationApi {
  readonly calls: Array<{ method: string; args: unknown[] }> = [];
  locales = new Map<string, FakeLocale>();
  system: Record<string, LocaleEntry> = { 'vs.ok': { value: 'OK', context: 'Buttons' } };
  /** Shipped translations of the system texts, per language (values only); none by default. */
  systemTranslations: Record<string, Record<string, string>> = {};
  themes = new Map<string, ThemeDetail>();
  states = new Map<string, StateDetail>();
  /** Views that use a theme (by theme id), for `IN_USE`. */
  themeUsers = new Map<string, ThemeUser[]>();
  /** Views that use a state definition (by state id), for `IN_USE`. */
  stateUsers = new Map<string, ThemeUser[]>();
  views: ViewSummary[] = [];
  /** The next call of this method fails with this error (once). */
  failNext: { method: string; error: ApiError } | undefined;
  private seq = 0;

  constructor() {
    this.locales.set('default', { revision: 3, tokens: { greeting: { value: 'Hello', context: 'Header' }, bye: { value: 'Bye' } } });
    this.locales.set('tr', { revision: 2, tokens: { greeting: { value: 'Merhaba' } } });
    this.addTheme('plant-dark', 'Plant dark', { '--vs-text': '#eeeeee', '--vs-surface': '#202020' }, true);
    this.addTheme('light', 'Light', {});
    this.addState('level', 'Level', 'NUMBER', [
      { op: 'lt', value: 10, label: 'Low', style: { tone: 'critical' } },
      { op: 'default', label: 'OK', style: { tone: 'good' } },
    ]);
  }

  addTheme(name: string, displayName: string, tokens: Record<string, string>, isDefault = false): ThemeDetail {
    const t: ThemeDetail = { id: `t-${name}`, name, displayName, description: '', isDefault, revision: 1, tokens,
      tokenCount: Object.keys(tokens).length, updatedAt: '2026-12-01T10:00:00Z', updatedBy: 'alice' };
    this.themes.set(t.id, t);
    return t;
  }

  addState(name: string, displayName: string, baseType: StateDetail['baseType'], rules: unknown[]): StateDetail {
    const s: StateDetail = { id: `s-${name}`, name, displayName, description: '', baseType, revision: 1, rules, ruleCount: rules.length,
      updatedAt: '2026-12-01T10:00:00Z', updatedBy: 'alice' };
    this.states.set(s.id, s);
    return s;
  }

  private log(method: string, ...args: unknown[]): void {
    this.calls.push({ method, args: clone(args) });
    const f = this.failNext;
    if (f && f.method === method) {
      this.failNext = undefined;
      throw f.error;
    }
  }

  callsOf(method: string): unknown[][] {
    return this.calls.filter((c) => c.method === method).map((c) => c.args);
  }

  readonly api: PresentationApi = {
    listLocalizations: async () => {
      this.log('listLocalizations');
      return { locales: [
        { locale: 'system', keys: Object.keys(this.system).length, readOnly: true, revision: 0 },
        ...[...this.locales].map(([locale, l]) => ({ locale, keys: Object.keys(l.tokens).length, readOnly: false, revision: l.revision })),
      ] };
    },
    getLocale: async (locale: string): Promise<LocaleDetail> => {
      this.log('getLocale', locale);
      if (locale === 'system') {
        const translations = Object.keys(this.systemTranslations);
        return { locale, revision: 0, readOnly: true, tokens: clone(this.system), ...(translations.length ? { requested: 'default', translations } : {}) };
      }
      const l = this.locales.get(locale);
      if (!l) {
        if (locale === 'default') return { locale, revision: 0, readOnly: false, tokens: {} };
        throw notFound();
      }
      return { locale, revision: l.revision, readOnly: false, tokens: clone(l.tokens) };
    },
    getSystemTexts: async (locale: string): Promise<LocaleDetail> => {
      this.log('getSystemTexts', locale);
      // The server's rule: the translations of the locale's chain over the English texts, least specific first.
      const tokens = clone(this.system);
      const chain: string[] = [];
      for (let l = locale; l; l = l.includes('-') ? l.substring(0, l.lastIndexOf('-')) : '') chain.unshift(l);
      for (const l of chain) {
        for (const [k, v] of Object.entries(this.systemTranslations[l] ?? {})) if (tokens[k]) tokens[k] = { ...tokens[k], value: v };
      }
      return { locale: 'system', revision: 0, readOnly: true, tokens, requested: locale, translations: Object.keys(this.systemTranslations) };
    },
    patchLocale: async (locale: string, body: LocalePatch): Promise<LocaleDetail> => {
      this.log('patchLocale', locale, body);
      const l = this.locales.get(locale);
      if ((l?.revision ?? 0) !== body.revision) throw stale();
      const tokens = { ...(l?.tokens ?? {}) };
      for (const k of body.remove ?? []) delete tokens[k];
      Object.assign(tokens, body.set ?? {});
      const next = { revision: (l?.revision ?? 0) + 1, tokens };
      this.locales.set(locale, next);
      return { locale, revision: next.revision, readOnly: false, tokens: clone(tokens) };
    },
    deleteLocale: async (locale: string, revision: number) => {
      this.log('deleteLocale', locale, revision);
      const l = this.locales.get(locale);
      if (!l) throw notFound();
      if (l.revision !== revision) throw stale();
      this.locales.delete(locale);
    },
    listThemes: async (filter: { q?: string } = {}) => {
      this.log('listThemes', filter);
      const q = (filter.q ?? '').toLowerCase();
      return [...this.themes.values()].filter((t) => !q || t.name.includes(q) || t.displayName.toLowerCase().includes(q))
        .map((t) => ({ ...clone(t), usedBy: this.themeUsers.get(t.id)?.length ?? 0 }));
    },
    getTheme: async (id: string) => {
      this.log('getTheme', id);
      const t = this.themes.get(id);
      if (!t) throw notFound();
      return clone(t);
    },
    getThemeByName: async (name: string) => {
      this.log('getThemeByName', name);
      const t = [...this.themes.values()].find((x) => x.name === name);
      if (!t) throw notFound();
      return clone(t);
    },
    createTheme: async (body: NewTheme) => {
      this.log('createTheme', body);
      if ([...this.themes.values()].some((t) => t.name === body.name)) throw new ApiError(409, 'CONFLICT', 'The name is taken.', [{ path: 'name', message: 'taken' }]);
      const t = this.addTheme(body.name, body.displayName, body.tokens ?? {}, body.isDefault === true);
      t.id = `t-new-${++this.seq}`;
      this.themes.delete(`t-${body.name}`);
      this.themes.set(t.id, t);
      return clone(t);
    },
    updateTheme: async (id: string, body: ThemeChange) => {
      this.log('updateTheme', id, body);
      const t = this.themes.get(id);
      if (!t) throw notFound();
      if (t.revision !== body.revision) throw stale();
      const next: ThemeDetail = { ...t, revision: t.revision + 1 };
      if (body.displayName !== undefined) next.displayName = body.displayName;
      if (body.description !== undefined) next.description = body.description;
      if (body.tokens !== undefined) next.tokens = body.tokens;
      if (body.isDefault !== undefined) next.isDefault = body.isDefault;
      this.themes.set(id, next);
      return clone(next);
    },
    deleteTheme: async (id: string, revision: number, force = false) => {
      this.log('deleteTheme', id, revision, force);
      const t = this.themes.get(id);
      if (!t) throw notFound();
      if (t.revision !== revision) throw stale();
      const users = this.themeUsers.get(id) ?? [];
      if (users.length && !force) throw new ApiError(409, 'IN_USE', 'The theme is in use.', [], { error: 'IN_USE', usedBy: users });
      this.themes.delete(id);
    },
    listStates: async (filter: { q?: string } = {}) => {
      this.log('listStates', filter);
      const q = (filter.q ?? '').toLowerCase();
      return [...this.states.values()].filter((s) => !q || s.name.includes(q) || s.displayName.toLowerCase().includes(q))
        .map((s) => ({ ...clone(s), ruleCount: s.rules.length }));
    },
    getState: async (id: string) => {
      this.log('getState', id);
      const s = this.states.get(id);
      if (!s) throw notFound();
      return clone(s);
    },
    getStateByName: async (name: string) => {
      this.log('getStateByName', name);
      const s = [...this.states.values()].find((x) => x.name === name);
      if (!s) throw notFound();
      return clone(s);
    },
    createState: async (body: NewState) => {
      this.log('createState', body);
      if ([...this.states.values()].some((s) => s.name === body.name)) throw new ApiError(409, 'CONFLICT', 'The name is taken.', [{ path: 'name', message: 'taken' }]);
      return clone(this.addState(body.name, body.displayName, body.baseType, body.rules));
    },
    updateState: async (id: string, body: StateChange) => {
      this.log('updateState', id, body);
      const s = this.states.get(id);
      if (!s) throw notFound();
      if (s.revision !== body.revision) throw stale();
      const next: StateDetail = { ...s, revision: s.revision + 1 };
      if (body.displayName !== undefined) next.displayName = body.displayName;
      if (body.description !== undefined) next.description = body.description;
      if (body.baseType !== undefined) next.baseType = body.baseType;
      if (body.rules !== undefined) next.rules = body.rules;
      this.states.set(id, next);
      return clone(next);
    },
    deleteState: async (id: string, revision: number, force = false) => {
      this.log('deleteState', id, revision, force);
      const s = this.states.get(id);
      if (!s) throw notFound();
      if (s.revision !== revision) throw stale();
      const users = this.stateUsers.get(id) ?? [];
      if (users.length && !force) {
        throw new ApiError(409, 'IN_USE', 'State is used', users.map((u) => ({ path: u.name, message: 'uses it' })),
          { error: 'IN_USE', usedBy: users.map((u) => ({ kind: 'view', ...u, role: 'state', paths: ['content.UI'] })), count: users.length });
      }
      this.states.delete(id);
    },
    usage: async (kind: string, ref: string) => {
      this.log('usage', kind, ref);
      const pool = kind === 'theme' ? this.themeUsers : kind === 'state' ? this.stateUsers : new Map<string, ThemeUser[]>();
      const owner = kind === 'theme' ? [...this.themes.values()].find((x) => x.name === ref) : [...this.states.values()].find((x) => x.name === ref);
      const users = (owner ? pool.get(owner.id) : undefined) ?? [];
      return { target: { kind, ref, exists: !!owner }, usedBy: users.map((u) => ({ kind: 'view', ...u, role: kind })), count: users.length };
    },
    listViews: async () => {
      this.log('listViews');
      return clone(this.views);
    },
  } as PresentationApi;

  /** Someone else saves a language meanwhile (bumps its revision). */
  bumpLocale(locale: string, set: Record<string, LocaleEntry>): void {
    const l = this.locales.get(locale) ?? { revision: 0, tokens: {} };
    this.locales.set(locale, { revision: l.revision + 1, tokens: { ...l.tokens, ...set } });
  }
}
