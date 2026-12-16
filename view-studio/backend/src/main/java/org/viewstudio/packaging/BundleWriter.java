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

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.validation.LibraryFiles;

/**
 * Writes a {@link Bundle} as a ZIP file in memory (docs/packaging.md, "Bundle format"). {@code bundle.json} is the first entry; the other
 * entries follow in the order views, menus, widgets, libraries, themes, states, localization. Entry names are built
 * from validated object names only. Every entry gets the same fixed time stamp, so the same bundle content gives the
 * same bytes.
 */
public final class BundleWriter {

  /** The time stamp of every entry (2000-01-01T00:00:00Z): no clock or time zone of the server leaks. */
  static final long ENTRY_TIME = 946_684_800_000L;

  /** One entry to write. */
  record Entry(String name, byte[] bytes) {}

  private BundleWriter() {}

  public static String viewFile(String name) {
    return "views/" + name + ".json";
  }

  public static String menuFile(String name) {
    return "menus/" + name + ".json";
  }

  public static String themeFile(String name) {
    return "themes/" + name + ".json";
  }

  public static String stateFile(String name) {
    return "states/" + name + ".json";
  }

  public static String widgetFile(String name, String file) {
    return "widgets/" + name + "/" + file;
  }

  public static String libraryFile(int n, String entryFile) {
    return "libraries/" + n + "/" + entryFile;
  }

  public static String localizationFile(String locale) {
    return "localization/" + locale + ".json";
  }

  /** The widget hash: SHA-256 over the bytes of manifest, code and CSS, concatenated (docs/packaging.md, "Bundle format"). */
  public static String widgetHash(byte[] manifest, byte[] code, byte[] css) {
    byte[] all = new byte[manifest.length + code.length + css.length];
    System.arraycopy(manifest, 0, all, 0, manifest.length);
    System.arraycopy(code, 0, all, manifest.length, code.length);
    System.arraycopy(css, 0, all, manifest.length + code.length, css.length);
    return LibraryFiles.sha256Hex(all);
  }

  /** The entries of a bundle ({@code bundle.json} first), without compressing them. */
  static List<Entry> entries(Bundle b) {
    List<Entry> files = new ArrayList<>();
    ArrayNode items = Json.newArray();
    for (Bundle.Document d : b.views()) {
      document(files, items, Bundle.VIEW, d, viewFile(d.name()));
    }
    for (Bundle.Document d : b.menus()) {
      document(files, items, Bundle.MENU, d, menuFile(d.name()));
    }
    for (Bundle.Widget w : b.widgets()) {
      byte[] manifest = Json.writeBytes(w.manifest());
      byte[] code = utf8(w.code());
      byte[] css = utf8(w.css());
      ObjectNode item = items.addObject();
      item.put("kind", Bundle.WIDGET);
      item.put("name", w.name());
      item.put("version", w.version());
      ObjectNode f = item.putObject("files");
      f.put("manifest", widgetFile(w.name(), "manifest.json"));
      f.put("code", widgetFile(w.name(), "widget.js"));
      f.put("css", widgetFile(w.name(), "widget.css"));
      item.put("sha256", widgetHash(manifest, code, css));
      files.add(new Entry(widgetFile(w.name(), "manifest.json"), manifest));
      files.add(new Entry(widgetFile(w.name(), "widget.js"), code));
      files.add(new Entry(widgetFile(w.name(), "widget.css"), css));
    }
    int n = 0;
    for (Bundle.Library lib : b.libraries()) {
      n++;
      String file = libraryFile(n, lib.entryFile());
      ObjectNode item = items.addObject();
      item.put("kind", Bundle.LIBRARY);
      item.put("name", lib.key());
      item.put("packageName", lib.packageName());
      item.put("version", lib.version());
      item.put("format", lib.format());
      item.put("entryFile", lib.entryFile());
      item.put("contentType", lib.contentType());
      item.put("file", file);
      item.put("sha256", LibraryFiles.sha256Hex(lib.content()));
      files.add(new Entry(file, lib.content()));
    }
    for (Bundle.Document d : b.themes()) {
      document(files, items, Bundle.THEME, d, themeFile(d.name()));
    }
    for (Bundle.Document d : b.states()) {
      document(files, items, Bundle.STATE, d, stateFile(d.name()));
    }
    for (Map.Entry<String, ObjectNode> e : b.localization().entrySet()) {
      byte[] bytes = Json.writeBytes(e.getValue());
      String file = localizationFile(e.getKey());
      ObjectNode item = items.addObject();
      item.put("kind", Bundle.LOCALIZATION);
      item.put("name", e.getKey());
      item.put("file", file);
      item.put("sha256", LibraryFiles.sha256Hex(bytes));
      item.put("keys", e.getValue().size());
      files.add(new Entry(file, bytes));
    }
    ObjectNode manifest = Json.newObject();
    manifest.put("format", Bundle.FORMAT);
    manifest.put("formatVersion", Bundle.FORMAT_VERSION);
    manifest.put("createdAt", b.createdAt());
    ObjectNode g = manifest.putObject("generator");
    g.put("name", b.generator().name());
    g.put("version", b.generator().version());
    g.put("schemaVersion", b.generator().schemaVersion());
    ArrayNode roots = manifest.putArray("roots");
    b.roots().forEach(r -> roots.addObject().put("kind", r.kind()).put("name", r.name()));
    manifest.set("items", items);
    manifest.set("requires", b.requires());
    List<Entry> out = new ArrayList<>();
    out.add(new Entry(Bundle.MANIFEST, Json.writeBytes(manifest)));
    out.addAll(files);
    return out;
  }

  /** Uncompressed size of a bundle, all entries together. */
  public static long size(Bundle b) {
    long total = 0;
    for (Entry e : entries(b)) {
      total += e.bytes().length;
    }
    return total;
  }

  /**
   * The ZIP bytes. 413 {@code TOO_LARGE} beyond {@link Limits#BUNDLE_BYTES} uncompressed or
   * {@link Limits#BUNDLE_ENTRIES} entries (checked before anything is compressed).
   */
  public static byte[] write(Bundle b) {
    List<Entry> entries = entries(b);
    long total = 0;
    for (Entry e : entries) {
      total += e.bytes().length;
    }
    if (entries.size() > Limits.BUNDLE_ENTRIES) {
      throw ApiException.tooLarge(
          "Bundle is too large",
          List.of(new ApiException.Detail("roots", "more than " + Limits.BUNDLE_ENTRIES + " entries")));
    }
    if (total > Limits.BUNDLE_BYTES) {
      throw ApiException.tooLarge(
          "Bundle is too large",
          List.of(new ApiException.Detail("roots", "more than " + Limits.BUNDLE_BYTES + " bytes uncompressed")));
    }
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    try (ZipOutputStream zip = new ZipOutputStream(out, StandardCharsets.UTF_8)) {
      for (Entry e : entries) {
        ZipEntry z = new ZipEntry(e.name());
        z.setTime(ENTRY_TIME);
        zip.putNextEntry(z);
        zip.write(e.bytes());
        zip.closeEntry();
      }
    } catch (IOException e) {
      // A ByteArrayOutputStream does not fail.
      throw new UncheckedIOException(e);
    }
    return out.toByteArray();
  }

  private static void document(List<Entry> files, ArrayNode items, String kind, Bundle.Document d, String file) {
    byte[] bytes = Json.writeBytes(d.body());
    ObjectNode item = items.addObject();
    item.put("kind", kind);
    item.put("name", d.name());
    item.put("file", file);
    item.put("sha256", LibraryFiles.sha256Hex(bytes));
    files.add(new Entry(file, bytes));
  }

  private static byte[] utf8(String s) {
    return (s == null ? "" : s).getBytes(StandardCharsets.UTF_8);
  }
}
