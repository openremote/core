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
import { Util } from "@openremote/core";
import type { OrWidget, WidgetConfig, WidgetLocation, WidgetManifest } from "@openremote/widget-api";
import { WidgetLoadError, WidgetLoadErrorCode, widgetRegistry, type WidgetRegistry } from "./widget-registry";

type ViewState = "loading" | "ready" | WidgetLoadErrorCode;

/**
 * Renders one widget by its type id, without the dashboard builder. The stored config is never
 * changed; fields it misses are taken from the manifest's default config. The callbacks and
 * {@link refreshContent} are passed on to the widget, so an editor can treat this element as the widget.
 */
@customElement("or-widget-view")
export class OrWidgetView extends OrElement {
  static get styles() {
    return [
      css`
        :host {
          display: block;
          height: 100%;
        }
        [part="placeholder"] {
          display: flex;
          height: 100%;
          align-items: center;
          justify-content: center;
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

  public getEditMode?: () => boolean;

  public getWidgetLocation?: () => WidgetLocation;

  @state()
  protected _state: ViewState = "loading";

  protected _manifest?: WidgetManifest;
  protected _widget?: OrWidget;

  /** The rendered widget element, once loaded. */
  public get widget(): OrWidget | undefined {
    return this._widget;
  }

  protected willUpdate(changedProps: PropertyValues) {
    if (changedProps.has("type") || changedProps.has("registry")) {
      this._load();
    } else if (changedProps.has("widgetConfig") && this._widget && this._manifest) {
      this._widget.widgetConfig = this._mergeConfig(this._manifest);
    }
  }

  protected async _load() {
    const type = this.type;
    this._state = "loading";
    this._widget = undefined;
    if (!type) {
      return;
    }
    try {
      const manifest = await this.registry.load(type);
      if (type !== this.type) {
        return;
      }
      const widget = document.createElement(manifest.element) as OrWidget;
      widget.widgetConfig = this._mergeConfig(manifest);
      widget.getDisplayName = () => this.getDisplayName?.();
      widget.getEditMode = () => this.getEditMode?.() ?? false;
      widget.getWidgetLocation = () => this.getWidgetLocation?.() ?? {};
      this._manifest = manifest;
      this._widget = widget;
      this._state = "ready";
    } catch (e) {
      console.error(e);
      if (type === this.type) {
        this._state = e instanceof WidgetLoadError ? e.code : WidgetLoadErrorCode.LOAD_FAILED;
      }
    }
  }

  public refreshContent(force: boolean) {
    this._widget?.refreshContent(force);
  }

  protected _mergeConfig(manifest: WidgetManifest): WidgetConfig {
    return Util.mergeObjects(structuredClone(manifest.defaultConfig ?? {}), this.widgetConfig ?? {}, false);
  }

  protected render() {
    if (this._state === "ready") {
      return html`${this._widget}`;
    }
    return html`<div part="placeholder" data-state="${this._state}">${this._state}</div>`;
  }
}
