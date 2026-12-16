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

import java.util.Set;
import java.util.regex.Pattern;

/**
 * Name patterns of docs/widgets.md; docs/views.md, "The document"; docs/architecture.md, "Security" and docs/api.md. All checks match the whole string
 * ({@link java.util.regex.Matcher#matches()}), so a trailing line break never passes. Null never passes.
 */
public final class Names {

  /** Widget and view names (rows and manifest {@code name}). */
  public static final Pattern WIDGET_NAME = Pattern.compile("^[a-z][a-z0-9-]{2,62}$");

  /** View names; the same rule as widget names. */
  public static final Pattern VIEW_NAME = WIDGET_NAME;

  /** Menu names (docs/navigation.md, "Menus": the same rule as view names). */
  public static final Pattern MENU_NAME = WIDGET_NAME;

  /**
   * View names that the frontend routes use as path segments ({@code #/views/menus}, {@code #/run/...},
   * {@code #/views/new}, {@code #/views/localization}, {@code #/views/themes},
   * {@code #/views/states}); refused when a view is created or cloned.
   */
  public static final Set<String> RESERVED_VIEW_NAMES =
      Set.of("menus", "run", "new", "localization", "themes", "states");

  /** Menu names used by the menu editor's routes ({@code #/views/menus/new}); refused when a menu is created. */
  public static final Set<String> RESERVED_MENU_NAMES = Set.of("new");

  /**
   * Theme and state definition names used by the editors' routes ({@code #/views/themes/new},
   * {@code #/views/states/new}, docs/presentation.md, "Themes"); refused when one is created.
   */
  public static final Set<String> RESERVED_THEME_NAMES = Set.of("new");

  public static final Set<String> RESERVED_STATE_NAMES = Set.of("new");

  /** Ids of menu items (docs/navigation.md, "Menus"). */
  public static final Pattern MENU_ITEM_ID = Pattern.compile("^[A-Za-z0-9_-]{1,40}$");

  /**
   * Widget ids of the view tree ({@code Properties.Id}); also used for data source {@code Id}s and the {@code Id}s
   * of data bindings and events.
   */
  public static final Pattern NODE_ID = Pattern.compile("^[a-zA-Z][a-zA-Z0-9_-]{0,62}$");

  /** Data source names (the keys of the view document's {@code Data} object). */
  public static final Pattern DATA_SOURCE_KEY = Pattern.compile("^[a-zA-Z][a-zA-Z0-9_]{0,62}$");

  /** Manifest property names (keys of {@code properties}). */
  public static final Pattern PROPERTY_NAME = Pattern.compile("^[a-zA-Z][a-zA-Z0-9]{0,62}$");

  /** Manifest event and service names; also the trigger events and handler services of view events. */
  public static final Pattern EVENT_NAME = Pattern.compile("^[A-Z][A-Za-z0-9]{0,62}$");

  /** Manifest service names; the same rule as event names. */
  public static final Pattern SERVICE_NAME = EVENT_NAME;

  /** View parameter names. */
  public static final Pattern PARAMETER_NAME = Pattern.compile("^[a-zA-Z][a-zA-Z0-9]{0,62}$");

  /** Manifest {@code icon} (Material Design Icons name). */
  public static final Pattern ICON = Pattern.compile("^[a-z0-9-]{1,60}$");

  /** Library package names, optionally scoped ({@code @scope/name}). */
  public static final Pattern PACKAGE_NAME =
      Pattern.compile("^(@[a-z0-9][a-z0-9._-]{0,63}/)?[a-z0-9][a-z0-9._-]{0,127}$");

  /** Library versions: {@code major.minor.patch} with an optional pre-release suffix. */
  public static final Pattern VERSION = Pattern.compile("^[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]{1,32})?$");

  /** Maximum length of a version (column {@code widget_libraries.version VARCHAR(64)}). */
  public static final int VERSION_MAX_LENGTH = 64;

  /** Library file names (the extension rule is applied separately, see {@link #isLibraryFileName(String)}). */
  public static final Pattern LIBRARY_FILE = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$");

  private Names() {}

  public static boolean isWidgetName(String s) {
    return matches(WIDGET_NAME, s);
  }

  public static boolean isViewName(String s) {
    return matches(VIEW_NAME, s);
  }

  /**
   * The problem of a name for a new view (pattern or reserved name), or null when it is acceptable. Existing views
   * are read by any name that matches the pattern.
   */
  public static String newViewNameProblem(String s) {
    if (!isViewName(s)) {
      return "must match " + VIEW_NAME.pattern();
    }
    if (RESERVED_VIEW_NAMES.contains(s)) {
      return "is reserved (the names menus, new, run, localization, themes and states are used in view addresses)";
    }
    return null;
  }

  /** The problem of a name for a new menu (pattern or reserved name), or null when it is acceptable. */
  public static String newMenuNameProblem(String s) {
    if (!isMenuName(s)) {
      return "must match " + MENU_NAME.pattern();
    }
    if (RESERVED_MENU_NAMES.contains(s)) {
      return "is reserved (the name new is used in menu addresses)";
    }
    return null;
  }

  /** The problem of a name for a new theme (pattern or reserved name), or null when it is acceptable. */
  public static String newThemeNameProblem(String s) {
    return newNameProblem(s, RESERVED_THEME_NAMES, "theme");
  }

  /** The problem of a name for a new state definition (pattern or reserved name), or null when it is acceptable. */
  public static String newStateNameProblem(String s) {
    return newNameProblem(s, RESERVED_STATE_NAMES, "state definition");
  }

  private static String newNameProblem(String s, Set<String> reserved, String what) {
    if (!matches(WIDGET_NAME, s)) {
      return "must match " + WIDGET_NAME.pattern();
    }
    if (reserved.contains(s)) {
      return "is reserved (the name new is used in " + what + " addresses)";
    }
    return null;
  }

  /** Theme and state definition names: the same rule as view names. */
  public static boolean isThemeOrStateName(String s) {
    return matches(WIDGET_NAME, s);
  }

  public static boolean isMenuName(String s) {
    return matches(MENU_NAME, s);
  }

  public static boolean isMenuItemId(String s) {
    return matches(MENU_ITEM_ID, s);
  }

  public static boolean isNodeId(String s) {
    return matches(NODE_ID, s);
  }

  public static boolean isPropertyName(String s) {
    return matches(PROPERTY_NAME, s);
  }

  public static boolean isEventName(String s) {
    return matches(EVENT_NAME, s);
  }

  public static boolean isDataSourceKey(String s) {
    return matches(DATA_SOURCE_KEY, s);
  }

  public static boolean isServiceName(String s) {
    return matches(SERVICE_NAME, s);
  }

  public static boolean isParameterName(String s) {
    return matches(PARAMETER_NAME, s);
  }

  public static boolean isIcon(String s) {
    return matches(ICON, s);
  }

  public static boolean isPackageName(String s) {
    return matches(PACKAGE_NAME, s);
  }

  /**
   * True for a valid library version. Besides the pattern, the length is limited to {@value #VERSION_MAX_LENGTH}
   * characters, because the pattern allows numeric parts of any length.
   */
  public static boolean isVersion(String s) {
    return s != null && s.length() <= VERSION_MAX_LENGTH && matches(VERSION, s);
  }

  /**
   * True for a valid library file name: the pattern, no {@code ..} anywhere, and an extension {@code .js},
   * {@code .mjs} or {@code .css} (lower case). Whether the extension fits the format is checked by
   * {@link LibraryFiles#extensionMatches(String, LibraryFiles.Format)}.
   */
  public static boolean isLibraryFileName(String s) {
    return matches(LIBRARY_FILE, s)
        && !s.contains("..")
        && (s.endsWith(".js") || s.endsWith(".mjs") || s.endsWith(".css"));
  }

  private static boolean matches(Pattern p, String s) {
    return s != null && p.matcher(s).matches();
  }
}
