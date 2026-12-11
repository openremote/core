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
import { css, html, type PropertyValues } from "lit";
import { customElement, state } from "lit/decorators.js";
import { Util } from "@openremote/core";
import { type Asset, AssetModelUtil } from "@openremote/model";
import { queryAssetsByAttributeRefs, WidgetSettings } from "@openremote/widget-api";
import type { AttributesSelectEvent } from "@openremote/or-dashboard-builder/panels/attributes-panel";
import type { OrVaadinNumberField } from "@openremote/or-vaadin-components/or-vaadin-number-field";
import type { OrVaadinTextField } from "@openremote/or-vaadin-components/or-vaadin-text-field";
import type { ImageWidgetConfig } from "./index";

/** Uses `settings-panel`, `attributes-panel` and the `or-vaadin-*` fields, which the dashboard builder defines. */
@customElement("or-widget-image-settings")
export class ImageSettings extends WidgetSettings<ImageWidgetConfig> {
  static get styles() {
    return [
      css`
        .marker {
          display: flex;
          justify-content: flex-end;
          align-items: center;
        }
      `,
    ];
  }

  @state()
  protected loadedAssets: Asset[] = [];

  protected willUpdate(changedProps: PropertyValues) {
    super.willUpdate(changedProps);
    if (changedProps.has("widgetConfig") && this.widgetConfig) {
      this.addMissingMarkers();
      const refs = this.widgetConfig.attributeRefs;
      if (refs.some((ref) => !this.loadedAssets.some((asset) => asset.id === ref.id))) {
        queryAssetsByAttributeRefs(refs)
          .then((assets) => {
            this.loadedAssets = assets;
          })
          .catch((e) => console.error(e));
      }
    }
  }

  protected render() {
    return html`
      <div>
        <settings-panel displayName="attributes" expanded="${true}">
          <attributes-panel
            .attributeRefs="${this.widgetConfig.attributeRefs}"
            onlyDataAttrs="${false}"
            multi="${true}"
            @attribute-select="${(ev: AttributesSelectEvent) => this.onAttributesSelect(ev)}"
          ></attributes-panel>
        </settings-panel>

        <settings-panel displayName="dashboard.markerCoordinates" expanded="${true}">
          <div style="display: flex; flex-direction: column; gap: 8px;">${this.renderMarkerFields()}</div>
        </settings-panel>

        <settings-panel displayName="dashboard.imageSettings" expanded="${true}">
          <or-vaadin-text-field
            value=${this.widgetConfig.imagePath}
            @change=${(ev: Event) => this.onImageUrlUpdate(ev)}
          >
            <or-translate slot="label" value="dashboard.imageUrl"></or-translate>
          </or-vaadin-text-field>
        </settings-panel>
      </div>
    `;
  }

  protected renderMarkerFields() {
    const config = this.widgetConfig;
    if (config.attributeRefs.length === 0) {
      return html`<span><or-translate value="noAttributeConnected"></or-translate></span>`;
    }
    return config.attributeRefs.map((ref) => {
      const index = config.markers.findIndex((m) => m.attributeRef.id === ref.id && m.attributeRef.name === ref.name);
      if (index < 0) {
        return html``;
      }
      const [x, y] = config.markers[index].coordinates;
      const asset = this.loadedAssets.find((a) => a.id === ref.id);
      const attribute = asset?.attributes?.[ref.name!];
      const label =
        asset && attribute
          ? Util.getAttributeLabel(
              attribute,
              AssetModelUtil.getAttributeAndValueDescriptors(asset.type, ref.name, attribute)[0],
              asset.type,
              false
            )
          : undefined;
      return html`
        <div class="marker">
          <div style="flex: 1; display: flex; flex-direction: column;">
            <span>${asset?.name}</span>
            ${label ? html`<span style="color: gray;">${label}</span>` : ""}
          </div>
          <div style="display: flex; gap: 8px;">
            <or-vaadin-number-field
              value=${x}
              min="0"
              max="100"
              style="max-width: 64px;"
              @change=${(ev: Event) => this.onCoordinateUpdate(index, 0, ev)}
            >
              <span slot="suffix">%</span>
            </or-vaadin-number-field>
            <or-vaadin-number-field
              value=${y}
              min="0"
              max="100"
              style="max-width: 64px;"
              @change=${(ev: Event) => this.onCoordinateUpdate(index, 1, ev)}
            >
              <span slot="suffix">%</span>
            </or-vaadin-number-field>
          </div>
        </div>
      `;
    });
  }

  // Every attribute gets a marker, placed in the middle of the image
  protected addMissingMarkers() {
    const config = this.widgetConfig;
    config.attributeRefs.forEach((ref) => {
      if (!config.markers.some((m) => m.attributeRef.id === ref.id && m.attributeRef.name === ref.name)) {
        config.markers.push({ attributeRef: ref, coordinates: [50, 50] });
      }
    });
  }

  protected onAttributesSelect(ev: AttributesSelectEvent) {
    this.widgetConfig.attributeRefs = ev.detail.attributeRefs;
    this.notifyConfigUpdate();
  }

  protected onImageUrlUpdate(ev: Event) {
    const elem = ev.currentTarget as OrVaadinTextField;
    if (elem.checkValidity()) {
      this.widgetConfig.imagePath = elem.value;
      this.notifyConfigUpdate();
    }
  }

  protected onCoordinateUpdate(index: number, axis: 0 | 1, ev: Event) {
    const elem = ev.currentTarget as OrVaadinNumberField;
    if (!elem.checkValidity()) {
      return;
    }
    this.widgetConfig.markers[index].coordinates[axis] = Number(elem.value);
    this.notifyConfigUpdate();
  }
}
