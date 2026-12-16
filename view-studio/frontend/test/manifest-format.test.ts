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

import { describe, expect, it } from 'vitest';
import { canonicalManifest, formatManifest, manifestJson, propertyOrderOf } from '../src/core/manifest.js';
import {
  MANIFEST_BEGIN_LINE, MANIFEST_END, manifestTabText, readManifestBlock, renderManifestBlock, serverPropertyOrder, writeManifestBlock,
} from '../src/core/manifest-block.js';
import { jsonbOrder } from './jsonb.js';

/** The text a user typed: properties in their own order, members in a non-canonical order. */
const USER_TEXT = `{
  "events": ["Clicked"],
  "name": "my-card",
  "properties": {
    "value": { "editor": "number", "baseType": "NUMBER", "defaultValue": 0 },
    "label": { "baseType": "STRING", "localizable": true, "defaultValue": "Label", "isBindingTarget": true },
    "config": { "baseType": "JSON", "defaultValue": { "zeta": 1, "alpha": { "y": 2, "x": 1 } } },
    "mode": { "options": ["b", "a"], "editor": "select", "baseType": "STRING" }
  },
  "displayName": "My card",
  "services": [],
  "defaultSize": { "height": 96, "width": 200 },
  "category": "Cards",
  "icon": "card",
  "isContainer": false
}`;

describe('canonical manifest format', () => {
  const user = JSON.parse(USER_TEXT) as Record<string, unknown>;

  it('orders top level, defaultSize and property definition members, keeps the given property order', () => {
    const c = canonicalManifest(user, propertyOrderOf(user)) as Record<string, Record<string, Record<string, unknown>>>;
    expect(Object.keys(c)).toEqual(['name', 'displayName', 'category', 'icon', 'isContainer', 'defaultSize', 'properties', 'events', 'services']);
    expect(Object.keys(c['defaultSize'] ?? {})).toEqual(['width', 'height']);
    expect(Object.keys(c['properties'] ?? {})).toEqual(['value', 'label', 'config', 'mode']);
    expect(Object.keys(c['properties']?.['label'] ?? {})).toEqual(['baseType', 'isBindingTarget', 'defaultValue', 'localizable']);
    expect(Object.keys(c['properties']?.['mode'] ?? {})).toEqual(['baseType', 'editor', 'options']);
    // Objects inside defaultValue are sorted; arrays keep their order.
    expect(JSON.stringify(c['properties']?.['config']?.['defaultValue'])).toBe('{"alpha":{"x":1,"y":2},"zeta":1}');
    expect(c['properties']?.['mode']?.['options']).toEqual(['b', 'a']);
  });

  it('sorts properties alphabetically without an order, known ones first, unknown members last', () => {
    const c = canonicalManifest({ zz: 1, properties: { b: { x: 1, baseType: 'ANY' }, B: {}, a: {} }, name: 'n', aa: 2 });
    expect(Object.keys(c as object)).toEqual(['name', 'properties', 'aa', 'zz']);
    expect(Object.keys((c as { properties: object }).properties)).toEqual(['B', 'a', 'b']);
    expect(Object.keys((c as { properties: { b: object } }).properties.b)).toEqual(['baseType', 'x']);
    expect(canonicalManifest(['not', 'an', 'object'])).toEqual(['not', 'an', 'object']);
    expect(canonicalManifest(null)).toBeNull();
  });

  it('is the same text for the user order and for the server (jsonb) order with the order from the block', () => {
    const fromUser = formatManifest(user);
    const server = jsonbOrder(user);
    expect(Object.keys(server as object).slice(0, 3)).toEqual(['icon', 'name', 'events']); // the shuffled order seen in the browser
    const code = writeManifestBlock('export default class W {}\n', user).code;
    expect(serverPropertyOrder(code)).toEqual(['value', 'label', 'config', 'mode']);
    expect(manifestTabText(server, code)).toBe(fromUser);
    // Without a block (or an unreadable one) the properties are alphabetical.
    expect(Object.keys((JSON.parse(manifestTabText(server, 'export default class {}')) as { properties: object }).properties))
      .toEqual(['config', 'label', 'mode', 'value']);
  });

  it('writes the block and the tab with one formatter', () => {
    const block = renderManifestBlock(user);
    expect(block.split('\n')[0]).toBe(MANIFEST_BEGIN_LINE);
    expect(block.split('\n').at(-1)).toBe(MANIFEST_END);
    expect(block).toBe(`${MANIFEST_BEGIN_LINE}\nexport const manifest = ${manifestJson(user)};\n${MANIFEST_END}`);
    expect(formatManifest(user)).toBe(`${manifestJson(user)}\n`);
    expect(readManifestBlock(`x\n${block}\ny`)).toEqual(canonicalManifest(user, propertyOrderOf(user)));
  });

  it('save, reload from the server, save again: widget.js and the tab stay byte identical (idempotent)', () => {
    const body = "import * as echarts from 'echarts';\n\nexport default class W {\n  mount() {}\n}\n";
    // First save from the user's text.
    const tab1 = USER_TEXT;
    const save1 = writeManifestBlock(body, JSON.parse(tab1));
    expect(save1.status).toBe('inserted');
    // Saving again at once changes nothing.
    const save2 = writeManifestBlock(save1.code, JSON.parse(tab1));
    expect(save2).toEqual({ code: save1.code, status: 'unchanged' });
    // Reload: the server returns the manifest in jsonb order; the tab is rebuilt canonically.
    const tab2 = manifestTabText(jsonbOrder(JSON.parse(tab1)), save1.code);
    const save3 = writeManifestBlock(save1.code, JSON.parse(tab2));
    expect(save3).toEqual({ code: save1.code, status: 'unchanged' });
    // And again: the tab text itself is stable from now on.
    const tab3 = manifestTabText(jsonbOrder(JSON.parse(tab2)), save3.code);
    expect(tab3).toBe(tab2);
    expect(writeManifestBlock(save3.code, JSON.parse(tab3))).toEqual({ code: save1.code, status: 'unchanged' });
  });

  it('keeps CRLF code byte identical on a second save', () => {
    const crlf = 'export default class W {}\r\n';
    const first = writeManifestBlock(crlf, JSON.parse(USER_TEXT)).code;
    const tab = manifestTabText(jsonbOrder(JSON.parse(USER_TEXT)), first);
    expect(writeManifestBlock(first, JSON.parse(tab))).toEqual({ code: first, status: 'unchanged' });
  });
});
