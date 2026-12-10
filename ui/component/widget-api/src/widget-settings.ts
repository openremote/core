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
import type { WidgetLocation } from "./or-widget";

export class WidgetSettingsChangedEvent<C extends WidgetConfig = WidgetConfig> extends CustomEvent<C> {
  public static readonly NAME = "settings-changed";

  constructor(widgetConfig: C) {
    super(WidgetSettingsChangedEvent.NAME, {
      bubbles: true,
      composed: true,
      detail: widgetConfig,
    });
  }
}

/**
 * Base class of the element that edits a widget's config. The host creates it by tag and sets
 * {@link widgetConfig}; the element reports each change with {@link notifyConfigUpdate}.
 */
export abstract class WidgetSettings<C extends WidgetConfig = WidgetConfig> extends OrElement {
  @property({ attribute: false })
  public widgetConfig!: C;

  protected notifyConfigUpdate() {
    this.requestUpdate("widgetConfig");
    this.dispatchEvent(new WidgetSettingsChangedEvent(this.widgetConfig));
  }

  public getDisplayName?: () => string | undefined;

  public setDisplayName?: (name?: string) => void;

  public getEditMode?: () => boolean;

  public getWidgetLocation?: () => WidgetLocation;
}
