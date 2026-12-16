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

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;

/** Reads a request body with a size limit, never holding more than {@code limit + 1} bytes. */
public final class BoundedRead {

  private static final int CHUNK = 64 * 1024;

  private BoundedRead() {}

  /**
   * Reads the whole stream if it has at most {@code limit} bytes; returns null as soon as byte {@code limit + 1}
   * has been read (the rest of the stream is left unread). A null stream reads as empty.
   */
  public static byte[] read(InputStream in, int limit) throws IOException {
    if (in == null) {
      return new byte[0];
    }
    ByteArrayOutputStream out = new ByteArrayOutputStream(Math.min(limit + 1, CHUNK));
    byte[] buffer = new byte[CHUNK];
    long total = 0;
    while (true) {
      int want = (int) Math.min(buffer.length, (long) limit + 1 - total);
      int n = in.read(buffer, 0, want);
      if (n < 0) {
        return out.toByteArray();
      }
      total += n;
      if (total > limit) {
        return null;
      }
      out.write(buffer, 0, n);
    }
  }

  /**
   * Reads and discards at most {@code max} further bytes, so that an early error answer does not leave a large
   * unread request body on the connection. I/O errors are ignored (the answer is already decided).
   */
  public static void drain(InputStream in, long max) {
    if (in == null) {
      return;
    }
    byte[] buffer = new byte[CHUNK];
    long skipped = 0;
    try {
      while (skipped < max) {
        int n = in.read(buffer, 0, (int) Math.min(buffer.length, max - skipped));
        if (n < 0) {
          return;
        }
        skipped += n;
      }
    } catch (IOException ignored) {
      // The client may have closed the connection; nothing to do.
    }
  }

  /**
   * True if a {@code Content-Length} header value declares more than {@code limit} bytes. A missing or malformed
   * value is not over the limit (the stream is still read with the limit).
   */
  public static boolean declaredOver(String contentLength, long limit) {
    if (contentLength == null || contentLength.isBlank()) {
      return false;
    }
    String v = contentLength.strip();
    if (!v.chars().allMatch(ch -> ch >= '0' && ch <= '9')) {
      return false;
    }
    // More than 18 digits does not fit a long safely and is far over any limit.
    return v.length() > 18 || Long.parseLong(v) > limit;
  }
}
