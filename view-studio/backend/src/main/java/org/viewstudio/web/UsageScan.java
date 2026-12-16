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
import java.sql.Connection;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.i18n.SystemTexts;
import org.viewstudio.packaging.DependencyScanner;
import org.viewstudio.packaging.DependencyScanner.Ref;
import org.viewstudio.store.LibraryStore;
import org.viewstudio.store.LocalizationStore;
import org.viewstudio.store.PackagingStore;
import org.viewstudio.store.PackagingStore.MenuScan;
import org.viewstudio.store.PackagingStore.StateScan;
import org.viewstudio.store.PackagingStore.ViewScan;
import org.viewstudio.store.PackagingStore.WidgetScan;
import org.viewstudio.store.ThemeStore;
import org.viewstudio.store.ViewStore;
import org.viewstudio.validation.LocalizationValidator;
import org.viewstudio.validation.Names;

/**
 * The incoming references of an object (docs/packaging.md, "Where used (incoming)") and the {@code IN_USE} answer of a delete ("Delete protection").
 * The scan reads the stored documents of the realm on demand: a database pre-filter
 * ({@link PackagingStore}, the target's name in the stored JSON text) narrows the candidates, and
 * {@link DependencyScanner} confirms every candidate, so a match inside an unrelated string never counts.
 */
final class UsageScan {

  /** One user of an object (an entry of {@code usedBy}). */
  record User(
      String kind,
      UUID id,
      String name,
      String displayName,
      String viewType,
      String status,
      boolean builtin,
      String role,
      List<String> paths) {}

  /** Who may see what: views with status {@code DRAFT} (W) and widgets that were never published (A). */
  record Visibility(boolean drafts, boolean unpublishedWidgets) {
    static final Visibility ALL = new Visibility(true, true);
  }

  /** The answer of a usage scan; {@code exists} is null for assets (not looked up). */
  record Result(String kind, String ref, Boolean exists, List<User> users) {}

  private static final PackagingStore SCANS = new PackagingStore();
  private static final LibraryStore LIBRARIES = new LibraryStore();
  private static final ThemeStore THEMES = new ThemeStore();
  private static final LocalizationStore LOCALES = new LocalizationStore();

  private UsageScan() {}

  /** 400 unless {@code ref} is a valid reference of the kind (a name, {@code package@version}, a key, an asset id). */
  static void checkRef(String kind, String ref, String kindParameter, String refParameter) {
    if (kind == null || !DependencyScanner.KINDS.contains(kind)) {
      throw ApiException.validation(
          "Request is invalid", kindParameter, "must be one of " + String.join(", ", DependencyScanner.KINDS));
    }
    if (ref == null || ref.isEmpty() || !isRef(kind, ref)) {
      throw ApiException.validation("Request is invalid", refParameter, "is not a valid " + kind + " reference");
    }
  }

  static boolean isRef(String kind, String ref) {
    return switch (kind) {
      case DependencyScanner.LIBRARY -> libraryKey(ref) != null;
      case DependencyScanner.KEY -> LocalizationValidator.isKey(ref);
      case DependencyScanner.ASSET -> DependencyScanner.isAssetId(ref);
      default -> Names.isWidgetName(ref);
    };
  }

  /** {@code [package, version]} of a {@code package@version}, or null. Scoped packages start with {@code @}. */
  static String[] libraryKey(String ref) {
    int at = ref.lastIndexOf('@');
    if (at <= 0) {
      return null;
    }
    String pkg = ref.substring(0, at);
    String version = ref.substring(at + 1);
    return Names.isPackageName(pkg) && Names.isVersion(version) ? new String[] {pkg, version} : null;
  }

  /**
   * The direct users of an object, ordered by kind and name. A self reference does not count.
   *
   * @param ref a reference checked with {@link #checkRef}
   */
  static Result usage(Connection c, String realm, String kind, String ref, Visibility visibility) throws SQLException {
    String quoted = Json.write(Json.newArray().add(ref));
    // The JSON string of the name, quotes included: ["x"] without the brackets.
    String needle = quoted.substring(1, quoted.length() - 1);
    List<User> users = new ArrayList<>();
    Boolean exists;
    switch (kind) {
      case DependencyScanner.VIEW -> {
        users.addAll(viewUsers(c, realm, kind, ref, needle, ref, visibility, true));
        users.addAll(menuUsers(c, realm, kind, ref, needle));
        exists = visibleView(c, realm, ref, visibility);
      }
      case DependencyScanner.WIDGET -> {
        users.addAll(viewUsers(c, realm, kind, ref, needle, null, visibility, false));
        exists = !SCANS.widgets(c, realm, List.of(ref), null).stream()
            .filter(w -> visibility.unpublishedWidgets() || w.version() > 0).toList().isEmpty();
      }
      case DependencyScanner.LIBRARY -> {
        for (WidgetScan w : SCANS.widgets(c, realm, null, ref)) {
          if (!visibility.unpublishedWidgets() && w.version() == 0) {
            continue;
          }
          int i = w.dependencies().indexOf(ref);
          users.add(
              new User(DependencyScanner.WIDGET, w.id(), w.name(), w.displayName(), null, w.status(), w.builtin(),
                  DependencyScanner.ROLE_DEPENDENCY, List.of("dependencies[" + Math.max(i, 0) + "]")));
        }
        String[] k = libraryKey(ref);
        exists = LIBRARIES.find(c, realm, k[0], k[1]).isPresent();
      }
      case DependencyScanner.MENU -> {
        users.addAll(viewUsers(c, realm, kind, ref, needle, null, visibility, true));
        users.addAll(menuUsers(c, realm, kind, ref, needle));
        exists = !SCANS.menus(c, realm, List.of(ref), null).isEmpty();
      }
      case DependencyScanner.THEME -> {
        users.addAll(viewUsers(c, realm, kind, ref, needle, ref, visibility, true));
        exists = THEMES.findByName(c, realm, ref).isPresent();
      }
      case DependencyScanner.STATE -> {
        users.addAll(viewUsers(c, realm, kind, ref, needle, null, visibility, true));
        exists = !SCANS.states(c, realm, List.of(ref), null).isEmpty();
      }
      case DependencyScanner.KEY -> {
        String token = "[[" + ref + "]]";
        users.addAll(viewUsers(c, realm, kind, ref, token, null, visibility, false));
        users.addAll(menuUsers(c, realm, kind, ref, token));
        for (StateScan s : SCANS.states(c, realm, null, token)) {
          for (Ref r : DependencyScanner.state(s.displayName(), s.rules())) {
            if (r.kind().equals(kind) && r.ref().equals(ref)) {
              users.add(
                  new User(DependencyScanner.STATE, s.id(), s.name(), s.displayName(), null, null, false, r.role(),
                      r.paths()));
            }
          }
        }
        users.addAll(widgetKeyUsers(c, realm, ref, visibility));
        exists = keyExists(c, realm, ref);
      }
      case DependencyScanner.ASSET -> {
        users.addAll(viewUsers(c, realm, kind, ref, ref, null, visibility, false));
        exists = null;
      }
      default -> throw new IllegalArgumentException(kind);
    }
    users.sort(
        Comparator.comparingInt((User u) -> DependencyScanner.kindIndex(u.kind())).thenComparing(User::name));
    return new Result(kind, ref, exists, List.copyOf(users));
  }

  /**
   * Users per name for every object of a kind ({@code menu} or {@code state}), for the list counts: one pass over
   * the realm's views (and menus for {@code menu}). Self references do not count.
   */
  static Map<String, Integer> counts(Connection c, String realm, String kind) throws SQLException {
    Map<String, Set<String>> users = new HashMap<>();
    List<ViewScan> views = SCANS.views(c, realm, null, null, null);
    Function<String, DependencyScanner.WidgetDef> defs = widgetDefs(c, realm, views);
    for (ViewScan v : views) {
      for (Ref r : DependencyScanner.view(input(v), defs)) {
        if (r.kind().equals(kind)) {
          users.computeIfAbsent(r.ref(), k -> new HashSet<>()).add("view\u0000" + v.name());
        }
      }
    }
    if (DependencyScanner.MENU.equals(kind)) {
      for (MenuScan m : SCANS.menus(c, realm, null, null)) {
        for (Ref r : DependencyScanner.menu(m.label(), m.items())) {
          if (r.kind().equals(kind) && !r.ref().equals(m.name())) {
            users.computeIfAbsent(r.ref(), k -> new HashSet<>()).add("menu\u0000" + m.name());
          }
        }
      }
    }
    Map<String, Integer> out = new HashMap<>();
    users.forEach((k, v) -> out.put(k, v.size()));
    return out;
  }

  /** Items of a menu at every depth. */
  static int itemCount(JsonNode items) {
    if (items == null || !items.isArray()) {
      return 0;
    }
    int n = 0;
    for (JsonNode i : items) {
      n++;
      if (i.isObject()) {
        n += itemCount(i.get("items"));
      }
    }
    return n;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Answers

  /** {@code {"target": {kind, ref, exists}, "usedBy": [...], "count": n}} (docs/packaging.md, "Where used (incoming)"). */
  static ObjectNode usageBody(Result r) {
    ObjectNode o = Json.newObject();
    ObjectNode t = o.putObject("target");
    t.put("kind", r.kind());
    t.put("ref", r.ref());
    if (r.exists() != null) {
      t.put("exists", r.exists());
    }
    ArrayNode a = o.putArray("usedBy");
    r.users().forEach(u -> a.add(user(u)));
    o.put("count", r.users().size());
    return o;
  }

  static ObjectNode user(User u) {
    ObjectNode o = Json.newObject();
    o.put("kind", u.kind());
    o.put("id", u.id().toString());
    o.put("name", u.name());
    o.put("displayName", u.displayName() != null ? u.displayName() : u.name());
    if (u.viewType() != null) {
      o.put("viewType", u.viewType());
    }
    if (u.status() != null) {
      o.put("status", u.status());
    }
    if (u.builtin()) {
      o.put("builtin", true);
    }
    o.put("role", u.role());
    ArrayNode p = o.putArray("paths");
    u.paths().forEach(p::add);
    return o;
  }

  /**
   * The 409 answer of a delete of an object in use (docs/packaging.md, "Delete protection"): {@code error IN_USE}, {@code message},
   * {@code usedBy} (at most {@link Limits#IN_USE_LISTED}), {@code count} and {@code details} (one entry per user, path
   * = the user's name, at most {@link org.viewstudio.api.Problems#MAX_DETAILS}).
   */
  static ObjectNode inUseBody(String kindLabel, List<User> users, Function<User, String> detail) {
    List<ApiException.Detail> details = new ArrayList<>();
    for (User u : users) {
      if (details.size() >= org.viewstudio.api.Problems.MAX_DETAILS) {
        break;
      }
      details.add(new ApiException.Detail(u.name(), detail.apply(u)));
    }
    ObjectNode o = Json.errorBody(ApiException.conflict(kindLabel + " is used", details));
    o.put("error", IN_USE);
    ArrayNode a = o.putArray("usedBy");
    users.stream().limit(Limits.IN_USE_LISTED).forEach(u -> a.add(user(u)));
    o.put("count", users.size());
    return o;
  }

  static final String IN_USE = "IN_USE";

  // ---------------------------------------------------------------------------------------------------------------

  private static List<User> viewUsers(
      Connection c,
      String realm,
      String kind,
      String ref,
      String needle,
      String joinedName,
      Visibility visibility,
      boolean needsDefs)
      throws SQLException {
    List<ViewScan> candidates = SCANS.views(c, realm, null, needle, joinedName);
    Function<String, DependencyScanner.WidgetDef> defs = needsDefs ? widgetDefs(c, realm, candidates) : n -> null;
    List<User> out = new ArrayList<>();
    for (ViewScan v : candidates) {
      if (!visibility.drafts() && ViewStore.DRAFT.equals(v.status())) {
        continue;
      }
      if (DependencyScanner.VIEW.equals(kind) && v.name().equals(ref)) {
        continue;
      }
      for (Ref r : DependencyScanner.view(input(v), defs)) {
        if (r.kind().equals(kind) && r.ref().equals(ref)) {
          out.add(
              new User(DependencyScanner.VIEW, v.id(), v.name(), v.displayName(), v.viewType(), v.status(), false,
                  r.role(), r.paths()));
        }
      }
    }
    return out;
  }

  /**
   * The user widgets whose code asks for the key with a literal or whose manifest's {@code localizationKeys} names it
   * (exactly or by a prefix entry). Built-ins are never users (their texts are the {@code system} layer).
   */
  private static List<User> widgetKeyUsers(Connection c, String realm, String key, Visibility visibility)
      throws SQLException {
    List<User> out = new ArrayList<>();
    for (PackagingStore.WidgetCodeScan w : SCANS.widgetCode(c, realm, null, key)) {
      if (!visibility.unpublishedWidgets() && w.version() == 0) {
        continue;
      }
      List<String> paths = new ArrayList<>();
      if (DependencyScanner.codeKeys(w.code()).contains(key)) {
        paths.add(DependencyScanner.CODE_PATH);
      }
      List<String> entries = DependencyScanner.manifestKeys(w.manifest());
      for (int i = 0; i < entries.size() && paths.size() < Limits.REFERENCE_PATHS; i++) {
        if (DependencyScanner.keyEntryMatches(entries.get(i), key)) {
          paths.add("manifest.localizationKeys[" + i + "]");
        }
      }
      if (!paths.isEmpty()) {
        out.add(
            new User(DependencyScanner.WIDGET, w.id(), w.name(), w.displayName(), null, w.status(), false,
                DependencyScanner.ROLE_TEXT, List.copyOf(paths)));
      }
    }
    return out;
  }

  private static List<User> menuUsers(Connection c, String realm, String kind, String ref, String needle)
      throws SQLException {
    List<User> out = new ArrayList<>();
    for (MenuScan m : SCANS.menus(c, realm, null, needle)) {
      if (DependencyScanner.MENU.equals(kind) && m.name().equals(ref)) {
        continue;
      }
      for (Ref r : DependencyScanner.menu(m.label(), m.items())) {
        if (r.kind().equals(kind) && r.ref().equals(ref)) {
          out.add(
              new User(DependencyScanner.MENU, m.id(), m.name(), m.label(), null, null, false, r.role(), r.paths()));
        }
      }
    }
    return out;
  }

  static DependencyScanner.ViewInput input(ViewScan v) {
    return new DependencyScanner.ViewInput(v.displayName(), v.layoutName(), v.themeName(), v.content());
  }

  /**
   * The widget definitions the views need: the effective manifest (published, or the draft before the first publish)
   * of every widget type their nodes use, read in one query.
   */
  static Function<String, DependencyScanner.WidgetDef> widgetDefs(Connection c, String realm, List<ViewScan> views)
      throws SQLException {
    Set<String> types = new HashSet<>();
    for (ViewScan v : views) {
      for (Ref r : DependencyScanner.view(new DependencyScanner.ViewInput(null, null, null, v.content()), n -> null)) {
        if (DependencyScanner.WIDGET.equals(r.kind())) {
          types.add(r.ref());
        }
      }
    }
    Map<String, DependencyScanner.WidgetDef> defs = new HashMap<>();
    if (!types.isEmpty()) {
      for (WidgetScan w : SCANS.widgets(c, realm, types, null)) {
        defs.put(w.name(), new DependencyScanner.WidgetDef(w.manifest(), w.builtin()));
      }
    }
    return defs::get;
  }

  private static boolean visibleView(Connection c, String realm, String name, Visibility visibility)
      throws SQLException {
    return SCANS.views(c, realm, List.of(name), null, null).stream()
        .anyMatch(v -> visibility.drafts() || !ViewStore.DRAFT.equals(v.status()));
  }

  /** True when a locale row of the realm or the {@code system} layer has the key. */
  static boolean keyExists(Connection c, String realm, String key) throws SQLException {
    if (SystemTexts.tokens().has(key)) {
      return true;
    }
    for (LocalizationStore.LocaleRow row : LOCALES.findMany(c, realm, LOCALES.locales(c, realm))) {
      if (row.tokens() != null && row.tokens().has(key)) {
        return true;
      }
    }
    return false;
  }
}
