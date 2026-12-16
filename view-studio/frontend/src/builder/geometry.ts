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
 * Pure geometry of the builder canvas (docs/views.md, "The View Builder"): hit testing over the node tree, the insert position in a flex
 * container, the cell of a grid, the position in an absolute container, resize and the layout defaults of a dropped
 * widget. No DOM: the canvas passes bounding rectangles (viewport coordinates), so that everything here is unit
 * tested with rectangle fixtures.
 */
import { LAYOUT_PROPERTIES, type LayoutPatch } from './model/index.js';
import type { WidgetManifest } from '../core/types.js';

export interface Rect { left: number; top: number; width: number; height: number }
export interface Point { x: number; y: number }
export type LayoutKind = 'flex' | 'grid' | 'absolute' | 'other';
export type Direction = 'row' | 'column';

export const DRAG_THRESHOLD = 4;
export const SNAP = 8;

export function rect(left: number, top: number, width: number, height: number): Rect {
  return { left, top, width, height };
}

export function contains(r: Rect, p: Point): boolean {
  return r.width > 0 && r.height > 0 && p.x >= r.left && p.x <= r.left + r.width && p.y >= r.top && p.y <= r.top + r.height;
}

/** `r` moved into the coordinates of `origin` (overlay coordinates are relative to the canvas content). */
export function relativeTo(r: Rect, origin: Rect): Rect {
  return { left: r.left - origin.left, top: r.top - origin.top, width: r.width, height: r.height };
}

/** True once the pointer moved more than the drag threshold (4 px) from where it went down. */
export function beyondThreshold(start: Point, p: Point, threshold = DRAG_THRESHOLD): boolean {
  return Math.abs(p.x - start.x) > threshold || Math.abs(p.y - start.y) > threshold;
}

// ---------------------------------------------------------------------------------------------------------------
// Hit testing

export interface HitNode {
  id: string;
  parentId: string | undefined;
  /** Root = 1. */
  depth: number;
  rect: Rect;
  hidden?: boolean;
}

/**
 * The deepest visible node whose rectangle contains the point; on equal depth the later node wins (it paints on
 * top). Nodes in `skip` (for example the subtree being dragged) are ignored.
 */
export function nodeAt(nodes: readonly HitNode[], p: Point, skip?: ReadonlySet<string>): HitNode | undefined {
  let best: HitNode | undefined;
  for (const n of nodes) {
    if (n.hidden || skip?.has(n.id) || !contains(n.rect, p)) continue;
    if (!best || n.depth >= best.depth) best = n;
  }
  return best;
}

export type Acceptance = { ok: true } | { ok: false; reason: string };

export interface DropPick {
  /** The container that takes the drop; absent when none does. */
  targetId?: string;
  /** The deepest node under the pointer (after `skip`). */
  hitId?: string;
  /** Why the deepest container under the pointer refused (shown next to the pointer). */
  reason?: string;
}

/**
 * docs/views.md, "The View Builder": one hit test per move over the node tree. The deepest container under the pointer that accepts the
 * dragged widget wins; otherwise the nearest accepting ancestor. A leaf under the pointer means "drop into its
 * parent". The first refusal on the way up is reported (`reason`), also when an ancestor accepts.
 */
export function pickDropContainer(nodes: readonly HitNode[], p: Point, isContainer: (id: string) => boolean,
  accept: (id: string) => Acceptance, skip?: ReadonlySet<string>): DropPick {
  const hit = nodeAt(nodes, p, skip);
  if (!hit) return {};
  const byId = new Map(nodes.map((n) => [n.id, n]));
  let reason: string | undefined;
  let current: HitNode | undefined = hit;
  while (current) {
    if (isContainer(current.id)) {
      const a = accept(current.id);
      if (a.ok) return reason === undefined ? { targetId: current.id, hitId: hit.id } : { targetId: current.id, hitId: hit.id, reason };
      reason ??= a.reason;
    }
    current = current.parentId === undefined ? undefined : byId.get(current.parentId);
  }
  return reason === undefined ? { hitId: hit.id } : { hitId: hit.id, reason };
}

// ---------------------------------------------------------------------------------------------------------------
// Flex containers

const mid = (r: Rect, axis: 'x' | 'y'): number => (axis === 'x' ? r.left + r.width / 2 : r.top + r.height / 2);

/**
 * Lines of a wrapping flex container: children grouped by overlap on the cross axis, in document order. Each line
 * holds the indexes of its children.
 */
export function flexLines(children: readonly Rect[], direction: Direction): number[][] {
  const cross = direction === 'row' ? 'y' : 'x';
  const lines: { start: number; end: number; items: number[] }[] = [];
  children.forEach((r, i) => {
    const start = cross === 'y' ? r.top : r.left;
    const end = start + (cross === 'y' ? r.height : r.width);
    const line = lines.at(-1);
    if (line && start < line.end && end > line.start) {
      line.items.push(i);
      line.start = Math.min(line.start, start);
      line.end = Math.max(line.end, end);
    } else {
      lines.push({ start, end, items: [i] });
    }
  });
  return lines.map((l) => l.items);
}

/**
 * Insert index in a flex container from the midpoints of the children along the main axis (docs/views.md, "The View Builder"). The
 * children are those that stay (the dragged widget excluded), so the index is the one `moveWidget` expects. With
 * wrapping, the line under the pointer (or the nearest one) is used first.
 */
export function flexInsertIndex(children: readonly Rect[], p: Point, direction: Direction, wrap = false): number {
  if (children.length === 0) return 0;
  const main = direction === 'row' ? 'x' : 'y';
  const pm = main === 'x' ? p.x : p.y;
  let candidates = children.map((_, i) => i);
  if (wrap) {
    const lines = flexLines(children, direction);
    const pc = main === 'x' ? p.y : p.x;
    let best = lines[0] as number[];
    let bestDistance = Infinity;
    for (const line of lines) {
      const rs = line.map((i) => children[i] as Rect);
      const start = Math.min(...rs.map((r) => (main === 'x' ? r.top : r.left)));
      const end = Math.max(...rs.map((r) => (main === 'x' ? r.top + r.height : r.left + r.width)));
      const d = pc < start ? start - pc : pc > end ? pc - end : 0;
      if (d < bestDistance) { best = line; bestDistance = d; }
    }
    candidates = best;
  }
  for (const i of candidates) {
    if (pm < mid(children[i] as Rect, main)) return i;
  }
  return (candidates.at(-1) as number) + 1;
}

/**
 * The drop indicator of a flex insert: a 4 px bar between the neighbours at `index` (across the full cross size of
 * the neighbour), or at the start of the content box of an empty container.
 */
export function flexIndicator(container: Rect, children: readonly Rect[], index: number, direction: Direction): Rect {
  const T = 4;
  const before = children[index - 1];
  const after = children[index];
  if (direction === 'column') {
    if (!before && !after) return rect(container.left + 8, container.top + 8, Math.max(0, container.width - 16), T);
    const ref = (after ?? before) as Rect;
    const y = before && after ? (before.top + before.height + after.top) / 2 : after ? after.top - 3 : (before as Rect).top + (before as Rect).height + 3;
    return rect(ref.left, y - T / 2, ref.width, T);
  }
  if (!before && !after) return rect(container.left + 8, container.top + 8, T, Math.max(0, container.height - 16));
  const ref = (after ?? before) as Rect;
  const x = before && after && Math.abs(before.top - after.top) < 1
    ? (before.left + before.width + after.left) / 2
    : after ? after.left - 3 : (before as Rect).left + (before as Rect).width + 3;
  return rect(x - T / 2, ref.top, T, ref.height);
}

// ---------------------------------------------------------------------------------------------------------------
// Grid containers

/** Track sizes from a computed `grid-template-columns` / `-rows` value (`"120px 80.5px"`); undefined otherwise. */
export function parseTracks(text: string | undefined | null): number[] | undefined {
  if (!text) return undefined;
  const parts = text.trim().split(/\s+/);
  if (parts.length === 0 || parts[0] === 'none') return undefined;
  const out: number[] = [];
  for (const p of parts) {
    const m = /^(-?\d+(?:\.\d+)?)px$/.exec(p);
    if (!m) return undefined;
    out.push(Number(m[1]));
  }
  return out;
}

/** Number of columns of the grid widget's `Columns` value: a count `n`, or the number of tracks of a template. */
export function columnCount(columns: unknown): number {
  if (typeof columns === 'number' && Number.isInteger(columns) && columns >= 1) return Math.min(columns, 48);
  if (typeof columns === 'string') {
    const t = columns.trim();
    if (/^\d+$/.test(t)) return Math.max(1, Math.min(48, Number(t)));
    const repeat = /^repeat\(\s*(\d+)\s*,/.exec(t);
    if (repeat) return Math.max(1, Math.min(48, Number(repeat[1])));
    if (t !== '') return t.split(/\s+(?![^(]*\))/).length;
  }
  return 2;
}

/** `count` equal tracks filling `size` with `gap` between them. */
export function equalTracks(count: number, size: number, gap: number): number[] {
  const n = Math.max(1, count);
  const each = Math.max(0, (size - gap * (n - 1)) / n);
  return Array.from({ length: n }, () => each);
}

export interface GridGeometry {
  /** Top left corner of the grid's content box (viewport). */
  origin: Point;
  columns: readonly number[];
  /** Existing rows; the pointer below them targets the next (implicit) row. */
  rows: readonly number[];
  columnGap: number;
  rowGap: number;
  /** Height assumed for an implicit row. */
  defaultRow: number;
}

function trackAt(tracks: readonly number[], gap: number, offset: number): { index: number; start: number; size: number } | undefined {
  let pos = 0;
  for (let i = 0; i < tracks.length; i++) {
    const size = tracks[i] as number;
    if (offset < pos + size + gap / 2 || i === tracks.length - 1 && offset < pos + size) return { index: i, start: pos, size };
    pos += size + gap;
  }
  return undefined;
}

/** The cell under the pointer (1-based column and row) and its rectangle (viewport). */
export function gridCellAt(g: GridGeometry, p: Point): { column: number; row: number; rect: Rect } {
  const dx = Math.max(0, p.x - g.origin.x);
  const dy = Math.max(0, p.y - g.origin.y);
  const col = trackAt(g.columns, g.columnGap, dx) ?? (() => {
    const i = Math.max(0, g.columns.length - 1);
    const start = g.columns.slice(0, i).reduce((a, b) => a + b + g.columnGap, 0);
    return { index: i, start, size: g.columns[i] ?? 0 };
  })();
  const row = trackAt(g.rows, g.rowGap, dy) ?? {
    index: g.rows.length,
    start: g.rows.reduce((a, b) => a + b + g.rowGap, 0),
    size: g.defaultRow,
  };
  return {
    column: col.index + 1,
    row: row.index + 1,
    rect: rect(g.origin.x + col.start, g.origin.y + row.start, col.size, row.size),
  };
}

/** How many tracks from `start` (1-based) a size covers (at least 1, at most to the last track). */
export function spanFor(tracks: readonly number[], gap: number, start: number, size: number): number {
  let covered = 0;
  let n = 0;
  for (let i = start - 1; i < tracks.length; i++) {
    const t = tracks[i] as number;
    const next = covered + (n > 0 ? gap : 0) + t;
    if (n > 0 && size < (covered + next) / 2) break;
    covered = next;
    n++;
  }
  return Math.max(1, n);
}

// ---------------------------------------------------------------------------------------------------------------
// Absolute containers

export interface AbsoluteDrop {
  /** The container's box (viewport, scaled by the zoom). */
  container: Rect;
  /** Scroll offset of the container's content (unscaled). */
  scroll: Point;
  zoom: number;
  pointer: Point;
  /** Where the widget was grabbed, relative to its top left corner (unscaled); {0, 0} for a new widget. */
  grab: Point;
  /** Size of the widget (unscaled). */
  size: { width: number; height: number };
  /** Grid snap in pixels (0 = off). */
  snap: number;
}

export function snapTo(value: number, snap: number): number {
  return snap > 0 ? Math.round(value / snap) * snap : Math.round(value);
}

/** `Left` / `Top` of a drop: zoom and scroll corrected, snapped, clamped to the container (docs/views.md, "The View Builder"). */
export function absolutePosition(d: AbsoluteDrop): { left: number; top: number } {
  const zoom = d.zoom > 0 ? d.zoom : 1;
  const width = d.container.width / zoom;
  const height = d.container.height / zoom;
  let left = (d.pointer.x - d.container.left) / zoom + d.scroll.x - d.grab.x;
  let top = (d.pointer.y - d.container.top) / zoom + d.scroll.y - d.grab.y;
  left = snapTo(left, d.snap);
  top = snapTo(top, d.snap);
  const maxLeft = Math.max(0, width + d.scroll.x - d.size.width);
  const maxTop = Math.max(0, height + d.scroll.y - d.size.height);
  return { left: Math.max(0, Math.min(maxLeft, left)), top: Math.max(0, Math.min(maxTop, top)) };
}

// ---------------------------------------------------------------------------------------------------------------
// Resize

export type Handle = 'e' | 's' | 'se';

/** New size from a resize drag (pointer delta in viewport pixels), unscaled, snapped, at least `min`. */
export function resizeBox(start: { width: number; height: number }, handle: Handle, delta: Point, zoom: number,
  snap = 0, min = 16): { width: number; height: number } {
  const z = zoom > 0 ? zoom : 1;
  const width = handle === 's' ? start.width : start.width + delta.x / z;
  const height = handle === 'e' ? start.height : start.height + delta.y / z;
  return { width: Math.max(min, snapTo(width, snap)), height: Math.max(min, snapTo(height, snap)) };
}

// ---------------------------------------------------------------------------------------------------------------
// Layout of a dropped or moved widget

/** Widgets that should take the available space in a row (tables, charts, containers). */
function isWide(m: Pick<WidgetManifest, 'defaultSize' | 'isContainer'>): boolean {
  return m.isContainer === true || (m.defaultSize?.width ?? 0) >= 400;
}

/**
 * Layout properties of a widget dropped into a parent of `kind`, so that it looks right at once: in a column a
 * fixed height from the manifest's default size (the built-ins fill their host, so without a height all children of
 * a column would share it), narrow widgets also their width; in a row the width, wide widgets grow instead (a data
 * table fills the width); in a grid the cell and the default height; in an absolute container the default size.
 */
export function dropDefaults(m: Pick<WidgetManifest, 'defaultSize' | 'isContainer'> | undefined, kind: LayoutKind,
  direction: Direction): Record<string, unknown> {
  const size = m?.defaultSize ?? { width: 240, height: 120 };
  switch (kind) {
    case 'flex':
      if (direction === 'column') return size.width <= 160 ? { Height: size.height, Width: size.width } : { Height: size.height };
      return m && isWide(m) ? { FlexGrow: 1 } : { Width: size.width };
    case 'grid':
      return { Height: size.height };
    case 'absolute':
      return { Width: size.width, Height: size.height };
    default:
      return {};
  }
}

/** Layout properties of `props` that do not apply under a parent of `kind` (set to null = remove). */
export function layoutCleanup(props: Readonly<Record<string, unknown>>, kind: LayoutKind): LayoutPatch {
  const patch: LayoutPatch = {};
  for (const [name, def] of Object.entries(LAYOUT_PROPERTIES)) {
    if (!(name in props) || def.appliesUnder === 'any') continue;
    const applies = (def.appliesUnder === 'flex-container' && kind === 'flex') || (def.appliesUnder === 'grid-container' && kind === 'grid')
      || (def.appliesUnder === 'absolute-container' && kind === 'absolute');
    if (!applies) patch[name] = null;
  }
  return patch;
}

// ---------------------------------------------------------------------------------------------------------------
// Popovers and scrolling

/** The visible area a popover must stay in (viewport coordinates). */
export interface Bounds { left: number; top: number; right: number; bottom: number }

export interface PopoverPlacement {
  left: number;
  top: number;
  /** The popover scrolls inside when its content is higher. */
  maxHeight: number;
  /** Below or above the anchor point. */
  side: 'below' | 'above';
}

/** Smallest height a popover gets when there is little room (unless the bounds themselves are lower). */
export const POPOVER_MIN_HEIGHT = 120;

/**
 * Places a popover of the given (natural) size next to an anchor point inside `bounds`: below and to the right of
 * the point when it fits, above the point when it fits there and not below, otherwise on the side with more room
 * with a maximum height (the content scrolls). Never outside the bounds on either axis, so never under a header
 * that lies above `bounds.top`.
 */
export function placePopover(anchor: Point, size: { width: number; height: number }, bounds: Bounds, gap = 8, margin = 8): PopoverPlacement {
  const top0 = bounds.top + margin;
  const bottom0 = Math.max(top0, bounds.bottom - margin);
  const left0 = bounds.left + margin;
  const right0 = Math.max(left0, bounds.right - margin);
  const room = bottom0 - top0;
  const ay = Math.min(Math.max(anchor.y, top0), bottom0);
  const below = bottom0 - (ay + gap);
  const above = ay - gap - top0;
  let side: 'below' | 'above';
  let avail: number;
  if (size.height <= below) { side = 'below'; avail = below; }
  else if (size.height <= above) { side = 'above'; avail = above; }
  else if (below >= above) { side = 'below'; avail = below; }
  else { side = 'above'; avail = above; }
  const maxHeight = Math.max(Math.min(POPOVER_MIN_HEIGHT, room), Math.min(avail, room));
  const height = Math.min(size.height, maxHeight);
  let top = side === 'below' ? ay + gap : ay - gap - height;
  top = Math.min(Math.max(top, top0), Math.max(top0, bottom0 - height));
  const width = Math.min(size.width, right0 - left0);
  let left = anchor.x + gap;
  left = Math.min(Math.max(left, left0), Math.max(left0, right0 - width));
  return { left: Math.round(left), top: Math.round(top), maxHeight: Math.round(maxHeight), side };
}

/** The visible part of `inner` that lies inside `outer` (both may be empty). */
export function intersectBounds(inner: Bounds, outer: Bounds): Bounds {
  return {
    left: Math.max(inner.left, outer.left), top: Math.max(inner.top, outer.top),
    right: Math.min(inner.right, outer.right), bottom: Math.min(inner.bottom, outer.bottom),
  };
}

/**
 * How far a scroll area must scroll (x, y) so that `box` is visible in `view` with a margin: nothing when it is
 * visible; a box larger than the view is aligned at its top (left) edge.
 */
export function revealDelta(box: Rect, view: Rect, margin = 16): { x: number; y: number } {
  const axis = (start: number, size: number, vStart: number, vSize: number): number => {
    const m = Math.min(margin, Math.max(0, (vSize - size) / 2));
    if (start < vStart + m) return start - vStart - m;
    if (start + size > vStart + vSize - m) return Math.min(start + size - (vStart + vSize - m), start - vStart - m);
    return 0;
  };
  return { x: Math.round(axis(box.left, box.width, view.left, view.width)), y: Math.round(axis(box.top, box.height, view.top, view.height)) };
}
