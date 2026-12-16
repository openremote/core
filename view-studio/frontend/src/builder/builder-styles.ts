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

/** Styles of `<or-view-builder>` (OpenRemote look of the widget IDE: `baseStyles` plus the builder's own parts). */
import { css } from 'lit';

export const builderStyles = css`
  :host { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--vs-bg); position: relative;
    --vs-accent: var(--vs-primary); --vs-drop: #1f6fb2; --vs-bind: #7b3fb2; }
  :host(.dragging) { user-select: none; -webkit-user-select: none; }
  :host(.dragging) * { cursor: grabbing !important; }

  .topbar { display: flex; align-items: center; gap: 8px; padding: 6px 12px; background: var(--vs-surface);
    border-bottom: 1px solid var(--vs-border); min-height: 48px; flex-wrap: wrap; }
  .topbar .title { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
  .topbar h2 { font-size: 16px; font-weight: 500; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 32ch; }
  .topbar .spacer { flex: 1; }
  .topbar .group { display: inline-flex; gap: 4px; align-items: center; }
  .topbar .sep { width: 1px; align-self: stretch; background: var(--vs-border); margin: 4px 4px; }
  .live { font-size: 12px; max-width: 46ch; white-space: pre-line; }
  .live.error { color: var(--vs-error); }
  .publish-rule { font-size: 11px; color: var(--vs-muted); max-width: 22ch; line-height: 1.2; }
  .publish-rule.blocked { color: var(--vs-error); }
  a.btn { text-decoration: none; color: inherit; }

  vs-split.main { flex: 1 1 auto; }
  .side { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--vs-surface); }
  .side .tabs { flex: none; }
  /*
   * Side panel tabs share the width by their text (flex-basis auto, so "Data" does not take as much as "Dependencies")
   * in a slightly smaller type than page tabs; when the panel is narrower than all labels, the labels shorten with an
   * ellipsis (full text in the tooltip) and a count badge always stays whole: tabs never overlap their neighbours.
   */
  .side .tabs [role=tab] { flex: 1 1 auto; justify-content: center; padding: 8px 5px; gap: 4px; font-size: 12px; overflow: hidden; }
  .side .tabs .tab-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .side .tabs .badge { flex: none; }
  .side .panel { flex: 1 1 auto; min-height: 0; overflow: auto; }
  .panel-pad { padding: 10px; display: grid; gap: 10px; align-content: start; }
  .section-head { display: flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 700; text-transform: uppercase;
    letter-spacing: .04em; color: var(--vs-muted); margin: 6px 0 2px; }
  .section-head .spacer { flex: 1; }
  .empty-note { color: var(--vs-muted); font-size: 12px; padding: 6px 2px; }
  .row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }

  /* Palette */
  .palette-group { display: grid; gap: 4px; }
  .palette-items { display: grid; grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); gap: 6px; }
  .palette-item { all: unset; box-sizing: border-box; display: grid; justify-items: center; gap: 4px; padding: 10px 6px;
    border: 1px solid var(--vs-border); border-radius: 6px; background: var(--vs-surface); cursor: grab; text-align: center;
    font-size: 12px; line-height: 1.2; touch-action: none; }
  .palette-item:hover { border-color: var(--vs-primary); background: var(--vs-hover); }
  .palette-item:focus-visible { outline: 2px solid var(--vs-primary); outline-offset: 1px; }
  .palette-item svg { width: 26px; height: 26px; fill: var(--vs-primary); }

  /* Explorer */
  [role=tree] { list-style: none; margin: 0; padding: 0; font-size: 13px; }
  [role=tree] ul { list-style: none; margin: 0; padding: 0; }
  .tree-row { display: flex; align-items: center; gap: 4px; padding: 3px 6px; border-radius: 4px; cursor: pointer;
    border: 1px solid transparent; touch-action: none; white-space: nowrap; }
  .tree-row:hover { background: var(--vs-hover); }
  .tree-row[aria-selected=true] { background: var(--vs-selected); border-color: color-mix(in srgb, var(--vs-primary) 45%, transparent); }
  [role=treeitem]:focus-visible > .tree-row { outline: 2px solid var(--vs-primary); outline-offset: -2px; }
  [role=treeitem] { outline: none; }
  .tree-row .twisty { all: unset; width: 16px; height: 16px; display: inline-grid; place-items: center; cursor: pointer; }
  .tree-row .twisty svg, .tree-row .ticon svg { width: 16px; height: 16px; fill: currentColor; }
  .tree-row .ticon { display: inline-grid; color: var(--vs-muted); }
  .tree-row .tname { overflow: hidden; text-overflow: ellipsis; }
  .tree-row .tid { color: var(--vs-muted); font-family: var(--vs-mono); font-size: 11px; overflow: hidden; text-overflow: ellipsis; }
  .tree-row .tbadge { margin-left: auto; display: inline-flex; gap: 2px; color: var(--vs-muted); }
  .tree-row .tbadge svg { width: 14px; height: 14px; fill: currentColor; }
  .tree-row .tbadge .ind { display: inline-grid; }
  .tree-row .tbadge .ind.in { color: var(--vs-bind); }
  .tree-row .tbadge .ind.out { color: var(--vs-drop); }
  .tree-row .tbadge .ind.ev { color: #b26b00; }
  .tree-row.problem .tname { text-decoration: underline wavy var(--vs-error); }
  .tree-row input { min-height: 22px; padding: 1px 4px; font-size: 12px; width: 140px; }
  .tree-tools { display: flex; gap: 4px; flex-wrap: wrap; padding: 6px 8px; border-bottom: 1px solid var(--vs-border); background: var(--vs-bg); }

  /* Canvas */
  .centre { display: flex; flex-direction: column; height: 100%; min-height: 0; }
  .canvas-bar { display: flex; gap: 6px; align-items: center; padding: 4px 8px; background: var(--vs-surface);
    border-bottom: 1px solid var(--vs-border); flex-wrap: wrap; font-size: 12px; }
  .canvas-bar .spacer { flex: 1; }
  .toggle { display: inline-flex; align-items: center; gap: 4px; height: 28px; padding: 0 8px; border: 1px solid var(--vs-border);
    border-radius: 4px; background: var(--vs-surface); cursor: pointer; font-size: 12px; font-weight: 500; }
  .toggle[aria-pressed=true] { background: var(--vs-selected); border-color: var(--vs-primary); }
  .toggle svg { width: 16px; height: 16px; fill: currentColor; }
  .scroller { flex: 1 1 auto; min-height: 0; overflow: auto; position: relative;
    background: repeating-conic-gradient(color-mix(in srgb, var(--vs-border) 22%, transparent) 0% 25%, transparent 0% 50%) 50% / 20px 20px; }
  .sizer { position: relative; }
  .frame { position: absolute; left: 24px; top: 24px; transform-origin: 0 0; background: var(--vs-surface);
    box-shadow: 0 1px 3px rgba(0,0,0,.12), 0 0 0 1px var(--vs-border); }
  /* The frame and the stage have a minimum height (inline); the view grows with its content and the canvas scrolls. */
  .stage { position: relative; display: flex; flex-direction: column; }
  .stage > .vs-view { flex: 1 0 auto; }
  .overlay { position: absolute; inset: 0; z-index: 2; outline: none; }
  .overlay.interact { pointer-events: none; }
  .overlay:focus-visible { box-shadow: inset 0 0 0 2px var(--vs-primary); }
  .ov { position: absolute; pointer-events: none; box-sizing: border-box; }
  .ov.hover { border: 1px dashed color-mix(in srgb, var(--vs-primary) 70%, transparent); }
  .ov.sel { border: 2px solid var(--vs-primary); }
  .ov.sel.secondary { border-style: dashed; }
  .ov.tag { pointer-events: none; transform: translateY(-100%); background: var(--vs-primary); color: #fff; font-size: 11px;
    padding: 1px 6px; border-radius: 3px 3px 0 0; white-space: nowrap; font-weight: 500; }
  .ov.tag.below { transform: none; border-radius: 0 0 3px 3px; }
  .ov.handle { pointer-events: auto; width: 10px; height: 10px; background: #fff; border: 2px solid var(--vs-primary); border-radius: 2px; }
  .ov.handle.e { cursor: ew-resize; } .ov.handle.s { cursor: ns-resize; } .ov.handle.se { cursor: nwse-resize; }
  .interact .ov.handle { pointer-events: none; display: none; }
  .ov.drop-container { border: 2px solid var(--vs-drop); background: color-mix(in srgb, var(--vs-drop) 6%, transparent); }
  .ov.drop-line { background: var(--vs-drop); border-radius: 2px; box-shadow: 0 0 0 1px #fff; }
  .ov.drop-cell { border: 2px dashed var(--vs-drop); background: color-mix(in srgb, var(--vs-drop) 14%, transparent); border-radius: 3px; }
  .ov.drop-ghost { border: 2px dashed var(--vs-drop); background: color-mix(in srgb, var(--vs-drop) 10%, transparent); border-radius: 3px; }
  .ov.bind-ok { border: 2px dashed var(--vs-bind); background: color-mix(in srgb, var(--vs-bind) 6%, transparent); border-radius: 3px; }
  .ov.bind-hot { border: 2px solid var(--vs-bind); background: color-mix(in srgb, var(--vs-bind) 16%, transparent); border-radius: 3px; }
  .ov.empty { display: grid; place-items: center; border: 1px dashed color-mix(in srgb, var(--vs-text) 30%, transparent);
    border-radius: 4px; color: var(--vs-muted); font-size: 12px; text-align: center; padding: 4px; }
  .ov.failed { border: 2px solid var(--vs-error); }
  .hint-card { position: absolute; left: 50%; top: 40%; transform: translate(-50%, -50%); max-width: 420px; padding: 16px 18px;
    background: var(--vs-surface); border: 1px solid var(--vs-border); border-radius: 6px; box-shadow: 0 6px 20px rgba(0,0,0,.12);
    display: grid; gap: 8px; z-index: 3; font-size: 13px; }
  .hint-card h3 { margin: 0; font-size: 15px; font-weight: 500; }
  .hint-card ol { margin: 0; padding-left: 18px; display: grid; gap: 4px; }
  .canvas-state { position: absolute; inset: 0; display: grid; place-items: center; padding: 24px; z-index: 4; pointer-events: none; }
  .canvas-state > * { pointer-events: auto; }

  /* Drag layer (fixed, follows the pointer) */
  .drag-layer { position: fixed; inset: 0; pointer-events: none; z-index: 1000; }
  .ghost { position: fixed; display: inline-flex; gap: 6px; align-items: center; padding: 4px 10px; border-radius: 14px;
    background: var(--vs-surface); border: 1px solid var(--vs-primary); box-shadow: 0 4px 14px rgba(0,0,0,.2); font-size: 12px;
    font-weight: 500; white-space: nowrap; transform: translate(12px, 12px); }
  .ghost.bind { border-color: var(--vs-bind); }
  .ghost svg { width: 16px; height: 16px; fill: currentColor; }
  .reason { position: fixed; transform: translate(12px, 40px); max-width: 300px; padding: 4px 8px; border-radius: 4px; font-size: 12px;
    background: var(--vs-error); color: #fff; box-shadow: 0 2px 8px rgba(0,0,0,.2); white-space: normal; }
  .tree-line { position: fixed; height: 3px; background: var(--vs-drop); border-radius: 2px; }
  .zone-hot { position: fixed; border: 2px solid var(--vs-bind); border-radius: 4px; background: color-mix(in srgb, var(--vs-bind) 10%, transparent); }
  .zone-hot.drop { border-color: var(--vs-drop); background: color-mix(in srgb, var(--vs-drop) 10%, transparent); }

  /* Properties, data, bindings */
  .card { border: 1px solid var(--vs-border); border-radius: 6px; background: var(--vs-surface); }
  .card.selected { border-color: var(--vs-primary); box-shadow: 0 0 0 1px var(--vs-primary); }
  .card.drop-target { border-style: dashed; border-color: var(--vs-bind); }
  .card-head { display: flex; align-items: center; gap: 6px; padding: 6px 8px; cursor: pointer; }
  .card-head .name { font-weight: 500; font-size: 13px; }
  .card-head .spacer { flex: 1; }
  .card-head button.expand { all: unset; display: inline-flex; gap: 6px; align-items: center; cursor: pointer; flex: 1; min-width: 0; }
  .card-head button.expand:focus-visible { outline: 2px solid var(--vs-primary); outline-offset: 2px; }
  .card-body { padding: 8px; border-top: 1px solid var(--vs-border); display: grid; gap: 8px; }
  .form { display: grid; grid-template-columns: minmax(90px, 38%) 1fr; gap: 6px 8px; align-items: center; }
  .form > label { font-size: 12px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; display: flex; gap: 4px; align-items: center; }
  .form .ctl { display: flex; gap: 4px; align-items: center; min-width: 0; }
  .form .ctl > input[type=text], .form .ctl > input[type=number], .form .ctl > select, .form .ctl > textarea { flex: 1 1 auto; min-width: 0; width: 100%; }
  .form .full { grid-column: 1 / -1; }
  .form .bound { grid-column: 2; font-size: 11px; color: var(--vs-bind); display: flex; gap: 4px; align-items: center; margin-top: -4px; }
  .form .bound svg, .form label svg { width: 14px; height: 14px; fill: currentColor; }
  .form .err { grid-column: 2; margin-top: -4px; }
  /* The text of a localizable field in the preview language (docs/presentation.md, "Builder warnings"): one line, cut, full text as title. */
  .form .resolved { grid-column: 2; margin-top: -4px; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .check-inline { display: inline-flex; gap: 6px; align-items: center; font-size: 13px; }
  .canvas-bar .preview-pick { max-width: 150px; }
  .mini { all: unset; display: inline-grid; place-items: center; width: 22px; height: 22px; border-radius: 3px; cursor: pointer; color: var(--vs-muted); flex: none; }
  .mini:hover { background: var(--vs-hover); color: var(--vs-text); }
  .mini:focus-visible { outline: 2px solid var(--vs-primary); }
  .mini svg { width: 16px; height: 16px; fill: currentColor; }
  .chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .col-editor { display: flex; flex-direction: column; gap: 6px; }
  .col-editor textarea { width: 100%; box-sizing: border-box; }
  .col-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
  .col-row { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1.2fr) 52px minmax(0, 0.9fr) auto auto auto auto; gap: 3px; align-items: center; }
  .col-row input, .col-row select { min-width: 0; width: 100%; box-sizing: border-box; font-size: 12px; }
  .col-row .bt { font-size: 10px; color: var(--vs-muted); font-family: var(--vs-mono); }
  /* The state definition of the column (docs/presentation.md, "Evaluation"): its own line under the column's other fields. */
  .col-row .col-state { grid-column: 1 / -1; }
  .col-row .col-more { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 3px; align-items: center; }
  .col-row .col-more select, .col-row .col-more input[type=text], .col-row .col-more input[type=number] { width: auto; flex: 1 1 70px; }
  .col-row .col-more .check-inline { font-size: 12px; white-space: nowrap; }
  .col-note { font-size: 11px; }
  .col-tools, .col-new { flex-wrap: wrap; }
  .col-pick { border: 1px solid var(--vs-border); border-radius: 4px; padding: 6px 8px; margin: 0; display: flex; flex-direction: column; gap: 6px; }
  .col-pick legend { font-size: 12px; padding: 0 4px; }
  .col-pick-list { display: flex; flex-direction: column; gap: 2px; max-height: 200px; overflow: auto; }
  .col-pick-list label { display: flex; gap: 6px; align-items: center; font-size: 12px; }
  .col-pick-list .bt { margin-left: auto; font-size: 10px; color: var(--vs-muted); font-family: var(--vs-mono); }
  .col-json { font-size: 12px; gap: 4px; }
  .dchip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px 2px 4px; border-radius: 12px; font-size: 12px;
    border: 1px solid var(--vs-border); background: var(--vs-bg); cursor: grab; touch-action: none; user-select: none; }
  .dchip:hover { border-color: var(--vs-bind); }
  .dchip:focus-visible { outline: 2px solid var(--vs-primary); outline-offset: 1px; }
  .dchip svg { width: 14px; height: 14px; fill: var(--vs-muted); }
  .dchip .bt { font-size: 10px; color: var(--vs-muted); font-family: var(--vs-mono); }
  .dchip.target { cursor: default; border-style: dashed; }
  .dchip.target.bound { border-style: solid; border-color: var(--vs-bind); }
  .dchip.event { border-color: color-mix(in srgb, #b26b00 55%, var(--vs-border)); }
  .test-out { font-family: var(--vs-mono); font-size: 11px; background: var(--vs-bg); border: 1px solid var(--vs-border); border-radius: 4px;
    padding: 6px; max-height: 180px; overflow: auto; white-space: pre-wrap; word-break: break-all; margin: 0; }
  table.list { width: 100%; border-collapse: collapse; font-size: 12px; }
  table.list td, table.list th { padding: 4px 6px; border-bottom: 1px solid color-mix(in srgb, var(--vs-border) 60%, transparent); text-align: left; vertical-align: top; }
  table.list th { font-weight: 500; color: var(--vs-muted); }
  table.list tr.sel { background: var(--vs-selected); }
  table.list .arrow { color: var(--vs-muted); }
  .problem { all: unset; box-sizing: border-box; display: grid; grid-template-columns: auto 1fr; gap: 2px 8px; padding: 6px 8px; width: 100%;
    border-bottom: 1px solid color-mix(in srgb, var(--vs-border) 60%, transparent); cursor: pointer; font-size: 12px; }
  .problem:hover { background: var(--vs-hover); }
  .problem:focus-visible { outline: 2px solid var(--vs-primary); outline-offset: -2px; }
  .problem .sev { font-weight: 700; font-size: 11px; text-transform: uppercase; display: inline-flex; gap: 3px; align-items: center; }
  .problem .sev svg { width: 14px; height: 14px; fill: currentColor; }
  .problem .sev.error { color: var(--vs-error); }
  .problem .sev.warning { color: var(--vs-warn); }
  .problem .where { grid-column: 2; color: var(--vs-muted); font-family: var(--vs-mono); font-size: 11px; }

  /* Popover and menus */
  .popover { position: fixed; z-index: 1001; width: 320px; max-height: min(460px, 80vh); overflow: auto; background: var(--vs-surface);
    border: 1px solid var(--vs-border); border-radius: 6px; box-shadow: 0 10px 30px rgba(0,0,0,.25); display: grid; gap: 6px; padding: 10px; font-size: 13px; }
  .popover h3 { margin: 0; font-size: 13px; font-weight: 500; }
  .popover .opt { all: unset; box-sizing: border-box; display: flex; gap: 8px; align-items: center; padding: 6px 8px; border-radius: 4px; cursor: pointer; width: 100%; }
  .popover .opt:hover, .popover .opt:focus-visible { background: var(--vs-hover); outline: none; box-shadow: inset 0 0 0 1px var(--vs-primary); }
  .popover .opt[disabled] { opacity: .55; cursor: not-allowed; }
  .popover .opt[disabled]:hover { background: none; box-shadow: none; }
  .popover .opt .bt { margin-left: auto; font-family: var(--vs-mono); font-size: 11px; color: var(--vs-muted); }
  .popover .opt .note { font-size: 11px; color: var(--vs-bind); }
  .popover fieldset { border: 0; margin: 0; padding: 0; display: grid; gap: 2px; }
  .popover legend { font-size: 11px; font-weight: 700; color: var(--vs-muted); text-transform: uppercase; letter-spacing: .04em; padding: 0; margin-bottom: 2px; }
  .popover label.radio, fieldset.use label.radio { display: flex; gap: 6px; align-items: center; font-weight: 400; font-size: 12px; }
  fieldset.use { border: 0; margin: 0; padding: 0; display: grid; gap: 2px; min-width: 0; }
  fieldset.use legend { font-size: 11px; font-weight: 700; color: var(--vs-muted); text-transform: uppercase; letter-spacing: .04em; padding: 0; margin-bottom: 2px; }
  fieldset.use label.radio .bt { margin-left: auto; font-family: var(--vs-mono); font-size: 10px; color: var(--vs-muted); }
  fieldset.use .other { display: flex; gap: 6px; align-items: center; }
  fieldset.use .other label.radio { flex: none; }
  fieldset.use .field-name { flex: 1 1 auto; min-width: 0; min-height: 24px; padding: 2px 6px; }
  fieldset.use .load { margin-top: 4px; }
  .note { font-size: 11px; }
  .menu { position: absolute; z-index: 20; top: calc(100% + 4px); right: 0; min-width: 260px; max-height: 360px; overflow: auto;
    background: var(--vs-surface); border: 1px solid var(--vs-border); border-radius: 6px; box-shadow: 0 8px 24px rgba(0,0,0,.2); padding: 4px; }
  .menu button { all: unset; box-sizing: border-box; display: flex; gap: 6px; width: 100%; padding: 5px 8px; border-radius: 4px; font-size: 12px; cursor: pointer; }
  .menu button:hover, .menu button:focus-visible { background: var(--vs-hover); }
  .menu button[aria-current=true] { font-weight: 700; }
  .menu button.undone { color: var(--vs-muted); }
  .rel { position: relative; }

  dialog.wide { min-width: min(760px, 94vw); max-width: min(980px, 96vw); }
  .lists { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .lists select[size] { width: 100%; min-height: 180px; font-size: 12px; }
  .param-grid { display: grid; grid-template-columns: 1.2fr 1fr 1.2fr auto auto; gap: 6px; align-items: center; }
  .param-grid .head { font-size: 11px; font-weight: 700; color: var(--vs-muted); }
  /* The Dependencies tab (docs/packaging.md). */
  .side .tabs [role=tab] { min-width: 0; }
  .deps .row { display: flex; align-items: center; gap: 6px; }
  .deps ul { list-style: none; margin: 0; padding: 0; }
  .deps .dep-groups { display: grid; gap: 6px; }
  .deps summary { cursor: pointer; font-size: 12px; font-weight: 500; }
  .deps .deps-list { padding-left: 10px; display: grid; gap: 4px; margin-top: 4px; }
  .deps .dep { font-size: 12px; padding: 3px 4px; border-left: 3px solid transparent; }
  .deps .dep.missing { border-left-color: var(--vs-warn); background: color-mix(in srgb, var(--vs-warn) 6%, var(--vs-surface)); }
  .deps .dep-head { display: flex; flex-wrap: wrap; gap: 4px; align-items: baseline; }
  .deps .chip.missing { border-color: var(--vs-warn); color: var(--vs-warn); }
  .deps .vias { padding-left: 10px; }
  .deps .via { display: flex; flex-wrap: wrap; gap: 4px; align-items: baseline; color: var(--vs-muted); }
  .deps .paths { display: inline-flex; flex-wrap: wrap; gap: 2px 6px; }
  .deps button.link { all: unset; cursor: pointer; color: var(--vs-primary); text-decoration: underline; font-size: 11px; word-break: break-all; }
  .deps button.link:focus-visible { outline: 2px solid var(--vs-primary); }
`;
