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
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.Function;
import java.util.regex.Pattern;
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.api.Problems;

/**
 * Validation of a view document ({@code content}, column {@code content_json}, docs/views.md, "The document", the
 * documented shape {@code UI} / {@code Data} / {@code DataBindings} / {@code Events}). Everything that does not need
 * the database is checked by {@link #validate(JsonNode, String, Set)} (the checks of a save); the widget checks of a
 * publish, which need the realm's widgets, are made by {@link #checkWidgets(List, Function, Mode)} with a lookup
 * supplied by the caller.
 *
 * <p>Rules (the document rules of docs/views.md, "The document"; where it is silent, the reading taken is marked "strict"):
 *
 * <ul>
 *   <li>Top level: {@code schemaVersion} (required, integer {@value #SCHEMA_VERSION}), {@code UI} (required),
 *       {@code Data} (object), {@code DataBindings} and {@code Events} (arrays); the last three are optional. Other
 *       members are rejected.
 *   <li>Widget node: exactly {@code Properties} (object) and {@code Widgets} (array), both required, other members
 *       rejected (strict). In {@code Properties}, {@code Id} (matches {@link Names#NODE_ID}, unique in the
 *       document), {@code Type} (matches {@link Names#WIDGET_NAME}) and {@code Area} are required strings; the root
 *       has {@code Area} {@value #AREA_VIEW}, every other node {@value #AREA_UI}. All other members of
 *       {@code Properties} are widget property values and are not checked. Depth at most {@value #MAX_DEPTH} (root
 *       = 1), at most {@value #MAX_NODES} nodes including the root; traversal stops at the limits.
 *   <li>{@code Data}: keys match {@link Names#DATA_SOURCE_KEY}; each value has {@code Id} (required, matches
 *       {@link Names#NODE_ID} (strict), unique among the data sources), {@code SourceType} (required, one of
 *       {@link #DATA_SOURCE_TYPES}), {@code Config} (required object, strict), {@code AutoLoad} and
 *       {@code LiveWebSocket} (booleans, default false), {@code RefreshIntervalSec} (integer 0..86400) and
 *       {@code Parameters} (object); other members are rejected (strict). For {@code CUSTOM_REST},
 *       {@code Config.path} is required (see {@link #customRestPathProblem}) and {@code Config.method} is optional,
 *       one of {@link #CUSTOM_REST_METHODS}, default {@code GET}.
 *   <li>Areas: {@value #AREA_UI} (id = a widget {@code Properties.Id}, the root included), {@value #AREA_DATA} (id =
 *       a data source key), {@value #AREA_VIEW} (id = the root widget's {@code Properties.Id}, property = the name
 *       of a declared view parameter), {@value #AREA_SESSION} (id {@value #SESSION_ID}, property = field name),
 *       {@value #AREA_LOCATION} (id {@value #LOCATION_ID}, property one of {@link #LOCATION_FIELDS}, sub paths only
 *       under {@code params}; a binding source only).
 *   <li>{@value #NAVIGATE} (docs/navigation.md, "The `NAVIGATE` data source"): {@code Config} has only the members {@link #NAVIGATE_CONFIG_KEYS};
 *       {@code view} and {@code url} are strings, {@code replace}, {@code newTab} and {@code back} booleans,
 *       {@code target} is {@value #NAVIGATE_TARGET_SLOT}, {@code params} follows
 *       {@link MenuValidator#checkParams}. Which destination it names is a publish check
 *       ({@link #navigateProblems}), so a source just added (empty {@code Config}) can be saved.
 *   <li>{@code DataBindings}: exactly the nine documented members, all required (strict). {@code Id} matches
 *       {@link Names#NODE_ID} (strict) and is unique among bindings and events together. Source area one of
 *       {@link #SOURCE_AREAS}, target area one of {@link #TARGET_AREAS}; ids must exist; {@code SourceProperty} and
 *       {@code TargetProperty} match {@link #PROPERTY_PATH}; {@code SourceBaseType} and {@code TargetBaseType} are
 *       base types that the conversion matrix allows ({@link ValueTypes#convertible}); source and target (area, id,
 *       property) must differ.
 *   <li>{@code Events}: exactly the seven documented members, all required (strict). {@code Id} as for bindings.
 *       Trigger and handler areas are {@link #EVENT_AREAS}; ids must exist; {@code TriggerEvent} and
 *       {@code HandlerService} match {@link Names#EVENT_NAME}; the same trigger (area, id, event) and handler (area,
 *       id, service) pair must not appear twice.
 *   <li>Publish only ({@link #checkWidgets} with {@link Mode#PUBLISH}): every {@code Type} is a widget of the realm
 *       with {@code version > 0} that is not deprecated; only widgets whose published manifest has
 *       {@code isContainer: true} have children. Also at publish: rule 18 ({@link #requiredInputProblems}), rules
 *       19 and 20 ({@link #slotProblems}) and rule 21 ({@link #navigateProblems}) of the builder's validator.
 * </ul>
 */
public final class ContentValidator {

  public static final String ROOT = "content";
  public static final int SCHEMA_VERSION = 1;
  public static final int MAX_DEPTH = 20;
  public static final int MAX_NODES = 500;
  public static final int MAX_REFRESH_SECONDS = 86_400;
  public static final int MAX_PROPERTY_PATH = 255;

  public static final String AREA_UI = "UI";
  public static final String AREA_DATA = "Data";
  public static final String AREA_VIEW = "View";
  public static final String AREA_SESSION = "Session";
  public static final String AREA_LOCATION = "Location";

  /** The only id of the {@value #AREA_SESSION} area. */
  public static final String SESSION_ID = "Session";

  /** The only id of the {@value #AREA_LOCATION} area (docs/navigation.md, "The `NAVIGATE` data source"). */
  public static final String LOCATION_ID = "Location";

  /**
   * Fields of the {@value #AREA_LOCATION} area: {@code view} and {@code title} (STRING), {@code params} (JSON, so
   * {@code params.<name>} and deeper paths are allowed too).
   */
  public static final Set<String> LOCATION_FIELDS = Set.of("view", "params", "title");

  /** Data source type of a navigation (docs/navigation.md, "The `NAVIGATE` data source"): an action, no request. */
  public static final String NAVIGATE = "NAVIGATE";

  /** Members of a {@value #NAVIGATE} {@code Config} (strict). */
  public static final Set<String> NAVIGATE_CONFIG_KEYS =
      Set.of("view", "replace", "target", "params", "url", "newTab", "back");

  /** The only {@code Config.target} of a {@value #NAVIGATE} source. */
  public static final String NAVIGATE_TARGET_SLOT = "slot";

  /** Widget name of the built-in that shows a layout's pages (docs/navigation.md, "`view-slot`"). */
  public static final String VIEW_SLOT = "view-slot";

  /** Root widget of the document created for a view without content. */
  public static final String DEFAULT_ROOT_ID = "view-root";

  public static final String DEFAULT_ROOT_TYPE = "flex-container";

  public static final Set<String> DATA_SOURCE_TYPES =
      Set.of("ASSET_QUERY", "ASSET_ATTRIBUTES", "ASSET_DATAPOINTS", "ATTRIBUTE_WRITE", "CUSTOM_REST", NAVIGATE);
  public static final Set<String> SOURCE_AREAS = Set.of(AREA_DATA, AREA_UI, AREA_VIEW, AREA_SESSION, AREA_LOCATION);
  public static final Set<String> TARGET_AREAS = Set.of(AREA_DATA, AREA_UI, AREA_VIEW);
  public static final Set<String> EVENT_AREAS = Set.of(AREA_UI, AREA_DATA, AREA_VIEW);
  public static final Set<String> CUSTOM_REST_METHODS = Set.of("GET", "POST", "PUT", "DELETE");

  /**
   * Property path of a binding: dotted segments, each optionally followed by array indexes, for example
   * {@code rows}, {@code SelectedRow.id}, {@code Parameters.assetId} or {@code rows[0].name}.
   */
  public static final Pattern PROPERTY_PATH =
      Pattern.compile("^[A-Za-z0-9_-]+(\\[[0-9]{1,9}\\])*(\\.[A-Za-z0-9_-]+(\\[[0-9]{1,9}\\])*)*$");

  /** Method of a {@code CUSTOM_REST} data source when {@code Config.method} is absent. */
  public static final String CUSTOM_REST_DEFAULT_METHOD = "GET";

  static final Set<String> TOP_KEYS = Set.of("schemaVersion", "UI", "Data", "DataBindings", "Events");
  static final Set<String> NODE_KEYS = Set.of("Properties", "Widgets");
  static final Set<String> SOURCE_KEYS =
      Set.of("Id", "SourceType", "Config", "AutoLoad", "LiveWebSocket", "RefreshIntervalSec", "Parameters");
  static final List<String> BINDING_MEMBERS =
      List.of(
          "Id",
          "SourceArea",
          "SourceId",
          "SourceProperty",
          "SourceBaseType",
          "TargetArea",
          "TargetId",
          "TargetProperty",
          "TargetBaseType");
  static final List<String> EVENT_MEMBERS =
      List.of("Id", "TriggerArea", "TriggerId", "TriggerEvent", "HandlerArea", "HandlerId", "HandlerService");
  static final Set<String> BINDING_KEYS = Set.copyOf(BINDING_MEMBERS);
  static final Set<String> EVENT_KEYS = Set.copyOf(EVENT_MEMBERS);

  /** Whether {@link #checkWidgets} runs the save checks or the stricter publish checks. */
  public enum Mode {
    /** Unknown widgets are allowed (a save checks the structure only). */
    SAVE,
    /** Every widget must exist, be published ({@code version > 0}) and not be deprecated. */
    PUBLISH
  }

  /**
   * What the caller knows about a widget name in the realm. For {@link Mode#PUBLISH}, {@code isContainer} must come
   * from the published manifest.
   */
  public record WidgetInfo(boolean exists, boolean published, boolean deprecated, boolean isContainer) {
    public static final WidgetInfo MISSING = new WidgetInfo(false, false, false, false);
  }

  /**
   * One widget node of the tree; {@code path} is the node's path, for example {@code content.UI.Widgets[1]}, and
   * {@code widget} its {@code Properties.Type}.
   */
  public record WidgetUse(String path, String widget, boolean hasChildren) {}

  /**
   * Outcome of {@link #validate}: the problems (empty if valid), the sorted set of widget names used and the nodes
   * that use them (in tree order, parents before their children).
   */
  public record Result(List<ApiException.Detail> problems, Set<String> widgetNames, List<WidgetUse> widgetUses) {
    public boolean isValid() {
      return problems.isEmpty();
    }
  }

  private ContentValidator() {}

  /** Throws 413 {@code TOO_LARGE} if the compact UTF-8 serialisation exceeds {@link Limits#VIEW_CONTENT_BYTES}. */
  public static void checkSize(JsonNode content) {
    if (content != null && Json.serializedSize(content) > Limits.VIEW_CONTENT_BYTES) {
      throw ApiException.tooLarge(
          "Content is too large",
          List.of(new ApiException.Detail(ROOT, "more than " + Limits.VIEW_CONTENT_BYTES + " bytes")));
    }
  }

  /** Size check, then structural check; throws 413 or 400 with all details. Returns the result when valid. */
  public static Result check(JsonNode content, String realm, Set<String> parameterNames) {
    checkSize(content);
    Result r = validate(content, realm, parameterNames);
    if (!r.isValid()) {
      throw ApiException.validation("Content is invalid", r.problems());
    }
    return r;
  }

  /**
   * Structural validation.
   *
   * @param realm the realm of the view; {@code CUSTOM_REST} paths must start with {@code /api/<realm>/}
   * @param parameterNames names of the view's parameters (the properties of the {@value #AREA_VIEW} area)
   */
  public static Result validate(JsonNode content, String realm, Set<String> parameterNames) {
    Objects.requireNonNull(realm, "realm");
    Objects.requireNonNull(parameterNames, "parameterNames");
    Run run = new Run(realm, parameterNames);
    run.document(content);
    return new Result(run.p.details(), Set.copyOf(run.widgetNames), List.copyOf(run.uses));
  }

  /**
   * Checks the widgets used by a document against the realm's widgets.
   *
   * @param uses {@link Result#widgetUses()} of a valid document
   * @param lookup widget name to info; may return null for an unknown name
   */
  public static List<ApiException.Detail> checkWidgets(
      List<WidgetUse> uses, Function<String, WidgetInfo> lookup, Mode mode) {
    Problems p = new Problems(ROOT);
    for (WidgetUse use : uses) {
      WidgetInfo info = lookup.apply(use.widget());
      if (info == null) {
        info = WidgetInfo.MISSING;
      }
      String tp = Problems.child(Problems.child(use.path(), "Properties"), "Type");
      if (mode == Mode.PUBLISH) {
        if (!info.exists()) {
          p.add(tp, "unknown widget " + use.widget());
          continue;
        }
        if (!info.published()) {
          p.add(tp, "widget " + use.widget() + " is not published");
        }
        if (info.deprecated()) {
          p.add(tp, "widget " + use.widget() + " is deprecated");
        }
      }
      if (info.exists() && use.hasChildren() && !info.isContainer()) {
        p.add(
            Problems.child(use.path(), "Widgets"),
            "widget " + use.widget() + " is not a container and cannot have children");
      }
    }
    return p.details();
  }

  /**
   * Checks the {@code Config.path} of a {@code CUSTOM_REST} data source. Returns null when acceptable, otherwise
   * the problem. Accepted: starts with {@code /api/<realm>/} (case sensitive) followed by at least one character;
   * no {@code ..}, no {@code //} (so no {@code scheme://}), no backslash, no percent-encoded dot, slash or
   * backslash, no whitespace or control characters. Since the path must start with {@code /}, an absolute URL or
   * any other scheme cannot pass.
   */
  public static String customRestPathProblem(String path, String realm) {
    String prefix = "/api/" + realm + "/";
    if (!path.startsWith(prefix)) {
      return "must start with " + prefix;
    }
    if (path.length() == prefix.length()) {
      return "must name an endpoint after " + prefix;
    }
    if (path.contains("..")) {
      return "must not contain ..";
    }
    if (path.contains("//")) {
      return "must not contain //";
    }
    if (path.indexOf('\\') >= 0) {
      return "must not contain a backslash";
    }
    String lower = path.toLowerCase(Locale.ROOT);
    if (lower.contains("%2e") || lower.contains("%2f") || lower.contains("%5c")) {
      return "must not contain an encoded dot, slash or backslash";
    }
    for (int i = 0; i < path.length(); i++) {
      char c = path.charAt(i);
      if (c <= 0x20 || c == 0x7f) {
        return "must not contain whitespace or control characters";
      }
    }
    return null;
  }

  /** True for a non-empty binding property path that matches {@link #PROPERTY_PATH} within the length limit. */
  public static boolean isPropertyPath(String path) {
    return path != null && path.length() <= MAX_PROPERTY_PATH && PROPERTY_PATH.matcher(path).matches();
  }

  /** The {@code CUSTOM_REST} method of a data source configuration: {@code Config.method} or the default. */
  public static String customRestMethod(JsonNode config) {
    JsonNode m = config == null ? null : config.get("method");
    return m != null && m.isTextual() ? m.textValue() : CUSTOM_REST_DEFAULT_METHOD;
  }

  /**
   * Required inputs per data source type (rule 18 of docs/views.md, "Validator rules"): each also accepts a {@code Config}
   * member of the same name. {@code CUSTOM_REST} requires its path placeholders, without a {@code Config} fallback.
   */
  public static final Map<String, List<String>> REQUIRED_INPUTS =
      Map.of(
          "ASSET_ATTRIBUTES", List.of("assetId"),
          "ASSET_DATAPOINTS", List.of("assetId", "attributeName"),
          "ATTRIBUTE_WRITE", List.of("assetId", "attributeName"));

  /** A {@code {name}} placeholder in a {@code CUSTOM_REST} path (the runtime's pattern, docs/views.md, "Data sources"). */
  public static final Pattern PATH_PLACEHOLDER = Pattern.compile("\\{([A-Za-z][A-Za-z0-9_]{0,62})\\}");

  /**
   * Rule 18, a publish check: every required input of a data source (see {@link #REQUIRED_INPUTS}) has a value
   * from its {@code Config} member of the same name (not for {@code CUSTOM_REST}), from its {@code Parameters}
   * default, or from a binding whose target is {@code Parameters.<name>} of that source. A value counts when it is
   * present, not {@code null}, not a blank string and not an empty array. One problem per missing input, at
   * {@code content.Data.<key>.Parameters.<name>}. Meant for a document that passed {@link #validate}; tolerant of
   * anything else.
   */
  public static List<ApiException.Detail> requiredInputProblems(JsonNode content) {
    Problems p = new Problems(ROOT);
    JsonNode data = content == null ? null : content.get("Data");
    if (data == null || !data.isObject()) {
      return p.details();
    }
    Set<String> fed = new HashSet<>();
    JsonNode bindings = content.get("DataBindings");
    if (bindings != null && bindings.isArray()) {
      for (JsonNode b : bindings) {
        JsonNode area = b.get("TargetArea");
        JsonNode id = b.get("TargetId");
        JsonNode property = b.get("TargetProperty");
        if (area == null || id == null || property == null || !AREA_DATA.equals(area.asText(null))
            || !id.isTextual() || !property.isTextual() || !property.textValue().startsWith("Parameters.")) {
          continue;
        }
        String name = property.textValue().substring("Parameters.".length());
        int dot = name.indexOf('.');
        fed.add(id.textValue() + "\u0000" + (dot < 0 ? name : name.substring(0, dot)));
      }
    }
    for (Map.Entry<String, JsonNode> e : data.properties()) {
      JsonNode def = e.getValue();
      JsonNode type = def == null ? null : def.get("SourceType");
      if (type == null || !type.isTextual()) {
        continue;
      }
      JsonNode config = def.get("Config");
      JsonNode defaults = def.get("Parameters");
      boolean custom = "CUSTOM_REST".equals(type.textValue());
      List<String> required = new ArrayList<>(REQUIRED_INPUTS.getOrDefault(type.textValue(), List.of()));
      if (custom && config != null && config.get("path") != null && config.get("path").isTextual()) {
        var m = PATH_PLACEHOLDER.matcher(config.get("path").textValue());
        while (m.find()) {
          if (!required.contains(m.group(1))) {
            required.add(m.group(1));
          }
        }
      }
      String key = e.getKey();
      for (String name : required) {
        boolean ok =
            fed.contains(key + "\u0000" + name)
                || hasValue(defaults == null ? null : defaults.get(name))
                || (!custom && hasValue(config == null ? null : config.get(name)));
        if (!ok) {
          String where = custom ? "a Parameters default or a binding" : "a Config value, a Parameters default or a binding";
          p.add(
              Problems.child(Problems.child(Problems.child(Problems.child(ROOT, "Data"), key), "Parameters"), name),
              "required input " + name + " of data source " + key + " has no value: give it " + where);
        }
      }
    }
    return p.details();
  }

  private static boolean hasValue(JsonNode v) {
    if (v == null || v.isNull() || v.isMissingNode()) {
      return false;
    }
    if (v.isTextual()) {
      return !v.textValue().isBlank();
    }
    return !v.isArray() || !v.isEmpty();
  }

  /**
   * Rules 19 and 20 of the builder's validator (docs/navigation.md, "`view-slot`"), a publish check: a {@code LAYOUT} has exactly
   * one {@value #VIEW_SLOT} widget (one problem at {@code content.UI} otherwise); a {@code PAGE} or {@code DIALOG}
   * has none (one problem per slot, at its {@code Properties.Type}). Any other or unknown type: nothing.
   *
   * @param uses {@link Result#widgetUses()} of a valid document
   */
  public static List<ApiException.Detail> slotProblems(String viewType, List<WidgetUse> uses) {
    Problems p = new Problems(ROOT);
    List<WidgetUse> slots = uses.stream().filter(u -> VIEW_SLOT.equals(u.widget())).toList();
    if ("LAYOUT".equals(viewType)) {
      if (slots.size() != 1) {
        p.add(
            Problems.child(ROOT, "UI"),
            "a layout needs exactly one " + VIEW_SLOT + " widget (the place where its pages are shown); it has "
                + slots.size());
      }
    } else if ("PAGE".equals(viewType) || "DIALOG".equals(viewType)) {
      for (WidgetUse slot : slots) {
        p.add(
            Problems.child(Problems.child(slot.path(), "Properties"), "Type"),
            VIEW_SLOT + " is only allowed in a layout; this view is a " + viewType);
      }
    }
    return p.details();
  }

  /**
   * Rule 21 of the builder's validator (docs/navigation.md, "The `NAVIGATE` data source"), a publish check: every {@value #NAVIGATE} source names
   * exactly one destination: a {@code view} (a non-blank string, which must be a view name), a {@code url} (a
   * non-empty string, which must pass {@link MenuValidator#urlProblem}) or {@code back: true}. Whether the view
   * exists is not checked (the builder warns; the runtime reports a missing view). Meant for a document that passed
   * {@link #validate}; tolerant of anything else.
   */
  public static List<ApiException.Detail> navigateProblems(JsonNode content) {
    Problems p = new Problems(ROOT);
    JsonNode data = content == null ? null : content.get("Data");
    if (data == null || !data.isObject()) {
      return p.details();
    }
    for (Map.Entry<String, JsonNode> e : data.properties()) {
      JsonNode def = e.getValue();
      JsonNode type = def == null ? null : def.get("SourceType");
      JsonNode config = def == null ? null : def.get("Config");
      if (type == null || !NAVIGATE.equals(type.textValue()) || config == null || !config.isObject()) {
        continue;
      }
      String cp = Problems.child(Problems.child(Problems.child(ROOT, "Data"), e.getKey()), "Config");
      JsonNode view = config.get("view");
      JsonNode url = config.get("url");
      JsonNode back = config.get("back");
      boolean hasView = view != null && view.isTextual() && !view.textValue().isBlank();
      boolean hasUrl = url != null && url.isTextual() && !url.textValue().isEmpty();
      boolean hasBack = back != null && back.isBoolean() && back.booleanValue();
      int count = (hasView ? 1 : 0) + (hasUrl ? 1 : 0) + (hasBack ? 1 : 0);
      if (count == 0) {
        p.add(cp, "names no destination: set view, url or back: true");
      } else if (count > 1) {
        p.add(cp, "names more than one destination: keep only one of view, url and back: true");
      }
      if (hasUrl) {
        String problem = MenuValidator.urlProblem(url.textValue());
        if (problem != null) {
          p.add(Problems.child(cp, "url"), problem);
        }
      }
      if (hasView && !Names.isViewName(view.textValue())) {
        p.add(Problems.child(cp, "view"), "must be a view name (" + Names.VIEW_NAME.pattern() + ")");
      }
    }
    return p.details();
  }

  /**
   * The addition to rule 21 of docs/packaging.md, "Delete protection", a publish check: a {@value #NAVIGATE} source whose target view
   * exists and declares a required parameter without a default must supply it, in {@code Config.params} or through a
   * binding whose target is {@code Parameters.<name>} of that source. One problem per missing parameter, at
   * {@code content.Data.<key>.Config.params.<name>}. An unknown target view is not a problem here (the builder warns).
   * A parameter has no default when {@code default} is absent, {@code null}, a blank string or an empty array.
   *
   * @param viewParameters view name to its {@code parameters} object; null for a view that does not exist
   */
  public static List<ApiException.Detail> navigateParameterProblems(
      JsonNode content, Function<String, JsonNode> viewParameters) {
    Problems p = new Problems(ROOT);
    JsonNode data = content == null ? null : content.get("Data");
    if (data == null || !data.isObject()) {
      return p.details();
    }
    Set<String> fed = boundParameters(content);
    for (Map.Entry<String, JsonNode> e : data.properties()) {
      JsonNode def = e.getValue();
      JsonNode type = def == null ? null : def.get("SourceType");
      JsonNode config = def == null ? null : def.get("Config");
      if (type == null || !NAVIGATE.equals(type.textValue()) || config == null || !config.isObject()) {
        continue;
      }
      JsonNode view = config.get("view");
      if (view == null || !view.isTextual() || !Names.isViewName(view.textValue())) {
        continue;
      }
      JsonNode declared = viewParameters.apply(view.textValue());
      if (declared == null || !declared.isObject()) {
        continue;
      }
      JsonNode params = config.get("params");
      String pp =
          Problems.child(Problems.child(Problems.child(Problems.child(ROOT, "Data"), e.getKey()), "Config"), "params");
      for (Map.Entry<String, JsonNode> d : declared.properties()) {
        JsonNode spec = d.getValue();
        JsonNode required = spec == null ? null : spec.get("required");
        if (required == null || !required.isBoolean() || !required.booleanValue()) {
          continue;
        }
        if (hasValue(spec.get("default"))) {
          continue;
        }
        String name = d.getKey();
        boolean supplied =
            (params != null && params.isObject() && params.has(name) && !params.get(name).isNull())
                || fed.contains(e.getKey() + "\u0000" + name);
        if (!supplied) {
          p.add(
              Problems.child(pp, name),
              "view " + view.textValue() + " requires the parameter " + name
                  + ": set it in Config.params or bind Parameters." + name);
        }
      }
    }
    return p.details();
  }

  /** The view names of the {@value #NAVIGATE} sources of a document (sorted; only valid view names). */
  public static Set<String> navigateTargets(JsonNode content) {
    Set<String> out = new TreeSet<>();
    JsonNode data = content == null ? null : content.get("Data");
    if (data == null || !data.isObject()) {
      return out;
    }
    for (Map.Entry<String, JsonNode> e : data.properties()) {
      JsonNode def = e.getValue();
      JsonNode type = def == null ? null : def.get("SourceType");
      JsonNode config = def == null ? null : def.get("Config");
      JsonNode view = config == null ? null : config.get("view");
      if (type != null && NAVIGATE.equals(type.textValue()) && view != null && view.isTextual()
          && Names.isViewName(view.textValue())) {
        out.add(view.textValue());
      }
    }
    return out;
  }

  /** {@code <data source key> NUL <parameter name>} of every binding that targets {@code Parameters.<name>}. */
  private static Set<String> boundParameters(JsonNode content) {
    Set<String> fed = new HashSet<>();
    JsonNode bindings = content.get("DataBindings");
    if (bindings == null || !bindings.isArray()) {
      return fed;
    }
    for (JsonNode b : bindings) {
      JsonNode area = b.get("TargetArea");
      JsonNode id = b.get("TargetId");
      JsonNode property = b.get("TargetProperty");
      if (area == null || id == null || property == null || !AREA_DATA.equals(area.asText(null))
          || !id.isTextual() || !property.isTextual() || !property.textValue().startsWith("Parameters.")) {
        continue;
      }
      String name = property.textValue().substring("Parameters.".length());
      int dot = name.indexOf('.');
      fed.add(id.textValue() + "\u0000" + (dot < 0 ? name : name.substring(0, dot)));
    }
    return fed;
  }

  /** True for a property of the {@value #AREA_LOCATION} area: a field, or a path below {@code params}. */
  public static boolean isLocationProperty(String property) {
    int end = 0;
    while (end < property.length() && property.charAt(end) != '.' && property.charAt(end) != '[') {
      end++;
    }
    String head = property.substring(0, end);
    return LOCATION_FIELDS.contains(head) && (end == property.length() || "params".equals(head));
  }

  /**
   * The document stored when a view is created without content: the shape of docs/views.md, "The document" with a
   * {@value #DEFAULT_ROOT_TYPE} root ({@code Id} {@value #DEFAULT_ROOT_ID}, {@code Area} {@value #AREA_VIEW}) and
   * empty {@code Data}, {@code DataBindings} and {@code Events}.
   */
  public static ObjectNode emptyDocument() {
    ObjectNode doc = Json.newObject();
    doc.put("schemaVersion", SCHEMA_VERSION);
    ObjectNode root = doc.putObject("UI");
    ObjectNode props = root.putObject("Properties");
    props.put("Id", DEFAULT_ROOT_ID);
    props.put("Type", DEFAULT_ROOT_TYPE);
    props.put("Area", AREA_VIEW);
    root.putArray("Widgets");
    doc.putObject("Data");
    doc.putArray("DataBindings");
    doc.putArray("Events");
    return doc;
  }

  /** State of one validation run. */
  private static final class Run {
    final String realm;
    final Set<String> parameterNames;
    final Problems p = new Problems(ROOT);
    final Set<String> nodeIds = new HashSet<>();
    final Set<String> sourceKeys = new HashSet<>();
    final Set<String> sourceIds = new HashSet<>();
    final Set<String> linkIds = new HashSet<>();
    final Map<String, Integer> eventPairs = new HashMap<>();
    final Set<String> widgetNames = new TreeSet<>();
    final List<WidgetUse> uses = new ArrayList<>();
    String rootId;
    int nodeCount;
    boolean nodeLimitReported;

    Run(String realm, Set<String> parameterNames) {
      this.realm = realm;
      this.parameterNames = parameterNames;
    }

    void document(JsonNode content) {
      if (Json.isAbsent(content)) {
        p.add(ROOT, "is required");
        return;
      }
      if (!content.isObject()) {
        p.add(ROOT, "must be an object");
        return;
      }
      Json.rejectUnknown((ObjectNode) content, TOP_KEYS, ROOT, p);

      JsonNode version = content.get("schemaVersion");
      String vp = Problems.child(ROOT, "schemaVersion");
      if (Json.isAbsent(version)) {
        p.add(vp, "is required");
      } else if (!version.isIntegralNumber() || !version.canConvertToInt()) {
        p.add(vp, "must be an integer");
      } else if (version.intValue() != SCHEMA_VERSION) {
        p.add(vp, "unknown schema version " + version.asText());
      }

      JsonNode ui = content.get("UI");
      String up = Problems.child(ROOT, "UI");
      if (Json.isAbsent(ui)) {
        p.add(up, "is required");
      } else {
        node(ui, up, 1);
      }

      data(content.get("Data"));
      dataBindings(content.get("DataBindings"));
      events(content.get("Events"));
    }

    void node(JsonNode node, String path, int depth) {
      if (nodeCount >= MAX_NODES) {
        if (!nodeLimitReported) {
          p.add(Problems.child(ROOT, "UI"), "at most " + MAX_NODES + " widgets");
          nodeLimitReported = true;
        }
        return;
      }
      nodeCount++;
      if (!node.isObject()) {
        p.add(path, "must be an object");
        return;
      }
      Json.rejectUnknown((ObjectNode) node, NODE_KEYS, path, p);

      String widget = null;
      JsonNode props = node.get("Properties");
      String pp = Problems.child(path, "Properties");
      if (Json.isAbsent(props)) {
        p.add(pp, "is required");
      } else if (!props.isObject()) {
        p.add(pp, "must be an object");
      } else {
        widget = properties(props, pp, depth == 1);
      }

      JsonNode children = node.get("Widgets");
      String cp = Problems.child(path, "Widgets");
      boolean hasChildren = false;
      if (Json.isAbsent(children)) {
        p.add(cp, "is required");
      } else if (!children.isArray()) {
        p.add(cp, "must be an array");
        children = null;
      } else {
        hasChildren = !children.isEmpty();
      }

      if (widget != null) {
        widgetNames.add(widget);
        uses.add(new WidgetUse(path, widget, hasChildren));
      }

      if (hasChildren) {
        if (depth >= MAX_DEPTH) {
          p.add(cp, "tree depth exceeds " + MAX_DEPTH);
        } else {
          for (int i = 0; i < children.size(); i++) {
            node(children.get(i), Problems.index(cp, i), depth + 1);
          }
        }
      }
    }

    /** Checks {@code Id}, {@code Type} and {@code Area} of a node; returns the widget name when it is valid. */
    String properties(JsonNode props, String pp, boolean isRoot) {
      String id = text(props, "Id", pp, true);
      if (id != null) {
        if (!Names.isNodeId(id)) {
          p.add(Problems.child(pp, "Id"), "must match " + Names.NODE_ID.pattern());
        } else if (!nodeIds.add(id)) {
          p.add(Problems.child(pp, "Id"), "duplicate widget id " + id);
        } else if (isRoot) {
          rootId = id;
        }
      }

      String widget = text(props, "Type", pp, true);
      if (widget != null && !Names.isWidgetName(widget)) {
        p.add(Problems.child(pp, "Type"), "must match " + Names.WIDGET_NAME.pattern());
        widget = null;
      }

      String area = text(props, "Area", pp, true);
      String expected = isRoot ? AREA_VIEW : AREA_UI;
      if (area != null && !area.equals(expected)) {
        p.add(
            Problems.child(pp, "Area"),
            isRoot ? "must be View for the root widget" : "must be UI (only the root widget has Area View)");
      }
      return widget;
    }

    void data(JsonNode sources) {
      String sp = Problems.child(ROOT, "Data");
      if (Json.isAbsent(sources)) {
        return;
      }
      if (!sources.isObject()) {
        p.add(sp, "must be an object");
        return;
      }
      for (Map.Entry<String, JsonNode> e : sources.properties()) {
        String key = e.getKey();
        String kp = Problems.child(sp, key);
        if (!Names.isDataSourceKey(key)) {
          p.add(kp, "data source name must match " + Names.DATA_SOURCE_KEY.pattern());
        } else {
          sourceKeys.add(key);
        }
        dataSource(e.getValue(), kp);
      }
    }

    void dataSource(JsonNode ds, String kp) {
      if (!ds.isObject()) {
        p.add(kp, "must be an object");
        return;
      }
      Json.rejectUnknown((ObjectNode) ds, SOURCE_KEYS, kp, p);
      String id = text(ds, "Id", kp, true);
      if (id != null) {
        if (!Names.isNodeId(id)) {
          p.add(Problems.child(kp, "Id"), "must match " + Names.NODE_ID.pattern());
        } else if (!sourceIds.add(id)) {
          p.add(Problems.child(kp, "Id"), "duplicate data source id " + id);
        }
      }
      String type = text(ds, "SourceType", kp, true);
      if (type != null && !DATA_SOURCE_TYPES.contains(type)) {
        p.add(Problems.child(kp, "SourceType"), "unknown data source type " + type);
        type = null;
      }
      JsonNode config = ds.get("Config");
      String cp = Problems.child(kp, "Config");
      if (Json.isAbsent(config)) {
        p.add(cp, "is required");
        config = null;
      } else if (!config.isObject()) {
        p.add(cp, "must be an object");
        config = null;
      }
      for (String flag : List.of("AutoLoad", "LiveWebSocket")) {
        JsonNode v = ds.get(flag);
        if (!Json.isAbsent(v) && !v.isBoolean()) {
          p.add(Problems.child(kp, flag), "must be a boolean");
        }
      }
      JsonNode refresh = ds.get("RefreshIntervalSec");
      if (!Json.isAbsent(refresh)) {
        String rp = Problems.child(kp, "RefreshIntervalSec");
        if (!refresh.isIntegralNumber() || !refresh.canConvertToInt()) {
          p.add(rp, "must be an integer");
        } else if (refresh.intValue() < 0 || refresh.intValue() > MAX_REFRESH_SECONDS) {
          p.add(rp, "must be between 0 and " + MAX_REFRESH_SECONDS);
        }
      }
      JsonNode parameters = ds.get("Parameters");
      if (!Json.isAbsent(parameters) && !parameters.isObject()) {
        p.add(Problems.child(kp, "Parameters"), "must be an object");
      }
      if ("CUSTOM_REST".equals(type) && config != null) {
        String path = text(config, "path", cp, true);
        if (path != null) {
          String problem = customRestPathProblem(path, realm);
          if (problem != null) {
            p.add(Problems.child(cp, "path"), problem);
          }
        }
        // Optional; absent means CUSTOM_REST_DEFAULT_METHOD.
        String method = text(config, "method", cp, false);
        if (method != null && !CUSTOM_REST_METHODS.contains(method)) {
          p.add(Problems.child(cp, "method"), "must be one of GET, POST, PUT, DELETE");
        }
      }
      if (NAVIGATE.equals(type) && config != null) {
        navigateConfig((ObjectNode) config, cp);
      }
    }

    /** The members of a {@value #NAVIGATE} {@code Config}: names and types (the destination is checked at publish). */
    void navigateConfig(ObjectNode config, String cp) {
      Json.rejectUnknown(config, NAVIGATE_CONFIG_KEYS, cp, p);
      text(config, "view", cp, false);
      text(config, "url", cp, false);
      for (String flag : List.of("replace", "newTab", "back")) {
        JsonNode v = config.get(flag);
        if (!Json.isAbsent(v) && !v.isBoolean()) {
          p.add(Problems.child(cp, flag), "must be a boolean");
        }
      }
      String target = text(config, "target", cp, false);
      if (target != null && !NAVIGATE_TARGET_SLOT.equals(target)) {
        p.add(Problems.child(cp, "target"), "must be " + NAVIGATE_TARGET_SLOT);
      }
      JsonNode params = config.get("params");
      if (!Json.isAbsent(params)) {
        MenuValidator.checkParams(params, Problems.child(cp, "params"), p);
      }
    }

    void dataBindings(JsonNode bindings) {
      String bp = Problems.child(ROOT, "DataBindings");
      if (Json.isAbsent(bindings)) {
        return;
      }
      if (!bindings.isArray()) {
        p.add(bp, "must be an array");
        return;
      }
      for (int i = 0; i < bindings.size(); i++) {
        JsonNode b = bindings.get(i);
        String ip = Problems.index(bp, i);
        if (!b.isObject()) {
          p.add(ip, "must be an object");
          continue;
        }
        Json.rejectUnknown((ObjectNode) b, BINDING_KEYS, ip, p);
        linkId(b, ip);
        String[] source = bindingEndpoint(b, ip, "Source", SOURCE_AREAS);
        String[] target = bindingEndpoint(b, ip, "Target", TARGET_AREAS);
        ValueTypes from = baseType(b, ip, "SourceBaseType");
        ValueTypes to = baseType(b, ip, "TargetBaseType");
        if (from != null && to != null && !ValueTypes.convertible(from, to).isAllowed()) {
          p.add(
              Problems.child(ip, "TargetBaseType"),
              "SourceBaseType " + from.name() + " cannot be converted to TargetBaseType " + to.name());
        }
        if (source != null && target != null && Arrays.equals(source, target)) {
          p.add(ip, "source and target are the same endpoint");
        }
      }
    }

    void events(JsonNode events) {
      String ep = Problems.child(ROOT, "Events");
      if (Json.isAbsent(events)) {
        return;
      }
      if (!events.isArray()) {
        p.add(ep, "must be an array");
        return;
      }
      for (int i = 0; i < events.size(); i++) {
        JsonNode e = events.get(i);
        String ip = Problems.index(ep, i);
        if (!e.isObject()) {
          p.add(ip, "must be an object");
          continue;
        }
        Json.rejectUnknown((ObjectNode) e, EVENT_KEYS, ip, p);
        linkId(e, ip);
        String[] trigger = eventEndpoint(e, ip, "Trigger", "TriggerEvent");
        String[] handler = eventEndpoint(e, ip, "Handler", "HandlerService");
        if (trigger != null && handler != null) {
          String key = String.join("\u0000", trigger) + "\u0001" + String.join("\u0000", handler);
          Integer first = eventPairs.putIfAbsent(key, i);
          if (first != null) {
            p.add(ip, "duplicate event: the same trigger and handler as Events[" + first + "]");
          }
        }
      }
    }

    void linkId(JsonNode link, String ip) {
      String id = text(link, "Id", ip, true);
      if (id != null) {
        if (!Names.isNodeId(id)) {
          p.add(Problems.child(ip, "Id"), "must match " + Names.NODE_ID.pattern());
        } else if (!linkIds.add(id)) {
          p.add(Problems.child(ip, "Id"), "duplicate binding or event id " + id);
        }
      }
    }

    /**
     * Checks {@code <side>Area}, {@code <side>Id} and {@code <side>Property} of a binding; returns {area, id,
     * property} when all three are valid, else null.
     */
    String[] bindingEndpoint(JsonNode b, String ip, String side, Set<String> areas) {
      String area = area(b, ip, side, areas, true);
      String idKey = side + "Id";
      String id = text(b, idKey, ip, true);
      boolean idOk = id != null && area != null && reference(area, id, Problems.child(ip, idKey));
      String propertyKey = side + "Property";
      String pp = Problems.child(ip, propertyKey);
      String property = text(b, propertyKey, ip, true);
      boolean propertyOk = false;
      if (property != null) {
        if (!isPropertyPath(property)) {
          p.add(pp, "must be a non-empty dotted property path of at most " + MAX_PROPERTY_PATH + " characters");
        } else if (AREA_VIEW.equals(area) && !parameterNames.contains(property)) {
          p.add(pp, "unknown parameter " + property + " (the View area binds declared parameters only)");
        } else if (AREA_LOCATION.equals(area) && !isLocationProperty(property)) {
          p.add(pp, "unknown location field " + property + " (the fields are view, params, params.<name> and title)");
        } else {
          propertyOk = true;
        }
      }
      return idOk && propertyOk ? new String[] {area, id, property} : null;
    }

    /**
     * Checks {@code <side>Area}, {@code <side>Id} and the event or service name of an event; returns {area, id,
     * name} when all three are valid, else null.
     */
    String[] eventEndpoint(JsonNode e, String ip, String side, String nameKey) {
      String area = area(e, ip, side, EVENT_AREAS, false);
      String idKey = side + "Id";
      String id = text(e, idKey, ip, true);
      boolean idOk = id != null && area != null && reference(area, id, Problems.child(ip, idKey));
      String name = text(e, nameKey, ip, true);
      boolean nameOk = false;
      if (name != null) {
        if (!Names.isEventName(name)) {
          p.add(Problems.child(ip, nameKey), "must match " + Names.EVENT_NAME.pattern());
        } else {
          nameOk = true;
        }
      }
      return idOk && nameOk ? new String[] {area, id, name} : null;
    }

    /** Reads {@code <side>Area}; returns it when it is one of {@code areas}, else null (with a problem). */
    String area(JsonNode o, String ip, String side, Set<String> areas, boolean binding) {
      String key = side + "Area";
      String area = text(o, key, ip, true);
      if (area == null || areas.contains(area)) {
        return area;
      }
      String ap = Problems.child(ip, key);
      if (binding && (AREA_SESSION.equals(area) || AREA_LOCATION.equals(area))) {
        p.add(ap, area + " is only allowed as a binding source");
      } else {
        p.add(ap, "must be one of " + String.join(", ", ordered(areas)));
      }
      return null;
    }

    /** Checks that an id of an area refers to something that exists; returns true if it does. */
    boolean reference(String area, String id, String path) {
      switch (area) {
        case AREA_UI -> {
          if (!nodeIds.contains(id)) {
            p.add(path, "unknown widget " + id);
            return false;
          }
        }
        case AREA_DATA -> {
          if (!sourceKeys.contains(id)) {
            p.add(path, "unknown data source " + id);
            return false;
          }
        }
        case AREA_VIEW -> {
          if (rootId == null || !rootId.equals(id)) {
            p.add(
                path,
                "must be the root widget id"
                    + Optional.ofNullable(rootId).map(r -> " " + r).orElse("")
                    + " for the View area");
            return false;
          }
        }
        case AREA_LOCATION -> {
          if (!LOCATION_ID.equals(id)) {
            p.add(path, "must be Location for the Location area");
            return false;
          }
        }
        default -> {
          if (!SESSION_ID.equals(id)) {
            p.add(path, "must be Session for the Session area");
            return false;
          }
        }
      }
      return true;
    }

    ValueTypes baseType(JsonNode b, String ip, String key) {
      String name = text(b, key, ip, true);
      if (name == null) {
        return null;
      }
      Optional<ValueTypes> t = ValueTypes.parse(name);
      if (t.isEmpty()) {
        p.add(Problems.child(ip, key), "unknown base type " + name);
        return null;
      }
      return t.get();
    }

    String text(JsonNode o, String key, String parent, boolean required) {
      JsonNode v = o.get(key);
      if (Json.isAbsent(v)) {
        if (required) {
          p.add(Problems.child(parent, key), "is required");
        }
        return null;
      }
      if (!v.isTextual()) {
        p.add(Problems.child(parent, key), "must be a string");
        return null;
      }
      return v.textValue();
    }

    /** The areas in the order of the document (Data, UI, View, Session, Location), for messages. */
    private static List<String> ordered(Set<String> areas) {
      List<String> out = new ArrayList<>();
      for (String a : List.of(AREA_DATA, AREA_UI, AREA_VIEW, AREA_SESSION, AREA_LOCATION)) {
        if (areas.contains(a)) {
          out.add(a);
        }
      }
      return out;
    }
  }
}
