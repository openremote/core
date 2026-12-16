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

// The example widget status-pill under Node (20 or newer, no packages), with the fake DOM of the built-in widgets'
// smoke test (backend/src/test/js/fake_dom.mjs) and a stub ctx:
//
//   node --test view-studio/examples/hello-widget/test/widget.test.mjs
//
// It checks the generated manifest block, mount, update, the state definition, the output StateLabel, the event
// Clicked, the service Highlight and that destroy() leaves nothing behind. Real rendering and CSS are checked in a
// browser (the Widget Studio preview).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { FakeShadowRoot, doc, live } from '../../../backend/src/test/js/fake_dom.mjs';
import { findBlock, renderBlock } from '../../../backend/src/test/js/manifest_block.mjs';

const HERE = new URL('../', import.meta.url);
const read = (name) => readFileSync(new URL(name, HERE), 'utf8').replace(/\r\n/g, '\n');
const MANIFEST = JSON.parse(read('manifest.json'));
const { default: StatusPill, manifest } = await import(new URL('widget.js', HERE).href);

/** A state definition "pressure-levels" as ctx.states evaluates it (docs/presentation.md, "Evaluation"). */
function states() {
  const evaluate = (name, value) => {
    if (name !== 'pressure-levels' || typeof value !== 'number') return undefined;
    if (value >= 8) return { label: 'Too high', tone: 'critical', rule: 0 };
    if (value >= 6) return { label: 'High', tone: 'warning', color: '#7a4d00', background: '#fff1d6', rule: 1 };
    return { label: 'Normal', tone: 'good', rule: 2 };
  };
  return { evaluate, get: (name) => (name === 'pressure-levels' ? { name, baseType: 'NUMBER', rules: [] } : undefined) };
}

/** A ctx with the members the widget uses; records emitted events, written outputs and timers. */
function stubCtx(props) {
  const timers = new Map();
  let next = 1;
  const ctx = {
    emitted: [],
    written: [],
    timers,
    realm: 'master',
    locale: 'en',
    mode: 'preview',
    theme: {},
    emit: (event, payload) => ctx.emitted.push({ event, payload }),
    setProp: (name, value) => {
      ctx.written.push({ name, value });
      props[name] = value;
    },
    getProp: (name) => props[name],
    t: (key, fallback) => ({ 'app.pressure': 'Pressure', 'statusPill.noValue': 'No value yet' })[key] ?? fallback ?? key,
    onResize: () => undefined,
    useStyle: () => undefined,
    setTimeout: (cb, ms) => {
      const id = next++;
      timers.set(id, { cb, ms });
      return id;
    },
    setInterval: () => 0,
    clearTimer: (id) => timers.delete(id),
    states: states()
  };
  return ctx;
}

function mount(props = {}) {
  const host = doc.createElement('div');
  const root = new FakeShadowRoot(doc, host);
  const ctx = stubCtx(props);
  const widget = new StatusPill();
  widget.mount(root, ctx);
  const update = (changed) => {
    Object.assign(props, changed);
    widget.update(Object.keys(changed), { ...props }, ctx);
  };
  return { widget, root, ctx, props, update, pill: () => root.find('.pill') };
}

describe('status-pill', () => {
  it('carries the generated manifest block, equal to manifest.json', () => {
    const code = read('widget.js');
    const at = findBlock(code);
    assert.ok(at, 'widget.js has the @view-studio:manifest block');
    assert.equal(code.substring(at.start, at.end), renderBlock(MANIFEST), 'the block is the IDE rendering of manifest.json');
    assert.deepEqual(manifest, MANIFEST);
    for (const m of ['mount', 'update', 'invoke', 'destroy']) assert.equal(typeof StatusPill.prototype[m], 'function', m);
  });

  it('mounts with the manifest defaults and shows the localized fallback for no value', () => {
    const w = mount();
    assert.equal(w.pill().tagName, 'BUTTON');
    assert.equal(w.root.find('.pill__label').textContent, 'Status');
    assert.equal(w.root.find('.pill__value').textContent, 'No value yet');
    assert.equal(w.pill().getAttribute('data-tone'), 'none');
    assert.deepEqual(w.ctx.written, [], 'no output written for no state');
    w.widget.destroy();
  });

  it('resolves [[key]] tokens in Label, formats the value and colours it by the state definition', () => {
    const w = mount({ Label: '[[app.pressure]]', Unit: 'bar', State: 'pressure-levels' });
    w.widget.update(Object.keys(MANIFEST.properties), { ...w.props }, w.ctx);
    w.update({ Value: 4.25 });
    assert.equal(w.root.find('.pill__label').textContent, 'Pressure');
    assert.equal(w.root.find('.pill__value').textContent, '4.25 bar');
    assert.equal(w.pill().getAttribute('data-tone'), 'good');
    assert.equal(w.pill().getAttribute('aria-label'), 'Pressure, 4.25 bar, Normal');
    assert.deepEqual(w.ctx.written.at(-1), { name: 'StateLabel', value: 'Normal' });

    w.update({ Value: 6.5 });
    assert.equal(w.pill().getAttribute('data-tone'), 'warning');
    assert.equal(w.pill().style.getPropertyValue('--pill-color'), '#7a4d00', 'explicit colours win over the tone');
    assert.equal(w.pill().style.getPropertyValue('--pill-background'), '#fff1d6');
    assert.deepEqual(w.ctx.written.at(-1), { name: 'StateLabel', value: 'High' });

    const writes = w.ctx.written.length;
    w.update({ Value: 6.75 });
    assert.equal(w.ctx.written.length, writes, 'the same state label is not written again');

    w.update({ Value: null });
    assert.equal(w.pill().getAttribute('data-tone'), 'none', 'no value, no verdict');
    assert.equal(w.pill().style.getPropertyValue('--pill-color'), '');
    assert.deepEqual(w.ctx.written.at(-1), { name: 'StateLabel', value: '' });
    w.widget.destroy();
  });

  it('emits Clicked with the value and the state label', () => {
    const w = mount({ Value: 9, State: 'pressure-levels' });
    w.pill().click();
    assert.deepEqual(w.ctx.emitted, [{ event: 'Clicked', payload: { value: 9, stateLabel: 'Too high' } }]);
    w.widget.destroy();
  });

  it('Highlight adds a class for a while, through ctx.setTimeout', () => {
    const w = mount();
    assert.equal(w.widget.invoke('Highlight', { durationMs: 500 }, w.ctx), undefined);
    assert.ok(w.pill().classList.contains('pill--highlight'));
    assert.equal(w.ctx.timers.size, 1);
    const [timer] = w.ctx.timers.values();
    assert.equal(timer.ms, 500);
    w.widget.invoke('Highlight', {}, w.ctx);
    assert.equal(w.ctx.timers.size, 1, 'a second call replaces the timer');
    assert.equal([...w.ctx.timers.values()][0].ms, 1500, 'default duration');
    [...w.ctx.timers.values()][0].cb();
    assert.ok(!w.pill().classList.contains('pill--highlight'));
    assert.equal(w.widget.invoke('NoSuchService', {}, w.ctx), undefined, 'an unknown service is ignored');
    w.widget.destroy();
  });

  it('destroy() empties the root and releases its listener and timer', () => {
    const before = live.listeners;
    const w = mount({ Value: 1 });
    assert.equal(live.listeners, before + 1, 'one click listener');
    w.widget.invoke('Highlight', {}, w.ctx);
    w.widget.destroy();
    assert.equal(w.root.childNodes.length, 0);
    assert.equal(live.listeners, before, 'listener removed');
    assert.equal(w.ctx.timers.size, 0, 'timer cleared');
    w.widget.destroy(); // a second destroy is harmless
    w.widget.update(['Value'], { Value: 2 }, w.ctx); // and so is a late update
  });
});
