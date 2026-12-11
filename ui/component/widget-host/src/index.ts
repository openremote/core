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
export {
  installSharedModules,
  sharedModules,
  shimPath,
  SHARED_MODULES_GLOBAL,
  type SharedModuleLoader,
  type SharedModulesHost,
} from "./shared-modules";
export {
  configureWidgetTranslations,
  WidgetRegistry,
  WidgetLoadError,
  WidgetLoadErrorCode,
  type WidgetIndex,
  type WidgetFilter,
  realmWidgetFilter,
  satisfiesCaretRange,
  widgetRegistry,
} from "./widget-registry";
export { OrWidgetView } from "./or-widget-view";
export { OrWidgetSettingsView } from "./or-widget-settings-view";
