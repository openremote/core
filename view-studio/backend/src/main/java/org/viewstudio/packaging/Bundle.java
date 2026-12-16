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

import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.List;
import java.util.Objects;
import java.util.SortedMap;

/**
 * The content of a bundle (docs/packaging.md, "Bundle format"), as written by {@link BundleWriter} and read back by
 * {@link BundleReader}. Objects are identified by name only; nothing here names a realm, a user, an id or a server.
 *
 * @param createdAt ISO-8601 instant of the export
 * @param roots the objects the export started from
 * @param views {@code views/<name>.json} documents
 * @param menus {@code menus/<name>.json} documents
 * @param themes {@code themes/<name>.json} documents
 * @param states {@code states/<name>.json} documents
 * @param localization locale to {@code {"<key>": "<text>"}}
 * @param requires {@code requires} of {@code bundle.json} (for information; an importer recomputes it)
 */
public record Bundle(
    String createdAt,
    Generator generator,
    List<DependencyScanner.Root> roots,
    List<Library> libraries,
    List<Widget> widgets,
    List<Document> views,
    List<Document> menus,
    List<Document> themes,
    List<Document> states,
    SortedMap<String, ObjectNode> localization,
    ObjectNode requires) {

  public static final String FORMAT = "view-studio-bundle";
  public static final int FORMAT_VERSION = 1;
  public static final String MANIFEST = "bundle.json";

  /** Item kinds of {@code bundle.json}. */
  public static final String VIEW = "view";
  public static final String MENU = "menu";
  public static final String WIDGET = "widget";
  public static final String LIBRARY = "library";
  public static final String THEME = "theme";
  public static final String STATE = "state";
  public static final String LOCALIZATION = "localization";

  public Bundle {
    Objects.requireNonNull(generator, "generator");
    roots = List.copyOf(roots);
    libraries = List.copyOf(libraries);
    widgets = List.copyOf(widgets);
    views = List.copyOf(views);
    menus = List.copyOf(menus);
    themes = List.copyOf(themes);
    states = List.copyOf(states);
    Objects.requireNonNull(localization, "localization");
    Objects.requireNonNull(requires, "requires");
  }

  /** {@code generator} of {@code bundle.json}. */
  public record Generator(String name, String version, int schemaVersion) {}

  /** A JSON document of a view, menu, theme or state; {@code name} is the object name. */
  public record Document(String name, ObjectNode body) {}

  /** A widget: the published side. {@code version} is the source version (information only). */
  public record Widget(String name, int version, ObjectNode manifest, String code, String css) {}

  /** A library file with its metadata. */
  public record Library(
      String packageName, String version, String format, String entryFile, String contentType, byte[] content) {

    /** {@code package@version}. */
    public String key() {
      return packageName + "@" + version;
    }
  }
}
