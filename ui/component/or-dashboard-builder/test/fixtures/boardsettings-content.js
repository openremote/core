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
// The board settings element only registers when loaded through the package index.
import "@openremote/or-dashboard-builder";
import { render } from "lit";

export class ScalingPresetFixture extends HTMLElement {
  // Renders the scaling preset template for a single screen preset and reports the label contents.
  inspectScalingPreset(displayName) {
    const element = document.createElement("or-dashboard-boardsettings");
    const preset = { id: "preset", displayName, breakpoint: 1000000, scalingPreset: "KEEP_LAYOUT" };
    const container = document.createElement("div");
    render(element.scalingPresetTemplate([preset], []), container);
    const label = container.querySelector(".label");
    const bold = label.querySelector("b");
    return {
      elements: [...label.querySelectorAll("*")].map((node) => node.localName),
      labelText: label.textContent.trim(),
      boldText: bold ? bold.textContent : null,
    };
  }
}

customElements.define("scaling-preset-fixture", ScalingPresetFixture);
