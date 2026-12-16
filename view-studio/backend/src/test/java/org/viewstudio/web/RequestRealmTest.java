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

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.viewstudio.api.ApiException;
import org.viewstudio.testing.TestCase;

/** The pure part of the realm rule ({@link RequestRealm#resolve}) and the URLs of a request. */
public class RequestRealmTest extends TestCase {

  public void testAbsentIsThePathRealm() {
    AtomicInteger asked = new AtomicInteger();
    for (List<String> values : new ArrayList<List<String>>(java.util.Arrays.asList(null, List.of()))) {
      RequestRealm r = RequestRealm.resolve("plant-1", values, () -> asked.incrementAndGet() > 0);
      assertEquals("plant-1", r.realm(), "path realm for " + values);
      assertFalse(r.crossRealm(), "not cross realm");
      assertEquals(null, r.targetRealm(), "no target");
    }
    assertEquals(0, asked.get(), "the super user check is not needed without a target realm");
  }

  public void testSameRealmIsANoOpForEverybody() {
    RequestRealm r = RequestRealm.resolve("plant-1", List.of("plant-1"), () -> false);
    assertEquals(RequestRealm.of("plant-1"), r, "no-op");
  }

  public void testSuperUserGetsTheTargetRealm() {
    RequestRealm r = RequestRealm.resolve("master", List.of("plant-2"), () -> true);
    assertEquals("plant-2", r.realm(), "effective realm");
    assertEquals("master", r.pathRealm(), "path realm");
    assertEquals("plant-2", r.targetRealm(), "target realm");
    assertTrue(r.crossRealm(), "cross realm");
  }

  public void testOthersAreRefusedWith403() {
    ApiException e =
        assertApiError(403, () -> RequestRealm.resolve("plant-1", List.of("master"), () -> false), "not a super user");
    assertEquals(ApiException.FORBIDDEN, e.getCode(), "FORBIDDEN");
    assertEquals(RequestRealm.NOT_SUPER_USER, e.getMessage(), "message names no realm");
  }

  public void testMalformedIs400() {
    for (List<String> values :
        List.of(List.of(""), List.of(" "), List.of("a/b"), List.of("a?b"), List.of("ä"), List.of("x".repeat(256)),
            List.of("a", "a"))) {
      ApiException e = assertApiError(400, () -> RequestRealm.resolve("master", values, () -> true), "400 for " + values);
      assertProblem(e.getDetails(), RequestRealm.PARAMETER, "");
    }
    // The pattern is checked before the super user: an ordinary user learns nothing either way.
    assertApiError(400, () -> RequestRealm.resolve("plant-1", List.of("a b"), () -> false), "400 before 403");
  }

  public void testUrls() {
    assertEquals("/api/master/view-studio/info", RequestRealm.of("master").url("/info"), "own realm");
    RequestRealm cross = new RequestRealm("master", "plant.2_a-b");
    assertEquals("/api/master/view-studio/info?targetRealm=plant.2_a-b", cross.url("/info"), "target realm");
    assertEquals(
        "/api/master/view-studio/views?q=x&targetRealm=plant.2_a-b", cross.url("/views?q=x"), "after an existing query");
  }
}
