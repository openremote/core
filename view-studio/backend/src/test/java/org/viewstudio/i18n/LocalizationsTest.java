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

package org.viewstudio.i18n;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.viewstudio.testing.TestCase;

/** The fallback order of docs/presentation.md, "Layers and lookup": row xx-YY, row xx, default, system; unknown keys are absent. */
public class LocalizationsTest extends TestCase {

  private static final JsonNode SYSTEM =
      json(
          """
          {"vs.table.next": {"value": "Next"}, "vs.table.empty": {"value": "No data"}, "only.system": {"value": "S"},
           "k1": {"value": "system k1"}}""");

  private static Map<String, JsonNode> rows() {
    Map<String, JsonNode> rows = new HashMap<>();
    rows.put("tr-TR", json("{\"k1\": {\"value\": \"tr-TR k1\", \"context\": \"c\"}}"));
    rows.put("tr", json("{\"k1\": {\"value\": \"tr k1\"}, \"k2\": {\"value\": \"tr k2\"}, \"vs.table.next\": {\"value\": \"Sonraki\"}}"));
    rows.put(
        "default",
        json("{\"k1\": {\"value\": \"default k1\"}, \"k2\": {\"value\": \"default k2\"}, \"k3\": {\"value\": \"default k3\"}}"));
    return rows;
  }

  public void testChain() {
    assertEquals(List.of("tr-TR", "tr", "default"), Localizations.chain("tr-TR"), "tr-TR");
    assertEquals(List.of("tr", "default"), Localizations.chain("tr"), "tr");
    assertEquals(List.of("default"), Localizations.chain("default"), "default");
    assertEquals(List.of("default"), Localizations.chain(null), "absent");
    assertEquals(
        List.of("zh-Hant-TW", "zh-Hant", "zh", "default"), Localizations.chain("zh-Hant-TW"), "one subtag at a time");
  }

  public void testFallbackOrderTrTrThenTrThenDefaultThenSystem() {
    ObjectNode o = Localizations.effective("tr-TR", rows(), SYSTEM, List.of("tr", "default", "tr-TR", "en"));
    JsonNode t = o.get("tokens");
    assertEquals("tr-TR k1", t.get("k1").textValue(), "k1 from tr-TR");
    assertEquals("tr k2", t.get("k2").textValue(), "k2 from tr");
    assertEquals("default k3", t.get("k3").textValue(), "k3 from default");
    assertEquals("Sonraki", t.get("vs.table.next").textValue(), "a system key overridden by tr");
    assertEquals("No data", t.get("vs.table.empty").textValue(), "vs.table.empty from system");
    assertEquals("S", t.get("only.system").textValue(), "system only");
    assertFalse(t.has("unknown"), "a key found nowhere is not in the answer");
    assertTrue(t.get("k1").isTextual(), "tokens are plain strings (no context)");
    assertEquals("tr-TR", o.get("requested").textValue(), "requested");
    assertEquals("tr-TR", o.get("resolved").textValue(), "resolved: the most specific row that exists");
    assertEquals(json("[\"default\", \"en\", \"tr\", \"tr-TR\"]"), o.get("locales"), "default first, then by id");
    assertEquals(List.of("requested", "resolved", "tokens", "locales"), names(o), "member order");
  }

  public void testResolvedFallsBackWhenRowsAreMissing() {
    Map<String, JsonNode> rows = rows();
    rows.remove("tr-TR");
    ObjectNode o = Localizations.effective("tr-TR", rows, SYSTEM, List.of("default", "tr"));
    assertEquals("tr", o.get("resolved").textValue(), "tr-TR missing: tr");
    assertEquals("tr k1", o.get("tokens").get("k1").textValue(), "k1 from tr");
    rows.remove("tr");
    o = Localizations.effective("tr-TR", rows, SYSTEM, List.of("default"));
    assertEquals("default", o.get("resolved").textValue(), "only default");
    assertEquals("default k1", o.get("tokens").get("k1").textValue(), "k1 from default");
    rows.remove("default");
    o = Localizations.effective("tr-TR", rows, SYSTEM, List.of());
    assertEquals("default", o.get("resolved").textValue(), "no row at all: default");
    assertEquals("system k1", o.get("tokens").get("k1").textValue(), "k1 from system");
    assertEquals(json("[\"default\"]"), o.get("locales"), "default is always listed");
  }

  public void testDefaultRequestIgnoresLanguageRows() {
    ObjectNode o = Localizations.effective("default", rows(), SYSTEM, List.of("default", "tr", "tr-TR"));
    assertEquals("default k1", o.get("tokens").get("k1").textValue(), "default does not read tr");
    assertEquals("Next", o.get("tokens").get("vs.table.next").textValue(), "system under default");
    assertEquals("default", o.get("resolved").textValue(), "resolved");
  }

  /** The translated system layer of the requested locale sits below every realm row, the default row included. */
  public void testTranslatedSystemLayerIsBelowTheRealmRows() {
    Map<String, JsonNode> rows = new HashMap<>();
    rows.put("default", json("{\"vs.table.next\": {\"value\": \"realm default next\"}}"));
    ObjectNode o = Localizations.effective("tr-TR", rows, SystemTexts.tokens("tr-TR"), List.of("default"));
    assertEquals("Veri yok", o.get("tokens").get("vs.table.empty").textValue(), "Turkish system text for tr-TR");
    assertEquals("realm default next", o.get("tokens").get("vs.table.next").textValue(), "the default row wins");
    ObjectNode en = Localizations.effective("en", Map.of(), SystemTexts.tokens("en"), List.of());
    assertEquals("No data", en.get("tokens").get("vs.table.empty").textValue(), "English without a translation");
    ObjectNode plain = Localizations.effective("default", Map.of(), SystemTexts.tokens("default"), List.of());
    assertEquals("No data", plain.get("tokens").get("vs.table.empty").textValue(), "default: English");
  }

  public void testTokensAreSortedForAStableEtag() {
    ObjectNode o = Localizations.effective("tr", rows(), SYSTEM, List.of());
    assertEquals(
        List.of("k1", "k2", "k3", "only.system", "vs.table.empty", "vs.table.next"),
        names(o.get("tokens")),
        "sorted keys");
  }

  private static List<String> names(JsonNode o) {
    List<String> out = new java.util.ArrayList<>();
    o.fieldNames().forEachRemaining(out::add);
    return out;
  }
}
