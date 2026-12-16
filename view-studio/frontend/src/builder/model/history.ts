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
 * Undo / redo over immutable document snapshots (documents share structure, so a snapshot is cheap): the builder's
 * `ViewDocument` and the menu editor's `MenuDocument` (`src/menus/model.ts`).
 * At least 50 entries; a new command after an undo drops the redo branch; consecutive results with the same
 * `mergeKey` (`setProperty` on the same node and property) within 500 ms become one entry. Time is injected.
 */
import type { ViewDocument } from './document.js';

/** What a command returns, as far as the history needs it (the builder's `CommandResult` is one). */
export interface Recordable<D> {
  document: D;
  /** False for a refused command and for one that would not change anything; only changed results are recorded. */
  changed: boolean;
  label: string;
  mergeKey?: string | undefined;
  error?: unknown;
}

export interface HistoryOptions {
  /** Entries kept besides the initial one; at least 50 (smaller values are raised to 50). Default 100. */
  limit?: number;
  /** Merge window in milliseconds. Default 500. */
  mergeWindowMs?: number;
  /** Clock in milliseconds. Default `Date.now`. */
  now?: () => number;
  /** Label of the initial entry. */
  initialLabel?: string;
}

export interface HistoryEntryInfo {
  index: number;
  label: string;
  /** The entry the document is at now. */
  current: boolean;
  /** The entry that was saved last. */
  saved: boolean;
  /** Entries after the current one (undone, can be redone). */
  undone: boolean;
}

interface Entry<S, D> {
  label: string;
  document: D;
  /** Builder state to restore with the document (for example the selection); opaque to the history. */
  state: S | undefined;
  mergeKey: string | undefined;
  time: number;
}

export const MIN_HISTORY = 50;

export class History<S = unknown, D = ViewDocument> {
  private entries_: Entry<S, D>[];
  private pointer = 0;
  private saved: D | undefined;
  private readonly limit: number;
  private readonly mergeWindowMs: number;
  private readonly now: () => number;

  constructor(initial: D, options: HistoryOptions = {}, state?: S) {
    this.limit = Math.max(MIN_HISTORY, options.limit ?? 100);
    this.mergeWindowMs = options.mergeWindowMs ?? 500;
    this.now = options.now ?? Date.now;
    this.entries_ = [{ label: options.initialLabel ?? 'Opened', document: initial, state, mergeKey: undefined, time: -Infinity }];
    this.saved = initial;
  }

  get document(): D {
    return (this.entries_[this.pointer] as Entry<S, D>).document;
  }

  get state(): S | undefined {
    return (this.entries_[this.pointer] as Entry<S, D>).state;
  }

  /**
   * Records a command result. Unchanged or refused results are ignored (returns false). Returns true when the
   * result became a new entry or was merged into the last one.
   */
  record(result: Recordable<D>, state?: S): boolean {
    if (!result.changed || result.error) return false;
    const time = this.now();
    const top = this.entries_[this.pointer] as Entry<S, D>;
    const atEnd = this.pointer === this.entries_.length - 1;
    if (atEnd && this.pointer > 0 && result.mergeKey !== undefined && top.mergeKey === result.mergeKey
      && time - top.time <= this.mergeWindowMs && top.document !== this.saved) {
      top.document = result.document;
      top.state = state;
      top.time = time;
      return true;
    }
    this.entries_.splice(this.pointer + 1);
    this.entries_.push({ label: result.label, document: result.document, state, mergeKey: result.mergeKey, time });
    if (this.entries_.length > this.limit + 1) this.entries_.splice(0, this.entries_.length - this.limit - 1);
    this.pointer = this.entries_.length - 1;
    return true;
  }

  canUndo(): boolean {
    return this.pointer > 0;
  }

  canRedo(): boolean {
    return this.pointer < this.entries_.length - 1;
  }

  /** Steps back; returns the document now current, or undefined when there is nothing to undo. */
  undo(): D | undefined {
    if (!this.canUndo()) return undefined;
    this.pointer--;
    this.breakMerge();
    return this.document;
  }

  redo(): D | undefined {
    if (!this.canRedo()) return undefined;
    this.pointer++;
    this.breakMerge();
    return this.document;
  }

  /** Jumps to an entry of `entries()` (history list click). */
  goTo(index: number): D | undefined {
    if (!Number.isInteger(index) || index < 0 || index >= this.entries_.length) return undefined;
    this.pointer = index;
    this.breakMerge();
    return this.document;
  }

  /** Label of the step `undo` would revert, and of the one `redo` would apply. */
  undoLabel(): string | undefined {
    return this.canUndo() ? (this.entries_[this.pointer] as Entry<S, D>).label : undefined;
  }

  redoLabel(): string | undefined {
    return this.canRedo() ? (this.entries_[this.pointer + 1] as Entry<S, D>).label : undefined;
  }

  entries(): HistoryEntryInfo[] {
    return this.entries_.map((e, index) => ({
      index,
      label: e.label,
      current: index === this.pointer,
      saved: e.document === this.saved,
      undone: index > this.pointer,
    }));
  }

  /**
   * `document` (default: the current one) is what the server has now. A builder passes the document it sent, so that
   * edits made while the save was in flight stay dirty.
   */
  markSaved(document: D = this.document): void {
    this.saved = document;
    this.breakMerge();
  }

  /** True when the current document is not the one saved last (by identity: undoing back to it is clean again). */
  isDirty(): boolean {
    return this.document !== this.saved;
  }

  /** Ends a merge run: the next command starts a new entry. */
  breakMerge(): void {
    const top = this.entries_[this.pointer] as Entry<S, D>;
    top.time = -Infinity;
  }
}
