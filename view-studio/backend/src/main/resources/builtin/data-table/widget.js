// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Can Otruş <canotrus@gmail.com>. Part of View Studio for OpenRemote, see LICENSE.
// Built-in widget "data-table" (View Studio). A paged <table> with row selection by mouse and keyboard.
//
// - Data: a DATATABLE, either an array of row objects or {columns: [{name, baseType}], rows: [...]}.
// - Columns: optional JSON list of {field, title, width, align, state} (a plain string is a field name; align is
//   left, center or right). Titles with "[[key]]" tokens are localized. "state" names a state definition of the
//   realm (docs/presentation.md, "Evaluation"): the cell takes the colour of the matching rule (or a badge), its icon (else a marker
//   of its tone) stands before the value, and the label is the cell's tooltip and part of its accessible text. Without Columns the columns are automatic: the declared
//   columns of the object form, else the fields of the first 20 rows in order of appearance, keeping only fields
//   with plain values (text, number, boolean; a field whose values are objects or arrays is left out), "name" first
//   and "id" last, at most 12 (AUTO_MAX_COLUMNS). The builder's column editor (editor "columns") offers the rest.
// - Further column members (all optional; without them a cell shows its plain value):
//   "format": numbers {decimals (0..10), thousands (false: no grouping), unit (appended), percent (0.25 is 25 %)};
//   dates {date: "date" | "time" | "datetime" | "relative"} (a number of milliseconds, an ISO text or a Date), also
//   as the plain text "date", "time", "datetime" or "relative". Formatted with Intl in the runtime locale
//   (ctx.locale); a value that is not a number (or not a date) is shown unformatted. "relative" is computed when the
//   cell is rendered (a refresh of Data or a locale change renders it again).
//   "display" (with "state"): "value" (default) the value; "label" the label of the matching rule instead of the
//   value (the value becomes the tooltip; no matching rule: the value); "both" the value and the label after it.
//   "marker": false shows no icon or tone marker before the value (the colour and the label stay).
//   The state rule, the selection and the row identity always use the raw value of the row, not the shown text.
// - Only one page (PageSize rows, default 50, at most 500) is in the DOM, so large data stays responsive.
// - Selection: click or Enter / Space on a row; with MultiSelect a click toggles the row. Every change of the
//   selection writes SelectedRow (the row selected last, else the first selected, else null) and SelectedRows (in
//   data order) and emits RowSelected {row, index, count}. A double click emits RowDoubleClicked {row, index}.
// - Keyboard: arrow keys, Home / End (page; with Ctrl the whole table), PageUp / PageDown move the focused row.
// - RowKey names the field that identifies a row: the selection then survives a refresh of Data (rows whose key
//   is gone are dropped). Without RowKey the field "id" identifies the rows when every row has a distinct, non-empty
//   one (asset rows do); otherwise a refresh of Data clears the selection. Changes caused by a refresh write the two
//   properties (only when the selected rows changed, so a live patch of another row writes nothing) but do not emit
//   RowSelected; the selected row written is the refreshed object.
// - A refresh of Data keeps the page, the focused row (by its key) and the scroll position: the rows of the page are
//   updated in place (only cells whose text changed are touched). The same Data reference set again does nothing.
//
// The block between the @view-studio:manifest markers is generated from manifest.json exactly as the Widget
// Studio writes it, so that a clone stays managed by the IDE. Edit manifest.json, then regenerate the block with
// node view-studio/backend/src/test/js/manifest_block.mjs --write (the unit tests and the smoke test check it).

// @view-studio:manifest:begin (generated from manifest.json; edit the Manifest tab)
export const manifest = {
  "name": "data-table",
  "displayName": "Data Table",
  "category": "Data",
  "icon": "table",
  "isContainer": false,
  "isFlexContainer": false,
  "defaultSize": {
    "width": 640,
    "height": 360
  },
  "properties": {
    "Data": {
      "baseType": "DATATABLE",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": []
    },
    "Columns": {
      "baseType": "JSON",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": null,
      "editor": "columns"
    },
    "SelectedRow": {
      "baseType": "JSON",
      "isBindingTarget": false,
      "isBindingSource": true,
      "defaultValue": null
    },
    "SelectedRows": {
      "baseType": "DATATABLE",
      "isBindingTarget": false,
      "isBindingSource": true,
      "defaultValue": []
    },
    "MultiSelect": {
      "baseType": "BOOLEAN",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": false,
      "editor": "toggle"
    },
    "RowKey": {
      "baseType": "STRING",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": "",
      "editor": "text"
    },
    "PageSize": {
      "baseType": "NUMBER",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": 50,
      "editor": "number"
    }
  },
  "events": [
    "RowSelected",
    "RowDoubleClicked"
  ],
  "services": [
    "ClearSelection",
    "SelectFirstRow"
  ]
};
// @view-studio:manifest:end

const DEFAULTS = Object.fromEntries(
  Object.entries(manifest.properties).map(([name, def]) => [name, def.defaultValue === undefined ? null : def.defaultValue])
);

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 500;
const COLUMN_SCAN_ROWS = 20;
const MAX_COLUMNS = 100;
/** At most this many automatic columns (Columns empty); the column editor of the builder offers the others. */
const AUTO_MAX_COLUMNS = 12;
const ALIGNS = ['left', 'center', 'right'];
const DISPLAYS = ['value', 'label', 'both'];
const DATE_FORMATS = ['date', 'time', 'datetime', 'relative'];
const MAX_UNIT = 20;
const MAX_CELL_TEXT = 200;
const WIDTH = /^[0-9]+(\.[0-9]+)?(px|%|em|rem|ch)$/;
const TOKEN = /\[\[([^\[\]]{1,200})\]\]/g;

/** A text through the localization of the host: every "[[key]]" is resolved with ctx.t(key, key). */
function localize(ctx, value) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (!ctx || typeof ctx.t !== 'function' || text.indexOf('[[') < 0) return text;
  return text.replace(TOKEN, (_m, key) => {
    try {
      const out = ctx.t(key, key);
      return out === null || out === undefined ? key : String(out);
    } catch (e) {
      return key;
    }
  });
}

/** A fixed text of the widget through ctx.t, with the English fallback. */
function text(ctx, key, fallback) {
  if (!ctx || typeof ctx.t !== 'function') return fallback;
  try {
    const out = ctx.t(key, fallback);
    return out === null || out === undefined || out === '' ? fallback : String(out);
  } catch (e) {
    return fallback;
  }
}

/** Property names of an update call: an array, a Set or an object of changed values; anything else means all. */
function changedNames(changed) {
  if (Array.isArray(changed)) return changed;
  if (changed instanceof Set) return [...changed];
  if (typeof changed === 'string') return [changed];
  if (changed && typeof changed === 'object') return Object.keys(changed);
  return Object.keys(DEFAULTS);
}

function readProp(ctx, name) {
  const v = ctx && typeof ctx.getProp === 'function' ? ctx.getProp(name) : undefined;
  return v === undefined ? DEFAULTS[name] : v;
}

/** Merges changed values into props and returns the merged names. */
function mergeProps(props, changed, allProps, ctx) {
  const source = allProps && typeof allProps === 'object' ? allProps
    : changed && typeof changed === 'object' && !Array.isArray(changed) && !(changed instanceof Set) ? changed : null;
  const names = [];
  for (const name of changedNames(changed)) {
    if (!(name in DEFAULTS)) continue;
    const v = source && name in source ? source[name] : readProp(ctx, name);
    props[name] = v === undefined ? DEFAULTS[name] : v;
    names.push(name);
  }
  return names;
}

function isRow(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseJson(value) {
  if (typeof value !== 'string') return value;
  if (value.trim() === '') return null;
  try {
    return JSON.parse(value);
  } catch (e) {
    return null;
  }
}

/** Rows and declared column names of a DATATABLE value in either form. */
function normalizeData(value) {
  const v = parseJson(value);
  let rows = [];
  let columns = null;
  if (Array.isArray(v)) {
    rows = v;
  } else if (isRow(v) && Array.isArray(v.rows)) {
    rows = v.rows;
    if (Array.isArray(v.columns)) {
      columns = v.columns.filter((c) => isRow(c) && typeof c.name === 'string' && c.name !== '').map((c) => c.name);
    }
  }
  if (!rows.every(isRow)) rows = rows.map((r) => (isRow(r) ? r : { value: r }));
  return { rows, columns };
}

/** Column definitions from the Columns property, or null when it does not define any. */
function parseColumns(value) {
  const v = parseJson(value);
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const c of v) {
    if (out.length >= MAX_COLUMNS) break;
    if (typeof c === 'string' && c !== '') {
      out.push({ field: c, title: c, width: null, align: '', state: '', display: 'value', format: null, marker: true });
    } else if (isRow(c) && typeof c.field === 'string' && c.field !== '') {
      out.push({
        field: c.field,
        title: typeof c.title === 'string' && c.title !== '' ? c.title : c.field,
        width: c.width,
        align: ALIGNS.includes(c.align) ? c.align : '',
        state: typeof c.state === 'string' ? c.state.trim() : '',
        display: DISPLAYS.includes(c.display) ? c.display : 'value',
        format: parseFormat(c.format),
        marker: c.marker !== false
      });
    }
  }
  return out.length ? out : null;
}

/** Number of fraction digits 0..10, or null when not given. */
function decimalsOf(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.min(10, Math.round(n))) : null;
}

/** The "format" member of a column: null (none), {date} or {decimals, thousands, unit, percent}. */
function parseFormat(value) {
  if (typeof value === 'string') return DATE_FORMATS.includes(value) ? { date: value } : value === 'percent' ? { percent: true } : null;
  if (!isRow(value)) return null;
  if (DATE_FORMATS.includes(value.date)) return { date: value.date };
  const out = {};
  const d = decimalsOf(value.decimals);
  if (d !== null) out.decimals = d;
  if (value.thousands === false) out.thousands = false;
  if (typeof value.unit === 'string' && value.unit.trim() !== '') out.unit = value.unit.trim().slice(0, MAX_UNIT);
  if (value.percent === true) out.percent = true;
  return Object.keys(out).length ? out : null;
}

/** A number from a number or a numeric text; null otherwise. */
function numberOf(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** A date from a number of milliseconds, a numeric or ISO text or a Date; null otherwise. */
function dateOf(value) {
  let d = null;
  if (value instanceof Date) d = value;
  else if (typeof value === 'number' && Number.isFinite(value)) d = new Date(value);
  else if (typeof value === 'string' && value.trim() !== '') {
    const t = value.trim();
    d = /^-?[0-9]+$/.test(t) ? new Date(Number(t)) : new Date(t);
  }
  return d && !Number.isNaN(d.getTime()) ? d : null;
}

/** The largest unit of a time difference (ms) for Intl.RelativeTimeFormat, and its rounded amount. */
const RELATIVE_STEPS = [['second', 60], ['minute', 60], ['hour', 24], ['day', 30], ['month', 12], ['year', Infinity]];
function relativeOf(ms) {
  let v = ms / 1000;
  for (const [unit, size] of RELATIVE_STEPS) {
    if (Math.abs(v) < size) return [Math.round(v), unit];
    v /= size;
  }
  return [Math.round(v), 'year'];
}

/** True when a value is shown as a plain cell: not an object or an array (a Date counts as plain). */
function isPlain(value) {
  return value === null || value === undefined || typeof value !== 'object' || value instanceof Date;
}

/**
 * Automatic columns: the declared columns of the object form, else the fields of the first rows in order of
 * appearance; fields whose sampled values include an object or an array are left out; "name" first, "id" last; at
 * most AUTO_MAX_COLUMNS ("id" counts and stays the last one).
 */
function defaultColumns(rows, declared) {
  let fields = declared && declared.length ? declared.slice(0, MAX_COLUMNS) : [];
  const sample = rows.slice(0, COLUMN_SCAN_ROWS);
  if (!fields.length) {
    const seen = new Set();
    for (const row of sample) {
      for (const key of Object.keys(row)) {
        if (!seen.has(key) && seen.size < MAX_COLUMNS) {
          seen.add(key);
          fields.push(key);
        }
      }
    }
  }
  fields = fields.filter((f) => sample.every((row) => isPlain(row[f])));
  const hasId = fields.includes('id');
  const rest = fields.filter((f) => f !== 'name' && f !== 'id');
  const ordered = [...(fields.includes('name') ? ['name'] : []), ...rest];
  const picked = ordered.slice(0, AUTO_MAX_COLUMNS - (hasId ? 1 : 0));
  if (hasId) picked.push('id');
  return picked.map((f) => ({ field: f, title: f, width: null, align: '', state: '', display: 'value', format: null, marker: true }));
}

function cssWidth(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return `${Math.min(value, 4000)}px`;
  if (typeof value === 'string' && WIDTH.test(value.trim())) return value.trim();
  return '';
}

function cellText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    let s;
    try {
      s = value instanceof Date ? value.toISOString() : JSON.stringify(value);
    } catch (e) {
      s = String(value);
    }
    if (s === undefined) s = String(value);
    return s.length > MAX_CELL_TEXT ? s.slice(0, MAX_CELL_TEXT - 1) + '…' : s;
  }
  const s = String(value);
  return s.length > MAX_CELL_TEXT ? s.slice(0, MAX_CELL_TEXT - 1) + '…' : s;
}

/** A marker per tone of a state definition, shown when the rule's icon cannot be drawn. */
const TONE_MARKERS = { good: '✓', warning: '▲', critical: '✕', info: 'ℹ', neutral: '•' };

// The icons of the studio's icon set (frontend src/ui/named-icons.ts), by name, as SVG path data
// (Material Design Icons by Pictogrammers, Apache-2.0, generated from @mdi/js). The block between the @view-studio:icons
// markers is generated from that set (the frontend test "menu icons" checks it). A rule's icon is the or-icon element
// when the page defines it (inside the Manager), else the icon of this set, else the tone's marker.
// @view-studio:icons:begin
const ICONS = {
  "view-dashboard": "M13,3V9H21V3M13,21H21V11H13M3,21H11V15H3M3,13H11V3H3V13Z",
  "home": "M10,20V14H14V20H19V12H22L12,3L2,12H5V20H10Z",
  "menu": "M3,6H21V8H3V6M3,11H21V13H3V11M3,16H21V18H3V16Z",
  "application-outline": "M21 2H3C1.9 2 1 2.9 1 4V20C1 21.1 1.9 22 3 22H21C22.1 22 23 21.1 23 20V4C23 2.9 22.1 2 21 2M21 20H3V6H21V20Z",
  "chart-line": "M16,11.78L20.24,4.45L21.97,5.45L16.74,14.5L10.23,10.75L5.46,19H22V21H2V3H4V17.54L9.5,8L16,11.78Z",
  "chart-bar": "M22,21H2V3H4V19H6V10H10V19H12V6H16V19H18V14H22V21Z",
  "chart-pie": "M11,2V22C5.9,21.5 2,17.2 2,12C2,6.8 5.9,2.5 11,2M13,2V11H22C21.5,6.2 17.8,2.5 13,2M13,13V22C17.7,21.5 21.5,17.8 22,13H13Z",
  "table-large": "M4,3H20A2,2 0 0,1 22,5V20A2,2 0 0,1 20,22H4A2,2 0 0,1 2,20V5A2,2 0 0,1 4,3M4,7V10H8V7H4M10,7V10H14V7H10M20,10V7H16V10H20M4,12V15H8V12H4M4,20H8V17H4V20M10,12V15H14V12H10M10,20H14V17H10V20M20,20V17H16V20H20M20,12H16V15H20V12Z",
  "file-chart": "M13,9H18.5L13,3.5V9M6,2H14L20,8V20A2,2 0 0,1 18,22H6C4.89,22 4,21.1 4,20V4C4,2.89 4.89,2 6,2M7,20H9V14H7V20M11,20H13V12H11V20M15,20H17V16H15V20Z",
  "file-document-outline": "M6,2A2,2 0 0,0 4,4V20A2,2 0 0,0 6,22H18A2,2 0 0,0 20,20V8L14,2H6M6,4H13V9H18V20H6V4M8,12V14H16V12H8M8,16V18H13V16H8Z",
  "format-list-bulleted": "M7,5H21V7H7V5M7,13V11H21V13H7M4,4.5A1.5,1.5 0 0,1 5.5,6A1.5,1.5 0 0,1 4,7.5A1.5,1.5 0 0,1 2.5,6A1.5,1.5 0 0,1 4,4.5M4,10.5A1.5,1.5 0 0,1 5.5,12A1.5,1.5 0 0,1 4,13.5A1.5,1.5 0 0,1 2.5,12A1.5,1.5 0 0,1 4,10.5M7,19V17H21V19H7M4,16.5A1.5,1.5 0 0,1 5.5,18A1.5,1.5 0 0,1 4,19.5A1.5,1.5 0 0,1 2.5,18A1.5,1.5 0 0,1 4,16.5Z",
  "cog": "M12,15.5A3.5,3.5 0 0,1 8.5,12A3.5,3.5 0 0,1 12,8.5A3.5,3.5 0 0,1 15.5,12A3.5,3.5 0 0,1 12,15.5M19.43,12.97C19.47,12.65 19.5,12.33 19.5,12C19.5,11.67 19.47,11.34 19.43,11L21.54,9.37C21.73,9.22 21.78,8.95 21.66,8.73L19.66,5.27C19.54,5.05 19.27,4.96 19.05,5.05L16.56,6.05C16.04,5.66 15.5,5.32 14.87,5.07L14.5,2.42C14.46,2.18 14.25,2 14,2H10C9.75,2 9.54,2.18 9.5,2.42L9.13,5.07C8.5,5.32 7.96,5.66 7.44,6.05L4.95,5.05C4.73,4.96 4.46,5.05 4.34,5.27L2.34,8.73C2.21,8.95 2.27,9.22 2.46,9.37L4.57,11C4.53,11.34 4.5,11.67 4.5,12C4.5,12.33 4.53,12.65 4.57,12.97L2.46,14.63C2.27,14.78 2.21,15.05 2.34,15.27L4.34,18.73C4.46,18.95 4.73,19.03 4.95,18.95L7.44,17.94C7.96,18.34 8.5,18.68 9.13,18.93L9.5,21.58C9.54,21.82 9.75,22 10,22H14C14.25,22 14.46,21.82 14.5,21.58L14.87,18.93C15.5,18.67 16.04,18.34 16.56,17.94L19.05,18.95C19.27,19.03 19.54,18.95 19.66,18.73L21.66,15.27C21.78,15.05 21.73,14.78 21.54,14.63L19.43,12.97Z",
  "tune": "M3,17V19H9V17H3M3,5V7H13V5H3M13,21V19H21V17H13V15H11V21H13M7,9V11H3V13H7V15H9V9H7M21,13V11H11V13H21M15,9H17V7H21V5H17V3H15V9Z",
  "account": "M12,4A4,4 0 0,1 16,8A4,4 0 0,1 12,12A4,4 0 0,1 8,8A4,4 0 0,1 12,4M12,14C16.42,14 20,15.79 20,18V20H4V18C4,15.79 7.58,14 12,14Z",
  "account-group": "M12,5.5A3.5,3.5 0 0,1 15.5,9A3.5,3.5 0 0,1 12,12.5A3.5,3.5 0 0,1 8.5,9A3.5,3.5 0 0,1 12,5.5M5,8C5.56,8 6.08,8.15 6.53,8.42C6.38,9.85 6.8,11.27 7.66,12.38C7.16,13.34 6.16,14 5,14A3,3 0 0,1 2,11A3,3 0 0,1 5,8M19,8A3,3 0 0,1 22,11A3,3 0 0,1 19,14C17.84,14 16.84,13.34 16.34,12.38C17.2,11.27 17.62,9.85 17.47,8.42C17.92,8.15 18.44,8 19,8M5.5,18.25C5.5,16.18 8.41,14.5 12,14.5C15.59,14.5 18.5,16.18 18.5,18.25V20H5.5V18.25M0,20V18.5C0,17.11 1.89,15.94 4.45,15.6C3.86,16.28 3.5,17.22 3.5,18.25V20H0M24,20H20.5V18.25C20.5,17.22 20.14,16.28 19.55,15.6C22.11,15.94 24,17.11 24,18.5V20Z",
  "bell": "M21,19V20H3V19L5,17V11C5,7.9 7.03,5.17 10,4.29C10,4.19 10,4.1 10,4A2,2 0 0,1 12,2A2,2 0 0,1 14,4C14,4.1 14,4.19 14,4.29C16.97,5.17 19,7.9 19,11V17L21,19M14,21A2,2 0 0,1 12,23A2,2 0 0,1 10,21",
  "alert": "M13 14H11V9H13M13 18H11V16H13M1 21H23L12 2L1 21Z",
  "alert-circle": "M13,13H11V7H13M13,17H11V15H13M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2Z",
  "information": "M13,9H11V7H13M13,17H11V11H13M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2Z",
  "help-circle": "M15.07,11.25L14.17,12.17C13.45,12.89 13,13.5 13,15H11V14.5C11,13.39 11.45,12.39 12.17,11.67L13.41,10.41C13.78,10.05 14,9.55 14,9C14,7.89 13.1,7 12,7A2,2 0 0,0 10,9H8A4,4 0 0,1 12,5A4,4 0 0,1 16,9C16,9.88 15.64,10.67 15.07,11.25M13,19H11V17H13M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12C22,6.47 17.5,2 12,2Z",
  "map": "M15,19L9,16.89V5L15,7.11M20.5,3C20.44,3 20.39,3 20.34,3L15,5.1L9,3L3.36,4.9C3.15,4.97 3,5.15 3,5.38V20.5A0.5,0.5 0 0,0 3.5,21C3.55,21 3.61,21 3.66,20.97L9,18.9L15,21L20.64,19.1C20.85,19 21,18.85 21,18.62V3.5A0.5,0.5 0 0,0 20.5,3Z",
  "map-marker": "M12,11.5A2.5,2.5 0 0,1 9.5,9A2.5,2.5 0 0,1 12,6.5A2.5,2.5 0 0,1 14.5,9A2.5,2.5 0 0,1 12,11.5M12,2A7,7 0 0,0 5,9C5,14.25 12,22 12,22C12,22 19,14.25 19,9A7,7 0 0,0 12,2Z",
  "domain": "M18,15H16V17H18M18,11H16V13H18M20,19H12V17H14V15H12V13H14V11H12V9H20M10,7H8V5H10M10,11H8V9H10M10,15H8V13H10M10,19H8V17H10M6,7H4V5H6M6,11H4V9H6M6,15H4V13H6M6,19H4V17H6M12,7V3H2V21H22V7H12Z",
  "cube-outline": "M21,16.5C21,16.88 20.79,17.21 20.47,17.38L12.57,21.82C12.41,21.94 12.21,22 12,22C11.79,22 11.59,21.94 11.43,21.82L3.53,17.38C3.21,17.21 3,16.88 3,16.5V7.5C3,7.12 3.21,6.79 3.53,6.62L11.43,2.18C11.59,2.06 11.79,2 12,2C12.21,2 12.41,2.06 12.57,2.18L20.47,6.62C20.79,6.79 21,7.12 21,7.5V16.5M12,4.15L6.04,7.5L12,10.85L17.96,7.5L12,4.15M5,15.91L11,19.29V12.58L5,9.21V15.91M19,15.91V9.21L13,12.58V19.29L19,15.91Z",
  "engine": "M7,4V6H10V8H7L5,10V13H3V10H1V18H3V15H5V18H8L10,20H18V16H20V19H23V9H20V12H18V8H12V6H15V4H7Z",
  "thermometer": "M15 13V5A3 3 0 0 0 9 5V13A5 5 0 1 0 15 13M12 4A1 1 0 0 1 13 5V8H11V5A1 1 0 0 1 12 4Z",
  "gauge": "M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2M12,4A8,8 0 0,1 20,12C20,14.4 19,16.5 17.3,18C15.9,16.7 14,16 12,16C10,16 8.2,16.7 6.7,18C5,16.5 4,14.4 4,12A8,8 0 0,1 12,4M14,5.89C13.62,5.9 13.26,6.15 13.1,6.54L11.81,9.77L11.71,10C11,10.13 10.41,10.6 10.14,11.26C9.73,12.29 10.23,13.45 11.26,13.86C12.29,14.27 13.45,13.77 13.86,12.74C14.12,12.08 14,11.32 13.57,10.76L13.67,10.5L14.96,7.29L14.97,7.26C15.17,6.75 14.92,6.17 14.41,5.96C14.28,5.91 14.15,5.89 14,5.89M10,6A1,1 0 0,0 9,7A1,1 0 0,0 10,8A1,1 0 0,0 11,7A1,1 0 0,0 10,6M7,9A1,1 0 0,0 6,10A1,1 0 0,0 7,11A1,1 0 0,0 8,10A1,1 0 0,0 7,9M17,9A1,1 0 0,0 16,10A1,1 0 0,0 17,11A1,1 0 0,0 18,10A1,1 0 0,0 17,9Z",
  "speedometer": "M12,16A3,3 0 0,1 9,13C9,11.88 9.61,10.9 10.5,10.39L20.21,4.77L14.68,14.35C14.18,15.33 13.17,16 12,16M12,3C13.81,3 15.5,3.5 16.97,4.32L14.87,5.53C14,5.19 13,5 12,5A8,8 0 0,0 4,13C4,15.21 4.89,17.21 6.34,18.65H6.35C6.74,19.04 6.74,19.67 6.35,20.06C5.96,20.45 5.32,20.45 4.93,20.07V20.07C3.12,18.26 2,15.76 2,13A10,10 0 0,1 12,3M22,13C22,15.76 20.88,18.26 19.07,20.07V20.07C18.68,20.45 18.05,20.45 17.66,20.06C17.27,19.67 17.27,19.04 17.66,18.65V18.65C19.11,17.2 20,15.21 20,13C20,12 19.81,11 19.46,10.1L20.67,8C21.5,9.5 22,11.18 22,13Z",
  "flash": "M7,2V13H10V22L17,10H13L17,2H7Z",
  "water": "M12,20A6,6 0 0,1 6,14C6,10 12,3.25 12,3.25C12,3.25 18,10 18,14A6,6 0 0,1 12,20Z",
  "fire": "M17.66 11.2C17.43 10.9 17.15 10.64 16.89 10.38C16.22 9.78 15.46 9.35 14.82 8.72C13.33 7.26 13 4.85 13.95 3C13 3.23 12.17 3.75 11.46 4.32C8.87 6.4 7.85 10.07 9.07 13.22C9.11 13.32 9.15 13.42 9.15 13.55C9.15 13.77 9 13.97 8.8 14.05C8.57 14.15 8.33 14.09 8.14 13.93C8.08 13.88 8.04 13.83 8 13.76C6.87 12.33 6.69 10.28 7.45 8.64C5.78 10 4.87 12.3 5 14.47C5.06 14.97 5.12 15.47 5.29 15.97C5.43 16.57 5.7 17.17 6 17.7C7.08 19.43 8.95 20.67 10.96 20.92C13.1 21.19 15.39 20.8 17.03 19.32C18.86 17.66 19.5 15 18.56 12.72L18.43 12.46C18.22 12 17.66 11.2 17.66 11.2M14.5 17.5C14.22 17.74 13.76 18 13.4 18.1C12.28 18.5 11.16 17.94 10.5 17.28C11.69 17 12.4 16.12 12.61 15.23C12.78 14.43 12.46 13.77 12.33 13C12.21 12.26 12.23 11.63 12.5 10.94C12.69 11.32 12.89 11.7 13.13 12C13.9 13 15.11 13.44 15.37 14.8C15.41 14.94 15.43 15.08 15.43 15.23C15.46 16.05 15.1 16.95 14.5 17.5H14.5Z",
  "lightbulb": "M12,2A7,7 0 0,0 5,9C5,11.38 6.19,13.47 8,14.74V17A1,1 0 0,0 9,18H15A1,1 0 0,0 16,17V14.74C17.81,13.47 19,11.38 19,9A7,7 0 0,0 12,2M9,21A1,1 0 0,0 10,22H14A1,1 0 0,0 15,21V20H9V21Z",
  "solar-power": "M11.45,2V5.55L15,3.77L11.45,2M10.45,8L8,10.46L11.75,11.71L10.45,8M2,11.45L3.77,15L5.55,11.45H2M10,2H2V10C2.57,10.17 3.17,10.25 3.77,10.25C7.35,10.26 10.26,7.35 10.27,3.75C10.26,3.16 10.17,2.57 10,2M17,22V16H14L19,7V13H22L17,22Z",
  "battery": "M16.67,4H15V2H9V4H7.33A1.33,1.33 0 0,0 6,5.33V20.67C6,21.4 6.6,22 7.33,22H16.67A1.33,1.33 0 0,0 18,20.67V5.33C18,4.6 17.4,4 16.67,4Z",
  "calendar": "M19,19H5V8H19M16,1V3H8V1H6V3H5C3.89,3 3,3.89 3,5V19A2,2 0 0,0 5,21H19A2,2 0 0,0 21,19V5C21,3.89 20.1,3 19,3H18V1M17,12H12V17H17V12Z",
  "clock-outline": "M12,20A8,8 0 0,0 20,12A8,8 0 0,0 12,4A8,8 0 0,0 4,12A8,8 0 0,0 12,20M12,2A10,10 0 0,1 22,12A10,10 0 0,1 12,22C6.47,22 2,17.5 2,12A10,10 0 0,1 12,2M12.5,7V12.25L17,14.92L16.25,16.15L11,13V7H12.5Z",
  "history": "M13.5,8H12V13L16.28,15.54L17,14.33L13.5,12.25V8M13,3A9,9 0 0,0 4,12H1L4.96,16.03L9,12H6A7,7 0 0,1 13,5A7,7 0 0,1 20,12A7,7 0 0,1 13,19C11.07,19 9.32,18.21 8.06,16.94L6.64,18.36C8.27,20 10.5,21 13,21A9,9 0 0,0 22,12A9,9 0 0,0 13,3",
  "wrench": "M22.7,19L13.6,9.9C14.5,7.6 14,4.9 12.1,3C10.1,1 7.1,0.6 4.7,1.7L9,6L6,9L1.6,4.7C0.4,7.1 0.9,10.1 2.9,12.1C4.8,14 7.5,14.5 9.8,13.6L18.9,22.7C19.3,23.1 19.9,23.1 20.3,22.7L22.6,20.4C23.1,20 23.1,19.3 22.7,19Z",
  "tools": "M21.71 20.29L20.29 21.71A1 1 0 0 1 18.88 21.71L7 9.85A3.81 3.81 0 0 1 6 10A4 4 0 0 1 2.22 4.7L4.76 7.24L5.29 6.71L6.71 5.29L7.24 4.76L4.7 2.22A4 4 0 0 1 10 6A3.81 3.81 0 0 1 9.85 7L21.71 18.88A1 1 0 0 1 21.71 20.29M2.29 18.88A1 1 0 0 0 2.29 20.29L3.71 21.71A1 1 0 0 0 5.12 21.71L10.59 16.25L7.76 13.42M20 2L16 4V6L13.83 8.17L15.83 10.17L18 8H20L22 4Z",
  "folder": "M10,4H4C2.89,4 2,4.89 2,6V18A2,2 0 0,0 4,20H20A2,2 0 0,0 22,18V8C22,6.89 21.1,6 20,6H12L10,4Z",
  "database": "M12,3C7.58,3 4,4.79 4,7C4,9.21 7.58,11 12,11C16.42,11 20,9.21 20,7C20,4.79 16.42,3 12,3M4,9V12C4,14.21 7.58,16 12,16C16.42,16 20,14.21 20,12V9C20,11.21 16.42,13 12,13C7.58,13 4,11.21 4,9M4,14V17C4,19.21 7.58,21 12,21C16.42,21 20,19.21 20,17V14C20,16.21 16.42,18 12,18C7.58,18 4,16.21 4,14Z",
  "server": "M4,1H20A1,1 0 0,1 21,2V6A1,1 0 0,1 20,7H4A1,1 0 0,1 3,6V2A1,1 0 0,1 4,1M4,9H20A1,1 0 0,1 21,10V14A1,1 0 0,1 20,15H4A1,1 0 0,1 3,14V10A1,1 0 0,1 4,9M4,17H20A1,1 0 0,1 21,18V22A1,1 0 0,1 20,23H4A1,1 0 0,1 3,22V18A1,1 0 0,1 4,17M9,5H10V3H9V5M9,13H10V11H9V13M9,21H10V19H9V21M5,3V5H7V3H5M5,11V13H7V11H5M5,19V21H7V19H5Z",
  "lan": "M10,2C8.89,2 8,2.89 8,4V7C8,8.11 8.89,9 10,9H11V11H2V13H6V15H5C3.89,15 3,15.89 3,17V20C3,21.11 3.89,22 5,22H9C10.11,22 11,21.11 11,20V17C11,15.89 10.11,15 9,15H8V13H16V15H15C13.89,15 13,15.89 13,17V20C13,21.11 13.89,22 15,22H19C20.11,22 21,21.11 21,20V17C21,15.89 20.11,15 19,15H18V13H22V11H13V9H14C15.11,9 16,8.11 16,7V4C16,2.89 15.11,2 14,2H10M10,4H14V7H10V4M5,17H9V20H5V17M15,17H19V20H15V17Z",
  "wifi": "M12,21L15.6,16.2C14.6,15.45 13.35,15 12,15C10.65,15 9.4,15.45 8.4,16.2L12,21M12,3C7.95,3 4.21,4.34 1.2,6.6L3,9C5.5,7.12 8.62,6 12,6C15.38,6 18.5,7.12 21,9L22.8,6.6C19.79,4.34 16.05,3 12,3M12,9C9.3,9 6.81,9.89 4.8,11.4L6.6,13.8C8.1,12.67 9.97,12 12,12C14.03,12 15.9,12.67 17.4,13.8L19.2,11.4C17.19,9.89 14.7,9 12,9Z",
  "monitor": "M21,16H3V4H21M21,2H3C1.89,2 1,2.89 1,4V16A2,2 0 0,0 3,18H10V20H8V22H16V20H14V18H21A2,2 0 0,0 23,16V4C23,2.89 22.1,2 21,2Z",
  "truck": "M18,18.5A1.5,1.5 0 0,1 16.5,17A1.5,1.5 0 0,1 18,15.5A1.5,1.5 0 0,1 19.5,17A1.5,1.5 0 0,1 18,18.5M19.5,9.5L21.46,12H17V9.5M6,18.5A1.5,1.5 0 0,1 4.5,17A1.5,1.5 0 0,1 6,15.5A1.5,1.5 0 0,1 7.5,17A1.5,1.5 0 0,1 6,18.5M20,8H17V4H3C1.89,4 1,4.89 1,6V17H3A3,3 0 0,0 6,20A3,3 0 0,0 9,17H15A3,3 0 0,0 18,20A3,3 0 0,0 21,17H23V12L20,8Z",
  "package-variant": "M2,10.96C1.5,10.68 1.35,10.07 1.63,9.59L3.13,7C3.24,6.8 3.41,6.66 3.6,6.58L11.43,2.18C11.59,2.06 11.79,2 12,2C12.21,2 12.41,2.06 12.57,2.18L20.47,6.62C20.66,6.72 20.82,6.88 20.91,7.08L22.36,9.6C22.64,10.08 22.47,10.69 22,10.96L21,11.54V16.5C21,16.88 20.79,17.21 20.47,17.38L12.57,21.82C12.41,21.94 12.21,22 12,22C11.79,22 11.59,21.94 11.43,21.82L3.53,17.38C3.21,17.21 3,16.88 3,16.5V10.96C2.7,11.13 2.32,11.14 2,10.96M12,4.15V4.15L12,10.85V10.85L17.96,7.5L12,4.15M5,15.91L11,19.29V12.58L5,9.21V15.91M19,15.91V12.69L14,15.59C13.67,15.77 13.3,15.76 13,15.6V19.29L19,15.91M13.85,13.36L20.13,9.73L19.55,8.72L13.27,12.35L13.85,13.36Z",
  "leaf": "M17,8C8,10 5.9,16.17 3.82,21.34L5.71,22L6.66,19.7C7.14,19.87 7.64,20 8,20C19,20 22,3 22,3C21,5 14,5.25 9,6.25C4,7.25 2,11.5 2,13.5C2,15.5 3.75,17.25 3.75,17.25C7,8 17,8 17,8Z",
  "star": "M12,17.27L18.18,21L16.54,13.97L22,9.24L14.81,8.62L12,2L9.19,8.62L2,9.24L7.45,13.97L5.82,21L12,17.27Z",
  "book-open-variant": "M12 21.5C10.65 20.65 8.2 20 6.5 20C4.85 20 3.15 20.3 1.75 21.05C1.65 21.1 1.6 21.1 1.5 21.1C1.25 21.1 1 20.85 1 20.6V6C1.6 5.55 2.25 5.25 3 5C4.11 4.65 5.33 4.5 6.5 4.5C8.45 4.5 10.55 4.9 12 6C13.45 4.9 15.55 4.5 17.5 4.5C18.67 4.5 19.89 4.65 21 5C21.75 5.25 22.4 5.55 23 6V20.6C23 20.85 22.75 21.1 22.5 21.1C22.4 21.1 22.35 21.1 22.25 21.05C20.85 20.3 19.15 20 17.5 20C15.8 20 13.35 20.65 12 21.5M12 8V19.5C13.35 18.65 15.8 18 17.5 18C18.7 18 19.9 18.15 21 18.5V7C19.9 6.65 18.7 6.5 17.5 6.5C15.8 6.5 13.35 7.15 12 8M13 11.5C14.11 10.82 15.6 10.5 17.5 10.5C18.41 10.5 19.26 10.59 20 10.78V9.23C19.13 9.08 18.29 9 17.5 9C15.73 9 14.23 9.28 13 9.84V11.5M17.5 11.67C15.79 11.67 14.29 11.93 13 12.46V14.15C14.11 13.5 15.6 13.16 17.5 13.16C18.54 13.16 19.38 13.24 20 13.4V11.9C19.13 11.74 18.29 11.67 17.5 11.67M20 14.57C19.13 14.41 18.29 14.33 17.5 14.33C15.67 14.33 14.17 14.6 13 15.13V16.82C14.11 16.16 15.6 15.83 17.5 15.83C18.54 15.83 19.38 15.91 20 16.07V14.57Z",
  "open-in-new": "M14,3V5H17.59L7.76,14.83L9.17,16.24L19,6.41V10H21V3M19,19H5V5H12V3H5C3.89,3 3,3.9 3,5V19A2,2 0 0,0 5,21H19A2,2 0 0,0 21,19V12H19V19Z",
  "link-variant": "M10.59,13.41C11,13.8 11,14.44 10.59,14.83C10.2,15.22 9.56,15.22 9.17,14.83C7.22,12.88 7.22,9.71 9.17,7.76V7.76L12.71,4.22C14.66,2.27 17.83,2.27 19.78,4.22C21.73,6.17 21.73,9.34 19.78,11.29L18.29,12.78C18.3,11.96 18.17,11.14 17.89,10.36L18.36,9.88C19.54,8.71 19.54,6.81 18.36,5.64C17.19,4.46 15.29,4.46 14.12,5.64L10.59,9.17C9.41,10.34 9.41,12.24 10.59,13.41M13.41,9.17C13.8,8.78 14.44,8.78 14.83,9.17C16.78,11.12 16.78,14.29 14.83,16.24V16.24L11.29,19.78C9.34,21.73 6.17,21.73 4.22,19.78C2.27,17.83 2.27,14.66 4.22,12.71L5.71,11.22C5.7,12.04 5.83,12.86 6.11,13.65L5.64,14.12C4.46,15.29 4.46,17.19 5.64,18.36C6.81,19.54 8.71,19.54 9.88,18.36L13.41,14.83C14.59,13.66 14.59,11.76 13.41,10.59C13,10.2 13,9.56 13.41,9.17Z",
  "email": "M20,8L12,13L4,8V6L12,11L20,6M20,4H4C2.89,4 2,4.89 2,6V18A2,2 0 0,0 4,20H20A2,2 0 0,0 22,18V6C22,4.89 21.1,4 20,4Z",
  "magnify": "M9.5,3A6.5,6.5 0 0,1 16,9.5C16,11.11 15.41,12.59 14.44,13.73L14.71,14H15.5L20.5,19L19,20.5L14,15.5V14.71L13.73,14.44C12.59,15.41 11.11,16 9.5,16A6.5,6.5 0 0,1 3,9.5A6.5,6.5 0 0,1 9.5,3M9.5,5C7,5 5,7 5,9.5C5,12 7,14 9.5,14C12,14 14,12 14,9.5C14,7 12,5 9.5,5Z",
  "play": "M8,5.14V19.14L19,12.14L8,5.14Z",
  "power": "M16.56,5.44L15.11,6.89C16.84,7.94 18,9.83 18,12A6,6 0 0,1 12,18A6,6 0 0,1 6,12C6,9.83 7.16,7.94 8.88,6.88L7.44,5.44C5.36,6.88 4,9.28 4,12A8,8 0 0,0 12,20A8,8 0 0,0 20,12C20,9.28 18.64,6.88 16.56,5.44M13,3H11V13H13",
  "lock": "M12,17A2,2 0 0,0 14,15C14,13.89 13.1,13 12,13A2,2 0 0,0 10,15A2,2 0 0,0 12,17M18,8A2,2 0 0,1 20,10V20A2,2 0 0,1 18,22H6A2,2 0 0,1 4,20V10C4,8.89 4.9,8 6,8H7V6A5,5 0 0,1 12,1A5,5 0 0,1 17,6V8H18M12,3A3,3 0 0,0 9,6V8H15V6A3,3 0 0,0 12,3Z",
  "logout": "M17 7L15.59 8.41L18.17 11H8V13H18.17L15.59 15.58L17 17L22 12M4 5H12V3H4C2.9 3 2 3.9 2 5V19C2 20.1 2.9 21 4 21H12V19H4V5Z",
  "puzzle": "M20.5,11H19V7C19,5.89 18.1,5 17,5H13V3.5A2.5,2.5 0 0,0 10.5,1A2.5,2.5 0 0,0 8,3.5V5H4A2,2 0 0,0 2,7V10.8H3.5C5,10.8 6.2,12 6.2,13.5C6.2,15 5,16.2 3.5,16.2H2V20A2,2 0 0,0 4,22H7.8V20.5C7.8,19 9,17.8 10.5,17.8C12,17.8 13.2,19 13.2,20.5V22H17A2,2 0 0,0 19,20V16H20.5A2.5,2.5 0 0,0 23,13.5A2.5,2.5 0 0,0 20.5,11Z",
  "web": "M16.36,14C16.44,13.34 16.5,12.68 16.5,12C16.5,11.32 16.44,10.66 16.36,10H19.74C19.9,10.64 20,11.31 20,12C20,12.69 19.9,13.36 19.74,14M14.59,19.56C15.19,18.45 15.65,17.25 15.97,16H18.92C17.96,17.65 16.43,18.93 14.59,19.56M14.34,14H9.66C9.56,13.34 9.5,12.68 9.5,12C9.5,11.32 9.56,10.65 9.66,10H14.34C14.43,10.65 14.5,11.32 14.5,12C14.5,12.68 14.43,13.34 14.34,14M12,19.96C11.17,18.76 10.5,17.43 10.09,16H13.91C13.5,17.43 12.83,18.76 12,19.96M8,8H5.08C6.03,6.34 7.57,5.06 9.4,4.44C8.8,5.55 8.35,6.75 8,8M5.08,16H8C8.35,17.25 8.8,18.45 9.4,19.56C7.57,18.93 6.03,17.65 5.08,16M4.26,14C4.1,13.36 4,12.69 4,12C4,11.31 4.1,10.64 4.26,10H7.64C7.56,10.66 7.5,11.32 7.5,12C7.5,12.68 7.56,13.34 7.64,14M12,4.03C12.83,5.23 13.5,6.57 13.91,8H10.09C10.5,6.57 11.17,5.23 12,4.03M18.92,8H15.97C15.65,6.75 15.19,5.55 14.59,4.44C16.43,5.07 17.96,6.34 18.92,8M12,2C6.47,2 2,6.5 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2Z",
  "pause": "M14,19H18V5H14M6,19H10V5H6V19Z",
  "stop": "M18,18H6V6H18V18Z",
  "swap-horizontal": "M21,9L17,5V8H10V10H17V13M7,11L3,15L7,19V16H14V14H7V11Z",
  "check": "M21,7L9,19L3.5,13.5L4.91,12.09L9,16.17L19.59,5.59L21,7Z",
  "check-circle": "M12 2C6.5 2 2 6.5 2 12S6.5 22 12 22 22 17.5 22 12 17.5 2 12 2M10 17L5 12L6.41 10.59L10 14.17L17.59 6.58L19 8L10 17Z",
  "close": "M19,6.41L17.59,5L12,10.59L6.41,5L5,6.41L10.59,12L5,17.59L6.41,19L12,13.41L17.59,19L19,17.59L13.41,12L19,6.41Z",
  "factory": "M4,18V20H8V18H4M4,14V16H14V14H4M10,18V20H14V18H10M16,14V16H20V14H16M16,18V20H20V18H16M2,22V8L7,12V8L12,12V8L17,12L18,2H21L22,12V22H2Z",
  "target": "M11,2V4.07C7.38,4.53 4.53,7.38 4.07,11H2V13H4.07C4.53,16.62 7.38,19.47 11,19.93V22H13V19.93C16.62,19.47 19.47,16.62 19.93,13H22V11H19.93C19.47,7.38 16.62,4.53 13,4.07V2M11,6.08V8H13V6.09C15.5,6.5 17.5,8.5 17.92,11H16V13H17.91C17.5,15.5 15.5,17.5 13,17.92V16H11V17.91C8.5,17.5 6.5,15.5 6.08,13H8V11H6.09C6.5,8.5 8.5,6.5 11,6.08M12,11A1,1 0 0,0 11,12A1,1 0 0,0 12,13A1,1 0 0,0 13,12A1,1 0 0,0 12,11Z"
};
// @view-studio:icons:end

const SVG_NS = 'http://www.w3.org/2000/svg';

/** The formatting of a cell value by a state definition through ctx.states (undefined: none). */
function evaluateState(ctx, name, value) {
  if (!name || !ctx || !ctx.states || typeof ctx.states.evaluate !== 'function') return undefined;
  try {
    return ctx.states.evaluate(name, value) || undefined;
  } catch (e) {
    return undefined;
  }
}

function hasOrIcon() {
  const registry = globalThis.customElements;
  return !!registry && typeof registry.get === 'function' && !!registry.get('or-icon');
}

/** An icon of the set as inline SVG, or null for a name outside it (or without createElementNS). */
function iconSvg(doc, name) {
  const path = Object.prototype.hasOwnProperty.call(ICONS, name) ? ICONS[name] : null;
  if (!path || typeof doc.createElementNS !== 'function') return null;
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('focusable', 'false');
  const d = doc.createElementNS(SVG_NS, 'path');
  d.setAttribute('d', path);
  svg.append(d);
  return svg;
}

function pageSizeOf(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), MAX_PAGE_SIZE) : DEFAULT_PAGE_SIZE;
}

export default class DataTableWidget {
  mount(container, ctx) {
    this._ctx = ctx;
    this._props = {};
    for (const name of Object.keys(DEFAULTS)) this._props[name] = readProp(ctx, name);
    this._abort = new AbortController();
    this._rows = [];
    this._declared = null;
    this._columns = [];
    this._keyIndex = null;
    this._key = '';
    this._selected = new Set();
    this._lastKey = null;
    this._page = 0;
    this._active = -1;
    this._rowEls = [];
    this._dataRef = undefined;
    this._headSignature = null;

    const doc = container.ownerDocument || document;
    this._doc = doc;
    const el = (tag, cls) => {
      const e = doc.createElement(tag);
      if (cls) e.className = cls;
      return e;
    };
    this._box = el('div', 'vs-table');
    this._box.setAttribute('part', 'box');
    const scroll = el('div', 'vs-table__scroll');
    this._table = el('table', 'vs-table__table');
    this._table.setAttribute('role', 'grid');
    this._table.setAttribute('aria-label', manifest.displayName);
    const thead = el('thead');
    this._headRow = el('tr');
    this._headRow.setAttribute('aria-rowindex', '1');
    thead.append(this._headRow);
    this._tbody = el('tbody');
    this._table.append(thead, this._tbody);
    scroll.append(this._table);
    this._empty = el('div', 'vs-table__empty');
    this._pager = el('div', 'vs-table__pager');
    this._prev = el('button', 'vs-table__page-button');
    this._prev.type = 'button';
    this._info = el('span', 'vs-table__info');
    this._info.setAttribute('aria-live', 'polite');
    this._next = el('button', 'vs-table__page-button');
    this._next.type = 'button';
    this._pager.append(this._prev, this._info, this._next);
    this._scroll = scroll;
    this._box.append(scroll, this._empty, this._pager);
    container.append(this._box);

    const options = { signal: this._abort.signal };
    this._tbody.addEventListener('click', (e) => this._onClick(e), options);
    this._tbody.addEventListener('dblclick', (e) => this._onDoubleClick(e), options);
    this._tbody.addEventListener('keydown', (e) => this._onKeyDown(e), options);
    this._prev.addEventListener('click', () => this._goToPage(this._page - 1), options);
    this._next.addEventListener('click', () => this._goToPage(this._page + 1), options);

    this._apply(Object.keys(DEFAULTS));
  }

  update(changedProps, allProps, ctx) {
    if (!this._box) return;
    if (ctx) this._ctx = ctx;
    this._apply(mergeProps(this._props, changedProps, allProps, this._ctx));
  }

  /** The host switched its locale: column titles, pager texts and state labels follow, without remounting. */
  localeChanged() {
    if (!this._box) return;
    this._renderHead();
    this._texts();
    this._renderBody();
  }

  /** The state definitions were reloaded: the state columns are formatted again. */
  statesChanged() {
    if (this._box) this._renderBody();
  }

  invoke(serviceName) {
    if (!this._box) return undefined;
    if (serviceName === 'ClearSelection') {
      if (this._selected.size > 0) {
        this._selected.clear();
        this._lastKey = null;
        this._renderBody();
        this._publish(true);
      }
    } else if (serviceName === 'SelectFirstRow') {
      if (this._rows.length > 0) this._select(0, false, true);
    }
    return undefined;
  }

  destroy() {
    if (this._abort) this._abort.abort();
    if (this._box) this._box.remove();
    if (this._selected) this._selected.clear();
    this._abort = this._box = this._table = this._headRow = this._tbody = this._scroll = this._dataRef = null;
    this._empty = this._pager = this._prev = this._next = this._info = null;
    this._rows = this._columns = this._declared = this._keyIndex = this._selected = this._rowEls = null;
    if (this._formats) this._formats.clear();
    this._formats = null;
    this._doc = this._ctx = this._props = null;
  }

  // --- state ---------------------------------------------------------------------------------------------------

  _apply(names) {
    const changed = new Set(names);
    // The same Data reference again (a host sending every value) needs no work.
    if (changed.has('Data') && this._props.Data === this._dataRef) changed.delete('Data');
    // SelectedRow and SelectedRows are outputs; the host echoing them back needs no work.
    if ([...changed].every((n) => n === 'SelectedRow' || n === 'SelectedRows')) return;
    const ctx = this._ctx;
    const hadSelection = this._selected.size > 0;
    let selectionChanged = false;
    if (changed.has('Data')) {
      // The focused row follows its key to its new index.
      const activeKey = this._active >= 0 && this._active < this._rows.length && this._key ? this._keyOf(this._active) : null;
      this._dataRef = this._props.Data;
      const data = normalizeData(this._props.Data);
      this._rows = data.rows;
      this._declared = data.columns;
      selectionChanged = this._rekey(false) || hadSelection;
      if (activeKey) {
        const i = this._indexOf(activeKey);
        if (i >= 0) this._active = i;
      }
    }
    if (changed.has('RowKey') && !changed.has('Data')) {
      // A new row identity: the old keys mean nothing any more.
      selectionChanged = this._rekey(true) || selectionChanged;
    }
    if (changed.has('MultiSelect') && this._props.MultiSelect !== true && this._selected.size > 1) {
      const keep = this._lastKey && this._selected.has(this._lastKey) ? this._lastKey : [...this._selected][0];
      this._selected = new Set([keep]);
      this._lastKey = keep;
      selectionChanged = true;
    }
    if (changed.has('Data') || changed.has('Columns')) {
      this._columns = parseColumns(this._props.Columns) || defaultColumns(this._rows, this._declared);
      this._renderHead();
    }
    const size = pageSizeOf(this._props.PageSize);
    const pages = Math.max(1, Math.ceil(this._rows.length / size));
    if (this._active >= this._rows.length) this._active = this._rows.length - 1;
    if (changed.has('PageSize') && this._active >= 0) this._page = Math.floor(this._active / size);
    this._page = Math.min(Math.max(0, this._page), pages - 1);
    this._table.setAttribute('aria-multiselectable', this._props.MultiSelect === true ? 'true' : 'false');
    this._table.setAttribute('aria-rowcount', String(this._rows.length + 1));
    this._texts();
    this._renderBody();
    if (selectionChanged) this._publish(false, true);
  }

  /** The fixed texts of the pager and the empty note. */
  _texts() {
    const ctx = this._ctx;
    this._prev.textContent = text(ctx, 'vs.table.previous', 'Previous');
    this._next.textContent = text(ctx, 'vs.table.next', 'Next');
    this._empty.textContent = text(ctx, 'vs.table.empty', 'No data');
  }

  /**
   * Rebuilds the key index after new data or a new RowKey and keeps the selected keys that still exist (never
   * without a key field, and never when clear is true). The key field is RowKey, else "id" when every row has a
   * distinct, non-empty one. Returns true when the selection was or is not empty.
   */
  _rekey(clear) {
    const rowKey = this._rowKey();
    this._key = '';
    this._keyIndex = null;
    if (rowKey) {
      this._key = rowKey;
      this._keyIndex = new Map();
      for (let i = 0; i < this._rows.length; i++) {
        const v = this._rows[i][rowKey];
        if (v !== null && v !== undefined) {
          const key = `k:${String(v)}`;
          if (!this._keyIndex.has(key)) this._keyIndex.set(key, i);
        }
      }
    } else if (this._rows.length > 0) {
      const index = new Map();
      for (let i = 0; i < this._rows.length; i++) {
        const v = this._rows[i].id;
        const key = v === null || v === undefined || v === '' ? '' : `k:${String(v)}`;
        if (!key || index.has(key)) {
          index.clear();
          break;
        }
        index.set(key, i);
      }
      if (index.size > 0) {
        this._key = 'id';
        this._keyIndex = index;
      }
    }
    const before = this._selected.size;
    const kept = new Set();
    if (!clear && this._keyIndex) {
      for (const key of this._selected) if (this._keyIndex.has(key)) kept.add(key);
    }
    this._selected = kept;
    if (this._lastKey && !kept.has(this._lastKey)) this._lastKey = null;
    return before > 0 || kept.size > 0;
  }

  _rowKey() {
    const k = this._props.RowKey;
    return typeof k === 'string' && k.trim() !== '' ? k.trim() : '';
  }

  _keyOf(index) {
    const rowKey = this._key;
    if (rowKey) {
      const v = this._rows[index][rowKey];
      if (v !== null && v !== undefined) return `k:${String(v)}`;
    }
    return `i:${index}`;
  }

  _indexOf(key) {
    if (key.startsWith('k:')) {
      return this._keyIndex && this._keyIndex.has(key) ? this._keyIndex.get(key) : -1;
    }
    const i = Number(key.slice(2));
    return Number.isInteger(i) && i >= 0 && i < this._rows.length ? i : -1;
  }

  _select(index, toggle, focusPage) {
    if (index < 0 || index >= this._rows.length) return;
    const key = this._keyOf(index);
    const multi = this._props.MultiSelect === true;
    let changed = true;
    if (multi && toggle) {
      if (this._selected.has(key)) this._selected.delete(key);
      else this._selected.add(key);
    } else if (this._selected.size === 1 && this._selected.has(key)) {
      changed = false;
    } else {
      this._selected.clear();
      this._selected.add(key);
    }
    this._lastKey = key;
    this._active = index;
    const size = pageSizeOf(this._props.PageSize);
    if (focusPage) this._page = Math.floor(index / size);
    this._renderBody();
    if (changed) this._publish(true);
  }

  /**
   * Writes SelectedRow and SelectedRows; emits RowSelected when {@code event}. With {@code onlyIfChanged} nothing is
   * written when the selected row objects are the ones written last (a refresh that did not touch them).
   */
  _publish(event, onlyIfChanged) {
    const indexes = [];
    for (const key of this._selected) {
      const i = this._indexOf(key);
      if (i >= 0) indexes.push(i);
    }
    indexes.sort((a, b) => a - b);
    const rows = indexes.map((i) => this._rows[i]);
    const last = this._lastKey && this._selected.has(this._lastKey) ? this._indexOf(this._lastKey) : -1;
    const index = last >= 0 ? last : indexes.length ? indexes[0] : -1;
    const row = index >= 0 ? this._rows[index] : null;
    if (onlyIfChanged && !event && row === this._props.SelectedRow && Array.isArray(this._props.SelectedRows)
      && rows.length === this._props.SelectedRows.length && rows.every((r, i) => r === this._props.SelectedRows[i])) {
      return;
    }
    this._props.SelectedRow = row;
    this._props.SelectedRows = rows;
    const ctx = this._ctx;
    if (ctx && typeof ctx.setProp === 'function') {
      ctx.setProp('SelectedRow', row);
      ctx.setProp('SelectedRows', rows);
    }
    if (event && ctx && typeof ctx.emit === 'function') {
      ctx.emit('RowSelected', { row, index, count: rows.length });
    }
  }

  // --- rendering -----------------------------------------------------------------------------------------------

  _renderHead() {
    const signature = JSON.stringify(this._columns.map((c) => [c.field, localize(this._ctx, c.title), cssWidth(c.width), c.align]));
    if (signature === this._headSignature) return;
    this._headSignature = signature;
    const cells = this._columns.map((c) => {
      const th = this._doc.createElement('th');
      th.setAttribute('scope', 'col');
      th.textContent = localize(this._ctx, c.title);
      const w = cssWidth(c.width);
      if (w) th.style.setProperty('width', w);
      if (c.align) th.style.setProperty('text-align', c.align);
      return th;
    });
    this._headRow.replaceChildren(...cells);
  }

  /**
   * The rows of the current page. Row and cell elements are reused (focus and scroll position stay); only what
   * differs from the DOM is written.
   */
  _renderBody() {
    const total = this._rows.length;
    const size = pageSizeOf(this._props.PageSize);
    const start = this._page * size;
    const end = Math.min(total, start + size);
    const scrollTop = this._scroll && typeof this._scroll.scrollTop === 'number' ? this._scroll.scrollTop : null;
    const old = this._rowEls || [];
    const els = [];
    for (let i = start; i < end; i++) {
      const k = i - start;
      const row = this._rows[i];
      let tr = old[k];
      if (!tr) {
        tr = this._doc.createElement('tr');
        this._tbody.append(tr);
      }
      const index = String(i);
      if (tr.dataset.index !== index) {
        tr.dataset.index = index;
        tr.setAttribute('aria-rowindex', String(i + 2));
      }
      const selected = this._selected.has(this._keyOf(i));
      const ariaSelected = selected ? 'true' : 'false';
      if (tr.getAttribute('aria-selected') !== ariaSelected) tr.setAttribute('aria-selected', ariaSelected);
      tr.classList.toggle('is-selected', selected);
      const cells = tr.children;
      for (let c = 0; c < this._columns.length; c++) {
        let td = cells[c];
        if (!td) {
          td = this._doc.createElement('td');
          tr.append(td);
        }
        const column = this._columns[c];
        const raw = row[column.field];
        const value = column.format ? this._formatCell(raw, column.format) : cellText(raw);
        const state = column.state ? evaluateState(this._ctx, column.state, raw) : undefined;
        if (state || td._vsState) this._renderStateCell(td, value, state, column);
        else if (td.textContent !== value) td.textContent = value;
        if ((td.style.getPropertyValue('text-align') || '') !== column.align) {
          if (column.align) td.style.setProperty('text-align', column.align);
          else td.style.removeProperty('text-align');
        }
      }
      for (let c = tr.children.length - 1; c >= this._columns.length; c--) tr.children[c].remove();
      els.push(tr);
    }
    for (let k = els.length; k < old.length; k++) old[k].remove();
    this._rowEls = els;
    if (scrollTop !== null && this._scroll.scrollTop !== scrollTop) this._scroll.scrollTop = scrollTop;
    this._updateTabStops();
    this._empty.hidden = total > 0;
    this._pager.hidden = total <= size;
    this._prev.disabled = this._page <= 0;
    this._next.disabled = end >= total;
    this._info.textContent = total > 0
      ? `${text(this._ctx, 'vs.table.rows', 'Rows')} ${start + 1}-${end} ${text(this._ctx, 'vs.table.of', 'of')} ${total}`
      : '';
  }

  /**
   * A cell of a state column: icon (or tone marker), value, and the label for assistive technology; colours of the
   * matching rule through custom properties (style.setProperty only). Written only when something changed.
   */
  _renderStateCell(td, value, r, column) {
    const display = column && r && typeof r.label === 'string' && r.label !== '' ? column.display : 'value';
    const marker = !column || column.marker !== false;
    const signature = r ? JSON.stringify([value, r.label, r.tone, r.color, r.background, r.icon, r.badge, r.bold, display, marker]) : '';
    if (td._vsState === signature && (r || td.textContent === value)) return;
    if (!r) {
      td._vsState = '';
      td.textContent = value;
      td.classList.remove('vs-table__state', 'vs-table__state--badge', 'vs-table__state--bold');
      td.removeAttribute('data-tone');
      td.removeAttribute('title');
      td.style.removeProperty('--vs-table-state-color');
      td.style.removeProperty('--vs-table-state-background');
      return;
    }
    td._vsState = signature;
    const doc = this._doc;
    const label = typeof r.label === 'string' ? r.label : '';
    td.classList.add('vs-table__state');
    td.classList.toggle('vs-table__state--badge', !!r.badge);
    td.classList.toggle('vs-table__state--bold', !!r.bold);
    if (r.tone) td.setAttribute('data-tone', r.tone);
    else td.removeAttribute('data-tone');
    if (r.color) td.style.setProperty('--vs-table-state-color', r.color);
    else td.style.removeProperty('--vs-table-state-color');
    if (r.background) td.style.setProperty('--vs-table-state-background', r.background);
    else td.style.removeProperty('--vs-table-state-background');
    // The tooltip is what the cell does not show: the label, or the value when the label replaces it.
    const tip = display === 'label' ? value : display === 'both' ? '' : label;
    if (tip) td.setAttribute('title', tip);
    else td.removeAttribute('title');
    const parts = [];
    const icon = doc.createElement('span');
    icon.className = 'vs-table__state-icon';
    icon.setAttribute('aria-hidden', 'true');
    let svg = null;
    if (!marker) {
      // "marker": false, no icon or tone marker.
    } else if (r.icon && hasOrIcon()) {
      const o = doc.createElement('or-icon');
      o.setAttribute('icon', r.icon);
      icon.append(o);
      parts.push(icon);
    } else if (r.icon && (svg = iconSvg(doc, r.icon))) {
      icon.append(svg);
      parts.push(icon);
    } else if (r.tone && TONE_MARKERS[r.tone]) {
      icon.textContent = TONE_MARKERS[r.tone];
      parts.push(icon);
    }
    const v = doc.createElement('span');
    v.className = 'vs-table__state-value';
    v.textContent = display === 'label' ? label : value;
    parts.push(v);
    if (display === 'both') {
      const l = doc.createElement('span');
      l.className = 'vs-table__state-label';
      l.textContent = label;
      parts.push(l);
    } else if (display === 'label' ? value : label) {
      // Visually hidden, so the accessible text has both: the value and the label.
      const sr = doc.createElement('span');
      sr.className = 'vs-table__sr';
      sr.textContent = ` (${display === 'label' ? value : label})`;
      parts.push(sr);
    }
    td.replaceChildren(...parts);
  }

  /** The text of a cell with a "format" member; a value that is not a number (or a date) stays unformatted. */
  _formatCell(raw, format) {
    if (raw === null || raw === undefined || raw === '') return '';
    const locale = this._ctx && typeof this._ctx.locale === 'string' && this._ctx.locale ? this._ctx.locale : undefined;
    if (format.date) {
      const d = dateOf(raw);
      if (!d) return cellText(raw);
      try {
        if (format.date === 'relative') {
          const [amount, unit] = relativeOf(d.getTime() - Date.now());
          return this._intl('RelativeTimeFormat', locale, { numeric: 'auto' }).format(amount, unit);
        }
        const options = format.date === 'date' ? { dateStyle: 'medium' } : format.date === 'time' ? { timeStyle: 'short' }
          : { dateStyle: 'medium', timeStyle: 'short' };
        return this._intl('DateTimeFormat', locale, options).format(d);
      } catch (e) {
        return d.toISOString();
      }
    }
    const n = numberOf(raw);
    if (n === null) return cellText(raw);
    const options = { useGrouping: format.thousands !== false };
    if (format.percent) options.style = 'percent';
    if (format.decimals !== undefined) {
      options.minimumFractionDigits = format.decimals;
      options.maximumFractionDigits = format.decimals;
    }
    let out;
    try {
      out = this._intl('NumberFormat', locale, options).format(n);
    } catch (e) {
      out = format.decimals !== undefined ? n.toFixed(format.decimals) : String(n);
    }
    return format.unit ? `${out}\u00a0${format.unit}` : out;
  }

  /** An Intl formatter, cached by kind, locale and options (an unknown locale falls back to the default). */
  _intl(kind, locale, options) {
    if (!this._formats) this._formats = new Map();
    const key = `${kind}|${locale || ''}|${JSON.stringify(options)}`;
    let f = this._formats.get(key);
    if (!f) {
      try {
        f = new Intl[kind](locale, options);
      } catch (e) {
        f = new Intl[kind](undefined, options);
      }
      this._formats.set(key, f);
    }
    return f;
  }

  /** Roving tab stop: the active row of the page, else the first row of the page. */
  _updateTabStops() {
    const size = pageSizeOf(this._props.PageSize);
    const start = this._page * size;
    const activeOnPage = this._active >= start && this._active < start + this._rowEls.length;
    this._rowEls.forEach((tr, k) => {
      tr.tabIndex = (activeOnPage ? start + k === this._active : k === 0) ? 0 : -1;
    });
  }

  _goToPage(page) {
    const size = pageSizeOf(this._props.PageSize);
    const pages = Math.max(1, Math.ceil(this._rows.length / size));
    const target = Math.min(Math.max(0, page), pages - 1);
    if (target === this._page) return;
    this._page = target;
    this._renderBody();
  }

  _moveActive(index) {
    const size = pageSizeOf(this._props.PageSize);
    this._active = index;
    const page = Math.floor(index / size);
    if (page !== this._page) {
      this._page = page;
      this._renderBody();
    } else {
      this._updateTabStops();
    }
    const tr = this._rowEls[index - this._page * size];
    if (tr && typeof tr.focus === 'function') tr.focus();
  }

  // --- events --------------------------------------------------------------------------------------------------

  _rowIndex(event) {
    let node = event.target;
    while (node && node !== this._tbody) {
      if (node.tagName === 'TR' && node.dataset && node.dataset.index !== undefined) {
        const i = Number(node.dataset.index);
        return Number.isInteger(i) && i >= 0 && i < this._rows.length ? i : -1;
      }
      node = node.parentNode;
    }
    return -1;
  }

  _onClick(event) {
    const i = this._rowIndex(event);
    if (i < 0) return;
    this._select(i, true, false);
    const tr = this._rowEls[i - this._page * pageSizeOf(this._props.PageSize)];
    if (tr && typeof tr.focus === 'function') tr.focus();
  }

  _onDoubleClick(event) {
    const i = this._rowIndex(event);
    if (i < 0) return;
    const ctx = this._ctx;
    if (ctx && typeof ctx.emit === 'function') ctx.emit('RowDoubleClicked', { row: this._rows[i], index: i });
  }

  _onKeyDown(event) {
    const total = this._rows.length;
    if (total === 0) return;
    const size = pageSizeOf(this._props.PageSize);
    const fromEvent = this._rowIndex(event);
    const i = fromEvent >= 0 ? fromEvent : Math.max(0, this._active);
    const pageStart = this._page * size;
    const pageEnd = Math.min(total, pageStart + size) - 1;
    let target;
    switch (event.key) {
      case 'ArrowDown':
        target = Math.min(total - 1, i + 1);
        break;
      case 'ArrowUp':
        target = Math.max(0, i - 1);
        break;
      case 'Home':
        target = event.ctrlKey ? 0 : pageStart;
        break;
      case 'End':
        target = event.ctrlKey ? total - 1 : pageEnd;
        break;
      case 'PageDown':
        target = Math.min(total - 1, i + size);
        break;
      case 'PageUp':
        target = Math.max(0, i - size);
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        this._select(i, true, false);
        return;
      default:
        return;
    }
    event.preventDefault();
    this._moveActive(target);
  }
}
