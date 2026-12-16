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

/** Fakes for the runtime tests: a fetch backed by route handlers (with abort support) and a WebSocket. */
import type { SocketLike } from '../src/runtime/event-socket.js';
import { defaultEnvironment, type RuntimeEnvironment } from '../src/runtime/scope.js';

export interface FakeRequest {
  method: string;
  /** Path plus query, without the origin. */
  url: string;
  body: unknown;
  signal: AbortSignal | undefined;
  aborted: boolean;
}

export type FakeAnswer = { status?: number; body?: unknown; text?: string };
type Handler = (req: FakeRequest, match: RegExpExecArray) => FakeAnswer | Promise<FakeAnswer>;

export interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

export class FakeServer {
  readonly calls: FakeRequest[] = [];
  private readonly routes: Array<{ method: string; pattern: RegExp; handler: Handler }> = [];
  /** Requests that are still open (not answered, not aborted). */
  open = 0;

  on(method: string, pattern: RegExp, handler: Handler | FakeAnswer): this {
    this.routes.unshift({ method, pattern, handler: typeof handler === 'function' ? handler : () => handler });
    return this;
  }

  /** The next matching request waits until the returned deferred is resolved. */
  hold(method: string, pattern: RegExp): Deferred<FakeAnswer> {
    const d = deferred<FakeAnswer>();
    const route = {
      method, pattern, handler: (): Promise<FakeAnswer> => {
        // Used once: later requests go to the other routes.
        this.routes.splice(this.routes.indexOf(route), 1);
        return d.promise;
      },
    };
    this.routes.unshift(route);
    return d;
  }

  callsTo(method: string, pattern: RegExp): FakeRequest[] {
    return this.calls.filter((c) => c.method === method && pattern.test(c.url));
  }

  readonly fetch = (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init.method ?? 'GET').toUpperCase();
    const signal = init.signal ?? undefined;
    const req: FakeRequest = {
      method, url: `${u.pathname}${u.search}`, signal, aborted: false,
      body: typeof init.body === 'string' && init.body !== '' ? JSON.parse(init.body) as unknown : undefined,
    };
    this.calls.push(req);
    const abortError = (): DOMException => new DOMException('The operation was aborted.', 'AbortError');
    if (signal?.aborted) return Promise.reject(abortError());
    const route = this.routes.find((r) => r.method === method && r.pattern.test(req.url));
    this.open++;
    return new Promise<Response>((resolve, reject) => {
      let settled = false;
      const finish = (): void => { settled = true; this.open--; };
      signal?.addEventListener('abort', () => {
        if (settled) return;
        req.aborted = true;
        finish();
        reject(abortError());
      }, { once: true });
      const run = async (): Promise<FakeAnswer> => {
        if (!route) return { status: 404, body: { error: 'NOT_FOUND', message: `no fake route for ${method} ${req.url}` } };
        const m = route.pattern.exec(req.url) as RegExpExecArray;
        return route.handler(req, m);
      };
      run().then((answer) => {
        if (settled) return;
        finish();
        const status = answer.status ?? 200;
        const text = answer.text ?? (answer.body === undefined ? '' : JSON.stringify(answer.body));
        resolve(new Response(status === 204 ? null : text, { status, headers: { 'Content-Type': 'application/json' } }));
      }, (e: unknown) => {
        if (settled) return;
        finish();
        reject(e);
      });
    });
  };
}

interface FakeSubscription { id: string; assetIds: string[] | undefined; attributeNames: string[] | undefined }

/**
 * A WebSocket that plays the server side of the event socket as verified on 1.36.0 (docs/views.md): it answers
 * SUBSCRIBE requests in order (when the test says so), forgets UNSUBSCRIBEd ids and sends attribute events only to
 * the subscriptions whose filter (`assetIds`, `attributeNames`) matches, one TRIGGERED frame per subscription.
 */
export class FakeSocket implements SocketLike {
  static instances: FakeSocket[] = [];
  readyState = 0;
  readonly sent: string[] = [];
  closed = false;
  onopen: ((ev: Event) => unknown) | null = null;
  onmessage: ((ev: MessageEvent) => unknown) | null = null;
  onclose: ((ev: CloseEvent) => unknown) | null = null;
  onerror: ((ev: Event) => unknown) | null = null;
  /** Answers given so far, in the order of the SUBSCRIBE frames. */
  private readonly answers: Array<'ok' | 'refused'> = [];

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  static reset(): void {
    FakeSocket.instances = [];
  }

  static last(): FakeSocket {
    const s = FakeSocket.instances.at(-1);
    if (!s) throw new Error('no socket');
    return s;
  }

  /** Server accepts the connection. */
  open(): void {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }

  /** Every SUBSCRIBE frame sent, parsed, in order. */
  subscribeFrames(): FakeSubscription[] {
    return this.sent.filter((f) => f.startsWith('SUBSCRIBE:')).map((f) => {
      const m = JSON.parse(f.substring('SUBSCRIBE:'.length)) as { subscriptionId: string; filter?: { assetIds?: string[]; attributeNames?: string[] } };
      return { id: m.subscriptionId, assetIds: m.filter?.assetIds, attributeNames: m.filter?.attributeNames };
    });
  }

  /** The subscription id of the last SUBSCRIBE frame. */
  subscriptionId(): string {
    const last = this.subscribeFrames().at(-1);
    if (!last) throw new Error('no SUBSCRIBE frame');
    return last.id;
  }

  /** Subscriptions the server confirmed and that were not unsubscribed. */
  active(): FakeSubscription[] {
    const gone = new Set(this.sent.filter((f) => f.startsWith('UNSUBSCRIBE:'))
      .map((f) => (JSON.parse(f.substring('UNSUBSCRIBE:'.length)) as { subscriptionId: string }).subscriptionId));
    return this.subscribeFrames().filter((s, i) => this.answers[i] === 'ok' && !gone.has(s.id));
  }

  /** Answers every SUBSCRIBE that has no answer yet (answering may make the client send the next one). */
  answerPending(): void {
    for (let guard = 0; guard < 1000; guard++) {
      const frames = this.subscribeFrames();
      const next = frames[this.answers.length];
      if (!next || this.closed) return;
      this.receive(`SUBSCRIBED:${JSON.stringify({ subscriptionId: next.id, eventType: 'attribute' })}`);
    }
  }

  /** Refuses the next unanswered SUBSCRIBE. */
  refuseNext(): void {
    const next = this.subscribeFrames()[this.answers.length];
    if (!next) throw new Error('no SUBSCRIBE waits for an answer');
    this.receive(`UNAUTHORIZED:${JSON.stringify({ subscriptionId: next.id })}`);
  }

  /** Open, then answer the subscriptions. */
  accept(): void {
    this.open();
    this.answerPending();
  }

  receive(text: string): void {
    if (text.startsWith('SUBSCRIBED:') || (text.startsWith('UNAUTHORIZED:') && this.answers.length < this.subscribeFrames().length)) {
      this.answers.push(text.startsWith('SUBSCRIBED:') ? 'ok' : 'refused');
    }
    this.onmessage?.({ data: text } as MessageEvent);
  }

  /** Attribute events as the server sends them: to each confirmed subscription whose filter matches. */
  trigger(...events: Array<{ id: string; name: string; value: unknown; timestamp: number }>): void {
    for (const sub of this.active()) {
      const matching = events.filter((e) => (!sub.assetIds || sub.assetIds.includes(e.id))
        && (!sub.attributeNames || sub.attributeNames.includes(e.name)));
      if (matching.length > 0) this.triggerTo(sub.id, ...matching);
    }
  }

  /** One TRIGGERED frame for a subscription id, whatever its filter (for the client side guard). */
  triggerTo(subscriptionId: string, ...events: Array<{ id: string; name: string; value: unknown; timestamp: number }>): void {
    this.receive(`TRIGGERED:${JSON.stringify({
      subscriptionId,
      events: events.map((e) => ({ eventType: 'attribute', ref: { id: e.id, name: e.name }, value: e.value, timestamp: e.timestamp })),
    })}`);
  }

  /** The connection is lost (not closed by the client). */
  drop(): void {
    this.readyState = 3;
    this.onclose?.({} as CloseEvent);
  }

  send(data: string): void {
    if (this.closed) throw new Error('send on a closed socket');
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
}

/** A document stand-in with a settable visibility state (for the hidden tab rules). */
export class FakeDocument extends EventTarget {
  visibilityState: DocumentVisibilityState = 'visible';
  listenerCount = 0;

  override addEventListener(type: string, cb: EventListenerOrEventListenerObject | null, options?: AddEventListenerOptions | boolean): void {
    this.listenerCount++;
    super.addEventListener(type, cb, options);
  }

  override removeEventListener(type: string, cb: EventListenerOrEventListenerObject | null, options?: EventListenerOptions | boolean): void {
    this.listenerCount--;
    super.removeEventListener(type, cb, options);
  }

  setHidden(hidden: boolean): void {
    this.visibilityState = hidden ? 'hidden' : 'visible';
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

/**
 * The default environment without `requestAnimationFrame`, so that frames run on the (fake) 16 ms timeout
 * deterministically, whatever the DOM implementation does with animation frames.
 */
export function timerEnvironment(patch: Partial<RuntimeEnvironment> = {}): RuntimeEnvironment {
  const { requestAnimationFrame: _raf, cancelAnimationFrame: _caf, ...rest } = defaultEnvironment();
  return { ...rest, ...patch };
}

// ---------------------------------------------------------------------------------------------------------------
// The shipped echarts-chart widget over a recording echarts stub

const chartSources = import.meta.glob<string>('../../backend/src/main/resources/builtin/echarts-chart/widget.js', { query: '?raw', import: 'default', eager: true });

export interface StubChart {
  options: Array<{ option: Record<string, unknown>; settings: Record<string, unknown> | undefined }>;
  /** Points handed over in all setOption calls (sum of series data lengths). */
  points: number;
  resizes: number;
  disposed: boolean;
}

export function echartsStub(): { charts: StubChart[]; module: { init(): unknown } } {
  const charts: StubChart[] = [];
  return {
    charts,
    module: {
      init() {
        const c: StubChart = { options: [], points: 0, resizes: 0, disposed: false };
        charts.push(c);
        return {
          setOption(option: Record<string, unknown>, settings?: Record<string, unknown>) {
            c.options.push({ option, settings });
            const series = option['series'];
            if (Array.isArray(series)) for (const x of series as Array<{ data?: unknown }>) c.points += Array.isArray(x.data) ? x.data.length : 0;
          },
          getOption: () => ({ dataZoom: [] }),
          on() { /* not used */ },
          off() { /* not used */ },
          resize() { c.resizes++; },
          dispatchAction() { /* not used */ },
          getDataURL: () => '',
          isDisposed: () => c.disposed,
          dispose() { c.disposed = true; },
        };
      },
    },
  };
}

/** The shipped widget.js of echarts-chart as a module whose `echarts` import is the given stub. */
export function chartModuleOver(stub: unknown): { default: unknown; manifest: unknown } {
  const source = Object.values(chartSources)[0] ?? '';
  const body = source
    .replace(/^import \* as echarts from 'echarts';$/m, '')
    .replace('export const manifest =', 'const manifest =')
    .replace(/export default class (\w+)/, 'return [manifest, class $1');
  // The class is the last statement of the module: close the array after it.
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const [manifest, Widget] = new Function('echarts', `${body}]`)(stub) as [unknown, unknown];
  return { default: Widget, manifest };
}

/** The `process` of Node (tests run under Node; the type definitions are not part of the test build). */
export const nodeProcess = (globalThis as unknown as {
  process: { env: Record<string, string | undefined>; stdout: { write(text: string): void } };
}).process;
