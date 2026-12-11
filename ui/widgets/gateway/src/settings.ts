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
import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { Task } from "@lit/task";
import manager from "@openremote/core";
import { type Asset, type AssetQuery, type AttributeRef, GatewayTunnelInfoType } from "@openremote/model";
import { i18next } from "@openremote/or-translate";
import { WidgetSettings } from "@openremote/widget-api";
import type { OrVaadinNumberField } from "@openremote/or-vaadin-components/or-vaadin-number-field";
import type { OrVaadinSelect, SelectItem } from "@openremote/or-vaadin-components/or-vaadin-select";
import type { GatewayWidgetConfig } from "./index";

const TUNNEL_TYPES = [GatewayTunnelInfoType.HTTPS, GatewayTunnelInfoType.HTTP, GatewayTunnelInfoType.TCP];

/** Gateways in the realm that support tunnels and are connected. */
async function fetchGateways(): Promise<Asset[]> {
  const query: AssetQuery = {
    realm: { name: manager.displayRealm },
    select: { attributes: ["tunnelingSupported"] },
    types: ["GatewayAsset"],
    attributes: {
      items: [
        {
          name: { predicateType: "string", value: "tunnelingSupported" },
          value: { predicateType: "boolean", value: true },
        },
        {
          name: { predicateType: "string", value: "gatewayStatus" },
          value: { predicateType: "string", value: "CONNECTED" },
        },
      ],
    },
  };
  return (await manager.rest.api.AssetResource.queryAssets(query)).data;
}

/** Uses `settings-panel` and the `or-vaadin-*` fields, which the dashboard builder defines. */
@customElement("or-widget-gateway-settings")
export class GatewaySettings extends WidgetSettings<GatewayWidgetConfig> {
  protected _gatewaysTask = new Task(this, {
    task: () => fetchGateways(),
    args: () => [],
  });

  protected render() {
    const disabled = !this.widgetConfig.gatewayId;
    const typeItems: SelectItem[] = TUNNEL_TYPES.map((t) => ({ value: t, label: i18next.t(t) }));
    return html`
      <div>
        <settings-panel displayName="gatewayTunnels.settings" expanded="${true}">
          <div style="display: flex; flex-direction: column; gap: 8px;">
            <div>
              ${this._gatewaysTask.render({
                pending: () => html`
                  <or-vaadin-select disabled>
                    <or-translate slot="label" value="gatewayTunnels.selectAsset"></or-translate>
                  </or-vaadin-select>
                `,
                complete: (gateways) => html`
                  <or-vaadin-select
                    .items=${gateways.map((a) => ({ value: a.id!, label: a.name! }))}
                    value=${gateways.find((a) => a.id === this.widgetConfig.gatewayId)?.id}
                    @change=${(ev: Event) => this.onGatewaySelect(ev)}
                  >
                    <or-translate slot="label" value="gatewayTunnels.selectAsset"></or-translate>
                  </or-vaadin-select>
                `,
                error: () => html`
                  <or-vaadin-text-field readonly value=${i18next.t("errorOccurred")}>
                    <or-translate slot="label" value="gatewayTunnels.selectAsset"></or-translate>
                  </or-vaadin-text-field>
                `,
              })}
            </div>
            <or-vaadin-select
              .items=${typeItems}
              .value=${this.widgetConfig.type}
              ?disabled=${disabled}
              @change=${(ev: Event) => this.onTypeSelect(ev)}
            >
              <or-translate slot="label" value="gatewayTunnels.protocol"></or-translate>
            </or-vaadin-select>
            <or-vaadin-text-field
              value=${this.widgetConfig.target}
              ?disabled=${disabled}
              @change=${(ev: Event) => this.onTargetChange(ev)}
            >
              <or-translate slot="label" value="gatewayTunnels.target"></or-translate>
            </or-vaadin-text-field>
            <or-vaadin-number-field
              value=${this.widgetConfig.targetPort}
              ?disabled=${disabled}
              min="0"
              @change=${(ev: Event) => this.onTargetPortChange(ev)}
            >
              <or-translate slot="label" value="gatewayTunnels.targetPort"></or-translate>
            </or-vaadin-number-field>
          </div>
        </settings-panel>
      </div>
    `;
  }

  // The gateway also goes into attributeRefs, so the backend checks access to it
  protected onGatewaySelect(ev: Event) {
    const id = (ev.currentTarget as OrVaadinSelect).value;
    this.widgetConfig.gatewayId = id;
    this.widgetConfig.attributeRefs = [{ id } as AttributeRef];
    this.notifyConfigUpdate();
  }

  protected onTypeSelect(ev: Event) {
    this.widgetConfig.type = (ev.currentTarget as OrVaadinSelect).value as GatewayTunnelInfoType;
    this.notifyConfigUpdate();
  }

  protected onTargetChange(ev: Event) {
    this.widgetConfig.target = (ev.currentTarget as HTMLInputElement).value;
    this.notifyConfigUpdate();
  }

  protected onTargetPortChange(ev: Event) {
    const elem = ev.currentTarget as OrVaadinNumberField;
    if (elem.checkValidity()) {
      this.widgetConfig.targetPort = Number(elem.value);
      this.notifyConfigUpdate();
    }
  }
}
