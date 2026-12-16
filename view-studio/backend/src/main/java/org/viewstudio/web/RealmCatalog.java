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
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.SortedMap;
import java.util.TreeMap;
import java.util.TreeSet;
import org.viewstudio.api.Json;
import org.viewstudio.db.DbException;
import org.viewstudio.i18n.SystemTexts;
import org.viewstudio.packaging.Bundle;
import org.viewstudio.packaging.DependencyScanner;
import org.viewstudio.packaging.DependencyScanner.Found;
import org.viewstudio.packaging.ExportPlanner;
import org.viewstudio.store.LibraryStore;
import org.viewstudio.store.LibraryStore.LibraryRow;
import org.viewstudio.store.LocalizationStore;
import org.viewstudio.store.LocalizationStore.LocaleRow;
import org.viewstudio.store.MenuStore;
import org.viewstudio.store.PackagingStore;
import org.viewstudio.store.PackagingStore.MenuScan;
import org.viewstudio.store.PackagingStore.StateScan;
import org.viewstudio.store.PackagingStore.ViewScan;
import org.viewstudio.store.PackagingStore.WidgetScan;
import org.viewstudio.store.StateStore;
import org.viewstudio.store.ThemeStore;
import org.viewstudio.store.ViewStore;
import org.viewstudio.store.WidgetStore;
import org.viewstudio.store.WidgetStore.WidgetRow;
import org.viewstudio.validation.LocalizationValidator;

/**
 * The objects of one realm, read through one connection, for the dependency closure ({@code GET /dependencies}) and
 * the export. Rows are read on first use and cached for the request. What a caller may not see (a {@code DRAFT} view
 * without W, a widget that was never published without A) is treated as not existing.
 */
final class RealmCatalog implements ExportPlanner.ExportSource {

  private static final PackagingStore SCANS = new PackagingStore();
  private static final WidgetStore WIDGETS = new WidgetStore();
  private static final LibraryStore LIBRARIES = new LibraryStore();
  private static final MenuStore MENUS = new MenuStore();
  private static final ThemeStore THEMES = new ThemeStore();
  private static final StateStore STATES = new StateStore();
  private static final LocalizationStore LOCALES = new LocalizationStore();

  private final Connection c;
  private final String realm;
  private final UsageScan.Visibility visibility;
  private final Map<String, Optional<ViewScan>> views = new HashMap<>();
  private final Map<String, Optional<WidgetScan>> widgets = new HashMap<>();
  private final Map<String, Optional<MenuScan>> menus = new HashMap<>();
  private final Map<String, Optional<StateScan>> states = new HashMap<>();
  private final Map<String, Optional<ThemeStore.ThemeRow>> themes = new HashMap<>();
  private final Map<String, Optional<LibraryRow>> libraries = new HashMap<>();
  private final Map<String, Optional<PackagingStore.WidgetCodeScan>> codes = new HashMap<>();
  private SortedMap<String, ObjectNode> locales;
  private TreeSet<String> knownKeys;

  RealmCatalog(Connection c, String realm, UsageScan.Visibility visibility) {
    this.c = c;
    this.realm = realm;
    this.visibility = visibility;
  }

  @Override
  public Optional<Found> find(String kind, String name) {
    try {
      return switch (kind) {
        case DependencyScanner.VIEW -> viewRow(name).map(v -> {
          ObjectNode a = Json.newObject();
          a.put("displayName", v.displayName());
          a.put("viewType", v.viewType());
          a.put("status", v.status());
          a.put("version", v.version());
          return new Found(DependencyScanner.view(UsageScan.input(v), this::widgetDef), a);
        });
        case DependencyScanner.WIDGET -> widgetRow(name).map(w -> {
          ObjectNode a = Json.newObject();
          a.put("displayName", w.displayName());
          a.put("builtin", w.builtin());
          a.put("status", w.status());
          a.put("version", w.version());
          // A built-in is never packed, but the libraries it is published against are dependencies like those of
          // any widget (docs/packaging.md): without them the built-in stays unpublished in a realm that lacks them. The
          // keys its code uses are system texts and are not references.
          if (w.builtin()) {
            return new Found(DependencyScanner.widget(w.dependencies()), a);
          }
          String code = sql(() -> widgetCode(name)).map(PackagingStore.WidgetCodeScan::code).orElse(null);
          return new Found(
              DependencyScanner.widget(w.dependencies(), code, w.manifest(), false, this::keysWithPrefix), a);
        });
        case DependencyScanner.LIBRARY -> libraryRow(name).map(l -> {
          ObjectNode a = Json.newObject();
          a.put("format", l.format());
          return new Found(List.of(), a);
        });
        case DependencyScanner.MENU -> menuRow(name).map(m -> {
          ObjectNode a = Json.newObject();
          if (m.label() != null) {
            a.put("displayName", m.label());
          }
          return new Found(DependencyScanner.menu(m.label(), m.items()), a);
        });
        case DependencyScanner.THEME -> themeRow(name).map(t -> {
          ObjectNode a = Json.newObject();
          a.put("displayName", t.displayName());
          return new Found(List.of(), a);
        });
        case DependencyScanner.STATE -> stateRow(name).map(s -> {
          ObjectNode a = Json.newObject();
          a.put("displayName", s.displayName());
          return new Found(DependencyScanner.state(s.displayName(), s.rules()), a);
        });
        case DependencyScanner.KEY -> {
          ObjectNode a = Json.newObject();
          ArrayNode l = a.putArray("locales");
          if (SystemTexts.tokens().has(name)) {
            l.add(LocalizationValidator.SYSTEM);
          }
          for (Map.Entry<String, ObjectNode> e : locales().entrySet()) {
            if (e.getValue().has(name)) {
              l.add(e.getKey());
            }
          }
          yield l.isEmpty() ? Optional.empty() : Optional.of(new Found(List.of(), a));
        }
        default -> Optional.empty();
      };
    } catch (SQLException e) {
      throw new DbException("dependency read failed", e);
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Export documents (docs/packaging.md, "Bundle format")

  @Override
  public Optional<ObjectNode> viewDocument(String name) {
    return sql(() -> viewRow(name)).map(v -> {
      ObjectNode o = Json.newObject();
      o.put("name", v.name());
      o.put("displayName", v.displayName());
      if (v.description() != null) {
        o.put("description", v.description());
      }
      o.put("viewType", v.viewType());
      if (v.layoutName() != null) {
        o.put("layout", v.layoutName());
      }
      o.put("useLayoutTheme", v.useLayoutTheme());
      if (v.themeName() != null) {
        o.put("theme", v.themeName());
      }
      o.set("parameters", v.parameters() == null ? Json.newObject() : v.parameters().deepCopy());
      o.set("content", v.content() == null ? Json.newObject() : v.content().deepCopy());
      o.put("published", ViewStore.PUBLISHED.equals(v.status()));
      return o;
    });
  }

  @Override
  public Optional<ExportPlanner.WidgetData> widgetData(String name) {
    return sql(() -> {
      Optional<WidgetScan> w = widgetRow(name);
      if (w.isEmpty()) {
        return Optional.empty();
      }
      if (w.get().builtin() || w.get().version() <= 0) {
        return Optional.of(
            new ExportPlanner.WidgetData(
                w.get().builtin(), w.get().version(), null, null, null,
                w.get().version() > 0 ? w.get().dependencies() : List.of()));
      }
      Optional<WidgetRow> row = WIDGETS.find(c, realm, w.get().id(), false);
      if (row.isEmpty() || row.get().published() == null || row.get().published().manifest() == null
          || !row.get().published().manifest().isObject()) {
        return Optional.of(new ExportPlanner.WidgetData(false, 0, null, null, null, List.of()));
      }
      WidgetStore.WidgetCode p = row.get().published();
      return Optional.of(
          new ExportPlanner.WidgetData(
              false, row.get().version(), (ObjectNode) p.manifest().deepCopy(), p.code(),
              p.css() == null ? "" : p.css(), w.get().dependencies()));
    });
  }

  @Override
  public Optional<Bundle.Library> libraryFile(String key) {
    return sql(() -> {
      Optional<LibraryRow> l = libraryRow(key);
      if (l.isEmpty()) {
        return Optional.empty();
      }
      Optional<byte[]> content = LIBRARIES.content(c, realm, l.get().id());
      return content.map(
          bytes -> new Bundle.Library(
              l.get().packageName(), l.get().version(), l.get().format(), l.get().entryFile(), l.get().contentType(),
              bytes));
    });
  }

  @Override
  public Optional<ObjectNode> menuDocument(String name) {
    return sql(() -> MENUS.findByName(c, realm, name)).map(m -> {
      ObjectNode o = Json.newObject();
      o.put("name", m.name());
      if (m.label() != null) {
        o.put("label", m.label());
      }
      if (m.icon() != null) {
        o.put("icon", m.icon());
      }
      o.set("allowedRoles", m.allowedRoles() == null ? Json.newArray() : m.allowedRoles());
      o.set("items", m.items() == null ? Json.newArray() : m.items());
      return o;
    });
  }

  @Override
  public Optional<ObjectNode> themeDocument(String name) {
    return sql(() -> themeRow(name)).map(t -> {
      ObjectNode o = Json.newObject();
      o.put("name", t.name());
      o.put("displayName", t.displayName());
      if (t.description() != null) {
        o.put("description", t.description());
      }
      o.put("isDefault", false);
      o.set("tokens", t.tokens() == null ? Json.newObject() : t.tokens());
      return o;
    });
  }

  @Override
  public Optional<ObjectNode> stateDocument(String name) {
    return sql(() -> STATES.findByName(c, realm, name)).map(s -> {
      ObjectNode o = Json.newObject();
      o.put("name", s.name());
      o.put("displayName", s.displayName());
      if (s.description() != null) {
        o.put("description", s.description());
      }
      o.put("baseType", s.baseType());
      o.set("rules", s.rules() == null ? Json.newArray() : s.rules());
      return o;
    });
  }

  @Override
  public SortedMap<String, SortedMap<String, String>> localization() {
    SortedMap<String, SortedMap<String, String>> out = new TreeMap<>();
    sql(() -> {
      for (Map.Entry<String, ObjectNode> e : locales().entrySet()) {
        SortedMap<String, String> texts = new TreeMap<>();
        for (Map.Entry<String, JsonNode> t : e.getValue().properties()) {
          JsonNode v = t.getValue().get("value");
          if (v != null && v.isTextual()) {
            texts.put(t.getKey(), v.textValue());
          }
        }
        out.put(e.getKey(), texts);
      }
      return null;
    });
    return out;
  }

  // ---------------------------------------------------------------------------------------------------------------

  Optional<ViewScan> viewRow(String name) throws SQLException {
    Optional<ViewScan> v = views.get(name);
    if (v == null) {
      v = SCANS.views(c, realm, List.of(name), null, null).stream().findFirst();
      views.put(name, v);
    }
    return v.filter(x -> visibility.drafts() || !ViewStore.DRAFT.equals(x.status()));
  }

  Optional<WidgetScan> widgetRow(String name) throws SQLException {
    Optional<WidgetScan> w = widgets.get(name);
    if (w == null) {
      w = SCANS.widgets(c, realm, List.of(name), null).stream().findFirst();
      widgets.put(name, w);
    }
    return w.filter(x -> visibility.unpublishedWidgets() || x.version() > 0);
  }

  /** The effective code of a user widget (read once per request). */
  private Optional<PackagingStore.WidgetCodeScan> widgetCode(String name) throws SQLException {
    Optional<PackagingStore.WidgetCodeScan> w = codes.get(name);
    if (w == null) {
      w = SCANS.widgetCode(c, realm, List.of(name), null).stream().findFirst();
      codes.put(name, w);
    }
    return w;
  }

  /**
   * The keys of the realm's locales and of the {@code system} layer that start with {@code prefix} (a prefix entry
   * of a widget manifest's {@code localizationKeys}).
   */
  private List<String> keysWithPrefix(String prefix) {
    if (knownKeys == null) {
      TreeSet<String> all = new TreeSet<>();
      SystemTexts.tokens().fieldNames().forEachRemaining(all::add);
      sql(() -> {
        locales().values().forEach(t -> t.fieldNames().forEachRemaining(all::add));
        return null;
      });
      knownKeys = all;
    }
    List<String> out = new ArrayList<>();
    for (String k : knownKeys.tailSet(prefix)) {
      if (!k.startsWith(prefix)) {
        break;
      }
      out.add(k);
    }
    return out;
  }

  private DependencyScanner.WidgetDef widgetDef(String name) {
    return sql(() -> widgetRow(name))
        .map(w -> new DependencyScanner.WidgetDef(w.manifest(), w.builtin()))
        .orElse(null);
  }

  private Optional<LibraryRow> libraryRow(String key) throws SQLException {
    Optional<LibraryRow> l = libraries.get(key);
    if (l == null) {
      String[] k = UsageScan.libraryKey(key);
      l = k == null ? Optional.empty() : LIBRARIES.find(c, realm, k[0], k[1]);
      libraries.put(key, l);
    }
    return l;
  }

  private Optional<MenuScan> menuRow(String name) throws SQLException {
    Optional<MenuScan> m = menus.get(name);
    if (m == null) {
      m = SCANS.menus(c, realm, List.of(name), null).stream().findFirst();
      menus.put(name, m);
    }
    return m;
  }

  private Optional<StateScan> stateRow(String name) throws SQLException {
    Optional<StateScan> s = states.get(name);
    if (s == null) {
      s = SCANS.states(c, realm, List.of(name), null).stream().findFirst();
      states.put(name, s);
    }
    return s;
  }

  private Optional<ThemeStore.ThemeRow> themeRow(String name) throws SQLException {
    Optional<ThemeStore.ThemeRow> t = themes.get(name);
    if (t == null) {
      t = THEMES.findByName(c, realm, name);
      themes.put(name, t);
    }
    return t;
  }

  /** Locale (without {@code system}) to stored tokens, every row of the realm, read once. */
  private SortedMap<String, ObjectNode> locales() throws SQLException {
    if (locales == null) {
      locales = new TreeMap<>();
      for (LocaleRow r : LOCALES.findMany(c, realm, LOCALES.locales(c, realm))) {
        if (!LocalizationValidator.SYSTEM.equals(r.locale()) && r.tokens() != null && r.tokens().isObject()) {
          locales.put(r.locale(), (ObjectNode) r.tokens());
        }
      }
    }
    return locales;
  }

  @FunctionalInterface
  private interface SqlRead<T> {
    T get() throws SQLException;
  }

  private static <T> T sql(SqlRead<T> read) {
    try {
      return read.get();
    } catch (SQLException e) {
      throw new DbException("dependency read failed", e);
    }
  }
}
