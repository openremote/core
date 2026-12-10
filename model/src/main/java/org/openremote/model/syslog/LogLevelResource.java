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
package org.openremote.model.syslog;

import static jakarta.ws.rs.core.MediaType.APPLICATION_JSON;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.parameters.RequestBody;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.annotation.security.RolesAllowed;
import jakarta.validation.Valid;
import jakarta.ws.rs.*;
import org.openremote.model.Constants;
import org.openremote.model.http.OpenApiResponses;
import org.openremote.model.http.RequestParams;

@Tag(name = "Logging", description = "Temporarily override Manager log levels without a restart")
@Path("logging")
@OpenApiResponses.Authenticated
public interface LogLevelResource {

  @GET
  @Path("override")
  @Produces(APPLICATION_JSON)
  @RolesAllowed({Constants.READ_ADMIN_ROLE})
  @Operation(
      operationId = "getLogLevelOverride",
      summary = "Retrieve the active log level override",
      description =
          "Returns the active log level override, or no content when none is active. This operation is restricted to a super administrator.")
  @OpenApiResponses.Ok
  @OpenApiResponses.NoContent
  LogLevelOverride getOverride(@BeanParam RequestParams requestParams);

  @PUT
  @Path("override")
  @Consumes(APPLICATION_JSON)
  @RolesAllowed({Constants.WRITE_ADMIN_ROLE})
  @Operation(
      operationId = "setLogLevelOverride",
      summary = "Set a log level override",
      description =
          "Applies the given logger levels until the end time, replacing any active override. Console output is lowered to the lowest level in the set. Levels revert at the end time, when ended early and on restart. This operation is restricted to a super administrator.")
  @OpenApiResponses.NoContent
  @OpenApiResponses.BadRequest
  void setOverride(
      @BeanParam RequestParams requestParams,
      @Valid @RequestBody(
              required = true,
              description = "Logger levels to apply and the time at which they revert.")
          LogLevelOverride override);

  @DELETE
  @Path("override")
  @RolesAllowed({Constants.WRITE_ADMIN_ROLE})
  @Operation(
      operationId = "endLogLevelOverride",
      summary = "End the active log level override",
      description =
          "Restores the log levels that were active before the override. This operation is restricted to a super administrator.")
  @OpenApiResponses.NoContent
  void endOverride(@BeanParam RequestParams requestParams);

  @GET
  @Path("override/output")
  @Produces(APPLICATION_JSON)
  @RolesAllowed({Constants.READ_ADMIN_ROLE})
  @Operation(
      operationId = "getLogOutput",
      summary = "Retrieve log records captured by the active log level override",
      description =
          "Returns the newest records logged after the given sequence number by the loggers in the active override, oldest first. The manager keeps up to 5000 records in memory and clears them when the override ends. Returns no records when no override is active. This operation is restricted to a super administrator.")
  @OpenApiResponses.Ok
  LogOutput getOutput(
      @BeanParam RequestParams requestParams,
      @Parameter(description = "Return only records with a higher sequence number.", example = "0")
          @QueryParam("after")
          Long after,
      @Parameter(
              description = "Maximum number of records to return, from 1 to 200.",
              example = "50")
          @QueryParam("limit")
          Integer limit);
}
