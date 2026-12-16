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
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;
import org.viewstudio.api.Json;
import org.viewstudio.validation.LocalizationValidator;

/**
 * The lookup of docs/presentation.md, "Layers and lookup" as pure functions. Layers, lowest to highest: {@code system}, {@code default},
 * then the language rows from the least to the most specific. For a requested {@code tr-TR} the rows are
 * {@code tr-TR}, {@code tr}, {@code default}, then {@code system}; a key found nowhere is not in the answer. The
 * caller passes the {@code system} layer of the requested locale ({@link SystemTexts#tokens(String)}), so a
 * translated system text sits in the same lowest place as the English one.
 *
 * <p>Ids with a script ({@code zh-Hant-TW}) fall back one subtag at a time: {@code zh-Hant-TW}, {@code zh-Hant},
 * {@code zh}, {@code default}.
 */
public final class Localizations {

  private Localizations() {}

  /** The rows to look in, most specific first, always ending with {@code default}. */
  public static List<String> chain(String requested) {
    List<String> out = new ArrayList<>();
    if (requested != null && !LocalizationValidator.DEFAULT.equals(requested)) {
      String s = requested;
      while (true) {
        out.add(s);
        int dash = s.lastIndexOf('-');
        if (dash < 0) {
          break;
        }
        s = s.substring(0, dash);
      }
    }
    out.add(LocalizationValidator.DEFAULT);
    return out;
  }

  /**
   * The body of {@code GET /localization/effective}: {@code {"requested", "resolved", "tokens", "locales"}}.
   *
   * @param requested the requested locale ({@code default} or a language id)
   * @param rows stored token maps of the rows of the chain that exist (locale to stored tokens)
   * @param system the system layer (stored format)
   * @param allLocales the ids of every row of the realm
   */
  public static ObjectNode effective(
      String requested, Map<String, JsonNode> rows, JsonNode system, Collection<String> allLocales) {
    List<String> chain = chain(requested);
    Map<String, String> merged = new TreeMap<>();
    overlay(merged, system);
    for (int i = chain.size() - 1; i >= 0; i--) {
      overlay(merged, rows.get(chain.get(i)));
    }
    String resolved = LocalizationValidator.DEFAULT;
    for (String locale : chain) {
      if (rows.containsKey(locale)) {
        resolved = locale;
        break;
      }
    }
    ObjectNode o = Json.newObject();
    o.put("requested", requested);
    o.put("resolved", resolved);
    ObjectNode tokens = o.putObject("tokens");
    merged.forEach(tokens::put);
    o.set("locales", locales(allLocales));
    return o;
  }

  /** {@code default} first, then the language rows by id; {@code system} never. */
  public static ArrayNode locales(Collection<String> allLocales) {
    ArrayNode out = Json.newArray();
    out.add(LocalizationValidator.DEFAULT);
    TreeSet<String> others = new TreeSet<>(allLocales);
    others.remove(LocalizationValidator.DEFAULT);
    others.remove(LocalizationValidator.SYSTEM);
    others.forEach(out::add);
    return out;
  }

  /** Applies a stored token map ({@code {key: {"value", ...}}}) over the merged values. */
  private static void overlay(Map<String, String> merged, JsonNode tokens) {
    if (tokens == null || !tokens.isObject()) {
      return;
    }
    for (Map.Entry<String, JsonNode> e : tokens.properties()) {
      JsonNode value = e.getValue() == null ? null : e.getValue().get("value");
      if (value != null && value.isTextual()) {
        merged.put(e.getKey(), value.textValue());
      }
    }
  }
}
