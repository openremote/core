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

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Optional;
import org.viewstudio.testing.TestCase;

public class VersionsTest extends TestCase {

  private void less(String a, String b) {
    assertEquals(-1, Versions.compare(a, b), a + " < " + b);
    assertEquals(1, Versions.compare(b, a), b + " > " + a);
  }

  public void testNumericOrder() {
    less("1.0.0", "1.0.1");
    less("1.0.1", "1.1.0");
    less("1.1.0", "2.0.0");
    less("1.9.0", "1.10.0");
    less("0.0.9", "0.0.10");
    less("9.0.0", "12345678901234567890.0.0");
    assertEquals(0, Versions.compare("1.2.3", "1.2.3"), "equal");
  }

  public void testPreRelease() {
    less("1.0.0-beta", "1.0.0");
    less("1.0.0-rc.1", "1.0.0");
    less("1.0.0-alpha", "1.0.0-beta");
    // Lexical comparison of the suffix (docs/api.md): "beta.10" sorts before "beta.9".
    less("1.0.0-beta.10", "1.0.0-beta.9");
    less("1.0.0", "1.0.1-alpha");
  }

  public void testLeadingZerosKeepATotalOrder() {
    int c = Versions.compare("01.0.0", "1.0.0");
    assertTrue(c != 0, "numerically equal but different text is not 0 (consistent with equals)");
    assertEquals(-c, Versions.compare("1.0.0", "01.0.0"), "antisymmetric");
  }

  public void testSortingAndHighest() {
    List<String> v = new ArrayList<>(List.of("1.10.0", "1.2.0", "1.10.0-rc.1", "0.9.9", "2.0.0-alpha", "1.2.0-beta"));
    Collections.shuffle(v, new java.util.Random(42));
    v.sort(Versions.ORDER);
    assertEquals(List.of("0.9.9", "1.2.0-beta", "1.2.0", "1.10.0-rc.1", "1.10.0", "2.0.0-alpha"), v, "sorted");
    assertEquals(Optional.of("2.0.0-alpha"), Versions.highest(v), "highest");
    assertEquals(Optional.of("5.5.0"), Versions.highest(List.of("5.5.0-rc.1", "5.5.0", "5.4.9")), "release wins");
    assertEquals(Optional.empty(), Versions.highest(List.of()), "empty");
  }

  public void testInvalidVersionThrows() {
    assertThrows(IllegalArgumentException.class, () -> Versions.compare("1.0", "1.0.0"), "invalid left");
    assertThrows(IllegalArgumentException.class, () -> Versions.compare("1.0.0", "v1"), "invalid right");
  }
}
