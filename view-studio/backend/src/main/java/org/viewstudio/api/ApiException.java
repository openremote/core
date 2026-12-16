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

package org.viewstudio.api;

import java.util.List;
import java.util.Objects;

/**
 * An error that is answered to the client with the error body of docs/api.md:
 * {@code {"error": "<CODE>", "message": "...", "details": [{"path": "...", "message": "..."}]}}.
 *
 * <p>Instances are created through the factories only. The exception carries no stack trace: it is a planned answer
 * to a client mistake, not a fault of the server.
 */
public final class ApiException extends RuntimeException {

  private static final long serialVersionUID = 1L;

  public static final String VALIDATION_FAILED = "VALIDATION_FAILED";
  public static final String NOT_FOUND = "NOT_FOUND";
  public static final String CONFLICT = "CONFLICT";
  public static final String TOO_LARGE = "TOO_LARGE";
  /** Not listed in docs/api.md (403 is normally produced by the platform); used for checks the extension makes itself. */
  public static final String FORBIDDEN = "FORBIDDEN";
  /** Not listed in docs/api.md; used when the extension failed to start (for example a failed migration). */
  public static final String UNAVAILABLE = "UNAVAILABLE";

  /** One entry of {@code details}. */
  public record Detail(String path, String message) {
    public Detail {
      Objects.requireNonNull(path, "path");
      Objects.requireNonNull(message, "message");
    }
  }

  private final int status;
  private final String code;
  private final transient List<Detail> details;

  private ApiException(int status, String code, String message, List<Detail> details) {
    super(Objects.requireNonNull(message, "message"), null, false, false);
    this.status = status;
    this.code = Objects.requireNonNull(code, "code");
    this.details = details == null ? List.of() : List.copyOf(details);
  }

  /** HTTP status to answer with. */
  public int getStatus() {
    return status;
  }

  /** The {@code error} code of the body, for example {@code VALIDATION_FAILED}. */
  public String getCode() {
    return code;
  }

  /** The {@code details} of the body; never null, may be empty, unmodifiable. */
  public List<Detail> getDetails() {
    return details;
  }

  public static ApiException validation(String message) {
    return new ApiException(400, VALIDATION_FAILED, message, List.of());
  }

  public static ApiException validation(String message, List<Detail> details) {
    return new ApiException(400, VALIDATION_FAILED, message, details);
  }

  /** A validation failure with exactly one detail. */
  public static ApiException validation(String message, String path, String detailMessage) {
    return new ApiException(400, VALIDATION_FAILED, message, List.of(new Detail(path, detailMessage)));
  }

  public static ApiException notFound(String message) {
    return new ApiException(404, NOT_FOUND, message, List.of());
  }

  public static ApiException conflict(String message) {
    return new ApiException(409, CONFLICT, message, List.of());
  }

  public static ApiException conflict(String message, List<Detail> details) {
    return new ApiException(409, CONFLICT, message, details);
  }

  public static ApiException tooLarge(String message) {
    return new ApiException(413, TOO_LARGE, message, List.of());
  }

  public static ApiException tooLarge(String message, List<Detail> details) {
    return new ApiException(413, TOO_LARGE, message, details);
  }

  public static ApiException forbidden(String message) {
    return new ApiException(403, FORBIDDEN, message, List.of());
  }

  public static ApiException unavailable(String message) {
    return new ApiException(503, UNAVAILABLE, message, List.of());
  }
}
