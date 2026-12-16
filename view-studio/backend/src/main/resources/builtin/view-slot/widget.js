// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Can Otruş <canotrus@gmail.com>. Part of View Studio for OpenRemote, see LICENSE.
// Built-in widget "view-slot" (View Studio, docs/navigation.md, "`view-slot`"). The place in a layout where the view host mounts
// the page: at run time a box with one <slot> (the host puts the page element into this widget's light DOM, the
// page scrolls inside it); in the builder and the preview a labelled placeholder ("Page content").
// DefaultView names the page a layout shows when it is opened directly; it is read by the host, not here.
//
// The block between the @view-studio:manifest markers is generated from manifest.json exactly as the Widget
// Studio writes it, so that a clone stays managed by the IDE. Edit manifest.json, then regenerate the block with
// node view-studio/backend/src/test/js/manifest_block.mjs --write (the unit tests and the smoke test check it).

// @view-studio:manifest:begin (generated from manifest.json; edit the Manifest tab)
export const manifest = {
  "name": "view-slot",
  "displayName": "View Slot",
  "category": "Layout",
  "icon": "application-outline",
  "isContainer": false,
  "isFlexContainer": false,
  "defaultSize": {
    "width": 480,
    "height": 320
  },
  "properties": {
    "DefaultView": {
      "baseType": "STRING",
      "isBindingTarget": false,
      "isBindingSource": false,
      "defaultValue": "",
      "editor": "text",
      "references": "view"
    },
    "Padding": {
      "baseType": "NUMBER",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": 0,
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

function text(ctx, key, fallback) {
  try {
    const out = ctx && typeof ctx.t === 'function' ? ctx.t(key, fallback) : fallback;
    return out === null || out === undefined ? fallback : String(out);
  } catch (e) {
    return fallback;
  }
}

export default class ViewSlotWidget {
  mount(container, ctx) {
    this._ctx = ctx;
    this._props = {};
    for (const name of Object.keys(DEFAULTS)) this._props[name] = readProp(ctx, name);
    const doc = container.ownerDocument || document;
    this._box = doc.createElement('div');
    this._box.className = 'vs-slot';
    this._box.setAttribute('part', 'slot');
    if (ctx && ctx.mode === 'runtime') {
      this._box.append(doc.createElement('slot'));
    } else {
      // Builder and preview: no page runs here; say what will.
      this._placeholder = doc.createElement('div');
      this._placeholder.className = 'vs-slot__placeholder';
      const title = doc.createElement('span');
      title.className = 'vs-slot__title';
      title.textContent = text(ctx, 'vs.viewSlot.title', 'Page content');
      this._hint = doc.createElement('span');
      this._hint.className = 'vs-slot__hint';
      this._placeholder.append(title, this._hint);
      this._box.append(this._placeholder);
    }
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
    this._box = this._placeholder = this._hint = this._ctx = this._props = null;
  }

  _apply() {
    const p = this._props;
    this._box.style.setProperty('inset', px(p.Padding, 0));
    if (this._hint) {
      const view = typeof p.DefaultView === 'string' ? p.DefaultView.trim() : '';
      this._hint.textContent = view
        ? text(this._ctx, 'vs.viewSlot.default', 'The page that is opened runs here (default: {view})').replace('{view}', view)
        : text(this._ctx, 'vs.viewSlot.hint', 'The page that is opened runs here');
    }
  }
}
