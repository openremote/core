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
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.viewstudio.api.Json;
import org.viewstudio.packaging.DependencyScanner.Root;
import org.viewstudio.testing.TestCase;

/** Export planning (docs/packaging.md, "Bundle format" and "Import") and the CUSTOM_REST / asset rewrites. */
public class ExportPlannerTest extends TestCase {

  private static List<String> names(JsonNode items) {
    List<String> out = new ArrayList<>();
    items.forEach(i -> out.add(i.get("kind").textValue() + ":" + i.get("name").textValue()));
    return out;
  }

  public void testRequestValidation() {
    ExportPlanner.Request r =
        ExportPlanner.request(obj("{\"roots\": [{\"kind\": \"view\", \"name\": \"page-a\"}, {\"kind\": \"view\", \"name\": \"page-a\"}]}"));
    assertEquals(1, r.roots().size(), "duplicate roots collapse");
    assertTrue(r.includeDependencies(), "dependencies by default");
    assertEquals("used", r.localization(), "used keys by default");
    assertEquals("view-studio-bundle", r.name(), "default name");
    assertApiError(400, () -> ExportPlanner.request(obj("{\"roots\": []}")), "no roots");
    assertApiError(400, () -> ExportPlanner.request(obj("{\"roots\": [{\"kind\": \"realm\", \"name\": \"page-a\"}]}")), "kind");
    assertApiError(400, () -> ExportPlanner.request(obj("{\"roots\": [{\"kind\": \"view\", \"name\": \"../a\"}]}")), "name");
    assertApiError(400, () -> ExportPlanner.request(obj("{\"roots\": [{\"kind\": \"view\", \"name\": \"page-a\", \"id\": 1}]}")),
        "unknown root member");
    assertApiError(400, () -> ExportPlanner.request(obj("{\"roots\": [{\"kind\": \"view\", \"name\": \"page-a\"}], \"realm\": \"x\"}")),
        "a realm is never accepted");
    assertApiError(400, () -> ExportPlanner.request(obj("{\"roots\": [{\"kind\": \"view\", \"name\": \"page-a\"}], \"name\": \"A b\"}")),
        "bundle name");
    assertApiError(400, () -> ExportPlanner.request(obj("{\"roots\": [{\"kind\": \"view\", \"name\": \"page-a\"}], \"localization\": \"some\"}")),
        "localization");
    StringBuilder many = new StringBuilder("{\"roots\": [");
    for (int i = 0; i < 201; i++) {
      many.append(i == 0 ? "" : ",").append("{\"kind\": \"view\", \"name\": \"v").append(i).append("\"}");
    }
    assertApiError(400, () -> ExportPlanner.request(obj(many + "]}")), "more than 200 roots");
  }

  public void testPlanOfAViewWithDependencies() {
    FakeRealm r = PackagingFixtures.source();
    ExportPlanner.Plan plan =
        ExportPlanner.plan(PackagingFixtures.request(true, "used", new Root("view", "machine-overview")), r, "t", PackagingFixtures.GENERATOR);
    ObjectNode a = plan.answer();
    assertEquals(
        List.of("widget:button", "widget:flex-container", "widget:line-chart", "widget:menu-nav", "widget:value-display",
            "widget:view-slot", "library:echarts@5.5.0", "view:app-shell", "view:machine-detail", "view:machine-overview",
            "menu:main", "theme:night-shift", "state:machine-state", "localization:default", "localization:tr"),
        names(a.get("items")), "plan rows in kind order");
    assertTrue(a.get("items").get(0).get("builtin").booleanValue(), "built-ins are marked");
    assertEquals(List.of("button", "flex-container", "menu-nav", "value-display", "view-slot"), builtinNames(a),
        "requires.builtins");
    assertEquals(
        json("[{\"id\": \"" + PackagingFixtures.ASSET + "\", \"usedBy\": [\"machine-overview\"]}]"),
        a.get("requires").get("assets"), "requires.assets");
    assertEquals(json("[\"read:insights\", \"write:insights\"]"), a.get("requires").get("roles"), "requires.roles");
    assertEquals(0, a.get("problems").size(), "no problems");
    assertTrue(a.get("totalBytes").longValue() > 0, "total");
    Bundle b = plan.bundle();
    assertEquals(json("{\"menu.home\": \"Home\", \"state.low\": \"Low\", \"view.title\": \"Overview\"}"),
        b.localization().get("default"), "used keys only");
    assertEquals(json("{\"view.title\": \"Genel\"}"), b.localization().get("tr"), "every locale");
    assertFalse(Json.write(b.views().stream().filter(d -> d.name().equals("machine-overview")).findFirst().orElseThrow().body())
        .contains("/api/master/"), "the realm is replaced by the placeholder");
  }

  private static List<String> builtinNames(ObjectNode a) {
    List<String> out = new ArrayList<>();
    a.get("requires").get("builtins").forEach(b -> out.add(b.get("name").textValue()));
    return out;
  }

  public void testWithoutDependenciesAndAllKeys() {
    FakeRealm r = PackagingFixtures.source();
    ExportPlanner.Plan plan =
        ExportPlanner.plan(PackagingFixtures.request(false, "all", new Root("view", "machine-overview")), r, "t", PackagingFixtures.GENERATOR);
    List<String> rows = names(plan.answer().get("items"));
    assertTrue(rows.contains("view:machine-overview") && !rows.contains("view:app-shell"), "the root only");
    assertFalse(rows.contains("widget:line-chart"), "no custom widget");
    assertTrue(plan.bundle().localization().get("default").has("unused.key"), "all keys");
    assertEquals(1, plan.answer().get("requires").get("assets").size(), "requirements still listed");
  }

  public void testProblems() {
    FakeRealm r = PackagingFixtures.source();
    r.widgets.get("line-chart").version = 0;
    r.widgets.get("line-chart").status = "DRAFT";
    r.views.get("machine-overview").theme = null;
    ((ObjectNode) r.views.get("machine-overview").content.get("UI").get("Widgets").get(1).get("Properties"))
        .put("State", "gone-state");
    ExportPlanner.Plan plan =
        ExportPlanner.plan(PackagingFixtures.request(true, "used", new Root("view", "machine-overview")), r, "t", PackagingFixtures.GENERATOR);
    JsonNode problems = plan.answer().get("problems");
    assertEquals(
        json("[{\"kind\": \"widget\", \"ref\": \"line-chart\", \"message\": \"was never published; not packed\"},"
            + " {\"kind\": \"state\", \"ref\": \"gone-state\", \"message\": \"does not exist in this realm; not packed\"}]"),
        problems, "problems");
    assertApiError(400, () -> ExportPlanner.plan(PackagingFixtures.request(true, "used", new Root("view", "nothing")), r, "t",
        PackagingFixtures.GENERATOR), "unknown root");
  }

  public void testRealmPlaceholderRewrites() {
    ObjectNode c = obj("{\"Data\": {"
        + "\"A\": {\"SourceType\": \"CUSTOM_REST\", \"Config\": {\"path\": \"/api/master/asset/query\"}},"
        + "\"B\": {\"SourceType\": \"CUSTOM_REST\", \"Config\": {\"path\": \"/other/master/x\"}},"
        + "\"C\": {\"SourceType\": \"ASSET_QUERY\", \"Config\": {\"path\": \"/api/master/x\"}}}}");
    JsonNode out = ContentRewrite.toPlaceholder(c);
    assertEquals("/api/{realm}/asset/query", out.at("/Data/A/Config/path").textValue(), "placeholder");
    assertEquals("/other/master/x", out.at("/Data/B/Config/path").textValue(), "not an /api/ path");
    assertEquals("/api/master/x", out.at("/Data/C/Config/path").textValue(), "only CUSTOM_REST");
    assertEquals("/api/master/asset/query", c.at("/Data/A/Config/path").textValue(), "the input is not changed");
    JsonNode back = ContentRewrite.fromPlaceholder(out, "tenant-b");
    assertEquals("/api/tenant-b/asset/query", back.at("/Data/A/Config/path").textValue(), "import");
    assertEquals("/api/master/x", ContentRewrite.fromPlaceholder(c, "tenant-b").at("/Data/C/Config/path").textValue(),
        "a fixed realm is left as it is");
    assertEquals("/api/master/asset/query", ContentRewrite.fromPlaceholder(c, "tenant-b").at("/Data/A/Config/path").textValue(),
        "only the placeholder is replaced");
  }

  public void testAssetRewrite() {
    String a = PackagingFixtures.ASSET;
    String b = PackagingFixtures.MAPPED;
    ObjectNode c = obj("{\"Data\": {\"A\": {\"Config\": {\"assetId\": \"" + a + "\", \"other\": \"" + a + "\"}, "
        + "\"Parameters\": {\"parentId\": \"" + a + "\"}}}}");
    JsonNode out = ContentRewrite.mapAssets(c, Map.of(a, b));
    assertEquals(b, out.at("/Data/A/Config/assetId").textValue(), "Config.assetId");
    assertEquals(b, out.at("/Data/A/Parameters/parentId").textValue(), "Parameters.parentId");
    assertEquals(a, out.at("/Data/A/Config/other").textValue(), "unknown members untouched");
    assertEquals(a, c.at("/Data/A/Config/assetId").textValue(), "input unchanged");
  }

  public void testKeysOfWidgetCodeAndManifest() {
    // Keys a custom widget asks for (code literals, manifest localizationKeys) are "used"; built-ins add none.
    FakeRealm r = PackagingFixtures.source();
    r.locales.get("default").tokens().set("ctx.unrelated", obj("{\"value\": \"x\"}"));
    FakeRealm.W w = r.widgets.get("line-chart");
    w.code = PackagingFixtures.CODE.replace("export default class W {}",
        "export default class W { mount(root, ctx) { root.title = ctx.t('unused.key') + ctx.t('code.missing'); } }");
    w.manifest.set("localizationKeys", Json.parse("[\"menu.*\", \"exact.missing\", \"nothing.*\"]"));
    r.views.get("machine-overview").displayName = "Overview";
    ((ObjectNode) r.views.get("machine-overview").content.at("/UI/Widgets/0/Properties")).put("title", "Plain");
    ExportPlanner.Plan plan =
        ExportPlanner.plan(PackagingFixtures.request(true, "used", new Root("view", "machine-overview")), r, "t", PackagingFixtures.GENERATOR);
    assertEquals(json("{\"menu.home\": \"Home\", \"state.low\": \"Low\", \"unused.key\": \"Unused\"}"),
        plan.bundle().localization().get("default"), "code literal and prefix entry; no built-in or unknown keys");
    // The widget as a root without dependencies still brings its own keys.
    ExportPlanner.Plan alone =
        ExportPlanner.plan(PackagingFixtures.request(false, "used", new Root("widget", "line-chart")), r, "t", PackagingFixtures.GENERATOR);
    assertEquals(json("{\"menu.home\": \"Home\", \"unused.key\": \"Unused\"}"),
        alone.bundle().localization().get("default"), "the widget's keys");
  }
}
