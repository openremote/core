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

import jakarta.annotation.security.RolesAllowed;
import jakarta.ws.rs.DELETE;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.PATCH;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.PUT;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.core.Response;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import org.viewstudio.testing.TestCase;

/**
 * Checks the endpoint table of docs/architecture.md, "REST API overview" (plus {@code POST /builtins/sync} of docs/api.md, Built-in
 * widgets, the menu endpoints of docs/navigation.md, "Menus", the endpoints of docs/presentation.md and the
 * endpoints of docs/packaging.md) against the JAX-RS annotations: every endpoint exists once, with the role set of docs/api.md (Roles), and
 * nothing else is exposed.
 */
public class ResourceContractTest extends TestCase {

  static final Set<String> R = Set.of("read:insights", "write:insights", "write:admin");
  static final Set<String> W = Set.of("write:insights", "write:admin");
  static final Set<String> A = Set.of("write:admin");

  static final Map<String, Set<String>> EXPECTED =
      Map.ofEntries(
          Map.entry("GET /info", R),
          Map.entry("GET /widgets", R),
          Map.entry("POST /widgets", A),
          Map.entry("GET /widgets/{id}", R),
          Map.entry("GET /widgets/{id}/module.js", R),
          Map.entry("GET /widgets/{id}/style.css", R),
          Map.entry("PUT /widgets/{id}/draft", A),
          Map.entry("POST /widgets/{id}/publish", A),
          Map.entry("POST /widgets/{id}/deprecate", A),
          Map.entry("POST /widgets/{id}/clone", A),
          Map.entry("DELETE /widgets/{id}", A),
          Map.entry("GET /libraries", R),
          Map.entry("PUT /libraries/{package}/{version}/{file}", A),
          Map.entry("GET /libs/{package}/{version}/{file}", R),
          Map.entry("DELETE /libraries/{id}", A),
          Map.entry("GET /importmap.json", R),
          Map.entry("GET /views", R),
          Map.entry("POST /views", W),
          Map.entry("GET /views/{id}", R),
          Map.entry("PUT /views/{id}", W),
          Map.entry("POST /views/{id}/publish", W),
          Map.entry("POST /views/{id}/clone", W),
          Map.entry("DELETE /views/{id}", W),
          Map.entry("GET /views/by-name/{name}/runtime", R),
          Map.entry("POST /builtins/sync", A),
          // docs/navigation.md, "Menus"
          Map.entry("GET /menus", W),
          Map.entry("POST /menus", W),
          Map.entry("GET /menus/{id}", W),
          Map.entry("PUT /menus/{id}", W),
          Map.entry("DELETE /menus/{id}", W),
          Map.entry("GET /menus/{name}/effective", R),
          Map.entry("POST /menus/{id}/preview", W),
          // docs/presentation.md
          Map.entry("GET /views/{id}/runtime", R),
          Map.entry("GET /localization", R),
          Map.entry("GET /localization/effective", R),
          Map.entry("GET /localization/{locale}", R),
          Map.entry("PUT /localization/{locale}", W),
          Map.entry("PATCH /localization/{locale}", W),
          Map.entry("DELETE /localization/{locale}", W),
          Map.entry("GET /themes", R),
          Map.entry("GET /themes/default", R),
          Map.entry("GET /themes/by-name/{name}", R),
          Map.entry("GET /themes/{id}", R),
          Map.entry("POST /themes", W),
          Map.entry("PUT /themes/{id}", W),
          Map.entry("DELETE /themes/{id}", W),
          Map.entry("GET /states", R),
          Map.entry("GET /states/by-name/{name}", R),
          Map.entry("GET /states/{id}", R),
          Map.entry("POST /states", W),
          Map.entry("PUT /states/{id}", W),
          Map.entry("DELETE /states/{id}", W),
          // docs/packaging.md, "References", "Delete protection", "Export" and "Import"
          Map.entry("GET /dependencies", R),
          Map.entry("GET /usage", R),
          Map.entry("GET /menus/by-name/{name}", W),
          Map.entry("POST /menus/preview", W),
          Map.entry("POST /export", W),
          Map.entry("POST /export/plan", W),
          Map.entry("POST /import", W),
          Map.entry("POST /import/plan", W));

  static final List<Class<?>> RESOURCES =
      List.of(
          InfoResource.class,
          WidgetResource.class,
          WidgetLibraryResource.class,
          ImportMapResource.class,
          ViewResource.class,
          BuiltinResource.class,
          MenuResource.class,
          LocalizationResource.class,
          ThemeResource.class,
          StateResource.class,
          DependencyResource.class,
          UsageResource.class,
          ExportResource.class,
          ImportResource.class);

  /** Endpoint to "Class.method roles", from the annotations. */
  static Map<String, String> actual(Map<String, Set<String>> rolesOut) {
    Map<String, String> out = new TreeMap<>();
    for (Class<?> type : RESOURCES) {
      String base = type.getAnnotation(Path.class).value();
      if (!base.startsWith("view-studio")) {
        throw new AssertionError(type + " is not under view-studio");
      }
      String prefix = base.substring("view-studio".length());
      for (Method m : type.getDeclaredMethods()) {
        String verb =
            m.isAnnotationPresent(GET.class) ? "GET"
                : m.isAnnotationPresent(POST.class) ? "POST"
                : m.isAnnotationPresent(PUT.class) ? "PUT"
                : m.isAnnotationPresent(DELETE.class) ? "DELETE"
                : m.isAnnotationPresent(PATCH.class) ? "PATCH"
                : null;
        if (verb == null) {
          continue;
        }
        Path p = m.getAnnotation(Path.class);
        String path = prefix + (p == null ? "" : "/" + p.value());
        String key = verb + " " + path;
        RolesAllowed roles = m.getAnnotation(RolesAllowed.class);
        Set<String> set = roles == null ? Set.of() : Set.of(roles.value());
        rolesOut.put(key, set);
        out.put(key, type.getSimpleName() + "." + m.getName() + " " + Arrays.toString(roles == null ? new String[0] : roles.value()));
        if (out.size() > 100) {
          break;
        }
        if (!Modifier.isPublic(m.getModifiers()) || m.getReturnType() != Response.class) {
          throw new AssertionError(key + " must be public and return Response");
        }
      }
    }
    return out;
  }

  public void testEveryEndpointWithItsRoleSet() {
    Map<String, Set<String>> roles = new TreeMap<>();
    Map<String, String> table = actual(roles);
    assertEquals(new TreeMap<>(EXPECTED).keySet(), roles.keySet(), "exactly the endpoints of docs/api.md");
    for (Map.Entry<String, Set<String>> e : EXPECTED.entrySet()) {
      assertEquals(e.getValue(), roles.get(e.getKey()), "roles of " + e.getKey());
    }
    assertEquals(EXPECTED.size(), table.size(), "one Java method per endpoint");
  }

  /** Prints the endpoint table (for comparison with the documentation); run with the main method. */
  public static void main(String[] args) {
    actual(new TreeMap<>()).forEach((k, v) -> System.out.println(k + " | " + v));
  }
}
