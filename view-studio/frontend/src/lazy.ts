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
 * The parts of the studio that are loaded on first use, each a chunk of its own (docs/architecture.md, "Web app"): the
 * View Builder (only for `#/views/<name>/edit`), the menu editor (only for `#/views/menus/<name>`), the localization,
 * theme and state editors (only for `#/views/localization`, `#/views/themes/<name>`, `#/views/states/<name>`) and the
 * Widget Studio with the Library Manager (only for the Widgets page; Monaco is a further chunk below it, loaded when
 * the code editor opens), and the export and import dialogs with "Where used" (on first use from the views
 * page). The views list and the runtime
 * never load any of them. Each module defines its custom elements when it is evaluated.
 */
let builder: Promise<void> | undefined;
let studio: Promise<void> | undefined;
let menuEditor: Promise<void> | undefined;
let localizationEditor: Promise<void> | undefined;
let themeEditor: Promise<void> | undefined;
let stateEditor: Promise<void> | undefined;
let packaging: Promise<void> | undefined;

function once(load: () => Promise<unknown>, keep: (p: Promise<void> | undefined) => void): Promise<void> {
  const p = load().then(() => undefined);
  // A failed load (network) may be retried on the next use.
  p.catch(() => keep(undefined));
  keep(p);
  return p;
}

/** Loads and defines `<or-view-builder>`. */
export function loadBuilder(): Promise<void> {
  return builder ?? once(() => import('./builder/view-builder.js'), (p) => { builder = p; });
}

/** Loads and defines `<vs-widget-studio>`, `<vs-library-manager>`, `<vs-test-console>` and `<vs-code-editor>`. */
export function loadWidgetStudio(): Promise<void> {
  return studio ?? once(() => import('./pages/studio-elements.js'), (p) => { studio = p; });
}

/** Loads and defines `<or-menu-editor>` and `<vs-menu-preview>`. */
export function loadMenuEditor(): Promise<void> {
  return menuEditor ?? once(() => import('./menus/menu-editor.js'), (p) => { menuEditor = p; });
}

/** Loads and defines `<or-localization-editor>` (docs/presentation.md, "The localization editor"). */
export function loadLocalizationEditor(): Promise<void> {
  return localizationEditor ?? once(() => import('./presentation/localization-editor.js'), (p) => { localizationEditor = p; });
}

/** Loads and defines `<or-theme-editor>` (docs/presentation.md, "The theme editor"). */
export function loadThemeEditor(): Promise<void> {
  return themeEditor ?? once(() => import('./presentation/theme-editor.js'), (p) => { themeEditor = p; });
}

/** Loads and defines `<or-state-editor>` (docs/presentation.md, "The state editor"). */
export function loadStateEditor(): Promise<void> {
  return stateEditor ?? once(() => import('./presentation/state-editor.js'), (p) => { stateEditor = p; });
}

/** Loads and defines `<vs-export-dialog>`, `<vs-import-dialog>`, `<vs-asset-picker>` and `<vs-where-used>` (docs/packaging.md). */
export function loadPackaging(): Promise<void> {
  return packaging ?? once(() => import('./packaging/index.js'), (p) => { packaging = p; });
}
