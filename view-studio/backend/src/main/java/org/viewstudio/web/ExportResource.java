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
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.core.Response;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import org.viewstudio.ViewStudioService;
import org.viewstudio.packaging.Bundle;
import org.viewstudio.packaging.BundleWriter;
import org.viewstudio.packaging.ExportPlanner;
import org.openremote.model.Constants;

/**
 * Export: {@code POST /api/{realm}/view-studio/export} and {@code POST .../export/plan} (W, docs/packaging.md, "Export"). The body
 * names the roots; the answer is the ZIP bundle ({@code application/zip}, as an attachment) or the plan as JSON. Both
 * read the realm in one transaction; nothing is written. {@code DRAFT} views are exportable.
 */
@Path("view-studio/export")
public class ExportResource extends ViewStudioResource {

  public ExportResource(ViewStudioService service) {
    super(service);
  }

  @POST
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response export(String text) {
    return run(
        "export.bundle",
        call -> {
          ExportPlanner.Request req = ExportPlanner.request(body(text));
          ExportPlanner.Plan plan = plan(call, req);
          byte[] zip = BundleWriter.write(plan.bundle());
          return Response.ok(zip)
              .type("application/zip")
              .header("Content-Disposition", "attachment; filename=\"" + req.name() + ".vsbundle.zip\"")
              .header("Cache-Control", "no-store")
              .header("X-Content-Type-Options", "nosniff")
              .build();
        });
  }

  @POST
  @Path("plan")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response exportPlan(String text) {
    return run(
        "export.plan",
        call -> {
          ExportPlanner.Request req = ExportPlanner.request(body(text));
          return ok(plan(call, req).answer());
        });
  }

  private ExportPlanner.Plan plan(Call call, ExportPlanner.Request req) {
    ensureBuiltins(call);
    Bundle.Generator generator =
        new Bundle.Generator(ViewStudioService.NAME, ViewStudioService.VERSION, service.getSchemaVersion());
    String createdAt = Instant.now().truncatedTo(ChronoUnit.SECONDS).toString();
    return db().call(
        c -> ExportPlanner.plan(req, new RealmCatalog(c, call.realm(), UsageScan.Visibility.ALL), createdAt, generator));
  }
}
