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

import { describe, expect, it } from 'vitest';
import { MANIFEST_BEGIN, MANIFEST_END, adoptManifestExport, minimalEdit, renderManifestBlock, writeManifestBlock } from '../src/core/manifest-block.js';
import { locateJsonPath, moduleManifestOrder, normalizeManifest, orderProperties, parseProblemPath, positionAt } from '../src/core/manifest.js';
import { buildFormFields, formatFieldValue, parseFieldInput, reconcileValues } from '../src/core/props-form.js';
import { checkContent, checkUpload, guessFromFileName, identifierFor, importLine } from '../src/core/library-names.js';
import { createFromTemplate, TEMPLATE_IDS } from '../src/pages/templates.js';
import { hasDefaultExport, hasManifestExport } from '../src/core/loader.js';

const M1 = { name: 'w', displayName: 'W', category: 'C', properties: {}, events: [], services: [] };
const M2 = { ...M1, displayName: 'W2', events: ['Clicked'] };

describe('manifest marker block', () => {
  const body = "import * as echarts from 'echarts';\nimport 'side';\n\nexport default class W {\n  mount() {}\n}\n";

  it('inserts the block after the last import and keeps the rest byte identical', () => {
    const r = writeManifestBlock(body, M1);
    expect(r.status).toBe('inserted');
    const block = renderManifestBlock(M1);
    expect(r.code).toBe(`import * as echarts from 'echarts';\nimport 'side';\n\n${block}\n\nexport default class W {\n  mount() {}\n}\n`);
    expect(r.code.startsWith("import * as echarts from 'echarts';\nimport 'side';")).toBe(true);
    expect(hasManifestExport(r.code)).toBe(true);
  });

  it('inserts at the top when there are no imports', () => {
    expect(writeManifestBlock('export default class {}\n', M1).code).toBe(`${renderManifestBlock(M1)}\n\nexport default class {}\n`);
    expect(writeManifestBlock('', M1).code).toBe(`${renderManifestBlock(M1)}\n`);
  });

  it('replaces only the lines between the markers and is idempotent', () => {
    const first = writeManifestBlock(body, M1).code;
    const second = writeManifestBlock(first, M2);
    expect(second.status).toBe('replaced');
    const [before1, after1] = first.split(renderManifestBlock(M1));
    const [before2, after2] = second.code.split(renderManifestBlock(M2));
    expect(before2).toBe(before1);
    expect(after2).toBe(after1);
    const third = writeManifestBlock(second.code, M2);
    expect(third.status).toBe('unchanged');
    expect(third.code).toBe(second.code);
  });

  it('keeps CRLF line endings', () => {
    const crlf = body.replace(/\n/g, '\r\n');
    const r = writeManifestBlock(crlf, M2);
    expect(r.code.replace(/\r\n/g, '')).not.toContain('\n');
    expect(writeManifestBlock(r.code, M2).status).toBe('unchanged');
  });

  it('ignores markers inside string literals', () => {
    const tricky = `const s = "${MANIFEST_BEGIN}";\nconst e = \`\n${MANIFEST_END}\n\`;\nexport default class {}\n`;
    const r = writeManifestBlock(tricky, M1);
    expect(r.status).toBe('inserted');
    expect(r.code.endsWith(tricky)).toBe(true);
  });

  it('refuses to write next to a hand written manifest export, adopt replaces exactly that statement', () => {
    const own = "import 'x';\nexport const manifest = { name: 'old', nested: { a: 1 } };\nexport default class {}\n";
    expect(writeManifestBlock(own, M1)).toEqual({ code: own, status: 'conflict' });
    const adopted = adoptManifestExport(own, M1);
    expect(adopted).toBe(`import 'x';\n${renderManifestBlock(M1)}\nexport default class {}\n`);
    expect(writeManifestBlock(adopted as string, M1).status).toBe('unchanged');
    expect(adoptManifestExport("export const manifest = build();", M1)).toBeUndefined();
  });

  it('computes a minimal edit', () => {
    expect(minimalEdit('abcXYdef', 'abcZdef')).toEqual({ start: 3, end: 5, text: 'Z' });
    expect(minimalEdit('same', 'same')).toBeUndefined();
  });

  it('templates produce valid widgets with the block', () => {
    for (const id of TEMPLATE_IDS) {
      const t = createFromTemplate(id, 'my-widget', 'My widget', 'Cards');
      expect(hasDefaultExport(t.code)).toBe(true);
      expect(writeManifestBlock(t.code, t.manifest).status).toBe('unchanged');
      expect((t.manifest as { name: string }).name).toBe('my-widget');
    }
  });
});

describe('server problem paths', () => {
  const text = '{\n  "name": "w",\n  "properties": {\n    "title": { "baseType": "STRNG" }\n  },\n  "services": ["a", "b"]\n}\n';

  it('parses paths and locates them in the manifest text', () => {
    expect(parseProblemPath('manifest.properties.title.baseType')).toEqual(['properties', 'title', 'baseType']);
    expect(parseProblemPath('manifest.services[1]')).toEqual(['services', 1]);
    expect(parseProblemPath('code')).toBeUndefined();
    const at = locateJsonPath(text, ['properties', 'title', 'baseType']);
    expect(at && positionAt(text, at.start)).toEqual({ line: 4, column: 16 });
    const item = locateJsonPath(text, ['services', 1]);
    expect(item && text.substring(item.start, item.end)).toBe('"b"');
    // A missing member resolves to the deepest existing parent.
    const parent = locateJsonPath(text, ['properties', 'missing', 'x']);
    expect(parent && text.substring(parent.start, parent.end)).toBe('"properties"');
    expect(locateJsonPath('{ invalid', ['a'])).toBeUndefined();
  });
});

describe('form generation', () => {
  const manifest = normalizeManifest({
    name: 'w', properties: {
      label: { baseType: 'STRING', defaultValue: 'x', isBindingTarget: true },
      color: { baseType: 'STRING', editor: 'color' },
      count: { baseType: 'NUMBER', defaultValue: 3 },
      on: { baseType: 'BOOLEAN' },
      at: { baseType: 'DATETIME' },
      rows: { baseType: 'DATATABLE' },
      cfg: { baseType: 'JSON', defaultValue: { a: 1 } },
      mode: { baseType: 'STRING', editor: 'select', options: ['a', 'b'] },
      level: { baseType: 'NUMBER', editor: 'select', options: [1, 2] },
    },
  });
  const fields = buildFormFields(manifest);

  it('creates one field per property with the right kind', () => {
    expect(fields.map((f) => [f.name, f.kind])).toEqual([
      ['label', 'text'], ['color', 'color'], ['count', 'number'], ['on', 'toggle'], ['at', 'datetime'],
      ['rows', 'json'], ['cfg', 'json'], ['mode', 'select'], ['level', 'select'],
    ]);
    expect(fields[0]?.isBindingTarget).toBe(true);
  });

  it('parses inputs by base type', () => {
    const f = Object.fromEntries(fields.map((x) => [x.name, x]));
    expect(parseFieldInput(f['count']!, '4.5')).toEqual({ ok: true, value: 4.5 });
    expect(parseFieldInput(f['count']!, 'abc').ok).toBe(false);
    expect(parseFieldInput(f['on']!, true)).toEqual({ ok: true, value: true });
    expect(parseFieldInput(f['rows']!, '[{"a":1}]')).toEqual({ ok: true, value: [{ a: 1 }] });
    expect(parseFieldInput(f['rows']!, '{"a":1}').ok).toBe(false);
    expect(parseFieldInput(f['cfg']!, '{bad').ok).toBe(false);
    expect(parseFieldInput(f['level']!, '2')).toEqual({ ok: true, value: 2 });
    expect(parseFieldInput(f['mode']!, 'c').ok).toBe(false);
    expect(parseFieldInput(f['at']!, '2026-01-02T03:04:05Z')).toEqual({ ok: true, value: '2026-01-02T03:04:05Z' });
    expect(parseFieldInput(f['at']!, '1700000000000')).toEqual({ ok: true, value: 1700000000000 });
    expect(formatFieldValue(f['cfg']!, { a: 1 })).toBe('{\n  "a": 1\n}');
  });

  it('keeps values of unchanged properties when the manifest changes', () => {
    const next = buildFormFields(normalizeManifest({ name: 'w', properties: {
      label: { baseType: 'STRING', defaultValue: 'y' },
      count: { baseType: 'STRING', defaultValue: 'three' },
      added: { baseType: 'NUMBER', defaultValue: 0 },
    } }));
    expect(reconcileValues(next, { label: 'edited', count: 9 }, fields)).toEqual({ label: 'edited', count: 'three', added: 0 });
  });
});

describe('library file names', () => {
  it.each([
    ['echarts-5.5.0.esm.min.js', 'echarts', '5.5.0', 'ESM'],
    ['echarts@5.5.0.min.js', 'echarts', '5.5.0', 'ESM'],
    ['chart.umd.js', 'chart', '', 'UMD'],
    ['chart-4.4.1.umd.min.js', 'chart', '4.4.1', 'UMD'],
    ['leaflet-1.9.4.css', 'leaflet', '1.9.4', 'CSS'],
    ['lib-2.0.0-beta.1.min.js', 'lib', '2.0.0-beta.1', 'ESM'],
    ['date-fns.mjs', 'date-fns', '', 'ESM'],
    ['echarts.esm.min.js', 'echarts', '', 'ESM'],
    ['My Lib_v1.2.3.js', 'my-lib', '1.2.3', 'ESM'],
  ])('guesses %s', (file, packageName, version, format) => {
    expect(guessFromFileName(file)).toEqual({ packageName, version, format });
  });

  it('checks uploads like the server', () => {
    const ok = { packageName: 'echarts', version: '5.5.0', fileName: 'echarts.esm.min.js', format: 'ESM' as const, sizeBytes: 10 };
    expect(checkUpload(ok, 100)).toEqual([]);
    expect(checkUpload({ ...ok, packageName: 'Bad Name', version: '5.5', fileName: '../x.js', sizeBytes: 101 }, 100).map((d) => d.path)).toEqual(['package', 'version', 'file', 'body']);
    expect(checkUpload({ ...ok, format: 'CSS' }, 100).map((d) => d.path)).toEqual(['file']);
    expect(checkContent(new Uint8Array([0x61, 0]))[0]?.path).toBe('body');
    expect(checkContent(new Uint8Array([0xff, 0xfe]))[0]?.path).toBe('body');
    expect(checkContent(new TextEncoder().encode('ok ç'))).toEqual([]);
  });

  it('builds import lines', () => {
    expect(importLine('echarts')).toBe("import * as echarts from 'echarts';");
    expect(identifierFor('@scope/date-fns')).toBe('dateFns');
    expect(identifierFor('3d-lib')).toBe('_3dLib');
  });
});

describe('property order of the form', () => {
  const manifest = normalizeManifest({ name: 'w', properties: { Zeta: { baseType: 'STRING' }, Alpha: { baseType: 'NUMBER' }, Mid: { baseType: 'BOOLEAN' } } }, 'w');

  it("follows the module's exported manifest; names it does not list follow alphabetically", () => {
    const module = Object.freeze(Object.assign(Object.create(null) as object, { manifest: { properties: { Mid: {}, Zeta: {} } } }));
    const order = moduleManifestOrder(module);
    expect(order).toEqual(['Mid', 'Zeta']);
    expect(Object.keys(orderProperties(manifest, order).properties)).toEqual(['Mid', 'Zeta', 'Alpha']);
  });

  it('is alphabetical without a module manifest', () => {
    expect(moduleManifestOrder({})).toBeUndefined();
    expect(moduleManifestOrder(undefined)).toBeUndefined();
    expect(Object.keys(orderProperties(manifest).properties)).toEqual(['Alpha', 'Mid', 'Zeta']);
  });
});
