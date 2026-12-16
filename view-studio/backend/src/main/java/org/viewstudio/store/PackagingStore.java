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

package org.viewstudio.store;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.UUID;
import org.viewstudio.api.Json;

/**
 * Reads for the dependency scan, the usage search and the bundles (docs/packaging.md, "References", "Export" and "Import"). Every statement filters
 * on {@code realm = ?}. Each read takes two optional filters:
 *
 * <ul>
 *   <li>{@code names}: only the rows with these names (bound as one JSON array of strings); null = every row;
 *   <li>{@code needle}: a database pre-filter for the usage search: only rows whose stored JSON text (or display
 *       text) contains the needle, or whose layout or theme has the given name (views). It may over-match; the caller
 *       confirms every candidate with {@code DependencyScanner}. It cannot under-match: every reference the scanner
 *       finds is a JSON string (or a joined name) that contains the needle. Null = no pre-filter.
 * </ul>
 */
public final class PackagingStore {

  /** A view as the scanner reads it: layout and theme by name. */
  public record ViewScan(
      UUID id,
      String name,
      String displayName,
      String description,
      String viewType,
      String status,
      int version,
      int revision,
      boolean useLayoutTheme,
      String layoutName,
      String themeName,
      JsonNode parameters,
      JsonNode content) {}

  /** A menu as the scanner reads it. */
  public record MenuScan(UUID id, String name, String label, JsonNode items) {}

  /** A state definition as the scanner reads it. */
  public record StateScan(UUID id, String name, String displayName, JsonNode rules) {}

  /** A widget as the scanner reads it: the effective manifest (published, or the draft before the first publish). */
  public record WidgetScan(
      UUID id,
      String name,
      String displayName,
      boolean builtin,
      boolean isContainer,
      int version,
      String status,
      int revision,
      List<String> dependencies,
      JsonNode manifest) {}

  /**
   * A user widget with its effective code (published, or the draft before the first publish) and manifest, for the
   * localization keys of widget code.
   */
  public record WidgetCodeScan(
      UUID id, String name, String displayName, int version, String status, JsonNode manifest, String code) {}

  static final String VIEWS =
      """
      SELECT v.id, v.name, v.display_name, v.description, v.view_type, v.status, v.version, v.revision,
             v.use_layout_theme, l.name AS layout_name, t.name AS theme_name,
             v.parameters_json::text AS parameters_json, v.content_json::text AS content_json
        FROM view_studio.views v
        LEFT JOIN view_studio.views l ON l.id = v.layout_view_id AND l.realm = v.realm
        LEFT JOIN view_studio.themes t ON t.id = v.theme_id AND t.realm = v.realm
       WHERE v.realm = ?
         AND (?::text IS NULL OR v.name IN (SELECT jsonb_array_elements_text(?::jsonb)))
         AND (?::text IS NULL OR strpos(v.content_json::text, ?) > 0 OR strpos(v.display_name, ?) > 0
              OR l.name = ? OR t.name = ?)
       ORDER BY v.name COLLATE "C"
      """;

  static final String MENUS =
      """
      SELECT id, name, label, items_json::text AS items_json
        FROM view_studio.menus
       WHERE realm = ?
         AND (?::text IS NULL OR name IN (SELECT jsonb_array_elements_text(?::jsonb)))
         AND (?::text IS NULL OR strpos(items_json::text, ?) > 0 OR strpos(COALESCE(label, ''), ?) > 0)
       ORDER BY name COLLATE "C"
      """;

  static final String STATES =
      """
      SELECT id, name, display_name, rules_json::text AS rules_json
        FROM view_studio.state_definitions
       WHERE realm = ?
         AND (?::text IS NULL OR name IN (SELECT jsonb_array_elements_text(?::jsonb)))
         AND (?::text IS NULL OR strpos(rules_json::text, ?) > 0 OR strpos(display_name, ?) > 0)
       ORDER BY name COLLATE "C"
      """;

  /** Widgets; the needle here is a {@code package@version} that {@code dependencies_json} must contain. */
  static final String WIDGETS =
      """
      SELECT id, name, display_name, is_builtin, is_container, version, status, revision,
             dependencies_json::text AS dependencies_json, manifest_json::text AS manifest_json
        FROM view_studio.widgets
       WHERE realm = ?
         AND (?::text IS NULL OR name IN (SELECT jsonb_array_elements_text(?::jsonb)))
         AND (?::text IS NULL OR dependencies_json @> jsonb_build_array(?::text))
       ORDER BY name COLLATE "C"
      """;

  /**
   * User widgets (never built-ins) with their effective code. {@code names}: only these (null = all). {@code key}: a
   * pre-filter for the usage search of a localization key: only widgets whose code contains the key's text or whose
   * manifest has {@code localizationKeys} (it may over-match; a key written with escape sequences in a literal is
   * missed by it, as by no other reference). Null = no pre-filter.
   */
  static final String WIDGET_CODE =
      """
      SELECT id, name, display_name, version, status, manifest_json::text AS manifest_json,
             CASE WHEN version > 0 THEN published_code ELSE draft_code END AS code
        FROM view_studio.widgets
       WHERE realm = ? AND NOT is_builtin
         AND (?::text IS NULL OR name IN (SELECT jsonb_array_elements_text(?::jsonb)))
         AND (?::text IS NULL
              OR strpos(COALESCE(CASE WHEN version > 0 THEN published_code ELSE draft_code END, ''), ?) > 0
              OR manifest_json -> 'localizationKeys' IS NOT NULL)
       ORDER BY name COLLATE "C"
      """;

  public List<WidgetCodeScan> widgetCode(Connection c, String realm, Collection<String> names, String key)
      throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(WIDGET_CODE)) {
      ps.setString(1, realm);
      bindNames(ps, 2, names);
      Sql.setString(ps, 4, key);
      Sql.setString(ps, 5, key);
      List<WidgetCodeScan> out = new ArrayList<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(
              new WidgetCodeScan(
                  Sql.uuid(rs, "id"),
                  rs.getString("name"),
                  rs.getString("display_name"),
                  rs.getInt("version"),
                  rs.getString("status"),
                  Json.parseStored(rs.getString("manifest_json")),
                  rs.getString("code")));
        }
      }
      return out;
    }
  }

  public List<ViewScan> views(Connection c, String realm, Collection<String> names, String needle, String joinedName)
      throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(VIEWS)) {
      ps.setString(1, realm);
      bindNames(ps, 2, names);
      Sql.setString(ps, 4, needle);
      Sql.setString(ps, 5, needle);
      Sql.setString(ps, 6, needle);
      Sql.setString(ps, 7, joinedName);
      Sql.setString(ps, 8, joinedName);
      List<ViewScan> out = new ArrayList<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(
              new ViewScan(
                  Sql.uuid(rs, "id"),
                  rs.getString("name"),
                  rs.getString("display_name"),
                  rs.getString("description"),
                  rs.getString("view_type"),
                  rs.getString("status"),
                  rs.getInt("version"),
                  rs.getInt("revision"),
                  rs.getBoolean("use_layout_theme"),
                  rs.getString("layout_name"),
                  rs.getString("theme_name"),
                  Json.parseStored(rs.getString("parameters_json")),
                  Json.parseStored(rs.getString("content_json"))));
        }
      }
      return out;
    }
  }

  public List<MenuScan> menus(Connection c, String realm, Collection<String> names, String needle)
      throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(MENUS)) {
      ps.setString(1, realm);
      bindNames(ps, 2, names);
      Sql.setString(ps, 4, needle);
      Sql.setString(ps, 5, needle);
      Sql.setString(ps, 6, needle);
      List<MenuScan> out = new ArrayList<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(
              new MenuScan(
                  Sql.uuid(rs, "id"),
                  rs.getString("name"),
                  rs.getString("label"),
                  Json.parseStored(rs.getString("items_json"))));
        }
      }
      return out;
    }
  }

  public List<StateScan> states(Connection c, String realm, Collection<String> names, String needle)
      throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(STATES)) {
      ps.setString(1, realm);
      bindNames(ps, 2, names);
      Sql.setString(ps, 4, needle);
      Sql.setString(ps, 5, needle);
      Sql.setString(ps, 6, needle);
      List<StateScan> out = new ArrayList<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(
              new StateScan(
                  Sql.uuid(rs, "id"),
                  rs.getString("name"),
                  rs.getString("display_name"),
                  Json.parseStored(rs.getString("rules_json"))));
        }
      }
      return out;
    }
  }

  /**
   * Widgets by name (null = all) and, when {@code dependency} is not null, only those whose dependencies list it.
   */
  public List<WidgetScan> widgets(Connection c, String realm, Collection<String> names, String dependency)
      throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(WIDGETS)) {
      ps.setString(1, realm);
      bindNames(ps, 2, names);
      Sql.setString(ps, 4, dependency);
      Sql.setString(ps, 5, dependency);
      List<WidgetScan> out = new ArrayList<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          List<String> deps = new ArrayList<>();
          JsonNode d = Json.parseStored(rs.getString("dependencies_json"));
          if (d != null && d.isArray()) {
            d.forEach(x -> deps.add(x.asText()));
          }
          out.add(
              new WidgetScan(
                  Sql.uuid(rs, "id"),
                  rs.getString("name"),
                  rs.getString("display_name"),
                  rs.getBoolean("is_builtin"),
                  rs.getBoolean("is_container"),
                  rs.getInt("version"),
                  rs.getString("status"),
                  rs.getInt("revision"),
                  List.copyOf(deps),
                  Json.parseStored(rs.getString("manifest_json"))));
        }
      }
      return out;
    }
  }

  /** Binds the optional name filter at {@code index} and {@code index + 1}. */
  private static void bindNames(PreparedStatement ps, int index, Collection<String> names) throws SQLException {
    String array = null;
    if (names != null) {
      ArrayNode a = Json.newArray();
      names.forEach(a::add);
      array = Json.write(a);
    }
    Sql.setString(ps, index, array);
    Sql.setString(ps, index + 1, array);
  }
}
