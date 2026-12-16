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
 * `<vs-widget-studio>` against a fake API that stores manifests like the server (jsonb member order). Monaco is not
 * loaded in tests: the editor falls back to its text area, which keeps the same documents and dirty state.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient } from '../src/core/api.js';
import type { Session } from '../src/core/session.js';
import { DEFAULT_LIMITS, type ImportMap, type Widget, type WidgetSources } from '../src/core/types.js';
import type { VsCodeEditor } from '../src/editor/code-editor.js';
import type { LibraryContext } from '../src/pages/library-context.js';
import type { ConsoleEntry } from '../src/pages/test-console.js';
import type { VsWidgetStudio } from '../src/pages/widget-studio.js';
import { jsonbOrder } from './jsonb.js';

vi.mock('../src/editor/monaco-setup.js', () => {
  throw new Error('Monaco is not loaded in unit tests');
});

// The real controller with a frame stand-in (happy-dom does not load sandbox.html).
vi.mock('../src/sandbox/preview-controller.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/sandbox/preview-controller.js')>();
  class QuietPreview extends real.PreviewController {
    constructor(options: ConstructorParameters<typeof real.PreviewController>[0]) {
      super({ ...options, createFrame: (_url, doc) => ({ element: doc.createElement('div'), window: () => null, post: () => undefined }) });
    }
  }
  return { ...real, PreviewController: QuietPreview };
});

await import('../src/view-studio.js');
// A lazily loaded chunk in the bundle (src/lazy.ts): loaded here up front.
await import('../src/pages/studio-elements.js');

const ID = '0b9c6a3e-1111-4c2d-9e0f-123456789abc';
const CLONE_ID = '0b9c6a3e-2222-4c2d-9e0f-123456789abc';
const CODE = "export default class Card {\n  mount(root) { root.textContent = 'x'; }\n}\n";
const MANIFEST = {
  name: 'my-card', displayName: 'My card', category: 'Cards',
  properties: { value: { baseType: 'NUMBER', defaultValue: 0 }, label: { baseType: 'STRING', defaultValue: 'L' } },
  events: [], services: [],
};

/** A server in memory: drafts and published sides as the REST API returns them, manifests in jsonb order. */
class FakeServer {
  widget: Widget;
  saves: Array<{ code: string; manifest: unknown; displayName?: string }> = [];
  clones: Array<{ id: string; name: string; displayName?: string }> = [];
  constructor() {
    this.widget = {
      id: ID, realm: 'master', name: 'my-card', displayName: 'My card', category: 'Cards', isBuiltin: false,
      isContainer: false, version: 0, status: 'DRAFT', dependencies: [], revision: 1, hasDraft: true,
      createdAt: '2026-12-15T10:00:00Z', updatedAt: '2026-12-15T10:00:00Z',
      draft: { code: CODE, css: '', manifest: jsonbOrder(MANIFEST) },
    };
  }
  private copy(): Widget { return JSON.parse(JSON.stringify(this.widget)) as Widget; }
  readonly api = {
    listWidgets: async () => {
      const { draft: _d, published: _p, ...summary } = this.copy();
      return [summary];
    },
    getWidget: async () => this.copy(),
    saveDraft: async (_id: string, body: { revision: number; displayName?: string; code?: string; css?: string; manifest?: unknown }) => {
      if (body.revision !== this.widget.revision) throw new Error('stale');
      this.saves.push({ code: body.code ?? '', manifest: body.manifest, ...(body.displayName !== undefined ? { displayName: body.displayName } : {}) });
      if (body.displayName !== undefined) this.widget.displayName = body.displayName;
      this.widget.draft = { code: body.code ?? '', css: body.css ?? '', manifest: jsonbOrder(body.manifest) } as WidgetSources;
      this.widget.revision++;
      return this.copy();
    },
    publishWidget: async (_id: string, revision: number) => {
      if (revision !== this.widget.revision) throw new Error('stale');
      this.widget.version++;
      this.widget.status = 'PUBLISHED';
      this.widget.revision++;
      this.widget.published = { ...(this.widget.draft as WidgetSources) };
      return this.copy();
    },
    /** As POST /widgets/{id}/clone: manifest.name and (when given) manifest.displayName rewritten; the clone replaces the widget. */
    cloneWidget: async (id: string, name: string, displayName?: string) => {
      this.clones.push({ id, name, ...(displayName !== undefined ? { displayName } : {}) });
      const src = this.widget.draft as WidgetSources;
      const manifest = { ...(src.manifest as Record<string, unknown>), name, ...(displayName !== undefined ? { displayName } : {}) };
      this.widget = {
        ...this.widget, id: CLONE_ID, name, displayName: displayName ?? this.widget.displayName, version: 0, status: 'DRAFT',
        revision: 1, draft: { code: src.code, css: src.css, manifest: jsonbOrder(manifest) },
      };
      delete this.widget.published;
      return this.copy();
    },
  };
}

const libraries = {
  importMap: async (): Promise<ImportMap> => ({ imports: {}, styles: {}, scripts: {} }),
  sourcesFor: async () => ({ imports: {}, styles: {}, scripts: {} }),
  invalidate: () => undefined,
} as unknown as LibraryContext;

const session = {
  realm: 'master', apiBase: 'https://h/api/master/view-studio', managerApiBase: 'https://h/api/master',
  getToken: async () => 't', username: 'admin', roles: [], locale: 'en', logout: () => undefined,
  can: { read: true, writeViews: true, writeWidgets: true }, limits: DEFAULT_LIMITS,
} as unknown as Session;

const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function settle(studio: VsWidgetStudio): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await tick(5);
    await studio.updateComplete;
  }
}

describe('Widget Studio', () => {
  let server: FakeServer;
  let studio: VsWidgetStudio;
  const editor = (): VsCodeEditor => studio.shadowRoot?.querySelector('vs-code-editor') as VsCodeEditor;
  const save = (): Promise<boolean> => (studio as unknown as { save(): Promise<boolean> }).save();
  const publish = (): Promise<void> => (studio as unknown as { publish(): Promise<void> }).publish();

  beforeEach(async () => {
    server = new FakeServer();
    studio = document.createElement('vs-widget-studio') as VsWidgetStudio;
    studio.session = session;
    studio.api = server.api as unknown as ApiClient;
    studio.libraries = libraries;
    document.body.append(studio);
    await settle(studio);
    await studio.open(ID);
    await settle(studio);
  });

  afterEach(() => {
    studio.remove();
  });

  it('shows the server manifest in canonical form with the order of the block, and saving twice is idempotent', async () => {
    expect(editor().getValue('manifest')).toContain('"name": "my-card"');
    // The first save writes the block (properties alphabetical: the server keeps no order, there is no block yet).
    expect(await save()).toBe(true);
    const code1 = editor().getValue('js');
    expect(code1).toContain('// @view-studio:manifest:begin');
    expect(editor().anyDirty).toBe(false);
    // Saving again at once: byte identical code, nothing dirty.
    expect(await save()).toBe(true);
    expect(editor().getValue('js')).toBe(code1);
    expect(server.saves.map((s) => s.code)).toEqual([code1, code1]);
    expect(editor().anyDirty).toBe(false);
    expect(studio.isDirty).toBe(false);
  });

  it('keeps the user property order across a reload from the server (jsonb order)', async () => {
    // The user reorders the properties in the Manifest tab and saves.
    const userText = JSON.stringify({ ...MANIFEST, properties: { value: MANIFEST.properties.value, label: MANIFEST.properties.label } }, null, 2);
    editor().setValue('manifest', userText);
    expect(await save()).toBe(true);
    const code1 = editor().getValue('js');
    expect(code1.indexOf('"value"')).toBeLessThan(code1.indexOf('"label"'));
    // Reload: the server returns the manifest in jsonb order ("label" before "value").
    await studio.open(ID);
    await settle(studio);
    const tab = editor().getValue('manifest');
    expect(tab.indexOf('"value"')).toBeLessThan(tab.indexOf('"label"'));
    expect(await save()).toBe(true);
    expect(editor().getValue('js')).toBe(code1);
    expect(editor().anyDirty).toBe(false);
  });

  it('announces the publish in the live region and the list shows the published version', async () => {
    await publish();
    await settle(studio);
    await tick(100);
    await studio.updateComplete;
    const live = studio.shadowRoot?.querySelector('[aria-live]');
    expect(live?.getAttribute('role')).toBe('status');
    expect(live?.textContent?.trim()).toBe('Published version 1.');
    expect(studio.current?.version).toBe(1);
    expect(studio.widgets.find((w) => w.id === ID)).toMatchObject({ version: 1, status: 'PUBLISHED' });
  });

  it('follows server side changes (a sync republished the widget): list and header show the new version', async () => {
    await save();
    await publish();
    await settle(studio);
    // Behind the studio's back: the server publishes version 2 (as the built-in sync does after a library upload).
    server.widget.version = 2;
    server.widget.revision += 2;
    expect(studio.widgets.find((w) => w.id === ID)?.version).toBe(1);
    await studio.resume(true);
    await settle(studio);
    expect(studio.widgets.find((w) => w.id === ID)).toMatchObject({ version: 2, status: 'PUBLISHED' });
    expect(studio.current).toMatchObject({ version: 2, revision: server.widget.revision });
  });

  it('clones with the display name typed in the Clone dialog, and the first save keeps it', async () => {
    const root = studio.shadowRoot as ShadowRoot;
    const cloneButton = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Clone');
    expect(cloneButton).toBeDefined();
    cloneButton?.click();
    await settle(studio);
    const display = root.querySelector('#cl-display') as HTMLInputElement;
    expect(display.value).toBe('My card (copy)');
    display.value = 'Another card';
    display.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    await settle(studio);
    (root.querySelector('dialog form') as HTMLFormElement).requestSubmit();
    await settle(studio);
    expect(server.clones).toEqual([{ id: ID, name: 'my-card-copy', displayName: 'Another card' }]);
    expect(studio.current).toMatchObject({ id: CLONE_ID, name: 'my-card-copy', displayName: 'Another card' });
    expect(studio.widgets.find((w) => w.id === CLONE_ID)?.displayName).toBe('Another card');
    expect(JSON.parse(editor().getValue('manifest'))).toMatchObject({ name: 'my-card-copy', displayName: 'Another card' });
    // The save takes the row's display name from the manifest: it stays the dialog's one.
    expect(await save()).toBe(true);
    expect(server.saves.at(-1)?.displayName).toBe('Another card');
    expect(editor().getValue('js')).toContain('"displayName": "Another card"');
    expect(studio.current?.displayName).toBe('Another card');
  });

  it('Console: browser extension output sits in a collapsed group and is not counted in the badge', async () => {
    const tc = studio.shadowRoot?.querySelector('vs-test-console') as (HTMLElement & { updateComplete: Promise<boolean>; show(tab: string): void }) | null;
    expect(tc).not.toBeNull();
    if (!tc) return;
    const host = studio as unknown as { entries: ConsoleEntry[] };
    const setEntries = async (list: ConsoleEntry[]): Promise<void> => {
      host.entries = list;
      await studio.updateComplete;
      await tc.updateComplete;
    };
    const badge = (): Element | null | undefined => tc.shadowRoot?.querySelector('#ctab-console .badge');
    await setEntries([
      { time: 1, level: 'warn', text: 'Error restoring session i: Failed to connect to MetaMask', origin: 'extension' },
      { time: 2, level: 'warn', text: 'Uncaught (in promise) i: Failed to connect to MetaMask', origin: 'extension' },
    ]);
    expect(badge()).toBeNull();
    await setEntries([...host.entries, { time: 3, level: 'log', text: 'mine' }]);
    expect(badge()?.textContent).toBe('1');
    expect(badge()?.classList.contains('error')).toBe(false);
    tc.show('console');
    await tc.updateComplete;
    const details = tc.shadowRoot?.querySelector('details.extension') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent?.trim()).toBe('Browser extension (2)');
    expect(details.querySelectorAll('li')).toHaveLength(2);
    const main = [...(tc.shadowRoot?.querySelectorAll('ol.log') ?? [])].find((ol) => !ol.closest('details'));
    expect([...(main?.querySelectorAll('li') ?? [])].map((li) => li.textContent)).toEqual([expect.stringContaining('mine')]);
    // A widget error still turns the badge red.
    await setEntries([...host.entries, { time: 4, level: 'error', text: '[runtime] boom' }]);
    expect(badge()?.classList.contains('error')).toBe(true);
    expect(badge()?.textContent).toBe('2');
  });

  it('keeps unsaved edits and their revision when the server changed the widget', async () => {
    await save();
    const revision = studio.current?.revision;
    editor().setValue('css', '.x { color: red; }');
    server.widget.version = 5;
    server.widget.revision += 3;
    await studio.refreshFromServer();
    await settle(studio);
    expect(editor().getValue('css')).toBe('.x { color: red; }');
    expect(studio.current).toMatchObject({ version: 5, revision });
    expect(studio.widgets.find((w) => w.id === ID)?.version).toBe(5);
  });
});

describe('Widget Studio preview locale and theme (docs/presentation.md)', () => {
  it('offers the realm\'s locales and themes in the test console and sends switches to the frame without a reload', async () => {
    const server = new FakeServer();
    const calls: string[] = [];
    const api = {
      ...server.api,
      listLocalizations: async () => { calls.push('locales'); return { locales: [{ locale: 'default' }, { locale: 'tr' }] }; },
      listThemes: async () => { calls.push('themes'); return [{ id: 't1', name: 'dark', displayName: 'Dark' }]; },
      themeByName: async (name: string) => { calls.push(`theme ${name}`); return { id: 't1', name, revision: 1, tokens: { '--vs-surface': '#111111' } }; },
      stateDefinitions: async () => ({ status: 200, body: { items: [] } }),
      effectiveLocalization: async (locale: string) => { calls.push(`texts ${locale}`); return { status: 200, body: { resolved: locale, tokens: { hello: locale === 'tr' ? 'Merhaba' : 'Hello' } } }; },
    };
    const studio = document.createElement('vs-widget-studio') as VsWidgetStudio;
    studio.session = session;
    studio.api = api as unknown as ApiClient;
    studio.libraries = libraries;
    document.body.append(studio);
    await settle(studio);
    await studio.open(ID);
    await settle(studio);
    try {
      const preview = (studio as unknown as { preview: { setLocale: (...a: unknown[]) => void; setTheme: (...a: unknown[]) => void; reload?: unknown } }).preview;
      const setLocale = vi.spyOn(preview, 'setLocale');
      const setTheme = vi.spyOn(preview, 'setTheme');
      expect(studio.look).toEqual({ locale: 'en', locales: ['default', 'tr'], themes: [{ name: 'dark', displayName: 'Dark' }], themeName: null });
      const tc = studio.shadowRoot?.querySelector('vs-test-console') as HTMLElement & { updateComplete: Promise<boolean> };
      await tc.updateComplete;
      const localeSelect = tc.shadowRoot?.querySelector('#look-locale') as HTMLSelectElement;
      const themeSelect = tc.shadowRoot?.querySelector('#look-theme') as HTMLSelectElement;
      expect(tc.shadowRoot?.querySelector('label[for="look-locale"]')).not.toBeNull();
      expect([...localeSelect.options].map((o) => o.value)).toEqual(['en', 'default', 'tr']);
      expect([...themeSelect.options].map((o) => o.textContent?.trim())).toEqual(['None (Manager colours)', 'Dark']);

      localeSelect.value = 'tr';
      localeSelect.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      await settle(studio);
      expect(setLocale).toHaveBeenLastCalledWith('tr', { hello: 'Merhaba' }, 'tr', undefined);
      themeSelect.value = 'dark';
      themeSelect.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      await settle(studio);
      expect(setTheme).toHaveBeenLastCalledWith(expect.objectContaining({ '--vs-surface': '#111111', '--or-app-color4': expect.any(String) }), 'dark', undefined);
      expect(studio.look).toMatchObject({ locale: 'tr', themeName: 'dark' });

      // A widget's own request is answered with its id.
      (preview as unknown as { options: { callbacks: { onRequest: (id: number, m: string, a: string | null) => void } } }).options.callbacks.onRequest(9, 'setTheme', null);
      await settle(studio);
      expect(setTheme).toHaveBeenLastCalledWith(expect.not.objectContaining({ '--vs-surface': '#111111' }), undefined, 9);
      expect(calls.filter((c) => c === 'locales')).toHaveLength(1);
    } finally {
      studio.remove();
    }
  });
});

describe('Widget Studio: where used and delete protection', () => {
  it('"Where used" reads GET /usage; a widget in use lists its views and is deleted only after "Delete anyway" twice', async () => {
    const server = new FakeServer();
    const deletes: string[] = [];
    const usage: string[] = [];
    const api = server.api as unknown as Record<string, unknown>;
    api['usage'] = async (kind: string, ref: string) => {
      usage.push(`${kind}:${ref}`);
      return { target: { kind, ref, exists: true }, count: 1, usedBy: [{ kind: 'view', id: 'v1', name: 'home', displayName: 'Home', role: 'widget' }] };
    };
    api['deleteWidget'] = async (id: string, force?: boolean) => {
      deletes.push(`${id}${force ? ' force' : ''}`);
      if (!force) {
        throw new ApiError(409, 'IN_USE', 'Widget is used', [{ path: 'home', message: 'uses it' }],
          { error: 'IN_USE', usedBy: [{ kind: 'view', id: 'v1', name: 'home', displayName: 'Home', role: 'widget', paths: ['content.UI.Widgets[0]'] }], count: 1 });
      }
    };
    const studio = document.createElement('vs-widget-studio') as VsWidgetStudio;
    studio.session = session;
    studio.api = server.api as unknown as ApiClient;
    studio.libraries = libraries;
    document.body.append(studio);
    try {
      await settle(studio);
      await studio.open(ID);
      await settle(studio);
      const wu = studio.shadowRoot?.querySelector('.usage-row vs-where-used') as HTMLElement & { updateComplete: Promise<unknown> };
      expect(wu.getAttribute('ref')).toBe('my-card');
      await wu.updateComplete;
      (wu.shadowRoot?.querySelector('[data-action=where-used]') as HTMLButtonElement).click();
      for (let i = 0; i < 50 && !wu.shadowRoot?.querySelector('[data-used-by] a'); i++) await tick(10);
      expect(usage).toEqual(['widget:my-card']);
      expect(wu.shadowRoot?.querySelector('[data-used-by] a')?.getAttribute('href')).toBe('#/views/home/edit');

      const q = (sel: string): HTMLButtonElement => studio.shadowRoot?.querySelector(sel) as HTMLButtonElement;
      q('[data-action=delete]').click();
      await settle(studio);
      q('[data-action=confirm-delete]').click();
      await settle(studio);
      expect(studio.shadowRoot?.querySelector('dialog [data-in-use]')?.textContent).toContain('It is still used by 1');
      q('[data-action=delete-anyway]').click();
      await settle(studio);
      expect(deletes).toEqual([ID]);
      q('[data-action=confirm-force]').click();
      await settle(studio);
      expect(deletes).toEqual([ID, `${ID} force`]);
      expect(studio.shadowRoot?.querySelector('dialog[open]')).toBeNull();
    } finally {
      studio.remove();
    }
  });
});
