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
 * Micro benchmark of the live data path (no browser, no server): one view with an ASSET_QUERY table, a selected asset
 * of 22 attributes subscribed live, a value-display, a data-table of the attribute rows and the real echarts-chart
 * widget (over a recording echarts stub) bound to the `live` buffer. 60 simulated seconds at 30 attribute events per
 * second, each in its own TRIGGERED frame. The numbers are printed; the budgets below are asserted.
 *
 * Measured from outside the runtime, so the same test can be run against an older runtime:
 * - store flushes (diagnostics), setProps calls per widget (spy), widget update calls, chart setOption calls and the
 *   number of chart points handed to echarts;
 * - allocation proxy: row objects reaching a widget that no widget had seen before, and their cells (keys);
 * - DOM elements created (document.createElement);
 * - synchronous wall time of the simulated minute (fake timers, so this is CPU time of the runtime plus the timer
 *   machinery).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoaderEnvironment } from '../src/core/loader.js';
import { WidgetHost } from '../src/core/widget-host.js';
import { runtimeBackendFor } from '../src/runtime/backend.js';
import { ViewInstance } from '../src/runtime/view-instance.js';
import { FakeServer, FakeSocket, chartModuleOver, echartsStub, nodeProcess, type StubChart } from './runtime-fakes.js';

const ROOT = '../../backend/src/main/resources/builtin/';
const codes = import.meta.glob<string>('../../backend/src/main/resources/builtin/*/widget.js', { query: '?raw', import: 'default', eager: true });
const css = import.meta.glob<string>('../../backend/src/main/resources/builtin/*/widget.css', { query: '?raw', import: 'default', eager: true });
const manifests = import.meta.glob<string>('../../backend/src/main/resources/builtin/*/manifest.json', { query: '?raw', import: 'default', eager: true });
const modules = import.meta.glob([
  '../../backend/src/main/resources/builtin/flex-container/widget.js',
  '../../backend/src/main/resources/builtin/value-display/widget.js',
  '../../backend/src/main/resources/builtin/data-table/widget.js',
], { eager: true });

const BASELINE = nodeProcess.env['VS_BENCH_BASELINE'] === '1';
const realNow = performance.now.bind(performance);

// The real echarts-chart module over a recording echarts stub.
const stub = echartsStub();
const charts = stub.charts;
const CHART_CODE = '// echarts-chart over the stub (benchmark)\nexport default class Chart {}\n';
const chartModule = chartModuleOver(stub.module);

const NAMES = ['flex-container', 'value-display', 'data-table', 'echarts-chart'];

interface WidgetRow { id: string; name: string; code: string; css: string; manifest: unknown; module: unknown }

function widgetRows(): WidgetRow[] {
  return NAMES.map((name, i) => {
    const manifest = JSON.parse(manifests[`${ROOT}${name}/manifest.json`] ?? 'null') as unknown;
    if (name === 'echarts-chart') return { id: `w-${i}`, name, code: CHART_CODE, css: '', manifest, module: chartModule };
    return { id: `w-${i}`, name, code: codes[`${ROOT}${name}/widget.js`] ?? '', css: css[`${ROOT}${name}/widget.css`] ?? '', manifest,
      module: modules[`${ROOT}${name}/widget.js`] };
  });
}

function loaderEnv(rows: WidgetRow[]): LoaderEnvironment {
  const blobs = new Map<string, string>();
  let n = 0;
  return {
    createObjectUrl: (text) => { const url = `blob:bench/${++n}`; blobs.set(url, text); return url; },
    revokeObjectUrl: (url) => { blobs.delete(url); },
    importModule: (url) => {
      const row = rows.find((r) => r.code === blobs.get(url));
      return row ? Promise.resolve(row.module) : Promise.reject(new Error('unknown module'));
    },
    runClassicScript: () => Promise.resolve(),
    createStyleSheet: () => undefined,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The asset: 22 attributes (18 numbers, 2 booleans, a text and a JSON value); 8 of them change.

const ATTRIBUTES: Record<string, { type: string; value: unknown }> = {};
for (let i = 0; i < 18; i++) ATTRIBUTES[`n${i}`] = { type: 'number', value: i };
ATTRIBUTES['running'] = { type: 'boolean', value: true };
ATTRIBUTES['alarm'] = { type: 'boolean', value: false };
ATTRIBUTES['notes'] = { type: 'text', value: 'line 3, shift B' };
ATTRIBUTES['location'] = { type: 'GEO_JSONPoint', value: { type: 'Point', coordinates: [5.46, 51.44] } };
const CHANGING = ['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'running', 'alarm'];

function asset(id: string, ts: number): Record<string, unknown> {
  const attributes: Record<string, unknown> = {};
  for (const [name, a] of Object.entries(ATTRIBUTES)) attributes[name] = { name, type: a.type, value: a.value, timestamp: ts };
  return { id, name: `Machine ${id}`, type: 'ThingAsset', createdOn: 1, attributes };
}

const VIEW_ID = '0b6f4d3e-6a52-4c1e-9d7b-2c1b0a9e8f70';
const SESSION = {
  realm: 'master', apiBase: 'https://or.example/api/master/view-studio', getToken: () => Promise.resolve('tok'),
  username: 'alice', roles: ['read:insights'], locale: 'en',
};

function node(id: string, type: string, props: Record<string, unknown> = {}): unknown {
  return { Properties: { Id: id, Type: type, Area: 'UI', ...props }, Widgets: [] };
}

function content(): unknown {
  return {
    schemaVersion: 1,
    UI: { Properties: { Id: 'root', Type: 'flex-container', Area: 'View', Direction: 'column' }, Widgets: [
      node('machines', 'data-table', { RowKey: 'id' }),
      node('temp', 'value-display', { Label: 'n0' }),
      node('chart', 'echarts-chart', { XField: 'timestamp' }),
      node('attrs', 'data-table', { RowKey: 'name' }),
    ] },
    Data: {
      // `live: false`: the benchmark measures the ASSET_ATTRIBUTES path (docs/views.md, "Data sources"); the live query is measured in
      // runtime-sources.test.ts.
      Machines: { Id: 'ds-1', SourceType: 'ASSET_QUERY', Config: { live: false }, AutoLoad: true, LiveWebSocket: false, RefreshIntervalSec: 0, Parameters: {} },
      Attrs: { Id: 'ds-2', SourceType: 'ASSET_ATTRIBUTES', Config: { bufferSize: 120 }, AutoLoad: true, LiveWebSocket: true, RefreshIntervalSec: 0, Parameters: {} },
    },
    DataBindings: [
      { Id: 'b-1', SourceArea: 'Data', SourceId: 'Machines', SourceProperty: 'rows', SourceBaseType: 'DATATABLE', TargetArea: 'UI', TargetId: 'machines', TargetProperty: 'Data', TargetBaseType: 'DATATABLE' },
      { Id: 'b-2', SourceArea: 'UI', SourceId: 'machines', SourceProperty: 'SelectedRow.id', SourceBaseType: 'JSON', TargetArea: 'Data', TargetId: 'Attrs', TargetProperty: 'Parameters.assetId', TargetBaseType: 'STRING' },
      { Id: 'b-3', SourceArea: 'Data', SourceId: 'Attrs', SourceProperty: 'values.n0', SourceBaseType: 'JSON', TargetArea: 'UI', TargetId: 'temp', TargetProperty: 'Value', TargetBaseType: 'ANY' },
      { Id: 'b-4', SourceArea: 'Data', SourceId: 'Attrs', SourceProperty: 'live', SourceBaseType: 'DATATABLE', TargetArea: 'UI', TargetId: 'chart', TargetProperty: 'Data', TargetBaseType: 'DATATABLE' },
      { Id: 'b-5', SourceArea: 'Data', SourceId: 'Attrs', SourceProperty: 'rows', SourceBaseType: 'DATATABLE', TargetArea: 'UI', TargetId: 'attrs', TargetProperty: 'Data', TargetBaseType: 'DATATABLE' },
    ],
    Events: [
      { Id: 'e-1', TriggerArea: 'UI', TriggerId: 'machines', TriggerEvent: 'RowSelected', HandlerArea: 'Data', HandlerId: 'Attrs', HandlerService: 'Execute' },
    ],
  };
}

/** Answers every SUBSCRIBE the hub sent and has not been answered (old and new socket protocol). */
function acceptAll(socket: FakeSocket): void {
  const s = socket as FakeSocket & { answerPending?: () => void };
  if (socket.readyState !== 1) {
    socket.accept();
  }
  s.answerPending?.();
}

beforeEach(() => {
  FakeSocket.reset();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('live data benchmark', () => {
  it('60 s at 30 events per second for one asset with 22 attributes stays within budget', async () => {
    const rows = widgetRows();
    const start = Date.now();
    const server = new FakeServer()
      .on('GET', /\/view-studio\/views\/0b6f4d3e-6a52-4c1e-9d7b-2c1b0a9e8f70$/, { body: { id: VIEW_ID, name: 'bench', version: 1, status: 'PUBLISHED', parameters: {}, content: content() } })
      .on('GET', /\/view-studio\/widgets$/, { body: rows.map((r) => ({ id: r.id, name: r.name, version: 1, status: 'PUBLISHED' })) })
      .on('GET', /\/view-studio\/widgets\/([\w-]+)$/, (_req, m) => {
        const r = rows.find((x) => x.id === m[1]);
        return r ? { body: { id: r.id, name: r.name, version: 1, published: { code: r.code, css: r.css, manifest: r.manifest } } } : { status: 404, body: {} };
      })
      .on('GET', /\/view-studio\/importmap\.json$/, { body: { imports: {}, styles: {}, scripts: {} } })
      .on('POST', /\/api\/master\/asset\/query$/, { body: [asset('a1', start), asset('a2', start)] })
      .on('GET', /\/api\/master\/asset\/(a\d)$/, (_req, m) => ({ body: asset(m[1] as string, start) }));
    const backend = runtimeBackendFor(SESSION, { fetch: server.fetch, loaderEnvironment: loaderEnv(rows), createSocket: (url) => new FakeSocket(url) });
    const host = document.createElement('div');
    document.body.append(host);
    const instance = await ViewInstance.load({ session: SESSION, view: VIEW_ID, host, backend });
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 5; i++) {
        await vi.advanceTimersByTimeAsync(0);
        await instance.whenIdle();
      }
    };
    await settle();
    (instance.elementOf('machines')?.shadowRoot?.querySelector('tr[data-index="0"]') as HTMLElement).click();
    await settle();
    acceptAll(FakeSocket.last());
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(String(instance.valueOf('Data', 'Attrs', 'values') && (instance.valueOf('Data', 'Attrs', 'values') as Record<string, unknown>)['n0'])).toBe('0');

    // Counters from here on.
    const setProps = new Map<string, number>();
    const seenRows = new WeakSet<object>();
    let newRows = 0;
    let newCells = 0;
    const original = WidgetHost.prototype.setProps;
    vi.spyOn(WidgetHost.prototype, 'setProps').mockImplementation(function (this: WidgetHost, changed: Record<string, unknown>) {
      const id = this.element.getAttribute('data-node-id') ?? '?';
      setProps.set(id, (setProps.get(id) ?? 0) + 1);
      const data = changed['Data'];
      if (Array.isArray(data)) {
        for (const row of data) {
          if (typeof row === 'object' && row !== null && !seenRows.has(row)) {
            seenRows.add(row);
            newRows++;
            newCells += Object.keys(row).length;
          }
        }
      }
      return original.call(this, changed);
    });
    const createElement = vi.spyOn(document, 'createElement');
    const flushesBefore = instance.diagnostics().flushes;
    const chart = charts.at(-1) as StubChart;
    const optionsBefore = chart.options.length;
    const pointsBefore = chart.points;

    const socket = FakeSocket.last();
    let seed = 7;
    const random = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const SECONDS = 60;
    const RATE = 30;
    const t0 = realNow();
    let simulated = 0;
    for (let i = 0; i < SECONDS * RATE; i++) {
      const name = CHANGING[Math.floor(random() * CHANGING.length)] as string;
      const value = name === 'running' || name === 'alarm' ? random() > 0.5 : Math.round(random() * 1000) / 10;
      socket.trigger({ id: 'a1', name, value, timestamp: Date.now() });
      const step = Math.round(((i + 1) * 1000) / RATE) - simulated;
      simulated += step;
      await vi.advanceTimersByTimeAsync(step);
    }
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    const syncMs = realNow() - t0;

    const d = instance.diagnostics();
    const flushes = d.flushes - flushesBefore;
    const attrs = d.sourceStatus.find((s) => s.key === 'Attrs') as (typeof d.sourceStatus)[number] & { publishes?: number; rowsCreated?: number };
    const report = {
      events: SECONDS * RATE,
      flushes,
      flushesPerSecond: +(flushes / SECONDS).toFixed(1),
      publishes: attrs.publishes ?? null,
      rowsCreated: attrs.rowsCreated ?? null,
      setProps: Object.fromEntries([...setProps].sort()),
      chartSetOption: chart.options.length - optionsBefore,
      chartNotMerge: chart.options.slice(optionsBefore).filter((o) => o.settings?.['notMerge'] === true).length,
      chartStreamed: chart.options.slice(optionsBefore).filter((o) => o.option['animation'] === false && !('xAxis' in o.option)).length,
      chartPoints: chart.points - pointsBefore,
      newRows,
      newCells,
      domElementsCreated: createElement.mock.calls.length,
      syncMs: Math.round(syncMs),
      liveLength: (instance.valueOf('Data', 'Attrs', 'live') as unknown[]).length,
    };
    nodeProcess.stdout.write(`\n[bench] ${BASELINE ? 'baseline ' : ''}${JSON.stringify(report)}\n`);
    expect(attrs.droppedEvents).toBe(0);
    instance.destroy();

    if (BASELINE) return;
    // Budgets: at most 5 publishes per second per source and everything that follows from them.
    expect(report.publishes).not.toBeNull();
    expect(report.publishes as number).toBeLessThanOrEqual(5 * SECONDS);
    expect(flushes).toBeLessThanOrEqual(5 * SECONDS + 10);
    expect(setProps.get('machines') ?? 0).toBe(0);
    for (const id of ['temp', 'chart', 'attrs']) expect(setProps.get(id) ?? 0).toBeLessThanOrEqual(5 * SECONDS);
    expect(report.chartSetOption).toBeLessThanOrEqual(5 * SECONDS);
    expect(report.chartNotMerge).toBe(0);
    expect(report.chartStreamed).toBeGreaterThanOrEqual(report.chartSetOption - 2);
    // A publish carries one new `rows` row per attribute that changed since the last one plus one `live` row; with
    // 8 changing attributes that is at most one new row per event, and far fewer cells than a full snapshot per event.
    expect(newRows).toBeLessThanOrEqual(SECONDS * RATE);
    expect(newCells).toBeLessThanOrEqual(12_000);
    expect(attrs.rowsCreated as number).toBeLessThanOrEqual(SECONDS * RATE);
    expect(report.domElementsCreated).toBeLessThanOrEqual(50);
    expect(report.liveLength).toBe(120);
    expect(syncMs).toBeLessThan(15_000);
  }, 120_000);
});
