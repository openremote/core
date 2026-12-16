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
 * Dialogs and the drag to bind popover of the View Builder: conflict, unsaved changes, view parameters, "Configure
 * bindings" (the keyboard alternative of every bind drag: two lists, source and target), confirmation of a test
 * write, and the popover that opens where a bind drag was dropped.
 */
import { html, nothing, type TemplateResult } from 'lit';
import { live } from 'lit/directives/live.js';
import { BASE_TYPES, type BaseType } from '../core/base-types.js';
import { themeEditHash } from '../shell/routes.js';
import { icon } from '../ui/icons.js';
import { t } from '../ui/i18n.js';
import { usageApiOf } from '../packaging/where-used.js';
import {
  bindingFor, customPath, deliverAsOptions, eventLinkFor, servicesOn, targetsFor, targetsOnData,
  targetsOnParameters, targetsOnWidget, type BindDrag, type PathOption, type ValueDrag,
} from './bind.js';
import {
  PARAMETER_NAME_PATTERN, endpointsOf, type ActionEndpoint, type Area, type Candidate, type ParameterDefs,
} from './model/index.js';
import type { OrViewBuilder } from './view-builder.js';

export interface ParameterRow { name: string; baseType: BaseType; def: string; required: boolean }

export type Dialog =
  | { kind: 'conflict'; action: 'save' | 'publish'; updatedBy: string; updatedAt: string; revision: number }
  | { kind: 'leave'; resolve: (ok: boolean) => void }
  | { kind: 'parameters'; rows: ParameterRow[]; error: string }
  | { kind: 'confirm-write'; key: string }
  | { kind: 'page-settings'; layout: string; themeId: string; useLayoutTheme: boolean; error: string; busy: boolean }
  | {
    kind: 'bindings';
    /** `area|id|property` of the chosen source ('' = none). */
    sourceKey: string;
    /** Index into the path options; -1 = the custom path. */
    pathIndex: number;
    custom: string;
    /** `area|id|property` of the chosen target. */
    targetKey: string;
    onlySelection: boolean;
    deliverAs: BaseType;
    /** `area|id|event` of the chosen trigger. */
    triggerKey: string;
    /** `area|id|service` of the chosen handler. */
    serviceKey: string;
    /** The user agreed to replace the current binding of the target. */
    confirm: boolean;
    message: string;
  };

export interface Popover {
  /** Anchor point (the drop point, viewport coordinates); the popover is placed next to it inside the visible area. */
  x: number;
  y: number;
  drag: BindDrag;
  on: { kind: 'widget'; id: string } | { kind: 'data'; key: string } | { kind: 'params' };
  /** Index into the path options (`OrViewBuilder.pathOptionsFor`); -1 = the custom path. */
  pathIndex: number;
  custom: string;
  deliverAs: BaseType;
  /** A target that has a source already: asks before replacing. */
  confirm: Candidate | undefined;
  message: string;
}

const split = (key: string): [Area, string, string] => key.split('|') as [Area, string, string];

/** A sub path that stands for "some field" while the user has not typed a valid one (lists the possible targets). */
const ANY_FIELD = 'field';

// ---------------------------------------------------------------------------------------------------------------
// "Use": how to read a dragged value (the same choices in the popover and in the Configure bindings dialog)

interface PathState { pathIndex: number; custom: string }

/**
 * The choices to read a value: the whole value, every known field (with its base type when known), another field
 * typed by name, and for an asset attributes source "Load fields". The text box is one stable element: a key stroke
 * updates the state and re-renders, but nothing re-creates or re-focuses the box. Enter in the box calls `onEnter`
 * (the caller moves the focus to the targets).
 */
function renderPathChoices(b: OrViewBuilder, drag: ValueDrag, state: PathState, idPrefix: string,
  update: (patch: Partial<PathState>) => void, onEnter: () => void): TemplateResult | typeof nothing {
  const options = b.pathOptionsFor(drag);
  const withFields = options.length > 1 || drag.baseType === 'JSON' || drag.baseType === 'DATATABLE' || drag.baseType === 'ANY';
  if (!withFields) return nothing;
  const loadKey = b.loadableSource(drag);
  const load = loadKey ? b.fieldLoads[loadKey] : undefined;
  return html`<fieldset class="use"><legend>${t('b.read')}</legend>
    ${options.map((o, i) => html`<label class="radio"><input type="radio" name="${idPrefix}-path" .checked=${state.pathIndex === i}
      @change=${() => update({ pathIndex: i })}><span>${o.whole ? t('b.wholeValue', { type: o.baseType }) : o.label}</span>
      ${!o.whole && o.fieldType ? html`<span class="bt" title=${t('b.fieldType')}>${o.fieldType}</span>` : nothing}</label>`)}
    <div class="other">
      <label class="radio"><input type="radio" name="${idPrefix}-path" .checked=${state.pathIndex === -1}
        @change=${() => update({ pathIndex: -1 })}>${t('b.otherField')}</label>
      <input type="text" id="${idPrefix}-field" class="field-name" aria-label=${t('b.otherFieldLabel')} autocomplete="off" spellcheck="false"
        placeholder=${drag.baseType === 'DATATABLE' ? '[0].name' : 'temperature'} .value=${live(state.custom)}
        @focus=${() => { if (state.pathIndex !== -1) update({ pathIndex: -1 }); }}
        @input=${(e: Event) => update({ pathIndex: -1, custom: (e.target as HTMLInputElement).value })}
        @keydown=${(e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); onEnter(); } }}>
    </div>
    ${options.length === 1 && load?.state !== 'done' ? html`<div class="muted note">${loadKey ? t('b.noKnownFieldsLoad') : t('b.noKnownFields')}</div>` : nothing}
    ${loadKey ? html`<div class="row load">
      <button type="button" class="btn small" ?disabled=${load?.state === 'loading'} @click=${() => void b.loadFields(loadKey)}>
        ${icon('download')}${load?.state === 'done' ? t('b.reloadFields') : t('b.loadFields')}</button>
      <span class="muted note" role="status">${load?.state === 'loading' ? t('b.loadingFields')
        : load?.state === 'done' ? t(load.query ? 'b.queryFieldsOf' : 'b.fieldsOf', { count: load.fields.length, asset: load.asset })
        : load?.state === 'error' ? html`<span class="error-text">${load.message}</span>`
        : t(b.doc?.content.Data[loadKey]?.SourceType === 'ASSET_QUERY' ? 'b.loadQueryFieldsHint' : 'b.loadFieldsHint')}</span>
    </div>` : nothing}
  </fieldset>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Popover

function popoverTargets(b: OrViewBuilder, p: Popover, path: PathOption | undefined): Candidate[] {
  // While no valid field name is typed, the targets of "some field" are listed (disabled).
  if (!b.doc || p.drag.kind !== 'value' || !path) return [];
  const v = p.drag;
  switch (p.on.kind) {
    case 'widget': return targetsOnWidget(b.doc, b.catalog, v, p.on.id, path);
    case 'data': return targetsOnData(b.doc, b.catalog, v, p.on.key, path);
    default: return targetsOnParameters(b.doc, b.catalog, v, path);
  }
}

function popoverServices(b: OrViewBuilder, p: Popover): ActionEndpoint[] {
  if (!b.doc) return [];
  if (p.on.kind === 'widget') return servicesOn(b.doc, b.catalog, 'UI', p.on.id);
  if (p.on.kind === 'data') return servicesOn(b.doc, b.catalog, 'Data', p.on.key);
  return [];
}

function whereText(b: OrViewBuilder, p: Popover): string {
  if (p.on.kind === 'widget') return b.labelOf(p.on.id);
  if (p.on.kind === 'data') return p.on.key;
  return t('b.parameters');
}

export function renderPopover(b: OrViewBuilder): TemplateResult | typeof nothing {
  const p = b.bindPopover;
  if (!p || !b.doc) return nothing;
  const close = (): void => { b.bindPopover = undefined; };
  const keys = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  };
  // Position and maximum height are set by `OrViewBuilder.placePopover` after every render.
  const style = 'left:0;top:0';
  if (p.confirm) {
    const c = p.confirm;
    return html`<div class="popover" role="dialog" aria-modal="false" aria-label=${t('b.replaceTitle')} style=${style} @keydown=${keys}>
      <h3>${t('b.replaceTitle')}</h3>
      <div>${t('b.replaceText', { target: c.label, source: c.boundBy ? `${c.boundBy.SourceId} . ${c.boundBy.SourceProperty}` : '' })}</div>
      <div class="row"><button class="btn small" @click=${() => { b.bindPopover = { ...(b.bindPopover ?? p), confirm: undefined }; }}>${t('common.cancel')}</button>
        <button class="btn small primary" @click=${() => b.choose(c, true)}>${t('b.replace')}</button></div>
    </div>`;
  }
  if (p.drag.kind === 'event') {
    const services = popoverServices(b, p);
    return html`<div class="popover" role="dialog" aria-modal="false" aria-label=${t('b.linkTitle', { event: p.drag.label })} style=${style} @keydown=${keys}>
      <h3>${t('b.linkTitle', { event: p.drag.label })}</h3>
      <div class="muted" style="font-size:12px">${t('b.linkOn', { where: whereText(b, p) })}</div>
      ${services.length === 0 ? html`<div class="empty-note">${t('b.noServices')}</div>`
        : services.map((s) => html`<button class="opt" @click=${() => b.choose(s)}>${icon('event')}<span>${s.name}</span></button>`)}
      <div class="row"><button class="btn small" @click=${close}>${t('common.cancel')}</button></div>
    </div>`;
  }
  const drag = p.drag;
  const path = b.popoverPath();
  const typing = !path && p.pathIndex === -1;
  const targets = popoverTargets(b, p, path ?? (typing ? customPath(drag, ANY_FIELD) : undefined));
  const anyTarget = targets.some((c) => c.baseType === 'ANY');
  const sourceType = path?.baseType ?? (typing ? 'ANY' : drag.baseType);
  const deliver = anyTarget ? deliverAsOptions(sourceType, { baseType: 'ANY' } as Candidate, b.catalog.conversion) : [];
  // Handlers read the current popover: several events can come before the next render.
  const update = (patch: Partial<Popover>): void => {
    const cur = b.bindPopover ?? p;
    b.bindPopover = { ...cur, message: '', ...patch };
  };
  const firstTarget = (): void => {
    const opt = b.renderRoot.querySelector('.popover .opt:not([disabled])') as HTMLElement | null;
    if (opt) opt.focus();
    else update({ message: t('b.badPath') });
  };
  return html`<div class="popover" role="dialog" aria-modal="false" aria-label=${t('b.bindTitle', { source: drag.label })} style=${style} @keydown=${keys}>
    <h3>${t('b.bindTitle', { source: drag.label })}</h3>
    <div class="muted" style="font-size:12px">${t('b.bindOn', { where: whereText(b, p) })}</div>
    ${renderPathChoices(b, drag, p, 'pop', update, firstTarget)}
    ${deliver.length > 1 ? html`<label class="radio" style="gap:6px">${t('b.deliverAs')}
      <select .value=${p.deliverAs} @change=${(e: Event) => update({ deliverAs: (e.target as HTMLSelectElement).value as BaseType })}>
        ${deliver.map((d) => html`<option value=${d} ?selected=${d === p.deliverAs}>${d === 'ANY' ? t('b.deliverUnchanged') : d}</option>`)}</select></label>` : nothing}
    <fieldset><legend>${t('b.bindTo')}</legend>
      ${!path && !typing ? html`<div class="error-text">${t('b.badPath')}</div>` : nothing}
      ${typing ? html`<div class="muted note" id="pop-needs-field">${t('b.enterField')}</div>` : nothing}
      ${(path || typing) && targets.length === 0 ? html`<div class="empty-note">${t('b.noTargets', { type: sourceType })}</div>` : nothing}
      ${targets.map((c) => html`<button class="opt" ?disabled=${!path} aria-describedby=${typing ? 'pop-needs-field' : nothing}
          @click=${() => b.choose(c)}>${icon('link')}<span>${c.property.replace(/^Parameters\./, '')}</span>
          ${c.boundBy ? html`<span class="note">${t('b.replaces', { source: c.boundBy.SourceId })}</span>` : nothing}
          ${c.conversion === 'conditional' ? html`<span class="note">${t('b.converted')}</span>` : nothing}
          <span class="bt">${c.baseType}</span></button>`)}
    </fieldset>
    ${p.message ? html`<div class="error-text" role="alert">${p.message}</div>` : nothing}
    <div class="row"><button class="btn small" @click=${close}>${t('common.cancel')}</button></div>
  </div>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Dialogs

export function renderDialog(b: OrViewBuilder): TemplateResult | typeof nothing {
  const d = b.dialog;
  if (!d) return nothing;
  switch (d.kind) {
    case 'conflict':
      return html`<header>${t('dialog.conflict.title')}</header>
        <div class="body"><p>${t('b.conflictText', { user: d.updatedBy, time: new Date(d.updatedAt).toLocaleString() })}</p>
          <p class="hint">${t('dialog.conflict.hint')}</p></div>
        <footer><button class="btn" @click=${() => b.cancelDialog()}>${t('common.cancel')}</button>
          <button class="btn" @click=${() => void b.resolveConflict('reload')}>${t('dialog.conflict.reload')}</button>
          <button class="btn danger" autofocus @click=${() => void b.resolveConflict('overwrite')}>${t('dialog.conflict.overwrite')}</button></footer>`;
    case 'leave': {
      const finish = (ok: boolean): void => { b.dialog = undefined; d.resolve(ok); };
      return html`<header>${t('dialog.leave.title')}</header>
        <div class="body"><p>${t('b.leaveText', { name: b.displayText(b.meta?.displayName ?? '') })}</p></div>
        <footer><button class="btn" autofocus @click=${() => finish(false)}>${t('b.leaveStay')}</button>
          <button class="btn danger" @click=${() => { b.discardChanges(); finish(true); }}>${t('b.leaveDiscard')}</button>
          <button class="btn primary" @click=${async () => { b.dialog = undefined; d.resolve(await b.save()); }}>${t('b.leaveSave')}</button></footer>`;
    }
    case 'confirm-write':
      return html`<header>${t('b.confirmWriteTitle')}</header>
        <div class="body"><p>${t('b.confirmWriteText', { key: d.key })}</p></div>
        <footer><button class="btn" autofocus @click=${() => b.cancelDialog()}>${t('common.cancel')}</button>
          <button class="btn danger" @click=${() => { b.dialog = undefined; void b.testSource(d.key, true); }}>${t('b.confirmWrite')}</button></footer>`;
    case 'parameters':
      return renderParameters(b, d);
    case 'page-settings':
      return renderPageSettings(b, d);
    case 'bindings':
      return renderBindingsDialog(b, d);
  }
}

/**
 * "Page settings" (docs/navigation.md, "`view-slot`", docs/presentation.md, "Builder warnings"): the layout a page is shown in (or none), the view's own
 * theme (or none: the realm default), and for a page "Use the layout's theme". A layout has no layout of its own; its
 * theme is what the pages shown in it inherit. No menu editing here.
 */
function renderPageSettings(b: OrViewBuilder, d: Extract<Dialog, { kind: 'page-settings' }>): TemplateResult {
  const isLayout = b.meta?.viewType === 'LAYOUT';
  const layouts = (b.realmViews ?? []).filter((v) => v.viewType === 'LAYOUT');
  const themes = Array.isArray(b.themeChoices) ? b.themeChoices : [];
  const current = (): typeof d => (b.dialog?.kind === 'page-settings' ? b.dialog : d);
  const known = d.layout === '' || layouts.some((v) => v.id === d.layout);
  const themeKnown = d.themeId === '' || themes.some((x) => x.id === d.themeId);
  const theme = themes.find((x) => x.id === d.themeId);
  const submit = (e: Event): void => {
    e.preventDefault();
    const c = current();
    void b.savePageSettings(c.layout, { themeId: c.themeId, useLayoutTheme: c.useLayoutTheme });
  };
  return html`<form @submit=${submit}><header>${t(isLayout ? 'b.layoutSettingsTitle' : 'b.pageSettingsTitle')}</header>
    <div class="body">
      <p class="hint">${t(isLayout ? 'b.layoutSettingsText' : 'b.pageSettingsText')}</p>
      <div class="form">
        ${isLayout ? nothing : html`<label for="ps-layout">${t('b.runInLayout')}</label>
        <div class="ctl"><select id="ps-layout" autofocus .value=${live(d.layout)} ?disabled=${d.busy} aria-describedby="ps-layout-hint"
          @change=${(e: Event) => { b.dialog = { ...current(), layout: (e.target as HTMLSelectElement).value, error: '' }; }}>
          <option value="" ?selected=${d.layout === ''}>${t('b.pageSettingsNone')}</option>
          ${known ? nothing : html`<option value=${d.layout} selected>${d.layout}</option>`}
          ${layouts.map((v) => html`<option value=${v.id} ?selected=${v.id === d.layout}>${b.displayText(v.displayName)} (${v.name})${v.status === 'PUBLISHED' ? '' : ` · ${t('status.draft')}`}</option>`)}
        </select></div>
        <div id="ps-layout-hint" class="hint full" data-hint="run-in-layout">${t('b.runInLayoutHint')}</div>`}
        <label for="ps-theme">${t('b.theme')}</label>
        <div class="ctl"><select id="ps-theme" ?autofocus=${isLayout} .value=${live(d.themeId)} ?disabled=${d.busy || b.themeChoices === 'loading'} aria-describedby="ps-theme-hint"
          @change=${(e: Event) => { b.dialog = { ...current(), themeId: (e.target as HTMLSelectElement).value, error: '' }; }}>
          <option value="" ?selected=${d.themeId === ''}>${t('b.themeNone')}</option>
          ${themeKnown ? nothing : html`<option value=${d.themeId} selected>${t('b.themeUnknown')}</option>`}
          ${themes.map((x) => html`<option value=${x.id} ?selected=${x.id === d.themeId}>${x.displayName || x.name}${x.isDefault ? ` (${t('th.defaultBadge')})` : ''}</option>`)}
        </select>${theme && b.session?.can.writeViews ? html`<a class="btn small" data-action="edit-theme" href=${themeEditHash(theme.name)} title=${t('b.editThemeHint', { name: theme.name })}
          @click=${(e: MouseEvent) => {
            if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
            const open = new CustomEvent('vs-open-theme', { detail: { theme: theme.name }, bubbles: true, composed: true, cancelable: true });
            b.dialog = undefined;
            if (!b.dispatchEvent(open)) e.preventDefault();
          }}>${icon('edit')}${t('b.editTheme')}</a>` : nothing}</div>
        <div id="ps-theme-hint" class="hint full">${b.themeChoices === 'refused' ? t('b.themesRefused') : t(isLayout ? 'b.layoutThemeHint' : 'b.themeHint')}</div>
        ${isLayout ? nothing : html`<span></span><div class="ctl"><label class="check-inline"><input type="checkbox" id="ps-use-layout-theme" .checked=${d.useLayoutTheme}
          ?disabled=${d.busy} aria-describedby="ps-use-hint" @change=${(e: Event) => { b.dialog = { ...current(), useLayoutTheme: (e.target as HTMLInputElement).checked, error: '' }; }}>
          ${t('b.useLayoutTheme')}</label></div>
        <div id="ps-use-hint" class="hint full">${t(d.layout ? 'b.useLayoutThemeHint' : 'b.useLayoutThemeNoLayout')}</div>`}
      </div>
      ${!isLayout && b.realmViews === undefined ? html`<div class="muted" role="status">${t('common.loading')}</div>`
        : !isLayout && layouts.length === 0 ? html`<div class="empty-note">${t('b.pageSettingsNoLayouts')}</div>` : nothing}
      ${d.error ? html`<div class="error-text" role="alert">${d.error}</div>` : nothing}
      ${b.meta ? html`<div class="field" @vs-usage-navigate=${() => b.cancelDialog()}><span class="label">${t('use.title', { name: b.displayText(b.meta.displayName) })}</span>
        <vs-where-used kind="view" ref=${b.meta.name} .api=${usageApiOf(b.packagingClient ?? b.apiClient)} .label=${(x: string) => b.displayText(x)}></vs-where-used></div>` : nothing}
    </div>
    <footer><button type="button" class="btn" @click=${() => b.cancelDialog()}>${t('common.cancel')}</button>
      <button type="submit" class="btn primary" ?disabled=${d.busy}>${d.busy ? t('studio.saving') : t('b.save')}</button></footer></form>`;
}

function parseDefault(row: ParameterRow): { ok: true; value: unknown } | { ok: false; error: string } {
  const text = row.def.trim();
  if (text === '') return { ok: true, value: undefined };
  switch (row.baseType) {
    case 'STRING':
    case 'DATETIME':
      return { ok: true, value: row.def };
    case 'NUMBER': {
      const n = Number(text);
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, error: t('b.param.number', { name: row.name }) };
    }
    case 'BOOLEAN':
      return text === 'true' || text === 'false' ? { ok: true, value: text === 'true' } : { ok: false, error: t('b.param.boolean', { name: row.name }) };
    default:
      try {
        return { ok: true, value: JSON.parse(text) as unknown };
      } catch {
        return row.baseType === 'ANY' ? { ok: true, value: row.def } : { ok: false, error: t('b.param.json', { name: row.name }) };
      }
  }
}

function renderParameters(b: OrViewBuilder, d: Extract<Dialog, { kind: 'parameters' }>): TemplateResult {
  // Handlers read the current dialog: several events can come before the next render.
  const current = (): typeof d => (b.dialog?.kind === 'parameters' ? b.dialog : d);
  const update = (i: number, patch: Partial<ParameterRow>): void => {
    const cur = current();
    const rows = cur.rows.map((r, j) => (j === i ? { ...r, ...patch } : r));
    b.dialog = { ...cur, rows, error: '' };
  };
  const save = (e: Event): void => {
    e.preventDefault();
    const d = current();
    const defs: ParameterDefs = {};
    for (const r of d.rows) {
      const name = r.name.trim();
      if (!PARAMETER_NAME_PATTERN.test(name)) { b.dialog = { ...d, error: t('b.param.name', { name: name || '…' }) }; return; }
      if (defs[name]) { b.dialog = { ...d, error: t('b.param.duplicate', { name }) }; return; }
      const v = parseDefault({ ...r, name });
      if (!v.ok) { b.dialog = { ...d, error: v.error }; return; }
      defs[name] = { baseType: r.baseType, ...(v.value === undefined ? {} : { default: v.value }), ...(r.required ? { required: true } : {}) };
    }
    const removed = Object.keys(b.doc?.parameters ?? {}).filter((n) => !defs[n]);
    const bound = (b.doc?.content.DataBindings ?? []).filter((x) => (x.SourceArea === 'View' && removed.includes(x.SourceProperty)) || (x.TargetArea === 'View' && removed.includes(x.TargetProperty)));
    if (b.setParameters(defs)) {
      b.dialog = undefined;
      b.announce(bound.length ? t('b.paramsSavedRemoved', { count: bound.length }) : t('b.paramsSaved'));
    } else {
      b.dialog = { ...d, error: b.live };
    }
  };
  return html`<form @submit=${save}><header>${t('b.parametersTitle')}</header>
    <div class="body">
      <p class="hint">${t('b.parametersText')}</p>
      ${d.rows.length === 0 ? html`<div class="empty-note">${t('b.noParameters')}</div>` : html`<div class="param-grid" role="group" aria-label=${t('b.parameters')}>
        <span class="head">${t('dialog.name')}</span><span class="head">${t('b.baseType')}</span><span class="head">${t('b.default')}</span><span class="head">${t('b.required')}</span><span></span>
        ${d.rows.map((r, i) => html`
          <input type="text" aria-label=${t('b.param.nameAria', { n: i + 1 })} .value=${r.name} ?autofocus=${i === 0} @input=${(e: Event) => update(i, { name: (e.target as HTMLInputElement).value })}>
          <select aria-label=${t('b.param.typeAria', { n: i + 1 })} .value=${r.baseType} @change=${(e: Event) => update(i, { baseType: (e.target as HTMLSelectElement).value as BaseType })}>
            ${BASE_TYPES.map((bt) => html`<option value=${bt} ?selected=${bt === r.baseType}>${bt}</option>`)}</select>
          <input type="text" aria-label=${t('b.param.defaultAria', { n: i + 1 })} .value=${r.def} placeholder=${t('b.none')} @input=${(e: Event) => update(i, { def: (e.target as HTMLInputElement).value })}>
          <input type="checkbox" aria-label=${t('b.param.requiredAria', { n: i + 1 })} .checked=${r.required} @change=${(e: Event) => update(i, { required: (e.target as HTMLInputElement).checked })}>
          <button type="button" class="mini" aria-label=${t('b.param.removeAria', { n: i + 1 })} title=${t('b.param.remove')} @click=${() => { const cur = current(); b.dialog = { ...cur, rows: cur.rows.filter((_r, j) => j !== i) }; }}>${icon('delete')}</button>`)}
      </div>`}
      <div><button type="button" class="btn small" @click=${() => { const cur = current(); b.dialog = { ...cur, rows: [...cur.rows, { name: '', baseType: 'STRING', def: '', required: false }] }; }}>${icon('add')}${t('b.param.add')}</button></div>
      ${d.error ? html`<div class="error-text" role="alert">${d.error}</div>` : nothing}
    </div>
    <footer><button type="button" class="btn" @click=${() => b.cancelDialog()}>${t('common.cancel')}</button>
      <button type="submit" class="btn primary" ?autofocus=${d.rows.length === 0}>${t('b.apply')}</button></footer></form>`;
}

function renderBindingsDialog(b: OrViewBuilder, d: Extract<Dialog, { kind: 'bindings' }>): TemplateResult {
  const doc = b.doc;
  if (!doc) return html``;
  const all = endpointsOf(doc, b.catalog);
  // The one selection of the builder: widgets, or a data source (never both).
  const near = (area: Area, id: string): boolean => (area === 'UI' && b.selection.includes(id)) || (area === 'Data' && b.selectedData === id);
  const what = b.selectionText();
  const filtering = d.onlySelection && what !== undefined;
  const sources = all.sources.filter((s) => !filtering || near(s.area, s.id) || `${s.area}|${s.id}|${s.property}` === d.sourceKey);
  // Handlers read the current dialog: several events can come before the next render.
  const set = (patch: Partial<typeof d>): void => {
    const cur = b.dialog?.kind === 'bindings' ? b.dialog : d;
    b.dialog = { ...cur, message: '', ...patch };
  };
  const chosen = all.sources.find((s) => `${s.area}|${s.id}|${s.property}` === d.sourceKey);
  const drag: ValueDrag | undefined = chosen ? { kind: 'value', area: chosen.area, id: chosen.id, property: chosen.property, baseType: chosen.baseType, label: chosen.label } : undefined;
  const options = drag ? b.pathOptionsFor(drag) : [];
  const path: PathOption | undefined = drag ? (d.pathIndex === -1 ? customPath(drag, d.custom) : options[d.pathIndex]) : undefined;
  const typing = !!drag && !path && d.pathIndex === -1;
  // While a field name is being typed the targets of "some field" stay listed (disabled until the name is valid).
  const listed = drag ? (path ?? (typing ? customPath(drag, ANY_FIELD) : undefined)) : undefined;
  const targets = drag && listed ? targetsFor(doc, b.catalog, drag, listed) : [];
  const target = targets.find((c) => `${c.area}|${c.id}|${c.property}` === d.targetKey);
  const deliver = target && target.baseType === 'ANY' && path ? deliverAsOptions(path.baseType, target, b.catalog.conversion) : [];
  const bind = (): void => {
    if (!drag || !path || !target) { set({ message: t('b.chooseBoth') }); return; }
    if (target.boundBy && !d.confirm) {
      const same = target.boundBy.SourceArea === drag.area && target.boundBy.SourceId === drag.id && target.boundBy.SourceProperty === path.path;
      if (!same) { set({ confirm: true, message: t('b.replaceText', { target: target.label, source: `${target.boundBy.SourceId} . ${target.boundBy.SourceProperty}` }) }); return; }
    }
    if (b.addBinding(bindingFor(drag, path, target, target.baseType === 'ANY' ? d.deliverAs : undefined))) {
      set({ targetKey: '', confirm: false, message: '' });
    } else {
      set({ message: b.live });
    }
  };
  const events = all.events.filter((e) => !filtering || near(e.area, e.id) || `${e.area}|${e.id}|${e.name}` === d.triggerKey);
  const trigger = all.events.find((e) => `${e.area}|${e.id}|${e.name}` === d.triggerKey);
  const service = all.services.find((s) => `${s.area}|${s.id}|${s.name}` === d.serviceKey);
  const link = (): void => {
    if (!trigger || !service) { set({ message: t('b.chooseBoth') }); return; }
    const [area, id, event] = split(d.triggerKey);
    if (b.addEvent(eventLinkFor({ kind: 'event', area, id, event, label: trigger.label }, service))) set({ serviceKey: '' });
    else set({ message: b.live });
  };
  return html`<header>${filtering ? t('b.configureBindingsFor', { what: what ?? '' }) : t('b.configureBindingsAll')}</header>
    <div class="body">
      <p class="hint">${t('b.configureHint')}</p>
      <label class="row" style="font-size:12px;font-weight:400"><input type="checkbox" .checked=${d.onlySelection && what !== undefined} ?disabled=${what === undefined}
        @change=${(e: Event) => set({ onlySelection: (e.target as HTMLInputElement).checked })}>${what === undefined ? t('b.onlySelectionNone') : t('b.onlySelectionOf', { what })}</label>
      <h3 style="margin:4px 0 0;font-size:14px">${t('b.valueBindings')}</h3>
      <div class="lists">
        <div class="field"><label for="bd-src">${t('b.source')}</label>
          <select id="bd-src" size="10" autofocus @change=${(e: Event) => set({ sourceKey: (e.target as HTMLSelectElement).value, pathIndex: 0, custom: '', targetKey: '', confirm: false })}>
            ${sources.map((s) => { const k = `${s.area}|${s.id}|${s.property}`; return html`<option value=${k} ?selected=${k === d.sourceKey}>${s.label} (${s.baseType})</option>`; })}
          </select>
          ${drag ? renderPathChoices(b, drag, d, 'bd', (patch) => set({ ...patch, targetKey: '', confirm: false }),
            () => (b.renderRoot.querySelector('#bd-tgt') as HTMLElement | null)?.focus()) : nothing}
        </div>
        <div class="field"><label for="bd-tgt">${t('b.target')}</label>
          ${typing ? html`<div class="muted note" id="bd-needs-field">${t('b.enterField')}</div>` : nothing}
          <select id="bd-tgt" size="10" ?disabled=${!drag || !path} aria-describedby=${typing ? 'bd-needs-field' : nothing}
            @change=${(e: Event) => set({ targetKey: (e.target as HTMLSelectElement).value, confirm: false })}>
            ${targets.map((c) => { const k = `${c.area}|${c.id}|${c.property}`; return html`<option value=${k} ?selected=${k === d.targetKey}>${c.label} (${c.baseType})${c.boundBy ? ` · ${t('b.replaces', { source: c.boundBy.SourceId })}` : ''}</option>`; })}
          </select>
          ${drag && path && targets.length === 0 ? html`<div class="empty-note">${t('b.noTargets', { type: path.baseType })}</div>` : nothing}
          ${deliver.length > 1 ? html`<label for="bd-as">${t('b.deliverAs')}</label>
            <select id="bd-as" @change=${(e: Event) => set({ deliverAs: (e.target as HTMLSelectElement).value as BaseType })}>
              ${deliver.map((x) => html`<option value=${x} ?selected=${x === d.deliverAs}>${x === 'ANY' ? t('b.deliverUnchanged') : x}</option>`)}</select>` : nothing}
        </div>
      </div>
      <div class="row"><button class="btn primary small" ?disabled=${!target || !path} @click=${bind}>${icon('link')}${d.confirm ? t('b.replace') : t('b.bind')}</button></div>
      <h3 style="margin:8px 0 0;font-size:14px">${t('b.eventLinks')}</h3>
      <div class="lists">
        <div class="field"><label for="bd-ev">${t('b.trigger')}</label>
          <select id="bd-ev" size="6" @change=${(e: Event) => set({ triggerKey: (e.target as HTMLSelectElement).value })}>
            ${events.map((x) => { const k = `${x.area}|${x.id}|${x.name}`; return html`<option value=${k} ?selected=${k === d.triggerKey}>${x.label}</option>`; })}</select></div>
        <div class="field"><label for="bd-sv">${t('b.handler')}</label>
          <select id="bd-sv" size="6" ?disabled=${!trigger} @change=${(e: Event) => set({ serviceKey: (e.target as HTMLSelectElement).value })}>
            ${all.services.map((x) => { const k = `${x.area}|${x.id}|${x.name}`; return html`<option value=${k} ?selected=${k === d.serviceKey}>${x.label}</option>`; })}</select></div>
      </div>
      <div class="row"><button class="btn primary small" ?disabled=${!trigger || !service} @click=${link}>${icon('event')}${t('b.link')}</button></div>
      ${d.message ? html`<div class=${d.confirm ? 'notice warn' : 'error-text'} role="alert">${d.message}</div>` : nothing}
    </div>
    <footer><button class="btn" @click=${() => b.cancelDialog()}>${t('b.close')}</button></footer>`;
}
