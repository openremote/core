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

import java.util.Optional;
import java.util.UUID;
import java.util.regex.Pattern;
import org.viewstudio.api.ApiException;

/**
 * Path ids. docs/api.md: ids are UUID strings, and anything that is not a UUID answers 404 {@code NOT_FOUND}
 * (docs/api.md, Conventions). Only the canonical 8-4-4-4-12 hex form is accepted; {@link UUID#fromString} alone would also
 * accept forms such as {@code 1-1-1-1-1}.
 */
public final class Ids {

  private static final Pattern CANONICAL =
      Pattern.compile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$");

  private Ids() {}

  /** The UUID of a canonical UUID string, or empty for anything else (including null). */
  public static Optional<UUID> parse(String text) {
    if (text == null || !CANONICAL.matcher(text).matches()) {
      return Optional.empty();
    }
    return Optional.of(UUID.fromString(text));
  }

  /** The UUID of a path id, or 404 {@code NOT_FOUND} with {@code message}. */
  public static UUID require(String text, String message) {
    return parse(text).orElseThrow(() -> ApiException.notFound(message));
  }
}
