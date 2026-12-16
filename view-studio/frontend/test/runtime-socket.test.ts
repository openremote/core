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
import {
  EventSocketHub, eventEndpoint, eventSocketUrl, parseAttributeEvent, subscribeMessage, type AttributeEvent,
} from '../src/runtime/event-socket.js';
import { defaultEnvironment } from '../src/runtime/scope.js';
import { FakeDocument, FakeSocket } from './runtime-fakes.js';

const TOKEN = 'eyJ.secret-token.sig';

function makeHub(doc = new FakeDocument(), log: string[] = []) {
  let tokens = 0;
  const hub = new EventSocketHub({
    endpoint: 'wss://or.example/websocket/events', realm: 'tenant a',
    getToken: () => Promise.resolve(`${TOKEN}${tokens++ === 0 ? '' : tokens}`),
    createSocket: (url) => new FakeSocket(url),
    env: { ...defaultEnvironment(), document: doc as unknown as Document },
    log: (m) => log.push(m),
  });
  return { hub, doc, log };
}

const listener = () => {
  const events: AttributeEvent[] = [];
  let reconnects = 0;
  return {
    events,
    get reconnects() { return reconnects; },
    onEvent: (e: AttributeEvent) => events.push(e),
    onReconnect: () => { reconnects++; },
  };
};

beforeEach(() => {
  FakeSocket.reset();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('event socket frames (as @openremote/core 1.36.0 writes and reads them)', () => {
  it('URL: realm and "Bearer <token>" URL encoded; endpoint from the page origin', () => {
    expect(eventEndpoint('https://or.example')).toBe('wss://or.example/websocket/events');
    expect(eventEndpoint('http://localhost:8080')).toBe('ws://localhost:8080/websocket/events');
    expect(eventSocketUrl('wss://h/websocket/events', 'tenant a', 'a.b-c'))
      .toBe('wss://h/websocket/events?Realm=tenant%20a&Authorization=Bearer%20a.b-c');
  });

  it('parses attribute events and ignores other events', () => {
    expect(parseAttributeEvent({ eventType: 'attribute', ref: { id: 'a', name: 'x' }, value: 1, timestamp: 5 }))
      .toMatchObject({ assetId: 'a', attributeName: 'x', value: 1, timestamp: 5 });
    expect(parseAttributeEvent({ eventType: 'asset', asset: { id: 'a' } })).toBeUndefined();
    expect(parseAttributeEvent({ eventType: 'attribute', ref: { id: 1 } })).toBeUndefined();
  });
});

describe('shared event socket', () => {
  it('one connection per page; one serialised, asset filtered subscription per asset; reference counted', async () => {
    const { hub } = makeHub();
    const a = listener();
    const b = listener();
    const c = listener();
    const offA = hub.subscribe('a1', a);
    const offB = hub.subscribe('a1', b);
    const offC = hub.subscribe('a2', c);
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.instances).toHaveLength(1);
    const s = FakeSocket.last();
    expect(s.url).toBe(`wss://or.example/websocket/events?Realm=tenant%20a&Authorization=${encodeURIComponent(`Bearer ${TOKEN}`)}`);
    s.open();
    // The frame verified on the server (docs/views.md); the second SUBSCRIBE waits for the answer to the first.
    expect(s.sent).toHaveLength(1);
    const first = JSON.parse(s.sent[0]!.substring('SUBSCRIBE:'.length)) as { subscriptionId: string };
    expect(first).toEqual({ subscriptionId: first.subscriptionId, eventType: 'attribute', filter: { filterType: 'asset', assetIds: ['a1'] } });
    expect(s.sent[0]!.startsWith('SUBSCRIBE:{"subscriptionId":')).toBe(true);
    expect(hub.stats()).toMatchObject({ state: 'subscribing', subscriptions: 2, pending: 2, connected: false });
    // The server echoes the subscription.
    s.receive(`SUBSCRIBED:${JSON.stringify(first)}`);
    expect(s.sent).toHaveLength(2);
    expect(JSON.parse(s.sent[1]!.substring('SUBSCRIBE:'.length))).toMatchObject({ eventType: 'attribute', filter: { filterType: 'asset', assetIds: ['a2'] } });
    s.answerPending();
    expect(hub.stats()).toMatchObject({ state: 'open', assets: 2, listeners: 3, subscriptions: 2, pending: 0, connected: true });
    s.trigger({ id: 'a1', name: 't', value: 1, timestamp: 10 }, { id: 'a2', name: 't', value: 2, timestamp: 11 });
    // A TRIGGERED frame of an unknown subscription is not ours; an event of another asset under our id is dropped
    // by the client side guard.
    s.triggerTo('other', { id: 'a1', name: 't', value: 9, timestamp: 12 });
    s.triggerTo(first.subscriptionId, { id: 'a2', name: 't', value: 8, timestamp: 12 });
    s.receive('EVENT:{"messageID":"x"}');
    expect(a.events.map((e) => e.value)).toEqual([1]);
    expect(b.events.map((e) => e.value)).toEqual([1]);
    expect(c.events.map((e) => e.value)).toEqual([2]);
    expect(hub.stats()).toMatchObject({ events: 3, ignored: 1 });
    expect(hub.refCount('a1')).toBe(2);
    offA();
    offA();
    expect(hub.refCount('a1')).toBe(1);
    expect(s.sent.filter((f) => f.startsWith('UNSUBSCRIBE:'))).toEqual([]);
    offB();
    expect(hub.refCount('a1')).toBe(0);
    expect(s.sent.at(-1)).toBe(`UNSUBSCRIBE:{"subscriptionId":"${first.subscriptionId}"}`);
    expect(s.closed).toBe(false);
    const second = s.subscribeFrames()[1]!.id;
    offC();
    expect(s.sent.at(-1)).toBe(`UNSUBSCRIBE:{"subscriptionId":"${second}"}`);
    expect(s.closed).toBe(true);
    expect(hub.stats()).toMatchObject({ state: 'closed', assets: 0, listeners: 0, timers: 0, domListeners: 0, subscriptions: 0 });
  });

  it('attributeNames narrow a subscription; listeners with the same asset and names share it', async () => {
    const { hub } = makeHub();
    const one = listener();
    const two = listener();
    const all = listener();
    const offOne = hub.subscribe('a1', one, ['temperature', 'pressure']);
    const offTwo = hub.subscribe('a1', two, ['pressure', 'temperature', 'pressure']);
    const offAll = hub.subscribe('a1', all, []);
    await vi.advanceTimersByTimeAsync(0);
    const s = FakeSocket.last();
    s.accept();
    expect(s.subscribeFrames().map((f) => [f.assetIds, f.attributeNames])).toEqual([
      [['a1'], ['pressure', 'temperature']],
      [['a1'], undefined],
    ]);
    expect(subscribeMessage('x', 'a1', ['pressure'])).toEqual({ subscriptionId: 'x', eventType: 'attribute',
      filter: { filterType: 'asset', assetIds: ['a1'], attributeNames: ['pressure'] } });
    s.trigger({ id: 'a1', name: 'pressure', value: 5, timestamp: 1 }, { id: 'a1', name: 'speed', value: 7, timestamp: 1 });
    expect(one.events.map((e) => e.attributeName)).toEqual(['pressure']);
    expect(two.events.map((e) => e.attributeName)).toEqual(['pressure']);
    expect(all.events.map((e) => e.attributeName)).toEqual(['pressure', 'speed']);
    // Guard: an attribute outside the names is dropped even if the server sent it.
    s.triggerTo(s.subscribeFrames()[0]!.id, { id: 'a1', name: 'speed', value: 8, timestamp: 2 });
    expect(one.events).toHaveLength(1);
    expect(hub.stats()).toMatchObject({ subscriptions: 2, listeners: 3, assets: 1 });
    offOne();
    offTwo();
    offAll();
  });

  it('switching assets subscribes the new one first and unsubscribes the old one after its answer', async () => {
    const { hub } = makeHub();
    const l = listener();
    const offOld = hub.subscribe('a1', l);
    await vi.advanceTimersByTimeAsync(0);
    const s = FakeSocket.last();
    s.accept();
    const oldId = s.subscriptionId();
    const offNew = hub.subscribe('a2', l);
    offOld();
    expect(s.closed).toBe(false);
    // SUBSCRIBE a2 is on its way; the UNSUBSCRIBE waits for its answer (requests are serialised).
    expect(s.sent.at(-1)!.startsWith('SUBSCRIBE:')).toBe(true);
    expect(JSON.parse(s.sent.at(-1)!.substring('SUBSCRIBE:'.length))).toMatchObject({ filter: { assetIds: ['a2'] } });
    expect(hub.refCount('a1')).toBe(0);
    s.answerPending();
    expect(s.sent.at(-1)).toBe(`UNSUBSCRIBE:{"subscriptionId":"${oldId}"}`);
    // A subscription released before it was sent is never sent.
    const offQuick = hub.subscribe('a3', listener());
    const offQuicker = hub.subscribe('a4', listener());
    offQuicker();
    s.answerPending();
    expect(s.subscribeFrames().map((f) => f.assetIds?.[0])).toEqual(['a1', 'a2', 'a3']);
    offQuick();
    offNew();
    expect(s.closed).toBe(true);
  });

  it('reconnects with backoff, restores the subscription and asks listeners to reload once', async () => {
    const { hub, log } = makeHub();
    const a = listener();
    const off = hub.subscribe('a1', a);
    await vi.advanceTimersByTimeAsync(0);
    FakeSocket.last().accept();
    expect(a.reconnects).toBe(0);
    FakeSocket.last().drop();
    expect(hub.stats()).toMatchObject({ state: 'waiting', timers: 1 });
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSocket.instances).toHaveLength(2);
    // The new connection fails before it opens: the next delay doubles.
    FakeSocket.last().drop();
    await vi.advanceTimersByTimeAsync(1999);
    expect(FakeSocket.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSocket.instances).toHaveLength(3);
    const s3 = FakeSocket.last();
    expect(s3.url).toContain('Authorization=');
    s3.accept();
    expect(a.reconnects).toBe(1);
    s3.trigger({ id: 'a1', name: 't', value: 7, timestamp: 1 });
    expect(a.events.map((e) => e.value)).toEqual([7]);
    // A later loss starts again at the shortest delay.
    s3.drop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeSocket.instances).toHaveLength(4);
    off();
    expect(hub.stats()).toMatchObject({ assets: 0, timers: 0, domListeners: 0 });
    // The URL carries the token: no log line may contain it.
    expect(log.length).toBeGreaterThan(0);
    for (const line of log) expect(line).not.toContain(TOKEN);
  });

  it('closes after the tab was hidden for more than 5 minutes and restores on return', async () => {
    const { hub, doc } = makeHub();
    const a = listener();
    const off = hub.subscribe('a1', a);
    await vi.advanceTimersByTimeAsync(0);
    FakeSocket.last().accept();
    doc.setHidden(true);
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    doc.setHidden(false);
    doc.setHidden(true);
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
    expect(FakeSocket.last().closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSocket.last().closed).toBe(true);
    expect(hub.stats().state).toBe('paused');
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(FakeSocket.instances).toHaveLength(1);
    doc.setHidden(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.last().accept();
    expect(a.reconnects).toBe(1);
    off();
    expect(doc.listenerCount).toBe(0);
  });

  it('a refused subscription is retried after the longest delay; the others keep running', async () => {
    const { hub, log } = makeHub();
    const denied = listener();
    const fine = listener();
    const offDenied = hub.subscribe('secret', denied);
    const offFine = hub.subscribe('a1', fine);
    await vi.advanceTimersByTimeAsync(0);
    const s = FakeSocket.last();
    s.open();
    s.refuseNext();
    expect(s.closed).toBe(false);
    s.answerPending();
    expect(hub.stats()).toMatchObject({ refused: 1, subscriptions: 2, timers: 1 });
    s.trigger({ id: 'a1', name: 't', value: 1, timestamp: 1 });
    expect(fine.events).toHaveLength(1);
    expect(log.some((m) => m.includes('unauthorized'))).toBe(true);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(s.subscribeFrames()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.subscribeFrames().map((f) => f.assetIds?.[0])).toEqual(['secret', 'a1', 'secret']);
    s.answerPending();
    expect(hub.stats()).toMatchObject({ refused: 0, pending: 0, timers: 0 });
    expect(FakeSocket.instances).toHaveLength(1);
    offDenied();
    offFine();
  });

  it('an UNAUTHORIZED frame that answers no request closes and retries at the longest delay', async () => {
    const { hub } = makeHub();
    const off = hub.subscribe('a1', listener());
    await vi.advanceTimersByTimeAsync(0);
    const s = FakeSocket.last();
    s.accept();
    s.receive('UNAUTHORIZED:{"subscriptionId":"x"}');
    expect(s.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(FakeSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSocket.instances).toHaveLength(2);
    off();
  });

  it('a subscriber that leaves while the token is fetched opens no socket', async () => {
    const { hub } = makeHub();
    const off = hub.subscribe('a1', listener());
    off();
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.instances).toHaveLength(0);
    expect(hub.stats()).toMatchObject({ state: 'closed', timers: 0, domListeners: 0 });
  });
});
