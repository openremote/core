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
 * Performance marks `view-studio:<step>` (User Timing), to measure where the time goes when a page opens: in the
 * browser console `performance.getEntriesByType('mark').filter((m) => m.name.startsWith('view-studio:'))`. The
 * Manager shell sets its own marks with the same prefix (it does not import this module). Never throws.
 */
export function mark(step: string): void {
  try {
    globalThis.performance?.mark?.(`view-studio:${step}`);
  } catch {
    // Marks are diagnostics only.
  }
}
