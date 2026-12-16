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

/** Styles shared by the export and import dialogs (docs/packaging.md). */
import { css } from 'lit';

export const packagingStyles = css`
  dialog.wide { width: min(760px, 94vw); max-width: min(760px, 94vw); }
  dialog .body { max-height: min(70vh, 720px); overflow: auto; }
  .row { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
  .check { display: inline-flex; gap: 6px; align-items: center; font-size: 13px; }
  fieldset.inline { border: 0; margin: 0; padding: 0; display: inline-flex; gap: 10px; align-items: center; }
  fieldset.inline legend { float: left; margin-right: 6px; font-size: 13px; color: var(--vs-muted); padding: 0; }
  .label { font-size: 13px; color: var(--vs-muted); }
  ul.tree { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
  ul.tree summary { cursor: pointer; font-weight: 500; font-size: 13px; }
  ul.tree ul { list-style: none; margin: 2px 0 4px; padding-left: 18px; font-size: 13px; }
  ul.tree li li { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; padding: 1px 0; }
  .size { color: var(--vs-muted); font-size: 12px; margin-left: auto; }
  .chip.tone-good { border-color: var(--vs-primary); color: var(--vs-primary); }
  .chip.tone-info { border-color: var(--vs-info); color: var(--vs-info); }
  .chip.tone-muted { color: var(--vs-muted); }
  .chip.tone-warn { border-color: var(--vs-warn); color: var(--vs-warn); }
  .chip.tone-bad { border-color: var(--vs-error); color: var(--vs-error); font-weight: 500; }
  .drop { border: 2px dashed var(--vs-border); border-radius: 6px; padding: 14px; display: grid; gap: 6px; justify-items: start; }
  .drop.over { border-color: var(--vs-primary); background: var(--vs-hover); }
  table.grid { width: 100%; border-collapse: collapse; font-size: 13px; }
  table.grid td { padding: 4px 8px; border-bottom: 1px solid var(--vs-border); vertical-align: top; }
  .flag { color: var(--vs-warn); font-size: 12px; }
  .ok { color: var(--vs-primary); font-size: 12px; }
  .bad { color: var(--vs-error); font-size: 12px; }
  a { color: var(--vs-primary); }
`;
