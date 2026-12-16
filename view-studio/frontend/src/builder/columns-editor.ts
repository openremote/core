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
 * The column editor of the Properties panel (docs/views.md, "The View Builder"): a widget property whose manifest definition has
 * `editor: "columns"` (base type JSON, docs/widgets.md) is edited as a list of table columns instead of a
 * JSON text box: field, header label, optional width, alignment and state definition (docs/presentation.md, "Evaluation": a text
 * box with the realm's definition names as suggestions); add, remove, move up / down (buttons and
 * Alt+Up / Alt+Down); "Add from data" lists the known fields of whatever is bound to the widget's table property
 * (the same known fields as the bind popover, with "Load fields" and Test results) for multi-select; "Reset to
 * automatic" removes the property. "Edit as JSON" shows the raw value.
 *
 * Stored value (contract of the data-table's `Columns`): an array of `{"field", "title"?, "width"?, "align"?,
 * "state"?, "display"?, "format"?, "marker"?}`; a plain string is a field name. `title` is written only when it
 * differs from the field, `state` only when it is not empty, `display` only when it is not "value", `marker` only
 * when false. Members the editor does not know are kept as they are.
 */
import { html, nothing, type TemplateResult } from 'lit';
import type { BaseType } from '../core/base-types.js';
import type { WidgetManifest } from '../core/types.js';
import { icon } from '../ui/icons.js';
import { t } from '../ui/i18n.js';
import type { FieldInfo } from './bind.js';
import { isPlainObject } from './model/index.js';
import type { OrViewBuilder } from './view-builder.js';

export type ColumnAlign = '' | 'left' | 'center' | 'right';
/** What a state column shows: '' = the value (default), the rule's label instead, or both. */
export type ColumnDisplay = '' | 'label' | 'both';
/** The kind of a column's `format`: '' = none (the value as it is). */
export type ColumnFormatKind = '' | 'number' | 'percent' | 'date' | 'time' | 'datetime' | 'relative';

/** The `format` member of a column: numbers or a date kind. */
export interface ColumnFormat {
  decimals?: number;
  thousands?: boolean;
  unit?: string;
  percent?: boolean;
  date?: 'date' | 'time' | 'datetime' | 'relative';
}

export interface ColumnRow {
  field: string;
  /** Header label; '' = the field name. */
  title: string;
  /** CSS width as typed ('' = automatic); a plain number means pixels. */
  width: string;
  align: ColumnAlign;
  /** A state definition name (docs/presentation.md, "Evaluation"); absent or '' = none. */
  state?: string;
  /** Label or both (absent = the value). */
  display?: ColumnDisplay;
  /** The stored `format` (absent = none). */
  format?: ColumnFormat;
  /** False = no icon or tone marker before the value. */
  marker?: false;
  /** Members the editor does not know, kept as they are. */
  extra?: Record<string, unknown>;
}

export const COLUMN_ALIGNS: readonly ColumnAlign[] = ['', 'left', 'center', 'right'];
export const COLUMN_DISPLAYS: readonly ColumnDisplay[] = ['', 'label', 'both'];
export const COLUMN_FORMAT_KINDS: readonly ColumnFormatKind[] = ['', 'number', 'percent', 'date', 'time', 'datetime', 'relative'];
const DATE_KINDS = ['date', 'time', 'datetime', 'relative'] as const;
const KNOWN_MEMBERS = ['field', 'title', 'width', 'align', 'state', 'display', 'format', 'marker'];
/** The longest unit the data-table shows. */
export const MAX_COLUMN_UNIT = 20;

/** The `format` of a stored column as the editor keeps it (the plain-text date forms become `{date}`); undefined: none. */
export function columnFormat(value: unknown): ColumnFormat | undefined {
  if (typeof value === 'string') {
    if ((DATE_KINDS as readonly string[]).includes(value)) return { date: value as ColumnFormat['date'] };
    return value === 'percent' ? { percent: true } : undefined;
  }
  if (!isPlainObject(value)) return undefined;
  if ((DATE_KINDS as readonly unknown[]).includes(value['date'])) return { date: value['date'] as ColumnFormat['date'] };
  const out: ColumnFormat = {};
  const d = value['decimals'];
  if (typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 10) out.decimals = d;
  if (value['thousands'] === false) out.thousands = false;
  if (typeof value['unit'] === 'string' && value['unit'].trim() !== '') out.unit = value['unit'].trim().slice(0, MAX_COLUMN_UNIT);
  if (value['percent'] === true) out.percent = true;
  return Object.keys(out).length ? out : undefined;
}

/** The kind of a format: a date kind, percent, number (decimals, thousands or unit) or '' (none). */
export function formatKind(format: ColumnFormat | undefined): ColumnFormatKind {
  if (!format) return '';
  if (format.date) return format.date;
  return format.percent ? 'percent' : 'number';
}

/**
 * The format of a kind, keeping the number members that still apply (decimals, thousands and unit for number and
 * percent); undefined for '' and for a number format without any member (that is the value as it is).
 */
export function formatOfKind(kind: ColumnFormatKind, previous: ColumnFormat | undefined): ColumnFormat | undefined {
  if (kind === '') return undefined;
  if (kind !== 'number' && kind !== 'percent') return { date: kind };
  const out: ColumnFormat = {};
  if (previous?.decimals !== undefined) out.decimals = previous.decimals;
  if (previous?.thousands === false) out.thousands = false;
  if (previous?.unit) out.unit = previous.unit;
  if (kind === 'percent') out.percent = true;
  // A number format without members still marks the column as numeric in the editor.
  return out;
}

/** The automatic columns of the data-table when `Columns` is empty: at most this many (same rule as its widget.js). */
export const AUTO_MAX_COLUMNS = 12;

/** The rows of a stored `Columns` value (array of names or `{field, title?, width?, align?}`); [] when none. */
export function columnRows(value: unknown): ColumnRow[] {
  let v = value;
  if (typeof v === 'string') {
    try { v = v.trim() === '' ? null : JSON.parse(v) as unknown; } catch { v = null; }
  }
  if (!Array.isArray(v)) return [];
  const out: ColumnRow[] = [];
  for (const c of v) {
    if (typeof c === 'string' && c !== '') {
      out.push({ field: c, title: '', width: '', align: '' });
    } else if (isPlainObject(c) && typeof c['field'] === 'string' && c['field'] !== '') {
      const w = c['width'];
      const align = COLUMN_ALIGNS.includes(c['align'] as ColumnAlign) ? c['align'] as ColumnAlign : '';
      const row: ColumnRow = {
        field: c['field'],
        title: typeof c['title'] === 'string' && c['title'] !== c['field'] ? c['title'] : '',
        width: typeof w === 'number' && Number.isFinite(w) ? String(w) : typeof w === 'string' ? w : '',
        align,
      };
      if (typeof c['state'] === 'string' && c['state'].trim() !== '') row.state = c['state'].trim();
      if (c['display'] === 'label' || c['display'] === 'both') row.display = c['display'];
      const format = columnFormat(c['format']);
      if (format) row.format = format;
      else if (isPlainObject(c['format']) && Object.keys(c['format']).length === 0) row.format = {};
      if (c['marker'] === false) row.marker = false;
      const extra = Object.fromEntries(Object.entries(c).filter(([k]) => !KNOWN_MEMBERS.includes(k)));
      if (Object.keys(extra).length) row.extra = extra;
      out.push(row);
    }
  }
  return out;
}

/** The stored value of edited rows: `undefined` (automatic) for no rows, else the canonical array. */
export function columnsValue(rows: readonly ColumnRow[]): unknown[] | undefined {
  const list = rows.filter((r) => r.field.trim() !== '');
  if (list.length === 0) return undefined;
  return list.map((r) => {
    const field = r.field.trim();
    const o: Record<string, unknown> = { field };
    const title = r.title.trim();
    if (title !== '' && title !== field) o['title'] = title;
    const width = r.width.trim();
    if (width !== '') o['width'] = /^\d+$/.test(width) ? Number(width) : width;
    if (r.align) o['align'] = r.align;
    const state = r.state?.trim() ?? '';
    if (state !== '') o['state'] = state;
    if (r.display) o['display'] = r.display;
    if (r.format) o['format'] = { ...r.format };
    if (r.marker === false) o['marker'] = false;
    return r.extra ? { ...o, ...r.extra } : o;
  });
}

/** True when a width text is accepted by the data-table: pixels as a number, or a number with px % em rem ch. */
export function isColumnWidth(text: string): boolean {
  const w = text.trim();
  return w === '' || /^\d+$/.test(w) || /^[0-9]+(\.[0-9]+)?(px|%|em|rem|ch)$/.test(w);
}

/**
 * The DATATABLE property whose fields a columns property lists: the binding target property `Data` of base type
 * DATATABLE when there is one, else the first DATATABLE binding target in manifest order.
 */
export function columnsSourceProperty(manifest: WidgetManifest): string | undefined {
  const entries = Object.entries(manifest.properties).filter(([, p]) => p.baseType === 'DATATABLE' && p.isBindingTarget === true);
  return (entries.find(([n]) => n === 'Data') ?? entries[0])?.[0];
}

/** Fields that the table shows automatically (the data-table rule): no JSON fields, `name` first, `id` last, at most 12. */
export function automaticFields(fields: readonly FieldInfo[]): string[] {
  const plain = fields.filter((f) => f.baseType !== 'JSON' && f.baseType !== 'DATATABLE').map((f) => f.name);
  const hasId = plain.includes('id');
  const ordered = [...(plain.includes('name') ? ['name'] : []), ...plain.filter((f) => f !== 'name' && f !== 'id')];
  const picked = ordered.slice(0, AUTO_MAX_COLUMNS - (hasId ? 1 : 0));
  if (hasId) picked.push('id');
  return picked;
}

/**
 * The automatic columns of rows, exactly as the data-table picks them: fields of the first 20 rows in order of
 * appearance, without fields that hold an object or an array, `name` first, `id` last, at most 12.
 */
export function automaticFromRows(rows: readonly unknown[]): string[] {
  const sample = rows.slice(0, 20).filter(isPlainObject);
  const seen: string[] = [];
  for (const row of sample) for (const k of Object.keys(row)) if (!seen.includes(k)) seen.push(k);
  const plain = seen.filter((f) => sample.every((row) => {
    const v = row[f];
    return v === null || v === undefined || typeof v !== 'object' || v instanceof Date;
  }));
  return automaticFields(plain.map((name) => ({ name })));
}

/** Moves the row at `index` by `delta` (-1 up, +1 down); the same list when it cannot move. */
export function moveRow<T>(rows: readonly T[], index: number, delta: number): T[] {
  const to = index + delta;
  if (index < 0 || index >= rows.length || to < 0 || to >= rows.length) return [...rows];
  const out = [...rows];
  const [row] = out.splice(index, 1);
  out.splice(to, 0, row as T);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Rendering

/** UI state of one column editor (by `<widget id>.<property>`), kept by the builder. */
export interface ColumnEditorState {
  json: boolean;
  /** "Add from data" is open; the fields ticked so far. */
  picking: boolean;
  picked: string[];
}

/**
 * The state definition of a column (docs/presentation.md, "Builder warnings"): the realm's definitions as a picker (the same as the
 * `state` editor hint), or a text box while they load or when they cannot be read. A name that is not listed stays
 * selectable (rule 23 warns about it).
 */
function statePicker(b: OrViewBuilder, value: string, i: number, listId: string, commit: (v: string) => void): TemplateResult {
  const label = t('b.col.state', { n: i + 1 });
  const names = b.stateNames;
  if (!names) {
    return html`<input type="text" class="col-state mono" list=${listId} aria-label=${label} placeholder=${t('b.col.stateNone')}
      .value=${value} spellcheck="false" @change=${(e: Event) => commit((e.target as HTMLInputElement).value.trim())}>`;
  }
  const fixed = ['good', 'warning', 'critical'].filter((n) => !names.includes(n));
  const known = value === '' || names.includes(value) || fixed.includes(value);
  return html`<select class="col-state" aria-label=${label} .value=${value} @change=${(e: Event) => commit((e.target as HTMLSelectElement).value)}>
    <option value="" ?selected=${value === ''}>${t('b.col.stateNone')}</option>
    ${known ? nothing : html`<option value=${value} selected>${t('b.state.unknown', { name: value })}</option>`}
    ${names.map((n) => html`<option value=${n} ?selected=${n === value}>${n}</option>`)}
    ${fixed.length ? html`<optgroup label=${t('b.state.fixed')}>${fixed.map((n) => html`<option value=${n} ?selected=${n === value}>${n}</option>`)}</optgroup>` : nothing}
  </select>`;
}

/**
 * The format of a column (none, number, percent or a date kind; for numbers decimals, thousands and unit) and,
 * for a state column, what it shows (value, label, both) and whether the marker stands before it.
 */
function formatControls(r: ColumnRow, i: number, update: (patch: Partial<ColumnRow>) => void): TemplateResult {
  const kind = formatKind(r.format);
  const numeric = kind === 'number' || kind === 'percent';
  const setFormat = (patch: Partial<ColumnFormat>): void => {
    const next: ColumnFormat = { ...(r.format ?? {}), ...patch };
    for (const k of Object.keys(next) as Array<keyof ColumnFormat>) if (next[k] === undefined) delete next[k];
    update({ format: next });
  };
  const hasState = (r.state ?? '') !== '';
  return html`<div class="col-more">
    <select class="col-format" aria-label=${t('b.col.format', { n: i + 1 })} .value=${kind}
      @change=${(e: Event) => update({ format: formatOfKind((e.target as HTMLSelectElement).value as ColumnFormatKind, r.format) })}>
      ${COLUMN_FORMAT_KINDS.map((k) => html`<option value=${k} ?selected=${k === kind}>${t(`b.col.format.${k || 'none'}` as 'b.col.format.none')}</option>`)}
    </select>
    ${numeric ? html`<input type="number" class="col-decimals" min="0" max="10" step="1" aria-label=${t('b.col.decimals', { n: i + 1 })}
        placeholder=${t('b.col.decimalsAuto')} .value=${r.format?.decimals === undefined ? '' : String(r.format.decimals)}
        @change=${(e: Event) => {
          const v = (e.target as HTMLInputElement).value.trim();
          const n = Number(v);
          setFormat({ decimals: v === '' || !Number.isInteger(n) ? undefined : Math.max(0, Math.min(10, n)) });
        }}>
      <input type="text" class="col-unit" maxlength=${MAX_COLUMN_UNIT} aria-label=${t('b.col.unit', { n: i + 1 })} placeholder=${t('b.col.unitNone')}
        .value=${r.format?.unit ?? ''} @change=${(e: Event) => setFormat({ unit: (e.target as HTMLInputElement).value.trim() || undefined })}>
      <label class="check-inline"><input type="checkbox" .checked=${r.format?.thousands !== false}
        @change=${(e: Event) => setFormat({ thousands: (e.target as HTMLInputElement).checked ? undefined : false })}>${t('b.col.thousands')}</label>` : nothing}
    ${hasState ? html`<select class="col-display" aria-label=${t('b.col.display', { n: i + 1 })} .value=${r.display ?? ''}
        @change=${(e: Event) => { const v = (e.target as HTMLSelectElement).value as ColumnDisplay; update(v ? { display: v } : { display: undefined }); }}>
        ${COLUMN_DISPLAYS.map((d) => html`<option value=${d} ?selected=${d === (r.display ?? '')}>${t(`b.col.display.${d || 'value'}` as 'b.col.display.value')}</option>`)}
      </select>
      <label class="check-inline"><input type="checkbox" .checked=${r.marker !== false}
        @change=${(e: Event) => update((e.target as HTMLInputElement).checked ? { marker: undefined } : { marker: false })}>${t('b.col.marker')}</label>` : nothing}
  </div>`;
}

export function renderColumnsEditor(b: OrViewBuilder, id: string, property: string, manifest: WidgetManifest,
  value: unknown, bound: boolean, jsonControl: () => TemplateResult): TemplateResult {
  const key = `${id}.${property}`;
  const state: ColumnEditorState = b.columnEditors[key] ?? { json: false, picking: false, picked: [] };
  const setState = (patch: Partial<ColumnEditorState>): void => {
    const cur = b.columnEditors[key] ?? state;
    b.columnEditors = { ...b.columnEditors, [key]: { ...cur, ...patch } };
  };
  const toggleJson = html`<label class="row col-json"><input type="checkbox" .checked=${state.json}
    @change=${(e: Event) => setState({ json: (e.target as HTMLInputElement).checked })}>${t('b.col.asJson')}</label>`;
  if (state.json) return html`<div class="col-editor">${jsonControl()}${toggleJson}</div>`;

  const rows = columnRows(value);
  b.loadStateNames();
  const statesList = `col-states-${key}`;
  const sourceProperty = columnsSourceProperty(manifest);
  const known = sourceProperty ? b.columnFieldsOf(id, sourceProperty) : { fields: [] as FieldInfo[], loadKey: undefined, rows: undefined };
  const typeOf = (name: string): BaseType | undefined => known.fields.find((f) => f.name === name)?.baseType;
  const commit = (next: ColumnRow[]): void => b.setProperty(id, property, columnsValue(next));
  const errKey = `${id}.${property}`;
  const update = (i: number, patch: Partial<ColumnRow>): void => {
    const current = columnRows(b.nodeOf(id)?.Properties[property]);
    const next = current.map((r, j) => (j === i ? { ...r, ...patch } : r));
    if (patch.width !== undefined && !isColumnWidth(patch.width)) {
      b.fieldErrors = { ...b.fieldErrors, [errKey]: t('b.col.badWidth') };
      return;
    }
    if (b.fieldErrors[errKey]) { const n = { ...b.fieldErrors }; delete n[errKey]; b.fieldErrors = n; }
    commit(next);
  };
  const move = (i: number, delta: number): void => {
    const current = columnRows(b.nodeOf(id)?.Properties[property]);
    if (i + delta < 0 || i + delta >= current.length) return;
    commit(moveRow(current, i, delta));
    b.announce(t('b.col.moved', { field: current[i]?.field ?? '', position: i + delta + 1 }));
    void b.updateComplete.then(() => (b.renderRoot.querySelector(`[data-col-row="${i + delta}"] .col-field`) as HTMLElement | null)?.focus());
  };
  const remove = (i: number): void => {
    const current = columnRows(b.nodeOf(id)?.Properties[property]);
    const gone = current[i]?.field ?? '';
    commit(current.filter((_r, j) => j !== i));
    b.announce(t('b.col.removed', { field: gone }));
  };
  const add = (fields: string[]): void => {
    // Exactly the chosen fields, appended to the explicit columns (from automatic: they become the list; the
    // automatic columns are not copied in).
    const current = columnRows(b.nodeOf(id)?.Properties[property]);
    const have = new Set(current.map((r) => r.field));
    const next = [...current, ...fields.filter((f) => !have.has(f)).map((f) => ({ field: f, title: '', width: '', align: '' as ColumnAlign }))];
    commit(next);
    b.announce(t('b.col.added', { count: fields.length }));
  };
  const addEmpty = (): void => { b.columnDraft = { key, field: '' }; };
  const rowKeys = (i: number) => (e: KeyboardEvent): void => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    e.stopPropagation();
    move(i, e.key === 'ArrowUp' ? -1 : 1);
  };
  const used = new Set(rows.map((r) => r.field));
  // What the table shows without Columns: from the Test result that feeds it when there is one, else estimated
  // from the known fields.
  const auto = rows.length === 0 ? (known.rows ? automaticFromRows(known.rows) : automaticFields(known.fields)) : [];
  const offered = known.fields.filter((f) => !used.has(f.name));
  const load = known.loadKey ? b.fieldLoads[known.loadKey] : undefined;
  const draft = b.columnDraft?.key === key ? b.columnDraft : undefined;

  return html`<div class="col-editor" role="group" aria-label=${t('b.col.group', { name: property })}>
    ${rows.length === 0 ? html`<div class="muted col-note">${bound ? t('b.fromBinding')
      : auto.length ? t('b.col.automaticList', { list: auto.join(', '), count: auto.length, total: known.fields.length }) : t('b.col.automatic')}</div>`
      : html`<ol class="col-list">${rows.map((r, i) => html`<li class="col-row" data-col-row=${i} @keydown=${rowKeys(i)}>
        <input type="text" class="col-field mono" aria-label=${t('b.col.field', { n: i + 1 })} .value=${r.field} spellcheck="false"
          @change=${(e: Event) => update(i, { field: (e.target as HTMLInputElement).value.trim() })}>
        <input type="text" class="col-title" aria-label=${t('b.col.title', { n: i + 1 })} placeholder=${r.field} .value=${r.title}
          @change=${(e: Event) => update(i, { title: (e.target as HTMLInputElement).value })}>
        <input type="text" class="col-width" aria-label=${t('b.col.width', { n: i + 1 })} placeholder=${t('b.col.auto')} .value=${r.width}
          @change=${(e: Event) => update(i, { width: (e.target as HTMLInputElement).value })}>
        <select class="col-align" aria-label=${t('b.col.align', { n: i + 1 })} .value=${r.align}
          @change=${(e: Event) => update(i, { align: (e.target as HTMLSelectElement).value as ColumnAlign })}>
          ${COLUMN_ALIGNS.map((a) => html`<option value=${a} ?selected=${a === r.align}>${a === '' ? t('b.col.alignDefault') : t(`b.col.align.${a}` as 'b.col.align.left')}</option>`)}
        </select>
        ${typeOf(r.field) === 'JSON' ? html`<span class="bt" title=${t('b.col.jsonField')}>JSON</span>` : nothing}
        <button class="mini" ?disabled=${i === 0} title=${t('b.col.up')} aria-label=${t('b.col.upWhat', { field: r.field })} @click=${() => move(i, -1)}>${icon('up')}</button>
        <button class="mini" ?disabled=${i === rows.length - 1} title=${t('b.col.down')} aria-label=${t('b.col.downWhat', { field: r.field })} @click=${() => move(i, 1)}>${icon('down')}</button>
        <button class="mini" title=${t('b.col.remove')} aria-label=${t('b.col.removeWhat', { field: r.field })} @click=${() => remove(i)}>${icon('delete')}</button>
        ${statePicker(b, r.state ?? '', i, statesList, (v) => update(i, { state: v }))}
        ${formatControls(r, i, (patch) => update(i, patch))}
      </li>`)}</ol>
      ${b.stateNames ? nothing : html`<datalist id=${statesList}></datalist>`}
      <div class="muted col-note">${t('b.col.keys')}</div>`}
    ${draft ? html`<div class="row col-new">
      <input type="text" class="mono" id="col-new-${key}" aria-label=${t('b.col.newField')} placeholder=${t('b.col.newField')} .value=${draft.field} spellcheck="false"
        @input=${(e: Event) => { b.columnDraft = { key, field: (e.target as HTMLInputElement).value }; }}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === 'Enter') { e.preventDefault(); const f = (e.target as HTMLInputElement).value.trim(); if (f) add([f]); b.columnDraft = undefined; }
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); b.columnDraft = undefined; }
        }}>
      <button class="btn small" @click=${() => { const f = b.columnDraft?.field.trim() ?? ''; if (f) add([f]); b.columnDraft = undefined; }}>${t('b.add')}</button>
      <button class="btn small" @click=${() => { b.columnDraft = undefined; }}>${t('common.cancel')}</button></div>` : nothing}
    <div class="row col-tools">
      <button class="btn small" @click=${() => { addEmpty(); void b.updateComplete.then(() => (b.renderRoot.querySelector(`[id="col-new-${key}"]`) as HTMLElement | null)?.focus()); }}>${icon('add')}${t('b.col.add')}</button>
      <button class="btn small" aria-expanded=${state.picking ? 'true' : 'false'} @click=${() => setState({ picking: !state.picking, picked: [] })}>${icon('data')}${t('b.col.fromData')}</button>
      <button class="btn small" ?disabled=${rows.length === 0} @click=${() => { b.setProperty(id, property, undefined); b.announce(t('b.col.resetDone')); }}>${icon('restart')}${t('b.col.reset')}</button>
    </div>
    ${state.picking ? html`<fieldset class="col-pick"><legend>${t('b.col.fromDataTitle', { source: sourceProperty ?? '' })}</legend>
      ${offered.length === 0 ? html`<div class="muted col-note">${known.fields.length ? t('b.col.allUsed') : sourceProperty ? t('b.col.noFields', { source: sourceProperty }) : t('b.col.noSource')}</div>`
        : html`<div class="col-pick-list">${offered.map((f) => html`<label class="radio"><input type="checkbox" .checked=${state.picked.includes(f.name)}
          @change=${(e: Event) => {
            const on = (e.target as HTMLInputElement).checked;
            const cur = b.columnEditors[key]?.picked ?? [];
            setState({ picked: on ? [...cur.filter((x) => x !== f.name), f.name] : cur.filter((x) => x !== f.name) });
          }}><span class="mono">${f.name}</span>${f.baseType ? html`<span class="bt">${f.baseType}</span>` : nothing}</label>`)}</div>
        <div class="row"><button class="btn small" @click=${() => setState({ picked: offered.map((f) => f.name) })}>${t('b.col.all')}</button>
          <button class="btn small" @click=${() => setState({ picked: [] })}>${t('b.col.none')}</button></div>`}
      ${known.loadKey ? html`<div class="row"><button class="btn small" ?disabled=${load?.state === 'loading'} @click=${() => void b.loadFields(known.loadKey as string)}>
          ${icon('download')}${load?.state === 'done' ? t('b.reloadFields') : t('b.loadFields')}</button>
        <span class="muted col-note" role="status">${load?.state === 'loading' ? t('b.loadingFields')
          : load?.state === 'done' ? t(load.query ? 'b.queryFieldsOf' : 'b.fieldsOf', { count: load.fields.length, asset: load.asset })
          : load?.state === 'error' ? html`<span class="error-text">${load.message}</span>`
          : t(b.doc?.content.Data[known.loadKey]?.SourceType === 'ASSET_QUERY' ? 'b.loadQueryFieldsHint' : 'b.loadFieldsHint')}</span></div>` : nothing}
      <div class="row"><button class="btn small primary" ?disabled=${state.picked.length === 0}
          @click=${() => { const picked = offered.map((f) => f.name).filter((n) => state.picked.includes(n)); add(picked); setState({ picking: false, picked: [] }); }}>${icon('add')}${t('b.col.addPicked', { count: state.picked.length })}</button>
        <button class="btn small" @click=${() => setState({ picking: false, picked: [] })}>${t('common.cancel')}</button></div>
    </fieldset>` : nothing}
    ${toggleJson}
  </div>`;
}
