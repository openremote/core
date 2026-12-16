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
 * Shared client of the Manager event socket (`/websocket/events`, docs/views.md, "Data sources").
 *
 * Frames (`WebSocketEventProvider` of `@openremote/core` 1.36.0, `build/lib/event.js`, and verified against the
 * running 1.36.0 server, docs/views.md):
 * - URL `ws[s]://<host>/websocket/events?Realm=<realm>&Authorization=<"Bearer <token>">`.
 * - client: `SUBSCRIBE:{"subscriptionId":"<id>","eventType":"attribute","filter":{"filterType":"asset",
 *   "assetIds":["<asset id>"],"attributeNames":["<name>", ...]}}` (`attributeNames` only when the source names its
 *   attributes); the server then only sends events of that asset (and those attributes).
 *   `UNSUBSCRIBE:{"subscriptionId":"<id>"}`.
 * - server: `SUBSCRIBED:{...}` (echoes the subscription; answers come in the order of the requests),
 *   `UNAUTHORIZED:{...}`, `TRIGGERED:{"subscriptionId":"<id>","events":[<attribute event>, ...]}`, `EVENT:{...}`
 *   (replies to requests, unused here).
 * - attribute event: `{"eventType":"attribute","ref":{"id":"<asset id>","name":"<attribute>"},"value":...,
 *   "timestamp":<ms>, ...}`.
 *
 * One connection per page and realm, opened on the first subscriber and closed when the last one leaves. On it, one
 * server side subscription per (asset id, attribute name set), reference counted by its listeners. Requests are
 * serialised: the next `SUBSCRIBE` is sent after the answer to the previous one (the server answers in order);
 * `UNSUBSCRIBE` needs no answer and is sent in turn. A subscriber that switches assets subscribes the new one first and
 * then releases the old one, so the connection stays open. Events are routed by subscription id and checked once
 * more on the client (`ref.id`, attribute name) as a guard. A refused subscription (`UNAUTHORIZED`) is retried after
 * the longest backoff on the same connection; the others keep running.
 * Reconnect with exponential backoff (1 s doubling to 30 s); every subscription is restored, and when a subscription
 * that had been confirmed before is confirmed again its listeners' `onReconnect` runs once. A tab hidden for more
 * than 5 minutes closes the connection; it is restored on return.
 *
 * The URL carries the token (the platform requires it there): it is never logged.
 *
 * Target realm: the URL names the realm of the sign-in (the realm that verifies the token); a super user who
 * works on another realm adds that realm to every subscription's asset filter (`filterRealm`: `"realm":"<realm>"`).
 * OpenRemote 1.36.0 (`AssetStorageService`'s subscription authorizer) accepts any asset subscription of a super user,
 * and `AssetFilter.apply` then passes only events of that realm.
 */
import { defaultEnvironment, type RuntimeEnvironment } from './scope.js';

export interface AttributeEvent {
  assetId: string;
  attributeName: string;
  value: unknown;
  timestamp: number;
  /** The event as received. */
  raw: Record<string, unknown>;
}

export interface LiveListener {
  onEvent(event: AttributeEvent): void;
  /** The connection was restored after a loss (or after the tab came back): reload once. */
  onReconnect?(): void;
}

export type SocketState = 'idle' | 'connecting' | 'subscribing' | 'open' | 'waiting' | 'paused' | 'closed';

/** The parts of `WebSocket` the hub uses (a fake in tests). */
export interface SocketLike {
  readonly readyState: number;
  onopen: ((ev: Event) => unknown) | null;
  onmessage: ((ev: MessageEvent) => unknown) | null;
  onclose: ((ev: CloseEvent) => unknown) | null;
  onerror: ((ev: Event) => unknown) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type SocketFactory = (url: string) => SocketLike;

export interface EventSocketOptions {
  /** `wss://host/websocket/events` (without query). */
  endpoint: string;
  /** The realm of the sign-in (`?Realm=` of the URL). */
  realm: string;
  /** The realm every subscription's filter names (a super user's target realm); absent: none. */
  filterRealm?: string;
  getToken(): Promise<string>;
  createSocket?: SocketFactory;
  env?: RuntimeEnvironment;
  /** Closing after the tab was hidden this long (default 5 minutes). */
  hiddenCloseMs?: number;
  minBackoffMs?: number;
  maxBackoffMs?: number;
  log?: (message: string) => void;
}

export interface EventSocketStats {
  state: SocketState;
  /** Asset ids with at least one listener. */
  assets: number;
  /** Listeners over all subscriptions. */
  listeners: number;
  /** Timers owned by the hub (reconnect, hidden tab). */
  timers: number;
  /** DOM listeners owned by the hub (visibility). */
  domListeners: number;
  connected: boolean;
  connects: number;
  /** Server side subscriptions (asset id, attribute set) with listeners. */
  subscriptions?: number;
  /** Subscriptions not yet confirmed (queued or waiting for the answer). */
  pending?: number;
  /** Subscriptions refused by the server (retried later). */
  refused?: number;
  /** Attribute events received, and those dropped by the client side guard. */
  events?: number;
  ignored?: number;
}

export const SUBSCRIBE_PREFIX = 'SUBSCRIBE:';
export const SUBSCRIBED_PREFIX = 'SUBSCRIBED:';
export const UNSUBSCRIBE_PREFIX = 'UNSUBSCRIBE:';
export const UNAUTHORIZED_PREFIX = 'UNAUTHORIZED:';
export const TRIGGERED_PREFIX = 'TRIGGERED:';
export const EVENT_PREFIX = 'EVENT:';

/** `https://host` to `wss://host/websocket/events` (`http` to `ws`). */
export function eventEndpoint(origin: string): string {
  const u = new URL(origin);
  return `${u.protocol === 'https:' ? 'wss' : 'ws'}://${u.host}/websocket/events`;
}

/** The socket URL with realm and token (never log it). */
export function eventSocketUrl(endpoint: string, realm: string, token: string): string {
  return `${endpoint}?Realm=${encodeURIComponent(realm)}&Authorization=${encodeURIComponent(`Bearer ${token}`)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** An attribute event from a TRIGGERED entry; undefined when it is not one. */
export function parseAttributeEvent(raw: unknown): AttributeEvent | undefined {
  if (!isRecord(raw) || !isRecord(raw['ref'])) return undefined;
  if (raw['eventType'] !== undefined && raw['eventType'] !== 'attribute') return undefined;
  const id = raw['ref']['id'];
  const name = raw['ref']['name'];
  if (typeof id !== 'string' || typeof name !== 'string') return undefined;
  const ts = raw['timestamp'];
  return { assetId: id, attributeName: name, value: raw['value'], timestamp: typeof ts === 'number' ? ts : Date.now(), raw };
}

let hubCounter = 0;

/**
 * The SUBSCRIBE message of one server side subscription (docs/views.md); `realm` limits it to the events
 * of that realm.
 */
export function subscribeMessage(subscriptionId: string, assetId: string, attributeNames?: readonly string[],
  realm?: string): Record<string, unknown> {
  const filter: Record<string, unknown> = { filterType: 'asset', assetIds: [assetId] };
  if (realm) filter['realm'] = realm;
  if (attributeNames && attributeNames.length > 0) filter['attributeNames'] = [...attributeNames];
  return { subscriptionId, eventType: 'attribute', filter };
}

/** Sorted distinct non-empty names, or undefined for "all attributes". */
function normalizeNames(names: readonly string[] | undefined): string[] | undefined {
  if (!names) return undefined;
  const list = [...new Set(names.filter((n) => typeof n === 'string' && n !== ''))].sort();
  return list.length > 0 ? list : undefined;
}

type SubscriptionState = 'queued' | 'sent' | 'active' | 'refused';

interface ServerSubscription {
  readonly key: string;
  readonly assetId: string;
  readonly names: readonly string[] | undefined;
  id: string;
  readonly listeners: Set<LiveListener>;
  state: SubscriptionState;
  /** Confirmed on an earlier connection: listeners reload once when it is confirmed again. */
  everActive: boolean;
}

type Operation = { kind: 'subscribe'; sub: ServerSubscription } | { kind: 'unsubscribe'; id: string };

export class EventSocketHub {
  private readonly subs = new Map<string, ServerSubscription>();
  private readonly byId = new Map<string, ServerSubscription>();
  private queue: Operation[] = [];
  private awaiting: ServerSubscription | undefined;
  private socket: SocketLike | undefined;
  private socketOpen = false;
  private confirmed = false;
  private state: SocketState = 'idle';
  private backoff: number;
  private reconnectTimer: unknown;
  private hiddenTimer: unknown;
  private refusedTimer: unknown;
  private visibilityOff: (() => void) | undefined;
  private connectSeq = 0;
  private connects = 0;
  private subscriptionSeq = 0;
  private eventsReceived = 0;
  private eventsIgnored = 0;
  private readonly env: RuntimeEnvironment;
  private readonly createSocket: SocketFactory;
  private readonly hiddenCloseMs: number;
  private readonly minBackoff: number;
  private readonly maxBackoff: number;
  private readonly id = ++hubCounter;

  constructor(private readonly options: EventSocketOptions) {
    this.env = options.env ?? defaultEnvironment();
    this.createSocket = options.createSocket ?? ((url) => new WebSocket(url) as unknown as SocketLike);
    this.hiddenCloseMs = options.hiddenCloseMs ?? 5 * 60_000;
    this.minBackoff = options.minBackoffMs ?? 1000;
    this.maxBackoff = options.maxBackoffMs ?? 30_000;
    this.backoff = this.minBackoff;
  }

  private log(message: string): void {
    (this.options.log ?? ((m: string) => console.info(`[view-studio] ${m}`)))(message);
  }

  private nextId(): string {
    return `vs-${this.id}-${++this.subscriptionSeq}`;
  }

  /**
   * Adds a listener for the attribute events of one asset (`attributeNames` given and not empty: only those
   * attributes, filtered by the server); the returned function removes it (idempotent). Listeners with the same asset
   * and attribute set share one server subscription.
   */
  subscribe(assetId: string, listener: LiveListener, attributeNames?: readonly string[]): () => void {
    const names = normalizeNames(attributeNames);
    const key = `${assetId}\u0000${names ? names.join('\u0001') : '*'}`;
    let sub = this.subs.get(key);
    if (!sub) {
      sub = { key, assetId, names, id: this.nextId(), listeners: new Set(), state: 'queued', everActive: false };
      this.subs.set(key, sub);
      this.byId.set(sub.id, sub);
      if (this.socketOpen) this.queue.push({ kind: 'subscribe', sub });
    }
    sub.listeners.add(listener);
    const own = sub;
    if (this.state === 'idle' || this.state === 'closed') this.start();
    else this.pump();
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      own.listeners.delete(listener);
      if (own.listeners.size === 0 && this.subs.get(own.key) === own) this.release(own);
      if (this.subs.size === 0) this.stop();
    };
  }

  /** A subscription without listeners: dropped from the queue, or unsubscribed in turn. */
  private release(sub: ServerSubscription): void {
    this.subs.delete(sub.key);
    this.byId.delete(sub.id);
    if (sub.state === 'queued') {
      this.queue = this.queue.filter((op) => op.kind !== 'subscribe' || op.sub !== sub);
    } else if ((sub.state === 'sent' || sub.state === 'active') && this.socketOpen) {
      this.queue.push({ kind: 'unsubscribe', id: sub.id });
      this.pump();
    }
  }

  /** Listeners of an asset id over all its subscriptions (tests and diagnostics). */
  refCount(assetId: string): number {
    let n = 0;
    for (const s of this.subs.values()) if (s.assetId === assetId) n += s.listeners.size;
    return n;
  }

  /** Listeners per asset id over all its subscriptions (debug counters; ids only, never values or the URL). */
  assetCounts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const s of this.subs.values()) out[s.assetId] = (out[s.assetId] ?? 0) + s.listeners.size;
    return out;
  }

  /** Length of the request queue (debug counters: bounded by the subscriptions, never by the events). */
  get queued(): number {
    return this.queue.length;
  }

  stats(): EventSocketStats {
    let listeners = 0;
    let pending = 0;
    let refused = 0;
    const assets = new Set<string>();
    for (const s of this.subs.values()) {
      listeners += s.listeners.size;
      assets.add(s.assetId);
      if (s.state === 'queued' || s.state === 'sent') pending++;
      if (s.state === 'refused') refused++;
    }
    return {
      state: this.state,
      assets: assets.size,
      listeners,
      timers: (this.reconnectTimer !== undefined ? 1 : 0) + (this.hiddenTimer !== undefined ? 1 : 0)
        + (this.refusedTimer !== undefined ? 1 : 0),
      domListeners: this.visibilityOff ? 1 : 0,
      connected: this.state === 'open',
      connects: this.connects,
      subscriptions: this.subs.size,
      pending,
      refused,
      events: this.eventsReceived,
      ignored: this.eventsIgnored,
    };
  }

  private start(): void {
    this.backoff = this.minBackoff;
    this.watchVisibility();
    void this.connect();
  }

  private stop(): void {
    this.clearReconnect();
    this.clearHidden();
    this.clearRefused();
    this.visibilityOff?.();
    this.visibilityOff = undefined;
    this.closeSocket(true);
    this.state = 'closed';
  }

  private watchVisibility(): void {
    const doc = this.env.document;
    if (!doc || this.visibilityOff) return;
    const onChange = (): void => this.onVisibility();
    doc.addEventListener('visibilitychange', onChange);
    this.visibilityOff = () => doc.removeEventListener('visibilitychange', onChange);
  }

  private onVisibility(): void {
    const hidden = this.env.document?.visibilityState === 'hidden';
    if (hidden) {
      if (this.hiddenTimer === undefined && this.state !== 'paused') {
        this.hiddenTimer = this.env.setTimeout(() => {
          this.hiddenTimer = undefined;
          if (this.env.document?.visibilityState !== 'hidden' || this.subs.size === 0) return;
          this.log('event connection paused while the page is hidden');
          this.clearReconnect();
          this.clearRefused();
          this.closeSocket(true);
          this.state = 'paused';
        }, this.hiddenCloseMs);
      }
      return;
    }
    this.clearHidden();
    if (this.state === 'paused' && this.subs.size > 0) {
      this.backoff = this.minBackoff;
      void this.connect();
    }
  }

  private clearHidden(): void {
    if (this.hiddenTimer !== undefined) this.env.clearTimeout(this.hiddenTimer);
    this.hiddenTimer = undefined;
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== undefined) this.env.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
  }

  private clearRefused(): void {
    if (this.refusedTimer !== undefined) this.env.clearTimeout(this.refusedTimer);
    this.refusedTimer = undefined;
  }

  private send(socket: SocketLike, text: string): boolean {
    try {
      socket.send(text);
      return true;
    } catch {
      // The socket went away between the check and the send: treat it as a lost connection.
      if (this.socket === socket) {
        this.closeSocket(false);
        this.scheduleReconnect('send failed');
      }
      return false;
    }
  }

  /** Sends queued requests in order; a SUBSCRIBE waits for its answer before anything after it is sent. */
  private pump(): void {
    while (this.socketOpen && !this.awaiting && this.queue.length > 0) {
      const socket = this.socket;
      if (!socket || socket.readyState !== 1) break;
      const op = this.queue.shift() as Operation;
      if (op.kind === 'unsubscribe') {
        if (!this.send(socket, `${UNSUBSCRIBE_PREFIX}${JSON.stringify({ subscriptionId: op.id })}`)) return;
        continue;
      }
      const sub = op.sub;
      if (this.subs.get(sub.key) !== sub || sub.state !== 'queued') continue;
      sub.state = 'sent';
      this.awaiting = sub;
      if (!this.send(socket, `${SUBSCRIBE_PREFIX}${JSON.stringify(subscribeMessage(sub.id, sub.assetId, sub.names, this.options.filterRealm))}`)) return;
    }
    if (this.socketOpen) this.state = this.awaiting || this.queue.length > 0 || !this.confirmed ? 'subscribing' : 'open';
  }

  private closeSocket(sendUnsubscribe: boolean): void {
    const socket = this.socket;
    this.socket = undefined;
    this.socketOpen = false;
    this.confirmed = false;
    this.awaiting = undefined;
    const queue = this.queue;
    this.queue = [];
    this.connectSeq++;
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    try {
      if (sendUnsubscribe && socket.readyState === 1) {
        const ids = queue.flatMap((op) => (op.kind === 'unsubscribe' ? [op.id] : []));
        for (const s of this.subs.values()) if (s.state === 'sent' || s.state === 'active') ids.push(s.id);
        for (const id of ids) socket.send(`${UNSUBSCRIBE_PREFIX}${JSON.stringify({ subscriptionId: id })}`);
      }
      socket.close();
    } catch {
      // A socket that is already closed may throw; nothing to release.
    }
  }

  private async connect(): Promise<void> {
    this.clearReconnect();
    this.closeSocket(false);
    if (this.subs.size === 0) return;
    const seq = ++this.connectSeq;
    this.state = 'connecting';
    let token: string;
    try {
      token = await this.options.getToken();
    } catch {
      if (seq === this.connectSeq) this.scheduleReconnect('no token');
      return;
    }
    if (seq !== this.connectSeq || this.subs.size === 0) return;
    let socket: SocketLike;
    try {
      socket = this.createSocket(eventSocketUrl(this.options.endpoint, this.options.realm, token));
    } catch {
      this.scheduleReconnect('the connection could not be created');
      return;
    }
    this.socket = socket;
    this.connectSeq = seq;
    this.connects++;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.socketOpen = true;
      this.confirmed = false;
      this.state = 'subscribing';
      this.clearRefused();
      // Every subscription is (re)requested on the new connection, under a new id.
      this.queue = [];
      for (const sub of this.subs.values()) {
        this.byId.delete(sub.id);
        sub.id = this.nextId();
        this.byId.set(sub.id, sub);
        sub.state = 'queued';
        this.queue.push({ kind: 'subscribe', sub });
      }
      this.pump();
    };
    socket.onmessage = (ev: MessageEvent) => {
      if (this.socket !== socket) return;
      this.onFrame(typeof ev.data === 'string' ? ev.data : '');
    };
    // Close and error events are not logged: their target carries the URL with the token.
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.socketOpen = false;
      this.awaiting = undefined;
      this.queue = [];
      this.scheduleReconnect('connection closed');
    };
    socket.onerror = () => {
      if (this.socket !== socket) return;
      this.closeSocket(false);
      this.scheduleReconnect('connection error');
    };
  }

  private scheduleReconnect(reason: string): void {
    if (this.subs.size === 0 || this.state === 'paused') return;
    this.state = 'waiting';
    const delay = this.backoff;
    this.backoff = Math.min(this.maxBackoff, this.backoff * 2);
    this.log(`event connection lost (${reason}); retrying in ${Math.round(delay / 1000)} s`);
    this.clearReconnect();
    this.reconnectTimer = this.env.setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.connect();
    }, delay);
  }

  private scheduleRefusedRetry(): void {
    if (this.refusedTimer !== undefined) return;
    this.refusedTimer = this.env.setTimeout(() => {
      this.refusedTimer = undefined;
      if (!this.socketOpen) return;
      for (const sub of this.subs.values()) {
        if (sub.state !== 'refused') continue;
        sub.state = 'queued';
        this.queue.push({ kind: 'subscribe', sub });
      }
      this.pump();
    }, this.maxBackoff);
  }

  private onFrame(data: string): void {
    if (data.startsWith(SUBSCRIBED_PREFIX)) {
      // Answers come in the order of the requests: this one belongs to the request that waits.
      const sub = this.awaiting;
      this.awaiting = undefined;
      this.confirmed = true;
      this.backoff = this.minBackoff;
      if (sub && this.subs.get(sub.key) === sub) {
        sub.state = 'active';
        const restored = sub.everActive;
        sub.everActive = true;
        if (restored) this.notifyReconnect(sub);
      }
      this.pump();
      return;
    }
    if (data.startsWith(UNAUTHORIZED_PREFIX)) {
      const sub = this.awaiting;
      this.awaiting = undefined;
      if (sub) {
        this.log('event subscription refused by the server (unauthorized); retrying later');
        if (this.subs.get(sub.key) === sub) {
          sub.state = 'refused';
          this.scheduleRefusedRetry();
        }
        this.pump();
        return;
      }
      // Not the answer to a request of ours: the connection itself is refused.
      this.log('event connection refused by the server (unauthorized)');
      this.closeSocket(false);
      this.backoff = this.maxBackoff;
      this.scheduleReconnect('unauthorized');
      return;
    }
    if (data.startsWith(TRIGGERED_PREFIX)) {
      let payload: unknown;
      try {
        payload = JSON.parse(data.substring(TRIGGERED_PREFIX.length));
      } catch {
        return;
      }
      if (!isRecord(payload) || typeof payload['subscriptionId'] !== 'string' || !Array.isArray(payload['events'])) return;
      const sub = this.byId.get(payload['subscriptionId']);
      if (!sub) return;
      for (const raw of payload['events']) {
        const event = parseAttributeEvent(raw);
        if (!event) continue;
        this.eventsReceived++;
        // Guard: the server filters already; anything else that arrives is not for these listeners.
        if (event.assetId !== sub.assetId || (sub.names && !sub.names.includes(event.attributeName))) {
          this.eventsIgnored++;
          continue;
        }
        for (const l of [...sub.listeners]) {
          try { l.onEvent(event); } catch (e) { console.warn('[view-studio] live event handler failed', e); }
        }
      }
    }
    // EVENT: frames are replies to requests this client does not send.
  }

  private notifyReconnect(sub: ServerSubscription): void {
    for (const l of [...sub.listeners]) {
      try { l.onReconnect?.(); } catch (e) { console.warn('[view-studio] reconnect handler failed', e); }
    }
  }

  /** Closes everything (used when a page discards its hubs; normal clean-up happens when the last listener leaves). */
  dispose(): void {
    this.stop();
    this.subs.clear();
    this.byId.clear();
  }
}

const hubs = new Map<string, EventSocketHub>();

/**
 * The page wide hub of a realm (one connection per page, sign-in realm and target realm: `filterRealm`).
 */
export function sharedEventSocket(origin: string, realm: string, getToken: () => Promise<string>, filterRealm?: string): EventSocketHub {
  const key = `${origin}\u0000${realm}\u0000${filterRealm ?? ''}`;
  let hub = hubs.get(key);
  if (!hub) {
    hub = new EventSocketHub({ endpoint: eventEndpoint(origin), realm, getToken, ...(filterRealm ? { filterRealm } : {}) });
    hubs.set(key, hub);
  }
  return hub;
}
