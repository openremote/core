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
import { html, css, type TemplateResult } from "lit";
import { OrElement } from "@openremote/or-element";
import { customElement, property } from "lit/decorators.js";
import { i18next, translate } from "@openremote/or-translate";
import type { EmailNotificationMessage } from "@openremote/model";
import { OrRulesJsonRuleChangedEvent } from "../or-rule-json-viewer";
import { isFormValid, type OrRuleForm } from "./or-rule-form";

@customElement("or-rule-form-email-message")
export class OrRuleFormEmailMessage extends translate(i18next)(OrElement) implements OrRuleForm {
  @property({ type: Object })
  public message?: EmailNotificationMessage;

  @property({ type: Boolean })
  public readonly?: boolean;

  static get styles() {
    return css`
      #form-container {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin-bottom: 20px;
        min-width: 420px;
        width: 100%;
      }
    `;
  }

  checkValidity(): boolean {
    return isFormValid(this.renderRoot);
  }

  protected render(): TemplateResult {
    if (!this.message) {
      return html`<or-translate .value="${"errorOccurred"}"></or-translate>`;
    }

    return html`
      <div id="form-container">
        <or-vaadin-text-field
          value=${this.message?.subject}
          required
          ?readonly=${this.readonly}
          @change=${(ev: Event) => this.setActionNotificationName((ev.currentTarget as HTMLInputElement).value, "subject")}
        >
          <or-translate slot="label" value="subject"></or-translate>
        </or-vaadin-text-field>
        <or-vaadin-text-area
          value=${this.message?.html}
          required
          ?readonly=${this.readonly}
          style="min-height: 200px;"
          @change=${(ev: Event) => this.setActionNotificationName((ev.currentTarget as HTMLInputElement).value, "html")}
        >
          <or-translate slot="label" value="body"></or-translate>
        </or-vaadin-text-area>
      </div>
    `;
  }

  protected setActionNotificationName(value: string | undefined, key?: string) {
    if (key && this.message) {
      (this.message as any)[key] = value;
    }

    this.dispatchEvent(new OrRulesJsonRuleChangedEvent());
    this.requestUpdate();
  }
}
