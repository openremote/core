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

package org.viewstudio.db;

import java.sql.SQLException;

/**
 * Unchecked wrapper of a {@link SQLException}. Keeps the SQLState so that callers can react to specific database
 * errors, for example a unique violation ({@value #UNIQUE_VIOLATION}) that becomes 409 {@code CONFLICT}.
 */
public final class DbException extends RuntimeException {

  private static final long serialVersionUID = 1L;

  /** PostgreSQL SQLState of a unique constraint violation. */
  public static final String UNIQUE_VIOLATION = "23505";

  /** PostgreSQL SQLState of a foreign key violation. */
  public static final String FOREIGN_KEY_VIOLATION = "23503";

  /** PostgreSQL SQLState of a check constraint violation. */
  public static final String CHECK_VIOLATION = "23514";

  private final String sqlState;

  public DbException(String message, SQLException cause) {
    super(message, cause);
    this.sqlState = cause == null ? null : cause.getSQLState();
  }

  public DbException(String message, String sqlState, Throwable cause) {
    super(message, cause);
    this.sqlState = sqlState;
  }

  /** The SQLState of the underlying error, or null if unknown. */
  public String getSqlState() {
    return sqlState;
  }

  public boolean isUniqueViolation() {
    return UNIQUE_VIOLATION.equals(sqlState);
  }

  public boolean isForeignKeyViolation() {
    return FOREIGN_KEY_VIOLATION.equals(sqlState);
  }

  public boolean isCheckViolation() {
    return CHECK_VIOLATION.equals(sqlState);
  }
}
