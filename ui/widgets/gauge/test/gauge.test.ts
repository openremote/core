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
import { ct, expect } from "@openremote/test";
import type { Asset } from "@openremote/model";
import widgetJson from "../widget.json";
import type { GaugeWidgetConfig } from "../src/index";
import { GaugeWidget } from "./fixtures/components.js";

const thing: Asset = {
  id: "4LOHmJaM6bdHnUpbXtrPtW",
  name: "Thing",
  type: "ThingAsset",
  realm: "master",
  attributes: { level: { name: "level", type: "number", value: 42.4, meta: {} } },
};

ct("should show the attribute value with the configured decimals", async ({ mount, page, shared }) => {
  await shared.readyManager();
  await shared.serveAssetQuery([thing]);
  // The gauge hides its label in a small cell
  await page.addStyleTag({ content: "#root { width: 400px; height: 300px; }" });
  const widgetConfig: GaugeWidgetConfig = {
    ...(widgetJson.defaultConfig as GaugeWidgetConfig),
    attributeRefs: [{ id: thing.id, name: "level" }],
  };

  const widget = await mount(GaugeWidget, { props: { widgetConfig } });

  await expect(widget.locator("or-gauge .main-number")).toHaveText("42");
});
