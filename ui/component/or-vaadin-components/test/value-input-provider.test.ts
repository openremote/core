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

ct("should conceal a secret text value and write back the edited value", async ({ mount }) => {
  const values: unknown[] = [];
  const component = await mount(ValueInputProviderHarness, {
    props: { valueType: "text", secret: true, value: "s3cret" },
    on: { "value-change": (value: unknown) => values.push(value) },
  });

  const input = component.getByLabel("Attribute");
  await expect(input).toHaveCSS("-webkit-text-security", "disc");
  await expect(input).toHaveValue("s3cret");
  await input.fill("rotated");
  await input.press("Enter");

  // Like a text field, the change event reports the value locally and the submit event sends it.
  await expect.poll(() => values.at(-1)).toBe("rotated");
});

ct("should keep a multiline secret in a text area so its line breaks survive", async ({ mount }) => {
  const component = await mount(ValueInputProviderHarness, {
    props: { valueType: "text", secret: true, multiline: true, value: "line 1\nline 2" },
  });

  await expect(component.getByRole("textbox", { name: "Attribute" })).toHaveValue("line 1\nline 2");
});

ct("should keep the value when the secret meta item is added or removed", async ({ mount }) => {
  const component = await mount(ValueInputProviderHarness, {
    props: { valueType: "text", value: "s3cret" },
  });
  const input = component.getByLabel("Attribute");

  // Each change renders a different Vaadin element, which must get the unchanged value again.
  await component.update({ props: { secret: true } });
  await expect(input).toHaveCSS("-webkit-text-security", "disc");
  await expect(input).toHaveValue("s3cret");
  await component.update({ props: { secret: false } });
  await expect(input).toHaveValue("s3cret");
});

ct("should keep a secret out of the browser's password handling", async ({ mount }) => {
  const component = await mount(ValueInputProviderHarness, {
    props: { valueType: "text", secret: true, value: "s3cret" },
  });
  const input = component.getByLabel("Attribute");

  // A password input would be treated as a login field, so the value is only concealed with CSS.
  await expect(input).toHaveAttribute("type", "text");
  await expect(input).toHaveAttribute("autocomplete", "off");
  await expect(input).toHaveAttribute("spellcheck", "false");
  await expect(input).toHaveAttribute("autocorrect", "off");

  await component.getByRole("button", { name: "Show password" }).click();
  await expect(input).toHaveCSS("-webkit-text-security", "none");
  await expect(input).toHaveAttribute("type", "text");
  await expect(input).toHaveValue("s3cret");
});

ct("should never create the input of a secret as a password input", async ({ mount, page }) => {
  const component = await mount(ValueInputProviderHarness, {
    props: { valueType: "text", value: "s3cret" },
  });

  // Chrome and Firefox keep treating an input that was ever a password input as one, so the final type is not enough.
  // Every password type given to an input is counted before the secret field is rendered.
  await page.evaluate(() => {
    const counter = window as unknown as { passwordTypes: number };
    counter.passwordTypes = 0;
    const setAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name: string, value: string) {
      if (this instanceof HTMLInputElement && name.toLowerCase() === "type" && value === "password") {
        counter.passwordTypes++;
      }
      setAttribute.call(this, name, value);
    };
    const type = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "type")!;
    Object.defineProperty(HTMLInputElement.prototype, "type", {
      ...type,
      get() {
        return type.get!.call(this);
      },
      set(value: string) {
        if (value === "password") {
          counter.passwordTypes++;
        }
        type.set!.call(this, value);
      },
    });
  });
  await component.update({ props: { secret: true } });

  const input = component.getByLabel("Attribute");
  await expect(input).toHaveCSS("-webkit-text-security", "disc");
  // Revealing and hiding the value switches the type of the field itself, which must not reach the input
  const reveal = component.getByRole("button", { name: "Show password" });
  await reveal.click();
  await expect(input).toHaveCSS("-webkit-text-security", "none");
  await reveal.click();
  await expect(input).toHaveCSS("-webkit-text-security", "disc");
  expect(await page.evaluate(() => (window as unknown as { passwordTypes: number }).passwordTypes)).toBe(0);
});

ct("should ask password manager extensions to skip a secret", async ({ mount }) => {
  const component = await mount(ValueInputProviderHarness, {
    props: { valueType: "text", secret: true, value: "s3cret" },
  });
  const input = component.getByLabel("Attribute");

  // Extensions such as 1Password and Bitwarden ignore autocomplete="off" and look for their own attribute instead.
  await expect(input).toHaveAttribute("data-1p-ignore", "true");
  await expect(input).toHaveAttribute("data-lpignore", "true");
  await expect(input).toHaveAttribute("data-bwignore", "true");
  await expect(input).toHaveAttribute("data-form-type", "other");
  await expect(input).toHaveAttribute("data-protonpass-ignore", "true");
});

ct("should not report an unchanged secret as an edit when the field loses focus", async ({ mount, page }) => {
  const values: unknown[] = [];
  const component = await mount(ValueInputProviderHarness, {
    props: { valueType: "text", secret: true, value: "s3cret" },
    on: { "value-change": (value: unknown) => values.push(value) },
  });
  const input = component.getByLabel("Attribute");

  await input.focus();
  await input.blur();
  await component.getByRole("button", { name: "Show password" }).click();
  await page.mouse.click(0, 0);
  await expect(input).toHaveCSS("-webkit-text-security", "disc");

  // An edit is still reported when the field loses focus.
  await input.fill("rotated");
  await input.blur();
  await expect.poll(() => values).toEqual(["rotated"]);
});

ct("should conceal a secret of a string value type without its own input type", async ({ mount }) => {
  const component = await mount(ValueInputProviderHarness, {
    props: { valueType: "HTTP_URL", secret: true, value: "https://user:pass@example.com" },
  });

  await expect(component.getByLabel("Attribute")).toHaveCSS("-webkit-text-security", "disc");
});
