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
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.testing.TestCase;

/** docs/navigation.md, "Menus": the stored menu document. */
public class MenuValidatorTest extends TestCase {

  private static final String VALID =
      """
      [
        {"id": "i1", "label": "Overview", "icon": "view-dashboard", "linkType": "VIEW",
         "destination": "machine-overview", "params": {"line": "L1", "n": 2, "on": true}, "isDefault": true,
         "allowedRoles": []},
        {"id": "i2", "label": "Reports", "linkType": "MENU", "items": [
          {"id": "i2a", "label": "Daily", "linkType": "VIEW", "destination": "daily-report"}]},
        {"id": "i3", "label": "Other menu", "linkType": "MENU", "destination": "reports-menu"},
        {"id": "i4", "label": "Docs", "linkType": "HYPERLINK", "destination": "https://example.org/docs",
         "target": "_blank", "allowedRoles": ["read:assets"]}
      ]""";

  private static List<ApiException.Detail> items(String text) {
    return MenuValidator.validateItems(json(text));
  }

  private static String one(String item) {
    return "[" + item + "]";
  }

  public void testValidDocumentOfTheContract() {
    assertValid(items(VALID), "a valid menu tree");
    assertValid(MenuValidator.validateItems(null), "absent items");
    assertValid(items("[]"), "empty items");
    assertValid(MenuValidator.validateRoles(json("[\"read:assets\", \"write:insights\"]"), "allowedRoles"), "roles");
  }

  public void testItemsMustBeAnArrayOfObjects() {
    assertProblem(items("{}"), "items", "must be an array");
    assertProblem(items("[1]"), "items[0]", "must be an object");
  }

  public void testRequiredMembersAndUnknownMembers() {
    List<ApiException.Detail> d = items("[{\"foo\": 1}]");
    assertProblem(d, "items[0].foo", "unknown property");
    assertProblem(d, "items[0].id", "is required");
    assertProblem(d, "items[0].label", "is required");
    assertProblem(d, "items[0].linkType", "is required");
  }

  public void testItemIdPatternAndUniquenessAtAllDepths() {
    assertProblem(
        items(one("{\"id\": \"a b\", \"label\": \"x\", \"linkType\": \"VIEW\", \"destination\": \"abc\"}")),
        "items[0].id",
        "must match");
    assertProblem(
        items(one("{\"id\": \"" + "a".repeat(41) + "\", \"label\": \"x\", \"linkType\": \"VIEW\", \"destination\": \"abc\"}")),
        "items[0].id",
        "must match");
    List<ApiException.Detail> d =
        items(
            """
            [{"id": "x", "label": "a", "linkType": "MENU", "items": [
               {"id": "x", "label": "b", "linkType": "VIEW", "destination": "abc"}]}]""");
    assertProblem(d, "items[0].items[0].id", "duplicate item id x");
  }

  public void testLabelRules() {
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"  \", \"linkType\": \"VIEW\", \"destination\": \"abc\"}")),
        "items[0].label",
        "must not be blank");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"" + "x".repeat(121) + "\", \"linkType\": \"VIEW\", \"destination\": \"abc\"}")),
        "items[0].label",
        "at most 120");
    assertValid(
        items(one("{\"id\": \"a\", \"label\": \"" + "x".repeat(120) + "\", \"linkType\": \"VIEW\", \"destination\": \"abc\"}")),
        "120 characters");
  }

  public void testLinkTypeAndIcon() {
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"PAGE\"}")), "items[0].linkType", "one of");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"icon\": \"Bad Icon\", \"linkType\": \"VIEW\", \"destination\": \"abc\"}")),
        "items[0].icon",
        "must match");
  }

  public void testViewItems() {
    assertProblem(items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"VIEW\"}")), "items[0].destination", "is required");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"VIEW\", \"destination\": \"Bad Name\"}")),
        "items[0].destination",
        "view name");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"VIEW\", \"destination\": \"abc\", \"params\": []}")),
        "items[0].params",
        "must be an object");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"VIEW\", \"destination\": \"abc\", \"params\": {\"p\": {}}}")),
        "items[0].params.p",
        "string, number or boolean");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"VIEW\", \"destination\": \"abc\", \"params\": {\"p\": [1]}}")),
        "items[0].params.p",
        "string, number or boolean");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"VIEW\", \"destination\": \"abc\", \"params\": {\"vs.x\": 1}}")),
        "items[0].params.vs.x",
        "parameter name");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"VIEW\", \"destination\": \"abc\", \"params\": {\"debug\": 1}}")),
        "items[0].params.debug",
        "reserved");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"VIEW\", \"destination\": \"abc\", \"params\": {\"realm\": \"r\"}}")),
        "items[0].params.realm",
        "reserved");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"VIEW\", \"destination\": \"abc\", \"params\": {\"lang\": \"tr\"}}")),
        "items[0].params.lang",
        "reserved");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"VIEW\", \"destination\": \"abc\", \"params\": {\"targetRealm\": \"r\"}}")),
        "items[0].params.targetRealm",
        "reserved");
    StringBuilder many = new StringBuilder("{");
    for (int i = 0; i < 21; i++) {
      many.append(i == 0 ? "" : ",").append("\"p").append(i).append("\": ").append(i);
    }
    many.append("}");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"VIEW\", \"destination\": \"abc\", \"params\": " + many + "}")),
        "items[0].params",
        "at most 20");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"VIEW\", \"destination\": \"abc\", \"target\": \"_blank\"}")),
        "items[0].target",
        "only for HYPERLINK");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"VIEW\", \"destination\": \"abc\", \"items\": []}")),
        "items[0].items",
        "only for MENU");
  }

  public void testMenuItemsInlineOrReferenceNotBoth() {
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"MENU\"}")),
        "items[0].destination",
        "needs inline items or a destination");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"MENU\", \"destination\": \"other\", \"items\": []}")),
        "items[0].destination",
        "not both");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"MENU\", \"destination\": \"No\"}")),
        "items[0].destination",
        "menu name");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"MENU\", \"items\": {}}")),
        "items[0].items",
        "must be an array");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"MENU\", \"items\": [], \"params\": {}}")),
        "items[0].params",
        "only for VIEW");
    assertValid(items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"MENU\", \"items\": []}")), "empty inline");
  }

  public void testHyperlinkItems() {
    for (String bad :
        List.of(
            "javascript:alert(1)", "JavaScript:alert(1)", " javascript:alert(1)", "data:text/html,x", "//evil.org",
            "/\\\\evil.org", "ftp://example.org", "http:/x", "https://", "mailto:", "example.org", "vbscript:x",
            "https://exa mple.org", "http://a\\tb")) {
      List<ApiException.Detail> d =
          items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"HYPERLINK\", \"destination\": "
              + Json.write(Json.newArray().add(bad).get(0)) + "}"));
      assertProblem(d, "items[0].destination", "");
    }
    for (String good :
        List.of("https://example.org/docs?a=1#x", "http://localhost:8080", "mailto:ops@example.org", "/manager/#/assets",
            "#/run/overview")) {
      assertValid(
          items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"HYPERLINK\", \"destination\": \"" + good + "\"}")),
          good);
    }
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"HYPERLINK\", \"destination\": \"/x\", \"target\": \"_top\"}")),
        "items[0].target",
        "_self or _blank");
    assertProblem(items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"HYPERLINK\"}")), "items[0].destination", "is required");
  }

  public void testUrlRuleDirectly() {
    assertTrue(MenuValidator.urlProblem("javascript:alert(1)") != null, "javascript: refused");
    assertTrue(MenuValidator.urlProblem("/a\u0000b") != null, "control character refused");
    assertTrue(MenuValidator.urlProblem("/a b") != null, "line separator refused");
    assertTrue(MenuValidator.urlProblem("/" + "a".repeat(2000)) != null, "too long refused");
    assertTrue(MenuValidator.isSafeUrl("HTTPS://Example.org"), "scheme case insensitive");
    assertFalse(MenuValidator.isSafeUrl(null), "null refused");
    // The same classes of characters as the frontend's isAllowedUrl (runtime/navigation.ts).
    assertFalse(MenuValidator.isSafeUrl("/a\u0085b"), "C1 control refused");
    assertFalse(MenuValidator.isSafeUrl("/a\u00a0b"), "no-break space refused");
    assertFalse(MenuValidator.isSafeUrl("/a\ufeffb"), "byte order mark refused");
    assertFalse(MenuValidator.isSafeUrl("#a\\b"), "backslash refused anywhere");
    assertFalse(MenuValidator.isSafeUrl("http:example.org"), "http without //");
    assertTrue(MenuValidator.isSafeUrl("/caf\u00e9"), "other non-ASCII letters pass");
  }

  public void testOneDefaultOnlyAndOnlyOnViewItems() {
    List<ApiException.Detail> d =
        items(
            """
            [{"id": "a", "label": "a", "linkType": "VIEW", "destination": "abc", "isDefault": true},
             {"id": "m", "label": "m", "linkType": "MENU", "isDefault": true, "items": [
               {"id": "b", "label": "b", "linkType": "VIEW", "destination": "abc", "isDefault": true}]}]""");
    assertProblem(d, "items[1].isDefault", "only VIEW items");
    assertProblem(d, "items[1].items[0].isDefault", "only one item");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"VIEW\", \"destination\": \"abc\", \"isDefault\": 1}")),
        "items[0].isDefault",
        "must be a boolean");
  }

  /** An inline tree of {@code depth} levels (one item per level, the last a view). */
  private static ArrayNode nested(int depth) {
    ArrayNode top = Json.newArray();
    ArrayNode level = top;
    for (int d = 1; d <= depth; d++) {
      ObjectNode item = level.addObject();
      item.put("id", "n" + d);
      item.put("label", "Level " + d);
      if (d == depth) {
        item.put("linkType", "VIEW");
        item.put("destination", "abc");
      } else {
        item.put("linkType", "MENU");
        level = item.putArray("items");
      }
    }
    return top;
  }

  public void testDepthAtMostFive() {
    assertValid(MenuValidator.validateItems(nested(5)), "five levels");
    assertProblem(
        MenuValidator.validateItems(nested(6)), "items[0].items[0].items[0].items[0].items[0].items", "at most 5");
  }

  public void testAtMost200Items() {
    ArrayNode a = Json.newArray();
    for (int i = 0; i < 200; i++) {
      a.addObject().put("id", "i" + i).put("label", "x").put("linkType", "VIEW").put("destination", "abc");
    }
    assertValid(MenuValidator.validateItems(a), "200 items");
    a.addObject().put("id", "i200").put("label", "x").put("linkType", "VIEW").put("destination", "abc");
    assertProblem(MenuValidator.validateItems(a), "items", "at most 200 items");
  }

  public void testRoleLists() {
    assertProblem(MenuValidator.validateRoles(json("\"read:assets\""), "allowedRoles"), "allowedRoles", "array");
    assertProblem(MenuValidator.validateRoles(json("[1]"), "allowedRoles"), "allowedRoles[0]", "must be a string");
    assertProblem(MenuValidator.validateRoles(json("[\" \"]"), "allowedRoles"), "allowedRoles[0]", "blank");
    JsonNode longRole = Json.newArray().add("r".repeat(101));
    assertProblem(MenuValidator.validateRoles(longRole, "allowedRoles"), "allowedRoles[0]", "at most 100");
    ArrayNode many = Json.newArray();
    for (int i = 0; i < 31; i++) {
      many.add("role" + i);
    }
    assertProblem(MenuValidator.validateRoles(many, "allowedRoles"), "allowedRoles", "at most 30");
    assertValid(MenuValidator.validateRoles(many, "roles", 200), "preview allows more roles");
    assertProblem(
        items(one("{\"id\": \"a\", \"label\": \"x\", \"linkType\": \"VIEW\", \"destination\": \"abc\", \"allowedRoles\": [2]}")),
        "items[0].allowedRoles[0]",
        "must be a string");
    assertEquals(List.of("a", "b"), MenuValidator.roleNames(json("[\"a\", 1, \"b\"]")), "role names of a stored list");
    assertEquals(List.of(), MenuValidator.roleNames(null), "no list");
  }

  public void testSizeLimit() {
    ArrayNode big = Json.newArray();
    big.addObject().put("label", "x".repeat(2_100_000));
    ApiException e = assertApiError(413, () -> MenuValidator.checkSize(big, null), "over the document limit");
    assertEquals("TOO_LARGE", e.getCode(), "code");
    MenuValidator.checkSize(json(VALID), json("[]"));
    assertTrue(true, "the contract example fits");
  }
}
