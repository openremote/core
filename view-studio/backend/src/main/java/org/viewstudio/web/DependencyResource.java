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

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.annotation.security.RolesAllowed;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.QueryParam;
import jakarta.ws.rs.core.Response;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.viewstudio.Limits;
import org.viewstudio.ViewStudioService;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.packaging.DependencyScanner;
import org.viewstudio.validation.Names;
import org.openremote.model.Constants;

/**
 * Outgoing references: {@code GET /api/{realm}/view-studio/dependencies?kind=&ref=&deep=} (R, docs/packaging.md, "Dependencies (outgoing)").
 * {@code kind} is {@code view}, {@code menu}, {@code widget} or {@code state}; {@code deep=true} gives the transitive
 * closure (at most {@link Limits#CLOSURE_OBJECTS} objects, 400 beyond). Visibility follows the object's own read
 * rule: without W a {@code DRAFT} view and every menu (menus are served to W only) answer 404; without A a widget that
 * was never published answers 404. Inside the answer such objects count as missing.
 */
@Path("view-studio/dependencies")
public class DependencyResource extends ViewStudioResource {

  static final Set<String> ROOT_KINDS =
      Set.of(DependencyScanner.VIEW, DependencyScanner.MENU, DependencyScanner.WIDGET, DependencyScanner.STATE);

  public DependencyResource(ViewStudioService service) {
    super(service);
  }

  @GET
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response get(
      @QueryParam("kind") String kind, @QueryParam("ref") String ref, @QueryParam("deep") String deepText) {
    return run(
        "dependencies.get",
        call -> {
          if (kind == null || !ROOT_KINDS.contains(kind)) {
            throw ApiException.validation("Request is invalid", "kind", "must be one of view, menu, widget, state");
          }
          if (ref == null || !Names.isWidgetName(ref)) {
            throw ApiException.validation("Request is invalid", "ref", "must be a name (" + Names.WIDGET_NAME.pattern() + ")");
          }
          boolean deep = QueryParams.flag(deepText, "deep");
          if (DependencyScanner.MENU.equals(kind) && !call.caller().canWriteViews()) {
            throw ApiException.notFound("Menu not found");
          }
          UsageScan.Visibility visibility =
              new UsageScan.Visibility(call.caller().canWriteViews(), call.caller().canWriteWidgets());
          ensureBuiltins(call);
          List<DependencyScanner.Item> items =
              db().call(
                  c -> {
                    RealmCatalog catalog = new RealmCatalog(c, call.realm(), visibility);
                    if (catalog.find(kind, ref).isEmpty()) {
                      throw ApiException.notFound(notFound(kind));
                    }
                    return DependencyScanner.closure(
                        List.of(new DependencyScanner.Root(kind, ref)), catalog, deep, Limits.CLOSURE_OBJECTS);
                  });
          return ok(body(kind, ref, items));
        });
  }

  /** {@code {"root": {kind, name}, "items": [...], "missingCount": n}}. */
  static ObjectNode body(String kind, String ref, List<DependencyScanner.Item> items) {
    ObjectNode o = Json.newObject();
    o.putObject("root").put("kind", kind).put("name", ref);
    ArrayNode a = o.putArray("items");
    int missing = 0;
    for (DependencyScanner.Item it : items) {
      ObjectNode n = a.addObject();
      n.put("kind", it.kind());
      n.put("ref", it.ref());
      n.setAll(it.attributes());
      if (!DependencyScanner.ASSET.equals(it.kind())) {
        n.put("missing", it.missing());
        if (it.missing()) {
          missing++;
        }
      }
      n.put("role", it.role());
      ArrayNode via = n.putArray("via");
      for (DependencyScanner.Via v : it.via()) {
        ObjectNode x = via.addObject().put("kind", v.kind()).put("name", v.name());
        ArrayNode p = x.putArray("paths");
        v.paths().stream().limit(Limits.REFERENCE_PATHS).forEach(p::add);
      }
    }
    o.put("missingCount", missing);
    return o;
  }

  static String notFound(String kind) {
    return Map.of(
            DependencyScanner.VIEW, "View not found",
            DependencyScanner.MENU, "Menu not found",
            DependencyScanner.WIDGET, "Widget not found",
            DependencyScanner.STATE, "State definition not found")
        .getOrDefault(kind, "Not found");
  }
}
