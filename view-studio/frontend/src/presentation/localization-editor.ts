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
 * `<or-localization-editor>` (docs/presentation.md, "The localization editor"): the Localization tab of the views page, a lazily loaded chunk
 * (`loadLocalizationEditor` in `src/lazy.ts`) on `#/views/localization`.
 *
 * A grid with one row per key and the columns Select, Key, Context, `default` and one per language. The rows are
 * virtualised (a fixed row height; only the rows in view are in the DOM, so 5000 keys stay fluent). The grid follows
 * the ARIA grid pattern with one focusable cell (roving tab index): arrow keys, Home / End (Ctrl: first / last row),
 * Page Up / Down; Enter or F2 edits, typing starts an edit with that character, Enter commits and moves down, Tab
 * commits and moves right (Shift+Tab left), Escape cancels, Alt+Enter inserts a line break; Delete clears a cell;
 * Space on the select column (Shift+Space anywhere) selects the row, Ctrl+A selects every row shown.
 *
 * `system` texts are read-only: they show greyed as placeholders where no realm text exists (in a language column the
 * translation of the system text when View Studio ships one, as the runtime shows it), and as rows of their own with
 * "Show system keys" (typing a text into such a row overrides the system text for that layer). Changes stay in
 * the browser until Save, which sends one `PATCH` per changed layer; a stale revision reads that layer again and keeps
 * the user's unsaved cells (still marked) on top of it. Adding a language takes effect with the next Save; removing
 * one asks and deletes it at once. Import (JSON of one language, CSV of all) shows a summary before it changes the
 * grid; export downloads what the grid shows (unsaved cells included).
 *
 * Read-only for users without W: no editing, export only. Unsaved changes are guarded and the editor parks itself
 * like the menu editor (key `localization`).
 */
import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from 'lit';
import { live } from 'lit/directives/live.js';
import { ApiError, describeError, type PresentationApi } from '../core/api.js';
import { apiFor, type Session } from '../core/session.js';
import type { LocaleDetail } from '../core/types.js';
import { presentationParkKey } from '../builder/parking.js';
import { UnsavedGuard } from '../builder/unsaved-guard.js';
import { LiveAnnouncer, dialogKeyAction } from '../ui/a11y.js';
import { icon } from '../ui/icons.js';
import { t } from '../ui/i18n.js';
import { usageApiOf } from '../packaging/where-used.js';
import { baseStyles } from '../ui/styles.js';
import { writeCsv } from './csv.js';
import { presentationEditorStyles } from './editor-styles.js';
import {
  DEFAULT_LOCALE, LOCALE_PATTERN, SYSTEM_LOCALE, addKey, addLocale, cellValue, changedLocales, contextOf, contextProblem, createState, csvRecords,
  deleteKeys, dropLocale, fallbackOf, flatMap, gridRows, isCellDirty, isContextDirty, isDirty, keyProblem, localeIdProblem,
  localeSuggestions, normalizeTokenMap, patchFor, realmKeys, rebaseLocale, renameKey, saveProblems, savedLocale, setCell,
  setContext, valueProblem, type GridFilter, type GridRow, type LayerBase, type LocalizationState, type TokenMap,
} from './localization-model.js';
import { applyImport, isEmptyPlan, planCsvImport, planJsonImport, planSummary, type ImportPlan } from './localization-import.js';

/** Height of a grid row in pixels (the virtualisation relies on it). */
export const ROW_HEIGHT = 32;
/** Rows rendered above and below the visible ones. */
const OVERSCAN = 8;
/** Rows rendered when the viewport height is unknown (no layout, first paint). */
const FALLBACK_ROWS = 30;
/** Fixed columns before the locale columns: select, key, context. */
const FIXED_COLS = 3;

type LoadState = { kind: 'idle' | 'loading' | 'ready' | 'error'; message: string };

type LocDialog =
  | { kind: 'add-locale'; id: string; touched: boolean }
  | { kind: 'remove-locale'; locale: string; busy: boolean; error: string }
  | { kind: 'add-key'; key: string; value: string; context: string; touched: boolean }
  | { kind: 'delete-keys'; keys: string[] }
  | { kind: 'import'; format: 'csv' | 'json'; locale: string; fileName: string; plan?: ImportPlan; error: string }
  | { kind: 'export'; format: 'csv' | 'json'; locale: string }
  | { kind: 'leave'; resolve: (ok: boolean) => void }
  | { kind: 'usage'; key: string };

interface Cell { row: number; col: number }

const isPrintable = (e: KeyboardEvent): boolean => e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;

export class OrLocalizationEditor extends LitElement {
  static override properties = {
    session: { attribute: false },
    api: { attribute: false },
    leavesHash: { attribute: false },
    loadState: { state: true },
    data: { state: true },
    filter: { state: true },
    active: { state: true },
    editing: { state: true },
    selected: { state: true },
    busy: { state: true },
    live: { state: true },
    liveIsError: { state: true },
    dialog: { state: true },
    scrollTop: { state: true },
    viewport: { state: true },
    cellMessage: { state: true },
    notice: { state: true },
    staleLocales: { state: true },
  };

  declare session: Session | undefined;
  /** API client (default: from the session); tests pass a fake. */
  declare api: PresentationApi | undefined;
  declare leavesHash: ((hash: string) => boolean) | undefined;
  declare loadState: LoadState;
  declare data: LocalizationState | undefined;
  declare filter: GridFilter;
  /** The focusable cell (row index into the filtered rows, column index). */
  declare active: Cell;
  declare editing: { row: number; col: number; key: string; text: string; error: string } | undefined;
  /** Selected keys (multi-select for delete). */
  declare selected: Set<string>;
  declare busy: 'save' | undefined;
  declare live: string;
  declare liveIsError: boolean;
  declare dialog: LocDialog | undefined;
  declare scrollTop: number;
  declare viewport: number;
  /** The fixed message line under the toolbar (an edit's problem, a refused command). */
  declare cellMessage: { text: string; error: boolean };
  /** A notice above the grid (save results, stale layers). */
  declare notice: { text: string; kind: 'error' | 'warn' | 'info'; details: string[] } | undefined;
  /** Layers that were reloaded after a stale answer (their unsaved cells are kept). */
  declare staleLocales: string[];

  /** Downloads a file (export); tests replace it. */
  download: (name: string, text: string, mime: string) => void = (name, text, mime) => {
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  private loadSeq = 0;
  private leaveQuestion: Promise<boolean> | undefined;
  private rowsCache: { data: LocalizationState | undefined; filter: GridFilter; rows: GridRow[] } | undefined;
  private resizeObserver: ResizeObserver | undefined;
  private readonly announcer = new LiveAnnouncer((text) => { this.live = text; });
  private readonly unsaved = new UnsavedGuard(this, { key: () => presentationParkKey('localization'), detail: () => ({ editor: 'localization' }) });

  static override styles = [baseStyles, presentationEditorStyles, css`
    .bar2 { display: flex; gap: 6px; align-items: center; padding: 6px 12px; border-bottom: 1px solid var(--vs-border); background: var(--vs-surface); flex-wrap: wrap; }
    .bar2 input[type=search] { width: min(260px, 36vw); }
    .bar2 .spacer { flex: 1; }
    .cell-message { min-height: 20px; padding: 2px 12px; font-size: 12px; color: var(--vs-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .cell-message.error { color: var(--vs-error); }
    .notices { padding: 0 12px; display: grid; gap: 6px; }
    .notices .notice { margin: 6px 0 0; }
    .grid-wrap { flex: 1 1 auto; min-height: 0; position: relative; margin: 6px 12px 12px; border: 1px solid var(--vs-border); border-radius: 4px; background: var(--vs-surface); }
    .scroller { position: absolute; inset: 0; overflow: auto; }
    [role=grid] { min-width: max-content; outline: none; }
    .hrow, .grow { display: grid; grid-template-columns: var(--cols); }
    .hrow { position: sticky; top: 0; z-index: 2; background: var(--vs-bg); border-bottom: 1px solid var(--vs-border); }
    .grow { height: ${ROW_HEIGHT}px; border-bottom: 1px solid var(--vs-border); box-sizing: border-box; }
    .grow.sel { background: var(--vs-selected); }
    .grow.system { background: repeating-linear-gradient(135deg, transparent 0 6px, rgba(0,0,0,.025) 6px 12px); }
    [role=columnheader] { display: flex; align-items: center; gap: 4px; padding: 0 8px; height: ${ROW_HEIGHT}px; font-weight: 500; font-size: 13px; min-width: 0; box-sizing: border-box; border-right: 1px solid var(--vs-border); }
    [role=columnheader] .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1 1 auto; }
    [role=columnheader] .btn.icon-only { width: 22px; height: 22px; padding: 0; }
    [role=gridcell] { display: flex; align-items: center; padding: 0 8px; min-width: 0; font-size: 13px; box-sizing: border-box; border-right: 1px solid var(--vs-border);
      outline: none; position: relative; cursor: cell; }
    [role=gridcell]:focus-visible, [role=gridcell].active:focus-within { box-shadow: inset 0 0 0 2px var(--vs-primary); }
    [role=gridcell] .text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1 1 auto; }
    [role=gridcell] .ph { color: var(--vs-muted); font-style: italic; }
    [role=gridcell].ro { cursor: default; }
    [role=gridcell].key .text { font-family: var(--vs-mono); font-size: 12px; }
    [role=gridcell].dirty::before { content: ''; position: absolute; left: 0; top: 3px; bottom: 3px; width: 3px; background: var(--vs-warn); border-radius: 2px; }
    [role=gridcell] textarea { position: absolute; inset: 1px; width: calc(100% - 2px); height: calc(100% - 2px); box-sizing: border-box; resize: none;
      font: inherit; padding: 6px 7px; border: 2px solid var(--vs-primary); border-radius: 0; z-index: 3; background: var(--vs-surface); color: var(--vs-text); }
    [role=gridcell] textarea[aria-invalid=true] { border-color: var(--vs-error); }
    [role=gridcell].sel-col { justify-content: center; cursor: default; }
    .chip.sys { font-size: 10px; padding: 0 4px; }
    .empty { padding: 20px; display: grid; gap: 8px; justify-items: start; color: var(--vs-muted); }
    .spacer-row { pointer-events: none; }
    .suggest { display: flex; flex-wrap: wrap; gap: 4px; }
    .file-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  `];

  constructor() {
    super();
    this.loadState = { kind: 'idle', message: '' };
    this.data = undefined;
    this.filter = { text: '', showSystem: false };
    this.active = { row: 0, col: 1 };
    this.editing = undefined;
    this.selected = new Set();
    this.busy = undefined;
    this.live = '';
    this.liveIsError = false;
    this.dialog = undefined;
    this.scrollTop = 0;
    this.viewport = 0;
    this.cellMessage = { text: '', error: false };
    this.notice = undefined;
    this.staleLocales = [];
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Lifecycle

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsaved.connect();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsaved.disconnect();
    this.announcer.dispose();
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if ((changed.has('session') || changed.has('api')) && this.session && !this.data && this.loadState.kind !== 'loading') void this.load();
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
    if (changed.has('editing') && this.editing && changed.get('editing') === undefined) {
      const box = this.renderRoot.querySelector('[role=gridcell] textarea') as HTMLTextAreaElement | null;
      if (box) {
        box.focus();
        const end = box.value.length;
        box.setSelectionRange?.(end, end);
      }
    }
    const scroller = this.scroller;
    if (scroller && !this.resizeObserver && typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => { this.viewport = scroller.clientHeight; });
      this.resizeObserver.observe(scroller);
    }
  }

  get client(): PresentationApi | undefined {
    return this.api ?? (this.session ? apiFor(this.session) : undefined);
  }

  get canWrite(): boolean {
    return this.session?.can.writeViews === true;
  }

  get isDirty(): boolean {
    return !!this.data && isDirty(this.data);
  }

  get leavePending(): boolean {
    return this.unsaved.pending;
  }

  get scroller(): HTMLElement | null {
    return this.renderRoot.querySelector('.scroller');
  }

  /** The filtered rows (cached per state and filter). */
  get rows(): GridRow[] {
    const c = this.rowsCache;
    if (c && c.data === this.data && c.filter === this.filter) return c.rows;
    const rows = this.data ? gridRows(this.data, this.filter) : [];
    this.rowsCache = { data: this.data, filter: this.filter, rows };
    return rows;
  }

  /** The locale of a column, or undefined for the fixed columns. */
  localeOf(col: number): string | undefined {
    return this.data?.locales[col - FIXED_COLS];
  }

  get colCount(): number {
    return FIXED_COLS + (this.data?.locales.length ?? 1);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Loading

  /** Reads the list of locales, then `system` and every writable layer in parallel. */
  async load(): Promise<void> {
    const api = this.client;
    if (!api) return;
    const seq = ++this.loadSeq;
    this.loadState = { kind: 'loading', message: '' };
    try {
      const list = await api.listLocalizations();
      const ids = list.locales.map((l) => l.locale).filter((l) => l !== SYSTEM_LOCALE);
      if (!ids.includes(DEFAULT_LOCALE)) ids.unshift(DEFAULT_LOCALE);
      const [{ system, translations }, ...layers] = await Promise.all([
        api.getLocale(SYSTEM_LOCALE).catch(() => ({ locale: SYSTEM_LOCALE, revision: 0, readOnly: true, tokens: {} }) as LocaleDetail)
          .then(async (system) => ({ system, translations: await this.loadSystemTranslations(api, system) })),
        ...ids.map((id) => api.getLocale(id).then((d) => layerOf(d), (e: unknown) => {
          if (e instanceof ApiError && e.status === 404) return { locale: id, revision: 0, exists: false, tokens: {} } as LayerBase;
          throw e;
        })),
      ]);
      if (seq !== this.loadSeq) return;
      this.data = createState(normalizeTokenMap(system.tokens), layers, translations);
      this.selected = new Set();
      this.staleLocales = [];
      this.active = { row: 0, col: 1 };
      this.loadState = { kind: 'ready', message: '' };
    } catch (e) {
      if (seq !== this.loadSeq) return;
      this.loadState = { kind: 'error', message: describeError(e) };
    }
  }

  /**
   * The system texts of every language with a shipped translation (`translations` of the system table), so a
   * placeholder shows what the runtime shows in that language. A language that cannot be read keeps the English texts.
   */
  private async loadSystemTranslations(api: PresentationApi, system: LocaleDetail): Promise<Record<string, TokenMap>> {
    const languages = (system.translations ?? []).filter((l) => typeof l === 'string' && LOCALE_PATTERN.test(l));
    const read = await Promise.all(languages.map((l) => api.getSystemTexts(l).then((d) => [l, normalizeTokenMap(d.tokens)] as const, () => undefined)));
    const out: Record<string, TokenMap> = {};
    for (const r of read) if (r) out[r[0]] = r[1];
    return out;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Commands

  announce(text: string, error = false): void {
    this.liveIsError = error;
    this.announcer.announce(text);
  }

  private say(text: string, error = false): void {
    this.cellMessage = { text, error };
    if (text) this.announce(text, error);
  }

  private commit(next: LocalizationState): boolean {
    if (!this.data || next === this.data) return false;
    this.data = next;
    return true;
  }

  /** Whether a cell can be edited (W; never the select column; key and context not for system rows). */
  isEditable(row: GridRow | undefined, col: number): boolean {
    if (!this.canWrite || !row || col === 0) return false;
    if (row.kind === 'system' && col < FIXED_COLS) return false;
    return true;
  }

  /** The text a cell shows in the editor (empty for a cell without text). */
  cellText(row: GridRow, col: number): string {
    const d = this.data;
    if (!d) return '';
    if (col === 1) return row.key;
    if (col === 2) return contextOf(d, row.key);
    const locale = this.localeOf(col);
    return locale ? cellValue(d, locale, row.key) ?? '' : '';
  }

  startEdit(initial?: string): void {
    const rows = this.rows;
    const { row, col } = this.active;
    const r = rows[row];
    if (!this.isEditable(r, col) || !r) {
      if (r && col > 0) this.say(this.canWrite ? t('loc.readOnlyCell') : t('loc.readOnly'), false);
      return;
    }
    this.editing = { row, col, key: r.key, text: initial ?? this.cellText(r, col), error: '' };
    this.cellMessage = { text: col === 1 ? t('loc.renameHint') : t('loc.editHint'), error: false };
  }

  /** Commits the edit; false (and the edit stays open) when the text is refused. */
  commitEdit(): boolean {
    const e = this.editing;
    const d = this.data;
    if (!e || !d) return true;
    const text = e.text;
    if (e.col === 1) {
      const key = text.trim();
      if (key !== e.key) {
        const problem = keyProblem(key, realmKeys(d), e.key);
        if (problem) { this.editing = { ...e, error: problem }; this.say(problem, true); return false; }
        this.commit(renameKey(d, e.key, key));
        this.selected = new Set([...this.selected].map((k) => (k === e.key ? key : k)));
        this.announce(t('loc.renamed', { from: e.key, to: key }));
        // Keep the focus on the renamed key's row.
        const at = this.rows.findIndex((r) => r.key === key);
        if (at >= 0) this.active = { row: at, col: e.col };
      }
    } else if (e.col === 2) {
      const problem = contextProblem(text);
      if (problem) { this.editing = { ...e, error: problem }; this.say(problem, true); return false; }
      this.commit(setContext(d, e.key, text));
    } else {
      const locale = this.localeOf(e.col);
      if (!locale) return true;
      const problem = valueProblem(text);
      if (problem) { this.editing = { ...e, error: problem }; this.say(problem, true); return false; }
      // An empty cell has no text: the runtime falls back (default, then system).
      this.commit(setCell(d, locale, e.key, text === '' ? undefined : text));
    }
    this.editing = undefined;
    this.cellMessage = { text: '', error: false };
    return true;
  }

  cancelEdit(): void {
    this.editing = undefined;
    this.cellMessage = { text: '', error: false };
    this.focusActive();
  }

  /** Delete on a cell: removes the layer's text (value cells) or the context. */
  clearCell(): void {
    const d = this.data;
    const r = this.rows[this.active.row];
    const col = this.active.col;
    if (!d || !r || !this.isEditable(r, col) || col === 1) return;
    if (col === 2) this.commit(setContext(d, r.key, ''));
    else {
      const locale = this.localeOf(col);
      if (locale && this.commit(setCell(d, locale, r.key, undefined))) this.announce(t('loc.cleared', { key: r.key, locale }));
    }
  }

  toggleRow(key: string): void {
    const next = new Set(this.selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.selected = next;
    this.announce(t(next.has(key) ? 'loc.rowSelected' : 'loc.rowUnselected', { key, count: next.size }));
  }

  selectAllShown(): void {
    const keys = this.rows.filter((r) => r.kind === 'realm').map((r) => r.key);
    const all = keys.length > 0 && keys.every((k) => this.selected.has(k));
    this.selected = all ? new Set() : new Set(keys);
    this.announce(t('loc.selectedCount', { count: this.selected.size }));
  }

  setFilter(patch: Partial<GridFilter>): void {
    if (this.editing && !this.commitEdit()) return;
    this.filter = { ...this.filter, ...patch };
    this.active = { row: 0, col: Math.min(this.active.col, this.colCount - 1) };
    this.scrollTop = 0;
    const s = this.scroller;
    if (s) s.scrollTop = 0;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Keyboard and focus

  /** Moves the focus to `cell` (clamped), scrolling it into view. */
  moveTo(cell: Cell, focus = true): void {
    const n = this.rows.length;
    const row = Math.max(0, Math.min(Math.max(0, n - 1), cell.row));
    const col = Math.max(0, Math.min(this.colCount - 1, cell.col));
    this.active = { row, col };
    this.ensureVisible(row);
    if (focus) this.focusActive();
  }

  private ensureVisible(row: number): void {
    const s = this.scroller;
    const view = this.viewport || s?.clientHeight || FALLBACK_ROWS * ROW_HEIGHT;
    const top = row * ROW_HEIGHT;
    // The header row is sticky: keep a row below it.
    let next = this.scrollTop;
    if (top < next) next = top;
    else if (top + 2 * ROW_HEIGHT > next + view) next = top + 2 * ROW_HEIGHT - view;
    next = Math.max(0, next);
    if (next !== this.scrollTop) {
      this.scrollTop = next;
      if (s) s.scrollTop = next;
    }
  }

  focusActive(): void {
    void this.updateComplete.then(() => {
      // An edit that opened meanwhile keeps the focus in its text box.
      if (this.editing) return;
      const el = this.renderRoot.querySelector(`[role=gridcell][data-row="${this.active.row}"][data-col="${this.active.col}"]`) as HTMLElement | null;
      el?.focus({ preventScroll: true });
    });
  }

  get pageRows(): number {
    return Math.max(1, Math.floor((this.viewport || FALLBACK_ROWS * ROW_HEIGHT) / ROW_HEIGHT) - 1);
  }

  onGridKey(e: KeyboardEvent): void {
    if (this.editing) return;
    const { row, col } = this.active;
    const r = this.rows[row];
    const handled = (): void => { e.preventDefault(); e.stopPropagation(); };
    const mod = e.ctrlKey || e.metaKey;
    switch (e.key) {
      case 'ArrowDown': handled(); this.moveTo({ row: row + 1, col }); return;
      case 'ArrowUp': handled(); this.moveTo({ row: row - 1, col }); return;
      case 'ArrowRight': handled(); this.moveTo({ row, col: col + 1 }); return;
      case 'ArrowLeft': handled(); this.moveTo({ row, col: col - 1 }); return;
      case 'PageDown': handled(); this.moveTo({ row: row + this.pageRows, col }); return;
      case 'PageUp': handled(); this.moveTo({ row: row - this.pageRows, col }); return;
      case 'Home': handled(); this.moveTo(mod ? { row: 0, col } : { row, col: 0 }); return;
      case 'End': handled(); this.moveTo(mod ? { row: this.rows.length - 1, col } : { row, col: this.colCount - 1 }); return;
      case 'Enter':
      case 'F2': handled(); if (col === 0 && r) this.toggleRow(r.key); else this.startEdit(); return;
      case 'Delete':
      case 'Backspace': handled(); this.clearCell(); return;
      case ' ':
        if (col === 0 || e.shiftKey) { handled(); if (r && r.kind === 'realm') this.toggleRow(r.key); return; }
        break;
      default: break;
    }
    if (mod && e.key.toLowerCase() === 'a') { handled(); this.selectAllShown(); return; }
    if (isPrintable(e) && col > 0) {
      if (!this.isEditable(r, col)) return;
      handled();
      this.startEdit(e.key);
    }
  }

  onEditKey(e: KeyboardEvent): void {
    e.stopPropagation();
    const ed = this.editing;
    if (!ed) return;
    if (e.key === 'Escape') { e.preventDefault(); this.cancelEdit(); return; }
    if (e.key === 'Enter' && (e.altKey || e.shiftKey)) {
      if (ed.col <= 2) { e.preventDefault(); return; }
      // A line break inside the text (Alt+Enter as in spreadsheets; Shift+Enter too).
      e.preventDefault();
      const box = e.target as HTMLTextAreaElement;
      const at = box.selectionStart ?? box.value.length;
      const end = box.selectionEnd ?? at;
      const text = `${box.value.slice(0, at)}\n${box.value.slice(end)}`;
      this.editing = { ...ed, text, error: '' };
      void this.updateComplete.then(() => box.setSelectionRange?.(at + 1, at + 1));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (this.commitEdit()) this.moveTo({ row: this.active.row + 1, col: this.active.col });
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      if (this.commitEdit()) this.moveTo({ row: this.active.row, col: this.active.col + (e.shiftKey ? -1 : 1) });
    }
  }

  /** Editor wide keys: Ctrl+S saves. */
  onKeyDown(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (this.editing && !this.commitEdit()) return;
      void this.save();
    }
  }

  private onScroll(e: Event): void {
    const s = e.target as HTMLElement;
    this.scrollTop = s.scrollTop;
    if (!this.viewport && s.clientHeight) this.viewport = s.clientHeight;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Save

  /** Sends one `PATCH` per changed layer (default first). Stale layers are read again and keep the unsaved cells. */
  async save(): Promise<boolean> {
    const api = this.client;
    if (!api || !this.data || this.busy || !this.canWrite) return false;
    if (this.editing && !this.commitEdit()) return false;
    const problems = saveProblems(this.data);
    if (problems.length) {
      this.notice = { text: t('loc.saveBlocked'), kind: 'error', details: problems.slice(0, 20) };
      this.announce(t('loc.saveBlocked'), true);
      return false;
    }
    const locales = changedLocales(this.data);
    if (locales.length === 0) { this.announce(t('loc.nothingToSave')); return true; }
    this.busy = 'save';
    const stale: string[] = [];
    const failed: string[] = [];
    let saved = 0;
    try {
      for (const locale of locales) {
        const body = patchFor(this.data, locale);
        try {
          const answer = await api.patchLocale(locale, body);
          if (this.data) this.data = savedLocale(this.data, layerOf(answer));
          saved++;
        } catch (e) {
          if (e instanceof ApiError && e.isStaleRevision) {
            try {
              const fresh = await api.getLocale(locale).then((d) => layerOf(d), (inner: unknown) => {
                if (inner instanceof ApiError && inner.status === 404) return { locale, revision: 0, exists: false, tokens: {} } as LayerBase;
                throw inner;
              });
              if (this.data) this.data = rebaseLocale(this.data, fresh);
              stale.push(locale);
            } catch (inner) {
              failed.push(`${locale}: ${describeError(inner)}`);
            }
          } else {
            const details = e instanceof ApiError ? e.details.map((d) => `${d.path}: ${d.message}`) : [];
            failed.push(`${locale}: ${describeError(e)}${details.length ? ` (${details.slice(0, 3).join('; ')})` : ''}`);
          }
        }
      }
    } finally {
      this.busy = undefined;
    }
    this.staleLocales = stale;
    if (failed.length) {
      this.notice = { text: t('loc.saveFailed'), kind: 'error', details: failed };
      this.announce(t('loc.saveFailed'), true);
    } else if (stale.length) {
      this.notice = { text: t('loc.stale', { locales: stale.join(', ') }), kind: 'warn', details: [] };
      this.announce(t('loc.stale', { locales: stale.join(', ') }), true);
    } else {
      this.notice = undefined;
      this.announce(t('loc.saved', { count: saved }));
    }
    return failed.length === 0 && stale.length === 0;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Languages and keys

  openAddLocale(): void {
    if (this.editing && !this.commitEdit()) return;
    this.dialog = { kind: 'add-locale', id: '', touched: false };
  }

  confirmAddLocale(): void {
    const d = this.dialog;
    if (d?.kind !== 'add-locale' || !this.data) return;
    const id = d.id.trim();
    const problem = localeIdProblem(id, this.data.locales);
    if (problem) { this.dialog = { ...d, touched: true }; return; }
    this.commit(addLocale(this.data, id));
    this.dialog = undefined;
    this.announce(t('loc.localeAdded', { locale: id }));
    const col = FIXED_COLS + (this.data?.locales.indexOf(id) ?? 0);
    this.moveTo({ row: this.active.row, col });
  }

  openRemoveLocale(locale: string): void {
    if (locale === DEFAULT_LOCALE) return;
    if (this.editing && !this.commitEdit()) return;
    this.dialog = { kind: 'remove-locale', locale, busy: false, error: '' };
  }

  /** Removes a language: a stored one is deleted at once (`DELETE ?revision=`), an unsaved one only leaves the grid. */
  async confirmRemoveLocale(): Promise<void> {
    const d = this.dialog;
    const api = this.client;
    if (d?.kind !== 'remove-locale' || !this.data || !api) return;
    const base = this.data.base[d.locale];
    if (base?.exists) {
      this.dialog = { ...d, busy: true, error: '' };
      try {
        await api.deleteLocale(d.locale, base.revision);
      } catch (e) {
        this.dialog = { ...d, busy: false, error: e instanceof ApiError && e.isStaleRevision ? t('loc.removeStale') : describeError(e) };
        return;
      }
    }
    if (this.data) this.commit(dropLocale(this.data, d.locale));
    this.staleLocales = this.staleLocales.filter((l) => l !== d.locale);
    this.dialog = undefined;
    if (this.filter.missingIn === d.locale) this.setFilter({ missingIn: undefined });
    this.moveTo({ row: this.active.row, col: Math.min(this.active.col, this.colCount - 1) });
    this.announce(t('loc.localeRemoved', { locale: d.locale }));
  }

  openAddKey(): void {
    if (this.editing && !this.commitEdit()) return;
    this.dialog = { kind: 'add-key', key: '', value: '', context: '', touched: false };
  }

  confirmAddKey(): void {
    const d = this.dialog;
    if (d?.kind !== 'add-key' || !this.data) return;
    const key = d.key.trim();
    const problem = keyProblem(key, realmKeys(this.data)) ?? valueProblem(d.value) ?? contextProblem(d.context);
    if (problem) { this.dialog = { ...d, touched: true }; return; }
    this.commit(addKey(this.data, key, d.value, d.context));
    this.dialog = undefined;
    // The new key must be visible: drop a filter that hides it.
    if (this.rows.findIndex((r) => r.key === key) < 0) this.filter = { ...this.filter, text: '', missingIn: undefined };
    const at = this.rows.findIndex((r) => r.key === key);
    this.announce(t('loc.keyAdded', { key }));
    this.moveTo({ row: Math.max(0, at), col: FIXED_COLS });
  }

  openDeleteKeys(): void {
    if (this.editing && !this.commitEdit()) return;
    const keys = [...this.selected].filter((k) => this.data && realmKeys(this.data).includes(k));
    if (keys.length === 0) {
      const r = this.rows[this.active.row];
      if (r?.kind === 'realm') keys.push(r.key);
    }
    if (keys.length === 0) { this.say(t('loc.nothingSelected'), true); return; }
    this.dialog = { kind: 'delete-keys', keys: keys.sort() };
  }

  confirmDeleteKeys(): void {
    const d = this.dialog;
    if (d?.kind !== 'delete-keys' || !this.data) return;
    this.commit(deleteKeys(this.data, d.keys));
    this.selected = new Set([...this.selected].filter((k) => !d.keys.includes(k)));
    this.dialog = undefined;
    this.announce(t('loc.keysDeleted', { count: d.keys.length }));
    this.moveTo(this.active);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Import and export

  openImport(): void {
    if (this.editing && !this.commitEdit()) return;
    const locale = this.data?.locales[1] ?? DEFAULT_LOCALE;
    this.dialog = { kind: 'import', format: 'csv', locale, fileName: '', error: '' };
  }

  /** Reads the chosen file and computes the plan (nothing changes yet). */
  async readImport(file: File | undefined): Promise<void> {
    const d = this.dialog;
    if (d?.kind !== 'import' || !file || !this.data) return;
    let text: string;
    try {
      text = await file.text();
    } catch (e) {
      this.dialog = { ...d, fileName: file.name, plan: undefined, error: describeError(e) };
      return;
    }
    this.planImport(file.name, text);
  }

  /** The plan of an import text (tests call it directly). */
  planImport(fileName: string, text: string): void {
    const d = this.dialog;
    if (d?.kind !== 'import' || !this.data) return;
    const json = d.format === 'json' || /\.json$/i.test(fileName);
    const r = json ? planJsonImport(this.data, d.locale, text) : planCsvImport(this.data, text);
    this.dialog = r.ok ? { ...d, format: json ? 'json' : 'csv', fileName, plan: r.plan, error: '' }
      : { ...d, format: json ? 'json' : 'csv', fileName, plan: undefined, error: r.error };
  }

  applyImport(): void {
    const d = this.dialog;
    if (d?.kind !== 'import' || !d.plan || !this.data) return;
    this.commit(applyImport(this.data, d.plan));
    this.dialog = undefined;
    this.announce(t('loc.imported', { count: d.plan.changes.length + d.plan.contexts.length }));
  }

  openExport(): void {
    if (this.editing && !this.commitEdit()) return;
    this.dialog = { kind: 'export', format: 'csv', locale: this.data?.locales[1] ?? DEFAULT_LOCALE };
  }

  /** Downloads CSV of every realm key, or flat JSON of one layer (unsaved cells included). */
  runExport(): void {
    const d = this.dialog;
    if (d?.kind !== 'export' || !this.data) return;
    const realm = this.session?.realm ?? 'realm';
    if (d.format === 'csv') this.download(`${realm}-texts.csv`, writeCsv(csvRecords(this.data)), 'text/csv;charset=utf-8');
    else this.download(`${realm}-${d.locale}.json`, `${JSON.stringify(flatMap(this.data, d.locale), null, 2)}\n`, 'application/json');
    this.dialog = undefined;
    this.announce(t('loc.exported'));
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Leaving

  confirmLeave(): Promise<boolean> {
    if (this.leaveQuestion) return this.leaveQuestion;
    if (!this.isDirty) return Promise.resolve(true);
    const question = new Promise<boolean>((resolve) => { this.dialog = { kind: 'leave', resolve }; })
      .finally(() => { if (this.leaveQuestion === question) this.leaveQuestion = undefined; });
    this.leaveQuestion = question;
    return question;
  }

  /** Discards unsaved changes ("Leave without saving"): back to what was read. */
  discardChanges(): void {
    const d = this.data;
    if (!d) return;
    this.data = createState(d.system, Object.values(d.base).filter((b) => b.exists || b.locale === DEFAULT_LOCALE), d.systemTranslations);
    this.editing = undefined;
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
    if (action === 'cancel') {
      e.preventDefault();
      e.stopPropagation();
      this.cancelDialog();
      return;
    }
    if ((e.target as HTMLElement).localName === 'textarea') return;
    e.preventDefault();
    e.stopPropagation();
    if (d.kind === 'add-locale') this.confirmAddLocale();
    else if (d.kind === 'add-key') this.confirmAddKey();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Rendering

  private renderToolbar(): TemplateResult {
    const w = this.canWrite;
    const d = this.data;
    const changed = d ? changedLocales(d).length : 0;
    return html`<div class="topbar">
      <div class="title"><h2>${t('loc.title')}</h2>
        ${this.isDirty ? html`<span class="chip" data-unsaved title=${t('loc.unsavedIn', { count: changed })}>${t('studio.unsaved')}</span>` : nothing}</div>
      <span class="spacer"></span>
      <span class="live ${this.liveIsError ? 'error' : ''}" role="status" aria-live="polite" aria-atomic="true">${this.live}</span>
      <button class="btn" data-action="import" ?disabled=${!w || !d} @click=${() => this.openImport()}>${icon('upload')}${t('loc.import')}</button>
      <button class="btn" data-action="export" ?disabled=${!d} @click=${() => this.openExport()}>${icon('download')}${t('loc.export')}</button>
      ${w ? html`<button class="btn primary" data-action="save" ?disabled=${!!this.busy || !d} title="Ctrl+S" @click=${() => void this.save()}>
        ${icon('save')}${this.busy === 'save' ? t('studio.saving') : t('b.save')}</button>` : nothing}
    </div>`;
  }

  private renderBar2(): TemplateResult {
    const d = this.data;
    const w = this.canWrite;
    const selected = this.selected.size;
    return html`<div class="bar2" role="toolbar" aria-label=${t('loc.tools')}>
      <input type="search" aria-label=${t('loc.filter')} placeholder=${t('loc.filter')} .value=${live(this.filter.text ?? '')}
        @input=${(e: Event) => this.setFilter({ text: (e.target as HTMLInputElement).value })}>
      <label class="check">${t('loc.missingIn')}
        <select data-filter="missing" .value=${this.filter.missingIn ?? ''} @change=${(e: Event) => this.setFilter({ missingIn: (e.target as HTMLSelectElement).value || undefined })}>
          <option value="" ?selected=${!this.filter.missingIn}>${t('loc.anyLanguage')}</option>
          ${(d?.locales ?? []).map((l) => html`<option value=${l} ?selected=${this.filter.missingIn === l}>${l}</option>`)}
        </select></label>
      <label class="check"><input type="checkbox" data-filter="system" .checked=${!!this.filter.showSystem}
        @change=${(e: Event) => this.setFilter({ showSystem: (e.target as HTMLInputElement).checked })}>${t('loc.showSystem')}</label>
      <span class="spacer"></span>
      <button class="btn small" data-action="key-usage" ?disabled=${!this.rows[this.active.row]}
        title=${t('use.keyButton')} @click=${() => { const r = this.rows[this.active.row]; if (r) this.dialog = { kind: 'usage', key: r.key }; }}>
        ${icon('link')}${t('use.button')}</button>
      ${w ? html`
        <button class="btn small" data-action="add-key" @click=${() => this.openAddKey()}>${icon('add')}${t('loc.addKey')}</button>
        <button class="btn small danger" data-action="delete-keys" ?disabled=${selected === 0 && this.rows[this.active.row]?.kind !== 'realm'}
          @click=${() => this.openDeleteKeys()}>${icon('delete')}${selected ? t('loc.deleteKeysN', { count: selected }) : t('loc.deleteKey')}</button>
        <button class="btn small" data-action="add-locale" @click=${() => this.openAddLocale()}>${icon('translate')}${t('loc.addLocale')}</button>` : nothing}
    </div>`;
  }

  private renderGrid(): TemplateResult {
    const d = this.data as LocalizationState;
    const rows = this.rows;
    const cols = `40px minmax(180px, 240px) minmax(140px, 200px) ${d.locales.map(() => 'minmax(180px, 260px)').join(' ')}`;
    const view = this.viewport || FALLBACK_ROWS * ROW_HEIGHT;
    const first = Math.max(0, Math.floor(this.scrollTop / ROW_HEIGHT) - OVERSCAN);
    const last = Math.min(rows.length, Math.ceil((this.scrollTop + view) / ROW_HEIGHT) + OVERSCAN);
    const active = { row: Math.min(this.active.row, Math.max(0, rows.length - 1)), col: Math.min(this.active.col, this.colCount - 1) };
    const allSelected = rows.some((r) => r.kind === 'realm') && rows.filter((r) => r.kind === 'realm').every((r) => this.selected.has(r.key));
    const header = html`<div class="hrow" role="row" aria-rowindex="1">
      <div role="columnheader" aria-colindex="1"><input type="checkbox" aria-label=${t('loc.selectAll')} .checked=${allSelected}
        ?disabled=${!this.canWrite} @change=${() => this.selectAllShown()}></div>
      <div role="columnheader" aria-colindex="2"><span class="name">${t('loc.col.key')}</span></div>
      <div role="columnheader" aria-colindex="3"><span class="name">${t('loc.col.context')}</span></div>
      ${d.locales.map((l, i) => html`<div role="columnheader" aria-colindex=${FIXED_COLS + i + 1} data-locale=${l}>
        <span class="name" title=${l === DEFAULT_LOCALE ? t('loc.defaultHint') : l}>${l}</span>
        ${d.base[l]?.exists === false && l !== DEFAULT_LOCALE ? html`<span class="chip" title=${t('loc.newLocaleHint')}>${t('loc.new')}</span>` : nothing}
        ${this.staleLocales.includes(l) ? html`<span class="chip" title=${t('loc.staleHint')}>${icon('alert')}<span class="sr-only">${t('loc.staleHint')}</span></span>` : nothing}
        ${this.canWrite && l !== DEFAULT_LOCALE ? html`<button class="btn icon-only small" data-action="remove-locale" title=${t('loc.removeLocale', { locale: l })}
          aria-label=${t('loc.removeLocale', { locale: l })} @click=${() => this.openRemoveLocale(l)}>${icon('close')}</button>` : nothing}
      </div>`)}
    </div>`;
    const body = rows.slice(first, last).map((r, i) => this.renderRow(r, first + i, active));
    return html`<div class="grid-wrap">
      <div class="scroller" @scroll=${(e: Event) => this.onScroll(e)}>
        <div role="grid" aria-label=${t('loc.gridLabel')} aria-rowcount=${rows.length + 1} aria-colcount=${this.colCount}
          aria-multiselectable="true" aria-describedby="loc-keys" style="--cols:${cols}" @keydown=${(e: KeyboardEvent) => this.onGridKey(e)}>
          <div role="rowgroup">${header}</div>
          <div role="rowgroup">
            <div class="spacer-row" role="presentation" style="height:${first * ROW_HEIGHT}px"></div>
            ${body}
            <div class="spacer-row" role="presentation" style="height:${Math.max(0, rows.length - last) * ROW_HEIGHT}px"></div>
          </div>
        </div>
        ${rows.length === 0 ? this.renderEmpty() : nothing}
      </div>
    </div>`;
  }

  private renderEmpty(): TemplateResult {
    const d = this.data;
    const anyKeys = d ? realmKeys(d).length > 0 : false;
    const filtered = !!(this.filter.text || this.filter.missingIn);
    return html`<div class="empty" role="note">
      ${filtered ? t('loc.emptyFilter') : anyKeys ? t('loc.emptyFilter') : t('loc.empty')}
      ${filtered ? html`<button class="btn small" @click=${() => this.setFilter({ text: '', missingIn: undefined })}>${t('loc.clearFilter')}</button>`
        : this.canWrite ? html`<div class="row"><button class="btn primary" @click=${() => this.openAddKey()}>${icon('add')}${t('loc.addKey')}</button>
          <button class="btn" @click=${() => this.openImport()}>${icon('upload')}${t('loc.import')}</button></div>` : nothing}
    </div>`;
  }

  private renderRow(r: GridRow, index: number, active: Cell): TemplateResult {
    const d = this.data as LocalizationState;
    const sel = this.selected.has(r.key);
    const cell = (col: number, content: unknown, cls: string, title: string, extra: Record<string, string> = {}): TemplateResult => {
      const isActive = active.row === index && active.col === col;
      const editing = this.editing && this.editing.row === index && this.editing.col === col ? this.editing : undefined;
      return html`<div role="gridcell" aria-colindex=${col + 1} data-row=${index} data-col=${col} tabindex=${isActive ? 0 : -1}
        class="${cls} ${isActive ? 'active' : ''}" title=${title} aria-readonly=${this.isEditable(r, col) ? 'false' : 'true'}
        aria-selected=${col === 0 ? (sel ? 'true' : 'false') : nothing} data-locale=${extra['locale'] ?? nothing}
        @click=${() => { if (this.editing && !(editing)) { if (!this.commitEdit()) return; } this.active = { row: index, col }; this.focusActive(); }}
        @dblclick=${() => { this.active = { row: index, col }; this.startEdit(); }}>
        ${editing ? html`<textarea rows="1" aria-label=${t('loc.editLabel', { key: r.key, column: this.columnName(col) })} spellcheck="true"
            aria-invalid=${editing.error ? 'true' : 'false'} .value=${live(editing.text)}
            @input=${(e: Event) => { const v = (e.target as HTMLTextAreaElement).value; if (this.editing) this.editing = { ...this.editing, text: v, error: '' }; }}
            @keydown=${(e: KeyboardEvent) => this.onEditKey(e)}
            @blur=${() => { if (this.editing === editing || (this.editing && this.editing.row === index && this.editing.col === col)) this.commitEdit(); }}></textarea>` : content}
      </div>`;
    };
    const ctx = contextOf(d, r.key);
    const isSystem = r.kind === 'system';
    return html`<div class="grow ${sel ? 'sel' : ''} ${isSystem ? 'system' : ''}" role="row" aria-rowindex=${index + 2} aria-selected=${sel ? 'true' : 'false'} data-key=${r.key}>
      ${cell(0, isSystem ? html`<span class="sr-only">${t('loc.systemRow')}</span>` : html`<input type="checkbox" tabindex="-1" aria-label=${t('loc.selectKey', { key: r.key })}
        .checked=${sel} ?disabled=${!this.canWrite} @click=${(e: Event) => e.stopPropagation()} @change=${() => this.toggleRow(r.key)}>`, 'sel-col', '')}
      ${cell(1, html`<span class="text">${r.key}</span>${isSystem ? html`<span class="chip sys">${t('loc.system')}</span>` : nothing}`,
        `key ${isSystem ? 'ro' : ''} ${!isSystem && !Object.values(d.base).some((b) => r.key in b.tokens) ? 'dirty' : ''}`, r.key)}
      ${cell(2, html`<span class="text">${ctx}</span>`, `${isSystem ? 'ro' : ''} ${isContextDirty(d, r.key) ? 'dirty' : ''}`, ctx)}
      ${d.locales.map((l, i) => {
        const v = cellValue(d, l, r.key);
        const fb = v === undefined ? fallbackOf(d, l, r.key) : undefined;
        const dirty = isCellDirty(d, l, r.key);
        const content = v !== undefined
          ? html`<span class="text">${v === '' ? html`<span class="ph">${t('loc.emptyText')}</span>` : v}</span>`
          : fb ? html`<span class="text ph">${fb.value}</span><span class="sr-only">${t('loc.fallsBack', { from: fb.from })}</span>` : nothing;
        const title = v !== undefined ? v : fb ? t('loc.fallbackTitle', { from: fb.from, text: fb.value }) : t('loc.noText');
        return cell(FIXED_COLS + i, html`${content}${dirty ? html`<span class="sr-only">${t('loc.unsavedCell')}</span>` : nothing}`, dirty ? 'dirty' : '', title, { locale: l });
      })}
    </div>`;
  }

  columnName(col: number): string {
    if (col === 0) return t('loc.col.select');
    if (col === 1) return t('loc.col.key');
    if (col === 2) return t('loc.col.context');
    return this.localeOf(col) ?? '';
  }

  private renderDialog(): unknown {
    const d = this.dialog;
    const data = this.data;
    if (!d || !data) return nothing;
    // The current dialog of the same kind (two inputs can fire before the next render).
    const cur = <K extends LocDialog['kind']>(kind: K): Extract<LocDialog, { kind: K }> =>
      (this.dialog?.kind === kind ? this.dialog : d) as Extract<LocDialog, { kind: K }>;
    switch (d.kind) {
      case 'add-locale': {
        const problem = d.touched || d.id ? localeIdProblem(d.id, data.locales) : undefined;
        const suggestions = localeSuggestions(d.id, data.locales);
        return html`<header>${t('loc.addLocaleTitle')}</header>
          <div class="body">
            <div class="field"><label for="al-id">${t('loc.localeId')}</label>
              <input id="al-id" type="text" class="mono" autofocus autocomplete="off" spellcheck="false" .value=${live(d.id)}
                aria-invalid=${problem ? 'true' : 'false'} aria-describedby="al-hint${problem ? ' al-err' : ''}"
                @input=${(e: Event) => { this.dialog = { ...cur('add-locale'), id: (e.target as HTMLInputElement).value }; }}
                @blur=${() => { if (this.dialog?.kind === 'add-locale') this.dialog = { ...this.dialog, touched: true }; }}>
              <span id="al-hint" class="hint">${t('loc.localeIdHint')}</span>
              <div class="error-text" id="al-err" role=${problem ? 'alert' : nothing}>${problem ?? ''}</div></div>
            ${suggestions.length ? html`<div class="field"><span class="label">${t('loc.suggestions')}</span>
              <div class="suggest">${suggestions.map((s) => html`<button class="btn small" data-suggest=${s}
                @click=${() => { this.dialog = { ...cur('add-locale'), id: s, touched: true }; }}>${s}</button>`)}</div></div>` : nothing}
            <p class="hint">${t('loc.addLocaleNote')}</p>
          </div>
          <footer><button class="btn" @click=${() => this.cancelDialog()}>${t('common.cancel')}</button>
            <button class="btn primary" data-action="confirm-add-locale" @click=${() => this.confirmAddLocale()}>${t('loc.add')}</button></footer>`;
      }
      case 'remove-locale': {
        const base = data.base[d.locale];
        const count = Object.keys(data.work[d.locale] ?? {}).length;
        return html`<header>${t('loc.removeLocaleTitle', { locale: d.locale })}</header>
          <div class="body"><p>${base?.exists ? t('loc.removeLocaleText', { locale: d.locale, count }) : t('loc.removeNewLocaleText', { locale: d.locale })}</p>
            ${d.error ? html`<div class="notice error" role="alert">${d.error}</div>` : nothing}</div>
          <footer><button class="btn" autofocus @click=${() => this.cancelDialog()}>${t('common.cancel')}</button>
            <button class="btn danger" data-action="confirm-remove-locale" ?disabled=${d.busy} @click=${() => void this.confirmRemoveLocale()}>${icon('delete')}${t('loc.remove')}</button></footer>`;
      }
      case 'add-key': {
        const keyErr = d.touched || d.key ? keyProblem(d.key.trim(), realmKeys(data)) : undefined;
        const valueErr = valueProblem(d.value);
        const ctxErr = contextProblem(d.context);
        return html`<header>${t('loc.addKeyTitle')}</header>
          <div class="body">
            <div class="field"><label for="ak-key">${t('loc.col.key')}</label>
              <input id="ak-key" type="text" class="mono" autofocus autocomplete="off" spellcheck="false" .value=${live(d.key)}
                aria-invalid=${keyErr ? 'true' : 'false'} aria-describedby="ak-key-hint${keyErr ? ' ak-key-err' : ''}"
                @input=${(e: Event) => { this.dialog = { ...cur('add-key'), key: (e.target as HTMLInputElement).value }; }}>
              <span id="ak-key-hint" class="hint">${t('loc.keyHint')}</span>
              <div id="ak-key-err" class="error-text" role=${keyErr ? 'alert' : nothing}>${keyErr ?? ''}</div></div>
            <div class="field"><label for="ak-value">${t('loc.defaultText')}</label>
              <textarea id="ak-value" rows="2" .value=${live(d.value)} aria-invalid=${valueErr ? 'true' : 'false'}
                @input=${(e: Event) => { this.dialog = { ...cur('add-key'), value: (e.target as HTMLTextAreaElement).value }; }}></textarea>
              ${valueErr ? html`<div class="error-text" role="alert">${valueErr}</div>` : nothing}</div>
            <div class="field"><label for="ak-ctx">${t('loc.col.context')}</label>
              <input id="ak-ctx" type="text" .value=${live(d.context)} aria-describedby="ak-ctx-hint" aria-invalid=${ctxErr ? 'true' : 'false'}
                @input=${(e: Event) => { this.dialog = { ...cur('add-key'), context: (e.target as HTMLInputElement).value }; }}>
              <span id="ak-ctx-hint" class="hint">${t('loc.contextHint')}</span>
              ${ctxErr ? html`<div class="error-text" role="alert">${ctxErr}</div>` : nothing}</div>
          </div>
          <footer><button class="btn" @click=${() => this.cancelDialog()}>${t('common.cancel')}</button>
            <button class="btn primary" data-action="confirm-add-key" @click=${() => this.confirmAddKey()}>${t('loc.add')}</button></footer>`;
      }
      case 'delete-keys':
        return html`<header>${t('loc.deleteKeysTitle', { count: d.keys.length })}</header>
          <div class="body"><p>${t('loc.deleteKeysText', { count: d.keys.length })}</p>
            <ul class="details">${d.keys.slice(0, 12).map((k) => html`<li class="mono">${k}</li>`)}
              ${d.keys.length > 12 ? html`<li>${t('loc.andMore', { count: d.keys.length - 12 })}</li>` : nothing}</ul></div>
          <footer><button class="btn" autofocus @click=${() => this.cancelDialog()}>${t('common.cancel')}</button>
            <button class="btn danger" data-action="confirm-delete-keys" @click=${() => this.confirmDeleteKeys()}>${icon('delete')}${t('common.delete')}</button></footer>`;
      case 'import':
        return this.renderImport(d, data);
      case 'export':
        return html`<header>${t('loc.exportTitle')}</header>
          <div class="body">
            <fieldset class="row" style="border:0;padding:0;margin:0"><legend class="sr-only">${t('loc.format')}</legend>
              <label class="check"><input type="radio" name="ex-format" value="csv" .checked=${d.format === 'csv'} autofocus
                @change=${() => { this.dialog = { ...cur('export'), format: 'csv' }; }}>${t('loc.formatCsv')}</label>
              <label class="check"><input type="radio" name="ex-format" value="json" .checked=${d.format === 'json'}
                @change=${() => { this.dialog = { ...cur('export'), format: 'json' }; }}>${t('loc.formatJson')}</label></fieldset>
            ${d.format === 'json' ? html`<div class="field"><label for="ex-locale">${t('loc.language')}</label>
              <select id="ex-locale" .value=${d.locale} @change=${(e: Event) => { this.dialog = { ...cur('export'), locale: (e.target as HTMLSelectElement).value }; }}>
                ${[...data.locales, SYSTEM_LOCALE].map((l) => html`<option value=${l} ?selected=${l === d.locale}>${l}</option>`)}</select></div>` : nothing}
            <p class="hint">${d.format === 'csv' ? t('loc.exportCsvHint') : t('loc.exportJsonHint')}</p>
            ${this.isDirty ? html`<p class="hint">${t('loc.exportUnsaved')}</p>` : nothing}
          </div>
          <footer><button class="btn" @click=${() => this.cancelDialog()}>${t('common.cancel')}</button>
            <button class="btn primary" data-action="run-export" @click=${() => this.runExport()}>${icon('download')}${t('loc.download')}</button></footer>`;
      case 'usage':
        return html`<header>${t('use.keyTitle', { key: d.key })}</header>
          <div class="body" @vs-usage-navigate=${() => this.cancelDialog()}>
            <vs-where-used kind="localizationKey" ref=${d.key} auto .api=${usageApiOf(this.client)}></vs-where-used></div>
          <footer><button class="btn" autofocus @click=${() => this.cancelDialog()}>${t('use.close')}</button></footer>`;
      case 'leave': {
        const finish = (ok: boolean): void => { this.dialog = undefined; d.resolve(ok); };
        return html`<header>${t('dialog.leave.title')}</header>
          <div class="body"><p>${t('loc.leaveText')}</p></div>
          <footer><button class="btn" autofocus data-action="stay" @click=${() => finish(false)}>${t('b.leaveStay')}</button>
            <button class="btn danger" data-action="discard" @click=${() => { this.discardChanges(); finish(true); }}>${t('b.leaveDiscard')}</button>
            <button class="btn primary" data-action="save-leave" @click=${async () => { this.dialog = undefined; d.resolve(await this.save()); }}>${t('b.leaveSave')}</button></footer>`;
      }
      default:
        return nothing;
    }
  }

  private renderImport(d: Extract<LocDialog, { kind: 'import' }>, data: LocalizationState): TemplateResult {
    const plan = d.plan;
    const cur = (): typeof d => (this.dialog?.kind === 'import' ? this.dialog : d);
    const summary = plan ? planSummary(plan) : [];
    return html`<header>${t('loc.importTitle')}</header>
      <div class="body wide">
        <fieldset class="row" style="border:0;padding:0;margin:0"><legend class="sr-only">${t('loc.format')}</legend>
          <label class="check"><input type="radio" name="im-format" value="csv" .checked=${d.format === 'csv'} autofocus
            @change=${() => { this.dialog = { ...cur(), format: 'csv', plan: undefined, error: '', fileName: '' }; }}>${t('loc.formatCsv')}</label>
          <label class="check"><input type="radio" name="im-format" value="json" .checked=${d.format === 'json'}
            @change=${() => { this.dialog = { ...cur(), format: 'json', plan: undefined, error: '', fileName: '' }; }}>${t('loc.formatJson')}</label></fieldset>
        ${d.format === 'json' ? html`<div class="field"><label for="im-locale">${t('loc.language')}</label>
          <select id="im-locale" .value=${d.locale} @change=${(e: Event) => { this.dialog = { ...cur(), locale: (e.target as HTMLSelectElement).value, plan: undefined, fileName: '' }; }}>
            ${data.locales.map((l) => html`<option value=${l} ?selected=${l === d.locale}>${l}</option>`)}</select>
          <span class="hint">${t('loc.importJsonHint')}</span></div>`
          : html`<p class="hint">${t('loc.importCsvHint')}</p>`}
        <div class="file-row"><label for="im-file">${t('loc.file')}</label>
          <input id="im-file" type="file" accept=${d.format === 'json' ? '.json,application/json' : '.csv,text/csv'}
            @change=${(e: Event) => void this.readImport((e.target as HTMLInputElement).files?.[0])}></div>
        ${d.error ? html`<div class="notice error" role="alert" data-import-error>${d.error}</div>` : nothing}
        ${plan ? html`<div data-import-summary role="status">
          ${isEmptyPlan(plan) ? html`<p>${t('loc.importNothing')}</p>` : html`
            <table class="summary"><caption class="sr-only">${t('loc.importSummary')}</caption>
              <thead><tr><th scope="col">${t('loc.language')}</th><th scope="col">${t('loc.added')}</th><th scope="col">${t('loc.changed')}</th></tr></thead>
              <tbody>${summary.map((s) => html`<tr data-locale=${s.locale}><td>${s.locale}${plan.newLocales.includes(s.locale) ? html` <span class="chip">${t('loc.new')}</span>` : nothing}</td>
                <td class="num">${s.added}</td><td class="num">${s.changed}</td></tr>`)}</tbody></table>`}
          ${plan.newLocales.length ? html`<p class="hint">${t('loc.importNewLocales', { locales: plan.newLocales.join(', ') })}</p>` : nothing}
          ${plan.contexts.length ? html`<p class="hint">${t('loc.importContexts', { count: plan.contexts.length })}</p>` : nothing}
          <p class="hint">${t('loc.importUnchanged', { count: plan.unchanged })}</p>
          ${plan.refused.length ? html`<div class="notice warn" data-import-refused><strong>${t('loc.importRefused', { count: plan.refused.length })}</strong>
            <ul class="details">${plan.refused.slice(0, 50).map((r) => html`<li><span class="mono">${r.where}</span>: ${r.reason}</li>`)}
              ${plan.refused.length > 50 ? html`<li>${t('loc.andMore', { count: plan.refused.length - 50 })}</li>` : nothing}</ul></div>` : nothing}
          <p class="hint">${t('loc.importApplyHint')}</p>
        </div>` : nothing}
      </div>
      <footer><button class="btn" @click=${() => this.cancelDialog()}>${t('common.cancel')}</button>
        <button class="btn primary" data-action="apply-import" ?disabled=${!plan || isEmptyPlan(plan)} @click=${() => this.applyImport()}>${t('loc.applyImport')}</button></footer>`;
  }

  override render(): unknown {
    const s = this.loadState;
    if (s.kind === 'error') {
      return html`<div class="pad"><div class="notice error" role="alert">${t('loc.loadFailed', { message: s.message })}</div>
        <div><button class="btn" @click=${() => void this.load()}>${t('common.retry')}</button></div></div>`;
    }
    if (s.kind !== 'ready' || !this.data) return html`<div class="pad"><span class="muted" role="status">${t('common.loading')}</span></div>`;
    return html`<div class="frame" @keydown=${(e: KeyboardEvent) => this.onKeyDown(e)}>
        ${this.renderToolbar()}
        ${this.renderBar2()}
        ${!this.canWrite ? html`<div class="notices"><div class="notice" role="note">${icon('info')} ${t('loc.readOnly')}</div></div>` : nothing}
        ${this.notice ? html`<div class="notices"><div class="notice ${this.notice.kind === 'info' ? '' : this.notice.kind}" role="alert" data-notice>
          ${this.notice.text}${this.notice.details.length ? html`<ul class="details">${this.notice.details.map((x) => html`<li>${x}</li>`)}</ul>` : nothing}</div></div>` : nothing}
        <div class="cell-message ${this.cellMessage.error ? 'error' : ''}" id="loc-keys" title=${this.cellMessage.text || t('loc.keys')}>${this.cellMessage.text || t('loc.keys')}</div>
        ${this.renderGrid()}
      </div>
      <dialog aria-label=${t('dialog.aria')} @close=${() => this.cancelDialog()} @cancel=${(e: Event) => e.preventDefault()}
        @keydown=${(e: KeyboardEvent) => this.onDialogKey(e)}>${this.renderDialog()}</dialog>`;
  }
}

/** A stored layer as read (a row exists once it has a revision; `default` without a row answers revision 0). */
function layerOf(d: LocaleDetail): LayerBase {
  const revision = typeof d.revision === 'number' ? d.revision : 0;
  return { locale: d.locale, revision, exists: revision > 0, tokens: normalizeTokenMap(d.tokens) };
}

if (!customElements.get('or-localization-editor')) customElements.define('or-localization-editor', OrLocalizationEditor);
