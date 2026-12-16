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
 * A small JavaScript lexer: enough to find module specifiers, exports and loop headers without a parser.
 *
 * It is a port of the server's `ImportScanner` lexer (view-studio/backend, validation/ImportScanner.java) with
 * source offsets added, so that the IDE and the server agree on what counts as an import. Comments are skipped;
 * string, template and regular expression literals are single tokens, so words inside them are never keywords.
 *
 * Known limits (the same as on the server): whether `/` starts a regular expression is decided from the previous
 * token, so a regex after `)` or `}` (for example `if (x) /re/.test(s)`) is read as division. String and regex
 * tokens end at the end of a line, so such a mistake affects at most the rest of that line.
 */

export type TokenType = 'word' | 'string' | 'template' | 'number' | 'regex' | 'punct';

export interface Token {
  type: TokenType;
  /** Source text of words, numbers, regexes and punctuators; '`' or '${' for template pieces; '' for strings. */
  text: string;
  /** Decoded value of a string literal, or of a complete template literal without substitutions. */
  value?: string;
  /** Offset of the first character (for strings and templates: the opening quote or backtick). */
  start: number;
  /** Offset after the last character. */
  end: number;
  /** 1-based line of the first character. */
  line: number;
}

/** Words after which a `/` starts a regular expression. */
const REGEX_AFTER_WORD = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else',
  'yield', 'await', 'default', 'extends',
]);

const ID_START = /[\p{ID_Start}$_]/u;
const ID_PART = /[\p{ID_Continue}$‌‍]/u;
const WHITESPACE = /\s/u;

export function tokenize(source: string): Token[] {
  const s = source;
  const n = s.length;
  const out: Token[] = [];
  /** One entry per open `${`: the number of unclosed '{' inside that substitution. */
  const templateDepth: number[] = [];
  let pos = 0;
  let line = 1;

  const peek = (ahead: number): string => (pos + ahead < n ? s.charAt(pos + ahead) : '');
  const punct = (p: string): void => {
    out.push({ type: 'punct', text: p, start: pos, end: pos + p.length, line });
    pos += p.length;
  };
  const skipLine = (): void => {
    while (pos < n && s.charAt(pos) !== '\n') pos++;
  };
  const skipBlockComment = (): void => {
    pos += 2;
    while (pos < n && !(s.charAt(pos) === '*' && peek(1) === '/')) {
      if (s.charAt(pos) === '\n') line++;
      pos++;
    }
    pos = Math.min(n, pos + 2);
  };
  const hex = (digits: number): number => {
    if (pos + digits > n) return -1;
    const part = s.substring(pos, pos + digits);
    if (!/^[0-9a-fA-F]+$/.test(part)) return -1;
    pos += digits;
    return parseInt(part, 16);
  };
  /** Decodes one escape sequence; `pos` is just after the backslash. */
  const escape = (v: string[]): void => {
    if (pos >= n) return;
    const e = s.charAt(pos++);
    switch (e) {
      case 'n': v.push('\n'); break;
      case 't': v.push('\t'); break;
      case 'r': v.push('\r'); break;
      case 'b': v.push('\b'); break;
      case 'f': v.push('\f'); break;
      case 'v': v.push('\v'); break;
      case '0': v.push('\0'); break;
      case '\r':
        if (pos < n && s.charAt(pos) === '\n') pos++;
        line++;
        break;
      case '\n': line++; break;
      case 'x': {
        const cp = hex(2);
        v.push(cp >= 0 ? String.fromCharCode(cp) : 'x');
        break;
      }
      case 'u': {
        if (pos < n && s.charAt(pos) === '{') {
          const end = s.indexOf('}', pos);
          let cp = -1;
          if (end > pos + 1 && end - pos <= 7) {
            const digits = s.substring(pos + 1, end);
            cp = /^[0-9a-fA-F]+$/.test(digits) ? parseInt(digits, 16) : -1;
          }
          if (cp >= 0 && cp <= 0x10ffff) {
            v.push(String.fromCodePoint(cp));
            pos = end + 1;
          }
        } else {
          const cp = hex(4);
          v.push(cp >= 0 ? String.fromCharCode(cp) : 'u');
        }
        break;
      }
      default: v.push(e);
    }
  };
  const readString = (quote: string): void => {
    const start = pos;
    const startLine = line;
    pos++;
    const v: string[] = [];
    while (pos < n) {
      const c = s.charAt(pos);
      if (c === quote) { pos++; break; }
      if (c === '\n') break;
      if (c === '\\') { pos++; escape(v); } else { v.push(c); pos++; }
    }
    out.push({ type: 'string', text: '', value: v.join(''), start, end: pos, line: startLine });
  };
  /** Reads template characters after a backtick or after the `}` that closes a substitution. */
  const readTemplate = (start: number, startLine: number, continuation: boolean): void => {
    const v: string[] = [];
    while (pos < n) {
      const c = s.charAt(pos);
      if (c === '`') {
        pos++;
        const token: Token = { type: 'template', text: '`', start, end: pos, line: startLine };
        if (!continuation) token.value = v.join('');
        out.push(token);
        return;
      }
      if (c === '$' && peek(1) === '{') {
        pos += 2;
        templateDepth.push(0);
        out.push({ type: 'template', text: '${', start, end: pos, line: startLine });
        return;
      }
      if (c === '\n') line++;
      if (c === '\\') { pos++; escape(v); } else { v.push(c); pos++; }
    }
    out.push({ type: 'template', text: '`', start, end: pos, line: startLine });
  };
  const regexAllowed = (): boolean => {
    const prev = out[out.length - 1];
    if (!prev) return true;
    switch (prev.type) {
      case 'word': return REGEX_AFTER_WORD.has(prev.text);
      case 'punct': return !(prev.text === ')' || prev.text === ']' || prev.text === '}');
      case 'template': return prev.text === '${';
      default: return false;
    }
  };
  const readRegex = (): void => {
    const start = pos;
    const startLine = line;
    pos++;
    let inClass = false;
    while (pos < n) {
      const c = s.charAt(pos);
      if (c === '\n') break;
      if (c === '\\') { pos += 2; continue; }
      pos++;
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) {
        while (pos < n && ID_PART.test(s.charAt(pos))) pos++;
        break;
      }
    }
    pos = Math.min(pos, n);
    out.push({ type: 'regex', text: s.substring(start, pos), start, end: pos, line: startLine });
  };

  if (s.startsWith('#!')) skipLine();
  while (pos < n) {
    const c = s.charAt(pos);
    if (c === '\n') {
      line++;
      pos++;
    } else if (WHITESPACE.test(c)) {
      pos++;
    } else if (c === '/' && peek(1) === '/') {
      skipLine();
    } else if (c === '/' && peek(1) === '*') {
      skipBlockComment();
    } else if (c === '\'' || c === '"') {
      readString(c);
    } else if (c === '`') {
      const start = pos;
      pos++;
      readTemplate(start, line, false);
    } else if (c === '/') {
      if (regexAllowed()) readRegex();
      else punct('/');
    } else if (c === '{') {
      const last = templateDepth.length - 1;
      if (last >= 0) templateDepth[last] = (templateDepth[last] ?? 0) + 1;
      punct('{');
    } else if (c === '}') {
      const last = templateDepth.length - 1;
      if (last >= 0 && templateDepth[last] === 0) {
        templateDepth.pop();
        const start = pos;
        pos++;
        readTemplate(start, line, true);
      } else {
        if (last >= 0) templateDepth[last] = (templateDepth[last] ?? 0) - 1;
        punct('}');
      }
    } else if (ID_START.test(c)) {
      const start = pos;
      while (pos < n && ID_PART.test(s.charAt(pos))) pos++;
      out.push({ type: 'word', text: s.substring(start, pos), start, end: pos, line });
    } else if (c >= '0' && c <= '9') {
      const start = pos;
      while (pos < n && /[\p{L}\p{N}._]/u.test(s.charAt(pos))) pos++;
      out.push({ type: 'number', text: s.substring(start, pos), start, end: pos, line });
    } else {
      // Surrogate pairs and other characters become single punctuators; that is enough for our purposes.
      punct(c);
    }
  }
  return out;
}

export function isWord(t: readonly Token[], i: number, word: string): boolean {
  const k = t[i];
  return k !== undefined && k.type === 'word' && k.text === word;
}

export function isPunct(t: readonly Token[], i: number, p: string): boolean {
  const k = t[i];
  return k !== undefined && k.type === 'punct' && k.text === p;
}

/** True if the token at `i` follows a `.` (a member access such as `obj.import` or `import.meta`'s `meta`). */
export function isMemberAccess(t: readonly Token[], i: number): boolean {
  return i > 0 && isPunct(t, i - 1, '.');
}

/** Index of the `)` that closes the `(` at index `open`, or -1. */
export function matchingParen(t: readonly Token[], open: number): number {
  let depth = 0;
  for (let j = open; j < t.length; j++) {
    if (isPunct(t, j, '(')) depth++;
    else if (isPunct(t, j, ')')) {
      depth--;
      if (depth === 0) return j;
    }
  }
  return -1;
}
