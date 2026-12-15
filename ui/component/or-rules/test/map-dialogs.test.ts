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
import { ct, expect, type Locator } from "@openremote/test";
import { OrRuleRadialModal } from "@openremote/or-rules/json-viewer/modals/or-rule-radial-modal";
import { OrRuleTriggerQuery } from "@openremote/or-rules/json-viewer/or-rule-trigger-query";
import {
  radialLocationPredicate,
  sunriseCondition,
  thingAssetDescriptor,
  thingAssetQuery,
} from "./fixtures/data/rules";

// Imported data referenced inside mount() is mistaken for a component, so it is copied to local variables first.
const assetDescriptor = { ...thingAssetDescriptor };
const query = { ...thingAssetQuery };
const attributePredicate = structuredClone(radialLocationPredicate);
const condition = structuredClone(sunriseCondition);

/**
 * Clicks the map in the component's dialog and returns how many rule changes the click caused.
 */
function clickMap(component: Locator): Promise<number> {
  return component.evaluate((el) => {
    let changes = 0;
    const count = () => changes++;
    el.addEventListener("or-rules-json-rule-changed", count);
    el.shadowRoot!.querySelector("or-map")!.dispatchEvent(
      new CustomEvent("or-map-clicked", {
        detail: { lngLat: { lat: 52.37, lng: 4.89 } },
        bubbles: true,
        composed: true,
      })
    );
    el.removeEventListener("or-rules-json-rule-changed", count);
    return changes;
  });
}

ct.beforeEach(async ({ shared }) => {
  await shared.locales();
});

ct("should handle a map click once after reopening the area dialog", async ({ mount }) => {
  const component = await mount(OrRuleRadialModal, {
    props: { assetDescriptor, attributePredicate, query },
  });
  const open = component.getByRole("button", { name: "Area", exact: true });
  const close = component.getByRole("button", { name: "Ok", exact: true });

  await open.click();
  const changesPerClick = await clickMap(component);
  expect(changesPerClick).toBeGreaterThan(0);
  await close.click();
  await expect(close).toBeHidden();

  await open.click();
  await expect(close).toBeVisible();
  // Every opening of the dialog used to add another map click listener, repeating the change per opening.
  expect(await clickMap(component)).toBe(changesPerClick);
});

ct("should handle a map click once after reopening the sun position location dialog", async ({ mount }) => {
  const component = await mount(OrRuleTriggerQuery, {
    props: { condition },
  });
  const open = component.getByRole("button", { name: "Location", exact: true });
  const close = component.getByRole("button", { name: "Close", exact: true });

  await open.click();
  const changesPerClick = await clickMap(component);
  expect(changesPerClick).toBeGreaterThan(0);
  await close.click();
  await expect(close).toBeHidden();

  await open.click();
  await expect(close).toBeVisible();
  // Every opening of the dialog used to add another map click listener, repeating the change per opening.
  expect(await clickMap(component)).toBe(changesPerClick);
});
