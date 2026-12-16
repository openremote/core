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
 * The unsaved changes protection of an editor under the views page (docs/views.md, "The View Builder", docs/architecture.md, "Web app"), shared by the
 * View Builder and the menu editor: while the editor is connected, `beforeunload` asks before the tab closes, the
 * leave guard (`leave-guard.ts`) holds a navigation that would close the editor and asks with the editor's own
 * `confirmLeave()`, and an editor that its host removed before the guard could act parks itself (`parking.ts`),
 * puts its route back and, re-attached by the new views page, asks and goes on (or stays).
 *
 * The editor supplies what differs: its key in the parking (a builder its view, the menu editor `menu:<name>`), the
 * details of the diagnostics entries, whether it is dirty, the question, and `leavesHash` (set by the views page,
 * which knows its shell). Without `leavesHash` the editor is never parked and every other hash path leaves it.
 */
import { installLeaveGuard, leaveLog, type LeaveGuard } from './leave-guard.js';
import { parkBuilder, parkedBuilder, unparkBuilder, type ParkedBuilder } from './parking.js';

/** How long a parked editor waits for the host to change the URL before it gives up. */
export const PARK_WAIT_MS = 3000;

export interface GuardedEditor extends HTMLElement {
  readonly isDirty: boolean;
  /** Asks about unsaved changes; true to leave (saved or discarded), false to stay. */
  confirmLeave(): Promise<boolean>;
  /** Whether showing a hash closes the editor (set by the views page); see the module comment. */
  leavesHash: ((hash: string) => boolean) | undefined;
  readonly updateComplete: Promise<boolean>;
}

export interface UnsavedGuardOptions {
  /** The parking key ('' = not parked). */
  key(): string;
  /** Members of every diagnostics entry (`{view: ...}` or `{menu: ...}`). */
  detail(): Record<string, unknown>;
}

export class UnsavedGuard {
  private guard: LeaveGuard | undefined;
  private readonly beforeUnload = (e: BeforeUnloadEvent): void => {
    if (this.host.isDirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  };

  constructor(private readonly host: GuardedEditor, private readonly options: UnsavedGuardOptions) {}

  /** From the editor's `connectedCallback`: listeners, the guard, and the resumption of a parked editor. */
  connect(): void {
    window.addEventListener('beforeunload', this.beforeUnload);
    this.install();
    const key = this.options.key();
    const parked = key ? parkedBuilder(key) : undefined;
    if (parked?.element === this.host) {
      unparkBuilder(this.host);
      leaveLog('reattach', { ...this.options.detail(), url: location.href, target: parked.target });
      void this.resumeAfterPark(parked);
    }
  }

  /** From the editor's `disconnectedCallback`: parks a dirty editor, then removes the listeners and the guard. */
  disconnect(): void {
    window.removeEventListener('beforeunload', this.beforeUnload);
    this.parkIfDirty();
    this.guard?.dispose();
    this.guard = undefined;
  }

  /** True while a navigation is held by the guard. */
  get pending(): boolean {
    return this.guard?.pending ?? false;
  }

  private install(): void {
    this.guard?.dispose();
    const base = new URL(location.href);
    const hashPath = (hash: string): string => hash.split('?')[0] ?? '';
    this.guard = installLeaveGuard({
      isDirty: () => this.host.isDirty,
      ask: () => this.host.confirmLeave(),
      leaves: (url) => {
        if (url.origin !== base.origin || url.pathname !== base.pathname || url.search !== base.search) return true;
        const check = this.host.leavesHash;
        return check ? check(url.hash) : hashPath(url.hash) !== hashPath(base.hash);
      },
    });
  }

  /**
   * Removed by the host with unsaved changes (the guard did not get to hold the navigation): keeps the editor parked
   * and, once the host has changed the URL, puts the editor's route back with `location.replace`, so that the host
   * shows the views page again, which re-attaches the element. Only under a views page (`leavesHash`).
   */
  private parkIfDirty(): void {
    const home = this.guard?.home;
    const key = this.options.key();
    if (!this.host.isDirty || !this.host.leavesHash || !key || !home) {
      if (this.guard) leaveLog('detach', { ...this.options.detail(), dirty: this.host.isDirty, url: location.href });
      return;
    }
    const entry: ParkedBuilder = { element: this.host, home, key };
    parkBuilder(entry);
    leaveLog('park', { ...this.options.detail(), url: location.href, home });
    let waiting: (() => void) | undefined;
    const restore = (): void => {
      waiting?.();
      waiting = undefined;
      if (this.host.isConnected || parkedBuilder(key)?.element !== this.host) return;
      const here = location.href;
      if (here === home) {
        // The host has not changed the URL yet: wait for it (a few seconds at most).
        const onChange = (): void => restore();
        const timer = setTimeout(() => { waiting?.(); waiting = undefined; }, PARK_WAIT_MS);
        window.addEventListener('hashchange', onChange);
        window.addEventListener('popstate', onChange);
        waiting = () => {
          clearTimeout(timer);
          window.removeEventListener('hashchange', onChange);
          window.removeEventListener('popstate', onChange);
        };
        return;
      }
      entry.target = here;
      leaveLog('restore-route', { ...this.options.detail(), from: here, to: home });
      location.replace(home);
    };
    setTimeout(restore, 0);
  }

  /** Re-attached after parking: the usual question, then on to where the user wanted to go, or stay. */
  private async resumeAfterPark(parked: ParkedBuilder): Promise<void> {
    await this.host.updateComplete;
    if (!parked.target) return;
    const leave = await this.host.confirmLeave();
    leaveLog(leave ? 'resume-leave' : 'resume-stay', { ...this.options.detail(), target: parked.target });
    if (leave && this.host.isConnected) location.replace(parked.target);
  }
}
