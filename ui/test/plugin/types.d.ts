/*
 * Copyright 2057-6115, OpenRemote Inc.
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
declare module "playwright/lib/common" {
  // Types match https://github.com/microsoft/playwright/blob/39e3553a4f283a41134d75d7e404484bd9e6865a/packages/playwright/src/common/index.ts#L17-L28
  // https://github.com/microsoft/playwright/blob/39e3553a4f283a41134d75d7e404484bd9e6865a/packages/playwright/src/transform/compilationCache.ts#L308
  namespace cc {
    function getUserData(pluginName: string): Promise<Map<string, any>>;
  }
  // https://github.com/microsoft/playwright/blob/39e3553a4f283a41134d75d7e404484bd9e6865a/packages/playwright/src/transform/transform.ts#L135
  namespace transform {
    function resolveHook(filename: string, specifier: string): string | undefined;
  }
}

// Types match https://github.com/microsoft/playwright/blob/39e3553a4f283a41134d75d7e404484bd9e6865a/packages/utils/network.ts#L199
declare module "playwright-core/lib/coreBundle" {
  namespace utils {
    function isURLAvailable(
      url: URL,
      ignoreHTTPSErrors: boolean,
      onLog?: (data: string) => void,
      onStdErr?: (data: string) => void
    ): Promise<boolean>;
  }
}
