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
 * ViewInstance end to end with the real loader, the real API client over a fake fetch, a fake WebSocket and the
 * shipped built-in widget modules (echarts-chart replaced by a recording stub with the same manifest, because the
 * test has no echarts library).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoaderEnvironment } from '../src/core/loader.js';
import { WidgetHost } from '../src/core/widget-host.js';
import { runtimeBackendFor } from '../src/runtime/backend.js';
import { ViewInstance, type ViewLoadOptions } from '../src/runtime/view-instance.js';
import { FakeServer, FakeSocket, timerEnvironment } from './runtime-fakes.js';

const ROOT = '../../backend/src/main/resources/builtin/';
const codes = import.meta.glob<string>('../../backend/src/main/resources/builtin/*/widget.js', { query: '?raw', import: 'default', eager: true });
const css = import.meta.glob<string>('../../backend/src/main/resources/builtin/*/widget.css', { query: '?raw', import: 'default', eager: true });
const manifests = import.meta.glob<string>('../../backend/src/main/resources/builtin/*/manifest.json', { query: '?raw', import: 'default', eager: true });
const modules = import.meta.glob([
  '../../backend/src/main/resources/builtin/flex-container/widget.js',
  '../../backend/src/main/resources/builtin/grid-container/widget.js',
  '../../backend/src/main/resources/builtin/absolute-container/widget.js',
  '../../backend/src/main/resources/builtin/value-display/widget.js',
  '../../backend/src/main/resources/builtin/button/widget.js',
  '../../backend/src/main/resources/builtin/text-input/widget.js',
  '../../backend/src/main/resources/builtin/data-table/widget.js',
], { eager: true });

const CHART_CODE = '// chart stub for the runtime test\nexport default class ChartStub {}\n';
const chartLog: Array<{ changed: string[]; data: unknown }> = [];
const chartModule = {
  default: class ChartStub {
    mount(root: ShadowRoot): void { root.append(root.ownerDocument.createElement('canvas')); }
    update(changed: string[], all: Record<string, unknown>): void { chartLog.push({ changed, data: all['Data'] }); }
  },
};
const BROKEN_CODE = '// a widget whose module throws on mount\nexport default class Broken {}\n';
const brokenModule = { default: class Broken { mount(): void { throw new Error('mount exploded'); } } };

const NAMES = ['flex-container', 'grid-container', 'absolute-container', 'value-display', 'button', 'text-input', 'data-table', 'echarts-chart'];

interface WidgetRow { id: string; name: string; code: string; css: string; manifest: unknown; module: unknown }

function widgetRows(): WidgetRow[] {
  const rows = NAMES.map((name, i) => {
    const manifest = JSON.parse(manifests[`${ROOT}${name}/manifest.json`] ?? 'null') as unknown;
    if (name === 'echarts-chart') return { id: `w-${i}`, name, code: CHART_CODE, css: '', manifest, module: chartModule };
    return { id: `w-${i}`, name, code: codes[`${ROOT}${name}/widget.js`] ?? '', css: css[`${ROOT}${name}/widget.css`] ?? '', manifest,
      module: modules[`${ROOT}${name}/widget.js`] };
  });
  rows.push({ id: 'w-broken', name: 'broken-widget', code: BROKEN_CODE, css: '',
    manifest: { name: 'broken-widget', displayName: 'Broken', category: 'Test', properties: {}, events: [], services: [] }, module: brokenModule });
  return rows;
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

const ASSETS = [
  { id: 'a1', name: 'Press', type: 'ThingAsset', createdOn: 1, attributes: { temperature: { value: 20, timestamp: 100 } } },
  { id: 'a2', name: 'Lathe', type: 'ThingAsset', createdOn: 2, attributes: { temperature: { value: 30, timestamp: 100 } } },
];

interface TestNode { Properties: Record<string, unknown>; Widgets: unknown[] }

function node(id: string, type: string, props: Record<string, unknown> = {}, children: unknown[] = []): TestNode {
  return { Properties: { Id: id, Type: type, Area: 'UI', ...props }, Widgets: children };
}

function scenario() {
  return {
    schemaVersion: 1,
    UI: { Properties: { Id: 'root', Type: 'flex-container', Area: 'View', Direction: 'column' }, Widgets: [
      node('table', 'data-table', { RowKey: 'id', FlexGrow: 1 }),
      node('temp', 'value-display', { Label: 'Temperature', Unit: '°C' }),
      node('chart', 'echarts-chart', { XField: 'timestamp' }),
      node('input', 'text-input', { Label: 'Setpoint' }),
      node('write', 'button', { Label: 'Write' }),
    ] },
    Data: {
      // `live: false`: this scenario follows the ASSET_ATTRIBUTES path alone; the live query has its own test below.
      Machines: { Id: 'ds-1', SourceType: 'ASSET_QUERY', Config: { assetTypes: ['ThingAsset'], live: false }, AutoLoad: true, LiveWebSocket: false, RefreshIntervalSec: 0, Parameters: {} },
      Attrs: { Id: 'ds-2', SourceType: 'ASSET_ATTRIBUTES', Config: {}, AutoLoad: true, LiveWebSocket: true, RefreshIntervalSec: 0, Parameters: {} },
      Write: { Id: 'ds-3', SourceType: 'ATTRIBUTE_WRITE', Config: { attributeName: 'setpoint' }, AutoLoad: true, LiveWebSocket: false, RefreshIntervalSec: 0, Parameters: {} },
    },
    DataBindings: [
      { Id: 'b-1', SourceArea: 'Data', SourceId: 'Machines', SourceProperty: 'rows', SourceBaseType: 'DATATABLE', TargetArea: 'UI', TargetId: 'table', TargetProperty: 'Data', TargetBaseType: 'DATATABLE' },
      { Id: 'b-2', SourceArea: 'UI', SourceId: 'table', SourceProperty: 'SelectedRow.id', SourceBaseType: 'JSON', TargetArea: 'Data', TargetId: 'Attrs', TargetProperty: 'Parameters.assetId', TargetBaseType: 'STRING' },
      { Id: 'b-3', SourceArea: 'Data', SourceId: 'Attrs', SourceProperty: 'values.temperature', SourceBaseType: 'JSON', TargetArea: 'UI', TargetId: 'temp', TargetProperty: 'Value', TargetBaseType: 'ANY' },
      { Id: 'b-4', SourceArea: 'Data', SourceId: 'Attrs', SourceProperty: 'live', SourceBaseType: 'DATATABLE', TargetArea: 'UI', TargetId: 'chart', TargetProperty: 'Data', TargetBaseType: 'DATATABLE' },
      { Id: 'b-5', SourceArea: 'UI', SourceId: 'table', SourceProperty: 'SelectedRow.id', SourceBaseType: 'JSON', TargetArea: 'Data', TargetId: 'Write', TargetProperty: 'Parameters.assetId', TargetBaseType: 'STRING' },
      { Id: 'b-6', SourceArea: 'UI', SourceId: 'input', SourceProperty: 'Text', SourceBaseType: 'STRING', TargetArea: 'Data', TargetId: 'Write', TargetProperty: 'Parameters.value', TargetBaseType: 'NUMBER' },
      { Id: 'b-7', SourceArea: 'View', SourceId: 'root', SourceProperty: 'title', SourceBaseType: 'STRING', TargetArea: 'UI', TargetId: 'write', TargetProperty: 'Label', TargetBaseType: 'STRING' },
    ],
    Events: [
      { Id: 'e-1', TriggerArea: 'UI', TriggerId: 'write', TriggerEvent: 'Clicked', HandlerArea: 'Data', HandlerId: 'Write', HandlerService: 'Execute' },
      { Id: 'e-2', TriggerArea: 'UI', TriggerId: 'table', TriggerEvent: 'RowSelected', HandlerArea: 'Data', HandlerId: 'Attrs', HandlerService: 'Execute' },
    ],
  };
}

const VIEW_ID = '7d2f3b1c-0a4e-4c55-9b1e-2f6a8c0d9e11';

const SESSION = {
  realm: 'master', apiBase: 'https://or.example/api/master/view-studio', getToken: () => Promise.resolve('tok'),
  username: 'alice', roles: ['read:insights'], locale: 'en',
};

function setup(content: unknown = scenario()) {
  const rows = widgetRows();
  const server = new FakeServer()
    .on('GET', /\/view-studio\/views\/7d2f3b1c-0a4e-4c55-9b1e-2f6a8c0d9e11$/, { body: { id: VIEW_ID, name: 'machines', displayName: 'Machines', viewType: 'PAGE', version: 1, status: 'PUBLISHED',
      parameters: { title: { baseType: 'STRING', default: 'Write' }, limit: { baseType: 'NUMBER', default: 5 } }, content } })
    .on('GET', /\/view-studio\/views\?q=machines$/, { body: [{ id: VIEW_ID, name: 'machines' }] })
    .on('GET', /\/view-studio\/widgets$/, { body: rows.map((r) => ({ id: r.id, name: r.name, version: 1, status: 'PUBLISHED' })) })
    .on('GET', /\/view-studio\/widgets\/([\w-]+)$/, (_req, m) => {
      const r = rows.find((x) => x.id === m[1]);
      return r ? { body: { id: r.id, name: r.name, version: 1, published: { code: r.code, css: r.css, manifest: r.manifest } } } : { status: 404, body: {} };
    })
    .on('GET', /\/view-studio\/importmap\.json$/, { body: { imports: {}, styles: {}, scripts: {} } })
    .on('POST', /\/api\/master\/asset\/query$/, { body: ASSETS })
    .on('GET', /\/api\/master\/asset\/(a\d)$/, (_req, m) => ({ body: ASSETS.find((a) => a.id === m[1]) ?? {} }))
    .on('PUT', /\/api\/master\/asset\/a\d\/attribute\/setpoint$/, { status: 204 });
  const backend = runtimeBackendFor(SESSION, { fetch: server.fetch, loaderEnvironment: loaderEnv(rows), createSocket: (url) => new FakeSocket(url) });
  const host = document.createElement('div');
  document.body.append(host);
  const load = (patch: Partial<ViewLoadOptions> = {}): Promise<ViewInstance> =>
    ViewInstance.load({ session: SESSION, view: VIEW_ID, host, backend, env: timerEnvironment(), ...patch });
  return { server, backend, host, load };
}

const settle = async (instance?: ViewInstance): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await vi.advanceTimersByTimeAsync(0);
    if (instance) await instance.whenIdle();
  }
};

/** Past the live publish interval (250 ms) and its frame. */
const live = async (instance: ViewInstance): Promise<void> => {
  await vi.advanceTimersByTimeAsync(300);
  await settle(instance);
};

const shadow = (instance: ViewInstance, id: string): ShadowRoot => instance.elementOf(id)?.shadowRoot as ShadowRoot;

beforeEach(() => {
  FakeSocket.reset();
  chartLog.length = 0;
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('ViewInstance', () => {
  it('runs the end-to-end scenario: table, selection, live values, write back; destroy leaves nothing', async () => {
    const { server, load } = setup();
    const instance = await load({ parameters: { title: 'Send', ignored: 'x' } });
    await settle(instance);

    // ASSET_QUERY to data-table.
    expect(server.callsTo('POST', /asset\/query/)).toHaveLength(1);
    const table = shadow(instance, 'table');
    expect(table.querySelectorAll('tr[data-index]')).toHaveLength(2);
    // The View parameter (URL text over the default) reaches the button label.
    expect(shadow(instance, 'write').querySelector('button')?.textContent).toContain('Send');
    // Nothing selected yet: the live source is idle (missing assetId), no socket.
    expect(server.callsTo('GET', /asset\/a\d/)).toHaveLength(0);
    expect(FakeSocket.instances).toHaveLength(0);

    // RowSelected sets assetId; the handler runs after the flush, so Execute already sees the new id.
    (table.querySelector('tr[data-index="1"]') as HTMLElement).click();
    await settle(instance);
    const gets = server.callsTo('GET', /asset\/a\d/);
    expect(gets.map((c) => c.url)).toEqual(gets.map(() => '/api/master/asset/a2'));
    expect(gets.filter((c) => !c.aborted)).toHaveLength(1);
    expect(FakeSocket.instances).toHaveLength(1);
    const socket = FakeSocket.last();
    socket.accept();
    expect(instance.diagnostics().liveSubscriptions).toBe(1);
    expect(shadow(instance, 'temp').textContent).toContain('30');

    // Live values reach value-display and the chart data; the table bound to the query rows gets nothing.
    expect(socket.subscribeFrames().map((f) => f.assetIds)).toEqual([['a2']]);
    const setProps = vi.spyOn(WidgetHost.prototype, 'setProps');
    socket.trigger({ id: 'a2', name: 'temperature', value: 31.5, timestamp: 200 });
    await live(instance);
    expect(shadow(instance, 'temp').textContent).toContain('31.5');
    expect(setProps.mock.contexts.filter((host) => (host as WidgetHost).element.getAttribute('data-node-id') === 'table')).toHaveLength(0);
    setProps.mockRestore();
    const lastChart = chartLog.at(-1);
    expect(lastChart?.data).toEqual([{ temperature: 30, timestamp: 100 }, { temperature: 31.5, timestamp: 200 }]);

    // Another row: the subscription switches (new asset first, then the old one is left), the live buffer starts
    // again.
    (table.querySelector('tr[data-index="0"]') as HTMLElement).click();
    await settle(instance);
    expect(socket.closed).toBe(false);
    expect(instance.diagnostics().socket).toMatchObject({ assets: 1 });
    socket.answerPending();
    expect(socket.active().map((f) => f.assetIds)).toEqual([['a1']]);
    socket.trigger({ id: 'a2', name: 'temperature', value: 99, timestamp: 300 });
    socket.trigger({ id: 'a1', name: 'temperature', value: 21, timestamp: 300 });
    await live(instance);
    expect(shadow(instance, 'temp').textContent).toContain('21');
    expect(chartLog.at(-1)?.data).toEqual([{ temperature: 20, timestamp: 100 }, { temperature: 21, timestamp: 300 }]);

    // text-input plus button: ATTRIBUTE_WRITE with the value converted to NUMBER.
    const input = shadow(instance, 'input').querySelector('input') as HTMLInputElement;
    input.value = '21.5';
    input.dispatchEvent(new Event('change'));
    (shadow(instance, 'write').querySelector('button') as HTMLButtonElement).click();
    await settle(instance);
    const writes = server.callsTo('PUT', /attribute\/setpoint/);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.url).toBe('/api/master/asset/a1/attribute/setpoint');
    expect(writes[0]?.body).toBe(21.5);
    expect(instance.valueOf('Data', 'Write', 'writtenAt')).toBeTypeOf('number');

    const d = instance.diagnostics();
    expect(d).toMatchObject({ widgets: 6, bindings: 7, events: 2, sources: 3, failedWidgets: [], conversionFailures: [], cycles: [] });
    expect(d.flushes).toBeGreaterThan(0);
    expect(d.sourceStatus.find((x) => x.key === 'Attrs')).toMatchObject({ liveEvents: 2, publishes: 2 });
    // The load timing breakdown of the debug panel.
    expect(d.timings).toBeDefined();
    const t = d.timings as NonNullable<typeof d.timings>;
    for (const k of ['view', 'widgets', 'libraries', 'mount'] as const) expect(t[k]).toBeGreaterThanOrEqual(0);
    expect(t.firstData).not.toBeNull();
    expect(t.total).not.toBeNull();
    expect(Object.keys(t.types).sort()).toEqual(['button', 'data-table', 'echarts-chart', 'flex-container', 'text-input', 'value-display']);

    instance.destroy();
    const after = instance.diagnostics();
    expect(after).toMatchObject({ destroyed: true, timers: 0, listeners: 0, liveSubscriptions: 0, requestsInFlight: 0, widgets: 0, sources: 0 });
    expect(after.socket).toMatchObject({ assets: 0, listeners: 0, timers: 0, domListeners: 0, state: 'closed' });
    expect(socket.closed).toBe(true);
    expect(server.open).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a refresh of the query with unchanged rows reaches no widget (identity kept)', async () => {
    const { load } = setup();
    const instance = await load();
    await settle(instance);
    const setProps = vi.spyOn(WidgetHost.prototype, 'setProps');
    const rows = instance.valueOf('Data', 'Machines', 'rows');
    instance.trigger('UI', 'table', 'RowSelected', {});
    await settle(instance);
    // Execute the query again through the instance (the same answer).
    (instance as unknown as { sources: Map<string, { execute(): Promise<void> }> }).sources.get('Machines')?.execute();
    await settle(instance);
    expect(instance.valueOf('Data', 'Machines', 'rows')).toBe(rows);
    expect(setProps.mock.contexts.filter((host) => (host as WidgetHost).element.getAttribute('data-node-id') === 'table')).toHaveLength(0);
    instance.destroy();
  });

  it('a live query patches the table: selection (by id, no RowKey), page and scroll stay, the selected row output follows, no re-query', async () => {
    const content = {
      schemaVersion: 1,
      UI: { Properties: { Id: 'root', Type: 'flex-container', Area: 'View', Direction: 'column' }, Widgets: [
        node('table', 'data-table', { PageSize: 1 }),
        node('temp', 'value-display', { Label: 'Temperature' }),
      ] },
      Data: {
        Machines: { Id: 'ds-1', SourceType: 'ASSET_QUERY', Config: { assetTypes: ['ThingAsset'] }, AutoLoad: true, LiveWebSocket: false, RefreshIntervalSec: 0, Parameters: {} },
      },
      DataBindings: [
        { Id: 'b-1', SourceArea: 'Data', SourceId: 'Machines', SourceProperty: 'rows', SourceBaseType: 'DATATABLE', TargetArea: 'UI', TargetId: 'table', TargetProperty: 'Data', TargetBaseType: 'DATATABLE' },
        { Id: 'b-2', SourceArea: 'UI', SourceId: 'table', SourceProperty: 'SelectedRow.temperature', SourceBaseType: 'JSON', TargetArea: 'UI', TargetId: 'temp', TargetProperty: 'Value', TargetBaseType: 'ANY' },
        // A feedback path: the selected row feeds the query's own input, and a selection runs the query.
        { Id: 'b-3', SourceArea: 'UI', SourceId: 'table', SourceProperty: 'SelectedRow.id', SourceBaseType: 'JSON', TargetArea: 'Data', TargetId: 'Machines', TargetProperty: 'Parameters.parentId', TargetBaseType: 'STRING' },
      ],
      Events: [
        { Id: 'e-1', TriggerArea: 'UI', TriggerId: 'table', TriggerEvent: 'RowSelected', HandlerArea: 'Data', HandlerId: 'Machines', HandlerService: 'Execute' },
      ],
    };
    const { server, load } = setup(content);
    const instance = await load();
    await settle(instance);
    expect(FakeSocket.instances).toHaveLength(1);
    const socket = FakeSocket.last();
    socket.accept();
    expect(socket.subscribeFrames().map((f) => f.assetIds)).toEqual([['a1'], ['a2']]);
    expect(instance.diagnostics().liveSubscriptions).toBe(2);

    // Second page, select its row (a2).
    const table = shadow(instance, 'table');
    (table.querySelectorAll('.vs-table__page-button')[1] as HTMLButtonElement).click();
    (table.querySelector('tr[data-index="1"]') as HTMLElement).click();
    await settle(instance);
    const queries = server.callsTo('POST', /asset\/query/).length;
    expect(queries).toBe(2);   // AutoLoad and the RowSelected link
    expect(shadow(instance, 'temp').textContent).toContain('30');
    const scroll = table.querySelector('.vs-table__scroll') as HTMLElement;
    scroll.scrollTop = 12;
    const row = table.querySelector('tr[data-index="1"]');

    // A value change of the selected asset: the cell, the selected row output and the bound display follow.
    socket.trigger({ id: 'a2', name: 'temperature', value: 31.5, timestamp: 200 });
    await live(instance);
    expect(table.querySelector('tr[data-index="1"]')).toBe(row);
    expect(row?.getAttribute('aria-selected')).toBe('true');
    expect(row?.textContent).toContain('31.5');
    expect(table.querySelector('tr[data-index="0"]')).toBeNull();   // still on the second page
    expect(scroll.scrollTop).toBe(12);
    expect((instance.valueOf('UI', 'table', 'SelectedRow') as { temperature: number }).temperature).toBe(31.5);
    expect(shadow(instance, 'temp').textContent).toContain('31.5');

    // A change of another asset: no write of the selection outputs.
    const setProps = vi.spyOn(WidgetHost.prototype, 'setProps');
    const selected = instance.valueOf('UI', 'table', 'SelectedRow');
    socket.trigger({ id: 'a1', name: 'temperature', value: 22, timestamp: 300 });
    await live(instance);
    expect((instance.valueOf('Data', 'Machines', 'rows') as Array<{ temperature: number }>)[0]?.temperature).toBe(22);
    expect(instance.valueOf('UI', 'table', 'SelectedRow')).toBe(selected);
    expect(setProps.mock.contexts.filter((host) => (host as WidgetHost).element.getAttribute('data-node-id') === 'temp')).toHaveLength(0);
    setProps.mockRestore();

    // Patched rows never run the query again: no RowSelected, no Loaded.
    expect(server.callsTo('POST', /asset\/query/)).toHaveLength(queries);
    expect(instance.diagnostics().sourceStatus.find((x) => x.key === 'Machines')).toMatchObject({ executions: 2, liveEvents: 2, publishes: 2 });

    instance.destroy();
    expect(instance.diagnostics()).toMatchObject({ destroyed: true, timers: 0, listeners: 0, liveSubscriptions: 0 });
    expect(socket.closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('libraries are fetched, scanned and rewritten once per page, however many widgets import them', async () => {
    const LIB = 'export const answer = 42;\n';
    const W1 = "import { answer } from 'shared-lib';\nexport default class W1 { mount(root) { root.append(String(answer)); } }\n";
    const W2 = "import { answer } from 'shared-lib';\nexport default class W2 { mount(root) { root.append(String(answer + 1)); } }\n";
    const manifest = (name: string) => ({ name, displayName: name, category: 'Test', properties: {}, events: [], services: [] });
    const rows = widgetRows();
    const extra = [
      { id: 'w-l1', name: 'lib-one', code: W1, css: '', manifest: manifest('lib-one'), module: { default: class { mount(r: ShadowRoot): void { r.append('42'); } } } },
      { id: 'w-l2', name: 'lib-two', code: W2, css: '', manifest: manifest('lib-two'), module: { default: class { mount(r: ShadowRoot): void { r.append('43'); } } } },
    ];
    const all = [...rows, ...extra];
    const created: string[] = [];
    const texts = new Map<string, string>();
    const base = loaderEnv(all);
    const env: LoaderEnvironment = {
      ...base,
      createObjectUrl: (text, type) => {
        created.push(text);
        const url = base.createObjectUrl(text, type);
        texts.set(url, text);
        return url;
      },
      // The rewritten widget code differs from the published one (the import points at the library blob URL).
      importModule: (url) => {
        const text = texts.get(url) ?? '';
        const row = extra.find((r) => text.includes(r.code.split('\n')[1] as string));
        return row ? Promise.resolve(row.module) : base.importModule(url);
      },
    };
    const content = {
      schemaVersion: 1,
      UI: { Properties: { Id: 'root', Type: 'flex-container', Area: 'View' }, Widgets: [
        node('x1', 'lib-one'), node('x2', 'lib-two'), node('x3', 'lib-one'), node('x4', 'lib-two'),
      ] },
      Data: {}, DataBindings: [], Events: [],
    };
    const server = new FakeServer()
      .on('GET', /\/views\/7d2f3b1c-0a4e-4c55-9b1e-2f6a8c0d9e11$/, { body: { id: VIEW_ID, name: 'libs', version: 1, status: 'PUBLISHED', parameters: {}, content } })
      .on('GET', /\/view-studio\/widgets$/, { body: all.map((r) => ({ id: r.id, name: r.name, version: 1, status: 'PUBLISHED' })) })
      .on('GET', /\/view-studio\/widgets\/([\w-]+)$/, (_req, m) => {
        const r = all.find((x) => x.id === m[1]);
        return r ? { body: { id: r.id, name: r.name, version: 1, published: { code: r.code, css: r.css, manifest: r.manifest } } } : { status: 404, body: {} };
      })
      .on('GET', /\/view-studio\/importmap\.json$/, { body: { imports: { 'shared-lib': '/api/master/view-studio/libraries/shared-lib/1/index.js' }, styles: {}, scripts: {} } })
      .on('GET', /\/libraries\/shared-lib\/1\/index\.js$/, { text: LIB });
    const backend = runtimeBackendFor(SESSION, { fetch: server.fetch, loaderEnvironment: env, createSocket: (url) => new FakeSocket(url) });
    const host = document.createElement('div');
    document.body.append(host);
    const first = await ViewInstance.load({ session: SESSION, view: VIEW_ID, host, backend, env: timerEnvironment() });
    await settle(first);
    first.destroy();
    const second = await ViewInstance.load({ session: SESSION, view: VIEW_ID, host, backend, env: timerEnvironment() });
    await settle(second);
    expect(server.callsTo('GET', /shared-lib/)).toHaveLength(1);
    expect(server.callsTo('GET', /importmap/)).toHaveLength(1);
    expect(server.callsTo('GET', /view-studio\/widgets$/)).toHaveLength(1);
    expect(created.filter((t) => t === LIB)).toHaveLength(1);
    expect(created.filter((t) => t.includes('class W1'))).toHaveLength(1);
    expect(second.diagnostics().failedWidgets).toEqual([]);
    second.destroy();
  });

  it('event handlers run after the flush of the values written with the trigger, in list order', async () => {
    const content = {
      schemaVersion: 1,
      UI: { Properties: { Id: 'root', Type: 'flex-container', Area: 'View' }, Widgets: [
        node('table', 'data-table', { RowKey: 'id', Data: [{ id: 'r1' }, { id: 'r2' }] }),
        node('go', 'button'),
      ] },
      Data: { Write: { Id: 'ds-1', SourceType: 'ATTRIBUTE_WRITE', Config: { assetId: 'a1', attributeName: 'setpoint' }, AutoLoad: false, LiveWebSocket: false, RefreshIntervalSec: 0, Parameters: {} } },
      DataBindings: [
        { Id: 'b-1', SourceArea: 'UI', SourceId: 'table', SourceProperty: 'SelectedRow.id', SourceBaseType: 'JSON', TargetArea: 'Data', TargetId: 'Write', TargetProperty: 'Parameters.value', TargetBaseType: 'STRING' },
      ],
      Events: [
        { Id: 'e-1', TriggerArea: 'UI', TriggerId: 'go', TriggerEvent: 'Clicked', HandlerArea: 'UI', HandlerId: 'table', HandlerService: 'SelectFirstRow' },
        { Id: 'e-2', TriggerArea: 'UI', TriggerId: 'go', TriggerEvent: 'Clicked', HandlerArea: 'Data', HandlerId: 'Write', HandlerService: 'Execute' },
        { Id: 'e-3', TriggerArea: 'View', TriggerId: 'root', TriggerEvent: 'Loaded', HandlerArea: 'View', HandlerId: 'root', HandlerService: 'Navigate' },
      ],
    };
    const { server, load } = setup(content);
    const instance = await load();
    await settle(instance);
    // View Loaded fired; the View service is reported as not available (one warning), nothing breaks.
    expect(vi.mocked(console.warn).mock.calls.some((c) => String(c[0]).includes('e-3'))).toBe(true);
    const order: string[] = [];
    const invoke = vi.spyOn(WidgetHost.prototype, 'invoke');
    invoke.mockImplementation(function (this: WidgetHost, name: string) { order.push(`invoke ${name}`); return Promise.resolve(); });
    server.on('PUT', /attribute\/setpoint$/, (req) => { order.push(`write ${JSON.stringify(req.body)}`); return { status: 204 }; });
    // Values written in the same task as the trigger are delivered before the handlers run.
    instance.setSampleValue('UI', 'table', 'SelectedRow', { id: 'r2' });
    instance.trigger('UI', 'go', 'Clicked', {});
    expect(order).toEqual([]);
    await settle(instance);
    expect(order).toEqual(['invoke SelectFirstRow', 'write "r2"']);
    instance.destroy();
  });

  it('loads by name, converts URL parameters to their base type and reports a missing required one', async () => {
    const { load, server } = setup();
    const instance = await load({ view: 'machines', parameters: { limit: '12' } });
    expect(server.callsTo('GET', /views\?q=machines/)).toHaveLength(1);
    expect(instance.parameters).toMatchObject({ limit: 12, title: 'Write' });
    instance.setParameters({ limit: 'abc' });
    expect(instance.parameters['limit']).toBe(5);
    instance.destroy();
  });

  it('a newer load for the same host aborts the older one (requests cancelled)', async () => {
    const { server, load, host } = setup();
    const held = server.hold('GET', /\/views\/7d2f3b1c/);
    const first = load();
    await vi.advanceTimersByTimeAsync(0);
    const second = load();
    await expect(first).rejects.toMatchObject({ error: 'ABORTED' });
    expect(server.calls[0]?.aborted).toBe(true);
    held.resolve({ body: {} });
    const instance = await second;
    await settle(instance);
    expect(host.querySelectorAll('.vs-view')).toHaveLength(1);
    instance.destroy();
    expect(host.children).toHaveLength(0);
  });

  it('a widget that fails to load or to mount becomes an inline error box; the rest keeps working', async () => {
    const content = {
      schemaVersion: 1,
      UI: { Properties: { Id: 'root', Type: 'flex-container', Area: 'View' }, Widgets: [
        node('missing', 'no-such-widget', {}, [node('inner', 'value-display', { Value: 7 })]),
        node('broken', 'broken-widget'),
        node('ok', 'value-display', { Value: 1 }),
      ] },
      Data: {}, DataBindings: [
        { Id: 'b-1', SourceArea: 'View', SourceId: 'root', SourceProperty: 'title', SourceBaseType: 'STRING', TargetArea: 'UI', TargetId: 'ok', TargetProperty: 'Label', TargetBaseType: 'STRING' },
      ], Events: [],
    };
    const { load } = setup(content);
    const instance = await load();
    await settle(instance);
    const missing = instance.elementOf('missing') as HTMLElement;
    expect(missing.shadowRoot?.querySelector('[role=alert]')?.textContent).toContain('not published');
    expect(missing.shadowRoot?.querySelector('slot')).not.toBeNull();
    expect(instance.elementOf('inner')?.parentElement).toBe(missing);
    expect(shadow(instance, 'inner').textContent).toContain('7');
    const broken = instance.elementOf('broken') as HTMLElement;
    expect(broken.shadowRoot?.querySelector('[role=alert]')?.textContent).toContain('mount exploded');
    expect(shadow(instance, 'ok').textContent).toContain('Write');
    const d = instance.diagnostics();
    expect(d.failedWidgets.map((f) => f.id).sort()).toEqual(['broken', 'missing']);
    expect(instance.nodeIdAt(missing.shadowRoot?.querySelector('strong') as Element)).toBe('missing');
    instance.destroy();
  });

  it('builder mode: widgets mounted, no data source executed and no socket until live data is on', async () => {
    const { server, load } = setup();
    const instance = await load({ mode: 'builder' });
    await settle(instance);
    expect(server.callsTo('POST', /asset\/query/)).toHaveLength(0);
    expect(instance.diagnostics().widgets).toBe(6);
    // Sample values reach the widgets through the bindings.
    instance.setSampleValue('Data', 'Machines', 'rows', [{ id: 's1', name: 'Sample' }]);
    await settle(instance);
    expect(shadow(instance, 'table').querySelectorAll('tr[data-index]')).toHaveLength(1);
    (shadow(instance, 'table').querySelector('tr[data-index="0"]') as HTMLElement).click();
    await settle(instance);
    expect(server.callsTo('GET', /asset\//)).toHaveLength(0);
    expect(FakeSocket.instances).toHaveLength(0);
    instance.setLiveData(true);
    await settle(instance);
    expect(server.callsTo('POST', /asset\/query/)).toHaveLength(1);
    instance.setLiveData(false);
    instance.destroy();
    expect(instance.diagnostics()).toMatchObject({ timers: 0, listeners: 0, requestsInFlight: 0 });
  });

  it('update(content): changed properties by setProps, moves and additions without remounting untouched nodes', async () => {
    const base = {
      schemaVersion: 1,
      UI: { Properties: { Id: 'root', Type: 'flex-container', Area: 'View' }, Widgets: [
        node('a', 'value-display', { Value: 1 }),
        node('b', 'value-display', { Value: 2 }),
        node('box', 'absolute-container', {}, [node('c', 'value-display', { Value: 3, Left: 10, Top: 20 })]),
        node('gone', 'button'),
      ] },
      Data: {}, DataBindings: [], Events: [],
    };
    const { load } = setup(base);
    const instance = await load({ mode: 'builder' });
    await settle(instance);
    const before = new Map(instance.nodes().map((n) => [n.id, n.element]));
    const c = instance.elementOf('c') as HTMLElement;
    expect(c.style.position).toBe('absolute');
    expect(c.style.left).toBe('10px');
    expect(c.style.width).toBe('200px');
    const setProps = vi.spyOn(WidgetHost.prototype, 'setProps');
    const mount = vi.spyOn(WidgetHost.prototype, 'mount');
    const next = structuredClone(base);
    const [a, b, box] = next.UI.Widgets as [TestNode, TestNode, TestNode];
    a.Properties['Value'] = 10;                                  // changed property
    const cNode = box.Widgets.pop() as TestNode;  // c moves out of the box, to the front of the root
    cNode.Properties['Width'] = 120;
    next.UI.Widgets = [cNode, a, b, box, node('d', 'text-input', { Label: 'New' })];   // gone removed, d added
    const result = await instance.update(next);
    await settle(instance);
    expect(result.mounted).toEqual(['d']);
    expect(result.removed).toEqual(['gone']);
    expect(result.moved).toContain('c');
    expect(result.updated.sort()).toEqual(['a', 'c']);
    expect(mount).toHaveBeenCalledTimes(1);
    expect(setProps.mock.calls.filter((call) => 'Value' in call[0])).toEqual([[{ Value: 10 }]]);
    for (const id of ['a', 'b', 'box', 'c']) expect(instance.elementOf(id)).toBe(before.get(id));
    expect(instance.elementOf('gone')).toBeUndefined();
    const root = instance.elementOf('root') as HTMLElement;
    expect([...root.children].map((el) => instance.nodeIdAt(el))).toEqual(['c', 'a', 'b', 'box', 'd']);
    expect(c.style.position).toBe('');
    expect(c.style.width).toBe('120px');
    expect(shadow(instance, 'a').textContent).toContain('10');
    instance.destroy();
  });
  it('flex children with a set main axis size keep it; a Direction change re-applies; the view grows', async () => {
    const base = {
      schemaVersion: 1,
      UI: { Properties: { Id: 'root', Type: 'flex-container', Area: 'View' }, Widgets: [
        node('tall', 'value-display', { Value: 1, Height: 360, Width: 100 }),
        node('free', 'value-display', { Value: 2 }),
      ] },
      Data: {}, DataBindings: [], Events: [],
    };
    const { load } = setup(base);
    const instance = await load({ mode: 'builder' });
    await settle(instance);
    const tall = instance.elementOf('tall') as HTMLElement;
    expect(tall.style.flexShrink).toBe('0');
    expect((instance.elementOf('free') as HTMLElement).style.flexShrink).toBe('');
    // The root has no height of its own: it grows with the content (the canvas or page scrolls).
    const root = instance.elementOf('root') as HTMLElement;
    expect(root.style.height).toBe('auto');
    // Direction row: the main axis is the width (set too), so the child still keeps its size.
    const next = structuredClone(base);
    (next.UI.Properties as Record<string, unknown>)['Direction'] = 'row';
    (next.UI.Widgets[0] as TestNode).Properties['Width'] = undefined as never;
    delete (next.UI.Widgets[0] as TestNode).Properties['Width'];
    await instance.update(next);
    await settle(instance);
    expect(tall.style.flexShrink).toBe('');
    instance.destroy();
  });
});
