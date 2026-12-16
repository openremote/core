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

import java.util.List;
import java.util.Set;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.testing.TestCase;

/** The request rules of {@link MenuResource} and the layout type rule of {@link ViewResource} (docs/navigation.md, "Layouts and the view slot"). */
public class MenuResourceRulesTest extends TestCase {

  private static List<ApiException.Detail> scalars(String label, String icon) {
    RequestFields f = new RequestFields(Json.newObject(), Set.of());
    MenuResource.checkScalars(f, label, icon);
    try {
      f.throwIfAny();
      return List.of();
    } catch (ApiException e) {
      return e.getDetails();
    }
  }

  public void testLabelAndIcon() {
    assertValid(scalars(null, null), "absent");
    assertValid(scalars("", ""), "empty clears");
    assertValid(scalars("Main menu", "menu"), "valid");
    assertProblem(scalars("  ", null), "label", "blank");
    assertProblem(scalars("x".repeat(121), null), "label", "at most 120");
    assertProblem(scalars(null, "Menu Icon"), "icon", "must match");
  }

  public void testRequestKeys() {
    assertEquals(Set.of("name", "label", "icon", "allowedRoles", "items"), MenuResource.CREATE_KEYS, "create");
    assertEquals(Set.of("revision", "label", "icon", "allowedRoles", "items"), MenuResource.UPDATE_KEYS, "update");
    assertEquals(Set.of("roles", "superUser"), MenuResource.PREVIEW_KEYS, "preview");
    assertEquals("private, no-cache", MenuResource.CACHE_CONTROL, "effective depends on the user");
  }

  public void testLayoutsAndDialogsHaveNoLayout() {
    assertTrue(ViewResource.layoutTypeProblem(ViewResource.LAYOUT) != null, "LAYOUT");
    assertTrue(ViewResource.layoutTypeProblem(ViewResource.DIALOG) != null, "DIALOG");
    assertEquals(null, ViewResource.layoutTypeProblem(ViewResource.PAGE), "PAGE may have one");
    assertEquals(null, ViewResource.layoutTypeProblem(null), "unknown type: reported elsewhere");
  }
}
