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
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;
import org.viewstudio.api.Json;

/** Realms and bundles shared by the packaging tests. */
final class PackagingFixtures {

  static final String ASSET = "4cdWlxPiQ8OcTyy3ldXzBC";
  static final String MAPPED = "7xyWlxPiQ8OcTyy3ldXzBQ";
  static final String CODE = "import * as echarts from 'echarts';\nexport const manifest = {};\nexport default class W {}\n";
  static final Bundle.Generator GENERATOR = new Bundle.Generator("view-studio", "0.1.0", 2);

  private PackagingFixtures() {}

  static ObjectNode obj(String text) {
    return (ObjectNode) Json.parse(text);
  }

  static ObjectNode manifest(String name) {
    return obj(
        """
        {"name": "%s", "displayName": "Line chart", "category": "Charts", "icon": "chart-line",
         "isContainer": false, "isFlexContainer": false, "defaultSize": {"width": 400, "height": 300},
         "properties": {
           "title": {"baseType": "STRING", "isBindingTarget": true, "defaultValue": "Chart", "localizable": true,
                     "editor": "text"},
           "data": {"baseType": "DATATABLE", "isBindingTarget": true, "isBindingSource": false, "defaultValue": []}
         },
         "events": ["Clicked"], "services": []}
        """.formatted(name));
  }

  static ObjectNode node(String id, String type, String props) {
    ObjectNode n = obj("{\"Properties\": {\"Id\": \"" + id + "\", \"Type\": \"" + type + "\", \"Area\": \"UI\"}, \"Widgets\": []}");
    if (props != null) {
      ((ObjectNode) n.get("Properties")).setAll(obj(props));
    }
    return n;
  }

  static ObjectNode doc(ObjectNode... children) {
    ObjectNode d = obj("{\"schemaVersion\": 1, \"UI\": {\"Properties\": {\"Id\": \"view-root\", \"Type\": \"flex-container\", "
        + "\"Area\": \"View\"}, \"Widgets\": []}, \"Data\": {}, \"DataBindings\": [], \"Events\": []}");
    ArrayNode w = (ArrayNode) d.get("UI").get("Widgets");
    for (ObjectNode c : children) {
      w.add(c);
    }
    return d;
  }

  /**
   * A realm with built-ins only, as the lazy sync leaves a realm without libraries: every shipped built-in, published,
   * except {@code echarts-chart}, which stays a draft until an {@code echarts} library is there.
   */
  static FakeRealm empty(String realm) {
    FakeRealm r = new FakeRealm(realm);
    for (org.viewstudio.builtin.BuiltinWidgets.Definition d : FakeRealm.SHIPPED) {
      r.shippedBuiltin(d.name(), d.imports().isEmpty(), List.of());
    }
    return r;
  }

  /**
   * The source realm of docs/packaging.md: layout {@code app-shell} (view-slot, menu-nav of menu {@code main}), page
   * {@code machine-overview} (custom widget {@code line-chart} with library {@code echarts@5.5.0}, value-display with
   * state {@code machine-state}, a CUSTOM_REST source, an asset, a NAVIGATE to {@code machine-detail} with its required
   * parameter), page {@code machine-detail}, theme {@code night-shift}, localization {@code default} and {@code tr}.
   */
  static FakeRealm source() {
    FakeRealm r = empty("master");
    r.libraries.put("echarts@5.5.0", new Bundle.Library("echarts", "5.5.0", "ESM", "echarts.esm.min.js",
        "text/javascript", "export default {};\n".getBytes(StandardCharsets.UTF_8)));
    r.libraryIds.put("echarts@5.5.0", UUID.randomUUID());
    FakeRealm.W w = new FakeRealm.W();
    w.version = 2;
    w.status = "PUBLISHED";
    w.code = CODE;
    w.css = ".x { color: red; }";
    w.manifest = manifest("line-chart");
    w.dependencies = List.of("echarts@5.5.0");
    r.widgets.put("line-chart", w);
    r.themes.put("night-shift", new ImportPlanner.ThemeState(UUID.randomUUID(), 3, "Night shift", null, true,
        obj("{\"--vs-surface\": \"#12181f\"}")));
    r.states.put("machine-state", new ImportPlanner.StateState(UUID.randomUUID(), 1, "Machine state", null, "NUMBER",
        Json.parse("[{\"op\": \"lt\", \"value\": 60, \"label\": \"[[state.low]]\", \"style\": {\"tone\": \"critical\"}},"
            + " {\"op\": \"default\", \"label\": \"Good\", \"style\": {\"tone\": \"good\"}}]")));
    r.locales.put("default", new ImportPlanner.LocaleState(1, obj(
        "{\"view.title\": {\"value\": \"Overview\"}, \"state.low\": {\"value\": \"Low\"}, \"menu.home\": {\"value\": \"Home\"}, "
            + "\"unused.key\": {\"value\": \"Unused\"}}")));
    r.locales.put("tr", new ImportPlanner.LocaleState(1, obj("{\"view.title\": {\"value\": \"Genel\"}}")));
    r.menus.put("main", new ImportPlanner.MenuState(UUID.randomUUID(), 1, "[[menu.home]]", null,
        Json.parse("[\"read:insights\"]"),
        Json.parse("[{\"id\": \"a\", \"label\": \"Overview\", \"linkType\": \"VIEW\", \"destination\": \"machine-overview\","
            + " \"allowedRoles\": [\"write:insights\"]}]")));

    r.view("app-shell", "LAYOUT",
        doc(node("menu", "menu-nav", "{\"Menu\": \"main\"}"), node("slot", "view-slot", "{\"DefaultView\": \"machine-overview\"}")),
        true);
    FakeRealm.V detail = r.view("machine-detail", "PAGE", doc(node("b", "button", "{\"Label\": \"Back\"}")), true);
    detail.parameters = obj("{\"assetId\": {\"baseType\": \"STRING\", \"required\": true}}");
    detail.layout = "app-shell";

    ObjectNode content =
        doc(node("chart", "line-chart", "{\"title\": \"[[view.title]]\"}"),
            node("state", "value-display", "{\"State\": \"machine-state\"}"));
    ObjectNode data = (ObjectNode) content.get("Data");
    data.set("Rest", obj("{\"Id\": \"rest\", \"SourceType\": \"CUSTOM_REST\", \"Config\": {\"path\": \"/api/master/asset/query\", "
        + "\"method\": \"POST\"}}"));
    data.set("Machine", obj("{\"Id\": \"machine\", \"SourceType\": \"ASSET_ATTRIBUTES\", \"Config\": {\"assetId\": \"" + ASSET + "\"}}"));
    data.set("Go", obj("{\"Id\": \"go\", \"SourceType\": \"NAVIGATE\", \"Config\": {\"view\": \"machine-detail\", "
        + "\"params\": {\"assetId\": \"" + ASSET + "\"}}}"));
    FakeRealm.V overview = r.view("machine-overview", "PAGE", content, true);
    overview.displayName = "[[view.title]]";
    overview.layout = "app-shell";
    overview.theme = "night-shift";
    return r;
  }

  static ExportPlanner.Request request(boolean deps, String localization, DependencyScanner.Root... roots) {
    return new ExportPlanner.Request(List.of(roots), deps, localization, "bundle");
  }

  static Bundle export(FakeRealm r, DependencyScanner.Root... roots) {
    return ExportPlanner.plan(request(true, "used", roots), r, "2026-12-16T10:00:00Z", GENERATOR).bundle();
  }

  static byte[] zip(FakeRealm r, DependencyScanner.Root... roots) {
    return BundleWriter.write(export(r, roots));
  }

  static ImportPlanner.Options options(ImportPlanner.Mode mode, boolean admin, String realm) {
    return new ImportPlanner.Options(mode, true, java.util.Map.of(), admin, realm);
  }

  static JsonNode content(FakeRealm r, String view) {
    return r.views.get(view).content;
  }
}
