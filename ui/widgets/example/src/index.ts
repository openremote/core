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
import { customElement } from "lit/decorators.js";
import manager from "@openremote/core";
import "@openremote/or-translate";
import { OrWidget, WidgetSettings, type WidgetConfig } from "@openremote/widget-api";

export interface ExampleWidgetConfig extends WidgetConfig {
  name: string;
}

const NS = "example";

@customElement("or-widget-example")
export class ExampleWidget extends OrWidget<ExampleWidgetConfig> {
  static get styles() {
    return [
      css`
        :host {
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
      `,
    ];
  }

  refreshContent(_force: boolean) {
    this.requestUpdate();
  }

  protected render() {
    return html`
      <strong
        ><or-translate value="${NS}:greeting" .options="${{ name: this.widgetConfig.name }}"></or-translate
      ></strong>
      <or-translate value="${NS}:realm" .options="${{ realm: manager.displayRealm }}"></or-translate>
    `;
  }
}

@customElement("or-widget-example-settings")
export class ExampleWidgetSettings extends WidgetSettings<ExampleWidgetConfig> {
  protected render() {
    return html`
      <label>
        <or-translate value="${NS}:name"></or-translate>
        <input
          .value="${this.widgetConfig.name}"
          @input="${(e: InputEvent) => {
            this.widgetConfig = { ...this.widgetConfig, name: (e.target as HTMLInputElement).value };
            this.notifyConfigUpdate();
          }}"
        />
      </label>
    `;
  }
}
