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
 * Base types of the View Studio widget and view contracts (docs/views.md, "Type conversion"; the conversion
 * matrix of docs/widgets.md). Pure functions, no DOM: used by the runtime, the builder model and the validator.
 *
 * DATETIME values are numbers (epoch milliseconds) inside the runtime.
 */

import { BASE_TYPES, type BaseType } from './types.js';

/** `BaseType` is declared once in `types.ts` (manifest shapes) and re-exported here. */
export { BASE_TYPES, type BaseType };

export type Conversion = 'yes' | 'conditional' | 'no';

export type ConvertResult = { ok: true; value: unknown } | { ok: false; reason: string };

const Y: Conversion = 'yes';
const C: Conversion = 'conditional';
const N: Conversion = 'no';

/** Rows: from; columns: STRING, NUMBER, BOOLEAN, DATETIME, DATATABLE, JSON, ANY. */
const MATRIX: Record<BaseType, Record<BaseType, Conversion>> = {
  STRING: { STRING: Y, NUMBER: C, BOOLEAN: C, DATETIME: C, DATATABLE: N, JSON: Y, ANY: Y },
  NUMBER: { STRING: Y, NUMBER: Y, BOOLEAN: Y, DATETIME: Y, DATATABLE: N, JSON: Y, ANY: Y },
  BOOLEAN: { STRING: Y, NUMBER: Y, BOOLEAN: Y, DATETIME: N, DATATABLE: N, JSON: Y, ANY: Y },
  DATETIME: { STRING: Y, NUMBER: Y, BOOLEAN: N, DATETIME: Y, DATATABLE: N, JSON: Y, ANY: Y },
  DATATABLE: { STRING: N, NUMBER: N, BOOLEAN: N, DATETIME: N, DATATABLE: Y, JSON: Y, ANY: Y },
  JSON: { STRING: Y, NUMBER: N, BOOLEAN: N, DATETIME: N, DATATABLE: C, JSON: Y, ANY: Y },
  ANY: { STRING: Y, NUMBER: Y, BOOLEAN: Y, DATETIME: Y, DATATABLE: Y, JSON: Y, ANY: Y }
};

export function isBaseType(value: unknown): value is BaseType {
  return typeof value === 'string' && (BASE_TYPES as readonly string[]).includes(value);
}

/** Static convertibility of a binding (matrix of docs/widgets.md). Unknown types: 'no'. */
export function conversion(from: BaseType, to: BaseType): Conversion {
  const row = MATRIX[from];
  return row?.[to] ?? 'no';
}

const ISO_8601 = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?)?$/i;

const BOOLEAN_WORDS: Record<string, boolean> = {
  true: true, false: false, '1': true, '0': false, yes: true, no: false, on: true, off: false
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

function isRowArray(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.every(isPlainObject);
}

function isColumnsRowsForm(value: unknown): value is { columns: unknown[]; rows: Record<string, unknown>[] } {
  return isPlainObject(value) && Array.isArray(value.columns) && isRowArray(value.rows);
}

/** Runtime guess for values of ANY sources. null and undefined give ANY. */
export function baseTypeOf(value: unknown): BaseType {
  if (value === null || value === undefined) return 'ANY';
  if (typeof value === 'string') return 'STRING';
  if (typeof value === 'number' || typeof value === 'bigint') return 'NUMBER';
  if (typeof value === 'boolean') return 'BOOLEAN';
  if (value instanceof Date) return 'DATETIME';
  if (isRowArray(value) || isColumnsRowsForm(value)) return 'DATATABLE';
  if (typeof value === 'object') return 'JSON';
  return 'ANY';
}

/** Both DATATABLE forms (array of row objects, `{columns, rows}`) to an array of row objects; anything else: []. */
export function normalizeDataTable(value: unknown): Record<string, unknown>[] {
  if (isRowArray(value)) return value;
  if (isColumnsRowsForm(value)) return value.rows;
  if (Array.isArray(value)) return value.filter(isPlainObject);
  return [];
}

const PATH_TOKEN = /([^.[\]]+)|\[(\d+)\]/g;

/** Splits "a.b[0].c" into ["a", "b", 0, "c"]. */
export function parsePath(path: string): (string | number)[] {
  const parts: (string | number)[] = [];
  for (const match of path.matchAll(PATH_TOKEN)) {
    if (match[2] !== undefined) parts.push(Number(match[2]));
    else if (match[1] !== undefined) parts.push(match[1]);
  }
  return parts;
}

/**
 * Reads a sub path ("a.b[0].c", "rows.0.name"). Undefined when any step is missing. An empty path returns the
 * value itself. A step into a DATATABLE in the `{columns, rows}` form by index reads its rows.
 */
export function readPath(value: unknown, path: string): unknown {
  let current: unknown = value;
  for (const part of parsePath(path)) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const index = typeof part === 'number' ? part : /^\d+$/.test(part) ? Number(part) : NaN;
      if (Number.isNaN(index)) {
        if (part === 'length') { current = current.length; continue; }
        return undefined;
      }
      current = current[index];
      continue;
    }
    if (typeof current !== 'object') return undefined;
    if (typeof part === 'number' && isColumnsRowsForm(current)) {
      current = current.rows[part];
      continue;
    }
    const record = current as Record<string, unknown>;
    const key = String(part);
    if (!Object.prototype.hasOwnProperty.call(record, key)) return undefined;
    current = record[key];
  }
  return current;
}

function fail(reason: string): ConvertResult {
  return { ok: false, reason };
}

function ok(value: unknown): ConvertResult {
  return { ok: true, value };
}

function describe(value: unknown): string {
  try {
    const text = JSON.stringify(value) ?? String(value);
    return text.length > 60 ? `${text.slice(0, 57)}...` : text;
  } catch {
    return String(value);
  }
}

function parseIso(text: string): number | undefined {
  const trimmed = text.trim();
  if (!ISO_8601.test(trimmed)) return undefined;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : undefined;
}

function toStringValue(value: unknown, from: BaseType): ConvertResult {
  if (typeof value === 'string') return ok(value);
  if (from === 'DATETIME' && typeof value === 'number') {
    if (!Number.isFinite(value)) return fail(`${describe(value)} is not a valid DATETIME`);
    return ok(new Date(value).toISOString());
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? ok(value.toISOString()) : fail('invalid Date');
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return ok(String(value));
  try {
    return ok(JSON.stringify(value));
  } catch (error) {
    return fail(`value cannot be stringified: ${(error as Error).message}`);
  }
}

function toNumberValue(value: unknown): ConvertResult {
  if (typeof value === 'number') return Number.isFinite(value) ? ok(value) : fail(`${describe(value)} is not finite`);
  if (typeof value === 'bigint') return ok(Number(value));
  if (typeof value === 'boolean') return ok(value ? 1 : 0);
  if (value instanceof Date) return toNumberValue(value.getTime());
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return ok(parsed);
    const iso = parseIso(trimmed);
    if (iso !== undefined) return ok(iso);
    return fail(`${describe(value)} is not a NUMBER`);
  }
  return fail(`${describe(value)} is not a NUMBER`);
}

function toBooleanValue(value: unknown): ConvertResult {
  if (typeof value === 'boolean') return ok(value);
  if (typeof value === 'number') return Number.isNaN(value) ? fail('NaN is not a BOOLEAN') : ok(value !== 0);
  if (typeof value === 'string') {
    const word = BOOLEAN_WORDS[value.trim().toLowerCase()];
    return word === undefined ? fail(`${describe(value)} is not a BOOLEAN`) : ok(word);
  }
  return fail(`${describe(value)} is not a BOOLEAN`);
}

function toDatetimeValue(value: unknown): ConvertResult {
  if (typeof value === 'number') return Number.isFinite(value) ? ok(value) : fail(`${describe(value)} is not a DATETIME`);
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ok(ms) : fail('invalid Date');
  }
  if (typeof value === 'string') {
    const ms = parseIso(value);
    return ms === undefined ? fail(`${describe(value)} is not an ISO-8601 date`) : ok(ms);
  }
  return fail(`${describe(value)} is not a DATETIME`);
}

function toDataTableValue(value: unknown): ConvertResult {
  if (isRowArray(value) || isColumnsRowsForm(value)) return ok(value);
  return fail('only an array of objects or the {columns, rows} form is a DATATABLE value');
}

/**
 * Converts a value from one base type to another. null and undefined pass through unchanged. A pair the matrix
 * marks 'no' always fails. Values of ANY sources are converted from their runtime type (baseTypeOf).
 * An empty or blank text converted to NUMBER, BOOLEAN or DATETIME is null (no value), not a failure: an empty
 * text input means "nothing entered" (docs/views.md, "Bindings").
 */
export function convert(value: unknown, from: BaseType, to: BaseType): ConvertResult {
  if (value === null || value === undefined) return ok(value);
  if (conversion(from, to) === 'no') return fail(`${from} cannot be converted to ${to}`);
  if (to === 'ANY') return ok(value);
  if (typeof value === 'string' && value.trim() === '' && (to === 'NUMBER' || to === 'BOOLEAN' || to === 'DATETIME')) {
    return ok(null);
  }
  if (from === 'ANY') {
    const actual = baseTypeOf(value);
    if (actual !== 'ANY' && conversion(actual, to) === 'no') {
      return fail(`value of type ${actual} cannot be converted to ${to}`);
    }
    return convert(value, actual === 'ANY' ? 'JSON' : actual, to);
  }
  switch (to) {
    case 'STRING': return toStringValue(value, from);
    case 'NUMBER': return toNumberValue(value);
    case 'BOOLEAN': return toBooleanValue(value);
    case 'DATETIME': return toDatetimeValue(value);
    case 'DATATABLE': return toDataTableValue(value);
    case 'JSON': return ok(value instanceof Date ? value.getTime() : value);
    default: return fail(`unknown target type ${String(to)}`);
  }
}
