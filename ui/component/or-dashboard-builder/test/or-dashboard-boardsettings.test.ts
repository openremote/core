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
import { ct, expect, type SharedComponentTestFixtures } from "@openremote/test";
import { ScalingPresetFixture } from "./fixtures/boardsettings-content.js";

type ScalingPresetLabel = {
  elements: string[];
  labelText: string;
  boldText: string | null;
};

// Breaks out of the "On a {{size}} screen my board should:" sentence to add an <img> to the panel.
const MARKUP = '<img src=x onerror="window.__ordashboardxss=true">';

type Mount = SharedComponentTestFixtures["mount"];
async function inspectScalingPreset(mount: Mount, displayName: string): Promise<ScalingPresetLabel> {
  const fixture = await mount(ScalingPresetFixture);
  return fixture.evaluate(
    (element, name) =>
      (
        element as HTMLElement & {
          inspectScalingPreset(displayName: string): ScalingPresetLabel;
        }
      ).inspectScalingPreset(name),
    displayName
  );
}

// Loads the real translations so the sentence holds its {{size}} placeholder, the spot the preset
// name is substituted into.
ct.beforeEach(async ({ shared }) => {
  await shared.locales();
});

ct("should render a scaling preset display name as text", async ({ mount }) => {
  const result = await inspectScalingPreset(mount, MARKUP);
  expect(result.elements).toEqual(["b"]);
  expect(result.boldText).toBe(MARKUP);
  expect(result.labelText).toBe(`On a ${MARKUP} screen my board should:`);
});

ct("should keep a plain display name in the bold label", async ({ mount }) => {
  const result = await inspectScalingPreset(mount, "Large");
  expect(result.elements).toEqual(["b"]);
  expect(result.boldText).toBe("Large");
  expect(result.labelText).toBe("On a Large screen my board should:");
});
