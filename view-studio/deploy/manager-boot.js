/*
 * View Studio for OpenRemote
 * Copyright (C) 2026 Can Otruş <canotrus@gmail.com>
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/* View Studio: Manager shell patch. Loaded by one <script> line in the Manager index.html, before the bundle.
   Adds the Views and Widgets tabs after Insights. Fails safe: on any error the Manager stays untouched. */
(function () {
  "use strict";
  var BASE = "/view-studio/";
  var BUILD_ID = ""; // written into the deployed copy by deploy-frontend.sh (cache busting, docs/architecture.md, "Manager integration")
  var managerApp = null; // the or-app element: its store tells the realm the Manager displays
  var TABS = [
    { name: "views", text: "Views", icon: "view-dashboard-edit-outline" },
    { name: "widgets", text: "Widgets", icon: "puzzle-edit-outline" }
  ];
  function pageElement(tab) {
    var el = document.createElement("div");
    el.name = tab.text;
    el.style.cssText = "display:block;flex:1;min-height:0;height:100%;overflow:hidden;";
    var realm = new URLSearchParams(location.search).get("realm") || "master";
    // Visible at once; replaced by the page (the shell, the bundle and the sign-in load first).
    el.textContent = "Loading View Studio\u2026";
    try { performance.mark("view-studio:page-created"); } catch (e) { /* diagnostics only */ }
    import(BASE + "manager-shell.js" + (BUILD_ID ? "?v=" + encodeURIComponent(BUILD_ID) : ""))
      .then(function (m) { return m.mountStudioPage(tab.name, el, { realm: realm, app: managerApp }); })
      .catch(function (e) { el.textContent = "View Studio could not be loaded: " + (e && e.message); });
    return el;
  }
  function addTabs(menu) {
    if (!menu || !Array.isArray(menu.mainMenu) || menu.mainMenu.some(function (m) { return m.href === TABS[0].name; })) return;
    var at = menu.mainMenu.findIndex(function (m) { return m.href === "insights"; });
    var items = TABS.map(function (t) { return { icon: t.icon, value: t.name, href: t.name, text: t.text }; });
    menu.mainMenu.splice.apply(menu.mainMenu, [at < 0 ? menu.mainMenu.length : at + 1, 0].concat(items));
  }
  function extend(app) {
    managerApp = app;
    var cfg = app.appConfig;
    if (!cfg || cfg.__viewStudio || !Array.isArray(cfg.pages)) return;
    cfg.__viewStudio = true;
    TABS.forEach(function (t) {
      cfg.pages.push({ name: t.name, routes: [t.name, t.name + "/*"], pageCreator: function () { return pageElement(t); } });
    });
    addTabs(cfg.superUserHeader);
    Object.keys(cfg.realms || {}).forEach(function (r) { addTabs(cfg.realms[r] && cfg.realms[r].header); });
    if (typeof app._getConfig === "function") app._config = app._getConfig();
  }
  try {
    var define = customElements.define;
    customElements.define = function (name, ctor) {
      try {
        if (name === "or-app" && ctor && typeof ctor.prototype.doAppConfigInit === "function") {
          var init = ctor.prototype.doAppConfigInit;
          ctor.prototype.doAppConfigInit = function () {
            init.apply(this, arguments);
            try { extend(this); } catch (e) { console.warn("View Studio tabs not installed", e); }
          };
        }
      } catch (e) { console.warn("View Studio shell patch skipped", e); }
      return define.apply(this, arguments);
    };
  } catch (e) { console.warn("View Studio shell patch skipped", e); }
})();
