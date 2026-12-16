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
 * The data source types (docs/views.md, "Data sources"; `NAVIGATE`: docs/navigation.md, "The `NAVIGATE` data source"). Common behaviour lives in `DataSource`:
 * - outputs `loading`, `error`, `loadedAt` plus the type's own outputs, written to the store;
 * - parameters read at call time: the value last delivered by a binding, else `Parameters` of the document, else
 *   `Config`;
 * - latest wins: a call while one is in flight aborts the previous request;
 * - a missing required parameter (undefined, null or "") clears the outputs and leaves the source idle, no error;
 * - previous data is kept on failure; events `Loaded` and `Failed`;
 * - `AutoLoad` executes once on start, `RefreshIntervalSec > 0` re-executes on a timer (skipped while loading or while
 *   the page is hidden; not for live `ASSET_ATTRIBUTES` sources and never for `ATTRIBUTE_WRITE`; a live `ASSET_QUERY`
 *   keeps it, for its row set).
 *
 * Change detection (docs/views.md, "Bindings"): the host's `write` compares by identity. A source hands over a new array or object
 * only when the output changed: the result of a call is merged into the previous output with `shareStructure`
 * (rows and members that are equal keep their identity, an unchanged output keeps its reference), and live updates
 * build new objects only for what an event changed.
 */
import { convert } from '../core/base-types.js';
import { describeError, isAbortError } from '../core/api.js';
import { sameValue } from '../core/widget-host.js';
import type { DataSourceDefinition, SourceType } from './document.js';
import type { AttributeEvent, EventSocketHub } from './event-socket.js';
import type { Scope } from './scope.js';
import type { NavigationContext } from '../core/widget-host.js';
import { isAllowedUrl, isReservedKey } from './navigation.js';

export interface DataSourceHost {
  /** The realm the view works on (for a super user possibly a target realm). */
  readonly realm: string;
  /**
   * The realm of the sign-in when it is not `realm`. Platform requests go to its API path (the platform verifies
   * the token against the path realm) and name `realm` the platform's way: the asset query body names it; asset
   * reads, datapoints and attribute writes address the asset by id, which OpenRemote 1.36.0 accepts from a super user
   * for an asset of any realm. `CUSTOM_REST` cannot follow and refuses to run (`CustomRestSource.buildRequest`).
   */
  readonly signInRealm?: string | undefined;
  readonly scope: Scope;
  /** A request to the page origin; `url` is an absolute path (`/api/<realm>/...`). */
  request(method: string, url: string, body: unknown, signal: AbortSignal): Promise<{ status: number; body: unknown }>;
  /** Writes an output; a value with the same identity as the previous one is no change (docs/views.md, "Bindings"). */
  write(output: string, value: unknown): void;
  emit(event: 'Loaded' | 'Failed', payload: unknown): void;
  /** The shared event socket, or undefined when live data is not allowed (builder without live data). */
  socket(): EventSocketHub | undefined;
  isHidden(): boolean;
  now(): number;
  warn(message: string): void;
  /**
   * Navigation of the view host (`NAVIGATE`, docs/navigation.md, "The `NAVIGATE` data source"): `navigate` resolves true when the navigation
   * completed, false when it was cancelled or held, and rejects when the target failed. Absent outside a host.
   */
  readonly navigation?: NavigationContext | undefined;
}

export type Outputs = Record<string, unknown>;

export interface DataSourceStatus {
  key: string;
  type: SourceType;
  loading: boolean;
  lastError: string;
  executions: number;
  liveSubscriptions: number;
  droppedEvents: number;
  /** Live attribute events applied to the source state. */
  liveEvents?: number;
  /** Coalesced live publishes to the store (docs/views.md, "Data sources"). */
  publishes?: number;
  /** Row objects created for the `rows` and `live` outputs by live updates (allocation measure). */
  rowsCreated?: number;
  /** Why a live source does not follow its data live (for example an `ASSET_QUERY` result over the limit). */
  warning?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMissing(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

function str(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v !== '') : [];
}

function positive(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

const enc = (value: string): string => encodeURIComponent(value);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/**
 * `next` with every part that is structurally equal to the same part of `prev` replaced by that part of `prev`:
 * equal rows and members keep their identity, and when everything is equal `prev` itself is returned (when nothing
 * could be shared, `next` itself). Arrays are matched by index, plain objects by key. Used once per call of a source (not per live event), so that a refresh
 * with unchanged data changes nothing downstream and a table bound to it is not re-rendered.
 */
export function shareStructure<T>(prev: unknown, next: T): T {
  if (Object.is(prev, next)) return next;
  if (Array.isArray(prev) && Array.isArray(next)) {
    let same = prev.length === next.length;
    const out: unknown[] = new Array<unknown>(next.length);
    let replaced = false;
    for (let i = 0; i < next.length; i++) {
      const n = next[i] as unknown;
      const v = i < prev.length ? shareStructure(prev[i], n) : n;
      out[i] = v;
      if (v !== n) replaced = true;
      if (same && v !== prev[i]) same = false;
    }
    return (same ? prev : replaced ? out : next) as T;
  }
  if (isPlainRecord(prev) && isPlainRecord(next)) {
    const keys = Object.keys(next);
    let same = keys.length === Object.keys(prev).length;
    let replaced = false;
    const out: Record<string, unknown> = {};
    for (const k of keys) {
      const has = Object.prototype.hasOwnProperty.call(prev, k);
      const v = has ? shareStructure(prev[k], next[k]) : next[k];
      out[k] = v;
      if (v !== next[k]) replaced = true;
      if (same && (!has || v !== prev[k])) same = false;
    }
    return (same ? prev : replaced ? out : next) as T;
  }
  return next;
}

export abstract class DataSource {
  protected readonly bound = new Map<string, unknown>();
  /** The value last written per output (the base for `shareStructure`). */
  private readonly written = new Map<string, unknown>();
  private controller: AbortController | undefined;
  private refreshTimer: unknown;
  protected started = false;
  protected destroyed = false;
  loading = false;
  lastError = '';
  executions = 0;
  droppedEvents = 0;

  constructor(readonly key: string, readonly def: DataSourceDefinition, protected readonly host: DataSourceHost) {}

  /** Parameters that must be present for a call. */
  abstract readonly required: readonly string[];
  /** Outputs when nothing is loaded (written at creation and when a required parameter is missing). */
  protected abstract emptyOutputs(): Outputs;
  protected abstract call(signal: AbortSignal): Promise<Outputs>;

  /** Writes the initial outputs. */
  init(): void {
    this.output('loading', false);
    this.output('error', '');
    this.output('loadedAt', null);
    for (const [name, value] of Object.entries(this.emptyOutputs())) this.output(name, value);
  }

  /** Outputs whose identity the source manages itself (written as they are, never compared structurally). */
  protected ownsIdentity(_name: string): boolean {
    return false;
  }

  /** Writes an output, sharing the structure of the previous value (an equal value keeps its identity). */
  protected output(name: string, value: unknown): void {
    const shared = typeof value === 'object' && value !== null && this.written.has(name) && !this.ownsIdentity(name)
      ? shareStructure(this.written.get(name), value) : value;
    this.written.set(name, shared);
    this.host.write(name, shared);
  }

  /** Writes an output that the caller knows to be new (or unchanged by identity); no structural comparison. */
  protected outputAsIs(name: string, value: unknown): void {
    this.written.set(name, value);
    this.host.write(name, value);
  }

  /** Value of a parameter at call time: bound value, else the document's `Parameters`, else `Config`. */
  param(name: string): unknown {
    if (this.bound.has(name)) return this.bound.get(name);
    const p = this.def.Parameters ?? {};
    if (p[name] !== undefined) return p[name];
    return this.def.Config[name];
  }

  setParameter(name: string, value: unknown): void {
    const had = this.bound.has(name);
    const old = this.bound.get(name);
    if (had && sameValue(old, value)) return;
    this.bound.set(name, value);
    if (this.started && !this.destroyed) this.parameterChanged(name, old, value);
  }

  /** Hook for live sources. */
  protected parameterChanged(_name: string, _old: unknown, _value: unknown): void { /* nothing by default */ }

  get isLive(): boolean {
    return false;
  }

  protected missingParameters(): string[] {
    return this.required.filter((n) => isMissing(this.param(n)));
  }

  /** Executes the source (service `Execute`). Resolves when the call ended (or was superseded). */
  async execute(): Promise<void> {
    if (this.destroyed) return;
    if (this.missingParameters().length > 0) {
      this.abort();
      this.setLoading(false);
      this.output('error', '');
      this.lastError = '';
      for (const [name, value] of Object.entries(this.emptyOutputs())) this.output(name, value);
      this.idle();
      return;
    }
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    this.executions++;
    this.setLoading(true);
    try {
      const outputs = await this.call(controller.signal);
      if (controller !== this.controller || this.destroyed) return;
      for (const [name, value] of Object.entries(outputs)) this.output(name, value);
      this.output('loadedAt', this.host.now());
      this.output('error', '');
      this.lastError = '';
      this.controller = undefined;
      this.setLoading(false);
      this.host.emit('Loaded', { source: this.key });
    } catch (e) {
      if (controller !== this.controller || this.destroyed || isAbortError(e)) return;
      this.controller = undefined;
      const message = describeError(e);
      this.lastError = message;
      this.output('error', message);
      this.setLoading(false);
      this.host.emit('Failed', { source: this.key, error: message });
    }
  }

  /** Hook: the source went idle because a required parameter is missing. */
  protected idle(): void { /* nothing by default */ }

  private setLoading(value: boolean): void {
    this.loading = value;
    this.output('loading', value);
  }

  protected abort(): void {
    const c = this.controller;
    this.controller = undefined;
    c?.abort();
  }

  /** Whether `AutoLoad` and the refresh timer apply to this type. */
  protected get autoExecutes(): boolean {
    return true;
  }

  /** Starts `AutoLoad`, the refresh timer and (for live sources) the subscription. */
  start(): void {
    if (this.started || this.destroyed) return;
    this.started = true;
    const seconds = this.def.RefreshIntervalSec ?? 0;
    if (this.autoExecutes && seconds > 0 && !this.isLive) {
      this.refreshTimer = this.host.scope.setInterval(() => {
        if (!this.loading && !this.host.isHidden()) void this.execute();
      }, seconds * 1000);
    }
    this.startLive();
    if (this.autoExecutes && this.def.AutoLoad) void this.execute();
  }

  protected startLive(): void { /* live sources only */ }
  protected stopLive(): void { /* live sources only */ }

  /** Stops timers, subscriptions and the call in flight; outputs stay. `start()` may be called again. */
  stop(): void {
    this.started = false;
    this.host.scope.clearInterval(this.refreshTimer);
    this.refreshTimer = undefined;
    this.stopLive();
    this.abort();
    if (this.loading) this.setLoading(false);
  }

  destroy(): void {
    this.stop();
    this.destroyed = true;
  }

  get liveSubscriptions(): number {
    return 0;
  }

  /** The asset ids this source holds a subscription for on the event connection (debug counters). */
  subscribedAssets(): string[] {
    return [];
  }

  /**
   * Sizes of the source's internal maps and buffers (debug counters, docs/architecture.md, "Performance and hardening"): they follow the data
   * (assets, attributes), never the number of events or calls.
   */
  mapSizes(): Record<string, number> {
    return { bound: this.bound.size, written: this.written.size };
  }

  status(): DataSourceStatus {
    return {
      key: this.key, type: this.def.SourceType, loading: this.loading, lastError: this.lastError,
      executions: this.executions, liveSubscriptions: this.liveSubscriptions, droppedEvents: this.droppedEvents,
      ...this.liveStatus(),
    };
  }

  /** Counters of live sources (diagnostics). */
  protected liveStatus(): Partial<DataSourceStatus> {
    return {};
  }

  /** `/api/<sign-in realm><path>`: a platform endpoint on the path the token is valid for. */
  protected api(path: string): string {
    return `/api/${enc(this.host.signInRealm ?? this.host.realm)}${path}`;
  }

  /** The target realm when the view works on another realm than the sign-in's, else undefined. */
  protected get targetRealm(): string | undefined {
    const signIn = this.host.signInRealm;
    return signIn !== undefined && signIn !== this.host.realm ? this.host.realm : undefined;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Coalesced live publishing (ASSET_ATTRIBUTES, ASSET_QUERY)

/** Default and lower bound of `Config.liveIntervalMs` (docs/views.md, "Data sources"); also the publish interval of `ASSET_QUERY`. */
export const LIVE_INTERVAL_MS = 250;
export const LIVE_INTERVAL_MIN_MS = 50;

/**
 * Schedules the publish of a live source: at most one per animation frame and not more often than `interval()`
 * milliseconds; nothing while the tab is hidden (a visibility listener, once `watch()` was called, catches up with
 * one publish when the tab is visible again). `pending()` says whether there is anything to publish.
 */
class LivePublisher {
  private scheduled = false;
  private timer: unknown;
  private frame: unknown;
  private lastAt = -Infinity;
  private visibilityOff: (() => void) | undefined;

  constructor(private readonly host: DataSourceHost, private readonly interval: () => number,
    private readonly pending: () => boolean, private readonly alive: () => boolean, private readonly run: () => void) {}

  /** Listens to the page visibility (idempotent). */
  watch(): void {
    if (this.visibilityOff) return;
    const doc = this.host.scope.env.document;
    if (!doc) return;
    this.visibilityOff = this.host.scope.listen(doc, 'visibilitychange', () => {
      // Catch up with one publish when the tab is visible again.
      if (!this.host.isHidden()) this.schedule();
    });
  }

  schedule(): void {
    if (this.scheduled || !this.alive() || !this.pending()) return;
    if (this.host.isHidden()) return;   // the visibility listener catches up
    this.scheduled = true;
    const scope = this.host.scope;
    const wait = this.lastAt + this.interval() - this.host.now();
    if (wait <= 0) {
      this.frame = scope.requestFrame(() => this.fire());
    } else {
      this.timer = scope.setTimeout(() => {
        this.timer = undefined;
        this.frame = scope.requestFrame(() => this.fire());
      }, wait);
    }
  }

  /** Cancels a scheduled publish (the pending changes stay). */
  cancel(): void {
    this.host.scope.clearTimeout(this.timer);
    this.host.scope.cancelFrame(this.frame);
    this.timer = undefined;
    this.frame = undefined;
    this.scheduled = false;
  }

  /** Cancels and stops listening to the page visibility. */
  stop(): void {
    this.cancel();
    this.visibilityOff?.();
    this.visibilityOff = undefined;
  }

  private fire(): void {
    this.frame = undefined;
    this.scheduled = false;
    if (!this.alive() || this.host.isHidden()) return;
    this.lastAt = this.host.now();
    this.run();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// ASSET_QUERY

function attributeValues(asset: Record<string, unknown>): Map<string, { value: unknown; timestamp: unknown; type: unknown }> {
  const out = new Map<string, { value: unknown; timestamp: unknown; type: unknown }>();
  const attrs = asset['attributes'];
  if (!isRecord(attrs)) return out;
  for (const [name, a] of Object.entries(attrs)) {
    if (isRecord(a)) out.set(name, { value: a['value'] ?? null, timestamp: a['timestamp'] ?? null, type: a['type'] ?? null });
  }
  return out;
}

/**
 * At most this many assets of one `ASSET_QUERY` result are followed live (docs/views.md, "Data sources"). A larger result is loaded
 * as usual but not followed (one server subscription per asset), and the source reports a warning.
 */
export const QUERY_LIVE_MAX_ASSETS = 500;

/** Members of a query row that are not attribute columns (written after the attributes, so they win). */
const QUERY_ROW_FIELDS: readonly string[] = ['id', 'name', 'type', 'parentId', 'createdOn'];

interface QueryAsset {
  /** Index of the asset's row in `rows`. */
  index: number;
  /** Attribute columns of the row that events may patch. */
  columns: ReadonlySet<string>;
}

const tsKey = (assetId: string, attribute: string): string => `${assetId}\u0000${attribute}`;

/** `Config.nameMatch` to the platform's string match of `names`. */
const NAME_MATCHES: Readonly<Record<string, string>> = { contains: 'CONTAINS', exact: 'EXACT', startsWith: 'BEGIN' };
/** `Config.orderBy` to the platform's `orderBy.property`. */
const ORDER_PROPERTIES: Readonly<Record<string, string>> = { name: 'NAME', createdOn: 'CREATED_ON' };
/** The operators of `Config.where`: the names of the state definition rules (docs/presentation.md, "Evaluation"). */
export const WHERE_OPS: readonly string[] = ['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'contains'];

export interface WhereCondition { attribute: string; op: string; value: unknown }

/** `Config.where` as conditions (one object or an array; all must hold); invalid entries are left out. */
export function whereConditions(value: unknown): WhereCondition[] {
  const list = Array.isArray(value) ? value : isRecord(value) ? [value] : [];
  const out: WhereCondition[] = [];
  for (const c of list) {
    if (!isRecord(c) || typeof c['attribute'] !== 'string' || c['attribute'] === '' || !WHERE_OPS.includes(c['op'] as string)) continue;
    out.push({ attribute: c['attribute'], op: c['op'] as string, value: c['value'] ?? null });
  }
  return out;
}

function numeric(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/**
 * One row against one condition: numbers compare as numbers (a numeric text counts), everything else as text;
 * `contains` is a case insensitive text match. A missing or null cell matches `ne` only (and `eq` with null).
 */
export function whereMatches(row: Readonly<Record<string, unknown>>, c: WhereCondition): boolean {
  const cell = row[c.attribute];
  if (cell === undefined || cell === null) return c.op === 'ne' ? c.value !== null : c.op === 'eq' && c.value === null;
  if (c.op === 'contains') return String(c.value ?? '') !== '' && String(cell).toLowerCase().includes(String(c.value).toLowerCase());
  const a = numeric(cell);
  const b = numeric(c.value);
  const cmp = a !== undefined && b !== undefined ? a - b : String(typeof cell === 'object' ? JSON.stringify(cell) : cell)
    .localeCompare(String(c.value ?? ''));
  switch (c.op) {
    case 'eq': return a !== undefined && b !== undefined ? cmp === 0 : String(cell) === String(c.value);
    case 'ne': return a !== undefined && b !== undefined ? cmp !== 0 : String(cell) !== String(c.value);
    case 'lt': return cmp < 0;
    case 'lte': return cmp <= 0;
    case 'gt': return cmp > 0;
    default: return cmp >= 0;
  }
}

/** The same rows in the same order (element identity). */
function sameRows(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((r, i) => r === b[i]);
}

/**
 * `ASSET_QUERY`: one `POST /asset/query` per call. With `Config.live` (default true; only `false` switches it off)
 * the rows also follow attribute events (docs/views.md, "Data sources"): after a result arrives the source subscribes the assets of
 * the result on the shared event connection (the same per asset subscriptions as `ASSET_ATTRIBUTES`; a re-query
 * subscribes the new assets first and then leaves the ones no longer present), patches the cell of the event's row
 * and column, and publishes the patched `rows` coalesced (at most once per frame and per `LIVE_INTERVAL_MS`; only
 * the changed rows are new objects). The row set itself (assets created, deleted, renamed, moved) is not followed:
 * it changes on a call only. `count` does not change by events. A result of more than `QUERY_LIVE_MAX_ASSETS`
 * assets is not followed. Unlike `ASSET_ATTRIBUTES`, a live query keeps its refresh timer (for the row set).
 */
export class AssetQuerySource extends DataSource {
  readonly required: readonly string[] = [];
  /** The published rows: the rows of the result that pass `Config.where` (all of them without it). */
  private rowsOut: Record<string, unknown>[] = [];
  /** Every row of the result (the assets index into it); events patch these, `where` picks `rowsOut` from them. */
  private allRows: Record<string, unknown>[] = [];
  /** Assets of the current rows by id. */
  private assets = new Map<string, QueryAsset>();
  /** Timestamp of the newest value applied per (asset, attribute). */
  private lastTs = new Map<string, number>();
  /** Event values not yet published: asset id to attribute to value. */
  private readonly pendingPatches = new Map<string, Map<string, unknown>>();
  /** Unsubscribe functions per subscribed asset id. */
  private subs = new Map<string, () => void>();
  private reloadTimer: unknown;
  private readonly listener = {
    onEvent: (event: AttributeEvent): void => this.onEvent(event),
    onReconnect: (): void => this.reconnected(),
  };
  private readonly publisher = new LivePublisher(this.host, () => LIVE_INTERVAL_MS, () => this.pendingPatches.size > 0,
    () => !this.destroyed, () => this.publish());
  /** Why the current result is not followed live ('' when it is, or when live is off). */
  liveWarning = '';
  liveEvents = 0;
  publishes = 0;
  rowsCreated = 0;

  /** `Config.live`: absent means true (docs/views.md, "Data sources"); only `false` switches the live rows off. */
  get followsLive(): boolean {
    return this.def.Config['live'] !== false;
  }

  /** `Config.attributes` when it is an array (the attribute columns), else undefined (all attributes). */
  private get only(): string[] | undefined {
    return Array.isArray(this.def.Config['attributes']) ? strings(this.def.Config['attributes']) : undefined;
  }

  protected override ownsIdentity(name: string): boolean {
    return name === 'rows';
  }

  protected emptyOutputs(): Outputs {
    return { rows: this.rowsOut, count: 0 };
  }

  /** `Config.where`, read on every use (a changed definition recreates the source). */
  private get where(): WhereCondition[] {
    return whereConditions(this.def.Config['where']);
  }

  /** The rows that pass `where`; the previous published array when its rows are the same. */
  private visible(all: Record<string, unknown>[]): Record<string, unknown>[] {
    const where = this.where;
    if (where.length === 0) return all;
    const shown = all.filter((row) => where.every((c) => whereMatches(row, c)));
    return sameRows(shown, this.rowsOut) ? this.rowsOut : shown;
  }

  /** The request body (an OpenRemote asset query, docs/views.md). */
  queryBody(): Record<string, unknown> {
    const c = this.def.Config;
    const body: Record<string, unknown> = {};
    const assetType = str(this.param('assetType'));
    const types = assetType ? [assetType] : strings(c['assetTypes']);
    if (types.length > 0) body['types'] = types;
    const parentId = str(this.param('parentId'));
    if (parentId) body['parents'] = [{ id: parentId }];
    if (c['recursive'] === true) body['recursive'] = true;
    const pattern = str(this.param('namePattern'));
    // Config.nameMatch contains (default), exact or startsWith; always case insensitive.
    const match = NAME_MATCHES[str(c['nameMatch']) ?? ''] ?? 'CONTAINS';
    if (pattern) body['names'] = [{ predicateType: 'string', match, value: pattern, caseSensitive: false }];
    // Config.orderBy name or createdOn, Config.orderDescending; without it the platform's order.
    const order = ORDER_PROPERTIES[str(c['orderBy']) ?? ''];
    if (order) body['orderBy'] = { property: order, descending: c['orderDescending'] === true };
    if (Array.isArray(c['attributes'])) body['select'] = { attributes: strings(c['attributes']) };
    const limit = positive(c['limit']);
    if (limit !== undefined) body['limit'] = Math.floor(limit);
    // A super user's query on the sign-in realm's path names the realm it is for (otherwise the platform does not
    // limit a super user's query to one realm).
    const target = this.targetRealm;
    if (target !== undefined) body['realm'] = { name: target };
    return body;
  }

  protected async call(signal: AbortSignal): Promise<Outputs> {
    const answer = await this.host.request('POST', this.api('/asset/query'), this.queryBody(), signal);
    // Superseded or stopped: the base discards the outputs; the live state must not change either.
    if (signal.aborted) return { rows: this.rowsOut, count: this.rowsOut.length };

    const assets = Array.isArray(answer.body) ? answer.body.filter(isRecord) : [];
    const only = this.only;
    const index = new Map<string, QueryAsset>();
    const lastTs = new Map<string, number>();
    let rows = assets.map((a, i) => {
      const values = attributeValues(a);
      const id = typeof a['id'] === 'string' && a['id'] !== '' ? a['id'] : undefined;
      const previous = id === undefined ? undefined : this.assets.get(id);
      const oldRow = previous ? this.allRows[previous.index] : undefined;
      const pending = id === undefined ? undefined : this.pendingPatches.get(id);
      const columns = new Set<string>();
      const row: Record<string, unknown> = {};
      for (const name of only ?? [...values.keys()]) {
        const v = values.get(name);
        let value: unknown = v?.value ?? null;
        if (id !== undefined && !QUERY_ROW_FIELDS.includes(name)) {
          columns.add(name);
          const key = tsKey(id, name);
          const ts = typeof v?.timestamp === 'number' ? v.timestamp : 0;
          const seen = this.lastTs.get(key);
          if (seen !== undefined && seen > ts) {
            // An event newer than the loaded value (it arrived while the request was running): keep it.
            if (pending?.has(name)) value = pending.get(name);
            else if (oldRow && Object.prototype.hasOwnProperty.call(oldRow, name)) value = oldRow[name];
            lastTs.set(key, seen);
          } else {
            lastTs.set(key, ts);
          }
        }
        row[name] = value;
      }
      row['id'] = a['id'] ?? null;
      row['name'] = a['name'] ?? null;
      row['type'] = a['type'] ?? null;
      row['parentId'] = a['parentId'] ?? null;
      row['createdOn'] = a['createdOn'] ?? null;
      if (id !== undefined && !index.has(id)) index.set(id, { index: i, columns });
      return row;
    });
    // The result carries every change, including events not yet published.
    this.pendingPatches.clear();
    this.publisher.cancel();
    rows = shareStructure(this.allRows, rows);
    this.allRows = rows;
    const shown = this.where.length ? this.visible(rows) : shareStructure(this.rowsOut, rows);
    this.rowsOut = shown;
    this.assets = index;
    this.lastTs = lastTs;
    this.updateSubscriptions();
    return { rows: shown, count: shown.length };
  }

  // --- live rows --------------------------------------------------------------------------------------------------

  protected override startLive(): void {
    this.updateSubscriptions();
    this.publisher.schedule();
  }

  protected override stopLive(): void {
    this.publisher.stop();
    this.host.scope.clearTimeout(this.reloadTimer);
    this.reloadTimer = undefined;
    this.unsubscribeAll();
  }

  private unsubscribeAll(): void {
    const subs = this.subs;
    this.subs = new Map();
    for (const off of subs.values()) off();
  }

  /**
   * Subscribes the assets of the current rows (with attribute columns) and leaves the others: new ones first, so
   * that the shared connection stays open. Nothing when live is off, the source is not started, live data is not
   * allowed (no socket) or the result is over `QUERY_LIVE_MAX_ASSETS` (then a warning).
   */
  private updateSubscriptions(): void {
    if (!this.followsLive || !this.started || this.destroyed) {
      this.unsubscribeAll();
      return;
    }
    const hub = this.host.socket();
    if (!hub) {
      this.unsubscribeAll();
      return;
    }
    if (this.assets.size > QUERY_LIVE_MAX_ASSETS) {
      this.unsubscribeAll();
      this.pendingPatches.clear();
      const warning = `the result has ${this.assets.size} assets; more than ${QUERY_LIVE_MAX_ASSETS} are not followed live `
        + '(the rows are loaded but not updated by events: narrow the query or refresh it)';
      if (warning !== this.liveWarning) this.host.warn(warning);
      this.liveWarning = warning;
      return;
    }
    this.liveWarning = '';
    this.publisher.watch();
    // Config.attributes names the columns; without it every attribute of the asset is a column (the server sends
    // events of new attributes too, which are ignored), and the subscription is shared with ASSET_ATTRIBUTES sources.
    const only = this.only;
    const names = only && only.length > 0 ? only : undefined;
    const previous = this.subs;
    const next = new Map<string, () => void>();
    for (const [id, a] of this.assets) {
      if (a.columns.size === 0) continue;
      const off = previous.get(id);
      if (off) {
        next.set(id, off);
        previous.delete(id);
      } else {
        next.set(id, hub.subscribe(id, this.listener, names));
      }
    }
    this.subs = next;
    for (const off of previous.values()) off();
  }

  /** A restored subscription reloads the rows once (one call for all assets, after the restores settle). */
  private reconnected(): void {
    if (this.destroyed || !this.started) return;
    const scope = this.host.scope;
    scope.clearTimeout(this.reloadTimer);
    this.reloadTimer = scope.setTimeout(() => {
      this.reloadTimer = undefined;
      if (!this.destroyed && this.started) void this.execute();
    }, LIVE_INTERVAL_MS);
  }

  /** Applies one attribute event to the pending patches (older events are dropped) and schedules a publish. */
  onEvent(event: AttributeEvent): void {
    if (this.destroyed || !this.started || !this.subs.has(event.assetId)) return;
    const a = this.assets.get(event.assetId);
    if (!a || !a.columns.has(event.attributeName)) return;
    const key = tsKey(event.assetId, event.attributeName);
    const last = this.lastTs.get(key);
    if (last !== undefined && event.timestamp < last) {
      this.droppedEvents++;
      return;
    }
    this.lastTs.set(key, event.timestamp);
    let patch = this.pendingPatches.get(event.assetId);
    if (!patch) {
      patch = new Map();
      this.pendingPatches.set(event.assetId, patch);
    }
    patch.set(event.attributeName, event.value);
    this.liveEvents++;
    this.publisher.schedule();
  }

  /**
   * Publishes the pending patches: a new `rows` array in which only the rows whose values changed are new objects
   * (the others keep their identity); nothing when no value changed. With `Config.where` a patched row is
   * checked again: it leaves `rows` when it no longer matches and comes back (in result order) when it matches
   * again; `count` follows then.
   */
  publish(): void {
    if (this.destroyed || this.pendingPatches.size === 0) return;
    let rows: Record<string, unknown>[] | undefined;
    for (const [id, patch] of this.pendingPatches) {
      const a = this.assets.get(id);
      const old = a ? this.allRows[a.index] : undefined;
      if (!a || !old) continue;
      let changed = false;
      for (const [name, value] of patch) {
        if (!sameValue(old[name], value)) {
          changed = true;
          break;
        }
      }
      if (!changed) continue;
      const row = { ...old };
      for (const [name, value] of patch) row[name] = value;
      rows ??= this.allRows.slice();
      rows[a.index] = row;
      this.rowsCreated++;
    }
    this.pendingPatches.clear();
    if (!rows) return;
    this.allRows = rows;
    const shown = this.visible(rows);
    if (shown === this.rowsOut) return;
    const countChanged = shown.length !== this.rowsOut.length;
    this.rowsOut = shown;
    this.publishes++;
    this.outputAsIs('rows', shown);
    if (countChanged) this.outputAsIs('count', shown.length);
  }

  override get liveSubscriptions(): number {
    return this.subs.size;
  }

  override subscribedAssets(): string[] {
    return [...this.subs.keys()];
  }

  override mapSizes(): Record<string, number> {
    return { ...super.mapSizes(), rows: this.allRows.length, assets: this.assets.size, lastTs: this.lastTs.size,
      pendingPatches: this.pendingPatches.size, subscriptions: this.subs.size };
  }

  protected override liveStatus(): Partial<DataSourceStatus> {
    if (!this.followsLive) return {};
    return { liveEvents: this.liveEvents, publishes: this.publishes, rowsCreated: this.rowsCreated,
      ...(this.liveWarning ? { warning: this.liveWarning } : {}) };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// ASSET_ATTRIBUTES

/**
 * Rolling buffer of the `live` output: appending is O(1) amortised (the backing array is compacted once per
 * `capacity` appends); `snapshot()` hands out a new array per publish whose rows are shared with the previous ones.
 */
export class LiveBuffer {
  private items: Record<string, unknown>[] = [];
  private start = 0;

  constructor(readonly capacity: number) {}

  get length(): number {
    return this.items.length - this.start;
  }

  push(row: Record<string, unknown>): void {
    this.items.push(row);
    if (this.items.length - this.start > this.capacity) this.start++;
    if (this.start >= Math.max(this.capacity, 64)) {
      this.items = this.items.slice(this.start);
      this.start = 0;
    }
  }

  clear(): void {
    this.items = [];
    this.start = 0;
  }

  snapshot(): Record<string, unknown>[] {
    return this.items.slice(this.start);
  }
}

interface AttributeState {
  value: unknown;
  timestamp: unknown;
  type: unknown;
  /** The row of the `rows` output for this state (shared until the attribute changes). */
  row: Record<string, unknown> | undefined;
}

const OWN_OUTPUTS = new Set(['values', 'rows', 'live', 'lastEvent']);

export class AssetAttributesSource extends DataSource {
  readonly required: readonly string[] = ['assetId'];
  /** Current state per attribute, in the order of the asset (events of new attributes append). */
  private attrs = new Map<string, AttributeState>();
  private rowIndex = new Map<string, number>();
  private readonly empty = { values: {} as Record<string, unknown>, rows: [] as Record<string, unknown>[], live: [] as Record<string, unknown>[] };
  private valuesOut: Record<string, unknown> = this.empty.values;
  private rowsOut: Record<string, unknown>[] = this.empty.rows;
  private liveOut: Record<string, unknown>[] = this.empty.live;
  private buffer = new LiveBuffer(this.bufferSize);
  /** Attributes changed by events since the last publish. */
  private readonly dirty = new Set<string>();
  private latest: AttributeEvent | undefined;
  private readonly lastTs = new Map<string, number>();
  private unsubscribe: (() => void) | undefined;
  private subscribedAsset: string | undefined;
  /** The asset whose values the outputs show (events of other assets are ignored). */
  private currentAsset: string | undefined;
  private readonly publisher = new LivePublisher(this.host, () => this.liveIntervalMs, () => this.dirty.size > 0,
    () => !this.destroyed, () => this.publish());
  liveEvents = 0;
  publishes = 0;
  rowsCreated = 0;

  override get isLive(): boolean {
    return this.def.LiveWebSocket === true;
  }

  private get filter(): string[] {
    return strings(this.def.Config['attributes']);
  }

  private get bufferSize(): number {
    return Math.min(100_000, Math.floor(positive(this.def.Config['bufferSize']) ?? 300));
  }

  /** `Config.liveIntervalMs`: default 250, at least 50, at most 60000. */
  get liveIntervalMs(): number {
    const n = positive(this.def.Config['liveIntervalMs']);
    return n === undefined ? LIVE_INTERVAL_MS : Math.min(60_000, Math.max(LIVE_INTERVAL_MIN_MS, Math.floor(n)));
  }

  protected override ownsIdentity(name: string): boolean {
    return OWN_OUTPUTS.has(name);
  }

  protected emptyOutputs(): Outputs {
    return { asset: null, values: this.empty.values, rows: this.empty.rows, live: this.empty.live, lastEvent: null };
  }

  private reset(): void {
    this.attrs = new Map();
    this.rowIndex = new Map();
    this.valuesOut = this.empty.values;
    this.rowsOut = this.empty.rows;
    this.liveOut = this.empty.live;
    if (this.buffer.capacity !== this.bufferSize) this.buffer = new LiveBuffer(this.bufferSize);
    this.buffer.clear();
    this.lastTs.clear();
    this.dirty.clear();
    this.latest = undefined;
    this.publisher.cancel();
  }

  protected override idle(): void {
    this.reset();
    this.currentAsset = undefined;
    this.unsubscribeLive();
  }

  /** A row of the `live` buffer: `timestamp` first, then the buffer columns (docs/views.md, "Data sources"). */
  private liveRow(timestamp: unknown): Record<string, unknown> {
    const row: Record<string, unknown> = { timestamp };
    const only = this.filter;
    if (only.length > 0) {
      for (const name of only) {
        const a = this.attrs.get(name);
        if (a) row[name] = a.value;
      }
    } else {
      for (const [name, a] of this.attrs) {
        if (typeof a.value === 'number' || typeof a.value === 'boolean') row[name] = a.value;
      }
    }
    this.rowsCreated++;
    return row;
  }

  private rowOf(name: string, a: AttributeState): Record<string, unknown> {
    if (!a.row) {
      a.row = { name, value: a.value, timestamp: a.timestamp, type: a.type };
      this.rowsCreated++;
    }
    return a.row;
  }

  /** `values` and `rows` from the state; the previous objects are kept when nothing in them changed. */
  private rebuildOutputs(): void {
    const values: Record<string, unknown> = {};
    const rows: Record<string, unknown>[] = [];
    const index = new Map<string, number>();
    let sameValues = true;
    let sameRows = true;
    for (const [name, a] of this.attrs) {
      values[name] = a.value;
      if (sameValues && (!Object.prototype.hasOwnProperty.call(this.valuesOut, name) || !Object.is(this.valuesOut[name], a.value))) sameValues = false;
      const row = this.rowOf(name, a);
      if (sameRows && this.rowsOut[rows.length] !== row) sameRows = false;
      index.set(name, rows.length);
      rows.push(row);
    }
    if (!sameValues || Object.keys(this.valuesOut).length !== this.attrs.size) this.valuesOut = values;
    if (!sameRows || this.rowsOut.length !== rows.length) this.rowsOut = rows;
    this.rowIndex = index;
  }

  protected async call(signal: AbortSignal): Promise<Outputs> {
    const assetId = str(this.param('assetId')) as string;
    if (assetId !== this.currentAsset) {
      this.reset();
      this.currentAsset = assetId;
    }
    // Subscribe before the request, so that no event between the answer and the subscription is lost.
    this.ensureSubscription();
    const answer = await this.host.request('GET', this.api(`/asset/${enc(assetId)}`), undefined, signal);
    const asset = isRecord(answer.body) ? answer.body : {};
    const target = this.targetRealm;
    if (target !== undefined && typeof asset['realm'] === 'string' && asset['realm'] !== target) {
      // On the sign-in realm's path a super user can read any realm's asset; a view shows only its own realm's.
      throw new Error(`Asset ${assetId} is not an asset of realm ${target}.`);
    }
    const filter = this.filter;
    const next = new Map<string, AttributeState>();
    let newest = 0;
    for (const [name, a] of attributeValues(asset)) {
      if (filter.length > 0 && !filter.includes(name)) continue;
      const ts = typeof a.timestamp === 'number' ? a.timestamp : 0;
      const seen = this.lastTs.get(name);
      const prev = this.attrs.get(name);
      // An event that arrived while the request was running is newer than the loaded value: keep it.
      if (seen !== undefined && seen > ts && prev) {
        next.set(name, prev);
        continue;
      }
      this.lastTs.set(name, ts);
      newest = Math.max(newest, ts);
      if (prev && Object.is(prev.timestamp, a.timestamp) && Object.is(prev.type, a.type) && sameValue(prev.value, a.value)) {
        next.set(name, prev);
      } else {
        next.set(name, { value: a.value, timestamp: a.timestamp, type: a.type, row: undefined });
      }
    }
    this.attrs = next;
    // The outputs below carry every change, including those of events not yet published.
    this.dirty.clear();
    this.rebuildOutputs();
    if (this.buffer.length === 0) {
      this.buffer.push(this.liveRow(newest || this.host.now()));
      this.liveOut = this.buffer.snapshot();
    }
    return {
      asset: { id: asset['id'] ?? assetId, name: asset['name'] ?? null, type: asset['type'] ?? null },
      values: this.valuesOut,
      rows: this.rowsOut,
      live: this.liveOut,
    };
  }

  protected override startLive(): void {
    if (this.isLive) this.publisher.watch();
    this.ensureSubscription();
  }

  protected override stopLive(): void {
    this.publisher.stop();
    this.unsubscribeLive();
  }

  protected override parameterChanged(name: string, old: unknown, value: unknown): void {
    if (name !== 'assetId' || !this.isLive || sameValue(old, value)) return;
    // Switch: clear the live buffer, reload and subscribe to the new asset; `ensureSubscription` subscribes the new
    // asset first and then leaves the old one (the shared connection stays open).
    this.reset();
    this.currentAsset = undefined;
    this.outputAsIs('live', this.liveOut);
    void this.execute();
  }

  private unsubscribeLive(): void {
    const off = this.unsubscribe;
    this.unsubscribe = undefined;
    this.subscribedAsset = undefined;
    off?.();
  }

  private ensureSubscription(): void {
    if (!this.isLive || !this.started || this.destroyed) return;
    const assetId = str(this.param('assetId'));
    if (!assetId) {
      this.unsubscribeLive();
      return;
    }
    if (assetId === this.subscribedAsset) return;
    const hub = this.host.socket();
    if (!hub) return;
    const previous = this.unsubscribe;
    this.subscribedAsset = assetId;
    const filter = this.filter;
    this.unsubscribe = hub.subscribe(assetId, {
      onEvent: (event) => this.onEvent(event),
      onReconnect: () => { void this.execute(); },
    }, filter.length > 0 ? filter : undefined);
    previous?.();
  }

  override get liveSubscriptions(): number {
    return this.unsubscribe ? 1 : 0;
  }

  override subscribedAssets(): string[] {
    return this.unsubscribe && this.subscribedAsset !== undefined ? [this.subscribedAsset] : [];
  }

  override mapSizes(): Record<string, number> {
    return { ...super.mapSizes(), attributes: this.attrs.size, rowIndex: this.rowIndex.size, lastTs: this.lastTs.size,
      dirty: this.dirty.size, rows: this.rowsOut.length, live: this.buffer.length };
  }

  protected override liveStatus(): Partial<DataSourceStatus> {
    return this.isLive ? { liveEvents: this.liveEvents, publishes: this.publishes, rowsCreated: this.rowsCreated } : {};
  }

  /**
   * Applies one attribute event to the state (other attributes stay; older events are dropped) and schedules a
   * publish: at most one per animation frame and per `liveIntervalMs`, none while the tab is hidden.
   */
  onEvent(event: AttributeEvent): void {
    if (this.destroyed || event.assetId !== this.subscribedAsset) return;
    const filter = this.filter;
    if (filter.length > 0 && !filter.includes(event.attributeName)) return;
    const last = this.lastTs.get(event.attributeName);
    if (last !== undefined && event.timestamp < last) {
      this.droppedEvents++;
      return;
    }
    this.lastTs.set(event.attributeName, event.timestamp);
    const prev = this.attrs.get(event.attributeName);
    this.attrs.set(event.attributeName, { value: event.value, timestamp: event.timestamp, type: prev ? prev.type : null, row: undefined });
    this.dirty.add(event.attributeName);
    this.latest = event;
    this.liveEvents++;
    this.publisher.schedule();
  }

  /**
   * Publishes the changes since the last publish: new `values` (only when a value changed) and `rows` objects with
   * the rows of untouched attributes shared, one row appended to `live` (the snapshot at this moment), `lastEvent`.
   */
  publish(): void {
    if (this.destroyed || this.dirty.size === 0) return;
    let values = this.valuesOut;
    const rows = this.rowsOut.slice();
    for (const name of this.dirty) {
      const a = this.attrs.get(name);
      if (!a) continue;
      if (!Object.prototype.hasOwnProperty.call(values, name) || !Object.is(values[name], a.value)) {
        if (values === this.valuesOut) values = { ...values };
        values[name] = a.value;
      }
      const row = this.rowOf(name, a);
      const i = this.rowIndex.get(name);
      if (i === undefined) {
        this.rowIndex.set(name, rows.length);
        rows.push(row);
      } else {
        rows[i] = row;
      }
    }
    this.dirty.clear();
    this.valuesOut = values;
    this.rowsOut = rows;
    const e = this.latest;
    this.buffer.push(this.liveRow(e ? e.timestamp : this.host.now()));
    this.liveOut = this.buffer.snapshot();
    this.publishes++;
    this.outputAsIs('values', this.valuesOut);
    this.outputAsIs('rows', this.rowsOut);
    this.outputAsIs('live', this.liveOut);
    if (e) this.outputAsIs('lastEvent', { assetId: e.assetId, attributeName: e.attributeName, value: e.value, timestamp: e.timestamp });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// ASSET_DATAPOINTS

function toMs(value: unknown): number | undefined {
  if (isMissing(value)) return undefined;
  const r = convert(value, 'ANY', 'DATETIME');
  return r.ok && typeof r.value === 'number' ? r.value : undefined;
}

export class AssetDatapointsSource extends DataSource {
  readonly required: readonly string[] = ['assetId', 'attributeName'];

  protected emptyOutputs(): Outputs {
    return { rows: [], count: 0 };
  }

  /** The request body (docs/views.md): `lttb` with `maxPoints`, else `all`. */
  requestBody(): Record<string, unknown> {
    const now = this.host.now();
    const minutes = positive(this.def.Config['lastMinutes']) ?? 60;
    const to = toMs(this.param('to')) ?? now;
    const from = toMs(this.param('from')) ?? to - minutes * 60_000;
    const maxPoints = positive(this.param('maxPoints'));
    return maxPoints !== undefined
      ? { type: 'lttb', fromTimestamp: from, toTimestamp: to, amountOfPoints: Math.floor(maxPoints) }
      : { type: 'all', fromTimestamp: from, toTimestamp: to };
  }

  protected async call(signal: AbortSignal): Promise<Outputs> {
    const assetId = str(this.param('assetId')) as string;
    const attribute = str(this.param('attributeName')) as string;
    const answer = await this.host.request('POST', this.api(`/asset/datapoint/${enc(assetId)}/${enc(attribute)}`),
      this.requestBody(), signal);
    const points = Array.isArray(answer.body) ? answer.body.filter(isRecord) : [];
    const rows = points
      .map((p) => ({ timestamp: typeof p['x'] === 'number' ? p['x'] : Number(p['x']), value: p['y'] ?? null }))
      .filter((r) => Number.isFinite(r.timestamp))
      .sort((a, b) => a.timestamp - b.timestamp);
    return { rows, count: rows.length };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// ATTRIBUTE_WRITE

export class AttributeWriteSource extends DataSource {
  readonly required: readonly string[] = ['assetId', 'attributeName', 'value'];

  protected override get autoExecutes(): boolean {
    return false;
  }

  protected override missingParameters(): string[] {
    // null is a value that can be written; only an absent value (or an empty text) is missing.
    return this.required.filter((n) => (n === 'value' ? this.param(n) === undefined || this.param(n) === '' : isMissing(this.param(n))));
  }

  protected emptyOutputs(): Outputs {
    return { result: null, writtenAt: null };
  }

  protected async call(signal: AbortSignal): Promise<Outputs> {
    const assetId = str(this.param('assetId')) as string;
    const attribute = str(this.param('attributeName')) as string;
    const value = this.param('value');
    const answer = await this.host.request('PUT', this.api(`/asset/${enc(assetId)}/attribute/${enc(attribute)}`),
      value === undefined ? null : value, signal);
    const result = answer.body === undefined ? null : answer.body;
    if (isRecord(result) && typeof result['failure'] === 'string' && result['failure'] !== '') {
      throw new Error(`The platform refused the write: ${result['failure']}`);
    }
    return { result, writtenAt: this.host.now() };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// CUSTOM_REST

const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9_]{0,62})\}/g;

export class CustomRestSource extends DataSource {
  get required(): readonly string[] {
    const path = typeof this.def.Config['path'] === 'string' ? this.def.Config['path'] : '';
    return [...path.matchAll(PLACEHOLDER)].map((m) => m[1] as string);
  }

  protected emptyOutputs(): Outputs {
    return { result: null, rows: [], status: 0 };
  }

  private get method(): string {
    const m = typeof this.def.Config['method'] === 'string' ? this.def.Config['method'].toUpperCase() : 'GET';
    return ['GET', 'POST', 'PUT', 'DELETE'].includes(m) ? m : 'GET';
  }

  /** Names of every known parameter: bound ones and the document's `Parameters`. */
  private parameterNames(): string[] {
    return [...new Set([...this.bound.keys(), ...Object.keys(this.def.Parameters ?? {})])];
  }

  /** The request: path with placeholders filled, query, body (docs/views.md, "Data sources"). */
  buildRequest(): { method: string; url: string; body: unknown } {
    const c = this.def.Config;
    const template = typeof c['path'] === 'string' ? c['path'] : '';
    const target = this.targetRealm;
    if (target !== undefined) {
      // The path names the view's realm, whose API refuses the sign-in of another realm (401), and an arbitrary
      // endpoint has no general way to name a target realm. Refused here rather than sent to another realm's path.
      throw new Error(`A CUSTOM_REST data source cannot run while you work on realm ${target} with the sign-in of realm `
        + `${this.host.signInRealm ?? ''}: its path /api/${target}/... accepts only a sign-in of realm ${target}. `
        + `Open the view signed in to realm ${target} to run it.`);
    }
    const prefix = `/api/${this.host.realm}/`;
    if (!template.startsWith(prefix) || template.includes('..') || template.includes('//') || template.includes('\\')
      || /\s/.test(template)) {
      throw new Error(`The path must start with ${prefix} and stay inside it`);
    }
    const placeholders = new Set(this.required);
    const path = template.replace(PLACEHOLDER, (_m, name: string) => enc(String(this.param(name))));
    const query: Record<string, unknown> = isRecord(c['query']) ? { ...c['query'] } : {};
    const hasBody = this.method === 'POST' || this.method === 'PUT';
    let body: unknown = hasBody ? (c['body'] === undefined ? undefined : c['body']) : undefined;
    for (const name of this.parameterNames()) {
      if (placeholders.has(name)) continue;
      const value = this.param(name);
      if (Object.prototype.hasOwnProperty.call(query, name)) query[name] = value;
      else if (hasBody) body = { ...(isRecord(body) ? body : {}), [name]: value };
    }
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null) continue;
      q.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
    const qs = q.toString();
    return { method: this.method, url: qs ? `${path}?${qs}` : path, body };
  }

  protected async call(signal: AbortSignal): Promise<Outputs> {
    const r = this.buildRequest();
    const answer = await this.host.request(r.method, r.url, r.body, signal);
    const result = answer.body === undefined ? null : answer.body;
    const isRows = (v: unknown): v is Record<string, unknown>[] => Array.isArray(v) && v.every(isRecord);
    let rows: Record<string, unknown>[] = [];
    if (isRows(result)) rows = result;
    else if (isRecord(result) && isRows(result['rows'])) rows = result['rows'];
    else if (isRecord(result) && isRows(result['items'])) rows = result['items'];
    return { result, rows, status: answer.status };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// NAVIGATE (docs/navigation.md, "The `NAVIGATE` data source")

/**
 * An action, not a request: `Execute` navigates the view host. `Config` is `{view, replace, target: "slot", params}`,
 * `{url, newTab}` (the URL rule of menu hyperlinks) or `{back: true}`. The target view's parameters are inputs: a
 * bound value, else the document's `Parameters`, else the literal in `Config.params`; absent ones take the target's
 * defaults there. Outputs `navigatedAt` and `error`; event `Failed`. Never executed by `AutoLoad` or a timer.
 */
export class NavigateSource extends DataSource {
  readonly required: readonly string[] = [];

  protected override get autoExecutes(): boolean {
    return false;
  }

  protected emptyOutputs(): Outputs {
    return { navigatedAt: null };
  }

  /** Only the outputs of the type: `error` and `navigatedAt`. */
  override init(): void {
    this.output('error', '');
    this.output('navigatedAt', null);
  }

  override param(name: string): unknown {
    if (this.bound.has(name)) return this.bound.get(name);
    const p = this.def.Parameters ?? {};
    if (p[name] !== undefined) return p[name];
    const literal = this.def.Config['params'];
    return isRecord(literal) ? literal[name] : undefined;
  }

  /** The target parameters with a value: bound ones, the document's `Parameters`, the `Config.params` literals. */
  targetParameters(): Record<string, unknown> {
    const literal = isRecord(this.def.Config['params']) ? Object.keys(this.def.Config['params']) : [];
    const names = new Set([...literal, ...Object.keys(this.def.Parameters ?? {}), ...this.bound.keys()]);
    const out: Record<string, unknown> = {};
    for (const name of names) {
      if (isReservedKey(name)) continue;
      const v = this.param(name);
      if (!isMissing(v)) out[name] = v;
    }
    return out;
  }

  protected call(): Promise<Outputs> {
    return Promise.resolve({});
  }

  override async execute(): Promise<void> {
    if (this.destroyed) return;
    this.executions++;
    const c = this.def.Config;
    const nav = this.host.navigation;
    try {
      if (!nav) throw new Error('Navigation is not available here (the view does not run in a view host)');
      if (c['back'] === true) {
        nav.back();
      } else if (typeof c['url'] === 'string' && c['url'] !== '') {
        if (!isAllowedUrl(c['url'])) throw new Error('The URL is refused: only http, https, mailto, or a path starting with / or #');
        nav.open(c['url'], c['newTab'] === true ? '_blank' : '_self');
      } else if (typeof c['view'] === 'string' && c['view'] !== '') {
        const done = await nav.navigate(c['view'], this.targetParameters(), { replace: c['replace'] === true, target: 'slot' });
        // Cancelled by a newer navigation or held: neither done nor failed.
        if (!done || this.destroyed) return;
      } else {
        throw new Error('NAVIGATE needs Config.view, Config.url or Config.back');
      }
      if (this.destroyed) return;
      this.lastError = '';
      this.output('error', '');
      this.output('navigatedAt', this.host.now());
    } catch (e) {
      if (this.destroyed || isAbortError(e)) return;
      const message = describeError(e);
      this.lastError = message;
      this.output('error', message);
      this.host.emit('Failed', { source: this.key, error: message });
    }
  }
}

export function createDataSource(key: string, def: DataSourceDefinition, host: DataSourceHost): DataSource {
  switch (def.SourceType) {
    case 'ASSET_QUERY': return new AssetQuerySource(key, def, host);
    case 'ASSET_ATTRIBUTES': return new AssetAttributesSource(key, def, host);
    case 'ASSET_DATAPOINTS': return new AssetDatapointsSource(key, def, host);
    case 'ATTRIBUTE_WRITE': return new AttributeWriteSource(key, def, host);
    case 'CUSTOM_REST': return new CustomRestSource(key, def, host);
    case 'NAVIGATE': return new NavigateSource(key, def, host);
  }
}

/** Outputs, parameters and services per type (for the builder and the validator). */
export const DATA_SOURCE_TYPES: Readonly<Record<SourceType, { outputs: readonly string[]; parameters: readonly string[] | 'any'; events: readonly string[]; services: readonly string[] }>> = {
  ASSET_QUERY: { outputs: ['rows', 'count', 'loading', 'error', 'loadedAt'], parameters: ['parentId', 'assetType', 'namePattern'], events: ['Loaded', 'Failed'], services: ['Execute'] },
  ASSET_ATTRIBUTES: { outputs: ['asset', 'values', 'rows', 'live', 'lastEvent', 'loading', 'error', 'loadedAt'], parameters: ['assetId'], events: ['Loaded', 'Failed'], services: ['Execute'] },
  ASSET_DATAPOINTS: { outputs: ['rows', 'count', 'loading', 'error', 'loadedAt'], parameters: ['assetId', 'attributeName', 'from', 'to'], events: ['Loaded', 'Failed'], services: ['Execute'] },
  ATTRIBUTE_WRITE: { outputs: ['result', 'writtenAt', 'loading', 'error', 'loadedAt'], parameters: ['assetId', 'attributeName', 'value'], events: ['Loaded', 'Failed'], services: ['Execute'] },
  CUSTOM_REST: { outputs: ['result', 'rows', 'status', 'loading', 'error', 'loadedAt'], parameters: 'any', events: ['Loaded', 'Failed'], services: ['Execute'] },
  NAVIGATE: { outputs: ['navigatedAt', 'error'], parameters: 'any', events: ['Failed'], services: ['Execute'] },
};
