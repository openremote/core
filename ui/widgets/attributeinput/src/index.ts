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
import { customElement, query, state } from "lit/decorators.js";
import throttle from "lodash.throttle";
import { Util } from "@openremote/core";
import { type Asset, type AttributeRef, WellknownMetaItems } from "@openremote/model";
import { type AssetWidgetConfig, OrWidget, queryAssetsByAttributeRefs } from "@openremote/widget-api";
import "@openremote/or-attribute-input";
import "@openremote/or-translate";
import "@openremote/or-components/or-loading-indicator";

export interface AttributeInputWidgetConfig extends AssetWidgetConfig {
  readonly: boolean;
  showHelperText: boolean;
}

@customElement("or-widget-attributeinput")
export class AttributeInputWidget extends OrWidget<AttributeInputWidgetConfig> {
  static get styles() {
    return [
      css`
        :host {
          display: block;
          height: 100%;
        }
        #widget-wrapper,
        .message {
          height: 100%;
          display: flex;
          justify-content: center;
          align-items: center;
          text-align: center;
          overflow: hidden;
        }
        .attr-input {
          width: 100%;
          box-sizing: border-box;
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

  @query("#widget-wrapper")
  protected widgetWrapperElem?: HTMLElement;

  protected resizeObserver?: ResizeObserver;

  public refreshContent() {
    this.widgetConfig = structuredClone(this.widgetConfig);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.resizeObserver?.disconnect();
    delete this.resizeObserver;
  }

  protected willUpdate(changedProps: PropertyValues) {
    if (changedProps.has("widgetConfig") && this.widgetConfig) {
      const attributeRefs = this.widgetConfig.attributeRefs;
      if (attributeRefs.length === 0) {
        this._error = "noAttributesConnected";
      } else if (!this.loadedAssets.some((asset) => asset.id === attributeRefs[0].id)) {
        this.loadAssets(attributeRefs);
      }
    }
    super.willUpdate(changedProps);
  }

  protected updated(changedProps: PropertyValues) {
    super.updated(changedProps);
    // The slider of or-attribute-input only resizes on a window resize, so a resize of the cell is passed on as one
    if (!this.resizeObserver && this.widgetWrapperElem) {
      this.resizeObserver = new ResizeObserver(throttle(() => window.dispatchEvent(new Event("resize")), 200));
      this.resizeObserver.observe(this.widgetWrapperElem);
    }
  }

  protected loadAssets(attributeRefs: AttributeRef[]) {
    this._loading = true;
    this._error = undefined;
    queryAssetsByAttributeRefs(attributeRefs)
      .then((assets) => {
        this.loadedAssets = assets;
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
    const config = this.widgetConfig;
    const asset = this.loadedAssets[0];
    const attribute = asset?.attributes?.[config.attributeRefs[0]?.name ?? ""];
    if (!attribute) {
      return html``;
    }
    const readonlyMeta = Util.getMetaValue(WellknownMetaItems.READONLY, attribute);
    return html`
      <div id="widget-wrapper">
        <or-attribute-input
          class="attr-input"
          fullWidth
          .assetType="${asset.type}"
          .attribute="${attribute}"
          .assetId="${asset.id}"
          .readonly="${config.readonly || readonlyMeta || this.getEditMode?.()}"
          .hasHelperText="${config.showHelperText}"
        ></or-attribute-input>
      </div>
    `;
  }
}
