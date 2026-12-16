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

public class LikePatternsTest extends TestCase {

  public void testEscape() {
    assertEquals("abc", LikePatterns.escape("abc"), "plain");
    assertEquals("50\\%", LikePatterns.escape("50%"), "percent");
    assertEquals("a\\_b", LikePatterns.escape("a_b"), "underscore");
    assertEquals("a\\\\b", LikePatterns.escape("a\\b"), "backslash");
    assertEquals("\\\\\\%\\_", LikePatterns.escape("\\%_"), "all three");
    assertEquals("' OR '1'='1", LikePatterns.escape("' OR '1'='1"), "quotes are bound, not escaped");
  }

  public void testContains() {
    assertEquals(null, LikePatterns.contains(null), "null is no filter");
    assertEquals(null, LikePatterns.contains(""), "empty is no filter");
    assertEquals("%line%", LikePatterns.contains("line"), "substring");
    assertEquals("%\\%%", LikePatterns.contains("%"), "a lone percent is literal");
    assertEquals("%\\_%", LikePatterns.contains("_"), "a lone underscore is literal");
    assertEquals("%\\\\%", LikePatterns.contains("\\"), "a lone backslash is literal");
  }
}
