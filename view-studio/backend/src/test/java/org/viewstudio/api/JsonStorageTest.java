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

import com.fasterxml.jackson.databind.JsonNode;
import java.util.List;
import org.viewstudio.testing.TestCase;

/** The storage related additions of {@link Json}: big numbers, U+0000, stored JSON parsing. */
public class JsonStorageTest extends TestCase {

  private static List<ApiException.Detail> storable(String text) {
    Problems p = new Problems("");
    Json.checkStorable(Json.parse(text), "", p);
    return p.details();
  }

  public void testHugeExponentRoundTripsAsValidJson() {
    JsonNode n = Json.parse("{\"a\": 1e400}");
    String written = Json.write(n);
    assertFalse(written.contains("Infinity"), "no Infinity in " + written);
    assertEquals(n, Json.parse(written), "round trip");
  }

  public void testCheckStorableAcceptsOrdinaryValues() {
    assertValid(storable("{\"a\": [1, 2.5, -3e10, 0.0, \"x\", true, null, {\"b\": \"\"}]}"), "ordinary values");
    assertValid(storable("{\"a\": 1e1000, \"b\": 1e-1000}"), "exponent at the bound");
  }

  public void testCheckStorableRejectsNulAndExtremeNumbers() {
    assertProblem(storable("{\"a\": {\"b\": \"x\\u0000y\"}}"), "a.b", "U+0000");
    assertProblem(storable("{\"a\": [\"ok\", \"\\u0000\"]}"), "a[1]", "U+0000");
    assertProblem(storable("{\"k\\u0000\": 1}"), "k?", "property name");
    assertProblem(storable("{\"n\": 1e1001}"), "n", "out of range");
    assertProblem(storable("{\"n\": -1e-1001}"), "n", "out of range");
  }

  public void testParseStored() {
    assertEquals(null, Json.parseStored(null), "null stays null");
    assertEquals(3, Json.parseStored("{\"a\": 3}").get("a").intValue(), "parsed");
    assertThrows(IllegalStateException.class, () -> Json.parseStored("{"), "a broken stored value is a server fault");
  }
}
