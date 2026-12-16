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
 * Names with `[[key]]` tokens as the Studio shows them to the author (docs/presentation.md, "Builder warnings"): the views list, the
 * menus list and the menu editor label a view or a menu by its display name or label, which may be a token. Such a
 * label is resolved through the realm's effective localization, read once per page and only when a label with a
 * token is shown; the locale is the one a run page would start with (docs/presentation.md, "The locale of a page"). An unknown key shows the
 * key, as at run time; before the texts are there (or when they cannot be read) the label shows as written.
 * Editable fields keep the raw token: this is for labels only. The builder resolves with its canvas instead, so that
 * its labels follow the "Preview language".
 */
import { presentationOf, type RuntimeBackend } from '../runtime/backend.js';
import { Localizer, browserStorage, initialLocale, managerLanguage } from '../runtime/presentation.js';

/** True when the text has a `[[key]]` token. */
export const hasToken = (text: string | null | undefined): boolean => typeof text === 'string' && /\[\[[^\[\]]{1,200}\]\]/.test(text);

export class DisplayTexts {
  private localizer: Localizer | undefined;
  private backend: RuntimeBackend | undefined;
  private loaded = false;

  /**
   * `backendOf`: the backend to read the texts from (undefined: labels stay as written); `changed`: called once the
   * texts are there (the page renders again).
   */
  constructor(private readonly backendOf: () => RuntimeBackend | undefined, private readonly changed: () => void) {}

  /** The label of `text`: its tokens resolved once the texts are read (the first label with a token starts the read). */
  resolve(text: string): string {
    if (!hasToken(text)) return text;
    const backend = this.backendOf();
    if (!backend) return text;
    if (this.backend !== backend) this.start(backend);
    return this.loaded && this.localizer ? this.localizer.resolve(text) : text;
  }

  private start(backend: RuntimeBackend): void {
    const storage = browserStorage();
    const localizer = new Localizer(presentationOf(backend), backend.realm, storage);
    this.backend = backend;
    this.localizer = localizer;
    this.loaded = false;
    const locale = initialLocale({
      realm: backend.realm, storage, managerLanguage: managerLanguage(),
      browserLanguage: (globalThis as { navigator?: { language?: string } }).navigator?.language,
    });
    void localizer.load(locale).then(() => {
      if (this.localizer !== localizer) return;
      this.loaded = true;
      this.changed();
    });
  }
}
