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

package org.viewstudio.validation;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.api.Problems;

/**
 * Validation of a stored menu (docs/navigation.md, "Menus"): the {@code items} tree and the role lists. Pure; existence of the
 * views and menus an item names is not checked on save.
 *
 * <p>Rules:
 *
 * <ul>
 *   <li>Item members: {@code id}, {@code label}, {@code icon}, {@code linkType}, {@code destination}, {@code params},
 *       {@code target}, {@code isDefault}, {@code allowedRoles}, {@code items}; others are rejected.
 *   <li>{@code id} required, {@link Names#MENU_ITEM_ID}, unique in the menu (all depths). {@code label} required, not
 *       blank, at most {@value #LABEL_MAX} characters. {@code icon} optional, {@link Names#ICON}.
 *   <li>{@code linkType} required: {@value #VIEW} ({@code destination} required, a view name; {@code params} an
 *       object of at most {@value #MAX_PARAMS} string, number or boolean values with parameter names, the reserved
 *       keys {@link #RESERVED_PARAMS} refused, see {@link #checkParams}), {@value #MENU} (inline {@code items} or {@code destination} = a menu
 *       name, exactly one of them) or {@value #HYPERLINK} ({@code destination} required, see {@link #urlProblem};
 *       {@code target} {@value #TARGET_SELF} or {@value #TARGET_BLANK}). {@code params} only on {@code VIEW},
 *       {@code target} only on {@code HYPERLINK}, {@code items} only on {@code MENU}.
 *   <li>{@code isDefault: true} only on {@code VIEW} items and on at most one item of the menu (depth first).
 *   <li>Inline depth at most {@value #MAX_DEPTH} (top level = 1); at most {@value #MAX_ITEMS} items in the menu.
 *   <li>{@code allowedRoles}: an array of at most {@value #MAX_ROLES} role names, each not blank and at most
 *       {@value #ROLE_MAX} characters.
 *   <li>Size: the compact JSON of {@code items} and {@code allowedRoles} together at most
 *       {@link Limits#VIEW_CONTENT_BYTES} bytes (413), the limit of the other JSON documents.
 * </ul>
 */
public final class MenuValidator {

  public static final String MENU = "MENU";
  public static final String VIEW = "VIEW";
  public static final String HYPERLINK = "HYPERLINK";
  public static final Set<String> LINK_TYPES = Set.of(MENU, VIEW, HYPERLINK);

  public static final String TARGET_SELF = "_self";
  public static final String TARGET_BLANK = "_blank";
  public static final Set<String> TARGETS = Set.of(TARGET_SELF, TARGET_BLANK);

  public static final int LABEL_MAX = 120;
  public static final int MAX_DEPTH = 5;
  public static final int MAX_ITEMS = 200;
  public static final int MAX_PARAMS = 20;
  public static final int ROLE_MAX = 100;
  public static final int MAX_ROLES = 30;
  public static final int URL_MAX = 2000;

  /** A location key that is never a view parameter (docs/navigation.md, "Location and history"). */
  /**
   * Parameter names the run page keeps for itself (docs/navigation.md, "Location and history": {@code debug}; the frontend's
   * {@code isReservedKey} also keeps {@code realm}; docs/presentation.md, "The locale of a page" adds {@code lang}, the language of the run
   * page; docs/api.md adds {@code targetRealm}, the realm a super user's run page shows; the prefix {@code vs.} cannot be a
   * parameter name).
   */
  public static final Set<String> RESERVED_PARAMS = Set.of("debug", "realm", "lang", "targetRealm");

  public static final String ITEMS = "items";
  public static final String ALLOWED_ROLES = "allowedRoles";

  static final Set<String> ITEM_KEYS =
      Set.of(
          "id",
          "label",
          "icon",
          "linkType",
          "destination",
          "params",
          "target",
          "isDefault",
          ALLOWED_ROLES,
          ITEMS);

  private MenuValidator() {}

  /** Throws 413 {@code TOO_LARGE} (path {@code items}) if the menu document exceeds the JSON document limit. */
  public static void checkSize(JsonNode items, JsonNode allowedRoles) {
    long size =
        (items == null ? 0L : Json.serializedSize(items))
            + (allowedRoles == null ? 0L : Json.serializedSize(allowedRoles));
    if (size > Limits.VIEW_CONTENT_BYTES) {
      throw ApiException.tooLarge(
          "Menu is too large",
          List.of(new ApiException.Detail(ITEMS, "more than " + Limits.VIEW_CONTENT_BYTES + " bytes")));
    }
  }

  /** All problems of an {@code items} value (null = absent = no problem), with paths {@code items[0].label}. */
  public static List<ApiException.Detail> validateItems(JsonNode items) {
    Problems p = new Problems(ITEMS);
    if (Json.isAbsent(items)) {
      return p.details();
    }
    if (!items.isArray()) {
      p.add(ITEMS, "must be an array");
      return p.details();
    }
    new Run(p).items(items, ITEMS, 1);
    return p.details();
  }

  /** All problems of a role list ({@value #MAX_ROLES} entries at most) at {@code path}. */
  public static List<ApiException.Detail> validateRoles(JsonNode roles, String path) {
    return validateRoles(roles, path, MAX_ROLES);
  }

  /** All problems of a role list with at most {@code maxCount} entries at {@code path}. */
  public static List<ApiException.Detail> validateRoles(JsonNode roles, String path, int maxCount) {
    Problems p = new Problems(path);
    roles(roles, path, maxCount, p);
    return p.details();
  }

  /** The role names of a stored, valid list; anything that is not a string is skipped. Never null. */
  public static List<String> roleNames(JsonNode roles) {
    if (roles == null || !roles.isArray()) {
      return List.of();
    }
    List<String> out = new ArrayList<>();
    for (JsonNode r : roles) {
      if (r.isTextual()) {
        out.add(r.textValue());
      }
    }
    return List.copyOf(out);
  }

  /**
   * The URL rule of menu hyperlinks and of {@code NAVIGATE} (docs/navigation.md, "Menus"): an absolute {@code http:} or
   * {@code https:} URL with a host, a {@code mailto:} URL, or a path starting with {@code /} (not {@code //}) or
   * {@code #}. No white space, control characters (C0, DEL, C1), Unicode separators, byte order mark or
   * backslashes anywhere (browsers read {@code /\host} as
   * {@code //host}); at most {@value #URL_MAX} characters. Everything else, {@code javascript:} and
   * {@code data:} for example, is refused. Returns null when the URL is acceptable, else the problem.
   */
  public static String urlProblem(String url) {
    if (url == null || url.isEmpty()) {
      return "must not be empty";
    }
    if (url.length() > URL_MAX) {
      return "at most " + URL_MAX + " characters";
    }
    for (int i = 0; i < url.length(); i++) {
      char ch = url.charAt(i);
      if (ch <= 0x20
          || Character.isISOControl(ch)
          || Character.isWhitespace(ch)
          || Character.isSpaceChar(ch)
          || ch == 0xFEFF) {
        return "must not contain white space or control characters";
      }
      if (ch == '\\') {
        return "must not contain a backslash";
      }
    }
    if (url.startsWith("#")) {
      return null;
    }
    if (url.startsWith("/")) {
      return url.startsWith("//") ? "must not start with //" : null;
    }
    String lower = url.toLowerCase(Locale.ROOT);
    for (String scheme : List.of("https://", "http://")) {
      if (lower.startsWith(scheme)) {
        String rest = url.substring(scheme.length());
        if (rest.isEmpty() || "/?#".indexOf(rest.charAt(0)) >= 0) {
          return "must name a host";
        }
        return null;
      }
    }
    if (lower.startsWith("mailto:")) {
      return url.length() > "mailto:".length() ? null : "must name an address";
    }
    return "must be an absolute http:, https: or mailto: URL or a path starting with / or #";
  }

  /** True if {@link #urlProblem} finds nothing. */
  public static boolean isSafeUrl(String url) {
    return urlProblem(url) == null;
  }

  /**
   * The parameter values of a {@code VIEW} menu item and of a {@code NAVIGATE} data source ({@code Config.params}):
   * an object of at most {@value #MAX_PARAMS} entries, each named like a view parameter
   * ({@link Names#PARAMETER_NAME}, not one of {@link #RESERVED_PARAMS}) with a string, number or boolean value.
   */
  public static void checkParams(JsonNode params, String path, Problems p) {
    if (!params.isObject()) {
      p.add(path, "must be an object");
      return;
    }
    if (params.size() > MAX_PARAMS) {
      p.add(path, "at most " + MAX_PARAMS + " entries");
      return;
    }
    for (Map.Entry<String, JsonNode> e : params.properties()) {
      String ep = Problems.child(path, e.getKey());
      if (!Names.isParameterName(e.getKey())) {
        p.add(ep, "parameter name must match " + Names.PARAMETER_NAME.pattern());
      } else if (RESERVED_PARAMS.contains(e.getKey())) {
        p.add(ep, "is reserved");
      }
      JsonNode v = e.getValue();
      if (!(v.isTextual() || v.isNumber() || v.isBoolean())) {
        p.add(ep, "must be a string, number or boolean");
      }
    }
  }

  // ---------------------------------------------------------------------------------------------------------------

  private static void roles(JsonNode roles, String path, int maxCount, Problems p) {
    if (Json.isAbsent(roles)) {
      return;
    }
    if (!roles.isArray()) {
      p.add(path, "must be an array of role names");
      return;
    }
    if (roles.size() > maxCount) {
      p.add(path, "at most " + maxCount + " roles");
      return;
    }
    for (int i = 0; i < roles.size(); i++) {
      JsonNode r = roles.get(i);
      String rp = Problems.index(path, i);
      if (!r.isTextual()) {
        p.add(rp, "must be a string");
      } else if (r.textValue().isBlank()) {
        p.add(rp, "must not be blank");
      } else if (r.textValue().codePointCount(0, r.textValue().length()) > ROLE_MAX) {
        p.add(rp, "at most " + ROLE_MAX + " characters");
      }
    }
  }

  /** One validation run over one menu: item ids, the item count and the default item are menu wide. */
  private static final class Run {
    private final Problems p;
    private final Set<String> ids = new HashSet<>();
    private int count;
    private boolean countReported;
    private String defaultPath;

    Run(Problems p) {
      this.p = p;
    }

    void items(JsonNode array, String path, int depth) {
      for (int i = 0; i < array.size(); i++) {
        if (++count > MAX_ITEMS) {
          if (!countReported) {
            p.add(ITEMS, "at most " + MAX_ITEMS + " items per menu");
            countReported = true;
          }
          return;
        }
        item(array.get(i), Problems.index(path, i), depth);
      }
    }

    private void item(JsonNode node, String path, int depth) {
      if (!node.isObject()) {
        p.add(path, "must be an object");
        return;
      }
      ObjectNode o = (ObjectNode) node;
      Json.rejectUnknown(o, ITEM_KEYS, path, p);

      String id = string(o, "id", path, true);
      if (id != null) {
        if (!Names.isMenuItemId(id)) {
          p.add(Problems.child(path, "id"), "must match " + Names.MENU_ITEM_ID.pattern());
        } else if (!ids.add(id)) {
          p.add(Problems.child(path, "id"), "duplicate item id " + id);
        }
      }
      String label = string(o, "label", path, true);
      if (label != null) {
        if (label.isBlank()) {
          p.add(Problems.child(path, "label"), "must not be blank");
        } else if (label.codePointCount(0, label.length()) > LABEL_MAX) {
          p.add(Problems.child(path, "label"), "at most " + LABEL_MAX + " characters");
        }
      }
      String icon = string(o, "icon", path, false);
      if (icon != null && !Names.isIcon(icon)) {
        p.add(Problems.child(path, "icon"), "must match " + Names.ICON.pattern());
      }
      String type = string(o, "linkType", path, true);
      if (type != null && !LINK_TYPES.contains(type)) {
        p.add(Problems.child(path, "linkType"), "must be one of MENU, VIEW, HYPERLINK");
        type = null;
      }
      String destination = string(o, "destination", path, false);
      JsonNode params = present(o, "params");
      JsonNode target = present(o, "target");
      JsonNode items = present(o, ITEMS);
      Boolean isDefault = bool(o, "isDefault", path);
      roles(present(o, ALLOWED_ROLES), Problems.child(path, ALLOWED_ROLES), MAX_ROLES, p);

      if (type != null) {
        if (params != null && !VIEW.equals(type)) {
          p.add(Problems.child(path, "params"), "only for VIEW items");
        }
        if (target != null && !HYPERLINK.equals(type)) {
          p.add(Problems.child(path, "target"), "only for HYPERLINK items");
        }
        if (items != null && !MENU.equals(type)) {
          p.add(Problems.child(path, ITEMS), "only for MENU items");
        }
        switch (type) {
          case VIEW -> {
            requireDestination(o, path, destination);
            if (destination != null && !Names.isViewName(destination)) {
              p.add(Problems.child(path, "destination"), "must be a view name matching " + Names.VIEW_NAME.pattern());
            }
            if (params != null) {
              params(params, Problems.child(path, "params"));
            }
          }
          case MENU -> {
            if (items != null && destination != null) {
              p.add(Problems.child(path, "destination"), "either inline items or a destination, not both");
            } else if (items == null && destination == null) {
              p.add(Problems.child(path, "destination"), "a MENU item needs inline items or a destination");
            }
            if (destination != null && !Names.isMenuName(destination)) {
              p.add(Problems.child(path, "destination"), "must be a menu name matching " + Names.MENU_NAME.pattern());
            }
          }
          case HYPERLINK -> {
            requireDestination(o, path, destination);
            if (destination != null) {
              String problem = urlProblem(destination);
              if (problem != null) {
                p.add(Problems.child(path, "destination"), problem);
              }
            }
            if (target != null && !(target.isTextual() && TARGETS.contains(target.textValue()))) {
              p.add(Problems.child(path, "target"), "must be _self or _blank");
            }
          }
          default -> {
            // LINK_TYPES has three members.
          }
        }
      }

      if (Boolean.TRUE.equals(isDefault)) {
        if (type != null && !VIEW.equals(type)) {
          p.add(Problems.child(path, "isDefault"), "only VIEW items can be the default");
        } else if (defaultPath != null) {
          p.add(Problems.child(path, "isDefault"), "only one item of a menu can be the default (also " + defaultPath + ")");
        } else {
          defaultPath = path;
        }
      }

      if (items != null && (type == null || MENU.equals(type))) {
        if (!items.isArray()) {
          p.add(Problems.child(path, ITEMS), "must be an array");
        } else if (!items.isEmpty() && depth + 1 > MAX_DEPTH) {
          p.add(Problems.child(path, ITEMS), "items are nested at most " + MAX_DEPTH + " levels deep");
        } else {
          items(items, Problems.child(path, ITEMS), depth + 1);
        }
      }
    }

    private void requireDestination(ObjectNode o, String path, String destination) {
      if (destination == null && Json.isAbsent(o.get("destination"))) {
        p.add(Problems.child(path, "destination"), "is required");
      }
    }

    private void params(JsonNode params, String path) {
      checkParams(params, path, p);
    }

    private String string(ObjectNode o, String key, String path, boolean required) {
      JsonNode v = o.get(key);
      if (Json.isAbsent(v)) {
        if (required) {
          p.add(Problems.child(path, key), "is required");
        }
        return null;
      }
      if (!v.isTextual()) {
        p.add(Problems.child(path, key), "must be a string");
        return null;
      }
      return v.textValue();
    }

    private Boolean bool(ObjectNode o, String key, String path) {
      JsonNode v = o.get(key);
      if (Json.isAbsent(v)) {
        return null;
      }
      if (!v.isBoolean()) {
        p.add(Problems.child(path, key), "must be a boolean");
        return null;
      }
      return v.booleanValue();
    }

    private static JsonNode present(ObjectNode o, String key) {
      JsonNode v = o.get(key);
      return Json.isAbsent(v) ? null : v;
    }
  }
}
