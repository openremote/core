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
import java.util.ArrayList;
import java.util.List;
import org.viewstudio.store.ViewStore.ContentCandidate;

/**
 * Exact "does this view document use widget X" check: walks the widget tree ({@code UI} and the {@code Widgets}
 * arrays, recursively) and compares each node's {@code Properties.Type}. Values elsewhere (other members of
 * {@code Properties}, data sources, bindings, events) never count, unlike a text search on the JSON.
 */
public final class WidgetUsage {

  /** Bounds for documents that were stored before a validation change; valid documents are far below them. */
  static final int MAX_DEPTH = 64;

  static final int MAX_NODES = 100_000;

  private WidgetUsage() {}

  /** True if a node of the document's widget tree has the widget as its type. Null or malformed documents use nothing. */
  public static boolean usesWidget(JsonNode content, String widgetName) {
    if (content == null || !content.isObject() || widgetName == null) {
      return false;
    }
    int[] budget = {MAX_NODES};
    return walk(content.get("UI"), widgetName, 1, budget);
  }

  /** Names of the candidates whose content uses the widget, in candidate order. */
  public static List<String> viewsUsing(List<ContentCandidate> candidates, String widgetName) {
    List<String> out = new ArrayList<>();
    for (ContentCandidate c : candidates) {
      if (usesWidget(c.content(), widgetName)) {
        out.add(c.name());
      }
    }
    return out;
  }

  private static boolean walk(JsonNode node, String widgetName, int depth, int[] budget) {
    if (node == null || !node.isObject() || depth > MAX_DEPTH || budget[0]-- <= 0) {
      return false;
    }
    JsonNode props = node.get("Properties");
    JsonNode type = props != null && props.isObject() ? props.get("Type") : null;
    if (type != null && type.isTextual() && type.textValue().equals(widgetName)) {
      return true;
    }
    JsonNode children = node.get("Widgets");
    if (children != null && children.isArray()) {
      for (JsonNode child : children) {
        if (walk(child, widgetName, depth + 1, budget)) {
          return true;
        }
      }
    }
    return false;
  }
}
