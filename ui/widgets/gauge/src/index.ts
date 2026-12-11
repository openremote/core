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
import type { Asset, Attribute, AttributeRef } from "@openremote/model";
import {
  type AssetWidgetConfig,
  getAssetAttributes,
  OrWidget,
  queryAssetsByAttributeRefs,
} from "@openremote/widget-api";
import "@openremote/or-gauge";
import "@openremote/or-translate";
import "@openremote/or-components/or-loading-indicator";

export interface GaugeWidgetConfig extends AssetWidgetConfig {
  thresholds: [number, string][];
  decimals: number;
  min: number;
  max: number;
  valueType: string;
}

@customElement("or-widget-gauge")
export class GaugeWidget extends OrWidget<GaugeWidgetConfig> {
  static get styles() {
    return [
      css`
        :host {
          display: block;
          height: 100%;
        }
        .message {
          height: 100%;
          display: flex;
          justify-content: center;
          align-items: center;
          text-align: center;
        }
      `,
    ];
  }

  @state()
  protected _loading = false;

  @state()
  protected _error?: string;

  @state()
  protected loadedAssets: Asset[] = [];

  @state()
  protected assetAttributes: [number, Attribute<unknown>][] = [];

  public refreshContent() {
    this.loadAssets(this.widgetConfig.attributeRefs);
  }

  protected willUpdate(changedProps: PropertyValues) {
    if (changedProps.has("widgetConfig") && this.widgetConfig) {
      const attributeRefs = this.widgetConfig.attributeRefs;
      if (attributeRefs.some((ref) => !this.loadedAssets.some((asset) => asset.id === ref.id))) {
        this.loadAssets(attributeRefs);
      }
    }
    super.willUpdate(changedProps);
  }

  protected loadAssets(attributeRefs: AttributeRef[]) {
    if (attributeRefs.length === 0) {
      this._error = "noAttributesConnected";
      return;
    }
    this._loading = true;
    this._error = undefined;
    queryAssetsByAttributeRefs(attributeRefs)
      .then((assets) => {
        this.loadedAssets = assets;
        this.assetAttributes = getAssetAttributes(assets, attributeRefs).filter(([index]) => index >= 0);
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
      return html`<or-translate class="message" .value="${this._error}"></or-translate>`;
    }
    if (this.loadedAssets.length === 0 || this.assetAttributes.length === 0) {
      return html`<div class="message"><or-translate value="noAttributeConnected"></or-translate></div>`;
    }
    return html`
      <or-gauge
        .asset="${this.loadedAssets[0]}"
        .assetAttribute="${this.assetAttributes[0]}"
        .thresholds="${this.widgetConfig.thresholds}"
        .decimals="${this.widgetConfig.decimals}"
        .min="${this.widgetConfig.min}"
        .max="${this.widgetConfig.max}"
        style="height: 100%; overflow: hidden;"
      ></or-gauge>
    `;
  }
}
