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
 * The pure parts of docs/presentation.md: the theme token catalogue and its validation, `applyTokens`
 * (set and remove exactly), and `evaluateState` (every operator, rule order, `default`, conversion, null).
 */
import { describe, expect, it } from 'vitest';
import {
  THEME_TOKENS, appliedTokens, applyTokens, catalogueDefaults, clearTokens, deriveTokens, isThemeTokenName, resolveTheme,
  sanitizeTokens, themeToken, themeValueProblem, toneBackground, toneColor,
} from '../src/core/theme-tokens.js';
import {
  STATE_OPS, evaluateState, isStateColor, isStateIcon, normalizeStateDefinitions, type StateDefinition, type StateRule,
} from '../src/core/states.js';

describe('theme token catalogue', () => {
  it('has unique names that pass the contract pattern, and a valid default for each', () => {
    const names = THEME_TOKENS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of THEME_TOKENS) {
      expect(isThemeTokenName(t.name), t.name).toBe(true);
      expect(themeValueProblem(t.default), t.name).toBeUndefined();
      expect(t.description.length, t.name).toBeGreaterThan(0);
    }
  });

  it('keeps the Manager colours with their values of today as defaults', () => {
    expect(themeToken('--or-app-color1')?.default).toBe('#ffffff');
    expect(themeToken('--or-app-color3')?.default).toBe('#4c4c4c');
    expect(themeToken('--or-app-color4')?.default).toBe('#4d9d2a');
    expect(themeToken('--or-app-color6')?.default).toBe('#be0000');
  });

  it('has a colour and a background token for every state tone', () => {
    for (const tone of ['good', 'warning', 'critical', 'info', 'neutral']) {
      expect(themeToken(`--vs-state-${tone}`)?.type).toBe('color');
      expect(themeToken(`--vs-state-${tone}-bg`)?.type).toBe('color');
      expect(toneColor(tone)).toBe(`var(--vs-state-${tone}, ${themeToken(`--vs-state-${tone}`)?.default})`);
      expect(toneBackground(tone)).toMatch(new RegExp(`^var\\(--vs-state-${tone}-bg, #`));
    }
    expect(toneColor('nope')).toBe('');
  });

  it('validates names', () => {
    expect(isThemeTokenName('--vs-accent')).toBe(true);
    expect(isThemeTokenName('--or-app-color1')).toBe(true);
    expect(isThemeTokenName('--vs-a1-b2')).toBe(true);
    for (const bad of ['--x-accent', '--vs-', '--vs-Accent', '--vs--a', 'vs-accent', '--vs-a_b', `--vs-${'a'.repeat(60)}`, 3, null]) {
      expect(isThemeTokenName(bad), String(bad)).toBe(false);
    }
  });

  it('validates values', () => {
    expect(themeValueProblem('#ffffff')).toBeUndefined();
    expect(themeValueProblem('Roboto, "Segoe UI", sans-serif')).toBeUndefined();
    expect(themeValueProblem(' #fff')).toBe('must not start or end with white space');
    expect(themeValueProblem('a\tb')).toBe('must not contain a control character');
    expect(themeValueProblem('rgb(1 2 3 / 50%)')).toBeUndefined();
    expect(themeValueProblem('')).toBe('must not be empty');
    expect(themeValueProblem('   ')).toBe('must not be empty');
    expect(themeValueProblem('a'.repeat(201))).toBe('at most 200 characters');
    expect(themeValueProblem(5)).toBe('must be a text');
    for (const bad of ['red; color: blue', 'a{b', 'a}b', '<b>', 'a>b', 'a\\b', 'a\nb', 'a\rb', 'URL(x)', 'expression(1)',
      '@import x', 'JavaScript:alert(1)', 'IMAGE(x.png)', 'image-set("a" 1x)', 'src("a")']) {
      expect(themeValueProblem(bad), bad).toBeDefined();
    }
  });

  it('sanitizes an untrusted map: valid entries only, trimmed, at most 200', () => {
    expect(sanitizeTokens({ '--vs-accent': '#123456', '--vs-surface': ' #fff ', '--x-y': 'red', '--vs-text': 'a;b', '--vs-border': 7 })).toEqual({ '--vs-accent': '#123456' });
    expect(sanitizeTokens(null)).toEqual({});
    expect(sanitizeTokens(['--vs-accent'])).toEqual({});
    const many = Object.fromEntries([...Array(250).keys()].map((i) => [`--vs-t${i}`, 'x']));
    expect(Object.keys(sanitizeTokens(many))).toHaveLength(200);
  });

  it('resolves ctx.theme as the catalogue defaults overlaid by the theme', () => {
    const t = resolveTheme({ '--vs-accent': '#ff0000', '--vs-custom-thing': '3px', '--vs-text': 'url(x)' });
    expect(t['--vs-accent']).toBe('#ff0000');
    expect(t['--vs-custom-thing']).toBe('3px');
    expect(t['--vs-text']).toBe(catalogueDefaults()['--vs-text']);
    expect(Object.keys(resolveTheme(undefined))).toHaveLength(THEME_TOKENS.length);
    expect(resolveTheme({})).not.toBe(resolveTheme({}));
  });
});

describe('applyTokens', () => {
  it('sets inline custom properties and removes exactly the ones it set before', () => {
    const el = document.createElement('div');
    el.style.setProperty('--vs-accent', 'author');
    el.style.setProperty('color', 'red');
    expect(applyTokens(el, { '--vs-text': '#111111', '--vs-border': '#222222' }).sort()).toEqual(['--vs-border', '--vs-text']);
    expect(el.style.getPropertyValue('--vs-text')).toBe('#111111');
    expect(el.style.getPropertyValue('--vs-border')).toBe('#222222');

    applyTokens(el, { '--vs-text': '#333333', '--vs-radius': '4px' });
    expect(el.style.getPropertyValue('--vs-text')).toBe('#333333');
    expect(el.style.getPropertyValue('--vs-border')).toBe('');
    expect(el.style.getPropertyValue('--vs-radius')).toBe('4px');
    expect(appliedTokens(el).sort()).toEqual(['--vs-radius', '--vs-text']);

    clearTokens(el);
    expect(el.style.getPropertyValue('--vs-text')).toBe('');
    expect(el.style.getPropertyValue('--vs-radius')).toBe('');
    expect(appliedTokens(el)).toEqual([]);
    // Never touched: properties the function did not set.
    expect(el.style.getPropertyValue('--vs-accent')).toBe('author');
    expect(el.style.getPropertyValue('color')).toBe('red');
  });

  it('writes only names and values that pass the rules, never through the style attribute text', () => {
    const el = document.createElement('div');
    applyTokens(el, { '--vs-text': 'red; background: url(x)', 'color': 'red', '--vs-accent': '#00ff00', '--vs-x': '</style>' } as Record<string, string>);
    expect(appliedTokens(el)).toEqual(['--vs-accent']);
    expect(el.getAttribute('style')).not.toContain('url');
    expect(el.style.getPropertyValue('color')).toBe('');
  });

  it('a theme that sets a tone colour but not its background gets a background derived from it', () => {
    const derived = 'color-mix(in srgb, var(--vs-state-good) 15%, transparent)';
    expect(deriveTokens({ '--vs-state-good': '#81c784' })).toEqual({ '--vs-state-good': '#81c784', '--vs-state-good-bg': derived });
    // An explicit background wins; a theme that sets neither keeps the catalogue default (nothing derived).
    expect(deriveTokens({ '--vs-state-good': '#81c784', '--vs-state-good-bg': '#102010' })['--vs-state-good-bg']).toBe('#102010');
    expect(deriveTokens({ '--vs-text': '#eeeeee' })).toEqual({ '--vs-text': '#eeeeee' });
    expect(themeValueProblem(derived)).toBeUndefined();

    const el = document.createElement('div');
    expect(applyTokens(el, { '--vs-state-good': '#81c784', '--vs-state-warning': '#ffb74d', '--vs-state-warning-bg': '#332200' }).sort())
      .toEqual(['--vs-state-good', '--vs-state-good-bg', '--vs-state-warning', '--vs-state-warning-bg']);
    expect(el.style.getPropertyValue('--vs-state-good-bg')).toBe(derived);
    expect(el.style.getPropertyValue('--vs-state-warning-bg')).toBe('#332200');
    // The derived property goes with the theme that implied it.
    applyTokens(el, { '--vs-text': '#eeeeee' });
    expect(el.style.getPropertyValue('--vs-state-good-bg')).toBe('');
    // ctx.theme sees the same value; the badge background a state result carries reads the token.
    expect(resolveTheme({ '--vs-state-critical': '#ef5350' })['--vs-state-critical-bg']).toBe('color-mix(in srgb, var(--vs-state-critical) 15%, transparent)');
    expect(resolveTheme({})['--vs-state-critical-bg']).toBe('#fdecea');
    expect(toneBackground('critical')).toBe('var(--vs-state-critical-bg, #fdecea)');
  });

  it('removes everything with null, undefined or an empty map', () => {
    const el = document.createElement('div');
    for (const empty of [null, undefined, {}]) {
      applyTokens(el, { '--vs-text': '#111111' });
      applyTokens(el, empty);
      expect(el.style.getPropertyValue('--vs-text')).toBe('');
    }
  });
});

const def = (baseType: StateDefinition['baseType'], rules: StateRule[]): StateDefinition => ({ name: 'x', baseType, rules });
const idx = (d: StateDefinition, v: unknown): number | undefined => evaluateState(d, v)?.rule;

describe('evaluateState', () => {
  it('lists the operators of each base type', () => {
    expect(STATE_OPS.NUMBER).toEqual(expect.arrayContaining(['lt', 'lte', 'gt', 'gte', 'eq', 'ne', 'between', 'default']));
    expect(STATE_OPS.STRING).toEqual(expect.arrayContaining(['eq', 'ne', 'contains', 'startsWith', 'in', 'default']));
    expect(STATE_OPS.BOOLEAN).toEqual(expect.arrayContaining(['eq', 'default']));
  });

  it('NUMBER: every operator', () => {
    const one = (op: StateRule['op'], value: unknown, value2?: unknown) => def('NUMBER', [{ op, value, ...(value2 !== undefined ? { value2 } : {}) }]);
    expect(idx(one('lt', 10), 9)).toBe(0);
    expect(idx(one('lt', 10), 10)).toBeUndefined();
    expect(idx(one('lte', 10), 10)).toBe(0);
    expect(idx(one('lte', 10), 10.5)).toBeUndefined();
    expect(idx(one('gt', 10), 11)).toBe(0);
    expect(idx(one('gt', 10), 10)).toBeUndefined();
    expect(idx(one('gte', 10), 10)).toBe(0);
    expect(idx(one('gte', 10), 9.99)).toBeUndefined();
    expect(idx(one('eq', 10), 10)).toBe(0);
    expect(idx(one('eq', 10), 11)).toBeUndefined();
    expect(idx(one('ne', 10), 11)).toBe(0);
    expect(idx(one('ne', 10), 10)).toBeUndefined();
    // between: value <= x < value2
    expect(idx(one('between', 10, 20), 10)).toBe(0);
    expect(idx(one('between', 10, 20), 19.9)).toBe(0);
    expect(idx(one('between', 10, 20), 20)).toBeUndefined();
    expect(idx(one('between', 10, 20), 9)).toBeUndefined();
    expect(idx(one('between', 10), 15)).toBeUndefined();
    // A rule value that is not a number never matches.
    expect(idx(one('lt', '10'), 5)).toBeUndefined();
  });

  it('STRING: every operator, with and without ignoreCase', () => {
    const one = (op: StateRule['op'], value: unknown, ignoreCase?: boolean) => def('STRING', [{ op, value, ...(ignoreCase ? { ignoreCase } : {}) }]);
    expect(idx(one('eq', 'Run'), 'Run')).toBe(0);
    expect(idx(one('eq', 'Run'), 'run')).toBeUndefined();
    expect(idx(one('eq', 'Run', true), 'rUN')).toBe(0);
    expect(idx(one('ne', 'Run'), 'Stop')).toBe(0);
    expect(idx(one('ne', 'Run', true), 'RUN')).toBeUndefined();
    expect(idx(one('contains', 'arm'), 'Alarm 3')).toBe(0);
    expect(idx(one('contains', 'ARM', true), 'Alarm 3')).toBe(0);
    expect(idx(one('contains', 'ARM'), 'Alarm 3')).toBeUndefined();
    expect(idx(one('startsWith', 'Al'), 'Alarm')).toBe(0);
    expect(idx(one('startsWith', 'al', true), 'Alarm')).toBe(0);
    expect(idx(one('startsWith', 'arm'), 'Alarm')).toBeUndefined();
    expect(idx(one('in', ['A', 'B']), 'B')).toBe(0);
    expect(idx(one('in', ['A', 'B']), 'b')).toBeUndefined();
    expect(idx(one('in', ['A', 'B'], true), 'b')).toBe(0);
    expect(idx(one('in', 'A'), 'A')).toBeUndefined();
  });

  it('BOOLEAN: eq', () => {
    const d = def('BOOLEAN', [{ op: 'eq', value: true, label: 'On' }, { op: 'eq', value: false, label: 'Off' }]);
    expect(evaluateState(d, true)?.label).toBe('On');
    expect(evaluateState(d, false)?.label).toBe('Off');
    expect(evaluateState(def('BOOLEAN', [{ op: 'eq', value: 'true' }]), true)).toBeUndefined();
  });

  it('takes the first matching rule; default matches anything, null included', () => {
    const d = def('NUMBER', [
      { op: 'gte', value: 90, label: 'High' },
      { op: 'gte', value: 50, label: 'Medium' },
      { op: 'default', label: 'Low' },
    ]);
    expect(evaluateState(d, 95)?.label).toBe('High');
    expect(evaluateState(d, 60)?.label).toBe('Medium');
    expect(evaluateState(d, 10)?.label).toBe('Low');
    expect(evaluateState(d, null)?.label).toBe('Low');
    expect(evaluateState(d, undefined)?.rule).toBe(2);
    expect(evaluateState(d, 'not a number')?.rule).toBe(2);
    expect(evaluateState(def('NUMBER', [{ op: 'gte', value: 1 }]), null)).toBeUndefined();
  });

  it('converts the value to the base type first', () => {
    const n = def('NUMBER', [{ op: 'gt', value: 10, label: 'big' }]);
    expect(evaluateState(n, '12')?.label).toBe('big');
    expect(evaluateState(n, '9')).toBeUndefined();
    expect(evaluateState(n, Number.NaN)).toBeUndefined();
    expect(evaluateState(n, Number.POSITIVE_INFINITY)).toBeUndefined();
    const s = def('STRING', [{ op: 'eq', value: '42', label: 'answer' }]);
    expect(evaluateState(s, 42)?.label).toBe('answer');
    const b = def('BOOLEAN', [{ op: 'eq', value: true, label: 'yes' }]);
    expect(evaluateState(b, 'true')?.label).toBe('yes');
    expect(evaluateState(b, null)).toBeUndefined();
  });

  it('fills colours from the tone; explicit colours win; unsafe styles are dropped', () => {
    const r = evaluateState(def('NUMBER', [{ op: 'default', style: { tone: 'warning', icon: 'alert', badge: true, bold: true } }]), 1);
    expect(r).toEqual({ rule: 0, tone: 'warning', color: toneColor('warning'), background: toneBackground('warning'), icon: 'alert', badge: true, bold: true });
    const own = evaluateState(def('NUMBER', [{ op: 'default', style: { tone: 'good', color: '#123456', background: 'var(--vs-accent)' } }]), 1);
    expect(own?.color).toBe('#123456');
    expect(own?.background).toBe('var(--vs-accent)');
    const bad = evaluateState(def('NUMBER', [{ op: 'default', style: { color: 'red; x: url(y)', icon: '<b>', tone: 'loud' as never } }]), 1);
    expect(bad).toEqual({ rule: 0 });
  });

  it('returns labels as written (a [[key]] is resolved by the caller) and cuts them at 120', () => {
    expect(evaluateState(def('NUMBER', [{ op: 'default', label: '[[state.high]]' }]), 1)?.label).toBe('[[state.high]]');
    expect(evaluateState(def('NUMBER', [{ op: 'default', label: 'x'.repeat(200) }]), 1)?.label).toHaveLength(120);
  });

  it('is undefined without a usable definition', () => {
    expect(evaluateState(undefined, 1)).toBeUndefined();
    expect(evaluateState({ name: 'x', baseType: 'DATE' as never, rules: [{ op: 'default' }] }, 1)).toBeUndefined();
    expect(evaluateState({ name: 'x', baseType: 'NUMBER', rules: 'no' as never }, 1)).toBeUndefined();
    expect(evaluateState(def('NUMBER', [null as never, { op: 'default', label: 'ok' }]), 1)?.label).toBe('ok');
  });

  it('checks colours and icons', () => {
    for (const ok of ['#abc', '#aabbcc', '#aabbccdd', 'rgb(1, 2, 3)', 'rgba(1,2,3,0.5)', 'RGB(1 2 3 / 50%)', 'hsl(120 50% 50%)', 'hsla(120deg, 50%, 50%, .5)', 'var(--vs-state-good)', 'var(--or-app-color4)']) {
      expect(isStateColor(ok), ok).toBe(true);
    }
    for (const bad of ['red', 'var(--x-y)', 'url(a)', 'rgb(a)', 'rgb(123)', 'rgb(1, 2)', 'rgb(1,2,3,4,5)', '#ggg', '#abcd', 'var(--vs-a, red)']) expect(isStateColor(bad), bad).toBe(false);
    expect(isStateIcon('alert-circle')).toBe(true);
    expect(isStateIcon('Alert')).toBe(false);
  });

  it('normalizes a server answer', () => {
    const list = normalizeStateDefinitions({ items: [def('NUMBER', []), { name: '', baseType: 'NUMBER', rules: [] }, { name: 'y', baseType: 'X', rules: [] }, { name: 'z', baseType: 'STRING' }] });
    expect(list.map((d) => d.name)).toEqual(['x']);
    expect(normalizeStateDefinitions([def('STRING', [])])).toHaveLength(1);
    expect(normalizeStateDefinitions('x')).toEqual([]);
  });
});
