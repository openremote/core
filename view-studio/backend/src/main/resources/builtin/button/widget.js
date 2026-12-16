// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Can Otruş <canotrus@gmail.com>. Part of View Studio for OpenRemote, see LICENSE.
// Built-in widget "button" (View Studio). A real <button> element; a click (mouse, Enter or Space) emits the
// event Clicked unless the button is disabled.
//
// The block between the @view-studio:manifest markers is generated from manifest.json exactly as the Widget
// Studio writes it, so that a clone stays managed by the IDE. Edit manifest.json, then regenerate the block with
// node view-studio/backend/src/test/js/manifest_block.mjs --write (the unit tests and the smoke test check it).

// @view-studio:manifest:begin (generated from manifest.json; edit the Manifest tab)
export const manifest = {
  "name": "button",
  "displayName": "Button",
  "category": "Inputs",
  "icon": "gesture-tap-button",
  "isContainer": false,
  "isFlexContainer": false,
  "defaultSize": {
    "width": 120,
    "height": 40
  },
  "properties": {
    "Label": {
      "baseType": "STRING",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": "Button",
      "localizable": true,
      "editor": "text"
    },
    "Disabled": {
      "baseType": "BOOLEAN",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": false,
      "editor": "toggle"
    },
    "Variant": {
      "baseType": "STRING",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": "primary",
      "editor": "select",
      "options": [
        "primary",
        "outlined",
        "text"
      ]
    }
  },
  "events": [
    "Clicked"
  ],
  "services": []
};
// @view-studio:manifest:end

const DEFAULTS = Object.fromEntries(
  Object.entries(manifest.properties).map(([name, def]) => [name, def.defaultValue === undefined ? null : def.defaultValue])
);

const VARIANTS = ['primary', 'outlined', 'text'];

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

export default class ButtonWidget {
  mount(container, ctx) {
    this._ctx = ctx;
    this._props = {};
    for (const name of Object.keys(DEFAULTS)) this._props[name] = readProp(ctx, name);
    this._abort = new AbortController();
    const doc = container.ownerDocument || document;
    this._button = doc.createElement('button');
    this._button.type = 'button';
    this._button.className = 'vs-button';
    this._button.setAttribute('part', 'button');
    this._label = doc.createElement('span');
    this._label.className = 'vs-button__label';
    this._button.append(this._label);
    this._button.addEventListener('click', () => this._click(), { signal: this._abort.signal });
    container.append(this._button);
    this._render();
  }

  update(changedProps, allProps, ctx) {
    if (!this._button) return;
    if (ctx) this._ctx = ctx;
    mergeProps(this._props, changedProps, allProps, this._ctx);
    this._render();
  }

  invoke(serviceName) {
    // No services.
    return undefined;
  }

  destroy() {
    if (this._abort) this._abort.abort();
    if (this._button) this._button.remove();
    this._abort = this._button = this._label = this._ctx = this._props = null;
  }

  _click() {
    if (!this._button || this._button.disabled || this._props.Disabled === true) return;
    if (this._ctx && typeof this._ctx.emit === 'function') this._ctx.emit('Clicked', {});
  }

  _render() {
    const p = this._props;
    const label = localize(this._ctx, p.Label);
    this._label.textContent = label;
    // A button without a visible label still needs an accessible name.
    if (label.trim() === '') this._button.setAttribute('aria-label', manifest.displayName);
    else this._button.removeAttribute('aria-label');
    this._button.disabled = p.Disabled === true;
    this._button.setAttribute('data-variant', VARIANTS.includes(p.Variant) ? p.Variant : 'primary');
  }
}
