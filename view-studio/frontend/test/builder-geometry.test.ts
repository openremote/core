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

/** Pure geometry of the builder canvas with rectangle fixtures (docs/views.md, "The View Builder"). */
import { describe, expect, it } from 'vitest';
import { dialogEscape, hasOwnPopup, ESCAPE_REPEAT_MS } from '../src/ui/a11y.js';
import {
  absolutePosition, beyondThreshold, columnCount, dropDefaults, equalTracks, flexIndicator, flexInsertIndex, flexLines,
  gridCellAt, intersectBounds, layoutCleanup, nodeAt, parseTracks, pickDropContainer, placePopover, rect, relativeTo,
  resizeBox, revealDelta, snapTo, spanFor, type HitNode,
} from '../src/builder/geometry.js';

// root (0,0 1000x800) > panel (container, 10,10 600x400) > [a (20,20 200x100), b (20,130 200x100)]; c leaf (620,10)
const NODES: HitNode[] = [
  { id: 'root', parentId: undefined, depth: 1, rect: rect(0, 0, 1000, 800) },
  { id: 'panel', parentId: 'root', depth: 2, rect: rect(10, 10, 600, 400) },
  { id: 'a', parentId: 'panel', depth: 3, rect: rect(20, 20, 200, 100) },
  { id: 'b', parentId: 'panel', depth: 3, rect: rect(20, 130, 200, 100) },
  { id: 'c', parentId: 'root', depth: 2, rect: rect(620, 10, 200, 100) },
];
const containers = new Set(['root', 'panel']);
const isContainer = (id: string): boolean => containers.has(id);
const acceptAll = (): { ok: true } => ({ ok: true });

describe('hit testing', () => {
  it('finds the deepest node under the point and skips the dragged subtree', () => {
    expect(nodeAt(NODES, { x: 50, y: 50 })?.id).toBe('a');
    expect(nodeAt(NODES, { x: 300, y: 300 })?.id).toBe('panel');
    expect(nodeAt(NODES, { x: 900, y: 700 })?.id).toBe('root');
    expect(nodeAt(NODES, { x: 1200, y: 50 })).toBeUndefined();
    expect(nodeAt(NODES, { x: 50, y: 50 }, new Set(['a']))?.id).toBe('panel');
    expect(nodeAt([...NODES, { id: 'h', parentId: 'root', depth: 2, rect: rect(0, 0, 1000, 800), hidden: true }], { x: 900, y: 700 })?.id).toBe('root');
  });

  it('picks the deepest accepting container, a leaf means its parent', () => {
    expect(pickDropContainer(NODES, { x: 50, y: 50 }, isContainer, acceptAll)).toEqual({ targetId: 'panel', hitId: 'a' });
    expect(pickDropContainer(NODES, { x: 700, y: 50 }, isContainer, acceptAll)).toEqual({ targetId: 'root', hitId: 'c' });
    expect(pickDropContainer(NODES, { x: 2000, y: 50 }, isContainer, acceptAll)).toEqual({});
  });

  it('falls back to the nearest accepting ancestor and reports the refusal', () => {
    const refusePanel = (id: string) => (id === 'panel' ? { ok: false as const, reason: 'panel is full' } : { ok: true as const });
    expect(pickDropContainer(NODES, { x: 50, y: 50 }, isContainer, refusePanel)).toEqual({ targetId: 'root', hitId: 'a', reason: 'panel is full' });
    const refuseAll = (id: string) => ({ ok: false as const, reason: `no ${id}` });
    expect(pickDropContainer(NODES, { x: 50, y: 50 }, isContainer, refuseAll)).toEqual({ hitId: 'a', reason: 'no panel' });
  });

  it('threshold, relative rectangles, snapping', () => {
    expect(beyondThreshold({ x: 0, y: 0 }, { x: 4, y: 4 })).toBe(false);
    expect(beyondThreshold({ x: 0, y: 0 }, { x: 5, y: 0 })).toBe(true);
    expect(beyondThreshold({ x: 0, y: 0 }, { x: 0, y: -5 })).toBe(true);
    expect(relativeTo(rect(110, 220, 5, 6), rect(100, 200, 1, 1))).toEqual(rect(10, 20, 5, 6));
    expect(snapTo(13, 8)).toBe(16);
    expect(snapTo(11, 8)).toBe(8);
    expect(snapTo(11.4, 0)).toBe(11);
  });
});

describe('flex insert position', () => {
  const column = [rect(0, 0, 100, 50), rect(0, 60, 100, 50), rect(0, 120, 100, 50)];
  const row = [rect(0, 0, 100, 50), rect(110, 0, 100, 50), rect(220, 0, 100, 50)];

  it('uses the midpoints along the main axis', () => {
    expect(flexInsertIndex(column, { x: 50, y: 10 }, 'column')).toBe(0);
    expect(flexInsertIndex(column, { x: 50, y: 30 }, 'column')).toBe(1);
    expect(flexInsertIndex(column, { x: 50, y: 84 }, 'column')).toBe(1);
    expect(flexInsertIndex(column, { x: 50, y: 86 }, 'column')).toBe(2);
    expect(flexInsertIndex(column, { x: 50, y: 500 }, 'column')).toBe(3);
    expect(flexInsertIndex(row, { x: 150, y: 10 }, 'row')).toBe(1);
    expect(flexInsertIndex(row, { x: 170, y: 10 }, 'row')).toBe(2);
    expect(flexInsertIndex([], { x: 0, y: 0 }, 'row')).toBe(0);
  });

  it('groups wrapped lines and inserts in the line under the pointer', () => {
    const wrapped = [rect(0, 0, 100, 50), rect(110, 0, 100, 50), rect(0, 60, 100, 50), rect(110, 60, 100, 50)];
    expect(flexLines(wrapped, 'row')).toEqual([[0, 1], [2, 3]]);
    expect(flexInsertIndex(wrapped, { x: 10, y: 80 }, 'row', true)).toBe(2);
    expect(flexInsertIndex(wrapped, { x: 190, y: 80 }, 'row', true)).toBe(4);
    expect(flexInsertIndex(wrapped, { x: 190, y: 20 }, 'row', true)).toBe(2);
    // Below every line: the nearest (last) line.
    expect(flexInsertIndex(wrapped, { x: 10, y: 400 }, 'row', true)).toBe(2);
  });

  it('draws the placeholder line between neighbours, at the ends and in an empty container', () => {
    expect(flexIndicator(rect(0, 0, 100, 200), column, 1, 'column')).toEqual(rect(0, 53, 100, 4));
    expect(flexIndicator(rect(0, 0, 100, 200), column, 0, 'column')).toEqual(rect(0, -5, 100, 4));
    expect(flexIndicator(rect(0, 0, 100, 200), column, 3, 'column')).toEqual(rect(0, 171, 100, 4));
    expect(flexIndicator(rect(0, 0, 100, 200), [], 0, 'column')).toEqual(rect(8, 8, 84, 4));
    expect(flexIndicator(rect(0, 0, 400, 50), row, 1, 'row')).toEqual(rect(103, 0, 4, 50));
    expect(flexIndicator(rect(0, 0, 400, 50), [], 0, 'row')).toEqual(rect(8, 8, 4, 34));
  });
});

describe('grid cells', () => {
  const g = { origin: { x: 100, y: 100 }, columns: [100, 100, 100], rows: [50, 50], columnGap: 10, rowGap: 10, defaultRow: 80 };

  it('finds the hovered cell (1-based) and its rectangle', () => {
    expect(gridCellAt(g, { x: 150, y: 120 })).toEqual({ column: 1, row: 1, rect: rect(100, 100, 100, 50) });
    expect(gridCellAt(g, { x: 260, y: 170 })).toEqual({ column: 2, row: 2, rect: rect(210, 160, 100, 50) });
    expect(gridCellAt(g, { x: 390, y: 120 }).column).toBe(3);
    // Beyond the last column: the last column; below the rows: the next (implicit) row.
    expect(gridCellAt(g, { x: 900, y: 120 }).column).toBe(3);
    expect(gridCellAt(g, { x: 150, y: 400 })).toEqual({ column: 1, row: 3, rect: rect(100, 220, 100, 80) });
    expect(gridCellAt(g, { x: 0, y: 0 })).toMatchObject({ column: 1, row: 1 });
  });

  it('reads tracks and spans', () => {
    expect(parseTracks('120px 80.5px')).toEqual([120, 80.5]);
    expect(parseTracks('none')).toBeUndefined();
    expect(parseTracks('1fr 2fr')).toBeUndefined();
    expect(parseTracks('')).toBeUndefined();
    expect(columnCount(3)).toBe(3);
    expect(columnCount('4')).toBe(4);
    expect(columnCount('repeat(5, 1fr)')).toBe(5);
    expect(columnCount('200px 1fr minmax(100px, 1fr)')).toBe(3);
    expect(columnCount(undefined)).toBe(2);
    expect(equalTracks(3, 320, 10)).toEqual([100, 100, 100]);
    expect(spanFor([100, 100, 100], 10, 1, 90)).toBe(1);
    expect(spanFor([100, 100, 100], 10, 1, 180)).toBe(2);
    expect(spanFor([100, 100, 100], 10, 2, 500)).toBe(2);
    expect(spanFor([100, 100, 100], 10, 1, 320)).toBe(3);
  });
});

describe('absolute position and resize', () => {
  const base = { container: rect(100, 100, 400, 300), scroll: { x: 0, y: 0 }, zoom: 1, grab: { x: 0, y: 0 }, size: { width: 100, height: 50 }, snap: 0 };

  it('corrects for zoom and scroll, snaps and clamps', () => {
    expect(absolutePosition({ ...base, pointer: { x: 150, y: 170 } })).toEqual({ left: 50, top: 70 });
    expect(absolutePosition({ ...base, pointer: { x: 150, y: 170 }, snap: 8 })).toEqual({ left: 48, top: 72 });
    // Zoom 0.5: 400 x 300 on screen is 800 x 600 in view pixels.
    expect(absolutePosition({ ...base, container: rect(100, 100, 400, 300), zoom: 0.5, pointer: { x: 150, y: 170 } })).toEqual({ left: 100, top: 140 });
    expect(absolutePosition({ ...base, pointer: { x: 150, y: 170 }, scroll: { x: 30, y: 40 } })).toEqual({ left: 80, top: 110 });
    expect(absolutePosition({ ...base, pointer: { x: 150, y: 170 }, grab: { x: 20, y: 10 } })).toEqual({ left: 30, top: 60 });
    expect(absolutePosition({ ...base, pointer: { x: 50, y: 50 } })).toEqual({ left: 0, top: 0 });
    expect(absolutePosition({ ...base, pointer: { x: 900, y: 900 } })).toEqual({ left: 300, top: 250 });
  });

  it('resizes by handle with zoom, snap and a minimum', () => {
    const start = { width: 100, height: 50 };
    expect(resizeBox(start, 'e', { x: 30, y: 99 }, 1)).toEqual({ width: 130, height: 50 });
    expect(resizeBox(start, 's', { x: 99, y: 30 }, 1)).toEqual({ width: 100, height: 80 });
    expect(resizeBox(start, 'se', { x: 30, y: 30 }, 0.5)).toEqual({ width: 160, height: 110 });
    expect(resizeBox(start, 'se', { x: 13, y: 0 }, 1, 8)).toEqual({ width: 112, height: 48 });
    expect(resizeBox(start, 'se', { x: -500, y: -500 }, 1)).toEqual({ width: 16, height: 16 });
  });
});

describe('drop defaults and layout cleanup', () => {
  const table = { defaultSize: { width: 640, height: 360 } };
  const button = { defaultSize: { width: 120, height: 40 } };
  const container = { defaultSize: { width: 480, height: 320 }, isContainer: true };

  it('gives a dropped widget a sensible size for its parent', () => {
    // A table in a column fills the width (no Width) and keeps its height.
    expect(dropDefaults(table, 'flex', 'column')).toEqual({ Height: 360 });
    expect(dropDefaults(button, 'flex', 'column')).toEqual({ Height: 40, Width: 120 });
    // In a row: wide widgets and containers grow, narrow ones keep their width.
    expect(dropDefaults(table, 'flex', 'row')).toEqual({ FlexGrow: 1 });
    expect(dropDefaults(container, 'flex', 'row')).toEqual({ FlexGrow: 1 });
    expect(dropDefaults(button, 'flex', 'row')).toEqual({ Width: 120 });
    expect(dropDefaults(table, 'grid', 'column')).toEqual({ Height: 360 });
    expect(dropDefaults(button, 'absolute', 'column')).toEqual({ Width: 120, Height: 40 });
    expect(dropDefaults(button, 'other', 'column')).toEqual({});
    expect(dropDefaults(undefined, 'flex', 'column')).toEqual({ Height: 120 });
  });

  it('removes layout properties that do not apply under the new parent', () => {
    const props = { Width: 100, FlexGrow: 1, GridColumn: 2, Left: 5, Top: 6, Label: 'x' };
    expect(layoutCleanup(props, 'grid')).toEqual({ FlexGrow: null, Left: null, Top: null });
    expect(layoutCleanup(props, 'absolute')).toEqual({ FlexGrow: null, GridColumn: null });
    expect(layoutCleanup(props, 'flex')).toEqual({ GridColumn: null, Left: null, Top: null });
    expect(layoutCleanup({ Width: 1, Visible: false }, 'other')).toEqual({});
  });
});

describe('popover placement', () => {
  const size = { width: 320, height: 380 };
  // The builder under the Manager header (47 px) in a 1568 x 588 window.
  const below = { left: 0, top: 47, right: 1568, bottom: 588 };

  it('opens below the point when it fits', () => {
    // maxHeight is the room on that side (the popover is as high as its content up to it).
    expect(placePopover({ x: 100, y: 60 }, size, below)).toEqual({ left: 108, top: 68, maxHeight: 588 - 8 - 68, side: 'below' });
  });

  it('flips above when the room below is too small', () => {
    const p = placePopover({ x: 100, y: 560 }, size, below);
    expect(p.side).toBe('above');
    expect(p.top).toBe(560 - 8 - 380);
    expect(p.top + Math.min(size.height, p.maxHeight)).toBeLessThanOrEqual(588 - 8);
    expect(p.top).toBeGreaterThanOrEqual(47 + 8);
  });

  it('never goes under the header or past the window: the larger side with a maximum height (scrolls inside)', () => {
    const p = placePopover({ x: 1560, y: 300 }, { width: 320, height: 600 }, below);
    expect(p.top).toBeGreaterThanOrEqual(47 + 8);
    expect(p.top + p.maxHeight).toBeLessThanOrEqual(588 - 8);
    expect(p.left + 320).toBeLessThanOrEqual(1568 - 8);
    expect(p.maxHeight).toBeLessThan(600);
  });

  it('keeps a minimum height in a tiny viewport and stays inside it', () => {
    const tiny = { left: 0, top: 0, right: 360, bottom: 200 };
    const p = placePopover({ x: 350, y: 190 }, size, tiny);
    expect(p.maxHeight).toBeGreaterThan(0);
    expect(p.top).toBeGreaterThanOrEqual(8);
    expect(p.top + p.maxHeight).toBeLessThanOrEqual(200 - 8);
    expect(p.left).toBeGreaterThanOrEqual(8);
  });

  it('intersects bounds and computes the scroll that reveals a box', () => {
    expect(intersectBounds({ left: 0, top: 47, right: 2000, bottom: 900 }, { left: 0, top: 0, right: 1568, bottom: 588 }))
      .toEqual({ left: 0, top: 47, right: 1568, bottom: 588 });
    const view = rect(300, 50, 900, 600);
    expect(revealDelta(rect(400, 100, 100, 100), view)).toEqual({ x: 0, y: 0 });
    expect(revealDelta(rect(400, 700, 100, 100), view)).toEqual({ x: 0, y: 700 + 100 + 16 - 650 });
    expect(revealDelta(rect(400, 10, 100, 100), view).y).toBe(10 - 16 - 50);
  });
});

describe('Escape in dialogs', () => {
  const select = (): HTMLSelectElement => document.createElement('select');
  it('treats drop-downs and picker inputs as controls with their own popup', () => {
    expect(hasOwnPopup(select())).toBe(true);
    const list = select();
    list.setAttribute('size', '6');
    expect(hasOwnPopup(list)).toBe(false);
    const multi = select();
    multi.multiple = true;
    expect(hasOwnPopup(multi)).toBe(false);
    const date = document.createElement('input');
    date.type = 'date';
    expect(hasOwnPopup(date)).toBe(true);
    expect(hasOwnPopup(document.createElement('input'))).toBe(false);
    expect(hasOwnPopup(null)).toBe(false);
  });

  it('leaves the first Escape to the drop-down; a second one on it within the time closes', () => {
    const s = select();
    expect(dialogEscape(s, undefined, 1000)).toBe('control');
    expect(dialogEscape(s, { target: s, at: 1000 }, 1000 + ESCAPE_REPEAT_MS)).toBe('close');
    expect(dialogEscape(s, { target: s, at: 1000 }, 1001 + ESCAPE_REPEAT_MS)).toBe('control');
    expect(dialogEscape(s, { target: select(), at: 1000 }, 1100)).toBe('control');
    expect(dialogEscape(document.createElement('button'), undefined, 0)).toBe('close');
  });
});
