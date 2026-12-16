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
import jakarta.ws.rs.HeaderParam;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.core.Response;
import org.viewstudio.ViewStudioService;
import org.viewstudio.api.Json;
import org.viewstudio.store.LibraryStore;
import org.openremote.model.Constants;

/** {@code GET /api/{realm}/view-studio/importmap.json} (docs/api.md, import map). */
@Path("view-studio/importmap.json")
public class ImportMapResource extends ViewStudioResource {

  private final LibraryStore libraries = new LibraryStore();

  public ImportMapResource(ViewStudioService service) {
    super(service);
  }

  @GET
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response importMap(@HeaderParam("If-None-Match") String ifNoneMatch) {
    return run(
        "importmap",
        call -> {
          ImportMaps.ImportMap map =
              ImportMaps.build(
                  call.scope(), WidgetLibraryResource.refs(db().call(c -> libraries.list(c, call.realm()))));
          String etag = map.etag();
          if (HttpCaching.matches(ifNoneMatch, etag)) {
            return Response.notModified().header("ETag", etag).header("Cache-Control", "private, no-cache").build();
          }
          return Response.ok(Json.writeBytes(map.toJson()))
              .type(JSON)
              .header("ETag", etag)
              .header("Cache-Control", "private, no-cache")
              .build();
        });
  }
}
