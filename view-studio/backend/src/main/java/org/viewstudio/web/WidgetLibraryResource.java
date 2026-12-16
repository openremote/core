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

import com.fasterxml.jackson.databind.node.ArrayNode;
import jakarta.annotation.security.RolesAllowed;
import jakarta.ws.rs.DELETE;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.HeaderParam;
import jakarta.ws.rs.PUT;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.PathParam;
import jakarta.ws.rs.QueryParam;
import jakarta.ws.rs.core.Response;
import java.io.InputStream;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.viewstudio.Limits;
import org.viewstudio.ViewStudioService;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.api.Problems;
import org.viewstudio.store.LibraryStore;
import org.viewstudio.store.LibraryStore.LibraryRow;
import org.viewstudio.store.LibraryStore.NewLibrary;
import org.viewstudio.store.WidgetStore;
import org.viewstudio.validation.LibraryFiles;
import org.viewstudio.validation.Names;
import org.viewstudio.web.ImportMaps.LibraryRef;
import org.openremote.model.Constants;

/**
 * Widget libraries (docs/api.md, Libraries; table {@code widget_libraries}): management under {@code /libraries},
 * downloads under {@code /libs}. The format is {@code ESM} or {@code CSS} by the {@code Content-Type}, or
 * {@code UMD} when the upload asks for it with {@code ?format=UMD}.
 *
 * <p>Path parameters are taken decoded (no {@code @Encoded}): RESTEasy matches resource paths against the encoded
 * request path, so {@code %40scope%2Fname} stays one segment and arrives here as {@code @scope/name}. Whether an
 * encoded slash reaches RESTEasy at all depends on the proxy and on Undertow (see the README).
 */
@Path("view-studio")
public class WidgetLibraryResource extends ViewStudioResource {

  static final String NOT_FOUND = "Library not found";
  static final String CACHE_IMMUTABLE = "private, max-age=31536000, immutable";

  /** Library list order: package name ascending, then version descending (docs/api.md, Libraries). */
  static final Comparator<LibraryRow> ORDER =
      Comparator.comparing(WidgetLibraryResource::ref, ImportMaps.LIST_ORDER);

  private final LibraryStore libraries = new LibraryStore();
  private final WidgetStore widgets = new WidgetStore();

  public WidgetLibraryResource(ViewStudioService service) {
    super(service);
  }

  @GET
  @Path("libraries")
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response list() {
    return run(
        "libraries.list",
        call -> {
          record Listing(List<LibraryRow> rows, Map<String, List<String>> usage) {}
          Listing listing =
              db().call(
                  c ->
                      new Listing(
                          libraries.list(c, call.realm()), widgets.dependencyUsage(c, call.realm())));
          ArrayNode out = Json.newArray();
          listing.rows().stream()
              .sorted(ORDER)
              .forEach(
                  r ->
                      out.add(
                          Dto.library(r, listing.usage().getOrDefault(ref(r).key(), List.of()), call.scope())));
          return ok(out);
        });
  }

  /**
   * Upload. Order of checks: names (400), content type and format (400), declared {@code Content-Length} (413),
   * bounded read of the body (413 as soon as the limit is passed; never more than limit + 1 bytes are held), empty /
   * UTF-8 / NUL (400), then in one transaction under the realm's library lock: existing version (409), realm quota
   * (413), insert. On every early answer the rest of the body is drained (bounded) so the connection stays usable.
   */
  @PUT
  @Path("libraries/{package}/{version}/{file}")
  @RolesAllowed({Constants.WRITE_ADMIN_ROLE})
  public Response upload(
      @PathParam("package") String packageName,
      @PathParam("version") String version,
      @PathParam("file") String file,
      @QueryParam("format") String format,
      @HeaderParam("Content-Type") String contentType,
      @HeaderParam("Content-Length") String contentLength,
      InputStream body) {
    try {
      return run(
          "libraries.upload",
          call -> store(call, packageName, version, file, format, contentType, contentLength, body));
    } finally {
      BoundedRead.drain(body, Limits.LIBRARY_FILE_BYTES + 1L);
    }
  }

  private Response store(
      Call call,
      String packageName,
      String version,
      String file,
      String formatParameter,
      String contentType,
      String contentLength,
      InputStream body)
      throws Exception {
    Problems p = new Problems("");
    if (!Names.isPackageName(packageName)) {
      p.add("package", "must match " + Names.PACKAGE_NAME.pattern());
    }
    if (!Names.isVersion(version)) {
      p.add("version", "must match " + Names.VERSION.pattern() + " (at most " + Names.VERSION_MAX_LENGTH + " characters)");
    }
    if (!Names.isLibraryFileName(file)) {
      p.add("file", "must match " + Names.LIBRARY_FILE.pattern() + ", contain no .. and end in .js, .mjs or .css");
    }
    LibraryFiles.UploadFormat format = LibraryFiles.uploadFormat(contentType, formatParameter);
    if (!format.isValid()) {
      p.add(format.problemPath(), format.problem());
    } else if (Names.isLibraryFileName(file) && !LibraryFiles.extensionMatches(file, format.format())) {
      p.add(
          "file",
          switch (format.format()) {
            case ESM -> "must end in .js or .mjs";
            case UMD -> "must end in .js";
            case CSS -> "must end in .css";
          });
    }
    p.throwIfAny("Library upload is invalid");

    if (BoundedRead.declaredOver(contentLength, Limits.LIBRARY_FILE_BYTES)) {
      throw tooLarge();
    }
    byte[] content = BoundedRead.read(body, Limits.LIBRARY_FILE_BYTES);
    if (content == null) {
      throw tooLarge();
    }
    if (content.length == 0) {
      throw ApiException.validation("Library upload is invalid", "body", "must not be empty");
    }
    if (!LibraryFiles.isValidUtf8(content)) {
      throw ApiException.validation("Library upload is invalid", "body", "must be valid UTF-8");
    }
    if (LibraryFiles.containsNul(content)) {
      throw ApiException.validation("Library upload is invalid", "body", "must not contain a NUL byte");
    }

    UUID id = UUID.randomUUID();
    NewLibrary lib =
        new NewLibrary(
            id,
            call.realm(),
            packageName,
            version,
            format.format().name(),
            file,
            LibraryFiles.mediaType(contentType),
            LibraryFiles.sha256Hex(content),
            content,
            call.username());
    LibraryRow row =
        db().call(
            c -> {
              libraries.insert(c, lib);
              return libraries.find(c, call.realm(), id).orElseThrow();
            });
    // After the commit: a built-in waiting for this library (echarts-chart) can now be published.
    syncBuiltinsAfterLibraryChange(call);
    return created(call.scope().url("/libraries/" + id), Dto.library(row, List.of(), call.scope()));
  }

  /**
   * 204. 409 {@code IN_USE} (docs/packaging.md, "Delete protection") when non built-in widgets list the library in their dependencies, unless
   * {@code force=true}. Built-in widgets are listed in {@code usedBy} but never block the delete (docs/api.md, Built-in
   * widgets).
   */
  @DELETE
  @Path("libraries/{id}")
  @RolesAllowed({Constants.WRITE_ADMIN_ROLE})
  public Response delete(@PathParam("id") String idText, @QueryParam("force") String forceText) {
    return run(
        "libraries.delete",
        call -> {
          UUID id = Ids.require(idText, NOT_FOUND);
          boolean force = QueryParams.flag(forceText, "force");
          UsageScan.Result usage =
              db().call(
                  c -> {
                    libraries.lock(c, call.realm());
                    LibraryRow row =
                        libraries.find(c, call.realm(), id).orElseThrow(() -> ApiException.notFound(NOT_FOUND));
                    String key = ref(row).key();
                    UsageScan.Result r = UsageScan.usage(c, call.realm(), "library", key, UsageScan.Visibility.ALL);
                    if (r.users().stream().anyMatch(u -> !u.builtin()) && !force) {
                      return r;
                    }
                    if (!libraries.delete(c, call.realm(), id)) {
                      throw ApiException.notFound(NOT_FOUND);
                    }
                    return null;
                  });
          if (usage != null) {
            List<UsageScan.User> blocking = usage.users().stream().filter(u -> !u.builtin()).toList();
            return json(
                409,
                UsageScan.inUseBody("Library", blocking, u -> "lists " + usage.ref() + " in its dependencies"));
          }
          syncBuiltinsAfterLibraryChange(call);
          return noContent();
        });
  }

  /**
   * Download. Answers 404 for invalid names (it is a lookup) and when {@code file} is not the stored entry file.
   * The metadata is read first, so a matching {@code If-None-Match} answers 304 without reading the content.
   */
  @GET
  @Path("libs/{package}/{version}/{file}")
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response download(
      @PathParam("package") String packageName,
      @PathParam("version") String version,
      @PathParam("file") String file,
      @HeaderParam("If-None-Match") String ifNoneMatch) {
    return run(
        "libraries.download",
        call -> {
          if (!Names.isPackageName(packageName) || !Names.isVersion(version) || !Names.isLibraryFileName(file)) {
            throw ApiException.notFound(NOT_FOUND);
          }
          LibraryRow row =
              db().call(c -> libraries.find(c, call.realm(), packageName, version))
                  .filter(r -> r.entryFile().equals(file))
                  .orElseThrow(() -> ApiException.notFound(NOT_FOUND));
          String etag = HttpCaching.strong(row.sha256());
          if (HttpCaching.matches(ifNoneMatch, etag)) {
            return Response.notModified().header("ETag", etag).header("Cache-Control", CACHE_IMMUTABLE).build();
          }
          byte[] content =
              db().call(c -> libraries.content(c, call.realm(), row.id()))
                  .orElseThrow(() -> ApiException.notFound(NOT_FOUND));
          return Response.ok(content)
              .type(row.contentType() + "; charset=utf-8")
              .header("ETag", etag)
              .header("Cache-Control", CACHE_IMMUTABLE)
              .header("X-Content-Type-Options", "nosniff")
              .build();
        });
  }

  private static ApiException tooLarge() {
    return ApiException.tooLarge(
        "Library file is too large",
        List.of(new ApiException.Detail("body", "more than " + Limits.LIBRARY_FILE_BYTES + " bytes")));
  }

  static LibraryRef ref(LibraryRow r) {
    return new LibraryRef(r.packageName(), r.version(), r.format(), r.entryFile());
  }

  /** The import map view of library rows. */
  static List<LibraryRef> refs(List<LibraryRow> rows) {
    return rows.stream().map(WidgetLibraryResource::ref).toList();
  }
}
