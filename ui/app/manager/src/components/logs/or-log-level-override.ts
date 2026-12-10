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
import { css, html, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { ifDefined } from "lit/directives/if-defined.js";
import { keyed } from "lit/directives/keyed.js";
import { repeat } from "lit/directives/repeat.js";
import { createRef, ref } from "lit/directives/ref.js";
import moment from "moment";
import manager from "@openremote/core";
import { LogLevel, type LogLevelOverride } from "@openremote/model";
import { OrElement } from "@openremote/or-element";
import { i18next, translate } from "@openremote/or-translate";
import "@openremote/or-icon";
import "./or-log-level-output";
import { showSnackbar } from "@openremote/or-mwc-components/or-mwc-snackbar";
import "@openremote/or-vaadin-components/or-vaadin-badge";
import "@openremote/or-vaadin-components/or-vaadin-button";
import "@openremote/or-vaadin-components/or-vaadin-combo-box";
import "@openremote/or-vaadin-components/or-vaadin-select";
import { OrVaadinDateTimePicker } from "@openremote/or-vaadin-components/or-vaadin-date-time-picker";
import { type OrVaadinDialog, showDialog } from "@openremote/or-vaadin-components/or-vaadin-dialog";
import { getConfirmDialogContent, showConfirmDialog } from "@openremote/or-vaadin-components/or-vaadin-confirm-dialog";
import type { OrVaadinSelect } from "@openremote/or-vaadin-components/or-vaadin-select";

/** The root logger is the empty name in the API; Vaadin fields treat "" as no value, so the form uses this instead. */
const ROOT = "(root)";

const LEVELS: LogLevel[] = [
  LogLevel.SEVERE,
  LogLevel.WARNING,
  LogLevel.INFO,
  LogLevel.FINE,
  LogLevel.FINER,
  LogLevel.FINEST,
];

const COMMON_LOGGERS = [
  "org.openremote",
  "org.openremote.manager.rules",
  "org.openremote.rules.RulesEngineStats",
  "org.openremote.agent.protocol",
  "org.openremote.manager.mqtt",
  "org.openremote.manager.gateway",
  "org.openremote.manager.asset",
];

const DEFAULT_DURATION_MINUTES = 30;

function isVerbose(level: LogLevel): boolean {
  return level === LogLevel.FINER || level === LogLevel.FINEST;
}

function sortedEntries(override: LogLevelOverride): [string, LogLevel][] {
  // Root first, then alphabetical, as the server does not keep an order
  return Object.entries(override.levels ?? {}).sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)));
}

function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds)}` : `${two(minutes)}:${two(seconds)}`;
}

function errorMessage(e: unknown): string | undefined {
  const data = (e as { response?: { data?: unknown } } | undefined)?.response?.data;
  return typeof data === "string" && data.trim() ? data.trim() : undefined;
}

/**
 * Remaining time until `endTime`. Lives in its own element so the 1 s tick re-renders only this text.
 * Fires `expired` on every tick once the end time has passed, until the parent removes or updates it.
 */
@customElement("or-log-level-countdown")
export class OrLogLevelCountdown extends OrElement {
  @property({ type: Number })
  public endTime = 0;

  @state()
  protected _now = Date.now();

  protected _timer?: ReturnType<typeof setInterval>;

  connectedCallback() {
    super.connectedCallback();
    this._timer = setInterval(() => {
      this._now = Date.now();
      if (this._now >= this.endTime) {
        this.dispatchEvent(new CustomEvent("expired"));
      }
    }, 1000);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    clearInterval(this._timer);
  }

  protected render() {
    return html`${formatRemaining(this.endTime - this._now)}`;
  }
}

interface LoggerRow {
  id: number;
  logger: string;
  level: LogLevel;
}

/** Form content of the "Set log levels" dialog. */
@customElement("or-log-level-override-form")
export class OrLogLevelOverrideForm extends translate(i18next)(OrElement) {
  static get styles() {
    // language=CSS
    return css`
      :host {
        display: flex;
        flex-direction: column;
        gap: var(--lumo-space-m);
        padding-bottom: var(--lumo-space-m);
      }

      p {
        margin: 0;
        color: var(--or-color-text-secondary);
        font-size: 0.875rem;
      }

      .rows {
        display: flex;
        flex-direction: column;
        gap: var(--lumo-space-xs);
      }

      .row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 150px 40px;
        gap: var(--lumo-space-s);
        align-items: baseline;
      }

      .row.header {
        color: var(--or-color-text-secondary);
        font-size: 0.875rem;
        font-weight: 500;
      }

      .hint {
        display: flex;
        gap: var(--lumo-space-s);
        padding: var(--lumo-space-s) var(--lumo-space-m);
        background: var(--or-color-contrast-5pct);
        border-radius: var(--lumo-border-radius-m);
        color: var(--or-color-text-secondary);
        font-size: 0.875rem;
      }

      .hint or-icon {
        flex-shrink: 0;
        --or-icon-width: 18px;
        --or-icon-height: 18px;
      }
    `;
  }

  /** Active override to edit, or undefined to start a new one. */
  @property({ attribute: false })
  public value?: LogLevelOverride;

  @state()
  protected _rows: LoggerRow[] = [];

  @state()
  protected _endTime?: Date;

  @state()
  protected _rowErrors: Map<number, string> = new Map();

  @state()
  protected _endTimeError?: string;

  protected _nextId = 0;

  protected willUpdate(changed: PropertyValues) {
    if (!this.hasUpdated || changed.has("value")) {
      const entries: [string, LogLevel][] = this.value ? sortedEntries(this.value) : [["", LogLevel.INFO]];
      this._rows = entries.map(([logger, level]) => this._createRow(logger === "" ? ROOT : logger, level));
      this._endTime = this.value?.endTime
        ? new Date(this.value.endTime)
        : moment().add(DEFAULT_DURATION_MINUTES, "minutes").toDate();
      this._rowErrors = new Map();
      this._endTimeError = undefined;
    }
  }

  /** Validates the form, shows errors on the fields and returns the override to send, or undefined when invalid. */
  public getValidOverride(): LogLevelOverride | undefined {
    const rowErrors = new Map<number, string>();
    const seen = new Set<string>();
    for (const row of this._rows) {
      const logger = row.logger.trim();
      if (!logger) {
        rowErrors.set(row.id, i18next.t("logLevelOverride.loggerRequired"));
      } else if (seen.has(logger)) {
        rowErrors.set(row.id, i18next.t("logLevelOverride.duplicateLogger"));
      }
      seen.add(logger);
    }
    this._rowErrors = rowErrors;
    this._endTimeError = this._getEndTimeError();

    if (rowErrors.size > 0 || this._endTimeError) {
      return undefined;
    }

    const levels: { [index: string]: LogLevel } = {};
    this._rows.forEach((row) => {
      const logger = row.logger.trim();
      levels[logger === ROOT ? "" : logger] = row.level;
    });
    return { levels, endTime: this._endTime!.getTime() };
  }

  protected _getEndTimeError(): string | undefined {
    if (!this._endTime) {
      return i18next.t("logLevelOverride.endTimeRequired");
    }
    return this._endTime.getTime() <= Date.now() ? i18next.t("logLevelOverride.endTimeInPast") : undefined;
  }

  protected _createRow(logger: string, level: LogLevel): LoggerRow {
    return { id: this._nextId++, logger, level };
  }

  protected _updateRow(id: number, change: Partial<LoggerRow>) {
    this._rows = this._rows.map((row) => (row.id === id ? { ...row, ...change } : row));
  }

  protected render() {
    const loggerItems = [
      { label: i18next.t("logLevelOverride.rootLogger"), value: ROOT },
      ...COMMON_LOGGERS.map((logger) => ({ label: logger, value: logger })),
    ];
    const levelItems = LEVELS.map((level) => ({ label: i18next.t(`logLevel.${level}`), value: level }));

    return html`
      <p><or-translate value="logLevelOverride.dialogIntro"></or-translate></p>

      <div class="rows">
        <div class="row header" aria-hidden="true">
          <or-translate value="logLevelOverride.logger"></or-translate>
          <or-translate value="logLevelOverride.level"></or-translate>
          <span></span>
        </div>
        ${repeat(
          this._rows,
          (row) => row.id,
          (row, index) => html`
            <div class="row">
              <or-vaadin-combo-box
                allow-custom-value
                accessible-name="${i18next.t("logLevelOverride.logger")} ${index + 1}"
                value=${row.logger}
                .items=${loggerItems}
                ?invalid=${this._rowErrors.has(row.id)}
                error-message=${ifDefined(this._rowErrors.get(row.id))}
                @value-changed=${(ev: CustomEvent) => this._updateRow(row.id, { logger: ev.detail.value ?? "" })}
              ></or-vaadin-combo-box>
              <or-vaadin-select
                accessible-name="${i18next.t("logLevelOverride.level")} ${index + 1}"
                value=${row.level}
                .items=${levelItems}
                @change=${(ev: Event) =>
                  this._updateRow(row.id, { level: (ev.currentTarget as OrVaadinSelect).value as LogLevel })}
              ></or-vaadin-select>
              <or-vaadin-button
                theme="tertiary icon"
                aria-label=${i18next.t("logLevelOverride.removeLogger", { index: index + 1 })}
                ?disabled=${this._rows.length === 1}
                @click=${() => (this._rows = this._rows.filter((r) => r.id !== row.id))}
              >
                <or-icon icon="delete"></or-icon>
              </or-vaadin-button>
            </div>
          `
        )}
        <div>
          <or-vaadin-button
            theme="tertiary"
            @click=${() => (this._rows = [...this._rows, this._createRow("", LogLevel.INFO)])}
          >
            <or-icon slot="prefix" icon="plus"></or-icon>
            <or-translate value="logLevelOverride.addLogger"></or-translate>
          </or-vaadin-button>
        </div>
      </div>

      <div class="hint">
        <or-icon icon="information-outline"></or-icon>
        <or-translate value="logLevelOverride.rootHint"></or-translate>
      </div>

      <or-vaadin-date-time-picker
        required
        value=${ifDefined(OrVaadinDateTimePicker.getLocalizedISOString(this._endTime))}
        helper-text=${ifDefined(
          this._endTime && !this._endTimeError
            ? i18next.t("logLevelOverride.endTimeHelper", { relative: moment(this._endTime).fromNow() })
            : undefined
        )}
        ?invalid=${!!this._endTimeError}
        error-message=${ifDefined(this._endTimeError)}
        @change=${(ev: Event) => {
          const value = (ev.currentTarget as OrVaadinDateTimePicker).value;
          this._endTime = value ? moment(value).toDate() : undefined;
          this._endTimeError = this._getEndTimeError();
        }}
      >
        <or-translate slot="label" value="logLevelOverride.ends"></or-translate>
      </or-vaadin-date-time-picker>
    `;
  }
}

/**
 * Lets a super user override log levels until an end time. Shows the active override with its remaining time, or a
 * button to set one.
 */
@customElement("or-log-level-override")
export class OrLogLevelOverride extends translate(i18next)(OrElement) {
  static get styles() {
    // language=CSS
    return css`
      :host {
        display: block;
        background: var(--or-color-base);
        border: 1px solid var(--or-color-contrast-10pct);
        border-radius: var(--lumo-border-radius-l);
        padding: var(--lumo-space-l);
      }

      :host([hidden]) {
        display: none;
      }

      /* Flex lives on a wrapper because showDialog() appends its containers to the shadow root */
      .content {
        display: flex;
        flex-direction: column;
        gap: var(--lumo-space-m);
      }

      .title {
        display: flex;
        align-items: center;
        gap: var(--lumo-space-m);
        flex-wrap: wrap;
      }

      h4 {
        margin: 0;
        font-size: 1.125rem;
        font-weight: 600;
      }

      .spacer {
        flex-grow: 1;
      }

      .secondary {
        margin: 0;
        color: var(--or-color-text-secondary);
        font-size: 0.875rem;
      }

      .body {
        display: flex;
        flex-wrap: wrap;
        gap: var(--lumo-space-xl);
        align-items: flex-start;
      }

      .table-wrapper {
        flex: 999 1 520px;
        min-width: 0;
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
        text-align: left;
        font-weight: 500;
        color: var(--or-color-text-secondary);
        padding: 8px 12px;
        border-bottom: 1px solid var(--or-color-contrast-10pct);
      }

      tbody th,
      tbody td {
        text-align: left;
        font-weight: 400;
        padding: 10px 12px;
        border-bottom: 1px solid var(--or-color-contrast-10pct);
        vertical-align: top;
      }

      tbody tr:last-child th,
      tbody tr:last-child td {
        border-bottom: 0;
      }

      .note {
        font-size: 0.8125rem;
        color: var(--or-color-text-secondary);
      }

      dl {
        flex: 1 1 260px;
        margin: 0;
        display: grid;
        grid-template-columns: auto 1fr;
        gap: var(--lumo-space-s) var(--lumo-space-l);
        align-items: baseline;
      }

      dt {
        color: var(--or-color-text-secondary);
        font-size: 0.875rem;
      }

      dd {
        margin: 0;
      }

      or-log-level-countdown {
        font-size: 1.375rem;
        font-variant-numeric: tabular-nums;
      }

      .info {
        display: flex;
        gap: var(--lumo-space-s);
        align-items: flex-start;
        color: var(--or-color-text-secondary);
        font-size: 0.875rem;
      }

      .info or-icon {
        flex-shrink: 0;
        --or-icon-width: 18px;
        --or-icon-height: 18px;
      }
    `;
  }

  /** Active override, null when there is none, undefined until loaded. */
  @state()
  protected _override?: LogLevelOverride | null;

  protected _loading?: Promise<void>;

  connectedCallback() {
    super.connectedCallback();
    this._refresh();
  }

  /** Loads the active override; while a request is in flight, returns that one. */
  protected _refresh(): Promise<void> {
    this._loading ??= this._load().finally(() => (this._loading = undefined));
    return this._loading;
  }

  protected async _load() {
    try {
      const response = await manager.rest.api.LogLevelResource.getOverride();
      this._override = response.status === 200 && response.data ? response.data : null;
    } catch (e) {
      console.error("Failed to load log level override", e);
      showSnackbar(undefined, this._errorText("logLevelOverride.errorGet", e));
    }
  }

  protected _onExpired() {
    // The countdown keeps firing until the server has reverted the override
    this._refresh();
  }

  protected async _end() {
    try {
      await manager.rest.api.LogLevelResource.endOverride();
      this._override = null;
    } catch (e) {
      console.error("Failed to end log level override", e);
      showSnackbar(undefined, this._errorText("logLevelOverride.errorEnd", e));
    }
  }

  protected _errorText(key: string, e: unknown): string {
    const message = errorMessage(e);
    return message ? `${i18next.t(key)}: ${message}` : i18next.t(key);
  }

  protected _showDialog() {
    const formRef = createRef<OrLogLevelOverrideForm>();

    const send = async (override: LogLevelOverride) => {
      try {
        await manager.rest.api.LogLevelResource.setOverride(override);
        this._override = override;
        dialog?.close();
      } catch (e) {
        console.error("Failed to set log levels", e);
        showSnackbar(undefined, this._errorText("logLevelOverride.errorSet", e));
      }
    };

    const apply = () => {
      const override = formRef.value?.getValidOverride();
      if (!override) return;
      if (!Object.values(override.levels!).some(isVerbose)) {
        send(override);
        return;
      }
      showConfirmDialog(
        this.shadowRoot!,
        html`
          <or-vaadin-confirm-dialog @confirm=${() => send(override)}>
            ${getConfirmDialogContent(
              "error",
              html`
                <span style="display: flex; align-items: center; gap: var(--lumo-space-s);">
                  <or-icon icon="alert-outline" style="color: var(--or-color-text-error);"></or-icon>
                  <or-translate value="logLevelOverride.verboseTitle"></or-translate>
                </span>
              `,
              html`
                <p><or-translate value="logLevelOverride.verboseBody"></or-translate></p>
                <p style="color: var(--or-color-text-secondary);">
                  <or-translate value="logLevelOverride.verboseBody2"></or-translate>
                </p>
              `,
              "logLevelOverride.applyAnyway",
              "cancel"
            )}
          </or-vaadin-confirm-dialog>
        `
      );
    };

    const dialog: OrVaadinDialog | undefined = showDialog(
      this.shadowRoot!,
      html`
        <or-vaadin-dialog width="600px" header-title=${i18next.t("logLevelOverride.set")}>
          <or-log-level-override-form
            ${ref(formRef)}
            .value=${this._override ?? undefined}
          ></or-log-level-override-form>
          <div slot="footer" style="display: flex; gap: var(--lumo-space-s);">
            <or-vaadin-button @click=${() => dialog?.close()}>
              <or-translate value="cancel"></or-translate>
            </or-vaadin-button>
            <or-vaadin-button theme="primary" @click=${apply}>
              <or-translate value="logLevelOverride.apply"></or-translate>
            </or-vaadin-button>
          </div>
        </or-vaadin-dialog>
      `
    );
  }

  protected render() {
    if (this._override === undefined) {
      return html``;
    }
    if (this._override === null) {
      return html`
        <div class="title">
          <h4><or-translate value="logLevelOverride.title"></or-translate></h4>
          <p class="secondary" style="flex: 1 1 320px;">
            <or-translate value="logLevelOverride.introNone"></or-translate>
          </p>
          <or-vaadin-button theme="primary" @click=${() => this._showDialog()}>
            <or-translate value="logLevelOverride.set"></or-translate>
          </or-vaadin-button>
        </div>
      `;
    }

    const entries = sortedEntries(this._override);
    const lowest = entries.reduce(
      (min, [, level]) => (LEVELS.indexOf(level) > LEVELS.indexOf(min) ? level : min),
      LogLevel.SEVERE
    );
    const endTime = this._override.endTime!;

    return html`
      <div class="content">
        <div class="title">
          <h4><or-translate value="logLevelOverride.title"></or-translate></h4>
          <or-vaadin-badge theme="success"
            ><or-translate value="logLevelOverride.active"></or-translate
          ></or-vaadin-badge>
          <div class="spacer"></div>
          <or-vaadin-button @click=${() => this._showDialog()}>
            <or-translate value="logLevelOverride.change"></or-translate>
          </or-vaadin-button>
          <or-vaadin-button theme="error" @click=${() => this._end()}>
            <or-translate value="logLevelOverride.endNow"></or-translate>
          </or-vaadin-button>
        </div>
        <p class="secondary"><or-translate value="logLevelOverride.introActive"></or-translate></p>

        <div class="body">
          <div class="table-wrapper">
            <table>
              <thead>
                <tr>
                  <th scope="col" style="width: 70%;"><or-translate value="logLevelOverride.logger"></or-translate></th>
                  <th scope="col" style="width: 30%;"><or-translate value="logLevelOverride.level"></or-translate></th>
                </tr>
              </thead>
              <tbody>
                ${entries.map(
                  ([logger, level]) => html`
                    <tr>
                      <th scope="row">
                        ${
                          logger === ""
                            ? html`
                                <div><or-translate value="logLevelOverride.rootLogger"></or-translate></div>
                                <div class="note"><or-translate value="logLevelOverride.rootNote"></or-translate></div>
                              `
                            : logger
                        }
                      </th>
                      <td>
                        <or-vaadin-badge theme=${ifDefined(isVerbose(level) ? "warning" : undefined)}>
                          ${i18next.t(`logLevel.${level}`)}
                        </or-vaadin-badge>
                      </td>
                    </tr>
                  `
                )}
              </tbody>
            </table>
          </div>
          <dl>
            <dt><or-translate value="logLevelOverride.ends"></or-translate></dt>
            <dd>${moment(endTime).format("lll")}</dd>
            <dt><or-translate value="logLevelOverride.timeLeft"></or-translate></dt>
            <dd>
              <or-log-level-countdown endtime=${endTime} @expired=${() => this._onExpired()}></or-log-level-countdown>
            </dd>
          </dl>
        </div>

        <div class="info">
          <or-icon icon="information-outline"></or-icon>
          <span>${i18next.t("logLevelOverride.consoleNote", { level: lowest })}</span>
        </div>

        ${
          // A new override starts a new element, so rows of the previous one don't stay
          keyed(this._override, html`<or-log-level-output></or-log-level-output>`)
        }
      </div>
    `;
  }
}
