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
import { writeValueConverterData, writeValueConverterSchema } from "./fixtures/data/write-value-converter";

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

ct("should display and edit literal keys in the write value converter", async ({ mount, page, jsonForms }) => {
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

  const valueInput = (key: string) =>
    component
      .locator(".row")
      .filter({ has: page.locator(`or-vaadin-text-field[value="${key}"]`) })
      .locator("or-vaadin-input")
      .getByRole("textbox");
  const firstValue = valueInput("29.5");
  const secondValue = valueInput("30.0");

  // JSON Forms used to split these keys at the dot and display blank values.
  await expect(firstValue).toHaveValue("237");
  await expect(secondValue).toHaveValue("241");

  await firstValue.fill("238");
  await firstValue.blur();
  // Editing used to create a nested "29" entry instead of updating "29.5".
  await expect(jsonForms.getData(component)).resolves.toEqual({ writeValueConverter: { "29.5": 238, "30.0": 241 } });
  await expect(secondValue).toHaveValue("241");
});
