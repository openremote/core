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
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;

/**
 * Plain JDBC access to {@code view_studio.localization_tables} (docs/presentation.md, "Layers and lookup"). There is one table per realm:
 * the column {@code name} always holds {@link #TABLE}. Every statement filters on {@code realm} and the table name.
 * Lists never read {@code tokens_json} (the key count is computed by the database). Every write takes the realm's
 * localization lock ({@link Sql.Lock#LOCALIZATION}) first, so that create, replace and delete of a row are serialised
 * per realm and the revision decisions of the caller hold.
 */
public final class LocalizationStore {

  /** The value of {@code name} for the realm's one table. */
  public static final String TABLE = "main";

  /** One locale row. {@code tokens} is null when it was not read (lists). */
  public record LocaleRow(
      UUID id,
      String locale,
      int keyCount,
      int revision,
      Instant createdAt,
      Instant updatedAt,
      String createdBy,
      String updatedBy,
      JsonNode tokens) {}

  private static final String COLUMNS =
      """
      id, locale, jsonb_array_length(jsonb_path_query_array(tokens_json, '$.keyvalue()')) AS key_count, revision,
      created_at, updated_at, created_by, updated_by""";

  static final String LIST =
      "SELECT "
          + COLUMNS
          + """
           FROM view_studio.localization_tables
          WHERE realm = ? AND name = ?
          ORDER BY locale COLLATE "C"
          """;

  static final String FIND =
      "SELECT "
          + COLUMNS
          + """
          ,
                 tokens_json::text AS tokens_json
            FROM view_studio.localization_tables
           WHERE realm = ? AND name = ? AND locale = ?
          """;

  /** The locales are bound as one JSON array of strings. */
  static final String FIND_MANY =
      "SELECT "
          + COLUMNS
          + """
          ,
                 tokens_json::text AS tokens_json
            FROM view_studio.localization_tables
           WHERE realm = ? AND name = ? AND locale IN (SELECT jsonb_array_elements_text(?::jsonb))
          """;

  static final String LOCALES =
      """
      SELECT locale
        FROM view_studio.localization_tables
       WHERE realm = ? AND name = ?
       ORDER BY locale COLLATE "C"
      """;

  static final String COUNT = "SELECT count(*) FROM view_studio.localization_tables WHERE realm = ? AND name = ?";

  static final String INSERT =
      """
      INSERT INTO view_studio.localization_tables
        (id, realm, name, locale, tokens_json, revision, created_at, updated_at, created_by, updated_by)
      VALUES (?, ?, ?, ?, ?::jsonb, 1, now(), now(), ?, ?)
      """;

  static final String UPDATE =
      """
      UPDATE view_studio.localization_tables
         SET tokens_json = ?::jsonb,
             revision = revision + 1, updated_at = now(), updated_by = ?
       WHERE realm = ? AND name = ? AND locale = ? AND revision = ?
      """;

  static final String DELETE =
      "DELETE FROM view_studio.localization_tables WHERE realm = ? AND name = ? AND locale = ? AND revision = ?";

  /** Every row of the realm without tokens, ordered by locale. */
  public List<LocaleRow> list(Connection c, String realm) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(LIST)) {
      ps.setString(1, realm);
      ps.setString(2, TABLE);
      List<LocaleRow> out = new ArrayList<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(row(rs, false));
        }
      }
      return out;
    }
  }

  /** One row with its tokens. */
  public Optional<LocaleRow> find(Connection c, String realm, String locale) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(FIND)) {
      ps.setString(1, realm);
      ps.setString(2, TABLE);
      ps.setString(3, locale);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() ? Optional.of(row(rs, true)) : Optional.empty();
      }
    }
  }

  /** The rows of the given locales that exist, with their tokens. */
  public List<LocaleRow> findMany(Connection c, String realm, Collection<String> locales) throws SQLException {
    List<LocaleRow> out = new ArrayList<>();
    if (locales.isEmpty()) {
      return out;
    }
    ArrayNode array = Json.newArray();
    locales.forEach(array::add);
    try (PreparedStatement ps = c.prepareStatement(FIND_MANY)) {
      ps.setString(1, realm);
      ps.setString(2, TABLE);
      ps.setString(3, Json.write(array));
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(row(rs, true));
        }
      }
    }
    return out;
  }

  /** The ids of every row of the realm, ordered. */
  public List<String> locales(Connection c, String realm) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(LOCALES)) {
      ps.setString(1, realm);
      ps.setString(2, TABLE);
      List<String> out = new ArrayList<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(rs.getString(1));
        }
      }
      return out;
    }
  }

  /** Takes the realm's localization lock (transaction scoped). Every write calls it before reading the row. */
  public void lock(Connection c, String realm) throws SQLException {
    Sql.lock(c, Sql.Lock.LOCALIZATION, realm);
  }

  /**
   * Inserts a row (revision 1). The caller holds the lock and has found no row of that locale. 413
   * {@code TOO_LARGE} when the realm already holds {@link Limits#LOCALES_PER_REALM} rows.
   */
  public void insert(Connection c, String realm, String locale, JsonNode tokens, String user) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(COUNT)) {
      ps.setString(1, realm);
      ps.setString(2, TABLE);
      try (ResultSet rs = ps.executeQuery()) {
        rs.next();
        if (rs.getInt(1) >= Limits.LOCALES_PER_REALM) {
          throw ApiException.tooLarge(
              "Locale limit of the realm reached",
              List.of(
                  new ApiException.Detail(
                      "locale", "a realm holds at most " + Limits.LOCALES_PER_REALM + " locales")));
        }
      }
    }
    try (PreparedStatement ps = c.prepareStatement(INSERT)) {
      ps.setObject(1, UUID.randomUUID());
      ps.setString(2, realm);
      ps.setString(3, TABLE);
      ps.setString(4, locale);
      ps.setString(5, Json.write(tokens));
      Sql.setString(ps, 6, user);
      Sql.setString(ps, 7, user);
      ps.executeUpdate();
    }
  }

  /** Replaces the tokens if the stored revision is {@code expectedRevision}; otherwise 404 or 409. */
  public void update(Connection c, String realm, String locale, int expectedRevision, JsonNode tokens, String user)
      throws SQLException {
    int rows;
    try (PreparedStatement ps = c.prepareStatement(UPDATE)) {
      ps.setString(1, Json.write(tokens));
      Sql.setString(ps, 2, user);
      ps.setString(3, realm);
      ps.setString(4, TABLE);
      ps.setString(5, locale);
      ps.setInt(6, expectedRevision);
      rows = ps.executeUpdate();
    }
    if (rows == 0) {
      throw zeroRows(c, realm, locale);
    }
  }

  /** Deletes the row if the stored revision is {@code expectedRevision}; otherwise 404 or 409. */
  public void delete(Connection c, String realm, String locale, int expectedRevision) throws SQLException {
    int rows;
    try (PreparedStatement ps = c.prepareStatement(DELETE)) {
      ps.setString(1, realm);
      ps.setString(2, TABLE);
      ps.setString(3, locale);
      ps.setInt(4, expectedRevision);
      rows = ps.executeUpdate();
    }
    if (rows == 0) {
      throw zeroRows(c, realm, locale);
    }
  }

  private ApiException zeroRows(Connection c, String realm, String locale) throws SQLException {
    Optional<LocaleRow> cur = find(c, realm, locale);
    return cur.isPresent() ? Stale.conflict(cur.get().revision()) : ApiException.notFound("Locale not found");
  }

  private static LocaleRow row(ResultSet rs, boolean withTokens) throws SQLException {
    return new LocaleRow(
        Sql.uuid(rs, "id"),
        rs.getString("locale"),
        rs.getInt("key_count"),
        rs.getInt("revision"),
        Sql.instant(rs, "created_at"),
        Sql.instant(rs, "updated_at"),
        rs.getString("created_by"),
        rs.getString("updated_by"),
        withTokens ? Json.parseStored(rs.getString("tokens_json")) : null);
  }
}
