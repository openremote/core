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
import jakarta.ws.rs.GET;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.QueryParam;
import jakarta.ws.rs.core.Response;
import org.viewstudio.ViewStudioService;
import org.openremote.model.Constants;

/**
 * Incoming references ("where used"): {@code GET /api/{realm}/view-studio/usage?kind=&ref=} (R, docs/packaging.md, "Where used (incoming)").
 * {@code kind} is any kind of docs/packaging.md, "References", {@code ref} its name ({@code package@version}, key, asset id). Lists the
 * objects of the realm that reference it directly; callers without W do not see {@code DRAFT} views, callers without A
 * no widget that was never published. {@code target.exists} is left out for assets (the asset store is not read).
 */
@Path("view-studio/usage")
public class UsageResource extends ViewStudioResource {

  public UsageResource(ViewStudioService service) {
    super(service);
  }

  @GET
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response get(@QueryParam("kind") String kind, @QueryParam("ref") String ref) {
    return run(
        "usage.get",
        call -> {
          UsageScan.checkRef(kind, ref, "kind", "ref");
          UsageScan.Visibility visibility =
              new UsageScan.Visibility(call.caller().canWriteViews(), call.caller().canWriteWidgets());
          ensureBuiltins(call);
          UsageScan.Result r = db().call(c -> UsageScan.usage(c, call.realm(), kind, ref, visibility));
          return ok(UsageScan.usageBody(r));
        });
  }
}
