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
 * The built-in widgets shipped by the backend (view-studio/backend/src/main/resources/builtin) checked with
 * the IDE's own code: their manifest block must be exactly what the Widget Studio writes, so that a built-in is not
 * reported as "exports manifest outside the generated block" and a clone stays managed by the IDE.
 */
import { describe, expect, it } from 'vitest';
import { hasManifestExport } from '../src/core/loader.js';
import { findManifestBlock, manifestTabText, writeManifestBlock } from '../src/core/manifest-block.js';
import { jsonbOrder } from './jsonb.js';
import { render } from 'lit';
import { icons, widgetIcon } from '../src/ui/icons.js';

const ROOT = '../../backend/src/main/resources/builtin/';
const codes = import.meta.glob<string>('../../backend/src/main/resources/builtin/*/widget.js', { query: '?raw', import: 'default', eager: true });
const manifests = import.meta.glob<string>('../../backend/src/main/resources/builtin/*/manifest.json', { query: '?raw', import: 'default', eager: true });
const NAMES = ['flex-container', 'grid-container', 'value-display', 'button', 'text-input', 'data-table', 'echarts-chart',
  'absolute-container', 'view-slot', 'menu-nav', 'locale-select', 'theme-select'];

/** As a checkout may have CRLF line endings; the server normalises them to LF. */
const lf = (s: string): string => s.replace(/\r\n/g, '\n');

describe('built-in widgets', () => {
  it('are all found', () => {
    expect(Object.keys(codes).map((p) => p.substring(ROOT.length).split('/')[0]).sort()).toEqual([...NAMES].sort());
  });

  it.each(NAMES)('%s: the block is the IDE rendering of manifest.json (no conflict, nothing to rewrite)', (name) => {
    const code = lf(codes[`${ROOT}${name}/widget.js`] ?? '');
    const manifest = JSON.parse(manifests[`${ROOT}${name}/manifest.json`] ?? 'null') as unknown;
    expect(findManifestBlock(code)).toBeDefined();
    expect(hasManifestExport(code)).toBe(true);
    expect(writeManifestBlock(code, manifest)).toEqual({ code, status: 'unchanged' });
  });

  it.each(NAMES)('%s: opened from the server (jsonb order) and saved unchanged gives the same widget.js', (name) => {
    const code = lf(codes[`${ROOT}${name}/widget.js`] ?? '');
    const manifest = JSON.parse(manifests[`${ROOT}${name}/manifest.json`] ?? 'null') as unknown;
    const tab = manifestTabText(jsonbOrder(manifest), code);
    expect(writeManifestBlock(code, JSON.parse(tab))).toEqual({ code, status: 'unchanged' });
  });

  it.each(NAMES)('%s: a clone (server rewrote manifest.name) differs after its first save in the name line only', (name) => {
    const code = lf(codes[`${ROOT}${name}/widget.js`] ?? '');
    const manifest = JSON.parse(manifests[`${ROOT}${name}/manifest.json`] ?? 'null') as Record<string, unknown>;
    const clone = jsonbOrder({ ...manifest, name: `${name}-copy` });
    const saved = writeManifestBlock(code, JSON.parse(manifestTabText(clone, code)));
    expect(saved.status).toBe('replaced');
    const before = code.split('\n');
    const after = saved.code.split('\n');
    expect(after).toHaveLength(before.length);
    const changed = before.flatMap((line, i) => (line === after[i] ? [] : [[line, after[i]]]));
    expect(changed).toEqual([[`  "name": "${name}",`, `  "name": "${name}-copy",`]]);
    // From then on the clone saves byte identically.
    const again = writeManifestBlock(saved.code, JSON.parse(manifestTabText(jsonbOrder(clone), saved.code)));
    expect(again).toEqual({ code: saved.code, status: 'unchanged' });
  });

  it.each(NAMES)('%s: a clone with a display name (server rewrote manifest.name and manifest.displayName) differs after its first save in these two lines only', (name) => {
    const code = lf(codes[`${ROOT}${name}/widget.js`] ?? '');
    const manifest = JSON.parse(manifests[`${ROOT}${name}/manifest.json`] ?? 'null') as Record<string, unknown>;
    const displayName = `${String(manifest['displayName'])} (copy) "quoted"`;
    const clone = jsonbOrder({ ...manifest, name: `${name}-copy`, displayName });
    const saved = writeManifestBlock(code, JSON.parse(manifestTabText(clone, code)));
    expect(saved.status).toBe('replaced');
    const before = code.split('\n');
    const after = saved.code.split('\n');
    expect(after).toHaveLength(before.length);
    const changed = before.flatMap((line, i) => (line === after[i] ? [] : [[line, after[i]]]));
    expect(changed).toEqual([
      [`  "name": "${name}",`, `  "name": "${name}-copy",`],
      [`  "displayName": ${JSON.stringify(manifest['displayName'])},`, `  "displayName": ${JSON.stringify(displayName)},`],
    ]);
    const again = writeManifestBlock(saved.code, JSON.parse(manifestTabText(jsonbOrder(clone), saved.code)));
    expect(again).toEqual({ code: saved.code, status: 'unchanged' });
  });
});

describe('built-in palette icons', () => {
  const iconOf = (name: string): string => (JSON.parse(manifests[`${ROOT}${name}/manifest.json`] ?? 'null') as { icon: string }).icon;
  const pathOf = (name: string): string | null => {
    const host = document.createElement('div');
    render(widgetIcon(iconOf(name)), host);
    return host.querySelector('path')?.getAttribute('d') ?? null;
  };

  it.each(NAMES)('%s: the icon its manifest names is in the studio\'s set (not the generic puzzle piece)', (name) => {
    expect(`w-${iconOf(name)}` in icons, iconOf(name)).toBe(true);
    expect(pathOf(name)).not.toBe(icons['w-default']);
  });

  it('every built-in has an icon of its own; the locale and theme pickers show a translate and a palette glyph', () => {
    expect(new Set(NAMES.map(pathOf)).size).toBe(NAMES.length);
    expect(iconOf('locale-select')).toBe('translate');
    expect(iconOf('theme-select')).toBe('palette');
  });
});
