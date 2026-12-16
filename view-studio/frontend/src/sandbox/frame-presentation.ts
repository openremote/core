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
 * Locale, theme and state definitions inside the preview frame (docs/presentation.md). The frame has no token and
 * reads nothing itself: the parent sends the texts, the theme and the definitions (`load`, `locale`, `theme`,
 * `states`), and a widget's `ctx.i18n.setLocale` / `ctx.theming.setTheme` become a `request` to the parent, which
 * answers with `locale` / `theme` carrying the request's id. Pure (no frame globals), so it is tested on its own.
 */
import { evaluateState, normalizeStateDefinitions, type StateDefinition } from '../core/states.js';
import { applyTokens, resolveTheme } from '../core/theme-tokens.js';
import { resolveTokens, type WidgetHost, type WidgetServices } from '../core/widget-host.js';
import type { LoadPayload, ParentMessage, RequestMethod, ThemeEntry } from './protocol.js';

/** How long a request waits for the parent's answer before it resolves anyway. */
export const REQUEST_TIMEOUT_MS = 5000;

export class FramePresentation {
  locale = 'default';
  resolved = 'default';
  tokens: Record<string, string> = {};
  locales: string[] = ['default'];
  themes: ThemeEntry[] = [];
  themeName: string | null = null;
  theme: Record<string, string> = {};
  private states = new Map<string, StateDefinition>();
  private nextId = 0;
  private readonly pending = new Map<number, { resolve: () => void; timer: ReturnType<typeof setTimeout> }>();

  constructor(
    private readonly stage: HTMLElement,
    private readonly send: (message: { type: 'request'; id: number; method: RequestMethod; args: string | null }) => void,
    private readonly host: () => WidgetHost | undefined,
  ) {}

  /** The state of a `load` message; the theme is written on the stage (exactly its tokens). */
  load(msg: LoadPayload): void {
    this.locale = msg.locale;
    this.resolved = msg.resolved ?? msg.locale;
    this.tokens = { ...msg.tokens };
    this.locales = msg.locales && msg.locales.length ? [...msg.locales] : ['default'];
    this.themes = msg.themes ? msg.themes.map((t) => ({ ...t })) : [];
    this.themeName = msg.themeName ? msg.themeName : null;
    this.theme = { ...msg.theme };
    this.states = new Map(normalizeStateDefinitions(msg.states ?? []).map((d) => [d.name, d]));
    applyTokens(this.stage, this.theme);
  }

  /** `ctx.theme` of the widget: the catalogue defaults overlaid by the theme. */
  resolvedTheme(): Record<string, string> {
    return resolveTheme(this.theme);
  }

  /** A `locale`, `theme` or `states` message: applied to the mounted widget without a reload. */
  async apply(msg: Extract<ParentMessage, { type: 'locale' | 'theme' | 'states' }>): Promise<void> {
    const host = this.host();
    if (msg.type === 'locale') {
      this.locale = msg.locale;
      this.resolved = msg.resolved ?? msg.locale;
      this.tokens = { ...msg.tokens };
      await host?.setLocale(this.intlLocale(), this.tokens);
      this.settle(msg.request);
    } else if (msg.type === 'theme') {
      this.theme = { ...msg.theme };
      this.themeName = msg.name ? msg.name : null;
      applyTokens(this.stage, this.theme);
      await host?.setTheme(this.resolvedTheme());
      this.settle(msg.request);
    } else {
      this.states = new Map(normalizeStateDefinitions(msg.states).map((d) => [d.name, d]));
      await host?.statesChanged();
    }
  }

  /** `ctx.locale`: `default` is not a locale for Intl; the browser's language stands in. */
  intlLocale(): string {
    if (this.locale !== 'default') return this.locale;
    const nav = (globalThis as { navigator?: { language?: string } }).navigator;
    return nav?.language || 'en';
  }

  /** `ctx.i18n`, `ctx.theming` and `ctx.states` of the preview. */
  services(): Required<Pick<WidgetServices, 'i18n' | 'theming' | 'states'>> {
    const self = this;
    return {
      i18n: {
        get locale() { return self.locale; },
        get resolved() { return self.resolved; },
        locales: () => [...self.locales],
        setLocale: (locale: string) => this.request('setLocale', locale),
      },
      theming: {
        get name() { return self.themeName; },
        themes: () => Promise.resolve(self.themes.map((t) => ({ ...t }))),
        setTheme: (name: string | null) => this.request('setTheme', name),
      },
      states: {
        evaluate: (name: string, value: unknown) => {
          const r = evaluateState(this.states.get(name), value);
          if (r?.label !== undefined) r.label = resolveTokens(r.label, this.tokens);
          return r;
        },
        get: (name: string) => this.states.get(name),
      },
    };
  }

  private request(method: RequestMethod, args: string | null): Promise<void> {
    const id = ++this.nextId;
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => this.settle(id), REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, timer });
      this.send({ type: 'request', id, method, args });
    });
  }

  private settle(id: number | undefined): void {
    if (id === undefined) return;
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    p.resolve();
  }

  /** Resolves every open request (a new load). */
  reset(): void {
    for (const id of [...this.pending.keys()]) this.settle(id);
  }
}
