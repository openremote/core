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
import moment from "moment";
import manager from "@openremote/core";
import { ClientRole, type GatewayTunnelInfo, GatewayTunnelInfoType } from "@openremote/model";
import { showSnackbar } from "@openremote/or-mwc-components/or-mwc-snackbar";
import { i18next } from "@openremote/or-translate";
import { type AssetWidgetConfig, OrWidget } from "@openremote/widget-api";
import "@openremote/or-components/or-loading-indicator";
import "@openremote/or-icon";
import "@openremote/or-vaadin-components/or-vaadin-button";

/** The gateway asset is also stored in {@link attributeRefs}, so the backend checks access to it. */
export interface GatewayWidgetConfig extends AssetWidgetConfig {
  gatewayId?: string;
  type: GatewayTunnelInfoType;
  target: string;
  targetPort: number;
}

function isConfigComplete(config: GatewayWidgetConfig): boolean {
  return !!(config.gatewayId && config.type && config.target && config.targetPort);
}

function getTunnelAddress(info: GatewayTunnelInfo): string | undefined {
  const hostname = info.hostname ?? window.location.hostname;
  switch (info.type) {
    case GatewayTunnelInfoType.HTTPS:
    case GatewayTunnelInfoType.HTTP:
      return `//${info.id}.${hostname}`;
    case GatewayTunnelInfoType.TCP:
      return `${hostname}:${info.assignedPort}`;
  }
}

/** Starts, stops and opens a tunnel through a gateway to a service behind it. */
@customElement("or-widget-gateway")
export class GatewayWidget extends OrWidget<GatewayWidgetConfig> {
  static get styles() {
    return [
      css`
        :host {
          display: block;
          height: 100%;
        }
        #wrapper {
          height: 100%;
          display: flex;
          justify-content: center;
          align-items: center;
          overflow: hidden;
        }
        #container {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
          max-height: 48px;
          flex-wrap: wrap;
          position: relative;
        }
      `,
    ];
  }

  @state()
  protected _loading = true;

  /** The tunnel the backend reports for this config, with its id, assigned port and close time. */
  @state()
  protected _activeTunnel?: GatewayTunnelInfo;

  /** Whether the gateway is connected, so a tunnel can be started. */
  @state()
  protected _isReady = false;

  protected _refreshTimer?: number;

  public refreshContent() {
    this.widgetConfig = structuredClone(this.widgetConfig);
    this._readyCheck();
  }

  disconnectedCallback() {
    clearTimeout(this._refreshTimer);
    super.disconnectedCallback();
  }

  protected firstUpdated(changedProps: PropertyValues) {
    super.firstUpdated(changedProps);
    if (!manager.hasRole(ClientRole.READ_TUNNELS) || !isConfigComplete(this.widgetConfig)) {
      this._loading = false;
      return;
    }
    this._readyCheck();
    // Gives a tunnel that another widget closes on disconnect time to close
    setTimeout(() => {
      this._getActiveTunnel()
        .then((info) => this._setActiveTunnel(info, true))
        .catch((e) => console.error(e))
        .finally(() => {
          this._loading = false;
        });
    }, 500);
  }

  protected render() {
    const readonly = !manager.hasRole(ClientRole.WRITE_TUNNELS);
    const disabled = this.getEditMode?.() || !isConfigComplete(this.widgetConfig) || !this._isReady;
    return html`
      <div id="wrapper">
        <div id="container">
          ${this._loading ? html`<or-loading-indicator></or-loading-indicator>` : this.renderControls(disabled, readonly)}
        </div>
      </div>
    `;
  }

  protected renderControls(disabled: boolean, readonly: boolean) {
    const tunnel = this._activeTunnel;
    if (!tunnel) {
      return html`
        <or-vaadin-button ?disabled=${disabled || readonly} @click=${() => this._startTunnel()}>
          <or-translate value=${disabled ? "gatewayTunnels.offline" : "gatewayTunnels.start"}></or-translate>
        </or-vaadin-button>
      `;
    }
    const useButton =
      this.widgetConfig.type === GatewayTunnelInfoType.TCP
        ? html`
            <or-vaadin-button ?disabled=${disabled} @click=${() => this._copyTunnelAddress(tunnel)}>
              <or-icon slot="prefix" icon="content-copy"></or-icon>
              <or-translate value="gatewayTunnels.copyAddress"></or-translate>
            </or-vaadin-button>
          `
        : html`
            <or-vaadin-button ?disabled=${disabled} @click=${() => this._navigateToTunnel(tunnel)}>
              <or-icon slot="prefix" icon="open-in-new"></or-icon>
              <or-translate value="gatewayTunnels.open"></or-translate>
            </or-vaadin-button>
          `;
    return html`
      <div>
        <or-vaadin-button theme="primary" ?disabled=${disabled || readonly} @click=${() => this._stopTunnel()}>
          <or-icon slot="prefix" icon="stop"></or-icon>
          <or-translate value="gatewayTunnels.stop"></or-translate>
        </or-vaadin-button>
        ${useButton}
      </div>
      ${
        tunnel.autoCloseTime
          ? html`
              <div>
                <or-translate value="gatewayTunnels.closesAt"></or-translate>:
                ${moment(tunnel.autoCloseTime).format("lll")}
              </div>
            `
          : ""
      }
    `;
  }

  protected _getTunnelInfo(): GatewayTunnelInfo {
    const { gatewayId, type, target, targetPort } = this.widgetConfig;
    return { realm: manager.displayRealm, gatewayId, type, target, targetPort };
  }

  /** The active tunnel for this config, or `undefined` when there is none. */
  protected async _getActiveTunnel(): Promise<GatewayTunnelInfo | undefined> {
    const { realm, gatewayId, target, targetPort } = this._getTunnelInfo();
    const response = await manager.rest.api.GatewayServiceResource.getActiveTunnelInfo(
      realm!,
      gatewayId!,
      target!,
      targetPort!
    );
    return response.status === 204 ? undefined : response.data;
  }

  /** Sets the ready flag when the gateway is connected. */
  protected _readyCheck() {
    const gatewayId = this.widgetConfig.gatewayId;
    if (!gatewayId) {
      this._isReady = false;
      return;
    }
    manager.rest.api.AssetResource.get(gatewayId)
      .then((response) => {
        this._isReady = response.data.attributes?.gatewayStatus?.value === "CONNECTED";
      })
      .catch((e) => console.error(e));
  }

  /** Sets the active tunnel and refreshes it at its close time; opens it unless `silent`. */
  protected _setActiveTunnel(tunnel?: GatewayTunnelInfo, silent = false) {
    this._activeTunnel = tunnel;
    clearTimeout(this._refreshTimer);
    const timeout = tunnel?.autoCloseTime ? tunnel.autoCloseTime - Date.now() : 0;
    if (timeout > 0) {
      this._refreshTimer = window.setTimeout(() => {
        this._getActiveTunnel()
          .then((info) => this._setActiveTunnel(info, true))
          .catch((e) => console.error(e));
      }, timeout);
    }
    if (tunnel && !silent) {
      this._navigateToTunnel(tunnel);
    }
  }

  protected async _startTunnel() {
    if (!manager.hasRole(ClientRole.WRITE_TUNNELS) || !isConfigComplete(this.widgetConfig)) {
      return;
    }
    this._loading = true;
    try {
      const tunnel =
        (await this._getActiveTunnel()) ??
        (await manager.rest.api.GatewayServiceResource.startTunnel(this._getTunnelInfo())).data;
      this._setActiveTunnel(tunnel);
    } catch (e) {
      console.error(e);
      showSnackbar(undefined, i18next.t("errorOccurred"));
    } finally {
      this._loading = false;
    }
  }

  protected async _stopTunnel() {
    if (!manager.hasRole(ClientRole.WRITE_TUNNELS)) {
      return;
    }
    this._loading = true;
    try {
      await manager.rest.api.GatewayServiceResource.stopTunnel(this._getTunnelInfo());
      this._setActiveTunnel(undefined);
    } catch (e) {
      console.warn(e);
    } finally {
      this._loading = false;
    }
  }

  protected _copyTunnelAddress(tunnel: GatewayTunnelInfo) {
    const address = getTunnelAddress(tunnel);
    if (!address) {
      showSnackbar(undefined, i18next.t("errorOccurred"));
      return;
    }
    navigator.clipboard.writeText(address).finally(() => {
      showSnackbar(undefined, i18next.t("gatewayTunnels.copySuccess"));
    });
  }

  /** Opens an HTTP or HTTPS tunnel in a new tab. */
  protected _navigateToTunnel(tunnel: GatewayTunnelInfo) {
    if (tunnel.type === GatewayTunnelInfoType.HTTP || tunnel.type === GatewayTunnelInfoType.HTTPS) {
      window.open(getTunnelAddress(tunnel))?.focus();
    }
  }
}
