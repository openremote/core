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
// Lint rules for widget code, on top of the UI config. A widget runs with the app's rights and renders configs that
// any user with write:insights edits, so it must not turn strings into HTML or code.
const html = "Render widget configs and other strings with Lit bindings, which escape them, not as HTML.";

module.exports = {
  rules: {
    "no-restricted-imports": [
      "error",
      {
        patterns: [{ group: ["lit/directives/unsafe-*", "lit-html/directives/unsafe-*"], message: html }],
      },
    ],
    "no-restricted-properties": [
      "error",
      { property: "innerHTML", message: html },
      { property: "outerHTML", message: html },
      { property: "insertAdjacentHTML", message: html },
      { object: "document", property: "write", message: html },
      { object: "document", property: "writeln", message: html },
    ],
    "no-eval": "error",
    "no-implied-eval": "error",
    "no-new-func": "error",
  },
};
