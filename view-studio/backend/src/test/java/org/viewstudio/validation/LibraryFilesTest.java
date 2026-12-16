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

import java.nio.charset.StandardCharsets;
import java.util.Optional;
import org.viewstudio.testing.TestCase;
import org.viewstudio.validation.LibraryFiles.Format;

public class LibraryFilesTest extends TestCase {

  public void testContentTypeToFormat() {
    assertEquals(Optional.of(Format.ESM), LibraryFiles.formatForContentType("text/javascript"), "text/javascript");
    assertEquals(
        Optional.of(Format.ESM), LibraryFiles.formatForContentType("application/javascript"), "application/javascript");
    assertEquals(Optional.of(Format.CSS), LibraryFiles.formatForContentType("text/css"), "text/css");
    assertEquals(
        Optional.of(Format.ESM), LibraryFiles.formatForContentType("Text/JavaScript; charset=UTF-8"), "case, charset");
    assertEquals(
        Optional.of(Format.CSS), LibraryFiles.formatForContentType("  text/css ; charset=utf-8"), "whitespace");
    assertEquals(Optional.empty(), LibraryFiles.formatForContentType("application/json"), "json");
    assertEquals(Optional.empty(), LibraryFiles.formatForContentType("text/plain"), "plain");
    assertEquals(Optional.empty(), LibraryFiles.formatForContentType("application/x-javascript"), "legacy type");
    assertEquals(Optional.empty(), LibraryFiles.formatForContentType("text/javascript2"), "prefix only");
    assertEquals(Optional.empty(), LibraryFiles.formatForContentType(""), "empty");
    assertEquals(Optional.empty(), LibraryFiles.formatForContentType(";charset=utf-8"), "parameters only");
    assertEquals(Optional.empty(), LibraryFiles.formatForContentType(null), "null");
  }

  public void testExtensionMatchesFormat() {
    assertTrue(LibraryFiles.extensionMatches("echarts.esm.min.js", Format.ESM), ".js is ESM");
    assertTrue(LibraryFiles.extensionMatches("lib.mjs", Format.ESM), ".mjs is ESM");
    assertFalse(LibraryFiles.extensionMatches("style.css", Format.ESM), ".css is not ESM");
    assertTrue(LibraryFiles.extensionMatches("style.css", Format.CSS), ".css is CSS");
    assertFalse(LibraryFiles.extensionMatches("lib.js", Format.CSS), ".js is not CSS");
    assertFalse(LibraryFiles.extensionMatches("lib.JS", Format.ESM), "upper case extension (strict)");
    assertFalse(LibraryFiles.extensionMatches(null, Format.ESM), "null");
    assertTrue(LibraryFiles.extensionMatches("chart.umd.js", Format.UMD), ".js is UMD");
    assertFalse(LibraryFiles.extensionMatches("chart.mjs", Format.UMD), ".mjs is a module, not UMD");
    assertFalse(LibraryFiles.extensionMatches("chart.css", Format.UMD), ".css is not UMD");
  }

  public void testParseFormat() {
    assertEquals(Optional.of(Format.ESM), LibraryFiles.parseFormat("ESM"), "ESM");
    assertEquals(Optional.of(Format.UMD), LibraryFiles.parseFormat("UMD"), "UMD");
    assertEquals(Optional.of(Format.CSS), LibraryFiles.parseFormat("CSS"), "CSS");
    assertEquals(Optional.empty(), LibraryFiles.parseFormat("umd"), "case sensitive");
    assertEquals(Optional.empty(), LibraryFiles.parseFormat("CJS"), "unknown");
    assertEquals(Optional.empty(), LibraryFiles.parseFormat(null), "null");
    assertTrue(Format.ESM.isJavaScript() && Format.UMD.isJavaScript() && !Format.CSS.isJavaScript(), "isJavaScript");
  }

  public void testUploadFormat() {
    assertEquals(Format.ESM, LibraryFiles.uploadFormat("text/javascript", null).format(), "JavaScript defaults to ESM");
    assertEquals(Format.ESM, LibraryFiles.uploadFormat("application/javascript", " ").format(), "blank parameter");
    assertEquals(Format.CSS, LibraryFiles.uploadFormat("text/css", null).format(), "CSS");
    assertEquals(Format.UMD, LibraryFiles.uploadFormat("text/javascript", "UMD").format(), "UMD by parameter");
    assertEquals(
        Format.UMD, LibraryFiles.uploadFormat("application/javascript; charset=utf-8", "UMD").format(), "UMD, charset");
    assertEquals(Format.ESM, LibraryFiles.uploadFormat("text/javascript", "ESM").format(), "explicit ESM");
    assertEquals(Format.CSS, LibraryFiles.uploadFormat("text/css", "CSS").format(), "explicit CSS");

    LibraryFiles.UploadFormat f = LibraryFiles.uploadFormat("text/css", "UMD");
    assertFalse(f.isValid(), "UMD with text/css");
    assertEquals("format", f.problemPath(), "path");
    assertEquals("UMD needs a JavaScript Content-Type", f.problem(), "message");
    f = LibraryFiles.uploadFormat("text/javascript", "CSS");
    assertEquals("CSS needs a text/css Content-Type", f.problem(), "CSS with JavaScript");
    f = LibraryFiles.uploadFormat("text/javascript", "umd");
    assertEquals("format", f.problemPath(), "unknown value path");
    assertEquals("must be ESM, UMD or CSS", f.problem(), "unknown value");
    f = LibraryFiles.uploadFormat("application/json", "UMD");
    assertEquals("Content-Type", f.problemPath(), "content type checked first");
    assertFalse(f.isValid(), "invalid");
  }

  public void testUtf8Validity() {
    assertTrue(LibraryFiles.isValidUtf8("export default 1;".getBytes(StandardCharsets.US_ASCII)), "ASCII");
    assertTrue(
        LibraryFiles.isValidUtf8("äöü € 😀".getBytes(StandardCharsets.UTF_8)),
        "multi-byte and 4-byte sequences");
    assertTrue(LibraryFiles.isValidUtf8(new byte[0]), "empty");
    assertTrue(LibraryFiles.isValidUtf8(new byte[] {(byte) 0xEF, (byte) 0xBB, (byte) 0xBF, 'a'}), "BOM");
    assertFalse(LibraryFiles.isValidUtf8(new byte[] {(byte) 0xC3}), "truncated sequence");
    assertFalse(LibraryFiles.isValidUtf8(new byte[] {(byte) 0xC0, (byte) 0xAF}), "overlong encoding");
    assertFalse(LibraryFiles.isValidUtf8(new byte[] {(byte) 0xED, (byte) 0xA0, (byte) 0x80}), "encoded surrogate");
    assertFalse(LibraryFiles.isValidUtf8(new byte[] {(byte) 0xFF}), "invalid byte");
    assertFalse(LibraryFiles.isValidUtf8("ä".getBytes(StandardCharsets.ISO_8859_1)), "Latin-1 text");
  }

  public void testNulByte() {
    assertTrue(LibraryFiles.containsNul(new byte[] {'a', 0, 'b'}), "NUL inside");
    assertFalse(LibraryFiles.containsNul("abc".getBytes(StandardCharsets.UTF_8)), "no NUL");
    assertFalse(LibraryFiles.containsNul(new byte[0]), "empty");
  }

  public void testSha256() {
    // FIPS 180-2 test vectors.
    assertEquals(
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        LibraryFiles.sha256Hex(new byte[0]),
        "empty input");
    assertEquals(
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        LibraryFiles.sha256Hex("abc".getBytes(StandardCharsets.US_ASCII)),
        "abc");
  }
}
