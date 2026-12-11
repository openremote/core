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
import { ct, expect, getHexColor } from "./fixtures";
import { defaultConfig, notesConfig, thing } from "./fixtures/data/assets";
import type { MapWidgetConfig } from "../src/index";
import { MapWidget, MapSettings } from "./fixtures/components.js";

const textCases = [
  { notes: "example1", textColors: notesConfig.textColors, color: "4caf50" },
  {
    notes: "example2",
    textColors: [
      ["example1", "#4caf50"],
      ["example2", "#000000"],
    ],
    color: "000000",
  },
];

for (const { notes, textColors, color } of textCases) {
  ct(
    `should color the marker ${color} when the text attribute is "${notes}"`,
    async ({ mount, shared, mapBackend }) => {
      await shared.readyManager();
      await mapBackend.serveMap();
      await shared.serveAssetQuery([thing(notes)]);
      const widgetConfig = { ...notesConfig, textColors };

      const widget = await mount(MapWidget, { props: { widgetConfig } });

      const marker = mapBackend.getMarkerIcons(widget);
      await expect(marker).toBeVisible();
      await expect.poll(() => getHexColor(marker)).toBe(color);
    }
  );
}

ct("should show no marker before an attribute is picked", async ({ mount, shared, mapBackend }) => {
  await shared.readyManager();
  await mapBackend.serveMap();
  await shared.serveAssetQuery([thing("example1")]);
  const widgetConfig = { ...notesConfig, attributeName: undefined };

  const widget = await mount(MapWidget, { props: { widgetConfig } });

  await expect(widget.locator("or-map")).toBeVisible();
  await expect(mapBackend.getMarkerIcons(widget)).toHaveCount(0);
});

ct(
  "should offer the default text thresholds once a text attribute is picked",
  async ({ mount, shared, mapBackend }) => {
    await shared.locales();
    await shared.readyManager();
    await shared.serveAssetQuery([thing()]);
    const widgetConfig = structuredClone(defaultConfig);
    const changes: MapWidgetConfig[] = [];
    // Outside the mount() call, as an import named inside it is bundled into the page as a component
    const onSettingsChanged = (config: MapWidgetConfig) => changes.push(config);

    const settings = await mount(MapSettings, {
      props: { widgetConfig },
      on: { "settings-changed": onSettingsChanged },
    });
    const page = settings.page();
    const thresholds = settings.locator("thresholds-panel");

    await settings.getByRole("combobox", { name: "Asset type" }).fill("Thing");
    await page.getByRole("option", { name: "Thing asset" }).click();
    await expect(thresholds).toBeHidden();

    await settings.getByRole("combobox", { name: "Attribute" }).click();
    await page.getByRole("option", { name: "Notes" }).click();
    await expect(thresholds).toBeVisible();

    const texts = thresholds.locator("or-vaadin-text-field").getByRole("textbox");
    const colors = mapBackend.getColorInputs(thresholds);
    await expect(texts).toHaveCount(2);
    await expect(texts.first()).toHaveValue("example1");
    await expect(texts.last()).toHaveValue("example2");
    await expect(colors).toHaveCount(2);
    await expect(colors.first()).toHaveValue("#4caf50");
    await expect(colors.last()).toHaveValue("#ff9800");

    // The widget reads the value type from the queried asset to pick text thresholds
    await expect
      .poll(() => changes.at(-1))
      .toMatchObject({
        assetType: "ThingAsset",
        attributeName: "notes",
        valueType: "text",
      });
  }
);
