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
 * Reads style rules from CSS text (a widget.css, a Lit `css` result). happy-dom has no layout engine and does not
 * apply `:host` rules of adopted sheets to computed styles, so the layout tests assert the rules themselves.
 */
import type { CSSResultGroup } from 'lit';

/** The declarations of every rule whose selector list contains `selector` exactly, merged in source order. */
export function cssRule(cssText: string, selector: string): Record<string, string> {
  const text = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: Record<string, string> = {};
  for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (m[1] ?? '').split(',').map((s) => s.trim().replace(/\s+/g, ' '));
    if (!selectors.includes(selector)) continue;
    for (const decl of (m[2] ?? '').split(';')) {
      const i = decl.indexOf(':');
      if (i < 0) continue;
      out[decl.slice(0, i).trim()] = decl.slice(i + 1).trim().replace(/\s+/g, ' ');
    }
  }
  return out;
}

/** The text of a Lit element's `static styles`. */
export function stylesText(styles: CSSResultGroup | undefined): string {
  if (!styles) return '';
  if (Array.isArray(styles)) return styles.map((s) => stylesText(s as CSSResultGroup)).join('\n');
  return (styles as { cssText?: string }).cssText ?? '';
}

/** The inline style of an element as a map (property names as written by `style.setProperty`). */
export function inlineStyle(el: Element | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const style = (el as HTMLElement | null | undefined)?.style;
  if (!style) return out;
  for (let i = 0; i < style.length; i++) {
    const name = style.item(i);
    out[name] = style.getPropertyValue(name);
  }
  return out;
}
