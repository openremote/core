// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Can Otruş <canotrus@gmail.com>. Part of View Studio for OpenRemote, see LICENSE.
// Built-in widget "text-input" (View Studio). An <input> with a <label>. The value is committed on blur, on
// change and on Enter: a commit that changes the value writes the property Text and emits Changed {value}; Enter
// additionally emits EnterPressed {value}. Escape restores the last committed value. While the user is editing
// (focus and an uncommitted change), a new Text from a binding does not overwrite the edit; the edit wins at commit.
//
// The block between the @view-studio:manifest markers is generated from manifest.json exactly as the Widget
// Studio writes it, so that a clone stays managed by the IDE. Edit manifest.json, then regenerate the block with
// node view-studio/backend/src/test/js/manifest_block.mjs --write (the unit tests and the smoke test check it).

// @view-studio:manifest:begin (generated from manifest.json; edit the Manifest tab)
export const manifest = {
  "name": "text-input",
  "displayName": "Text Input",
  "category": "Inputs",
  "icon": "form-textbox",
  "isContainer": false,
  "isFlexContainer": false,
  "defaultSize": {
    "width": 240,
    "height": 64
  },
  "properties": {
    "Label": {
      "baseType": "STRING",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": "Text",
      "localizable": true,
      "editor": "text"
    },
    "Text": {
      "baseType": "STRING",
      "isBindingTarget": true,
      "isBindingSource": true,
      "defaultValue": "",
      "editor": "text"
    },
    "Placeholder": {
      "baseType": "STRING",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": "",
      "localizable": true,
      "editor": "text"
    },
    "InputType": {
      "baseType": "STRING",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": "text",
      "editor": "select",
      "options": [
        "text",
        "number"
      ]
    },
    "Disabled": {
      "baseType": "BOOLEAN",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": false,
      "editor": "toggle"
    }
  },
  "events": [
    "Changed",
    "EnterPressed"
  ],
  "services": [
    "Clear"
  ]
};
// @view-studio:manifest:end

const DEFAULTS = Object.fromEntries(
  Object.entries(manifest.properties).map(([name, def]) => [name, def.defaultValue === undefined ? null : def.defaultValue])
);

const TOKEN = /\[\[([^\[\]]{1,200})\]\]/g;

let instances = 0;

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
  const names = [];
  for (const name of changedNames(changed)) {
    if (!(name in DEFAULTS)) continue;
    const v = source && name in source ? source[name] : readProp(ctx, name);
    props[name] = v === undefined ? DEFAULTS[name] : v;
    names.push(name);
  }
  return names;
}

function asText(value) {
  return value === null || value === undefined ? '' : String(value);
}

export default class TextInputWidget {
  mount(container, ctx) {
    this._ctx = ctx;
    this._root = container;
    this._props = {};
    for (const name of Object.keys(DEFAULTS)) this._props[name] = readProp(ctx, name);
    this._abort = new AbortController();
    const doc = container.ownerDocument || document;
    const id = `vs-text-input-${++instances}`;
    this._box = doc.createElement('div');
    this._box.className = 'vs-field';
    this._box.setAttribute('part', 'field');
    this._label = doc.createElement('label');
    this._label.className = 'vs-field__label';
    this._label.htmlFor = id;
    this._input = doc.createElement('input');
    this._input.id = id;
    this._input.className = 'vs-field__input';
    this._input.setAttribute('part', 'input');
    this._input.setAttribute('autocomplete', 'off');
    this._box.append(this._label, this._input);
    container.append(this._box);

    const options = { signal: this._abort.signal };
    this._input.addEventListener('keydown', (e) => this._keydown(e), options);
    this._input.addEventListener('change', () => this._commit(), options);
    this._input.addEventListener('blur', () => this._commit(), options);

    this._committed = asText(this._props.Text);
    this._input.value = this._committed;
    this._render(Object.keys(DEFAULTS));
  }

  update(changedProps, allProps, ctx) {
    if (!this._input) return;
    if (ctx) this._ctx = ctx;
    this._render(mergeProps(this._props, changedProps, allProps, this._ctx));
  }

  invoke(serviceName) {
    if (!this._input) return undefined;
    if (serviceName === 'Clear') {
      this._input.value = '';
      this._commit();
    }
    return undefined;
  }

  destroy() {
    if (this._abort) this._abort.abort();
    if (this._box) this._box.remove();
    this._abort = this._box = this._label = this._input = null;
    this._root = this._ctx = this._props = null;
  }

  _editing() {
    const active = this._root && this._root.activeElement;
    return active === this._input && this._input.value !== this._committed;
  }

  _keydown(e) {
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      this._commit();
      this._emit('EnterPressed', { value: this._input.value });
    } else if (e.key === 'Escape' && this._input.value !== this._committed) {
      this._input.value = this._committed;
    }
  }

  /** Commits the input value: when it differs from the last committed value, writes Text and emits Changed. */
  _commit() {
    if (!this._input) return false;
    const value = this._input.value;
    if (value === this._committed) return false;
    this._committed = value;
    this._props.Text = value;
    if (this._ctx && typeof this._ctx.setProp === 'function') this._ctx.setProp('Text', value);
    this._emit('Changed', { value });
    return true;
  }

  _emit(event, payload) {
    if (this._ctx && typeof this._ctx.emit === 'function') this._ctx.emit(event, payload);
  }

  _render(names) {
    const p = this._props;
    const ctx = this._ctx;
    const label = localize(ctx, p.Label);
    const placeholder = localize(ctx, p.Placeholder);
    // The input always keeps a label; without a visible Label the text is only available to assistive technology.
    this._label.textContent = label.trim() !== '' ? label : placeholder.trim() !== '' ? placeholder : manifest.displayName;
    this._label.classList.toggle('vs-visually-hidden', label.trim() === '');
    this._input.placeholder = placeholder;
    this._input.type = p.InputType === 'number' ? 'number' : 'text';
    this._input.disabled = p.Disabled === true;
    if (names.includes('Text')) {
      const text = asText(p.Text);
      if (this._editing()) {
        // The user's uncommitted edit wins; it is compared with the new value at the next commit.
        this._committed = text;
      } else if (text !== this._input.value || text !== this._committed) {
        this._input.value = text;
        this._committed = text;
      }
    }
  }
}
