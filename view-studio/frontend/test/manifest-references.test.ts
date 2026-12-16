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

// The manifest members `localizationKeys` and `properties.*.references` (docs/packaging.md, "References").
import { describe, expect, it } from 'vitest';
import { isLocalizationKeyEntry, normalizeManifest } from '../src/core/manifest.js';
import { MANIFEST_SCHEMA } from '../src/core/manifest-schema.js';
import type { WidgetManifest } from '../src/core/types.js';
import { createCatalog, validate, type ViewContent } from '../src/builder/model/index.js';
import { referencedNames } from '../src/builder/model/validate.js';

const manifests = import.meta.glob<string>('../../backend/src/main/resources/builtin/*/manifest.json', { query: '?raw', import: 'default', eager: true });

describe('manifest members localizationKeys and references', () => {
  it('normalizes localizationKeys like the server accepts them', () => {
    const m = normalizeManifest({ name: 'w', properties: {}, localizationKeys: ['a.b', 'a.*', 'a.b', 'bad key', 3, '*', 'x.*.*'] }, 'w');
    expect(m.localizationKeys).toEqual(['a.b', 'a.*']);
    expect(normalizeManifest({ name: 'w' }, 'w').localizationKeys).toBeUndefined();
    expect(isLocalizationKeyEntry('app.status.*')).toBe(true);
    expect(isLocalizationKeyEntry('.*')).toBe(false);
    expect(isLocalizationKeyEntry('a*')).toBe(false);
  });

  it('keeps references only for STRING and JSON properties', () => {
    const m = normalizeManifest({
      name: 'w', properties: {
        A: { baseType: 'JSON', references: 'state' },
        B: { baseType: 'STRING', references: 'view' },
        C: { baseType: 'NUMBER', references: 'state' },
        D: { baseType: 'JSON', references: 'widget' },
      },
    }, 'w');
    expect(m.properties['A']?.references).toBe('state');
    expect(m.properties['B']?.references).toBe('view');
    expect(m.properties['C']?.references).toBeUndefined();
    expect(m.properties['D']?.references).toBeUndefined();
  });

  it('describes both members in the editor schema', () => {
    const props = MANIFEST_SCHEMA['properties'] as Record<string, Record<string, unknown>>;
    expect(props['localizationKeys']?.['maxItems']).toBe(200);
    const pattern = new RegExp((props['localizationKeys']?.['items'] as { pattern: string }).pattern);
    expect(['a.b', 'a.*'].every((k) => pattern.test(k))).toBe(true);
    expect(['a b', '*', 'a*'].some((k) => pattern.test(k))).toBe(false);
    const def = (MANIFEST_SCHEMA['definitions'] as Record<string, { properties: Record<string, { enum?: string[] }> }>)['property'];
    expect(def?.properties['references']?.enum).toEqual(['view', 'menu', 'theme', 'state']);
  });

  it('the shipped view-slot and theme-select declare their references', () => {
    const read = (n: string): WidgetManifest => {
      const text = Object.entries(manifests).find(([path]) => path.endsWith(`/builtin/${n}/manifest.json`))?.[1];
      return normalizeManifest(JSON.parse(text ?? '{}'), n);
    };
    expect(read('view-slot').properties['DefaultView']?.references).toBe('view');
    expect(read('theme-select').properties['Themes']?.references).toBe('theme');
  });
});

describe('rules 23 and 24 honour references', () => {
  const widgets: WidgetManifest[] = [
    { name: 'flex-container', displayName: 'Flex', category: 'T', isContainer: true, properties: {}, events: [], services: [] },
    {
      name: 'state-map', displayName: 'State map', category: 'T', events: [], services: [],
      properties: {
        States: { baseType: 'JSON', references: 'state' },
        Themes: { baseType: 'JSON', references: 'theme' },
        Other: { baseType: 'JSON' },
      },
    },
  ];
  const doc = (props: Record<string, unknown>): ViewContent => ({
    schemaVersion: 1,
    UI: {
      Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' },
      Widgets: [{ Properties: { Id: 'map-1', Type: 'state-map', Area: 'UI', ...props }, Widgets: [] }],
    },
    Data: {}, DataBindings: [], Events: [],
  });
  const cat = createCatalog({
    widgets, realm: 'master',
    presentation: () => ({ keys: new Set<string>(), stateNames: ['level'], themeIds: [], themeNames: ['dark'] }),
  });

  it('reads every name at any depth, not member names', () => {
    expect(referencedNames({ temp: 'level', rows: [{ s: 'other-one' }, 3, null, 'Not A Name'] })).toEqual(['level', 'other-one']);
    expect(referencedNames('detail-page')).toEqual(['detail-page']);
  });

  it('warns about unknown states and themes in hinted properties', () => {
    const r = validate(doc({
      States: { temperature: 'level', line: ['gone-state', 'gone-state'] },
      Themes: ['dark', 'missing-theme'],
      Other: ['also-gone'],
    }), cat, { reminders: false });
    expect(r.map((x) => [x.rule, x.widgetId])).toEqual([['state-unknown', 'map-1'], ['theme-unknown', 'map-1']]);
    expect(r[0]?.message).toContain('gone-state');
    expect(r[1]?.message).toContain('missing-theme');
    expect(validate(doc({ States: { a: 'level' }, Themes: ['dark'] }), cat, { reminders: false })).toEqual([]);
  });
});
