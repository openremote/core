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

package org.viewstudio.validation;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.api.Problems;

/**
 * Rules of theme tokens (docs/presentation.md, "Themes"). A theme is a set of CSS custom properties that the runtime writes as
 * inline properties; the server does not know a token catalogue (it lives in the frontend), it only makes sure that
 * a value cannot leave its property or load anything.
 *
 * <ul>
 *   <li>At most {@value #MAX_TOKENS} entries.
 *   <li>Name: {@link #TOKEN_NAME}, at most {@value #NAME_MAX} characters.
 *   <li>Value: a string of 1..{@value #VALUE_MAX} characters without leading or trailing white space, without the
 *       characters {@code ; { } < > \}, without any control character (line breaks included) and without the
 *       fragments of {@link #FORBIDDEN_FRAGMENTS} (case insensitive). Besides the contract's {@code url(},
 *       {@code expression(}, {@code @import} and {@code javascript:} the server also refuses {@code image(},
 *       {@code image-set(} and {@code src(}: these CSS functions accept a plain string as an address and would load
 *       it without {@code url(}.
 * </ul>
 */
public final class ThemeValidator {

  public static final int MAX_TOKENS = 200;
  public static final int NAME_MAX = 64;
  public static final int VALUE_MAX = 200;

  /** Token names: View Studio ({@code --vs-}) and Manager ({@code --or-}) custom properties. */
  public static final Pattern TOKEN_NAME = Pattern.compile("^--(vs|or)-[a-z0-9]+(-[a-z0-9]+)*$");

  static final String FORBIDDEN_CHARACTERS = ";{}<>\\";

  /** Refused anywhere in a value, compared in lower case. */
  public static final List<String> FORBIDDEN_FRAGMENTS =
      List.of("url(", "expression(", "@import", "javascript:", "image(", "image-set(", "src(");

  private ThemeValidator() {}

  public static boolean isTokenName(String s) {
    return s != null && s.length() <= NAME_MAX && TOKEN_NAME.matcher(s).matches();
  }

  /** The problem of a token name, or null. */
  public static String tokenNameProblem(String s) {
    if (s.length() > NAME_MAX) {
      return "token name has more than " + NAME_MAX + " characters";
    }
    if (!TOKEN_NAME.matcher(s).matches()) {
      return "token name must match " + TOKEN_NAME.pattern();
    }
    return null;
  }

  /** The problem of a token value, or null. */
  public static String tokenValueProblem(String s) {
    int length = s.codePointCount(0, s.length());
    if (length == 0 || s.isBlank()) {
      return "must not be empty";
    }
    if (length > VALUE_MAX) {
      return "at most " + VALUE_MAX + " characters";
    }
    if (!s.equals(s.strip())) {
      return "must not start or end with white space";
    }
    for (int i = 0; i < s.length(); i++) {
      char ch = s.charAt(i);
      if (FORBIDDEN_CHARACTERS.indexOf(ch) >= 0) {
        return "must not contain " + ch;
      }
      if (Character.isISOControl(ch) || ch == ' ' || ch == ' ') {
        return "must not contain line breaks or control characters";
      }
    }
    String lower = s.toLowerCase(Locale.ROOT);
    for (String fragment : FORBIDDEN_FRAGMENTS) {
      if (lower.contains(fragment)) {
        return "must not contain " + fragment;
      }
    }
    return null;
  }

  /** Problems of a token map; {@code path} is the member name ({@code tokens}). */
  public static List<ApiException.Detail> validateTokens(JsonNode tokens, String path) {
    Problems p = new Problems(path);
    if (Json.isAbsent(tokens)) {
      return p.details();
    }
    if (!tokens.isObject()) {
      p.add(path, "must be an object");
      return p.details();
    }
    if (tokens.size() > MAX_TOKENS) {
      p.add(path, "at most " + MAX_TOKENS + " tokens");
    }
    for (Map.Entry<String, JsonNode> e : tokens.properties()) {
      String tp = Problems.child(path, e.getKey());
      String nameProblem = tokenNameProblem(e.getKey());
      if (nameProblem != null) {
        p.add(tp, nameProblem);
      }
      JsonNode v = e.getValue();
      if (v == null || !v.isTextual()) {
        p.add(tp, "must be a string");
      } else {
        String valueProblem = tokenValueProblem(v.textValue());
        if (valueProblem != null) {
          p.add(tp, valueProblem);
        }
      }
    }
    return p.details();
  }
}
