// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Can Otruş <canotrus@gmail.com>. Part of View Studio for OpenRemote, see LICENSE.
// Built-in widget "grid-container" (View Studio). A CSS grid whose children are placed by the host as light DOM
// children of the widget's host element; they are projected through the single <slot>. The placement of one child
// (its GridColumn / GridRow values, for example "1 / span 2") is applied by the host to the child's own host element
// (style grid-column / grid-row); this widget only defines the tracks.
//
// The block between the @view-studio:manifest markers is generated from manifest.json exactly as the Widget
// Studio writes it, so that a clone stays managed by the IDE. Edit manifest.json, then regenerate the block with
// node view-studio/backend/src/test/js/manifest_block.mjs --write (the unit tests and the smoke test check it).

// @view-studio:manifest:begin (generated from manifest.json; edit the Manifest tab)
export const manifest = {
  "name": "grid-container",
  "displayName": "Grid Container",
  "category": "Layout",
  "icon": "view-grid",
  "isContainer": true,
  "isFlexContainer": false,
  "defaultSize": {
    "width": 480,
    "height": 320
  },
  "properties": {
    "Columns": {
      "baseType": "STRING",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": "2",
      "editor": "text"
    },
    "Rows": {
      "baseType": "STRING",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": "",
      "editor": "text"
    },
    "Gap": {
      "baseType": "NUMBER",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": 8,
      "editor": "number"
    },
    "Padding": {
      "baseType": "NUMBER",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": 8,
      "editor": "number"
    }
  },
  "events": [],
  "services": []
};
// @view-studio:manifest:end

const DEFAULTS = Object.fromEntries(
  Object.entries(manifest.properties).map(([name, def]) => [name, def.defaultValue === undefined ? null : def.defaultValue])
);

const MAX_TRACKS = 48;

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

/** Merges changed values into props; values come from allProps, else from the changed object, else ctx.getProp. */
function mergeProps(props, changed, allProps, ctx) {
  const source = allProps && typeof allProps === 'object' ? allProps
    : changed && typeof changed === 'object' && !Array.isArray(changed) && !(changed instanceof Set) ? changed : null;
  for (const name of changedNames(changed)) {
    if (!(name in DEFAULTS)) continue;
    const v = source && name in source ? source[name] : readProp(ctx, name);
    props[name] = v === undefined ? DEFAULTS[name] : v;
  }
}

/** A non-negative length in px from a number or a numeric string; the fallback otherwise. Capped at 1000 px. */
function px(value, fallback) {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return `${Number.isFinite(n) && n >= 0 ? Math.min(n, 1000) : fallback}px`;
}

/**
 * A grid track list: a count (number or digits) becomes equal columns, any other text is used as a CSS track
 * definition (for example "200px 1fr"; an invalid definition is ignored by the browser), empty means automatic.
 */
function tracks(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 1 ? `repeat(${Math.min(Math.floor(value), MAX_TRACKS)}, minmax(0, 1fr))` : '';
  }
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (/^[0-9]+$/.test(text)) return tracks(Number(text));
  return text.length <= 500 ? text : '';
}

export default class GridContainerWidget {
  mount(container, ctx) {
    this._ctx = ctx;
    this._props = {};
    for (const name of Object.keys(DEFAULTS)) this._props[name] = readProp(ctx, name);
    const doc = container.ownerDocument || document;
    this._box = doc.createElement('div');
    this._box.className = 'vs-grid';
    this._box.setAttribute('part', 'box');
    this._box.append(doc.createElement('slot'));
    container.append(this._box);
    this._apply();
  }

  update(changedProps, allProps, ctx) {
    if (!this._box) return;
    if (ctx) this._ctx = ctx;
    mergeProps(this._props, changedProps, allProps, this._ctx);
    this._apply();
  }

  invoke(serviceName) {
    // No services.
    return undefined;
  }

  destroy() {
    if (this._box) this._box.remove();
    this._box = null;
    this._ctx = null;
    this._props = null;
  }

  _apply() {
    const p = this._props;
    const s = this._box.style;
    const columns = tracks(p.Columns);
    const rows = tracks(p.Rows);
    if (columns) s.setProperty('grid-template-columns', columns);
    else s.removeProperty('grid-template-columns');
    if (rows) s.setProperty('grid-template-rows', rows);
    else s.removeProperty('grid-template-rows');
    s.setProperty('gap', px(p.Gap, 8));
    s.setProperty('padding', px(p.Padding, 8));
  }
}
