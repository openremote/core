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
import org.viewstudio.api.ApiException;
import org.viewstudio.testing.TestCase;

public class DbTest extends TestCase {

  public void testDbExceptionKeepsSqlState() {
    DbException e = new DbException("dup", new SQLException("duplicate key", "23505"));
    assertEquals("23505", e.getSqlState(), "SQLState kept");
    assertTrue(e.isUniqueViolation(), "unique violation");
    assertFalse(e.isForeignKeyViolation(), "not FK");
    DbException fk = new DbException("fk", new SQLException("fk", "23503"));
    assertTrue(fk.isForeignKeyViolation(), "FK violation");
    assertTrue(new DbException("ck", new SQLException("ck", "23514")).isCheckViolation(), "check violation");
    assertEquals(null, new DbException("x", (SQLException) null).getSqlState(), "no cause, no state");
  }

  public void testTranslateFindsSqlExceptionInCauseChain() {
    SQLException sql = new SQLException("duplicate key value violates unique constraint", "23505");
    RuntimeException wrapped = new IllegalStateException("commit failed", new RuntimeException("rollback", sql));
    RuntimeException t = Db.translate(wrapped);
    assertTrue(t instanceof DbException, "translated: " + t);
    DbException dbe = (DbException) t;
    assertTrue(dbe.isUniqueViolation(), "SQLState 23505 found two levels down");
    assertTrue(dbe.getCause() == wrapped, "original exception kept as cause");
  }

  public void testTranslateReturnsExistingDbException() {
    DbException inner = new DbException("x", new SQLException("x", "40001"));
    RuntimeException outer = new RuntimeException("outer", inner);
    assertTrue(Db.translate(outer) == inner, "DbException in the chain is returned as is");
  }

  public void testTranslateLeavesOtherExceptionsAlone() {
    ApiException api = ApiException.notFound("Widget not found");
    assertTrue(Db.translate(api) == api, "ApiException passes unchanged");
    IllegalArgumentException iae = new IllegalArgumentException("x");
    assertTrue(Db.translate(iae) == iae, "no SQLException in the chain");
  }
}
