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
 * Side panels of the View Builder (docs/views.md, "The View Builder"): left Widgets palette and Explorer tree, right Properties, Data,
 * Bindings and Problems. Render functions over the builder element; every change goes through its commands.
 */
import { html, nothing, type TemplateResult } from 'lit';
import type { BaseType } from '../core/base-types.js';
import { buildFormFields, formatFieldValue, parseFieldInput, type FormField } from '../core/props-form.js';
import { NAME_PATTERN, type WidgetSummary } from '../core/types.js';
import { isReservedMenuName, isReservedPresentationName, menuEditHash, stateEditHash, themeEditHash } from '../shell/routes.js';
import { QUERY_LIVE_MAX_ASSETS } from '../runtime/data-sources.js';
import { LAYOUT_PROPERTIES_BY_KIND } from '../runtime/layout.js';
import { hasOwnPopup } from '../ui/a11y.js';
import { icon, widgetIcon } from '../ui/icons.js';
import { t } from '../ui/i18n.js';
import { endpointText, type BindDrag, type ValueDrag } from './bind.js';
import {
  DATA_SOURCE_KEY_PATTERN, LOCATION_FIELDS, LOCATION_ID, SESSION_FIELDS, SESSION_ID, SOURCE_TYPES, VIEW_EVENTS, bindingOfTarget, parametersOf, ruleInfo,
  type Binding, type ConfigFieldDescriptor, type DataSourceDef, type EventLink, type SourceType, type ValidationResult,
  type WidgetNode,
} from './model/index.js';
import { renderColumnsEditor } from './columns-editor.js';
import { renderDependencies } from './dependencies-panel.js';
import type { OrViewBuilder } from './view-builder.js';

// ---------------------------------------------------------------------------------------------------------------
// Shared bits

function tabs<T extends string>(b: OrViewBuilder, label: string, items: Array<[T, string, TemplateResult | typeof nothing]>, current: T,
  select: (tab: T) => void, idPrefix: string): TemplateResult {
  const keys = (e: KeyboardEvent): void => {
    const i = items.findIndex(([k]) => k === current);
    let next = i;
    if (e.key === 'ArrowRight') next = (i + 1) % items.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + items.length) % items.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    else return;
    e.preventDefault();
    const k = items[next]?.[0];
    if (k) {
      select(k);
      void b.updateComplete.then(() => (b.renderRoot.querySelector(`#${idPrefix}-${k}`) as HTMLElement | null)?.focus());
    }
  };
  return html`<div class="tabs" role="tablist" aria-label=${label} @keydown=${keys}>
    ${items.map(([k, text, badge]) => html`<button role="tab" id="${idPrefix}-${k}" data-spring-tab=${k} aria-selected=${k === current ? 'true' : 'false'}
      aria-controls="${idPrefix}-panel" tabindex=${k === current ? '0' : '-1'} title=${text} @click=${() => select(k)}><span class="tab-label">${text}</span>${badge}</button>`)}
  </div>`;
}

/** A draggable binding chip; Enter or Space opens the "Configure bindings" dialog for it (keyboard alternative). */
function chip(b: OrViewBuilder, payload: BindDrag, text: string, baseType?: BaseType): TemplateResult {
  const open = (): void => {
    if (payload.kind === 'value') b.configureBindings({ area: payload.area, id: payload.id, property: payload.property });
    else b.configureBindings(undefined, { area: payload.area, id: payload.id, name: payload.event });
  };
  return html`<span class="dchip ${payload.kind === 'event' ? 'event' : ''}" role="button" tabindex="0"
    title=${payload.kind === 'event' ? t('b.chip.eventHint') : t('b.chip.valueHint')}
    aria-label=${payload.kind === 'event' ? t('b.chip.eventAria', { name: text }) : t('b.chip.valueAria', { name: text })}
    @pointerdown=${(e: PointerEvent) => b.onChipDown(e, payload)}
    @keydown=${(e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }}
    @dblclick=${open}>${icon(payload.kind === 'event' ? 'event' : 'link')}${text}${baseType ? html`<span class="bt">${baseType}</span>` : nothing}</span>`;
}

/**
 * Wheel over a number field or a drop-down in a side panel scrolls the panel. Browsers change the value of a focused
 * number field on wheel (and some change a select) instead of scrolling the page, so the panel seemed stuck while
 * the pointer was over the form: here the panel scrolls by the wheel distance and the value stays as it is.
 */
export function panelWheel(e: WheelEvent): void {
  if (e.ctrlKey || e.defaultPrevented) return;
  const target = e.composedPath()[0];
  const panel = e.currentTarget as HTMLElement | null;
  if (!(target instanceof Element) || !panel) return;
  const isNumber = target.localName === 'input' && (target as HTMLInputElement).type === 'number';
  const isDropDown = target.localName === 'select' && hasOwnPopup(target);
  if (!isNumber && !isDropDown) return;
  e.preventDefault();
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? Math.max(1, panel.clientHeight) : 1;
  panel.scrollTop += e.deltaY * unit;
  panel.scrollLeft += e.deltaX * unit;
}

function bindingSourceText(b: OrViewBuilder, x: Binding): string {
  return b.doc ? endpointText(b.doc, b.catalog, x.SourceArea, x.SourceId, x.SourceProperty) : x.SourceProperty;
}

function bindingTargetText(b: OrViewBuilder, x: Binding): string {
  return b.doc ? endpointText(b.doc, b.catalog, x.TargetArea, x.TargetId, x.TargetProperty) : x.TargetProperty;
}

function boundNote(b: OrViewBuilder, x: Binding): TemplateResult {
  return html`<div class="bound">${icon('link')}<span>${t('b.boundFrom', { source: bindingSourceText(b, x) })}</span>
    <button class="mini" title=${t('b.unbind')} aria-label=${t('b.unbindWhat', { target: x.TargetProperty })} @click=${() => b.removeBinding(x.Id)}>${icon('unlink')}</button></div>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Left: Widgets and Explorer

export function renderLeft(b: OrViewBuilder): TemplateResult {
  return html`<div class="side">
    ${tabs(b, t('b.left'), [['widgets', t('b.tab.widgets'), nothing], ['explorer', t('b.tab.explorer'), nothing]], b.leftTab,
      (k) => { b.leftTab = k; }, 'lt')}
    <div class="panel" id="lt-panel" role="tabpanel" aria-labelledby="lt-${b.leftTab}" @wheel=${panelWheel}>
      ${b.leftTab === 'widgets' ? renderPalette(b) : renderExplorer(b)}
    </div>
  </div>`;
}

function renderPalette(b: OrViewBuilder): TemplateResult {
  const q = b.paletteQuery.trim().toLowerCase();
  const items = b.palette.filter((w) => {
    if (!q) return true;
    const m = b.manifestFor(w.name);
    return [w.name, w.displayName, m?.displayName ?? '', m?.category ?? ''].some((s) => s.toLowerCase().includes(q));
  });
  const groups = new Map<string, WidgetSummary[]>();
  for (const w of items) {
    const cat = b.manifestFor(w.name)?.category || w.category || t('b.otherCategory');
    groups.set(cat, [...(groups.get(cat) ?? []), w]);
  }
  const target = b.insertionPoint();
  return html`<div class="panel-pad">
    <input type="search" placeholder=${t('b.paletteSearch')} aria-label=${t('b.paletteSearch')} .value=${b.paletteQuery}
      @input=${(e: Event) => { b.paletteQuery = (e.target as HTMLInputElement).value; }}>
    <div class="muted" style="font-size:12px">${t('b.paletteHint', { target: b.labelOf(target.parentId) })}</div>
    ${b.palette.length === 0 ? html`<div class="notice">${t('b.paletteEmpty')}</div>` : nothing}
    ${b.palette.length > 0 && items.length === 0 ? html`<div class="empty-note">${t('b.paletteNoMatch')}</div>` : nothing}
    ${[...groups.entries()].sort(([a], [c]) => a.localeCompare(c)).map(([cat, ws]) => html`<div class="palette-group" role="group" aria-label=${cat}>
      <div class="section-head">${cat}</div>
      <div class="palette-items">
        ${ws.sort((a, c) => a.displayName.localeCompare(c.displayName)).map((w) => {
          const m = b.manifestFor(w.name);
          const name = m?.displayName ?? w.displayName;
          // A click only selects the entry (its description shows below); widgets are added by drag and drop, or
          // from the keyboard with Enter or Space (keydown: a button turns Enter into a click, so it is stopped here).
          return html`<button class="palette-item" data-palette=${w.name} title=${t('b.paletteItem', { name, target: b.labelOf(target.parentId) })}
            aria-label=${t('b.paletteItem', { name, target: b.labelOf(target.parentId) })} aria-pressed=${b.paletteSelected === w.name ? 'true' : 'false'}
            aria-describedby=${b.paletteSelected === w.name ? 'palette-info' : nothing}
            @pointerdown=${(e: PointerEvent) => b.onPaletteDown(e, w)}
            @keydown=${(e: KeyboardEvent) => b.onPaletteKey(e, w)}
            @click=${() => { if (!b.justDragged()) b.selectPaletteItem(w.name); }}>${widgetIcon(m?.icon ?? w.icon)}<span>${name}</span></button>`;
        })}
      </div>
    </div>`)}
    ${renderPaletteInfo(b)}
  </div>`;
}

/** The selected palette entry: what it is and how to add it. */
function renderPaletteInfo(b: OrViewBuilder): TemplateResult | typeof nothing {
  const name = b.paletteSelected;
  const w = name ? b.palette.find((x) => x.name === name) : undefined;
  if (!w) return nothing;
  const m = b.manifestFor(w.name);
  const props = Object.keys(m?.properties ?? {});
  const description = (w as { description?: string }).description;
  return html`<div id="palette-info" class="card palette-info" role="region" aria-live="polite" aria-label=${m?.displayName ?? w.displayName}
    style="padding:8px;display:grid;gap:4px;font-size:12px">
    <div class="row"><span class="ticon">${widgetIcon(m?.icon ?? w.icon)}</span><strong>${m?.displayName ?? w.displayName}</strong>
      <span class="chip mono">${w.name}</span></div>
    ${description ? html`<div>${description}</div>` : nothing}
    <div class="muted">${m?.isContainer ? t('b.paletteInfo.container') : t('b.paletteInfo.widget')}${m?.category ? ` · ${m.category}` : ''}</div>
    ${props.length ? html`<div><span class="muted">${t('b.properties')}:</span> ${props.join(', ')}</div>` : nothing}
    ${m?.events.length ? html`<div><span class="muted">${t('b.events')}:</span> ${m.events.join(', ')}</div>` : nothing}
    <div class="muted">${t('b.paletteInfo.add', { target: b.labelOf(b.insertionPoint().parentId) })}</div>
  </div>`;
}

function visibleTree(b: OrViewBuilder): Array<{ node: WidgetNode; depth: number; parentId: string | undefined; index: number; size: number }> {
  const out: Array<{ node: WidgetNode; depth: number; parentId: string | undefined; index: number; size: number }> = [];
  const walk = (n: WidgetNode, depth: number, parentId: string | undefined, index: number, size: number): void => {
    out.push({ node: n, depth, parentId, index, size });
    if (b.collapsed.has(n.Properties.Id)) return;
    n.Widgets.forEach((c, i) => walk(c, depth + 1, n.Properties.Id, i, n.Widgets.length));
  };
  if (b.doc) walk(b.doc.root, 1, undefined, 0, 1);
  return out;
}

function treeKeys(b: OrViewBuilder, e: KeyboardEvent): void {
  if (b.renaming) return;
  const rows = visibleTree(b);
  const cur = b.selection.at(-1) ?? b.rootId;
  const i = Math.max(0, rows.findIndex((r) => r.node.Properties.Id === cur));
  const row = rows[i];
  if (!row) return;
  const id = row.node.Properties.Id;
  const focus = (nid: string): void => {
    b.select([nid]);
    void b.updateComplete.then(() => (b.renderRoot.querySelector(`[role=treeitem][data-node="${nid}"]`) as HTMLElement | null)?.focus());
  };
  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    e.preventDefault();
    b.moveSelected(e.key === 'ArrowUp' ? 'up' : 'down');
    focus(id);
    return;
  }
  switch (e.key) {
    case 'ArrowDown': e.preventDefault(); { const n = rows[i + 1]; if (n) focus(n.node.Properties.Id); } return;
    case 'ArrowUp': e.preventDefault(); { const n = rows[i - 1]; if (n) focus(n.node.Properties.Id); } return;
    case 'Home': e.preventDefault(); focus(b.rootId); return;
    case 'End': e.preventDefault(); { const n = rows.at(-1); if (n) focus(n.node.Properties.Id); } return;
    case 'ArrowRight':
      e.preventDefault();
      if (row.node.Widgets.length && b.collapsed.has(id)) { const c = new Set(b.collapsed); c.delete(id); b.collapsed = c; }
      else if (row.node.Widgets[0]) focus(row.node.Widgets[0].Properties.Id);
      return;
    case 'ArrowLeft':
      e.preventDefault();
      if (row.node.Widgets.length && !b.collapsed.has(id)) b.collapsed = new Set([...b.collapsed, id]);
      else if (row.parentId) focus(row.parentId);
      return;
    case 'F2': e.preventDefault(); b.renaming = id; return;
    case 'Enter': e.preventDefault(); b.select([id], true); return;
    default:
  }
}

function renderExplorer(b: OrViewBuilder): TemplateResult {
  const doc = b.doc;
  if (!doc) return html``;
  const sel = b.selection.length === 1 ? b.selection[0] as string : undefined;
  const isRoot = sel === b.rootId;
  const problemsOf = new Set(b.problems.filter((p) => p.severity === 'error' && p.widgetId).map((p) => p.widgetId as string));
  const rowFor = (n: WidgetNode, depth: number, index: number, size: number): TemplateResult => {
    const id = n.Properties.Id;
    const m = b.manifestFor(n.Properties.Type);
    const selected = b.selection.includes(id);
    const hasKids = n.Widgets.length > 0;
    const open = !b.collapsed.has(id);
    const label = typeof n.Properties['DisplayLabel'] === 'string' && n.Properties['DisplayLabel'] ? n.Properties['DisplayLabel'] as string : '';
    const bound = doc.content.DataBindings.some((x) => x.TargetArea === 'UI' && x.TargetId === id);
    const source = doc.content.DataBindings.some((x) => x.SourceArea === 'UI' && x.SourceId === id);
    const linked = doc.content.Events.some((x) => (x.TriggerArea === 'UI' && x.TriggerId === id) || (x.HandlerArea === 'UI' && x.HandlerId === id));
    const marks = [bound ? t('b.ind.bound') : '', source ? t('b.ind.source') : '', linked ? t('b.ind.events') : ''].filter(Boolean);
    const focusable = sel ? selected && id === sel : id === b.rootId;
    return html`<li role="treeitem" data-node=${id} aria-level=${depth} aria-setsize=${size} aria-posinset=${index + 1}
      aria-selected=${selected ? 'true' : 'false'} aria-expanded=${hasKids ? (open ? 'true' : 'false') : nothing} tabindex=${focusable ? '0' : '-1'}
      aria-label=${[`${label || id}, ${m?.displayName ?? n.Properties.Type}`, ...marks].join(', ')}>
      <div class="tree-row ${problemsOf.has(id) ? 'problem' : ''}" data-tree-id=${id} aria-selected=${selected ? 'true' : 'false'}
        style="padding-left:${6 + (depth - 1) * 14}px"
        @pointerdown=${(e: PointerEvent) => { if (!(e.target as Element).closest('input,button')) b.onTreeDown(e, id); }}
        @click=${(e: MouseEvent) => {
          if (b.justDragged()) return;
          if (e.ctrlKey || e.metaKey) b.select(selected ? b.selection.filter((x) => x !== id) : [...b.selection, id]);
          else b.select([id], true);
        }}
        @dblclick=${() => { if (id !== b.rootId || true) b.renaming = id; }}>
        ${hasKids ? html`<button class="twisty" tabindex="-1" aria-hidden="true" @click=${(e: Event) => {
          e.stopPropagation();
          const c = new Set(b.collapsed);
          if (open) c.add(id); else c.delete(id);
          b.collapsed = c;
        }}>${icon(open ? 'expanded' : 'collapsed')}</button>` : html`<span class="twisty"></span>`}
        <span class="ticon">${widgetIcon(m?.icon)}</span>
        ${b.renaming === id ? html`<input type="text" aria-label=${t('b.renameLabel')} .value=${label} placeholder=${id}
          @keydown=${(e: KeyboardEvent) => {
            e.stopPropagation();
            if (e.key === 'Enter') { b.setProperty(id, 'DisplayLabel', (e.target as HTMLInputElement).value.trim() || undefined); b.renaming = undefined; }
            if (e.key === 'Escape') b.renaming = undefined;
          }}
          @blur=${(e: FocusEvent) => { if (b.renaming === id) { b.setProperty(id, 'DisplayLabel', (e.target as HTMLInputElement).value.trim() || undefined); b.renaming = undefined; } }}>`
          : html`<span class="tname">${label || (m?.displayName ?? n.Properties.Type)}</span><span class="tid">${id}</span>`}
        <span class="tbadge">${bound ? html`<span class="ind in" data-indicator="bound" role="img" title=${t('b.ind.bound')} aria-label=${t('b.ind.bound')}>${icon('bindIn')}</span>` : nothing}${source
          ? html`<span class="ind out" data-indicator="source" role="img" title=${t('b.ind.source')} aria-label=${t('b.ind.source')}>${icon('bindOut')}</span>` : nothing}${linked
          ? html`<span class="ind ev" data-indicator="events" role="img" title=${t('b.ind.events')} aria-label=${t('b.ind.events')}>${icon('event')}</span>` : nothing}</span>
      </div>
      ${hasKids && open ? html`<ul role="group">${n.Widgets.map((c, i) => rowFor(c, depth + 1, i, n.Widgets.length))}</ul>` : nothing}
    </li>`;
  };
  if (b.renaming) {
    void b.updateComplete.then(() => {
      const input = b.renderRoot.querySelector('[role=tree] input') as HTMLInputElement | null;
      if (input && b.renderRoot instanceof ShadowRoot && b.renderRoot.activeElement !== input) { input.focus(); input.select(); }
    });
  }
  const one = !!sel && !isRoot;
  return html`
    <div class="tree-tools" role="toolbar" aria-label=${t('b.explorerTools')}>
      <button class="btn small icon-only" ?disabled=${!one} title=${t('b.moveUp')} aria-label=${t('b.moveUp')} @click=${() => b.moveSelected('up')}>${icon('up')}</button>
      <button class="btn small icon-only" ?disabled=${!one} title=${t('b.moveDown')} aria-label=${t('b.moveDown')} @click=${() => b.moveSelected('down')}>${icon('down')}</button>
      <button class="btn small icon-only" ?disabled=${!one} title=${t('b.moveInto')} aria-label=${t('b.moveInto')} @click=${() => b.moveSelected('into')}>${icon('into')}</button>
      <button class="btn small icon-only" ?disabled=${!one} title=${t('b.moveOut')} aria-label=${t('b.moveOut')} @click=${() => b.moveSelected('out')}>${icon('outOf')}</button>
      <button class="btn small icon-only" ?disabled=${!sel} title=${t('b.rename')} aria-label=${t('b.rename')} @click=${() => { b.renaming = sel; }}>${icon('edit')}</button>
      <button class="btn small icon-only" ?disabled=${!b.selection.some((x) => x !== b.rootId)} title=${t('b.duplicate')} aria-label=${t('b.duplicate')} @click=${() => b.duplicateSelection()}>${icon('duplicate')}</button>
      <button class="btn small icon-only" ?disabled=${!b.selection.some((x) => x !== b.rootId)} title=${t('b.copy')} aria-label=${t('b.copy')} @click=${() => b.copySelection()}>${icon('copy')}</button>
      <button class="btn small icon-only" ?disabled=${!b.canPaste} title=${t('b.paste')} aria-label=${t('b.paste')} @click=${() => b.paste()}>${icon('paste')}</button>
      <button class="btn small icon-only danger" ?disabled=${!b.selection.some((x) => x !== b.rootId)} title=${t('b.delete')} aria-label=${t('b.delete')} @click=${() => b.deleteSelection()}>${icon('delete')}</button>
    </div>
    <div class="panel-pad" style="gap:4px">
      <ul role="tree" aria-label=${t('b.tree')} aria-multiselectable="true" aria-describedby="tree-keys" @keydown=${(e: KeyboardEvent) => treeKeys(b, e)}>
        ${rowFor(doc.root, 1, 0, 1)}
      </ul>
      <span id="tree-keys" class="sr-only">${t('b.treeKeys')}</span>
      <div class="section-head">${icon('data')}${t('b.tab.data')}<span class="spacer"></span>
        <button class="mini" title=${t('b.addSource')} aria-label=${t('b.addSource')} @click=${() => { b.rightTab = 'data'; void b.updateComplete.then(() => (b.renderRoot.querySelector('#new-source-key') as HTMLElement | null)?.focus()); }}>${icon('add')}</button></div>
      ${Object.keys(doc.content.Data).length === 0 ? html`<div class="empty-note">${t('b.noSources')}</div>` : nothing}
      ${Object.entries(doc.content.Data).map(([key, def]) => html`<div class="tree-row" data-drop-data=${key} role="button" tabindex="0"
        aria-selected=${b.selectedData === key ? 'true' : 'false'}
        @click=${() => { b.selectData(key); b.rightTab = 'data'; }}
        @keydown=${(e: KeyboardEvent) => { if (e.key === 'Enter') { b.selectData(key); b.rightTab = 'data'; } }}>
        <span class="ticon">${icon('data')}</span><span class="tname">${key}</span><span class="tid">${b.catalog.dataSourceTypes[def.SourceType]?.label ?? def.SourceType}</span></div>`)}
    </div>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Right: tabs

export function renderRight(b: OrViewBuilder): TemplateResult {
  const errors = b.errorCount + b.serverProblems.length;
  const badge = errors > 0 ? html` <span class="badge error" aria-label=${t('b.errorCount', { count: errors })}>${errors}</span>` : nothing;
  const missing = b.deps.answer?.missingCount ?? 0;
  const depBadge = missing > 0 ? html` <span class="badge" aria-label=${t('dep.missingN', { count: missing })}>${missing}</span>` : nothing;
  const panel = b.rightTab === 'properties' ? renderProperties(b) : b.rightTab === 'data' ? renderData(b)
    : b.rightTab === 'bindings' ? renderBindings(b) : b.rightTab === 'dependencies' ? renderDependencies(b) : renderProblems(b);
  return html`<div class="side">
    ${tabs(b, t('b.right'), [['properties', t('b.tab.properties'), nothing], ['data', t('b.tab.data'), nothing],
      ['bindings', t('b.tab.bindings'), nothing], ['problems', t('b.tab.problems'), badge], ['dependencies', t('dep.tab'), depBadge]],
    b.rightTab, (k) => { b.rightTab = k; }, 'rt')}
    <div class="panel" id="rt-panel" role="tabpanel" aria-labelledby="rt-${b.rightTab}" @wheel=${panelWheel}>${panel}</div>
  </div>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Properties

function layoutInput(b: OrViewBuilder, id: string, name: string, value: unknown): TemplateResult {
  const commit = (raw: string): void => {
    const text = raw.trim();
    let v: unknown = null;
    if (text !== '') v = /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : text;
    b.setLayout(id, { [name]: v });
  };
  const inputId = `lay-${name}`;
  if (name === 'Visible') {
    return html`<label for=${inputId}>${t('b.layout.Visible')}</label><div class="ctl"><input id=${inputId} type="checkbox" .checked=${value !== false}
      @change=${(e: Event) => b.setLayout(id, { Visible: (e.target as HTMLInputElement).checked ? null : false })}></div>`;
  }
  if (name === 'AlignSelf') {
    return html`<label for=${inputId}>${t('b.layout.AlignSelf')}</label><div class="ctl"><select id=${inputId} .value=${typeof value === 'string' ? value : ''}
      @change=${(e: Event) => b.setLayout(id, { AlignSelf: (e.target as HTMLSelectElement).value || null })}>
      <option value="">${t('b.layout.default')}</option>
      ${['auto', 'stretch', 'flex-start', 'center', 'flex-end', 'baseline'].map((o) => html`<option value=${o}>${o}</option>`)}
    </select></div>`;
  }
  const free = name === 'Width' || name === 'Height';
  return html`<label for=${inputId} title=${free ? t('b.layout.sizeHint') : ''}>${t(`b.layout.${name}` as 'b.layout.Width')}</label>
    <div class="ctl"><input id=${inputId} type=${free ? 'text' : 'number'} placeholder=${free ? t('b.layout.auto') : ''}
      .value=${value === undefined || value === null ? '' : String(value)} @change=${(e: Event) => commit((e.target as HTMLInputElement).value)}></div>`;
}

function propertyControl(b: OrViewBuilder, id: string, f: FormField, value: unknown, bound: boolean): TemplateResult {
  const inputId = `prop-${f.name}`;
  const errKey = `${id}.${f.name}`;
  const commit = (raw: string | boolean): void => {
    const parsed = parseFieldInput(f, raw);
    if (!parsed.ok) {
      b.fieldErrors = { ...b.fieldErrors, [errKey]: parsed.error };
      return;
    }
    if (b.fieldErrors[errKey]) {
      const next = { ...b.fieldErrors };
      delete next[errKey];
      b.fieldErrors = next;
    }
    b.setProperty(id, f.name, parsed.value === null && f.kind !== 'json' ? undefined : parsed.value);
  };
  const text = formatFieldValue(f, value);
  switch (f.kind) {
    case 'toggle':
      return html`<input id=${inputId} type="checkbox" .checked=${value === true} @change=${(e: Event) => commit((e.target as HTMLInputElement).checked)}>`;
    case 'select':
      return html`<select id=${inputId} .value=${String(value ?? '')} @change=${(e: Event) => commit((e.target as HTMLSelectElement).value)}>
        ${(f.options ?? []).map((o) => html`<option value=${String(o)} ?selected=${String(o) === String(value)}>${String(o)}</option>`)}</select>`;
    case 'number':
      return html`<input id=${inputId} type="number" .value=${text} @change=${(e: Event) => commit((e.target as HTMLInputElement).value)}>`;
    case 'color':
      return html`<input type="color" aria-label=${f.name} .value=${/^#[0-9a-f]{6}$/i.test(text) ? text : '#000000'} @change=${(e: Event) => commit((e.target as HTMLInputElement).value)}>
        <input id=${inputId} type="text" .value=${text} @change=${(e: Event) => commit((e.target as HTMLInputElement).value)}>`;
    case 'json':
    case 'code':
      return html`<textarea id=${inputId} rows="3" class="mono" spellcheck="false" placeholder=${bound ? t('b.fromBinding') : ''} .value=${text}
        @change=${(e: Event) => commit((e.target as HTMLTextAreaElement).value)}></textarea>`;
    default:
      if (f.menu) return menuControl(b, inputId, text, commit);
      if (f.state) return stateControl(b, inputId, text, commit);
      if (f.theme) return themeControl(b, inputId, text, commit);
      if (f.localizable) return localizableControl(b, inputId, f.name, text, commit);
      return html`<input id=${inputId} type="text" .value=${text} @change=${(e: Event) => commit((e.target as HTMLInputElement).value)}>`;
  }
}

/**
 * A localizable text (docs/presentation.md, "Builder warnings"): the text box, the token button (pick a key, or create one from the text),
 * and under it the text as the canvas shows it in the preview language when the value has `[[key]]` tokens.
 */
function localizableControl(b: OrViewBuilder, inputId: string, name: string, text: string, commit: (raw: string) => void): TemplateResult {
  return html`<input id=${inputId} type="text" .value=${text} aria-describedby=${text.includes('[[') ? `${inputId}-resolved` : nothing}
      @change=${(e: Event) => commit((e.target as HTMLInputElement).value)}>
    <vs-token-picker .keys=${b.textKeys} .value=${text} field=${name} ?can-create=${b.session?.can.writeViews === true}
      @vs-token-pick=${(e: CustomEvent<{ value: string }>) => commit(e.detail.value)}></vs-token-picker>`;
}

/** The resolved text line under a localizable field (its own grid row, so the controls keep their place). */
export function resolvedLine(b: OrViewBuilder, inputId: string, text: string): TemplateResult | typeof nothing {
  const resolved = b.resolvedText(text);
  if (resolved === undefined) return nothing;
  return html`<div id="${inputId}-resolved" class="resolved hint" data-resolved title=${resolved}>${t('b.resolvedAs', { text: resolved })}</div>`;
}

/** Editor hint `state`: the realm's state definitions, or a text box while they load or cannot be read. */
function stateControl(b: OrViewBuilder, inputId: string, text: string, commit: (raw: string) => void): TemplateResult {
  b.loadStateNames();
  const names = b.stateNames;
  const edit = editLink(b, text, 'state');
  if (!names) {
    return html`<input id=${inputId} type="text" placeholder=${t('b.state.typeName')} .value=${text}
      @change=${(e: Event) => commit((e.target as HTMLInputElement).value)}>${edit}`;
  }
  const fixed = ['good', 'warning', 'critical'].filter((n) => !names.includes(n));
  const known = text === '' || names.includes(text) || fixed.includes(text);
  return html`<select id=${inputId} .value=${text} @change=${(e: Event) => commit((e.target as HTMLSelectElement).value)}>
      <option value="" ?selected=${text === ''}>${names.length ? t('b.state.pick') : t('b.state.noneListed')}</option>
      ${known ? nothing : html`<option value=${text} selected>${t('b.state.unknown', { name: text })}</option>`}
      ${names.map((n) => html`<option value=${n} ?selected=${n === text}>${n}</option>`)}
      ${fixed.length ? html`<optgroup label=${t('b.state.fixed')}>${fixed.map((n) => html`<option value=${n} ?selected=${n === text}>${n}</option>`)}</optgroup>` : nothing}
    </select>${edit}`;
}

/** Editor hint `theme`: the realm's themes by name, or a text box while they load or cannot be read. */
function themeControl(b: OrViewBuilder, inputId: string, text: string, commit: (raw: string) => void): TemplateResult {
  b.loadThemeChoices();
  const themes = Array.isArray(b.themeChoices) ? b.themeChoices : undefined;
  const edit = editLink(b, text, 'theme');
  if (!themes) {
    return html`<input id=${inputId} type="text" placeholder=${t('b.theme.typeName')} .value=${text}
      @change=${(e: Event) => commit((e.target as HTMLInputElement).value)}>${edit}`;
  }
  const known = text === '' || themes.some((x) => x.name === text);
  return html`<select id=${inputId} .value=${text} @change=${(e: Event) => commit((e.target as HTMLSelectElement).value)}>
      <option value="" ?selected=${text === ''}>${themes.length ? t('b.theme.pick') : t('b.theme.noneListed')}</option>
      ${known ? nothing : html`<option value=${text} selected>${t('b.state.unknown', { name: text })}</option>`}
      ${themes.map((x) => html`<option value=${x.name} ?selected=${x.name === text}>${x.displayName ? `${x.displayName} (${x.name})` : x.name}</option>`)}
    </select>${edit}`;
}

/**
 * "Edit" beside a state or theme picker: a link to its editor (`#/views/states/<name>`, `#/views/themes/<name>`). A
 * plain click sends the cancelable `vs-open-state` / `vs-open-theme` event; the views page takes it (asking about
 * unsaved changes first), otherwise the browser follows the link and the unsaved changes guard asks.
 */
function editLink(b: OrViewBuilder, name: string, kind: 'state' | 'theme'): TemplateResult | typeof nothing {
  if (!NAME_PATTERN.test(name) || isReservedPresentationName(name) || !b.session?.can.writeViews) return nothing;
  if (kind === 'state' && !(b.stateNames ?? []).includes(name)) return nothing;
  const href = kind === 'state' ? stateEditHash(name) : themeEditHash(name);
  return html`<a class="btn small edit-menu" href=${href} data-action="edit-${kind}" title=${t(kind === 'state' ? 'b.state.editHint' : 'b.editThemeHint', { name })}
    @click=${(e: MouseEvent) => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      const open = new CustomEvent(`vs-open-${kind}`, { detail: { [kind]: name }, bubbles: true, composed: true, cancelable: true });
      if (!b.dispatchEvent(open)) e.preventDefault();
    }}>${icon('edit')}${t('b.menu.edit')}</a>`;
}

/** Editor hint `menu`: the realm's menus, or a text box while they load or when the session may not list them. */
function menuControl(b: OrViewBuilder, inputId: string, text: string, commit: (raw: string) => void): TemplateResult {
  b.loadMenuChoices();
  const menus = Array.isArray(b.menuChoices) ? b.menuChoices : undefined;
  if (!menus) {
    return html`<input id=${inputId} type="text" placeholder=${t('b.menu.typeName')} .value=${text}
      @change=${(e: Event) => commit((e.target as HTMLInputElement).value)}>${editMenuLink(b, text)}`;
  }
  const known = text === '' || menus.some((m) => m.name === text);
  return html`<select id=${inputId} .value=${text} @change=${(e: Event) => commit((e.target as HTMLSelectElement).value)}>
      <option value="" ?selected=${text === ''}>${menus.length ? t('b.menu.pick') : t('b.menu.noneListed')}</option>
      ${known ? nothing : html`<option value=${text} selected>${text}</option>`}
      ${menus.map((m) => html`<option value=${m.name} ?selected=${m.name === text}>${m.label ? `${m.label} (${m.name})` : m.name}</option>`)}
    </select>${editMenuLink(b, text)}`;
}

/**
 * "Edit menu": a link to the menu editor in the name form (`#/views/menus/<name>`). A plain click sends the
 * cancelable `vs-open-menu` event; the views page takes it (asking about unsaved changes first) and cancels it,
 * otherwise the browser follows the link and the unsaved changes guard asks.
 */
function editMenuLink(b: OrViewBuilder, name: string): TemplateResult | typeof nothing {
  if (!NAME_PATTERN.test(name) || isReservedMenuName(name) || !b.session?.can.writeViews) return nothing;
  return html`<a class="btn small edit-menu" href=${menuEditHash(name)} data-action="edit-menu" title=${t('b.menu.editHint', { name })}
    @click=${(e: MouseEvent) => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      const open = new CustomEvent('vs-open-menu', { detail: { menu: name }, bubbles: true, composed: true, cancelable: true });
      if (!b.dispatchEvent(open)) e.preventDefault();
    }}>${icon('edit')}${t('b.menu.edit')}</a>`;
}

function renderProperties(b: OrViewBuilder): TemplateResult {
  const doc = b.doc;
  if (!doc) return html``;
  if (b.selection.length === 0) {
    return html`<div class="panel-pad"><div class="empty-note">${t('b.noSelection')}</div>
      <div class="muted" style="font-size:12px">${t('b.noSelectionHint')}</div></div>`;
  }
  if (b.selection.length > 1) {
    return html`<div class="panel-pad"><div>${t('b.multiSelection', { count: b.selection.length })}</div>
      <div class="row"><button class="btn small" @click=${() => b.duplicateSelection()}>${icon('duplicate')}${t('b.duplicate')}</button>
      <button class="btn small danger" @click=${() => b.deleteSelection()}>${icon('delete')}${t('b.delete')}</button></div></div>`;
  }
  const id = b.selection[0] as string;
  const node = b.nodeOf(id);
  if (!node) return html``;
  const m = b.manifestFor(node.Properties.Type);
  const parent = b.parentOf(id);
  const kind = b.kindOfContainer(parent?.Properties.Id);
  const label = typeof node.Properties['DisplayLabel'] === 'string' ? node.Properties['DisplayLabel'] as string : '';
  const isRoot = id === b.rootId;
  const fields = m ? buildFormFields(m) : [];
  const events = m?.events ?? [];
  const services = m?.services ?? [];
  const links = doc.content.Events;
  const visibleBinding = bindingOfTarget(doc, 'UI', id, 'Visible');
  return html`<div class="panel-pad">
    <div class="row"><span class="ticon">${widgetIcon(m?.icon)}</span><strong>${m?.displayName ?? node.Properties.Type}</strong>
      <span class="chip mono">${id}</span>${isRoot ? html`<span class="chip">${t('b.root')}</span>` : nothing}</div>
    ${m ? nothing : html`<div class="notice error">${t('b.unknownType', { type: node.Properties.Type })}</div>`}
    <div class="form">
      <label for="prop-DisplayLabel">${t('b.displayLabel')}</label>
      <div class="ctl"><input id="prop-DisplayLabel" type="text" placeholder=${id} .value=${label}
        @change=${(e: Event) => b.setProperty(id, 'DisplayLabel', (e.target as HTMLInputElement).value.trim() || undefined)}></div>
    </div>
    ${isRoot && !b.isLayout ? html`<div class="section-head">${t('b.pageLayout')}</div>
      <div class="form">
        <label for="lay-Fill">${t('b.layout.Fill')}</label><div class="ctl"><input id="lay-Fill" type="checkbox" aria-describedby="lay-Fill-hint"
          .checked=${node.Properties['Fill'] === true} @change=${(e: Event) => b.setLayout(id, { Fill: (e.target as HTMLInputElement).checked ? true : null })}></div>
        <div id="lay-Fill-hint" class="hint full muted" style="font-size:11px">${t('b.layout.FillHint')}</div>
      </div>` : nothing}
    ${isRoot ? nothing : html`<div class="section-head">${t('b.layout', { kind: t(`b.kind.${kind}` as 'b.kind.flex') })}</div>
      <div class="form">
        ${LAYOUT_PROPERTIES_BY_KIND[kind].map((name) => layoutInput(b, id, name, node.Properties[name]))}
        ${visibleBinding ? boundNote(b, visibleBinding) : nothing}
      </div>`}
    ${fields.length ? html`<div class="section-head">${t('b.properties')}</div>` : nothing}
    <div class="form">
      ${fields.map((f) => {
        const binding = f.isBindingTarget ? bindingOfTarget(doc, 'UI', id, f.name) : undefined;
        const value = node.Properties[f.name] ?? f.defaultValue;
        const err = b.fieldErrors[`${id}.${f.name}`];
        const drag: ValueDrag = { kind: 'value', area: 'UI', id, property: f.name, baseType: f.baseType, label: `${b.labelOf(id)} . ${f.name}` };
        const set = node.Properties[f.name] !== undefined;
        if (f.columns && f.isBindingTarget && m) {
          return html`<label title=${`${f.name} (${f.baseType})`}>${f.name}</label>
            <div class="ctl">${f.isBindingSource ? chip(b, drag, t('b.drag'), f.baseType) : nothing}</div>
            <div class="full">${renderColumnsEditor(b, id, f.name, m, binding ? undefined : node.Properties[f.name] ?? f.defaultValue, !!binding,
              () => propertyControl(b, id, f, value, !!binding))}</div>
            ${binding ? boundNote(b, binding) : nothing}
            ${err ? html`<div class="err error-text">${err}</div>` : nothing}`;
        }
        return html`<label for="prop-${f.name}" title=${`${f.name} (${f.baseType})`}>${f.name}</label>
          <div class="ctl">
            ${f.isBindingTarget ? propertyControl(b, id, f, value, !!binding) : nothing}
            ${f.isBindingSource ? chip(b, drag, f.isBindingTarget ? t('b.drag') : f.name, f.baseType) : nothing}
            ${f.isBindingTarget && set ? html`<button class="mini" title=${t('b.reset')} aria-label=${t('b.resetWhat', { name: f.name })}
              @click=${() => b.setProperty(id, f.name, undefined)}>${icon('restart')}</button>` : nothing}
          </div>
          ${f.localizable && f.kind === 'text' && f.isBindingTarget && !binding ? resolvedLine(b, `prop-${f.name}`, typeof value === 'string' ? value : '') : nothing}
          ${binding ? boundNote(b, binding) : nothing}
          ${err ? html`<div class="err error-text">${err}</div>` : nothing}`;
      })}
    </div>
    ${events.length ? html`<div class="section-head">${t('b.events')}</div>
      <div class="chips">${events.map((ev) => chip(b, { kind: 'event', area: 'UI', id, event: ev, label: `${b.labelOf(id)} . ${ev}` }, ev))}</div>
      ${renderLinks(b, links.filter((l) => l.TriggerArea === 'UI' && l.TriggerId === id))}` : nothing}
    ${services.length ? html`<div class="section-head">${t('b.services')}</div>
      <div class="muted" style="font-size:12px">${services.join(', ')}</div>
      ${renderLinks(b, links.filter((l) => l.HandlerArea === 'UI' && l.HandlerId === id))}` : nothing}
    <div class="row"><button class="btn small" @click=${() => b.configureBindings()}>${icon('link')}${t('b.configureBindings')}</button>
      ${isRoot ? nothing : html`<button class="btn small danger" @click=${() => b.deleteSelection()}>${icon('delete')}${t('b.delete')}</button>`}</div>
  </div>`;
}

function renderLinks(b: OrViewBuilder, links: EventLink[]): TemplateResult | typeof nothing {
  if (links.length === 0) return nothing;
  return html`<table class="list"><tbody>${links.map((l) => html`<tr>
    <td>${l.TriggerId} . ${l.TriggerEvent}</td><td class="arrow">→</td><td>${l.HandlerId} . ${l.HandlerService}</td>
    <td><button class="mini" title=${t('b.removeLink')} aria-label=${t('b.removeLinkWhat', { trigger: l.TriggerEvent, handler: l.HandlerService })}
      @click=${() => b.removeEvent(l.Id)}>${icon('delete')}</button></td></tr>`)}</tbody></table>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Data

function configValueText(kind: ConfigFieldDescriptor['kind'], v: unknown): string {
  if (v === undefined || v === null) return '';
  if (kind === 'string[]') return Array.isArray(v) ? v.join(', ') : String(v);
  if (kind === 'json') return JSON.stringify(v, null, 1);
  return String(v);
}

function configControl(b: OrViewBuilder, key: string, def: DataSourceDef, f: ConfigFieldDescriptor): TemplateResult {
  const value = def.Config[f.name];
  const id = `cfg-${key}-${f.name}`;
  const errKey = `data:${key}.${f.name}`;
  const set = (v: unknown): void => {
    if (b.fieldErrors[errKey]) { const n = { ...b.fieldErrors }; delete n[errKey]; b.fieldErrors = n; }
    b.updateDataSource(key, { Config: { [f.name]: v } });
  };
  const fail = (msg: string): void => { b.fieldErrors = { ...b.fieldErrors, [errKey]: msg }; };
  let control: TemplateResult;
  // NAVIGATE: the target view from the realm's views (a text box when they could not be listed).
  if (def.SourceType === 'NAVIGATE' && f.name === 'view' && b.realmViews) {
    const current = typeof value === 'string' ? value : '';
    const views = b.realmViews.filter((v) => v.name !== b.meta?.name);
    const known = current === '' || views.some((v) => v.name === current);
    control = html`<select id=${id} aria-label=${t('b.navigate.views')} @change=${(e: Event) => { const v = (e.target as HTMLSelectElement).value; set(v === '' ? undefined : v); }}>
      <option value="" ?selected=${current === ''}>${t('b.navigate.pickView')}</option>
      ${known ? nothing : html`<option value=${current} selected>${current}</option>`}
      ${views.map((v) => html`<option value=${v.name} ?selected=${v.name === current}>${b.displayText(v.displayName)} (${v.name}) · ${t(`views.type.${v.viewType}` as 'views.type.PAGE')}</option>`)}
    </select>`;
    return html`<label for=${id} title=${f.description}>${f.name}</label><div class="ctl">${control}</div>
      ${b.fieldErrors[errKey] ? html`<div class="err error-text">${b.fieldErrors[errKey]}</div>` : nothing}`;
  }
  switch (f.kind) {
    case 'boolean':
      control = html`<input id=${id} type="checkbox" .checked=${value === true || (value === undefined && f.default === true)} @change=${(e: Event) => set((e.target as HTMLInputElement).checked)}>`;
      break;
    case 'integer':
      control = html`<input id=${id} type="number" step="1" placeholder=${f.default === undefined ? '' : String(f.default)} .value=${configValueText(f.kind, value)}
        @change=${(e: Event) => {
          const text = (e.target as HTMLInputElement).value.trim();
          if (text === '') { set(undefined); return; }
          const n = Number(text);
          if (Number.isInteger(n)) set(n); else fail(t('b.wholeNumber'));
        }}>`;
      break;
    case 'select':
      // An empty option (for example ASSET_QUERY orderBy) removes the member.
      control = html`<select id=${id} .value=${String(value ?? f.default ?? '')} @change=${(e: Event) => { const v = (e.target as HTMLSelectElement).value; set(v === '' ? undefined : v); }}>
        ${(f.options ?? []).map((o) => html`<option value=${o} ?selected=${o === (value ?? f.default)}>${o === '' ? t('b.config.none') : o}</option>`)}</select>`;
      break;
    case 'json':
      control = html`<textarea id=${id} rows="3" class="mono" spellcheck="false" .value=${configValueText(f.kind, value)}
        @change=${(e: Event) => {
          const text = (e.target as HTMLTextAreaElement).value.trim();
          if (text === '') { set(undefined); return; }
          try { set(JSON.parse(text) as unknown); } catch (err) { fail(err instanceof Error ? err.message : String(err)); }
        }}></textarea>`;
      break;
    case 'string[]':
      control = html`<input id=${id} type="text" placeholder=${t('b.commaList')} .value=${configValueText(f.kind, value)}
        @change=${(e: Event) => {
          const list = (e.target as HTMLInputElement).value.split(',').map((s) => s.trim()).filter((s) => s !== '');
          set(list.length ? list : undefined);
        }}>`;
      break;
    default:
      control = html`<input id=${id} type="text" placeholder=${f.name === 'path' ? `/api/${b.session?.realm ?? 'realm'}/...` : ''} .value=${configValueText(f.kind, value)}
        @change=${(e: Event) => { const v = (e.target as HTMLInputElement).value.trim(); set(v === '' ? undefined : v); }}>`;
  }
  const assets = f.name === 'assetId' || f.name === 'parentId' ? b.assetChoices() : [];
  return html`<label for=${id} title=${f.description}>${f.name}${f.required ? ' *' : ''}</label>
    <div class="ctl">${control}
      ${assets.length ? html`<select aria-label=${t('b.pickAsset', { field: f.name })} title=${t('b.pickAssetHint')}
        @change=${(e: Event) => { const v = (e.target as HTMLSelectElement).value; if (v) set(v); (e.target as HTMLSelectElement).value = ''; }}>
        <option value="">${t('b.pick')}</option>${assets.map((a) => html`<option value=${a.id}>${a.name}</option>`)}</select>` : nothing}
    </div>
    ${b.fieldErrors[errKey] ? html`<div class="err error-text">${b.fieldErrors[errKey]}</div>` : nothing}`;
}

function preview(value: unknown): string {
  if (Array.isArray(value)) {
    const head = JSON.stringify(value.slice(0, 3), null, 1);
    return value.length > 3 ? `${head}\n… ${t('b.moreRows', { count: value.length - 3 })}` : head;
  }
  const s = JSON.stringify(value, null, 1) ?? String(value);
  return s.length > 1200 ? `${s.slice(0, 1200)}…` : s;
}

function renderSource(b: OrViewBuilder, key: string, def: DataSourceDef): TemplateResult {
  const doc = b.doc;
  const d = b.catalog.dataSourceTypes[def.SourceType];
  if (!doc || !d) return html``;
  const open = b.expandedData.has(key);
  const selected = b.selectedData === key;
  const test = b.tests[key];
  const inputs = parametersOf(def, b.catalog.dataSourceTypes, b.catalog.views);
  const navigate = def.SourceType === 'NAVIGATE';
  const literals = navigate && def.Config['params'] !== null && typeof def.Config['params'] === 'object' && !Array.isArray(def.Config['params'])
    ? def.Config['params'] as Record<string, unknown> : {};
  const targetKnown = navigate && typeof def.Config['view'] === 'string' && !!b.catalog.views?.[def.Config['view']];
  // NAVIGATE with a known target: its parameters are the inputs below, the raw `params` object is not shown.
  // ASSET_QUERY `live` is shown under Behaviour, next to the other ways a source updates.
  const liveQuery = def.SourceType === 'ASSET_QUERY';
  const configFields = d.config.filter((f) => !(targetKnown && f.name === 'params') && !(liveQuery && f.name === 'live'));
  const setLiteral = (name: string, baseType: string, text: string): void => {
    const next = { ...literals };
    if (text === '') delete next[name];
    else if (baseType === 'NUMBER' && text.trim() !== '' && Number.isFinite(Number(text))) next[name] = Number(text);
    else if (baseType === 'BOOLEAN' && (text === 'true' || text === 'false')) next[name] = text === 'true';
    else next[name] = text;
    b.updateDataSource(key, { Config: { params: Object.keys(next).length ? next : undefined } });
  };
  const errors = b.problems.filter((p) => p.dataKey === key && p.severity === 'error').length;
  const toggle = (): void => b.toggleDataCard(key);
  const missing = b.testInputsOf(key);
  return html`<div class="card ${selected ? 'selected' : ''} ${b.bindDrag ? 'drop-target' : ''}" data-drop-data=${key}>
    <div class="card-head">
      <button class="expand" aria-expanded=${open ? 'true' : 'false'} @click=${toggle}>${icon(open ? 'expanded' : 'collapsed')}${icon('data')}
        <span class="name">${key}</span><span class="muted" style="font-size:12px">${d.label}</span>
        ${errors ? html`<span class="chip deprecated">${t('b.errorCount', { count: errors })}</span>` : nothing}</button>
      <button class="mini" title=${t('b.removeSource')} aria-label=${t('b.removeSourceWhat', { key })} @click=${() => b.removeDataSource(key)}>${icon('delete')}</button>
    </div>
    <div class="card-body" style="border-top:0;padding-top:0">
      <div class="chips" aria-label=${t('b.outputs')}>${d.outputs.map((o) => chip(b, { kind: 'value', area: 'Data', id: key, property: o.name, baseType: o.baseType, label: `${key} . ${o.name}` }, o.name, o.baseType))}</div>
    </div>
    ${open ? html`<div class="card-body">
      <div class="section-head">${t('b.config')}</div>
      <div class="form">${configFields.map((f) => configControl(b, key, def, f))}</div>
      ${navigate && def.Config['view'] && !b.realmViews ? html`<div class="muted" style="font-size:11px">${t('b.navigate.noViews')}</div>` : nothing}
      <div class="section-head">${t('b.inputs')}</div>
      ${inputs.length === 0 ? html`<div class="empty-note">${t('b.noInputs')}</div>` : html`<div class="form">${inputs.map((p) => {
        const bound = bindingOfTarget(doc, 'Data', key, `Parameters.${p.name}`);
        const own = def.Parameters?.[p.name];
        return html`<label title=${p.description}>${p.name}${p.required ? ' *' : ''}<span class="muted mono" style="font-size:10px">${p.baseType}</span></label>
          <div class="ctl">${bound ? html`<span class="muted" style="font-size:12px">${t('b.inputBound')}</span>`
            : p.config ? html`<span class="muted" style="font-size:12px">${def.Config[p.config] !== undefined && def.Config[p.config] !== '' ? t('b.inputFromConfig', { name: p.config }) : t('b.inputUnset')}</span>`
            : navigate && p.literal ? html`<input type="text" aria-label=${p.name} placeholder=${t('b.navigate.param')}
              .value=${literals[p.literal] === undefined ? '' : typeof literals[p.literal] === 'string' ? literals[p.literal] as string : JSON.stringify(literals[p.literal])}
              @change=${(e: Event) => setLiteral(p.literal as string, p.baseType, (e.target as HTMLInputElement).value)}>`
            : html`<input type="text" aria-label=${p.name} placeholder=${t('b.inputUnset')} .value=${own === undefined ? '' : typeof own === 'string' ? own : JSON.stringify(own)}
              @change=${(e: Event) => { const v = (e.target as HTMLInputElement).value; b.updateDataSource(key, { Parameters: { [p.name]: v === '' ? undefined : v } }); }}>`}</div>
          ${bound ? boundNote(b, bound) : nothing}`;
      })}</div>`}
      <div class="muted" style="font-size:12px">${t('b.inputsHint')}</div>
      <div class="section-head">${t('b.behaviour')}</div>
      <div class="form">
        <label for="al-${key}">${t('b.autoLoad')}</label>
        <div class="ctl"><input id="al-${key}" type="checkbox" .checked=${def.AutoLoad} ?disabled=${!d.autoExecute}
          @change=${(e: Event) => b.updateDataSource(key, { AutoLoad: (e.target as HTMLInputElement).checked })}>
          ${d.autoExecute ? nothing : html`<span class="muted" style="font-size:11px">${t('b.writeOnlyByEvent')}</span>`}</div>
        <label for="ri-${key}">${t('b.refresh')}</label>
        <div class="ctl"><input id="ri-${key}" type="number" min="0" max="86400" step="1" .value=${String(def.RefreshIntervalSec)} ?disabled=${!d.autoExecute}
          @change=${(e: Event) => {
            const n = Number((e.target as HTMLInputElement).value || '0');
            if (Number.isInteger(n) && n >= 0 && n <= 86400) b.updateDataSource(key, { RefreshIntervalSec: n });
            else b.announce(t('b.refreshRange'), true);
          }}><span class="muted" style="font-size:11px">${t('b.seconds')}</span></div>
        ${d.live ? html`<label for="lw-${key}">${t('b.liveWs')}</label>
          <div class="ctl"><input id="lw-${key}" type="checkbox" .checked=${def.LiveWebSocket}
            @change=${(e: Event) => b.updateDataSource(key, { LiveWebSocket: (e.target as HTMLInputElement).checked })}></div>` : nothing}
        ${liveQuery ? html`<label for="lq-${key}">${t('b.liveWs')}</label>
          <div class="ctl"><input id="lq-${key}" type="checkbox" .checked=${def.Config['live'] !== false} aria-describedby="lqh-${key}"
            @change=${(e: Event) => b.updateDataSource(key, { Config: { live: (e.target as HTMLInputElement).checked } })}>
            <span id="lqh-${key}" class="muted" style="font-size:11px">${t('b.queryLiveHint', { max: QUERY_LIVE_MAX_ASSETS })}</span></div>` : nothing}
      </div>
      <div class="section-head">${t('b.events')}</div>
      <div class="chips">${d.events.map((ev) => chip(b, { kind: 'event', area: 'Data', id: key, event: ev, label: `${key} . ${ev}` }, ev))}</div>
      ${renderLinks(b, doc.content.Events.filter((l) => (l.TriggerArea === 'Data' && l.TriggerId === key) || (l.HandlerArea === 'Data' && l.HandlerId === key)))}
      <div class="section-head">${t('b.test')}</div>
      ${missing.length ? html`<div class="form">${missing.map((n) => html`<label for="ti-${key}-${n}">${n}</label>
        <div class="ctl"><input id="ti-${key}-${n}" type="text" placeholder=${t('b.testValue')} .value=${test?.inputs[n] ?? ''}
          @change=${(e: Event) => b.setTestInput(key, n, (e.target as HTMLInputElement).value)}></div>`)}</div>` : nothing}
      <div class="row"><button class="btn small" ?disabled=${test?.running} @click=${() => void b.testSource(key)}>${icon('test')}${test?.running ? t('b.testing') : t('b.testRun')}</button>
        <span class="muted" style="font-size:11px">${t('b.testHint')}</span></div>
      ${test && !test.running && test.at ? html`${test.error ? html`<div class="notice error" role="alert">${test.error}</div>` : nothing}
        ${Object.entries(test.outputs).filter(([n]) => !['loading', 'error', 'loadedAt'].includes(n)).map(([n, v]) => html`<div><div class="muted mono" style="font-size:11px">${n}</div>
          <pre class="test-out">${preview(v)}</pre></div>`)}` : nothing}
    </div>` : nothing}
  </div>`;
}

function renderData(b: OrViewBuilder): TemplateResult {
  const doc = b.doc;
  if (!doc) return html``;
  const sources = Object.entries(doc.content.Data);
  const params = Object.entries(doc.parameters);
  const add = (e: Event): void => {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const keyInput = form.querySelector('#new-source-key') as HTMLInputElement;
    const type = (form.querySelector('#new-source-type') as HTMLSelectElement).value as SourceType;
    const key = keyInput.value.trim();
    if (!DATA_SOURCE_KEY_PATTERN.test(key)) { b.newSourceError = t('b.sourceKeyPattern'); return; }
    if (doc.content.Data[key]) { b.newSourceError = t('b.sourceKeyTaken', { key }); return; }
    b.newSourceError = '';
    if (b.addDataSource(key, type)) keyInput.value = '';
  };
  return html`<div class="panel-pad">
    <form class="card" style="padding:8px;display:grid;gap:6px" @submit=${add} aria-label=${t('b.addSource')}>
      <div class="section-head" style="margin-top:0">${icon('add')}${t('b.addSource')}</div>
      <div class="form">
        <label for="new-source-key">${t('b.sourceKey')}</label>
        <div class="ctl"><input id="new-source-key" type="text" autocomplete="off" placeholder="Machines" aria-describedby="new-source-help"></div>
        <label for="new-source-type">${t('b.sourceType')}</label>
        <div class="ctl"><select id="new-source-type">${SOURCE_TYPES.map((s) => html`<option value=${s}>${b.catalog.dataSourceTypes[s].label}</option>`)}</select></div>
      </div>
      <div id="new-source-help" class="muted" style="font-size:11px">${t('b.sourceKeyHint')}</div>
      ${b.newSourceError ? html`<div class="error-text" role="alert">${b.newSourceError}</div>` : nothing}
      <div><button class="btn small primary" type="submit">${icon('add')}${t('b.add')}</button></div>
    </form>
    ${sources.length === 0 ? html`<div class="empty-note">${t('b.noSourcesLong')}</div>` : sources.map(([k, d]) => renderSource(b, k, d))}
    <div class="section-head">${icon('parameter')}${t('b.parameters')}<span class="spacer"></span>
      <button class="btn small" @click=${() => b.openParameters()}>${icon('edit')}${t('b.editParameters')}</button></div>
    <div class="card ${b.bindDrag?.kind === 'value' ? 'drop-target' : ''}" data-drop-params style="padding:8px">
      ${params.length === 0 ? html`<div class="empty-note">${t('b.noParameters')}</div>`
        : html`<div class="chips">${params.map(([n, p]) => chip(b, { kind: 'value', area: 'View', id: b.rootId, property: n, baseType: p.baseType, label: t('b.parameterLabel', { name: n }) }, n, p.baseType))}</div>`}
      <div class="muted" style="font-size:11px;margin-top:4px">${t('b.parametersHint')}</div>
    </div>
    <div class="section-head">${icon('event')}${t('b.viewEvents')}</div>
    <div class="chips" aria-describedby="view-events-hint">${VIEW_EVENTS.map((ev) => chip(b, { kind: 'event', area: 'View', id: b.rootId, event: ev, label: `view . ${ev}` }, ev))}</div>
    <div id="view-events-hint" class="muted" style="font-size:11px">${t('b.viewEventsHint')}</div>
    <div class="section-head">${icon('session')}${t('b.session')}</div>
    <div class="chips">${Object.entries(SESSION_FIELDS).map(([n, bt]) => chip(b, { kind: 'value', area: 'Session', id: SESSION_ID, property: n, baseType: bt, label: `session . ${n}` }, n, bt))}</div>
    <div class="section-head">${icon('view')}${t('b.location')}</div>
    <div class="chips" aria-describedby="location-hint">${Object.entries(LOCATION_FIELDS).map(([n, bt]) => chip(b, { kind: 'value', area: 'Location', id: LOCATION_ID, property: n, baseType: bt, label: `location . ${n}` }, n, bt))}</div>
    <div id="location-hint" class="muted" style="font-size:11px">${t('b.locationHint')}</div>
  </div>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Bindings

function touches(b: OrViewBuilder, area: string, id: string): boolean {
  if (area === 'UI') return b.selection.includes(id);
  if (area === 'Data') return b.selectedData === id;
  return false;
}

function renderBindings(b: OrViewBuilder): TemplateResult {
  const doc = b.doc;
  if (!doc) return html``;
  const what = b.selectionText();
  const filter = b.bindingsFilter && what !== undefined;
  const bindings = doc.content.DataBindings.filter((x) => !filter || touches(b, x.SourceArea, x.SourceId) || touches(b, x.TargetArea, x.TargetId));
  const events = doc.content.Events.filter((x) => !filter || touches(b, x.TriggerArea, x.TriggerId) || touches(b, x.HandlerArea, x.HandlerId));
  const problemOf = (bid: string): ValidationResult | undefined => b.problems.find((p) => p.bindingId === bid || p.eventId === bid);
  return html`<div class="panel-pad">
    <div class="row">
      <button class="btn small primary" @click=${() => b.configureBindings()}>${icon('link')}${t('b.configureBindings')}</button>
      <label class="row" style="font-size:12px;font-weight:400"><input type="checkbox" .checked=${b.bindingsFilter}
        @change=${(e: Event) => { b.bindingsFilter = (e.target as HTMLInputElement).checked; }}>${what === undefined ? t('b.onlySelection') : t('b.onlySelectionTab', { what })}</label>
    </div>
    <div class="muted" style="font-size:12px">${t('b.bindingsHint')}</div>
    <div class="section-head">${t('b.bindingsTitle', { count: bindings.length })}</div>
    ${bindings.length === 0 ? html`<div class="empty-note">${t('b.noBindings')}</div>` : html`<table class="list">
      <thead><tr><th>${t('b.source')}</th><th></th><th>${t('b.target')}</th><th></th></tr></thead>
      <tbody>${bindings.map((x) => {
        const p = problemOf(x.Id);
        return html`<tr class=${x.TargetArea === 'UI' && b.selection.includes(x.TargetId) ? 'sel' : ''}>
          <td>${bindingSourceText(b, x)}<div class="muted mono" style="font-size:10px">${x.SourceBaseType}</div></td><td class="arrow">→</td>
          <td><button class="link" style="all:unset;cursor:pointer" @click=${() => { if (x.TargetArea === 'UI') b.select([x.TargetId]); else if (x.TargetArea === 'Data') b.selectData(x.TargetId); }}>${bindingTargetText(b, x)}</button>
            <div class="muted mono" style="font-size:10px">${x.TargetBaseType}</div>
            ${p ? html`<div class=${p.severity === 'error' ? 'error-text' : 'muted'} style="font-size:11px">${p.message}</div>` : nothing}</td>
          <td><button class="mini" title=${t('b.unbind')} aria-label=${t('b.unbindWhat', { target: x.TargetProperty })} @click=${() => b.removeBinding(x.Id)}>${icon('delete')}</button></td>
        </tr>`;
      })}</tbody></table>`}
    <div class="section-head">${t('b.linksTitle', { count: events.length })}</div>
    ${events.length === 0 ? html`<div class="empty-note">${t('b.noLinks')}</div>` : renderLinks(b, events)}
  </div>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Problems

function goTo(b: OrViewBuilder, p: { widgetId?: string; bindingId?: string; eventId?: string; dataKey?: string; parameter?: string }): void {
  if (p.widgetId && b.nodeOf(p.widgetId)) {
    b.select([p.widgetId]);
    b.rightTab = p.bindingId || p.eventId ? 'bindings' : 'properties';
    if (p.bindingId || p.eventId) b.bindingsFilter = true;
    return;
  }
  if (p.dataKey) {
    b.selectData(p.dataKey);
    b.rightTab = 'data';
    return;
  }
  if (p.bindingId || p.eventId) {
    b.bindingsFilter = false;
    b.rightTab = 'bindings';
    return;
  }
  if (p.parameter) b.openParameters();
}

function renderProblems(b: OrViewBuilder): TemplateResult {
  const errors = b.problems.filter((p) => p.severity === 'error');
  const warnings = b.problems.filter((p) => p.severity === 'warning');
  const item = (p: ValidationResult): TemplateResult => html`<button class="problem" @click=${() => goTo(b, p)}>
    <span class="sev ${p.severity}">${icon(p.severity === 'error' ? 'error' : 'alert')}${p.severity === 'error' ? t('b.error') : t('b.warning')}</span>
    <span>${p.message}</span>
    <span class="where">${[p.number ? t('b.ruleN', { n: p.number, rule: ruleInfo(p.rule).title }) : '', p.widgetId ?? p.dataKey ?? p.parameter ?? '', p.bindingId ?? p.eventId ?? ''].filter(Boolean).join(' · ')}</span>
  </button>`;
  return html`<div class="panel-pad" style="padding:0;gap:0">
    <div class="notice ${errors.length ? 'error' : ''}" style="margin:10px">${errors.length ? t('b.publishRuleBlocked', { count: errors.length }) : t('b.publishRuleLong')}</div>
    ${b.serverProblems.length ? html`<div class="section-head" style="padding:0 10px">${t('b.serverProblems')}</div>
      ${b.serverProblems.map((p) => html`<button class="problem" @click=${() => goTo(b, p)}>
        <span class="sev error">${icon('error')}${t('b.server')}</span><span>${p.message}</span><span class="where">${p.path}</span></button>`)}` : nothing}
    ${errors.length + warnings.length === 0 && b.serverProblems.length === 0 ? html`<div class="empty-note" style="padding:10px">${icon('ok')} ${t('b.noProblems')}</div>` : nothing}
    ${errors.map(item)}${warnings.map(item)}
  </div>`;
}
