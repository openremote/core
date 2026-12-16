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
 * CSV reading and writing for the localization editor's import and export (docs/presentation.md, "The localization editor"), RFC 4180 style:
 * fields separated by a comma (or a semicolon, as spreadsheet programs write it in some regions), records by CRLF,
 * LF or CR; a field in double quotes may hold the separator, quotes (written twice) and line breaks. A byte order mark
 * at the start is ignored on reading and written by default (so that spreadsheet programs read the file as UTF-8).
 * Pure functions, no DOM.
 */

export type CsvDelimiter = ',' | ';';

export interface CsvParseResult {
  rows: string[][];
  /** A problem that stopped the reading (an unterminated quoted field), with its line number (1-based). */
  error?: { line: number; message: string };
}

const BOM = '﻿';

/** The separator of a CSV text: a semicolon when the first record has semicolons and no comma outside quotes. */
export function detectDelimiter(text: string): CsvDelimiter {
  let quoted = false;
  let commas = 0;
  let semicolons = 0;
  for (let i = text.startsWith(BOM) ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === '\n' || c === '\r')) break;
    else if (!quoted && c === ',') commas++;
    else if (!quoted && c === ';') semicolons++;
  }
  return semicolons > 0 && commas === 0 ? ';' : ',';
}

/**
 * Reads CSV text into records of fields. An empty last line (a trailing line break) is not a record; a line that is
 * empty in the middle is a record with one empty field. Text after a closing quote up to the next separator is kept
 * as written (lenient, as spreadsheet programs read it).
 */
export function parseCsv(text: string, delimiter: CsvDelimiter = detectDelimiter(text)): CsvParseResult {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let quoteLine = 0;
  let line = 1;
  let i = text.startsWith(BOM) ? 1 : 0;
  // Whether the current record has any content (so that a trailing line break does not add an empty record).
  let started = false;
  const n = text.length;
  while (i < n) {
    const c = text[i] as string;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      if (c === '\n' || (c === '\r' && text[i + 1] !== '\n')) line++;
      field += c;
      i++;
      continue;
    }
    if (c === '"' && field === '') {
      quoted = true;
      quoteLine = line;
      started = true;
      i++;
      continue;
    }
    if (c === delimiter) {
      row.push(field);
      field = '';
      started = true;
      i++;
      continue;
    }
    if (c === '\r' || c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      started = false;
      i += c === '\r' && text[i + 1] === '\n' ? 2 : 1;
      line++;
      continue;
    }
    field += c;
    started = true;
    i++;
  }
  if (quoted) return { rows, error: { line: quoteLine, message: `a quoted field that starts on line ${quoteLine} is not closed` } };
  if (started || field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return { rows };
}

/** One field as CSV: quoted when it holds the separator, a quote, a line break, or white space at either end. */
export function csvField(value: string, delimiter: CsvDelimiter = ','): string {
  const needs = value.includes(delimiter) || value.includes('"') || value.includes('\n') || value.includes('\r')
    || (value !== '' && value.trim() !== value);
  return needs ? `"${value.replace(/"/g, '""')}"` : value;
}

export interface CsvWriteOptions {
  delimiter?: CsvDelimiter;
  /** Line break between records (default CRLF, RFC 4180). */
  eol?: '\r\n' | '\n';
  /** Start with a byte order mark (default true). */
  bom?: boolean;
}

/** Records as CSV text; every record ends with the line break. */
export function writeCsv(rows: readonly (readonly string[])[], options: CsvWriteOptions = {}): string {
  const d = options.delimiter ?? ',';
  const eol = options.eol ?? '\r\n';
  const body = rows.map((r) => r.map((f) => csvField(f, d)).join(d)).join(eol);
  return `${options.bom === false ? '' : BOM}${body}${rows.length ? eol : ''}`;
}
