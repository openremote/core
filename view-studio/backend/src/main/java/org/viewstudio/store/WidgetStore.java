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
import java.sql.Array;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;

/**
 * Plain JDBC access to {@code view_studio.widgets}. Every statement filters on {@code realm}; methods take an open
 * connection so that a caller can combine several of them in one transaction ({@code Db.call}).
 *
 * <p>Columns {@code manifest_json} and {@code is_container} follow the published manifest once the widget is
 * published ({@code version > 0}) and the draft manifest before that. {@code manifest_json} is kept by the
 * statements of this class (insert, draft save, publish); {@code is_container} is passed in by the callers (see
 * {@code WidgetResource}).
 */
public final class WidgetStore {

  public static final String DRAFT = "DRAFT";
  public static final String PUBLISHED = "PUBLISHED";
  public static final String DEPRECATED = "DEPRECATED";

  /** Code, CSS and manifest of one side (draft or published). */
  public record WidgetCode(String code, String css, JsonNode manifest) {}

  /**
   * One widget. {@code draft} and {@code published} are null when they were not read (lists, or callers that may
   * not see the draft) or do not exist.
   */
  public record WidgetRow(
      UUID id,
      String realm,
      String name,
      String displayName,
      String category,
      String icon,
      boolean isBuiltin,
      boolean isContainer,
      int version,
      String status,
      List<String> dependencies,
      int revision,
      boolean hasDraft,
      Instant createdAt,
      Instant updatedAt,
      String createdBy,
      String updatedBy,
      Instant publishedAt,
      String publishedBy,
      WidgetCode draft,
      WidgetCode published) {}

  /** A widget to insert as a new draft (version 0). */
  public record NewWidget(
      UUID id,
      String realm,
      String name,
      String displayName,
      String category,
      String icon,
      boolean isContainer,
      String code,
      String css,
      JsonNode manifest,
      String user) {}

  /** A draft save; null members are left unchanged except {@code isContainer}, which is always written. */
  public record DraftChange(
      String displayName,
      String category,
      String icon,
      String code,
      String css,
      JsonNode manifest,
      boolean isContainer,
      String user) {}

  /** What a view publish needs to know about a widget name. */
  public record WidgetFacts(String name, int version, String status, boolean isContainer) {}

  /** Published code or CSS with the version it belongs to. */
  public record PublishedText(int version, String text) {}

  /**
   * A widget looked up by name, with both sides, for the built-in installer ({@code BuiltinWidgets}). The draft and
   * published members are null when not stored; {@code dependencies} is never null.
   */
  public record NamedWidget(
      UUID id,
      boolean isBuiltin,
      boolean isContainer,
      int version,
      int revision,
      String draftCode,
      String draftCss,
      JsonNode draftManifest,
      String publishedCode,
      String publishedCss,
      JsonNode publishedManifest,
      List<String> dependencies) {}

  private static final String SUMMARY_COLUMNS =
      """
      id, realm, name, display_name, category, icon, is_builtin, is_container, version, status,
      dependencies_json::text AS dependencies_json, revision, (draft_code IS NOT NULL) AS has_draft, created_at,
      updated_at,
      created_by, updated_by, published_at, published_by""";

  static final String LIST =
      "SELECT "
          + SUMMARY_COLUMNS
          + """
           FROM view_studio.widgets
          WHERE realm = ?
            AND (?::boolean OR version > 0)
            AND (?::text IS NULL OR status = ?)
            AND (?::text IS NULL OR category = ?)
            AND (?::text IS NULL OR name ILIKE ? ESCAPE '\\' OR display_name ILIKE ? ESCAPE '\\')
          ORDER BY name COLLATE "C"
          """;

  static final String FIND =
      "SELECT "
          + SUMMARY_COLUMNS
          + """
          ,
                 CASE WHEN ? THEN draft_code END AS draft_code,
                 CASE WHEN ? THEN draft_css END AS draft_css,
                 CASE WHEN ? THEN draft_manifest_json::text END AS draft_manifest_json,
                 published_code, published_css, published_manifest_json::text AS published_manifest_json
            FROM view_studio.widgets
           WHERE id = ? AND realm = ?
          """;

  static final String COUNT = "SELECT count(*) FROM view_studio.widgets WHERE realm = ?";

  static final String STATE = "SELECT revision, version FROM view_studio.widgets WHERE id = ? AND realm = ?";

  static final String INSERT =
      """
      INSERT INTO view_studio.widgets
        (id, realm, name, display_name, category, icon, is_builtin, is_container, version, status, draft_code,
         draft_css, draft_manifest_json, manifest_json, dependencies_json, revision, created_at, updated_at,
         created_by, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, FALSE, ?, 0, 'DRAFT', ?, ?, ?::jsonb, ?::jsonb, '[]'::jsonb, 1, now(), now(), ?, ?)
      """;

  /**
   * Inserts a built-in widget as a draft. {@code ON CONFLICT DO NOTHING}: if a widget of that name exists (or is
   * being inserted by a concurrent transaction that then commits), nothing is inserted and the caller sees 0 rows.
   */
  static final String INSERT_BUILTIN =
      """
      INSERT INTO view_studio.widgets
        (id, realm, name, display_name, category, icon, is_builtin, is_container, version, status, draft_code,
         draft_css, draft_manifest_json, manifest_json, dependencies_json, revision, created_at, updated_at,
         created_by, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, TRUE, ?, 0, 'DRAFT', ?, ?, ?::jsonb, ?::jsonb, '[]'::jsonb, 1, now(), now(), ?, ?)
      ON CONFLICT (realm, name) DO NOTHING
      """;

  /** One widget by name with both sides, locked for the rest of the transaction. */
  static final String FIND_BY_NAME_FOR_UPDATE =
      """
      SELECT id, is_builtin, is_container, version, revision, draft_code, draft_css,
             draft_manifest_json::text AS draft_manifest_json, published_code, published_css,
             published_manifest_json::text AS published_manifest_json, dependencies_json::text AS dependencies_json
        FROM view_studio.widgets
       WHERE realm = ? AND name = ?
         FOR UPDATE
      """;

  static final String UPDATE_DRAFT =
      """
      UPDATE view_studio.widgets
         SET display_name = COALESCE(?, display_name),
             category = COALESCE(?, category),
             icon = COALESCE(?, icon),
             draft_code = COALESCE(?, draft_code),
             draft_css = COALESCE(?, draft_css),
             draft_manifest_json = COALESCE(?::jsonb, draft_manifest_json),
             manifest_json = CASE WHEN version > 0 THEN published_manifest_json
                                  ELSE COALESCE(?::jsonb, draft_manifest_json) END,
             is_container = ?,
             revision = revision + 1, updated_at = now(), updated_by = ?
       WHERE id = ? AND realm = ? AND revision = ?
      """;

  static final String PUBLISH =
      """
      UPDATE view_studio.widgets
         SET published_code = draft_code,
             published_css = COALESCE(draft_css, ''),
             published_manifest_json = draft_manifest_json,
             manifest_json = draft_manifest_json,
             version = version + 1,
             status = 'PUBLISHED',
             dependencies_json = ?::jsonb,
             is_container = ?,
             published_at = now(), published_by = ?,
             revision = revision + 1, updated_at = now(), updated_by = ?
       WHERE id = ? AND realm = ? AND revision = ?
      """;

  static final String DEPRECATE =
      """
      UPDATE view_studio.widgets
         SET status = 'DEPRECATED', revision = revision + 1, updated_at = now(), updated_by = ?
       WHERE id = ? AND realm = ? AND revision = ? AND version > 0
      """;

  static final String DELETE = "DELETE FROM view_studio.widgets WHERE id = ? AND realm = ?";

  static final String PUBLISHED_VERSION = "SELECT version FROM view_studio.widgets WHERE id = ? AND realm = ?";

  static final String PUBLISHED_CODE =
      "SELECT version, published_code FROM view_studio.widgets WHERE id = ? AND realm = ?";

  static final String PUBLISHED_CSS =
      "SELECT version, COALESCE(published_css, '') FROM view_studio.widgets WHERE id = ? AND realm = ?";

  static final String FACTS =
      """
      SELECT name, version, status, is_container
        FROM view_studio.widgets
       WHERE realm = ? AND name = ANY (?)
      """;

  static final String NAMES_BY_DEPENDENCY =
      """
      SELECT name
        FROM view_studio.widgets
       WHERE realm = ? AND dependencies_json @> jsonb_build_array(?::text) AND NOT is_builtin
       ORDER BY name COLLATE "C"
      """;

  static final String DEPENDENCY_USAGE =
      """
      SELECT w.name, d.dep
        FROM view_studio.widgets w
        CROSS JOIN LATERAL jsonb_array_elements_text(w.dependencies_json) AS d(dep)
       WHERE w.realm = ?
       ORDER BY w.name COLLATE "C"
      """;

  /**
   * Widgets of the realm without code fields, ordered by name.
   *
   * @param includeDrafts false hides widgets that were never published ({@code version = 0})
   * @param status exact status or null
   * @param category exact category or null
   * @param likePattern an escaped {@code ILIKE} pattern (escape character backslash) or null
   */
  public List<WidgetRow> list(
      Connection c, String realm, boolean includeDrafts, String status, String category, String likePattern)
      throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(LIST)) {
      ps.setString(1, realm);
      ps.setBoolean(2, includeDrafts);
      Sql.setString(ps, 3, status);
      Sql.setString(ps, 4, status);
      Sql.setString(ps, 5, category);
      Sql.setString(ps, 6, category);
      Sql.setString(ps, 7, likePattern);
      Sql.setString(ps, 8, likePattern);
      Sql.setString(ps, 9, likePattern);
      List<WidgetRow> out = new ArrayList<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(row(rs, false, false));
        }
      }
      return out;
    }
  }

  /** One widget with its published side and, if {@code withDraft}, its draft side. */
  public Optional<WidgetRow> find(Connection c, String realm, UUID id, boolean withDraft) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(FIND)) {
      ps.setBoolean(1, withDraft);
      ps.setBoolean(2, withDraft);
      ps.setBoolean(3, withDraft);
      ps.setObject(4, id);
      ps.setString(5, realm);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() ? Optional.of(row(rs, withDraft, true)) : Optional.empty();
      }
    }
  }

  public int count(Connection c, String realm) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(COUNT)) {
      ps.setString(1, realm);
      try (ResultSet rs = ps.executeQuery()) {
        rs.next();
        return rs.getInt(1);
      }
    }
  }

  /**
   * Inserts a new draft under the realm's widget lock: 413 {@code TOO_LARGE} when the realm already holds
   * {@link Limits#WIDGETS_PER_REALM} widgets, 409 {@code CONFLICT} (path {@code name}) for a duplicate name.
   */
  public void insert(Connection c, NewWidget w) throws SQLException {
    Sql.lock(c, Sql.Lock.WIDGETS, w.realm());
    if (count(c, w.realm()) >= Limits.WIDGETS_PER_REALM) {
      throw ApiException.tooLarge(
          "Widget limit of the realm reached",
          List.of(new ApiException.Detail("name", "a realm holds at most " + Limits.WIDGETS_PER_REALM + " widgets")));
    }
    try (PreparedStatement ps = c.prepareStatement(INSERT)) {
      ps.setObject(1, w.id());
      ps.setString(2, w.realm());
      ps.setString(3, w.name());
      ps.setString(4, w.displayName());
      ps.setString(5, w.category());
      Sql.setString(ps, 6, w.icon());
      ps.setBoolean(7, w.isContainer());
      ps.setString(8, w.code());
      ps.setString(9, w.css());
      ps.setString(10, Json.write(w.manifest()));
      ps.setString(11, Json.write(w.manifest()));
      Sql.setString(ps, 12, w.user());
      Sql.setString(ps, 13, w.user());
      ps.executeUpdate();
    } catch (SQLException e) {
      if (Sql.isUniqueViolation(e)) {
        throw ApiException.conflict(
            "A widget with this name exists",
            List.of(new ApiException.Detail("name", "widget " + w.name() + " already exists in this realm")));
      }
      throw e;
    }
  }

  /**
   * Inserts a built-in widget (is_builtin true, version 0, status DRAFT) unless a widget of that name exists. Not
   * subject to the realm's widget count limit: the built-ins are part of the extension. Returns false when nothing
   * was inserted because the name is taken.
   */
  public boolean insertBuiltin(Connection c, NewWidget w) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(INSERT_BUILTIN)) {
      ps.setObject(1, w.id());
      ps.setString(2, w.realm());
      ps.setString(3, w.name());
      ps.setString(4, w.displayName());
      ps.setString(5, w.category());
      Sql.setString(ps, 6, w.icon());
      ps.setBoolean(7, w.isContainer());
      ps.setString(8, w.code());
      ps.setString(9, w.css());
      ps.setString(10, Json.write(w.manifest()));
      ps.setString(11, Json.write(w.manifest()));
      Sql.setString(ps, 12, w.user());
      Sql.setString(ps, 13, w.user());
      return ps.executeUpdate() > 0;
    }
  }

  /** The widget of this name with both sides, row locked until the end of the transaction; empty if none. */
  public Optional<NamedWidget> findByNameForUpdate(Connection c, String realm, String name) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(FIND_BY_NAME_FOR_UPDATE)) {
      ps.setString(1, realm);
      ps.setString(2, name);
      try (ResultSet rs = ps.executeQuery()) {
        if (!rs.next()) {
          return Optional.empty();
        }
        return Optional.of(
            new NamedWidget(
                Sql.uuid(rs, "id"),
                rs.getBoolean("is_builtin"),
                rs.getBoolean("is_container"),
                rs.getInt("version"),
                rs.getInt("revision"),
                rs.getString("draft_code"),
                rs.getString("draft_css"),
                Json.parseStored(rs.getString("draft_manifest_json")),
                rs.getString("published_code"),
                rs.getString("published_css"),
                Json.parseStored(rs.getString("published_manifest_json")),
                strings(Json.parseStored(rs.getString("dependencies_json")))));
      }
    }
  }

  /**
   * Takes the transaction level advisory lock that serialises the built-in installer of one realm (released at
   * commit or rollback).
   */
  public void lockBuiltins(Connection c, String realm) throws SQLException {
    Sql.lock(c, Sql.Lock.BUILTINS, realm);
  }

  /** Saves a draft if the stored revision is {@code expectedRevision}; otherwise 404 or 409 (stale revision). */
  public void updateDraft(Connection c, String realm, UUID id, int expectedRevision, DraftChange d)
      throws SQLException {
    int rows;
    try (PreparedStatement ps = c.prepareStatement(UPDATE_DRAFT)) {
      Sql.setString(ps, 1, d.displayName());
      Sql.setString(ps, 2, d.category());
      Sql.setString(ps, 3, d.icon());
      Sql.setString(ps, 4, d.code());
      Sql.setString(ps, 5, d.css());
      String manifest = d.manifest() == null ? null : Json.write(d.manifest());
      Sql.setString(ps, 6, manifest);
      Sql.setString(ps, 7, manifest);
      ps.setBoolean(8, d.isContainer());
      Sql.setString(ps, 9, d.user());
      ps.setObject(10, id);
      ps.setString(11, realm);
      ps.setInt(12, expectedRevision);
      rows = ps.executeUpdate();
    }
    if (rows == 0) {
      throw zeroRows(c, realm, id, false);
    }
  }

  /**
   * Copies the draft to the published side, increments the version and sets status {@code PUBLISHED}, if the
   * stored revision is {@code expectedRevision}; otherwise 404 or 409.
   */
  public void publish(
      Connection c,
      String realm,
      UUID id,
      int expectedRevision,
      List<String> dependencies,
      boolean isContainer,
      String user)
      throws SQLException {
    int rows;
    try (PreparedStatement ps = c.prepareStatement(PUBLISH)) {
      ps.setString(1, Json.write(stringArray(dependencies)));
      ps.setBoolean(2, isContainer);
      Sql.setString(ps, 3, user);
      Sql.setString(ps, 4, user);
      ps.setObject(5, id);
      ps.setString(6, realm);
      ps.setInt(7, expectedRevision);
      rows = ps.executeUpdate();
    }
    if (rows == 0) {
      throw zeroRows(c, realm, id, false);
    }
  }

  /** Sets status {@code DEPRECATED}; 404, or 409 for a stale revision or a widget that was never published. */
  public void deprecate(Connection c, String realm, UUID id, int expectedRevision, String user)
      throws SQLException {
    int rows;
    try (PreparedStatement ps = c.prepareStatement(DEPRECATE)) {
      Sql.setString(ps, 1, user);
      ps.setObject(2, id);
      ps.setString(3, realm);
      ps.setInt(4, expectedRevision);
      rows = ps.executeUpdate();
    }
    if (rows == 0) {
      throw zeroRows(c, realm, id, true);
    }
  }

  /** Deletes the widget; false if it does not exist in the realm. */
  public boolean delete(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(DELETE)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      return ps.executeUpdate() > 0;
    }
  }

  /** The stored version ({@code 0} = never published), or empty if the widget does not exist in the realm. */
  public Optional<Integer> version(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(PUBLISHED_VERSION)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() ? Optional.of(rs.getInt(1)) : Optional.empty();
      }
    }
  }

  /**
   * The published code ({@code css == false}) or CSS ({@code ""} when none) with its version; empty if the widget
   * does not exist in the realm or was never published.
   */
  public Optional<PublishedText> published(Connection c, String realm, UUID id, boolean css) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(css ? PUBLISHED_CSS : PUBLISHED_CODE)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      try (ResultSet rs = ps.executeQuery()) {
        if (!rs.next() || rs.getInt(1) <= 0 || rs.getString(2) == null) {
          return Optional.empty();
        }
        return Optional.of(new PublishedText(rs.getInt(1), rs.getString(2)));
      }
    }
  }

  /** Facts about the named widgets of the realm, by name; names that do not exist are absent from the map. */
  public Map<String, WidgetFacts> facts(Connection c, String realm, Collection<String> names) throws SQLException {
    Map<String, WidgetFacts> out = new HashMap<>();
    if (names.isEmpty()) {
      return out;
    }
    Array array = c.createArrayOf("varchar", names.toArray(new String[0]));
    try (PreparedStatement ps = c.prepareStatement(FACTS)) {
      ps.setString(1, realm);
      ps.setArray(2, array);
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          WidgetFacts f = new WidgetFacts(rs.getString(1), rs.getInt(2), rs.getString(3), rs.getBoolean(4));
          out.put(f.name(), f);
        }
      }
    } finally {
      array.free();
    }
    return out;
  }

  /**
   * Names of the non built-in widgets whose {@code dependencies_json} contain {@code dependency}
   * ({@code package@version}). Built-in widgets never block a library delete (docs/api.md, Built-in widgets).
   */
  public List<String> namesByDependency(Connection c, String realm, String dependency) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(NAMES_BY_DEPENDENCY)) {
      ps.setString(1, realm);
      ps.setString(2, dependency);
      List<String> out = new ArrayList<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(rs.getString(1));
        }
      }
      return out;
    }
  }

  /** For every {@code package@version} listed by a widget of the realm, the widget names, ordered by name. */
  public Map<String, List<String>> dependencyUsage(Connection c, String realm) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(DEPENDENCY_USAGE)) {
      ps.setString(1, realm);
      Map<String, List<String>> out = new LinkedHashMap<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.computeIfAbsent(rs.getString(2), k -> new ArrayList<>()).add(rs.getString(1));
        }
      }
      return out;
    }
  }

  /** After a conditional update changed no row: 404 if the row is not in the realm, else 409. */
  private static ApiException zeroRows(Connection c, String realm, UUID id, boolean needsPublished)
      throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(STATE)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      try (ResultSet rs = ps.executeQuery()) {
        if (!rs.next()) {
          return ApiException.notFound("Widget not found");
        }
        if (needsPublished && rs.getInt(2) == 0) {
          return ApiException.conflict(
              "Widget was never published",
              List.of(new ApiException.Detail("version", "a widget must be published before it is deprecated")));
        }
        return Stale.conflict(rs.getInt(1));
      }
    }
  }

  private static WidgetRow row(ResultSet rs, boolean withDraft, boolean withPublished) throws SQLException {
    WidgetCode draft = null;
    if (withDraft && rs.getString("draft_code") != null) {
      draft =
          new WidgetCode(
              rs.getString("draft_code"),
              rs.getString("draft_css"),
              Json.parseStored(rs.getString("draft_manifest_json")));
    }
    int version = rs.getInt("version");
    WidgetCode published = null;
    if (withPublished && version > 0) {
      published =
          new WidgetCode(
              rs.getString("published_code"),
              rs.getString("published_css"),
              Json.parseStored(rs.getString("published_manifest_json")));
    }
    return new WidgetRow(
        Sql.uuid(rs, "id"),
        rs.getString("realm"),
        rs.getString("name"),
        rs.getString("display_name"),
        rs.getString("category"),
        rs.getString("icon"),
        rs.getBoolean("is_builtin"),
        rs.getBoolean("is_container"),
        version,
        rs.getString("status"),
        strings(Json.parseStored(rs.getString("dependencies_json"))),
        rs.getInt("revision"),
        rs.getBoolean("has_draft"),
        Sql.instant(rs, "created_at"),
        Sql.instant(rs, "updated_at"),
        rs.getString("created_by"),
        rs.getString("updated_by"),
        Sql.instant(rs, "published_at"),
        rs.getString("published_by"),
        draft,
        published);
  }

  private static List<String> strings(JsonNode array) {
    List<String> out = new ArrayList<>();
    if (array != null && array.isArray()) {
      for (JsonNode v : array) {
        if (v.isTextual()) {
          out.add(v.textValue());
        }
      }
    }
    return List.copyOf(out);
  }

  private static JsonNode stringArray(List<String> values) {
    var array = Json.newArray();
    values.forEach(array::add);
    return array;
  }
}
