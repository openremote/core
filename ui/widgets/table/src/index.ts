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
import type { TableColumn, TableConfig, TableRow } from "@openremote/or-mwc-components/or-mwc-table";
import { i18next } from "@openremote/or-translate";
import { OrWidget, queryAssets, type WidgetConfig } from "@openremote/widget-api";
import "@openremote/or-mwc-components/or-mwc-table";

/** Shows assets by id, or every asset of {@link assetType}; the backend does not read this config. */
export interface TableWidgetConfig extends WidgetConfig {
  assetType?: string;
  allOfType?: boolean;
  assetIds: string[];
  attributeNames: string[];
  tableSize: number;
  tableOptions: number[];
}

@customElement("or-widget-table")
export class TableWidget extends OrWidget<TableWidgetConfig> {
  static get styles() {
    return [
      css`
        :host {
          display: block;
          height: 100%;
        }
        #widget-wrapper {
          height: 100%;
          overflow: hidden;
        }
      `,
    ];
  }

  @state()
  protected loadedAssets: Asset[] = [];

  public refreshContent() {
    this.widgetConfig = structuredClone(this.widgetConfig);
  }

  protected willUpdate(changedProps: PropertyValues) {
    if (changedProps.has("widgetConfig") && this.widgetConfig) {
      this.loadAssets();
    }
    super.willUpdate(changedProps);
  }

  protected loadAssets() {
    const { allOfType, assetType, assetIds, attributeNames } = this.widgetConfig;
    const select = { attributes: attributeNames };
    let query;
    if (allOfType) {
      query = { types: [assetType!], select };
    } else if (assetIds.some((id) => !this.loadedAssets.some((asset) => asset.id === id))) {
      query = { ids: assetIds, select };
    }
    if (query) {
      queryAssets(query)
        .then((assets) => {
          this.loadedAssets = assets;
        })
        .catch((e) => console.error(e));
    }
  }

  protected getColumns(attributeNames: string[]): TableColumn[] {
    const assetType = this.widgetConfig.assetType;
    const reference = this.loadedAssets[0];
    const attributeColumns = attributeNames.map((name) => {
      const attribute = reference?.attributes?.[name];
      if (!assetType || !attribute) {
        return { title: name, isSortable: true, isNumeric: false };
      }
      const descriptor = AssetModelUtil.getAttributeDescriptor(name, assetType);
      return {
        title: Util.getAttributeLabel(attribute, descriptor, assetType, true),
        isSortable: true,
        isNumeric: !!(descriptor?.format?.asNumber || descriptor?.format?.asSlider),
      };
    });
    return [{ title: i18next.t("assetName"), isSortable: true }, ...attributeColumns];
  }

  protected getRows(attributeNames: string[]): TableRow[] {
    return this.loadedAssets.map((asset) => {
      const values = attributeNames.map((name) => {
        const attribute = asset.attributes?.[name];
        if (!attribute) {
          return "N.A.";
        }
        const descriptor = AssetModelUtil.getAttributeDescriptor(name, asset.type!);
        const value = Util.getAttributeValueAsString(attribute, descriptor, asset.type, false);
        const number = Number(value);
        return isNaN(number) ? value : number;
      });
      return { content: [asset.name!, ...values] };
    });
  }

  protected render() {
    const config: TableConfig = {
      fullHeight: true,
      pagination: { enable: true, options: this.widgetConfig.tableOptions },
    };
    const attributeNames = this.widgetConfig.attributeNames;
    return html`
      <div id="widget-wrapper">
        <or-mwc-table
          .columns="${this.getColumns(attributeNames)}"
          .rows="${this.getRows(attributeNames)}"
          .config="${config}"
          .paginationSize="${this.widgetConfig.tableSize}"
        ></or-mwc-table>
      </div>
    `;
  }
}
