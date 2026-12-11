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
import { i18next } from "@openremote/or-translate";
import type { WidgetManifest as HostWidgetManifest } from "@openremote/widget-api";
import type { OrWidgetSettingsView, OrWidgetView } from "@openremote/widget-host";
import type { OrWidget, WidgetManifest } from "./or-widget";
import type { WidgetSettings } from "./widget-settings";
import type { WidgetConfig } from "./widget-config";

function createView(id: string, config: WidgetConfig): OrWidget {
  const view = document.createElement("or-widget-view") as OrWidgetView;
  view.type = id;
  view.widgetConfig = config;
  return view as unknown as OrWidget;
}

function createSettingsView(id: string, config: WidgetConfig): WidgetSettings {
  const view = document.createElement("or-widget-settings-view") as OrWidgetSettingsView;
  view.type = id;
  view.widgetConfig = config;
  return view as unknown as WidgetSettings;
}

/**
 * Presents a widget type loaded by the widget host as a builder widget type. `or-widget-view` and
 * `or-widget-settings-view` stand in for the widget and its settings, and pass the builder's callbacks on.
 */
export function toBuilderManifest(manifest: HostWidgetManifest): WidgetManifest {
  return {
    get displayName() {
      return i18next.t(manifest.displayName);
    },
    displayIcon: manifest.displayIcon,
    minColumnWidth: manifest.minColumnWidth,
    minColumnHeight: manifest.minColumnHeight,
    minPixelWidth: manifest.minPixelWidth,
    minPixelHeight: manifest.minPixelHeight,
    getContentHtml: (config) => createView(manifest.id, config),
    getSettingsHtml: (config) => createSettingsView(manifest.id, config),
    getDefaultConfig(): WidgetConfig {
      return structuredClone(manifest.defaultConfig);
    },
  };
}

/**
 * Stands in for a widget type that is not installed or not shown in this realm. Its views show why, and its empty
 * default config leaves the stored config as it is.
 */
export function toMissingManifest(id: string): WidgetManifest {
  return {
    displayName: id,
    displayIcon: "help-circle-outline",
    getContentHtml: (config) => createView(id, config),
    getSettingsHtml: (config) => createSettingsView(id, config),
    getDefaultConfig: () => ({}),
  };
}
