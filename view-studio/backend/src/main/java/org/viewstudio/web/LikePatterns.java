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

/**
 * Builds the bound value of a {@code ... ILIKE ? ESCAPE '\'} condition for a literal substring search (docs/api.md
 * docs/api.md, Conventions: {@code %}, {@code _} and {@code \} have no wildcard meaning). The SQL text stays constant; only
 * the value built here is bound.
 */
public final class LikePatterns {

  private LikePatterns() {}

  /** Escapes {@code \}, {@code %} and {@code _} with a backslash. */
  public static String escape(String literal) {
    StringBuilder b = new StringBuilder(literal.length() + 8);
    for (int i = 0; i < literal.length(); i++) {
      char ch = literal.charAt(i);
      if (ch == '\\' || ch == '%' || ch == '_') {
        b.append('\\');
      }
      b.append(ch);
    }
    return b.toString();
  }

  /** The pattern of a "contains" search, or null when {@code q} is null or empty (no filter). */
  public static String contains(String q) {
    if (q == null || q.isEmpty()) {
      return null;
    }
    return "%" + escape(q) + "%";
  }
}
