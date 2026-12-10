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
import { i18next } from "@openremote/or-translate";
import { WidgetSettings } from "@openremote/widget-api";
import type { AttributesSelectEvent } from "@openremote/or-dashboard-builder/panels/attributes-panel";
import type { OrVaadinToggle } from "@openremote/or-vaadin-components/or-vaadin-toggle";
import type { OrVaadinSelect } from "@openremote/or-vaadin-components/or-vaadin-select";
import type { OrVaadinNumberField } from "@openremote/or-vaadin-components/or-vaadin-number-field";
import type { KpiWidgetConfig } from "./index";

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

/** Uses `settings-panel`, `attributes-panel` and the `or-vaadin-*` fields, which the dashboard builder defines. */
@customElement("or-widget-kpi-settings")
export class KpiSettings extends WidgetSettings<KpiWidgetConfig> {
  static get styles() {
    return [
      css`
        .switchMwcInputContainer {
          display: flex;
          align-items: center;
          justify-content: space-between;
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
            onlyDataAttrs="${false}"
            .attributeFilter="${attributeFilter}"
            style="padding-bottom: 12px;"
            @attribute-select="${(ev: AttributesSelectEvent) => this.onAttributesSelect(ev)}"
          ></attributes-panel>
        </settings-panel>

        <settings-panel displayName="display" expanded="${true}">
          <div style="display: flex; flex-direction: column; gap: 8px;">
            <or-vaadin-select
              .items=${["year", "month", "week", "day", "hour"].map((i) => ({ value: i, label: i18next.t(i) }))}
              value=${this.widgetConfig.period}
              @change=${(ev: Event) => this.onTimeframeSelect(ev)}
            >
              <or-translate slot="label" value="timeframe"></or-translate>
            </or-vaadin-select>
            <div class="switchMwcInputContainer">
              <span><or-translate value="dashboard.allowTimerangeSelect"></or-translate></span>
              <or-vaadin-toggle
                ?checked="${this.widgetConfig.showTimestampControls}"
                @change="${(ev: Event) => this.onTimeframeToggle(ev)}"
              ></or-vaadin-toggle>
            </div>
          </div>
        </settings-panel>

        <settings-panel displayName="values" expanded="${true}">
          <div style="display: flex; flex-direction: column; gap: 8px;">
            <or-vaadin-select
              .items=${["absolute", "percentage"].map((i) => ({ value: i, label: i18next.t(i) }))}
              value=${this.widgetConfig.deltaFormat}
              @change=${(ev: Event) => this.onDeltaFormatSelect(ev)}
            >
              <or-translate slot="label" value="dashboard.showValueAs"></or-translate>
            </or-vaadin-select>
            <or-vaadin-number-field
              value=${this.widgetConfig.decimals}
              min="0"
              @change=${(ev: Event) => this.onDecimalsChange(ev)}
            >
              <or-translate slot="label" value="decimals"></or-translate>
            </or-vaadin-number-field>
          </div>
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

  protected onTimeframeSelect(ev: Event) {
    this.widgetConfig.period = (ev.currentTarget as OrVaadinSelect).value as KpiWidgetConfig["period"];
    this.notifyConfigUpdate();
  }

  protected onTimeframeToggle(ev: Event) {
    this.widgetConfig.showTimestampControls = (ev.currentTarget as OrVaadinToggle).checked;
    this.notifyConfigUpdate();
  }

  protected onDeltaFormatSelect(ev: Event) {
    this.widgetConfig.deltaFormat = (ev.currentTarget as OrVaadinSelect).value as KpiWidgetConfig["deltaFormat"];
    this.notifyConfigUpdate();
  }

  protected onDecimalsChange(ev: Event) {
    const elem = ev.currentTarget as OrVaadinNumberField;
    if (elem.checkValidity()) {
      this.widgetConfig.decimals = Number(elem.value);
      this.notifyConfigUpdate();
    }
  }
}
