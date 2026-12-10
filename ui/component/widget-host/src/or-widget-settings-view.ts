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
import { css, html, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { OrElement } from "@openremote/or-element";
import type { WidgetConfig, WidgetLocation, WidgetSettings } from "@openremote/widget-api";
import { WidgetLoadError, WidgetLoadErrorCode, widgetRegistry, type WidgetRegistry } from "./widget-registry";

type ViewState = "loading" | "ready" | "none" | WidgetLoadErrorCode;

/**
 * Renders the settings element of a widget type, for an editor. The settings element's `settings-changed` events
 * pass through this element, and the callbacks are passed on to it.
 */
@customElement("or-widget-settings-view")
export class OrWidgetSettingsView extends OrElement {
  static get styles() {
    return [
      css`
        :host {
          display: block;
        }
      `,
    ];
  }

  /** Widget type id, stored in a dashboard as `widgetTypeId`. */
  @property()
  public type?: string;

  @property({ attribute: false })
  public widgetConfig?: WidgetConfig;

  @property({ attribute: false })
  public registry: WidgetRegistry = widgetRegistry;

  public getDisplayName?: () => string | undefined;

  public setDisplayName?: (name?: string) => void;

  public getEditMode?: () => boolean;

  public getWidgetLocation?: () => WidgetLocation;

  @state()
  protected _state: ViewState = "loading";

  protected _settings?: WidgetSettings;

  protected willUpdate(changedProps: PropertyValues) {
    if (changedProps.has("type") || changedProps.has("registry")) {
      this._load();
    } else if (changedProps.has("widgetConfig") && this._settings) {
      this._settings.widgetConfig = this.widgetConfig ?? {};
    }
  }

  protected async _load() {
    const type = this.type;
    this._state = "loading";
    this._settings = undefined;
    if (!type) {
      return;
    }
    try {
      const manifest = await this.registry.loadSettings(type);
      if (type !== this.type) {
        return;
      }
      if (!manifest.settingsElement) {
        this._state = "none";
        return;
      }
      const settings = document.createElement(manifest.settingsElement) as WidgetSettings;
      settings.widgetConfig = this.widgetConfig ?? {};
      settings.getDisplayName = () => this.getDisplayName?.();
      settings.setDisplayName = (name) => this.setDisplayName?.(name);
      settings.getEditMode = () => this.getEditMode?.() ?? true;
      settings.getWidgetLocation = () => this.getWidgetLocation?.() ?? {};
      this._settings = settings;
      this._state = "ready";
    } catch (e) {
      console.error(e);
      if (type === this.type) {
        this._state = e instanceof WidgetLoadError ? e.code : WidgetLoadErrorCode.LOAD_FAILED;
      }
    }
  }

  protected render() {
    if (this._state === "ready") {
      return html`${this._settings}`;
    }
    if (this._state === "none") {
      return html``;
    }
    return html`<div part="placeholder" data-state="${this._state}">${this._state}</div>`;
  }
}
