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

import com.fasterxml.jackson.databind.node.NullNode;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.viewstudio.testing.TestCase;
import org.viewstudio.validation.ValueTypes.Conversion;

public class ValueTypesTest extends TestCase {

  /** The conversion matrix of docs/widgets.md, copied verbatim (markdown table). */
  private static final String MATRIX_FROM_DOCUMENT =
      """
      | from \\ to | STRING | NUMBER | BOOLEAN | DATETIME | DATATABLE | JSON | ANY |
      |---|---|---|---|---|---|---|---|
      | STRING | yes | parse | parse | parse ISO | no | yes | yes |
      | NUMBER | yes | yes | `!= 0` | epoch ms | no | yes | yes |
      | BOOLEAN | yes | 0/1 | yes | no | no | yes | yes |
      | DATETIME | ISO | epoch ms | no | yes | no | yes | yes |
      | DATATABLE | no | no | no | no | yes | yes | yes |
      | JSON | stringify | no | no | no | if shape matches | yes | yes |
      | ANY | yes | yes | yes | yes | yes | yes | yes |
      """;

  /** Cell text of the document to the constant that models it. */
  private static final Map<String, Conversion> CELL =
      Map.of(
          "yes", Conversion.YES,
          "no", Conversion.NO,
          "parse", Conversion.PARSE,
          "parse ISO", Conversion.PARSE_ISO,
          "`!= 0`", Conversion.NON_ZERO,
          "epoch ms", Conversion.EPOCH_MILLIS,
          "0/1", Conversion.ZERO_ONE,
          "ISO", Conversion.ISO,
          "stringify", Conversion.STRINGIFY,
          "if shape matches", Conversion.IF_SHAPE_MATCHES);

  private static List<String> cells(String row) {
    String[] parts = row.trim().split("\\|");
    // parts[0] is empty (leading '|')
    return List.of(parts).subList(1, parts.length).stream().map(String::trim).toList();
  }

  public void testConversionMatrixCellByCellAgainstDocument() {
    List<String> lines = MATRIX_FROM_DOCUMENT.lines().toList();
    List<String> header = cells(lines.get(0));
    int checked = 0;
    for (String row : lines.subList(2, lines.size())) {
      List<String> c = cells(row);
      ValueTypes from = ValueTypes.parse(c.get(0)).orElseThrow();
      for (int col = 1; col < c.size(); col++) {
        ValueTypes to = ValueTypes.parse(header.get(col)).orElseThrow();
        Conversion expected = CELL.get(c.get(col));
        assertTrue(expected != null, "cell text known: " + c.get(col));
        assertEquals(expected, ValueTypes.convertible(from, to), from + " to " + to);
        checked++;
      }
    }
    assertEquals(49, checked, "all 7 x 7 cells checked");
  }

  public void testOnlyJsonToDataTableIsConditionalAndOnlyNoIsForbidden() {
    for (ValueTypes from : ValueTypes.values()) {
      for (ValueTypes to : ValueTypes.values()) {
        Conversion c = ValueTypes.convertible(from, to);
        boolean jsonToTable = from == ValueTypes.JSON && to == ValueTypes.DATATABLE;
        assertEquals(jsonToTable, c.isConditional(), "conditional " + from + " to " + to);
        assertEquals(c != Conversion.NO, c.isAllowed(), "allowed " + from + " to " + to);
      }
    }
  }

  public void testParseTypeNames() {
    for (ValueTypes t : ValueTypes.values()) {
      assertEquals(Optional.of(t), ValueTypes.parse(t.name()), "parse " + t);
    }
    assertEquals(Optional.empty(), ValueTypes.parse("string"), "case sensitive");
    assertEquals(Optional.empty(), ValueTypes.parse("TEXT"), "unknown");
    assertEquals(
        List.of("STRING", "NUMBER", "BOOLEAN", "DATETIME", "DATATABLE", "JSON", "ANY"),
        List.of(ValueTypes.values()).stream().map(Enum::name).toList(),
        "the seven documented base types");
    assertEquals(Optional.empty(), ValueTypes.parse(null), "null");
  }

  public void testNullAlwaysMatches() {
    for (ValueTypes t : ValueTypes.values()) {
      assertTrue(t.matches(NullNode.getInstance()), t + " accepts JSON null");
      assertTrue(t.matches(null), t + " accepts a missing value");
    }
  }

  public void testScalarTypes() {
    assertTrue(ValueTypes.STRING.matches(json("\"\"")), "empty string");
    assertTrue(ValueTypes.STRING.matches(json("\"x\"")), "string");
    assertFalse(ValueTypes.STRING.matches(json("1")), "number is not STRING");
    assertTrue(ValueTypes.NUMBER.matches(json("1")), "int");
    assertTrue(ValueTypes.NUMBER.matches(json("-1.5e3")), "float");
    assertFalse(ValueTypes.NUMBER.matches(json("\"1\"")), "numeric string is not NUMBER");
    assertTrue(ValueTypes.BOOLEAN.matches(json("false")), "boolean");
    assertFalse(ValueTypes.BOOLEAN.matches(json("\"true\"")), "string is not BOOLEAN");
    assertFalse(ValueTypes.BOOLEAN.matches(json("0")), "0 is not BOOLEAN");
  }

  public void testDateTime() {
    assertTrue(ValueTypes.DATETIME.matches(json("\"2026-12-15T10:00:00Z\"")), "UTC ISO-8601");
    assertTrue(ValueTypes.DATETIME.matches(json("\"2026-12-15T10:00:00.123+02:00\"")), "offset ISO-8601");
    assertTrue(ValueTypes.DATETIME.matches(json("1734000000000")), "epoch millis");
    assertTrue(ValueTypes.DATETIME.matches(json("-1")), "negative epoch millis");
    assertFalse(ValueTypes.DATETIME.matches(json("\"2026-12-15\"")), "date without time (strict)");
    assertFalse(ValueTypes.DATETIME.matches(json("\"2026-12-15T10:00:00\"")), "no offset (strict)");
    assertFalse(ValueTypes.DATETIME.matches(json("\"yesterday\"")), "text");
    assertFalse(ValueTypes.DATETIME.matches(json("1.5")), "fractional number");
    assertFalse(ValueTypes.DATETIME.matches(json("99999999999999999999")), "beyond long");
    assertFalse(ValueTypes.DATETIME.matches(json("true")), "boolean");
  }

  public void testDataTableArrayForm() {
    assertTrue(ValueTypes.DATATABLE.matches(json("[]")), "empty array (the documented defaultValue: [])");
    assertTrue(ValueTypes.DATATABLE.matches(json("[{\"a\": 1}, {\"a\": 2, \"b\": \"x\"}]")), "array of row objects");
    assertFalse(ValueTypes.DATATABLE.matches(json("[1, 2]")), "array of numbers");
    assertFalse(ValueTypes.DATATABLE.matches(json("[{\"a\": 1}, []]")), "array with a non-object row");
    assertFalse(ValueTypes.DATATABLE.matches(json("\"rows\"")), "string");
    assertFalse(ValueTypes.DATATABLE.matches(json("5")), "number");
  }

  public void testDataTableObjectForm() {
    assertTrue(
        ValueTypes.DATATABLE.matches(
            json("{\"columns\": [{\"name\": \"a\", \"baseType\": \"NUMBER\"}], \"rows\": [{\"a\": 1}]}")),
        "object form");
    assertTrue(ValueTypes.DATATABLE.matches(json("{\"columns\": [], \"rows\": []}")), "empty object form");
    assertTrue(ValueTypes.DATATABLE.matches(json("{\"columns\": [{\"name\": \"a\"}], \"rows\": []}")), "baseType optional");
    assertFalse(ValueTypes.DATATABLE.matches(json("{\"columns\": []}")), "rows missing");
    assertFalse(ValueTypes.DATATABLE.matches(json("{\"rows\": []}")), "columns missing");
    assertFalse(ValueTypes.DATATABLE.matches(json("{\"columns\": {}, \"rows\": []}")), "columns not an array");
    assertFalse(ValueTypes.DATATABLE.matches(json("{\"columns\": [], \"rows\": [1]}")), "row not an object");
    assertFalse(
        ValueTypes.DATATABLE.matches(json("{\"columns\": [{\"baseType\": \"STRING\"}], \"rows\": []}")), "no name");
    assertFalse(
        ValueTypes.DATATABLE.matches(json("{\"columns\": [{\"name\": \"a\", \"baseType\": \"TEXT\"}], \"rows\": []}")),
        "unknown column base type");
    assertFalse(
        ValueTypes.DATATABLE.matches(json("{\"columns\": [{\"name\": \"a\", \"type\": \"STRING\"}], \"rows\": []}")),
        "column key type is not baseType");
    assertFalse(ValueTypes.DATATABLE.matches(json("{\"columns\": [], \"rows\": [], \"x\": 1}")), "extra member");
    assertFalse(ValueTypes.DATATABLE.matches(json("{}")), "empty object");
  }

  public void testJsonAndAnyAcceptEverything() {
    for (String v : List.of("{}", "[]", "\"s\"", "1", "true", "{\"a\": [1, {\"b\": null}]}")) {
      assertTrue(ValueTypes.JSON.matches(json(v)), "JSON accepts " + v);
      assertTrue(ValueTypes.ANY.matches(json(v)), "ANY accepts " + v);
    }
  }
}
