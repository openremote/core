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

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.viewstudio.api.Json;
import org.viewstudio.store.LibraryStore.LibraryRow;
import org.viewstudio.store.MenuStore.MenuRow;
import org.viewstudio.store.ViewStore.LayoutInfo;
import org.viewstudio.store.ViewStore.ViewRow;
import org.viewstudio.store.WidgetStore.WidgetCode;
import org.viewstudio.store.WidgetStore.WidgetRow;
import org.viewstudio.testing.TestCase;

public class DtoTest extends TestCase {

  private static final UUID ID = UUID.fromString("11111111-2222-4333-8444-555555555555");
  private static final Instant T = Instant.parse("2026-12-15T10:00:00.123456Z");

  private static WidgetRow widget(int version, List<String> deps, WidgetCode draft, WidgetCode published) {
    return new WidgetRow(
        ID, "master", "line-chart", "Line chart", "Charts", null, false, false, version,
        version == 0 ? "DRAFT" : "PUBLISHED", deps, 3, draft != null, T, T, "alice", "bob",
        version == 0 ? null : T, version == 0 ? null : "carol", draft, published);
  }

  private static List<String> names(JsonNode o) {
    List<String> out = new ArrayList<>();
    o.fieldNames().forEachRemaining(out::add);
    return out;
  }

  public void testWidgetSummaryFieldsAndOmissions() {
    ObjectNode o = Dto.widgetSummary(widget(0, List.of(), null, null));
    assertEquals(
        List.of(
            "id", "realm", "name", "displayName", "category", "isBuiltin", "isContainer", "version", "status",
            "dependencies", "revision", "hasDraft", "createdAt", "updatedAt", "createdBy", "updatedBy"),
        names(o),
        "fields in docs/api.md order; icon, publishedAt and publishedBy omitted when not set");
    assertTrue(o.get("dependencies").isArray() && o.get("dependencies").isEmpty(), "dependencies is [] not omitted");
    assertEquals("2026-12-15T10:00:00.123456Z", o.get("createdAt").textValue(), "ISO-8601 UTC");
    assertEquals(ID.toString(), o.get("id").textValue(), "id as string");
  }

  public void testWidgetFullPublishedAndDraft() {
    JsonNode manifest = json("{\"name\": \"line-chart\"}");
    WidgetCode draft = new WidgetCode("draft code", null, manifest);
    WidgetCode pub = new WidgetCode("pub code", ".a{}", manifest);
    ObjectNode never = Dto.widgetFull(widget(0, List.of(), draft, null), true);
    assertFalse(never.has("published"), "no published side before the first publish");
    assertEquals("draft code", never.get("draft").get("code").textValue(), "draft for A");
    assertEquals("", never.get("draft").get("css").textValue(), "null css is \"\"");

    ObjectNode admin = Dto.widgetFull(widget(1, List.of("echarts@5.5.0"), draft, pub), true);
    assertEquals("pub code", admin.get("published").get("code").textValue(), "published code");
    assertEquals(manifest, admin.get("published").get("manifest"), "published manifest");
    assertEquals("carol", admin.get("publishedBy").textValue(), "publishedBy present after publish");
    assertEquals("echarts@5.5.0", admin.get("dependencies").get(0).textValue(), "dependencies");

    ObjectNode reader = Dto.widgetFull(widget(1, List.of(), draft, pub), false);
    assertFalse(reader.has("draft"), "no draft without A");
    assertTrue(reader.has("published"), "published for readers");
  }

  public void testLibrary() {
    LibraryRow row =
        new LibraryRow(ID, "master", "@acme/x", "1.0.0", "ESM", "x.js", "text/javascript", "ab".repeat(32), 42L, T, null);
    ObjectNode o = Dto.library(row, List.of(), RequestRealm.of("master"));
    assertEquals("/api/master/view-studio/libs/%40acme%2Fx/1.0.0/x.js", o.get("url").textValue(), "url");
    assertTrue(o.get("usedByWidgets").isArray() && o.get("usedByWidgets").isEmpty(), "usedByWidgets is []");
    assertFalse(o.has("createdBy"), "createdBy omitted when unknown");
    assertFalse(o.has("content"), "never content");
    assertEquals(42L, o.get("sizeBytes").longValue(), "size");
    assertEquals(
        json("[\"w1\"]"), Dto.library(row, List.of("w1"), RequestRealm.of("master")).get("usedByWidgets"), "used by");
  }

  /** A library read through a target realm has a URL on the path realm that names the target realm. */
  public void testLibraryUrlOfATargetRealm() {
    LibraryRow row =
        new LibraryRow(ID, "plant-2", "@acme/x", "1.0.0", "ESM", "x.js", "text/javascript", "ab".repeat(32), 42L, T, null);
    ObjectNode o = Dto.library(row, List.of(), new RequestRealm("master", "plant-2"));
    assertEquals(
        "/api/master/view-studio/libs/%40acme%2Fx/1.0.0/x.js?targetRealm=plant-2", o.get("url").textValue(), "url");
    assertEquals("plant-2", o.get("realm").textValue(), "the row's realm");
    assertThrows(
        IllegalArgumentException.class,
        () -> Dto.library(row, List.of(), RequestRealm.of("master")),
        "a row of another realm than the request's is a programming error");
  }

  private static ViewRow view(UUID layout, String description, JsonNode params, JsonNode content) {
    return new ViewRow(
        ID, "master", "machine-overview", "Machine overview", description, "PAGE", layout, true, null, null,
        0, "DRAFT", 1, false, T, T, "alice", "alice", null, null, params, content);
  }

  public void testViewSummaryOmitsUnsetFields() {
    ObjectNode o = Dto.viewSummary(view(null, null, null, null));
    for (String key : List.of("layoutViewId", "themeId", "localizationTableId", "description", "publishedAt")) {
      assertFalse(o.has(key), key + " omitted, not null");
    }
    assertTrue(o.get("useLayoutTheme").booleanValue(), "useLayoutTheme");
    assertFalse(o.get("hasPreview").booleanValue(), "hasPreview");
    UUID layout = UUID.randomUUID();
    ObjectNode withLayout = Dto.viewSummary(view(layout, "d", null, null));
    assertEquals(layout.toString(), withLayout.get("layoutViewId").textValue(), "layout set");
    assertEquals("d", withLayout.get("description").textValue(), "description set");
  }

  public void testViewFull() {
    JsonNode content = json("{\"schemaVersion\": 1, \"UI\": {}}");
    ObjectNode d = Dto.viewFull(view(null, null, null, content));
    assertEquals(content, d.get("content"), "content");
    assertEquals(json("{}"), d.get("parameters"), "parameters {} when unset");
    List<String> members = names(d);
    assertEquals(
        List.of("parameters", "content"), members.subList(members.size() - 2, members.size()), "one content: " + members);
    assertEquals("DRAFT", d.get("status").textValue(), "status");
    ObjectNode p = Dto.viewFull(view(null, null, json("{\"a\": {\"baseType\": \"STRING\"}}"), content));
    assertEquals("STRING", p.get("parameters").get("a").get("baseType").textValue(), "parameters");
    assertEquals(names(Dto.viewSummary(view(null, null, null, content))).size() + 2, names(p).size(), "members");
  }

  public void testViewRuntimeAddsTheLayout() {
    JsonNode content = json("{\"schemaVersion\": 1, \"UI\": {}}");
    UUID layout = UUID.fromString("22222222-2222-4333-8444-555555555555");
    ObjectNode with = Dto.viewRuntime(view(layout, null, null, content), new LayoutInfo(layout, "main-layout", "LAYOUT", null));
    assertEquals(json("{\"id\": \"" + layout + "\", \"name\": \"main-layout\"}"), with.get("layout"), "layout id and name");
    assertEquals(content, with.get("content"), "content as in the full object");
    assertEquals("PAGE", with.get("viewType").textValue(), "viewType");
    assertEquals(json("{}"), with.get("parameters"), "parameters");
    ObjectNode without = Dto.viewRuntime(view(null, null, null, content), null);
    assertFalse(without.has("layout"), "no layout member without a layout");
    assertEquals(names(Dto.viewFull(view(null, null, null, content))), names(without), "otherwise the full object");
  }

  private static MenuRow menu(String label, JsonNode roles, JsonNode items) {
    return new MenuRow(ID, "master", "main", label, null, roles, 2, T, T, "alice", null, items);
  }

  public void testMenuSummaryAndFull() {
    ObjectNode s = Dto.menuSummary(menu("Main menu", json("[\"read:assets\"]"), json("[]")));
    assertEquals(
        List.of("id", "realm", "name", "label", "allowedRoles", "revision", "createdAt", "updatedAt", "createdBy"),
        names(s),
        "summary members; icon and updatedBy omitted when unset; never items");
    ObjectNode f = Dto.menuFull(menu(null, Json.newArray(), null));
    assertFalse(f.has("label"), "label omitted when unset");
    assertTrue(f.get("allowedRoles").isArray() && f.get("allowedRoles").isEmpty(), "allowedRoles always present");
    assertTrue(f.get("items").isArray() && f.get("items").isEmpty(), "items [] when none");
    assertEquals("items", names(f).get(names(f).size() - 1), "items last");
  }

  public void testInfo() {
    ObjectNode o = Dto.info("master", 1, new Roles.Caller(true, false, false));
    assertEquals(List.of("name", "version", "schemaVersion", "realm", "limits", "permissions"), names(o), "fields");
    assertEquals("view-studio", o.get("name").textValue(), "name");
    assertEquals(
        json("{\"read\": true, \"writeViews\": false, \"writeWidgets\": false}"), o.get("permissions"), "reader");
    assertEquals(1048576, o.get("limits").get("widgetCodeBytes").intValue(), "limits");
  }
}
