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
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.viewstudio.Limits;
import org.viewstudio.ViewStudioService;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.api.Problems;
import org.viewstudio.store.LibraryStore;
import org.viewstudio.store.Stale;
import org.viewstudio.store.WidgetStore;
import org.viewstudio.store.WidgetStore.DraftChange;
import org.viewstudio.store.WidgetStore.NewWidget;
import org.viewstudio.store.WidgetStore.PublishedText;
import org.viewstudio.store.WidgetStore.WidgetCode;
import org.viewstudio.store.WidgetStore.WidgetRow;
import org.viewstudio.validation.ManifestValidator;
import org.viewstudio.validation.Names;
import org.openremote.model.Constants;

/**
 * Widgets: {@code /api/{realm}/view-studio/widgets} (docs/api.md, Widgets). Reads need R, everything else A. Callers
 * without A never see a widget that was never published, nor any draft.
 */
@Path("view-studio/widgets")
public class WidgetResource extends ViewStudioResource {

  static final Set<String> CREATE_KEYS = Set.of("name", "displayName", "category", "icon", "code", "css", "manifest");
  static final Set<String> DRAFT_KEYS =
      Set.of("revision", "displayName", "category", "icon", "code", "css", "manifest");
  static final Set<String> REVISION_KEYS = Set.of("revision");
  static final Set<String> CLONE_KEYS = Set.of("name", "displayName");
  static final Set<String> STATUSES = Set.of(WidgetStore.DRAFT, WidgetStore.PUBLISHED, WidgetStore.DEPRECATED);

  static final String NOT_FOUND = "Widget not found";
  static final String BUILTIN_READ_ONLY = "Built-in widgets are read only; clone it";
  static final String DEFAULT_CATEGORY = "General";

  private final WidgetStore widgets = new WidgetStore();
  private final LibraryStore libraries = new LibraryStore();

  public WidgetResource(ViewStudioService service) {
    super(service);
  }

  @GET
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response list(
      @QueryParam("status") String status, @QueryParam("category") String category, @QueryParam("q") String q) {
    return run(
        "widgets.list",
        call -> {
          String st = blankToNull(status);
          if (st != null && !STATUSES.contains(st)) {
            throw ApiException.validation(
                "Request is invalid", "status", "must be one of DRAFT, PUBLISHED, DEPRECATED");
          }
          String cat = blankToNull(category);
          String like = LikePatterns.contains(q);
          boolean admin = call.caller().canWriteWidgets();
          ensureBuiltins(call);
          List<WidgetRow> rows = db().call(c -> widgets.list(c, call.realm(), admin, st, cat, like));
          ArrayNode out = Json.newArray();
          rows.forEach(r -> out.add(Dto.widgetSummary(r)));
          return ok(out);
        });
  }

  @POST
  @RolesAllowed({Constants.WRITE_ADMIN_ROLE})
  public Response create(String text) {
    return run(
        "widgets.create",
        call -> {
          RequestFields f = new RequestFields(body(text), CREATE_KEYS);
          String name = f.string("name", true);
          String displayName = f.string("displayName", true);
          String category = f.string("category", false);
          String icon = f.string("icon", false);
          String code = f.string("code", true);
          String css = f.string("css", false);
          JsonNode manifest = f.node("manifest");
          checkSizes(code, css, manifest);
          if (name != null && !Names.isWidgetName(name)) {
            f.add("name", "must match " + Names.WIDGET_NAME.pattern());
          }
          checkRowFields(f, displayName, category, icon);
          f.addAll(ManifestValidator.validate(manifest, Names.isWidgetName(name) ? name : null));
          f.throwIfAny();

          UUID id = UUID.randomUUID();
          NewWidget w =
              new NewWidget(
                  id,
                  call.realm(),
                  name,
                  displayName,
                  category != null ? category : manifestText(manifest, "category", DEFAULT_CATEGORY),
                  icon != null ? icon : manifestText(manifest, "icon", null),
                  ManifestValidator.isContainer(manifest),
                  code,
                  css == null ? "" : css,
                  manifest,
                  call.username());
          WidgetRow row =
              db().call(
                  c -> {
                    widgets.insert(c, w);
                    return widgets.find(c, call.realm(), id, true).orElseThrow();
                  });
          return created(location(call, "widgets", id), Dto.widgetFull(row, true));
        });
  }

  @GET
  @Path("{id}")
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response get(@PathParam("id") String idText) {
    return run(
        "widgets.get",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          boolean admin = call.caller().canWriteWidgets();
          ensureBuiltins(call);
          WidgetRow row =
              db().call(c -> widgets.find(c, call.realm(), id, admin))
                  .filter(w -> admin || w.version() > 0)
                  .orElseThrow(() -> ApiException.notFound(NOT_FOUND));
          return ok(Dto.widgetFull(row, admin));
        });
  }

  @GET
  @Path("{id}/module.js")
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response module(@PathParam("id") String idText, @HeaderParam("If-None-Match") String ifNoneMatch) {
    return run("widgets.module", call -> published(call, idText, ifNoneMatch, false));
  }

  @GET
  @Path("{id}/style.css")
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response style(@PathParam("id") String idText, @HeaderParam("If-None-Match") String ifNoneMatch) {
    return run("widgets.style", call -> published(call, idText, ifNoneMatch, true));
  }

  /**
   * Published code or CSS with {@code ETag: "<id>-<version>"}. The version is read first, so a matching
   * {@code If-None-Match} answers 304 without reading the code. Deprecated widgets stay served (docs/api.md, Widgets).
   */
  private Response published(Call call, String idText, String ifNoneMatch, boolean css) {
    UUID id = Ids.require(idText, NOT_FOUND);
    int version = db().call(c -> widgets.version(c, call.realm(), id)).orElse(0);
    if (version <= 0) {
      throw ApiException.notFound("Widget not found or never published");
    }
    String etag = HttpCaching.strong(id + "-" + version);
    if (HttpCaching.matches(ifNoneMatch, etag)) {
      return Response.notModified().header("ETag", etag).header("Cache-Control", "private, no-cache").build();
    }
    PublishedText t =
        db().call(c -> widgets.published(c, call.realm(), id, css))
            .orElseThrow(() -> ApiException.notFound("Widget not found or never published"));
    return Response.ok(t.text().getBytes(StandardCharsets.UTF_8))
        .type(css ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8")
        .header("ETag", HttpCaching.strong(id + "-" + t.version()))
        .header("Cache-Control", "private, no-cache")
        .header("X-Content-Type-Options", "nosniff")
        .build();
  }

  @PUT
  @Path("{id}/draft")
  @RolesAllowed({Constants.WRITE_ADMIN_ROLE})
  public Response saveDraft(@PathParam("id") String idText, String text) {
    return run(
        "widgets.saveDraft",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          RequestFields f = new RequestFields(body(text), DRAFT_KEYS);
          Integer revision = f.integer("revision", true);
          String displayName = f.string("displayName", false);
          String category = f.string("category", false);
          String icon = f.string("icon", false);
          String code = f.string("code", false);
          String css = f.string("css", false);
          JsonNode manifest = f.node("manifest");
          checkSizes(code, css, manifest);
          checkRowFields(f, displayName, category, icon);
          WidgetRow row =
              db().call(
                  c -> {
                    WidgetRow cur =
                        widgets.find(c, call.realm(), id, true).orElseThrow(() -> ApiException.notFound(NOT_FOUND));
                    rejectBuiltin(cur);
                    if (manifest != null) {
                      f.addAll(ManifestValidator.validate(manifest, cur.name()));
                    }
                    f.throwIfAny();
                    Stale.check(cur.revision(), revision);
                    JsonNode effective = manifest != null ? manifest : draftManifest(cur);
                    // is_container follows the draft until the first publish, then the published manifest.
                    boolean isContainer =
                        cur.version() == 0 ? ManifestValidator.isContainer(effective) : cur.isContainer();
                    widgets.updateDraft(
                        c,
                        call.realm(),
                        id,
                        revision,
                        new DraftChange(displayName, category, icon, code, css, manifest, isContainer, call.username()));
                    return widgets.find(c, call.realm(), id, true).orElseThrow();
                  });
          return ok(Dto.widgetFull(row, true));
        });
  }

  @POST
  @Path("{id}/publish")
  @RolesAllowed({Constants.WRITE_ADMIN_ROLE})
  public Response publish(@PathParam("id") String idText, String text) {
    return run(
        "widgets.publish",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          int revision = revision(text);
          WidgetRow row =
              db().call(
                  c -> {
                    // The library lock keeps the import map stable until commit, so a library cannot be deleted
                    // between the dependency check here and the commit of the new dependencies.
                    libraries.lock(c, call.realm());
                    WidgetRow cur =
                        widgets.find(c, call.realm(), id, true).orElseThrow(() -> ApiException.notFound(NOT_FOUND));
                    rejectBuiltin(cur);
                    Stale.check(cur.revision(), revision);
                    WidgetCode draft = cur.draft();
                    if (draft == null) {
                      throw ApiException.validation("Widget cannot be published", "code", "the widget has no draft");
                    }
                    checkSizes(draft.code(), draft.css(), draft.manifest());
                    Problems p = new Problems("");
                    ManifestValidator.validate(draft.manifest(), cur.name()).forEach(d -> p.add(d.path(), d.message()));
                    ImportMaps.ImportMap map =
                        ImportMaps.build(call.realm(), WidgetLibraryResource.refs(libraries.list(c, call.realm())));
                    WidgetPublishing.Outcome outcome = WidgetPublishing.check(draft.code(), map);
                    outcome.problems().forEach(d -> p.add(d.path(), d.message()));
                    p.throwIfAny("Widget cannot be published");
                    widgets.publish(
                        c,
                        call.realm(),
                        id,
                        revision,
                        outcome.dependencies(),
                        ManifestValidator.isContainer(draft.manifest()),
                        call.username());
                    return widgets.find(c, call.realm(), id, true).orElseThrow();
                  });
          return ok(Dto.widgetFull(row, true));
        });
  }

  @POST
  @Path("{id}/deprecate")
  @RolesAllowed({Constants.WRITE_ADMIN_ROLE})
  public Response deprecate(@PathParam("id") String idText, String text) {
    return run(
        "widgets.deprecate",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          int revision = revision(text);
          WidgetRow row =
              db().call(
                  c -> {
                    rejectBuiltin(
                        widgets.find(c, call.realm(), id, false).orElseThrow(() -> ApiException.notFound(NOT_FOUND)));
                    widgets.deprecate(c, call.realm(), id, revision, call.username());
                    return widgets.find(c, call.realm(), id, true).orElseThrow();
                  });
          return ok(Dto.widgetFull(row, true));
        });
  }

  @POST
  @Path("{id}/clone")
  @RolesAllowed({Constants.WRITE_ADMIN_ROLE})
  public Response cloneWidget(@PathParam("id") String idText, String text) {
    return run(
        "widgets.clone",
        call -> {
          UUID sourceId = Ids.require(idText, NOT_FOUND);
          RequestFields f = new RequestFields(body(text), CLONE_KEYS);
          String name = f.string("name", true);
          String displayName = f.string("displayName", false);
          if (name != null && !Names.isWidgetName(name)) {
            f.add("name", "must match " + Names.WIDGET_NAME.pattern());
          }
          checkRowFields(f, displayName, null, null);
          f.throwIfAny();
          UUID id = UUID.randomUUID();
          WidgetRow row =
              db().call(
                  c -> {
                    WidgetRow src =
                        widgets.find(c, call.realm(), sourceId, true)
                            .orElseThrow(() -> ApiException.notFound(NOT_FOUND));
                    WidgetCode from = src.draft() != null ? src.draft() : src.published();
                    if (from == null || from.manifest() == null || !from.manifest().isObject()) {
                      throw ApiException.validation("Widget cannot be cloned", "code", "the widget has no code");
                    }
                    ObjectNode manifest = cloneManifest((ObjectNode) from.manifest(), name, displayName);
                    widgets.insert(
                        c,
                        new NewWidget(
                            id,
                            call.realm(),
                            name,
                            displayName != null ? displayName : src.displayName(),
                            src.category(),
                            src.icon(),
                            ManifestValidator.isContainer(manifest),
                            from.code(),
                            from.css() == null ? "" : from.css(),
                            manifest,
                            call.username()));
                    return widgets.find(c, call.realm(), id, true).orElseThrow();
                  });
          return created(location(call, "widgets", id), Dto.widgetFull(row, true));
        });
  }

  /**
   * 204. Built-in widgets are never deleted (409 {@code CONFLICT}). 409 {@code IN_USE} (docs/packaging.md, "Delete protection") when views
   * use the widget, unless {@code force=true}; the views then keep the dangling type name.
   */
  @DELETE
  @Path("{id}")
  @RolesAllowed({Constants.WRITE_ADMIN_ROLE})
  public Response delete(@PathParam("id") String idText, @QueryParam("force") String forceText) {
    return run(
        "widgets.delete",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          boolean force = QueryParams.flag(forceText, "force");
          UsageScan.Result usage =
              db().call(
                  c -> {
                    WidgetRow cur =
                        widgets.find(c, call.realm(), id, false).orElseThrow(() -> ApiException.notFound(NOT_FOUND));
                    rejectBuiltin(cur);
                    UsageScan.Result r =
                        UsageScan.usage(c, call.realm(), "widget", cur.name(), UsageScan.Visibility.ALL);
                    if (!r.users().isEmpty() && !force) {
                      return r;
                    }
                    if (!widgets.delete(c, call.realm(), id)) {
                      throw ApiException.notFound(NOT_FOUND);
                    }
                    return null;
                  });
          if (usage != null) {
            return json(
                409,
                UsageScan.inUseBody(
                    "Widget", usage.users(), u -> "uses widget " + usage.ref() + " in its content"));
          }
          return noContent();
        });
  }

  // ---------------------------------------------------------------------------------------------------------------

  /**
   * 409 {@code CONFLICT} for a built-in widget: draft save, publish, deprecate and delete are refused (docs/api.md,
   * Built-in widgets); clone gives an editable copy. Detail path: the widget name.
   */
  static void rejectBuiltin(WidgetRow row) {
    if (row.isBuiltin()) {
      throw ApiException.conflict(
          BUILTIN_READ_ONLY,
          List.of(new ApiException.Detail(row.name(), "is a built-in widget; clone it to change it")));
    }
  }

  /**
   * The manifest of a clone: a copy of the source manifest with {@code name} set to the clone's name and, when the
   * clone request gives a {@code displayName}, {@code displayName} set to it. The row, the manifest and the manifest
   * block the Widget Studio regenerates on the first save then agree (the Studio's save takes the row's display name
   * from the manifest, so a manifest that kept the source's display name would turn the row back to it).
   */
  static ObjectNode cloneManifest(ObjectNode source, String name, String displayName) {
    ObjectNode manifest = source.deepCopy();
    manifest.put("name", name);
    if (displayName != null) {
      manifest.put("displayName", displayName);
    }
    return manifest;
  }

  /** Reads a body of the form {@code {"revision": n}}. */
  static int revision(String text) {
    RequestFields f = new RequestFields(body(text), REVISION_KEYS);
    Integer revision = f.integer("revision", true);
    f.throwIfAny();
    return revision;
  }

  /** 413 for code, CSS or manifest over their limits. */
  static void checkSizes(String code, String css, JsonNode manifest) {
    checkSize("code", code, Limits.WIDGET_CODE_BYTES);
    checkSize("css", css, Limits.WIDGET_CSS_BYTES);
    ManifestValidator.checkSize(manifest);
  }

  static void checkSize(String field, String value, int limit) {
    if (value == null || value.length() * 3L <= limit) {
      return; // a UTF-16 unit is at most 3 UTF-8 bytes
    }
    if (value.length() > limit || value.getBytes(StandardCharsets.UTF_8).length > limit) {
      throw ApiException.tooLarge(
          "Request is too large", List.of(new ApiException.Detail(field, "more than " + limit + " bytes")));
    }
  }

  /** Row level fields of create, draft save and clone. */
  static void checkRowFields(RequestFields f, String displayName, String category, String icon) {
    if (displayName != null && RequestFields.displayNameProblem(displayName) != null) {
      f.add("displayName", RequestFields.displayNameProblem(displayName));
    }
    if (category != null && RequestFields.categoryProblem(category) != null) {
      f.add("category", RequestFields.categoryProblem(category));
    }
    if (icon != null && !Names.isIcon(icon)) {
      f.add("icon", "must match " + Names.ICON.pattern());
    }
  }

  /** A string member of a valid manifest, or the fallback. */
  static String manifestText(JsonNode manifest, String key, String fallback) {
    JsonNode v = manifest == null ? null : manifest.get(key);
    return v != null && v.isTextual() ? v.textValue() : fallback;
  }

  private static JsonNode draftManifest(WidgetRow row) {
    return Optional.ofNullable(row.draft()).map(WidgetCode::manifest).orElse(null);
  }
}
