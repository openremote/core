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

package org.viewstudio.packaging;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The rewrites a view's content gets on its way through a bundle (docs/packaging.md, "Import", rule 6): the realm of
 * {@code CUSTOM_REST} paths and the asset ids. Every method returns a rewritten deep copy; the input is not changed.
 */
public final class ContentRewrite {

  /** The realm placeholder of a {@code CUSTOM_REST} path in a bundle. */
  public static final String REALM_PLACEHOLDER = "{realm}";

  static final String CUSTOM_REST = "CUSTOM_REST";

  /** {@code /api/<one segment>/}: the realm prefix of a {@code CUSTOM_REST} path. */
  static final Pattern API_PREFIX = Pattern.compile("^/api/([^/]+)/");

  private ContentRewrite() {}

  /** Export: every {@code CUSTOM_REST} path {@code /api/<any realm>/...} becomes {@code /api/{realm}/...}. */
  public static JsonNode toPlaceholder(JsonNode content) {
    return rewritePaths(content, null);
  }

  /** Import: {@code /api/{realm}/...} becomes {@code /api/<realm>/...}; other paths are left as they are. */
  public static JsonNode fromPlaceholder(JsonNode content, String realm) {
    return rewritePaths(content, realm);
  }

  /**
   * Replaces asset ids where {@link DependencyScanner} finds them: {@code Config.assetId}, {@code Config.parentId},
   * {@code Parameters.assetId} and {@code Parameters.parentId} of every data source.
   */
  public static JsonNode mapAssets(JsonNode content, Map<String, String> assets) {
    if (content == null || !content.isObject() || assets.isEmpty()) {
      return content;
    }
    ObjectNode copy = ((ObjectNode) content).deepCopy();
    JsonNode data = copy.get("Data");
    if (data == null || !data.isObject()) {
      return copy;
    }
    for (Map.Entry<String, JsonNode> e : data.properties()) {
      if (!e.getValue().isObject()) {
        continue;
      }
      for (String area : new String[] {"Config", "Parameters"}) {
        JsonNode o = e.getValue().get(area);
        if (o == null || !o.isObject()) {
          continue;
        }
        for (String member : DependencyScanner.ASSET_MEMBERS) {
          JsonNode v = o.get(member);
          if (v != null && v.isTextual() && assets.containsKey(v.textValue())) {
            ((ObjectNode) o).put(member, assets.get(v.textValue()));
          }
        }
      }
    }
    return copy;
  }

  private static JsonNode rewritePaths(JsonNode content, String realm) {
    if (content == null || !content.isObject()) {
      return content;
    }
    ObjectNode copy = ((ObjectNode) content).deepCopy();
    JsonNode data = copy.get("Data");
    if (data == null || !data.isObject()) {
      return copy;
    }
    for (Map.Entry<String, JsonNode> e : data.properties()) {
      JsonNode ds = e.getValue();
      JsonNode type = ds.isObject() ? ds.get("SourceType") : null;
      JsonNode config = ds.isObject() ? ds.get("Config") : null;
      if (type == null || !CUSTOM_REST.equals(type.textValue()) || config == null || !config.isObject()) {
        continue;
      }
      JsonNode path = config.get("path");
      if (path == null || !path.isTextual()) {
        continue;
      }
      Matcher m = API_PREFIX.matcher(path.textValue());
      if (!m.find()) {
        continue;
      }
      String rest = path.textValue().substring(m.end());
      if (realm == null) {
        ((ObjectNode) config).put("path", "/api/" + REALM_PLACEHOLDER + "/" + rest);
      } else if (REALM_PLACEHOLDER.equals(m.group(1))) {
        ((ObjectNode) config).put("path", "/api/" + realm + "/" + rest);
      }
    }
    return copy;
  }
}
