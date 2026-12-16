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

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.testing.TestCase;
import org.viewstudio.validation.ContentValidator.Mode;
import org.viewstudio.validation.ContentValidator.WidgetInfo;
import org.viewstudio.validation.ContentValidator.WidgetUse;

public class ContentValidatorTest extends TestCase {

  /** The example document of docs/views.md, "The document" (the view document format), copied verbatim. */
  private static final String DOCUMENT_EXAMPLE =
      """
      {
        "schemaVersion": 1,
        "UI": {
          "Properties": {"Id": "view-root", "Type": "flex-container", "Area": "View", "Direction": "column", "Gap": 12},
          "Widgets": [
            {"Properties": {"Id": "btn-1", "Type": "button", "Area": "UI", "Label": "[[btn.refresh]]"}, "Widgets": []}
          ]
        },
        "Data": {
          "MachinesQuery": {
            "Id": "ds-1", "SourceType": "ASSET_QUERY",
            "Config": {"assetTypes": ["MachineAsset"], "parentId": null},
            "AutoLoad": true, "LiveWebSocket": true, "RefreshIntervalSec": 0, "Parameters": {}
          }
        },
        "DataBindings": [
          {"Id": "b-1",
           "SourceArea": "Data", "SourceId": "MachinesQuery", "SourceProperty": "rows", "SourceBaseType": "DATATABLE",
           "TargetArea": "UI", "TargetId": "grid-1", "TargetProperty": "data", "TargetBaseType": "DATATABLE"}
        ],
        "Events": [
          {"Id": "e-1",
           "TriggerArea": "UI", "TriggerId": "btn-1", "TriggerEvent": "Clicked",
           "HandlerArea": "Data", "HandlerId": "MachinesQuery", "HandlerService": "Execute"}
        ]
      }
      """;

  private static final String REALM = "master";
  private static final Set<String> PARAMS = Set.of("assetId");

  /**
   * The example plus the widget {@code grid-1} that its binding targets (the example itself binds to a widget it
   * does not contain, see {@link #testDocumentExampleVerbatimMissesItsBindingTarget}). Widgets: [0] btn-1, [1]
   * grid-1.
   */
  private static ObjectNode doc() {
    ObjectNode d = obj(DOCUMENT_EXAMPLE);
    widgets(d).add(node("grid-1", "data-table"));
    return d;
  }

  private static List<ApiException.Detail> problems(JsonNode content) {
    return ContentValidator.validate(content, REALM, PARAMS).problems();
  }

  private static ObjectNode ui(ObjectNode d) {
    return (ObjectNode) d.get("UI");
  }

  private static ArrayNode widgets(ObjectNode d) {
    return (ArrayNode) d.get("UI").get("Widgets");
  }

  private static ObjectNode child(ObjectNode d, int i) {
    return (ObjectNode) widgets(d).get(i);
  }

  private static ObjectNode props(ObjectNode node) {
    return (ObjectNode) node.get("Properties");
  }

  private static ObjectNode source(ObjectNode d, String key) {
    return (ObjectNode) d.get("Data").get(key);
  }

  private static ObjectNode binding(ObjectNode d, int i) {
    return (ObjectNode) d.get("DataBindings").get(i);
  }

  private static ObjectNode event(ObjectNode d, int i) {
    return (ObjectNode) d.get("Events").get(i);
  }

  private static ObjectNode node(String id, String type) {
    ObjectNode n = Json.newObject();
    ObjectNode p = n.putObject("Properties");
    p.put("Id", id);
    p.put("Type", type);
    p.put("Area", "UI");
    n.putArray("Widgets");
    return n;
  }

  private static ObjectNode root(String id, String type) {
    ObjectNode n = node(id, type);
    props(n).put("Area", "View");
    return n;
  }

  private static ObjectNode bindingJson(
      String id, String sa, String sid, String sp, String sbt, String ta, String tid, String tp, String tbt) {
    ObjectNode b = Json.newObject();
    b.put("Id", id);
    b.put("SourceArea", sa);
    b.put("SourceId", sid);
    b.put("SourceProperty", sp);
    b.put("SourceBaseType", sbt);
    b.put("TargetArea", ta);
    b.put("TargetId", tid);
    b.put("TargetProperty", tp);
    b.put("TargetBaseType", tbt);
    return b;
  }

  private static ObjectNode eventJson(String id, String ta, String tid, String te, String ha, String hid, String hs) {
    ObjectNode e = Json.newObject();
    e.put("Id", id);
    e.put("TriggerArea", ta);
    e.put("TriggerId", tid);
    e.put("TriggerEvent", te);
    e.put("HandlerArea", ha);
    e.put("HandlerId", hid);
    e.put("HandlerService", hs);
    return e;
  }

  private static void addBinding(ObjectNode d, ObjectNode b) {
    ((ArrayNode) d.get("DataBindings")).add(b);
  }

  private static void addEvent(ObjectNode d, ObjectNode e) {
    ((ArrayNode) d.get("Events")).add(e);
  }

  // ---------------------------------------------------------------------------------------------- accepted

  public void testDocumentExampleVerbatimMissesItsBindingTarget() {
    List<ApiException.Detail> p = problems(obj(DOCUMENT_EXAMPLE));
    assertProblem(p, "content.DataBindings[0].TargetId", "unknown widget grid-1");
    assertEquals(1, p.size(), "the only problem of the verbatim example is its missing grid-1: " + p);
  }

  public void testDocumentExampleIsValid() {
    ContentValidator.Result r = ContentValidator.validate(doc(), REALM, Set.of());
    assertValid(r.problems(), "the example document with grid-1");
    assertTrue(r.isValid(), "isValid");
    assertEquals(Set.of("flex-container", "data-table", "button"), r.widgetNames(), "widget names used");
    assertEquals(
        List.of(
            new WidgetUse("content.UI", "flex-container", true),
            new WidgetUse("content.UI.Widgets[0]", "button", false),
            new WidgetUse("content.UI.Widgets[1]", "data-table", false)),
        r.widgetUses(),
        "widget uses with node paths, parents first");
  }

  public void testEmptyDocumentIsValid() {
    ObjectNode empty = ContentValidator.emptyDocument();
    assertValid(problems(empty), "empty document");
    assertEquals(
        json(
            """
            {"schemaVersion": 1,
             "UI": {"Properties": {"Id": "view-root", "Type": "flex-container", "Area": "View"}, "Widgets": []},
             "Data": {}, "DataBindings": [], "Events": []}
            """),
        empty,
        "the default content of a create without content");
    ObjectNode minimal = Json.newObject();
    minimal.put("schemaVersion", 1);
    minimal.set("UI", root("r", "abc"));
    assertValid(problems(minimal), "Data, DataBindings and Events are optional");
  }

  public void testOtherPropertiesAreWidgetValues() {
    ObjectNode d = doc();
    props(child(d, 0)).put("label-text", "x");
    props(child(d, 0)).set("Style", json("{\"color\": \"red\"}"));
    props(child(d, 0)).putNull("Nothing");
    assertValid(problems(d), "members of Properties besides Id, Type and Area are not checked");
  }

  // ---------------------------------------------------------------------------------------------- document level

  public void testDocumentShape() {
    assertProblem(problems(json("[]")), "content", "must be an object");
    assertProblem(problems(null), "content", "is required");
    ObjectNode d = doc();
    d.put("theme", "dark");
    assertProblem(problems(d), "content.theme", "unknown property");
    d = doc();
    d.remove("schemaVersion");
    assertProblem(problems(d), "content.schemaVersion", "is required");
    d.put("schemaVersion", 2);
    assertProblem(problems(d), "content.schemaVersion", "unknown schema version 2");
    d.put("schemaVersion", "1");
    assertProblem(problems(d), "content.schemaVersion", "must be an integer");
    d = doc();
    d.remove("UI");
    assertProblem(problems(d), "content.UI", "is required");
    d = doc();
    d.set("root", d.remove("UI"));
    List<ApiException.Detail> p = problems(d);
    assertProblem(p, "content.root", "unknown property");
    assertProblem(p, "content.UI", "is required");
  }

  // ---------------------------------------------------------------------------------------------- widget nodes

  public void testNodeShape() {
    ObjectNode d = doc();
    child(d, 0).put("Style", "x");
    assertProblem(problems(d), "content.UI.Widgets[0].Style", "unknown property");

    d = doc();
    child(d, 0).remove("Properties");
    assertProblem(problems(d), "content.UI.Widgets[0].Properties", "is required");

    d = doc();
    child(d, 0).set("Properties", json("[]"));
    assertProblem(problems(d), "content.UI.Widgets[0].Properties", "must be an object");

    d = doc();
    child(d, 0).remove("Widgets");
    assertProblem(problems(d), "content.UI.Widgets[0].Widgets", "is required");

    d = doc();
    child(d, 0).put("Widgets", "none");
    assertProblem(problems(d), "content.UI.Widgets[0].Widgets", "must be an array");

    d = doc();
    widgets(d).add(5);
    assertProblem(problems(d), "content.UI.Widgets[2]", "must be an object");
  }

  public void testNodeProperties() {
    ObjectNode d = doc();
    props(child(d, 0)).remove("Id");
    assertProblem(problems(d), "content.UI.Widgets[0].Properties.Id", "is required");

    d = doc();
    props(child(d, 0)).put("Id", "1btn");
    assertProblem(problems(d), "content.UI.Widgets[0].Properties.Id", "must match");

    d = doc();
    props(child(d, 1)).put("Id", "btn-1");
    assertProblem(problems(d), "content.UI.Widgets[1].Properties.Id", "duplicate widget id btn-1");

    d = doc();
    props(child(d, 1)).put("Id", "view-root");
    assertProblem(problems(d), "content.UI.Widgets[1].Properties.Id", "duplicate widget id view-root");

    d = doc();
    props(child(d, 0)).remove("Type");
    assertProblem(problems(d), "content.UI.Widgets[0].Properties.Type", "is required");

    d = doc();
    props(child(d, 0)).put("Type", "Button");
    assertProblem(problems(d), "content.UI.Widgets[0].Properties.Type", "must match");

    d = doc();
    props(child(d, 0)).put("Type", 5);
    assertProblem(problems(d), "content.UI.Widgets[0].Properties.Type", "must be a string");

    d = doc();
    props(child(d, 0)).remove("Area");
    assertProblem(problems(d), "content.UI.Widgets[0].Properties.Area", "is required");
  }

  public void testAreas() {
    for (String bad : List.of("UI", "Data", "view", "Page")) {
      ObjectNode d = doc();
      props(ui(d)).put("Area", bad);
      assertProblem(problems(d), "content.UI.Properties.Area", "must be View for the root widget");
    }
    ObjectNode d = doc();
    props(child(d, 1)).put("Area", "View");
    assertProblem(problems(d), "content.UI.Widgets[1].Properties.Area", "must be UI");
    d = doc();
    props(child(d, 1)).put("Area", "Data");
    assertProblem(problems(d), "content.UI.Widgets[1].Properties.Area", "must be UI");
  }

  /** A chain of {@code levels} nodes, the root counting as level 1. */
  private static ObjectNode chain(int levels) {
    ObjectNode d = obj("{\"schemaVersion\": 1}");
    ObjectNode top = root("n1", "box");
    d.set("UI", top);
    ObjectNode current = top;
    for (int i = 2; i <= levels; i++) {
      ObjectNode next = node("n" + i, "box");
      ((ArrayNode) current.get("Widgets")).add(next);
      current = next;
    }
    return d;
  }

  public void testDepthLimit() {
    assertValid(problems(chain(20)), "20 levels are allowed");
    List<ApiException.Detail> p = problems(chain(21));
    String level20Widgets = "content.UI" + ".Widgets[0]".repeat(19) + ".Widgets";
    assertProblem(p, level20Widgets, "tree depth exceeds 20");
    assertEquals(1, p.size(), "one problem, traversal stops at the limit");
  }

  public void testNodeLimit() {
    ObjectNode d = obj("{\"schemaVersion\": 1}");
    ObjectNode top = root("root", "box");
    d.set("UI", top);
    for (int i = 1; i < 500; i++) {
      ((ArrayNode) top.get("Widgets")).add(node("n" + i, "box"));
    }
    assertValid(problems(d), "500 widgets including the root");
    ((ArrayNode) top.get("Widgets")).add(node("n500", "box"));
    List<ApiException.Detail> p = problems(d);
    assertProblem(p, "content.UI", "at most 500 widgets");
    assertEquals(1, p.size(), "reported once");
  }

  // ---------------------------------------------------------------------------------------------- data sources

  public void testData() {
    ObjectNode d = doc();
    d.set("Data", json("[]"));
    assertProblem(problems(d), "content.Data", "must be an object");

    d = doc();
    ((ObjectNode) d.get("Data")).set("ds-2", json("{\"Id\": \"ds-2\", \"SourceType\": \"ASSET_QUERY\", \"Config\": {}}"));
    assertProblem(problems(d), "content.Data.ds-2", "data source name must match");

    d = doc();
    ((ObjectNode) d.get("Data")).put("x", 1);
    assertProblem(problems(d), "content.Data.x", "must be an object");

    d = doc();
    source(d, "MachinesQuery").put("Cache", true);
    assertProblem(problems(d), "content.Data.MachinesQuery.Cache", "unknown property");

    d = doc();
    source(d, "MachinesQuery").remove("Id");
    assertProblem(problems(d), "content.Data.MachinesQuery.Id", "is required");

    d = doc();
    source(d, "MachinesQuery").put("Id", "1ds");
    assertProblem(problems(d), "content.Data.MachinesQuery.Id", "must match");

    d = doc();
    ((ObjectNode) d.get("Data")).set("Other", json("{\"Id\": \"ds-1\", \"SourceType\": \"ASSET_QUERY\", \"Config\": {}}"));
    assertProblem(problems(d), "content.Data.Other.Id", "duplicate data source id ds-1");

    d = doc();
    source(d, "MachinesQuery").remove("SourceType");
    assertProblem(problems(d), "content.Data.MachinesQuery.SourceType", "is required");

    d = doc();
    source(d, "MachinesQuery").put("SourceType", "SQL");
    assertProblem(problems(d), "content.Data.MachinesQuery.SourceType", "unknown data source type SQL");

    d = doc();
    source(d, "MachinesQuery").remove("Config");
    assertProblem(problems(d), "content.Data.MachinesQuery.Config", "is required");

    d = doc();
    source(d, "MachinesQuery").put("Config", "x");
    assertProblem(problems(d), "content.Data.MachinesQuery.Config", "must be an object");

    d = doc();
    source(d, "MachinesQuery").put("AutoLoad", "yes");
    source(d, "MachinesQuery").put("LiveWebSocket", 1);
    source(d, "MachinesQuery").put("Parameters", "assetId");
    List<ApiException.Detail> p = problems(d);
    assertProblem(p, "content.Data.MachinesQuery.AutoLoad", "must be a boolean");
    assertProblem(p, "content.Data.MachinesQuery.LiveWebSocket", "must be a boolean");
    assertProblem(p, "content.Data.MachinesQuery.Parameters", "must be an object");

    d = doc();
    for (String optional : List.of("AutoLoad", "LiveWebSocket", "RefreshIntervalSec", "Parameters")) {
      source(d, "MachinesQuery").remove(optional);
    }
    assertValid(problems(d), "AutoLoad, LiveWebSocket, RefreshIntervalSec and Parameters are optional");

    for (String type : ContentValidator.DATA_SOURCE_TYPES) {
      // CUSTOM_REST and NAVIGATE have strict Config members of their own (tests below).
      if (!type.equals("CUSTOM_REST") && !type.equals("NAVIGATE")) {
        d = doc();
        source(d, "MachinesQuery").put("SourceType", type);
        assertValid(problems(d), "source type " + type);
      }
    }
  }

  public void testRefreshIntervalSec() {
    ObjectNode d = doc();
    source(d, "MachinesQuery").put("RefreshIntervalSec", 86400);
    assertValid(problems(d), "86400 allowed");
    source(d, "MachinesQuery").put("RefreshIntervalSec", 86401);
    assertProblem(problems(d), "content.Data.MachinesQuery.RefreshIntervalSec", "between 0 and 86400");
    source(d, "MachinesQuery").put("RefreshIntervalSec", -1);
    assertProblem(problems(d), "content.Data.MachinesQuery.RefreshIntervalSec", "between 0 and 86400");
    source(d, "MachinesQuery").put("RefreshIntervalSec", 1.5);
    assertProblem(problems(d), "content.Data.MachinesQuery.RefreshIntervalSec", "must be an integer");
  }

  private static ObjectNode customRest(String path, String method) {
    ObjectNode cfg = Json.newObject();
    if (path != null) {
      cfg.put("path", path);
    }
    if (method != null) {
      cfg.put("method", method);
    }
    ObjectNode ds = Json.newObject();
    ds.put("Id", "ext-1");
    ds.put("SourceType", "CUSTOM_REST");
    ds.set("Config", cfg);
    return ds;
  }

  public void testCustomRestRules() {
    ObjectNode ok = doc();
    ((ObjectNode) ok.get("Data")).set("Ext", customRest("/api/master/view-studio/info", "GET"));
    assertValid(problems(ok), "CUSTOM_REST in the same realm");
    for (String m : List.of("GET", "POST", "PUT", "DELETE")) {
      ((ObjectNode) source(ok, "Ext").get("Config")).put("method", m);
      assertValid(problems(ok), "method " + m);
    }
    Map<String, String> bad =
        Map.of(
            "/api/other/x", "must start with /api/master/",
            "http://evil.example/api/master/x", "must start with /api/master/",
            "api/master/x", "must start with /api/master/",
            "/API/master/x", "must start with /api/master/",
            "/api/master/", "must name an endpoint",
            "/api/master/a/../../other/x", "must not contain ..",
            "/api/master//evil.example/x", "must not contain //",
            "/api/master/a\\b", "must not contain a backslash",
            "/api/master/%2E%2E/x", "encoded",
            "/api/master/a b", "whitespace");
    for (Map.Entry<String, String> e : bad.entrySet()) {
      ObjectNode d = doc();
      ((ObjectNode) d.get("Data")).set("Ext", customRest(e.getKey(), "GET"));
      assertProblem(problems(d), "content.Data.Ext.Config.path", e.getValue());
    }
    assertEquals(null, ContentValidator.customRestPathProblem("/api/master/x?from=1&to=2", "master"), "query ok");

    ObjectNode d = doc();
    ((ObjectNode) d.get("Data")).set("Ext", customRest(null, "PATCH"));
    List<ApiException.Detail> p = problems(d);
    assertProblem(p, "content.Data.Ext.Config.path", "is required");
    assertProblem(p, "content.Data.Ext.Config.method", "must be one of GET, POST, PUT, DELETE");
  }

  public void testCustomRestMethodDefaultsToGet() {
    ObjectNode d = doc();
    ((ObjectNode) d.get("Data")).set("Ext", customRest("/api/master/x", null));
    assertValid(problems(d), "CUSTOM_REST without method");
    assertEquals("GET", ContentValidator.customRestMethod(source(d, "Ext").get("Config")), "default method");
    ((ObjectNode) source(d, "Ext").get("Config")).put("method", "DELETE");
    assertEquals("DELETE", ContentValidator.customRestMethod(source(d, "Ext").get("Config")), "explicit method");
  }

  // ---------------------------------------------------------------------------------------------- data bindings

  public void testPropertyPaths() {
    for (String ok : List.of("rows", "SelectedRow.id", "Parameters.assetId", "rows[0].name", "a.b[1][2].c", "x-y_z")) {
      assertTrue(ContentValidator.isPropertyPath(ok), "valid path " + ok);
    }
    for (String bad : List.of("", "rows[]", "rows[x]", "[0]", "rows.[0]", "a..b", ".a", "a.", "rows[0]x", "a b")) {
      assertFalse(ContentValidator.isPropertyPath(bad), "invalid path " + bad);
    }
    assertFalse(ContentValidator.isPropertyPath(null), "null");
    assertFalse(ContentValidator.isPropertyPath("a".repeat(256)), "too long");
  }

  public void testBindingShape() {
    ObjectNode d = doc();
    d.set("DataBindings", json("{}"));
    assertProblem(problems(d), "content.DataBindings", "must be an array");

    d = doc();
    ((ArrayNode) d.get("DataBindings")).add("b-2");
    assertProblem(problems(d), "content.DataBindings[1]", "must be an object");

    d = doc();
    binding(d, 0).put("Mode", "twoWay");
    assertProblem(problems(d), "content.DataBindings[0].Mode", "unknown property");

    for (String member : ContentValidator.BINDING_MEMBERS) {
      d = doc();
      binding(d, 0).remove(member);
      assertProblem(problems(d), "content.DataBindings[0]." + member, "is required");
    }

    d = doc();
    binding(d, 0).put("Id", "1b");
    assertProblem(problems(d), "content.DataBindings[0].Id", "must match");

    d = doc();
    addBinding(d, bindingJson("b-1", "Data", "MachinesQuery", "count", "NUMBER", "UI", "btn-1", "Label", "STRING"));
    assertProblem(problems(d), "content.DataBindings[1].Id", "duplicate binding or event id b-1");

    d = doc();
    binding(d, 0).put("Id", "e-1");
    // Bindings are read before events; the later occurrence is the one reported.
    assertProblem(problems(d), "content.Events[0].Id", "duplicate binding or event id e-1");

    d = doc();
    binding(d, 0).put("SourceProperty", "rows..id");
    assertProblem(problems(d), "content.DataBindings[0].SourceProperty", "dotted property path");

    d = doc();
    binding(d, 0).put("TargetProperty", "");
    assertProblem(problems(d), "content.DataBindings[0].TargetProperty", "dotted property path");
  }

  public void testBindingAreasAndReferences() {
    ObjectNode d = doc();
    binding(d, 0).put("SourceArea", "Global");
    assertProblem(problems(d), "content.DataBindings[0].SourceArea", "must be one of Data, UI, View, Session");

    d = doc();
    binding(d, 0).put("TargetArea", "Session");
    assertProblem(problems(d), "content.DataBindings[0].TargetArea", "Session is only allowed as a binding source");

    d = doc();
    binding(d, 0).put("TargetArea", "data");
    assertProblem(problems(d), "content.DataBindings[0].TargetArea", "must be one of Data, UI, View");

    d = doc();
    binding(d, 0).put("TargetId", "chart-9");
    assertProblem(problems(d), "content.DataBindings[0].TargetId", "unknown widget chart-9");

    d = doc();
    binding(d, 0).put("SourceId", "ds-1");
    // The Data area is addressed by the data source name (the key), not by its Id.
    assertProblem(problems(d), "content.DataBindings[0].SourceId", "unknown data source ds-1");

    d = doc();
    addBinding(d, bindingJson("b-2", "Session", "User", "name", "STRING", "UI", "btn-1", "Label", "STRING"));
    assertProblem(problems(d), "content.DataBindings[1].SourceId", "must be Session for the Session area");

    d = doc();
    addBinding(d, bindingJson("b-2", "Session", "Session", "username", "STRING", "UI", "btn-1", "Label", "STRING"));
    assertValid(problems(d), "Session as a source");

    d = doc();
    addBinding(d, bindingJson("b-2", "UI", "view-root", "Gap", "NUMBER", "UI", "grid-1", "pageSize", "NUMBER"));
    assertValid(problems(d), "the root widget is addressed in the UI area too");
  }

  public void testViewArea() {
    ObjectNode d = doc();
    addBinding(d, bindingJson("b-2", "View", "view-root", "assetId", "STRING", "Data", "MachinesQuery",
        "Parameters.assetId", "STRING"));
    assertValid(problems(d), "a declared parameter as a source");

    d = doc();
    addBinding(d, bindingJson("b-2", "UI", "grid-1", "SelectedRow.id", "STRING", "View", "view-root",
        "assetId", "STRING"));
    assertValid(problems(d), "a declared parameter as a target");

    d = doc();
    addBinding(d, bindingJson("b-2", "View", "view-root", "machineId", "STRING", "Data", "MachinesQuery",
        "Parameters.assetId", "STRING"));
    assertProblem(problems(d), "content.DataBindings[1].SourceProperty", "unknown parameter machineId");

    d = doc();
    addBinding(d, bindingJson("b-2", "UI", "grid-1", "SelectedRow.id", "STRING", "View", "view-root",
        "assetId.value", "STRING"));
    assertProblem(problems(d), "content.DataBindings[1].TargetProperty", "unknown parameter assetId.value");

    d = doc();
    addBinding(d, bindingJson("b-2", "View", "btn-1", "assetId", "STRING", "Data", "MachinesQuery",
        "Parameters.assetId", "STRING"));
    assertProblem(problems(d), "content.DataBindings[1].SourceId", "must be the root widget id view-root");

    d = doc();
    addBinding(d, bindingJson("b-2", "View", "view-root", "assetId", "STRING", "Data", "MachinesQuery",
        "Parameters.assetId", "STRING"));
    List<ApiException.Detail> p = ContentValidator.validate(d, REALM, Set.of()).problems();
    assertProblem(p, "content.DataBindings[1].SourceProperty", "unknown parameter assetId");
  }

  public void testBaseTypes() {
    ObjectNode d = doc();
    binding(d, 0).put("SourceBaseType", "TEXT");
    assertProblem(problems(d), "content.DataBindings[0].SourceBaseType", "unknown base type TEXT");

    d = doc();
    binding(d, 0).put("TargetBaseType", "NUMBER");
    assertProblem(
        problems(d),
        "content.DataBindings[0].TargetBaseType",
        "SourceBaseType DATATABLE cannot be converted to TargetBaseType NUMBER");

    for (ValueTypes from : ValueTypes.values()) {
      for (ValueTypes to : ValueTypes.values()) {
        d = doc();
        binding(d, 0).put("SourceBaseType", from.name());
        binding(d, 0).put("TargetBaseType", to.name());
        boolean allowed = ValueTypes.convertible(from, to).isAllowed();
        if (allowed) {
          assertValid(problems(d), from + " to " + to);
        } else {
          assertProblem(problems(d), "content.DataBindings[0].TargetBaseType", "cannot be converted");
        }
      }
    }
  }

  public void testSelfBinding() {
    ObjectNode d = doc();
    addBinding(d, bindingJson("b-2", "UI", "grid-1", "SelectedRow", "JSON", "UI", "grid-1", "data", "DATATABLE"));
    assertValid(problems(d), "same widget, different properties");

    d = doc();
    addBinding(d, bindingJson("b-2", "UI", "grid-1", "data", "DATATABLE", "UI", "grid-1", "data", "DATATABLE"));
    assertProblem(problems(d), "content.DataBindings[1]", "source and target are the same endpoint");

    d = doc();
    addBinding(d, bindingJson("b-2", "View", "view-root", "assetId", "STRING", "View", "view-root",
        "assetId", "STRING"));
    assertProblem(problems(d), "content.DataBindings[1]", "source and target are the same endpoint");

    d = doc();
    addBinding(d, bindingJson("b-2", "UI", "view-root", "assetId", "STRING", "View", "view-root",
        "assetId", "STRING"));
    assertValid(problems(d), "a root widget property and the parameter of the same name are different endpoints");
  }

  // ---------------------------------------------------------------------------------------------- events

  public void testEvents() {
    ObjectNode d = doc();
    d.set("Events", json("\"e\""));
    assertProblem(problems(d), "content.Events", "must be an array");

    d = doc();
    event(d, 0).put("When", "always");
    assertProblem(problems(d), "content.Events[0].When", "unknown property");

    for (String member : ContentValidator.EVENT_MEMBERS) {
      d = doc();
      event(d, 0).remove(member);
      assertProblem(problems(d), "content.Events[0]." + member, "is required");
    }

    d = doc();
    event(d, 0).put("TriggerArea", "Session");
    assertProblem(problems(d), "content.Events[0].TriggerArea", "must be one of Data, UI, View");

    d = doc();
    event(d, 0).put("HandlerArea", "Session");
    assertProblem(problems(d), "content.Events[0].HandlerArea", "must be one of Data, UI, View");

    d = doc();
    event(d, 0).put("TriggerEvent", "clicked");
    assertProblem(problems(d), "content.Events[0].TriggerEvent", "must match");

    d = doc();
    event(d, 0).put("HandlerService", "execute");
    assertProblem(problems(d), "content.Events[0].HandlerService", "must match");

    d = doc();
    event(d, 0).put("HandlerId", "Nothing");
    assertProblem(problems(d), "content.Events[0].HandlerId", "unknown data source Nothing");

    d = doc();
    event(d, 0).put("TriggerId", "btn-9");
    assertProblem(problems(d), "content.Events[0].TriggerId", "unknown widget btn-9");

    d = doc();
    addEvent(d, eventJson("e-2", "View", "view-root", "Loaded", "UI", "grid-1", "Refresh"));
    addEvent(d, eventJson("e-3", "Data", "MachinesQuery", "Loaded", "View", "view-root", "Refresh"));
    assertValid(problems(d), "View and Data areas as trigger and handler");

    d = doc();
    addEvent(d, eventJson("e-2", "View", "grid-1", "Loaded", "UI", "grid-1", "Refresh"));
    assertProblem(problems(d), "content.Events[1].TriggerId", "must be the root widget id");
  }

  public void testDuplicateEvent() {
    ObjectNode d = doc();
    addEvent(d, eventJson("e-2", "UI", "btn-1", "Clicked", "Data", "MachinesQuery", "Execute"));
    List<ApiException.Detail> p = problems(d);
    assertProblem(p, "content.Events[1]", "duplicate event: the same trigger and handler as Events[0]");
    assertEquals(1, p.size(), "only the duplicate: " + p);

    d = doc();
    addEvent(d, eventJson("e-2", "UI", "btn-1", "Clicked", "UI", "grid-1", "Refresh"));
    addEvent(d, eventJson("e-3", "UI", "btn-1", "DoubleClicked", "Data", "MachinesQuery", "Execute"));
    assertValid(problems(d), "same trigger with another handler, same handler with another trigger");
  }

  public void testCollectsAllProblems() {
    ObjectNode d = doc();
    d.put("schemaVersion", 3);
    props(child(d, 0)).put("Id", "1x");
    source(d, "MachinesQuery").put("SourceType", "SQL");
    event(d, 0).put("HandlerService", "execute");
    List<ApiException.Detail> p = problems(d);
    assertProblem(p, "content.schemaVersion", "unknown schema version");
    assertProblem(p, "content.UI.Widgets[0].Properties.Id", "must match");
    assertProblem(p, "content.Data.MachinesQuery.SourceType", "unknown data source type");
    assertProblem(p, "content.Events[0].HandlerService", "must match");
  }

  public void testCheckSizeAndStatus() {
    assertEquals(3, ContentValidator.check(doc(), REALM, Set.of()).widgetNames().size(), "valid content passes");
    assertApiError(400, () -> ContentValidator.check(json("{}"), REALM, Set.of()), "invalid content");
    ObjectNode big = doc();
    props(child(big, 0)).put("Label", "x".repeat(2_100_000));
    assertApiError(413, () -> ContentValidator.check(big, REALM, Set.of()), "over 2 MiB");
  }

  // ---------------------------------------------------------------------------------------------- widget checks

  public void testCheckWidgetsOnSave() {
    List<WidgetUse> uses = ContentValidator.validate(doc(), REALM, Set.of()).widgetUses();
    Map<String, WidgetInfo> realm =
        Map.of(
            "flex-container", new WidgetInfo(true, true, false, true),
            "data-table", new WidgetInfo(true, false, false, false));
    // "button" is unknown: allowed on save.
    assertValid(ContentValidator.checkWidgets(uses, realm::get, Mode.SAVE), "save ignores unknown and drafts");

    Map<String, WidgetInfo> notContainer = Map.of("flex-container", new WidgetInfo(true, true, false, false));
    List<ApiException.Detail> p = ContentValidator.checkWidgets(uses, notContainer::get, Mode.SAVE);
    assertProblem(p, "content.UI.Widgets", "widget flex-container is not a container");
    assertEquals(1, p.size(), "only the container problem");
  }

  public void testCheckWidgetsOnPublish() {
    List<WidgetUse> uses = ContentValidator.validate(doc(), REALM, Set.of()).widgetUses();
    Map<String, WidgetInfo> ok =
        Map.of(
            "flex-container", new WidgetInfo(true, true, false, true),
            "data-table", new WidgetInfo(true, true, false, false),
            "button", new WidgetInfo(true, true, false, false));
    assertValid(ContentValidator.checkWidgets(uses, ok::get, Mode.PUBLISH), "all published");

    Map<String, WidgetInfo> bad =
        Map.of(
            "flex-container", new WidgetInfo(true, true, false, true),
            "data-table", new WidgetInfo(true, false, false, false),
            "button", new WidgetInfo(true, true, true, false));
    List<ApiException.Detail> p = ContentValidator.checkWidgets(uses, bad::get, Mode.PUBLISH);
    assertProblem(p, "content.UI.Widgets[1].Properties.Type", "widget data-table is not published");
    assertProblem(p, "content.UI.Widgets[0].Properties.Type", "widget button is deprecated");

    List<ApiException.Detail> unknown = ContentValidator.checkWidgets(uses, name -> null, Mode.PUBLISH);
    assertProblem(unknown, "content.UI.Properties.Type", "unknown widget flex-container");
    assertEquals(3, unknown.size(), "every unknown widget reported");
  }

  // ------------------------------------------------------------------------------------- rule 18 (publish)

  private static ObjectNode withSource(String key, String json) {
    ObjectNode d = doc();
    ((ObjectNode) d.get("Data")).set(key, obj(json));
    return d;
  }

  public void testRequiredInputsMissing() {
    // The example document has only an ASSET_QUERY: nothing is required.
    assertValid(ContentValidator.requiredInputProblems(doc()), "asset query only");
    ObjectNode d = withSource("Write", "{\"Id\": \"ds-2\", \"SourceType\": \"ATTRIBUTE_WRITE\", \"Config\": {}}");
    assertValid(problems(d), "a save accepts it (rule 18 is a publish check)");
    List<ApiException.Detail> p = ContentValidator.requiredInputProblems(d);
    assertEquals(2, p.size(), "assetId and attributeName");
    assertProblem(p, "content.Data.Write.Parameters.assetId", "required input assetId of data source Write has no value");
    assertProblem(p, "content.Data.Write.Parameters.attributeName", "a Config value, a Parameters default or a binding");

    d = withSource("Live", "{\"Id\": \"ds-2\", \"SourceType\": \"ASSET_ATTRIBUTES\", \"Config\": {\"assetId\": \"  \"},"
        + " \"Parameters\": {\"assetId\": null}}");
    p = ContentValidator.requiredInputProblems(d);
    assertEquals(1, p.size(), "blank and null do not count");
    assertProblem(p, "content.Data.Live.Parameters.assetId", "has no value");

    d = withSource("History", "{\"Id\": \"ds-2\", \"SourceType\": \"ASSET_DATAPOINTS\", \"Config\": {\"attributeName\": \"temp\"}}");
    p = ContentValidator.requiredInputProblems(d);
    assertEquals(1, p.size(), "attributeName from Config");
    assertProblem(p, "content.Data.History.Parameters.assetId", "has no value");

    d = withSource("Rest", "{\"Id\": \"ds-2\", \"SourceType\": \"CUSTOM_REST\","
        + " \"Config\": {\"path\": \"/api/master/asset/{id}/{name}\", \"id\": \"x\"}, \"Parameters\": {\"name\": \"n\"}}");
    p = ContentValidator.requiredInputProblems(d);
    assertEquals(1, p.size(), "CUSTOM_REST: a placeholder has no Config fallback");
    assertProblem(p, "content.Data.Rest.Parameters.id", "a Parameters default or a binding");
  }

  public void testRequiredInputsSatisfied() {
    ObjectNode d = withSource("Write", "{\"Id\": \"ds-2\", \"SourceType\": \"ATTRIBUTE_WRITE\","
        + " \"Config\": {\"attributeName\": \"setpoint\"}, \"Parameters\": {}}");
    addBinding(d, bindingJson("b-2", "UI", "grid-1", "SelectedRow.id", "ANY", "Data", "Write", "Parameters.assetId", "STRING"));
    assertValid(ContentValidator.requiredInputProblems(d), "Config value and a binding");

    d = withSource("Live", "{\"Id\": \"ds-2\", \"SourceType\": \"ASSET_ATTRIBUTES\", \"Config\": {},"
        + " \"Parameters\": {\"assetId\": \"a1\"}}");
    assertValid(ContentValidator.requiredInputProblems(d), "a Parameters default");

    d = withSource("Rest", "{\"Id\": \"ds-2\", \"SourceType\": \"CUSTOM_REST\", \"Config\": {\"path\": \"/api/master/asset/{id}\"}}");
    addBinding(d, bindingJson("b-2", "View", "", "assetId", "STRING", "Data", "Rest", "Parameters.id", "ANY"));
    assertValid(ContentValidator.requiredInputProblems(d), "a placeholder fed by a binding");

    assertValid(ContentValidator.requiredInputProblems(obj("{\"Data\": 5}")), "tolerant of a broken document");
    assertValid(ContentValidator.requiredInputProblems(null), "tolerant of null");
  }

  // ---------------------------------------------------------------------------- NAVIGATE, Location, slots

  private static ObjectNode navigate(String config) {
    return withSource("Go", "{\"Id\": \"ds-9\", \"SourceType\": \"NAVIGATE\", \"Config\": " + config + "}");
  }

  public void testNavigateConfigOnSave() {
    assertValid(problems(navigate("{}")), "a NAVIGATE just added (empty Config) can be saved");
    assertValid(
        problems(navigate("{\"view\": \"machine-detail\", \"replace\": false, \"target\": \"slot\","
            + " \"params\": {\"assetId\": \"a7\", \"zoom\": 2, \"live\": true}, \"url\": \"\", \"newTab\": false,"
            + " \"back\": false}")),
        "every member the builder writes");
    // What the save leaves to the publish check: no destination, two destinations, a refused URL, a bad view name.
    for (String later :
        List.of("{\"back\": false}", "{\"view\": \"a\", \"url\": \"/x\"}", "{\"url\": \"javascript:alert(1)\"}",
            "{\"view\": \"Not A Name\"}")) {
      assertValid(problems(navigate(later)), "saved: " + later);
    }

    List<ApiException.Detail> p =
        problems(navigate("{\"view\": 5, \"url\": true, \"replace\": \"yes\", \"newTab\": 1, \"back\": \"true\","
            + " \"target\": \"dialog\", \"method\": \"GET\"}"));
    assertProblem(p, "content.Data.Go.Config.view", "must be a string");
    assertProblem(p, "content.Data.Go.Config.url", "must be a string");
    assertProblem(p, "content.Data.Go.Config.replace", "must be a boolean");
    assertProblem(p, "content.Data.Go.Config.newTab", "must be a boolean");
    assertProblem(p, "content.Data.Go.Config.back", "must be a boolean");
    assertProblem(p, "content.Data.Go.Config.target", "must be slot");
    assertProblem(p, "content.Data.Go.Config.method", "unknown property");
    assertEquals(7, p.size(), "one problem per member");

    p = problems(navigate("{\"view\": \"x-view\", \"params\": {\"debug\": 1, \"realm\": \"a\", \"a.b\": 1,"
        + " \"obj\": {\"x\": 1}, \"none\": null}}"));
    assertProblem(p, "content.Data.Go.Config.params.debug", "is reserved");
    assertProblem(p, "content.Data.Go.Config.params.realm", "is reserved");
    assertProblem(p, "content.Data.Go.Config.params.a.b", "parameter name must match");
    assertProblem(p, "content.Data.Go.Config.params.obj", "must be a string, number or boolean");
    assertProblem(p, "content.Data.Go.Config.params.none", "must be a string, number or boolean");
    assertProblem(problems(navigate("{\"params\": [1]}")), "content.Data.Go.Config.params", "must be an object");
    StringBuilder many = new StringBuilder("{\"params\": {");
    for (int i = 0; i <= MenuValidator.MAX_PARAMS; i++) {
      many.append(i == 0 ? "" : ", ").append("\"p").append(i).append("\": 1");
    }
    assertProblem(problems(navigate(many.append("}}").toString())), "content.Data.Go.Config.params", "at most 20");
  }

  public void testNavigateDestinationOnPublish() {
    for (String ok :
        List.of("{\"view\": \"machine-detail\", \"params\": {\"assetId\": \"a7\"}}", "{\"view\": \"overview\", \"back\": false}",
            "{\"url\": \"https://example.org/help\", \"newTab\": true}", "{\"url\": \"mailto:ops@example.org\"}",
            "{\"url\": \"/manager/\"}", "{\"url\": \"#/run/x\"}", "{\"back\": true}", "{\"view\": \"\", \"url\": \"/x\"}")) {
      assertValid(ContentValidator.navigateProblems(navigate(ok)), "publishable: " + ok);
    }
    assertProblem(ContentValidator.navigateProblems(navigate("{}")), "content.Data.Go.Config", "names no destination");
    assertProblem(
        ContentValidator.navigateProblems(navigate("{\"view\": \"  \", \"back\": false}")),
        "content.Data.Go.Config",
        "names no destination");
    assertProblem(
        ContentValidator.navigateProblems(navigate("{\"view\": \"overview\", \"url\": \"/x\"}")),
        "content.Data.Go.Config",
        "more than one destination");
    assertProblem(
        ContentValidator.navigateProblems(navigate("{\"url\": \"/x\", \"back\": true}")),
        "content.Data.Go.Config",
        "more than one destination");
    for (String bad : List.of("javascript:alert(1)", "//evil.example/x", "/\\evil", "http:host", "https://", "a b")) {
      ObjectNode d = navigate("{}");
      ((ObjectNode) source(d, "Go").get("Config")).put("url", bad);
      List<ApiException.Detail> p = ContentValidator.navigateProblems(d);
      assertEquals(1, p.size(), "refused URL " + bad);
      assertEquals("content.Data.Go.Config.url", p.get(0).path(), "path for " + bad);
    }
    assertProblem(
        ContentValidator.navigateProblems(navigate("{\"view\": \"Not A Name\"}")),
        "content.Data.Go.Config.view",
        "must be a view name");
    assertValid(ContentValidator.navigateProblems(doc()), "no NAVIGATE source");
    assertValid(ContentValidator.navigateProblems(obj("{\"Data\": 5}")), "tolerant of a broken document");
    assertValid(ContentValidator.navigateProblems(null), "tolerant of null");
  }

  public void testLocationArea() {
    for (String field : List.of("view", "title", "params", "params.assetId", "params.filter.site", "params.list[0]")) {
      ObjectNode d = doc();
      addBinding(d, bindingJson("b-2", "Location", "Location", field, "ANY", "UI", "btn-1", "Label", "STRING"));
      assertValid(problems(d), "Location." + field);
    }
    for (String field : List.of("nope", "title.x", "view[0]", "Params")) {
      ObjectNode d = doc();
      addBinding(d, bindingJson("b-2", "Location", "Location", field, "ANY", "UI", "btn-1", "Label", "STRING"));
      assertProblem(problems(d), "content.DataBindings[1].SourceProperty", "unknown location field " + field);
    }
    ObjectNode d = doc();
    addBinding(d, bindingJson("b-2", "Location", "Here", "view", "STRING", "UI", "btn-1", "Label", "STRING"));
    assertProblem(problems(d), "content.DataBindings[1].SourceId", "must be Location for the Location area");

    d = doc();
    addBinding(d, bindingJson("b-2", "UI", "btn-1", "Label", "STRING", "Location", "Location", "title", "STRING"));
    assertProblem(problems(d), "content.DataBindings[1].TargetArea", "Location is only allowed as a binding source");

    d = doc();
    binding(d, 0).put("SourceArea", "Global");
    assertProblem(problems(d), "content.DataBindings[0].SourceArea", "must be one of Data, UI, View, Session, Location");

    d = doc();
    addEvent(d, eventJson("e-2", "Location", "Location", "Changed", "Data", "MachinesQuery", "Execute"));
    assertProblem(problems(d), "content.Events[1].TriggerArea", "must be one of Data, UI, View");
    assertTrue(ContentValidator.isLocationProperty("params"), "params");
    assertFalse(ContentValidator.isLocationProperty("session"), "session");
  }

  private List<WidgetUse> usesOf(int slots) {
    ObjectNode d = doc();
    for (int i = 0; i < slots; i++) {
      widgets(d).add(node("slot-" + (i + 1), "view-slot"));
    }
    ContentValidator.Result r = ContentValidator.validate(d, REALM, PARAMS);
    assertValid(r.problems(), "document with " + slots + " slots");
    return r.widgetUses();
  }

  public void testSlotRulesOnPublish() {
    assertValid(ContentValidator.slotProblems("LAYOUT", usesOf(1)), "a layout with one slot");
    assertProblem(ContentValidator.slotProblems("LAYOUT", usesOf(0)), "content.UI", "it has 0");
    List<ApiException.Detail> two = ContentValidator.slotProblems("LAYOUT", usesOf(2));
    assertEquals(1, two.size(), "one problem for a layout with two slots");
    assertProblem(two, "content.UI", "exactly one view-slot widget");

    assertValid(ContentValidator.slotProblems("PAGE", usesOf(0)), "a page without a slot");
    List<ApiException.Detail> page = ContentValidator.slotProblems("PAGE", usesOf(2));
    assertEquals(2, page.size(), "one problem per slot");
    assertProblem(page, "content.UI.Widgets[2].Properties.Type", "only allowed in a layout; this view is a PAGE");
    assertProblem(page, "content.UI.Widgets[3].Properties.Type", "only allowed in a layout");
    assertProblem(ContentValidator.slotProblems("DIALOG", usesOf(1)), "content.UI.Widgets[2].Properties.Type", "DIALOG");
    assertValid(ContentValidator.slotProblems(null, usesOf(3)), "unknown type: silent");
  }

  /** {@code layoutTemplate()} of view-studio/frontend/src/pages/views-page.ts, as POST /views receives it. */
  static final String LAYOUT_TEMPLATE =
      """
      {"schemaVersion": 1,
       "UI": {"Properties": {"Id": "view-root", "Type": "flex-container", "Area": "View", "Direction": "column", "Gap": 0},
        "Widgets": [
         {"Properties": {"Id": "header", "Type": "flex-container", "Area": "UI", "DisplayLabel": "Header", "Direction": "row",
           "Gap": 8, "Padding": 12},
          "Widgets": [{"Properties": {"Id": "title", "Type": "value-display", "Area": "UI", "DisplayLabel": "Page title",
           "Label": ""}, "Widgets": []}]},
         {"Properties": {"Id": "body", "Type": "flex-container", "Area": "UI", "DisplayLabel": "Body", "Direction": "row",
           "Gap": 0, "FlexGrow": 1},
          "Widgets": [
           {"Properties": {"Id": "menu", "Type": "menu-nav", "Area": "UI", "DisplayLabel": "Menu", "Width": "220px"},
            "Widgets": []},
           {"Properties": {"Id": "slot", "Type": "view-slot", "Area": "UI", "DisplayLabel": "View slot", "FlexGrow": 1},
            "Widgets": []}]}]},
       "Data": {},
       "DataBindings": [{"Id": "b-title", "SourceArea": "Location", "SourceId": "Location", "SourceProperty": "title",
         "SourceBaseType": "STRING", "TargetArea": "UI", "TargetId": "title", "TargetProperty": "Value",
         "TargetBaseType": "ANY"}],
       "Events": []}
      """;

  public void testLayoutTemplateOfTheFrontend() {
    ContentValidator.Result r = ContentValidator.validate(obj(LAYOUT_TEMPLATE), REALM, Set.of());
    assertValid(r.problems(), "the template saves");
    assertValid(ContentValidator.slotProblems("LAYOUT", r.widgetUses()), "one slot");
    assertValid(ContentValidator.navigateProblems(obj(LAYOUT_TEMPLATE)), "no NAVIGATE");
    assertProblem(ContentValidator.slotProblems("PAGE", r.widgetUses()), "content.UI.Widgets[1].Widgets[1].Properties.Type",
        "only allowed in a layout");
  }

  // ------------------------------------------------------------------------------------------ NAVIGATE parameters

  private static ObjectNode navigating(String config) {
    ObjectNode d = doc();
    ((ObjectNode) d.get("Data")).set("Go", obj("{\"Id\": \"go\", \"SourceType\": \"NAVIGATE\", \"Config\": " + config + "}"));
    return d;
  }

  public void testNavigateRequiredParameters() {
    JsonNode params =
        json("{\"assetId\": {\"baseType\": \"STRING\", \"required\": true},"
            + " \"tab\": {\"baseType\": \"STRING\", \"required\": true, \"default\": \"main\"},"
            + " \"blank\": {\"baseType\": \"STRING\", \"required\": true, \"default\": \" \"},"
            + " \"optional\": {\"baseType\": \"STRING\"}}");
    java.util.function.Function<String, JsonNode> lookup = n -> "machine-detail".equals(n) ? params : null;
    List<ApiException.Detail> missing =
        ContentValidator.navigateParameterProblems(navigating("{\"view\": \"machine-detail\"}"), lookup);
    assertEquals(2, missing.size(), "assetId and the parameter with a blank default: " + missing);
    assertProblem(missing, "content.Data.Go.Config.params.assetId", "requires the parameter assetId");
    assertProblem(missing, "content.Data.Go.Config.params.blank", "requires the parameter blank");
    assertValid(
        ContentValidator.navigateParameterProblems(
            navigating("{\"view\": \"machine-detail\", \"params\": {\"assetId\": \"x\", \"blank\": 1}}"), lookup),
        "supplied in Config.params");
    assertEquals(1,
        ContentValidator.navigateParameterProblems(
            navigating("{\"view\": \"machine-detail\", \"params\": {\"assetId\": null, \"blank\": 1}}"), lookup).size(),
        "null is not a value");
    ObjectNode bound = navigating("{\"view\": \"machine-detail\", \"params\": {\"blank\": \"b\"}}");
    ((ArrayNode) bound.get("DataBindings")).add(obj(
        "{\"Id\": \"b-9\", \"SourceArea\": \"UI\", \"SourceId\": \"grid-1\", \"SourceProperty\": \"SelectedRow.id\","
            + " \"SourceBaseType\": \"STRING\", \"TargetArea\": \"Data\", \"TargetId\": \"Go\","
            + " \"TargetProperty\": \"Parameters.assetId\", \"TargetBaseType\": \"STRING\"}"));
    assertValid(ContentValidator.navigateParameterProblems(bound, lookup), "supplied by a binding");
    assertValid(ContentValidator.navigateParameterProblems(navigating("{\"view\": \"unknown-view\"}"), lookup),
        "an unknown target is not checked here");
    assertValid(ContentValidator.navigateParameterProblems(navigating("{\"url\": \"https://x.org\"}"), lookup), "a URL");
    assertEquals(Set.of("machine-detail"),
        ContentValidator.navigateTargets(navigating("{\"view\": \"machine-detail\"}")), "targets");
  }
}
