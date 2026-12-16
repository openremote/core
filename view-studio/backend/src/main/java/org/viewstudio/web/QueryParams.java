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

import org.viewstudio.api.ApiException;

/**
 * Query parameters of the localization, theme and state endpoints (docs/presentation.md): {@code revision} of a delete and the flags
 * {@code force} and {@code full}. Pure functions; a bad value is a 400 {@code VALIDATION_FAILED} with the parameter
 * name as the path.
 */
final class QueryParams {

  private QueryParams() {}

  /** {@code ?revision=}: required, a non-negative decimal integer. */
  static int revision(String text) {
    if (text == null || text.isBlank()) {
      throw ApiException.validation("Request is invalid", "revision", "is required");
    }
    if (!text.matches("[0-9]{1,9}")) {
      throw ApiException.validation("Request is invalid", "revision", "must be an integer");
    }
    return Integer.parseInt(text);
  }

  /** A boolean flag: absent or blank is false, otherwise {@code true} or {@code false}. */
  static boolean flag(String text, String name) {
    if (text == null || text.isBlank() || text.equals("false")) {
      return false;
    }
    if (text.equals("true")) {
      return true;
    }
    throw ApiException.validation("Request is invalid", name, "must be true or false");
  }
}
