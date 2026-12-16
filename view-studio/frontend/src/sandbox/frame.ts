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
 * Runtime of the preview frame (`sandbox.html`, docs/architecture.md, "Widget sandbox"). It is bundled into one classic script that
 * is inlined into sandbox.html, so the frame loads nothing from the server. It never receives a token: library
 * sources arrive with the `load` message. The frame has an opaque origin (`sandbox="allow-scripts"`) and a CSP
 * without `connect-src`, so widget code in the preview cannot call the network.
 */
import { ModuleLoader, staticSources } from '../core/loader.js';
import { normalizeManifest } from '../core/manifest.js';
import { WidgetHost, type WidgetPhase, type WidgetServices } from '../core/widget-host.js';
import { sampleMenu, standInNavigation } from '../runtime/navigation.js';
import { errorEventFromExtension, errorFromExtension, stackFromExtension } from './extension-origin.js';
import { createLoopGuard, instrumentLoops, LOOP_GUARD } from './loop-guard.js';
import { FramePresentation } from './frame-presentation.js';
import { VS, parseParentMessage, type ConsoleLevel, type ParentMessage } from './protocol.js';

/** Loop guard limit; below the watchdog's 3 s so that the guard fires first. */
const LOOP_LIMIT_MS = 1500;
const MAX_TEXT = 4000;

const parentWindow = window.parent;
const stage = document.getElementById('stage') as HTMLElement;
const original: Record<ConsoleLevel, (...args: unknown[]) => void> = {
  log: console.log.bind(console),
  info: console.info.bind(console),
  warn: console.warn.bind(console),
  error: console.error.bind(console),
};

let currentSeq = 0;
let host: WidgetHost | undefined;
let widgetUrl = '';
const loader = new ModuleLoader(staticSources({ imports: {}, styles: {}, scripts: {} }));

function post(message: Record<string, unknown>): void {
  // The parent's origin is not known to an opaque origin frame; nothing secret is sent from here.
  // Values are plain JSON copies (toPlain), so cloning cannot fail in practice; never let it throw anyway.
  try {
    parentWindow.postMessage({ vs: VS, ...message }, '*');
  } catch (e) {
    original.error('[preview] message could not be sent', e);
  }
}

function truncate(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}… (${text.length - MAX_TEXT} more characters)` : text;
}

/** Plain JSON copy of a value for postMessage (functions, DOM nodes and cycles become text). */
function toPlain(value: unknown): unknown {
  if (value === undefined) return undefined;
  const seen = new WeakSet<object>();
  try {
    const json = JSON.stringify(value, (_k, v: unknown) => {
      if (typeof v === 'function') return `[function ${(v as { name?: string }).name || 'anonymous'}]`;
      if (typeof v === 'bigint') return v.toString();
      if (typeof Node !== 'undefined' && v instanceof Node) return `[${v.nodeName} element]`;
      if (typeof v === 'object' && v !== null) {
        if (seen.has(v)) return '[circular]';
        seen.add(v);
      }
      return v;
    });
    return json === undefined ? String(value) : JSON.parse(json) as unknown;
  } catch {
    return String(value);
  }
}

function describe(value: unknown): string {
  if (typeof value === 'string') return truncate(value);
  if (value instanceof Error) return truncate(`${value.name}: ${value.message}`);
  if (value === undefined) return 'undefined';
  if (typeof value === 'function') return `[function ${(value as { name?: string }).name || 'anonymous'}]`;
  const plain = toPlain(value);
  return truncate(typeof plain === 'string' ? plain : JSON.stringify(plain));
}

function cleanStack(text: string): string {
  return widgetUrl ? text.split(widgetUrl).join('widget.js') : text;
}

function postError(seq: number, phase: WidgetPhase, error: unknown): void {
  const message = error instanceof Error ? `${error.name === 'Error' ? '' : `${error.name}: `}${error.message}` : describe(error);
  const stack = error instanceof Error && error.stack ? error.stack : '';
  post({ type: 'error', seq, phase, message: cleanStack(truncate(message)), stack: cleanStack(truncate(stack)) });
}

/**
 * Output of a browser extension's script injected into this frame (extension-origin.ts): forwarded with
 * `origin: 'extension'` and at most at level `warn`, so that the IDE never takes it for a widget error.
 */
function postExtension(level: ConsoleLevel, args: string[]): void {
  post({ type: 'console', level: level === 'error' ? 'warn' : level, args, origin: 'extension' });
}

// Console capture: forwarded to the IDE and kept in the frame's own console. The caller's stack decides whether
// the output is the widget's or a browser extension's: the Error is created right here, so its first location is
// this function and the second one the caller.
for (const level of ['log', 'info', 'warn', 'error'] as const) {
  console[level] = (...args: unknown[]): void => {
    original[level](...args);
    const texts = args.map(describe);
    if (stackFromExtension(new Error().stack, 1)) postExtension(level, texts);
    else post({ type: 'console', level, args: texts });
  };
}

window.addEventListener('error', (event) => {
  if (errorEventFromExtension(event)) {
    // Without an error object the browser's message already reads "Uncaught ...".
    postExtension('error', [event.error != null ? `Uncaught ${describe(event.error)}` : truncate(event.message || 'Uncaught error')]);
    return;
  }
  const where = event.filename && event.filename === widgetUrl && event.lineno ? ` (widget.js line ${event.lineno})` : '';
  postError(currentSeq, 'runtime', event.error instanceof Error ? event.error : new Error(`${event.message}${where}`));
});
window.addEventListener('unhandledrejection', (event) => {
  if (errorFromExtension(event.reason)) {
    postExtension('error', [`Uncaught (in promise) ${describe(event.reason)}`]);
    return;
  }
  postError(currentSeq, 'runtime', event.reason);
});

// Loop guard: a timer keeps `lastTick` fresh while the event loop turns.
let lastTick = performance.now();
setInterval(() => { lastTick = performance.now(); }, 100);
(globalThis as Record<string, unknown>)[LOOP_GUARD] = createLoopGuard(() => performance.now(), () => lastTick, LOOP_LIMIT_MS);

function destroyCurrent(seq: number): void {
  const old = host;
  host = undefined;
  if (!old) return;
  try {
    old.destroy();
  } catch (e) {
    postError(seq, 'destroy', e);
  }
}

/** Locale, theme and state definitions of the preview (docs/presentation.md). */
const presentation = new FramePresentation(stage, (m) => post(m), () => host);

async function load(msg: Extract<ParentMessage, { type: 'load' }>): Promise<void> {
  const seq = msg.seq;
  currentSeq = seq;
  destroyCurrent(seq);
  stage.replaceChildren();
  lastTick = performance.now();
  // The theme's tokens as inline custom properties of the stage (valid names and values only; the ones of the
  // previous load that this one does not have are removed).
  presentation.reset();
  presentation.load(msg);
  loader.setProvider(staticSources(msg.libraries));
  const started = performance.now();
  try {
    for (const name of Object.keys(msg.libraries.scripts)) await loader.runScript(name);
    for (const name of Object.keys(msg.libraries.styles)) await loader.loadStyle(name);
  } catch (e) {
    if (seq === currentSeq) postError(seq, 'import', e);
    return;
  }
  let module: unknown;
  try {
    module = await loader.importWidget(msg.code, {
      transform: (code) => instrumentLoops(code),
      onModuleUrl: (url) => { widgetUrl = url; },
    });
  } catch (e) {
    if (seq === currentSeq) postError(seq, 'import', e);
    return;
  }
  if (seq !== currentSeq) return;
  const manifest = normalizeManifest(msg.manifest);
  const created = new WidgetHost({
    parent: stage,
    module,
    manifest,
    css: msg.css,
    props: msg.props,
    mode: 'preview',
    realm: msg.realm ?? '',
    locale: presentation.intlLocale(),
    theme: presentation.resolvedTheme(),
    tokens: presentation.tokens,
    getStyle: (name) => loader.getStyle(name),
    onEmit: (name, payload) => post({ type: 'event', name, payload: toPlain(payload) }),
    onSetProp: (name, value) => post({ type: 'prop', name, value: toPlain(value) }),
    onError: (phase, error) => postError(seq, phase, error),
    onWarn: (message) => post({ type: 'console', level: 'warn', args: [`[preview] ${message}`] }),
    services: previewServices(),
  });
  host = created;
  lastTick = performance.now();
  const ok = await created.mount();
  if (ok && seq === currentSeq && host === created) {
    post({ type: 'mounted', seq, duration: Math.round((performance.now() - started) * 10) / 10 });
  }
}

function resize(width: number, height: number): void {
  stage.style.width = width > 0 ? `${width}px` : '100%';
  stage.style.height = height > 0 ? `${height}px` : '100%';
  document.body.classList.toggle('fixed', width > 0 || height > 0);
}

function handle(msg: ParentMessage): void {
  switch (msg.type) {
    case 'load':
      void load(msg);
      break;
    case 'props':
      if (msg.seq === currentSeq) {
        lastTick = performance.now();
        host?.setProps(msg.changed);
      }
      break;
    case 'invoke': {
      if (msg.seq !== currentSeq) break;
      const h = host;
      if (!h) {
        postError(msg.seq, 'invoke', new Error('The widget is not mounted'));
        break;
      }
      lastTick = performance.now();
      void h.invoke(msg.service, msg.args).then((result) => {
        if (result !== undefined) post({ type: 'console', level: 'info', args: [`[preview] ${msg.service} returned`, describe(result)] });
      });
      break;
    }
    case 'resize':
      resize(msg.width, msg.height);
      break;
    case 'ping':
      post({ type: 'pong', n: msg.n });
      break;
    case 'locale':
    case 'theme':
    case 'states':
      lastTick = performance.now();
      void presentation.apply(msg);
      break;
  }
}

window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== parentWindow) return;
  const msg = parseParentMessage(event.data);
  if (msg) handle(msg);
});

post({ type: 'ready' });

/**
 * Services of the preview (docs/navigation.md, "`menu-nav`"): navigation is recorded in the console, never performed; menus are a
 * sample menu. Nothing here reaches the server: the frame has no token and never receives one.
 */
export function previewServices(): WidgetServices {
  return {
    navigation: standInNavigation((what) => post({ type: 'console', level: 'info', args: [`[preview] ${what}`] })),
    menus: { effective: (name: string) => Promise.resolve(sampleMenu(name)) },
    ...presentation.services(),
  };
}
