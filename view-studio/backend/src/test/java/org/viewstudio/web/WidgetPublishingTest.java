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

package org.viewstudio.web;

import java.util.List;
import org.viewstudio.testing.TestCase;
import org.viewstudio.web.ImportMaps.ImportMap;
import org.viewstudio.web.ImportMaps.LibraryRef;

public class WidgetPublishingTest extends TestCase {

  private static final ImportMap MAP =
      ImportMaps.build(
          "master",
          List.of(
              new LibraryRef("echarts", "5.5.0", "ESM", "echarts.js"),
              new LibraryRef("echarts", "5.4.0", "ESM", "echarts.js"),
              new LibraryRef("@acme/util", "1.0.0", "ESM", "util.mjs"),
              new LibraryRef("leaflet", "1.9.4", "CSS", "leaflet.css"),
              new LibraryRef("chartjs", "4.4.0", "UMD", "chart.umd.js")));

  private static final String BODY = "export const manifest = {};\nexport default class W {}\n";

  private static WidgetPublishing.Outcome check(String code) {
    return WidgetPublishing.check(code, MAP);
  }

  public void testValidWidgetWithDependencies() {
    WidgetPublishing.Outcome o =
        check(
            "import * as echarts from 'echarts';\n"
                + "import { x } from '@acme/util';\n"
                + "import 'echarts@5.4.0';\n"
                + "const later = () => import('echarts');\n"
                + BODY);
    assertValid(o.problems(), "valid");
    assertTrue(o.isValid(), "isValid");
    assertEquals(
        List.of("@acme/util@1.0.0", "echarts@5.4.0", "echarts@5.5.0"),
        o.dependencies(),
        "sorted, distinct, bare name resolved to the highest version");
  }

  public void testNoImportsNoDependencies() {
    WidgetPublishing.Outcome o = check(BODY);
    assertValid(o.problems(), "valid");
    assertEquals(List.of(), o.dependencies(), "empty dependencies");
  }

  public void testBlankCode() {
    assertProblem(check("   \n").problems(), "code", "must not be blank");
    assertProblem(check(null).problems(), "code", "must not be blank");
  }

  public void testMissingExports() {
    assertProblem(check("export const manifest = {};\nclass W {}\n").problems(), "code", "no default export");
    assertProblem(check("const manifest = {};\nexport default class W {}\n").problems(), "code", "does not export manifest");
    assertValid(check("const manifest = {};\nexport { manifest };\nexport default class W {}\n").problems(), "export braces");
  }

  public void testRejectedSpecifiers() {
    for (String spec : List.of("./a.js", "../a.js", "/a.js", "https://x.example/a.js", "data:text/javascript,1", "blob:x")) {
      WidgetPublishing.Outcome o = check("import a from '" + spec + "';\n" + BODY);
      assertProblem(o.problems(), "code", "not allowed");
    }
  }

  public void testUnresolvedCssAndUmdImports() {
    assertProblem(check("import x from 'missing';\n" + BODY).problems(), "code", "line 1: 'missing' does not resolve");
    assertProblem(check("export * from 'missing';\n" + BODY).problems(), "code", "does not resolve");
    assertProblem(check("import 'leaflet';\n" + BODY).problems(), "code", "'leaflet' does not resolve");
    assertProblem(check("import 'echarts/core';\n" + BODY).problems(), "code", "does not resolve");
    // A package that only exists as UMD is a classic script, not a module.
    assertProblem(check("import Chart from 'chartjs';\n" + BODY).problems(), "code", "line 1: 'chartjs' does not resolve");
    assertProblem(check("import 'chartjs@4.4.0';\n" + BODY).problems(), "code", "'chartjs@4.4.0' does not resolve");
  }

  public void testCommentsAreIgnored() {
    WidgetPublishing.Outcome o = check("// import x from 'missing';\n/* import 'gone'; */\n" + BODY);
    assertValid(o.problems(), "imports in comments are not imports");
  }

  public void testLongSpecifierIsShortenedInTheMessage() {
    String spec = "x".repeat(500);
    WidgetPublishing.Outcome o = check("import a from '" + spec + "';\n" + BODY);
    assertTrue(o.problems().get(0).message().length() < 400, "message bounded: " + o.problems().get(0).message().length());
  }
}
