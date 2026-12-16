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

/** Material Design Icons (the Manager's icon set) as inline SVG; the paths are static constants. */
import { html, type TemplateResult } from 'lit';
import {
  mdiAccountCircle, mdiAlert, mdiAlertCircle, mdiArchiveArrowDown, mdiCheckCircle, mdiChevronDown, mdiChevronRight,
  mdiClose, mdiCloudUpload, mdiContentCopy, mdiContentSave, mdiDelete, mdiFlaskOutline, mdiInformation, mdiLock,
  mdiLogout, mdiMagnify, mdiPackageVariantClosed, mdiPlay, mdiPlus, mdiPuzzle, mdiRestart, mdiUpload,
  mdiViewDashboard, mdiSourceBranch, mdiUndo, mdiRedo, mdiHistory, mdiLinkVariant, mdiLinkVariantOff,
  mdiCursorDefaultClickOutline, mdiAccessPoint, mdiTune, mdiDatabaseOutline, mdiFileTreeOutline, mdiViewGridPlusOutline,
  mdiArrowUp, mdiArrowDown, mdiArrowRightBottom, mdiArrowLeftTop, mdiPencil, mdiContentDuplicate, mdiContentPaste,
  mdiOpenInNew, mdiLightningBolt, mdiMagnet, mdiDragVertical, mdiArrowLeft, mdiFormatListChecks, mdiTableLarge,
  mdiChartLine, mdiNumeric, mdiGestureTapButton, mdiFormTextbox, mdiViewColumn, mdiViewGrid, mdiCursorMove,
  mdiPuzzleOutline, mdiVariable, mdiAccount, mdiDownload, mdiLocationEnter, mdiLocationExit,
  mdiTranslate, mdiPaletteOutline, mdiTrafficLightOutline, mdiFilterVariant, mdiContrastCircle, mdiStar, mdiFileDelimited, mdiCodeJson,
  mdiMenu, mdiApplicationOutline,
} from '@mdi/js';

export const icons = {
  account: mdiAccountCircle, alert: mdiAlert, error: mdiAlertCircle, deprecate: mdiArchiveArrowDown,
  ok: mdiCheckCircle, expanded: mdiChevronDown, collapsed: mdiChevronRight, close: mdiClose, publish: mdiCloudUpload,
  copy: mdiContentCopy, save: mdiContentSave, delete: mdiDelete, test: mdiFlaskOutline, info: mdiInformation,
  lock: mdiLock, logout: mdiLogout, search: mdiMagnify, library: mdiPackageVariantClosed, play: mdiPlay, add: mdiPlus,
  widget: mdiPuzzle, restart: mdiRestart, upload: mdiUpload, view: mdiViewDashboard, clone: mdiSourceBranch,
  undo: mdiUndo, redo: mdiRedo, history: mdiHistory, link: mdiLinkVariant, unlink: mdiLinkVariantOff,
  interact: mdiCursorDefaultClickOutline, live: mdiAccessPoint, tune: mdiTune, data: mdiDatabaseOutline,
  tree: mdiFileTreeOutline, palette: mdiViewGridPlusOutline, up: mdiArrowUp, down: mdiArrowDown, into: mdiArrowRightBottom,
  outOf: mdiArrowLeftTop, edit: mdiPencil, duplicate: mdiContentDuplicate, paste: mdiContentPaste, openNew: mdiOpenInNew,
  event: mdiLightningBolt, snap: mdiMagnet, drag: mdiDragVertical, back: mdiArrowLeft, problems: mdiFormatListChecks,
  session: mdiAccount, parameter: mdiVariable, download: mdiDownload, bindIn: mdiLocationEnter, bindOut: mdiLocationExit,
  'w-table': mdiTableLarge, 'w-chart-line': mdiChartLine, 'w-numeric': mdiNumeric, 'w-gesture-tap-button': mdiGestureTapButton,
  'w-form-textbox': mdiFormTextbox, 'w-view-column': mdiViewColumn, 'w-view-grid': mdiViewGrid, 'w-cursor-move': mdiCursorMove,
  // The built-ins of docs/navigation.md and docs/presentation.md (menu-nav, view-slot, locale-select, theme-select).
  'w-menu': mdiMenu, 'w-application-outline': mdiApplicationOutline, 'w-translate': mdiTranslate, 'w-palette': mdiPaletteOutline,
  'w-default': mdiPuzzleOutline,
  translate: mdiTranslate, theme: mdiPaletteOutline, state: mdiTrafficLightOutline, filter: mdiFilterVariant,
  contrast: mdiContrastCircle, star: mdiStar, csv: mdiFileDelimited, json: mdiCodeJson,
} as const;

export type IconName = keyof typeof icons;

/** A decorative icon (hidden from assistive technology; the control carries the text). */
export function icon(name: IconName): TemplateResult {
  return html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d=${icons[name]}></path></svg>`;
}

/** Icon of a widget manifest's `icon` name (the built-ins' names), a puzzle piece for any other. */
export function widgetIcon(name: string | undefined): TemplateResult {
  const key = `w-${name ?? ''}` as IconName;
  return icon(key in icons ? key : 'w-default');
}
