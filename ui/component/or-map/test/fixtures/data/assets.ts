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

export const waterMeter: Asset = {
  id: "4Qx7Ny2kW9mJ3aB8cD1eFg",
  name: "Water meter #124",
  type: "ThingAsset",
  realm: "master",
  attributes: {
    location: { name: "location", type: "GEO_JSONPoint", value: { type: "Point", coordinates: [4.48, 51.92] } },
    notes: { name: "notes", type: "text", value: "Basement" },
    manufacturer: { name: "manufacturer", type: "text", value: "Acme" },
    model: { name: "model", type: "text", value: "X1" },
    serialNumber: { name: "serialNumber", type: "text", value: "SN-1" },
    email: { name: "email", type: "email", value: "meter@example.com", meta: { showOnDashboard: false } },
  },
};

export const gasMeter: Asset = {
  id: "7Hk2Lm4Np6Qr8St0Uv2WxY",
  name: "Gas meter #7",
  type: "ThingAsset",
  realm: "master",
  attributes: {
    model: { name: "model", type: "text", value: "G2" },
  },
};
