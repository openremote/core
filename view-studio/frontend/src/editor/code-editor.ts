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
 * `<vs-code-editor>`: the three documents of a widget (widget.js, widget.css, manifest.json) in one Monaco editor
 * with a tab per document, a dirty marker per tab and Ctrl+S. Monaco is loaded on first use; if it cannot be
 * loaded the element falls back to a plain text area so that work is never blocked.
 */
import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import type * as Monaco from 'monaco-editor/editor/editor.api';
import { minimalEdit } from '../core/manifest-block.js';
import { baseStyles } from '../ui/styles.js';
import { t } from '../ui/i18n.js';

export type DocKey = 'js' | 'css' | 'manifest';
export const DOC_KEYS: readonly DocKey[] = ['js', 'css', 'manifest'];
export type EditorDocs = Record<DocKey, string>;

const FILE_NAMES: Record<DocKey, string> = { js: 'widget.js', css: 'widget.css', manifest: 'manifest.json' };
const LANGUAGES: Record<DocKey, string> = { js: 'javascript', css: 'css', manifest: 'json' };

export interface EditorMarker {
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  message: string;
  severity: 'error' | 'warning';
}

type MonacoModule = typeof Monaco;

let generation = 0;

export class VsCodeEditor extends LitElement {
  static override properties = {
    readOnly: { type: Boolean, attribute: 'read-only' },
    active: { type: String },
    loadError: { state: true },
    loading: { state: true },
    revision: { state: true },
  };

  declare readOnly: boolean;
  declare active: DocKey;
  declare loadError: string;
  declare loading: boolean;
  /** Bumped on every change so that the tab dirty markers re-render. */
  declare revision: number;

  private monaco: MonacoModule | undefined;
  private editor: Monaco.editor.IStandaloneCodeEditor | undefined;
  private models = new Map<DocKey, Monaco.editor.ITextModel>();
  private viewStates = new Map<DocKey, Monaco.editor.ICodeEditorViewState | null>();
  private savedVersions = new Map<DocKey, number>();
  /** Text area fallback when Monaco could not be loaded. */
  private fallback: EditorDocs = { js: '', css: '', manifest: '' };
  private fallbackSaved: EditorDocs = { js: '', css: '', manifest: '' };
  private pendingDocs: { id: string; docs: EditorDocs } | undefined;
  private ready: Promise<void> | undefined;
  private disposables: Monaco.IDisposable[] = [];

  static override styles = [baseStyles, css`
    :host { display: flex; flex-direction: column; min-height: 0; min-width: 0; background: var(--vs-surface); }
    .bar { display: flex; align-items: stretch; justify-content: space-between; border-bottom: 1px solid var(--vs-border); }
    .bar .tabs { border-bottom: 0; }
    .dirty { color: var(--vs-primary); font-weight: 700; }
    .host { flex: 1 1 auto; min-height: 0; position: relative; }
    .host > .monaco { position: absolute; inset: 0; }
    .note { font-size: 11px; color: var(--vs-muted); padding: 3px 10px; border-bottom: 1px solid var(--vs-border); background: var(--vs-bg); }
    textarea.fallback { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; border-radius: 0; padding: 8px; resize: none; }
    .loading { padding: 16px; color: var(--vs-muted); }
  `];

  constructor() {
    super();
    this.readOnly = false;
    this.active = 'js';
    this.loadError = '';
    this.loading = true;
    this.revision = 0;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
    this.editor?.dispose();
    this.editor = undefined;
    for (const m of this.models.values()) m.dispose();
    this.models.clear();
    this.ready = undefined;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (this.hasUpdated && !this.editor) void this.ensureEditor();
  }

  protected override firstUpdated(): void {
    void this.ensureEditor();
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has('readOnly')) this.editor?.updateOptions({ readOnly: this.readOnly, domReadOnly: this.readOnly });
    if (changed.has('active')) this.showActive();
  }

  private ensureEditor(): Promise<void> {
    if (!this.ready) this.ready = this.createEditor();
    return this.ready;
  }

  private async createEditor(): Promise<void> {
    try {
      const mod = await import('./monaco-setup.js');
      const root = this.shadowRoot as ShadowRoot;
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, mod.editorStyleSheet()];
      this.monaco = mod.monaco;
      await this.updateComplete;
      const container = root.querySelector('.monaco') as HTMLElement | null;
      if (!container || !this.isConnected) return;
      const monaco = mod.monaco;
      this.editor = monaco.editor.create(container, {
        automaticLayout: true,
        minimap: { enabled: false },
        fontSize: 13,
        tabSize: 2,
        scrollBeyondLastLine: false,
        readOnly: this.readOnly,
        domReadOnly: this.readOnly,
        readOnlyMessage: { value: t('editor.readOnlyMessage') },
        fixedOverflowWidgets: true,
        ariaLabel: t('editor.aria'),
        model: null,
      });
      this.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => this.emit('vs-save'));
      this.disposables.push(monaco.editor.onDidChangeMarkers((uris) => {
        for (const [key, model] of this.models) {
          if (uris.some((u) => u.toString() === model.uri.toString())) this.emit('vs-markers', { key });
        }
      }));
      this.loading = false;
      if (this.pendingDocs) {
        const p = this.pendingDocs;
        this.pendingDocs = undefined;
        this.setDocuments(p.id, p.docs);
      }
    } catch (e) {
      this.loading = false;
      this.loadError = e instanceof Error ? e.message : String(e);
      if (this.pendingDocs) {
        this.fallback = { ...this.pendingDocs.docs };
        this.fallbackSaved = { ...this.pendingDocs.docs };
        this.pendingDocs = undefined;
      }
    }
  }

  private emit(type: string, detail: Record<string, unknown> = {}): void {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  /** Replaces all three documents (a widget was opened); every tab becomes clean. */
  setDocuments(id: string, docs: EditorDocs): void {
    const monaco = this.monaco;
    if (this.loadError) {
      this.fallback = { ...docs };
      this.fallbackSaved = { ...docs };
      this.revision++;
      return;
    }
    if (!monaco || !this.editor) {
      this.pendingDocs = { id, docs };
      void this.ensureEditor();
      return;
    }
    this.editor.setModel(null);
    for (const m of this.models.values()) m.dispose();
    this.models.clear();
    this.viewStates.clear();
    generation++;
    for (const key of DOC_KEYS) {
      const uri = monaco.Uri.parse(`inmemory://view-studio/${encodeURIComponent(id)}/${generation}/${FILE_NAMES[key]}`);
      const model = monaco.editor.createModel(docs[key], LANGUAGES[key], uri);
      model.updateOptions({ tabSize: 2, insertSpaces: true });
      model.onDidChangeContent(() => {
        this.revision++;
        this.emit('vs-doc-change', { key });
      });
      this.models.set(key, model);
      this.savedVersions.set(key, model.getAlternativeVersionId());
    }
    this.revision++;
    this.showActive();
  }

  private showActive(): void {
    const model = this.models.get(this.active);
    if (!this.editor || !model) return;
    const current = this.editor.getModel();
    if (current === model) return;
    for (const [key, m] of this.models) if (m === current) this.viewStates.set(key, this.editor.saveViewState());
    this.editor.setModel(model);
    const state = this.viewStates.get(this.active);
    if (state) this.editor.restoreViewState(state);
  }

  getValue(key: DocKey): string {
    if (this.loadError) return this.fallback[key];
    const model = this.models.get(key);
    return model ? model.getValue() : (this.pendingDocs?.docs[key] ?? '');
  }

  /** Changes a document with the smallest possible edit (keeps cursor and undo history). */
  setValue(key: DocKey, value: string): void {
    if (this.loadError) {
      this.fallback[key] = value;
      this.revision++;
      return;
    }
    const model = this.models.get(key);
    const monaco = this.monaco;
    if (!model || !monaco) return;
    const edit = minimalEdit(model.getValue(), value);
    if (!edit) return;
    const start = model.getPositionAt(edit.start);
    const end = model.getPositionAt(edit.end);
    model.pushEditOperations([], [{ range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column), text: edit.text }], () => null);
  }

  /** Marks documents as saved (all when `key` is omitted). */
  markClean(key?: DocKey): void {
    for (const k of key ? [key] : DOC_KEYS) {
      if (this.loadError) this.fallbackSaved[k] = this.fallback[k];
      const model = this.models.get(k);
      if (model) this.savedVersions.set(k, model.getAlternativeVersionId());
    }
    this.revision++;
  }

  isDirty(key: DocKey): boolean {
    if (this.loadError) return this.fallback[key] !== this.fallbackSaved[key];
    const model = this.models.get(key);
    return model !== undefined && model.getAlternativeVersionId() !== this.savedVersions.get(key);
  }

  get anyDirty(): boolean {
    return DOC_KEYS.some((k) => this.isDirty(k));
  }

  setMarkers(key: DocKey, owner: string, markers: readonly EditorMarker[]): void {
    const monaco = this.monaco;
    const model = this.models.get(key);
    if (!monaco || !model) return;
    monaco.editor.setModelMarkers(model, owner, markers.map((m) => ({
      startLineNumber: m.line,
      startColumn: m.column,
      endLineNumber: m.endLine ?? m.line,
      endColumn: m.endColumn ?? model.getLineMaxColumn(Math.min(Math.max(1, m.endLine ?? m.line), model.getLineCount())),
      message: m.message,
      severity: m.severity === 'error' ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
    })));
  }

  /** Error markers of a document from every owner except the given ones (for example syntax errors). */
  errorMarkers(key: DocKey, excludeOwners: readonly string[] = []): EditorMarker[] {
    const monaco = this.monaco;
    const model = this.models.get(key);
    if (!monaco || !model) return [];
    return monaco.editor.getModelMarkers({ resource: model.uri })
      .filter((m) => m.severity === monaco.MarkerSeverity.Error && !excludeOwners.includes(m.owner))
      .map((m) => ({ line: m.startLineNumber, column: m.startColumn, message: m.message, severity: 'error' as const }));
  }

  /** Shows a position in a document and focuses the editor. */
  reveal(key: DocKey, line: number, column = 1): void {
    this.active = key;
    void this.updateComplete.then(() => {
      this.showActive();
      if (!this.editor) return;
      this.editor.revealLineInCenter(line);
      this.editor.setPosition({ lineNumber: line, column });
      this.editor.focus();
    });
  }

  override focus(): void {
    if (this.editor) this.editor.focus();
    else (this.shadowRoot?.querySelector('textarea') as HTMLTextAreaElement | null)?.focus();
  }

  private selectTab(key: DocKey): void {
    this.active = key;
    this.emit('vs-tab', { key });
  }

  private onTabKey(e: KeyboardEvent): void {
    const i = DOC_KEYS.indexOf(this.active);
    let next = i;
    if (e.key === 'ArrowRight') next = (i + 1) % DOC_KEYS.length;
    else if (e.key === 'ArrowLeft') next = (i + DOC_KEYS.length - 1) % DOC_KEYS.length;
    else return;
    e.preventDefault();
    const key = DOC_KEYS[next] as DocKey;
    this.selectTab(key);
    void this.updateComplete.then(() => (this.shadowRoot?.querySelector(`#tab-${key}`) as HTMLElement | null)?.focus());
  }

  private onFallbackInput(e: Event): void {
    this.fallback[this.active] = (e.target as HTMLTextAreaElement).value;
    this.revision++;
    this.emit('vs-doc-change', { key: this.active });
  }

  private onFallbackKey(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      this.emit('vs-save');
    }
  }

  override render(): unknown {
    return html`
      <div class="bar">
        <div class="tabs" role="tablist" aria-label=${t('editor.tabs')} @keydown=${this.onTabKey}>
          ${DOC_KEYS.map((key) => {
            const selected = key === this.active;
            const dirty = this.isDirty(key);
            return html`<button role="tab" id="tab-${key}" aria-selected=${selected ? 'true' : 'false'}
              aria-controls="editor-panel" tabindex=${selected ? 0 : -1} @click=${() => this.selectTab(key)}>
              <span class="mono">${FILE_NAMES[key]}</span>${dirty ? html`<span class="dirty" aria-hidden="true">•</span><span class="sr-only">${t('editor.unsaved')}</span>` : nothing}
            </button>`;
          })}
        </div>
      </div>
      <div class="note">${t('editor.manifestNote')}</div>
      <div class="host" id="editor-panel" role="tabpanel" aria-labelledby="tab-${this.active}">
        ${this.loadError
          ? html`<textarea class="fallback" aria-label=${FILE_NAMES[this.active]} .value=${this.fallback[this.active]}
              ?readonly=${this.readOnly} spellcheck="false" @input=${this.onFallbackInput} @keydown=${this.onFallbackKey}></textarea>`
          : html`<div class="monaco"></div>${this.loading ? html`<div class="loading">${t('editor.loading')}</div>` : nothing}`}
      </div>
      ${this.loadError ? html`<div class="notice warn" role="status">${t('editor.fallback', { reason: this.loadError })}</div>` : nothing}
    `;
  }
}
