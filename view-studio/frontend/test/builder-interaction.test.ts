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
 * Builder defects found in the browser: text boxes that keep their focus while the user types, "Load fields"
 * for an asset attributes source fed by an asset query, the one selection (widgets or a data source), the Escape
 * rule of dialogs, the Explorer's indicators, wheel over form fields, the announcement after adding a widget and
 * the property order of the widget module. Same fakes as view-builder.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrViewBuilder } from '../src/builder/view-builder.js';
import type { Rect } from '../src/builder/geometry.js';
import type { WidgetNode } from '../src/builder/model/index.js';
import { hasOwnPopup } from '../src/ui/a11y.js';
import { FakeViews, drag, makeBackend, makeSession, rect, tick, until } from './builder-fakes.js';

/** Enter (or another key) on a palette entry, as the browser sends it: a cancelable keydown. */
function press(el: Element, key = 'Enter'): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true });
  el.dispatchEvent(e);
  return e;
}

vi.mock('../src/editor/monaco-setup.js', () => {
  throw new Error('Monaco is not loaded in unit tests');
});

await import('../src/view-studio.js');
await import('../src/builder/view-builder.js');

const SCROLLER = rect(300, 50, 900, 600);

function installLayout(b: OrViewBuilder): void {
  const boxes = (): Map<string, Rect> => {
    const out = new Map<string, Rect>();
    const walk = (n: WidgetNode, r: Rect): void => {
      out.set(n.Properties.Id, r);
      n.Widgets.forEach((c, i) => walk(c, rect(r.left + 8, r.top + 8 + i * 110, r.width - 16, 100)));
    };
    if (b.document) walk(b.document.root, rect(324, 74, 852, 2300));
    return out;
  };
  b.rectOf = (el: Element): Rect => {
    if (el.classList.contains('scroller') || el.classList.contains('sizer')) return SCROLLER;
    if (el === b) return rect(0, 47, 1568, 541);
    const node = b.canvasInstance?.nodes().find((n) => n.element === el);
    return (node && boxes().get(node.id)) ?? rect(0, 0, 0, 0);
  };
}

const q = <T extends Element = HTMLElement>(b: OrViewBuilder, selector: string): T => {
  const el = b.renderRoot.querySelector<T>(selector);
  if (!el) throw new Error(`no ${selector}`);
  return el;
};
const all = (b: OrViewBuilder, selector: string): HTMLElement[] => [...b.renderRoot.querySelectorAll<HTMLElement>(selector)];
const byText = (b: OrViewBuilder, selector: string, text: string): HTMLElement => {
  const el = all(b, selector).find((e) => (e.textContent ?? '').replace(/\s+/g, ' ').includes(text));
  if (!el) throw new Error(`no ${selector} with "${text}" (have: ${all(b, selector).map((e) => e.textContent?.trim()).join(' | ')})`);
  return el;
};

async function settle(b: OrViewBuilder): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await tick(2);
    await b.whenCanvasIdle();
  }
}

/** The focused element, through shadow roots. */
function deepActive(): Element | null {
  let a: Element | null = document.activeElement;
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  return a;
}

/**
 * Types `text` key by key the way a browser does (value grows, one input event per key) and checks after every
 * key, once the builder has rendered, that the same element still has the focus and holds the text so far.
 */
async function typeInto(b: OrViewBuilder, find: () => HTMLInputElement | HTMLTextAreaElement, text: string): Promise<void> {
  const el = find();
  el.focus();
  await settle(b);
  expect(deepActive(), 'focus before typing').toBe(el);
  for (let i = 0; i < text.length; i++) {
    const now = find();
    expect(now, `the same element after ${i} keys`).toBe(el);
    now.dispatchEvent(new KeyboardEvent('keydown', { key: text[i], bubbles: true, composed: true }));
    now.value += text[i];
    now.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    await settle(b);
    expect(find().value, `value after ${i + 1} keys`).toBe(text.slice(0, i + 1));
    expect(deepActive(), `focus after ${i + 1} keys`).toBe(el);
  }
}

const TEN = 'abcdefghij';

/** A view: Machines (asset query) feeds a table, its selected row's id is the asset of Attrs (asset attributes). */
function content(): unknown {
  return {
    schemaVersion: 1,
    UI: { Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' }, Widgets: [
      { Properties: { Id: 'data-table-1', Type: 'data-table', Area: 'UI', Height: 200 }, Widgets: [] },
      { Properties: { Id: 'value-display-1', Type: 'value-display', Area: 'UI' }, Widgets: [] },
      { Properties: { Id: 'button-1', Type: 'button', Area: 'UI' }, Widgets: [] },
    ] },
    Data: {
      Machines: { Id: 'Machines', SourceType: 'ASSET_QUERY', Config: {}, AutoLoad: true, LiveWebSocket: false, RefreshIntervalSec: 0, Parameters: {} },
      Attrs: { Id: 'Attrs', SourceType: 'ASSET_ATTRIBUTES', Config: {}, AutoLoad: true, LiveWebSocket: false, RefreshIntervalSec: 0, Parameters: {} },
    },
    DataBindings: [
      { Id: 'b-1', SourceArea: 'Data', SourceId: 'Machines', SourceProperty: 'rows', SourceBaseType: 'DATATABLE',
        TargetArea: 'UI', TargetId: 'data-table-1', TargetProperty: 'Data', TargetBaseType: 'DATATABLE' },
      { Id: 'b-2', SourceArea: 'UI', SourceId: 'data-table-1', SourceProperty: 'SelectedRow.id', SourceBaseType: 'ANY',
        TargetArea: 'Data', TargetId: 'Attrs', TargetProperty: 'Parameters.assetId', TargetBaseType: 'STRING' },
    ],
    Events: [
      { Id: 'e-1', TriggerArea: 'UI', TriggerId: 'button-1', TriggerEvent: 'Clicked', HandlerArea: 'Data', HandlerId: 'Machines', HandlerService: 'Execute' },
    ],
  };
}

async function openBuilder(c: unknown = content()): Promise<{ b: OrViewBuilder; server: ReturnType<typeof makeBackend>['server'] }> {
  const views = new FakeViews();
  const meta = views.add('machines', 'Machines', c);
  const session = makeSession();
  const { backend, server } = makeBackend(session);
  const b = document.createElement('or-view-builder') as OrViewBuilder;
  b.session = session;
  b.api = views.api;
  b.backend = backend;
  installLayout(b);
  b.view = meta.id;
  document.body.append(b);
  await until(() => !!b.canvasInstance, 4000, 'the canvas');
  await settle(b);
  return { b, server };
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('View Builder interaction', () => {
  it('keeps the focus and every key in the text boxes of popovers, dialogs and panels', { timeout: 30000 }, async () => {
    const { b } = await openBuilder();

    // Bind popover, "Another field": the targets stay listed (disabled) while the name is typed.
    b.openPopover({ kind: 'value', area: 'Data', id: 'Attrs', property: 'values', baseType: 'JSON', label: 'Attrs.values' },
      { kind: 'widget', id: 'value-display-1' }, { x: 600, y: 300 });
    await settle(b);
    await typeInto(b, () => q<HTMLInputElement>(b, '.popover #pop-field'), TEN);
    expect(b.bindPopover?.custom).toBe(TEN);
    const targets = all(b, '.popover .opt');
    expect(targets.length).toBeGreaterThan(0);
    expect(targets.every((o) => !o.hasAttribute('disabled'))).toBe(true);
    // Enter moves the focus to the first target.
    q(b, '.popover #pop-field').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
    await settle(b);
    expect(deepActive()).toBe(all(b, '.popover .opt')[0]);
    // An invalid name: targets listed but disabled.
    const field = q<HTMLInputElement>(b, '.popover #pop-field');
    field.value = 'a b';
    field.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    await settle(b);
    expect(all(b, '.popover .opt').length).toBe(targets.length);
    expect(all(b, '.popover .opt').every((o) => o.hasAttribute('disabled'))).toBe(true);
    b.bindPopover = undefined;
    await settle(b);

    // Configure bindings dialog: "Another field" of the same choices.
    b.select([]);
    b.configureBindings({ area: 'Data', id: 'Attrs', property: 'values' });
    await settle(b);
    await typeInto(b, () => q<HTMLInputElement>(b, 'dialog #bd-field'), TEN);
    q(b, 'dialog #bd-field').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
    await settle(b);
    expect(deepActive()).toBe(q(b, 'dialog #bd-tgt'));
    b.cancelDialog();
    await settle(b);

    // Property form (Label of the value display), rename in the explorer, palette search, new data source key.
    b.select(['value-display-1']);
    b.rightTab = 'properties';
    await settle(b);
    const label = (): HTMLInputElement => {
      const l = all(b, '.form label').find((x) => x.textContent?.trim().startsWith('Label'));
      const id = l?.getAttribute('for');
      return (id ? b.renderRoot.querySelector(`#${CSS.escape(id)}`) : l?.parentElement?.querySelector('input')) as HTMLInputElement;
    };
    await typeInto(b, label, TEN);

    b.rightTab = 'data';
    await settle(b);
    await typeInto(b, () => q<HTMLInputElement>(b, '#new-source-key'), TEN);

    b.leftTab = 'widgets';
    await settle(b);
    const search = b.renderRoot.querySelector<HTMLInputElement>('#lt-panel input[type=search], #lt-panel input[type=text]');
    if (search) await typeInto(b, () => q<HTMLInputElement>(b, '#lt-panel input[type=search], #lt-panel input[type=text]'), TEN);

    // Parameters dialog: every text box in it.
    b.openParameters();
    await settle(b);
    {
      const add = all(b, 'dialog button').find((x) => /add/i.test(x.textContent ?? ''));
      add?.click();
      await settle(b);
      const boxes = all(b, 'dialog input[type=text], dialog input:not([type]), dialog textarea').length;
      for (let i = 0; i < boxes; i++) {
        await typeInto(b, () => all(b, 'dialog input[type=text], dialog input:not([type]), dialog textarea')[i] as HTMLInputElement, TEN);
      }
    }
  });

  it('offers known fields without Test: "Load fields" reads the first asset of the feeding query', async () => {
    const { b, server } = await openBuilder();
    expect(b.loadableSource({ kind: 'value', area: 'Data', id: 'Attrs', property: 'values', baseType: 'JSON', label: '' })).toBe('Attrs');
    b.openPopover({ kind: 'value', area: 'Data', id: 'Attrs', property: 'values', baseType: 'JSON', label: 'Attrs.values' },
      { kind: 'widget', id: 'value-display-1' }, { x: 600, y: 300 });
    await settle(b);
    expect(q(b, '.popover').textContent).toContain('Load fields');
    byText(b, '.popover button', 'Load fields').click();
    await until(() => b.fieldLoads['Attrs']?.state === 'done', 3000, 'the fields');
    await settle(b);
    // One query (limit 1) and one asset read.
    expect(server.callsTo('POST', /asset\/query/)).toHaveLength(1);
    expect(server.callsTo('GET', /asset\/a1$/)).toHaveLength(1);
    const option = byText(b, '.popover label.radio', '. temperature');
    expect(option.querySelector('.bt')?.textContent).toBe('NUMBER');
    expect(q(b, '.popover').textContent).toContain('1 attribute(s) of Press');

    // The Configure bindings dialog offers the same choices (cached: no further request).
    b.bindPopover = undefined;
    b.configureBindings({ area: 'Data', id: 'Attrs', property: 'values' });
    await settle(b);
    expect(byText(b, 'dialog fieldset.use label.radio', '. temperature')).toBeDefined();
    expect(server.callsTo('GET', /asset\/a1$/)).toHaveLength(1);
  });

  it('ASSET_QUERY: "Live updates" under Behaviour, on when Config.live is absent; unticking writes live: false', async () => {
    const { b } = await openBuilder();
    b.rightTab = 'data';
    await settle(b);
    b.toggleDataCard('Machines');
    await settle(b);
    const box = q<HTMLInputElement>(b, '#lq-Machines');
    expect(box.checked).toBe(true);
    expect(q(b, `#${box.getAttribute('aria-describedby') ?? ''}`).textContent).toContain('500 assets');
    // Not among the query fields of the configuration.
    expect(b.renderRoot.querySelector('#cfg-Machines-live')).toBeNull();
    expect(b.document?.content.Data['Machines']?.Config).toEqual({});
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    await settle(b);
    expect(b.document?.content.Data['Machines']?.Config).toEqual({ live: false });
    expect(q<HTMLInputElement>(b, '#lq-Machines').checked).toBe(false);
    expect(b.validateNow().filter((p) => p.dataKey === 'Machines' && p.severity === 'error')).toEqual([]);
    // ASSET_ATTRIBUTES keeps its own switch (LiveWebSocket).
    b.toggleDataCard('Attrs');
    await settle(b);
    expect(b.renderRoot.querySelector('#lq-Attrs')).toBeNull();
    expect(b.renderRoot.querySelector('#lw-Attrs')).not.toBeNull();
  });

  it('has one selection: a widget or a data source; the bindings dialog says what it lists', async () => {
    const { b } = await openBuilder();
    b.select(['button-1']);
    await settle(b);
    b.selectData('Machines');
    await settle(b);
    expect(b.selection).toEqual([]);
    expect(b.selectedData).toBe('Machines');
    b.select(['value-display-1']);
    await settle(b);
    expect(b.selectedData).toBeUndefined();
    // Opening a card selects its data source; closing it leaves the selection alone.
    b.rightTab = 'data';
    await settle(b);
    b.toggleDataCard('Attrs');
    await settle(b);
    expect(b.expandedData.has('Attrs')).toBe(true);
    expect([b.selection, b.selectedData]).toEqual([[], 'Attrs']);
    expect(q(b, '[data-drop-data="Attrs"].card').classList.contains('selected')).toBe(true);
    b.toggleDataCard('Attrs');
    await settle(b);
    expect([b.expandedData.has('Attrs'), b.selectedData]).toEqual([false, 'Attrs']);
    b.select(['value-display-1']);
    await settle(b);

    b.configureBindings();
    await settle(b);
    expect(q(b, 'dialog header').textContent).toBe('Configure bindings: Value Display');
    b.cancelDialog();
    b.selectData('Machines');
    b.configureBindings();
    await settle(b);
    expect(q(b, 'dialog header').textContent).toBe('Configure bindings: data source Machines');
  });

  it('Escape on an open drop-down belongs to it; a second Escape or Escape elsewhere closes the dialog', async () => {
    const { b } = await openBuilder();
    // The parameters dialog has a drop-down (the type of a parameter).
    b.openParameters();
    await settle(b);
    all(b, 'dialog button').find((x) => /add/i.test(x.textContent ?? ''))?.click();
    await settle(b);
    const select = all(b, 'dialog select').find((s) => hasOwnPopup(s));
    expect(select, 'a drop-down in the dialog').toBeDefined();
    if (select) {
      select.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
      await settle(b);
      expect(b.dialog).toBeDefined();
      select.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
      await settle(b);
      expect(b.dialog).toBeUndefined();
    }
    b.configureBindings();
    await settle(b);
    expect(hasOwnPopup(q(b, 'dialog #bd-src')), 'a list box').toBe(false);
    // The browser's own cancel of the modal dialog is suppressed (only the rule decides).
    const cancel = new Event('cancel', { cancelable: true });
    q(b, 'dialog').dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    q(b, 'dialog #bd-src').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    await settle(b);
    expect(b.dialog).toBeUndefined();
  });

  it('marks incoming bindings, use as a source and event links apart in the Explorer', async () => {
    const { b } = await openBuilder();
    b.leftTab = 'explorer';
    await settle(b);
    const row = (id: string): HTMLElement | undefined => b.renderRoot.querySelector<HTMLElement>(`.tree-row[data-tree-id="${id}"]`) ?? undefined;
    const table = row('data-table-1');
    const button = row('button-1');
    expect(table, 'the table row').toBeDefined();
    const kinds = (r: HTMLElement | undefined): string[] => [...(r?.querySelectorAll<HTMLElement>('.tbadge .ind') ?? [])].map((e) => e.dataset['indicator'] ?? '');
    expect(kinds(table)).toEqual(['bound', 'source']);
    expect(kinds(button)).toEqual(['events']);
    for (const e of table?.querySelectorAll<HTMLElement>('.tbadge .ind') ?? []) {
      expect(e.getAttribute('title')).toBeTruthy();
      expect(e.getAttribute('aria-label')).toBe(e.getAttribute('title'));
    }
    expect(table?.closest('[role=treeitem]')?.getAttribute('aria-label')).toBe('data-table-1, Data Table, Gets a value from a binding, Is the source of a binding');
    expect(kinds(row('value-display-1'))).toEqual([]);
  });

  it('scrolls the side panel on wheel over a number field or drop-down and leaves the value alone', async () => {
    const { b } = await openBuilder();
    b.select(['data-table-1']);
    b.rightTab = 'properties';
    await settle(b);
    const panel = q(b, '#rt-panel');
    const number = b.renderRoot.querySelector<HTMLInputElement>('#rt-panel input[type=number]');
    expect(number).not.toBeNull();
    if (!number) return;
    const before = number.value;
    const wheel = new WheelEvent('wheel', { deltaY: 120, bubbles: true, composed: true, cancelable: true });
    number.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(true);
    expect(panel.scrollTop).toBe(120);
    expect(number.value).toBe(before);
    // Elsewhere the browser scrolls as usual.
    const plain = new WheelEvent('wheel', { deltaY: 40, bubbles: true, composed: true, cancelable: true });
    panel.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);
  });

  it('announces an added widget with display names and scrolls it into view', async () => {
    const { b } = await openBuilder();
    b.select([b.rootId]);
    b.leftTab = 'widgets';
    await settle(b);
    press(q(b, '[data-palette="data-table"]'));
    await settle(b);
    await until(() => /Data Table added to the page\./.test(q(b, '.live').textContent ?? ''), 2000, 'the announcement');
    // The new (fourth) widget is at top 74 + 8 + 3 * 110 = 412, bottom 512, inside the 600 px canvas: no scroll.
    expect((b.scroller as HTMLElement).scrollTop).toBe(0);
    // The sixth is at 632..732, below the canvas (50..650): the canvas scrolls it into view (16 px margin).
    press(q(b, '[data-palette="button"]'));
    await settle(b);
    expect((b.scroller as HTMLElement).scrollTop).toBe(0);
    press(q(b, '[data-palette="button"]'), ' ');
    await settle(b);
    await until(() => (b.scroller as HTMLElement).scrollTop > 0, 2000, 'the scroll');
    expect((b.scroller as HTMLElement).scrollTop).toBe(732 + 16 - 650);
    expect(b.selection).toEqual(['button-3']);
  });

  it('palette: a mouse click only selects the entry and shows what it is; it never adds a widget', async () => {
    const { b } = await openBuilder();
    b.select([b.rootId]);
    b.leftTab = 'widgets';
    await settle(b);
    const before = JSON.stringify(b.document?.content);
    const item = q(b, '[data-palette="data-table"]');
    item.click();
    item.click();
    await settle(b);
    expect(JSON.stringify(b.document?.content)).toBe(before);
    expect(b.paletteSelected).toBe('data-table');
    expect(q(b, '[data-palette="data-table"]').getAttribute('aria-pressed')).toBe('true');
    expect(q(b, '#palette-info').textContent).toContain('Data Table');
    expect(q(b, '[data-palette="data-table"]').getAttribute('aria-describedby')).toBe('palette-info');
    // Other keys do nothing; Tab, arrows and letters are not "add".
    expect(press(q(b, '[data-palette="data-table"]'), 'a').defaultPrevented).toBe(false);
    expect(JSON.stringify(b.document?.content)).toBe(before);
  });

  it('palette: Enter and Space on the focused entry add to the selected container (from keydown, default prevented)', async () => {
    const { b } = await openBuilder();
    b.select([b.rootId]);
    b.leftTab = 'widgets';
    await settle(b);
    const count = (): number => b.document?.root.Widgets.length ?? 0;
    const n = count();
    const enter = press(q(b, '[data-palette="button"]'));
    expect(enter.defaultPrevented).toBe(true);
    await settle(b);
    expect(count()).toBe(n + 1);
    // The click a browser derives from Enter on a button would only select: the default is prevented above, and a
    // click on its own adds nothing.
    q(b, '[data-palette="button"]').click();
    await settle(b);
    expect(count()).toBe(n + 1);
    b.select([b.rootId]);
    await settle(b);
    const space = press(q(b, '[data-palette="value-display"]'), ' ');
    expect(space.defaultPrevented).toBe(true);
    await settle(b);
    expect(count()).toBe(n + 2);
    // A held key repeats keydown: only the first adds.
    b.select([b.rootId]);
    await settle(b);
    q(b, '[data-palette="button"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, composed: true, cancelable: true }));
    await settle(b);
    expect(count()).toBe(n + 2);
  });

  it('palette: a drag onto the canvas adds the widget, and the click that ends the drag adds nothing more', async () => {
    const { b } = await openBuilder();
    b.leftTab = 'widgets';
    await settle(b);
    const n = b.document?.root.Widgets.length ?? 0;
    const item = q(b, '[data-palette="button"]');
    drag(item, { x: 100, y: 100 }, { x: 600, y: 300 });
    item.click();
    await settle(b);
    expect(b.document?.root.Widgets.length).toBe(n + 1);
  });

  it('orders the property form like the widget module\'s manifest, not alphabetically', async () => {
    const { b } = await openBuilder();
    const manifest = (b.catalog.widgets as ReadonlyMap<string, { properties: Record<string, unknown> }>).get('value-display');
    const names = Object.keys(manifest?.properties ?? {});
    const raw = Object.values(import.meta.glob<string>('../../backend/src/main/resources/builtin/value-display/manifest.json',
      { query: '?raw', import: 'default', eager: true }))[0] ?? '{}';
    // The block in widget.js has the order of manifest.json (checked by manifest_block.mjs and the built-ins test).
    const order = Object.keys((JSON.parse(raw) as { properties: Record<string, unknown> }).properties);
    expect(order.slice(0, 3)).toEqual(['Label', 'Value', 'Unit']);
    expect(names).toEqual(order);
  });
});
