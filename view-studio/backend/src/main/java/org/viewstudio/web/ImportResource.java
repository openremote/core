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
import jakarta.ws.rs.HeaderParam;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.QueryParam;
import jakarta.ws.rs.core.Response;
import java.io.InputStream;
import java.util.List;
import org.viewstudio.Limits;
import org.viewstudio.ViewStudioService;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.packaging.Bundle;
import org.viewstudio.packaging.BundleReader;
import org.viewstudio.packaging.ImportPlanner;
import org.openremote.model.Constants;

/**
 * Import: {@code POST /api/{realm}/view-studio/import/plan} and {@code POST .../import?mode=&publish=&asset=} (W,
 * docs/packaging.md, "Import"). The body is the raw ZIP bundle (at most {@link Limits#BUNDLE_BYTES}). The plan writes nothing. The
 * import reads, plans and writes in one database transaction: when the plan has an error (400
 * {@code VALIDATION_FAILED}), a {@code FORBIDDEN} item (403: a widget or library to create or change without A) or a
 * {@code CONFLICT} item (409, mode {@code fail}) nothing is written; a failure of any write rolls everything back.
 * The realm comes from the request path only; the bundle never names one.
 */
@Path("view-studio/import")
public class ImportResource extends ViewStudioResource {

  public ImportResource(ViewStudioService service) {
    super(service);
  }

  @POST
  @Path("plan")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response importPlan(
      @QueryParam("mode") String mode,
      @QueryParam("publish") String publish,
      @QueryParam("asset") List<String> assets,
      @HeaderParam("Content-Length") String contentLength,
      InputStream body) {
    try {
      return run("import.plan", call -> handle(call, mode, publish, assets, contentLength, body, false));
    } finally {
      BoundedRead.drain(body, Limits.BUNDLE_BYTES + 1L);
    }
  }

  @POST
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response importBundle(
      @QueryParam("mode") String mode,
      @QueryParam("publish") String publish,
      @QueryParam("asset") List<String> assets,
      @HeaderParam("Content-Length") String contentLength,
      InputStream body) {
    try {
      return run("import.bundle", call -> handle(call, mode, publish, assets, contentLength, body, true));
    } finally {
      BoundedRead.drain(body, Limits.BUNDLE_BYTES + 1L);
    }
  }

  private Response handle(
      Call call, String modeText, String publishText, List<String> assetParams, String contentLength, InputStream body,
      boolean write)
      throws Exception {
    ImportPlanner.Options options =
        new ImportPlanner.Options(
            ImportPlanner.Mode.parse(modeText),
            publishFlag(publishText),
            ImportPlanner.assetMap(assetParams),
            call.caller().canWriteWidgets(),
            call.realm());
    if (BoundedRead.declaredOver(contentLength, Limits.BUNDLE_BYTES)) {
      throw tooLarge();
    }
    byte[] zip = BoundedRead.read(body, Limits.BUNDLE_BYTES);
    if (zip == null) {
      throw tooLarge();
    }
    Bundle bundle = BundleReader.read(zip, service.getSchemaVersion());
    ensureBuiltins(call);
    ImportPlanner.Plan plan =
        db().call(
            c -> {
              RealmImport realm = new RealmImport(c, call.realm(), call.username(), service.getBuiltins());
              if (write && !bundle.libraries().isEmpty()) {
                // The built-in sync inside the import takes the built-in lock and then the library lock; take the
                // first one before anything else, as every other path does.
                realm.lockBuiltins();
              }
              ImportPlanner.Plan p = ImportPlanner.plan(bundle, realm, options);
              if (write && p.canImport()) {
                // Writes the libraries, syncs the built-ins in this transaction when a library was created (so a
                // built-in waiting for it is published before the views are), then the rest (docs/packaging.md).
                ImportPlanner.execute(p, realm);
              }
              return p;
            });
    if (!write) {
      return ok(plan.toJson(false));
    }
    if (!plan.canImport()) {
      return refused(plan);
    }
    return ok(plan.toJson(true));
  }

  /** The answer of an import that was refused before any write: 400, 403 or 409 with the plan's lists. */
  static Response refused(ImportPlanner.Plan plan) {
    ApiException e;
    if (plan.hasErrors()) {
      e = ApiException.validation("Bundle cannot be imported", plan.errorDetails());
    } else if (!plan.withAction(ImportPlanner.FORBIDDEN).isEmpty()) {
      e = ApiException.forbidden("Creating or changing widgets and libraries needs the role write:admin");
    } else {
      e = ApiException.conflict(
          "Objects of the bundle exist in this realm",
          plan.withAction(ImportPlanner.CONFLICT).stream()
              .map(i -> new ApiException.Detail(i.kind() + ":" + i.name(), "exists and differs"))
              .toList());
    }
    ObjectNode o = Json.errorBody(e);
    if (o.path("details").isEmpty() && !plan.withAction(ImportPlanner.FORBIDDEN).isEmpty()) {
      ArrayNode d = o.putArray("details");
      plan.withAction(ImportPlanner.FORBIDDEN)
          .forEach(i -> d.addObject().put("path", i.kind() + ":" + i.name()).put("message", "needs write:admin"));
    }
    ObjectNode p = plan.toJson(false);
    o.set("items", p.get("items"));
    o.set("problems", p.get("problems"));
    return json(e.getStatus(), o);
  }

  /** {@code ?publish=}: absent or blank is true, otherwise {@code true} or {@code false}. */
  static boolean publishFlag(String text) {
    if (text == null || text.isBlank()) {
      return true;
    }
    return QueryParams.flag(text, "publish");
  }

  private static ApiException tooLarge() {
    return ApiException.tooLarge(
        "Bundle is too large",
        List.of(new ApiException.Detail("body", "more than " + Limits.BUNDLE_BYTES + " bytes")));
  }
}
