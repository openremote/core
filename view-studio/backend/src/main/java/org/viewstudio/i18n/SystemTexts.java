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
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.logging.Level;
import java.util.logging.Logger;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.validation.LocalizationValidator;

/**
 * The read-only {@code system} layer of the localization (docs/presentation.md, "Layers and lookup"): the fixed English texts of the
 * built-in widgets, shipped in the JAR as {@code i18n/system.json} in the stored token format
 * ({@code {"<key>": {"value": "...", "context": "..."}}}), plus translations of those texts in
 * {@code i18n/system.<language>.json} for the languages of {@link #TRANSLATIONS}.
 *
 * <p>A translation file holds a subset of the keys of {@code system.json} (normally all of them) in the same format;
 * the lookup of a locale lays the translations of its fallback chain over the English texts, least specific first
 * ({@link #tokens(String)}), so a requested {@code tr-TR} gets {@code system.tr.json} over {@code system.json}. The
 * whole system layer stays below every realm row: a realm's {@code default} or language row still overrides it.
 * {@link #tokens()} (the {@code GET /localization/system} table without {@code ?locale=}, the key set used by scans
 * and imports) is the English file alone.
 *
 * <p>The files are read once per JVM. A missing or invalid {@code system.json} is logged as SEVERE and gives an empty
 * layer; a missing or invalid translation is logged as SEVERE and left out (that language then gets the English
 * texts). Neither ever stops the extension (the widgets then show their English fallback arguments). The unit test
 * {@code SystemTextsTest} keeps the files valid and complete.
 */
public final class SystemTexts {

  private static final Logger LOG = Logger.getLogger(SystemTexts.class.getName());

  public static final String RESOURCE = "i18n/system.json";

  /** The most keys the system file may hold (the per-locale limit of a realm row). */
  public static final int MAX_KEYS = 5000;

  /** The languages with a translation of the system texts, each in {@link #translationResource(String)}. */
  public static final List<String> TRANSLATIONS = List.of("tr");

  private static final class Holder {
    static final ObjectNode TOKENS = loadOrEmpty(SystemTexts::readResource);
    static final Map<String, ObjectNode> TRANSLATED =
        loadTranslationsOrEmpty(SystemTexts::readResource, TRANSLATIONS, TOKENS);
  }

  private SystemTexts() {}

  /** The resource name of the translation into a language: {@code i18n/system.<language>.json}. */
  public static String translationResource(String language) {
    return "i18n/system." + language + ".json";
  }

  /** A copy of the system token map (stored format): the English texts. */
  public static ObjectNode tokens() {
    return Holder.TOKENS.deepCopy();
  }

  /**
   * A copy of the system token map for a requested locale (stored format): the English texts with the translations of
   * the locale's fallback chain laid over them, least specific first. {@code default}, {@code null} and a language
   * without a translation give the English texts.
   */
  public static ObjectNode tokens(String requested) {
    return translated(Holder.TOKENS, Holder.TRANSLATED, requested);
  }

  /** The languages whose translation was loaded (a subset of {@link #TRANSLATIONS}). */
  public static List<String> loadedTranslations() {
    return List.copyOf(Holder.TRANSLATED.keySet());
  }

  /** {@link #tokens(String)} over given maps (for the tests). Only the {@code value} of a known key is replaced. */
  static ObjectNode translated(ObjectNode base, Map<String, ObjectNode> translations, String requested) {
    ObjectNode out = base.deepCopy();
    List<String> chain = Localizations.chain(requested);
    for (int i = chain.size() - 1; i >= 0; i--) {
      ObjectNode translation = translations.get(chain.get(i));
      if (translation == null) {
        continue;
      }
      for (Map.Entry<String, JsonNode> e : translation.properties()) {
        JsonNode entry = out.get(e.getKey());
        JsonNode value = e.getValue().get("value");
        if (entry instanceof ObjectNode target && value != null && value.isTextual()) {
          target.put("value", value.textValue());
        }
      }
    }
    return out;
  }

  /** Number of system keys. */
  public static int size() {
    return Holder.TOKENS.size();
  }

  /**
   * Parses and validates a system file. Throws {@link IllegalStateException} when it is missing, not JSON or does not
   * follow the token rules.
   */
  public static ObjectNode load(Function<String, byte[]> loader) {
    byte[] bytes = loader.apply(RESOURCE);
    if (bytes == null) {
      throw new IllegalStateException(RESOURCE + " not found");
    }
    JsonNode node;
    try {
      node = Json.parse(new String(bytes, StandardCharsets.UTF_8));
    } catch (ApiException e) {
      throw new IllegalStateException(RESOURCE + " is not valid JSON: " + e.getDetails(), e);
    }
    List<ApiException.Detail> problems = LocalizationValidator.validateTokens(node, "system", MAX_KEYS);
    if (!problems.isEmpty()) {
      throw new IllegalStateException(RESOURCE + " is invalid: " + problems);
    }
    return LocalizationValidator.normalize(node);
  }

  static ObjectNode loadOrEmpty(Function<String, byte[]> loader) {
    try {
      return load(loader);
    } catch (RuntimeException e) {
      LOG.log(Level.SEVERE, "View Studio: the system texts cannot be loaded; the layer stays empty", e);
      return Json.newObject();
    }
  }

  /**
   * Parses and validates the translation into one language against the English map: the file must exist, follow the
   * token rules and hold only keys of the English map. Throws {@link IllegalStateException} otherwise.
   */
  public static ObjectNode loadTranslation(Function<String, byte[]> loader, String language, ObjectNode english) {
    if (!LocalizationValidator.isLanguage(language)) {
      throw new IllegalStateException("not a language id: " + language);
    }
    String name = translationResource(language);
    byte[] bytes = loader.apply(name);
    if (bytes == null) {
      throw new IllegalStateException(name + " not found");
    }
    JsonNode node;
    try {
      node = Json.parse(new String(bytes, StandardCharsets.UTF_8));
    } catch (ApiException e) {
      throw new IllegalStateException(name + " is not valid JSON: " + e.getDetails(), e);
    }
    List<ApiException.Detail> problems = LocalizationValidator.validateTokens(node, "system." + language, MAX_KEYS);
    if (!problems.isEmpty()) {
      throw new IllegalStateException(name + " is invalid: " + problems);
    }
    ObjectNode tokens = LocalizationValidator.normalize(node);
    List<String> unknown = new ArrayList<>();
    tokens
        .fieldNames()
        .forEachRemaining(
            k -> {
              if (!english.has(k)) {
                unknown.add(k);
              }
            });
    if (!unknown.isEmpty()) {
      throw new IllegalStateException(name + " has keys that are not in " + RESOURCE + ": " + unknown);
    }
    return tokens;
  }

  static Map<String, ObjectNode> loadTranslationsOrEmpty(
      Function<String, byte[]> loader, List<String> languages, ObjectNode english) {
    Map<String, ObjectNode> out = new LinkedHashMap<>();
    for (String language : languages) {
      try {
        out.put(language, loadTranslation(loader, language, english));
      } catch (RuntimeException e) {
        LOG.log(
            Level.SEVERE,
            "View Studio: the system texts in " + language + " cannot be loaded; that language gets the English texts",
            e);
      }
    }
    return out;
  }

  private static byte[] readResource(String name) {
    try (InputStream in = SystemTexts.class.getClassLoader().getResourceAsStream(name)) {
      return in == null ? null : in.readAllBytes();
    } catch (IOException e) {
      LOG.log(Level.SEVERE, "View Studio: cannot read " + name, e);
      return null;
    }
  }
}
