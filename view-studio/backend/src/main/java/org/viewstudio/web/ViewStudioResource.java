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

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.ws.rs.WebApplicationException;
import jakarta.ws.rs.core.Response;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;
import java.util.logging.Level;
import java.util.logging.Logger;
import org.viewstudio.ViewStudioService;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.api.Problems;
import org.viewstudio.builtin.BuiltinWidgets;
import org.viewstudio.db.Db;
import org.viewstudio.db.DbException;
import org.openremote.manager.web.ManagerWebResource;
import org.openremote.model.Constants;

/**
 * Base class of the View Studio resources. Every resource method body runs through {@link #run}, which
 *
 * <ol>
 *   <li>decides the realm of the request in {@link #requestRealm()}, the one place that does (docs/api.md
 *       Conventions): the path realm ({@code getRequestRealmName()}), or the target realm named by the query
 *       parameter {@code targetRealm} for a super user ({@link RequestRealm#resolve}); both are checked with
 *       {@code throwIfNotRealmActiveAndAccessible} (the platform's {@code WebApplicationException} passes through
 *       unchanged). Handlers get the effective realm as {@link Call#realm()} and never read a realm themselves;
 *       {@code RequestRealmRuleTest} holds every resource method to that;
 *   <li>answers 503 {@code UNAVAILABLE} if the extension did not start ({@code service.requireAvailable()});
 *   <li>runs the handler and converts an {@link ApiException} into the error body of docs/api.md;
 *   <li>converts any other failure into a logged 500 with a generic body that never contains exception text or
 *       SQL.
 * </ol>
 *
 * <p>So no {@link ApiException} ever leaves a resource method, and the platform's exception mappers are only
 * involved for its own exceptions. Bodies are produced here as UTF-8 bytes with an explicit {@code Content-Type};
 * the platform's JSON provider is not used for our DTOs.
 */
public abstract class ViewStudioResource extends ManagerWebResource {

  private static final Logger LOG = Logger.getLogger(ViewStudioResource.class.getName());

  public static final String JSON = "application/json";

  static final String INTERNAL_BODY = "{\"error\":\"INTERNAL\",\"message\":\"Internal error\",\"details\":[]}";

  protected final ViewStudioService service;

  protected ViewStudioResource(ViewStudioService service) {
    super(service.getTimerService(), service.getIdentityService());
    this.service = service;
  }

  /**
   * The request context handed to a handler.
   *
   * @param realm the effective realm: the only realm the handler reads or writes
   * @param caller the caller's roles (a super user has R, W and A on every realm)
   * @param username the real user name (audit fields), also when working on a target realm
   * @param scope the path and effective realm, for the URLs the answer contains ({@link RequestRealm#url})
   */
  protected record Call(String realm, Roles.Caller caller, String username, RequestRealm scope) {}

  /** A resource method body. */
  @FunctionalInterface
  protected interface Handler {
    Response handle(Call call) throws Exception;
  }

  /**
   * Runs a resource method body with the realm check, the availability check and the error conversion described
   * in the class comment.
   *
   * @param operation a short name for the log, for example {@code widgets.publish}
   */
  protected final Response run(String operation, Handler handler) {
    String realm = null;
    try {
      RequestRealm scope = requestRealm();
      realm = scope.realm();
      service.requireAvailable();
      Roles.Caller caller =
          new Roles.Caller(
              hasResourceRoleOrIsSuperUser(Constants.READ_INSIGHTS_ROLE, Constants.KEYCLOAK_CLIENT_ID),
              hasResourceRoleOrIsSuperUser(Constants.WRITE_INSIGHTS_ROLE, Constants.KEYCLOAK_CLIENT_ID),
              hasResourceRoleOrIsSuperUser(Constants.WRITE_ADMIN_ROLE, Constants.KEYCLOAK_CLIENT_ID));
      return handler.handle(new Call(realm, caller, getUsername(), scope));
    } catch (WebApplicationException e) {
      throw e;
    } catch (VirtualMachineError e) {
      throw e;
    } catch (Throwable t) {
      return failure(operation, realm, t);
    }
  }

  /**
   * The realm of this request (docs/api.md, "The effective realm"): the single function that decides it, called
   * only by {@link #run}. The decision uses the verified token only ({@code isSuperUser()}), never anything the client
   * says about itself:
   *
   * <ol>
   *   <li>{@link RequestRealm#resolve}: no {@code targetRealm}, or the path realm: the path realm; a malformed value
   *       400; another realm from anybody but a super user 403 (before any lookup of that realm);
   *   <li>the path realm must be active and accessible (as for any request);
   *   <li>a target realm must be active and accessible as well: for a super user that means it exists and is active;
   *       an unknown or disabled realm is answered 403 by the platform's helper.
   * </ol>
   */
  private RequestRealm requestRealm() {
    String path = getRequestRealmName();
    RequestRealm r = RequestRealm.resolve(path, targetRealmValues(), this::isSuperUser);
    throwIfNotRealmActiveAndAccessible(path);
    if (r.crossRealm()) {
      throwIfNotRealmActiveAndAccessible(r.realm());
    }
    return r;
  }

  /**
   * The values of the query parameter {@code targetRealm} (from the query string only, never from a form body), or
   * an empty list. Package visible so the unit tests can stand in for the request.
   */
  List<String> targetRealmValues() {
    if (uriInfo == null) {
      return List.of();
    }
    List<String> values = uriInfo.getQueryParameters(true).get(RequestRealm.PARAMETER);
    return values == null ? List.of() : values;
  }

  /** The answer for a failure of a handler. Package visible for the unit tests. */
  static Response failure(String operation, String realm, Throwable t) {
    ApiException api = find(t, ApiException.class);
    if (api != null) {
      return error(api);
    }
    DbException db = find(t, DbException.class);
    if (db != null && db.getSqlState() != null) {
      switch (db.getSqlState()) {
        case DbException.UNIQUE_VIOLATION -> {
          return error(ApiException.conflict("Conflict with an existing object"));
        }
        case "40001", "40P01" -> {
          // Serialization failure or deadlock between concurrent writers: the client may retry.
          return error(ApiException.conflict("Concurrent modification, please retry"));
        }
        default -> {
          // Logged below as an internal error.
        }
      }
    }
    LOG.log(Level.SEVERE, "View Studio: " + operation + " failed in realm " + realm, t);
    return Response.status(500).type(JSON).entity(INTERNAL_BODY.getBytes(StandardCharsets.UTF_8)).build();
  }

  /** The first throwable of the type in the cause chain (bounded walk), or null. */
  static <T extends Throwable> T find(Throwable t, Class<T> type) {
    Throwable c = t;
    for (int i = 0; c != null && i < 32; i++, c = c.getCause()) {
      if (type.isInstance(c)) {
        return type.cast(c);
      }
    }
    return null;
  }

  /** The error answer of docs/api.md for an {@link ApiException}. */
  static Response error(ApiException e) {
    return Response.status(e.getStatus()).type(JSON).entity(Json.writeBytes(Json.errorBody(e))).build();
  }

  protected static Response json(int status, JsonNode body) {
    return Response.status(status).type(JSON).entity(Json.writeBytes(body)).build();
  }

  protected static Response ok(JsonNode body) {
    return json(200, body);
  }

  /** 201 with a relative {@code Location} header (not resolved against the rewritten request URI). */
  protected static Response created(String location, JsonNode body) {
    return Response.status(201).type(JSON).header("Location", location).entity(Json.writeBytes(body)).build();
  }

  protected static Response noContent() {
    return Response.noContent().build();
  }

  /**
   * {@code /api/<path realm>/view-studio/<collection>/<id>}, with {@code ?targetRealm=<realm>} when the request named
   * one ({@link RequestRealm#url}).
   */
  protected static String location(Call call, String collection, UUID id) {
    return call.scope().url("/" + collection + "/" + id);
  }

  /**
   * Parses a request body that must be a JSON object (docs/api.md, Conventions: malformed or missing is 400) and rejects
   * values PostgreSQL cannot store (see {@link Json#checkStorable}).
   */
  protected static ObjectNode body(String text) {
    ObjectNode o = Json.parseObject(text);
    Problems p = new Problems("");
    Json.checkStorable(o, "", p);
    p.throwIfAny("Request is invalid");
    return o;
  }

  protected final Db db() {
    return service.getDb();
  }

  /**
   * The lazy built-in sync of the caller's realm (at most once per realm per JVM start, see {@link BuiltinWidgets}).
   * Never throws: a failure is logged and the request continues.
   */
  protected final void ensureBuiltins(Call call) {
    BuiltinWidgets builtins = service.getBuiltins();
    if (builtins != null) {
      builtins.ensureSynced(db(), call.realm());
    }
  }

  /** The built-in sync after a committed library upload or delete. Never throws: a failure is logged. */
  protected final void syncBuiltinsAfterLibraryChange(Call call) {
    BuiltinWidgets builtins = service.getBuiltins();
    if (builtins != null) {
      builtins.syncAfterLibraryChange(db(), call.realm());
    }
  }

  /** Blank query parameters mean "no filter". */
  protected static String blankToNull(String s) {
    return s == null || s.isBlank() ? null : s;
  }
}
