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
 * Locale, theme and state definitions of the Widget Studio's preview (docs/presentation.md), on the parent side: the
 * page reads the realm (with its token) and hands the frame only the results: texts, a token map, definitions.
 * The test console's pickers and the widget's own `ctx.i18n.setLocale` / `ctx.theming.setTheme` requests end here.
 *
 * Every read fails quietly (an older server, a user without the rights): the preview then runs as before, without
 * texts, with the Manager's colours and without state definitions.
 */
import type { ApiClient } from '../core/api.js';
import { sanitizeTokens } from '../core/theme-tokens.js';
import type { ThemeSummary } from '../core/types.js';
import { normalizeLocale } from '../runtime/presentation.js';
import type { LoadPayload, ThemeEntry } from './protocol.js';

export type PreviewApi = Partial<Pick<ApiClient, 'effectiveLocalization' | 'listLocalizations' | 'listThemes' | 'themeByName' | 'stateDefinitions'>>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export class PreviewPresentation {
  locale: string;
  resolved: string;
  tokens: Record<string, string> = {};
  locales: string[] = ['default'];
  themes: ThemeEntry[] = [];
  themeName: string | null = null;
  private themeTokens: Record<string, string> = {};
  states: unknown[] = [];
  private started: Promise<void> | undefined;

  /** `base`: the theme without a choice (the Manager colours the page shows). */
  constructor(private readonly api: PreviewApi, locale: string, private readonly base: () => Record<string, string>) {
    this.locale = normalizeLocale(locale) ?? 'default';
    this.resolved = this.locale;
  }

  /** Reads the locales, the themes, the state definitions and the texts of the current locale (once). */
  init(): Promise<void> {
    this.started ??= (async () => {
      await Promise.all([
        this.readLocales(),
        this.readThemes(),
        this.readStates(),
        this.readTexts(this.locale),
      ]);
    })();
    return this.started;
  }

  private async readLocales(): Promise<void> {
    try {
      const r = await this.api.listLocalizations?.();
      const ids = (r?.locales ?? []).map((l) => l.locale).filter((l) => typeof l === 'string' && l !== 'system');
      this.locales = ['default', ...ids.filter((l) => l !== 'default')];
    } catch {
      // Without the list the picker offers the current locale only.
    }
  }

  private async readThemes(): Promise<void> {
    try {
      const list: ThemeSummary[] = (await this.api.listThemes?.()) ?? [];
      this.themes = list.map((t) => ({ name: t.name, displayName: t.displayName || t.name }));
    } catch {
      this.themes = [];
    }
  }

  private async readStates(): Promise<void> {
    try {
      const r = await this.api.stateDefinitions?.();
      const body = r?.body;
      this.states = Array.isArray(body) ? body : isRecord(body) && Array.isArray(body['items']) ? body['items'] as unknown[] : [];
    } catch {
      this.states = [];
    }
  }

  private async readTexts(locale: string): Promise<void> {
    try {
      const r = await this.api.effectiveLocalization?.(locale);
      const body = r?.body;
      if (isRecord(body) && isRecord(body['tokens'])) {
        const tokens: Record<string, string> = {};
        for (const [k, v] of Object.entries(body['tokens'])) if (typeof v === 'string') tokens[k] = v;
        this.tokens = tokens;
        this.resolved = typeof body['resolved'] === 'string' ? body['resolved'] : locale;
        return;
      }
    } catch {
      // Texts show their keys.
    }
    this.tokens = {};
    this.resolved = locale;
  }

  /** The theme for the frame: the base colours overlaid by the chosen theme's tokens. */
  theme(): Record<string, string> {
    return { ...this.base(), ...this.themeTokens };
  }

  /** The presentation part of a `load` message. */
  payload(): Pick<LoadPayload, 'theme' | 'locale' | 'tokens' | 'resolved' | 'locales' | 'themes' | 'states'> & { themeName?: string } {
    return {
      theme: this.theme(), locale: this.locale, tokens: { ...this.tokens }, resolved: this.resolved,
      locales: [...this.locales], themes: this.themes.map((t) => ({ ...t })), states: [...this.states],
      ...(this.themeName ? { themeName: this.themeName } : {}),
    };
  }

  /** Switches the preview's locale (not stored); false for an id that is not a locale id. */
  async setLocale(locale: string): Promise<boolean> {
    const id = normalizeLocale(locale);
    if (!id) return false;
    this.locale = id;
    await this.readTexts(id);
    return true;
  }

  /** Chooses a theme by name (null: none); false when it cannot be read (the theme stays as it was). */
  async setTheme(name: string | null): Promise<boolean> {
    if (!name) {
      this.themeName = null;
      this.themeTokens = {};
      return true;
    }
    try {
      const t = await this.api.themeByName?.(name);
      if (!t || !isRecord(t.tokens)) return false;
      this.themeName = t.name;
      this.themeTokens = sanitizeTokens(t.tokens);
      return true;
    } catch {
      return false;
    }
  }
}
