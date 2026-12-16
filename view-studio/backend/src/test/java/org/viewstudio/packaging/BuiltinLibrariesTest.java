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

package org.viewstudio.packaging;

import com.fasterxml.jackson.databind.JsonNode;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.packaging.DependencyScanner.Root;
import org.viewstudio.packaging.ImportPlanner.Mode;
import org.viewstudio.packaging.ImportPlanner.Plan;
import org.viewstudio.testing.TestCase;

/**
 * The libraries of built-in widgets in the closure, the export and the import (docs/packaging.md): a built-in is
 * never packed, but the libraries it is published against are, and the import syncs the built-ins in its transaction
 * so that a built-in waiting for an imported library is published before the views are.
 */
public class BuiltinLibrariesTest extends TestCase {

  private static final Root PAGE = new Root("view", "chart-page");
  private static final String ECHARTS = "echarts@5.5.0";

  private static Bundle.Library library(String pkg, String version, String body) {
    return new Bundle.Library(pkg, version, "ESM", pkg + ".esm.min.js", "text/javascript",
        body.getBytes(StandardCharsets.UTF_8));
  }

  private static void addLibrary(FakeRealm r, Bundle.Library l) {
    r.libraries.put(l.key(), l);
    r.libraryIds.put(l.key(), UUID.randomUUID());
  }

  /**
   * A source realm with {@code echarts@5.5.0}, the built-in {@code echarts-chart} published against it, a library that
   * nothing uses, and the published page {@code chart-page} with one chart.
   */
  private static FakeRealm source() {
    FakeRealm r = PackagingFixtures.empty("master");
    addLibrary(r, library("echarts", "5.5.0", "export default 55;\n"));
    addLibrary(r, library("unused", "1.0.0", "export default 0;\n"));
    r.shippedBuiltin("echarts-chart", true, List.of(ECHARTS));
    r.view("chart-page", "PAGE", PackagingFixtures.doc(PackagingFixtures.node("chart", "echarts-chart", null)), true);
    return r;
  }

  private static Bundle bundle(FakeRealm source, boolean deps) {
    Bundle b = ExportPlanner.plan(PackagingFixtures.request(deps, "used", PAGE), source, "t", PackagingFixtures.GENERATOR)
        .bundle();
    return BundleReader.read(BundleWriter.write(b), 2);
  }

  private static Plan plan(Bundle b, FakeRealm target, boolean admin) throws SQLException {
    return ImportPlanner.plan(b, target, PackagingFixtures.options(Mode.SKIP, admin, target.realm));
  }

  private static JsonNode requiredBuiltin(Plan p, String name) {
    for (JsonNode n : p.toJson(false).at("/requires/builtins")) {
      if (n.get("name").textValue().equals(name)) {
        return n;
      }
    }
    throw new AssertionError("no required built-in " + name);
  }

  private static Map<String, String> actions(Plan p) {
    Map<String, String> out = new TreeMap<>();
    p.items().forEach(i -> out.put(i.kind() + ":" + i.name(), i.action()));
    return out;
  }

  private static boolean hasWarning(Plan p, String fragment) {
    return p.problems().stream().anyMatch(x -> x.severity().equals("warning") && x.message().contains(fragment));
  }

  private static boolean publishes(Plan p, String view) {
    for (JsonNode i : p.toJson(false).get("items")) {
      if (i.get("kind").textValue().equals("view") && i.get("name").textValue().equals(view)) {
        return i.get("publish").booleanValue();
      }
    }
    throw new AssertionError("no view item " + view);
  }

  // ----- closure and export

  public void testClosureFollowsABuiltinToItsLibraries() {
    FakeRealm r = source();
    List<DependencyScanner.Item> deep = DependencyScanner.closure(List.of(PAGE), r, true, 2000);
    DependencyScanner.Item lib =
        deep.stream().filter(i -> i.kind().equals("library")).findFirst().orElseThrow(() -> new AssertionError("no library"));
    assertEquals(ECHARTS, lib.ref(), "the library the built-in is published against");
    assertEquals("dependency", lib.role(), "role");
    assertFalse(lib.missing(), "present in the realm");
    assertEquals(1, lib.via().size(), "one user");
    assertEquals("widget", lib.via().get(0).kind(), "via kind");
    assertEquals("echarts-chart", lib.via().get(0).name(), "via the built-in");
    assertEquals(1L, deep.stream().filter(i -> i.kind().equals("library")).count(), "only that library");

    List<DependencyScanner.Item> direct = DependencyScanner.closure(List.of(PAGE), r, false, 2000);
    assertTrue(direct.stream().noneMatch(i -> i.kind().equals("library")), "direct references of a view: no library");
    List<DependencyScanner.Item> ofWidget =
        DependencyScanner.closure(List.of(new Root("widget", "echarts-chart")), r, false, 2000);
    assertEquals(List.of("library:" + ECHARTS), ofWidget.stream().map(i -> i.kind() + ":" + i.ref()).toList(),
        "the direct references of a built-in");

    // A library the built-in is published against but that was deleted since (deletes are never blocked by built-ins).
    r.libraries.remove(ECHARTS);
    DependencyScanner.Item gone = DependencyScanner.closure(List.of(PAGE), r, true, 2000).stream()
        .filter(i -> i.kind().equals("library")).findFirst().orElseThrow();
    assertTrue(gone.missing(), "missing in the realm");
  }

  public void testExportPacksTheLibraryOfABuiltin() {
    ExportPlanner.Plan plan =
        ExportPlanner.plan(PackagingFixtures.request(true, "used", PAGE), source(), "t", PackagingFixtures.GENERATOR);
    JsonNode a = plan.answer();
    List<String> rows = a.get("items").findValuesAsText("name");
    assertTrue(rows.contains(ECHARTS), "the library is a plan row: " + rows);
    assertFalse(rows.contains("unused@1.0.0"), "an unused library is not packed");
    JsonNode chart = null;
    for (JsonNode i : a.get("items")) {
      if (i.get("name").textValue().equals("echarts-chart")) {
        chart = i;
      }
    }
    assertEquals("{\"kind\":\"widget\",\"name\":\"echarts-chart\",\"sizeBytes\":0,\"builtin\":true}", Json.write(chart),
        "the built-in is listed, not packed");
    assertEquals(
        json("[{\"name\": \"echarts-chart\", \"version\": 1, \"libraries\": [\"echarts@5.5.0\"]},"
            + " {\"name\": \"flex-container\", \"version\": 1, \"libraries\": []}]"),
        a.at("/requires/builtins"), "requires.builtins with the libraries of each built-in");
    assertEquals(0, a.get("problems").size(), "no problems");
    Bundle b = plan.bundle();
    assertEquals(List.of(ECHARTS), b.libraries().stream().map(Bundle.Library::key).toList(), "packed as a library item");
    assertTrue(b.widgets().isEmpty(), "no widget packed");
    Bundle read = BundleReader.read(BundleWriter.write(b), 2);
    assertEquals(a.at("/requires/builtins"), read.requires().get("builtins"), "bundle.json carries the libraries");

    // Without dependencies: nothing but the root is packed, the requirement still names the library.
    ExportPlanner.Plan only =
        ExportPlanner.plan(PackagingFixtures.request(false, "used", PAGE), source(), "t", PackagingFixtures.GENERATOR);
    assertTrue(only.bundle().libraries().isEmpty(), "no library without dependencies");
    assertEquals(json("[\"echarts@5.5.0\"]"), only.answer().at("/requires/builtins/0/libraries"), "still named");
  }

  public void testExportTakesTheVersionTheBuiltinIsPublishedAgainst() {
    FakeRealm r = source();
    addLibrary(r, library("echarts", "5.4.0", "export default 54;\n"));
    addLibrary(r, library("echarts", "6.0.0", "export default 6;\n"));
    r.widgets.get("echarts-chart").dependencies = List.of("echarts@5.4.0");
    Bundle b = bundle(r, true);
    assertEquals(List.of("echarts@5.4.0"), b.libraries().stream().map(Bundle.Library::key).toList(),
        "the stored dependency, not the highest version");

    r.libraries.remove("echarts@5.4.0");
    JsonNode problems =
        ExportPlanner.plan(PackagingFixtures.request(true, "used", PAGE), r, "t", PackagingFixtures.GENERATOR).answer()
            .get("problems");
    assertEquals(json("[{\"kind\": \"library\", \"ref\": \"echarts@5.4.0\", \"message\": \"does not exist in this realm;"
        + " not packed\"}]"), problems, "a deleted library is a problem");
  }

  // ----- import

  public void testImportIntoAnEmptyRealmPublishesTheBuiltinAndTheViews() throws SQLException {
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    assertEquals(0, target.widgets.get("echarts-chart").version, "a draft in a realm without echarts");
    Plan p = plan(bundle(source(), true), target, true);
    assertTrue(p.canImport(), "can import: " + Json.write(p.toJson(false)));
    assertEquals("CREATE", actions(p).get("library:" + ECHARTS), "the library is created");
    assertEquals(
        json("{\"name\": \"echarts-chart\", \"version\": 1, \"libraries\": [\"echarts@5.5.0\"], \"present\": false,"
            + " \"presentVersion\": null, \"presentAfterImport\": true, \"librariesAfterImport\": [\"echarts@5.5.0\"],"
            + " \"missingAfterImport\": []}"),
        requiredBuiltin(p, "echarts-chart"), "present after the import, not now");
    assertEquals(true, requiredBuiltin(p, "flex-container").get("presentAfterImport").booleanValue(), "unchanged ones");
    assertTrue(p.problems().isEmpty(), "no problem, in particular no DRAFT warning: " + p.problems());
    assertTrue(publishes(p, "chart-page"), "the view will be published");

    ImportPlanner.execute(p, target);
    assertEquals(List.of("library " + ECHARTS, "sync builtins", "publish builtin echarts-chart", "view chart-page",
        "publish chart-page"), target.writes, "library, sync, view");
    FakeRealm.W chart = target.widgets.get("echarts-chart");
    assertEquals(1, chart.version, "the built-in is published");
    assertEquals(List.of(ECHARTS), chart.dependencies, "against the imported library");
    assertEquals("PUBLISHED", target.views.get("chart-page").status, "the view is published");
  }

  public void testSecondImportIsSame() throws SQLException {
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    Bundle b = bundle(source(), true);
    ImportPlanner.execute(plan(b, target, true), target);
    String before = target.snapshot();
    int writes = target.writes.size();
    Plan again = plan(b, target, true);
    assertEquals(Map.of("library:" + ECHARTS, "SAME", "view:chart-page", "SAME"), actions(again), "only SAME");
    assertFalse(again.syncsBuiltins(), "no sync without a new library");
    JsonNode chart = requiredBuiltin(again, "echarts-chart");
    assertTrue(chart.get("present").booleanValue() && chart.get("presentAfterImport").booleanValue(), "present");
    assertEquals(1, chart.get("presentVersion").intValue(), "present version");
    ImportPlanner.execute(again, target);
    assertEquals(writes, target.writes.size(), "nothing written");
    assertEquals(before, target.snapshot(), "unchanged");
  }

  public void testWithoutTheLibraryTheViewStaysDraft() throws SQLException {
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    Plan p = plan(bundle(source(), false), target, true);
    assertTrue(p.canImport(), "still importable");
    JsonNode chart = requiredBuiltin(p, "echarts-chart");
    assertFalse(chart.get("presentAfterImport").booleanValue(), "stays unpublished");
    assertEquals(json("[\"echarts\"]"), chart.get("missingAfterImport"), "the missing import");
    assertEquals(json("[]"), chart.get("librariesAfterImport"), "no library");
    assertTrue(hasWarning(p, "published in the source but stays DRAFT here: widget echarts-chart is not published;"
        + " built-in echarts-chart needs the library echarts, which is neither in the bundle nor in this realm"),
        "the warning names the library: " + p.problems());
    assertFalse(publishes(p, "chart-page"), "not published");
    ImportPlanner.execute(p, target);
    assertFalse(target.writes.contains("sync builtins"), "no sync without a library");
    assertEquals("DRAFT", target.views.get("chart-page").status, "the view is a draft");
    assertEquals(0, target.widgets.get("echarts-chart").version, "the built-in is still a draft");
  }

  public void testWriteOnlyUser() throws SQLException {
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    Plan p = plan(bundle(source(), true), target, false);
    assertEquals("FORBIDDEN", actions(p).get("library:" + ECHARTS), "creating a library needs A");
    assertFalse(p.canImport(), "refused");
    JsonNode chart = requiredBuiltin(p, "echarts-chart");
    assertFalse(chart.get("presentAfterImport").booleanValue(), "the built-in stays unpublished");
    assertEquals(json("[\"echarts\"]"), chart.get("missingAfterImport"), "missing");
    assertFalse(publishes(p, "chart-page"), "the view would stay a draft");
    assertTrue(hasWarning(p, "built-in echarts-chart needs the library echarts: the bundle carries echarts@5.5.0, but"
        + " creating a library needs write:admin"), "the reason: " + p.problems());
  }

  public void testLibraryAlreadyPresent() throws SQLException {
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    addLibrary(target, library("echarts", "5.5.0", "export default 55;\n"));
    target.shippedBuiltin("echarts-chart", true, List.of(ECHARTS));
    Plan p = plan(bundle(source(), true), target, true);
    assertEquals("SAME", actions(p).get("library:" + ECHARTS), "same library");
    assertTrue(p.canImport(), "can import");
    assertTrue(p.problems().isEmpty(), "no warning: " + p.problems());
    JsonNode chart = requiredBuiltin(p, "echarts-chart");
    assertTrue(chart.get("present").booleanValue(), "present now");
    assertTrue(chart.get("presentAfterImport").booleanValue(), "and after");
    ImportPlanner.execute(p, target);
    assertEquals(List.of("view chart-page", "publish chart-page"), target.writes, "no library, no sync");
    assertEquals("PUBLISHED", target.views.get("chart-page").status, "published");
  }

  public void testHigherVersionInTheTargetIsKept() throws SQLException {
    // The target has echarts 6.0.0 and its built-in is published against it: the bundle's 5.5.0 is created (it is a
    // different library), the sync keeps the highest version, nothing is deleted or replaced.
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    addLibrary(target, library("echarts", "6.0.0", "export default 6;\n"));
    target.shippedBuiltin("echarts-chart", true, List.of("echarts@6.0.0"));
    Plan p = plan(bundle(source(), true), target, true);
    assertEquals("CREATE", actions(p).get("library:" + ECHARTS), "another version is created");
    JsonNode chart = requiredBuiltin(p, "echarts-chart");
    assertEquals(json("[\"echarts@6.0.0\"]"), chart.get("librariesAfterImport"), "the built-in keeps 6.0.0");
    assertTrue(hasWarning(p, "the built-in will use echarts@6.0.0 of this realm, not echarts@5.5.0 as in the source"),
        "the plan says which version: " + p.problems());
    assertTrue(publishes(p, "chart-page"), "the view is published");
    ImportPlanner.execute(p, target);
    assertEquals(List.of("echarts@5.5.0", "echarts@6.0.0"), List.copyOf(target.libraries.keySet()), "both libraries");
    FakeRealm.W w = target.widgets.get("echarts-chart");
    assertEquals(1, w.version, "not republished");
    assertEquals(List.of("echarts@6.0.0"), w.dependencies, "still 6.0.0");
  }

  public void testLowerVersionInTheTargetIsSuperseded() throws SQLException {
    // The target has echarts 5.4.0: after the import the highest version is 5.5.0, and the sync republishes the
    // built-in against it, as an upload of 5.5.0 would. 5.4.0 stays.
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    addLibrary(target, library("echarts", "5.4.0", "export default 54;\n"));
    target.shippedBuiltin("echarts-chart", true, List.of("echarts@5.4.0"));
    Plan p = plan(bundle(source(), true), target, true);
    JsonNode chart = requiredBuiltin(p, "echarts-chart");
    assertEquals(json("[\"echarts@5.5.0\"]"), chart.get("librariesAfterImport"), "republished against 5.5.0");
    assertTrue(p.problems().isEmpty(), "no warning: " + p.problems());
    ImportPlanner.execute(p, target);
    FakeRealm.W w = target.widgets.get("echarts-chart");
    assertEquals(2, w.version, "version + 1");
    assertEquals(List.of(ECHARTS), w.dependencies, "against 5.5.0");
    assertTrue(target.libraries.containsKey("echarts@5.4.0"), "the old library stays");
  }

  public void testRollbackUndoesTheLibraryTheSyncAndTheViews() throws SQLException {
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    String before = target.snapshot();
    Plan p = plan(bundle(source(), true), target, true);
    FakeRealm tx = target.copy();
    ImportPlanner.Writer failing =
        (ImportPlanner.Writer) Proxy.newProxyInstance(
            ImportPlanner.Writer.class.getClassLoader(),
            new Class<?>[] {ImportPlanner.Writer.class},
            (proxy, method, args) -> {
              if (method.getName().equals("publishView")) {
                throw ApiException.tooLarge("A realm holds at most 500 published views", List.of());
              }
              try {
                return method.invoke(tx, args);
              } catch (InvocationTargetException e) {
                throw e.getCause();
              }
            });
    assertApiError(413, () -> ImportPlanner.execute(p, failing), "the late failure is passed on");
    assertTrue(tx.libraries.containsKey(ECHARTS), "the library was written in the transaction");
    assertEquals(1, tx.widgets.get("echarts-chart").version, "the sync published the built-in in the transaction");
    assertTrue(tx.views.containsKey("chart-page"), "the view was written in the transaction");
    assertEquals(before, target.snapshot(), "after the rollback: no library, built-in still a draft, no view");

    // A failure of the sync itself fails the import too (it is not contained as after an upload).
    FakeRealm broken = target.copy();
    broken.failSync = true;
    assertApiError(503, () -> ImportPlanner.execute(p, broken), "the sync failure is passed on");
    assertEquals(before, target.snapshot(), "unchanged");
  }

  public void testSyncThatDoesNotPublishFailsTheImport() throws SQLException {
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    Plan p = plan(bundle(source(), true), target, true);
    FakeRealm tx = target.copy();
    tx.definitions = List.of(); // the sync now does nothing (as if the realm changed between plan and sync)
    ApiException e = assertApiError(409, () -> ImportPlanner.execute(p, tx), "a view would be published without it");
    assertEquals("widget:echarts-chart", e.getDetails().get(0).path(), "detail");
  }
}
