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
import { OrMapAssetCard } from "@openremote/or-map";
import { gasMeter, waterMeter } from "./fixtures/data/assets";

ct.beforeEach(async ({ shared }) => {
  await shared.locales();
  await shared.fonts();
});

ct("should show the asset name and its attributes sorted by name", async ({ mount }) => {
  const asset = structuredClone(waterMeter);
  const component = await mount(OrMapAssetCard, { props: { asset } });
  const rows = component.getByRole("listitem");

  await expect(component.getByText("Water meter #124")).toBeVisible();
  // Location is never listed, notes are excluded by default and email is hidden from dashboards
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("Acme");
  await expect(rows.nth(1)).toContainText("X1");
  await expect(rows.nth(2)).toContainText("SN-1");
});

ct("should only show the attributes included for the asset type", async ({ mount }) => {
  const asset = structuredClone(waterMeter);
  const config = { assetTypes: { ThingAsset: { include: ["model", "notes"] } } };
  const component = await mount(OrMapAssetCard, { props: { asset, config } });
  const rows = component.getByRole("listitem");

  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("X1");
  await expect(rows.nth(1)).toContainText("Basement");
});

ct("should leave out the attributes excluded by the default config", async ({ mount }) => {
  const asset = structuredClone(waterMeter);
  const config = { default: { exclude: ["manufacturer", "serialNumber"] } };
  const component = await mount(OrMapAssetCard, { props: { asset, config } });
  const rows = component.getByRole("listitem");

  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("X1");
  await expect(rows.nth(1)).toContainText("Basement");
});

ct("should highlight the attribute shown on the marker", async ({ mount }) => {
  const asset = structuredClone(waterMeter);
  const markerconfig = { ThingAsset: { attributeName: "model" } };
  const component = await mount(OrMapAssetCard, { props: { asset, markerconfig } });

  await expect(component.getByRole("listitem").filter({ hasText: "X1" })).toHaveClass(/highlighted/);
  await expect(component.getByRole("listitem").filter({ hasText: "Acme" })).not.toHaveClass(/highlighted/);
});

ct("should request to view the asset", async ({ mount }) => {
  const asset = structuredClone(waterMeter);
  const viewed: string[] = [];
  const component = await mount(OrMapAssetCard, {
    props: { asset },
    on: { "or-map-asset-card-load-asset": (assetId: string) => viewed.push(assetId) },
  });

  await component.getByRole("button", { name: "View" }).click();

  expect(viewed).toEqual([asset.id]);
});

ct("should hide the view asset button when the config asks to", async ({ mount }) => {
  const asset = structuredClone(waterMeter);
  const config = { default: { hideViewAsset: true } };
  const component = await mount(OrMapAssetCard, { props: { asset, config } });

  await expect(component.getByRole("listitem")).toHaveCount(4);
  await expect(component.getByRole("button", { name: "View" })).toHaveCount(0);
});

ct("should request to close the card", async ({ mount }) => {
  const asset = structuredClone(waterMeter);
  const closed: string[] = [];
  const component = await mount(OrMapAssetCard, {
    props: { asset },
    on: { "or-map-asset-card-close": (assetId: string) => closed.push(assetId) },
  });

  await component.getByRole("button", { name: "Close" }).click();

  expect(closed).toEqual([asset.id]);
});

ct("should show attribute values as they change", async ({ mount }) => {
  const asset = structuredClone(waterMeter);
  const component = await mount(OrMapAssetCard, { props: { asset, assetId: asset.id } });

  await component.evaluate((card: any, assetId) => {
    card._onEvent({ eventType: "attribute", ref: { id: assetId, name: "model" }, value: "X2", timestamp: Date.now() });
  }, asset.id);

  await expect(component.getByRole("listitem").filter({ hasText: "X2" })).toHaveCount(1);
});

ct("should keep showing the previous asset until the selected one arrives", async ({ mount }) => {
  const asset = structuredClone(waterMeter);
  const next = structuredClone(gasMeter);
  const stale = { ...structuredClone(waterMeter), name: "Water meter #124 (stale)" };
  const component = await mount(OrMapAssetCard, { props: { asset, assetId: asset.id } });

  await component.update({ props: { assetId: next.id } });
  // The card used to empty until the selected asset arrived, which made it collapse and flicker
  await expect(component.getByText("Water meter #124")).toBeVisible();

  await component.evaluate(
    (card: any, assets) => {
      card._onEvent({ eventType: "asset", cause: "READ", asset: assets.stale });
      card._onEvent({ eventType: "attribute", ref: { id: assets.next.id, name: "model" }, value: "G3", timestamp: 1 });
    },
    { stale, next }
  );
  // Events of an asset that is not selected leave the card as it is
  await expect(component.getByText("Water meter #124 (stale)")).toHaveCount(0);
  await expect(component.getByRole("listitem").filter({ hasText: "X1" })).toHaveCount(1);

  await component.evaluate((card: any, selected) => {
    card._onEvent({ eventType: "asset", cause: "READ", asset: selected });
  }, next);

  await expect(component.getByText("Gas meter #7")).toBeVisible();
  await expect(component.getByText("Water meter #124")).toHaveCount(0);
});
