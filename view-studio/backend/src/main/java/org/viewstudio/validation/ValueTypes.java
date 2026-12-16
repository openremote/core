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
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * The seven base types ({@code baseType}) of widget properties, view parameters and data bindings
 * (docs/widgets.md), the default value check and the base type conversion matrix.
 */
public enum ValueTypes {
  STRING,
  NUMBER,
  BOOLEAN,
  DATETIME,
  DATATABLE,
  JSON,
  ANY;

  /**
   * One cell of the conversion matrix of docs/widgets.md. Every distinct cell text of the document has
   * its own constant, so the runtime and the builder can tell how a value is converted.
   */
  public enum Conversion {
    /** "yes": the value is passed on as it is. */
    YES,
    /** "parse": STRING to NUMBER or BOOLEAN by parsing the text. */
    PARSE,
    /** "parse ISO": STRING to DATETIME by parsing an ISO-8601 text. */
    PARSE_ISO,
    /** "!= 0": NUMBER to BOOLEAN. */
    NON_ZERO,
    /** "epoch ms": NUMBER to DATETIME and DATETIME to NUMBER through epoch milliseconds. */
    EPOCH_MILLIS,
    /** "0/1": BOOLEAN to NUMBER. */
    ZERO_ONE,
    /** "ISO": DATETIME to STRING as ISO-8601 text. */
    ISO,
    /** "stringify": JSON to STRING as JSON text. */
    STRINGIFY,
    /** "if shape matches": JSON to DATATABLE; allowed, but the value must have a DATATABLE shape at run time. */
    IF_SHAPE_MATCHES,
    /** "no": an invalid binding. */
    NO;

    /** True unless the binding is invalid ({@link #NO}). */
    public boolean isAllowed() {
      return this != NO;
    }

    /** True only for {@link #IF_SHAPE_MATCHES}, the one cell that the document marks as conditional. */
    public boolean isConditional() {
      return this == IF_SHAPE_MATCHES;
    }
  }

  private static final Set<String> DATATABLE_KEYS = Set.of("columns", "rows");
  private static final Set<String> COLUMN_KEYS = Set.of("name", "baseType");

  // Rows are "from", columns are "to", in the order of the enum (STRING .. ANY), exactly as in the document.
  private static final Conversion Y = Conversion.YES;
  private static final Conversion N = Conversion.NO;
  private static final List<List<Conversion>> MATRIX =
      List.of(
          /* STRING   */ List.of(Y, Conversion.PARSE, Conversion.PARSE, Conversion.PARSE_ISO, N, Y, Y),
          /* NUMBER   */ List.of(Y, Y, Conversion.NON_ZERO, Conversion.EPOCH_MILLIS, N, Y, Y),
          /* BOOLEAN  */ List.of(Y, Conversion.ZERO_ONE, Y, N, N, Y, Y),
          /* DATETIME */ List.of(Conversion.ISO, Conversion.EPOCH_MILLIS, N, Y, N, Y, Y),
          /* DATATABLE*/ List.of(N, N, N, N, Y, Y, Y),
          /* JSON     */ List.of(Conversion.STRINGIFY, N, N, N, Conversion.IF_SHAPE_MATCHES, Y, Y),
          /* ANY      */ List.of(Y, Y, Y, Y, Y, Y, Y));

  private static final Map<String, ValueTypes> BY_NAME =
      Map.of(
          "STRING", STRING,
          "NUMBER", NUMBER,
          "BOOLEAN", BOOLEAN,
          "DATETIME", DATETIME,
          "DATATABLE", DATATABLE,
          "JSON", JSON,
          "ANY", ANY);

  /** The type with exactly this name (case sensitive), or empty. */
  public static Optional<ValueTypes> parse(String name) {
    return name == null ? Optional.empty() : Optional.ofNullable(BY_NAME.get(name));
  }

  /** The conversion used for a binding from a value of type {@code from} to a property of type {@code to}. */
  public static Conversion convertible(ValueTypes from, ValueTypes to) {
    return MATRIX.get(from.ordinal()).get(to.ordinal());
  }

  /**
   * True if {@code value} is acceptable as a default value of this type. JSON {@code null} (and a missing value) is
   * always acceptable.
   *
   * <ul>
   *   <li>STRING: a JSON string.
   *   <li>NUMBER: a JSON number.
   *   <li>BOOLEAN: {@code true} or {@code false}.
   *   <li>DATETIME: an ISO-8601 date-time string with offset or {@code Z} (for example
   *       {@code 2026-12-15T10:00:00Z}), or an integer of epoch milliseconds in the long range.
   *   <li>DATATABLE: an array of row objects ({@code [{...}, {...}]}, the documented {@code defaultValue: []}), or the
   *       object form with exactly the members {@code columns} and {@code rows}, both arrays; every column is an
   *       object with a string {@code name} and an optional {@code baseType} that is one of the seven base type
   *       names; every row is an object.
   *   <li>JSON, ANY: anything.
   * </ul>
   */
  public boolean matches(JsonNode value) {
    if (value == null || value.isNull() || value.isMissingNode()) {
      return true;
    }
    return switch (this) {
      case STRING -> value.isTextual();
      case NUMBER -> value.isNumber();
      case BOOLEAN -> value.isBoolean();
      case DATETIME -> isDateTime(value);
      case DATATABLE -> isDataTable(value);
      case JSON, ANY -> true;
    };
  }

  private static boolean isDateTime(JsonNode value) {
    if (value.isIntegralNumber()) {
      return value.canConvertToLong();
    }
    if (value.isTextual()) {
      try {
        OffsetDateTime.parse(value.textValue(), DateTimeFormatter.ISO_OFFSET_DATE_TIME);
        return true;
      } catch (DateTimeParseException e) {
        return false;
      }
    }
    return false;
  }

  private static boolean isDataTable(JsonNode value) {
    if (value.isArray()) {
      return allObjects(value);
    }
    if (!value.isObject()) {
      return false;
    }
    for (Map.Entry<String, JsonNode> e : value.properties()) {
      if (!DATATABLE_KEYS.contains(e.getKey())) {
        return false;
      }
    }
    JsonNode columns = value.get("columns");
    JsonNode rows = value.get("rows");
    if (columns == null || !columns.isArray() || rows == null || !rows.isArray()) {
      return false;
    }
    for (JsonNode column : columns) {
      if (!column.isObject()) {
        return false;
      }
      for (Map.Entry<String, JsonNode> e : column.properties()) {
        if (!COLUMN_KEYS.contains(e.getKey())) {
          return false;
        }
      }
      JsonNode name = column.get("name");
      if (name == null || !name.isTextual()) {
        return false;
      }
      JsonNode baseType = column.get("baseType");
      if (baseType != null && !(baseType.isTextual() && parse(baseType.textValue()).isPresent())) {
        return false;
      }
    }
    return allObjects(rows);
  }

  private static boolean allObjects(JsonNode array) {
    for (JsonNode row : array) {
      if (!row.isObject()) {
        return false;
      }
    }
    return true;
  }
}
