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
import java.util.ArrayDeque;
import java.util.Collection;
import java.util.Deque;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.function.Function;
import java.util.function.Predicate;
import org.viewstudio.api.Json;
import org.viewstudio.validation.MenuValidator;

/**
 * The effective menu of docs/navigation.md, "Role filtering": a stored menu as one caller may see it. Pure: the caller supplies the
 * referenced menus, the published views and the caller's roles, so the rules are unit tested without a database.
 * {@code GET /menus/{name}/effective} and {@code POST /menus/{id}/preview} both answer through {@link #resolve}.
 *
 * <p>Rules:
 *
 * <ul>
 *   <li>A super user sees every item. Otherwise an item with a non-empty {@code allowedRoles} is visible when the
 *       caller has at least one of them; an item with none is visible when the governing menu's {@code allowedRoles}
 *       is empty or the caller has one of them. The governing menu is the stored menu the item belongs to: the root,
 *       or for items of a referenced menu that menu. A hidden item hides its whole sub tree.
 *   <li>A {@code MENU} item with {@code destination} gets the visible items of the referenced menu as its
 *       {@code items}. A cycle (the menu is already being resolved on the current path) or a missing menu gives no
 *       children. The ids of items that come from a referenced menu are prefixed with the full id of the
 *       referencing item and {@code /} ({@code reports/i1}), so that ids stay unique in the answer even when one menu
 *       is referenced twice; ids of the root menu are unchanged.
 *   <li>Depth after resolution at most {@value #MAX_DEPTH} (top level = 1); deeper items are dropped. At most
 *       {@value #MAX_ITEMS_OUT} items in one answer (protects against menus that reference each other many times);
 *       further items are dropped.
 *   <li>A {@code MENU} item without visible children is omitted. A {@code VIEW} item whose view does not exist or was
 *       never published is omitted. A {@code HYPERLINK} item whose stored URL fails the URL rule is omitted (it cannot
 *       be stored, this is defence in depth).
 *   <li>The answer never contains {@code allowedRoles}, and hidden items leave no trace (no ids, no counts).
 *   <li>{@code defaultItemId}: the id of the first visible item (depth first) with {@code isDefault}, else of the
 *       first visible {@code VIEW} item, else absent.
 * </ul>
 */
public final class EffectiveMenus {

  /** Depth of the answer after the references are resolved (top level = 1). */
  public static final int MAX_DEPTH = 8;

  /** Items in one answer at most. */
  public static final int MAX_ITEMS_OUT = 1000;

  /** Referenced menus loaded for one answer at most (besides the root); further ones count as missing. */
  public static final int MAX_MENUS = 64;

  /** One stored menu, as far as the resolver needs it. */
  public record MenuDef(String name, String label, String icon, List<String> allowedRoles, JsonNode items) {
    public MenuDef {
      Objects.requireNonNull(name, "name");
      allowedRoles = allowedRoles == null ? List.of() : List.copyOf(allowedRoles);
    }
  }

  /**
   * The caller: a super user flag and a role test. For {@code effective} the test asks the platform about the
   * authenticated user; for {@code preview} it looks up the given role set.
   */
  public record Access(boolean superUser, Predicate<String> hasRole) {
    public Access {
      Objects.requireNonNull(hasRole, "hasRole");
    }

    /** An access for a fixed role set (the preview). */
    public static Access of(Collection<String> roles, boolean superUser) {
      Set<String> set = Set.copyOf(roles);
      return new Access(superUser, set::contains);
    }

    /** True if the caller has at least one of the roles. */
    boolean anyOf(List<String> roles) {
      for (String r : roles) {
        if (hasRole.test(r)) {
          return true;
        }
      }
      return false;
    }

    /** True if a list of default roles lets the caller see the items that declare none. */
    boolean allowsByDefault(List<String> menuRoles) {
      return superUser || menuRoles.isEmpty() || anyOf(menuRoles);
    }
  }

  private EffectiveMenus() {}

  /** Names of the menus that {@code MENU} items of the tree reference by {@code destination} (any depth). */
  public static Set<String> referencedMenus(JsonNode items) {
    Set<String> out = new LinkedHashSet<>();
    collect(items, MenuValidator.MENU, out, 0);
    return out;
  }

  /** Names of the views that {@code VIEW} items of the tree name (any depth). */
  public static Set<String> viewNames(JsonNode items) {
    Set<String> out = new LinkedHashSet<>();
    collect(items, MenuValidator.VIEW, out, 0);
    return out;
  }

  private static void collect(JsonNode items, String linkType, Set<String> out, int depth) {
    if (items == null || !items.isArray() || depth > MAX_DEPTH) {
      return;
    }
    for (JsonNode item : items) {
      if (!item.isObject()) {
        continue;
      }
      JsonNode dest = item.get("destination");
      if (linkType.equals(text(item, "linkType")) && dest != null && dest.isTextual()) {
        out.add(dest.textValue());
      }
      collect(item.get(MenuValidator.ITEMS), linkType, out, depth + 1);
    }
  }

  /**
   * The effective menu of {@code root} for {@code access}.
   *
   * @param menus the referenced menus by name; null for an unknown name
   * @param viewPublished true for a view name of the realm that exists and has been published
   */
  public static ObjectNode resolve(
      MenuDef root, Function<String, MenuDef> menus, Predicate<String> viewPublished, Access access) {
    Run run = new Run(menus, viewPublished, access);
    Deque<String> path = new ArrayDeque<>();
    path.push(root.name());
    ArrayNode items = run.items(root.items(), access.allowsByDefault(root.allowedRoles()), 1, path, "");

    ObjectNode out = Json.newObject();
    out.put("name", root.name());
    if (root.label() != null) {
      out.put("label", root.label());
    }
    if (root.icon() != null) {
      out.put("icon", root.icon());
    }
    String defaultId = firstDefault(items);
    if (defaultId == null) {
      defaultId = firstView(items);
    }
    if (defaultId != null) {
      out.put("defaultItemId", defaultId);
    }
    out.set("items", items);
    return out;
  }

  private static final class Run {
    private final Function<String, MenuDef> menus;
    private final Predicate<String> viewPublished;
    private final Access access;
    private int emitted;

    Run(Function<String, MenuDef> menus, Predicate<String> viewPublished, Access access) {
      this.menus = menus;
      this.viewPublished = viewPublished;
      this.access = access;
    }

    /**
     * The visible items of one level.
     *
     * @param defaultAllows whether the governing menu's default roles let the caller see items without own roles
     * @param path the names of the stored menus being resolved on the current path (cycle detection)
     * @param idPrefix prefix of the ids at this level ({@code ""} in the root menu)
     */
    ArrayNode items(JsonNode items, boolean defaultAllows, int depth, Deque<String> path, String idPrefix) {
      ArrayNode out = Json.newArray();
      if (items == null || !items.isArray() || depth > MAX_DEPTH) {
        return out;
      }
      for (JsonNode item : items) {
        if (emitted >= MAX_ITEMS_OUT) {
          break;
        }
        if (!item.isObject()) {
          continue;
        }
        List<String> roles = MenuValidator.roleNames(item.get(MenuValidator.ALLOWED_ROLES));
        boolean visible = access.superUser() || (roles.isEmpty() ? defaultAllows : access.anyOf(roles));
        if (!visible) {
          continue;
        }
        ObjectNode o = item(item, defaultAllows, depth, path, idPrefix);
        if (o != null) {
          out.add(o);
        }
      }
      return out;
    }

    private ObjectNode item(JsonNode item, boolean defaultAllows, int depth, Deque<String> path, String idPrefix) {
      String id = text(item, "id");
      String label = text(item, "label");
      String type = text(item, "linkType");
      String destination = text(item, "destination");
      if (id == null || label == null || type == null) {
        return null;
      }
      String fullId = idPrefix + id;
      ObjectNode o = Json.newObject();
      o.put("id", fullId);
      o.put("label", label);
      String icon = text(item, "icon");
      if (icon != null) {
        o.put("icon", icon);
      }
      o.put("linkType", type);
      switch (type) {
        case MenuValidator.VIEW -> {
          if (destination == null || !viewPublished.test(destination)) {
            return null;
          }
          o.put("destination", destination);
          JsonNode params = item.get("params");
          if (params != null && params.isObject() && !params.isEmpty()) {
            o.set("params", params.deepCopy());
          }
          JsonNode isDefault = item.get("isDefault");
          if (isDefault != null && isDefault.isBoolean() && isDefault.booleanValue()) {
            o.put("isDefault", true);
          }
        }
        case MenuValidator.HYPERLINK -> {
          if (destination == null || !MenuValidator.isSafeUrl(destination)) {
            return null;
          }
          o.put("destination", destination);
          String target = text(item, "target");
          o.put("target", MenuValidator.TARGET_BLANK.equals(target) ? target : MenuValidator.TARGET_SELF);
        }
        case MenuValidator.MENU -> {
          ArrayNode children = children(item, defaultAllows, depth, path, fullId, destination);
          if (children.isEmpty()) {
            return null;
          }
          o.set("items", children);
        }
        default -> {
          return null;
        }
      }
      emitted++;
      return o;
    }

    private ArrayNode children(
        JsonNode item, boolean defaultAllows, int depth, Deque<String> path, String fullId, String destination) {
      JsonNode inline = item.get(MenuValidator.ITEMS);
      if (inline != null && inline.isArray()) {
        // Inline items belong to the same stored menu: same default roles, same id space.
        return items(inline, defaultAllows, depth + 1, path, prefixOf(fullId));
      }
      if (destination == null || path.contains(destination)) {
        return Json.newArray();
      }
      MenuDef ref = menus.apply(destination);
      if (ref == null) {
        return Json.newArray();
      }
      path.push(destination);
      try {
        return items(ref.items(), access.allowsByDefault(ref.allowedRoles()), depth + 1, path, fullId + "/");
      } finally {
        path.pop();
      }
    }
  }

  /**
   * The id prefix of inline children: the prefix of the enclosing level, which is everything of {@code fullId} up to
   * and including its last {@code /} (empty in the root menu).
   */
  private static String prefixOf(String fullId) {
    int slash = fullId.lastIndexOf('/');
    return slash < 0 ? "" : fullId.substring(0, slash + 1);
  }

  private static String firstDefault(ArrayNode items) {
    for (JsonNode item : items) {
      JsonNode d = item.get("isDefault");
      if (d != null && d.asBoolean(false)) {
        return item.get("id").textValue();
      }
      JsonNode children = item.get("items");
      if (children != null) {
        String found = firstDefault((ArrayNode) children);
        if (found != null) {
          return found;
        }
      }
    }
    return null;
  }

  private static String firstView(ArrayNode items) {
    for (JsonNode item : items) {
      if (MenuValidator.VIEW.equals(item.get("linkType").textValue())) {
        return item.get("id").textValue();
      }
      JsonNode children = item.get("items");
      if (children != null) {
        String found = firstView((ArrayNode) children);
        if (found != null) {
          return found;
        }
      }
    }
    return null;
  }

  private static String text(JsonNode o, String key) {
    JsonNode v = o.get(key);
    return v != null && v.isTextual() ? v.textValue() : null;
  }
}
