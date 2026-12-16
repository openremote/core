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
 * The height chain of a layout run by the view host (docs/navigation.md, "`view-slot`"), the host's single diagnostics panel,
 * and the fill mode of `applyLayout`.
 *
 * happy-dom has no layout engine: nothing here measures a box. The chain test asserts, link by link from
 * `<or-view-host>` down to the page's `<or-view-runtime>`, the inline styles the runtime sets and the style rules
 * (`:host` and inner boxes) of the elements and the shipped widgets, which in a browser make the layout fill the
 * window, the slot take the remaining space and the page scroll inside the slot. Whether a browser lays this out
 * as intended is checked manually in a browser, not here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/core/api.js';
import type { EffectiveMenu, MenuSummary, RuntimeViewDetail } from '../src/core/types.js';
import type { NavigationBackend, RuntimeBackend } from '../src/runtime/backend.js';
import { layoutStyle, rootLayoutStyle } from '../src/runtime/layout.js';
import { MemoryLocation } from '../src/runtime/navigation.js';
import { OrViewHost } from '../src/runtime/view-host.js';
import { OrViewRuntime } from '../src/runtime/view-runtime-element.js';
import { cssRule, inlineStyle, stylesText } from './css-rules.js';
import { makeBackend, makeSession, tick, until } from './builder-fakes.js';

await import('../src/view-studio.js');
const { layoutTemplate } = await import('../src/pages/views-page.js');

const widgetCss = import.meta.glob<string>('../../backend/src/main/resources/builtin/*/widget.css', { query: '?raw', import: 'default', eager: true });
const cssOf = (widget: string): string => {
  const entry = Object.entries(widgetCss).find(([path]) => path.endsWith(`/builtin/${widget}/widget.css`));
  if (!entry) throw new Error(`no widget.css of ${widget}`);
  return entry[1];
};

let serial = 0;
function view(name: string, viewType: 'PAGE' | 'LAYOUT', content: unknown, extra: Partial<RuntimeViewDetail> = {}): RuntimeViewDetail {
  return {
    id: `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`, realm: 'master', name, displayName: name.toUpperCase(),
    viewType, version: 1, status: 'PUBLISHED', revision: 1, hasPreview: false, createdAt: '', updatedAt: '', parameters: {},
    content, ...extra,
  } as RuntimeViewDetail;
}

const pageContent = (label: string): unknown => ({
  schemaVersion: 1,
  UI: { Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' }, Widgets: [
    { Properties: { Id: 'label', Type: 'value-display', Area: 'UI', Label: label }, Widgets: [] },
    { Properties: { Id: 'tall', Type: 'flex-container', Area: 'UI', Height: 900 }, Widgets: [] },
  ] },
  Data: {}, DataBindings: [], Events: [],
});

/** A page that fills its host (Fill on the root): a header, a body that takes the rest and scrolls inside, a half-high box. */
const fillContent = (): unknown => ({
  schemaVersion: 1,
  UI: { Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View', Fill: true }, Widgets: [
    { Properties: { Id: 'label', Type: 'value-display', Area: 'UI', Label: 'Header' }, Widgets: [] },
    { Properties: { Id: 'body', Type: 'flex-container', Area: 'UI', FlexGrow: 1 }, Widgets: [
      { Properties: { Id: 'tall', Type: 'flex-container', Area: 'UI', Height: 900 }, Widgets: [] },
    ] },
    { Properties: { Id: 'half', Type: 'flex-container', Area: 'UI', Height: '50%' }, Widgets: [] },
  ] },
  Data: {}, DataBindings: [], Events: [],
});

class Nav implements NavigationBackend {
  readonly views = new Map<string, RuntimeViewDetail>();
  readonly menus = new Map<string, EffectiveMenu>();
  add(v: RuntimeViewDetail): RuntimeViewDetail { this.views.set(v.name, v); return v; }
  async runtimeView(nameOrId: string): Promise<RuntimeViewDetail> {
    const v = this.views.get(nameOrId) ?? [...this.views.values()].find((x) => x.id === nameOrId);
    if (!v) throw new ApiError(404, 'NOT_FOUND', `There is no view ${nameOrId}`);
    const layout = v.layoutViewId ? [...this.views.values()].find((x) => x.id === v.layoutViewId) : undefined;
    return JSON.parse(JSON.stringify({ ...v, ...(layout ? { layout: { id: layout.id, name: layout.name } } : {}) })) as RuntimeViewDetail;
  }
  async effectiveMenu(name: string): Promise<{ status: number; menu?: EffectiveMenu; etag?: string }> {
    const m = this.menus.get(name);
    if (!m) throw new ApiError(404, 'NOT_FOUND', `There is no menu ${name}`);
    return { status: 200, menu: JSON.parse(JSON.stringify(m)) as EffectiveMenu, etag: '"1"' };
  }
  async listMenus(): Promise<MenuSummary[]> { return [...this.menus.values()].map((m) => ({ id: m.name, name: m.name })); }
}

/** The layout of the "New layout" template (menu set to `main-menu`), two pages in it and one page without layout. */
function fixture(): { backend: RuntimeBackend; nav: Nav } {
  const session = makeSession();
  const base = makeBackend(session).backend;
  const nav = new Nav();
  const backend = Object.assign(Object.create(base) as RuntimeBackend, { navigation: nav });
  const template = layoutTemplate() as { UI: { Widgets: Array<{ Widgets: Array<{ Properties: Record<string, unknown> }> }> } };
  const menuNode = template.UI.Widgets[1]?.Widgets[0];
  if (menuNode) menuNode.Properties['Menu'] = 'main-menu';
  const layout = nav.add(view('app-shell', 'LAYOUT', template));
  nav.add(view('p1', 'PAGE', pageContent('p1'), { layoutViewId: layout.id }));
  nav.add(view('p2', 'PAGE', pageContent('p2'), { layoutViewId: layout.id }));
  nav.add(view('alone', 'PAGE', pageContent('alone')));
  nav.add(view('filled', 'PAGE', fillContent(), { layoutViewId: layout.id }));
  nav.add(view('filled-alone', 'PAGE', fillContent()));
  nav.menus.set('main-menu', { name: 'main-menu', label: 'Main', defaultItemId: 'a', items: [
    { id: 'a', label: 'One', linkType: 'VIEW', destination: 'p1' },
    { id: 'b', label: 'Two', linkType: 'VIEW', destination: 'p2' },
  ] });
  return { backend, nav };
}

async function mountHost(start: string, debug = false): Promise<OrViewHost> {
  const { backend } = fixture();
  const el = document.createElement('or-view-host') as OrViewHost;
  el.session = makeSession();
  el.backend = backend;
  el.adapter = new MemoryLocation({ view: start, params: {} });
  el.debug = debug;
  document.body.append(el);
  await until(() => (el.viewHost?.diagnostics().pageMounts ?? 0) >= 1, 4000, 'the page');
  return el;
}

const vsView = (runtime: Element | undefined): HTMLElement => {
  const v = (runtime as OrViewRuntime | undefined)?.shadowRoot?.querySelector('.stage > .vs-view');
  if (!v) throw new Error('no .vs-view');
  return v as HTMLElement;
};
const node = (runtime: Element | undefined, id: string): HTMLElement => {
  const el = (runtime as OrViewRuntime | undefined)?.viewInstance?.elementOf(id);
  if (!el) throw new Error(`no node ${id}`);
  return el as HTMLElement;
};
const pick = (style: Record<string, string>, ...names: string[]): Record<string, string | undefined> =>
  Object.fromEntries(names.map((n) => [n, style[n]]));
/** `inset: 0` as happy-dom keeps it (the shorthand, or its four longhands). */
const insetZero = (style: Record<string, string>): boolean =>
  /^0(px)?$/.test(style['inset'] ?? '') || ['top', 'right', 'bottom', 'left'].every((s) => /^0(px)?$/.test(style[s] ?? ''));

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('layout height chain in the view host (style rules; happy-dom has no layout engine)', () => {
  it('every link from or-view-host to the page fills its parent; the slot takes the rest; the page scrolls in the slot', async () => {
    const host = await mountHost('p1');
    const vh = host.viewHost;
    const layoutEl = vh?.layoutElement;
    const pageEl = vh?.pageElement;
    expect(layoutEl).toBeDefined();

    // 1. <or-view-host>: the window (the shell makes it position: fixed; inset: 0), a frame that fills it.
    const hostCss = stylesText(OrViewHost.styles);
    expect(pick(cssRule(hostCss, ':host'), 'height', 'overflow')).toEqual({ height: '100%', overflow: 'hidden' });
    expect(pick(cssRule(hostCss, '.frame'), 'position', 'inset')).toEqual({ position: 'absolute', inset: '0' });

    // 2. The layout's <or-view-runtime>: absolutely placed over the frame, its stage over the element.
    expect(layoutEl?.parentElement?.classList.contains('frame')).toBe(true);
    const layoutInline = inlineStyle(layoutEl);
    expect(layoutInline['position']).toBe('absolute');
    expect(insetZero(layoutInline)).toBe(true);
    expect(layoutEl?.fill).toBe(true);
    const runtimeCss = stylesText(OrViewRuntime.styles);
    expect(pick(cssRule(runtimeCss, ':host'), 'height', 'position')).toEqual({ height: '100%', position: 'relative' });
    expect(pick(cssRule(runtimeCss, '.stage'), 'position', 'inset', 'overflow')).toEqual({ position: 'absolute', inset: '0', overflow: 'auto' });

    // 3. The layout's .vs-view: exactly the stage's height (definite), a flex column; not "at least" and growing.
    const lv = inlineStyle(vsView(layoutEl));
    expect(pick(lv, 'display', 'flex-direction', 'height', 'min-height')).toEqual({ display: 'flex', 'flex-direction': 'column', height: '100%', 'min-height': '0' });
    expect(lv['flex-grow']).toBeUndefined();

    // 4. The root node: fills the view (flex: 1 1 0, minimum 0), does not grow with its content.
    const root = inlineStyle(node(layoutEl, 'view-root'));
    expect(pick(root, 'flex-grow', 'flex-shrink', 'flex-basis', 'min-height', 'height'))
      .toEqual({ 'flex-grow': '1', 'flex-shrink': '1', 'flex-basis': '0px', 'min-height': '0px', height: 'auto' });

    // 5. flex-container :host and inner box (root, header, body): a flex column whose box fills it.
    const flexCss = cssOf('flex-container');
    expect(pick(cssRule(flexCss, ':host'), 'display', 'flex-direction', 'height', 'min-height'))
      .toEqual({ display: 'flex', 'flex-direction': 'column', height: '100%', 'min-height': '0' });
    expect(pick(cssRule(flexCss, '.vs-flex'), 'flex', 'min-height')).toEqual({ flex: '1 1 auto', 'min-height': '0' });

    // 6. Header: its content height, not the :host percentage; it does not shrink.
    expect(pick(inlineStyle(node(layoutEl, 'header')), 'height', 'flex-shrink', 'flex-grow')).toEqual({ height: 'auto', 'flex-shrink': '0', 'flex-grow': undefined });

    // 7. Body (Grow 1): the remaining height, its content does not push it.
    expect(pick(inlineStyle(node(layoutEl, 'body')), 'flex-grow', 'flex-basis', 'min-height', 'min-width'))
      .toEqual({ 'flex-grow': '1', 'flex-basis': '0px', 'min-height': '0px', 'min-width': '0px' });

    // 8. Menu (Width 220px): fixed width; the full height of the row (:host 100% of a definite row); scrolls inside.
    const menu = inlineStyle(node(layoutEl, 'menu'));
    expect(pick(menu, 'width', 'flex-shrink', 'height')).toEqual({ width: '220px', 'flex-shrink': '0', height: undefined });
    const menuCss = cssOf('menu-nav');
    expect(pick(cssRule(menuCss, ':host'), 'height', 'min-height')).toEqual({ height: '100%', 'min-height': '0' });
    expect(pick(cssRule(menuCss, '.vs-menu'), 'height')).toEqual({ height: '100%' });

    // 9. view-slot (Grow 1): flex 1 1 0, minimum 0 both ways, the full row height; its box covers it.
    const slotEl = node(layoutEl, 'slot');
    expect(pick(inlineStyle(slotEl), 'flex-grow', 'flex-basis', 'min-height', 'min-width'))
      .toEqual({ 'flex-grow': '1', 'flex-basis': '0px', 'min-height': '0px', 'min-width': '0px' });
    const slotCss = cssOf('view-slot');
    expect(pick(cssRule(slotCss, ':host'), 'flex', 'min-height', 'min-width', 'height', 'position', 'overflow'))
      .toEqual({ flex: '1 1 0', 'min-height': '0', 'min-width': '0', height: '100%', position: 'relative', overflow: 'hidden' });
    expect(pick(cssRule(slotCss, '.vs-slot'), 'position', 'inset')).toEqual({ position: 'absolute', inset: '0' });

    // 10. The page's <or-view-runtime>: in the slot, over the slot's box; its stage scrolls (rule of step 2).
    expect(pageEl?.parentElement).toBe(slotEl);
    const pageInline = inlineStyle(pageEl);
    expect(pageInline['position']).toBe('absolute');
    expect(insetZero(pageInline)).toBe(true);
    expect((pageEl as OrViewRuntime).fill).toBe(false);

    // 11. The PAGE keeps the default page rule: its view is at least the slot's height and grows with its content.
    const pv = inlineStyle(vsView(pageEl));
    expect(pick(pv, 'min-height', 'height', 'flex-grow')).toEqual({ 'min-height': '100%', height: undefined, 'flex-grow': '1' });
    expect(pick(inlineStyle(node(pageEl, 'view-root')), 'height', 'flex-grow', 'flex-shrink', 'flex-basis'))
      .toEqual({ height: 'auto', 'flex-grow': '1', 'flex-shrink': '0', 'flex-basis': 'auto' });
    // A page child with a Height keeps it (default page rule): the page is taller than the slot and scrolls there.
    expect(pick(inlineStyle(node(pageEl, 'tall')), 'height', 'flex-shrink')).toEqual({ height: '900px', 'flex-shrink': '0' });
  });

  it('a page without a layout runs in the host frame with the default page rule (it scrolls in the window)', async () => {
    const host = await mountHost('alone');
    const pageEl = host.viewHost?.pageElement;
    expect(host.viewHost?.layoutElement).toBeUndefined();
    expect(pageEl?.parentElement?.classList.contains('frame')).toBe(true);
    expect((pageEl as OrViewRuntime).fill).toBe(false);
    expect(pick(inlineStyle(vsView(pageEl)), 'min-height', 'height')).toEqual({ 'min-height': '100%', height: undefined });
  });

  it('a page with Fill is exactly the slot\'s height: Grow takes the rest, % heights work, the body scrolls inside', async () => {
    const host = await mountHost('filled');
    const pageEl = host.viewHost?.pageElement as OrViewRuntime | undefined;
    expect(pageEl?.parentElement).toBe(node(host.viewHost?.layoutElement, 'slot'));
    // The element is not told to fill (the host does not know the page); the instance reads the root's Fill.
    expect(pageEl?.fill).toBe(false);
    expect(pageEl?.viewInstance?.fills).toBe(true);
    // The view is exactly the stage's height (the slot's), not "at least" and growing.
    const pv = inlineStyle(vsView(pageEl));
    expect(pick(pv, 'height', 'min-height', 'flex-grow')).toEqual({ height: '100%', 'min-height': '0', 'flex-grow': undefined });
    // The root fills the view and does not grow with its content.
    expect(pick(inlineStyle(node(pageEl, 'view-root')), 'flex-grow', 'flex-shrink', 'flex-basis', 'min-height', 'height'))
      .toEqual({ 'flex-grow': '1', 'flex-shrink': '1', 'flex-basis': '0px', 'min-height': '0px', height: 'auto' });
    // The header has its content height; the body (Grow 1) takes the rest and its content does not push it.
    expect(pick(inlineStyle(node(pageEl, 'label')), 'height', 'flex-shrink')).toEqual({ height: 'auto', 'flex-shrink': '0' });
    expect(pick(inlineStyle(node(pageEl, 'body')), 'flex-grow', 'flex-basis', 'min-height')).toEqual({ 'flex-grow': '1', 'flex-basis': '0px', 'min-height': '0px' });
    // The 900 px child keeps its height: the body's box (.vs-flex, overflow auto) scrolls, not the page.
    expect(pick(inlineStyle(node(pageEl, 'tall')), 'height', 'flex-shrink')).toEqual({ height: '900px', 'flex-shrink': '0' });
    expect(cssRule(cssOf('flex-container'), '.vs-flex')['overflow']).toBe('auto');
    // A percentage height resolves against a definite parent now.
    expect(inlineStyle(node(pageEl, 'half'))['height']).toBe('50%');
  });

  it('a page with Fill without a layout fills the host frame (the window)', async () => {
    const host = await mountHost('filled-alone');
    const pageEl = host.viewHost?.pageElement as OrViewRuntime | undefined;
    expect(pageEl?.parentElement?.classList.contains('frame')).toBe(true);
    expect(insetZero(inlineStyle(pageEl))).toBe(true);
    expect(pageEl?.viewInstance?.fills).toBe(true);
    expect(pick(inlineStyle(vsView(pageEl)), 'height', 'min-height')).toEqual({ height: '100%', 'min-height': '0' });
  });

  it('Fill switched on and off in place (the builder) lays the tree out again', async () => {
    const host = await mountHost('alone');
    const inst = (host.viewHost?.pageElement as OrViewRuntime | undefined)?.viewInstance;
    if (!inst) throw new Error('no instance');
    expect(inst.fills).toBe(false);
    const content = pageContent('alone') as { UI: { Properties: Record<string, unknown> } };
    content.UI.Properties['Fill'] = true;
    await inst.update(content);
    expect(inst.fills).toBe(true);
    expect(inlineStyle(node(host.viewHost?.pageElement, 'view-root'))['flex-basis']).toBe('0px');
    expect(inlineStyle(node(host.viewHost?.pageElement, 'label'))['height']).toBe('auto');
    delete content.UI.Properties['Fill'];
    await inst.update(content);
    expect(inst.fills).toBe(false);
    expect(pick(inlineStyle(vsView(host.viewHost?.pageElement)), 'min-height', 'height')).toEqual({ 'min-height': '100%', height: undefined });
    expect(inlineStyle(node(host.viewHost?.pageElement, 'view-root'))['flex-basis']).toBe('auto');
    // Fill is reserved: the widget never sees it as a property.
    expect(inst.valueOf('UI', 'view-root', 'Fill') ?? null).toBeNull();
  });

  it('the vertical menu: the list scrolls below the collapse button, which never shrinks over the first item', () => {
    const menuCss = cssOf('menu-nav');
    expect(pick(cssRule(menuCss, '.vs-menu[data-orientation="vertical"]'), 'display', 'flex-direction', 'overflow'))
      .toEqual({ display: 'flex', 'flex-direction': 'column', overflow: 'hidden' });
    expect(pick(cssRule(menuCss, '.vs-menu[data-orientation="vertical"] > .vs-menu__list'), 'flex', 'min-height', 'overflow'))
      .toEqual({ flex: '1 1 auto', 'min-height': '0', overflow: 'auto' });
    expect(cssRule(menuCss, '.vs-menu__collapse')['flex']).toBe('none');
  });
});

describe('built-in boxes', () => {
  it('data-table: the scroller is positioned, so the hidden cell texts stay inside it (no phantom scroll range)', () => {
    const tableCss = cssOf('data-table');
    expect(cssRule(tableCss, '.vs-table__scroll')['position']).toBe('relative');
    expect(pick(cssRule(tableCss, '.vs-table__sr'), 'position', 'width', 'height', 'overflow'))
      .toEqual({ position: 'absolute', width: '1px', height: '1px', overflow: 'hidden' });
    expect(cssRule(cssOf('text-input'), '.vs-field')['position']).toBe('relative');
  });

  it('button: natural height in a flex row (not stretched); an inline Height still fills the button', () => {
    const buttonCss = cssOf('button');
    expect(pick(cssRule(buttonCss, ':host'), 'height', 'width')).toEqual({ height: 'fit-content', width: '100%' });
    expect(pick(cssRule(buttonCss, '.vs-button'), 'height', 'min-height')).toEqual({ height: '100%', 'min-height': '32px' });
    // The inputs have the same control height and no height of their own (their label sits above).
    for (const w of ['text-input', 'locale-select', 'theme-select']) expect(cssRule(cssOf(w), ':host')['height']).toBeUndefined();
    expect(cssRule(cssOf('text-input'), '.vs-field__input')['min-height']).toBe('32px');
    expect(cssRule(cssOf('locale-select'), '.vs-field__select')['min-height']).toBe('32px');
  });
});

describe('applyLayout fill mode (a layout fills its host)', () => {
  it('root: flex 1 1 0 with minimum 0 instead of growing with the content; an explicit Height is kept', () => {
    expect(rootLayoutStyle({}, true)).toEqual({
      height: 'auto', 'box-sizing': 'border-box', 'flex-grow': '1', 'flex-shrink': '1', 'flex-basis': '0px', 'min-height': '0px', 'min-width': '0px',
    });
    expect(rootLayoutStyle({ Height: 600 }, true)).toMatchObject({ height: '600px', 'flex-grow': '0', 'flex-shrink': '0' });
    // Pages: unchanged.
    expect(rootLayoutStyle({})).toMatchObject({ height: 'auto', 'flex-grow': '1', 'flex-shrink': '0', 'flex-basis': 'auto' });
  });

  it('flex children: no size and no Grow is the content size; Grow takes the rest; explicit sizes as before', () => {
    expect(layoutStyle({}, 'flex', undefined, 'column', true)).toEqual({ height: 'auto', 'flex-shrink': '0' });
    expect(layoutStyle({}, 'flex', undefined, 'row', true)).toEqual({ width: 'auto', 'flex-shrink': '0' });
    expect(layoutStyle({ FlexGrow: 1 }, 'flex', undefined, 'row', true))
      .toEqual({ 'flex-grow': '1', 'flex-basis': '0px', 'min-width': '0px', 'min-height': '0px' });
    expect(layoutStyle({ FlexGrow: 2, FlexShrink: 1 }, 'flex', undefined, 'column', true)).toMatchObject({ 'flex-grow': '2', 'flex-shrink': '1', 'flex-basis': '0px' });
    expect(layoutStyle({ Width: '220px' }, 'flex', undefined, 'row', true)).toEqual({ width: '220px', 'box-sizing': 'border-box', 'flex-shrink': '0' });
    expect(layoutStyle({ Height: 40, FlexGrow: 1 }, 'flex', undefined, 'column', true)).toEqual({ height: '40px', 'box-sizing': 'border-box', 'flex-grow': '1', 'flex-shrink': '0' });
    expect(layoutStyle({ FlexShrink: 1 }, 'flex', undefined, 'column', true)).toEqual({ height: 'auto', 'flex-shrink': '1' });
    // Not in a flex parent, and pages: unchanged.
    expect(layoutStyle({}, 'grid', undefined, 'column', true)).toEqual({});
    expect(layoutStyle({ FlexGrow: 1 }, 'flex')).toEqual({ 'flex-grow': '1' });
  });
});

describe('the header of a layout spans the layout\'s width', () => {
  it('a container child without Width in a vertical flow gets no inline width: the :host 100 % of the built-ins stretches it', () => {
    for (const fill of [false, true]) {
      for (const layout of [{}, { FlexGrow: 1 }, { Height: 60 }, { FlexShrink: 1 }]) {
        const s = layoutStyle(layout, 'flex', undefined, 'column', fill);
        expect(s['width'], JSON.stringify({ layout, fill })).toBeUndefined();
        expect(s['align-self']).toBeUndefined();
      }
    }
    for (const widget of ['flex-container', 'grid-container', 'absolute-container', 'value-display', 'menu-nav', 'view-slot']) {
      expect(cssRule(cssOf(widget), ':host')['width'], widget).toBe('100%');
    }
    // Unchanged: a set Width, and a horizontal flow (its child without Width or FlexGrow takes its content width).
    expect(layoutStyle({ Width: 300 }, 'flex', undefined, 'column', true)['width']).toBe('300px');
    expect(layoutStyle({}, 'flex', undefined, 'row', true)['width']).toBe('auto');
  });

  it('the template\'s title grows in the header row, so the header bar is as wide as the layout', async () => {
    const template = layoutTemplate() as { UI: { Widgets: Array<{ Properties: Record<string, unknown>; Widgets: Array<{ Properties: Record<string, unknown> }> }> } };
    const header = template.UI.Widgets[0];
    expect(header?.Properties).toMatchObject({ Id: 'header', Direction: 'row' });
    expect(header?.Properties['Width']).toBeUndefined();
    expect(header?.Widgets[0]?.Properties).toMatchObject({ Id: 'title', FlexGrow: 1 });

    const host = await mountHost('p1');
    const layoutEl = host.viewHost?.layoutElement;
    // The header in the root column: no width of its own (the :host 100 % applies), its content height.
    expect(pick(inlineStyle(node(layoutEl, 'header')), 'width', 'height', 'align-self')).toEqual({ width: undefined, height: 'auto', 'align-self': undefined });
    // The title in the header row takes the remaining width instead of its content width.
    expect(pick(inlineStyle(node(layoutEl, 'title')), 'width', 'flex-grow', 'flex-basis', 'min-width'))
      .toEqual({ width: undefined, 'flex-grow': '1', 'flex-basis': '0px', 'min-width': '0px' });
  });
});

describe('one diagnostics panel with ?debug=1 (the host\'s)', () => {
  it('shows the host panel with a section for the layout and one for the page; no runtime element shows its own', async () => {
    const host = await mountHost('p1', true);
    await until(() => !!host.shadowRoot?.querySelector('details[data-instance="page"]'), 3000, 'the page section');
    await until(() => !!host.shadowRoot?.querySelector('details[data-instance="page"] [data-validator]')?.textContent?.includes('error'), 4000, 'the validator');
    const sr = host.shadowRoot as ShadowRoot;
    expect(sr.querySelectorAll('details.host-debug')).toHaveLength(1);
    expect([...sr.querySelectorAll('details.host-debug > details')].map((d) => d.getAttribute('data-instance'))).toEqual(['host', 'layout', 'page']);
    expect(sr.querySelector('details[data-instance="layout"] summary')?.textContent).toContain('app-shell');
    expect(sr.querySelector('details[data-instance="page"] summary')?.textContent).toContain('p1');
    // The sections carry what the single-view panel shows (widgets, bindings, validator, ...).
    const page = sr.querySelector('details[data-instance="page"]') as HTMLElement;
    expect([...page.querySelectorAll('dt')].map((d) => d.textContent)).toEqual(expect.arrayContaining(['view', 'validator', 'widgets', 'bindings', 'sources', 'missing parameters']));
    // No second panel inside the layout or the page.
    const layoutEl = host.viewHost?.layoutElement as OrViewRuntime;
    const pageEl = host.viewHost?.pageElement as OrViewRuntime;
    expect(layoutEl.shadowRoot?.querySelector('details.debug')).toBeNull();
    expect(pageEl.shadowRoot?.querySelector('details.debug')).toBeNull();
    expect(pageEl.debug).toBe(false);
    host.remove();
    await tick();
  });

  it('a view running alone in <or-view-runtime debug> keeps its own panel', async () => {
    const { backend } = fixture();
    const el = document.createElement('or-view-runtime') as OrViewRuntime;
    el.session = makeSession();
    el.backend = backend;
    el.definition = { content: pageContent('x'), parameters: {}, id: 'x', name: 'x' };
    el.view = 'x';
    el.debug = true;
    document.body.append(el);
    await until(() => !!el.viewInstance, 4000, 'the view');
    await el.updateComplete;
    expect(el.shadowRoot?.querySelectorAll('details.debug')).toHaveLength(1);
    expect(el.shadowRoot?.querySelector('details.debug dt')?.textContent).toBe('view');
  });
});
