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

import java.util.List;
import java.util.function.BooleanSupplier;
import java.util.regex.Pattern;
import org.viewstudio.api.ApiException;

/**
 * The realms of one request (docs/api.md, "The effective realm").
 *
 * <ul>
 *   <li>{@code pathRealm}: the realm of the request path {@code /api/<pathRealm>/view-studio/...}. The platform
 *       verifies the token against it before the extension runs, so it is always the realm the caller signed in to.
 *   <li>{@code realm}: the effective realm, the only realm the request reads or writes. It is the path realm, unless
 *       the request names a target realm with the query parameter {@value #PARAMETER} and the caller is a super user
 *       ({@code AuthContext.isSuperUser()}: authenticated on {@code master} with the realm role {@code admin}); then
 *       it is the target realm. Whether the target realm exists and is active is checked by the platform
 *       ({@code throwIfNotRealmActiveAndAccessible}) in {@link ViewStudioResource}, the only caller of
 *       {@link #resolve}.
 * </ul>
 *
 * <p>URLs the server hands out (library {@code url}, the import map, {@code Location}) are built with {@link #url}:
 * on the path realm, and with {@code targetRealm=<realm>} when the request carried one, so the caller can use them
 * as they are.
 *
 * @param pathRealm the realm of the request path
 * @param realm the effective realm
 */
public record RequestRealm(String pathRealm, String realm) {

  /** The query parameter that names the target realm. */
  public static final String PARAMETER = "targetRealm";

  /** A realm name as the parameter accepts it (the frontend uses the same pattern). */
  public static final Pattern NAME = Pattern.compile("^[A-Za-z0-9._-]{1,255}$");

  static final String NOT_SUPER_USER = "Only a super user may name a target realm";

  public RequestRealm {
    if (pathRealm == null || realm == null) {
      throw new IllegalArgumentException("realms must not be null");
    }
  }

  /** A request without a target realm: the effective realm is the path realm. */
  public static RequestRealm of(String realm) {
    return new RequestRealm(realm, realm);
  }

  /**
   * The effective realm of a request (pure; the platform's realm checks follow in {@link ViewStudioResource}).
   *
   * <ol>
   *   <li>No {@value #PARAMETER}: the path realm.
   *   <li>Given more than once, or not matching {@link #NAME}: 400 {@code VALIDATION_FAILED} (path
   *       {@value #PARAMETER}).
   *   <li>Equal to the path realm: the path realm (no-op, for everybody).
   *   <li>Any other realm from a caller who is not a super user: 403 {@code FORBIDDEN}, whether the realm exists or
   *       not (nothing is revealed about other realms).
   *   <li>Otherwise the target realm.
   * </ol>
   *
   * @param pathRealm the realm of the path
   * @param values the values of {@value #PARAMETER} in the query (null or empty: absent)
   * @param superUser asked only when a target realm other than the path realm is named
   */
  public static RequestRealm resolve(String pathRealm, List<String> values, BooleanSupplier superUser) {
    if (values == null || values.isEmpty()) {
      return of(pathRealm);
    }
    if (values.size() > 1) {
      throw ApiException.validation("Request is invalid", PARAMETER, "must be given at most once");
    }
    String target = values.get(0);
    if (target == null || !NAME.matcher(target).matches()) {
      throw ApiException.validation("Request is invalid", PARAMETER, "must match " + NAME.pattern());
    }
    if (target.equals(pathRealm)) {
      return of(pathRealm);
    }
    if (!superUser.getAsBoolean()) {
      throw ApiException.forbidden(NOT_SUPER_USER);
    }
    return new RequestRealm(pathRealm, target);
  }

  /** True when the effective realm is not the path realm. */
  public boolean crossRealm() {
    return !pathRealm.equals(realm);
  }

  /** The target realm when the request works on another realm than the path realm, else null. */
  public String targetRealm() {
    return crossRealm() ? realm : null;
  }

  /**
   * The URL of an API path as this caller can call it: {@code /api/<pathRealm>/view-studio<path>}, followed by
   * {@code ?targetRealm=<realm>} (or {@code &...} when {@code path} has a query already) when {@link #crossRealm()}.
   *
   * @param path the part after {@code /view-studio}, starting with {@code /}, already percent-encoded
   */
  public String url(String path) {
    String base = ImportMaps.apiBase(pathRealm) + path;
    if (!crossRealm()) {
      return base;
    }
    return base + (path.indexOf('?') >= 0 ? '&' : '?') + PARAMETER + "=" + ImportMaps.encodeSegment(realm);
  }
}
