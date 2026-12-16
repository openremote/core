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

/** Library upload helpers: guesses from a file name and client side checks that mirror the server's rules. */
import type { ErrorDetail } from './api.js';
import type { LibraryFormat } from './types.js';

export const PACKAGE_PATTERN = /^(@[a-z0-9][a-z0-9._-]{0,63}\/)?[a-z0-9][a-z0-9._-]{0,127}$/;
export const VERSION_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]{1,32})?$/;
export const FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;

export interface LibraryGuess {
  packageName: string;
  version: string;
  format: LibraryFormat;
}

/** Build suffixes that are not part of a package name (`echarts.esm.min.js`, `chart.umd.js`). */
const BUILD_SUFFIXES = new Set(['min', 'esm', 'module', 'mjs', 'umd', 'prod', 'production', 'development', 'dev',
  'browser', 'bundle', 'dist', 'es', 'esm-browser', 'global', 'iife', 'cjs', 'js']);

/**
 * Package name, version and format from a file name:
 * - `name-1.2.3.js`, `name@1.2.3.min.js`, `name-1.2.3-beta.1.esm.js` give name and version;
 * - `name.esm.min.js`, `name.umd.js`, `name.css` give the name and an empty version;
 * - the format follows the extension (`.css` is CSS, `.mjs` ESM) and a `umd` part (UMD); else ESM.
 */
export function guessFromFileName(fileName: string): LibraryGuess {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  const lower = base.toLowerCase();
  let format: LibraryFormat = 'ESM';
  let stem = base;
  if (lower.endsWith('.css')) { format = 'CSS'; stem = base.slice(0, -4); }
  else if (lower.endsWith('.mjs')) { stem = base.slice(0, -4); }
  else if (lower.endsWith('.js')) { stem = base.slice(0, -3); }
  const parts = stem.split('.');
  if (format === 'ESM' && parts.some((p) => p.toLowerCase() === 'umd')) format = 'UMD';
  let version = '';
  let name = stem;
  const m = /^(.+?)[-@_]v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)(?:\.(.*))?$/.exec(stem);
  if (m && m[1] && m[2]) {
    name = m[1];
    version = m[2];
    // Build suffixes at the end of a pre-release (`1.2.3-beta.1.min`) are not part of the version.
    const dash = version.indexOf('-');
    if (dash > 0) {
      const pre = version.substring(dash + 1).split('.');
      while (pre.length > 0 && BUILD_SUFFIXES.has((pre[pre.length - 1] ?? '').toLowerCase())) pre.pop();
      version = version.substring(0, dash) + (pre.length > 0 ? `-${pre.join('.')}` : '');
    }
  } else {
    const kept: string[] = [];
    for (const p of parts) {
      if (kept.length > 0 && BUILD_SUFFIXES.has(p.toLowerCase())) break;
      kept.push(p);
    }
    name = kept.join('.');
  }
  const packageName = name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '');
  return { packageName, version, format };
}

export interface UploadCandidate {
  packageName: string;
  version: string;
  fileName: string;
  format: LibraryFormat;
  sizeBytes: number;
}

/** The server's rules for an upload (docs/api.md, Libraries), as `details` with the server's paths. */
export function checkUpload(c: UploadCandidate, maxBytes: number): ErrorDetail[] {
  const out: ErrorDetail[] = [];
  if (!PACKAGE_PATTERN.test(c.packageName)) {
    out.push({ path: 'package', message: 'lower case letters, digits, ".", "_" and "-", optionally with an @scope/ prefix' });
  }
  if (!VERSION_PATTERN.test(c.version)) out.push({ path: 'version', message: 'must look like 1.2.3 or 1.2.3-beta.1' });
  if (!FILE_PATTERN.test(c.fileName) || c.fileName.includes('..')) {
    out.push({ path: 'file', message: 'letters, digits, ".", "_" and "-" only, starting with a letter or digit, no ".."' });
  } else if (!extensionMatches(c.fileName, c.format)) {
    out.push({ path: 'file', message: c.format === 'CSS' ? 'a CSS library must end with .css'
      : c.format === 'UMD' ? 'a UMD library must end with .js' : 'an ES module must end with .js or .mjs' });
  }
  if (c.sizeBytes <= 0) out.push({ path: 'body', message: 'the file is empty' });
  else if (c.sizeBytes > maxBytes) out.push({ path: 'body', message: `the file is larger than ${formatBytes(maxBytes)}` });
  return out;
}

export function extensionMatches(fileName: string, format: LibraryFormat): boolean {
  switch (format) {
    case 'ESM': return fileName.endsWith('.js') || fileName.endsWith('.mjs');
    case 'UMD': return fileName.endsWith('.js');
    case 'CSS': return fileName.endsWith('.css');
  }
}

/** The server rejects bodies that are not valid UTF-8 or contain a NUL byte; check before uploading. */
export function checkContent(bytes: Uint8Array): ErrorDetail[] {
  if (bytes.includes(0)) return [{ path: 'body', message: 'the file contains a NUL byte (is it a binary file?)' }];
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return [{ path: 'body', message: 'the file is not valid UTF-8 text' }];
  }
  return [];
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / 1024 / 1024).toFixed(1)} MiB`;
}

/** A JavaScript identifier for an import line: `echarts` → `echarts`, `@scope/date-fns` → `dateFns`. */
export function identifierFor(packageName: string): string {
  const last = packageName.split('/').pop() ?? packageName;
  const camel = last.replace(/[^A-Za-z0-9]+([A-Za-z0-9])/g, (_m, c: string) => c.toUpperCase()).replace(/[^A-Za-z0-9_$]/g, '');
  const id = /^[0-9]/.test(camel) ? `_${camel}` : camel;
  return id || 'lib';
}

export function importLine(packageName: string): string {
  return `import * as ${identifierFor(packageName)} from '${packageName}';`;
}
