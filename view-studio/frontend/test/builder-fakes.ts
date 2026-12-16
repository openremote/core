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
 * Fakes for the builder and views page component tests: an in-memory views API with revisions (like the server),
 * a runtime backend over the shipped built-in widget modules (echarts-chart as a stub with the real manifest), and a
 * fake layout for the canvas (happy-dom has none).
 */
import { ApiError, type ErrorDetail, type ViewsApi } from '../src/core/api.js';
import type { Session } from '../src/core/session.js';
import { DEFAULT_LIMITS, type NewView, type ViewChange, type ViewDetail, type WidgetSummary } from '../src/core/types.js';
import type { LoaderEnvironment } from '../src/core/loader.js';
import { runtimeBackendFor, type RuntimeBackend } from '../src/runtime/backend.js';
import type { Rect } from '../src/builder/geometry.js';
import type { SocketFactory } from '../src/runtime/event-socket.js';
import { FakeServer } from './runtime-fakes.js';

const ROOT = '../../backend/src/main/resources/builtin/';
const codes = import.meta.glob<string>('../../backend/src/main/resources/builtin/*/widget.js', { query: '?raw', import: 'default', eager: true });
const manifests = import.meta.glob<string>('../../backend/src/main/resources/builtin/*/manifest.json', { query: '?raw', import: 'default', eager: true });
const modules = import.meta.glob([
  '../../backend/src/main/resources/builtin/flex-container/widget.js',
  '../../backend/src/main/resources/builtin/grid-container/widget.js',
  '../../backend/src/main/resources/builtin/absolute-container/widget.js',
  '../../backend/src/main/resources/builtin/value-display/widget.js',
  '../../backend/src/main/resources/builtin/button/widget.js',
  '../../backend/src/main/resources/builtin/text-input/widget.js',
  '../../backend/src/main/resources/builtin/data-table/widget.js',
  '../../backend/src/main/resources/builtin/view-slot/widget.js',
  '../../backend/src/main/resources/builtin/menu-nav/widget.js',
  '../../backend/src/main/resources/builtin/locale-select/widget.js',
  '../../backend/src/main/resources/builtin/theme-select/widget.js',
], { eager: true });

export const NAMES = ['flex-container', 'grid-container', 'absolute-container', 'value-display', 'button', 'text-input', 'data-table', 'echarts-chart'];
/** Built-ins of the view host (docs/navigation.md, "`view-slot`" and "From widget code"): served by `makeBackend`, not listed in the builder's palette. */
export const HOST_NAMES = ['view-slot', 'menu-nav'];
/** Built-ins of docs/widgets.md, "Built-in widgets" (served by `makeBackend`). */
export const PRESENTATION_NAMES = ['locale-select', 'theme-select'];
const CHART_CODE = '// chart stub for the builder test\nexport default class ChartStub {}\n';
export const chartLog: Array<{ changed: string[]; all: Record<string, unknown> }> = [];
const chartModule = {
  default: class ChartStub {
    mount(root: ShadowRoot): void { root.append(root.ownerDocument.createElement('canvas')); }
    update(changed: string[], all: Record<string, unknown>): void { chartLog.push({ changed, all }); }
  },
};

export interface WidgetRow { id: string; name: string; code: string; manifest: unknown; module: unknown }

export function widgetRows(names: readonly string[] = NAMES): WidgetRow[] {
  return names.map((name, i) => {
    const manifest = JSON.parse(manifests[`${ROOT}${name}/manifest.json`] ?? 'null') as unknown;
    if (name === 'echarts-chart') return { id: `w-${i}`, name, code: CHART_CODE, manifest, module: chartModule };
    return { id: `w-${i}`, name, code: codes[`${ROOT}${name}/widget.js`] ?? '', manifest, module: modules[`${ROOT}${name}/widget.js`] };
  });
}

function loaderEnv(rows: WidgetRow[]): LoaderEnvironment {
  const blobs = new Map<string, string>();
  let n = 0;
  return {
    createObjectUrl: (text) => { const url = `blob:test/${++n}`; blobs.set(url, text); return url; },
    revokeObjectUrl: (url) => { blobs.delete(url); },
    importModule: (url) => {
      const text = blobs.get(url);
      const row = rows.find((r) => r.code === text);
      return row ? Promise.resolve(row.module) : Promise.reject(new Error('unknown module'));
    },
    runClassicScript: () => Promise.resolve(),
    createStyleSheet: () => undefined,
  };
}

export const ASSETS = [
  { id: 'a1', name: 'Press', type: 'ThingAsset', createdOn: 1, attributes: { temperature: { value: 20, timestamp: 100 } } },
  { id: 'a2', name: 'Lathe', type: 'ThingAsset', createdOn: 2, attributes: { temperature: { value: 30, timestamp: 100 } } },
];

export function makeSession(writeViews = true): Session {
  return {
    realm: 'master', apiBase: 'https://or.example/api/master/view-studio', managerApiBase: 'https://or.example/api/master',
    getToken: async () => 'tok', username: 'alice', roles: [], locale: 'en', logout: () => undefined,
    can: { read: true, writeViews, writeWidgets: false }, limits: DEFAULT_LIMITS,
  } as unknown as Session;
}

/**
 * The platform side (asset calls) and the widget modules, through the real runtime backend. `extraRows` adds widget
 * types (test widgets), `createSocket` gives the backend its own event connection over a fake socket.
 */
export function makeBackend(session: Session, options: { extraRows?: WidgetRow[]; createSocket?: SocketFactory } = {}): { backend: RuntimeBackend; server: FakeServer } {
  const rows = [...widgetRows([...NAMES, ...HOST_NAMES, ...PRESENTATION_NAMES]), ...(options.extraRows ?? [])];
  const server = new FakeServer()
    .on('GET', /\/view-studio\/widgets$/, { body: rows.map((r) => ({ id: r.id, name: r.name, version: 1, status: 'PUBLISHED' })) })
    .on('GET', /\/view-studio\/widgets\/([\w-]+)$/, (_req, m) => {
      const r = rows.find((x) => x.id === m[1]);
      return r ? { body: { id: r.id, name: r.name, version: 1, published: { code: r.code, css: '', manifest: r.manifest } } } : { status: 404, body: {} };
    })
    .on('GET', /\/view-studio\/importmap\.json$/, { body: { imports: {}, styles: {}, scripts: {} } })
    .on('POST', /\/api\/master\/asset\/query$/, { body: ASSETS })
    .on('GET', /\/api\/master\/asset\/(a\d)$/, (_req, m) => ({ body: ASSETS.find((a) => a.id === m[1]) ?? {} }))
    .on('PUT', /\/api\/master\/asset\/a\d\/attribute\/setpoint$/, { status: 204 });
  return { backend: runtimeBackendFor(session, { fetch: server.fetch, loaderEnvironment: loaderEnv(rows),
    ...(options.createSocket ? { createSocket: options.createSocket } : {}) }), server };
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const EMPTY = { schemaVersion: 1, UI: { Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' }, Widgets: [] }, Data: {}, DataBindings: [], Events: [] };

/** The views REST API in memory: revisions, 409 on stale writes, publish checks and delete conflicts on demand. */
export class FakeViews {
  readonly views = new Map<string, ViewDetail>();
  readonly calls: string[] = [];
  /** The next publish fails with these details (400). */
  publishProblems: ErrorDetail[] | undefined;
  /** Delete answers 409 with these details. */
  deleteConflict: ErrorDetail[] | undefined;
  /** The next deletes answer 409 `IN_USE` with these users (delete protection) unless forced. */
  deleteInUse: Array<{ kind: string; id?: string; name: string; displayName?: string }> | undefined;
  private n = 0;
  private readonly rows = widgetRows();

  add(name: string, displayName: string, content: unknown = EMPTY, status: 'DRAFT' | 'PUBLISHED' = 'DRAFT'): ViewDetail {
    const id = `00000000-0000-4000-8000-${String(++this.n).padStart(12, '0')}`;
    const now = '2026-12-15T10:00:00Z';
    const v: ViewDetail = { id, realm: 'master', name, displayName, viewType: 'PAGE', version: status === 'PUBLISHED' ? 1 : 0, status,
      revision: 1, hasPreview: false, createdAt: now, updatedAt: now, updatedBy: 'alice', parameters: {}, content: clone(content) };
    this.views.set(id, v);
    return clone(v);
  }

  private get(id: string): ViewDetail {
    const v = this.views.get(id);
    if (!v) throw new ApiError(404, 'NOT_FOUND', 'The object was not found.');
    return v;
  }

  readonly api: ViewsApi = {
    listViews: async (filter: { q?: string } = {}) => {
      this.calls.push('list');
      return [...this.views.values()].filter((v) => !filter.q || v.name.includes(filter.q) || v.displayName.includes(filter.q))
        .map(({ content: _c, parameters: _p, ...s }) => clone(s));
    },
    getView: async (id: string) => { this.calls.push(`get ${id}`); return clone(this.get(id)); },
    createView: async (body: NewView) => {
      this.calls.push(`create ${body.name}`);
      if ([...this.views.values()].some((v) => v.name === body.name)) throw new ApiError(409, 'CONFLICT', 'duplicate', [{ path: 'name', message: 'exists' }]);
      const v = this.add(body.name, body.displayName, body.content ?? EMPTY);
      if (body.viewType) this.get(v.id).viewType = body.viewType;
      return clone(this.get(v.id));
    },
    updateView: async (id: string, body: ViewChange) => {
      this.calls.push(`update ${id}`);
      const v = this.get(id);
      if (body.revision !== v.revision) throw new ApiError(409, 'CONFLICT', 'stale', [{ path: 'revision', message: `is ${v.revision}` }]);
      if (body.content !== undefined) v.content = clone(body.content);
      if (body.parameters !== undefined) v.parameters = clone(body.parameters);
      v.revision++;
      return clone(v);
    },
    publishView: async (id: string, revision: number) => {
      this.calls.push(`publish ${id}`);
      const v = this.get(id);
      if (revision !== v.revision) throw new ApiError(409, 'CONFLICT', 'stale', [{ path: 'revision', message: `is ${v.revision}` }]);
      if (this.publishProblems) {
        const details = this.publishProblems;
        this.publishProblems = undefined;
        throw new ApiError(400, 'VALIDATION_FAILED', 'The view cannot be published.', details);
      }
      v.version++;
      v.status = 'PUBLISHED';
      v.revision++;
      return clone(v);
    },
    cloneView: async (id: string, name: string, displayName?: string) => {
      this.calls.push(`clone ${id} ${name}`);
      const v = this.get(id);
      if ([...this.views.values()].some((x) => x.name === name)) throw new ApiError(409, 'CONFLICT', 'duplicate', [{ path: 'name', message: 'exists' }]);
      const c = this.add(name, displayName ?? v.displayName, v.content);
      this.get(c.id).parameters = clone(v.parameters);
      return clone(this.get(c.id));
    },
    deleteView: async (id: string, force = false) => {
      this.calls.push(`delete ${id}${force ? ' force' : ''}`);
      this.get(id);
      if (this.deleteConflict) throw new ApiError(409, 'CONFLICT', 'in use', this.deleteConflict);
      if (this.deleteInUse && !force) {
        throw new ApiError(409, 'IN_USE', 'View is used', this.deleteInUse.map((u) => ({ path: u.name, message: 'uses it' })),
          { error: 'IN_USE', usedBy: this.deleteInUse, count: this.deleteInUse.length });
      }
      this.views.delete(id);
    },
    listWidgets: async () => this.rows.map((r) => ({ id: r.id, name: r.name, displayName: (r.manifest as { displayName: string }).displayName,
      category: (r.manifest as { category: string }).category, version: 1, status: 'PUBLISHED' } as unknown as WidgetSummary)),
    getWidget: async (id: string) => {
      const r = this.rows.find((x) => x.id === id);
      if (!r) throw new ApiError(404, 'NOT_FOUND', 'not found');
      return { id: r.id, name: r.name, version: 1, status: 'PUBLISHED', published: { code: r.code, css: '', manifest: r.manifest } } as never;
    },
  } as unknown as ViewsApi;
}

export const rect = (left: number, top: number, width: number, height: number): Rect => ({ left, top, width, height });

export const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Waits until `check` holds (polling), failing after `ms`. */
export async function until(check: () => boolean, ms = 3000, what = 'condition'): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await tick(5);
  }
}

function pointer(type: string, x: number, y: number): PointerEvent {
  return new PointerEvent(type, { clientX: x, clientY: y, button: 0, pointerId: 1, bubbles: true, composed: true, cancelable: true });
}

/** A pointer drag: down on `el`, moves past the threshold to `to`, up. */
export function drag(el: Element, from: { x: number; y: number }, to: { x: number; y: number }): void {
  el.dispatchEvent(pointer('pointerdown', from.x, from.y));
  window.dispatchEvent(pointer('pointermove', from.x + 2, from.y + 1));
  window.dispatchEvent(pointer('pointermove', (from.x + to.x) / 2, (from.y + to.y) / 2));
  window.dispatchEvent(pointer('pointermove', to.x, to.y));
  window.dispatchEvent(pointer('pointerup', to.x, to.y));
}

export function pointerDown(el: Element, x: number, y: number, init: PointerEventInit = {}): void {
  el.dispatchEvent(new PointerEvent('pointerdown', { clientX: x, clientY: y, button: 0, pointerId: 1, bubbles: true, composed: true, ...init }));
}

export function pointerUp(x: number, y: number): void {
  window.dispatchEvent(pointer('pointerup', x, y));
}
