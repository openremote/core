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
 * The diagnostics of one view instance (`debug`, docs/architecture.md, "Runtime model"), as a definition list. Shown by `<or-view-runtime>`
 * in its own panel when it runs alone, and by `<or-view-host>` in one section per instance (layout, page) of its
 * single panel (docs/navigation.md, "`view-slot`").
 */
import { css, html, nothing } from 'lit';
import type { PresentationDiagnostics } from './presentation.js';
import type { ViewDiagnostics } from './view-instance.js';

/** What the panel of one instance shows. */
export interface ViewDebugSnapshot {
  diag: ViewDiagnostics | undefined;
  /** The validator's counts for the running document (errors -1: the validator failed); undefined: not run yet. */
  validation: { errors: number; warnings: number; rules: string[] } | undefined;
  loadState: 'idle' | 'loading' | 'ready' | 'error';
}

/** Styles of the list (inside a `.debug-list` element). */
export const debugListStyles = css`
  .debug-list { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; margin: 0; padding: 4px 8px 8px; }
  .debug-list dt { color: var(--vs-muted, #666); }
  .debug-list dd { margin: 0; word-break: break-word; }
  .debug-list ul { margin: 0; padding-left: 16px; }
`;

/** Locale (requested and resolved), theme (name and source) and the state definitions loaded (docs/presentation.md). */
export function renderPresentation(p: PresentationDiagnostics | undefined): unknown {
  if (!p) return nothing;
  const l = p.locale;
  return html`<dt>locale</dt><dd data-diag="locale">${l.requested} (resolved ${l.resolved}, ${l.keys} keys${l.status === 'failed' ? ', not loaded' : ''})</dd>
    <dt>theme</dt><dd data-diag="theme">${p.theme.name ?? '-'} (${p.theme.source}${p.theme.tokens ? `, ${p.theme.tokens} tokens` : ''})</dd>
    <dt>states</dt><dd data-diag="states">${p.states.count}${p.states.status === 'failed' ? ' (not loaded)' : ''}${p.states.names.length ? `: ${p.states.names.join(', ')}` : ''}</dd>`;
}

export function renderViewDiagnostics(s: ViewDebugSnapshot): unknown {
  const d = s.diag;
  const v = s.validation;
  const list = (items: string[]): unknown => (items.length === 0 ? '0'
    : html`<ul>${items.map((i) => html`<li>${i}</li>`)}</ul>`);
  if (!d) return html`<dl class="debug-list"><dt>state</dt><dd>${s.loadState}</dd></dl>`;
  return html`<dl class="debug-list">
    <dt>view</dt><dd>${d.view} (${d.mode}${d.liveData ? '' : ', no live data'})</dd>
    <dt>validator</dt><dd data-validator>${v === undefined ? '-' : v.errors < 0 ? `not run: ${v.rules.join('')}`
      : `${v.errors} error(s), ${v.warnings} warning(s)${v.rules.length ? ` (rules ${v.rules.join(', ')})` : ''}`}</dd>
    ${renderPresentation(d.presentation)}
    <dt>widgets</dt><dd>${d.widgets}${d.failedWidgets.length ? html`, failed: ${list(d.failedWidgets.map((f) => `${f.id} (${f.type}): ${f.message}`))}` : nothing}</dd>
    <dt>bindings</dt><dd>${d.bindings}</dd>
    <dt>event links</dt><dd>${d.events}</dd>
    <dt>load (ms)</dt><dd>${d.timings ? `view ${d.timings.view}, widgets ${d.timings.widgets} (libraries ${d.timings.libraries}), mount ${d.timings.mount}, first data ${d.timings.firstData ?? '-'}, total ${d.timings.total ?? '-'}` : '-'}${d.timings && Object.keys(d.timings.types).length ? list(Object.entries(d.timings.types).map(([type, x]) => `${type}: details ${x.details}, libraries ${x.libraries}, module ${x.module}`)) : nothing}</dd>
    <dt>sources</dt><dd>${d.sources}${d.sourceStatus.length ? list(d.sourceStatus.map((x) => `${x.key} ${x.type}: ${x.loading ? 'loading' : 'idle'}, calls ${x.executions}${x.lastError ? `, error: ${x.lastError}` : ''}${x.droppedEvents ? `, dropped ${x.droppedEvents}` : ''}${x.liveEvents !== undefined ? `, events ${x.liveEvents}, publishes ${x.publishes ?? 0}` : ''}${x.warning ? `, not live: ${x.warning}` : ''}`)) : nothing}</dd>
    <dt>live subscriptions</dt><dd>${d.liveSubscriptions}${d.socket ? ` (socket ${d.socket.state}, ${d.socket.assets} assets, ${d.socket.subscriptions ?? 0} subscriptions${d.socket.pending ? `, ${d.socket.pending} pending` : ''}${d.socket.refused ? `, ${d.socket.refused} refused` : ''}, ${d.socket.events ?? 0} events)` : ''}</dd>
    <dt>flushes</dt><dd>${d.flushes}</dd>
    <dt>requests</dt><dd>${d.requestsInFlight}</dd>
    <dt>timers / listeners</dt><dd>${d.timers} / ${d.listeners}</dd>
    <dt>widget ctx</dt><dd data-diag="ctx">timers ${d.ctx.timers}, resize observers ${d.ctx.resizeObservers}, listeners ${d.ctx.listeners}</dd>
    <dt>conversion failures</dt><dd>${list(d.conversionFailures.map((c) => `${c.bindingId}: ${c.reason}`))}</dd>
    <dt>binding problems</dt><dd>${list(d.bindingProblems.map((c) => `${c.bindingId}: ${c.reason}`))}</dd>
    <dt>cycles</dt><dd>${list(d.cycles.map((c) => c.join(', ')))}</dd>
    <dt>missing parameters</dt><dd>${list(d.missingParameters)}</dd>
    ${d.unknownParameters.length ? html`<dt>unknown parameters</dt><dd>${list(d.unknownParameters)}</dd>` : nothing}
    ${d.skipped.length ? html`<dt>skipped</dt><dd>${list(d.skipped)}</dd>` : nothing}
  </dl>`;
}
