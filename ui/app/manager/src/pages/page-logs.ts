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
import { css, html } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import "@openremote/or-log-viewer";
import type { ViewerConfig } from "@openremote/or-log-viewer";
import { Page, type PageProvider, router } from "@openremote/or-app";
import type { AppStateKeyed } from "@openremote/or-app";
import type { Store } from "@reduxjs/toolkit";
import manager from "@openremote/core";
import "../components/logs/or-log-level-override";
import type { OrLogLevelOverride } from "../components/logs/or-log-level-override";

export interface PageLogsConfig {
  viewer?: ViewerConfig;
}

export function pageLogsProvider(store: Store<AppStateKeyed>, config?: PageLogsConfig): PageProvider<AppStateKeyed> {
  return {
    name: "logs",
    routes: ["logs", "logs/:action"],
    pageCreator: () => {
      const page = new PageLogs(store);
      if (config) page.config = config;
      return page;
    },
  };
}

@customElement("page-logs")
export class PageLogs extends Page<AppStateKeyed> {
  static get styles() {
    // language=CSS
    return css`
      :host {
        flex: 1;
        width: 100%;
        flex-direction: column;
      }

      or-log-level-override {
        /* Matches the 20px side padding of the log viewer controls */
        margin: 20px 20px 0;
      }

      or-log-viewer {
        flex: 1;
        min-height: 0;
      }
    `;
  }

  @property()
  public config?: PageLogsConfig;

  @state()
  protected _openOverrideDialog = false;

  @query("or-log-level-override")
  protected _overrideElem?: OrLogLevelOverride;

  protected _params?: AppStateKeyed["app"]["params"];

  get name(): string {
    return "logs";
  }

  constructor(store: Store<AppStateKeyed>) {
    super(store);
  }

  public stateChanged(state: AppStateKeyed) {
    // Only react to a new navigation, not to unrelated store updates with the same params
    if (state.app.params !== this._params) {
      this._params = state.app.params;
      this._openOverrideDialog = this._params?.action === "override";
    }
  }

  protected updated() {
    if (this._openOverrideDialog) {
      this._openOverrideDialog = false;
      this._overrideElem?.openDialog();
      // Reset the URL so the "Log levels" menu item opens the dialog again when clicked later
      router.navigate("logs", { callHandler: false, callHooks: false });
    }
  }

  protected render() {
    return html`
      ${manager.isSuperUser() ? html`<or-log-level-override></or-log-level-override>` : ""}
      <or-log-viewer .config="${this.config?.viewer}"></or-log-viewer>
    `;
  }
}
