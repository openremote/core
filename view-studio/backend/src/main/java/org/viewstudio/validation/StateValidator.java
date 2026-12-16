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
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.api.Problems;

/**
 * Rules of state definitions (docs/presentation.md, "State definitions"). Pure functions; all problems are reported with their paths
 * ({@code rules[1].value2}, {@code rules[0].style.color}).
 *
 * <p>Readings where the contract is silent (the stricter one is taken):
 *
 * <ul>
 *   <li>Rule members: {@code op} (required), {@code value}, {@code value2}, {@code ignoreCase}, {@code label},
 *       {@code style}; others are refused. {@code style} is optional.
 *   <li>{@code value} is required for every op but {@code default}; {@code default} has no {@code value},
 *       {@code value2} or {@code ignoreCase}.
 *   <li>{@code between}: {@code value2} is required, a number greater than {@code value}; {@code value2} is refused
 *       for every other op.
 *   <li>{@code ignoreCase} is a boolean and only allowed for base type {@code STRING}.
 *   <li>A {@code STRING} value (also each entry of {@code in}) has at most {@value #STRING_VALUE_MAX} characters.
 *   <li>Colours: {@code #rgb}, {@code #rrggbb}, {@code #rrggbbaa}; {@code rgb()}, {@code rgba()}, {@code hsl()},
 *       {@code hsla()} with three or four numbers (optionally {@code %} or {@code deg}) separated by commas, spaces or a
 *       slash; {@code var(--vs-...)} or {@code var(--or-...)} with a theme token name and no fallback. At most
 *       {@value #COLOR_MAX} characters.
 * </ul>
 */
public final class StateValidator {

  public static final String NUMBER = "NUMBER";
  public static final String STRING = "STRING";
  public static final String BOOLEAN = "BOOLEAN";
  public static final Set<String> BASE_TYPES = Set.of(NUMBER, STRING, BOOLEAN);

  public static final String DEFAULT_OP = "default";
  public static final Set<String> NUMBER_OPS = Set.of("lt", "lte", "gt", "gte", "eq", "ne", "between");
  public static final Set<String> STRING_OPS = Set.of("eq", "ne", "contains", "startsWith", "in");
  public static final Set<String> BOOLEAN_OPS = Set.of("eq");

  public static final Set<String> TONES = Set.of("good", "warning", "critical", "info", "neutral");

  public static final int MAX_RULES = 50;
  public static final int MAX_IN = 50;
  public static final int LABEL_MAX = 120;
  public static final int STRING_VALUE_MAX = 500;
  public static final int COLOR_MAX = 100;

  public static final Pattern ICON = Pattern.compile("^[a-z0-9-]{1,40}$");

  static final Set<String> RULE_KEYS = Set.of("op", "value", "value2", "ignoreCase", "label", "style");
  static final Set<String> STYLE_KEYS = Set.of("tone", "color", "background", "icon", "badge", "bold");

  private static final Pattern HEX = Pattern.compile("^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$");
  private static final String NUM = "[+-]?(?:[0-9]{1,6}(?:\\.[0-9]{1,6})?|\\.[0-9]{1,6})(?:%|deg)?";
  private static final Pattern FUNCTION =
      Pattern.compile(
          "^(?i:rgba?|hsla?)\\(\\s*" + NUM + "(?:(?:\\s*[,/]\\s*|\\s+)" + NUM + "){2,3}\\s*\\)$");
  private static final Pattern VAR = Pattern.compile("^var\\(\\s*(--[a-z0-9-]+)\\s*\\)$");

  private StateValidator() {}

  public static boolean isBaseType(String s) {
    return s != null && BASE_TYPES.contains(s);
  }

  /** The operators allowed for a base type, {@code default} excluded. */
  public static Set<String> ops(String baseType) {
    return switch (baseType) {
      case NUMBER -> NUMBER_OPS;
      case STRING -> STRING_OPS;
      case BOOLEAN -> BOOLEAN_OPS;
      default -> Set.of();
    };
  }

  /**
   * Problems of the {@code rules} array. {@code baseType} is the base type the rules will be stored with; when it is
   * null or unknown (reported elsewhere) the type dependent checks are skipped.
   */
  public static List<ApiException.Detail> validateRules(JsonNode rules, String baseType, String path) {
    Problems p = new Problems(path);
    if (Json.isAbsent(rules)) {
      p.add(path, "is required");
      return p.details();
    }
    if (!rules.isArray()) {
      p.add(path, "must be an array");
      return p.details();
    }
    if (rules.isEmpty()) {
      p.add(path, "must have at least one rule");
    }
    if (rules.size() > MAX_RULES) {
      p.add(path, "at most " + MAX_RULES + " rules");
    }
    String type = isBaseType(baseType) ? baseType : null;
    for (int i = 0; i < rules.size(); i++) {
      String rp = Problems.index(path, i);
      JsonNode rule = rules.get(i);
      if (!rule.isObject()) {
        p.add(rp, "must be an object");
        continue;
      }
      checkRule((ObjectNode) rule, type, i == rules.size() - 1, rp, p);
    }
    return p.details();
  }

  private static void checkRule(ObjectNode rule, String type, boolean last, String rp, Problems p) {
    Json.rejectUnknown(rule, RULE_KEYS, rp, p);
    JsonNode opNode = rule.get("op");
    String op = null;
    String opPath = Problems.child(rp, "op");
    if (Json.isAbsent(opNode)) {
      p.add(opPath, "is required");
    } else if (!opNode.isTextual()) {
      p.add(opPath, "must be a string");
    } else {
      op = opNode.textValue();
      if (DEFAULT_OP.equals(op)) {
        if (!last) {
          p.add(opPath, "default is only allowed once, as the last rule");
        }
      } else if (type != null && !ops(type).contains(op)) {
        p.add(opPath, "must be one of " + String.join(", ", sorted(ops(type))) + " or default for base type " + type);
        op = null;
      } else if (type == null && !NUMBER_OPS.contains(op) && !STRING_OPS.contains(op)) {
        p.add(opPath, "unknown operator " + op);
        op = null;
      }
    }

    JsonNode value = rule.get("value");
    JsonNode value2 = rule.get("value2");
    JsonNode ignoreCase = rule.get("ignoreCase");
    String vp = Problems.child(rp, "value");
    String v2p = Problems.child(rp, "value2");
    String icp = Problems.child(rp, "ignoreCase");
    if (DEFAULT_OP.equals(op)) {
      if (!Json.isAbsent(value)) {
        p.add(vp, "not allowed for op default");
      }
      if (!Json.isAbsent(value2)) {
        p.add(v2p, "not allowed for op default");
      }
      if (!Json.isAbsent(ignoreCase)) {
        p.add(icp, "not allowed for op default");
      }
    } else if (op != null) {
      checkValue(op, type, value, vp, p);
      if ("between".equals(op)) {
        if (Json.isAbsent(value2)) {
          p.add(v2p, "is required for op between");
        } else if (!isNumber(value2)) {
          p.add(v2p, "must be a number");
        } else if (isNumber(value) && value2.decimalValue().compareTo(value.decimalValue()) <= 0) {
          p.add(v2p, "must be greater than value");
        }
      } else if (!Json.isAbsent(value2)) {
        p.add(v2p, "only allowed for op between");
      }
      if (!Json.isAbsent(ignoreCase)) {
        if (!ignoreCase.isBoolean()) {
          p.add(icp, "must be a boolean");
        } else if (type != null && !STRING.equals(type)) {
          p.add(icp, "only allowed for base type STRING");
        }
      }
    }

    JsonNode label = rule.get("label");
    String lp = Problems.child(rp, "label");
    if (!Json.isAbsent(label)) {
      if (!label.isTextual()) {
        p.add(lp, "must be a string");
      } else if (length(label.textValue()) > LABEL_MAX) {
        p.add(lp, "at most " + LABEL_MAX + " characters");
      }
    }
    checkStyle(rule.get("style"), Problems.child(rp, "style"), p);
  }

  private static void checkValue(String op, String type, JsonNode value, String vp, Problems p) {
    if (Json.isAbsent(value)) {
      p.add(vp, "is required for op " + op);
      return;
    }
    if (type == null) {
      return;
    }
    switch (type) {
      case NUMBER -> {
        if (!isNumber(value)) {
          p.add(vp, "must be a number");
        }
      }
      case BOOLEAN -> {
        if (!value.isBoolean()) {
          p.add(vp, "must be a boolean");
        }
      }
      default -> {
        if ("in".equals(op)) {
          checkIn(value, vp, p);
        } else if (!value.isTextual()) {
          p.add(vp, "must be a string");
        } else if (length(value.textValue()) > STRING_VALUE_MAX) {
          p.add(vp, "at most " + STRING_VALUE_MAX + " characters");
        }
      }
    }
  }

  private static void checkIn(JsonNode value, String vp, Problems p) {
    if (!value.isArray()) {
      p.add(vp, "must be an array of strings for op in");
      return;
    }
    if (value.isEmpty() || value.size() > MAX_IN) {
      p.add(vp, "must have 1 to " + MAX_IN + " strings");
    }
    for (int j = 0; j < value.size(); j++) {
      JsonNode s = value.get(j);
      String ip = Problems.index(vp, j);
      if (!s.isTextual()) {
        p.add(ip, "must be a string");
      } else if (length(s.textValue()) > STRING_VALUE_MAX) {
        p.add(ip, "at most " + STRING_VALUE_MAX + " characters");
      }
    }
  }

  private static void checkStyle(JsonNode style, String sp, Problems p) {
    if (Json.isAbsent(style)) {
      return;
    }
    if (!style.isObject()) {
      p.add(sp, "must be an object");
      return;
    }
    Json.rejectUnknown((ObjectNode) style, STYLE_KEYS, sp, p);
    for (Map.Entry<String, JsonNode> e : style.properties()) {
      String mp = Problems.child(sp, e.getKey());
      JsonNode v = e.getValue();
      if (Json.isAbsent(v) || !STYLE_KEYS.contains(e.getKey())) {
        continue;
      }
      switch (e.getKey()) {
        case "tone" -> {
          if (!v.isTextual() || !TONES.contains(v.textValue())) {
            p.add(mp, "must be one of critical, good, info, neutral, warning");
          }
        }
        case "color", "background" -> {
          if (!v.isTextual()) {
            p.add(mp, "must be a string");
          } else {
            String problem = colorProblem(v.textValue());
            if (problem != null) {
              p.add(mp, problem);
            }
          }
        }
        case "icon" -> {
          if (!v.isTextual() || !ICON.matcher(v.textValue()).matches()) {
            p.add(mp, "must match " + ICON.pattern());
          }
        }
        default -> {
          if (!v.isBoolean()) {
            p.add(mp, "must be a boolean");
          }
        }
      }
    }
  }

  /** The problem of a CSS colour of a style, or null when it is one of the allowed forms. */
  public static String colorProblem(String s) {
    if (s.length() > COLOR_MAX) {
      return "at most " + COLOR_MAX + " characters";
    }
    if (HEX.matcher(s).matches() || FUNCTION.matcher(s).matches()) {
      return null;
    }
    Matcher m = VAR.matcher(s);
    if (m.matches() && ThemeValidator.isTokenName(m.group(1))) {
      return null;
    }
    return "must be #rgb, #rrggbb, #rrggbbaa, rgb(), rgba(), hsl(), hsla() with numbers, or var(--vs-...) / var(--or-...)";
  }

  private static boolean isNumber(JsonNode v) {
    if (v == null || !v.isNumber()) {
      return false;
    }
    if (v.isFloatingPointNumber() && !v.isBigDecimal()) {
      double d = v.doubleValue();
      return !Double.isNaN(d) && !Double.isInfinite(d);
    }
    return true;
  }

  static List<String> sorted(Set<String> s) {
    return s.stream().sorted().toList();
  }

  private static int length(String s) {
    return s.codePointCount(0, s.length());
  }
}
