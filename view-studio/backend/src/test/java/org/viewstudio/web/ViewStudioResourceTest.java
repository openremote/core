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

import jakarta.ws.rs.core.Response;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import java.util.List;
import java.util.logging.Level;
import java.util.logging.Logger;
import org.viewstudio.api.ApiException;
import org.viewstudio.db.DbException;
import org.viewstudio.testing.TestCase;

/** The error conversion of the resource wrapper (everything except the platform calls, which need a container). */
public class ViewStudioResourceTest extends TestCase {

  private static String body(Response r) {
    return new String((byte[]) r.getEntity(), StandardCharsets.UTF_8);
  }

  public void testApiExceptionBecomesErrorBody() {
    Response r =
        ViewStudioResource.failure(
            "op", "master", ApiException.validation("Bad", List.of(new ApiException.Detail("name", "x"))));
    assertEquals(400, r.getStatus(), "status");
    assertEquals("application/json", r.getMediaType().toString(), "content type");
    assertEquals(
        "{\"error\":\"VALIDATION_FAILED\",\"message\":\"Bad\",\"details\":[{\"path\":\"name\",\"message\":\"x\"}]}",
        body(r),
        "error body");
  }

  public void testWrappedApiExceptionIsFound() {
    Response r = ViewStudioResource.failure("op", "r", new RuntimeException(ApiException.notFound("gone")));
    assertEquals(404, r.getStatus(), "cause chain searched");
  }

  public void testUnavailableIs503() {
    Response r = ViewStudioResource.failure("op", "r", ApiException.unavailable("View Studio is starting"));
    assertEquals(503, r.getStatus(), "503");
    assertTrue(body(r).contains("\"UNAVAILABLE\""), "code UNAVAILABLE");
  }

  public void testDatabaseConflicts() {
    Response unique =
        ViewStudioResource.failure("op", "r", new DbException("x", new SQLException("dup key value", "23505")));
    assertEquals(409, unique.getStatus(), "unique violation");
    Response deadlock =
        ViewStudioResource.failure("op", "r", new DbException("x", new SQLException("deadlock", "40P01")));
    assertEquals(409, deadlock.getStatus(), "deadlock");
    assertFalse(body(deadlock).contains("deadlock"), "no database text");
  }

  public void testOtherFailuresAreGeneric500() {
    Logger log = Logger.getLogger(ViewStudioResource.class.getName());
    Level previous = log.getLevel();
    log.setLevel(Level.OFF); // the 500 path logs at SEVERE; keep the test output clean
    try {
      Response r =
          ViewStudioResource.failure(
              "op", "r", new DbException("Database error: SELECT secret FROM x", new SQLException("boom", "42P01")));
      assertEquals(500, r.getStatus(), "status");
      assertEquals(ViewStudioResource.INTERNAL_BODY, body(r), "generic body");
      Response npe = ViewStudioResource.failure("op", "r", new NullPointerException("detail"));
      assertEquals("{\"error\":\"INTERNAL\",\"message\":\"Internal error\",\"details\":[]}", body(npe), "no text");
    } finally {
      log.setLevel(previous);
    }
  }
}
