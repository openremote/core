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

/** Loads the host's own instance of a shared module. */
export type SharedModuleLoader = () => Promise<object>;

/**
 * Modules a widget imports by bare specifier. Each resolves to the instance the host app bundled, so
 * widgets share its custom element definitions, manager and translations instead of shipping copies.
 * An entry is loaded only when a widget imports it.
 */
export const sharedModules: Record<string, SharedModuleLoader> = {
  lit: () => import("lit"),
  "lit/async-directive.js": () => import("lit/async-directive.js"),
  "lit/decorators.js": () => import("lit/decorators.js"),
  "lit/decorators/custom-element.js": () => import("lit/decorators/custom-element.js"),
  "lit/decorators/event-options.js": () => import("lit/decorators/event-options.js"),
  "lit/decorators/property.js": () => import("lit/decorators/property.js"),
  "lit/decorators/query-all.js": () => import("lit/decorators/query-all.js"),
  "lit/decorators/query-assigned-elements.js": () => import("lit/decorators/query-assigned-elements.js"),
  "lit/decorators/query-assigned-nodes.js": () => import("lit/decorators/query-assigned-nodes.js"),
  "lit/decorators/query-async.js": () => import("lit/decorators/query-async.js"),
  "lit/decorators/query.js": () => import("lit/decorators/query.js"),
  "lit/decorators/state.js": () => import("lit/decorators/state.js"),
  "lit/directive-helpers.js": () => import("lit/directive-helpers.js"),
  "lit/directive.js": () => import("lit/directive.js"),
  "lit/directives/async-append.js": () => import("lit/directives/async-append.js"),
  "lit/directives/async-replace.js": () => import("lit/directives/async-replace.js"),
  "lit/directives/cache.js": () => import("lit/directives/cache.js"),
  "lit/directives/choose.js": () => import("lit/directives/choose.js"),
  "lit/directives/class-map.js": () => import("lit/directives/class-map.js"),
  "lit/directives/guard.js": () => import("lit/directives/guard.js"),
  "lit/directives/if-defined.js": () => import("lit/directives/if-defined.js"),
  "lit/directives/join.js": () => import("lit/directives/join.js"),
  "lit/directives/keyed.js": () => import("lit/directives/keyed.js"),
  "lit/directives/live.js": () => import("lit/directives/live.js"),
  "lit/directives/map.js": () => import("lit/directives/map.js"),
  "lit/directives/range.js": () => import("lit/directives/range.js"),
  "lit/directives/ref.js": () => import("lit/directives/ref.js"),
  "lit/directives/repeat.js": () => import("lit/directives/repeat.js"),
  "lit/directives/style-map.js": () => import("lit/directives/style-map.js"),
  "lit/directives/template-content.js": () => import("lit/directives/template-content.js"),
  "lit/directives/unsafe-html.js": () => import("lit/directives/unsafe-html.js"),
  "lit/directives/unsafe-mathml.js": () => import("lit/directives/unsafe-mathml.js"),
  "lit/directives/unsafe-svg.js": () => import("lit/directives/unsafe-svg.js"),
  "lit/directives/until.js": () => import("lit/directives/until.js"),
  "lit/directives/when.js": () => import("lit/directives/when.js"),
  "lit/html.js": () => import("lit/html.js"),
  "lit/static-html.js": () => import("lit/static-html.js"),
  "@openremote/widget-api": () => import("@openremote/widget-api"),
  "@openremote/core": () => import("@openremote/core"),
  "@openremote/model": () => import("@openremote/model"),
  "@openremote/rest": () => import("@openremote/rest"),
  "@openremote/or-translate": () => import("@openremote/or-translate"),
};

/** Global through which the shim modules in the import map reach {@link sharedModules}. */
export const SHARED_MODULES_GLOBAL = "__orWidgetHost";

export interface SharedModulesHost {
  import(specifier: string): Promise<object>;
}

/**
 * Makes the shared modules available to widgets. Call it before loading any widget; the app's
 * `index.html` maps each specifier to a shim that reads from here.
 */
export function installSharedModules(modules: Record<string, SharedModuleLoader> = sharedModules) {
  const host: SharedModulesHost = {
    import(specifier) {
      const load = modules[specifier];
      return load ? load() : Promise.reject(new Error(`Module "${specifier}" is not shared with widgets`));
    },
  };
  (globalThis as Record<string, unknown>)[SHARED_MODULES_GLOBAL] = host;
}
