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

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import org.viewstudio.db.Migrator.Migration;
import org.viewstudio.testing.TestCase;
import org.viewstudio.validation.LibraryFiles;

public class MigratorTest extends TestCase {

  private static byte[] utf8(String s) {
    return s.getBytes(StandardCharsets.UTF_8);
  }

  private static Function<String, byte[]> resources(Map<String, String> files) {
    return name -> files.containsKey(name) ? utf8(files.get(name)) : null;
  }

  private static byte[] classpath(String name) {
    try (InputStream in = MigratorTest.class.getClassLoader().getResourceAsStream(name)) {
      return in == null ? null : in.readAllBytes();
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  // ------------------------------------------------------------------------------------------------- splitter

  public void testSplitStatements() {
    String sql =
        """
        -- header comment
        CREATE TABLE a (
            id INT, -- trailing comment stays
            -- comment line inside is dropped
            name TEXT
        );

          -- indented comment
        CREATE INDEX a_idx ON a (id);   \s
        INSERT INTO a VALUES (1, 'x;y');
        """;
    List<String> s = Migrator.splitStatements(sql);
    assertEquals(3, s.size(), "three statements: " + s);
    assertEquals("CREATE TABLE a (\n    id INT, -- trailing comment stays\n    name TEXT\n)", s.get(0), "first");
    assertEquals("CREATE INDEX a_idx ON a (id)", s.get(1), "terminator before trailing blanks");
    assertEquals("INSERT INTO a VALUES (1, 'x;y')", s.get(2), "';' in the middle of a line does not split");
  }

  public void testSplitTwoStatementsOnOneLineStayTogether() {
    assertEquals(List.of("SELECT 1; SELECT 2"), Migrator.splitStatements("SELECT 1; SELECT 2;\n"), "documented limit");
  }

  public void testSplitRejectsUnterminatedAndEmpty() {
    assertThrows(
        IllegalArgumentException.class, () -> Migrator.splitStatements("CREATE TABLE a (id INT)\n"), "no ';'");
    assertThrows(IllegalArgumentException.class, () -> Migrator.splitStatements("SELECT 1;\n;\n"), "empty statement");
    assertEquals(List.of(), Migrator.splitStatements("-- only a comment\n\n"), "comments only");
  }

  // ------------------------------------------------------------------------------------------------- checksum

  public void testChecksumIgnoresCrLf() {
    String lf = "CREATE TABLE a (\n  id INT\n);\n";
    String crlf = "CREATE TABLE a (\r\n  id INT\r\n);\r\n";
    assertEquals(Migrator.checksum(utf8(lf)), Migrator.checksum(utf8(crlf)), "CRLF and LF give the same checksum");
    assertEquals(LibraryFiles.sha256Hex(utf8(lf)), Migrator.checksum(utf8(crlf)), "it is the SHA-256 of the LF form");
    assertTrue(
        !Migrator.checksum(utf8("a\rb")).equals(Migrator.checksum(utf8("a\nb"))), "a lone CR is not normalised");
    assertTrue(
        !Migrator.checksum(utf8(lf)).equals(Migrator.checksum(utf8(lf + " "))), "any other change alters it");
    assertEquals(
        "a\n\rb\n", new String(Migrator.normalizeLineEndings(utf8("a\r\n\rb\r\n")), StandardCharsets.UTF_8), "normalise");
  }

  // ------------------------------------------------------------------------------------------------- loading

  public void testLoadParsesNamesAndChecksOrder() {
    Map<String, String> files =
        Map.of("db/V001__init.sql", "CREATE TABLE x (a INT);\n", "db/V002__add_y.sql", "CREATE TABLE y (a INT);\n");
    List<Migration> m = Migrator.load(List.of("db/V001__init.sql", "db/V002__add_y.sql"), resources(files));
    assertEquals(2, m.size(), "two migrations");
    assertEquals(1, m.get(0).version(), "version 1");
    assertEquals("init", m.get(0).name(), "name");
    assertEquals("add_y", m.get(1).name(), "second name");
    assertEquals(List.of("CREATE TABLE y (a INT)"), m.get(1).statements(), "statements");
    assertEquals(Migrator.checksum(utf8(files.get("db/V001__init.sql"))), m.get(0).checksum(), "checksum");

    assertThrows(
        MigrationException.class,
        () -> Migrator.load(List.of("db/V002__add_y.sql", "db/V001__init.sql"), resources(files)),
        "out of order");
    assertThrows(
        MigrationException.class,
        () -> Migrator.load(List.of("db/V001__init.sql", "db/V001__init.sql"), resources(files)),
        "duplicate version");
    assertThrows(MigrationException.class, () -> Migrator.load(List.of("db/V1__x.sql"), resources(files)), "name");
    assertThrows(MigrationException.class, () -> Migrator.load(List.of("V001__x.sql"), resources(files)), "folder");
    assertThrows(MigrationException.class, () -> Migrator.load(List.of("db/V003__z.sql"), resources(files)), "missing");
  }

  public void testLoadRejectsBadContent() {
    assertThrows(
        MigrationException.class,
        () -> Migrator.load(List.of("db/V001__a.sql"), resources(Map.of("db/V001__a.sql", "-- nothing\n"))),
        "no statement");
    assertThrows(
        MigrationException.class,
        () -> Migrator.load(List.of("db/V001__a.sql"), resources(Map.of("db/V001__a.sql", "SELECT 1\n"))),
        "unterminated");
    assertThrows(
        MigrationException.class,
        () -> Migrator.load(List.of("db/V001__a.sql"), resources(Map.of("db/V001__a.sql", "SELECT '{}'::jsonb ? 'a';\n"))),
        "'?' is not allowed");
  }

  // ------------------------------------------------------------------------------------------------- plan

  private static List<Migration> three() {
    return List.of(
        new Migration(1, "a", "db/V001__a.sql", "c1", List.of("S1")),
        new Migration(2, "b", "db/V002__b.sql", "c2", List.of("S2")),
        new Migration(3, "c", "db/V003__c.sql", "c3", List.of("S3")));
  }

  public void testPlan() {
    List<Migration> all = three();
    assertEquals(all, Migrator.plan(all, Map.of()), "fresh database: all pending");
    assertEquals(List.of(all.get(2)), Migrator.plan(all, Map.of(1, "c1", 2, "c2")), "partly applied");
    assertEquals(List.of(), Migrator.plan(all, Map.of(1, "c1", 2, "c2", 3, "c3")), "restart: nothing to do");
  }

  public void testPlanRejectsChangedChecksum() {
    MigrationException e =
        assertThrows(
            MigrationException.class, () -> Migrator.plan(three(), Map.of(1, "c1", 2, "changed")), "changed");
    assertTrue(e.getMessage().contains("V002"), "message names the migration: " + e.getMessage());
  }

  public void testPlanRejectsUnknownAndOutOfOrderHistory() {
    assertThrows(
        MigrationException.class,
        () -> Migrator.plan(three(), Map.of(1, "c1", 2, "c2", 3, "c3", 4, "c4")),
        "database newer than the extension");
    assertThrows(MigrationException.class, () -> Migrator.plan(three(), Map.of(1, "c1", 3, "c3")), "gap");
  }

  // ------------------------------------------------------------------------------------------------- bundled

  public void testBundledMigrationsLoad() {
    List<Migration> m = Migrator.load(Migrator.MIGRATIONS, MigratorTest::classpath);
    assertEquals(2, m.size(), "the V001 baseline and V002");
    Migration v1 = m.get(0);
    assertEquals(1, v1.version(), "V001");
    assertEquals("init", v1.name(), "name");
    // 7 tables and 1 index.
    assertEquals(8, v1.statements().size(), "statements of V001: " + v1.statements().size());
    int tables = 0;
    for (String sql : v1.statements()) {
      assertTrue(
          sql.startsWith("CREATE TABLE view_studio.") || sql.startsWith("CREATE INDEX "),
          "only CREATE TABLE in view_studio or CREATE INDEX: " + sql.lines().findFirst().orElse(""));
      if (sql.startsWith("CREATE TABLE")) {
        tables++;
      }
      if (sql.startsWith("CREATE INDEX ")) {
        assertTrue(sql.contains(" ON view_studio."), "index on a view_studio table");
      }
      if (sql.contains("REFERENCES ")) {
        assertTrue(sql.contains("REFERENCES view_studio."), "references stay inside view_studio");
      }
    }
    assertEquals(7, tables, "seven tables");

    // The baseline creates the final column names and formats directly.
    String all = String.join("\n", v1.statements());
    for (String expected :
        List.of(
            "draft_manifest_json     JSONB",
            "published_manifest_json JSONB",
            "dependencies_json       JSONB",
            "manifest_json           JSONB",
            "CHECK (format IN ('ESM', 'CSS', 'UMD'))",
            "parameters_json       JSONB",
            "content_json          JSONB",
            "CHECK (view_type IN ('PAGE', 'LAYOUT', 'DIALOG'))",
            "layout_view_id        UUID REFERENCES view_studio.views (id)",
            "use_layout_theme",
            "CREATE INDEX views_layout_idx ON view_studio.views (layout_view_id)")) {
      assertTrue(all.contains(expected), "V001 contains " + expected);
    }
    assertFalse(all.contains("published_content"), "no published_content column");
  }

  public void testBundledPlan() {
    List<Migration> m = Migrator.load(Migrator.MIGRATIONS, MigratorTest::classpath);
    // A fresh database: every migration in order.
    assertEquals(List.of(1, 2), Migrator.plan(m, Map.of()).stream().map(Migration::version).toList(), "fresh database");
    // A database with only V001 applied (with data): only V002 is pending.
    assertEquals(
        List.of(2),
        Migrator.plan(m, Map.of(1, m.get(0).checksum())).stream().map(Migration::version).toList(),
        "baseline applied");
    assertEquals(List.of(), Migrator.plan(m, Map.of(1, m.get(0).checksum(), 2, m.get(1).checksum())), "all applied");
    // A history with a version this extension does not know is refused.
    assertThrows(
        MigrationException.class,
        () -> Migrator.plan(m, Map.of(1, m.get(0).checksum(), 2, m.get(1).checksum(), 3, "c3")),
        "database newer than the extension");
  }

  public void testBundledV002IsAdditive() {
    List<Migration> m = Migrator.load(Migrator.MIGRATIONS, MigratorTest::classpath);
    Migration v2 = m.get(1);
    assertEquals(2, v2.version(), "V002");
    assertEquals("presentation", v2.name(), "name");
    String all = String.join("\n", v2.statements());
    for (String sql : v2.statements()) {
      assertTrue(
          sql.startsWith("ALTER TABLE view_studio.")
              || sql.startsWith("UPDATE view_studio.")
              || sql.startsWith("CREATE INDEX ")
              || sql.startsWith("CREATE UNIQUE INDEX "),
          "only ALTER, UPDATE and CREATE INDEX inside view_studio: " + sql.lines().findFirst().orElse(""));
      assertFalse(sql.contains("DROP "), "nothing is dropped: " + sql);
      if (sql.contains("INDEX ")) {
        assertTrue(sql.contains(" ON view_studio."), "index on a view_studio table");
      }
      if (sql.contains("REFERENCES ")) {
        assertTrue(sql.contains("REFERENCES view_studio."), "references stay inside view_studio");
      }
    }
    for (String expected :
        List.of(
            "ADD COLUMN display_name VARCHAR(120)  NOT NULL DEFAULT ''",
            "ADD COLUMN description  VARCHAR(2000)",
            "ADD COLUMN is_default   BOOLEAN       NOT NULL DEFAULT FALSE",
            "CREATE UNIQUE INDEX themes_realm_default_uq ON view_studio.themes (realm) WHERE is_default",
            "FOREIGN KEY (theme_id) REFERENCES view_studio.themes (id) ON DELETE SET NULL")) {
      assertTrue(all.contains(expected), "V002 contains " + expected);
    }
    // The dangling theme ids are cleared before the foreign key is added (a database with V001 data).
    assertTrue(
        all.indexOf("SET theme_id = NULL") < all.indexOf("views_theme_fk"), "clean-up before the foreign key");
  }

  public void testBundledMigrationChecksumIsLineEndingIndependent() {
    for (String name : Migrator.MIGRATIONS) {
      byte[] lf = classpath(name);
      assertTrue(lf != null, name + " on the class path");
      String text = new String(lf, StandardCharsets.UTF_8);
      assertFalse(text.contains("\r"), name + " uses LF");
      byte[] crlf = utf8(text.replace("\n", "\r\n"));
      assertEquals(Migrator.checksum(lf), Migrator.checksum(crlf), name + ": same checksum for a Windows checkout");
    }
  }
}
