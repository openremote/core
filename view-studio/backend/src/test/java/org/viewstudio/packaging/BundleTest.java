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
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;
import org.viewstudio.Limits;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.packaging.DependencyScanner.Root;
import org.viewstudio.testing.TestCase;

/** Bundle writer and reader: round trip and every ZIP safety case of docs/packaging.md, "Export". */
public class BundleTest extends TestCase {

  private static byte[] sample() {
    return PackagingFixtures.zip(PackagingFixtures.source(), new Root("view", "machine-overview"));
  }

  /** The entries of a ZIP, in order. */
  static LinkedHashMap<String, byte[]> unzip(byte[] zip) {
    LinkedHashMap<String, byte[]> out = new LinkedHashMap<>();
    try (ZipInputStream in = new ZipInputStream(new ByteArrayInputStream(zip))) {
      ZipEntry e;
      while ((e = in.getNextEntry()) != null) {
        out.put(e.getName(), in.readAllBytes());
      }
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
    return out;
  }

  static byte[] rezip(Map<String, byte[]> entries) {
    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    try (ZipOutputStream out = new ZipOutputStream(bytes)) {
      for (Map.Entry<String, byte[]> e : entries.entrySet()) {
        out.putNextEntry(new ZipEntry(e.getKey()));
        out.write(e.getValue());
        out.closeEntry();
      }
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
    return bytes.toByteArray();
  }

  private static ObjectNode manifestOf(Map<String, byte[]> entries) {
    return (ObjectNode) Json.parse(new String(entries.get("bundle.json"), StandardCharsets.UTF_8));
  }

  private static ApiException.Detail first(ApiException e) {
    return e.getDetails().get(0);
  }

  public void testRoundTrip() {
    Bundle b = PackagingFixtures.export(PackagingFixtures.source(), new Root("view", "machine-overview"));
    byte[] zip = BundleWriter.write(b);
    assertTrue(Arrays.equals(zip, BundleWriter.write(b)), "the same bundle gives the same bytes (fixed entry times)");
    Bundle r = BundleReader.read(zip, 2);
    assertEquals(b.roots(), r.roots(), "roots");
    assertEquals(b.views().stream().map(Bundle.Document::name).toList(), r.views().stream().map(Bundle.Document::name).toList(), "views");
    assertEquals(b.views().get(0).body(), r.views().get(0).body(), "view body");
    assertEquals(b.menus().get(0).body(), r.menus().get(0).body(), "menu body");
    assertEquals(b.themes().get(0).body(), r.themes().get(0).body(), "theme body");
    assertEquals(b.states().get(0).body(), r.states().get(0).body(), "state body");
    assertEquals(b.widgets().get(0).code(), r.widgets().get(0).code(), "widget code");
    assertEquals(b.widgets().get(0).css(), r.widgets().get(0).css(), "widget css");
    assertEquals(b.widgets().get(0).manifest(), r.widgets().get(0).manifest(), "widget manifest");
    assertEquals(b.widgets().get(0).version(), r.widgets().get(0).version(), "widget version");
    assertTrue(Arrays.equals(b.libraries().get(0).content(), r.libraries().get(0).content()), "library bytes");
    assertEquals(b.libraries().get(0).key(), r.libraries().get(0).key(), "library key");
    assertEquals(b.localization(), r.localization(), "localization");
    assertEquals(b.generator(), r.generator(), "generator");
    assertEquals(BundleWriter.size(b), (long) unzip(zip).values().stream().mapToInt(x -> x.length).sum(), "size");
  }

  public void testLayout() {
    LinkedHashMap<String, byte[]> e = unzip(sample());
    assertEquals("bundle.json", e.keySet().iterator().next(), "bundle.json first");
    assertTrue(e.containsKey("views/machine-overview.json") && e.containsKey("views/app-shell.json"), "views");
    assertTrue(e.containsKey("widgets/line-chart/manifest.json") && e.containsKey("widgets/line-chart/widget.js")
        && e.containsKey("widgets/line-chart/widget.css"), "widget files");
    assertTrue(e.containsKey("libraries/1/echarts.esm.min.js"), "library file");
    assertTrue(e.containsKey("menus/main.json") && e.containsKey("themes/night-shift.json")
        && e.containsKey("states/machine-state.json") && e.containsKey("localization/default.json"), "documents");
    ObjectNode m = manifestOf(e);
    assertEquals("view-studio-bundle", m.get("format").textValue(), "format");
    assertEquals(1, m.get("formatVersion").intValue(), "formatVersion");
    String text = new String(e.get("bundle.json"), StandardCharsets.UTF_8);
    assertFalse(text.contains("master"), "no realm in bundle.json");
    String view = new String(e.get("views/machine-overview.json"), StandardCharsets.UTF_8);
    assertTrue(view.contains("/api/{realm}/asset/query"), "CUSTOM_REST path uses the placeholder");
    assertFalse(view.contains("\"id\""), "no ids in a view document");
  }

  public void testNotAZip() {
    ApiException e = assertApiError(400, () -> BundleReader.read("hello, this is no zip".getBytes(StandardCharsets.UTF_8), 2), "text");
    assertTrue(first(e).message().contains("not a ZIP"), "message: " + first(e).message());
    assertApiError(400, () -> BundleReader.read(new byte[0], 2), "empty body");
  }

  public void testTruncated() {
    byte[] zip = sample();
    // Cuts inside the entry data. (A cut inside the central directory only loses data the reader does not use: every
    // entry was already read completely and its hash checked.)
    for (int cut : new int[] {zip.length / 2, zip.length / 3, 40}) {
      assertApiError(400, () -> BundleReader.read(Arrays.copyOf(zip, cut), 2), "truncated at " + cut);
    }
  }

  public void testTraversalAndOddNames() {
    for (String name : List.of("../evil.json", "views/../../evil", "/etc/passwd", "C:x", "c:/x", "a\\b.json", "a\u0001b",
        "x".repeat(600))) {
      LinkedHashMap<String, byte[]> e = unzip(sample());
      e.put(name, "{}".getBytes(StandardCharsets.UTF_8));
      ApiException ex = assertApiError(400, () -> BundleReader.read(rezip(e), 2), "name " + BundleReader.shown(name));
      assertTrue(first(ex).path().length() <= 203, "the name is shortened in the path");
    }
    assertEquals(null, BundleReader.nameProblem("views/a-b.json"), "a good name");
  }

  public void testDuplicateEntry() {
    // ZipOutputStream refuses duplicates: write two different names of the same length, then rename one in place.
    LinkedHashMap<String, byte[]> e = unzip(sample());
    e.put("views/machine-overviex.json", e.get("views/machine-overview.json"));
    byte[] zip = rezip(e);
    byte[] from = "views/machine-overviex.json".getBytes(StandardCharsets.UTF_8);
    byte[] to = "views/machine-overview.json".getBytes(StandardCharsets.UTF_8);
    for (int i = 0; i + from.length <= zip.length; i++) {
      if (Arrays.equals(zip, i, i + from.length, from, 0, from.length)) {
        System.arraycopy(to, 0, zip, i, to.length);
      }
    }
    ApiException ex = assertApiError(400, () -> BundleReader.read(zip, 2), "duplicate");
    assertTrue(first(ex).message().contains("duplicate"), "message");
  }

  public void testWrongHash() {
    LinkedHashMap<String, byte[]> e = unzip(sample());
    e.put("views/machine-overview.json",
        new String(e.get("views/machine-overview.json"), StandardCharsets.UTF_8).replace("[[view.title]]", "[[view.titlx]]")
            .getBytes(StandardCharsets.UTF_8));
    ApiException ex = assertApiError(400, () -> BundleReader.read(rezip(e), 2), "changed file");
    assertTrue(ex.getDetails().stream().anyMatch(d -> d.path().contains("machine-overview") && d.message().contains("sha256")),
        "hash problem at the file: " + ex.getDetails());

    LinkedHashMap<String, byte[]> w = unzip(sample());
    w.put("widgets/line-chart/widget.js", "export default class Evil {}\n".getBytes(StandardCharsets.UTF_8));
    assertApiError(400, () -> BundleReader.read(rezip(w), 2), "changed widget code");

    LinkedHashMap<String, byte[]> l = unzip(sample());
    l.put("libraries/1/echarts.esm.min.js", "export default 1;\n".getBytes(StandardCharsets.UTF_8));
    assertApiError(400, () -> BundleReader.read(rezip(l), 2), "changed library");
  }

  public void testMissingAndUnlistedFiles() {
    LinkedHashMap<String, byte[]> e = unzip(sample());
    e.remove("themes/night-shift.json");
    ApiException ex = assertApiError(400, () -> BundleReader.read(rezip(e), 2), "missing file");
    assertTrue(ex.getDetails().stream().anyMatch(d -> d.path().equals("themes/night-shift.json")), "path");
    LinkedHashMap<String, byte[]> x = unzip(sample());
    x.put("extra/readme.txt", "hello".getBytes(StandardCharsets.UTF_8));
    assertEquals(1, BundleReader.read(rezip(x), 2).themes().size(), "unlisted entries are ignored");
    LinkedHashMap<String, byte[]> y = unzip(sample());
    y.remove("bundle.json");
    assertApiError(400, () -> BundleReader.read(rezip(y), 2), "no bundle.json");
  }

  public void testItemFileMustBeCanonical() {
    LinkedHashMap<String, byte[]> e = unzip(sample());
    ObjectNode m = manifestOf(e);
    for (var item : m.get("items")) {
      if ("theme".equals(item.get("kind").textValue())) {
        ((ObjectNode) item).put("file", "views/machine-overview.json");
      }
    }
    e.put("bundle.json", Json.writeBytes(m));
    assertApiError(400, () -> BundleReader.read(rezip(e), 2), "a file name other than the canonical one");
  }

  public void testHeaderChecks() {
    LinkedHashMap<String, byte[]> e = unzip(sample());
    ObjectNode m = manifestOf(e);
    m.put("formatVersion", 2);
    e.put("bundle.json", Json.writeBytes(m));
    assertApiError(400, () -> BundleReader.read(rezip(e), 2), "format version");
    ApiException newer = assertApiError(400, () -> BundleReader.read(sample(), 1), "newer schema version");
    assertTrue(first(newer).message().contains("Update this server first"), "message");
    LinkedHashMap<String, byte[]> f = unzip(sample());
    f.put("bundle.json", "{\"format\": \"zip\"}".getBytes(StandardCharsets.UTF_8));
    assertApiError(400, () -> BundleReader.read(rezip(f), 2), "format");
    LinkedHashMap<String, byte[]> g = unzip(sample());
    g.put("bundle.json", "{\"format\": \"view-studio-bundle\", \"format\": \"x\"}".getBytes(StandardCharsets.UTF_8));
    assertApiError(400, () -> BundleReader.read(rezip(g), 2), "duplicate JSON member");
    LinkedHashMap<String, byte[]> h = unzip(sample());
    ObjectNode hm = manifestOf(h);
    ArrayNode roots = (ArrayNode) hm.get("roots");
    roots.addObject().put("kind", "realm").put("name", "master");
    h.put("bundle.json", Json.writeBytes(hm));
    assertApiError(400, () -> BundleReader.read(rezip(h), 2), "unknown root kind");
  }

  public void testBombIsStoppedWhileInflating() {
    // 65 MiB of zeros compress to about 64 KiB; the reader must stop at 64 MiB uncompressed, not trust the header.
    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    try (ZipOutputStream out = new ZipOutputStream(bytes)) {
      for (Map.Entry<String, byte[]> x : unzip(sample()).entrySet()) {
        out.putNextEntry(new ZipEntry(x.getKey()));
        out.write(x.getValue());
        out.closeEntry();
      }
      out.putNextEntry(new ZipEntry("padding.bin"));
      byte[] zeros = new byte[1 << 20];
      for (int i = 0; i < 65; i++) {
        out.write(zeros);
      }
      out.closeEntry();
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
    assertTrue(bytes.size() < 1_000_000, "small on the wire: " + bytes.size());
    assertApiError(413, () -> BundleReader.read(bytes.toByteArray(), 2), "bomb");
  }

  public void testOversizedEntries() {
    LinkedHashMap<String, byte[]> e = unzip(sample());
    byte[] big = new byte[Limits.BUNDLE_MANIFEST_BYTES + 1];
    Arrays.fill(big, (byte) ' ');
    e.put("bundle.json", big);
    ApiException ex = assertApiError(413, () -> BundleReader.read(rezip(e), 2), "bundle.json beyond 4 MiB");
    assertEquals("bundle.json", first(ex).path(), "path");

    LinkedHashMap<String, byte[]> v = unzip(sample());
    byte[] doc = new byte[Limits.BUNDLE_DOCUMENT_BYTES + 1];
    Arrays.fill(doc, (byte) ' ');
    v.put("views/machine-overview.json", doc);
    ApiException vx = assertApiError(413, () -> BundleReader.read(rezip(v), 2), "view document beyond 4 MiB");
    assertEquals("views/machine-overview.json", first(vx).path(), "path");
  }

  public void testTooManyEntries() {
    LinkedHashMap<String, byte[]> e = unzip(sample());
    for (int i = 0; i < Limits.BUNDLE_ENTRIES; i++) {
      e.put("x/" + i, new byte[0]);
    }
    assertApiError(413, () -> BundleReader.read(rezip(e), 2), "more than 5000 entries");
  }

  public void testDocumentMustBeAStrictUtf8JsonObject() {
    LinkedHashMap<String, byte[]> e = unzip(sample());
    ObjectNode m = manifestOf(e);
    byte[] bad = {(byte) 0xff, (byte) 0xfe, '{', '}'};
    for (var item : m.get("items")) {
      if ("theme".equals(item.get("kind").textValue())) {
        ((ObjectNode) item).put("sha256", org.viewstudio.validation.LibraryFiles.sha256Hex(bad));
      }
    }
    e.put("bundle.json", Json.writeBytes(m));
    e.put("themes/night-shift.json", bad);
    assertApiError(400, () -> BundleReader.read(rezip(e), 2), "bad UTF-8");
  }

  public void testWriterRefusesTooLargeBundles() {
    FakeRealm r = PackagingFixtures.source();
    byte[] lib = new byte[Limits.LIBRARY_FILE_BYTES];
    int libs = Limits.BUNDLE_BYTES / Limits.LIBRARY_FILE_BYTES + 1;
    List<Bundle.Library> list = new java.util.ArrayList<>();
    for (int i = 0; i < libs; i++) {
      list.add(new Bundle.Library("big", "1.0." + i, "ESM", "big.js", "text/javascript", lib));
    }
    Bundle b = PackagingFixtures.export(r, new Root("view", "machine-overview"));
    Bundle big = new Bundle(b.createdAt(), b.generator(), b.roots(), list, b.widgets(), b.views(), b.menus(), b.themes(),
        b.states(), b.localization(), b.requires());
    assertApiError(413, () -> BundleWriter.write(big), "beyond 64 MiB");
  }
}
