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
 * The column editor of the Properties panel (`editor: "columns"`, src/builder/columns-editor.ts): pure helpers, and
 * the editor on a data table fed by an asset query with the real builder and the shipped data-table widget.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  automaticFields, columnFormat, columnRows, columnsSourceProperty, columnsValue, formatKind, formatOfKind, isColumnWidth, moveRow,
} from '../src/builder/columns-editor.js';
import { columnProblems } from '../src/builder/model/validate.js';
import type { OrViewBuilder } from '../src/builder/view-builder.js';
import { buildFormFields } from '../src/core/props-form.js';
import { normalizeManifest } from '../src/core/manifest.js';
import { FakeViews, makeBackend, makeSession, tick, until } from './builder-fakes.js';

vi.mock('../src/editor/monaco-setup.js', () => {
  throw new Error('Monaco is not loaded in unit tests');
});

await import('../src/view-studio.js');
await import('../src/builder/view-builder.js');

describe('column editor helpers', () => {
  it('reads strings and objects, writes the canonical form, automatic when empty', () => {
    const rows = columnRows(['name', { field: 'temp', title: 'Temperature', width: 80, align: 'right' }, { field: 'x', title: 'x', align: 'up' }, { nope: 1 }, '']);
    expect(rows).toEqual([
      { field: 'name', title: '', width: '', align: '' },
      { field: 'temp', title: 'Temperature', width: '80', align: 'right' },
      { field: 'x', title: '', width: '', align: '' },
    ]);
    expect(columnsValue(rows)).toEqual([{ field: 'name' }, { field: 'temp', title: 'Temperature', width: 80, align: 'right' }, { field: 'x' }]);
    expect(columnsValue([{ field: 'a', title: '', width: '12em', align: 'center' }])).toEqual([{ field: 'a', width: '12em', align: 'center' }]);
    expect(columnsValue([])).toBeUndefined();
    expect(columnRows('[ "a" ]')).toEqual([{ field: 'a', title: '', width: '', align: '' }]);
    expect(columnRows('not json')).toEqual([]);
    expect(columnRows(null)).toEqual([]);
  });

  it('validates widths, moves rows, picks the automatic fields like the data-table', () => {
    for (const w of ['', '120', '20%', '8em', '1.5rem', '10ch', '40px']) expect(isColumnWidth(w), w).toBe(true);
    for (const w of ['-1', 'wide', '10 px', '1e3']) expect(isColumnWidth(w), w).toBe(false);
    expect(moveRow(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moveRow(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(moveRow(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    const many = [{ name: 'id' }, { name: 'location', baseType: 'JSON' as const }, ...Array.from({ length: 14 }, (_, i) => ({ name: `f${i}` })), { name: 'name' }];
    const auto = automaticFields(many);
    expect(auto).toHaveLength(12);
    expect(auto[0]).toBe('name');
    expect(auto.at(-1)).toBe('id');
    expect(auto).not.toContain('location');
  });

  it('works for any widget: the DATATABLE property "Data", else the first DATATABLE target', () => {
    const custom = normalizeManifest({
      name: 'my-grid', properties: {
        Rows: { baseType: 'DATATABLE', isBindingTarget: true },
        Cols: { baseType: 'JSON', isBindingTarget: true, editor: 'columns' },
      },
    });
    expect(custom.properties['Cols']?.editor).toBe('columns');
    expect(columnsSourceProperty(custom)).toBe('Rows');
    expect(buildFormFields(custom).find((f) => f.name === 'Cols')?.columns).toBe(true);
    const withData = normalizeManifest({ name: 'x', properties: { Other: { baseType: 'DATATABLE', isBindingTarget: true }, Data: { baseType: 'DATATABLE', isBindingTarget: true } } });
    expect(columnsSourceProperty(withData)).toBe('Data');
    expect(columnsSourceProperty(normalizeManifest({ name: 'y', properties: {} }))).toBeUndefined();
  });
});

const all = (b: OrViewBuilder, selector: string): HTMLElement[] => [...b.renderRoot.querySelectorAll<HTMLElement>(selector)];
const byText = (b: OrViewBuilder, selector: string, text: string): HTMLElement => {
  const el = all(b, selector).find((e) => (e.textContent ?? '').replace(/\s+/g, ' ').includes(text));
  if (!el) throw new Error(`no ${selector} with "${text}" (have: ${all(b, selector).map((e) => e.textContent?.trim()).join(' | ')})`);
  return el;
};
const setValue = (el: HTMLInputElement | HTMLSelectElement, value: string): void => {
  el.value = value;
  el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
};
async function settle(b: OrViewBuilder): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await tick(2);
    await b.whenCanvasIdle();
  }
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('column editor in the Properties panel', () => {
  it('adds from data (multi-select), edits, reorders by button and keyboard, resets, edits as JSON', async () => {
    const views = new FakeViews();
    const meta = views.add('cols', 'Columns');
    const session = makeSession();
    const b = document.createElement('or-view-builder') as OrViewBuilder;
    b.session = session;
    b.api = views.api;
    b.backend = makeBackend(session).backend;
    b.view = meta.id;
    document.body.append(b);
    await until(() => !!b.canvasInstance, 4000, 'the canvas');
    await settle(b);

    expect(b.addDataSource('Machines', 'ASSET_QUERY')).toBe(true);
    await b.testSource('Machines');
    await until(() => b.tests['Machines']?.running === false, 3000, 'the test');
    const table = b.addWidget('data-table') as string;
    expect(b.addBinding({ SourceArea: 'Data', SourceId: 'Machines', SourceProperty: 'rows', SourceBaseType: 'DATATABLE',
      TargetArea: 'UI', TargetId: table, TargetProperty: 'Data', TargetBaseType: 'DATATABLE' })).toBe(true);
    b.selection = [table];
    b.rightTab = 'properties';
    await settle(b);

    // Automatic: the editor lists what the table shows (name first, id last), no JSON text box.
    const note = byText(b, '.col-editor .col-note', 'Automatic');
    expect(note.textContent).toContain('name, temperature, type, parentId, createdOn, id');
    expect(note.textContent).toContain('6 of 6');
    expect(b.renderRoot.querySelector('.col-editor textarea')).toBeNull();

    // "Add from data": from automatic, exactly the ticked fields become the list (in the order of the list);
    // with explicit columns, the ticked fields are appended.
    const box = (name: string): HTMLInputElement => byText(b, '.col-pick-list label', name).querySelector('input') as HTMLInputElement;
    const pick = async (fields: string[], button: string): Promise<void> => {
      byText(b, '.col-tools button', 'Add from data').click();
      await b.updateComplete;
      for (const f of fields) {
        box(f).checked = true;
        box(f).dispatchEvent(new Event('change'));
        await b.updateComplete;
      }
      byText(b, '.col-pick button', button).click();
      await settle(b);
    };
    byText(b, '.col-tools button', 'Add from data').click();
    await b.updateComplete;
    const offered = all(b, '.col-pick-list label').map((l) => l.querySelector('.mono')?.textContent);
    expect(offered).toEqual(expect.arrayContaining(['temperature', 'id', 'name', 'type', 'parentId', 'createdOn']));
    byText(b, '.col-pick button', 'Cancel').click();
    await b.updateComplete;
    const cols = (): unknown => b.nodeOf(table)?.Properties['Columns'];
    await pick(['temperature', 'name'], 'Add 2 column(s)');
    const listOrder = (fields: string[]): string[] => offered.filter((f): f is string => !!f && fields.includes(f));
    expect(cols()).toEqual(listOrder(['temperature', 'name']).map((field) => ({ field })));
    // Put name first for the rest of the test, then append the others.
    if ((cols() as Array<{ field: string }>)[0]?.field !== 'name') b.setProperty(table, 'Columns', [{ field: 'name' }, { field: 'temperature' }]);
    await settle(b);
    await pick(['type', 'parentId', 'createdOn', 'id'], 'Add 4 column(s)');
    expect((cols() as Array<{ field: string }>).map((c) => c.field)).toEqual(['name', 'temperature', ...listOrder(['type', 'parentId', 'createdOn', 'id'])]);
    b.setProperty(table, 'Columns', ['name', 'temperature', 'type', 'parentId', 'createdOn', 'id'].map((field) => ({ field })));
    await settle(b);

    // Edit a header, a width and the alignment; a bad width is refused with a message.
    const row = (i: number): HTMLElement => b.renderRoot.querySelector(`[data-col-row="${i}"]`) as HTMLElement;
    setValue(row(1).querySelector('.col-title') as HTMLInputElement, 'Temperature');
    await settle(b);
    setValue(row(1).querySelector('.col-width') as HTMLInputElement, '90');
    await settle(b);
    setValue(row(1).querySelector('.col-align') as HTMLSelectElement, 'right');
    await settle(b);
    expect((cols() as unknown[])[1]).toEqual({ field: 'temperature', title: 'Temperature', width: 90, align: 'right' });
    setValue(row(1).querySelector('.col-width') as HTMLInputElement, 'wide');
    await settle(b);
    expect(b.fieldErrors[`${table}.Columns`]).toContain('Width');
    expect((cols() as Array<Record<string, unknown>>)[1]?.['width']).toBe(90);

    // Reorder with the buttons and with Alt+Up / Alt+Down; remove a column.
    (row(0).querySelector('button[aria-label="Move column name down"]') as HTMLButtonElement).click();
    await settle(b);
    expect((cols() as Array<{ field: string }>).map((c) => c.field).slice(0, 2)).toEqual(['temperature', 'name']);
    row(1).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }));
    await settle(b);
    expect((cols() as Array<{ field: string }>).map((c) => c.field).slice(0, 2)).toEqual(['name', 'temperature']);
    (row(5).querySelector('button[aria-label="Remove column id"]') as HTMLButtonElement).click();
    await settle(b);
    expect((cols() as Array<{ field: string }>).map((c) => c.field)).not.toContain('id');

    // The canvas table follows.
    const shadow = b.canvasInstance?.elementOf(table)?.shadowRoot as ShadowRoot;
    await until(() => [...shadow.querySelectorAll('th')].map((h) => h.textContent).join(',') === 'name,Temperature,type,parentId,createdOn', 2000, 'the headers');
    expect((shadow.querySelectorAll('th')[1] as HTMLElement).style.getPropertyValue('text-align')).toBe('right');

    // "Edit as JSON" shows the stored value; "Reset to automatic" removes the property.
    const json = byText(b, '.col-json', 'Edit as JSON').querySelector('input') as HTMLInputElement;
    json.checked = true;
    json.dispatchEvent(new Event('change'));
    await settle(b);
    const textarea = b.renderRoot.querySelector('.col-editor textarea') as HTMLTextAreaElement;
    expect(JSON.parse(textarea.value)).toEqual(cols());
    json.checked = false;
    json.dispatchEvent(new Event('change'));
    await settle(b);
    byText(b, '.col-tools button', 'Reset to automatic').click();
    await settle(b);
    expect(cols()).toBeUndefined();
    expect(b.renderRoot.querySelector('[data-col-row="0"]')).toBeNull();
  });

  it('an asset query without a Test result: "Load fields" runs it for one asset and offers its attribute columns', async () => {
    const views = new FakeViews();
    const meta = views.add('cols2', 'Columns 2');
    const session = makeSession();
    const { backend, server } = makeBackend(session);
    const b = document.createElement('or-view-builder') as OrViewBuilder;
    b.session = session;
    b.api = views.api;
    b.backend = backend;
    b.view = meta.id;
    document.body.append(b);
    await until(() => !!b.canvasInstance, 4000, 'the canvas');
    await settle(b);
    expect(b.addDataSource('Machines', 'ASSET_QUERY')).toBe(true);
    const table = b.addWidget('data-table') as string;
    b.addBinding({ SourceArea: 'Data', SourceId: 'Machines', SourceProperty: 'rows', SourceBaseType: 'DATATABLE',
      TargetArea: 'UI', TargetId: table, TargetProperty: 'Data', TargetBaseType: 'DATATABLE' });
    b.selection = [table];
    b.rightTab = 'properties';
    await settle(b);
    byText(b, '.col-tools button', 'Add from data').click();
    await b.updateComplete;
    const names = (): (string | null | undefined)[] => all(b, '.col-pick-list label').map((l) => l.querySelector('.mono')?.textContent);
    expect(names()).not.toContain('temperature');
    byText(b, '.col-pick button', 'Load fields').click();
    await until(() => b.fieldLoads['Machines']?.state === 'done', 3000, 'the loaded fields');
    await settle(b);
    const query = server.callsTo('POST', /asset\/query/);
    expect(query).toHaveLength(1);
    expect(JSON.stringify(query[0])).toContain('"limit":1');
    expect(names()).toContain('temperature');
    expect(byText(b, '.col-pick', 'field(s) of the first asset').textContent).toContain('Press');
    // The same cache as the bind popover: the known fields of the rows output now include it too.
    expect(b.fieldsFor({ kind: 'value', area: 'Data', id: 'Machines', property: 'rows', baseType: 'DATATABLE', label: 'rows' })).toContain('temperature');
  });
});

describe('column state definitions (docs/presentation.md)', () => {
  it('reads and writes the state of a column', () => {
    expect(columnRows([{ field: 'a', state: ' level ' }, { field: 'b', state: '' }, { field: 'c', state: 3 }])).toEqual([
      { field: 'a', title: '', width: '', align: '', state: 'level' },
      { field: 'b', title: '', width: '', align: '' },
      { field: 'c', title: '', width: '', align: '' },
    ]);
    expect(columnsValue([{ field: 'a', title: '', width: '', align: '', state: 'level' }, { field: 'b', title: '', width: '', align: '', state: '  ' }]))
      .toEqual([{ field: 'a', state: 'level' }, { field: 'b' }]);
  });

  it('offers the realm\'s definition names, writes the column state and warns about an unknown one (rule 23)', async () => {
    const views = new FakeViews();
    const meta = views.add('cols-state', 'Columns');
    const session = makeSession();
    const b = document.createElement('or-view-builder') as OrViewBuilder;
    const { backend, server } = makeBackend(session);
    server.on('GET', /\/view-studio\/states\?full=true$/, { body: { items: [
      { name: 'level', baseType: 'NUMBER', rules: [{ op: 'default' }] },
      { name: 'mode', baseType: 'STRING', rules: [{ op: 'default' }] },
    ] } });
    b.session = session;
    b.api = views.api;
    b.backend = backend;
    b.view = meta.id;
    document.body.append(b);
    await until(() => !!b.canvasInstance, 4000, 'the canvas');
    await settle(b);
    const table = b.addWidget('data-table') as string;
    b.setProperty(table, 'Columns', [{ field: 'name' }, { field: 'temperature' }]);
    b.selection = [table];
    b.rightTab = 'properties';
    await settle(b);
    await until(() => (b.stateNames ?? []).length === 2, 2000, 'the state names');
    await b.updateComplete;

    // The realm's definitions as a picker (the fixed tones good, warning, critical after them).
    const input = b.renderRoot.querySelector('[data-col-row="1"] .col-state') as HTMLSelectElement;
    expect(input.localName).toBe('select');
    expect(input.getAttribute('aria-label')).toBe('State definition of column 2');
    expect([...input.options].map((o) => o.value)).toEqual(['', 'level', 'mode', 'good', 'warning', 'critical']);
    input.value = 'level';
    input.dispatchEvent(new Event('change'));
    await settle(b);
    expect(b.nodeOf(table)?.Properties['Columns']).toEqual([{ field: 'name' }, { field: 'temperature', state: 'level' }]);
    expect(b.validateNow().filter((p) => p.rule === 'state-unknown')).toEqual([]);

    // A name that is not a definition (from the JSON form, an import) stays in the picker and is warned about.
    const cols = b.nodeOf(table)?.Properties['Columns'] as Array<Record<string, unknown>>;
    b.setProperty(table, 'Columns', [{ ...cols[0], state: 'nope' }, cols[1]]);
    await settle(b);
    const first = b.renderRoot.querySelector('[data-col-row="0"] .col-state') as HTMLSelectElement;
    expect(first.value).toBe('nope');
    expect(b.validateNow().filter((p) => p.rule === 'state-unknown')).toEqual([expect.objectContaining({ severity: 'warning', widgetId: table })]);
    expect(server.callsTo('GET', /\/states\?full=true$/)).toHaveLength(1);
  });
});

describe('column formats, display and marker', () => {
  it('reads and writes display, format and marker; unknown members are kept', () => {
    const stored = [
      { field: 'v', format: { decimals: 1, thousands: false, unit: 'kWh' }, future: { x: 1 } },
      { field: 'at', format: 'relative' },
      { field: 's', state: 'level', display: 'both', marker: false },
      { field: 'n', display: 'value', marker: true, format: {} },
    ];
    const rows = columnRows(stored);
    expect(rows).toEqual([
      { field: 'v', title: '', width: '', align: '', format: { decimals: 1, thousands: false, unit: 'kWh' }, extra: { future: { x: 1 } } },
      { field: 'at', title: '', width: '', align: '', format: { date: 'relative' } },
      { field: 's', title: '', width: '', align: '', state: 'level', display: 'both', marker: false },
      { field: 'n', title: '', width: '', align: '', format: {} },
    ]);
    expect(columnsValue(rows)).toEqual([
      { field: 'v', format: { decimals: 1, thousands: false, unit: 'kWh' }, future: { x: 1 } },
      { field: 'at', format: { date: 'relative' } },
      { field: 's', state: 'level', display: 'both', marker: false },
      { field: 'n', format: {} },
    ]);
  });

  it('format kinds: switching keeps the number members that still apply', () => {
    expect(columnFormat('datetime')).toEqual({ date: 'datetime' });
    expect(columnFormat('percent')).toEqual({ percent: true });
    expect(columnFormat({ decimals: 11, unit: '  ' })).toBeUndefined();
    expect(formatKind(undefined)).toBe('');
    expect(formatKind({})).toBe('number');
    expect(formatKind({ percent: true })).toBe('percent');
    expect(formatKind({ date: 'time' })).toBe('time');
    expect(formatOfKind('percent', { decimals: 2, unit: 'x' })).toEqual({ decimals: 2, unit: 'x', percent: true });
    expect(formatOfKind('number', { decimals: 2, percent: true })).toEqual({ decimals: 2 });
    expect(formatOfKind('date', { decimals: 2 })).toEqual({ date: 'date' });
    expect(formatOfKind('', { decimals: 2 })).toBeUndefined();
  });

  it('rule 26 lists what the data-table cannot use', () => {
    expect(columnProblems({ field: 'a', format: { decimals: 2, thousands: false, unit: 'kWh', percent: true }, align: 'right' })).toEqual([]);
    expect(columnProblems({ field: 'a', state: 's', display: 'label', marker: false, format: 'relative' })).toEqual([]);
    expect(columnProblems({ field: 'a', display: 'label' })).toEqual(['display "label" needs a state definition (state)']);
    expect(columnProblems({ field: 'a', display: 'big', marker: 'no', align: 'middle' })).toHaveLength(3);
    expect(columnProblems({ field: 'a', format: { decimals: 1.5, colour: 'red', date: 'week' } })).toEqual([
      'format has no member colour', 'format.decimals must be a whole number from 0 to 10', 'format.date must be one of date, time, datetime, relative',
    ]);
    expect(columnProblems({ field: 'a', format: { date: 'date', unit: 'x' } })).toEqual(['format.date does not go with the number members (decimals, thousands, unit, percent)']);
    expect(columnProblems({ field: 'a', format: 'money' })).toHaveLength(1);
  });

  it('the editor writes format, decimals, unit, thousands, display and marker; the validator warns (rule 26)', async () => {
    const views = new FakeViews();
    const meta = views.add('cols-format', 'Columns');
    const session = makeSession();
    const b = document.createElement('or-view-builder') as OrViewBuilder;
    b.session = session;
    b.api = views.api;
    b.backend = makeBackend(session).backend;
    b.view = meta.id;
    document.body.append(b);
    await until(() => !!b.canvasInstance, 4000, 'the canvas');
    await settle(b);
    const table = b.addWidget('data-table') as string;
    b.setProperty(table, 'Columns', [{ field: 'temperature' }, { field: 'name', state: 'good' }]);
    b.selection = [table];
    b.rightTab = 'properties';
    await settle(b);
    const q = <T extends Element>(sel: string): T => b.renderRoot.querySelector(sel) as T;
    const change = async (el: HTMLInputElement | HTMLSelectElement, value: string | boolean): Promise<void> => {
      if (typeof value === 'boolean') (el as HTMLInputElement).checked = value;
      else el.value = value;
      el.dispatchEvent(new Event('change'));
      await settle(b);
    };
    const cols = (): unknown => b.nodeOf(table)?.Properties['Columns'];
    // A column without a state has no display or marker controls.
    expect(q('[data-col-row="0"] .col-display')).toBeNull();
    const format = q<HTMLSelectElement>('[data-col-row="0"] .col-format');
    expect(format.getAttribute('aria-label')).toBe('Format of column 1');
    await change(format, 'number');
    expect(cols()).toEqual([{ field: 'temperature', format: {} }, { field: 'name', state: 'good' }]);
    await change(q<HTMLInputElement>('[data-col-row="0"] .col-decimals'), '1');
    await change(q<HTMLInputElement>('[data-col-row="0"] .col-unit'), '°C');
    await change(q<HTMLInputElement>('[data-col-row="0"] .col-more .check-inline input'), false);
    expect(cols()).toEqual([{ field: 'temperature', format: { decimals: 1, unit: '°C', thousands: false } }, { field: 'name', state: 'good' }]);
    await change(q<HTMLSelectElement>('[data-col-row="0"] .col-format'), 'relative');
    expect((cols() as unknown[])[0]).toEqual({ field: 'temperature', format: { date: 'relative' } });
    expect(q('[data-col-row="0"] .col-decimals')).toBeNull();
    // The state column: display and marker.
    await change(q<HTMLSelectElement>('[data-col-row="1"] .col-display'), 'label');
    await change(q<HTMLInputElement>('[data-col-row="1"] .col-more .check-inline input'), false);
    expect((cols() as unknown[])[1]).toEqual({ field: 'name', state: 'good', display: 'label', marker: false });
    await change(q<HTMLSelectElement>('[data-col-row="1"] .col-display'), '');
    expect((cols() as unknown[])[1]).toEqual({ field: 'name', state: 'good', marker: false });
    expect(b.validateNow().filter((p) => p.rule === 'column-invalid')).toEqual([]);
    // From JSON: what the table cannot use is a warning.
    b.setProperty(table, 'Columns', [{ field: 'name', display: 'label', format: { decimals: 'two' } }]);
    await settle(b);
    expect(b.validateNow().filter((p) => p.rule === 'column-invalid')).toEqual([
      expect.objectContaining({ severity: 'warning', widgetId: table, message: expect.stringContaining('column 1: display "label" needs a state definition') }),
      expect.objectContaining({ severity: 'warning', message: expect.stringContaining('format.decimals') }),
    ]);
  });
});
