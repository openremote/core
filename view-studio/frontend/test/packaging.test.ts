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
 * The packaging frontend (docs/packaging.md): the `ApiClient` calls of dependencies, usage, export and import
 * (query strings with repeated `asset`, the raw ZIP body, the `Blob` answer), `inUseOf`, the pure helpers, the
 * shared "Where used" panel, and the export and import dialogs against an in-memory packaging API.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiError, attachmentName, importQuery, inUseOf, type PackagingApi } from '../src/core/api.js';
import type { AssetInfo, ExportPlan, ExportRequest, ImportOptions, ImportPlan, UsageAnswer } from '../src/core/types.js';
import { actionInfo, cleanMapping, defaultBundleName, groupByKind, importFailureOf, isZipFile } from '../src/packaging/model.js';
import type { VsExportDialog } from '../src/packaging/export-dialog.js';
import type { VsImportDialog } from '../src/packaging/import-dialog.js';
import type { VsWhereUsed } from '../src/packaging/where-used.js';
import { builtinState } from '../src/packaging/import-dialog.js';
import { usageHref } from '../src/ui/in-use.js';
import { tick, until } from './builder-fakes.js';

await import('../src/packaging/index.js');

beforeEach(() => {
  // happy-dom: modal dialogs exist; nothing else to stub.
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const A1 = 'A1aaaaaaaaaaaaaaaaaaaa';
const A2 = 'A2bbbbbbbbbbbbbbbbbbbb';
const T1 = 'T1cccccccccccccccccccc';

function response(status: number, body: BodyInit | null = '', headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers });
}

const $ = <T extends Element = HTMLElement>(e: Element, sel: string): T => {
  const el = (e.shadowRoot ?? e).querySelector(sel);
  if (!el) throw new Error(`no ${sel}`);
  return el as T;
};
const $$ = (e: Element, sel: string): Element[] => [...(e.shadowRoot ?? e).querySelectorAll(sel)];
const settle = async (e: { updateComplete: Promise<unknown> }): Promise<void> => {
  for (let i = 0; i < 3; i++) { await tick(); await e.updateComplete; }
};

// ---------------------------------------------------------------------------------------------------------------
// ApiClient

describe('ApiClient: packaging calls', () => {
  function client(answer: () => Response) {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(answer()));
    const api = new ApiClient({ origin: 'https://h', realm: 'r1', getToken: () => Promise.resolve('tok'), fetch: fetchImpl });
    const call = (i = 0): { url: string; init: RequestInit } => {
      const [url, init] = fetchImpl.mock.calls[i] as [string, RequestInit];
      return { url, init };
    };
    return { api, fetchImpl, call };
  }

  it('dependencies and usage: query strings', async () => {
    const { api, call } = client(() => response(200, '{"root":{"kind":"view","name":"a"},"items":[],"missingCount":0}'));
    await api.dependencies('view', 'machine overview', true);
    expect(call(0).url).toBe('https://h/api/r1/view-studio/dependencies?kind=view&ref=machine+overview&deep=true');
    await api.dependencies('menu', 'main');
    expect(call(1).url).toBe('https://h/api/r1/view-studio/dependencies?kind=menu&ref=main');
    await api.usage('library', 'echarts@5.5.0');
    expect(call(2).url).toBe('https://h/api/r1/view-studio/usage?kind=library&ref=echarts%405.5.0');
    expect((call(2).init.headers as Record<string, string>)['Authorization']).toBe('Bearer tok');
  });

  it('export plan: JSON body; export: a Blob and the file name of Content-Disposition', async () => {
    const body: ExportRequest = { roots: [{ kind: 'view', name: 'home' }], includeDependencies: true, localization: 'used', name: 'my-bundle' };
    const plan = client(() => response(200, '{"items":[],"requires":{"builtins":[],"assets":[],"roles":[]},"problems":[],"totalBytes":0}'));
    await plan.api.exportPlan(body);
    expect(plan.call().url).toBe('https://h/api/r1/view-studio/export/plan');
    expect(plan.call().init.method).toBe('POST');
    expect(JSON.parse(plan.call().init.body as string)).toEqual(body);

    const zip = new Uint8Array([0x50, 0x4b, 3, 4]);
    const exp = client(() => response(200, zip, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="my-bundle.vsbundle.zip"' }));
    const { blob, fileName } = await exp.api.exportBundle(body);
    expect(exp.call().url).toBe('https://h/api/r1/view-studio/export');
    expect(fileName).toBe('my-bundle.vsbundle.zip');
    expect(blob).toBeInstanceOf(Blob);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(zip);
    // Without the header: the name of the body.
    const bare = client(() => response(200, zip));
    expect((await bare.api.exportBundle({ ...body, name: 'other' })).fileName).toBe('other.vsbundle.zip');
  });

  it('import plan and import: the raw ZIP body, mode, publish and repeated asset mappings', async () => {
    const answer = '{"items":[],"requires":{"builtins":[],"assets":[],"roles":[]},"problems":[],"canImport":true}';
    const { api, call } = client(() => response(200, answer));
    const file = new Blob([new Uint8Array([0x50, 0x4b, 5, 6])], { type: 'application/zip' });
    await api.importPlan(file, { mode: 'overwrite', publish: false, assets: { [A1]: T1, [A2]: A2 } });
    const { url, init } = call(0);
    expect(url).toBe(`https://h/api/r1/view-studio/import/plan?mode=overwrite&publish=false&asset=${A1}%3A${T1}&asset=${A2}%3A${A2}`);
    expect(new URL(url).searchParams.getAll('asset')).toEqual([`${A1}:${T1}`, `${A2}:${A2}`]);
    expect(init.body).toBe(file);
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/zip');
    await api.importBundle(file, { mode: 'skip', publish: true });
    expect(call(1).url).toBe('https://h/api/r1/view-studio/import?mode=skip&publish=true');
    expect(call(1).init.body).toBe(file);
  });

  it('a refused import keeps the plan lists of its body', async () => {
    const { api } = client(() => response(409, JSON.stringify({ error: 'CONFLICT', message: 'conflicts', details: [{ path: 'view:home', message: 'exists' }],
      items: [{ kind: 'view', name: 'home', action: 'CONFLICT' }], problems: [{ severity: 'error', kind: 'view', ref: 'home', message: 'differs' }] })));
    const e = await api.importBundle(new Blob(['x'])).catch((x: unknown) => x) as ApiError;
    expect(e.status).toBe(409);
    const f = importFailureOf(e, 'import');
    expect(f.items).toEqual([{ kind: 'view', name: 'home', action: 'CONFLICT' }]);
    expect(f.problems).toHaveLength(1);
    expect(f.message).toContain('conflict');
  });

  it('deletes send force=true only when forced; states keep the revision; menus by name and the unsaved preview', async () => {
    const { api, call } = client(() => response(204, null));
    await api.deleteView('v1');
    await api.deleteView('v1', true);
    await api.deleteWidget('w1', true);
    await api.deleteLibrary('l1', true);
    await api.deleteMenu('m1', true);
    await api.deleteTheme('t1', 3, true);
    await api.deleteState('s1', 4, true);
    await api.deleteState('s1', 4);
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((i) => call(i).url.replace('https://h/api/r1/view-studio', ''))).toEqual([
      '/views/v1', '/views/v1?force=true', '/widgets/w1?force=true', '/libraries/l1?force=true', '/menus/m1?force=true',
      '/themes/t1?revision=3&force=true', '/states/s1?revision=4&force=true', '/states/s1?revision=4',
    ]);
    const m = client(() => response(200, '{"name":"x","items":[]}'));
    await m.api.menuByName('main nav');
    expect(m.call(0).url).toBe('https://h/api/r1/view-studio/menus/by-name/main%20nav');
    await m.api.previewUnsavedMenu({ menu: { name: 'x', items: [] }, roles: ['read'], superUser: false });
    expect(m.call(1).url).toBe('https://h/api/r1/view-studio/menus/preview');
    expect(JSON.parse(m.call(1).init.body as string)).toEqual({ menu: { name: 'x', items: [] }, roles: ['read'], superUser: false });
  });

  it('assets: by ids and by name through the platform asset query, without attributes', async () => {
    const { api, call } = client(() => response(200, JSON.stringify([{ id: A1, name: 'Pump 1', type: 'ThingAsset', attributes: {} }, { bogus: 1 }])));
    expect(await api.assetsByIds([A1])).toEqual([{ id: A1, name: 'Pump 1', type: 'ThingAsset' }]);
    expect(call(0).url).toBe('https://h/api/r1/asset/query');
    expect(JSON.parse(call(0).init.body as string)).toEqual({ ids: [A1], select: { attributes: [] } });
    await api.findAssets('pump', 20);
    expect(JSON.parse(call(1).init.body as string)).toEqual({ select: { attributes: [] }, limit: 20,
      names: [{ predicateType: 'string', match: 'CONTAINS', value: 'pump', caseSensitive: false }] });
    expect(await api.assetsByIds([])).toEqual([]);
  });

  it('helpers: importQuery, attachmentName, inUseOf', () => {
    expect(importQuery({})).toBe('');
    expect(importQuery({ assets: { [A1]: '' } })).toBe('');
    expect(attachmentName('attachment; filename="../x/b.vsbundle.zip"')).toBe('b.vsbundle.zip');
    expect(attachmentName("attachment; filename*=UTF-8''a%20b.zip")).toBe('a b.zip');
    expect(attachmentName(null)).toBeUndefined();
    const e = new ApiError(409, 'IN_USE', 'View is used', [{ path: 'home', message: 'x' }], {
      usedBy: [{ kind: 'menu', id: 'm1', name: 'main', displayName: 'Main', role: 'navigation', paths: ['items[0]'] }, { junk: true }], count: 60,
    });
    expect(inUseOf(e)).toEqual({ count: 60, users: [{ kind: 'menu', id: 'm1', name: 'main', displayName: 'Main', role: 'navigation', paths: ['items[0]'] }] });
    expect(inUseOf(new ApiError(409, 'IN_USE', 'x', [{ path: 'a', message: '' }]))).toEqual({ count: 1, users: [{ kind: '', name: 'a' }] });
    expect(inUseOf(new ApiError(409, 'CONFLICT', 'built-in'))).toBeUndefined();
    expect(inUseOf(new Error('x'))).toBeUndefined();
  });
});

describe('packaging helpers', () => {
  it('group by kind in the fixed order, bundle names, actions, mapping, zip files, built-in states', () => {
    expect(groupByKind([{ kind: 'asset' }, { kind: 'widget' }, { kind: 'view' }, { kind: 'widget' }]).map(([k, l]) => [k, l.length]))
      .toEqual([['view', 1], ['widget', 2], ['asset', 1]]);
    expect(defaultBundleName([{ kind: 'view', name: 'home' }])).toBe('home');
    expect(defaultBundleName([{ kind: 'view', name: 'home' }, { kind: 'menu', name: 'main' }])).toBe('view-studio-bundle');
    expect(['CREATE', 'UPDATE', 'SKIP', 'SAME', 'MERGE', 'CONFLICT', 'FORBIDDEN'].map((a) => actionInfo({ action: a, kind: 'view' }).tone))
      .toEqual(['good', 'info', 'muted', 'muted', 'info', 'bad', 'bad']);
    expect(cleanMapping({ [A1]: T1, [A2]: 'nope', other: T1 }, [A1, A2])).toEqual({ [A1]: T1 });
    expect(isZipFile({ name: 'b.ZIP', type: '' })).toBe(true);
    expect(isZipFile({ name: 'b.json', type: 'application/json' })).toBe(false);
    expect(builtinState({ name: 'a', version: 3, present: true, presentVersion: 3 })).toBe('present');
    expect(builtinState({ name: 'a', version: 3, present: true, presentVersion: 2 })).toBe('older');
    expect(builtinState({ name: 'a', version: 8, present: false, presentAfterImport: true })).toBe('after');
    expect(builtinState({ name: 'a', version: 8, present: false, presentAfterImport: false, missingAfterImport: ['echarts'] })).toBe('missing');
    expect(usageHref({ kind: 'view', name: 'home' })).toBe('#/views/home/edit');
    expect(usageHref({ kind: 'menu', name: 'main' })).toBe('#/views/menus/main');
    expect(usageHref({ kind: 'widget', name: 'card', id: 'w-1' })).toBe('#/widgets/w-1');
    expect(usageHref({ kind: 'theme', name: 'dark' })).toBe('#/views/themes/dark');
    expect(usageHref({ kind: 'state', name: 'level' })).toBe('#/views/states/level');
    expect(usageHref({ kind: 'asset', name: A1 })).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------------------------
// An in-memory packaging API

interface Deferred<T> { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void }
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

class FakePackaging {
  readonly calls: Array<[string, unknown]> = [];
  assets: AssetInfo[] = [{ id: A1, name: 'Pump 1' }, { id: T1, name: 'Tank 1' }];
  exportPlanAnswer: ExportPlan = {
    items: [
      { kind: 'view', name: 'home', sizeBytes: 2048 },
      { kind: 'widget', name: 'data-table', sizeBytes: 0, builtin: true },
      { kind: 'widget', name: 'card', sizeBytes: 1024 },
      { kind: 'library', name: 'echarts@5.5.0', sizeBytes: 900000 },
      { kind: 'localization', name: 'default', sizeBytes: 100 },
    ],
    requires: { builtins: [{ name: 'echarts-chart', version: 8, libraries: ['echarts@5.5.0'] }], assets: [{ id: A1, usedBy: ['home'] }, { id: A2, usedBy: ['home'] }], roles: ['read'] },
    problems: [{ kind: 'widget', ref: 'draft-only', message: 'was never published; not packed' }],
    totalBytes: 903172,
  };
  importPlanAnswer: (options: ImportOptions) => ImportPlan | Promise<ImportPlan> = (options) => importPlan(options);
  importAnswer: (options: ImportOptions) => ImportPlan | Promise<ImportPlan> = (options) => ({ ...importPlan(options), imported: true });
  usageAnswer: UsageAnswer = { target: { kind: 'view', ref: 'home', exists: true }, usedBy: [], count: 0 };

  readonly api: PackagingApi = {
    exportPlan: async (body) => { this.calls.push(['exportPlan', body]); return structuredClone(this.exportPlanAnswer); },
    exportBundle: async (body) => {
      this.calls.push(['exportBundle', body]);
      return { blob: new Blob([new Uint8Array([0x50, 0x4b])], { type: 'application/zip' }), fileName: `${body.name ?? 'view-studio-bundle'}.vsbundle.zip` };
    },
    importPlan: async (file, options) => { this.calls.push(['importPlan', { file: (file as File).name, ...options }]); return this.importPlanAnswer(options ?? {}); },
    importBundle: async (file, options) => { this.calls.push(['importBundle', { file: (file as File).name, ...options }]); return this.importAnswer(options ?? {}); },
    usage: async (kind, ref) => { this.calls.push(['usage', `${kind}:${ref}`]); return structuredClone(this.usageAnswer); },
    dependencies: async () => ({ root: { kind: 'view', name: 'home' }, items: [], missingCount: 0 }),
    listViews: async () => [
      { id: 'v1', realm: 'r', name: 'home', displayName: 'Home', viewType: 'PAGE', version: 1, status: 'PUBLISHED', revision: 1, hasPreview: false, createdAt: '', updatedAt: '' },
      { id: 'v2', realm: 'r', name: 'frame', displayName: 'Frame', viewType: 'LAYOUT', version: 0, status: 'DRAFT', revision: 1, hasPreview: false, createdAt: '', updatedAt: '' },
    ],
    listMenus: async () => [{ id: 'm1', name: 'main', label: 'Main menu' }],
    assetsByIds: async (ids) => { this.calls.push(['assetsByIds', [...ids]]); return this.assets.filter((a) => ids.includes(a.id)); },
    findAssets: async (text) => { this.calls.push(['findAssets', text]); return this.assets.filter((a) => a.name.toLowerCase().includes(text.toLowerCase())); },
  };

  callsOf(name: string): unknown[] {
    return this.calls.filter(([n]) => n === name).map(([, a]) => a);
  }
}

function importPlan(options: ImportOptions): ImportPlan {
  const mode = options.mode ?? 'skip';
  return {
    bundle: { formatVersion: 1, createdAt: '2026-12-15T10:00:00Z', generator: { name: 'view-studio', version: '1.0' } },
    items: [
      { kind: 'library', name: 'echarts@5.5.0', action: 'FORBIDDEN' },
      { kind: 'widget', name: 'card', action: 'CREATE' },
      { kind: 'theme', name: 'dark', action: mode === 'overwrite' ? 'UPDATE' : mode === 'fail' ? 'CONFLICT' : 'SKIP', existing: { id: 't', revision: 2 } },
      { kind: 'state', name: 'level', action: 'SAME', existing: { id: 's', revision: 1 } },
      { kind: 'localization', name: 'tr', action: 'MERGE', added: 3, changed: 1, same: 0, kept: 2 },
      { kind: 'view', name: 'home', action: 'CREATE', publish: options.publish !== false },
      { kind: 'view', name: 'frame', action: 'UPDATE', publish: false },
    ],
    requires: {
      builtins: [
        { name: 'data-table', version: 3, libraries: [], present: true, presentVersion: 3, presentAfterImport: true, librariesAfterImport: [], missingAfterImport: [] },
        { name: 'echarts-chart', version: 8, libraries: ['echarts@5.5.0'], present: false, presentVersion: null, presentAfterImport: false, librariesAfterImport: [], missingAfterImport: ['echarts'] },
        { name: 'gauge', version: 2, libraries: ['gauge-lib@1.0.0'], present: false, presentAfterImport: true, librariesAfterImport: ['gauge-lib@1.0.0'], missingAfterImport: [] },
      ],
      assets: [{ id: A1, usedBy: ['home'], ...(options.assets?.[A1] ? { mappedTo: options.assets[A1] } : {}) }, { id: A2, usedBy: ['frame'] }],
      roles: ['read'],
    },
    problems: [{ severity: 'warning', kind: 'view', ref: 'frame', path: 'content.UI', message: 'stays DRAFT' }],
    canImport: true,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Where used

describe('<vs-where-used>', () => {
  async function mount(fake: FakePackaging, kind = 'view', ref = 'home', count?: number): Promise<VsWhereUsed> {
    const e = document.createElement('vs-where-used') as VsWhereUsed;
    e.api = fake.api;
    e.kind = kind;
    e.ref = ref;
    if (count !== undefined) e.count = count;
    document.body.append(e);
    await settle(e);
    return e;
  }

  it('loads GET /usage on demand and links each user to its editor', async () => {
    const fake = new FakePackaging();
    fake.usageAnswer = { target: { kind: 'state', ref: 'level', exists: true }, count: 4, usedBy: [
      { kind: 'view', id: 'v1', name: 'home', displayName: 'Home', viewType: 'PAGE', status: 'DRAFT', role: 'state', paths: ['content.UI'] },
      { kind: 'menu', id: 'm1', name: 'main', displayName: 'Main', role: 'menu' },
      { kind: 'widget', id: 'w-9', name: 'card', displayName: 'Card', builtin: true, role: 'dependency' },
      { kind: 'theme', name: 'dark', displayName: 'Dark', role: 'theme' },
    ] };
    const e = await mount(fake, 'state', 'level', 4);
    expect(fake.callsOf('usage')).toEqual([]);
    expect($(e, '[data-action=where-used]').textContent).toContain('Where used (4)');
    $(e, '[data-action=where-used]').click();
    await until(() => !!e.shadowRoot?.querySelector('[data-used-by]'), 2000, 'the list');
    expect(fake.callsOf('usage')).toEqual(['state:level']);
    expect($$(e, '[data-used-by] li a').map((a) => a.getAttribute('href'))).toEqual(['#/views/home/edit', '#/views/menus/main', '#/widgets/w-9', '#/views/themes/dark']);
    expect($(e, '[data-user=home]').textContent).toContain('Draft');
    expect($(e, '[data-user=card]').textContent).toContain('Built-in');
    const nav = vi.fn();
    e.addEventListener('vs-usage-navigate', nav);
    const link = $<HTMLAnchorElement>(e, '[data-user=home] a');
    link.addEventListener('click', (ev) => ev.preventDefault());
    link.click();
    expect(nav).toHaveBeenCalledTimes(1);
  });

  it('auto loads; says when nothing uses it; reports errors with a retry; a new target drops the old answer', async () => {
    const fake = new FakePackaging();
    const e = document.createElement('vs-where-used') as VsWhereUsed;
    e.api = fake.api;
    e.kind = 'view';
    e.ref = 'home';
    e.auto = true;
    document.body.append(e);
    await until(() => !!e.shadowRoot?.querySelector('[data-usage-count]'), 2000, 'the answer');
    expect($(e, '[data-usage-count]').textContent).toContain('Nothing in this realm uses it.');
    fake.api.usage = async () => { throw new ApiError(500, 'HTTP_500', 'boom'); };
    e.ref = 'other';
    await until(() => !!e.shadowRoot?.querySelector('[data-usage-error]'), 2000, 'the error');
    expect($(e, '[data-usage-error]').textContent).toContain('boom');
    const none = document.createElement('vs-where-used') as VsWhereUsed;
    none.kind = 'view';
    none.ref = 'x';
    none.auto = true;
    document.body.append(none);
    await settle(none);
    expect($(none, '[data-usage-error]').textContent).toContain('not available');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Export dialog

describe('<vs-export-dialog>', () => {
  async function mount(fake: FakePackaging, roots: ExportRequest['roots'] = []): Promise<VsExportDialog> {
    const e = document.createElement('vs-export-dialog') as VsExportDialog;
    e.api = fake.api;
    e.roots = roots;
    e.planDelay = 0;
    e.label = (x) => x.replace('[[t]]', 'T');
    document.body.append(e);
    await settle(e);
    return e;
  }

  it('a row pre-selects its root; the plan is a tree by kind with sizes, built-ins not packed, problems, assets by name', async () => {
    const fake = new FakePackaging();
    const e = await mount(fake, [{ kind: 'view', name: 'home' }]);
    await until(() => !!e.shadowRoot?.querySelector('[data-plan]'), 2000, 'the plan');
    await settle(e);
    expect(fake.callsOf('exportPlan')).toEqual([{ roots: [{ kind: 'view', name: 'home' }], includeDependencies: true, localization: 'used', name: 'home' }]);
    expect($$(e, '[data-group]').map((g) => g.getAttribute('data-group'))).toEqual(['view', 'widget', 'library', 'localization']);
    expect($(e, '[data-item="widget:data-table"]').textContent).toContain('not packed');
    expect($(e, '[data-item="view:home"]').textContent).toContain('2.0 KiB');
    expect($(e, '[data-problems]').textContent).toContain('draft-only');
    expect($(e, '[data-builtin=echarts-chart]').textContent).toContain('echarts@5.5.0');
    await until(() => $(e, `[data-asset=${A1}]`).textContent?.includes('Pump 1') === true, 2000, 'the asset name');
    expect($(e, `[data-asset=${A2}]`).textContent).toContain('not readable');
    expect(fake.callsOf('assetsByIds')).toEqual([[A1, A2]]);
    expect($(e, '[data-roles]').textContent).toContain('read');
    // The chooser: the pre-selected view is checked, the menu is offered.
    expect($<HTMLInputElement>(e, '[data-root="view:home"] input').checked).toBe(true);
    expect($<HTMLInputElement>(e, '[data-root="menu:main"] input').checked).toBe(false);
  });

  it('choosing roots and options plans again; search filters; Download saves the Blob; an invalid name blocks it', async () => {
    const fake = new FakePackaging();
    const e = await mount(fake);
    await until(() => $$(e, '[data-root]').length === 3, 2000, 'the chooser');
    expect($(e, '[data-plan-empty]')).toBeTruthy();
    expect($<HTMLButtonElement>(e, '[data-action=download]').disabled).toBe(true);
    const search = $<HTMLInputElement>(e, 'input[type=search]');
    search.value = 'main';
    search.dispatchEvent(new Event('input'));
    await settle(e);
    expect($$(e, '[data-root]').map((r) => r.getAttribute('data-root'))).toEqual(['menu:main']);
    const box = $<HTMLInputElement>(e, '[data-root="menu:main"] input');
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    await until(() => fake.callsOf('exportPlan').length === 1, 2000, 'the plan');
    expect(fake.callsOf('exportPlan')[0]).toMatchObject({ roots: [{ kind: 'menu', name: 'main' }], name: 'main' });
    const deps = $<HTMLInputElement>(e, '[data-option=deps]');
    deps.checked = false;
    deps.dispatchEvent(new Event('change'));
    const all = $<HTMLInputElement>(e, 'input[name=ex-loc][value=all]');
    all.checked = true;
    all.dispatchEvent(new Event('change'));
    await until(() => fake.callsOf('exportPlan').length >= 2, 2000, 'the second plan');
    await settle(e);
    expect(fake.callsOf('exportPlan').at(-1)).toMatchObject({ includeDependencies: false, localization: 'all' });

    const name = $<HTMLInputElement>(e, '#ex-name');
    name.value = 'Bad Name';
    name.dispatchEvent(new Event('input'));
    await settle(e);
    expect($<HTMLButtonElement>(e, '[data-action=download]').disabled).toBe(true);
    expect(name.getAttribute('aria-invalid')).toBe('true');
    name.value = 'my-bundle';
    name.dispatchEvent(new Event('input'));
    await settle(e);
    const save = vi.fn();
    e.save = save;
    $<HTMLButtonElement>(e, '[data-action=download]').click();
    await until(() => save.mock.calls.length === 1, 2000, 'the download');
    expect(fake.callsOf('exportBundle')).toEqual([{ roots: [{ kind: 'menu', name: 'main' }], includeDependencies: false, localization: 'all', name: 'my-bundle' }]);
    expect(save.mock.calls[0]?.[0]).toBeInstanceOf(Blob);
    expect(save.mock.calls[0]?.[1]).toBe('my-bundle.vsbundle.zip');
  });

  it('only the newest plan answer is shown', async () => {
    const fake = new FakePackaging();
    const first = deferred<ExportPlan>();
    const answers = [first.promise];
    const plain = fake.api.exportPlan;
    fake.api.exportPlan = async (body) => (answers.shift() ?? plain(body));
    const e = await mount(fake, [{ kind: 'view', name: 'home' }]);
    // The first plan hangs; a change asks again and is answered.
    const deps = $<HTMLInputElement>(e, '[data-option=deps]');
    deps.checked = false;
    deps.dispatchEvent(new Event('change'));
    await until(() => !!e.plan, 2000, 'the second plan');
    first.resolve({ ...fake.exportPlanAnswer, totalBytes: 1, items: [] });
    await settle(e);
    expect(e.plan?.totalBytes).toBe(903172);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Import dialog

describe('<vs-import-dialog>', () => {
  const zip = (name = 'bundle.vsbundle.zip'): File => new File([new Uint8Array([0x50, 0x4b, 3, 4])], name, { type: 'application/zip' });

  async function mount(fake: FakePackaging): Promise<VsImportDialog> {
    const e = document.createElement('vs-import-dialog') as VsImportDialog;
    e.api = fake.api;
    e.planDelay = 0;
    document.body.append(e);
    await settle(e);
    return e;
  }

  async function planned(fake = new FakePackaging()): Promise<{ e: VsImportDialog; fake: FakePackaging }> {
    const e = await mount(fake);
    e.chooseFile(zip());
    await until(() => e.planStatus === 'ready' && fake.callsOf('importPlan').length >= 2, 2000, 'the plans');
    await settle(e);
    return { e, fake };
  }

  it('refuses a file that is not a .zip, without a request', async () => {
    const fake = new FakePackaging();
    const e = await mount(fake);
    e.chooseFile(new File(['{}'], 'texts.json', { type: 'application/json' }));
    await settle(e);
    expect($(e, '[data-file-error]').textContent).toContain('"texts.json" is not a bundle');
    expect(fake.callsOf('importPlan')).toEqual([]);
    expect($<HTMLButtonElement>(e, '[data-action=import]').disabled).toBe(true);
  });

  it('plans the raw file; shows every action in words and colour, the built-ins now and after, problems; pre-maps known assets', async () => {
    const { e, fake } = await planned();
    // The first plan without mappings; A1 exists here, so it is mapped to itself and planned again.
    expect(fake.callsOf('importPlan')[0]).toEqual({ file: 'bundle.vsbundle.zip', mode: 'skip', publish: true, assets: {} });
    expect(fake.callsOf('importPlan')[1]).toEqual({ file: 'bundle.vsbundle.zip', mode: 'skip', publish: true, assets: { [A1]: A1 } });
    const row = (k: string): HTMLElement => $(e, `[data-item="${k}"]`);
    expect(row('widget:card').textContent).toContain('New');
    expect(row('theme:dark').textContent).toContain('Skip');
    expect(row('state:level').textContent).toContain('Same');
    expect(row('localization:tr').textContent).toContain('3 added, 1 changed, 2 kept');
    expect(row('library:echarts@5.5.0').textContent).toContain('Not allowed');
    expect(row('library:echarts@5.5.0').textContent).toContain('write:admin');
    expect($(row('library:echarts@5.5.0'), '.chip').getAttribute('data-tone')).toBe('bad');
    expect($(row('widget:card'), '.chip').getAttribute('data-tone')).toBe('good');
    expect(row('view:home').textContent).toContain('Will be published.');
    expect(row('view:frame').textContent).toContain('Stays a draft.');
    expect($$(e, '[data-group]').map((g) => g.getAttribute('data-group'))).toEqual(['view', 'widget', 'library', 'theme', 'state', 'localization']);
    expect($(e, '[data-builtin=data-table]').getAttribute('data-state')).toBe('present');
    expect($(e, '[data-builtin=gauge]').getAttribute('data-state')).toBe('after');
    expect($(e, '[data-builtin=gauge]').textContent).toContain('gauge-lib@1.0.0');
    expect($(e, '[data-builtin=echarts-chart]').getAttribute('data-state')).toBe('missing');
    expect($(e, '[data-builtin=echarts-chart]').textContent).toContain('echarts');
    expect($(e, `tr[data-asset=${A1}] [data-same]`).textContent).toContain('Pump 1');
    expect(e.shadowRoot?.querySelector(`tr[data-asset=${A2}] [data-unmapped]`)).not.toBeNull();
    expect($(e, '[data-problems]').textContent).toContain('stays DRAFT');
    expect($<HTMLButtonElement>(e, '[data-action=import]').disabled).toBe(false);
  });

  it('a mode change plans again with that mode; an asset mapping goes into the query; Import waits for the plan', async () => {
    const { e, fake } = await planned();
    const mode = $<HTMLSelectElement>(e, '[data-option=mode]');
    mode.value = 'overwrite';
    mode.dispatchEvent(new Event('change'));
    expect(e.planStatus).toBe('loading');
    await settle(e);
    expect($<HTMLButtonElement>(e, '[data-action=import]').disabled).toBe(e.planStatus !== 'ready');
    await until(() => e.planStatus === 'ready', 2000, 'the new plan');
    await settle(e);
    expect(fake.callsOf('importPlan').at(-1)).toMatchObject({ mode: 'overwrite' });
    expect($(e, '[data-item="theme:dark"]').textContent).toContain('Overwrite');
    const publish = $<HTMLInputElement>(e, '[data-option=publish]');
    publish.checked = false;
    publish.dispatchEvent(new Event('change'));
    await until(() => (fake.callsOf('importPlan').at(-1) as ImportOptions).publish === false, 2000, 'publish false');
    const picker = $(e, `tr[data-asset=${A2}] vs-asset-picker`);
    picker.dispatchEvent(new CustomEvent('vs-asset-change', { detail: { value: T1 }, bubbles: true, composed: true }));
    await until(() => JSON.stringify((fake.callsOf('importPlan').at(-1) as ImportOptions).assets) === JSON.stringify({ [A1]: A1, [A2]: T1 }), 2000, 'the mapping');
    await until(() => e.planStatus === 'ready', 2000, 'the plan');
    await settle(e);
    expect($(e, `tr[data-asset=${A2}]`).textContent).toContain('Tank 1');
  });

  it('the asset picker searches by name and sends a chosen id', async () => {
    const { e, fake } = await planned();
    const picker = $(e, `tr[data-asset=${A2}] vs-asset-picker`) as HTMLElement & { searchDelay: number; updateComplete: Promise<unknown> };
    picker.searchDelay = 0;
    const changed = vi.fn();
    picker.addEventListener('vs-asset-change', changed);
    const input = $<HTMLInputElement>(picker, 'input');
    input.value = 'tank';
    input.dispatchEvent(new Event('input'));
    await until(() => $$(picker, 'datalist option').length === 1, 2000, 'the suggestions');
    expect(fake.callsOf('findAssets')).toEqual(['tank']);
    expect(changed).not.toHaveBeenCalled();
    input.value = T1;
    input.dispatchEvent(new Event('input'));
    expect(changed.mock.calls[0]?.[0].detail).toEqual({ value: T1 });
  });

  it('Import is disabled while canImport is false; an older plan answer never replaces a newer one', async () => {
    const fake = new FakePackaging();
    const slow = deferred<ImportPlan>();
    let n = 0;
    fake.importPlanAnswer = (options) => {
      n++;
      if (n === 1) return slow.promise;
      return { ...importPlan(options), canImport: false };
    };
    fake.assets = [];
    const e = await mount(fake);
    e.chooseFile(zip());
    await settle(e);
    const mode = $<HTMLSelectElement>(e, '[data-option=mode]');
    mode.value = 'fail';
    mode.dispatchEvent(new Event('change'));
    await until(() => e.planStatus === 'ready', 2000, 'the second plan');
    slow.resolve(importPlan({ mode: 'skip' }));
    await settle(e);
    expect($(e, '[data-item="theme:dark"]').textContent).toContain('Conflict');
    expect(e.plan?.canImport).toBe(false);
    expect($<HTMLButtonElement>(e, '[data-action=import]').disabled).toBe(true);
    expect($(e, '[data-blocked]').textContent).toContain('cannot be imported');
  });

  it('imports once (a second press does nothing), shows the result with links to the views, and tells the host', async () => {
    const fake = new FakePackaging();
    const done = deferred<ImportPlan>();
    fake.importAnswer = () => done.promise;
    const { e } = await planned(fake);
    const imported = vi.fn();
    e.addEventListener('vs-imported', imported);
    $<HTMLButtonElement>(e, '[data-action=import]').click();
    await settle(e);
    $<HTMLButtonElement>(e, '[data-action=import]').click();
    void e.runImport();
    done.resolve({ ...importPlan({ mode: 'skip', publish: true }), imported: true });
    await until(() => !!e.shadowRoot?.querySelector('[data-result]'), 2000, 'the result');
    expect(fake.callsOf('importBundle')).toHaveLength(1);
    expect(fake.callsOf('importBundle')[0]).toEqual({ file: 'bundle.vsbundle.zip', mode: 'skip', publish: true, assets: { [A1]: A1 } });
    expect(imported).toHaveBeenCalledTimes(1);
    expect($$(e, '[data-imported-views] a').map((a) => a.getAttribute('href'))).toEqual(['#/views/home/edit', '#/views/frame/edit']);
    expect($(e, '[data-count=CREATE]').textContent).toContain('New: 2');
    expect(e.shadowRoot?.querySelector('[data-action=import]')).toBeNull();
  });

  it.each([
    [409, 'CONFLICT', 'Some objects conflict with this realm'],
    [403, 'FORBIDDEN', 'widgets and libraries need the write:admin role'],
    [400, 'VALIDATION_FAILED', 'The bundle was refused'],
  ])('a refused import (%i) explains itself and shows the lists of its body', async (status, error, text) => {
    const fake = new FakePackaging();
    fake.importAnswer = () => { throw new ApiError(status, error, 'refused', [{ path: 'view:home', message: 'x' }], {
      error, items: [{ kind: 'view', name: 'home', action: 'CONFLICT' }], problems: [{ severity: 'error', kind: 'view', ref: 'home', message: 'differs here' }],
    }); };
    const { e } = await planned(fake);
    $<HTMLButtonElement>(e, '[data-action=import]').click();
    await until(() => !!e.shadowRoot?.querySelector('[data-import-error]'), 2000, 'the error');
    expect($(e, '[data-import-error]').textContent).toContain(text);
    expect($(e, '[data-item="view:home"]').textContent).toContain('Conflict');
    expect($(e, '[data-problems]').textContent).toContain('differs here');
    expect($<HTMLButtonElement>(e, '[data-action=import]').disabled).toBe(true);
  });

  it.each([
    [400, 'This file is not a View Studio bundle'],
    [413, 'The bundle is too large'],
  ])('a plan answered %i says so', async (status, text) => {
    const fake = new FakePackaging();
    fake.importPlanAnswer = () => { throw new ApiError(status, status === 413 ? 'TOO_LARGE' : 'VALIDATION_FAILED', 'nope'); };
    const e = await mount(fake);
    e.chooseFile(zip());
    await until(() => !!e.shadowRoot?.querySelector('[data-import-error]'), 2000, 'the error');
    expect($(e, '[data-import-error]').textContent).toContain(text);
    expect($<HTMLButtonElement>(e, '[data-action=import]').disabled).toBe(true);
  });

  it('a drop takes the file; Cancel closes the dialog', async () => {
    const fake = new FakePackaging();
    const e = await mount(fake);
    const drop = new Event('drop', { cancelable: true }) as Event & { dataTransfer: unknown };
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [zip('dropped.zip')] } });
    $(e, '[data-drop]').dispatchEvent(drop);
    await until(() => fake.callsOf('importPlan').length >= 1, 2000, 'the plan');
    expect(fake.callsOf('importPlan')[0]).toMatchObject({ file: 'dropped.zip' });
    const closed = vi.fn();
    e.addEventListener('vs-dialog-closed', closed);
    $<HTMLButtonElement>(e, '[data-action=close]').click();
    await settle(e);
    expect(closed).toHaveBeenCalled();
  });
});

describe('packaging dialogs on a target realm', () => {
  it('the titles name the realm the dialog works on', async () => {
    const ex = document.createElement('vs-export-dialog') as VsExportDialog;
    ex.api = new FakePackaging().api;
    ex.planDelay = 0;
    ex.realm = 'tenant-a';
    document.body.append(ex);
    await settle(ex);
    expect($(ex, '#ex-title').textContent).toBe('Export from realm tenant-a');
    const im = document.createElement('vs-import-dialog') as VsImportDialog;
    im.api = new FakePackaging().api;
    im.planDelay = 0;
    im.realm = 'tenant-a';
    document.body.append(im);
    await settle(im);
    expect($(im, '#im-title').textContent).toBe('Import into realm tenant-a');
    im.realm = '';
    await settle(im);
    expect($(im, '#im-title').textContent).toBe('Import a bundle');
  });
});
