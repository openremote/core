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
import type {
  AssetAllOfTypeSwitchEvent,
  AssetIdsSelectEvent,
  AssetTypeSelectEvent,
  AssetTypesFilterConfig,
  AttributeNamesSelectEvent,
} from "@openremote/or-dashboard-builder/panels/assettypes-panel";
import type { OrVaadinSelect } from "@openremote/or-vaadin-components/or-vaadin-select";
import type { TableWidgetConfig } from "./index";

const PANEL_CONFIG: AssetTypesFilterConfig = {
  assets: { enabled: true, multi: true, allOfTypeOption: true },
  attributes: { enabled: true, multi: true },
};

/** Uses `settings-panel`, `assettypes-panel` and the `or-vaadin-*` fields, which the dashboard builder defines. */
@customElement("or-widget-table-settings")
export class TableSettings extends WidgetSettings<TableWidgetConfig> {
  static get styles() {
    return [
      css`
        .row {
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
          <div style="padding-bottom: 12px;">
            <assettypes-panel
              .assetType="${this.widgetConfig.assetType}"
              .config="${PANEL_CONFIG}"
              .assetIds="${this.widgetConfig.assetIds}"
              .attributeNames="${this.widgetConfig.attributeNames}"
              .allOfType="${this.widgetConfig.allOfType}"
              @assettype-select="${(ev: AssetTypeSelectEvent) => this.onAssetTypeSelect(ev)}"
              @alloftype-switch="${(ev: AssetAllOfTypeSwitchEvent) => this.onAssetAllOfTypeSwitch(ev)}"
              @assetids-select="${(ev: AssetIdsSelectEvent) => this.onAssetIdsSelect(ev)}"
              @attributenames-select="${(ev: AttributeNamesSelectEvent) => this.onAttributesSelect(ev)}"
            ></assettypes-panel>
          </div>
        </settings-panel>

        <settings-panel displayName="dashboard.tableSettings" expanded="${true}">
          <div style="padding-bottom: 12px;">
            <div class="row">
              <span style="min-width: 180px"><or-translate value="dashboard.numberOfRows"></or-translate></span>
              <or-vaadin-select
                .items=${["10", "25", "100"].map((i) => ({ value: i, label: i }))}
                value=${this.widgetConfig.tableSize}
                @change=${(ev: Event) => this.onTableSizeSelect(ev)}
              ></or-vaadin-select>
            </div>
          </div>
        </settings-panel>
      </div>
    `;
  }

  protected onAssetTypeSelect(ev: AssetTypeSelectEvent) {
    this.widgetConfig.assetType = ev.detail;
    this.widgetConfig.assetIds = [];
    this.widgetConfig.attributeNames = [];
    this.notifyConfigUpdate();
  }

  protected onAssetAllOfTypeSwitch(ev: AssetAllOfTypeSwitchEvent) {
    this.widgetConfig.allOfType = ev.detail as boolean;
    this.notifyConfigUpdate();
  }

  protected onAssetIdsSelect(ev: AssetIdsSelectEvent) {
    this.widgetConfig.assetIds = ev.detail as string[];
    this.notifyConfigUpdate();
  }

  protected onAttributesSelect(ev: AttributeNamesSelectEvent) {
    this.widgetConfig.attributeNames = ev.detail as string[];
    this.notifyConfigUpdate();
  }

  // A page size other than 10 is the only option offered
  protected onTableSizeSelect(ev: Event) {
    const value = Number((ev.currentTarget as OrVaadinSelect).value || 10);
    this.widgetConfig.tableSize = value;
    this.widgetConfig.tableOptions = value === 10 ? [10, 25, 100] : [value];
    this.notifyConfigUpdate();
  }
}
