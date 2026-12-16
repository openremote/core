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

/**
 * Plain JDBC access to {@code view_studio.widget_libraries}. Every statement filters on {@code realm}. Only
 * {@link #content} reads the {@code content} column. Libraries are immutable: there is no update.
 */
public final class LibraryStore {

  /** One library without its content. */
  public record LibraryRow(
      UUID id,
      String realm,
      String packageName,
      String version,
      String format,
      String entryFile,
      String contentType,
      String sha256,
      long sizeBytes,
      Instant createdAt,
      String createdBy) {}

  /** A library to insert. */
  public record NewLibrary(
      UUID id,
      String realm,
      String packageName,
      String version,
      String format,
      String entryFile,
      String contentType,
      String sha256,
      byte[] content,
      String user) {}

  private static final String COLUMNS =
      """
      id, realm, package_name, version, format, entry_file, content_type, sha256, size_bytes, created_at,
      created_by""";

  static final String LIST =
      "SELECT " + COLUMNS + " FROM view_studio.widget_libraries WHERE realm = ?";

  static final String FIND_BY_ID =
      "SELECT " + COLUMNS + " FROM view_studio.widget_libraries WHERE id = ? AND realm = ?";

  static final String FIND_BY_PACKAGE =
      "SELECT "
          + COLUMNS
          + " FROM view_studio.widget_libraries WHERE realm = ? AND package_name = ? AND version = ?";

  static final String CONTENT = "SELECT content FROM view_studio.widget_libraries WHERE id = ? AND realm = ?";

  static final String TOTAL_BYTES =
      "SELECT COALESCE(sum(size_bytes), 0) FROM view_studio.widget_libraries WHERE realm = ?";

  static final String INSERT =
      """
      INSERT INTO view_studio.widget_libraries
        (id, realm, package_name, version, format, entry_file, content_type, sha256, size_bytes, content, revision,
         created_at, updated_at, created_by, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, now(), now(), ?, ?)
      """;

  static final String DELETE = "DELETE FROM view_studio.widget_libraries WHERE id = ? AND realm = ?";

  /** All libraries of the realm, unordered (callers sort by the numeric version rule). */
  public List<LibraryRow> list(Connection c, String realm) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(LIST)) {
      ps.setString(1, realm);
      List<LibraryRow> out = new ArrayList<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(row(rs));
        }
      }
      return out;
    }
  }

  public Optional<LibraryRow> find(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(FIND_BY_ID)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() ? Optional.of(row(rs)) : Optional.empty();
      }
    }
  }

  public Optional<LibraryRow> find(Connection c, String realm, String packageName, String version)
      throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(FIND_BY_PACKAGE)) {
      ps.setString(1, realm);
      ps.setString(2, packageName);
      ps.setString(3, version);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() ? Optional.of(row(rs)) : Optional.empty();
      }
    }
  }

  /** The stored bytes of a library, or empty if it does not exist in the realm. */
  public Optional<byte[]> content(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(CONTENT)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() ? Optional.ofNullable(rs.getBytes(1)) : Optional.empty();
      }
    }
  }

  /** Sum of {@code size_bytes} of the realm's libraries. */
  public long totalBytes(Connection c, String realm) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(TOTAL_BYTES)) {
      ps.setString(1, realm);
      try (ResultSet rs = ps.executeQuery()) {
        rs.next();
        return rs.getLong(1);
      }
    }
  }

  /**
   * Inserts a library under the realm's library lock: 409 {@code CONFLICT} if {@code (package, version)} exists,
   * 413 {@code TOO_LARGE} if the realm quota ({@link Limits#LIBRARY_REALM_BYTES}) would be exceeded. Must run in the
   * transaction that holds {@code Sql.Lock.LIBRARIES} for the realm (taken here).
   */
  public void insert(Connection c, NewLibrary lib) throws SQLException {
    Sql.lock(c, Sql.Lock.LIBRARIES, lib.realm());
    if (find(c, lib.realm(), lib.packageName(), lib.version()).isPresent()) {
      throw duplicate(lib);
    }
    long total = totalBytes(c, lib.realm());
    if (total + lib.content().length > Limits.LIBRARY_REALM_BYTES) {
      throw ApiException.tooLarge(
          "Library quota of the realm exceeded",
          List.of(
              new ApiException.Detail(
                  "body",
                  "the realm stores " + total + " bytes of libraries; with this file it would exceed "
                      + Limits.LIBRARY_REALM_BYTES)));
    }
    try (PreparedStatement ps = c.prepareStatement(INSERT)) {
      ps.setObject(1, lib.id());
      ps.setString(2, lib.realm());
      ps.setString(3, lib.packageName());
      ps.setString(4, lib.version());
      ps.setString(5, lib.format());
      ps.setString(6, lib.entryFile());
      ps.setString(7, lib.contentType());
      ps.setString(8, lib.sha256());
      ps.setLong(9, lib.content().length);
      ps.setBytes(10, lib.content());
      Sql.setString(ps, 11, lib.user());
      Sql.setString(ps, 12, lib.user());
      ps.executeUpdate();
    } catch (SQLException e) {
      if (Sql.isUniqueViolation(e)) {
        throw duplicate(lib);
      }
      throw e;
    }
  }

  /** Takes the realm's library lock (used by widget publish and library delete to stay consistent). */
  public void lock(Connection c, String realm) throws SQLException {
    Sql.lock(c, Sql.Lock.LIBRARIES, realm);
  }

  public boolean delete(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(DELETE)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      return ps.executeUpdate() > 0;
    }
  }

  private static ApiException duplicate(NewLibrary lib) {
    return ApiException.conflict(
        "Library version exists",
        List.of(
            new ApiException.Detail(
                "version",
                lib.packageName() + "@" + lib.version()
                    + " already exists; versions are immutable (delete it first)")));
  }

  private static LibraryRow row(ResultSet rs) throws SQLException {
    return new LibraryRow(
        Sql.uuid(rs, "id"),
        rs.getString("realm"),
        rs.getString("package_name"),
        rs.getString("version"),
        rs.getString("format"),
        rs.getString("entry_file"),
        rs.getString("content_type"),
        rs.getString("sha256"),
        rs.getLong("size_bytes"),
        Sql.instant(rs, "created_at"),
        rs.getString("created_by"));
  }
}
