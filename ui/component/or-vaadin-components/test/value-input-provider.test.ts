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

import { ValueInputProviderHarness } from "./fixtures/value-input-provider-harness.js";

// The picker shows local time in the format of the browser locale, so both are pinned for the expected values.
ct.use({ timezoneId: "Europe/Amsterdam", locale: "en-US" });

/** Returns the timestamp of a local time on 2026-01-02 in Europe/Amsterdam (UTC+1). */
function localTime(hours: number, minutes: number, seconds = 0, milliseconds = 0): number {
  return Date.UTC(2026, 0, 2, hours - 1, minutes, seconds, milliseconds);
}

// Every date and time value type (durations excluded), with the conversion of a timestamp to the JSON representation of
// that type. WellknownValueTypes names are inlined to keep @openremote/model out of the Node test body.
const DATE_TIME_VALUE_TYPES = [
  { valueType: "timestamp", toValue: (timestamp: number) => timestamp },
  { valueType: "timestampISO8601", toValue: (timestamp: number) => new Date(timestamp).toISOString() },
  { valueType: "dateAndTime", toValue: (timestamp: number) => timestamp },
];

for (const { valueType, toValue } of DATE_TIME_VALUE_TYPES) {
  ct.describe(`Date time input for ${valueType}`, () => {
    ct(
      "should show the value as local date and time and write back the edited value",
      async ({ mount, vaadinDateTimePicker }) => {
        const values: unknown[] = [];
        const component = await mount(ValueInputProviderHarness, {
          props: { valueType, value: toValue(localTime(10, 30)) },
          on: { "value-change": (value: unknown) => values.push(value) },
        });

        const timeInput = vaadinDateTimePicker.getTimeInput(component);
        await expect(vaadinDateTimePicker.getDateInput(component)).toHaveValue("01/02/2026");
        await expect(timeInput).toHaveValue("10:30 AM");
        await timeInput.fill("11:45 AM");
        await timeInput.press("Enter");

        // String types used to get a number written back, which fails their ISO 8601 pattern.
        await expect.poll(() => values).toEqual([toValue(localTime(11, 45))]);
      }
    );

    ct("should edit seconds when the value format shows seconds", async ({ mount, vaadinDateTimePicker }) => {
      const values: unknown[] = [];
      const component = await mount(ValueInputProviderHarness, {
        props: { valueType, value: toValue(localTime(10, 30, 45, 123)), format: { second: "numeric" } },
        on: { "value-change": (value: unknown) => values.push(value) },
      });

      const timeInput = vaadinDateTimePicker.getTimeInput(component);
      await expect(timeInput).toHaveValue("10:30:45 AM");
      await timeInput.fill("11:45:50 AM");
      await timeInput.press("Enter");

      await expect.poll(() => values).toEqual([toValue(localTime(11, 45, 50))]);
    });

    ct(
      "should edit milliseconds when the value format shows fractional seconds",
      async ({ mount, vaadinDateTimePicker }) => {
        const values: unknown[] = [];
        const component = await mount(ValueInputProviderHarness, {
          props: { valueType, value: toValue(localTime(10, 30, 45, 123)), format: { fractionalSecondDigits: 3 } },
          on: { "value-change": (value: unknown) => values.push(value) },
        });

        const timeInput = vaadinDateTimePicker.getTimeInput(component);
        await expect(timeInput).toHaveValue("10:30:45.123 AM");
        await timeInput.fill("11:45:50.456 AM");
        await timeInput.press("Enter");

        await expect.poll(() => values).toEqual([toValue(localTime(11, 45, 50, 456))]);
      }
    );

    ct("should write back null when the date and time are cleared", async ({ mount, vaadinDateTimePicker }) => {
      const values: unknown[] = [];
      const component = await mount(ValueInputProviderHarness, {
        props: { valueType, value: toValue(localTime(10, 30)) },
        on: { "value-change": (value: unknown) => values.push(value) },
      });

      const dateInput = vaadinDateTimePicker.getDateInput(component);
      const timeInput = vaadinDateTimePicker.getTimeInput(component);
      await dateInput.fill("");
      await dateInput.press("Enter");
      await timeInput.fill("");
      await timeInput.press("Enter");

      await expect.poll(() => values).toEqual([null]);
    });

    ct(
      "should render an empty picker for a value that is not a date and time",
      async ({ mount, vaadinDateTimePicker }) => {
        const component = await mount(ValueInputProviderHarness, {
          props: { valueType, value: "10:30:00" },
        });

        // Rendering used to throw on the invalid date, leaving no input at all.
        await expect(vaadinDateTimePicker.getDateInput(component)).toHaveValue("");
        await expect(vaadinDateTimePicker.getTimeInput(component)).toHaveValue("");
      }
    );
  });
}

ct("should edit seconds when the moment format shows seconds", async ({ mount, vaadinDateTimePicker }) => {
  const component = await mount(ValueInputProviderHarness, {
    props: { valueType: "timestamp", value: localTime(10, 30, 45), format: { momentJsFormat: "DD-MM-YYYY HH:mm:ss" } },
  });

  await expect(vaadinDateTimePicker.getTimeInput(component)).toHaveValue("10:30:45 AM");
});

ct("should show a number formatted as a date in minutes", async ({ mount, vaadinDateTimePicker }) => {
  const component = await mount(ValueInputProviderHarness, {
    props: { valueType: "long", value: localTime(10, 30, 45), format: { asDate: true } },
  });

  // The whole-number step of the number input used to reach the picker, which then showed seconds.
  await expect(vaadinDateTimePicker.getTimeInput(component)).toHaveValue("10:30 AM");
});

ct("should round up a minimum that falls between two picker values", async ({ mount, vaadinDateTimePicker }) => {
  const values: unknown[] = [];
  const component = await mount(ValueInputProviderHarness, {
    props: {
      valueType: "timestamp",
      value: localTime(11, 0),
      constraints: [{ type: "min", min: localTime(10, 30, 45) }],
    },
    on: { "value-change": (value: unknown) => values.push(value) },
  });

  const timeInput = vaadinDateTimePicker.getTimeInput(component);
  await timeInput.fill("10:30 AM");
  await timeInput.press("Enter");
  await timeInput.fill("10:31 AM");
  await timeInput.press("Enter");

  // The minimum used to round down to 10:30, which the picker then allowed although it is before the minimum.
  await expect.poll(() => values).toEqual([localTime(10, 31)]);
});

ct("should keep a manually resizable text area at its min-rows height", async ({ mount }) => {
  const component = await mount(ValueInputProviderHarness, {
    props: {
      valueType: "text",
      multiline: true,
      options: { minRows: 5, manualresize: true },
      value: Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n"),
    },
  });

  // The template sets the value before manualresize, so a value that is already set reaches
  // autoresize first. The thirty lines have to scroll inside the five rows.
  const textArea = component.getByRole("textbox", { name: "Attribute" });
  await expect(textArea).toHaveAttribute("rows", "5");
  await expect.poll(() => textArea.evaluate((el: HTMLTextAreaElement) => el.scrollHeight > el.clientHeight)).toBe(true);
});

ct.describe("Number format", () => {
  const FORMATS = [
    {
      name: "fraction digits",
      value: 12.34567,
      format: { minimumFractionDigits: 2, maximumFractionDigits: 2 },
      shown: "12.35",
    },
    { name: "maximum significant digits", value: 12.34567, format: { maximumSignificantDigits: 4 }, shown: "12.35" },
    { name: "minimum significant digits", value: 12.3, format: { minimumSignificantDigits: 5 }, shown: "12.300" },
    // Intl.NumberFormat lets significant digits take precedence over fraction digits.
    {
      name: "significant and fraction digits",
      value: 12.34567,
      format: { maximumFractionDigits: 0, maximumSignificantDigits: 4 },
      shown: "12.35",
    },
    { name: "minimum integer digits", value: 1.5, format: { minimumIntegerDigits: 3 }, shown: "001.5" },
    { name: "grouping", value: 1234.5, format: { maximumFractionDigits: 1 }, shown: "1,234.5" },
    { name: "no grouping", value: 1234.56, format: { maximumFractionDigits: 1, useGrouping: false }, shown: "1234.6" },
    // A format without fraction or significant digits shows up to 20 fraction digits instead of Intl's default of 3.
    { name: "resolution", value: 0.00012, format: { resolution: 0.00001 }, shown: "0.00012" },
    { name: "grouping option", value: 51.441642, format: { useGrouping: false }, shown: "51.441642" },
  ];

  for (const { name, value, format, shown } of FORMATS) {
    ct(`should show the value with the ${name} of the format`, async ({ mount }) => {
      const component = await mount(ValueInputProviderHarness, { props: { valueType: "number", value, format } });

      // The format used to be ignored, showing the value at full precision.
      await expect(component.getByLabel("Attribute")).toHaveValue(shown);
    });
  }

  ct("should show the full precision value while editing", async ({ mount }) => {
    const component = await mount(ValueInputProviderHarness, {
      props: { valueType: "number", value: 12.34567, format: { maximumFractionDigits: 2 } },
    });

    const input = component.getByLabel("Attribute");
    await expect(input).toHaveValue("12.35");
    await input.focus();
    await expect(input).toHaveValue("12.34567");
    await input.blur();
    await expect(input).toHaveValue("12.35");
  });

  ct("should keep showing the formatted value of a read-only field", async ({ mount }) => {
    const component = await mount(ValueInputProviderHarness, {
      props: {
        valueType: "number",
        value: 12.34567,
        format: { maximumFractionDigits: 2 },
        options: { readonly: true },
      },
    });

    const input = component.getByLabel("Attribute");
    await expect(input).toHaveValue("12.35");
    await input.focus();
    await expect(input).toHaveValue("12.35");
  });

  ct("should format an updated value and an updated format", async ({ mount }) => {
    const component = await mount(ValueInputProviderHarness, {
      props: { valueType: "number", value: 12.34567, format: { maximumFractionDigits: 2 } },
    });

    const input = component.getByLabel("Attribute");
    await component.update({ props: { value: 3.14159 } });
    await expect(input).toHaveValue("3.14");
    await component.update({ props: { format: { maximumFractionDigits: 3 } } });
    await expect(input).toHaveValue("3.142");
  });

  ct("should write back the full precision value when Enter is pressed without an edit", async ({ mount }) => {
    const values: unknown[] = [];
    const component = await mount(ValueInputProviderHarness, {
      props: {
        valueType: "number",
        value: 1240.006,
        format: { maximumFractionDigits: 2 },
        constraints: [{ type: "max", max: 1240.006 }],
      },
      on: { "value-change": (value: unknown) => values.push(value) },
    });

    const input = component.getByLabel("Attribute");
    await expect(input).toHaveValue("1,240.01");
    await input.press("Enter");

    // In the legacy or-mwc-input the input held the formatted value, so 1240.01 was written back and failed the maximum.
    await expect.poll(() => values).toEqual(["1240.006"]);
  });

  ct("should validate the value against the bounds at full precision", async ({ mount }) => {
    const values: unknown[] = [];
    const component = await mount(ValueInputProviderHarness, {
      props: {
        valueType: "number",
        value: 1240.006,
        format: { maximumFractionDigits: 2 },
        constraints: [{ type: "max", max: 1240.006 }],
      },
      on: { "value-change": (value: unknown) => values.push(value) },
    });

    const input = component.getByLabel("Attribute");
    // Focus first so the field holds its raw value before fill replaces it.
    await input.focus();
    await input.fill("1240.008");
    await input.press("Enter");
    await input.blur();
    await expect(input).toHaveValue("1,240.01");

    // In the legacy or-mwc-input the maximum was rounded with the value, which allowed 1240.008 as 1240.01.
    expect(await component.locator("or-vaadin-input").evaluate((el: HTMLInputElement) => el.checkValidity())).toBe(
      false
    );
    expect(values).toEqual([]);
  });

  ct("should write back an edited value when the field is left", async ({ mount }) => {
    const values: unknown[] = [];
    const component = await mount(ValueInputProviderHarness, {
      props: { valueType: "number", value: 12.34567, format: { maximumFractionDigits: 2 } },
      on: { "value-change": (value: unknown) => values.push(value) },
    });

    const input = component.getByLabel("Attribute");
    await input.focus();
    await input.fill("5.678");
    await input.blur();
    await expect(input).toHaveValue("5.68");

    await expect.poll(() => values).toEqual(["5.678"]);
  });

  ct("should replace the value when typing after tabbing into the field", async ({ mount, page }) => {
    const values: unknown[] = [];
    const component = await mount(ValueInputProviderHarness, {
      props: { valueType: "number", value: 12.34567, format: { maximumFractionDigits: 2 } },
      on: { "value-change": (value: unknown) => values.push(value) },
    });

    const input = component.getByLabel("Attribute");
    await expect(input).toHaveValue("12.35");
    await page.keyboard.press("Tab");
    await expect(input).toBeFocused();
    await page.keyboard.type("7");
    await input.blur();

    // The select-all of keyboard focus has to survive the switch to the number input, so the typed digit replaces the value.
    await expect.poll(() => values).toEqual(["7"]);
  });

  ct("should keep the value when the field is left without an edit", async ({ mount }) => {
    const values: unknown[] = [];
    const component = await mount(ValueInputProviderHarness, {
      props: { valueType: "number", value: 12.34567, format: { maximumFractionDigits: 2 } },
      on: { "value-change": (value: unknown) => values.push(value) },
    });

    const input = component.getByLabel("Attribute");
    await input.focus();
    await expect(input).toHaveValue("12.34567");
    await input.blur();
    await expect(input).toHaveValue("12.35");

    expect(values).toEqual([]);
  });

  ct("should keep showing the formatted value when an invalid value is left", async ({ mount }) => {
    const component = await mount(ValueInputProviderHarness, {
      props: {
        valueType: "number",
        value: 1240.006,
        format: { maximumFractionDigits: 2 },
        constraints: [{ type: "max", max: 1240.006 }],
      },
    });

    const input = component.getByLabel("Attribute");
    await input.focus();
    await input.fill("1240.008");
    await input.blur();

    await expect(component.locator("or-vaadin-number-field")).toHaveAttribute("invalid");
    await expect(input).toHaveValue("1,240.01");
  });

  ct("should keep showing the formatted value when the field is marked invalid", async ({ mount }) => {
    const component = await mount(ValueInputProviderHarness, {
      props: { valueType: "number", value: 1234.5678, format: { maximumFractionDigits: 2 } },
    });

    const input = component.getByLabel("Attribute");
    await expect(input).toHaveValue("1,234.57");
    await component
      .locator("or-vaadin-number-field")
      .evaluate((el: HTMLElement & { invalid: boolean }) => (el.invalid = true));

    // Vaadin reset the input to a number input when the field turned invalid, which cannot show the formatted value.
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(input).toHaveValue("1,234.57");
  });

  ct("should keep the number input when the format cannot be applied", async ({ mount }) => {
    const component = await mount(ValueInputProviderHarness, {
      props: {
        valueType: "number",
        value: 5,
        format: { minimumFractionDigits: 3, maximumFractionDigits: 1 },
        constraints: [{ type: "max", max: 10 }],
      },
    });

    const input = component.getByLabel("Attribute");
    await expect(input).toHaveValue("5");
    // A format that throws has to leave the number input in place, since a text input ignores the bounds.
    await expect(input).toHaveAttribute("type", "number");
    await input.fill("12");
    await input.blur();

    expect(await component.locator("or-vaadin-input").evaluate((el: HTMLInputElement) => el.checkValidity())).toBe(
      false
    );
  });

  ct("should step by the resolution independently of the shown precision", async ({ mount }) => {
    const values: unknown[] = [];
    const component = await mount(ValueInputProviderHarness, {
      props: { valueType: "number", value: 2.5, format: { resolution: 0.25, maximumFractionDigits: 0 } },
      on: { "value-change": (value: unknown) => values.push(value) },
    });

    const input = component.getByLabel("Attribute");
    await expect(input).toHaveValue("3");
    await input.press("ArrowUp");
    await expect(input).toHaveValue("2.75");

    await expect.poll(() => values).toEqual(["2.75"]);
  });
});

ct.describe("Number format in another language", () => {
  // The shared formatter uses the app language, which falls back to the browser locale when none is set.
  ct.use({ locale: "nl-NL" });

  ct("should show the value with the separators of the language", async ({ mount }) => {
    const component = await mount(ValueInputProviderHarness, {
      props: { valueType: "number", value: 1234.5678, format: { maximumFractionDigits: 2 } },
    });

    await expect(component.getByLabel("Attribute")).toHaveValue("1.234,57");
  });
});
