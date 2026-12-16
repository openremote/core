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

import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.viewstudio.testing.TestCase;

public class JsonTest extends TestCase {

  public void testParseObjectAcceptsObject() {
    ObjectNode o = Json.parseObject("{\"a\": 1, \"b\": {\"c\": [true]}}");
    assertEquals(1, o.get("a").intValue(), "member a");
    assertTrue(o.get("b").get("c").get(0).booleanValue(), "nested");
  }

  public void testParseRejectsMalformedAndNonObjects() {
    ApiException e = assertApiError(400, () -> Json.parseObject("{\"a\": }"), "malformed");
    assertEquals("VALIDATION_FAILED", e.getCode(), "code");
    assertTrue(e.getDetails().get(0).message().contains("line 1"), "location given: " + e.getDetails());
    assertApiError(400, () -> Json.parseObject("[1, 2]"), "array is not an object");
    assertApiError(400, () -> Json.parseObject("\"text\""), "string is not an object");
    assertApiError(400, () -> Json.parseObject("null"), "null is not an object");
    assertApiError(400, () -> Json.parseObject(""), "empty body");
    assertApiError(400, () -> Json.parseObject("   "), "blank body");
    assertApiError(400, () -> Json.parseObject(null), "missing body");
  }

  public void testParseIsStrict() {
    assertApiError(400, () -> Json.parseObject("{\"a\": 1, \"a\": 2}"), "duplicate keys rejected");
    assertApiError(400, () -> Json.parseObject("{\"a\": 1} {\"b\": 2}"), "trailing content rejected");
    assertApiError(400, () -> Json.parseObject("{'a': 1}"), "single quotes rejected");
    assertApiError(400, () -> Json.parseObject("{\"a\": 1,}"), "trailing comma rejected");
    assertApiError(400, () -> Json.parseObject("{\"a\": NaN}"), "NaN rejected");
    String deep = "{\"a\":".repeat(1500) + "1" + "}".repeat(1500);
    assertApiError(400, () -> Json.parseObject(deep), "nesting beyond Jackson's depth limit is a 400");
  }

  public void testRejectUnknownListsEveryUnknownMember() {
    ObjectNode o = obj("{\"name\": \"x\", \"foo\": 1, \"bar\": 2}");
    ApiException e =
        assertApiError(400, () -> Json.rejectUnknown(o, Set.of("name"), ""), "unknown members rejected");
    assertProblem(e.getDetails(), "foo", "unknown property");
    assertProblem(e.getDetails(), "bar", "unknown property");
    assertEquals(2, e.getDetails().size(), "only the unknown ones");
    Json.rejectUnknown(o, Set.of("name", "foo", "bar"), "");
    ApiException nested =
        assertApiError(400, () -> Json.rejectUnknown(o, Set.of("name", "foo"), "manifest"), "nested path");
    assertProblem(nested.getDetails(), "manifest.bar", "unknown property");
  }

  public void testRequiredString() {
    ObjectNode o = obj("{\"name\": \"line-chart\", \"n\": null, \"num\": 5, \"empty\": \"\"}");
    assertEquals("line-chart", Json.requiredString(o, "name"), "present");
    assertEquals("", Json.requiredString(o, "empty"), "empty string is present");
    ApiException missing = assertApiError(400, () -> Json.requiredString(o, "absent"), "absent");
    assertProblem(missing.getDetails(), "absent", "is required");
    ApiException nul = assertApiError(400, () -> Json.requiredString(o, "n"), "null equals absent");
    assertProblem(nul.getDetails(), "n", "is required");
    ApiException wrong = assertApiError(400, () -> Json.requiredString(o, "num", "manifest"), "number");
    assertProblem(wrong.getDetails(), "manifest.num", "must be a string");
  }

  public void testOptionalString() {
    ObjectNode o = obj("{\"a\": \"x\", \"n\": null, \"b\": true}");
    assertEquals(Optional.of("x"), Json.optionalString(o, "a"), "present");
    assertEquals(Optional.empty(), Json.optionalString(o, "n"), "null is absent");
    assertEquals(Optional.empty(), Json.optionalString(o, "missing"), "absent");
    assertApiError(400, () -> Json.optionalString(o, "b"), "boolean is not a string");
  }

  public void testRequiredInt() {
    ObjectNode o =
        obj("{\"r\": 5, \"f\": 1.0, \"big\": 2147483648, \"s\": \"1\", \"neg\": -3, \"n\": null}");
    assertEquals(5, Json.requiredInt(o, "r"), "integer");
    assertEquals(-3, Json.requiredInt(o, "neg"), "negative integer");
    assertApiError(400, () -> Json.requiredInt(o, "f"), "1.0 is not an integer");
    assertApiError(400, () -> Json.requiredInt(o, "big"), "outside int range");
    assertApiError(400, () -> Json.requiredInt(o, "s"), "string");
    ApiException e = assertApiError(400, () -> Json.requiredInt(o, "n", "body"), "null");
    assertProblem(e.getDetails(), "body.n", "is required");
    assertEquals(Optional.empty(), Json.optionalInt(o, "missing"), "optional absent");
    assertEquals(Optional.of(5), Json.optionalInt(o, "r"), "optional present");
  }

  public void testOptionalBooleanAndObject() {
    ObjectNode o = obj("{\"t\": true, \"s\": \"true\", \"obj\": {\"x\": 1}, \"arr\": [], \"n\": null}");
    assertEquals(Optional.of(true), Json.optionalBoolean(o, "t"), "boolean");
    assertEquals(Optional.empty(), Json.optionalBoolean(o, "n"), "null");
    assertApiError(400, () -> Json.optionalBoolean(o, "s"), "string 'true' is not a boolean");
    assertEquals(1, Json.optionalObject(o, "obj").orElseThrow().get("x").intValue(), "object");
    assertEquals(Optional.empty(), Json.optionalObject(o, "missing"), "absent object");
    ApiException e = assertApiError(400, () -> Json.optionalObject(o, "arr", "content"), "array");
    assertProblem(e.getDetails(), "content.arr", "must be an object");
  }

  public void testErrorBodyMatchesApiContract() {
    // The example of docs/api.md, "Errors".
    ApiException e =
        ApiException.validation(
            "Manifest is invalid",
            List.of(new ApiException.Detail("manifest.properties.title.type", "unknown type TEXT")));
    assertEquals(
        "{\"error\":\"VALIDATION_FAILED\",\"message\":\"Manifest is invalid\",\"details\":"
            + "[{\"path\":\"manifest.properties.title.type\",\"message\":\"unknown type TEXT\"}]}",
        Json.errorBodyString(e),
        "error body");
    assertEquals(
        "{\"error\":\"NOT_FOUND\",\"message\":\"Widget not found\",\"details\":[]}",
        Json.errorBodyString(ApiException.notFound("Widget not found")),
        "details always present");
  }

  public void testSerializedSize() {
    assertEquals(2, Json.serializedSize(Json.newObject()), "{}");
    assertEquals(
        "{\"a\":\"ä\"}".getBytes(java.nio.charset.StandardCharsets.UTF_8).length,
        Json.serializedSize(json("{\"a\": \"ä\"}")),
        "UTF-8 bytes of compact form");
  }
}
