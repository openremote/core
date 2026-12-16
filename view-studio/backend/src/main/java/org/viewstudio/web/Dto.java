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

package org.viewstudio.web;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.time.Instant;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.UUID;
import org.viewstudio.Limits;
import org.viewstudio.ViewStudioService;
import org.viewstudio.api.Json;
import org.viewstudio.store.LibraryStore.LibraryRow;
import org.viewstudio.store.MenuStore.MenuRow;
import org.viewstudio.store.StateStore.StateRow;
import org.viewstudio.store.ThemeStore.ThemeRow;
import org.viewstudio.store.ViewStore.LayoutInfo;
import org.viewstudio.store.ViewStore.ViewRow;
import org.viewstudio.store.WidgetStore.WidgetCode;
import org.viewstudio.store.WidgetStore.WidgetRow;

/**
 * Response bodies of docs/api.md, built from store rows. Rules: property names and order as in docs/api.md; a field that
 * does not apply (null in the row) is omitted, never {@code null}; arrays ({@code dependencies},
 * {@code usedByWidgets}) are always present (docs/api.md, Conventions); timestamps are ISO-8601 instants in UTC.
 */
public final class Dto {

  private Dto() {}

  // ---------------------------------------------------------------------------------------------------------------
  // info

  /** The body of {@code GET /info}. */
  public static ObjectNode info(String realm, int schemaVersion, Roles.Caller caller) {
    ObjectNode o = Json.newObject();
    o.put("name", ViewStudioService.NAME);
    o.put("version", ViewStudioService.VERSION);
    o.put("schemaVersion", schemaVersion);
    o.put("realm", realm);
    o.set("limits", Limits.toJson());
    ObjectNode p = o.putObject("permissions");
    p.put("read", caller.canRead());
    p.put("writeViews", caller.canWriteViews());
    p.put("writeWidgets", caller.canWriteWidgets());
    return o;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // widgets

  /** Widget summary (list item). */
  public static ObjectNode widgetSummary(WidgetRow w) {
    ObjectNode o = Json.newObject();
    o.put("id", w.id().toString());
    o.put("realm", w.realm());
    o.put("name", w.name());
    o.put("displayName", w.displayName());
    putIfSet(o, "category", w.category());
    putIfSet(o, "icon", w.icon());
    o.put("isBuiltin", w.isBuiltin());
    o.put("isContainer", w.isContainer());
    o.put("version", w.version());
    o.put("status", w.status());
    o.set("dependencies", strings(w.dependencies()));
    o.put("revision", w.revision());
    o.put("hasDraft", w.hasDraft());
    putTime(o, "createdAt", w.createdAt());
    putTime(o, "updatedAt", w.updatedAt());
    putIfSet(o, "createdBy", w.createdBy());
    putIfSet(o, "updatedBy", w.updatedBy());
    putTime(o, "publishedAt", w.publishedAt());
    putIfSet(o, "publishedBy", w.publishedBy());
    return o;
  }

  /**
   * Full widget: the summary plus {@code published} (only when {@code version > 0}) and, if {@code withDraft}
   * (callers with A), {@code draft}.
   */
  public static ObjectNode widgetFull(WidgetRow w, boolean withDraft) {
    ObjectNode o = widgetSummary(w);
    if (w.version() > 0 && w.published() != null) {
      o.set("published", code(w.published()));
    }
    if (withDraft && w.draft() != null) {
      o.set("draft", code(w.draft()));
    }
    return o;
  }

  private static ObjectNode code(WidgetCode c) {
    ObjectNode o = Json.newObject();
    o.put("code", c.code() == null ? "" : c.code());
    o.put("css", c.css() == null ? "" : c.css());
    if (c.manifest() != null) {
      o.set("manifest", c.manifest());
    }
    return o;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // libraries

  /**
   * Library object; {@code usedByWidgets} is always present. {@code url} is the download URL as the caller can call it
   * (with {@code targetRealm} when the request named one).
   */
  public static ObjectNode library(LibraryRow l, List<String> usedByWidgets, RequestRealm scope) {
    if (!scope.realm().equals(l.realm())) {
      throw new IllegalArgumentException("library of another realm");
    }
    ObjectNode o = Json.newObject();
    o.put("id", l.id().toString());
    o.put("realm", l.realm());
    o.put("packageName", l.packageName());
    o.put("version", l.version());
    o.put("format", l.format());
    o.put("entryFile", l.entryFile());
    o.put("contentType", l.contentType());
    o.put("sha256", l.sha256());
    o.put("sizeBytes", l.sizeBytes());
    o.put("url", ImportMaps.url(scope, l.packageName(), l.version(), l.entryFile()));
    o.set("usedByWidgets", strings(usedByWidgets));
    putTime(o, "createdAt", l.createdAt());
    putIfSet(o, "createdBy", l.createdBy());
    return o;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // views

  /** View summary (list item). */
  public static ObjectNode viewSummary(ViewRow m) {
    ObjectNode o = Json.newObject();
    o.put("id", m.id().toString());
    o.put("realm", m.realm());
    o.put("name", m.name());
    o.put("displayName", m.displayName());
    putIfSet(o, "description", m.description());
    o.put("viewType", m.viewType());
    putIfSet(o, "layoutViewId", m.layoutViewId());
    o.put("useLayoutTheme", m.useLayoutTheme());
    putIfSet(o, "themeId", m.themeId());
    putIfSet(o, "localizationTableId", m.localizationTableId());
    o.put("version", m.version());
    o.put("status", m.status());
    o.put("revision", m.revision());
    o.put("hasPreview", m.hasPreview());
    putTime(o, "createdAt", m.createdAt());
    putTime(o, "updatedAt", m.updatedAt());
    putIfSet(o, "createdBy", m.createdBy());
    putIfSet(o, "updatedBy", m.updatedBy());
    putTime(o, "publishedAt", m.publishedAt());
    putIfSet(o, "publishedBy", m.publishedBy());
    return o;
  }

  /** Full view: the summary plus {@code parameters} ({@code {}} when none) and {@code content}. */
  public static ObjectNode viewFull(ViewRow m) {
    ObjectNode o = viewSummary(m);
    o.set("parameters", m.parameters() == null ? Json.newObject() : m.parameters());
    if (m.content() != null) {
      o.set("content", m.content());
    }
    return o;
  }

  /**
   * The runtime read of a view ({@code GET /views/by-name/{name}/runtime}, {@code GET /views/{id}/runtime}): the full
   * view plus, when the view names a layout, {@code layout: {"id", "name"}} (omitted when there is no layout or the
   * layout row is gone) and, when the view names a theme, {@code theme: {"id", "name", "revision", "tokens"}}
   * (docs/presentation.md, "Themes"; omitted when there is none).
   */
  public static ObjectNode viewRuntime(ViewRow m, LayoutInfo layout, ThemeRow theme) {
    ObjectNode o = viewFull(m);
    if (layout != null) {
      ObjectNode l = Json.newObject();
      l.put("id", layout.id().toString());
      l.put("name", layout.name());
      o.set("layout", l);
    }
    if (theme != null) {
      o.set("theme", themeShort(theme));
    }
    return o;
  }

  /** {@link #viewRuntime(ViewRow, LayoutInfo, ThemeRow)} without a theme. */
  public static ObjectNode viewRuntime(ViewRow m, LayoutInfo layout) {
    return viewRuntime(m, layout, null);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // themes (docs/presentation.md, "Themes")

  /** The short form of a theme: {@code {"id", "name", "revision", "tokens"}} (runtime reads, {@code /themes/default}). */
  public static ObjectNode themeShort(ThemeRow t) {
    ObjectNode o = Json.newObject();
    o.put("id", t.id().toString());
    o.put("name", t.name());
    o.put("revision", t.revision());
    o.set("tokens", t.tokens() == null ? Json.newObject() : t.tokens());
    return o;
  }

  private static ObjectNode themeBase(ThemeRow t) {
    ObjectNode o = Json.newObject();
    o.put("id", t.id().toString());
    o.put("realm", t.realm());
    o.put("name", t.name());
    o.put("displayName", t.displayName());
    putIfSet(o, "description", t.description());
    o.put("isDefault", t.isDefault());
    return o;
  }

  private static void putAudit(ObjectNode o, int revision, Instant createdAt, Instant updatedAt, String createdBy,
      String updatedBy) {
    o.put("revision", revision);
    putTime(o, "createdAt", createdAt);
    putTime(o, "updatedAt", updatedAt);
    putIfSet(o, "createdBy", createdBy);
    putIfSet(o, "updatedBy", updatedBy);
  }

  /** List item of {@code GET /themes}: no {@code tokens}, but {@code tokenCount} and {@code usedBy}. */
  public static ObjectNode themeSummary(ThemeRow t) {
    ObjectNode o = themeBase(t);
    o.put("tokenCount", t.tokenCount());
    o.put("usedBy", t.usedBy() == null ? 0 : t.usedBy());
    putAudit(o, t.revision(), t.createdAt(), t.updatedAt(), t.createdBy(), t.updatedBy());
    return o;
  }

  /** The full theme object. */
  public static ObjectNode themeFull(ThemeRow t) {
    ObjectNode o = themeBase(t);
    o.set("tokens", t.tokens() == null ? Json.newObject() : t.tokens());
    putAudit(o, t.revision(), t.createdAt(), t.updatedAt(), t.createdBy(), t.updatedBy());
    return o;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // state definitions (docs/presentation.md, "State definitions")

  private static ObjectNode stateBase(StateRow s) {
    ObjectNode o = Json.newObject();
    o.put("id", s.id().toString());
    o.put("realm", s.realm());
    o.put("name", s.name());
    o.put("displayName", s.displayName());
    putIfSet(o, "description", s.description());
    o.put("baseType", s.baseType());
    return o;
  }

  /** List item of {@code GET /states}: no {@code rules}, but {@code ruleCount}. */
  public static ObjectNode stateSummary(StateRow s) {
    ObjectNode o = stateBase(s);
    o.put("ruleCount", s.ruleCount());
    putAudit(o, s.revision(), s.createdAt(), s.updatedAt(), s.createdBy(), s.updatedBy());
    return o;
  }

  /** The full state definition. */
  public static ObjectNode stateFull(StateRow s) {
    ObjectNode o = stateBase(s);
    o.set("rules", s.rules() == null ? Json.newArray() : s.rules());
    putAudit(o, s.revision(), s.createdAt(), s.updatedAt(), s.createdBy(), s.updatedBy());
    return o;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // localization (docs/presentation.md, "Layers and lookup")

  /**
   * An entry of {@code GET /localization}: {@code {"locale", "keys", "revision", "updatedAt"?, "updatedBy"?,
   * "readOnly"}}.
   */
  public static ObjectNode localeSummary(
      String locale, int keys, int revision, Instant updatedAt, String updatedBy, boolean readOnly) {
    ObjectNode o = Json.newObject();
    o.put("locale", locale);
    o.put("keys", keys);
    o.put("revision", revision);
    putTime(o, "updatedAt", updatedAt);
    putIfSet(o, "updatedBy", updatedBy);
    o.put("readOnly", readOnly);
    return o;
  }

  /** The body of {@code GET /localization/{locale}}: {@code {"locale", "revision", "readOnly", "tokens"}}. */
  public static ObjectNode localeTable(String locale, int revision, boolean readOnly, JsonNode tokens) {
    ObjectNode o = Json.newObject();
    o.put("locale", locale);
    o.put("revision", revision);
    o.put("readOnly", readOnly);
    o.set("tokens", tokens == null ? Json.newObject() : tokens);
    return o;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // menus

  /** Menu summary (list item): everything but {@code items}; {@code allowedRoles} is always present. */
  public static ObjectNode menuSummary(MenuRow m) {
    ObjectNode o = Json.newObject();
    o.put("id", m.id().toString());
    o.put("realm", m.realm());
    o.put("name", m.name());
    putIfSet(o, "label", m.label());
    putIfSet(o, "icon", m.icon());
    o.set("allowedRoles", m.allowedRoles() == null ? Json.newArray() : m.allowedRoles());
    o.put("revision", m.revision());
    putTime(o, "createdAt", m.createdAt());
    putTime(o, "updatedAt", m.updatedAt());
    putIfSet(o, "createdBy", m.createdBy());
    putIfSet(o, "updatedBy", m.updatedBy());
    return o;
  }

  /** Full menu: the summary plus {@code items} ({@code []} when none). */
  public static ObjectNode menuFull(MenuRow m) {
    ObjectNode o = menuSummary(m);
    o.set("items", m.items() == null ? Json.newArray() : m.items());
    return o;
  }

  // ---------------------------------------------------------------------------------------------------------------

  /** ISO-8601 instant in UTC, for example {@code 2026-12-15T10:00:00.123456Z}. */
  public static String time(Instant t) {
    return DateTimeFormatter.ISO_INSTANT.format(t);
  }

  private static void putTime(ObjectNode o, String key, Instant t) {
    if (t != null) {
      o.put(key, time(t));
    }
  }

  private static void putIfSet(ObjectNode o, String key, String value) {
    if (value != null) {
      o.put(key, value);
    }
  }

  private static void putIfSet(ObjectNode o, String key, UUID value) {
    if (value != null) {
      o.put(key, value.toString());
    }
  }

  private static ArrayNode strings(List<String> values) {
    ArrayNode a = Json.newArray();
    if (values != null) {
      values.forEach(a::add);
    }
    return a;
  }
}
