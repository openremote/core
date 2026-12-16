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
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.viewstudio.api.Json;
import org.viewstudio.testing.TestCase;
import org.viewstudio.web.EffectiveMenus.Access;
import org.viewstudio.web.EffectiveMenus.MenuDef;

/** docs/navigation.md, "Role filtering": the effective menu, without a database. */
public class EffectiveMenusTest extends TestCase {

  private static final Set<String> PUBLISHED = Set.of("overview", "daily", "weekly", "docs-view", "secret-view");

  private final Map<String, MenuDef> menus = new HashMap<>();

  private static MenuDef menu(String name, List<String> roles, String items) {
    return new MenuDef(name, "Label of " + name, "menu", roles, json(items));
  }

  private ObjectNode resolve(MenuDef root, Access access) {
    return EffectiveMenus.resolve(root, menus::get, PUBLISHED::contains, access);
  }

  private static Access roles(String... roles) {
    return Access.of(List.of(roles), false);
  }

  /** All ids of the answer, depth first. */
  private static List<String> ids(JsonNode items) {
    List<String> out = new ArrayList<>();
    for (JsonNode i : items) {
      out.add(i.get("id").textValue());
      if (i.has("items")) {
        out.addAll(ids(i.get("items")));
      }
    }
    return out;
  }

  private static final String MAIN =
      """
      [
        {"id": "i1", "label": "Overview", "icon": "view-dashboard", "linkType": "VIEW",
         "destination": "overview", "params": {"line": "L1"}, "isDefault": true, "allowedRoles": []},
        {"id": "i2", "label": "Reports", "linkType": "MENU", "items": [
          {"id": "i2a", "label": "Daily", "linkType": "VIEW", "destination": "daily"},
          {"id": "i2b", "label": "Secret", "linkType": "VIEW", "destination": "secret-view",
           "allowedRoles": ["secret"]}]},
        {"id": "i4", "label": "Docs", "linkType": "HYPERLINK", "destination": "https://example.org/docs",
         "target": "_blank", "allowedRoles": ["read:assets"]}
      ]""";

  public void testShapeOfTheAnswer() {
    ObjectNode o = resolve(menu("main", List.of(), MAIN), roles("read:assets", "secret"));
    assertEquals(List.of("name", "label", "icon", "defaultItemId", "items"), names(o), "members in contract order");
    assertEquals("main", o.get("name").textValue(), "name");
    assertEquals("i1", o.get("defaultItemId").textValue(), "the isDefault item");
    JsonNode i1 = o.get("items").get(0);
    assertEquals(
        json(
            "{\"id\": \"i1\", \"label\": \"Overview\", \"icon\": \"view-dashboard\", \"linkType\": \"VIEW\","
                + " \"destination\": \"overview\", \"params\": {\"line\": \"L1\"}, \"isDefault\": true}"),
        i1,
        "view item without allowedRoles");
    JsonNode i4 = o.get("items").get(2);
    assertEquals(
        json(
            "{\"id\": \"i4\", \"label\": \"Docs\", \"linkType\": \"HYPERLINK\","
                + " \"destination\": \"https://example.org/docs\", \"target\": \"_blank\"}"),
        i4,
        "hyperlink item");
    assertEquals(List.of("i1", "i2", "i2a", "i2b", "i4"), ids(o.get("items")), "all visible");
  }

  public void testAllowedRolesNeverInTheAnswerAndHiddenItemsLeaveNoTrace() {
    ObjectNode o = resolve(menu("main", List.of("read:insights"), MAIN), roles("read:insights"));
    String text = Json.write(o);
    assertFalse(text.contains("allowedRoles"), "no allowedRoles: " + text);
    assertFalse(text.contains("i2b") || text.contains("Secret") || text.contains("secret"), "no trace of i2b: " + text);
    assertFalse(text.contains("i4") || text.contains("example.org"), "no trace of i4: " + text);
    assertEquals(List.of("i1", "i2", "i2a"), ids(o.get("items")), "visible ids");
    assertEquals(1, o.get("items").get(1).get("items").size(), "the sub menu holds only the visible item");
  }

  public void testItemRolesReplaceTheMenuDefault() {
    MenuDef m =
        menu(
            "main",
            List.of("operator"),
            """
            [{"id": "a", "label": "A", "linkType": "VIEW", "destination": "overview"},
             {"id": "b", "label": "B", "linkType": "VIEW", "destination": "daily", "allowedRoles": ["manager"]}]""");
    assertEquals(List.of("a"), ids(resolve(m, roles("operator")).get("items")), "operator: default only");
    assertEquals(List.of("b"), ids(resolve(m, roles("manager")).get("items")), "manager: own list grants b");
    assertEquals(List.of("a", "b"), ids(resolve(m, roles("operator", "manager")).get("items")), "both");
    ObjectNode none = resolve(m, roles("read:insights"));
    assertEquals(0, none.get("items").size(), "not allowed by the menu and no item grants: items []");
    assertFalse(none.has("defaultItemId"), "no defaultItemId when nothing is visible");
  }

  public void testEmptyMenuRolesMeanEveryone() {
    MenuDef m = menu("main", List.of(), "[{\"id\": \"a\", \"label\": \"A\", \"linkType\": \"VIEW\", \"destination\": \"overview\"}]");
    assertEquals(List.of("a"), ids(resolve(m, roles()).get("items")), "no roles at all");
  }

  public void testHiddenMenuItemHidesItsSubTree() {
    MenuDef m =
        menu(
            "main",
            List.of(),
            """
            [{"id": "m", "label": "M", "linkType": "MENU", "allowedRoles": ["manager"], "items": [
               {"id": "a", "label": "A", "linkType": "VIEW", "destination": "overview", "allowedRoles": ["operator"]}]}]""");
    assertEquals(0, resolve(m, roles("operator")).get("items").size(), "the parent is hidden: the child too");
    assertEquals(List.of("m", "a"), ids(resolve(m, roles("operator", "manager")).get("items")), "both roles");
    assertEquals(0, resolve(m, roles("manager")).get("items").size(), "parent visible, no visible child: omitted");
  }

  public void testSuperUserSeesEverything() {
    MenuDef m =
        menu(
            "main",
            List.of("nobody"),
            """
            [{"id": "a", "label": "A", "linkType": "VIEW", "destination": "overview", "allowedRoles": ["x"]},
             {"id": "b", "label": "B", "linkType": "VIEW", "destination": "daily"}]""");
    assertEquals(List.of("a", "b"), ids(resolve(m, Access.of(List.of(), true)).get("items")), "super user");
    assertEquals(0, resolve(m, roles()).get("items").size(), "same menu without super user");
  }

  public void testReferencedMenuIsResolvedInlineWithItsOwnDefaultRoles() {
    menus.put(
        "reports",
        menu(
            "reports",
            List.of("manager"),
            """
            [{"id": "r1", "label": "Daily", "linkType": "VIEW", "destination": "daily"},
             {"id": "r2", "label": "Weekly", "linkType": "VIEW", "destination": "weekly", "allowedRoles": ["operator"]}]"""));
    MenuDef main =
        menu(
            "main",
            List.of(),
            "[{\"id\": \"rep\", \"label\": \"Reports\", \"linkType\": \"MENU\", \"destination\": \"reports\"}]");
    ObjectNode op = resolve(main, roles("operator"));
    assertEquals(List.of("rep", "rep/r2"), ids(op.get("items")), "operator: only the item that grants it");
    JsonNode rep = op.get("items").get(0);
    assertFalse(rep.has("destination"), "a resolved MENU item has items, not a destination");
    assertEquals(List.of("rep", "rep/r1"), ids(resolve(main, roles("manager")).get("items")), "manager");
    assertEquals("rep/r1", resolve(main, roles("manager")).get("defaultItemId").textValue(), "first VIEW item");
  }

  public void testCycleAndMissingMenuYieldNoChildren() {
    menus.put(
        "a",
        menu(
            "a",
            List.of(),
            """
            [{"id": "x", "label": "X", "linkType": "VIEW", "destination": "overview"},
             {"id": "toB", "label": "B", "linkType": "MENU", "destination": "b"}]"""));
    menus.put(
        "b",
        menu(
            "b",
            List.of(),
            """
            [{"id": "y", "label": "Y", "linkType": "VIEW", "destination": "daily"},
             {"id": "toA", "label": "A", "linkType": "MENU", "destination": "a"}]"""));
    ObjectNode o = resolve(menus.get("a"), roles());
    assertEquals(List.of("x", "toB", "toB/y"), ids(o.get("items")), "a -> b -> (a: cycle, omitted)");
    MenuDef missing =
        menu(
            "m",
            List.of(),
            """
            [{"id": "gone", "label": "Gone", "linkType": "MENU", "destination": "no-such-menu"},
             {"id": "self", "label": "Self", "linkType": "MENU", "destination": "m"}]""");
    assertEquals(0, resolve(missing, roles()).get("items").size(), "missing menu and self reference: omitted");
  }

  public void testSameMenuReferencedTwiceKeepsIdsUnique() {
    menus.put("shared", menu("shared", List.of(), "[{\"id\": \"s\", \"label\": \"S\", \"linkType\": \"VIEW\", \"destination\": \"daily\"}]"));
    MenuDef main =
        menu(
            "main",
            List.of(),
            """
            [{"id": "one", "label": "1", "linkType": "MENU", "destination": "shared"},
             {"id": "two", "label": "2", "linkType": "MENU", "items": [
               {"id": "three", "label": "3", "linkType": "MENU", "destination": "shared"}]}]""");
    assertEquals(
        List.of("one", "one/s", "two", "three", "three/s"), ids(resolve(main, roles()).get("items")), "unique ids");
  }

  public void testUnpublishedOrUnknownViewsAreOmitted() {
    MenuDef m =
        menu(
            "main",
            List.of(),
            """
            [{"id": "a", "label": "A", "linkType": "VIEW", "destination": "draft-view", "isDefault": true},
             {"id": "b", "label": "B", "linkType": "VIEW", "destination": "daily"},
             {"id": "g", "label": "G", "linkType": "MENU", "items": [
               {"id": "c", "label": "C", "linkType": "VIEW", "destination": "unknown-view"}]}]""");
    ObjectNode o = resolve(m, roles());
    assertEquals(List.of("b"), ids(o.get("items")), "only the published view; the empty sub menu is dropped");
    assertEquals("b", o.get("defaultItemId").textValue(), "default falls back to the first visible VIEW item");
  }

  public void testDefaultItemIdIsTheFirstDefaultDepthFirst() {
    MenuDef m =
        menu(
            "main",
            List.of(),
            """
            [{"id": "l", "label": "L", "linkType": "HYPERLINK", "destination": "/x"},
             {"id": "g", "label": "G", "linkType": "MENU", "items": [
               {"id": "a", "label": "A", "linkType": "VIEW", "destination": "overview"},
               {"id": "d", "label": "D", "linkType": "VIEW", "destination": "daily", "isDefault": true}]}]""");
    assertEquals("d", resolve(m, roles()).get("defaultItemId").textValue(), "the isDefault item");
    MenuDef onlyLinks =
        menu("main", List.of(), "[{\"id\": \"l\", \"label\": \"L\", \"linkType\": \"HYPERLINK\", \"destination\": \"/x\"}]");
    ObjectNode o = resolve(onlyLinks, roles());
    assertFalse(o.has("defaultItemId"), "no VIEW item: no defaultItemId");
    assertEquals("_self", o.get("items").get(0).get("target").textValue(), "target defaults to _self");
  }

  public void testUnsafeStoredHyperlinkIsOmitted() {
    MenuDef m =
        menu(
            "main",
            List.of(),
            "[{\"id\": \"j\", \"label\": \"J\", \"linkType\": \"HYPERLINK\", \"destination\": \"javascript:alert(1)\"}]");
    assertEquals(0, resolve(m, roles()).get("items").size(), "defence in depth");
  }

  public void testDepthAfterResolutionAtMostEight() {
    // m1 -> m2 -> ... -> m10, each with one VIEW item and one reference to the next.
    for (int i = 1; i <= 10; i++) {
      String next =
          i < 10
              ? ", {\"id\": \"to" + (i + 1) + "\", \"label\": \"next\", \"linkType\": \"MENU\", \"destination\": \"m" + (i + 1) + "\"}"
              : "";
      menus.put(
          "m" + i,
          menu("m" + i, List.of(), "[{\"id\": \"v" + i + "\", \"label\": \"v\", \"linkType\": \"VIEW\", \"destination\": \"daily\"}" + next + "]"));
    }
    ObjectNode o = resolve(menus.get("m1"), roles());
    int depth = 0;
    JsonNode level = o.get("items");
    while (level != null && level.size() > 0) {
      depth++;
      JsonNode sub = null;
      for (JsonNode item : level) {
        if (item.has("items")) {
          sub = item.get("items");
        }
      }
      level = sub;
    }
    assertEquals(EffectiveMenus.MAX_DEPTH, depth, "levels in the answer");
    String text = Json.write(o);
    assertTrue(text.contains("\"v8\"") || text.contains("/v8\""), "level 8 present: " + text);
    assertFalse(text.contains("v9\""), "level 9 dropped");
  }

  public void testOutputIsBounded() {
    // 200 references to one menu of 200 items would give 40000 items.
    ArrayNode big = Json.newArray();
    for (int i = 0; i < 200; i++) {
      big.addObject().put("id", "v" + i).put("label", "v").put("linkType", "VIEW").put("destination", "daily");
    }
    menus.put("big", new MenuDef("big", null, null, List.of(), big));
    ArrayNode refs = Json.newArray();
    for (int i = 0; i < 200; i++) {
      refs.addObject().put("id", "r" + i).put("label", "r").put("linkType", "MENU").put("destination", "big");
    }
    ObjectNode o = EffectiveMenus.resolve(new MenuDef("main", null, null, List.of(), refs), menus::get, PUBLISHED::contains, roles());
    assertTrue(ids(o.get("items")).size() <= EffectiveMenus.MAX_ITEMS_OUT + 200, "bounded: " + ids(o.get("items")).size());
    assertFalse(o.has("label"), "no label when the menu has none");
  }

  public void testReferencedAndViewNamesAreCollected() {
    JsonNode items = json(MAIN);
    assertEquals(Set.of("overview", "daily", "secret-view"), EffectiveMenus.viewNames(items), "view names");
    JsonNode refs =
        json(
            """
            [{"id": "a", "label": "A", "linkType": "MENU", "destination": "x"},
             {"id": "b", "label": "B", "linkType": "MENU", "items": [
               {"id": "c", "label": "C", "linkType": "MENU", "destination": "y"},
               {"id": "d", "label": "D", "linkType": "VIEW", "destination": "z"}]}]""");
    assertEquals(Set.of("x", "y"), EffectiveMenus.referencedMenus(refs), "menu references at any depth");
    assertEquals(Set.of(), EffectiveMenus.referencedMenus(null), "no items");
  }

  public void testRealmAndClientRolesThroughThePredicate() {
    // The effective endpoint asks the platform per role name; any predicate works the same way.
    MenuDef m =
        menu("main", List.of(), "[{\"id\": \"a\", \"label\": \"A\", \"linkType\": \"VIEW\", \"destination\": \"overview\", \"allowedRoles\": [\"realm-role\"]}]");
    Access viaPlatform = new Access(false, r -> r.equals("realm-role"));
    assertEquals(List.of("a"), ids(resolve(m, viaPlatform).get("items")), "a role the platform confirms");
    assertEquals(0, resolve(m, new Access(false, r -> false)).get("items").size(), "no role");
  }

  private static List<String> names(JsonNode o) {
    List<String> out = new ArrayList<>();
    o.fieldNames().forEachRemaining(out::add);
    return out;
  }
}
