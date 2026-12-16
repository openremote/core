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

/**
 * The packaging chunk (docs/packaging.md), loaded by `loadPackaging()` (`src/lazy.ts`) when the views page opens the
 * export or import dialog or "Where used": `<vs-export-dialog>`, `<vs-import-dialog>`, `<vs-asset-picker>` and
 * `<vs-where-used>`. The editors that are lazy chunks themselves import `where-used.js` directly.
 */
import './where-used.js';
import './asset-picker.js';
import './export-dialog.js';
import './import-dialog.js';
