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
import { KeyboardFixture } from "./fixtures/keyboard-content.js";

ct.beforeEach(async ({ shared }) => {
  await shared.locales();
});

for (const name of ["Name", "Notes"]) {
  ct(`should delete text when pressing Delete in the ${name} field`, async ({ mount, page }) => {
    const builder = await mount(KeyboardFixture);
    await expect(builder.getByText("Widget selected")).toBeVisible();

    const field = builder.getByRole("textbox", { name });
    await field.focus();
    await page.keyboard.press("Home");
    await page.keyboard.press("Delete");

    // The key press used to be prevented, and opened the dialog to delete the widget instead
    await expect(field).toHaveValue("ine Chart");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
  });
}

ct("should ask to delete the selected widget when pressing Delete outside a text field", async ({ mount, page }) => {
  const builder = await mount(KeyboardFixture);
  await expect(builder.getByText("Widget selected")).toBeVisible();

  await builder.getByRole("checkbox", { name: "Show legend" }).focus();
  await page.keyboard.press("Delete");
  await expect(page.getByRole("alertdialog")).toHaveCount(1);

  await page.getByRole("button", { name: "Delete" }).click();
  await expect(builder.getByText("No widget selected")).toBeVisible();
});

ct("should open a single dialog when pressing Delete repeatedly", async ({ mount, page }) => {
  const builder = await mount(KeyboardFixture);
  await expect(builder.getByText("Widget selected")).toBeVisible();

  await page.keyboard.press("Delete");
  await expect(page.getByRole("button", { name: "Cancel" })).toBeVisible();
  await page.keyboard.press("Delete");
  await page.keyboard.press("Delete");
  // Every key press used to open another dialog on top of the previous one
  await expect(page.getByRole("alertdialog")).toHaveCount(1);

  // The dialog can be opened again after it has been closed
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await page.keyboard.press("Delete");
  await expect(page.getByRole("alertdialog")).toHaveCount(1);
});
