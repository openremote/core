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
import {
  LibraryCache, ModuleImportError, ModuleLoader, collectLibrarySources, classifySpecifier, hasDefaultExport,
  hasManifestExport, rewriteSpecifiers, scanSpecifiers, scanUseStyle, staticSources, type LoaderEnvironment,
} from '../src/core/loader.js';

const FOUR_FORMS = [
  "import * as echarts from 'echarts';",
  "import 'side-effect';",
  "export { a, b as c } from \"lib-export\";",
  "const later = await import('lazy');",
].join('\n');

describe('scanSpecifiers', () => {
  it('finds the four import forms with their kind and line', () => {
    const found = scanSpecifiers(FOUR_FORMS).map((s) => [s.value, s.form, s.line]);
    expect(found).toEqual([
      ['echarts', 'static', 1],
      ['side-effect', 'side-effect', 2],
      ['lib-export', 'export-from', 3],
      ['lazy', 'dynamic', 4],
    ]);
  });

  it('handles default + named clauses, export * and export * as ns', () => {
    const code = "import a, { b, c as d } from 'm1';\nexport * from 'm2';\nexport * as ns from 'm3';\nimport x, * as y from 'm4';";
    expect(scanSpecifiers(code).map((s) => s.value)).toEqual(['m1', 'm2', 'm3', 'm4']);
  });

  it('ignores imports inside comments, strings, templates and regexes', () => {
    const code = [
      "// import a from 'in-line-comment';",
      "/* import b from 'in-block-comment'; */",
      "const s = \"import c from 'in-string'\";",
      "const t = `import d from 'in-template'`;",
      "const r = /import e from 'in-regex'/;",
      "obj.import('member');",
      "import real from 'real';",
    ].join('\n');
    expect(scanSpecifiers(code).map((s) => s.value)).toEqual(['real']);
  });

  it('accepts a dynamic import with a template literal without substitutions only', () => {
    const code = "import(`a`); import(`b${x}`); import(name);";
    expect(scanSpecifiers(code).map((s) => s.value)).toEqual(['a']);
  });

  it('classifies specifiers', () => {
    expect(classifySpecifier('echarts')).toBe('bare');
    expect(classifySpecifier('@scope/pkg')).toBe('bare');
    expect(classifySpecifier('./x.js')).toBe('relative');
    expect(classifySpecifier('../x.js')).toBe('relative');
    expect(classifySpecifier('/x.js')).toBe('absolute');
    expect(classifySpecifier('https://cdn/x.js')).toBe('url');
    expect(classifySpecifier('//cdn/x.js')).toBe('url');
    expect(classifySpecifier('data:text/javascript,1')).toBe('url');
  });
});

describe('rewriteSpecifiers', () => {
  const resolve = (bare: string): string | undefined => (bare === 'unknown' ? undefined : `blob:x/${bare}`);

  it('rewrites all four forms and leaves every other byte identical', () => {
    const code = `// header comment\n${FOUR_FORMS}\nconst keep = 'import z from "echarts"';\n`;
    const result = rewriteSpecifiers(code, resolve);
    expect(result.problems).toEqual([]);
    expect(result.used).toEqual(['echarts', 'side-effect', 'lib-export', 'lazy']);
    expect(result.code).toBe(code
      .replace("'echarts';", '"blob:x/echarts";')
      .replace("'side-effect'", '"blob:x/side-effect"')
      .replace('"lib-export"', '"blob:x/lib-export"')
      .replace("'lazy'", '"blob:x/lazy"'));
    // The string literal mentioning an import is untouched.
    expect(result.code).toContain(`'import z from "echarts"'`);
    expect(result.code.split('\n').length).toBe(code.split('\n').length);
  });

  it('reports unknown bare names and relative / URL imports and leaves them unchanged', () => {
    const code = "import a from 'unknown';\nimport b from './local.js';\nimport c from 'https://cdn.example/x.js';";
    const result = rewriteSpecifiers(code, resolve);
    expect(result.code).toBe(code);
    expect(result.problems.map((p) => [p.specifier, p.line])).toEqual([['unknown', 1], ['./local.js', 2], ['https://cdn.example/x.js', 3]]);
  });

  it('escapes the URL as a JSON string', () => {
    const result = rewriteSpecifiers("import 'q';", () => 'blob:a"b');
    expect(result.code).toBe('import "blob:a\\"b";');
  });
});

describe('export checks', () => {
  it('detects default exports like the server', () => {
    expect(hasDefaultExport('export default class A {}')).toBe(true);
    expect(hasDefaultExport('class A {}\nexport { A as default };')).toBe(true);
    expect(hasDefaultExport('// export default x\nconst y = 1;')).toBe(false);
  });

  it('detects the manifest export, not a re-export', () => {
    expect(hasManifestExport('export const manifest = {};')).toBe(true);
    expect(hasManifestExport('const manifest = {};\nexport { manifest };')).toBe(true);
    expect(hasManifestExport("export { manifest } from 'x';")).toBe(false);
    expect(hasManifestExport("const s = 'export const manifest = 1';")).toBe(false);
  });

  it('finds useStyle names', () => {
    expect(scanUseStyle("ctx.useStyle('leaflet'); ctx.useStyle(name); useStyle(\"a\")")).toEqual(['leaflet', 'a']);
  });
});

function fakeEnv(): LoaderEnvironment & { blobs: Map<string, string>; revoked: string[] } {
  const blobs = new Map<string, string>();
  const revoked: string[] = [];
  let n = 0;
  return {
    blobs,
    revoked,
    createObjectUrl: (text) => {
      const url = `blob:test/${++n}`;
      blobs.set(url, text);
      return url;
    },
    revokeObjectUrl: (url) => { revoked.push(url); },
    importModule: (url) => Promise.resolve({ url, text: blobs.get(url) }),
    runClassicScript: () => Promise.resolve(),
    createStyleSheet: () => undefined,
  };
}

describe('ModuleLoader', () => {
  it('rewrites libraries recursively and imports the widget from a blob URL', async () => {
    const env = fakeEnv();
    const loader = new ModuleLoader(staticSources({
      imports: { a: "import * as b from 'b';\nexport const A = b.B;", b: 'export const B = 1;' },
      styles: {}, scripts: {},
    }), env);
    const ns = await loader.importWidget("import { A } from 'a';\nexport default class W {}") as { url: string; text: string };
    const aUrl = [...env.blobs].find(([, text]) => text.includes('export const A'))?.[0];
    const bUrl = [...env.blobs].find(([, text]) => text === 'export const B = 1;')?.[0];
    expect(bUrl).toBeDefined();
    expect(env.blobs.get(aUrl as string)).toBe(`import * as b from ${JSON.stringify(bUrl)};\nexport const A = b.B;`);
    expect(ns.text).toBe(`import { A } from ${JSON.stringify(aUrl)};\nexport default class W {}`);
    // The widget module URL is revoked after the import, the libraries stay.
    expect(env.revoked).toEqual([ns.url]);
  });

  it('reports a cycle between libraries', async () => {
    const loader = new ModuleLoader(staticSources({
      imports: { a: "import 'b';", b: "import 'a';" }, styles: {}, scripts: {},
    }), fakeEnv());
    const error = await loader.importWidget("import 'a';").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ModuleImportError);
    expect((error as ModuleImportError).message).toMatch(/cycle/i);
  });

  it('reports every unknown or forbidden import with its line', async () => {
    const loader = new ModuleLoader(staticSources({ imports: {}, styles: {}, scripts: {} }), fakeEnv());
    const error = await loader.importWidget("import 'nope';\nimport './rel.js';").catch((e: unknown) => e) as ModuleImportError;
    expect(error.problems.map((p) => [p.specifier, p.line])).toEqual([['nope', 1], ['./rel.js', 2]]);
  });

  it('keeps the blob URL of an unchanged library after a provider change', async () => {
    const env = fakeEnv();
    const sources = { imports: { a: 'export const A = 1;' }, styles: {}, scripts: {} };
    const loader = new ModuleLoader(staticSources(sources), env);
    const first = await loader.libraryUrl('a');
    loader.setProvider(staticSources({ ...sources }));
    expect(await loader.libraryUrl('a')).toBe(first);
    loader.setProvider(staticSources({ imports: { a: 'export const A = 2;' }, styles: {}, scripts: {} }));
    expect(await loader.libraryUrl('a')).not.toBe(first);
  });
});

describe('LibraryCache and collectLibrarySources', () => {
  it('fetches once, revalidates with the ETag after markStale and keeps the text on 304', async () => {
    const calls: Array<[string, string | undefined]> = [];
    const cache = new LibraryCache((url, etag) => {
      calls.push([url, etag]);
      return Promise.resolve(etag ? { status: 304, text: '', etag } : { status: 200, text: 'export const X = 1;', etag: '"v1"' });
    });
    expect(await cache.get('/lib/x.js')).toBe('export const X = 1;');
    expect(await cache.get('/lib/x.js')).toBe('export const X = 1;');
    expect(calls).toEqual([['/lib/x.js', undefined]]);
    cache.markStale();
    expect(await cache.get('/lib/x.js')).toBe('export const X = 1;');
    expect(calls).toEqual([['/lib/x.js', undefined], ['/lib/x.js', '"v1"']]);
  });

  it('collects transitive ESM imports, useStyle CSS and unversioned UMD names', async () => {
    const files: Record<string, string> = {
      'https://h/lib/a.js': "import 'b';\nexport const A = 1;",
      'https://h/lib/b.js': 'export const B = 1;',
      'https://h/lib/s.css': '.x{}',
      'https://h/lib/u.js': 'window.U = 1;',
    };
    const cache = new LibraryCache((url) => Promise.resolve({ status: 200, text: files[url] ?? '', etag: undefined }));
    const map = {
      imports: { a: '/lib/a.js', 'a@1.0.0': '/lib/a.js', b: '/lib/b.js', unused: '/lib/unused.js' },
      styles: { s: '/lib/s.css' },
      scripts: { u: '/lib/u.js', 'u@1.0.0': '/lib/u.js' },
    };
    const out = await collectLibrarySources("import 'a';\nctx.useStyle('s');", map, cache, (p) => `https://h${p}`);
    expect(Object.keys(out.imports).sort()).toEqual(['a', 'b']);
    expect(out.styles).toEqual({ s: '.x{}' });
    expect(Object.keys(out.scripts)).toEqual(['u']);
  });
});
