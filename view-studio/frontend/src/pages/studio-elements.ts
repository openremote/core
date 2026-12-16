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
 * The Widget Studio's elements, one lazily loaded chunk (`loadWidgetStudio` in `src/lazy.ts`). Monaco is not part of
 * it: `<vs-code-editor>` imports it when it opens.
 */
import { VsCodeEditor } from '../editor/code-editor.js';
import { VsLibraryManager } from './library-manager.js';
import { VsTestConsole } from './test-console.js';
import { VsWidgetStudio } from './widget-studio.js';

const ELEMENTS: ReadonlyArray<[string, CustomElementConstructor]> = [
  ['vs-code-editor', VsCodeEditor],
  ['vs-test-console', VsTestConsole],
  ['vs-widget-studio', VsWidgetStudio],
  ['vs-library-manager', VsLibraryManager],
];

for (const [name, ctor] of ELEMENTS) {
  // A second copy of the bundle (for example after a hot reload) must not throw.
  if (!customElements.get(name)) customElements.define(name, ctor);
}

export { VsCodeEditor, VsLibraryManager, VsTestConsole, VsWidgetStudio };
