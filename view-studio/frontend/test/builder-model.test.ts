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

import { describe, expect, it } from 'vitest';
import type { WidgetManifest } from '../src/core/types.js';
import {
  CLIPBOARD_FORMAT, History, ViewDocument, bindingOfTarget, bindingsOf, canAccept, checkStructure, childrenOf,
  createCatalog, eventsOf, nodeById, parentOf, pathTo, validate, type Binding, type CommandResult, type NewBinding,
  type ViewContent,
} from '../src/builder/model/index.js';

// ---------------------------------------------------------------------------------------------------------------
// Fixtures: manifests shaped like the built-ins of docs/api.md

function manifest(name: string, extra: Partial<WidgetManifest>): WidgetManifest {
  return { name, displayName: name, category: 'Test', properties: {}, events: [], services: [], ...extra };
}

const WIDGETS: WidgetManifest[] = [
  manifest('flex-container', {
    displayName: 'Flex container', isContainer: true, isFlexContainer: true,
    properties: { Direction: { baseType: 'STRING', isBindingTarget: true }, Gap: { baseType: 'NUMBER', isBindingTarget: true } },
  }),
  manifest('grid-container', { displayName: 'Grid container', isContainer: true, properties: { Columns: { baseType: 'STRING', isBindingTarget: true } } }),
  manifest('button', {
    displayName: 'Button', properties: { Label: { baseType: 'STRING', isBindingTarget: true }, Disabled: { baseType: 'BOOLEAN', isBindingTarget: true } },
    events: ['Clicked'],
  }),
  manifest('text-input', {
    displayName: 'Text input', properties: { Text: { baseType: 'STRING', isBindingTarget: true, isBindingSource: true }, Label: { baseType: 'STRING', isBindingTarget: true } },
    events: ['Changed', 'EnterPressed'], services: ['Clear'],
  }),
  manifest('data-table', {
    displayName: 'Data table',
    properties: {
      Data: { baseType: 'DATATABLE', isBindingTarget: true },
      SelectedRow: { baseType: 'JSON', isBindingSource: true },
      PageSize: { baseType: 'NUMBER', isBindingTarget: true },
    },
    events: ['RowSelected'], services: ['ClearSelection'],
  }),
  manifest('value-display', {
    displayName: 'Value display', properties: { Value: { baseType: 'ANY', isBindingTarget: true }, Label: { baseType: 'STRING', isBindingTarget: true } },
  }),
];

const catalog = createCatalog({ widgets: WIDGETS, realm: 'master' });

/** root (flex) > [btn-1, box-1 (flex) > [grid-1 (table), input-1], disp-1]; a source, two bindings, one event. */
function sample(): ViewDocument {
  const content: ViewContent = {
    schemaVersion: 1,
    UI: {
      Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' },
      Widgets: [
        { Properties: { Id: 'btn-1', Type: 'button', Area: 'UI', Label: 'Go' }, Widgets: [] },
        {
          Properties: { Id: 'box-1', Type: 'flex-container', Area: 'UI' },
          Widgets: [
            { Properties: { Id: 'grid-1', Type: 'data-table', Area: 'UI' }, Widgets: [] },
            { Properties: { Id: 'input-1', Type: 'text-input', Area: 'UI' }, Widgets: [] },
          ],
        },
        { Properties: { Id: 'disp-1', Type: 'value-display', Area: 'UI' }, Widgets: [] },
      ],
    },
    Data: {
      Machines: { Id: 'ds-1', SourceType: 'ASSET_QUERY', Config: {}, AutoLoad: true, LiveWebSocket: false, RefreshIntervalSec: 0, Parameters: {} },
    },
    DataBindings: [
      { Id: 'b-1', SourceArea: 'Data', SourceId: 'Machines', SourceProperty: 'rows', SourceBaseType: 'DATATABLE',
        TargetArea: 'UI', TargetId: 'grid-1', TargetProperty: 'Data', TargetBaseType: 'DATATABLE' },
      { Id: 'b-2', SourceArea: 'UI', SourceId: 'grid-1', SourceProperty: 'SelectedRow.name', SourceBaseType: 'STRING',
        TargetArea: 'UI', TargetId: 'input-1', TargetProperty: 'Text', TargetBaseType: 'STRING' },
    ],
    Events: [
      { Id: 'e-1', TriggerArea: 'UI', TriggerId: 'btn-1', TriggerEvent: 'Clicked', HandlerArea: 'Data', HandlerId: 'Machines', HandlerService: 'Execute' },
    ],
  };
  return ViewDocument.from(content, { catalog, parameters: { assetId: { baseType: 'STRING' } } });
}

const ids = (doc: ViewDocument, id = 'view-root'): string[] => childrenOf(doc, id).map((n) => n.Properties.Id);

function structureOk(doc: ViewDocument): void {
  expect(checkStructure(doc.content, { realm: 'master', parameterNames: Object.keys(doc.parameters) })).toEqual([]);
}

function ok(r: CommandResult): ViewDocument {
  expect(r.error).toBeUndefined();
  expect(r.changed).toBe(true);
  structureOk(r.document);
  return r.document;
}

function refused(r: CommandResult, before: ViewDocument, code: string): void {
  expect(r.changed).toBe(false);
  expect(r.document).toBe(before);
  expect(r.error?.code).toBe(code);
  expect(typeof r.error?.message).toBe('string');
}

// ---------------------------------------------------------------------------------------------------------------

describe('ViewDocument basics', () => {
  it('wraps the content, freezes it and serialises content and parameters', () => {
    const doc = sample();
    structureOk(doc);
    expect(Object.isFrozen(doc.content)).toBe(true);
    expect(Object.isFrozen(doc.content.UI.Widgets[0]!.Properties)).toBe(true);
    expect(Object.isFrozen(doc.parameters)).toBe(true);
    expect(() => { (doc.content.UI.Properties as Record<string, unknown>)['Gap'] = 3; }).toThrow();
    expect(JSON.parse(doc.serialize())).toEqual({ content: doc.content, parameters: doc.parameters });
  });

  it('adds missing Data, DataBindings and Events, and copies its input', () => {
    const input = { schemaVersion: 1, UI: { Properties: { Id: 'r', Type: 'flex-container', Area: 'View' }, Widgets: [] } };
    const doc = ViewDocument.from(input, { catalog });
    expect(doc.content.Data).toEqual({});
    expect(doc.content.DataBindings).toEqual([]);
    expect(doc.content.Events).toEqual([]);
    expect(Object.isFrozen(input)).toBe(false);
    expect(ViewDocument.empty({ catalog }).content.UI.Properties).toEqual({ Id: 'view-root', Type: 'flex-container', Area: 'View' });
  });

  it('throws only for content that is not a widget tree (a programming error)', () => {
    expect(() => ViewDocument.from([], { catalog })).toThrow(TypeError);
    expect(() => ViewDocument.from({ UI: { Properties: {}, Widgets: [] } }, { catalog })).toThrow(/invalid widget id/);
  });
});

describe('addWidget', () => {
  it('generates <type>-<n> ids that are unique and inserts at the index', () => {
    const doc = sample();
    const r1 = doc.addWidget('button', 'view-root', 1, { Label: 'A' });
    const d1 = ok(r1);
    expect(r1.created).toEqual(['button-1']);
    expect(r1.label).toBe('Add Button');
    expect(ids(d1)).toEqual(['btn-1', 'button-1', 'box-1', 'disp-1']);
    expect(nodeById(d1, 'button-1')!.Properties).toEqual({ Id: 'button-1', Type: 'button', Area: 'UI', Label: 'A' });
    const d2 = ok(d1.addWidget('button', 'box-1'));
    expect(ids(d2, 'box-1')).toEqual(['grid-1', 'input-1', 'button-2']);
    const d3 = ok(d2.addWidget('button', 'view-root', 99));
    expect(ids(d3).at(-1)).toBe('button-3');
  });

  it('skips numbers in use and never reuses a number below the highest', () => {
    const doc = ViewDocument.from({
      schemaVersion: 1,
      UI: { Properties: { Id: 'r', Type: 'flex-container', Area: 'View' }, Widgets: [
        { Properties: { Id: 'button-7', Type: 'button', Area: 'UI' }, Widgets: [] },
      ] },
    }, { catalog });
    expect(doc.addWidget('button', 'r').created).toEqual(['button-8']);
  });

  it('keeps untouched subtrees, bindings, events and data sources by identity', () => {
    const doc = sample();
    const next = ok(doc.addWidget('button', 'box-1'));
    expect(next.content.UI.Widgets[0]).toBe(doc.content.UI.Widgets[0]);
    expect(next.content.UI.Widgets[2]).toBe(doc.content.UI.Widgets[2]);
    expect(next.content.UI.Widgets[1]).not.toBe(doc.content.UI.Widgets[1]);
    expect(next.content.UI.Widgets[1]!.Widgets[0]).toBe(doc.content.UI.Widgets[1]!.Widgets[0]);
    expect(next.content.DataBindings).toBe(doc.content.DataBindings);
    expect(next.content.Events).toBe(doc.content.Events);
    expect(next.content.Data).toBe(doc.content.Data);
    expect(next.parameters).toBe(doc.parameters);
  });

  it('refuses user mistakes without throwing', () => {
    const doc = sample();
    refused(doc.addWidget('button', 'btn-1'), doc, 'refused');
    expect(doc.addWidget('button', 'btn-1').error!.message).toBe('Button is not a container.');
    refused(doc.addWidget('button', 'nope'), doc, 'not-found');
    refused(doc.addWidget('Button', 'view-root'), doc, 'invalid');
    refused(doc.addWidget('button', 'view-root', 0, { Id: 'x' }), doc, 'invalid');
    refused(doc.addWidget('button', 'view-root', 0, { 'bad name': 1 }), doc, 'invalid');
    refused(doc.addWidget('button', 'view-root', 0, { Label: Number.NaN }), doc, 'invalid');
    refused(doc.addWidget('button', 'view-root', 0, { Label: () => 1 }), doc, 'invalid');
    const unknownParent = ok(doc.setProperty('box-1', 'Gap', 1)).withCatalog(createCatalog({ widgets: WIDGETS.filter((w) => w.name !== 'flex-container') }));
    refused(unknownParent.addWidget('button', 'box-1'), unknownParent, 'refused');
  });

  it('enforces 500 widgets and depth 20', () => {
    let doc = ViewDocument.empty({ catalog });
    for (let i = 1; i < 500; i++) doc = doc.addWidget('button', 'view-root').document;
    expect(childrenOf(doc, 'view-root').length).toBe(499);
    refused(doc.addWidget('button', 'view-root'), doc, 'limit');

    let deep = ViewDocument.empty({ catalog });
    let parent = 'view-root';
    for (let level = 2; level <= 20; level++) {
      const r = deep.addWidget('flex-container', parent);
      deep = ok(r);
      parent = r.created![0]!;
    }
    refused(deep.addWidget('button', parent), deep, 'limit');
  });
});

describe('moveWidget', () => {
  it('reorders inside a parent (index after the widget was taken out) and keeps ids and bindings', () => {
    const doc = sample();
    const d1 = ok(doc.moveWidget('btn-1', 'view-root', 2));
    expect(ids(d1)).toEqual(['box-1', 'disp-1', 'btn-1']);
    expect(d1.content.Events).toBe(doc.content.Events);
    const d2 = ok(d1.moveWidget('btn-1', 'view-root', 0));
    expect(ids(d2)).toEqual(ids(doc));
  });

  it('moves between containers', () => {
    const doc = sample();
    const d = ok(doc.moveWidget('grid-1', 'view-root', 0));
    expect(ids(d)).toEqual(['grid-1', 'btn-1', 'box-1', 'disp-1']);
    expect(ids(d, 'box-1')).toEqual(['input-1']);
    expect(bindingsOf(d, 'grid-1').map((b) => b.Id)).toEqual(['b-1', 'b-2']);
    const d2 = ok(d.moveWidget('disp-1', 'box-1', 0));
    expect(ids(d2, 'box-1')).toEqual(['disp-1', 'input-1']);
    expect(d2.content.UI.Widgets[0]).toBe(d.content.UI.Widgets[0]);
  });

  it('is unchanged when nothing moves', () => {
    const doc = sample();
    const r = doc.moveWidget('box-1', 'view-root', 1);
    expect(r.changed).toBe(false);
    expect(r.error).toBeUndefined();
    expect(r.document).toBe(doc);
  });

  it('refuses a move into itself, a descendant, a non container, and of the root', () => {
    let doc = sample();
    doc = ok(doc.addWidget('flex-container', 'box-1'));
    refused(doc.moveWidget('box-1', 'box-1'), doc, 'refused');
    refused(doc.moveWidget('box-1', 'flex-container-1'), doc, 'refused');
    expect(doc.moveWidget('box-1', 'flex-container-1').error!.message).toMatch(/into itself or into one of its own children/);
    refused(doc.moveWidget('btn-1', 'grid-1'), doc, 'refused');
    refused(doc.moveWidget('view-root', 'box-1'), doc, 'refused');
    refused(doc.moveWidget('nope', 'box-1'), doc, 'not-found');
    refused(doc.moveWidget('btn-1', 'nope'), doc, 'not-found');
  });
});

describe('removeWidgets', () => {
  it('removes subtrees with every binding and event link touching them, in one result', () => {
    const doc = sample();
    const r = doc.removeWidgets(['box-1']);
    const d = ok(r);
    expect(ids(d)).toEqual(['btn-1', 'disp-1']);
    expect(r.removed!.widgets).toEqual(['box-1', 'grid-1', 'input-1']);
    expect(r.removed!.bindings.map((b) => b.Id)).toEqual(['b-1', 'b-2']);
    expect(r.removed!.events).toEqual([]);
    expect(d.content.DataBindings).toEqual([]);
    expect(d.content.Events).toBe(doc.content.Events);

    const r2 = doc.removeWidgets(['btn-1', 'grid-1', 'grid-1']);
    expect(r2.label).toBe('Delete 2 widgets');
    expect(r2.removed!.events.map((e) => e.Id)).toEqual(['e-1']);
    expect(ok(r2).content.DataBindings).toEqual([]);
  });

  it('refuses the root and unknown ids; an empty list changes nothing', () => {
    const doc = sample();
    refused(doc.removeWidgets(['view-root']), doc, 'refused');
    refused(doc.removeWidgets(['btn-1', 'zzz']), doc, 'not-found');
    expect(doc.removeWidgets([]).changed).toBe(false);
  });
});

describe('setProperty and setLayout', () => {
  it('sets, removes and refuses', () => {
    const doc = sample();
    const r = doc.setProperty('btn-1', 'Label', 'Run');
    expect(r.mergeKey).toBe('property:btn-1:Label');
    const d = ok(r);
    expect(nodeById(d, 'btn-1')!.Properties['Label']).toBe('Run');
    expect(d.content.UI.Widgets[1]).toBe(doc.content.UI.Widgets[1]);
    expect(doc.setProperty('btn-1', 'Label', 'Go').changed).toBe(false);
    const obj = ok(d.setProperty('btn-1', 'Style', { a: [1, 2] }));
    expect(obj.setProperty('btn-1', 'Style', { a: [1, 2] }).changed).toBe(false);
    const removed = ok(d.setProperty('btn-1', 'Label', undefined));
    expect('Label' in nodeById(removed, 'btn-1')!.Properties).toBe(false);
    expect(removed.setProperty('btn-1', 'Label', undefined).changed).toBe(false);
    refused(doc.setProperty('btn-1', 'Id', 'x'), doc, 'refused');
    refused(doc.setProperty('btn-1', 'Type', 'x'), doc, 'refused');
    refused(doc.setProperty('btn-1', 'a.b', 1), doc, 'invalid');
    refused(doc.setProperty('btn-1', 'Label', Number.POSITIVE_INFINITY), doc, 'invalid');
    refused(doc.setProperty('btn-1', 'Width', -5), doc, 'invalid');
    expect(ok(doc.setProperty('btn-1', 'Width', 40)).content.UI.Widgets[0]!.Properties['Width']).toBe(40);
    refused(doc.setProperty('zzz', 'Label', 'x'), doc, 'not-found');
  });

  it('copies the value so that a later change by the caller does not leak in', () => {
    const value = { a: 1 };
    const d = ok(sample().setProperty('btn-1', 'Style', value));
    value.a = 2;
    expect(nodeById(d, 'btn-1')!.Properties['Style']).toEqual({ a: 1 });
  });

  it('sets layout properties with checked values; null removes', () => {
    const doc = sample();
    const d = ok(doc.setLayout('btn-1', { Width: 120, Height: '50%', Visible: false, FlexGrow: 1 }));
    expect(nodeById(d, 'btn-1')!.Properties).toMatchObject({ Width: 120, Height: '50%', Visible: false, FlexGrow: 1 });
    const d2 = ok(d.setLayout('btn-1', { Width: null, Height: undefined }));
    expect(nodeById(d2, 'btn-1')!.Properties).not.toHaveProperty('Width');
    expect(nodeById(d2, 'btn-1')!.Properties).not.toHaveProperty('Height');
    expect(d2.setLayout('btn-1', { Visible: false }).changed).toBe(false);
    refused(doc.setLayout('btn-1', { Colour: 'red' }), doc, 'invalid');
    refused(doc.setLayout('btn-1', { Width: -1 }), doc, 'invalid');
    refused(doc.setLayout('btn-1', { GridColumnSpan: 0 }), doc, 'invalid');
    refused(doc.setLayout('btn-1', { AlignSelf: 'middle' }), doc, 'invalid');
    refused(doc.setLayout('btn-1', { Visible: 'no' }), doc, 'invalid');
    refused(doc.setLayout('zzz', { Width: 1 }), doc, 'not-found');
  });

  it('Fill: a boolean on the root only; null removes it', () => {
    const doc = sample();
    const rootId = doc.root.Properties.Id;
    const d = ok(doc.setLayout(rootId, { Fill: true }));
    expect(d.root.Properties['Fill']).toBe(true);
    expect(ok(d.setLayout(rootId, { Fill: null })).root.Properties).not.toHaveProperty('Fill');
    refused(doc.setLayout(rootId, { Fill: 'yes' }), doc, 'invalid');
    refused(doc.setLayout('btn-1', { Fill: true }), doc, 'invalid');
  });
});

describe('duplicate, copy and paste', () => {
  it('duplicates subtrees after their originals with new ids; bindings into the copy keep or remap their source', () => {
    const doc = sample();
    const r = doc.duplicate(['box-1']);
    const d = ok(r);
    expect(ids(d)).toEqual(['btn-1', 'box-1', 'flex-container-1', 'disp-1']);
    expect(r.idMap).toEqual({ 'box-1': 'flex-container-1', 'grid-1': 'data-table-1', 'input-1': 'text-input-1' });
    expect(r.created).toEqual(['flex-container-1']);
    expect(ids(d, 'flex-container-1')).toEqual(['data-table-1', 'text-input-1']);
    // b-1 (data source outside to grid-1): the duplicated table keeps its data source.
    // b-2 (grid-1 to input-1) lies inside: both ends are remapped.
    const copied = d.content.DataBindings.filter((b) => !['b-1', 'b-2'].includes(b.Id));
    expect(copied).toEqual([
      { ...doc.content.DataBindings[0], Id: 'b-3', TargetId: 'data-table-1' },
      { ...doc.content.DataBindings[1], Id: 'b-4', SourceId: 'data-table-1', TargetId: 'text-input-1' },
    ]);
    expect(d.content.Events).toBe(doc.content.Events);
    expect(d.content.UI.Widgets[1]).toBe(doc.content.UI.Widgets[1]);
    expect(validate(d, catalog).filter((x) => x.severity === 'error')).toEqual([]);
  });

  it('a duplicated value display keeps its widget, parameter and session sources; bindings out of the copy are not copied', () => {
    let doc = sample();
    doc = ok(doc.addBinding({ SourceArea: 'UI', SourceId: 'grid-1', SourceProperty: 'SelectedRow.name', SourceBaseType: 'ANY',
      TargetArea: 'UI', TargetId: 'disp-1', TargetProperty: 'Value', TargetBaseType: 'ANY' }));
    doc = ok(doc.addBinding({ SourceArea: 'View', SourceId: 'view-root', SourceProperty: 'assetId', SourceBaseType: 'STRING',
      TargetArea: 'UI', TargetId: 'disp-1', TargetProperty: 'Label', TargetBaseType: 'STRING' }));
    doc = ok(doc.addBinding({ SourceArea: 'Session', SourceId: 'Session', SourceProperty: 'username', SourceBaseType: 'STRING',
      TargetArea: 'UI', TargetId: 'btn-1', TargetProperty: 'Label', TargetBaseType: 'STRING' }));
    // A binding out of the copied set (its target stays outside) is not copied.
    doc = ok(doc.addBinding({ SourceArea: 'UI', SourceId: 'disp-1', SourceProperty: 'Label', SourceBaseType: 'STRING',
      TargetArea: 'Data', TargetId: 'Machines', TargetProperty: 'Parameters.namePattern', TargetBaseType: 'STRING' }));
    const r = doc.duplicate(['disp-1', 'btn-1']);
    const d = ok(r);
    const added = d.content.DataBindings.slice(doc.content.DataBindings.length);
    expect(added.map((b) => [b.SourceArea, b.SourceId, b.SourceProperty, b.TargetId, b.TargetProperty])).toEqual([
      ['UI', 'grid-1', 'SelectedRow.name', 'value-display-1', 'Value'],
      ['View', 'view-root', 'assetId', 'value-display-1', 'Label'],
      ['Session', 'Session', 'username', 'button-1', 'Label'],
    ]);
  });

  it('duplicates several widgets, ignoring ones inside another selected widget', () => {
    const doc = sample();
    const r = doc.duplicate(['grid-1', 'box-1', 'btn-1']);
    const d = ok(r);
    expect(ids(d)).toEqual(['btn-1', 'button-1', 'box-1', 'flex-container-1', 'disp-1']);
    expect(r.created).toEqual(['button-1', 'flex-container-1']);
    refused(doc.duplicate(['view-root']), doc, 'refused');
    refused(doc.duplicate(['zzz']), doc, 'not-found');
  });

  it('copies event links whose trigger is copied and whose handler is copied or a data source', () => {
    let doc = sample();
    doc = ok(doc.addEvent({ TriggerArea: 'UI', TriggerId: 'input-1', TriggerEvent: 'EnterPressed', HandlerArea: 'UI', HandlerId: 'grid-1', HandlerService: 'ClearSelection' }));
    // Handler outside the copy and not a data source: not copied.
    doc = ok(doc.addEvent({ TriggerArea: 'UI', TriggerId: 'input-1', TriggerEvent: 'Changed', HandlerArea: 'UI', HandlerId: 'btn-1', HandlerService: 'Focus' }));
    const r = doc.duplicate(['box-1']);
    const d = ok(r);
    expect(d.content.Events.map((e) => e.Id)).toEqual(['e-1', 'e-2', 'e-3', 'e-4']);
    expect(d.content.Events[3]).toMatchObject({ TriggerId: 'text-input-1', HandlerId: 'data-table-1' });
    // The button's Clicked runs the data source: a duplicated button keeps it.
    const b = ok(d.duplicate(['btn-1']));
    expect(b.content.Events.at(-1)).toMatchObject({ Id: 'e-5', TriggerId: 'button-1', TriggerEvent: 'Clicked', HandlerArea: 'Data', HandlerId: 'Machines' });
  });

  it('copy gives a plain clipboard that survives JSON and pastes into another view with new ids', () => {
    const doc = sample();
    const { clipboard, error } = doc.copy(['box-1']);
    expect(error).toBeUndefined();
    expect(clipboard!.format).toBe(CLIPBOARD_FORMAT);
    expect(clipboard!.bindings.map((b) => b.Id)).toEqual(['b-1', 'b-2']);
    const text = JSON.stringify(clipboard);
    expect(Object.isFrozen(clipboard!.widgets[0])).toBe(false);

    const other = ok(ViewDocument.empty({ catalog }).addWidget('button', 'view-root'));
    const r = other.paste(JSON.parse(text), 'view-root', 0);
    const d = ok(r);
    expect(ids(d)).toEqual(['flex-container-1', 'button-1']);
    expect(ids(d, 'flex-container-1')).toEqual(['data-table-1', 'text-input-1']);
    // b-1 comes from the data source Machines, which the other view does not have: dropped.
    expect(d.content.DataBindings).toEqual([{ ...doc.content.DataBindings[1], Id: 'b-1', SourceId: 'data-table-1', TargetId: 'text-input-1' }]);
    // Pasting into the same view again gives fresh ids again.
    const again = ok(d.paste(JSON.parse(text), 'view-root'));
    expect(ids(again)).toEqual(['flex-container-1', 'button-1', 'flex-container-2']);
  });

  it('paste keeps sources that exist, drops bindings that leave the pasted set and refuses bad clipboards', () => {
    const doc = sample();
    const clip = doc.copy(['grid-1']).clipboard!;
    expect(clip.bindings.map((b) => b.Id)).toEqual(['b-1']);
    // b-2 goes out of the pasted set (target input-1), e-1 is triggered outside it, junk is junk: all dropped.
    const tampered = { ...clip, bindings: [...clip.bindings, doc.content.DataBindings[1], { junk: true }], events: [doc.content.Events[0]] };
    const d = ok(doc.paste(tampered, 'view-root'));
    expect(d.content.DataBindings.slice(2)).toEqual([{ ...doc.content.DataBindings[0], Id: 'b-3', TargetId: 'data-table-1' }]);
    expect(d.content.Events).toBe(doc.content.Events);
    // Into a view without that data source: the binding is dropped.
    const empty = ok(ViewDocument.empty({ catalog }).paste(clip, 'view-root'));
    expect(empty.content.DataBindings).toEqual([]);
    refused(doc.paste({ format: 'x' }, 'view-root'), doc, 'invalid');
    refused(doc.paste({ ...clip, widgets: [] }, 'view-root'), doc, 'invalid');
    refused(doc.paste({ ...clip, widgets: [{ Properties: { Id: '1x', Type: 'button' }, Widgets: [] }] }, 'view-root'), doc, 'invalid');
    refused(doc.paste({ ...clip, widgets: [{ Properties: { Id: 'a', Type: 'button' }, Widgets: [{ Properties: { Id: 'b', Type: 'button' }, Widgets: [] }] }] }, 'view-root'), doc, 'refused');
    refused(doc.paste(clip, 'btn-1'), doc, 'refused');
    refused(doc.paste(clip, 'zzz'), doc, 'not-found');
    expect(doc.copy(['view-root']).error!.code).toBe('refused');
  });
});

describe('data sources', () => {
  it('adds with defaults and a generated id', () => {
    const doc = sample();
    const r = doc.addDataSource('Live', { SourceType: 'ASSET_ATTRIBUTES', Config: { assetId: 'a1' } });
    const d = ok(r);
    expect(r.created).toEqual(['Live']);
    expect(d.content.Data['Live']).toEqual({
      Id: 'ds-2', SourceType: 'ASSET_ATTRIBUTES', Config: { assetId: 'a1' }, AutoLoad: false, LiveWebSocket: false,
      RefreshIntervalSec: 0, Parameters: {},
    });
    expect(d.content.Data['Machines']).toBe(doc.content.Data['Machines']);
    expect(ok(d.addDataSource('W', { SourceType: 'ATTRIBUTE_WRITE', Id: 'write' })).content.Data['W']!.Id).toBe('write');
  });

  it('refuses bad keys, duplicates and bad members', () => {
    const doc = sample();
    refused(doc.addDataSource('Machines', { SourceType: 'ASSET_QUERY' }), doc, 'duplicate');
    refused(doc.addDataSource('bad-key', { SourceType: 'ASSET_QUERY' }), doc, 'invalid');
    refused(doc.addDataSource('X', { SourceType: 'SQL' as never }), doc, 'invalid');
    refused(doc.addDataSource('X', { SourceType: 'ASSET_QUERY', Cache: true } as never), doc, 'invalid');
    refused(doc.addDataSource('X', { SourceType: 'ASSET_QUERY', RefreshIntervalSec: 86401 }), doc, 'invalid');
    refused(doc.addDataSource('X', { SourceType: 'ASSET_QUERY', AutoLoad: 'yes' as never }), doc, 'invalid');
    refused(doc.addDataSource('X', { SourceType: 'ASSET_QUERY', Id: 'ds-1' }), doc, 'duplicate');
  });

  it('updates by merging Config and Parameters; the id is immutable', () => {
    const doc = sample();
    const d = ok(doc.updateDataSource('Machines', { Config: { assetTypes: ['ThingAsset'], parentId: null }, RefreshIntervalSec: 30 }));
    expect(d.content.Data['Machines']!.Config).toEqual({ assetTypes: ['ThingAsset'], parentId: null });
    const d2 = ok(d.updateDataSource('Machines', { Config: { parentId: undefined } }));
    expect(d2.content.Data['Machines']!.Config).toEqual({ assetTypes: ['ThingAsset'] });
    expect(d2.updateDataSource('Machines', { RefreshIntervalSec: 30 }).changed).toBe(false);
    refused(doc.updateDataSource('Machines', { Id: 'x' } as never), doc, 'refused');
    refused(doc.updateDataSource('Nope', { AutoLoad: true }), doc, 'not-found');
    refused(doc.updateDataSource('Machines', { RefreshIntervalSec: 1.5 }), doc, 'invalid');
  });

  it('removes with its bindings and event links in one result', () => {
    const doc = sample();
    const r = doc.removeDataSource('Machines');
    const d = ok(r);
    expect(r.removed!.dataSources).toEqual(['Machines']);
    expect(r.removed!.bindings.map((b) => b.Id)).toEqual(['b-1']);
    expect(r.removed!.events.map((e) => e.Id)).toEqual(['e-1']);
    expect(d.content.DataBindings.map((b) => b.Id)).toEqual(['b-2']);
    refused(doc.removeDataSource('Nope'), doc, 'not-found');
  });
});

const toDisp: NewBinding = { SourceArea: 'UI', SourceId: 'input-1', SourceProperty: 'Text', SourceBaseType: 'STRING',
  TargetArea: 'UI', TargetId: 'disp-1', TargetProperty: 'Value', TargetBaseType: 'ANY' };

describe('bindings and event links', () => {
  it('adds a binding with a generated id', () => {
    const doc = sample();
    const r = doc.addBinding(toDisp);
    const d = ok(r);
    expect(r.created).toEqual(['b-3']);
    expect(r.replaced).toBeUndefined();
    expect(d.content.DataBindings.at(-1)).toEqual({ Id: 'b-3', ...toDisp });
    expect(d.content.DataBindings[0]).toBe(doc.content.DataBindings[0]);
  });

  it('replaces the binding that fed the same target and reports it', () => {
    const doc = sample();
    const other: NewBinding = { SourceArea: 'View', SourceId: 'view-root', SourceProperty: 'assetId', SourceBaseType: 'STRING',
      TargetArea: 'UI', TargetId: 'input-1', TargetProperty: 'Text', TargetBaseType: 'STRING' };
    expect(bindingOfTarget(doc, 'UI', 'input-1', 'Text')?.Id).toBe('b-2');
    const r = doc.addBinding(other);
    const d = ok(r);
    expect(r.replaced?.Id).toBe('b-2');
    expect(r.removed?.bindings.map((b) => b.Id)).toEqual(['b-2']);
    expect(d.content.DataBindings.map((b) => b.Id)).toEqual(['b-1', 'b-3']);
    expect(bindingOfTarget(d, 'UI', 'input-1', 'Text')?.SourceArea).toBe('View');
    const same = { ...doc.content.DataBindings[0]! } as Partial<Binding>;
    delete same.Id;
    expect(doc.addBinding(same as NewBinding).changed).toBe(false);
  });

  it('refuses bindings the server would reject', () => {
    const doc = sample();
    refused(doc.addBinding({ ...toDisp, TargetArea: 'Session', TargetId: 'Session' }), doc, 'refused');
    refused(doc.addBinding({ ...toDisp, SourceArea: 'Global' as never }), doc, 'invalid');
    refused(doc.addBinding({ ...toDisp, TargetId: 'zzz' }), doc, 'not-found');
    refused(doc.addBinding({ ...toDisp, SourceArea: 'Data', SourceId: 'Nope' }), doc, 'not-found');
    refused(doc.addBinding({ ...toDisp, SourceArea: 'View', SourceId: 'view-root', SourceProperty: 'machineId' }), doc, 'not-found');
    refused(doc.addBinding({ ...toDisp, SourceArea: 'View', SourceId: 'btn-1', SourceProperty: 'assetId' }), doc, 'not-found');
    refused(doc.addBinding({ ...toDisp, SourceArea: 'Session', SourceId: 'User', SourceProperty: 'username' }), doc, 'not-found');
    refused(doc.addBinding({ ...toDisp, SourceProperty: 'a..b' }), doc, 'invalid');
    refused(doc.addBinding({ ...toDisp, SourceBaseType: 'TEXT' as never }), doc, 'invalid');
    refused(doc.addBinding({ ...toDisp, SourceBaseType: 'DATATABLE', TargetBaseType: 'NUMBER' }), doc, 'refused');
    refused(doc.addBinding({ ...toDisp, TargetId: 'input-1', TargetProperty: 'Text', TargetBaseType: 'STRING' }), doc, 'refused');
    refused(doc.addBinding({ ...toDisp, Id: 'e-1' }), doc, 'duplicate');
    refused(doc.addBinding({ ...toDisp, Id: '1b' }), doc, 'invalid');
    refused(doc.addBinding({ ...toDisp, Mode: 'twoWay' } as never), doc, 'invalid');
  });

  it('removes a binding', () => {
    const doc = sample();
    const r = doc.removeBinding('b-1');
    expect(ok(r).content.DataBindings.map((b) => b.Id)).toEqual(['b-2']);
    expect(r.removed!.bindings.map((b) => b.Id)).toEqual(['b-1']);
    refused(doc.removeBinding('b-9'), doc, 'not-found');
  });

  it('adds and removes event links; a duplicate pair is refused', () => {
    const doc = sample();
    const link = { TriggerArea: 'View' as const, TriggerId: 'view-root', TriggerEvent: 'Loaded', HandlerArea: 'UI' as const, HandlerId: 'input-1', HandlerService: 'Clear' };
    const r = doc.addEvent(link);
    const d = ok(r);
    expect(r.created).toEqual(['e-2']);
    expect(d.content.Events.at(-1)).toEqual({ Id: 'e-2', ...link });
    refused(d.addEvent(link), d, 'duplicate');
    refused(doc.addEvent({ ...link, TriggerArea: 'Session' as never }), doc, 'invalid');
    refused(doc.addEvent({ ...link, HandlerId: 'zzz' }), doc, 'not-found');
    refused(doc.addEvent({ ...link, TriggerEvent: 'loaded' }), doc, 'invalid');
    refused(doc.addEvent({ ...link, Id: 'b-1' }), doc, 'duplicate');
    const removed = d.removeEvent('e-1');
    expect(ok(removed).content.Events.map((e) => e.Id)).toEqual(['e-2']);
    refused(doc.removeEvent('e-9'), doc, 'not-found');
  });
});

describe('setParameters', () => {
  it('replaces the parameters and removes bindings of parameters that are gone', () => {
    let doc = sample();
    doc = ok(doc.addBinding({ SourceArea: 'View', SourceId: 'view-root', SourceProperty: 'assetId', SourceBaseType: 'STRING',
      TargetArea: 'Data', TargetId: 'Machines', TargetProperty: 'Parameters.parentId', TargetBaseType: 'STRING' }));
    const kept = ok(doc.setParameters({ assetId: { baseType: 'STRING', required: true }, from: { baseType: 'DATETIME', default: '2026-01-01T00:00:00Z' } }));
    expect(kept.content).toBe(doc.content);
    const r = kept.setParameters({});
    const d = ok(r);
    expect(r.removed!.bindings.map((b) => b.SourceProperty)).toEqual(['assetId']);
    expect(d.parameters).toEqual({});
    expect(kept.setParameters({ ...kept.parameters }).changed).toBe(false);
  });

  it('refuses parameters the server would reject', () => {
    const doc = sample();
    refused(doc.setParameters({ 'bad name': { baseType: 'STRING' } }), doc, 'invalid');
    refused(doc.setParameters({ a: { baseType: 'TEXT' as never } }), doc, 'invalid');
    refused(doc.setParameters({ a: { baseType: 'NUMBER', default: 'x' } }), doc, 'invalid');
    refused(doc.setParameters({ a: { baseType: 'DATETIME', default: '2026-01-01' } }), doc, 'invalid');
    refused(doc.setParameters({ a: { baseType: 'STRING', extra: 1 } as never }), doc, 'invalid');
  });
});

describe('selectors', () => {
  it('navigate the tree', () => {
    const doc = sample();
    expect(nodeById(doc, 'grid-1')!.Properties.Type).toBe('data-table');
    expect(nodeById(doc, 'zzz')).toBeUndefined();
    expect(parentOf(doc, 'grid-1')!.Properties.Id).toBe('box-1');
    expect(parentOf(doc, 'view-root')).toBeUndefined();
    expect(pathTo(doc, 'input-1').map((n) => n.Properties.Id)).toEqual(['view-root', 'box-1', 'input-1']);
    expect(pathTo(doc, 'zzz')).toEqual([]);
    expect(childrenOf(doc.content, 'box-1').map((n) => n.Properties.Id)).toEqual(['grid-1', 'input-1']);
    expect(childrenOf(doc, 'zzz')).toEqual([]);
  });

  it('list the bindings and events of a widget, a data source or the view', () => {
    let doc = sample();
    doc = ok(doc.addBinding({ SourceArea: 'View', SourceId: 'view-root', SourceProperty: 'assetId', SourceBaseType: 'STRING',
      TargetArea: 'UI', TargetId: 'disp-1', TargetProperty: 'Value', TargetBaseType: 'ANY' }));
    expect(bindingsOf(doc, 'grid-1').map((b) => b.Id)).toEqual(['b-1', 'b-2']);
    expect(bindingsOf(doc, 'Machines').map((b) => b.Id)).toEqual(['b-1']);
    expect(bindingsOf(doc, { area: 'View', id: 'view-root' }).map((b) => b.Id)).toEqual(['b-3']);
    expect(bindingsOf(doc, { area: 'UI', id: 'view-root' })).toEqual([]);
    expect(eventsOf(doc, 'btn-1').map((e) => e.Id)).toEqual(['e-1']);
    expect(eventsOf(doc, { area: 'Data', id: 'Machines' }).map((e) => e.Id)).toEqual(['e-1']);
    expect(eventsOf(doc, 'grid-1')).toEqual([]);
  });

  it('canAccept explains a refusal', () => {
    const doc = sample();
    expect(canAccept(doc, 'box-1', 'button', catalog)).toEqual({ ok: true });
    expect(canAccept(doc, 'btn-1', 'button', catalog)).toEqual({ ok: false, code: 'refused', reason: 'Button is not a container.' });
    expect(canAccept(doc, 'zzz', 'button', catalog)).toMatchObject({ ok: false, code: 'not-found' });
    expect(canAccept(doc, 'box-1', 'button', catalog, 'box-1')).toMatchObject({ ok: false, reason: expect.stringMatching(/itself/) });
    expect(canAccept(doc, 'box-1', 'flex-container', catalog, 'view-root')).toMatchObject({ ok: false, reason: 'The root widget cannot be moved.' });
    expect(canAccept(doc, 'view-root', 'data-table', catalog, 'grid-1')).toEqual({ ok: true });
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('History', () => {
  function clock(): { now: () => number; advance: (ms: number) => void } {
    let t = 1000;
    return { now: () => t, advance: (ms) => { t += ms; } };
  }

  it('undoes and redoes with labels; a new command drops the redo branch', () => {
    const c = clock();
    const doc = sample();
    const h = new History(doc, { now: c.now });
    expect(h.canUndo()).toBe(false);
    const r1 = doc.addWidget('button', 'view-root');
    expect(h.record(r1)).toBe(true);
    const r2 = r1.document.removeWidgets(['btn-1']);
    h.record(r2);
    expect(h.undoLabel()).toBe('Delete btn-1');
    expect(h.undo()).toBe(r1.document);
    expect(h.redoLabel()).toBe('Delete btn-1');
    expect(h.undo()).toBe(doc);
    expect(h.undo()).toBeUndefined();
    expect(h.redo()).toBe(r1.document);
    expect(h.canRedo()).toBe(true);
    h.record(r1.document.setProperty('btn-1', 'Label', 'x'));
    expect(h.canRedo()).toBe(false);
    expect(h.entries().map((e) => e.label)).toEqual(['Opened', 'Add Button', 'Change Label of btn-1']);
  });

  it('ignores unchanged and refused results', () => {
    const doc = sample();
    const h = new History(doc);
    expect(h.record(doc.setProperty('btn-1', 'Label', 'Go'))).toBe(false);
    expect(h.record(doc.removeWidgets(['view-root']))).toBe(false);
    expect(h.entries().length).toBe(1);
  });

  it('merges setProperty on the same node and property within 500 ms', () => {
    const c = clock();
    let doc = sample();
    const initial = doc;
    const h = new History(doc, { now: c.now });
    for (const text of ['R', 'Ru', 'Run']) {
      const r = doc.setProperty('btn-1', 'Label', text);
      h.record(r);
      doc = r.document;
      c.advance(400);
    }
    expect(h.entries().length).toBe(2);
    expect(h.document).toBe(doc);
    c.advance(200); // 600 ms since the last edit
    const late = doc.setProperty('btn-1', 'Label', 'Run!');
    h.record(late);
    expect(h.entries().length).toBe(3);
    const other = late.document.setProperty('btn-1', 'Disabled', true);
    h.record(other);
    expect(h.entries().length).toBe(4);
    const otherNode = other.document.setProperty('disp-1', 'Label', 'x');
    h.record(otherNode);
    expect(h.entries().length).toBe(5);
    expect(h.undo()).toBe(other.document);
    expect(h.undo()).toBe(late.document);
    expect(h.undo()).toBe(doc);
    expect(h.undo()).toBe(initial);
    expect(h.canUndo()).toBe(false);
  });

  it('does not merge after an undo, a redo or a save', () => {
    const c = clock();
    const doc = sample();
    const h = new History(doc, { now: c.now });
    const a = doc.setProperty('btn-1', 'Label', 'a');
    h.record(a);
    h.markSaved();
    const b = a.document.setProperty('btn-1', 'Label', 'b');
    h.record(b);
    expect(h.entries().length).toBe(3);
    h.undo();
    h.redo();
    h.record(b.document.setProperty('btn-1', 'Label', 'c'));
    expect(h.entries().length).toBe(4);
  });

  it('keeps at least 50 entries and drops the oldest beyond the limit', () => {
    let doc = sample();
    const h = new History(doc, { limit: 10 });
    for (let i = 0; i < 120; i++) {
      const r = doc.setProperty('btn-1', `P${i}`, i);
      h.record(r);
      doc = r.document;
    }
    expect(h.entries().length).toBe(51);
    let undos = 0;
    while (h.undo()) undos++;
    expect(undos).toBe(50);
    expect(nodeById(h.document, 'btn-1')!.Properties['P69']).toBe(69);
    expect(nodeById(h.document, 'btn-1')!.Properties['P70']).toBeUndefined();
  });

  it('markSaved / isDirty follow the saved document, also through undo', () => {
    const doc = sample();
    const h = new History(doc);
    expect(h.isDirty()).toBe(false);
    h.record(doc.setProperty('btn-1', 'Label', 'x'));
    expect(h.isDirty()).toBe(true);
    h.undo();
    expect(h.isDirty()).toBe(false);
    h.redo();
    h.markSaved();
    expect(h.isDirty()).toBe(false);
    expect(h.entries().map((e) => [e.saved, e.current])).toEqual([[false, false], [true, true]]);
    h.undo();
    expect(h.isDirty()).toBe(true);
    expect(h.entries()[1]!.undone).toBe(true);
    expect(h.goTo(1)).toBe(h.document);
    expect(h.isDirty()).toBe(false);
    expect(h.goTo(7)).toBeUndefined();
  });

  it('restores the builder state (selection) stored with an entry', () => {
    const doc = sample();
    const h = new History<string[]>(doc, {}, []);
    const r = doc.addWidget('button', 'view-root');
    h.record(r, r.created);
    expect(h.state).toEqual(['button-1']);
    h.undo();
    expect(h.state).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Property test: random command sequences

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('random command sequences', () => {
  const TYPES = ['button', 'text-input', 'data-table', 'value-display', 'flex-container', 'grid-container', 'unknown-type'];

  function randomCommand(doc: ViewDocument, rand: () => number, clipboard: unknown): CommandResult {
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
    const nodeIds = [...doc.content.UI.Widgets.length ? collect(doc) : ['view-root'], 'missing'];
    const keys = [...Object.keys(doc.content.Data), 'Missing'];
    const props = ['Label', 'Text', 'Value', 'Data', 'SelectedRow', 'SelectedRow.name', 'PageSize', 'Visible', 'Nope'];
    const types = ['STRING', 'NUMBER', 'ANY', 'DATATABLE', 'JSON', 'BOOLEAN'] as const;
    const endpoint = (): { area: 'UI' | 'Data' | 'View' | 'Session'; id: string; property: string } => {
      const k = rand();
      if (k < 0.55) return { area: 'UI', id: pick(nodeIds), property: pick(props) };
      if (k < 0.8) return { area: 'Data', id: pick(keys), property: pick(['rows', 'count', 'Parameters.assetId', 'Parameters.parentId']) };
      if (k < 0.92) return { area: 'View', id: pick(['view-root', 'btn-1']), property: pick(['assetId', 'from', 'nope']) };
      return { area: 'Session', id: 'Session', property: pick(['username', 'roles']) };
    };
    switch (Math.floor(rand() * 16)) {
      case 0:
      case 1: return doc.addWidget(pick(TYPES), pick(nodeIds), Math.floor(rand() * 4) - 1, rand() < 0.5 ? { Label: 'x' } : {});
      case 2: return doc.moveWidget(pick(nodeIds), pick(nodeIds), Math.floor(rand() * 4));
      case 3: return doc.removeWidgets([pick(nodeIds), ...(rand() < 0.3 ? [pick(nodeIds)] : [])]);
      case 4: return doc.setProperty(pick(nodeIds), pick(['Label', 'Gap', 'Id', 'Style']), rand() < 0.2 ? undefined : Math.floor(rand() * 3));
      case 5: return doc.setLayout(pick(nodeIds), { Width: rand() < 0.5 ? 100 : null, Visible: rand() < 0.5 });
      case 6: return doc.duplicate([pick(nodeIds), ...(rand() < 0.3 ? [pick(nodeIds)] : [])]);
      case 7: return doc.paste(clipboard ?? { format: 'nothing' }, pick(nodeIds), Math.floor(rand() * 3));
      case 8: return doc.addDataSource(pick(['A', 'B', 'Machines', 'bad-key']),
        { SourceType: pick(['ASSET_QUERY', 'ASSET_ATTRIBUTES', 'ATTRIBUTE_WRITE'] as const), AutoLoad: rand() < 0.5 });
      case 9: return doc.updateDataSource(pick(keys), { RefreshIntervalSec: Math.floor(rand() * 3) * 10, Config: { assetId: rand() < 0.5 ? 'a' : undefined } });
      case 10: return doc.removeDataSource(pick(keys));
      case 11:
      case 12: {
        const s = endpoint();
        const t = endpoint();
        return doc.addBinding({ SourceArea: s.area, SourceId: s.id, SourceProperty: s.property, SourceBaseType: pick(types),
          TargetArea: t.area, TargetId: t.id, TargetProperty: t.property, TargetBaseType: pick(types) });
      }
      case 13: return doc.removeBinding(pick([...doc.content.DataBindings.map((b) => b.Id), 'b-99']));
      case 14: {
        if (rand() < 0.5) return doc.removeEvent(pick([...doc.content.Events.map((e) => e.Id), 'e-99']));
        const trig = rand() < 0.6 ? { a: 'UI' as const, id: pick(nodeIds) } : { a: 'Data' as const, id: pick(keys) };
        const hand = rand() < 0.6 ? { a: 'Data' as const, id: pick(keys) } : { a: 'UI' as const, id: pick(nodeIds) };
        return doc.addEvent({ TriggerArea: trig.a, TriggerId: trig.id, TriggerEvent: pick(['Clicked', 'Loaded']),
          HandlerArea: hand.a, HandlerId: hand.id, HandlerService: pick(['Execute', 'Clear']) });
      }
      default: return doc.setParameters(rand() < 0.5 ? { assetId: { baseType: 'STRING' } } : { from: { baseType: 'DATETIME' } });
    }
  }

  function collect(doc: ViewDocument): string[] {
    const out: string[] = [];
    const visit = (n: ViewContent['UI']): void => { out.push(n.Properties.Id); n.Widgets.forEach(visit); };
    visit(doc.content.UI);
    return out;
  }

  // 9000 steps, CPU bound: about 2 s alone, more while the other test files run in parallel workers.
  it('keeps the structure valid, leaves no orphan, and undoing everything restores the original exactly', { timeout: 20_000 }, () => {
    const stats = { cascades: 0, bindingsAdded: 0, replaced: 0, copiedLinks: 0, refused: 0 };
    for (let seed = 1; seed <= 150; seed++) {
      const rand = rng(seed);
      const start = sample();
      const original = start.serialize();
      const h = new History(start, { limit: 1000 });
      let doc = start;
      let clipboard: unknown;
      let applied = 0;
      for (let step = 0; step < 60; step++) {
        if (rand() < 0.1) clipboard = JSON.parse(JSON.stringify(doc.copy([collect(doc)[1] ?? 'view-root']).clipboard ?? null));
        let r: CommandResult;
        expect(() => { r = randomCommand(doc, rand, clipboard); }).not.toThrow();
        r = r!;
        if (r.error) expect(r.document).toBe(doc);
        if (h.record(r)) applied++;
        if (r.error) stats.refused++;
        if ((r.removed?.bindings.length ?? 0) + (r.removed?.events.length ?? 0) > 0 && !r.replaced) stats.cascades++;
        if (r.replaced) stats.replaced++;
        if (r.changed && r.label.startsWith('Bind ')) stats.bindingsAdded++;
        if (r.changed && r.idMap) {
          const before = doc.content.DataBindings.length + doc.content.Events.length;
          const after = r.document.content.DataBindings.length + r.document.content.Events.length;
          if (after > before) stats.copiedLinks++;
        }
        doc = r.document;
        const problems = checkStructure(doc.content, { realm: 'master', parameterNames: Object.keys(doc.parameters) });
        expect(problems, `seed ${seed} step ${step} ${r.label}`).toEqual([]);
        // No orphan: every endpoint of every binding and link exists.
        const nodeSet = new Set(collect(doc));
        for (const b of doc.content.DataBindings) {
          for (const [area, id] of [[b.SourceArea, b.SourceId], [b.TargetArea, b.TargetId]] as const) {
            if (area === 'UI') expect(nodeSet.has(id)).toBe(true);
            if (area === 'Data') expect(id in doc.content.Data).toBe(true);
          }
        }
        for (const e of doc.content.Events) {
          for (const [area, id] of [[e.TriggerArea, e.TriggerId], [e.HandlerArea, e.HandlerId]] as const) {
            if (area === 'UI') expect(nodeSet.has(id)).toBe(true);
            if (area === 'Data') expect(id in doc.content.Data).toBe(true);
          }
        }
      }
      const final = doc.serialize();
      expect(applied).toBeGreaterThan(5);
      while (h.undo()) { /* all the way back */ }
      expect(h.document.serialize()).toBe(original);
      expect(start.serialize()).toBe(original);
      while (h.redo()) { /* and forward again */ }
      expect(h.document.serialize()).toBe(final);
    }
    // The sequences reach the interesting paths, not only refusals.
    expect(stats.cascades).toBeGreaterThan(20);
    expect(stats.bindingsAdded).toBeGreaterThan(20);
    expect(stats.replaced).toBeGreaterThan(0);
    expect(stats.copiedLinks).toBeGreaterThan(0);
    expect(stats.refused).toBeGreaterThan(100);
  });
});
