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
import { css, html, unsafeCSS, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import "@openremote/or-rules";
import type { Store } from "@reduxjs/toolkit";
import { Page, type PageProvider, type AppStateKeyed } from "@openremote/or-app";
import { i18next } from "@openremote/or-translate";
import manager, { DefaultColor3, Util } from "@openremote/core";
import { OrAssetAttributePickerPickedEvent, OrAssetAttributePicker } from "@openremote/or-attribute-picker";
import { type AttributeRef, DatapointExportFormat } from "@openremote/model";
import moment from "moment";
import { buttonStyle } from "@openremote/or-rules";
import { isAxiosError } from "@openremote/rest";
import { showSnackbar } from "@openremote/or-mwc-components/or-mwc-snackbar";
import { showDialog } from "@openremote/or-mwc-components/or-mwc-dialog";
import { when } from "lit/directives/when.js";
import { OrVaadinDateTimePicker } from "@openremote/or-vaadin-components/or-vaadin-date-time-picker";
import type { OrVaadinSelect } from "@openremote/or-vaadin-components/or-vaadin-select";
const tableStyle = require("@material/data-table/dist/mdc.data-table.css");

/** Matches the server's default OR_DATA_POINTS_EXPORT_TIMEOUT_MS */
const EXPORT_TIMEOUT_MILLIS = 5 * 60 * 1000;

export function pageExportProvider(store: Store<AppStateKeyed>): PageProvider<AppStateKeyed> {
  return {
    name: "export",
    routes: ["data-export"],
    pageCreator: () => {
      return new PageExport(store);
    },
  };
}

export interface OrExportConfig {
  realm: string;
  selectedAttributes: AttributeRef[];
}

interface TableRow {
  assetName: string;
  assetId: string;
  attributeName: string;
  oldestTimestamp: number;
  latestTimestamp: number;
}

@customElement("page-export")
export class PageExport extends Page<AppStateKeyed> {
  static get styles() {
    // language=CSS
    return [
      unsafeCSS(tableStyle),
      unsafeCSS(buttonStyle),
      css`
        #wrapper {
          height: 100%;
          width: 100%;
          display: flex;
          flex-direction: column;
          overflow: auto;
        }

        #title {
          padding: 0 20px;
          font-size: 18px;
          font-weight: bold;
          width: calc(100% - 40px);
          max-width: 1360px;
          margin: 20px auto;
          align-items: center;
          display: flex;
          color: var(--or-app-color3, ${unsafeCSS(DefaultColor3)});
        }

        #title or-icon {
          margin-right: 10px;
          margin-left: 14px;
        }

        .panel {
          width: calc(100% - 90px);
          max-width: 1310px;
          background-color: white;
          border: 1px solid #e5e5e5;
          border-radius: 5px;
          position: relative;
          margin: 0 auto;
          padding: 24px;
        }

        .panel-title {
          text-transform: uppercase;
          font-weight: bolder;
          line-height: 1em;
          color: var(--internal-or-asset-viewer-title-text-color);
          margin-bottom: 20px;
          margin-top: 0;
          flex: 0 0 auto;
          letter-spacing: 0.025em;
          color: var(--or-app-color3, ${unsafeCSS(DefaultColor3)});
        }

        th {
          color: ${unsafeCSS(DefaultColor3)};
        }

        .mdc-data-table__row {
          border-top-color: #d3d3d3;
        }

        td,
        th {
          width: 25%;
        }

        .meta-item-container {
          flex-direction: row;
          overflow: hidden;
          max-height: 0;
          transition: max-height 0.25s ease-out;
          padding-left: 16px;
        }

        .mdc-data-table__header-cell {
          font-weight: bold;
          color: ${unsafeCSS(DefaultColor3)};
        }

        .button {
          cursor: pointer;
          display: flex;
          flex-direction: row;
          align-content: center;
          padding: 16px;
          align-items: center;
          font-size: 14px;
          text-transform: uppercase;
        }
        .button or-icon {
          --or-icon-fill: var(--or-app-color4);
          margin-right: 5px;
        }

        .remove-button {
          right: 20px;
          top: 13px;
          transform: translate(50%, -50%);
          position: relative;
        }

        tr:hover .remove-button {
          visibility: visible;
        }

        @media screen and (max-width: 768px) {
          #title {
            padding: 0;
            width: 100%;
          }

          .hide-mobile {
            display: none;
          }

          .panel {
            border-radius: 0;
            border-left: 0px;
            border-right: 0px;
            width: calc(100% - 48px);
          }

          td,
          th {
            width: 50%;
          }
        }

        .timerange-wrapper {
          margin-bottom: 1em;
        }
        .options {
          width: fit-content;
          margin-bottom: 2em;
        }
        .export-btn-wrapper {
          display: flex;
          justify-content: space-between;
        }
      `,
    ];
  }

  @property({ type: Object, attribute: false })
  public tableRowsHtml?: TemplateResult;

  @property({ type: Number })
  private oldestTimestamp: number = moment().subtract(1, "months").valueOf();

  @property({ type: Number })
  private latestTimestamp: number = moment().valueOf();

  @property()
  protected _loading: boolean = false;

  protected _exportFormats: { value: DatapointExportFormat; label: string }[] = [
    { value: DatapointExportFormat.CSV, label: i18next.t("exportFormatCSV") },
    { value: DatapointExportFormat.CSV_CROSSTAB, label: i18next.t("exportFormatCSVCrosstab") },
    { value: DatapointExportFormat.CSV_CROSSTAB_MINUTE, label: i18next.t("exportFormatCSVCrosstabMinute") },
  ];

  @property()
  private selectedFormat: DatapointExportFormat = DatapointExportFormat.CSV;

  private config?: OrExportConfig;
  private realm: string;

  /** The selected attributes; reassign rather than mutate, so the buttons that depend on it update */
  @state()
  private tableRows: TableRow[] = [];

  /** Whether an export request is running */
  @state()
  private _exporting = false;

  /** Aborts the running export request, see {@link disconnectedCallback} */
  private _exportAbortController?: AbortController;

  protected _realmSelector = (state: AppStateKeyed) => state.app.realm || manager.displayRealm;

  get name(): string {
    return "export";
  }

  constructor(store: Store<AppStateKeyed>) {
    super(store);
  }

  disconnectedCallback() {
    // Abort a running export when the user leaves the page. The server only notices once a write
    // to this connection fails, and the export timeout ends the export if it never does. The
    // request's finally handler resets the export state.
    this._exportAbortController?.abort();
    super.disconnectedCallback();
  }

  protected render() {
    const headers = [
      i18next.t("assetName"),
      i18next.t("attributeName"),
      i18next.t("oldestDatapoint"),
      i18next.t("latestDatapoint"),
    ];

    return html`
      <div id="wrapper">
        <div id="title">
          <or-icon icon="database-export"></or-icon>
          ${i18next.t("dataExport")}
        </div>

        <div class="panel">
          <p class="panel-title">${i18next.t("dataSelection")}</p>
          <div class="mdc-data-table" style="width: 100%; max-height: 500px; overflow-y: auto;margin-bottom: 2em">
            <table class="mdc-data-table__table" aria-label="attribute list">
              <thead>
                ${when(
                  this._loading || this._exporting,
                  () => html`
                    <div style="position: absolute; height: 100%; width: 100%;">
                      <or-loading-indicator ?overlay="false"></or-loading-indicator>
                    </div>
                  `
                )}
                <tr class="mdc-data-table__header-row">
                  ${headers.map(
                    (header) => html`
                      <th class="mdc-data-table__header-cell" role="columnheader" scope="col">${header}</th>
                    `
                  )}
                  <th></th>
                </tr>
              </thead>
              <tbody id="table-body" class="mdc-data-table__content">
                ${this.tableRowsHtml}
                <tr class="mdc-data-table__row">
                  <td colspan="100%">
                    <a class="button" style="color: var(--or-app-color4);" @click="${() => this._openDialog()}">
                      <or-icon icon="plus"></or-icon>
                      ${i18next.t("addAssetAttribute")}
                    </a>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div class="options">
            <div class="timerange-wrapper">
              <or-vaadin-date-time-picker
                value=${OrVaadinDateTimePicker.getLocalizedISOString(new Date(this.oldestTimestamp))}
                style="width: 320px;"
                @change=${(ev: Event) => {
                  this.oldestTimestamp = new Date((ev.currentTarget as OrVaadinDateTimePicker).value).getTime();
                }}
              >
                <or-translate slot="label" value="exportFrom"></or-translate>
              </or-vaadin-date-time-picker>
              <or-vaadin-date-time-picker
                value=${OrVaadinDateTimePicker.getLocalizedISOString(new Date(this.latestTimestamp))}
                style="width: 320px;"
                @change=${(ev: Event) => {
                  this.latestTimestamp = new Date((ev.currentTarget as OrVaadinDateTimePicker).value).getTime();
                }}
              >
                <or-translate slot="label" value="to"></or-translate>
              </or-vaadin-date-time-picker>
            </div>
            <or-vaadin-select
              .items=${this._exportFormats}
              value=${this.selectedFormat}
              @change=${(ev: Event) => {
                this.selectedFormat = (ev.currentTarget as OrVaadinSelect).value as DatapointExportFormat;
              }}
            >
              <or-translate slot="label" value="exportFormat"></or-translate>
            </or-vaadin-select>
          </div>
          <div class="export-btn-wrapper">
            <or-vaadin-button ?disabled=${!this.tableRows.length} @click=${() => this.clearSelection()}>
              <or-translate value="clearTable"></or-translate>
            </or-vaadin-button>
            <or-vaadin-button
              theme="primary"
              ?disabled=${!this.tableRows.length || this._loading || this._exporting}
              @click=${() => this.export()}
            >
              <or-translate value="export"></or-translate>
            </or-vaadin-button>
          </div>
        </div>
      </div>
    `;
  }

  protected async renderTable(attributeRefs: AttributeRef[]) {
    if (!attributeRefs || attributeRefs.length < 1) {
      this.clearSelection();
      return;
    }

    const dataPointInfoPromises = attributeRefs.map((attrRef: AttributeRef) => {
      return manager.rest.api.AssetDatapointResource.getDatapointPeriod({
        assetId: attrRef.id,
        attributeName: attrRef.name,
      });
    });
    this._loading = true;
    Promise.all(dataPointInfoPromises)
      .then((datapointPeriods) =>
        Promise.all(datapointPeriods.map((result) => manager.rest.api.AssetResource.get(result.data.assetId))).then(
          (assetInfos) => {
            const allAssets = assetInfos.map((attr) => attr.data);
            this.tableRows = datapointPeriods
              .map((datapoints) => datapoints.data)
              .map((dataInfo) => {
                const relevantAssetInfo = allAssets.find((asset) => asset.id === dataInfo.assetId);
                return {
                  assetName: relevantAssetInfo.name,
                  assetId: relevantAssetInfo.id,
                  attributeName: dataInfo.attributeName,
                  oldestTimestamp: dataInfo.oldestTimestamp,
                  latestTimestamp: dataInfo.latestTimestamp,
                };
              })
              .sort((a, b) => b.latestTimestamp - a.latestTimestamp);
            this.renderTableRows();
          }
        )
      )
      .catch((ex) => {
        console.error("Failed to load the selected attributes", ex);
        showSnackbar(undefined, "errorOccurred");
      })
      .finally(() => {
        // Used to stay true when a request failed, leaving the loading indicator on for good
        this._loading = false;
      });
  }

  protected renderTableRows() {
    this.tableRowsHtml = html`
      ${this.tableRows.map(
        (attr) => html`
          <tr class="mdc-data-table__row">
            <td class="padded-cell mdc-data-table__cell">${attr.assetName}</td>
            <td class="padded-cell mdc-data-table__cell">${Util.camelCaseToSentenceCase(attr.attributeName)}</td>
            <td class="padded-cell mdc-data-table__cell">${moment(attr.oldestTimestamp).format("llll")}</td>
            <td class="padded-cell mdc-data-table__cell">${moment(attr.latestTimestamp).format("llll")}</td>
            <td>
              <button
                class="remove-button button-clear"
                @click="${() => this._deleteAttribute(attr.assetId, attr.attributeName)}"
              >
                <or-icon icon="close-circle"></or-icon>
              </button>
            </td>
          </tr>
        `
      )}
    `;
  }

  protected _deleteAttribute(assetId, attributeName) {
    const indexTablerows = this.tableRows.findIndex((e) => e.assetId === assetId && e.attributeName === attributeName);
    const indexSelectedAttrs = this.config.selectedAttributes.findIndex(
      (e) => e.id === assetId && e.name === attributeName
    );

    this.tableRows = this.tableRows.filter((_row, index) => index !== indexTablerows);
    this.config.selectedAttributes.splice(indexSelectedAttrs, 1);
    this.saveConfig();

    this.renderTableRows();
  }

  protected _openDialog() {
    const dialog = showDialog(
      new OrAssetAttributePicker()
        .setShowOnlyDatapointAttrs(true)
        .setMultiSelect(true)
        .setSelectedAttributes(this.config.selectedAttributes)
    );

    dialog.addEventListener(OrAssetAttributePickerPickedEvent.NAME, async (ev: OrAssetAttributePickerPickedEvent) => {
      const selectedAttributes = ev.detail;
      await this.renderTable(selectedAttributes);
      this.config = {
        realm: this.realm,
        selectedAttributes,
      };
      this.saveConfig();
    });
  }

  protected export = () => {
    if (this._exporting || !this.tableRows.length) {
      return;
    }
    const abortController = new AbortController();
    this._exportAbortController = abortController;
    this._exporting = true;
    manager.rest.api.AssetDatapointResource.getDatapointExport(
      {
        attributeRefs: JSON.stringify(this.tableRows.map((attr) => ({ id: attr.assetId, name: attr.attributeName }))),
        fromTimestamp: this.oldestTimestamp,
        toTimestamp: this.latestTimestamp,
        format: this.selectedFormat,
      },
      {
        responseType: "blob",
        // Overrides the global REST timeout; streaming a large export can take longer
        timeout: EXPORT_TIMEOUT_MILLIS,
        signal: abortController.signal,
      }
    )
      .then((response) => {
        // This is the best we can do with xhr - would need to return a link to the file for proper streamed download support
        // @ts-ignore
        const url = window.URL.createObjectURL(new Blob([response.data]));
        const link = document.createElement("a");
        link.href = url;
        link.setAttribute("download", "dataexport.zip");
        document.body.appendChild(link);
        link.click();
      })
      .catch((ex) => {
        // An export aborted because the user left the page needs no message
        if (isAxiosError(ex) && ex.code !== "ERR_CANCELED") {
          if (ex.response?.status === 413) {
            showSnackbar(undefined, "exportTooLargeError");
          } else if (ex.response?.status === 429) {
            showSnackbar(undefined, "exportAlreadyRunning");
          } else if (ex.message.includes("timeout")) {
            showSnackbar(undefined, "noAttributeDataTimeout");
          } else {
            showSnackbar(undefined, "errorOccurred");
          }
        }
      })
      .finally(() => {
        if (this._exportAbortController === abortController) {
          this._exportAbortController = undefined;
          this._exporting = false;
        }
      });
  };

  protected async loadConfig() {
    const configs: OrExportConfig[] = (await manager.console.retrieveData("OrExportConfig")) || [];
    if (!configs.length || !Object.getOwnPropertyNames(configs[0]).includes("realm")) {
      manager.console.storeData("OrExportConfig", null);
    }

    this.config = configs.find((e) => e.realm === this.realm) || { realm: this.realm, selectedAttributes: [] };

    // prune removed assets that still exist in localstorage
    const response = await manager.rest.api.AssetResource.queryAssets({
      ids: this.config.selectedAttributes.map((e) => e.id),
    });
    const assetsIds = response.data.map((e) => e.id) || [];
    this.config.selectedAttributes = this.config.selectedAttributes.filter((e) => assetsIds.includes(e.id));

    this.saveConfig();
    this.renderTable(this.config.selectedAttributes);
  }

  protected async saveConfig() {
    const configs: OrExportConfig[] = (await manager.console.retrieveData("OrExportConfig")) || [];
    const config = configs.find((c) => c.realm === this.realm);
    if (config) {
      config.selectedAttributes = this.config.selectedAttributes;
    }
    manager.console.storeData("OrExportConfig", [...configs, this.config]);
  }

  protected clearSelection = () => {
    this.config = {
      realm: this.realm,
      selectedAttributes: [],
    };
    this.saveConfig();
    this.tableRows = [];
    this.renderTableRows();
  };

  public stateChanged(state: AppStateKeyed) {
    const realm = this._realmSelector(state);
    if (realm !== this.realm) {
      this.realm = realm;
      this.loadConfig();
    }
  }
}
