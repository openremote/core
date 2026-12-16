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
 * `<or-view-builder>` through its public methods, its panels and synthetic pointer events, against an in-memory
 * views API and the real runtime with the shipped built-in widgets. The canvas gets a fake layout (happy-dom has
 * none): every node is a box stacked inside its parent.
 *
 * The main test builds the acceptance view of docs/views.md without writing JSON: ASSET_QUERY to a data
 * table, the selected row's id to the live ASSET_ATTRIBUTES source, live values to a value display and a chart,
 * a text input and a button writing an attribute.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrViewBuilder } from '../src/builder/view-builder.js';
import type { Rect } from '../src/builder/geometry.js';
import type { WidgetNode } from '../src/builder/model/index.js';
import type { Session } from '../src/core/session.js';
import { FakeViews, makeBackend, makeSession, rect, drag, pointerDown, pointerUp, tick, until } from './builder-fakes.js';
import { builderStyles } from '../src/builder/builder-styles.js';
import { cssRule } from './css-rules.js';

vi.mock('../src/editor/monaco-setup.js', () => {
  throw new Error('Monaco is not loaded in unit tests');
});

await import('../src/view-studio.js');
// A lazily loaded chunk in the bundle (src/lazy.ts): loaded here up front.
await import('../src/builder/view-builder.js');

const SCROLLER = rect(300, 50, 900, 2400);
const ROOT_BOX = rect(324, 74, 852, 2300);

/** Fake layout: the root fills the canvas, children are 100 px boxes stacked inside their parent. */
function installLayout(b: OrViewBuilder): Map<Element, Rect> {
  const fixed = new Map<Element, Rect>();
  const boxes = (): Map<string, Rect> => {
    const out = new Map<string, Rect>();
    const walk = (n: WidgetNode, r: Rect): void => {
      out.set(n.Properties.Id, r);
      n.Widgets.forEach((c, i) => walk(c, rect(r.left + 8, r.top + 8 + i * 110, r.width - 16, 100)));
    };
    if (b.document) walk(b.document.root, ROOT_BOX);
    return out;
  };
  b.rectOf = (el: Element): Rect => {
    const f = fixed.get(el);
    if (f) return f;
    if (el.classList.contains('scroller') || el.classList.contains('sizer')) return SCROLLER;
    const node = b.canvasInstance?.nodes().find((n) => n.element === el);
    return (node && boxes().get(node.id)) ?? rect(0, 0, 0, 0);
  };
  return fixed;
}

function centre(b: OrViewBuilder, id: string): { x: number; y: number } {
  const el = b.canvasInstance?.elementOf(id) as Element;
  const r = b.rectOf(el);
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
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

function setValue(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string, event = 'change'): void {
  el.value = value;
  el.dispatchEvent(new Event(event, { bubbles: true, composed: true }));
}

async function openBuilder(views: FakeViews, id: string, session: Session = makeSession()): Promise<{ b: OrViewBuilder; fixed: Map<Element, Rect>; server: ReturnType<typeof makeBackend>['server'] }> {
  const { backend, server } = makeBackend(session);
  const b = document.createElement('or-view-builder') as OrViewBuilder;
  b.session = session;
  b.api = views.api;
  b.backend = backend;
  const fixed = installLayout(b);
  b.view = id;
  document.body.append(b);
  await until(() => !!b.canvasInstance, 4000, 'the canvas');
  await settle(b);
  return { b, fixed, server };
}

const content = (b: OrViewBuilder): string => JSON.stringify(b.document?.content);
const errors = (b: OrViewBuilder): string[] => b.validateNow().filter((p) => p.severity === 'error').map((p) => `${p.rule}: ${p.message}`);

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('View Builder', () => {
  it('builds an acceptance view without JSON, saves it, reloads it unchanged, publishes it', async () => {
    const views = new FakeViews();
    const meta = views.add('machines', 'Machines');
    const { b, fixed, server } = await openBuilder(views, meta.id);
    const shadow = (id: string): ShadowRoot => b.canvasInstance?.elementOf(id)?.shadowRoot as ShadowRoot;

    // Empty canvas: the drop hint and the first run card.
    expect(all(b, '.ov.empty').map((e) => e.textContent)).toEqual(['Drag a widget from the Widgets panel here']);
    expect(q(b, '.hint-card').textContent).toContain('Build your view');

    // 1. Data tab, "Add data source": Machines, an asset query; Test runs it with the user's session.
    b.rightTab = 'data';
    await settle(b);
    setValue(q<HTMLInputElement>(b, '#new-source-key'), 'Machines', 'input');
    setValue(q<HTMLSelectElement>(b, '#new-source-type'), 'ASSET_QUERY');
    q(b, 'form[aria-label="Add data source"]').dispatchEvent(new Event('submit', { cancelable: true }));
    await settle(b);
    expect(Object.keys(b.document?.content.Data ?? {})).toEqual(['Machines']);
    expect(b.document?.content.Data['Machines']).toMatchObject({ SourceType: 'ASSET_QUERY', AutoLoad: true });
    byText(b, '[data-drop-data="Machines"] button', 'Test').click();
    await until(() => b.tests['Machines']?.running === false, 3000, 'the test run');
    expect(server.callsTo('POST', /asset\/query/)).toHaveLength(1);
    expect(b.tests['Machines']?.outputs['rows']).toHaveLength(2);
    await settle(b);
    expect(q(b, '[data-drop-data="Machines"] .test-out').textContent).toContain('Press');

    // 2. Drag "Data table" from the palette onto the canvas.
    drag(q(b, '[data-palette="data-table"]'), { x: 100, y: 100 }, { x: 600, y: 400 });
    await settle(b);
    expect(b.document?.root.Widgets.map((w) => w.Properties)).toEqual([{ Id: 'data-table-1', Type: 'data-table', Area: 'UI', Height: 360 }]);
    expect(b.selection).toEqual(['data-table-1']);
    expect(b.canvasInstance?.elementOf('data-table-1')).toBeDefined();

    // 3. Drag the "rows" chip of Machines onto the table: the popover offers Data (and Columns); choose Data.
    b.rightTab = 'data';
    await settle(b);
    drag(byText(b, '[data-drop-data="Machines"] .dchip', 'rows'), { x: 1300, y: 300 }, centre(b, 'data-table-1'));
    await settle(b);
    expect(all(b, '.popover .opt').map((o) => o.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['Data DATATABLE', 'Columns JSON']);
    byText(b, '.popover .opt', 'Data').click();
    await settle(b);
    expect(b.document?.content.DataBindings).toEqual([{ Id: 'b-1', SourceArea: 'Data', SourceId: 'Machines', SourceProperty: 'rows', SourceBaseType: 'DATATABLE',
      TargetArea: 'UI', TargetId: 'data-table-1', TargetProperty: 'Data', TargetBaseType: 'DATATABLE' }]);
    // The test result reaches the table on the canvas through the binding.
    await until(() => shadow('data-table-1').querySelectorAll('tr[data-index]').length === 2, 2000, 'table rows');

    // 4. A live asset attributes source and a write source.
    expect(b.addDataSource('Attrs', 'ASSET_ATTRIBUTES', { attributes: ['temperature'] })).toBe(true);
    expect(b.document?.content.Data['Attrs']).toMatchObject({ LiveWebSocket: true, AutoLoad: true });
    expect(b.addDataSource('Write', 'ATTRIBUTE_WRITE', { attributeName: 'setpoint' })).toBe(true);
    expect(b.document?.content.Data['Write']).toMatchObject({ AutoLoad: false });

    // 5. Select the table on the canvas, drag its SelectedRow (Properties) onto Attrs in the Explorer, choose ". id".
    b.leftTab = 'explorer';
    b.rightTab = 'properties';
    pointerDown(q(b, '.overlay'), centre(b, 'data-table-1').x, centre(b, 'data-table-1').y);
    pointerUp(centre(b, 'data-table-1').x, centre(b, 'data-table-1').y);
    await settle(b);
    expect(b.selection).toEqual(['data-table-1']);
    const attrsRow = q(b, '.tree-row[data-drop-data="Attrs"]');
    fixed.set(attrsRow, rect(10, 600, 250, 24));
    drag(byText(b, '.form .dchip', 'SelectedRow'), { x: 1300, y: 400 }, { x: 100, y: 610 });
    await settle(b);
    expect(b.bindPopover?.on).toEqual({ kind: 'data', key: 'Attrs' });
    // The whole row (JSON) would convert to text; the asset id is the field "id" of the row.
    const idOption = byText(b, '.popover label.radio', '. id').querySelector('input') as HTMLInputElement;
    idOption.checked = true;
    idOption.dispatchEvent(new Event('change'));
    await settle(b);
    byText(b, '.popover .opt', 'assetId').click();
    await settle(b);
    expect(b.document?.content.DataBindings.at(-1)).toMatchObject({ SourceArea: 'UI', SourceId: 'data-table-1', SourceProperty: 'SelectedRow.id', SourceBaseType: 'ANY',
      TargetArea: 'Data', TargetId: 'Attrs', TargetProperty: 'Parameters.assetId', TargetBaseType: 'STRING' });

    // 6. Value display and chart from the palette (keyboard: Enter on the entry adds to the selected container; a
    //    mouse click only selects).
    b.select([b.rootId]);
    b.leftTab = 'widgets';
    await settle(b);
    const enter = (el: Element): boolean => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true, cancelable: true }));
    enter(q(b, '[data-palette="value-display"]'));
    b.select([b.rootId]);
    await settle(b);
    enter(q(b, '[data-palette="echarts-chart"]'));
    await settle(b);
    expect(b.document?.root.Widgets.map((w) => w.Properties.Id)).toEqual(['data-table-1', 'value-display-1', 'echarts-chart-1']);
    expect(b.nodeOf('value-display-1')?.Properties).toMatchObject({ Height: 96 });

    //    Attrs "values" onto the value display, field "temperature" typed in, target Value.
    b.rightTab = 'data';
    await settle(b);
    drag(byText(b, '[data-drop-data="Attrs"] .dchip', 'values'), { x: 1300, y: 300 }, centre(b, 'value-display-1'));
    await settle(b);
    // The configured attribute is offered as a field; typing another one works as well.
    expect(byText(b, '.popover label.radio', '. temperature')).toBeDefined();
    setValue(q<HTMLInputElement>(b, '.popover input[type=text]'), 'temperature', 'input');
    await settle(b);
    byText(b, '.popover .opt', 'Value').click();
    await settle(b);
    expect(b.document?.content.DataBindings.at(-1)).toMatchObject({ SourceProperty: 'values.temperature', SourceBaseType: 'ANY', TargetId: 'value-display-1', TargetProperty: 'Value', TargetBaseType: 'ANY' });

    //    Attrs "live" onto the chart (Data), then the chart's XField in Properties.
    drag(byText(b, '[data-drop-data="Attrs"] .dchip', 'live'), { x: 1300, y: 300 }, centre(b, 'echarts-chart-1'));
    await settle(b);
    byText(b, '.popover .opt', 'Data').click();
    b.select(['echarts-chart-1'], true);
    await settle(b);
    setValue(q<HTMLInputElement>(b, '#prop-XField'), 'timestamp');
    await settle(b);
    expect(b.nodeOf('echarts-chart-1')?.Properties['XField']).toBe('timestamp');

    // 7. Text input and button; Text to Write.value through "Configure bindings" (keyboard), delivered as NUMBER.
    b.select([b.rootId]);
    b.addWidget('text-input');
    b.select([b.rootId]);
    b.addWidget('button');
    await settle(b);
    b.configureBindings({ area: 'UI', id: 'text-input-1', property: 'Text' });
    await settle(b);
    setValue(q<HTMLSelectElement>(b, '#bd-tgt'), 'Data|Write|Parameters.value');
    await settle(b);
    setValue(q<HTMLSelectElement>(b, '#bd-as'), 'NUMBER');
    await settle(b);
    byText(b, 'dialog button', 'Bind').click();
    await settle(b);
    expect(b.document?.content.DataBindings.at(-1)).toMatchObject({ SourceId: 'text-input-1', SourceProperty: 'Text', SourceBaseType: 'STRING',
      TargetId: 'Write', TargetProperty: 'Parameters.value', TargetBaseType: 'NUMBER' });
    //    The same dialog: SelectedRow . id to Write.assetId (all sources, not only the selected widget's).
    // One selection: the button (selected after it was added); the title says what the lists are filtered to.
    expect(q(b, 'dialog header').textContent).toBe('Configure bindings: Button');
    const only = byText(b, 'dialog label', 'List only Button').querySelector('input') as HTMLInputElement;
    only.checked = false;
    only.dispatchEvent(new Event('change'));
    await settle(b);
    setValue(q<HTMLSelectElement>(b, '#bd-src'), 'UI|data-table-1|SelectedRow');
    await settle(b);
    // The same "Use" choices as the popover: the fields of the rows bound into the table.
    const idRadio = byText(b, 'dialog fieldset.use label.radio', '. id').querySelector('input') as HTMLInputElement;
    idRadio.checked = true;
    idRadio.dispatchEvent(new Event('change'));
    await settle(b);
    setValue(q<HTMLSelectElement>(b, '#bd-tgt'), 'Data|Write|Parameters.assetId');
    await settle(b);
    byText(b, 'dialog button', 'Bind').click();
    await settle(b);
    b.cancelDialog();
    //    The button's Clicked event onto Write in the Explorer: Execute.
    b.select(['button-1'], true);
    b.leftTab = 'explorer';
    await settle(b);
    const writeRow = q(b, '.tree-row[data-drop-data="Write"]');
    fixed.set(writeRow, rect(10, 640, 250, 24));
    drag(byText(b, '.chips .dchip.event', 'Clicked'), { x: 1300, y: 500 }, { x: 100, y: 650 });
    await settle(b);
    byText(b, '.popover .opt', 'Execute').click();
    await settle(b);
    expect(b.document?.content.Events).toEqual([{ Id: 'e-1', TriggerArea: 'UI', TriggerId: 'button-1', TriggerEvent: 'Clicked', HandlerArea: 'Data', HandlerId: 'Write', HandlerService: 'Execute' }]);

    expect(errors(b)).toEqual([]);
    expect(b.document?.content.DataBindings.map((x) => `${x.SourceId}.${x.SourceProperty} -> ${x.TargetId}.${x.TargetProperty}`)).toEqual([
      'Machines.rows -> data-table-1.Data',
      'data-table-1.SelectedRow.id -> Attrs.Parameters.assetId',
      'Attrs.values.temperature -> value-display-1.Value',
      'Attrs.live -> echarts-chart-1.Data',
      'text-input-1.Text -> Write.Parameters.value',
      'data-table-1.SelectedRow.id -> Write.Parameters.assetId',
    ]);

    // 8. Ctrl+S saves; reloading the view gives the same document.
    expect(b.isDirty).toBe(true);
    q(b, '.overlay').dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, composed: true }));
    await until(() => !b.isDirty, 2000, 'the save');
    const stored = views.views.get(meta.id);
    expect(JSON.stringify(stored?.content)).toBe(content(b));
    expect(stored?.revision).toBe(2);
    const again = await openBuilder(views, meta.id);
    expect(content(again.b)).toBe(content(b));
    expect(again.b.isDirty).toBe(false);
    expect(again.b.canvasInstance?.nodes().map((n) => n.id)).toEqual(['view-root', 'data-table-1', 'value-display-1', 'echarts-chart-1', 'text-input-1', 'button-1']);
    again.b.remove();

    // 9. Publish.
    byText(b, '.topbar button', 'Publish').click();
    await until(() => views.views.get(meta.id)?.status === 'PUBLISHED', 2000, 'the publish');
    expect(b.meta?.version).toBe(1);
  }, 20000);

  it('an invalid binding shows a problem and blocks publish; deleting a widget leaves no orphan; undo and redo walk the steps', async () => {
    const views = new FakeViews();
    const meta = views.add('demo', 'Demo');
    const { b } = await openBuilder(views, meta.id);
    const steps: string[] = [content(b)];
    const step = async (fn: () => unknown): Promise<void> => {
      fn();
      await settle(b);
      steps.push(content(b));
    };
    await step(() => b.addDataSource('Machines', 'ASSET_QUERY'));
    await step(() => b.addWidget('data-table'));
    await step(() => b.addBinding({ SourceArea: 'Data', SourceId: 'Machines', SourceProperty: 'rows', SourceBaseType: 'DATATABLE', TargetArea: 'UI', TargetId: 'data-table-1', TargetProperty: 'Data', TargetBaseType: 'DATATABLE' }));
    b.select([b.rootId]);
    await step(() => b.addWidget('value-display'));
    await step(() => b.addBinding({ SourceArea: 'UI', SourceId: 'data-table-1', SourceProperty: 'SelectedRow.name', SourceBaseType: 'ANY', TargetArea: 'UI', TargetId: 'value-display-1', TargetProperty: 'Value', TargetBaseType: 'ANY' }));
    await step(() => b.addEvent({ TriggerArea: 'UI', TriggerId: 'data-table-1', TriggerEvent: 'RowDoubleClicked', HandlerArea: 'Data', HandlerId: 'Machines', HandlerService: 'Execute' }));
    expect(errors(b)).toEqual([]);

    // An invalid binding: Machines has no output "rowz". The Problems tab counts it, publish is refused.
    await step(() => b.addBinding({ SourceArea: 'Data', SourceId: 'Machines', SourceProperty: 'rowz', SourceBaseType: 'DATATABLE', TargetArea: 'UI', TargetId: 'data-table-1', TargetProperty: 'Columns', TargetBaseType: 'JSON' }));
    expect(errors(b)).toHaveLength(1);
    await settle(b);
    expect(q(b, '#rt-problems .badge.error').textContent).toBe('1');
    // The tab strip fits a narrow panel: the label shortens (full text in the tooltip), the badge stays whole.
    expect(q(b, '#rt-problems .tab-label').textContent).toBe('Problems');
    expect(b.renderRoot.querySelector('#rt-problems .tab-label .badge')).toBeNull();
    expect(q(b, '#rt-problems').getAttribute('title')).toBe('Problems');
    expect(q(b, '#rt-dependencies').getAttribute('title')).toBe('Dependencies');
    expect(q(b, '.publish-rule').textContent).toContain('Publishing is blocked by 1 error(s). Saving still works.');
    expect((byText(b, '.topbar button', 'Publish') as HTMLButtonElement).disabled).toBe(true);
    expect(await b.publish()).toBe(false);
    expect(b.rightTab).toBe('problems');
    expect(byText(b, '.problem', 'rowz')).toBeDefined();
    expect(views.calls.filter((c) => c.startsWith('publish'))).toEqual([]);
    // Saving is allowed with errors.
    expect(await b.save()).toBe(true);
    // Clicking the problem selects what it is about: the data source (the one selection: no widget stays selected).
    byText(b, '.problem', 'rowz').click();
    await settle(b);
    expect(b.selectedData).toBe('Machines');
    expect(b.selection).toEqual([]);

    // Delete key on the canvas with the table selected: its bindings and event links go with it.
    b.select(['data-table-1']);
    q(b, '.overlay').focus();
    q(b, '.overlay').dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, composed: true }));
    await settle(b);
    steps.push(content(b));
    const doc = b.document!;
    expect(doc.root.Widgets.map((w) => w.Properties.Id)).toEqual(['value-display-1']);
    expect(doc.content.DataBindings.some((x) => x.SourceId === 'data-table-1' || x.TargetId === 'data-table-1')).toBe(false);
    expect(doc.content.Events).toEqual([]);
    expect(b.validateNow().filter((p) => p.rule === 'widget-not-found')).toEqual([]);
    expect(b.canvasInstance?.elementOf('data-table-1')).toBeUndefined();

    // Undo walks back step by step (the canvas follows), redo forward again.
    for (let i = steps.length - 2; i >= 0; i--) {
      b.undo();
      await settle(b);
      expect(content(b)).toBe(steps[i]);
    }
    expect(b.history?.canUndo()).toBe(false);
    expect(b.canvasInstance?.nodes().map((n) => n.id)).toEqual(['view-root']);
    for (let i = 1; i < steps.length; i++) {
      b.redo();
      await settle(b);
      expect(content(b)).toBe(steps[i]);
    }
    expect(b.canvasInstance?.nodes().map((n) => n.id)).toEqual(['view-root', 'value-display-1']);
    // Ctrl+Z from the keyboard.
    q(b, '.overlay').dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, composed: true }));
    await settle(b);
    expect(content(b)).toBe(steps.at(-2));
    // The history list shows the labels.
    q(b, 'button[aria-label="History"]').click();
    await settle(b);
    expect(all(b, '.menu [role=menuitem]').map((m) => m.textContent?.trim().replace(/\s+/g, ' '))).toContain('Add Data Table');
  });

  it('moves widgets by pointer between containers, nudges in a free layout, resizes, copies and pastes', async () => {
    const views = new FakeViews();
    const meta = views.add('layout', 'Layout');
    const { b } = await openBuilder(views, meta.id);
    b.addWidget('button');
    b.select([b.rootId]);
    b.addWidget('absolute-container');
    b.select([b.rootId]);
    b.addWidget('text-input');
    await settle(b);
    expect(b.document?.root.Widgets.map((w) => w.Properties.Id)).toEqual(['button-1', 'absolute-container-1', 'text-input-1']);

    // Reorder in the root column: drag the text input above the button (pointer in the upper half of the button).
    const btn = centre(b, 'button-1');
    drag(q(b, '.overlay'), centre(b, 'text-input-1'), { x: btn.x, y: btn.y - 30 });
    await settle(b);
    expect(b.document?.root.Widgets.map((w) => w.Properties.Id)).toEqual(['text-input-1', 'button-1', 'absolute-container-1']);
    expect(b.document?.content).toBeDefined();

    // Into the absolute container: Left / Top from the pointer (snapped to 8 px), Width / Height kept.
    const box = b.rectOf(b.canvasInstance?.elementOf('absolute-container-1') as Element);
    const from = centre(b, 'button-1');
    drag(q(b, '.overlay'), from, { x: box.left + 63, y: box.top + 45 });
    await settle(b);
    const moved = b.nodeOf('button-1')?.Properties;
    expect(b.parentOf('button-1')?.Properties.Id).toBe('absolute-container-1');
    // Grabbed at the centre of a 836 x 100 box: left = 63 - 418 clamps to 0, top = 45 - 50 clamps to 0; the size
    // from the column (Width 120, Height 40) stays.
    expect(moved).toMatchObject({ Left: 0, Top: 0, Width: 120, Height: 40 });
    expect(moved?.['FlexGrow']).toBeUndefined();

    // Arrow keys nudge in the free layout: 1 px, Shift 8 px.
    b.select(['button-1']);
    q(b, '.overlay').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, composed: true }));
    q(b, '.overlay').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, composed: true }));
    await settle(b);
    expect(b.nodeOf('button-1')?.Properties).toMatchObject({ Left: 1, Top: 8 });

    // Resize handle (east) writes Width: 836 - 536 = 300, snapped to 8 px.
    b.select(['text-input-1']);
    await settle(b);
    b.renderOverlay();
    const handle = q(b, '.ov.handle.e');
    const r = b.rectOf(b.canvasInstance?.elementOf('text-input-1') as Element);
    drag(handle, { x: r.left + r.width, y: r.top + 50 }, { x: r.left + 300, y: r.top + 50 });
    await settle(b);
    expect(b.nodeOf('text-input-1')?.Properties['Width']).toBe(304);

    // Explorer: move out of the container and back up.
    b.select(['button-1']);
    b.moveSelected('out');
    await settle(b);
    expect(b.parentOf('button-1')?.Properties.Id).toBe('view-root');
    expect(b.nodeOf('button-1')?.Properties['Left']).toBeUndefined();

    // Copy, paste, duplicate (Ctrl+C / Ctrl+V / Ctrl+D on the canvas).
    b.select(['text-input-1']);
    const key = (k: string): void => { q(b, '.overlay').dispatchEvent(new KeyboardEvent('keydown', { key: k, ctrlKey: true, bubbles: true, composed: true })); };
    key('c');
    key('v');
    key('d');
    await settle(b);
    expect(b.document?.root.Widgets.map((w) => w.Properties.Id)).toEqual(['text-input-1', 'text-input-2', 'text-input-3', 'absolute-container-1', 'button-1']);
  });

  it('save conflicts offer reload and overwrite; server problems are mapped onto nodes', async () => {
    const views = new FakeViews();
    const meta = views.add('conflict', 'Conflict');
    const { b } = await openBuilder(views, meta.id);
    b.addWidget('button');
    // Someone else saves in between.
    await views.api.updateView(meta.id, { revision: 1, content: views.views.get(meta.id)?.content });
    expect(await b.save()).toBe(false);
    await settle(b);
    expect(b.dialog).toMatchObject({ kind: 'conflict', action: 'save', revision: 2 });
    expect(q(b, 'dialog').textContent).toContain('alice changed this view');
    await b.resolveConflict('overwrite');
    expect(views.views.get(meta.id)?.revision).toBe(3);
    expect(JSON.stringify(views.views.get(meta.id)?.content)).toBe(content(b));

    // The server refuses the publish with a detail on the widget: it shows in Problems and selects the widget.
    views.publishProblems = [{ path: 'content.UI.Widgets[0].Properties.Type', message: 'button is deprecated' }];
    expect(await b.publish()).toBe(false);
    await settle(b);
    expect(b.serverProblems).toMatchObject([{ widgetId: 'button-1', message: 'button is deprecated' }]);
    byText(b, '.problem', 'button is deprecated').click();
    expect(b.selection).toEqual(['button-1']);

    // Reload after a conflict takes the server version.
    b.addWidget('button');
    await views.api.updateView(meta.id, { revision: 3, content: views.views.get(meta.id)?.content });
    expect(await b.save()).toBe(false);
    await b.resolveConflict('reload');
    await settle(b);
    expect(b.document?.root.Widgets).toHaveLength(1);
    expect(b.isDirty).toBe(false);
  });

  it('asks before leaving with unsaved changes; read-only users get no editor', async () => {
    const views = new FakeViews();
    const meta = views.add('leave', 'Leave');
    const { b } = await openBuilder(views, meta.id);
    expect(await b.confirmLeave()).toBe(true);
    b.addWidget('button');
    const answer = b.confirmLeave();
    await settle(b);
    expect(b.dialog?.kind).toBe('leave');
    byText(b, 'dialog button', 'Stay').click();
    expect(await answer).toBe(false);
    const again = b.confirmLeave();
    await settle(b);
    byText(b, 'dialog button', 'Leave without saving').click();
    expect(await again).toBe(true);
    expect(b.isDirty).toBe(false);

    const reader = document.createElement('or-view-builder') as OrViewBuilder;
    reader.session = makeSession(false);
    reader.api = views.api;
    reader.view = meta.id;
    document.body.append(reader);
    await until(() => reader.loadState.kind === 'forbidden', 2000, 'the forbidden state');
    await reader.updateComplete;
    expect(reader.renderRoot.textContent).toContain('needs the write:insights role');
    expect(views.calls.filter((c) => c === `get ${meta.id}`)).toHaveLength(1);
  });
});

describe('right panel tab strip (five tabs at about 1300 px)', () => {
  it('tabs share the width by their text, labels shorten with an ellipsis, a badge never shrinks', () => {
    const text = builderStyles.cssText;
    const tab = cssRule(text, '.side .tabs [role=tab]');
    expect(tab['flex']).toBe('1 1 auto');
    expect(tab['overflow']).toBe('hidden');
    expect(tab['min-width']).toBe('0');
    expect(cssRule(text, '.side .tabs .tab-label')).toMatchObject({ 'min-width': '0', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' });
    expect(cssRule(text, '.side .tabs .badge')['flex']).toBe('none');
  });
});
