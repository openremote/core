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
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.annotation.security.RolesAllowed;
import jakarta.ws.rs.DELETE;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.HeaderParam;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.PUT;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.PathParam;
import jakarta.ws.rs.QueryParam;
import jakarta.ws.rs.core.Response;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.viewstudio.ViewStudioService;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.store.Stale;
import org.viewstudio.store.StateStore;
import org.viewstudio.store.StateStore.NewState;
import org.viewstudio.store.StateStore.StateChange;
import org.viewstudio.store.StateStore.StateRow;
import org.viewstudio.validation.LibraryFiles;
import org.viewstudio.validation.Names;
import org.viewstudio.validation.StateValidator;
import org.openremote.model.Constants;

/**
 * State definitions: {@code /api/{realm}/view-studio/states} (docs/presentation.md, "State definitions"). Reads need R, writes W. The
 * endpoints mirror the themes without a default flag. A delete of a definition that views use answers 409
 * {@code IN_USE} unless {@code force=true} (docs/packaging.md, "Delete protection"); {@code GET /states} items carry {@code usedBy}.
 *
 * <p>{@code GET /states?full=true} answers the full objects (the runtime loads them with this one call) with a strong
 * {@code ETag} over the body and {@code Cache-Control: private, no-cache}; a matching {@code If-None-Match} gives
 * 304. Without {@code full} the items carry {@code ruleCount} instead of {@code rules}.
 */
@Path("view-studio/states")
public class StateResource extends ViewStudioResource {

  static final Set<String> CREATE_KEYS = Set.of("name", "displayName", "description", "baseType", "rules");
  static final Set<String> UPDATE_KEYS = Set.of("revision", "displayName", "description", "baseType", "rules");

  static final String NOT_FOUND = "State definition not found";
  static final String CACHE_CONTROL = "private, no-cache";

  private final StateStore states = new StateStore();

  public StateResource(ViewStudioService service) {
    super(service);
  }

  @GET
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response list(
      @QueryParam("q") String q,
      @QueryParam("full") String fullText,
      @HeaderParam("If-None-Match") String ifNoneMatch) {
    return run(
        "states.list",
        call -> {
          boolean full = QueryParams.flag(fullText, "full");
          String like = LikePatterns.contains(q);
          if (!full) {
            ensureBuiltins(call);
            record Listing(List<StateRow> rows, Map<String, Integer> users) {}
            Listing listing =
                db().call(
                    c -> new Listing(
                        states.list(c, call.realm(), like, false), UsageScan.counts(c, call.realm(), "state")));
            ObjectNode out = Json.newObject();
            ArrayNode items = out.putArray("items");
            listing.rows().forEach(r -> items.add(
                Dto.stateSummary(r).put("usedBy", listing.users().getOrDefault(r.name(), 0))));
            return ok(out);
          }
          List<StateRow> rows = db().call(c -> states.list(c, call.realm(), like, true));
          ObjectNode out = Json.newObject();
          ArrayNode items = out.putArray("items");
          rows.forEach(r -> items.add(Dto.stateFull(r)));
          byte[] bytes = Json.writeBytes(out);
          String etag = HttpCaching.strong(LibraryFiles.sha256Hex(bytes));
          if (HttpCaching.matches(ifNoneMatch, etag)) {
            return Response.notModified().header("ETag", etag).header("Cache-Control", CACHE_CONTROL).build();
          }
          return Response.ok(bytes)
              .type(JSON)
              .header("ETag", etag)
              .header("Cache-Control", CACHE_CONTROL)
              .build();
        });
  }

  @GET
  @Path("by-name/{name}")
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response getByName(@PathParam("name") String name) {
    return run(
        "states.getByName",
        call -> {
          if (!Names.isThemeOrStateName(name)) {
            throw ApiException.notFound(NOT_FOUND);
          }
          StateRow row =
              db().call(c -> states.findByName(c, call.realm(), name))
                  .orElseThrow(() -> ApiException.notFound(NOT_FOUND));
          return ok(Dto.stateFull(row));
        });
  }

  @GET
  @Path("{id}")
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response get(@PathParam("id") String idText) {
    return run(
        "states.get",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          StateRow row =
              db().call(c -> states.find(c, call.realm(), id)).orElseThrow(() -> ApiException.notFound(NOT_FOUND));
          return ok(Dto.stateFull(row));
        });
  }

  @POST
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response create(String text) {
    return run(
        "states.create",
        call -> {
          RequestFields f = new RequestFields(body(text), CREATE_KEYS);
          String name = f.string("name", true);
          String displayName = f.string("displayName", true);
          String description = f.string("description", false);
          String baseType = f.string("baseType", true);
          JsonNode rules = f.node("rules");
          if (name != null && Names.newStateNameProblem(name) != null) {
            f.add("name", Names.newStateNameProblem(name));
          }
          ThemeResource.checkScalars(f, displayName, description);
          checkBaseType(f, baseType);
          f.addAll(StateValidator.validateRules(rules, baseType, "rules"));
          f.throwIfAny();
          UUID id = UUID.randomUUID();
          StateRow row =
              db().call(
                  c -> {
                    states.insert(
                        c,
                        new NewState(
                            id,
                            call.realm(),
                            name,
                            displayName,
                            emptyToNull(description),
                            baseType,
                            rules,
                            call.username()));
                    return states.find(c, call.realm(), id).orElseThrow();
                  });
          return created(location(call, "states", id), Dto.stateFull(row));
        });
  }

  /**
   * Absent members stay unchanged. The rules that will be stored are checked against the base type that will be
   * stored, so a change of {@code baseType} alone is refused when the stored rules do not fit it.
   */
  @PUT
  @Path("{id}")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response update(@PathParam("id") String idText, String text) {
    return run(
        "states.update",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          RequestFields f = new RequestFields(body(text), UPDATE_KEYS);
          Integer revision = f.integer("revision", true);
          String displayName = f.string("displayName", false);
          String description = f.string("description", false);
          String baseType = f.string("baseType", false);
          JsonNode rules = f.node("rules");
          ThemeResource.checkScalars(f, displayName, description);
          checkBaseType(f, baseType);
          StateRow row =
              db().call(
                  c -> {
                    StateRow cur =
                        states.find(c, call.realm(), id).orElseThrow(() -> ApiException.notFound(NOT_FOUND));
                    String newType = baseType != null ? baseType : cur.baseType();
                    JsonNode newRules = rules != null ? rules : cur.rules();
                    if (rules != null || baseType != null) {
                      f.addAll(StateValidator.validateRules(newRules, newType, "rules"));
                    }
                    f.throwIfAny();
                    Stale.check(cur.revision(), revision);
                    states.update(
                        c,
                        call.realm(),
                        id,
                        revision,
                        new StateChange(
                            displayName != null ? displayName : cur.displayName(),
                            description != null ? emptyToNull(description) : cur.description(),
                            newType,
                            newRules,
                            call.username()));
                    return states.find(c, call.realm(), id).orElseThrow();
                  });
          return ok(Dto.stateFull(row));
        });
  }

  /**
   * 204. A stale {@code revision} is checked first (409 {@code CONFLICT}). 409 {@code IN_USE} (docs/packaging.md, "Delete protection") when
   * views use the state definition, unless {@code force=true}; the views keep the dangling name.
   */
  @DELETE
  @Path("{id}")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response delete(
      @PathParam("id") String idText,
      @QueryParam("revision") String revisionText,
      @QueryParam("force") String forceText) {
    return run(
        "states.delete",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          int revision = QueryParams.revision(revisionText);
          boolean force = QueryParams.flag(forceText, "force");
          ensureBuiltins(call);
          UsageScan.Result usage =
              db().call(
                  c -> {
                    states.lock(c, call.realm());
                    StateRow cur =
                        states.find(c, call.realm(), id).orElseThrow(() -> ApiException.notFound(NOT_FOUND));
                    Stale.check(cur.revision(), revision);
                    UsageScan.Result r =
                        UsageScan.usage(c, call.realm(), "state", cur.name(), UsageScan.Visibility.ALL);
                    if (!r.users().isEmpty() && !force) {
                      return r;
                    }
                    states.delete(c, call.realm(), id, revision);
                    return null;
                  });
          if (usage != null) {
            return json(409, UsageScan.inUseBody("State definition", usage.users(), u -> "uses this state definition"));
          }
          return noContent();
        });
  }

  private static void checkBaseType(RequestFields f, String baseType) {
    if (baseType != null && !StateValidator.isBaseType(baseType)) {
      f.add("baseType", "must be one of NUMBER, STRING, BOOLEAN");
    }
  }

  private static String emptyToNull(String s) {
    return s == null || s.isEmpty() ? null : s;
  }
}
