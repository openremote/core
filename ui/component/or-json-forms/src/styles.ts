/*
 * Copyright 2026, OpenRemote Inc.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { DefaultColor3, DefaultColor4, DefaultColor5 } from "@openremote/core";
import { css, html, unsafeCSS, type TemplateResult } from "lit";

// language=CSS
export const baseStyle = css`
  :host {
    flex: 1;
  }

  .item-container {
    display: flex;
  }

  .delete-container,
  .drag-container {
    width: 30px;
    display: flex;
    vertical-align: middle;
  }

  .item-container:hover .button-clear,
  .item-wrapper:hover .button-clear {
    visibility: visible;
  }

  .no-match-container {
    align-items: center;
  }

  .no-match-container > *:not(:last-child) {
    margin-right: 10px;
  }

  .button-clear {
    background: none;
    color: ${unsafeCSS(DefaultColor5)};
    --or-icon-fill: ${unsafeCSS(DefaultColor5)};
    visibility: hidden;
    display: inline-block;
    border: none;
    padding: 0 0 0 5px;
    cursor: pointer;
  }
  .button-clear:hover {
    --or-icon-fill: ${unsafeCSS(DefaultColor4)};
  }
  .button-clear:focus {
    outline: 0;
  }
  .button-clear.hidden {
    visibility: hidden;
  }

  .any-of-picker {
    width: 100%;
  }

  #errors {
    color: red;
    margin-right: 10px;
    flex: 1;
    display: flex;
    align-items: center;
  }

  #errors > or-icon {
    margin-right: 5px;
  }
`;

// language=CSS
export const panelStyle = css`
  #header-description {
    flex: 1;
    display: flex;
    flex-direction: row;
  }

  #type-label {
    border: 1px solid var(--or-app-color4, green);
    border-radius: 3px;
    padding: 3px;
    margin-left: 10px;
  }

  #header-buttons {
    flex: 0;
  }

  #content-wrapper {
    flex: 1;
    padding: 0 4px 14px 24px;
  }

  #content {
    display: flex;
    flex-direction: column;
  }

  #content > * {
    flex: 1;
  }

  .item-container + .item-container {
    padding-top: 10px;
  }

  #footer {
    margin-top: 10px;
  }
`;

// language=HTML
export const addItemOrParameterDialogStyle: TemplateResult = html`
  <style>
    .mdc-dialog__surface {
      width: 800px;
      overflow-x: visible !important;
      overflow-y: visible !important;
    }
    #dialog-content {
      border-color: var(--or-app-color5, ${unsafeCSS(DefaultColor5)});
      border-top-width: 1px;
      border-top-style: solid;
      border-bottom-width: 1px;
      border-bottom-style: solid;
      padding: 0;
    }
    form {
      display: flex;
      height: 100%;
    }
    #type-list {
      overflow: auto;
      min-width: 150px;
      max-width: 300px;
      flex: 0 0 40%;
      border-right: 1px solid var(--or-app-color5, #ccc);
    }
    #parameter-list {
      display: block;
    }
    #parameter-title {
      text-transform: capitalize;
      color: var(--or-app-color3, ${unsafeCSS(DefaultColor3)});
      font-size: 18px;
      font-weight: bold;
    }
    #parameter-desc {
      padding: 15px;
      flex: 1;
      display: flex;
      flex-direction: column;
      justify-content: flex-start;
      overflow: auto;
    }
  </style>
`;
