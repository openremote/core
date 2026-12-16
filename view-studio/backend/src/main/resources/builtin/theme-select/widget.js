// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Can Otruş <canotrus@gmail.com>. Part of View Studio for OpenRemote, see LICENSE.
// Built-in widget "theme-select" (View Studio). A labelled <select> of the realm's themes (docs/widgets.md, "Built-in widgets"):
// the entry "Default" (no choice of the user: the view's theme or the realm default) and the themes from
// ctx.theming.themes() by display name. Choosing one applies it to the whole host and stores it
// (ctx.theming.setTheme), then the source property Theme (the theme shown, "" for none) is written and
// Changed {theme} is emitted (null for "Default"). Themes (a JSON array of theme names) restricts and orders the
// list. Without ctx.theming the select is disabled and a short note says why. A native <select>: keyboard and
// assistive technology work as for any form field; the label is associated with it, an empty Label shows "Theme".
//
// The block between the @view-studio:manifest markers is generated from manifest.json exactly as the Widget
// Studio writes it, so that a clone stays managed by the IDE. Edit manifest.json, then regenerate the block with
// node view-studio/backend/src/test/js/manifest_block.mjs --write (the unit tests and the smoke test check it).

// @view-studio:manifest:begin (generated from manifest.json; edit the Manifest tab)
export const manifest = {
  "name": "theme-select",
  "displayName": "Theme Select",
  "category": "Inputs",
  "icon": "palette",
  "isContainer": false,
  "isFlexContainer": false,
  "defaultSize": {
    "width": 200,
    "height": 64
  },
  "properties": {
    "Label": {
      "baseType": "STRING",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": "",
      "localizable": true,
      "editor": "text"
    },
    "Themes": {
      "baseType": "JSON",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": null,
      "editor": "code",
      "references": "theme"
    },
    "Theme": {
      "baseType": "STRING",
      "isBindingTarget": false,
      "isBindingSource": true,
      "defaultValue": ""
    }
  },
  "events": [
    "Changed"
  ],
  "services": []
};
// @view-studio:manifest:end

const DEFAULTS = Object.fromEntries(
  Object.entries(manifest.properties).map(([name, def]) => [name, def.defaultValue === undefined ? null : def.defaultValue])
);

let instances = 0;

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

/** A JSON array of non-empty strings (given as an array or as JSON text); null when there is none. */
function stringList(value) {
  let v = value;
  if (typeof v === 'string') {
    if (v.trim() === '') return null;
    try {
      v = JSON.parse(v);
    } catch (e) {
      return null;
    }
  }
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const x of v) if (typeof x === 'string' && x.trim() !== '' && !out.includes(x.trim())) out.push(x.trim());
  return out.length ? out : null;
}

export default class ThemeSelectWidget {
  mount(container, ctx) {
    this._ctx = ctx;
    this._props = {};
    for (const name of Object.keys(DEFAULTS)) this._props[name] = readProp(ctx, name);
    this._abort = new AbortController();
    this._themes = [];
    this._busy = false;
    this._written = null;
    this._loads = 0;
    this._listed = false;
    const doc = container.ownerDocument || document;
    this._doc = doc;
    const id = `vs-theme-select-${++instances}`;
    this._box = doc.createElement('div');
    this._box.className = 'vs-field';
    this._box.setAttribute('part', 'field');
    this._label = doc.createElement('label');
    this._label.className = 'vs-field__label';
    this._label.htmlFor = id;
    this._select = doc.createElement('select');
    this._select.id = id;
    this._select.className = 'vs-field__select';
    this._select.setAttribute('part', 'select');
    this._note = doc.createElement('div');
    this._note.className = 'vs-field__note';
    this._note.id = `${id}-note`;
    this._note.hidden = true;
    this._box.append(this._label, this._select, this._note);
    container.append(this._box);
    this._select.addEventListener('change', () => this._choose(), { signal: this._abort.signal });
    this._render();
  }

  update(changedProps, allProps, ctx) {
    if (!this._select) return;
    if (ctx) this._ctx = ctx;
    const names = mergeProps(this._props, changedProps, allProps, this._ctx);
    if (names.some((n) => n === 'Label' || n === 'Themes')) this._render();
  }

  /** The theme changed (from here or elsewhere): the selection and the Theme property follow. */
  themeChanged() {
    if (this._select) this._render();
  }

  /** The host switched its locale: the label and the "Default" entry follow. */
  localeChanged() {
    if (this._select) this._render();
  }

  invoke(serviceName) {
    // No services.
    return undefined;
  }

  destroy() {
    if (this._abort) this._abort.abort();
    if (this._box) this._box.remove();
    this._abort = this._box = this._label = this._select = this._note = null;
    this._doc = this._ctx = this._props = this._themes = null;
  }

  _theming() {
    const theming = this._ctx && this._ctx.theming;
    return theming && typeof theming.setTheme === 'function' && typeof theming.themes === 'function' ? theming : null;
  }

  /** Reads the realm's themes (once per mount, when ctx.theming is there); a failure leaves only "Default". */
  async _load() {
    const theming = this._theming();
    if (!theming) return;
    this._listed = true;
    const seq = ++this._loads;
    let list = [];
    try {
      list = await theming.themes();
    } catch (e) {
      list = [];
    }
    if (!this._select || seq !== this._loads) return;
    this._themes = Array.isArray(list)
      ? list.filter((t) => t && typeof t.name === 'string' && t.name !== '')
        .map((t) => ({ name: t.name, displayName: typeof t.displayName === 'string' && t.displayName !== '' ? t.displayName : t.name }))
      : [];
    this._render();
  }

  _offered() {
    const only = stringList(this._props.Themes);
    if (!only) return this._themes;
    return only.map((name) => this._themes.find((t) => t.name === name)).filter(Boolean);
  }

  _render() {
    const ctx = this._ctx;
    const theming = this._theming();
    if (theming && !this._listed) this._load();
    const label = typeof this._props.Label === 'string' ? this._props.Label.trim() : '';
    this._label.textContent = label !== '' ? label : text(ctx, 'vs.themeSelect.label', 'Theme');
    const offered = this._offered();
    const name = theming && typeof theming.name === 'string' ? theming.name : '';
    const current = offered.some((t) => t.name === name) ? name : '';
    const first = this._doc.createElement('option');
    first.value = '';
    first.textContent = text(ctx, 'vs.themeSelect.default', 'Default');
    const options = [first, ...offered.map((t) => {
      const o = this._doc.createElement('option');
      o.value = t.name;
      o.textContent = t.displayName;
      return o;
    })];
    for (const o of options) if (o.value === current) o.selected = true;
    this._select.replaceChildren(...options);
    this._select.value = current;
    // Not disabled while a switch runs (aria-busy): a disabled select would lose the keyboard focus.
    this._select.disabled = !theming;
    const note = !theming ? text(ctx, 'vs.themeSelect.unavailable', 'The theme can be chosen when the view runs.') : '';
    this._note.textContent = note;
    this._note.hidden = note === '';
    if (note) this._select.setAttribute('aria-describedby', this._note.id);
    else this._select.removeAttribute('aria-describedby');
    this._output(name);
  }

  /** The source property Theme (written only when it changes). */
  _output(name) {
    if (this._written === name) return;
    this._written = name;
    if (this._ctx && typeof this._ctx.setProp === 'function') this._ctx.setProp('Theme', name);
  }

  async _choose() {
    const theming = this._theming();
    const value = this._select.value;
    if (!theming || this._busy) return;
    this._busy = true;
    this._select.setAttribute('aria-busy', 'true');
    try {
      await theming.setTheme(value === '' ? null : value);
    } catch (e) {
      // The host keeps its theme; the selection below shows it again.
    }
    if (!this._select) return;
    this._busy = false;
    this._select.removeAttribute('aria-busy');
    this._render();
    if (this._ctx && typeof this._ctx.emit === 'function') this._ctx.emit('Changed', { theme: value === '' ? null : value });
  }
}
