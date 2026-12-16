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
 * Shared styles. Colours and font come from the OpenRemote Manager's CSS custom properties (`--or-app-color1..6`)
 * with the Manager's default values as fallbacks, so the studio follows a realm's theme inside the Manager.
 */
import { css } from 'lit';

export const baseStyles = css`
  :host {
    --vs-surface: var(--or-app-color1, #ffffff);
    --vs-bg: var(--or-app-color2, #f9f9f9);
    --vs-text: var(--or-app-color3, #4c4c4c);
    --vs-primary: var(--or-app-color4, #4d9d2a);
    --vs-border: var(--or-app-color5, #cccccc);
    --vs-error: var(--or-app-color6, #be0000);
    --vs-warn: #9a5b00;
    --vs-info: #1f6fb2;
    --vs-muted: color-mix(in srgb, var(--vs-text) 68%, var(--vs-surface));
    --vs-hover: color-mix(in srgb, var(--vs-primary) 8%, var(--vs-surface));
    --vs-selected: color-mix(in srgb, var(--vs-primary) 16%, var(--vs-surface));
    --vs-mono: 'Roboto Mono', Consolas, 'Courier New', monospace;
    font-family: var(--or-font-family, 'Roboto', 'Helvetica Neue', Helvetica, Arial, sans-serif);
    font-size: 14px;
    line-height: 1.4;
    color: var(--vs-text);
    box-sizing: border-box;
  }
  *, *::before, *::after { box-sizing: inherit; }
  [hidden] { display: none !important; }

  button, input, select, textarea { font: inherit; color: inherit; }
  :focus-visible { outline: 2px solid var(--vs-primary); outline-offset: 1px; }

  .btn {
    display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 12px;
    border: 1px solid var(--vs-border); border-radius: 4px; background: var(--vs-surface); cursor: pointer;
    white-space: nowrap; font-size: 13px; font-weight: 500; text-transform: none;
  }
  .btn:hover:not(:disabled) { background: var(--vs-hover); }
  .btn:disabled { opacity: .5; cursor: default; }
  .btn.primary { background: var(--vs-primary); border-color: var(--vs-primary); color: #fff; }
  .btn.primary:hover:not(:disabled) { background: color-mix(in srgb, var(--vs-primary) 85%, #000); }
  .btn.danger { color: var(--vs-error); border-color: color-mix(in srgb, var(--vs-error) 50%, var(--vs-border)); }
  .btn.small { height: 26px; padding: 0 8px; font-size: 12px; }
  .btn.icon-only { padding: 0 6px; }
  .btn svg, .icon { width: 18px; height: 18px; fill: currentColor; flex: none; }
  .btn.small svg { width: 16px; height: 16px; }

  input[type=text], input[type=number], input[type=search], input[type=datetime-local], select, textarea {
    border: 1px solid var(--vs-border); border-radius: 4px; background: var(--vs-surface); padding: 5px 8px;
    min-height: 30px; font-size: 13px;
  }
  textarea { font-family: var(--vs-mono); font-size: 12px; resize: vertical; }
  input[aria-invalid=true], textarea[aria-invalid=true] { border-color: var(--vs-error); }
  label { font-size: 12px; font-weight: 500; }

  .chip {
    display: inline-flex; align-items: center; gap: 4px; padding: 1px 7px; border-radius: 10px; font-size: 11px;
    font-weight: 500; border: 1px solid var(--vs-border); background: var(--vs-bg); white-space: nowrap; line-height: 16px;
  }
  .chip.draft { border-style: dashed; }
  .chip.published { border-color: var(--vs-primary); color: color-mix(in srgb, var(--vs-primary) 75%, #000); }
  .chip.deprecated { border-color: var(--vs-warn); color: var(--vs-warn); }
  .chip.builtin { border-color: var(--vs-info); color: var(--vs-info); }

  .muted { color: var(--vs-muted); }
  .mono { font-family: var(--vs-mono); }
  .error-text { color: var(--vs-error); font-size: 12px; }
  .hint { font-size: 12px; color: var(--vs-muted); }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

  .tabs { display: flex; gap: 0; border-bottom: 1px solid var(--vs-border); background: var(--vs-surface); }
  .tabs [role=tab] {
    border: 0; border-bottom: 2px solid transparent; background: none; padding: 8px 14px; cursor: pointer;
    font-size: 13px; font-weight: 500; color: var(--vs-muted); display: inline-flex; gap: 6px; align-items: center;
  }
  .tabs [role=tab][aria-selected=true] { color: var(--vs-text); border-bottom-color: var(--vs-primary); }
  .tabs [role=tab]:hover { color: var(--vs-text); }
  .badge { font-size: 11px; min-width: 18px; padding: 0 5px; border-radius: 9px; background: var(--vs-bg); border: 1px solid var(--vs-border); }
  .badge.error { background: var(--vs-error); border-color: var(--vs-error); color: #fff; }

  dialog {
    border: 1px solid var(--vs-border); border-radius: 6px; padding: 0; min-width: 380px; max-width: min(640px, 92vw);
    color: var(--vs-text); background: var(--vs-surface); box-shadow: 0 8px 28px rgba(0,0,0,.25);
  }
  dialog::backdrop { background: rgba(0,0,0,.35); }
  dialog header { padding: 14px 18px 4px; font-size: 16px; font-weight: 500; }
  dialog .body { padding: 8px 18px; display: grid; gap: 10px; }
  dialog footer { padding: 12px 18px 16px; display: flex; justify-content: flex-end; gap: 8px; }
  .field { display: grid; gap: 4px; }
  .details { margin: 0; padding-left: 18px; font-size: 12px; }
  .details code { font-family: var(--vs-mono); }
  .notice { padding: 8px 12px; border-radius: 4px; border: 1px solid var(--vs-border); background: var(--vs-bg); font-size: 13px; }
  .notice.error { border-color: var(--vs-error); background: color-mix(in srgb, var(--vs-error) 6%, var(--vs-surface)); }
  .notice.warn { border-color: var(--vs-warn); background: color-mix(in srgb, var(--vs-warn) 6%, var(--vs-surface)); }

  table.grid { border-collapse: collapse; width: 100%; font-size: 13px; }
  table.grid th { text-align: left; font-weight: 500; color: var(--vs-muted); border-bottom: 1px solid var(--vs-border); padding: 6px 8px; position: sticky; top: 0; background: var(--vs-surface); }
  table.grid td { border-bottom: 1px solid color-mix(in srgb, var(--vs-border) 50%, transparent); padding: 6px 8px; vertical-align: top; }
`;
