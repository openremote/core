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
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.SortedMap;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.regex.Pattern;
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.api.Problems;
import org.viewstudio.validation.Names;

/**
 * Plans an export (docs/packaging.md, "Export"): which objects go into the bundle, what the bundle requires and what cannot be
 * packed. Pure: the realm is read through an {@link ExportSource}.
 */
public final class ExportPlanner {

  public static final String USED = "used";
  public static final String ALL = "all";
  public static final String DEFAULT_NAME = "view-studio-bundle";
  public static final Pattern BUNDLE_NAME = Pattern.compile("^[a-z0-9][a-z0-9-]{0,62}$");

  static final Set<String> REQUEST_KEYS = Set.of("roots", "includeDependencies", "localization", "name");
  static final Set<String> ROOT_KEYS = Set.of("kind", "name");

  /** What an export needs from the realm. The catalog part drives the closure. */
  public interface ExportSource extends DependencyScanner.Catalog {
    /** The bundle document of a view (docs/packaging.md, "Bundle format"), {@code content} as stored. */
    Optional<ObjectNode> viewDocument(String name);

    Optional<WidgetData> widgetData(String name);

    /** A library by {@code package@version}, with its bytes. */
    Optional<Bundle.Library> libraryFile(String key);

    /** The bundle document of a menu, theme or state (docs/packaging.md, "Bundle format"). */
    Optional<ObjectNode> menuDocument(String name);

    Optional<ObjectNode> themeDocument(String name);

    Optional<ObjectNode> stateDocument(String name);

    /** Locale (without {@code system}) to key to text, of every row of the realm. */
    SortedMap<String, SortedMap<String, String>> localization();
  }

  /**
   * A widget of the realm: {@code manifest} null when it was never published; {@code code} and {@code css} are the
   * published side; {@code dependencies} the {@code package@version} list of the published side (empty when never
   * published).
   */
  public record WidgetData(
      boolean builtin, int version, ObjectNode manifest, String code, String css, List<String> dependencies) {

    public WidgetData {
      dependencies = dependencies == null ? List.of() : List.copyOf(dependencies);
    }
  }

  /** A parsed export request. */
  public record Request(
      List<DependencyScanner.Root> roots, boolean includeDependencies, String localization, String name) {}

  /** One problem of an export: the object is not packed. */
  public record Problem(String kind, String ref, String message) {}

  /** The outcome: the bundle and the plan answer. */
  public record Plan(Bundle bundle, ObjectNode answer) {}

  private ExportPlanner() {}

  /** Parses and checks the request body (400 with all problems). */
  public static Request request(ObjectNode body) {
    Problems p = new Problems("");
    Json.rejectUnknown(body, REQUEST_KEYS, "", p);
    List<DependencyScanner.Root> roots = new ArrayList<>();
    JsonNode r = body.get("roots");
    if (r == null || !r.isArray() || r.isEmpty() || r.size() > Limits.EXPORT_ROOTS) {
      p.add("roots", "must be an array of 1 to " + Limits.EXPORT_ROOTS + " roots");
    } else {
      Set<String> seen = new TreeSet<>();
      for (int i = 0; i < r.size(); i++) {
        String ip = Problems.index("roots", i);
        JsonNode o = r.get(i);
        if (!o.isObject()) {
          p.add(ip, "must be an object {kind, name}");
          continue;
        }
        Json.rejectUnknown((ObjectNode) o, ROOT_KEYS, ip, p);
        String kind = o.path("kind").textValue();
        String name = o.path("name").textValue();
        if (kind == null || !BundleReader.ROOT_KINDS.contains(kind)) {
          p.add(Problems.child(ip, "kind"), "must be one of view, menu, widget, theme, state");
        } else if (!Names.isWidgetName(name)) {
          p.add(Problems.child(ip, "name"), "must match " + Names.WIDGET_NAME.pattern());
        } else if (seen.add(kind + "\u0000" + name)) {
          roots.add(new DependencyScanner.Root(kind, name));
        }
      }
    }
    JsonNode deps = body.get("includeDependencies");
    boolean include = true;
    if (deps != null && !deps.isNull()) {
      if (!deps.isBoolean()) {
        p.add("includeDependencies", "must be a boolean");
      } else {
        include = deps.booleanValue();
      }
    }
    JsonNode loc = body.get("localization");
    String localization = USED;
    if (loc != null && !loc.isNull()) {
      if (!loc.isTextual() || !(USED.equals(loc.textValue()) || ALL.equals(loc.textValue()))) {
        p.add("localization", "must be used or all");
      } else {
        localization = loc.textValue();
      }
    }
    JsonNode n = body.get("name");
    String name = DEFAULT_NAME;
    if (n != null && !n.isNull()) {
      if (!n.isTextual() || !BUNDLE_NAME.matcher(n.textValue()).matches()) {
        p.add("name", "must match " + BUNDLE_NAME.pattern());
      } else {
        name = n.textValue();
      }
    }
    p.throwIfAny("Request is invalid");
    return new Request(List.copyOf(roots), include, localization, name);
  }

  /**
   * Plans the export. 400 for a root that does not exist in the realm (or beyond the closure ceiling), 413 for a
   * bundle over the limits.
   */
  public static Plan plan(Request req, ExportSource source, String createdAt, Bundle.Generator generator) {
    Problems missing = new Problems("roots");
    for (int i = 0; i < req.roots().size(); i++) {
      DependencyScanner.Root r = req.roots().get(i);
      if (source.find(r.kind(), r.name()).isEmpty()) {
        missing.add(Problems.index("roots", i), "unknown " + r.kind() + " " + r.name());
      }
    }
    missing.throwIfAny("Request is invalid");

    List<DependencyScanner.Item> reached =
        DependencyScanner.closure(req.roots(), source, req.includeDependencies(), Limits.CLOSURE_OBJECTS);
    // What is packed: the roots, plus with includeDependencies the closure. Without it, the direct references of the
    // roots only tell the requirements (built-ins, assets) and the used keys.
    TreeSet<String> views = new TreeSet<>();
    TreeSet<String> menus = new TreeSet<>();
    TreeSet<String> widgets = new TreeSet<>();
    TreeSet<String> libraries = new TreeSet<>();
    TreeSet<String> themes = new TreeSet<>();
    TreeSet<String> states = new TreeSet<>();
    TreeSet<String> keys = new TreeSet<>();
    TreeMap<String, TreeSet<String>> assets = new TreeMap<>();
    TreeSet<String> referencedWidgets = new TreeSet<>();
    List<Problem> problems = new ArrayList<>();
    for (DependencyScanner.Root r : req.roots()) {
      add(r.kind(), r.name(), views, menus, widgets, themes, states);
    }
    for (DependencyScanner.Item it : reached) {
      switch (it.kind()) {
        case DependencyScanner.KEY -> keys.add(it.ref());
        case DependencyScanner.ASSET -> {
          TreeSet<String> users = assets.computeIfAbsent(it.ref(), k -> new TreeSet<>());
          it.via().stream().filter(v -> DependencyScanner.VIEW.equals(v.kind())).forEach(v -> users.add(v.name()));
        }
        case DependencyScanner.WIDGET -> {
          referencedWidgets.add(it.ref());
          if (req.includeDependencies()) {
            widgets.add(it.ref());
          }
        }
        default -> {
          if (!req.includeDependencies()) {
            continue;
          }
          if (it.missing()) {
            problems.add(new Problem(it.kind(), it.ref(), "does not exist in this realm; not packed"));
            continue;
          }
          if (DependencyScanner.LIBRARY.equals(it.kind())) {
            libraries.add(it.ref());
          } else {
            add(it.kind(), it.ref(), views, menus, widgets, themes, states);
          }
        }
      }
    }

    List<Bundle.Document> viewDocs = new ArrayList<>();
    for (String v : views) {
      source.viewDocument(v).ifPresent(d -> {
        ObjectNode copy = d.deepCopy();
        if (copy.has("content")) {
          copy.set("content", ContentRewrite.toPlaceholder(copy.get("content")));
        }
        viewDocs.add(new Bundle.Document(v, copy));
      });
    }
    List<Bundle.Document> menuDocs = new ArrayList<>();
    TreeSet<String> roles = new TreeSet<>();
    for (String m : menus) {
      source.menuDocument(m).ifPresent(d -> {
        menuDocs.add(new Bundle.Document(m, d));
        collectRoles(d.get("allowedRoles"), roles);
        collectItemRoles(d.get("items"), roles, 0);
      });
    }
    List<Bundle.Document> themeDocs = new ArrayList<>();
    for (String t : themes) {
      source.themeDocument(t).ifPresent(d -> themeDocs.add(new Bundle.Document(t, d)));
    }
    List<Bundle.Document> stateDocs = new ArrayList<>();
    for (String s : states) {
      source.stateDocument(s).ifPresent(d -> stateDocs.add(new Bundle.Document(s, d)));
    }
    List<Bundle.Widget> widgetFiles = new ArrayList<>();
    TreeMap<String, WidgetData> builtins = new TreeMap<>();
    TreeSet<String> allWidgets = new TreeSet<>(widgets);
    allWidgets.addAll(referencedWidgets);
    for (String w : allWidgets) {
      Optional<WidgetData> data = source.widgetData(w);
      if (data.isEmpty()) {
        problems.add(new Problem(DependencyScanner.WIDGET, w, "does not exist in this realm; not packed"));
        continue;
      }
      WidgetData d = data.get();
      if (d.builtin()) {
        // Never packed; the libraries it is published against are ordinary dependencies of the closure (docs/packaging.md).
        builtins.put(w, d);
        continue;
      }
      if (!widgets.contains(w)) {
        continue;
      }
      if (d.manifest() == null || d.version() <= 0) {
        problems.add(new Problem(DependencyScanner.WIDGET, w, "was never published; not packed"));
        continue;
      }
      widgetFiles.add(new Bundle.Widget(w, d.version(), d.manifest(), d.code(), d.css()));
    }
    List<Bundle.Library> libraryFiles = new ArrayList<>();
    for (String l : libraries) {
      source.libraryFile(l).ifPresentOrElse(
          libraryFiles::add,
          () -> problems.add(new Problem(DependencyScanner.LIBRARY, l, "does not exist in this realm; not packed")));
    }
    TreeMap<String, ObjectNode> localization = new TreeMap<>();
    for (Map.Entry<String, SortedMap<String, String>> e : source.localization().entrySet()) {
      ObjectNode texts = Json.newObject();
      e.getValue().forEach((k, v) -> {
        if (ALL.equals(req.localization()) || keys.contains(k)) {
          texts.put(k, v);
        }
      });
      if (!texts.isEmpty()) {
        localization.put(e.getKey(), texts);
      }
    }

    ObjectNode requires = Json.newObject();
    ArrayNode b = requires.putArray("builtins");
    builtins.forEach((n, d) -> {
      ObjectNode o = b.addObject().put("name", n).put("version", d.version());
      ArrayNode libs = o.putArray("libraries");
      d.dependencies().stream().sorted().forEach(libs::add);
    });
    ArrayNode a = requires.putArray("assets");
    assets.forEach((id, users) -> {
      ObjectNode o = a.addObject().put("id", id);
      ArrayNode u = o.putArray("usedBy");
      users.forEach(u::add);
    });
    ArrayNode rl = requires.putArray("roles");
    roles.forEach(rl::add);

    Bundle bundle =
        new Bundle(
            createdAt, generator, req.roots(), libraryFiles, widgetFiles, viewDocs, menuDocs, themeDocs, stateDocs,
            localization, requires);
    long total = BundleWriter.size(bundle);
    if (total > Limits.BUNDLE_BYTES) {
      throw ApiException.tooLarge(
          "Bundle is too large",
          List.of(new ApiException.Detail("roots", "more than " + Limits.BUNDLE_BYTES + " bytes uncompressed")));
    }
    return new Plan(bundle, answer(bundle, builtins, problems, total));
  }

  private static ObjectNode answer(
      Bundle bundle, Map<String, WidgetData> builtins, List<Problem> problems, long total) {
    record Row(String kind, String name, long size, boolean builtin) {}
    List<Row> rows = new ArrayList<>();
    for (Bundle.Widget w : bundle.widgets()) {
      rows.add(new Row(DependencyScanner.WIDGET, w.name(),
          Json.writeBytes(w.manifest()).length + utf8(w.code()) + utf8(w.css()), false));
    }
    builtins.keySet().forEach(n -> rows.add(new Row(DependencyScanner.WIDGET, n, 0, true)));
    bundle.libraries().forEach(l -> rows.add(new Row(DependencyScanner.LIBRARY, l.key(), l.content().length, false)));
    bundle.views().forEach(d -> rows.add(new Row(DependencyScanner.VIEW, d.name(), Json.writeBytes(d.body()).length, false)));
    bundle.menus().forEach(d -> rows.add(new Row(DependencyScanner.MENU, d.name(), Json.writeBytes(d.body()).length, false)));
    bundle.themes().forEach(d -> rows.add(new Row(DependencyScanner.THEME, d.name(), Json.writeBytes(d.body()).length, false)));
    bundle.states().forEach(d -> rows.add(new Row(DependencyScanner.STATE, d.name(), Json.writeBytes(d.body()).length, false)));
    bundle.localization().forEach((l, t) -> rows.add(new Row(Bundle.LOCALIZATION, l, Json.writeBytes(t).length, false)));
    rows.sort(Comparator.comparingInt((Row r) -> kindIndex(r.kind())).thenComparing(Row::name));
    ObjectNode out = Json.newObject();
    ArrayNode items = out.putArray("items");
    for (Row r : rows) {
      ObjectNode o = items.addObject().put("kind", r.kind()).put("name", r.name()).put("sizeBytes", r.size());
      if (r.builtin()) {
        o.put("builtin", true);
      }
    }
    out.set("requires", bundle.requires().deepCopy());
    ArrayNode p = out.putArray("problems");
    problems.stream()
        .sorted(Comparator.comparingInt((Problem x) -> kindIndex(x.kind())).thenComparing(Problem::ref))
        .forEach(x -> p.addObject().put("kind", x.kind()).put("ref", x.ref()).put("message", x.message()));
    out.put("totalBytes", total);
    return out;
  }

  /** Order of the plan rows: the kinds of the dependency list, localization after state. */
  static int kindIndex(String kind) {
    return Bundle.LOCALIZATION.equals(kind)
        ? DependencyScanner.kindIndex(DependencyScanner.KEY)
        : DependencyScanner.kindIndex(kind);
  }

  private static long utf8(String s) {
    return s == null ? 0 : s.getBytes(StandardCharsets.UTF_8).length;
  }

  private static void add(
      String kind, String name, Set<String> views, Set<String> menus, Set<String> widgets, Set<String> themes,
      Set<String> states) {
    switch (kind) {
      case DependencyScanner.VIEW -> views.add(name);
      case DependencyScanner.MENU -> menus.add(name);
      case DependencyScanner.WIDGET -> widgets.add(name);
      case DependencyScanner.THEME -> themes.add(name);
      case DependencyScanner.STATE -> states.add(name);
      default -> {
        // Libraries are collected by the caller; keys and assets are not objects of a bundle.
      }
    }
  }

  private static void collectRoles(JsonNode roles, Set<String> out) {
    if (roles != null && roles.isArray()) {
      roles.forEach(r -> {
        if (r.isTextual()) {
          out.add(r.textValue());
        }
      });
    }
  }

  private static void collectItemRoles(JsonNode items, Set<String> out, int depth) {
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
