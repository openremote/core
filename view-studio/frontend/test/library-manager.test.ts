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
 * `<vs-library-manager>`, where used and delete protection: the "Used by" column is the shared "Where used" panel with
 * the list's count, and a library in use is deleted only after "Delete anyway" and a second confirmation (`force`).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient } from '../src/core/api.js';
import type { Session } from '../src/core/session.js';
import { DEFAULT_LIMITS, type Library } from '../src/core/types.js';
import type { LibraryContext } from '../src/pages/library-context.js';
import type { VsLibraryManager } from '../src/pages/library-manager.js';

vi.mock('../src/editor/monaco-setup.js', () => {
  throw new Error('Monaco is not loaded in unit tests');
});

await import('../src/view-studio.js');
await import('../src/pages/studio-elements.js');

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

const LIB: Library = {
  id: 'l1', realm: 'master', packageName: 'echarts', version: '5.5.0', format: 'ESM', entryFile: 'echarts.esm.js',
  contentType: 'text/javascript', sha256: 'a'.repeat(64), sizeBytes: 1000, url: '/x', usedByWidgets: ['chart', 'gauge'],
  createdAt: '2026-12-01T10:00:00Z',
};

const session = {
  realm: 'master', apiBase: 'https://h/api/master/view-studio', managerApiBase: 'https://h/api/master',
  getToken: async () => 't', username: 'admin', roles: [], locale: 'en', logout: () => undefined,
  can: { read: true, writeViews: true, writeWidgets: true }, limits: DEFAULT_LIMITS,
} as unknown as Session;

const libraries = {
  importMap: async () => ({ imports: {}, styles: {}, scripts: {} }),
  invalidate: () => undefined,
} as unknown as LibraryContext;

async function mount(api: Record<string, unknown>): Promise<VsLibraryManager> {
  const m = document.createElement('vs-library-manager') as VsLibraryManager;
  m.session = session;
  m.api = api as unknown as ApiClient;
  m.libraries = libraries;
  document.body.append(m);
  for (let i = 0; i < 50 && !m.shadowRoot?.querySelector('tbody tr'); i++) await tick(5);
  await m.updateComplete;
  return m;
}

const settle = async (m: VsLibraryManager): Promise<void> => {
  for (let i = 0; i < 4; i++) { await tick(5); await m.updateComplete; }
};

describe('Library Manager: where used and delete protection', () => {
  it('"Used by" shows the count and the users from GET /usage (package@version)', async () => {
    const usage = vi.fn(async (kind: string, ref: string) => ({ target: { kind, ref, exists: true }, count: 2,
      usedBy: [{ kind: 'widget', id: 'w1', name: 'chart', displayName: 'Chart', role: 'dependency' }, { kind: 'widget', id: 'w2', name: 'gauge', displayName: 'Gauge', role: 'dependency' }] }));
    const m = await mount({ listLibraries: async () => [LIB], usage });
    const wu = m.shadowRoot?.querySelector('[data-col=used-by] vs-where-used') as HTMLElement & { updateComplete: Promise<unknown> };
    expect(wu.getAttribute('ref')).toBe('echarts@5.5.0');
    await wu.updateComplete;
    expect(wu.shadowRoot?.querySelector('[data-action=where-used]')?.textContent).toContain('(2)');
    (wu.shadowRoot?.querySelector('[data-action=where-used]') as HTMLButtonElement).click();
    for (let i = 0; i < 50 && !wu.shadowRoot?.querySelector('[data-used-by] a'); i++) await tick(5);
    expect(usage).toHaveBeenCalledWith('library', 'echarts@5.5.0');
    expect([...wu.shadowRoot?.querySelectorAll('[data-used-by] a') ?? []].map((a) => a.getAttribute('href'))).toEqual(['#/widgets/w1', '#/widgets/w2']);
  });

  it('without a usage client the plain list of the summary is shown', async () => {
    const m = await mount({ listLibraries: async () => [LIB] });
    expect(m.shadowRoot?.querySelector('[data-col=used-by]')?.textContent?.trim()).toBe('chart, gauge');
  });

  it('a library in use: IN_USE lists the widgets, "Delete anyway" and the second confirmation send force=true', async () => {
    const deletes: string[] = [];
    let items = [LIB];
    const m = await mount({
      listLibraries: async () => items,
      usage: async (kind: string, ref: string) => ({ target: { kind, ref }, usedBy: [], count: 0 }),
      deleteLibrary: async (id: string, force?: boolean) => {
        deletes.push(`${id}${force ? ' force' : ''}`);
        if (!force) {
          throw new ApiError(409, 'IN_USE', 'Library is used', [{ path: 'chart', message: 'depends on it' }],
            { error: 'IN_USE', usedBy: [{ kind: 'widget', id: 'w1', name: 'chart', displayName: 'Chart', role: 'dependency' }], count: 1 });
        }
        items = [];
      },
    });
    const q = (sel: string): HTMLButtonElement => m.shadowRoot?.querySelector(sel) as HTMLButtonElement;
    q('tbody [data-action=delete]').click();
    await settle(m);
    q('[data-action=confirm-delete]').click();
    await settle(m);
    expect(m.shadowRoot?.querySelector('dialog [data-in-use] [data-used-by] a')?.getAttribute('href')).toBe('#/widgets/w1');
    q('[data-action=delete-anyway]').click();
    await settle(m);
    expect(deletes).toEqual(['l1']);
    expect(m.shadowRoot?.querySelector('[data-force-text]')).not.toBeNull();
    q('[data-action=confirm-force]').click();
    await settle(m);
    expect(deletes).toEqual(['l1', 'l1 force']);
    expect(m.shadowRoot?.querySelector('tbody tr')).toBeNull();
  });

  it('another 409 keeps the old message and offers no force', async () => {
    const m = await mount({
      listLibraries: async () => [LIB],
      deleteLibrary: async () => { throw new ApiError(409, 'CONFLICT', 'in use', [{ path: 'chart', message: 'depends on it' }]); },
    });
    const q = (sel: string): HTMLButtonElement => m.shadowRoot?.querySelector(sel) as HTMLButtonElement;
    q('tbody [data-action=delete]').click();
    await settle(m);
    q('[data-action=confirm-delete]').click();
    await settle(m);
    expect(m.shadowRoot?.querySelector('dialog .notice.error')?.textContent).toContain('chart');
    expect(m.shadowRoot?.querySelector('[data-action=delete-anyway]')).toBeNull();
  });
});
