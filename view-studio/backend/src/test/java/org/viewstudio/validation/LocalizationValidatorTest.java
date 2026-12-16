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
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.List;
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.testing.TestCase;

/** docs/presentation.md, "Layers and lookup": locale ids, keys, entries, limits, the PATCH members and the stored form. */
public class LocalizationValidatorTest extends TestCase {

  private static List<ApiException.Detail> tokens(String json) {
    return LocalizationValidator.validateTokens(json(json), "tokens");
  }

  public void testLocaleIds() {
    for (String ok : new String[] {"default", "tr", "en", "pt-BR", "fil", "zh-Hant", "zh-Hant-TW", "sr-Latn-RS"}) {
      assertTrue(LocalizationValidator.isWritableLocale(ok), ok + " is a writable locale");
      assertEquals(null, LocalizationValidator.writableLocaleProblem(ok), ok + " has no problem");
    }
    for (String bad :
        new String[] {"", "t", "TR", "tr_TR", "tr-tr", "tr-TUR", "engl", "zh-hant", "zh-HANT", "tr-TR\n", " tr",
            "default-x", "pt-BR-x"}) {
      assertFalse(LocalizationValidator.isWritableLocale(bad), "refused: [" + bad + "]");
      assertTrue(LocalizationValidator.writableLocaleProblem(bad).contains("must be default or match"), bad);
    }
    assertFalse(LocalizationValidator.isWritableLocale(null), "null");
    assertFalse(LocalizationValidator.isWritableLocale("system"), "system is not writable");
    assertTrue(LocalizationValidator.writableLocaleProblem("system").contains("read only"), "system message");
    assertTrue(LocalizationValidator.isKnownLocaleForm("system"), "system may be read");
    assertFalse(LocalizationValidator.isLanguage("default"), "default is not a language id");
  }

  public void testKeys() {
    for (String ok : new String[] {"a", "A", "0", "vs.table.next", "btn_refresh", "menu-main.title", "x".repeat(120)}) {
      assertTrue(LocalizationValidator.isKey(ok), ok);
    }
    for (String bad : new String[] {"", ".a", "-a", "_a", "a b", "a/b", "[[a]]", "x".repeat(121), "a\n", "ä"}) {
      assertFalse(LocalizationValidator.isKey(bad), "refused: [" + bad + "]");
    }
    assertProblem(tokens("{\"a b\": {\"value\": \"x\"}}"), "tokens.a b", "key must match");
  }

  public void testEntries() {
    assertValid(tokens("{}"), "empty map");
    assertValid(
        tokens("{\"a\": {\"value\": \"A\"}, \"b\": {\"value\": \"\", \"context\": \"note\"}, \"c\": {\"value\": \"C\", \"context\": null}}"),
        "value, empty value, context, null context");
    assertProblem(tokens("{\"a\": \"plain\"}"), "tokens.a", "must be an object");
    assertProblem(tokens("{\"a\": {}}"), "tokens.a.value", "is required");
    assertProblem(tokens("{\"a\": {\"value\": null}}"), "tokens.a.value", "is required");
    assertProblem(tokens("{\"a\": {\"value\": 1}}"), "tokens.a.value", "must be a string");
    assertProblem(tokens("{\"a\": {\"value\": \"x\", \"context\": 2}}"), "tokens.a.context", "must be a string");
    assertProblem(tokens("{\"a\": {\"value\": \"x\", \"note\": \"y\"}}"), "tokens.a.note", "unknown property");
    assertProblem(LocalizationValidator.validateTokens(null, "tokens"), "tokens", "is required");
    assertProblem(tokens("[]"), "tokens", "must be an object");
  }

  public void testLengthsInCodePoints() {
    ObjectNode t = Json.newObject();
    t.putObject("ok").put("value", "😀".repeat(2000)).put("context", "😀".repeat(500));
    assertValid(LocalizationValidator.validateTokens(t, "tokens"), "2000 / 500 code points");
    t.putObject("long").put("value", "x".repeat(2001));
    t.putObject("ctx").put("value", "x").put("context", "x".repeat(501));
    List<ApiException.Detail> p = LocalizationValidator.validateTokens(t, "tokens");
    assertProblem(p, "tokens.long.value", "at most 2000 characters");
    assertProblem(p, "tokens.ctx.context", "at most 500 characters");
  }

  public void testKeyLimit() {
    ObjectNode t = Json.newObject();
    for (int i = 0; i < 4; i++) {
      t.putObject("k" + i).put("value", "v");
    }
    assertValid(LocalizationValidator.validateTokens(t, "tokens", 4), "4 of 4");
    t.putObject("k4").put("value", "v");
    assertProblem(LocalizationValidator.validateTokens(t, "tokens", 4), "tokens", "at most 4 keys");
    assertEquals(5000, Limits.LOCALIZATION_KEYS, "the contract's 5000 keys per locale");
    assertEquals(1024 * 1024, Limits.LOCALIZATION_BODY_BYTES, "1 MiB body");
  }

  public void testRemove() {
    JsonNode set = json("{\"a\": {\"value\": \"A\"}}");
    assertValid(LocalizationValidator.validateRemove(null, set, "remove"), "absent");
    assertValid(LocalizationValidator.validateRemove(json("[\"b\", \"c\"]"), set, "remove"), "two keys");
    assertProblem(LocalizationValidator.validateRemove(json("{}"), set, "remove"), "remove", "must be an array");
    List<ApiException.Detail> p =
        LocalizationValidator.validateRemove(json("[1, \"a b\", \"a\", \"c\", \"c\"]"), set, "remove");
    assertProblem(p, "remove[0]", "must be a string");
    assertProblem(p, "remove[1]", "key must match");
    assertProblem(p, "remove[2]", "also in set");
    assertProblem(p, "remove[4]", "duplicate key c");
  }

  public void testNormalizeKeepsValueAndContextOnly() {
    JsonNode stored =
        LocalizationValidator.normalize(json("{\"a\": {\"value\": \"A\", \"context\": null}, \"b\": {\"context\": \"n\", \"value\": \"B\"}}"));
    assertEquals(json("{\"a\": {\"value\": \"A\"}, \"b\": {\"value\": \"B\", \"context\": \"n\"}}"), stored, "stored form");
    assertEquals(Json.newObject(), LocalizationValidator.normalize(null), "null gives an empty map");
  }
}
