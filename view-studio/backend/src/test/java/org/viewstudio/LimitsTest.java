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

package org.viewstudio;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.viewstudio.api.Json;
import org.viewstudio.testing.TestCase;

public class LimitsTest extends TestCase {

  /** The "limits" object of the GET /info example of docs/api.md, copied verbatim. */
  private static final String API_MD_LIMITS =
      """
      {"widgetCodeBytes": 1048576, "widgetCssBytes": 262144, "manifestBytes": 65536,
       "viewContentBytes": 2097152, "libraryFileBytes": 10485760, "libraryRealmBytes": 209715200,
       "widgetsPerRealm": 2000, "viewsPerRealm": 5000}
      """;

  public void testLimitsJsonEqualsApiContract() {
    JsonNode expected = json(API_MD_LIMITS);
    JsonNode actual = Limits.toJson();
    // Compared as serialised text: JsonNode equality would distinguish an int node from a long node.
    assertEquals(Json.write(expected), Json.write(actual), "limits object");
    List<String> expectedOrder = new ArrayList<>();
    for (Map.Entry<String, JsonNode> e : expected.properties()) {
      expectedOrder.add(e.getKey());
    }
    List<String> actualOrder = new ArrayList<>();
    for (Map.Entry<String, JsonNode> e : actual.properties()) {
      actualOrder.add(e.getKey());
    }
    assertEquals(expectedOrder, actualOrder, "property order as in docs/api.md");
  }

  public void testLimitsAgreeWithArchitectureText() {
    // docs/architecture.md, "REST API overview": "widget code 1 MiB, CSS 256 KiB, manifest 64 KiB, view content 2 MiB, library
    // file 10 MiB, 200 MiB of libraries per realm, 2000 widgets and 5000 views per realm".
    assertEquals(1024 * 1024, Limits.WIDGET_CODE_BYTES, "1 MiB");
    assertEquals(256 * 1024, Limits.WIDGET_CSS_BYTES, "256 KiB");
    assertEquals(64 * 1024, Limits.MANIFEST_BYTES, "64 KiB");
    assertEquals(2 * 1024 * 1024, Limits.VIEW_CONTENT_BYTES, "2 MiB");
    assertEquals(10 * 1024 * 1024, Limits.LIBRARY_FILE_BYTES, "10 MiB");
    assertEquals(200L * 1024 * 1024, Limits.LIBRARY_REALM_BYTES, "200 MiB");
  }
}
