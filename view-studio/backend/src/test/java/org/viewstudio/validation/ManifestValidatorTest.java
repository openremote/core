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

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.List;
import org.viewstudio.api.ApiException;
import org.viewstudio.testing.TestCase;

public class ManifestValidatorTest extends TestCase {

  private static ObjectNode base() {
    return obj(
        """
        {"name": "line-chart", "displayName": "Line chart", "category": "Charts", "icon": "chart-line",
         "isContainer": false, "isFlexContainer": false, "defaultSize": {"width": 400, "height": 300},
         "properties": {
           "title": {"baseType": "STRING", "isBindingTarget": true, "defaultValue": "Chart", "localizable": true,
                     "editor": "text"},
           "data": {"baseType": "DATATABLE", "isBindingTarget": true, "isBindingSource": false, "defaultValue": []},
           "selectedRow": {"baseType": "JSON", "isBindingSource": true, "isBindingTarget": false},
           "color": {"baseType": "STRING", "editor": "select", "options": ["red", "green"], "defaultValue": "red"}
         },
         "events": ["RowSelected", "Clicked"], "services": ["Refresh"]}
        """);
  }

  /** The documented example manifest (the widget contract, docs/widgets.md), as JSON. */
  private static ObjectNode documentedExample() {
    return obj(
        """
        {"name": "echarts-line", "displayName": "ECharts Line Chart", "category": "Charts",
         "isContainer": false, "isFlexContainer": false, "defaultSize": {"width": 480, "height": 300},
         "properties": {
           "data": {"baseType": "DATATABLE", "isBindingTarget": true, "isBindingSource": false, "defaultValue": []},
           "title": {"baseType": "STRING", "isBindingTarget": true, "defaultValue": "[[chart.title]]", "localizable": true},
           "yMin": {"baseType": "NUMBER", "isBindingTarget": true, "defaultValue": null},
           "selectedPoint": {"baseType": "JSON", "isBindingSource": true, "isBindingTarget": false}
         },
         "events": ["PointClicked", "RangeChanged"],
         "services": ["Resize", "ResetZoom", "ExportPNG"]}
        """);
  }

  private static ObjectNode container() {
    ObjectNode m = base();
    m.put("name", "flex-box");
    m.put("isContainer", true);
    m.put("isFlexContainer", true);
    return m;
  }

  private List<ApiException.Detail> validate(ObjectNode m) {
    return ManifestValidator.validate(m, "line-chart");
  }

  private ObjectNode prop(ObjectNode m, String name) {
    return (ObjectNode) m.get("properties").get(name);
  }

  public void testAcceptsValidManifests() {
    assertValid(validate(base()), "base manifest");
    assertValid(ManifestValidator.validate(documentedExample(), "echarts-line"), "the documented example");
    assertValid(ManifestValidator.validate(container(), "flex-box"), "flex container");
    assertValid(ManifestValidator.validate(base(), null), "without name comparison");
    ObjectNode minimal =
        obj(
            """
            {"name": "abc", "displayName": "A", "category": "C", "defaultSize": {"width": 16, "height": 4000},
             "properties": {}, "events": [], "services": []}
            """);
    assertValid(ManifestValidator.validate(minimal, "abc"), "minimal manifest");
    ObjectNode withNulls = base();
    withNulls.putNull("icon");
    withNulls.putNull("isContainer");
    withNulls.putNull("isFlexContainer");
    assertValid(validate(withNulls), "null counts as absent for optional members");
  }

  public void testDefaultsPerType() {
    ObjectNode m = base();
    ObjectNode props = (ObjectNode) m.get("properties");
    props.set("s", json("{\"baseType\": \"STRING\", \"defaultValue\": \"x\"}"));
    props.set("n", json("{\"baseType\": \"NUMBER\", \"defaultValue\": 1.5}"));
    props.set("b", json("{\"baseType\": \"BOOLEAN\", \"defaultValue\": true}"));
    props.set("d", json("{\"baseType\": \"DATETIME\", \"defaultValue\": \"2026-01-01T00:00:00Z\"}"));
    props.set("d2", json("{\"baseType\": \"DATETIME\", \"defaultValue\": 0}"));
    props.set("t", json("{\"baseType\": \"DATATABLE\", \"defaultValue\": {\"columns\": [], \"rows\": []}}"));
    props.set("t2", json("{\"baseType\": \"DATATABLE\", \"defaultValue\": [{\"a\": 1}]}"));
    props.set("t3", json("{\"baseType\": \"DATATABLE\", \"defaultValue\": []}"));
    props.set("j", json("{\"baseType\": \"JSON\", \"defaultValue\": [1, 2]}"));
    props.set("a", json("{\"baseType\": \"ANY\", \"defaultValue\": {\"x\": 1}}"));
    props.set("z", json("{\"baseType\": \"NUMBER\", \"defaultValue\": null}"));
    assertValid(validate(m), "matching defaults, DATATABLE in object and array form");

    props.set("n", json("{\"baseType\": \"NUMBER\", \"defaultValue\": \"1\"}"));
    props.set("b", json("{\"baseType\": \"BOOLEAN\", \"defaultValue\": 1}"));
    props.set("d", json("{\"baseType\": \"DATETIME\", \"defaultValue\": \"tomorrow\"}"));
    props.set("t", json("{\"baseType\": \"DATATABLE\", \"defaultValue\": \"rows\"}"));
    props.set("t2", json("{\"baseType\": \"DATATABLE\", \"defaultValue\": [1]}"));
    props.set("s", json("{\"baseType\": \"STRING\", \"defaultValue\": 5}"));
    List<ApiException.Detail> d = validate(m);
    assertProblem(d, "manifest.properties.n.defaultValue", "does not match base type NUMBER");
    assertProblem(d, "manifest.properties.b.defaultValue", "does not match base type BOOLEAN");
    assertProblem(d, "manifest.properties.d.defaultValue", "does not match base type DATETIME");
    assertProblem(d, "manifest.properties.t.defaultValue", "does not match base type DATATABLE");
    assertProblem(d, "manifest.properties.t2.defaultValue", "does not match base type DATATABLE");
    assertProblem(d, "manifest.properties.s.defaultValue", "does not match base type STRING");
    assertEquals(6, d.size(), "exactly the six mismatches");
  }

  public void testRootMustBeObject() {
    assertProblem(ManifestValidator.validate(json("[]"), null), "manifest", "must be an object");
    assertProblem(ManifestValidator.validate(null, null), "manifest", "is required");
  }

  public void testUnknownTopLevelMember() {
    ObjectNode m = base();
    m.put("version", 2);
    assertProblem(validate(m), "manifest.version", "unknown property");
  }

  public void testName() {
    ObjectNode m = base();
    m.remove("name");
    assertProblem(validate(m), "manifest.name", "is required");
    m.put("name", "Line_Chart");
    assertProblem(validate(m), "manifest.name", "must match");
    m.put("name", "bar-chart");
    assertProblem(validate(m), "manifest.name", "must equal the widget name line-chart");
    m.put("name", 5);
    assertProblem(validate(m), "manifest.name", "must be a string");
  }

  public void testDisplayNameAndCategory() {
    ObjectNode m = base();
    m.remove("displayName");
    assertProblem(validate(m), "manifest.displayName", "is required");
    m.put("displayName", "   ");
    assertProblem(validate(m), "manifest.displayName", "must not be blank");
    m.put("displayName", "x".repeat(121));
    assertProblem(validate(m), "manifest.displayName", "at most 120");
    m.put("displayName", "😀".repeat(120));
    assertValid(validate(m), "120 code points (240 UTF-16 units) are accepted");
    m.put("category", "c".repeat(61));
    assertProblem(validate(m), "manifest.category", "at most 60");
    m.remove("category");
    assertProblem(validate(m), "manifest.category", "is required");
  }

  public void testIcon() {
    ObjectNode m = base();
    m.put("icon", "Chart Line");
    assertProblem(validate(m), "manifest.icon", "must match");
  }

  public void testContainerAndFlexContainer() {
    ObjectNode m = base();
    m.put("isFlexContainer", true);
    assertProblem(validate(m), "manifest.isFlexContainer", "may only be true when isContainer is true");
    m.remove("isContainer");
    assertProblem(validate(m), "manifest.isFlexContainer", "may only be true when isContainer is true");
    ObjectNode c = container();
    c.put("isFlexContainer", false);
    assertValid(ManifestValidator.validate(c, "flex-box"), "a container that is not a flex container");
    c.remove("isFlexContainer");
    assertValid(ManifestValidator.validate(c, "flex-box"), "isFlexContainer is optional");
    m = base();
    m.put("isContainer", "yes");
    m.put("isFlexContainer", 1);
    List<ApiException.Detail> d = validate(m);
    assertProblem(d, "manifest.isContainer", "must be a boolean");
    assertProblem(d, "manifest.isFlexContainer", "must be a boolean");
    assertTrue(ManifestValidator.isContainer(container()), "isContainer helper true");
    assertFalse(ManifestValidator.isContainer(base()), "isContainer helper false");
  }

  public void testDefaultSize() {
    ObjectNode m = base();
    m.remove("defaultSize");
    assertValid(validate(m), "defaultSize is optional");
    m.putNull("defaultSize");
    assertValid(validate(m), "defaultSize null is the same as absent");
    m.set("defaultSize", json("{\"width\": 15, \"height\": 4001}"));
    List<ApiException.Detail> d = validate(m);
    assertProblem(d, "manifest.defaultSize.width", "between 16 and 4000");
    assertProblem(d, "manifest.defaultSize.height", "between 16 and 4000");
    m.set("defaultSize", json("{\"width\": 100.5, \"depth\": 3}"));
    d = validate(m);
    assertProblem(d, "manifest.defaultSize.width", "must be an integer");
    assertProblem(d, "manifest.defaultSize.height", "is required");
    assertProblem(d, "manifest.defaultSize.depth", "unknown property");
    m.set("defaultSize", json("[100, 100]"));
    assertProblem(validate(m), "manifest.defaultSize", "must be an object");
  }

  public void testPropertiesContainer() {
    ObjectNode m = base();
    m.remove("properties");
    assertProblem(validate(m), "manifest.properties", "is required");
    m.set("properties", json("[]"));
    assertProblem(validate(m), "manifest.properties", "must be an object");
    ObjectNode many = twoHundredProperties();
    m.set("properties", many);
    assertValid(validate(m), "200 properties are allowed");
    many.set("p200", json("{\"baseType\": \"ANY\"}"));
    assertProblem(validate(m), "manifest.properties", "at most 200");
    m = base();
    ((ObjectNode) m.get("properties")).set("my-prop", json("{\"baseType\": \"ANY\"}"));
    assertProblem(validate(m), "manifest.properties.my-prop", "property name must match");
  }

  private static ObjectNode twoHundredProperties() {
    ObjectNode props = org.viewstudio.api.Json.newObject();
    for (int i = 0; i < 200; i++) {
      props.set("p" + i, json("{\"baseType\": \"ANY\"}"));
    }
    return props;
  }

  public void testPropertyDefinition() {
    ObjectNode m = base();
    ((ObjectNode) m.get("properties")).set("x", json("\"STRING\""));
    assertProblem(validate(m), "manifest.properties.x", "must be an object");

    m = base();
    prop(m, "title").put("label", "Title");
    assertProblem(validate(m), "manifest.properties.title.label", "unknown property");

    m = base();
    prop(m, "title").remove("baseType");
    assertProblem(validate(m), "manifest.properties.title.baseType", "is required");

    m = base();
    prop(m, "title").put("baseType", "TEXT");
    // Exactly the example of the docs/api.md error body.
    assertProblem(validate(m), "manifest.properties.title.baseType", "unknown base type TEXT");

    m = base();
    prop(m, "title").put("type", "STRING");
    prop(m, "title").put("default", "x");
    List<ApiException.Detail> d = validate(m);
    assertProblem(d, "manifest.properties.title.type", "unknown property");
    assertProblem(d, "manifest.properties.title.default", "unknown property");

    m = base();
    prop(m, "title").put("isBindingTarget", "yes");
    prop(m, "title").put("isBindingSource", 1);
    d = validate(m);
    assertProblem(d, "manifest.properties.title.isBindingTarget", "must be a boolean");
    assertProblem(d, "manifest.properties.title.isBindingSource", "must be a boolean");
    for (boolean target : List.of(true, false)) {
      for (boolean source : List.of(true, false)) {
        m = base();
        prop(m, "title").put("isBindingTarget", target);
        prop(m, "title").put("isBindingSource", source);
        assertValid(validate(m), "isBindingTarget " + target + ", isBindingSource " + source);
      }
    }
  }

  public void testLocalizable() {
    ObjectNode m = base();
    prop(m, "data").put("localizable", false);
    assertProblem(validate(m), "manifest.properties.data.localizable", "only allowed for base type STRING");
    m = base();
    prop(m, "title").put("localizable", "yes");
    assertProblem(validate(m), "manifest.properties.title.localizable", "must be a boolean");
  }

  public void testEditorAndOptions() {
    ObjectNode m = base();
    prop(m, "title").put("editor", "slider");
    assertProblem(validate(m), "manifest.properties.title.editor", "must be one of");
    for (String e : List.of("text", "number", "toggle", "color", "code")) {
      prop(m, "title").put("editor", e);
      assertValid(validate(m), "editor " + e);
    }
    // columns: the builder's table column editor, JSON properties only (an additive value of the editor hint).
    prop(m, "title").put("editor", "columns");
    assertProblem(validate(m), "manifest.properties.title.editor", "only allowed for base type JSON");
    prop(m, "title").put("baseType", "JSON").put("editor", "columns").remove("localizable");
    assertValid(validate(m), "editor columns on JSON");
    // menu: a picker of the realm's menus (menu-nav), STRING properties only.
    prop(m, "title").put("editor", "menu");
    assertProblem(validate(m), "manifest.properties.title.editor", "menu is only allowed for base type STRING");
    m = base();
    prop(m, "title").put("editor", "menu");
    assertValid(validate(m), "editor menu on STRING");
    // state and theme: pickers of the realm's state definitions and themes (docs/presentation.md), STRING only.
    for (String hint : new String[] {"state", "theme"}) {
      m = base();
      prop(m, "title").put("editor", hint);
      assertValid(validate(m), "editor " + hint + " on STRING");
      prop(m, "title").put("baseType", "NUMBER").remove("localizable");
      prop(m, "title").remove("defaultValue");
      assertProblem(
          validate(m), "manifest.properties.title.editor", hint + " is only allowed for base type STRING");
    }
    m = base();
    prop(m, "title").put("editor", "states");
    assertProblem(validate(m), "manifest.properties.title.editor", "columns, menu, state, theme");

    m = base();
    prop(m, "title").set("options", json("[\"a\"]"));
    assertProblem(validate(m), "manifest.properties.title.options", "only allowed with editor select");

    m = base();
    prop(m, "color").remove("options");
    assertProblem(validate(m), "manifest.properties.color.options", "is required for editor select");

    m = base();
    prop(m, "color").set("options", json("[]"));
    assertProblem(validate(m), "manifest.properties.color.options", "non-empty array");

    m = base();
    prop(m, "color").set("options", json("[\"red\", 5, null, \"red\"]"));
    List<ApiException.Detail> d = validate(m);
    assertProblem(d, "manifest.properties.color.options[1]", "does not match base type STRING");
    assertProblem(d, "manifest.properties.color.options[2]", "must not be null");
    assertProblem(d, "manifest.properties.color.options[3]", "duplicate option");
  }

  public void testEventsAndServices() {
    ObjectNode m = base();
    m.remove("events");
    assertProblem(validate(m), "manifest.events", "is required");
    m.set("events", json("{}"));
    assertProblem(validate(m), "manifest.events", "must be an array");
    m.set("events", json("[\"clicked\", 3, \"Clicked\", \"Clicked\"]"));
    List<ApiException.Detail> d = validate(m);
    assertProblem(d, "manifest.events[0]", "event name must match");
    assertProblem(d, "manifest.events[1]", "must be a string");
    assertProblem(d, "manifest.events[3]", "duplicate event Clicked");

    ArrayNode many = org.viewstudio.api.Json.newArray();
    for (int i = 0; i < 51; i++) {
      many.add("E" + i);
    }
    m = base();
    m.set("services", many);
    assertProblem(validate(m), "manifest.services", "at most 50");
    many.remove(50);
    assertValid(validate(m), "50 services are allowed");
    m.set("services", json("[\"Refresh\", \"Refresh\", \"reset\"]"));
    d = validate(m);
    assertProblem(d, "manifest.services[1]", "duplicate service Refresh");
    assertProblem(d, "manifest.services[2]", "service name must match");
    m.remove("services");
    assertProblem(validate(m), "manifest.services", "is required");
  }

  public void testCollectsAllProblems() {
    ObjectNode m = base();
    m.put("name", "BAD");
    m.put("icon", "BAD ICON");
    prop(m, "title").put("baseType", "TEXT");
    m.set("events", json("[\"bad\"]"));
    List<ApiException.Detail> d = validate(m);
    assertEquals(4, d.size(), "four independent problems reported together: " + d);
  }

  public void testCheckSizeAndStatus() {
    ManifestValidator.check(base(), "line-chart");
    assertTrue(true, "valid manifest passes check");
    ApiException invalid = assertApiError(400, () -> ManifestValidator.check(json("{}"), "x"), "invalid");
    assertEquals("Manifest is invalid", invalid.getMessage(), "message");
    ObjectNode big = base();
    prop(big, "title").put("defaultValue", "x".repeat(70_000));
    ApiException tooLarge = assertApiError(413, () -> ManifestValidator.check(big, "line-chart"), "over 64 KiB");
    assertEquals("TOO_LARGE", tooLarge.getCode(), "code");
  }

  public void testLocalizationKeys() {
    ObjectNode m = base();
    m.set("localizationKeys", json("[\"app.title\", \"app.status.*\", \"x\"]"));
    assertValid(validate(m), "exact keys and prefix forms");
    m.set("localizationKeys", json("[]"));
    assertValid(validate(m), "empty");
    m.putNull("localizationKeys");
    assertValid(validate(m), "null counts as absent");
    m.set("localizationKeys", json("[\"a\", \"a\", \"bad key\", 3, \"*\", \".*\", \"a.*.*\", \"a*\"]"));
    List<ApiException.Detail> d = validate(m);
    assertProblem(d, "manifest.localizationKeys[1]", "duplicate entry a");
    assertProblem(d, "manifest.localizationKeys[2]", "must be a localization key");
    assertProblem(d, "manifest.localizationKeys[3]", "must be a string");
    for (int i = 4; i < 8; i++) {
      assertProblem(d, "manifest.localizationKeys[" + i + "]", "or a prefix form <key>.*");
    }
    m.put("localizationKeys", "app.*");
    assertProblem(validate(m), "manifest.localizationKeys", "must be an array");
    ArrayNode many = m.putArray("localizationKeys");
    for (int i = 0; i <= ManifestValidator.MAX_LOCALIZATION_KEYS; i++) {
      many.add("k" + i);
    }
    assertProblem(validate(m), "manifest.localizationKeys", "at most 200 entries");
    assertTrue(ManifestValidator.isLocalizationKeyEntry("a.b.*") && !ManifestValidator.isLocalizationKeyEntry(null), "entry");
  }

  public void testReferencesHint() {
    ObjectNode m = base();
    prop(m, "selectedRow").put("references", "state");
    prop(m, "title").put("references", "view");
    assertValid(validate(m), "JSON and STRING");
    for (String kind : List.of("view", "menu", "theme", "state")) {
      prop(m, "title").put("references", kind);
      assertValid(validate(m), kind);
    }
    prop(m, "title").put("references", "widget");
    assertProblem(validate(m), "manifest.properties.title.references", "must be one of view, menu, theme, state");
    prop(m, "title").put("references", true);
    assertProblem(validate(m), "manifest.properties.title.references", "must be a string");
    prop(m, "title").remove("references");
    prop(m, "data").put("references", "state");
    assertProblem(validate(m), "manifest.properties.data.references", "only allowed for base type STRING or JSON");
  }
}
