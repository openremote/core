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
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.List;
import java.util.Set;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.api.Problems;

/**
 * Reads the members of a request body object and collects every problem with the member name as its path
 * (docs/api.md, error detail paths), so that one 400 answer lists all of them. Unknown members are reported on construction.
 * {@code null} and absent are the same (docs/api.md conventions).
 */
public final class RequestFields {

  public static final int DISPLAY_NAME_MAX = 120;
  public static final int CATEGORY_MAX = 60;
  public static final int DESCRIPTION_MAX = 2000;

  private final ObjectNode body;
  private final Problems problems = new Problems("");

  public RequestFields(ObjectNode body, Set<String> allowed) {
    this.body = body;
    Json.rejectUnknown(body, allowed, "", problems);
  }

  /** A string member; adds "is required" when required and absent, "must be a string" for other types. */
  public String string(String key, boolean required) {
    JsonNode v = body.get(key);
    if (Json.isAbsent(v)) {
      if (required) {
        problems.add(key, "is required");
      }
      return null;
    }
    if (!v.isTextual()) {
      problems.add(key, "must be a string");
      return null;
    }
    return v.textValue();
  }

  /** An integer member (no fraction, within the int range). */
  public Integer integer(String key, boolean required) {
    JsonNode v = body.get(key);
    if (Json.isAbsent(v)) {
      if (required) {
        problems.add(key, "is required");
      }
      return null;
    }
    if (!v.isIntegralNumber() || !v.canConvertToInt()) {
      problems.add(key, "must be an integer");
      return null;
    }
    return v.intValue();
  }

  public Boolean bool(String key) {
    JsonNode v = body.get(key);
    if (Json.isAbsent(v)) {
      return null;
    }
    if (!v.isBoolean()) {
      problems.add(key, "must be a boolean");
      return null;
    }
    return v.booleanValue();
  }

  /** Any JSON member, or null when absent; the type is checked by the caller's validator. */
  public JsonNode node(String key) {
    JsonNode v = body.get(key);
    return Json.isAbsent(v) ? null : v;
  }

  public void add(String path, String message) {
    problems.add(path, message);
  }

  public void addAll(List<ApiException.Detail> details) {
    for (ApiException.Detail d : details) {
      problems.add(d.path(), d.message());
    }
  }

  public boolean hasProblems() {
    return !problems.isEmpty();
  }

  /** The problems collected so far (paths relative to the body). */
  public List<ApiException.Detail> problems() {
    return problems.details();
  }

  /** Throws 400 {@code VALIDATION_FAILED} with all collected problems, if any. */
  public void throwIfAny() {
    problems.throwIfAny("Request is invalid");
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Field rules shared by the resources (pure). Each returns null when the value is acceptable.

  /** Display names: not blank, at most {@value #DISPLAY_NAME_MAX} code points. */
  public static String displayNameProblem(String s) {
    return textProblem(s, DISPLAY_NAME_MAX);
  }

  /** Categories: not blank, at most {@value #CATEGORY_MAX} code points. */
  public static String categoryProblem(String s) {
    return textProblem(s, CATEGORY_MAX);
  }

  /** Descriptions: at most {@value #DESCRIPTION_MAX} code points (empty is allowed and means "not set"). */
  public static String descriptionProblem(String s) {
    return s.codePointCount(0, s.length()) > DESCRIPTION_MAX
        ? "at most " + DESCRIPTION_MAX + " characters"
        : null;
  }

  private static String textProblem(String s, int max) {
    if (s.isBlank()) {
      return "must not be blank";
    }
    if (s.codePointCount(0, s.length()) > max) {
      return "at most " + max + " characters";
    }
    return null;
  }
}
