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
import { css, html } from "lit";
import { customElement } from "lit/decorators.js";
import type { Attribute } from "@openremote/model";
import { WidgetSettings } from "@openremote/widget-api";
import type { AttributesSelectEvent } from "@openremote/or-dashboard-builder/panels/attributes-panel";
import type { ThresholdChangeEvent } from "@openremote/or-dashboard-builder/panels/thresholds-panel";
import type { OrVaadinNumberField } from "@openremote/or-vaadin-components/or-vaadin-number-field";
import type { GaugeWidgetConfig } from "./index";

const NUMBER_TYPES = [
  "positiveInteger",
  "positiveNumber",
  "number",
  "long",
  "integer",
  "bigInteger",
  "negativeInteger",
  "negativeNumber",
  "bigNumber",
  "integerByte",
  "direction",
];

/** Uses `settings-panel`, `attributes-panel`, `thresholds-panel` and the `or-vaadin-*` fields, which the dashboard builder defines. */
@customElement("or-widget-gauge-settings")
export class GaugeSettings extends WidgetSettings<GaugeWidgetConfig> {
  static get styles() {
    return [
      css`
        .values {
          padding-bottom: 12px;
          display: flex;
          flex-direction: column;
          gap: 12px;
        }
      `,
    ];
  }

  protected render() {
    const attributeFilter = (attr: Attribute<unknown>) => NUMBER_TYPES.includes(attr.type!);
    return html`
      <div>
        <settings-panel displayName="attributes" expanded="${true}">
          <attributes-panel
            .attributeRefs="${this.widgetConfig.attributeRefs}"
            .attributeFilter="${attributeFilter}"
            style="padding-bottom: 12px;"
            @attribute-select="${(ev: AttributesSelectEvent) => this.onAttributesSelect(ev)}"
          ></attributes-panel>
        </settings-panel>

        <settings-panel displayName="values" expanded="${true}">
          <div class="values">
            <div style="display: flex; gap: 8px;">
              <or-vaadin-number-field
                value=${this.widgetConfig.min}
                max=${this.widgetConfig.max}
                @change=${(ev: Event) => this.onMinMaxValueChange("min", ev)}
              >
                <or-translate slot="label" value="min"></or-translate>
              </or-vaadin-number-field>
              <or-vaadin-number-field
                value=${this.widgetConfig.max}
                min=${this.widgetConfig.min}
                @change=${(ev: Event) => this.onMinMaxValueChange("max", ev)}
              >
                <or-translate slot="label" value="max"></or-translate>
              </or-vaadin-number-field>
            </div>
            <div>
              <or-vaadin-number-field
                value=${this.widgetConfig.decimals}
                min="0"
                @change=${(ev: Event) => this.onDecimalsChange(ev)}
              >
                <or-translate slot="label" value="decimals"></or-translate>
              </or-vaadin-number-field>
            </div>
          </div>
        </settings-panel>

        <settings-panel displayName="thresholds" expanded="${true}">
          <thresholds-panel
            .thresholds="${this.widgetConfig.thresholds}"
            .valueType="${"number"}"
            style="padding-bottom: 12px;"
            .min="${this.widgetConfig.min}"
            .max="${this.widgetConfig.max}"
            @threshold-change="${(ev: ThresholdChangeEvent) => this.onThresholdChange(ev)}"
          ></thresholds-panel>
        </settings-panel>
      </div>
    `;
  }

  // A single attribute also names the widget after it
  protected onAttributesSelect(ev: AttributesSelectEvent) {
    this.widgetConfig.attributeRefs = ev.detail.attributeRefs;
    if (ev.detail.attributeRefs.length === 1) {
      const attributeRef = ev.detail.attributeRefs[0];
      const asset = ev.detail.assets.find((asset) => asset.id === attributeRef.id);
      this.setDisplayName?.(asset ? `${asset.name} - ${attributeRef.name}` : `${attributeRef.name}`);
    }
    this.notifyConfigUpdate();
  }

  // Keeps every threshold between min and max, and the lowest threshold at min
  protected onMinMaxValueChange(type: "min" | "max", ev: Event) {
    const elem = ev.currentTarget as OrVaadinNumberField;
    if (!elem.checkValidity()) {
      return;
    }
    const value = Number(elem.value);
    const config = this.widgetConfig;
    if (type === "max") {
      config.max = value;
      config.thresholds
        .sort((x, y) => y[0] - x[0])
        .forEach((t, index) => {
          t[0] = Math.max(Math.min(t[0], value - index - 1), config.min);
        });
    } else {
      config.min = value;
      const sorted = config.thresholds.sort((x, y) => x[0] - y[0]);
      sorted[0][0] = value;
      sorted.forEach((t, index) => {
        t[0] = Math.min(Math.max(t[0], value + index), config.max);
      });
    }
    this.notifyConfigUpdate();
  }

  protected onDecimalsChange(ev: Event) {
    const elem = ev.currentTarget as OrVaadinNumberField;
    if (elem.checkValidity()) {
      this.widgetConfig.decimals = Number(elem.value);
      this.notifyConfigUpdate();
    }
  }

  protected onThresholdChange(ev: ThresholdChangeEvent) {
    this.widgetConfig.thresholds = ev.detail;
    this.notifyConfigUpdate();
  }
}
