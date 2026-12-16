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
 * Reserved layout properties of a child node (docs/views.md, "Layout"), applied by the runtime to the child's host
 * element. Pure functions over a style declaration, shared with the builder (which shows the properties that apply
 * under the current parent).
 */
import type { WidgetManifest } from '../core/types.js';

export type LayoutKind = 'flex' | 'grid' | 'absolute' | 'other';
/** Main axis of a flex container (its `Direction` property; a container without one is a CSS row). */
export type FlexDirection = 'row' | 'column';

/** Layout properties that apply to a child, by the kind of its parent. `Width`, `Height`, `Visible` always apply. */
export const LAYOUT_PROPERTIES_BY_KIND: Readonly<Record<LayoutKind, readonly string[]>> = {
  flex: ['Width', 'Height', 'Visible', 'FlexGrow', 'FlexShrink', 'AlignSelf'],
  grid: ['Width', 'Height', 'Visible', 'GridColumn', 'GridRow', 'GridColumnSpan', 'GridRowSpan'],
  absolute: ['Width', 'Height', 'Visible', 'Left', 'Top', 'ZIndex'],
  other: ['Width', 'Height', 'Visible'],
};

/**
 * The layout kind a container gives its children: `absolute-container` is absolute, a manifest with
 * `isFlexContainer` is flex, `grid-container` is grid, everything else (including no parent) is other.
 */
export function layoutKindOf(parent: Pick<WidgetManifest, 'name' | 'isFlexContainer'> | undefined): LayoutKind {
  if (!parent) return 'other';
  if (parent.name === 'absolute-container') return 'absolute';
  if (parent.isFlexContainer === true) return 'flex';
  if (parent.name === 'grid-container') return 'grid';
  return 'other';
}

/**
 * The main axis of a flex container: its current `Direction` value, else the manifest default, else `row` (the CSS
 * default of a flex box without a direction).
 */
export function flexDirectionOf(value: unknown, manifest?: Pick<WidgetManifest, 'properties'>): FlexDirection {
  const v = value ?? manifest?.properties['Direction']?.defaultValue;
  if (v === 'column' || v === 'row') return v;
  // An unknown value: the built-in flex container falls back to a column; a box without the property is a row.
  return manifest?.properties['Direction'] ? 'column' : 'row';
}

/** The CSS properties the runtime may set on a host element (cleared before a new layout is applied). */
const MANAGED = ['width', 'height', 'min-width', 'min-height', 'display', 'flex-grow', 'flex-shrink', 'flex-basis', 'align-self',
  'grid-column', 'grid-row', 'position', 'left', 'top', 'z-index', 'box-sizing'] as const;

function length(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return `${Math.max(0, value)}px`;
  if (typeof value === 'string' && value.trim() !== '' && value.length <= 60 && !/[;{}<>]/.test(value)) return value.trim();
  return undefined;
}

function offset(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return `${value}px`;
  return length(value);
}

function number(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return String(Number(value));
  return undefined;
}

function positiveInt(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : undefined;
}

const ALIGN_SELF = ['auto', 'stretch', 'flex-start', 'center', 'flex-end', 'baseline'];

function gridLine(start: unknown, span: unknown): string | undefined {
  const s = positiveInt(start);
  const n = positiveInt(span);
  if (s !== undefined) return n !== undefined ? `${s} / span ${n}` : `${s}`;
  return n !== undefined ? `span ${n}` : undefined;
}

/**
 * Computes the inline style of a child host element. `defaultSize` is used for `Width` / `Height` in absolute
 * parents only; elsewhere an unset size leaves the widget's own `:host` rule in charge (`auto` from the runtime's
 * point of view).
 *
 * In a flex parent a child with an explicit size along the main axis (`Height` in a column, `Width` in a row) does
 * not shrink below it (`flex-shrink: 0`) unless `FlexShrink` is set: a table of Height 200 stays 200 px high when
 * more widgets are added, and the container (or the page) scrolls instead.
 *
 * `fill` (a view that fills its host: a LAYOUT in the view host and on the builder canvas, docs/navigation.md, "`view-slot`"): the
 * sizes down the tree are definite, so a flex child without a size on the main axis takes its content size there
 * (`auto`, no shrinking) instead of the widget's `:host` percentage, and a child with `FlexGrow` takes the remaining
 * space (`flex-basis: 0`, minimum size 0, so its content neither pushes it nor the frame).
 */
export function layoutStyle(layout: Readonly<Record<string, unknown>>, kind: LayoutKind,
  defaultSize?: { width: number; height: number }, direction: FlexDirection = 'column', fill = false): Record<string, string> {
  const out: Record<string, string> = {};
  const width = length(layout['Width']) ?? (kind === 'absolute' && defaultSize ? `${defaultSize.width}px` : undefined);
  const height = length(layout['Height']) ?? (kind === 'absolute' && defaultSize ? `${defaultSize.height}px` : undefined);
  if (width !== undefined) out['width'] = width;
  if (height !== undefined) out['height'] = height;
  if (width !== undefined || height !== undefined) out['box-sizing'] = 'border-box';
  if (kind === 'flex') {
    const grow = number(layout['FlexGrow']);
    const shrink = number(layout['FlexShrink']);
    const align = layout['AlignSelf'];
    const mainSize = direction === 'column' ? height : width;
    if (grow !== undefined) out['flex-grow'] = grow;
    if (shrink !== undefined) out['flex-shrink'] = shrink;
    else if (mainSize !== undefined) out['flex-shrink'] = '0';
    if (fill && mainSize === undefined) {
      if (grow !== undefined && Number(grow) > 0) {
        out['flex-basis'] = '0px';
        out['min-width'] = '0px';
        out['min-height'] = '0px';
      } else {
        out[direction === 'column' ? 'height' : 'width'] = 'auto';
        if (shrink === undefined) out['flex-shrink'] = '0';
      }
    }
    if (typeof align === 'string' && ALIGN_SELF.includes(align)) out['align-self'] = align;
    // AlignSelf stretch in a row stretches the widget to the row's height even when its own rule gives it a natural
    // height (the button's `height: fit-content`): stretching needs an `auto` height.
    if (align === 'stretch' && direction === 'row' && height === undefined) out['height'] = 'auto';
  } else if (kind === 'grid') {
    const column = gridLine(layout['GridColumn'], layout['GridColumnSpan']);
    const row = gridLine(layout['GridRow'], layout['GridRowSpan']);
    if (column !== undefined) out['grid-column'] = column;
    if (row !== undefined) out['grid-row'] = row;
  } else if (kind === 'absolute') {
    out['position'] = 'absolute';
    out['left'] = offset(layout['Left']) ?? '0px';
    out['top'] = offset(layout['Top']) ?? '0px';
    const z = number(layout['ZIndex']);
    if (z !== undefined) out['z-index'] = String(Math.trunc(Number(z)));
  }
  if (layout['Visible'] === false) out['display'] = 'none';
  return out;
}

/**
 * The inline style of the root widget's host element. The root sits in the view element (a flex column with a
 * minimum height of the page or canvas): it fills that minimum height and grows with its content, so the page (or
 * the builder canvas) scrolls instead of squeezing the widgets. A root with its own `Height` keeps that height.
 *
 * `fill` (a LAYOUT in the view host or on the builder canvas): the view element has the host's height, and the root
 * fills exactly that (`flex: 1 1 0`, minimum size 0): it does not grow with its content; the page scrolls inside the
 * layout's `view-slot` instead (docs/navigation.md, "`view-slot`").
 */
export function rootLayoutStyle(layout: Readonly<Record<string, unknown>>, fill = false): Record<string, string> {
  const out: Record<string, string> = {};
  const width = length(layout['Width']);
  const height = length(layout['Height']);
  if (width !== undefined) out['width'] = width;
  if (fill && height === undefined) {
    out['height'] = 'auto';
    out['box-sizing'] = 'border-box';
    out['flex-grow'] = '1';
    out['flex-shrink'] = '1';
    out['flex-basis'] = '0px';
    out['min-height'] = '0px';
    out['min-width'] = '0px';
    if (layout['Visible'] === false) out['display'] = 'none';
    return out;
  }
  out['height'] = height ?? 'auto';
  out['box-sizing'] = 'border-box';
  out['flex-grow'] = height === undefined ? '1' : '0';
  out['flex-shrink'] = '0';
  out['flex-basis'] = 'auto';
  if (layout['Visible'] === false) out['display'] = 'none';
  return out;
}

/** Applies `layoutStyle` (or `rootLayoutStyle` for `kind` 'root') to an element, removing what an earlier layout had set. */
export function applyLayout(element: HTMLElement, layout: Readonly<Record<string, unknown>>, kind: LayoutKind | 'root',
  defaultSize?: { width: number; height: number }, direction: FlexDirection = 'column', fill = false): void {
  const style = element.style;
  for (const name of MANAGED) style.removeProperty(name);
  const computed = kind === 'root' ? rootLayoutStyle(layout, fill) : layoutStyle(layout, kind, defaultSize, direction, fill);
  for (const [name, value] of Object.entries(computed)) style.setProperty(name, value);
}
