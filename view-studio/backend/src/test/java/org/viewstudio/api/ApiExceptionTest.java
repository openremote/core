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

import java.util.ArrayList;
import java.util.List;
import org.viewstudio.testing.TestCase;

public class ApiExceptionTest extends TestCase {

  public void testFactoriesMapToStatusAndCode() {
    record Expect(ApiException e, int status, String code) {}
    List<Expect> cases =
        List.of(
            new Expect(ApiException.validation("m"), 400, "VALIDATION_FAILED"),
            new Expect(ApiException.validation("m", List.of()), 400, "VALIDATION_FAILED"),
            new Expect(ApiException.validation("m", "a.b", "bad"), 400, "VALIDATION_FAILED"),
            new Expect(ApiException.notFound("m"), 404, "NOT_FOUND"),
            new Expect(ApiException.conflict("m"), 409, "CONFLICT"),
            new Expect(ApiException.conflict("m", List.of()), 409, "CONFLICT"),
            new Expect(ApiException.tooLarge("m"), 413, "TOO_LARGE"),
            new Expect(ApiException.forbidden("m"), 403, "FORBIDDEN"),
            new Expect(ApiException.unavailable("m"), 503, "UNAVAILABLE"));
    for (Expect x : cases) {
      assertEquals(x.status(), x.e().getStatus(), "status of " + x.code());
      assertEquals(x.code(), x.e().getCode(), "code");
      assertEquals("m", x.e().getMessage(), "message");
    }
  }

  public void testDetailsAreCopiedAndUnmodifiable() {
    List<ApiException.Detail> source = new ArrayList<>();
    source.add(new ApiException.Detail("x", "y"));
    ApiException e = ApiException.validation("m", source);
    source.add(new ApiException.Detail("later", "added"));
    assertEquals(1, e.getDetails().size(), "later change of the source list is not visible");
    assertThrows(
        UnsupportedOperationException.class,
        () -> e.getDetails().add(new ApiException.Detail("a", "b")),
        "details are unmodifiable");
    assertEquals(List.of(), ApiException.notFound("m").getDetails(), "details never null");
    assertEquals(
        List.of(new ApiException.Detail("a.b", "bad")),
        ApiException.validation("m", "a.b", "bad").getDetails(),
        "single detail factory");
  }

  public void testProblemsCapsDetails() {
    Problems p = new Problems("content");
    for (int i = 0; i < Problems.MAX_DETAILS + 5; i++) {
      p.add("content.x" + i, "bad");
    }
    List<ApiException.Detail> d = p.details();
    assertEquals(Problems.MAX_DETAILS + 1, d.size(), "capped plus one note");
    assertEquals(new ApiException.Detail("content", "5 further problems not listed"), d.get(d.size() - 1), "note");
    assertEquals(Problems.MAX_DETAILS + 5, p.count(), "count includes dropped");
  }

  public void testProblemsPaths() {
    assertEquals("manifest.name", Problems.child("manifest", "name"), "child");
    assertEquals("name", Problems.child("", "name"), "child of root");
    assertEquals("content.root.children[1]", Problems.index("content.root.children", 1), "index");
    String longKey = "k".repeat(500);
    assertEquals(
        "a." + "k".repeat(100) + "...", Problems.child("a", longKey), "long keys are shortened in paths");
  }

  public void testProblemsThrowIfAny() {
    Problems p = new Problems("manifest");
    p.throwIfAny("never");
    assertTrue(p.isEmpty(), "empty collector does not throw");
    p.add("manifest.name", "is required");
    ApiException e = assertApiError(400, () -> p.throwIfAny("Manifest is invalid"), "throws with details");
    assertEquals("Manifest is invalid", e.getMessage(), "message");
    assertEquals(List.of(new ApiException.Detail("manifest.name", "is required")), e.getDetails(), "details");
  }
}
