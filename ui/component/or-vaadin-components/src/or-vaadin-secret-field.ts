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
import { customElement } from "lit/decorators.js";
import { OrVaadinPasswordField } from "./or-vaadin-password-field";

// Members the Vaadin password field implements in JavaScript without declaring them in its types
interface PasswordFieldInternals {
  readonly inputElement: HTMLInputElement;
  get slotStyles(): string[];
  __lastChange: string;
  ready(): void;
  _setFocused(focused: boolean): void;
  _setType(type: string): void;
}
const PasswordFieldBase = OrVaadinPasswordField as unknown as (new () => Omit<OrVaadinPasswordField, "slotStyles"> &
  PasswordFieldInternals) & { readonly delegateAttrs: string[] };

// Password manager extensions ignore autocomplete="off", but each skips a field that carries its own attribute
const PASSWORD_MANAGER_IGNORE_ATTRS: Record<string, string> = {
  "data-1p-ignore": "true", // 1Password
  "data-lpignore": "true", // LastPass
  "data-bwignore": "true", // Bitwarden
  "data-form-type": "other", // Dashlane
  "data-protonpass-ignore": "true", // Proton Pass
};

/**
 * Password field for stored secrets, such as client secrets and API keys, that only conceals the value on screen.
 *
 * A `type="password"` input is treated as a login field: the browser may fill in the user's saved password or offer to
 * save the value. This field keeps a text input and hides the characters with CSS until the reveal button is pressed.
 * Use {@link OrVaadinPasswordField} for the user's own passwords, where the browser's password handling is wanted.
 * @customElement "or-vaadin-secret-field"
 */
@customElement("or-vaadin-secret-field")
export class OrVaadinSecretField extends PasswordFieldBase {
  static get delegateAttrs() {
    // The password field toggles its type to reveal the value, which must not reach the input
    return super.delegateAttrs.filter((attr) => attr !== "type");
  }

  get slotStyles() {
    // The input is in the light DOM, so the styles that conceal it are added to the root node of the field
    const tag = this.localName;
    return [
      ...super.slotStyles,
      `
        ${tag}:not([password-visible]) > input[slot="input"] {
          -webkit-text-security: disc;
        }
      `,
    ];
  }

  constructor() {
    super();
    // Chrome and Firefox keep treating an input that was ever a password input as one, so the input must be created as
    // a text input. The password field sets its type to password here, and the input can copy it in ready().
    this._setType("text");
    this.autocomplete = "off";
    // A correction would change the typed secret where nobody can see it. The DOM types declare a boolean property,
    // but Vaadin passes this string property on to the input.
    (this as unknown as { autocorrect: string }).autocorrect = "off";
  }

  ready() {
    super.ready();
    this.inputElement.spellcheck = false;
    for (const [name, value] of Object.entries(PASSWORD_MANAGER_IGNORE_ATTRS)) {
      this.inputElement.setAttribute(name, value);
    }
  }

  _setFocused(focused: boolean) {
    // The password field reports a change on blur when the value was set by code, because switching the input type can
    // swallow the native change event. The input here always stays a text input, so its native change event suffices.
    if (!focused) {
      this.__lastChange = this.inputElement.value;
    }
    super._setFocused(focused);
  }
}
