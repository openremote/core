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
 * `<or-menu-editor>` (docs/navigation.md, "Menus") against the in-memory menus API: the keyboard tree with its limits, the item
 * forms per type, the default flag, the role picker with and without the roles call, save with revisions (STALE),
 * server problems by path, undo / redo, and "Preview as" with the real `menu-nav`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrMenuEditor } from '../src/menus/menu-editor.js';
import type { VsMenuPreview } from '../src/menus/menu-preview.js';
import { clearParkedBuilders } from '../src/builder/parking.js';
import { FakeMenus } from './menu-fakes.js';
import { makeBackend, makeSession, tick, until } from './builder-fakes.js';

vi.mock('../src/editor/monaco-setup.js', () => {
  throw new Error('Monaco is not loaded in unit tests');
});

await import('../src/view-studio.js');
await import('../src/menus/menu-editor.js');

const ITEMS = [
  { id: 'i1', label: 'Overview', linkType: 'VIEW', destination: 'overview', icon: 'view-dashboard', isDefault: true },
  { id: 'i2', label: 'Lines', linkType: 'MENU', items: [
    { id: 'i3', label: 'Line 1', linkType: 'VIEW', destination: 'line', params: { line: 1 } },
    { id: 'i4', label: 'Line 2', linkType: 'VIEW', destination: 'line', params: { line: 2 } },
  ] },
  { id: 'i5', label: 'Help', linkType: 'HYPERLINK', destination: 'https://example.com/help', target: '_blank' },
];

function fixture(): FakeMenus {
  const menus = new FakeMenus();
  const overview = menus.views.add('overview', 'Overview', undefined, 'PUBLISHED');
  const line = menus.views.add('line', 'Line detail', undefined, 'PUBLISHED');
  menus.views.add('draft-page', 'Draft page');
  const layout = menus.views.add('frame', 'Frame', { schemaVersion: 1, UI: { Properties: { Id: 'view-root', Type: 'flex-container' },
    Widgets: [{ Properties: { Id: 'menu', Type: 'menu-nav', Menu: 'main' }, Widgets: [] }] } }, 'PUBLISHED');
  (menus.views.views.get(layout.id) as { viewType: string }).viewType = 'LAYOUT';
  (menus.views.views.get(line.id) as { parameters: unknown }).parameters = {
    line: { baseType: 'NUMBER', required: true }, shift: { baseType: 'BOOLEAN' }, title: { baseType: 'STRING', default: 'Line' },
  };
  void overview;
  menus.add('main', ITEMS, { label: 'Main menu' });
  menus.add('other', [{ id: 'x1', label: 'Back to main', linkType: 'MENU', destination: 'main' }]);
  return menus;
}

async function mount(menus: FakeMenus, name = 'main', writeViews = true, wait = writeViews): Promise<OrMenuEditor> {
  const e = document.createElement('or-menu-editor') as OrMenuEditor;
  e.session = makeSession(writeViews);
  e.api = menus.api;
  e.backend = makeBackend(e.session).backend;
  e.menu = name;
  document.body.append(e);
  if (wait) {
    await until(() => e.loadState.kind === 'ready' && Array.isArray(e.views) && Array.isArray(e.menuList) && e.realmRoles !== 'loading', 3000, 'the editor');
    await e.updateComplete;
  }
  return e;
}

const $ = <T extends Element = HTMLElement>(e: OrMenuEditor, sel: string): T => {
  const el = e.renderRoot.querySelector<T>(sel);
  if (!el) throw new Error(`no ${sel}`);
  return el;
};
const row = (e: OrMenuEditor, id: string): HTMLElement => $(e, `[role=treeitem][data-id="${id}"]`);
const rowIds = (e: OrMenuEditor): string[] => [...e.renderRoot.querySelectorAll<HTMLElement>('[role=treeitem]')].map((r) => r.dataset['id'] ?? '');
const ids = (items: readonly { id: string; items?: readonly unknown[] }[]): unknown => items.map((i) => (i.items ? { [i.id]: ids(i.items as never) } : i.id));

async function key(e: OrMenuEditor, id: string, k: string, mods: KeyboardEventInit = {}): Promise<void> {
  row(e, id).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, cancelable: true, ...mods }));
  await e.updateComplete;
  await tick(0);
}

const focusedId = (e: OrMenuEditor): string | undefined => ((e.renderRoot as ShadowRoot).activeElement as HTMLElement | null)?.dataset['id'];
/** The live region after the announcer's delay. */
async function announced(e: OrMenuEditor): Promise<string> {
  await tick(80);
  await e.updateComplete;
  return e.live;
}

function input(el: HTMLInputElement | HTMLSelectElement, value: string, type = 'input'): void {
  el.value = value;
  el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
}

/** Lit's "update scheduled after an update" warning must not appear for the elements under test. */
const litWarnings: string[] = [];
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    const text = args.map(String).join(' ');
    if (/^Element (or-menu-editor|or-menus-list|vs-menu-preview) scheduled an update/.test(text)) litWarnings.push(text);
  });
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  expect(litWarnings.splice(0)).toEqual([]);
  vi.restoreAllMocks();
  document.body.replaceChildren();
  clearParkedBuilders();
});

describe('menu editor: loading', () => {
  it('reads the menu by name and shows the tree as an ARIA tree with one tab stop', async () => {
    const menus = fixture();
    const e = await mount(menus);
    expect(menus.calls.slice(0, 1)).toEqual(['by-name main']);
    expect(rowIds(e)).toEqual(['i1', 'i2', 'i3', 'i4', 'i5']);
    const r2 = row(e, 'i2');
    expect([r2.getAttribute('aria-level'), r2.getAttribute('aria-posinset'), r2.getAttribute('aria-setsize'), r2.getAttribute('aria-expanded')]).toEqual(['1', '2', '3', 'true']);
    expect(row(e, 'i3').getAttribute('aria-level')).toBe('2');
    expect([...e.renderRoot.querySelectorAll('[role=treeitem][tabindex="0"]')].map((x) => (x as HTMLElement).dataset['id'])).toEqual(['i1']);
    expect($(e, '[role=tree]').getAttribute('aria-label')).toBe('Menu items');
    expect(e.isDirty).toBe(false);
    expect(e.renderRoot.querySelector('[data-unsaved]')).toBeNull();
  });

  it('says so for an unknown menu and for a user without write rights', async () => {
    const menus = fixture();
    const e2 = await mount(menus, 'missing', true, false);
    await until(() => e2.loadState.kind === 'notFound', 2000, 'not found');
    expect(e2.renderRoot.textContent).toContain('The menu "missing" was not found.');
    document.body.replaceChildren();
    const e3 = await mount(menus, 'main', false);
    await until(() => e3.loadState.kind === 'forbidden', 2000, 'forbidden');
    expect(e3.renderRoot.textContent).toContain('write:admin');
  });
});

describe('menu editor: keyboard tree', () => {
  it('moves the focus with the arrow keys, Home and End, and collapses / expands sub menus', async () => {
    const e = await mount(fixture());
    row(e, 'i1').focus();
    await key(e, 'i1', 'ArrowDown');
    expect(e.selected).toBe('i2');
    expect(focusedId(e)).toBe('i2');
    await key(e, 'i2', 'ArrowLeft');
    expect(row(e, 'i2').getAttribute('aria-expanded')).toBe('false');
    expect(rowIds(e)).toEqual(['i1', 'i2', 'i5']);
    expect(await announced(e)).toBe('Lines collapsed.');
    await key(e, 'i2', 'ArrowRight');
    expect(rowIds(e)).toEqual(['i1', 'i2', 'i3', 'i4', 'i5']);
    await key(e, 'i2', 'ArrowRight');
    expect(e.selected).toBe('i3');
    await key(e, 'i3', 'ArrowLeft');
    expect(e.selected).toBe('i2');
    await key(e, 'i2', 'End');
    expect(e.selected).toBe('i5');
    await key(e, 'i5', 'Home');
    expect(e.selected).toBe('i1');
    expect(focusedId(e)).toBe('i1');
    expect([...e.renderRoot.querySelectorAll('[role=treeitem][tabindex="0"]')]).toHaveLength(1);
  });

  it('Alt+arrows move, indent and outdent; the focus follows and the change is announced', async () => {
    const e = await mount(fixture());
    await key(e, 'i5', 'ArrowUp', { altKey: true });
    expect(ids(e.doc?.items ?? [])).toEqual(['i1', 'i5', { i2: ['i3', 'i4'] }]);
    expect(focusedId(e)).toBe('i5');
    expect(await announced(e)).toBe('Move up. Help: 2 of 3, level 1.');
    await key(e, 'i5', 'ArrowDown', { altKey: true });
    await key(e, 'i5', 'ArrowRight', { altKey: true });
    expect(ids(e.doc?.items ?? [])).toEqual(['i1', { i2: ['i3', 'i4', 'i5'] }]);
    expect(row(e, 'i5').getAttribute('aria-level')).toBe('2');
    expect(await announced(e)).toBe('Into sub menu. Help: 3 of 3, level 2.');
    await key(e, 'i5', 'ArrowLeft', { altKey: true });
    expect(ids(e.doc?.items ?? [])).toEqual(['i1', { i2: ['i3', 'i4'] }, 'i5']);
    expect(focusedId(e)).toBe('i5');
  });

  it('refuses at the limits with a visible and announced message', async () => {
    const e = await mount(fixture());
    await key(e, 'i1', 'ArrowUp', { altKey: true });
    expect($(e, '[data-tree-message]').textContent).toBe('Overview is already the first item of its level.');
    expect(await announced(e)).toBe('Overview is already the first item of its level.');
    expect(e.liveIsError).toBe(true);
    await key(e, 'i1', 'ArrowLeft', { altKey: true });
    expect(e.treeMessage).toBe('Overview is already on the top level.');
    await key(e, 'i2', 'ArrowRight', { altKey: true });
    expect(e.treeMessage).toBe('The item above, Overview, is not a sub menu with its own items.');
    await key(e, 'i3', 'ArrowRight', { altKey: true });
    expect(e.treeMessage).toBe('Line 1 has no item above it on its level to go into.');
    expect(e.isDirty).toBe(false);
  });

  it('enforces depth 5 and 200 items from the keyboard', async () => {
    const menus = fixture();
    const deep = { id: 'd1', label: 'L1', linkType: 'MENU', items: [{ id: 'd2', label: 'L2', linkType: 'MENU', items: [{ id: 'd3', label: 'L3', linkType: 'MENU',
      items: [{ id: 'd4', label: 'L4', linkType: 'MENU', items: [{ id: 'd5', label: 'L5', linkType: 'MENU', items: [] }] }] }] }] };
    menus.add('deep', [deep, { id: 'z', label: 'Z', linkType: 'VIEW', destination: 'overview' }]);
    menus.add('full', Array.from({ length: 200 }, (_x, i) => ({ id: `v${i}`, label: `V${i}`, linkType: 'VIEW', destination: 'overview' })));
    const e = await mount(menus, 'deep');
    e.select('d5');
    expect(e.addSubItem()).toBe(false);
    expect(e.treeMessage).toBe('Items are nested at most 5 levels deep.');
    document.body.replaceChildren();
    const f = await mount(menus, 'full');
    await key(f, 'v0', 'Insert');
    expect(f.treeMessage).toBe('A menu has at most 200 items.');
    await key(f, 'v0', 'd', { ctrlKey: true });
    expect(f.treeMessage).toBe('A menu has at most 200 items.');
    expect($(f, '.tree-foot').textContent).toContain('200 of at most 200 items');
  });

  it('Insert adds, Ctrl+D duplicates, Delete removes (with the count of sub items), F2 / Enter rename in place', async () => {
    const e = await mount(fixture());
    await key(e, 'i1', 'Insert');
    expect(ids(e.doc?.items ?? [])).toEqual(['i1', 'i6', { i2: ['i3', 'i4'] }, 'i5']);
    expect(focusedId(e)).toBe('i6');
    await key(e, 'i6', 'Delete');
    expect(rowIds(e)).not.toContain('i6');
    await key(e, 'i2', 'd', { ctrlKey: true });
    expect(ids(e.doc?.items ?? [])).toEqual(['i1', { i2: ['i3', 'i4'] }, { i6: ['i7', 'i8'] }, 'i5']);
    await key(e, 'i6', 'Delete');
    expect(await announced(e)).toContain('2 sub items removed with it');
    await key(e, 'i3', 'F2');
    const box = $<HTMLInputElement>(e, 'input.rename');
    expect((e.renderRoot as ShadowRoot).activeElement).toBe(box);
    input(box, 'First line');
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
    await e.updateComplete;
    expect(e.doc?.items[1]?.items?.[0]?.label).toBe('First line');
    await tick(0);
    expect(focusedId(e)).toBe('i3');
    await key(e, 'i3', 'Enter');
    const box2 = $<HTMLInputElement>(e, 'input.rename');
    input(box2, 'Discarded');
    box2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    await e.updateComplete;
    expect(e.doc?.items[1]?.items?.[0]?.label).toBe('First line');
  });

  it('drag and drop is an addition: dropping into a sub menu moves the item', async () => {
    const e = await mount(fixture());
    e.rectOf = () => ({ top: 0, height: 20 });
    const dragStart = new Event('dragstart', { bubbles: true, composed: true }) as DragEvent;
    row(e, 'i5').dispatchEvent(dragStart);
    expect(e.dragId).toBe('i5');
    const over = new Event('dragover', { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(over, 'clientY', { value: 10 });
    row(e, 'i2').dispatchEvent(over);
    await e.updateComplete;
    expect(row(e, 'i2').classList.contains('drop-inside')).toBe(true);
    const drop = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(drop, 'clientY', { value: 10 });
    row(e, 'i2').dispatchEvent(drop);
    await e.updateComplete;
    expect(ids(e.doc?.items ?? [])).toEqual(['i1', { i2: ['i3', 'i4', 'i5'] }]);
  });

  it('the toolbar runs the same commands', async () => {
    const e = await mount(fixture());
    e.select('i3');
    await e.updateComplete;
    $<HTMLButtonElement>(e, '[data-action=down]').click();
    await e.updateComplete;
    expect(e.doc?.items[1]?.items?.map((i) => i.id)).toEqual(['i4', 'i3']);
    expect($<HTMLButtonElement>(e, '[data-action=down]').disabled).toBe(true);
    $<HTMLButtonElement>(e, '[data-action=outdent]').click();
    await e.updateComplete;
    expect(ids(e.doc?.items ?? [])).toEqual(['i1', { i2: ['i4'] }, 'i3', 'i5']);
  });
});

describe('menu editor: item forms', () => {
  it('the label has the token button: picking a key puts [[key]] into the label as one undo step', async () => {
    const e = await mount(fixture());
    e.select('i1');
    await e.updateComplete;
    const picker = $(e, '.with-token vs-token-picker') as HTMLElement & { field: string; canCreate: boolean };
    expect(picker.field).toBe('Label');
    expect(picker.canCreate).toBe(true);
    picker.dispatchEvent(new CustomEvent('vs-token-pick', { detail: { value: '[[menu.overview]]', key: 'menu.overview' }, bubbles: true, composed: true }));
    await e.updateComplete;
    expect(e.selectedItem?.label).toBe('[[menu.overview]]');
    e.undo();
    await e.updateComplete;
    expect(e.selectedItem?.label).toBe('Overview');
  });

  it('view item: picker with search and unpublished mark, typed inputs for declared parameters, extra parameters', async () => {
    const e = await mount(fixture());
    e.select('i3');
    await until(() => typeof e.viewParams['line'] === 'object', 2000, 'the parameters');
    await e.updateComplete;
    const options = [...e.renderRoot.querySelectorAll<HTMLOptionElement>('#item-view option')].map((o) => o.textContent?.trim());
    expect(options).toEqual(['Draft page (draft-page) · not published', 'Line detail (line)', 'Overview (overview)']);
    input($<HTMLInputElement>(e, '#item-view-search'), 'draft');
    await e.updateComplete;
    expect(e.renderRoot.querySelectorAll('#item-view option')).toHaveLength(2);
    expect($<HTMLInputElement>(e, '[data-param=line]').type).toBe('number');
    expect($<HTMLInputElement>(e, '[data-param=line]').value).toBe('1');
    expect($(e, '[data-param=shift]').localName).toBe('select');
    input($<HTMLInputElement>(e, '[data-param=line]'), '7');
    input($<HTMLSelectElement>(e, '[data-param=shift]'), 'true', 'change');
    await e.updateComplete;
    expect(e.selectedItem?.params).toEqual({ line: 7, shift: true });
    input($<HTMLInputElement>(e, '#param-new-name'), 'zone');
    input($<HTMLInputElement>(e, '#param-new-value'), '12');
    await e.updateComplete;
    [...e.renderRoot.querySelectorAll<HTMLButtonElement>('.param-add button')][0]?.click();
    await e.updateComplete;
    expect(e.selectedItem?.params).toEqual({ line: 7, shift: true, zone: 12 });
    input($<HTMLSelectElement>(e, '#item-view'), 'draft-page', 'change');
    await e.updateComplete;
    expect(e.selectedItem?.destination).toBe('draft-page');
    expect($(e, '[data-warning=destination]').textContent).toContain('Not published: hidden in the menu until published.');
  });

  it('link item: the URL rule with the server texts, and the target', async () => {
    const e = await mount(fixture());
    e.select('i5');
    await e.updateComplete;
    const url = $<HTMLInputElement>(e, '#item-url');
    input(url, 'javascript:alert(1)');
    await e.updateComplete;
    expect($(e, '#item-url-error').textContent).toBe('must be an absolute http:, https: or mailto: URL or a path starting with / or #');
    expect(url.getAttribute('aria-invalid')).toBe('true');
    input(url, '//evil.example');
    await e.updateComplete;
    expect($(e, '#item-url-error').textContent).toBe('must not start with //');
    input(url, '/manager/#/assets');
    await e.updateComplete;
    expect(e.renderRoot.querySelector('#item-url-error')).toBeNull();
    expect($<HTMLSelectElement>(e, '#item-target').value).toBe('_blank');
    input($<HTMLSelectElement>(e, '#item-target'), '_self', 'change');
    await e.updateComplete;
    expect(e.selectedItem?.target).toBeUndefined();
  });

  it('sub menu: inline or a reference (the picker leaves this menu out), with the cycle warning', async () => {
    const e = await mount(fixture());
    e.select('i2');
    await e.updateComplete;
    $<HTMLInputElement>(e, 'input[name=menu-source][value=reference]').dispatchEvent(new Event('change'));
    await e.updateComplete;
    expect(await announced(e)).toContain('2 sub items removed with it');
    const picker = $<HTMLSelectElement>(e, '#item-menu');
    expect([...picker.options].map((o) => o.value)).toEqual(['', 'other']);
    input(picker, 'other', 'change');
    await until(() => e.cycles.has('i2'), 2000, 'the cycle check');
    await e.updateComplete;
    expect($(e, '[data-warning=menu]').textContent).toContain('The menu other leads back to this menu');
    e.undo();
    e.undo();
    await e.updateComplete;
    expect(ids(e.doc?.items ?? [])).toEqual(['i1', { i2: ['i3', 'i4'] }, 'i5']);
  });

  it('type change keeps label, icon and roles', async () => {
    const e = await mount(fixture());
    e.select('i1');
    await e.updateComplete;
    $<HTMLInputElement>(e, 'input[name=item-type][value=HYPERLINK]').dispatchEvent(new Event('change'));
    await e.updateComplete;
    expect(e.selectedItem).toEqual({ id: 'i1', label: 'Overview', linkType: 'HYPERLINK', icon: 'view-dashboard' });
    expect(e.renderRoot.querySelector('#item-url')).not.toBeNull();
  });

  it('the default flag: at most one per menu, setting it clears the other one with an announcement', async () => {
    const e = await mount(fixture());
    e.select('i4');
    await e.updateComplete;
    const box = $<HTMLInputElement>(e, '[data-field=default]');
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    await e.updateComplete;
    expect(e.doc?.items[0]?.isDefault).toBeUndefined();
    expect(e.doc?.items[1]?.items?.[1]?.isDefault).toBe(true);
    expect(await announced(e)).toContain('Line 2 is now the default item instead of Overview.');
    e.select('i2');
    await e.updateComplete;
    expect($<HTMLInputElement>(e, '[data-field=default]').disabled).toBe(true);
  });

  it('icon picker: typing and the grid set the icon; the tree shows it', async () => {
    const e = await mount(fixture());
    e.select('i5');
    await e.updateComplete;
    input($<HTMLInputElement>(e, '#item-icon'), 'web');
    await e.updateComplete;
    expect(e.selectedItem?.icon).toBe('web');
    expect(row(e, 'i5').querySelector('svg.icon')).not.toBeNull();
    $<HTMLButtonElement>(e, '[aria-controls=item-icon-grid]').click();
    await e.updateComplete;
    $<HTMLButtonElement>(e, '#item-icon-grid button[data-icon=home]').click();
    await e.updateComplete;
    expect(e.selectedItem?.icon).toBe('home');
    expect($(e, '#item-icon-grid').hidden).toBe(true);
  });
});

describe('menu editor: roles', () => {
  it('lists the realm roles as check boxes; empty says it inherits the menu roles', async () => {
    const e = await mount(fixture());
    e.select('i5');
    await e.updateComplete;
    expect($(e, '#item-roles-empty').textContent).toBe('Inherits the menu\'s roles.');
    const boxes = [...e.renderRoot.querySelectorAll<HTMLInputElement>('fieldset.roles input[type=checkbox]')];
    expect(boxes.map((b) => b.parentElement?.querySelector('.mono')?.textContent)).toEqual(['read', 'read:assets', 'write:assets']);
    boxes[1]!.checked = true;
    boxes[1]!.dispatchEvent(new Event('change'));
    await e.updateComplete;
    expect(e.selectedItem?.allowedRoles).toEqual(['read:assets']);
    expect(e.renderRoot.querySelector('#item-roles-empty')).toBeNull();
  });

  it('without the right to list roles (403): chips with free text and well-known suggestions', async () => {
    const menus = fixture();
    menus.realmRoles = 'forbidden';
    const e = await mount(menus);
    expect(e.realmRoles).toBe('refused');
    e.rightTab = 'menu';
    await e.updateComplete;
    expect($(e, 'fieldset.roles').textContent).toContain('cannot be listed with your rights');
    expect([...e.renderRoot.querySelectorAll('#menu-roles-known option')].map((o) => o.getAttribute('value'))).toContain('read:assets');
    const box = $<HTMLInputElement>(e, '#menu-roles');
    input(box, 'read:assets, custom-role');
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
    await e.updateComplete;
    expect(e.doc?.allowedRoles).toEqual(['read:assets', 'custom-role']);
    expect([...e.renderRoot.querySelectorAll('.role-chip .mono')].map((c) => c.textContent)).toEqual(['read:assets', 'custom-role']);
    $<HTMLButtonElement>(e, 'button[aria-label="Remove role read:assets"]').click();
    await e.updateComplete;
    expect(e.doc?.allowedRoles).toEqual(['custom-role']);
  });
});

describe('menu editor: save, conflicts, problems, undo', () => {
  it('saves with the revision; the unsaved chip comes and goes; undo / redo with the keyboard', async () => {
    const menus = fixture();
    const e = await mount(menus);
    const id = menus.byName('main')?.id as string;
    e.select('i1');
    await e.updateComplete;
    input($<HTMLInputElement>(e, '#item-label'), 'Start');
    await e.updateComplete;
    expect(e.isDirty).toBe(true);
    expect($(e, '[data-unsaved]').textContent).toBe('Unsaved changes');
    $(e, '.frame').dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, composed: true }));
    await e.updateComplete;
    expect(e.doc?.items[0]?.label).toBe('Overview');
    expect(e.isDirty).toBe(false);
    $(e, '.frame').dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true, composed: true }));
    await e.updateComplete;
    expect(e.doc?.items[0]?.label).toBe('Start');
    $<HTMLButtonElement>(e, '[data-action=save]').click();
    await until(() => !e.isDirty, 2000, 'the save');
    await e.updateComplete;
    expect(menus.calls).toContain(`update ${id}`);
    expect(menus.byName('main')?.revision).toBe(2);
    expect((menus.byName('main')?.items[0] as { label: string }).label).toBe('Start');
    expect(e.renderRoot.querySelector('[data-unsaved]')).toBeNull();
    expect(await announced(e)).toBe('Menu saved.');
  });

  it('client checks block the save and the Problems list selects the item', async () => {
    const menus = fixture();
    const e = await mount(menus);
    e.select('i5');
    await e.updateComplete;
    input($<HTMLInputElement>(e, '#item-url'), 'ftp://x');
    await e.updateComplete;
    expect(await e.save()).toBe(false);
    expect(menus.calls.filter((c) => c.startsWith('update'))).toEqual([]);
    expect(e.rightTab).toBe('problems');
    await e.updateComplete;
    e.select('i1');
    const p = $<HTMLButtonElement>(e, '.problem[data-path="items[2].destination"]');
    p.click();
    await e.updateComplete;
    expect(e.selected).toBe('i5');
    expect(e.rightTab).toBe('item');
  });

  it('the Save button keeps its place: the "problems to fix" rule is shown left of the buttons', async () => {
    const menus = fixture();
    const e = await mount(menus);
    const bar = $<HTMLElement>(e, '.topbar');
    const save = (): HTMLButtonElement => $<HTMLButtonElement>(e, '[data-action="save"]');
    expect(bar.lastElementChild).toBe(save());
    e.select('i5');
    await e.updateComplete;
    input($<HTMLInputElement>(e, '#item-url'), 'ftp://x');
    await e.updateComplete;
    const rule = $<HTMLElement>(e, '#save-rule');
    // Save stays the last element; the rule comes before the undo / redo / save group.
    expect(bar.lastElementChild).toBe(save());
    expect(rule.compareDocumentPosition(save()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(rule.compareDocumentPosition($<HTMLElement>(e, '[data-action="undo"]')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(save().getAttribute('aria-describedby')).toBe('save-rule');
    expect(rule.title).toBe(rule.textContent?.trim());
  });

  it('maps server 400 details to the item and field by path', async () => {
    const menus = fixture();
    const e = await mount(menus);
    e.select('i3');
    input($<HTMLInputElement>(e, '#item-label'), 'Changed');
    menus.updateProblems = [{ path: 'items[1].items[1].label', message: 'at most 120 code points' }];
    expect(await e.save()).toBe(false);
    await e.updateComplete;
    expect(e.serverProblems).toEqual([expect.objectContaining({ itemId: 'i4', field: 'label', message: 'at most 120 code points', source: 'server' })]);
    expect(row(e, 'i4').querySelector('.mark.error')).not.toBeNull();
    $<HTMLButtonElement>(e, '.problem[data-path="items[1].items[1].label"]').click();
    await e.updateComplete;
    expect(e.selected).toBe('i4');
    expect($(e, '#item-label-error').textContent).toBe('at most 120 code points');
  });

  it('a stale revision offers Reload and Overwrite as the builder does', async () => {
    const menus = fixture();
    const e = await mount(menus);
    const stored = menus.byName('main')!;
    e.select('i1');
    input($<HTMLInputElement>(e, '#item-label'), 'Mine');
    await menus.api.updateMenu(stored.id, { revision: 1, label: 'Theirs' });
    await e.save();
    await until(() => e.dialog?.kind === 'conflict', 2000, 'the conflict dialog');
    await e.updateComplete;
    expect($(e, 'dialog').textContent).toContain('changed this menu on the server');
    $<HTMLButtonElement>(e, 'dialog [data-action=overwrite]').click();
    await until(() => !e.isDirty, 2000, 'the overwrite');
    expect(menus.byName('main')?.revision).toBe(3);
    expect((menus.byName('main')?.items[0] as { label: string }).label).toBe('Mine');
    // Reload: the server's version replaces the local one.
    input($<HTMLInputElement>(e, '#item-label'), 'Local');
    await menus.api.updateMenu(stored.id, { revision: 3, label: 'Server label' });
    await e.save();
    await until(() => e.dialog?.kind === 'conflict', 2000, 'the second conflict');
    await e.updateComplete;
    $<HTMLButtonElement>(e, 'dialog [data-action=reload]').click();
    await until(() => e.doc?.label === 'Server label', 2000, 'the reload');
    expect(e.doc?.items[0]?.label).toBe('Mine');
    expect(e.isDirty).toBe(false);
  });

  it('menu settings: label, icon and default roles are saved; the name is fixed', async () => {
    const menus = fixture();
    const e = await mount(menus);
    e.rightTab = 'menu';
    await e.updateComplete;
    input($<HTMLInputElement>(e, '#menu-label'), 'Navigation');
    input($<HTMLInputElement>(e, '#menu-icon'), 'menu');
    await e.updateComplete;
    const boxes = [...e.renderRoot.querySelectorAll<HTMLInputElement>('fieldset.roles input[type=checkbox]')];
    boxes[0]!.checked = true;
    boxes[0]!.dispatchEvent(new Event('change'));
    await e.save();
    expect(menus.byName('main')).toMatchObject({ label: 'Navigation', icon: 'menu', allowedRoles: ['read'] });
    expect(e.renderRoot.textContent).toContain('The name cannot be changed.');
  });

  it('where used: the server list (GET /usage) with links to the editors; the menu is read by name', async () => {
    const menus = fixture();
    const e = await mount(menus);
    expect(menus.calls).toContain('by-name main');
    expect(menus.calls.filter((c) => c.startsWith('list main'))).toEqual([]);
    e.rightTab = 'menu';
    await e.updateComplete;
    const wu = $<HTMLElement & { updateComplete: Promise<boolean>; renderRoot: ShadowRoot }>(e, 'vs-where-used');
    await wu.updateComplete;
    (wu.renderRoot.querySelector('[data-action=where-used]') as HTMLButtonElement).click();
    await until(() => !!wu.renderRoot.querySelector('[data-used-by]'), 2000, 'where used');
    expect(menus.calls).toContain('usage menu main');
    const link = wu.renderRoot.querySelector('[data-used-by] li a') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('#/views/menus/other');
    expect(wu.renderRoot.querySelector('[data-usage-count]')?.getAttribute('data-usage-count')).toBe('1');
  });
});

describe('menu editor: preview as', () => {
  it('previews unsaved changes (POST /menus/preview) and shows the result with menu-nav', async () => {
    const menus = fixture();
    const e = await mount(menus);
    e.select('i1');
    input($<HTMLInputElement>(e, '#item-label'), 'Home page');
    e.rightTab = 'preview';
    await e.updateComplete;
    expect(e.renderRoot.querySelector('[data-preview-unsaved]')).not.toBeNull();
    $<HTMLButtonElement>(e, '[data-action=preview]').click();
    await until(() => !!e.preview.result, 2000, 'the preview');
    await e.updateComplete;
    expect(menus.previewBodies).toEqual([]);
    expect(menus.unsavedPreviewBodies).toHaveLength(1);
    expect(menus.unsavedPreviewBodies[0]?.menu['name']).toBe('main');
    expect(JSON.stringify(menus.unsavedPreviewBodies[0]?.menu['items'])).toContain('Home page');
    expect(menus.byName('main')?.revision).toBe(1);
    expect(e.renderRoot.querySelector('[data-preview-of-unsaved]')).not.toBeNull();
    const preview = $<VsMenuPreview>(e, 'vs-menu-preview');
    await until(() => !!preview.widgetHost && !!preview.renderRoot.querySelector('.stage *')?.shadowRoot?.querySelector('.vs-menu__icon'), 3000, 'menu-nav');
    const nav = preview.renderRoot.querySelector('.stage *')?.shadowRoot as ShadowRoot;
    expect(nav.textContent).toContain('Home page');
    expect(nav.querySelector('.vs-menu__icon svg')).not.toBeNull();
  });

  it('sends the chosen role set (own roles preselected) and the super user switch', async () => {
    const menus = fixture();
    menus.add('restricted', [
      { id: 'a', label: 'Everyone', linkType: 'VIEW', destination: 'overview' },
      { id: 'b', label: 'Writers', linkType: 'VIEW', destination: 'overview', allowedRoles: ['write:assets'] },
    ]);
    const e = await mount(menus, 'restricted');
    e.rightTab = 'preview';
    await until(() => JSON.stringify(e.preview.roles) === JSON.stringify(['read', 'read:assets']), 2000, 'own roles');
    await e.updateComplete;
    expect(menus.calls).toContain('own roles');
    $<HTMLButtonElement>(e, '[data-action=preview]').click();
    await until(() => !!e.preview.result, 2000, 'the preview');
    expect(menus.previewBodies.at(-1)).toEqual({ roles: ['read', 'read:assets'], superUser: false });
    expect(e.preview.result?.items.map((i) => i.label)).toEqual(['Everyone']);
    await e.updateComplete;
    const writer = $<HTMLInputElement>(e, 'input[data-role="write:assets"]');
    writer.checked = true;
    writer.dispatchEvent(new Event('change'));
    await e.updateComplete;
    $<HTMLButtonElement>(e, '[data-action=preview]').click();
    await until(() => (e.preview.result?.items.length ?? 0) === 2, 2000, 'the second preview');
    expect(menus.previewBodies.at(-1)).toEqual({ roles: ['read', 'read:assets', 'write:assets'], superUser: false });
    const su = $<HTMLInputElement>(e, '[data-field=super-user]');
    su.checked = true;
    su.dispatchEvent(new Event('change'));
    await e.updateComplete;
    $<HTMLButtonElement>(e, '[data-action=preview]').click();
    await until(() => menus.previewBodies.length === 3, 2000, 'the third preview');
    expect(menus.previewBodies.at(-1)?.superUser).toBe(true);
  });

  it('navigation inside the preview is only recorded', async () => {
    const e = await mount(fixture());
    e.rightTab = 'preview';
    await e.updateComplete;
    await e.runPreview();
    await e.updateComplete;
    const preview = $<VsMenuPreview>(e, 'vs-menu-preview');
    await until(() => !!preview.renderRoot.querySelector('.stage *')?.shadowRoot?.querySelector('[data-id], a, button'), 3000, 'menu-nav');
    const nav = preview.renderRoot.querySelector('.stage *')?.shadowRoot as ShadowRoot;
    const entry = [...nav.querySelectorAll<HTMLElement>('a, button')].find((x) => (x.textContent ?? '').includes('Overview'));
    entry?.click();
    await until(() => preview.recorded.length > 0, 2000, 'the recorded navigation');
    expect(preview.recorded[0]).toContain('navigate("overview"');
    expect(location.hash).not.toContain('overview');
  });
});

describe('menu editor: labels with [[key]] tokens', () => {
  it('the header, the tree and the view picker show resolved labels; the fields keep the token and show the text under it', async () => {
    const menus = new FakeMenus();
    menus.views.add('overview', '[[page.overview]]', undefined, 'PUBLISHED');
    menus.add('main', [{ id: 'i1', label: '[[menu.overview]]', linkType: 'VIEW', destination: 'overview' }], { label: '[[menu.main]]' });
    const e = document.createElement('or-menu-editor') as OrMenuEditor;
    e.session = makeSession();
    e.api = menus.api;
    const { backend, server } = makeBackend(e.session);
    server.on('GET', /\/view-studio\/localization\/effective(\?locale=[\w-]+)?$/, { body: { requested: 'default', resolved: 'default', locales: ['default'],
      tokens: { 'menu.main': 'Main menu', 'menu.overview': 'Overview', 'page.overview': 'Plant overview' } } });
    e.backend = backend;
    e.menu = 'main';
    document.body.append(e);
    await until(() => e.loadState.kind === 'ready' && Array.isArray(e.views), 3000, 'the editor');
    await until(() => $(e, '.topbar h2').textContent === 'Main menu', 2000, 'the resolved header');
    expect($(e, '.topbar h2').getAttribute('title')).toBe('[[menu.main]]');
    expect(row(e, 'i1').querySelector('.row-label')?.textContent).toBe('Overview');
    expect(row(e, 'i1').querySelector('.row-label')?.getAttribute('title')).toBe('[[menu.overview]]');
    e.select('i1');
    e.rightTab = 'item';
    await e.updateComplete;
    expect($<HTMLInputElement>(e, '#item-label').value).toBe('[[menu.overview]]');
    expect($(e, '#item-label-resolved').textContent).toBe('Shows: Overview');
    expect([...$<HTMLSelectElement>(e, '#item-view').options].map((o) => o.textContent)).toEqual(['Plant overview (overview)']);
    e.rightTab = 'menu';
    await e.updateComplete;
    expect($<HTMLInputElement>(e, '#menu-label').value).toBe('[[menu.main]]');
    expect($(e, '#menu-label-resolved').textContent).toBe('Shows: Main menu');
    expect(server.callsTo('GET', /\/localization\/effective/)).toHaveLength(1);
  });
});
