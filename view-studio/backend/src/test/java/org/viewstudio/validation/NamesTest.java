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

import java.util.function.Predicate;
import org.viewstudio.testing.TestCase;

public class NamesTest extends TestCase {

  private void accept(Predicate<String> p, String what, String... values) {
    for (String v : values) {
      assertTrue(p.test(v), what + " accepts '" + v + "'");
    }
  }

  private void reject(Predicate<String> p, String what, String... values) {
    for (String v : values) {
      assertFalse(p.test(v), what + " rejects '" + v + "'");
    }
  }

  public void testWidgetAndViewNames() {
    // ^[a-z][a-z0-9-]{2,62}$ : 3 to 63 characters
    accept(Names::isWidgetName, "widget", "abc", "line-chart", "a1-", "a" + "b".repeat(62));
    reject(
        Names::isWidgetName, "widget",
        "ab", "Abc", "1abc", "-abc", "a_b", "a.b", "a" + "b".repeat(63), "abc\n", "", null, "lineChart");
    accept(Names::isViewName, "view", "machine-overview");
    reject(Names::isViewName, "view", "Machine");
  }

  public void testNodeIds() {
    // ^[a-zA-Z][a-zA-Z0-9_-]{0,62}$
    accept(Names::isNodeId, "node id", "a", "root", "Btn_1-x", "A" + "b".repeat(62));
    reject(Names::isNodeId, "node id", "1a", "_a", "-a", "a.b", "a b", "A" + "b".repeat(63), "", null);
  }

  public void testPropertyAndParameterNames() {
    // ^[a-zA-Z][a-zA-Z0-9]{0,62}$
    accept(Names::isPropertyName, "property", "title", "a1", "A", "selectedRow");
    reject(Names::isPropertyName, "property", "my-prop", "my_prop", "1a", "", "a" + "b".repeat(63));
    accept(Names::isParameterName, "parameter", "assetId", "x");
    reject(Names::isParameterName, "parameter", "asset-id", "asset id", "9");
  }

  public void testEventServiceAndDataSourceNames() {
    // ^[A-Z][A-Za-z0-9]{0,62}$
    accept(Names::isEventName, "event", "Clicked", "A", "RowSelected2");
    reject(Names::isEventName, "event", "clicked", "Click-ed", "Click_ed", "", "A" + "b".repeat(63));
    accept(Names::isServiceName, "service", "Refresh", "ResetZoom", "Execute");
    reject(Names::isServiceName, "service", "refresh", "Reset-Zoom", "", null);
    accept(Names::isDataSourceKey, "data source key", "MachinesQuery", "ds_1", "A" + "b".repeat(62));
    reject(Names::isDataSourceKey, "data source key", "ds-1", "1ds", "_ds", "a.b", "A" + "b".repeat(63), "", null);
  }

  public void testIcons() {
    // ^[a-z0-9-]{1,60}$
    accept(Names::isIcon, "icon", "chart-line", "a", "1", "-".repeat(60));
    reject(Names::isIcon, "icon", "Chart", "chart_line", "", "a".repeat(61));
  }

  public void testPackageNames() {
    // ^(@[a-z0-9][a-z0-9._-]{0,63}/)?[a-z0-9][a-z0-9._-]{0,127}$
    accept(
        Names::isPackageName, "package",
        "echarts", "@scope/name", "lodash.debounce", "a", "@a/b", "@" + "s".repeat(64) + "/" + "n".repeat(128));
    reject(
        Names::isPackageName, "package",
        "Echarts", "@scope", "@/name", "@scope/name/extra", "-x", "_x", ".x", "@" + "s".repeat(65) + "/n",
        "n".repeat(129), "echarts@5", "", null);
  }

  public void testVersions() {
    // ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]{1,32})?$ and at most 64 characters
    accept(Names::isVersion, "version", "1.0.0", "10.20.30", "1.0.0-beta.1", "1.0.0-rc-1", "0.0.0-" + "a".repeat(32));
    reject(
        Names::isVersion, "version",
        "1.0", "v1.0.0", "1.0.0-", "1.0.0+build", "1.0.0-" + "a".repeat(33), "1.0.0-beta_1", "", null);
    String longest = "1".repeat(60) + ".0.0";
    assertEquals(64, longest.length(), "64 characters");
    assertTrue(Names.isVersion(longest), "64 characters fit the column");
    String tooLong = "1".repeat(61) + ".0.0";
    assertTrue(Names.VERSION.matcher(tooLong).matches(), "pattern alone allows long numbers");
    assertFalse(Names.isVersion(tooLong), "but the column limit of 64 characters applies");
  }

  public void testLibraryFileNames() {
    // ^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$, no "..", ending in .js, .mjs or .css
    accept(
        Names::isLibraryFileName, "file",
        "echarts.esm.min.js", "a.mjs", "style.css", "A_b-c.js", "x".repeat(252) + ".js");
    reject(
        Names::isLibraryFileName, "file",
        "../x.js", "a..js", ".hidden.js", "x.ts", "x.JS", "x", "a/b.js", "a\\b.js", "x".repeat(253) + ".js",
        "x.js\n", "", null);
  }

  public void testReservedNamesOfNewViewsAndMenus() {
    for (String reserved : new String[] {"menus", "run", "new"}) {
      String p = Names.newViewNameProblem(reserved);
      assertTrue(p != null && p.contains("reserved"), "view name " + reserved + " is reserved: " + p);
    }
    assertEquals(null, Names.newViewNameProblem("machine-overview"), "ordinary view name");
    assertEquals(null, Names.newViewNameProblem("news"), "only the exact names are reserved");
    assertTrue(Names.newViewNameProblem("Bad").contains("must match"), "pattern first");
    String m = Names.newMenuNameProblem("new");
    assertTrue(m != null && m.contains("reserved"), "menu name new is reserved: " + m);
    assertEquals(null, Names.newMenuNameProblem("menus"), "menus is a valid menu name");
    assertEquals(null, Names.newMenuNameProblem("main"), "ordinary menu name");
    assertTrue(Names.newMenuNameProblem("x").contains("must match"), "pattern");
    accept(Names::isMenuItemId, "item id", "i1", "A_b-9", "x".repeat(40));
    reject(Names::isMenuItemId, "item id", "a b", "a/b", "x".repeat(41), "", null);
  }
}
