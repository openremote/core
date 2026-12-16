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
 * `<or-theme-editor theme="<name>">` (docs/presentation.md, "The theme editor"): a lazily loaded chunk (`loadThemeEditor` in
 * `src/lazy.ts`) on `#/views/themes/<name>`.
 *
 * - Left: display name, description, "Default theme of the realm", the contrast checks (WCAG AA 4.5:1 for text on
 *   surface and for each state pair), then the catalogue's token groups with an editor per type (colour picker with a
 *   text field, length, font, text) and "Reset to default" per token, and "Custom tokens" for names outside the
 *   catalogue. A value the server would refuse is shown with its problem beside the field and is not applied.
 * - Right: the live preview, rendered by the real runtime (`<or-view-runtime>`) with the unsaved tokens as
 *   `themeOverride`: the bundled sample, or any published view of the realm.
 * - Top bar: back to the list, Duplicate, Delete (a theme in use lists its views and offers "Delete anyway"), undo /
 *   redo (Ctrl+Z / Ctrl+Y), Save (Ctrl+S) with the revision; a stale revision offers Reload or Overwrite.
 *
 * Theme values are untrusted text: they reach the DOM only through `applyTokens` inside the runtime, and only when
 * they pass the client mirror of the server's rule. Read-only for users without W. Unsaved changes are guarded and the
 * editor parks itself like the menu editor (key `theme:<name>`).
 */
import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from 'lit';
import { live } from 'lit/directives/live.js';
import { ApiError, describeError, inUseOf, type InUse, type PresentationApi } from '../core/api.js';
import { apiFor, type Session } from '../core/session.js';
import type { ThemeDetail, ViewSummary } from '../core/types.js';
import { THEME_TOKENS, deriveTokens, type ThemeToken } from '../core/theme-tokens.js';
import { History } from '../builder/model/history.js';
import { presentationParkKey } from '../builder/parking.js';
import { UnsavedGuard } from '../builder/unsaved-guard.js';
import type { RuntimeBackend } from '../runtime/backend.js';
import type { ThemeOverride } from '../runtime/presentation.js';
import '../runtime/view-runtime-element.js';
import { editHash, themesHash } from '../shell/routes.js';
import { LiveAnnouncer, dialogKeyAction } from '../ui/a11y.js';
import { icon } from '../ui/icons.js';
import { renderInUse, renderInUseFooter } from '../ui/in-use.js';
import { t } from '../ui/i18n.js';
import { usageApiOf } from '../packaging/where-used.js';
import '../ui/split-pane.js';
import { baseStyles } from '../ui/styles.js';
import { composite, formatRatio, parseColor, toHex, type Rgba } from './color.js';
import { presentationEditorStyles } from './editor-styles.js';
import { sampleDefinition, sampleServices } from './sample-view.js';
import {
  addToken, catalogueGroups, changeFor, fullChange, contrastChecks, copyName, customTokenNames, definitionNameProblem, effectiveValue, fromStored,
  previewTokens, renameToken, resetToken, setMeta, setToken, themeProblems, tokenNameProblem, tokenValueProblem,
  type ThemeCommandResult, type ThemeDoc, type ThemeProblem,
} from './theme-model.js';

type ThemeDialog =
  | { kind: 'conflict'; updatedBy: string; updatedAt: string; revision: number }
  | { kind: 'leave'; resolve: (ok: boolean) => void }
  | { kind: 'delete'; busy: boolean; error: string; inUse?: InUse; confirming?: boolean }
  | { kind: 'duplicate'; name: string; displayName: string; busy: boolean; error: string; touched: boolean };

/** Fonts offered for a font token (any CSS font family list may be typed). */
export const FONT_SUGGESTIONS: readonly string[] = ['inherit', 'system-ui, sans-serif', 'Roboto, sans-serif', '"Segoe UI", Arial, sans-serif',
  'Helvetica, Arial, sans-serif', 'Georgia, serif', 'ui-monospace, monospace'];

const isEditable = (target: EventTarget | null | undefined): boolean => target instanceof HTMLElement
  && (target.isContentEditable || ['input', 'textarea', 'select'].includes(target.localName));

const SAMPLE = '';

export class OrThemeEditor extends LitElement {
  static override properties = {
    session: { attribute: false },
    api: { attribute: false },
    backend: { attribute: false },
    theme: { type: String },
    leavesHash: { attribute: false },
    loadState: { state: true },
    meta: { state: true },
    doc: { state: true },
    busy: { state: true },
    live: { state: true },
    liveIsError: { state: true },
    dialog: { state: true },
    serverProblems: { state: true },
    previewView: { state: true },
    views: { state: true },
    custom: { state: true },
    message: { state: true },
  };

  declare session: Session | undefined;
  declare api: PresentationApi | undefined;
  /** Runtime backend of the preview (default: the page wide backend of the session); tests pass a fake. */
  declare backend: RuntimeBackend | undefined;
  /** The theme's name (the route `#/views/themes/<name>`). */
  declare theme: string;
  declare leavesHash: ((hash: string) => boolean) | undefined;
  declare loadState: { kind: 'idle' | 'loading' | 'ready' | 'error' | 'notFound'; message: string };
  declare meta: ThemeDetail | undefined;
  declare doc: ThemeDoc | undefined;
  declare busy: 'save' | undefined;
  declare live: string;
  declare liveIsError: boolean;
  declare dialog: ThemeDialog | undefined;
  /** What the server refused on the last save (by path). */
  declare serverProblems: ThemeProblem[];
  /** The preview: '' the sample, else a published view's name. */
  declare previewView: string;
  declare views: ViewSummary[] | 'refused' | undefined;
  /** The "add custom token" row. */
  declare custom: { name: string; value: string; error: string };
  /** Why the last command was refused. */
  declare message: string;

  history: History<undefined, ThemeDoc> | undefined;
  /** The document as last read or saved (the base of the `PUT`). */
  base: ThemeDoc | undefined;
  /** After "Overwrite" in the conflict dialog: the next save sends every member. */
  private overwrite = false;
  private loadSeq = 0;
  private leaveQuestion: Promise<boolean> | undefined;
  private override_: { doc: ThemeDoc | undefined; value: ThemeOverride | null } = { doc: undefined, value: null };
  private readonly sample = sampleDefinition();
  private readonly services = sampleServices();
  private readonly announcer = new LiveAnnouncer((text) => { this.live = text; });
  private readonly unsaved = new UnsavedGuard(this, { key: () => (this.theme ? presentationParkKey('theme', this.theme) : ''), detail: () => ({ theme: this.theme }) });

  static override styles = [baseStyles, presentationEditorStyles, css`
    .main { flex: 1 1 auto; min-height: 0; }
    .left, .right { height: 100%; min-height: 0; display: flex; flex-direction: column; }
    .form-scroll { flex: 1 1 auto; overflow: auto; padding: 12px 14px; display: grid; gap: 14px; align-content: start; }
    .meta { display: grid; gap: 10px; max-width: 640px; }
    section.group { display: grid; gap: 6px; }
    section.group h3 { font-size: 14px; font-weight: 500; margin: 6px 0 0; }
    .tok { display: grid; grid-template-columns: minmax(150px, 0.9fr) minmax(0, 1.3fr) auto; gap: 2px 8px; align-items: center; padding: 4px 0; border-bottom: 1px solid var(--vs-border); }
    .tok .name { font-family: var(--vs-mono); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tok .name.set { font-weight: 600; }
    .tok .desc { grid-column: 1 / -1; font-size: 12px; color: var(--vs-muted); }
    .tok .ctl { display: flex; gap: 4px; align-items: center; min-width: 0; }
    .tok .ctl input[type=text] { flex: 1 1 auto; min-width: 0; font-family: var(--vs-mono); font-size: 12px; }
    .tok .ctl input[type=color] { width: 32px; height: 26px; padding: 0 2px; flex: none; }
    .tok .err { grid-column: 2 / -1; font-size: 12px; min-height: 0; }
    .tok .btn.icon-only { width: 26px; height: 26px; padding: 0; }
    .swatch { width: 14px; height: 14px; border-radius: 3px; border: 1px solid var(--vs-border); flex: none; }
    .contrast { display: grid; gap: 4px; }
    .contrast ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
    .contrast li { display: flex; gap: 6px; align-items: center; font-size: 12px; }
    .contrast li svg { width: 16px; height: 16px; fill: currentColor; flex: none; }
    .contrast li.fail { color: var(--vs-error); }
    .contrast li.pass { color: var(--vs-muted); }
    .contrast li .ratio { font-variant-numeric: tabular-nums; font-family: var(--vs-mono); }
    .add-custom { display: grid; grid-template-columns: minmax(150px, 0.9fr) minmax(0, 1.3fr) auto; gap: 4px 8px; align-items: center; }
    .add-custom .error-text { grid-column: 1 / -1; font-size: 12px; }
    .preview-bar { display: flex; gap: 8px; align-items: center; padding: 6px 10px; border-bottom: 1px solid var(--vs-border); background: var(--vs-surface); flex-wrap: wrap; }
    .preview-bar select { max-width: 280px; }
    .preview-stage { flex: 1 1 auto; min-height: 0; position: relative; background: var(--vs-bg); }
    or-view-runtime { position: absolute; inset: 0; }
    .problems-note { font-size: 12px; }
  `];

  constructor() {
    super();
    this.theme = '';
    this.loadState = { kind: 'idle', message: '' };
    this.meta = undefined;
    this.doc = undefined;
    this.busy = undefined;
    this.live = '';
    this.liveIsError = false;
    this.dialog = undefined;
    this.serverProblems = [];
    this.previewView = SAMPLE;
    this.views = undefined;
    this.custom = { name: '', value: '', error: '' };
    this.message = '';
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsaved.connect();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsaved.disconnect();
    this.announcer.dispose();
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if ((changed.has('theme') || changed.has('session') || changed.has('api')) && this.theme && this.session && this.theme !== this.meta?.name) void this.load();
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has('dialog')) {
      const dlg = this.renderRoot.querySelector('dialog');
      if (dlg && this.dialog && !dlg.open) {
        dlg.showModal();
        (dlg.querySelector('[autofocus]') as HTMLElement | null)?.focus();
      }
      if (dlg && !this.dialog && dlg.open) dlg.close();
    }
  }

  get client(): PresentationApi | undefined {
    return this.api ?? (this.session ? apiFor(this.session) : undefined);
  }

  get canWrite(): boolean {
    return this.session?.can.writeViews === true;
  }

  get isDirty(): boolean {
    return this.history?.isDirty() ?? false;
  }

  get leavePending(): boolean {
    return this.unsaved.pending;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Loading

  async load(): Promise<void> {
    const api = this.client;
    if (!api || !this.theme) return;
    const seq = ++this.loadSeq;
    this.loadState = { kind: 'loading', message: '' };
    try {
      const detail = await api.getThemeByName(this.theme);
      if (seq !== this.loadSeq) return;
      this.open(detail);
      this.loadState = { kind: 'ready', message: '' };
      void this.loadViews(seq);
    } catch (e) {
      if (seq !== this.loadSeq) return;
      this.loadState = e instanceof ApiError && e.status === 404
        ? { kind: 'notFound', message: t('th.notFound', { name: this.theme }) }
        : { kind: 'error', message: describeError(e) };
    }
  }

  private open(detail: ThemeDetail): void {
    const doc = fromStored(detail);
    this.meta = detail;
    this.base = doc;
    this.history = new History<undefined, ThemeDoc>(doc, { initialLabel: t('th.opened') });
    this.doc = doc;
    this.serverProblems = [];
    this.message = '';
  }

  /** The realm's published views for the preview picker. */
  private async loadViews(seq: number): Promise<void> {
    const api = this.client;
    if (!api) return;
    try {
      const rows = await api.listViews({});
      if (seq === this.loadSeq) this.views = rows.filter((v) => v.status === 'PUBLISHED').sort((a, b) => a.displayName.localeCompare(b.displayName));
    } catch {
      if (seq === this.loadSeq) this.views = 'refused';
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Commands

  announce(text: string, error = false): void {
    this.liveIsError = error;
    this.announcer.announce(text);
  }

  apply(r: ThemeCommandResult, announce = false): boolean {
    if (r.error) {
      this.message = r.error;
      this.announce(r.error, true);
      return false;
    }
    if (!r.changed || !this.history || !this.canWrite) return false;
    this.history.record(r);
    this.doc = r.document;
    this.message = '';
    if (announce) this.announce(`${r.label}.`);
    return true;
  }

  setToken(name: string, value: string): boolean { return !!this.doc && this.apply(setToken(this.doc, name, value)); }
  resetToken(name: string): boolean { return !!this.doc && this.apply(resetToken(this.doc, name), true); }
  setMeta(patch: Partial<Pick<ThemeDoc, 'displayName' | 'description' | 'isDefault'>>): boolean {
    return !!this.doc && this.apply(setMeta(this.doc, patch), patch.isDefault !== undefined);
  }

  addCustom(): boolean {
    if (!this.doc) return false;
    const name = this.custom.name.trim();
    const problem = tokenNameProblem(name, this.doc.tokens);
    if (problem) { this.custom = { ...this.custom, error: problem }; return false; }
    if (this.apply(addToken(this.doc, name, this.custom.value), true)) {
      this.custom = { name: '', value: '', error: '' };
      return true;
    }
    return false;
  }

  renameCustom(from: string, to: string): boolean {
    if (!this.doc) return false;
    return this.apply(renameToken(this.doc, from, to.trim()), true);
  }

  undo(): void {
    const d = this.history?.undo();
    if (!d) return;
    this.doc = d;
    this.announce(t('b.undone'));
  }

  redo(): void {
    const d = this.history?.redo();
    if (!d) return;
    this.doc = d;
    this.announce(t('b.redone'));
  }

  /** Client and server problems. */
  get problems(): ThemeProblem[] {
    return this.doc ? [...themeProblems(this.doc), ...this.serverProblems] : [];
  }

  problemOf(path: string): string | undefined {
    return this.problems.find((p) => p.path === path)?.message;
  }

  /** The theme the preview applies: the valid unsaved tokens (the same object while the document is unchanged). */
  get previewOverride(): ThemeOverride | null {
    if (this.override_.doc !== this.doc) {
      this.override_ = { doc: this.doc, value: this.doc ? { tokens: previewTokens(this.doc), name: this.meta?.name ?? this.theme } : null };
    }
    return this.override_.value;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Save, conflicts, delete, duplicate

  async save(): Promise<boolean> {
    const api = this.client;
    const meta = this.meta;
    const doc = this.doc;
    const base = this.base;
    if (!api || !meta || !doc || !base || !this.history || this.busy || !this.canWrite) return false;
    const errors = themeProblems(doc);
    if (errors.length) {
      this.announce(t('th.saveBlocked', { count: errors.length }), true);
      return false;
    }
    this.busy = 'save';
    try {
      const saved = await api.updateTheme(meta.id, this.overwrite ? fullChange(doc, meta.revision) : changeFor(base, doc, meta.revision));
      this.overwrite = false;
      this.meta = saved;
      this.base = doc;
      this.history.markSaved(doc);
      this.serverProblems = [];
      this.requestUpdate();
      this.announce(t('th.saved'));
      this.dispatchEvent(new CustomEvent('vs-theme-saved', { detail: { theme: saved }, bubbles: true, composed: true }));
      return true;
    } catch (e) {
      await this.writeFailed(e);
      return false;
    } finally {
      this.busy = undefined;
    }
  }

  private async writeFailed(e: unknown): Promise<void> {
    const api = this.client;
    if (e instanceof ApiError && e.isStaleRevision && this.meta && api) {
      try {
        const latest = await api.getTheme(this.meta.id);
        this.dialog = { kind: 'conflict', updatedBy: latest.updatedBy ?? '?', updatedAt: latest.updatedAt ?? '', revision: latest.revision };
      } catch (inner) {
        this.announce(describeError(inner), true);
      }
      return;
    }
    if (e instanceof ApiError && (e.status === 400 || e.status === 413)) {
      this.serverProblems = e.details.map((d) => ({ path: d.path, message: d.message }));
      this.announce(t('th.saveRejected', { message: e.details[0] ? `${e.details[0].path}: ${e.details[0].message}` : e.message }), true);
      return;
    }
    this.announce(describeError(e), true);
  }

  async resolveConflict(choice: 'reload' | 'overwrite'): Promise<void> {
    const d = this.dialog;
    if (d?.kind !== 'conflict' || !this.meta) return;
    this.dialog = undefined;
    if (choice === 'reload') {
      const api = this.client;
      if (!api) return;
      try {
        this.open(await api.getTheme(this.meta.id));
        this.announce(t('th.reloaded'));
      } catch (e) {
        this.announce(describeError(e), true);
      }
      return;
    }
    // Overwrite: everything the editor shows is sent (the server's other changes are replaced).
    this.meta = { ...this.meta, revision: d.revision };
    this.overwrite = true;
    await this.save();
  }

  openDelete(): void {
    this.dialog = { kind: 'delete', busy: false, error: '' };
  }

  /**
   * Delete; a theme in use answers 409 `IN_USE` with its views, then "Delete anyway" asks once more and sends
   * `force=true`.
   */
  async deleteTheme(force = false): Promise<void> {
    const d = this.dialog;
    const api = this.client;
    const meta = this.meta;
    if (d?.kind !== 'delete' || !api || !meta || d.busy) return;
    this.dialog = { ...d, busy: true, error: '' };
    try {
      await api.deleteTheme(meta.id, meta.revision, force);
      this.history?.markSaved();
      this.dialog = undefined;
      this.announce(t('th.deleted', { name: meta.name }));
      this.dispatchEvent(new CustomEvent('vs-theme-deleted', { detail: { theme: meta.name }, bubbles: true, composed: true }));
      this.close();
    } catch (e) {
      const inUse = inUseOf(e);
      if (inUse) this.dialog = { ...d, busy: false, inUse, confirming: false };
      else this.dialog = { ...d, busy: false, inUse: undefined, confirming: false, error: e instanceof ApiError && e.isStaleRevision ? t('th.deleteStale') : describeError(e) };
    }
  }

  openDuplicate(): void {
    const meta = this.meta;
    if (!meta || !this.doc) return;
    this.dialog = { kind: 'duplicate', name: copyName(meta.name, []), displayName: t('th.copyOf', { name: this.doc.displayName }), busy: false, error: '', touched: false };
  }

  /** Duplicate: a new theme with the tokens as shown (unsaved changes included), then its editor. */
  async duplicate(): Promise<void> {
    const d = this.dialog;
    const api = this.client;
    const doc = this.doc;
    if (d?.kind !== 'duplicate' || !api || !doc) return;
    const problem = definitionNameProblem(d.name) ?? (d.displayName.trim() ? undefined : t('th.displayNameRequired'));
    if (problem) { this.dialog = { ...d, touched: true, error: problem }; return; }
    if (themeProblems(doc).some((p) => p.path.startsWith('tokens'))) { this.dialog = { ...d, error: t('th.duplicateBlocked') }; return; }
    this.dialog = { ...d, busy: true, error: '' };
    try {
      const created = await api.createTheme({ name: d.name.trim(), displayName: d.displayName.trim(), tokens: { ...doc.tokens },
        ...(doc.description ? { description: doc.description } : {}) });
      this.dialog = undefined;
      this.announce(t('th.duplicated', { name: created.name }));
      this.dispatchEvent(new CustomEvent('vs-open-theme', { detail: { theme: created.name }, bubbles: true, composed: true, cancelable: true }));
    } catch (e) {
      const cur = this.dialog?.kind === 'duplicate' ? this.dialog : d;
      this.dialog = { ...cur, busy: false, touched: true, error: e instanceof ApiError && e.status === 409 ? t('th.nameTaken') : describeError(e) };
    }
  }

  confirmLeave(): Promise<boolean> {
    if (this.leaveQuestion) return this.leaveQuestion;
    if (!this.isDirty) return Promise.resolve(true);
    const question = new Promise<boolean>((resolve) => { this.dialog = { kind: 'leave', resolve }; })
      .finally(() => { if (this.leaveQuestion === question) this.leaveQuestion = undefined; });
    this.leaveQuestion = question;
    return question;
  }

  /** "Leave without saving": back to what was read (the element may be kept, parked, by the page). */
  discardChanges(): void {
    if (this.meta) this.open(this.meta);
  }

  cancelDialog(): void {
    const d = this.dialog;
    if (!d) return;
    this.dialog = undefined;
    if (d.kind === 'leave') d.resolve(false);
  }

  onDialogKey(e: KeyboardEvent): void {
    const action = dialogKeyAction(e);
    const d = this.dialog;
    if (!action || !d) return;
    e.preventDefault();
    e.stopPropagation();
    if (action === 'cancel') this.cancelDialog();
    else if (d.kind === 'duplicate') void this.duplicate();
  }

  close(): void {
    this.dispatchEvent(new CustomEvent('vs-presentation-editor-close', { bubbles: true, composed: true }));
  }

  onKeyDown(e: KeyboardEvent): void {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && !e.altKey && key === 's') { e.preventDefault(); void this.save(); return; }
    if (this.dialog || isEditable(e.composedPath()[0])) return;
    if (mod && !e.altKey && key === 'z' && !e.shiftKey) { e.preventDefault(); this.undo(); return; }
    if (mod && !e.altKey && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); this.redo(); }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Rendering

  private renderTopBar(): TemplateResult {
    const doc = this.doc as ThemeDoc;
    const h = this.history;
    const w = this.canWrite;
    const errors = themeProblems(doc).length;
    const title = doc.displayName || this.meta?.name || '';
    return html`<div class="topbar">
      <a class="btn" href=${themesHash()} @click=${(e: Event) => { e.preventDefault(); this.close(); }}>${icon('back')}${t('th.back')}</a>
      <div class="title"><h2 title=${title}>${title}</h2><span class="mono muted truncate" title=${this.meta?.name ?? ''}>${this.meta?.name}</span>
        ${this.meta?.isDefault ? html`<span class="chip default-chip">${t('th.defaultBadge')}</span>` : nothing}
        ${this.isDirty ? html`<span class="chip" data-unsaved>${t('studio.unsaved')}</span>` : nothing}</div>
      <span class="spacer"></span>
      ${errors && w ? html`<span id="save-rule" class="error-text save-rule" title=${t('th.saveRule', { count: errors })}>${t('th.saveRule', { count: errors })}</span>` : nothing}
      <span class="live ${this.liveIsError ? 'error' : ''}" role="status" aria-live="polite" aria-atomic="true">${this.live}</span>
      ${w ? html`
        <button class="btn" data-action="duplicate" @click=${() => this.openDuplicate()}>${icon('duplicate')}${t('th.duplicate')}</button>
        <button class="btn danger" data-action="delete" @click=${() => this.openDelete()}>${icon('delete')}${t('common.delete')}</button>
        <button class="btn icon-only" ?disabled=${!h?.canUndo()} @click=${() => this.undo()} data-action="undo"
          title=${h?.undoLabel() ? t('b.undoWhat', { label: h.undoLabel() ?? '' }) : t('b.undo')} aria-label=${t('b.undo')}>${icon('undo')}</button>
        <button class="btn icon-only" ?disabled=${!h?.canRedo()} @click=${() => this.redo()} data-action="redo"
          title=${h?.redoLabel() ? t('b.redoWhat', { label: h.redoLabel() ?? '' }) : t('b.redo')} aria-label=${t('b.redo')}>${icon('redo')}</button>
        <button class="btn primary" data-action="save" ?disabled=${!!this.busy} title="Ctrl+S" @click=${() => void this.save()}
          aria-describedby=${errors ? 'save-rule' : nothing}>${icon('save')}${this.busy === 'save' ? t('studio.saving') : t('b.save')}</button>` : nothing}
    </div>`;
  }

  private renderMeta(doc: ThemeDoc): TemplateResult {
    const w = this.canWrite;
    const dn = this.problemOf('displayName');
    const ds = this.problemOf('description');
    return html`<div class="meta">
      ${!w ? html`<div class="notice" role="note">${icon('info')} ${t('th.readOnly')}</div>` : nothing}
      <div class="field"><label for="th-display">${t('th.displayName')}</label>
        <input id="th-display" type="text" .value=${live(doc.displayName)} ?disabled=${!w} aria-invalid=${dn ? 'true' : 'false'}
          aria-describedby=${dn ? 'th-display-err' : nothing} @input=${(e: Event) => this.setMeta({ displayName: (e.target as HTMLInputElement).value })}>
        ${dn ? html`<span id="th-display-err" class="error-text">${dn}</span>` : nothing}</div>
      <div class="field"><label for="th-desc">${t('th.description')}</label>
        <textarea id="th-desc" rows="2" .value=${live(doc.description)} ?disabled=${!w} aria-invalid=${ds ? 'true' : 'false'}
          @input=${(e: Event) => this.setMeta({ description: (e.target as HTMLTextAreaElement).value })}></textarea>
        ${ds ? html`<span class="error-text">${ds}</span>` : nothing}</div>
      <label class="check"><input type="checkbox" data-field="isDefault" .checked=${doc.isDefault} ?disabled=${!w}
        aria-describedby="th-default-hint" @change=${(e: Event) => this.setMeta({ isDefault: (e.target as HTMLInputElement).checked })}>${t('th.isDefault')}</label>
      <span id="th-default-hint" class="hint">${t('th.isDefaultHint')}</span>
      ${this.message ? html`<div class="error-text" role="alert">${this.message}</div>` : nothing}
      ${this.meta ? html`<vs-where-used kind="theme" ref=${this.meta.name} .api=${usageApiOf(this.client)}></vs-where-used>` : nothing}
    </div>`;
  }

  private renderContrast(doc: ThemeDoc): TemplateResult {
    const checks = contrastChecks(doc);
    const fails = checks.filter((c) => c.pass === false);
    return html`<section class="contrast" aria-labelledby="th-contrast">
      <h3 id="th-contrast" style="font-size:14px;font-weight:500;margin:0">${icon('contrast')} ${t('th.contrast')}</h3>
      <span class="hint">${fails.length ? t('th.contrastFails', { count: fails.length }) : t('th.contrastOk')}</span>
      <ul>${checks.map((c) => html`<li class=${c.pass === false ? 'fail' : 'pass'} data-check=${c.id}>
        ${icon(c.pass === false ? 'alert' : c.pass ? 'ok' : 'info')}
        <span>${c.label}</span>
        <span class="ratio">${c.ratio !== undefined ? `${formatRatio(c.ratio)}:1` : t('th.notChecked')}</span>
        ${c.pass === false ? html`<span class="sr-only">${t('th.belowAA')}</span>` : nothing}
      </li>`)}</ul>
    </section>`;
  }

  private colorLookup(doc: ThemeDoc): Record<string, string> {
    const tokens = previewTokens(doc);
    const out: Record<string, string> = {};
    for (const tk of THEME_TOKENS) out[tk.name] = effectiveValue(tokens, tk.name) ?? tk.default;
    // The derived backgrounds (`deriveTokens`) are part of what the preview shows.
    return { ...out, ...deriveTokens(tokens) };
  }

  /**
   * The colour a swatch shows: a translucent colour (a derived `--vs-state-<tone>-bg` is the tone at 15 %) is shown
   * as it looks over the theme's surface, not as its solid base colour.
   */
  private swatchColor(c: Rgba, lookup: Record<string, string>): Rgba {
    if (c.a >= 1) return c;
    const white: Rgba = { r: 255, g: 255, b: 255, a: 1 };
    const surface = parseColor(lookup['--vs-surface'], lookup);
    return composite(c, surface ? composite(surface, white) : white);
  }

  private renderToken(doc: ThemeDoc, tk: ThemeToken, lookup: Record<string, string>): TemplateResult {
    const w = this.canWrite;
    const set = tk.name in doc.tokens;
    const value = doc.tokens[tk.name] ?? '';
    const problem = set ? tokenValueProblem(value) ?? this.problemOf(`tokens.${tk.name}`) : undefined;
    const id = `tok-${tk.name.slice(2)}`;
    const shown = set ? value : '';
    const placeholder = effectiveValue(previewTokens(doc), tk.name) ?? tk.default;
    let control: TemplateResult;
    if (tk.type === 'color') {
      const c = parseColor(set && !problem ? value : placeholder, lookup);
      control = html`<input type="color" aria-label=${t('th.pickColor', { name: tk.name })} .value=${c ? toHex(this.swatchColor(c, lookup)) : '#000000'} ?disabled=${!w}
          @input=${(e: Event) => this.setToken(tk.name, (e.target as HTMLInputElement).value)}>
        <input id=${id} type="text" spellcheck="false" autocomplete="off" placeholder=${placeholder} .value=${live(shown)} ?disabled=${!w}
          aria-invalid=${problem ? 'true' : 'false'} aria-describedby=${problem ? `${id}-err` : nothing}
          @input=${(e: Event) => this.onTokenInput(tk.name, (e.target as HTMLInputElement).value)}>`;
    } else {
      control = html`<input id=${id} type="text" spellcheck="false" autocomplete="off" placeholder=${placeholder} .value=${live(shown)} ?disabled=${!w}
          list=${tk.type === 'font' ? 'th-fonts' : nothing} aria-invalid=${problem ? 'true' : 'false'} aria-describedby=${problem ? `${id}-err` : nothing}
          @input=${(e: Event) => this.onTokenInput(tk.name, (e.target as HTMLInputElement).value)}>`;
    }
    return html`<div class="tok" data-token=${tk.name}>
      <label class="name ${set ? 'set' : ''}" for=${id} title=${tk.name}>${tk.name}</label>
      <div class="ctl">${control}</div>
      <button class="btn icon-only small" data-action="reset" ?disabled=${!w || !set} title=${t('th.reset', { name: tk.name })}
        aria-label=${t('th.reset', { name: tk.name })} @click=${() => this.resetToken(tk.name)}>${icon('restart')}</button>
      ${problem ? html`<span id="${id}-err" class="err error-text">${problem}</span>` : nothing}
      <span class="desc">${tk.description}</span>
    </div>`;
  }

  /** Typing in a token field: an empty field removes the token (back to the default). */
  onTokenInput(name: string, value: string): void {
    if (value === '') this.resetToken(name);
    else this.setToken(name, value);
  }

  private renderCustom(doc: ThemeDoc): TemplateResult {
    const w = this.canWrite;
    const names = customTokenNames(doc);
    return html`<section class="group" aria-labelledby="th-g-custom">
      <h3 id="th-g-custom">${t('th.custom')}</h3>
      <span class="hint">${t('th.customHint')}</span>
      ${names.map((name) => {
        const value = doc.tokens[name] ?? '';
        const problem = tokenValueProblem(value) ?? this.problemOf(`tokens.${name}`);
        const id = `ctok-${name.slice(2)}`;
        return html`<div class="tok" data-token=${name}>
          <input class="name" type="text" aria-label=${t('th.customName', { name })} .value=${live(name)} ?disabled=${!w} spellcheck="false"
            @change=${(e: Event) => { const el = e.target as HTMLInputElement; if (!this.renameCustom(name, el.value)) el.value = name; }}>
          <div class="ctl"><input id=${id} type="text" aria-label=${t('th.customValue', { name })} spellcheck="false" .value=${live(value)} ?disabled=${!w}
            aria-invalid=${problem ? 'true' : 'false'} aria-describedby=${problem ? `${id}-err` : nothing}
            @input=${(e: Event) => this.setToken(name, (e.target as HTMLInputElement).value)}></div>
          <button class="btn icon-only small" data-action="remove-custom" ?disabled=${!w} title=${t('th.removeCustom', { name })}
            aria-label=${t('th.removeCustom', { name })} @click=${() => this.resetToken(name)}>${icon('delete')}</button>
          ${problem ? html`<span id="${id}-err" class="err error-text">${problem}</span>` : nothing}
        </div>`;
      })}
      ${w ? html`<div class="add-custom">
        <input type="text" class="mono" data-field="custom-name" aria-label=${t('th.newCustomName')} placeholder="--vs-brand-color" spellcheck="false"
          .value=${live(this.custom.name)} aria-invalid=${this.custom.error ? 'true' : 'false'} aria-describedby=${this.custom.error ? 'th-custom-err' : nothing}
          @input=${(e: Event) => { this.custom = { ...this.custom, name: (e.target as HTMLInputElement).value, error: '' }; }}
          @keydown=${(e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); this.addCustom(); } }}>
        <input type="text" class="mono" data-field="custom-value" aria-label=${t('th.newCustomValue')} placeholder="#0b6e4f" spellcheck="false"
          .value=${live(this.custom.value)} @input=${(e: Event) => { this.custom = { ...this.custom, value: (e.target as HTMLInputElement).value, error: '' }; }}
          @keydown=${(e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); this.addCustom(); } }}>
        <button class="btn small" data-action="add-custom" @click=${() => this.addCustom()}>${icon('add')}${t('th.addCustom')}</button>
        <span id="th-custom-err" class="error-text" role=${this.custom.error ? 'alert' : nothing}>${this.custom.error}</span>
      </div>` : nothing}
    </section>`;
  }

  private renderLeft(doc: ThemeDoc): TemplateResult {
    const lookup = this.colorLookup(doc);
    return html`<div class="form-scroll">
      ${this.renderMeta(doc)}
      ${this.renderContrast(doc)}
      <datalist id="th-fonts">${FONT_SUGGESTIONS.map((f) => html`<option value=${f}></option>`)}</datalist>
      ${catalogueGroups().map((g) => html`<section class="group" aria-labelledby="th-g-${g.group.replace(/\s/g, '-')}">
        <h3 id="th-g-${g.group.replace(/\s/g, '-')}">${t(`th.group.${g.group}` as 'th.group.Colours')}</h3>
        ${g.tokens.map((tk) => this.renderToken(doc, tk, lookup))}
      </section>`)}
      ${this.renderCustom(doc)}
    </div>`;
  }

  private renderPreview(): TemplateResult {
    const views = Array.isArray(this.views) ? this.views : [];
    const override = this.previewOverride;
    return html`<div class="preview-bar">
        <label for="th-preview" class="check">${icon('view')}${t('th.preview')}</label>
        <select id="th-preview" .value=${this.previewView} @change=${(e: Event) => { this.previewView = (e.target as HTMLSelectElement).value; }}>
          <option value="" ?selected=${this.previewView === ''}>${t('th.previewSample')}</option>
          ${views.map((v) => html`<option value=${v.name} ?selected=${this.previewView === v.name}>${v.displayName} (${v.name})</option>`)}
        </select>
        ${this.views === 'refused' ? html`<span class="hint">${t('th.previewNoViews')}</span>` : nothing}
        ${this.previewView ? html`<a class="btn small" href=${editHash(this.previewView)} target="_blank" rel="noopener">${icon('openNew')}${t('th.openView')}</a>` : nothing}
      </div>
      <div class="preview-stage" aria-label=${t('th.previewLabel')} role="region">
        ${this.previewView
          ? html`<or-view-runtime .session=${this.session} .backend=${this.backend} view=${this.previewView} .themeOverride=${override}></or-view-runtime>`
          : html`<or-view-runtime .session=${this.session} .backend=${this.backend} .definition=${this.sample} .services=${this.services} .themeOverride=${override}></or-view-runtime>`}
      </div>`;
  }

  private renderDialog(): unknown {
    const d = this.dialog;
    if (!d) return nothing;
    if (d.kind === 'conflict') {
      return html`<header>${t('dialog.conflict.title')}</header>
        <div class="body"><p>${t('th.conflictText', { user: d.updatedBy, time: d.updatedAt ? new Date(d.updatedAt).toLocaleString() : '?' })}</p>
          <p class="hint">${t('dialog.conflict.hint')}</p></div>
        <footer><button class="btn" @click=${() => this.cancelDialog()}>${t('common.cancel')}</button>
          <button class="btn" data-action="reload" @click=${() => void this.resolveConflict('reload')}>${t('dialog.conflict.reload')}</button>
          <button class="btn danger" data-action="overwrite" autofocus @click=${() => void this.resolveConflict('overwrite')}>${t('dialog.conflict.overwrite')}</button></footer>`;
    }
    if (d.kind === 'leave') {
      const finish = (ok: boolean): void => { this.dialog = undefined; d.resolve(ok); };
      return html`<header>${t('dialog.leave.title')}</header>
        <div class="body"><p>${t('th.leaveText', { name: this.meta?.name ?? '' })}</p></div>
        <footer><button class="btn" autofocus data-action="stay" @click=${() => finish(false)}>${t('b.leaveStay')}</button>
          <button class="btn danger" data-action="discard" @click=${() => { this.discardChanges(); finish(true); }}>${t('b.leaveDiscard')}</button>
          <button class="btn primary" data-action="save-leave" @click=${async () => { this.dialog = undefined; d.resolve(await this.save()); }}>${t('b.leaveSave')}</button></footer>`;
    }
    if (d.kind === 'delete') {
      const name = this.meta?.name ?? '';
      const inUse = d.inUse;
      return html`<header>${t('th.deleteTitle')}</header>
        <div class="body"><p>${t('th.deleteText', { name })}</p>
          ${inUse ? renderInUse(inUse, !!d.confirming, { onNavigate: () => this.cancelDialog() }) : nothing}
          ${d.error ? html`<div class="notice error" role="alert" data-delete-error>${d.error}</div>` : nothing}</div>
        <footer>${inUse
          ? renderInUseFooter({ busy: d.busy, confirming: !!d.confirming, cancel: () => this.cancelDialog(),
            arm: () => { const cur = this.dialog; if (cur?.kind === 'delete') this.dialog = { ...cur, confirming: true }; },
            force: () => void this.deleteTheme(true) })
          : html`<button class="btn" autofocus @click=${() => this.cancelDialog()}>${t('common.cancel')}</button>
            <button class="btn danger" data-action="confirm-delete" ?disabled=${d.busy} @click=${() => void this.deleteTheme(false)}>${icon('delete')}${t('common.delete')}</button>`}</footer>`;
    }
    const cur = (): typeof d => (this.dialog?.kind === 'duplicate' ? this.dialog : d);
    const live_ = d.touched || d.name ? definitionNameProblem(d.name) : undefined;
    const shown = d.error || live_;
    return html`<header>${t('th.duplicateTitle')}</header>
      <div class="body">
        <div class="field"><label for="dup-name">${t('dialog.name')}</label>
          <input id="dup-name" type="text" class="mono" autofocus autocomplete="off" spellcheck="false" .value=${live(d.name)}
            aria-invalid=${shown ? 'true' : 'false'} aria-describedby="dup-hint${shown ? ' dup-err' : ''}"
            @input=${(e: Event) => { this.dialog = { ...cur(), name: (e.target as HTMLInputElement).value, error: '' }; }}>
          <span id="dup-hint" class="hint">${t('views.namePattern')}</span></div>
        <div class="field"><label for="dup-display">${t('th.displayName')}</label>
          <input id="dup-display" type="text" .value=${live(d.displayName)} @input=${(e: Event) => { this.dialog = { ...cur(), displayName: (e.target as HTMLInputElement).value, error: '' }; }}></div>
        ${this.isDirty ? html`<p class="hint">${t('th.duplicateUnsaved')}</p>` : nothing}
        ${shown ? html`<div id="dup-err" class="error-text" role="alert">${shown}</div>` : nothing}
      </div>
      <footer><button class="btn" @click=${() => this.cancelDialog()}>${t('common.cancel')}</button>
        <button class="btn primary" data-action="confirm-duplicate" ?disabled=${d.busy} @click=${() => void this.duplicate()}>${t('th.duplicate')}</button></footer>`;
  }

  override render(): unknown {
    const s = this.loadState;
    if (s.kind === 'notFound' || s.kind === 'error') {
      return html`<div class="pad"><div class="notice error" role="alert">${s.message}</div>
        <div class="row"><a class="btn" href=${themesHash()} @click=${(e: Event) => { e.preventDefault(); this.close(); }}>${icon('back')}${t('th.back')}</a>
        ${s.kind === 'error' ? html`<button class="btn" @click=${() => void this.load()}>${t('common.retry')}</button>` : nothing}</div></div>`;
    }
    const doc = this.doc;
    if (s.kind !== 'ready' || !doc) return html`<div class="pad"><span class="muted" role="status">${t('common.loading')}</span></div>`;
    return html`<div class="frame" @keydown=${(e: KeyboardEvent) => this.onKeyDown(e)}>
        ${this.renderTopBar()}
        <vs-split class="main" storage-key="theme-editor-left" .size=${460} .min=${320} .max=${760} label=${t('th.split')}>
          <div slot="start" class="left">${this.renderLeft(doc)}</div>
          <div slot="end" class="right">${this.renderPreview()}</div>
        </vs-split>
      </div>
      <dialog aria-label=${t('dialog.aria')} @close=${() => this.cancelDialog()} @cancel=${(e: Event) => e.preventDefault()}
        @keydown=${(e: KeyboardEvent) => this.onDialogKey(e)}>${this.renderDialog()}</dialog>`;
  }
}

if (!customElements.get('or-theme-editor')) customElements.define('or-theme-editor', OrThemeEditor);
