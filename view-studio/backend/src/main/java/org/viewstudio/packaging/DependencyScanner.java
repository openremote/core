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
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.api.Problems;
import org.viewstudio.validation.ContentValidator;
import org.viewstudio.validation.ImportScanner;
import org.viewstudio.validation.LocalizationValidator;
import org.viewstudio.validation.ManifestValidator;
import org.viewstudio.validation.MenuValidator;
import org.viewstudio.validation.Names;

/**
 * The outgoing references of View Studio objects (docs/packaging.md, "References"). Pure: JSON in, references out; the
 * database is never touched. The closure ({@link #closure}) asks a {@link Catalog} supplied by the caller for the
 * objects it reaches.
 *
 * <p>What is found where:
 *
 * <ul>
 *   <li>View: every node's {@code Properties.Type} (widget); {@code layoutViewId} (view, role {@value #ROLE_LAYOUT});
 *       {@code themeId} (theme); {@code Config.view} of {@code NAVIGATE} sources (view, role
 *       {@value #ROLE_NAVIGATION}); widget properties whose manifest {@code editor} is {@code menu}, {@code state} or
 *       {@code theme} (see {@link #EDITOR_KINDS}); the {@code state} member of the column definitions of a property
 *       with {@code editor} {@code columns}; every string (at any depth) of a property whose manifest definition has
 *       the hint {@code references} (see {@link #REFERENCE_KINDS}); for a built-in whose stored manifest
 *       predates that hint, the properties in {@link #BUILTIN_PROPERTIES}; every {@code [[key]]} token in {@code displayName}, in every string of a widget
 *       property value (nested values included) and in every string of a data source {@code Config}; asset ids in
 *       {@code Config.assetId}, {@code Config.parentId}, {@code Parameters.assetId} and {@code Parameters.parentId}
 *       (strings that match {@link #ASSET_ID}; the view's own parameter defaults are not scanned).
 *   <li>Widget: its {@code dependencies} ({@code package@version}); and, except for built-in widgets (their texts are
 *       the {@code system} layer), the localization keys its code asks for with a literal ({@code ctx.t('key')},
 *       {@link ImportScanner#translationKeys}, path {@value #CODE_PATH}) and the entries of its manifest's
 *       {@code localizationKeys} (path {@code manifest.localizationKeys[i]}): an exact key as it is, a prefix form
 *       {@code <key>.*} as every key the caller knows that starts with {@code <key>.} (a prefix that matches no known
 *       key contributes nothing).
 *   <li>Menu: {@code VIEW} items (view, role {@value #ROLE_NAVIGATION}), {@code MENU} items with a
 *       {@code destination} (menu), tokens in the menu's and every item's {@code label}.
 *   <li>State definition: tokens in the display name and in every rule label. Theme: nothing.
 * </ul>
 *
 * <p>A property's kind is decided by the manifest the caller hands in for the node's widget type (the published one,
 * or the draft one of a widget that was never published). A node whose widget is unknown contributes only its
 * {@code Type} reference and its tokens. Unknown members anywhere (for example a new {@code Config} member) are
 * ignored. Every reference carries the document paths where it was found, at most {@link Limits#REFERENCE_PATHS}.
 */
public final class DependencyScanner {

  public static final String VIEW = "view";
  public static final String WIDGET = "widget";
  public static final String LIBRARY = "library";
  public static final String MENU = "menu";
  public static final String THEME = "theme";
  public static final String STATE = "state";
  public static final String KEY = "localizationKey";
  public static final String ASSET = "asset";

  /** Every kind, in the order of the answers (docs/packaging.md, "Dependencies (outgoing)"). */
  public static final List<String> KINDS = List.of(WIDGET, LIBRARY, VIEW, MENU, THEME, STATE, KEY, ASSET);

  /** Roles: why an object references another. */
  public static final String ROLE_WIDGET = "widget";
  public static final String ROLE_LAYOUT = "layout";
  public static final String ROLE_NAVIGATION = "navigation";
  public static final String ROLE_THEME = "theme";
  public static final String ROLE_MENU = "menu";
  public static final String ROLE_STATE = "state";
  public static final String ROLE_TEXT = "text";
  public static final String ROLE_ASSET = "asset";
  public static final String ROLE_DEPENDENCY = "dependency";

  /** A {@code [[key]]} token, the runtime's pattern ({@code resolveTokens} of the widget host). */
  public static final Pattern TOKEN = Pattern.compile("\\[\\[([^\\[\\]]{1,200})\\]\\]");

  /** An OpenRemote asset id ({@code Constants.ASSET_ID_REGEXP} of the platform). */
  public static final Pattern ASSET_ID = Pattern.compile("^[0-9A-Za-z]{22}$");

  /** Manifest {@code editor} values that mark a reference by name, and the kind they name (ManifestValidator). */
  public static final Map<String, String> EDITOR_KINDS = Map.of("menu", MENU, "state", STATE, "theme", THEME);

  /** The editor of a JSON property holding column definitions; their {@code state} member names a state. */
  public static final String COLUMNS_EDITOR = "columns";

  /**
   * The {@code references} hint of a property definition ({@link ManifestValidator#REFERENCE_KINDS}): the kind
   * and the role of the references it declares.
   */
  public static final Map<String, BuiltinProperty> REFERENCE_KINDS =
      Map.of(
          "view", new BuiltinProperty(VIEW, ROLE_NAVIGATION, true),
          "menu", new BuiltinProperty(MENU, ROLE_MENU, true),
          "theme", new BuiltinProperty(THEME, ROLE_THEME, true),
          "state", new BuiltinProperty(STATE, ROLE_STATE, true));

  /** The path of the references found in a widget's code. */
  public static final String CODE_PATH = "code";

  /**
   * Properties of built-in widgets that name objects. The shipped manifests declare them with the {@code references}
   * hint; this list is the fallback for a built-in whose stored manifest predates the hint (a realm whose built-ins
   * were not synced since), applied only when the node's widget is a built-in and the declared property has no hint.
   * The result is the same either way.
   */
  public static final Map<String, Map<String, BuiltinProperty>> BUILTIN_PROPERTIES =
      Map.of(
          "view-slot", Map.of("DefaultView", new BuiltinProperty(VIEW, ROLE_NAVIGATION, false)),
          "theme-select", Map.of("Themes", new BuiltinProperty(THEME, ROLE_THEME, true)));

  /** Members of a data source whose string values may be asset ids (docs/views.md, data source table). */
  static final List<String> ASSET_MEMBERS = List.of("assetId", "parentId");

  static final Set<String> RESERVED_PROPERTIES = Set.of("Id", "Type", "Area");

  /** Bounds for stored documents (valid documents are far below them). */
  static final int MAX_DEPTH = 64;

  static final int MAX_NODES = 10_000;

  /** A built-in property that names objects: the kind, the role and whether the value is an array of names. */
  public record BuiltinProperty(String kind, String role, boolean array) {}

  /** One outgoing reference: target kind and name, the role, the paths (at most {@link Limits#REFERENCE_PATHS}). */
  public record Ref(String kind, String ref, String role, List<String> paths) {
    public Ref {
      Objects.requireNonNull(kind, "kind");
      Objects.requireNonNull(ref, "ref");
      Objects.requireNonNull(role, "role");
      paths = List.copyOf(paths);
    }
  }

  /** What the scanner needs of a widget type: the manifest that decides property kinds and the built-in flag. */
  public record WidgetDef(JsonNode manifest, boolean builtin) {}

  /** A view as the scanner reads it: names instead of the ids of layout and theme. */
  public record ViewInput(String displayName, String layout, String theme, JsonNode content) {}

  private DependencyScanner() {}

  // ---------------------------------------------------------------------------------------------------------------
  // Outgoing references of one object

  /**
   * The references of a view.
   *
   * @param widgets widget type name to its definition; null (or a null result) for an unknown widget
   */
  public static List<Ref> view(ViewInput v, Function<String, WidgetDef> widgets) {
    Collector out = new Collector();
    out.tokens(v.displayName(), "displayName");
    if (v.layout() != null && !v.layout().isEmpty()) {
      out.add(VIEW, v.layout(), ROLE_LAYOUT, "layoutViewId");
    }
    if (v.theme() != null && !v.theme().isEmpty()) {
      out.add(THEME, v.theme(), ROLE_THEME, "themeId");
    }
    JsonNode content = v.content();
    if (content != null && content.isObject()) {
      String ui = Problems.child(ContentValidator.ROOT, "UI");
      new Walk(out, widgets == null ? n -> null : widgets).node(content.get("UI"), ui, 1);
      data(content.get("Data"), out);
    }
    return out.refs();
  }

  /** The references of a widget: its {@code dependencies}. */
  public static List<Ref> widget(Collection<String> dependencies) {
    return widget(dependencies, null, null, true, prefix -> List.of());
  }

  /**
   * The references of a widget: its {@code dependencies} and, unless it is a built-in, the localization keys of its
   * code ({@link #codeKeys}) and of its manifest's {@code localizationKeys} ({@link #manifestKeys}).
   *
   * @param code the effective code (published, or the draft before the first publish); null: none
   * @param manifest the effective manifest; null: none
   * @param keysWithPrefix the keys the caller knows (realm and {@code system}) that start with the given prefix
   *     (which ends with a dot)
   */
  public static List<Ref> widget(
      Collection<String> dependencies, String code, JsonNode manifest, boolean builtin,
      Function<String, Collection<String>> keysWithPrefix) {
    Collector out = new Collector();
    int i = 0;
    for (String d : dependencies) {
      if (d != null && !d.isEmpty()) {
        out.add(LIBRARY, d, ROLE_DEPENDENCY, Problems.index("dependencies", i));
      }
      i++;
    }
    if (builtin) {
      return out.refs();
    }
    for (String k : codeKeys(code)) {
      out.add(KEY, k, ROLE_TEXT, CODE_PATH);
    }
    List<String> entries = manifestKeys(manifest);
    for (int j = 0; j < entries.size(); j++) {
      String e = entries.get(j);
      String path = Problems.index(Problems.child(ManifestValidator.ROOT, "localizationKeys"), j);
      if (e.endsWith(ManifestValidator.KEY_PREFIX_SUFFIX)) {
        String prefix = e.substring(0, e.length() - 1);
        Collection<String> known = keysWithPrefix == null ? null : keysWithPrefix.apply(prefix);
        if (known != null) {
          known.stream().filter(k -> k.startsWith(prefix) && LocalizationValidator.isKey(k)).sorted()
              .forEach(k -> out.add(KEY, k, ROLE_TEXT, path));
        }
      } else {
        out.add(KEY, e, ROLE_TEXT, path);
      }
    }
    return out.refs();
  }

  /** The localization keys a widget's code asks for with a literal ({@link ImportScanner#translationKeys}). */
  public static List<String> codeKeys(String code) {
    return code == null || code.isEmpty() ? List.of() : ImportScanner.translationKeys(code);
  }

  /**
   * The valid entries of a manifest's {@code localizationKeys} in order (exact keys and prefix forms
   * {@code <key>.*}); an entry that is not valid is skipped (the manifest validator refuses it on save).
   */
  public static List<String> manifestKeys(JsonNode manifest) {
    JsonNode list = manifest == null ? null : manifest.get("localizationKeys");
    if (list == null || !list.isArray()) {
      return List.of();
    }
    List<String> out = new ArrayList<>();
    for (JsonNode v : list) {
      if (v != null && v.isTextual() && ManifestValidator.isLocalizationKeyEntry(v.textValue())) {
        out.add(v.textValue());
      }
    }
    return out;
  }

  /**
   * True when a key is matched by an entry of {@code localizationKeys}: equal to an exact entry, or starting with the
   * {@code <key>.} of a prefix entry.
   */
  public static boolean keyEntryMatches(String entry, String key) {
    if (entry.endsWith(ManifestValidator.KEY_PREFIX_SUFFIX)) {
      return key.startsWith(entry.substring(0, entry.length() - 1));
    }
    return entry.equals(key);
  }

  /** The references of a menu: views and menus its items name, tokens in the labels. */
  public static List<Ref> menu(String label, JsonNode items) {
    Collector out = new Collector();
    out.tokens(label, "label");
    menuItems(items, MenuValidator.ITEMS, out, 1);
    return out.refs();
  }

  /** The references of a state definition: tokens in its display name and its rule labels. */
  public static List<Ref> state(String displayName, JsonNode rules) {
    Collector out = new Collector();
    out.tokens(displayName, "displayName");
    if (rules != null && rules.isArray()) {
      for (int i = 0; i < rules.size(); i++) {
        JsonNode label = rules.get(i).get("label");
        if (label != null && label.isTextual()) {
          out.tokens(label.textValue(), Problems.child(Problems.index("rules", i), "label"));
        }
      }
    }
    return out.refs();
  }

  /**
   * The localization keys of the {@code [[key]]} tokens of a text, in order of appearance, without duplicates.
   * The token pattern is the runtime's; only tokens whose content is a valid key
   * ({@link LocalizationValidator#isKey}) are keys (anything else cannot exist in a locale row).
   */
  public static Set<String> tokens(String text) {
    Set<String> out = new LinkedHashSet<>();
    if (text == null || text.length() < 5) {
      return out;
    }
    Matcher m = TOKEN.matcher(text);
    while (m.find()) {
      if (LocalizationValidator.isKey(m.group(1))) {
        out.add(m.group(1));
      }
    }
    return out;
  }

  /** True for a string that is an OpenRemote asset id. */
  public static boolean isAssetId(String s) {
    return s != null && ASSET_ID.matcher(s).matches();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Transitive closure

  /** The start of a closure. */
  public record Root(String kind, String name) {}

  /** One incoming edge of a closure item: the object that references it and where. */
  public record Via(String kind, String name, List<String> paths) {}

  /**
   * One object reached by a closure.
   *
   * @param role the role of the first reference that reached it ({@value #ROLE_LAYOUT} wins over others)
   * @param missing true when the catalog does not know the object; always false for assets (not looked up)
   * @param attributes what the catalog says about the object (display name, status, ...), never null
   */
  public record Item(
      String kind, String ref, String role, boolean missing, ObjectNode attributes, List<Via> via) {}

  /** What a catalog knows about an existing object: its outgoing references and its attributes. */
  public record Found(List<Ref> refs, ObjectNode attributes) {
    public Found {
      refs = refs == null ? List.of() : List.copyOf(refs);
      attributes = attributes == null ? Json.newObject() : attributes;
    }
  }

  /** The objects of one realm, as the caller may see them. */
  @FunctionalInterface
  public interface Catalog {
    /** The object, or empty if it does not exist (or the caller may not see it). Never asked for assets. */
    Optional<Found> find(String kind, String name);
  }

  /** Kinds whose references a deep closure follows. */
  static final Set<String> EXPANDED = Set.of(VIEW, WIDGET, MENU, STATE);

  /**
   * The direct ({@code deep == false}) or transitive references of the roots. The roots themselves are not items;
   * a reference back to a root adds nothing. Objects are visited once (cycle guard). Items are ordered by kind
   * ({@link #KINDS}), then by name.
   *
   * @throws ApiException 400 {@code VALIDATION_FAILED} when more than {@code ceiling} objects are reached
   */
  public static List<Item> closure(List<Root> roots, Catalog catalog, boolean deep, int ceiling) {
    Map<String, ItemBuilder> items = new LinkedHashMap<>();
    Set<String> rootKeys = new LinkedHashSet<>();
    roots.forEach(r -> rootKeys.add(key(r.kind(), r.name())));
    Deque<Root> queue = new ArrayDeque<>(roots);
    Set<String> expanded = new LinkedHashSet<>();
    while (!queue.isEmpty()) {
      Root from = queue.removeFirst();
      if (!expanded.add(key(from.kind(), from.name()))) {
        continue;
      }
      Optional<Found> found =
          rootKeys.contains(key(from.kind(), from.name()))
              ? catalog.find(from.kind(), from.name())
              : Optional.ofNullable(items.get(key(from.kind(), from.name()))).map(b -> b.found);
      if (found.isEmpty()) {
        continue;
      }
      for (Ref r : found.get().refs()) {
        String k = key(r.kind(), r.ref());
        if (rootKeys.contains(k) || k.equals(key(from.kind(), from.name()))) {
          continue;
        }
        ItemBuilder b = items.get(k);
        if (b == null) {
          if (items.size() >= ceiling) {
            throw ApiException.validation(
                "Too many dependencies",
                "ref",
                "the dependencies reach more than " + ceiling + " objects");
          }
          Found f = ASSET.equals(r.kind()) ? new Found(List.of(), null) : catalog.find(r.kind(), r.ref()).orElse(null);
          b = new ItemBuilder(r.kind(), r.ref(), r.role(), f);
          items.put(k, b);
          if (deep && f != null && EXPANDED.contains(r.kind())) {
            queue.addLast(new Root(r.kind(), r.ref()));
          }
        } else if (ROLE_LAYOUT.equals(r.role())) {
          b.role = ROLE_LAYOUT;
        }
        b.via.add(new Via(from.kind(), from.name(), r.paths()));
      }
    }
    List<Item> out = new ArrayList<>();
    for (ItemBuilder b : items.values()) {
      out.add(
          new Item(
              b.kind,
              b.ref,
              b.role,
              b.found == null,
              b.found == null ? Json.newObject() : b.found.attributes(),
              List.copyOf(b.via)));
    }
    out.sort(ORDER);
    return out;
  }

  /** Order of the answers: by kind ({@link #KINDS}), then by name. */
  public static final Comparator<Item> ORDER =
      Comparator.comparingInt((Item i) -> kindIndex(i.kind())).thenComparing(Item::ref);

  /** The position of a kind in {@link #KINDS} (unknown kinds last). */
  public static int kindIndex(String kind) {
    int i = KINDS.indexOf(kind);
    return i < 0 ? KINDS.size() : i;
  }

  private static String key(String kind, String name) {
    return kind + "\u0000" + name;
  }

  private static final class ItemBuilder {
    final String kind;
    final String ref;
    final Found found;
    final List<Via> via = new ArrayList<>();
    String role;

    ItemBuilder(String kind, String ref, String role, Found found) {
      this.kind = kind;
      this.ref = ref;
      this.role = role;
      this.found = found;
    }
  }

  // ---------------------------------------------------------------------------------------------------------------

  private static void data(JsonNode data, Collector out) {
    if (data == null || !data.isObject()) {
      return;
    }
    String dp = Problems.child(ContentValidator.ROOT, "Data");
    for (Map.Entry<String, JsonNode> e : data.properties()) {
      JsonNode ds = e.getValue();
      if (ds == null || !ds.isObject()) {
        continue;
      }
      String kp = Problems.child(dp, e.getKey());
      JsonNode config = ds.get("Config");
      String cp = Problems.child(kp, "Config");
      if (config != null && config.isObject()) {
        out.tokensDeep(config, cp, 0);
        JsonNode type = ds.get("SourceType");
        JsonNode view = config.get("view");
        if (type != null && ContentValidator.NAVIGATE.equals(type.asText(null))
            && view != null && view.isTextual() && Names.isViewName(view.textValue())) {
          out.add(VIEW, view.textValue(), ROLE_NAVIGATION, Problems.child(cp, "view"));
        }
        assets(config, cp, out);
      }
      JsonNode parameters = ds.get("Parameters");
      if (parameters != null && parameters.isObject()) {
        assets(parameters, Problems.child(kp, "Parameters"), out);
      }
    }
  }

  private static void assets(JsonNode o, String path, Collector out) {
    for (String member : ASSET_MEMBERS) {
      JsonNode v = o.get(member);
      if (v != null && v.isTextual() && isAssetId(v.textValue())) {
        out.add(ASSET, v.textValue(), ROLE_ASSET, Problems.child(path, member));
      }
    }
  }

  private static void menuItems(JsonNode items, String path, Collector out, int depth) {
    if (items == null || !items.isArray() || depth > MAX_DEPTH) {
      return;
    }
    for (int i = 0; i < items.size(); i++) {
      JsonNode item = items.get(i);
      if (item == null || !item.isObject()) {
        continue;
      }
      String ip = Problems.index(path, i);
      JsonNode label = item.get("label");
      if (label != null && label.isTextual()) {
        out.tokens(label.textValue(), Problems.child(ip, "label"));
      }
      JsonNode type = item.get("linkType");
      JsonNode dest = item.get("destination");
      if (type != null && dest != null && dest.isTextual() && Names.isWidgetName(dest.textValue())) {
        if (MenuValidator.VIEW.equals(type.asText(null))) {
          out.add(VIEW, dest.textValue(), ROLE_NAVIGATION, Problems.child(ip, "destination"));
        } else if (MenuValidator.MENU.equals(type.asText(null))) {
          out.add(MENU, dest.textValue(), ROLE_MENU, Problems.child(ip, "destination"));
        }
      }
      menuItems(item.get(MenuValidator.ITEMS), Problems.child(ip, MenuValidator.ITEMS), out, depth + 1);
    }
  }

  /** The walk over the widget tree of one view. */
  private static final class Walk {
    final Collector out;
    final Function<String, WidgetDef> widgets;
    int nodes;

    Walk(Collector out, Function<String, WidgetDef> widgets) {
      this.out = out;
      this.widgets = widgets;
    }

    void node(JsonNode node, String path, int depth) {
      if (node == null || !node.isObject() || depth > MAX_DEPTH || ++nodes > MAX_NODES) {
        return;
      }
      JsonNode props = node.get("Properties");
      String pp = Problems.child(path, "Properties");
      if (props != null && props.isObject()) {
        JsonNode type = props.get("Type");
        String widget = type != null && type.isTextual() && Names.isWidgetName(type.textValue()) ? type.textValue() : null;
        if (widget != null) {
          out.add(WIDGET, widget, ROLE_WIDGET, Problems.child(pp, "Type"));
        }
        WidgetDef def = widget == null ? null : widgets.apply(widget);
        JsonNode declared = def == null || def.manifest() == null ? null : def.manifest().get("properties");
        Map<String, BuiltinProperty> builtin =
            def != null && def.builtin() && widget != null ? BUILTIN_PROPERTIES.getOrDefault(widget, Map.of()) : Map.of();
        for (Map.Entry<String, JsonNode> e : props.properties()) {
          String name = e.getKey();
          if (RESERVED_PROPERTIES.contains(name)) {
            continue;
          }
          String vp = Problems.child(pp, name);
          JsonNode value = e.getValue();
          out.tokensDeep(value, vp, 0);
          JsonNode decl = declared != null && declared.isObject() ? declared.get(name) : null;
          JsonNode editor = decl != null && decl.isObject() ? decl.get("editor") : null;
          String ed = editor != null && editor.isTextual() ? editor.textValue() : null;
          JsonNode hint = decl != null && decl.isObject() ? decl.get("references") : null;
          BuiltinProperty declaredRefs = hint != null && hint.isTextual() ? REFERENCE_KINDS.get(hint.textValue()) : null;
          if (ed != null && EDITOR_KINDS.containsKey(ed)) {
            if (value != null && value.isTextual() && Names.isWidgetName(value.textValue())) {
              out.add(EDITOR_KINDS.get(ed), value.textValue(), EDITOR_KINDS.get(ed), vp);
            }
          } else if (COLUMNS_EDITOR.equals(ed)) {
            columns(value, vp);
          }
          if (declaredRefs != null) {
            referencedNames(declaredRefs, value, vp, 0);
          } else {
            BuiltinProperty bp = builtin.get(name);
            if (bp != null) {
              builtinProperty(bp, value, vp);
            }
          }
        }
      }
      JsonNode children = node.get("Widgets");
      if (children != null && children.isArray()) {
        String cp = Problems.child(path, "Widgets");
        for (int i = 0; i < children.size(); i++) {
          node(children.get(i), Problems.index(cp, i), depth + 1);
        }
      }
    }

    private void columns(JsonNode value, String vp) {
      if (value == null || !value.isArray()) {
        return;
      }
      for (int i = 0; i < value.size(); i++) {
        JsonNode col = value.get(i);
        JsonNode state = col != null && col.isObject() ? col.get("state") : null;
        if (state != null && state.isTextual() && Names.isWidgetName(state.textValue())) {
          out.add(STATE, state.textValue(), ROLE_STATE, Problems.child(Problems.index(vp, i), "state"));
        }
      }
    }

    /**
     * The {@code references} hint: every string of the value that is a valid name, at any depth (array elements and
     * object member values; member names are not references). A JSON property whose value is JSON text (a string)
     * is not parsed: the text is one string, a reference only when it is a name itself.
     */
    private void referencedNames(BuiltinProperty kind, JsonNode value, String vp, int depth) {
      if (value == null || depth > MAX_DEPTH) {
        return;
      }
      if (value.isTextual()) {
        if (Names.isWidgetName(value.textValue())) {
          out.add(kind.kind(), value.textValue(), kind.role(), vp);
        }
      } else if (value.isArray()) {
        for (int i = 0; i < value.size(); i++) {
          referencedNames(kind, value.get(i), Problems.index(vp, i), depth + 1);
        }
      } else if (value.isObject()) {
        for (Map.Entry<String, JsonNode> e : value.properties()) {
          referencedNames(kind, e.getValue(), Problems.child(vp, e.getKey()), depth + 1);
        }
      }
    }

    private void builtinProperty(BuiltinProperty bp, JsonNode value, String vp) {
      if (value == null) {
        return;
      }
      if (!bp.array()) {
        if (value.isTextual() && Names.isWidgetName(value.textValue())) {
          out.add(bp.kind(), value.textValue(), bp.role(), vp);
        }
        return;
      }
      if (value.isArray()) {
        for (int i = 0; i < value.size(); i++) {
          JsonNode v = value.get(i);
          if (v != null && v.isTextual() && Names.isWidgetName(v.textValue())) {
            out.add(bp.kind(), v.textValue(), bp.role(), Problems.index(vp, i));
          }
        }
      }
    }
  }

  /** Collects references by (kind, name) in order of discovery. */
  private static final class Collector {
    private final Map<String, Builder> refs = new LinkedHashMap<>();

    void add(String kind, String ref, String role, String path) {
      Builder b = refs.computeIfAbsent(key(kind, ref), k -> new Builder(kind, ref, role));
      if (ROLE_LAYOUT.equals(role)) {
        b.role = ROLE_LAYOUT;
      }
      if (b.paths.size() < Limits.REFERENCE_PATHS && !b.paths.contains(path)) {
        b.paths.add(path);
      }
    }

    void tokens(String text, String path) {
      for (String k : DependencyScanner.tokens(text)) {
        add(KEY, k, ROLE_TEXT, path);
      }
    }

    /** Tokens in every string of a JSON value (object members and array elements included). */
    void tokensDeep(JsonNode v, String path, int depth) {
      if (v == null || depth > MAX_DEPTH) {
        return;
      }
      if (v.isTextual()) {
        tokens(v.textValue(), path);
      } else if (v.isArray()) {
        for (int i = 0; i < v.size(); i++) {
          tokensDeep(v.get(i), Problems.index(path, i), depth + 1);
        }
      } else if (v.isObject()) {
        for (Map.Entry<String, JsonNode> e : v.properties()) {
          tokensDeep(e.getValue(), Problems.child(path, e.getKey()), depth + 1);
        }
      }
    }

    List<Ref> refs() {
      List<Ref> out = new ArrayList<>();
      refs.values().forEach(b -> out.add(new Ref(b.kind, b.ref, b.role, b.paths)));
      return out;
    }

    private static final class Builder {
      final String kind;
      final String ref;
      final List<String> paths = new ArrayList<>();
      String role;

      Builder(String kind, String ref, String role) {
        this.kind = kind;
        this.ref = ref;
        this.role = role;
      }
    }
  }
}
