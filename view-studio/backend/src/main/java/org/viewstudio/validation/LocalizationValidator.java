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
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.api.Problems;

/**
 * Rules of the localization tables (docs/presentation.md, "Layers and lookup"): locale ids, keys and token entries. Pure functions; every
 * problem is reported with its path, validation does not stop at the first one.
 *
 * <p>A token map is {@code {"<key>": {"value": "...", "context": "..."}}}: {@code value} is required (a string of at
 * most {@value #VALUE_MAX} characters, empty allowed), {@code context} is optional (at most {@value #CONTEXT_MAX}
 * characters); other members are refused. Lengths are counted in Unicode code points, as for display names.
 */
public final class LocalizationValidator {

  /** The realm's fallback language. Always listed, never deleted. */
  public static final String DEFAULT = "default";

  /** The read-only layer shipped in the JAR ({@code i18n/system.json}). Never written. */
  public static final String SYSTEM = "system";

  /** Language ids: language, optional script, optional region ({@code tr}, {@code pt-BR}, {@code zh-Hant-TW}). */
  public static final Pattern LOCALE = Pattern.compile("^[a-z]{2,3}(-[A-Z][a-z]{3})?(-[A-Z]{2})?$");

  public static final Pattern KEY = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$");

  public static final int VALUE_MAX = 2000;
  public static final int CONTEXT_MAX = 500;

  static final Set<String> ENTRY_KEYS = Set.of("value", "context");

  private LocalizationValidator() {}

  /** True for {@code default} and for a language id of {@link #LOCALE}; false for {@code system} and anything else. */
  public static boolean isWritableLocale(String s) {
    return DEFAULT.equals(s) || isLanguage(s);
  }

  /** True for a language id ({@link #LOCALE}); {@code default} and {@code system} are not language ids. */
  public static boolean isLanguage(String s) {
    return s != null && LOCALE.matcher(s).matches();
  }

  /** True for {@code system}, {@code default} or a language id: every locale a read may name. */
  public static boolean isKnownLocaleForm(String s) {
    return SYSTEM.equals(s) || isWritableLocale(s);
  }

  public static boolean isKey(String s) {
    return s != null && KEY.matcher(s).matches();
  }

  /** The problem of a locale id that a write names, or null when it may be written. */
  public static String writableLocaleProblem(String s) {
    if (SYSTEM.equals(s)) {
      return "the locale system is read only";
    }
    if (!isWritableLocale(s)) {
      return "must be default or match " + LOCALE.pattern();
    }
    return null;
  }

  /**
   * Problems of a whole token map ({@code PUT}, {@code PATCH set}, the system file). {@code maxKeys} is the most keys the
   * map may hold.
   */
  public static List<ApiException.Detail> validateTokens(JsonNode tokens, String path, int maxKeys) {
    Problems p = new Problems(path);
    checkTokens(tokens, path, maxKeys, p);
    return p.details();
  }

  /** {@link #validateTokens(JsonNode, String, int)} with the per-locale limit {@link Limits#LOCALIZATION_KEYS}. */
  public static List<ApiException.Detail> validateTokens(JsonNode tokens, String path) {
    return validateTokens(tokens, path, Limits.LOCALIZATION_KEYS);
  }

  private static void checkTokens(JsonNode tokens, String path, int maxKeys, Problems p) {
    if (Json.isAbsent(tokens)) {
      p.add(path, "is required");
      return;
    }
    if (!tokens.isObject()) {
      p.add(path, "must be an object");
      return;
    }
    if (tokens.size() > maxKeys) {
      p.add(path, "at most " + maxKeys + " keys");
    }
    for (Map.Entry<String, JsonNode> e : tokens.properties()) {
      String kp = Problems.child(path, e.getKey());
      if (!isKey(e.getKey())) {
        p.add(kp, "key must match " + KEY.pattern());
      }
      checkEntry(e.getValue(), kp, p);
    }
  }

  /** Problems of one entry {@code {"value", "context"?}}. */
  static void checkEntry(JsonNode entry, String path, Problems p) {
    if (entry == null || !entry.isObject()) {
      p.add(path, "must be an object with value and optional context");
      return;
    }
    Json.rejectUnknown((ObjectNode) entry, ENTRY_KEYS, path, p);
    JsonNode value = entry.get("value");
    String vp = Problems.child(path, "value");
    if (Json.isAbsent(value)) {
      p.add(vp, "is required");
    } else if (!value.isTextual()) {
      p.add(vp, "must be a string");
    } else if (length(value.textValue()) > VALUE_MAX) {
      p.add(vp, "at most " + VALUE_MAX + " characters");
    }
    JsonNode context = entry.get("context");
    String cp = Problems.child(path, "context");
    if (!Json.isAbsent(context)) {
      if (!context.isTextual()) {
        p.add(cp, "must be a string");
      } else if (length(context.textValue()) > CONTEXT_MAX) {
        p.add(cp, "at most " + CONTEXT_MAX + " characters");
      }
    }
  }

  /**
   * Problems of the {@code remove} member of a {@code PATCH}: an array of keys (at most {@link Limits#LOCALIZATION_KEYS}),
   * none of which may also be in {@code set}.
   */
  public static List<ApiException.Detail> validateRemove(JsonNode remove, JsonNode set, String path) {
    Problems p = new Problems(path);
    if (Json.isAbsent(remove)) {
      return p.details();
    }
    if (!remove.isArray()) {
      p.add(path, "must be an array of keys");
      return p.details();
    }
    if (remove.size() > Limits.LOCALIZATION_KEYS) {
      p.add(path, "at most " + Limits.LOCALIZATION_KEYS + " keys");
    }
    Set<String> seen = new HashSet<>();
    for (int i = 0; i < remove.size(); i++) {
      JsonNode k = remove.get(i);
      String ip = Problems.index(path, i);
      if (!k.isTextual()) {
        p.add(ip, "must be a string");
      } else if (!isKey(k.textValue())) {
        p.add(ip, "key must match " + KEY.pattern());
      } else if (set != null && set.isObject() && set.has(k.textValue())) {
        p.add(ip, "key " + k.textValue() + " is also in set");
      } else if (!seen.add(k.textValue())) {
        p.add(ip, "duplicate key " + k.textValue());
      }
    }
    return p.details();
  }

  /**
   * The stored form of a valid token map: per key exactly {@code value} and, when given, {@code context} (a
   * {@code null} context is dropped). Keys keep their order.
   */
  public static ObjectNode normalize(JsonNode tokens) {
    ObjectNode out = Json.newObject();
    if (tokens == null || !tokens.isObject()) {
      return out;
    }
    for (Map.Entry<String, JsonNode> e : tokens.properties()) {
      out.set(e.getKey(), normalizeEntry(e.getValue()));
    }
    return out;
  }

  private static ObjectNode normalizeEntry(JsonNode entry) {
    ObjectNode o = Json.newObject();
    o.put("value", entry.get("value").textValue());
    JsonNode context = entry.get("context");
    if (!Json.isAbsent(context)) {
      o.put("context", context.textValue());
    }
    return o;
  }

  private static int length(String s) {
    return s.codePointCount(0, s.length());
  }
}
