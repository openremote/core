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
 * Styles shared by the localization, theme and state editors (docs/presentation.md): the top bar (the menu editor's
 * look: back link, title, unsaved chip, a save rule left of the fixed buttons, Save last), panels, fields and dialogs.
 */
import { css } from 'lit';

export const presentationEditorStyles = css`
  :host { display: flex; flex-direction: column; height: 100%; min-height: 0; min-width: 0; }
  .pad { padding: 16px; display: grid; gap: 10px; align-content: start; }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .frame { display: flex; flex-direction: column; height: 100%; min-height: 0; }
  .topbar { display: flex; align-items: center; gap: 8px; padding: 6px 12px; background: var(--vs-surface); border-bottom: 1px solid var(--vs-border); flex-wrap: wrap; min-height: 46px; box-sizing: border-box; }
  .topbar .title { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
  .topbar h2 { font-size: 16px; font-weight: 500; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 32ch; }
  .topbar .spacer { flex: 1; }
  .topbar .save-rule { max-width: 28ch; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .live { font-size: 12px; color: var(--vs-muted); max-width: 40ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .live.error { color: var(--vs-error); }
  .chip.default-chip { border-color: var(--vs-primary); }
  .field { display: grid; gap: 4px; min-width: 0; }
  .field > label, .field > .label { font-weight: 500; font-size: 13px; }
  .field .hint, .field .error-text { font-size: 12px; }
  .check { display: inline-flex; gap: 6px; align-items: center; font-size: 13px; }
  .notice.inline { margin: 0; }
  ul.details { margin: 6px 0 0; padding-left: 18px; max-height: 180px; overflow: auto; }
  dialog .body { display: grid; gap: 10px; }
  dialog .wide { width: min(640px, 86vw); }
  table.summary { border-collapse: collapse; font-size: 13px; }
  table.summary th, table.summary td { border-bottom: 1px solid var(--vs-border); padding: 3px 10px 3px 0; text-align: left; }
  table.summary td.num { text-align: right; font-variant-numeric: tabular-nums; }
  .truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  @media (max-width: 1100px) {
    .topbar h2 { max-width: 20ch; }
    .live { max-width: 24ch; }
  }
`;
