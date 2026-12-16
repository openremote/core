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
 * State formatting (docs/presentation.md, "State definitions" and "Evaluation"): the shape of a state definition and the pure `evaluateState`.
 *
 * Rules are evaluated in order; the first match wins. The value is converted to the definition's base type with the
 * runtime's base type conversion (`convert`); `null`, `undefined`, a value that does not convert (and a number that is
 * not finite) match only `default`. A tone maps to `var(--vs-state-<tone>)` (text) and `var(--vs-state-<tone>-bg)`
 * (background); an explicit `color` / `background` wins over the tone. Colours, icons and members that do not pass
 * the contract's rules are dropped here (defence in depth: the server validates them on save, the widgets write them
 * with `style.setProperty`).
 */
import { baseTypeOf, convert } from './base-types.js';
import { isThemeTokenName, toneBackground, toneColor } from './theme-tokens.js';

export type StateBaseType = 'NUMBER' | 'STRING' | 'BOOLEAN';
export const STATE_BASE_TYPES: readonly StateBaseType[] = ['NUMBER', 'STRING', 'BOOLEAN'];

export type StateTone = 'good' | 'warning' | 'critical' | 'info' | 'neutral';
export const STATE_TONES: readonly StateTone[] = ['good', 'warning', 'critical', 'info', 'neutral'];

export type StateOp = 'lt' | 'lte' | 'gt' | 'gte' | 'eq' | 'ne' | 'between' | 'contains' | 'startsWith' | 'in' | 'default';

/** The operators per base type (`default` is allowed for every type, once, as the last rule). */
export const STATE_OPS: Readonly<Record<StateBaseType, readonly StateOp[]>> = {
  NUMBER: ['lt', 'lte', 'gt', 'gte', 'eq', 'ne', 'between', 'default'],
  STRING: ['eq', 'ne', 'contains', 'startsWith', 'in', 'default'],
  BOOLEAN: ['eq', 'default'],
};

export interface StateStyle {
  tone?: StateTone;
  color?: string;
  background?: string;
  icon?: string;
  badge?: boolean;
  bold?: boolean;
}

export interface StateRule {
  op: StateOp;
  value?: unknown;
  /** Upper bound of `between` (exclusive). */
  value2?: unknown;
  /** STRING rules only. */
  ignoreCase?: boolean;
  /** At most 120 characters; may be a `[[key]]` token (resolved by the caller, `ctx.states` does it). */
  label?: string;
  style?: StateStyle;
}

export interface StateDefinition {
  id?: string;
  name: string;
  displayName?: string;
  description?: string;
  baseType: StateBaseType;
  rules: StateRule[];
  revision?: number;
}

/** What a matching rule gives; `color` and `background` are ready to use (tone tokens filled in). */
export interface StateResult {
  label?: string;
  tone?: StateTone;
  color?: string;
  background?: string;
  icon?: string;
  badge?: boolean;
  bold?: boolean;
  /** Index of the matching rule. */
  rule: number;
}

const HEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
// Three or four numbers (optionally `%` or `deg`) separated by commas, spaces or `/`, as the server checks them.
const NUM = '[-+]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:%|deg)?';
const FUNC = new RegExp(`^(rgb|rgba|hsl|hsla)\\(\\s*${NUM}(?:(?:\\s*[,/]\\s*|\\s+)${NUM}){2,3}\\s*\\)$`, 'i');
const VAR = /^var\(\s*(--[a-z0-9-]+)\s*\)$/;
const ICON = /^[a-z0-9-]{1,40}$/;

/**
 * The colour rule of a state style (docs/presentation.md, "State definitions"): `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()` / `rgba()` /
 * `hsl()` / `hsla()` with numbers only, or `var(--vs-…)` / `var(--or-…)` with a token name.
 */
export function isStateColor(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 100) return false;
  const v = value.trim();
  if (HEX.test(v) || FUNC.test(v)) return true;
  const m = VAR.exec(v);
  return m !== null && isThemeTokenName(m[1]);
}

export function isStateIcon(value: unknown): value is string {
  return typeof value === 'string' && ICON.test(value);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The value as the definition's base type; undefined when it is missing or does not convert. */
function valueOf(def: StateDefinition, value: unknown): string | number | boolean | undefined {
  if (value === null || value === undefined) return undefined;
  const r = convert(value, baseTypeOf(value), def.baseType);
  if (!r.ok || r.value === null || r.value === undefined) return undefined;
  const v = r.value;
  if (def.baseType === 'NUMBER') return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  if (def.baseType === 'BOOLEAN') return typeof v === 'boolean' ? v : undefined;
  return typeof v === 'string' ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function matchNumber(rule: StateRule, x: number): boolean {
  const a = num(rule.value);
  if (a === undefined) return false;
  switch (rule.op) {
    case 'lt': return x < a;
    case 'lte': return x <= a;
    case 'gt': return x > a;
    case 'gte': return x >= a;
    case 'eq': return x === a;
    case 'ne': return x !== a;
    case 'between': {
      const b = num(rule.value2);
      return b !== undefined && a <= x && x < b;
    }
    default: return false;
  }
}

function matchString(rule: StateRule, x: string): boolean {
  const fold = (s: string): string => (rule.ignoreCase === true ? s.toLowerCase() : s);
  const v = fold(x);
  if (rule.op === 'in') {
    return Array.isArray(rule.value) && rule.value.some((e) => typeof e === 'string' && fold(e) === v);
  }
  if (typeof rule.value !== 'string') return false;
  const a = fold(rule.value);
  switch (rule.op) {
    case 'eq': return v === a;
    case 'ne': return v !== a;
    case 'contains': return v.includes(a);
    case 'startsWith': return v.startsWith(a);
    default: return false;
  }
}

function matches(def: StateDefinition, rule: StateRule, x: string | number | boolean | undefined): boolean {
  if (rule.op === 'default') return true;
  if (x === undefined) return false;
  switch (def.baseType) {
    case 'NUMBER': return typeof x === 'number' && matchNumber(rule, x);
    case 'STRING': return typeof x === 'string' && matchString(rule, x);
    case 'BOOLEAN': return typeof x === 'boolean' && rule.op === 'eq' && typeof rule.value === 'boolean' && rule.value === x;
    default: return false;
  }
}

function resultOf(rule: StateRule, index: number): StateResult {
  const out: StateResult = { rule: index };
  if (typeof rule.label === 'string' && rule.label !== '') out.label = rule.label.slice(0, 120);
  const style = isRecord(rule.style) ? rule.style as StateStyle : {};
  const tone = typeof style.tone === 'string' && (STATE_TONES as readonly string[]).includes(style.tone) ? style.tone : undefined;
  if (tone) out.tone = tone;
  const color = isStateColor(style.color) ? style.color.trim() : tone ? toneColor(tone) : undefined;
  const background = isStateColor(style.background) ? style.background.trim() : tone ? toneBackground(tone) : undefined;
  if (color) out.color = color;
  if (background) out.background = background;
  if (isStateIcon(style.icon)) out.icon = style.icon;
  if (style.badge === true) out.badge = true;
  if (style.bold === true) out.bold = true;
  return out;
}

/**
 * The formatting of `value` by `definition`: the first matching rule, or undefined when none matches (and there is
 * no `default`). Pure; labels are returned as written (a `[[key]]` label is resolved by the caller).
 */
export function evaluateState(definition: StateDefinition | undefined, value: unknown): StateResult | undefined {
  if (!definition || !Array.isArray(definition.rules) || !(STATE_BASE_TYPES as readonly string[]).includes(definition.baseType)) return undefined;
  const x = valueOf(definition, value);
  for (let i = 0; i < definition.rules.length; i++) {
    const rule = definition.rules[i];
    if (!isRecord(rule) || typeof rule.op !== 'string') continue;
    if (matches(definition, rule, x)) return resultOf(rule, i);
  }
  return undefined;
}

/** The usable definitions of a server answer (`{items: [...]}` or an array); malformed entries are dropped. */
export function normalizeStateDefinitions(raw: unknown): StateDefinition[] {
  const list = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw['items']) ? raw['items'] : [];
  const out: StateDefinition[] = [];
  for (const d of list) {
    if (!isRecord(d) || typeof d['name'] !== 'string' || d['name'] === '') continue;
    if (!(STATE_BASE_TYPES as readonly unknown[]).includes(d['baseType']) || !Array.isArray(d['rules'])) continue;
    out.push(d as unknown as StateDefinition);
  }
  return out;
}
