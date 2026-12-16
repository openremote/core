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
 * Conditional GET support: {@code If-None-Match} evaluation (RFC 9110 section 13.1.2). For GET the weak comparison
 * applies, so a {@code W/} prefix on either side is ignored; {@code *} matches any current representation; the
 * header may list several entity tags separated by commas.
 */
public final class HttpCaching {

  private HttpCaching() {}

  /**
   * True if the {@code If-None-Match} header value matches the current entity tag (then the answer is 304).
   *
   * @param ifNoneMatch the header value, possibly null or blank
   * @param etag the current entity tag including its quotes, for example {@code "abc"}
   */
  public static boolean matches(String ifNoneMatch, String etag) {
    if (ifNoneMatch == null || ifNoneMatch.isBlank() || etag == null) {
      return false;
    }
    String current = opaque(etag.strip());
    for (String candidate : ifNoneMatch.split(",")) {
      String c = candidate.strip();
      if (c.equals("*")) {
        return true;
      }
      if (!c.isEmpty() && opaque(c).equals(current)) {
        return true;
      }
    }
    return false;
  }

  /** An entity tag without its weakness prefix. */
  static String opaque(String tag) {
    return tag.startsWith("W/") ? tag.substring(2) : tag;
  }

  /** A strong entity tag for an opaque value: the value in double quotes. */
  public static String strong(String value) {
    return "\"" + value + "\"";
  }
}
