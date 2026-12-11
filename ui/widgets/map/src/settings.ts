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
import { when } from "lit/directives/when.js";
import manager from "@openremote/core";
import { LngLat, type LngLatLike, type MapMarkerColours } from "@openremote/or-map";
import { showSnackbar } from "@openremote/or-mwc-components/or-mwc-snackbar";
import { WidgetSettings } from "@openremote/widget-api";
import type {
  AssetAllOfTypeSwitchEvent,
  AssetIdsSelectEvent,
  AssetTypeSelectEvent,
  AssetTypesFilterConfig,
  AttributeNamesSelectEvent,
} from "@openremote/or-dashboard-builder/panels/assettypes-panel";
import type {
  BoolColorsChangeEvent,
  TextColorsChangeEvent,
  ThresholdChangeEvent,
} from "@openremote/or-dashboard-builder/panels/thresholds-panel";
import type { OrVaadinNumberField } from "@openremote/or-vaadin-components/or-vaadin-number-field";
import type { OrVaadinTextField } from "@openremote/or-vaadin-components/or-vaadin-text-field";
import type { OrVaadinToggle } from "@openremote/or-vaadin-components/or-vaadin-toggle";
import type { MapWidgetConfig } from "./index";

const FILTER_CONFIG: AssetTypesFilterConfig = {
  assets: {
    enabled: true,
    multi: true,
    allOfTypeOption: true,
  },
  attributes: {
    enabled: true,
    valueTypes: [
      "boolean",
      "number",
      "integer",
      "positiveInteger",
      "positiveNumber",
      "negativeInteger",
      "negativeNumber",
      "text",
    ],
  },
};

/** Uses `settings-panel`, `assettypes-panel`, `thresholds-panel` and the `or-vaadin-*` fields, which the dashboard builder defines. */
@customElement("or-widget-map-settings")
export class MapSettings extends WidgetSettings<MapWidgetConfig> {
  static get styles() {
    return [
      css`
        .switchMwcInputContainer {
          display: flex;
          align-items: center;
          justify-content: space-between;
        }
      `,
    ];
  }

  protected render() {
    const center = this.widgetConfig.center ? Object.values(this.widgetConfig.center) : undefined;
    return html`
      <div>
        <settings-panel displayName="configuration.mapSettings" expanded="${true}">
          <div style="display: flex; flex-direction: column; gap: 8px;">
            <or-vaadin-number-field
              value=${this.widgetConfig.zoom}
              min="0"
              @change=${(ev: Event) => this.onZoomUpdate(ev)}
            >
              <or-translate slot="label" value="dashboard.zoom"></or-translate>
            </or-vaadin-number-field>
            <or-vaadin-text-field
              value=${center ? center[0] + ", " + center[1] : undefined}
              @change=${(ev: Event) => this.onCenterUpdate(ev)}
            >
              <or-translate slot="label" value="dashboard.center"></or-translate>
            </or-vaadin-text-field>
            <div class="switchMwcInputContainer">
              <span><or-translate value="dashboard.showGeoJson"></or-translate></span>
              <or-vaadin-toggle
                ?checked="${this.widgetConfig.showGeoJson}"
                @change="${(ev: Event) => this.onGeoJsonToggle(ev)}"
              ></or-vaadin-toggle>
            </div>
          </div>
        </settings-panel>

        <settings-panel displayName="attributes" expanded="${true}">
          <assettypes-panel
            .assetType="${this.widgetConfig.assetType}"
            .attributeNames="${[this.widgetConfig.attributeName]}"
            .config="${FILTER_CONFIG}"
            .allOfType="${this.widgetConfig.allOfType}"
            .assetIds="${this.widgetConfig.assetIds}"
            @assettype-select="${(ev: AssetTypeSelectEvent) => this.onAssetTypeSelect(ev)}"
            @alloftype-switch="${(ev: AssetAllOfTypeSwitchEvent) => this.onAssetAllOfTypeSwitch(ev)}"
            @assetids-select="${(ev: AssetIdsSelectEvent) => this.onAssetIdsSelect(ev)}"
            @attributenames-select="${(ev: AttributeNamesSelectEvent) => this.onAttributeNameSelect(ev)}"
          ></assettypes-panel>

          <div style="display: flex; flex-direction: column; gap: 8px; margin-top: 12px;">
            <div class="switchMwcInputContainer">
              <span><or-translate value="dashboard.showLabels"></or-translate></span>
              <or-vaadin-toggle
                ?checked="${this.widgetConfig.showLabels}"
                ?disabled="${!this.widgetConfig.assetType}"
                @change="${(ev: Event) => this.onShowLabelsToggle(ev)}"
              ></or-vaadin-toggle>
            </div>
            <div class="switchMwcInputContainer">
              <span><or-translate value="dashboard.showUnits"></or-translate></span>
              <or-vaadin-toggle
                ?checked="${this.widgetConfig.showUnits}"
                ?disabled="${!this.widgetConfig.showLabels || !this.widgetConfig.assetType}"
                @change="${(ev: Event) => this.onShowUnitsToggle(ev)}"
              ></or-vaadin-toggle>
            </div>
          </div>
        </settings-panel>

        ${when(
          this.widgetConfig.attributeName,
          () => html`
            <settings-panel displayName="thresholds" expanded="${true}">
              <thresholds-panel
                .thresholds="${this.widgetConfig.thresholds}"
                .boolColors="${this.widgetConfig.boolColors}"
                .textColors="${this.widgetConfig.textColors}"
                .valueType="${this.widgetConfig.valueType}"
                .min="${this.widgetConfig.min}"
                .max="${this.widgetConfig.max}"
                style="padding-bottom: 12px;"
                @threshold-change="${(ev: ThresholdChangeEvent) => this.onThresholdsChange(ev)}"
                @bool-colors-change="${(ev: BoolColorsChangeEvent) => this.onBoolColorsChange(ev)}"
                @text-colors-change="${(ev: TextColorsChangeEvent) => this.onTextColorsChange(ev)}"
              >
              </thresholds-panel>
            </settings-panel>
          `
        )}
      </div>
    `;
  }

  protected onZoomUpdate(ev: Event) {
    const elem = ev.currentTarget as OrVaadinNumberField;
    if (elem.checkValidity()) {
      this.widgetConfig.zoom = Number(elem.value);
      this.notifyConfigUpdate();
    }
  }

  protected onCenterUpdate(ev: Event) {
    const elem = ev.currentTarget as OrVaadinTextField;
    if (!elem.checkValidity()) {
      return;
    }
    if (elem.value) {
      const lngLat = elem.value.split(/[, ]/).filter((v) => !!v);
      if (lngLat.length === 2) {
        this.widgetConfig.center = new LngLat(Number.parseFloat(lngLat[0]), Number.parseFloat(lngLat[1])) as LngLatLike;
        this.notifyConfigUpdate();
      }
    } else {
      this.widgetConfig.center = undefined;
      this.notifyConfigUpdate();
    }
  }

  protected onGeoJsonToggle(ev: Event) {
    this.widgetConfig.showGeoJson = (ev.currentTarget as OrVaadinToggle).checked;
    this.notifyConfigUpdate();
  }

  protected onAssetTypeSelect(ev: AssetTypeSelectEvent) {
    if (this.widgetConfig.assetType !== ev.detail) {
      this.widgetConfig.attributeName = undefined;
      this.widgetConfig.assetIds = [];
      this.widgetConfig.showLabels = false;
      this.widgetConfig.showUnits = false;
      this.widgetConfig.boolColors = { type: "boolean", false: "#ef5350", true: "#4caf50" };
      this.widgetConfig.textColors = [
        ["example1", "#4caf50"],
        ["example2", "#ff9800"],
      ];
      this.widgetConfig.thresholds = [
        [0, "#4caf50"],
        [75, "#ff9800"],
        [90, "#ef5350"],
      ];
      this.widgetConfig.assetType = ev.detail;
      this.notifyConfigUpdate();
    }
  }

  protected onAssetAllOfTypeSwitch(ev: AssetAllOfTypeSwitchEvent) {
    this.widgetConfig.allOfType = ev.detail as boolean;
    this.notifyConfigUpdate();
  }

  protected onAssetIdsSelect(ev: AssetIdsSelectEvent) {
    this.widgetConfig.assetIds = ev.detail as string[];
    this.notifyConfigUpdate();
  }

  protected async onAttributeNameSelect(ev: AttributeNamesSelectEvent) {
    const attributeName = (ev.detail as string[])[0];
    if (this.widgetConfig.attributeName === attributeName) {
      return;
    }
    this.widgetConfig.attributeName = attributeName;
    const ids = this.widgetConfig.allOfType ? undefined : this.widgetConfig.assetIds;
    try {
      const response = await manager.rest.api.AssetResource.queryAssets({
        realm: { name: manager.displayRealm },
        select: { attributes: [attributeName, "location"] },
        types: [this.widgetConfig.assetType!],
        ids,
        limit: ids?.length ?? 1,
      });
      this.widgetConfig.assetIds = ids?.length ? response.data.map((asset) => asset.id!) : [];
      this.widgetConfig.valueType = response.data.length ? response.data[0].attributes![attributeName].type : "text";
      if (!response.data[0].attributes![attributeName].type) {
        throw new TypeError("Data does not contain property 'attributes' or 'type'.");
      }
    } catch (e) {
      console.error(e);
      showSnackbar(undefined, e instanceof TypeError ? "noAttributesToShow" : "errorOccurred");
    }
    this.notifyConfigUpdate();
  }

  protected onShowLabelsToggle(ev: Event) {
    this.widgetConfig.showLabels = (ev.currentTarget as OrVaadinToggle).checked;
    this.notifyConfigUpdate();
  }

  protected onShowUnitsToggle(ev: Event) {
    this.widgetConfig.showUnits = (ev.currentTarget as OrVaadinToggle).checked;
    this.notifyConfigUpdate();
  }

  protected onThresholdsChange(ev: ThresholdChangeEvent) {
    this.widgetConfig.thresholds = ev.detail;
    this.notifyConfigUpdate();
  }

  protected onBoolColorsChange(ev: BoolColorsChangeEvent) {
    this.widgetConfig.boolColors = ev.detail as MapMarkerColours;
    this.notifyConfigUpdate();
  }

  protected onTextColorsChange(ev: TextColorsChangeEvent) {
    this.widgetConfig.textColors = ev.detail;
    this.notifyConfigUpdate();
  }
}
