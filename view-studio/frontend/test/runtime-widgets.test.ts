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
 * Live data behaviour of the built-in widgets the runtime streams into: echarts-chart (the shipped widget.js over a
 * recording echarts stub), data-table and value-display. Widgets are mounted directly into a shadow root with a
 * minimal ctx, as the widget host does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as mdi from '@mdi/js';
import { chartModuleOver, echartsStub } from './runtime-fakes.js';

const ROOT = '../../backend/src/main/resources/builtin/';
const modules = import.meta.glob<{ default: new () => Widget }>([
  '../../backend/src/main/resources/builtin/value-display/widget.js',
  '../../backend/src/main/resources/builtin/data-table/widget.js',
], { eager: true });

interface Widget {
  mount(root: ShadowRoot, ctx: unknown): void;
  update(changed: string[], all: Record<string, unknown>, ctx: unknown): void;
  invoke(service: string, args?: unknown): unknown;
  destroy(): void;
}

function mount(Widget: new () => Widget, initial: Record<string, unknown> = {}, mode: 'runtime' | 'builder' = 'runtime') {
  const props: Record<string, unknown> = { ...initial };
  const resize: Array<(w: number, h: number) => void> = [];
  const ctx = {
    getProp: (n: string) => props[n],
    setProp: (n: string, v: unknown) => { props[n] = v; },
    emit: vi.fn(),
    t: (_key: string, fallback: string) => fallback,
    onResize: (cb: (w: number, h: number) => void) => { resize.push(cb); },
    theme: {}, locale: 'en', realm: 'master', mode,
  };
  const host = document.createElement('div');
  document.body.append(host);
  const root = host.attachShadow({ mode: 'open' });
  const widget = new Widget();
  widget.mount(root, ctx);
  widget.update(Object.keys(props), { ...props }, ctx);
  const update = (changed: Record<string, unknown>): void => {
    Object.assign(props, changed);
    widget.update(Object.keys(changed), { ...props }, ctx);
  };
  return { widget, root, ctx, props, update, resize: (w: number, h: number) => resize.forEach((cb) => cb(w, h)) };
}

/** An IntersectionObserver whose visibility the test sets. */
class FakeIntersectionObserver {
  static last: FakeIntersectionObserver | undefined;
  observed: Element[] = [];
  disconnected = false;
  constructor(private readonly cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
    FakeIntersectionObserver.last = this;
  }
  observe(el: Element): void { this.observed.push(el); }
  disconnect(): void { this.disconnected = true; }
  set(visible: boolean): void { this.cb([{ isIntersecting: visible }]); }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('echarts-chart with live data', () => {
  const rowsUpTo = (n: number, from = 0) => Array.from({ length: n - from }, (_, i) => ({ timestamp: 1.7e12 + (from + i) * 1000, a: from + i, b: (from + i) * 2 }));

  it('streams appended rows: series data only, no animation, merged lazily, at most once per frame', async () => {
    const stub = echartsStub();
    const { default: Chart } = chartModuleOver(stub.module) as { default: new () => Widget };
    const w = mount(Chart, { XField: 'timestamp' });
    const chart = stub.charts[0]!;
    const all = rowsUpTo(200);
    let data = all.slice(0, 5);
    const start = chart.options.length;
    w.update({ Data: data });
    expect(chart.options).toHaveLength(start + 1);
    expect(chart.options.at(-1)?.settings).toEqual({ notMerge: true });
    expect((chart.options.at(-1)?.option['series'] as unknown[]).length).toBe(2);
    const fullPoints = chart.points;

    // Two appends within one frame (the second also drops the oldest row, as a full buffer does).
    data = [...data, all[5]!];
    w.update({ Data: data });
    data = [...data.slice(1), all[6]!];
    w.update({ Data: data });
    expect(chart.options).toHaveLength(start + 1);
    await vi.advanceTimersByTimeAsync(16);
    expect(chart.options).toHaveLength(start + 2);
    const streamed = chart.options.at(-1)!;
    expect(Object.keys(streamed.option).sort()).toEqual(['animation', 'series']);
    expect(streamed.option['animation']).toBe(false);
    expect(streamed.settings).toEqual({ notMerge: false, lazyUpdate: true, silent: true });
    const series = streamed.option['series'] as Array<{ data: unknown[] }>;
    expect(series[0]!.data).toHaveLength(6);
    expect(series[0]!.data[0]).toEqual([all[1]!.timestamp, 1]);
    expect(series[0]!.data.at(-1)).toEqual([all[6]!.timestamp, 6]);
    expect(series[1]!.data.at(-1)).toEqual([all[6]!.timestamp, 12]);
    expect(chart.points - fullPoints).toBe(12);

    // The same reference again: nothing.
    w.widget.update(['Data'], { ...w.props }, w.ctx);
    await vi.advanceTimersByTimeAsync(50);
    expect(chart.options).toHaveLength(start + 2);

    // New row objects (not a continuation): a full render that merges (zoom kept).
    w.update({ Data: data.map((r) => ({ ...r })) });
    expect(chart.options).toHaveLength(start + 3);
    expect(chart.options.at(-1)?.settings).toEqual({ notMerge: false, lazyUpdate: true });
    w.widget.destroy();
  });

  it('renders nothing while not visible (no size or out of view) and catches up once', async () => {
    const stub = echartsStub();
    const { default: Chart } = chartModuleOver(stub.module) as { default: new () => Widget };
    const w = mount(Chart, { XField: 'timestamp' });
    const chart = stub.charts[0]!;
    const io = FakeIntersectionObserver.last!;
    expect(io.observed).toHaveLength(1);
    let data = rowsUpTo(5);
    w.update({ Data: data });
    const before = chart.options.length;

    w.resize(0, 0);
    for (let i = 5; i < 50; i++) {
      data = [...data, { timestamp: 1.7e12 + i * 1000, a: i, b: i }];
      w.update({ Data: data });
      await vi.advanceTimersByTimeAsync(20);
    }
    w.update({ Title: 'Pressure' });
    expect(chart.options).toHaveLength(before);
    w.resize(300, 200);
    expect(chart.options).toHaveLength(before + 1);
    expect(chart.resizes).toBe(1);
    const caught = chart.options.at(-1)!;
    expect((caught.option['title'] as { text: string }).text).toBe('Pressure');
    expect((caught.option['series'] as Array<{ data: unknown[] }>)[0]!.data).toHaveLength(50);

    io.set(false);
    data = [...data, { timestamp: 1.7e12 + 50_000, a: 50, b: 50 }];
    w.update({ Data: data });
    await vi.advanceTimersByTimeAsync(100);
    expect(chart.options).toHaveLength(before + 1);
    io.set(true);
    expect(chart.options).toHaveLength(before + 2);
    w.widget.destroy();
  });

  it('destroy cancels a pending frame, disconnects the observer and disposes the chart', async () => {
    const stub = echartsStub();
    const { default: Chart } = chartModuleOver(stub.module) as { default: new () => Widget };
    const w = mount(Chart, { XField: 'timestamp' });
    const data = rowsUpTo(5);
    w.update({ Data: data });
    w.update({ Data: [...data, { timestamp: 1.7e12 + 99_000, a: 1, b: 1 }] });
    expect(vi.getTimerCount()).toBe(1);
    w.widget.destroy();
    expect(vi.getTimerCount()).toBe(0);
    expect(stub.charts[0]!.disposed).toBe(true);
    expect(FakeIntersectionObserver.last!.disconnected).toBe(true);
    expect(w.root.childNodes).toHaveLength(0);
  });
});

describe('data-table on refresh', () => {
  const Table = modules[`${ROOT}data-table/widget.js`]!.default;
  const machines = (temperature: number) => [
    { id: 'm1', name: 'Press', temperature },
    { id: 'm2', name: 'Lathe', temperature: 30 },
    { id: 'm3', name: 'Mill', temperature: 40 },
  ];

  it('the same Data reference again does no DOM work', () => {
    const w = mount(Table, { RowKey: 'id' });
    const data = machines(20);
    w.update({ Data: data });
    const rows = [...w.root.querySelectorAll('tbody tr')];
    expect(rows).toHaveLength(3);
    const create = vi.spyOn(document, 'createElement');
    w.widget.update(['Data'], { ...w.props }, w.ctx);
    w.widget.update(['Data', 'RowKey', 'SelectedRow'], { ...w.props }, w.ctx);
    expect(create).not.toHaveBeenCalled();
    expect([...w.root.querySelectorAll('tbody tr')]).toEqual(rows);
    w.widget.destroy();
  });

  it('keeps selection, focus, scroll position and the row elements; only changed cells are written', () => {
    const w = mount(Table, { RowKey: 'id' });
    w.update({ Data: machines(20) });
    const scroll = w.root.querySelector('.vs-table__scroll') as HTMLElement;
    const rows = [...w.root.querySelectorAll('tbody tr')] as HTMLElement[];
    rows[1]!.click();
    expect(w.ctx.emit).toHaveBeenLastCalledWith('RowSelected', { row: machines(20)[1], index: 1, count: 1 });
    expect(w.root.activeElement).toBe(rows[1]);
    scroll.scrollTop = 40;
    const scrollBefore = scroll.scrollTop;
    // Automatic columns: name, temperature, id ("name" first, "id" last).
    const nameCell = rows[0]!.children[0]!;
    const nameText = nameCell.firstChild;
    const create = vi.spyOn(document, 'createElement');
    w.update({ Data: machines(21) });
    expect(create).not.toHaveBeenCalled();
    const after = [...w.root.querySelectorAll('tbody tr')];
    expect(after).toEqual(rows);
    expect(rows[0]!.children[1]!.textContent).toBe('21');
    expect(nameCell.firstChild).toBe(nameText);
    expect(rows[1]!.getAttribute('aria-selected')).toBe('true');
    expect(w.root.activeElement).toBe(rows[1]);
    expect(scroll.scrollTop).toBe(scrollBefore);
    expect(w.ctx.emit).toHaveBeenCalledTimes(1);
    expect((w.props['SelectedRow'] as { id: string }).id).toBe('m2');

    // Rows in another order: selection and the focused row follow their key.
    w.update({ Data: [machines(21)[1]!, machines(21)[0]!, machines(21)[2]!] });
    expect(rows[0]!.getAttribute('aria-selected')).toBe('true');
    expect(rows[0]!.tabIndex).toBe(0);
    expect(rows[0]!.children[0]!.textContent).toBe('Lathe');
    w.widget.destroy();
  });

  it('a live patch without RowKey: the rows keep their selection by "id", page, focus and scroll; SelectedRow is the patched row', () => {
    const w = mount(Table, { PageSize: 2 });
    const data = [...machines(20), { id: 'm4', name: 'Drill', temperature: 50 }];
    w.update({ Data: data });
    const tbody = w.root.querySelector('tbody') as HTMLElement;
    (w.root.querySelectorAll('.vs-table__page-button')[1] as HTMLButtonElement).click();
    const rows = [...tbody.querySelectorAll('tr')] as HTMLElement[];
    expect(rows.map((r) => r.dataset['index'])).toEqual(['2', '3']);
    rows[1]!.click();
    expect((w.props['SelectedRow'] as { id: string }).id).toBe('m4');
    const scroll = w.root.querySelector('.vs-table__scroll') as HTMLElement;
    scroll.scrollTop = 30;
    const setProp = vi.spyOn(w.ctx, 'setProp');

    // The selected row patched (a new object for it only, as ASSET_QUERY publishes).
    const patched = data.slice();
    patched[3] = { ...data[3]!, temperature: 51 };
    w.update({ Data: patched });
    expect([...tbody.querySelectorAll('tr')]).toEqual(rows);
    expect(rows[1]!.getAttribute('aria-selected')).toBe('true');
    expect(rows[1]!.textContent).toContain('51');
    expect(w.root.activeElement).toBe(rows[1]);
    expect(scroll.scrollTop).toBe(30);
    expect(w.props['SelectedRow']).toBe(patched[3]);
    expect(w.props['SelectedRows']).toEqual([patched[3]]);
    expect(w.ctx.emit).toHaveBeenCalledTimes(1);   // the click only: a patch emits no RowSelected

    // Another row patched: the selection outputs are not written again.
    setProp.mockClear();
    const other = patched.slice();
    other[0] = { ...patched[0]!, temperature: 21 };
    w.update({ Data: other });
    expect(setProp).not.toHaveBeenCalled();
    expect(rows[1]!.getAttribute('aria-selected')).toBe('true');

    // A double click reports the current (patched) row.
    rows[1]!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(w.ctx.emit).toHaveBeenLastCalledWith('RowDoubleClicked', { row: patched[3], index: 3 });

    // Rows without a distinct id and no RowKey: a refresh clears the selection.
    w.update({ Data: other.map((r) => ({ name: r.name, temperature: r.temperature })) });
    expect(w.props['SelectedRow']).toBeNull();
    w.widget.destroy();
  });
});

describe('data-table column formats, display and marker', () => {
  const Table = modules[`${ROOT}data-table/widget.js`]!.default;
  const RULES: Record<string, { label: string; tone: string }> = { run: { label: 'Running', tone: 'good' }, stop: { label: 'Stopped', tone: 'critical' } };
  const withStates = (w: ReturnType<typeof mount>): void => {
    Object.assign(w.ctx, { states: { evaluate: (_name: string, v: unknown) => RULES[String(v)] ?? null, get: () => ({}) } });
  };
  const cells = (w: ReturnType<typeof mount>, col: number): Element[] =>
    [...w.root.querySelectorAll('tbody tr')].map((tr) => tr.children[col]!);

  it('numbers: decimals, thousands off, unit, percent; non-numbers as before; raw values stay in the selection', () => {
    const rows = [{ id: 'a', v: 12345.678, p: 0.256, t: 'n/a' }, { id: 'b', v: '7', p: null, t: 3 }];
    const w = mount(Table, { RowKey: 'id', Columns: [
      { field: 'v', format: { decimals: 1, unit: 'kWh' } },
      { field: 'v', title: 'plain', format: { decimals: 0, thousands: false } },
      { field: 'p', format: { percent: true, decimals: 1 } },
      { field: 't', format: { decimals: 2 } },
      { field: 'v', title: 'raw' },
    ] });
    w.update({ Data: rows });
    expect(cells(w, 0).map((c) => c.textContent)).toEqual(['12,345.7\u00a0kWh', '7.0\u00a0kWh']);
    expect(cells(w, 1).map((c) => c.textContent)).toEqual(['12346', '7']);
    expect(cells(w, 2).map((c) => c.textContent)).toEqual(['25.6%', '']);
    expect(cells(w, 3).map((c) => c.textContent)).toEqual(['n/a', '3.00']);
    expect(cells(w, 4).map((c) => c.textContent)).toEqual(['12345.678', '7']);
    (w.root.querySelector('tbody tr') as HTMLElement).click();
    expect(w.props['SelectedRow']).toBe(rows[0]);
    w.widget.destroy();
  });

  it('dates in the runtime locale: date, time, datetime, relative (a number, an ISO text or a Date); others as before', () => {
    vi.setSystemTime(new Date('2026-12-16T12:00:00Z'));
    const at = Date.parse('2026-12-16T09:00:00Z');
    const w = mount(Table, { Columns: [
      { field: 'at', format: 'relative' }, { field: 'at', format: { date: 'date' } }, { field: 'at', format: { date: 'datetime' } },
    ] });
    w.update({ Data: [{ at }, { at: '2026-12-14T12:00:00Z' }, { at: 'soon' }] });
    expect(cells(w, 0).map((c) => c.textContent)).toEqual(['3 hours ago', '2 days ago', 'soon']);
    expect(cells(w, 1)[0]!.textContent).toBe(new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(at));
    expect(cells(w, 2)[1]!.textContent).toBe(new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(Date.parse('2026-12-14T12:00:00Z')));
    w.widget.destroy();
  });

  it('display label / both, marker false; the state rule reads the raw value', () => {
    const w = mount(Table, {});
    withStates(w);
    w.update({ Columns: [
      { field: 's', state: 'machine', display: 'label' },
      { field: 's', state: 'machine', display: 'both', marker: false },
      { field: 's', state: 'machine' },
    ], Data: [{ s: 'run' }, { s: 'other' }] });
    const [label, both, value] = [cells(w, 0), cells(w, 1), cells(w, 2)];
    // label: the rule's label instead of the value; the value is the tooltip and in the hidden text.
    expect(label[0]!.querySelector('.vs-table__state-value')!.textContent).toBe('Running');
    expect(label[0]!.getAttribute('title')).toBe('run');
    expect(label[0]!.querySelector('.vs-table__sr')!.textContent).toBe(' (run)');
    expect(label[0]!.querySelector('.vs-table__state-icon')!.textContent).toBe('✓');
    // No matching rule: the value.
    expect(label[1]!.textContent).toBe('other');
    // both: value and visible label, no marker.
    expect(both[0]!.querySelector('.vs-table__state-value')!.textContent).toBe('run');
    expect(both[0]!.querySelector('.vs-table__state-label')!.textContent).toBe('Running');
    expect(both[0]!.querySelector('.vs-table__state-icon')).toBeNull();
    expect(both[0]!.querySelector('.vs-table__sr')).toBeNull();
    // value (default): as before.
    expect(value[0]!.textContent).toBe('✓run (Running)');
    expect(value[0]!.getAttribute('title')).toBe('Running');
    w.widget.destroy();
  });

  it('a rule icon of the studio\'s icon set is drawn as SVG without or-icon; any other name shows the tone\'s marker', () => {
    const rules: Record<string, Record<string, unknown>> = {
      stop: { label: 'Stopped', color: 'var(--vs-status-stopped)', icon: 'stop' },
      odd: { label: 'Odd', tone: 'warning', icon: 'not-in-the-set' },
    };
    const states = { evaluate: (_n: string, v: unknown) => rules[String(v)] ?? null, get: () => ({}) };
    const t = mount(Table, {});
    Object.assign(t.ctx, { states });
    t.update({ Columns: [{ field: 's', state: 'machine' }], Data: [{ s: 'stop' }, { s: 'odd' }] });
    const [stop, odd] = cells(t, 0);
    expect(stop!.querySelector('.vs-table__state-icon svg path')!.getAttribute('d')).toBe(mdi.mdiStop);
    expect(odd!.querySelector('.vs-table__state-icon svg')).toBeNull();
    expect(odd!.querySelector('.vs-table__state-icon')!.textContent).toBe('▲');
    t.widget.destroy();

    const Display = modules[`${ROOT}value-display/widget.js`]!.default;
    const d = mount(Display, { Value: 'stop', State: 'machine' });
    Object.assign(d.ctx, { states });
    d.update({ Value: 'odd' });
    expect(d.root.querySelector('.vs-value__state-icon')!.textContent).toBe('▲');
    d.update({ Value: 'stop' });
    const icon = d.root.querySelector<HTMLElement>('.vs-value__state-icon')!;
    expect(icon.hidden).toBe(false);
    expect(icon.querySelector('svg path')!.getAttribute('d')).toBe(mdi.mdiStop);
    d.widget.destroy();
  });
});

describe('value-display', () => {
  const Display = modules[`${ROOT}value-display/widget.js`]!.default;

  it('Thousands off, Format date / relative, Display label / both', () => {
    vi.setSystemTime(new Date('2026-12-16T12:00:00Z'));
    const w = mount(Display, { Value: 12345.5, Decimals: 1 });
    const number = w.root.querySelector('.vs-value__number') as HTMLElement;
    expect(number.textContent).toBe('12,345.5');
    w.update({ Thousands: false });
    expect(number.textContent).toBe('12345.5');
    w.update({ Format: 'relative', Value: Date.parse('2026-12-16T11:59:00Z') });
    expect(number.textContent).toBe('1 minute ago');
    w.update({ Format: 'date', Value: '2026-12-01T08:00:00Z' });
    expect(number.textContent).toBe(new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(Date.parse('2026-12-01T08:00:00Z')));
    w.update({ Format: 'number', Value: 'text' });
    expect(number.textContent).toBe('text');
    // Display with a state definition.
    Object.assign(w.ctx, { states: { evaluate: (_n: string, v: unknown) => (v === 80 ? { label: 'High', tone: 'warning' } : null), get: () => ({}) } });
    w.update({ Value: 80, Decimals: 0, Unit: '°C', State: 'temp', Display: 'label' });
    const box = w.root.querySelector('.vs-value') as HTMLElement;
    const unit = w.root.querySelector('.vs-value__unit') as HTMLElement;
    const sr = w.root.querySelector('.vs-value__sr') as HTMLElement;
    const after = w.root.querySelector('.vs-value__state-label') as HTMLElement;
    expect([number.textContent, unit.hidden, box.getAttribute('title'), sr.textContent, after.hidden]).toEqual(['High', true, '80 °C', ' (80 °C)', true]);
    expect(w.props['StateLabel']).toBe('High');
    w.update({ Display: 'both' });
    expect([number.textContent, unit.textContent, after.textContent, after.hidden, sr.textContent, box.getAttribute('title')])
      .toEqual(['80', '°C', 'High', false, '', 'High']);
    w.update({ Display: 'value' });
    expect([number.textContent, after.hidden, sr.textContent, box.getAttribute('title')]).toEqual(['80', true, ' (High)', 'High']);
    // No matching rule: label display shows the value.
    w.update({ Display: 'label', Value: 20 });
    expect([number.textContent, box.getAttribute('title')]).toEqual(['20', null]);
    w.widget.destroy();
  });

  it('without a label shows nothing at run time and a grey "Label" placeholder in the builder', () => {
    const run = mount(Display, { Value: 1 });
    const runLabel = run.root.querySelector('.vs-value__label') as HTMLElement;
    expect([runLabel.hidden, runLabel.textContent]).toEqual([true, '']);
    run.widget.destroy();
    const edit = mount(Display, { Value: 1 }, 'builder');
    const label = edit.root.querySelector('.vs-value__label') as HTMLElement;
    expect([label.hidden, label.textContent, label.classList.contains('vs-value__label--placeholder')]).toEqual([false, 'Label', true]);
    edit.update({ Label: 'Temperature' });
    expect([label.textContent, label.classList.contains('vs-value__label--placeholder')]).toEqual(['Temperature', false]);
    edit.widget.destroy();
  });

  it('an unchanged value does no DOM work; a changed value touches only its text', () => {
    const w = mount(Display, { Label: 'Temperature', Unit: '°C', Icon: 'T' });
    w.update({ Value: 21.5 });
    const number = w.root.querySelector('.vs-value__number') as HTMLElement;
    const label = w.root.querySelector('.vs-value__label') as HTMLElement;
    const icon = w.root.querySelector('.vs-value__icon') as HTMLElement;
    expect(number.textContent).toBe('21.5');
    const numberText = number.firstChild;
    const labelText = label.firstChild;
    const iconText = icon.firstChild;
    w.widget.update(['Value'], { ...w.props }, w.ctx);
    w.update({ Value: 21.5 });
    expect(number.firstChild).toBe(numberText);
    w.update({ Value: 22 });
    expect(number.textContent).toBe('22');
    expect(label.firstChild).toBe(labelText);
    expect(icon.firstChild).toBe(iconText);
    w.update({ State: 'warning' });
    expect(w.root.querySelector('.vs-value')?.getAttribute('data-state')).toBe('warning');
    w.update({ State: null });
    expect(w.root.querySelector('.vs-value')?.getAttribute('data-state')).toBeNull();
    w.widget.destroy();
  });
});

describe('echarts-chart theme colours', () => {
  it('takes tooltip, axis, split line, legend paging, dataZoom and series colours from the theme', async () => {
    const { resolveTheme } = await import('../src/core/theme-tokens.js');
    const stub = echartsStub();
    const { default: Chart } = chartModuleOver(stub.module) as { default: new () => Widget };
    const w = mount(Chart, { XField: 'timestamp' });
    (w.ctx as { theme: Record<string, string> }).theme = resolveTheme({
      '--vs-surface': '#12181f', '--vs-text': '#e6edf3', '--vs-text-muted': '#9aa7b4', '--vs-border': '#2c3742',
      '--or-app-color4': '#ff9800', '--vs-selected-background': '#263545', '--vs-chart-palette': '#111111, #222222, not a colour',
    });
    w.update({ Data: [{ timestamp: 1.7e12, a: 1, b: 2 }, { timestamp: 1.7e12 + 1000, a: 2, b: 3 }] });
    const option = stub.charts[0]!.options.at(-1)!.option as Record<string, any>;
    expect(option.color.slice(0, 3)).toEqual(['#ff9800', '#111111', '#222222']);
    expect(option.tooltip).toMatchObject({ backgroundColor: '#12181f', borderColor: '#2c3742', textStyle: { color: '#e6edf3' } });
    expect(option.xAxis.axisLabel.color).toBe('#e6edf3');
    expect(option.yAxis.splitLine.lineStyle.color).toBe('#2c3742');
    expect(option.legend).toMatchObject({ textStyle: { color: '#e6edf3' }, pageTextStyle: { color: '#e6edf3' } });
    const slider = option.dataZoom.find((z: { type: string }) => z.type === 'slider');
    expect(slider).toMatchObject({
      borderColor: '#2c3742', fillerColor: '#263545', textStyle: { color: '#9aa7b4' },
      handleStyle: { color: '#12181f', borderColor: '#2c3742' },
      dataBackground: { lineStyle: { color: '#2c3742' }, areaStyle: { color: '#2c3742' } },
    });
    w.widget.destroy();
  });

  it('keeps the earlier colours without a theme', () => {
    const stub = echartsStub();
    const { default: Chart } = chartModuleOver(stub.module) as { default: new () => Widget };
    const w = mount(Chart, { XField: 'timestamp' });
    w.update({ Data: [{ timestamp: 1.7e12, a: 1 }, { timestamp: 1.7e12 + 1000, a: 2 }] });
    const option = stub.charts[0]!.options.at(-1)!.option as Record<string, any>;
    expect(option.color).toEqual(['#4d9d2a', '#5470c6', '#fac858', '#ee6666', '#73c0de', '#9a60b4', '#fc8452', '#3ba272', '#ea7ccc']);
    expect(option.tooltip.textStyle.color).toBe('#4c4c4c');
    w.widget.destroy();
  });
});
