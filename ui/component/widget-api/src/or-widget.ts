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
import { OrElement } from "@openremote/or-element";
import { property } from "lit/decorators.js";
import type { WidgetConfig } from "./widget-config";

/** Position and size of a widget on the dashboard grid. */
export interface WidgetLocation {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

/**
 * Base class of the element that renders a widget. The host creates it by tag, without constructor
 * arguments, and sets {@link widgetConfig} before connecting it.
 */
export abstract class OrWidget<C extends WidgetConfig = WidgetConfig> extends OrElement {
  @property({ attribute: false })
  public widgetConfig!: C;

  /** Refreshes the content, for example by fetching the data again. */
  public abstract refreshContent(force: boolean): void;

  public getDisplayName?: () => string | undefined;

  public getEditMode?: () => boolean;

  public getWidgetLocation?: () => WidgetLocation;
}
