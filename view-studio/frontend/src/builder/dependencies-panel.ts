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
 * The builder's Dependencies tab (docs/packaging.md): the deep dependency list of the open view as saved
 * (`GET /dependencies?deep=true`), grouped by kind, missing objects highlighted, each with where it is used (`via`).
 * A path into the open view selects its widget or data source. It says when it reflects the saved state while the
 * editor has unsaved changes; "Reload" reads it again.
 */
import { html, nothing, type TemplateResult } from 'lit';
import type { DependencyItem, DependencyVia } from '../core/types.js';
import { icon } from '../ui/icons.js';
import { kindLabel } from '../ui/in-use.js';
import { t } from '../ui/i18n.js';
import { groupByKind, groupLabel } from '../packaging/model.js';
import type { OrViewBuilder } from './view-builder.js';

function renderVia(b: OrViewBuilder, v: DependencyVia): TemplateResult {
  const own = v.kind === 'view' && v.name === b.meta?.name;
  const paths = v.paths ?? [];
  return html`<li class="via" data-via=${`${v.kind}:${v.name}`}><span class="muted">${t('dep.via')}</span>
    ${own ? html`<span>${t('dep.thisView')}</span>` : html`<span class="chip kind">${kindLabel(v.kind)}</span> <span class="mono">${v.name}</span>`}
    ${paths.length ? html`<span class="paths">${paths.map((p) => own
      ? html`<button type="button" class="link mono" data-path=${p} title=${t('dep.goTo', { path: p })}
          @click=${() => { if (!b.selectServerPath(p)) b.announce(t('dep.pathGone', { path: p })); }}>${p}</button>`
      : html`<span class="mono muted">${p}</span>`)}</span>` : nothing}</li>`;
}

function renderItem(b: OrViewBuilder, i: DependencyItem): TemplateResult {
  const shown = i.displayName && i.displayName !== i.ref ? b.displayText(i.displayName) : '';
  return html`<li class="dep ${i.missing ? 'missing' : ''}" data-dep=${`${i.kind}:${i.ref}`}>
    <div class="dep-head">
      ${i.missing ? html`<span class="chip missing" data-missing>${icon('alert')}${t('dep.missing')}</span>` : nothing}
      <span class="mono">${i.ref}</span>${shown ? html` <span class="muted">${shown}</span>` : nothing}
      ${i.builtin ? html`<span class="chip builtin">${t('dep.builtin')}</span>` : nothing}
      ${i.status === 'DRAFT' ? html`<span class="chip draft">${t('status.draft')}</span>` : nothing}
      ${i.role && i.role !== i.kind ? html`<span class="hint">${t(`dep.role.${i.role}` as 'dep.role.layout')}</span>` : nothing}
    </div>
    ${i.via.length ? html`<ul class="vias">${i.via.map((v) => renderVia(b, v))}</ul>` : nothing}
  </li>`;
}

export function renderDependencies(b: OrViewBuilder): TemplateResult {
  const d = b.deps;
  const a = d.answer;
  const stale = b.isDirty || (a !== undefined && d.revision !== undefined && b.meta !== undefined && b.meta.revision !== d.revision);
  return html`<div class="panel-pad deps" data-deps>
    <div class="row"><span class="section-head" style="flex:1">${t('dep.title')}</span>
      <button type="button" class="btn small" data-action="reload-deps" ?disabled=${d.status === 'loading' || d.status === 'unavailable'}
        @click=${() => void b.loadDependencies()}>${icon('restart')}${t('dep.reload')}</button></div>
    ${stale ? html`<div class="notice warn" role="note" data-deps-unsaved>${t('dep.unsaved')}</div>` : nothing}
    ${d.status === 'unavailable' ? html`<div class="empty-note">${t('dep.unavailable')}</div>` : nothing}
    ${d.status === 'loading' && !a ? html`<div class="muted" role="status">${t('dep.loading')}</div>` : nothing}
    ${d.status === 'error' ? html`<div class="notice error" role="alert" data-deps-error>${t('dep.failed', { message: d.error })}</div>` : nothing}
    ${a ? html`<div role="status" data-deps-summary>${t('dep.summary', { count: a.items.length, missing: a.missingCount })}</div>
      ${a.items.length === 0 ? html`<div class="empty-note">${t('dep.none')}</div>` : html`<ul class="dep-groups">${groupByKind(a.items).map(([kind, items]) => {
        const missing = items.filter((i) => i.missing).length;
        return html`<li data-group=${kind}><details open><summary>${groupLabel(kind)} <span class="muted">(${items.length})</span>
          ${missing ? html`<span class="chip missing">${t('dep.missingN', { count: missing })}</span>` : nothing}</summary>
          <ul class="deps-list">${items.map((i) => renderItem(b, i))}</ul></details></li>`;
      })}</ul>`}` : nothing}
  </div>`;
}
