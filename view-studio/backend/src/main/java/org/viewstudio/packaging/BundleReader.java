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

package org.viewstudio.packaging;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.api.Problems;
import org.viewstudio.validation.LibraryFiles;
import org.viewstudio.validation.LocalizationValidator;
import org.viewstudio.validation.Names;

/**
 * Reads a bundle from the bytes of a ZIP file (docs/packaging.md, "Bundle format" and "Import", rule 2). The input is hostile:
 *
 * <ul>
 *   <li>Everything happens in memory; nothing is written to disk and no path is ever derived from an entry name.
 *   <li>Every entry name is checked: names with {@code ..}, a leading {@code /}, a backslash, a drive prefix or a
 *       control character are refused, as are duplicate names and more than {@link Limits#BUNDLE_ENTRIES} entries.
 *   <li>Uncompressed bytes are counted while inflating: all entries together at most {@link Limits#BUNDLE_BYTES}, each
 *       read entry at most its own limit; reading stops at the first byte beyond (a ZIP bomb stops early). Declared
 *       sizes in the ZIP headers are never trusted.
 *   <li>Only the entries {@code bundle.json} names are kept. The file names in {@code bundle.json} must be exactly the
 *       canonical names of the bundle format (docs/packaging.md, "Bundle format"), so they are built from validated object names.
 *   <li>The SHA-256 of every item is verified; text files must be valid UTF-8 and JSON files strict JSON.
 *   <li>{@code formatVersion} other than 1 and a generator {@code schemaVersion} newer than the server's are refused.
 * </ul>
 *
 * Violations of a size or count limit answer 413 {@code TOO_LARGE}, everything else 400 {@code VALIDATION_FAILED}.
 * The content of the documents is not validated here; that is the import plan's job (with the normal validators).
 */
public final class BundleReader {

  static final String INVALID = "Bundle is invalid";
  static final String TOO_LARGE = "Bundle is too large";

  static final Pattern SHA256 = Pattern.compile("^[0-9a-f]{64}$");
  static final Pattern LIBRARY_FILE = Pattern.compile("^libraries/([1-9][0-9]{0,3})/(.+)$");
  static final Pattern DRIVE = Pattern.compile("^[A-Za-z]:.*");
  static final int MAX_ENTRY_NAME = 512;
  static final int MAX_TEXT = 200;

  /** What a file of {@code bundle.json} is: the item it belongs to and its own size limit. */
  private record Expected(String kind, String name, int limit) {}

  private BundleReader() {}

  /**
   * Reads and checks a bundle.
   *
   * @param zip the request body (the caller has bounded it to {@link Limits#BUNDLE_BYTES})
   * @param serverSchemaVersion the database schema version of this server
   */
  public static Bundle read(byte[] zip, int serverSchemaVersion) {
    byte[] manifestBytes = firstPass(zip);
    ObjectNode manifest = parseObject(manifestBytes, Bundle.MANIFEST);
    Problems p = new Problems(Bundle.MANIFEST);
    Header header = header(manifest, serverSchemaVersion, p);
    Map<String, Expected> expected = new LinkedHashMap<>();
    List<ObjectNode> items = items(manifest, expected, p);
    p.throwIfAny(INVALID);
    Map<String, byte[]> files = secondPass(zip, expected);
    for (String file : expected.keySet()) {
      if (!files.containsKey(file)) {
        p.add(file, "is named by bundle.json but not in the ZIP file");
      }
    }
    p.throwIfAny(INVALID);
    return assemble(header, items, files, p);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // ZIP passes

  /** Checks every entry name and the totals; returns the bytes of {@code bundle.json}. */
  private static byte[] firstPass(byte[] zip) {
    byte[] manifest = null;
    Set<String> names = new HashSet<>();
    long total = 0;
    int count = 0;
    try (ZipInputStream in = new ZipInputStream(new ByteArrayInputStream(zip), StandardCharsets.UTF_8)) {
      ZipEntry e;
      while ((e = in.getNextEntry()) != null) {
        String name = e.getName();
        checkName(name);
        if (!names.add(name)) {
          throw ApiException.validation(INVALID, shown(name), "duplicate entry name");
        }
        if (++count > Limits.BUNDLE_ENTRIES) {
          throw tooLarge("", "more than " + Limits.BUNDLE_ENTRIES + " entries");
        }
        if (Bundle.MANIFEST.equals(name)) {
          manifest = readBounded(in, Limits.BUNDLE_MANIFEST_BYTES, name, Limits.BUNDLE_BYTES - total);
          total += manifest.length;
        } else {
          total += skip(in, Limits.BUNDLE_BYTES - total);
        }
      }
    } catch (IOException | RuntimeException ex) {
      throw rethrow(ex);
    }
    if (count == 0) {
      throw ApiException.validation(INVALID, "", "not a ZIP file, or an empty one");
    }
    if (manifest == null) {
      throw ApiException.validation(INVALID, Bundle.MANIFEST, "is missing: this is not a View Studio bundle");
    }
    return manifest;
  }

  /** Reads the expected entries (each within its limit); every other entry is skipped, but counted. */
  private static Map<String, byte[]> secondPass(byte[] zip, Map<String, Expected> expected) {
    Map<String, byte[]> files = new HashMap<>();
    long total = 0;
    try (ZipInputStream in = new ZipInputStream(new ByteArrayInputStream(zip), StandardCharsets.UTF_8)) {
      ZipEntry e;
      while ((e = in.getNextEntry()) != null) {
        Expected x = expected.get(e.getName());
        if (x != null) {
          byte[] bytes = readBounded(in, x.limit(), e.getName(), Limits.BUNDLE_BYTES - total);
          total += bytes.length;
          files.put(e.getName(), bytes);
        } else {
          total += skip(in, Limits.BUNDLE_BYTES - total);
        }
      }
    } catch (IOException | RuntimeException ex) {
      throw rethrow(ex);
    }
    return files;
  }

  /** The problem with an entry name, as a 400; nothing for a good name. */
  static void checkName(String name) {
    String problem = nameProblem(name);
    if (problem != null) {
      throw ApiException.validation(INVALID, shown(name), problem);
    }
  }

  /** Null for an acceptable entry name, else the reason. */
  static String nameProblem(String name) {
    if (name == null || name.isEmpty()) {
      return "empty entry name";
    }
    if (name.length() > MAX_ENTRY_NAME) {
      return "entry name longer than " + MAX_ENTRY_NAME + " characters";
    }
    if (name.startsWith("/")) {
      return "entry name starts with /";
    }
    if (name.indexOf('\\') >= 0) {
      return "entry name contains a backslash";
    }
    if (DRIVE.matcher(name).matches()) {
      return "entry name starts with a drive prefix";
    }
    if (name.contains("..")) {
      return "entry name contains ..";
    }
    for (int i = 0; i < name.length(); i++) {
      char c = name.charAt(i);
      if (c < 0x20 || c == 0x7f) {
        return "entry name contains a control character";
      }
    }
    return null;
  }

  /**
   * Reads the current entry: at most {@code limit} bytes (413 beyond, path = the entry name) and at most
   * {@code remaining} bytes of the bundle total (413 beyond).
   */
  private static byte[] readBounded(ZipInputStream in, int limit, String name, long remaining) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    byte[] buf = new byte[8192];
    long n = 0;
    int r;
    while ((r = in.read(buf)) > 0) {
      n += r;
      if (n > limit) {
        throw tooLarge(shown(name), "more than " + limit + " bytes uncompressed");
      }
      if (n > remaining) {
        throw tooLarge("", "more than " + Limits.BUNDLE_BYTES + " bytes uncompressed");
      }
      out.write(buf, 0, r);
    }
    return out.toByteArray();
  }

  /** Inflates and discards the current entry, counting; 413 beyond {@code remaining}. */
  private static long skip(ZipInputStream in, long remaining) throws IOException {
    byte[] buf = new byte[8192];
    long n = 0;
    int r;
    while ((r = in.read(buf)) > 0) {
      n += r;
      if (n > remaining) {
        throw tooLarge("", "more than " + Limits.BUNDLE_BYTES + " bytes uncompressed");
      }
    }
    return n;
  }

  private static ApiException rethrow(Exception ex) {
    if (ex instanceof ApiException api) {
      return api;
    }
    // Truncated data, a bad header, a bad compressed stream, a malformed name: the message of the platform's ZIP
    // code is not echoed (it can contain bytes of the input).
    return ApiException.validation(INVALID, "", "not a readable ZIP file (truncated or corrupt)");
  }

  private static ApiException tooLarge(String path, String message) {
    return ApiException.tooLarge(TOO_LARGE, List.of(new ApiException.Detail(path, message)));
  }

  /** An entry name as it may appear in a detail path: shortened, never null. */
  static String shown(String name) {
    if (name == null) {
      return "";
    }
    return name.length() > MAX_TEXT ? name.substring(0, MAX_TEXT) + "..." : name;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // bundle.json

  private record Header(String createdAt, Bundle.Generator generator, List<DependencyScanner.Root> roots, ObjectNode requires) {}

  static final Set<String> ROOT_KINDS =
      Set.of(DependencyScanner.VIEW, DependencyScanner.MENU, DependencyScanner.WIDGET, DependencyScanner.THEME,
          DependencyScanner.STATE);

  private static Header header(ObjectNode m, int serverSchemaVersion, Problems p) {
    String root = Bundle.MANIFEST;
    JsonNode format = m.get("format");
    if (format == null || !Bundle.FORMAT.equals(format.textValue())) {
      throw ApiException.validation(INVALID, Problems.child(root, "format"), "must be " + Bundle.FORMAT);
    }
    JsonNode version = m.get("formatVersion");
    if (version == null || !version.isIntegralNumber() || version.asLong() != Bundle.FORMAT_VERSION) {
      throw ApiException.validation(
          INVALID,
          Problems.child(root, "formatVersion"),
          "unsupported format version; this server reads version " + Bundle.FORMAT_VERSION);
    }
    JsonNode g = m.get("generator");
    String gp = Problems.child(root, "generator");
    Bundle.Generator generator = null;
    if (g == null || !g.isObject()) {
      p.add(gp, "must be an object");
    } else {
      String name = text(g.get("name"), Problems.child(gp, "name"), 100, p);
      String gv = text(g.get("version"), Problems.child(gp, "version"), 64, p);
      JsonNode sv = g.get("schemaVersion");
      if (sv == null || !sv.isIntegralNumber() || sv.asLong() < 0 || sv.asLong() > Integer.MAX_VALUE) {
        p.add(Problems.child(gp, "schemaVersion"), "must be a non-negative integer");
      } else if (sv.asInt() > serverSchemaVersion) {
        throw ApiException.validation(
            INVALID,
            Problems.child(gp, "schemaVersion"),
            "the bundle was made by a newer View Studio (schema version " + sv.asInt() + "); this server has schema "
                + "version " + serverSchemaVersion + ". Update this server first.");
      } else if (name != null && gv != null) {
        generator = new Bundle.Generator(name, gv, sv.asInt());
      }
    }
    String createdAt = text(m.get("createdAt"), Problems.child(root, "createdAt"), 64, p);
    List<DependencyScanner.Root> roots = new ArrayList<>();
    JsonNode r = m.get("roots");
    String rp = Problems.child(root, "roots");
    if (r != null && !r.isNull()) {
      if (!r.isArray() || r.size() > Limits.EXPORT_ROOTS) {
        p.add(rp, "must be an array of at most " + Limits.EXPORT_ROOTS + " roots");
      } else {
        for (int i = 0; i < r.size(); i++) {
          JsonNode o = r.get(i);
          String ip = Problems.index(rp, i);
          String kind = o.isObject() ? o.path("kind").textValue() : null;
          String name = o.isObject() ? o.path("name").textValue() : null;
          if (kind == null || !ROOT_KINDS.contains(kind) || !Names.isWidgetName(name)) {
            p.add(ip, "must be {kind, name} with a known kind and a valid name");
          } else {
            roots.add(new DependencyScanner.Root(kind, name));
          }
        }
      }
    }
    JsonNode req = m.get("requires");
    ObjectNode requires = req != null && req.isObject() ? (ObjectNode) req : Json.newObject();
    return new Header(createdAt, generator, roots, requires);
  }

  private static List<ObjectNode> items(ObjectNode m, Map<String, Expected> expected, Problems p) {
    String ip = Problems.child(Bundle.MANIFEST, "items");
    JsonNode items = m.get("items");
    List<ObjectNode> out = new ArrayList<>();
    if (items == null || !items.isArray()) {
      p.add(ip, "must be an array");
      return out;
    }
    if (items.size() > Limits.BUNDLE_ENTRIES) {
      throw tooLarge(ip, "more than " + Limits.BUNDLE_ENTRIES + " items");
    }
    Set<String> seen = new HashSet<>();
    for (int i = 0; i < items.size(); i++) {
      JsonNode n = items.get(i);
      String path = Problems.index(ip, i);
      if (!n.isObject()) {
        p.add(path, "must be an object");
        continue;
      }
      ObjectNode item = (ObjectNode) n;
      String kind = item.path("kind").textValue();
      String name = item.path("name").textValue();
      if (kind == null || name == null) {
        p.add(path, "kind and name are required");
        continue;
      }
      if (!seen.add(kind + "\u0000" + name)) {
        p.add(path, "duplicate item " + kind + " " + shown(name));
        continue;
      }
      if (!sha(item, path, p)) {
        continue;
      }
      switch (kind) {
        case Bundle.VIEW, Bundle.MENU, Bundle.THEME, Bundle.STATE -> {
          if (!Names.isWidgetName(name)) {
            p.add(Problems.child(path, "name"), "must match " + Names.WIDGET_NAME.pattern());
            continue;
          }
          String file =
              switch (kind) {
                case Bundle.VIEW -> BundleWriter.viewFile(name);
                case Bundle.MENU -> BundleWriter.menuFile(name);
                case Bundle.THEME -> BundleWriter.themeFile(name);
                default -> BundleWriter.stateFile(name);
              };
          expect(item, "file", file, new Expected(kind, name, Limits.BUNDLE_DOCUMENT_BYTES), expected, path, p);
        }
        case Bundle.WIDGET -> {
          if (!Names.isWidgetName(name)) {
            p.add(Problems.child(path, "name"), "must match " + Names.WIDGET_NAME.pattern());
            continue;
          }
          JsonNode version = item.get("version");
          if (version == null || !version.isIntegralNumber() || version.asLong() < 0 || version.asLong() > Integer.MAX_VALUE) {
            p.add(Problems.child(path, "version"), "must be a non-negative integer");
          }
          JsonNode files = item.get("files");
          if (files == null || !files.isObject()) {
            p.add(Problems.child(path, "files"), "must be an object");
            continue;
          }
          String fp = Problems.child(path, "files");
          expect((ObjectNode) files, "manifest", BundleWriter.widgetFile(name, "manifest.json"),
              new Expected(kind, name, Limits.BUNDLE_DOCUMENT_BYTES), expected, fp, p);
          expect((ObjectNode) files, "code", BundleWriter.widgetFile(name, "widget.js"),
              new Expected(kind, name, Limits.WIDGET_CODE_BYTES), expected, fp, p);
          expect((ObjectNode) files, "css", BundleWriter.widgetFile(name, "widget.css"),
              new Expected(kind, name, Limits.WIDGET_CSS_BYTES), expected, fp, p);
        }
        case Bundle.LIBRARY -> library(item, name, expected, path, p);
        case Bundle.LOCALIZATION -> {
          if (!LocalizationValidator.isWritableLocale(name)) {
            p.add(Problems.child(path, "name"), "must be default or a language id (" + LocalizationValidator.LOCALE.pattern() + ")");
            continue;
          }
          expect(item, "file", BundleWriter.localizationFile(name),
              new Expected(kind, name, Limits.BUNDLE_LOCALE_BYTES), expected, path, p);
        }
        default -> {
          p.add(Problems.child(path, "kind"), "unknown item kind " + shown(kind));
          continue;
        }
      }
      out.add(item);
    }
    return out;
  }

  private static void library(ObjectNode item, String name, Map<String, Expected> expected, String path, Problems p) {
    String pkg = item.path("packageName").textValue();
    String version = item.path("version").textValue();
    String entryFile = item.path("entryFile").textValue();
    String format = item.path("format").textValue();
    String contentType = item.path("contentType").textValue();
    String file = item.path("file").textValue();
    boolean ok = true;
    if (!Names.isPackageName(pkg)) {
      p.add(Problems.child(path, "packageName"), "must match " + Names.PACKAGE_NAME.pattern());
      ok = false;
    }
    if (!Names.isVersion(version)) {
      p.add(Problems.child(path, "version"), "must match " + Names.VERSION.pattern());
      ok = false;
    }
    if (ok && !name.equals(pkg + "@" + version)) {
      p.add(Problems.child(path, "name"), "must be packageName@version");
      ok = false;
    }
    if (!Names.isLibraryFileName(entryFile)) {
      p.add(Problems.child(path, "entryFile"), "must match " + Names.LIBRARY_FILE.pattern());
      ok = false;
    }
    if (LibraryFiles.parseFormat(format).isEmpty()) {
      p.add(Problems.child(path, "format"), "must be ESM, UMD or CSS");
      ok = false;
    }
    if (contentType == null || contentType.length() > 127) {
      p.add(Problems.child(path, "contentType"), "must be a media type");
      ok = false;
    }
    if (file == null) {
      p.add(Problems.child(path, "file"), "is required");
      return;
    }
    var m = LIBRARY_FILE.matcher(file);
    if (!m.matches() || !m.group(2).equals(entryFile)) {
      p.add(Problems.child(path, "file"), "must be libraries/<n>/<entryFile>");
      return;
    }
    if (ok) {
      expect(item, "file", file, new Expected(Bundle.LIBRARY, name, Limits.LIBRARY_FILE_BYTES), expected, path, p);
    }
  }

  /** The member must name exactly the canonical file; registers it. */
  private static void expect(
      ObjectNode o, String member, String canonical, Expected x, Map<String, Expected> expected, String path,
      Problems p) {
    JsonNode f = o.get(member);
    String fp = Problems.child(path, member);
    if (f == null || !canonical.equals(f.textValue())) {
      p.add(fp, "must be " + canonical);
      return;
    }
    if (expected.putIfAbsent(canonical, x) != null) {
      p.add(fp, "file named twice");
    }
  }

  private static boolean sha(ObjectNode item, String path, Problems p) {
    JsonNode s = item.get("sha256");
    if (s == null || !s.isTextual() || !SHA256.matcher(s.textValue()).matches()) {
      p.add(Problems.child(path, "sha256"), "must be 64 lower case hex digits");
      return false;
    }
    return true;
  }

  private static String text(JsonNode v, String path, int max, Problems p) {
    if (v == null || !v.isTextual() || v.textValue().length() > max) {
      p.add(path, "must be a string of at most " + max + " characters");
      return null;
    }
    return v.textValue();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Items

  private static Bundle assemble(Header h, List<ObjectNode> items, Map<String, byte[]> files, Problems p) {
    List<Bundle.Library> libraries = new ArrayList<>();
    List<Bundle.Widget> widgets = new ArrayList<>();
    List<Bundle.Document> views = new ArrayList<>();
    List<Bundle.Document> menus = new ArrayList<>();
    List<Bundle.Document> themes = new ArrayList<>();
    List<Bundle.Document> states = new ArrayList<>();
    TreeMap<String, ObjectNode> localization = new TreeMap<>();
    for (ObjectNode item : items) {
      String kind = item.get("kind").textValue();
      String name = item.get("name").textValue();
      String sha = item.get("sha256").textValue();
      switch (kind) {
        case Bundle.WIDGET -> {
          byte[] manifest = files.get(BundleWriter.widgetFile(name, "manifest.json"));
          byte[] code = files.get(BundleWriter.widgetFile(name, "widget.js"));
          byte[] css = files.get(BundleWriter.widgetFile(name, "widget.css"));
          if (!sha.equals(BundleWriter.widgetHash(manifest, code, css))) {
            p.add(BundleWriter.widgetFile(name, "manifest.json"), "sha256 does not match the widget files");
            continue;
          }
          ObjectNode m = parseObject(manifest, BundleWriter.widgetFile(name, "manifest.json"));
          widgets.add(
              new Bundle.Widget(
                  name,
                  item.get("version").asInt(),
                  m,
                  utf8(code, BundleWriter.widgetFile(name, "widget.js")),
                  utf8(css, BundleWriter.widgetFile(name, "widget.css"))));
        }
        case Bundle.LIBRARY -> {
          String file = item.get("file").textValue();
          byte[] content = files.get(file);
          if (!sha.equals(LibraryFiles.sha256Hex(content))) {
            p.add(file, "sha256 does not match");
            continue;
          }
          libraries.add(
              new Bundle.Library(
                  item.get("packageName").textValue(),
                  item.get("version").textValue(),
                  item.get("format").textValue(),
                  item.get("entryFile").textValue(),
                  item.get("contentType").textValue(),
                  content));
        }
        default -> {
          String file = item.get("file").textValue();
          byte[] bytes = files.get(file);
          if (!sha.equals(LibraryFiles.sha256Hex(bytes))) {
            p.add(file, "sha256 does not match");
            continue;
          }
          ObjectNode body = parseObject(bytes, file);
          if (Bundle.LOCALIZATION.equals(kind)) {
            localization.put(name, body);
            continue;
          }
          JsonNode inner = body.get("name");
          if (inner == null || !name.equals(inner.textValue())) {
            p.add(Problems.child(file, "name"), "must be " + name + " (the name in bundle.json)");
            continue;
          }
          Bundle.Document d = new Bundle.Document(name, body);
          switch (kind) {
            case Bundle.VIEW -> views.add(d);
            case Bundle.MENU -> menus.add(d);
            case Bundle.THEME -> themes.add(d);
            default -> states.add(d);
          }
        }
      }
    }
    p.throwIfAny(INVALID);
    return new Bundle(
        h.createdAt(), h.generator(), h.roots(), libraries, widgets, views, menus, themes, states, localization,
        h.requires());
  }

  private static String utf8(byte[] bytes, String file) {
    if (!LibraryFiles.isValidUtf8(bytes)) {
      throw ApiException.validation(INVALID, file, "must be valid UTF-8");
    }
    return new String(bytes, StandardCharsets.UTF_8);
  }

  private static ObjectNode parseObject(byte[] bytes, String file) {
    String text = utf8(bytes, file);
    JsonNode node;
    try {
      node = Json.parse(text);
    } catch (ApiException e) {
      String detail = e.getDetails().isEmpty() ? "malformed JSON" : e.getDetails().get(0).message();
      throw ApiException.validation(INVALID, file, detail);
    }
    if (!node.isObject()) {
      throw ApiException.validation(INVALID, file, "must be a JSON object");
    }
    return (ObjectNode) node;
  }
}
