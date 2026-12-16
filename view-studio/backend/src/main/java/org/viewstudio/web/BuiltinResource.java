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
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.core.Response;
import java.util.List;
import org.viewstudio.ViewStudioService;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.builtin.BuiltinWidgets;
import org.viewstudio.builtin.BuiltinWidgets.Report;
import org.openremote.model.Constants;

/**
 * Built-in widgets: {@code POST /api/{realm}/view-studio/builtins/sync} (A) forces the sync of the realm and
 * answers its report (docs/api.md, Built-in widgets). A request body, if any, is ignored.
 */
@Path("view-studio/builtins")
public class BuiltinResource extends ViewStudioResource {

  public BuiltinResource(ViewStudioService service) {
    super(service);
  }

  @POST
  @Path("sync")
  @RolesAllowed({Constants.WRITE_ADMIN_ROLE})
  public Response sync() {
    return run(
        "builtins.sync",
        call -> {
          BuiltinWidgets builtins = service.getBuiltins();
          if (builtins == null) {
            throw ApiException.unavailable("View Studio is unavailable: built-in widgets not loaded");
          }
          return ok(report(builtins.forceSync(db(), call.realm())));
        });
  }

  /**
   * {@code {"installed": [...], "updated": [...], "published": [...], "pending": [{"name", "missing": [...]}],
   * "skipped": [...], "failed": [...]}}; every array is always present.
   */
  static ObjectNode report(Report r) {
    ObjectNode o = Json.newObject();
    strings(o.putArray("installed"), r.installed());
    strings(o.putArray("updated"), r.updated());
    strings(o.putArray("published"), r.published());
    ArrayNode pending = o.putArray("pending");
    for (BuiltinWidgets.Pending p : r.pending()) {
      ObjectNode item = pending.addObject();
      item.put("name", p.name());
      strings(item.putArray("missing"), p.missing());
    }
    strings(o.putArray("skipped"), r.skipped());
    strings(o.putArray("failed"), r.failed());
    return o;
  }

  private static void strings(ArrayNode array, List<String> values) {
    values.forEach(array::add);
  }
}
