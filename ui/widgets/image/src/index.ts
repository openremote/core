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
import { css, html, type PropertyValues, unsafeCSS } from "lit";
import { customElement, state } from "lit/decorators.js";
import { styleMap } from "lit/directives/style-map.js";
import { DefaultColor2, DefaultColor3, Util } from "@openremote/core";
import { type Asset, AssetModelUtil, type AttributeRef, WellknownValueTypes } from "@openremote/model";
import { type AssetWidgetConfig, OrWidget, queryAssetsByAttributeRefs } from "@openremote/widget-api";
import "@openremote/or-translate";

export interface ImageAssetMarker {
  attributeRef: AttributeRef;
  coordinates: [number, number];
}

export interface ImageWidgetConfig extends AssetWidgetConfig {
  markers: ImageAssetMarker[];
  showTimestampControls: boolean;
  imagePath: string;
}

/** Whether an image path from a config may be loaded: a relative path, an http or https URL, or a data URL. */
export function isAllowedImagePath(path: string): boolean {
  try {
    return ["http:", "https:", "data:"].includes(new URL(path, document.baseURI).protocol);
  } catch {
    return false;
  }
}

@customElement("or-widget-image")
export class ImageWidget extends OrWidget<ImageWidgetConfig> {
  static get styles() {
    return [
      css`
        :host {
          display: block;
          height: 100%;
        }
        #img-wrapper {
          height: 100%;
          width: 100%;
          display: flex;
          flex-direction: column;
          justify-content: center;
          align-items: center;
          overflow: hidden;
          z-index: 1;
        }
        #img-container {
          position: relative;
          max-height: 100%;
        }
        #img-content {
          height: 100%;
          max-height: 100%;
          max-width: 100%;
        }
        .overlay {
          position: absolute;
          z-index: 3;
          color: var(--or-app-color2, ${unsafeCSS(DefaultColor2)});
          background-color: var(--or-app-color3, ${unsafeCSS(DefaultColor3)});
          border-radius: 15px;
          padding: 3px 8px 5px 8px;
          object-fit: contain;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
      `,
    ];
  }

  @state()
  protected loadedAssets: Asset[] = [];

  public refreshContent() {
    this.loadAssets();
  }

  protected willUpdate(changedProps: PropertyValues) {
    if (changedProps.has("widgetConfig") && this.widgetConfig) {
      const missing = this.widgetConfig.attributeRefs.some(
        (ref) => !this.loadedAssets.some((asset) => asset.id === ref.id)
      );
      if (missing) {
        this.loadAssets();
      }
    }
    super.willUpdate(changedProps);
  }

  protected loadAssets() {
    queryAssetsByAttributeRefs(this.widgetConfig.attributeRefs)
      .then((assets) => {
        this.loadedAssets = assets;
      })
      .catch((e) => console.error(e));
  }

  protected renderMarkers() {
    const { attributeRefs, markers } = this.widgetConfig;
    return attributeRefs.map((ref) => {
      const marker = markers.find((m) => m.attributeRef.id === ref.id && m.attributeRef.name === ref.name);
      if (!marker) {
        return html``;
      }
      const styles: Record<string, string> = {
        left: `${marker.coordinates[0]}%`,
        top: `${marker.coordinates[1]}%`,
      };
      const asset = this.loadedAssets.find((a) => a.id === ref.id);
      const attribute = asset?.attributes?.[ref.name!];
      let value: string | undefined;
      if (asset && attribute) {
        const descriptors = AssetModelUtil.getAttributeAndValueDescriptors(asset.type, ref.name, attribute);
        value = Util.getAttributeValueAsString(attribute, descriptors[0], asset.type, true, "-");
        // A color attribute is shown as a swatch
        if (attribute.type === WellknownValueTypes.COLOURRGB && value !== "-") {
          styles.backgroundColor = value;
          styles.minHeight = "21px";
          styles.minWidth = "13px";
          value = undefined;
        }
      }
      return html`<span class="overlay" style="${styleMap(styles)}">${value}</span>`;
    });
  }

  protected render() {
    const imagePath = this.widgetConfig.imagePath;
    if (!imagePath || !isAllowedImagePath(imagePath)) {
      return html`
        <div id="img-wrapper">
          <span><or-translate value="dashboard.noImageSelected"></or-translate></span>
        </div>
      `;
    }
    return html`
      <div id="img-wrapper">
        <div id="img-container">
          <img id="img-content" src="${imagePath}" alt="" />
          <div>${this.renderMarkers()}</div>
        </div>
      </div>
    `;
  }
}
