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

/** Test console form generation from a manifest (pure functions; the element is in pages/test-console.ts). */
import { isDataTable, valueMatchesBaseType } from './manifest.js';
import type { BaseType, WidgetManifest } from './types.js';

export type FieldKind = 'text' | 'number' | 'toggle' | 'datetime' | 'json' | 'select' | 'color' | 'code';

export interface FormField {
  name: string;
  baseType: BaseType;
  kind: FieldKind;
  defaultValue: unknown;
  options?: unknown[];
  isBindingSource: boolean;
  isBindingTarget: boolean;
  localizable: boolean;
  /**
   * True for a JSON property with `editor: "columns"`: the View Builder shows its column editor; elsewhere (the
   * test console) it stays a JSON text box.
   */
  columns?: boolean;
  /**
   * True for a STRING property with `editor: "menu"` (a menu name): the View Builder offers a picker of the realm's
   * menus, or a text box when the session may not list them; elsewhere a text box.
   */
  menu?: boolean;
  /** `editor: "state"` (STRING): a state definition name (the builder shows a picker). */
  state?: boolean;
  /** `editor: "theme"` (STRING): a theme name (the builder shows a picker). */
  theme?: boolean;
}

/** One field per manifest property, in manifest order. */
export function buildFormFields(manifest: WidgetManifest): FormField[] {
  return Object.entries(manifest.properties).map(([name, def]) => {
    let kind: FieldKind;
    switch (def.baseType) {
      case 'STRING': kind = def.editor === 'color' ? 'color' : def.editor === 'code' ? 'code' : 'text'; break;
      case 'NUMBER': kind = 'number'; break;
      case 'BOOLEAN': kind = 'toggle'; break;
      case 'DATETIME': kind = 'datetime'; break;
      default: kind = 'json';
    }
    if (def.editor === 'select' && Array.isArray(def.options) && def.options.length > 0) kind = 'select';
    const field: FormField = {
      name,
      baseType: def.baseType,
      kind,
      defaultValue: def.defaultValue,
      isBindingSource: def.isBindingSource === true,
      isBindingTarget: def.isBindingTarget === true,
      localizable: def.localizable === true,
    };
    if (kind === 'select') field.options = def.options;
    if (def.editor === 'columns' && kind === 'json') field.columns = true;
    if (def.editor === 'menu' && kind === 'text') field.menu = true;
    if (def.editor === 'state' && kind === 'text') field.state = true;
    if (def.editor === 'theme' && kind === 'text') field.theme = true;
    return field;
  });
}

export type ParsedInput = { ok: true; value: unknown } | { ok: false; error: string };

/** Turns the raw text of an input into a property value of the field's base type. */
export function parseFieldInput(field: FormField, raw: string | boolean): ParsedInput {
  if (field.kind === 'toggle') return { ok: true, value: raw === true || raw === 'true' };
  const text = typeof raw === 'string' ? raw : String(raw);
  switch (field.kind) {
    case 'text':
    case 'color':
    case 'code':
      return { ok: true, value: text };
    case 'number': {
      if (text.trim() === '') return { ok: true, value: null };
      const n = Number(text);
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, error: 'Enter a number' };
    }
    case 'datetime': {
      const t = text.trim();
      if (t === '') return { ok: true, value: null };
      if (/^-?\d+$/.test(t)) return { ok: true, value: Number(t) };
      // `datetime-local` gives a local time without zone; store it as an ISO-8601 instant.
      const d = new Date(t);
      return Number.isNaN(d.getTime()) ? { ok: false, error: 'Enter an ISO-8601 date and time or epoch milliseconds' }
        : { ok: true, value: /[zZ]|[+-]\d{2}:?\d{2}$/.test(t) ? t : d.toISOString() };
    }
    case 'select': {
      const option = (field.options ?? []).find((o) => String(o) === text);
      return option === undefined ? { ok: false, error: 'Choose an option' } : { ok: true, value: option };
    }
    case 'json': {
      let value: unknown;
      try {
        value = text.trim() === '' ? null : JSON.parse(text) as unknown;
      } catch (e) {
        return { ok: false, error: `Invalid JSON: ${e instanceof Error ? e.message : String(e)}` };
      }
      if (field.baseType === 'DATATABLE' && value !== null && !isDataTable(value)) {
        return { ok: false, error: 'A DATATABLE value is an array of row objects or {"columns": [...], "rows": [...]}' };
      }
      if (!valueMatchesBaseType(value, field.baseType)) return { ok: false, error: `Not a valid ${field.baseType} value` };
      return { ok: true, value };
    }
  }
}

/** The text an input shows for a value. */
export function formatFieldValue(field: FormField, value: unknown): string {
  if (value === undefined || value === null) return '';
  switch (field.kind) {
    case 'json': return JSON.stringify(value, null, 2);
    case 'datetime': {
      const d = typeof value === 'number' ? new Date(value) : new Date(String(value));
      if (Number.isNaN(d.getTime())) return String(value);
      // `datetime-local` wants local time without zone, seconds precision.
      const pad = (n: number): string => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }
    default: return typeof value === 'string' ? value : JSON.stringify(value);
  }
}

/** Values for a (new) manifest: keeps current values of properties that still exist with the same base type. */
export function reconcileValues(fields: readonly FormField[], previous: Record<string, unknown>,
  previousFields: readonly FormField[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const before = previousFields.find((p) => p.name === f.name);
    if (before && before.baseType === f.baseType && Object.prototype.hasOwnProperty.call(previous, f.name)) {
      out[f.name] = previous[f.name];
    } else if (f.defaultValue !== undefined) {
      out[f.name] = f.defaultValue;
    }
  }
  return out;
}
