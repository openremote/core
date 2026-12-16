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

import java.sql.Connection;
import java.sql.SQLException;
import java.util.Objects;
import org.hibernate.Session;
import org.openremote.container.persistence.PersistenceService;

/**
 * Thin JDBC access over the Manager's {@link PersistenceService}: one call is one transaction on one
 * {@link Connection}.
 *
 * <p>How it works (verified with javap on the 1.36.0 JARs): {@code PersistenceService.doReturningTransaction}
 * creates an {@code EntityManager}, begins a transaction, applies the function, commits, and on any
 * {@code Exception} rolls back and rethrows it unchanged. Inside, the Hibernate {@link Session} is unwrapped and
 * {@code Session.doReturningWork(ReturningWork)} hands out the transaction's JDBC connection; Hibernate converts
 * only a {@link SQLException} that escapes the work and lets runtime exceptions pass.
 *
 * <p>This class catches every {@link SQLException} inside the work and rethrows it as {@link DbException} (with its
 * SQLState), so Hibernate does not log or convert it. Any other runtime exception thrown by the work (for example an
 * {@code ApiException}) rolls the transaction back and reaches the caller unchanged. A failure outside the work
 * (for example at commit) is translated into a {@link DbException} if a {@link SQLException} is in its cause chain.
 *
 * <p>After an SQL error PostgreSQL aborts the transaction; a caller that wants to continue in the same transaction
 * after an expected error must use a savepoint itself.
 */
public final class Db {

  /** Work with a connection that returns a result. */
  @FunctionalInterface
  public interface SqlFunction<T> {
    T apply(Connection connection) throws SQLException;
  }

  /** Work with a connection without a result. */
  @FunctionalInterface
  public interface SqlConsumer {
    void accept(Connection connection) throws SQLException;
  }

  private final PersistenceService persistence;

  public Db(PersistenceService persistence) {
    this.persistence = Objects.requireNonNull(persistence, "persistence");
  }

  /** Runs {@code work} in one transaction (committed if it returns normally) and returns its result. */
  public <T> T call(SqlFunction<T> work) {
    Objects.requireNonNull(work, "work");
    try {
      return persistence.doReturningTransaction(
          em ->
              em.unwrap(Session.class)
                  .doReturningWork(
                      connection -> {
                        try {
                          return work.apply(connection);
                        } catch (SQLException e) {
                          throw new DbException(describe(e), e);
                        }
                      }));
    } catch (DbException e) {
      throw e;
    } catch (RuntimeException e) {
      throw translate(e);
    }
  }

  /** Runs {@code work} in one transaction. */
  public void run(SqlConsumer work) {
    Objects.requireNonNull(work, "work");
    call(
        connection -> {
          work.accept(connection);
          return null;
        });
  }

  /**
   * Returns a {@link DbException} for {@code e} if its cause chain holds one (returned as is) or a
   * {@link SQLException} (wrapped, SQLState kept); otherwise returns {@code e} unchanged.
   */
  public static RuntimeException translate(RuntimeException e) {
    Throwable t = e;
    // Bounded walk: a cause chain is never this long, and a cycle cannot loop forever.
    for (int i = 0; t != null && i < 32; i++, t = t.getCause()) {
      if (t instanceof DbException dbe) {
        return dbe;
      }
      if (t instanceof SQLException sql) {
        return new DbException(describe(sql), sql.getSQLState(), e);
      }
    }
    return e;
  }

  private static String describe(SQLException e) {
    return "Database error (SQLState " + e.getSQLState() + "): " + e.getMessage();
  }
}
