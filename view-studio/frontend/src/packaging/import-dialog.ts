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
 * `<vs-import-dialog>` (docs/packaging.md, "Import"): a bundle file (file picker or drop zone, `.zip`; the browser never
 * opens it) is sent raw to `POST /import/plan`; the dialog shows the plan grouped by kind with the action per item
 * (CREATE, UPDATE, SKIP, SAME, MERGE, CONFLICT, FORBIDDEN in words and colour), the mode (skip, overwrite, fail) and
 * "Publish imported views" (each change plans again), the required built-ins (present, missing, older), the asset
 * mapping (bundle id → an asset of this realm; an id that exists here is mapped to itself, unmapped ids are allowed
 * but flagged) and the problems. "Import" (`POST /import` with the same options) is enabled only for a current plan
 * whose `canImport` is true; afterwards a summary links to the imported views and `vs-imported` tells the host to
 * refresh its lists. A refused import (400, 403, 409) shows its message with the lists its body carries; 413 and a
 * file that is not a bundle have messages of their own.
 *
 * Only the newest plan answer is shown (a sequence number drops older ones) and a second Import press while one runs
 * does nothing. The element opens its own modal `<dialog>` and sends `vs-dialog-closed` when it closes.
 */
import { LitElement, html, nothing } from 'lit';
import type { PackagingApi } from '../core/api.js';
import type { ImportBuiltin, ImportMode, ImportOptions, ImportPlan, ImportPlanItem, ImportProblem } from '../core/types.js';
import { editHash } from '../shell/routes.js';
import { dialogKeyAction } from '../ui/a11y.js';
import { icon } from '../ui/icons.js';
import { t } from '../ui/i18n.js';
import { baseStyles } from '../ui/styles.js';
import './asset-picker.js';
import {
  actionCounts, actionInfo, ASSET_ID_PATTERN, cleanMapping, groupByKind, groupLabel, importedViews, importFailureOf, isZipFile,
  type ImportFailure,
} from './model.js';
import { packagingStyles } from './styles.js';

/**
 * A required built-in now and after the import: published here now (`present`, or `older` than in the source),
 * published by this import (`after`: the import creates its libraries), or still missing afterwards (`missing`).
 */
export function builtinState(b: ImportBuiltin): 'present' | 'older' | 'after' | 'missing' {
  if (b.present) {
    return typeof b.version === 'number' && typeof b.presentVersion === 'number' && b.presentVersion < b.version ? 'older' : 'present';
  }
  return b.presentAfterImport ? 'after' : 'missing';
}

/** The largest body the server reads (docs/api.md: 413 beyond 64 MiB). */
export const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;

const MODES: ImportMode[] = ['skip', 'overwrite', 'fail'];

type PlanStatus = 'idle' | 'loading' | 'ready' | 'error';

export class VsImportDialog extends LitElement {
  static override properties = {
    api: { attribute: false },
    realm: { type: String },
    planDelay: { type: Number, attribute: 'plan-delay' },
    file: { state: true },
    fileError: { state: true },
    mode: { state: true },
    publish: { state: true },
    mapping: { state: true },
    assetNames: { state: true },
    planStatus: { state: true },
    plan: { state: true },
    failure: { state: true },
    busy: { state: true },
    result: { state: true },
    over: { state: true },
    live: { state: true },
  };

  declare api: PackagingApi | undefined;
  /** The realm the dialog works on, for its title (for a super user possibly a target realm); empty: not named. */
  declare realm: string;
  /** Milliseconds between a mapping change and the plan request. */
  declare planDelay: number;
  declare file: File | undefined;
  declare fileError: string;
  declare mode: ImportMode;
  declare publish: boolean;
  /** Bundle asset id → target asset id ('' = unmapped). */
  declare mapping: Readonly<Record<string, string>>;
  /** Names of assets of this realm (bundle ids that exist here and chosen targets). */
  declare assetNames: ReadonlyMap<string, string>;
  declare planStatus: PlanStatus;
  declare plan: ImportPlan | undefined;
  declare failure: ImportFailure | undefined;
  declare busy: boolean;
  declare result: ImportPlan | undefined;
  declare over: boolean;
  declare live: string;

  private planSeq = 0;
  private planTimer: ReturnType<typeof setTimeout> | undefined;
  /** Bundle asset ids already looked up in this realm (pre-mapping happens once per id). */
  private looked = new Set<string>();

  static override styles = [baseStyles, packagingStyles];

  constructor() {
    super();
    this.realm = '';
    this.planDelay = 300;
    this.fileError = '';
    this.mode = 'skip';
    this.publish = true;
    this.mapping = {};
    this.assetNames = new Map();
    this.planStatus = 'idle';
    this.busy = false;
    this.over = false;
    this.live = '';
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
  }

  /** The bundle ids of the current plan. */
  private get bundleAssetIds(): string[] {
    return (this.plan?.requires.assets ?? []).map((a) => a.id);
  }

  /** The query of the plan and the import. */
  get options(): ImportOptions {
    return { mode: this.mode, publish: this.publish, assets: cleanMapping(this.mapping, this.bundleAssetIds) };
  }

  /** Takes a chosen or dropped file: a `.zip` within the size limit is planned; anything else is refused here. */
  chooseFile(file: File | undefined): void {
    if (!file) return;
    this.result = undefined;
    this.failure = undefined;
    this.plan = undefined;
    this.mapping = {};
    this.looked = new Set();
    this.planSeq++;
    if (!isZipFile(file)) {
      this.file = undefined;
      this.fileError = t('imp.err.notZip', { file: file.name });
      this.planStatus = 'idle';
      return;
    }
    if (file.size > MAX_BUNDLE_BYTES) {
      this.file = undefined;
      this.fileError = t('imp.err.tooLargeLocal', { file: file.name });
      this.planStatus = 'idle';
      return;
    }
    this.file = file;
    this.fileError = '';
    void this.runPlan();
  }

  private schedulePlan(delay = this.planDelay): void {
    if (this.planTimer !== undefined) clearTimeout(this.planTimer);
    this.planSeq++;
    if (!this.file) return;
    // The shown plan no longer matches the options: Import waits for the new one.
    this.planStatus = 'loading';
    this.planTimer = setTimeout(() => { this.planTimer = undefined; void this.runPlan(); }, delay);
  }

  /** `POST /import/plan` with the current options; an older answer that arrives later is dropped. */
  async runPlan(): Promise<void> {
    const api = this.api;
    const file = this.file;
    const seq = ++this.planSeq;
    if (!api || !file) { this.planStatus = 'idle'; return; }
    this.planStatus = 'loading';
    this.failure = undefined;
    try {
      const plan = await api.importPlan(file, this.options);
      if (seq !== this.planSeq) return;
      this.plan = plan;
      this.planStatus = 'ready';
      this.live = plan.canImport ? t('imp.planReady', { count: plan.items.length }) : t('imp.planBlocked');
      void this.lookUpAssets(plan, seq);
    } catch (e) {
      if (seq !== this.planSeq) return;
      this.planStatus = 'error';
      this.failure = importFailureOf(e, 'plan');
    }
  }

  /**
   * The bundle's asset ids that exist in this realm are mapped to themselves (once per id, unless the user chose
   * otherwise); their names are shown. A change of the mapping plans again.
   */
  private async lookUpAssets(plan: ImportPlan, seq: number): Promise<void> {
    const ids = plan.requires.assets.map((a) => a.id).filter((id) => !this.looked.has(id));
    const targets = Object.values(this.mapping).filter((id) => id && !this.assetNames.has(id));
    const wanted = [...new Set([...ids, ...targets])];
    if (!wanted.length || !this.api) return;
    for (const id of ids) this.looked.add(id);
    let found: Array<{ id: string; name: string }> = [];
    try {
      found = await this.api.assetsByIds(wanted);
    } catch {
      return;
    }
    if (!this.isConnected) return;
    const names = new Map(this.assetNames);
    for (const a of found) names.set(a.id, a.name);
    this.assetNames = names;
    if (seq !== this.planSeq) return;
    const next = { ...this.mapping };
    let changed = false;
    for (const id of ids) {
      if (names.has(id) && !next[id]) { next[id] = id; changed = true; }
    }
    if (changed) {
      this.mapping = next;
      this.schedulePlan(0);
    }
  }

  private setMapping(id: string, value: string): void {
    this.mapping = { ...this.mapping, [id]: value };
    if (value && !this.assetNames.has(value) && this.api) {
      void this.api.assetsByIds([value]).then((found) => {
        if (!found.length) return;
        const names = new Map(this.assetNames);
        for (const a of found) names.set(a.id, a.name);
        this.assetNames = names;
      }).catch(() => undefined);
    }
    this.schedulePlan();
  }

  get canImport(): boolean {
    return !!this.file && !!this.plan && this.plan.canImport && this.planStatus === 'ready' && !this.busy && !this.result;
  }

  /** `POST /import` with the options of the shown plan; a second press while it runs does nothing. */
  async runImport(): Promise<void> {
    const api = this.api;
    const file = this.file;
    if (!api || !file || !this.canImport) return;
    this.busy = true;
    this.failure = undefined;
    try {
      const result = await api.importBundle(file, this.options);
      this.result = result;
      this.live = t('imp.done', { count: result.items.length });
      this.dispatchEvent(new CustomEvent('vs-imported', { detail: result, bubbles: true, composed: true }));
    } catch (e) {
      const failure = importFailureOf(e, 'import');
      this.failure = failure;
      if (failure.items.length && this.plan) this.plan = { ...this.plan, items: failure.items, problems: failure.problems, canImport: false };
      this.live = failure.message;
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
    if (action !== 'cancel') return;
    e.preventDefault();
    e.stopPropagation();
    this.close();
  }

  private onDrop(e: DragEvent): void {
    e.preventDefault();
    this.over = false;
    this.chooseFile(e.dataTransfer?.files?.[0]);
  }

  private renderItem(i: ImportPlanItem): unknown {
    const info = actionInfo(i);
    const extra: string[] = [];
    if (i.kind === 'view' && i.publish !== undefined && (i.action === 'CREATE' || i.action === 'UPDATE')) {
      extra.push(i.publish ? t('imp.willPublish') : t('imp.staysDraft'));
    }
    return html`<li data-item=${`${i.kind}:${i.name}`} data-action-kind=${i.action}>
      <span class="chip tone-${info.tone}" data-tone=${info.tone}>${info.label}</span>
      <span class="mono">${i.name}</span>
      <span class="hint">${info.text}${extra.length ? ` ${extra.join(' ')}` : ''}</span>
      ${i.action === 'FORBIDDEN' ? html`<span class="bad" data-forbidden>${t('imp.needsAdmin')}</span>` : nothing}</li>`;
  }

  private renderProblems(problems: readonly ImportProblem[]): unknown {
    if (!problems.length) return nothing;
    const errors = problems.filter((p) => p.severity === 'error').length;
    return html`<div class="notice ${errors ? 'error' : 'warn'}" data-problems>
      <strong>${t('imp.problems', { count: problems.length, errors })}</strong>
      <ul class="details">${problems.map((p) => html`<li data-severity=${p.severity}>
        <span class="chip ${p.severity === 'error' ? 'tone-bad' : 'tone-warn'}">${p.severity === 'error' ? t('imp.error') : t('imp.warning')}</span>
        ${p.kind || p.ref ? html`<span class="mono">${[p.kind, p.ref].filter(Boolean).join(':')}${p.path ? ` ${p.path}` : ''}</span>` : nothing}
        ${p.message}</li>`)}</ul></div>`;
  }

  private renderBuiltins(plan: ImportPlan): unknown {
    const list = plan.requires.builtins;
    if (!list.length) return nothing;
    return html`<div data-builtins><strong>${t('imp.builtins')}</strong>
      <ul class="details">${list.map((b) => {
        const state = builtinState(b);
        const libs = b.libraries?.length ? html` <span class="hint">${t('imp.builtinLibraries', { libraries: b.libraries.join(', ') })}</span>` : nothing;
        return html`<li data-builtin=${b.name} data-state=${state}><span class="mono">${b.name}</span>
          ${state === 'present' ? html`<span class="ok">${t('imp.builtinPresent', { version: b.presentVersion ?? '' })}</span>`
            : state === 'older' ? html`<span class="flag">${t('imp.builtinOlder', { version: b.presentVersion ?? '', wanted: b.version ?? '' })}</span>`
              : state === 'after' ? html`<span class="ok">${t('imp.builtinAfter', { libraries: (b.librariesAfterImport ?? []).join(', ') || '-' })}</span>`
                : html`<span class="bad">${b.missingAfterImport?.length
                  ? t('imp.builtinMissingLibs', { libraries: b.missingAfterImport.join(', ') }) : t('imp.builtinMissing')}</span>`}${libs}</li>`;
      })}</ul></div>`;
  }

  private renderAssets(plan: ImportPlan): unknown {
    const assets = plan.requires.assets;
    if (!assets.length) return nothing;
    return html`<div data-assets><strong>${t('imp.assets', { count: assets.length })}</strong>
      <p class="hint">${t('imp.assetsHint')}</p>
      <table class="grid"><caption class="sr-only">${t('imp.assetsCaption')}</caption>
        <thead><tr><th scope="col">${t('imp.assetBundle')}</th><th scope="col">${t('imp.assetTarget')}</th><th scope="col">${t('imp.assetState')}</th></tr></thead>
        <tbody>${assets.map((a) => {
          const to = this.mapping[a.id] ?? '';
          const valid = !!to && ASSET_ID_PATTERN.test(to);
          const name = valid ? this.assetNames.get(to) : undefined;
          return html`<tr data-asset=${a.id}>
            <td><span class="mono">${a.id}</span>${a.usedBy?.length ? html`<div class="hint">${t('pk.usedByList', { names: a.usedBy.join(', ') })}</div>` : nothing}</td>
            <td><vs-asset-picker .api=${this.api} .value=${to} label=${t('imp.assetFor', { id: a.id })}
              @vs-asset-change=${(e: CustomEvent<{ value: string }>) => this.setMapping(a.id, e.detail.value)}></vs-asset-picker></td>
            <td>${!valid ? html`<span class="flag" data-unmapped>${icon('alert')}${t('imp.unmapped')}</span>`
              : to === a.id ? html`<span class="ok" data-same>${t('imp.sameAsset', { name: name ?? to })}</span>`
                : name ? html`<span class="ok">${name}</span>` : html`<span class="flag">${t('imp.targetUnknown')}</span>`}</td></tr>`;
        })}</tbody></table></div>`;
  }

  private renderPlan(): unknown {
    const plan = this.plan;
    if (!plan) {
      return this.planStatus === 'loading' ? html`<span class="muted" role="status">${t('pk.planning')}</span>` : nothing;
    }
    const generator = plan.bundle?.generator;
    return html`<div class="plan" data-plan aria-busy=${this.planStatus === 'loading' ? 'true' : 'false'}>
      ${generator || plan.bundle?.createdAt ? html`<p class="hint" data-bundle>${t('imp.bundleInfo', {
        generator: [generator?.name, generator?.version].filter(Boolean).join(' ') || '-',
        created: plan.bundle?.createdAt ? new Date(plan.bundle.createdAt).toLocaleString() : '-' })}</p>` : nothing}
      ${this.planStatus === 'loading' ? html`<p class="muted" role="status">${t('pk.updating')}</p>` : nothing}
      <ul class="tree">${groupByKind(plan.items).map(([kind, items]) => html`<li data-group=${kind}><details open>
        <summary>${groupLabel(kind)} <span class="muted">(${items.length})</span></summary>
        <ul>${items.map((i) => this.renderItem(i))}</ul></details></li>`)}</ul>
      ${this.renderBuiltins(plan)}
      ${this.renderAssets(plan)}
      ${plan.requires.roles.length ? html`<p class="hint" data-roles>${t('pk.roles', { roles: plan.requires.roles.join(', ') })}</p>` : nothing}
      ${this.renderProblems(plan.problems)}
      ${!plan.canImport && this.planStatus === 'ready' && !this.failure ? html`<div class="notice error" role="alert" data-blocked>${t('imp.cannotImport')}</div>` : nothing}
    </div>`;
  }

  private renderResult(result: ImportPlan): unknown {
    const views = importedViews(result);
    return html`<div class="notice" role="status" data-result>
      <strong>${t('imp.resultTitle')}</strong>
      <ul class="details">${actionCounts(result.items).map(([action, n]) => html`<li data-count=${action}>${actionInfo({ action, kind: '' }).label}: ${n}</li>`)}</ul>
      ${views.length ? html`<p>${t('imp.openViews')}</p><ul class="details" data-imported-views>${views.map((v) =>
        html`<li><a href=${editHash(v)} @click=${() => this.close()}>${v}</a></li>`)}</ul>` : nothing}
      ${this.renderProblems(result.problems.filter((p) => p.severity !== 'error'))}
    </div>`;
  }

  override render(): unknown {
    const result = this.result;
    const failure = this.failure;
    return html`<dialog class="wide" aria-labelledby="im-title" @close=${() => this.dispatchEvent(new CustomEvent('vs-dialog-closed', { bubbles: true, composed: true }))}
        @cancel=${(e: Event) => { e.preventDefault(); this.close(); }} @keydown=${(e: KeyboardEvent) => this.onKey(e)}>
      <header id="im-title">${this.realm ? t('imp.titleRealm', { realm: this.realm }) : t('imp.title')}</header>
      <div class="body">
        ${result ? this.renderResult(result) : html`
          <div class="drop ${this.over ? 'over' : ''}" data-drop
            @dragover=${(e: DragEvent) => { e.preventDefault(); this.over = true; }} @dragleave=${() => { this.over = false; }} @drop=${(e: DragEvent) => this.onDrop(e)}>
            <label for="im-file">${t('imp.file')}</label>
            <input id="im-file" type="file" accept=".zip,application/zip" autofocus aria-describedby="im-drop-hint"
              @change=${(e: Event) => this.chooseFile((e.target as HTMLInputElement).files?.[0])}>
            <span id="im-drop-hint" class="hint">${this.file ? t('imp.fileChosen', { file: this.file.name }) : t('imp.dropHint')}</span>
          </div>
          ${this.fileError ? html`<div class="notice error" role="alert" data-file-error>${this.fileError}</div>` : nothing}
          <div class="row options">
            <label class="check">${t('imp.mode')}
              <select data-option="mode" .value=${this.mode} @change=${(e: Event) => { this.mode = (e.target as HTMLSelectElement).value as ImportMode; this.schedulePlan(0); }}>
                ${MODES.map((m) => html`<option value=${m} ?selected=${m === this.mode}>${t(`imp.mode.${m}` as 'imp.mode.skip')}</option>`)}</select></label>
            <label class="check"><input type="checkbox" data-option="publish" .checked=${this.publish}
              @change=${(e: Event) => { this.publish = (e.target as HTMLInputElement).checked; this.schedulePlan(0); }}>${t('imp.publish')}</label>
          </div>
          <p class="hint">${t(`imp.modeHint.${this.mode}` as 'imp.modeHint.skip')}</p>
          ${failure ? html`<div class="notice error" role="alert" data-import-error data-status=${failure.status}>${failure.message}</div>` : nothing}
          ${this.renderPlan()}`}
        <div class="sr-only" role="status" aria-live="polite">${this.live}</div>
      </div>
      <footer><button class="btn" data-action="close" @click=${() => this.close()}>${result ? t('pk.close') : t('common.cancel')}</button>
        ${result ? nothing : html`<button class="btn primary" data-action="import" ?disabled=${!this.canImport} @click=${() => void this.runImport()}>
          ${icon('upload')}${this.busy ? t('imp.importing') : t('imp.import')}</button>`}</footer>
    </dialog>`;
  }
}

if (!customElements.get('vs-import-dialog')) customElements.define('vs-import-dialog', VsImportDialog);
