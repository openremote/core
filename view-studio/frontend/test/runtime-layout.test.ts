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

import { describe, expect, it } from 'vitest';
import { LAYOUT_PROPERTIES, ViewDocumentError, readContent, splitProperty } from '../src/runtime/document.js';
import { applyLayout, flexDirectionOf, layoutKindOf, layoutStyle, rootLayoutStyle } from '../src/runtime/layout.js';
import {
  editHash, hashQuery, isReservedViewName, isViewId, parseRunHash, parseViewsRoute, runHash, toHash,
} from '../src/shell/routes.js';

describe('routes', () => {
  it('views sub routes: list, run, edit, and the reserved segments before any view name', () => {
    expect(parseViewsRoute('')).toEqual({ action: 'list' });
    expect(parseViewsRoute('abc/run')).toEqual({ action: 'run', view: 'abc' });
    expect(parseViewsRoute('abc/edit')).toEqual({ action: 'edit', view: 'abc' });
    expect(parseViewsRoute('abc')).toEqual({ action: 'list' });
    expect(parseViewsRoute('abc/run/x')).toEqual({ action: 'list' });
    // `run/<name>` is the run route of <name>, never "the view run"; `menus` is the menu editor's.
    expect(parseViewsRoute('run/abc')).toEqual({ action: 'run', view: 'abc' });
    expect(parseViewsRoute('run/edit')).toEqual({ action: 'run', view: 'edit' });
    expect(parseViewsRoute('menus')).toEqual({ action: 'menus' });
    expect(parseViewsRoute('menus/main')).toEqual({ action: 'menus', menu: 'main' });
    expect(parseViewsRoute('menus/edit')).toEqual({ action: 'menus', menu: 'edit' });
    expect(parseViewsRoute('new')).toEqual({ action: 'list' });
    expect(parseViewsRoute('new/edit')).toEqual({ action: 'list' });
    expect(parseViewsRoute('run/edit/x')).toEqual({ action: 'list' });
    expect(['menus', 'run', 'new', 'Menus', ' run '].every(isReservedViewName)).toBe(true);
    expect(isReservedViewName('runner')).toBe(false);
    expect(isViewId('00000000-0000-4000-8000-000000000001')).toBe(true);
    expect(isViewId('machine-overview')).toBe(false);
    expect(editHash('machine-overview')).toBe('#/views/machine-overview/edit');
  });

  it('run hash round trip with parameters; debug and realm are not view parameters', () => {
    const hash = runHash('machine view', { assetId: 'a/1', title: 'Ä b' });
    expect(hash).toBe('#/run/machine%20view?assetId=a%2F1&title=%C3%84+b');
    expect(parseRunHash(hash)).toEqual({ view: 'machine view', parameters: { assetId: 'a/1', title: 'Ä b' }, debug: false });
    expect(hashQuery(hash)).toEqual({ assetId: 'a/1', title: 'Ä b' });
    expect(toHash({ kind: 'views', route: 'machine view/run' })).toBe('#/views/machine%20view/run');
    expect(parseRunHash('#/run/overview?assetId=7&debug=1&realm=x')).toEqual({ view: 'overview', parameters: { assetId: '7' }, debug: true });
    expect(parseRunHash('#/run/over%20view')).toEqual({ view: 'over view', parameters: {}, debug: false });
    expect(parseRunHash('#/views/x/run')).toBeUndefined();
    expect(parseRunHash('#/run')).toBeUndefined();
  });
});

describe('reserved layout properties', () => {
  it('chooses the layout by the parent manifest', () => {
    expect(layoutKindOf({ name: 'absolute-container', isFlexContainer: false })).toBe('absolute');
    expect(layoutKindOf({ name: 'flex-container', isFlexContainer: true })).toBe('flex');
    expect(layoutKindOf({ name: 'grid-container', isFlexContainer: false })).toBe('grid');
    expect(layoutKindOf({ name: 'my-card', isFlexContainer: false })).toBe('other');
    expect(layoutKindOf(undefined)).toBe('other');
  });

  it('absolute: position, offsets, z-index; size defaults to the manifest default size', () => {
    expect(layoutStyle({ Left: 10, Top: '2rem', ZIndex: 3 }, 'absolute', { width: 200, height: 80 })).toMatchObject({
      position: 'absolute', left: '10px', top: '2rem', 'z-index': '3', width: '200px', height: '80px',
    });
    expect(layoutStyle({}, 'absolute', { width: 200, height: 80 })).toMatchObject({ left: '0px', top: '0px' });
  });

  it('flex and grid: item values; no inline size unless set; Visible false hides', () => {
    expect(layoutStyle({ FlexGrow: 1, FlexShrink: 0, AlignSelf: 'center', Width: 120 }, 'flex', { width: 200, height: 80 }))
      .toEqual({ 'flex-grow': '1', 'flex-shrink': '0', 'align-self': 'center', width: '120px', 'box-sizing': 'border-box' });
    expect(layoutStyle({ GridColumn: 2, GridColumnSpan: 3, GridRow: 1 }, 'grid', undefined))
      .toEqual({ 'grid-column': '2 / span 3', 'grid-row': '1' });
    expect(layoutStyle({ GridColumnSpan: 2 }, 'grid', undefined)).toEqual({ 'grid-column': 'span 2' });
    expect(layoutStyle({ Visible: false, Left: 5 }, 'flex', undefined)).toEqual({ display: 'none' });
    expect(layoutStyle({ Left: 5, AlignSelf: 'nonsense; color: red' }, 'flex', undefined)).toEqual({});
  });

  it('applyLayout clears what the previous layout set', () => {
    const el = document.createElement('div');
    applyLayout(el, { Left: 1, Top: 2 }, 'absolute', { width: 10, height: 10 });
    expect(el.style.position).toBe('absolute');
    applyLayout(el, { FlexGrow: 2 }, 'flex', { width: 10, height: 10 });
    expect(el.style.position).toBe('');
    expect(el.style.left).toBe('');
    expect(el.style.width).toBe('');
    expect(el.style.flexGrow).toBe('2');
  });

  it('the fourteen reserved names (Fill on the root)', () => {
    expect([...LAYOUT_PROPERTIES].sort()).toEqual(['AlignSelf', 'Fill', 'FlexGrow', 'FlexShrink', 'GridColumn', 'GridColumnSpan',
      'GridRow', 'GridRowSpan', 'Height', 'Left', 'Top', 'Visible', 'Width', 'ZIndex']);
    // Fill is never a style of a child (the instance reads it on the root).
    expect(layoutStyle({ Fill: true }, 'flex', undefined)).toEqual({});
  });

  it('AlignSelf stretch in a row gives an auto height (a button keeps its natural height otherwise)', () => {
    expect(layoutStyle({ AlignSelf: 'stretch' }, 'flex', undefined, 'row')).toEqual({ 'align-self': 'stretch', height: 'auto' });
    expect(layoutStyle({ AlignSelf: 'stretch', Height: 40 }, 'flex', undefined, 'row')).toMatchObject({ height: '40px' });
    expect(layoutStyle({ AlignSelf: 'stretch' }, 'flex', undefined, 'column')).toEqual({ 'align-self': 'stretch' });
    expect(layoutStyle({ AlignSelf: 'center' }, 'flex', undefined, 'row')).toEqual({ 'align-self': 'center' });
  });
});

describe('view document', () => {
  it('reads content defensively and refuses duplicate ids', () => {
    const { content, skipped } = readContent({
      schemaVersion: 1,
      UI: { Properties: { Id: 'root', Type: 'flex-container', Area: 'View' }, Widgets: [{ Properties: { Id: 'a', Type: 'button', Area: 'UI' }, Widgets: [] }] },
      Data: { Bad: { SourceType: 'NOPE' } }, DataBindings: [{ Id: 'x' }], Events: 'nope',
    });
    expect(content.UI.Widgets).toHaveLength(1);
    expect(Object.keys(content.Data)).toEqual([]);
    expect(content.Events).toEqual([]);
    expect(skipped.length).toBeGreaterThanOrEqual(2);
    expect(() => readContent({ UI: { Properties: { Id: 'r', Type: 't' }, Widgets: [{ Properties: { Id: 'r', Type: 't' } }] } }))
      .toThrow(ViewDocumentError);
  });

  it('splits a property path into the property and the sub path', () => {
    expect(splitProperty('SelectedRow.id')).toEqual(['SelectedRow', 'id']);
    expect(splitProperty('rows[0].name')).toEqual(['rows', '[0].name']);
    expect(splitProperty('Value')).toEqual(['Value', '']);
  });
});

describe('flex sizes and the root', () => {
  it('a child with a set size on the main axis does not shrink unless FlexShrink is set', () => {
    expect(layoutStyle({ Height: 360 }, 'flex', undefined, 'column')).toMatchObject({ height: '360px', 'flex-shrink': '0' });
    expect(layoutStyle({ Width: 200 }, 'flex', undefined, 'row')).toMatchObject({ width: '200px', 'flex-shrink': '0' });
    // The cross axis size does not matter, nor does a child without a size.
    expect(layoutStyle({ Width: 200 }, 'flex', undefined, 'column')['flex-shrink']).toBeUndefined();
    expect(layoutStyle({}, 'flex', undefined, 'row')['flex-shrink']).toBeUndefined();
    // An explicit FlexShrink wins.
    expect(layoutStyle({ Height: 360, FlexShrink: 1 }, 'flex', undefined, 'column')['flex-shrink']).toBe('1');
    // Not in grid or absolute containers.
    expect(layoutStyle({ Height: 360 }, 'grid')['flex-shrink']).toBeUndefined();
  });

  it('reads the direction of a flex container', () => {
    const manifest = { properties: { Direction: { baseType: 'STRING', defaultValue: 'column' } } } as never;
    expect(flexDirectionOf(undefined, manifest)).toBe('column');
    expect(flexDirectionOf('row', manifest)).toBe('row');
    expect(flexDirectionOf('diagonal', manifest)).toBe('column');
    expect(flexDirectionOf(undefined)).toBe('row');
  });

  it('the root grows with its content unless it has a height', () => {
    expect(rootLayoutStyle({})).toMatchObject({ height: 'auto', 'flex-grow': '1', 'flex-shrink': '0' });
    expect(rootLayoutStyle({ Width: 1200 })).toMatchObject({ width: '1200px', height: 'auto' });
    expect(rootLayoutStyle({ Height: 800 })).toMatchObject({ height: '800px', 'flex-grow': '0' });
    expect(rootLayoutStyle({ Visible: false }).display).toBe('none');
    const el = document.createElement('div');
    applyLayout(el, { Height: 300 }, 'root');
    expect(el.style.height).toBe('300px');
    applyLayout(el, {}, 'root');
    expect(el.style.height).toBe('auto');
  });
});
