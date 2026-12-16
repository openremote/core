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
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.packaging.DependencyScanner.Root;
import org.viewstudio.packaging.ImportPlanner.Mode;
import org.viewstudio.packaging.ImportPlanner.Plan;
import org.viewstudio.testing.TestCase;

/** Import planning and execution (docs/packaging.md, "Import") against an in-memory realm. */
public class ImportPlannerTest extends TestCase {

  private static final Root OVERVIEW = new Root("view", "machine-overview");

  /** The bundle as the reader gives it (written and read back, as an upload would be). */
  private static Bundle bundle(FakeRealm source, Root... roots) {
    return BundleReader.read(PackagingFixtures.zip(source, roots), 2);
  }

  private static Plan plan(Bundle b, FakeRealm target, Mode mode, boolean admin) throws SQLException {
    return ImportPlanner.plan(b, target, PackagingFixtures.options(mode, admin, target.realm));
  }

  /** {@code kind:name=ACTION} of every item, in plan order. */
  private static Map<String, String> actions(Plan p) {
    Map<String, String> out = new TreeMap<>();
    p.items().forEach(i -> out.put(i.kind() + ":" + i.name(), i.action()));
    return out;
  }

  private static String describe(Plan p) {
    return Json.write(p.toJson(false));
  }

  private static FakeRealm imported() throws SQLException {
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    Plan p = plan(bundle(PackagingFixtures.source(), OVERVIEW), target, Mode.SKIP, true);
    ImportPlanner.execute(p, target);
    return target;
  }

  public void testImportIntoAnEmptyRealm() throws SQLException {
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    Plan p = plan(bundle(PackagingFixtures.source(), OVERVIEW), target, Mode.SKIP, true);
    assertTrue(p.canImport(), "can import: " + describe(p));
    Map<String, String> expected = new TreeMap<>();
    for (String s : List.of("library:echarts@5.5.0", "widget:line-chart", "view:app-shell", "view:machine-detail",
        "view:machine-overview", "menu:main", "theme:night-shift", "state:machine-state")) {
      expected.put(s, "CREATE");
    }
    expected.put("localization:default", "MERGE");
    expected.put("localization:tr", "MERGE");
    assertEquals(expected, actions(p), "actions");
    assertEquals(0L, p.problems().stream().filter(x -> x.severity().equals("error")).count(), "no errors");
    assertTrue(p.writesLibraries(), "writes a library");
    assertTrue(item(p, "view", "machine-overview").get("publish").booleanValue(), "publish flag of a view item");

    ImportPlanner.execute(p, target);
    assertEquals(
        List.of("library echarts@5.5.0", "widget line-chart", "sync builtins", "publish builtin echarts-chart",
            "theme night-shift", "state machine-state", "locale default", "locale tr", "view app-shell",
            "view machine-detail", "view machine-overview", "publish app-shell", "publish machine-detail",
            "publish machine-overview", "menu main"),
        target.writes, "write order of rule 3; the built-in sync after libraries and widgets; views published before "
            + "the menus");
    FakeRealm.V overview = target.views.get("machine-overview");
    assertEquals("PUBLISHED", overview.status, "published");
    assertEquals("app-shell", overview.layout, "layout by name");
    assertEquals("night-shift", overview.theme, "theme by name");
    assertEquals("/api/tenant-b/asset/query", overview.content.at("/Data/Rest/Config/path").textValue(),
        "{realm} becomes the target realm");
    assertFalse(target.themes.get("night-shift").isDefault(), "an import never makes a default theme");
    assertEquals("Overview", target.locales.get("default").tokens().at("/view.title/value").textValue(), "texts");
    assertEquals(List.of("echarts@5.5.0"), target.widgets.get("line-chart").dependencies, "widget dependencies");
  }

  public void testSecondImportIsIdempotent() throws SQLException {
    FakeRealm target = imported();
    String before = target.snapshot();
    int writes = target.writes.size();
    Plan again = plan(bundle(PackagingFixtures.source(), OVERVIEW), target, Mode.SKIP, true);
    for (ImportPlanner.Item i : again.items()) {
      if (i.kind().equals("localization")) {
        assertEquals("MERGE", i.action(), "localization merges");
      } else {
        assertEquals("SAME", i.action(), i.kind() + " " + i.name() + ": " + describe(again));
      }
    }
    JsonNode json = again.toJson(false);
    for (JsonNode i : json.get("items")) {
      if (i.get("kind").textValue().equals("localization")) {
        assertEquals(0, i.get("added").intValue() + i.get("changed").intValue(), "zero changes");
      }
    }
    ImportPlanner.execute(again, target);
    assertEquals(writes, target.writes.size(), "nothing written");
    assertEquals(before, target.snapshot(), "unchanged");
    // The same with mode overwrite and fail: identical objects are never written or in conflict.
    assertTrue(plan(bundle(PackagingFixtures.source(), OVERVIEW), target, Mode.FAIL, true).canImport(), "fail mode");
    Plan over = plan(bundle(PackagingFixtures.source(), OVERVIEW), target, Mode.OVERWRITE, false);
    assertTrue(over.canImport(), "W suffices when the widgets and libraries are the same: " + describe(over));
    ImportPlanner.execute(over, target);
    assertEquals(before, target.snapshot(), "overwrite of identical objects writes nothing");
  }

  public void testModesSkipOverwriteFail() throws SQLException {
    FakeRealm target = imported();
    ImportPlanner.ThemeState t = target.themes.get("night-shift");
    target.themes.put("night-shift", new ImportPlanner.ThemeState(t.id(), t.revision(), t.displayName(), t.description(), true,
        PackagingFixtures.obj("{\"--vs-surface\": \"#000000\"}")));
    target.locales.put("tr", new ImportPlanner.LocaleState(5, PackagingFixtures.obj("{\"view.title\": {\"value\": \"Başka\"}}")));
    Bundle b = bundle(PackagingFixtures.source(), OVERVIEW);

    Plan skip = plan(b, target, Mode.SKIP, true);
    assertEquals("SKIP", actions(skip).get("theme:night-shift"), "skip");
    JsonNode tr = item(skip, "localization", "tr");
    assertEquals(1, tr.get("kept").intValue(), "kept target text");
    FakeRealm s = target.copy();
    ImportPlanner.execute(skip, s);
    assertEquals("#000000", s.themes.get("night-shift").tokens().get("--vs-surface").textValue(), "skip keeps the target");
    assertEquals("Başka", s.locales.get("tr").tokens().at("/view.title/value").textValue(), "skip keeps the text");

    Plan over = plan(b, target, Mode.OVERWRITE, true);
    assertEquals("UPDATE", actions(over).get("theme:night-shift"), "overwrite");
    assertEquals(1, item(over, "localization", "tr").get("changed").intValue(), "changed text");
    assertEquals(t.id().toString(), item(over, "theme", "night-shift").at("/existing/id").textValue(), "existing id");
    FakeRealm o = target.copy();
    ImportPlanner.execute(over, o);
    assertEquals("#12181f", o.themes.get("night-shift").tokens().get("--vs-surface").textValue(), "overwritten");
    assertTrue(o.themes.get("night-shift").isDefault(), "the target's default flag is kept");
    assertEquals("Genel", o.locales.get("tr").tokens().at("/view.title/value").textValue(), "overwritten text");

    Plan fail = plan(b, target, Mode.FAIL, true);
    assertEquals("CONFLICT", actions(fail).get("theme:night-shift"), "fail");
    assertEquals("CONFLICT", actions(fail).get("localization:tr"), "fail on a different text");
    assertFalse(fail.canImport(), "nothing is imported");
    assertThrows(IllegalStateException.class, () -> ImportPlanner.execute(fail, target.copy()), "execute refuses");
  }

  private static JsonNode item(Plan p, String kind, String name) {
    for (JsonNode i : p.toJson(false).get("items")) {
      if (i.get("kind").textValue().equals(kind) && i.get("name").textValue().equals(name)) {
        return i;
      }
    }
    throw new AssertionError("no item " + kind + " " + name);
  }

  public void testRolesForbidden() throws SQLException {
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    Plan p = plan(bundle(PackagingFixtures.source(), OVERVIEW), target, Mode.SKIP, false);
    assertEquals("FORBIDDEN", actions(p).get("library:echarts@5.5.0"), "a new library needs A");
    assertEquals("FORBIDDEN", actions(p).get("widget:line-chart"), "a new widget needs A");
    assertEquals("CREATE", actions(p).get("view:machine-overview"), "views need W only");
    assertFalse(p.canImport(), "a FORBIDDEN item stops the import");

    FakeRealm done = imported();
    done.widgets.get("line-chart").code = PackagingFixtures.CODE + "// changed\n";
    Plan changed = plan(bundle(PackagingFixtures.source(), OVERVIEW), done, Mode.OVERWRITE, false);
    assertEquals("FORBIDDEN", actions(changed).get("widget:line-chart"), "changing a widget needs A");
    Plan skipped = plan(bundle(PackagingFixtures.source(), OVERVIEW), done, Mode.SKIP, false);
    assertEquals("SKIP", actions(skipped).get("widget:line-chart"), "skipping needs no A");
    assertTrue(skipped.canImport(), "skip mode imports without A");
  }

  public void testLibraryWithADifferentHash() throws SQLException {
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    target.libraries.put("echarts@5.5.0", new Bundle.Library("echarts", "5.5.0", "ESM", "echarts.esm.min.js",
        "text/javascript", "export default 2;\n".getBytes(StandardCharsets.UTF_8)));
    target.libraryIds.put("echarts@5.5.0", UUID.randomUUID());
    Plan p = plan(bundle(PackagingFixtures.source(), OVERVIEW), target, Mode.OVERWRITE, true);
    assertEquals("CONFLICT", actions(p).get("library:echarts@5.5.0"), "libraries are immutable");
    assertTrue(p.errorDetails().stream().anyMatch(d -> d.path().equals("library:echarts@5.5.0:file")), "error detail path");
    assertFalse(p.canImport(), "refused");
  }

  public void testAssetMapping() throws SQLException {
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    Bundle b = bundle(PackagingFixtures.source(), OVERVIEW);
    Plan p = ImportPlanner.plan(b, target, new ImportPlanner.Options(Mode.SKIP, true,
        ImportPlanner.assetMap(List.of(PackagingFixtures.ASSET + ":" + PackagingFixtures.MAPPED)), true, "tenant-b"));
    assertEquals(
        json("[{\"id\": \"" + PackagingFixtures.ASSET + "\", \"mappedTo\": \"" + PackagingFixtures.MAPPED
            + "\", \"usedBy\": [\"machine-overview\"]}]"),
        p.toJson(false).get("requires").get("assets"), "requires.assets");
    ImportPlanner.execute(p, target);
    JsonNode c = target.views.get("machine-overview").content;
    assertEquals(PackagingFixtures.MAPPED, c.at("/Data/Machine/Config/assetId").textValue(), "mapped");
    assertEquals(PackagingFixtures.ASSET, c.at("/Data/Go/Config/params/assetId").textValue(),
        "navigation parameters are values, not asset references");
    Plan unmapped = plan(b, PackagingFixtures.empty("tenant-b"), Mode.SKIP, true);
    assertTrue(unmapped.toJson(false).at("/requires/assets/0/mappedTo").isNull(), "unmapped asset");
    assertTrue(unmapped.canImport(), "an unmapped asset does not stop the import");
  }

  public void testAssetMapParsing() {
    String a = PackagingFixtures.ASSET;
    assertEquals(Map.of(a, PackagingFixtures.MAPPED), ImportPlanner.assetMap(List.of(a + ":" + PackagingFixtures.MAPPED)), "one");
    assertEquals(Map.of(), ImportPlanner.assetMap(null), "none");
    assertApiError(400, () -> ImportPlanner.assetMap(List.of(a)), "no colon");
    assertApiError(400, () -> ImportPlanner.assetMap(List.of(a + ":short")), "not an id");
    assertApiError(400, () -> ImportPlanner.assetMap(List.of(a + ":" + a, a + ":" + PackagingFixtures.MAPPED)), "twice");
    List<String> many = new ArrayList<>();
    for (int i = 0; i <= Limits.IMPORT_ASSET_MAPPINGS; i++) {
      many.add(a + ":" + a);
    }
    assertApiError(400, () -> ImportPlanner.assetMap(many), "too many");
    assertEquals(Mode.SKIP, Mode.parse(null), "default mode");
    assertEquals(Mode.OVERWRITE, Mode.parse("overwrite"), "overwrite");
    assertEquals(Mode.FAIL, Mode.parse("fail"), "fail");
    assertApiError(400, () -> Mode.parse("SKIP"), "case sensitive");
  }

  public void testLayoutAndThemeByName() throws SQLException {
    FakeRealm source = PackagingFixtures.source();
    // Without dependencies: the bundle names the layout app-shell and the theme night-shift but does not carry them.
    Bundle only =
        BundleReader.read(BundleWriter.write(ExportPlanner.plan(PackagingFixtures.request(false, "used", OVERVIEW), source,
            "t", PackagingFixtures.GENERATOR).bundle()), 2);
    Plan missing = plan(only, PackagingFixtures.empty("tenant-b"), Mode.SKIP, true);
    assertTrue(missing.errorDetails().stream().anyMatch(d -> d.path().equals("view:machine-overview:layout")),
        "unknown layout: " + describe(missing));
    assertTrue(missing.errorDetails().stream().anyMatch(d -> d.path().equals("view:machine-overview:theme")),
        "unknown theme");
    assertFalse(missing.canImport(), "refused");

    FakeRealm target = imported();
    target.views.remove("machine-overview");
    Plan ok = plan(only, target, Mode.SKIP, true);
    assertTrue(ok.canImport(), "the realm has both: " + describe(ok));
    ImportPlanner.execute(ok, target);
    assertEquals("app-shell", target.views.get("machine-overview").layout, "layout resolved by name");
    assertEquals("night-shift", target.views.get("machine-overview").theme, "theme resolved by name");

    // A layout that is not of type LAYOUT in the realm is an error.
    FakeRealm wrong = imported();
    wrong.views.remove("machine-overview");
    wrong.views.get("app-shell").viewType = "PAGE";
    assertFalse(plan(only, wrong, Mode.SKIP, true).canImport(), "layout of the wrong type");
  }

  public void testDraftWhenThePublishChecksFail() throws SQLException {
    FakeRealm source = PackagingFixtures.source();
    // The NAVIGATE source no longer supplies the required parameter of machine-detail.
    ((ObjectNode) source.views.get("machine-overview").content.at("/Data/Go/Config")).remove("params");
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    Plan p = plan(bundle(source, OVERVIEW), target, Mode.SKIP, true);
    assertTrue(p.canImport(), "a view that cannot be published is still imported");
    assertTrue(p.problems().stream().anyMatch(x -> x.severity().equals("warning") && x.ref().equals("machine-overview")
        && x.message().contains("DRAFT")), "warning: " + describe(p));
    ImportPlanner.execute(p, target);
    assertEquals("DRAFT", target.views.get("machine-overview").status, "stays a draft");
    assertEquals("PUBLISHED", target.views.get("machine-detail").status, "the others are published");

    FakeRealm noPublish = PackagingFixtures.empty("tenant-b");
    Plan np = ImportPlanner.plan(bundle(PackagingFixtures.source(), OVERVIEW), noPublish,
        new ImportPlanner.Options(Mode.SKIP, false, Map.of(), true, "tenant-b"));
    ImportPlanner.execute(np, noPublish);
    assertEquals("DRAFT", noPublish.views.get("machine-overview").status, "publish=false");
  }

  public void testRollbackOnALateFailure() throws SQLException {
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    String before = target.snapshot();
    Plan p = plan(bundle(PackagingFixtures.source(), OVERVIEW), target, Mode.SKIP, true);
    // The transaction: writes go to a copy that is kept only when execute returns. The last write (the menu) fails
    // like a quota check of a store would.
    FakeRealm tx = target.copy();
    ImportPlanner.Writer failing =
        (ImportPlanner.Writer) Proxy.newProxyInstance(
            ImportPlanner.Writer.class.getClassLoader(),
            new Class<?>[] {ImportPlanner.Writer.class},
            (proxy, method, args) -> {
              if (method.getName().equals("createMenu")) {
                throw ApiException.tooLarge("A realm holds at most 500 menus", List.of());
              }
              try {
                return method.invoke(tx, args);
              } catch (InvocationTargetException e) {
                throw e.getCause();
              }
            });
    ApiException e = assertApiError(413, () -> ImportPlanner.execute(p, failing), "the failure is passed on");
    assertTrue(e.getMessage().contains("menus"), "message");
    assertTrue(tx.views.containsKey("machine-overview"), "earlier writes happened in the transaction");
    assertEquals(before, target.snapshot(), "the realm is unchanged after the rollback");
  }

  public void testHostileBundleIsValidatedLikeNormalWrites() throws SQLException {
    Bundle good = bundle(PackagingFixtures.source(), OVERVIEW);
    // A view with an unknown member (an id), a node with a bad type, a menu item with a bad link type, a state rule
    // with an unknown operator, a theme token that is no custom property, a widget manifest of another name, a
    // localization text that is not a string.
    ObjectNode view = good.views().stream().filter(d -> d.name().equals("machine-overview")).findFirst().orElseThrow().body();
    view.put("id", UUID.randomUUID().toString());
    ((ObjectNode) view.at("/content/UI/Widgets/0/Properties")).put("Type", "Bad Type");
    ((ObjectNode) good.menus().get(0).body().at("/items/0")).put("linkType", "JAVASCRIPT");
    ((ObjectNode) good.states().get(0).body().at("/rules/0")).put("op", "eval");
    ((ObjectNode) good.themes().get(0).body().get("tokens")).put("color", "red");
    good.widgets().get(0).manifest().put("name", "other-name");
    good.localization().get("tr").putArray("view.title");
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    Plan p = plan(good, target, Mode.SKIP, true);
    assertFalse(p.canImport(), "refused");
    List<String> paths = p.errorDetails().stream().map(ApiException.Detail::path).toList();
    for (String where : List.of("view:machine-overview:id", "menu:main", "state:machine-state", "theme:night-shift",
        "widget:line-chart", "localization:tr")) {
      assertTrue(paths.stream().anyMatch(x -> x.startsWith(where)), where + " in " + paths);
    }
    assertThrows(IllegalStateException.class, () -> ImportPlanner.execute(p, target), "never executed");
    assertEquals(List.of(), target.writes, "nothing written");
  }

  public void testHostileWidgetCode() throws SQLException {
    Bundle b = bundle(PackagingFixtures.source(), OVERVIEW);
    Bundle.Widget w = b.widgets().get(0);
    Bundle evil =
        new Bundle(b.createdAt(), b.generator(), b.roots(), b.libraries(),
            List.of(new Bundle.Widget(w.name(), w.version(), w.manifest(), "import x from 'https://evil.example/x.js';\n"
                + "export const manifest = {};\nexport default class W {}\n", w.css())),
            b.views(), b.menus(), b.themes(), b.states(), b.localization(), b.requires());
    Plan p = plan(evil, PackagingFixtures.empty("tenant-b"), Mode.SKIP, true);
    assertTrue(p.errorDetails().stream().anyMatch(d -> d.path().startsWith("widget:line-chart")),
        "an import the realm cannot resolve is refused like a publish: " + describe(p));
    String big = "x".repeat(Limits.WIDGET_CODE_BYTES + 1);
    Bundle huge =
        new Bundle(b.createdAt(), b.generator(), b.roots(), b.libraries(),
            List.of(new Bundle.Widget(w.name(), w.version(), w.manifest(), big, w.css())),
            b.views(), b.menus(), b.themes(), b.states(), b.localization(), b.requires());
    assertTrue(plan(huge, PackagingFixtures.empty("tenant-b"), Mode.SKIP, true).errorDetails().stream()
        .anyMatch(d -> d.path().equals("widget:line-chart:code")), "code size");
  }

  public void testPlanAnswerShape() throws SQLException {
    Plan p = plan(bundle(PackagingFixtures.source(), OVERVIEW), PackagingFixtures.empty("tenant-b"), Mode.SKIP, true);
    ObjectNode o = p.toJson(false);
    assertEquals(List.of("bundle", "items", "requires", "problems", "canImport"), names(o), "members");
    assertFalse(Json.write(o).contains("master"), "no source realm in the answer");
    ArrayNode builtins = (ArrayNode) o.at("/requires/builtins");
    assertTrue(builtins.size() >= 5, "builtins listed");
    assertTrue(builtins.get(0).get("present").booleanValue(), "present in the target");
    assertTrue(p.toJson(true).get("imported").booleanValue(), "imported flag");
  }

  private static List<String> names(JsonNode o) {
    List<String> out = new ArrayList<>();
    o.fieldNames().forEachRemaining(out::add);
    return out;
  }

  public void testManyObjectsWithinLimits() throws SQLException {
    // 200 views, 20 widgets and 5 libraries: planned and imported in one go.
    FakeRealm source = PackagingFixtures.empty("master");
    List<Root> roots = new ArrayList<>();
    for (int l = 0; l < 5; l++) {
      source.libraries.put("lib" + l + "@1.0.0", new Bundle.Library("lib" + l, "1.0.0", "ESM", "lib.js", "text/javascript",
          ("export default " + l + ";\n").getBytes(StandardCharsets.UTF_8)));
      source.libraryIds.put("lib" + l + "@1.0.0", UUID.randomUUID());
    }
    for (int w = 0; w < 20; w++) {
      FakeRealm.W x = new FakeRealm.W();
      x.version = 1;
      x.status = "PUBLISHED";
      x.code = "import a from 'lib" + (w % 5) + "';\nexport const manifest = {};\nexport default class W {}\n";
      x.css = "";
      x.manifest = PackagingFixtures.manifest("w-" + w);
      x.dependencies = List.of("lib" + (w % 5) + "@1.0.0");
      source.widgets.put("w-" + w, x);
    }
    for (int v = 0; v < 200; v++) {
      source.view("v-" + v, "PAGE", PackagingFixtures.doc(PackagingFixtures.node("n", "w-" + (v % 20), null)), true);
      roots.add(new Root("view", "v-" + v));
    }
    Bundle b = bundle(source, roots.toArray(new Root[0]));
    assertEquals(200, b.views().size(), "views");
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    Plan p = plan(b, target, Mode.SKIP, true);
    assertTrue(p.canImport(), "can import: " + p.errorDetails());
    ImportPlanner.execute(p, target);
    assertEquals(200L, target.views.values().stream().filter(v -> v.status.equals("PUBLISHED")).count(), "all published");
    assertEquals(5, target.libraries.size(), "libraries");
  }

  public void testWarningsForKeysOfBundleWidgets() throws SQLException {
    // A bundle widget's code literals and manifest localizationKeys are checked like view tokens.
    FakeRealm r = PackagingFixtures.source();
    FakeRealm.W w = r.widgets.get("line-chart");
    w.code = PackagingFixtures.CODE.replace("export default class W {}",
        "export default class W { mount(root, ctx) { root.title = ctx.t('unused.key') + ctx.t('code.missing'); } }");
    w.manifest.set("localizationKeys", Json.parse("[\"menu.*\", \"exact.missing\", \"nothing.*\"]"));
    Plan p = plan(bundle(r, OVERVIEW), PackagingFixtures.empty("tenant-b"), Mode.SKIP, true);
    List<String> warnings = new ArrayList<>();
    p.problems().stream().filter(x -> x.kind().equals("widget")).forEach(x -> warnings.add(x.path() + ": " + x.message()));
    assertEquals(
        List.of("code: localization key code.missing is not in the bundle nor in this realm",
            "manifest.localizationKeys[1]: localization key exact.missing is not in the bundle nor in this realm",
            "manifest.localizationKeys[2]: no localization key starts with nothing. in the bundle nor in this realm"),
        warnings, "unused.key and menu.* are in the bundle");
    assertTrue(p.canImport(), "warnings only");
    // A realm that has the keys: no warnings.
    FakeRealm target = PackagingFixtures.empty("tenant-b");
    target.locales.put("default", new ImportPlanner.LocaleState(1, obj(
        "{\"code.missing\": {\"value\": \"a\"}, \"exact.missing\": {\"value\": \"b\"}, \"nothing.x\": {\"value\": \"c\"}}")));
    assertEquals(0L, plan(bundle(r, OVERVIEW), target, Mode.SKIP, true).problems().stream()
        .filter(x -> x.kind().equals("widget")).count(), "keys of the realm count");
  }
}
