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
import { css, html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { ifDefined } from "lit/directives/if-defined.js";
import { repeat } from "lit/directives/repeat.js";
import moment from "moment";
import manager from "@openremote/core";
import type { LogOutputRecord } from "@openremote/model";
import { OrElement } from "@openremote/or-element";
import { i18next, translate } from "@openremote/or-translate";
import "@openremote/or-icon";
import { showSnackbar } from "@openremote/or-mwc-components/or-mwc-snackbar";
import "@openremote/or-vaadin-components/or-vaadin-badge";
import "@openremote/or-vaadin-components/or-vaadin-select";
import type { OrVaadinSelect } from "@openremote/or-vaadin-components/or-vaadin-select";

const POLL_INTERVAL_MS = 3000;
const LIMITS = [25, 50, 100, 200];
const DEFAULT_LIMIT = 50;

/** Lets long logger names wrap at the dots instead of in the middle of a name part. */
function breakAtDots(logger = "") {
  return logger.split(".").map((part, i) => (i === 0 ? part : html`.<wbr />${part}`));
}

function levelTheme(level?: string): string | undefined {
  return level === "SEVERE" ? "error" : level === "WARNING" ? "warning" : undefined;
}

/**
 * Records captured by the active log level override, newest first. Polls the manager every 3 seconds
 * while connected; the parent mounts it only while an override is active.
 */
@customElement("or-log-level-output")
export class OrLogLevelOutput extends translate(i18next)(OrElement) {
  static get styles() {
    // language=CSS
    return css`
      :host {
        display: flex;
        flex-direction: column;
        gap: var(--lumo-space-m);
        border-top: 1px solid var(--or-color-contrast-10pct);
        padding-top: var(--lumo-space-l);
        margin-top: var(--lumo-space-s);
      }

      .header {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        gap: var(--lumo-space-m);
      }

      .heading {
        flex: 999 1 480px;
        display: flex;
        flex-direction: column;
        gap: var(--lumo-space-xs);
      }

      .title {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--lumo-space-s);
      }

      h3 {
        margin: 0;
        font-size: 1rem;
        font-weight: 600;
        line-height: 1.25;
      }

      .secondary {
        margin: 0;
        color: var(--or-color-text-secondary);
        font-size: 0.875rem;
      }

      .dropped-hint {
        color: var(--or-color-text-secondary);
        font-size: 0.8125rem;
      }

      or-vaadin-select {
        width: 96px;
      }

      .table-box {
        max-height: 480px;
        overflow: auto;
        border: 1px solid var(--or-color-contrast-10pct);
        border-radius: var(--lumo-border-radius-m);
      }

      table {
        width: 100%;
        border-collapse: separate;
        border-spacing: 0;
        font-size: 0.875rem;
      }

      thead th {
        position: sticky;
        top: 0;
        background: var(--or-color-base);
        text-align: left;
        font-weight: 500;
        color: var(--or-color-text-secondary);
        padding: 8px 12px;
        border-bottom: 1px solid var(--or-color-contrast-10pct);
      }

      tbody td {
        padding: 10px 12px;
        border-bottom: 1px solid var(--or-color-contrast-10pct);
        vertical-align: top;
      }

      tbody tr:last-child td {
        border-bottom: 0;
      }

      .time {
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }

      .logger {
        word-break: break-word;
      }

      .message {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 0.8125rem;
        line-height: 1.4;
        white-space: pre-wrap;
        word-break: break-word;
      }

      .empty {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: var(--lumo-space-xs);
        padding: var(--lumo-space-xl) var(--lumo-space-m);
        text-align: center;
      }

      .empty or-icon {
        --or-icon-width: 24px;
        --or-icon-height: 24px;
        color: var(--or-color-primary);
        animation: spin 1s linear infinite;
      }

      .empty strong {
        font-size: 1rem;
        font-weight: 500;
      }

      @keyframes spin {
        to {
          transform: rotate(360deg);
        }
      }
    `;
  }

  /** Newest first, at most `_limit` rows. */
  @state()
  protected _records: LogOutputRecord[] = [];

  @state()
  protected _dropped = false;

  @state()
  protected _limit = DEFAULT_LIMIT;

  protected _after = 0;
  protected _timer?: ReturnType<typeof setInterval>;
  protected _polling = false;
  protected _errorShown = false;

  connectedCallback() {
    super.connectedCallback();
    this._poll();
    this._timer = setInterval(() => this._poll(), POLL_INTERVAL_MS);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    clearInterval(this._timer);
    this._timer = undefined;
  }

  protected async _poll() {
    if (this._polling) return;
    this._polling = true;
    try {
      const response = await manager.rest.api.LogLevelResource.getOutput({ after: this._after, limit: this._limit });
      // Disconnected while the request was in flight
      if (!this._timer) return;
      const records = response.data.records ?? [];
      if (records.length) {
        this._after = records[records.length - 1].sequence!;
        this._records = [...records.reverse(), ...this._records].slice(0, this._limit);
      }
      this._dropped = !!response.data.dropped;
      this._errorShown = false;
    } catch (e) {
      console.error("Failed to load log output", e);
      if (!this._errorShown) {
        this._errorShown = true;
        showSnackbar(undefined, i18next.t("logLevelOverride.errorOutput"));
      }
    } finally {
      this._polling = false;
    }
  }

  protected _onLimitChanged(value: string) {
    this._limit = parseInt(value) || DEFAULT_LIMIT;
    this._records = this._records.slice(0, this._limit);
  }

  protected render() {
    return html`
      <div class="header">
        <div class="heading">
          <div class="title">
            <h3><or-translate value="logLevelOverride.outputTitle"></or-translate></h3>
            ${
              this._dropped
                ? html`
                    <or-vaadin-badge theme="warning">
                      <or-translate value="logLevelOverride.outputDropped"></or-translate>
                    </or-vaadin-badge>
                    <span class="dropped-hint"
                      ><or-translate value="logLevelOverride.outputDroppedHint"></or-translate
                    ></span>
                  `
                : ""
            }
          </div>
          <p class="secondary"><or-translate value="logLevelOverride.outputIntro"></or-translate></p>
        </div>
        <or-vaadin-select
          .items=${LIMITS.map((limit) => ({ value: String(limit), label: String(limit) }))}
          value=${String(this._limit)}
          @change=${(ev: Event) => this._onLimitChanged((ev.currentTarget as OrVaadinSelect).value)}
        >
          <or-translate slot="label" value="limit"></or-translate>
        </or-vaadin-select>
      </div>

      <div class="table-box">
        <table aria-label=${i18next.t("logLevelOverride.outputTitle")}>
          <thead>
            <tr>
              <th scope="col" style="width: 11%;"><or-translate value="logLevelOverride.outputTime"></or-translate></th>
              <th scope="col" style="width: 9%;"><or-translate value="logLevelOverride.outputLevel"></or-translate></th>
              <th scope="col" style="width: 26%;">
                <or-translate value="logLevelOverride.outputLogger"></or-translate>
              </th>
              <th scope="col" style="width: 54%;">
                <or-translate value="logLevelOverride.outputMessage"></or-translate>
              </th>
            </tr>
          </thead>
          <tbody>
            ${repeat(
              this._records,
              (record) => record.sequence,
              (record) => html`
                <tr>
                  <td class="time" title=${moment(record.timestamp).format("L HH:mm:ss.SSS")}>
                    ${moment(record.timestamp).format("HH:mm:ss.SSS")}
                  </td>
                  <td>
                    <or-vaadin-badge theme=${ifDefined(levelTheme(record.level))}>${record.level}</or-vaadin-badge>
                  </td>
                  <td class="logger">${breakAtDots(record.logger)}</td>
                  <td class="message">${record.message}</td>
                </tr>
              `
            )}
          </tbody>
        </table>
        ${
          this._records.length
            ? ""
            : html`
                <div class="empty" role="status">
                  <or-icon icon="loading"></or-icon>
                  <strong><or-translate value="logLevelOverride.outputEmpty"></or-translate></strong>
                  <span class="secondary"><or-translate value="logLevelOverride.outputEmptyHint"></or-translate></span>
                </div>
              `
        }
      </div>
    `;
  }
}
