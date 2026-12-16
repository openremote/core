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
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.UUID;
import java.util.regex.Pattern;
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.api.Problems;
import org.viewstudio.builtin.BuiltinWidgets;
import org.viewstudio.validation.ContentValidator;
import org.viewstudio.validation.LibraryFiles;
import org.viewstudio.validation.LocalizationValidator;
import org.viewstudio.validation.ManifestValidator;
import org.viewstudio.validation.MenuValidator;
import org.viewstudio.validation.Names;
import org.viewstudio.validation.ParametersValidator;
import org.viewstudio.validation.StateValidator;
import org.viewstudio.validation.ThemeValidator;
import org.viewstudio.validation.ViewPublishChecks;
import org.viewstudio.web.ImportMaps;
import org.viewstudio.web.ImportMaps.LibraryRef;
import org.viewstudio.web.RequestFields;
import org.viewstudio.web.WidgetPublishing;

/**
 * Plans and executes an import (docs/packaging.md, "Import"). Pure: the target realm is read through a {@link Target} and written
 * through a {@link Writer}; the caller runs {@link #plan} and {@link #execute} in one database transaction.
 *
 * <p>Every item of the bundle goes through the validators of its normal write before anything is written (rule 1):
 * the manifest validator and the widget publish checks (against the import map the realm will have), the library file
 * rules, the content, parameter, menu, theme, state and localization validators and every size and count limit. The
 * plan decides one action per item; {@link #execute} performs the writes in the order of rule 3. Views that were
 * published in the source are published when {@code publish} is set and their publish checks pass against the realm
 * as it will be after the import; otherwise they stay {@code DRAFT} with a warning.
 *
 * <p>Built-ins (docs/packaging.md): when the import creates a library, {@link #execute} runs the built-in sync of
 * the realm in the same transaction after the libraries and widgets, so that a built-in waiting for an imported
 * library is published before the views are. The plan predicts that sync with the sync's own decision functions
 * ({@link BuiltinWidgets#resolve}, {@link BuiltinWidgets#plan}) against the import map after the library step
 * (libraries marked {@code FORBIDDEN} do not count) and checks the views against the predicted state.
 */
public final class ImportPlanner {

  public static final String CREATE = "CREATE";
  public static final String UPDATE = "UPDATE";
  public static final String SKIP = "SKIP";
  public static final String SAME = "SAME";
  public static final String MERGE = "MERGE";
  public static final String CONFLICT = "CONFLICT";
  public static final String FORBIDDEN = "FORBIDDEN";

  public static final String ERROR = "error";
  public static final String WARNING = "warning";

  static final Pattern ASSET_ID = DependencyScanner.ASSET_ID;

  static final Set<String> VIEW_KEYS =
      Set.of("name", "displayName", "description", "viewType", "layout", "useLayoutTheme", "theme", "parameters",
          "content", "published");
  static final Set<String> MENU_KEYS = Set.of("name", "label", "icon", "allowedRoles", "items");
  static final Set<String> THEME_KEYS = Set.of("name", "displayName", "description", "isDefault", "tokens");
  static final Set<String> STATE_KEYS = Set.of("name", "displayName", "description", "baseType", "rules");
  static final Set<String> VIEW_TYPES = Set.of("PAGE", "LAYOUT", "DIALOG");
  static final String LAYOUT = "LAYOUT";

  /** Mode of an import ({@code ?mode=}). */
  public enum Mode {
    SKIP,
    OVERWRITE,
    FAIL;

    /** {@code skip} (default for null or blank), {@code overwrite} or {@code fail}; anything else is 400. */
    public static Mode parse(String text) {
      if (text == null || text.isBlank() || text.equals("skip")) {
        return SKIP;
      }
      if (text.equals("overwrite")) {
        return OVERWRITE;
      }
      if (text.equals("fail")) {
        return FAIL;
      }
      throw ApiException.validation("Request is invalid", "mode", "must be skip, overwrite or fail");
    }
  }

  /**
   * Options of one import.
   *
   * @param assets bundle asset id to target asset id
   * @param admin the caller has A (may create or change widgets and libraries)
   * @param realm the target realm (from the request path)
   */
  public record Options(Mode mode, boolean publish, Map<String, String> assets, boolean admin, String realm) {}

  // ---------------------------------------------------------------------------------------------------------------
  // The target realm

  /** What the planner reads of the target realm (in the import transaction). */
  public interface Target {
    Optional<LibraryState> library(String packageName, String version) throws SQLException;

    /** Every library of the realm (for the import map). */
    List<LibraryRef> libraries() throws SQLException;

    Optional<WidgetState> widget(String name) throws SQLException;

    Optional<ViewState> view(String name) throws SQLException;

    Optional<MenuState> menu(String name) throws SQLException;

    Optional<ThemeState> theme(String name) throws SQLException;

    Optional<StateState> state(String name) throws SQLException;

    Optional<LocaleState> locale(String locale) throws SQLException;

    /** Number of locale rows of the realm. */
    int localeCount() throws SQLException;

    /** True when a locale row of the realm or the {@code system} layer has the key. */
    boolean hasKey(String key) throws SQLException;

    /**
     * True when a locale row of the realm or the {@code system} layer has a key that starts with {@code prefix} (a
     * prefix entry {@code <key>.*} of a widget manifest's {@code localizationKeys}, given as {@code <key>.}).
     */
    boolean hasKeyPrefix(String prefix) throws SQLException;

    /**
     * The built-in widget definitions this server ships (the input of the built-in sync), to predict what the sync
     * inside the import does. Empty when the server has none loaded.
     */
    List<BuiltinWidgets.Definition> shippedBuiltins();
  }

  public record LibraryState(UUID id, String sha256) {}

  /**
   * A widget of the target; {@code code}, {@code css} and {@code manifest} are the published side,
   * {@code dependencies} the published dependencies ({@code package@version}, never null).
   */
  public record WidgetState(
      UUID id, int revision, boolean builtin, int version, String status, boolean isContainer, String code, String css,
      JsonNode manifest, JsonNode effectiveManifest, List<String> dependencies) {

    public WidgetState {
      dependencies = dependencies == null ? List.of() : List.copyOf(dependencies);
    }
  }

  /**
   * A built-in widget of the target as it will be after the import: whether it is published now and after,
   * against which libraries ({@code package@version}) after, and the import specifiers that still do not resolve.
   */
  public record BuiltinAfter(
      boolean presentNow, boolean presentAfter, List<String> librariesAfter, List<String> missing) {}

  /** A view of the target; layout and theme by name. */
  public record ViewState(
      UUID id, int revision, String displayName, String description, String viewType, String layout,
      boolean useLayoutTheme, String theme, String status, JsonNode parameters, JsonNode content) {}

  public record MenuState(UUID id, int revision, String label, String icon, JsonNode allowedRoles, JsonNode items) {}

  public record ThemeState(
      UUID id, int revision, String displayName, String description, boolean isDefault, JsonNode tokens) {}

  public record StateState(
      UUID id, int revision, String displayName, String description, String baseType, JsonNode rules) {}

  /** A locale row: tokens in the stored form {@code {"key": {"value", "context"?}}}. */
  public record LocaleState(int revision, ObjectNode tokens) {}

  // ---------------------------------------------------------------------------------------------------------------
  // The writes

  /** The writes of an import. Called in the order of rule 3, in the caller's transaction. */
  public interface Writer {
    void createLibrary(Bundle.Library library) throws SQLException;

    /**
     * Runs the built-in sync of the realm in the caller's transaction, after the libraries and widgets were written
     * (the same sync as after a library upload), and returns the names of the built-ins that are published afterwards.
     * Called only when the import creates a library.
     */
    Set<String> syncBuiltins() throws SQLException;

    void createWidget(WidgetWrite w) throws SQLException;

    void updateWidget(UUID id, int revision, WidgetWrite w) throws SQLException;

    void createTheme(ThemeWrite t) throws SQLException;

    void updateTheme(UUID id, int revision, ThemeWrite t) throws SQLException;

    void createState(StateWrite s) throws SQLException;

    void updateState(UUID id, int revision, StateWrite s) throws SQLException;

    void createLocale(String locale, ObjectNode tokens) throws SQLException;

    void updateLocale(String locale, int revision, ObjectNode tokens) throws SQLException;

    /** Creates a view ({@code DRAFT}) and returns its id. Layout and theme are names of the target realm. */
    UUID createView(ViewWrite v) throws SQLException;

    void updateView(UUID id, int revision, ViewWrite v) throws SQLException;

    /** Publishes a view written by this import. */
    void publishView(UUID id) throws SQLException;

    void createMenu(MenuWrite m) throws SQLException;

    void updateMenu(UUID id, int revision, MenuWrite m) throws SQLException;
  }

  /** A widget write: created or replaced, then published with these dependencies. */
  public record WidgetWrite(
      String name, String displayName, String category, String icon, boolean isContainer, String code, String css,
      ObjectNode manifest, List<String> dependencies) {}

  /** A theme write; {@code isDefault} is the value to keep (false on create: an import never makes a default). */
  public record ThemeWrite(String name, String displayName, String description, boolean isDefault, JsonNode tokens) {}

  public record StateWrite(String name, String displayName, String description, String baseType, JsonNode rules) {}

  public record ViewWrite(
      String name, String displayName, String description, String viewType, String layout, boolean useLayoutTheme,
      String theme, JsonNode parameters, JsonNode content) {}

  public record MenuWrite(String name, String label, String icon, JsonNode allowedRoles, JsonNode items) {}

  // ---------------------------------------------------------------------------------------------------------------
  // The plan

  /** One problem of the plan. */
  public record Problem(String severity, String kind, String ref, String path, String message) {}

  /** One planned item, with what {@link #execute} needs for it. */
  public static final class Item {
    final String kind;
    final String name;
    String action;
    UUID existingId;
    int existingRevision;
    final ObjectNode extra = Json.newObject();
    Object write;
    boolean publish;

    Item(String kind, String name) {
      this.kind = kind;
      this.name = name;
    }

    public String kind() {
      return kind;
    }

    public String name() {
      return name;
    }

    public String action() {
      return action;
    }
  }

  /** The outcome of {@link #plan}. */
  public static final class Plan {
    final List<Item> items = new ArrayList<>();
    final List<Problem> problems = new ArrayList<>();
    ObjectNode requires = Json.newObject();
    ObjectNode bundleInfo = Json.newObject();
    int dropped;
    /** Built-ins the views this import publishes rely on and that only the sync inside the import publishes. */
    final Set<String> builtinsToPublish = new TreeSet<>();

    public List<Item> items() {
      return List.copyOf(items);
    }

    /**
     * True when {@link #execute} runs the built-in sync in the import transaction: the import creates a library,
     * as after a library upload.
     */
    public boolean syncsBuiltins() {
      return writesLibraries();
    }

    public List<Problem> problems() {
      return List.copyOf(problems);
    }

    public boolean hasErrors() {
      return problems.stream().anyMatch(p -> ERROR.equals(p.severity()));
    }

    public List<Item> withAction(String action) {
      return items.stream().filter(i -> action.equals(i.action)).toList();
    }

    public boolean canImport() {
      return !hasErrors() && withAction(FORBIDDEN).isEmpty() && withAction(CONFLICT).isEmpty();
    }

    /** True when the import writes a library (and so syncs the built-in widgets in its transaction). */
    public boolean writesLibraries() {
      return items.stream().anyMatch(i -> Bundle.LIBRARY.equals(i.kind) && CREATE.equals(i.action));
    }

    void add(String severity, String kind, String ref, String path, String message) {
      if (problems.size() < Problems.MAX_DETAILS) {
        problems.add(new Problem(severity, kind, ref, path == null ? "" : path, message));
      } else {
        dropped++;
      }
    }

    /** The answer of {@code POST /import/plan} (and, with {@code imported}, of {@code POST /import}). */
    public ObjectNode toJson(boolean imported) {
      ObjectNode o = Json.newObject();
      o.set("bundle", bundleInfo.deepCopy());
      ArrayNode a = o.putArray("items");
      for (Item i : items) {
        ObjectNode n = a.addObject();
        n.put("kind", i.kind);
        n.put("name", i.name);
        n.put("action", i.action);
        if (i.existingId != null) {
          n.putObject("existing").put("id", i.existingId.toString()).put("revision", i.existingRevision);
        }
        n.setAll(i.extra);
      }
      o.set("requires", requires.deepCopy());
      ArrayNode p = o.putArray("problems");
      for (Problem x : problems) {
        p.addObject()
            .put("severity", x.severity())
            .put("kind", x.kind())
            .put("ref", x.ref())
            .put("path", x.path())
            .put("message", x.message());
      }
      if (dropped > 0) {
        p.addObject()
            .put("severity", ERROR)
            .put("kind", "bundle")
            .put("ref", "")
            .put("path", "")
            .put("message", dropped + " further problems not listed");
      }
      o.put("canImport", canImport());
      if (imported) {
        o.put("imported", true);
      }
      return o;
    }

    /** The {@code details} of a 400 or 409 answer: one entry per error ({@code <kind>:<ref>} and the path). */
    public List<ApiException.Detail> errorDetails() {
      List<ApiException.Detail> out = new ArrayList<>();
      for (Problem x : problems) {
        if (ERROR.equals(x.severity())) {
          out.add(new ApiException.Detail(where(x.kind(), x.ref(), x.path()), x.message()));
        }
      }
      return out;
    }

    static String where(String kind, String ref, String path) {
      return kind + ":" + ref + (path == null || path.isEmpty() ? "" : ":" + path);
    }
  }

  private ImportPlanner() {}

  // ---------------------------------------------------------------------------------------------------------------

  /**
   * Parses the {@code asset} query parameters ({@code <bundleId>:<targetId>}, at most
   * {@link Limits#IMPORT_ASSET_MAPPINGS}); 400 for a malformed or repeated mapping.
   */
  public static Map<String, String> assetMap(List<String> params) {
    Map<String, String> out = new LinkedHashMap<>();
    if (params == null) {
      return out;
    }
    if (params.size() > Limits.IMPORT_ASSET_MAPPINGS) {
      throw ApiException.validation(
          "Request is invalid", "asset", "at most " + Limits.IMPORT_ASSET_MAPPINGS + " asset mappings");
    }
    for (String s : params) {
      int colon = s == null ? -1 : s.indexOf(':');
      if (colon < 0) {
        throw ApiException.validation("Request is invalid", "asset", "must be <bundleAssetId>:<targetAssetId>");
      }
      String from = s.substring(0, colon);
      String to = s.substring(colon + 1);
      if (!ASSET_ID.matcher(from).matches() || !ASSET_ID.matcher(to).matches()) {
        throw ApiException.validation(
            "Request is invalid", "asset", "both sides must be asset ids (" + ASSET_ID.pattern() + ")");
      }
      if (out.put(from, to) != null) {
        throw ApiException.validation("Request is invalid", "asset", "asset " + from + " is mapped twice");
      }
    }
    return out;
  }

  /** Plans the import of a bundle into the target. Throws 400 only for an asset mapping of an id not in the bundle. */
  public static Plan plan(Bundle b, Target t, Options o) throws SQLException {
    return new Planner(b, t, o).run();
  }

  /**
   * Performs the planned writes in the order of rule 3. Call it only when {@link Plan#canImport()}; the caller's
   * transaction makes it all or nothing.
   */
  public static void execute(Plan plan, Writer w) throws SQLException {
    if (!plan.canImport()) {
      throw new IllegalStateException("plan cannot be imported");
    }
    List<Item> published = new ArrayList<>();
    boolean synced = !plan.syncsBuiltins();
    for (Item i : plan.items) {
      boolean create = CREATE.equals(i.action);
      boolean update = UPDATE.equals(i.action);
      if (!synced && !Bundle.LIBRARY.equals(i.kind) && !Bundle.WIDGET.equals(i.kind)) {
        // After the libraries (and the widgets, so that a widget of the bundle that takes the name of a built-in not
        // installed yet is a user widget the sync leaves alone), before the views are written and published.
        syncBuiltins(plan, w);
        synced = true;
      }
      switch (i.kind) {
        case Bundle.LIBRARY -> {
          if (create) {
            w.createLibrary((Bundle.Library) i.write);
          }
        }
        case Bundle.WIDGET -> {
          if (create) {
            w.createWidget((WidgetWrite) i.write);
          } else if (update) {
            w.updateWidget(i.existingId, i.existingRevision, (WidgetWrite) i.write);
          }
        }
        case Bundle.THEME -> {
          if (create) {
            w.createTheme((ThemeWrite) i.write);
          } else if (update) {
            w.updateTheme(i.existingId, i.existingRevision, (ThemeWrite) i.write);
          }
        }
        case Bundle.STATE -> {
          if (create) {
            w.createState((StateWrite) i.write);
          } else if (update) {
            w.updateState(i.existingId, i.existingRevision, (StateWrite) i.write);
          }
        }
        case Bundle.LOCALIZATION -> {
          if (MERGE.equals(i.action) && i.write != null) {
            if (i.extra.path("created").asBoolean(false)) {
              w.createLocale(i.name, (ObjectNode) i.write);
            } else {
              w.updateLocale(i.name, i.existingRevision, (ObjectNode) i.write);
            }
          }
        }
        case Bundle.VIEW -> {
          if (create) {
            i.existingId = w.createView((ViewWrite) i.write);
          } else if (update) {
            w.updateView(i.existingId, i.existingRevision, (ViewWrite) i.write);
          }
          if ((create || update) && i.publish) {
            published.add(i);
          }
        }
        case Bundle.MENU -> {
          // Views are published before the menus are written: a menu's VIEW items then resolve to published views.
          for (Item v : published) {
            w.publishView(v.existingId);
          }
          published.clear();
          if (create) {
            w.createMenu((MenuWrite) i.write);
          } else if (update) {
            w.updateMenu(i.existingId, i.existingRevision, (MenuWrite) i.write);
          }
        }
        default -> throw new IllegalStateException("unknown kind " + i.kind);
      }
    }
    if (!synced) {
      syncBuiltins(plan, w);
    }
    for (Item v : published) {
      w.publishView(v.existingId);
    }
  }

  /**
   * The built-in sync inside the import. When a built-in that a view of this import is published with did not get
   * published (the realm changed between the plan and the sync), the import fails and rolls back.
   */
  private static void syncBuiltins(Plan plan, Writer w) throws SQLException {
    Set<String> published = w.syncBuiltins();
    List<ApiException.Detail> missing = new ArrayList<>();
    for (String name : plan.builtinsToPublish) {
      if (!published.contains(name)) {
        missing.add(new ApiException.Detail("widget:" + name, "the built-in widget was not published by the import"));
      }
    }
    if (!missing.isEmpty()) {
      throw ApiException.conflict("Built-in widgets of this realm changed during the import; try again", missing);
    }
  }

  // ---------------------------------------------------------------------------------------------------------------

  /** One planning run. */
  private static final class Planner {
    final Bundle b;
    final Target t;
    final Options o;
    final Plan plan = new Plan();

    /** Widgets after the import: name to info (bundle widgets that will be written, else the target's). */
    final Map<String, ContentValidator.WidgetInfo> widgetsAfter = new HashMap<>();
    /** Widget manifests after the import (for the reference scan). */
    final Map<String, DependencyScanner.WidgetDef> widgetDefs = new HashMap<>();
    final Set<String> bundleThemes = new HashSet<>();
    final Set<String> bundleStates = new HashSet<>();
    final Set<String> bundleMenus = new HashSet<>();
    final Set<String> bundleKeys = new HashSet<>();
    /** Views after the import: name to (type, parameters). */
    final Map<String, ViewAfter> viewsAfter = new HashMap<>();
    /** The shipped built-ins of the target (not those shadowed by a user widget) after the import. */
    final Map<String, BuiltinAfter> builtinsAfter = new HashMap<>();
    final Map<String, BuiltinWidgets.Definition> shipped = new HashMap<>();

    record ViewAfter(String viewType, JsonNode parameters) {}

    Planner(Bundle b, Target t, Options o) {
      this.b = b;
      this.t = t;
      this.o = o;
    }

    Plan run() throws SQLException {
      plan.bundleInfo.put("formatVersion", Bundle.FORMAT_VERSION);
      plan.bundleInfo.put("createdAt", b.createdAt());
      plan.bundleInfo.putObject("generator")
          .put("name", b.generator().name())
          .put("version", b.generator().version())
          .put("schemaVersion", b.generator().schemaVersion());
      b.menus().forEach(d -> bundleMenus.add(d.name()));
      b.themes().forEach(d -> bundleThemes.add(d.name()));
      b.states().forEach(d -> bundleStates.add(d.name()));
      b.localization().values().forEach(m -> m.fieldNames().forEachRemaining(bundleKeys::add));
      TreeMap<String, TreeSet<String>> assets = assets();

      List<LibraryRef> existing = t.libraries();
      List<LibraryRef> refs = new ArrayList<>(existing);
      List<LibraryRef> created = new ArrayList<>();
      for (Bundle.Library lib : sorted(b.libraries(), Bundle.Library::key)) {
        library(lib, refs, created);
      }
      ImportMaps.ImportMap map = ImportMaps.build(o.realm(), refs);
      // The built-ins after the sync inside the import: only libraries that are really written count (not those
      // FORBIDDEN without A).
      List<LibraryRef> after = new ArrayList<>(existing);
      after.addAll(created);
      predictBuiltins(ImportMaps.build(o.realm(), after));
      for (Bundle.Widget w : sorted(b.widgets(), Bundle.Widget::name)) {
        widget(w, map);
      }
      for (Bundle.Document d : sorted(b.themes(), Bundle.Document::name)) {
        theme(d);
      }
      for (Bundle.Document d : sorted(b.states(), Bundle.Document::name)) {
        state(d);
      }
      localization();
      List<Bundle.Document> views = new ArrayList<>(sorted(b.views(), Bundle.Document::name));
      views.sort(Comparator.comparingInt((Bundle.Document d) -> LAYOUT.equals(d.body().path("viewType").textValue()) ? 0 : 1));
      Map<String, PreparedView> prepared = new LinkedHashMap<>();
      for (Bundle.Document d : views) {
        PreparedView pv = prepareView(d);
        if (pv != null) {
          prepared.put(d.name(), pv);
          viewsAfter.put(d.name(), new ViewAfter(pv.viewType, pv.parameters));
        }
      }
      for (Bundle.Document d : views) {
        PreparedView pv = prepared.get(d.name());
        if (pv != null) {
          view(pv);
        }
      }
      for (Bundle.Document d : sorted(b.menus(), Bundle.Document::name)) {
        menu(d);
      }
      requires(assets);
      return plan;
    }

    // ----- assets and requirements

    /** Asset id to the bundle views that use it; 400 for a mapping of an id the bundle does not use. */
    TreeMap<String, TreeSet<String>> assets() {
      TreeMap<String, TreeSet<String>> out = new TreeMap<>();
      for (Bundle.Document d : b.views()) {
        for (DependencyScanner.Ref r :
            DependencyScanner.view(
                new DependencyScanner.ViewInput(null, null, null, d.body().get("content")), n -> null)) {
          if (DependencyScanner.ASSET.equals(r.kind())) {
            out.computeIfAbsent(r.ref(), k -> new TreeSet<>()).add(d.name());
          }
        }
      }
      for (String from : o.assets().keySet()) {
        if (!out.containsKey(from)) {
          throw ApiException.validation("Request is invalid", "asset", "asset " + from + " is not used by the bundle");
        }
      }
      return out;
    }

    void requires(TreeMap<String, TreeSet<String>> assets) throws SQLException {
      ArrayNode builtins = plan.requires.putArray("builtins");
      JsonNode listed = b.requires().get("builtins");
      if (listed != null && listed.isArray()) {
        TreeMap<String, JsonNode> byName = new TreeMap<>();
        for (JsonNode n : listed) {
          String name = n.path("name").textValue();
          if (Names.isWidgetName(name) && byName.size() < Limits.CLOSURE_OBJECTS) {
            byName.put(name, n);
          }
        }
        for (Map.Entry<String, JsonNode> e : byName.entrySet()) {
          String name = e.getKey();
          JsonNode version = e.getValue().get("version");
          List<String> needs = libraryKeys(e.getValue().get("libraries"));
          Optional<WidgetState> w = t.widget(name);
          boolean present = w.isPresent() && w.get().builtin() && w.get().version() > 0;
          ObjectNode x = builtins.addObject().put("name", name);
          if (version != null && version.canConvertToInt()) {
            x.put("version", version.asInt());
          } else {
            x.putNull("version");
          }
          // The libraries the built-in is published against in the source (bundle.json; empty for older bundles).
          ArrayNode libs = x.putArray("libraries");
          needs.forEach(libs::add);
          x.put("present", present);
          if (present) {
            x.put("presentVersion", w.get().version());
          } else {
            x.putNull("presentVersion");
          }
          BuiltinAfter a = builtinsAfter.get(name);
          if (a == null) {
            // Not a built-in this server ships (or a user widget of that name): the import does not change it.
            List<String> now = present ? w.get().dependencies() : List.of();
            a = new BuiltinAfter(present, present, now, List.of());
          }
          x.put("presentAfterImport", a.presentAfter());
          ArrayNode used = x.putArray("librariesAfterImport");
          a.librariesAfter().forEach(used::add);
          ArrayNode missing = x.putArray("missingAfterImport");
          a.missing().forEach(missing::add);
          if (a.presentAfter()) {
            versionNotes(name, needs, a.librariesAfter());
          }
        }
      }
      ArrayNode a = plan.requires.putArray("assets");
      assets.forEach((id, users) -> {
        ObjectNode x = a.addObject().put("id", id);
        if (o.assets().containsKey(id)) {
          x.put("mappedTo", o.assets().get(id));
        } else {
          x.putNull("mappedTo");
        }
        ArrayNode u = x.putArray("usedBy");
        users.forEach(u::add);
      });
      TreeSet<String> roles = new TreeSet<>();
      for (Bundle.Document d : b.menus()) {
        collectRoles(d.body().get("allowedRoles"), roles);
        collectItemRoles(d.body().get("items"), roles, 0);
      }
      ArrayNode r = plan.requires.putArray("roles");
      roles.forEach(r::add);
    }

    // ----- libraries

    void library(Bundle.Library lib, List<LibraryRef> refs, List<LibraryRef> created) throws SQLException {
      Item item = item(Bundle.LIBRARY, lib.key());
      String k = Bundle.LIBRARY;
      int errors = plan.problems.size();
      LibraryFiles.UploadFormat format = LibraryFiles.uploadFormat(lib.contentType(), lib.format());
      if (!format.isValid() || !format.format().name().equals(lib.format())) {
        error(k, lib.key(), "contentType", "content type " + BundleReader.shown(lib.contentType())
            + " does not fit format " + lib.format());
      } else if (!LibraryFiles.extensionMatches(lib.entryFile(), format.format())) {
        error(k, lib.key(), "entryFile", "the file extension does not fit format " + lib.format());
      }
      if (lib.content().length == 0) {
        error(k, lib.key(), "file", "must not be empty");
      } else if (!LibraryFiles.isValidUtf8(lib.content())) {
        error(k, lib.key(), "file", "must be valid UTF-8");
      } else if (LibraryFiles.containsNul(lib.content())) {
        error(k, lib.key(), "file", "must not contain a NUL byte");
      }
      Optional<LibraryState> existing = t.library(lib.packageName(), lib.version());
      if (existing.isPresent()) {
        item.existingId = existing.get().id();
        if (existing.get().sha256().equals(LibraryFiles.sha256Hex(lib.content()))) {
          item.action = SAME;
        } else {
          item.action = CONFLICT;
          error(k, lib.key(), "file", "a library " + lib.key()
              + " with different content exists in this realm; libraries are immutable");
        }
        return;
      }
      item.action = o.admin() ? CREATE : FORBIDDEN;
      item.write = lib;
      if (plan.problems.size() == errors) {
        LibraryFiles.parseFormat(lib.format()).ifPresent(f -> {
          LibraryRef ref = new LibraryRef(lib.packageName(), lib.version(), f.name(), lib.entryFile());
          refs.add(ref);
          if (CREATE.equals(item.action)) {
            created.add(ref);
          }
        });
      }
    }

    // ----- built-ins (docs/packaging.md)

    /**
     * What the built-in sync inside the import will do, with the same decision as the sync itself
     * ({@link BuiltinWidgets#resolve}, {@link BuiltinWidgets#plan}) against the import map after the library step.
     * The sync runs only when the import creates a library; otherwise every built-in stays as it is.
     */
    void predictBuiltins(ImportMaps.ImportMap after) throws SQLException {
      boolean syncs = plan.syncsBuiltins();
      Set<String> bundleWidgets = new HashSet<>();
      b.widgets().forEach(w -> bundleWidgets.add(w.name()));
      for (BuiltinWidgets.Definition d : t.shippedBuiltins()) {
        Optional<WidgetState> cur = t.widget(d.name());
        if (cur.isPresent() ? !cur.get().builtin() : bundleWidgets.contains(d.name())) {
          // A user widget of that name (in the realm, or created by this import before the sync): never touched.
          continue;
        }
        boolean presentNow = cur.isPresent() && cur.get().version() > 0;
        List<String> libraries = presentNow ? cur.get().dependencies() : List.of();
        BuiltinWidgets.Resolution r = BuiltinWidgets.resolve(d.imports(), after);
        BuiltinAfter a;
        if (!syncs) {
          a = new BuiltinAfter(presentNow, presentNow, libraries, presentNow ? List.of() : r.missing());
        } else {
          BuiltinWidgets.Existing e =
              cur.map(s -> new BuiltinWidgets.Existing(
                      true, s.version(), null,
                      s.version() > 0 && s.code() != null ? BuiltinWidgets.hash(s.code(), s.css(), s.manifest()) : null,
                      s.dependencies()))
                  .orElse(null);
          BuiltinWidgets.Plan p = BuiltinWidgets.plan(d.hash(), e, r);
          a = new BuiltinAfter(
              presentNow, presentNow || p.publish(), p.publish() ? r.dependencies() : libraries, p.missing());
        }
        builtinsAfter.put(d.name(), a);
        shipped.put(d.name(), d);
      }
    }

    /**
     * Why built-ins a view uses stay unpublished: the libraries they wait for, with what the bundle does about them.
     * Empty when there is nothing to say.
     */
    String builtinReasons(Iterable<String> widgetNames) {
      StringBuilder out = new StringBuilder();
      TreeSet<String> names = new TreeSet<>();
      widgetNames.forEach(names::add);
      for (String n : names) {
        BuiltinAfter a = builtinsAfter.get(n);
        if (a == null || a.presentAfter()) {
          continue;
        }
        for (String spec : a.missing()) {
          out.append("; built-in ").append(n).append(" needs the library ").append(spec);
          Optional<Item> lib = plan.items.stream()
              .filter(i -> Bundle.LIBRARY.equals(i.kind)
                  && (i.name.equals(spec)
                      || (i.name.startsWith(spec + "@") && Names.isVersion(i.name.substring(spec.length() + 1)))))
              .findFirst();
          if (lib.isEmpty()) {
            out.append(", which is neither in the bundle nor in this realm");
          } else if (FORBIDDEN.equals(lib.get().action)) {
            out.append(": the bundle carries ").append(lib.get().name)
                .append(", but creating a library needs write:admin");
          } else {
            out.append(": the bundle's ").append(lib.get().name).append(" cannot be imported");
          }
        }
      }
      return out.toString();
    }

    /**
     * A warning when a built-in will use another version of a package than in the source: the sync resolves the bare
     * specifier to the highest version in the realm, and an import never deletes or replaces a library.
     */
    void versionNotes(String name, List<String> source, List<String> after) {
      for (String s : source) {
        String pkg = packageOf(s);
        for (String a : after) {
          if (pkg.equals(packageOf(a)) && !a.equals(s)) {
            warning(Bundle.WIDGET, name, "", "the built-in will use " + a + " of this realm, not " + s
                + " as in the source (a built-in uses the highest version of a package)");
          }
        }
      }
    }

    // ----- widgets

    void widget(Bundle.Widget w, ImportMaps.ImportMap map) throws SQLException {
      Item item = item(Bundle.WIDGET, w.name());
      String k = Bundle.WIDGET;
      int before = errorCount();
      size(k, w.name(), "code", w.code(), Limits.WIDGET_CODE_BYTES);
      size(k, w.name(), "css", w.css(), Limits.WIDGET_CSS_BYTES);
      if (Json.serializedSize(w.manifest()) > Limits.MANIFEST_BYTES) {
        error(k, w.name(), "manifest", "more than " + Limits.MANIFEST_BYTES + " bytes");
      }
      storable(k, w.name(), w.manifest(), "manifest");
      ManifestValidator.validate(w.manifest(), w.name()).forEach(d -> error(k, w.name(), d.path(), d.message()));
      WidgetPublishing.Outcome outcome = WidgetPublishing.check(w.code(), map);
      outcome.problems().forEach(d -> error(k, w.name(), d.path(), d.message()));
      String displayName = text(w.manifest(), "displayName", w.name());
      String category = text(w.manifest(), "category", "General");
      String icon = text(w.manifest(), "icon", null);
      boolean isContainer = ManifestValidator.isContainer(w.manifest());
      String css = w.css() == null ? "" : w.css();
      Optional<WidgetState> existing = t.widget(w.name());
      if (existing.isPresent() && existing.get().builtin()) {
        WidgetState e = existing.get();
        item.existingId = e.id();
        item.action = SAME;
        if (!BuiltinWidgets.hash(w.code(), css, w.manifest()).equals(BuiltinWidgets.hash(e.code(), e.css(), e.manifest()))) {
          error(k, w.name(), "", "is a built-in widget in this realm with different content; built-ins are never written");
        }
        keepTarget(w.name(), e);
        return;
      }
      boolean valid = errorCount() == before;
      widgetKeys(w);
      WidgetWrite write =
          new WidgetWrite(w.name(), displayName, category, icon, isContainer, w.code(), css, w.manifest(),
              outcome.dependencies());
      item.write = write;
      if (existing.isPresent()) {
        WidgetState e = existing.get();
        item.existingId = e.id();
        item.existingRevision = e.revision();
        boolean same =
            e.version() > 0
                && w.code().equals(e.code())
                && css.equals(e.css() == null ? "" : e.css())
                && BuiltinWidgets.canonical(w.manifest()).equals(BuiltinWidgets.canonical(e.manifest()));
        item.action = same ? SAME : differing(true);
        if (UPDATE.equals(item.action) && valid) {
          written(w.name(), isContainer, w.manifest());
        } else {
          keepTarget(w.name(), e);
        }
        return;
      }
      item.action = o.admin() ? CREATE : FORBIDDEN;
      if (valid) {
        written(w.name(), isContainer, w.manifest());
      }
    }

    /**
     * Warnings for the localization keys a bundle widget uses: the literals of its {@code ctx.t('...')} calls
     * and the exact entries of its manifest's {@code localizationKeys} that are neither in the bundle nor in this
     * realm; a prefix entry {@code <key>.*} when no key of the bundle or the realm starts with {@code <key>.}.
     */
    void widgetKeys(Bundle.Widget w) throws SQLException {
      String k = Bundle.WIDGET;
      for (String key : DependencyScanner.codeKeys(w.code())) {
        keyWarning(k, w.name(), DependencyScanner.CODE_PATH, key);
      }
      List<String> entries = DependencyScanner.manifestKeys(w.manifest());
      for (int i = 0; i < entries.size(); i++) {
        String e = entries.get(i);
        String path = Problems.index(Problems.child(ManifestValidator.ROOT, "localizationKeys"), i);
        if (e.endsWith(ManifestValidator.KEY_PREFIX_SUFFIX)) {
          String prefix = e.substring(0, e.length() - 1);
          if (bundleKeys.stream().noneMatch(x -> x.startsWith(prefix)) && !t.hasKeyPrefix(prefix)) {
            warning(k, w.name(), path, "no localization key starts with " + prefix + " in the bundle nor in this realm");
          }
        } else {
          keyWarning(k, w.name(), path, e);
        }
      }
    }

    void written(String name, boolean isContainer, JsonNode manifest) {
      widgetsAfter.put(name, new ContentValidator.WidgetInfo(true, true, false, isContainer));
      widgetDefs.put(name, new DependencyScanner.WidgetDef(manifest, false));
    }

    void keepTarget(String name, WidgetState e) {
      // A built-in may be published by the sync inside the import.
      BuiltinAfter a = e.builtin() ? builtinsAfter.get(name) : null;
      boolean published = a != null ? a.presentAfter() : e.version() > 0;
      boolean isContainer =
          a != null && !a.presentNow() && a.presentAfter() ? shipped.get(name).isContainer() : e.isContainer();
      widgetsAfter.put(
          name, new ContentValidator.WidgetInfo(true, published, "DEPRECATED".equals(e.status()), isContainer));
      widgetDefs.put(name, new DependencyScanner.WidgetDef(e.effectiveManifest(), e.builtin()));
    }

    ContentValidator.WidgetInfo widgetAfter(String name) throws SQLException {
      ContentValidator.WidgetInfo info = widgetsAfter.get(name);
      if (info != null) {
        return info;
      }
      Optional<WidgetState> e = t.widget(name);
      if (e.isEmpty() && plan.syncsBuiltins() && builtinsAfter.containsKey(name)) {
        // No row yet: the sync inside the import installs the built-in (and publishes it if its imports resolve).
        BuiltinWidgets.Definition d = shipped.get(name);
        info = new ContentValidator.WidgetInfo(true, builtinsAfter.get(name).presentAfter(), false, d.isContainer());
        widgetsAfter.put(name, info);
        widgetDefs.put(name, new DependencyScanner.WidgetDef(d.manifest(), true));
        return info;
      }
      if (e.isEmpty()) {
        widgetsAfter.put(name, ContentValidator.WidgetInfo.MISSING);
        return ContentValidator.WidgetInfo.MISSING;
      }
      keepTarget(name, e.get());
      return widgetsAfter.get(name);
    }

    // ----- themes and states

    void theme(Bundle.Document d) throws SQLException {
      Item item = item(Bundle.THEME, d.name());
      String k = Bundle.THEME;
      ObjectNode body = d.body();
      unknown(k, d.name(), body, THEME_KEYS);
      storable(k, d.name(), body, "");
      name(k, d.name(), Names.newThemeNameProblem(d.name()));
      String displayName = requiredText(k, d.name(), body, "displayName");
      String description = optionalText(k, d.name(), body, "description");
      JsonNode tokens = body.get("tokens");
      ThemeValidator.validateTokens(tokens, "tokens").forEach(p -> error(k, d.name(), p.path(), p.message()));
      JsonNode isDefault = body.get("isDefault");
      if (isDefault != null && isDefault.isBoolean() && isDefault.booleanValue()) {
        warning(k, d.name(), "isDefault", "an import never makes a theme the default");
      }
      Optional<ThemeState> existing = t.theme(d.name());
      if (existing.isPresent()) {
        ThemeState e = existing.get();
        item.existingId = e.id();
        item.existingRevision = e.revision();
        boolean same =
            eq(displayName, e.displayName()) && eq(description, e.description()) && canonicalEq(tokens, e.tokens());
        item.action = same ? SAME : differing(false);
        item.write = new ThemeWrite(d.name(), displayName, emptyToNull(description), e.isDefault(), tokens);
      } else {
        item.action = CREATE;
        item.write = new ThemeWrite(d.name(), displayName, emptyToNull(description), false, tokens);
      }
    }

    void state(Bundle.Document d) throws SQLException {
      Item item = item(Bundle.STATE, d.name());
      String k = Bundle.STATE;
      ObjectNode body = d.body();
      unknown(k, d.name(), body, STATE_KEYS);
      storable(k, d.name(), body, "");
      name(k, d.name(), Names.newStateNameProblem(d.name()));
      String displayName = requiredText(k, d.name(), body, "displayName");
      String description = optionalText(k, d.name(), body, "description");
      String baseType = requiredText(k, d.name(), body, "baseType");
      if (baseType != null && !StateValidator.isBaseType(baseType)) {
        error(k, d.name(), "baseType", "must be one of NUMBER, STRING, BOOLEAN");
      }
      JsonNode rules = body.get("rules");
      StateValidator.validateRules(rules, baseType, "rules").forEach(p -> error(k, d.name(), p.path(), p.message()));
      Optional<StateState> existing = t.state(d.name());
      StateWrite write = new StateWrite(d.name(), displayName, emptyToNull(description), baseType, rules);
      item.write = write;
      if (existing.isPresent()) {
        StateState e = existing.get();
        item.existingId = e.id();
        item.existingRevision = e.revision();
        boolean same =
            eq(displayName, e.displayName()) && eq(description, e.description()) && eq(baseType, e.baseType())
                && canonicalEq(rules, e.rules());
        item.action = same ? SAME : differing(false);
      } else {
        item.action = CREATE;
      }
    }

    // ----- localization

    void localization() throws SQLException {
      int locales = t.localeCount();
      for (Map.Entry<String, ObjectNode> e : b.localization().entrySet()) {
        String locale = e.getKey();
        String k = Bundle.LOCALIZATION;
        Item item = item(k, locale);
        ObjectNode texts = e.getValue();
        ObjectNode normalized = Json.newObject();
        boolean shapeOk = true;
        for (Map.Entry<String, JsonNode> x : texts.properties()) {
          if (!x.getValue().isTextual()) {
            error(k, locale, Problems.child("", x.getKey()), "must be a string");
            shapeOk = false;
            continue;
          }
          normalized.putObject(x.getKey()).put("value", x.getValue().textValue());
        }
        storable(k, locale, texts, "");
        LocalizationValidator.validateTokens(normalized, "").forEach(p -> error(k, locale, p.path(), p.message()));
        Optional<LocaleState> existing = t.locale(locale);
        ObjectNode merged = existing.map(s -> s.tokens().deepCopy()).orElseGet(Json::newObject);
        int added = 0;
        int changed = 0;
        int same = 0;
        int differing = 0;
        for (Map.Entry<String, JsonNode> x : normalized.properties()) {
          JsonNode cur = merged.get(x.getKey());
          String text = x.getValue().get("value").textValue();
          if (cur == null || !cur.isObject()) {
            merged.set(x.getKey(), x.getValue());
            added++;
          } else if (text.equals(cur.path("value").textValue())) {
            same++;
          } else {
            differing++;
            if (o.mode() == Mode.OVERWRITE) {
              ((ObjectNode) cur).put("value", text);
              changed++;
            }
          }
        }
        if (merged.size() > Limits.LOCALIZATION_KEYS) {
          error(k, locale, "", "a locale holds at most " + Limits.LOCALIZATION_KEYS + " keys");
        }
        if (existing.isEmpty()) {
          locales++;
          if (locales > Limits.LOCALES_PER_REALM) {
            error(k, locale, "", "a realm holds at most " + Limits.LOCALES_PER_REALM + " locales");
          }
          item.extra.put("created", true);
        } else {
          item.existingRevision = existing.get().revision();
        }
        item.extra.put("added", added).put("changed", changed).put("same", same);
        if (o.mode() == Mode.SKIP && differing > 0) {
          item.extra.put("kept", differing);
        }
        item.action = o.mode() == Mode.FAIL && differing > 0 ? CONFLICT : MERGE;
        if (shapeOk && added + changed > 0) {
          item.write = merged;
        }
      }
    }

    // ----- views

    /** A view document checked and rewritten for the target. */
    final class PreparedView {
      String name;
      String displayName;
      String description;
      String viewType;
      String layout;
      boolean useLayoutTheme;
      String theme;
      JsonNode parameters;
      JsonNode content;
      boolean published;
      boolean valid;
      ContentValidator.Result result;
    }

    PreparedView prepareView(Bundle.Document d) {
      String k = Bundle.VIEW;
      String n = d.name();
      int before = errorCount();
      ObjectNode body = d.body();
      unknown(k, n, body, VIEW_KEYS);
      storable(k, n, body, "");
      name(k, n, Names.newViewNameProblem(n));
      PreparedView v = new PreparedView();
      v.name = n;
      v.displayName = requiredText(k, n, body, "displayName");
      v.description = optionalText(k, n, body, "description");
      v.viewType = optionalText(k, n, body, "viewType");
      if (v.viewType == null) {
        v.viewType = "PAGE";
      } else if (!VIEW_TYPES.contains(v.viewType)) {
        error(k, n, "viewType", "must be one of PAGE, LAYOUT, DIALOG");
      }
      v.layout = optionalText(k, n, body, "layout");
      v.theme = optionalText(k, n, body, "theme");
      v.useLayoutTheme = bool(k, n, body, "useLayoutTheme", true);
      v.published = bool(k, n, body, "published", false);
      JsonNode parameters = body.get("parameters");
      v.parameters = Json.isAbsent(parameters) ? Json.newObject() : parameters;
      ParametersValidator.validate(v.parameters).forEach(p -> error(k, n, p.path(), p.message()));
      JsonNode content = body.get("content");
      if (Json.isAbsent(content)) {
        content = ContentValidator.emptyDocument();
      }
      content = ContentRewrite.fromPlaceholder(content, o.realm());
      content = ContentRewrite.mapAssets(content, o.assets());
      v.content = content;
      if (Json.serializedSize(content) > Limits.VIEW_CONTENT_BYTES) {
        error(k, n, ContentValidator.ROOT, "more than " + Limits.VIEW_CONTENT_BYTES + " bytes");
      } else {
        v.result = ContentValidator.validate(content, o.realm(), ParametersValidator.names(v.parameters));
        v.result.problems().forEach(p -> error(k, n, p.path(), p.message()));
      }
      v.valid = errorCount() == before;
      return v;
    }

    void view(PreparedView v) throws SQLException {
      String k = Bundle.VIEW;
      String n = v.name;
      Item item = item(k, n);
      int before = errorCount();
      // Layout: in the bundle or the realm, of type LAYOUT; layouts and dialogs have none (docs/navigation.md, "Layouts and the view slot").
      if (v.layout != null && !v.layout.isEmpty()) {
        if ("LAYOUT".equals(v.viewType) || "DIALOG".equals(v.viewType)) {
          error(k, n, "layout", "a view of type " + v.viewType + " cannot have a layout");
        } else if (v.layout.equals(n)) {
          error(k, n, "layout", "must not be the view itself");
        } else {
          String type = viewTypeAfter(v.layout);
          if (type == null) {
            error(k, n, "layout", "unknown layout " + v.layout + ": not in the bundle and not in this realm");
          } else if (!LAYOUT.equals(type)) {
            error(k, n, "layout", "view " + v.layout + " is not of type LAYOUT");
          }
        }
      }
      if (v.theme != null && !v.theme.isEmpty() && !bundleThemes.contains(v.theme) && t.theme(v.theme).isEmpty()) {
        error(k, n, "theme", "unknown theme " + v.theme + ": not in the bundle and not in this realm");
      }
      if (v.result != null) {
        for (String w : v.result.widgetNames()) {
          if (!widgetAfter(w).exists()) {
            error(k, n, ContentValidator.ROOT, "unknown widget " + w + ": not in the bundle and not in this realm");
          }
        }
        for (DependencyScanner.Ref r :
            DependencyScanner.view(
                new DependencyScanner.ViewInput(v.displayName, null, null, v.content), this::widgetDef)) {
          String path = r.paths().isEmpty() ? "" : r.paths().get(0);
          switch (r.kind()) {
            case DependencyScanner.VIEW -> {
              if (viewTypeAfter(r.ref()) == null) {
                warning(k, n, path, "navigation target " + r.ref() + " is not in the bundle nor in this realm");
              }
            }
            case DependencyScanner.MENU -> {
              if (!bundleMenus.contains(r.ref()) && t.menu(r.ref()).isEmpty()) {
                warning(k, n, path, "menu " + r.ref() + " is not in the bundle nor in this realm");
              }
            }
            case DependencyScanner.STATE -> {
              if (!bundleStates.contains(r.ref()) && t.state(r.ref()).isEmpty()) {
                warning(k, n, path, "state definition " + r.ref() + " is not in the bundle nor in this realm");
              }
            }
            case DependencyScanner.THEME -> {
              if (!bundleThemes.contains(r.ref()) && t.theme(r.ref()).isEmpty()) {
                warning(k, n, path, "theme " + r.ref() + " is not in the bundle nor in this realm");
              }
            }
            case DependencyScanner.KEY -> keyWarning(k, n, path, r.ref());
            default -> {
              // Widgets are checked above; assets are listed under requires.
            }
          }
        }
      }
      boolean valid = v.valid && errorCount() == before;
      boolean publish = false;
      if (v.published && o.publish() && valid) {
        List<ApiException.Detail> problems =
            ViewPublishChecks.problems(o.realm(), v.viewType, v.parameters, v.content, lookup());
        if (problems.isEmpty()) {
          publish = true;
        } else {
          ApiException.Detail first = problems.get(0);
          warning(k, n, first.path(), "published in the source but stays DRAFT here: " + first.message()
              + (problems.size() > 1 ? " (and " + (problems.size() - 1) + " more)" : "")
              + (v.result == null ? "" : builtinReasons(v.result.widgetNames())));
        }
      }
      ViewWrite write =
          new ViewWrite(n, v.displayName, emptyToNull(v.description), v.viewType, emptyToNull(v.layout),
              v.useLayoutTheme, emptyToNull(v.theme), v.parameters, v.content);
      item.write = write;
      Optional<ViewState> existing = t.view(n);
      if (existing.isPresent()) {
        ViewState e = existing.get();
        item.existingId = e.id();
        item.existingRevision = e.revision();
        boolean same =
            eq(v.displayName, e.displayName())
                && eq(v.description, e.description())
                && eq(v.viewType, e.viewType())
                && eq(v.layout, e.layout())
                && v.useLayoutTheme == e.useLayoutTheme()
                && eq(v.theme, e.theme())
                && canonicalEq(v.parameters, e.parameters())
                && canonicalEq(v.content, e.content())
                && !(publish && !"PUBLISHED".equals(e.status()));
        item.action = same ? SAME : differing(false);
        item.publish = publish && UPDATE.equals(item.action);
        if (!UPDATE.equals(item.action)) {
          viewsAfter.put(n, new ViewAfter(e.viewType(), e.parameters()));
        }
      } else {
        item.action = CREATE;
        item.publish = publish;
      }
      if (item.publish && v.result != null) {
        for (String w : v.result.widgetNames()) {
          BuiltinAfter a = builtinsAfter.get(w);
          if (a != null && !a.presentNow() && a.presentAfter()) {
            plan.builtinsToPublish.add(w);
          }
        }
      }
      // Whether the import publishes the view (false: it is written and stays or becomes DRAFT, or is not written).
      item.extra.put("publish", item.publish);
    }

    String viewTypeAfter(String name) throws SQLException {
      ViewAfter a = viewsAfter.get(name);
      if (a != null) {
        return a.viewType();
      }
      return t.view(name).map(ViewState::viewType).orElse(null);
    }

    DependencyScanner.WidgetDef widgetDef(String name) {
      return widgetDefs.get(name);
    }

    ViewPublishChecks.Lookup lookup() {
      return new ViewPublishChecks.Lookup() {
        @Override
        public Map<String, ContentValidator.WidgetInfo> widgets(Set<String> names) throws SQLException {
          Map<String, ContentValidator.WidgetInfo> out = new HashMap<>();
          for (String n : names) {
            ContentValidator.WidgetInfo info = widgetAfter(n);
            if (info.exists()) {
              out.put(n, info);
            }
          }
          return out;
        }

        @Override
        public Map<String, JsonNode> viewParameters(Set<String> names) throws SQLException {
          Map<String, JsonNode> out = new HashMap<>();
          for (String n : names) {
            ViewAfter a = viewsAfter.get(n);
            if (a != null) {
              out.put(n, a.parameters());
            } else {
              t.view(n).ifPresent(e -> out.put(n, e.parameters()));
            }
          }
          return out;
        }
      };
    }

    // ----- menus

    void menu(Bundle.Document d) throws SQLException {
      String k = Bundle.MENU;
      String n = d.name();
      Item item = item(k, n);
      ObjectNode body = d.body();
      unknown(k, n, body, MENU_KEYS);
      storable(k, n, body, "");
      name(k, n, Names.newMenuNameProblem(n));
      String label = optionalText(k, n, body, "label");
      String icon = optionalText(k, n, body, "icon");
      if (label != null && !label.isEmpty() && RequestFields.displayNameProblem(label) != null) {
        error(k, n, "label", RequestFields.displayNameProblem(label));
      }
      if (icon != null && !icon.isEmpty() && !Names.isIcon(icon)) {
        error(k, n, "icon", "must match " + Names.ICON.pattern());
      }
      JsonNode roles = body.get(MenuValidator.ALLOWED_ROLES);
      JsonNode items = body.get(MenuValidator.ITEMS);
      try {
        MenuValidator.checkSize(items, roles);
      } catch (ApiException e) {
        e.getDetails().forEach(x -> error(k, n, x.path(), x.message()));
      }
      MenuValidator.validateRoles(roles, MenuValidator.ALLOWED_ROLES).forEach(p -> error(k, n, p.path(), p.message()));
      MenuValidator.validateItems(items).forEach(p -> error(k, n, p.path(), p.message()));
      for (DependencyScanner.Ref r : DependencyScanner.menu(label, items)) {
        String path = r.paths().isEmpty() ? "" : r.paths().get(0);
        switch (r.kind()) {
          case DependencyScanner.VIEW -> {
            if (viewTypeAfter(r.ref()) == null) {
              warning(k, n, path, "view " + r.ref() + " is not in the bundle nor in this realm");
            }
          }
          case DependencyScanner.MENU -> {
            if (!r.ref().equals(n) && !bundleMenus.contains(r.ref()) && t.menu(r.ref()).isEmpty()) {
              warning(k, n, path, "menu " + r.ref() + " is not in the bundle nor in this realm");
            }
          }
          case DependencyScanner.KEY -> keyWarning(k, n, path, r.ref());
          default -> {
            // A menu has no other references.
          }
        }
      }
      JsonNode storedRoles = roles != null && !roles.isNull() ? roles : Json.newArray();
      JsonNode storedItems = items != null && !items.isNull() ? items : Json.newArray();
      item.write = new MenuWrite(n, emptyToNull(label), emptyToNull(icon), storedRoles, storedItems);
      Optional<MenuState> existing = t.menu(n);
      if (existing.isPresent()) {
        MenuState e = existing.get();
        item.existingId = e.id();
        item.existingRevision = e.revision();
        boolean same =
            eq(label, e.label()) && eq(icon, e.icon()) && canonicalEq(storedRoles, e.allowedRoles())
                && canonicalEq(storedItems, e.items());
        item.action = same ? SAME : differing(false);
      } else {
        item.action = CREATE;
      }
    }

    void keyWarning(String kind, String ref, String path, String key) throws SQLException {
      if (!bundleKeys.contains(key) && !t.hasKey(key)) {
        warning(kind, ref, path, "localization key " + key + " is not in the bundle nor in this realm");
      }
    }

    // ----- helpers

    Item item(String kind, String name) {
      Item i = new Item(kind, name);
      plan.items.add(i);
      return i;
    }

    /** The action for an object that exists and differs. */
    String differing(boolean needsAdmin) {
      return switch (o.mode()) {
        case SKIP -> SKIP;
        case FAIL -> CONFLICT;
        case OVERWRITE -> needsAdmin && !o.admin() ? FORBIDDEN : UPDATE;
      };
    }

    int errorCount() {
      int n = 0;
      for (Problem p : plan.problems) {
        if (ERROR.equals(p.severity())) {
          n++;
        }
      }
      return n + plan.dropped;
    }

    void error(String kind, String ref, String path, String message) {
      plan.add(ERROR, kind, ref, path, message);
    }

    void warning(String kind, String ref, String path, String message) {
      plan.add(WARNING, kind, ref, path, message);
    }

    void name(String kind, String ref, String problem) {
      if (problem != null) {
        error(kind, ref, "name", problem);
      }
    }

    void unknown(String kind, String ref, ObjectNode body, Set<String> allowed) {
      for (String f : iterable(body)) {
        if (!allowed.contains(f)) {
          error(kind, ref, Problems.child("", f), "unknown member");
        }
      }
    }

    void storable(String kind, String ref, JsonNode node, String path) {
      Problems p = new Problems(path);
      Json.checkStorable(node, path, p);
      p.details().forEach(d -> error(kind, ref, d.path(), d.message()));
    }

    void size(String kind, String ref, String path, String text, int limit) {
      if (text != null && text.getBytes(StandardCharsets.UTF_8).length > limit) {
        error(kind, ref, path, "more than " + limit + " bytes");
      }
    }

    String requiredText(String kind, String ref, ObjectNode body, String member) {
      JsonNode v = body.get(member);
      if (v == null || !v.isTextual()) {
        error(kind, ref, member, "is required and must be a string");
        return null;
      }
      String problem = RequestFields.displayNameProblem(v.textValue());
      if ("displayName".equals(member) && problem != null) {
        error(kind, ref, member, problem);
      }
      return v.textValue();
    }

    String optionalText(String kind, String ref, ObjectNode body, String member) {
      JsonNode v = body.get(member);
      if (v == null || v.isNull()) {
        return null;
      }
      if (!v.isTextual()) {
        error(kind, ref, member, "must be a string");
        return null;
      }
      if ("description".equals(member) && RequestFields.descriptionProblem(v.textValue()) != null) {
        error(kind, ref, member, RequestFields.descriptionProblem(v.textValue()));
      }
      return v.textValue();
    }

    boolean bool(String kind, String ref, ObjectNode body, String member, boolean fallback) {
      JsonNode v = body.get(member);
      if (v == null || v.isNull()) {
        return fallback;
      }
      if (!v.isBoolean()) {
        error(kind, ref, member, "must be a boolean");
        return fallback;
      }
      return v.booleanValue();
    }
  }

  // ---------------------------------------------------------------------------------------------------------------

  static Iterable<String> iterable(ObjectNode o) {
    List<String> names = new ArrayList<>();
    o.fieldNames().forEachRemaining(names::add);
    return names;
  }

  static <T> List<T> sorted(List<T> list, java.util.function.Function<T, String> key) {
    List<T> out = new ArrayList<>(list);
    out.sort(Comparator.comparing(key));
    return out;
  }

  static String text(JsonNode o, String member, String fallback) {
    JsonNode v = o == null ? null : o.get(member);
    return v != null && v.isTextual() ? v.textValue() : fallback;
  }

  /** Equal, with null and {@code ""} counted as the same (stored as null). */
  static boolean eq(String a, String b) {
    return emptyToNull(a) == null ? emptyToNull(b) == null : a.equals(b);
  }

  /** The valid {@code package@version} strings of a JSON array, distinct and sorted (at most 100). */
  static List<String> libraryKeys(JsonNode array) {
    TreeSet<String> out = new TreeSet<>();
    if (array != null && array.isArray()) {
      for (JsonNode n : array) {
        String s = n.textValue();
        int at = s == null ? -1 : s.lastIndexOf('@');
        if (at > 0 && Names.isPackageName(s.substring(0, at)) && Names.isVersion(s.substring(at + 1))
            && out.size() < 100) {
          out.add(s);
        }
      }
    }
    return List.copyOf(out);
  }

  /** The package of a {@code package@version} key. */
  static String packageOf(String key) {
    int at = key.lastIndexOf('@');
    return at > 0 ? key.substring(0, at) : key;
  }

  static boolean canonicalEq(JsonNode a, JsonNode b) {
    if (a == null || a.isNull() || b == null || b.isNull()) {
      return (a == null || a.isNull()) && (b == null || b.isNull());
    }
    return BuiltinWidgets.canonical(a).equals(BuiltinWidgets.canonical(b));
  }

  static String emptyToNull(String s) {
    return s == null || s.isEmpty() ? null : s;
  }

  static void collectRoles(JsonNode roles, Set<String> out) {
    if (roles != null && roles.isArray()) {
      roles.forEach(r -> {
        if (r.isTextual() && out.size() < Limits.CLOSURE_OBJECTS) {
          out.add(r.textValue());
        }
      });
    }
  }

  static void collectItemRoles(JsonNode items, Set<String> out, int depth) {
    if (items == null || !items.isArray() || depth > DependencyScanner.MAX_DEPTH) {
      return;
    }
    for (JsonNode item : items) {
      if (item.isObject()) {
        collectRoles(item.get("allowedRoles"), out);
        collectItemRoles(item.get("items"), out, depth + 1);
      }
    }
  }
}
