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
 * Style rules of docs/presentation.md, "How a theme is chosen". happy-dom has no CSS cascade (custom properties do not inherit into shadow
 * roots there and `var()` is not resolved), so these tests assert the rules as written: the view boundary of
 * `<or-view-runtime>`, and that every built-in takes its colours, font and radius from catalogue tokens with the
 * values of today as fallbacks. That the rules actually produce the colours is for a real browser.
 */
import { describe, expect, it } from 'vitest';
import { OrViewRuntime } from '../src/runtime/view-runtime-element.js';
import { TOKEN_FALLBACKS, themeToken, tokenVar } from '../src/core/theme-tokens.js';
import { cssRule, stylesText } from './css-rules.js';

const widgetCss = import.meta.glob<string>('../../backend/src/main/resources/builtin/*/widget.css', { query: '?raw', import: 'default', eager: true });
const css = Object.fromEntries(Object.entries(widgetCss).map(([path, text]) => [path.split('/').slice(-2)[0] as string, text]));
const strip = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '');

/** The outermost `var(...)` expressions of a CSS text (balanced parentheses, white space collapsed). */
function outerVars(text: string): string[] {
  const out: string[] = [];
  let i = text.indexOf('var(');
  while (i >= 0) {
    let depth = 0;
    let j = i;
    for (; j < text.length; j++) {
      if (text[j] === '(') depth++;
      else if (text[j] === ')' && --depth === 0) break;
    }
    out.push(text.slice(i, j + 1).replace(/\s+/g, ' '));
    i = text.indexOf('var(', j + 1);
  }
  return out;
}

describe('or-view-runtime view boundary', () => {
  const text = stylesText(OrViewRuntime.styles);

  it('resets the studio colours at the stage of a root view, and inherits them for a page in a layout', () => {
    expect(cssRule(text, '.stage')).toMatchObject({ '--vs-surface': 'initial', '--vs-text': 'initial', '--vs-border': 'initial' });
    expect(cssRule(text, ':host([data-inherit-theme]) .stage')).toMatchObject({ '--vs-surface': 'inherit', '--vs-text': 'inherit', '--vs-border': 'inherit' });
  });

  it('gives the view its text colour, font and background from the tokens', () => {
    const view = cssRule(text, '.stage > .vs-view');
    expect(view['color']).toBe('var(--vs-text, var(--or-app-color3, inherit))');
    expect(view['font-family']).toBe('var(--vs-font-family, inherit)');
    expect(view['font-size']).toBe('var(--vs-font-size, inherit)');
    expect(view['background-color']).toBe('var(--vs-background, var(--or-app-color2, #f9f9f9))');
  });
});

describe('built-in widget styles take catalogue tokens', () => {
  it('covers all twelve built-ins', () => {
    expect(Object.keys(css).sort()).toEqual([
      'absolute-container', 'button', 'data-table', 'echarts-chart', 'flex-container', 'grid-container', 'locale-select',
      'menu-nav', 'text-input', 'theme-select', 'value-display', 'view-slot',
    ]);
  });

  for (const [name, text] of Object.entries(css)) {
    it(`${name}: Manager colours only as fallbacks of --vs tokens, radius and font from tokens, no bare colours`, () => {
      const lines = strip(text).split('\n');
      for (const line of lines.filter((l) => l.includes('var(--or-app-color'))) expect(line, line).toMatch(/var\(--vs-[a-z0-9-]+,/);
      for (const line of lines.filter((l) => /^\s*border-radius\s*:/.test(l))) expect(line, line).toContain('var(--vs-radius');
      for (const line of lines.filter((l) => /^\s*font-family\s*:/.test(l))) expect(line, line).toContain('var(--vs-font-family');
      for (const line of lines.filter((l) => /#[0-9a-fA-F]{3,8}\b/.test(l))) expect(line, line).toContain('var(');
      for (const line of lines.filter((l) => /^\s*(color|background(-color)?|border(-[a-z]+)?-color)\s*:/.test(l))) {
        expect(line, line).toMatch(/var\(|inherit|transparent|currentColor|none|initial/);
      }
    });
  }

  it('uses the catalogue names it relies on', () => {
    const all = Object.values(css).join('\n');
    for (const token of ['--vs-text', '--vs-border', '--vs-accent', '--vs-surface', '--vs-radius', '--vs-font-family', '--vs-font-size',
      '--vs-label-font-size', '--vs-state-good', '--vs-state-warning', '--vs-state-critical']) {
      expect(themeToken(token), token).toBeDefined();
      expect(all, token).toContain(`var(${token}`);
    }
  });

  it('value-display keeps the legacy state colours as fallbacks after the state tokens', () => {
    const text = strip(css['value-display'] as string);
    expect(text).toContain('var(--vs-state-good, var(--vs-good-color, var(--or-app-color4, #4d9d2a)))');
    expect(text).toMatch(/\[data-state-def\]/);
    expect(text).toContain('var(--vs-value-state-color');
  });

  it('data-table styles its state cells from the values the widget sets', () => {
    const text = strip(css['data-table'] as string);
    expect(text).toContain('var(--vs-table-state-color');
    expect(text).toContain('var(--vs-table-state-background');
  });
});

describe('page background, table header and scroll bars follow the theme', () => {
  const runtime = stylesText(OrViewRuntime.styles);
  const table = strip(css['data-table'] as string);

  it('has catalogue tokens for the page background (today\'s page colour), the header text and the scroll bars', () => {
    expect(themeToken('--vs-background')).toMatchObject({ group: 'Colours', type: 'color', default: '#f9f9f9' });
    expect(themeToken('--vs-header-background')?.default).toBe('#f5f5f5');
    expect(themeToken('--vs-header-text')).toMatchObject({ type: 'color', default: '#4c4c4c' });
    expect(themeToken('--vs-scrollbar-color')).toMatchObject({ type: 'text', default: 'auto' });
    expect(themeToken('--vs-chart-palette')?.type).toBe('text');
  });

  it('a host root paints the page background over the whole view; a page in a layout only a theme\'s', () => {
    expect(cssRule(runtime, '.stage > .vs-view')['background-color']).toBe('var(--vs-background, var(--or-app-color2, #f9f9f9))');
    expect(cssRule(runtime, ':host([data-inherit-theme]) .stage > .vs-view')['background-color']).toBe('var(--vs-background, transparent)');
  });

  it('takes the scroll bar colours from the theme, on the view (inherited by every scroller in it) and on the stage', () => {
    expect(cssRule(runtime, '.stage > .vs-view')['scrollbar-color']).toBe('var(--vs-scrollbar-color, auto)');
    expect(cssRule(runtime, '.stage')['scrollbar-color']).toBe('var(--vs-scrollbar-color, auto)');
  });

  it('data-table: the header follows the surface and text of a theme that does not set the header tokens', () => {
    const th = cssRule(table, '.vs-table__table th');
    expect(th['background']).toBe('var(--vs-header-background, var(--vs-surface, var(--or-app-color2, #f5f5f5)))');
    expect(th['color']).toBe('var(--vs-header-text, var(--vs-text, var(--or-app-color3, #4c4c4c)))');
  });

  it('data-table header: the CSS is exactly the shared fallback chain the contrast check uses', () => {
    const th = cssRule(table, '.vs-table__table th');
    expect(th['background']).toBe(tokenVar('--vs-header-background'));
    expect(th['color']).toBe(tokenVar('--vs-header-text'));
  });

  it('every colour of TOKEN_FALLBACKS is written by the built-ins with exactly its chain', () => {
    // Deliberately transparent surfaces (a chart and a menu sit on what is behind them) are not the surface colour.
    // menu-nav draws its separators lighter when nothing is set (a border, not part of a contrast pair).
    const allowed = new Set(['var(--vs-surface, transparent)', 'var(--vs-border, var(--or-app-color5, #e6e6e6))']);
    const seen = new Set<string>();
    for (const [widget, text] of Object.entries(css)) {
      for (const expr of outerVars(strip(text))) {
        const name = /^var\((--[a-z0-9-]+)/.exec(expr)?.[1] as string;
        if (!TOKEN_FALLBACKS[name] || allowed.has(expr)) continue;
        seen.add(name);
        expect(expr, `${widget}: ${expr}`).toBe(tokenVar(name));
      }
    }
    expect([...seen].sort()).toEqual(Object.keys(TOKEN_FALLBACKS).sort());
  });

  it('containers stay transparent', () => {
    for (const name of ['flex-container', 'grid-container', 'absolute-container', 'view-slot']) {
      expect(strip(css[name] as string), name).toContain('background: var(--vs-container-background, transparent)');
    }
  });
});
