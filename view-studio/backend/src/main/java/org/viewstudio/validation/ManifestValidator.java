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
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.api.Problems;

/**
 * Validates a widget manifest against the schema of docs/widgets.md. All problems are collected with
 * their paths (for example {@code manifest.properties.title.baseType}); validation does not stop at the first one.
 *
 * <p>Reading of the schema table (where the table is silent, the stricter reading is taken):
 *
 * <ul>
 *   <li>Required: {@code name}, {@code displayName}, {@code category}, {@code properties}, {@code events},
 *       {@code services}. Optional: {@code icon}, {@code isContainer} and {@code isFlexContainer} (default false)
 *       and {@code defaultSize} (the table states its shape but no obligation). {@code isFlexContainer: true} is
 *       rejected unless {@code isContainer} is true.
 *   <li>Property definitions: {@code baseType} is required; {@code isBindingTarget}, {@code isBindingSource} and
 *       {@code localizable} are booleans; {@code defaultValue} must match the base type ({@code null} always
 *       does).
 *   <li>Unknown members are rejected at the top level, in {@code defaultSize} and in each property definition.
 *   <li>{@code displayName} and {@code category} are counted in Unicode code points and must not be blank.
 *   <li>{@code localizable} is rejected on a non-STRING property even when it is {@code false}.
 *   <li>{@code editor} {@code columns} (the builder's table column editor) is only allowed for base type JSON,
 *       {@code menu} (a picker of the realm's menus, docs/navigation.md), {@code state} (a picker of the realm's state
 *       definitions) and {@code theme} (a picker of the realm's themes, both docs/presentation.md) only for
 *       base type STRING.
 *   <li>{@code options} is rejected unless {@code editor} is {@code select}; with {@code select} it is required, a
 *       non-empty array of distinct, non-null values that each match the property's base type.
 *   <li>{@code references} is one of {@link #REFERENCE_KINDS} and only allowed for base type STRING or JSON.
 *   <li>{@code localizationKeys} (optional): see {@link #checkLocalizationKeys}.
 *   <li>JSON {@code null} counts as absent (docs/api.md conventions).
 * </ul>
 */
public final class ManifestValidator {

  public static final String ROOT = "manifest";
  public static final int MAX_PROPERTIES = 200;
  public static final int MAX_EVENTS = 50;
  public static final int MAX_SERVICES = 50;
  public static final int DISPLAY_NAME_MAX = 120;
  public static final int CATEGORY_MAX = 60;
  public static final int SIZE_MIN = 16;
  public static final int SIZE_MAX = 4000;

  static final Set<String> TOP_KEYS =
      Set.of(
          "name",
          "displayName",
          "category",
          "icon",
          "isContainer",
          "isFlexContainer",
          "defaultSize",
          "properties",
          "events",
          "services",
          "localizationKeys");
  static final Set<String> PROPERTY_KEYS =
      Set.of(
          "baseType", "isBindingTarget", "isBindingSource", "defaultValue", "localizable", "editor", "options",
          "references");
  static final Set<String> SIZE_KEYS = Set.of("width", "height");
  static final Set<String> EDITORS =
      Set.of("text", "number", "toggle", "color", "select", "code", "columns", "menu", "state", "theme");

  /** Editors that hold a name (menu, state definition, theme) and therefore need base type STRING. */
  static final Set<String> STRING_EDITORS = Set.of("menu", "state", "theme");

  /**
   * Values of a property's {@code references} hint (docs/packaging.md, "References"): every string of the property's value (at
   * any depth of a JSON value) names an object of this kind.
   */
  public static final List<String> REFERENCE_KINDS = List.of("view", "menu", "theme", "state");

  /** At most this many entries in {@code localizationKeys}. */
  public static final int MAX_LOCALIZATION_KEYS = 200;

  /** The suffix of a prefix entry of {@code localizationKeys}: {@code status.*} stands for every key {@code status.…}. */
  public static final String KEY_PREFIX_SUFFIX = ".*";

  private ManifestValidator() {}

  /**
   * Full check for save and publish: first the size limit ({@link Limits#MANIFEST_BYTES} of compact UTF-8 JSON,
   * 413 {@code TOO_LARGE}), then the schema (400 {@code VALIDATION_FAILED} with all details).
   *
   * @param expectedName the widget row name that {@code manifest.name} must equal; null skips that comparison
   */
  public static void check(JsonNode manifest, String expectedName) {
    checkSize(manifest);
    List<ApiException.Detail> details = validate(manifest, expectedName);
    if (!details.isEmpty()) {
      throw ApiException.validation("Manifest is invalid", details);
    }
  }

  /** Throws 413 {@code TOO_LARGE} if the compact UTF-8 serialisation exceeds {@link Limits#MANIFEST_BYTES}. */
  public static void checkSize(JsonNode manifest) {
    if (manifest != null && Json.serializedSize(manifest) > Limits.MANIFEST_BYTES) {
      throw ApiException.tooLarge(
          "Manifest is too large",
          List.of(new ApiException.Detail(ROOT, "more than " + Limits.MANIFEST_BYTES + " bytes")));
    }
  }

  /** Schema problems of a manifest (the size limit is checked by {@link #check(JsonNode, String)}). */
  public static List<ApiException.Detail> validate(JsonNode manifest, String expectedName) {
    Problems p = new Problems(ROOT);
    if (Json.isAbsent(manifest)) {
      p.add(ROOT, "is required");
      return p.details();
    }
    if (!manifest.isObject()) {
      p.add(ROOT, "must be an object");
      return p.details();
    }
    ObjectNode m = (ObjectNode) manifest;
    Json.rejectUnknown(m, TOP_KEYS, ROOT, p);

    String name = text(m, "name", ROOT, true, p);
    if (name != null) {
      if (!Names.isWidgetName(name)) {
        p.add(path("name"), "must match " + Names.WIDGET_NAME.pattern());
      } else if (expectedName != null && !name.equals(expectedName)) {
        p.add(path("name"), "must equal the widget name " + expectedName);
      }
    }
    boundedText(m, "displayName", DISPLAY_NAME_MAX, true, p);
    boundedText(m, "category", CATEGORY_MAX, true, p);

    String icon = text(m, "icon", ROOT, false, p);
    if (icon != null && !Names.isIcon(icon)) {
      p.add(path("icon"), "must match " + Names.ICON.pattern());
    }

    Boolean container = flag(m, "isContainer", ROOT, p);
    Boolean flex = flag(m, "isFlexContainer", ROOT, p);
    if (Boolean.TRUE.equals(flex) && !Boolean.TRUE.equals(container)) {
      p.add(path("isFlexContainer"), "may only be true when isContainer is true");
    }

    checkDefaultSize(m.get("defaultSize"), p);
    checkProperties(m.get("properties"), p);
    checkNameList(m.get("events"), "events", MAX_EVENTS, "event", p);
    checkNameList(m.get("services"), "services", MAX_SERVICES, "service", p);
    checkLocalizationKeys(m.get("localizationKeys"), p);
    return p.details();
  }

  /**
   * True for an entry of {@code localizationKeys}: a key ({@link LocalizationValidator#isKey}) or a prefix form
   * {@code <key>.*}.
   */
  public static boolean isLocalizationKeyEntry(String s) {
    if (s == null) {
      return false;
    }
    if (s.endsWith(KEY_PREFIX_SUFFIX)) {
      return LocalizationValidator.isKey(s.substring(0, s.length() - KEY_PREFIX_SUFFIX.length()));
    }
    return LocalizationValidator.isKey(s);
  }

  /**
   * {@code localizationKeys} (optional): the keys a widget's code builds at run time, which the scan of its
   * {@code ctx.t('...')} literals cannot see; an array of at most {@value #MAX_LOCALIZATION_KEYS} distinct entries,
   * each an exact key or a prefix form {@code <key>.*}.
   */
  private static void checkLocalizationKeys(JsonNode list, Problems p) {
    String lp = path("localizationKeys");
    if (Json.isAbsent(list)) {
      return;
    }
    if (!list.isArray()) {
      p.add(lp, "must be an array");
      return;
    }
    if (list.size() > MAX_LOCALIZATION_KEYS) {
      p.add(lp, "at most " + MAX_LOCALIZATION_KEYS + " entries");
    }
    Set<String> seen = new HashSet<>();
    for (int i = 0; i < list.size(); i++) {
      JsonNode v = list.get(i);
      String ip = Problems.index(lp, i);
      if (!v.isTextual()) {
        p.add(ip, "must be a string");
      } else if (!isLocalizationKeyEntry(v.textValue())) {
        p.add(ip, "must be a localization key (" + LocalizationValidator.KEY.pattern() + ") or a prefix form <key>.*");
      } else if (!seen.add(v.textValue())) {
        p.add(ip, "duplicate entry " + v.textValue());
      }
    }
  }

  /** The {@code isContainer} flag of a manifest that passed validation (false when absent). */
  public static boolean isContainer(JsonNode manifest) {
    JsonNode v = manifest == null ? null : manifest.get("isContainer");
    return v != null && v.isBoolean() && v.booleanValue();
  }

  private static void checkDefaultSize(JsonNode size, Problems p) {
    String sp = path("defaultSize");
    if (Json.isAbsent(size)) {
      return; // optional
    }
    if (!size.isObject()) {
      p.add(sp, "must be an object");
      return;
    }
    Json.rejectUnknown((ObjectNode) size, SIZE_KEYS, sp, p);
    for (String key : List.of("width", "height")) {
      JsonNode v = size.get(key);
      String vp = Problems.child(sp, key);
      if (Json.isAbsent(v)) {
        p.add(vp, "is required");
      } else if (!v.isIntegralNumber() || !v.canConvertToInt()) {
        p.add(vp, "must be an integer");
      } else if (v.intValue() < SIZE_MIN || v.intValue() > SIZE_MAX) {
        p.add(vp, "must be between " + SIZE_MIN + " and " + SIZE_MAX);
      }
    }
  }

  private static void checkProperties(JsonNode props, Problems p) {
    String pp = path("properties");
    if (Json.isAbsent(props)) {
      p.add(pp, "is required");
      return;
    }
    if (!props.isObject()) {
      p.add(pp, "must be an object");
      return;
    }
    if (props.size() > MAX_PROPERTIES) {
      p.add(pp, "at most " + MAX_PROPERTIES + " properties");
    }
    for (Map.Entry<String, JsonNode> e : props.properties()) {
      String key = e.getKey();
      String kp = Problems.child(pp, key);
      if (!Names.isPropertyName(key)) {
        p.add(kp, "property name must match " + Names.PROPERTY_NAME.pattern());
      }
      checkProperty(e.getValue(), kp, p);
    }
  }

  private static void checkProperty(JsonNode def, String kp, Problems p) {
    if (!def.isObject()) {
      p.add(kp, "must be an object");
      return;
    }
    ObjectNode d = (ObjectNode) def;
    Json.rejectUnknown(d, PROPERTY_KEYS, kp, p);

    ValueTypes type = null;
    String typeName = text(d, "baseType", kp, true, p);
    if (typeName != null) {
      Optional<ValueTypes> t = ValueTypes.parse(typeName);
      if (t.isPresent()) {
        type = t.get();
      } else {
        p.add(Problems.child(kp, "baseType"), "unknown base type " + typeName);
      }
    }

    flag(d, "isBindingTarget", kp, p);
    flag(d, "isBindingSource", kp, p);

    JsonNode defaultValue = d.get("defaultValue");
    if (type != null && !type.matches(defaultValue)) {
      p.add(Problems.child(kp, "defaultValue"), "does not match base type " + type.name());
    }

    JsonNode localizable = d.get("localizable");
    if (!Json.isAbsent(localizable)) {
      if (!localizable.isBoolean()) {
        p.add(Problems.child(kp, "localizable"), "must be a boolean");
      } else if (type != null && type != ValueTypes.STRING) {
        p.add(Problems.child(kp, "localizable"), "only allowed for base type STRING");
      }
    }

    String editor = text(d, "editor", kp, false, p);
    if (editor != null && !EDITORS.contains(editor)) {
      p.add(
          Problems.child(kp, "editor"),
          "must be one of text, number, toggle, color, select, code, columns, menu, state, theme");
    } else if ("columns".equals(editor) && type != null && type != ValueTypes.JSON) {
      p.add(Problems.child(kp, "editor"), "columns is only allowed for base type JSON");
    } else if (editor != null && STRING_EDITORS.contains(editor) && type != null && type != ValueTypes.STRING) {
      p.add(Problems.child(kp, "editor"), editor + " is only allowed for base type STRING");
    }

    String references = text(d, "references", kp, false, p);
    if (references != null && !REFERENCE_KINDS.contains(references)) {
      p.add(Problems.child(kp, "references"), "must be one of " + String.join(", ", REFERENCE_KINDS));
    } else if (references != null && type != null && type != ValueTypes.STRING && type != ValueTypes.JSON) {
      p.add(Problems.child(kp, "references"), "only allowed for base type STRING or JSON");
    }

    JsonNode options = d.get("options");
    String op = Problems.child(kp, "options");
    if ("select".equals(editor)) {
      if (Json.isAbsent(options)) {
        p.add(op, "is required for editor select");
      } else if (!options.isArray() || options.isEmpty()) {
        p.add(op, "must be a non-empty array");
      } else {
        Set<JsonNode> seen = new HashSet<>();
        for (int i = 0; i < options.size(); i++) {
          JsonNode o = options.get(i);
          String ip = Problems.index(op, i);
          if (o.isNull()) {
            p.add(ip, "must not be null");
          } else if (type != null && !type.matches(o)) {
            p.add(ip, "does not match base type " + type.name());
          } else if (!seen.add(o)) {
            p.add(ip, "duplicate option");
          }
        }
      }
    } else if (!Json.isAbsent(options)) {
      p.add(op, "only allowed with editor select");
    }
  }

  private static void checkNameList(JsonNode list, String key, int max, String what, Problems p) {
    String lp = path(key);
    if (Json.isAbsent(list)) {
      p.add(lp, "is required");
      return;
    }
    if (!list.isArray()) {
      p.add(lp, "must be an array");
      return;
    }
    if (list.size() > max) {
      p.add(lp, "at most " + max + " " + key);
    }
    Set<String> seen = new HashSet<>();
    for (int i = 0; i < list.size(); i++) {
      JsonNode v = list.get(i);
      String ip = Problems.index(lp, i);
      if (!v.isTextual()) {
        p.add(ip, "must be a string");
      } else if (!Names.isEventName(v.textValue())) {
        p.add(ip, what + " name must match " + Names.EVENT_NAME.pattern());
      } else if (!seen.add(v.textValue())) {
        p.add(ip, "duplicate " + what + " " + v.textValue());
      }
    }
  }

  private static void boundedText(ObjectNode m, String key, int max, boolean required, Problems p) {
    String s = text(m, key, ROOT, required, p);
    if (s != null) {
      int len = s.codePointCount(0, s.length());
      if (s.isBlank()) {
        p.add(path(key), "must not be blank");
      } else if (len > max) {
        p.add(path(key), "at most " + max + " characters");
      }
    }
  }

  /** Reads an optional boolean member (null when absent); adds a problem when it is not a boolean. */
  private static Boolean flag(ObjectNode o, String key, String parent, Problems p) {
    JsonNode v = o.get(key);
    if (Json.isAbsent(v)) {
      return null;
    }
    if (!v.isBoolean()) {
      p.add(Problems.child(parent, key), "must be a boolean");
      return null;
    }
    return v.booleanValue();
  }

  /** Reads a string member; adds a problem when it is required and absent or when it is not a string. */
  private static String text(ObjectNode o, String key, String parent, boolean required, Problems p) {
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

  private static String path(String key) {
    return Problems.child(ROOT, key);
  }
}
