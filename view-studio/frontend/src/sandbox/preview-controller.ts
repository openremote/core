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
 * Parent side of the preview (docs/architecture.md, "Widget sandbox"): creates the sandboxed frame, sends `load` / `props` /
 * `invoke` / `resize`, receives events, property writes, console output and errors, and runs the watchdog that
 * replaces a frame that stopped answering. The page itself never executes draft code.
 */
import {
  VS, parseFrameMessage, type ConsoleLevel, type ConsoleOrigin, type FrameMessage, type LoadPayload, type RequestMethod,
} from './protocol.js';
import type { WidgetPhase } from '../core/widget-host.js';

export type PreviewStatus = 'idle' | 'starting' | 'loading' | 'running' | 'failed' | 'stopped';

export interface PreviewCallbacks {
  onStatus?(status: PreviewStatus, message?: string): void;
  onMounted?(seq: number, durationMs: number): void;
  onEvent?(name: string, payload: unknown): void;
  onProp?(name: string, value: unknown): void;
  /** `origin` `'extension'`: output of a browser extension's script in the frame, not of the widget. */
  onConsole?(level: ConsoleLevel, args: string[], origin?: ConsoleOrigin): void;
  onError?(error: { seq: number; phase: WidgetPhase; message: string; stack: string }): void;
  /**
   * The widget asked for a locale or theme switch (`ctx.i18n.setLocale`, `ctx.theming.setTheme`; docs/presentation.md).
   * Answer with `setLocale` / `setTheme` passing `id` (also when nothing changes).
   */
  onRequest?(id: number, method: RequestMethod, args: string | null): void;
}

/** The frame as the controller sees it (replaceable in tests). */
export interface FrameHandle {
  element: HTMLElement;
  /** The frame's window once attached (compared with `event.source`). */
  window(): MessageEventSource | null;
  post(message: unknown): void;
}

export interface PreviewOptions {
  /** URL of sandbox.html. */
  sandboxUrl: string;
  /** Element that receives the frame. */
  container: HTMLElement;
  callbacks: PreviewCallbacks;
  /** Window whose `message` events are observed (default: the container's window). */
  win?: Window;
  pingIntervalMs?: number;
  timeoutMs?: number;
  startupTimeoutMs?: number;
  createFrame?: (sandboxUrl: string, doc: Document) => FrameHandle;
}

export const STOPPED_MESSAGE = 'Preview stopped: the widget did not respond';

export function createSandboxFrame(sandboxUrl: string, doc: Document): FrameHandle {
  const iframe = doc.createElement('iframe');
  // Opaque origin: no cookies, no storage, no access to this page. Nothing else is allowed.
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.setAttribute('referrerpolicy', 'no-referrer');
  iframe.setAttribute('title', 'Widget preview');
  iframe.setAttribute('src', sandboxUrl);
  iframe.className = 'preview-frame';
  return {
    element: iframe,
    window: () => iframe.contentWindow,
    // The frame's origin is opaque ("null"), so it cannot be named as target origin.
    post: (message) => iframe.contentWindow?.postMessage(message, '*'),
  };
}

export class PreviewController {
  private readonly options: PreviewOptions;
  private readonly win: Window;
  private frame: FrameHandle | undefined;
  private ready = false;
  private seq = 0;
  private lastLoad: LoadPayload | undefined;
  private size: { width: number; height: number } = { width: 0, height: 0 };
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private startupTimer: ReturnType<typeof setTimeout> | undefined;
  private pingCounter = 0;
  private lastPong = 0;
  private loadEvents = 0;
  private disposed = false;
  private statusValue: PreviewStatus = 'idle';
  private readonly listener = (event: MessageEvent): void => this.handleMessage(event);

  constructor(options: PreviewOptions) {
    this.options = options;
    this.win = options.win ?? options.container.ownerDocument.defaultView ?? window;
    this.win.addEventListener('message', this.listener);
  }

  get status(): PreviewStatus { return this.statusValue; }
  get currentSeq(): number { return this.seq; }
  get hasFrame(): boolean { return this.frame !== undefined; }

  private setStatus(status: PreviewStatus, message?: string): void {
    this.statusValue = status;
    this.options.callbacks.onStatus?.(status, message);
  }

  private createFrame(): void {
    this.removeFrame();
    const doc = this.options.container.ownerDocument;
    const handle = (this.options.createFrame ?? createSandboxFrame)(this.options.sandboxUrl, doc);
    this.frame = handle;
    this.ready = false;
    this.loadEvents = 0;
    // A second `load` of the same frame means the frame navigated away: its content is no longer ours.
    handle.element.addEventListener('load', () => {
      if (this.frame !== handle) return;
      this.loadEvents++;
      if (this.loadEvents > 1) this.stop('Preview reset: the preview frame navigated away');
    });
    this.options.container.append(handle.element);
    this.setStatus('starting');
    const startup = this.options.startupTimeoutMs ?? 10_000;
    this.startupTimer = setTimeout(() => {
      if (this.frame === handle && !this.ready) {
        this.removeFrame();
        this.setStatus('failed', 'The preview frame did not start (is sandbox.html deployed next to the studio?)');
      }
    }, startup);
  }

  private removeFrame(): void {
    if (this.pingTimer !== undefined) clearInterval(this.pingTimer);
    if (this.startupTimer !== undefined) clearTimeout(this.startupTimer);
    this.pingTimer = undefined;
    this.startupTimer = undefined;
    this.frame?.element.remove();
    this.frame = undefined;
    this.ready = false;
  }

  private stop(message: string): void {
    this.removeFrame();
    this.setStatus('stopped', message);
  }

  private send(message: Record<string, unknown>): void {
    if (this.frame && this.ready) this.frame.post({ vs: VS, ...message });
  }

  /**
   * Validates and dispatches a message. Messages that do not come from the current frame's window, or that are
   * malformed, are ignored.
   */
  handleMessage(event: Pick<MessageEvent, 'source' | 'data'>): void {
    if (this.disposed || !this.frame) return;
    const source = this.frame.window();
    if (source === null || event.source !== source) return;
    const msg = parseFrameMessage(event.data);
    if (msg) this.dispatch(msg);
  }

  private dispatch(msg: FrameMessage): void {
    const cb = this.options.callbacks;
    switch (msg.type) {
      case 'ready':
        this.ready = true;
        if (this.startupTimer !== undefined) clearTimeout(this.startupTimer);
        this.startupTimer = undefined;
        this.lastPong = Date.now();
        this.startWatchdog();
        this.send({ type: 'resize', width: this.size.width, height: this.size.height });
        if (this.lastLoad) this.sendLoad();
        else this.setStatus('idle');
        break;
      case 'pong':
        this.lastPong = Date.now();
        break;
      case 'mounted':
        if (msg.seq === this.seq) {
          this.setStatus('running');
          cb.onMounted?.(msg.seq, msg.duration);
        }
        break;
      case 'event':
        cb.onEvent?.(msg.name, msg.payload);
        break;
      case 'prop':
        if (this.lastLoad) this.lastLoad.props = { ...this.lastLoad.props, [msg.name]: msg.value };
        cb.onProp?.(msg.name, msg.value);
        break;
      case 'console':
        cb.onConsole?.(msg.level, msg.args, msg.origin);
        break;
      case 'request':
        cb.onRequest?.(msg.id, msg.method, msg.args);
        break;
      case 'error':
        if (msg.seq !== this.seq) return;
        if (msg.phase === 'import' || msg.phase === 'mount') this.setStatus('failed', msg.message);
        cb.onError?.({ seq: msg.seq, phase: msg.phase, message: msg.message, stack: msg.stack });
        break;
    }
  }

  private startWatchdog(): void {
    if (this.pingTimer !== undefined) clearInterval(this.pingTimer);
    const interval = this.options.pingIntervalMs ?? 1000;
    const timeout = this.options.timeoutMs ?? 3000;
    this.pingTimer = setInterval(() => {
      if (!this.frame || !this.ready) return;
      if (Date.now() - this.lastPong > timeout) {
        this.stop(STOPPED_MESSAGE);
        return;
      }
      this.send({ type: 'ping', n: ++this.pingCounter });
    }, interval);
  }

  private sendLoad(): void {
    if (!this.lastLoad) return;
    this.seq++;
    this.setStatus('loading');
    this.send({ type: 'load', seq: this.seq, ...this.lastLoad });
  }

  /** (Re)builds the widget. A stopped frame is replaced first. */
  load(payload: LoadPayload): void {
    if (this.disposed) return;
    this.lastLoad = { ...payload, props: { ...payload.props } };
    if (!this.frame) {
      this.createFrame();
      return;
    }
    if (this.ready) this.sendLoad();
  }

  /** Property changes; remembered for the next load or frame restart. */
  props(changed: Record<string, unknown>): void {
    if (this.lastLoad) this.lastLoad.props = { ...this.lastLoad.props, ...changed };
    this.send({ type: 'props', seq: this.seq, changed });
  }

  invoke(service: string, args: unknown): void {
    if (!this.frame || !this.ready || this.statusValue !== 'running') {
      this.options.callbacks.onError?.({ seq: this.seq, phase: 'invoke', message: 'The preview is not running', stack: '' });
      return;
    }
    this.send({ type: 'invoke', seq: this.seq, service, args });
  }

  /**
   * A new locale for the widget without a reload (docs/presentation.md); remembered for the next load. `request`:
   * the id of the frame's request this answers.
   */
  setLocale(locale: string, tokens: Record<string, string>, resolved?: string, request?: number): void {
    if (this.lastLoad) {
      this.lastLoad = { ...this.lastLoad, locale, tokens: { ...tokens } };
      if (resolved !== undefined) this.lastLoad.resolved = resolved;
    }
    this.send({ type: 'locale', locale, tokens, ...(resolved !== undefined ? { resolved } : {}), ...(request !== undefined ? { request } : {}) });
  }

  /** A new theme (token map and name; `{}` and no name: none) without a reload; remembered for the next load. */
  setTheme(theme: Record<string, string>, name?: string, request?: number): void {
    if (this.lastLoad) {
      this.lastLoad = { ...this.lastLoad, theme: { ...theme } };
      if (name) this.lastLoad.themeName = name;
      else delete this.lastLoad.themeName;
    }
    this.send({ type: 'theme', theme, ...(name ? { name } : {}), ...(request !== undefined ? { request } : {}) });
  }

  /** New state definitions without a reload; remembered for the next load. */
  setStates(states: unknown[]): void {
    if (this.lastLoad) this.lastLoad = { ...this.lastLoad, states: [...states] };
    this.send({ type: 'states', states });
  }

  /** Stage size in pixels; 0 means "fill the frame". */
  resize(width: number, height: number): void {
    this.size = { width: Math.max(0, Math.round(width)), height: Math.max(0, Math.round(height)) };
    this.send({ type: 'resize', ...this.size });
  }

  /** Replaces the frame and loads the last widget again. */
  restart(): void {
    if (this.disposed) return;
    this.createFrame();
  }

  dispose(): void {
    this.disposed = true;
    this.win.removeEventListener('message', this.listener);
    this.removeFrame();
  }
}
