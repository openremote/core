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
import { html, type PropertyValues } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { map } from "lit/directives/map.js";
import manager from "@openremote/core";
import type { Asset } from "@openremote/model";
import {
  type AssetWithLocation,
  type LngLatLike,
  type MapMarkerAssetConfig,
  type MapMarkerColours,
  type MapMarkerConfig,
  type OrMap,
  OrMapLoadedEvent,
  OrMapMarkersChangedEvent,
  Util as MapUtil,
} from "@openremote/or-map";
import { showSnackbar } from "@openremote/or-mwc-components/or-mwc-snackbar";
import { OrWidget, type AssetWidgetConfig } from "@openremote/widget-api";

export interface MapWidgetConfig extends AssetWidgetConfig {
  zoom?: number;
  center?: LngLatLike;
  lat?: number;
  lng?: number;
  showLabels: boolean;
  showUnits: boolean;
  showGeoJson: boolean;
  boolColors: MapMarkerColours;
  textColors: [string, string][];
  thresholds: [number, string][];
  min?: number;
  max?: number;
  assetType?: string;
  allOfType?: boolean;
  valueType?: string;
  attributeName?: string;
  assetIds: string[];
  attributes: string[];
}

async function fetchAssets(assetType: string, attributeName: string, assetIds?: string[]): Promise<Asset[]> {
  try {
    const response = await manager.rest.api.AssetResource.queryAssets({
      realm: { name: manager.displayRealm },
      select: { attributes: [attributeName, "location"] },
      types: [assetType],
      ids: assetIds?.length ? assetIds : undefined,
    });
    return response.data;
  } catch (e) {
    console.error(e);
    showSnackbar(undefined, "errorOccurred");
    return [];
  }
}

@customElement("or-widget-map")
export class MapWidget extends OrWidget<MapWidgetConfig> {
  @state()
  protected loadedAssets: Asset[] = [];

  @state()
  protected _assetsOnScreen: AssetWithLocation[] = [];

  @query("or-map")
  protected _map?: OrMap;

  protected markers: MapMarkerAssetConfig = {};

  connectedCallback() {
    super.connectedCallback();
    this.addEventListener(OrMapLoadedEvent.NAME, this._onMapLoaded);
    this.addEventListener(OrMapMarkersChangedEvent.NAME, this._onMapMarkersChanged);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.removeEventListener(OrMapLoadedEvent.NAME, this._onMapLoaded);
    this.removeEventListener(OrMapMarkersChangedEvent.NAME, this._onMapMarkersChanged);
  }

  refreshContent(): void {
    this._loadAssets();
  }

  protected willUpdate(changedProps: PropertyValues) {
    if (changedProps.has("loadedAssets")) {
      this.markers = this._getMarkers();
    }
    super.willUpdate(changedProps);
  }

  protected updated(changedProps: PropertyValues) {
    if (changedProps.has("widgetConfig") && this.widgetConfig) {
      this._loadAssets();
    }
  }

  protected _loadAssets() {
    const { assetType, attributeName, allOfType, assetIds } = this.widgetConfig;
    if (!assetType || !attributeName) {
      return;
    }
    fetchAssets(assetType, attributeName, allOfType ? undefined : assetIds).then((assets) => {
      this.loadedAssets = assets;
    });
  }

  protected render() {
    return html`
      <div style="height: 100%; display: flex; flex-direction: column; overflow: hidden;">
        <or-map
          class="or-map"
          .zoom="${this.widgetConfig.zoom}"
          .center="${this.widgetConfig.center}"
          .showGeoJson="${this.widgetConfig.showGeoJson}"
          style="flex: 1;"
        >
          ${map(
            this._assetsOnScreen,
            (asset) => html`<or-map-marker-asset .asset="${asset}" .config="${this.markers}"></or-map-marker-asset>`
          )}
        </or-map>
      </div>
    `;
  }

  protected _onMapLoaded = () => {
    const assetType = this.widgetConfig.allOfType ? undefined : this.widgetConfig.assetType;
    const assets = this.loadedAssets
      .filter((asset) => !assetType || asset.type === assetType)
      .filter(MapUtil.isAssetWithLocation);
    this._map?.addAssets(assets);
  };

  protected _onMapMarkersChanged = (e: OrMapMarkersChangedEvent) => {
    this._assetsOnScreen = e.detail;
  };

  protected _getMarkers(): MapMarkerAssetConfig {
    const { attributeName, showUnits, showLabels, valueType, boolColors, textColors, thresholds } = this.widgetConfig;
    const marker: MapMarkerConfig = { attributeName: attributeName!, showUnits, showLabel: showLabels };
    switch (valueType) {
      case "boolean": {
        const colors = boolColors as Record<string, string>;
        marker.colours = { type: "boolean", true: colors.true.replace("#", ""), false: colors.false.replace("#", "") };
        break;
      }
      case "text": {
        marker.colours = {
          type: "string",
          ...Object.fromEntries(textColors.map(([key, color]) => [key, color.replace("#", "")])),
        } as MapMarkerColours;
        break;
      }
      default: {
        marker.colours = {
          type: "range",
          ranges: [...thresholds]
            .sort((a, b) => b[0] - a[0])
            .map(([min, colour]) => ({ min, colour: colour.replace("#", "") })),
        };
      }
    }
    const types = new Set(this.loadedAssets.map((asset) => asset.type).filter((type) => !!type));
    return Object.fromEntries([...types].map((type) => [type, marker])) as MapMarkerAssetConfig;
  }
}
