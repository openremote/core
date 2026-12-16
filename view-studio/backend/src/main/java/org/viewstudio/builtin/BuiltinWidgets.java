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

package org.viewstudio.builtin;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.TextNode;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.logging.Level;
import java.util.logging.Logger;
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.db.Db;
import org.viewstudio.store.LibraryStore;
import org.viewstudio.store.WidgetStore;
import org.viewstudio.store.WidgetStore.DraftChange;
import org.viewstudio.store.WidgetStore.NamedWidget;
import org.viewstudio.store.WidgetStore.NewWidget;
import org.viewstudio.validation.ImportScanner;
import org.viewstudio.validation.LibraryFiles;
import org.viewstudio.validation.ManifestValidator;
import org.viewstudio.web.ImportMaps;
import org.viewstudio.web.ImportMaps.ImportMap;
import org.viewstudio.web.ImportMaps.LibraryRef;

/**
 * The ten built-in widgets (docs/api.md, Built-in widgets): their definitions shipped in the JAR under
 * {@code builtin/<name>/} ({@code widget.js}, {@code widget.css}, {@code manifest.json}) and the installer that keeps
 * the rows of a realm in line with them.
 *
 * <p><b>Loading.</b> {@link #fromClasspath()} reads and validates the definitions once (at service init) with the
 * same checks as a widget publish, except the import resolution (manifest schema and size, code and CSS size, default
 * export, manifest export, only bare import specifiers). A broken definition is logged at SEVERE and left out; it is
 * never a failure of the Manager or of the extension. The unit tests load the same resources, so a broken definition
 * also fails the build.
 *
 * <p><b>Sync of a realm</b> ({@link #sync}): one transaction per widget, in which the realm's built-in lock and then
 * its library lock are taken, the row is read {@code FOR UPDATE}, the import map is built and {@link #plan} decides:
 *
 * <ul>
 *   <li>no row: insert it as a draft with {@code is_builtin = true};
 *   <li>a row of a user widget ({@code is_builtin = false}): never touched, reported as {@code skipped};
 *   <li>a built-in row whose draft differs from the shipped definition (SHA-256 over code, CSS and canonical
 *       manifest, {@link #hash}): the draft is updated;
 *   <li>then, if every import resolves in the realm import map and the published side differs from the shipped
 *       definition (or was never published, or the resolved dependencies changed): publish, {@code version + 1};
 *   <li>if an import does not resolve: no publish and no error; the widget stays a draft (version 0) or keeps the
 *       version it has, and is reported as {@code pending} with the missing specifiers.
 * </ul>
 *
 * <p><b>Concurrency.</b> Two syncs of one realm (two requests, two threads, two Manager nodes) are serialised per
 * widget by the transaction level advisory lock {@code BUILTINS} of the realm: the second one reads the row the first
 * one committed and finds nothing to do. The insert additionally uses {@code ON CONFLICT (realm, name) DO NOTHING},
 * because a user's {@code POST /widgets} does not take the built-in lock: whichever commits the name first owns it,
 * and a built-in that lost the race is reported as {@code skipped}. Lock order is built-ins before libraries
 * everywhere, so no deadlock with library uploads, deletes and widget publishes (which take the library lock only).
 *
 * <p><b>When.</b> Lazily, at most once per realm per JVM start, before the first widget list, widget get or view
 * publish of the realm ({@link #ensureSynced}); again after every successful library upload or delete in the realm
 * ({@link #syncAfterLibraryChange}); and on demand ({@code POST /builtins/sync}). A failure of a lazy or library
 * triggered sync is logged and never fails the request that triggered it. An import that creates libraries runs the
 * sync inside its own transaction ({@link #syncIn}); there a failure fails the import.
 */
public final class BuiltinWidgets {

  private static final Logger LOG = Logger.getLogger(BuiltinWidgets.class.getName());

  /** The built-in widget names, in installation order. */
  public static final List<String> NAMES =
      List.of(
          "flex-container",
          "grid-container",
          "value-display",
          "button",
          "text-input",
          "data-table",
          "echarts-chart",
          "absolute-container",
          "view-slot",
          "menu-nav",
          "locale-select",
          "theme-select");

  /** Classpath folder of the definitions. */
  public static final String RESOURCE_ROOT = "builtin/";

  /** {@code created_by} / {@code updated_by} / {@code published_by} of the rows the installer writes. */
  public static final String USER = "view-studio";

  /** How long a request waits for a lazy sync of its realm that another request is running. */
  static final long LAZY_WAIT_SECONDS = 30;

  /** One shipped built-in widget. {@code imports} are the distinct bare import specifiers in source order. */
  public record Definition(String name, String code, String css, JsonNode manifest, String hash, List<String> imports) {

    public String displayName() {
      return manifest.path("displayName").asText(name);
    }

    public String category() {
      return manifest.path("category").asText("General");
    }

    public String icon() {
      JsonNode v = manifest.get("icon");
      return v != null && v.isTextual() ? v.textValue() : null;
    }

    public boolean isContainer() {
      return ManifestValidator.isContainer(manifest);
    }
  }

  /**
   * Runs one unit of work in one transaction and returns its result: {@code Db::call} in the Manager. A separate
   * interface so that the installer can also run on a plain JDBC connection (local verification against
   * PostgreSQL without the Manager).
   */
  @FunctionalInterface
  public interface Transactions {
    <T> T call(Db.SqlFunction<T> work);
  }

  /** Reads a resource as UTF-8 text; null when it does not exist. */
  @FunctionalInterface
  public interface ResourceReader {
    String read(String path) throws IOException;
  }

  /** The loaded definitions and, per broken built-in, its problems. */
  public record Loaded(List<Definition> definitions, Map<String, List<String>> errors) {}

  /** What the installer knows about an existing row. {@code publishedHash} is null when never published. */
  public record Existing(
      boolean builtin, int version, String draftHash, String publishedHash, List<String> dependencies) {}

  /** Import resolution against a realm import map: dependencies ({@code package@version}, sorted) and misses. */
  public record Resolution(List<String> dependencies, List<String> missing) {

    public boolean resolves() {
      return missing.isEmpty();
    }
  }

  /** The decision for one built-in in one realm. */
  public record Plan(boolean skip, boolean insert, boolean updateDraft, boolean publish, List<String> missing) {

    static final Plan SKIP = new Plan(true, false, false, false, List.of());
    static final Plan NOTHING = new Plan(false, false, false, false, List.of());

    public boolean pending() {
      return !missing.isEmpty();
    }
  }

  /** A built-in that cannot be published in the realm because these import specifiers do not resolve. */
  public record Pending(String name, List<String> missing) {}

  /** Result of a sync of one realm. {@code failed} holds built-ins that broke at load time or in their transaction. */
  public record Report(
      List<String> installed,
      List<String> updated,
      List<String> published,
      List<Pending> pending,
      List<String> skipped,
      List<String> failed) {

    public boolean changedSomething() {
      return !installed.isEmpty() || !updated.isEmpty() || !published.isEmpty();
    }
  }

  private final List<Definition> definitions;
  private final List<String> brokenNames;
  private final WidgetStore widgets = new WidgetStore();
  private final LibraryStore libraries = new LibraryStore();
  private final ConcurrentHashMap<String, CompletableFuture<Void>> lazy = new ConcurrentHashMap<>();

  public BuiltinWidgets(Loaded loaded) {
    this.definitions = List.copyOf(loaded.definitions());
    this.brokenNames = List.copyOf(loaded.errors().keySet());
  }

  /** Loads the definitions from the extension's class loader and logs every broken one at SEVERE. */
  public static BuiltinWidgets fromClasspath() {
    Loaded loaded = load(classpath(BuiltinWidgets.class.getClassLoader()));
    loaded.errors()
        .forEach(
            (name, problems) ->
                LOG.severe(
                    "View Studio: built-in widget " + name + " is broken and will not be installed: "
                        + String.join("; ", problems)));
    LOG.info("View Studio: " + loaded.definitions().size() + " built-in widgets loaded");
    return new BuiltinWidgets(loaded);
  }

  /** The valid definitions, in {@link #NAMES} order. */
  public List<Definition> definitions() {
    return definitions;
  }

  /** Names of built-ins that failed to load. */
  public List<String> brokenNames() {
    return brokenNames;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Loading (pure apart from the reader)

  /** A reader over a class loader's resources. */
  public static ResourceReader classpath(ClassLoader loader) {
    return path -> {
      try (InputStream in = loader.getResourceAsStream(path)) {
        return in == null ? null : new String(in.readAllBytes(), StandardCharsets.UTF_8);
      }
    };
  }

  /** Loads and validates every built-in of {@link #NAMES}. Never throws. */
  public static Loaded load(ResourceReader reader) {
    List<Definition> ok = new ArrayList<>();
    Map<String, List<String>> errors = new LinkedHashMap<>();
    for (String name : NAMES) {
      List<String> problems = new ArrayList<>();
      Definition d = null;
      try {
        d = loadOne(reader, name, problems);
      } catch (IOException | RuntimeException e) {
        problems.add("cannot be read: " + e);
      }
      if (d != null && problems.isEmpty()) {
        ok.add(d);
      } else {
        errors.put(name, List.copyOf(problems));
      }
    }
    return new Loaded(List.copyOf(ok), errors);
  }

  private static Definition loadOne(ResourceReader reader, String name, List<String> problems) throws IOException {
    String base = RESOURCE_ROOT + name + "/";
    String code = reader.read(base + "widget.js");
    String css = reader.read(base + "widget.css");
    String manifestText = reader.read(base + "manifest.json");
    if (code == null) {
      problems.add("widget.js is missing");
    }
    if (css == null) {
      problems.add("widget.css is missing");
    }
    if (manifestText == null) {
      problems.add("manifest.json is missing");
    }
    if (!problems.isEmpty()) {
      return null;
    }
    code = normalizeLineEndings(code);
    css = normalizeLineEndings(css);
    JsonNode manifest;
    try {
      manifest = Json.parse(manifestText);
    } catch (ApiException e) {
      problems.add("manifest.json is not valid JSON: " + e.getDetails());
      return null;
    }
    problems.addAll(problems(name, code, css, manifest));
    if (!problems.isEmpty()) {
      return null;
    }
    return new Definition(name, code, css, manifest, hash(code, css, manifest), bareImports(code));
  }

  /**
   * The checks of a built-in definition: everything a publish checks except the import resolution, which depends on
   * the realm (docs/api.md, Draft save and publish checks).
   */
  static List<String> problems(String name, String code, String css, JsonNode manifest) {
    List<String> out = new ArrayList<>();
    try {
      ManifestValidator.checkSize(manifest);
    } catch (ApiException e) {
      out.add("manifest is larger than " + Limits.MANIFEST_BYTES + " bytes");
    }
    ManifestValidator.validate(manifest, name).forEach(d -> out.add(d.path() + ": " + d.message()));
    if (code.getBytes(StandardCharsets.UTF_8).length > Limits.WIDGET_CODE_BYTES) {
      out.add("widget.js is larger than " + Limits.WIDGET_CODE_BYTES + " bytes");
    }
    if (css.getBytes(StandardCharsets.UTF_8).length > Limits.WIDGET_CSS_BYTES) {
      out.add("widget.css is larger than " + Limits.WIDGET_CSS_BYTES + " bytes");
    }
    if (code.isBlank()) {
      out.add("widget.js is blank");
    } else {
      if (!ImportScanner.hasDefaultExport(code)) {
        out.add("widget.js has no default export");
      }
      if (!ImportScanner.hasManifestExport(code)) {
        out.add("widget.js does not export manifest");
      }
    }
    for (ImportScanner.Specifier s : ImportScanner.scan(code)) {
      if (s.kind() != ImportScanner.Kind.BARE) {
        out.add("widget.js line " + s.line() + ": import of '" + s.value() + "' is not a bare package name");
      }
    }
    return out;
  }

  /** The distinct bare import specifiers of the code, in source order. */
  static List<String> bareImports(String code) {
    LinkedHashSet<String> out = new LinkedHashSet<>();
    for (ImportScanner.Specifier s : ImportScanner.scan(code)) {
      if (s.kind() == ImportScanner.Kind.BARE) {
        out.add(s.value());
      }
    }
    return List.copyOf(out);
  }

  static String normalizeLineEndings(String text) {
    return text.replace("\r\n", "\n");
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Change detection (pure)

  /**
   * SHA-256 (hex) over code, CSS and the canonical manifest, each length prefixed. Null code or CSS count as empty.
   * The canonical manifest ({@link #canonical}) does not depend on member order or number formatting, so a manifest
   * that went through PostgreSQL {@code jsonb} (which reorders members) hashes like the shipped one.
   */
  public static String hash(String code, String css, JsonNode manifest) {
    String c = code == null ? "" : code;
    String s = css == null ? "" : css;
    String m = canonical(manifest);
    String text =
        "code:" + c.length() + ":" + c + "\ncss:" + s.length() + ":" + s + "\nmanifest:" + m.length() + ":" + m;
    return LibraryFiles.sha256Hex(text.getBytes(StandardCharsets.UTF_8));
  }

  /**
   * Canonical JSON text: object members sorted by name, numbers as {@link java.math.BigDecimal} without trailing
   * zeros ({@code 8}, {@code 8.0} and {@code 8.00} are equal), strings escaped by Jackson, no whitespace.
   */
  public static String canonical(JsonNode node) {
    StringBuilder b = new StringBuilder();
    canonical(node, b, 0);
    return b.toString();
  }

  private static void canonical(JsonNode node, StringBuilder b, int depth) {
    if (depth > 200) {
      throw new IllegalArgumentException("JSON nested too deeply");
    }
    if (node == null || node.isNull() || node.isMissingNode()) {
      b.append("null");
    } else if (node.isObject()) {
      TreeMap<String, JsonNode> sorted = new TreeMap<>();
      node.properties().forEach(e -> sorted.put(e.getKey(), e.getValue()));
      b.append('{');
      boolean first = true;
      for (Map.Entry<String, JsonNode> e : sorted.entrySet()) {
        if (!first) {
          b.append(',');
        }
        first = false;
        b.append(Json.write(TextNode.valueOf(e.getKey())));
        b.append(':');
        canonical(e.getValue(), b, depth + 1);
      }
      b.append('}');
    } else if (node.isArray()) {
      b.append('[');
      for (int i = 0; i < node.size(); i++) {
        if (i > 0) {
          b.append(',');
        }
        canonical(node.get(i), b, depth + 1);
      }
      b.append(']');
    } else if (node.isNumber()) {
      b.append(node.decimalValue().stripTrailingZeros().toString());
    } else if (node.isBoolean()) {
      b.append(node.booleanValue());
    } else {
      b.append(Json.write(node));
    }
  }

  /** The installer's view of a stored row. */
  static Existing existing(NamedWidget w) {
    String draftHash = w.draftCode() == null ? null : hash(w.draftCode(), w.draftCss(), w.draftManifest());
    String publishedHash =
        w.version() > 0 && w.publishedCode() != null
            ? hash(w.publishedCode(), w.publishedCss(), w.publishedManifest())
            : null;
    return new Existing(w.isBuiltin(), w.version(), draftHash, publishedHash, w.dependencies());
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Planning (pure)

  /** Resolves the import specifiers in the realm import map (ESM {@code imports} only, as a publish does). */
  public static Resolution resolve(List<String> imports, ImportMap map) {
    TreeSet<String> dependencies = new TreeSet<>();
    List<String> missing = new ArrayList<>();
    for (String spec : imports) {
      Optional<LibraryRef> lib = map.resolveModule(spec);
      if (lib.isPresent()) {
        dependencies.add(lib.get().key());
      } else if (!missing.contains(spec)) {
        missing.add(spec);
      }
    }
    return new Resolution(List.copyOf(dependencies), List.copyOf(missing));
  }

  /**
   * The decision for one built-in.
   *
   * @param shippedHash {@link #hash} of the shipped definition
   * @param existing the stored row, or null when the realm has no widget of that name
   * @param resolution the import resolution in the realm
   */
  public static Plan plan(String shippedHash, Existing existing, Resolution resolution) {
    if (existing != null && !existing.builtin()) {
      return Plan.SKIP;
    }
    boolean insert = existing == null;
    boolean updateDraft = !insert && !shippedHash.equals(existing.draftHash());
    if (!resolution.resolves()) {
      return new Plan(false, insert, updateDraft, false, resolution.missing());
    }
    boolean publish =
        insert
            || existing.version() == 0
            || !shippedHash.equals(existing.publishedHash())
            || !new TreeSet<>(resolution.dependencies()).equals(new TreeSet<>(existing.dependencies()));
    return new Plan(false, insert, updateDraft, publish, List.of());
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Sync (database)

  /**
   * Synchronises every built-in into the realm, one transaction per widget. A widget whose transaction fails is
   * logged and reported as {@code failed}; the others continue. Never throws for a database failure.
   */
  public Report sync(Db db, String realm) {
    return sync((Transactions) db::call, realm);
  }

  /** {@link #sync(Db, String)} on any transaction runner. */
  public Report sync(Transactions tx, String realm) {
    List<String> installed = new ArrayList<>();
    List<String> updated = new ArrayList<>();
    List<String> published = new ArrayList<>();
    List<Pending> pending = new ArrayList<>();
    List<String> skipped = new ArrayList<>();
    List<String> failed = new ArrayList<>(brokenNames);
    for (Definition d : definitions) {
      Plan plan;
      try {
        plan = tx.call(c -> syncOne(c, realm, d));
      } catch (RuntimeException e) {
        LOG.log(
            Level.WARNING,
            "View Studio: built-in widget " + d.name() + " could not be synchronised in realm " + realm,
            e);
        failed.add(d.name());
        continue;
      }
      if (plan.skip()) {
        skipped.add(d.name());
        continue;
      }
      if (plan.insert()) {
        installed.add(d.name());
      }
      if (plan.updateDraft()) {
        updated.add(d.name());
      }
      if (plan.publish()) {
        published.add(d.name());
      }
      if (plan.pending()) {
        pending.add(new Pending(d.name(), plan.missing()));
      }
    }
    Report report =
        new Report(
            List.copyOf(installed),
            List.copyOf(updated),
            List.copyOf(published),
            List.copyOf(pending),
            List.copyOf(skipped),
            List.copyOf(failed));
    if (report.changedSomething() || !skipped.isEmpty() || !failed.isEmpty()) {
      LOG.info(
          "View Studio: built-in widgets of realm " + realm + ": installed " + installed + ", updated " + updated
              + ", published " + published + ", pending " + pending + ", skipped (user widgets of the same name) "
              + skipped + ", failed " + failed);
    }
    return report;
  }

  /**
   * The sync of every built-in inside the caller's transaction (the import of a bundle that creates libraries,
   * docs/packaging.md): the same per widget steps as {@link #sync}, but on one connection, and a failure is not
   * contained: it is thrown, so the caller's transaction rolls back every row this sync touched together with its own
   * writes. Built-ins that failed to load are reported as {@code failed}. The caller must hold no lock that is taken
   * after the built-in lock elsewhere (take {@link WidgetStore#lockBuiltins} first).
   */
  public Report syncIn(Connection c, String realm) throws SQLException {
    List<String> installed = new ArrayList<>();
    List<String> updated = new ArrayList<>();
    List<String> published = new ArrayList<>();
    List<Pending> pending = new ArrayList<>();
    List<String> skipped = new ArrayList<>();
    for (Definition d : definitions) {
      Plan plan = syncOne(c, realm, d);
      if (plan.skip()) {
        skipped.add(d.name());
        continue;
      }
      if (plan.insert()) {
        installed.add(d.name());
      }
      if (plan.updateDraft()) {
        updated.add(d.name());
      }
      if (plan.publish()) {
        published.add(d.name());
      }
      if (plan.pending()) {
        pending.add(new Pending(d.name(), plan.missing()));
      }
    }
    return new Report(
        List.copyOf(installed),
        List.copyOf(updated),
        List.copyOf(published),
        List.copyOf(pending),
        List.copyOf(skipped),
        List.copyOf(brokenNames));
  }

  private Plan syncOne(Connection c, String realm, Definition d) throws SQLException {
    widgets.lockBuiltins(c, realm);
    libraries.lock(c, realm);
    Optional<NamedWidget> current = widgets.findByNameForUpdate(c, realm, d.name());
    List<LibraryRef> refs =
        libraries.list(c, realm).stream()
            .map(r -> new LibraryRef(r.packageName(), r.version(), r.format(), r.entryFile()))
            .toList();
    Resolution resolution = resolve(d.imports(), ImportMaps.build(realm, refs));
    Plan plan = plan(d.hash(), current.map(BuiltinWidgets::existing).orElse(null), resolution);
    if (plan.skip()) {
      return plan;
    }
    UUID id;
    int revision;
    if (plan.insert()) {
      id = UUID.randomUUID();
      NewWidget w =
          new NewWidget(
              id, realm, d.name(), d.displayName(), d.category(), d.icon(), d.isContainer(), d.code(), d.css(),
              d.manifest(), USER);
      if (!widgets.insertBuiltin(c, w)) {
        // The name was committed by someone else after the read above (only a user's create can do that, because
        // installers of this realm hold the built-in lock): a user widget, so skipped; otherwise nothing to do.
        Optional<NamedWidget> now = widgets.findByNameForUpdate(c, realm, d.name());
        return now.isPresent() && !now.get().isBuiltin() ? Plan.SKIP : Plan.NOTHING;
      }
      revision = 1;
    } else {
      NamedWidget cur = current.orElseThrow();
      id = cur.id();
      revision = cur.revision();
      if (plan.updateDraft()) {
        // is_container follows the draft until the first publish, then the published manifest.
        boolean isContainer = cur.version() == 0 ? d.isContainer() : cur.isContainer();
        widgets.updateDraft(
            c,
            realm,
            id,
            revision,
            new DraftChange(
                d.displayName(), d.category(), d.icon(), d.code(), d.css(), d.manifest(), isContainer, USER));
        revision++;
      }
    }
    if (plan.publish()) {
      widgets.publish(c, realm, id, revision, resolution.dependencies(), d.isContainer(), USER);
    }
    return plan;
  }

  /**
   * The lazy sync: runs {@link #sync} the first time a realm asks in this JVM; later calls return at once. A caller
   * that arrives while another request runs the first sync waits for it (at most {@link #LAZY_WAIT_SECONDS}).
   * Never throws (except {@link VirtualMachineError}); failures are logged. A failed first sync is not retried
   * lazily (at most once per realm per JVM start); a library change or {@code POST /builtins/sync} runs it again.
   */
  public void ensureSynced(Db db, String realm) {
    CompletableFuture<Void> existing = lazy.get(realm);
    if (existing != null && existing.isDone()) {
      return;
    }
    CompletableFuture<Void> mine = new CompletableFuture<>();
    CompletableFuture<Void> running = lazy.putIfAbsent(realm, mine);
    if (running == null) {
      try {
        sync(db, realm);
      } catch (VirtualMachineError e) {
        throw e;
      } catch (Throwable t) {
        LOG.log(Level.SEVERE, "View Studio: built-in widget sync of realm " + realm + " failed", t);
      } finally {
        mine.complete(null);
      }
      return;
    }
    try {
      running.get(LAZY_WAIT_SECONDS, TimeUnit.SECONDS);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    } catch (ExecutionException | TimeoutException e) {
      LOG.log(Level.WARNING, "View Studio: waiting for the built-in widget sync of realm " + realm + " failed", e);
    }
  }

  /**
   * The sync after a successful library upload or delete in the realm. Counts as the realm's lazy sync. Never throws
   * (except {@link VirtualMachineError}); failures are logged.
   */
  public void syncAfterLibraryChange(Db db, String realm) {
    lazy.putIfAbsent(realm, CompletableFuture.completedFuture(null));
    try {
      sync(db, realm);
    } catch (VirtualMachineError e) {
      throw e;
    } catch (Throwable t) {
      LOG.log(
          Level.SEVERE,
          "View Studio: built-in widget sync of realm " + realm + " after a library change failed",
          t);
    }
  }

  /** The forced sync of {@code POST /builtins/sync}; counts as the realm's lazy sync. */
  public Report forceSync(Db db, String realm) {
    lazy.putIfAbsent(realm, CompletableFuture.completedFuture(null));
    return sync(db, realm);
  }
}
