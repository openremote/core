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
import fs from "node:fs";
import path from "node:path";
import {
  ct as base,
  expect,
  type SharedComponentTestFixtures,
  type Page,
  type Locator,
  withPage,
} from "@openremote/test";
import type { Asset } from "@openremote/model";
import { mapSettings } from "./data/assets";

const MAPLIBRE_DIST = path.resolve(__dirname, "../../../../../node_modules/maplibre-gl/dist");

export class MapBackend {
  constructor(private readonly page: Page) {}

  /**
   * Serves the map settings and the MapLibre worker, which an app build copies next to the app.
   */
  async serveMap() {
    await this.page.route("**/api/master/map", (route) => route.fulfill({ json: mapSettings }));
    await this.page.route("**/maplibre/*.mjs", (route, request) =>
      route.fulfill({
        contentType: "text/javascript",
        body: fs.readFileSync(path.join(MAPLIBRE_DIST, path.basename(new URL(request.url()).pathname))),
      })
    );
  }

  /**
   * Answers every asset query with the given assets.
   */
  async serveAssets(assets: Asset[]) {
    await this.page.route("**/api/master/asset/query", (route) => route.fulfill({ json: assets }));
  }

  /**
   * The marker icon of each asset on the map.
   */
  getMarkerIcons(locator?: Locator): Locator {
    return (locator ?? this.page).locator('or-icon[icon="or:marker"]');
  }

  /**
   * The native inputs of the color pickers in the given element.
   */
  getColorInputs(locator: Locator): Locator {
    return locator.locator("or-mwc-input[type=color] #component > input");
  }
}

/** Computed text color of an element as a lowercase hex string without `#`. */
export async function getHexColor(locator: Locator): Promise<string> {
  return locator.evaluate((el) =>
    window
      .getComputedStyle(el)
      .color.match(/\d+/g)!
      .slice(0, 3)
      .map((c) => Number(c).toString(16).padStart(2, "0"))
      .join("")
  );
}

interface ComponentFixtures extends SharedComponentTestFixtures {
  mapBackend: MapBackend;
}

export const ct = base.extend<ComponentFixtures>({
  mapBackend: withPage(MapBackend),
});

export { expect };
