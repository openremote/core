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

import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.IOException;
import java.net.URISyntaxException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.viewstudio.builtin.BuiltinWidgets;
import org.viewstudio.testing.TestCase;
import org.viewstudio.validation.LocalizationValidator;

/**
 * The {@code system} layer ({@code i18n/system.json}, docs/presentation.md, "Layers and lookup"): valid, and complete for the built-in
 * widgets. A built-in that uses a fixed text key that is missing from the file fails {@link #testEveryBuiltinKeyIsInSystemJson}.
 * Every translation ({@code i18n/system.<language>.json}) is valid, loads, and translates every key with the same
 * {@code {placeholders}}.
 *
 * <p>Keys are found in the {@code widget.js} of every folder under {@code builtin/} (also folders that are not yet in
 * {@link BuiltinWidgets#NAMES}): the literal first argument of {@code ctx.t(...)}, the literal second argument of the
 * widgets' helper {@code text(ctx, 'key', 'fallback')}, and every string literal that starts with {@code vs.} and
 * has the key form (tables such as {@code {key: 'vs.state.good', ...}}).
 */
public class SystemTextsTest extends TestCase {

  private static final String KEY = "([A-Za-z0-9][A-Za-z0-9._-]{0,119})";
  private static final Pattern CTX_T = Pattern.compile("ctx\\.t\\(\\s*(['\"`])" + KEY + "\\1");
  private static final Pattern TEXT_HELPER = Pattern.compile("\\btext\\(\\s*[^,()]+,\\s*(['\"`])" + KEY + "\\1");
  private static final Pattern VS_LITERAL = Pattern.compile("(['\"`])(vs\\.[A-Za-z0-9._-]{1,117})\\1");

  /** {@code widget.js} text per built-in folder. */
  static Map<String, String> builtinSources() throws IOException, URISyntaxException {
    Map<String, String> out = new TreeMap<>();
    URL root = SystemTextsTest.class.getClassLoader().getResource("builtin");
    if (root != null && "file".equals(root.getProtocol())) {
      try (Stream<Path> dirs = Files.list(Path.of(root.toURI()))) {
        for (Path dir : dirs.filter(Files::isDirectory).toList()) {
          Path js = dir.resolve("widget.js");
          if (Files.isRegularFile(js)) {
            out.put(dir.getFileName().toString(), Files.readString(js, StandardCharsets.UTF_8));
          }
        }
      }
      return out;
    }
    for (String name : BuiltinWidgets.NAMES) {
      URL js = SystemTextsTest.class.getClassLoader().getResource("builtin/" + name + "/widget.js");
      try (var in = js.openStream()) {
        out.put(name, new String(in.readAllBytes(), StandardCharsets.UTF_8));
      }
    }
    return out;
  }

  /** The fixed text keys a widget source uses. */
  static TreeSet<String> keys(String source) {
    TreeSet<String> out = new TreeSet<>();
    for (Pattern p : List.of(CTX_T, TEXT_HELPER, VS_LITERAL)) {
      Matcher m = p.matcher(source);
      while (m.find()) {
        out.add(m.group(2));
      }
    }
    return out;
  }

  public void testFileIsValid() {
    ObjectNode tokens = SystemTexts.tokens();
    assertTrue(tokens.size() >= 20, "system keys: " + tokens.size());
    assertEquals(tokens.size(), SystemTexts.size(), "size");
    tokens.properties()
        .forEach(
            e -> {
              assertTrue(LocalizationValidator.isKey(e.getKey()), "key " + e.getKey());
              assertTrue(!e.getValue().get("value").textValue().isBlank(), "English text of " + e.getKey());
            });
    tokens.put("x", "changed");
    assertFalse(SystemTexts.tokens().has("x"), "tokens() hands out a copy");
  }

  public void testEveryBuiltinKeyIsInSystemJson() throws IOException, URISyntaxException {
    Map<String, String> sources = builtinSources();
    assertTrue(sources.size() >= BuiltinWidgets.NAMES.size(), "built-in sources found: " + sources.keySet());
    ObjectNode system = SystemTexts.tokens();
    List<String> missing = new ArrayList<>();
    int found = 0;
    for (Map.Entry<String, String> e : sources.entrySet()) {
      for (String key : keys(e.getValue())) {
        found++;
        if (!system.has(key)) {
          missing.add(e.getKey() + ": " + key);
        }
      }
    }
    assertTrue(found >= 20, "keys found in the built-ins: " + found);
    assertEquals(List.of(), missing, "keys used by built-ins but missing from i18n/system.json");
  }

  public void testKeyExtraction() {
    String js =
        """
        const a = ctx.t('direct.key', 'Fallback');
        const b = text(this._ctx, 'vs.helper.key', 'Text');
        const c = { marker: 'x', key: "vs.table.key", text: 'T' };
        const d = ctx.t(key, key); // not a literal
        const e = 'not.a.vs.key';
        """;
    assertEquals(
        new TreeSet<>(List.of("direct.key", "vs.helper.key", "vs.table.key")), keys(js), "literal keys only");
  }

  public void testBrokenFileGivesAnEmptyLayer() {
    assertThrows(IllegalStateException.class, () -> SystemTexts.load(name -> null), "missing");
    assertThrows(
        IllegalStateException.class,
        () -> SystemTexts.load(name -> "{\"a\": ".getBytes(StandardCharsets.UTF_8)),
        "not JSON");
    assertThrows(
        IllegalStateException.class,
        () -> SystemTexts.load(name -> "{\"a b\": {\"value\": \"x\"}}".getBytes(StandardCharsets.UTF_8)),
        "invalid key");
    assertEquals(0, SystemTexts.loadOrEmpty(name -> null).size(), "logged and empty, never thrown");
    assertEquals(
        "x",
        SystemTexts.load(name -> "{\"a\": {\"value\": \"x\", \"context\": null}}".getBytes(StandardCharsets.UTF_8))
            .get("a")
            .get("value")
            .textValue(),
        "a valid file loads");
  }

  private static final Pattern PLACEHOLDER = Pattern.compile("\\{[A-Za-z0-9_]+\\}");

  private static TreeSet<String> placeholders(String text) {
    TreeSet<String> out = new TreeSet<>();
    Matcher m = PLACEHOLDER.matcher(text);
    while (m.find()) {
      out.add(m.group());
    }
    return out;
  }

  private static List<String> keyList(ObjectNode o) {
    List<String> out = new ArrayList<>();
    o.fieldNames().forEachRemaining(out::add);
    return out;
  }

  public void testEveryTranslationIsLoadedAndComplete() {
    assertTrue(SystemTexts.TRANSLATIONS.contains("tr"), "Turkish is shipped");
    assertEquals(SystemTexts.TRANSLATIONS, SystemTexts.loadedTranslations(), "every translation loads");
    ObjectNode english = SystemTexts.tokens();
    for (String language : SystemTexts.TRANSLATIONS) {
      assertTrue(LocalizationValidator.isLanguage(language), "language id " + language);
      ObjectNode translated = SystemTexts.tokens(language);
      assertEquals(keyList(english), keyList(translated), language + ": the same keys as system.json");
      List<String> untranslated = new ArrayList<>();
      english
          .properties()
          .forEach(
              e -> {
                String en = e.getValue().get("value").textValue();
                String text = translated.get(e.getKey()).get("value").textValue();
                assertTrue(!text.isBlank(), language + " text of " + e.getKey());
                assertEquals(placeholders(en), placeholders(text), language + " placeholders of " + e.getKey());
                if (text.equals(en)) {
                  untranslated.add(e.getKey());
                }
              });
      assertEquals(List.of(), untranslated, language + ": keys whose text is still the English one");
    }
  }

  public void testTranslatedLayerFollowsTheChain() {
    ObjectNode english = SystemTexts.tokens();
    assertEquals("Veri yok", SystemTexts.tokens("tr").get("vs.table.empty").get("value").textValue(), "tr text");
    assertEquals("Veri yok", SystemTexts.tokens("tr-TR").get("vs.table.empty").get("value").textValue(), "tr-TR: tr");
    assertEquals(english, SystemTexts.tokens("default"), "default: English");
    assertEquals(english, SystemTexts.tokens(null), "absent: English");
    assertEquals(english, SystemTexts.tokens("de"), "no translation: English");
    assertEquals(
        english.get("vs.table.empty").get("context"),
        SystemTexts.tokens("tr").get("vs.table.empty").get("context"),
        "the translator note of system.json is kept");
    ObjectNode copy = SystemTexts.tokens("tr");
    copy.put("x", "changed");
    assertFalse(SystemTexts.tokens("tr").has("x"), "tokens(locale) hands out a copy");
  }

  public void testTranslationsOverlayLeastSpecificFirst() {
    ObjectNode base = obj("{\"a\": {\"value\": \"A\", \"context\": \"c\"}, \"b\": {\"value\": \"B\"}}");
    Map<String, ObjectNode> translations = new TreeMap<>();
    translations.put("pt", obj("{\"a\": {\"value\": \"pt A\"}, \"b\": {\"value\": \"pt B\"}}"));
    translations.put("pt-BR", obj("{\"a\": {\"value\": \"pt-BR A\"}, \"z\": {\"value\": \"Z\"}}"));
    ObjectNode br = SystemTexts.translated(base, translations, "pt-BR");
    assertEquals("pt-BR A", br.get("a").get("value").textValue(), "most specific wins");
    assertEquals("pt B", br.get("b").get("value").textValue(), "then the language");
    assertEquals("c", br.get("a").get("context").textValue(), "context kept");
    assertFalse(br.has("z"), "a key that is not in the English map is never added");
    assertEquals("A", SystemTexts.translated(base, translations, "default").get("a").get("value").textValue(), "default");
    assertEquals("A", base.get("a").get("value").textValue(), "the base map is not changed");
  }

  public void testBrokenTranslationIsLeftOut() {
    ObjectNode english = obj("{\"a\": {\"value\": \"A\"}}");
    Function<String, byte[]> files =
        name ->
            switch (name) {
              case "i18n/system.tr.json" -> "{\"a\": {\"value\": \"tr A\"}}".getBytes(StandardCharsets.UTF_8);
              case "i18n/system.de.json" -> "{\"a\": ".getBytes(StandardCharsets.UTF_8);
              case "i18n/system.fr.json" -> "{\"b\": {\"value\": \"x\"}}".getBytes(StandardCharsets.UTF_8);
              case "i18n/system.es.json" -> "{\"a b\": {\"value\": \"x\"}}".getBytes(StandardCharsets.UTF_8);
              default -> null;
            };
    assertEquals("tr A", SystemTexts.loadTranslation(files, "tr", english).get("a").get("value").textValue(), "valid");
    assertThrows(IllegalStateException.class, () -> SystemTexts.loadTranslation(files, "it", english), "missing");
    assertThrows(IllegalStateException.class, () -> SystemTexts.loadTranslation(files, "de", english), "not JSON");
    assertThrows(IllegalStateException.class, () -> SystemTexts.loadTranslation(files, "fr", english), "unknown key");
    assertThrows(IllegalStateException.class, () -> SystemTexts.loadTranslation(files, "es", english), "invalid key");
    assertThrows(IllegalStateException.class, () -> SystemTexts.loadTranslation(files, "system", english), "no language");
    Map<String, ObjectNode> loaded =
        SystemTexts.loadTranslationsOrEmpty(files, List.of("tr", "de", "fr", "it"), english);
    assertEquals(List.of("tr"), List.copyOf(loaded.keySet()), "broken translations are logged and left out");
  }
}
