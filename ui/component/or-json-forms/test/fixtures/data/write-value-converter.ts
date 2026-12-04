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
import type { JsonSchema } from "@openremote/or-json-forms";

export const writeValueConverterSchema: JsonSchema = {
  type: "object",
  properties: {
    writeValueConverter: {
      type: "object",
      patternProperties: {
        ".+": { type: ["null", "number", "integer", "boolean", "string", "array", "object"] },
      },
    },
  },
};

export const writeValueConverterData = { writeValueConverter: { "29.5": 237, "30.0": 241 } };

export const bracketedConverterData = { writeValueConverter: { "[0]": 51, "sensor[0]": 61, ordinary: 71 } };
