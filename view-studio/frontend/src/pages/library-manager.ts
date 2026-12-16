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
 * `<vs-library-manager>`: the "Libraries" view of `<or-widgets-page>`. Lists the realm's libraries, uploads new
 * ones (with client side checks that mirror the server's rules), deletes unused ones, copies import lines and
 * tests an ES module library by importing it inside a sandbox frame.
 */
import { LitElement, css, html, nothing } from 'lit';
import { ApiError, describeError, inUseOf, type ApiClient, type ErrorDetail, type InUse } from '../core/api.js';
import { checkContent, checkUpload, formatBytes, guessFromFileName, importLine } from '../core/library-names.js';
import type { Session } from '../core/session.js';
import type { ImportMap, Library, LibraryFormat } from '../core/types.js';
import { PreviewController } from '../sandbox/preview-controller.js';
import { appFileUrl } from '../app-base.js';
import { dialogKeyAction, LiveAnnouncer } from '../ui/a11y.js';
import { icon } from '../ui/icons.js';
import { renderInUse, renderInUseFooter } from '../ui/in-use.js';
import { t } from '../ui/i18n.js';
import { usageApiOf } from '../packaging/where-used.js';
import { baseStyles } from '../ui/styles.js';
import type { LibraryContext } from './library-context.js';

const FORMATS: readonly LibraryFormat[] = ['ESM', 'UMD', 'CSS'];
const TEST_TIMEOUT_MS = 20_000;

interface UploadState {
  file: File | undefined;
  packageName: string;
  version: string;
  fileName: string;
  format: LibraryFormat;
  contentProblems: ErrorDetail[];
  progress: number | undefined;
  error: string;
  details: ErrorDetail[];
  dragging: boolean;
}

type Dialog =
  | ({ kind: 'upload' } & UploadState)
  | { kind: 'delete'; library: Library; error: string; details: ErrorDetail[]; inUse?: InUse; confirming?: boolean };

interface TestResult { state: 'running' | 'ok' | 'error'; text: string }

export class VsLibraryManager extends LitElement {
  static override properties = {
    session: { attribute: false },
    api: { attribute: false },
    libraries: { attribute: false },
    items: { state: true },
    listState: { state: true },
    importMap: { state: true },
    tests: { state: true },
    dialog: { state: true },
    live: { state: true },
    busy: { state: true },
  };

  declare session: Session | undefined;
  declare api: ApiClient | undefined;
  declare libraries: LibraryContext | undefined;
  declare items: Library[];
  declare listState: { loading: boolean; error: string };
  declare importMap: ImportMap | undefined;
  declare tests: Record<string, TestResult>;
  declare dialog: Dialog | undefined;
  declare live: string;
  declare busy: boolean;

  private upload: AbortController | undefined;
  private tester: PreviewController | undefined;
  private readonly announcer = new LiveAnnouncer((text) => { this.live = text; });

  static override styles = [baseStyles, css`
    :host { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--vs-bg); }
    .toolbar { display: flex; gap: 8px; align-items: center; padding: 6px 12px; background: var(--vs-surface); border-bottom: 1px solid var(--vs-border); min-height: 46px; }
    .toolbar h2 { font-size: 16px; font-weight: 500; margin: 0; }
    .toolbar .spacer { flex: 1; }
    .content { flex: 1 1 auto; overflow: auto; padding: 12px; display: grid; gap: 12px; align-content: start; grid-template-columns: minmax(0, 1fr); }
    section.card { background: var(--vs-surface); border: 1px solid var(--vs-border); border-radius: 4px; }
    section.card > h3 { margin: 0; padding: 10px 12px; font-size: 14px; font-weight: 500; border-bottom: 1px solid var(--vs-border); display: flex; gap: 8px; align-items: center; }
    .table-wrap { overflow: auto; }
    td.actions { white-space: nowrap; text-align: right; }
    .sha { font-family: var(--vs-mono); font-size: 12px; }
    pre.map { margin: 0; padding: 10px 12px; font-family: var(--vs-mono); font-size: 12px; overflow: auto; max-height: 260px; background: var(--vs-bg); border-bottom: 1px solid var(--vs-border); }
    ul.tests { list-style: none; margin: 0; padding: 0; }
    ul.tests li { display: grid; grid-template-columns: minmax(140px, max-content) auto 1fr; gap: 10px; align-items: start; padding: 8px 12px; border-bottom: 1px solid color-mix(in srgb, var(--vs-border) 45%, transparent); }
    .result { font-size: 12px; white-space: pre-wrap; word-break: break-word; }
    .result.ok { color: color-mix(in srgb, var(--vs-primary) 80%, #000); }
    .result.error { color: var(--vs-error); }
    .empty { padding: 14px 12px; color: var(--vs-muted); font-size: 13px; }
    .drop { border: 2px dashed var(--vs-border); border-radius: 6px; padding: 16px; text-align: center; display: grid; gap: 8px; justify-items: center; }
    .drop.dragging { border-color: var(--vs-primary); background: var(--vs-hover); }
    .row2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .formats { display: flex; gap: 14px; }
    .formats label { font-weight: 400; font-size: 13px; display: inline-flex; gap: 4px; align-items: center; }
    progress { width: 100%; }
    .tester { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
    .live { font-size: 12px; }
  `];

  constructor() {
    super();
    this.items = [];
    this.listState = { loading: false, error: '' };
    this.importMap = undefined;
    this.tests = {};
    this.dialog = undefined;
    this.live = '';
    this.busy = false;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.upload?.abort();
    this.announcer.dispose();
    this.tester?.dispose();
    this.tester = undefined;
  }

  protected override firstUpdated(): void {
    void this.reload();
  }

  protected override updated(): void {
    const dlg = this.renderRoot.querySelector('dialog');
    if (dlg && this.dialog && !dlg.open) dlg.showModal();
    if (dlg && !this.dialog && dlg.open) dlg.close();
  }

  private get canWrite(): boolean {
    return this.session?.can.writeWidgets === true;
  }

  private announce(text: string): void {
    this.announcer.announce(text);
  }

  async reload(): Promise<void> {
    if (!this.api || !this.libraries) return;
    this.listState = { loading: true, error: '' };
    try {
      const [items, map] = await Promise.all([this.api.listLibraries(), this.libraries.importMap(true)]);
      this.items = items;
      this.importMap = map;
      this.listState = { loading: false, error: '' };
    } catch (e) {
      this.listState = { loading: false, error: describeError(e) };
    }
  }

  private changed(): void {
    this.libraries?.invalidate();
    this.dispatchEvent(new CustomEvent('vs-libraries-changed', { bubbles: true, composed: true }));
    void this.reload();
  }

  // -------------------------------------------------------------------------------------------------------------
  // Copy and test

  private async copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.announce(t('lib.copied', { text }));
    } catch {
      this.announce(t('lib.copyFailed', { text }));
    }
  }

  private async testImport(name: string): Promise<void> {
    if (!this.libraries) return;
    this.tests = { ...this.tests, [name]: { state: 'running', text: t('lib.testing') } };
    const code = `import * as ns from ${JSON.stringify(name)};\nexport default class ImportTest {\n  mount(root, ctx) { ctx.emit('Exports', Object.keys(ns).sort()); }\n}\n`;
    const finish = (result: TestResult): void => {
      this.tests = { ...this.tests, [name]: result };
      this.tester?.dispose();
      this.tester = undefined;
      this.announce(result.text);
    };
    let sources;
    try {
      sources = await this.libraries.sourcesFor(code);
    } catch (e) {
      finish({ state: 'error', text: describeError(e) });
      return;
    }
    this.tester?.dispose();
    const host = this.renderRoot.querySelector('.tester') as HTMLElement;
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; finish({ state: 'error', text: t('lib.testTimeout') }); } }, TEST_TIMEOUT_MS);
    const end = (result: TestResult): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      finish(result);
    };
    this.tester = new PreviewController({
      sandboxUrl: appFileUrl('sandbox.html'),
      container: host,
      callbacks: {
        onEvent: (event, payload) => {
          if (event !== 'Exports') return;
          const names = Array.isArray(payload) ? payload.map(String) : [];
          end({ state: 'ok', text: names.length ? t('lib.exports', { count: names.length, names: names.join(', ') }) : t('lib.noExports') });
        },
        onError: (err) => end({ state: 'error', text: `${err.phase}: ${err.message}` }),
        onStatus: (status, message) => { if ((status === 'failed' || status === 'stopped') && message) end({ state: 'error', text: message }); },
      },
    });
    this.tester.load({
      code, css: '', props: {}, libraries: sources, theme: {}, locale: this.session?.locale ?? 'en', tokens: {},
      manifest: { name: 'import-test', displayName: 'Import test', category: 'Test', properties: {}, events: ['Exports'], services: [] },
    });
  }

  // -------------------------------------------------------------------------------------------------------------
  // Upload

  private openUpload(): void {
    this.dialog = { kind: 'upload', file: undefined, packageName: '', version: '', fileName: '', format: 'ESM', contentProblems: [], progress: undefined, error: '', details: [], dragging: false };
  }

  private async chooseFile(file: File | undefined): Promise<void> {
    const d = this.dialog;
    if (!d || d.kind !== 'upload' || !file) return;
    const guess = guessFromFileName(file.name);
    const next = { ...d, file, fileName: file.name, packageName: guess.packageName, version: guess.version, format: guess.format, contentProblems: [] as ErrorDetail[], error: '', details: [] as ErrorDetail[], dragging: false };
    this.dialog = next;
    const max = this.session?.limits.libraryFileBytes ?? 10485760;
    if (file.size > 0 && file.size <= max) {
      const problems = checkContent(new Uint8Array(await file.arrayBuffer()));
      if (this.dialog === next) this.dialog = { ...next, contentProblems: problems };
    }
  }

  /** Escape cancels (and aborts a running upload); Enter uploads when the form is valid. */
  private onDialogKey(e: KeyboardEvent): void {
    const action = dialogKeyAction(e);
    const d = this.dialog;
    if (!action || !d) return;
    if (action === 'cancel') {
      e.preventDefault();
      e.stopPropagation();
      this.upload?.abort();
      this.dialog = undefined;
    } else if (d.kind === 'upload') {
      e.preventDefault();
      if (d.file && d.progress === undefined && this.uploadProblems(d).length === 0) void this.startUpload();
    }
  }

  private uploadProblems(d: UploadState): ErrorDetail[] {
    if (!d.file) return [];
    return [...checkUpload({ packageName: d.packageName, version: d.version, fileName: d.fileName, format: d.format, sizeBytes: d.file.size },
      this.session?.limits.libraryFileBytes ?? 10485760), ...d.contentProblems];
  }

  private async startUpload(): Promise<void> {
    const d = this.dialog;
    if (!d || d.kind !== 'upload' || !d.file || !this.api || this.uploadProblems(d).length > 0) return;
    const file = d.file;
    this.upload = new AbortController();
    this.dialog = { ...d, progress: 0, error: '', details: [] };
    try {
      const lib = await this.api.uploadLibrary(
        { packageName: d.packageName, version: d.version, fileName: d.fileName, format: d.format, body: file },
        (loaded, total) => {
          const cur = this.dialog;
          if (cur && cur.kind === 'upload') this.dialog = { ...cur, progress: total > 0 ? loaded / total : 0 };
        },
        this.upload.signal);
      this.dialog = undefined;
      this.announce(t('lib.uploaded', { name: `${lib.packageName}@${lib.version}` }));
      this.changed();
    } catch (e) {
      const cur = this.dialog;
      if (cur && cur.kind === 'upload') {
        this.dialog = { ...cur, progress: undefined, error: e instanceof ApiError && e.status === 409 ? t('lib.exists') : (e instanceof Error ? e.message : String(e)), details: e instanceof ApiError ? e.details : [] };
      }
    } finally {
      this.upload = undefined;
    }
  }

  /**
   * Delete. A 409 `IN_USE` lists the widgets that use the library and offers "Delete anyway" behind a second
   * confirmation (`force`).
   */
  private async deleteLibrary(force = false): Promise<void> {
    const d = this.dialog;
    if (!d || d.kind !== 'delete' || !this.api || this.busy) return;
    this.busy = true;
    try {
      await (force ? this.api.deleteLibrary(d.library.id, true) : this.api.deleteLibrary(d.library.id));
      this.dialog = undefined;
      this.announce(t('lib.deleted', { name: `${d.library.packageName}@${d.library.version}` }));
      this.changed();
    } catch (e) {
      const inUse = inUseOf(e);
      if (inUse) this.dialog = { ...d, error: '', details: [], inUse, confirming: false };
      else this.dialog = { ...d, error: e instanceof ApiError && e.status === 409 ? t('lib.inUse') : describeError(e), details: e instanceof ApiError ? e.details : [] };
    } finally {
      this.busy = false;
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Rendering

  private renderTable(): unknown {
    if (this.listState.loading && this.items.length === 0) return html`<div class="empty">${t('common.loading')}</div>`;
    if (this.items.length === 0) return html`<div class="empty">${t('lib.empty')}</div>`;
    return html`<div class="table-wrap"><table class="grid">
      <thead><tr><th scope="col">${t('lib.col.package')}</th><th scope="col">${t('lib.col.version')}</th><th scope="col">${t('lib.col.format')}</th>
        <th scope="col">${t('lib.col.size')}</th><th scope="col">${t('lib.col.sha')}</th><th scope="col">${t('lib.col.usedBy')}</th><th scope="col"><span class="sr-only">${t('lib.col.actions')}</span></th></tr></thead>
      <tbody>${this.items.map((l) => html`<tr>
        <td class="mono">${l.packageName}<div class="hint">${l.entryFile}</div></td>
        <td class="mono">${l.version}</td>
        <td><span class="chip">${l.format}</span></td>
        <td>${formatBytes(l.sizeBytes)}</td>
        <td class="sha" title=${l.sha256}>${l.sha256.slice(0, 12)}</td>
        <td data-col="used-by">${usageApiOf(this.api)
          ? html`<vs-where-used kind="library" ref=${`${l.packageName}@${l.version}`} .count=${l.usedByWidgets.length} .api=${usageApiOf(this.api)}></vs-where-used>`
          : l.usedByWidgets.length ? l.usedByWidgets.join(', ') : html`<span class="muted">${t('lib.unused')}</span>`}</td>
        <td class="actions">
          ${l.format === 'ESM' ? html`<button class="btn small" @click=${() => void this.copy(importLine(l.packageName))}>${icon('copy')}${t('lib.copyImport')}</button>` : nothing}
          ${l.format === 'CSS' ? html`<button class="btn small" @click=${() => void this.copy(`ctx.useStyle('${l.packageName}');`)}>${icon('copy')}${t('lib.copyStyle')}</button>` : nothing}
          ${this.canWrite ? html`<button class="btn small danger" data-action="delete" @click=${() => { this.dialog = { kind: 'delete', library: l, error: '', details: [] }; }}
            aria-label=${t('lib.deleteAria', { name: `${l.packageName}@${l.version}` })}>${icon('delete')}${t('common.delete')}</button>` : nothing}
        </td>
      </tr>`)}</tbody>
    </table></div>`;
  }

  private renderImportMap(): unknown {
    const map = this.importMap;
    if (!map) return nothing;
    const names = Object.keys(map.imports);
    return html`<section class="card" aria-labelledby="im-title">
      <h3 id="im-title">${t('lib.importMap')}</h3>
      <pre class="map" tabindex="0" aria-label=${t('lib.importMap')}>${JSON.stringify(map, null, 2)}</pre>
      ${names.length === 0 ? html`<div class="empty">${t('lib.noEsm')}</div>` : html`<ul class="tests">
        ${names.map((n) => {
          const r = this.tests[n];
          return html`<li><span class="mono">${n}</span>
            <button class="btn small" ?disabled=${r?.state === 'running'} @click=${() => void this.testImport(n)}>${icon('test')}${t('lib.test')}</button>
            <span class="result ${r?.state ?? ''}" role=${r ? 'status' : nothing}>${r?.text ?? ''}</span></li>`;
        })}
      </ul>`}
    </section>`;
  }

  private renderDialog(): unknown {
    const d = this.dialog;
    if (!d) return nothing;
    if (d.kind === 'delete') {
      const l = d.library;
      const inUse = d.inUse;
      return html`<header>${t('lib.deleteTitle', { name: `${l.packageName}@${l.version}` })}</header>
        <div class="body"><p>${t('lib.deleteText')}</p>
          ${inUse ? renderInUse(inUse, !!d.confirming, { onNavigate: () => { this.dialog = undefined; } }) : nothing}
          ${d.error ? html`<div class="notice error" role="alert">${d.error}
            ${d.details.length ? html`<ul class="details">${d.details.map((x) => html`<li><code>${x.path}</code>${x.message ? `: ${x.message}` : ''}</li>`)}</ul>` : nothing}</div>` : nothing}</div>
        <footer>${inUse
          ? renderInUseFooter({ busy: this.busy, confirming: !!d.confirming, cancel: () => { this.dialog = undefined; },
            arm: () => { const cur = this.dialog; if (cur?.kind === 'delete') this.dialog = { ...cur, confirming: true }; },
            force: () => void this.deleteLibrary(true) })
          : html`<button class="btn" @click=${() => { this.dialog = undefined; }}>${t('common.cancel')}</button>
          <button class="btn danger" data-action="confirm-delete" ?disabled=${this.busy || !!d.error} @click=${() => void this.deleteLibrary()}>${icon('delete')}${t('common.delete')}</button>`}</footer>`;
    }
    const problems = this.uploadProblems(d);
    const fieldProblem = (path: string): string => problems.filter((p) => p.path === path).map((p) => p.message).join('; ');
    const uploading = d.progress !== undefined;
    const set = (patch: Partial<UploadState>): void => { this.dialog = { ...d, ...patch, error: '', details: [] }; };
    return html`<header>${t('lib.uploadTitle')}</header>
      <form class="body" @submit=${(e: Event) => { e.preventDefault(); void this.startUpload(); }}>
        <div class="drop ${d.dragging ? 'dragging' : ''}"
          @dragover=${(e: DragEvent) => { e.preventDefault(); if (!d.dragging) set({ dragging: true }); }}
          @dragleave=${() => set({ dragging: false })}
          @drop=${(e: DragEvent) => { e.preventDefault(); void this.chooseFile(e.dataTransfer?.files[0]); }}>
          <span>${d.file ? html`<b>${d.file.name}</b> (${formatBytes(d.file.size)})` : t('lib.drop')}</span>
          <button type="button" class="btn" autofocus
            @click=${() => (this.renderRoot.querySelector('#lib-file') as HTMLInputElement | null)?.click()}>${icon('upload')}${t('lib.choose')}</button>
          <input id="lib-file" class="sr-only" type="file" tabindex="-1" aria-hidden="true" accept=".js,.mjs,.css,text/javascript,text/css"
            @change=${(e: Event) => void this.chooseFile((e.target as HTMLInputElement).files?.[0])}>
        </div>
        <div class="row2">
          <div class="field"><label for="lib-pkg">${t('lib.col.package')}</label>
            <input id="lib-pkg" type="text" spellcheck="false" .value=${d.packageName} aria-invalid=${fieldProblem('package') ? 'true' : 'false'} aria-describedby="lib-pkg-e"
              @input=${(e: Event) => set({ packageName: (e.target as HTMLInputElement).value })}>
            <span id="lib-pkg-e" class="error-text">${d.file ? fieldProblem('package') : ''}</span></div>
          <div class="field"><label for="lib-ver">${t('lib.col.version')}</label>
            <input id="lib-ver" type="text" spellcheck="false" placeholder="1.2.3" .value=${d.version} aria-invalid=${fieldProblem('version') ? 'true' : 'false'} aria-describedby="lib-ver-e"
              @input=${(e: Event) => set({ version: (e.target as HTMLInputElement).value })}>
            <span id="lib-ver-e" class="error-text">${d.file ? fieldProblem('version') : ''}</span></div>
        </div>
        <div class="field"><label for="lib-fn">${t('lib.fileName')}</label>
          <input id="lib-fn" type="text" spellcheck="false" .value=${d.fileName} aria-invalid=${fieldProblem('file') ? 'true' : 'false'} aria-describedby="lib-fn-e"
            @input=${(e: Event) => set({ fileName: (e.target as HTMLInputElement).value })}>
          <span id="lib-fn-e" class="error-text">${d.file ? fieldProblem('file') : ''}</span></div>
        <fieldset class="field" style="border:0;padding:0;margin:0"><legend style="font-size:12px;font-weight:500">${t('lib.col.format')}</legend>
          <div class="formats">${FORMATS.map((f) => html`<label><input type="radio" name="fmt" .checked=${d.format === f} @change=${() => set({ format: f })}>${f}</label>`)}</div>
          <span class="hint">${t(`lib.format.${d.format}`)}</span>
        </fieldset>
        ${d.file && fieldProblem('body') ? html`<div class="notice error" role="alert">${fieldProblem('body')}</div>` : nothing}
        ${uploading ? html`<progress max="1" .value=${d.progress ?? 0} aria-label=${t('lib.progress')}></progress>` : nothing}
        ${d.error ? html`<div class="notice error" role="alert">${d.error}
          ${d.details.length ? html`<ul class="details">${d.details.map((x) => html`<li>${x.path ? html`<code>${x.path}</code>: ` : nothing}${x.message}</li>`)}</ul>` : nothing}</div>` : nothing}
        <footer style="padding:0">
          <button type="button" class="btn" @click=${() => { this.upload?.abort(); this.dialog = undefined; }}>${t('common.cancel')}</button>
          <button type="submit" class="btn primary" ?disabled=${!d.file || problems.length > 0 || uploading}>${icon('upload')}${uploading ? t('lib.uploading') : t('lib.upload')}</button>
        </footer>
      </form>`;
  }

  override render(): unknown {
    return html`
      <div class="toolbar">
        <h2>${t('lib.title')}</h2>
        <span class="spacer"></span>
        <span class="live" role="status" aria-live="polite" aria-atomic="true">${this.live}</span>
        <button class="btn" @click=${() => void this.reload()}>${icon('restart')}${t('common.refresh')}</button>
        ${this.canWrite ? html`<button class="btn primary" @click=${this.openUpload}>${icon('upload')}${t('lib.upload')}</button>` : nothing}
      </div>
      <div class="content">
        ${this.listState.error ? html`<div class="notice error" role="alert">${this.listState.error}</div>` : nothing}
        <section class="card" aria-labelledby="lib-list-title"><h3 id="lib-list-title">${icon('library')}${t('lib.list')}</h3>${this.renderTable()}</section>
        ${this.renderImportMap()}
      </div>
      <div class="tester" aria-hidden="true"></div>
      <dialog aria-label=${t('dialog.aria')} @keydown=${this.onDialogKey}
        @close=${() => { if (this.dialog) { this.upload?.abort(); this.dialog = undefined; } }}>${this.renderDialog()}</dialog>
    `;
  }
}
