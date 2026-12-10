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
import type { Asset, Attribute, AttributeRef } from "@openremote/model";
import { isAxiosError } from "@openremote/rest";
import { OrWidget, type AssetWidgetConfig } from "@openremote/widget-api";
import "@openremote/or-translate";
import "@openremote/or-attribute-card";
import "@openremote/or-components/or-loading-indicator";

export interface KpiWidgetConfig extends AssetWidgetConfig {
  period?: "year" | "month" | "week" | "day" | "hour";
  decimals: number;
  deltaFormat: "absolute" | "percentage";
  showTimestampControls: boolean;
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

@customElement("or-widget-kpi")
export class KpiWidget extends OrWidget<KpiWidgetConfig> {
  @state()
  protected _loading = false;

  @state()
  protected _error?: string;

  @state()
  protected loadedAssets: Asset[] = [];

  /** Index into {@link loadedAssets} and the attribute, per attribute ref. */
  @state()
  protected assetAttributes: [number, Attribute<unknown>][] = [];

  refreshContent(): void {
    this.loadAssets(this.widgetConfig.attributeRefs);
  }

  protected willUpdate(changedProps: PropertyValues) {
    if (changedProps.has("widgetConfig") && this.widgetConfig) {
      const attributeRefs = this.widgetConfig.attributeRefs;
      const loadedRefs = attributeRefs?.filter((ref) => this.loadedAssets.some((asset) => asset.id === ref.id));
      if (loadedRefs?.length !== (attributeRefs ? attributeRefs.length : 0)) {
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
    fetchAssets(attributeRefs)
      .then((assets) => {
        this.loadedAssets = assets;
        this.assetAttributes = attributeRefs
          .map((ref) => {
            const assetIndex = assets.findIndex((asset) => asset.id === ref.id);
            const attribute = assets[assetIndex]?.attributes?.[ref.name!];
            return attribute ? [assetIndex, attribute] : undefined;
          })
          .filter((indexAndAttr) => !!indexAndAttr) as [number, Attribute<unknown>][];
      })
      .catch((e) => {
        this._error = e.message;
      })
      .finally(() => {
        this._loading = false;
      });
  }

  protected render() {
    return html`
      <div style="position: relative; height: 100%; overflow: hidden;">
        ${when(
          this._loading || this._error,
          () => html`
            <div
              style="position: absolute; top: -5%; width: 100%; height: 105%; background: white; z-index: 1; display: flex; justify-content: center; align-items: center; text-align: center;"
            >
              ${when(
                this._loading,
                () => html`<or-loading-indicator></or-loading-indicator>`,
                () => html`<or-translate .value="${this._error}"></or-translate>`
              )}
            </div>
          `
        )}
        <or-attribute-card
          .assets="${this.loadedAssets}"
          .assetAttributes="${this.assetAttributes}"
          .period="${this.widgetConfig.period}"
          .deltaFormat="${this.widgetConfig.deltaFormat}"
          .mainValueDecimals="${this.widgetConfig.decimals}"
          showControls="${this.widgetConfig.showTimestampControls}"
          showTitle="${false}"
          hideAttributePicker="${true}"
          style="height: 100%;"
        >
        </or-attribute-card>
      </div>
    `;
  }
}
