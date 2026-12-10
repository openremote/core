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
import { css, html, unsafeCSS } from "lit";
import { customElement } from "lit/decorators.js";
import manager, { DefaultColor3 } from "@openremote/core";
import { Page, type AppStateKeyed, type PageProvider } from "@openremote/or-app";
import type { Store } from "@reduxjs/toolkit";
import "@openremote/or-icon";
import "@openremote/or-translate";
import "../components/logs/or-log-level-override";

export function pageLogLevelsProvider(store: Store<AppStateKeyed>): PageProvider<AppStateKeyed> {
  return {
    name: "logLevels",
    routes: ["log-levels"],
    pageCreator: () => new PageLogLevels(store),
  };
}

/** Super user page to override log levels at runtime. */
@customElement("page-log-levels")
export class PageLogLevels extends Page<AppStateKeyed> {
  static get styles() {
    // language=CSS
    return css`
      :host {
        flex: 1;
        width: 100%;
        overflow: auto;
      }

      #wrapper {
        width: calc(100% - 40px);
        max-width: 1360px;
        margin: 0 auto;
        padding-bottom: 20px;
      }

      #title {
        display: flex;
        align-items: center;
        margin: 20px 0;
        font-size: 18px;
        font-weight: bold;
        color: var(--or-app-color3, ${unsafeCSS(DefaultColor3)});
      }

      #title or-icon {
        margin: 0 10px 0 14px;
      }
    `;
  }

  get name(): string {
    return "logLevels";
  }

  public stateChanged() {}

  protected render() {
    if (!manager.isSuperUser()) {
      return html``;
    }
    return html`
      <div id="wrapper">
        <div id="title">
          <or-icon icon="tune-vertical"></or-icon>
          <or-translate value="logLevelOverride.menuItem"></or-translate>
        </div>
        <or-log-level-override></or-log-level-override>
      </div>
    `;
  }
}
