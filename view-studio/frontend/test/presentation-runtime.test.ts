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
 * The runtime services of docs/presentation.md without a view: the initial locale order, the Localizer (ETag,
 * 304, fallback display, latest call wins, persistence), the state catalogue (one request, reload of an unknown
 * name at most every 30 s, change listeners), the theme order (preview, override, own, realm default, none), the
 * page theme in a layout, `ctx.i18n` / `ctx.theming` / `ctx.states`, and the request shapes of `presentationOf`.
 */
import { describe, expect, it, vi } from 'vitest';
import { presentationOf, type PresentationBackend, type RuntimeBackend } from '../src/runtime/backend.js';
import {
  Localizer, NO_THEME, Presentation, STATE_RELOAD_MS, StateCatalog, initialLocale, intlLocale, localeStorageKey,
  normalizeLocale, themeStorageKey,
} from '../src/runtime/presentation.js';
import { FakePresentation, MemoryStorage, theme } from './presentation-fakes.js';

const runtime = (fake: PresentationBackend): RuntimeBackend => ({ realm: 'r1', presentation: fake } as unknown as RuntimeBackend);

function presentation(fake = new FakePresentation(), storage = new MemoryStorage(), extra: Partial<ConstructorParameters<typeof Presentation>[0]> = {}) {
  const p = new Presentation({ backend: runtime(fake), realm: 'r1', storage, managerLanguage: undefined, browserLanguage: '', ...extra });
  return { p, fake, storage };
}

describe('initial locale', () => {
  it('takes ?lang, then storage, then the Manager, then the browser, then default', () => {
    const storage = new MemoryStorage();
    storage.setItem(localeStorageKey('r1'), 'de');
    const all = { realm: 'r1', lang: 'tr-tr', storage, managerLanguage: 'fr', browserLanguage: 'nl-NL' };
    expect(initialLocale(all)).toBe('tr-TR');
    expect(initialLocale({ ...all, lang: undefined })).toBe('de');
    expect(initialLocale({ ...all, lang: '!!', storage: null })).toBe('fr');
    expect(initialLocale({ realm: 'r1', browserLanguage: 'nl_nl' })).toBe('nl-NL');
    expect(initialLocale({ realm: 'r1' })).toBe('default');
    // The stored choice is per realm.
    expect(initialLocale({ realm: 'other', storage })).toBe('default');
  });

  it('normalizes locale ids', () => {
    expect(normalizeLocale('EN-us')).toBe('en-US');
    expect(normalizeLocale('zh_hant_tw')).toBe('zh-Hant-TW');
    expect(normalizeLocale('en-US-u-ca-buddhist')).toBe('en-US');
    expect(normalizeLocale('default')).toBe('default');
    expect(normalizeLocale('e')).toBeUndefined();
    expect(normalizeLocale(3)).toBeUndefined();
  });

  it('maps default to the session locale for Intl', () => {
    expect(intlLocale('tr', 'en-US')).toBe('tr');
    expect(intlLocale('default', 'en-us')).toBe('en-US');
    expect(intlLocale('default', undefined)).toBe('en');
  });
});

describe('Localizer', () => {
  it('loads with an ETag and uses the cached map on 304', async () => {
    const fake = new FakePresentation();
    const l = new Localizer(fake, 'r1', null);
    expect(await l.load('tr')).toBe(true);
    expect(l.t('greet')).toBe('Merhaba');
    await l.load('default');
    await l.load('tr');
    expect(fake.calls).toEqual(['texts tr', 'texts default', expect.stringMatching(/^texts tr "tr-/)]);
    expect(l.counts).toEqual({ requests: 3, notModified: 1 });
    expect(l.t('greet')).toBe('Merhaba');
    expect(l.status).toBe('ready');
  });

  it('shows the key for an unknown text, and a fallback when one is given', async () => {
    const l = new Localizer(new FakePresentation(), 'r1', null);
    await l.load('default');
    expect(l.t('missing')).toBe('missing');
    expect(l.t('[[missing]]')).toBe('missing');
    expect(l.t('missing', 'Fallback')).toBe('Fallback');
    expect(l.resolve('A [[greet]] and [[missing]]!')).toBe('A Hello and missing!');
  });

  it('reports the resolved row: tr-TR falls back to tr', async () => {
    const l = new Localizer(new FakePresentation(), 'r1', null);
    await l.load('tr-TR');
    expect(l.locale).toBe('tr-TR');
    expect(l.resolved).toBe('tr');
    expect(l.locales()).toEqual(['default', 'tr']);
  });

  it('keeps the locale with an empty map when the request fails', async () => {
    const fake = new FakePresentation();
    fake.failLocales.add('tr');
    const l = new Localizer(fake, 'r1', null);
    await l.load('tr');
    expect(l.locale).toBe('tr');
    expect(l.status).toBe('failed');
    expect(l.t('greet')).toBe('greet');
  });

  it('lets the latest call win', async () => {
    const fake = new FakePresentation();
    let release!: () => void;
    const slow = new Promise<void>((r) => { release = r; });
    const original = fake.effectiveLocalization.bind(fake);
    fake.effectiveLocalization = async (locale, etag) => {
      if (locale === 'default') await slow;
      return original(locale, etag);
    };
    const l = new Localizer(fake, 'r1', null);
    const first = l.load('default');
    const second = l.load('tr');
    expect(await second).toBe(true);
    release();
    expect(await first).toBe(false);
    expect(l.locale).toBe('tr');
  });

  it('setLocale persists per realm unless told not to, awaits the listeners and rejects bad ids', async () => {
    const storage = new MemoryStorage();
    const l = new Localizer(new FakePresentation(), 'r1', storage);
    const seen: string[] = [];
    const off = l.onChange(async () => { await Promise.resolve(); seen.push(l.t('greet')); });
    await l.setLocale('tr');
    expect(seen).toEqual(['Merhaba']);
    expect(storage.getItem(localeStorageKey('r1'))).toBe('tr');
    await l.setLocale('default', { persist: false });
    expect(storage.getItem(localeStorageKey('r1'))).toBe('tr');
    off();
    await l.setLocale('tr');
    expect(seen).toEqual(['Merhaba', 'Hello']);
    await expect(l.setLocale('not a locale')).rejects.toThrow(/not a locale id/);
  });
});

describe('StateCatalog', () => {
  it('shares one request, revalidates with the ETag and notifies only on a change', async () => {
    const fake = new FakePresentation();
    let now = 0;
    const s = new StateCatalog(fake, () => now);
    const changed = vi.fn();
    s.onChange(changed);
    await Promise.all([s.load(), s.load()]);
    expect(fake.calls).toEqual(['states']);
    expect(s.names()).toEqual(['level']);
    expect(changed).not.toHaveBeenCalled();
    await s.load();
    expect(fake.calls).toEqual(['states', 'states "s1"']);
    expect(changed).not.toHaveBeenCalled();
    fake.states = { items: [{ name: 'other', baseType: 'STRING', rules: [] }] };
    fake.statesEtag = '"s2"';
    await s.load();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(s.names()).toEqual(['other']);
  });

  it('reloads for an unknown name at most once per 30 seconds', async () => {
    const fake = new FakePresentation();
    let now = 1000;
    const s = new StateCatalog(fake, () => now);
    await s.load();
    expect(s.get('nope')).toBeUndefined();
    expect(fake.calls).toEqual(['states']);
    now += STATE_RELOAD_MS - 1;
    s.get('nope');
    expect(fake.calls).toHaveLength(1);
    now += 1;
    s.get('nope');
    await s.load();
    expect(fake.calls.filter((c) => c.startsWith('states'))).toHaveLength(2);
    // A known name never reloads.
    now += STATE_RELOAD_MS * 2;
    s.get('level');
    expect(fake.calls.filter((c) => c.startsWith('states'))).toHaveLength(2);
  });

  it('evaluates by name and resolves labels through the caller', async () => {
    const s = new StateCatalog(new FakePresentation());
    await s.load();
    expect(s.evaluate('level', 70, (t) => t.replace('[[greet]]', 'Hi'))?.label).toBe('Hi');
    expect(s.evaluate('level', 10)?.label).toBe('low');
    expect(s.evaluate('missing', 10)).toBeUndefined();
  });
});

describe('Presentation themes', () => {
  it('resolves the root theme: preview, override, own, realm default, none', async () => {
    const { p, fake, storage } = presentation();
    expect(await p.rootTheme({})).toEqual({ name: 'plain', source: 'realm default', tokens: { '--vs-text': '#222222' } });
    expect((await p.rootTheme({ theme: theme('blue', { '--vs-accent': '#0000ff' }) })).source).toBe('view');
    expect((await p.rootTheme({ themeId: 'id-blue' })).name).toBe('blue');
    storage.setItem(themeStorageKey('r1'), 'dark');
    expect(await p.rootTheme({ themeId: 'id-blue' })).toMatchObject({ name: 'dark', source: 'override' });
    // The builder canvas shows the view's own look.
    expect(await p.rootTheme({ themeId: 'id-blue' }, { userOverride: false })).toMatchObject({ name: 'blue', source: 'view' });
    p.preview = { tokens: { '--vs-accent': '#abcdef', '--bad': 'x' } };
    expect(await p.rootTheme({})).toEqual({ name: null, source: 'preview', tokens: { '--vs-accent': '#abcdef' } });
    p.preview = { name: 'blue' };
    expect(await p.rootTheme({})).toMatchObject({ name: 'blue', source: 'preview' });
    p.preview = { name: 'gone' };
    expect(await p.rootTheme({})).toMatchObject({ name: 'dark', source: 'override' });
    // An override that no longer exists is skipped.
    storage.setItem(themeStorageKey('r1'), 'gone');
    p.preview = null;
    expect(await p.rootTheme({})).toMatchObject({ name: 'plain', source: 'realm default' });
    fake.realmDefault = undefined;
    const fresh = presentation(fake).p;
    expect(await fresh.rootTheme({})).toBe(NO_THEME);
  });

  it('reads a missing theme once (404 cached) and the realm default once per host', async () => {
    const { p, fake } = presentation();
    p.preview = { name: 'gone' };
    await p.rootTheme({});
    await p.rootTheme({});
    expect(fake.calls.filter((c) => c === 'theme gone')).toHaveLength(1);
    expect(fake.calls.filter((c) => c === 'default')).toHaveLength(1);
  });

  it('gives a page in a layout the layout theme unless useLayoutTheme is false', async () => {
    const { p } = presentation();
    const layout = { name: 'dark', source: 'view' as const, tokens: { '--vs-surface': '#111111' } };
    expect(await p.pageTheme({ themeId: 'id-blue' }, layout)).toEqual({ info: { name: 'dark', source: 'layout', tokens: { '--vs-surface': '#111111' } }, apply: false });
    expect(await p.pageTheme({ themeId: 'id-blue', useLayoutTheme: false }, layout)).toMatchObject({ info: { name: 'blue', source: 'view' }, apply: true });
    expect(await p.pageTheme({ useLayoutTheme: false }, layout)).toMatchObject({ info: { name: 'plain', source: 'realm default' }, apply: true });
  });

  it('ctx.theming stores the override, lists the themes and notifies the host root', async () => {
    const { p, storage } = presentation();
    const changed = vi.fn();
    p.onThemeChange(changed);
    const { theming } = p.services();
    expect(await theming.themes()).toEqual([{ name: 'dark', displayName: 'DARK' }, { name: 'blue', displayName: 'BLUE' }]);
    await theming.setTheme('dark');
    expect(storage.getItem(themeStorageKey('r1'))).toBe('dark');
    expect(changed).toHaveBeenCalledTimes(1);
    await theming.setTheme(null);
    expect(storage.getItem(themeStorageKey('r1'))).toBeNull();
    p.root = { name: 'x', source: 'override', tokens: {} };
    expect(theming.name).toBe('x');
  });
});

describe('Presentation locale and states', () => {
  it('loads texts and states in parallel on ready, never rejecting', async () => {
    const fake = new FakePresentation();
    fake.failLocales.add('default');
    const { p } = presentation(fake);
    await expect(p.ready()).resolves.toBeUndefined();
    expect(fake.calls).toEqual(['texts default', 'states']);
    expect(p.diagnostics().locale).toMatchObject({ requested: 'default', status: 'failed' });
    expect(p.diagnostics().states).toEqual({ status: 'ready', count: 1, names: ['level'] });
  });

  it('setLocale before the first load replaces the initial locale (no extra request)', async () => {
    const { p, fake, storage } = presentation();
    await p.setLocale('tr', { persist: false });
    expect(p.initialLocale).toBe('tr');
    expect(storage.getItem(localeStorageKey('r1'))).toBeNull();
    await p.ready();
    expect(fake.calls.filter((c) => c.startsWith('texts'))).toEqual(['texts tr']);
    await p.setLocale('default');
    expect(p.localizer.locale).toBe('default');
    expect(storage.getItem(localeStorageKey('r1'))).toBe('default');
  });

  it('ctx.i18n and ctx.states', async () => {
    const { p } = presentation(undefined, undefined, { lang: 'tr' });
    await p.ready();
    const { i18n, states } = p.services();
    expect(i18n.locale).toBe('tr');
    expect(i18n.resolved).toBe('tr');
    expect(i18n.locales()).toEqual(['default', 'tr']);
    expect(states.evaluate('level', 60)?.label).toBe('Merhaba');
    await i18n.setLocale('default');
    expect(states.evaluate('level', 60)?.label).toBe('Hello');
    expect(states.get('level')?.baseType).toBe('NUMBER');
  });
});

describe('presentationOf', () => {
  it('derives the requests from a test backend: paths, no locale query for default, 204, 404', async () => {
    const urls: string[] = [];
    const answers: Record<string, { status: number; body?: unknown }> = {
      '/api/r1/view-studio/localization/effective': { status: 200, body: { requested: 'default', resolved: 'default', tokens: { a: 'A' }, locales: ['default'] } },
      '/api/r1/view-studio/localization/effective?locale=tr-TR': { status: 200, body: { requested: 'tr-TR', resolved: 'tr', tokens: { a: 'B' }, locales: ['default', 'tr'] } },
      '/api/r1/view-studio/themes': { status: 200, body: { items: [{ id: '1', name: 'dark', displayName: 'Dark' }] } },
      '/api/r1/view-studio/themes/default': { status: 204 },
      '/api/r1/view-studio/themes/by-name/a%20b': { status: 404, body: { error: 'NOT_FOUND' } },
      '/api/r1/view-studio/states?full=true': { status: 200, body: { items: [] } },
    };
    const backend = {
      realm: 'r1',
      request: async (_m: string, url: string) => {
        urls.push(url);
        return { status: answers[url]?.status ?? 500, body: answers[url]?.body };
      },
    } as unknown as RuntimeBackend;
    const pb = presentationOf(backend);
    expect((await pb.effectiveLocalization('default')).body?.tokens).toEqual({ a: 'A' });
    expect((await pb.effectiveLocalization('tr-TR')).body?.resolved).toBe('tr');
    expect(await pb.listThemes()).toEqual([{ id: '1', name: 'dark', displayName: 'Dark' }]);
    expect(await pb.defaultTheme()).toBeUndefined();
    await expect(pb.themeByName('a b')).rejects.toMatchObject({ status: 404 });
    expect((await pb.stateDefinitions()).body).toEqual({ items: [] });
    expect(urls.every((u) => !/token|auth/i.test(u))).toBe(true);
  });
});
