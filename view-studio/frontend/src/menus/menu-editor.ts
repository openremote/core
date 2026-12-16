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
 * `<or-menu-editor menu="<name>">` (docs/navigation.md, "Menus", docs/views.md, "The View Builder"): the menu editor, a lazily loaded chunk of its
 * own (`loadMenuEditor` in `src/lazy.ts`), shown by the views page on `#/views/menus/<name>`.
 *
 * - Left: the tree of items (a roving tab index tree: arrow keys, Home / End; Alt+arrows move, indent and outdent;
 *   Delete removes; F2 or Enter renames in place; Insert adds an item; Ctrl+D duplicates) with a toolbar for the same
 *   commands, and drag and drop as an addition. Depth and count limits are the server's (5 levels, 200 items); a
 *   refused command says why (visible and announced).
 * - Right: tabs "Item" (label, icon, type: view with its parameters, sub menu inline or a reference, link with URL and
 *   target; default item; roles), "Menu settings" (label, icon, default roles, where used), "Preview as" (the stored
 *   menu as `POST /menus/{id}/preview` resolves it for a role set, rendered by the real `menu-nav`) and "Problems"
 *   (client checks of the server's rules plus what the server refused, mapped by `details[].path`).
 * - Save with the revision (Ctrl+S); a stale revision offers "Reload" or "Overwrite" as the builder does. Undo / redo
 *   (Ctrl+Z / Ctrl+Y) over the tree and the forms with the builder's `History`. Unsaved changes are guarded and the
 *   editor parks itself like the builder (`builder/unsaved-guard.ts`).
 */
import { LitElement, css, type PropertyValues } from 'lit';
import { ApiError, describeError, type MenusApi } from '../core/api.js';
import { apiFor, type Session } from '../core/session.js';
import type { EffectiveMenu, MenuDetail, MenuLinkType, MenuSummary, RoleInfo, ViewSummary } from '../core/types.js';
import { History } from '../builder/model/history.js';
import { menuParkKey } from '../builder/parking.js';
import { UnsavedGuard } from '../builder/unsaved-guard.js';
import { runtimeBackendFor, type RuntimeBackend } from '../runtime/backend.js';
import { TextKeys, textKeysBackendOf } from '../presentation/text-keys.js';
import '../ui/token-picker.js';
import { DisplayTexts } from '../ui/display-texts.js';
import { LiveAnnouncer, dialogKeyAction } from '../ui/a11y.js';
import { iconPickerStyles } from '../ui/icon-picker.js';
import { t } from '../ui/i18n.js';
import { baseStyles } from '../ui/styles.js';
import { VsMenuPreview } from './menu-preview.js';
import {
  addItem, addSubItem, duplicateItem, fromStored, indentItem, isInlineMenu, locate, moveItem, moveItemTo, outdentItem,
  reachesMenu, referencedMenus, removeItem, serverProblems, setDefaultItem, setItemType, setMenuSource, toWire, updateItem,
  updateMenu, validateMenu, type DropPosition, type ItemPatch, type KnownView, type MenuCommandResult, type MenuDocument,
  type MenuItem, type MenuProblem,
} from './model.js';
import { editorStyles, renderEditor } from './menu-editor-view.js';
import { rolePickerStyles, type RealmRoles } from './roles.js';

export type RightTab = 'item' | 'menu' | 'preview' | 'problems';

export type EditorDialog =
  | { kind: 'conflict'; updatedBy: string; updatedAt: string; revision: number }
  | { kind: 'leave'; resolve: (ok: boolean) => void };

interface EntryState { selected: string | undefined }

export interface PreviewState {
  roles: string[] | undefined;
  /** The caller's own client roles (preselected; "Reset to my roles"). */
  own: string[] | undefined;
  superUser: boolean;
  draft: string;
  orientation: 'vertical' | 'horizontal';
  busy: boolean;
  /** The shown result is of the unsaved menu (`POST /menus/preview`). */
  unsaved: boolean;
  result: EffectiveMenu | undefined;
  error: string;
}

/** Referenced menus read for the cycle warning at most. */
const REFERENCE_READS_MAX = 64;

const isEditable = (target: EventTarget | null | undefined): boolean => target instanceof HTMLElement
  && (target.isContentEditable || ['input', 'textarea', 'select'].includes(target.localName));

export class OrMenuEditor extends LitElement {
  static override properties = {
    session: { attribute: false },
    api: { attribute: false },
    backend: { attribute: false },
    menu: { type: String },
    leavesHash: { attribute: false },
    loadState: { state: true },
    meta: { state: true },
    doc: { state: true },
    selected: { state: true },
    collapsed: { state: true },
    editing: { state: true },
    rightTab: { state: true },
    serverProblems: { state: true },
    busy: { state: true },
    live: { state: true },
    liveIsError: { state: true },
    dialog: { state: true },
    treeMessage: { state: true },
    views: { state: true },
    viewParams: { state: true },
    menuList: { state: true },
    realmRoles: { state: true },
    roleDrafts: { state: true },
    iconOpen: { state: true },
    viewQuery: { state: true },
    preview: { state: true },
    refItems: { state: true },
    dropHint: { state: true },
  };

  declare session: Session | undefined;
  /** API client (default: from the session); tests pass a fake. */
  declare api: MenusApi | undefined;
  /** Runtime backend for the preview's `menu-nav` (default: the page wide backend of the session). */
  declare backend: RuntimeBackend | undefined;
  /** The menu's name (the route `#/views/menus/<name>`). */
  declare menu: string;
  /** Whether showing a hash closes the editor (set by the views page; see `unsaved-guard.ts`). */
  declare leavesHash: ((hash: string) => boolean) | undefined;
  declare loadState: { kind: 'idle' | 'loading' | 'ready' | 'error' | 'forbidden' | 'notFound'; message: string };
  declare meta: MenuDetail | undefined;
  declare doc: MenuDocument | undefined;
  declare selected: string | undefined;
  declare collapsed: Set<string>;
  /** The item whose label is being edited in the tree, and the text so far. */
  declare editing: { id: string; text: string } | undefined;
  declare rightTab: RightTab;
  declare serverProblems: MenuProblem[];
  declare busy: 'save' | undefined;
  declare live: string;
  declare liveIsError: boolean;
  declare dialog: EditorDialog | undefined;
  /** Why the last tree command was refused (shown under the tree toolbar). */
  declare treeMessage: string;
  /** The realm's views (the view picker), 'refused' when they cannot be listed (a text box). */
  declare views: ViewSummary[] | 'refused' | undefined;
  /** Declared parameters of views, by name, once read (`GET /views/{id}`). */
  declare viewParams: Record<string, KnownView['parameters'] | 'loading' | 'failed'>;
  declare menuList: MenuSummary[] | 'refused' | undefined;
  declare realmRoles: RealmRoles;
  /** Text typed in the free text role boxes, by picker id. */
  declare roleDrafts: Record<string, string>;
  /** The icon picker whose grid is open (its input id). */
  declare iconOpen: string | undefined;
  declare viewQuery: string;
  declare preview: PreviewState;
  /** Items of the menus this one references (cycle warning); null for a menu that does not exist. */
  declare refItems: Map<string, readonly MenuItem[] | null>;
  /** Drop indicator of a drag in the tree. */
  declare dropHint: { id: string; position: DropPosition } | undefined;

  history: History<EntryState, MenuDocument> | undefined;
  /** Bounding rectangle of an element (drop positions); tests replace it, happy-dom has no layout. */
  rectOf: (element: Element) => { top: number; height: number } = (element) => {
    const r = element.getBoundingClientRect();
    return { top: r.top, height: r.height };
  };

  /** The item being dragged in the tree. */
  dragId: string | undefined;
  private loadSeq = 0;
  private leaveQuestion: Promise<boolean> | undefined;
  private readonly requestedParams = new Set<string>();
  private referenceReads = 0;
  private readonly announcer = new LiveAnnouncer((text) => { this.live = text; });
  private readonly unsaved = new UnsavedGuard(this, { key: () => (this.menu ? menuParkKey(this.menu) : ''), detail: () => ({ menu: this.menu }) });

  static override styles = [baseStyles, iconPickerStyles, rolePickerStyles, editorStyles, css``];

  constructor() {
    super();
    this.menu = '';
    this.loadState = { kind: 'idle', message: '' };
    this.meta = undefined;
    this.doc = undefined;
    this.selected = undefined;
    this.collapsed = new Set();
    this.editing = undefined;
    this.rightTab = 'item';
    this.serverProblems = [];
    this.busy = undefined;
    this.live = '';
    this.liveIsError = false;
    this.dialog = undefined;
    this.treeMessage = '';
    this.views = undefined;
    this.viewParams = {};
    this.menuList = undefined;
    this.realmRoles = 'loading';
    this.roleDrafts = {};
    this.iconOpen = undefined;
    this.viewQuery = '';
    this.preview = { roles: undefined, own: undefined, superUser: false, draft: '', orientation: 'vertical', busy: false, unsaved: false, result: undefined, error: '' };
    this.refItems = new Map();
    this.dropHint = undefined;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Lifecycle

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
    if ((changed.has('menu') || changed.has('session') || changed.has('api')) && this.menu && this.session && this.menu !== this.meta?.name) void this.load();
    if (changed.has('rightTab') && this.rightTab === 'preview') this.preparePreview();
    if (changed.has('selected') || changed.has('doc') || changed.has('views')) {
      const item = this.selectedItem;
      if (item?.linkType === 'VIEW' && item.destination) this.ensureViewParams(item.destination);
    }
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
      const box = this.renderRoot.querySelector('input.rename') as HTMLInputElement | null;
      box?.focus();
      box?.select();
    }
  }

  get client(): MenusApi | undefined {
    return this.api ?? (this.session ? apiFor(this.session) : undefined);
  }

  get canWrite(): boolean {
    return this.session?.can.writeViews === true;
  }

  get isDirty(): boolean {
    return this.history?.isDirty() ?? false;
  }

  /** True while a navigation is held by the unsaved changes guard (tests). */
  get leavePending(): boolean {
    return this.unsaved.pending;
  }

  /** The runtime backend of the preview. */
  get previewBackend(): RuntimeBackend | undefined {
    return this.backend ?? (this.session ? runtimeBackendFor(this.session) : undefined);
  }

  /** The realm's text keys for the label's token button (docs/presentation.md, "Builder warnings"), read on its first open. */
  get textKeys(): TextKeys | undefined {
    const backend = this.previewBackend;
    if (!backend) return undefined;
    if (!this.textKeysCache || this.textKeysCache.backend !== backend) {
      this.textKeysCache = { backend, keys: new TextKeys(textKeysBackendOf(backend)) };
    }
    return this.textKeysCache.keys;
  }

  private textKeysCache: { backend: RuntimeBackend; keys: TextKeys } | undefined;

  /** Labels with `[[key]]` tokens resolved (the effective texts are read once, when a label has a token). */
  private readonly texts = new DisplayTexts(() => this.previewBackend, () => this.requestUpdate());

  /** A label (a menu's or an item's label, a view's display name) as the editor shows it: its tokens resolved. */
  displayText(text: string): string {
    return this.texts.resolve(text);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Loading

  /**
   * Reads the menu by name (`GET /menus/by-name/{name}`; a menu named `effective` cannot be read that way,
   * so it is found with `GET /menus?q=` and `GET /menus/{id}`) and what the forms need.
   */
  async load(): Promise<void> {
    const api = this.client;
    if (!api || !this.session || !this.menu) return;
    const seq = ++this.loadSeq;
    if (!this.canWrite) {
      this.loadState = { kind: 'forbidden', message: '' };
      return;
    }
    this.loadState = { kind: 'loading', message: '' };
    try {
      let detail: MenuDetail;
      if (this.menu === 'effective') {
        const hit = (await api.listMenus({ q: this.menu })).find((m) => m.name === this.menu);
        if (!hit) {
          if (seq === this.loadSeq) this.loadState = { kind: 'notFound', message: t('menus.notFound', { name: this.menu }) };
          return;
        }
        detail = await api.getMenu(hit.id);
      } else {
        detail = await api.menuByName(this.menu);
      }
      if (seq !== this.loadSeq) return;
      this.open(detail);
      this.loadState = { kind: 'ready', message: '' };
      void this.loadSide(seq);
    } catch (e) {
      if (seq !== this.loadSeq) return;
      this.loadState = e instanceof ApiError && e.status === 404
        ? { kind: 'notFound', message: t('menus.notFound', { name: this.menu }) }
        : { kind: 'error', message: describeError(e) };
    }
  }

  /** Takes a menu from the server as the new state (open, reload after a conflict). */
  private open(detail: MenuDetail): void {
    const doc = fromStored(detail);
    this.meta = detail;
    this.history = new History<EntryState, MenuDocument>(doc, { initialLabel: t('menus.opened') }, { selected: undefined });
    this.doc = doc;
    this.selected = doc.items[0]?.id;
    this.collapsed = new Set();
    this.editing = undefined;
    this.serverProblems = [];
    this.treeMessage = '';
    this.preview = { ...this.preview, result: undefined, error: '', unsaved: false };
  }

  /** The views (picker), the menus (reference picker, cycle check) and the realm's roles, in parallel. */
  private async loadSide(seq: number): Promise<void> {
    const api = this.client;
    if (!api) return;
    await Promise.all([
      api.listViews({}).then((rows) => { if (seq === this.loadSeq) this.views = rows; }, () => { if (seq === this.loadSeq) this.views = 'refused'; }),
      api.listMenus({}).then((rows) => { if (seq === this.loadSeq) this.menuList = rows; }, () => { if (seq === this.loadSeq) this.menuList = 'refused'; }),
      api.realmClientRoles().then((rows: RoleInfo[]) => { if (seq === this.loadSeq) this.realmRoles = rows; },
        () => { if (seq === this.loadSeq) this.realmRoles = 'refused'; }),
    ]);
    if (seq === this.loadSeq) void this.refreshReferences();
  }

  /** The realm's views by name, for the checks. */
  get knownViews(): Map<string, KnownView> | undefined {
    if (!Array.isArray(this.views)) return undefined;
    const out = new Map<string, KnownView>();
    for (const v of this.views) {
      const params = this.viewParams[v.name];
      out.set(v.name, { name: v.name, displayName: v.displayName, published: v.status === 'PUBLISHED',
        ...(params && typeof params === 'object' ? { parameters: params } : {}) });
    }
    return out;
  }

  /** Reads the declared parameters of a view once (`GET /views/{id}`). */
  ensureViewParams(name: string): void {
    const api = this.client;
    if (!api || !Array.isArray(this.views) || this.requestedParams.has(name)) return;
    const row = this.views.find((v) => v.name === name);
    if (!row) return;
    this.requestedParams.add(name);
    this.viewParams = { ...this.viewParams, [name]: 'loading' };
    api.getView(row.id).then((d) => {
      this.viewParams = { ...this.viewParams, [name]: d.parameters as KnownView['parameters'] };
    }, () => {
      this.requestedParams.delete(name);
      this.viewParams = { ...this.viewParams, [name]: 'failed' };
    });
  }

  /** Reads the menus this one references, level by level, for the cycle warning (at most 64 reads per editor). */
  async refreshReferences(): Promise<void> {
    const api = this.client;
    const doc = this.doc;
    if (!api || !doc || !Array.isArray(this.menuList)) return;
    const list = this.menuList;
    let frontier = referencedMenus(doc.items).filter((n) => !this.refItems.has(n) && n !== this.meta?.name);
    while (frontier.length > 0 && this.referenceReads < REFERENCE_READS_MAX) {
      const next: string[] = [];
      for (const name of frontier) {
        if (this.refItems.has(name) || this.referenceReads >= REFERENCE_READS_MAX) continue;
        const row = list.find((m) => m.name === name);
        if (!row) { this.refItems.set(name, null); continue; }
        this.referenceReads++;
        try {
          const items = fromStored(await api.getMenu(row.id)).items;
          this.refItems.set(name, items);
          next.push(...referencedMenus(items).filter((n) => !this.refItems.has(n) && n !== this.meta?.name));
        } catch {
          this.refItems.set(name, null);
        }
      }
      frontier = next;
    }
    this.refItems = new Map(this.refItems);
  }

  /** Ids of reference items whose menu leads back to this one (the effective menu shows no items there). */
  get cycles(): Set<string> {
    const out = new Set<string>();
    const self = this.meta?.name;
    if (!this.doc || !self) return out;
    const lookup = (name: string): readonly MenuItem[] | null | undefined => (name === self ? this.doc?.items : this.refItems.get(name));
    for (const item of allMenuReferences(this.doc.items)) {
      if (reachesMenu(item.destination as string, self, lookup) === true) out.add(item.id);
    }
    return out;
  }

  /** Client checks (the server's rules and warnings) of the current document. */
  get clientProblems(): MenuProblem[] {
    if (!this.doc) return [];
    const menus = Array.isArray(this.menuList) ? new Set(this.menuList.map((m) => m.name)) : undefined;
    const views = this.knownViews;
    return validateMenu(this.doc, { ...(views ? { views } : {}), ...(menus ? { menus } : {}), cycles: this.cycles });
  }

  /** Client and server problems, errors first. */
  get problems(): MenuProblem[] {
    const all = [...this.serverProblems, ...this.clientProblems];
    return [...all.filter((p) => p.severity === 'error'), ...all.filter((p) => p.severity === 'warning')];
  }

  /** Problems of one field (`itemId` undefined: the menu settings). */
  fieldProblems(itemId: string | undefined, field: string): MenuProblem[] {
    return this.problems.filter((p) => p.itemId === itemId && (p.field === field || (field === 'params' && p.field === 'params')));
  }

  // -------------------------------------------------------------------------------------------------------------
  // Commands

  announce(text: string, error = false): void {
    this.liveIsError = error;
    this.announcer.announce(text);
  }

  get selectedItem(): MenuItem | undefined {
    return this.doc && this.selected ? locate(this.doc.items, this.selected)?.item : undefined;
  }

  /** Where an item is, for announcements: "Overview: 2 of 3, level 1". */
  positionText(id: string): string {
    const at = this.doc ? locate(this.doc.items, id) : undefined;
    return at ? t('menus.position', { label: at.item.label || t('menus.untitled'), n: at.index + 1, of: at.siblings.length, level: at.depth }) : '';
  }

  /**
   * Records a command: the new document, the selection, an announcement (the step and where the item is now; a
   * refusal is shown and announced as such). `fromTree`: the tree had the focus, which follows the item.
   */
  apply(r: MenuCommandResult, options: { fromTree?: boolean; announce?: boolean } = {}): boolean {
    if (r.error) {
      this.treeMessage = r.error;
      this.announce(r.error, true);
      return false;
    }
    if (!r.changed || !this.history) return false;
    this.history.record(r, { selected: r.select ?? this.selected });
    this.doc = r.document;
    this.treeMessage = '';
    if (r.select !== undefined) {
      this.selected = r.select;
      this.expandTo(r.select);
    }
    if (options.announce !== false) {
      this.announce([`${r.label}.`, r.note, r.select ? this.positionText(r.select) : ''].filter(Boolean).join(' '));
    } else if (r.note) {
      this.announce(r.note);
    }
    if (options.fromTree) this.focusSelected();
    if (referencedMenus(r.document.items).some((n) => n !== this.meta?.name && !this.refItems.has(n))) void this.refreshReferences();
    return true;
  }

  /** Opens the sub menus that contain `id`. */
  private expandTo(id: string): void {
    if (!this.doc) return;
    let at = locate(this.doc.items, id);
    let changed = false;
    const next = new Set(this.collapsed);
    while (at?.parent) {
      if (next.delete(at.parent.id)) changed = true;
      at = locate(this.doc.items, at.parent.id);
    }
    if (changed) this.collapsed = next;
  }

  /** Moves the focus to the selected tree row after the next render. */
  focusSelected(): void {
    void this.updateComplete.then(() => {
      const row = this.renderRoot.querySelector(`[role=treeitem][data-id="${CSS.escape(this.selected ?? '')}"]`) as HTMLElement | null;
      row?.focus();
    });
  }

  select(id: string | undefined, focus = false): void {
    this.selected = id;
    this.editing = undefined;
    if (id) this.expandTo(id);
    if (focus) this.focusSelected();
  }

  addItem(fromTree = false): boolean { return !!this.doc && this.apply(addItem(this.doc, this.selected), { fromTree }); }
  addSubItem(fromTree = false): boolean {
    if (!this.doc) return false;
    if (!this.selected) { this.apply({ document: this.doc, changed: false, label: '', error: t('menus.err.noSelection') }); return false; }
    return this.apply(addSubItem(this.doc, this.selected), { fromTree });
  }
  removeSelected(fromTree = false): boolean { return !!this.doc && !!this.selected && this.apply(removeItem(this.doc, this.selected), { fromTree }); }
  moveSelected(delta: -1 | 1, fromTree = false): boolean { return !!this.doc && !!this.selected && this.apply(moveItem(this.doc, this.selected, delta), { fromTree }); }
  indentSelected(fromTree = false): boolean {
    if (!this.doc || !this.selected) return false;
    const r = indentItem(this.doc, this.selected);
    return this.apply(r, { fromTree });
  }
  outdentSelected(fromTree = false): boolean { return !!this.doc && !!this.selected && this.apply(outdentItem(this.doc, this.selected), { fromTree }); }
  duplicateSelected(fromTree = false): boolean { return !!this.doc && !!this.selected && this.apply(duplicateItem(this.doc, this.selected), { fromTree }); }

  /** Drag and drop (and its tests): moves the dragged item before, after or into the target. */
  dropOn(targetId: string, position: DropPosition, dragId = this.dragId): boolean {
    this.dropHint = undefined;
    this.dragId = undefined;
    if (!this.doc || !dragId) return false;
    return this.apply(moveItemTo(this.doc, dragId, targetId, position));
  }

  /** A form field of the selected item. */
  updateSelected(patch: ItemPatch, label: string, mergeKey?: string): boolean {
    if (!this.doc || !this.selected) return false;
    return this.apply(updateItem(this.doc, this.selected, patch, label, mergeKey), { announce: false });
  }

  setType(type: MenuLinkType): boolean {
    if (!this.doc || !this.selected) return false;
    return this.apply(setItemType(this.doc, this.selected, type));
  }

  setSource(source: 'inline' | 'reference'): boolean {
    if (!this.doc || !this.selected) return false;
    return this.apply(setMenuSource(this.doc, this.selected, source));
  }

  /** The default flag: at most one per menu; setting it clears the other one (announced). */
  setDefault(on: boolean): boolean {
    if (!this.doc || !this.selected) return false;
    return this.apply(setDefaultItem(this.doc, this.selected, on));
  }

  updateSettings(patch: Partial<Pick<MenuDocument, 'label' | 'icon' | 'allowedRoles'>>, label: string, mergeKey?: string): boolean {
    if (!this.doc) return false;
    return this.apply(updateMenu(this.doc, patch, label, mergeKey), { announce: false });
  }

  /** Renames the item in the tree (F2 / Enter); an empty label is refused. */
  commitRename(): void {
    const e = this.editing;
    if (!e || !this.doc) return;
    this.editing = undefined;
    const text = e.text.trim();
    if (text === '') {
      this.announce(t('menus.v.labelRequired'), true);
    } else if (this.apply(updateItem(this.doc, e.id, { label: text }, t('menus.cmd.rename')), { announce: false })) {
      this.announce(t('menus.renamed', { label: text }));
    }
    this.select(e.id, true);
  }

  undo(): void {
    const d = this.history?.undo();
    if (!d || !this.history) return;
    this.restore(d);
    this.announce(t('b.undone'));
  }

  redo(): void {
    const d = this.history?.redo();
    if (!d || !this.history) return;
    this.restore(d);
    this.announce(t('b.redone'));
  }

  private restore(d: MenuDocument): void {
    this.doc = d;
    this.editing = undefined;
    const want = this.history?.state?.selected ?? this.selected;
    this.selected = want && locate(d.items, want) ? want : d.items[0]?.id;
    if (this.selected) this.expandTo(this.selected);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Save, conflicts, leaving

  /** Saves (`PUT /menus/{id}` with the revision) unless the client checks find errors. */
  async save(): Promise<boolean> {
    const api = this.client;
    const meta = this.meta;
    const doc = this.doc;
    if (!api || !meta || !doc || !this.history || this.busy) return false;
    const errors = this.clientProblems.filter((p) => p.severity === 'error');
    if (errors.length > 0) {
      this.rightTab = 'problems';
      this.announce(t('menus.saveBlocked', { count: errors.length }), true);
      return false;
    }
    this.busy = 'save';
    try {
      const saved = await api.updateMenu(meta.id, { revision: meta.revision, ...toWire(doc) });
      this.meta = saved;
      this.history.markSaved(doc);
      this.serverProblems = [];
      this.requestUpdate();
      this.announce(t('menus.saved'));
      this.dispatchEvent(new CustomEvent('vs-menu-saved', { detail: { menu: saved }, bubbles: true, composed: true }));
      return true;
    } catch (e) {
      await this.writeFailed(e, doc);
      return false;
    } finally {
      this.busy = undefined;
    }
  }

  private async writeFailed(e: unknown, sent: MenuDocument): Promise<void> {
    const api = this.client;
    if (e instanceof ApiError && e.isStaleRevision && this.meta && api) {
      try {
        const latest = await api.getMenu(this.meta.id);
        this.dialog = { kind: 'conflict', updatedBy: latest.updatedBy ?? '?', updatedAt: latest.updatedAt ?? '', revision: latest.revision };
      } catch (inner) {
        this.announce(describeError(inner), true);
      }
      return;
    }
    if (e instanceof ApiError && (e.status === 400 || e.status === 413)) {
      this.serverProblems = serverProblems(e.details, sent, e.message);
      this.rightTab = 'problems';
      this.announce(t('menus.saveRejected', { count: Math.max(1, e.details.length) }), true);
      return;
    }
    this.announce(describeError(e), true);
  }

  /** The conflict dialog: "Reload" takes the server's menu, "Overwrite" saves on top of it. */
  async resolveConflict(choice: 'reload' | 'overwrite'): Promise<void> {
    const d = this.dialog;
    if (!d || d.kind !== 'conflict' || !this.meta) return;
    this.dialog = undefined;
    if (choice === 'reload') {
      const api = this.client;
      if (!api) return;
      try {
        this.open(await api.getMenu(this.meta.id));
        this.announce(t('menus.reloaded'));
      } catch (e) {
        this.announce(describeError(e), true);
      }
      return;
    }
    this.meta = { ...this.meta, revision: d.revision };
    await this.save();
  }

  /** True when it is fine to leave; asks with "Save and leave", "Leave without saving", "Stay" when dirty. */
  confirmLeave(): Promise<boolean> {
    if (this.leaveQuestion) return this.leaveQuestion;
    if (!this.isDirty) return Promise.resolve(true);
    const question = new Promise<boolean>((resolve) => {
      this.dialog = { kind: 'leave', resolve };
    }).finally(() => {
      if (this.leaveQuestion === question) this.leaveQuestion = undefined;
    });
    this.leaveQuestion = question;
    return question;
  }

  /** Discards unsaved changes ("Leave without saving"). */
  discardChanges(): void {
    this.history?.markSaved();
    this.requestUpdate();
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
    this.dispatchEvent(new CustomEvent('vs-menu-editor-close', { bubbles: true, composed: true }));
  }

  // -------------------------------------------------------------------------------------------------------------
  // Preview as

  /** On the first visit of the tab: the caller's own roles are the preselected role set. */
  private preparePreview(): void {
    if (this.preview.roles !== undefined) return;
    const own = this.session?.roles ?? [];
    this.preview = { ...this.preview, roles: [...own], own: [...own] };
    const api = this.client;
    api?.ownClientRoles().then((roles) => {
      // Only while the user has not changed the preselection yet.
      const untouched = JSON.stringify(this.preview.roles) === JSON.stringify(this.preview.own);
      this.preview = { ...this.preview, own: roles, ...(untouched ? { roles: [...roles] } : {}) };
    }, () => undefined);
  }

  /**
   * "Preview as" with the chosen role set: the stored menu (`POST /menus/{id}/preview`), or, with unsaved changes,
   * the menu as edited (`POST /menus/preview`), so the preview always shows what the editor shows.
   */
  async runPreview(): Promise<void> {
    const api = this.client;
    const meta = this.meta;
    const doc = this.doc;
    if (!api || !meta || !doc) return;
    const unsaved = this.isDirty;
    const body = { roles: this.preview.roles ?? [], superUser: this.preview.superUser };
    this.preview = { ...this.preview, busy: true, error: '' };
    try {
      const result = unsaved
        ? await api.previewUnsavedMenu({ menu: { name: meta.name, ...toWire(doc) }, ...body })
        : await api.previewMenu(meta.id, body);
      this.preview = { ...this.preview, busy: false, result, unsaved };
      this.announce(t('menus.preview.shown', { count: result.items.length }));
    } catch (e) {
      this.preview = { ...this.preview, busy: false, error: describeError(e) };
      this.announce(describeError(e), true);
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Keyboard

  /** Editor wide keys: Ctrl+S saves; Ctrl+Z / Ctrl+Y (Ctrl+Shift+Z) undo and redo outside text fields. */
  onKeyDown(e: KeyboardEvent): void {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && !e.altKey && key === 's') {
      e.preventDefault();
      void this.save();
      return;
    }
    if (this.dialog || isEditable(e.composedPath()[0])) return;
    if (mod && !e.altKey && key === 'z' && !e.shiftKey) { e.preventDefault(); this.undo(); return; }
    if (mod && !e.altKey && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); this.redo(); }
  }

  /** The tree's keys (a roving tab index tree, see the module comment). */
  onTreeKey(e: KeyboardEvent): void {
    if (!this.doc || this.editing) return;
    const row = (e.target as HTMLElement).closest('[role=treeitem]') as HTMLElement | null;
    const id = row?.dataset['id'];
    if (!id) return;
    const rows = [...this.renderRoot.querySelectorAll<HTMLElement>('[role=treeitem]')];
    const at = rows.indexOf(row as HTMLElement);
    const go = (i: number): void => {
      const target = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (target?.dataset['id']) this.select(target.dataset['id'], true);
    };
    const item = locate(this.doc.items, id);
    if (!item) return;
    const handled = (): void => { e.preventDefault(); e.stopPropagation(); };
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      if (e.key === 'ArrowUp') { handled(); this.selected = id; this.moveSelected(-1, true); }
      else if (e.key === 'ArrowDown') { handled(); this.selected = id; this.moveSelected(1, true); }
      else if (e.key === 'ArrowRight') { handled(); this.selected = id; this.indentSelected(true); }
      else if (e.key === 'ArrowLeft') { handled(); this.selected = id; this.outdentSelected(true); }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') { handled(); this.selected = id; this.duplicateSelected(true); return; }
    if (e.ctrlKey || e.metaKey) return;
    switch (e.key) {
      case 'ArrowDown': handled(); go(at + 1); break;
      case 'ArrowUp': handled(); go(at - 1); break;
      case 'Home': handled(); go(0); break;
      case 'End': handled(); go(rows.length - 1); break;
      case 'ArrowRight': {
        handled();
        const expandable = isInlineMenu(item.item) && (item.item.items?.length ?? 0) > 0;
        if (expandable && this.collapsed.has(id)) this.toggle(id, true);
        else if (expandable) go(at + 1);
        break;
      }
      case 'ArrowLeft': {
        handled();
        const expandable = isInlineMenu(item.item) && (item.item.items?.length ?? 0) > 0;
        if (expandable && !this.collapsed.has(id)) this.toggle(id, false);
        else if (item.parent) this.select(item.parent.id, true);
        break;
      }
      case 'Delete': handled(); this.selected = id; this.removeSelected(true); break;
      case 'Insert': handled(); this.selected = id; this.addItem(true); break;
      case 'F2':
      case 'Enter': handled(); this.editing = { id, text: item.item.label }; this.selected = id; break;
      default: break;
    }
  }

  /** Expands or collapses an inline sub menu of the tree (announced). */
  toggle(id: string, open: boolean): void {
    const next = new Set(this.collapsed);
    if (open) next.delete(id);
    else next.add(id);
    this.collapsed = next;
    const item = this.doc ? locate(this.doc.items, id)?.item : undefined;
    this.announce(t(open ? 'menus.expanded' : 'menus.collapsed', { label: item?.label ?? '' }));
    this.focusSelected();
  }

  /** Where a drag over `row` would drop: into a sub menu in its middle half, else before or after. */
  dropPositionFor(e: DragEvent, row: HTMLElement, item: MenuItem): DropPosition {
    const r = this.rectOf(row);
    const y = e.clientY - r.top;
    const h = r.height || 1;
    if (isInlineMenu(item) && y > h * 0.25 && y < h * 0.75) return 'inside';
    return y < h / 2 ? 'before' : 'after';
  }

  override render(): unknown {
    return renderEditor(this);
  }
}

/** Every `MENU` item with a destination (a reference to another menu). */
function allMenuReferences(items: readonly MenuItem[]): MenuItem[] {
  const out: MenuItem[] = [];
  const walk = (list: readonly MenuItem[]): void => {
    for (const i of list) {
      if (i.linkType === 'MENU' && i.destination) out.push(i);
      if (i.items) walk(i.items);
    }
  };
  walk(items);
  return out;
}

const ELEMENTS: ReadonlyArray<[string, CustomElementConstructor]> = [
  ['vs-menu-preview', VsMenuPreview],
  ['or-menu-editor', OrMenuEditor],
];
for (const [name, ctor] of ELEMENTS) {
  if (!customElements.get(name)) customElements.define(name, ctor);
}
