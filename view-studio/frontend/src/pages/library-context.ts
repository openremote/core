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
 * Shared library state of the widgets page: the realm import map and the token-fetched library sources (cached by
 * URL plus ETag for the life of the page), used by the preview and by the Library Manager's import test.
 */
import type { ApiClient } from '../core/api.js';
import { collectLibrarySources, LibraryCache, type CollectedSources } from '../core/loader.js';
import type { ImportMap } from '../core/types.js';

export class LibraryContext {
  readonly cache: LibraryCache;
  private map: Promise<ImportMap> | undefined;

  constructor(private readonly api: ApiClient) {
    this.cache = new LibraryCache((url, etag) => api.fetchText(url, etag));
  }

  readonly toUrl = (path: string): string => this.api.toUrl(path);

  /** The import map (fetched once; `force` fetches it again). */
  importMap(force = false): Promise<ImportMap> {
    if (!this.map || force) {
      const p = this.api.importMap();
      this.map = p;
      p.catch(() => { if (this.map === p) this.map = undefined; });
    }
    return this.map;
  }

  /** After an upload or delete: the next use fetches the import map again and revalidates library sources. */
  invalidate(): void {
    this.map = undefined;
    this.cache.markStale();
  }

  async sourcesFor(code: string): Promise<CollectedSources> {
    const map = await this.importMap();
    return collectLibrarySources(code, map, this.cache, this.toUrl);
  }
}
