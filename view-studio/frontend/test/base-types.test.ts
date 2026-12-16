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
import {
  BASE_TYPES, baseTypeOf, conversion, convert, normalizeDataTable, readPath, type BaseType,
} from '../src/core/base-types.js';

/** docs/widgets.md, row by row: yes / parse (conditional) / no. */
const MATRIX: Record<BaseType, Record<BaseType, 'yes' | 'conditional' | 'no'>> = {
  STRING: { STRING: 'yes', NUMBER: 'conditional', BOOLEAN: 'conditional', DATETIME: 'conditional', DATATABLE: 'no', JSON: 'yes', ANY: 'yes' },
  NUMBER: { STRING: 'yes', NUMBER: 'yes', BOOLEAN: 'yes', DATETIME: 'yes', DATATABLE: 'no', JSON: 'yes', ANY: 'yes' },
  BOOLEAN: { STRING: 'yes', NUMBER: 'yes', BOOLEAN: 'yes', DATETIME: 'no', DATATABLE: 'no', JSON: 'yes', ANY: 'yes' },
  DATETIME: { STRING: 'yes', NUMBER: 'yes', BOOLEAN: 'no', DATETIME: 'yes', DATATABLE: 'no', JSON: 'yes', ANY: 'yes' },
  DATATABLE: { STRING: 'no', NUMBER: 'no', BOOLEAN: 'no', DATETIME: 'no', DATATABLE: 'yes', JSON: 'yes', ANY: 'yes' },
  JSON: { STRING: 'yes', NUMBER: 'no', BOOLEAN: 'no', DATETIME: 'no', DATATABLE: 'conditional', JSON: 'yes', ANY: 'yes' },
  ANY: { STRING: 'yes', NUMBER: 'yes', BOOLEAN: 'yes', DATETIME: 'yes', DATATABLE: 'yes', JSON: 'yes', ANY: 'yes' },
};

/** One sample value per source type. */
const SAMPLE: Record<BaseType, unknown> = {
  STRING: 'hello', NUMBER: 42, BOOLEAN: true, DATETIME: Date.UTC(2026, 11, 15, 10, 0, 0),
  DATATABLE: [{ a: 1 }], JSON: { rows: [{ a: 1 }], columns: [] }, ANY: 'x',
};

describe('conversion matrix', () => {
  it('covers all 49 pairs exactly as docs/views.md, Type conversion', () => {
    expect(BASE_TYPES).toHaveLength(7);
    let n = 0;
    for (const from of BASE_TYPES) {
      for (const to of BASE_TYPES) {
        expect(conversion(from, to), `${from} -> ${to}`).toBe(MATRIX[from][to]);
        n++;
      }
    }
    expect(n).toBe(49);
  });

  it('a pair marked no always fails, null and undefined pass through every pair', () => {
    for (const from of BASE_TYPES) {
      for (const to of BASE_TYPES) {
        expect(convert(null, from, to)).toEqual({ ok: true, value: null });
        expect(convert(undefined, from, to)).toEqual({ ok: true, value: undefined });
        const r = convert(SAMPLE[from], from, to);
        if (MATRIX[from][to] === 'no') expect(r.ok, `${from} -> ${to}`).toBe(false);
        if (MATRIX[from][to] === 'yes' && from !== 'ANY') expect(r.ok, `${from} -> ${to}`).toBe(true);
      }
    }
  });
});

describe('convert', () => {
  it('STRING to NUMBER: trimmed Number(), not finite fails, blank is null', () => {
    expect(convert(' 21.5 ', 'STRING', 'NUMBER')).toEqual({ ok: true, value: 21.5 });
    expect(convert('1e3', 'STRING', 'NUMBER')).toEqual({ ok: true, value: 1000 });
    expect(convert('abc', 'STRING', 'NUMBER').ok).toBe(false);
    expect(convert('Infinity', 'STRING', 'NUMBER').ok).toBe(false);
    expect(convert('   ', 'STRING', 'NUMBER')).toEqual({ ok: true, value: null });
    expect(convert('', 'STRING', 'BOOLEAN')).toEqual({ ok: true, value: null });
    expect(convert('', 'ANY', 'DATETIME')).toEqual({ ok: true, value: null });
    expect(convert('', 'STRING', 'STRING')).toEqual({ ok: true, value: '' });
  });

  it('STRING to BOOLEAN: the eight words, case insensitive', () => {
    for (const [text, value] of [['true', true], ['FALSE', false], ['1', true], ['0', false], ['Yes', true], ['no', false], ['ON', true], [' off ', false]] as const) {
      expect(convert(text, 'STRING', 'BOOLEAN')).toEqual({ ok: true, value });
    }
    expect(convert('maybe', 'STRING', 'BOOLEAN').ok).toBe(false);
    expect(convert('2', 'STRING', 'BOOLEAN').ok).toBe(false);
  });

  it('STRING to DATETIME: ISO-8601 to epoch ms; other text fails', () => {
    expect(convert('2026-12-15T10:00:00Z', 'STRING', 'DATETIME')).toEqual({ ok: true, value: Date.UTC(2026, 11, 15, 10) });
    expect(convert('2026-12-15', 'STRING', 'DATETIME')).toEqual({ ok: true, value: Date.UTC(2026, 11, 15) });
    expect(convert('15.12.2026', 'STRING', 'DATETIME').ok).toBe(false);
    expect(convert('1702634400000', 'STRING', 'DATETIME').ok).toBe(false);
  });

  it('NUMBER, BOOLEAN, DATETIME conversions', () => {
    expect(convert(5, 'NUMBER', 'DATETIME')).toEqual({ ok: true, value: 5 });
    expect(convert(0, 'NUMBER', 'BOOLEAN')).toEqual({ ok: true, value: false });
    expect(convert(-3, 'NUMBER', 'BOOLEAN')).toEqual({ ok: true, value: true });
    expect(convert(7, 'NUMBER', 'STRING')).toEqual({ ok: true, value: '7' });
    expect(convert(true, 'BOOLEAN', 'NUMBER')).toEqual({ ok: true, value: 1 });
    expect(convert(false, 'BOOLEAN', 'STRING')).toEqual({ ok: true, value: 'false' });
    expect(convert(Date.UTC(2026, 0, 2), 'DATETIME', 'STRING')).toEqual({ ok: true, value: '2026-01-02T00:00:00.000Z' });
    expect(convert('2026-01-02T00:00:00Z', 'DATETIME', 'NUMBER')).toEqual({ ok: true, value: Date.UTC(2026, 0, 2) });
    expect(convert(Number.NaN, 'NUMBER', 'NUMBER').ok).toBe(false);
  });

  it('JSON to STRING stringifies; a JSON string stays as it is', () => {
    expect(convert({ a: 1 }, 'JSON', 'STRING')).toEqual({ ok: true, value: '{"a":1}' });
    expect(convert('text', 'JSON', 'STRING')).toEqual({ ok: true, value: 'text' });
    expect(convert(3, 'JSON', 'STRING')).toEqual({ ok: true, value: '3' });
  });

  it('JSON to DATATABLE only for an array of objects or the {columns, rows} form', () => {
    expect(convert([{ a: 1 }, { a: 2 }], 'JSON', 'DATATABLE').ok).toBe(true);
    expect(convert([], 'JSON', 'DATATABLE').ok).toBe(true);
    expect(convert({ columns: [{ name: 'a' }], rows: [{ a: 1 }] }, 'JSON', 'DATATABLE').ok).toBe(true);
    expect(convert([1, 2], 'JSON', 'DATATABLE').ok).toBe(false);
    expect(convert({ a: 1 }, 'JSON', 'DATATABLE').ok).toBe(false);
  });

  it('ANY converts from the runtime type of the value', () => {
    expect(convert('12', 'ANY', 'NUMBER')).toEqual({ ok: true, value: 12 });
    expect(convert(12, 'ANY', 'STRING')).toEqual({ ok: true, value: '12' });
    expect(convert({ a: 1 }, 'ANY', 'NUMBER').ok).toBe(false);
    expect(convert([{ a: 1 }], 'ANY', 'STRING').ok).toBe(false);
    expect(convert({ a: 1 }, 'ANY', 'ANY')).toEqual({ ok: true, value: { a: 1 } });
  });
});

describe('helpers', () => {
  it('baseTypeOf guesses the runtime type', () => {
    expect(baseTypeOf('a')).toBe('STRING');
    expect(baseTypeOf(1)).toBe('NUMBER');
    expect(baseTypeOf(false)).toBe('BOOLEAN');
    expect(baseTypeOf(new Date())).toBe('DATETIME');
    expect(baseTypeOf([{ a: 1 }])).toBe('DATATABLE');
    expect(baseTypeOf({ columns: [], rows: [] })).toBe('DATATABLE');
    expect(baseTypeOf({ a: 1 })).toBe('JSON');
    expect(baseTypeOf([1])).toBe('JSON');
    expect(baseTypeOf(null)).toBe('ANY');
  });

  it('normalizeDataTable accepts both forms', () => {
    expect(normalizeDataTable([{ a: 1 }])).toEqual([{ a: 1 }]);
    expect(normalizeDataTable({ columns: [{ name: 'a' }], rows: [{ a: 2 }] })).toEqual([{ a: 2 }]);
    expect(normalizeDataTable('x')).toEqual([]);
    expect(normalizeDataTable([{ a: 1 }, 3])).toEqual([{ a: 1 }]);
  });

  it('readPath follows dots and indexes; undefined when missing', () => {
    const v = { a: { b: [{ c: 1 }, { c: 2 }] }, rows: [{ name: 'x' }] };
    expect(readPath(v, 'a.b[1].c')).toBe(2);
    expect(readPath(v, 'a.b.0.c')).toBe(1);
    expect(readPath(v, 'rows[0].name')).toBe('x');
    expect(readPath(v, 'a.x.y')).toBeUndefined();
    expect(readPath(v, 'a.b[5].c')).toBeUndefined();
    expect(readPath(v, '')).toBe(v);
    expect(readPath({ columns: [], rows: [{ q: 7 }] }, '[0].q')).toBe(7);
    expect(readPath(null, 'a')).toBeUndefined();
  });
});
