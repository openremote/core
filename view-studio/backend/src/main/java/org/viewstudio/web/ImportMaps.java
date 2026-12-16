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

import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.charset.StandardCharsets;
import java.util.Collection;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.SortedMap;
import java.util.TreeMap;
import org.viewstudio.api.Json;
import org.viewstudio.validation.LibraryFiles;
import org.viewstudio.validation.Names;
import org.viewstudio.validation.Versions;

/**
 * The realm import map of docs/api.md ({@code GET /importmap.json}) and the library URLs, as pure functions of the
 * realm's library rows.
 *
 * <ul>
 *   <li>{@code imports} holds the ESM libraries only, {@code styles} the CSS libraries and {@code scripts} the UMD
 *       libraries; all three are always present. Only {@code imports} is an import map in the browser's sense, so
 *       only ESM libraries resolve a bare import specifier of a widget ({@link ImportMap#resolveModule}).
 *   <li>Each library appears as {@code "<package>@<version>"}; the bare {@code "<package>"} maps to the highest
 *       version of that package in the same format, by {@link Versions#compare} (numeric major, minor, patch; a
 *       pre-release is lower than the same version without one).
 *   <li>URLs are {@code /api/<realm>/view-studio/libs/<package>/<version>/<entryFile>}, with the realm and the
 *       package as one percent-encoded path segment each ({@code @scope/name} becomes {@code %40scope%2Fname},
 *       docs/api.md, Libraries). For a request that named a target realm the URL is on the path realm and carries
 *       {@code ?targetRealm=<realm>} ({@link RequestRealm#url}), so the caller can fetch it as it is.
 *   <li>Keys are sorted, so the JSON text and its {@link ImportMap#etag()} only change when the set changes.
 * </ul>
 */
public final class ImportMaps {

  public static final String ESM = "ESM";
  public static final String CSS = "CSS";
  public static final String UMD = "UMD";

  /** What the import map needs of a library row. */
  public record LibraryRef(String packageName, String version, String format, String entryFile) {

    /** {@code package@version}, the form used in import map keys and widget dependencies. */
    public String key() {
      return packageName + "@" + version;
    }
  }

  /**
   * A built import map.
   *
   * @param imports specifier to URL for ESM libraries
   * @param styles specifier to URL for CSS libraries
   * @param scripts specifier to URL for UMD libraries
   * @param modules specifier to library for ESM libraries (the same keys as {@code imports})
   */
  public record ImportMap(
      SortedMap<String, String> imports,
      SortedMap<String, String> styles,
      SortedMap<String, String> scripts,
      Map<String, LibraryRef> modules) {

    /** The ESM library a module specifier resolves to (exact key lookup, as in a browser import map). */
    public Optional<LibraryRef> resolveModule(String specifier) {
      return Optional.ofNullable(modules.get(specifier));
    }

    public ObjectNode toJson() {
      ObjectNode root = Json.newObject();
      ObjectNode i = root.putObject("imports");
      imports.forEach(i::put);
      ObjectNode s = root.putObject("styles");
      styles.forEach(s::put);
      ObjectNode u = root.putObject("scripts");
      scripts.forEach(u::put);
      return root;
    }

    /** Strong entity tag: the SHA-256 of the JSON text (which contains the realm through the URLs). */
    public String etag() {
      return HttpCaching.strong(LibraryFiles.sha256Hex(Json.write(toJson()).getBytes(StandardCharsets.UTF_8)));
    }
  }

  /** Library list order (docs/api.md, Libraries): package name ascending, then version descending (numeric rule). */
  public static final Comparator<LibraryRef> LIST_ORDER =
      Comparator.comparing(LibraryRef::packageName).thenComparing(LibraryRef::version, ImportMaps::compareDescending);

  private ImportMaps() {}

  /**
   * Builds the import map of a realm from its libraries, with URLs on the realm's own path (for the checks that only
   * resolve specifiers: publish, built-in sync, import planning). Rows with an invalid stored version are skipped.
   */
  public static ImportMap build(String realm, Collection<LibraryRef> libraries) {
    return build(RequestRealm.of(realm), libraries);
  }

  /**
   * Builds the import map of the request's effective realm from its libraries, with URLs the caller can call
   * ({@link RequestRealm#url}). Rows with an invalid stored version are skipped.
   */
  public static ImportMap build(RequestRealm realm, Collection<LibraryRef> libraries) {
    Map<String, SortedMap<String, String>> byFormat =
        Map.of(ESM, new TreeMap<>(), CSS, new TreeMap<>(), UMD, new TreeMap<>());
    Map<String, Map<String, LibraryRef>> highest =
        Map.of(ESM, new HashMap<>(), CSS, new HashMap<>(), UMD, new HashMap<>());
    Map<String, LibraryRef> modules = new HashMap<>();
    for (LibraryRef lib : libraries) {
      SortedMap<String, String> target = byFormat.get(lib.format());
      if (target == null || !Names.isVersion(lib.version())) {
        continue;
      }
      target.put(lib.key(), url(realm, lib.packageName(), lib.version(), lib.entryFile()));
      if (ESM.equals(lib.format())) {
        modules.put(lib.key(), lib);
      }
      highest
          .get(lib.format())
          .merge(lib.packageName(), lib, (a, b) -> Versions.compare(a.version(), b.version()) >= 0 ? a : b);
    }
    highest.forEach(
        (format, perPackage) ->
            perPackage.forEach(
                (pkg, lib) -> {
                  byFormat.get(format).put(pkg, url(realm, pkg, lib.version(), lib.entryFile()));
                  if (ESM.equals(format)) {
                    modules.put(pkg, lib);
                  }
                }));
    return new ImportMap(
        Collections.unmodifiableSortedMap(byFormat.get(ESM)),
        Collections.unmodifiableSortedMap(byFormat.get(CSS)),
        Collections.unmodifiableSortedMap(byFormat.get(UMD)),
        Map.copyOf(modules));
  }

  /** Download URL of a library file, as the caller of the request can call it. */
  public static String url(RequestRealm realm, String packageName, String version, String file) {
    return realm.url(
        "/libs/" + encodeSegment(packageName) + "/" + encodeSegment(version) + "/" + encodeSegment(file));
  }

  /** {@code /api/<realm>/view-studio}, the realm percent-encoded. */
  public static String apiBase(String realm) {
    return "/api/" + encodeSegment(realm) + "/view-studio";
  }

  /**
   * Percent-encodes a path segment: every byte of the UTF-8 form except the unreserved characters
   * {@code A-Z a-z 0-9 - . _ ~} is written as {@code %XX} with upper case hex digits.
   */
  public static String encodeSegment(String segment) {
    StringBuilder b = new StringBuilder(segment.length() + 8);
    for (byte raw : segment.getBytes(StandardCharsets.UTF_8)) {
      int ch = raw & 0xff;
      if ((ch >= 'A' && ch <= 'Z')
          || (ch >= 'a' && ch <= 'z')
          || (ch >= '0' && ch <= '9')
          || ch == '-'
          || ch == '.'
          || ch == '_'
          || ch == '~') {
        b.append((char) ch);
      } else {
        b.append('%').append(Character.toUpperCase(Character.forDigit(ch >> 4, 16)));
        b.append(Character.toUpperCase(Character.forDigit(ch & 0xf, 16)));
      }
    }
    return b.toString();
  }

  private static int compareDescending(String a, String b) {
    boolean va = Names.isVersion(a);
    boolean vb = Names.isVersion(b);
    if (va && vb) {
      return Versions.compare(b, a);
    }
    // Invalid stored versions (not expected) sort after valid ones, by text.
    return va ? -1 : vb ? 1 : a.compareTo(b);
  }
}
