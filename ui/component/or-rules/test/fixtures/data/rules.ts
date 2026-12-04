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
import type {
  AssetDescriptor,
  AssetQuery,
  AttributePredicate,
  RuleCondition,
  SunPositionTriggerPosition,
} from "@openremote/model";

export const thingAssetDescriptor: AssetDescriptor = { name: "ThingAsset", descriptorType: "asset" };

export const thingAssetQuery: AssetQuery = { types: ["ThingAsset"] };

export const radialLocationPredicate: AttributePredicate = {
  name: { predicateType: "string", value: "location" },
  value: { predicateType: "radial", lat: 51.44, lng: 5.47, radius: 100 },
};

export const sunriseCondition: RuleCondition = {
  sun: {
    position: "SUNRISE" as SunPositionTriggerPosition,
    location: { type: "Point", coordinates: [51.44, 5.47] },
    offsetMins: 0,
  },
};
