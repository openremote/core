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
import type { Asset, AssetDatapointQueryUnion, Attribute, AttributeRef } from "@openremote/model";
import type { BarChartAttributeConfig, BarChartInterval } from "@openremote/or-attribute-barchart";
import {
  type AssetWidgetConfig,
  getAssetAttributes,
  OrWidget,
  queryAssetsByAttributeRefs,
} from "@openremote/widget-api";
import "@openremote/or-attribute-barchart";
import "@openremote/or-translate";
import "@openremote/or-components/or-loading-indicator";

interface AxisRange {
  min?: number;
  max?: number;
}

/** Passed to `or-attribute-barchart`, which reads the axis ranges from `options.scales`. */
export interface BarChartOptions {
  options: { scales: { y: AxisRange; y1: AxisRange } };
}

export interface BarChartWidgetConfig extends AssetWidgetConfig {
  attributeColors: [AttributeRef, string][];
  attributeSettings: BarChartAttributeConfig;
  datapointQuery: AssetDatapointQueryUnion;
  chartOptions: BarChartOptions;
  showTimestampControls: boolean;
  defaultTimeWindowKey: string;
  defaultTimePrefixKey: string;
  defaultInterval: BarChartInterval;
  showLegend: boolean;
  stacked: boolean;
  decimals: number;
}

@customElement("or-widget-barchart")
export class BarChartWidget extends OrWidget<BarChartWidgetConfig> {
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
    queryAssetsByAttributeRefs(attributeRefs)
      .then((assets) => {
        this.loadedAssets = assets;
        this.assetAttributes = getAssetAttributes(assets, attributeRefs);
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
    if (this._error) {
      return html`
        <div style="height: 100%; display: flex; justify-content: center; align-items: center; text-align: center;">
          <span><or-translate .value="${this._error}"></or-translate></span>
        </div>
      `;
    }
    const config = this.widgetConfig;
    return html`
      <or-attribute-barchart
        .assets="${this.loadedAssets}"
        .assetAttributes="${this.assetAttributes}"
        .attributeColors="${config.attributeColors}"
        .attributeConfig="${config.attributeSettings}"
        ?showLegend=${config.showLegend}
        ?stacked=${config.stacked}
        .timestampControls="${!config.showTimestampControls}"
        .interval="${config.defaultInterval}"
        .timePrefixKey="${config.defaultTimePrefixKey}"
        .timeWindowKey="${config.defaultTimeWindowKey}"
        .datapointQuery="${this.datapointQuery}"
        .chartOptions="${config.chartOptions}"
        .decimals="${config.decimals}"
        style="height: 100%"
      ></or-attribute-barchart>
    `;
  }
}
