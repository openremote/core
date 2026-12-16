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
import { parseFrameMessage, parseParentMessage, type LoadPayload } from '../src/sandbox/protocol.js';
import { PreviewController, STOPPED_MESSAGE, type FrameHandle, type PreviewStatus } from '../src/sandbox/preview-controller.js';
import { createLoopGuard, instrumentLoops } from '../src/sandbox/loop-guard.js';
import { errorEventFromExtension, errorFromExtension, isExtensionUrl, stackFromExtension } from '../src/sandbox/extension-origin.js';
import sandboxTemplate from '../sandbox.html?raw';

describe('protocol validation', () => {
  it('accepts well formed frame messages', () => {
    expect(parseFrameMessage({ vs: 1, type: 'ready' })).toEqual({ vs: 1, type: 'ready' });
    expect(parseFrameMessage({ vs: 1, type: 'mounted', seq: 3, duration: 12.5 })).toEqual({ vs: 1, type: 'mounted', seq: 3, duration: 12.5 });
    expect(parseFrameMessage({ vs: 1, type: 'error', seq: 1, phase: 'mount', message: 'x' })).toEqual({ vs: 1, type: 'error', seq: 1, phase: 'mount', message: 'x', stack: '' });
    expect(parseFrameMessage({ vs: 1, type: 'console', level: 'warn', args: ['a'] })?.type).toBe('console');
  });

  it.each([
    null, 'string', [], { type: 'ready' }, { vs: 2, type: 'ready' }, { vs: 1, type: 'unknown' },
    { vs: 1, type: 'mounted', seq: -1, duration: 1 }, { vs: 1, type: 'mounted', seq: 1.5, duration: 1 },
    { vs: 1, type: 'console', level: 'debug', args: [] }, { vs: 1, type: 'console', level: 'log', args: [{}] },
    { vs: 1, type: 'error', seq: 1, phase: 'evil', message: 'x' }, { vs: 1, type: 'event', name: 5 },
    { vs: 1, type: 'pong' },
  ])('drops malformed frame message %j', (data) => {
    expect(parseFrameMessage(data)).toBeNull();
  });

  it('validates parent messages', () => {
    const load = { vs: 1, type: 'load', seq: 1, code: '', css: '', manifest: {}, props: {}, libraries: { imports: {}, styles: {}, scripts: {} }, theme: {}, locale: 'en', tokens: {} };
    expect(parseParentMessage(load)).not.toBeNull();
    expect(parseParentMessage({ ...load, libraries: { imports: { a: 1 }, styles: {}, scripts: {} } })).toBeNull();
    expect(parseParentMessage({ ...load, realm: 5 })).toBeNull();
    expect(parseParentMessage({ vs: 1, type: 'resize', width: 10, height: -1 })).toBeNull();
    expect(parseParentMessage({ vs: 1, type: 'invoke', seq: 1, service: '' })).toBeNull();
    expect(parseParentMessage({ vs: 1, type: 'ping', n: 1 })).not.toBeNull();
  });

  it('accepts console output marked as a browser extension\'s and nothing else as origin', () => {
    expect(parseFrameMessage({ vs: 1, type: 'console', level: 'warn', args: ['a'], origin: 'extension' }))
      .toEqual({ vs: 1, type: 'console', level: 'warn', args: ['a'], origin: 'extension' });
    expect(parseFrameMessage({ vs: 1, type: 'console', level: 'warn', args: ['a'] })).toEqual({ vs: 1, type: 'console', level: 'warn', args: ['a'] });
    expect(parseFrameMessage({ vs: 1, type: 'console', level: 'warn', args: ['a'], origin: 'widget' })).toBeNull();
  });
});

// Stacks as browsers print them. The wallet extension case is the one seen in desktop Chrome.
const CHROME_EXTENSION_STACK = 'i: Failed to connect to MetaMask\n'
  + '    at Object.connect (chrome-extension://nkbihfbeogaeaoehlefnkodbefgpgknn/scripts/inpage.js:1:52345)\n'
  + '    at async Object.restore (chrome-extension://nkbihfbeogaeaoehlefnkodbefgpgknn/scripts/inpage.js:1:60001)';
const FIREFOX_EXTENSION_STACK = 'connect@moz-extension://0d8e4c2a-1111-4a5b-9c3d-123456789abc/inpage.js:1:52345\n'
  + 'restore@moz-extension://0d8e4c2a-1111-4a5b-9c3d-123456789abc/inpage.js:1:60001\n';
const SAFARI_EXTENSION_STACK = 'connect@safari-web-extension://ABCDEF/inpage.js:1:52345\nrestore@safari-web-extension://ABCDEF/inpage.js:1:60001';
const WIDGET_STACK = 'TypeError: x is undefined\n    at Card.mount (blob:null/8c1b2f3e-aaaa-bbbb-cccc-1234567890ab:4:11)\n'
  + '    at WidgetHost.mount (http://localhost:8080/view-studio/sandbox.html:1:9000)';

describe('browser extension output', () => {
  it('recognises extension script URLs', () => {
    for (const url of ['chrome-extension://abc/x.js', 'moz-extension://abc/x.js', 'safari-web-extension://abc/x.js', 'safari-extension://abc/x.js']) {
      expect(isExtensionUrl(url)).toBe(true);
    }
    for (const url of ['blob:null/abc', 'http://localhost/sandbox.html', '', undefined, null]) expect(isExtensionUrl(url)).toBe(false);
  });

  it('takes the innermost location of Chrome, Firefox and Safari stacks', () => {
    expect(stackFromExtension(CHROME_EXTENSION_STACK)).toBe(true);
    expect(stackFromExtension(FIREFOX_EXTENSION_STACK)).toBe(true);
    expect(stackFromExtension(SAFARI_EXTENSION_STACK)).toBe(true);
    expect(stackFromExtension(WIDGET_STACK)).toBe(false);
    expect(stackFromExtension('')).toBe(false);
    expect(stackFromExtension(undefined)).toBe(false);
    // The message line is not a location, even if it names an extension.
    expect(stackFromExtension('Error: could not load chrome-extension://abc/x.js:1:2\n    at Card.mount (blob:null/1:4:11)')).toBe(false);
  });

  it('keeps widget errors that pass through extension code as widget errors', () => {
    // An extension that wraps setTimeout: the widget callback threw (innermost location: widget code).
    expect(stackFromExtension('Error: boom\n    at cb (blob:null/1:3:9)\n    at wrapped (chrome-extension://abc/hook.js:1:10)')).toBe(false);
    // The widget called an extension API that threw: widget code is on the stack.
    expect(stackFromExtension('Error: rejected\n    at request (chrome-extension://abc/inpage.js:1:10)\n    at Card.mount (blob:null/1:4:11)')).toBe(false);
  });

  it('skips the console capture\'s own location to judge its caller', () => {
    const capture = '    at console.warn (http://localhost:8080/view-studio/sandbox.html:1:2345)';
    expect(stackFromExtension(`Error\n${capture}\n    at restore (chrome-extension://abc/inpage.js:1:10)`, 1)).toBe(true);
    expect(stackFromExtension(`Error\n${capture}\n    at Card.mount (blob:null/1:4:11)`, 1)).toBe(false);
    // Called by the frame runtime itself (for example the widget host): not an extension.
    expect(stackFromExtension(`Error\n${capture}\n    at h (http://localhost:8080/view-studio/sandbox.html:1:99)`, 1)).toBe(false);
  });

  it('classifies errors, rejection reasons and error events', () => {
    const ext = Object.assign(new Error('Failed to connect to MetaMask'), { name: 'i', stack: CHROME_EXTENSION_STACK });
    const widget = Object.assign(new Error('x is undefined'), { stack: WIDGET_STACK });
    expect(errorFromExtension(ext)).toBe(true);
    expect(errorFromExtension(widget)).toBe(false);
    expect(errorFromExtension('a string reason')).toBe(false);
    expect(errorFromExtension(undefined)).toBe(false);
    expect(errorEventFromExtension({ filename: 'chrome-extension://abc/inpage.js', error: ext })).toBe(true);
    expect(errorEventFromExtension({ filename: 'chrome-extension://abc/inpage.js', error: null })).toBe(true);
    expect(errorEventFromExtension({ filename: 'blob:null/1', error: widget })).toBe(false);
    expect(errorEventFromExtension({ filename: 'blob:null/1', error: null })).toBe(false);
    // A muted cross-origin "Script error." carries neither file nor error: not classified (reported as before).
    expect(errorEventFromExtension({ filename: '', error: null })).toBe(false);
  });
});

const payload: LoadPayload = {
  code: 'export default class {}', css: '', manifest: {}, props: { a: 1 },
  libraries: { imports: {}, styles: {}, scripts: {} }, theme: {}, locale: 'en', tokens: {},
};

describe('PreviewController', () => {
  let frames: Array<FrameHandle & { posted: unknown[]; win: object }>;
  let statuses: Array<[PreviewStatus, string | undefined]>;
  let controller: PreviewController;
  const events: unknown[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    frames = [];
    statuses = [];
    events.length = 0;
    const container = document.createElement('div');
    document.body.append(container);
    controller = new PreviewController({
      sandboxUrl: 'sandbox.html', container,
      callbacks: {
        onStatus: (s, m) => statuses.push([s, m]),
        onEvent: (name, p) => events.push([name, p]),
      },
      createFrame: (_url, doc) => {
        const win = {};
        const posted: unknown[] = [];
        const handle = { element: doc.createElement('div'), window: () => win as MessageEventSource, post: (m: unknown) => posted.push(m), posted, win };
        frames.push(handle);
        return handle;
      },
    });
  });

  afterEach(() => {
    controller.dispose();
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  const fromFrame = (i: number, data: unknown): void => controller.handleMessage({ source: frames[i]?.win as MessageEventSource, data });

  it('sends load only after ready and ignores messages of other sources and malformed ones', () => {
    controller.load(payload);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.posted).toEqual([]);
    // Another window and malformed data are ignored.
    controller.handleMessage({ source: {} as MessageEventSource, data: { vs: 1, type: 'ready' } });
    fromFrame(0, { type: 'ready' });
    fromFrame(0, 'ready');
    expect(frames[0]?.posted).toEqual([]);
    fromFrame(0, { vs: 1, type: 'ready' });
    expect(frames[0]?.posted).toEqual([
      { vs: 1, type: 'resize', width: 0, height: 0 },
      { vs: 1, type: 'load', seq: 1, ...payload },
    ]);
    controller.handleMessage({ source: {} as MessageEventSource, data: { vs: 1, type: 'event', name: 'Clicked', payload: 1 } });
    fromFrame(0, { vs: 1, type: 'event', name: 'Clicked', payload: 2 });
    expect(events).toEqual([['Clicked', 2]]);
  });

  it('replaces a frame that stops answering pings and reloads it on restart', () => {
    controller.load(payload);
    fromFrame(0, { vs: 1, type: 'ready' });
    fromFrame(0, { vs: 1, type: 'mounted', seq: 1, duration: 3 });
    expect(controller.status).toBe('running');
    // Answer the first pings, then go silent.
    vi.advanceTimersByTime(1000);
    fromFrame(0, { vs: 1, type: 'pong', n: 1 });
    vi.advanceTimersByTime(4000);
    expect(controller.status).toBe('stopped');
    expect(statuses.at(-1)).toEqual(['stopped', STOPPED_MESSAGE]);
    expect(controller.hasFrame).toBe(false);
    expect(frames[0]?.element.isConnected).toBe(false);
    // Messages of the removed frame are ignored.
    fromFrame(0, { vs: 1, type: 'event', name: 'Late', payload: 0 });
    expect(events).toEqual([]);
    controller.restart();
    expect(frames).toHaveLength(2);
    fromFrame(1, { vs: 1, type: 'ready' });
    expect(frames[1]?.posted.at(-1)).toEqual({ vs: 1, type: 'load', seq: 2, ...payload });
  });

  // The watchdog path of docs/architecture.md, "Widget sandbox": in the browser the lexical loop guard usually ends a loop first, so
  // this test (and the README browser checklist) is how the path is verified.
  it('watchdog: replaces the frame 3 s after the last pong, not earlier, and the next edit gets a fresh frame', () => {
    controller.load(payload);
    fromFrame(0, { vs: 1, type: 'ready' });
    fromFrame(0, { vs: 1, type: 'mounted', seq: 1, duration: 3 });
    vi.advanceTimersByTime(1000);
    expect(frames[0]?.posted.at(-1)).toEqual({ vs: 1, type: 'ping', n: 1 });
    fromFrame(0, { vs: 1, type: 'pong', n: 1 }); // last answer at t = 1 s; the widget then blocks the frame
    vi.advanceTimersByTime(3000); // t = 4 s: exactly 3 s without pong is still tolerated
    expect(controller.status).toBe('running');
    expect(controller.hasFrame).toBe(true);
    vi.advanceTimersByTime(1000); // t = 5 s: more than 3 s
    expect(controller.status).toBe('stopped');
    expect(statuses.at(-1)).toEqual(['stopped', STOPPED_MESSAGE]);
    expect(frames[0]?.element.isConnected).toBe(false);
    // No more pings to the removed frame.
    const sent = frames[0]?.posted.length;
    vi.advanceTimersByTime(5000);
    expect(frames[0]?.posted.length).toBe(sent);
    // The next edit (a new load) creates a fresh frame and loads into it once it is ready.
    controller.load({ ...payload, code: 'export default class Fixed {}' });
    expect(frames).toHaveLength(2);
    fromFrame(1, { vs: 1, type: 'ready' });
    expect(frames[1]?.posted.at(-1)).toMatchObject({ type: 'load', code: 'export default class Fixed {}' });
  });

  it('reports a frame that never starts', () => {
    controller.load(payload);
    vi.advanceTimersByTime(10_001);
    expect(controller.status).toBe('failed');
    expect(controller.hasFrame).toBe(false);
  });

  it('ignores mounted and errors of an older load', () => {
    controller.load(payload);
    fromFrame(0, { vs: 1, type: 'ready' });
    controller.load({ ...payload, code: 'export default class B {}' });
    fromFrame(0, { vs: 1, type: 'mounted', seq: 1, duration: 1 });
    expect(controller.status).toBe('loading');
    fromFrame(0, { vs: 1, type: 'mounted', seq: 2, duration: 1 });
    expect(controller.status).toBe('running');
  });

  it('passes the origin of console output on (browser extension output is marked)', () => {
    const consoleCalls: unknown[] = [];
    const container = document.createElement('div');
    document.body.append(container);
    let win: object = {};
    const c = new PreviewController({
      sandboxUrl: 'sandbox.html', container,
      callbacks: { onConsole: (level, args, origin) => consoleCalls.push([level, args, origin]) },
      createFrame: (_url, doc) => {
        win = {};
        return { element: doc.createElement('div'), window: () => win as MessageEventSource, post: () => undefined };
      },
    });
    c.load(payload);
    c.handleMessage({ source: win as MessageEventSource, data: { vs: 1, type: 'console', level: 'log', args: ['mine'] } });
    c.handleMessage({ source: win as MessageEventSource, data: { vs: 1, type: 'console', level: 'warn', args: ['theirs'], origin: 'extension' } });
    expect(consoleCalls).toEqual([['log', ['mine'], undefined], ['warn', ['theirs'], 'extension']]);
    c.dispose();
  });

  it('keeps property writes of the widget for the next load', () => {
    controller.load(payload);
    fromFrame(0, { vs: 1, type: 'ready' });
    fromFrame(0, { vs: 1, type: 'prop', name: 'a', value: 7 });
    controller.restart();
    fromFrame(1, { vs: 1, type: 'ready' });
    expect(frames[1]?.posted.at(-1)).toMatchObject({ type: 'load', props: { a: 7 } });
  });
});

describe('loop guard', () => {
  it('instruments while and classic for loops without changing lines', () => {
    const code = "while (x) {}\nfor (let i = 0; i < n; i++) {}\nfor (;;) {}\ndo {} while (y);\nfor (const a of b) {}\nconst s = 'while (z)';\nobj.while(1);";
    const out = instrumentLoops(code, 'g');
    expect(out).toBe("while (g() && (x)) {}\nfor (let i = 0; g() && ( i < n); i++) {}\nfor (; g();) {}\ndo {} while (g() && (y));\nfor (const a of b) {}\nconst s = 'while (z)';\nobj.while(1);");
    expect(out.split('\n')).toHaveLength(code.split('\n').length);
  });

  it('throws only after the tick is stale for longer than the limit', () => {
    let now = 0;
    const guard = createLoopGuard(() => now, () => 0, 1500);
    for (let i = 0; i < 1000; i++) guard();
    now = 2000;
    expect(() => { for (let i = 0; i < 256; i++) guard(); }).toThrow(/endless loop/);
  });

  it('stops a real endless loop', () => {
    let now = 0;
    const guard = createLoopGuard(() => (now += 1), () => 0, 1500);
    // Same transformation as in the frame, evaluated here only as a plain function body.
    const run = (): void => {
      let spins = 0;
      // eslint-disable-next-line no-constant-condition
      while (guard() && (true)) spins++;
      void spins;
    };
    expect(run).toThrow(/endless loop/);
  });
});

describe('sandbox.html', () => {
  it('has the contract CSP and the runtime placeholder', () => {
    const html = sandboxTemplate;
    expect(html).toContain(`content="default-src 'none'; script-src 'self' blob: 'unsafe-inline'; style-src 'unsafe-inline' blob:; img-src data: blob:; font-src data: blob:"`);
    expect(html).toContain('<!-- view-studio:sandbox-runtime -->');
    expect(html).not.toMatch(/<script[^>]+src=/);
  });
});
