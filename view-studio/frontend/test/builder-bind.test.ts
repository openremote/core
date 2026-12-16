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

/** Drag to bind candidate lists over the built-in manifests (docs/views.md, "The View Builder"). */
import { describe, expect, it } from 'vitest';
import {
  acceptingWidgets, assetOriginOf, attributeBaseType, attributeFieldsOf, bindingFor, customPath, deliverAsOptions,
  endpointText, eventLinkFor, fieldsOfValue, knownFieldInfo, knownFields, pathOptions, servicesOn, targetsOnData, targetsOnParameters, targetsOnWidget, type ValueDrag,
} from '../src/builder/bind.js';
import { mapServerProblems } from '../src/builder/server-problems.js';
import { ViewDocument, createCatalog, validate, type Candidate } from '../src/builder/model/index.js';
import { conversion } from '../src/core/base-types.js';
import { normalizeManifest } from '../src/core/manifest.js';

const raw = import.meta.glob<string>('../../backend/src/main/resources/builtin/*/manifest.json', { query: '?raw', import: 'default', eager: true });
const catalog = createCatalog({ widgets: Object.values(raw).map((text) => normalizeManifest(JSON.parse(text))), realm: 'master' });

function gateDocument(): ViewDocument {
  const content = {
    schemaVersion: 1,
    UI: { Properties: { Id: 'root', Type: 'flex-container', Area: 'View' }, Widgets: [
      { Properties: { Id: 'table', Type: 'data-table', Area: 'UI' }, Widgets: [] },
      { Properties: { Id: 'temp', Type: 'value-display', Area: 'UI', DisplayLabel: 'Temperature' }, Widgets: [] },
      { Properties: { Id: 'chart', Type: 'echarts-chart', Area: 'UI' }, Widgets: [] },
      { Properties: { Id: 'input', Type: 'text-input', Area: 'UI' }, Widgets: [] },
      { Properties: { Id: 'send', Type: 'button', Area: 'UI' }, Widgets: [] },
    ] },
    Data: {
      Machines: { Id: 'ds-1', SourceType: 'ASSET_QUERY', Config: { attributes: ['temperature'] }, AutoLoad: true, LiveWebSocket: false, RefreshIntervalSec: 0, Parameters: {} },
      Attrs: { Id: 'ds-2', SourceType: 'ASSET_ATTRIBUTES', Config: { attributes: ['temperature', 'power'] }, AutoLoad: true, LiveWebSocket: true, RefreshIntervalSec: 0, Parameters: {} },
      Write: { Id: 'ds-3', SourceType: 'ATTRIBUTE_WRITE', Config: { attributeName: 'setpoint' }, AutoLoad: false, LiveWebSocket: false, RefreshIntervalSec: 0, Parameters: {} },
    },
    DataBindings: [
      { Id: 'b-1', SourceArea: 'Data', SourceId: 'Machines', SourceProperty: 'rows', SourceBaseType: 'DATATABLE', TargetArea: 'UI', TargetId: 'table', TargetProperty: 'Data', TargetBaseType: 'DATATABLE' },
    ],
    Events: [],
  };
  return ViewDocument.from(content, { catalog, parameters: { assetId: { baseType: 'STRING' } } });
}

const rows: ValueDrag = { kind: 'value', area: 'Data', id: 'Machines', property: 'rows', baseType: 'DATATABLE', label: 'Machines . rows' };
const selected: ValueDrag = { kind: 'value', area: 'UI', id: 'table', property: 'SelectedRow', baseType: 'JSON', label: 'table . SelectedRow' };
const values: ValueDrag = { kind: 'value', area: 'Data', id: 'Attrs', property: 'values', baseType: 'JSON', label: 'Attrs . values' };
const text: ValueDrag = { kind: 'value', area: 'UI', id: 'input', property: 'Text', baseType: 'STRING', label: 'input . Text' };
const props = (cs: Candidate[]): string[] => cs.map((c) => c.property);

describe('drag to bind', () => {
  it('highlights the widgets with a compatible target', () => {
    const doc = gateDocument();
    expect([...acceptingWidgets(doc, catalog, rows)].sort()).toEqual(['chart', 'table', 'temp']);
    expect([...acceptingWidgets(doc, catalog, text)].sort()).toEqual(['chart', 'input', 'root', 'send', 'table', 'temp']);
    expect([...acceptingWidgets(doc, catalog, { kind: 'event', area: 'UI', id: 'send', event: 'Clicked', label: '' })].sort()).toEqual(['chart', 'input', 'table']);
  });

  it('lists the compatible properties of the drop widget with their types', () => {
    const doc = gateDocument();
    const onTable = targetsOnWidget(doc, catalog, rows, 'table');
    expect(props(onTable)).toEqual(['Data', 'Columns']);
    // Data is fed already: the popover asks before replacing it.
    expect(onTable[0]?.boundBy?.Id).toBe('b-1');
    expect(onTable[0]?.baseType).toBe('DATATABLE');
    expect(props(targetsOnWidget(doc, catalog, rows, 'send'))).toEqual([]);
    expect(props(targetsOnWidget(doc, catalog, text, 'send'))).toEqual(['Label', 'Disabled', 'Variant', 'Visible']);
    expect(targetsOnWidget(doc, catalog, text, 'send').find((c) => c.property === 'Disabled')?.conversion).toBe('conditional');
    // A widget's own source property is not offered as its own target.
    expect(props(targetsOnWidget(doc, catalog, text, 'input'))).not.toContain('Text');
  });

  it('offers sub paths for DATATABLE and JSON sources from the descriptor, the config and the table bound in', () => {
    const doc = gateDocument();
    expect(knownFields(doc, catalog, 'Data', 'Machines', 'rows')).toEqual(['id', 'name', 'type', 'parentId', 'createdOn', 'temperature']);
    expect(knownFields(doc, catalog, 'Data', 'Attrs', 'values')).toEqual(['temperature', 'power']);
    expect(knownFields(doc, catalog, 'Data', 'Attrs', 'live')).toEqual(['timestamp', 'temperature', 'power']);
    // SelectedRow of the table: the fields of the rows bound into its Data.
    expect(knownFields(doc, catalog, 'UI', 'table', 'SelectedRow')).toEqual(['id', 'name', 'type', 'parentId', 'createdOn', 'temperature']);
    expect(knownFields(doc, catalog, 'UI', 'temp', 'Value')).toEqual([]);
    // A test result adds the fields it has.
    expect(knownFields(doc, catalog, 'Data', 'Attrs', 'values', { Attrs: { values: { temperature: 1, humidity: 2 } } })).toEqual(['temperature', 'power', 'humidity']);
    expect(fieldsOfValue([{ a: 1 }, { b: 2, 'bad key': 3 }], 'DATATABLE')).toEqual(['a', 'b']);
    expect(fieldsOfValue({ columns: [{ name: 'x' }], rows: [{ y: 1 }] }, 'DATATABLE')).toEqual(['x', 'y']);

    const sel = pathOptions(selected, knownFields(doc, catalog, 'UI', 'table', 'SelectedRow'));
    expect(sel.map((o) => [o.path, o.baseType])).toEqual([['SelectedRow', 'JSON'], ['SelectedRow.id', 'ANY'], ['SelectedRow.name', 'ANY'],
      ['SelectedRow.type', 'ANY'], ['SelectedRow.parentId', 'ANY'], ['SelectedRow.createdOn', 'ANY'], ['SelectedRow.temperature', 'ANY']]);
    expect(pathOptions(rows, ['id']).map((o) => o.path)).toEqual(['rows', 'rows[0].id']);
    expect(pathOptions(text, ['ignored']).map((o) => o.path)).toEqual(['Text']);
    expect(customPath(values, 'temperature')?.path).toBe('values.temperature');
    expect(customPath(values, '.a.b')?.path).toBe('values.a.b');
    expect(customPath(rows, '[2].name')?.path).toBe('rows[2].name');
    expect(customPath(values, 'a b')).toBeUndefined();
    expect(customPath(values, '')).toBeUndefined();
  });

  it('a sub path widens the targets: SelectedRow.id fits the asset id inputs, the whole row does not', () => {
    const doc = gateDocument();
    const id = pathOptions(selected, ['id'])[1];
    expect(props(targetsOnData(doc, catalog, selected, 'Attrs'))).toEqual(['Parameters.assetId']);
    expect(props(targetsOnData(doc, catalog, selected, 'Attrs', id))).toEqual(['Parameters.assetId']);
    expect(props(targetsOnData(doc, catalog, selected, 'Write', id))).toEqual(['Parameters.assetId', 'Parameters.attributeName', 'Parameters.value']);
    expect(props(targetsOnParameters(doc, catalog, selected, id))).toEqual(['assetId']);
    // A table cannot go into a STRING parameter.
    expect(props(targetsOnParameters(doc, catalog, rows))).toEqual([]);
    expect(props(targetsOnWidget(doc, catalog, values, 'temp', customPath(values, 'temperature')))).toContain('Value');
  });

  it('creates bindings, "deliver as" for ANY targets, and event links', () => {
    const doc = gateDocument();
    const value = targetsOnData(doc, catalog, text, 'Write').find((c) => c.property === 'Parameters.value') as Candidate;
    expect(deliverAsOptions('STRING', value, conversion)).toEqual(['ANY', 'NUMBER', 'STRING', 'BOOLEAN', 'JSON']);
    expect(deliverAsOptions('DATATABLE', value, conversion)).toEqual(['ANY', 'JSON']);
    const label = targetsOnWidget(doc, catalog, text, 'send').find((c) => c.property === 'Label') as Candidate;
    expect(deliverAsOptions('STRING', label, conversion)).toEqual(['STRING']);
    const b = bindingFor(text, pathOptions(text, [])[0]!, value, 'NUMBER');
    expect(b).toEqual({ SourceArea: 'UI', SourceId: 'input', SourceProperty: 'Text', SourceBaseType: 'STRING',
      TargetArea: 'Data', TargetId: 'Write', TargetProperty: 'Parameters.value', TargetBaseType: 'NUMBER' });
    const r = doc.addBinding(b);
    expect(r.error).toBeUndefined();
    // (The partial document of gateDocument() leaves the asset ids of Attrs and Write unbound: rule 18, not this binding.)
    expect(validate(r.document, catalog).filter((p) => p.severity === 'error' && p.rule !== 'required-input-missing')).toEqual([]);

    const services = servicesOn(doc, catalog, 'Data', 'Write');
    expect(services.map((s) => s.name)).toEqual(['Execute']);
    expect(servicesOn(doc, catalog, 'UI', 'table').map((s) => s.name)).toEqual(['ClearSelection', 'SelectFirstRow']);
    expect(eventLinkFor({ kind: 'event', area: 'UI', id: 'send', event: 'Clicked', label: '' }, services[0]!)).toEqual({
      TriggerArea: 'UI', TriggerId: 'send', TriggerEvent: 'Clicked', HandlerArea: 'Data', HandlerId: 'Write', HandlerService: 'Execute' });
    expect(endpointText(doc, catalog, 'UI', 'temp', 'Value')).toBe('Temperature (Value Display) . Value');
    expect(endpointText(doc, catalog, 'View', 'root', 'assetId')).toBe('parameter assetId');
  });
});

describe('server problems', () => {
  it('maps detail paths onto widgets, bindings, events, data sources and parameters', () => {
    const doc = gateDocument().addEvent({ TriggerArea: 'UI', TriggerId: 'send', TriggerEvent: 'Clicked', HandlerArea: 'Data', HandlerId: 'Write', HandlerService: 'Execute' }).document;
    const mapped = mapServerProblems([
      { path: 'content.UI.Widgets[2].Properties.Type', message: 'not published' },
      { path: 'content.DataBindings[0].TargetId', message: 'x' },
      { path: 'content.Events[0]', message: 'y' },
      { path: 'content.Data.Attrs.Config', message: 'z' },
      { path: 'parameters.assetId.default', message: 'w' },
      { path: 'content.UI', message: 'root' },
      { path: 'revision', message: 'other' },
    ], doc.content, 'fallback');
    expect(mapped.map(({ path: _p, message: _m, ...where }) => where)).toEqual([
      { widgetId: 'chart' }, { bindingId: 'b-1', widgetId: 'table' }, { eventId: 'e-1', widgetId: 'send' }, { dataKey: 'Attrs' },
      { parameter: 'assetId' }, { widgetId: 'root' }, {},
    ]);
    expect(mapServerProblems([], doc.content, 'fallback')).toEqual([{ path: '', message: 'fallback' }]);
  });
});

describe('known fields with their types', () => {
  it('types descriptor fields, configured attributes, samples and loaded attributes', () => {
    const doc = gateDocument();
    const info = knownFieldInfo(doc, catalog, 'Data', 'Machines', 'rows');
    expect(info.find((f) => f.name === 'id')?.baseType).toBe('STRING');
    expect(info.find((f) => f.name === 'createdOn')?.baseType).toBe('DATETIME');
    // A sample adds the type of the value it holds.
    const sampled = knownFieldInfo(doc, catalog, 'Data', 'Attrs', 'values', { Attrs: { values: { temperature: 1, ok: true } } });
    expect(sampled.find((f) => f.name === 'temperature')?.baseType).toBe('NUMBER');
    expect(sampled.find((f) => f.name === 'ok')?.baseType).toBe('BOOLEAN');
    // Loaded fields of the source's asset ("Load fields").
    const loaded = knownFieldInfo(doc, catalog, 'Data', 'Attrs', 'values', {}, { Attrs: [{ name: 'temperature', baseType: 'NUMBER' }, { name: 'power', baseType: 'NUMBER' }, { name: 'notes', baseType: 'STRING' }] });
    expect(loaded.map((f) => f.name)).toEqual(expect.arrayContaining(['temperature', 'power']));
    expect(loaded.find((f) => f.name === 'temperature')?.baseType).toBe('NUMBER');
    // The popover shows the type next to each field.
    const opts = pathOptions(values, loaded);
    expect(opts.find((o) => o.path === 'values.temperature')?.fieldType).toBe('NUMBER');
  });

  it('reads attribute names and value types of an asset', () => {
    expect(attributeFieldsOf({ attributes: { b: { type: 'number', value: 1 }, a: { type: 'text', value: 'x' }, c: { value: true } } }))
      .toEqual([{ name: 'a', baseType: 'STRING' }, { name: 'b', baseType: 'NUMBER' }, { name: 'c', baseType: 'BOOLEAN' }]);
    expect(attributeFieldsOf(undefined)).toEqual([]);
    expect(attributeBaseType('timestamp', 1)).toBe('DATETIME');
  });

  it('finds the asset of an asset attributes source', () => {
    const doc = gateDocument();
    // Not bound, nothing configured: only a test input names it.
    expect(assetOriginOf(doc, 'Attrs')).toBeUndefined();
    expect(assetOriginOf(doc, 'Attrs', { assetId: 'a7' })).toEqual({ kind: 'asset', assetId: 'a7' });
    // Bound from the table's selected row: the table is fed by the asset query Machines.
    const bound = ViewDocument.from({ ...doc.content, DataBindings: [...doc.content.DataBindings,
      { Id: 'b-2', SourceArea: 'UI', SourceId: 'table', SourceProperty: 'SelectedRow.id', SourceBaseType: 'ANY', TargetArea: 'Data', TargetId: 'Attrs', TargetProperty: 'Parameters.assetId', TargetBaseType: 'STRING' }] },
      { catalog, parameters: { assetId: { baseType: 'STRING' } } });
    expect(assetOriginOf(bound, 'Attrs')).toEqual({ kind: 'query', key: 'Machines' });
    expect(assetOriginOf(bound, 'Machines')).toBeUndefined();
  });
});
