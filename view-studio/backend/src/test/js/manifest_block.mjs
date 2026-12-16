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

// The generated manifest block of a widget.js, exactly as the Widget Studio writes it (Node 20 or newer, no packages).
//
//   node view-studio/backend/src/test/js/manifest_block.mjs           check the built-ins (exit 1 on a difference)
//   node view-studio/backend/src/test/js/manifest_block.mjs --write   regenerate their blocks from manifest.json
//   node view-studio/backend/src/test/js/manifest_block.mjs [--write] <widget folder>...
//                                         the same for other folders with a manifest.json and a widget.js, for
//                                         example view-studio/examples/hello-widget
//
// Format (docs/widgets.md, "The generated manifest block"): the lines
//
//   // @view-studio:manifest:begin (generated from manifest.json; edit the Manifest tab)
//   export const manifest = <JSON, two space indentation>;
//   // @view-studio:manifest:end
//
// with the manifest in canonical member order. This file mirrors canonicalManifest / renderManifestBlock of
// view-studio/frontend/src/core/manifest.ts and manifest-block.ts; the frontend test "built-in widgets" checks the
// shipped files with the IDE's own code, BuiltinWidgetsTest with a Java rendering, and builtin_smoke.mjs with this one.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BEGIN = '// @view-studio:manifest:begin';
export const END = '// @view-studio:manifest:end';
export const BEGIN_LINE = `${BEGIN} (generated from manifest.json; edit the Manifest tab)`;

const MANIFEST_KEYS = ['name', 'displayName', 'category', 'icon', 'isContainer', 'isFlexContainer', 'defaultSize',
  'properties', 'events', 'services'];
const PROPERTY_KEYS = ['baseType', 'isBindingTarget', 'isBindingSource', 'defaultValue', 'localizable', 'editor', 'options'];
const SIZE_KEYS = ['width', 'height'];

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function ordered(obj, first) {
  const lead = first.filter((k, i) => Object.prototype.hasOwnProperty.call(obj, k) && first.indexOf(k) === i);
  return [...lead, ...Object.keys(obj).filter((k) => !lead.includes(k)).sort(compare)];
}

function pick(obj, keys, value) {
  const out = {};
  for (const k of keys) out[k] = value(k, obj[k]);
  return out;
}

function sortedDeep(v) {
  if (Array.isArray(v)) return v.map(sortedDeep);
  return isObject(v) ? pick(v, Object.keys(v).sort(compare), (_k, x) => sortedDeep(x)) : v;
}

/** Canonical member order; properties in `propertyOrder`, the rest alphabetically. */
export function canonicalManifest(m, propertyOrder = []) {
  if (!isObject(m)) return m;
  return pick(m, ordered(m, MANIFEST_KEYS), (key, v) => {
    if (key === 'defaultSize') return isObject(v) ? pick(v, ordered(v, SIZE_KEYS), (_k, x) => sortedDeep(x)) : v;
    if (key === 'properties') {
      if (!isObject(v)) return v;
      return pick(v, ordered(v, propertyOrder), (_n, def) => (isObject(def)
        ? pick(def, ordered(def, PROPERTY_KEYS), (_k, x) => sortedDeep(x)) : sortedDeep(def)));
    }
    return sortedDeep(v);
  });
}

/** The block for a manifest parsed from manifest.json (its property order is kept). */
export function renderBlock(manifest) {
  const order = isObject(manifest.properties) ? Object.keys(manifest.properties) : [];
  return [BEGIN_LINE, `export const manifest = ${JSON.stringify(canonicalManifest(manifest, order), null, 2)};`, END].join('\n');
}

/** Offsets of the block (start of the begin line to the end of the end line), or undefined. */
export function findBlock(code) {
  const begin = code.indexOf(`\n${BEGIN}`);
  const start = code.startsWith(BEGIN) ? 0 : begin < 0 ? -1 : begin + 1;
  if (start < 0) return undefined;
  const endAt = code.indexOf(`\n${END}`, start);
  if (endAt < 0) return undefined;
  return { start, end: endAt + 1 + END.length };
}

const HERE = dirname(fileURLToPath(import.meta.url));
export const BUILTIN = join(HERE, '..', '..', 'main', 'resources', 'builtin');
export const NAMES = ['flex-container', 'grid-container', 'value-display', 'button', 'text-input', 'data-table', 'echarts-chart',
  'absolute-container', 'view-slot', 'menu-nav', 'locale-select', 'theme-select'];

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const write = process.argv.includes('--write');
  const folders = process.argv.slice(2).filter((a) => a !== '--write');
  const targets = folders.length > 0 ? folders.map((f) => ({ name: f, dir: f })) : NAMES.map((name) => ({ name, dir: join(BUILTIN, name) }));
  let bad = 0;
  for (const { name, dir } of targets) {
    const file = join(dir, 'widget.js');
    const code = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const block = renderBlock(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')));
    const at = findBlock(code);
    if (!at) {
      bad++;
      console.log(`${name}: no ${BEGIN} ... ${END} block`);
      continue;
    }
    if (code.substring(at.start, at.end) === block) {
      console.log(`${name}: ok`);
    } else if (write) {
      writeFileSync(file, code.substring(0, at.start) + block + code.substring(at.end));
      console.log(`${name}: block regenerated`);
    } else {
      bad++;
      console.log(`${name}: block differs from manifest.json (run with --write)`);
    }
  }
  process.exit(bad === 0 ? 0 : 1);
}
