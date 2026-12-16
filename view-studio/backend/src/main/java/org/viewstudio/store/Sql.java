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
import java.sql.Types;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.UUID;

/**
 * Small JDBC helpers shared by the stores. Every statement of the stores is a constant text with {@code ?}
 * placeholders; values are bound through these helpers only.
 */
final class Sql {

  /**
   * First key of the transaction level advisory locks of the stores. The second key is
   * {@code realm.hashCode()}, so one realm's writers queue behind each other while other realms are not affected (a
   * hash collision only serialises two realms, it never lets two writers of one realm pass together). The two-key
   * space of {@code pg_advisory_xact_lock(int, int)} does not overlap with the one-key space used by the migrator.
   */
  enum Lock {
    /** Count quota of widgets. */
    WIDGETS(0x56530001),
    /** Count quota of views. */
    VIEWS(0x56530002),
    /** Byte quota of libraries and the consistency of library deletes with widget publishes. */
    LIBRARIES(0x56530003),
    /**
     * The built-in installer of a realm ({@code BuiltinWidgets.sync}): one installer per realm at a time, across
     * threads and Manager nodes. Always taken before {@link #LIBRARIES}, never after it.
     */
    BUILTINS(0x56530004),
    /**
     * Menu writes of a realm: the reference check of a menu delete serialises with the saves that could add a
     * reference to the menu (docs/navigation.md, "Menus").
     */
    MENUS(0x56530005),
    /** Localization writes of a realm (docs/presentation.md, "Layers and lookup"): create, replace, patch and delete of one locale row. */
    LOCALIZATION(0x56530006),
    /**
     * Theme writes of a realm (docs/presentation.md, "Themes"): the count quota, the single default theme and the in-use check of
     * a delete.
     */
    THEMES(0x56530007),
    /** State definition writes of a realm (docs/presentation.md, "State definitions"): the count quota. */
    STATES(0x56530008);

    final int key;

    Lock(int key) {
      this.key = key;
    }
  }

  private static final String LOCK = "SELECT pg_advisory_xact_lock(?, ?)";

  private Sql() {}

  /** Takes the transaction level advisory lock of {@code lock} for {@code realm} (released at commit or rollback). */
  static void lock(Connection c, Lock lock, String realm) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(LOCK)) {
      ps.setInt(1, lock.key);
      ps.setInt(2, realm.hashCode());
      ps.execute();
    }
  }

  static void setString(PreparedStatement ps, int index, String value) throws SQLException {
    if (value == null) {
      ps.setNull(index, Types.VARCHAR);
    } else {
      ps.setString(index, value);
    }
  }

  static void setUuid(PreparedStatement ps, int index, UUID value) throws SQLException {
    if (value == null) {
      ps.setNull(index, Types.OTHER);
    } else {
      ps.setObject(index, value);
    }
  }

  static UUID uuid(ResultSet rs, String column) throws SQLException {
    return rs.getObject(column, UUID.class);
  }

  static Instant instant(ResultSet rs, String column) throws SQLException {
    OffsetDateTime t = rs.getObject(column, OffsetDateTime.class);
    return t == null ? null : t.toInstant();
  }

  /** True if the SQLException is a unique constraint violation. */
  static boolean isUniqueViolation(SQLException e) {
    return "23505".equals(e.getSQLState());
  }
}
