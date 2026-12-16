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

package org.viewstudio;

import com.fasterxml.jackson.databind.node.ObjectNode;
import org.viewstudio.api.Json;

/** The limits published by {@code GET /info} (docs/api.md). Sizes are in bytes. */
public final class Limits {

  public static final int WIDGET_CODE_BYTES = 1_048_576;
  public static final int WIDGET_CSS_BYTES = 262_144;
  public static final int MANIFEST_BYTES = 65_536;
  public static final int VIEW_CONTENT_BYTES = 2_097_152;
  public static final int LIBRARY_FILE_BYTES = 10_485_760;
  public static final long LIBRARY_REALM_BYTES = 209_715_200L;
  public static final int WIDGETS_PER_REALM = 2000;
  public static final int VIEWS_PER_REALM = 5000;

  // Localization, themes and states (docs/presentation.md). Not part of the limits object of GET /info, whose members docs/api.md fixes.

  /** Request body of a localization write ({@code PUT} or {@code PATCH /localization/{locale}}). */
  public static final int LOCALIZATION_BODY_BYTES = 1_048_576;
  /** Keys of one locale row. */
  public static final int LOCALIZATION_KEYS = 5000;
  /** Locale rows of a realm ({@code default} included); not fixed by the contract, a guard against misuse. */
  public static final int LOCALES_PER_REALM = 200;
  /** Themes of a realm; not fixed by the contract, a guard against misuse. */
  public static final int THEMES_PER_REALM = 500;
  /** State definitions of a realm; not fixed by the contract, a guard against misuse. */
  public static final int STATES_PER_REALM = 1000;

  // Dependencies, export and import (docs/packaging.md). Not part of the limits object of GET /info either.

  /** Objects of one dependency closure (export and {@code GET /dependencies?deep=true}); beyond it 400. */
  public static final int CLOSURE_OBJECTS = 2000;
  /** {@code usedBy} entries in a 409 {@code IN_USE} answer of a delete ({@code count} gives the full number). */
  public static final int IN_USE_LISTED = 50;
  /** Paths kept per {@code via} entry of a dependency and per {@code usedBy} entry. */
  public static final int REFERENCE_PATHS = 20;
  /** A bundle: uncompressed bytes of all entries together, and the request body of an import. */
  public static final int BUNDLE_BYTES = 67_108_864;
  /** A bundle: ZIP entries at most. */
  public static final int BUNDLE_ENTRIES = 5000;
  /** {@code bundle.json} at most (uncompressed). */
  public static final int BUNDLE_MANIFEST_BYTES = 4_194_304;
  /** One JSON document of a bundle (view, menu, theme, state) at most (uncompressed). */
  public static final int BUNDLE_DOCUMENT_BYTES = 4_194_304;
  /** One localization file of a bundle at most (uncompressed). */
  public static final int BUNDLE_LOCALE_BYTES = 8_388_608;
  /** Roots of one export. */
  public static final int EXPORT_ROOTS = 200;
  /** {@code asset=} mappings of one import. */
  public static final int IMPORT_ASSET_MAPPINGS = 200;

  private Limits() {}

  /** The {@code limits} object of {@code GET /info}, with the property names and order of docs/api.md. */
  public static ObjectNode toJson() {
    ObjectNode o = Json.newObject();
    o.put("widgetCodeBytes", WIDGET_CODE_BYTES);
    o.put("widgetCssBytes", WIDGET_CSS_BYTES);
    o.put("manifestBytes", MANIFEST_BYTES);
    o.put("viewContentBytes", VIEW_CONTENT_BYTES);
    o.put("libraryFileBytes", LIBRARY_FILE_BYTES);
    o.put("libraryRealmBytes", LIBRARY_REALM_BYTES);
    o.put("widgetsPerRealm", WIDGETS_PER_REALM);
    o.put("viewsPerRealm", VIEWS_PER_REALM);
    return o;
  }
}
