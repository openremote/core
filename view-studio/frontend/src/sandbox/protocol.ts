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
 * Message protocol between the Widget Studio and the preview frame (docs/architecture.md, "Widget sandbox"). Every message is
 * `{vs: 1, type, ...}`. Both sides validate every message with the functions below and drop anything malformed;
 * the source check (`event.source`) is done by the listeners.
 *
 * Additions to the contract, all optional: `load.realm` (for `ctx.realm` in the preview), `console.origin`
 * (`'extension'` for output of a browser extension's script). `resize` uses 0 for "fill the frame".
 *
 * Presentation (docs/presentation.md): `load` may carry `resolved`, `locales`, `themes`, `themeName` and `states`
 * (state definitions); `locale` (`locale`, `tokens`) and `theme` (`theme`, `name`) apply a change without a reload
 * and call the widget's lifecycle methods; `states` replaces the definitions. The frame asks for a switch with
 * `request` (`method` `setLocale` or `setTheme`, `args` the locale or the theme name or null); the parent answers
 * with `locale` or `theme` carrying the request's `id` (also when nothing changed). No token ever crosses: the
 * parent reads the server.
 */
import type { WidgetPhase } from '../core/widget-host.js';

export const VS = 1;

export interface LibrarySources {
  imports: Record<string, string>;
  styles: Record<string, string>;
  scripts: Record<string, string>;
}

export interface LoadPayload {
  code: string;
  css: string;
  manifest: unknown;
  props: Record<string, unknown>;
  libraries: LibrarySources;
  theme: Record<string, string>;
  locale: string;
  tokens: Record<string, string>;
  realm?: string;
  /** The language row the texts come from (`ctx.i18n.resolved`). */
  resolved?: string;
  /** The realm's locales (`ctx.i18n.locales()`). */
  locales?: string[];
  /** The realm's themes (`ctx.theming.themes()`). */
  themes?: ThemeEntry[];
  /** The theme of `theme` (`ctx.theming.name`); absent or empty: none. */
  themeName?: string;
  /** State definitions (`ctx.states`). */
  states?: unknown[];
}

export interface ThemeEntry { name: string; displayName: string }

export type RequestMethod = 'setLocale' | 'setTheme';

export type ParentMessage =
  | ({ vs: 1; type: 'load'; seq: number } & LoadPayload)
  | { vs: 1; type: 'props'; seq: number; changed: Record<string, unknown> }
  | { vs: 1; type: 'invoke'; seq: number; service: string; args: unknown }
  | { vs: 1; type: 'resize'; width: number; height: number }
  | { vs: 1; type: 'ping'; n: number }
  | { vs: 1; type: 'locale'; locale: string; tokens: Record<string, string>; resolved?: string; request?: number }
  | { vs: 1; type: 'theme'; theme: Record<string, string>; name?: string; request?: number }
  | { vs: 1; type: 'states'; states: unknown[] };

export type ConsoleLevel = 'log' | 'info' | 'warn' | 'error';
/**
 * `extension`: console output, error or unhandled rejection of a browser extension's script injected into the frame
 * (see extension-origin.ts); not the widget's. Absent: the widget's (or the frame runtime's) own output.
 */
export type ConsoleOrigin = 'extension';
export const CONSOLE_LEVELS: readonly ConsoleLevel[] = ['log', 'info', 'warn', 'error'];
export const PHASES: readonly WidgetPhase[] = ['import', 'mount', 'update', 'invoke', 'destroy', 'runtime'];

export type FrameMessage =
  | { vs: 1; type: 'ready' }
  | { vs: 1; type: 'mounted'; seq: number; duration: number }
  | { vs: 1; type: 'event'; name: string; payload: unknown }
  | { vs: 1; type: 'prop'; name: string; value: unknown }
  | { vs: 1; type: 'console'; level: ConsoleLevel; args: string[]; origin?: ConsoleOrigin }
  | { vs: 1; type: 'error'; seq: number; phase: WidgetPhase; message: string; stack: string }
  | { vs: 1; type: 'pong'; n: number }
  | { vs: 1; type: 'request'; id: number; method: RequestMethod; args: string | null };

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isSeq = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isStr = (v: unknown): v is string => typeof v === 'string';
const isSize = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100000;
const has = (o: Obj, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

function isStringRecord(v: unknown): v is Record<string, string> {
  return isObj(v) && Object.values(v).every(isStr);
}

const isOptStr = (v: unknown): boolean => v === undefined || isStr(v);
const isOptSeq = (v: unknown): boolean => v === undefined || isSeq(v);

function isThemeEntries(v: unknown): v is ThemeEntry[] {
  return Array.isArray(v) && v.every((t) => isObj(t) && isStr(t['name']) && isStr(t['displayName']));
}

function isLibraries(v: unknown): v is LibrarySources {
  return isObj(v) && isStringRecord(v['imports']) && isStringRecord(v['styles']) && isStringRecord(v['scripts']);
}

/** Validates a message received by the frame; null if it is not a well formed parent message. */
export function parseParentMessage(data: unknown): ParentMessage | null {
  if (!isObj(data) || data['vs'] !== VS || !isStr(data['type'])) return null;
  const d = data;
  switch (d['type']) {
    case 'load':
      if (!isSeq(d['seq']) || !isStr(d['code']) || !isStr(d['css']) || !has(d, 'manifest') || !isObj(d['props'])
        || !isLibraries(d['libraries']) || !isStringRecord(d['theme']) || !isStr(d['locale'])
        || !isStringRecord(d['tokens']) || (d['realm'] !== undefined && !isStr(d['realm']))) return null;
      if (!isOptStr(d['resolved']) || !isOptStr(d['themeName'])
        || (d['locales'] !== undefined && !(Array.isArray(d['locales']) && d['locales'].every(isStr)))
        || (d['themes'] !== undefined && !isThemeEntries(d['themes']))
        || (d['states'] !== undefined && !Array.isArray(d['states']))) return null;
      return d as ParentMessage;
    case 'locale':
      return isStr(d['locale']) && isStringRecord(d['tokens']) && isOptStr(d['resolved']) && isOptSeq(d['request'])
        ? d as ParentMessage : null;
    case 'theme':
      return isStringRecord(d['theme']) && isOptStr(d['name']) && isOptSeq(d['request']) ? d as ParentMessage : null;
    case 'states':
      return Array.isArray(d['states']) ? d as ParentMessage : null;
    case 'props':
      return isSeq(d['seq']) && isObj(d['changed']) ? d as ParentMessage : null;
    case 'invoke':
      return isSeq(d['seq']) && isStr(d['service']) && d['service'].length > 0 ? d as ParentMessage : null;
    case 'resize':
      return isSize(d['width']) && isSize(d['height']) ? d as ParentMessage : null;
    case 'ping':
      return isSeq(d['n']) ? d as ParentMessage : null;
    default:
      return null;
  }
}

/**
 * Validates a message received by the parent; null if malformed. `mounted` carries the mount time as `duration`
 * (milliseconds).
 */
export function parseFrameMessage(data: unknown): FrameMessage | null {
  if (!isObj(data) || data['vs'] !== VS || !isStr(data['type'])) return null;
  const d = data;
  switch (d['type']) {
    case 'ready':
      return { vs: 1, type: 'ready' };
    case 'mounted':
      return isSeq(d['seq']) && typeof d['duration'] === 'number' && Number.isFinite(d['duration'])
        ? { vs: 1, type: 'mounted', seq: d['seq'], duration: d['duration'] } : null;
    case 'event':
      return isStr(d['name']) ? { vs: 1, type: 'event', name: d['name'], payload: d['payload'] } : null;
    case 'prop':
      return isStr(d['name']) ? { vs: 1, type: 'prop', name: d['name'], value: d['value'] } : null;
    case 'console': {
      const level = d['level'];
      const args = d['args'];
      const origin = d['origin'];
      if (!isStr(level) || !(CONSOLE_LEVELS as readonly string[]).includes(level) || !Array.isArray(args)
        || !args.every(isStr) || (origin !== undefined && origin !== 'extension')) return null;
      return { vs: 1, type: 'console', level: level as ConsoleLevel, args: args as string[], ...(origin ? { origin } : {}) };
    }
    case 'error': {
      const phase = d['phase'];
      if (!isSeq(d['seq']) || !isStr(phase) || !(PHASES as readonly string[]).includes(phase) || !isStr(d['message'])
        || !(d['stack'] === undefined || isStr(d['stack']))) return null;
      return { vs: 1, type: 'error', seq: d['seq'], phase: phase as WidgetPhase, message: d['message'], stack: d['stack'] ?? '' };
    }
    case 'pong':
      return isSeq(d['n']) ? { vs: 1, type: 'pong', n: d['n'] } : null;
    case 'request': {
      const method = d['method'];
      const args = d['args'];
      if (!isSeq(d['id']) || (method !== 'setLocale' && method !== 'setTheme') || !(args === null || (isStr(args) && args.length <= 200))) return null;
      return { vs: 1, type: 'request', id: d['id'], method, args };
    }
    default:
      return null;
  }
}
