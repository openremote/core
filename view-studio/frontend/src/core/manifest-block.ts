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

/**
 * Keeps the `export const manifest = {...};` of widget.js in step with the manifest tab, which is the one source
 * the user edits. The IDE owns only the lines between two marker comments (the format of docs/widgets.md, "The generated manifest block",
 * also used by the shipped built-in widgets):
 *
 *   // @view-studio:manifest:begin (generated from manifest.json; edit the Manifest tab)
 *   export const manifest = { ... };
 *   // @view-studio:manifest:end
 *
 * The object is `manifestJson` (canonical member order, two space indentation). Everything outside the markers is
 * left byte identical.
 */
import { tokenize, type Token, isWord, isMemberAccess, isPunct } from './js-lexer.js';
import { hasManifestExport, scanSpecifiers } from './loader.js';
import { formatManifest, isPlainObject, manifestJson, propertyOrderOf } from './manifest.js';

export const MANIFEST_BEGIN = '// @view-studio:manifest:begin';
export const MANIFEST_END = '// @view-studio:manifest:end';
export const MANIFEST_BEGIN_LINE = `${MANIFEST_BEGIN} (generated from manifest.json; edit the Manifest tab)`;
const EXPORT_PREFIX = 'export const manifest = ';

export type BlockStatus = 'unchanged' | 'replaced' | 'inserted' | 'conflict';

export interface BlockResult {
  code: string;
  status: BlockStatus;
}

/**
 * The generated block. The property order is the one of `manifest.properties` (the user's manifest text) unless
 * `propertyOrder` is given.
 */
export function renderManifestBlock(manifest: unknown, eol = '\n', propertyOrder: readonly string[] = propertyOrderOf(manifest)): string {
  const json = manifestJson(manifest, propertyOrder).split('\n').join(eol);
  return [MANIFEST_BEGIN_LINE, `${EXPORT_PREFIX}${json};`, MANIFEST_END].join(eol);
}

/**
 * The manifest object written in the generated block of `code`, if there is a block and its body is
 * `export const manifest = <JSON>;`. Used to recover the user's property order after a reload from the server.
 */
export function readManifestBlock(code: string): Record<string, unknown> | undefined {
  const block = findManifestBlock(code);
  if (!block) return undefined;
  const text = code.substring(block.start, block.end);
  const at = text.indexOf(EXPORT_PREFIX);
  const close = text.lastIndexOf(';');
  if (at < 0 || close < at) return undefined;
  try {
    const value = JSON.parse(text.substring(at + EXPORT_PREFIX.length, close)) as unknown;
    return isPlainObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Property order for a manifest that comes from the server: the server keeps manifests as `jsonb`, which does not
 * keep member order. The order is taken from the generated block in widget.js (the text the IDE wrote at the last
 * save); properties that are not in the block follow alphabetically. Without a readable block: alphabetical.
 */
export function serverPropertyOrder(code: string): string[] {
  return propertyOrderOf(readManifestBlock(code));
}

/**
 * The Manifest tab for sources read from the server (`code` is widget.js of the same side). Saving it unchanged
 * rewrites the block of `code` byte identically when the block holds the same manifest.
 */
export function manifestTabText(serverManifest: unknown, code: string): string {
  return formatManifest(serverManifest, serverPropertyOrder(code));
}

function eolOf(code: string): string {
  return code.includes('\r\n') ? '\r\n' : '\n';
}

function insideToken(tokens: readonly Token[], offset: number): boolean {
  return tokens.some((t) => t.type !== 'punct' && t.type !== 'word' && t.start < offset && offset < t.end);
}

/** Line based search for a marker comment that is not inside a string, template or regex literal. */
function findMarkerLine(code: string, marker: string, from: number, tokens: readonly Token[]): { start: number; end: number } | undefined {
  let lineStart = from;
  while (lineStart <= code.length) {
    const nl = code.indexOf('\n', lineStart);
    const lineEnd = nl < 0 ? code.length : nl;
    const line = code.substring(lineStart, lineEnd);
    const indent = line.length - line.trimStart().length;
    if (line.trimStart().startsWith(marker) && !insideToken(tokens, lineStart + indent)) {
      // Exclude a '\r' of a CRLF line ending from the line.
      const end = lineEnd > lineStart && code.charAt(lineEnd - 1) === '\r' ? lineEnd - 1 : lineEnd;
      return { start: lineStart, end };
    }
    if (nl < 0) break;
    lineStart = nl + 1;
  }
  return undefined;
}

/** Offsets of the marker block (begin of the begin line to end of the end line), if both markers are present. */
export function findManifestBlock(code: string, tokens: readonly Token[] = tokenize(code)): { start: number; end: number } | undefined {
  const begin = findMarkerLine(code, MANIFEST_BEGIN, 0, tokens);
  if (!begin) return undefined;
  const end = findMarkerLine(code, MANIFEST_END, begin.end, tokens);
  if (!end) return undefined;
  return { start: begin.start, end: end.end };
}

/**
 * Writes the manifest block into `code`: replaces the block between the markers, or inserts a new block after the
 * last top-level import (or at the top). If the code already exports `manifest` outside the markers, nothing is
 * written (`conflict`): two exports would be a syntax error, and the IDE never edits code outside the markers on
 * its own (see `adoptManifestExport`).
 */
export function writeManifestBlock(code: string, manifest: unknown): BlockResult {
  const eol = eolOf(code);
  const tokens = tokenize(code);
  const block = renderManifestBlock(manifest, eol);
  const existing = findManifestBlock(code, tokens);
  if (existing) {
    const current = code.substring(existing.start, existing.end);
    if (current === block) return { code, status: 'unchanged' };
    return { code: code.substring(0, existing.start) + block + code.substring(existing.end), status: 'replaced' };
  }
  if (hasManifestExport(code)) return { code, status: 'conflict' };
  const imports = scanSpecifiers(code, tokens).filter((s) => s.form === 'static' || s.form === 'side-effect');
  const lastImport = imports[imports.length - 1];
  if (!lastImport) {
    if (code.length === 0) return { code: block + eol, status: 'inserted' };
    return { code: block + eol + eol + code, status: 'inserted' };
  }
  // End of the line that holds the end of the last import declaration.
  let at = lastImport.end;
  const nl = code.indexOf('\n', at);
  at = nl < 0 ? code.length : (code.charAt(nl - 1) === '\r' ? nl - 1 : nl);
  return { code: code.substring(0, at) + eol + eol + block + code.substring(at), status: 'inserted' };
}

/**
 * Explicit user action: replaces an unmarked `export const manifest = { ... };` (an object literal) by the marker
 * block. Returns undefined if there is no such statement (for example when the value is not an object literal).
 */
export function adoptManifestExport(code: string, manifest: unknown): string | undefined {
  const t = tokenize(code);
  for (let i = 0; i < t.length; i++) {
    if (!isWord(t, i, 'export') || isMemberAccess(t, i) || !isWord(t, i + 1, 'const') || !isWord(t, i + 2, 'manifest')
      || !isPunct(t, i + 3, '=') || !isPunct(t, i + 4, '{')) continue;
    let depth = 0;
    let j = i + 4;
    for (; j < t.length; j++) {
      if (isPunct(t, j, '{')) depth++;
      else if (isPunct(t, j, '}') && --depth === 0) break;
    }
    if (j >= t.length) return undefined;
    let end = (t[j] as Token).end;
    if (isPunct(t, j + 1, ';')) end = (t[j + 1] as Token).end;
    const start = (t[i] as Token).start;
    return code.substring(0, start) + renderManifestBlock(manifest, eolOf(code)) + code.substring(end);
  }
  return undefined;
}

/** The smallest single edit that turns `before` into `after` (used to keep the editor's cursor and undo stack). */
export function minimalEdit(before: string, after: string): { start: number; end: number; text: string } | undefined {
  if (before === after) return undefined;
  let prefix = 0;
  const max = Math.min(before.length, after.length);
  while (prefix < max && before.charCodeAt(prefix) === after.charCodeAt(prefix)) prefix++;
  let suffix = 0;
  while (suffix < max - prefix
    && before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)) suffix++;
  return { start: prefix, end: before.length - suffix, text: after.substring(prefix, after.length - suffix) };
}
