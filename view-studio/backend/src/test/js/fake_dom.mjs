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

// The fake DOM and the listener and timer bookkeeping of the browserless widget tests (Node 20 or newer, no packages).
// Importing this module installs globalThis.document, getComputedStyle and customElements, and wraps setTimeout and
// clearTimeout so that `live.timers` holds the pending timers. Used by builtin_smoke.mjs and by the test of
// view-studio/examples/hello-widget.

// ---------------------------------------------------------------------------------------------------------------
// Bookkeeping of listeners and timers

export const live = { listeners: 0, timers: new Set(), types: new Set(), wheel: [] };

export const realSetTimeout = globalThis.setTimeout;
export const realClearTimeout = globalThis.clearTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => {
  const id = realSetTimeout(() => {
    live.timers.delete(id);
    fn(...rest);
  }, ms);
  live.timers.add(id);
  return id;
};
globalThis.clearTimeout = (id) => {
  live.timers.delete(id);
  realClearTimeout(id);
};

// ---------------------------------------------------------------------------------------------------------------
// Fake DOM: only what the built-in widgets (and examples/hello-widget) use

export class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = init.bubbles !== false;
    Object.assign(this, init);
    this.defaultPrevented = false;
    this._stopped = false;
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
  stopPropagation() {
    this._stopped = true;
  }
}

export class FakeNode {
  constructor(doc) {
    this.ownerDocument = doc;
    this.parentNode = null;
    this.childNodes = [];
    this._listeners = new Map();
  }
  addEventListener(type, fn, options) {
    const signal = options && typeof options === 'object' ? options.signal : undefined;
    if (signal && signal.aborted) return;
    const capture = options === true || (!!options && typeof options === 'object' && options.capture === true);
    const list = this._listeners.get(type) || [];
    if (list.some((l) => l.fn === fn && l.capture === capture)) return;
    const entry = { fn, capture };
    live.types.add(type);
    if (/wheel/i.test(type)) live.wheel.push({ capture, stub: !!(options && options.stub) });
    list.push(entry);
    this._listeners.set(type, list);
    live.listeners++;
    if (signal) signal.addEventListener('abort', () => this.removeEventListener(type, fn), { once: true });
  }
  removeEventListener(type, fn, options) {
    const capture = options === true || (!!options && typeof options === 'object' && options.capture === true);
    const list = this._listeners.get(type) || [];
    const i = list.findIndex((l) => l.fn === fn && l.capture === capture);
    if (i >= 0) {
      list.splice(i, 1);
      live.listeners--;
    }
  }
  dispatchEvent(event) {
    event.target = event.target || this;
    // Capture phase (ancestors, top down), then the target and the bubble phase (DOM order of phases).
    const ancestors = [];
    for (let n = this.parentNode; n; n = n.parentNode) ancestors.unshift(n);
    for (const node of ancestors) {
      if (event._stopped) break;
      event.currentTarget = node;
      for (const l of [...(node._listeners.get(event.type) || [])]) if (l.capture) l.fn.call(node, event);
    }
    let node = this;
    while (node && !event._stopped) {
      event.currentTarget = node;
      for (const l of [...(node._listeners.get(event.type) || [])]) {
        if (node === this || !l.capture) l.fn.call(node, event);
      }
      if (!event.bubbles) break;
      node = node.parentNode;
    }
    return !event.defaultPrevented;
  }
  _adopt(child) {
    if (typeof child === 'string') child = this.ownerDocument.createTextNode(child);
    if (child.parentNode) child.remove();
    child.parentNode = this;
    return child;
  }
  append(...nodes) {
    for (const n of nodes) this.childNodes.push(this._adopt(n));
  }
  appendChild(n) {
    this.append(n);
    return n;
  }
  replaceChildren(...nodes) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  remove() {
    if (!this.parentNode) return;
    const list = this.parentNode.childNodes;
    const i = list.indexOf(this);
    if (i >= 0) list.splice(i, 1);
    this.parentNode = null;
  }
  get firstChild() {
    return this.childNodes[0] || null;
  }
  get children() {
    return this.childNodes.filter((c) => c instanceof FakeElement);
  }
  get textContent() {
    return this.childNodes.map((c) => c.textContent).join('');
  }
  set textContent(value) {
    this.replaceChildren(...(value === '' || value === null || value === undefined ? [] : [String(value)]));
  }
  /** All descendant elements matching a tag name (upper or lower case) or ".class". */
  findAll(selector) {
    const out = [];
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c instanceof FakeElement) {
          if (selector.startsWith('.') ? c.classList.contains(selector.slice(1)) : c.tagName === selector.toUpperCase()) {
            out.push(c);
          }
          walk(c);
        }
      }
    };
    walk(this);
    return out;
  }
  find(selector) {
    return this.findAll(selector)[0] || null;
  }
}

export class FakeText extends FakeNode {
  constructor(doc, text) {
    super(doc);
    this.data = text;
  }
  get textContent() {
    return this.data;
  }
  set textContent(v) {
    this.data = String(v);
  }
}

export class FakeClassList {
  constructor() {
    this._set = new Set();
  }
  add(...c) {
    c.forEach((x) => this._set.add(x));
  }
  remove(...c) {
    c.forEach((x) => this._set.delete(x));
  }
  contains(c) {
    return this._set.has(c);
  }
  toggle(c, force) {
    const on = force === undefined ? !this._set.has(c) : !!force;
    if (on) this._set.add(c);
    else this._set.delete(c);
    return on;
  }
  toString() {
    return [...this._set].join(' ');
  }
}

function makeStyle() {
  const props = new Map();
  const kebab = (k) => k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
  const api = {
    setProperty: (k, v) => props.set(k, String(v)),
    removeProperty: (k) => props.delete(k),
    getPropertyValue: (k) => props.get(k) || ''
  };
  return new Proxy(api, {
    get: (t, k) => (k in t ? t[k] : props.get(kebab(String(k))) || ''),
    set: (t, k, v) => {
      props.set(kebab(String(k)), String(v));
      return true;
    }
  });
}

const REFLECTED = { id: 'id', type: 'type', htmlFor: 'for', href: 'href', download: 'download', placeholder: 'placeholder' };
const BOOLEAN_REFLECTED = ['hidden', 'disabled'];

export class FakeElement extends FakeNode {
  constructor(doc, tag) {
    super(doc);
    this.tagName = tag.toUpperCase();
    this.attributes = new Map();
    this.classList = new FakeClassList();
    this.style = makeStyle();
    this.dataset = {};
    this.value = '';
  }
  get className() {
    return this.classList.toString();
  }
  set className(v) {
    this.classList = new FakeClassList();
    String(v).split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c));
  }
  setAttribute(k, v) {
    if (k === 'class') this.className = v;
    else this.attributes.set(k, String(v));
  }
  getAttribute(k) {
    if (k === 'class') return this.className;
    return this.attributes.has(k) ? this.attributes.get(k) : null;
  }
  removeAttribute(k) {
    this.attributes.delete(k);
  }
  hasAttribute(k) {
    return this.attributes.has(k);
  }
  get tabIndex() {
    return this.attributes.has('tabindex') ? Number(this.attributes.get('tabindex')) : -1;
  }
  set tabIndex(v) {
    this.attributes.set('tabindex', String(v));
  }
  focus() {
    let n = this;
    while (n.parentNode) n = n.parentNode;
    if (n instanceof FakeShadowRoot) n.activeElement = this;
  }
  blur() {
    let n = this;
    while (n.parentNode) n = n.parentNode;
    if (n instanceof FakeShadowRoot && n.activeElement === this) n.activeElement = null;
    this.dispatchEvent(new FakeEvent('blur', { bubbles: false }));
  }
  click() {
    if (this.disabled) return; // a disabled control does not fire click
    this.dispatchEvent(new FakeEvent('click'));
  }
}
for (const [prop, attr] of Object.entries(REFLECTED)) {
  Object.defineProperty(FakeElement.prototype, prop, {
    get() {
      return this.getAttribute(attr) ?? '';
    },
    set(v) {
      this.setAttribute(attr, v);
    }
  });
}
for (const prop of BOOLEAN_REFLECTED) {
  Object.defineProperty(FakeElement.prototype, prop, {
    get() {
      return this.attributes.has(prop);
    },
    set(v) {
      if (v) this.attributes.set(prop, '');
      else this.attributes.delete(prop);
    }
  });
}

export class FakeShadowRoot extends FakeNode {
  constructor(doc, host) {
    super(doc);
    this.host = host;
    this.mode = 'open';
    this.activeElement = null;
  }
}

export class FakeDocument {
  createElement(tag) {
    return new FakeElement(this, tag);
  }
  createTextNode(text) {
    return new FakeText(this, String(text));
  }
}

export const doc = new FakeDocument();
globalThis.document = doc;
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
globalThis.customElements = { get: () => undefined };
