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

// Browserless smoke test of the built-in widgets (Node 20 or newer, no packages).
//
//   node view-studio/backend/src/test/js/builtin_smoke.mjs
//
// What it proves: every widget.js parses and loads as an ES module under Node (echarts-chart with its 'echarts'
// import rewritten to a recording stub), carries the generated manifest block exactly as the Widget Studio writes it
// (manifest_block.mjs), exports a manifest deep-equal to manifest.json and a default class with
// mount / update / invoke / destroy; each widget mounts, updates, runs its services and destroys against a small
// fake DOM written here, with the behaviour checks listed per widget; after destroy() the shadow root is empty and
// every event listener and timer the widget created is released, and the chart is disposed.
//
// What it does not prove: real rendering, layout or CSS; real browser event semantics (focus, disabled buttons,
// keyboard defaults); compatibility with the real echarts API beyond the calls the stub records; behaviour inside
// the real widget host of the frontend. Those are checked in a browser.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { findBlock, renderBlock } from './manifest_block.mjs';
import { FakeEvent, FakeShadowRoot, doc, live, realSetTimeout } from './fake_dom.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BUILTIN = join(HERE, '..', '..', 'main', 'resources', 'builtin');
const NAMES = ['flex-container', 'grid-container', 'value-display', 'button', 'text-input', 'data-table', 'echarts-chart',
  'absolute-container', 'view-slot', 'menu-nav', 'locale-select', 'theme-select'];

// ---------------------------------------------------------------------------------------------------------------
// Bookkeeping of listeners and timers, and the fake DOM: fake_dom.mjs

globalThis.setInterval = () => {
  throw new Error('setInterval is not expected in the built-in widgets');
};
globalThis.requestAnimationFrame = () => {
  throw new Error('requestAnimationFrame is not expected in the built-in widgets');
};

// ---------------------------------------------------------------------------------------------------------------
// echarts stub: records the calls the widget makes

const echartsLog = { charts: [] };
globalThis.__msEchartsStub = echartsLog;
const ECHARTS_STUB = `
const log = globalThis.__msEchartsStub;
export function init(dom, theme, opts) {
  const handlers = new Map();
  // Like echarts 5.5.0 (RoamController + dataZoom/roams.js): a wheel listener on an inner element that cancels
  // every wheel inside the grid, whatever the dataZoom's zoomOnMouseWheel says; it zooms only when that allows it.
  const viewport = dom.ownerDocument.createElement('div');
  const canvas = dom.ownerDocument.createElement('canvas');
  viewport.append(canvas);
  dom.append(viewport);
  const wheels = [];
  const onWheel = (e) => { e.preventDefault(); wheels.push(e); };
  viewport.addEventListener('wheel', onWheel, { stub: true });
  const chart = {
    dom, canvas, wheels, options: [], actions: [], resizes: 0, disposed: false, handlers,
    setOption(option, settings) { this.options.push({ option, settings }); },
    getOption() { return { dataZoom: [{ start: 10, end: 60, startValue: 1, endValue: 6 }] }; },
    on(name, fn) { handlers.set(name, fn); },
    off(name) { handlers.delete(name); },
    resize() { this.resizes++; },
    dispatchAction(a) { this.actions.push(a); },
    getDataURL() { return 'data:image/png;base64,AAAA'; },
    isDisposed() { return this.disposed; },
    dispose() { this.disposed = true; handlers.clear(); viewport.removeEventListener('wheel', onWheel); viewport.remove(); }
  };
  log.charts.push(chart);
  return chart;
}
export const version = '0.0.0-stub';
`;
const ECHARTS_URL = `data:text/javascript;base64,${Buffer.from(ECHARTS_STUB).toString('base64')}`;

// ---------------------------------------------------------------------------------------------------------------
// Harness

function makeCtx(props) {
  const ctx = {
    emitted: [],
    written: [],
    resizeCallbacks: [],
    emit(event, payload) {
      ctx.emitted.push({ event, payload });
    },
    setProp(name, value) {
      ctx.written.push({ name, value });
      props[name] = value;
    },
    getProp(name) {
      return props[name];
    },
    t(key, fallback) {
      return key.startsWith('vs.') ? fallback : `T(${key})`;
    },
    theme: {},
    onResize(cb) {
      ctx.resizeCallbacks.push(cb);
    },
    realm: 'master',
    locale: 'en',
    mode: 'preview'
  };
  return ctx;
}

async function loadModule(name) {
  let source = readFileSync(join(BUILTIN, name, 'widget.js'), 'utf8');
  if (name === 'echarts-chart') {
    const rewritten = source.replace(/from\s+'echarts'/, `from '${ECHARTS_URL}'`);
    assert.notEqual(rewritten, source, 'echarts import found and rewritten');
    source = rewritten;
  }
  return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
}

function mountWidget(Widget, props) {
  const host = doc.createElement('div');
  const root = new FakeShadowRoot(doc, host);
  const ctx = makeCtx(props);
  const widget = new Widget();
  widget.mount(root, ctx);
  return { widget, root, ctx, host };
}

function update(w, changed) {
  Object.assign(w.props, changed);
  w.widget.update(Object.keys(changed), { ...w.props }, w.ctx);
}

function key(target, k, extra = {}) {
  target.dispatchEvent(new FakeEvent('keydown', { key: k, ...extra }));
}

const sleep = (ms) => new Promise((r) => realSetTimeout(r, ms));

/** A ctx.states of the shape the host offers (docs/presentation.md, "Evaluation"), over a fixed NUMBER definition "levels". */
function fakeStates() {
  const levels = { name: 'levels', baseType: 'NUMBER', rules: [] };
  return {
    get: (name) => (name === 'levels' ? levels : undefined),
    evaluate: (name, value) => {
      if (name !== 'levels' || typeof value !== 'number') return undefined;
      if (value < 60) return { label: 'Low', tone: 'critical', color: 'var(--vs-state-critical, #b00020)', background: 'var(--vs-state-critical-bg, #fdecea)', badge: true, rule: 0 };
      return { label: 'Good', tone: 'good', color: '#1b5e20', rule: 1 };
    }
  };
}

const scenarios = {
  'flex-container': (w) => {
    const box = w.root.find('.vs-flex');
    assert.ok(box, 'flex box rendered');
    assert.ok(box.find('slot'), 'one slot for the light DOM children');
    assert.equal(box.style.getPropertyValue('flex-direction'), 'column', 'default direction');
    update(w, { Direction: 'row', Gap: 12, Wrap: true, JustifyContent: 'space-between', AlignItems: 'bogus' });
    assert.equal(box.style.getPropertyValue('flex-direction'), 'row');
    assert.equal(box.style.getPropertyValue('gap'), '12px');
    assert.equal(box.style.getPropertyValue('flex-wrap'), 'wrap');
    assert.equal(box.style.getPropertyValue('justify-content'), 'space-between');
    assert.equal(box.style.getPropertyValue('align-items'), 'stretch', 'unknown value falls back');
  },
  'grid-container': (w) => {
    const box = w.root.find('.vs-grid');
    assert.ok(box && box.find('slot'), 'grid box with slot');
    assert.equal(box.style.getPropertyValue('grid-template-columns'), 'repeat(2, minmax(0, 1fr))', 'default 2 columns');
    update(w, { Columns: '200px 1fr', Rows: 3 });
    assert.equal(box.style.getPropertyValue('grid-template-columns'), '200px 1fr');
    assert.equal(box.style.getPropertyValue('grid-template-rows'), 'repeat(3, minmax(0, 1fr))');
    update(w, { Rows: '' });
    assert.equal(box.style.getPropertyValue('grid-template-rows'), '', 'empty rows removed');
  },
  'absolute-container': (w) => {
    const box = w.root.find('.vs-absolute');
    assert.ok(box && box.find('slot'), 'positioned box with slot (the children are placed by the host)');
    assert.equal(box.style.getPropertyValue('padding'), '0px', 'default padding');
    assert.equal(box.style.getPropertyValue('overflow'), 'auto', 'default overflow');
    update(w, { Padding: 6, Overflow: 'hidden' });
    assert.equal(box.style.getPropertyValue('padding'), '6px');
    assert.equal(box.style.getPropertyValue('overflow'), 'hidden');
    update(w, { Overflow: 'scroll-ish' });
    assert.equal(box.style.getPropertyValue('overflow'), 'auto', 'unknown value falls back');
  },
  'value-display': (w) => {
    const number = w.root.find('.vs-value__number');
    assert.equal(number.textContent, '-', 'no value');
    update(w, { Value: 3.14159, Decimals: 2, Unit: 'kW', Label: '[[power.label]]' });
    assert.equal(number.textContent, '3.14');
    assert.equal(w.root.find('.vs-value__unit').textContent, 'kW');
    assert.equal(w.root.find('.vs-value__label').textContent, 'T(power.label)', '[[key]] through ctx.t');
    update(w, { State: 'critical' });
    const box = w.root.find('.vs-value');
    assert.equal(box.getAttribute('data-state'), 'critical');
    const state = w.root.find('.vs-value__state');
    assert.equal(state.hidden, false, 'state shown');
    assert.ok(w.root.find('.vs-value__marker').textContent.length > 0, 'state marker symbol, not colour only');
    assert.equal(w.root.find('.vs-value__state-text').textContent, 'Critical', 'state text');
    assert.deepEqual(w.ctx.written.at(-1), { name: 'StateLabel', value: 'Critical' }, 'StateLabel of a fixed state');
    update(w, { State: 'nonsense', Value: { a: 1 } });
    assert.equal(box.getAttribute('data-state'), null);
    assert.equal(state.hidden, true);
    assert.equal(number.textContent, '{"a":1}');
    // A state definition of the realm (ctx.states): colour, badge, marker and label without a remount.
    w.ctx.states = fakeStates();
    update(w, { State: 'levels', Value: 42 });
    assert.equal(box.hasAttribute('data-state-def'), true, 'definition applied');
    assert.equal(box.getAttribute('data-tone'), 'critical');
    assert.equal(box.style.getPropertyValue('--vs-value-state-color'), 'var(--vs-state-critical, #b00020)', 'tone colour as a custom property');
    assert.equal(box.style.getPropertyValue('--vs-value-state-background'), 'var(--vs-state-critical-bg, #fdecea)');
    assert.ok(number.classList.contains('vs-value__number--badge'), 'badge');
    assert.equal(box.getAttribute('title'), 'Low', 'label as tooltip');
    assert.equal(w.root.find('.vs-value__sr').textContent, ' (Low)', 'label for assistive technology');
    assert.ok(w.root.find('.vs-value__state-icon').textContent.length > 0, 'a marker, not colour only');
    assert.deepEqual(w.ctx.written.at(-1), { name: 'StateLabel', value: 'Low' }, 'StateLabel written');
    update(w, { Value: 75 });
    assert.equal(box.getAttribute('data-tone'), 'good');
    assert.equal(box.style.getPropertyValue('--vs-value-state-background'), '', 'background removed');
    assert.ok(!number.classList.contains('vs-value__number--badge'), 'badge removed');
    assert.deepEqual(w.ctx.written.at(-1), { name: 'StateLabel', value: 'Good' });
    w.widget.statesChanged();
    w.widget.localeChanged('de');
    assert.equal(box.getAttribute('title'), 'Good', 'statesChanged / localeChanged keep the state');
    update(w, { State: '' });
    assert.equal(box.hasAttribute('data-state-def'), false, 'definition removed');
    assert.equal(box.style.getPropertyValue('--vs-value-state-color'), '');
    assert.deepEqual(w.ctx.written.at(-1), { name: 'StateLabel', value: '' });
  },
  button: (w) => {
    const button = w.root.find('button');
    assert.equal(button.type, 'button', 'a real button element');
    assert.equal(button.textContent, 'Button');
    button.click();
    assert.deepEqual(w.ctx.emitted.map((e) => e.event), ['Clicked']);
    update(w, { Disabled: true, Label: '[[btn.go]]', Variant: 'outlined' });
    assert.equal(button.disabled, true);
    assert.equal(button.textContent, 'T(btn.go)');
    assert.equal(button.getAttribute('data-variant'), 'outlined');
    button.dispatchEvent(new FakeEvent('click'));
    assert.equal(w.ctx.emitted.length, 1, 'no Clicked while disabled');
  },
  'text-input': (w) => {
    const input = w.root.find('input');
    const label = w.root.find('label');
    assert.equal(label.htmlFor, input.id, 'label for the input');
    assert.equal(label.textContent, 'Text');
    input.focus();
    input.value = 'abc';
    key(input, 'Enter');
    assert.deepEqual(w.ctx.emitted.map((e) => e.event), ['Changed', 'EnterPressed']);
    assert.deepEqual(w.ctx.emitted[0].payload, { value: 'abc' });
    assert.deepEqual(w.ctx.written.at(-1), { name: 'Text', value: 'abc' });
    input.blur();
    assert.equal(w.ctx.emitted.length, 2, 'blur without a change commits nothing');
    update(w, { Text: 'from binding', InputType: 'number', Disabled: true });
    assert.equal(input.value, 'from binding');
    assert.equal(input.type, 'number');
    assert.equal(input.disabled, true);
    w.widget.invoke('Clear', {}, w.ctx);
    assert.equal(input.value, '');
    assert.equal(w.ctx.emitted.at(-1).event, 'Changed');
    assert.deepEqual(w.ctx.emitted.at(-1).payload, { value: '' });
  },
  'data-table': (w) => {
    const rows = Array.from({ length: 5000 }, (_, i) => ({ id: `r${i}`, name: `Row ${i}`, value: i }));
    const t0 = performance.now();
    update(w, { Data: rows, RowKey: 'id', PageSize: 50 });
    const ms = performance.now() - t0;
    const tbody = w.root.find('tbody');
    assert.equal(tbody.findAll('tr').length, 50, 'one page of rows in the DOM');
    assert.equal(w.root.find('thead').findAll('th').length, 3, 'default columns from the rows');
    assert.ok(ms < 1000, `5000 rows applied in ${ms.toFixed(1)} ms`);
    const third = tbody.findAll('tr')[2];
    third.find('td').dispatchEvent(new FakeEvent('click'));
    assert.equal(w.ctx.emitted.at(-1).event, 'RowSelected');
    assert.equal(w.props.SelectedRow.id, 'r2');
    assert.equal(tbody.findAll('tr')[2].getAttribute('aria-selected'), 'true', 'row re-rendered as selected');
    assert.equal(w.root.activeElement, tbody.findAll('tr')[2], 'clicked row has the focus');
    // Refresh with new objects: the key keeps the selection, no new RowSelected.
    const events = w.ctx.emitted.length;
    update(w, { Data: rows.map((r) => ({ ...r, value: r.value + 1 })) });
    assert.equal(w.props.SelectedRow.id, 'r2', 'selection kept by RowKey');
    assert.equal(w.props.SelectedRow.value, 3, 'selected row is the refreshed object');
    assert.equal(w.ctx.emitted.length, events, 'refresh emits no RowSelected');
    // Keyboard: down twice from row 2, then Enter selects row 4.
    const focused = tbody.findAll('tr')[2];
    key(focused, 'ArrowDown');
    key(tbody.findAll('tr')[3], 'ArrowDown');
    key(tbody.findAll('tr')[4], 'Enter');
    assert.equal(w.props.SelectedRow.id, 'r4', 'keyboard selection');
    assert.equal(tbody.findAll('tr')[4].tabIndex, 0, 'roving tab stop on the active row');
    // Paging.
    w.root.findAll('.vs-table__page-button')[1].click();
    assert.equal(tbody.findAll('tr')[0].dataset.index, '50', 'next page');
    // Double click.
    tbody.findAll('tr')[1].dispatchEvent(new FakeEvent('dblclick'));
    assert.equal(w.ctx.emitted.at(-1).event, 'RowDoubleClicked');
    assert.equal(w.ctx.emitted.at(-1).payload.row.id, 'r51');
    // Services.
    w.widget.invoke('SelectFirstRow', {}, w.ctx);
    assert.equal(w.props.SelectedRow.id, 'r0');
    assert.equal(tbody.findAll('tr')[0].dataset.index, '0', 'SelectFirstRow shows the first page');
    w.widget.invoke('ClearSelection', {}, w.ctx);
    assert.equal(w.props.SelectedRow, null);
    assert.deepEqual(w.props.SelectedRows, []);
    // Multi select and the object form of DATATABLE.
    update(w, { MultiSelect: true, Data: { columns: [{ name: 'id' }, { name: 'name' }], rows: rows.slice(0, 10) } });
    assert.equal(w.root.find('thead').findAll('th').length, 2, 'declared columns of the object form');
    tbody.findAll('tr')[1].dispatchEvent(new FakeEvent('click'));
    tbody.findAll('tr')[3].dispatchEvent(new FakeEvent('click'));
    assert.deepEqual(w.props.SelectedRows.map((r) => r.id), ['r1', 'r3']);
    update(w, { Columns: [{ field: 'name', title: '[[col.name]]', width: 120 }, { field: 'id', align: 'right' }] });
    const th = w.root.find('th');
    assert.equal(th.textContent, 'T(col.name)');
    assert.equal(th.style.getPropertyValue('width'), '120px');
    assert.equal(w.root.findAll('th')[1].textContent, 'id', 'title defaults to the field');
    assert.equal(w.root.findAll('th')[1].style.getPropertyValue('text-align'), 'right', 'align on the header');
    assert.equal(tbody.findAll('tr')[0].findAll('td')[1].style.getPropertyValue('text-align'), 'right', 'align on the cells');
    update(w, { Columns: [{ field: 'id', align: 'sideways' }] });
    assert.equal(tbody.findAll('tr')[0].findAll('td')[0].style.getPropertyValue('text-align'), '', 'unknown align ignored');
    // Automatic columns (Columns empty): plain fields only, "name" first, "id" last, at most 12.
    const wide = Array.from({ length: 3 }, (_, i) => {
      const row = { id: `a${i}`, location: { type: 'Point', coordinates: [1, 2] }, tags: ['x'], notes: null, name: `Asset ${i}` };
      for (let k = 0; k < 20; k++) row[`attr${k}`] = k;
      return row;
    });
    update(w, { Columns: null, Data: wide });
    const heads = w.root.findAll('th').map((h) => h.textContent);
    assert.equal(heads.length, 12, 'at most 12 automatic columns');
    assert.equal(heads[0], 'name', 'name first');
    assert.equal(heads.at(-1), 'id', 'id last');
    assert.ok(!heads.includes('location') && !heads.includes('tags'), 'object and array fields are not automatic');
    assert.deepEqual(heads.slice(1, 4), ['notes', 'attr0', 'attr1'], 'the others in order of appearance');
    update(w, { Columns: ['location'] });
    assert.equal(tbody.findAll('tr')[0].find('td').textContent, '{"type":"Point","coordinates":[1,2]}', 'explicit columns show anything');
    // Without RowKey the field "id" identifies the rows (every row has a distinct one): a refresh keeps the selection.
    update(w, { RowKey: '', Columns: null, Data: rows.slice(0, 10) });
    tbody.findAll('tr')[1].dispatchEvent(new FakeEvent('click'));
    tbody.findAll('tr')[3].dispatchEvent(new FakeEvent('click'));
    assert.deepEqual(w.props.SelectedRows.map((r) => r.id), ['r1', 'r3']);
    update(w, { Data: rows.slice(0, 10).map((r) => ({ ...r })) });
    assert.deepEqual(w.props.SelectedRows.map((r) => r.id), ['r1', 'r3'], 'selection kept by id without RowKey');
    assert.equal(w.props.SelectedRows[0] === rows[1], false, 'the selected rows are the refreshed objects');
    // A refresh that leaves the selected rows untouched writes nothing.
    const selectedBefore = w.props.SelectedRows;
    const patched = rows.slice(0, 10).map((r) => ({ ...r }));
    for (const i of [1, 3]) patched[i] = selectedBefore[i === 1 ? 0 : 1];
    update(w, { Data: patched });
    assert.equal(w.props.SelectedRows, selectedBefore, 'unchanged selected rows: nothing written');
    // Rows without an id (and without RowKey): a refresh clears the selection.
    update(w, { Data: rows.slice(0, 10).map(({ id, ...r }) => r) });
    assert.deepEqual(w.props.SelectedRows, []);
    update(w, { Data: rows.slice(0, 10) });
    // A state column (ctx.states): icon, value, label for assistive technology; colours as custom properties.
    w.ctx.states = fakeStates();
    update(w, { Columns: [{ field: 'name' }, { field: 'value', state: 'levels' }] });
    const cell = tbody.findAll('tr')[0].findAll('td')[1];
    assert.ok(cell.classList.contains('vs-table__state'), 'state cell');
    assert.equal(cell.find('.vs-table__state-value').textContent, '0');
    assert.equal(cell.find('.vs-table__sr').textContent, ' (Low)');
    assert.equal(cell.getAttribute('title'), 'Low');
    assert.equal(cell.style.getPropertyValue('--vs-table-state-color'), 'var(--vs-state-critical, #b00020)');
    assert.ok(cell.classList.contains('vs-table__state--badge'), 'badge');
    update(w, { Data: rows.slice(0, 10).map((r) => ({ ...r, value: 99 })) });
    const again = tbody.findAll('tr')[0].findAll('td')[1];
    assert.equal(again.getAttribute('title'), 'Good', 'the cell follows the value');
    assert.equal(again.style.getPropertyValue('--vs-table-state-background'), '', 'background removed');
    update(w, { Columns: [{ field: 'name' }, { field: 'value' }] });
    const plain = tbody.findAll('tr')[0].findAll('td')[1];
    assert.equal(plain.textContent, '99', 'plain again');
    assert.equal(plain.getAttribute('title'), null);
    assert.ok(!plain.classList.contains('vs-table__state'));
    // A locale switch: titles and pager follow without a remount.
    update(w, { Columns: [{ field: 'name', title: '[[col.name]] / [[col.x]]' }] });
    assert.equal(w.root.find('th').textContent, 'T(col.name) / T(col.x)', 'every token in a title');
    const t = w.ctx.t;
    w.ctx.t = (k, f) => (k.startsWith('vs.') ? `de:${f}` : `D(${k})`);
    w.widget.localeChanged('de');
    assert.equal(w.root.find('th').textContent, 'D(col.name) / D(col.x)', 'titles after localeChanged');
    assert.equal(w.root.findAll('.vs-table__page-button')[0].textContent, 'de:Previous', 'pager after localeChanged');
    w.ctx.t = t;
    w.widget.statesChanged();
  },
  'view-slot': (w) => {
    // Builder / preview: a labelled placeholder, no slot.
    assert.equal(w.root.find('.vs-slot__title').textContent, 'Page content');
    assert.equal(w.root.find('slot'), null, 'no slot outside the runtime');
    update(w, { DefaultView: 'overview', Padding: 8 });
    assert.ok(w.root.find('.vs-slot__hint').textContent.includes('overview'), 'the default view is named');
    assert.equal(w.root.find('.vs-slot').style.getPropertyValue('inset'), '8px');
    // Runtime: one slot, the page goes into the light DOM.
    const props = {};
    const host = doc.createElement('div');
    const root = new FakeShadowRoot(doc, host);
    const ctx = { ...makeCtx(props), mode: 'runtime' };
    const r = new w.widget.constructor();
    r.mount(root, ctx);
    assert.ok(root.find('slot'), 'a slot at run time');
    assert.equal(root.find('.vs-slot__placeholder'), null);
    r.destroy();
    assert.equal(root.childNodes.length, 0);
  },
  'menu-nav': async (w) => {
    // Without ctx.menus (the test console): a quiet message.
    update(w, { Menu: 'main' });
    assert.ok(w.root.find('.vs-menu__note').textContent.length > 0, 'quiet message without ctx.menus');
    assert.equal(w.root.find('nav').getAttribute('aria-label'), 'Menu');
    // With the host services: a second instance.
    const menu = {
      name: 'main', label: 'Main', defaultItemId: 'a',
      items: [
        { id: 'a', label: 'Overview', icon: 'view-dashboard', linkType: 'VIEW', destination: 'overview' },
        { id: 'g', label: 'Reports', linkType: 'MENU', items: [
          { id: 'r1', label: 'Line 1', linkType: 'VIEW', destination: 'report', params: { line: 'L1' } },
          { id: 'r0', label: 'All', linkType: 'VIEW', destination: 'report' }
        ] },
        { id: 'x', label: 'Docs', linkType: 'HYPERLINK', destination: 'https://example.org/', target: '_blank' },
        { id: 'bad', label: 'Bad', linkType: 'HYPERLINK', destination: 'javascript:alert(1)' }
      ]
    };
    let location = { view: 'report', params: { line: 'L1', extra: 'y' } };
    const changes = new Set();
    const navigated = [];
    const props = { Menu: 'main' };
    const host = doc.createElement('div');
    const root = new FakeShadowRoot(doc, host);
    const ctx = {
      ...makeCtx(props),
      mode: 'runtime',
      menus: { effective: async (name) => { assert.equal(name, 'main'); return menu; } },
      navigation: {
        current: () => location,
        navigate: (view, params) => { navigated.push({ view, params }); return Promise.resolve(true); },
        hrefFor: (view, params) => `#/run/${view}${params && params.line ? `?line=${params.line}` : ''}`,
        onChange: (cb) => { changes.add(cb); return () => changes.delete(cb); },
        open: () => undefined,
        back: () => undefined
      }
    };
    const m = new w.widget.constructor();
    const listenersBefore = live.listeners;
    m.mount(root, ctx);
    await sleep(0);
    const nav = root.find('nav');
    assert.equal(nav.getAttribute('aria-label'), 'Main', 'landmark named by the menu label');
    const links = nav.findAll('a');
    assert.equal(links.length, 5, 'four views and two hyperlinks rendered as links (one refused)');
    const byId = (id) => [...nav.findAll('a'), ...nav.findAll('button')].find((e) => e.dataset.itemId === id);
    assert.equal(byId('a').href, '#/run/overview', 'view link from hrefFor');
    assert.equal(byId('r1').getAttribute('aria-current'), 'page', 'the most specific match is active');
    assert.equal(byId('r0').getAttribute('aria-current'), null, 'the less specific match is not');
    assert.equal(byId('g').getAttribute('aria-expanded'), 'true', 'the group of the active item is open');
    assert.equal(byId('x').getAttribute('rel'), 'noopener', 'noopener with _blank');
    assert.equal(byId('bad').getAttribute('href'), null, 'a javascript: URL is not a link');
    assert.equal(byId('bad').getAttribute('aria-disabled'), 'true');
    assert.deepEqual(ctx.written.at(-1), { name: 'ActiveItem', value: { id: 'r1', label: 'Line 1', linkType: 'VIEW', destination: 'report', params: { line: 'L1' } } });
    assert.equal(byId('r1').tabIndex, 0, 'roving tab stop on the active item');
    // Keyboard: Up from r1 reaches the group, Left closes it, Down goes on to the hyperlink.
    key(byId('r1'), 'ArrowUp');
    assert.equal(root.activeElement, byId('g'));
    key(byId('g'), 'ArrowLeft');
    assert.equal(byId('g').getAttribute('aria-expanded'), 'false', 'Left closes the group');
    key(byId('g'), 'ArrowDown');
    assert.equal(root.activeElement, byId('x'), 'the closed group is skipped');
    key(byId('x'), 'Home');
    assert.equal(root.activeElement, byId('a'));
    // Enter on a view link navigates in place and reports the item.
    key(byId('a'), 'Enter');
    assert.deepEqual(navigated.at(-1), { view: 'overview', params: {} });
    assert.deepEqual(ctx.emitted.at(-1), { event: 'ItemSelected', payload: { item: { id: 'a', label: 'Overview', linkType: 'VIEW', destination: 'overview' } } });
    // A modified click is left to the browser.
    const ctrl = new FakeEvent('click', { ctrlKey: true });
    byId('a').dispatchEvent(ctrl);
    assert.equal(ctrl.defaultPrevented, false, 'Ctrl + click opens a new tab');
    assert.equal(navigated.length, 1);
    // A navigation elsewhere marks the new item.
    location = { view: 'overview', params: {} };
    for (const cb of changes) cb(location);
    assert.equal(byId('a').getAttribute('aria-current'), 'page');
    // Collapsed: icons only, the toggle writes Collapsed.
    root.find('.vs-menu__collapse').click();
    assert.deepEqual(ctx.written.at(-1), { name: 'Collapsed', value: true });
    assert.equal(byId('a').title, 'Overview', 'tooltip when collapsed');
    // Horizontal: Escape closes the fly-out.
    m.update(['Orientation', 'Collapsed'], { ...props, Orientation: 'horizontal', Collapsed: false }, ctx);
    key(byId('g'), 'ArrowDown');
    assert.equal(byId('g').getAttribute('aria-expanded'), 'true', 'Down opens the fly-out');
    key(byId('r1'), 'Escape');
    assert.equal(byId('g').getAttribute('aria-expanded'), 'false', 'Escape closes it');
    assert.equal(root.activeElement, byId('g'));
    // Labels with tokens follow a locale switch without a remount (docs/presentation.md, "The locale of a page").
    menu.items[0].label = '[[menu.overview]] ([[menu.home]])';
    m.update(['Menu'], { ...props, Menu: 'main' }, ctx);
    await sleep(0);
    assert.equal(byId('a').textContent.includes('T(menu.overview) (T(menu.home))'), true, 'every token of a label');
    ctx.t = (k, f) => (k.startsWith('vs.') ? f : `D(${k})`);
    m.localeChanged('de');
    assert.equal(byId('a').textContent.includes('D(menu.overview) (D(menu.home))'), true, 'labels after localeChanged');
    // A failed menu: a quiet message.
    ctx.menus = { effective: () => Promise.reject(new Error('404')) };
    m.update(['Menu'], { ...props, Menu: 'gone' }, ctx);
    await sleep(0);
    assert.ok(root.find('.vs-menu__note'), 'quiet message for a failed menu');
    m.destroy();
    assert.equal(changes.size, 0, 'onChange released');
    assert.equal(live.listeners, listenersBefore, 'listeners released');
    assert.equal(root.childNodes.length, 0);
  },
  'echarts-chart': async (w) => {
    const chart = echartsLog.charts.at(-1);
    assert.ok(chart && !chart.disposed, 'chart created');
    const rows = [
      { t: '2026-01-01T00:00:00Z', a: 1, b: 2, label: 'x' },
      { t: '2026-01-02T00:00:00Z', a: 3, b: 4, label: 'y' }
    ];
    update(w, { Data: rows, Title: '[[chart.title]]' });
    let last = chart.options.at(-1);
    // The plain wheel belongs to the page: the inside zoom needs Ctrl and never pans with the wheel.
    assert.deepEqual(last.option.dataZoom[0], { type: 'inside', xAxisIndex: 0, zoomOnMouseWheel: 'ctrl', moveOnMouseWheel: false });
    assert.equal(last.option.dataZoom[1].type, 'slider', 'the slider stays');
    // The wheel guard: the stub cancels every wheel it sees (as echarts 5.5.0 does inside the grid), so a plain
    // wheel must not reach it (page scrolls); with Ctrl it does (chart zooms, page zoom prevented).
    const wheel = (init) => {
      const e = new FakeEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120, ...init });
      chart.canvas.dispatchEvent(e);
      return e;
    };
    let seen = chart.wheels.length;
    assert.equal(wheel({}).defaultPrevented, false, 'plain wheel: not cancelled, the page scrolls');
    assert.equal(wheel({ metaKey: true }).defaultPrevented, false, 'Meta + wheel: not cancelled');
    assert.equal(wheel({ shiftKey: true }).defaultPrevented, false, 'Shift + wheel: not cancelled');
    assert.equal(chart.wheels.length, seen, 'echarts saw none of them');
    assert.equal(wheel({ ctrlKey: true }).defaultPrevented, true, 'Ctrl + wheel reaches the chart');
    assert.equal(chart.wheels.length, seen + 1, 'echarts saw the Ctrl wheel');
    assert.equal(last.option.series.length, 2, 'numeric fields become series');
    assert.equal(last.option.xAxis.type, 'time', 'ISO dates give a time axis');
    assert.equal(last.option.title.text, 'T(chart.title)');
    assert.deepEqual(last.settings, { notMerge: true });
    update(w, { Data: rows.map((r) => ({ ...r, a: r.a + 1 })) });
    last = chart.options.at(-1);
    assert.equal(last.settings.notMerge, false, 'a data refresh with the same structure merges (zoom kept)');
    update(w, { ChartType: 'pie', XField: 'label', YFields: 'b', Option: { legend: { show: false } } });
    last = chart.options.at(-1);
    assert.equal(last.option.series[0].type, 'pie');
    assert.deepEqual(last.option.series[0].data, [{ name: 'x', value: 2 }, { name: 'y', value: 4 }]);
    assert.equal(last.option.legend.show, false, 'Option merged over the generated option');
    update(w, { ChartType: 'line', XField: '', YFields: '', Option: { dataZoom: [{ type: 'inside', zoomOnMouseWheel: true }] } });
    last = chart.options.at(-1);
    assert.deepEqual(last.option.dataZoom, [{ type: 'inside', zoomOnMouseWheel: true }], 'Option overrides the wheel rule');
    seen = chart.wheels.length;
    assert.equal(wheel({}).defaultPrevented, true, 'Option zoomOnMouseWheel true: the guard is off');
    update(w, { Option: { dataZoom: [{ type: 'inside', zoomOnMouseWheel: 'shift' }] } });
    assert.equal(wheel({}).defaultPrevented, false, 'Option shift: a plain wheel scrolls');
    assert.equal(wheel({ shiftKey: true }).defaultPrevented, true, 'Option shift: Shift + wheel reaches the chart');
    update(w, { ChartType: 'pie', Option: null });
    assert.equal(wheel({}).defaultPrevented, true, 'no inside dataZoom (pie): the widget leaves the wheel alone');
    update(w, { ChartType: 'line' });
    update(w, { ChartType: 'bar', YMin: 0, YMax: 10, Option: '{"__proto__": {"polluted": 1}}' });
    last = chart.options.at(-1);
    assert.equal(last.option.yAxis.min, 0);
    assert.equal(last.option.yAxis.max, 10);
    assert.equal({}.polluted, undefined, 'no prototype pollution through Option');
    chart.handlers.get('click')({ seriesName: 'b', seriesIndex: 0, dataIndex: 1, name: 'y', value: 4 });
    assert.equal(w.ctx.emitted.at(-1).event, 'PointClicked');
    assert.equal(w.props.SelectedPoint.row.label, 'y', 'SelectedPoint carries the row');
    chart.handlers.get('datazoom')();
    chart.handlers.get('datazoom')();
    await sleep(250);
    const ranges = w.ctx.emitted.filter((e) => e.event === 'RangeChanged');
    assert.equal(ranges.length, 1, 'zoom events are throttled');
    assert.deepEqual(ranges[0].payload, { start: 10, end: 60, startValue: 1, endValue: 6 });
    w.widget.invoke('ResetZoom', {}, w.ctx);
    assert.deepEqual(chart.actions.at(-1), { type: 'dataZoom', start: 0, end: 100 });
    w.widget.invoke('Resize', {}, w.ctx);
    w.ctx.resizeCallbacks.forEach((cb) => cb(300, 200));
    assert.equal(chart.resizes, 2, 'Resize service and ctx.onResize');
    assert.equal(w.widget.invoke('ExportPNG', { download: false }, w.ctx), 'data:image/png;base64,AAAA');
    const before = w.root.childNodes.length;
    w.widget.invoke('ExportPNG', { fileName: 'my chart' }, w.ctx);
    assert.equal(w.root.childNodes.length, before, 'download link removed again');
    // themeChanged (docs/presentation.md, "How a theme is chosen"): the colours are read again from ctx.theme; a full render, no new chart.
    const charts = echartsLog.charts.length;
    w.ctx.theme = { '--vs-accent': '#4d9d2a', '--or-app-color4': '#123456', '--vs-text': '#eeeeee', '--vs-font-family': 'Inter' };
    w.widget.themeChanged(w.ctx.theme);
    last = chart.options.at(-1);
    assert.equal(echartsLog.charts.length, charts, 'no new chart');
    assert.equal(last.option.color[0], '#123456', 'a catalogue default does not hide the Manager colour of the theme');
    assert.equal(last.option.textStyle.color, '#eeeeee', 'text colour of the theme');
    assert.equal(last.option.textStyle.fontFamily, 'Inter', 'font of the theme');
    assert.deepEqual(last.settings, { notMerge: true }, 'colours are part of the render key');
    w.widget.localeChanged('de');
    // A zoom pending at destroy must be cancelled.
    chart.handlers.get('datazoom')();
  },
  'locale-select': async (w) => {
    const select = w.root.find('select');
    const label = w.root.find('label');
    const note = w.root.find('.vs-field__note');
    assert.equal(label.htmlFor, select.id, 'label for the select');
    assert.equal(label.textContent, 'Language', 'empty Label: the fixed text');
    assert.equal(select.disabled, true, 'without ctx.i18n: disabled');
    assert.equal(note.hidden, false, 'and a note');
    assert.equal(select.getAttribute('aria-describedby'), note.id, 'the note describes the select');
    const calls = [];
    const i18n = {
      locale: 'en-US',
      resolved: 'en',
      locales: () => ['default', 'en', 'tr'],
      setLocale: async (l) => {
        calls.push(l);
        i18n.locale = l;
        i18n.resolved = l;
        w.widget.localeChanged(l);
      }
    };
    w.ctx.i18n = i18n;
    w.widget.localeChanged('en-US');
    assert.equal(select.disabled, false, 'enabled with ctx.i18n');
    assert.equal(note.hidden, true);
    assert.equal(select.getAttribute('aria-describedby'), null);
    const options = select.findAll('option');
    assert.deepEqual(options.map((o) => o.value), ['default', 'en', 'tr']);
    assert.equal(options[0].textContent, 'Default', '"default" is shown as Default');
    assert.equal(options[2].textContent, 'Türkçe', 'a language in its own name (Intl.DisplayNames)');
    assert.equal(select.value, 'en', 'en-US resolved to en is selected');
    assert.deepEqual(w.ctx.written.at(-1), { name: 'Locale', value: 'en-US' }, 'Locale: the requested locale');
    select.value = 'tr';
    select.dispatchEvent(new FakeEvent('change'));
    await sleep(0);
    assert.deepEqual(calls, ['tr'], 'setLocale called');
    assert.deepEqual(w.ctx.emitted.at(-1), { event: 'Changed', payload: { locale: 'tr' } });
    assert.deepEqual(w.ctx.written.at(-1), { name: 'Locale', value: 'tr' });
    assert.equal(select.getAttribute('aria-busy'), null, 'not busy afterwards');
    update(w, { Locales: ['tr', 'en', 'xx'], Label: 'Dil' });
    assert.deepEqual(select.findAll('option').map((o) => o.value), ['tr', 'en'], 'Locales restricts and orders');
    assert.equal(label.textContent, 'Dil');
    update(w, { Locales: 'not json' });
    assert.equal(select.findAll('option').length, 3, 'an unusable Locales is ignored');
  },
  'theme-select': async (w) => {
    const select = w.root.find('select');
    const label = w.root.find('label');
    assert.equal(label.htmlFor, select.id, 'label for the select');
    assert.equal(label.textContent, 'Theme', 'empty Label: the fixed text');
    assert.equal(select.disabled, true, 'without ctx.theming: disabled');
    let name = 'day';
    const calls = [];
    w.ctx.theming = {
      get name() { return name; },
      themes: async () => [{ name: 'night', displayName: 'Night shift' }, { name: 'day', displayName: 'Day' }],
      setTheme: async (n) => {
        calls.push(n);
        name = n === null ? 'day' : n;
        w.widget.themeChanged({});
      }
    };
    w.widget.themeChanged({});
    await sleep(0);
    assert.equal(select.disabled, false, 'enabled with ctx.theming');
    assert.deepEqual(select.findAll('option').map((o) => [o.value, o.textContent]), [['', 'Default'], ['night', 'Night shift'], ['day', 'Day']]);
    assert.equal(select.value, 'day', 'the theme shown is selected');
    assert.deepEqual(w.ctx.written.at(-1), { name: 'Theme', value: 'day' });
    select.value = 'night';
    select.dispatchEvent(new FakeEvent('change'));
    await sleep(0);
    assert.deepEqual(calls, ['night']);
    assert.deepEqual(w.ctx.emitted.at(-1), { event: 'Changed', payload: { theme: 'night' } });
    assert.deepEqual(w.ctx.written.at(-1), { name: 'Theme', value: 'night' });
    select.value = '';
    select.dispatchEvent(new FakeEvent('change'));
    await sleep(0);
    assert.deepEqual(calls, ['night', null], '"Default" removes the choice');
    assert.deepEqual(w.ctx.emitted.at(-1), { event: 'Changed', payload: { theme: null } });
    update(w, { Themes: ['night'] });
    assert.deepEqual(select.findAll('option').map((o) => o.value), ['', 'night'], 'Themes restricts');
    assert.equal(select.value, '', 'a theme outside the list shows Default');
  }
};

// ---------------------------------------------------------------------------------------------------------------
// Run

let failed = 0;
for (const name of NAMES) {
  try {
    const expected = JSON.parse(readFileSync(join(BUILTIN, name, 'manifest.json'), 'utf8'));
    const source = readFileSync(join(BUILTIN, name, 'widget.js'), 'utf8').replace(/\r\n/g, '\n');
    const block = findBlock(source);
    assert.ok(block, 'widget.js has the generated @view-studio:manifest block');
    assert.equal(source.substring(block.start, block.end), renderBlock(expected), 'the block is the IDE rendering of manifest.json');
    const mod = await loadModule(name);
    assert.deepEqual(mod.manifest, expected, 'exported manifest equals manifest.json');
    const Widget = mod.default;
    assert.equal(typeof Widget, 'function', 'default export is a class');
    for (const m of ['mount', 'update', 'invoke', 'destroy']) {
      assert.equal(typeof Widget.prototype[m], 'function', `method ${m}`);
    }
    const listenersBefore = live.listeners;
    const timersBefore = live.timers.size;
    const props = {};
    const mounted = mountWidget(Widget, props);
    const w = { ...mounted, props };
    assert.ok(w.root.childNodes.length > 0, 'mount rendered into the shadow root');
    w.widget.update(Object.keys(expected.properties), { ...props }, w.ctx); // a host may send all values first
    await scenarios[name](w);
    for (const service of expected.services) {
      if (name !== 'echarts-chart') w.widget.invoke(service, {}, w.ctx);
    }
    assert.equal(w.widget.invoke('NoSuchService', {}, w.ctx), undefined, 'unknown service is ignored');
    w.widget.destroy();
    assert.equal(w.root.childNodes.length, 0, 'destroy() empties the shadow root');
    assert.equal(live.listeners, listenersBefore, 'destroy() removed every event listener');
    assert.equal(live.timers.size, timersBefore, 'destroy() cleared every timer');
    if (name === 'echarts-chart') assert.ok(echartsLog.charts.at(-1).disposed, 'chart disposed');
    w.widget.destroy(); // a second destroy is harmless
    console.log(`PASS ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}: ${err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : err}`);
  }
}
// No built-in takes the mouse wheel or touch scrolling from the page (docs/views.md, "Layout"): the only wheel listeners are the
// chart's capture guard (it never cancels, checked above) and the echarts stub's; no touch listener; and no CSS that
// stops scroll chaining (a scroll area hands the wheel over to the page at its ends, the browser default).
try {
  assert.ok(live.wheel.every((l) => l.capture || l.stub), 'only capture-phase wheel guards (echarts-chart)');
  for (const type of ['DOMMouseScroll', 'touchmove']) {
    assert.ok(!live.types.has(type), `no built-in listens to ${type}`);
  }
  for (const name of NAMES) {
    const css = readFileSync(join(BUILTIN, name, 'widget.css'), 'utf8');
    assert.ok(!/overscroll-behavior\s*:\s*(contain|none)/.test(css), `${name}: no overscroll-behavior that keeps the wheel`);
    assert.ok(!/touch-action\s*:\s*none/.test(css), `${name}: no touch-action none`);
  }
  console.log('PASS wheel and scroll chaining');
} catch (err) {
  failed++;
  console.log(`FAIL wheel and scroll chaining: ${err && err.message}`);
}
console.log(`smoke: ${NAMES.length - failed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
