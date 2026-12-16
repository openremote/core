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
 * `<or-themes-list>` and `<or-states-list>` (docs/presentation.md): the Themes and States tabs of the views page, in the
 * menus list's style and part of the main chunk. Search (`?q=`), Refresh, New (name with the live check of views,
 * display name; a state definition also takes its base type and starts with two example rules), Duplicate (reads the
 * full object and creates a copy under a free name), Delete with confirmation. A theme in use answers 409 `IN_USE`:
 * the dialog lists the views that use it and offers "Delete anyway" (`force=true`, the views fall back). The realm's
 * default theme carries a "Default" badge.
 *
 * Opening one sends `vs-open-theme` (`{theme}`) or `vs-open-state` (`{state}`); the views page turns it into the route.
 */
import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from 'lit';
import { live } from 'lit/directives/live.js';
import { ApiError, describeError, inUseOf, type InUse, type PresentationApi } from '../core/api.js';
import { apiFor, type Session } from '../core/session.js';
import { STATE_BASE_TYPES, type StateBaseType } from '../core/states.js';
import type { StateSummary, ThemeSummary } from '../core/types.js';
import { stateEditHash, themeEditHash } from '../shell/routes.js';
import { copyName, definitionNameProblem } from '../presentation/theme-model.js';
import { rulesToWire, starterRules } from '../presentation/state-model.js';
import { dialogKeyAction } from '../ui/a11y.js';
import { icon } from '../ui/icons.js';
import { renderInUse, renderInUseFooter } from '../ui/in-use.js';
import { t } from '../ui/i18n.js';
import { baseStyles } from '../ui/styles.js';

type Row = ThemeSummary | StateSummary;

type ListDialog<T extends Row> =
  | { kind: 'new' | 'duplicate'; source?: T; name: string; displayName: string; baseType: StateBaseType; touched: boolean; error: string; busy: boolean }
  | { kind: 'delete'; item: T; error: string; busy: boolean; inUse?: InUse; confirming?: boolean };

const listStyles = css`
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
  td.name a { color: inherit; font-weight: 500; }
  td.name .cut, td .cut { display: inline-block; max-width: 28ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
  td.num { text-align: right; font-variant-numeric: tabular-nums; }
  .chip.default-chip { border-color: var(--vs-primary); margin-left: 6px; }
  ul.details { margin: 6px 0 0; padding-left: 18px; max-height: 180px; overflow: auto; }
  fieldset.base { display: flex; gap: 16px; flex-wrap: wrap; border: 1px solid var(--vs-border); border-radius: 4px; padding: 6px 10px 8px; margin: 0; }
  fieldset.base legend { font-size: 12px; font-weight: 500; padding: 0 4px; }
  .check { display: inline-flex; gap: 6px; align-items: center; font-size: 13px; }
`;

abstract class PresentationList<T extends Row> extends LitElement {
  static override properties = {
    session: { attribute: false },
    api: { attribute: false },
    items: { state: true },
    query: { state: true },
    state: { state: true },
    dialog: { state: true },
    notice: { state: true },
  };

  declare session: Session | undefined;
  declare api: PresentationApi | undefined;
  declare items: T[];
  declare query: string;
  declare state: { loading: boolean; error: string };
  declare dialog: ListDialog<T> | undefined;
  declare notice: string;

  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  private requestSeq = 0;

  static override styles = [baseStyles, listStyles];

  constructor() {
    super();
    this.items = [];
    this.query = '';
    this.state = { loading: false, error: '' };
    this.dialog = undefined;
    this.notice = '';
  }

  protected abstract readonly kind: 'theme' | 'state';
  protected abstract fetch(api: PresentationApi, q: string): Promise<T[]>;
  protected abstract create(api: PresentationApi, d: Extract<ListDialog<T>, { kind: 'new' | 'duplicate' }>): Promise<{ name: string }>;
  protected abstract removeItem(api: PresentationApi, item: T, force: boolean): Promise<void>;
  protected abstract renderTable(w: boolean): TemplateResult;
  protected abstract hash(name: string): string;

  protected get client(): PresentationApi | undefined {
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
      const items = await this.fetch(api, this.query.trim());
      if (seq !== this.requestSeq) return;
      this.items = [...items].sort((a, b) => a.name.localeCompare(b.name));
      this.state = { loading: false, error: '' };
    } catch (e) {
      if (seq !== this.requestSeq) return;
      this.state = { loading: false, error: describeError(e) };
    }
  }

  protected onSearch(e: Event): void {
    this.query = (e.target as HTMLInputElement).value;
    if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => void this.load(), 300);
  }

  /** Asks the views page to open an editor. */
  open(name: string): void {
    const detail = this.kind === 'theme' ? { theme: name } : { state: name };
    this.dispatchEvent(new CustomEvent(`vs-open-${this.kind}`, { detail, bubbles: true, composed: true, cancelable: true }));
  }

  openNew(): void {
    this.dialog = { kind: 'new', name: '', displayName: '', baseType: 'NUMBER', touched: false, error: '', busy: false };
  }

  openDuplicate(item: T): void {
    this.dialog = { kind: 'duplicate', source: item, name: copyName(item.name, this.items.map((i) => i.name)),
      displayName: t('th.copyOf', { name: item.displayName || item.name }), baseType: 'NUMBER', touched: false, error: '', busy: false };
  }

  openDelete(item: T): void {
    this.dialog = { kind: 'delete', item, error: '', busy: false };
  }

  async submit(): Promise<void> {
    const d = this.dialog;
    const api = this.client;
    if (!d || d.kind === 'delete' || !api) return;
    const problem = definitionNameProblem(d.name) ?? (d.displayName.trim() ? undefined : t('th.displayNameRequired'));
    if (problem) { this.dialog = { ...d, touched: true, error: problem }; return; }
    this.dialog = { ...d, busy: true, error: '' };
    try {
      const created = await this.create(api, d);
      this.dialog = undefined;
      this.notice = t('pl.created', { name: created.name });
      this.open(created.name);
    } catch (e) {
      const now = this.dialog as ListDialog<T> | undefined;
      const cur = now && now.kind !== 'delete' ? now : d;
      this.dialog = { ...cur, busy: false, touched: true, error: e instanceof ApiError && e.status === 409 ? t('th.nameTaken') : describeError(e) };
    }
  }

  /**
   * Delete. A 409 `IN_USE` lists the views that use the definition and offers "Delete anyway" behind a second
   * confirmation (`force`); a stale revision and other errors are shown as before.
   */
  async confirmDelete(force = false): Promise<void> {
    const d = this.dialog;
    const api = this.client;
    if (!d || d.kind !== 'delete' || !api || d.busy) return;
    this.dialog = { ...d, busy: true, error: '' };
    try {
      await this.removeItem(api, d.item, force);
      this.dialog = undefined;
      this.notice = t('pl.deleted', { name: d.item.name });
      await this.load();
    } catch (e) {
      const inUse = inUseOf(e);
      if (inUse) this.dialog = { ...d, busy: false, inUse, confirming: false };
      else this.dialog = { ...d, busy: false, inUse: undefined, confirming: false, error: e instanceof ApiError && e.isStaleRevision ? t('pl.deleteStale') : describeError(e) };
    }
  }

  protected cancelDialog(): void {
    this.dialog = undefined;
  }

  protected onDialogKey(e: KeyboardEvent): void {
    const action = dialogKeyAction(e);
    const d = this.dialog;
    if (!action || !d) return;
    e.preventDefault();
    e.stopPropagation();
    if (action === 'cancel') this.cancelDialog();
    else if (d.kind !== 'delete') void this.submit();
  }

  /** Name cell: a link to the editor (W) or the name. */
  protected nameCell(item: T, w: boolean, extra: unknown = nothing): TemplateResult {
    return html`<td class="name mono">${w ? html`<a href=${this.hash(item.name)} title=${item.name}
      @click=${(e: Event) => { e.preventDefault(); this.open(item.name); }}><span class="cut">${item.name}</span></a>` : html`<span class="cut" title=${item.name}>${item.name}</span>`}${extra}</td>`;
  }

  protected updatedCell(item: T): TemplateResult {
    return html`<td>${item.updatedAt ? new Date(item.updatedAt).toLocaleString() : ''}${item.updatedBy
      ? html`<div class="hint by" title=${item.updatedBy}>${item.updatedBy}</div>` : nothing}</td>`;
  }

  protected actionsCell(item: T, w: boolean): TemplateResult {
    const label = item.displayName || item.name;
    return html`<td><div class="actions">${w ? html`
      <a class="btn small" href=${this.hash(item.name)} data-action="edit" aria-label=${t('pl.editAria', { name: label })}
        @click=${(e: Event) => { e.preventDefault(); this.open(item.name); }}>${icon('edit')}${t('menus.edit')}</a>
      <button class="btn small" data-action="duplicate" aria-label=${t('pl.duplicateAria', { name: label })} @click=${() => this.openDuplicate(item)}>${icon('duplicate')}${t('th.duplicate')}</button>
      <button class="btn small danger" data-action="delete" aria-label=${t('pl.deleteAria', { name: label })} @click=${() => this.openDelete(item)}>${icon('delete')}${t('common.delete')}</button>`
      : html`<a class="btn small" href=${this.hash(item.name)} data-action="view" @click=${(e: Event) => { e.preventDefault(); this.open(item.name); }}>${icon('view')}${t('pl.view')}</a>`}
    </div></td>`;
  }

  protected abstract readonly texts: {
    title: string; intro: string; search: string; new: string; empty: string; emptySearch: string; newTitle: string; deleteTitle: string;
    deleteText: (name: string) => string; readOnly: string;
  };

  private renderDialog(): unknown {
    const d = this.dialog;
    if (!d) return nothing;
    const x = this.texts;
    if (d.kind === 'delete') {
      const name = d.item.name;
      const inUse = d.inUse;
      return html`<header>${x.deleteTitle}</header>
        <div class="body"><p>${x.deleteText(name)}</p>
          ${inUse ? renderInUse(inUse, !!d.confirming, { onNavigate: () => this.cancelDialog() }) : nothing}
          ${d.error ? html`<div class="notice error" role="alert" data-delete-error>${d.error}</div>` : nothing}</div>
        <footer>${inUse
          ? renderInUseFooter({ busy: d.busy, confirming: !!d.confirming, cancel: () => this.cancelDialog(),
            arm: () => { const cur = this.dialog; if (cur?.kind === 'delete') this.dialog = { ...cur, confirming: true }; },
            force: () => void this.confirmDelete(true) })
          : html`<button class="btn" autofocus @click=${() => this.cancelDialog()}>${t('common.cancel')}</button>
            <button class="btn danger" data-action="confirm-delete" ?disabled=${d.busy} @click=${() => void this.confirmDelete(false)}>${icon('delete')}${t('common.delete')}</button>`}</footer>`;
    }
    const set = (patch: Partial<typeof d>): void => {
      const cur = this.dialog;
      if (cur && cur.kind !== 'delete') this.dialog = { ...cur, ...patch, error: '' };
    };
    const liveProblem = d.touched || d.name !== '' ? definitionNameProblem(d.name) ?? '' : '';
    const shown = d.error || liveProblem;
    return html`<header>${d.kind === 'duplicate' ? t('pl.duplicateTitle', { name: d.source?.name ?? '' }) : x.newTitle}</header>
      <div class="body">
        <div class="field"><label for="pl-name">${t('dialog.name')}</label>
          <input id="pl-name" type="text" class="mono" autofocus autocomplete="off" spellcheck="false" .value=${live(d.name)}
            aria-invalid=${shown ? 'true' : 'false'} aria-describedby="pl-name-hint${shown ? ' pl-error' : ''}"
            @input=${(e: Event) => set({ name: (e.target as HTMLInputElement).value })} @blur=${() => set({ touched: true })}>
          <span id="pl-name-hint" class="hint">${t('pl.nameHint')}</span></div>
        <div class="field"><label for="pl-display">${t('th.displayName')}</label>
          <input id="pl-display" type="text" .value=${live(d.displayName)} @input=${(e: Event) => set({ displayName: (e.target as HTMLInputElement).value })}></div>
        ${this.kind === 'state' && d.kind === 'new' ? html`<fieldset class="base"><legend>${t('st.baseType')}</legend>
          ${STATE_BASE_TYPES.map((b) => html`<label class="check"><input type="radio" name="pl-base" value=${b} .checked=${d.baseType === b}
            @change=${() => set({ baseType: b })}>${t(`st.base.${b}` as 'st.base.NUMBER')}</label>`)}</fieldset>
          <span class="hint">${t('pl.stateStarter')}</span>` : nothing}
        ${shown ? html`<div id="pl-error" class="error-text" role="alert">${shown}</div>` : nothing}
      </div>
      <footer><button class="btn" @click=${() => this.cancelDialog()}>${t('common.cancel')}</button>
        <button class="btn primary" data-action="create" ?disabled=${d.busy} @click=${() => void this.submit()}>${d.kind === 'duplicate' ? t('th.duplicate') : t('menus.create')}</button></footer>`;
  }

  override render(): unknown {
    const w = this.canWrite;
    const x = this.texts;
    return html`
      <div class="toolbar">
        <h2>${x.title}</h2>
        <span class="spacer"></span>
        <input type="search" aria-label=${x.search} placeholder=${x.search} .value=${this.query} @input=${this.onSearch}>
        <button class="btn" @click=${() => void this.load()}>${icon('restart')}${t('common.refresh')}</button>
        ${w ? html`<button class="btn primary" data-action="new" @click=${() => this.openNew()}>${icon('add')}${x.new}</button>` : nothing}
      </div>
      <div class="content">
        <div class="sr-only" role="status" aria-live="polite">${this.notice}</div>
        <p class="hint">${x.intro}</p>
        ${!w ? html`<div class="notice" role="note">${icon('info')} ${x.readOnly}</div>` : nothing}
        ${this.state.error ? html`<div class="notice error" role="alert">${this.state.error}</div>` : nothing}
        <div class="card" aria-busy=${this.state.loading ? 'true' : 'false'}>
          ${this.items.length === 0
            ? html`<div class="empty">${this.state.loading ? t('common.loading') : this.query ? x.emptySearch : x.empty}
              ${!this.state.loading && !this.query && w ? html`<button class="btn primary" @click=${() => this.openNew()}>${icon('add')}${x.new}</button>` : nothing}</div>`
            : this.renderTable(w)}
        </div>
      </div>
      <dialog aria-label=${t('dialog.aria')} @close=${() => this.cancelDialog()} @keydown=${(e: KeyboardEvent) => this.onDialogKey(e)}>${this.renderDialog()}</dialog>
    `;
  }
}

export class OrThemesList extends PresentationList<ThemeSummary> {
  protected readonly kind = 'theme' as const;

  protected get texts(): PresentationList<ThemeSummary>['texts'] {
    return {
      title: t('th.listTitle'), intro: t('th.intro'), search: t('th.search'), new: t('th.new'), empty: t('th.empty'),
      emptySearch: t('th.emptySearch', { q: this.query }), newTitle: t('th.newTitle'), deleteTitle: t('th.deleteTitle'),
      deleteText: (name) => t('th.deleteText', { name }), readOnly: t('th.readOnlyList'),
    };
  }

  protected hash(name: string): string { return themeEditHash(name); }

  protected fetch(api: PresentationApi, q: string): Promise<ThemeSummary[]> {
    return api.listThemes(q ? { q } : {});
  }

  protected async create(api: PresentationApi, d: Extract<ListDialog<ThemeSummary>, { kind: 'new' | 'duplicate' }>): Promise<{ name: string }> {
    if (d.kind === 'duplicate' && d.source) {
      const full = await api.getTheme(d.source.id);
      return api.createTheme({ name: d.name.trim(), displayName: d.displayName.trim(), tokens: { ...(full.tokens ?? {}) },
        ...(full.description ? { description: full.description } : {}) });
    }
    return api.createTheme({ name: d.name.trim(), displayName: d.displayName.trim(), tokens: {} });
  }

  protected async removeItem(api: PresentationApi, item: ThemeSummary, force: boolean): Promise<void> {
    const revision = item.revision ?? (await api.getTheme(item.id)).revision;
    await api.deleteTheme(item.id, revision, force);
  }

  protected renderTable(w: boolean): TemplateResult {
    return html`<table class="grid">
      <caption class="sr-only">${t('th.listTitle')}</caption>
      <thead><tr><th scope="col">${t('menus.col.name')}</th><th scope="col">${t('th.displayName')}</th><th scope="col">${t('th.col.tokens')}</th>
        <th scope="col">${t('th.col.usedBy')}</th><th scope="col">${t('menus.col.updated')}</th><th scope="col"><span class="sr-only">${t('menus.col.actions')}</span></th></tr></thead>
      <tbody>${this.items.map((m) => html`<tr data-theme=${m.name}>
        ${this.nameCell(m, w, m.isDefault ? html`<span class="chip default-chip" title=${t('th.defaultHint')}>${t('th.defaultBadge')}</span>` : nothing)}
        <td><span class="cut" title=${m.displayName}>${m.displayName}</span></td>
        <td class="num">${m.tokenCount ?? ''}</td>
        <td class="num">${typeof m.usedBy === 'number' ? m.usedBy : ''}</td>
        ${this.updatedCell(m)}
        ${this.actionsCell(m, w)}
      </tr>`)}</tbody>
    </table>`;
  }
}

export class OrStatesList extends PresentationList<StateSummary> {
  protected readonly kind = 'state' as const;

  protected get texts(): PresentationList<StateSummary>['texts'] {
    return {
      title: t('st.listTitle'), intro: t('st.intro'), search: t('st.search'), new: t('st.new'), empty: t('st.empty'),
      emptySearch: t('st.emptySearch', { q: this.query }), newTitle: t('st.newTitle'), deleteTitle: t('st.deleteTitle'),
      deleteText: (name) => t('st.deleteText', { name }), readOnly: t('st.readOnlyList'),
    };
  }

  protected hash(name: string): string { return stateEditHash(name); }

  protected fetch(api: PresentationApi, q: string): Promise<StateSummary[]> {
    return api.listStates(q ? { q } : {});
  }

  protected async create(api: PresentationApi, d: Extract<ListDialog<StateSummary>, { kind: 'new' | 'duplicate' }>): Promise<{ name: string }> {
    if (d.kind === 'duplicate' && d.source) {
      const full = await api.getState(d.source.id);
      return api.createState({ name: d.name.trim(), displayName: d.displayName.trim(), baseType: full.baseType, rules: full.rules,
        ...(full.description ? { description: full.description } : {}) });
    }
    const doc = { displayName: d.displayName, description: '', baseType: d.baseType, rules: starterRules(d.baseType) };
    return api.createState({ name: d.name.trim(), displayName: d.displayName.trim(), baseType: d.baseType, rules: rulesToWire(doc) });
  }

  protected async removeItem(api: PresentationApi, item: StateSummary, force: boolean): Promise<void> {
    const revision = item.revision ?? (await api.getState(item.id)).revision;
    await (force ? api.deleteState(item.id, revision, true) : api.deleteState(item.id, revision));
  }

  protected renderTable(w: boolean): TemplateResult {
    return html`<table class="grid">
      <caption class="sr-only">${t('st.listTitle')}</caption>
      <thead><tr><th scope="col">${t('menus.col.name')}</th><th scope="col">${t('th.displayName')}</th><th scope="col">${t('st.baseType')}</th>
        <th scope="col">${t('st.col.rules')}</th><th scope="col">${t('states.col.usedBy')}</th><th scope="col">${t('menus.col.updated')}</th><th scope="col"><span class="sr-only">${t('menus.col.actions')}</span></th></tr></thead>
      <tbody>${this.items.map((m) => html`<tr data-state=${m.name}>
        ${this.nameCell(m, w)}
        <td><span class="cut" title=${m.displayName}>${m.displayName}</span></td>
        <td>${t(`st.base.${m.baseType}` as 'st.base.NUMBER')}</td>
        <td class="num">${m.ruleCount ?? ''}</td>
        <td class="num" data-col="used-by">${typeof m.usedBy === 'number' ? m.usedBy : ''}</td>
        ${this.updatedCell(m)}
        ${this.actionsCell(m, w)}
      </tr>`)}</tbody>
    </table>`;
  }
}

const ELEMENTS: ReadonlyArray<[string, CustomElementConstructor]> = [['or-themes-list', OrThemesList], ['or-states-list', OrStatesList]];
for (const [name, ctor] of ELEMENTS) {
  if (!customElements.get(name)) customElements.define(name, ctor);
}
