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
import type { unitOfTime } from "moment";

export type TimeWindow = [unitOfTime.DurationConstructor, number];

export function getTimeWindowOptions(): Map<string, TimeWindow> {
  return new Map<string, TimeWindow>([
    ["60Minutes", ["minutes", 60]],
    ["Hour", ["hours", 1]],
    ["6Hours", ["hours", 6]],
    ["24Hours", ["hours", 24]],
    ["Day", ["days", 1]],
    ["7Days", ["days", 7]],
    ["Week", ["weeks", 1]],
    ["30Days", ["days", 30]],
    ["Month", ["months", 1]],
    ["90Days", ["days", 90]],
    ["6Months", ["months", 6]],
    ["365Days", ["days", 365]],
    ["Year", ["years", 1]],
  ]);
}

export function getTimePrefixOptions(): string[] {
  return ["this", "last", "next"];
}

export function getSamplingOptions(): Map<string, string> {
  return new Map<string, string>([["lttb", "lttb"]]);
}

/** Splits a preset key such as `last24Hours` into a known prefix and time window, falling back to the first of each. */
export function parseTimePresetKey(key: string | undefined): [prefix: string, window: string] {
  const prefixes = getTimePrefixOptions();
  const windows = getTimeWindowOptions();
  const prefix = prefixes.find((p) => key?.startsWith(p)) ?? prefixes[0];
  const window = key?.substring(prefix.length);
  return [prefix, window && windows.has(window) ? window : [...windows.keys()][0]];
}
