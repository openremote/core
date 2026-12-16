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

import { versioned } from './build-id.js';

/**
 * URL of the deployed studio folder (the folder that holds sandbox.html and silent-callback.html). Set once by the
 * entry module `view-studio.ts` from its own URL, so it is right wherever the folder is served.
 */
let base = '';

export function setAppBase(url: string): void {
  base = url;
}

export function appBase(): string {
  return base || new URL('./', document.baseURI).href;
}

/** URL of a stable-named file of the studio folder (`sandbox.html`), with `?v=<build id>` against stale caches. */
export function appFileUrl(file: string, baseUrl = appBase()): string {
  return versioned(new URL(file, baseUrl));
}
