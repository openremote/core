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
 * A cheap brake for feedback loops of the run page (a host, its runtime elements and their presentation): counts
 * identical steps (an element update, a theme or locale application, an address read) within one task. A step that
 * repeats more than `limit` times before the task ends is refused from then on in that task, and one console error
 * names it, so a loop that would otherwise keep the main thread busy forever (an endless microtask or Lit update
 * cycle) stops and leaves the tab usable. The counts start again with the next task: a step that is simply frequent
 * over time (a timer, user input) never trips it.
 */

/** The real `setTimeout` (test fake timers installed later must not keep the counts from being reset). */
const realSetTimeout: typeof setTimeout = globalThis.setTimeout.bind(globalThis);

/** Default: far above what one load or one user action needs (one or a few applications per step). */
export const CYCLE_LIMIT = 200;

export class CycleGuard {
  private readonly counts = new Map<string, number>();
  private readonly reported = new Set<string>();
  private resetScheduled = false;
  /** Steps refused so far (tests, diagnostics). */
  refused = 0;

  constructor(private readonly owner: string, private readonly limit = CYCLE_LIMIT) {}

  /** True when the step `key` may run; false once it repeated more than the limit in the current task. */
  allow(key: string): boolean {
    if (!this.resetScheduled) {
      this.resetScheduled = true;
      realSetTimeout(() => {
        this.counts.clear();
        this.resetScheduled = false;
      }, 0);
    }
    const n = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, n);
    if (n <= this.limit) return true;
    this.refused++;
    if (!this.reported.has(key)) {
      this.reported.add(key);
      console.error(`[view-studio] ${this.owner}: "${key}" repeated more than ${this.limit} times in one task; `
        + 'stopped to keep the page responsive (a feedback loop between the host, its views and their presentation)');
    }
    return false;
  }
}
