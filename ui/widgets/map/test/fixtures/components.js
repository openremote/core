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
import manager from "@openremote/core";
import "@openremote/or-dashboard-builder/util/settings-panel";
import "@openremote/or-dashboard-builder/panels/assettypes-panel";
import "@openremote/or-dashboard-builder/panels/thresholds-panel";

// The component test manager stubs its init, which leaves the REST client without a base URL
// and the manager not ready; or-map only loads its map once the manager is ready
manager.rest.initialise(`${window.location.origin}/api/master/`);
manager._ready = true;

export { MapWidget } from "../../build/lib/index.js";
export { MapSettings } from "../../build/lib/settings.js";
