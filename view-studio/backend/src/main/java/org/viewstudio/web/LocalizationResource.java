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

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.annotation.security.RolesAllowed;
import jakarta.ws.rs.DELETE;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.HeaderParam;
import jakarta.ws.rs.PATCH;
import jakarta.ws.rs.PUT;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.PathParam;
import jakarta.ws.rs.QueryParam;
import jakarta.ws.rs.core.Response;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.viewstudio.Limits;
import org.viewstudio.ViewStudioService;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.i18n.Localizations;
import org.viewstudio.i18n.SystemTexts;
import org.viewstudio.store.LocalizationStore;
import org.viewstudio.store.LocalizationStore.LocaleRow;
import org.viewstudio.store.Stale;
import org.viewstudio.validation.LibraryFiles;
import org.viewstudio.validation.LocalizationValidator;
import org.openremote.model.Constants;

/**
 * Localization: {@code /api/{realm}/view-studio/localization} (docs/presentation.md, "Layers and lookup"). One table per realm with one row
 * per locale; the read-only {@code system} layer comes from the JAR ({@link SystemTexts}), {@code default} is the
 * realm's fallback language and is listed (revision 0, no keys) before its row exists.
 *
 * <p>Revisions: a write names the revision it last read; 0 means "the row does not exist yet" and creates it. A
 * mismatch is the stale answer of the other objects (409 {@code CONFLICT}, path {@code revision}, the message names
 * the current revision; 0 when the row does not exist).
 */
@Path("view-studio/localization")
public class LocalizationResource extends ViewStudioResource {

  static final Set<String> PUT_KEYS = Set.of("revision", "tokens");
  static final Set<String> PATCH_KEYS = Set.of("revision", "set", "remove");

  static final String NOT_FOUND = "Locale not found";
  static final String CACHE_CONTROL = "private, no-cache";

  private final LocalizationStore store = new LocalizationStore();

  public LocalizationResource(ViewStudioService service) {
    super(service);
  }

  /** {@code {"locales": [...]}}: {@code system} first, then {@code default}, then the languages by id. */
  @GET
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response list() {
    return run(
        "localization.list",
        call -> {
          List<LocaleRow> rows = db().call(c -> store.list(c, call.realm()));
          return ok(listBody(rows, SystemTexts.size()));
        });
  }

  /**
   * The merged token map of a locale ({@code ?locale=}, absent = {@code default}) with the fallback order of
   * {@link Localizations}; the {@code system} layer is the one of the requested locale ({@link
   * SystemTexts#tokens(String)}: the English texts with their translation, if View Studio ships one). Strong {@code ETag} over the body, {@code Cache-Control: private, no-cache}; a matching
   * {@code If-None-Match} gives 304.
   */
  @GET
  @Path("effective")
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response effective(@QueryParam("locale") String locale, @HeaderParam("If-None-Match") String ifNoneMatch) {
    return run(
        "localization.effective",
        call -> {
          String requested = requestedLocale(locale);
          List<String> chain = Localizations.chain(requested);
          ObjectNode body =
              db().call(
                  c -> {
                    Map<String, JsonNode> rows = new HashMap<>();
                    for (LocaleRow r : store.findMany(c, call.realm(), chain)) {
                      rows.put(r.locale(), r.tokens());
                    }
                    return Localizations.effective(
                        requested, rows, SystemTexts.tokens(requested), store.locales(c, call.realm()));
                  });
          byte[] bytes = Json.writeBytes(body);
          String etag = HttpCaching.strong(LibraryFiles.sha256Hex(bytes));
          if (HttpCaching.matches(ifNoneMatch, etag)) {
            return Response.notModified().header("ETag", etag).header("Cache-Control", CACHE_CONTROL).build();
          }
          return Response.ok(bytes)
              .type(JSON)
              .header("ETag", etag)
              .header("Cache-Control", CACHE_CONTROL)
              .build();
        });
  }

  /**
   * One locale with its entries. {@code system} and {@code default} always answer; other missing rows 404. For
   * {@code system}, {@code ?locale=} names the locale whose lookup the layer is for ({@link #systemTable}); other
   * locales ignore it.
   */
  @GET
  @Path("{locale}")
  @RolesAllowed({Constants.READ_INSIGHTS_ROLE, Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response get(@PathParam("locale") String locale, @QueryParam("locale") String lookupLocale) {
    return run(
        "localization.get",
        call -> {
          if (LocalizationValidator.SYSTEM.equals(locale)) {
            return ok(systemTable(lookupLocale));
          }
          if (!LocalizationValidator.isWritableLocale(locale)) {
            throw ApiException.notFound(NOT_FOUND);
          }
          Optional<LocaleRow> row = db().call(c -> store.find(c, call.realm(), locale));
          return ok(table(locale, row.orElse(null)));
        });
  }

  /** Replaces the whole map of a locale; revision 0 creates the row. */
  @PUT
  @Path("{locale}")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response replace(@PathParam("locale") String locale, String text) {
    return run(
        "localization.replace",
        call -> {
          checkBodySize(text);
          RequestFields f = new RequestFields(body(text), PUT_KEYS);
          checkLocale(f, locale);
          Integer revision = revision(f);
          JsonNode tokens = f.node("tokens");
          f.addAll(LocalizationValidator.validateTokens(tokens, "tokens"));
          f.throwIfAny();
          JsonNode stored = LocalizationValidator.normalize(tokens);
          LocaleRow row =
              db().call(
                  c -> {
                    write(c, call, locale, revision, cur -> stored);
                    return store.find(c, call.realm(), locale).orElseThrow();
                  });
          return ok(table(locale, row));
        });
  }

  /** Sets and removes entries of a locale; revision 0 creates the row. */
  @PATCH
  @Path("{locale}")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response patch(@PathParam("locale") String locale, String text) {
    return run(
        "localization.patch",
        call -> {
          checkBodySize(text);
          RequestFields f = new RequestFields(body(text), PATCH_KEYS);
          checkLocale(f, locale);
          Integer revision = revision(f);
          JsonNode set = f.node("set");
          JsonNode remove = f.node("remove");
          if (set != null) {
            f.addAll(LocalizationValidator.validateTokens(set, "set"));
          }
          f.addAll(LocalizationValidator.validateRemove(remove, set, "remove"));
          f.throwIfAny();
          LocaleRow row =
              db().call(
                  c -> {
                    write(c, call, locale, revision, cur -> merge(cur, set, remove));
                    return store.find(c, call.realm(), locale).orElseThrow();
                  });
          return ok(table(locale, row));
        });
  }

  /** Deletes a language row. {@code system} and {@code default} cannot be deleted (400). */
  @DELETE
  @Path("{locale}")
  @RolesAllowed({Constants.WRITE_INSIGHTS_ROLE, Constants.WRITE_ADMIN_ROLE})
  public Response delete(@PathParam("locale") String locale, @QueryParam("revision") String revisionText) {
    return run(
        "localization.delete",
        call -> {
          if (LocalizationValidator.SYSTEM.equals(locale) || LocalizationValidator.DEFAULT.equals(locale)) {
            throw ApiException.validation(
                "Request is invalid", "locale", "the locale " + locale + " cannot be deleted");
          }
          if (!LocalizationValidator.isLanguage(locale)) {
            throw ApiException.notFound(NOT_FOUND);
          }
          int revision = QueryParams.revision(revisionText);
          db().run(
              c -> {
                store.lock(c, call.realm());
                store.delete(c, call.realm(), locale, revision);
              });
          return noContent();
        });
  }

  // ---------------------------------------------------------------------------------------------------------------

  /** The new stored map of a write, computed from the current one (an empty map when the row does not exist). */
  @FunctionalInterface
  interface Change {
    JsonNode apply(JsonNode current);
  }

  /**
   * The write rule shared by {@code PUT} and {@code PATCH}: under the realm's lock, revision 0 creates a missing row
   * (409 when it exists), any other revision must be the current one (409 also when the row does not exist).
   */
  private void write(Connection c, Call call, String locale, int revision, Change change) throws SQLException {
    store.lock(c, call.realm());
    Optional<LocaleRow> cur = store.find(c, call.realm(), locale);
    if (revision == 0) {
      if (cur.isPresent()) {
        throw Stale.conflict(cur.get().revision());
      }
      store.insert(c, call.realm(), locale, checkCount(change.apply(Json.newObject())), call.username());
      return;
    }
    if (cur.isEmpty()) {
      throw Stale.conflict(0);
    }
    Stale.check(cur.get().revision(), revision);
    store.update(c, call.realm(), locale, revision, checkCount(change.apply(cur.get().tokens())), call.username());
  }

  /** The current map with {@code remove} taken out and {@code set} put in (normalised). */
  static ObjectNode merge(JsonNode current, JsonNode set, JsonNode remove) {
    ObjectNode out = current != null && current.isObject() ? ((ObjectNode) current).deepCopy() : Json.newObject();
    if (remove != null && remove.isArray()) {
      remove.forEach(k -> out.remove(k.textValue()));
    }
    if (set != null && set.isObject()) {
      out.setAll(LocalizationValidator.normalize(set));
    }
    return out;
  }

  /** 400 (path {@code set}) when a write would leave more than {@link Limits#LOCALIZATION_KEYS} keys in a row. */
  static JsonNode checkCount(JsonNode tokens) {
    if (tokens.size() > Limits.LOCALIZATION_KEYS) {
      throw ApiException.validation(
          "Request is invalid", "set", "a locale holds at most " + Limits.LOCALIZATION_KEYS + " keys");
    }
    return tokens;
  }

  /** 413 {@code TOO_LARGE} (path {@code body}) for a request body over {@link Limits#LOCALIZATION_BODY_BYTES}. */
  static void checkBodySize(String text) {
    if (text == null) {
      return;
    }
    // A UTF-8 encoding has at least one byte per char, so a longer text is too large without encoding it.
    if (text.length() > Limits.LOCALIZATION_BODY_BYTES
        || text.getBytes(StandardCharsets.UTF_8).length > Limits.LOCALIZATION_BODY_BYTES) {
      throw ApiException.tooLarge(
          "Request body is too large",
          List.of(new ApiException.Detail("body", "more than " + Limits.LOCALIZATION_BODY_BYTES + " bytes")));
    }
  }

  /** The locale of {@code ?locale=}: absent or blank is {@code default}; otherwise a writable locale id, else 400. */
  static String requestedLocale(String locale) {
    if (locale == null || locale.isBlank()) {
      return LocalizationValidator.DEFAULT;
    }
    if (!LocalizationValidator.isWritableLocale(locale)) {
      throw ApiException.validation(
          "Request is invalid", "locale", "must be default or match " + LocalizationValidator.LOCALE.pattern());
    }
    return locale;
  }

  private static void checkLocale(RequestFields f, String locale) {
    String problem = LocalizationValidator.writableLocaleProblem(locale);
    if (problem != null) {
      f.add("locale", problem);
    }
  }

  private static Integer revision(RequestFields f) {
    Integer revision = f.integer("revision", true);
    if (revision != null && revision < 0) {
      f.add("revision", "must not be negative");
    }
    return revision;
  }

  /** The body of a single locale; a missing {@code default} row is the empty map with revision 0. */
  static ObjectNode table(String locale, LocaleRow row) {
    if (row == null) {
      if (!LocalizationValidator.DEFAULT.equals(locale)) {
        throw ApiException.notFound(NOT_FOUND);
      }
      return Dto.localeTable(locale, 0, false, Json.newObject());
    }
    return Dto.localeTable(locale, row.revision(), false, row.tokens());
  }

  /**
   * The body of {@code GET /localization/system?locale=}: the system layer as the lookup of the requested locale uses
   * it ({@link SystemTexts#tokens(String)}; absent or blank is {@code default}: the English texts), with
   * {@code requested} (the locale it is for) and {@code translations} (the languages View Studio ships a translation
   * of the system texts for). A locale off the rule, or {@code system}, is 400 (path {@code locale}).
   */
  static ObjectNode systemTable(String lookupLocale) {
    String requested = requestedLocale(lookupLocale);
    ObjectNode o = Dto.localeTable(LocalizationValidator.SYSTEM, 0, true, SystemTexts.tokens(requested));
    o.put("requested", requested);
    ArrayNode translations = o.putArray("translations");
    SystemTexts.loadedTranslations().forEach(translations::add);
    return o;
  }

  /** The body of the list: {@code system}, {@code default} (also before its row exists), then the languages. */
  static ObjectNode listBody(List<LocaleRow> rows, int systemKeys) {
    ObjectNode o = Json.newObject();
    ArrayNode locales = o.putArray("locales");
    locales.add(Dto.localeSummary(LocalizationValidator.SYSTEM, systemKeys, 0, null, null, true));
    LocaleRow def =
        rows.stream().filter(r -> LocalizationValidator.DEFAULT.equals(r.locale())).findFirst().orElse(null);
    locales.add(
        def == null
            ? Dto.localeSummary(LocalizationValidator.DEFAULT, 0, 0, null, null, false)
            : summary(def));
    rows.stream()
        .filter(r -> !LocalizationValidator.DEFAULT.equals(r.locale()))
        .filter(r -> !LocalizationValidator.SYSTEM.equals(r.locale()))
        .sorted((a, b) -> a.locale().compareTo(b.locale()))
        .forEach(r -> locales.add(summary(r)));
    return o;
  }

  private static ObjectNode summary(LocaleRow r) {
    return Dto.localeSummary(r.locale(), r.keyCount(), r.revision(), r.updatedAt(), r.updatedBy(), false);
  }
}
