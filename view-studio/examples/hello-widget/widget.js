// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Can Otruş <canotrus@gmail.com>. Part of View Studio for OpenRemote, see LICENSE.
// Example widget "status-pill" (View Studio, docs/widgets.md, "A worked example"). A pill that shows a label and a
// value. A state definition colours it, and the label of the matching rule is written to the output StateLabel. A
// click emits Clicked; the service Highlight makes the pill stand out for a moment.
//
// The block between the @view-studio:manifest markers is generated from manifest.json exactly as the Widget
// Studio writes it. Edit manifest.json, then regenerate the block with
// node view-studio/backend/src/test/js/manifest_block.mjs --write view-studio/examples/hello-widget
// (test/widget.test.mjs checks it).

// @view-studio:manifest:begin (generated from manifest.json; edit the Manifest tab)
export const manifest = {
  "name": "status-pill",
  "displayName": "Status Pill",
  "category": "Display",
  "icon": "label",
  "isContainer": false,
  "isFlexContainer": false,
  "defaultSize": {
    "width": 220,
    "height": 40
  },
  "properties": {
    "Label": {
      "baseType": "STRING",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": "Status",
      "localizable": true,
      "editor": "text"
    },
    "Value": {
      "baseType": "ANY",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": null
    },
    "Unit": {
      "baseType": "STRING",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": "",
      "editor": "text"
    },
    "State": {
      "baseType": "STRING",
      "isBindingTarget": true,
      "isBindingSource": false,
      "defaultValue": "",
      "editor": "state",
      "references": "state"
    },
    "StateLabel": {
      "baseType": "STRING",
      "isBindingTarget": false,
      "isBindingSource": true,
      "defaultValue": ""
    }
  },
  "events": [
    "Clicked"
  ],
  "services": [
    "Highlight"
  ],
  "localizationKeys": [
    "statusPill.noValue"
  ]
};
// @view-studio:manifest:end

const DEFAULTS = Object.fromEntries(
  Object.entries(manifest.properties).map(([name, def]) => [name, def.defaultValue === undefined ? null : def.defaultValue])
);
/** Properties the widget reads (StateLabel is written by the widget). */
const INPUTS = Object.keys(DEFAULTS).filter((name) => name !== 'StateLabel');
const TONES = ['good', 'warning', 'critical', 'info', 'neutral'];
const HIGHLIGHT_MS = 1500;
const TOKEN = /\[\[([^\[\]]{1,200})\]\]/g;

/** A text through the localization of the host: every "[[key]]" is resolved with ctx.t(key, key). */
function localize(ctx, value) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (!ctx || typeof ctx.t !== 'function' || text.indexOf('[[') < 0) return text;
  return text.replace(TOKEN, (_m, key) => {
    const out = ctx.t(key, key);
    return out === null || out === undefined ? key : String(out);
  });
}

/** A fixed text of the widget through ctx.t, with the English fallback. */
function tr(ctx, key, fallback) {
  if (!ctx || typeof ctx.t !== 'function') return fallback;
  const out = ctx.t(key, fallback);
  return out === null || out === undefined || out === '' ? fallback : String(out);
}

function readProp(ctx, name) {
  const v = ctx && typeof ctx.getProp === 'function' ? ctx.getProp(name) : undefined;
  return v === undefined ? DEFAULTS[name] : v;
}

/** A number in the viewer's locale; any other value as text. */
function formatValue(locale, value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    try {
      return new Intl.NumberFormat(locale && locale !== 'default' ? locale : undefined, { maximumFractionDigits: 2 }).format(value);
    } catch (e) {
      return String(value);
    }
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

export default class StatusPillWidget {
  mount(root, ctx) {
    this._ctx = ctx;
    this._props = {};
    for (const name of INPUTS) this._props[name] = readProp(ctx, name);
    this._stateLabel = '';
    this._timer = 0;
    this._abort = new AbortController();
    const doc = root.ownerDocument || document;
    this._pill = doc.createElement('button');
    this._pill.type = 'button';
    this._pill.className = 'pill';
    this._pill.setAttribute('part', 'pill');
    this._label = doc.createElement('span');
    this._label.className = 'pill__label';
    this._value = doc.createElement('span');
    this._value.className = 'pill__value';
    this._pill.append(this._label, this._value);
    this._pill.addEventListener('click', () => this._click(), { signal: this._abort.signal });
    root.append(this._pill);
    this._render();
  }

  update(changed, all, ctx) {
    if (!this._pill) return;
    if (ctx) this._ctx = ctx;
    let dirty = false;
    for (const name of Array.isArray(changed) ? changed : INPUTS) {
      if (!INPUTS.includes(name)) continue;
      const v = all && name in all ? all[name] : readProp(this._ctx, name);
      const next = v === undefined ? DEFAULTS[name] : v;
      if (!Object.is(this._props[name], next)) {
        this._props[name] = next;
        dirty = true;
      }
    }
    if (dirty) this._render();
  }

  invoke(service, args) {
    if (service !== 'Highlight' || !this._pill) return undefined;
    const ms = args && Number.isFinite(args.durationMs) ? Math.max(100, Math.min(10000, args.durationMs)) : HIGHLIGHT_MS;
    this._clearTimer();
    this._pill.classList.add('pill--highlight');
    // ctx.setTimeout: the host clears it on destroy as well.
    this._timer = this._ctx.setTimeout(() => {
      this._timer = 0;
      if (this._pill) this._pill.classList.remove('pill--highlight');
    }, ms);
    return undefined;
  }

  localeChanged() {
    if (this._pill) this._render();
  }

  statesChanged() {
    if (this._pill) this._render();
  }

  destroy() {
    this._clearTimer();
    if (this._abort) this._abort.abort();         // removes the click listener
    if (this._pill) this._pill.remove();
    this._abort = this._pill = this._label = this._value = this._ctx = this._props = null;
  }

  _clearTimer() {
    if (this._timer && this._ctx) this._ctx.clearTimer(this._timer);
    this._timer = 0;
  }

  _click() {
    if (!this._ctx) return;
    this._ctx.emit('Clicked', { value: this._props.Value, stateLabel: this._stateLabel });
  }

  _render() {
    const ctx = this._ctx;
    const p = this._props;
    const label = localize(ctx, p.Label);
    const empty = p.Value === null || p.Value === undefined || p.Value === '';
    const unit = p.Unit ? ` ${p.Unit}` : '';
    const value = empty ? tr(ctx, 'statusPill.noValue', 'No value') : formatValue(ctx && ctx.locale, p.Value) + unit;
    this._label.textContent = label;
    this._value.textContent = value;

    // A state definition colours the pill; no value, no verdict.
    const look = !empty && p.State && ctx && ctx.states ? ctx.states.evaluate(p.State, p.Value) : undefined;
    this._pill.setAttribute('data-tone', look && TONES.includes(look.tone) ? look.tone : 'none');
    if (look && look.color) this._pill.style.setProperty('--pill-color', look.color);
    else this._pill.style.removeProperty('--pill-color');
    if (look && look.background) this._pill.style.setProperty('--pill-background', look.background);
    else this._pill.style.removeProperty('--pill-background');

    // The state's label is part of the accessible name, so colour is never the only carrier.
    const stateLabel = look && look.label ? String(look.label) : '';
    this._pill.setAttribute('aria-label', [label, value, stateLabel].filter((s) => s !== '').join(', '));
    if (stateLabel) this._pill.setAttribute('title', stateLabel);
    else this._pill.removeAttribute('title');
    if (stateLabel !== this._stateLabel) {
      this._stateLabel = stateLabel;
      if (ctx) ctx.setProp('StateLabel', stateLabel);   // write the output only when it changed
    }
  }
}
