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
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.i18n.SystemTexts;
import org.viewstudio.store.LocalizationStore.LocaleRow;
import org.viewstudio.store.StateStore.StateRow;
import org.viewstudio.store.ThemeStore.ThemeRow;
import org.viewstudio.store.ViewStore.LayoutInfo;
import org.viewstudio.store.ViewStore.ViewRow;
import org.viewstudio.testing.TestCase;
import org.viewstudio.validation.MenuValidator;
import org.viewstudio.validation.Names;

/**
 * The pure parts of the localization, theme and state resources (docs/presentation.md): localization list,
 * single read, merge and limits; query parameters; the theme in-use body; the theme and state bodies; the runtime read with a theme.
 */
public class PresentationResourceRulesTest extends TestCase {

  private static final UUID ID = UUID.fromString("11111111-2222-4333-8444-555555555555");
  private static final UUID VIEW = UUID.fromString("66666666-2222-4333-8444-555555555555");
  private static final Instant T = Instant.parse("2026-12-15T10:00:00Z");

  private static List<String> names(JsonNode o) {
    List<String> out = new ArrayList<>();
    o.fieldNames().forEachRemaining(out::add);
    return out;
  }

  private static LocaleRow locale(String id, int keys, int revision) {
    return new LocaleRow(UUID.randomUUID(), id, keys, revision, T, T, "alice", "bob", null);
  }

  // ------------------------------------------------------------------------------------------------ localization

  public void testListOrderSystemDefaultThenLanguages() {
    ObjectNode body =
        LocalizationResource.listBody(List.of(locale("en", 3, 2), locale("default", 5, 4), locale("de", 1, 1)), 21);
    JsonNode l = body.get("locales");
    assertEquals(List.of("locales"), names(body), "one member");
    assertEquals(4, l.size(), "system, default, de, en");
    assertEquals("system", l.get(0).get("locale").textValue(), "system first");
    assertEquals(21, l.get(0).get("keys").intValue(), "system keys");
    assertEquals(0, l.get(0).get("revision").intValue(), "system revision 0");
    assertTrue(l.get(0).get("readOnly").booleanValue(), "system is read only");
    assertEquals("default", l.get(1).get("locale").textValue(), "default second");
    assertEquals(4, l.get(1).get("revision").intValue(), "default revision");
    assertFalse(l.get(1).get("readOnly").booleanValue(), "default is writable");
    assertEquals("de", l.get(2).get("locale").textValue(), "then by id");
    assertEquals("en", l.get(3).get("locale").textValue(), "then by id");
    assertEquals(
        List.of("locale", "keys", "revision", "updatedAt", "updatedBy", "readOnly"), names(l.get(3)), "entry members");
    assertEquals(List.of("locale", "keys", "revision", "readOnly"), names(l.get(0)), "no audit for system");
  }

  public void testDefaultListedBeforeItsRowExists() {
    JsonNode l = LocalizationResource.listBody(List.of(locale("tr", 2, 1)), 0).get("locales");
    assertEquals("default", l.get(1).get("locale").textValue(), "default listed");
    assertEquals(0, l.get(1).get("revision").intValue(), "revision 0");
    assertEquals(0, l.get(1).get("keys").intValue(), "no keys");
    assertEquals("tr", l.get(2).get("locale").textValue(), "tr");
  }

  public void testSingleRead() {
    ObjectNode missingDefault = LocalizationResource.table("default", null);
    assertEquals(json("{\"locale\": \"default\", \"revision\": 0, \"readOnly\": false, \"tokens\": {}}"), missingDefault, "empty default");
    assertApiError(404, () -> LocalizationResource.table("tr", null), "a missing language row is 404");
    LocaleRow row =
        new LocaleRow(UUID.randomUUID(), "tr", 1, 3, T, T, null, null, json("{\"a\": {\"value\": \"A\"}}"));
    assertEquals(
        json("{\"locale\": \"tr\", \"revision\": 3, \"readOnly\": false, \"tokens\": {\"a\": {\"value\": \"A\"}}}"),
        LocalizationResource.table("tr", row),
        "row");
  }

  public void testRequestedLocale() {
    assertEquals("default", LocalizationResource.requestedLocale(null), "absent");
    assertEquals("default", LocalizationResource.requestedLocale(" "), "blank");
    assertEquals("tr-TR", LocalizationResource.requestedLocale("tr-TR"), "tr-TR");
    for (String bad : new String[] {"system", "TR", "tr_TR", "x"}) {
      ApiException e = assertApiError(400, () -> LocalizationResource.requestedLocale(bad), bad);
      assertEquals("locale", e.getDetails().get(0).path(), "path locale");
    }
  }

  public void testSystemTableForALookupLocale() {
    ObjectNode english = LocalizationResource.systemTable(null);
    assertEquals(
        List.of("locale", "revision", "readOnly", "tokens", "requested", "translations"), names(english), "members");
    assertEquals("system", english.get("locale").textValue(), "locale system");
    assertEquals(0, english.get("revision").intValue(), "revision 0");
    assertTrue(english.get("readOnly").booleanValue(), "read only");
    assertEquals("default", english.get("requested").textValue(), "absent is default");
    assertEquals(json("[\"tr\"]"), english.get("translations"), "the shipped translations");
    assertEquals(SystemTexts.tokens(), english.get("tokens"), "without a locale: the English texts");
    assertEquals("Next", english.get("tokens").get("vs.table.next").get("value").textValue(), "English text");
    assertEquals(english, LocalizationResource.systemTable(" "), "blank is default");
    assertEquals(english.get("tokens"), LocalizationResource.systemTable("default").get("tokens"), "default: English");

    ObjectNode tr = LocalizationResource.systemTable("tr");
    assertEquals("tr", tr.get("requested").textValue(), "requested tr");
    assertEquals("Sonraki", tr.get("tokens").get("vs.table.next").get("value").textValue(), "tr: the translation");
    assertEquals(SystemTexts.tokens("tr"), tr.get("tokens"), "tr: the layer of the tr lookup");
    assertEquals(english.get("tokens").size(), tr.get("tokens").size(), "the same keys");
    assertEquals(
        "Sonraki",
        LocalizationResource.systemTable("tr-TR").get("tokens").get("vs.table.next").get("value").textValue(),
        "tr-TR: the tr translation through the chain");
    assertEquals(english.get("tokens"), LocalizationResource.systemTable("de").get("tokens"), "no translation: English");
    for (String bad : new String[] {"system", "TR", "tr_TR", "x"}) {
      ApiException e = assertApiError(400, () -> LocalizationResource.systemTable(bad), bad);
      assertEquals("locale", e.getDetails().get(0).path(), "path locale");
    }
  }

  public void testPatchMerge() {
    JsonNode cur = json("{\"a\": {\"value\": \"A\"}, \"b\": {\"value\": \"B\", \"context\": \"c\"}}");
    ObjectNode merged =
        LocalizationResource.merge(
            cur, json("{\"b\": {\"value\": \"B2\"}, \"c\": {\"value\": \"C\", \"context\": null}}"), json("[\"a\", \"z\"]"));
    assertEquals(json("{\"b\": {\"value\": \"B2\"}, \"c\": {\"value\": \"C\"}}"), merged, "removed, replaced, added");
    assertEquals(json("{\"a\": {\"value\": \"A\"}, \"b\": {\"value\": \"B\", \"context\": \"c\"}}"), cur, "input kept");
    assertEquals(Json.newObject(), LocalizationResource.merge(null, null, null), "nothing to merge");
  }

  public void testKeyLimitAfterMerge() {
    ObjectNode t = Json.newObject();
    for (int i = 0; i < Limits.LOCALIZATION_KEYS; i++) {
      t.putObject("k" + i).put("value", "v");
    }
    assertEquals(t, LocalizationResource.checkCount(t), "5000 keys");
    t.putObject("one-more").put("value", "v");
    ApiException e = assertApiError(400, () -> LocalizationResource.checkCount(t), "5001 keys");
    assertEquals("set", e.getDetails().get(0).path(), "path set");
  }

  public void testBodyLimit() {
    LocalizationResource.checkBodySize(null);
    LocalizationResource.checkBodySize("x".repeat(Limits.LOCALIZATION_BODY_BYTES));
    ApiException e =
        assertApiError(413, () -> LocalizationResource.checkBodySize("x".repeat(Limits.LOCALIZATION_BODY_BYTES + 1)), "chars");
    assertEquals("body", e.getDetails().get(0).path(), "path body");
    // 600000 two-byte characters are 1.2 MB of UTF-8.
    assertApiError(413, () -> LocalizationResource.checkBodySize("é".repeat(600_000)), "bytes, not chars");
  }

  // ------------------------------------------------------------------------------------------------ parameters

  public void testQueryParams() {
    assertEquals(0, QueryParams.revision("0"), "0");
    assertEquals(17, QueryParams.revision("17"), "17");
    for (String bad : new String[] {null, "", "-1", "1.0", "x", "1234567890"}) {
      ApiException e = assertApiError(400, () -> QueryParams.revision(bad), "revision " + bad);
      assertEquals("revision", e.getDetails().get(0).path(), "path revision");
    }
    assertFalse(QueryParams.flag(null, "force"), "absent");
    assertFalse(QueryParams.flag("false", "force"), "false");
    assertTrue(QueryParams.flag("true", "force"), "true");
    ApiException e = assertApiError(400, () -> QueryParams.flag("yes", "force"), "yes");
    assertEquals("force", e.getDetails().get(0).path(), "path force");
  }

  // ------------------------------------------------------------------------------------------------ themes

  private static ThemeRow theme(boolean withTokens, Integer usedBy) {
    return new ThemeRow(
        ID, "master", "night-shift", "Night shift", null, true, 2, usedBy, 3, T, T, "alice", null,
        withTokens ? json("{\"--vs-surface\": \"#12181f\", \"--or-app-color4\": \"#4d9d2a\"}") : null);
  }

  public void testThemeBodies() {
    ObjectNode full = Dto.themeFull(theme(true, null));
    assertEquals(
        List.of(
            "id", "realm", "name", "displayName", "isDefault", "tokens", "revision", "createdAt", "updatedAt",
            "createdBy"),
        names(full),
        "full object; description and updatedBy omitted when not set");
    assertEquals("#12181f", full.get("tokens").get("--vs-surface").textValue(), "tokens");
    ObjectNode summary = Dto.themeSummary(theme(false, 4));
    assertFalse(summary.has("tokens"), "list items have no tokens");
    assertEquals(2, summary.get("tokenCount").intValue(), "tokenCount");
    assertEquals(4, summary.get("usedBy").intValue(), "usedBy");
    assertEquals(
        json("{\"id\": \"" + ID + "\", \"name\": \"night-shift\", \"revision\": 3, \"tokens\": {\"--vs-surface\": \"#12181f\", \"--or-app-color4\": \"#4d9d2a\"}}"),
        Dto.themeShort(theme(true, null)),
        "short form");
  }

  public void testThemeInUseBody() {
    // docs/packaging.md, "Delete protection": the uniform IN_USE body; usedBy entries are those of GET /usage, plus count.
    ObjectNode body =
        ThemeResource.inUseBody(
            List.of(
                new UsageScan.User("view", VIEW, "machine-overview", "Machine overview", "PAGE", "PUBLISHED", false,
                    "theme", List.of("themeId")),
                new UsageScan.User("view", ID, "b-view", "B", "PAGE", "DRAFT", false, "theme", List.of("themeId"))));
    assertEquals(List.of("error", "message", "details", "usedBy", "count"), names(body), "error body plus usedBy, count");
    assertEquals("IN_USE", body.get("error").textValue(), "error code");
    assertEquals("Theme is used", body.get("message").textValue(), "message");
    assertEquals("machine-overview", body.get("details").get(0).get("path").textValue(), "detail path = view name");
    assertEquals("uses this theme", body.get("details").get(0).get("message").textValue(), "detail message kept");
    assertEquals(
        json("{\"kind\": \"view\", \"id\": \"" + VIEW + "\", \"name\": \"machine-overview\", "
            + "\"displayName\": \"Machine overview\", \"viewType\": \"PAGE\", \"status\": \"PUBLISHED\", "
            + "\"role\": \"theme\", \"paths\": [\"themeId\"]}"),
        body.get("usedBy").get(0),
        "usedBy entry");
    assertEquals(2, body.get("usedBy").size(), "every view");
    assertEquals(2, body.get("count").intValue(), "count");
  }

  public void testInUseBodyCapsAndBuiltins() {
    List<UsageScan.User> many = new java.util.ArrayList<>();
    for (int i = 0; i < 60; i++) {
      many.add(new UsageScan.User("widget", ID, "w-" + i, "W", null, "PUBLISHED", i == 0, "dependency",
          List.of("dependencies[0]")));
    }
    ObjectNode body = UsageScan.inUseBody("Library", many, u -> "lists it");
    assertEquals("Library is used", body.get("message").textValue(), "message");
    assertEquals(50, body.get("usedBy").size(), "usedBy holds at most 50 entries");
    assertEquals(60, body.get("count").intValue(), "count is the full number");
    assertEquals(60, body.get("details").size(), "one detail per user (at most 200)");
    assertTrue(body.get("usedBy").get(0).get("builtin").booleanValue(), "builtin flag");
    assertFalse(body.get("usedBy").get(1).has("builtin"), "builtin only when true");
    assertFalse(body.get("usedBy").get(1).has("viewType"), "no viewType for a widget");
  }

  public void testRuntimeReadCarriesTheTheme() {
    ViewRow view =
        new ViewRow(
            VIEW, "master", "machine-overview", "[[view.title]]", null, "PAGE", null, true, ID, null, 1,
            "PUBLISHED", 2, false, T, T, null, null, T, null, json("{}"), json("{\"schemaVersion\": 1}"));
    ObjectNode with = Dto.viewRuntime(view, null, theme(true, null));
    assertEquals(ID.toString(), with.get("themeId").textValue(), "themeId");
    assertEquals(List.of("id", "name", "revision", "tokens"), names(with.get("theme")), "theme in the short form");
    assertFalse(with.has("layout"), "no layout");
    ObjectNode both =
        Dto.viewRuntime(view, new LayoutInfo(ID, "main-layout", "LAYOUT", null), theme(true, null));
    assertTrue(both.has("layout") && both.has("theme"), "layout and theme");
    assertFalse(Dto.viewRuntime(view, null).has("theme"), "no theme without a theme row");
  }

  // ------------------------------------------------------------------------------------------------ states

  public void testStateBodies() {
    StateRow row =
        new StateRow(
            ID, "master", "pressure-levels", "Pressure levels", "d", "NUMBER", 2, 1, T, T, "alice", "alice",
            json("[{\"op\": \"lt\", \"value\": 60}, {\"op\": \"default\"}]"));
    ObjectNode full = Dto.stateFull(row);
    assertEquals(
        List.of(
            "id", "realm", "name", "displayName", "description", "baseType", "rules", "revision", "createdAt",
            "updatedAt", "createdBy", "updatedBy"),
        names(full),
        "full object");
    ObjectNode summary = Dto.stateSummary(row);
    assertFalse(summary.has("rules"), "list items have no rules");
    assertEquals(2, summary.get("ruleCount").intValue(), "ruleCount");
  }

  // ------------------------------------------------------------------------------------------------ 1.5 and names

  public void testTokensAllowedInLabelsAndDisplayNames() {
    assertEquals(null, RequestFields.displayNameProblem("[[view.title]]"), "view displayName with a token");
    assertEquals(null, RequestFields.displayNameProblem("[[a]] / [[b]]"), "text with tokens");
    assertValid(
        MenuValidator.validateItems(json("[{\"id\": \"i1\", \"label\": \"[[menu.overview]]\", \"linkType\": \"VIEW\", \"destination\": \"overview\"}]")),
        "menu item label with a token");
  }

  public void testReservedNames() {
    for (String reserved : new String[] {"localization", "themes", "states", "menus", "run", "new"}) {
      String p = Names.newViewNameProblem(reserved);
      assertTrue(p != null && p.contains("reserved"), "view name " + reserved + ": " + p);
    }
    assertTrue(Names.newThemeNameProblem("new").contains("reserved"), "theme new");
    assertTrue(Names.newStateNameProblem("new").contains("reserved"), "state new");
    assertTrue(Names.newThemeNameProblem("Night").contains("must match"), "theme pattern");
    assertEquals(null, Names.newThemeNameProblem("night-shift"), "theme ok");
    assertEquals(null, Names.newStateNameProblem("pressure-levels"), "state ok");
    assertEquals(null, Names.newThemeNameProblem("default"), "default is a valid theme name (own path for the default)");
  }
}
