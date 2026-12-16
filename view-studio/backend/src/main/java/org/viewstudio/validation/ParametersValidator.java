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
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.api.Problems;

/**
 * Validates the {@code parameters} object of a view (docs/api.md, Views; column {@code parameters_json}):
 * {@code {"<name>": {"baseType": "STRING", "default": "...", "required": false}}}. Names match
 * {@link Names#PARAMETER_NAME}, at most {@value #MAX_PARAMETERS} entries, {@code baseType} is required and one of
 * the seven base types, {@code default} must match the base type, {@code required} is a boolean; other members are
 * rejected (strict reading).
 */
public final class ParametersValidator {

  public static final String ROOT = "parameters";
  public static final int MAX_PARAMETERS = 50;
  static final Set<String> KEYS = Set.of("baseType", "default", "required");

  private ParametersValidator() {}

  /** Problems of a {@code parameters} object; absent or null is valid (no parameters). */
  public static List<ApiException.Detail> validate(JsonNode parameters) {
    Problems p = new Problems(ROOT);
    if (Json.isAbsent(parameters)) {
      return p.details();
    }
    if (!parameters.isObject()) {
      p.add(ROOT, "must be an object");
      return p.details();
    }
    if (parameters.size() > MAX_PARAMETERS) {
      p.add(ROOT, "at most " + MAX_PARAMETERS + " parameters");
    }
    for (Map.Entry<String, JsonNode> e : parameters.properties()) {
      String kp = Problems.child(ROOT, e.getKey());
      if (!Names.isParameterName(e.getKey())) {
        p.add(kp, "parameter name must match " + Names.PARAMETER_NAME.pattern());
      }
      JsonNode def = e.getValue();
      if (!def.isObject()) {
        p.add(kp, "must be an object");
        continue;
      }
      Json.rejectUnknown((ObjectNode) def, KEYS, kp, p);
      JsonNode type = def.get("baseType");
      String tp = Problems.child(kp, "baseType");
      ValueTypes t = null;
      if (Json.isAbsent(type)) {
        p.add(tp, "is required");
      } else if (!type.isTextual()) {
        p.add(tp, "must be a string");
      } else {
        Optional<ValueTypes> parsed = ValueTypes.parse(type.textValue());
        if (parsed.isEmpty()) {
          p.add(tp, "unknown base type " + type.textValue());
        } else {
          t = parsed.get();
        }
      }
      if (t != null && !t.matches(def.get("default"))) {
        p.add(Problems.child(kp, "default"), "does not match base type " + t.name());
      }
      JsonNode required = def.get("required");
      if (!Json.isAbsent(required) && !required.isBoolean()) {
        p.add(Problems.child(kp, "required"), "must be a boolean");
      }
    }
    return p.details();
  }

  /** The parameter names of a valid {@code parameters} object (empty for absent), for content validation. */
  public static Set<String> names(JsonNode parameters) {
    Set<String> names = new TreeSet<>();
    if (parameters != null && parameters.isObject()) {
      for (Map.Entry<String, JsonNode> e : parameters.properties()) {
        names.add(e.getKey());
      }
    }
    return Set.copyOf(names);
  }
}
