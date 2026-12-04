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
import { ct, expect } from "./fixtures";
import { OrJSONForms, StandardRenderers } from "@openremote/or-json-forms";
import { schemas } from "./fixtures/schemas";
import { literalPropertiesData, literalPropertiesSchema } from "./fixtures/data/literal-properties";
import {
  bracketedConverterData,
  writeValueConverterData,
  writeValueConverterSchema,
} from "./fixtures/data/write-value-converter";

const typeValueMap = new Map()
  .set("array", [])
  .set("boolean", false)
  .set("object", {})
  .set("number", 0)
  .set("integer", 0)
  .set("string", "");

ct.beforeEach(async ({ shared }) => {
  await shared.fonts();
  await shared.locales();
});

for (const schema of schemas) {
  ct(`Should render form for: ${schema.title}`, async ({ mount, jsonForms }) => {
    const component = await mount(OrJSONForms, {
      props: {
        uischema: { type: "Control", scope: "#" } as any,
        schema,
        data: typeValueMap.get(schema.type),
        renderers: StandardRenderers,
        readonly: false,
        label: schema.title,
        required: false,
      },
      on: {},
    });
    await jsonForms.trackData(component);
    await jsonForms.walkForm(component, schema);

    await expect(jsonForms.getData(component)).resolves.toEqual(schema["or:test:expected"]);
    // Only an array or an object carries the header that opens the JSON editor
    if (schema.type === "array" || schema.type === "object") {
      await expect(jsonForms.getEditorJson(component)).resolves.toEqual(schema["or:test:expected"]);
    }
    await expect(jsonForms.getValidity(component)).resolves.toBeTruthy();
  });
}

ct("should display and edit literal keys in the write value converter", async ({ mount, jsonForms }) => {
  const schema = writeValueConverterSchema;
  const data = writeValueConverterData;
  const component = await mount(OrJSONForms, {
    props: {
      uischema: { type: "Control", scope: "#/properties/writeValueConverter" },
      schema,
      data,
      renderers: StandardRenderers,
    },
  });
  await jsonForms.trackData(component);
  await component.locator("or-collapsible-panel").click();

  const firstValue = jsonForms.getMapValueInput(component, "29.5");
  const secondValue = jsonForms.getMapValueInput(component, "30.0");

  // JSON Forms used to split these keys at the dot and display blank values.
  await expect(firstValue).toHaveValue("237");
  await expect(secondValue).toHaveValue("241");

  await firstValue.fill("238");
  await firstValue.blur();
  // Editing used to create a nested "29" entry instead of updating "29.5".
  await expect(jsonForms.getData(component)).resolves.toEqual({ writeValueConverter: { "29.5": 238, "30.0": 241 } });
  await expect(secondValue).toHaveValue("241");
});

ct("should display and edit map keys with brackets", async ({ mount, jsonForms }) => {
  const schema = writeValueConverterSchema;
  const data = bracketedConverterData;
  const component = await mount(OrJSONForms, {
    props: {
      uischema: { type: "Control", scope: "#/properties/writeValueConverter" },
      schema,
      data,
      renderers: StandardRenderers,
    },
  });
  await jsonForms.trackData(component);
  await component.locator("or-collapsible-panel").click();

  // A leading bracket used to attach to the parent path and leave the field blank.
  const indexValue = jsonForms.getMapValueInput(component, "[0]");
  await expect(indexValue).toHaveValue("51");
  await indexValue.fill("52");
  await indexValue.blur();
  await expect(jsonForms.getData(component)).resolves.toEqual({
    writeValueConverter: { "[0]": 52, "sensor[0]": 61, ordinary: 71 },
  });

  // A bracket after the name used to create an array under "sensor" on edit.
  const sensorValue = jsonForms.getMapValueInput(component, "sensor[0]");
  await expect(sensorValue).toHaveValue("61");
  await sensorValue.fill("62");
  await sensorValue.blur();
  await expect(jsonForms.getData(component)).resolves.toEqual({
    writeValueConverter: { "[0]": 52, "sensor[0]": 62, ordinary: 71 },
  });
});

ct("should edit and add schema properties with dots in their names", async ({ mount, page, jsonForms }) => {
  const schema = literalPropertiesSchema;
  const data = literalPropertiesData;
  const component = await mount(OrJSONForms, {
    props: { uischema: { type: "Control", scope: "#" }, schema, data, renderers: StandardRenderers },
  });
  await jsonForms.trackData(component);
  await component.locator("or-collapsible-panel").click();

  const sensorId = component.getByRole("spinbutton", { name: "Sensor ID" });
  // The existing optional property used to be hidden because the renderer looked for a nested value.
  await expect(sensorId).toHaveValue("237");
  await sensorId.fill("238");
  await sensorId.blur();
  await expect(jsonForms.getData(component)).resolves.toEqual({ "sensor.id": 238 });

  await component.getByRole("button", { name: "Add Parameter" }).click();
  const dialog = page.locator("or-vaadin-dialog[opened]");
  await dialog.getByRole("option", { name: "Sensor name", exact: true }).click();
  await dialog.getByRole("button", { name: "Add", exact: true }).click();

  // The dialog used to create "name" instead of the full schema property name.
  await expect(jsonForms.getData(component)).resolves.toEqual({ "sensor.id": 238, "sensor.name": "" });
  await expect(component.getByRole("textbox", { name: "Sensor name" })).toHaveValue("");
});
