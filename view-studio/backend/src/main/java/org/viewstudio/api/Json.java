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

package org.viewstudio.api;

import com.fasterxml.jackson.core.JsonLocation;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.StreamReadFeature;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.json.JsonMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * JSON helpers of the extension. Uses one private {@link ObjectMapper} of its own (never the platform's
 * {@code ValueUtil.JSON}, whose configuration the Manager owns). The mapper is configured once here and never handed
 * out, so nobody can change its configuration; a configured mapper is thread safe.
 *
 * <p>Parsing is strict: duplicate keys and trailing content are rejected. Following docs/api.md, {@code null} and absent
 * are the same in requests.
 *
 * <p>Paths: {@code path} arguments are the path of the containing object ({@code ""} for the request body root);
 * the path of a member is formed with {@link Problems#child(String, String)}.
 */
public final class Json {

  // USE_BIG_DECIMAL_FOR_FLOATS: a number such as 1e400 would otherwise become an infinite double, which serialises to
  // the invalid JSON text "Infinity"; as BigDecimal it round trips exactly (and PostgreSQL jsonb stores it exactly).
  private static final ObjectMapper MAPPER =
      JsonMapper.builder()
          .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
          .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
          .enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS)
          .build();

  /**
   * Largest decimal exponent accepted in a request number by {@link #checkStorable}. PostgreSQL {@code numeric}
   * (used inside {@code jsonb}) rejects very large exponents; this bound keeps far away from its limits.
   */
  public static final int MAX_NUMBER_EXPONENT = 1000;

  private static final String INVALID = "Request is invalid";

  private Json() {}

  /** Parses any JSON value. Blank or malformed input is a 400 {@code VALIDATION_FAILED}. */
  public static JsonNode parse(String text) {
    if (text == null || text.isBlank()) {
      throw ApiException.validation("Request body is required", "", "body is empty");
    }
    try {
      return MAPPER.readTree(text);
    } catch (JsonProcessingException e) {
      JsonLocation loc = e.getLocation();
      String where = loc == null ? "" : " at line " + loc.getLineNr() + ", column " + loc.getColumnNr();
      throw ApiException.validation("Malformed JSON", "", "malformed JSON" + where);
    }
  }

  /**
   * Parses JSON text read from the database (a {@code jsonb} column cast to text). Null gives null. Unlike
   * {@link #parse(String)} a failure is a server fault, not a client error, so it throws
   * {@link IllegalStateException} (answered as 500).
   */
  public static JsonNode parseStored(String text) {
    if (text == null) {
      return null;
    }
    try {
      return MAPPER.readTree(text);
    } catch (JsonProcessingException e) {
      throw new IllegalStateException("Stored JSON cannot be parsed", e);
    }
  }

  /**
   * Adds a problem for every value of the tree that PostgreSQL cannot store: a U+0000 character in a string or an
   * object key ({@code text} and {@code jsonb} reject it) and a number whose decimal exponent is beyond
   * {@link #MAX_NUMBER_EXPONENT}. Walks at most 10000 levels deep (Jackson's default nesting limit is lower).
   */
  public static void checkStorable(JsonNode node, String path, Problems problems) {
    checkStorable(node, path, problems, 0);
  }

  private static void checkStorable(JsonNode node, String path, Problems problems, int depth) {
    if (node == null || depth > 10_000) {
      return;
    }
    if (node.isTextual()) {
      if (node.textValue().indexOf('\u0000') >= 0) {
        problems.add(path, "must not contain the character U+0000");
      }
    } else if (node.isNumber()) {
      if (!isStorableNumber(node)) {
        problems.add(path, "number is out of range");
      }
    } else if (node.isArray()) {
      for (int i = 0; i < node.size(); i++) {
        checkStorable(node.get(i), Problems.index(path, i), problems, depth + 1);
      }
    } else if (node.isObject()) {
      for (Map.Entry<String, JsonNode> e : node.properties()) {
        String child = Problems.child(path, e.getKey().replace('\u0000', '?'));
        if (e.getKey().indexOf('\u0000') >= 0) {
          problems.add(child, "property name must not contain the character U+0000");
        }
        checkStorable(e.getValue(), child, problems, depth + 1);
      }
    }
  }

  private static boolean isStorableNumber(JsonNode node) {
    if (node.isIntegralNumber()) {
      // Integers are limited in length by Jackson's number length constraint (1000 digits).
      return true;
    }
    if (node.isBigDecimal()) {
      BigDecimal d = node.decimalValue();
      if (d.signum() == 0) {
        return true;
      }
      long exponent = (long) d.precision() - d.scale() - 1;
      return Math.abs(exponent) <= MAX_NUMBER_EXPONENT;
    }
    double v = node.doubleValue();
    return !Double.isNaN(v) && !Double.isInfinite(v);
  }

  /** Parses a request body that must be a JSON object. */
  public static ObjectNode parseObject(String text) {
    JsonNode node = parse(text);
    if (!node.isObject()) {
      throw ApiException.validation("Request body must be a JSON object", "", "expected a JSON object");
    }
    return (ObjectNode) node;
  }

  /** True if the member is absent or JSON {@code null} (the two are the same in requests). */
  public static boolean isAbsent(JsonNode node) {
    return node == null || node.isNull() || node.isMissingNode();
  }

  /** Adds one problem per member of {@code node} whose name is not in {@code allowed}. */
  public static void rejectUnknown(ObjectNode node, Set<String> allowed, String path, Problems problems) {
    for (Map.Entry<String, JsonNode> e : node.properties()) {
      if (!allowed.contains(e.getKey())) {
        problems.add(Problems.child(path, e.getKey()), "unknown property");
      }
    }
  }

  /** Throws 400 listing every member of {@code node} whose name is not in {@code allowed}. */
  public static void rejectUnknown(ObjectNode node, Set<String> allowed, String path) {
    Problems problems = new Problems(path);
    rejectUnknown(node, allowed, path, problems);
    problems.throwIfAny("Unknown properties in request");
  }

  public static String requiredString(ObjectNode obj, String name) {
    return requiredString(obj, name, "");
  }

  /** A string member that must be present and non-null. Empty strings are returned as they are. */
  public static String requiredString(ObjectNode obj, String name, String path) {
    JsonNode v = obj.get(name);
    if (isAbsent(v)) {
      throw ApiException.validation(INVALID, Problems.child(path, name), "is required");
    }
    if (!v.isTextual()) {
      throw ApiException.validation(INVALID, Problems.child(path, name), "must be a string");
    }
    return v.textValue();
  }

  public static Optional<String> optionalString(ObjectNode obj, String name) {
    return optionalString(obj, name, "");
  }

  public static Optional<String> optionalString(ObjectNode obj, String name, String path) {
    JsonNode v = obj.get(name);
    if (isAbsent(v)) {
      return Optional.empty();
    }
    if (!v.isTextual()) {
      throw ApiException.validation(INVALID, Problems.child(path, name), "must be a string");
    }
    return Optional.of(v.textValue());
  }

  public static int requiredInt(ObjectNode obj, String name) {
    return requiredInt(obj, name, "");
  }

  /** An integer member that must be present. {@code 1.0} and values outside the int range are rejected. */
  public static int requiredInt(ObjectNode obj, String name, String path) {
    JsonNode v = obj.get(name);
    if (isAbsent(v)) {
      throw ApiException.validation(INVALID, Problems.child(path, name), "is required");
    }
    return toInt(v, Problems.child(path, name));
  }

  public static Optional<Integer> optionalInt(ObjectNode obj, String name) {
    return optionalInt(obj, name, "");
  }

  public static Optional<Integer> optionalInt(ObjectNode obj, String name, String path) {
    JsonNode v = obj.get(name);
    if (isAbsent(v)) {
      return Optional.empty();
    }
    return Optional.of(toInt(v, Problems.child(path, name)));
  }

  public static Optional<Boolean> optionalBoolean(ObjectNode obj, String name) {
    return optionalBoolean(obj, name, "");
  }

  public static Optional<Boolean> optionalBoolean(ObjectNode obj, String name, String path) {
    JsonNode v = obj.get(name);
    if (isAbsent(v)) {
      return Optional.empty();
    }
    if (!v.isBoolean()) {
      throw ApiException.validation(INVALID, Problems.child(path, name), "must be a boolean");
    }
    return Optional.of(v.booleanValue());
  }

  public static Optional<ObjectNode> optionalObject(ObjectNode obj, String name) {
    return optionalObject(obj, name, "");
  }

  public static Optional<ObjectNode> optionalObject(ObjectNode obj, String name, String path) {
    JsonNode v = obj.get(name);
    if (isAbsent(v)) {
      return Optional.empty();
    }
    if (!v.isObject()) {
      throw ApiException.validation(INVALID, Problems.child(path, name), "must be an object");
    }
    return Optional.of((ObjectNode) v);
  }

  private static int toInt(JsonNode v, String fullPath) {
    if (!v.isIntegralNumber() || !v.canConvertToInt()) {
      throw ApiException.validation(INVALID, fullPath, "must be an integer");
    }
    return v.intValue();
  }

  /** The error body of docs/api.md: {@code error}, {@code message} and {@code details} (always present), in this order. */
  public static ObjectNode errorBody(ApiException e) {
    ObjectNode body = MAPPER.createObjectNode();
    body.put("error", e.getCode());
    body.put("message", e.getMessage());
    ArrayNode details = body.putArray("details");
    for (ApiException.Detail d : e.getDetails()) {
      ObjectNode item = details.addObject();
      item.put("path", d.path());
      item.put("message", d.message());
    }
    return body;
  }

  /** {@link #errorBody(ApiException)} serialised to compact JSON text. */
  public static String errorBodyString(ApiException e) {
    return write(errorBody(e));
  }

  public static ObjectNode newObject() {
    return MAPPER.createObjectNode();
  }

  public static ArrayNode newArray() {
    return MAPPER.createArrayNode();
  }

  /** Compact JSON text of a node. */
  public static String write(JsonNode node) {
    try {
      return MAPPER.writeValueAsString(node);
    } catch (JsonProcessingException e) {
      // A tree built from JsonNode values always serialises; this is a programming error.
      throw new IllegalStateException("Cannot serialise JSON tree", e);
    }
  }

  /** Size in bytes of the compact UTF-8 serialisation of a node (used for the size limits). */
  public static int serializedSize(JsonNode node) {
    return write(node).getBytes(StandardCharsets.UTF_8).length;
  }

  /** Compact JSON text of a node as UTF-8 bytes (response bodies). */
  public static byte[] writeBytes(JsonNode node) {
    return write(node).getBytes(StandardCharsets.UTF_8);
  }
}
