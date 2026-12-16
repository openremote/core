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

import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.ArrayList;
import java.util.List;
import org.viewstudio.testing.TestCase;
import org.viewstudio.web.ImportMaps.ImportMap;
import org.viewstudio.web.ImportMaps.LibraryRef;

public class ImportMapsTest extends TestCase {

  private static LibraryRef esm(String pkg, String version) {
    return new LibraryRef(pkg, version, "ESM", "index.js");
  }

  private static LibraryRef css(String pkg, String version) {
    return new LibraryRef(pkg, version, "CSS", "style.css");
  }

  private static LibraryRef umd(String pkg, String version) {
    return new LibraryRef(pkg, version, "UMD", "bundle.umd.js");
  }

  public void testEmptyMapHasAllThreeObjects() {
    ObjectNode json = ImportMaps.build("master", List.of()).toJson();
    assertEquals(
        "{\"imports\":{},\"styles\":{},\"scripts\":{}}", json.toString(), "imports, styles and scripts always present");
  }

  public void testHighestVersionNumericAndPreRelease() {
    ImportMap map =
        ImportMaps.build(
            "master",
            List.of(esm("lib", "1.10.0-beta.1"), esm("lib", "1.2.0"), esm("lib", "1.10.0"), esm("lib", "1.9.9")));
    String base = "/api/master/view-studio/libs/lib/";
    assertEquals(base + "1.10.0/index.js", map.imports().get("lib"), "1.10.0 beats 1.9.9, 1.2.0 and its beta");
    for (String v : List.of("1.10.0-beta.1", "1.2.0", "1.10.0", "1.9.9")) {
      assertEquals(base + v + "/index.js", map.imports().get("lib@" + v), "versioned key " + v);
    }
    assertEquals("1.10.0", map.resolveModule("lib").orElseThrow().version(), "bare name resolves to highest");
    assertEquals("1.2.0", map.resolveModule("lib@1.2.0").orElseThrow().version(), "exact key");
    assertTrue(map.resolveModule("lib@3.0.0").isEmpty(), "unknown version");
    assertTrue(map.resolveModule("lib/sub").isEmpty(), "subpaths are not mapped");
  }

  /** The import map read through a target realm has URLs on the path realm that name the target realm. */
  public void testUrlsOfATargetRealmCarryTheParameter() {
    List<LibraryRef> libs = List.of(esm("@acme/charts", "1.0.0"), css("leaflet", "1.9.4"), umd("old", "1.0.0"));
    ImportMap map = ImportMaps.build(new RequestRealm("master", "plant-2"), libs);
    assertEquals(
        "/api/master/view-studio/libs/%40acme%2Fcharts/1.0.0/index.js?targetRealm=plant-2",
        map.imports().get("@acme/charts"),
        "ESM url");
    assertEquals(
        "/api/master/view-studio/libs/leaflet/1.9.4/style.css?targetRealm=plant-2", map.styles().get("leaflet@1.9.4"),
        "CSS url");
    assertEquals(
        "/api/master/view-studio/libs/old/1.0.0/bundle.umd.js?targetRealm=plant-2", map.scripts().get("old"), "UMD url");
    ImportMap same = ImportMaps.build(new RequestRealm("master", "master"), libs);
    assertEquals(
        "/api/master/view-studio/libs/leaflet/1.9.4/style.css", same.styles().get("leaflet"), "no parameter on the own realm");
    assertFalse(map.etag().equals(same.etag()), "the tag differs with the target realm");
    assertEquals(ImportMaps.build("master", libs).toJson(), same.toJson(), "build(realm) is build(RequestRealm.of(realm))");
  }

  public void testPreReleaseOnly() {
    ImportMap map = ImportMaps.build("r", List.of(esm("x", "2.0.0-rc.1"), esm("x", "2.0.0-beta.2")));
    assertEquals("2.0.0-rc.1", map.resolveModule("x").orElseThrow().version(), "highest pre-release wins");
  }

  public void testStylesAreSeparateAndNotModules() {
    ImportMap map = ImportMaps.build("master", List.of(css("leaflet", "1.9.4"), esm("echarts", "5.5.0")));
    assertEquals("/api/master/view-studio/libs/leaflet/1.9.4/style.css", map.styles().get("leaflet"), "bare css");
    assertEquals(map.styles().get("leaflet"), map.styles().get("leaflet@1.9.4"), "versioned css");
    assertFalse(map.imports().containsKey("leaflet"), "css not under imports");
    assertTrue(map.resolveModule("leaflet").isEmpty(), "a module cannot import a css library");
    assertFalse(map.styles().containsKey("echarts"), "esm not under styles");
  }

  public void testScriptsHoldUmdOnlyAndAreNotModules() {
    ImportMap map =
        ImportMaps.build(
            "master",
            List.of(umd("chartjs", "4.4.0"), umd("chartjs", "4.10.0"), esm("echarts", "5.5.0"), umd("echarts", "6.0.0")));
    String base = "/api/master/view-studio/libs/chartjs/";
    assertEquals(base + "4.10.0/bundle.umd.js", map.scripts().get("chartjs"), "bare UMD name, highest version");
    assertEquals(base + "4.4.0/bundle.umd.js", map.scripts().get("chartjs@4.4.0"), "versioned UMD key");
    assertFalse(map.imports().containsKey("chartjs"), "UMD not under imports");
    assertTrue(map.resolveModule("chartjs").isEmpty(), "a UMD-only package does not satisfy a bare import");
    assertTrue(map.resolveModule("chartjs@4.4.0").isEmpty(), "nor a versioned import");
    // Per format highest version: the ESM 5.5.0 stays the module even though a UMD 6.0.0 exists.
    assertEquals("5.5.0", map.resolveModule("echarts").orElseThrow().version(), "ESM resolves, UMD ignored");
    assertEquals(
        "/api/master/view-studio/libs/echarts/6.0.0/bundle.umd.js", map.scripts().get("echarts"), "UMD of the same package");
    assertFalse(map.imports().containsKey("echarts@6.0.0"), "UMD version not under imports");
    assertFalse(map.styles().containsKey("chartjs"), "UMD not under styles");
    List<String> members = new ArrayList<>();
    map.toJson().fieldNames().forEachRemaining(members::add);
    assertEquals(List.of("imports", "styles", "scripts"), members, "member order of importmap.json");
  }

  public void testScopedPackageIsOneEncodedSegment() {
    ImportMap map = ImportMaps.build("master", List.of(esm("@acme/charts", "1.0.0")));
    assertEquals(
        "/api/master/view-studio/libs/%40acme%2Fcharts/1.0.0/index.js",
        map.imports().get("@acme/charts"),
        "package as one encoded segment");
    assertTrue(map.resolveModule("@acme/charts@1.0.0").isPresent(), "versioned scoped key");
  }

  public void testEncodeSegment() {
    assertEquals("abc-1.2_~", ImportMaps.encodeSegment("abc-1.2_~"), "unreserved kept");
    assertEquals("%40s%2Fn", ImportMaps.encodeSegment("@s/n"), "at sign and slash");
    assertEquals("a%20b%25", ImportMaps.encodeSegment("a b%"), "space and percent");
    assertEquals("%C3%BC", ImportMaps.encodeSegment("ü"), "UTF-8 bytes, upper case hex");
  }

  public void testEtagDependsOnTheSetOnly() {
    List<LibraryRef> a = new ArrayList<>(List.of(esm("a", "1.0.0"), esm("b", "2.0.0")));
    List<LibraryRef> b = new ArrayList<>(List.of(esm("b", "2.0.0"), esm("a", "1.0.0")));
    String tagA = ImportMaps.build("master", a).etag();
    assertEquals(tagA, ImportMaps.build("master", b).etag(), "order of rows does not matter");
    assertTrue(tagA.startsWith("\"") && tagA.endsWith("\"") && tagA.length() == 66, "strong sha256 tag " + tagA);
    a.add(esm("c", "1.0.0"));
    assertFalse(tagA.equals(ImportMaps.build("master", a).etag()), "a new library changes the tag");
    assertFalse(tagA.equals(ImportMaps.build("other", b).etag()), "another realm has another tag");
  }

  public void testListOrder() {
    List<LibraryRef> rows =
        new ArrayList<>(
            List.of(esm("b", "1.0.0"), esm("a", "1.2.0"), esm("a", "1.10.0"), esm("a", "1.10.0-beta.1")));
    rows.sort(ImportMaps.LIST_ORDER);
    assertEquals(
        List.of("a@1.10.0", "a@1.10.0-beta.1", "a@1.2.0", "b@1.0.0"),
        rows.stream().map(LibraryRef::key).toList(),
        "package ascending, version descending (numeric)");
  }

  public void testInvalidStoredVersionIsSkipped() {
    ImportMap map = ImportMaps.build("r", List.of(esm("x", "not-a-version"), esm("x", "1.0.0")));
    assertEquals("1.0.0", map.resolveModule("x").orElseThrow().version(), "valid version used");
    assertFalse(map.imports().containsKey("x@not-a-version"), "invalid row skipped");
  }
}
