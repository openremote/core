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
 * `<vs-export-dialog>` (docs/packaging.md, "Export"): choose roots (views and menus, with search and check boxes; a row
 * action pre-selects one), "Include dependencies", localization `used` / `all` and the bundle name; the dialog keeps
 * a live plan (`POST /export/plan`) as a tree grouped by kind with sizes, built-ins marked "not packed", problems,
 * required roles and the asset references (their names read through the platform asset API where the user may read
 * them, else the ids). "Download" saves `POST /export` as a file; the ZIP is a `Blob` and never opened here.
 *
 * The element opens its own modal `<dialog>` when connected and sends `vs-dialog-closed` when it closes. Needs W; the
 * host only shows it to writers. Only the newest plan answer is shown (a sequence number drops older ones).
 */
import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { live } from 'lit/directives/live.js';
import { describeError, type PackagingApi } from '../core/api.js';
import type { ExportPlan, ExportPlanItem, ExportRequest, ExportRoot, MenuSummary, ViewSummary } from '../core/types.js';
import { dialogKeyAction } from '../ui/a11y.js';
import { icon } from '../ui/icons.js';
import { t } from '../ui/i18n.js';
import { baseStyles } from '../ui/styles.js';
import {
  BUNDLE_NAME_PATTERN, defaultBundleName, formatSize, groupByKind, groupLabel, rootKey, rootOfKey,
} from './model.js';
import { packagingStyles } from './styles.js';

/** Saves a blob as a file through a temporary link (the object URL is revoked afterwards). */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

type Status = 'idle' | 'loading' | 'ready' | 'error';

interface Candidate { key: string; kind: 'view' | 'menu'; name: string; label: string; hint: string }

export class VsExportDialog extends LitElement {
  static override properties = {
    api: { attribute: false },
    realm: { type: String },
    roots: { attribute: false },
    label: { attribute: false },
    save: { attribute: false },
    planDelay: { type: Number, attribute: 'plan-delay' },
    candidates: { state: true },
    listStatus: { state: true },
    listError: { state: true },
    selected: { state: true },
    query: { state: true },
    includeDependencies: { state: true },
    localization: { state: true },
    name: { state: true },
    planStatus: { state: true },
    plan: { state: true },
    planError: { state: true },
    assetNames: { state: true },
    busy: { state: true },
    error: { state: true },
    live: { state: true },
  };

  declare api: PackagingApi | undefined;
  /** The realm the dialog works on, for its title (for a super user possibly a target realm); empty: not named. */
  declare realm: string;
  /** The roots chosen when the dialog opens (a row action). */
  declare roots: ExportRoot[];
  /** Resolves `[[key]]` display names; default as written. */
  declare label: ((text: string) => string) | undefined;
  /** Saves the downloaded bundle (tests replace it). */
  declare save: (blob: Blob, fileName: string) => void;
  /** Milliseconds between the last change and the plan request. */
  declare planDelay: number;
  declare candidates: Candidate[];
  declare listStatus: Status;
  declare listError: string;
  declare selected: ReadonlySet<string>;
  declare query: string;
  declare includeDependencies: boolean;
  declare localization: 'used' | 'all';
  declare name: string;
  declare planStatus: Status;
  declare plan: ExportPlan | undefined;
  declare planError: string;
  declare assetNames: ReadonlyMap<string, string>;
  declare busy: boolean;
  declare error: string;
  declare live: string;

  private planSeq = 0;
  private planTimer: ReturnType<typeof setTimeout> | undefined;
  private nameEdited = false;

  static override styles = [baseStyles, packagingStyles, css`
    .roots { max-height: 220px; overflow: auto; border: 1px solid var(--vs-border); border-radius: 4px; padding: 4px 8px; }
    .roots fieldset { border: 0; margin: 0; padding: 0; }
    .roots legend { font-weight: 500; font-size: 12px; color: var(--vs-muted); padding: 4px 0; }
    .roots label { display: flex; gap: 6px; align-items: baseline; padding: 2px 0; font-size: 13px; }
  `];

  constructor() {
    super();
    this.realm = '';
    this.roots = [];
    this.save = saveBlob;
    this.planDelay = 250;
    this.candidates = [];
    this.listStatus = 'idle';
    this.listError = '';
    this.selected = new Set();
    this.query = '';
    this.includeDependencies = true;
    this.localization = 'used';
    this.name = '';
    this.planStatus = 'idle';
    this.planError = '';
    this.assetNames = new Map();
    this.busy = false;
    this.error = '';
    this.live = '';
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (this.selected.size === 0 && this.roots.length) this.selected = new Set(this.roots.map(rootKey));
    if (!this.name) this.name = defaultBundleName(this.roots);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.planTimer !== undefined) clearTimeout(this.planTimer);
    this.planSeq++;
  }

  protected override firstUpdated(): void {
    const dlg = this.renderRoot.querySelector('dialog');
    if (dlg && !dlg.open) {
      dlg.showModal();
      (dlg.querySelector('[autofocus]') as HTMLElement | null)?.focus();
    }
    void this.loadCandidates();
    if (this.selected.size) void this.runPlan();
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('roots') && changed.get('roots') !== undefined) {
      this.selected = new Set(this.roots.map(rootKey));
      if (!this.nameEdited) this.name = defaultBundleName(this.roots);
    }
  }

  private text(s: string): string {
    return this.label ? this.label(s) : s;
  }

  /** The views and menus of the realm (the chooser). */
  async loadCandidates(): Promise<void> {
    const api = this.api;
    if (!api) { this.listStatus = 'error'; this.listError = t('pk.unavailable'); return; }
    this.listStatus = 'loading';
    try {
      const [views, menus] = await Promise.all([api.listViews(), api.listMenus().catch(() => [] as MenuSummary[])]);
      this.candidates = [
        ...[...views].sort((a, b) => a.name.localeCompare(b.name)).map((v: ViewSummary): Candidate => ({
          key: `view:${v.name}`, kind: 'view', name: v.name, label: this.text(v.displayName || v.name),
          hint: t(`views.type.${v.viewType}` as 'views.type.PAGE') + (v.status === 'DRAFT' ? ` · ${t('status.draft')}` : ''),
        })),
        ...[...menus].sort((a, b) => a.name.localeCompare(b.name)).map((m): Candidate => ({
          key: `menu:${m.name}`, kind: 'menu', name: m.name, label: this.text(m.label || m.name), hint: t('pk.menuHint'),
        })),
      ];
      this.listStatus = 'ready';
    } catch (e) {
      this.listStatus = 'error';
      this.listError = describeError(e);
    }
  }

  /** The body of the plan and the download. */
  get request(): ExportRequest {
    const roots = [...this.selected].map(rootOfKey).filter((r): r is ExportRoot => !!r);
    const body: ExportRequest = { roots, includeDependencies: this.includeDependencies, localization: this.localization };
    if (BUNDLE_NAME_PATTERN.test(this.name)) body.name = this.name;
    return body;
  }

  get nameProblem(): string {
    return BUNDLE_NAME_PATTERN.test(this.name) ? '' : t('pk.namePattern');
  }

  private schedulePlan(): void {
    if (this.planTimer !== undefined) clearTimeout(this.planTimer);
    // The shown plan no longer matches the choice: "Download" waits for the new one.
    this.planSeq++;
    this.planStatus = this.selected.size ? 'loading' : 'idle';
    if (!this.selected.size) { this.plan = undefined; return; }
    this.planTimer = setTimeout(() => { this.planTimer = undefined; void this.runPlan(); }, this.planDelay);
  }

  /** Requests the plan of the current choice; an older answer that arrives later is dropped. */
  async runPlan(): Promise<void> {
    const api = this.api;
    const seq = ++this.planSeq;
    if (!api) { this.planStatus = 'error'; this.planError = t('pk.unavailable'); return; }
    if (!this.selected.size) { this.planStatus = 'idle'; this.plan = undefined; return; }
    this.planStatus = 'loading';
    this.planError = '';
    try {
      const plan = await api.exportPlan(this.request);
      if (seq !== this.planSeq) return;
      this.plan = plan;
      this.planStatus = 'ready';
      this.live = t('pk.planReady', { count: plan.items.filter((i) => !i.builtin).length, size: formatSize(plan.totalBytes) });
      void this.resolveAssets(plan);
    } catch (e) {
      if (seq !== this.planSeq) return;
      this.planStatus = 'error';
      this.planError = describeError(e);
    }
  }

  /** The names of the referenced assets the user may read (the others stay ids). */
  private async resolveAssets(plan: ExportPlan): Promise<void> {
    const ids = plan.requires.assets.map((a) => a.id).filter((id) => !this.assetNames.has(id));
    if (!ids.length || !this.api) return;
    try {
      const found = await this.api.assetsByIds(ids);
      if (!this.isConnected) return;
      const names = new Map(this.assetNames);
      for (const a of found) names.set(a.id, a.name);
      this.assetNames = names;
    } catch {
      // Not readable: the ids are shown.
    }
  }

  private toggle(key: string, on: boolean): void {
    const next = new Set(this.selected);
    if (on) next.add(key); else next.delete(key);
    this.selected = next;
    if (!this.nameEdited) this.name = defaultBundleName([...next].map(rootOfKey).filter((r): r is ExportRoot => !!r));
    this.schedulePlan();
  }

  get canDownload(): boolean {
    return !!this.api && this.selected.size > 0 && this.planStatus === 'ready' && !this.busy && !this.nameProblem;
  }

  /** `POST /export` and save the answer. */
  async download(): Promise<void> {
    const api = this.api;
    if (!api || !this.canDownload) return;
    this.busy = true;
    this.error = '';
    try {
      const { blob, fileName } = await api.exportBundle(this.request);
      this.save(blob, fileName);
      this.live = t('pk.downloaded', { file: fileName });
    } catch (e) {
      this.error = t('pk.downloadFailed', { message: describeError(e) });
    } finally {
      this.busy = false;
    }
  }

  close(): void {
    const dlg = this.renderRoot.querySelector('dialog');
    if (dlg?.open) dlg.close();
    else this.dispatchEvent(new CustomEvent('vs-dialog-closed', { bubbles: true, composed: true }));
  }

  private onKey(e: KeyboardEvent): void {
    const action = dialogKeyAction(e);
    if (!action) return;
    // Enter in a check box or the search box does not download; only the button does.
    if (action === 'submit') return;
    e.preventDefault();
    e.stopPropagation();
    this.close();
  }

  private renderChooser(): unknown {
    if (this.listStatus === 'error') return html`<div class="notice error" role="alert">${this.listError}</div>`;
    if (this.listStatus !== 'ready') return html`<span class="muted" role="status">${t('common.loading')}</span>`;
    const q = this.query.trim().toLowerCase();
    const shown = this.candidates.filter((c) => !q || c.name.includes(q) || c.label.toLowerCase().includes(q) || this.selected.has(c.key));
    const group = (kind: 'view' | 'menu', legend: string): unknown => {
      const items = shown.filter((c) => c.kind === kind);
      return items.length ? html`<fieldset data-roots=${kind}><legend>${legend}</legend>${items.map((c) => html`<label data-root=${c.key}>
        <input type="checkbox" .checked=${live(this.selected.has(c.key))} @change=${(e: Event) => this.toggle(c.key, (e.target as HTMLInputElement).checked)}>
        <span>${c.label}</span> <span class="mono muted">${c.name}</span> <span class="hint">${c.hint}</span></label>`)}</fieldset>` : nothing;
    };
    return html`<div class="roots" role="group" aria-labelledby="ex-roots-label">
      ${shown.length === 0 ? html`<span class="muted">${t('pk.noRoots')}</span>` : nothing}
      ${group('view', t('pk.group.view'))}${group('menu', t('pk.group.menu'))}</div>`;
  }

  private renderItem(i: ExportPlanItem): unknown {
    return html`<li data-item=${`${i.kind}:${i.name}`}><span class="mono">${i.name}</span>
      ${i.builtin ? html`<span class="chip builtin">${t('status.builtin')}</span> <span class="hint">${t('pk.notPacked')}</span>`
        : html`<span class="size">${formatSize(i.sizeBytes)}</span>`}</li>`;
  }

  private renderPlan(): unknown {
    if (!this.selected.size) return html`<p class="muted" data-plan-empty>${t('pk.chooseRoots')}</p>`;
    if (this.planStatus === 'error') {
      return html`<div class="notice error" role="alert" data-plan-error>${t('pk.planFailed', { message: this.planError })}
        <div><button class="btn small" @click=${() => void this.runPlan()}>${t('common.retry')}</button></div></div>`;
    }
    const plan = this.plan;
    if (!plan) return html`<span class="muted" role="status">${t('pk.planning')}</span>`;
    const packed = plan.items.filter((i) => !i.builtin).length;
    return html`<div class="plan" data-plan aria-busy=${this.planStatus === 'loading' ? 'true' : 'false'}>
      <p><strong>${t('pk.planSummary', { count: packed, size: formatSize(plan.totalBytes) })}</strong>
        ${this.planStatus === 'loading' ? html` <span class="muted">${t('pk.updating')}</span>` : nothing}</p>
      <ul class="tree">${groupByKind(plan.items).map(([kind, items]) => {
        const bytes = items.reduce((s, i) => s + (i.sizeBytes || 0), 0);
        return html`<li data-group=${kind}><details open><summary>${groupLabel(kind)} <span class="muted">(${items.length}, ${formatSize(bytes)})</span></summary>
          <ul>${items.map((i) => this.renderItem(i))}</ul></details></li>`;
      })}</ul>
      ${plan.problems.length ? html`<div class="notice warn" data-problems><strong>${t('pk.problems', { count: plan.problems.length })}</strong>
        <ul class="details">${plan.problems.map((p) => html`<li><span class="mono">${p.kind}:${p.ref}</span> ${p.message}</li>`)}</ul></div>` : nothing}
      ${plan.requires.builtins.length ? html`<div data-builtins><strong>${t('pk.builtins', { count: plan.requires.builtins.length })}</strong>
        <ul class="details">${plan.requires.builtins.map((b) => html`<li data-builtin=${b.name}><span class="mono">${b.name}</span>
          ${typeof b.version === 'number' ? html`<span class="hint">${t('pk.builtinVersion', { version: b.version })}</span>` : nothing}
          ${b.libraries?.length ? html`<span class="hint">${t(this.includeDependencies ? 'pk.builtinLibsPacked' : 'pk.builtinLibsNotPacked', { libraries: b.libraries.join(', ') })}</span>` : nothing}</li>`)}</ul>
        <p class="hint">${t('pk.builtinsHint')}</p></div>` : nothing}
      ${plan.requires.assets.length ? html`<div data-assets><strong>${t('pk.assets', { count: plan.requires.assets.length })}</strong>
        <ul class="details">${plan.requires.assets.map((a) => {
          const name = this.assetNames.get(a.id);
          return html`<li data-asset=${a.id}>${name ? html`${name} <span class="mono muted">${a.id}</span>` : html`<span class="mono">${a.id}</span> <span class="hint">${t('pk.assetUnknown')}</span>`}
            ${a.usedBy?.length ? html`<span class="hint">${t('pk.usedByList', { names: a.usedBy.join(', ') })}</span>` : nothing}</li>`;
        })}</ul>
        <p class="hint">${t('pk.assetsHint')}</p></div>` : nothing}
      ${plan.requires.roles.length ? html`<p class="hint" data-roles>${t('pk.roles', { roles: plan.requires.roles.join(', ') })}</p>` : nothing}
    </div>`;
  }

  override render(): unknown {
    const nameProblem = this.nameProblem;
    return html`<dialog class="wide" aria-labelledby="ex-title" @close=${() => this.dispatchEvent(new CustomEvent('vs-dialog-closed', { bubbles: true, composed: true }))}
        @cancel=${(e: Event) => { e.preventDefault(); this.close(); }} @keydown=${(e: KeyboardEvent) => this.onKey(e)}>
      <header id="ex-title">${this.realm ? t('pk.exportTitleRealm', { realm: this.realm }) : t('pk.exportTitle')}</header>
      <div class="body">
        <div class="field"><span class="label" id="ex-roots-label">${t('pk.roots', { count: this.selected.size })}</span>
          <input type="search" autofocus aria-label=${t('pk.searchRoots')} placeholder=${t('pk.searchRoots')} .value=${live(this.query)}
            @input=${(e: Event) => { this.query = (e.target as HTMLInputElement).value; }}>
          ${this.renderChooser()}</div>
        <div class="row options">
          <label class="check"><input type="checkbox" data-option="deps" .checked=${live(this.includeDependencies)}
            @change=${(e: Event) => { this.includeDependencies = (e.target as HTMLInputElement).checked; this.schedulePlan(); }}>${t('pk.includeDeps')}</label>
          <fieldset class="inline"><legend>${t('pk.localization')}</legend>
            <label class="check"><input type="radio" name="ex-loc" value="used" .checked=${live(this.localization === 'used')}
              @change=${() => { this.localization = 'used'; this.schedulePlan(); }}>${t('pk.locUsed')}</label>
            <label class="check"><input type="radio" name="ex-loc" value="all" .checked=${live(this.localization === 'all')}
              @change=${() => { this.localization = 'all'; this.schedulePlan(); }}>${t('pk.locAll')}</label></fieldset>
        </div>
        <div class="field"><label for="ex-name">${t('pk.bundleName')}</label>
          <input id="ex-name" type="text" class="mono" autocomplete="off" spellcheck="false" .value=${live(this.name)}
            aria-invalid=${nameProblem ? 'true' : 'false'} aria-describedby="ex-name-hint"
            @input=${(e: Event) => { this.name = (e.target as HTMLInputElement).value; this.nameEdited = true; }}>
          <span id="ex-name-hint" class=${nameProblem ? 'error-text' : 'hint'}>${nameProblem || t('pk.fileWillBe', { file: `${this.name}.vsbundle.zip` })}</span></div>
        <section aria-label=${t('pk.planLabel')}>${this.renderPlan()}</section>
        ${this.error ? html`<div class="notice error" role="alert" data-export-error>${this.error}</div>` : nothing}
        <div class="sr-only" role="status" aria-live="polite">${this.live}</div>
      </div>
      <footer><button class="btn" data-action="close" @click=${() => this.close()}>${t('pk.close')}</button>
        <button class="btn primary" data-action="download" ?disabled=${!this.canDownload} @click=${() => void this.download()}>
          ${icon('download')}${this.busy ? t('pk.downloading') : t('pk.download')}</button></footer>
    </dialog>`;
  }
}

if (!customElements.get('vs-export-dialog')) customElements.define('vs-export-dialog', VsExportDialog);
