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
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.UUID;
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;

/**
 * Plain JDBC access to {@code view_studio.themes} (docs/presentation.md, "Themes"). Every statement filters on {@code realm}.
 * Lists never read {@code tokens_json} (the token count and the number of views that use a theme are computed by
 * the database).
 *
 * <p>Every write takes the realm's theme lock ({@link Sql.Lock#THEMES}) first: it serialises the count quota, the rule
 * "at most one default theme per realm" (backed by the partial unique index of V002) and the in-use check of a delete.
 * A view save that names a theme reads the theme row {@code FOR SHARE} ({@link #existsForShare}), so a concurrent
 * delete either waits for the save or is seen by it.
 */
public final class ThemeStore {

  /** One theme. {@code tokens} is null when it was not read (lists); {@code usedBy} is only read by lists. */
  public record ThemeRow(
      UUID id,
      String realm,
      String name,
      String displayName,
      String description,
      boolean isDefault,
      int tokenCount,
      Integer usedBy,
      int revision,
      Instant createdAt,
      Instant updatedAt,
      String createdBy,
      String updatedBy,
      JsonNode tokens) {}

  /** A theme to insert (revision 1). */
  public record NewTheme(
      UUID id,
      String realm,
      String name,
      String displayName,
      String description,
      boolean isDefault,
      JsonNode tokens,
      String user) {}

  /** An update: the complete new values. */
  public record ThemeChange(
      String displayName, String description, boolean isDefault, JsonNode tokens, String user) {}

  /** A view that uses a theme. */
  public record ThemeUser(UUID id, String name, String displayName) {}

  private static final String COLUMNS =
      """
      t.id, t.realm, t.name, t.display_name, t.description, t.is_default,
      jsonb_array_length(jsonb_path_query_array(t.tokens_json, '$.keyvalue()')) AS token_count, t.revision,
      t.created_at, t.updated_at, t.created_by, t.updated_by""";

  static final String LIST =
      "SELECT "
          + COLUMNS
          + """
          ,
                 (SELECT count(*) FROM view_studio.views v WHERE v.realm = t.realm AND v.theme_id = t.id) AS used_by
            FROM view_studio.themes t
           WHERE t.realm = ?
             AND (?::text IS NULL OR t.name ILIKE ? ESCAPE '\\' OR t.display_name ILIKE ? ESCAPE '\\')
           ORDER BY t.name COLLATE "C"
          """;

  static final String FIND =
      "SELECT "
          + COLUMNS
          + """
          ,
                 t.tokens_json::text AS tokens_json
            FROM view_studio.themes t
           WHERE t.id = ? AND t.realm = ?
          """;

  static final String FIND_BY_NAME =
      "SELECT "
          + COLUMNS
          + """
          ,
                 t.tokens_json::text AS tokens_json
            FROM view_studio.themes t
           WHERE t.realm = ? AND t.name = ?
          """;

  static final String FIND_DEFAULT =
      "SELECT "
          + COLUMNS
          + """
          ,
                 t.tokens_json::text AS tokens_json
            FROM view_studio.themes t
           WHERE t.realm = ? AND t.is_default
          """;

  static final String EXISTS_FOR_SHARE = "SELECT id FROM view_studio.themes WHERE id = ? AND realm = ? FOR SHARE";

  static final String REVISION_FOR_UPDATE =
      "SELECT revision FROM view_studio.themes WHERE id = ? AND realm = ? FOR UPDATE";

  static final String STATE = "SELECT revision FROM view_studio.themes WHERE id = ? AND realm = ?";

  static final String COUNT = "SELECT count(*) FROM view_studio.themes WHERE realm = ?";

  static final String USERS =
      """
      SELECT id, name, display_name
        FROM view_studio.views
       WHERE realm = ? AND theme_id = ?
       ORDER BY name COLLATE "C"
      """;

  static final String INSERT =
      """
      INSERT INTO view_studio.themes
        (id, realm, name, display_name, description, is_default, tokens_json, revision, created_at, updated_at,
         created_by, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?::jsonb, 1, now(), now(), ?, ?)
      """;

  static final String UPDATE =
      """
      UPDATE view_studio.themes
         SET display_name = ?,
             description = ?,
             is_default = ?,
             tokens_json = ?::jsonb,
             revision = revision + 1, updated_at = now(), updated_by = ?
       WHERE id = ? AND realm = ? AND revision = ?
      """;

  /** Clears the default flag of every other theme of the realm (each of them is changed: revision + 1). */
  static final String CLEAR_DEFAULT =
      """
      UPDATE view_studio.themes
         SET is_default = FALSE,
             revision = revision + 1, updated_at = now(), updated_by = ?
       WHERE realm = ? AND is_default AND id <> ?
      """;

  static final String DELETE = "DELETE FROM view_studio.themes WHERE id = ? AND realm = ? AND revision = ?";

  /**
   * Themes of the realm without tokens, ordered by name.
   *
   * @param likePattern an escaped {@code ILIKE} pattern (escape character backslash) or null
   */
  public List<ThemeRow> list(Connection c, String realm, String likePattern) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(LIST)) {
      ps.setString(1, realm);
      Sql.setString(ps, 2, likePattern);
      Sql.setString(ps, 3, likePattern);
      Sql.setString(ps, 4, likePattern);
      List<ThemeRow> out = new ArrayList<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(row(rs, true, false));
        }
      }
      return out;
    }
  }

  public Optional<ThemeRow> find(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(FIND)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      return one(ps);
    }
  }

  public Optional<ThemeRow> findByName(Connection c, String realm, String name) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(FIND_BY_NAME)) {
      ps.setString(1, realm);
      ps.setString(2, name);
      return one(ps);
    }
  }

  /** The realm's default theme, if any. */
  public Optional<ThemeRow> findDefault(Connection c, String realm) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(FIND_DEFAULT)) {
      ps.setString(1, realm);
      return one(ps);
    }
  }

  /**
   * True if the theme exists in the realm; the row is then locked {@code FOR SHARE} until the end of the transaction
   * (a view save that names the theme).
   */
  public boolean existsForShare(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(EXISTS_FOR_SHARE)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next();
      }
    }
  }

  /** The current revision with the row locked {@code FOR UPDATE}, or empty when there is no such theme. */
  public OptionalInt revisionForUpdate(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(REVISION_FOR_UPDATE)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() ? OptionalInt.of(rs.getInt(1)) : OptionalInt.empty();
      }
    }
  }

  /** The views of the realm that use the theme, ordered by name. */
  public List<ThemeUser> users(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(USERS)) {
      ps.setString(1, realm);
      ps.setObject(2, id);
      List<ThemeUser> out = new ArrayList<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(new ThemeUser(Sql.uuid(rs, "id"), rs.getString("name"), rs.getString("display_name")));
        }
      }
      return out;
    }
  }

  /** Takes the realm's theme lock (transaction scoped). Every theme write calls it first. */
  public void lock(Connection c, String realm) throws SQLException {
    Sql.lock(c, Sql.Lock.THEMES, realm);
  }

  /**
   * Inserts a theme: 413 {@code TOO_LARGE} when the realm already holds {@link Limits#THEMES_PER_REALM} themes, 409
   * {@code CONFLICT} (path {@code name}) for a duplicate name. A default theme clears the flag of the others first.
   */
  public void insert(Connection c, NewTheme t) throws SQLException {
    lock(c, t.realm());
    try (PreparedStatement ps = c.prepareStatement(COUNT)) {
      ps.setString(1, t.realm());
      try (ResultSet rs = ps.executeQuery()) {
        rs.next();
        if (rs.getInt(1) >= Limits.THEMES_PER_REALM) {
          throw ApiException.tooLarge(
              "Theme limit of the realm reached",
              List.of(
                  new ApiException.Detail("name", "a realm holds at most " + Limits.THEMES_PER_REALM + " themes")));
        }
      }
    }
    if (t.isDefault()) {
      clearDefault(c, t.realm(), t.id(), t.user());
    }
    try (PreparedStatement ps = c.prepareStatement(INSERT)) {
      ps.setObject(1, t.id());
      ps.setString(2, t.realm());
      ps.setString(3, t.name());
      ps.setString(4, t.displayName());
      Sql.setString(ps, 5, t.description());
      ps.setBoolean(6, t.isDefault());
      ps.setString(7, Json.write(t.tokens()));
      Sql.setString(ps, 8, t.user());
      Sql.setString(ps, 9, t.user());
      ps.executeUpdate();
    } catch (SQLException e) {
      if (Sql.isUniqueViolation(e)) {
        throw ApiException.conflict(
            "A theme with this name exists",
            List.of(new ApiException.Detail("name", "theme " + t.name() + " already exists in this realm")));
      }
      throw e;
    }
  }

  /**
   * Updates the theme if the stored revision is {@code expectedRevision}; otherwise 404 or 409. The caller holds the
   * theme lock. A default theme clears the flag of the others first.
   */
  public void update(Connection c, String realm, UUID id, int expectedRevision, ThemeChange t) throws SQLException {
    if (t.isDefault()) {
      clearDefault(c, realm, id, t.user());
    }
    int rows;
    try (PreparedStatement ps = c.prepareStatement(UPDATE)) {
      ps.setString(1, t.displayName());
      Sql.setString(ps, 2, t.description());
      ps.setBoolean(3, t.isDefault());
      ps.setString(4, Json.write(t.tokens()));
      Sql.setString(ps, 5, t.user());
      ps.setObject(6, id);
      ps.setString(7, realm);
      ps.setInt(8, expectedRevision);
      rows = ps.executeUpdate();
    }
    if (rows == 0) {
      throw zeroRows(c, realm, id);
    }
  }

  /** Deletes the theme if the stored revision is {@code expectedRevision}; views that use it fall back (SET NULL). */
  public void delete(Connection c, String realm, UUID id, int expectedRevision) throws SQLException {
    int rows;
    try (PreparedStatement ps = c.prepareStatement(DELETE)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      ps.setInt(3, expectedRevision);
      rows = ps.executeUpdate();
    }
    if (rows == 0) {
      throw zeroRows(c, realm, id);
    }
  }

  private static void clearDefault(Connection c, String realm, UUID keep, String user) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(CLEAR_DEFAULT)) {
      Sql.setString(ps, 1, user);
      ps.setString(2, realm);
      ps.setObject(3, keep);
      ps.executeUpdate();
    }
  }

  private static ApiException zeroRows(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(STATE)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() ? Stale.conflict(rs.getInt(1)) : ApiException.notFound("Theme not found");
      }
    }
  }

  private static Optional<ThemeRow> one(PreparedStatement ps) throws SQLException {
    try (ResultSet rs = ps.executeQuery()) {
      return rs.next() ? Optional.of(row(rs, false, true)) : Optional.empty();
    }
  }

  private static ThemeRow row(ResultSet rs, boolean withUsage, boolean withTokens) throws SQLException {
    return new ThemeRow(
        Sql.uuid(rs, "id"),
        rs.getString("realm"),
        rs.getString("name"),
        rs.getString("display_name"),
        rs.getString("description"),
        rs.getBoolean("is_default"),
        rs.getInt("token_count"),
        withUsage ? rs.getInt("used_by") : null,
        rs.getInt("revision"),
        Sql.instant(rs, "created_at"),
        Sql.instant(rs, "updated_at"),
        rs.getString("created_by"),
        rs.getString("updated_by"),
        withTokens ? Json.parseStored(rs.getString("tokens_json")) : null);
  }
}
