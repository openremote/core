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

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Function;
import java.util.logging.Logger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.viewstudio.validation.LibraryFiles;

/**
 * Creates and migrates the schema {@code view_studio} (docs/architecture.md, "Data model").
 *
 * <p>Procedure of {@link #migrate()}:
 *
 * <ol>
 *   <li>Load the migrations listed in {@link #MIGRATIONS} (explicit, in order) from the class path, compute their
 *       checksums and split them into statements. A missing or malformed resource fails before the database is
 *       touched.
 *   <li>Transaction 1: take the advisory lock, {@code CREATE SCHEMA IF NOT EXISTS view_studio}, create
 *       {@code view_studio.schema_migrations} if missing.
 *   <li>Then one transaction per step: take the advisory lock, read the applied migrations, compute the plan
 *       ({@link #plan}), and apply the first pending migration and record it. Repeat until nothing is pending.
 *       Because the history is read again under the lock in every transaction, a second Manager instance that
 *       migrates at the same time waits and then finds the work done.
 * </ol>
 *
 * <p>The lock is {@code pg_advisory_xact_lock} with the fixed key {@link #LOCK_KEY}; it is released by the commit
 * or rollback of each transaction.
 *
 * <p>Checksum: SHA-256 (lower case hex) of the resource bytes after replacing every CR LF by LF, so a checkout with
 * Windows line endings gives the same checksum as one with Unix line endings.
 *
 * <p>Statement splitting ({@link #splitStatements}), deliberately simple: the text is read line by line; blank
 * lines and lines whose first non-blank characters are {@code --} are dropped; a statement ends at a line whose last
 * non-blank character is {@code ;} (the {@code ;} is removed). Consequences: two statements on one line are sent
 * together; a {@code ;} that ends a line inside a string literal or a dollar-quoted body would end the statement
 * early (do not write such migrations); a {@code --} comment after code on the same line stays part of the
 * statement and is handled by PostgreSQL. Statements must not contain {@code ?}, because they are sent as prepared
 * statements without parameters; this is checked when the migrations are loaded.
 */
public final class Migrator {

  private static final Logger LOG = Logger.getLogger(Migrator.class.getName());

  /** All migrations of this extension, in order. Append only; never edit an entry that was released. */
  public static final List<String> MIGRATIONS = List.of("db/V001__init.sql", "db/V002__presentation.sql");

  /** Key of the transaction level advisory lock (the ASCII bytes of "viewstud"). */
  public static final long LOCK_KEY = 0x7669657773747564L;

  static final String CREATE_SCHEMA = "CREATE SCHEMA IF NOT EXISTS view_studio";
  static final String CREATE_HISTORY =
      "CREATE TABLE IF NOT EXISTS view_studio.schema_migrations ("
          + "version INT PRIMARY KEY, "
          + "name TEXT NOT NULL, "
          + "checksum TEXT NOT NULL, "
          + "applied_at TIMESTAMPTZ NOT NULL DEFAULT now())";
  static final String LOCK = "SELECT pg_advisory_xact_lock(?)";
  static final String SELECT_APPLIED = "SELECT version, checksum FROM view_studio.schema_migrations";
  static final String INSERT_APPLIED =
      "INSERT INTO view_studio.schema_migrations (version, name, checksum) VALUES (?, ?, ?)";

  private static final Pattern RESOURCE = Pattern.compile("^db/V([0-9]{3})__([a-z0-9_]{1,60})\\.sql$");

  /** A loaded migration. */
  public record Migration(int version, String name, String resource, String checksum, List<String> statements) {}

  private final Db db;
  private final Function<String, byte[]> resources;

  /** A migrator that reads the migrations from the class path of this extension. */
  public Migrator(Db db) {
    this(db, Migrator::readResource);
  }

  /** A migrator with its own resource loader (the loader returns null for a missing resource). */
  public Migrator(Db db, Function<String, byte[]> resources) {
    this.db = Objects.requireNonNull(db, "db");
    this.resources = Objects.requireNonNull(resources, "resources");
  }

  /**
   * Applies all pending migrations and returns the schema version (the highest applied version).
   *
   * @throws MigrationException if a resource is missing or malformed, a checksum differs, or the history does not
   *     fit the known migrations
   * @throws DbException on a database error
   */
  public int migrate() {
    List<Migration> available = load(MIGRATIONS, resources);
    db.run(
        c -> {
          lock(c);
          execute(c, CREATE_SCHEMA);
          execute(c, CREATE_HISTORY);
        });
    while (true) {
      Step step =
          db.call(
              c -> {
                lock(c);
                Map<Integer, String> applied = readApplied(c);
                List<Migration> pending = plan(available, applied);
                if (pending.isEmpty()) {
                  return new Step(true, applied.keySet().stream().mapToInt(Integer::intValue).max().orElse(0));
                }
                Migration m = pending.get(0);
                for (String sql : m.statements()) {
                  execute(c, sql);
                }
                try (PreparedStatement ps = c.prepareStatement(INSERT_APPLIED)) {
                  ps.setInt(1, m.version());
                  ps.setString(2, m.name());
                  ps.setString(3, m.checksum());
                  ps.executeUpdate();
                }
                return new Step(false, m.version());
              });
      if (step.done()) {
        return step.version();
      }
      LOG.info(String.format("View Studio: applied migration V%03d", step.version()));
    }
  }

  private record Step(boolean done, int version) {}

  // ---------------------------------------------------------------------------------------------------------------
  // Pure functions (no database)

  /**
   * Loads the listed migration resources: checks the names ({@code db/V<3 digits>__<name>.sql}), checks that the
   * versions strictly increase in list order, computes checksums and splits statements.
   */
  public static List<Migration> load(List<String> resourceNames, Function<String, byte[]> loader) {
    List<Migration> out = new ArrayList<>();
    int previous = 0;
    for (String resource : resourceNames) {
      Matcher m = RESOURCE.matcher(resource);
      if (!m.matches()) {
        throw new MigrationException("Malformed migration resource name: " + resource);
      }
      int version = Integer.parseInt(m.group(1));
      if (version <= previous) {
        throw new MigrationException(
            "Migration " + resource + " is out of order: versions must strictly increase in the list");
      }
      previous = version;
      byte[] bytes = loader.apply(resource);
      if (bytes == null) {
        throw new MigrationException("Migration resource not found: " + resource);
      }
      List<String> statements;
      try {
        statements = splitStatements(new String(normalizeLineEndings(bytes), StandardCharsets.UTF_8));
      } catch (IllegalArgumentException e) {
        throw new MigrationException("Migration " + resource + " is malformed: " + e.getMessage(), e);
      }
      if (statements.isEmpty()) {
        throw new MigrationException("Migration " + resource + " contains no statement");
      }
      for (String sql : statements) {
        if (sql.indexOf('?') >= 0) {
          throw new MigrationException("Migration " + resource + " contains '?', which is not supported");
        }
      }
      out.add(new Migration(version, m.group(2), resource, checksum(bytes), List.copyOf(statements)));
    }
    return List.copyOf(out);
  }

  /**
   * Computes the migrations still to apply, in order.
   *
   * @param applied applied version to recorded checksum
   * @throws MigrationException if an applied migration's checksum differs from the available one, if a version is
   *     applied that this extension does not know (the database is newer than the code), or if a pending migration
   *     is older than the newest applied one (out of order)
   */
  public static List<Migration> plan(List<Migration> available, Map<Integer, String> applied) {
    Set<Integer> known = new HashSet<>();
    for (Migration m : available) {
      known.add(m.version());
    }
    int maxApplied = 0;
    for (Integer v : applied.keySet()) {
      if (!known.contains(v)) {
        throw new MigrationException(
            String.format("Database has migration V%03d which this extension does not know", v));
      }
      maxApplied = Math.max(maxApplied, v);
    }
    List<Migration> pending = new ArrayList<>();
    for (Migration m : available) {
      String recorded = applied.get(m.version());
      if (recorded == null) {
        if (m.version() < maxApplied) {
          throw new MigrationException(
              String.format("Migration V%03d is pending but V%03d is already applied", m.version(), maxApplied));
        }
        pending.add(m);
      } else if (!recorded.equals(m.checksum())) {
        throw new MigrationException(
            String.format(
                "Checksum of applied migration V%03d (%s) differs: database %s, extension %s",
                m.version(), m.resource(), recorded, m.checksum()));
      }
    }
    return List.copyOf(pending);
  }

  /** SHA-256 hex of the bytes after CR LF to LF normalisation. */
  public static String checksum(byte[] bytes) {
    return LibraryFiles.sha256Hex(normalizeLineEndings(bytes));
  }

  /** Replaces every CR LF pair by LF; other bytes (including a lone CR) are kept. */
  public static byte[] normalizeLineEndings(byte[] bytes) {
    ByteArrayOutputStream out = new ByteArrayOutputStream(bytes.length);
    for (int i = 0; i < bytes.length; i++) {
      if (bytes[i] == '\r' && i + 1 < bytes.length && bytes[i + 1] == '\n') {
        continue;
      }
      out.write(bytes[i]);
    }
    return out.toByteArray();
  }

  /**
   * Splits SQL text into statements by the rule in the class comment. Throws {@link IllegalArgumentException} for
   * text after the last {@code ;} or for an empty statement.
   */
  public static List<String> splitStatements(String sql) {
    List<String> out = new ArrayList<>();
    StringBuilder current = new StringBuilder();
    for (String line : sql.split("\n", -1)) {
      String trimmed = line.strip();
      if (trimmed.isEmpty() || trimmed.startsWith("--")) {
        continue;
      }
      String right = line.stripTrailing();
      if (right.endsWith(";")) {
        current.append(right, 0, right.length() - 1);
        String statement = current.toString().strip();
        if (statement.isEmpty()) {
          throw new IllegalArgumentException("empty statement");
        }
        out.add(statement);
        current.setLength(0);
      } else {
        current.append(right).append('\n');
      }
    }
    if (!current.toString().isBlank()) {
      throw new IllegalArgumentException("last statement is not terminated by ;");
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Database steps

  private static void lock(Connection c) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(LOCK)) {
      ps.setLong(1, LOCK_KEY);
      ps.execute();
    }
  }

  private static void execute(Connection c, String sql) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(sql)) {
      ps.execute();
    }
  }

  private static Map<Integer, String> readApplied(Connection c) throws SQLException {
    Map<Integer, String> applied = new HashMap<>();
    try (PreparedStatement ps = c.prepareStatement(SELECT_APPLIED);
        ResultSet rs = ps.executeQuery()) {
      while (rs.next()) {
        applied.put(rs.getInt(1), rs.getString(2));
      }
    }
    return applied;
  }

  private static byte[] readResource(String name) {
    ClassLoader loader = Migrator.class.getClassLoader();
    try (InputStream in = loader.getResourceAsStream(name)) {
      return in == null ? null : in.readAllBytes();
    } catch (IOException e) {
      throw new UncheckedIOException("Cannot read " + name, e);
    }
  }
}
