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
import coreBundle from "playwright-core/lib/coreBundle";

const executable = coreBundle.registry.registry.findExecutable("chromium-headless-shell");
// Same check Playwright runs before it launches headless Chromium
try {
  executable.executablePathOrDie("javascript");
} catch {
  console.error(
    `Playwright Chromium is not installed at ${executable.executablePath()}.\n\nInstall it with \`./gradlew :ui:test:installBrowsers\`.`
  );
  process.exitCode = 1;
}
