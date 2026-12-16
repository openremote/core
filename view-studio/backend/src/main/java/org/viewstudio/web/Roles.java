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

/**
 * Role decisions of docs/api.md as pure functions. The roles are atomic (docs/api.md, Roles):
 * R methods accept any of {@code read:insights}, {@code write:insights}, {@code write:admin}; W methods accept
 * {@code write:insights} or {@code write:admin}; A methods accept {@code write:admin} only. Super users have all
 * three (the caller is built with {@code hasResourceRoleOrIsSuperUser}).
 */
public final class Roles {

  private Roles() {}

  /** What the caller may do, derived from the three client roles. */
  public record Caller(boolean readInsights, boolean writeInsights, boolean writeAdmin) {

    /** R: may call the read methods. */
    public boolean canRead() {
      return readInsights || writeInsights || writeAdmin;
    }

    /** W: may write views and see views with status {@code DRAFT} (in lists and by id). */
    public boolean canWriteViews() {
      return writeInsights || writeAdmin;
    }

    /** A: may write widgets and libraries and see widget drafts and unpublished widgets. */
    public boolean canWriteWidgets() {
      return writeAdmin;
    }
  }
}
