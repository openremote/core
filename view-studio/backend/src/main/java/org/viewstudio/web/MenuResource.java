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
import java.sql.Connection;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.viewstudio.ViewStudioService;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.api.Problems;
import org.viewstudio.store.MenuStore;
import org.viewstudio.store.MenuStore.MenuChange;
import org.viewstudio.store.MenuStore.MenuRow;
import org.viewstudio.store.MenuStore.NewMenu;
import org.viewstudio.store.PackagingStore;
import org.viewstudio.store.Stale;
import org.viewstudio.store.ViewStore;
import org.viewstudio.validation.LibraryFiles;
import org.viewstudio.validation.MenuValidator;
import org.viewstudio.validation.Names;
import org.openremote.model.Constants;

/**
 * Menus: {@code /api/{realm}/view-studio/menus} (docs/navigation.md, "Menus", docs/api.md Menus). The stored documents (with
 * {@code allowedRoles}) are only served to W; {@code GET /menus/{name}/effective} (R) answers the menu as the caller
 * may see it, {@code POST /menus/{id}/preview} (W) the same for a given role set, both through
 * {@link EffectiveMenus#resolve}.
 *
 * <p>The caller's roles for {@code effective} come from the same platform context as the R/W/A check of
 * {@link ViewStudioResource#run} ({@link Roles}): {@code hasResourceRole(role, "openremote")} (client roles of client
 * {@code openremote}), {@code hasRealmRole(role)} (realm roles) and {@code isSuperUser()} (authenticated realm
 * {@code master} with realm role {@code admin}), all read from the access token of the request. The platform does
 * not hand out the role list through its {@code AuthContext} interface, so each role name the menu mentions is asked
 * for; the answer is the same as a lookup in the full list.
 */
@Path("view-studio/menus")
public class MenuResource extends ViewStudioResource {

  static final Set<String> CREATE_KEYS = Set.of("name", "label", "icon", "allowedRoles", "items");
  static final Set<String> UPDATE_KEYS = Set.of("revision", "label", "icon", "allowedRoles", "items");
  static final Set<String> PREVIEW_KEYS = Set.of("roles", "superUser");
  static final Set<String> PREVIEW_UNSAVED_KEYS = Set.of("menu", "roles", "superUser");
  /** Members of the unsaved menu of a preview: the stored menu object; id, realm, revision and audit are ignored. */
  static final Set<String> PREVIEW_MENU_KEYS =
      Set.of(
          "name", "label", "icon", "allowedRoles", "items", "id", "realm", "revision", "createdAt", "updatedAt",
          "createdBy", "updatedBy", "itemCount", "usedBy");

  /** Roles in one preview request at most (a real user can hold more roles than a menu may name). */
  static final int PREVIEW_MAX_ROLES = 200;

  static final String NOT_FOUND = "Menu not found";
  static final String CACHE_CONTROL = "private, no-cache";

  private final MenuStore menus = new MenuStore();
  private final ViewStore views = new ViewStore();
  private final PackagingStore scans = new PackagingStore();

  public MenuResource(ViewStudioService service) {
    super(service);
  }

  /** What one resolution needs from the database. */
  record Loaded(EffectiveMenus.MenuDef root, Map<String, EffectiveMenus.MenuDef> menus, Set<String> publishedViews) {}

  @GET
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response list(@QueryParam("q") String q) {
    return run(
        "menus.list",
        call -> {
          String like = LikePatterns.contains(q);
          ensureBuiltins(call);
          record Listing(List<MenuRow> rows, Map<String, Integer> items, Map<String, Integer> users) {}
          Listing listing =
              db().call(
                  c -> {
                    Map<String, Integer> items = new HashMap<>();
                    for (PackagingStore.MenuScan m : scans.menus(c, call.realm(), null, null)) {
                      items.put(m.name(), UsageScan.itemCount(m.items()));
                    }
                    return new Listing(
                        menus.list(c, call.realm(), like), items, UsageScan.counts(c, call.realm(), "menu"));
                  });
          ArrayNode out = Json.newArray();
          listing.rows().forEach(r -> {
            ObjectNode o = Dto.menuSummary(r);
            o.put("itemCount", listing.items().getOrDefault(r.name(), 0));
            o.put("usedBy", listing.users().getOrDefault(r.name(), 0));
            out.add(o);
          });
          return ok(out);
        });
  }

  @POST
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response create(String text) {
    return run(
        "menus.create",
        call -> {
          RequestFields f = new RequestFields(body(text), CREATE_KEYS);
          String name = f.string("name", true);
          String label = f.string("label", false);
          String icon = f.string("icon", false);
          JsonNode roles = f.node(MenuValidator.ALLOWED_ROLES);
          JsonNode items = f.node(MenuValidator.ITEMS);
          MenuValidator.checkSize(items, roles);
          if (name != null && Names.newMenuNameProblem(name) != null) {
            f.add("name", Names.newMenuNameProblem(name));
          }
          checkScalars(f, label, icon);
          f.addAll(MenuValidator.validateRoles(roles, MenuValidator.ALLOWED_ROLES));
          f.addAll(MenuValidator.validateItems(items));
          f.throwIfAny();

          UUID id = UUID.randomUUID();
          MenuRow row =
              db().call(
                  c -> {
                    menus.insert(
                        c,
                        new NewMenu(
                            id,
                            call.realm(),
                            name,
                            emptyToNull(label),
                            emptyToNull(icon),
                            roles != null ? roles : Json.newArray(),
                            items != null ? items : Json.newArray(),
                            call.username()));
                    return menus.find(c, call.realm(), id).orElseThrow();
                  });
          return created(location(call, "menus", id), Dto.menuFull(row));
        });
  }

  @GET
  @Path("{id}")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response get(@PathParam("id") String idText) {
    return run(
        "menus.get",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          MenuRow row =
              db().call(c -> menus.find(c, call.realm(), id)).orElseThrow(() -> ApiException.notFound(NOT_FOUND));
          return ok(Dto.menuFull(row));
        });
  }

  /**
   * The stored menu by name: the same body as {@code GET /menus/{id}} (W). A menu named {@code effective} cannot be
   * read here ({@code /menus/by-name/effective} is the effective menu of a menu named {@code by-name}); read it by id.
   */
  @GET
  @Path("by-name/{name}")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response getByName(@PathParam("name") String name) {
    return run(
        "menus.getByName",
        call -> {
          if (!Names.isMenuName(name)) {
            throw ApiException.notFound(NOT_FOUND);
          }
          MenuRow row =
              db().call(c -> menus.findByName(c, call.realm(), name))
                  .orElseThrow(() -> ApiException.notFound(NOT_FOUND));
          return ok(Dto.menuFull(row));
        });
  }

  @PUT
  @Path("{id}")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response update(@PathParam("id") String idText, String text) {
    return run(
        "menus.update",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          RequestFields f = new RequestFields(body(text), UPDATE_KEYS);
          Integer revision = f.integer("revision", true);
          String label = f.string("label", false);
          String icon = f.string("icon", false);
          JsonNode roles = f.node(MenuValidator.ALLOWED_ROLES);
          JsonNode items = f.node(MenuValidator.ITEMS);
          MenuValidator.checkSize(items, roles);
          checkScalars(f, label, icon);
          f.addAll(MenuValidator.validateRoles(roles, MenuValidator.ALLOWED_ROLES));
          f.addAll(MenuValidator.validateItems(items));
          MenuRow row =
              db().call(
                  c -> {
                    MenuRow cur =
                        menus.find(c, call.realm(), id).orElseThrow(() -> ApiException.notFound(NOT_FOUND));
                    f.throwIfAny();
                    Stale.check(cur.revision(), revision);
                    menus.update(
                        c,
                        call.realm(),
                        id,
                        revision,
                        new MenuChange(
                            label != null ? emptyToNull(label) : cur.label(),
                            icon != null ? emptyToNull(icon) : cur.icon(),
                            roles != null ? roles : cur.allowedRoles(),
                            items != null ? items : cur.items(),
                            call.username()));
                    return menus.find(c, call.realm(), id).orElseThrow();
                  });
          return ok(Dto.menuFull(row));
        });
  }

  /**
   * 204. 409 {@code IN_USE} (docs/packaging.md, "Delete protection") when other menus reference it ({@code MENU} items) or views show it (a
   * widget property with {@code editor: "menu"}), unless {@code force=true}; the users keep the dangling name. A menu
   * that names itself does not block.
   */
  @DELETE
  @Path("{id}")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response delete(@PathParam("id") String idText, @QueryParam("force") String forceText) {
    return run(
        "menus.delete",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          boolean force = QueryParams.flag(forceText, "force");
          ensureBuiltins(call);
          UsageScan.Result usage =
              db().call(
                  c -> {
                    menus.lock(c, call.realm());
                    MenuRow cur =
                        menus.find(c, call.realm(), id).orElseThrow(() -> ApiException.notFound(NOT_FOUND));
                    UsageScan.Result r =
                        UsageScan.usage(c, call.realm(), "menu", cur.name(), UsageScan.Visibility.ALL);
                    if (!r.users().isEmpty() && !force) {
                      return r;
                    }
                    if (!menus.delete(c, call.realm(), id)) {
                      throw ApiException.notFound(NOT_FOUND);
                    }
                    return null;
                  });
          if (usage != null) {
            return json(
                409,
                UsageScan.inUseBody(
                    "Menu", usage.users(), u -> "menu".equals(u.kind()) ? "references this menu" : "shows this menu"));
          }
          return noContent();
        });
  }

  /**
   * The menu as the caller may see it (docs/navigation.md, "Role filtering"). 404 for an unknown name; otherwise always 200, also when
   * nothing is visible ({@code items: []}). {@code ETag} (SHA-256 of the body) and {@code Cache-Control: private,
   * no-cache}; a matching {@code If-None-Match} gives 304.
   */
  @GET
  @Path("{name}/effective")
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response effective(@PathParam("name") String name, @HeaderParam("If-None-Match") String ifNoneMatch) {
    return run(
        "menus.effective",
        call -> {
          if (!Names.isMenuName(name)) {
            throw ApiException.notFound(NOT_FOUND);
          }
          EffectiveMenus.Access access = callerAccess();
          Loaded loaded =
              db().call(
                  c ->
                      load(
                          c,
                          call.realm(),
                          menus.findByName(c, call.realm(), name)
                              .orElseThrow(() -> ApiException.notFound(NOT_FOUND))));
          byte[] body = Json.writeBytes(resolve(loaded, access));
          String etag = HttpCaching.strong(LibraryFiles.sha256Hex(body));
          if (HttpCaching.matches(ifNoneMatch, etag)) {
            return Response.notModified().header("ETag", etag).header("Cache-Control", CACHE_CONTROL).build();
          }
          return Response.ok(body)
              .type(JSON)
              .header("ETag", etag)
              .header("Cache-Control", CACHE_CONTROL)
              .build();
        });
  }

  /**
   * The effective menu of the stored menu {@code id} for a given role set: body {@code {"roles": [...],
   * "superUser": false}}, both optional (no roles, not a super user). Same code path as {@link #effective}.
   */
  @POST
  @Path("{id}/preview")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response preview(@PathParam("id") String idText, String text) {
    return run(
        "menus.preview",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          RequestFields f = new RequestFields(body(text), PREVIEW_KEYS);
          JsonNode roles = f.node("roles");
          Boolean superUser = f.bool("superUser");
          f.addAll(MenuValidator.validateRoles(roles, "roles", PREVIEW_MAX_ROLES));
          f.throwIfAny();
          EffectiveMenus.Access access =
              EffectiveMenus.Access.of(MenuValidator.roleNames(roles), Boolean.TRUE.equals(superUser));
          Loaded loaded =
              db().call(
                  c ->
                      load(
                          c,
                          call.realm(),
                          menus.find(c, call.realm(), id).orElseThrow(() -> ApiException.notFound(NOT_FOUND))));
          return ok(resolve(loaded, access));
        });
  }

  /**
   * The effective menu of an unsaved menu for a given role set (docs/packaging.md, "Delete protection"): body {@code {"menu": {...},
   * "roles": [...], "superUser": false}}. {@code menu} is a full menu object as {@code GET /menus/{id}} answers it
   * ({@code id}, {@code realm}, {@code revision} and the audit members are ignored; {@code name} is optional) and is
   * validated like a save. Menus it references by name are the stored ones. Same code path as {@link #effective}.
   */
  @POST
  @Path("preview")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response previewUnsaved(String text) {
    return run(
        "menus.previewUnsaved",
        call -> {
          RequestFields f = new RequestFields(body(text), PREVIEW_UNSAVED_KEYS);
          JsonNode menu = f.node("menu");
          JsonNode roles = f.node("roles");
          Boolean superUser = f.bool("superUser");
          f.addAll(MenuValidator.validateRoles(roles, "roles", PREVIEW_MAX_ROLES));
          EffectiveMenus.MenuDef root = null;
          if (menu == null || !menu.isObject()) {
            f.add("menu", "is required and must be a menu object");
          } else {
            RequestFields m = new RequestFields((ObjectNode) menu, PREVIEW_MENU_KEYS);
            String name = m.string("name", false);
            String label = m.string("label", false);
            String icon = m.string("icon", false);
            JsonNode allowed = m.node(MenuValidator.ALLOWED_ROLES);
            JsonNode items = m.node(MenuValidator.ITEMS);
            MenuValidator.checkSize(items, allowed);
            if (name != null && !Names.isMenuName(name)) {
              m.add("name", "must match " + Names.MENU_NAME.pattern());
            }
            checkScalars(m, label, icon);
            m.addAll(MenuValidator.validateRoles(allowed, MenuValidator.ALLOWED_ROLES));
            m.addAll(MenuValidator.validateItems(items));
            m.problems().forEach(d -> f.add(Problems.child("menu", d.path()), d.message()));
            root =
                new EffectiveMenus.MenuDef(
                    name != null ? name : "",
                    emptyToNull(label),
                    emptyToNull(icon),
                    MenuValidator.roleNames(allowed != null ? allowed : Json.newArray()),
                    items != null ? items : Json.newArray());
          }
          f.throwIfAny();
          EffectiveMenus.Access access =
              EffectiveMenus.Access.of(MenuValidator.roleNames(roles), Boolean.TRUE.equals(superUser));
          EffectiveMenus.MenuDef def = root;
          Loaded loaded = db().call(c -> load(c, call.realm(), def));
          return ok(resolve(loaded, access));
        });
  }

  // ---------------------------------------------------------------------------------------------------------------

  /**
   * The roles of the authenticated caller, from the same platform context as the R/W/A check: client roles of client
   * {@code openremote} and realm roles of the token, super user as the platform defines it. Must be used on the
   * request thread.
   */
  private EffectiveMenus.Access callerAccess() {
    return new EffectiveMenus.Access(
        isSuperUser(), role -> hasResourceRole(role, Constants.KEYCLOAK_CLIENT_ID) || hasRealmRole(role));
  }

  static ObjectNode resolve(Loaded l, EffectiveMenus.Access access) {
    return EffectiveMenus.resolve(l.root(), l.menus()::get, l.publishedViews()::contains, access);
  }

  /**
   * Loads the root, the menus it references (level by level, at most {@link EffectiveMenus#MAX_MENUS}, as deep as an
   * answer can reach) and which of the views named by their {@code VIEW} items are published.
   */
  private Loaded load(Connection c, String realm, MenuRow root) throws SQLException {
    return load(c, realm, def(root));
  }

  private Loaded load(Connection c, String realm, EffectiveMenus.MenuDef rootDef) throws SQLException {
    Map<String, EffectiveMenus.MenuDef> byName = new HashMap<>();
    byName.put(rootDef.name(), rootDef);
    Set<String> attempted = new HashSet<>();
    attempted.add(rootDef.name());
    Set<String> frontier = new LinkedHashSet<>(EffectiveMenus.referencedMenus(rootDef.items()));
    frontier.removeAll(attempted);
    for (int level = 1; level < EffectiveMenus.MAX_DEPTH && !frontier.isEmpty(); level++) {
      int room = EffectiveMenus.MAX_MENUS - (attempted.size() - 1);
      if (room <= 0) {
        break;
      }
      List<String> batch = frontier.stream().limit(room).toList();
      attempted.addAll(batch);
      Set<String> next = new LinkedHashSet<>();
      for (MenuRow r : menus.findByNames(c, realm, batch)) {
        byName.put(r.name(), def(r));
        next.addAll(EffectiveMenus.referencedMenus(r.items()));
      }
      next.removeAll(attempted);
      frontier = next;
    }
    Set<String> viewNames = new LinkedHashSet<>();
    byName.values().forEach(d -> viewNames.addAll(EffectiveMenus.viewNames(d.items())));
    return new Loaded(rootDef, byName, views.publishedNames(c, realm, viewNames));
  }

  private static EffectiveMenus.MenuDef def(MenuRow r) {
    return new EffectiveMenus.MenuDef(
        r.name(), r.label(), r.icon(), MenuValidator.roleNames(r.allowedRoles()), r.items());
  }

  /** {@code label} and {@code icon}: {@code ""} means "not set"; other values follow the display name and icon rules. */
  static void checkScalars(RequestFields f, String label, String icon) {
    if (label != null && !label.isEmpty() && RequestFields.displayNameProblem(label) != null) {
      f.add("label", RequestFields.displayNameProblem(label));
    }
    if (icon != null && !icon.isEmpty() && !Names.isIcon(icon)) {
      f.add("icon", "must match " + Names.ICON.pattern());
    }
  }

  private static String emptyToNull(String s) {
    return s == null || s.isEmpty() ? null : s;
  }
}
