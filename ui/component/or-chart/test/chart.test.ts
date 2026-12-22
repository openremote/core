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

import { OrChart } from "@openremote/or-chart";

const MINUTE = 60_000;
const LOADED_AT = new Date("2026-01-15T12:00:00Z").getTime();

ct("should show predicted values for datapoints surpassed since the data was loaded", async ({ mount, page }) => {
  await page.clock.setFixedTime(LOADED_AT);
  const component = await mount(OrChart);

  await component.evaluate(
    (el: any, { now, minute }) => {
      const dataset = (name: string, predicted: boolean, data: number[][]) => ({
        type: "line",
        name,
        predicted,
        extended: false,
        lineStyle: { color: "#000000" },
        data: data.map(([offset, value]) => [now + offset * minute, value]),
      });
      const historic = [
        [-30, 1],
        [-1, 2],
        [1, 3], // Stored while the data was loading
      ];
      const predicted = [
        [5, 50],
        [10, 60],
        [20, 70],
      ];
      el.timeframe = [new Date(now - 60 * minute), new Date(now + 60 * minute)];
      el.dataProvider = async () => [dataset("historic", false, historic), dataset("predicted", true, predicted)];
    },
    { now: LOADED_AT, minute: MINUTE }
  );
  await expect.poll(() => component.evaluate((el: any) => el._data?.length)).toBe(2);

  // Keep the chart open until the first two predicted datapoints are in the past
  await page.clock.setFixedTime(LOADED_AT + 15 * MINUTE);
  const tooltipAt = (offset: number) =>
    component.evaluate((el: any, time) => el._getTooltipData(time), LOADED_AT + offset * MINUTE);

  const surpassed = await tooltipAt(10);
  // Used to show the last historic value, as the cursor was compared with the current time
  expect(surpassed).toContain("predicted: <b>60");
  expect(surpassed).not.toContain("historic");
  expect(await tooltipAt(20)).toContain("predicted: <b>70");

  // Would show the predicted value if the cursor was compared with the time of the request
  expect(await tooltipAt(1)).toContain("historic: <b>3");

  const past = await tooltipAt(-30);
  expect(past).toContain("historic: <b>1");
  expect(past).not.toContain("predicted");
});
