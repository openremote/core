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

import com.fasterxml.jackson.databind.node.ObjectNode;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import org.viewstudio.api.ApiException;
import org.viewstudio.builtin.BuiltinWidgets;
import org.viewstudio.i18n.SystemTexts;
import org.viewstudio.packaging.Bundle;
import org.viewstudio.packaging.ImportPlanner;
import org.viewstudio.packaging.ImportPlanner.LibraryState;
import org.viewstudio.packaging.ImportPlanner.LocaleState;
import org.viewstudio.packaging.ImportPlanner.MenuState;
import org.viewstudio.packaging.ImportPlanner.StateState;
import org.viewstudio.packaging.ImportPlanner.ThemeState;
import org.viewstudio.packaging.ImportPlanner.ViewState;
import org.viewstudio.packaging.ImportPlanner.WidgetState;
import org.viewstudio.store.LibraryStore;
import org.viewstudio.store.LibraryStore.NewLibrary;
import org.viewstudio.store.LocalizationStore;
import org.viewstudio.store.LocalizationStore.LocaleRow;
import org.viewstudio.store.MenuStore;
import org.viewstudio.store.MenuStore.MenuChange;
import org.viewstudio.store.MenuStore.NewMenu;
import org.viewstudio.store.PackagingStore;
import org.viewstudio.store.PackagingStore.ViewScan;
import org.viewstudio.store.PackagingStore.WidgetScan;
import org.viewstudio.store.StateStore;
import org.viewstudio.store.StateStore.NewState;
import org.viewstudio.store.StateStore.StateChange;
import org.viewstudio.store.ThemeStore;
import org.viewstudio.store.ThemeStore.NewTheme;
import org.viewstudio.store.ThemeStore.ThemeChange;
import org.viewstudio.store.ViewStore;
import org.viewstudio.store.ViewStore.NewView;
import org.viewstudio.store.ViewStore.ViewChange;
import org.viewstudio.store.WidgetStore;
import org.viewstudio.store.WidgetStore.DraftChange;
import org.viewstudio.store.WidgetStore.NamedWidget;
import org.viewstudio.store.WidgetStore.NewWidget;
import org.viewstudio.validation.LibraryFiles;

/**
 * The target realm of an import, read and written through one connection (one transaction): the
 * {@link ImportPlanner.Target} and {@link ImportPlanner.Writer} of the database. Every write goes through the same
 * store method as the normal endpoint (with its locks, quotas, unique names and revision checks); the audit members
 * get the importing user. An import that creates libraries also runs the built-in sync in the same transaction
 * ({@link #syncBuiltins}, docs/packaging.md); the caller takes the realm's built-in lock first
 * ({@link #lockBuiltins}) so that the lock order of the sync (built-ins before libraries) holds.
 */
final class RealmImport implements ImportPlanner.Target, ImportPlanner.Writer {

  private static final PackagingStore SCANS = new PackagingStore();
  private static final LibraryStore LIBRARIES = new LibraryStore();
  private static final WidgetStore WIDGETS = new WidgetStore();
  private static final ViewStore VIEWS = new ViewStore();
  private static final MenuStore MENUS = new MenuStore();
  private static final ThemeStore THEMES = new ThemeStore();
  private static final StateStore STATES = new StateStore();
  private static final LocalizationStore LOCALES = new LocalizationStore();

  private final Connection c;
  private final String realm;
  private final String user;
  private final BuiltinWidgets builtins;
  private Map<String, LocaleRow> locales;

  /** {@code builtins} may be null (no built-in definitions loaded): then nothing is synchronised or predicted. */
  RealmImport(Connection c, String realm, String user, BuiltinWidgets builtins) {
    this.c = c;
    this.realm = realm;
    this.user = user;
    this.builtins = builtins;
  }

  /**
   * Takes the realm's built-in lock for the rest of the transaction. Called before anything else of an import that
   * may create libraries: the sync inside the import takes the built-in lock and then the library lock, and every
   * other path takes them in that order too.
   */
  void lockBuiltins() throws SQLException {
    WIDGETS.lockBuiltins(c, realm);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Target

  @Override
  public Optional<LibraryState> library(String packageName, String version) throws SQLException {
    return LIBRARIES.find(c, realm, packageName, version).map(l -> new LibraryState(l.id(), l.sha256()));
  }

  @Override
  public List<ImportMaps.LibraryRef> libraries() throws SQLException {
    return WidgetLibraryResource.refs(LIBRARIES.list(c, realm));
  }

  @Override
  public Optional<WidgetState> widget(String name) throws SQLException {
    Optional<WidgetScan> scan = SCANS.widgets(c, realm, List.of(name), null).stream().findFirst();
    if (scan.isEmpty()) {
      return Optional.empty();
    }
    Optional<NamedWidget> w = WIDGETS.findByNameForUpdate(c, realm, name);
    if (w.isEmpty()) {
      return Optional.empty();
    }
    WidgetScan s = scan.get();
    NamedWidget n = w.get();
    return Optional.of(
        new WidgetState(
            n.id(), n.revision(), n.isBuiltin(), n.version(), s.status(), n.isContainer(), n.publishedCode(),
            n.publishedCss(), n.publishedManifest(), s.manifest(), n.dependencies()));
  }

  @Override
  public Optional<ViewState> view(String name) throws SQLException {
    return SCANS.views(c, realm, List.of(name), null, null).stream()
        .findFirst()
        .map(v -> new ViewState(
            v.id(), v.revision(), v.displayName(), v.description(), v.viewType(), v.layoutName(), v.useLayoutTheme(),
            v.themeName(), v.status(), v.parameters(), v.content()));
  }

  @Override
  public Optional<MenuState> menu(String name) throws SQLException {
    return MENUS.findByName(c, realm, name)
        .map(m -> new MenuState(m.id(), m.revision(), m.label(), m.icon(), m.allowedRoles(), m.items()));
  }

  @Override
  public Optional<ThemeState> theme(String name) throws SQLException {
    return THEMES.findByName(c, realm, name)
        .map(t -> new ThemeState(t.id(), t.revision(), t.displayName(), t.description(), t.isDefault(), t.tokens()));
  }

  @Override
  public Optional<StateState> state(String name) throws SQLException {
    return STATES.findByName(c, realm, name)
        .map(s -> new StateState(s.id(), s.revision(), s.displayName(), s.description(), s.baseType(), s.rules()));
  }

  @Override
  public Optional<LocaleState> locale(String locale) throws SQLException {
    LocaleRow r = locales().get(locale);
    if (r == null || r.tokens() == null || !r.tokens().isObject()) {
      return Optional.empty();
    }
    return Optional.of(new LocaleState(r.revision(), (ObjectNode) r.tokens()));
  }

  @Override
  public int localeCount() throws SQLException {
    return locales().size();
  }

  @Override
  public boolean hasKey(String key) throws SQLException {
    if (SystemTexts.tokens().has(key)) {
      return true;
    }
    for (LocaleRow r : locales().values()) {
      if (r.tokens() != null && r.tokens().has(key)) {
        return true;
      }
    }
    return false;
  }

  @Override
  public boolean hasKeyPrefix(String prefix) throws SQLException {
    for (java.util.Iterator<String> it = SystemTexts.tokens().fieldNames(); it.hasNext(); ) {
      if (it.next().startsWith(prefix)) {
        return true;
      }
    }
    for (LocaleRow r : locales().values()) {
      if (r.tokens() != null) {
        for (java.util.Iterator<String> it = r.tokens().fieldNames(); it.hasNext(); ) {
          if (it.next().startsWith(prefix)) {
            return true;
          }
        }
      }
    }
    return false;
  }

  private Map<String, LocaleRow> locales() throws SQLException {
    if (locales == null) {
      locales = new HashMap<>();
      for (LocaleRow r : LOCALES.findMany(c, realm, LOCALES.locales(c, realm))) {
        locales.put(r.locale(), r);
      }
    }
    return locales;
  }

  @Override
  public List<BuiltinWidgets.Definition> shippedBuiltins() {
    return builtins == null ? List.of() : builtins.definitions();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Writer

  @Override
  public void createLibrary(Bundle.Library lib) throws SQLException {
    LIBRARIES.insert(
        c,
        new NewLibrary(
            UUID.randomUUID(), realm, lib.packageName(), lib.version(), lib.format(), lib.entryFile(),
            LibraryFiles.mediaType(lib.contentType()), LibraryFiles.sha256Hex(lib.content()), lib.content(), user));
  }

  @Override
  public Set<String> syncBuiltins() throws SQLException {
    if (builtins != null) {
      builtins.syncIn(c, realm);
    }
    Set<String> published = new TreeSet<>();
    for (WidgetScan w : SCANS.widgets(c, realm, BuiltinWidgets.NAMES, null)) {
      if (w.builtin() && w.version() > 0) {
        published.add(w.name());
      }
    }
    return published;
  }

  @Override
  public void createWidget(ImportPlanner.WidgetWrite w) throws SQLException {
    UUID id = UUID.randomUUID();
    WIDGETS.insert(
        c,
        new NewWidget(
            id, realm, w.name(), w.displayName(), w.category(), w.icon(), w.isContainer(), w.code(), w.css(),
            w.manifest(), user));
    WIDGETS.publish(c, realm, id, revision(id), w.dependencies(), w.isContainer(), user);
  }

  @Override
  public void updateWidget(UUID id, int revision, ImportPlanner.WidgetWrite w) throws SQLException {
    WIDGETS.updateDraft(
        c,
        realm,
        id,
        revision,
        new DraftChange(w.displayName(), w.category(), w.icon(), w.code(), w.css(), w.manifest(), w.isContainer(), user));
    WIDGETS.publish(c, realm, id, revision(id), w.dependencies(), w.isContainer(), user);
  }

  private int revision(UUID widgetId) throws SQLException {
    return WIDGETS.find(c, realm, widgetId, false).orElseThrow().revision();
  }

  @Override
  public void createTheme(ImportPlanner.ThemeWrite t) throws SQLException {
    THEMES.insert(
        c,
        new NewTheme(UUID.randomUUID(), realm, t.name(), t.displayName(), t.description(), false, t.tokens(), user));
  }

  @Override
  public void updateTheme(UUID id, int revision, ImportPlanner.ThemeWrite t) throws SQLException {
    THEMES.lock(c, realm);
    THEMES.update(c, realm, id, revision, new ThemeChange(t.displayName(), t.description(), t.isDefault(), t.tokens(), user));
  }

  @Override
  public void createState(ImportPlanner.StateWrite s) throws SQLException {
    STATES.insert(
        c,
        new NewState(UUID.randomUUID(), realm, s.name(), s.displayName(), s.description(), s.baseType(), s.rules(), user));
  }

  @Override
  public void updateState(UUID id, int revision, ImportPlanner.StateWrite s) throws SQLException {
    STATES.update(c, realm, id, revision, new StateChange(s.displayName(), s.description(), s.baseType(), s.rules(), user));
  }

  @Override
  public void createLocale(String locale, ObjectNode tokens) throws SQLException {
    LOCALES.lock(c, realm);
    LOCALES.insert(c, realm, locale, tokens, user);
  }

  @Override
  public void updateLocale(String locale, int revision, ObjectNode tokens) throws SQLException {
    LOCALES.lock(c, realm);
    LOCALES.update(c, realm, locale, revision, tokens, user);
  }

  @Override
  public UUID createView(ImportPlanner.ViewWrite v) throws SQLException {
    UUID id = UUID.randomUUID();
    VIEWS.insert(
        c,
        new NewView(
            id, realm, v.name(), v.displayName(), v.description(), v.viewType(), layoutId(v.layout()),
            v.useLayoutTheme(), themeId(v.theme()), null, v.parameters(), v.content(), user));
    return id;
  }

  @Override
  public void updateView(UUID id, int revision, ImportPlanner.ViewWrite v) throws SQLException {
    ViewStore.LayoutInfo cur = VIEWS.layoutInfo(c, realm, id).orElseThrow(() -> ApiException.notFound("View not found"));
    if (ViewResource.LAYOUT.equals(cur.viewType()) && !ViewResource.LAYOUT.equals(v.viewType())) {
      List<String> pages = VIEWS.namesWithLayout(c, realm, id);
      if (!pages.isEmpty()) {
        throw ApiException.conflict(
            "View is the layout of other views",
            pages.stream().map(n -> new ApiException.Detail(n, "uses this view as its layout")).toList());
      }
    }
    VIEWS.update(
        c,
        realm,
        id,
        revision,
        new ViewChange(
            v.displayName(), v.description(), v.viewType(), layoutId(v.layout()), v.useLayoutTheme(),
            themeId(v.theme()), v.parameters(), v.content(), user));
  }

  @Override
  public void publishView(UUID id) throws SQLException {
    ViewScan v =
        SCANS.views(c, realm, List.of(viewName(id)), null, null).stream().findFirst().orElseThrow();
    VIEWS.publish(c, realm, id, v.revision(), user);
  }

  private String viewName(UUID id) throws SQLException {
    return VIEWS.layoutInfo(c, realm, id).orElseThrow(() -> ApiException.notFound("View not found")).name();
  }

  @Override
  public void createMenu(ImportPlanner.MenuWrite m) throws SQLException {
    MENUS.lock(c, realm);
    MENUS.insert(
        c, new NewMenu(UUID.randomUUID(), realm, m.name(), m.label(), m.icon(), m.allowedRoles(), m.items(), user));
  }

  @Override
  public void updateMenu(UUID id, int revision, ImportPlanner.MenuWrite m) throws SQLException {
    MENUS.lock(c, realm);
    MENUS.update(c, realm, id, revision, new MenuChange(m.label(), m.icon(), m.allowedRoles(), m.items(), user));
  }

  /** The id of a view of the realm by name (after the earlier writes of this import); null for null. */
  private UUID layoutId(String name) throws SQLException {
    if (name == null) {
      return null;
    }
    return SCANS.views(c, realm, List.of(name), null, null).stream()
        .findFirst()
        .map(ViewScan::id)
        .orElseThrow(() -> ApiException.validation("Bundle cannot be imported", "layout", "unknown layout " + name));
  }

  private UUID themeId(String name) throws SQLException {
    if (name == null) {
      return null;
    }
    return THEMES.findByName(c, realm, name)
        .map(ThemeStore.ThemeRow::id)
        .orElseThrow(() -> ApiException.validation("Bundle cannot be imported", "theme", "unknown theme " + name));
  }
}
