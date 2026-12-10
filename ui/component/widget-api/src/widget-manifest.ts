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
import type { WidgetConfig } from "./widget-config";

/**
 * Version of the widget API this package implements. A widget declares the range it supports in
 * {@link WidgetManifest.api}, and hosts refuse to load widgets outside it.
 */
export const WIDGET_API_VERSION = "0.1.0";

/**
 * Describes a widget type. It is published as `widget.json` next to the widget's module, so a host
 * can list, place and configure widgets before loading their code.
 */
export interface WidgetManifest {
  /** Unique type id, stored in dashboards as `widgetTypeId`. */
  id: string;
  /** Version of the widget package. */
  version: string;
  /** Range of widget API versions the widget works with, e.g. `^0.1.0`. */
  api: string;
  /** Module that defines the widget's elements, relative to the manifest. */
  module: string;
  /** Tag of the element that renders the widget. */
  element: string;
  /** Tag of the element that edits the widget config. */
  settingsElement?: string;
  /**
   * Module that defines {@link settingsElement}, relative to the manifest. Only an editor loads it, so it may use
   * elements the editor provides. Defaults to {@link module}.
   */
  settingsModule?: string;
  /** Translation key of the name shown in the widget browser. */
  displayName: string;
  /** Material Design icon shown in the widget browser. */
  displayIcon: string;
  minColumnWidth?: number;
  minColumnHeight?: number;
  minPixelWidth?: number;
  minPixelHeight?: number;
  /** Config of a newly placed widget, also used to fill fields missing from a stored config. */
  defaultConfig: WidgetConfig;
  /** Translation files per language, relative to the manifest, loaded into the namespace named after {@link id}. */
  translations?: Record<string, string>;
}
