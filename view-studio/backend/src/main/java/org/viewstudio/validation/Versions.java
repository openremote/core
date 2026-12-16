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

import java.math.BigInteger;
import java.util.Collection;
import java.util.Comparator;
import java.util.Optional;

/**
 * Ordering of library versions ({@link Names#VERSION}), as docs/api.md defines it for the import map: numeric comparison
 * of major, minor and patch (of any length, compared as integers so {@code 1.10.0 > 1.9.0} and {@code 01.0.0} equals
 * {@code 1.0.0} numerically); a version with a pre-release suffix is lower than the same version without one; two
 * pre-release suffixes are compared lexically ({@link String#compareTo}, so {@code beta.10 < beta.9}).
 *
 * <p>When two versions are numerically equal but differ in text (only possible with leading zeros), the plain text
 * order decides, so that the order is total and consistent with {@code equals}.
 */
public final class Versions {

  /** Comparator over valid version strings; throws {@link IllegalArgumentException} for an invalid one. */
  public static final Comparator<String> ORDER = Versions::compare;

  private Versions() {}

  public static int compare(String a, String b) {
    Parsed pa = parse(a);
    Parsed pb = parse(b);
    int c = pa.major.compareTo(pb.major);
    if (c == 0) {
      c = pa.minor.compareTo(pb.minor);
    }
    if (c == 0) {
      c = pa.patch.compareTo(pb.patch);
    }
    if (c == 0) {
      if (pa.pre == null && pb.pre != null) {
        c = 1;
      } else if (pa.pre != null && pb.pre == null) {
        c = -1;
      } else if (pa.pre != null) {
        c = pa.pre.compareTo(pb.pre);
      }
    }
    if (c == 0) {
      c = a.compareTo(b);
    }
    return Integer.signum(c);
  }

  /** The highest of the given valid versions, or empty for an empty collection. */
  public static Optional<String> highest(Collection<String> versions) {
    return versions.stream().max(ORDER);
  }

  private record Parsed(BigInteger major, BigInteger minor, BigInteger patch, String pre) {}

  private static Parsed parse(String v) {
    if (!Names.isVersion(v)) {
      throw new IllegalArgumentException("invalid version: " + v);
    }
    int dash = v.indexOf('-');
    String core = dash < 0 ? v : v.substring(0, dash);
    String pre = dash < 0 ? null : v.substring(dash + 1);
    String[] parts = core.split("\\.");
    return new Parsed(new BigInteger(parts[0]), new BigInteger(parts[1]), new BigInteger(parts[2]), pre);
  }
}
