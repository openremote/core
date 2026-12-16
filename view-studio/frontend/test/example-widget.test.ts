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
 * The example widget of view-studio/examples/hello-widget checked with the IDE's own code, as the built-ins are in
 * builtins.test.ts: pasted into the Widget Studio it saves unchanged and passes the module checks of a publish.
 * Its behaviour is tested under Node by examples/hello-widget/test/widget.test.mjs.
 */
import { describe, expect, it } from 'vitest';
import { hasDefaultExport, hasManifestExport, scanSpecifiers } from '../src/core/loader.js';
import { findManifestBlock, manifestTabText, writeManifestBlock } from '../src/core/manifest-block.js';
import { isLocalizationKeyEntry, normalizeManifest } from '../src/core/manifest.js';
import { jsonbOrder } from './jsonb.js';

const files = import.meta.glob<string>('../../examples/hello-widget/{widget.js,manifest.json}', { query: '?raw', import: 'default', eager: true });
const code = (files['../../examples/hello-widget/widget.js'] ?? '').replace(/\r\n/g, '\n');
const manifest = JSON.parse(files['../../examples/hello-widget/manifest.json'] ?? 'null') as Record<string, unknown>;

describe('example widget status-pill', () => {
  it('has the generated manifest block exactly as the Widget Studio writes it', () => {
    expect(findManifestBlock(code)).toBeDefined();
    expect(hasManifestExport(code)).toBe(true);
    expect(writeManifestBlock(code, manifest)).toEqual({ code, status: 'unchanged' });
  });

  it('opened from the server (jsonb order) and saved unchanged gives the same widget.js', () => {
    const tab = manifestTabText(jsonbOrder(manifest), code);
    expect(writeManifestBlock(code, JSON.parse(tab))).toEqual({ code, status: 'unchanged' });
  });

  it('passes the module checks of a publish: a default export and no imports', () => {
    expect(hasDefaultExport(code)).toBe(true);
    expect(scanSpecifiers(code)).toEqual([]);
  });

  it('keeps every manifest member through normalisation', () => {
    const m = normalizeManifest(manifest);
    expect(m.name).toBe('status-pill');
    expect(Object.keys(m.properties)).toEqual(['Label', 'Value', 'Unit', 'State', 'StateLabel']);
    expect(m.properties['State']?.references).toBe('state');
    expect(m.events).toEqual(['Clicked']);
    expect(m.services).toEqual(['Highlight']);
    expect(m.localizationKeys).toEqual(['statusPill.noValue']);
    expect((manifest['localizationKeys'] as string[]).every(isLocalizationKeyEntry)).toBe(true);
  });
});
