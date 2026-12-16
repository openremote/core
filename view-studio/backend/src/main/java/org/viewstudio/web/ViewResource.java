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
import jakarta.annotation.security.RolesAllowed;
import jakarta.ws.rs.DELETE;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.PUT;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.PathParam;
import jakarta.ws.rs.QueryParam;
import jakarta.ws.rs.core.Response;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.viewstudio.ViewStudioService;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.api.Problems;
import org.viewstudio.store.ViewStore;
import org.viewstudio.store.ViewStore.ViewChange;
import org.viewstudio.store.ViewStore.ViewRow;
import org.viewstudio.store.ViewStore.LayoutInfo;
import org.viewstudio.store.ViewStore.NewView;
import org.viewstudio.store.Stale;
import org.viewstudio.store.ThemeStore;
import org.viewstudio.store.ThemeStore.ThemeRow;
import org.viewstudio.store.WidgetStore;
import org.viewstudio.store.WidgetStore.WidgetFacts;
import org.viewstudio.validation.ContentValidator;
import org.viewstudio.validation.Names;
import org.viewstudio.validation.ParametersValidator;
import org.viewstudio.validation.ViewPublishChecks;
import org.openremote.model.Constants;

/**
 * Views: {@code /api/{realm}/view-studio/views} (docs/api.md, Views). Reads need R, writes W. A view has one
 * content: create stores it with status {@code DRAFT} and version 0, update changes it (status and version stay),
 * publish runs the publish checks on it, sets status {@code PUBLISHED} and increments the version. Callers without
 * W only see views with status {@code PUBLISHED}; a {@code DRAFT} answers them 404.
 *
 * <p>Themes (docs/presentation.md, "Themes"): {@code themeId} names a theme of the realm ({@code ""} clears it on update); both
 * runtime reads add the theme in its short form.
 *
 * <p>Layout rules: {@code layoutViewId} must name a view of the same realm with type {@code LAYOUT}, not the
 * view itself (docs/api.md, Views) and not a view whose own layout chain leads back to it (no cycles). A view of type
 * {@code LAYOUT} or {@code DIALOG} cannot have a {@code layoutViewId} (docs/navigation.md, "Layouts and the view slot": layouts do not nest). A view
 * that is the layout of others cannot change its type away from {@code LAYOUT} (409, details path = the dependent view
 * names). A view in use (layout, navigation target, menu link) is only deleted with {@code force=true} (409
 * {@code IN_USE} otherwise, docs/packaging.md, "Delete protection").
 */
@Path("view-studio/views")
public class ViewResource extends ViewStudioResource {

  public static final String PAGE = "PAGE";
  public static final String LAYOUT = "LAYOUT";
  public static final String DIALOG = "DIALOG";

  static final Set<String> CREATE_KEYS =
      Set.of(
          "name",
          "displayName",
          "description",
          "viewType",
          "layoutViewId",
          "useLayoutTheme",
          "themeId",
          "parameters",
          "content");
  static final Set<String> UPDATE_KEYS =
      Set.of(
          "revision",
          "displayName",
          "description",
          "viewType",
          "layoutViewId",
          "useLayoutTheme",
          "themeId",
          "parameters",
          "content");
  static final Set<String> CLONE_KEYS = Set.of("name", "displayName");
  static final Set<String> TYPES = Set.of(PAGE, LAYOUT, DIALOG);
  static final Set<String> STATUSES = Set.of(ViewStore.DRAFT, ViewStore.PUBLISHED);

  static final String NOT_FOUND = "View not found";
  static final String LAYOUT_FIELD = "layoutViewId";
  static final String THEME_FIELD = "themeId";
  /** Longest layout chain followed by the cycle check. */
  static final int MAX_LAYOUT_CHAIN = 32;

  private final ViewStore views = new ViewStore();
  private final WidgetStore widgets = new WidgetStore();
  private final ThemeStore themes = new ThemeStore();

  public ViewResource(ViewStudioService service) {
    super(service);
  }

  @GET
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response list(
      @QueryParam("type") String type, @QueryParam("status") String status, @QueryParam("q") String q) {
    return run(
        "views.list",
        call -> {
          String t = blankToNull(type);
          String st = blankToNull(status);
          Problems p = new Problems("");
          if (t != null && !TYPES.contains(t)) {
            p.add("type", "must be one of PAGE, LAYOUT, DIALOG");
          }
          if (st != null && !STATUSES.contains(st)) {
            p.add("status", "must be one of DRAFT, PUBLISHED");
          }
          p.throwIfAny("Request is invalid");
          String like = LikePatterns.contains(q);
          boolean writer = call.caller().canWriteViews();
          // Without W only status PUBLISHED is listed; a status=DRAFT filter then simply finds nothing.
          List<ViewRow> rows = db().call(c -> views.list(c, call.realm(), writer, t, st, like));
          ArrayNode out = Json.newArray();
          rows.forEach(r -> out.add(Dto.viewSummary(r)));
          return ok(out);
        });
  }

  @POST
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response create(String text) {
    return run(
        "views.create",
        call -> {
          RequestFields f = new RequestFields(body(text), CREATE_KEYS);
          String name = f.string("name", true);
          String displayName = f.string("displayName", true);
          String description = f.string("description", false);
          String type = f.string("viewType", false);
          String layout = f.string(LAYOUT_FIELD, false);
          Boolean useLayoutTheme = f.bool("useLayoutTheme");
          String theme = f.string(THEME_FIELD, false);
          JsonNode parameters = f.node("parameters");
          JsonNode content = f.node("content");
          ContentValidator.checkSize(content);
          if (name != null && Names.newViewNameProblem(name) != null) {
            f.add("name", Names.newViewNameProblem(name));
          }
          checkScalars(f, displayName, description, type);
          f.addAll(ParametersValidator.validate(parameters));
          JsonNode document = content != null ? content : ContentValidator.emptyDocument();
          f.addAll(ContentValidator.validate(document, call.realm(), ParametersValidator.names(parameters)).problems());
          UUID layoutId = layoutId(f, layout);
          if (layoutId != null && layoutTypeProblem(type != null ? type : PAGE) != null) {
            f.add(LAYOUT_FIELD, layoutTypeProblem(type));
          }
          UUID themeId = themeId(f, theme);
          f.throwIfAny();

          UUID id = UUID.randomUUID();
          ViewRow row =
              db().call(
                  c -> {
                    if (layoutId != null) {
                      requireValidLayout(c, call.realm(), id, layoutId);
                    }
                    if (themeId != null) {
                      requireTheme(c, call.realm(), themeId);
                    }
                    views.insert(
                        c,
                        new NewView(
                            id,
                            call.realm(),
                            name,
                            displayName,
                            emptyToNull(description),
                            type != null ? type : PAGE,
                            layoutId,
                            useLayoutTheme == null || useLayoutTheme,
                            themeId,
                            null,
                            parameters != null ? parameters : Json.newObject(),
                            document,
                            call.username()));
                    return views.find(c, call.realm(), id).orElseThrow();
                  });
          return created(location(call, "views", id), Dto.viewFull(row));
        });
  }

  /** One view with its content. Without W a view with status {@code DRAFT} answers 404 like an unknown id. */
  @GET
  @Path("{id}")
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response get(@PathParam("id") String idText) {
    return run(
        "views.get",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          boolean writer = call.caller().canWriteViews();
          ViewRow row =
              db().call(c -> views.find(c, call.realm(), id))
                  .filter(m -> writer || ViewStore.PUBLISHED.equals(m.status()))
                  .orElseThrow(() -> ApiException.notFound(NOT_FOUND));
          return ok(Dto.viewFull(row));
        });
  }

  /**
   * The runtime read by name (docs/navigation.md, "Layouts and the view slot"): the full view as {@code GET /views/{id}} answers it, plus
   * {@code layout: {"id", "name"}} when the view names a layout, so that the runtime knows the layout's name without
   * W. Visibility as for {@code GET /views/{id}}: without W a {@code DRAFT} view answers 404 like an unknown name.
   * The layout's id and name are given whatever the layout's status.
   */
  @GET
  @Path("by-name/{name}/runtime")
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response runtime(@PathParam("name") String name) {
    return run(
        "views.runtime",
        call -> {
          if (!Names.isViewName(name)) {
            throw ApiException.notFound(NOT_FOUND);
          }
          boolean writer = call.caller().canWriteViews();
          JsonNode body =
              db().call(
                  c ->
                      runtimeBody(
                          c,
                          call.realm(),
                          views.findByName(c, call.realm(), name)
                              .filter(m -> writer || ViewStore.PUBLISHED.equals(m.status()))
                              .orElseThrow(() -> ApiException.notFound(NOT_FOUND))));
          return ok(body);
        });
  }

  /** The runtime read by id: the same body and visibility as the read by name. */
  @GET
  @Path("{id}/runtime")
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response runtimeById(@PathParam("id") String idText) {
    return run(
        "views.runtimeById",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          boolean writer = call.caller().canWriteViews();
          JsonNode body =
              db().call(
                  c ->
                      runtimeBody(
                          c,
                          call.realm(),
                          views.find(c, call.realm(), id)
                              .filter(m -> writer || ViewStore.PUBLISHED.equals(m.status()))
                              .orElseThrow(() -> ApiException.notFound(NOT_FOUND))));
          return ok(body);
        });
  }

  /**
   * The body of both runtime reads: the full view, its layout's id and name (whatever the layout's status) and its
   * theme in the short form (docs/presentation.md, "Themes").
   */
  private JsonNode runtimeBody(Connection c, String realm, ViewRow row) throws SQLException {
    LayoutInfo layout =
        row.layoutViewId() == null ? null : views.layoutInfo(c, realm, row.layoutViewId()).orElse(null);
    ThemeRow theme = row.themeId() == null ? null : themes.find(c, realm, row.themeId()).orElse(null);
    return Dto.viewRuntime(row, layout, theme);
  }

  @PUT
  @Path("{id}")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response update(@PathParam("id") String idText, String text) {
    return run(
        "views.update",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          RequestFields f = new RequestFields(body(text), UPDATE_KEYS);
          Integer revision = f.integer("revision", true);
          String displayName = f.string("displayName", false);
          String description = f.string("description", false);
          String type = f.string("viewType", false);
          String layout = f.string(LAYOUT_FIELD, false);
          Boolean useLayoutTheme = f.bool("useLayoutTheme");
          String theme = f.string(THEME_FIELD, false);
          JsonNode parameters = f.node("parameters");
          JsonNode content = f.node("content");
          ContentValidator.checkSize(content);
          checkScalars(f, displayName, description, type);
          if (parameters != null) {
            f.addAll(ParametersValidator.validate(parameters));
          }
          UUID layoutId = layoutId(f, layout);
          UUID themeId = themeId(f, theme);
          ViewRow row =
              db().call(
                  c -> {
                    ViewRow cur =
                        views.find(c, call.realm(), id).orElseThrow(() -> ApiException.notFound(NOT_FOUND));
                    if (content != null || parameters != null) {
                      // Validate the document that will be stored against the parameters that will be stored.
                      JsonNode params = parameters != null ? parameters : cur.parameters();
                      JsonNode document = content != null ? content : cur.content();
                      f.addAll(
                          ContentValidator.validate(document, call.realm(), ParametersValidator.names(params))
                              .problems());
                    }
                    String newType = type != null ? type : cur.viewType();
                    UUID newLayout = layout == null ? cur.layoutViewId() : layoutId;
                    if (newLayout != null && layoutTypeProblem(newType) != null) {
                      f.add(LAYOUT_FIELD, layoutTypeProblem(newType));
                    }
                    f.throwIfAny();
                    Stale.check(cur.revision(), revision);
                    if (layoutId != null) {
                      requireValidLayout(c, call.realm(), id, layoutId);
                    }
                    if (themeId != null) {
                      requireTheme(c, call.realm(), themeId);
                    }
                    if (LAYOUT.equals(cur.viewType()) && !LAYOUT.equals(newType)) {
                      requireNoDependents(c, call.realm(), id, "View is the layout of other views");
                    }
                    views.update(
                        c,
                        call.realm(),
                        id,
                        revision,
                        new ViewChange(
                            displayName != null ? displayName : cur.displayName(),
                            description != null ? emptyToNull(description) : cur.description(),
                            newType,
                            newLayout,
                            useLayoutTheme != null ? useLayoutTheme : cur.useLayoutTheme(),
                            theme == null ? cur.themeId() : themeId,
                            parameters,
                            content,
                            call.username()));
                    return views.find(c, call.realm(), id).orElseThrow();
                  });
          return ok(Dto.viewFull(row));
        });
  }

  @POST
  @Path("{id}/publish")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response publish(@PathParam("id") String idText, String text) {
    return run(
        "views.publish",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          int revision = WidgetResource.revision(text);
          ensureBuiltins(call);
          ViewRow row =
              db().call(
                  c -> {
                    ViewRow cur =
                        views.find(c, call.realm(), id).orElseThrow(() -> ApiException.notFound(NOT_FOUND));
                    Stale.check(cur.revision(), revision);
                    JsonNode content = cur.content();
                    ContentValidator.checkSize(content);
                    Problems p = new Problems("");
                    ViewPublishChecks.problems(
                            call.realm(), cur.viewType(), cur.parameters(), content, publishLookup(c, call.realm()))
                        .forEach(d -> p.add(d.path(), d.message()));
                    if (cur.layoutViewId() != null) {
                      String problem = layoutTypeProblem(cur.viewType());
                      if (problem == null) {
                        problem = layoutProblem(c, call.realm(), id, cur.layoutViewId());
                      }
                      if (problem != null) {
                        p.add(LAYOUT_FIELD, problem);
                      }
                    }
                    p.throwIfAny("View cannot be published");
                    views.publish(c, call.realm(), id, revision, call.username());
                    return views.find(c, call.realm(), id).orElseThrow();
                  });
          return ok(Dto.viewFull(row));
        });
  }

  @POST
  @Path("{id}/clone")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response cloneView(@PathParam("id") String idText, String text) {
    return run(
        "views.clone",
        call -> {
          UUID sourceId = Ids.require(idText, NOT_FOUND);
          RequestFields f = new RequestFields(body(text), CLONE_KEYS);
          String name = f.string("name", true);
          String displayName = f.string("displayName", false);
          if (name != null && Names.newViewNameProblem(name) != null) {
            f.add("name", Names.newViewNameProblem(name));
          }
          checkScalars(f, displayName, null, null);
          f.throwIfAny();
          UUID id = UUID.randomUUID();
          ViewRow row =
              db().call(
                  c -> {
                    ViewRow src =
                        views.find(c, call.realm(), sourceId).orElseThrow(() -> ApiException.notFound(NOT_FOUND));
                    views.insert(
                        c,
                        new NewView(
                            id,
                            call.realm(),
                            name,
                            displayName != null ? displayName : src.displayName(),
                            src.description(),
                            src.viewType(),
                            layoutTypeProblem(src.viewType()) == null ? src.layoutViewId() : null,
                            src.useLayoutTheme(),
                            src.themeId(),
                            src.localizationTableId(),
                            src.parameters() != null ? src.parameters() : Json.newObject(),
                            src.content() != null ? src.content() : ContentValidator.emptyDocument(),
                            call.username()));
                    return views.find(c, call.realm(), id).orElseThrow();
                  });
          return created(location(call, "views", id), Dto.viewFull(row));
        });
  }

  /**
   * 204. 409 {@code IN_USE} (docs/packaging.md, "Delete protection") when other views use it (as their layout or as a navigation target) or
   * menus link to it, unless {@code force=true}; a forced delete clears {@code layoutViewId} of the pages that used it
   * as their layout (foreign key) and leaves the other references dangling by name.
   */
  @DELETE
  @Path("{id}")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response delete(@PathParam("id") String idText, @QueryParam("force") String forceText) {
    return run(
        "views.delete",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          boolean force = QueryParams.flag(forceText, "force");
          ensureBuiltins(call);
          UsageScan.Result usage =
              db().call(
                  c -> {
                    LayoutInfo cur =
                        views.layoutInfo(c, call.realm(), id).orElseThrow(() -> ApiException.notFound(NOT_FOUND));
                    UsageScan.Result r =
                        UsageScan.usage(c, call.realm(), "view", cur.name(), UsageScan.Visibility.ALL);
                    if (!r.users().isEmpty() && !force) {
                      return r;
                    }
                    if (!views.delete(c, call.realm(), id)) {
                      throw ApiException.notFound(NOT_FOUND);
                    }
                    return null;
                  });
          if (usage != null) {
            return json(409, UsageScan.inUseBody("View", usage.users(), ViewResource::inUseMessage));
          }
          return noContent();
        });
  }

  static String inUseMessage(UsageScan.User u) {
    if ("menu".equals(u.kind())) {
      return "links to this view";
    }
    return "layout".equals(u.role()) ? "uses this view as its layout" : "navigates to this view";
  }

  /** What the publish checks read of the realm: widget facts and the parameters of {@code NAVIGATE} targets. */
  private ViewPublishChecks.Lookup publishLookup(Connection c, String realm) {
    return new ViewPublishChecks.Lookup() {
      @Override
      public Map<String, ContentValidator.WidgetInfo> widgets(Set<String> names) throws SQLException {
        Map<String, ContentValidator.WidgetInfo> out = new HashMap<>();
        widgets.facts(c, realm, names).forEach((n, f) -> out.put(n, widgetInfo(f)));
        return out;
      }

      @Override
      public Map<String, JsonNode> viewParameters(Set<String> names) throws SQLException {
        return views.parametersByName(c, realm, names);
      }
    };
  }

  // ---------------------------------------------------------------------------------------------------------------

  private static void checkScalars(RequestFields f, String displayName, String description, String type) {
    if (displayName != null && RequestFields.displayNameProblem(displayName) != null) {
      f.add("displayName", RequestFields.displayNameProblem(displayName));
    }
    if (description != null && RequestFields.descriptionProblem(description) != null) {
      f.add("description", RequestFields.descriptionProblem(description));
    }
    if (type != null && !TYPES.contains(type)) {
      f.add("viewType", "must be one of PAGE, LAYOUT, DIALOG");
    }
  }

  /**
   * Null if a view of this type may name a layout, else the problem: layouts and dialogs do not have one
   * (docs/navigation.md, "Layouts and the view slot", layouts do not nest).
   */
  static String layoutTypeProblem(String viewType) {
    if (LAYOUT.equals(viewType) || DIALOG.equals(viewType)) {
      return "a view of type " + viewType + " cannot have a layout";
    }
    return null;
  }

  /**
   * The layout id of a request: null for absent or {@code ""} (which clears it on update); a value that is not a
   * UUID cannot name a view of this realm and is reported like an unknown one.
   */
  private static UUID layoutId(RequestFields f, String layout) {
    if (layout == null || layout.isEmpty()) {
      return null;
    }
    Optional<UUID> id = Ids.parse(layout);
    if (id.isEmpty()) {
      f.add(LAYOUT_FIELD, "unknown view " + layout.substring(0, Math.min(layout.length(), 64)));
      return null;
    }
    return id.get();
  }

  /**
   * The theme id of a request: null for absent or {@code ""} (which clears it on update); a value that is not a UUID
   * cannot name a theme of this realm and is reported like an unknown one.
   */
  private static UUID themeId(RequestFields f, String theme) {
    if (theme == null || theme.isEmpty()) {
      return null;
    }
    Optional<UUID> id = Ids.parse(theme);
    if (id.isEmpty()) {
      f.add(THEME_FIELD, "unknown theme " + theme.substring(0, Math.min(theme.length(), 64)));
      return null;
    }
    return id.get();
  }

  /** 400 (path {@code themeId}) unless the theme exists in the realm; the row stays locked FOR SHARE until commit. */
  private void requireTheme(Connection c, String realm, UUID themeId) throws SQLException {
    if (!themes.existsForShare(c, realm, themeId)) {
      throw ApiException.validation("Request is invalid", THEME_FIELD, "unknown theme " + themeId);
    }
  }

  private void requireValidLayout(Connection c, String realm, UUID self, UUID layout) throws SQLException {
    String problem = layoutProblem(c, realm, self, layout);
    if (problem != null) {
      throw ApiException.validation("Request is invalid", LAYOUT_FIELD, problem);
    }
  }

  /** Null if {@code layout} may be the layout of {@code self}, else the problem. */
  private String layoutProblem(Connection c, String realm, UUID self, UUID layout) throws SQLException {
    if (layout.equals(self)) {
      return "must not be the view itself";
    }
    Optional<LayoutInfo> info = views.layoutInfo(c, realm, layout);
    if (info.isEmpty()) {
      return "unknown view " + layout;
    }
    if (!LAYOUT.equals(info.get().viewType())) {
      return "must be a view of type LAYOUT";
    }
    UUID next = info.get().layoutViewId();
    for (int hops = 0; next != null && hops < MAX_LAYOUT_CHAIN; hops++) {
      if (next.equals(self)) {
        return "would create a cycle of layouts";
      }
      next = views.layoutInfo(c, realm, next).map(LayoutInfo::layoutViewId).orElse(null);
    }
    return null;
  }

  private void requireNoDependents(Connection c, String realm, UUID id, String message) throws SQLException {
    List<String> pages = views.namesWithLayout(c, realm, id);
    if (!pages.isEmpty()) {
      throw ApiException.conflict(
          message, pages.stream().map(n -> new ApiException.Detail(n, "uses this view as its layout")).toList());
    }
  }

  static ContentValidator.WidgetInfo widgetInfo(WidgetFacts f) {
    if (f == null) {
      return ContentValidator.WidgetInfo.MISSING;
    }
    return new ContentValidator.WidgetInfo(
        true, f.version() > 0, WidgetStore.DEPRECATED.equals(f.status()), f.isContainer());
  }

  private static String emptyToNull(String s) {
    return s == null || s.isEmpty() ? null : s;
  }
}
