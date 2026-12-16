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

import java.util.Set;
import org.viewstudio.api.ApiException;
import org.viewstudio.testing.TestCase;

public class RequestFieldsTest extends TestCase {

  public void testCollectsAllProblemsWithMemberPaths() {
    RequestFields f =
        new RequestFields(
            obj("{\"name\": 5, \"revision\": 1.5, \"flag\": \"x\", \"bogus\": 1, \"empty\": null}"),
            Set.of("name", "revision", "flag", "missing", "empty"));
    assertEquals(null, f.string("name", true), "wrong type");
    assertEquals(null, f.integer("revision", true), "fraction");
    assertEquals(null, f.bool("flag"), "not a boolean");
    assertEquals(null, f.string("missing", true), "required");
    assertEquals(null, f.string("empty", false), "null is absent");
    ApiException e = assertApiError(400, f::throwIfAny, "all problems");
    assertProblem(e.getDetails(), "bogus", "unknown property");
    assertProblem(e.getDetails(), "name", "must be a string");
    assertProblem(e.getDetails(), "revision", "must be an integer");
    assertProblem(e.getDetails(), "flag", "must be a boolean");
    assertProblem(e.getDetails(), "missing", "is required");
    assertEquals(5, e.getDetails().size(), "exactly these problems: " + e.getDetails());
  }

  public void testValues() {
    RequestFields f = new RequestFields(obj("{\"s\": \"\", \"i\": 7, \"b\": false, \"n\": {\"x\": 1}}"), Set.of("s", "i", "b", "n"));
    assertEquals("", f.string("s", true), "empty string kept");
    assertEquals(7, f.integer("i", true), "int");
    assertEquals(false, f.bool("b"), "bool");
    assertEquals(1, f.node("n").get("x").intValue(), "node");
    assertFalse(f.hasProblems(), "no problems");
  }

  public void testFieldRules() {
    assertEquals(null, RequestFields.displayNameProblem("Line chart"), "ok");
    assertTrue(RequestFields.displayNameProblem("  ") != null, "blank");
    assertTrue(RequestFields.displayNameProblem("a".repeat(121)) != null, "too long");
    assertEquals(null, RequestFields.displayNameProblem("😀".repeat(120)), "counted in code points");
    assertTrue(RequestFields.categoryProblem("c".repeat(61)) != null, "category too long");
    assertEquals(null, RequestFields.descriptionProblem(""), "empty description allowed");
    assertTrue(RequestFields.descriptionProblem("d".repeat(2001)) != null, "description too long");
  }
}
