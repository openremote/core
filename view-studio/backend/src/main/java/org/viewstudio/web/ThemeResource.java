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
import jakarta.ws.rs.POST;
import jakarta.ws.rs.PUT;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.PathParam;
import jakarta.ws.rs.QueryParam;
import jakarta.ws.rs.core.Response;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.viewstudio.ViewStudioService;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.store.Stale;
import org.viewstudio.store.ThemeStore;
import org.viewstudio.store.ThemeStore.NewTheme;
import org.viewstudio.store.ThemeStore.ThemeChange;
import org.viewstudio.store.ThemeStore.ThemeRow;
import org.viewstudio.validation.Names;
import org.viewstudio.validation.ThemeValidator;
import org.openremote.model.Constants;

/**
 * Themes: {@code /api/{realm}/view-studio/themes} (docs/presentation.md, "Themes"). Reads need R, writes W. A theme is a named
 * set of CSS custom properties ({@link ThemeValidator}); at most one theme of a realm is the default, and setting the
 * flag on one theme clears it on the others in the same transaction.
 *
 * <p>Delete: {@code ?revision=} is required. When views use the theme the answer is 409 with the error code
 * {@code IN_USE}, one detail per view (path = view name), {@code usedBy} (the entries of {@code GET /usage}) and
 * {@code count} (docs/packaging.md, "Delete protection"); {@code &force=true} deletes anyway and the views lose their theme (the foreign key
 * sets it to null).
 */
@Path("view-studio/themes")
public class ThemeResource extends ViewStudioResource {

  static final Set<String> CREATE_KEYS = Set.of("name", "displayName", "description", "tokens", "isDefault");
  static final Set<String> UPDATE_KEYS = Set.of("revision", "displayName", "description", "tokens", "isDefault");

  static final String NOT_FOUND = "Theme not found";

  private final ThemeStore themes = new ThemeStore();

  public ThemeResource(ViewStudioService service) {
    super(service);
  }

  /** {@code {"items": [...]}} ordered by name, without tokens, with {@code tokenCount} and {@code usedBy}. */
  @GET
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response list(@QueryParam("q") String q) {
    return run(
        "themes.list",
        call -> {
          String like = LikePatterns.contains(q);
          List<ThemeRow> rows = db().call(c -> themes.list(c, call.realm(), like));
          ObjectNode out = Json.newObject();
          ArrayNode items = out.putArray("items");
          rows.forEach(r -> items.add(Dto.themeSummary(r)));
          return ok(out);
        });
  }

  /** The realm's default theme in the short form {@code {"id", "name", "revision", "tokens"}}, or 204. */
  @GET
  @Path("default")
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response defaultTheme() {
    return run(
        "themes.default",
        call ->
            db().call(c -> themes.findDefault(c, call.realm()))
                .map(t -> ok(Dto.themeShort(t)))
                .orElseGet(ViewStudioResource::noContent));
  }

  @GET
  @Path("by-name/{name}")
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response getByName(@PathParam("name") String name) {
    return run(
        "themes.getByName",
        call -> {
          if (!Names.isThemeOrStateName(name)) {
            throw ApiException.notFound(NOT_FOUND);
          }
          ThemeRow row =
              db().call(c -> themes.findByName(c, call.realm(), name))
                  .orElseThrow(() -> ApiException.notFound(NOT_FOUND));
          return ok(Dto.themeFull(row));
        });
  }

  @GET
  @Path("{id}")
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response get(@PathParam("id") String idText) {
    return run(
        "themes.get",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          ThemeRow row =
              db().call(c -> themes.find(c, call.realm(), id)).orElseThrow(() -> ApiException.notFound(NOT_FOUND));
          return ok(Dto.themeFull(row));
        });
  }

  @POST
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response create(String text) {
    return run(
        "themes.create",
        call -> {
          RequestFields f = new RequestFields(body(text), CREATE_KEYS);
          String name = f.string("name", true);
          String displayName = f.string("displayName", true);
          String description = f.string("description", false);
          JsonNode tokens = f.node("tokens");
          Boolean isDefault = f.bool("isDefault");
          if (name != null && Names.newThemeNameProblem(name) != null) {
            f.add("name", Names.newThemeNameProblem(name));
          }
          checkScalars(f, displayName, description);
          f.addAll(ThemeValidator.validateTokens(tokens, "tokens"));
          f.throwIfAny();
          UUID id = UUID.randomUUID();
          ThemeRow row =
              db().call(
                  c -> {
                    themes.insert(
                        c,
                        new NewTheme(
                            id,
                            call.realm(),
                            name,
                            displayName,
                            emptyToNull(description),
                            Boolean.TRUE.equals(isDefault),
                            tokens != null ? tokens : Json.newObject(),
                            call.username()));
                    return themes.find(c, call.realm(), id).orElseThrow();
                  });
          return created(location(call, "themes", id), Dto.themeFull(row));
        });
  }

  @PUT
  @Path("{id}")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response update(@PathParam("id") String idText, String text) {
    return run(
        "themes.update",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          RequestFields f = new RequestFields(body(text), UPDATE_KEYS);
          Integer revision = f.integer("revision", true);
          String displayName = f.string("displayName", false);
          String description = f.string("description", false);
          JsonNode tokens = f.node("tokens");
          Boolean isDefault = f.bool("isDefault");
          checkScalars(f, displayName, description);
          f.addAll(ThemeValidator.validateTokens(tokens, "tokens"));
          ThemeRow row =
              db().call(
                  c -> {
                    themes.lock(c, call.realm());
                    ThemeRow cur =
                        themes.find(c, call.realm(), id).orElseThrow(() -> ApiException.notFound(NOT_FOUND));
                    f.throwIfAny();
                    Stale.check(cur.revision(), revision);
                    themes.update(
                        c,
                        call.realm(),
                        id,
                        revision,
                        new ThemeChange(
                            displayName != null ? displayName : cur.displayName(),
                            description != null ? emptyToNull(description) : cur.description(),
                            isDefault != null ? isDefault : cur.isDefault(),
                            tokens != null ? tokens : cur.tokens(),
                            call.username()));
                    return themes.find(c, call.realm(), id).orElseThrow();
                  });
          return ok(Dto.themeFull(row));
        });
  }

  /**
   * 204. A stale {@code revision} is checked first (409 {@code CONFLICT}). 409 {@code IN_USE} (docs/packaging.md, "Delete protection") when
   * views use the theme ({@code themeId}, or a widget property that names it), unless {@code force=true}; a forced
   * delete clears {@code themeId} of those views (foreign key) and leaves names in widget properties dangling.
   */
  @DELETE
  @Path("{id}")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response delete(
      @PathParam("id") String idText,
      @QueryParam("revision") String revisionText,
      @QueryParam("force") String forceText) {
    return run(
        "themes.delete",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          int revision = QueryParams.revision(revisionText);
          boolean force = QueryParams.flag(forceText, "force");
          ensureBuiltins(call);
          UsageScan.Result usage =
              db().call(
                  c -> {
                    themes.lock(c, call.realm());
                    ThemeRow cur =
                        themes.find(c, call.realm(), id).orElseThrow(() -> ApiException.notFound(NOT_FOUND));
                    Stale.check(cur.revision(), revision);
                    UsageScan.Result r =
                        UsageScan.usage(c, call.realm(), "theme", cur.name(), UsageScan.Visibility.ALL);
                    if (!r.users().isEmpty() && !force) {
                      return r;
                    }
                    themes.delete(c, call.realm(), id, revision);
                    return null;
                  });
          return usage == null ? noContent() : json(409, inUseBody(usage.users()));
        });
  }

  // ---------------------------------------------------------------------------------------------------------------

  /** The 409 body of a delete of a theme in use (docs/packaging.md, "Delete protection"); detail path = the view name. */
  static ObjectNode inUseBody(List<UsageScan.User> users) {
    return UsageScan.inUseBody("Theme", users, u -> "uses this theme");
  }

  static void checkScalars(RequestFields f, String displayName, String description) {
    if (displayName != null && RequestFields.displayNameProblem(displayName) != null) {
      f.add("displayName", RequestFields.displayNameProblem(displayName));
    }
    if (description != null && RequestFields.descriptionProblem(description) != null) {
      f.add("description", RequestFields.descriptionProblem(description));
    }
  }

  private static String emptyToNull(String s) {
    return s == null || s.isEmpty() ? null : s;
  }
}
