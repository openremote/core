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
 * Browser extensions may inject scripts into the preview frame (for example a wallet extension that tries to
 * connect and logs "Failed to connect"). Their errors, rejections and console output are not the widget's: the
 * frame forwards them as `console` messages with `origin: 'extension'` (docs/architecture.md, "Widget sandbox") and the Widget Studio
 * shows them in a collapsed "Browser extension" group of the Console, never as problems and never counted in the
 * Console badge.
 *
 * Rule: output comes from an extension when the innermost code location (the script that threw, or the script that
 * called `console.*`) is an extension script and no widget or library code is on the stack. Widget and library
 * code runs from `blob:` URLs in the frame, so a widget error that passes through extension code (an extension that
 * wraps `setTimeout`, or a widget that calls an extension API that throws) stays a widget error.
 */

/** Script URLs of browser extensions (Chromium based browsers, Firefox, Safari). */
const EXTENSION_URL = /\b(?:chrome|moz|safari-web|safari)-extension:\/\//i;

/** Widget and library modules are imported from object URLs (core/loader.ts). */
const BLOB_URL = /\bblob:/i;

/** A stack line that names a code location: Chrome `at f (url:1:2)` / `at url:1:2`, Firefox and Safari `f@url:1:2`. */
const LOCATION_LINE = /^(?:at\s.*|[^\s]*@.*):\d+(?::\d+)?\)?$/;

export function isExtensionUrl(url: string | undefined | null): boolean {
  return !!url && EXTENSION_URL.test(url);
}

/** The code location lines of a stack, innermost first. */
export function stackLocations(stack: string): string[] {
  return stack.split('\n').map((line) => line.trim()).filter((line) => LOCATION_LINE.test(line));
}

/**
 * True when the innermost code location of `stack`, after skipping `skip` locations, is a browser extension
 * script and no location is widget or library code. The console capture skips one location: its own function.
 */
export function stackFromExtension(stack: string | undefined | null, skip = 0): boolean {
  if (!stack) return false;
  const locations = stackLocations(stack).slice(skip);
  const first = locations[0];
  return first !== undefined && isExtensionUrl(first) && !locations.some((line) => BLOB_URL.test(line));
}

function stackOf(value: unknown): string | undefined {
  const stack = typeof value === 'object' && value !== null ? (value as { stack?: unknown }).stack : undefined;
  return typeof stack === 'string' ? stack : undefined;
}

/** True for a thrown value or rejection reason whose stack starts in a browser extension script. */
export function errorFromExtension(error: unknown): boolean {
  return stackFromExtension(stackOf(error));
}

/**
 * True for a window `error` event raised by a browser extension script: decided by the error's stack, or, when the
 * event carries no stack, by the file that raised it.
 */
export function errorEventFromExtension(event: Pick<ErrorEvent, 'filename' | 'error'>): boolean {
  const stack = stackOf(event.error);
  if (stack !== undefined && stackLocations(stack).length > 0) return stackFromExtension(stack);
  return isExtensionUrl(event.filename);
}
