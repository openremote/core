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
 * The run page's debug panel (`?debug=1`, docs/architecture.md, "Performance and hardening"): besides the runtime diagnostics it shows the builder
 * validator's error and warning counts for the running document (loaded on demand).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrViewRuntime } from '../src/runtime/view-runtime-element.js';
import { makeBackend, makeSession, until } from './builder-fakes.js';

await import('../src/runtime/view-runtime-element.js');

const VIEW = '11111111-2222-4333-8444-555555555555';

function content(withWrite: boolean): unknown {
  return {
    schemaVersion: 1,
    UI: { Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' }, Widgets: [
      { Properties: { Id: 'v-1', Type: 'value-display', Area: 'UI' }, Widgets: [] },
    ] },
    Data: withWrite ? { Write: { Id: 'ds-w', SourceType: 'ATTRIBUTE_WRITE', Config: { attributeName: 'setpoint' } } } : {},
    DataBindings: [],
    Events: [],
  };
}

async function mount(withWrite: boolean, debug = true): Promise<OrViewRuntime> {
  const session = makeSession();
  const { backend, server } = makeBackend(session);
  server.on('GET', new RegExp(`/view-studio/views/${VIEW}$`), { body: { id: VIEW, name: 'dbg', displayName: 'Debug', viewType: 'PAGE',
    version: 1, status: 'PUBLISHED', parameters: {}, content: content(withWrite) } });
  const el = document.createElement('or-view-runtime') as OrViewRuntime;
  el.session = session;
  el.backend = backend;
  el.debug = debug;
  el.view = VIEW;
  document.body.append(el);
  return el;
}

const validatorText = (el: OrViewRuntime): string => el.renderRoot.querySelector('[data-validator]')?.textContent?.trim() ?? '';

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('run page debug panel', () => {
  it('shows the validator counts: an error (rule 18) and a warning (nothing runs the source)', async () => {
    const el = await mount(true);
    await until(() => /error/.test(validatorText(el)), 4000, 'the validator counts');
    expect(validatorText(el)).toBe('1 error(s), 1 warning(s) (rules 18, source-never-loaded)');
  });

  it('a clean document: 0 and 0', async () => {
    const el = await mount(false);
    await until(() => /error/.test(validatorText(el)), 4000, 'the validator counts');
    expect(validatorText(el)).toBe('0 error(s), 0 warning(s)');
  });

  it('without debug nothing is validated', async () => {
    const el = await mount(true, false);
    await until(() => el.loadState.kind === 'ready', 4000, 'the view');
    expect(el.renderRoot.querySelector('details.debug')).toBeNull();
    expect(el.validation).toBeUndefined();
  });
});

describe('debug panel: presentation (docs/presentation.md)', () => {
  it('shows the requested and resolved locale, the theme with its source and the state definitions', async () => {
    const { render } = await import('lit');
    const { renderPresentation } = await import('../src/runtime/debug-panel.js');
    const el = document.createElement('dl');
    render(renderPresentation({
      locale: { requested: 'tr-TR', resolved: 'tr', status: 'ready', keys: 12, locales: ['default', 'tr'] },
      theme: { name: 'dark', source: 'override', tokens: 3 },
      states: { status: 'ready', count: 2, names: ['level', 'mode'] },
    }), el);
    expect(el.querySelector('[data-diag="locale"]')?.textContent).toBe('tr-TR (resolved tr, 12 keys)');
    expect(el.querySelector('[data-diag="theme"]')?.textContent).toBe('dark (override, 3 tokens)');
    expect(el.querySelector('[data-diag="states"]')?.textContent).toBe('2: level, mode');
    render(renderPresentation({
      locale: { requested: 'default', resolved: 'default', status: 'failed', keys: 0, locales: ['default'] },
      theme: { name: null, source: 'none', tokens: 0 },
      states: { status: 'failed', count: 0, names: [] },
    }), el);
    expect(el.querySelector('[data-diag="locale"]')?.textContent).toBe('default (resolved default, 0 keys, not loaded)');
    expect(el.querySelector('[data-diag="theme"]')?.textContent).toBe('- (none)');
    expect(el.querySelector('[data-diag="states"]')?.textContent).toBe('0 (not loaded)');
  });
});
