// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Can Otruş <canotrus@gmail.com>. Part of View Studio for OpenRemote, see LICENSE.
// Built-in widget "locale-select" (View Studio). A labelled <select> of the realm's languages (docs/widgets.md, "Built-in widgets"):
// the list comes from ctx.i18n.locales(), each language is named in its own language (Intl.DisplayNames) and
// "default" is shown as "Default". Choosing one switches the whole host (ctx.i18n.setLocale stores the choice), then
// the source property Locale is written and Changed {locale} is emitted. Locales (a JSON array of locale ids)
// restricts and orders the list. Without ctx.i18n (a host that does not offer it) the select is disabled and a
// short note says why. A native <select>: keyboard and assistive technology work as for any form field; the label
// is associated with it, an empty Label shows the text "Language".
//
// The block between the @view-studio:manifest markers is generated from manifest.json exactly as the Widget
// Studio writes it, so that a clone stays managed by the IDE. Edit manifest.json, then regenerate the block with
// node view-studio/backend/src/test/js/manifest_block.mjs --write (the unit tests and the smoke test check it).

// @view-studio:manifest:begin (generated from manifest.json; edit the Manifest tab)
export const manifest = {
  "name": "locale-select",
  "displayName": "Language Select",
  "category": "Inputs",
  "icon": "translate",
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
    "Locales": {
      "baseType": "JSON",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": null,
      "editor": "code"
    },
    "Locale": {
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

/** The name of a language in its own language ("Türkçe", "English (United States)"), else the id. */
function languageName(id) {
  try {
    if (typeof Intl === 'object' && typeof Intl.DisplayNames === 'function') {
      const name = new Intl.DisplayNames([id], { type: 'language' }).of(id);
      if (typeof name === 'string' && name !== '') return name.charAt(0).toLocaleUpperCase(id) + name.slice(1);
    }
  } catch (e) {
    // An id Intl does not know: shown as it is.
  }
  return id;
}

export default class LocaleSelectWidget {
  mount(container, ctx) {
    this._ctx = ctx;
    this._props = {};
    for (const name of Object.keys(DEFAULTS)) this._props[name] = readProp(ctx, name);
    this._abort = new AbortController();
    this._busy = false;
    this._written = null;
    const doc = container.ownerDocument || document;
    this._doc = doc;
    const id = `vs-locale-select-${++instances}`;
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
    if (names.some((n) => n === 'Label' || n === 'Locales')) this._render();
  }

  /** The host switched its locale (from here or elsewhere): names, label and the selection follow. */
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
    this._doc = this._ctx = this._props = null;
  }

  _i18n() {
    const i18n = this._ctx && this._ctx.i18n;
    return i18n && typeof i18n.setLocale === 'function' && typeof i18n.locales === 'function' ? i18n : null;
  }

  /** The ids offered: the realm's locales, restricted and ordered by Locales. */
  _locales(i18n) {
    let all = [];
    try {
      all = i18n ? i18n.locales().filter((l) => typeof l === 'string' && l !== '' && l !== 'system') : [];
    } catch (e) {
      all = [];
    }
    const only = stringList(this._props.Locales);
    return only ? only.filter((l) => all.includes(l)) : all;
  }

  /** The option of the current locale: the requested one, else the one it resolved to, else its language. */
  _current(i18n, ids) {
    if (!i18n) return '';
    const locale = typeof i18n.locale === 'string' ? i18n.locale : '';
    const resolved = typeof i18n.resolved === 'string' ? i18n.resolved : '';
    for (const c of [locale, resolved, locale.split('-')[0]]) if (c && ids.includes(c)) return c;
    return '';
  }

  _render() {
    const ctx = this._ctx;
    const i18n = this._i18n();
    const label = typeof this._props.Label === 'string' ? this._props.Label.trim() : '';
    this._label.textContent = label !== '' ? label : text(ctx, 'vs.localeSelect.label', 'Language');
    const ids = this._locales(i18n);
    const current = this._current(i18n, ids);
    const options = ids.map((id) => {
      const o = this._doc.createElement('option');
      o.value = id;
      o.textContent = id === 'default' ? text(ctx, 'vs.localeSelect.default', 'Default') : languageName(id);
      if (id === current) o.selected = true;
      return o;
    });
    this._select.replaceChildren(...options);
    this._select.value = current;
    // Not disabled while a switch runs (aria-busy): a disabled select would lose the keyboard focus.
    this._select.disabled = !i18n || ids.length === 0;
    const note = !i18n ? text(ctx, 'vs.localeSelect.unavailable', 'The language can be chosen when the view runs.') : '';
    this._note.textContent = note;
    this._note.hidden = note === '';
    if (note) this._select.setAttribute('aria-describedby', this._note.id);
    else this._select.removeAttribute('aria-describedby');
    this._output(i18n && typeof i18n.locale === 'string' ? i18n.locale : '');
  }

  /** The source property Locale (written only when it changes). */
  _output(locale) {
    if (this._written === locale) return;
    this._written = locale;
    if (this._ctx && typeof this._ctx.setProp === 'function') this._ctx.setProp('Locale', locale);
  }

  async _choose() {
    const i18n = this._i18n();
    const value = this._select.value;
    if (!i18n || !value || this._busy) return;
    this._busy = true;
    this._select.setAttribute('aria-busy', 'true');
    try {
      await i18n.setLocale(value);
    } catch (e) {
      // The host keeps its locale; the selection below shows it again.
    }
    if (!this._select) return;
    this._busy = false;
    this._select.removeAttribute('aria-busy');
    this._render();
    if (this._ctx && typeof this._ctx.emit === 'function') this._ctx.emit('Changed', { locale: value });
  }
}
