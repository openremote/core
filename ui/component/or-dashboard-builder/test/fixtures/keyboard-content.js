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
// The builder only registers when loaded through the package index.
import "@openremote/or-dashboard-builder";
import { html } from "lit";

const widget = { id: "widget", displayName: "Line Chart" };

// Keeps the keyboard handling of the builder, but loads a fixed dashboard and renders only form controls.
// As in the widget settings, these sit inside a shadow root, so window listeners see the host as event target.
export class KeyboardFixture extends customElements.get("or-dashboard-builder") {
  async loadAllDashboards() {
    this.dashboards = [{ id: "dashboard", template: { widgets: [widget] } }];
    this.selectDashboard(this.dashboards[0]);
    await this.updateComplete;
    this.selectWidget(widget);
  }

  render() {
    return html`
      <input aria-label="Name" value="Line Chart" />
      <textarea aria-label="Notes">Line Chart</textarea>
      <input aria-label="Show legend" type="checkbox" />
      <span>${this.selectedWidgetId ? "Widget selected" : "No widget selected"}</span>
    `;
  }
}

customElements.define("keyboard-fixture", KeyboardFixture);
