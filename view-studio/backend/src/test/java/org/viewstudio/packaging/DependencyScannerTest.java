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
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.Function;
import org.viewstudio.Limits;
import org.viewstudio.api.Json;
import org.viewstudio.packaging.DependencyScanner.Found;
import org.viewstudio.packaging.DependencyScanner.Item;
import org.viewstudio.packaging.DependencyScanner.Ref;
import org.viewstudio.packaging.DependencyScanner.Root;
import org.viewstudio.packaging.DependencyScanner.ViewInput;
import org.viewstudio.packaging.DependencyScanner.WidgetDef;
import org.viewstudio.testing.TestCase;

public class DependencyScannerTest extends TestCase {

  static final String ASSET = "4cdWlxPiQ8OcTyy3ldXzBC";
  static final String ASSET2 = "5cdWlxPiQ8OcTyy3ldXzBD";

  /** The built-in manifests from the JAR resources (the class path of the tests). */
  static JsonNode builtinManifest(String name) {
    try (InputStream in = DependencyScannerTest.class.getClassLoader().getResourceAsStream("builtin/" + name + "/manifest.json")) {
      if (in == null) {
        throw new IllegalStateException("no manifest for " + name);
      }
      return Json.parse(new String(in.readAllBytes(), StandardCharsets.UTF_8));
    } catch (IOException e) {
      throw new IllegalStateException(e);
    }
  }

  static final List<String> BUILTINS =
      List.of("flex-container", "grid-container", "value-display", "button", "text-input", "data-table",
          "echarts-chart", "absolute-container", "view-slot", "menu-nav", "locale-select", "theme-select");

  static Function<String, WidgetDef> builtins() {
    Map<String, WidgetDef> m = new HashMap<>();
    for (String n : BUILTINS) {
      m.put(n, new WidgetDef(builtinManifest(n), true));
    }
    return m::get;
  }

  static ObjectNode node(String id, String type, String props) {
    ObjectNode n = obj("{\"Properties\": {\"Id\": \"" + id + "\", \"Type\": \"" + type + "\", \"Area\": \"UI\"}, \"Widgets\": []}");
    if (props != null) {
      ((ObjectNode) n.get("Properties")).setAll(obj(props));
    }
    return n;
  }

  static ObjectNode doc(ObjectNode... children) {
    ObjectNode d = obj("{\"schemaVersion\": 1, \"UI\": {\"Properties\": {\"Id\": \"root\", \"Type\": \"flex-container\", "
        + "\"Area\": \"View\"}, \"Widgets\": []}, \"Data\": {}, \"DataBindings\": [], \"Events\": []}");
    ArrayNode w = (ArrayNode) d.get("UI").get("Widgets");
    for (ObjectNode c : children) {
      w.add(c);
    }
    return d;
  }

  static Ref find(List<Ref> refs, String kind, String ref) {
    for (Ref r : refs) {
      if (r.kind().equals(kind) && r.ref().equals(ref)) {
        return r;
      }
    }
    return null;
  }

  // ------------------------------------------------------------------------------------------- view rows

  public void testViewWidgetsLayoutAndTheme() {
    ObjectNode d = doc(node("a", "button", null), node("b", "value-display", null));
    List<Ref> refs = DependencyScanner.view(new ViewInput("Title", "app-shell", "night", d), builtins());
    Ref flex = find(refs, "widget", "flex-container");
    assertEquals(List.of("content.UI.Properties.Type"), flex.paths(), "root type path");
    assertEquals(List.of("content.UI.Widgets[0].Properties.Type"), find(refs, "widget", "button").paths(), "child");
    Ref layout = find(refs, "view", "app-shell");
    assertEquals("layout", layout.role(), "layout role");
    assertEquals(List.of("layoutViewId"), layout.paths(), "layout path");
    Ref theme = find(refs, "theme", "night");
    assertEquals(List.of("themeId"), theme.paths(), "theme path");
    assertEquals("theme", theme.role(), "theme role");
  }

  public void testNavigateTargetFromConfigView() {
    ObjectNode d = doc();
    ((ObjectNode) d.get("Data")).set("Go", obj("{\"Id\": \"go\", \"SourceType\": \"NAVIGATE\", \"Config\": {\"view\": \"machine-detail\"}}"));
    ((ObjectNode) d.get("Data")).set("Url", obj("{\"Id\": \"u\", \"SourceType\": \"NAVIGATE\", \"Config\": {\"url\": \"https://x.org\"}}"));
    // A non-NAVIGATE source with a "view" member is not a navigation target.
    ((ObjectNode) d.get("Data")).set("Q", obj("{\"Id\": \"q\", \"SourceType\": \"ASSET_QUERY\", \"Config\": {\"view\": \"other-view\"}}"));
    List<Ref> refs = DependencyScanner.view(new ViewInput("T", null, null, d), builtins());
    Ref nav = find(refs, "view", "machine-detail");
    assertEquals("navigation", nav.role(), "navigation role");
    assertEquals(List.of("content.Data.Go.Config.view"), nav.paths(), "path");
    assertEquals(null, find(refs, "view", "other-view"), "only NAVIGATE sources navigate");
  }

  public void testEditorMarkedMenuStateAndColumns() {
    ObjectNode d =
        doc(
            node("m", "menu-nav", "{\"Menu\": \"main\", \"Orientation\": \"main-like\"}"),
            node("v", "value-display", "{\"State\": \"machine-state\"}"),
            node("t", "data-table", "{\"Columns\": [{\"field\": \"a\", \"state\": \"temp-state\"}, {\"field\": \"b\"}]}"));
    List<Ref> refs = DependencyScanner.view(new ViewInput("T", null, null, d), builtins());
    Ref menu = find(refs, "menu", "main");
    assertEquals(List.of("content.UI.Widgets[0].Properties.Menu"), menu.paths(), "menu path");
    assertEquals(null, find(refs, "menu", "main-like"), "a select editor is no reference");
    assertEquals(List.of("content.UI.Widgets[1].Properties.State"), find(refs, "state", "machine-state").paths(), "state");
    assertEquals(
        List.of("content.UI.Widgets[2].Properties.Columns[0].state"), find(refs, "state", "temp-state").paths(),
        "state member of a column");
  }

  public void testThemeEditorOfACustomWidget() {
    JsonNode manifest = obj("{\"properties\": {\"Skin\": {\"baseType\": \"STRING\", \"editor\": \"theme\"}, "
        + "\"Other\": {\"baseType\": \"STRING\", \"editor\": \"text\"}}}");
    ObjectNode d = doc(node("s", "skinner", "{\"Skin\": \"dark-theme\", \"Other\": \"light-theme\"}"));
    List<Ref> refs =
        DependencyScanner.view(new ViewInput("T", null, null, d), n -> "skinner".equals(n) ? new WidgetDef(manifest, false) : null);
    assertEquals("theme", find(refs, "theme", "dark-theme").role(), "editor theme");
    assertEquals(null, find(refs, "theme", "light-theme"), "text editor is no reference");
  }

  public void testUnmarkedBuiltinPropertiesAreDocumentedAndOnlyForBuiltins() {
    ObjectNode d =
        doc(
            node("s", "view-slot", "{\"DefaultView\": \"home-page\"}"),
            node("t", "theme-select", "{\"Themes\": [\"day\", \"night\"], \"Theme\": \"ignored\"}"));
    List<Ref> refs = DependencyScanner.view(new ViewInput("T", null, null, d), builtins());
    assertEquals("navigation", find(refs, "view", "home-page").role(), "DefaultView is a navigation target");
    assertEquals(List.of("content.UI.Widgets[1].Properties.Themes[1]"), find(refs, "theme", "night").paths(), "Themes");
    assertEquals(null, find(refs, "theme", "ignored"), "Theme is an output");
    // The shipped manifests declare these with the references hint, so a copy (a clone) keeps them.
    List<Ref> clone =
        DependencyScanner.view(
            new ViewInput("T", null, null, d), n -> new WidgetDef(builtinManifest(n), false));
    assertEquals("navigation", find(clone, "view", "home-page").role(), "a clone with the hint");
    assertEquals("theme", find(clone, "theme", "day").role(), "a clone with the hint");
    // A custom widget that happens to be called view-slot, without the hint, gets no special treatment.
    List<Ref> custom =
        DependencyScanner.view(
            new ViewInput("T", null, null, d), n -> new WidgetDef(withoutHints(builtinManifest(n)), false));
    assertEquals(null, find(custom, "view", "home-page"), "only built-ins");
    assertEquals(null, find(custom, "theme", "day"), "only built-ins");
    // A built-in whose stored manifest predates the hint (built-ins not synced since): the same references.
    List<Ref> old =
        DependencyScanner.view(
            new ViewInput("T", null, null, d), n -> new WidgetDef(withoutHints(builtinManifest(n)), true));
    assertEquals(find(refs, "view", "home-page"), find(old, "view", "home-page"), "fallback DefaultView");
    assertEquals(find(refs, "theme", "night"), find(old, "theme", "night"), "fallback Themes");
  }

  static JsonNode withoutHints(JsonNode manifest) {
    ObjectNode m = (ObjectNode) manifest.deepCopy();
    m.get("properties").properties().forEach(e -> ((ObjectNode) e.getValue()).remove("references"));
    return m;
  }

  public void testReferencesHintOfACustomWidget() {
    JsonNode manifest = obj("{\"properties\": {"
        + "\"States\": {\"baseType\": \"JSON\", \"references\": \"state\"},"
        + "\"Target\": {\"baseType\": \"STRING\", \"references\": \"view\"},"
        + "\"Menus\": {\"baseType\": \"JSON\", \"references\": \"menu\"},"
        + "\"Skins\": {\"baseType\": \"JSON\", \"references\": \"theme\"},"
        + "\"Plain\": {\"baseType\": \"JSON\"}}}");
    ObjectNode d = doc(node("c", "custom-panel", "{"
        + "\"States\": {\"temperature\": \"temp-state\", \"rows\": [{\"state\": \"line-state\"}, 3, true, null],"
        + " \"bad\": \"Not A Name\"},"
        + "\"Target\": \"detail-page\","
        + "\"Menus\": [\"main-menu\"],"
        + "\"Skins\": \"[\\\"night\\\"]\","
        + "\"Plain\": [\"plain-state\"]}"));
    List<Ref> refs = DependencyScanner.view(
        new ViewInput("T", null, null, d), n -> "custom-panel".equals(n) ? new WidgetDef(manifest, false) : null);
    assertEquals(List.of("content.UI.Widgets[0].Properties.States.temperature"), find(refs, "state", "temp-state").paths(),
        "a map value");
    assertEquals(List.of("content.UI.Widgets[0].Properties.States.rows[0].state"), find(refs, "state", "line-state").paths(),
        "any depth");
    assertEquals("state", find(refs, "state", "line-state").role(), "role state");
    assertEquals(null, find(refs, "state", "temperature"), "member names are not references");
    assertEquals(null, find(refs, "state", "Not A Name"), "not a name");
    assertEquals("navigation", find(refs, "view", "detail-page").role(), "a STRING view reference");
    assertEquals(List.of("content.UI.Widgets[0].Properties.Menus[0]"), find(refs, "menu", "main-menu").paths(), "menu");
    assertEquals(null, find(refs, "theme", "night"), "JSON text is one string, not parsed");
    assertEquals(null, find(refs, "state", "plain-state"), "no hint, no reference");
  }

  public void testWidgetLocalizationKeysFromCodeAndManifest() {
    String code = "export default class W { mount(el, ctx) { el.textContent = ctx.t('app.title', 'App');"
        + " ctx.t(\"app.line\"); this.ctx.t(`app.tpl`); ctx.t(key); ctx.t('a.' + n); ctx.t(`x.${n}`); t('bare.key'); } }";
    ObjectNode manifest = obj("{\"localizationKeys\": [\"app.status.*\", \"exact.key\", \"nothing.*\", \"bad key\"]}");
    Function<String, java.util.Collection<String>> known =
        prefix -> List.of("app.status.run", "app.status.stop", "app.statusx", "other.key").stream()
            .filter(k -> k.startsWith(prefix)).toList();
    List<Ref> refs = DependencyScanner.widget(List.of("echarts@5.5.0"), code, manifest, false, known);
    assertTrue(find(refs, "library", "echarts@5.5.0") != null, "libraries stay");
    for (String k : List.of("app.title", "app.line", "app.tpl")) {
      assertEquals(List.of("code"), find(refs, "localizationKey", k).paths(), k + " from the code");
      assertEquals("text", find(refs, "localizationKey", k).role(), "role text");
    }
    for (String k : List.of("key", "bare.key", "a.")) {
      assertEquals(null, find(refs, "localizationKey", k), "dynamic or not a member call: " + k);
    }
    assertEquals(List.of("manifest.localizationKeys[1]"), find(refs, "localizationKey", "exact.key").paths(), "exact");
    assertEquals(List.of("manifest.localizationKeys[0]"), find(refs, "localizationKey", "app.status.run").paths(),
        "prefix expanded");
    assertTrue(find(refs, "localizationKey", "app.status.stop") != null, "prefix expanded");
    assertEquals(null, find(refs, "localizationKey", "app.statusx"), "prefix ends with the dot");
    assertEquals(6L, refs.stream().filter(r -> r.kind().equals("localizationKey")).count(), "keys");
    // A built-in contributes its libraries only: its texts are the system layer.
    List<Ref> builtin = DependencyScanner.widget(List.of("echarts@5.5.0"), code, manifest, true, known);
    assertEquals(List.of("library"), builtin.stream().map(Ref::kind).distinct().toList(), "built-in");
    // The one-argument form is the dependencies only.
    assertEquals(1, DependencyScanner.widget(List.of("echarts@5.5.0")).size(), "dependencies only");
    assertTrue(DependencyScanner.keyEntryMatches("app.*", "app.a.b"), "prefix match");
    assertFalse(DependencyScanner.keyEntryMatches("app.*", "app"), "the prefix alone is no match");
    assertTrue(DependencyScanner.keyEntryMatches("a.b", "a.b") && !DependencyScanner.keyEntryMatches("a.b", "a.bc"), "exact");
  }

  public void testEditorMappingOfTheBuiltinManifests() {
    // The mapping listed in docs/packaging.md: every built-in property with a reference editor.
    Map<String, String> found = new TreeMap<>();
    for (String n : BUILTINS) {
      JsonNode props = builtinManifest(n).get("properties");
      props.properties().forEach(e -> {
        String ed = e.getValue().path("editor").asText("");
        if (DependencyScanner.EDITOR_KINDS.containsKey(ed) || DependencyScanner.COLUMNS_EDITOR.equals(ed)) {
          found.put(n + "." + e.getKey(), ed);
        }
      });
    }
    assertEquals(
        Map.of("data-table.Columns", "columns", "menu-nav.Menu", "menu", "value-display.State", "state"),
        found, "reference editors of the built-ins");
    // The fallback properties (BUILTIN_PROPERTIES) are declared with the references hint, with the same kind.
    Map<String, String> hinted = new TreeMap<>();
    for (String n : BUILTINS) {
      builtinManifest(n).get("properties").properties().forEach(e -> {
        if (e.getValue().has("references")) {
          hinted.put(n + "." + e.getKey(), e.getValue().get("references").asText());
        }
      });
    }
    assertEquals(Map.of("view-slot.DefaultView", "view", "theme-select.Themes", "theme"), hinted, "references hints");
    DependencyScanner.BUILTIN_PROPERTIES.forEach((w, props) -> props.forEach((p, bp) -> {
      assertTrue(builtinManifest(w).get("properties").has(p), w + "." + p + " exists");
      DependencyScanner.BuiltinProperty declared = DependencyScanner.REFERENCE_KINDS.get(hinted.get(w + "." + p));
      assertEquals(bp.kind(), declared.kind(), w + "." + p + " kind");
      assertEquals(bp.role(), declared.role(), w + "." + p + " role");
    }));
    assertEquals(Set.of("menu", "state", "theme"), DependencyScanner.EDITOR_KINDS.keySet(), "ManifestValidator editors");
  }

  public void testMissingWidgetContributesOnlyTypeAndTokens() {
    ObjectNode d = doc(node("x", "gone-widget", "{\"Menu\": \"main\", \"Label\": \"[[gone.label]]\", \"State\": \"s-1\"}"));
    List<Ref> refs = DependencyScanner.view(new ViewInput("T", null, null, d), n -> null);
    assertTrue(find(refs, "widget", "gone-widget") != null, "type");
    assertTrue(find(refs, "localizationKey", "gone.label") != null, "token");
    assertEquals(null, find(refs, "menu", "main"), "no manifest, no menu");
    assertEquals(null, find(refs, "state", "s-1"), "no manifest, no state");
    // A null lookup function behaves the same.
    assertTrue(find(DependencyScanner.view(new ViewInput("T", null, null, d), null), "widget", "gone-widget") != null, "null");
  }

  public void testTokensInDisplayNameNestedPropertiesAndConfig() {
    ObjectNode d =
        doc(node("a", "button", "{\"Label\": \"[[btn.go]] and [[btn.go]]\", "
            + "\"Deep\": {\"x\": [\"plain\", {\"y\": \"[[deep.key]]\"}]}}"));
    ((ObjectNode) d.get("Data")).set(
        "Q", obj("{\"Id\": \"q\", \"SourceType\": \"ASSET_QUERY\", \"Config\": {\"title\": \"[[cfg.key]]\", \"live\": true}}"));
    List<Ref> refs = DependencyScanner.view(new ViewInput("[[view.title]]", null, null, d), builtins());
    assertEquals(List.of("displayName"), find(refs, "localizationKey", "view.title").paths(), "display name");
    assertEquals(List.of("content.UI.Widgets[0].Properties.Label"), find(refs, "localizationKey", "btn.go").paths(),
        "one path per place");
    assertEquals(
        List.of("content.UI.Widgets[0].Properties.Deep.x[1].y"), find(refs, "localizationKey", "deep.key").paths(),
        "nested value");
    assertEquals(List.of("content.Data.Q.Config.title"), find(refs, "localizationKey", "cfg.key").paths(), "config");
  }

  public void testTokenEdgeCases() {
    assertEquals(Set.of(), DependencyScanner.tokens(null), "null");
    assertEquals(Set.of(), DependencyScanner.tokens("[[]]"), "empty");
    assertEquals(Set.of(), DependencyScanner.tokens("[[ spaced ]]"), "spaces are no key");
    assertEquals(Set.of(), DependencyScanner.tokens("[[-lead]]"), "must start with a letter or digit");
    assertEquals(Set.of("a.b"), DependencyScanner.tokens("x [[a.b]] y"), "simple");
    assertEquals(List.of("a", "b"), new ArrayList<>(DependencyScanner.tokens("[[a]][[b]][[a]]")), "order, distinct");
    assertEquals(Set.of("in"), DependencyScanner.tokens("[[[in]]]"), "nested brackets: the runtime matches the inner");
    assertEquals(Set.of(), DependencyScanner.tokens("[[a"), "unclosed");
    assertEquals(Set.of(), DependencyScanner.tokens("[[" + "k".repeat(121) + "]]"), "longer than a key");
    assertEquals(Set.of("k".repeat(120)), DependencyScanner.tokens("[[" + "k".repeat(120) + "]]"), "longest key");
  }

  public void testAssets() {
    ObjectNode d = doc();
    ObjectNode data = (ObjectNode) d.get("Data");
    data.set("A", obj("{\"Id\": \"a\", \"SourceType\": \"ASSET_ATTRIBUTES\", \"Config\": {\"assetId\": \"" + ASSET + "\"}}"));
    data.set("B", obj("{\"Id\": \"b\", \"SourceType\": \"ASSET_QUERY\", \"Config\": {\"parentId\": \"" + ASSET2
        + "\", \"live\": true}, \"Parameters\": {\"assetId\": \"" + ASSET + "\"}}"));
    data.set("C", obj("{\"Id\": \"c\", \"SourceType\": \"ASSET_QUERY\", \"Config\": {\"parentId\": \"not-an-id\", "
        + "\"other\": \"" + ASSET2.replace('D', 'E') + "\"}}"));
    List<Ref> refs = DependencyScanner.view(new ViewInput("T", null, null, d), builtins());
    assertEquals(
        List.of("content.Data.A.Config.assetId", "content.Data.B.Parameters.assetId"), find(refs, "asset", ASSET).paths(),
        "assetId in Config and Parameters");
    assertEquals(List.of("content.Data.B.Config.parentId"), find(refs, "asset", ASSET2).paths(), "parentId");
    assertEquals(null, find(refs, "asset", ASSET2.replace('D', 'E')), "unknown members are ignored");
    assertEquals(2L, refs.stream().filter(r -> r.kind().equals("asset")).count(), "two assets");
  }

  public void testAtMostTwentyPaths() {
    List<ObjectNode> nodes = new ArrayList<>();
    for (int i = 0; i < 30; i++) {
      nodes.add(node("b" + i, "button", null));
    }
    List<Ref> refs = DependencyScanner.view(new ViewInput("T", null, null, doc(nodes.toArray(new ObjectNode[0]))), builtins());
    assertEquals(Limits.REFERENCE_PATHS, find(refs, "widget", "button").paths().size(), "paths capped");
  }

  public void testWidgetMenuAndStateRows() {
    List<Ref> w = DependencyScanner.widget(List.of("echarts@5.5.0", "@scope/lib@1.0.0"));
    assertEquals(List.of("dependencies[1]"), find(w, "library", "@scope/lib@1.0.0").paths(), "library");
    JsonNode items = json("[{\"id\": \"a\", \"label\": \"[[menu.home]]\", \"linkType\": \"VIEW\", \"destination\": \"home\"},"
        + " {\"id\": \"b\", \"label\": \"More\", \"linkType\": \"MENU\", \"destination\": \"more\"},"
        + " {\"id\": \"c\", \"label\": \"Sub\", \"linkType\": \"MENU\", \"items\": ["
        + "   {\"id\": \"d\", \"label\": \"Deep\", \"linkType\": \"VIEW\", \"destination\": \"deep-view\"}]},"
        + " {\"id\": \"e\", \"label\": \"Web\", \"linkType\": \"HYPERLINK\", \"destination\": \"https://x.org\"}]");
    List<Ref> m = DependencyScanner.menu("[[menu.title]]", items);
    assertEquals(List.of("label"), find(m, "localizationKey", "menu.title").paths(), "menu label");
    assertEquals(List.of("items[0].label"), find(m, "localizationKey", "menu.home").paths(), "item label");
    assertEquals(List.of("items[0].destination"), find(m, "view", "home").paths(), "VIEW item");
    assertEquals("menu", find(m, "menu", "more").role(), "MENU item");
    assertEquals(List.of("items[2].items[0].destination"), find(m, "view", "deep-view").paths(), "nested item");
    assertEquals(5, m.size(), "two keys, two views, one menu; no hyperlink reference");
    List<Ref> s = DependencyScanner.state("[[state.name]]", json("[{\"op\": \"gt\", \"label\": \"[[state.hot]]\"}, {\"op\": \"default\"}]"));
    assertEquals(List.of("rules[0].label"), find(s, "localizationKey", "state.hot").paths(), "rule label");
    assertEquals(List.of("displayName"), find(s, "localizationKey", "state.name").paths(), "state display name");
  }

  // ------------------------------------------------------------------------------------------- closure

  /** A catalog over fixed reference lists; a name absent from the map does not exist. */
  static DependencyScanner.Catalog catalog(Map<String, List<Ref>> objects, int[] lookups) {
    return (kind, name) -> {
      lookups[0]++;
      List<Ref> refs = objects.get(kind + ":" + name);
      return refs == null ? Optional.empty() : Optional.of(new Found(refs, null));
    };
  }

  static Ref ref(String kind, String name, String role) {
    return new Ref(kind, name, role, List.of("p"));
  }

  public void testClosureFollowsReferencesWithACycleGuard() {
    Map<String, List<Ref>> o = new HashMap<>();
    o.put("view:page", List.of(ref("view", "shell", "layout"), ref("widget", "chart", "widget"), ref("menu", "main", "menu"),
        ref("asset", ASSET, "asset")));
    o.put("view:shell", List.of(ref("menu", "main", "menu"), ref("widget", "button", "widget")));
    o.put("menu:main", List.of(ref("view", "page", "navigation"), ref("menu", "sub", "menu"), ref("view", "other", "navigation")));
    o.put("menu:sub", List.of(ref("menu", "main", "menu"), ref("localizationKey", "k.a", "text")));
    o.put("view:other", List.of(ref("view", "other", "navigation")));
    o.put("widget:chart", List.of(ref("library", "echarts@5.5.0", "dependency")));
    o.put("widget:button", List.of());
    o.put("library:echarts@5.5.0", List.of());
    int[] lookups = {0};
    List<Item> deep = DependencyScanner.closure(List.of(new Root("view", "page")), catalog(o, lookups), true, 2000);
    List<String> got = deep.stream().map(i -> i.kind() + ":" + i.ref()).toList();
    assertEquals(
        List.of("widget:button", "widget:chart", "library:echarts@5.5.0", "view:other", "view:shell", "menu:main",
            "menu:sub", "localizationKey:k.a", "asset:" + ASSET),
        got, "closure in answer order, root and cycles excluded");
    Item main = deep.stream().filter(i -> i.ref().equals("main")).findFirst().orElseThrow();
    assertEquals(3, main.via().size(), "main is reached from page, shell and sub");
    Item key = deep.stream().filter(i -> i.kind().equals("localizationKey")).findFirst().orElseThrow();
    assertTrue(key.missing(), "a key the catalog does not know is missing");
    assertEquals("layout", deep.stream().filter(i -> i.ref().equals("shell")).findFirst().orElseThrow().role(), "layout");
    assertTrue(lookups[0] < 30, "every object looked up once or twice: " + lookups[0]);

    List<Item> direct = DependencyScanner.closure(List.of(new Root("view", "page")), catalog(o, new int[1]), false, 2000);
    assertEquals(4, direct.size(), "direct references only");
  }

  public void testClosureCeiling() {
    Map<String, List<Ref>> o = new HashMap<>();
    // A chain of 30 views: v0 -> v1 -> ... -> v29.
    for (int i = 0; i < 30; i++) {
      o.put("view:v" + i, i < 29 ? List.of(ref("view", "v" + (i + 1), "navigation")) : List.of());
    }
    assertEquals(29, DependencyScanner.closure(List.of(new Root("view", "v0")), catalog(o, new int[1]), true, 29).size(), "at the ceiling");
    assertApiError(400, () -> DependencyScanner.closure(List.of(new Root("view", "v0")), catalog(o, new int[1]), true, 28),
        "beyond the ceiling");
  }

  // ------------------------------------------------------------------------------------------- performance

  /**
   * docs/packaging.md, "Where used (incoming)": the usage scan must answer within one second for 500 views of 100 nodes. This measures the
   * Java part of the worst case (no database pre-filter: every view is a candidate): parse the stored JSON text of 500
   * views and scan each. The measured time is printed.
   */
  public void testUsageScanOf500ViewsOf100Nodes() {
    List<String> stored = new ArrayList<>();
    for (int v = 0; v < 500; v++) {
      List<ObjectNode> nodes = new ArrayList<>();
      for (int n = 0; n < 99; n++) {
        String type = switch (n % 4) {
          case 0 -> "button";
          case 1 -> "value-display";
          case 2 -> "data-table";
          default -> "menu-nav";
        };
        String props = switch (n % 4) {
          case 0 -> "{\"Label\": \"[[btn.label" + n + "]]\"}";
          case 1 -> "{\"State\": \"state-" + (n % 7) + "\"}";
          case 2 -> "{\"Columns\": [{\"field\": \"a\", \"state\": \"s-col\"}, {\"field\": \"b\"}]}";
          default -> "{\"Menu\": \"menu-" + (v % 5) + "\"}";
        };
        nodes.add(node("n" + n, type, props));
      }
      stored.add(Json.write(doc(nodes.toArray(new ObjectNode[0]))));
    }
    Function<String, WidgetDef> defs = builtins();
    // Warm up once, then measure.
    scanAll(stored, defs);
    long start = System.nanoTime();
    int users = scanAll(stored, defs);
    long ms = (System.nanoTime() - start) / 1_000_000;
    System.out.println("    usage scan of 500 views x 100 nodes: " + ms + " ms (" + users + " users of menu-0)");
    assertEquals(100, users, "every fifth view uses menu-0");
    assertTrue(ms < 1000, "within one second: " + ms + " ms");
  }

  private static int scanAll(List<String> stored, Function<String, WidgetDef> defs) {
    int users = 0;
    for (String s : stored) {
      for (Ref r : DependencyScanner.view(new ViewInput("T", null, null, Json.parseStored(s)), defs)) {
        if (r.kind().equals("menu") && r.ref().equals("menu-0")) {
          users++;
        }
      }
    }
    return users;
  }
}
