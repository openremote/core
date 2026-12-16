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

import { afterEach, describe, expect, it, vi } from 'vitest';
import { WidgetHost, resolveTokens, sameValue, type WidgetContext, type WidgetHostOptions, type WidgetInstance } from '../src/core/widget-host.js';
import { normalizeManifest } from '../src/core/manifest.js';

const manifest = normalizeManifest({
  name: 'test-widget', displayName: 'Test', category: 'Test',
  properties: {
    title: { baseType: 'STRING', defaultValue: 'T', localizable: true },
    value: { baseType: 'NUMBER', defaultValue: 1 },
    data: { baseType: 'JSON' },
  },
  events: ['Clicked'], services: ['Refresh'],
});

/** Resize observers created through the stubbed global, to check that they are released. */
const observers: Array<{ disconnected: boolean; cb: ResizeObserverCallback }> = [];
class FakeResizeObserver {
  readonly record: { disconnected: boolean; cb: ResizeObserverCallback };
  constructor(cb: ResizeObserverCallback) {
    this.record = { disconnected: false, cb };
    observers.push(this.record);
  }
  observe(): void { /* no layout in tests */ }
  unobserve(): void { /* nothing */ }
  disconnect(): void { this.record.disconnected = true; }
}

function host(widget: WidgetInstance | (new () => WidgetInstance), extra: Partial<WidgetHostOptions> = {}): { host: WidgetHost; errors: Array<[string, unknown]> } {
  const errors: Array<[string, unknown]> = [];
  const parent = document.createElement('div');
  document.body.append(parent);
  const h = new WidgetHost({
    parent, module: { default: widget }, manifest, mode: 'preview', realm: 'r', locale: 'en',
    tokens: { 'title.key': 'Localized' },
    onError: (phase, e) => errors.push([phase, e]),
    ...extra,
  });
  return { host: h, errors };
}

afterEach(() => {
  vi.unstubAllGlobals();
  observers.length = 0;
  document.body.replaceChildren();
});

describe('WidgetHost', () => {
  it('mounts into a shadow root before the first update, which carries every property', async () => {
    const calls: string[] = [];
    class W implements WidgetInstance {
      mount(root: ShadowRoot): void {
        calls.push(`mount:${root instanceof ShadowRoot}`);
      }
      update(changed: string[], all: Record<string, unknown>): void {
        calls.push(`update:${changed.join(',')}:${JSON.stringify(all)}`);
      }
    }
    const { host: h } = host(W, { props: { value: 5, data: { a: 1 } } });
    // Nothing is delivered before mount.
    h.setProps({ value: 6 });
    await Promise.resolve();
    expect(calls).toEqual([]);
    expect(await h.mount()).toBe(true);
    expect(calls).toEqual(['mount:true', 'update:title,value,data:{"title":"T","value":6,"data":{"a":1}}']);
  });

  it('batches property changes of one microtask and only names values that changed', async () => {
    const updates: string[][] = [];
    const { host: h } = host(class { update(changed: string[]): void { updates.push(changed); } });
    await h.mount();
    updates.length = 0;
    h.setProps({ value: 1 }); // same as the default: no change
    h.setProps({ title: 'A' });
    h.setProps({ data: { x: [1, 2] } });
    h.setProps({ value: 2 });
    await new Promise((r) => setTimeout(r, 0));
    expect(updates).toEqual([['title', 'data', 'value']]);
    h.setProps({ data: { x: [1, 2] } }); // structurally equal
    await new Promise((r) => setTimeout(r, 0));
    expect(updates).toHaveLength(1);
  });

  it('resolves [[tokens]] of localizable string properties', async () => {
    let seen: unknown;
    const { host: h } = host(class { update(_c: string[], all: Record<string, unknown>): void { seen = all['title']; } });
    await h.mount();
    h.setProps({ title: 'Hello [[title.key]] [[missing]]' });
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toBe('Hello Localized missing');
  });

  it('ignores undeclared and mistyped values with a warning', async () => {
    const warnings: string[] = [];
    const { host: h } = host(class {}, { onWarn: (m) => warnings.push(m) });
    await h.mount();
    h.setProps({ unknown: 1, value: 'not a number' });
    expect(h.currentProps['value']).toBe(1);
    expect(warnings).toHaveLength(2);
  });

  it('releases onResize observers and timers on destroy even when destroy() throws', async () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const ticks = vi.fn();
    const { host: h, errors } = host(class {
      mount(_root: ShadowRoot, ctx: WidgetContext): void {
        ctx.onResize(() => undefined);
        ctx.onResize(() => undefined);
        ctx.setInterval(ticks, 5);
      }
      destroy(): void { throw new Error('destroy failed'); }
    });
    await h.mount();
    expect(observers).toHaveLength(2);
    expect(() => h.destroy()).not.toThrow();
    expect(observers.every((o) => o.disconnected)).toBe(true);
    expect(errors.map(([phase]) => phase)).toEqual(['destroy']);
    expect(h.element.isConnected).toBe(false);
    await new Promise((r) => setTimeout(r, 25));
    expect(ticks).not.toHaveBeenCalled();
  });

  it('reports errors of every phase without throwing', async () => {
    const { host: failing, errors } = host(class { mount(): void { throw new Error('mount boom'); } });
    await expect(failing.mount()).resolves.toBe(false);
    expect(errors.map(([p]) => p)).toEqual(['mount']);

    const rejected = host(class { mount(): Promise<void> { return Promise.reject(new Error('async boom')); } });
    await expect(rejected.host.mount()).resolves.toBe(false);
    expect(rejected.errors.map(([p]) => p)).toEqual(['mount']);

    const noClass = host({} as WidgetInstance);
    await expect(noClass.host.mount()).resolves.toBe(false);

    const updating = host(class {
      update(): void { throw new Error('update boom'); }
      invoke(): void { throw new Error('invoke boom'); }
    });
    await updating.host.mount();
    updating.host.setProps({ value: 9 });
    await new Promise((r) => setTimeout(r, 0));
    await expect(updating.host.invoke('Refresh', {})).resolves.toBeUndefined();
    expect(updating.errors.map(([p]) => p)).toEqual(['update', 'update', 'invoke']);
  });

  it('passes emit and setProp through, and stops them after destroy', async () => {
    let ctx: WidgetContext | undefined;
    const emitted: unknown[] = [];
    const set: unknown[] = [];
    const { host: h } = host(class { mount(_r: ShadowRoot, c: WidgetContext): void { ctx = c; } }, {
      onEmit: (e, p) => emitted.push([e, p]),
      onSetProp: (n, v) => set.push([n, v]),
    });
    await h.mount();
    ctx?.emit('Clicked', { x: 1 });
    ctx?.setProp('value', 42);
    expect(ctx?.getProp('value')).toBe(42);
    h.destroy();
    ctx?.emit('Clicked', 2);
    ctx?.setProp('value', 43);
    expect(emitted).toEqual([['Clicked', { x: 1 }]]);
    expect(set).toEqual([['value', 42]]);
  });

  it('keeps widget CSS inside its shadow root', async () => {
    const before = document.adoptedStyleSheets.length;
    const { host: h } = host(class {}, { css: 'body, :root, * { display: none !important; }' });
    await h.mount();
    expect(document.adoptedStyleSheets.length).toBe(before);
    expect(document.querySelectorAll('style').length).toBe(0);
    const inShadow = h.root.adoptedStyleSheets.length + h.root.querySelectorAll('style').length;
    expect(inShadow).toBe(1);
  });

  it('returns service results', async () => {
    const { host: h } = host(class { invoke(s: string, a: unknown): unknown { return Promise.resolve([s, a]); } });
    await h.mount();
    expect(await h.invoke('Refresh', 1)).toEqual(['Refresh', 1]);
  });
});

describe('helpers', () => {
  it('compares JSON like values structurally', () => {
    expect(sameValue({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(sameValue({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameValue([1], { 0: 1 })).toBe(false);
    expect(sameValue(Number.NaN, Number.NaN)).toBe(true);
  });

  it('resolves tokens', () => {
    expect(resolveTokens('[[a]] and [[b]]', { a: 'A' })).toBe('A and b');
  });
});

describe('WidgetHost services (docs/widgets.md: ctx.navigation, ctx.menus)', () => {
  it('are absent without services; with them frozen, released on destroy, and a failed navigate resolves false', async () => {
    let seen: WidgetContext | undefined;
    class W implements WidgetInstance {
      mount(_root: ShadowRoot, ctx: WidgetContext): void { seen = ctx; }
    }
    const plain = host(W);
    await plain.host.mount();
    expect(seen?.navigation).toBeUndefined();
    expect(seen?.menus).toBeUndefined();
    plain.host.destroy();

    type Listener = (location: { view: string; params: Record<string, unknown> }) => void;
    const listeners = new Set<Listener>();
    let fail = false;
    const navigation = {
      current: () => ({ view: 'p1', params: {} }),
      navigate: () => (fail ? Promise.reject(new Error('gone')) : Promise.resolve(true)),
      open: () => undefined,
      hrefFor: (v: string) => `#/run/${v}`,
      onChange: (cb: Listener) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
      back: () => undefined,
    };
    const menus = { effective: async (name: string) => ({ name, items: [] }) };
    const { host: h } = host(W, { services: { navigation, menus } });
    await h.mount();
    const ctx = seen as WidgetContext;
    expect(Object.isFrozen(ctx.navigation)).toBe(true);
    expect(ctx.navigation?.hrefFor('p2')).toBe('#/run/p2');
    expect(await ctx.navigation?.navigate('p2')).toBe(true);
    fail = true;
    expect(await ctx.navigation?.navigate('p2')).toBe(false);
    expect((await ctx.menus?.effective('main'))?.name).toBe('main');
    ctx.navigation?.onChange(() => undefined);
    const off = ctx.navigation?.onChange(() => undefined);
    off?.();
    expect(listeners.size).toBe(1);
    h.destroy();
    expect(listeners.size).toBe(0);
    fail = false;
    expect(await ctx.navigation?.navigate('p2')).toBe(false);
  });
});

describe('WidgetHost locale, theme and states (docs/presentation.md)', () => {
  it('switches the locale without remounting: re-resolves localizable properties, then localeChanged', async () => {
    const calls: string[] = [];
    let ctxSeen: WidgetContext | undefined;
    class W implements WidgetInstance {
      mount(_root: ShadowRoot, ctx: WidgetContext): void { calls.push('mount'); ctxSeen = ctx; }
      update(changed: string[], all: Record<string, unknown>): void { calls.push(`update:${changed.join(',')}:${String(all['title'])}`); }
      localeChanged(locale: string): void { calls.push(`locale:${locale}:${ctxSeen?.locale}:${ctxSeen?.t('title.key', '?')}`); }
      destroy(): void { calls.push('destroy'); }
    }
    const { host: h } = host(W, { props: { title: 'A [[title.key]] B' } });
    await h.mount();
    expect(calls).toEqual(['mount', 'update:title,value:A Localized B']);
    calls.length = 0;
    await h.setLocale('tr', { 'title.key': 'Yerel' });
    expect(calls).toEqual(['update:title:A Yerel B', 'locale:tr:tr:Yerel']);
    calls.length = 0;
    // Same text: no update, localeChanged still called.
    await h.setLocale('tr-TR', { 'title.key': 'Yerel' });
    expect(calls).toEqual(['locale:tr-TR:tr-TR:Yerel']);
    // A property set later keeps its raw value for the next switch.
    h.setProps({ title: '[[other]]' });
    await new Promise((r) => setTimeout(r, 0));
    calls.length = 0;
    await h.setLocale('en', { other: 'Other' });
    expect(calls).toEqual(['update:title:Other', 'locale:en:en:?']);
    expect(calls.filter((c) => c === 'mount' || c === 'destroy')).toEqual([]);
  });

  it('replaces ctx.theme and calls themeChanged; statesChanged when present', async () => {
    const seen: unknown[] = [];
    let ctxSeen: WidgetContext | undefined;
    class W implements WidgetInstance {
      mount(_root: ShadowRoot, ctx: WidgetContext): void { ctxSeen = ctx; }
      update(): void { /* nothing */ }
      themeChanged(theme: Record<string, string>): void { seen.push(['theme', theme['--vs-accent'], ctxSeen?.theme['--vs-accent']]); }
      statesChanged(): void { seen.push('states'); }
    }
    const { host: h } = host(W, { theme: { '--vs-accent': '#111111' } });
    await h.mount();
    expect(ctxSeen?.theme['--vs-accent']).toBe('#111111');
    await h.setTheme({ '--vs-accent': '#222222' });
    await h.statesChanged();
    expect(seen).toEqual([['theme', '#222222', '#222222'], 'states']);
  });

  it('works for widgets without the optional methods, and does nothing after destroy', async () => {
    const updates: string[][] = [];
    const { host: h, errors } = host(class { update(changed: string[]): void { updates.push(changed); } }, { props: { title: '[[title.key]]' } });
    await h.mount();
    await h.setLocale('tr', { 'title.key': 'X' });
    await h.setTheme({});
    await h.statesChanged();
    expect(updates).toEqual([['title', 'value'], ['title']]);
    h.destroy();
    await h.setLocale('en', { 'title.key': 'Y' });
    expect(updates).toHaveLength(2);
    expect(errors).toEqual([]);
  });

  it('gives ctx.i18n, ctx.theming and ctx.states frozen, and no-ops for a destroyed widget', async () => {
    const setLocale = vi.fn(async () => undefined);
    const setTheme = vi.fn(async () => undefined);
    let ctxSeen: WidgetContext | undefined;
    const { host: h } = host(class { mount(_r: ShadowRoot, ctx: WidgetContext): void { ctxSeen = ctx; } update(): void { /* */ } }, {
      services: {
        i18n: { locale: 'tr', resolved: 'tr', locales: () => ['default', 'tr'], setLocale },
        theming: { name: 'dark', themes: async () => [], setTheme },
        states: { evaluate: () => ({ rule: 0, label: 'L' }), get: () => undefined },
      },
    });
    await h.mount();
    const ctx = ctxSeen as WidgetContext;
    expect(Object.isFrozen(ctx.i18n)).toBe(true);
    expect(ctx.i18n?.locale).toBe('tr');
    expect(ctx.theming?.name).toBe('dark');
    expect(ctx.states?.evaluate('x', 1)?.label).toBe('L');
    await ctx.i18n?.setLocale('en');
    expect(setLocale).toHaveBeenCalledWith('en');
    h.destroy();
    await ctx.i18n?.setLocale('de');
    await ctx.theming?.setTheme('x');
    expect(setLocale).toHaveBeenCalledTimes(1);
    expect(setTheme).not.toHaveBeenCalled();
  });
});
