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

/**
 * `<vs-test-console>`: the tabs below the preview. Properties (a form generated from the manifest), Events,
 * Services, Console and Problems. The element only renders; the studio owns the data and listens to its events:
 * `vs-prop-change` {name, value}, `vs-invoke` {service, args}, `vs-clear` {what}, `vs-problem` {problem},
 * `vs-preview-locale` {locale} and `vs-preview-theme` {name} (null: none) from the pickers above the Properties
 * (docs/presentation.md; shown when `look` is set).
 */
import { LitElement, css, html, nothing } from 'lit';
import { formatFieldValue, parseFieldInput, type FormField } from '../core/props-form.js';
import type { ConsoleLevel, ConsoleOrigin } from '../sandbox/protocol.js';
import { icon } from '../ui/icons.js';
import { t } from '../ui/i18n.js';
import { baseStyles } from '../ui/styles.js';

export interface EventEntry { time: number; name: string; payload: unknown }
/** The preview's locale and theme for the pickers. */
export interface PreviewLook {
  locale: string;
  locales: string[];
  themes: Array<{ name: string; displayName: string }>;
  themeName: string | null;
}
/**
 * `origin` `'extension'`: output of a browser extension's script in the preview frame. Shown in a collapsed
 * "Browser extension" group of the Console tab and never counted in the Console badge.
 */
export interface ConsoleEntry { time: number; level: ConsoleLevel; text: string; origin?: ConsoleOrigin }
export type ProblemSource = 'syntax' | 'manifest' | 'code' | 'server' | 'import' | 'mount' | 'update' | 'invoke' | 'destroy' | 'runtime';
export interface Problem {
  source: ProblemSource;
  severity: 'error' | 'warning';
  message: string;
  /** Server detail path, for example `manifest.properties.title.baseType`. */
  path?: string;
  doc?: 'js' | 'css' | 'manifest';
  line?: number;
  column?: number;
}

type TabKey = 'props' | 'events' | 'services' | 'console' | 'problems';
const TABS: readonly TabKey[] = ['props', 'events', 'services', 'console', 'problems'];
const LEVELS: readonly ConsoleLevel[] = ['log', 'info', 'warn', 'error'];

function time(ms: number): string {
  const d = new Date(ms);
  return `${d.toLocaleTimeString('en-GB')}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

function preview(value: unknown): string {
  if (value === undefined) return '';
  const text = JSON.stringify(value);
  return text === undefined ? String(value) : text;
}

export class VsTestConsole extends LitElement {
  static override properties = {
    fields: { attribute: false },
    values: { attribute: false },
    setByWidget: { attribute: false },
    events: { attribute: false },
    services: { attribute: false },
    entries: { attribute: false },
    problems: { attribute: false },
    look: { attribute: false },
    tab: { state: true },
    levels: { state: true },
    drafts: { state: true },
    serviceArgs: { state: true },
  };

  declare fields: FormField[];
  declare values: Record<string, unknown>;
  declare setByWidget: ReadonlySet<string>;
  declare events: EventEntry[];
  declare services: string[];
  declare entries: ConsoleEntry[];
  declare problems: Problem[];
  declare look: PreviewLook | undefined;
  declare tab: TabKey;
  declare levels: Set<ConsoleLevel>;
  /** Raw input text per field while it is being edited, with its validation error. */
  declare drafts: Record<string, { text: string; error: string }>;
  declare serviceArgs: Record<string, { text: string; error: string }>;

  static override styles = [baseStyles, css`
    :host { display: flex; flex-direction: column; min-height: 0; background: var(--vs-surface); }
    .tabs { flex: none; overflow-x: auto; }
    .panel { flex: 1 1 auto; overflow: auto; min-height: 0; }
    .toolbar { display: flex; gap: 8px; align-items: center; padding: 6px 10px; border-bottom: 1px solid var(--vs-border); flex-wrap: wrap; }
    .toolbar .spacer { flex: 1; }
    .toolbar.look label { font-size: 12px; color: var(--vs-muted); }
    .toolbar.look select { min-width: 0; max-width: 220px; }
    form.props { display: grid; grid-template-columns: minmax(110px, max-content) 1fr; gap: 8px 12px; padding: 10px; align-items: start; }
    .prop-label { display: grid; gap: 2px; padding-top: 6px; }
    .prop-label .meta { font-size: 11px; color: var(--vs-muted); font-weight: 400; }
    .prop-input { display: grid; gap: 3px; }
    .prop-input .row { display: flex; gap: 6px; align-items: center; }
    .prop-input input[type=text], .prop-input input[type=number], .prop-input input[type=datetime-local], .prop-input select { flex: 1; min-width: 0; }
    .prop-input textarea { min-height: 64px; width: 100%; }
    .set-by { font-size: 11px; color: var(--vs-info); }
    .switch { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 400; }
    .empty { padding: 14px; color: var(--vs-muted); font-size: 13px; }
    ol.log { list-style: none; margin: 0; padding: 0; font-family: var(--vs-mono); font-size: 12px; }
    ol.log li { padding: 3px 10px; border-bottom: 1px solid color-mix(in srgb, var(--vs-border) 45%, transparent); display: grid; grid-template-columns: 92px 58px 1fr; gap: 8px; white-space: pre-wrap; word-break: break-word; }
    ol.log li.warn { background: color-mix(in srgb, var(--vs-warn) 7%, var(--vs-surface)); }
    ol.log li.error { background: color-mix(in srgb, var(--vs-error) 7%, var(--vs-surface)); }
    .lvl { font-weight: 700; text-transform: uppercase; font-size: 10px; padding-top: 1px; }
    .lvl.warn { color: var(--vs-warn); } .lvl.error { color: var(--vs-error); } .lvl.info { color: var(--vs-info); }
    details.extension { border-top: 1px solid var(--vs-border); }
    details.extension summary { padding: 6px 10px; font-size: 12px; color: var(--vs-muted); cursor: pointer; }
    details.extension .hint { padding: 0 10px 6px; }
    details.extension ol.log li { color: var(--vs-muted); background: none; }
    .services { display: grid; gap: 10px; padding: 10px; }
    .service { display: grid; grid-template-columns: minmax(110px, max-content) 1fr auto; gap: 8px; align-items: start; }
    .service textarea { min-height: 32px; width: 100%; }
    ul.problems { list-style: none; margin: 0; padding: 0; }
    ul.problems li button { all: unset; box-sizing: border-box; display: grid; grid-template-columns: 22px 80px 1fr; gap: 6px; width: 100%; padding: 6px 10px; border-bottom: 1px solid color-mix(in srgb, var(--vs-border) 45%, transparent); cursor: pointer; font-size: 13px; }
    ul.problems li button:hover { background: var(--vs-hover); }
    ul.problems li button:focus-visible { outline: 2px solid var(--vs-primary); outline-offset: -2px; }
    ul.problems .sev-error { color: var(--vs-error); } ul.problems .sev-warning { color: var(--vs-warn); }
    .src { font-size: 11px; text-transform: uppercase; color: var(--vs-muted); padding-top: 2px; }
    .where { font-family: var(--vs-mono); font-size: 11px; color: var(--vs-muted); }
  `];

  constructor() {
    super();
    this.fields = [];
    this.values = {};
    this.setByWidget = new Set();
    this.events = [];
    this.services = [];
    this.entries = [];
    this.problems = [];
    this.tab = 'props';
    this.levels = new Set(LEVELS);
    this.drafts = {};
    this.serviceArgs = {};
  }

  /** Switches to a tab (the studio opens Problems after a failed publish). */
  show(tab: TabKey): void {
    this.tab = tab;
  }

  private emit(type: string, detail: Record<string, unknown>): void {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  private onTabKey(e: KeyboardEvent): void {
    const i = TABS.indexOf(this.tab);
    let next = i;
    if (e.key === 'ArrowRight') next = (i + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') next = (i + TABS.length - 1) % TABS.length;
    else return;
    e.preventDefault();
    this.tab = TABS[next] as TabKey;
    void this.updateComplete.then(() => (this.shadowRoot?.querySelector(`#ctab-${this.tab}`) as HTMLElement | null)?.focus());
  }

  private commit(field: FormField, raw: string | boolean): void {
    const parsed = parseFieldInput(field, raw);
    if (!parsed.ok) {
      this.drafts = { ...this.drafts, [field.name]: { text: String(raw), error: parsed.error } };
      return;
    }
    const rest = { ...this.drafts };
    delete rest[field.name];
    this.drafts = rest;
    this.emit('vs-prop-change', { name: field.name, value: parsed.value });
  }

  private renderInput(f: FormField): unknown {
    const id = `prop-${f.name}`;
    const draft = this.drafts[f.name];
    const value = this.values[f.name];
    const errorId = `${id}-error`;
    const invalid = draft ? 'true' : 'false';
    switch (f.kind) {
      case 'toggle':
        return html`<label class="switch"><input id=${id} type="checkbox" .checked=${value === true}
          @change=${(e: Event) => this.commit(f, (e.target as HTMLInputElement).checked)}>${value === true ? 'true' : 'false'}</label>`;
      case 'select':
        return html`<select id=${id} @change=${(e: Event) => this.commit(f, (e.target as HTMLSelectElement).value)}>
          ${(f.options ?? []).map((o) => html`<option .value=${String(o)} ?selected=${String(o) === String(value)}>${String(o)}</option>`)}
        </select>`;
      case 'json':
      case 'code':
        return html`<textarea id=${id} spellcheck="false" aria-invalid=${invalid} aria-describedby=${errorId}
          .value=${draft ? draft.text : formatFieldValue(f, value)}
          @change=${(e: Event) => this.commit(f, (e.target as HTMLTextAreaElement).value)}></textarea>`;
      case 'number':
        return html`<input id=${id} type="number" step="any" aria-invalid=${invalid} aria-describedby=${errorId}
          .value=${draft ? draft.text : formatFieldValue(f, value)}
          @change=${(e: Event) => this.commit(f, (e.target as HTMLInputElement).value)}>`;
      case 'datetime':
        return html`<input id=${id} type="datetime-local" step="1" aria-invalid=${invalid} aria-describedby=${errorId}
          .value=${draft ? draft.text : formatFieldValue(f, value)}
          @change=${(e: Event) => this.commit(f, (e.target as HTMLInputElement).value)}>`;
      case 'color':
        return html`<div class="row"><input type="color" aria-label=${t('console.pickColor', { name: f.name })}
          .value=${/^#[0-9a-fA-F]{6}$/.test(String(value)) ? String(value) : '#000000'}
          @change=${(e: Event) => this.commit(f, (e.target as HTMLInputElement).value)}>
          <input id=${id} type="text" .value=${formatFieldValue(f, value)} @change=${(e: Event) => this.commit(f, (e.target as HTMLInputElement).value)}></div>`;
      default:
        return html`<input id=${id} type="text" aria-describedby=${errorId} .value=${formatFieldValue(f, value)}
          @change=${(e: Event) => this.commit(f, (e.target as HTMLInputElement).value)}>`;
    }
  }

  /** Locale and theme of the preview (docs/presentation.md): not stored, the frame switches without a reload. */
  private renderLook(): unknown {
    const l = this.look;
    if (!l) return nothing;
    const locales = l.locales.includes(l.locale) ? l.locales : [l.locale, ...l.locales];
    const value = (e: Event): string => (e.target as HTMLSelectElement).value;
    return html`<div class="toolbar look">
      <label for="look-locale">${t('console.previewLocale')}</label>
      <select id="look-locale" @change=${(e: Event) => this.emit('vs-preview-locale', { locale: value(e) })}>
        ${locales.map((id) => html`<option value=${id} ?selected=${id === l.locale}>${id === 'default' ? t('console.localeDefault') : id}</option>`)}
      </select>
      <label for="look-theme">${t('console.previewTheme')}</label>
      <select id="look-theme" @change=${(e: Event) => this.emit('vs-preview-theme', { name: value(e) || null })}>
        <option value="" ?selected=${!l.themeName}>${t('console.themeNone')}</option>
        ${l.themes.map((th) => html`<option value=${th.name} ?selected=${th.name === l.themeName}>${th.displayName}</option>`)}
      </select>
    </div>`;
  }

  private renderProps(): unknown {
    if (this.fields.length === 0) return html`${this.renderLook()}<div class="empty">${t('console.noProps')}</div>`;
    return html`${this.renderLook()}<form class="props" @submit=${(e: Event) => e.preventDefault()}>
      ${this.fields.map((f) => {
        const flags = [f.baseType, f.isBindingTarget ? t('console.target') : '', f.isBindingSource ? t('console.source') : ''].filter(Boolean).join(' · ');
        const draft = this.drafts[f.name];
        return html`
          <label class="prop-label" for="prop-${f.name}"><span class="mono">${f.name}</span><span class="meta">${flags}</span></label>
          <div class="prop-input">
            ${this.renderInput(f)}
            <div class="row">
              <span id="prop-${f.name}-error" class="error-text" role=${draft ? 'alert' : nothing}>${draft?.error ?? ''}</span>
              ${this.setByWidget.has(f.name) ? html`<span class="set-by">${t('console.setByWidget')}</span>` : nothing}
              ${f.defaultValue !== undefined ? html`<button type="button" class="btn small" @click=${() => {
                const rest = { ...this.drafts };
                delete rest[f.name];
                this.drafts = rest;
                this.emit('vs-prop-change', { name: f.name, value: f.defaultValue });
              }}>${t('console.reset')}</button>` : nothing}
            </div>
          </div>`;
      })}
    </form>`;
  }

  private renderEvents(): unknown {
    return html`
      <div class="toolbar"><span class="hint">${t('console.eventsHint')}</span><span class="spacer"></span>
        <button class="btn small" ?disabled=${this.events.length === 0} @click=${() => this.emit('vs-clear', { what: 'events' })}>${t('console.clear')}</button></div>
      ${this.events.length === 0 ? html`<div class="empty">${t('console.noEvents')}</div>` : html`
        <ol class="log" aria-label=${t('console.tab.events')}>
          ${this.events.map((e) => html`<li><span>${time(e.time)}</span><span class="lvl">${t('console.event')}</span><span><b>${e.name}</b> ${preview(e.payload)}</span></li>`)}
        </ol>`}
    `;
  }

  private invoke(service: string): void {
    const text = this.serviceArgs[service]?.text ?? '';
    let args: unknown = {};
    if (text.trim() !== '') {
      try {
        args = JSON.parse(text) as unknown;
      } catch (e) {
        this.serviceArgs = { ...this.serviceArgs, [service]: { text, error: `${t('console.invalidJson')}: ${e instanceof Error ? e.message : String(e)}` } };
        return;
      }
    }
    this.serviceArgs = { ...this.serviceArgs, [service]: { text, error: '' } };
    this.emit('vs-invoke', { service, args });
  }

  private renderServices(): unknown {
    if (this.services.length === 0) return html`<div class="empty">${t('console.noServices')}</div>`;
    return html`<div class="services">
      ${this.services.map((s) => {
        const state = this.serviceArgs[s];
        return html`<div class="service">
          <label class="mono" for="svc-${s}">${s}</label>
          <div><textarea id="svc-${s}" spellcheck="false" placeholder="{}" aria-label=${t('console.args', { name: s })}
            aria-invalid=${state?.error ? 'true' : 'false'} .value=${state?.text ?? ''}
            @input=${(e: Event) => { this.serviceArgs = { ...this.serviceArgs, [s]: { text: (e.target as HTMLTextAreaElement).value, error: '' } }; }}></textarea>
            ${state?.error ? html`<div class="error-text" role="alert">${state.error}</div>` : nothing}</div>
          <button class="btn small" @click=${() => this.invoke(s)}>${icon('play')}${t('console.invoke')}</button>
        </div>`;
      })}
    </div>`;
  }

  private renderLog(list: readonly ConsoleEntry[], label: string): unknown {
    return html`<ol class="log" aria-label=${label}>
      ${list.map((e) => html`<li class=${e.level}><span>${time(e.time)}</span><span class="lvl ${e.level}">${e.level}</span><span>${e.text}</span></li>`)}
    </ol>`;
  }

  private renderConsole(): unknown {
    const visible = this.entries.filter((e) => e.origin !== 'extension' && this.levels.has(e.level));
    const extension = this.entries.filter((e) => e.origin === 'extension' && this.levels.has(e.level));
    const group = extension.length === 0 ? nothing : html`
      <details class="extension">
        <summary>${t('console.extension', { count: extension.length })}</summary>
        <div class="hint">${t('console.extensionHint')}</div>
        ${this.renderLog(extension, t('console.extension', { count: extension.length }))}
      </details>`;
    return html`
      <div class="toolbar" role="group" aria-label=${t('console.levels')}>
        ${LEVELS.map((l) => html`<label class="switch"><input type="checkbox" .checked=${this.levels.has(l)} @change=${(e: Event) => {
          const next = new Set(this.levels);
          if ((e.target as HTMLInputElement).checked) next.add(l); else next.delete(l);
          this.levels = next;
        }}>${l}</label>`)}
        <span class="spacer"></span>
        <button class="btn small" ?disabled=${this.entries.length === 0} @click=${() => this.emit('vs-clear', { what: 'console' })}>${t('console.clear')}</button>
      </div>
      ${visible.length === 0 ? html`<div class="empty">${t('console.noOutput')}</div>` : this.renderLog(visible, t('console.tab.console'))}
      ${group}
    `;
  }

  private renderProblems(): unknown {
    if (this.problems.length === 0) return html`<div class="empty">${t('console.noProblems')}</div>`;
    return html`<ul class="problems" aria-label=${t('console.tab.problems')}>
      ${this.problems.map((p) => html`<li><button @click=${() => this.emit('vs-problem', { problem: p })}>
        <span class="sev-${p.severity}">${icon(p.severity === 'error' ? 'error' : 'alert')}<span class="sr-only">${p.severity}</span></span>
        <span class="src">${t(`problem.${p.source}`)}</span>
        <span><span style="white-space: pre-wrap">${p.message}</span>
          ${p.path || p.line ? html`<br><span class="where">${p.path ?? ''}${p.line ? ` ${p.doc === 'manifest' ? 'manifest.json' : p.doc === 'css' ? 'widget.css' : 'widget.js'}:${p.line}${p.column ? `:${p.column}` : ''}` : ''}</span>` : nothing}</span>
      </button></li>`)}
    </ul>`;
  }

  override render(): unknown {
    const errors = this.problems.filter((p) => p.severity === 'error').length;
    // Output of browser extensions is not the widget's: not counted (the Console tab lists it in its own group).
    const widgetEntries = this.entries.filter((e) => e.origin !== 'extension');
    const consoleErrors = widgetEntries.filter((e) => e.level === 'error').length;
    const counts: Record<TabKey, unknown> = {
      props: nothing,
      events: this.events.length ? html`<span class="badge">${this.events.length}</span>` : nothing,
      services: nothing,
      console: widgetEntries.length ? html`<span class="badge ${consoleErrors ? 'error' : ''}">${widgetEntries.length}</span>` : nothing,
      problems: this.problems.length ? html`<span class="badge ${errors ? 'error' : ''}">${this.problems.length}</span>` : nothing,
    };
    return html`
      <div class="tabs" role="tablist" aria-label=${t('console.aria')} @keydown=${this.onTabKey}>
        ${TABS.map((k) => html`<button role="tab" id="ctab-${k}" aria-controls="cpanel" aria-selected=${k === this.tab ? 'true' : 'false'}
          tabindex=${k === this.tab ? 0 : -1} @click=${() => { this.tab = k; }}>${t(`console.tab.${k}`)}${counts[k]}</button>`)}
      </div>
      <div class="panel" id="cpanel" role="tabpanel" aria-labelledby="ctab-${this.tab}">
        ${this.tab === 'props' ? this.renderProps()
          : this.tab === 'events' ? this.renderEvents()
          : this.tab === 'services' ? this.renderServices()
          : this.tab === 'console' ? this.renderConsole()
          : this.renderProblems()}
      </div>
    `;
  }
}
