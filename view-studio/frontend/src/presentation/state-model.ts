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
 * The state editor's model (docs/presentation.md, "State definitions" and "The state editor"): the edited definition as typed (rule drafts with text fields),
 * commands for the undo history, the server's validator mirrored in the client (the same paths, so that a refusal of
 * the server lands beside the same field), the wire form of a save and the test evaluation. Pure, no DOM.
 */
import {
  STATE_BASE_TYPES, STATE_OPS, STATE_TONES, evaluateState, isStateColor, isStateIcon, type StateBaseType, type StateDefinition,
  type StateOp, type StateResult, type StateRule, type StateStyle, type StateTone,
} from '../core/states.js';
import type { StateChange, StateDetail } from '../core/types.js';
import { DESCRIPTION_MAX, descriptionProblem, displayNameProblem } from './theme-model.js';

export const RULES_MAX = 50;
export const IN_VALUES_MAX = 50;
export const STRING_VALUE_MAX = 500;
export const LABEL_MAX = 120;
export const COLOR_MAX = 100;

export type StyleMode = 'none' | 'tone' | 'custom';

export interface RuleDraft {
  /** A client id (keys the list for focus and drag); never sent. */
  key: string;
  op: StateOp;
  /** NUMBER and STRING: as typed; BOOLEAN: `true` / `false`; `in`: one value per line. */
  value: string;
  /** `between`: the upper bound as typed. */
  value2: string;
  ignoreCase: boolean;
  label: string;
  tone: StateTone | '';
  color: string;
  background: string;
  icon: string;
  badge: boolean;
  bold: boolean;
}

export interface StateDoc {
  displayName: string;
  description: string;
  baseType: StateBaseType;
  rules: readonly RuleDraft[];
}

export interface StateCommandResult {
  document: StateDoc;
  changed: boolean;
  label: string;
  mergeKey?: string;
  error?: string;
  /** The rule to select / focus after the command. */
  select?: number;
}

export interface StateProblem {
  /** The server's path: `displayName`, `rules`, `rules[2].value`, `rules[0].style.color`. */
  path: string;
  message: string;
}

/** Operator texts for the select. */
export const OP_LABELS: Readonly<Record<StateOp, string>> = {
  lt: 'less than', lte: 'at most', gt: 'greater than', gte: 'at least', eq: 'equals', ne: 'does not equal',
  between: 'between (from, below)', contains: 'contains', startsWith: 'starts with', in: 'is one of', default: 'otherwise (default)',
};

let seq = 0;
/** A fresh client key for a rule. */
export function ruleKey(): string {
  seq += 1;
  return `r${seq}`;
}

export function emptyRule(op: StateOp, baseType: StateBaseType): RuleDraft {
  return { key: ruleKey(), op, value: baseType === 'BOOLEAN' && op !== 'default' ? 'true' : '', value2: '', ignoreCase: false, label: '',
    tone: '', color: '', background: '', icon: '', badge: false, bold: false };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function textOf(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

/** A stored rule as a draft (defensive: unknown shapes become empty fields). */
export function draftOf(raw: unknown, baseType: StateBaseType): RuleDraft {
  const r = isRecord(raw) ? raw : {};
  const op = typeof r['op'] === 'string' && (Object.keys(OP_LABELS) as string[]).includes(r['op']) ? r['op'] as StateOp : 'default';
  const style = isRecord(r['style']) ? r['style'] : {};
  const tone = typeof style['tone'] === 'string' && (STATE_TONES as readonly string[]).includes(style['tone']) ? style['tone'] as StateTone : '';
  return {
    key: ruleKey(),
    op,
    value: op === 'in' && Array.isArray(r['value']) ? r['value'].map(textOf).join('\n') : textOf(r['value']) || (baseType === 'BOOLEAN' && op === 'eq' ? 'true' : ''),
    value2: textOf(r['value2']),
    ignoreCase: r['ignoreCase'] === true,
    label: textOf(r['label']),
    tone,
    color: textOf(style['color']),
    background: textOf(style['background']),
    icon: textOf(style['icon']),
    badge: style['badge'] === true,
    bold: style['bold'] === true,
  };
}

export function fromStored(detail: Pick<StateDetail, 'displayName' | 'description' | 'baseType' | 'rules'>): StateDoc {
  const baseType = (STATE_BASE_TYPES as readonly string[]).includes(detail.baseType) ? detail.baseType : 'NUMBER';
  return {
    displayName: detail.displayName ?? '',
    description: detail.description ?? '',
    baseType,
    rules: Array.isArray(detail.rules) ? detail.rules.map((r) => draftOf(r, baseType)) : [],
  };
}

/** The rules of a new definition: one example rule and a default. */
export function starterRules(baseType: StateBaseType): RuleDraft[] {
  const first = emptyRule(baseType === 'NUMBER' ? 'lt' : 'eq', baseType);
  if (baseType === 'NUMBER') first.value = '0';
  first.tone = 'critical';
  first.label = 'Low';
  if (baseType === 'STRING') { first.value = 'error'; first.label = 'Error'; }
  if (baseType === 'BOOLEAN') { first.value = 'true'; first.label = 'On'; first.tone = 'good'; }
  const last = emptyRule('default', baseType);
  last.tone = 'neutral';
  return [first, last];
}

export function styleMode(r: RuleDraft): StyleMode {
  if (r.color !== '' || r.background !== '') return 'custom';
  return r.tone ? 'tone' : 'none';
}

/** The numbers of the server's number rule: a finite JSON number. */
function numberOf(text: string): number | undefined {
  const s = text.trim();
  if (s === '' || !/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(s)) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

function inValues(text: string): string[] {
  return text.split(/\r\n|\n|\r/).filter((l) => l !== '');
}

/** The wire form of a rule (what the server stores). */
export function ruleToWire(r: RuleDraft, baseType: StateBaseType): StateRule {
  const out: StateRule = { op: r.op };
  if (r.op !== 'default') {
    if (baseType === 'NUMBER') out.value = numberOf(r.value) ?? r.value;
    else if (baseType === 'BOOLEAN') out.value = r.value === 'true';
    else if (r.op === 'in') out.value = inValues(r.value);
    else out.value = r.value;
    if (r.op === 'between') out.value2 = numberOf(r.value2) ?? r.value2;
    if (baseType === 'STRING' && r.ignoreCase) out.ignoreCase = true;
  }
  if (r.label !== '') out.label = r.label;
  const style: StateStyle = {};
  if (r.tone) style.tone = r.tone;
  if (r.color.trim() !== '') style.color = r.color.trim();
  if (r.background.trim() !== '') style.background = r.background.trim();
  if (r.icon.trim() !== '') style.icon = r.icon.trim();
  if (r.badge) style.badge = true;
  if (r.bold) style.bold = true;
  if (Object.keys(style).length) out.style = style;
  return out;
}

export function rulesToWire(doc: StateDoc): StateRule[] {
  return doc.rules.map((r) => ruleToWire(r, doc.baseType));
}

/** The definition for `evaluateState` (the test field and the live sample). */
export function toDefinition(doc: StateDoc, name = 'test'): StateDefinition {
  return { name, baseType: doc.baseType, rules: rulesToWire(doc) };
}

/** The `PUT` body: only members that differ from what was read. */
export function changeFor(base: StateDoc, doc: StateDoc, revision: number): StateChange {
  const out: StateChange = { revision };
  if (doc.displayName !== base.displayName) out.displayName = doc.displayName.trim();
  if (doc.description !== base.description) out.description = doc.description;
  if (doc.baseType !== base.baseType) out.baseType = doc.baseType;
  const a = JSON.stringify(rulesToWire(base));
  const b = JSON.stringify(rulesToWire(doc));
  if (a !== b || out.baseType) out.rules = rulesToWire(doc);
  return out;
}

const len = (s: string): number => [...s].length;

/** The validator of docs/presentation.md, "State definitions" (with the server's additions), on the drafts. */
export function stateProblems(doc: StateDoc): StateProblem[] {
  const out: StateProblem[] = [];
  const add = (path: string, message: string): void => { out.push({ path, message }); };
  const dn = displayNameProblem(doc.displayName);
  if (dn) add('displayName', dn);
  const ds = descriptionProblem(doc.description);
  if (ds) add('description', ds);
  if (doc.rules.length === 0) add('rules', 'Add at least one rule.');
  if (doc.rules.length > RULES_MAX) add('rules', `At most ${RULES_MAX} rules.`);
  const ops = STATE_OPS[doc.baseType];
  doc.rules.forEach((r, i) => {
    const p = `rules[${i}]`;
    if (!ops.includes(r.op)) add(`${p}.op`, `Not an operator for ${doc.baseType.toLowerCase()} values.`);
    if (r.op === 'default') {
      if (i !== doc.rules.length - 1) add(`${p}.op`, '"Otherwise" must be the last rule.');
      if (doc.rules.findIndex((x) => x.op === 'default') !== i) add(`${p}.op`, 'Only one "otherwise" rule.');
    } else if (doc.baseType === 'NUMBER') {
      const a = numberOf(r.value);
      if (a === undefined) add(`${p}.value`, r.value.trim() === '' ? 'Enter a number.' : 'Not a number.');
      if (r.op === 'between') {
        const b = numberOf(r.value2);
        if (b === undefined) add(`${p}.value2`, r.value2.trim() === '' ? 'Enter the upper bound.' : 'Not a number.');
        else if (a !== undefined && !(b > a)) add(`${p}.value2`, 'Must be greater than the lower bound.');
      }
    } else if (doc.baseType === 'STRING') {
      if (r.op === 'in') {
        const list = inValues(r.value);
        if (list.length === 0) add(`${p}.value`, 'Enter at least one value (one per line).');
        if (list.length > IN_VALUES_MAX) add(`${p}.value`, `At most ${IN_VALUES_MAX} values.`);
        const long = list.findIndex((v) => len(v) > STRING_VALUE_MAX);
        if (long >= 0) add(`${p}.value`, `Value ${long + 1} has more than ${STRING_VALUE_MAX} characters.`);
      } else if (len(r.value) > STRING_VALUE_MAX) {
        add(`${p}.value`, `At most ${STRING_VALUE_MAX} characters.`);
      }
    } else if (r.value !== 'true' && r.value !== 'false') {
      add(`${p}.value`, 'Choose true or false.');
    }
    if (len(r.label) > LABEL_MAX) add(`${p}.label`, `At most ${LABEL_MAX} characters.`);
    if (r.color.trim() !== '' && !isStateColor(r.color.trim())) add(`${p}.style.color`, colorHint(r.color));
    if (r.background.trim() !== '' && !isStateColor(r.background.trim())) add(`${p}.style.background`, colorHint(r.background));
    if (r.icon.trim() !== '' && !isStateIcon(r.icon.trim())) add(`${p}.style.icon`, 'Lower case letters, digits and "-", at most 40 characters.');
  });
  return out;
}

function colorHint(v: string): string {
  if (v.length > COLOR_MAX) return `At most ${COLOR_MAX} characters.`;
  return 'Use #rgb, #rrggbb, #rrggbbaa, rgb(), hsl() with numbers, or var(--vs-...).';
}

// ---- Commands ----

const same = (doc: StateDoc, label: string, error?: string): StateCommandResult => ({ document: doc, changed: false, label, ...(error ? { error } : {}) });

function withRules(doc: StateDoc, rules: RuleDraft[], label: string, select?: number, mergeKey?: string): StateCommandResult {
  return { document: { ...doc, rules }, changed: true, label, ...(select !== undefined ? { select } : {}), ...(mergeKey ? { mergeKey } : {}) };
}

/** Adds a rule after `after` (default: before a trailing "otherwise", else at the end). */
export function addRule(doc: StateDoc, after?: number): StateCommandResult {
  if (doc.rules.length >= RULES_MAX) return same(doc, 'Add rule', `A definition holds at most ${RULES_MAX} rules.`);
  const ops = STATE_OPS[doc.baseType];
  const rule = emptyRule(ops[0] as StateOp, doc.baseType);
  const lastDefault = doc.rules.length > 0 && doc.rules[doc.rules.length - 1]?.op === 'default';
  let at = after !== undefined ? after + 1 : lastDefault ? doc.rules.length - 1 : doc.rules.length;
  if (lastDefault && at > doc.rules.length - 1) at = doc.rules.length - 1;
  const rules = [...doc.rules];
  rules.splice(at, 0, rule);
  return withRules(doc, rules, 'Add rule', at);
}

/** Adds an "otherwise" rule at the end (refused when there is one). */
export function addDefaultRule(doc: StateDoc): StateCommandResult {
  if (doc.rules.some((r) => r.op === 'default')) return same(doc, 'Add "otherwise"', 'There is an "otherwise" rule already.');
  if (doc.rules.length >= RULES_MAX) return same(doc, 'Add "otherwise"', `A definition holds at most ${RULES_MAX} rules.`);
  return withRules(doc, [...doc.rules, emptyRule('default', doc.baseType)], 'Add "otherwise"', doc.rules.length);
}

export function removeRule(doc: StateDoc, index: number): StateCommandResult {
  if (index < 0 || index >= doc.rules.length) return same(doc, 'Remove rule');
  const rules = doc.rules.filter((_, i) => i !== index);
  return withRules(doc, rules, 'Remove rule', Math.min(index, rules.length - 1));
}

export function duplicateRule(doc: StateDoc, index: number): StateCommandResult {
  const r = doc.rules[index];
  if (!r) return same(doc, 'Duplicate rule');
  if (r.op === 'default') return same(doc, 'Duplicate rule', 'There can be only one "otherwise" rule.');
  if (doc.rules.length >= RULES_MAX) return same(doc, 'Duplicate rule', `A definition holds at most ${RULES_MAX} rules.`);
  const rules = [...doc.rules];
  rules.splice(index + 1, 0, { ...r, key: ruleKey() });
  return withRules(doc, rules, 'Duplicate rule', index + 1);
}

/** Moves a rule to `to` (drag and drop, Alt+arrows). The order is what decides: the first match wins. */
export function moveRule(doc: StateDoc, from: number, to: number): StateCommandResult {
  const n = doc.rules.length;
  if (from < 0 || from >= n) return same(doc, 'Move rule');
  const target = Math.max(0, Math.min(n - 1, to));
  if (target === from) return same(doc, 'Move rule');
  const rules = [...doc.rules];
  const [r] = rules.splice(from, 1);
  rules.splice(target, 0, r as RuleDraft);
  return withRules(doc, rules, 'Move rule', target);
}

export type RulePatch = Partial<Omit<RuleDraft, 'key'>>;

/** Changes fields of a rule (typing in one field merges into one undo step). */
export function updateRule(doc: StateDoc, index: number, patch: RulePatch, label = 'Change rule'): StateCommandResult {
  const r = doc.rules[index];
  if (!r) return same(doc, label);
  const next: RuleDraft = { ...r, ...patch };
  if (patch.op !== undefined && patch.op !== r.op) {
    if (patch.op === 'default') { next.value = ''; next.value2 = ''; next.ignoreCase = false; }
    else if (doc.baseType === 'BOOLEAN' && next.value !== 'true' && next.value !== 'false') next.value = 'true';
    if (patch.op !== 'between') next.value2 = '';
    if (r.op === 'in' && patch.op !== 'in') next.value = next.value.split(/\r\n|\n|\r/)[0] ?? '';
  }
  if (JSON.stringify(next) === JSON.stringify(r)) return same(doc, label);
  const rules = [...doc.rules];
  rules[index] = next;
  const field = Object.keys(patch).join(',');
  return withRules(doc, rules, label, index, `rule:${r.key}:${field}`);
}

/** The style mode of a rule: none, a tone, or custom colours. */
export function setStyleMode(doc: StateDoc, index: number, mode: StyleMode): StateCommandResult {
  const r = doc.rules[index];
  if (!r || styleMode(r) === mode) return same(doc, 'Change colours');
  const patch: RulePatch = mode === 'none' ? { tone: '', color: '', background: '' }
    : mode === 'tone' ? { tone: r.tone || 'neutral', color: '', background: '' }
      : { tone: '', color: r.color || '#1b5e20', background: r.background || '#e8f5e9' };
  return updateRule(doc, index, patch, 'Change colours');
}

/**
 * Changes the base type. Rules whose operator the new type does not have get its first operator; BOOLEAN values
 * become `true`; the note says how many rules were changed.
 */
export function setBaseType(doc: StateDoc, baseType: StateBaseType): StateCommandResult & { note?: string } {
  if (doc.baseType === baseType) return same(doc, 'Change base type');
  const ops = STATE_OPS[baseType];
  let touched = 0;
  const rules = doc.rules.map((r) => {
    if (r.op === 'default') return r;
    let next = r;
    let changed = false;
    if (!ops.includes(r.op)) { next = { ...next, op: ops[0] as StateOp, value2: '' }; changed = true; }
    if (baseType === 'BOOLEAN' && next.value !== 'true' && next.value !== 'false') { next = { ...next, value: 'true' }; changed = true; }
    if (baseType !== 'STRING' && next.ignoreCase) next = { ...next, ignoreCase: false };
    if (next.op !== 'in' && r.op === 'in') next = { ...next, value: next.value.split(/\r\n|\n|\r/)[0] ?? '' };
    if (changed) touched++;
    return next;
  });
  return { document: { ...doc, baseType, rules }, changed: true, label: 'Change base type',
    ...(touched ? { note: `${touched} rule${touched === 1 ? '' : 's'} got a new operator or value.` } : {}) };
}

export function setStateMeta(doc: StateDoc, patch: Partial<Pick<StateDoc, 'displayName' | 'description'>>): StateCommandResult {
  const key = Object.keys(patch)[0] ?? 'meta';
  const next = { ...doc, ...patch };
  if (next.displayName === doc.displayName && next.description === doc.description) return same(doc, 'Change');
  return { document: next, changed: true, label: key === 'displayName' ? 'Change display name' : 'Change description', mergeKey: `meta:${key}` };
}

// ---- Test ----

export interface TestOutcome {
  /** The index of the rule that matches, or -1. */
  rule: number;
  result?: StateResult;
  /** The value as converted for the base type, or a note when it does not convert. */
  note?: string;
}

/** Which rule a typed test value hits (the rules as they would be stored; invalid rules do not match). */
export function testValue(doc: StateDoc, text: string): TestOutcome {
  let value: unknown = text;
  let note: string | undefined;
  if (text === '') {
    value = null;
    note = 'No value: only "otherwise" matches.';
  } else if (doc.baseType === 'NUMBER' && numberOf(text) === undefined) {
    note = 'Not a number: only "otherwise" matches.';
  } else if (doc.baseType === 'BOOLEAN' && !['true', 'false'].includes(text.trim().toLowerCase())) {
    note = 'Not true or false: only "otherwise" matches.';
  }
  if (doc.baseType === 'NUMBER' && numberOf(text) !== undefined) value = numberOf(text);
  if (doc.baseType === 'BOOLEAN' && ['true', 'false'].includes(text.trim().toLowerCase())) value = text.trim().toLowerCase() === 'true';
  const result = evaluateState(toDefinition(doc), value);
  return { rule: result ? result.rule : -1, ...(result ? { result } : {}), ...(note ? { note } : {}) };
}

export { DESCRIPTION_MAX };
