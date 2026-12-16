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

/** Small accessibility helpers shared by the pages (docs/architecture.md). */

/**
 * Text of an `aria-live` region. Every message first clears the region and is written after a short pause, so that
 * screen readers announce it as a new message even when the same text repeats (for example "Published version 2."
 * after "Draft saved." of the save that a publish does first). A later message replaces an earlier pending one.
 */
export class LiveAnnouncer {
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly write: (text: string) => void, private readonly delayMs = 60) {}

  announce(text: string): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.write('');
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.write(text);
    }, this.delayMs);
  }

  dispose(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }
}

export type DialogKeyAction = 'submit' | 'cancel' | undefined;

/**
 * What a key press inside a dialog form means: Escape cancels; Enter submits, except on buttons and links (they
 * activate themselves), in text areas and select lists, on file inputs and while an input method composes text.
 */
export function dialogKeyAction(e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey' | 'isComposing' | 'defaultPrevented' | 'composedPath'>): DialogKeyAction {
  if (e.defaultPrevented || e.isComposing) return undefined;
  if (e.key === 'Escape') return 'cancel';
  if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return undefined;
  const target = e.composedPath()[0];
  if (!(target instanceof Element)) return 'submit';
  const tag = target.localName;
  if (tag === 'button' || tag === 'a' || tag === 'textarea' || tag === 'select') return undefined;
  if (tag === 'input' && (target as HTMLInputElement).type === 'file') return undefined;
  return 'submit';
}

/** True for a control that opens a list or picker of its own (a drop-down select, a date, colour or list input). */
export function hasOwnPopup(target: EventTarget | null | undefined): boolean {
  if (!(target instanceof Element)) return false;
  if (target.localName === 'select') {
    const s = target as HTMLSelectElement;
    // A list box (`size` above 1, also read from the attribute) shows its options in the page: no popup.
    return !s.multiple && !(s.size > 1) && !(Number(s.getAttribute('size')) > 1);
  }
  if (target.localName === 'input') {
    const i = target as HTMLInputElement;
    return ['date', 'time', 'datetime-local', 'month', 'week', 'color'].includes(i.type) || i.hasAttribute('list');
  }
  return false;
}

/** A pending Escape: the control it was pressed on and when. */
export interface EscapeArm { target: EventTarget; at: number }

/** Two Escape presses on a control with its own popup within this time close the dialog. */
export const ESCAPE_REPEAT_MS = 1500;

/**
 * What Escape inside a dialog does. The browser does not tell whether the list of a drop-down is open, and the
 * Escape that closes such a list may still reach the page. So: on a control that has its own popup the first
 * Escape is left to the control ('control') and only a second Escape on the same control within
 * `ESCAPE_REPEAT_MS` closes the dialog; anywhere else Escape closes the dialog at once ('close'). The Cancel or
 * Close button always works.
 */
export function dialogEscape(target: EventTarget | null | undefined, armed: EscapeArm | undefined, now: number): 'close' | 'control' {
  if (!hasOwnPopup(target)) return 'close';
  if (armed && armed.target === target && now - armed.at <= ESCAPE_REPEAT_MS) return 'close';
  return 'control';
}
