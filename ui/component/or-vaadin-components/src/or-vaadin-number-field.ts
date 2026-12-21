/*
 * Copyright 2025, OpenRemote Inc.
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
import { customElement, property } from "lit/decorators.js";
import { NumberField } from "@vaadin/number-field";
import { Util } from "@openremote/core";
import type { ValueFormat } from "@openremote/model";
import { syncWithLanguage } from "./date-time-i18n";
import type { OrVaadinComponent } from "./util";
import type { LitElement, PropertyValues } from "lit";

/**
 * Vaadin number field that shows its value in a {@link ValueFormat} while it is read-only or not focused.
 *
 * Unlike Vaadin, the native input is switched to a text input with a decimal `inputmode` while the formatted value
 * shows, since a number input only takes a plain number, while the format can use the separators of the locale. The
 * `value`, `min`, `max` and `step` keep their full precision, and the field shows the unformatted value for editing
 * when it receives focus, selecting it again when the formatted text was selected. A format that cannot be applied leaves the plain number input in place.
 */
@customElement("or-vaadin-number-field")
export class OrVaadinNumberField
  extends (NumberField as new () => NumberField & LitElement)
  implements OrVaadinComponent
{
  /**
   * The format of the value while the field is read-only or not focused, as applied by {@link Util.getValueAsString}.
   */
  @property({ type: Object })
  public format?: ValueFormat | null;

  protected _showsFormattedValue = false;
  protected _stopLanguageSync?: () => void;

  override connectedCallback() {
    super.connectedCallback();
    // The formatted text follows the app language, which can change without reloading the page
    this._stopLanguageSync = syncWithLanguage(() => this._renderValue());
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._stopLanguageSync?.();
  }

  override updated(changedProps: PropertyValues) {
    // Vaadin forwards a changed value to the input in its observers, which run in super.updated()
    super.updated(changedProps);
    // Vaadin delegates attributes such as `invalid` to the input whenever one changes, which resets its type to number
    this._renderValue();
  }

  override checkValidity(): boolean {
    if (!this._showsFormattedValue) {
      return super.checkValidity();
    }
    // A text input ignores the bounds and step, so the value is checked in the number input
    this._renderValue(false);
    try {
      return super.checkValidity();
    } finally {
      this._renderValue(true);
    }
  }

  override _setFocused(focused: boolean) {
    // Vaadin commits and validates the value on blur, which has to happen before the input shows the formatted value
    super._setFocused(focused);
    this._renderValue(this.readonly || !focused);
  }

  override _onEnter(ev: KeyboardEvent) {
    this.dispatchEvent(new CustomEvent("submit", { bubbles: true, composed: true }));
    return super._onEnter(ev);
  }

  /**
   * Shows the formatted value in the input while the field is read-only or not focused, and the value itself otherwise.
   * The value is only written to the input when switching back, so that it does not overwrite what the user typed.
   */
  protected _renderValue(formatted = this.readonly || !this.hasAttribute("focused")) {
    const input = this.inputElement as HTMLInputElement | undefined;
    if (!input) {
      return;
    }
    const text = formatted ? this._formatValue() : undefined;
    if (text) {
      input.type = "text";
      input.inputMode = "decimal";
      input.value = text;
      this._showsFormattedValue = true;
    } else if (this._showsFormattedValue) {
      // Switching the type drops the selection, such as the select-all of focusing the field with the keyboard
      const selectedAll =
        input.matches(":focus") && input.selectionStart === 0 && input.selectionEnd === input.value.length;
      input.type = "number";
      input.removeAttribute("inputmode");
      input.value = this.value;
      this._showsFormattedValue = false;
      if (selectedAll) {
        input.select();
      }
    }
  }

  /**
   * Returns the value as formatted by {@link format}, or `undefined` when there is no value or format to apply.
   */
  protected _formatValue(): string | undefined {
    const value = Number.parseFloat(this.value);
    if (!this.format || Object.keys(this.format).length === 0 || Number.isNaN(value)) {
      return undefined;
    }
    try {
      // Like or-mwc-input, show every digit unless the format asks for rounding; significant digits take precedence
      return Util.getValueAsString(value, () => ({ maximumFractionDigits: 20, ...this.format }));
    } catch (e) {
      // Intl.NumberFormat throws for options it cannot combine, e.g. a minimum above the maximum fraction digits
      console.warn("Failed to apply the number format", this.format, e);
      return undefined;
    }
  }
}
