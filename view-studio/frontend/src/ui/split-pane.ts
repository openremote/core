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
 * `<vs-split>`: two panes with a separator that can be dragged with the mouse or moved with the keyboard
 * (arrow keys, Shift for larger steps, Home / End). The size of the first pane is remembered per `storage-key`.
 */
import { LitElement, css, html } from 'lit';

const STEP = 16;
const BIG_STEP = 64;

export class VsSplit extends LitElement {
  static override properties = {
    vertical: { type: Boolean, reflect: true },
    size: { type: Number },
    min: { type: Number },
    max: { type: Number },
    storageKey: { type: String, attribute: 'storage-key' },
    label: { type: String },
    /** When set, the second pane gets the fixed size instead of the first. */
    sizeEnd: { type: Boolean, attribute: 'size-end', reflect: true },
  };

  declare vertical: boolean;
  declare size: number;
  declare min: number;
  declare max: number;
  declare storageKey: string;
  declare label: string;
  declare sizeEnd: boolean;

  private drag: { start: number; size: number; pointer: number } | undefined;

  static override styles = css`
    :host { display: flex; min-width: 0; min-height: 0; overflow: hidden; }
    :host([vertical]) { flex-direction: column; }
    .pane { min-width: 0; min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
    .pane.fixed { flex: none; }
    .pane.flex { flex: 1 1 0; }
    .sep {
      flex: none; width: 5px; cursor: col-resize; background: var(--or-app-color5, #ccc); opacity: .55;
      touch-action: none; position: relative;
    }
    :host([vertical]) .sep { width: auto; height: 5px; cursor: row-resize; }
    .sep:hover, .sep.active { opacity: 1; background: var(--or-app-color4, #4d9d2a); }
    .sep:focus-visible { outline: 2px solid var(--or-app-color4, #4d9d2a); outline-offset: -1px; opacity: 1; }
  `;

  constructor() {
    super();
    this.vertical = false;
    this.size = 300;
    this.min = 120;
    this.max = 2000;
    this.storageKey = '';
    this.label = 'Resize';
    this.sizeEnd = false;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (this.storageKey) {
      // Only a layout preference is stored, never data or credentials.
      try {
        const saved = Number(localStorage.getItem(`view-studio.split.${this.storageKey}`));
        if (Number.isFinite(saved) && saved > 0) this.size = saved;
      } catch { /* storage disabled: keep the default */ }
    }
  }

  private clamp(value: number): number {
    const total = this.vertical ? this.clientHeight : this.clientWidth;
    const upper = total > 0 ? Math.min(this.max, total - this.min) : this.max;
    return Math.round(Math.max(this.min, Math.min(upper, value)));
  }

  private setSize(value: number): void {
    this.size = this.clamp(value);
    if (this.storageKey) {
      try { localStorage.setItem(`view-studio.split.${this.storageKey}`, String(this.size)); } catch { /* storage disabled */ }
    }
    this.dispatchEvent(new CustomEvent('vs-resize', { detail: { size: this.size } }));
  }

  private onPointerDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    this.drag = { start: this.vertical ? e.clientY : e.clientX, size: this.size, pointer: e.pointerId };
    target.classList.add('active');
    e.preventDefault();
  }

  private onPointerMove(e: PointerEvent): void {
    if (!this.drag || e.pointerId !== this.drag.pointer) return;
    const delta = (this.vertical ? e.clientY : e.clientX) - this.drag.start;
    this.setSize(this.drag.size + (this.sizeEnd ? -delta : delta));
  }

  private onPointerUp(e: PointerEvent): void {
    if (!this.drag) return;
    (e.currentTarget as HTMLElement).classList.remove('active');
    this.drag = undefined;
  }

  private onKeyDown(e: KeyboardEvent): void {
    const step = e.shiftKey ? BIG_STEP : STEP;
    const grow = this.sizeEnd ? -1 : 1;
    const back = this.vertical ? 'ArrowUp' : 'ArrowLeft';
    const forward = this.vertical ? 'ArrowDown' : 'ArrowRight';
    if (e.key === back) this.setSize(this.size - step * grow);
    else if (e.key === forward) this.setSize(this.size + step * grow);
    else if (e.key === 'Home') this.setSize(this.min);
    else if (e.key === 'End') this.setSize(this.max);
    else return;
    e.preventDefault();
  }

  override render(): unknown {
    const dim = this.vertical ? 'height' : 'width';
    const fixed = `${dim}: ${this.size}px`;
    return html`
      <div class="pane ${this.sizeEnd ? 'flex' : 'fixed'}" style=${this.sizeEnd ? '' : fixed}><slot name="start"></slot></div>
      <div class="sep" role="separator" tabindex="0" aria-label=${this.label}
        aria-orientation=${this.vertical ? 'horizontal' : 'vertical'}
        aria-valuenow=${this.size} aria-valuemin=${this.min} aria-valuemax=${this.max}
        @pointerdown=${this.onPointerDown} @pointermove=${this.onPointerMove} @pointerup=${this.onPointerUp}
        @pointercancel=${this.onPointerUp} @keydown=${this.onKeyDown}></div>
      <div class="pane ${this.sizeEnd ? 'fixed' : 'flex'}" style=${this.sizeEnd ? fixed : ''}><slot name="end"></slot></div>
    `;
  }
}
