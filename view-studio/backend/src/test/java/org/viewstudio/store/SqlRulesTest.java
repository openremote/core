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

import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import org.viewstudio.testing.TestCase;

/**
 * Static checks of every SQL constant of the stores: each statement that reads or writes rows filters on
 * {@code realm = ?} (inserts name the realm column), every table is schema qualified, and list statements never
 * select code, content, manifests or BYTEA columns.
 */
public class SqlRulesTest extends TestCase {

  private record Statement(String name, String sql) {}

  private static List<Statement> statements() throws IllegalAccessException {
    List<Statement> out = new ArrayList<>();
    for (Class<?> type : List.of(
            WidgetStore.class,
            LibraryStore.class,
            ViewStore.class,
            MenuStore.class,
            LocalizationStore.class,
            ThemeStore.class,
            StateStore.class,
            PackagingStore.class,
            Sql.class)) {
      for (Field f : type.getDeclaredFields()) {
        int mod = f.getModifiers();
        if (Modifier.isStatic(mod) && Modifier.isFinal(mod) && f.getType() == String.class) {
          f.setAccessible(true);
          String sql = (String) f.get(null);
          String head = sql.strip().toUpperCase(Locale.ROOT);
          if (head.startsWith("SELECT") || head.startsWith("INSERT") || head.startsWith("UPDATE")
              || head.startsWith("DELETE")) {
            out.add(new Statement(type.getSimpleName() + "." + f.getName(), sql));
          }
        }
      }
    }
    return out;
  }

  public void testEveryRowStatementFiltersOnRealm() throws IllegalAccessException {
    List<Statement> all = statements();
    assertTrue(all.size() >= 55, "statements found: " + all.size());
    for (Statement s : all) {
      String sql = s.sql().replaceAll("\\s+", " ");
      if (!sql.contains("view_studio.")) {
        // Only the advisory lock statement touches no table.
        assertTrue(sql.contains("pg_advisory_xact_lock"), s.name() + " touches no table: " + sql);
        continue;
      }
      if (sql.strip().toUpperCase(Locale.ROOT).startsWith("INSERT")) {
        assertTrue(sql.contains("(id, realm,"), s.name() + " inserts the realm");
      } else {
        assertTrue(sql.contains("realm = ?"), s.name() + " filters on realm: " + sql);
      }
      assertFalse(
          sql.matches(".*\\b(FROM|JOIN|INTO|UPDATE) (?!view_studio\\.)[a-z_]+\\b.*"),
          s.name() + " schema qualified: " + sql);
    }
  }

  public void testListsNeverSelectHeavyColumns() {
    for (String sql : List.of(WidgetStore.LIST, LibraryStore.LIST, ViewStore.LIST, MenuStore.LIST)) {
      assertFalse(sql.substring(0, sql.indexOf("FROM")).contains("items_json"), "list selects items_json: " + sql);
      // NULL tests yield booleans (hasDraft, hasPreview) without reading the value.
      String select =
          sql.substring(0, sql.indexOf("FROM"))
              .replace("(draft_code IS NOT NULL)", "")
              .replace("(preview_png IS NOT NULL)", "");
      for (String heavy : List.of("_code", "_css", "manifest_json", "content_json", "parameters_json", "parameters")) {
        assertFalse(select.contains(heavy), "list selects " + heavy + ": " + select);
      }
      assertFalse(select.matches("(?s).*\\bcontent\\b.*"), "list selects the library content: " + select);
      assertFalse(select.contains("preview_png"), "list selects preview_png");
    }
  }

  public void testLikeUsesBackslashEscape() {
    for (String sql : List.of(WidgetStore.LIST, ViewStore.LIST, MenuStore.LIST)) {
      assertTrue(sql.contains("ILIKE ? ESCAPE '\\'"), "escape clause in " + sql);
    }
  }

  public void testMenuWritesTakeTheMenuLockAndNameListsAreBoundAsJson() {
    assertTrue(Sql.Lock.MENUS.key != Sql.Lock.VIEWS.key && Sql.Lock.MENUS.key != Sql.Lock.BUILTINS.key, "own key");
    for (String sql : List.of(MenuStore.FIND_BY_NAMES, ViewStore.PUBLISHED_NAMES)) {
      assertTrue(sql.contains("IN (SELECT jsonb_array_elements_text(?::jsonb))"), "names bound as JSON: " + sql);
    }
    assertTrue(ViewStore.PUBLISHED_NAMES.contains("status = 'PUBLISHED'"), "only published views count");
    assertTrue(MenuStore.REFERENCE_CANDIDATES.contains("id <> ?"), "a menu does not block its own delete");
  }

  public void testPackagingStatements() {
    // Name filters are bound as JSON; the usage pre-filter reads the stored JSON text, never a heavy BYTEA column.
    for (String sql : List.of(PackagingStore.VIEWS, PackagingStore.MENUS, PackagingStore.STATES, PackagingStore.WIDGETS,
        ViewStore.PARAMETERS_BY_NAME)) {
      assertTrue(sql.contains("IN (SELECT jsonb_array_elements_text(?::jsonb))"), "names bound as JSON: " + sql);
      assertFalse(sql.contains("preview_png") || sql.contains("content,") || sql.contains("draft_code"), "light: " + sql);
    }
    // Widget code is read by its own statement, for user widgets only; the general widget scan stays light.
    assertTrue(PackagingStore.WIDGET_CODE.contains("NOT is_builtin")
        && PackagingStore.WIDGET_CODE.contains("CASE WHEN version > 0 THEN published_code ELSE draft_code END")
        && PackagingStore.WIDGET_CODE.contains("IN (SELECT jsonb_array_elements_text(?::jsonb))"), "widget code scan");
    assertFalse(PackagingStore.WIDGET_CODE.contains("manifest_json ?"), "no jsonb ? operator in a prepared statement");
    // The joined layout and theme rows must belong to the same realm.
    assertTrue(PackagingStore.VIEWS.contains("l.realm = v.realm") && PackagingStore.VIEWS.contains("t.realm = v.realm"),
        "joins stay in the realm");
  }

  public void testPresentationStatements() {
    // Lists never read the token or rule maps; the counts come from the database.
    for (String sql : List.of(LocalizationStore.LIST, ThemeStore.LIST, StateStore.LIST)) {
      String select = sql.substring(0, sql.indexOf("FROM view_studio."));
      assertFalse(select.contains("tokens_json::text") || select.contains("rules_json::text"), "list reads a map: " + sql);
    }
    for (String sql : List.of(ThemeStore.LIST, StateStore.LIST, StateStore.LIST_FULL)) {
      assertTrue(sql.contains("ILIKE ? ESCAPE '\\'"), "escape clause in " + sql);
    }
    // Every localization statement names the table (one per realm, docs/presentation.md, "Layers and lookup").
    for (String sql :
        List.of(
            LocalizationStore.LIST,
            LocalizationStore.FIND,
            LocalizationStore.FIND_MANY,
            LocalizationStore.LOCALES,
            LocalizationStore.COUNT,
            LocalizationStore.UPDATE,
            LocalizationStore.DELETE)) {
      assertTrue(sql.contains("name = ?"), "filters on the table name: " + sql);
    }
    assertTrue(LocalizationStore.FIND_MANY.contains("IN (SELECT jsonb_array_elements_text(?::jsonb))"), "bound as JSON");
    // Writes that name a revision check it in the statement.
    for (String sql :
        List.of(
            LocalizationStore.UPDATE,
            LocalizationStore.DELETE,
            ThemeStore.UPDATE,
            ThemeStore.DELETE,
            StateStore.UPDATE,
            StateStore.DELETE)) {
      assertTrue(sql.contains("revision = ?"), "revision checked: " + sql);
    }
    assertTrue(ThemeStore.CLEAR_DEFAULT.contains("id <> ?"), "the default flag of the theme itself stays");
    assertTrue(ThemeStore.EXISTS_FOR_SHARE.endsWith("FOR SHARE"), "a view save locks the theme row");
    assertTrue(
        Sql.Lock.LOCALIZATION.key != Sql.Lock.THEMES.key && Sql.Lock.THEMES.key != Sql.Lock.STATES.key,
        "own lock keys");
  }
}
