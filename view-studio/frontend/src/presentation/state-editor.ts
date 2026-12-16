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
 * `<or-state-editor state="<name>">` (docs/presentation.md, "The state editor"): a lazily loaded chunk (`loadStateEditor` in
 * `src/lazy.ts`) on `#/views/states/<name>`.
 *
 * - Left: display name, description, base type, and the ordered rules (the first match wins). Each rule has its
 *   operator, value(s), label, colours (a tone or custom colours), icon (the studio's icon picker), badge and bold.
 *   Reorder by drag and drop on the handle, by the Move buttons, or with Alt+Up / Alt+Down on the rule's heading.
 *   The server's validator is mirrored in the client: every problem is shown beside its field (the same paths as
 *   the server's, so a refusal of the server lands there too) and blocks Save.
 * - Right: a test field that shows which rule a typed value hits, and a live sample formatted by `evaluateState` as the
 *   built-ins show it: the label with its `[[key]]` tokens resolved through the realm's effective localization in the
 *   locale a run page starts with (`DisplayTexts`), the rule's icon as `value-display` draws it (`stateIcon`), the colours.
 *   The rule headings and the rule list there show a token label resolved, followed by the token itself.
 * - Top bar: back to the list, Delete, undo / redo (Ctrl+Z / Ctrl+Y), Save (Ctrl+S) with the revision; a stale
 *   revision offers Reload or Overwrite.
 *
 * Read-only for users without W. Unsaved changes are guarded and the editor parks itself (key `state:<name>`).
 */
import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from 'lit';
import { live } from 'lit/directives/live.js';
import { styleMap } from 'lit/directives/style-map.js';
import { ApiError, describeError, inUseOf, type InUse, type PresentationApi } from '../core/api.js';
import { apiFor, type Session } from '../core/session.js';
import { runtimeBackendFor, type RuntimeBackend } from '../runtime/backend.js';
import { STATE_BASE_TYPES, STATE_OPS, STATE_TONES, isStateColor, type StateBaseType, type StateOp, type StateTone } from '../core/states.js';
import type { StateDetail } from '../core/types.js';
import { History } from '../builder/model/history.js';
import { presentationParkKey } from '../builder/parking.js';
import { UnsavedGuard } from '../builder/unsaved-guard.js';
import { statesHash } from '../shell/routes.js';
import { LiveAnnouncer, dialogKeyAction } from '../ui/a11y.js';
import { DisplayTexts, hasToken } from '../ui/display-texts.js';
import { iconPicker, iconPickerStyles, stateIcon } from '../ui/icon-picker.js';
import { icon } from '../ui/icons.js';
import { renderInUse, renderInUseFooter } from '../ui/in-use.js';
import { t, type StringKey } from '../ui/i18n.js';
import { usageApiOf } from '../packaging/where-used.js';
import '../ui/split-pane.js';
import { baseStyles } from '../ui/styles.js';
import { presentationEditorStyles } from './editor-styles.js';
import {
  OP_LABELS, RULES_MAX, addDefaultRule, addRule, changeFor, duplicateRule, fromStored, moveRule, removeRule, rulesToWire, setBaseType,
  setStateMeta, setStyleMode, stateProblems, styleMode, testValue, updateRule, type RuleDraft, type RulePatch, type StateCommandResult,
  type StateDoc, type StateProblem, type StyleMode,
} from './state-model.js';

type StateDialog =
  | { kind: 'conflict'; updatedBy: string; updatedAt: string; revision: number }
  | { kind: 'leave'; resolve: (ok: boolean) => void }
  | { kind: 'delete'; busy: boolean; error: string; inUse?: InUse; confirming?: boolean };

const BASE_LABEL: Record<StateBaseType, StringKey> = { NUMBER: 'st.base.NUMBER', STRING: 'st.base.STRING', BOOLEAN: 'st.base.BOOLEAN' };

const isEditable = (target: EventTarget | null | undefined): boolean => target instanceof HTMLElement
  && (target.isContentEditable || ['input', 'textarea', 'select'].includes(target.localName));

export class OrStateEditor extends LitElement {
  static override properties = {
    session: { attribute: false },
    api: { attribute: false },
    backend: { attribute: false },
    state: { type: String },
    leavesHash: { attribute: false },
    loadState: { state: true },
    meta: { state: true },
    doc: { state: true },
    busy: { state: true },
    live: { state: true },
    liveIsError: { state: true },
    dialog: { state: true },
    serverProblems: { state: true },
    selected: { state: true },
    iconOpen: { state: true },
    test: { state: true },
    message: { state: true },
    dropHint: { state: true },
  };

  declare session: Session | undefined;
  declare api: PresentationApi | undefined;
  /** Runtime backend the labels' texts are read from (default: the page wide backend of the session); tests pass a fake. */
  declare backend: RuntimeBackend | undefined;
  /** The definition's name (the route `#/views/states/<name>`). */
  declare state: string;
  declare leavesHash: ((hash: string) => boolean) | undefined;
  declare loadState: { kind: 'idle' | 'loading' | 'ready' | 'error' | 'notFound'; message: string };
  declare meta: StateDetail | undefined;
  declare doc: StateDoc | undefined;
  declare busy: 'save' | undefined;
  declare live: string;
  declare liveIsError: boolean;
  declare dialog: StateDialog | undefined;
  declare serverProblems: StateProblem[];
  /** The rule last worked on (index). */
  declare selected: number;
  /** The rule whose icon grid is open (its key). */
  declare iconOpen: string | undefined;
  /** The test field's text. */
  declare test: string;
  declare message: string;
  declare dropHint: { index: number; position: 'before' | 'after' } | undefined;

  history: History<{ selected: number }, StateDoc> | undefined;
  base: StateDoc | undefined;
  /** The rule being dragged. */
  dragIndex: number | undefined;
  /** Bounding rectangle of an element (drop positions); tests replace it, happy-dom has no layout. */
  rectOf: (element: Element) => { top: number; height: number } = (element) => {
    const r = element.getBoundingClientRect();
    return { top: r.top, height: r.height };
  };
  private overwrite = false;
  private loadSeq = 0;
  private leaveQuestion: Promise<boolean> | undefined;
  private readonly announcer = new LiveAnnouncer((text) => { this.live = text; });
  private readonly texts = new DisplayTexts(() => this.backend ?? (this.session ? runtimeBackendFor(this.session) : undefined), () => this.requestUpdate());
  private readonly unsaved = new UnsavedGuard(this, { key: () => (this.state ? presentationParkKey('state', this.state) : ''), detail: () => ({ state: this.state }) });

  static override styles = [baseStyles, iconPickerStyles, presentationEditorStyles, css`
    .main { flex: 1 1 auto; min-height: 0; }
    .left, .right { height: 100%; min-height: 0; display: flex; flex-direction: column; }
    .scroll { flex: 1 1 auto; overflow: auto; padding: 12px 14px; display: grid; gap: 14px; align-content: start; }
    /* The editor uses the width it has: the form fields side by side, the rules across the whole pane. */
    .meta { display: grid; gap: 10px 16px; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); align-items: start; }
    .meta > .notice, .meta > .error-text { grid-column: 1 / -1; }
    fieldset.base { display: flex; gap: 16px; flex-wrap: wrap; border: 1px solid var(--vs-border); border-radius: 4px; padding: 6px 10px 8px; margin: 0; }
    fieldset.base legend { font-size: 12px; font-weight: 500; padding: 0 4px; }
    ol.rules { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
    li.rule { border: 1px solid var(--vs-border); border-radius: 6px; background: var(--vs-surface); }
    li.rule.selected { border-color: var(--vs-primary); }
    li.rule.hit { box-shadow: 0 0 0 2px var(--vs-primary) inset; }
    li.rule.drop-before { border-top: 3px solid var(--vs-primary); }
    li.rule.drop-after { border-bottom: 3px solid var(--vs-primary); }
    .rule-head { display: flex; gap: 6px; align-items: center; padding: 4px 8px; border-bottom: 1px solid var(--vs-border); }
    .rule-head h3 { font-size: 13px; font-weight: 500; margin: 0; flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; outline: none; padding: 2px 4px; border-radius: 3px; }
    .rule-head h3:focus-visible { outline: 2px solid var(--vs-primary); }
    .rule-head .handle { cursor: grab; display: inline-flex; color: var(--vs-muted); }
    .rule-head .handle svg, .rule-head .btn svg { width: 16px; height: 16px; }
    .rule-head .btn.icon-only { width: 26px; height: 26px; padding: 0; }
    .rule-body { padding: 8px 10px; display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 8px 12px; }
    .rule-body .wide { grid-column: 1 / -1; }
    .colors { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .colors input[type=text] { width: 12ch; font-family: var(--vs-mono); font-size: 12px; }
    .swatch { width: 18px; height: 18px; border-radius: 3px; border: 1px solid var(--vs-border); flex: none; }
    .adds { display: flex; gap: 8px; flex-wrap: wrap; }
    .test { padding: 12px 14px; display: grid; gap: 10px; align-content: start; overflow: auto; }
    .outcome { font-size: 13px; }
    .sample { display: inline-flex; align-items: center; gap: 6px; padding: 10px 14px; border: 1px solid var(--vs-border); border-radius: 6px; font-size: 22px; min-height: 30px; }
    .sample.badge .v { padding: 2px 10px; border-radius: 999px; }
    .sample svg { width: 22px; height: 22px; fill: currentColor; }
    .sample or-icon { --or-icon-width: 22px; --or-icon-height: 22px; }
    .sample .tone-marker { font-weight: 700; }
    .sample .lbl { font-size: 13px; }
    .token { color: var(--vs-muted); font-family: var(--vs-mono); font-size: 0.9em; font-weight: 400; }
    table.rules-summary { border-collapse: collapse; font-size: 12px; }
    table.rules-summary td, table.rules-summary th { padding: 2px 8px 2px 0; text-align: left; border-bottom: 1px solid var(--vs-border); }
    table.rules-summary tr.hit td { font-weight: 600; }
  `];

  constructor() {
    super();
    this.state = '';
    this.loadState = { kind: 'idle', message: '' };
    this.meta = undefined;
    this.doc = undefined;
    this.busy = undefined;
    this.live = '';
    this.liveIsError = false;
    this.dialog = undefined;
    this.serverProblems = [];
    this.selected = 0;
    this.iconOpen = undefined;
    this.test = '';
    this.message = '';
    this.dropHint = undefined;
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
    if ((changed.has('state') || changed.has('session') || changed.has('api')) && this.state && this.session && this.state !== this.meta?.name) void this.load();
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

  async load(): Promise<void> {
    const api = this.client;
    if (!api || !this.state) return;
    const seq = ++this.loadSeq;
    this.loadState = { kind: 'loading', message: '' };
    try {
      const detail = await api.getStateByName(this.state);
      if (seq !== this.loadSeq) return;
      this.open(detail);
      this.loadState = { kind: 'ready', message: '' };
    } catch (e) {
      if (seq !== this.loadSeq) return;
      this.loadState = e instanceof ApiError && e.status === 404
        ? { kind: 'notFound', message: t('st.notFound', { name: this.state }) }
        : { kind: 'error', message: describeError(e) };
    }
  }

  private open(detail: StateDetail): void {
    const doc = fromStored(detail);
    this.meta = detail;
    this.base = doc;
    this.history = new History<{ selected: number }, StateDoc>(doc, { initialLabel: t('st.opened') }, { selected: 0 });
    this.doc = doc;
    this.selected = 0;
    this.serverProblems = [];
    this.message = '';
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Commands

  announce(text: string, error = false): void {
    this.liveIsError = error;
    this.announcer.announce(text);
  }

  apply(r: StateCommandResult & { note?: string }, options: { announce?: boolean; focus?: boolean } = {}): boolean {
    if (r.error) {
      this.message = r.error;
      this.announce(r.error, true);
      return false;
    }
    if (!r.changed || !this.history || !this.canWrite) return false;
    const selected = r.select ?? this.selected;
    this.history.record(r, { selected });
    this.doc = r.document;
    this.selected = Math.max(0, Math.min(selected, r.document.rules.length - 1));
    this.message = '';
    if (options.announce) {
      const where = r.select !== undefined ? t('st.position', { n: r.select + 1, of: r.document.rules.length }) : '';
      this.announce([`${r.label}.`, r.note ?? '', where].filter(Boolean).join(' '));
    } else if (r.note) {
      this.announce(r.note);
    }
    if (options.focus) this.focusRule(this.selected);
    return true;
  }

  focusRule(index: number): void {
    void this.updateComplete.then(() => (this.renderRoot.querySelector(`li.rule[data-index="${index}"] h3`) as HTMLElement | null)?.focus());
  }

  update_(index: number, patch: RulePatch, label?: string): boolean {
    return !!this.doc && this.apply(updateRule(this.doc, index, patch, label));
  }

  addRule(): boolean { return !!this.doc && this.apply(addRule(this.doc), { announce: true, focus: true }); }
  addDefault(): boolean { return !!this.doc && this.apply(addDefaultRule(this.doc), { announce: true, focus: true }); }
  removeRule(i: number): boolean { return !!this.doc && this.apply(removeRule(this.doc, i), { announce: true, focus: true }); }
  duplicateRule(i: number): boolean { return !!this.doc && this.apply(duplicateRule(this.doc, i), { announce: true, focus: true }); }
  moveRule(from: number, to: number, focus = true): boolean { return !!this.doc && this.apply(moveRule(this.doc, from, to), { announce: true, focus }); }
  setBaseType(b: StateBaseType): boolean { return !!this.doc && this.apply(setBaseType(this.doc, b), { announce: true }); }
  setStyleMode(i: number, mode: StyleMode): boolean { return !!this.doc && this.apply(setStyleMode(this.doc, i, mode)); }
  setMeta(patch: Partial<Pick<StateDoc, 'displayName' | 'description'>>): boolean { return !!this.doc && this.apply(setStateMeta(this.doc, patch)); }

  /** Drag and drop (and its tests): moves the dragged rule before or after the target. */
  dropOn(target: number, position: 'before' | 'after', from = this.dragIndex): boolean {
    this.dropHint = undefined;
    this.dragIndex = undefined;
    if (from === undefined || from === target) return false;
    let to = position === 'before' ? target : target + 1;
    if (from < to) to -= 1;
    return this.moveRule(from, to);
  }

  undo(): void {
    const d = this.history?.undo();
    if (!d) return;
    this.doc = d;
    this.selected = Math.min(this.history?.state?.selected ?? this.selected, Math.max(0, d.rules.length - 1));
    this.announce(t('b.undone'));
  }

  redo(): void {
    const d = this.history?.redo();
    if (!d) return;
    this.doc = d;
    this.selected = Math.min(this.history?.state?.selected ?? this.selected, Math.max(0, d.rules.length - 1));
    this.announce(t('b.redone'));
  }

  get problems(): StateProblem[] {
    return this.doc ? [...stateProblems(this.doc), ...this.serverProblems] : [];
  }

  problemOf(path: string): string | undefined {
    return this.problems.find((p) => p.path === path)?.message;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Save, conflicts, delete

  async save(): Promise<boolean> {
    const api = this.client;
    const meta = this.meta;
    const doc = this.doc;
    const base = this.base;
    if (!api || !meta || !doc || !base || !this.history || this.busy || !this.canWrite) return false;
    const errors = stateProblems(doc);
    if (errors.length) {
      this.announce(t('st.saveBlocked', { count: errors.length }), true);
      const m = /^rules\[(\d+)\]/.exec(errors[0]?.path ?? '');
      if (m) this.focusRule(Number(m[1]));
      return false;
    }
    this.busy = 'save';
    try {
      const body = this.overwrite
        ? { revision: meta.revision, displayName: doc.displayName.trim(), description: doc.description, baseType: doc.baseType, rules: rulesToWire(doc) }
        : changeFor(base, doc, meta.revision);
      const saved = await api.updateState(meta.id, body);
      this.overwrite = false;
      this.meta = saved;
      this.base = doc;
      this.history.markSaved(doc);
      this.serverProblems = [];
      this.requestUpdate();
      this.announce(t('st.saved'));
      this.dispatchEvent(new CustomEvent('vs-state-saved', { detail: { state: saved }, bubbles: true, composed: true }));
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
        const latest = await api.getState(this.meta.id);
        this.dialog = { kind: 'conflict', updatedBy: latest.updatedBy ?? '?', updatedAt: latest.updatedAt ?? '', revision: latest.revision };
      } catch (inner) {
        this.announce(describeError(inner), true);
      }
      return;
    }
    if (e instanceof ApiError && (e.status === 400 || e.status === 413)) {
      this.serverProblems = e.details.map((d) => ({ path: d.path, message: d.message }));
      this.announce(t('st.saveRejected', { message: e.details[0] ? `${e.details[0].path}: ${e.details[0].message}` : e.message }), true);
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
        this.open(await api.getState(this.meta.id));
        this.announce(t('st.reloaded'));
      } catch (e) {
        this.announce(describeError(e), true);
      }
      return;
    }
    this.meta = { ...this.meta, revision: d.revision };
    this.overwrite = true;
    await this.save();
  }

  openDelete(): void {
    this.dialog = { kind: 'delete', busy: false, error: '' };
  }

  /**
   * Delete; a definition in use answers 409 `IN_USE` with its views, then "Delete anyway" asks once more
   * and sends `force=true`.
   */
  async deleteState(force = false): Promise<void> {
    const d = this.dialog;
    const api = this.client;
    const meta = this.meta;
    if (d?.kind !== 'delete' || !api || !meta || d.busy) return;
    this.dialog = { ...d, busy: true, error: '' };
    try {
      await (force ? api.deleteState(meta.id, meta.revision, true) : api.deleteState(meta.id, meta.revision));
      this.history?.markSaved();
      this.dialog = undefined;
      this.dispatchEvent(new CustomEvent('vs-state-deleted', { detail: { state: meta.name }, bubbles: true, composed: true }));
      this.close();
    } catch (e) {
      const inUse = inUseOf(e);
      if (inUse) this.dialog = { ...d, busy: false, inUse, confirming: false };
      else this.dialog = { ...d, busy: false, inUse: undefined, confirming: false, error: e instanceof ApiError && e.isStaleRevision ? t('st.deleteStale') : describeError(e) };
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
    if (dialogKeyAction(e) !== 'cancel') return;
    e.preventDefault();
    e.stopPropagation();
    this.cancelDialog();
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

  /** Keys on a rule's heading: Alt+Up / Alt+Down move it; Up / Down go to the previous / next rule; Delete removes. */
  onRuleKey(e: KeyboardEvent, index: number): void {
    const n = this.doc?.rules.length ?? 0;
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      this.moveRule(index, index + (e.key === 'ArrowUp' ? -1 : 1));
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'ArrowUp' && index > 0) { e.preventDefault(); this.selected = index - 1; this.focusRule(index - 1); }
    else if (e.key === 'ArrowDown' && index < n - 1) { e.preventDefault(); this.selected = index + 1; this.focusRule(index + 1); }
    else if (e.key === 'Delete' && this.canWrite) { e.preventDefault(); this.removeRule(index); }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Rendering

  /** A label as the runtime shows it: its `[[key]]` tokens resolved (as written until the texts are read). */
  labelOf(label: string): string {
    return this.texts.resolve(label);
  }

  /** The condition of a rule: "less than 60". */
  ruleCondition(r: RuleDraft): string {
    return r.op === 'default' ? t('st.otherwise')
      : r.op === 'between' ? `${r.value || '?'} ≤ x < ${r.value2 || '?'}`
        : r.op === 'in' ? `${OP_LABELS.in} ${r.value.split(/\r\n|\n|\r/).filter(Boolean).join(', ')}`
          : `${OP_LABELS[r.op]} ${r.value || '?'}`;
  }

  /** A short description of a rule as text (the heading's tooltip): "Rule 1: less than 60 → Low ([[app.low]])". */
  ruleSummary(r: RuleDraft, i: number): string {
    const label = !r.label ? '' : hasToken(r.label) ? `${this.labelOf(r.label)} (${r.label})` : r.label;
    return `${t('st.ruleN', { n: i + 1 })}: ${this.ruleCondition(r)}${label ? ` → ${label}` : ''}`;
  }

  /** A rule's label for the author: resolved, followed by the token in a muted style when it has one. */
  renderLabel(label: string): TemplateResult {
    return hasToken(label) ? html`${this.labelOf(label)} <span class="token" data-token>${label}</span>` : html`${label}`;
  }

  /** The condition and the label of a rule: "less than 60 → Low". */
  renderRuleText(r: RuleDraft): TemplateResult {
    return html`${this.ruleCondition(r)}${r.label ? html` → ${this.renderLabel(r.label)}` : nothing}`;
  }

  private renderTopBar(doc: StateDoc): TemplateResult {
    const h = this.history;
    const w = this.canWrite;
    const errors = stateProblems(doc).length;
    const title = doc.displayName || this.meta?.name || '';
    return html`<div class="topbar">
      <a class="btn" href=${statesHash()} @click=${(e: Event) => { e.preventDefault(); this.close(); }}>${icon('back')}${t('st.back')}</a>
      <div class="title"><h2 title=${title}>${title}</h2><span class="mono muted truncate" title=${this.meta?.name ?? ''}>${this.meta?.name}</span>
        ${this.isDirty ? html`<span class="chip" data-unsaved>${t('studio.unsaved')}</span>` : nothing}</div>
      <span class="spacer"></span>
      ${errors && w ? html`<span id="save-rule" class="error-text save-rule" title=${t('st.saveRule', { count: errors })}>${t('st.saveRule', { count: errors })}</span>` : nothing}
      <span class="live ${this.liveIsError ? 'error' : ''}" role="status" aria-live="polite" aria-atomic="true">${this.live}</span>
      ${w ? html`
        <button class="btn danger" data-action="delete" @click=${() => this.openDelete()}>${icon('delete')}${t('common.delete')}</button>
        <button class="btn icon-only" ?disabled=${!h?.canUndo()} @click=${() => this.undo()} data-action="undo"
          title=${h?.undoLabel() ? t('b.undoWhat', { label: h.undoLabel() ?? '' }) : t('b.undo')} aria-label=${t('b.undo')}>${icon('undo')}</button>
        <button class="btn icon-only" ?disabled=${!h?.canRedo()} @click=${() => this.redo()} data-action="redo"
          title=${h?.redoLabel() ? t('b.redoWhat', { label: h.redoLabel() ?? '' }) : t('b.redo')} aria-label=${t('b.redo')}>${icon('redo')}</button>
        <button class="btn primary" data-action="save" ?disabled=${!!this.busy} title="Ctrl+S" @click=${() => void this.save()}
          aria-describedby=${errors ? 'save-rule' : nothing}>${icon('save')}${this.busy === 'save' ? t('studio.saving') : t('b.save')}</button>` : nothing}
    </div>`;
  }

  private renderMeta(doc: StateDoc): TemplateResult {
    const w = this.canWrite;
    const dn = this.problemOf('displayName');
    const ds = this.problemOf('description');
    return html`<div class="meta">
      ${!w ? html`<div class="notice" role="note">${icon('info')} ${t('st.readOnly')}</div>` : nothing}
      <div class="field"><label for="st-display">${t('th.displayName')}</label>
        <input id="st-display" type="text" .value=${live(doc.displayName)} ?disabled=${!w} aria-invalid=${dn ? 'true' : 'false'}
          aria-describedby=${dn ? 'st-display-err' : nothing} @input=${(e: Event) => this.setMeta({ displayName: (e.target as HTMLInputElement).value })}>
        ${dn ? html`<span id="st-display-err" class="error-text">${dn}</span>` : nothing}</div>
      <div class="field"><label for="st-desc">${t('th.description')}</label>
        <textarea id="st-desc" rows="2" .value=${live(doc.description)} ?disabled=${!w}
          @input=${(e: Event) => this.setMeta({ description: (e.target as HTMLTextAreaElement).value })}></textarea>
        ${ds ? html`<span class="error-text">${ds}</span>` : nothing}</div>
      <fieldset class="base"><legend>${t('st.baseType')}</legend>
        ${STATE_BASE_TYPES.map((b) => html`<label class="check"><input type="radio" name="st-base" value=${b} .checked=${doc.baseType === b} ?disabled=${!w}
          @change=${() => this.setBaseType(b)}>${t(BASE_LABEL[b])}</label>`)}
      </fieldset>
      ${this.message ? html`<div class="error-text" role="alert">${this.message}</div>` : nothing}
      ${this.meta ? html`<vs-where-used kind="state" ref=${this.meta.name} .api=${usageApiOf(this.client)}></vs-where-used>` : nothing}
    </div>`;
  }

  private field(id: string, label: string, control: TemplateResult, problem: string | undefined, cls = '', hint?: string): TemplateResult {
    return html`<div class="field ${cls}"><label for=${id}>${label}</label>${control}
      ${hint ? html`<span class="hint" id="${id}-hint">${hint}</span>` : nothing}
      ${problem ? html`<span class="error-text" id="${id}-err">${problem}</span>` : nothing}</div>`;
  }

  private renderValue(doc: StateDoc, r: RuleDraft, i: number): TemplateResult | typeof nothing {
    if (r.op === 'default') return html`<p class="hint wide">${t('st.otherwiseHint')}</p>`;
    const w = this.canWrite;
    const p = `rules[${i}]`;
    const vErr = this.problemOf(`${p}.value`);
    const id = `r${i}-value`;
    const desc = (has: string | undefined, hint = false): string | typeof nothing => {
      const ids = [hint ? `${id}-hint` : '', has ? `${id}-err` : ''].filter(Boolean).join(' ');
      return ids || nothing;
    };
    if (doc.baseType === 'BOOLEAN') {
      return this.field(id, t('st.value'), html`<select id=${id} .value=${r.value} ?disabled=${!w} aria-invalid=${vErr ? 'true' : 'false'}
        @change=${(e: Event) => this.update_(i, { value: (e.target as HTMLSelectElement).value })}>
        <option value="true" ?selected=${r.value === 'true'}>true</option><option value="false" ?selected=${r.value === 'false'}>false</option></select>`, vErr);
    }
    if (r.op === 'in') {
      return this.field(id, t('st.values'), html`<textarea id=${id} rows="3" .value=${live(r.value)} ?disabled=${!w} aria-invalid=${vErr ? 'true' : 'false'}
        aria-describedby=${desc(vErr, true)} @input=${(e: Event) => this.update_(i, { value: (e.target as HTMLTextAreaElement).value })}></textarea>`, vErr, 'wide', t('st.valuesHint'));
    }
    const value = this.field(id, r.op === 'between' ? t('st.from') : t('st.value'), html`<input id=${id} type="text" inputmode=${doc.baseType === 'NUMBER' ? 'decimal' : nothing}
      .value=${live(r.value)} ?disabled=${!w} aria-invalid=${vErr ? 'true' : 'false'} aria-describedby=${desc(vErr)}
      @input=${(e: Event) => this.update_(i, { value: (e.target as HTMLInputElement).value })}>`, vErr);
    if (r.op !== 'between') return value;
    const v2Err = this.problemOf(`${p}.value2`);
    const id2 = `r${i}-value2`;
    return html`${value}${this.field(id2, t('st.below'), html`<input id=${id2} type="text" inputmode="decimal" .value=${live(r.value2)} ?disabled=${!w}
      aria-invalid=${v2Err ? 'true' : 'false'} aria-describedby=${v2Err ? `${id2}-err` : nothing}
      @input=${(e: Event) => this.update_(i, { value2: (e.target as HTMLInputElement).value })}>`, v2Err)}`;
  }

  private renderColors(r: RuleDraft, i: number): TemplateResult {
    const w = this.canWrite;
    const mode = styleMode(r);
    const p = `rules[${i}].style`;
    const cErr = this.problemOf(`${p}.color`);
    const bErr = this.problemOf(`${p}.background`);
    const swatch = (v: string): TemplateResult => html`<span class="swatch" aria-hidden="true"
      style=${styleMap({ background: isStateColor(v.trim()) ? v.trim() : 'transparent' })}></span>`;
    return html`<fieldset class="field wide" style="border:0;padding:0;margin:0;min-width:0">
      <legend class="label" style="font-weight:500;font-size:13px;padding:0">${t('st.colours')}</legend>
      <div class="colors">
        ${(['none', 'tone', 'custom'] as const).map((m) => html`<label class="check"><input type="radio" name="r${i}-mode" value=${m} .checked=${mode === m}
          ?disabled=${!w} @change=${() => this.setStyleMode(i, m)}>${t(`st.mode.${m}` as 'st.mode.none')}</label>`)}
      </div>
      ${mode === 'tone' ? html`<div class="colors"><label for="r${i}-tone" class="sr-only">${t('st.tone')}</label>
        <select id="r${i}-tone" .value=${r.tone} ?disabled=${!w} @change=${(e: Event) => this.update_(i, { tone: (e.target as HTMLSelectElement).value as StateTone })}>
          ${STATE_TONES.map((tone) => html`<option value=${tone} ?selected=${r.tone === tone}>${t(`st.tone.${tone}` as 'st.tone.good')}</option>`)}</select></div>` : nothing}
      ${mode === 'custom' ? html`<div class="colors">
        <label for="r${i}-color">${t('st.textColour')}</label>${swatch(r.color)}
        <input id="r${i}-color" type="text" spellcheck="false" .value=${live(r.color)} ?disabled=${!w} aria-invalid=${cErr ? 'true' : 'false'}
          aria-describedby=${cErr ? `r${i}-color-err` : nothing} @input=${(e: Event) => this.update_(i, { color: (e.target as HTMLInputElement).value })}>
        <label for="r${i}-bg">${t('st.background')}</label>${swatch(r.background)}
        <input id="r${i}-bg" type="text" spellcheck="false" .value=${live(r.background)} ?disabled=${!w} aria-invalid=${bErr ? 'true' : 'false'}
          aria-describedby=${bErr ? `r${i}-bg-err` : nothing} @input=${(e: Event) => this.update_(i, { background: (e.target as HTMLInputElement).value })}>
      </div>
      ${cErr ? html`<span class="error-text" id="r${i}-color-err">${t('st.textColour')}: ${cErr}</span>` : nothing}
      ${bErr ? html`<span class="error-text" id="r${i}-bg-err">${t('st.background')}: ${bErr}</span>` : nothing}` : nothing}
    </fieldset>`;
  }

  private renderRule(doc: StateDoc, r: RuleDraft, i: number, hit: number): TemplateResult {
    const w = this.canWrite;
    const n = doc.rules.length;
    const p = `rules[${i}]`;
    const opErr = this.problemOf(`${p}.op`);
    const lErr = this.problemOf(`${p}.label`);
    const iErr = this.problemOf(`${p}.style.icon`);
    const ops = STATE_OPS[doc.baseType];
    const drop = this.dropHint?.index === i ? `drop-${this.dropHint.position}` : '';
    const summary = this.ruleSummary(r, i);
    const tool = (action: string, label: string, ic: 'up' | 'down' | 'duplicate' | 'delete', run: () => void, disabled = false): TemplateResult =>
      html`<button class="btn icon-only small" data-action=${action} title=${label} aria-label=${`${label}: ${t('st.ruleN', { n: i + 1 })}`} ?disabled=${!w || disabled} @click=${run}>${icon(ic)}</button>`;
    return html`<li class="rule ${this.selected === i ? 'selected' : ''} ${hit === i ? 'hit' : ''} ${drop}" data-index=${i} data-key=${r.key}
        @focusin=${() => { if (this.selected !== i) this.selected = i; }}
        @dragover=${(e: DragEvent) => {
          if (this.dragIndex === undefined) return;
          e.preventDefault();
          const rect = this.rectOf(e.currentTarget as Element);
          const position = e.clientY - rect.top < rect.height / 2 ? 'before' : 'after';
          if (this.dropHint?.index !== i || this.dropHint.position !== position) this.dropHint = { index: i, position };
        }}
        @dragleave=${(e: DragEvent) => { if (this.dropHint?.index === i && !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) this.dropHint = undefined; }}
        @drop=${(e: DragEvent) => {
          e.preventDefault();
          const rect = this.rectOf(e.currentTarget as Element);
          this.dropOn(i, e.clientY - rect.top < rect.height / 2 ? 'before' : 'after');
        }}>
      <div class="rule-head">
        ${w ? html`<span class="handle" draggable="true" title=${t('st.drag')} aria-hidden="true"
          @dragstart=${(e: DragEvent) => { this.dragIndex = i; e.dataTransfer?.setData('text/plain', String(i)); if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'; }}
          @dragend=${() => { this.dragIndex = undefined; this.dropHint = undefined; }}>${icon('drag')}</span>` : nothing}
        <h3 tabindex="0" title=${summary} aria-describedby="st-rule-keys" @keydown=${(e: KeyboardEvent) => this.onRuleKey(e, i)}>${t('st.ruleN', { n: i + 1 })}: ${this.renderRuleText(r)}</h3>
        ${hit === i ? html`<span class="chip" data-hit>${t('st.matches')}</span>` : nothing}
        ${tool('up', t('st.moveUp'), 'up', () => this.moveRule(i, i - 1, false), i === 0)}
        ${tool('down', t('st.moveDown'), 'down', () => this.moveRule(i, i + 1, false), i === n - 1)}
        ${tool('duplicate', t('st.duplicateRule'), 'duplicate', () => this.duplicateRule(i), r.op === 'default')}
        ${tool('remove', t('st.removeRule'), 'delete', () => this.removeRule(i))}
      </div>
      <div class="rule-body">
        ${this.field(`r${i}-op`, t('st.operator'), html`<select id="r${i}-op" .value=${r.op} ?disabled=${!w} aria-invalid=${opErr ? 'true' : 'false'}
          aria-describedby=${opErr ? `r${i}-op-err` : nothing} @change=${(e: Event) => this.update_(i, { op: (e.target as HTMLSelectElement).value as StateOp }, t('st.changeOperator'))}>
          ${ops.includes(r.op) ? nothing : html`<option value=${r.op} selected>${OP_LABELS[r.op]}</option>`}
          ${ops.map((op) => html`<option value=${op} ?selected=${r.op === op}>${OP_LABELS[op]}</option>`)}</select>`, opErr)}
        ${this.renderValue(doc, r, i)}
        ${doc.baseType === 'STRING' && r.op !== 'default' ? html`<label class="check"><input type="checkbox" .checked=${r.ignoreCase} ?disabled=${!w}
          @change=${(e: Event) => this.update_(i, { ignoreCase: (e.target as HTMLInputElement).checked })}>${t('st.ignoreCase')}</label>` : nothing}
        ${this.field(`r${i}-label`, t('st.label'), html`<input id="r${i}-label" type="text" .value=${live(r.label)} ?disabled=${!w}
          aria-invalid=${lErr ? 'true' : 'false'} aria-describedby="r${i}-label-hint${lErr ? ` r${i}-label-err` : ''}"
          @input=${(e: Event) => this.update_(i, { label: (e.target as HTMLInputElement).value })}>`, lErr, '', t('st.labelHint'))}
        ${this.renderColors(r, i)}
        <div class="field wide"><label for="r${i}-icon">${t('st.icon')}</label>
          ${iconPicker({
            id: `r${i}-icon`, value: r.icon, open: this.iconOpen === r.key, disabled: !w, usage: 'state', ...(iErr ? { error: iErr } : {}),
            onInput: (v) => this.update_(i, { icon: v }), onPick: (v) => { this.update_(i, { icon: v }); this.iconOpen = undefined; },
            onToggle: (open) => { this.iconOpen = open ? r.key : undefined; },
          })}</div>
        <div class="row wide">
          <label class="check"><input type="checkbox" .checked=${r.badge} ?disabled=${!w} @change=${(e: Event) => this.update_(i, { badge: (e.target as HTMLInputElement).checked })}>${t('st.badge')}</label>
          <label class="check"><input type="checkbox" .checked=${r.bold} ?disabled=${!w} @change=${(e: Event) => this.update_(i, { bold: (e.target as HTMLInputElement).checked })}>${t('st.bold')}</label>
        </div>
      </div>
    </li>`;
  }

  private renderRules(doc: StateDoc, hit: number): TemplateResult {
    const w = this.canWrite;
    const rulesErr = this.problemOf('rules');
    const hasDefault = doc.rules.some((r) => r.op === 'default');
    return html`<section aria-labelledby="st-rules-h" style="display:grid;gap:8px">
      <h3 id="st-rules-h" style="font-size:14px;font-weight:500;margin:0">${t('st.rules')}</h3>
      <span class="hint" id="st-rule-keys">${t('st.rulesHint')}</span>
      ${rulesErr ? html`<span class="error-text" role="alert">${rulesErr}</span>` : nothing}
      ${doc.rules.length === 0 ? html`<p class="hint">${t('st.noRules')}</p>` : nothing}
      <ol class="rules" aria-label=${t('st.rules')}>${doc.rules.map((r, i) => this.renderRule(doc, r, i, hit))}</ol>
      ${w ? html`<div class="adds">
        <button class="btn small" data-action="add-rule" ?disabled=${doc.rules.length >= RULES_MAX} @click=${() => this.addRule()}>${icon('add')}${t('st.addRule')}</button>
        ${hasDefault ? nothing : html`<button class="btn small" data-action="add-default" @click=${() => this.addDefault()}>${icon('add')}${t('st.addOtherwise')}</button>`}
      </div>` : nothing}
    </section>`;
  }

  private renderTest(doc: StateDoc): TemplateResult {
    const out = testValue(doc, this.test);
    const r = out.result;
    const value = this.test === '' ? '–' : this.test;
    const style = r ? styleMap({
      color: r.color ?? null,
      ...(r.badge ? {} : { background: r.background ?? null }),
      'font-weight': r.bold ? '700' : null,
    }) : nothing;
    const vStyle = r?.badge ? styleMap({ background: r.background ?? null }) : nothing;
    const label = r?.label ? this.labelOf(r.label) : '';
    return html`<div class="test">
      <h3 style="font-size:14px;font-weight:500;margin:0">${t('st.test')}</h3>
      <div class="field"><label for="st-test">${t('st.testValue')}</label>
        ${doc.baseType === 'BOOLEAN'
          ? html`<select id="st-test" .value=${this.test} @change=${(e: Event) => { this.test = (e.target as HTMLSelectElement).value; }}>
              <option value="" ?selected=${this.test === ''}>${t('st.noValue')}</option><option value="true" ?selected=${this.test === 'true'}>true</option>
              <option value="false" ?selected=${this.test === 'false'}>false</option></select>`
          : html`<input id="st-test" type="text" inputmode=${doc.baseType === 'NUMBER' ? 'decimal' : nothing} .value=${live(this.test)}
              aria-describedby="st-outcome" @input=${(e: Event) => { this.test = (e.target as HTMLInputElement).value; }}>`}
      </div>
      <div id="st-outcome" class="outcome" role="status" aria-live="polite" data-outcome>
        ${out.rule >= 0 ? t('st.hit', { n: out.rule + 1, label: label || t('st.noLabel') }) : t('st.noHit')}
        ${out.note ? html`<div class="hint">${out.note}</div>` : nothing}
      </div>
      <div><span class="hint">${t('st.sample')}</span></div>
      <div class="sample ${r?.badge ? 'badge' : ''}" style=${style} data-sample title=${label}>
        ${r ? stateIcon(r.icon, r.tone) : nothing}
        <span class="v" style=${vStyle}>${value}</span>
        ${label ? html`<span class="lbl">${label}</span>` : nothing}
      </div>
      <table class="rules-summary"><caption class="sr-only">${t('st.rules')}</caption><tbody>
        ${doc.rules.map((rule, i) => html`<tr class=${out.rule === i ? 'hit' : ''}><td>${i + 1}</td><td>${this.renderRuleText(rule)}</td>
          <td>${out.rule === i ? t('st.matches') : ''}</td></tr>`)}
      </tbody></table>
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
        <div class="body"><p>${t('st.leaveText', { name: this.meta?.name ?? '' })}</p></div>
        <footer><button class="btn" autofocus data-action="stay" @click=${() => finish(false)}>${t('b.leaveStay')}</button>
          <button class="btn danger" data-action="discard" @click=${() => { this.discardChanges(); finish(true); }}>${t('b.leaveDiscard')}</button>
          <button class="btn primary" data-action="save-leave" @click=${async () => { this.dialog = undefined; d.resolve(await this.save()); }}>${t('b.leaveSave')}</button></footer>`;
    }
    const inUse = d.inUse;
    return html`<header>${t('st.deleteTitle')}</header>
      <div class="body"><p>${t('st.deleteText', { name: this.meta?.name ?? '' })}</p>
        ${inUse ? renderInUse(inUse, !!d.confirming, { onNavigate: () => this.cancelDialog() }) : nothing}
        ${d.error ? html`<div class="notice error" role="alert" data-delete-error>${d.error}</div>` : nothing}</div>
      <footer>${inUse
        ? renderInUseFooter({ busy: d.busy, confirming: !!d.confirming, cancel: () => this.cancelDialog(),
          arm: () => { const cur = this.dialog; if (cur?.kind === 'delete') this.dialog = { ...cur, confirming: true }; },
          force: () => void this.deleteState(true) })
        : html`<button class="btn" autofocus @click=${() => this.cancelDialog()}>${t('common.cancel')}</button>
        <button class="btn danger" data-action="confirm-delete" ?disabled=${d.busy} @click=${() => void this.deleteState()}>${icon('delete')}${t('common.delete')}</button>`}</footer>`;
  }

  override render(): unknown {
    const s = this.loadState;
    if (s.kind === 'notFound' || s.kind === 'error') {
      return html`<div class="pad"><div class="notice error" role="alert">${s.message}</div>
        <div class="row"><a class="btn" href=${statesHash()} @click=${(e: Event) => { e.preventDefault(); this.close(); }}>${icon('back')}${t('st.back')}</a>
        ${s.kind === 'error' ? html`<button class="btn" @click=${() => void this.load()}>${t('common.retry')}</button>` : nothing}</div></div>`;
    }
    const doc = this.doc;
    if (s.kind !== 'ready' || !doc) return html`<div class="pad"><span class="muted" role="status">${t('common.loading')}</span></div>`;
    const hit = testValue(doc, this.test).rule;
    return html`<div class="frame" @keydown=${(e: KeyboardEvent) => this.onKeyDown(e)}>
        ${this.renderTopBar(doc)}
        <vs-split class="main" storage-key="state-editor-right" .size=${340} .min=${260} .max=${560} size-end label=${t('st.split')}>
          <div slot="start" class="left"><div class="scroll">${this.renderMeta(doc)}${this.renderRules(doc, this.test === '' && !doc.rules.some((r) => r.op === 'default') ? -1 : hit)}</div></div>
          <div slot="end" class="right">${this.renderTest(doc)}</div>
        </vs-split>
      </div>
      <dialog aria-label=${t('dialog.aria')} @close=${() => this.cancelDialog()} @cancel=${(e: Event) => e.preventDefault()}
        @keydown=${(e: KeyboardEvent) => this.onDialogKey(e)}>${this.renderDialog()}</dialog>`;
  }
}

if (!customElements.get('or-state-editor')) customElements.define('or-state-editor', OrStateEditor);
