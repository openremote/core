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

package org.viewstudio.testing;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.List;
import java.util.Objects;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;

/**
 * Base class of the tests: assertion helpers that count the assertions made. A new instance is created for every
 * test method, so the count is per test.
 */
public abstract class TestCase {

  /** Thrown by a failed assertion. */
  public static final class AssertionFailed extends RuntimeException {
    private static final long serialVersionUID = 1L;

    AssertionFailed(String message) {
      super(message);
    }
  }

  /** Something that may throw. */
  @FunctionalInterface
  public interface Action {
    void run() throws Exception;
  }

  private int assertions;

  public final int assertionCount() {
    return assertions;
  }

  protected final void fail(String message) {
    throw new AssertionFailed(message);
  }

  protected final void assertTrue(boolean condition, String message) {
    assertions++;
    if (!condition) {
      throw new AssertionFailed(message);
    }
  }

  protected final void assertFalse(boolean condition, String message) {
    assertTrue(!condition, message);
  }

  protected final void assertEquals(Object expected, Object actual, String message) {
    assertions++;
    if (!Objects.equals(expected, actual)) {
      throw new AssertionFailed(message + ": expected <" + expected + "> but was <" + actual + ">");
    }
  }

  protected final <T extends Throwable> T assertThrows(Class<T> type, Action action, String message) {
    assertions++;
    try {
      action.run();
    } catch (Throwable t) {
      if (type.isInstance(t)) {
        return type.cast(t);
      }
      throw new AssertionFailed(message + ": expected " + type.getSimpleName() + " but got " + t);
    }
    throw new AssertionFailed(message + ": expected " + type.getSimpleName() + " but nothing was thrown");
  }

  /** Asserts that the action throws an {@link ApiException} with the given status and returns it. */
  protected final ApiException assertApiError(int status, Action action, String message) {
    ApiException e = assertThrows(ApiException.class, action, message);
    assertEquals(status, e.getStatus(), message + " (status)");
    return e;
  }

  /** Asserts that {@code details} has an entry with exactly this path whose message contains the fragment. */
  protected final void assertProblem(List<ApiException.Detail> details, String path, String fragment) {
    assertions++;
    for (ApiException.Detail d : details) {
      if (d.path().equals(path) && d.message().contains(fragment)) {
        return;
      }
    }
    throw new AssertionFailed("expected problem at " + path + " containing '" + fragment + "' in " + details);
  }

  /** Asserts that {@code details} is empty. */
  protected final void assertValid(List<ApiException.Detail> details, String message) {
    assertions++;
    if (!details.isEmpty()) {
      throw new AssertionFailed(message + ": expected no problems but got " + details);
    }
  }

  /** Parses JSON test data. */
  protected static JsonNode json(String text) {
    return Json.parse(text);
  }

  protected static ObjectNode obj(String text) {
    return (ObjectNode) Json.parse(text);
  }
}
