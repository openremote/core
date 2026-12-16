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
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;

/**
 * Plain JDBC access to {@code view_studio.views}. Every statement filters on {@code realm}. Lists never read
 * {@code parameters_json}, {@code content_json} or {@code preview_png}.
 *
 * <p>A view has one content ({@code content_json}). {@code status} is {@code DRAFT} until the first publish and
 * {@code PUBLISHED} from then on; a publish increments {@code version}, an update never changes either.
 */
public final class ViewStore {

  public static final String DRAFT = "DRAFT";
  public static final String PUBLISHED = "PUBLISHED";

  /** One view. {@code parameters} and {@code content} are null when they were not read (lists). */
  public record ViewRow(
      UUID id,
      String realm,
      String name,
      String displayName,
      String description,
      String viewType,
      UUID layoutViewId,
      boolean useLayoutTheme,
      UUID themeId,
      UUID localizationTableId,
      int version,
      String status,
      int revision,
      boolean hasPreview,
      Instant createdAt,
      Instant updatedAt,
      String createdBy,
      String updatedBy,
      Instant publishedAt,
      String publishedBy,
      JsonNode parameters,
      JsonNode content) {}

  /** A view to insert with status {@code DRAFT} and version 0. */
  public record NewView(
      UUID id,
      String realm,
      String name,
      String displayName,
      String description,
      String viewType,
      UUID layoutViewId,
      boolean useLayoutTheme,
      UUID themeId,
      UUID localizationTableId,
      JsonNode parameters,
      JsonNode content,
      String user) {}

  /**
   * An update. The scalar members ({@code themeId} included, null = no theme) are the complete new values;
   * {@code parameters} and {@code content} are left unchanged when null.
   */
  public record ViewChange(
      String displayName,
      String description,
      String viewType,
      UUID layoutViewId,
      boolean useLayoutTheme,
      UUID themeId,
      JsonNode parameters,
      JsonNode content,
      String user) {}

  /** Type and layout of a view, for the layout rules. */
  public record LayoutInfo(UUID id, String name, String viewType, UUID layoutViewId) {}

  /** A view whose content may use a widget (a candidate of the database pre-filter). */
  public record ContentCandidate(String name, JsonNode content) {}

  private static final String SUMMARY_COLUMNS =
      """
      id, realm, name, display_name, description, view_type, layout_view_id, use_layout_theme, theme_id,
      localization_table_id, version, status, revision, (preview_png IS NOT NULL) AS has_preview, created_at,
      updated_at, created_by, updated_by, published_at, published_by""";

  static final String LIST =
      "SELECT "
          + SUMMARY_COLUMNS
          + """
           FROM view_studio.views
          WHERE realm = ?
            AND (?::boolean OR status = 'PUBLISHED')
            AND (?::text IS NULL OR view_type = ?)
            AND (?::text IS NULL OR status = ?)
            AND (?::text IS NULL OR name ILIKE ? ESCAPE '\\' OR display_name ILIKE ? ESCAPE '\\')
          ORDER BY name COLLATE "C"
          """;

  static final String FIND =
      "SELECT "
          + SUMMARY_COLUMNS
          + """
          ,
                 parameters_json::text AS parameters_json,
                 content_json::text AS content_json
            FROM view_studio.views
           WHERE id = ? AND realm = ?
          """;

  static final String FIND_BY_NAME =
      "SELECT "
          + SUMMARY_COLUMNS
          + """
          ,
                 parameters_json::text AS parameters_json,
                 content_json::text AS content_json
            FROM view_studio.views
           WHERE realm = ? AND name = ?
          """;

  /** Names of published views among the given names; the names are bound as one JSON array of strings. */
  static final String PUBLISHED_NAMES =
      """
      SELECT name
        FROM view_studio.views
       WHERE realm = ? AND status = 'PUBLISHED' AND name IN (SELECT jsonb_array_elements_text(?::jsonb))
      """;

  /** Name and parameters of the views among the given names; the names are bound as one JSON array of strings. */
  static final String PARAMETERS_BY_NAME =
      """
      SELECT name, parameters_json::text AS parameters_json
        FROM view_studio.views
       WHERE realm = ? AND name IN (SELECT jsonb_array_elements_text(?::jsonb))
      """;

  static final String COUNT = "SELECT count(*) FROM view_studio.views WHERE realm = ?";

  static final String STATE = "SELECT revision FROM view_studio.views WHERE id = ? AND realm = ?";

  static final String LAYOUT_INFO =
      "SELECT id, name, view_type, layout_view_id FROM view_studio.views WHERE id = ? AND realm = ?";

  static final String NAMES_WITH_LAYOUT =
      """
      SELECT name
        FROM view_studio.views
       WHERE realm = ? AND layout_view_id = ?
       ORDER BY name COLLATE "C"
      """;

  static final String INSERT =
      """
      INSERT INTO view_studio.views
        (id, realm, name, display_name, description, view_type, layout_view_id, use_layout_theme, theme_id,
         localization_table_id, parameters_json, content_json, version, status, revision, created_at, updated_at,
         created_by, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, 0, 'DRAFT', 1, now(), now(), ?, ?)
      """;

  static final String UPDATE =
      """
      UPDATE view_studio.views
         SET display_name = ?,
             description = ?,
             view_type = ?,
             layout_view_id = ?,
             use_layout_theme = ?,
             theme_id = ?,
             parameters_json = COALESCE(?::jsonb, parameters_json),
             content_json = COALESCE(?::jsonb, content_json),
             revision = revision + 1, updated_at = now(), updated_by = ?
       WHERE id = ? AND realm = ? AND revision = ?
      """;

  static final String PUBLISH =
      """
      UPDATE view_studio.views
         SET version = version + 1,
             status = 'PUBLISHED',
             published_at = now(), published_by = ?,
             revision = revision + 1, updated_at = now(), updated_by = ?
       WHERE id = ? AND realm = ? AND revision = ?
      """;

  static final String DELETE = "DELETE FROM view_studio.views WHERE id = ? AND realm = ?";

  /**
   * Pre-filter for the widget in-use check: views of the realm whose content has, at any depth, an object with
   * {@code "Type": <name>}. The name is a bound jsonpath variable. This can over-match (for example a property value
   * that happens to be such an object); the caller confirms every candidate by walking {@code UI} / {@code Widgets}
   * in Java. It cannot under-match, because every {@code Properties} object is reachable through {@code .**}.
   */
  static final String CONTENT_CANDIDATES =
      """
      SELECT name, content_json::text AS content_json
        FROM view_studio.views
       WHERE realm = ?
         AND jsonb_path_exists(content_json, '$.** ? (@.Type == $w)', jsonb_build_object('w', ?::text))
       ORDER BY name COLLATE "C"
      """;

  /**
   * Views of the realm without parameters and content, ordered by name.
   *
   * @param includeDrafts false shows only views with status {@code PUBLISHED}
   * @param likePattern an escaped {@code ILIKE} pattern (escape character backslash) or null
   */
  public List<ViewRow> list(
      Connection c, String realm, boolean includeDrafts, String type, String status, String likePattern)
      throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(LIST)) {
      ps.setString(1, realm);
      ps.setBoolean(2, includeDrafts);
      Sql.setString(ps, 3, type);
      Sql.setString(ps, 4, type);
      Sql.setString(ps, 5, status);
      Sql.setString(ps, 6, status);
      Sql.setString(ps, 7, likePattern);
      Sql.setString(ps, 8, likePattern);
      Sql.setString(ps, 9, likePattern);
      List<ViewRow> out = new ArrayList<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(row(rs, false));
        }
      }
      return out;
    }
  }

  /** One view with its parameters and its content. */
  public Optional<ViewRow> find(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(FIND)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() ? Optional.of(row(rs, true)) : Optional.empty();
      }
    }
  }

  /** One view with its parameters and its content, by name. */
  public Optional<ViewRow> findByName(Connection c, String realm, String name) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(FIND_BY_NAME)) {
      ps.setString(1, realm);
      ps.setString(2, name);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() ? Optional.of(row(rs, true)) : Optional.empty();
      }
    }
  }

  /** The names among {@code names} that are views of the realm with status {@code PUBLISHED}. */
  public Set<String> publishedNames(Connection c, String realm, Collection<String> names) throws SQLException {
    Set<String> out = new HashSet<>();
    if (names.isEmpty()) {
      return out;
    }
    ArrayNode array = Json.newArray();
    names.forEach(array::add);
    try (PreparedStatement ps = c.prepareStatement(PUBLISHED_NAMES)) {
      ps.setString(1, realm);
      ps.setString(2, Json.write(array));
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(rs.getString(1));
        }
      }
    }
    return out;
  }

  /** View name to its {@code parameters}, for the views of the realm among {@code names} (any status). */
  public Map<String, JsonNode> parametersByName(Connection c, String realm, Collection<String> names)
      throws SQLException {
    Map<String, JsonNode> out = new HashMap<>();
    if (names.isEmpty()) {
      return out;
    }
    ArrayNode array = Json.newArray();
    names.forEach(array::add);
    try (PreparedStatement ps = c.prepareStatement(PARAMETERS_BY_NAME)) {
      ps.setString(1, realm);
      ps.setString(2, Json.write(array));
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.put(rs.getString(1), Json.parseStored(rs.getString(2)));
        }
      }
    }
    return out;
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

  public Optional<LayoutInfo> layoutInfo(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(LAYOUT_INFO)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      try (ResultSet rs = ps.executeQuery()) {
        if (!rs.next()) {
          return Optional.empty();
        }
        return Optional.of(
            new LayoutInfo(
                Sql.uuid(rs, "id"),
                rs.getString("name"),
                rs.getString("view_type"),
                Sql.uuid(rs, "layout_view_id")));
      }
    }
  }

  /** Names of the views of the realm that have {@code layoutId} as their layout. */
  public List<String> namesWithLayout(Connection c, String realm, UUID layoutId) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(NAMES_WITH_LAYOUT)) {
      ps.setString(1, realm);
      ps.setObject(2, layoutId);
      List<String> out = new ArrayList<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(rs.getString(1));
        }
      }
      return out;
    }
  }

  /** Views whose content may use the widget (see {@link #CONTENT_CANDIDATES}); confirm with a tree walk. */
  public List<ContentCandidate> contentCandidates(Connection c, String realm, String widgetName)
      throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(CONTENT_CANDIDATES)) {
      ps.setString(1, realm);
      ps.setString(2, widgetName);
      List<ContentCandidate> out = new ArrayList<>();
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(new ContentCandidate(rs.getString("name"), Json.parseStored(rs.getString("content_json"))));
        }
      }
      return out;
    }
  }

  /**
   * Inserts a new view (status {@code DRAFT}, version 0) under the realm's view lock: 413 {@code TOO_LARGE} when the realm already holds
   * {@link Limits#VIEWS_PER_REALM} views, 409 {@code CONFLICT} (path {@code name}) for a duplicate name.
   */
  public void insert(Connection c, NewView m) throws SQLException {
    Sql.lock(c, Sql.Lock.VIEWS, m.realm());
    if (count(c, m.realm()) >= Limits.VIEWS_PER_REALM) {
      throw ApiException.tooLarge(
          "View limit of the realm reached",
          List.of(new ApiException.Detail("name", "a realm holds at most " + Limits.VIEWS_PER_REALM + " views")));
    }
    try (PreparedStatement ps = c.prepareStatement(INSERT)) {
      ps.setObject(1, m.id());
      ps.setString(2, m.realm());
      ps.setString(3, m.name());
      ps.setString(4, m.displayName());
      Sql.setString(ps, 5, m.description());
      ps.setString(6, m.viewType());
      Sql.setUuid(ps, 7, m.layoutViewId());
      ps.setBoolean(8, m.useLayoutTheme());
      Sql.setUuid(ps, 9, m.themeId());
      Sql.setUuid(ps, 10, m.localizationTableId());
      ps.setString(11, Json.write(m.parameters()));
      ps.setString(12, Json.write(m.content()));
      Sql.setString(ps, 13, m.user());
      Sql.setString(ps, 14, m.user());
      ps.executeUpdate();
    } catch (SQLException e) {
      if (Sql.isUniqueViolation(e)) {
        throw ApiException.conflict(
            "A view with this name exists",
            List.of(new ApiException.Detail("name", "view " + m.name() + " already exists in this realm")));
      }
      throw e;
    }
  }

  /**
   * Updates the view if the stored revision is {@code expectedRevision}; otherwise 404 or 409. Status and version
   * are not changed.
   */
  public void update(Connection c, String realm, UUID id, int expectedRevision, ViewChange m)
      throws SQLException {
    int rows;
    try (PreparedStatement ps = c.prepareStatement(UPDATE)) {
      ps.setString(1, m.displayName());
      Sql.setString(ps, 2, m.description());
      ps.setString(3, m.viewType());
      Sql.setUuid(ps, 4, m.layoutViewId());
      ps.setBoolean(5, m.useLayoutTheme());
      Sql.setUuid(ps, 6, m.themeId());
      Sql.setString(ps, 7, m.parameters() == null ? null : Json.write(m.parameters()));
      Sql.setString(ps, 8, m.content() == null ? null : Json.write(m.content()));
      Sql.setString(ps, 9, m.user());
      ps.setObject(10, id);
      ps.setString(11, realm);
      ps.setInt(12, expectedRevision);
      rows = ps.executeUpdate();
    }
    if (rows == 0) {
      throw zeroRows(c, realm, id);
    }
  }

  /**
   * Publishes the current content (status {@code PUBLISHED}, {@code version + 1}) if the stored revision is
   * {@code expectedRevision}; otherwise 404 or 409.
   */
  public void publish(Connection c, String realm, UUID id, int expectedRevision, String user) throws SQLException {
    int rows;
    try (PreparedStatement ps = c.prepareStatement(PUBLISH)) {
      Sql.setString(ps, 1, user);
      Sql.setString(ps, 2, user);
      ps.setObject(3, id);
      ps.setString(4, realm);
      ps.setInt(5, expectedRevision);
      rows = ps.executeUpdate();
    }
    if (rows == 0) {
      throw zeroRows(c, realm, id);
    }
  }

  public boolean delete(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(DELETE)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      return ps.executeUpdate() > 0;
    }
  }

  private static ApiException zeroRows(Connection c, String realm, UUID id) throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(STATE)) {
      ps.setObject(1, id);
      ps.setString(2, realm);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() ? Stale.conflict(rs.getInt(1)) : ApiException.notFound("View not found");
      }
    }
  }

  private static ViewRow row(ResultSet rs, boolean withContent) throws SQLException {
    return new ViewRow(
        Sql.uuid(rs, "id"),
        rs.getString("realm"),
        rs.getString("name"),
        rs.getString("display_name"),
        rs.getString("description"),
        rs.getString("view_type"),
        Sql.uuid(rs, "layout_view_id"),
        rs.getBoolean("use_layout_theme"),
        Sql.uuid(rs, "theme_id"),
        Sql.uuid(rs, "localization_table_id"),
        rs.getInt("version"),
        rs.getString("status"),
        rs.getInt("revision"),
        rs.getBoolean("has_preview"),
        Sql.instant(rs, "created_at"),
        Sql.instant(rs, "updated_at"),
        rs.getString("created_by"),
        rs.getString("updated_by"),
        Sql.instant(rs, "published_at"),
        rs.getString("published_by"),
        withContent ? Json.parseStored(rs.getString("parameters_json")) : null,
        withContent ? Json.parseStored(rs.getString("content_json")) : null);
  }
}
