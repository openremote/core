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

package org.viewstudio.packaging;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.SortedMap;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.UUID;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.builtin.BuiltinWidgets;
import org.viewstudio.store.Stale;
import org.viewstudio.validation.LibraryFiles;
import org.viewstudio.web.ImportMaps;
import org.viewstudio.web.ImportMaps.LibraryRef;

/**
 * An in-memory realm for the packaging tests: the export source, the import target and the import writer at once.
 * {@link #copy()} gives an independent copy, so a test can run an import on a copy and keep or drop it like a
 * transaction.
 */
final class FakeRealm implements ExportPlanner.ExportSource, ImportPlanner.Target, ImportPlanner.Writer {

  /** The built-in definitions shipped in the JAR (the test class path has the same resources). */
  static final List<BuiltinWidgets.Definition> SHIPPED =
      BuiltinWidgets.load(BuiltinWidgets.classpath(FakeRealm.class.getClassLoader())).definitions();

  static BuiltinWidgets.Definition shipped(String name) {
    return SHIPPED.stream().filter(d -> d.name().equals(name)).findFirst().orElseThrow();
  }

  static final class W {
    UUID id = UUID.randomUUID();
    int revision = 1;
    boolean builtin;
    int version;
    String status = "DRAFT";
    boolean isContainer;
    String code;
    String css;
    ObjectNode manifest;
    List<String> dependencies = List.of();
    String user;

    W copy() {
      W w = new W();
      w.id = id;
      w.revision = revision;
      w.builtin = builtin;
      w.version = version;
      w.status = status;
      w.isContainer = isContainer;
      w.code = code;
      w.css = css;
      w.manifest = manifest == null ? null : manifest.deepCopy();
      w.dependencies = dependencies;
      w.user = user;
      return w;
    }
  }

  static final class V {
    UUID id = UUID.randomUUID();
    int revision = 1;
    String displayName;
    String description;
    String viewType = "PAGE";
    String layout;
    boolean useLayoutTheme = true;
    String theme;
    String status = "DRAFT";
    int version;
    JsonNode parameters = Json.newObject();
    JsonNode content;
    String user;

    V copy() {
      V v = new V();
      v.id = id;
      v.revision = revision;
      v.displayName = displayName;
      v.description = description;
      v.viewType = viewType;
      v.layout = layout;
      v.useLayoutTheme = useLayoutTheme;
      v.theme = theme;
      v.status = status;
      v.version = version;
      v.parameters = parameters.deepCopy();
      v.content = content.deepCopy();
      v.user = user;
      return v;
    }
  }

  final String realm;
  final TreeMap<String, Bundle.Library> libraries = new TreeMap<>();
  final TreeMap<String, UUID> libraryIds = new TreeMap<>();
  final TreeMap<String, W> widgets = new TreeMap<>();
  final TreeMap<String, V> views = new TreeMap<>();
  final TreeMap<String, ImportPlanner.MenuState> menus = new TreeMap<>();
  final TreeMap<String, ImportPlanner.ThemeState> themes = new TreeMap<>();
  final TreeMap<String, ImportPlanner.StateState> states = new TreeMap<>();
  final TreeMap<String, ImportPlanner.LocaleState> locales = new TreeMap<>();
  final List<String> writes = new ArrayList<>();
  /** What {@link #shippedBuiltins} answers and {@link #syncBuiltins} installs. */
  List<BuiltinWidgets.Definition> definitions = SHIPPED;
  /** When set, {@link #syncBuiltins} fails after it changed the rows (like a database error in the sync). */
  boolean failSync;

  FakeRealm(String realm) {
    this.realm = realm;
  }

  FakeRealm copy() {
    FakeRealm r = new FakeRealm(realm);
    r.definitions = definitions;
    r.failSync = failSync;
    r.libraries.putAll(libraries);
    r.libraryIds.putAll(libraryIds);
    widgets.forEach((k, v) -> r.widgets.put(k, v.copy()));
    views.forEach((k, v) -> r.views.put(k, v.copy()));
    r.menus.putAll(menus);
    r.themes.putAll(themes);
    r.states.putAll(states);
    locales.forEach((k, v) -> r.locales.put(k, new ImportPlanner.LocaleState(v.revision(), v.tokens().deepCopy())));
    return r;
  }

  /** A comparable snapshot of the whole realm (without ids). */
  String snapshot() {
    StringBuilder b = new StringBuilder();
    libraries.forEach((k, v) -> b.append("lib ").append(k).append('\n'));
    widgets.forEach((k, v) -> b.append("widget ").append(k).append(' ').append(v.version).append(' ').append(v.revision)
        .append(' ').append(v.status).append(' ').append(v.dependencies).append(' ').append(v.code).append('\n'));
    views.forEach((k, v) -> b.append("view ").append(k).append(' ').append(v.status).append(' ').append(v.revision)
        .append(' ').append(v.layout).append(' ').append(v.theme).append(' ').append(Json.write(v.content)).append('\n'));
    menus.forEach((k, v) -> b.append("menu ").append(k).append(' ').append(v.revision()).append(Json.write(v.items())).append('\n'));
    themes.forEach((k, v) -> b.append("theme ").append(k).append(' ').append(v.revision()).append(v.isDefault()).append('\n'));
    states.forEach((k, v) -> b.append("state ").append(k).append(' ').append(v.revision()).append('\n'));
    locales.forEach((k, v) -> b.append("locale ").append(k).append(' ').append(v.revision()).append(Json.write(v.tokens())).append('\n'));
    return b.toString();
  }

  // ----- setup helpers

  /**
   * A built-in row as the sync leaves it: the shipped definition, published (version 1) against {@code dependencies}
   * when {@code published}, else a draft (version 0), as in a realm without the libraries it imports.
   */
  W shippedBuiltin(String name, boolean published, List<String> dependencies) {
    BuiltinWidgets.Definition d = shipped(name);
    W w = new W();
    w.builtin = true;
    w.version = published ? 1 : 0;
    w.status = published ? "PUBLISHED" : "DRAFT";
    w.code = d.code();
    w.css = d.css();
    w.manifest = (ObjectNode) d.manifest().deepCopy();
    w.isContainer = d.isContainer();
    w.dependencies = published ? List.copyOf(dependencies) : List.of();
    w.user = BuiltinWidgets.USER;
    widgets.put(name, w);
    return w;
  }

  V view(String name, String type, JsonNode content, boolean published) {
    V v = new V();
    v.displayName = name;
    v.viewType = type;
    v.content = content;
    v.status = published ? "PUBLISHED" : "DRAFT";
    v.version = published ? 1 : 0;
    views.put(name, v);
    return v;
  }

  // ----- ExportSource

  @Override
  public Optional<DependencyScanner.Found> find(String kind, String name) {
    switch (kind) {
      case "view" -> {
        V v = views.get(name);
        return v == null ? Optional.empty() : Optional.of(new DependencyScanner.Found(
            DependencyScanner.view(new DependencyScanner.ViewInput(v.displayName, v.layout, v.theme, v.content),
                n -> widgets.containsKey(n) ? new DependencyScanner.WidgetDef(widgets.get(n).manifest, widgets.get(n).builtin) : null),
            null));
      }
      case "widget" -> {
        W w = widgets.get(name);
        return w == null ? Optional.empty() : Optional.of(new DependencyScanner.Found(
            DependencyScanner.widget(w.dependencies, w.code, w.manifest, w.builtin, prefix -> {
              java.util.TreeSet<String> keys = new java.util.TreeSet<>();
              locales.values().forEach(l -> l.tokens().fieldNames().forEachRemaining(k -> {
                if (k.startsWith(prefix)) {
                  keys.add(k);
                }
              }));
              return keys;
            }), null));
      }
      case "library" -> {
        return libraries.containsKey(name) ? Optional.of(new DependencyScanner.Found(List.of(), null)) : Optional.empty();
      }
      case "menu" -> {
        ImportPlanner.MenuState m = menus.get(name);
        return m == null ? Optional.empty() : Optional.of(new DependencyScanner.Found(DependencyScanner.menu(m.label(), m.items()), null));
      }
      case "theme" -> {
        return themes.containsKey(name) ? Optional.of(new DependencyScanner.Found(List.of(), null)) : Optional.empty();
      }
      case "state" -> {
        ImportPlanner.StateState s = states.get(name);
        return s == null ? Optional.empty() : Optional.of(new DependencyScanner.Found(DependencyScanner.state(s.displayName(), s.rules()), null));
      }
      case "localizationKey" -> {
        return locales.values().stream().anyMatch(l -> l.tokens().has(name))
            ? Optional.of(new DependencyScanner.Found(List.of(), null))
            : Optional.empty();
      }
      default -> {
        return Optional.empty();
      }
    }
  }

  @Override
  public Optional<ObjectNode> viewDocument(String name) {
    V v = views.get(name);
    if (v == null) {
      return Optional.empty();
    }
    ObjectNode o = Json.newObject();
    o.put("name", name);
    o.put("displayName", v.displayName);
    if (v.description != null) {
      o.put("description", v.description);
    }
    o.put("viewType", v.viewType);
    if (v.layout != null) {
      o.put("layout", v.layout);
    }
    o.put("useLayoutTheme", v.useLayoutTheme);
    if (v.theme != null) {
      o.put("theme", v.theme);
    }
    o.set("parameters", v.parameters.deepCopy());
    o.set("content", v.content.deepCopy());
    o.put("published", "PUBLISHED".equals(v.status));
    return Optional.of(o);
  }

  @Override
  public Optional<ExportPlanner.WidgetData> widgetData(String name) {
    W w = widgets.get(name);
    if (w == null) {
      return Optional.empty();
    }
    return Optional.of(new ExportPlanner.WidgetData(
        w.builtin, w.version, w.version > 0 ? w.manifest.deepCopy() : null, w.code, w.css,
        w.version > 0 ? w.dependencies : List.of()));
  }

  @Override
  public Optional<Bundle.Library> libraryFile(String key) {
    return Optional.ofNullable(libraries.get(key));
  }

  @Override
  public Optional<ObjectNode> menuDocument(String name) {
    ImportPlanner.MenuState m = menus.get(name);
    if (m == null) {
      return Optional.empty();
    }
    ObjectNode o = Json.newObject().put("name", name);
    if (m.label() != null) {
      o.put("label", m.label());
    }
    if (m.icon() != null) {
      o.put("icon", m.icon());
    }
    o.set("allowedRoles", m.allowedRoles());
    o.set("items", m.items());
    return Optional.of(o);
  }

  @Override
  public Optional<ObjectNode> themeDocument(String name) {
    ImportPlanner.ThemeState t = themes.get(name);
    if (t == null) {
      return Optional.empty();
    }
    ObjectNode o = Json.newObject().put("name", name).put("displayName", t.displayName());
    if (t.description() != null) {
      o.put("description", t.description());
    }
    o.put("isDefault", false);
    o.set("tokens", t.tokens());
    return Optional.of(o);
  }

  @Override
  public Optional<ObjectNode> stateDocument(String name) {
    ImportPlanner.StateState s = states.get(name);
    if (s == null) {
      return Optional.empty();
    }
    ObjectNode o = Json.newObject().put("name", name).put("displayName", s.displayName());
    o.put("baseType", s.baseType());
    o.set("rules", s.rules());
    return Optional.of(o);
  }

  @Override
  public SortedMap<String, SortedMap<String, String>> localization() {
    SortedMap<String, SortedMap<String, String>> out = new TreeMap<>();
    locales.forEach((l, s) -> {
      SortedMap<String, String> m = new TreeMap<>();
      s.tokens().properties().forEach(e -> m.put(e.getKey(), e.getValue().path("value").asText()));
      out.put(l, m);
    });
    return out;
  }

  // ----- Target

  @Override
  public Optional<ImportPlanner.LibraryState> library(String packageName, String version) {
    String key = packageName + "@" + version;
    Bundle.Library l = libraries.get(key);
    return l == null ? Optional.empty()
        : Optional.of(new ImportPlanner.LibraryState(libraryIds.get(key), LibraryFiles.sha256Hex(l.content())));
  }

  @Override
  public List<LibraryRef> libraries() {
    List<LibraryRef> out = new ArrayList<>();
    libraries.values().forEach(l -> out.add(new LibraryRef(l.packageName(), l.version(), l.format(), l.entryFile())));
    return out;
  }

  @Override
  public Optional<ImportPlanner.WidgetState> widget(String name) {
    W w = widgets.get(name);
    return w == null ? Optional.empty() : Optional.of(new ImportPlanner.WidgetState(
        w.id, w.revision, w.builtin, w.version, w.status, w.isContainer, w.version > 0 ? w.code : null,
        w.version > 0 ? w.css : null, w.version > 0 ? w.manifest : null, w.manifest, w.dependencies));
  }

  @Override
  public Optional<ImportPlanner.ViewState> view(String name) {
    V v = views.get(name);
    return v == null ? Optional.empty() : Optional.of(new ImportPlanner.ViewState(
        v.id, v.revision, v.displayName, v.description, v.viewType, v.layout, v.useLayoutTheme, v.theme, v.status,
        v.parameters, v.content));
  }

  @Override
  public Optional<ImportPlanner.MenuState> menu(String name) {
    return Optional.ofNullable(menus.get(name));
  }

  @Override
  public Optional<ImportPlanner.ThemeState> theme(String name) {
    return Optional.ofNullable(themes.get(name));
  }

  @Override
  public Optional<ImportPlanner.StateState> state(String name) {
    return Optional.ofNullable(states.get(name));
  }

  @Override
  public Optional<ImportPlanner.LocaleState> locale(String locale) {
    return Optional.ofNullable(locales.get(locale));
  }

  @Override
  public int localeCount() {
    return locales.size();
  }

  @Override
  public boolean hasKey(String key) {
    return locales.values().stream().anyMatch(l -> l.tokens().has(key));
  }

  @Override
  public boolean hasKeyPrefix(String prefix) {
    return locales.values().stream().anyMatch(l -> {
      for (java.util.Iterator<String> it = l.tokens().fieldNames(); it.hasNext(); ) {
        if (it.next().startsWith(prefix)) {
          return true;
        }
      }
      return false;
    });
  }

  @Override
  public List<BuiltinWidgets.Definition> shippedBuiltins() {
    return definitions;
  }

  // ----- Writer

  @Override
  public void createLibrary(Bundle.Library library) {
    writes.add("library " + library.key());
    libraries.put(library.key(), library);
    libraryIds.put(library.key(), UUID.randomUUID());
  }

  /**
   * The built-in sync of {@code BuiltinWidgets.syncOne} on the in-memory rows, with its decision functions
   * ({@link BuiltinWidgets#resolve}, {@link BuiltinWidgets#plan}). A row here has one code side (draft = published).
   */
  @Override
  public Set<String> syncBuiltins() {
    writes.add("sync builtins");
    ImportMaps.ImportMap map = ImportMaps.build(realm, libraries());
    for (BuiltinWidgets.Definition d : definitions) {
      W cur = widgets.get(d.name());
      BuiltinWidgets.Existing e = null;
      if (cur != null) {
        String hash = BuiltinWidgets.hash(cur.code, cur.css, cur.manifest);
        e = new BuiltinWidgets.Existing(cur.builtin, cur.version, hash, cur.version > 0 ? hash : null, cur.dependencies);
      }
      BuiltinWidgets.Resolution r = BuiltinWidgets.resolve(d.imports(), map);
      BuiltinWidgets.Plan p = BuiltinWidgets.plan(d.hash(), e, r);
      if (p.skip()) {
        continue;
      }
      if (p.insert()) {
        cur = new W();
        cur.builtin = true;
        cur.revision = 0;
        widgets.put(d.name(), cur);
      }
      if (p.insert() || p.updateDraft()) {
        cur.code = d.code();
        cur.css = d.css();
        cur.manifest = (ObjectNode) d.manifest().deepCopy();
        cur.isContainer = d.isContainer();
        cur.revision++;
      }
      if (p.publish()) {
        writes.add("publish builtin " + d.name());
        cur.version++;
        cur.revision++;
        cur.status = "PUBLISHED";
        cur.dependencies = r.dependencies();
      }
    }
    if (failSync) {
      throw ApiException.unavailable("The database is not available");
    }
    Set<String> published = new TreeSet<>();
    widgets.forEach((n, w) -> {
      if (w.builtin && w.version > 0) {
        published.add(n);
      }
    });
    return published;
  }

  @Override
  public void createWidget(ImportPlanner.WidgetWrite w) {
    writes.add("widget " + w.name());
    if (widgets.containsKey(w.name())) {
      throw ApiException.conflict("A widget with this name exists");
    }
    W x = new W();
    fill(x, w);
    x.version = 1;
    x.revision = 2;
    widgets.put(w.name(), x);
  }

  @Override
  public void updateWidget(UUID id, int revision, ImportPlanner.WidgetWrite w) {
    writes.add("widget " + w.name());
    W x = widgets.get(w.name());
    Stale.check(x.revision, revision);
    fill(x, w);
    x.version++;
    x.revision += 2;
  }

  private static void fill(W x, ImportPlanner.WidgetWrite w) {
    x.code = w.code();
    x.css = w.css();
    x.manifest = w.manifest();
    x.isContainer = w.isContainer();
    x.dependencies = w.dependencies();
    x.status = "PUBLISHED";
  }

  @Override
  public void createTheme(ImportPlanner.ThemeWrite t) {
    writes.add("theme " + t.name());
    themes.put(t.name(), new ImportPlanner.ThemeState(UUID.randomUUID(), 1, t.displayName(), t.description(), t.isDefault(), t.tokens()));
  }

  @Override
  public void updateTheme(UUID id, int revision, ImportPlanner.ThemeWrite t) {
    writes.add("theme " + t.name());
    ImportPlanner.ThemeState cur = themes.get(t.name());
    Stale.check(cur.revision(), revision);
    themes.put(t.name(), new ImportPlanner.ThemeState(id, revision + 1, t.displayName(), t.description(), t.isDefault(), t.tokens()));
  }

  @Override
  public void createState(ImportPlanner.StateWrite s) {
    writes.add("state " + s.name());
    states.put(s.name(), new ImportPlanner.StateState(UUID.randomUUID(), 1, s.displayName(), s.description(), s.baseType(), s.rules()));
  }

  @Override
  public void updateState(UUID id, int revision, ImportPlanner.StateWrite s) {
    writes.add("state " + s.name());
    Stale.check(states.get(s.name()).revision(), revision);
    states.put(s.name(), new ImportPlanner.StateState(id, revision + 1, s.displayName(), s.description(), s.baseType(), s.rules()));
  }

  @Override
  public void createLocale(String locale, ObjectNode tokens) {
    writes.add("locale " + locale);
    locales.put(locale, new ImportPlanner.LocaleState(1, tokens.deepCopy()));
  }

  @Override
  public void updateLocale(String locale, int revision, ObjectNode tokens) {
    writes.add("locale " + locale);
    Stale.check(locales.get(locale).revision(), revision);
    locales.put(locale, new ImportPlanner.LocaleState(revision + 1, tokens.deepCopy()));
  }

  @Override
  public UUID createView(ImportPlanner.ViewWrite v) {
    writes.add("view " + v.name());
    requireNames(v);
    V x = new V();
    fill(x, v);
    views.put(v.name(), x);
    return x.id;
  }

  @Override
  public void updateView(UUID id, int revision, ImportPlanner.ViewWrite v) {
    writes.add("view " + v.name());
    requireNames(v);
    V x = views.get(v.name());
    Stale.check(x.revision, revision);
    fill(x, v);
    x.revision++;
  }

  private void requireNames(ImportPlanner.ViewWrite v) {
    if (v.layout() != null && !views.containsKey(v.layout())) {
      throw ApiException.validation("unknown layout " + v.layout());
    }
    if (v.theme() != null && !themes.containsKey(v.theme())) {
      throw ApiException.validation("unknown theme " + v.theme());
    }
  }

  private static void fill(V x, ImportPlanner.ViewWrite v) {
    x.displayName = v.displayName();
    x.description = v.description();
    x.viewType = v.viewType();
    x.layout = v.layout();
    x.useLayoutTheme = v.useLayoutTheme();
    x.theme = v.theme();
    x.parameters = v.parameters();
    x.content = v.content();
  }

  @Override
  public void publishView(UUID id) {
    for (Map.Entry<String, V> e : views.entrySet()) {
      if (e.getValue().id.equals(id)) {
        writes.add("publish " + e.getKey());
        e.getValue().status = "PUBLISHED";
        e.getValue().version++;
        e.getValue().revision++;
        return;
      }
    }
    throw ApiException.notFound("View not found");
  }

  @Override
  public void createMenu(ImportPlanner.MenuWrite m) throws SQLException {
    writes.add("menu " + m.name());
    menus.put(m.name(), new ImportPlanner.MenuState(UUID.randomUUID(), 1, m.label(), m.icon(), m.allowedRoles(), m.items()));
  }

  @Override
  public void updateMenu(UUID id, int revision, ImportPlanner.MenuWrite m) {
    writes.add("menu " + m.name());
    Stale.check(menus.get(m.name()).revision(), revision);
    menus.put(m.name(), new ImportPlanner.MenuState(id, revision + 1, m.label(), m.icon(), m.allowedRoles(), m.items()));
  }
}
