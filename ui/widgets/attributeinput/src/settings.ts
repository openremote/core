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
import { WidgetSettings } from "@openremote/widget-api";
import type { AttributesSelectEvent } from "@openremote/or-dashboard-builder/panels/attributes-panel";
import type { OrVaadinToggle } from "@openremote/or-vaadin-components/or-vaadin-toggle";
import type { AttributeInputWidgetConfig } from "./index";

/** Uses `settings-panel`, `attributes-panel` and the `or-vaadin-*` fields, which the dashboard builder defines. */
@customElement("or-widget-attributeinput-settings")
export class AttributeInputSettings extends WidgetSettings<AttributeInputWidgetConfig> {
  static get styles() {
    return [
      css`
        .switch-container {
          display: flex;
          align-items: center;
          justify-content: space-between;
        }
      `,
    ];
  }

  protected render() {
    return html`
      <div>
        <settings-panel displayName="attributes" expanded="${true}">
          <attributes-panel
            .attributeRefs="${this.widgetConfig.attributeRefs}"
            style="padding-bottom: 12px;"
            @attribute-select="${(ev: AttributesSelectEvent) => this.onAttributesSelect(ev)}"
          ></attributes-panel>
        </settings-panel>

        <settings-panel displayName="settings" expanded="${true}">
          <div style="display: flex; flex-direction: column; gap: 16px;">
            <div class="switch-container">
              <span><or-translate value="dashboard.userCanEdit"></or-translate></span>
              <or-vaadin-toggle
                ?checked="${!this.widgetConfig.readonly}"
                @change="${(ev: Event) => this.onReadonlyToggle(ev)}"
              ></or-vaadin-toggle>
            </div>
            <div class="switch-container">
              <span><or-translate value="dashboard.showHelperText"></or-translate></span>
              <or-vaadin-toggle
                ?checked="${this.widgetConfig.showHelperText}"
                @change="${(ev: Event) => this.onHelperTextToggle(ev)}"
              ></or-vaadin-toggle>
            </div>
          </div>
        </settings-panel>
      </div>
    `;
  }

  // A single attribute also names the widget after its asset
  protected onAttributesSelect(ev: AttributesSelectEvent) {
    this.widgetConfig.attributeRefs = ev.detail.attributeRefs;
    if (ev.detail.attributeRefs.length === 1) {
      const asset = ev.detail.assets.find((asset) => asset.id === ev.detail.attributeRefs[0].id);
      if (asset) {
        this.setDisplayName?.(asset.name);
      }
    }
    this.notifyConfigUpdate();
  }

  protected onReadonlyToggle(ev: Event) {
    this.widgetConfig.readonly = !(ev.currentTarget as OrVaadinToggle).checked;
    this.notifyConfigUpdate();
  }

  protected onHelperTextToggle(ev: Event) {
    this.widgetConfig.showHelperText = (ev.currentTarget as OrVaadinToggle).checked;
    this.notifyConfigUpdate();
  }
}
