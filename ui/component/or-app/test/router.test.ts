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
import { RouterHistoryFixture } from "./fixtures/router-history.js";

type RouterHistory = HTMLElement & {
  navigate(routes: string[]): number;
  traverse(delta: number): Promise<void>;
  currentRoute(): string | undefined;
};

ct("should add a history entry for each new route", async ({ mount }) => {
  const fixture = await mount(RouterHistoryFixture);
  expect(await fixture.evaluate((el) => (el as RouterHistory).navigate(["first", "second"]))).toBe(2);
});

ct("should not add a history entry for the route already shown", async ({ mount }) => {
  const fixture = await mount(RouterHistoryFixture);
  // Navigating to the route already shown used to add a second entry for it, so Back stayed on the page.
  expect(await fixture.evaluate((el) => (el as RouterHistory).navigate(["first", "first", "/first/"]))).toBe(1);
});

ct("should keep the forward history when a page navigates to the route it went back to", async ({ mount }) => {
  const fixture = await mount(RouterHistoryFixture);
  await fixture.evaluate(async (el) => {
    const router = el as RouterHistory;
    router.navigate(["first", "second"]);
    await router.traverse(-1);
    // Pages write their state back to the URL after the router resolves it.
    router.navigate(["first"]);
    await router.traverse(1);
  });
  // The page's navigate used to add a new entry for "first", dropping "second" from the history.
  expect(await fixture.evaluate((el) => (el as RouterHistory).currentRoute())).toBe("second");
});
