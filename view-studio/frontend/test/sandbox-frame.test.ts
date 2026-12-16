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
 * The frame runtime (src/sandbox/frame.ts) in happy-dom: what it posts to the parent for console output, errors
 * and unhandled rejections of the widget and of a browser extension's script. Extension code is simulated with
 * functions named by `//# sourceURL=chrome-extension://...` (V8 then reports that URL in stacks); widget code runs
 * from `blob:` URLs in the real frame, simulated the same way.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type Posted = Record<string, unknown>;
const LEVELS = ['log', 'info', 'warn', 'error'] as const;
const saved = Object.fromEntries(LEVELS.map((l) => [l, console[l]])) as Record<(typeof LEVELS)[number], (...a: unknown[]) => void>;
let posted: Posted[] = [];
let readyPosted = false;

const EXT = 'chrome-extension://nkbihfbeogaeaoehlefnkodbefgpgknn/scripts/inpage.js';
const WIDGET = 'blob:null/8c1b2f3e-aaaa-bbbb-cccc-1234567890ab';

/** A function whose code location in stacks is `url` (test helper; `new Function` is not used by the product). */
function scriptAt<T extends unknown[]>(url: string, params: string[], body: string): (...args: T) => unknown {
  return new Function(...params, `${body}\n//# sourceURL=${url}`) as (...args: T) => unknown;
}

function errorEvent(init: { error?: unknown; filename?: string; message?: string; lineno?: number }): Event {
  const event = new Event('error');
  Object.defineProperties(event, {
    error: { value: init.error ?? null }, filename: { value: init.filename ?? '' },
    message: { value: init.message ?? '' }, lineno: { value: init.lineno ?? 0 },
  });
  return event;
}

function rejection(reason: unknown): Event {
  const event = new Event('unhandledrejection');
  Object.defineProperty(event, 'reason', { value: reason });
  return event;
}

const sent = (type: string): Posted[] => posted.filter((m) => m['type'] === type);

beforeAll(async () => {
  const stage = document.createElement('div');
  stage.id = 'stage';
  document.body.append(stage);
  expect(window.parent).toBe(window);
  vi.spyOn(window, 'postMessage').mockImplementation(((message: unknown) => { posted.push(message as Posted); }) as typeof window.postMessage);
  // The frame keeps the console methods it finds as "original": quiet ones here.
  for (const l of LEVELS) console[l] = () => undefined;
  await import('../src/sandbox/frame.js');
  readyPosted = posted.some((m) => m['type'] === 'ready');
});

afterAll(() => {
  for (const l of LEVELS) console[l] = saved[l];
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

beforeEach(() => {
  posted = [];
});

describe('preview frame runtime', () => {
  it('started and forwards console output of the test itself unmarked (harness check)', () => {
    expect(readyPosted).toBe(true);
    console.log('hello');
    expect(sent('console')).toEqual([{ vs: 1, type: 'console', level: 'log', args: ['hello'] }]);
  });

  it('forwards the widget\'s console output unmarked', () => {
    const widgetLog = scriptAt<[string]>(WIDGET, ['m'], 'console.error(m);');
    widgetLog('widget failed');
    expect(sent('console')).toEqual([{ vs: 1, type: 'console', level: 'error', args: ['widget failed'] }]);
  });

  it('marks console output of a browser extension\'s script and lowers error to warn', () => {
    const extWarn = scriptAt<[string]>(EXT, ['m'], 'console.warn(m);');
    const extError = scriptAt<[string]>(EXT, ['m'], 'console.error(m);');
    extWarn('Error restoring session i: Failed to connect to MetaMask');
    extError('boom');
    expect(sent('console')).toEqual([
      { vs: 1, type: 'console', level: 'warn', args: ['Error restoring session i: Failed to connect to MetaMask'], origin: 'extension' },
      { vs: 1, type: 'console', level: 'warn', args: ['boom'], origin: 'extension' },
    ]);
  });

  it('keeps output of extension code called by the widget as the widget\'s', () => {
    const extWarn = scriptAt<[string]>(EXT, ['m'], 'console.warn(m);');
    const widget = scriptAt<[(m: string) => void]>(WIDGET, ['f'], 'f("via the widget");');
    widget(extWarn as (m: string) => void);
    expect(sent('console')).toEqual([{ vs: 1, type: 'console', level: 'warn', args: ['via the widget'] }]);
  });

  it('does not report errors and rejections of an extension as widget errors', () => {
    const make = scriptAt<[]>(EXT, [], 'const e = new Error("Failed to connect to MetaMask"); e.name = "i"; return e;');
    const error = make() as Error;
    window.dispatchEvent(errorEvent({ error, filename: EXT, message: 'Uncaught i: Failed to connect to MetaMask' }));
    window.dispatchEvent(rejection(error));
    window.dispatchEvent(errorEvent({ filename: EXT, message: 'Uncaught TypeError: x' }));
    expect(sent('error')).toEqual([]);
    expect(sent('console')).toEqual([
      { vs: 1, type: 'console', level: 'warn', args: ['Uncaught i: Failed to connect to MetaMask'], origin: 'extension' },
      { vs: 1, type: 'console', level: 'warn', args: ['Uncaught (in promise) i: Failed to connect to MetaMask'], origin: 'extension' },
      { vs: 1, type: 'console', level: 'warn', args: ['Uncaught TypeError: x'], origin: 'extension' },
    ]);
  });

  // README browser checklist, watchdog snippet 1: the frame answers `ping` only for messages whose `source` it reads
  // as the parent window, so a widget that makes `MessageEvent.prototype.source` read null silences it. (happy-dom
  // keeps `source` as an own field, so the prototype override itself can only be checked in a browser.)
  it('answers ping only for messages whose source is the parent window', () => {
    const ping = { vs: 1, type: 'ping', n: 7 };
    window.dispatchEvent(new MessageEvent('message', { data: ping, source: window }));
    expect(sent('pong')).toEqual([{ vs: 1, type: 'pong', n: 7 }]);
    posted = [];
    window.dispatchEvent(new MessageEvent('message', { data: ping, source: null }));
    expect(sent('pong')).toEqual([]);
  });

  it('still reports the widget\'s errors and rejections as runtime errors', () => {
    const make = scriptAt<[]>(WIDGET, [], 'return new TypeError("x is undefined");');
    const error = make() as Error;
    window.dispatchEvent(errorEvent({ error, filename: WIDGET, message: 'Uncaught TypeError: x is undefined', lineno: 1 }));
    window.dispatchEvent(rejection(error));
    window.dispatchEvent(rejection('plain reason'));
    expect(sent('console')).toEqual([]);
    expect(sent('error').map((m) => [m['phase'], m['message']])).toEqual([
      ['runtime', 'TypeError: x is undefined'],
      ['runtime', 'TypeError: x is undefined'],
      ['runtime', 'plain reason'],
    ]);
  });
});

describe('preview services (docs/widgets.md, Optional services)', () => {
  it('navigation is recorded in the console, never performed; menus are a sample; nothing carries a token', async () => {
    const { previewServices } = await import('../src/sandbox/frame.js');
    const services = previewServices();
    const before = location.href;
    expect(await services.navigation?.navigate('machine-detail', { assetId: 'a1' })).toBe(false);
    services.navigation?.open('https://example.org/help', '_blank');
    expect(location.href).toBe(before);
    expect(sent('console').map((m) => (m['args'] as string[])[0])).toEqual([
      '[preview] navigate("machine-detail", {"assetId":"a1"}) (not performed here)',
      '[preview] open("https://example.org/help", _blank) (not performed here)',
    ]);
    const menu = await services.menus?.effective('main');
    expect(menu?.items.length).toBeGreaterThan(0);
    expect(JSON.stringify(posted)).not.toMatch(/token|Bearer/i);
  });
});
