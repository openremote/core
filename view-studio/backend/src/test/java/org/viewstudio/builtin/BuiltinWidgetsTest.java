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

package org.viewstudio.builtin;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import org.viewstudio.api.Json;
import org.viewstudio.builtin.BuiltinWidgets.Definition;
import org.viewstudio.builtin.BuiltinWidgets.Existing;
import org.viewstudio.builtin.BuiltinWidgets.Loaded;
import org.viewstudio.builtin.BuiltinWidgets.Plan;
import org.viewstudio.builtin.BuiltinWidgets.Resolution;
import org.viewstudio.builtin.BuiltinWidgets.ResourceReader;
import org.viewstudio.store.WidgetStore.NamedWidget;
import org.viewstudio.testing.TestCase;
import org.viewstudio.validation.ImportScanner;
import org.viewstudio.validation.ManifestValidator;
import org.viewstudio.web.ImportMaps;
import org.viewstudio.web.ImportMaps.ImportMap;
import org.viewstudio.web.ImportMaps.LibraryRef;
import org.viewstudio.web.WidgetPublishing;

/**
 * The shipped built-in definitions (resources {@code builtin/<name>/...} on the test class path, the same files as
 * in the JAR) and the pure parts of the installer: loading, change detection and planning.
 */
public class BuiltinWidgetsTest extends TestCase {

  /** The generated block of the Widget Studio (docs/widgets.md, "The generated manifest block"). */
  static final String BEGIN = "// @view-studio:manifest:begin";
  static final String BEGIN_LINE = BEGIN + " (generated from manifest.json; edit the Manifest tab)";
  static final String END = "// @view-studio:manifest:end";
  static final String EXPORT = "export const manifest = ";
  static final Pattern CAPITALISED = Pattern.compile("^[A-Z][A-Za-z0-9]*$");

  private static final ResourceReader CLASSPATH = BuiltinWidgets.classpath(BuiltinWidgetsTest.class.getClassLoader());

  private static Loaded loaded() {
    return BuiltinWidgets.load(CLASSPATH);
  }

  private static Definition definition(String name) {
    return loaded().definitions().stream().filter(d -> d.name().equals(name)).findFirst().orElseThrow();
  }

  private static String resource(String path) throws IOException {
    String text = CLASSPATH.read(path);
    if (text == null) {
      throw new IllegalStateException("missing resource " + path);
    }
    return text;
  }

  private static ImportMap map(LibraryRef... refs) {
    return ImportMaps.build("master", List.of(refs));
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Shipped definitions

  public void testAllTwelveLoadWithoutProblems() {
    Loaded l = loaded();
    assertEquals(Map.of(), l.errors(), "load problems");
    assertEquals(
        BuiltinWidgets.NAMES, l.definitions().stream().map(Definition::name).toList(), "twelve built-ins in order");
    assertEquals(12, BuiltinWidgets.NAMES.size(), "twelve names");
    assertEquals(List.of("view-slot", "menu-nav"), BuiltinWidgets.NAMES.subList(8, 10), "navigation built-ins");
    assertEquals(List.of("locale-select", "theme-select"), BuiltinWidgets.NAMES.subList(10, 12), "locale and theme last");
  }

  public void testEveryManifestValidatesAndNamesItsWidget() throws IOException {
    for (String name : BuiltinWidgets.NAMES) {
      JsonNode manifest = Json.parse(resource("builtin/" + name + "/manifest.json"));
      assertValid(ManifestValidator.validate(manifest, name), name + " manifest");
      ManifestValidator.checkSize(manifest);
      assertEquals(name, manifest.get("name").textValue(), name + " manifest name");
    }
  }

  public void testManifestBlockInCodeEqualsManifestJson() throws IOException {
    for (String name : BuiltinWidgets.NAMES) {
      String code = resource("builtin/" + name + "/widget.js").replace("\r\n", "\n");
      int begin = code.indexOf("\n" + BEGIN_LINE + "\n");
      int end = code.indexOf("\n" + END + "\n");
      assertTrue(begin > 0 && end > begin, name + ": marker lines present, on their own lines and in order");
      assertTrue(code.indexOf(BEGIN, begin + 2) < 0 && code.indexOf(END, end + 2) < 0, name + ": markers once");
      String body = code.substring(begin + 1 + BEGIN_LINE.length() + 1, end);
      assertTrue(body.startsWith(EXPORT) && body.endsWith(";"), name + ": block is 'export const manifest = {...};'");
      // Strict JSON (Json.parse rejects comments, single quotes, trailing commas and duplicate keys).
      JsonNode literal = Json.parse(body.substring(EXPORT.length(), body.length() - 1));
      JsonNode file = Json.parse(resource("builtin/" + name + "/manifest.json"));
      assertEquals(file, literal, name + ": exported manifest equals manifest.json");
      // Byte identical to what the Widget Studio writes, so that opening and saving a clone changes nothing else.
      assertEquals(EXPORT + renderCanonical(file) + ";", body, name + ": block is in the IDE's canonical layout");
    }
  }

  public void testCanonicalRenderingMatchesTheIdeRules() {
    JsonNode m =
        json(
            "{\"services\": [], \"icon\": \"x\", \"zz\": 1, \"name\": \"n\", \"defaultSize\": {\"height\": 2, \"width\": 1},"
                + " \"properties\": {\"B\": {\"editor\": \"text\", \"baseType\": \"STRING\", \"defaultValue\":"
                + " {\"b\": 1, \"a\": \"q\\\"\\n\"}}, \"A\": {\"baseType\": \"NUMBER\"}}, \"events\": [\"E\"]}");
    String expected =
        String.join(
            "\n",
            "{",
            "  \"name\": \"n\",",
            "  \"icon\": \"x\",",
            "  \"defaultSize\": {",
            "    \"width\": 1,",
            "    \"height\": 2",
            "  },",
            "  \"properties\": {",
            "    \"B\": {",
            "      \"baseType\": \"STRING\",",
            "      \"defaultValue\": {",
            "        \"a\": \"q\\\"\\n\",",
            "        \"b\": 1",
            "      },",
            "      \"editor\": \"text\"",
            "    },",
            "    \"A\": {",
            "      \"baseType\": \"NUMBER\"",
            "    }",
            "  },",
            "  \"events\": [",
            "    \"E\"",
            "  ],",
            "  \"services\": [],",
            "  \"zz\": 1",
            "}");
    assertEquals(expected, renderCanonical(m), "canonical order, property order kept, JSON.stringify(v, null, 2)");
  }

  // ---------------------------------------------------------------------------------------------------------------
  // A Java rendering of the IDE's manifestJson (view-studio/frontend/src/core/manifest.ts): canonical member order
  // and the layout of JavaScript's JSON.stringify(value, null, 2). Test only; the shipped files are text.

  static final List<String> MANIFEST_KEYS =
      List.of(
          "name", "displayName", "category", "icon", "isContainer", "isFlexContainer", "defaultSize", "properties",
          "events", "services");
  static final List<String> PROPERTY_KEYS =
      List.of("baseType", "isBindingTarget", "isBindingSource", "defaultValue", "localizable", "editor", "options");
  static final List<String> SIZE_KEYS = List.of("width", "height");

  /** The manifest's property order is kept (it comes from the text of manifest.json). */
  static String renderCanonical(JsonNode manifest) {
    StringBuilder out = new StringBuilder();
    writeObject(out, manifest, MANIFEST_KEYS, "", (key, value, indent) -> {
      if (key.equals("defaultSize") && value.isObject()) {
        writeObject(out, value, SIZE_KEYS, indent, (k, v, i) -> writeSorted(out, v, i));
      } else if (key.equals("properties") && value.isObject()) {
        List<String> order = new java.util.ArrayList<>();
        value.fieldNames().forEachRemaining(order::add);
        writeObject(out, value, order, indent, (prop, def, i) -> {
          if (def.isObject()) {
            writeObject(out, def, PROPERTY_KEYS, i, (k, v, j) -> writeSorted(out, v, j));
          } else {
            writeSorted(out, def, i);
          }
        });
      } else {
        writeSorted(out, value, indent);
      }
    });
    return out.toString();
  }

  private interface MemberWriter {
    void write(String key, JsonNode value, String indent);
  }

  private static void writeObject(StringBuilder out, JsonNode obj, List<String> first, String indent, MemberWriter w) {
    List<String> keys = new java.util.ArrayList<>();
    for (String k : first) {
      if (obj.has(k) && !keys.contains(k)) {
        keys.add(k);
      }
    }
    List<String> rest = new java.util.ArrayList<>();
    obj.fieldNames().forEachRemaining(k -> {
      if (!keys.contains(k)) {
        rest.add(k);
      }
    });
    rest.sort(null); // String.compareTo: UTF-16 code unit order, as the IDE's sort
    keys.addAll(rest);
    if (keys.isEmpty()) {
      out.append("{}");
      return;
    }
    String inner = indent + "  ";
    out.append("{\n");
    for (int i = 0; i < keys.size(); i++) {
      out.append(inner);
      writeString(out, keys.get(i));
      out.append(": ");
      w.write(keys.get(i), obj.get(keys.get(i)), inner);
      out.append(i < keys.size() - 1 ? ",\n" : "\n");
    }
    out.append(indent).append('}');
  }

  private static void writeSorted(StringBuilder out, JsonNode v, String indent) {
    if (v.isObject()) {
      writeObject(out, v, List.of(), indent, (k, x, i) -> writeSorted(out, x, i));
    } else if (v.isArray()) {
      if (v.isEmpty()) {
        out.append("[]");
        return;
      }
      String inner = indent + "  ";
      out.append("[\n");
      for (int i = 0; i < v.size(); i++) {
        out.append(inner);
        writeSorted(out, v.get(i), inner);
        out.append(i < v.size() - 1 ? ",\n" : "\n");
      }
      out.append(indent).append(']');
    } else if (v.isTextual()) {
      writeString(out, v.textValue());
    } else if (v.isIntegralNumber()) {
      out.append(v.bigIntegerValue());
    } else if (v.isNumber()) {
      java.math.BigDecimal d = v.decimalValue().stripTrailingZeros();
      if (d.signum() != 0 && (d.abs().compareTo(new java.math.BigDecimal("1e-6")) < 0
          || d.abs().compareTo(new java.math.BigDecimal("1e21")) >= 0)) {
        throw new IllegalStateException("number outside the plain range of JSON.stringify: " + d);
      }
      out.append(d.scale() <= 0 ? d.toBigInteger().toString() : d.toPlainString());
    } else {
      out.append(v.isNull() ? "null" : v.asText()); // true, false, null
    }
  }

  private static void writeString(StringBuilder out, String s) {
    out.append('"');
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      switch (c) {
        case '"' -> out.append("\\\"");
        case '\\' -> out.append("\\\\");
        case '\b' -> out.append("\\b");
        case '\f' -> out.append("\\f");
        case '\n' -> out.append("\\n");
        case '\r' -> out.append("\\r");
        case '\t' -> out.append("\\t");
        default -> {
          if (c < 0x20) {
            out.append(String.format("\\u%04x", (int) c));
          } else {
            out.append(c);
          }
        }
      }
    }
    out.append('"');
  }

  public void testPropertyKeysAreCapitalised() throws IOException {
    for (String name : BuiltinWidgets.NAMES) {
      JsonNode props = Json.parse(resource("builtin/" + name + "/manifest.json")).get("properties");
      props.properties()
          .forEach(e -> assertTrue(CAPITALISED.matcher(e.getKey()).matches(), name + ": property " + e.getKey()));
      assertTrue(props.size() > 0, name + ": has properties");
    }
  }

  /**
   * The example widget {@code examples/hello-widget} (docs/widgets.md, "A worked example") meets the same rules as a
   * built-in: a valid manifest, the IDE's block in the code, and the publish checks. build.sh runs the tests in
   * {@code view-studio/backend}, so the folder is {@code ../examples/hello-widget}.
   */
  public void testExampleWidgetValidatesAndPassesThePublishChecks() throws IOException {
    Path dir = Path.of("..", "examples", "hello-widget");
    assertTrue(Files.isDirectory(dir), "example folder found at " + dir.toAbsolutePath());
    JsonNode manifest = Json.parse(Files.readString(dir.resolve("manifest.json"), StandardCharsets.UTF_8));
    assertValid(ManifestValidator.validate(manifest, "status-pill"), "example manifest");
    ManifestValidator.checkSize(manifest);
    String code = Files.readString(dir.resolve("widget.js"), StandardCharsets.UTF_8).replace("\r\n", "\n");
    int begin = code.indexOf("\n" + BEGIN_LINE + "\n");
    int end = code.indexOf("\n" + END + "\n");
    assertTrue(begin > 0 && end > begin, "example: marker lines present and in order");
    String body = code.substring(begin + 1 + BEGIN_LINE.length() + 1, end);
    assertEquals(EXPORT + renderCanonical(manifest) + ";", body, "example: block is in the IDE's canonical layout");
    assertEquals(List.of(), ImportScanner.scan(code), "example: no imports");
    assertValid(WidgetPublishing.check(code, map()).problems(), "example publish checks");
  }

  public void testImportsExactlyEchartsInTheChartOnly() throws IOException {
    for (String name : BuiltinWidgets.NAMES) {
      String code = resource("builtin/" + name + "/widget.js");
      List<String> found = ImportScanner.scan(code).stream().map(ImportScanner.Specifier::value).toList();
      List<String> expected = name.equals("echarts-chart") ? List.of("echarts") : List.of();
      assertEquals(expected, found, name + " import specifiers");
      assertEquals(expected, definition(name).imports(), name + " definition imports");
    }
  }

  public void testDefaultAndManifestExports() throws IOException {
    for (String name : BuiltinWidgets.NAMES) {
      String code = resource("builtin/" + name + "/widget.js");
      assertTrue(ImportScanner.hasDefaultExport(code), name + " default export");
      assertTrue(ImportScanner.hasManifestExport(code), name + " manifest export");
    }
  }

  public void testPublishChecksPassWithEchartsAndFailWithoutForTheChartOnly() {
    ImportMap withEcharts = map(new LibraryRef("echarts", "5.5.0", "ESM", "echarts.esm.min.js"));
    ImportMap empty = map();
    for (Definition d : loaded().definitions()) {
      WidgetPublishing.Outcome ok = WidgetPublishing.check(d.code(), withEcharts);
      assertValid(ok.problems(), d.name() + " publish checks with echarts");
      WidgetPublishing.Outcome none = WidgetPublishing.check(d.code(), empty);
      assertEquals(d.name().equals("echarts-chart"), !none.isValid(), d.name() + " publish without echarts");
    }
  }

  public void testContainerFlags() {
    assertTrue(definition("flex-container").isContainer(), "flex is a container");
    assertTrue(definition("flex-container").manifest().get("isFlexContainer").booleanValue(), "flex container");
    assertTrue(definition("grid-container").isContainer(), "grid is a container");
    assertFalse(definition("grid-container").manifest().get("isFlexContainer").booleanValue(), "grid is not flex");
    assertTrue(definition("absolute-container").isContainer(), "absolute is a container");
    assertFalse(
        definition("absolute-container").manifest().get("isFlexContainer").booleanValue(), "absolute is not flex");
    // The reserved child layout properties (docs/views.md, "Layout") belong to the runtime, never to a container manifest.
    for (String container : List.of("flex-container", "grid-container", "absolute-container")) {
      JsonNode props = definition(container).manifest().get("properties");
      for (String reserved :
          List.of("Width", "Height", "FlexGrow", "FlexShrink", "AlignSelf", "GridColumn", "GridRow", "GridColumnSpan",
              "GridRowSpan", "Left", "Top", "ZIndex", "Visible")) {
        assertFalse(props.has(reserved), container + " does not declare " + reserved);
      }
    }
    for (String name :
        List.of("value-display", "button", "text-input", "data-table", "echarts-chart", "view-slot", "menu-nav",
            "locale-select", "theme-select")) {
      assertFalse(definition(name).isContainer(), name + " is not a container");
    }
  }

  /** docs/navigation.md, "`view-slot`" and "`menu-nav`": the navigation built-ins. */
  public void testViewSlotAndMenuNav() {
    JsonNode slot = definition("view-slot").manifest();
    assertEquals("Layout", slot.get("category").textValue(), "view-slot category");
    assertEquals(List.of("DefaultView", "Padding"), fieldNames(slot.get("properties")), "view-slot properties");
    assertEquals("STRING", slot.get("properties").get("DefaultView").get("baseType").textValue(), "DefaultView");
    assertEquals("NUMBER", slot.get("properties").get("Padding").get("baseType").textValue(), "Padding");
    JsonNode nav = definition("menu-nav").manifest();
    assertEquals("Navigation", nav.get("category").textValue(), "menu-nav category");
    JsonNode props = nav.get("properties");
    assertEquals(
        List.of("Menu", "Orientation", "Collapsed", "ShowIcons", "ActiveItem"), fieldNames(props), "menu-nav properties");
    assertEquals("menu", props.get("Menu").get("editor").textValue(), "Menu uses the menu picker");
    assertEquals("STRING", props.get("Menu").get("baseType").textValue(), "Menu is a STRING");
    assertTrue(props.get("Collapsed").get("isBindingSource").booleanValue()
        && props.get("Collapsed").get("isBindingTarget").booleanValue(), "Collapsed is target and source");
    assertTrue(props.get("ActiveItem").get("isBindingSource").booleanValue(), "ActiveItem is a source");
    assertEquals(List.of("ItemSelected"), names(nav.get("events")), "menu-nav events");
    assertEquals(List.of(), definition("menu-nav").imports(), "menu-nav imports nothing");
  }

  private static List<String> fieldNames(JsonNode o) {
    List<String> out = new java.util.ArrayList<>();
    o.fieldNames().forEachRemaining(out::add);
    return out;
  }

  public void testContractEventsAndServices() {
    assertEquals(List.of("Clicked"), names(definition("button").manifest().get("events")), "button events");
    assertEquals(
        List.of("Changed", "EnterPressed"), names(definition("text-input").manifest().get("events")), "input events");
    assertEquals(List.of("Clear"), names(definition("text-input").manifest().get("services")), "input services");
    assertEquals(
        List.of("RowSelected", "RowDoubleClicked"), names(definition("data-table").manifest().get("events")), "table");
    assertEquals(
        List.of("ClearSelection", "SelectFirstRow"),
        names(definition("data-table").manifest().get("services")),
        "table services");
    assertEquals(
        List.of("PointClicked", "RangeChanged"), names(definition("echarts-chart").manifest().get("events")), "chart");
    assertEquals(
        List.of("Resize", "ResetZoom", "ExportPNG"),
        names(definition("echarts-chart").manifest().get("services")),
        "chart services");
    JsonNode input = definition("text-input").manifest().get("properties").get("Text");
    assertTrue(input.get("isBindingSource").booleanValue() && input.get("isBindingTarget").booleanValue(), "Text");
    JsonNode table = definition("data-table").manifest().get("properties");
    assertEquals("JSON", table.get("SelectedRow").get("baseType").textValue(), "SelectedRow type");
    assertTrue(table.get("SelectedRow").get("isBindingSource").booleanValue(), "SelectedRow is a source");
    assertEquals("DATATABLE", table.get("SelectedRows").get("baseType").textValue(), "SelectedRows type");
    assertEquals("ANY", definition("value-display").manifest().get("properties").get("Value").get("baseType").textValue(),
        "Value is ANY");
  }

  private static List<String> names(JsonNode array) {
    return java.util.stream.StreamSupport.stream(array.spliterator(), false).map(JsonNode::textValue).toList();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Loading problems are reported, never thrown

  public void testBrokenDefinitionIsReportedNotThrown() {
    Map<String, String> files = new HashMap<>();
    ResourceReader real = CLASSPATH;
    ResourceReader reader =
        path -> {
          if (files.containsKey(path)) {
            return files.get(path);
          }
          return real.read(path);
        };
    files.put("builtin/button/manifest.json", "{\"name\": \"button\", \"displayName\": \"B\"}");
    files.put("builtin/value-display/widget.js", "import x from './local.js';\nexport default class W {}\n");
    files.put("builtin/grid-container/manifest.json", "{not json");
    files.put("builtin/text-input/widget.css", null);
    Loaded l = BuiltinWidgets.load(reader);
    assertEquals(List.of("grid-container", "value-display", "button", "text-input"),
        List.copyOf(l.errors().keySet()), "broken built-ins");
    assertEquals(BuiltinWidgets.NAMES.size() - 4, l.definitions().size(), "the others still load");
    assertTrue(l.errors().get("button").stream().anyMatch(p -> p.contains("manifest.properties")), "schema problem");
    assertTrue(l.errors().get("value-display").stream().anyMatch(p -> p.contains("not a bare package name")),
        "relative import");
    assertTrue(l.errors().get("value-display").stream().anyMatch(p -> p.contains("does not export manifest")),
        "missing manifest export");
    assertTrue(l.errors().get("grid-container").get(0).contains("not valid JSON"), "malformed manifest");
    assertTrue(l.errors().get("text-input").contains("widget.css is missing"), "missing CSS file");
    BuiltinWidgets b = new BuiltinWidgets(l);
    assertEquals(List.of("grid-container", "value-display", "button", "text-input"), b.brokenNames(), "broken names");
  }

  public void testReaderFailureIsReported() {
    Loaded l =
        BuiltinWidgets.load(
            path -> {
              throw new IOException("disk on fire");
            });
    assertEquals(BuiltinWidgets.NAMES.size(), l.errors().size(), "every built-in reported");
    assertTrue(l.errors().get("button").get(0).contains("disk on fire"), "cause kept");
    assertEquals(0, l.definitions().size(), "nothing loaded");
  }

  public void testLineEndingsAreNormalised() {
    Map<String, String> crlf = new HashMap<>();
    ResourceReader reader =
        path -> {
          String text = CLASSPATH.read(path);
          return text == null ? null : crlf.computeIfAbsent(path, p -> text.replace("\n", "\r\n"));
        };
    Loaded l = BuiltinWidgets.load(reader);
    assertEquals(Map.of(), l.errors(), "CRLF checkout loads");
    for (Definition d : l.definitions()) {
      assertEquals(definition(d.name()).hash(), d.hash(), d.name() + ": same hash with CRLF resources");
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Change detection

  public void testHashChangesWithCodeCssAndManifest() {
    ObjectNode m = (ObjectNode) json("{\"name\": \"x\", \"properties\": {\"A\": {\"baseType\": \"NUMBER\"}}}");
    String h = BuiltinWidgets.hash("code", "css", m);
    assertEquals(64, h.length(), "hex SHA-256");
    assertEquals(h, BuiltinWidgets.hash("code", "css", m.deepCopy()), "stable");
    assertFalse(h.equals(BuiltinWidgets.hash("code2", "css", m)), "code change");
    assertFalse(h.equals(BuiltinWidgets.hash("code", "css2", m)), "css change");
    ObjectNode m2 = m.deepCopy();
    m2.put("displayName", "X");
    assertFalse(h.equals(BuiltinWidgets.hash("code", "css", m2)), "manifest change");
    // Length prefixes: moving text between code and css changes the hash.
    assertFalse(BuiltinWidgets.hash("ab", "c", m).equals(BuiltinWidgets.hash("a", "bc", m)), "boundary");
    assertEquals(BuiltinWidgets.hash("c", null, m), BuiltinWidgets.hash("c", "", m), "null CSS counts as empty");
  }

  public void testHashIgnoresMemberOrderAndNumberFormat() {
    JsonNode a = json("{\"name\": \"x\", \"defaultSize\": {\"width\": 480, \"height\": 300}, \"n\": 8}");
    JsonNode b = json("{\"n\": 8.0, \"defaultSize\": {\"height\": 300, \"width\": 480}, \"name\": \"x\"}");
    assertEquals(BuiltinWidgets.canonical(a), BuiltinWidgets.canonical(b), "canonical form");
    assertEquals(BuiltinWidgets.hash("c", "s", a), BuiltinWidgets.hash("c", "s", b), "hash");
    assertEquals(
        "{\"a\":[1,\"x\\\"y\",true,null],\"b\":{}}",
        BuiltinWidgets.canonical(json("{\"b\": {}, \"a\": [1, \"x\\\"y\", true, null]}")),
        "canonical text");
    JsonNode c = json("[1, 2]");
    JsonNode d = json("[2, 1]");
    assertFalse(BuiltinWidgets.canonical(c).equals(BuiltinWidgets.canonical(d)), "array order matters");
  }

  public void testExistingFromStoredRow() {
    Definition d = definition("button");
    NamedWidget unpublished =
        new NamedWidget(
            java.util.UUID.randomUUID(), true, false, 0, 1, d.code(), d.css(), d.manifest(), null, null, null,
            List.of());
    Existing e = BuiltinWidgets.existing(unpublished);
    assertEquals(d.hash(), e.draftHash(), "draft hash of the stored definition");
    assertEquals(null, e.publishedHash(), "never published");
    NamedWidget published =
        new NamedWidget(
            java.util.UUID.randomUUID(), true, false, 3, 7, d.code(), d.css(), reordered(d.manifest()), d.code(),
            d.css(), reordered(d.manifest()), List.of());
    Existing p = BuiltinWidgets.existing(published);
    assertEquals(d.hash(), p.draftHash(), "jsonb member order does not matter");
    assertEquals(d.hash(), p.publishedHash(), "published hash");
    assertEquals(3, p.version(), "version");
  }

  /** The manifest with its top level members in reverse order, as jsonb might return them. */
  private static JsonNode reordered(JsonNode manifest) {
    ObjectNode out = Json.newObject();
    List<String> keys = new java.util.ArrayList<>();
    manifest.fieldNames().forEachRemaining(keys::add);
    java.util.Collections.reverse(keys);
    keys.forEach(k -> out.set(k, manifest.get(k).deepCopy()));
    return out;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Planning

  private static final String H = "shipped";
  private static final Resolution NO_IMPORTS = new Resolution(List.of(), List.of());

  public void testPlanAbsentRowIsInstalledAndPublished() {
    Plan p = BuiltinWidgets.plan(H, null, NO_IMPORTS);
    assertTrue(p.insert() && p.publish() && !p.updateDraft() && !p.skip() && !p.pending(), "install and publish");
  }

  public void testPlanUnchangedDoesNothing() {
    Plan p = BuiltinWidgets.plan(H, new Existing(true, 2, H, H, List.of()), NO_IMPORTS);
    assertFalse(p.insert() || p.updateDraft() || p.publish() || p.skip() || p.pending(), "nothing to do: " + p);
  }

  public void testPlanChangedDefinitionUpdatesAndRepublishes() {
    Plan p = BuiltinWidgets.plan(H, new Existing(true, 2, "old", "old", List.of()), NO_IMPORTS);
    assertTrue(p.updateDraft() && p.publish() && !p.insert(), "update and publish: " + p);
    Plan draftOnly = BuiltinWidgets.plan(H, new Existing(true, 2, "old", H, List.of()), NO_IMPORTS);
    assertTrue(draftOnly.updateDraft() && !draftOnly.publish(), "published side already current: " + draftOnly);
    Plan publishOnly = BuiltinWidgets.plan(H, new Existing(true, 0, H, null, List.of()), NO_IMPORTS);
    assertTrue(!publishOnly.updateDraft() && publishOnly.publish(), "draft current, never published: " + publishOnly);
  }

  public void testPlanForeignNameIsSkipped() {
    Plan p = BuiltinWidgets.plan(H, new Existing(false, 5, "x", "x", List.of()), NO_IMPORTS);
    assertTrue(p.skip() && !p.insert() && !p.updateDraft() && !p.publish(), "user widget untouched");
    Plan missing = BuiltinWidgets.plan(H, new Existing(false, 0, "x", null, List.of()),
        new Resolution(List.of(), List.of("echarts")));
    assertTrue(missing.skip() && !missing.pending(), "a skipped widget is not pending");
  }

  public void testPlanMissingImportStaysDraftWithoutError() {
    Resolution missing = new Resolution(List.of(), List.of("echarts"));
    Plan fresh = BuiltinWidgets.plan(H, null, missing);
    assertTrue(fresh.insert() && !fresh.publish() && fresh.pending(), "installed as draft, pending: " + fresh);
    assertEquals(List.of("echarts"), fresh.missing(), "missing specifiers");
    Plan published = BuiltinWidgets.plan(H, new Existing(true, 2, H, H, List.of("echarts@0.0.1-test")), missing);
    assertTrue(!published.publish() && !published.updateDraft() && published.pending(),
        "keeps its published version when the library is gone: " + published);
    Plan changed = BuiltinWidgets.plan(H, new Existing(true, 0, "old", null, List.of()), missing);
    assertTrue(changed.updateDraft() && !changed.publish(), "draft still updated: " + changed);
  }

  public void testPlanRepublishesWhenTheResolvedLibraryChanges() {
    Resolution now = new Resolution(List.of("echarts@5.5.0"), List.of());
    Plan p = BuiltinWidgets.plan(H, new Existing(true, 1, H, H, List.of("echarts@0.0.1-test")), now);
    assertTrue(p.publish() && !p.updateDraft(), "new dependency version: " + p);
    Plan same = BuiltinWidgets.plan(H, new Existing(true, 1, H, H, List.of("echarts@5.5.0")), now);
    assertFalse(same.publish(), "same dependency: " + same);
  }

  public void testResolve() {
    ImportMap m =
        map(
            new LibraryRef("echarts", "0.0.1-test", "ESM", "echarts.js"),
            new LibraryRef("echarts", "5.5.0", "ESM", "echarts.js"),
            new LibraryRef("leaflet", "1.9.4", "CSS", "leaflet.css"));
    Resolution r = BuiltinWidgets.resolve(List.of("echarts", "leaflet", "d3", "d3"), m);
    assertEquals(List.of("echarts@5.5.0"), r.dependencies(), "highest version, sorted");
    assertEquals(List.of("leaflet", "d3"), r.missing(), "a CSS library does not resolve an import; distinct");
    assertFalse(r.resolves(), "does not resolve");
    assertTrue(BuiltinWidgets.resolve(List.of(), m).resolves(), "no imports always resolve");
  }
}
