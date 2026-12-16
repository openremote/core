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
 * `<or-menus-list>` (docs/navigation.md, "Menus", docs/views.md, "The View Builder"): the Menus tab of the views page: the realm's menus (name, label,
 * updated) with search (`GET /menus?q=`), New (name with the same live check as views, label and icon) and Delete
 * (a 409 names the menus that reference this one as a sub menu). It is part of the main chunk; opening a menu sends
 * `vs-open-menu` (`{menu}`), which the views page turns into the route `#/views/menus/<name>`. The list shows
 * the counts `GET /menus` returns (`itemCount`, `usedBy`), a delete answered with `IN_USE` lists the users and offers
 * "Delete anyway" behind a second confirmation, and "Export…" of a row sends `vs-export-request` (`{roots}`) to the
 * views page, which owns the export dialog.
 */
import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { ApiError, describeError, inUseOf, type InUse, type MenusApi } from '../core/api.js';
import { apiFor, type Session } from '../core/session.js';
import { NAME_PATTERN, type MenuSummary } from '../core/types.js';
import { runtimeBackendFor, type RuntimeBackend } from '../runtime/backend.js';
import { isReservedMenuName, menuEditHash } from '../shell/routes.js';
import { dialogKeyAction } from '../ui/a11y.js';
import { DisplayTexts } from '../ui/display-texts.js';
import { iconPicker, iconPickerStyles, iconPreview } from '../ui/icon-picker.js';
import { icon } from '../ui/icons.js';
import { renderInUse, renderInUseFooter } from '../ui/in-use.js';
import { t } from '../ui/i18n.js';
import { baseStyles } from '../ui/styles.js';

type ListDialog =
  | { kind: 'new'; name: string; label: string; icon: string; iconOpen: boolean; touched: boolean; error: string; busy: boolean }
  | { kind: 'delete'; menu: MenuSummary; error: string; referencedBy: string[]; busy: boolean; inUse?: InUse; confirming?: boolean };

/** The problem of a new menu's name (live, as for views), or ''. */
export function menuNameProblem(name: string): string {
  const n = name.trim();
  if (!NAME_PATTERN.test(n)) return t('views.namePattern');
  if (isReservedMenuName(n)) return t('menus.nameReserved');
  return '';
}

export class OrMenusList extends LitElement {
  static override properties = {
    session: { attribute: false },
    api: { attribute: false },
    backend: { attribute: false },
    items: { state: true },
    query: { state: true },
    state: { state: true },
    dialog: { state: true },
    notice: { state: true },
  };

  declare session: Session | undefined;
  declare api: MenusApi | undefined;
  /** Where a label's `[[key]]` texts are read (default: the page wide backend of the session); tests pass a fake. */
  declare backend: RuntimeBackend | undefined;
  declare items: MenuSummary[];
  declare query: string;
  declare state: { loading: boolean; error: string };
  declare dialog: ListDialog | undefined;
  declare notice: string;

  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  private requestSeq = 0;
  /** Labels with `[[key]]` tokens resolved (read once per page, only when a label has a token). */
  private readonly texts = new DisplayTexts(() => this.backend ?? (this.session ? runtimeBackendFor(this.session) : undefined), () => this.requestUpdate());

  static override styles = [baseStyles, iconPickerStyles, css`
    /* A long account name (a service account) is cut, the full name is its title: it cannot push the actions. */
    .hint.by { max-width: 18ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    :host { display: flex; flex-direction: column; min-height: 0; flex: 1 1 auto; }
    .toolbar { display: flex; gap: 8px; align-items: center; padding: 6px 12px; background: var(--vs-surface); border-bottom: 1px solid var(--vs-border); min-height: 46px; flex-wrap: wrap; }
    .toolbar h2 { font-size: 16px; font-weight: 500; margin: 0; }
    .toolbar .spacer { flex: 1; }
    .toolbar input { width: min(320px, 40vw); }
    .content { flex: 1 1 auto; overflow: auto; padding: 12px; display: grid; gap: 12px; align-content: start; }
    .card { background: var(--vs-surface); border: 1px solid var(--vs-border); border-radius: 4px; }
    .empty { padding: 14px 12px; color: var(--vs-muted); display: grid; gap: 8px; justify-items: start; }
    .actions { display: flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
    td.name a { color: inherit; font-weight: 500; display: inline-flex; gap: 6px; align-items: center; }
    td.name svg.icon { width: 18px; height: 18px; fill: currentColor; }
  `];

  constructor() {
    super();
    this.items = [];
    this.query = '';
    this.state = { loading: false, error: '' };
    this.dialog = undefined;
    this.notice = '';
  }

  private get client(): MenusApi | undefined {
    return this.api ?? (this.session ? apiFor(this.session) : undefined);
  }

  get canWrite(): boolean {
    return this.session?.can.writeViews === true;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if ((changed.has('session') || changed.has('api')) && this.session) void this.load();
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

  async load(): Promise<void> {
    const api = this.client;
    if (!api) return;
    const seq = ++this.requestSeq;
    this.state = { loading: true, error: '' };
    try {
      const q = this.query.trim();
      const items = await api.listMenus(q ? { q } : {});
      if (seq !== this.requestSeq) return;
      this.items = [...items].sort((a, b) => a.name.localeCompare(b.name));
      this.state = { loading: false, error: '' };
    } catch (e) {
      if (seq !== this.requestSeq) return;
      this.state = { loading: false, error: describeError(e) };
    }
  }

  private onSearch(e: Event): void {
    this.query = (e.target as HTMLInputElement).value;
    if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => void this.load(), 300);
  }

  /** Asks the views page to open a menu in the editor. */
  open(name: string): void {
    this.dispatchEvent(new CustomEvent('vs-open-menu', { detail: { menu: name }, bubbles: true, composed: true, cancelable: true }));
  }

  openNew(): void {
    this.dialog = { kind: 'new', name: '', label: '', icon: '', iconOpen: false, touched: false, error: '', busy: false };
  }

  openDelete(menu: MenuSummary): void {
    this.dialog = { kind: 'delete', menu, error: '', referencedBy: [], busy: false };
  }

  /** "Export…" of a row: the views page opens the export dialog with this menu chosen. */
  requestExport(menu: MenuSummary): void {
    this.dispatchEvent(new CustomEvent('vs-export-request', { detail: { roots: [{ kind: 'menu', name: menu.name }] }, bubbles: true, composed: true, cancelable: true }));
  }

  /** New: `POST /menus`, then the editor of the new menu. */
  async create(): Promise<void> {
    const d = this.dialog;
    const api = this.client;
    if (!d || d.kind !== 'new' || !api) return;
    const problem = menuNameProblem(d.name);
    if (problem) { this.dialog = { ...d, touched: true, error: problem }; return; }
    this.dialog = { ...d, busy: true, error: '' };
    try {
      const menu = await api.createMenu({
        name: d.name.trim(), items: [],
        ...(d.label.trim() ? { label: d.label.trim() } : {}), ...(d.icon ? { icon: d.icon } : {}),
      });
      this.dialog = undefined;
      this.notice = t('menus.created', { name: menu.name });
      this.open(menu.name);
    } catch (e) {
      const cur = this.dialog?.kind === 'new' ? this.dialog : d;
      this.dialog = { ...cur, busy: false, touched: true, error: e instanceof ApiError && e.status === 409 ? t('menus.nameTaken') : describeError(e) };
    }
  }

  /**
   * Delete. A 409 `IN_USE` lists the views and menus that use this one and offers "Delete anyway" behind a second
   * confirmation (`force`); another 409 lists the referencing menus (`details[].path` are their names).
   */
  async deleteMenu(force = false): Promise<void> {
    const d = this.dialog;
    const api = this.client;
    if (!d || d.kind !== 'delete' || !api || d.busy) return;
    this.dialog = { ...d, busy: true, error: '', referencedBy: [] };
    try {
      await (force ? api.deleteMenu(d.menu.id, true) : api.deleteMenu(d.menu.id));
      this.dialog = undefined;
      this.notice = t('menus.deleted', { name: d.menu.name });
      await this.load();
    } catch (e) {
      const inUse = inUseOf(e);
      if (inUse) {
        this.dialog = { ...d, busy: false, error: '', referencedBy: [], inUse, confirming: false };
      } else if (e instanceof ApiError && e.status === 409) {
        const names = [...new Set(e.details.map((x) => x.path).filter(Boolean))];
        this.dialog = { ...d, busy: false, error: t('menus.deleteReferenced', { name: d.menu.name }), referencedBy: names };
      } else {
        this.dialog = { ...d, busy: false, error: describeError(e), referencedBy: [] };
      }
    }
  }

  private cancelDialog(): void {
    this.dialog = undefined;
  }

  private onDialogKey(e: KeyboardEvent): void {
    const action = dialogKeyAction(e);
    const d = this.dialog;
    if (!action || !d) return;
    // Enter in the icon grid chooses the icon (its buttons are not submitted by dialogKeyAction anyway).
    e.preventDefault();
    e.stopPropagation();
    if (action === 'cancel') this.cancelDialog();
    else if (d.kind === 'new') void this.create();
  }

  private renderDialog(): unknown {
    const d = this.dialog;
    if (!d) return nothing;
    if (d.kind === 'delete') {
      const inUse = d.inUse;
      if (inUse) {
        return html`<header>${t('menus.deleteTitle')}</header>
          <div class="body"><p>${t('menus.deleteText', { name: d.menu.name })}</p>
            ${renderInUse(inUse, !!d.confirming, { label: (x) => this.texts.resolve(x), onNavigate: () => this.cancelDialog() })}</div>
          <footer>${renderInUseFooter({ busy: d.busy, confirming: !!d.confirming, cancel: () => this.cancelDialog(),
            arm: () => { const cur = this.dialog; if (cur?.kind === 'delete') this.dialog = { ...cur, confirming: true }; },
            force: () => void this.deleteMenu(true) })}</footer>`;
      }
      return html`<header>${t('menus.deleteTitle')}</header>
        <div class="body"><p>${t('menus.deleteText', { name: d.menu.name })}</p>
          ${d.error ? html`<div class="notice error" role="alert" data-delete-error>${d.error}
            ${d.referencedBy.length ? html`<ul class="details">${d.referencedBy.map((n) => html`<li><a href=${menuEditHash(n)}
              @click=${(e: Event) => { e.preventDefault(); this.dialog = undefined; this.open(n); }}><code>${n}</code></a></li>`)}</ul>` : nothing}</div>` : nothing}</div>
        <footer><button class="btn" autofocus @click=${() => this.cancelDialog()}>${t('common.cancel')}</button>
          <button class="btn danger" data-action="confirm-delete" ?disabled=${d.busy || d.referencedBy.length > 0}
            @click=${() => void this.deleteMenu()}>${icon('delete')}${t('common.delete')}</button></footer>`;
    }
    const set = (patch: Partial<Extract<ListDialog, { kind: 'new' }>>): void => {
      const cur = this.dialog;
      if (cur?.kind === 'new') this.dialog = { ...cur, ...patch, error: '' };
    };
    const live = d.touched || d.name !== '' ? menuNameProblem(d.name) : '';
    const shown = d.error || live;
    return html`<header>${t('menus.newTitle')}</header>
      <div class="body">
        <div class="field"><label for="md-name">${t('dialog.name')}</label>
          <input id="md-name" type="text" autofocus autocomplete="off" spellcheck="false" .value=${d.name}
            aria-invalid=${shown ? 'true' : 'false'} aria-describedby="md-name-hint${shown ? ' md-error' : ''}"
            @input=${(e: Event) => set({ name: (e.target as HTMLInputElement).value })}
            @blur=${() => set({ touched: true })}>
          <span id="md-name-hint" class="hint">${t('menus.nameHint')}</span></div>
        <div class="field"><label for="md-label">${t('menus.label')}</label>
          <input id="md-label" type="text" .value=${d.label} aria-describedby="md-label-hint"
            @input=${(e: Event) => set({ label: (e.target as HTMLInputElement).value })}>
          <span id="md-label-hint" class="hint">${t('menus.labelHint')}</span></div>
        <div class="field"><label for="md-icon">${t('menus.f.icon')}</label>
          ${iconPicker({
            id: 'md-icon', value: d.icon, open: d.iconOpen,
            onInput: (v) => set({ icon: v }), onPick: (v) => set({ icon: v, iconOpen: false }), onToggle: (open) => set({ iconOpen: open }),
          })}</div>
        ${shown ? html`<div id="md-error" class="error-text" role="alert">${shown}</div>` : nothing}
      </div>
      <footer><button class="btn" @click=${() => this.cancelDialog()}>${t('common.cancel')}</button>
        <button class="btn primary" data-action="create" ?disabled=${d.busy} @click=${() => void this.create()}>${t('menus.create')}</button></footer>`;
  }

  override render(): unknown {
    const w = this.canWrite;
    return html`
      <div class="toolbar">
        <h2>${t('menus.title')}</h2>
        <span class="spacer"></span>
        <input type="search" aria-label=${t('menus.search')} placeholder=${t('menus.search')} .value=${this.query} @input=${this.onSearch}>
        <button class="btn" @click=${() => void this.load()}>${icon('restart')}${t('common.refresh')}</button>
        ${w ? html`<button class="btn primary" data-action="new-menu" @click=${() => this.openNew()}>${icon('add')}${t('menus.new')}</button>` : nothing}
      </div>
      <div class="content">
        <div class="sr-only" role="status" aria-live="polite">${this.notice}</div>
        <p class="hint">${t('menus.intro')}</p>
        ${!w ? html`<div class="notice" role="note">${icon('info')} ${t('menus.readOnly')}</div>` : nothing}
        ${this.state.error ? html`<div class="notice error" role="alert">${this.state.error}</div>` : nothing}
        <div class="card" aria-busy=${this.state.loading ? 'true' : 'false'}>
          ${this.items.length === 0
            ? html`<div class="empty">${this.state.loading ? t('common.loading') : this.query ? t('menus.emptySearch', { q: this.query }) : t('menus.empty')}
              ${!this.state.loading && !this.query && w ? html`<button class="btn primary" @click=${() => this.openNew()}>${icon('add')}${t('menus.new')}</button>` : nothing}</div>`
            : html`<table class="grid">
              <caption class="sr-only">${t('menus.title')}</caption>
              <thead><tr><th scope="col">${t('menus.col.name')}</th><th scope="col">${t('menus.col.label')}</th>
                <th scope="col">${t('menus.col.items')}</th><th scope="col">${t('menus.col.usedBy')}</th><th scope="col">${t('menus.col.updated')}</th>
                <th scope="col"><span class="sr-only">${t('menus.col.actions')}</span></th></tr></thead>
              <tbody>${this.items.map((m) => html`<tr data-menu=${m.name}>
                <td class="name mono">${w ? html`<a href=${menuEditHash(m.name)} @click=${(e: Event) => { e.preventDefault(); this.open(m.name); }}>${m.icon ? iconPreview(m.icon, m.label ? this.texts.resolve(m.label) : m.name) : nothing}${m.name}</a>` : m.name}</td>
                <td data-col="label" title=${m.label ?? ''}>${m.label ? this.texts.resolve(m.label) : ''}</td>
                <td data-col="items">${typeof m.itemCount === 'number' ? m.itemCount : ''}</td>
                <td data-col="used-by">${typeof m.usedBy === 'number' ? (m.usedBy ? m.usedBy : html`<span class="muted">${t('menus.unused')}</span>`) : ''}</td>
                <td>${m.updatedAt ? new Date(m.updatedAt).toLocaleString() : ''}${m.updatedBy ? html`<div class="hint by" data-col="updated-by" title=${m.updatedBy}>${m.updatedBy}</div>` : nothing}</td>
                <td><div class="actions">${w ? html`
                  <a class="btn small" href=${menuEditHash(m.name)} data-action="edit" aria-label=${t('menus.editAria', { name: m.name })}
                    @click=${(e: Event) => { e.preventDefault(); this.open(m.name); }}>${icon('edit')}${t('menus.edit')}</a>
                  <button class="btn small" data-action="export" aria-label=${t('pk.exportWhat', { name: m.name })} @click=${() => this.requestExport(m)}>${icon('download')}${t('pk.export')}</button>
                  <button class="btn small danger" data-action="delete" aria-label=${t('menus.deleteAria', { name: m.name })} @click=${() => this.openDelete(m)}>${icon('delete')}${t('common.delete')}</button>` : nothing}
                </div></td>
              </tr>`)}</tbody>
            </table>`}
        </div>
      </div>
      <dialog aria-label=${t('dialog.aria')} @close=${() => this.cancelDialog()} @keydown=${(e: KeyboardEvent) => this.onDialogKey(e)}>${this.renderDialog()}</dialog>
    `;
  }
}

if (!customElements.get('or-menus-list')) customElements.define('or-menus-list', OrMenusList);
