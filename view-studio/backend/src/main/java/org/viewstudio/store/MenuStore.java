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
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;

/**
 * Plain JDBC access to {@code view_studio.menus} (V001, no schema change). Every statement filters on
 * {@code realm}. Lists never read {@code items_json}. Every write takes the realm's menu lock ({@link Sql.Lock#MENUS})
 * first, so that the reference check of a delete cannot miss a reference saved at the same time.
 */
public final class MenuStore {

  /** One menu. {@code items} is null when it was not read (lists). {@code allowedRoles} is a JSON array. */
  public record MenuRow(
      UUID id,
      String realm,
      String name,
      String label,
      String icon,
      JsonNode allowedRoles,
      int revision,
      Instant createdAt,
      Instant updatedAt,
      String createdBy,
      String updatedBy,
      JsonNode items) {}

  /** A menu to insert (revision 1). */
  public record NewMenu(
      UUID id, String realm, String name, String label, String icon, JsonNode allowedRoles, JsonNode items,
      String user) {}

  /** An update: the complete new values. */
  public record MenuChange(String label, String icon, JsonNode allowedRoles, JsonNode items, String user) {}

  /** A menu whose items may name another menu (a candidate of the database pre-filter). */
  public record ReferenceCandidate(String name, JsonNode items) {}

  private static final String SUMMARY_COLUMNS =
      """
      id, realm, name, label, icon, allowed_roles::text AS allowed_roles, revision, created_at, updated_at,
      created_by, updated_by""";

  static final String LIST =
      "SELECT "
          + SUMMARY_COLUMNS
          + """
           FROM view_studio.menus
          WHERE realm = ?
            AND (?::text IS NULL OR name ILIKE ? ESCAPE '\\' OR label ILIKE ? ESCAPE '\\')
          ORDER BY name COLLATE "C"
          """;

  static final String FIND =
      "SELECT "
          + SUMMARY_COLUMNS
          + """
          ,
                 items_json::text AS items_json
            FROM view_studio.menus
           WHERE id = ? AND realm = ?
          """;

  static final String FIND_BY_NAME =
      "SELECT "
          + SUMMARY_COLUMNS
          + """
          ,
                 items_json::text AS items_json
            FROM view_studio.menus
           WHERE realm = ? AND name = ?
          """;

  /** The names are bound as one JSON array of strings (only {@code setString} is used for binding). */
  static final String FIND_BY_NAMES =
      "SELECT "
          + SUMMARY_COLUMNS
          + """
          ,
                 items_json::text AS items_json
            FROM view_studio.menus
           WHERE realm = ? AND name IN (SELECT jsonb_array_elements_text(?::jsonb))
          """;

  static final String STATE = "SELECT revision FROM view_studio.menus WHERE id = ? AND realm = ?";

  static final String INSERT =
      """
      INSERT INTO view_studio.menus
        (id, realm, name, label, icon, allowed_roles, items_json, revision, created_at, updated_at, created_by,
         updated_by)
      VALUES (?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, 1, now(), now(), ?, ?)
      """;

  static final String UPDATE =
      """
      UPDATE view_studio.menus
         SET label = ?,
             icon = ?,
             allowed_roles = ?::jsonb,
             items_json = ?::jsonb,
             revision = revision + 1, updated_at = now(), updated_by = ?
       WHERE id = ? AND realm = ? AND revision = ?
      """;

  static final String DELETE = "DELETE FROM view_studio.menus WHERE id = ? AND realm = ?";

  /**
   * Pre-filter of the delete check: other menus of the realm with an object anywhere in their items whose
   * {@code destination} is the name. It over-matches ({@code VIEW} items of a view with the same name); the caller
   * confirms each candidate by walking the {@code MENU} items in Java.
   */
  static final String REFERENCE_CANDIDATES =
      """
      SELECT name, items_json::text AS items_json
        FROM view_studio.menus
       WHERE realm = ? AND id <> ?
         AND jsonb_path_exists(items_json, '$.** ? (@.destination == $n)', jsonb_build_object('n', ?::text))
       ORDER BY name COLLATE "C"
      """;

  /**
   * Menus of the realm without items, ordered by name.
   *
   * @param likePattern an escaped {@code ILIKE} pattern (escape character backslash) or null
   */
  public List<MenuRow> list(Connection c, String realm, String likePattern) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(LIST)) {
      ps.setString(1, realm);
      Sql.setString(ps, 2, likePattern);
      Sql.setString(ps, 3, likePattern);
      Sql.setString(ps, 4, likePattern);
      List<MenuRow> out = new ArrayList<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(row(rs, false));
        }
      }
      return out;
    }
  }

  /** One menu with its items. */
  public Optional<MenuRow> find(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(FIND)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() ? Optional.of(row(rs, true)) : Optional.empty();
      }
    }
  }

  /** One menu with its items, by name. */
  public Optional<MenuRow> findByName(Connection c, String realm, String name) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(FIND_BY_NAME)) {
      ps.setString(1, realm);
      ps.setString(2, name);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() ? Optional.of(row(rs, true)) : Optional.empty();
      }
    }
  }

  /** The menus of the realm with one of the names, with their items (unknown names are simply missing). */
  public List<MenuRow> findByNames(Connection c, String realm, Collection<String> names) throws SQLException {
    List<MenuRow> out = new ArrayList<>();
    if (names.isEmpty()) {
      return out;
    }
    ArrayNode array = Json.newArray();
    names.forEach(array::add);
    try (PreparedStatement ps = c.prepareStatement(FIND_BY_NAMES)) {
      ps.setString(1, realm);
      ps.setString(2, Json.write(array));
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(row(rs, true));
        }
      }
    }
    return out;
  }

  /** Other menus of the realm that may reference {@code name} (see {@link #REFERENCE_CANDIDATES}). */
  public List<ReferenceCandidate> referenceCandidates(Connection c, String realm, UUID self, String name)
      throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(REFERENCE_CANDIDATES)) {
      ps.setString(1, realm);
      ps.setObject(2, self);
      ps.setString(3, name);
      List<ReferenceCandidate> out = new ArrayList<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(new ReferenceCandidate(rs.getString("name"), Json.parseStored(rs.getString("items_json"))));
        }
      }
      return out;
    }
  }

  /** Takes the realm's menu lock (transaction scoped). Every menu write calls it first. */
  public void lock(Connection c, String realm) throws SQLException {
    Sql.lock(c, Sql.Lock.MENUS, realm);
  }

  /** Inserts a new menu: 409 {@code CONFLICT} (path {@code name}) for a duplicate name. */
  public void insert(Connection c, NewMenu m) throws SQLException {
    lock(c, m.realm());
    try (PreparedStatement ps = c.prepareStatement(INSERT)) {
      ps.setObject(1, m.id());
      ps.setString(2, m.realm());
      ps.setString(3, m.name());
      Sql.setString(ps, 4, m.label());
      Sql.setString(ps, 5, m.icon());
      ps.setString(6, Json.write(m.allowedRoles()));
      ps.setString(7, Json.write(m.items()));
      Sql.setString(ps, 8, m.user());
      Sql.setString(ps, 9, m.user());
      ps.executeUpdate();
    } catch (SQLException e) {
      if (Sql.isUniqueViolation(e)) {
        throw ApiException.conflict(
            "A menu with this name exists",
            List.of(new ApiException.Detail("name", "menu " + m.name() + " already exists in this realm")));
      }
      throw e;
    }
  }

  /** Updates the menu if the stored revision is {@code expectedRevision}; otherwise 404 or 409. */
  public void update(Connection c, String realm, UUID id, int expectedRevision, MenuChange m) throws SQLException {
    lock(c, realm);
    int rows;
    try (PreparedStatement ps = c.prepareStatement(UPDATE)) {
      Sql.setString(ps, 1, m.label());
      Sql.setString(ps, 2, m.icon());
      ps.setString(3, Json.write(m.allowedRoles()));
      ps.setString(4, Json.write(m.items()));
      Sql.setString(ps, 5, m.user());
      ps.setObject(6, id);
      ps.setString(7, realm);
      ps.setInt(8, expectedRevision);
      rows = ps.executeUpdate();
    }
    if (rows == 0) {
      throw zeroRows(c, realm, id);
    }
  }

  /** Deletes the menu; the caller holds the menu lock and has made the reference check. */
  public boolean delete(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(DELETE)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      return ps.executeUpdate() > 0;
    }
  }

  private static ApiException zeroRows(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(STATE)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() ? Stale.conflict(rs.getInt(1)) : ApiException.notFound("Menu not found");
      }
    }
  }

  private static MenuRow row(ResultSet rs, boolean withItems) throws SQLException {
    JsonNode roles = Json.parseStored(rs.getString("allowed_roles"));
    return new MenuRow(
        Sql.uuid(rs, "id"),
        rs.getString("realm"),
        rs.getString("name"),
        rs.getString("label"),
        rs.getString("icon"),
        roles == null ? Json.newArray() : roles,
        rs.getInt("revision"),
        Sql.instant(rs, "created_at"),
        Sql.instant(rs, "updated_at"),
        rs.getString("created_by"),
        rs.getString("updated_by"),
        withItems ? Json.parseStored(rs.getString("items_json")) : null);
  }
}
