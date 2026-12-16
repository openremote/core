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

package org.viewstudio.validation;

import java.util.List;
import org.viewstudio.testing.TestCase;
import org.viewstudio.validation.ImportScanner.Form;
import org.viewstudio.validation.ImportScanner.Kind;
import org.viewstudio.validation.ImportScanner.Specifier;

public class ImportScannerTest extends TestCase {

  private static List<String> values(String code) {
    return ImportScanner.scan(code).stream().map(Specifier::value).toList();
  }

  private static List<Form> forms(String code) {
    return ImportScanner.scan(code).stream().map(Specifier::form).toList();
  }

  public void testStaticImportForms() {
    assertEquals(List.of("echarts"), values("import * as echarts from 'echarts';"), "namespace");
    assertEquals(List.of("a"), values("import x from \"a\""), "default, double quotes");
    assertEquals(List.of("b"), values("import {x, y as z} from 'b';"), "named");
    assertEquals(List.of("c"), values("import d, {e} from 'c'"), "default plus named");
    assertEquals(List.of("f"), values("import d, * as ns from 'f'"), "default plus namespace");
    assertEquals(List.of("g"), values("import {\n  a,\n  b as c,\n} from\n  'g';"), "multi-line");
    assertEquals(List.of("h"), values("import {\"string name\" as s} from 'h'"), "string export name");
    assertEquals(List.of("j"), values("import data from 'j' with { type: 'json' };"), "import attributes");
    assertEquals(List.of(Form.STATIC), forms("import x from 'a'"), "form");
  }

  public void testSideEffectImport() {
    assertEquals(List.of("polyfill"), values("import 'polyfill';"), "side effect");
    assertEquals(List.of(Form.SIDE_EFFECT), forms("import \"polyfill\""), "form");
  }

  public void testExportFrom() {
    assertEquals(List.of("a"), values("export * from 'a';"), "export star");
    assertEquals(List.of("b"), values("export * as ns from 'b';"), "export star as");
    assertEquals(List.of("c"), values("export { x, y as z } from 'c';"), "export list from");
    assertEquals(List.of("d"), values("export { default } from 'd';"), "re-export default");
    assertEquals(List.of(), values("export { x, y };"), "export list without from");
    assertEquals(List.of(), values("export const from = 'x';"), "export of a const named from");
    assertEquals(List.of(Form.EXPORT_FROM), forms("export * from 'a'"), "form");
  }

  public void testDynamicImport() {
    assertEquals(List.of("lazy"), values("const m = await import('lazy');"), "string argument");
    assertEquals(List.of("tpl"), values("import(`tpl`).then(m => m)"), "template without substitution");
    assertEquals(List.of("opt"), values("import('opt', { with: { type: 'json' } })"), "with options");
    assertEquals(List.of(), values("import(`mod-${name}`)"), "template with substitution");
    assertEquals(List.of(), values("import(name)"), "computed argument");
    assertEquals(List.of(), values("import('a' + b)"), "expression argument");
    assertEquals(List.of(Form.DYNAMIC), forms("import('x')"), "form");
  }

  public void testNotImports() {
    assertEquals(List.of(), values("const u = import.meta.url;"), "import.meta");
    assertEquals(List.of(), values("loader.import('x'); obj.export * from 'y'"), "member access");
    assertEquals(List.of(), values("const o = { import: 'x', export: 'y' };"), "object keys");
    assertEquals(List.of(), values("class A { import() { return 1; } }"), "method named import");
  }

  public void testCommentsAreIgnored() {
    assertEquals(List.of(), values("// import x from 'a';"), "line comment");
    assertEquals(List.of(), values("/* import x from 'a'; */"), "block comment");
    assertEquals(List.of(), values("/*\n * import 'a';\n * export * from 'b';\n */"), "multi-line block comment");
    assertEquals(List.of("real"), values("/* import 'fake' */ import 'real'; // import 'also-fake'"), "mixed");
    assertEquals(List.of("x"), values("#!/usr/bin/env node\nimport 'x';"), "hashbang line");
    assertEquals(List.of("y"), values("const s = 'http://host'; import 'y';"), "// inside a string is no comment");
  }

  public void testStringsAndTemplatesAreIgnored() {
    assertEquals(List.of(), values("const s = \"import x from 'a'\";"), "double quoted string");
    assertEquals(List.of(), values("const s = 'import(\"a\")';"), "single quoted string");
    assertEquals(List.of(), values("const s = `\nimport x from 'a';\n`;"), "template text");
    assertEquals(List.of("inner"), values("const s = `${await import('inner')}`;"), "code inside substitution");
    assertEquals(
        List.of("after"), values("const s = `a${ {k: `b${1}`}.k }c`; import 'after';"), "nested templates");
    assertEquals(List.of("after"), values("const s = 'it\\'s import \"x\"'; import 'after';"), "escaped quote");
  }

  public void testRegexLiterals() {
    assertEquals(List.of(), values("const re = /import('x')/;"), "regex body");
    assertEquals(List.of("y"), values("const re = /'/g; import 'y';"), "quote inside regex");
    assertEquals(List.of("z"), values("const re = /[/']/; import 'z';"), "slash and quote in class");
    assertEquals(List.of("w"), values("const a = b / c / d; import 'w';"), "division");
    assertEquals(List.of("v"), values("return /a/.test(s) && x; import 'v';"), "regex after return");
  }

  public void testUnterminatedLiteralEndsAtLineEnd() {
    assertEquals(List.of("dep"), values("const s = 'broken\nimport 'dep';"), "unterminated string");
    assertEquals(List.of("dep"), values("const r = /broken\nimport 'dep';"), "unterminated regex");
  }

  public void testEscapesInSpecifier() {
    assertEquals(List.of("echarts"), values("import 'ech\\x61rts';"), "hex escape");
    assertEquals(List.of("echarts"), values("import 'ech\\u0061rts';"), "unicode escape");
    assertEquals(List.of("echarts"), values("import 'ech\\u{61}rts';"), "code point escape");
  }

  public void testLineNumbersAndOrder() {
    List<Specifier> s =
        ImportScanner.scan("import 'a';\n/* two\nlines */\nimport b from './b.js';\n\nconst c = import('https://x/c.js');");
    assertEquals(3, s.size(), "three specifiers");
    assertEquals(new Specifier("a", Kind.BARE, Form.SIDE_EFFECT, 1), s.get(0), "first");
    assertEquals(new Specifier("./b.js", Kind.RELATIVE, Form.STATIC, 4), s.get(1), "second");
    assertEquals(new Specifier("https://x/c.js", Kind.URL, Form.DYNAMIC, 6), s.get(2), "third");
  }

  public void testClassification() {
    assertEquals(Kind.BARE, ImportScanner.classify("echarts"), "bare");
    assertEquals(Kind.BARE, ImportScanner.classify("@scope/pkg"), "scoped package");
    assertEquals(Kind.BARE, ImportScanner.classify("echarts/core"), "subpath (bare, resolution decides)");
    assertEquals(Kind.BARE, ImportScanner.classify("echarts@5.5.0"), "versioned key");
    assertEquals(Kind.RELATIVE, ImportScanner.classify("./x.js"), "./");
    assertEquals(Kind.RELATIVE, ImportScanner.classify("../x.js"), "../");
    assertEquals(Kind.RELATIVE, ImportScanner.classify(".."), "..");
    assertEquals(Kind.ABSOLUTE, ImportScanner.classify("/api/x.js"), "absolute");
    assertEquals(Kind.URL, ImportScanner.classify("//cdn.example/x.js"), "protocol relative");
    assertEquals(Kind.URL, ImportScanner.classify("https://cdn.example/x.js"), "https");
    assertEquals(Kind.URL, ImportScanner.classify("http://cdn.example/x.js"), "http");
    assertEquals(Kind.URL, ImportScanner.classify("data:text/javascript,export default 1"), "data");
    assertEquals(Kind.URL, ImportScanner.classify("blob:https://x/uuid"), "blob");
    assertEquals(Kind.URL, ImportScanner.classify("node:fs"), "other scheme");
    assertEquals(
        List.of(Kind.BARE), ImportScanner.scan("import x from '@scope/pkg';").stream().map(Specifier::kind).toList(),
        "scoped package in code");
  }

  public void testDefaultExport() {
    assertTrue(ImportScanner.hasDefaultExport("export default class W {}"), "export default class");
    assertTrue(ImportScanner.hasDefaultExport("class W {}\nexport { W as default };"), "export list as default");
    assertTrue(ImportScanner.hasDefaultExport("export { default } from 'x';"), "re-exported default");
    assertFalse(ImportScanner.hasDefaultExport("// export default class W {}"), "in comment");
    assertFalse(ImportScanner.hasDefaultExport("const s = 'export default 1';"), "in string");
    assertFalse(ImportScanner.hasDefaultExport("export const x = 1;"), "named export only");
    assertFalse(ImportScanner.hasDefaultExport("export { W as Widget };"), "renamed but not default");
    assertFalse(ImportScanner.hasDefaultExport(""), "empty code");
  }

  public void testManifestExport() {
    assertTrue(ImportScanner.hasManifestExport("export const manifest = {};"), "export const");
    assertTrue(ImportScanner.hasManifestExport("const manifest = {};\nexport { manifest };"), "export list");
    assertTrue(ImportScanner.hasManifestExport("const m = {}; export { x, m as manifest };"), "renamed");
    assertFalse(ImportScanner.hasManifestExport("export { manifest as other };"), "renamed away");
    assertFalse(ImportScanner.hasManifestExport("export let manifest = {};"), "let (strict)");
    assertFalse(ImportScanner.hasManifestExport("export { manifest } from './m.js';"), "re-export (strict)");
    assertFalse(ImportScanner.hasManifestExport("/* export const manifest = {} */"), "in comment");
    assertFalse(ImportScanner.hasManifestExport("const manifest = {};"), "not exported");
    assertFalse(ImportScanner.hasManifestExport("export const manifestVersion = 1;"), "other name");
  }

  public void testArchitectureWidgetExample() {
    // The widget skeleton of docs/widgets.md.
    String code =
        """
        import * as echarts from 'echarts';            // resolved through the import map

        export const manifest = { /* see schema below */ };

        export default class LineChartWidget {
          mount(root, ctx) {}                           // root: ShadowRoot (runtime) or sandbox document body (IDE)
          update(changed, props, ctx) {}                // changed: array of property names
          invoke(action, args, ctx) {}                  // optional
          destroy() {}                                  // must release observers, timers, chart instances
        }
        """;
    assertEquals(List.of(new Specifier("echarts", Kind.BARE, Form.STATIC, 1)), ImportScanner.scan(code), "imports");
    assertTrue(ImportScanner.hasDefaultExport(code), "default export");
    assertTrue(ImportScanner.hasManifestExport(code), "manifest export");
  }

  public void testTranslationKeys() {
    String code =
        """
        // ctx.t('in.comment') is a comment
        const s = "ctx.t('in.string')";
        export default class W {
          mount(root, ctx) {
            root.title = ctx.t('a.title', 'Title') + ctx.t("b.text") + this.ctx.t(`c.tpl`) + ctx?.t('d.opt');
            ctx.t('a.title');                    // once
            ctx.t(key); ctx.t('e.' + n); ctx.t(`f.${n}`); t('g.bare'); ctx['t']('h.index');
            ctx.t('bad key'); ctx.text('i.other'); ctx.t ( 'j.spaced' , 'x' );
          }
        }
        """;
    assertEquals(List.of("a.title", "b.text", "c.tpl", "d.opt", "j.spaced"), ImportScanner.translationKeys(code), "keys");
    assertEquals(List.of(), ImportScanner.translationKeys(null), "null");
    assertEquals(List.of(), ImportScanner.translationKeys("ctx.t('unterminated"), "unterminated");
  }
}
