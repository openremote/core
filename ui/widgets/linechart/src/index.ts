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
import { customElement, state } from "lit/decorators.js";
import { when } from "lit/directives/when.js";
import manager from "@openremote/core";
import type { Asset, AssetDatapointQueryUnion, Attribute, AttributeRef } from "@openremote/model";
import type { ChartAttributeConfig } from "@openremote/or-chart";
import { isAxiosError } from "@openremote/rest";
import { OrWidget, type AssetWidgetConfig } from "@openremote/widget-api";
import "@openremote/or-chart";
import "@openremote/or-translate";
import "@openremote/or-components/or-loading-indicator";
import { getTimePrefixOptions, getTimeWindowOptions, parseTimePresetKey } from "./options";

interface AxisRange {
  min?: number;
  max?: number;
}

/** Passed to `or-chart`, which reads the axis ranges from `options.scales`. */
export interface LineChartOptions {
  options: { scales: { y: AxisRange; y1: AxisRange } };
}

export interface LineChartWidgetConfig extends AssetWidgetConfig {
  attributeColors: [AttributeRef, string][];
  datapointQuery: AssetDatapointQueryUnion;
  attributeConfig?: ChartAttributeConfig;
  chartOptions: LineChartOptions;
  showTimestampControls: boolean;
  defaultTimePresetKey: string;
  showLegend: boolean;
  showZoomBar: boolean;
  stacked: boolean;
}

async function fetchAssets(attributeRefs: AttributeRef[]): Promise<Asset[]> {
  try {
    const response = await manager.rest.api.AssetResource.queryAssets({
      ids: attributeRefs.map((ref) => ref.id!),
      select: { attributes: attributeRefs.map((ref) => ref.name!) },
      realm: { name: manager.displayRealm },
    });
    return response.data;
  } catch (e) {
    console.error(e);
    if (isAxiosError(e) && e.message === "Network Error") {
      throw new Error("youAreOffline");
    }
    if (isAxiosError(e) && e.code === "ECONNABORTED") {
      throw new Error("noAttributeDataTimeout");
    }
    return [];
  }
}

@customElement("or-widget-linechart")
export class LineChartWidget extends OrWidget<LineChartWidgetConfig> {
  @state()
  protected datapointQuery!: AssetDatapointQueryUnion;

  @state()
  protected _loading = false;

  @state()
  protected _error?: string;

  @state()
  protected loadedAssets: Asset[] = [];

  /** Index into {@link loadedAssets} and the attribute, per attribute ref; -1 for an attribute that is gone. */
  @state()
  protected assetAttributes: [number, Attribute<unknown>][] = [];

  /** Without `force`, only the time range is reset; with it, the chart is rebuilt from the config. */
  public refreshContent(force: boolean) {
    if (force) {
      this.widgetConfig = structuredClone(this.widgetConfig);
    } else {
      this.datapointQuery = { ...this.widgetConfig.datapointQuery, fromTimestamp: undefined, toTimestamp: undefined };
    }
  }

  protected willUpdate(changedProps: PropertyValues) {
    if (changedProps.has("widgetConfig") && this.widgetConfig) {
      this.datapointQuery = this.widgetConfig.datapointQuery;
      const attributeRefs = this.widgetConfig.attributeRefs;
      if (attributeRefs.length === 0) {
        this._error = "noAttributesConnected";
      } else if (attributeRefs.some((ref) => !this.loadedAssets.some((asset) => asset.id === ref.id))) {
        this.loadAssets(attributeRefs);
      }
    }
    super.willUpdate(changedProps);
  }

  protected loadAssets(attributeRefs: AttributeRef[]) {
    this._loading = true;
    this._error = undefined;
    fetchAssets(attributeRefs)
      .then((assets) => {
        this.loadedAssets = assets;
        this.assetAttributes = attributeRefs.map((ref) => {
          const assetIndex = assets.findIndex((asset) => asset.id === ref.id);
          const attribute = assets[assetIndex]?.attributes?.[ref.name!];
          return attribute ? [assetIndex, attribute] : [-1, { name: ref.name } as Attribute<unknown>];
        });
      })
      .catch((e) => {
        this._error = e.message;
      })
      .finally(() => {
        this._loading = false;
      });
  }

  protected render() {
    if (this._loading) {
      return html`<or-loading-indicator></or-loading-indicator>`;
    }
    const config = this.widgetConfig;
    const [timePrefix, timeWindow] = parseTimePresetKey(config.defaultTimePresetKey);
    return html`
      ${when(
        this._error,
        () => html`
          <div style="height: 100%; display: flex; justify-content: center; align-items: center; text-align: center;">
            <span><or-translate .value="${this._error}"></or-translate></span>
          </div>
        `,
        () => html`
          <or-chart
            .assets="${this.loadedAssets}"
            .assetAttributes="${this.assetAttributes}"
            .attributeColors="${config.attributeColors}"
            ?stacked="${config.stacked}"
            .attributeConfig="${config.attributeConfig ?? {}}"
            .showLegend="${config.showLegend ?? true}"
            .showZoomBar="${config.showZoomBar ?? true}"
            .attributeControls="${false}"
            .timestampControls="${!config.showTimestampControls}"
            .timePrefixOptions="${getTimePrefixOptions()}"
            .timeWindowOptions="${getTimeWindowOptions()}"
            .timePrefixKey="${timePrefix}"
            .timeWindowKey="${timeWindow}"
            .datapointQuery="${this.datapointQuery}"
            .chartOptions="${config.chartOptions}"
            style="height: 100%"
          ></or-chart>
        `
      )}
    `;
  }
}
