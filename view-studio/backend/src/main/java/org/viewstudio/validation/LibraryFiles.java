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

import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Locale;
import java.util.Optional;

/** Checks for uploaded library files (docs/api.md, Libraries; docs/architecture.md, "Security"). */
public final class LibraryFiles {

  /** Library format, stored in {@code widget_libraries.format}. */
  public enum Format {
    /** ES module, imported by widgets through the import map ({@code imports}). */
    ESM,
    /** Style sheet ({@code styles} of the import map). */
    CSS,
    /** Classic script (universal module definition), loaded by a script element ({@code scripts}). */
    UMD;

    /** True for the formats stored with a JavaScript content type (ESM and UMD). */
    public boolean isJavaScript() {
      return this != CSS;
    }
  }

  private LibraryFiles() {}

  /**
   * The default format for a {@code Content-Type} header value: {@code text/javascript} and
   * {@code application/javascript} give ESM, {@code text/css} gives CSS. Parameters ({@code ; charset=utf-8}) are
   * ignored, the media type is compared case insensitively after trimming. Anything else (including null) is empty.
   * UMD is never a default: it is chosen with the upload parameter {@code format} ({@link #uploadFormat}).
   */
  public static Optional<Format> formatForContentType(String contentType) {
    String media = mediaType(contentType);
    if (media == null) {
      return Optional.empty();
    }
    return switch (media) {
      case "text/javascript", "application/javascript" -> Optional.of(Format.ESM);
      case "text/css" -> Optional.of(Format.CSS);
      default -> Optional.empty();
    };
  }

  /** A format name, exactly {@code ESM}, {@code CSS} or {@code UMD} (case sensitive); empty otherwise. */
  public static Optional<Format> parseFormat(String name) {
    if (name == null) {
      return Optional.empty();
    }
    for (Format f : Format.values()) {
      if (f.name().equals(name)) {
        return Optional.of(f);
      }
    }
    return Optional.empty();
  }

  /** Outcome of {@link #uploadFormat}: the format, or the request member and the problem. */
  public record UploadFormat(Format format, String problemPath, String problem) {
    public boolean isValid() {
      return format != null;
    }
  }

  /**
   * The format of an upload from its {@code Content-Type} and the optional query parameter {@code format}
   * (null or blank = absent). Without the parameter the default of {@link #formatForContentType} applies. With it,
   * {@code UMD} and {@code ESM} need a JavaScript content type and {@code CSS} needs {@code text/css}.
   */
  public static UploadFormat uploadFormat(String contentType, String formatParameter) {
    Optional<Format> byType = formatForContentType(contentType);
    if (byType.isEmpty()) {
      return new UploadFormat(
          null, "Content-Type", "must be text/javascript, application/javascript (ESM or UMD) or text/css (CSS)");
    }
    if (formatParameter == null || formatParameter.isBlank()) {
      return new UploadFormat(byType.get(), null, null);
    }
    Optional<Format> asked = parseFormat(formatParameter);
    if (asked.isEmpty()) {
      return new UploadFormat(null, "format", "must be ESM, UMD or CSS");
    }
    if (asked.get().isJavaScript() != byType.get().isJavaScript()) {
      return new UploadFormat(
          null, "format", asked.get() + " needs a " + (asked.get().isJavaScript() ? "JavaScript" : "text/css")
              + " Content-Type");
    }
    return new UploadFormat(asked.get(), null, null);
  }

  /** The media type of a {@code Content-Type} value, lower case, without parameters; null for null or blank. */
  public static String mediaType(String contentType) {
    if (contentType == null) {
      return null;
    }
    int semi = contentType.indexOf(';');
    String media = (semi < 0 ? contentType : contentType.substring(0, semi)).trim().toLowerCase(Locale.ROOT);
    return media.isEmpty() ? null : media;
  }

  /**
   * True if the file name ends with an extension of the format: {@code .js} or {@code .mjs} for ESM, {@code .js}
   * for UMD (a classic script is not a module), {@code .css} for CSS. The comparison is case sensitive (lower case
   * extensions only), matching {@link Names#isLibraryFileName}.
   */
  public static boolean extensionMatches(String fileName, Format format) {
    if (fileName == null) {
      return false;
    }
    return switch (format) {
      case ESM -> fileName.endsWith(".js") || fileName.endsWith(".mjs");
      case CSS -> fileName.endsWith(".css");
      case UMD -> fileName.endsWith(".js");
    };
  }

  /** True if the bytes are well formed UTF-8 (strict decoder: malformed or unmappable input is rejected). */
  public static boolean isValidUtf8(byte[] bytes) {
    try {
      StandardCharsets.UTF_8
          .newDecoder()
          .onMalformedInput(CodingErrorAction.REPORT)
          .onUnmappableCharacter(CodingErrorAction.REPORT)
          .decode(ByteBuffer.wrap(bytes));
      return true;
    } catch (CharacterCodingException e) {
      return false;
    }
  }

  /** True if the bytes contain a NUL byte. */
  public static boolean containsNul(byte[] bytes) {
    for (byte b : bytes) {
      if (b == 0) {
        return true;
      }
    }
    return false;
  }

  /** Lower case hex SHA-256 of the bytes (64 characters). */
  public static String sha256Hex(byte[] bytes) {
    try {
      return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
    } catch (NoSuchAlgorithmException e) {
      // Every Java platform must support SHA-256.
      throw new IllegalStateException("SHA-256 not available", e);
    }
  }
}
