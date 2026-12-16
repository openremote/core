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

/** Type declarations offered to the JavaScript editor for completion in widget code (JSDoc types). */
export const WIDGET_TYPINGS = `
declare module 'view-studio' {
  /** The context a widget receives in mount, update and invoke. */
  export interface WidgetContext {
    /** Emits an event declared in manifest.events. */
    emit(event: string, payload?: unknown): void;
    /** Writes a property value (for binding sources). */
    setProp(name: string, value: unknown): void;
    /** Reads the current value of a property. */
    getProp(name: string): unknown;
    /** Resolves a localization key ("chart.title" or "[[chart.title]]"). */
    t(key: string, fallback?: string): string;
    /** Theme values (CSS custom properties). */
    readonly theme: Record<string, string>;
    /** Calls back with the widget's size; released automatically on destroy. */
    onResize(cb: (width: number, height: number) => void): void;
    /** Adopts an uploaded CSS library into this widget's shadow root. */
    useStyle(packageName: string): void;
    /** Timers that are cleared automatically on destroy. */
    setTimeout(cb: () => void, ms?: number): number;
    setInterval(cb: () => void, ms: number): number;
    clearTimer(id: number): void;
    readonly realm: string;
    readonly locale: string;
    readonly mode: 'runtime' | 'builder' | 'preview';
    /**
     * Navigation of the view host (optional: absent in hosts without it). In the builder and the preview the calls
     * are recorded, not performed.
     */
    readonly navigation?: {
      current(): { view: string; params: Record<string, unknown> };
      /** Opens a view in the slot of its layout; resolves false when cancelled or held. */
      navigate(view: string, params?: Record<string, unknown>, options?: { replace?: boolean }): Promise<boolean>;
      /** Opens an http, https or mailto URL, or a path starting with / or #. */
      open(url: string, target?: '_self' | '_blank'): void;
      /** The address of a view, for a real link (middle click, copy link). */
      hrefFor(view: string, params?: Record<string, unknown>): string;
      /** Calls back after every completed navigation; returns the release (also released on destroy). */
      onChange(cb: (location: { view: string; params: Record<string, unknown> }) => void): () => void;
      back(): void;
    };
    /** Menus of the realm, filtered to the user's roles (optional). */
    readonly menus?: {
      effective(name: string): Promise<{ name: string; label?: string; defaultItemId?: string; items: MenuItem[] }>;
    };
  }
  export interface MenuItem {
    id: string;
    label: string;
    icon?: string;
    linkType: 'VIEW' | 'HYPERLINK' | 'MENU';
    destination?: string;
    params?: Record<string, unknown>;
    target?: '_self' | '_blank';
    items?: MenuItem[];
  }
  /** The lifecycle a widget's default export implements. */
  export interface Widget {
    mount?(root: ShadowRoot, ctx: WidgetContext): void | Promise<void>;
    update?(changed: string[], all: Record<string, unknown>, ctx: WidgetContext): void | Promise<void>;
    invoke?(service: string, args: unknown, ctx: WidgetContext): unknown;
    destroy?(): void;
  }
}
`;
