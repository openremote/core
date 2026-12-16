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

import java.util.UUID;
import org.viewstudio.api.ApiException;
import org.viewstudio.testing.TestCase;

public class IdsTest extends TestCase {

  public void testCanonicalUuidsOnly() {
    String id = "0f8fad5b-d9cb-469f-a165-70867728950e";
    assertEquals(UUID.fromString(id), Ids.parse(id).orElseThrow(), "lower case");
    assertEquals(UUID.fromString(id), Ids.parse(id.toUpperCase()).orElseThrow(), "upper case");
    for (String bad :
        new String[] {
          null, "", "not-a-uuid", "1234", "1-1-1-1-1", "zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz",
          "{" + id + "}", id + " ", id.replace("-", ""), id + "0"
        }) {
      assertTrue(Ids.parse(bad).isEmpty(), "rejected: " + bad);
    }
  }

  public void testRequireIs404() {
    ApiException e = assertApiError(404, () -> Ids.require("nope", "Widget not found"), "malformed id");
    assertEquals("NOT_FOUND", e.getCode(), "code");
  }
}
