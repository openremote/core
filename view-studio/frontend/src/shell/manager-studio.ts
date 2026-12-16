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
 * The studio page inside the Manager following the Manager's displayed realm (docs/architecture.md, "The effective realm").
 *
 * Platform rule (OpenRemote 1.36.0, docs/api.md "Roles"): the realm in the API path selects the
 * realm that verifies the token, so every request goes to the sign-in realm's path. A super user works on
 * another realm by naming it as the target realm (docs/api.md Conventions), as the Manager's own pages do:
 *
 * - displayed realm = sign-in realm: the page (`<or-views-page>` / `<or-widgets-page>`) on a session view for this
 *   period (`scopedSession`);
 * - another realm displayed (only a super user can do that): the page on a session view of that realm
 *   (`targetSession`: `realm` = the displayed realm, `signInRealm` = the sign-in realm), after the server confirmed
 *   it (`openTargetRealm`: `GET /info?targetRealm=` must answer for that realm). Only when the server refuses (or is an
 *   older extension that does not know the parameter) a notice (`<vs-status-page kind="realm">`) is shown, and
 *   nothing of that realm is read or written.
 *
 * A realm change asks the open editor first (its leave guard, "Save and leave" / "Leave without saving" / "Stay").
 * On leave, the page is removed, the route goes back to its list (a route naming an object, `#/views/<name>/edit`,
 * `#/widgets/<id>`, ..., is dropped), and the session view of the old period ends: requests in flight are aborted,
 * later ones refused before they are sent, and the event connection of that view closed. The next page gets a new
 * session view, so every realm scoped list, editor and cache starts empty (the runtime backend with the import map,
 * widget modules, localization and themes is keyed by the session object). On "Stay" the page keeps its session
 * view (the document is saved where it was loaded from, never elsewhere) and a bar above it names the realm the
 * document belongs to; the switch completes when the editor is closed, or from the bar's button.
 *
 * Users who are not super users have no realm picker: for them nothing of this runs (`mountManagerStudio` mounts the
 * page exactly as before).
 */
import type { ReactiveController } from 'lit';
import { isAbortError } from '../core/api.js';
import { openTargetRealm, scopedSession, signInRealmOf, targetSession, type Session } from '../core/session.js';
import { t } from '../ui/i18n.js';
import type { RealmSource } from './manager-realm.js';
import { parseViewsRoute, toHash, type PageKind } from './routes.js';

/** What the controller needs of a page element (both pages are Lit elements). */
export type StudioPage = HTMLElement & {
  route: string;
  confirmLeave(): Promise<boolean>;
  addController(controller: ReactiveController): void;
};

/** A notice element; Lit elements accept a controller (used to notice that the Manager removed the page). */
type Shown = HTMLElement & { addController?(controller: ReactiveController): void };

// ---------------------------------------------------------------------------------------------------------------
// Session views ("scopes") per period of a realm

/**
 * A session view for one period in which the Manager displays one realm (the sign-in realm or a target realm
 * of a super user). Shared by the pages mounted in that period (the Views and the Widgets page share the runtime
 * backend's caches, as before); it ends when the period is over (`retire`) and no page uses it any more.
 */
export class RealmScope {
  private readonly controller = new AbortController();
  /** The session view; for a target realm with the sign-in realm's permissions until `open` resolved. */
  readonly session: Session;
  private users = 0;
  private stale = false;
  private opened: Promise<Session> | undefined;

  constructor(readonly base: Session, readonly realm: string = base.realm) {
    this.session = scopedSession(targetSession(base, realm), this.controller.signal);
  }

  /**
   * The session of the period as the pages use it: the session view itself on the sign-in realm; for a target realm
   * the view confirmed by the server (`open`, by default `openTargetRealm`), once per period, so that every page of
   * the period gets the same object (and so the same caches).
   */
  open(open: (session: Session, realm: string) => Promise<Session> = openTargetRealm): Promise<Session> {
    if (this.realm === signInRealmOf(this.base)) return Promise.resolve(this.session);
    if (!this.opened) {
      const p = open(this.session, this.realm);
      this.opened = p;
      p.catch(() => { if (this.opened === p) this.opened = undefined; });
    }
    return this.opened;
  }

  get ended(): boolean {
    return this.controller.signal.aborted;
  }

  get retired(): boolean {
    return this.stale;
  }

  acquire(): void {
    this.users++;
  }

  release(): void {
    if (this.users > 0) this.users--;
    this.settle();
  }

  /** The period is over: no new page uses it; it ends once the pages that still use it are gone. */
  retire(): void {
    this.stale = true;
    this.settle();
  }

  /** The realm is displayed again while a page still uses it (after "Stay"): it goes on. */
  revive(): boolean {
    if (this.ended) return false;
    this.stale = false;
    return true;
  }

  private settle(): void {
    if (this.stale && this.users === 0) this.controller.abort();
  }
}

/** The current period per sign-in session and realm. */
const scopes = new WeakMap<Session, Map<string, RealmScope>>();

function scopesOf(base: Session): Map<string, RealmScope> {
  let byRealm = scopes.get(base);
  if (!byRealm) {
    byRealm = new Map();
    scopes.set(base, byRealm);
  }
  return byRealm;
}

/** The session view of the current period of `base` on `realm` (a new one when the last period is over). */
export function activeScope(base: Session, realm: string = base.realm): RealmScope {
  const byRealm = scopesOf(base);
  let scope = byRealm.get(realm);
  if (!scope || scope.retired || scope.ended) {
    scope = new RealmScope(base, realm);
    byRealm.set(realm, scope);
  }
  return scope;
}

/** Ends the current period of `base` on `realm`, or on every realm (`realm` absent). */
export function retireScope(base: Session, realm?: string): void {
  const byRealm = scopes.get(base);
  if (!byRealm) return;
  for (const [r, scope] of [...byRealm]) {
    if (realm !== undefined && r !== realm) continue;
    byRealm.delete(r);
    scope.retire();
  }
}

/** Ends the current periods of `base` on every realm but `realm` (it is displayed now). */
function retireOtherScopes(base: Session, realm: string): void {
  const byRealm = scopes.get(base);
  if (!byRealm) return;
  for (const r of [...byRealm.keys()]) if (r !== realm) retireScope(base, r);
}

function reviveScope(scope: RealmScope): void {
  if (!scope.revive()) return;
  const byRealm = scopesOf(scope.base);
  const current = byRealm.get(scope.realm);
  if (!current || current.retired || current.ended) byRealm.set(scope.realm, scope);
}

// ---------------------------------------------------------------------------------------------------------------
// Routes

/**
 * True when the route names an object of the realm or an editor of it (the builder, the menu, theme and state
 * editors, the localization editor, an open widget): it cannot be shown for another realm.
 */
export function routeNamesObject(kind: PageKind, route: string): boolean {
  if (kind === 'widgets') return route !== '' && route !== 'libraries';
  const r = parseViewsRoute(route);
  return r.action === 'edit' || r.action === 'run' || r.action === 'localization'
    || (r.action === 'menus' && !!r.menu) || (r.action === 'themes' && !!r.theme) || (r.action === 'states' && !!r.state);
}

/**
 * The route after a realm switch: the list the route belongs to (`#/views/menus/<m>` → `#/views/menus`,
 * `#/views/<v>/edit` → `#/views`, `#/widgets/<id>` → `#/widgets`, ...); lists and `libraries` stay; the query (view
 * parameters) is dropped.
 */
export function routeAfterRealmSwitch(kind: PageKind, route: string): string {
  if (kind === 'widgets') return route === 'libraries' ? 'libraries' : '';
  const r = parseViewsRoute(route);
  switch (r.action) {
    case 'menus': return 'menus';
    case 'themes': return 'themes';
    case 'states': return 'states';
    case 'localization': return 'localization';
    default: return '';
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The controller

export interface ManagerStudioDeps {
  kind: PageKind;
  /** The element the Manager shows (created by `manager-boot.js`). */
  host: HTMLElement;
  /** The signed-in session (its realm is the sign-in realm). */
  session: Session;
  source: RealmSource;
  /** Mounts the page into `container` with `session` (the route comes from the hash). */
  mountPage(container: HTMLElement, session: Session): StudioPage;
  /** Shows that the displayed realm cannot be opened with this sign-in (the server refused it). */
  showRealmNotice(container: HTMLElement, displayed: string, signedIn: string): Shown;
  /** Confirms a target realm with the server (default `openTargetRealm`; tests pass a fake). */
  openRealm?(session: Session, realm: string): Promise<Session>;
}

export class ManagerStudio {
  private readonly frame: HTMLElement;
  private bar: HTMLElement | undefined;
  private page: StudioPage | undefined;
  private pageScope: RealmScope | undefined;
  /** The realm the page or the notice shows. */
  private shown = '';
  /** A displayed realm the page has not followed yet (the user kept the open editor). */
  private target: string | undefined;
  private asking = false;
  private removing = false;
  private off: (() => void) | undefined;
  private disposed = false;
  /** Counts `show` calls: an answer of `openTargetRealm` for an earlier one is dropped. */
  private showSeq = 0;

  constructor(private readonly d: ManagerStudioDeps) {
    this.frame = d.host.ownerDocument.createElement('div');
    this.frame.className = 'vs-realm-frame';
    this.frame.style.cssText = 'flex:1 1 auto;min-height:0;position:relative;display:flex;flex-direction:column;';
  }

  /** The realm the page (or the notice) shows. */
  get realm(): string {
    return this.shown;
  }

  /** The mounted page (undefined while the notice is shown). */
  get currentPage(): StudioPage | undefined {
    return this.page;
  }

  /** A realm switch held by the open editor (tests and diagnostics). */
  get pendingRealm(): string | undefined {
    return this.target;
  }

  /** Mounts the page or the notice for the realm displayed now and starts following the Manager. */
  start(): HTMLElement {
    const host = this.d.host;
    host.style.display = 'flex';
    host.style.flexDirection = 'column';
    host.replaceChildren(this.frame);
    this.follow();
    return this.show(this.d.source.current());
  }

  /** Stops following (the Manager removed the page); the session view is released. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.off?.();
    this.off = undefined;
    this.pageScope?.release();
  }

  private follow(): void {
    this.off?.();
    this.off = this.d.source.subscribe((realm) => void this.onRealm(realm));
  }

  private show(realm: string): HTMLElement {
    this.shown = realm;
    const seq = ++this.showSeq;
    const signedIn = signInRealmOf(this.d.session);
    // Nothing of another realm's period is used by a new page while this realm is displayed.
    retireOtherScopes(this.d.session, realm);
    const scope = activeScope(this.d.session, realm);
    scope.acquire();
    this.pageScope = scope;
    if (realm === signedIn) return this.mount(scope.session);
    // A target realm. The server confirms it first; until then a short status, and no page of the realm.
    const opening = this.d.host.ownerDocument.createElement('p');
    opening.className = 'vs-realm-opening';
    opening.setAttribute('role', 'status');
    opening.style.cssText = 'margin:16px;font:14px sans-serif;color:var(--vs-muted, #6b6b6b);';
    opening.textContent = t('shell.realm.opening', { realm });
    this.frame.replaceChildren(opening);
    scope.open((s, r) => (this.d.openRealm ? this.d.openRealm(s, r) : openTargetRealm(s, r)))
      .then((session) => {
        if (seq !== this.showSeq || this.disposed || scope.ended) return;
        if (!this.d.host.isConnected) {
          // The Manager removed the page while the realm was opened.
          this.dispose();
          return;
        }
        this.mount(session);
      }, (e: unknown) => {
        if (seq !== this.showSeq || this.disposed || isAbortError(e)) return;
        // The platform refused the realm for this sign-in (or the server does not know target realms): the notice,
        // nothing of the realm runs, and the URL names none of its objects.
        this.pageScope = undefined;
        scope.retire();
        scope.release();
        this.resetRoute();
        const notice = this.d.showRealmNotice(this.frame, realm, signedIn);
        this.watch(notice);
      });
    return opening;
  }

  private mount(session: Session): HTMLElement {
    const page = this.d.mountPage(this.frame, session);
    page.style.flex = '1 1 auto';
    page.style.minHeight = '0';
    this.page = page;
    this.watch(page);
    return page;
  }

  /** Notices the Manager removing the page (it replaces its page element), and an open editor being closed. */
  private watch(el: Shown): void {
    el.addController?.({
      hostConnected: () => {
        if (this.disposed && this.d.host.isConnected && el.isConnected) this.resume();
      },
      hostDisconnected: () => {
        if (this.removing) return;
        setTimeout(() => {
          if (!this.d.host.isConnected) this.dispose();
        }, 0);
      },
      hostUpdate: () => {
        if (el === this.page && this.target !== undefined && this.bar && !routeNamesObject(this.d.kind, this.page.route)) {
          // The kept editor was closed: the page would now show a list of the old realm; follow the Manager instead.
          void this.switchWhenLeft();
        }
      },
    });
  }

  /** The Manager showed the element again after removing it. */
  private resume(): void {
    this.disposed = false;
    if (this.pageScope && !this.pageScope.ended) {
      this.pageScope.acquire();
      this.follow();
      void this.onRealm(this.d.source.current());
      return;
    }
    this.page = undefined;
    this.pageScope = undefined;
    this.frame.replaceChildren();
    this.follow();
    this.show(this.d.source.current());
  }

  private async onRealm(realm: string): Promise<void> {
    if (this.disposed) return;
    if (realm === this.shown) {
      // Back to the realm on show (the switch was held by the editor): nothing to do.
      this.target = undefined;
      this.hideBar();
      if (this.pageScope) reviveScope(this.pageScope);
      return;
    }
    this.target = realm;
    if (this.asking) return; // the open question decides; the latest realm is used afterwards
    if (this.bar) {
      // The user kept the editor already: the bar names the new realm; nothing is asked again.
      this.showBar();
      return;
    }
    const page = this.page;
    if (page) {
      if (!(await this.ask(page))) {
        if (this.disposed || this.page !== page || this.target === undefined) return;
        // Stay: the page keeps its realm until the editor is closed; no new page uses this period any more.
        retireScope(this.d.session, this.shown);
        this.showBar();
        return;
      }
      if (this.disposed || this.page !== page) return;
    }
    const target = this.target;
    if (target === undefined || target === this.shown) {
      this.target = undefined;
      return;
    }
    this.switchTo(target);
  }

  private async ask(page: StudioPage): Promise<boolean> {
    this.asking = true;
    try {
      return await page.confirmLeave();
    } catch {
      return false;
    } finally {
      this.asking = false;
    }
  }

  /** The kept editor was closed (or the bar's button): ask once more (clean: at once), then follow. */
  private async switchWhenLeft(): Promise<void> {
    const page = this.page;
    if (!page || this.asking) return;
    if (!(await this.ask(page))) return;
    const target = this.target;
    if (this.disposed || this.page !== page || target === undefined || target === this.shown) return;
    this.switchTo(target);
  }

  private switchTo(realm: string): void {
    this.target = undefined;
    this.hideBar();
    const scope = this.pageScope;
    this.pageScope = undefined;
    this.page = undefined;
    this.removing = true;
    try {
      this.frame.replaceChildren();
    } finally {
      this.removing = false;
    }
    // The period of the page is over: its requests in flight are aborted once no page uses it any more.
    if (scope) {
      const byRealm = scopes.get(this.d.session);
      if (byRealm?.get(scope.realm) === scope) byRealm.delete(scope.realm);
      scope.retire();
      scope.release();
    }
    this.resetRoute();
    this.show(realm);
  }

  /** The list route of the page (`history.replaceState`: no event, so the Manager's router does not run). */
  private resetRoute(): void {
    const hash = location.hash;
    const prefix = `#/${this.d.kind}`;
    if (hash !== prefix && !hash.startsWith(`${prefix}/`) && !hash.startsWith(`${prefix}?`)) return;
    const route = hash.slice(prefix.length).replace(/^\//, '').split('?')[0] ?? '';
    let decoded = route;
    try {
      decoded = route.split('/').map(decodeURIComponent).join('/');
    } catch {
      decoded = route;
    }
    const next = toHash({ kind: this.d.kind, route: routeAfterRealmSwitch(this.d.kind, decoded) });
    if (next !== hash) history.replaceState(history.state, '', next);
  }

  private showBar(): void {
    const target = this.target;
    if (target === undefined) return;
    const doc = this.d.host.ownerDocument;
    if (!this.bar) {
      const bar = doc.createElement('div');
      bar.className = 'vs-realm-bar';
      bar.setAttribute('role', 'status');
      bar.setAttribute('aria-live', 'polite');
      bar.style.cssText = 'flex:none;display:flex;gap:12px;align-items:center;flex-wrap:wrap;padding:8px 12px;'
        + 'font:14px/1.4 var(--vs-font, Roboto, sans-serif);color:var(--vs-text, #1f1f1f);'
        + 'background:var(--vs-warning-background, #fff4e5);border-bottom:1px solid var(--vs-warning-border, #f0b45b);';
      const text = doc.createElement('span');
      text.className = 'vs-realm-bar-text';
      text.style.flex = '1 1 320px';
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'vs-realm-bar-switch';
      button.style.cssText = 'font:inherit;padding:4px 10px;cursor:pointer;';
      button.addEventListener('click', () => void this.switchWhenLeft());
      bar.append(text, button);
      this.bar = bar;
      this.d.host.insertBefore(bar, this.frame);
    }
    const text = this.bar.querySelector('.vs-realm-bar-text') as HTMLElement;
    const button = this.bar.querySelector('.vs-realm-bar-switch') as HTMLButtonElement;
    text.textContent = t('shell.realm.held', { realm: this.shown, displayed: target });
    button.textContent = t('shell.realm.switchNow', { displayed: target });
  }

  private hideBar(): void {
    this.bar?.remove();
    this.bar = undefined;
  }
}
