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
 * Loop guards for widget code in the preview frame (defence in depth next to the watchdog).
 *
 * Whether a busy sandboxed frame can freeze the surrounding page depends on the browser's process model: an
 * opaque origin frame may share the page's main thread. The watchdog of `PreviewController` cannot run while that
 * thread is blocked, so the frame also instruments the loop headers of widget code: `while (c)` becomes
 * `while (__msLoopGuard() && (c))` and `for (a; c; b)` becomes `for (a; __msLoopGuard() && (c); b)`, which covers
 * `do ... while` too. The guard throws when the frame's event loop has not turned for a while (see frame.ts).
 *
 * Only text inside the loop parentheses is added; line numbers stay the same. `for ... in` / `for ... of` loops
 * end by themselves and are not changed. Limits (lexical, no parser): a method named `for` or `while` would be
 * mistaken for a loop, and loops in library code are not guarded.
 */
import { isMemberAccess, isPunct, isWord, matchingParen, tokenize, type Token } from '../core/js-lexer.js';

export const LOOP_GUARD = '__msLoopGuard';

interface Insertion { at: number; text: string }

export function instrumentLoops(code: string, guard = LOOP_GUARD): string {
  const t = tokenize(code);
  const inserts: Insertion[] = [];
  for (let i = 0; i < t.length; i++) {
    const isWhile = isWord(t, i, 'while');
    const isFor = isWord(t, i, 'for');
    if ((!isWhile && !isFor) || isMemberAccess(t, i)) continue;
    let open = i + 1;
    if (isFor && isWord(t, open, 'await')) open++;
    if (!isPunct(t, open, '(')) continue;
    const close = matchingParen(t, open);
    if (close < 0) continue;
    const openTok = t[open] as Token;
    const closeTok = t[close] as Token;
    if (isWhile) {
      inserts.push({ at: openTok.end, text: `${guard}() && (` }, { at: closeTok.start, text: ')' });
      continue;
    }
    // for: find the two top level semicolons of a classic for header.
    const semis: number[] = [];
    let depth = 0;
    for (let j = open + 1; j < close; j++) {
      const k = t[j] as Token;
      if (k.type !== 'punct') continue;
      if (k.text === '(' || k.text === '[' || k.text === '{') depth++;
      else if (k.text === ')' || k.text === ']' || k.text === '}') depth--;
      else if (k.text === ';' && depth === 0) semis.push(j);
    }
    if (semis.length !== 2) continue;
    const first = t[semis[0] as number] as Token;
    const second = t[semis[1] as number] as Token;
    const empty = (semis[1] as number) === (semis[0] as number) + 1;
    if (empty) {
      inserts.push({ at: first.end, text: ` ${guard}()` });
    } else {
      inserts.push({ at: first.end, text: ` ${guard}() && (` }, { at: second.start, text: ')' });
    }
  }
  if (inserts.length === 0) return code;
  inserts.sort((a, b) => a.at - b.at);
  const parts: string[] = [];
  let last = 0;
  for (const ins of inserts) {
    parts.push(code.substring(last, ins.at), ins.text);
    last = ins.at;
  }
  parts.push(code.substring(last));
  return parts.join('');
}

/**
 * Creates the guard function. It throws when `now() - lastTick()` exceeds `limitMs`, where `lastTick` is updated
 * by a timer of the frame: if the timer cannot run, a loop has been busy for that long. The clock is read on every
 * 256th call only.
 */
export function createLoopGuard(now: () => number, lastTick: () => number, limitMs: number): () => true {
  let calls = 0;
  return () => {
    if ((++calls & 0xff) === 0 && now() - lastTick() > limitMs) {
      throw new Error(`Possible endless loop: a loop in widget.js kept the preview busy for more than ${limitMs / 1000} s and was stopped`);
    }
    return true;
  };
}
