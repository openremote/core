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
import { expect } from "@openremote/test";
import { type Manager, test, userStatePath } from "./fixtures/manager";
import { preparedAssetsForRules } from "./fixtures/data/assets";
import type { AttributeEvent } from "@openremote/model";

test.use({ storageState: userStatePath });

test.beforeEach(async ({ manager }) => {
  await manager.setup("smartcity", { assets: exportAssets });
});

test.afterEach(async ({ manager }) => {
  await manager.cleanUp();
});

// Reuse assets from rules test which have storeDataPoints: true
const exportAssets = preparedAssetsForRules;
const exportAttributeName = "energyLevel";

/**
 * Generate attribute events with timestamps for creating historical datapoints.
 * @param assetId The asset ID to create events for
 * @param attributeName The attribute name to create events for
 * @param count Number of datapoints to create
 * @param intervalMinutes Interval between datapoints in minutes
 */
function generateDatapointEvents(
  assetId: string,
  attributeName: string,
  count: number = 5,
  intervalMinutes: number = 5
): AttributeEvent[] {
  const now = Date.now();
  const events: AttributeEvent[] = [];

  for (let i = 0; i < count; i++) {
    events.push({
      eventType: "attribute",
      ref: {
        id: assetId,
        name: attributeName,
      },
      value: 20 + i * 2,
      timestamp: now - (count - 1 - i) * intervalMinutes * 60 * 1000,
    });
  }

  return events;
}

/**
 * Add an attribute to the export table using the attribute picker dialog.
 * @param page The page to find "add asset attribute" on
 * @param assetName The name of the asset to select in the asset tree
 * @param attributeName The name of the attribute to select
 */
async function addAttributeViaPicker(page: import("@playwright/test").Page, assetName: string, attributeName: string) {
  await page.locator("a.button:has-text('Add asset attribute')").click();
  const dialog = page.locator("or-asset-attribute-picker");
  await dialog.locator(".mdc-dialog--open").waitFor();

  const assetTree = dialog.locator("or-asset-tree");
  await assetTree.locator("li.asset-list-element").first().waitFor();
  await assetTree.locator(`li.asset-list-element:has-text("${assetName}")`).click();

  const attributeList = dialog.locator("#attribute-selector");
  await attributeList.waitFor();
  const displayName = attributeName.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
  const attributeCheckbox = attributeList.getByRole("option", { name: displayName });
  await attributeCheckbox.click();

  await dialog.locator("#add-btn").click();
  await dialog.locator(".mdc-dialog--open").waitFor({ state: "detached" });
}

/**
 * @given An asset with datapoints exists
 * @and Logged into the "smartcity" realm
 * @and Navigated to the "Export" page
 * @when Selecting an attribute with datapoints
 * @and Clicking export
 * @then The API call to the file export download should return ok
 */
test("Export datapoints successfully triggers download", async ({ page, manager }) => {
  const asset = manager.assets[0];
  const events = generateDatapointEvents(asset.id!, exportAttributeName, 5);
  await manager.api.AssetResource.writeAttributeEvents(events);

  await manager.goToRealmStartPage("smartcity");
  await page.waitForLoadState("networkidle");
  await manager.navigateToMenuItem("export");
  await page.locator("text=Data export").waitFor({ state: "visible" });

  await addAttributeViaPicker(page, asset.name!, exportAttributeName);
  await page.locator("table tbody tr").first().waitFor({ state: "visible", timeout: 15000 });

  const oldestDatapoint = await page.locator("table tbody tr").first().locator("td").nth(2).textContent();
  const latestDatapoint = await page.locator("table tbody tr").first().locator("td").nth(3).textContent();
  const toDatetimeLocal = (dateStr: string) => {
    const date = new Date(dateStr);
    return date.toLocaleString("en-US", { hour12: false }).replaceAll(" ", "").split(",") as [string, string];
  };
  await page
    .getByLabel("Export from")
    .locator("vaadin-date-picker")
    .getByRole("combobox")
    .fill(toDatetimeLocal(oldestDatapoint!)[0]);
  await page.getByLabel("Export from").locator("vaadin-date-picker").getByRole("combobox").press("Enter");
  await page
    .getByLabel("Export from")
    .locator("vaadin-time-picker")
    .getByRole("combobox")
    .fill(toDatetimeLocal(oldestDatapoint!)[1]);
  await page.getByLabel("Export from").locator("vaadin-time-picker").getByRole("combobox").press("Enter");
  await page
    .getByLabel("to")
    .locator("vaadin-date-picker")
    .getByRole("combobox")
    .fill(toDatetimeLocal(latestDatapoint!)[0]);
  await page.getByLabel("to").locator("vaadin-date-picker").getByRole("combobox").press("Enter");
  await page
    .getByLabel("to")
    .locator("vaadin-time-picker")
    .getByRole("combobox")
    .fill(toDatetimeLocal(latestDatapoint!)[1]);
  await page.getByLabel("to").locator("vaadin-time-picker").getByRole("combobox").press("Enter");

  await page.getByLabel("Export format").click();
  await page.getByRole("option", { name: "CSV", exact: true }).first().click();

  const exportResponsePromise = page.waitForResponse((response) => response.url().includes("/asset/datapoint/export"));
  await page.getByRole("button", { name: "Export", exact: true }).click();

  const response = await exportResponsePromise;
  expect(response.status()).toBe(200);
  await expect(page.locator("or-mwc-snackbar .mdc-snackbar--open")).not.toBeAttached({ timeout: 2000 });
});

/**
 * Open the export page with one attribute of the first asset in the export table.
 */
async function openExportPageWithAttribute(page: import("@playwright/test").Page, manager: Manager) {
  const asset = manager.assets[0];
  await manager.goToRealmStartPage("smartcity");
  await page.waitForLoadState("networkidle");
  await manager.navigateToMenuItem("export");
  await page.locator("text=Data export").waitFor({ state: "visible" });
  await addAttributeViaPicker(page, asset.name!, exportAttributeName);
  await page.locator("table tbody tr").first().waitFor({ state: "visible", timeout: 15000 });
}

/**
 * @given Logged into the "smartcity" realm
 * @and Navigated to the "Export" page with an attribute selected
 * @when Clicking export while another export is running on the server
 * @then The export button is disabled while the request is running
 * @and A message says another export is in progress
 */
test("should allow one export request at a time and report an export already in progress", async ({
  page,
  manager,
}) => {
  const events = generateDatapointEvents(manager.assets[0].id!, exportAttributeName, 5);
  await manager.api.AssetResource.writeAttributeEvents(events);
  await openExportPageWithAttribute(page, manager);

  let respond!: () => void;
  const responded = new Promise<void>((resolve) => (respond = resolve));
  await page.route("**/asset/datapoint/export**", async (route) => {
    await responded;
    await route.fulfill({ status: 429, headers: { "Retry-After": "300" }, body: "" });
  });

  const exportButton = page.getByRole("button", { name: "Export", exact: true });
  await exportButton.click();
  // The button used to stay enabled, so every click started another export on the server
  await expect(exportButton).toBeDisabled();

  respond();
  await expect(page.locator("or-mwc-snackbar .mdc-snackbar--open")).toContainText("Another data export is in progress");
  await expect(exportButton).toBeEnabled();
});

/**
 * @given Logged into the "smartcity" realm
 * @and Navigated to the "Export" page with an attribute selected
 * @when Clicking export
 * @and Leaving the page before the export has completed
 * @then The export request is aborted
 */
test("should abort a running export when leaving the export page", async ({ page, manager }) => {
  const events = generateDatapointEvents(manager.assets[0].id!, exportAttributeName, 5);
  await manager.api.AssetResource.writeAttributeEvents(events);
  await openExportPageWithAttribute(page, manager);

  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/asset/datapoint/export**", async (route) => {
    await released;
    await route.abort().catch(() => {});
  });

  const exportRequest = page.waitForRequest((request) => request.url().includes("/asset/datapoint/export"));
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const request = await exportRequest;
  const requestFailed = page.waitForEvent("requestfailed", (failed) => failed === request);

  await page.goto(`${manager.getAppUrl("smartcity")}#/map`);

  // The request used to keep running, and the server kept exporting for a client that had gone
  await requestFailed;
  release();
});

/**
 * @given Logged into the "smartcity" realm
 * @and Navigated to the "Export" page with an attribute selected
 * @when Removing that attribute from the table
 * @then The export and clear buttons are disabled
 */
test("should disable export and clear once the last attribute is removed", async ({ page, manager }) => {
  const events = generateDatapointEvents(manager.assets[0].id!, exportAttributeName, 5);
  await manager.api.AssetResource.writeAttributeEvents(events);
  await openExportPageWithAttribute(page, manager);

  const exportButton = page.getByRole("button", { name: "Export", exact: true });
  const clearButton = page.getByRole("button", { name: "Clear", exact: true });
  await expect(exportButton).toBeEnabled();
  await expect(clearButton).toBeEnabled();

  // The remove button only shows while hovering its row
  const row = page.locator("table tbody tr").first();
  await row.hover();
  await row.locator("button.remove-button").click();

  // The table keeps its "Add asset attribute" row, so count the attribute rows by their remove button
  await expect(page.locator("table tbody button.remove-button")).toHaveCount(0);
  // Export used to stay enabled, and exporting an empty selection failed with a generic error
  await expect(exportButton).toBeDisabled();
  await expect(clearButton).toBeDisabled();
});
