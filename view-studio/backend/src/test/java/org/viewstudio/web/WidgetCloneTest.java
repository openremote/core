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

import com.fasterxml.jackson.databind.node.ObjectNode;
import org.viewstudio.testing.TestCase;

/** The manifest rewrite of {@code POST /widgets/{id}/clone} ({@link WidgetResource#cloneManifest}). */
public class WidgetCloneTest extends TestCase {

  private static final String SOURCE =
      "{\"name\":\"value-display\",\"displayName\":\"Value Display\",\"category\":\"Basic\",\"isContainer\":false,"
          + "\"properties\":{\"value\":{\"baseType\":\"STRING\",\"isBindingTarget\":true}},\"events\":{},"
          + "\"services\":{}}";

  public void testNameAndDisplayNameAreRewritten() {
    ObjectNode source = obj(SOURCE);
    ObjectNode clone = WidgetResource.cloneManifest(source, "value-display-copy", "Value Display (copy)");
    assertEquals("value-display-copy", clone.path("name").textValue(), "manifest.name");
    assertEquals("Value Display (copy)", clone.path("displayName").textValue(), "manifest.displayName");
    ObjectNode rest = clone.deepCopy();
    rest.put("name", "value-display");
    rest.put("displayName", "Value Display");
    assertEquals(obj(SOURCE), rest, "every other member is copied unchanged");
  }

  public void testWithoutDisplayNameTheSourceDisplayNameStays() {
    ObjectNode clone = WidgetResource.cloneManifest(obj(SOURCE), "value-display-copy", null);
    assertEquals("value-display-copy", clone.path("name").textValue(), "manifest.name");
    assertEquals("Value Display", clone.path("displayName").textValue(), "manifest.displayName kept");
  }

  public void testSourceIsNotChanged() {
    ObjectNode source = obj(SOURCE);
    WidgetResource.cloneManifest(source, "value-display-copy", "Copy");
    assertEquals(obj(SOURCE), source, "source manifest unchanged");
  }
}
