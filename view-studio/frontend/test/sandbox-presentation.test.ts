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
 * The preview's locale, theme and state definitions (docs/presentation.md): the new protocol messages and their
 * validation, the frame side (`FramePresentation`: stage tokens, requests answered by id, live switch of a mounted
 * widget) and the parent side (`PreviewPresentation`: quiet reads, theme overlay; `PreviewController` messages).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WidgetHost, type WidgetContext, type WidgetInstance } from '../src/core/widget-host.js';
import { normalizeManifest } from '../src/core/manifest.js';
import { appliedTokens } from '../src/core/theme-tokens.js';
import { FramePresentation, REQUEST_TIMEOUT_MS } from '../src/sandbox/frame-presentation.js';
import { PreviewController, type FrameHandle } from '../src/sandbox/preview-controller.js';
import { PreviewPresentation, type PreviewApi } from '../src/sandbox/preview-presentation.js';
import { parseFrameMessage, parseParentMessage, type LoadPayload } from '../src/sandbox/protocol.js';

const STATES = [{ name: 'level', baseType: 'NUMBER', rules: [{ op: 'gte', value: 50, label: '[[high]]' }, { op: 'default', label: 'low' }] }];

const load = (extra: Partial<LoadPayload> = {}): LoadPayload => ({
  code: '', css: '', manifest: {}, props: {}, libraries: { imports: {}, styles: {}, scripts: {} },
  theme: { '--or-app-color4': '#4d9d2a' }, locale: 'tr', tokens: { high: 'Yüksek' }, realm: 'r', ...extra,
});

describe('protocol: presentation messages', () => {
  it('accepts locale, theme and states messages and the load additions', () => {
    const base = { vs: 1, ...load(), seq: 1, type: 'load' };
    expect(parseParentMessage({ ...base, resolved: 'tr', locales: ['default', 'tr'], themes: [{ name: 'dark', displayName: 'Dark' }], themeName: 'dark', states: STATES })).not.toBeNull();
    expect(parseParentMessage({ vs: 1, type: 'locale', locale: 'tr', tokens: { a: 'b' }, resolved: 'tr', request: 2 })).not.toBeNull();
    expect(parseParentMessage({ vs: 1, type: 'theme', theme: { '--vs-accent': '#fff' }, name: 'x' })).not.toBeNull();
    expect(parseParentMessage({ vs: 1, type: 'states', states: [] })).not.toBeNull();
  });

  it.each([
    { vs: 1, type: 'locale', locale: 5, tokens: {} },
    { vs: 1, type: 'locale', locale: 'tr', tokens: { a: 1 } },
    { vs: 1, type: 'locale', locale: 'tr', tokens: {}, request: -1 },
    { vs: 1, type: 'theme', theme: { a: 1 } },
    { vs: 1, type: 'theme', theme: {}, name: 3 },
    { vs: 1, type: 'states', states: {} },
  ])('drops malformed parent message %j', (data) => {
    expect(parseParentMessage(data)).toBeNull();
  });

  it('validates the frame request', () => {
    expect(parseFrameMessage({ vs: 1, type: 'request', id: 1, method: 'setLocale', args: 'tr' })).toEqual({ vs: 1, type: 'request', id: 1, method: 'setLocale', args: 'tr' });
    expect(parseFrameMessage({ vs: 1, type: 'request', id: 2, method: 'setTheme', args: null })).not.toBeNull();
    expect(parseFrameMessage({ vs: 1, type: 'request', id: 2, method: 'fetch', args: 'x' })).toBeNull();
    expect(parseFrameMessage({ vs: 1, type: 'request', id: 2, method: 'setTheme', args: 'x'.repeat(201) })).toBeNull();
    expect(parseFrameMessage({ vs: 1, type: 'request', id: 2, method: 'setTheme', args: 3 })).toBeNull();
    expect(parseFrameMessage({ vs: 1, type: 'request', id: 1.5, method: 'setTheme', args: null })).toBeNull();
  });
});

const manifest = normalizeManifest({ name: 'w', displayName: 'W', category: 'Test', properties: { Label: { baseType: 'STRING', defaultValue: '[[high]]', localizable: true } } });

describe('FramePresentation', () => {
  let stage: HTMLElement;
  let sent: Array<{ id: number; method: string; args: string | null }>;
  let host: WidgetHost | undefined;
  let fp: FramePresentation;

  beforeEach(() => {
    stage = document.createElement('div');
    document.body.append(stage);
    sent = [];
    host = undefined;
    fp = new FramePresentation(stage, (m) => sent.push(m), () => host);
  });
  afterEach(() => {
    host?.destroy();
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  async function mount(): Promise<{ calls: string[]; ctx: () => WidgetContext }> {
    const calls: string[] = [];
    let ctxSeen: WidgetContext | undefined;
    class W implements WidgetInstance {
      mount(_r: ShadowRoot, ctx: WidgetContext): void { calls.push('mount'); ctxSeen = ctx; }
      update(changed: string[], all: Record<string, unknown>): void { calls.push(`update:${changed.join(',')}:${String(all['Label'])}`); }
      localeChanged(l: string): void { calls.push(`locale:${l}`); }
      themeChanged(t: Record<string, string>): void { calls.push(`theme:${t['--vs-accent']}`); }
      statesChanged(): void { calls.push('states'); }
    }
    host = new WidgetHost({
      parent: stage, module: { default: W }, manifest, mode: 'preview', realm: 'r', locale: fp.intlLocale(),
      theme: fp.resolvedTheme(), tokens: fp.tokens, services: fp.services(),
    });
    await host.mount();
    return { calls, ctx: () => ctxSeen as WidgetContext };
  }

  it('takes the state of load: tokens on the stage, texts, locales, themes, states', () => {
    fp.load(load({ theme: { '--vs-accent': '#123456', 'bad': 'x' } as Record<string, string>, resolved: 'tr', locales: ['default', 'tr'], themes: [{ name: 'dark', displayName: 'Dark' }], themeName: 'dark', states: STATES }));
    expect(appliedTokens(stage)).toEqual(['--vs-accent']);
    expect(stage.style.getPropertyValue('--vs-accent')).toBe('#123456');
    const s = fp.services();
    expect(s.i18n.locale).toBe('tr');
    expect(s.i18n.locales()).toEqual(['default', 'tr']);
    expect(s.theming.name).toBe('dark');
    expect(s.states.evaluate('level', 70)?.label).toBe('Yüksek');
    expect(s.states.evaluate('level', 1)?.label).toBe('low');
    expect(fp.resolvedTheme()['--vs-accent']).toBe('#123456');
    expect(fp.resolvedTheme()['--vs-text']).toBeDefined();
    // A new load replaces the stage tokens exactly.
    fp.load(load({ theme: { '--vs-text': '#000000' } }));
    expect(appliedTokens(stage)).toEqual(['--vs-text']);
    expect(stage.style.getPropertyValue('--vs-accent')).toBe('');
  });

  it('switches locale, theme and states of a mounted widget without remounting', async () => {
    fp.load(load({ locale: 'default', tokens: { high: 'High' } }));
    const { calls, ctx } = await mount();
    expect(calls).toEqual(['mount', 'update:Label:High']);
    calls.length = 0;
    await fp.apply({ vs: 1, type: 'locale', locale: 'tr', tokens: { high: 'Yüksek' }, resolved: 'tr' });
    expect(calls).toEqual(['update:Label:Yüksek', 'locale:tr']);
    expect(ctx().locale).toBe('tr');
    await fp.apply({ vs: 1, type: 'theme', theme: { '--vs-accent': '#00ff00' }, name: 'green' });
    expect(stage.style.getPropertyValue('--vs-accent')).toBe('#00ff00');
    expect(ctx().theming?.name).toBe('green');
    await fp.apply({ vs: 1, type: 'states', states: STATES });
    expect(ctx().states?.evaluate('level', 60)?.label).toBe('Yüksek');
    expect(calls).toEqual(['update:Label:Yüksek', 'locale:tr', 'theme:#00ff00', 'states']);
  });

  it('turns ctx.i18n.setLocale and ctx.theming.setTheme into requests, settled by the answer with the id', async () => {
    fp.load(load());
    const { ctx } = await mount();
    let done = false;
    const p = ctx().i18n?.setLocale('de').then(() => { done = true; });
    expect(sent).toEqual([{ type: 'request', id: 1, method: 'setLocale', args: 'de' }]);
    await Promise.resolve();
    expect(done).toBe(false);
    await fp.apply({ vs: 1, type: 'locale', locale: 'de', tokens: {}, request: 1 });
    await p;
    expect(done).toBe(true);
    void ctx().theming?.setTheme(null);
    expect(sent[1]).toEqual({ type: 'request', id: 2, method: 'setTheme', args: null });
  });

  it('settles an unanswered request after the timeout, and all of them on a new load', async () => {
    vi.useFakeTimers();
    fp.load(load());
    const services = fp.services();
    let a = false;
    let b = false;
    void services.i18n.setLocale('de').then(() => { a = true; });
    vi.advanceTimersByTime(REQUEST_TIMEOUT_MS);
    await Promise.resolve();
    expect(a).toBe(true);
    void services.theming.setTheme('x').then(() => { b = true; });
    fp.reset();
    await Promise.resolve();
    expect(b).toBe(true);
  });
});

describe('PreviewPresentation (parent side)', () => {
  const api = (): PreviewApi & { calls: string[] } => {
    const calls: string[] = [];
    return {
      calls,
      listLocalizations: async () => { calls.push('locales'); return { locales: [{ locale: 'default' }, { locale: 'system' }, { locale: 'tr' }] } as never; },
      listThemes: async () => { calls.push('themes'); return [{ id: '1', name: 'dark', displayName: 'Dark' }] as never; },
      stateDefinitions: async () => { calls.push('states'); return { status: 200, body: { items: STATES } } as never; },
      effectiveLocalization: async (locale: string) => { calls.push(`texts ${locale}`); return { status: 200, body: { resolved: locale === 'tr-TR' ? 'tr' : locale, tokens: { high: locale.startsWith('tr') ? 'Yüksek' : 'High', n: 5 } } } as never; },
      themeByName: async (name: string) => {
        calls.push(`theme ${name}`);
        if (name !== 'dark') throw new Error('404');
        return { id: '1', name: 'dark', revision: 1, tokens: { '--vs-surface': '#111111', '--vs-x': 'url(a)' } } as never;
      },
    };
  };
  const BASE = { '--or-app-color1': '#ffffff', '--vs-surface': '#fefefe' };

  it('reads once and builds the load part; the theme overlays the base', async () => {
    const a = api();
    const p = new PreviewPresentation(a, 'tr-tr', () => BASE);
    await Promise.all([p.init(), p.init()]);
    expect(a.calls.sort()).toEqual(['locales', 'states', 'texts tr-TR', 'themes']);
    expect(p.payload()).toEqual({
      theme: BASE, locale: 'tr-TR', tokens: { high: 'Yüksek' }, resolved: 'tr', locales: ['default', 'tr'],
      themes: [{ name: 'dark', displayName: 'Dark' }], states: STATES,
    });
    expect(await p.setTheme('dark')).toBe(true);
    expect(p.theme()).toEqual({ '--or-app-color1': '#ffffff', '--vs-surface': '#111111' });
    expect(p.payload().themeName).toBe('dark');
    expect(await p.setTheme('gone')).toBe(false);
    expect(p.themeName).toBe('dark');
    expect(await p.setTheme(null)).toBe(true);
    expect(p.theme()).toEqual(BASE);
    expect(await p.setLocale('nope!')).toBe(false);
    expect(await p.setLocale('default')).toBe(true);
    expect(p.tokens).toEqual({ high: 'High' });
  });

  it('runs quietly without the endpoints', async () => {
    const p = new PreviewPresentation({}, 'en', () => BASE);
    await p.init();
    expect(p.payload()).toMatchObject({ locale: 'en', tokens: {}, locales: ['default'], themes: [], states: [] });
    expect(await p.setTheme('dark')).toBe(false);
    const failing = new PreviewPresentation({ listThemes: async () => { throw new Error('403'); }, effectiveLocalization: async () => { throw new Error('x'); } }, 'en', () => BASE);
    await failing.init();
    expect(failing.themes).toEqual([]);
    expect(failing.tokens).toEqual({});
  });
});

describe('PreviewController presentation messages', () => {
  it('sends locale, theme and states, keeps them for the next load, and passes requests on', () => {
    const posted: unknown[] = [];
    const win = {};
    const requests: unknown[] = [];
    const container = document.createElement('div');
    document.body.append(container);
    const c = new PreviewController({
      sandboxUrl: 'sandbox.html', container,
      callbacks: { onRequest: (id, method, args) => requests.push([id, method, args]) },
      createFrame: (_u, doc): FrameHandle => ({ element: doc.createElement('div'), window: () => win as MessageEventSource, post: (m: unknown) => posted.push(m) }),
    });
    const from = (data: unknown): void => c.handleMessage({ source: win as MessageEventSource, data });
    c.load(load());
    from({ vs: 1, type: 'ready' });
    posted.length = 0;
    c.setLocale('de', { high: 'Hoch' }, 'de', 4);
    c.setTheme({ '--vs-accent': '#fff' }, 'light', 5);
    c.setStates(STATES);
    expect(posted).toEqual([
      { vs: 1, type: 'locale', locale: 'de', tokens: { high: 'Hoch' }, resolved: 'de', request: 4 },
      { vs: 1, type: 'theme', theme: { '--vs-accent': '#fff' }, name: 'light', request: 5 },
      { vs: 1, type: 'states', states: STATES },
    ]);
    from({ vs: 1, type: 'request', id: 7, method: 'setTheme', args: 'dark' });
    from({ vs: 1, type: 'request', id: 8, method: 'steal', args: 'x' });
    expect(requests).toEqual([[7, 'setTheme', 'dark']]);
    // A restart loads with the latest choice.
    posted.length = 0;
    c.restart();
    from({ vs: 1, type: 'ready' });
    const reload = posted.find((m) => (m as { type: string }).type === 'load') as LoadPayload & { type: string };
    expect(reload).toMatchObject({ locale: 'de', tokens: { high: 'Hoch' }, resolved: 'de', theme: { '--vs-accent': '#fff' }, themeName: 'light', states: STATES });
    // Nothing that looks like a credential crosses into the frame.
    expect(JSON.stringify(reload)).not.toMatch(/token["']?\s*:\s*["']|bearer|authorization/i);
    c.dispose();
  });
});
