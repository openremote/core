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
 * Rendering of the menu editor (`menu-editor.ts`): the top bar, the tree, the item form, the menu settings, "Preview
 * as", the problems list and the dialogs. Pure templates over the editor's state; the commands live on the element.
 */
import { css, html, nothing, type TemplateResult } from 'lit';
import { live } from 'lit/directives/live.js';
import type { MenuLinkType, ViewSummary } from '../core/types.js';
import { hasToken } from '../ui/display-texts.js';
import { iconPicker, iconPreview } from '../ui/icon-picker.js';
import { icon, type IconName } from '../ui/icons.js';
import { t, type StringKey } from '../ui/i18n.js';
import { menuEditHash } from '../shell/routes.js';
import { urlProblem } from '../runtime/navigation.js';
import type { OrMenuEditor, RightTab } from './menu-editor.js';
import { usageApiOf } from '../packaging/where-used.js';
import {
  MENU_LIMITS, countItems, isInlineMenu, locate, visibleRows, type MenuItem, type MenuProblem, type ParamValue, type TreeRow,
} from './model.js';
import { parseRoles, rolePicker } from './roles.js';

const TYPE_LABEL: Record<MenuLinkType, StringKey> = { VIEW: 'menus.type.view', MENU: 'menus.type.menu', HYPERLINK: 'menus.type.link' };

/** The text of a field problem (the first error, else the first warning). */
function problemText(list: MenuProblem[]): string | undefined {
  return (list.find((p) => p.severity === 'error') ?? list[0])?.message;
}

function fieldError(e: OrMenuEditor, itemId: string | undefined, field: string): string | undefined {
  return problemText(e.fieldProblems(itemId, field).filter((p) => p.severity === 'error'));
}

function fieldWarning(e: OrMenuEditor, itemId: string | undefined, field: string): string | undefined {
  return problemText(e.fieldProblems(itemId, field).filter((p) => p.severity === 'warning'));
}

/** A value typed for an extra parameter: `true` / `false` → boolean, a finite number → number, else the text. */
export function parseParamValue(text: string): ParamValue {
  const s = text.trim();
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s !== '' && /^-?\d+(\.\d+)?$/.test(s) && Number.isFinite(Number(s))) return Number(s);
  return text;
}

// -----------------------------------------------------------------------------------------------------------------
// Frame

export function renderEditor(e: OrMenuEditor): unknown {
  const s = e.loadState;
  if (s.kind === 'forbidden') return html`<div class="pad"><div class="notice" role="alert">${t('menus.forbidden')}</div></div>`;
  if (s.kind === 'notFound' || s.kind === 'error') {
    return html`<div class="pad">
      <div class="notice error" role="alert">${s.message}</div>
      <div class="row"><a class="btn" href="#/views/menus" @click=${(ev: Event) => { ev.preventDefault(); e.close(); }}>${icon('back')}${t('menus.back')}</a>
      ${s.kind === 'error' ? html`<button class="btn" @click=${() => void e.load()}>${t('common.retry')}</button>` : nothing}</div></div>`;
  }
  if (s.kind !== 'ready' || !e.doc) return html`<div class="pad"><span class="muted">${t('common.loading')}</span></div>`;
  return html`
    <div class="frame" @keydown=${(ev: KeyboardEvent) => e.onKeyDown(ev)}>
      ${renderTopBar(e)}
      <vs-split class="main" storage-key="menu-editor-left" .size=${340} .min=${240} .max=${560} label=${t('menus.split')}>
        <div slot="start" class="left">${renderTree(e)}</div>
        <div slot="end" class="right">${renderRight(e)}</div>
      </vs-split>
    </div>
    <dialog aria-label=${t('dialog.aria')} @close=${() => e.cancelDialog()} @cancel=${(ev: Event) => ev.preventDefault()}
      @keydown=${(ev: KeyboardEvent) => e.onDialogKey(ev)}>${renderDialog(e)}</dialog>`;
}

function renderTopBar(e: OrMenuEditor): TemplateResult {
  const m = e.meta;
  const h = e.history;
  const errors = e.problems.filter((p) => p.severity === 'error').length;
  return html`<div class="topbar">
    <a class="btn" href="#/views/menus" @click=${(ev: Event) => { ev.preventDefault(); e.close(); }}>${icon('back')}${t('menus.back')}</a>
    <div class="title">
      <h2 title=${e.doc?.label || m?.name || ''} data-title>${e.doc?.label ? e.displayText(e.doc.label) : m?.name}</h2>
      <span class="mono muted">${m?.name}</span>
      ${e.isDirty ? html`<span class="chip" data-unsaved>${t('studio.unsaved')}</span>` : nothing}
    </div>
    <span class="spacer"></span>
    <!-- The rule sits left of the buttons, so that Save keeps its place when it appears or goes. -->
    ${errors ? html`<span id="save-rule" class="error-text save-rule" title=${t('menus.saveRule', { count: errors })}>${t('menus.saveRule', { count: errors })}</span>` : nothing}
    <span class="live ${e.liveIsError ? 'error' : ''}" role="status" aria-live="polite" aria-atomic="true">${e.live}</span>
    <button class="btn icon-only" ?disabled=${!h?.canUndo()} @click=${() => e.undo()} data-action="undo"
      title=${h?.undoLabel() ? t('b.undoWhat', { label: h.undoLabel() ?? '' }) : t('b.undo')} aria-label=${t('b.undo')}>${icon('undo')}</button>
    <button class="btn icon-only" ?disabled=${!h?.canRedo()} @click=${() => e.redo()} data-action="redo"
      title=${h?.redoLabel() ? t('b.redoWhat', { label: h.redoLabel() ?? '' }) : t('b.redo')} aria-label=${t('b.redo')}>${icon('redo')}</button>
    <button class="btn primary" data-action="save" ?disabled=${!!e.busy} @click=${() => void e.save()} title="Ctrl+S"
      aria-describedby=${errors ? 'save-rule' : nothing}>${icon('save')}${e.busy === 'save' ? t('studio.saving') : t('b.save')}</button>
  </div>`;
}

// -----------------------------------------------------------------------------------------------------------------
// Tree

function renderTree(e: OrMenuEditor): TemplateResult {
  const doc = e.doc;
  if (!doc) return html``;
  const rows = visibleRows(doc.items, e.collapsed);
  const sel = e.selectedItem;
  const at = sel ? locate(doc.items, sel.id) : undefined;
  const count = countItems(doc.items);
  const focusId = sel && rows.some((r) => r.item.id === sel.id) ? sel.id : rows[0]?.item.id;
  const problemIds = new Map<string, 'error' | 'warning'>();
  for (const p of e.problems) if (p.itemId && problemIds.get(p.itemId) !== 'error') problemIds.set(p.itemId, p.severity);
  const tool = (action: string, label: string, ic: IconName, run: () => void, disabled = false): TemplateResult =>
    html`<button class="btn icon-only small" data-action=${action} title=${label} aria-label=${label} ?disabled=${disabled} @click=${run}>${icon(ic)}</button>`;
  return html`<div class="tree-pane">
    <div class="tree-bar" role="toolbar" aria-label=${t('menus.tree.tools')} aria-controls="menu-tree">
      <button class="btn small" data-action="add" @click=${() => e.addItem()}>${icon('add')}${t('menus.cmd.add')}</button>
      ${tool('add-sub', t('menus.cmd.addSub'), 'into', () => e.addSubItem(), !sel)}
      ${tool('duplicate', t('menus.tool.duplicate'), 'duplicate', () => e.duplicateSelected(), !sel)}
      ${tool('up', t('menus.tool.up'), 'up', () => e.moveSelected(-1), !at || at.index === 0)}
      ${tool('down', t('menus.tool.down'), 'down', () => e.moveSelected(1), !at || at.index === at.siblings.length - 1)}
      ${tool('indent', t('menus.tool.indent'), 'into', () => e.indentSelected(), !at || at.index === 0)}
      ${tool('outdent', t('menus.tool.outdent'), 'outOf', () => e.outdentSelected(), !at?.parent)}
      ${tool('delete', t('menus.tool.delete'), 'delete', () => e.removeSelected(), !sel)}
    </div>
    ${e.treeMessage ? html`<div class="tree-message error-text" data-tree-message>${e.treeMessage}</div>` : nothing}
    <div class="tree-scroll">
      ${rows.length === 0 ? html`<p class="hint empty">${t('menus.tree.empty')}</p>` : nothing}
      <ul id="menu-tree" role="tree" aria-label=${t('menus.tree.label')} aria-describedby="tree-keys" @keydown=${(ev: KeyboardEvent) => e.onTreeKey(ev)}>
        ${rows.map((r) => renderRow(e, r, r.item.id === focusId, problemIds.get(r.item.id)))}
      </ul>
    </div>
    <div class="tree-foot hint">
      <span id="tree-keys">${t('menus.tree.keys')}</span>
      <span>${t('menus.tree.count', { count, max: MENU_LIMITS.items, depth: MENU_LIMITS.depth })}</span>
    </div>
  </div>`;
}

function renderRow(e: OrMenuEditor, r: TreeRow, focusable: boolean, problem: 'error' | 'warning' | undefined): TemplateResult {
  const item = r.item;
  const selected = item.id === e.selected;
  const editing = e.editing?.id === item.id ? e.editing : undefined;
  const drop = e.dropHint?.id === item.id ? e.dropHint.position : undefined;
  const typeText = item.linkType === 'MENU' && !isInlineMenu(item) ? t('menus.type.reference') : t(TYPE_LABEL[item.linkType]);
  return html`<li role="treeitem" data-id=${item.id} aria-level=${r.depth} aria-setsize=${r.setSize} aria-posinset=${r.index + 1}
      aria-selected=${selected ? 'true' : 'false'} aria-expanded=${r.expandable ? (r.expanded ? 'true' : 'false') : nothing}
      tabindex=${focusable ? 0 : -1} class="row ${selected ? 'selected' : ''} ${drop ? `drop-${drop}` : ''}" style="--depth:${r.depth - 1}"
      draggable=${editing ? 'false' : 'true'}
      @click=${(ev: Event) => { if (!editing) { ev.stopPropagation(); e.select(item.id, true); } }}
      @dblclick=${() => { e.editing = { id: item.id, text: item.label }; }}
      @dragstart=${(ev: DragEvent) => { e.dragId = item.id; ev.dataTransfer?.setData('text/plain', item.id); if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move'; }}
      @dragend=${() => { e.dragId = undefined; e.dropHint = undefined; }}
      @dragover=${(ev: DragEvent) => {
        if (!e.dragId) return;
        ev.preventDefault();
        const position = e.dropPositionFor(ev, ev.currentTarget as HTMLElement, item);
        if (e.dropHint?.id !== item.id || e.dropHint.position !== position) e.dropHint = { id: item.id, position };
      }}
      @dragleave=${(ev: DragEvent) => { if (e.dropHint?.id === item.id && !(ev.currentTarget as HTMLElement).contains(ev.relatedTarget as Node | null)) e.dropHint = undefined; }}
      @drop=${(ev: DragEvent) => { ev.preventDefault(); e.dropOn(item.id, e.dropPositionFor(ev, ev.currentTarget as HTMLElement, item)); }}>
    <span class="row-inner">
      ${r.expandable
        ? html`<span class="twisty" aria-hidden="true" @click=${(ev: Event) => { ev.stopPropagation(); e.select(item.id); e.toggle(item.id, !r.expanded); }}>${icon(r.expanded ? 'expanded' : 'collapsed')}</span>`
        : html`<span class="twisty" aria-hidden="true"></span>`}
      <span class="row-icon">${iconPreview(item.icon ?? '', item.label)}</span>
      ${editing
        ? html`<input class="rename" aria-label=${t('menus.renameLabel')} .value=${live(editing.text)}
            @input=${(ev: Event) => { e.editing = { id: item.id, text: (ev.target as HTMLInputElement).value }; }}
            @keydown=${(ev: KeyboardEvent) => {
              ev.stopPropagation();
              if (ev.key === 'Enter') { ev.preventDefault(); e.commitRename(); }
              if (ev.key === 'Escape') { ev.preventDefault(); e.editing = undefined; e.select(item.id, true); }
            }}
            @blur=${() => { if (e.editing?.id === item.id) e.commitRename(); }}>`
        : html`<span class="row-label" title=${hasToken(item.label) ? item.label : nothing}>${item.label ? e.displayText(item.label) : html`<em class="muted">${t('menus.untitled')}</em>`}</span>`}
      <span class="row-meta">
        ${item.isDefault ? html`<span class="chip default" title=${t('menus.default')}>${t('menus.defaultShort')}</span>` : nothing}
        ${item.allowedRoles?.length ? html`<span class="chip" title=${item.allowedRoles.join(', ')}>${icon('lock')}<span class="sr-only">${t('menus.restricted')}</span></span>` : nothing}
        <span class="chip type">${typeText}</span>
        ${problem ? html`<span class="mark ${problem}" title=${t(problem === 'error' ? 'menus.hasError' : 'menus.hasWarning')}>${icon(problem === 'error' ? 'error' : 'alert')}<span class="sr-only">${t(problem === 'error' ? 'menus.hasError' : 'menus.hasWarning')}</span></span>` : nothing}
      </span>
    </span>
  </li>`;
}

// -----------------------------------------------------------------------------------------------------------------
// Right side

const TABS: ReadonlyArray<[RightTab, StringKey]> = [['item', 'menus.tab.item'], ['menu', 'menus.tab.menu'], ['preview', 'menus.tab.preview'], ['problems', 'menus.tab.problems']];

function onTabKey(e: OrMenuEditor, ev: KeyboardEvent): void {
  if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight' && ev.key !== 'Home' && ev.key !== 'End') return;
  ev.preventDefault();
  const i = TABS.findIndex(([k]) => k === e.rightTab);
  const n = TABS.length;
  const next = ev.key === 'Home' ? 0 : ev.key === 'End' ? n - 1 : (i + (ev.key === 'ArrowRight' ? 1 : -1) + n) % n;
  e.rightTab = (TABS[next] as [RightTab, StringKey])[0];
  void e.updateComplete.then(() => (e.renderRoot.querySelector(`#tab-${e.rightTab}`) as HTMLElement | null)?.focus());
}

function renderRight(e: OrMenuEditor): TemplateResult {
  const problems = e.problems;
  const errors = problems.filter((p) => p.severity === 'error').length;
  return html`<div class="side">
    <div class="tabs" role="tablist" aria-label=${t('menus.tabs')} @keydown=${(ev: KeyboardEvent) => onTabKey(e, ev)}>
      ${TABS.map(([k, label]) => html`<button role="tab" id="tab-${k}" aria-controls="panel-${k}" aria-selected=${e.rightTab === k ? 'true' : 'false'}
        tabindex=${e.rightTab === k ? 0 : -1} @click=${() => { e.rightTab = k; }}>${t(label)}
        ${k === 'problems' && problems.length ? html`<span class="badge ${errors ? 'error' : ''}">${problems.length}</span>` : nothing}</button>`)}
    </div>
    <div class="panel" role="tabpanel" id="panel-${e.rightTab}" aria-labelledby="tab-${e.rightTab}">
      ${e.rightTab === 'item' ? renderItemForm(e) : e.rightTab === 'menu' ? renderSettings(e) : e.rightTab === 'preview' ? renderPreview(e) : renderProblems(e)}
    </div>
  </div>`;
}

// -----------------------------------------------------------------------------------------------------------------
// Item form

/** Under a label field with `[[key]]` tokens: the text as the menu shows it (the field keeps the raw token). */
function resolvedHint(e: OrMenuEditor, inputId: string, text: string | undefined): TemplateResult | typeof nothing {
  if (!text || !hasToken(text)) return nothing;
  return html`<div id="${inputId}-resolved" class="hint" data-resolved>${t('b.resolvedAs', { text: e.displayText(text) })}</div>`;
}

function renderItemForm(e: OrMenuEditor): TemplateResult {
  const item = e.selectedItem;
  if (!item) return html`<p class="hint">${t('menus.noItem')}</p>`;
  const id = item.id;
  const labelErr = fieldError(e, id, 'label');
  const iconErr = fieldError(e, id, 'icon');
  const defaultErr = fieldError(e, id, 'isDefault');
  return html`<form class="form" data-item=${id} @submit=${(ev: Event) => ev.preventDefault()}>
    <div class="field">
      <label for="item-label">${t('menus.f.label')}</label>
      <div class="with-token"><input id="item-label" .value=${live(item.label)} maxlength="400" aria-invalid=${labelErr ? 'true' : 'false'}
        aria-describedby=${[labelErr ? 'item-label-error' : '', hasToken(item.label) ? 'item-label-resolved' : ''].filter(Boolean).join(' ') || nothing}
        @input=${(ev: Event) => e.updateSelected({ label: (ev.target as HTMLInputElement).value }, t('menus.cmd.rename'), `label:${id}`)}>
        <vs-token-picker .keys=${e.textKeys} .value=${item.label} field=${t('menus.f.label')} ?can-create=${e.canWrite}
          @vs-token-pick=${(ev: CustomEvent<{ value: string }>) => e.updateSelected({ label: ev.detail.value }, t('menus.cmd.rename'))}></vs-token-picker></div>
      ${resolvedHint(e, 'item-label', item.label)}
      ${labelErr ? html`<div id="item-label-error" class="error-text">${labelErr}</div>` : nothing}
    </div>
    <div class="field">
      <label for="item-icon">${t('menus.f.icon')}</label>
      ${iconPicker({
        id: 'item-icon', value: item.icon ?? '', open: e.iconOpen === 'item-icon', error: iconErr,
        onInput: (v) => e.updateSelected({ icon: v || undefined }, t('menus.cmd.icon'), `icon:${id}`),
        onPick: (v) => { e.updateSelected({ icon: v || undefined }, t('menus.cmd.icon')); e.iconOpen = undefined; },
        onToggle: (open) => { e.iconOpen = open ? 'item-icon' : undefined; },
      })}
    </div>
    <fieldset class="types"><legend>${t('menus.f.type')}</legend>
      ${(['VIEW', 'MENU', 'HYPERLINK'] as const).map((type) => html`<label class="radio">
        <input type="radio" name="item-type" value=${type} .checked=${live(item.linkType === type)} @change=${() => e.setType(type)}>${t(TYPE_LABEL[type])}</label>`)}
    </fieldset>
    ${item.linkType === 'VIEW' ? renderViewFields(e, item) : item.linkType === 'MENU' ? renderMenuFields(e, item) : renderLinkFields(e, item)}
    <div class="field">
      <label class="check"><input type="checkbox" data-field="default" .checked=${live(item.isDefault === true)} ?disabled=${item.linkType !== 'VIEW'}
        aria-describedby="item-default-hint" @change=${(ev: Event) => e.setDefault((ev.target as HTMLInputElement).checked)}>${t('menus.f.default')}</label>
      <div id="item-default-hint" class="hint">${item.linkType === 'VIEW' ? t('menus.f.defaultHint') : t('menus.f.defaultOnlyView')}</div>
      ${defaultErr ? html`<div class="error-text">${defaultErr}</div>` : nothing}
    </div>
    ${rolePicker({
      id: 'item-roles', legend: t('menus.f.roles'), value: item.allowedRoles ?? [], roles: e.realmRoles,
      emptyText: t('menus.f.rolesInherit'), draft: e.roleDrafts['item-roles'] ?? '', error: fieldError(e, id, 'allowedRoles'),
      onDraft: (text) => { e.roleDrafts = { ...e.roleDrafts, 'item-roles': text }; },
      onChange: (roles) => e.updateSelected({ allowedRoles: roles.length ? roles : undefined }, t('menus.cmd.roles')),
    })}
    <p class="hint mono">${t('menus.f.itemId', { id })}</p>
  </form>`;
}

function viewOptionText(e: OrMenuEditor, v: ViewSummary): string {
  return `${e.displayText(v.displayName)} (${v.name})${v.status === 'PUBLISHED' ? '' : ` · ${t('menus.f.notPublishedShort')}`}`;
}

function renderViewFields(e: OrMenuEditor, item: MenuItem): TemplateResult {
  const id = item.id;
  const dest = item.destination ?? '';
  const destErr = fieldError(e, id, 'destination');
  const destWarn = fieldWarning(e, id, 'destination');
  const views = e.views;
  let picker: TemplateResult;
  if (Array.isArray(views)) {
    const q = e.viewQuery.trim().toLowerCase();
    const shown = views.filter((v) => v.viewType !== 'LAYOUT' && v.viewType !== 'DIALOG')
      .filter((v) => !q || v.name.includes(q) || v.displayName.toLowerCase().includes(q))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
    const current = views.find((v) => v.name === dest);
    picker = html`
      <label for="item-view-search" class="sr-only">${t('menus.f.viewSearch')}</label>
      <input id="item-view-search" type="search" placeholder=${t('menus.f.viewSearch')} .value=${live(e.viewQuery)}
        @input=${(ev: Event) => { e.viewQuery = (ev.target as HTMLInputElement).value; }}>
      <select id="item-view" size="6" aria-invalid=${destErr ? 'true' : 'false'} aria-describedby="item-view-state"
        @change=${(ev: Event) => {
          const name = (ev.target as HTMLSelectElement).value;
          e.updateSelected({ destination: name }, t('menus.cmd.view'));
          e.ensureViewParams(name);
        }}>
        ${current && !shown.includes(current) ? html`<option value=${current.name} selected>${viewOptionText(e, current)}</option>` : nothing}
        ${shown.map((v) => html`<option value=${v.name} ?selected=${v.name === dest}>${viewOptionText(e, v)}</option>`)}
      </select>
      ${shown.length === 0 ? html`<div class="hint">${t('menus.f.noViews')}</div>` : nothing}`;
  } else {
    picker = html`<input id="item-view" class="mono" .value=${live(dest)} aria-invalid=${destErr ? 'true' : 'false'} aria-describedby="item-view-state"
      @input=${(ev: Event) => e.updateSelected({ destination: (ev.target as HTMLInputElement).value.trim() }, t('menus.cmd.view'), `view:${id}`)}>
      <div class="hint">${views === undefined ? t('common.loading') : t('menus.f.viewsRefused')}</div>`;
  }
  return html`<div class="field">
      <label for="item-view">${t('menus.f.view')}</label>
      ${picker}
      <div id="item-view-state">
        ${dest ? html`<div class="hint">${t('menus.f.viewChosen', { name: dest })}</div>` : nothing}
        ${destErr ? html`<div class="error-text">${destErr}</div>` : nothing}
        ${destWarn ? html`<div class="notice warn" data-warning="destination">${destWarn}</div>` : nothing}
      </div>
    </div>
    ${renderParams(e, item)}`;
}

function renderParams(e: OrMenuEditor, item: MenuItem): TemplateResult {
  const dest = item.destination ?? '';
  const declared = e.viewParams[dest];
  const defs = declared && typeof declared === 'object' ? declared : {};
  const params = item.params ?? {};
  const setParam = (name: string, value: ParamValue | undefined, merge = true): void => {
    // The item as it is now: several events can come before the next render.
    const next: Record<string, ParamValue> = { ...(e.selectedItem?.params ?? params) };
    if (value === undefined) delete next[name];
    else next[name] = value;
    e.updateSelected({ params: Object.keys(next).length ? next : undefined }, t('menus.cmd.param', { name }), merge ? `param:${item.id}:${name}` : undefined);
  };
  const extras = Object.keys(params).filter((k) => !(k in defs));
  const draft = e.roleDrafts['param-name'] ?? '';
  const draftValue = e.roleDrafts['param-value'] ?? '';
  const paramsErr = fieldError(e, item.id, 'params');
  return html`<fieldset class="params"><legend>${t('menus.f.params')}</legend>
    ${declared === 'loading' ? html`<div class="hint">${t('common.loading')}</div>` : nothing}
    ${declared === 'failed' ? html`<div class="hint">${t('menus.f.paramsFailed')}</div>` : nothing}
    ${Object.entries(defs).map(([name, def]) => {
      const inputId = `param-${name}`;
      const value = params[name];
      const err = fieldError(e, item.id, `params.${name}`) ?? fieldWarning(e, item.id, `params.${name}`);
      const hint = `${def.baseType}${def.required ? `, ${t('menus.f.required')}` : ''}${def.default !== undefined ? `, ${t('menus.f.defaultValue', { value: String(def.default) })}` : ''}`;
      let control: TemplateResult;
      if (def.baseType === 'BOOLEAN') {
        control = html`<select id=${inputId} data-param=${name} .value=${live(value === undefined ? '' : String(value))}
          @change=${(ev: Event) => { const v = (ev.target as HTMLSelectElement).value; setParam(name, v === '' ? undefined : v === 'true', false); }}>
          <option value="">${t('menus.f.unset')}</option><option value="true">true</option><option value="false">false</option></select>`;
      } else if (def.baseType === 'NUMBER') {
        control = html`<input id=${inputId} data-param=${name} type="number" step="any" .value=${live(value === undefined ? '' : String(value))}
          @input=${(ev: Event) => { const s = (ev.target as HTMLInputElement).value; setParam(name, s === '' ? undefined : Number.isFinite(Number(s)) ? Number(s) : s); }}>`;
      } else {
        control = html`<input id=${inputId} data-param=${name} .value=${live(value === undefined ? '' : String(value))}
          @input=${(ev: Event) => { const s = (ev.target as HTMLInputElement).value; setParam(name, s === '' ? undefined : s); }}>`;
      }
      return html`<div class="param-row"><label for=${inputId} class="mono">${name}</label>${control}
        <span class="hint">${hint}</span>${err ? html`<span class="error-text">${err}</span>` : nothing}</div>`;
    })}
    ${extras.map((name) => {
      const value = params[name];
      const err = fieldError(e, item.id, `params.${name}`);
      return html`<div class="param-row extra"><label for="extra-${name}" class="mono">${name}</label>
        <input id="extra-${name}" data-param=${name} .value=${live(String(value))}
          @input=${(ev: Event) => setParam(name, parseParamValue((ev.target as HTMLInputElement).value))}>
        <button type="button" class="btn small icon-only" aria-label=${t('menus.f.paramRemove', { name })} title=${t('menus.f.paramRemove', { name })}
          @click=${() => setParam(name, undefined, false)}>${icon('delete')}</button>
        ${err ? html`<span class="error-text">${err}</span>` : nothing}</div>`;
    })}
    <div class="param-add">
      <label for="param-new-name" class="sr-only">${t('menus.f.paramName')}</label>
      <input id="param-new-name" class="mono" placeholder=${t('menus.f.paramName')} .value=${live(draft)}
        @input=${(ev: Event) => { e.roleDrafts = { ...e.roleDrafts, 'param-name': (ev.target as HTMLInputElement).value.trim() }; }}>
      <label for="param-new-value" class="sr-only">${t('menus.f.paramValue')}</label>
      <input id="param-new-value" placeholder=${t('menus.f.paramValue')} .value=${live(draftValue)}
        @input=${(ev: Event) => { e.roleDrafts = { ...e.roleDrafts, 'param-value': (ev.target as HTMLInputElement).value }; }}>
      <button type="button" class="btn small" ?disabled=${!draft || draft in params}
        @click=${() => { setParam(draft, parseParamValue(draftValue), false); e.roleDrafts = { ...e.roleDrafts, 'param-name': '', 'param-value': '' }; }}>${icon('add')}${t('menus.f.paramAdd')}</button>
    </div>
    <div class="hint">${t('menus.f.paramsHint')}</div>
    ${paramsErr ? html`<div class="error-text">${paramsErr}</div>` : nothing}
  </fieldset>`;
}

function renderMenuFields(e: OrMenuEditor, item: MenuItem): TemplateResult {
  const inline = isInlineMenu(item);
  const dest = item.destination ?? '';
  const err = fieldError(e, item.id, 'destination');
  const warn = fieldWarning(e, item.id, 'destination') ?? fieldWarning(e, item.id, 'items');
  const menus = e.menuList;
  const self = e.meta?.name;
  return html`<fieldset class="types"><legend>${t('menus.f.source')}</legend>
      <label class="radio"><input type="radio" name="menu-source" value="inline" .checked=${live(inline)} @change=${() => e.setSource('inline')}>${t('menus.f.inline')}</label>
      <label class="radio"><input type="radio" name="menu-source" value="reference" .checked=${live(!inline)} @change=${() => e.setSource('reference')}>${t('menus.f.reference')}</label>
    </fieldset>
    ${inline ? html`<div class="hint">${t('menus.f.inlineHint', { count: item.items?.length ?? 0 })}</div>` : html`<div class="field">
      <label for="item-menu">${t('menus.f.menu')}</label>
      ${Array.isArray(menus) ? html`<select id="item-menu" .value=${live(dest)} aria-invalid=${err ? 'true' : 'false'}
          @change=${(ev: Event) => e.updateSelected({ destination: (ev.target as HTMLSelectElement).value }, t('menus.cmd.menuRef'))}>
          <option value="">${t('menus.f.chooseMenu')}</option>
          ${menus.filter((m) => m.name !== self).map((m) => html`<option value=${m.name} ?selected=${m.name === dest}>${m.label ? `${e.displayText(m.label)} (${m.name})` : m.name}</option>`)}
        </select>`
        : html`<input id="item-menu" class="mono" .value=${live(dest)} aria-invalid=${err ? 'true' : 'false'}
          @input=${(ev: Event) => e.updateSelected({ destination: (ev.target as HTMLInputElement).value.trim() }, t('menus.cmd.menuRef'), `menu:${item.id}`)}>`}
      ${dest && dest !== self ? html`<a class="hint" href=${menuEditHash(dest)}>${t('menus.f.openMenu', { name: dest })}</a>` : nothing}
      ${err ? html`<div class="error-text">${err}</div>` : nothing}
    </div>`}
    ${warn ? html`<div class="notice warn" data-warning="menu">${warn}</div>` : nothing}`;
}

function renderLinkFields(e: OrMenuEditor, item: MenuItem): TemplateResult {
  const url = item.destination ?? '';
  const err = fieldError(e, item.id, 'destination') ?? (url ? urlProblem(url) : undefined);
  return html`<div class="field">
      <label for="item-url">${t('menus.f.url')}</label>
      <input id="item-url" class="mono" type="text" inputmode="url" .value=${live(url)} aria-invalid=${err ? 'true' : 'false'}
        aria-describedby="item-url-hint${err ? ' item-url-error' : ''}"
        @input=${(ev: Event) => e.updateSelected({ destination: (ev.target as HTMLInputElement).value }, t('menus.cmd.url'), `url:${item.id}`)}>
      ${err ? html`<div id="item-url-error" class="error-text">${err}</div>` : nothing}
      <div id="item-url-hint" class="hint">${t('menus.f.urlHint')}</div>
    </div>
    <div class="field">
      <label for="item-target">${t('menus.f.target')}</label>
      <select id="item-target" .value=${live(item.target ?? '_self')}
        @change=${(ev: Event) => e.updateSelected({ target: (ev.target as HTMLSelectElement).value === '_blank' ? '_blank' : undefined }, t('menus.cmd.target'))}>
        <option value="_self">${t('menus.f.targetSelf')}</option><option value="_blank">${t('menus.f.targetBlank')}</option>
      </select>
    </div>`;
}

// -----------------------------------------------------------------------------------------------------------------
// Menu settings, where used

function renderSettings(e: OrMenuEditor): TemplateResult {
  const doc = e.doc;
  if (!doc) return html``;
  const labelErr = fieldError(e, undefined, 'label');
  return html`<form class="form" @submit=${(ev: Event) => ev.preventDefault()}>
    <div class="field"><span class="label">${t('menus.col.name')}</span><span class="mono">${e.meta?.name}</span>
      <span class="hint">${t('menus.nameFixed')}</span></div>
    <div class="field">
      <label for="menu-label">${t('menus.f.menuLabel')}</label>
      <input id="menu-label" .value=${live(doc.label)} aria-invalid=${labelErr ? 'true' : 'false'}
        aria-describedby=${hasToken(doc.label) ? 'menu-label-resolved' : nothing}
        @input=${(ev: Event) => e.updateSettings({ label: (ev.target as HTMLInputElement).value }, t('menus.cmd.menuLabel'), 'menu-label')}>
      ${resolvedHint(e, 'menu-label', doc.label)}
      ${labelErr ? html`<div class="error-text">${labelErr}</div>` : nothing}
    </div>
    <div class="field">
      <label for="menu-icon">${t('menus.f.icon')}</label>
      ${iconPicker({
        id: 'menu-icon', value: doc.icon, open: e.iconOpen === 'menu-icon', error: fieldError(e, undefined, 'icon'),
        onInput: (v) => e.updateSettings({ icon: v }, t('menus.cmd.menuIcon'), 'menu-icon'),
        onPick: (v) => { e.updateSettings({ icon: v }, t('menus.cmd.menuIcon')); e.iconOpen = undefined; },
        onToggle: (open) => { e.iconOpen = open ? 'menu-icon' : undefined; },
      })}
    </div>
    ${rolePicker({
      id: 'menu-roles', legend: t('menus.f.menuRoles'), value: doc.allowedRoles, roles: e.realmRoles,
      emptyText: t('menus.f.menuRolesEmpty'), draft: e.roleDrafts['menu-roles'] ?? '', error: fieldError(e, undefined, 'allowedRoles'),
      onDraft: (text) => { e.roleDrafts = { ...e.roleDrafts, 'menu-roles': text }; },
      onChange: (roles) => e.updateSettings({ allowedRoles: roles }, t('menus.cmd.menuRoles')),
    })}
    <section class="where" aria-labelledby="where-title">
      <h3 id="where-title">${t('menus.where.title')}</h3>
      <p class="hint">${t('menus.where.hintServer')}</p>
      ${e.meta ? html`<vs-where-used kind="menu" ref=${e.meta.name} .api=${usageApiOf(e.client)} .label=${(x: string) => e.displayText(x)}></vs-where-used>` : nothing}
    </section>
  </form>`;
}

// -----------------------------------------------------------------------------------------------------------------
// Preview as

function renderPreview(e: OrMenuEditor): TemplateResult {
  const p = e.preview;
  const roles = p.roles ?? [];
  const known = Array.isArray(e.realmRoles) ? e.realmRoles.map((r) => r.name) : [];
  const choices = [...new Set([...known, ...(p.own ?? []), ...roles])].sort();
  const setRoles = (next: string[]): void => { e.preview = { ...e.preview, roles: next }; };
  return html`<div class="form preview">
    <p class="hint">${t('menus.preview.hint')}</p>
    <fieldset class="roles"><legend>${t('menus.preview.roles')}</legend>
      <div class="role-list">
        ${choices.map((r) => html`<label class="role-option"><input type="checkbox" data-role=${r} .checked=${live(roles.includes(r))}
          @change=${(ev: Event) => { const now = e.preview.roles ?? []; setRoles((ev.target as HTMLInputElement).checked ? [...now, r] : now.filter((x) => x !== r)); }}><span class="mono">${r}</span></label>`)}
      </div>
      <div class="role-add">
        <input id="preview-role" aria-label=${t('roles.addLabel')} list="preview-known" placeholder=${t('roles.placeholder')} .value=${live(p.draft)}
          @input=${(ev: Event) => { e.preview = { ...e.preview, draft: (ev.target as HTMLInputElement).value }; }}
          @keydown=${(ev: KeyboardEvent) => { if (ev.key === 'Enter') { ev.preventDefault(); addPreviewRoles(e, (ev.target as HTMLInputElement).value); } }}>
        <datalist id="preview-known">${['read', 'write', 'read:admin', 'write:admin'].map((r) => html`<option value=${r}></option>`)}</datalist>
        <button type="button" class="btn small" ?disabled=${parseRoles(p.draft).length === 0}
          @click=${() => addPreviewRoles(e, e.preview.draft)}>${icon('add')}${t('roles.add')}</button>
        <button type="button" class="btn small" ?disabled=${!p.own} @click=${() => setRoles([...(p.own ?? [])])}>${t('menus.preview.mine')}</button>
      </div>
    </fieldset>
    <label class="check"><input type="checkbox" data-field="super-user" .checked=${live(p.superUser)}
      @change=${(ev: Event) => { e.preview = { ...e.preview, superUser: (ev.target as HTMLInputElement).checked }; }}>${t('menus.preview.superUser')}</label>
    <div class="row">
      <label for="preview-orientation">${t('menus.preview.orientation')}</label>
      <select id="preview-orientation" .value=${live(p.orientation)}
        @change=${(ev: Event) => { e.preview = { ...e.preview, orientation: (ev.target as HTMLSelectElement).value === 'horizontal' ? 'horizontal' : 'vertical' }; }}>
        <option value="vertical">${t('menus.preview.vertical')}</option><option value="horizontal">${t('menus.preview.horizontal')}</option>
      </select>
      <button type="button" class="btn primary" data-action="preview" ?disabled=${p.busy} @click=${() => void e.runPreview()}>${icon('play')}${t('menus.preview.show')}</button>
    </div>
    ${e.isDirty ? html`<p class="hint" data-preview-unsaved>${t('menus.preview.unsavedHint')}</p>` : nothing}
    ${p.error ? html`<div class="notice error" role="alert">${p.error}</div>` : nothing}
    ${p.result ? html`<div class="hint">${p.unsaved ? html`<span class="chip" data-preview-of-unsaved>${t('menus.preview.ofUnsaved')}</span> ` : nothing}${t('menus.preview.for', { roles: p.superUser ? t('menus.preview.superUser') : roles.join(', ') || t('menus.preview.noRoles') })}</div>
      <vs-menu-preview .menu=${p.result} .backend=${e.previewBackend} realm=${e.session?.realm ?? ''} locale=${e.session?.locale ?? 'en'}
        orientation=${p.orientation}></vs-menu-preview>` : nothing}
  </div>`;
}

function addPreviewRoles(e: OrMenuEditor, text: string): void {
  const roles = e.preview.roles ?? [];
  e.preview = { ...e.preview, roles: [...new Set([...roles, ...parseRoles(text)])], draft: '' };
}

// -----------------------------------------------------------------------------------------------------------------
// Problems

function renderProblems(e: OrMenuEditor): TemplateResult {
  const list = e.problems;
  if (list.length === 0) return html`<p class="hint" data-no-problems>${t('menus.problems.none')}</p>`;
  const where = (p: MenuProblem): string => {
    if (!p.itemId) return t(p.field === 'items' || p.field === 'menu' ? 'menus.problems.wholeMenu' : 'menus.problems.settings');
    const item = e.doc ? locate(e.doc.items, p.itemId)?.item : undefined;
    return item?.label || p.itemId;
  };
  return html`<ul class="problems" aria-label=${t('menus.tab.problems')}>
    ${list.map((p) => html`<li class=${p.severity}>
      <button type="button" class="problem" data-path=${p.path} @click=${() => goToProblem(e, p)}>
        ${icon(p.severity === 'error' ? 'error' : 'alert')}
        <span><strong>${where(p)}</strong> <span class="mono muted">${p.path}</span><br>${p.message}
        ${p.source === 'server' ? html`<span class="chip">${t('menus.problems.server')}</span>` : nothing}</span>
      </button></li>`)}
  </ul>`;
}

/** Selects the item of a problem and shows its field. */
export function goToProblem(e: OrMenuEditor, p: MenuProblem): void {
  if (p.itemId) {
    e.select(p.itemId);
    e.rightTab = 'item';
  } else {
    e.rightTab = p.field === 'items' || p.field === 'menu' ? 'problems' : 'menu';
  }
  const fieldId = p.itemId
    ? ({ label: 'item-label', icon: 'item-icon', destination: 'item-view', allowedRoles: 'item-roles' } as Record<string, string>)[p.field]
    : ({ label: 'menu-label', icon: 'menu-icon', allowedRoles: 'menu-roles' } as Record<string, string>)[p.field];
  void e.updateComplete.then(() => {
    const target = (fieldId && (e.renderRoot.querySelector(`#${fieldId}`) ?? e.renderRoot.querySelector('#item-url') ?? e.renderRoot.querySelector('#item-menu')))
      || e.renderRoot.querySelector(`[role=treeitem][data-id="${CSS.escape(p.itemId ?? '')}"]`);
    (target as HTMLElement | null)?.focus();
  });
  e.announce(p.message);
}

// -----------------------------------------------------------------------------------------------------------------
// Dialogs

function renderDialog(e: OrMenuEditor): unknown {
  const d = e.dialog;
  if (!d) return nothing;
  if (d.kind === 'conflict') {
    return html`<header>${t('dialog.conflict.title')}</header>
      <div class="body"><p>${t('menus.conflictText', { user: d.updatedBy, time: d.updatedAt ? new Date(d.updatedAt).toLocaleString() : '?' })}</p>
        <p class="hint">${t('dialog.conflict.hint')}</p></div>
      <footer><button class="btn" @click=${() => e.cancelDialog()}>${t('common.cancel')}</button>
        <button class="btn" data-action="reload" @click=${() => void e.resolveConflict('reload')}>${t('dialog.conflict.reload')}</button>
        <button class="btn danger" data-action="overwrite" autofocus @click=${() => void e.resolveConflict('overwrite')}>${t('dialog.conflict.overwrite')}</button></footer>`;
  }
  const finish = (ok: boolean): void => { e.dialog = undefined; d.resolve(ok); };
  return html`<header>${t('dialog.leave.title')}</header>
    <div class="body"><p>${t('menus.leaveText', { name: e.meta?.name ?? '' })}</p></div>
    <footer><button class="btn" autofocus data-action="stay" @click=${() => finish(false)}>${t('b.leaveStay')}</button>
      <button class="btn danger" data-action="discard" @click=${() => { e.discardChanges(); finish(true); }}>${t('b.leaveDiscard')}</button>
      <button class="btn primary" data-action="save-leave" @click=${async () => { e.dialog = undefined; d.resolve(await e.save()); }}>${t('b.leaveSave')}</button></footer>`;
}

// -----------------------------------------------------------------------------------------------------------------
// Styles

export const editorStyles = css`
  :host { display: flex; flex-direction: column; height: 100%; min-height: 0; min-width: 0; }
  .pad { padding: 16px; display: grid; gap: 10px; }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .frame { display: flex; flex-direction: column; height: 100%; min-height: 0; }
  .topbar { display: flex; align-items: center; gap: 8px; padding: 6px 12px; background: var(--vs-surface); border-bottom: 1px solid var(--vs-border); flex-wrap: wrap; }
  .topbar .title { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
  .topbar h2 { font-size: 16px; font-weight: 500; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 32ch; }
  .topbar .spacer { flex: 1; }
  .topbar .save-rule { max-width: 28ch; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .live { font-size: 12px; color: var(--vs-muted); max-width: 40ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .live.error { color: var(--vs-error); }
  .main { flex: 1 1 auto; min-height: 0; }
  .left, .right { height: 100%; min-height: 0; display: flex; flex-direction: column; }
  .tree-pane { display: flex; flex-direction: column; height: 100%; min-height: 0; }
  .tree-bar { display: flex; gap: 4px; padding: 6px 8px; border-bottom: 1px solid var(--vs-border); flex-wrap: wrap; }
  .tree-message { padding: 4px 10px; }
  .tree-scroll { flex: 1 1 auto; overflow: auto; padding: 4px 0; }
  .tree-foot { display: grid; gap: 2px; padding: 6px 10px; border-top: 1px solid var(--vs-border); }
  .empty { padding: 8px 12px; }
  ul[role=tree] { list-style: none; margin: 0; padding: 0; }
  .row[role=treeitem] { display: block; cursor: pointer; outline: none; border: 1px solid transparent; }
  .row[role=treeitem]:focus-visible { outline: 2px solid var(--vs-primary); outline-offset: -2px; }
  .row[role=treeitem]:hover { background: var(--vs-hover); }
  .row[role=treeitem].selected { background: var(--vs-selected); }
  .row.drop-before { border-top-color: var(--vs-primary); }
  .row.drop-after { border-bottom-color: var(--vs-primary); }
  .row.drop-inside { border-color: var(--vs-primary); }
  .row-inner { display: flex; align-items: center; gap: 6px; padding: 4px 8px 4px calc(8px + var(--depth, 0) * 18px); min-height: 28px; }
  .twisty { width: 18px; height: 18px; display: inline-flex; flex: none; }
  .twisty svg, .row-meta svg { width: 16px; height: 16px; fill: currentColor; }
  .row-icon { display: inline-flex; flex: none; }
  .row-icon svg.icon { width: 18px; height: 18px; fill: currentColor; }
  .row-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rename { flex: 1 1 auto; min-width: 0; padding: 2px 6px; }
  .row-meta { display: inline-flex; gap: 4px; align-items: center; flex: none; }
  .chip.default { border-color: var(--vs-primary); }
  .chip.type { font-weight: 400; }
  .mark.error { color: var(--vs-error); }
  .mark.warning { color: var(--vs-warn); }
  .side { display: flex; flex-direction: column; height: 100%; min-height: 0; }
  .side .tabs { flex: none; }
  .panel { flex: 1 1 auto; overflow: auto; padding: 12px 14px; }
  .form { display: grid; gap: 12px; max-width: 640px; }
  .field { display: grid; gap: 4px; }
  .with-token { display: flex; gap: 4px; align-items: center; min-width: 0; }
  .with-token > input { flex: 1 1 auto; min-width: 0; }
  .field > label, .field > .label { font-weight: 500; font-size: 13px; }
  fieldset { border: 1px solid var(--vs-border); border-radius: 4px; padding: 6px 10px 8px; margin: 0; min-width: 0; display: grid; gap: 6px; }
  legend { font-size: 12px; font-weight: 500; padding: 0 4px; }
  fieldset.types { display: flex; gap: 16px; flex-wrap: wrap; }
  .radio, .check { display: inline-flex; gap: 6px; align-items: center; font-size: 13px; }
  select[size] { min-height: 120px; }
  .param-row { display: grid; grid-template-columns: minmax(90px, 160px) 1fr auto; gap: 4px 8px; align-items: center; }
  .param-row .hint, .param-row .error-text { grid-column: 2 / -1; }
  .param-add { display: flex; gap: 6px; flex-wrap: wrap; }
  .param-add input { flex: 1 1 120px; min-width: 0; }
  .where { display: grid; gap: 6px; border-top: 1px solid var(--vs-border); padding-top: 10px; }
  .where h3 { font-size: 14px; font-weight: 500; margin: 0; }
  .where-list { margin: 0; padding-left: 18px; }
  .preview .role-list { max-height: 160px; }
  ul.problems { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
  .problem { display: flex; gap: 8px; align-items: flex-start; width: 100%; text-align: left; border: 1px solid var(--vs-border); border-radius: 4px; background: var(--vs-surface); padding: 6px 8px; cursor: pointer; font: inherit; color: inherit; }
  .problem:hover { background: var(--vs-hover); }
  .problem svg { width: 16px; height: 16px; flex: none; fill: currentColor; margin-top: 2px; }
  li.error .problem svg { color: var(--vs-error); }
  li.warning .problem svg { color: var(--vs-warn); }
  @media (max-width: 1100px) {
    .topbar h2 { max-width: 20ch; }
    .live { max-width: 24ch; }
  }
`;
