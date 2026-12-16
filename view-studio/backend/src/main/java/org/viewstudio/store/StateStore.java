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
import java.util.UUID;
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;

/**
 * Plain JDBC access to {@code view_studio.state_definitions} (docs/presentation.md, "State definitions"). Every statement filters on
 * {@code realm}. The summary list never reads {@code rules_json} (the rule count is computed by the database); the
 * full list ({@code GET /states?full=true}, the runtime's one call) does. Every write takes the realm's state lock
 * ({@link Sql.Lock#STATES}) first, for the count quota.
 */
public final class StateStore {

  /** One state definition. {@code rules} is null when it was not read (summary lists). */
  public record StateRow(
      UUID id,
      String realm,
      String name,
      String displayName,
      String description,
      String baseType,
      int ruleCount,
      int revision,
      Instant createdAt,
      Instant updatedAt,
      String createdBy,
      String updatedBy,
      JsonNode rules) {}

  /** A state definition to insert (revision 1). */
  public record NewState(
      UUID id,
      String realm,
      String name,
      String displayName,
      String description,
      String baseType,
      JsonNode rules,
      String user) {}

  /** An update: the complete new values. */
  public record StateChange(String displayName, String description, String baseType, JsonNode rules, String user) {}

  private static final String COLUMNS =
      """
      id, realm, name, display_name, description, base_type, jsonb_array_length(rules_json) AS rule_count, revision,
      created_at, updated_at, created_by, updated_by""";

  static final String LIST =
      "SELECT "
          + COLUMNS
          + """
           FROM view_studio.state_definitions
          WHERE realm = ?
            AND (?::text IS NULL OR name ILIKE ? ESCAPE '\\' OR display_name ILIKE ? ESCAPE '\\')
          ORDER BY name COLLATE "C"
          """;

  static final String LIST_FULL =
      "SELECT "
          + COLUMNS
          + """
          ,
                 rules_json::text AS rules_json
            FROM view_studio.state_definitions
           WHERE realm = ?
             AND (?::text IS NULL OR name ILIKE ? ESCAPE '\\' OR display_name ILIKE ? ESCAPE '\\')
           ORDER BY name COLLATE "C"
          """;

  static final String FIND =
      "SELECT "
          + COLUMNS
          + """
          ,
                 rules_json::text AS rules_json
            FROM view_studio.state_definitions
           WHERE id = ? AND realm = ?
          """;

  static final String FIND_BY_NAME =
      "SELECT "
          + COLUMNS
          + """
          ,
                 rules_json::text AS rules_json
            FROM view_studio.state_definitions
           WHERE realm = ? AND name = ?
          """;

  static final String STATE = "SELECT revision FROM view_studio.state_definitions WHERE id = ? AND realm = ?";

  static final String COUNT = "SELECT count(*) FROM view_studio.state_definitions WHERE realm = ?";

  static final String INSERT =
      """
      INSERT INTO view_studio.state_definitions
        (id, realm, name, display_name, description, base_type, rules_json, revision, created_at, updated_at,
         created_by, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?::jsonb, 1, now(), now(), ?, ?)
      """;

  static final String UPDATE =
      """
      UPDATE view_studio.state_definitions
         SET display_name = ?,
             description = ?,
             base_type = ?,
             rules_json = ?::jsonb,
             revision = revision + 1, updated_at = now(), updated_by = ?
       WHERE id = ? AND realm = ? AND revision = ?
      """;

  static final String DELETE =
      "DELETE FROM view_studio.state_definitions WHERE id = ? AND realm = ? AND revision = ?";

  /**
   * State definitions of the realm ordered by name; with {@code full} including their rules.
   *
   * @param likePattern an escaped {@code ILIKE} pattern (escape character backslash) or null
   */
  public List<StateRow> list(Connection c, String realm, String likePattern, boolean full) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(full ? LIST_FULL : LIST)) {
      ps.setString(1, realm);
      Sql.setString(ps, 2, likePattern);
      Sql.setString(ps, 3, likePattern);
      Sql.setString(ps, 4, likePattern);
      List<StateRow> out = new ArrayList<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(row(rs, full));
        }
      }
      return out;
    }
  }

  public Optional<StateRow> find(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(FIND)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() ? Optional.of(row(rs, true)) : Optional.empty();
      }
    }
  }

  public Optional<StateRow> findByName(Connection c, String realm, String name) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(FIND_BY_NAME)) {
      ps.setString(1, realm);
      ps.setString(2, name);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() ? Optional.of(row(rs, true)) : Optional.empty();
      }
    }
  }

  /** Takes the realm's state lock (transaction scoped). Every write calls it first. */
  public void lock(Connection c, String realm) throws SQLException {
    Sql.lock(c, Sql.Lock.STATES, realm);
  }

  /**
   * Inserts a state definition: 413 {@code TOO_LARGE} when the realm already holds {@link Limits#STATES_PER_REALM},
   * 409 {@code CONFLICT} (path {@code name}) for a duplicate name.
   */
  public void insert(Connection c, NewState s) throws SQLException {
    lock(c, s.realm());
    try (PreparedStatement ps = c.prepareStatement(COUNT)) {
      ps.setString(1, s.realm());
      try (ResultSet rs = ps.executeQuery()) {
        rs.next();
        if (rs.getInt(1) >= Limits.STATES_PER_REALM) {
          throw ApiException.tooLarge(
              "State definition limit of the realm reached",
              List.of(
                  new ApiException.Detail(
                      "name", "a realm holds at most " + Limits.STATES_PER_REALM + " state definitions")));
        }
      }
    }
    try (PreparedStatement ps = c.prepareStatement(INSERT)) {
      ps.setObject(1, s.id());
      ps.setString(2, s.realm());
      ps.setString(3, s.name());
      ps.setString(4, s.displayName());
      Sql.setString(ps, 5, s.description());
      ps.setString(6, s.baseType());
      ps.setString(7, Json.write(s.rules()));
      Sql.setString(ps, 8, s.user());
      Sql.setString(ps, 9, s.user());
      ps.executeUpdate();
    } catch (SQLException e) {
      if (Sql.isUniqueViolation(e)) {
        throw ApiException.conflict(
            "A state definition with this name exists",
            List.of(new ApiException.Detail("name", "state definition " + s.name() + " already exists in this realm")));
      }
      throw e;
    }
  }

  /** Updates the definition if the stored revision is {@code expectedRevision}; otherwise 404 or 409. */
  public void update(Connection c, String realm, UUID id, int expectedRevision, StateChange s) throws SQLException {
    lock(c, realm);
    int rows;
    try (PreparedStatement ps = c.prepareStatement(UPDATE)) {
      ps.setString(1, s.displayName());
      Sql.setString(ps, 2, s.description());
      ps.setString(3, s.baseType());
      ps.setString(4, Json.write(s.rules()));
      Sql.setString(ps, 5, s.user());
      ps.setObject(6, id);
      ps.setString(7, realm);
      ps.setInt(8, expectedRevision);
      rows = ps.executeUpdate();
    }
    if (rows == 0) {
      throw zeroRows(c, realm, id);
    }
  }

  /** Deletes the definition if the stored revision is {@code expectedRevision}; otherwise 404 or 409. */
  public void delete(Connection c, String realm, UUID id, int expectedRevision) throws SQLException {
    lock(c, realm);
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

  private static ApiException zeroRows(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(STATE)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() ? Stale.conflict(rs.getInt(1)) : ApiException.notFound("State definition not found");
      }
    }
  }

  private static StateRow row(ResultSet rs, boolean withRules) throws SQLException {
    return new StateRow(
        Sql.uuid(rs, "id"),
        rs.getString("realm"),
        rs.getString("name"),
        rs.getString("display_name"),
        rs.getString("description"),
        rs.getString("base_type"),
        rs.getInt("rule_count"),
        rs.getInt("revision"),
        Sql.instant(rs, "created_at"),
        Sql.instant(rs, "updated_at"),
        rs.getString("created_by"),
        rs.getString("updated_by"),
        withRules ? Json.parseStored(rs.getString("rules_json")) : null);
  }
}
