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

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import org.viewstudio.testing.TestCase;

public class BoundedReadTest extends TestCase {

  /** A stream of {@code size} bytes that counts how many were read. */
  private static final class CountingStream extends InputStream {
    final long size;
    long read;

    CountingStream(long size) {
      this.size = size;
    }

    @Override
    public int read() {
      if (read >= size) {
        return -1;
      }
      read++;
      return 'a';
    }

    @Override
    public int read(byte[] b, int off, int len) {
      if (read >= size) {
        return -1;
      }
      int n = (int) Math.min(len, size - read);
      for (int i = 0; i < n; i++) {
        b[off + i] = 'a';
      }
      read += n;
      return n;
    }
  }

  public void testReadsUpToTheLimit() throws IOException {
    assertEquals(10, BoundedRead.read(new ByteArrayInputStream(new byte[10]), 10).length, "exactly the limit");
    assertEquals(0, BoundedRead.read(new ByteArrayInputStream(new byte[0]), 10).length, "empty");
    assertEquals(0, BoundedRead.read(null, 10).length, "null stream");
  }

  public void testStopsOneByteAfterTheLimit() throws IOException {
    CountingStream s = new CountingStream(1_000_000);
    assertEquals(null, BoundedRead.read(s, 100_000), "over the limit");
    assertEquals(100_001L, s.read, "never reads more than limit + 1 bytes");
  }

  public void testLargeLimitSmallBody() throws IOException {
    CountingStream s = new CountingStream(200_000);
    assertEquals(200_000, BoundedRead.read(s, 10_485_760).length, "multi chunk read");
  }

  public void testDrainIsBounded() {
    CountingStream s = new CountingStream(1_000_000);
    BoundedRead.drain(s, 300_000);
    assertEquals(300_000L, s.read, "drains at most max bytes");
    CountingStream small = new CountingStream(10);
    BoundedRead.drain(small, 300_000);
    assertEquals(10L, small.read, "stops at the end");
  }

  public void testDeclaredOver() {
    assertFalse(BoundedRead.declaredOver(null, 10), "absent");
    assertFalse(BoundedRead.declaredOver("10", 10), "equal");
    assertTrue(BoundedRead.declaredOver("11", 10), "over");
    assertTrue(BoundedRead.declaredOver(" 11 ", 10), "spaces");
    assertFalse(BoundedRead.declaredOver("abc", 10), "malformed is not trusted");
    assertFalse(BoundedRead.declaredOver("-5", 10), "negative is malformed");
    assertTrue(BoundedRead.declaredOver("99999999999999999999999", 10), "huge");
  }
}
