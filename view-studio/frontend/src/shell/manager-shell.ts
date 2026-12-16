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
 * Thin script for the OpenRemote Manager (`manager-shell.js`, docs/architecture.md, "Manager integration"). Imported by
 * `manager-boot.js` (`manager-shell.js?v=<build id>`) when the Manager creates the Views or Widgets page. It must
 * fail safe: no exception may escape, and the Manager stays untouched if anything goes wrong. The studio bundle is
 * loaded lazily by its fixed URL plus `?v=<build id>` (the Manager serves the folder without cache headers).
 */

type PageKind = 'views' | 'widgets';
/** The parts of `view-studio.js` used here (kept as a type only, so nothing of it is bundled into this file). */
type StudioModule = typeof import('../view-studio.js');

// Compiled in by vite.config.ts. Read directly (not through build-id.ts): a shared module would become a shared
// chunk that this file imports statically.
declare const __VS_BUILD_ID__: string | undefined;
const buildId = typeof __VS_BUILD_ID__ === 'string' && __VS_BUILD_ID__ ? __VS_BUILD_ID__ : 'dev';

const base = new URL(import.meta.env.DEV ? '../../' : './', import.meta.url);
let studio: Promise<StudioModule> | undefined;
const sessions = new Map<string, ReturnType<StudioModule['createSession']>>();

/** URL of the studio bundle: `view-studio.js?v=<build id>` (the source module in development). */
export function studioModuleUrl(baseUrl: URL = base, dev: boolean = import.meta.env.DEV, id: string = buildId): string {
  const url = new URL(dev ? 'src/view-studio.ts' : 'view-studio.js', baseUrl);
  if (!dev) url.searchParams.set('v', id);
  return url.href;
}

/** User Timing mark `view-studio:<step>` (see `src/core/perf.ts`; not imported here to keep this file alone). */
function mark(step: string): void {
  try {
    globalThis.performance?.mark?.(`view-studio:${step}`);
  } catch {
    // Diagnostics only.
  }
}

/** True for the builder route `#/views/<id>/edit`. */
export function isEditHash(hash: string): boolean {
  return /^#\/views\/[^/?]+\/edit(?:[?/]|$)/.test(hash);
}

function loadStudio(): Promise<StudioModule> {
  studio ??= import(/* @vite-ignore */ studioModuleUrl()) as Promise<StudioModule>;
  return studio;
}

/**
 * Mounts `<or-views-page>` or `<or-widgets-page>` into `host` with a session for `opts.realm` (the sign-in realm:
 * silent login first, redirect as fallback; one session per realm is shared by later mounts). The page follows the
 * URL hash (`#/widgets`, `#/widgets/<id>`, `#/widgets/libraries`) and, for a super user, the realm the Manager
 * displays (`opts.app` is the Manager's `or-app` element, handed over by `manager-boot.js`). Resolves the page
 * element (or the realm notice), or null after showing a message in `host`. Never throws.
 */
export async function mountStudioPage(kind: PageKind, host: HTMLElement, opts: { realm: string; app?: unknown }): Promise<HTMLElement | null> {
  let mod: StudioModule | undefined;
  mark(`shell-${kind}`);
  try {
    // Something to see at once: the page stays empty otherwise until the bundle, the sign-in and the page are ready.
    if (!host.firstElementChild) {
      const note = document.createElement('p');
      note.setAttribute('role', 'status');
      note.style.cssText = 'margin:16px;font:14px sans-serif;color:#6b6b6b;';
      note.textContent = 'Loading View Studio…';
      host.replaceChildren(note);
    }
    mod = await loadStudio();
    mark('bundle-loaded');
    // The chunk of the page's editor is loaded while the session signs in, not after it.
    // Optional calls: an older bundle (cached) may not have them.
    if (kind === 'views' && isEditHash(location.hash)) mod.loadBuilder?.().catch(() => undefined);
    if (kind === 'widgets') mod.loadWidgetStudio?.().catch(() => undefined);
    let session = sessions.get(opts.realm);
    if (!session) {
      session = mod.createSession({ mode: 'manager', realm: opts.realm, appBaseUrl: base.href });
      sessions.set(opts.realm, session);
      session.catch(() => sessions.delete(opts.realm));
    }
    const ready = await session;
    mark('session-ready');
    // Optional: an older bundle (cached) has no realm following and mounts the page as before.
    if (typeof mod.mountManagerStudio === 'function') return mod.mountManagerStudio(kind, host, ready, { app: opts.app });
    return mod.mountManagerPage(kind, host, ready);
  } catch (e) {
    try {
      if (mod) mod.showStatus(host, e, opts.realm);
      else host.textContent = 'View Studio could not be loaded.';
    } catch {
      // Fail safe: leave the host as it is.
    }
    console.warn('[view-studio] mount failed', e);
    return null;
  }
}

/**
 * Kept for the console handle below. The tabs and routes are installed by `manager-boot.js` (docs/architecture.md,
 * "Manager integration"); nothing to do here.
 */
export function installIntoManager(): void {
  // Intentionally empty (see above).
}

try {
  installIntoManager();
  // Handle for experiments from the browser console and for the Manager patch.
  (globalThis as Record<string, unknown>)['viewStudioShell'] = Object.freeze({ mountStudioPage, installIntoManager });
} catch (e) {
  console.warn('[view-studio] shell initialisation failed', e);
}
