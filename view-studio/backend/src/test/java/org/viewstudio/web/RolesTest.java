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

import org.viewstudio.testing.TestCase;

/** docs/api.md, Roles: the three roles are atomic; R = any of them, W = write:insights or write:admin, A = admin. */
public class RolesTest extends TestCase {

  public void testReaderEditorAdmin() {
    Roles.Caller reader = new Roles.Caller(true, false, false);
    assertTrue(reader.canRead() && !reader.canWriteViews() && !reader.canWriteWidgets(), "reader");
    Roles.Caller editor = new Roles.Caller(false, true, false);
    assertTrue(editor.canRead() && editor.canWriteViews() && !editor.canWriteWidgets(), "editor without read role");
    Roles.Caller admin = new Roles.Caller(false, false, true);
    assertTrue(admin.canRead() && admin.canWriteViews() && admin.canWriteWidgets(), "admin without other roles");
    Roles.Caller none = new Roles.Caller(false, false, false);
    assertFalse(none.canRead() || none.canWriteViews() || none.canWriteWidgets(), "no role");
    Roles.Caller all = new Roles.Caller(true, true, true);
    assertTrue(all.canRead() && all.canWriteViews() && all.canWriteWidgets(), "super user");
  }
}
