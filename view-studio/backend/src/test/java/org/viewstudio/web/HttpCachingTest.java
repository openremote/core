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

import org.viewstudio.testing.TestCase;

public class HttpCachingTest extends TestCase {

  private static final String TAG = "\"abc-1\"";

  public void testNoHeaderDoesNotMatch() {
    assertFalse(HttpCaching.matches(null, TAG), "null header");
    assertFalse(HttpCaching.matches("", TAG), "empty header");
    assertFalse(HttpCaching.matches("   ", TAG), "blank header");
  }

  public void testExactAndWeakMatch() {
    assertTrue(HttpCaching.matches(TAG, TAG), "exact");
    assertTrue(HttpCaching.matches("W/" + TAG, TAG), "weak prefix on the request side");
    assertTrue(HttpCaching.matches(TAG, "W/" + TAG), "weak prefix on the current side");
    assertTrue(HttpCaching.matches("  " + TAG + "  ", TAG), "surrounding spaces");
  }

  public void testListOfTags() {
    assertTrue(HttpCaching.matches("\"x\", " + TAG + ", \"y\"", TAG), "in the middle of a list");
    assertTrue(HttpCaching.matches("\"x\",W/" + TAG, TAG), "weak in a list without spaces");
    assertFalse(HttpCaching.matches("\"x\", \"y\"", TAG), "not in the list");
    assertFalse(HttpCaching.matches(",,", TAG), "empty list members");
  }

  public void testStar() {
    assertTrue(HttpCaching.matches("*", TAG), "star");
    assertTrue(HttpCaching.matches("\"x\", *", TAG), "star in a list");
  }

  public void testQuotesMatter() {
    assertFalse(HttpCaching.matches("abc-1", TAG), "unquoted is a different tag");
    assertFalse(HttpCaching.matches("\"abc-2\"", TAG), "other version");
    assertFalse(HttpCaching.matches("\"ABC-1\"", TAG), "case sensitive");
  }

  public void testStrong() {
    assertEquals("\"a-2\"", HttpCaching.strong("a-2"), "quoted");
  }
}
