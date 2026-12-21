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
import { expect, type Locator, type Page } from "@openremote/test";
import type { Asset } from "@openremote/model";
import type { AssetViewer } from "../../../component/or-asset-viewer/test/fixtures";
import { test, userStatePath } from "./fixtures/manager.js";
import { agent } from "./fixtures/data/assets.js";
import {
  configuredLight,
  lightTemplate,
  linkedLightTemplate,
  optionalLightTemplate,
  partlyImportableTemplate,
  pumpTemplate,
  targetLight,
} from "./fixtures/data/configuration-template.js";

test.use({ storageState: userStatePath });

test.afterEach(async ({ manager }) => {
  await manager.cleanUp();
});

/**
 * Select a configuration template file for the asset open in modify mode and continue to what importing it would do.
 * @param page The page showing the asset
 * @param assetViewer The asset viewer fixture
 * @param name The file name
 * @param content The file content
 */
async function selectTemplateFile(page: Page, assetViewer: AssetViewer, name: string, content: string) {
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await assetViewer
    .getConfigurationTemplateFileInput()
    .setInputFiles({ name, mimeType: "application/json", buffer: Buffer.from(content) });
  await page.getByRole("dialog").getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Select file" })).toHaveCount(0);
}

/**
 * @given A configured light is set up in the "smartcity" realm
 * @when Opening the export dialog of the light in modify mode
 * @then The configured attributes that the asset type defines are listed and selected
 * @and The attribute of the light alone is not listed
 * @and The template is named after the light
 */
test("should list the configured attributes of the asset type for export", async ({
  page,
  manager,
  assetsPage,
  assetViewer,
}) => {
  await manager.setup("smartcity", { assets: [configuredLight] });
  await assetsPage.gotoAssetId("smartcity", manager.assets[0].id!, true);
  await page.getByRole("button", { name: "Export", exact: true }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Template name")).toHaveValue("Light 1 (configured)-configuration-template.json");
  await expect(dialog.getByRole("checkbox", { name: "Select all" })).toBeChecked();
  for (const label of ["Dimmer", "Power", "White tone"]) {
    await expect(dialog.getByRole("checkbox", { name: new RegExp(`^${label}`) })).toBeChecked();
  }
  await expect(assetViewer.getConfigurationTemplateAttribute(dialog, "Maintenance note")).toHaveCount(0);
});

/**
 * @given A configured light is set up in the "smartcity" realm
 * @when Exporting all but one of its attributes under another template name
 * @then A file of that name downloads, holding the type and configuration items of the selected attributes
 * @and Configuration items that grant access are left out
 */
test("should download the selected attributes as a configuration template", async ({ page, manager, assetsPage }) => {
  await manager.setup("smartcity", { assets: [configuredLight] });
  await assetsPage.gotoAssetId("smartcity", manager.assets[0].id!, true);
  await page.getByRole("button", { name: "Export", exact: true }).click();

  const dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox", { name: /^Power/ }).uncheck();
  await expect(dialog.getByRole("checkbox", { name: "Select all" })).not.toBeChecked();
  await dialog.getByLabel("Template name").fill("lights");
  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" && new URL(response.url()).pathname.endsWith("/configurationTemplate")
  );
  const downloadPromise = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  const template = await (await responsePromise).json();

  expect((await downloadPromise).suggestedFilename()).toBe("lights.json");
  expect(template).toMatchObject({ version: 1, assetType: "LightAsset" });
  expect(Object.keys(template.attributes).sort()).toEqual(["brightness", "colourTemperature"]);
  expect(template.attributes.brightness).toEqual(lightTemplate.attributes.brightness);
  expect(template.attributes.colourTemperature).toMatchObject(lightTemplate.attributes.colourTemperature);
});

/**
 * @given A light to import into is set up in the "smartcity" realm
 * @when Importing the configuration template of another light in modify mode
 * @then The matched attributes are listed with a warning that their configuration items are overwritten
 * @when Confirming the import
 * @then The light has unsaved changes, so export is disabled
 * @when Saving the light
 * @then The configuration items of the template are stored, apart from those that grant access, which the light keeps
 */
test("should apply an imported configuration template to the draft until it is saved", async ({
  page,
  manager,
  assetsPage,
  assetViewer,
}) => {
  await manager.setup("smartcity", { assets: [targetLight] });
  const id = manager.assets[0].id!;
  await assetsPage.gotoAssetId("smartcity", id, true);
  await selectTemplateFile(page, assetViewer, "lights.json", JSON.stringify(lightTemplate));

  const matched = assetViewer.getConfigurationTemplateSection("Matched attributes");
  // getByText cannot match text that or-translate renders straight into its shadow root, so locate the element
  await expect(
    page.getByRole("dialog").locator("or-translate", { hasText: "This will overwrite existing metadata" })
  ).toBeVisible();
  for (const label of ["Dimmer", "Power", "White tone"]) {
    await expect(assetViewer.getConfigurationTemplateAttribute(matched, label)).toBeVisible();
  }
  await page.getByRole("dialog").getByRole("button", { name: "Import", exact: true }).click();

  const saveButton = page.getByRole("button", { name: "Save" });
  const exportButton = page.getByRole("button", { name: "Export", exact: true });
  await expect(saveButton).toBeEnabled();
  await expect(exportButton).toBeDisabled();
  await expect(exportButton).toHaveAttribute("title", "Save or revert your changes before exporting");

  await saveButton.click();
  await expect(saveButton).toBeDisabled();
  await expect(exportButton).toBeEnabled();

  const { data: light } = await manager.api.AssetResource.get(id, await manager.adminConfig());
  expect(light.attributes!.brightness).toMatchObject({ value: 40, meta: lightTemplate.attributes.brightness.meta });
  expect(light.attributes!.onOff.meta).toEqual({ label: "Power", accessRestrictedRead: true });
});

/**
 * @given A light to import into is set up in the "smartcity" realm
 * @when Importing a template holding an attribute the light misses, one of another value type and an optional one that
 * needs a value
 * @then Those attributes are listed as not imported by reason, next to the matched attribute
 * @and The matched attribute can be imported
 */
test("should list the attributes of a template that cannot be imported", async ({
  page,
  manager,
  assetsPage,
  assetViewer,
}) => {
  await manager.setup("smartcity", { assets: [targetLight] });
  await assetsPage.gotoAssetId("smartcity", manager.assets[0].id!, true);
  await selectTemplateFile(page, assetViewer, "edited.json", JSON.stringify(partlyImportableTemplate));

  const matched = assetViewer.getConfigurationTemplateSection("Matched attributes");
  const skipped = assetViewer.getConfigurationTemplateSection("Attribute name or type not found");
  await expect(assetViewer.getConfigurationTemplateAttribute(matched, "Dimmer")).toBeVisible();
  await expect(assetViewer.getConfigurationTemplateAttribute(skipped, "Dim level")).toBeVisible();
  await expect(assetViewer.getConfigurationTemplateAttribute(skipped, "White tone")).toBeVisible();
  await expect(assetViewer.getConfigurationTemplateAttribute(matched, "White tone")).toHaveCount(0);

  // An optional attribute that needs a value used to reject the whole template
  const valueRequired = assetViewer.getConfigurationTemplateSection("Optional attributes that need a value");
  await expect(assetViewer.getConfigurationTemplateAttribute(valueRequired, "Model number")).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Import", exact: true })).toBeEnabled();
});

/**
 * @given A light to import into is set up in the "smartcity" realm, without its optional manufacturer and model
 * @when Importing a template holding both
 * @then Both are offered to add and selected, and the agent link of the model asks for its agent
 * @when Clearing the model, importing and saving the light
 * @then The import skips the parameter step
 * @and The light holds the manufacturer with the configuration items of the template, and no model
 */
test("should add the optional attributes of a template that stay selected", async ({
  page,
  manager,
  assetsPage,
  assetViewer,
}) => {
  await manager.setup("smartcity", { assets: [targetLight] });
  const id = manager.assets[0].id!;
  await assetsPage.gotoAssetId("smartcity", id, true);
  await selectTemplateFile(page, assetViewer, "optional.json", JSON.stringify(optionalLightTemplate));

  const dialog = page.getByRole("dialog");
  const optional = assetViewer.getConfigurationTemplateSection("Add optional attributes");
  for (const label of ["Brand", "Model number"]) {
    await expect(optional.getByRole("checkbox", { name: new RegExp(`^${label}`) })).toBeChecked();
  }
  await expect(dialog.getByRole("button", { name: "Next", exact: true })).toBeVisible();

  await optional.getByRole("checkbox", { name: /^Model number/ }).uncheck();
  await expect(dialog.getByRole("button", { name: "Next", exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  const saveButton = page.getByRole("button", { name: "Save" });
  await saveButton.click();
  await expect(saveButton).toBeDisabled();

  const { data: light } = await manager.api.AssetResource.get(id, await manager.adminConfig());
  expect(light.attributes!.manufacturer).toMatchObject({ type: "text", meta: { label: "Brand" } });
  expect(light.attributes!.model).toBeUndefined();
});

/**
 * @given A light to import into is set up in the "smartcity" realm, without its optional manufacturer and model
 * @when Importing a template holding both
 * @then Select all is checked
 * @when Clearing select all
 * @then Both are cleared
 * @when Selecting one of them
 * @then Select all shows that only some are selected
 * @when Checking select all
 * @then Both are selected again
 */
test("should select and clear all optional attributes at once", async ({ page, manager, assetsPage, assetViewer }) => {
  await manager.setup("smartcity", { assets: [targetLight] });
  await assetsPage.gotoAssetId("smartcity", manager.assets[0].id!, true);
  await selectTemplateFile(page, assetViewer, "optional.json", JSON.stringify(optionalLightTemplate));

  const optional = assetViewer.getConfigurationTemplateSection("Add optional attributes");
  const selectAll = optional.getByRole("checkbox", { name: "Select all" });
  const [brand, model] = ["Brand", "Model number"].map((label) =>
    optional.getByRole("checkbox", { name: new RegExp(`^${label}`) })
  );
  await expect(selectAll).toBeChecked();

  await selectAll.uncheck();
  await expect(brand).not.toBeChecked();
  await expect(model).not.toBeChecked();

  await brand.check();
  await expect(selectAll).toBeChecked({ indeterminate: true });

  await selectAll.check();
  await expect(brand).toBeChecked();
  await expect(model).toBeChecked();
});

/**
 * @given A light to import into is set up in the "smartcity" realm
 * @when Going back from what an import would do and cancelling it
 * @then The light has no unsaved changes
 */
test("should leave the draft unchanged when an import is cancelled", async ({
  page,
  manager,
  assetsPage,
  assetViewer,
}) => {
  await manager.setup("smartcity", { assets: [targetLight] });
  await assetsPage.gotoAssetId("smartcity", manager.assets[0].id!, true);
  await selectTemplateFile(page, assetViewer, "lights.json", JSON.stringify(lightTemplate));

  await page.getByRole("dialog").getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Select file" })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
});

/**
 * @given A light to import into is set up in the "smartcity" realm
 * @when Importing a file that does not hold JSON
 * @then The import is rejected with the reason
 */
test("should reject a file that is not a configuration template", async ({
  page,
  manager,
  assetsPage,
  assetViewer,
}) => {
  await manager.setup("smartcity", { assets: [targetLight] });
  await assetsPage.gotoAssetId("smartcity", manager.assets[0].id!, true);
  await selectTemplateFile(page, assetViewer, "notes.json", "not a template");

  await expect(page.getByText("The selected file does not hold valid JSON.")).toBeVisible();
});

/**
 * @given A light to import into is set up in the "smartcity" realm
 * @when Importing a template that shares no attribute with the light
 * @then The import is rejected with the reason
 * @when Going back
 * @then Another file can be selected and previewed
 */
test("should go back to the file selection from a template that cannot be imported", async ({
  page,
  manager,
  assetsPage,
  assetViewer,
}) => {
  await manager.setup("smartcity", { assets: [targetLight] });
  await assetsPage.gotoAssetId("smartcity", manager.assets[0].id!, true);
  await selectTemplateFile(page, assetViewer, "pumps.json", JSON.stringify(pumpTemplate));
  await expect(
    page.getByText("None of the attributes in the selected file can be imported into this asset.")
  ).toBeVisible();

  // A rejected file used to offer only Close, so another file meant starting the import over
  await page.getByRole("button", { name: "Back" }).click();
  await assetViewer.getConfigurationTemplateFileInput().setInputFiles({
    name: "lights.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(lightTemplate)),
  });
  await page.getByRole("dialog").getByRole("button", { name: "Next" }).click();

  const matched = assetViewer.getConfigurationTemplateSection("Matched attributes");
  await expect(assetViewer.getConfigurationTemplateAttribute(matched, "Dimmer")).toBeVisible();
});

/**
 * Continue from what an import would do to the parameters of its agent links.
 * @param page The page showing the import
 * @param assetViewer The asset viewer fixture
 */
async function continueToParameters(page: Page, assetViewer: AssetViewer) {
  const matched = assetViewer.getConfigurationTemplateSection("Matched attributes");
  await expect(assetViewer.getConfigurationTemplateAttribute(matched, "Power")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Next", exact: true }).click();
}

/**
 * Pick an agent for a parameter of the configuration template import.
 * @param parameter The parameter
 * @param agent The agent to pick
 */
async function pickAgent(parameter: Locator, agent: Asset) {
  await parameter.getByLabel("Agent ID").click();
  // A closing select still shows its options, so look them up in this parameter only
  await parameter.getByRole("option", { name: `${agent.name} (${agent.id})` }).click();
}

/**
 * @given A simulator agent and a light to import into are set up in the "smartcity" realm
 * @when Importing a template whose agent links point at two agents of another instance
 * @then An agent is asked for once per template agent, listing the attributes that share it
 * @and Import is blocked, as the template's agents do not exist here
 * @when Picking the simulator agent for both, importing and saving the light
 * @then Every agent link of the light points at the simulator agent
 */
test("should ask for an agent for each agent of the template", async ({ page, manager, assetsPage, assetViewer }) => {
  await manager.setup("smartcity", { assets: [agent, targetLight] });
  const simulator = manager.assets.find(({ type }) => type === agent.type)!;
  const light = manager.assets.find(({ name }) => name === targetLight.name)!;
  await assetsPage.gotoAssetId("smartcity", light.id!, true);
  await selectTemplateFile(page, assetViewer, "linked.json", JSON.stringify(linkedLightTemplate));
  await continueToParameters(page, assetViewer);

  const shared = assetViewer.getConfigurationTemplateParameter("Dimmer");
  const single = assetViewer.getConfigurationTemplateParameter("Power");
  await expect(shared).toContainText("White tone");
  await expect(single).not.toContainText("Dimmer");
  const importButton = page.getByRole("dialog").getByRole("button", { name: "Import", exact: true });
  for (const parameter of [shared, single]) {
    await expect(parameter.getByText("The template's agent does not exist here. Pick another one.")).toBeVisible();
  }
  await expect(importButton).toBeDisabled();

  await pickAgent(shared, simulator);
  await pickAgent(single, simulator);
  await expect(importButton).toBeEnabled();
  await importButton.click();
  const saveButton = page.getByRole("button", { name: "Save" });
  await saveButton.click();
  await expect(saveButton).toBeDisabled();

  const { data: saved } = await manager.api.AssetResource.get(light.id!, await manager.adminConfig());
  for (const name of ["brightness", "colourTemperature", "onOff"]) {
    expect(saved.attributes![name].meta!.agentLink).toMatchObject({ type: "SimulatorAgentLink", id: simulator.id });
  }
});

/**
 * @given A simulator agent and a light without its optional manufacturer and model are set up in the "smartcity" realm
 * @when Importing a template holding both, clearing the manufacturer and continuing to the parameters
 * @then An agent is asked for the model
 * @when Going back
 * @then The manufacturer is still cleared and the model still selected
 * @when Continuing again, picking the simulator agent, importing and saving the light
 * @then The light holds the model with an agent link to the simulator agent, and no manufacturer
 */
test("should ask for the agent of an added optional attribute", async ({ page, manager, assetsPage, assetViewer }) => {
  await manager.setup("smartcity", { assets: [agent, targetLight] });
  const simulator = manager.assets.find(({ type }) => type === agent.type)!;
  const light = manager.assets.find(({ name }) => name === targetLight.name)!;
  await assetsPage.gotoAssetId("smartcity", light.id!, true);
  await selectTemplateFile(page, assetViewer, "optional.json", JSON.stringify(optionalLightTemplate));

  const dialog = page.getByRole("dialog");
  const nextButton = dialog.getByRole("button", { name: "Next", exact: true });
  const optional = assetViewer.getConfigurationTemplateSection("Add optional attributes");
  const brand = optional.getByRole("checkbox", { name: /^Brand/ });
  await brand.uncheck();
  await nextButton.click();

  const parameter = assetViewer.getConfigurationTemplateParameter("Model number");
  await expect(parameter.getByText("The template's agent does not exist here. Pick another one.")).toBeVisible();
  // The previous step has a Back button too while it closes
  await expect(optional).toHaveCount(0);
  await dialog.getByRole("button", { name: "Back", exact: true }).click();
  await expect(parameter).toHaveCount(0);
  await expect(brand).not.toBeChecked();
  await expect(optional.getByRole("checkbox", { name: /^Model number/ })).toBeChecked();

  await nextButton.click();
  await pickAgent(parameter, simulator);
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  const saveButton = page.getByRole("button", { name: "Save" });
  await saveButton.click();
  await expect(saveButton).toBeDisabled();

  const { data: saved } = await manager.api.AssetResource.get(light.id!, await manager.adminConfig());
  expect(saved.attributes!.model).toMatchObject({
    type: "text",
    meta: { label: "Model number", agentLink: { type: "SimulatorAgentLink", id: simulator.id } },
  });
  expect(saved.attributes!.manufacturer).toBeUndefined();
});

/**
 * @given A light to import into is set up in the "smartcity" realm, without a simulator agent
 * @when Importing a template with simulator agent links
 * @then Import is blocked, saying that an agent of the link type is needed
 * @when A simulator agent is added elsewhere
 * @then It can be picked and the template imported
 */
test("should block import until an agent of the link type exists", async ({
  page,
  manager,
  assetsPage,
  assetViewer,
}) => {
  await manager.setup("smartcity", { assets: [targetLight] });
  await assetsPage.gotoAssetId("smartcity", manager.assets[0].id!, true);
  await selectTemplateFile(page, assetViewer, "linked.json", JSON.stringify(linkedLightTemplate));
  await continueToParameters(page, assetViewer);

  const parameters = [
    assetViewer.getConfigurationTemplateParameter("Dimmer"),
    assetViewer.getConfigurationTemplateParameter("Power"),
  ];
  const importButton = page.getByRole("dialog").getByRole("button", { name: "Import", exact: true });
  for (const parameter of parameters) {
    await expect(parameter.getByText(/^There is no agent for a .+ yet/)).toBeVisible();
  }
  await expect(importButton).toBeDisabled();

  await manager.setup("smartcity", { assets: [agent] });
  const simulator = manager.assets.find(({ type }) => type === agent.type)!;
  for (const parameter of parameters) {
    await expect(parameter.getByText(/^There is no agent for a .+ yet/)).toHaveCount(0);
    await pickAgent(parameter, simulator);
  }
  await expect(importButton).toBeEnabled();
});

/**
 * @given An agent is set up in the "smartcity" realm
 * @when Opening the agent in modify mode
 * @then Import and export are not offered
 */
test("should not offer import and export on agents", async ({ page, manager, assetsPage }) => {
  await manager.setup("smartcity", { assets: [agent] });
  await assetsPage.gotoAssetId("smartcity", manager.assets[0].id!, true);

  await expect(page.getByRole("button", { name: "Save" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Import", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Export", exact: true })).toHaveCount(0);
});

/**
 * @given Logged in to the "smartcity" realm in modify mode
 * @when Adding an asset without saving it
 * @then Import is disabled until the asset is saved
 */
test("should disable import on an asset that is not saved yet", async ({ page, manager, assetsPage }) => {
  await page.goto(`${manager.getAppUrl("smartcity")}#/assets/true`);
  await assetsPage.addAsset("Weather Asset", "Unsaved weather");

  const importButton = page.getByRole("button", { name: "Import", exact: true });
  // Import used to be enabled here and fail with a generic error, as an import is checked against the stored asset
  await expect(importButton).toBeDisabled();
  await expect(importButton).toHaveAttribute("title", "Save the asset before importing");
});
