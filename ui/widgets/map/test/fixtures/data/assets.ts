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
import type { Asset } from "@openremote/model";
import widgetJson from "../../../widget.json";
import type { MapWidgetConfig } from "../../../src/index";

/** Rotterdam, inside the map view below. */
const COORDINATES = [4.48389, 51.91547];

export const defaultConfig = widgetJson.defaultConfig as MapWidgetConfig;

/** Config the settings produce after picking the Thing asset type and its Notes attribute. */
export const notesConfig: MapWidgetConfig = {
  ...defaultConfig,
  assetType: "ThingAsset",
  attributeName: "notes",
  valueType: "text",
  textColors: [
    ["example1", "#4caf50"],
    ["example2", "#ff9800"],
  ],
};

export function thing(notes?: string): Asset {
  return {
    id: "4LOHmJaM6bdHnUpbXtrPtW",
    name: "Thing",
    type: "ThingAsset",
    realm: "master",
    attributes: {
      notes: { name: "notes", type: "text", value: notes, meta: {} },
      location: {
        name: "location",
        type: "GEO_JSONPoint",
        value: { type: "Point", coordinates: COORDINATES },
        meta: {},
      },
    },
  };
}

/** Map settings with a plain background style, so no tiles, glyphs or sprites are loaded. */
export const mapSettings = {
  version: 8,
  sources: {},
  layers: [{ id: "background", type: "background", paint: { "background-color": "#ffffff" } }],
  options: {
    default: {
      center: COORDINATES,
      zoom: 14,
      minZoom: 0,
      maxZoom: 20,
      boxZoom: false,
    },
  },
};
