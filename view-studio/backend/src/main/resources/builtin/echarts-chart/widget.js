// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Can Otruş <canotrus@gmail.com>. Part of View Studio for OpenRemote, see LICENSE.
// Built-in widget "echarts-chart" (View Studio). Reference widget for libraries: it imports the ESM library
// "echarts" through the realm import map, so it can only be published once a library named echarts is uploaded.
//
// - Data: a DATATABLE (array of rows, or {columns, rows}). XField defaults to the first field, YFields (comma
//   separated) to every other field whose first value is a number. Pie charts use the first Y field.
// - X axis: "time" for ISO date strings and for numbers above 1e11 (epoch milliseconds), "value" for other numbers,
//   "category" otherwise. Cartesian charts get an inside and a slider zoom. The mouse wheel scrolls the page; the
//   chart zooms with Ctrl + wheel, by dragging inside it, with the slider or by pinching.
// - Wheel guard: echarts (5.5.0, verified in its source) enables one roam controller for all inside zooms of a grid
//   with every wheel behaviour on and cancels the wheel event inside the grid before it asks the dataZoom whether
//   its zoomOnMouseWheel / moveOnMouseWheel setting applies, so `zoomOnMouseWheel: 'ctrl'` alone still keeps the
//   page from scrolling. A capture listener on the chart element therefore stops a wheel event before echarts
//   sees it unless one inside dataZoom of the rendered option wants it (setting true, or the named modifier key is
//   pressed; the defaults of echarts: zoomOnMouseWheel true, moveOnMouseWheel false). The listener never calls
//   preventDefault, so a stopped wheel scrolls the page. Without an inside dataZoom (pie) it does nothing. An Option
//   that sets zoomOnMouseWheel true on an inside dataZoom therefore switches the guard off.
// - Option: JSON merged over the generated option (objects deep, arrays and other values replace).
// - A refresh of Data that keeps the chart's structure merges the new data, so the zoom stays where it is.
// - Streaming: when the new Data shares its rows with the rendered ones and only appends (and drops old rows at the
//   front), as the rolling `live` buffer of a live data source does, only the series data is handed to echarts
//   (setOption with the series data alone, no animation, notMerge false, lazyUpdate), computed for the new rows only,
//   at most once per animation frame. The same Data reference set again does nothing.
// - While the chart is not visible (scrolled out of view, or its host has no size) nothing is rendered; the latest
//   state is rendered once when it becomes visible again.
// - Events: PointClicked {seriesName, seriesIndex, dataIndex, name, value, row} (also written to SelectedPoint);
//   RangeChanged {start, end, startValue, endValue} (percent and axis values of the first zoom, at most every
//   150 ms). Services: Resize, ResetZoom, ExportPNG ({fileName?, download?}; returns a PNG data URL and downloads
//   it unless download is false).
//
// The block between the @view-studio:manifest markers is generated from manifest.json exactly as the Widget
// Studio writes it, so that a clone stays managed by the IDE. Edit manifest.json, then regenerate the block with
// node view-studio/backend/src/test/js/manifest_block.mjs --write (the unit tests and the smoke test check it).

import * as echarts from 'echarts';

// @view-studio:manifest:begin (generated from manifest.json; edit the Manifest tab)
export const manifest = {
  "name": "echarts-chart",
  "displayName": "ECharts Chart",
  "category": "Charts",
  "icon": "chart-line",
  "isContainer": false,
  "isFlexContainer": false,
  "defaultSize": {
    "width": 480,
    "height": 300
  },
  "properties": {
    "Data": {
      "baseType": "DATATABLE",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": []
    },
    "ChartType": {
      "baseType": "STRING",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": "line",
      "editor": "select",
      "options": [
        "line",
        "bar",
        "area",
        "scatter",
        "pie"
      ]
    },
    "XField": {
      "baseType": "STRING",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": "",
      "editor": "text"
    },
    "YFields": {
      "baseType": "STRING",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": "",
      "editor": "text"
    },
    "Title": {
      "baseType": "STRING",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": "",
      "localizable": true,
      "editor": "text"
    },
    "YMin": {
      "baseType": "NUMBER",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": null,
      "editor": "number"
    },
    "YMax": {
      "baseType": "NUMBER",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": null,
      "editor": "number"
    },
    "Option": {
      "baseType": "JSON",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": null,
      "editor": "code"
    },
    "SelectedPoint": {
      "baseType": "JSON",
      "isBindingTarget": false,
      "isBindingSource": true,
      "defaultValue": null
    }
  },
  "events": [
    "PointClicked",
    "RangeChanged"
  ],
  "services": [
    "Resize",
    "ResetZoom",
    "ExportPNG"
  ]
};
// @view-studio:manifest:end

const DEFAULTS = Object.fromEntries(
  Object.entries(manifest.properties).map(([name, def]) => [name, def.defaultValue === undefined ? null : def.defaultValue])
);

const TYPES = ['line', 'bar', 'area', 'scatter', 'pie'];
const PALETTE_REST = ['#5470c6', '#fac858', '#ee6666', '#73c0de', '#9a60b4', '#fc8452', '#3ba272', '#ea7ccc'];
// A colour of the --vs-chart-palette list: hex, or rgb()/hsl() with numbers, or a plain colour name (drawn on a canvas,
// never written into CSS).
const PALETTE_ENTRY = /^(#[0-9a-fA-F]{3,8}|(rgb|rgba|hsl|hsla)\([-+0-9.%\s,/deg]+\)|[a-zA-Z]{3,20})$/;

/** The series colours after the accent: the theme's list (--vs-chart-palette), else the ECharts defaults. */
function paletteOf(value) {
  const list = typeof value === 'string' ? value.split(',').map((x) => x.trim()).filter((x) => PALETTE_ENTRY.test(x)) : [];
  return list.length ? list.slice(0, 16) : PALETTE_REST;
}

/** Tooltip in the theme's surface, border and text (a dark theme gets a dark tooltip). */
function tooltipStyle(colors) {
  return { backgroundColor: colors.background, borderColor: colors.border, textStyle: { color: colors.text } };
}

/** Legend texts and the paging arrows of a scrolling legend. */
function legendStyle(colors) {
  return { textStyle: { color: colors.text }, pageTextStyle: { color: colors.text }, pageIconColor: colors.text, pageIconInactiveColor: colors.border };
}

/** The zoom slider: frame, data shadow and handles in the theme's colours. */
function sliderStyle(colors) {
  const out = {
    borderColor: colors.border,
    textStyle: { color: colors.muted },
    handleStyle: { color: colors.background, borderColor: colors.border },
    moveHandleStyle: { color: colors.border },
    dataBackground: { lineStyle: { color: colors.border }, areaStyle: { color: colors.border } },
    selectedDataBackground: { lineStyle: { color: colors.palette[0] }, areaStyle: { color: colors.palette[0] } }
  };
  if (colors.selected) out.fillerColor = colors.selected;
  return out;
}
const RANGE_DELAY_MS = 150;
const MAX_SERIES = 50;
const SCAN_ROWS = 50;
const EPOCH_MS_MIN = 1e11;
const ISO_DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}([T ][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:?[0-9]{2})?)?$/;
const TOKEN = /\[\[([^\[\]]{1,200})\]\]/g;
const FRAME_FALLBACK_MS = 16;

/** One callback before the next repaint (a short timeout where there is no requestAnimationFrame). */
function requestFrame(cb) {
  if (typeof requestAnimationFrame === 'function') return { raf: true, id: requestAnimationFrame(cb) };
  return { raf: false, id: setTimeout(cb, FRAME_FALLBACK_MS) };
}

function cancelFrame(handle) {
  if (!handle) return;
  if (handle.raf) {
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle.id);
  } else {
    clearTimeout(handle.id);
  }
}

/**
 * How `next` continues the rendered rows `prev`: rows dropped at the front and rows added at the end, when both
 * arrays share their rows (same objects) in order; null when `next` is not such a continuation.
 */
function appendGeometry(prev, next) {
  if (!Array.isArray(prev) || !Array.isArray(next) || prev.length === 0 || next.length === 0) return null;
  const last = prev[prev.length - 1];
  let k = -1;
  for (let i = next.length - 1; i >= 0; i--) {
    if (next[i] === last) {
      k = i;
      break;
    }
  }
  if (k < 0) return null;
  const dropped = prev.length - 1 - k;
  if (dropped < 0 || next[0] !== prev[dropped]) return null;
  return { dropped, added: next.length - 1 - k };
}

function sameList(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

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

function fieldList(value) {
  if (typeof value === 'string') return value.split(',').map((s) => s.trim()).filter((s) => s !== '');
  if (Array.isArray(value)) return value.filter((s) => typeof s === 'string' && s !== '');
  return [];
}

function firstValue(rows, field) {
  for (let i = 0; i < rows.length && i < SCAN_ROWS; i++) {
    const v = rows[i][field];
    if (v !== null && v !== undefined && v !== '') return v;
  }
  return undefined;
}

function axisTypeOf(rows, field) {
  const v = firstValue(rows, field);
  if (typeof v === 'number') return v > EPOCH_MS_MIN ? 'time' : 'value';
  if (typeof v === 'string' && ISO_DATE.test(v.trim()) && !Number.isNaN(Date.parse(v))) return 'time';
  return 'category';
}

function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function label(value) {
  if (value === null || value === undefined) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** One data point of series y: the value on a category axis, else [x, value]. */
function point(row, x, y, axisType) {
  const v = toNumber(row[y]);
  if (axisType === 'category') return v;
  return [axisType === 'time' ? (typeof row[x] === 'number' ? row[x] : label(row[x])) : toNumber(row[x]), v];
}

/**
 * The wheel settings of the enabled inside dataZooms of an option (echarts defaults filled in), or null when it has
 * none (then the widget leaves the wheel alone).
 */
function wheelSettings(option) {
  const dz = isRow(option) ? option.dataZoom : null;
  const list = (Array.isArray(dz) ? dz : isRow(dz) ? [dz] : []).filter((z) => isRow(z) && z.type === 'inside' && z.disabled !== true);
  if (!list.length) return null;
  const out = [];
  for (const z of list) {
    out.push(z.zoomOnMouseWheel === undefined ? true : z.zoomOnMouseWheel);
    out.push(z.moveOnMouseWheel === undefined ? false : z.moveOnMouseWheel);
  }
  return out;
}

/** True when a wheel event should reach echarts: a setting is true, or names a modifier key that is pressed. */
function wheelReachesChart(settings, event) {
  if (!settings) return true;
  return settings.some((s) => s === true || (typeof s === 'string' && !!event && event[`${s}Key`] === true));
}

/** Deep merge of plain objects; arrays and other values of the source replace. Prototype keys are ignored. */
function deepMerge(target, source) {
  if (!isRow(source)) return target;
  for (const key of Object.keys(source)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const v = source[key];
    target[key] = isRow(v) && isRow(target[key]) ? deepMerge({ ...target[key] }, v) : v;
  }
  return target;
}

export default class EChartsChartWidget {
  mount(container, ctx) {
    this._ctx = ctx;
    this._root = container;
    this._props = {};
    for (const name of Object.keys(DEFAULTS)) this._props[name] = readProp(ctx, name);
    this._key = null;
    this._rows = [];
    this._zoomTimer = null;
    this._frame = null;
    this._dirty = null;
    this._visible = true;
    this._sized = true;
    this._io = null;
    this._shape = null;
    const doc = container.ownerDocument || document;
    this._doc = doc;
    this._el = doc.createElement('div');
    this._el.className = 'vs-chart';
    this._el.setAttribute('part', 'chart');
    container.append(this._el);
    // Before echarts registers its own listeners on the inner elements (see the header: wheel guard).
    this._wheel = null;
    this._onWheel = (event) => {
      if (!wheelReachesChart(this._wheel, event)) event.stopPropagation();
    };
    for (const type of ['wheel', 'mousewheel']) this._el.addEventListener(type, this._onWheel, { capture: true });
    this._chart = echarts.init(this._el, null, { renderer: 'canvas' });
    this._chart.on('click', (params) => this._onPointClick(params));
    this._chart.on('datazoom', () => this._onZoom());
    if (ctx && typeof ctx.onResize === 'function') ctx.onResize((width, height) => this._onResize(width, height));
    const IO = globalThis.IntersectionObserver;
    const target = container.host;
    if (typeof IO === 'function' && target) {
      try {
        this._io = new IO((entries) => {
          const last = entries && entries.length ? entries[entries.length - 1] : null;
          this._visible = !last || last.isIntersecting !== false;
          if (this._isVisible() && this._dirty) this._flush();
        });
        this._io.observe(target);
      } catch (e) {
        this._io = null;
      }
    }
    this._render();
  }

  update(changedProps, allProps, ctx) {
    if (!this._chart) return;
    if (ctx) this._ctx = ctx;
    const previousData = this._props.Data;
    const names = mergeProps(this._props, changedProps, allProps, this._ctx).filter((n) => n !== 'SelectedPoint');
    if (!names.length) return;
    if (names.length === 1 && names[0] === 'Data') {
      // The same reference again: nothing changed.
      if (this._props.Data === previousData && this._dirty === null) return;
      if (this._dirty !== 'full' && appendGeometry(this._rows, this._props.Data)) {
        this._request('stream');
        return;
      }
    }
    this._request('full');
  }

  /**
   * The theme changed (docs/presentation.md, "How a theme is chosen"): a canvas does not inherit CSS, so the colours and the font are read
   * again and the chart is drawn again (the colours are part of the render key: a full render, no remount).
   */
  themeChanged() {
    if (this._chart) this._request('full');
  }

  /** The host switched its locale: the title arrives through update, the fixed texts and the numbers follow here. */
  localeChanged() {
    if (this._chart) this._request('full');
  }

  invoke(serviceName, args) {
    if (!this._chart || this._chart.isDisposed()) return undefined;
    switch (serviceName) {
      case 'Resize':
        this._resize();
        return undefined;
      case 'ResetZoom':
        this._chart.dispatchAction({ type: 'dataZoom', start: 0, end: 100 });
        return undefined;
      case 'ExportPNG':
        return this._exportPng(isRow(args) ? args : {});
      default:
        return undefined;
    }
  }

  destroy() {
    if (this._zoomTimer !== null && this._zoomTimer !== undefined) clearTimeout(this._zoomTimer);
    this._zoomTimer = null;
    cancelFrame(this._frame);
    this._frame = null;
    this._dirty = null;
    if (this._io) {
      try {
        this._io.disconnect();
      } catch (e) {
        // already disconnected
      }
      this._io = null;
    }
    if (this._chart) {
      if (!this._chart.isDisposed()) {
        this._chart.off('click');
        this._chart.off('datazoom');
        this._chart.dispose();
      }
    }
    if (this._el) {
      for (const type of ['wheel', 'mousewheel']) this._el.removeEventListener(type, this._onWheel, { capture: true });
      this._el.remove();
    }
    this._onWheel = this._wheel = null;
    this._chart = this._el = this._root = this._doc = this._ctx = this._props = this._rows = this._shape = null;
  }

  _resize() {
    if (this._chart && !this._chart.isDisposed()) this._chart.resize();
  }

  _isVisible() {
    return this._visible && this._sized;
  }

  _onResize(width, height) {
    // A host without size (display: none, collapsed) shows nothing: rendering waits until it has a size again.
    this._sized = !(typeof width === 'number' && typeof height === 'number' && (width <= 0 || height <= 0));
    if (!this._sized) return;
    this._resize();
    if (this._visible && this._dirty) this._flush();
  }

  /** A full render now (when visible), or a streaming render at the next animation frame. */
  _request(kind) {
    if (kind === 'full') {
      this._dirty = 'full';
      cancelFrame(this._frame);
      this._frame = null;
      if (this._isVisible()) this._flush();
      return;
    }
    if (this._dirty !== 'full') this._dirty = 'stream';
    if (!this._isVisible() || this._frame !== null) return;
    this._frame = requestFrame(() => {
      this._frame = null;
      if (this._isVisible()) this._flush();
    });
  }

  _flush() {
    const kind = this._dirty;
    this._dirty = null;
    cancelFrame(this._frame);
    this._frame = null;
    if (kind === 'full') this._render();
    else if (kind === 'stream') this._renderStream();
  }

  _render() {
    if (!this._chart || this._chart.isDisposed()) return;
    const { option, rows, key, shape } = this._build();
    this._rows = rows;
    this._shape = shape;
    this._wheel = wheelSettings(option);
    const replace = key !== this._key;
    this._key = key;
    this._chart.setOption(option, replace ? { notMerge: true } : { notMerge: false, lazyUpdate: true });
  }

  /** Appended rows: only the series data, computed for the new rows, merged into the chart without animation. */
  _renderStream() {
    if (!this._chart || this._chart.isDisposed()) return;
    const p = this._props;
    const rows = Array.isArray(p.Data) ? p.Data : null;
    const shape = this._shape;
    const g = rows && shape ? appendGeometry(this._rows, rows) : null;
    const added = g ? rows.slice(rows.length - g.added) : [];
    if (!g || !added.every(isRow)) {
      this._render();
      return;
    }
    const type = TYPES.includes(p.ChartType) ? p.ChartType : 'line';
    const fields = Object.keys(rows[0]);
    const x = typeof p.XField === 'string' && p.XField.trim() !== '' ? p.XField.trim() : fields[0] || '';
    let ys = fieldList(p.YFields);
    if (!ys.length) ys = fields.filter((f) => f !== x && typeof firstValue(rows, f) === 'number');
    ys = ys.slice(0, MAX_SERIES);
    const axisType = type === 'pie' ? null : axisTypeOf(rows, x);
    if (type === 'pie' || type !== shape.type || x !== shape.x || axisType !== shape.axisType || !sameList(ys, shape.ys)
      || (axisType === 'category' && !shape.xData)) {
      this._render();
      return;
    }
    shape.series = shape.series.map((data, i) => data.slice(g.dropped).concat(added.map((r) => point(r, x, ys[i], axisType))));
    const option = { animation: false, series: shape.series.map((data) => ({ data })) };
    if (axisType === 'category') {
      shape.xData = shape.xData.slice(g.dropped).concat(added.map((r) => label(r[x])));
      option.xAxis = { data: shape.xData };
    }
    this._rows = rows;
    this._chart.setOption(option, { notMerge: false, lazyUpdate: true, silent: true });
  }

  _build() {
    const p = this._props;
    const ctx = this._ctx;
    const { rows, columns } = normalizeData(p.Data);
    const type = TYPES.includes(p.ChartType) ? p.ChartType : 'line';
    const fields = columns && columns.length ? columns : rows.length ? Object.keys(rows[0]) : [];
    const x = typeof p.XField === 'string' && p.XField.trim() !== '' ? p.XField.trim() : fields[0] || '';
    let ys = fieldList(p.YFields);
    if (!ys.length) ys = fields.filter((f) => f !== x && typeof firstValue(rows, f) === 'number');
    ys = ys.slice(0, MAX_SERIES);
    const title = localize(ctx, p.Title);
    const colors = this._colors();
    const empty = rows.length === 0 || ys.length === 0;
    const yMin = toNumber(p.YMin);
    const yMax = toNumber(p.YMax);
    const option = {
      color: colors.palette,
      aria: { enabled: true },
      animation: rows.length <= 2000,
      textStyle: colors.font ? { color: colors.text, fontFamily: colors.font } : { color: colors.text },
      title: { show: title !== '', text: title, left: 'center', textStyle: { color: colors.text, fontSize: 14 } }
    };
    let axisType = null;
    if (type === 'pie') {
      const y = ys[0];
      option.tooltip = { trigger: 'item', ...tooltipStyle(colors) };
      option.legend = { show: rows.length > 0 && rows.length <= 20, type: 'scroll', bottom: 0, ...legendStyle(colors) };
      option.series = [{
        type: 'pie',
        name: y || '',
        radius: ['0%', '65%'],
        center: ['50%', title !== '' ? '55%' : '50%'],
        data: rows.map((r) => ({ name: label(r[x]), value: y ? toNumber(r[y]) : null }))
      }];
    } else {
      axisType = axisTypeOf(rows, x);
      const legend = ys.length > 1;
      option.tooltip = { trigger: type === 'scatter' ? 'item' : 'axis', ...tooltipStyle(colors) };
      option.legend = { show: legend, type: 'scroll', top: title !== '' ? 24 : 0, ...legendStyle(colors) };
      option.grid = { left: 16, right: 24, top: (title !== '' ? 32 : 8) + (legend ? 28 : 0) + 8, bottom: 40, containLabel: true };
      option.xAxis = {
        type: axisType,
        axisLabel: { color: colors.text },
        axisLine: { lineStyle: { color: colors.border } }
      };
      if (axisType === 'category') option.xAxis.data = rows.map((r) => label(r[x]));
      option.yAxis = {
        type: 'value',
        axisLabel: { color: colors.text },
        splitLine: { lineStyle: { color: colors.border } }
      };
      if (yMin !== null) option.yAxis.min = yMin;
      if (yMax !== null) option.yAxis.max = yMax;
      // A plain mouse wheel scrolls the page, never the chart: the inside zoom takes the wheel only with Ctrl and
      // never pans with it (enforced by the wheel guard in mount). Dragging inside the chart, the slider and pinch
      // still zoom and pan. Option can override.
      option.dataZoom = [
        { type: 'inside', xAxisIndex: 0, zoomOnMouseWheel: 'ctrl', moveOnMouseWheel: false },
        { type: 'slider', xAxisIndex: 0, height: 16, bottom: 8, ...sliderStyle(colors) }
      ];
      option.series = ys.map((y) => {
        const s = {
          type: type === 'area' ? 'line' : type,
          name: y,
          data: rows.map((r) => point(r, x, y, axisType))
        };
        if (type === 'area') s.areaStyle = { opacity: 0.25 };
        if (type === 'line' || type === 'area') {
          s.showSymbol = rows.length <= 200;
          s.sampling = 'lttb';
        }
        if (type === 'scatter') s.large = rows.length > 2000;
        return s;
      });
    }
    if (empty) {
      option.graphic = [{
        type: 'text',
        left: 'center',
        top: 'middle',
        silent: true,
        style: { text: text(ctx, 'vs.chart.empty', 'No data'), fill: colors.text, fontSize: 14 }
      }];
    }
    const user = parseJson(p.Option);
    if (isRow(user)) deepMerge(option, user);
    const key = JSON.stringify({ type, x, ys, axisType, title, yMin, yMax, user: isRow(user) ? user : null, empty, colors });
    // What a streaming update needs to continue from this render (series data arrays shared with the option).
    const shape = type === 'pie' || isRow(user) && Array.isArray(user.series) ? null : {
      type, x, ys, axisType,
      series: option.series.map((s) => s.data),
      xData: axisType === 'category' && isRow(option.xAxis) && Array.isArray(option.xAxis.data) ? option.xAxis.data : null
    };
    return { option, rows, key, shape };
  }

  /**
   * Theme colours and font (docs/presentation.md, "How a theme is chosen"): for each role the catalogue token, then the Manager colour, from
   * the CSS custom properties that reach the host element; else from ctx.theme (the resolved map: a catalogue token
   * counts there only when the theme changed it from its default); else the defaults.
   */
  _colors() {
    const host = this._root && this._root.host;
    let style = null;
    try {
      style = host && typeof globalThis.getComputedStyle === 'function' ? globalThis.getComputedStyle(host) : null;
    } catch (e) {
      style = null;
    }
    const theme = this._ctx && this._ctx.theme && typeof this._ctx.theme === 'object' ? this._ctx.theme : null;
    const css = (name) => (style && typeof style.getPropertyValue === 'function' ? String(style.getPropertyValue(name) || '').trim() : '');
    const fromTheme = (name) => (theme && typeof theme[name] === 'string' ? theme[name].trim() : '');
    const read = (token, manager, fallback) => {
      const v = css(token) || css(manager);
      if (v) return v;
      const t = fromTheme(token);
      if (t && t.toLowerCase() !== fallback) return t;
      return fromTheme(manager) || fallback;
    };
    let font = css('--vs-font-family') || fromTheme('--vs-font-family');
    if (!font || font === 'inherit') font = style && typeof style.fontFamily === 'string' && style.fontFamily ? style.fontFamily : '';
    const text = read('--vs-text', '--or-app-color3', '#4c4c4c');
    const border = read('--vs-border', '--or-app-color5', '#cccccc');
    const own = (token, fallback) => {
      const v = css(token);
      if (v) return v;
      const t = fromTheme(token);
      return t && t.toLowerCase() !== fallback.toLowerCase() ? t : '';
    };
    return {
      palette: [read('--vs-accent', '--or-app-color4', '#4d9d2a'), ...paletteOf(own('--vs-chart-palette', PALETTE_REST.join(', ')))],
      text,
      // Secondary texts and the zoom slider: the theme's own values, else derived from text and border.
      muted: own('--vs-text-muted', '#6b6b6b') || text,
      selected: own('--vs-selected-background', 'rgba(77, 157, 42, 0.16)') || '',
      border,
      background: read('--vs-surface', '--or-app-color1', '#ffffff'),
      font
    };
  }

  _onPointClick(params) {
    if (!this._chart || !params) return;
    const index = typeof params.dataIndex === 'number' ? params.dataIndex : -1;
    const row = index >= 0 && this._rows && index < this._rows.length ? this._rows[index] : null;
    const point = {
      seriesName: params.seriesName === undefined ? null : params.seriesName,
      seriesIndex: typeof params.seriesIndex === 'number' ? params.seriesIndex : -1,
      dataIndex: index,
      name: params.name === undefined ? null : params.name,
      value: params.value === undefined ? null : params.value,
      row
    };
    this._props.SelectedPoint = point;
    const ctx = this._ctx;
    if (ctx && typeof ctx.setProp === 'function') ctx.setProp('SelectedPoint', point);
    if (ctx && typeof ctx.emit === 'function') ctx.emit('PointClicked', point);
  }

  _onZoom() {
    if (this._zoomTimer !== null) return;
    this._zoomTimer = setTimeout(() => {
      this._zoomTimer = null;
      if (!this._chart || this._chart.isDisposed()) return;
      const zooms = this._chart.getOption().dataZoom;
      const z = Array.isArray(zooms) && zooms.length ? zooms[0] : {};
      const pick = (v) => (v === undefined ? null : v);
      const ctx = this._ctx;
      if (ctx && typeof ctx.emit === 'function') {
        ctx.emit('RangeChanged', { start: pick(z.start), end: pick(z.end), startValue: pick(z.startValue), endValue: pick(z.endValue) });
      }
    }, RANGE_DELAY_MS);
  }

  _exportPng(args) {
    const url = this._chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: this._colors().background });
    if (args.download !== false && this._root && this._doc) {
      const name = String(args.fileName || 'chart').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100) || 'chart';
      const a = this._doc.createElement('a');
      a.href = url;
      a.download = name.endsWith('.png') ? name : `${name}.png`;
      a.hidden = true;
      this._root.append(a);
      a.click();
      a.remove();
    }
    return url;
  }
}
