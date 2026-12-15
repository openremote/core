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
import { router } from "@openremote/or-app/types";

router.on("first", () => {});
router.on("second", () => {});

export class RouterHistoryFixture extends HTMLElement {
  /**
   * Navigates to each route in turn and returns how many history entries were added.
   */
  navigate(routes) {
    const before = history.length;
    routes.forEach((route) => router.navigate(route));
    return history.length - before;
  }

  /**
   * Moves through the history and resolves once the router has handled it.
   */
  traverse(delta) {
    return new Promise((resolve) => {
      window.addEventListener("popstate", () => setTimeout(resolve), { once: true });
      // Without an entry to move to, history.go() fires no popstate
      setTimeout(resolve, 1000);
      // Navigo ignores popstate for 1 ms after each navigate
      setTimeout(() => history.go(delta), 10);
    });
  }

  currentRoute() {
    return router.lastResolved()?.[0]?.url;
  }
}

customElements.define("router-history-fixture", RouterHistoryFixture);
