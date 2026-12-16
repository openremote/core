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

/** The menu editor's model (`src/menus/model.ts`), the URL rule with the server's texts, and the menu routes. */
import { describe, expect, it } from 'vitest';
import {
  MENU_LIMITS, addItem, addSubItem, countItems, duplicateItem, fromStored, indentItem, locate, locatePath, moveItem, moveItemTo,
  outdentItem, reachesMenu, removeItem, serverProblems, setDefaultItem, setItemType, setMenuSource, toWire, updateItem, validateMenu,
  visibleRows, type MenuDocument, type MenuItem,
} from '../src/menus/model.js';
import { isAllowedUrl, urlProblem } from '../src/runtime/navigation.js';
import { isReservedMenuName, menuEditHash, menusHash, parseViewsRoute } from '../src/shell/routes.js';
import { menuNameProblem } from '../src/pages/menus-list.js';

const v = (id: string, label = id, extra: Partial<MenuItem> = {}): MenuItem => ({ id, label, linkType: 'VIEW', destination: 'some-view', ...extra });
const sub = (id: string, items: MenuItem[], label = id): MenuItem => ({ id, label, linkType: 'MENU', items });
const doc = (items: MenuItem[]): MenuDocument => ({ label: '', icon: '', allowedRoles: [], items });
const ids = (items: readonly MenuItem[]): unknown => items.map((i) => (i.items ? { [i.id]: ids(i.items) } : i.id));

/** A chain of inline sub menus `depth` levels deep, ending with a view item. */
function chain(depth: number): MenuItem {
  let item: MenuItem = v(`leaf${depth}`);
  for (let d = depth - 1; d >= 1; d--) item = sub(`s${d}`, [item]);
  return item;
}

describe('menu routes', () => {
  it('parses the Menus tab, the editor route by name, and keeps new reserved', () => {
    expect(parseViewsRoute('menus')).toEqual({ action: 'menus' });
    expect(parseViewsRoute('menus/main-menu')).toEqual({ action: 'menus', menu: 'main-menu' });
    expect(parseViewsRoute('menus/new')).toEqual({ action: 'menus' });
    expect(parseViewsRoute('menus/a/b')).toEqual({ action: 'menus' });
    expect(menusHash()).toBe('#/views/menus');
    expect(menuEditHash('main-menu')).toBe('#/views/menus/main-menu');
    expect(['new', 'New', ' new '].every(isReservedMenuName)).toBe(true);
    expect(isReservedMenuName('menus')).toBe(false);
  });

  it('checks a new menu name like a view name, with new reserved', () => {
    expect(menuNameProblem('main')).toBe('');
    expect(menuNameProblem('Main')).toContain('lower case');
    expect(menuNameProblem('ab')).toContain('3 to 63');
    expect(menuNameProblem('new')).toBe('The name "new" is reserved.');
  });
});

describe('URL rule (the server texts)', () => {
  it.each([
    ['', 'must not be empty'],
    ['x'.repeat(2001), 'at most 2000 characters'],
    ['https://a b', 'must not contain white space or control characters'],
    ['https://a b', 'must not contain white space or control characters'],
    ['/a\u0085', 'must not contain white space or control characters'],
    ['﻿/a', 'must not contain white space or control characters'],
    ['/\\evil', 'must not contain a backslash'],
    ['//evil.example', 'must not start with //'],
    ['https://', 'must name a host'],
    ['http:///path', 'must name a host'],
    ['HTTPS://?q', 'must name a host'],
    ['mailto:', 'must name an address'],
    ['javascript:alert(1)', 'must be an absolute http:, https: or mailto: URL or a path starting with / or #'],
    ['http:host', 'must be an absolute http:, https: or mailto: URL or a path starting with / or #'],
    ['relative/path', 'must be an absolute http:, https: or mailto: URL or a path starting with / or #'],
  ])('refuses %j: %s', (url, message) => {
    expect(urlProblem(url)).toBe(message);
    expect(isAllowedUrl(url)).toBe(false);
  });

  it.each(['https://example.com', 'http://h/x?y#z', 'mailto:a@b.c', '/manager/#/assets', '#/views', 'HTTPS://Example.com'])('accepts %j', (url) => {
    expect(urlProblem(url)).toBeUndefined();
    expect(isAllowedUrl(url)).toBe(true);
  });
});

describe('tree commands', () => {
  it('adds after the selection and as the last sub item, with new ids', () => {
    let d = doc([v('i1'), sub('i2', [])]);
    let r = addItem(d, 'i1');
    expect(ids(r.document.items)).toEqual(['i1', 'i3', { i2: [] }]);
    expect(r.select).toBe('i3');
    d = r.document;
    r = addSubItem(d, 'i2');
    expect(ids(r.document.items)).toEqual(['i1', 'i3', { i2: ['i4'] }]);
    expect(addSubItem(d, 'i1').error).toContain('not a sub menu');
    expect(addSubItem(doc([{ id: 'r', label: 'R', linkType: 'MENU', destination: 'other' }]), 'r').error).toContain('another menu');
  });

  it('moves up and down within the level and refuses at the ends', () => {
    const d = doc([v('a'), v('b'), v('c')]);
    expect(ids(moveItem(d, 'b', -1).document.items)).toEqual(['b', 'a', 'c']);
    expect(ids(moveItem(d, 'b', 1).document.items)).toEqual(['a', 'c', 'b']);
    expect(moveItem(d, 'a', -1).error).toContain('first');
    expect(moveItem(d, 'c', 1).error).toContain('last');
  });

  it('indents into the sub menu above and outdents after the parent', () => {
    const d = doc([sub('m', [v('x')]), v('a'), v('b')]);
    const r = indentItem(d, 'a');
    expect(ids(r.document.items)).toEqual([{ m: ['x', 'a'] }, 'b']);
    expect(indentItem(r.document, 'b').document.items[0]?.items?.map((i) => i.id)).toEqual(['x', 'a', 'b']);
    expect(indentItem(d, 'm').error).toContain('no item above');
    expect(indentItem(doc([v('a'), v('b')]), 'b').error).toContain('not a sub menu');
    const o = outdentItem(r.document, 'x');
    expect(ids(o.document.items)).toEqual([{ m: ['a'] }, 'x', 'b']);
    expect(outdentItem(d, 'a').error).toContain('top level');
  });

  it('removes with the sub items, notes how many, and selects a neighbour', () => {
    const d = doc([v('a'), sub('m', [v('x'), v('y')]), v('b')]);
    const r = removeItem(d, 'm');
    expect(ids(r.document.items)).toEqual(['a', 'b']);
    expect(r.note).toContain('2 sub items');
    expect(r.select).toBe('b');
  });

  it('duplicates with new ids, after the original, never as default', () => {
    const d = doc([sub('i1', [v('i2', 'X', { isDefault: true })])]);
    const r = duplicateItem(d, 'i1');
    expect(ids(r.document.items)).toEqual([{ i1: ['i2'] }, { i3: ['i4'] }]);
    expect(r.document.items[1]?.items?.[0]?.isDefault).toBeUndefined();
    expect(r.document.items[1]?.items?.[0]?.label).toBe('X');
  });

  it('enforces the depth limit (top level = 1, at most 5) on add, indent, drop', () => {
    const deep = doc([chain(5)]);
    expect(locate(deep.items, 'leaf5')?.depth).toBe(5);
    const s4 = locate(deep.items, 's4')?.item as MenuItem;
    expect(addSubItem(deep, 's4').changed).toBe(true);
    // A sub menu on level 5 cannot get items (they would be on level 6).
    const withSub5 = updateItem(deep, 'leaf5', { linkType: 'MENU', destination: undefined, items: [] }, 'x').document;
    expect(addSubItem(withSub5, 'leaf5').error).toBe(`Items are nested at most ${MENU_LIMITS.depth} levels deep.`);
    // Indent of a two level sub tree under a level 4 sub menu would reach level 6.
    const d2 = doc([sub('t', [sub('u', [sub('w', [sub('m', []), sub('p', [v('q')])])])])]);
    expect(indentItem(d2, 'p').error).toContain('at most 5');
    expect(s4.id).toBe('s4');
    expect(moveItemTo(d2, 'p', 'm', 'inside').error).toContain('at most 5');
  });

  it('enforces the count limit (200 items) with a clear message', () => {
    const many = doc(Array.from({ length: 200 }, (_x, i) => v(`v${i}`)));
    expect(countItems(many.items)).toBe(200);
    expect(addItem(many).error).toBe('A menu has at most 200 items.');
    expect(duplicateItem(many, 'v0').error).toBe('A menu has at most 200 items.');
    expect(validateMenu(doc([...many.items, v('extra')])).find((p) => p.path === 'items')?.message).toBe('A menu has at most 200 items.');
  });

  it('drag and drop: before, after, inside, never into itself', () => {
    const d = doc([v('a'), sub('m', [v('x')]), v('b')]);
    expect(ids(moveItemTo(d, 'b', 'a', 'before').document.items)).toEqual(['b', 'a', { m: ['x'] }]);
    expect(ids(moveItemTo(d, 'a', 'x', 'after').document.items)).toEqual([{ m: ['x', 'a'] }, 'b']);
    expect(ids(moveItemTo(d, 'b', 'm', 'inside').document.items)).toEqual(['a', { m: ['x', 'b'] }]);
    expect(moveItemTo(d, 'm', 'x', 'after').error).toContain('into itself');
    expect(moveItemTo(d, 'a', 'b', 'inside').error).toContain('not a sub menu');
  });

  it('hides the items of collapsed sub menus and gives ARIA positions', () => {
    const d = doc([v('a'), sub('m', [v('x'), v('y')])]);
    expect(visibleRows(d.items, new Set()).map((r) => `${r.item.id}:${r.depth}:${r.index + 1}/${r.setSize}`)).toEqual(['a:1:1/2', 'm:1:2/2', 'x:2:1/2', 'y:2:2/2']);
    expect(visibleRows(d.items, new Set(['m'])).map((r) => r.item.id)).toEqual(['a', 'm']);
  });
});

describe('default, type and source', () => {
  it('keeps at most one default: setting it clears the other one and says so', () => {
    const d = doc([v('a', 'Home', { isDefault: true }), sub('m', [v('b', 'Line')])]);
    const r = setDefaultItem(d, 'b', true);
    expect(r.document.items[0]?.isDefault).toBeUndefined();
    expect(r.document.items[1]?.items?.[0]?.isDefault).toBe(true);
    expect(r.note).toBe('Line is now the default item instead of Home.');
    expect(setDefaultItem(d, 'm', true).error).toContain('Only a view item');
    expect(setDefaultItem(r.document, 'b', false).document.items[1]?.items?.[0]?.isDefault).toBeUndefined();
  });

  it('changing the type drops the members of the old type and notes removed sub items', () => {
    const d = doc([sub('m', [v('x')]), v('a', 'A', { params: { line: 2 }, icon: 'home', allowedRoles: ['read'] })]);
    const r = setItemType(d, 'a', 'HYPERLINK');
    expect(r.document.items[1]).toEqual({ id: 'a', label: 'A', linkType: 'HYPERLINK', icon: 'home', allowedRoles: ['read'] });
    const r2 = setItemType(d, 'm', 'VIEW');
    expect(r2.note).toContain('1 sub items');
    expect(r2.document.items[0]?.items).toBeUndefined();
    const s = setMenuSource(d, 'm', 'reference');
    expect(s.document.items[0]).toEqual({ id: 'm', label: 'm', linkType: 'MENU', destination: '' });
    expect(setMenuSource(s.document, 'm', 'inline').document.items[0]?.items).toEqual([]);
  });
});

describe('validation and server paths', () => {
  it('finds the server rules per item and field, with server paths', () => {
    const d: MenuDocument = {
      label: '  ', icon: 'Bad', allowedRoles: [''], items: [
        v('a', ''),
        { id: 'a', label: 'Dup', linkType: 'VIEW' },
        sub('m', [{ id: 'l', label: 'L', linkType: 'HYPERLINK', destination: 'javascript:x' }, v('p', 'P', { params: { debug: 1, '1x': 2 } })]),
        { id: 'r', label: 'R', linkType: 'MENU', destination: 'Bad Name' },
        v('d1', 'D1', { isDefault: true }), v('d2', 'D2', { isDefault: true }),
      ],
    };
    const ps = validateMenu(d).filter((p) => p.severity === 'error').map((p) => `${p.path}: ${p.message}`);
    expect(ps).toEqual(expect.arrayContaining([
      'label: The label must not be only spaces.',
      'icon: An icon name has 1 to 60 lower case letters, digits and "-".',
      'allowedRoles[0]: A role name must not be empty.',
      'items[0].label: The label is required.',
      'items[1].id: The item id a is used twice.',
      'items[1].destination: Choose a view.',
      'items[2].items[0].destination: must be an absolute http:, https: or mailto: URL or a path starting with / or #',
      'items[2].items[1].params.debug: The parameter name debug is reserved.',
      'items[2].items[1].params.1x: A parameter name has letters and digits and starts with a letter.',
      'items[3].destination: Not a menu name: 3 to 63 lower case letters, digits and "-", starting with a letter.',
      'items[5].isDefault: Only one item of a menu can be the default.',
    ]));
  });

  it('warns about unpublished and unknown views, unknown menus, cycles and empty sub menus', () => {
    const d = doc([v('a', 'A', { destination: 'draft-view' }), v('b', 'B', { destination: 'gone-view' }),
      { id: 'r', label: 'R', linkType: 'MENU', destination: 'other' }, { id: 'c', label: 'C', linkType: 'MENU', destination: 'loop' }, sub('e', [])]);
    const views = new Map([['draft-view', { name: 'draft-view', published: false }]]);
    const w = validateMenu(d, { views, menus: new Set(['loop']), cycles: new Set(['c']) }).filter((p) => p.severity === 'warning');
    expect(w.map((p) => `${p.itemId}.${p.field}`)).toEqual(['a.destination', 'b.destination', 'r.destination', 'c.destination', 'e.items']);
    expect(w[0]?.message).toBe('Not published: hidden in the menu until published.');
    expect(w[3]?.message).toContain('leads back to this menu');
  });

  it('maps server details to the item and field of the document that was sent', () => {
    const d = doc([v('a'), sub('m', [v('x'), v('y')])]);
    expect(locatePath(d.items, 'items[1].items[1].destination')).toEqual({ itemId: 'y', field: 'destination' });
    expect(locatePath(d.items, 'items[0].params.line')).toEqual({ itemId: 'a', field: 'params.line' });
    expect(locatePath(d.items, 'items[1].allowedRoles[2]')).toEqual({ itemId: 'm', field: 'allowedRoles' });
    expect(locatePath(d.items, 'items[1].items')).toEqual({ itemId: 'm', field: 'items' });
    expect(locatePath(d.items, 'label')).toEqual({ field: 'label' });
    expect(locatePath(d.items, 'items')).toEqual({ field: 'items' });
    const ps = serverProblems([{ path: 'items[1].items[0].label', message: 'must not be blank' }], d, 'fallback');
    expect(ps[0]).toMatchObject({ itemId: 'x', field: 'label', source: 'server', message: 'must not be blank' });
    expect(serverProblems([], d, 'refused')[0]?.message).toBe('refused');
  });

  it('follows references to find a cycle, undefined while a menu is unknown', () => {
    const items = new Map<string, MenuItem[] | null>([
      ['b', [{ id: 'x', label: 'X', linkType: 'MENU', destination: 'c' }]],
      ['c', [{ id: 'y', label: 'Y', linkType: 'MENU', destination: 'a' }]],
    ]);
    expect(reachesMenu('b', 'a', (n) => items.get(n))).toBe(true);
    items.set('c', []);
    expect(reachesMenu('b', 'a', (n) => items.get(n))).toBe(false);
    expect(reachesMenu('z', 'a', () => undefined)).toBeUndefined();
  });

  it('reads stored menus leniently and writes only the members of each type', () => {
    const stored = fromStored({ label: 'Main', items: [
      { id: 'a', label: 'A', linkType: 'VIEW', destination: 'x-view', params: { n: 1, bad: {} }, target: '_blank', isDefault: true },
      { id: 'm', label: 'M', linkType: 'MENU' },
      { id: 'h', label: 'H', linkType: 'HYPERLINK', destination: '/x', target: '_blank' },
    ] });
    expect(stored.items[1]?.items).toEqual([]);
    expect(toWire(stored)).toEqual({ label: 'Main', icon: '', allowedRoles: [], items: [
      { id: 'a', label: 'A', linkType: 'VIEW', destination: 'x-view', params: { n: 1 }, isDefault: true },
      { id: 'm', label: 'M', linkType: 'MENU', items: [] },
      { id: 'h', label: 'H', linkType: 'HYPERLINK', destination: '/x', target: '_blank' },
    ] });
  });
});
