/*
 * Copyright 2026, OpenRemote Inc.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
package org.openremote.model.dashboard;

import static jakarta.ws.rs.core.MediaType.APPLICATION_JSON;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.Produces;
import org.openremote.model.http.OpenApiResponses;

@Tag(
    name = "Widget",
    description = "List the Insights widget types the deployment adds to the apps")
@Path("widget")
public interface WidgetResource {

  @GET
  @Produces(APPLICATION_JSON)
  @Operation(
      operationId = "getWidgetIndex",
      summary = "Retrieve the widget types the deployment adds",
      description =
          "Lists the manifests of the valid widget types found in the deployment at startup, as"
              + " paths the apps serve them from. Readable without authentication, as public"
              + " dashboards show widgets too.")
  @OpenApiResponses.Ok
  WidgetIndex getIndex();
}
