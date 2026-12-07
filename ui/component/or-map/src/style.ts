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
import { css, unsafeCSS } from "lit";
import { DefaultColor1, DefaultColor3, DefaultColor4 } from "@openremote/core";

export const markerColorVar = "--internal-or-map-marker-color";
export const markerActiveColorVar = "--internal-or-map-marker-active-color";

// language=CSS
export const style = css`
  :host {
    --internal-or-map-width: var(--or-map-width, 100%);
    --internal-or-map-min-height: var(--or-map-min-height, 300px);
    --internal-or-map-marker-transform: var(--or-map-marker-transform, translate(-16px, -29px));
    --internal-or-map-marker-width: var(--or-map-marker-width, 32px);
    --internal-or-map-marker-height: var(--or-map-marker-height, 32px);
    --internal-or-map-marker-color: var(--or-map-marker-color, var(--or-app-color3, ${unsafeCSS(DefaultColor3)}));
    --internal-or-map-marker-stroke: var(--or-map-marker-stroke, none);
    --internal-or-map-marker-icon-color: var(
      --or-map-marker-icon-color,
      var(--or-app-color1, ${unsafeCSS(DefaultColor1)})
    );
    --internal-or-map-marker-icon-stroke: var(--or-map-marker-icon-stroke, none);
    --internal-or-map-marker-icon-width: var(--or-map-marker-icon-width, 16px);
    --internal-or-map-marker-icon-height: var(--or-map-marker-icon-height, 16px);
    --internal-or-map-marker-icon-transform: var(--or-map-marker-icon-transform, translate(-50%, -14px));
    --internal-or-map-marker-active-transform: var(--or-map-marker-active-transform, translate(-24px, -44px));
    --internal-or-map-marker-active-width: var(--or-map-marker-active-width, 48px);
    --internal-or-map-marker-active-height: var(--or-map-marker-active-height, 48px);
    --internal-or-map-marker-active-color: var(
      --or-map-marker-active-color,
      var(--or-app-color3, ${unsafeCSS(DefaultColor3)})
    );
    --internal-or-map-marker-active-stroke: var(--or-map-marker-active-stroke, 2px);
    --internal-or-map-marker-icon-active-color: var(
      --or-map-marker-icon-active-color,
      var(--or-app-color1, ${unsafeCSS(DefaultColor1)})
    );
    --internal-or-map-marker-icon-active-stroke: var(--or-map-marker-icon-active-stroke, none);
    --internal-or-map-marker-icon-active-width: var(--or-map-marker-icon-active-width, 24px);
    --internal-or-map-marker-icon-active-height: var(--or-map-marker-icon-active-height, 24px);
    --internal-or-map-marker-icon-active-transform: var(--or-map-marker-icon-active-transform, translate(-50%, -20px));
    display: flex;
    overflow: hidden;
    min-height: var(--internal-or-map-min-height);
    width: var(--internal-or-map-width);
  }

  canvas {
    outline: none !important;
  }

  :host([hidden]) {
    display: none;
  }

  slot {
    display: none;
  }

  #container {
    position: relative;
    /*
         * Setting height/width through percentages doesn't work for WebKit browsers as the parent
         * element's height property resolves to 0 when it's the :host element of a web components'
         * shadow-dom.
         */
    flex: 1 1 auto;
  }

  #map {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    bottom: 0;
  }
  .maplibregl-ctrl-geocoder--input {
    width: calc(100% - 20px);
  }

  /* Prevents overflow from elements outside the map component (like menu overlays). See #1844 */
  .maplibregl-ctrl-bottom-left,
  .maplibregl-ctrl-top-left {
    z-index: 1;
  }

  .maplibregl-ctrl-bottom-right {
    z-index: 1;
  }

  .maplibregl-ctrl-top-right {
    transition: top 0.3s;
  }

  @media only screen and (max-width: 40em) {
    :host(.has-filters) .maplibregl-ctrl-top-right {
      top: 46px;
    }
    :host(.has-filters) .maplibregl-ctrl-top-left {
      right: 10px;
    }
    :host(.has-filters) .maplibregl-ctrl-top-left .preset-filter-control {
      float: none;
    }
    .maplibregl-ctrl-bottom-right {
      left: 10px;
    }
    .maplibregl-ctrl-bottom-right .legend-control {
      float: none;
    }
    :host(.has-legend) .maplibregl-ctrl-bottom-left {
      bottom: 50px;
    }
  }

  @media only screen and (max-width: 450px) {
    :host(#map) .maplibregl-ctrl-top-right {
      left: 10px;
    }
    :host(#map) .maplibregl-ctrl-top-right .maplibregl-ctrl-group {
      display: none;
    }
    :host(#map) .maplibregl-ctrl-top-right .geocoder-control {
      width: calc(100% - 10px);
    }
  }

  .maplibregl-marker {
    pointer-events: none !important;
  }

  .or-map-marker.active {
    z-index: 1;
  }

  .marker-container {
    position: relative;
    cursor: pointer;
    transform: var(--internal-or-map-marker-transform);
    --or-icon-fill: var(--internal-or-map-marker-color);
    --or-icon-width: var(--internal-or-map-marker-width);
    --or-icon-height: var(--internal-or-map-marker-height);
    --or-icon-stroke: var(--internal-or-map-marker-stroke);
  }

  .or-map-marker.active .marker-container {
    transform: var(--internal-or-map-marker-active-transform);
    --or-icon-fill: var(--internal-or-map-marker-active-color);
    --or-icon-width: var(--internal-or-map-marker-active-width);
    --or-icon-height: var(--internal-or-map-marker-active-height);
    --or-icon-stroke: var(--internal-or-map-marker-active-stroke);
  }

  .or-map-marker.interactive .marker-container {
    pointer-events: all;
  }

  .or-map-marker-default.interactive .marker-container {
    pointer-events: none;
    --or-icon-pointer-events: visible;
  }

  .or-map-marker .marker-icon {
    position: absolute;
    left: 50%;
    top: 50%;
    z-index: 1000;
    --or-icon-fill: var(--internal-or-map-marker-icon-color);
    --or-icon-stroke: var(--internal-or-map-marker-icon-stroke);
    --or-icon-width: var(--internal-or-map-marker-icon-width);
    --or-icon-height: var(--internal-or-map-marker-icon-height);
    transform: var(--internal-or-map-marker-icon-transform);
  }

  .or-map-marker.active .marker-icon {
    transform: var(--internal-or-map-marker-icon-active-transform);
    --or-icon-fill: var(--internal-or-map-marker-icon-active-color);
    --or-icon-stroke: var(--internal-or-map-marker-icon-active-stroke);
    --or-icon-width: var(--internal-or-map-marker-icon-active-width);
    --or-icon-height: var(--internal-or-map-marker-icon-active-height);
  }

  .maplibregl-ctrl-bottom-left {
    display: flex;
    flex-direction: row;
    align-items: center;
  }

  .maplibregl-ctrl-bottom-left .maplibregl-ctrl-attrib {
    order: 1;
  }
`;

export const mapAssetCardStyle = css`
  :host {
    display: block;
  }

  #card-container {
    display: flex;
    flex-direction: column;
    gap: var(--lumo-space-s);
    box-sizing: border-box;
    height: 100%;
    padding: var(--lumo-space-s);
    border-radius: var(--lumo-border-radius-l);
    /* The contrast tint over the base color, so the card follows the color scheme */
    background: linear-gradient(var(--lumo-contrast-5pct), var(--lumo-contrast-5pct)), var(--lumo-base-color);
    color: var(--lumo-body-text-color);
    font-family: var(--lumo-font-family);
    font-size: var(--lumo-font-size-m);
    line-height: var(--lumo-line-height-m);
  }

  #header {
    display: flex;
    align-items: center;
    gap: var(--lumo-space-s);
  }

  #header or-icon {
    flex: none;
    --or-icon-width: 24px;
    --or-icon-height: 24px;
  }

  #title {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  #attribute-list {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    gap: var(--lumo-space-xs);
    min-height: 0;
    margin: 0;
    padding: 0;
    overflow: auto;
    list-style-type: none;
  }

  #attribute-list li {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--lumo-space-s);
    box-sizing: border-box;
    min-height: 44px;
    padding: var(--lumo-space-xs) var(--lumo-space-m);
    border-radius: var(--lumo-border-radius-m);
    background-color: var(--lumo-base-color);
  }

  #attribute-list li.highlighted {
    font-weight: bold;
  }

  .attribute-name,
  .attribute-value {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .attribute-name {
    flex: 1;
    color: var(--lumo-tertiary-text-color);
  }

  /* Capped, so a long value cannot squeeze the name out */
  .attribute-value {
    max-width: 50%;
    text-align: right;
  }

  #view-asset {
    flex: none;
    width: 100%;
    margin: 0;
  }
`;
