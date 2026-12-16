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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appFileUrl } from '../src/app-base.js';
import { BUILD_ID, versioned } from '../src/build-id.js';
import { mountManagerPage, type OrWidgetsPage } from '../src/view-studio.js';
import type { Session } from '../src/core/session.js';
import { studioModuleUrl } from '../src/shell/manager-shell.js';
import { closesOpenWidget, parseHash, toHash } from '../src/shell/routes.js';
import { dialogKeyAction, LiveAnnouncer } from '../src/ui/a11y.js';

describe('hash routes', () => {
  it.each([
    ['', { kind: 'widgets', route: '' }],
    ['#/widgets', { kind: 'widgets', route: '' }],
    ['#/widgets/libraries', { kind: 'widgets', route: 'libraries' }],
    ['#/widgets/0b9c6a3e-1111-4c2d-9e0f-123456789abc', { kind: 'widgets', route: '0b9c6a3e-1111-4c2d-9e0f-123456789abc' }],
    ['#/views', { kind: 'views', route: '' }],
    ['#/assets/false/x', { kind: 'widgets', route: '' }],
    ['#/widgets/%E0%A4%A', { kind: 'widgets', route: '%E0%A4%A' }],
  ])('parses %s', (hash, route) => {
    expect(parseHash(hash)).toEqual(route);
  });

  it('round trips', () => {
    for (const r of [{ kind: 'widgets', route: 'libraries' }, { kind: 'widgets', route: '' }, { kind: 'views', route: '' }] as const) {
      expect(parseHash(toHash(r))).toEqual(r);
    }
  });

  it('asks before closing the open widget only', () => {
    expect(closesOpenWidget('', 'abc')).toBe(false);
    expect(closesOpenWidget('abc', 'libraries')).toBe(false);
    expect(closesOpenWidget('abc', 'abc')).toBe(false);
    expect(closesOpenWidget('abc', 'def')).toBe(true);
    expect(closesOpenWidget('abc', '')).toBe(true);
  });
});

describe('widgets page in the Manager (hash mode)', () => {
  let host: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    history.replaceState(null, '', '/manager/#/widgets/libraries');
    host = document.createElement('div');
    document.body.append(host);
  });

  afterEach(() => {
    host.remove();
    vi.useRealTimers();
  });

  // Without a session the page renders "Loading"; routing does not need more.
  const mount = (): OrWidgetsPage => mountManagerPage('widgets', host, undefined as unknown as Session) as OrWidgetsPage;

  it('starts on the route of the hash and follows back, forward and typed URLs', async () => {
    const page = mount();
    expect(page.hashRouting).toBe(true);
    expect(page.route).toBe('libraries');
    await page.updateComplete;
    expect(page.view).toBe('libraries');
    history.pushState(null, '', '#/widgets/abc');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await vi.advanceTimersByTimeAsync(0);
    expect(page.route).toBe('abc');
    expect(page.view).toBe('studio');
    expect(page.widgetId).toBe('abc');
    // A pushState of somebody else (the Manager's router fires no event for it) is found by the poll.
    history.pushState(null, '', '#/widgets');
    await vi.advanceTimersByTimeAsync(300);
    expect(page.route).toBe('');
    // Another Manager page: left to the Manager (it replaces the element).
    history.pushState(null, '', '#/assets');
    await vi.advanceTimersByTimeAsync(300);
    expect(page.route).toBe('');
  });

  it('pushes its own navigation as a history entry and stops watching when removed', async () => {
    const page = mount();
    await page.updateComplete;
    (page as unknown as { navigate(route: string): void }).navigate('xyz');
    expect(location.hash).toBe('#/widgets/xyz');
    expect(page.route).toBe('xyz');
    host.remove();
    history.pushState(null, '', '#/widgets/libraries');
    await vi.advanceTimersByTimeAsync(1000);
    expect(page.route).toBe('xyz');
  });

  it('reverts the hash when the user keeps unsaved changes', async () => {
    history.replaceState(null, '', '/manager/#/widgets/abc');
    const page = mount();
    await page.updateComplete;
    page.confirmLeave = () => Promise.resolve(false);
    history.pushState(null, '', '#/widgets/def');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await vi.advanceTimersByTimeAsync(0);
    expect(page.route).toBe('abc');
    expect(location.hash).toBe('#/widgets/abc');
    // The Libraries view keeps the widget open: no question.
    history.pushState(null, '', '#/widgets/libraries');
    await vi.advanceTimersByTimeAsync(300);
    expect(page.route).toBe('libraries');
  });
});

describe('build id', () => {
  it('versions stable file URLs', () => {
    expect(versioned('https://h/view-studio/sandbox.html', 'abc123')).toBe('https://h/view-studio/sandbox.html?v=abc123');
    expect(versioned('https://h/x.html?a=1&v=old', 'n')).toBe('https://h/x.html?a=1&v=n');
    expect(appFileUrl('sandbox.html', 'https://h/view-studio/')).toBe(`https://h/view-studio/sandbox.html?v=${encodeURIComponent(BUILD_ID)}`);
    expect(BUILD_ID).toMatch(/^[A-Za-z0-9._-]{1,64}$/);
  });

  it('loads view-studio.js with the build id from the Manager shell', () => {
    expect(studioModuleUrl(new URL('https://h/view-studio/manager-shell.js?v=abc'), false, 'abc')).toBe('https://h/view-studio/view-studio.js?v=abc');
    expect(studioModuleUrl(new URL('https://h/'), true, 'abc')).toBe('https://h/src/view-studio.ts');
  });
});

describe('accessibility helpers', () => {
  it('announces the last message after clearing the live region', () => {
    vi.useFakeTimers();
    const writes: string[] = [];
    const a = new LiveAnnouncer((t) => writes.push(t), 50);
    a.announce('Draft saved.');
    a.announce('Published version 2.');
    expect(writes).toEqual(['', '']);
    vi.advanceTimersByTime(50);
    expect(writes).toEqual(['', '', 'Published version 2.']);
    a.announce('Published version 2.');
    vi.advanceTimersByTime(50);
    expect(writes.slice(-2)).toEqual(['', 'Published version 2.']);
    a.dispose();
    vi.useRealTimers();
  });

  const key = (k: string, target: Element, mods: Partial<KeyboardEvent> = {}) => ({
    key: k, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, isComposing: false, defaultPrevented: false,
    composedPath: () => [target], ...mods,
  });

  it('maps Enter and Escape in dialog forms', () => {
    const input = document.createElement('input');
    const file = document.createElement('input');
    file.type = 'file';
    const button = document.createElement('button');
    const area = document.createElement('textarea');
    expect(dialogKeyAction(key('Enter', input))).toBe('submit');
    expect(dialogKeyAction(key('Escape', input))).toBe('cancel');
    expect(dialogKeyAction(key('Escape', button))).toBe('cancel');
    expect(dialogKeyAction(key('Enter', button))).toBeUndefined();
    expect(dialogKeyAction(key('Enter', area))).toBeUndefined();
    expect(dialogKeyAction(key('Enter', file))).toBeUndefined();
    expect(dialogKeyAction(key('Enter', input, { shiftKey: true }))).toBeUndefined();
    expect(dialogKeyAction(key('Enter', input, { isComposing: true }))).toBeUndefined();
    expect(dialogKeyAction(key('a', input))).toBeUndefined();
  });
});
