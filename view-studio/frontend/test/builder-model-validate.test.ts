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
import { conversion, BASE_TYPES } from '../src/core/base-types.js';
import type { WidgetManifest } from '../src/core/types.js';
import { isAllowedUrl } from '../src/runtime/navigation.js';
import {
  DATA_SOURCE_TYPES, RULES, ViewDocument, checkStructure, compatibleSources, compatibleTargets, createCatalog,
  endpointsOf, isPropertyPath, ruleInfo, summarize, validate, type Catalog, type RuleCode, type ValidationResult,
  type ViewContent,
} from '../src/builder/model/index.js';

function manifest(name: string, extra: Partial<WidgetManifest>): WidgetManifest {
  return { name, displayName: name, category: 'Test', properties: {}, events: [], services: [], ...extra };
}

const WIDGETS: WidgetManifest[] = [
  manifest('flex-container', { displayName: 'Flex container', isContainer: true, properties: { Gap: { baseType: 'NUMBER', isBindingTarget: true } } }),
  manifest('button', { displayName: 'Button', properties: { Label: { baseType: 'STRING', isBindingTarget: true } }, events: ['Clicked'] }),
  manifest('text-input', {
    displayName: 'Text input', properties: { Text: { baseType: 'STRING', isBindingTarget: true, isBindingSource: true } },
    events: ['Changed'], services: ['Clear'],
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
  manifest('value-display', { displayName: 'Value display', properties: { Value: { baseType: 'ANY', isBindingTarget: true } } }),
];

const PARAMETERS = { assetId: { baseType: 'STRING' as const } };
const catalog = createCatalog({ widgets: WIDGETS, realm: 'master', parameters: PARAMETERS });

/** A complete, clean view: query to table, selection to a live source and a write, button runs the write. */
function base(): ViewContent {
  return {
    schemaVersion: 1,
    UI: {
      Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' },
      Widgets: [
        { Properties: { Id: 'btn-1', Type: 'button', Area: 'UI' }, Widgets: [] },
        { Properties: { Id: 'grid-1', Type: 'data-table', Area: 'UI' }, Widgets: [] },
        { Properties: { Id: 'input-1', Type: 'text-input', Area: 'UI' }, Widgets: [] },
        { Properties: { Id: 'disp-1', Type: 'value-display', Area: 'UI' }, Widgets: [] },
      ],
    },
    Data: {
      Machines: { Id: 'ds-1', SourceType: 'ASSET_QUERY', Config: {}, AutoLoad: true },
      Live: { Id: 'ds-2', SourceType: 'ASSET_ATTRIBUTES', Config: {}, LiveWebSocket: true },
      Write: { Id: 'ds-3', SourceType: 'ATTRIBUTE_WRITE', Config: { attributeName: 'setpoint' } },
    },
    DataBindings: [
      b('b-1', 'Data', 'Machines', 'rows', 'DATATABLE', 'UI', 'grid-1', 'Data', 'DATATABLE'),
      b('b-2', 'UI', 'grid-1', 'SelectedRow.id', 'STRING', 'Data', 'Live', 'Parameters.assetId', 'STRING'),
      b('b-3', 'Data', 'Live', 'values.temperature', 'NUMBER', 'UI', 'disp-1', 'Value', 'ANY'),
      b('b-4', 'UI', 'input-1', 'Text', 'STRING', 'Data', 'Write', 'Parameters.value', 'ANY'),
      b('b-5', 'UI', 'grid-1', 'SelectedRow.id', 'STRING', 'Data', 'Write', 'Parameters.assetId', 'STRING'),
    ],
    Events: [e('e-1', 'UI', 'btn-1', 'Clicked', 'Data', 'Write', 'Execute')],
  };
}

function b(Id: string, SourceArea: string, SourceId: string, SourceProperty: string, SourceBaseType: string,
  TargetArea: string, TargetId: string, TargetProperty: string, TargetBaseType: string): ViewContent['DataBindings'][number] {
  return { Id, SourceArea, SourceId, SourceProperty, SourceBaseType, TargetArea, TargetId, TargetProperty, TargetBaseType } as ViewContent['DataBindings'][number];
}

function e(Id: string, TriggerArea: string, TriggerId: string, TriggerEvent: string, HandlerArea: string, HandlerId: string,
  HandlerService: string): ViewContent['Events'][number] {
  return { Id, TriggerArea, TriggerId, TriggerEvent, HandlerArea, HandlerId, HandlerService } as ViewContent['Events'][number];
}

function withBinding(binding: ViewContent['DataBindings'][number]): ViewContent {
  const c = base();
  c.DataBindings.push(binding);
  return c;
}

function withEvent(event: ViewContent['Events'][number]): ViewContent {
  const c = base();
  c.Events.push(event);
  return c;
}

function only(results: ValidationResult[], rule: RuleCode): ValidationResult[] {
  return results.filter((r) => r.rule === rule);
}

function expectRule(content: ViewContent, rule: RuleCode, refs: Partial<ValidationResult> = {}, severity: 'error' | 'warning' = 'error'): ValidationResult {
  const results = validate(content, catalog);
  const hits = only(results, rule);
  expect(hits.length, JSON.stringify(results, null, 1)).toBeGreaterThan(0);
  expect(hits[0]).toMatchObject({ severity, ...refs });
  expect(hits[0]!.message.length).toBeGreaterThan(10);
  return hits[0]!;
}

function expectNoRule(content: ViewContent, rule: RuleCode): void {
  expect(only(validate(content, catalog), rule)).toEqual([]);
}

describe('validate: the clean example', () => {
  it('has no result at all', () => {
    expect(validate(base(), catalog)).toEqual([]);
    expect(checkStructure(base(), { realm: 'master', parameterNames: ['assetId'] })).toEqual([]);
  });

  it('works on a ViewDocument (its own parameters) and never changes it', () => {
    const doc = ViewDocument.from(base(), { catalog, parameters: PARAMETERS });
    const before = doc.serialize();
    expect(validate(doc, catalog)).toEqual([]);
    expect(doc.serialize()).toBe(before);
    const noParams = ViewDocument.from(withBinding(b('b-9', 'View', 'view-root', 'assetId', 'STRING', 'UI', 'btn-1', 'Label', 'STRING')), { catalog });
    expect(only(validate(noParams, catalog), 'parameter-undeclared')).toHaveLength(1);
  });

  it('every rule has a stable code, number 1..25 for the numbered rules', () => {
    expect(RULES.filter((r) => r.number !== undefined).map((r) => r.number)).toEqual([...Array(26).keys()].map((i) => i + 1));
    expect(new Set(RULES.map((r) => r.code)).size).toBe(RULES.length);
  });
});

describe('validate: the 17 rules', () => {
  it('1 endpoint kind unknown', () => {
    const r = expectRule(withBinding(b('b-9', 'Global', 'x', 'a', 'STRING', 'UI', 'btn-1', 'Label', 'STRING')), 'endpoint-kind', { bindingId: 'b-9', number: 1 });
    expect(r.kind).toBe('rule');
    expectRule(withEvent(e('e-9', 'Session', 'Session', 'Changed', 'Data', 'Write', 'Execute')), 'endpoint-kind', { eventId: 'e-9' });
    expectRule(withBinding(b('b-9', 'Session', 'User', 'username', 'STRING', 'UI', 'btn-1', 'Label', 'STRING')), 'endpoint-kind');
    expectNoRule(base(), 'endpoint-kind');
  });

  it('2 widget node not found', () => {
    expectRule(withBinding(b('b-9', 'Data', 'Machines', 'count', 'NUMBER', 'UI', 'chart-9', 'Value', 'ANY')), 'widget-not-found', { bindingId: 'b-9', widgetId: 'chart-9' });
    expectRule(withEvent(e('e-9', 'UI', 'btn-9', 'Clicked', 'Data', 'Write', 'Execute')), 'widget-not-found', { eventId: 'e-9' });
    expectRule(withBinding(b('b-9', 'View', 'btn-1', 'assetId', 'STRING', 'UI', 'btn-1', 'Label', 'STRING')), 'widget-not-found');
    expectNoRule(base(), 'widget-not-found');
  });

  it('3 data source not found', () => {
    expectRule(withBinding(b('b-9', 'Data', 'ds-1', 'rows', 'DATATABLE', 'UI', 'disp-1', 'Value', 'ANY')), 'source-not-found', { dataKey: 'ds-1' });
    expectRule(withEvent(e('e-9', 'UI', 'btn-1', 'Clicked', 'Data', 'Nothing', 'Execute')), 'source-not-found', { eventId: 'e-9' });
    expectNoRule(base(), 'source-not-found');
  });

  it('4 property not declared in the widget manifest', () => {
    const c = base();
    c.DataBindings[0]!.TargetProperty = 'Rows';
    expectRule(c, 'property-undeclared', { bindingId: 'b-1', widgetId: 'grid-1' });
    expectRule(withBinding(b('b-9', 'UI', 'grid-1', 'Selected.id', 'STRING', 'UI', 'disp-1', 'Value', 'ANY')), 'property-undeclared');
    expectRule(withBinding(b('b-9', 'Data', 'Machines', 'count', 'NUMBER', 'UI', 'grid-1', 'PageSize.x', 'NUMBER')), 'property-undeclared');
    expectNoRule(base(), 'property-undeclared');
  });

  it('5 property not bindable in the used direction', () => {
    expectRule(withBinding(b('b-9', 'Data', 'Machines', 'rows', 'DATATABLE', 'UI', 'grid-1', 'SelectedRow', 'JSON')), 'property-direction', { widgetId: 'grid-1' });
    expectRule(withBinding(b('b-9', 'UI', 'disp-1', 'Value', 'ANY', 'UI', 'btn-1', 'Label', 'STRING')), 'property-direction', { widgetId: 'disp-1' });
    expectRule(withBinding(b('b-9', 'UI', 'input-1', 'Text', 'STRING', 'Data', 'Machines', 'rows', 'DATATABLE')), 'property-direction', { dataKey: 'Machines' });
    expectRule(withBinding(b('b-9', 'UI', 'input-1', 'Text', 'STRING', 'UI', 'btn-1', 'Width', 'ANY')), 'property-direction');
    // Visible is the one bindable layout property.
    expectNoRule(withBinding(b('b-9', 'UI', 'input-1', 'Text', 'STRING', 'UI', 'btn-1', 'Visible', 'BOOLEAN')), 'property-direction');
    expectNoRule(base(), 'property-direction');
  });

  it('6 types not convertible (recorded types, actual types, stale recorded types)', () => {
    const recorded = base();
    recorded.DataBindings[0]!.TargetBaseType = 'NUMBER';
    expectRule(recorded, 'type-mismatch', { bindingId: 'b-1' });
    expectRule(withBinding(b('b-9', 'Data', 'Machines', 'rows', 'ANY', 'UI', 'grid-1', 'PageSize', 'NUMBER')), 'type-mismatch', { bindingId: 'b-9' });
    expectRule(withBinding(b('b-9', 'Data', 'Machines', 'count', 'STRING', 'UI', 'btn-1', 'Label', 'STRING')), 'type-mismatch', { bindingId: 'b-9' }, 'warning');
    expectNoRule(base(), 'type-mismatch');
  });

  it('6 a target of base type ANY accepts a narrower recorded type ("deliver as")', () => {
    // Text (STRING) delivered as NUMBER to the ANY input `value` of a write source: a requested conversion, no problem.
    const content = withBinding(b('b-9', 'UI', 'input-1', 'Text', 'STRING', 'UI', 'disp-1', 'Value', 'NUMBER'));
    expectNoRule(content, 'type-mismatch');
    // A recorded type the source cannot be converted to is still an error.
    expectRule(withBinding(b('b-9', 'Data', 'Machines', 'rows', 'DATATABLE', 'UI', 'disp-1', 'Value', 'NUMBER')), 'type-mismatch', { bindingId: 'b-9' });
  });

  it('7 target already has another source', () => {
    const r = expectRule(withBinding(b('b-9', 'Data', 'Machines', 'rows', 'DATATABLE', 'UI', 'grid-1', 'Data', 'DATATABLE')), 'target-has-source', { bindingId: 'b-9' });
    expect(r.message).toMatch(/b-1/);
    expectNoRule(base(), 'target-has-source');
  });

  it('8 binding from an endpoint to itself', () => {
    expectRule(withBinding(b('b-9', 'UI', 'input-1', 'Text', 'STRING', 'UI', 'input-1', 'Text', 'STRING')), 'self-binding', { bindingId: 'b-9' });
    expectNoRule(withBinding(b('b-9', 'UI', 'grid-1', 'SelectedRow.name', 'STRING', 'UI', 'input-1', 'Text', 'STRING')), 'self-binding');
  });

  it('9 session value used as a target', () => {
    expectRule(withBinding(b('b-9', 'UI', 'input-1', 'Text', 'STRING', 'Session', 'Session', 'username', 'STRING')), 'target-read-only', { bindingId: 'b-9' });
    expectNoRule(withBinding(b('b-9', 'Session', 'Session', 'username', 'STRING', 'UI', 'btn-1', 'Label', 'STRING')), 'target-read-only');
    // Rule 9 is about the session only: a view parameter is a valid target.
    expectNoRule(withBinding(b('b-9', 'UI', 'input-1', 'Text', 'STRING', 'View', 'view-root', 'assetId', 'STRING')), 'target-read-only');
    expectNoRule(withBinding(b('b-9', 'UI', 'input-1', 'Text', 'STRING', 'View', 'view-root', 'assetId', 'STRING')), 'parameter-undeclared');
  });

  it('10 view parameter not declared', () => {
    expectRule(withBinding(b('b-9', 'View', 'view-root', 'machineId', 'STRING', 'UI', 'btn-1', 'Label', 'STRING')), 'parameter-undeclared', { bindingId: 'b-9' });
    expectRule(withBinding(b('b-9', 'UI', 'input-1', 'Text', 'STRING', 'View', 'view-root', 'machineId', 'STRING')), 'parameter-undeclared');
    expectNoRule(withBinding(b('b-9', 'View', 'view-root', 'assetId', 'STRING', 'UI', 'btn-1', 'Label', 'STRING')), 'parameter-undeclared');
  });

  it('11 session field unknown', () => {
    expectRule(withBinding(b('b-9', 'Session', 'Session', 'user.name', 'STRING', 'UI', 'btn-1', 'Label', 'STRING')), 'session-field-unknown', { bindingId: 'b-9' });
    expectNoRule(withBinding(b('b-9', 'Session', 'Session', 'roles[0]', 'STRING', 'UI', 'btn-1', 'Label', 'STRING')), 'session-field-unknown');
  });

  it('12 data source input not defined for its type', () => {
    expectRule(withBinding(b('b-9', 'UI', 'input-1', 'Text', 'STRING', 'Data', 'Machines', 'Parameters.assetId', 'STRING')), 'source-input-unknown', { dataKey: 'Machines' });
    expectRule(withBinding(b('b-9', 'UI', 'input-1', 'Text', 'STRING', 'Data', 'Machines', 'parentId', 'STRING')), 'source-input-unknown');
    expectNoRule(withBinding(b('b-9', 'UI', 'input-1', 'Text', 'STRING', 'Data', 'Machines', 'Parameters.parentId', 'STRING')), 'source-input-unknown');
    const rest = withBinding(b('b-9', 'UI', 'input-1', 'Text', 'STRING', 'Data', 'Ext', 'Parameters.anything', 'ANY'));
    rest.Data['Ext'] = { Id: 'ds-9', SourceType: 'CUSTOM_REST', Config: { path: '/api/master/x/{id}' }, AutoLoad: true };
    expectNoRule(rest, 'source-input-unknown');
  });

  it('13 data source output not available for its type', () => {
    expectRule(withBinding(b('b-9', 'Data', 'Machines', 'selectedRow', 'JSON', 'UI', 'disp-1', 'Value', 'ANY')), 'source-output-unknown', { dataKey: 'Machines' });
    expectRule(withBinding(b('b-9', 'Data', 'Machines', 'count.value', 'NUMBER', 'UI', 'disp-1', 'Value', 'ANY')), 'source-output-unknown');
    expectNoRule(withBinding(b('b-9', 'Data', 'Machines', 'rows[0].name', 'STRING', 'UI', 'btn-1', 'Label', 'STRING')), 'source-output-unknown');
    expectNoRule(withBinding(b('b-9', 'Data', 'Machines', 'loading', 'BOOLEAN', 'UI', 'btn-1', 'Visible', 'BOOLEAN')), 'source-output-unknown');
  });

  it('14 trigger event not declared or not emitted', () => {
    expectRule(withEvent(e('e-9', 'UI', 'btn-1', 'DoubleClicked', 'Data', 'Write', 'Execute')), 'trigger-event-unknown', { eventId: 'e-9', widgetId: 'btn-1' });
    expectRule(withEvent(e('e-9', 'Data', 'Machines', 'Done', 'Data', 'Write', 'Execute')), 'trigger-event-unknown', { dataKey: 'Machines' });
    expectRule(withEvent(e('e-9', 'View', 'view-root', 'Shown', 'Data', 'Write', 'Execute')), 'trigger-event-unknown');
    expectNoRule(withEvent(e('e-9', 'Data', 'Machines', 'Loaded', 'UI', 'grid-1', 'ClearSelection')), 'trigger-event-unknown');
    expectNoRule(withEvent(e('e-9', 'View', 'view-root', 'Loaded', 'Data', 'Machines', 'Execute')), 'trigger-event-unknown');
    // The view event after a same-view navigation with other parameters.
    expectNoRule(withEvent(e('e-9', 'View', 'view-root', 'ParametersChanged', 'Data', 'Machines', 'Execute')), 'trigger-event-unknown');
  });

  it('15 action not declared by the widget or not offered by the source type', () => {
    expectRule(withEvent(e('e-9', 'UI', 'btn-1', 'Clicked', 'UI', 'grid-1', 'Refresh')), 'handler-service-unknown', { eventId: 'e-9', widgetId: 'grid-1' });
    expectRule(withEvent(e('e-9', 'UI', 'btn-1', 'Clicked', 'Data', 'Machines', 'Refresh')), 'handler-service-unknown', { dataKey: 'Machines' });
    expectRule(withEvent(e('e-9', 'UI', 'btn-1', 'Clicked', 'View', 'view-root', 'Navigate')), 'handler-service-unknown');
    expectNoRule(withEvent(e('e-9', 'UI', 'btn-1', 'Clicked', 'UI', 'input-1', 'Clear')), 'handler-service-unknown');
  });

  it('16 duplicate trigger', () => {
    expectRule(withEvent(e('e-9', 'UI', 'btn-1', 'Clicked', 'Data', 'Write', 'Execute')), 'duplicate-event', { eventId: 'e-9' });
    expectNoRule(withEvent(e('e-9', 'UI', 'btn-1', 'Clicked', 'Data', 'Machines', 'Execute')), 'duplicate-event');
  });

  it('17 cycle in the binding graph, reported as a warning with the path', () => {
    const c = base();
    c.DataBindings.push(b('b-8', 'View', 'view-root', 'assetId', 'STRING', 'UI', 'input-1', 'Text', 'STRING'));
    c.DataBindings.push(b('b-9', 'UI', 'input-1', 'Text', 'STRING', 'View', 'view-root', 'assetId', 'STRING'));
    const r = expectRule(c, 'binding-cycle', {}, 'warning');
    expect(r.cycle).toEqual(['b-8', 'b-9']);
    expect(r.message).toMatch(/parameter assetId -> input-1.Text/);
    // A live source reloads when its assetId changes: table -> Live -> table is a loop.
    const live = withBinding(b('b-9', 'Data', 'Live', 'rows', 'DATATABLE', 'UI', 'grid-1', 'PageSize', 'NUMBER'));
    live.DataBindings.splice(0, 1, b('b-1', 'Data', 'Live', 'rows', 'DATATABLE', 'UI', 'grid-1', 'Data', 'DATATABLE'));
    expect(only(validate(live, catalog), 'binding-cycle')[0]!.cycle).toEqual(expect.arrayContaining(['b-1', 'b-2']));
    // A query whose input comes from the table it feeds does not reload by itself: no loop.
    expectNoRule(withBinding(b('b-9', 'UI', 'grid-1', 'SelectedRow.id', 'STRING', 'Data', 'Machines', 'Parameters.parentId', 'STRING')), 'binding-cycle');
    expectNoRule(base(), 'binding-cycle');
  });
});

describe('validate: widgets, structure and reminders', () => {
  it('reports unknown widget types (warning) and children under a non container (error)', () => {
    const c = base();
    c.UI.Widgets.push({ Properties: { Id: 'g-1', Type: 'gauge', Area: 'UI' }, Widgets: [] });
    c.UI.Widgets[0]!.Widgets.push({ Properties: { Id: 'x-1', Type: 'button', Area: 'UI' }, Widgets: [] });
    const results = validate(c, catalog);
    expect(only(results, 'widget-type-unknown')).toMatchObject([{ severity: 'warning', widgetId: 'g-1', kind: 'structure' }]);
    expect(only(results, 'not-a-container')).toMatchObject([{ severity: 'error', widgetId: 'btn-1' }]);
  });

  it('reports server structure problems that no rule covers, with the server path', () => {
    const c = base();
    c.Data['Ext'] = { Id: 'ds-9', SourceType: 'CUSTOM_REST', Config: { path: '/api/other/x' }, AutoLoad: true };
    (c.UI.Widgets[0]!.Properties as Record<string, unknown>)['Id'] = '1btn';
    const results = only(validate(c, catalog), 'structure');
    expect(results.map((r) => r.path)).toEqual(expect.arrayContaining(['content.UI.Widgets[0].Properties.Id', 'content.Data.Ext.Config.path']));
    expect(results.find((r) => r.path === 'content.Data.Ext.Config.path')).toMatchObject({ dataKey: 'Ext', message: 'content.Data.Ext.Config.path: must start with /api/master/' });
    const params = validate(base(), { ...catalog, parameters: { 'bad name': { baseType: 'STRING' } } });
    expect(only(params, 'structure')[0]).toMatchObject({ path: 'parameters.bad name', parameter: 'bad name' });
  });

  it('a covered server problem is reported once, by its rule', () => {
    const c = withBinding(b('b-9', 'Data', 'Machines', 'count', 'NUMBER', 'UI', 'chart-9', 'Value', 'ANY'));
    const results = validate(c, catalog);
    expect(results.filter((r) => r.bindingId === 'b-9').map((r) => r.rule)).toEqual(['widget-not-found']);
    // When the binding is too broken for the rules (bad base type), the covered problem is still shown.
    const broken = withBinding(b('b-9', 'Data', 'Machines', 'count', 'TEXT', 'UI', 'chart-9', 'Value', 'ANY'));
    expect(validate(broken, catalog).filter((r) => r.bindingId === 'b-9').map((r) => r.rule).sort()).toEqual(['structure', 'widget-not-found']);
  });

  it('rule 18 (required input without a value, an error) and the reminder: data source that nothing loads', () => {
    const c = base();
    c.DataBindings = c.DataBindings.filter((x) => !['b-2', 'b-5'].includes(x.Id));
    c.Data['Write']!.Config = {};
    c.Data['Machines']!.AutoLoad = false;
    c.Events = [];
    const results = validate(c, catalog);
    expect(only(results, 'required-input-missing').map((r) => [r.dataKey, r.parameter, r.severity, r.number, r.path])).toEqual([
      ['Live', 'assetId', 'error', 18, 'content.Data.Live.Parameters.assetId'],
      ['Write', 'assetId', 'error', 18, 'content.Data.Write.Parameters.assetId'],
      ['Write', 'attributeName', 'error', 18, 'content.Data.Write.Parameters.attributeName'],
    ]);
    expect(only(results, 'source-never-loaded').map((r) => r.dataKey)).toEqual(['Machines', 'Live', 'Write']);
    expect(summarize(results)).toEqual({ errors: 3, warnings: 3 });
    // Rule 18 is a rule, not a reminder: it stays when the reminders are off.
    expect(validate(c, catalog, { reminders: false }).map((r) => r.rule)).toEqual(['required-input-missing', 'required-input-missing', 'required-input-missing']);
    const configured = base();
    configured.Data['Live']!.Config = { assetId: 'a1' };
    configured.DataBindings = configured.DataBindings.filter((x) => x.Id !== 'b-2');
    configured.Data['Live']!.AutoLoad = true;
    expect(validate(configured, catalog)).toEqual([]);
  });

  it('rule 18: a value from the configuration, a Parameters default or any binding satisfies it', () => {
    const sources = (data: Record<string, unknown>, bindings: unknown[] = []): ValidationResult[] => {
      const c = base();
      c.Data = data as ViewContent['Data'];
      c.DataBindings = bindings as ViewContent['DataBindings'];
      c.Events = [];
      return only(validate(c, catalog), 'required-input-missing');
    };
    const missing = (r: ValidationResult[]): string[] => r.map((x) => `${x.dataKey}.${x.parameter}`);
    // Config fallback, Parameters default, blank strings do not count.
    expect(missing(sources({ A: { Id: 'ds-a', SourceType: 'ASSET_ATTRIBUTES', Config: { assetId: 'a1' }, AutoLoad: true } }))).toEqual([]);
    expect(missing(sources({ A: { Id: 'ds-a', SourceType: 'ASSET_ATTRIBUTES', Config: {}, Parameters: { assetId: 'a1' }, AutoLoad: true } }))).toEqual([]);
    expect(missing(sources({ A: { Id: 'ds-a', SourceType: 'ASSET_ATTRIBUTES', Config: { assetId: '  ' }, Parameters: { assetId: '' }, AutoLoad: true } }))).toEqual(['A.assetId']);
    // ASSET_DATAPOINTS: both; a binding feeds one.
    expect(missing(sources({ H: { Id: 'ds-h', SourceType: 'ASSET_DATAPOINTS', Config: {}, AutoLoad: true } },
      [b('b-1', 'View', '', 'asset', 'STRING', 'Data', 'H', 'Parameters.assetId', 'STRING')]))).toEqual(['H.attributeName']);
    // CUSTOM_REST: path placeholders, no configuration fallback; query entries are not required.
    expect(missing(sources({ R: { Id: 'ds-r', SourceType: 'CUSTOM_REST', Config: { path: '/api/master/asset/{id}/x/{name}', query: { q: 1 } }, Parameters: { name: 'n' }, AutoLoad: true } })))
      .toEqual(['R.id']);
    // ASSET_QUERY has no required input.
    expect(missing(sources({ Q: { Id: 'ds-q', SourceType: 'ASSET_QUERY', Config: {}, AutoLoad: true } }))).toEqual([]);
  });

  it('does not crash on content that is not a document', () => {
    for (const c of [null, [], 'x', { UI: 5 }, { schemaVersion: 1, UI: { Properties: { Id: 'r' }, Widgets: [5] }, DataBindings: [7], Events: [null] }]) {
      const results = validate(c as unknown as ViewContent, catalog);
      expect(summarize(results).errors).toBeGreaterThan(0);
    }
  });
});

describe('drag to bind endpoints', () => {
  const doc = (): ViewDocument => ViewDocument.from(base(), { catalog, parameters: PARAMETERS });

  it('endpointsOf lists sources, targets, events and services with base types', () => {
    const ep = endpointsOf(doc(), catalog);
    const key = (x: { area: string; id: string; property?: string; name?: string }): string => `${x.area}:${x.id}:${x.property ?? x.name}`;
    expect(ep.sources.map(key)).toEqual(expect.arrayContaining(['UI:grid-1:SelectedRow', 'UI:input-1:Text', 'Data:Machines:rows',
      'Data:Live:values', 'Data:Machines:loading', 'View:view-root:assetId', 'Session:Session:username']));
    expect(ep.sources.map(key)).not.toContain('UI:grid-1:Data');
    expect(ep.targets.map(key)).toEqual(expect.arrayContaining(['UI:grid-1:Data', 'UI:btn-1:Visible', 'Data:Live:Parameters.assetId',
      'Data:Machines:Parameters.parentId', 'View:view-root:assetId']));
    expect(ep.targets.map(key)).not.toContain('UI:view-root:Visible');
    expect(ep.sources.find((s) => key(s) === 'Data:Machines:rows')).toMatchObject({ baseType: 'DATATABLE', fields: ['id', 'name', 'type', 'parentId', 'createdOn'] });
    expect(ep.targets.find((s) => key(s) === 'Data:Live:Parameters.assetId')).toMatchObject({ baseType: 'STRING', required: true });
    expect(ep.events.map(key)).toEqual(expect.arrayContaining(['UI:btn-1:Clicked', 'Data:Machines:Loaded', 'Data:Machines:Failed', 'View:view-root:Loaded', 'View:view-root:ParametersChanged']));
    expect(ep.services.map(key)).toEqual(expect.arrayContaining(['UI:input-1:Clear', 'Data:Write:Execute']));
  });

  it('compatibleTargets: bindable, convertible, the current binding reported', () => {
    const targets = compatibleTargets({ area: 'Data', id: 'Machines', property: 'rows' }, catalog, doc());
    const names = targets.map((t) => `${t.id}.${t.property}`);
    expect(names).toEqual(expect.arrayContaining(['grid-1.Data', 'disp-1.Value']));
    expect(names).not.toContain('input-1.Text');
    expect(names).not.toContain('grid-1.PageSize');
    expect(targets.find((t) => t.id === 'grid-1' && t.property === 'Data')!.boundBy?.Id).toBe('b-1');
    const sub = compatibleTargets({ area: 'UI', id: 'grid-1', property: 'SelectedRow.id', baseType: 'STRING' }, catalog, doc());
    expect(sub.find((t) => t.property === 'Text')).toMatchObject({ conversion: 'yes' });
    expect(sub.find((t) => t.property === 'PageSize')).toMatchObject({ conversion: 'conditional' });
  });

  it('compatibleSources: bindable, convertible, never the target itself', () => {
    const sources = compatibleSources({ area: 'UI', id: 'input-1', property: 'Text' }, catalog, doc());
    const names = sources.map((s) => `${s.area}:${s.id}.${s.property}`);
    expect(names).toEqual(expect.arrayContaining(['UI:grid-1.SelectedRow', 'View:view-root.assetId', 'Session:Session.username', 'Data:Machines.count']));
    expect(names).not.toContain('Data:Machines.rows');
    expect(names).not.toContain('UI:input-1.Text');
  });

  it('the data source table covers the five types of docs/views.md and NAVIGATE (docs/navigation.md)', () => {
    expect(Object.keys(DATA_SOURCE_TYPES)).toEqual(['ASSET_QUERY', 'ASSET_ATTRIBUTES', 'ASSET_DATAPOINTS', 'ATTRIBUTE_WRITE', 'NAVIGATE', 'CUSTOM_REST']);
    const nav = DATA_SOURCE_TYPES.NAVIGATE;
    expect(nav.outputs.map((o) => o.name)).toEqual(['navigatedAt', 'error']);
    expect(nav.events).toEqual(['Failed']);
    expect(nav.services).toEqual(['Execute']);
    expect(nav.autoExecute).toBe(false);
    for (const d of Object.values(DATA_SOURCE_TYPES).filter((x) => x.type !== 'NAVIGATE')) {
      expect(d.services).toEqual(['Execute']);
      expect(d.events).toEqual(['Loaded', 'Failed']);
      expect(d.outputs.map((o) => o.name)).toEqual(expect.arrayContaining(['loading', 'error', 'loadedAt']));
    }
    expect(DATA_SOURCE_TYPES.ATTRIBUTE_WRITE.autoExecute).toBe(false);
    expect(DATA_SOURCE_TYPES.ASSET_ATTRIBUTES.live).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Agreement with the server: fixtures from ContentValidatorTest.java

const REALM = 'master';

/** The example of docs/views.md, "The document", as the Java test copies it (without grid-1). */
function example(): Record<string, any> {
  return {
    schemaVersion: 1,
    UI: {
      Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View', Direction: 'column', Gap: 12 },
      Widgets: [{ Properties: { Id: 'btn-1', Type: 'button', Area: 'UI', Label: '[[btn.refresh]]' }, Widgets: [] }],
    },
    Data: {
      MachinesQuery: {
        Id: 'ds-1', SourceType: 'ASSET_QUERY', Config: { assetTypes: ['MachineAsset'], parentId: null },
        AutoLoad: true, LiveWebSocket: true, RefreshIntervalSec: 0, Parameters: {},
      },
    },
    DataBindings: [b('b-1', 'Data', 'MachinesQuery', 'rows', 'DATATABLE', 'UI', 'grid-1', 'data', 'DATATABLE')],
    Events: [e('e-1', 'UI', 'btn-1', 'Clicked', 'Data', 'MachinesQuery', 'Execute')],
  };
}

const node = (id: string, type: string): Record<string, any> => ({ Properties: { Id: id, Type: type, Area: 'UI' }, Widgets: [] });

/** Java doc(): the example plus grid-1. Widgets: [0] btn-1, [1] grid-1. */
function doc(): Record<string, any> {
  const d = example();
  d['UI'].Widgets.push(node('grid-1', 'data-table'));
  return d;
}

function chain(levels: number): Record<string, any> {
  const top = { Properties: { Id: 'n1', Type: 'box', Area: 'View' }, Widgets: [] as unknown[] };
  let current = top;
  for (let i = 2; i <= levels; i++) {
    const next = node(`n${i}`, 'box');
    current.Widgets.push(next);
    current = next as typeof top;
  }
  return { schemaVersion: 1, UI: top };
}

function nav(config: Record<string, unknown>): Record<string, any> {
  return { Id: 'ds-9', SourceType: 'NAVIGATE', Config: config };
}

function customRest(path: string | null, method: string | null): Record<string, any> {
  const cfg: Record<string, unknown> = {};
  if (path !== null) cfg['path'] = path;
  if (method !== null) cfg['method'] = method;
  return { Id: 'ext-1', SourceType: 'CUSTOM_REST', Config: cfg };
}

interface Fixture {
  name: string;
  content: unknown;
  params?: string[];
  /** 'valid', or expected [path, message part] pairs; `count` = exact number of problems. */
  expect: 'valid' | [string, string][];
  count?: number;
}

function mutate(f: (d: Record<string, any>) => void, start: () => Record<string, any> = doc): Record<string, any> {
  const d = start();
  f(d);
  return d;
}

const BINDING_MEMBERS = ['Id', 'SourceArea', 'SourceId', 'SourceProperty', 'SourceBaseType', 'TargetArea', 'TargetId', 'TargetProperty', 'TargetBaseType'];
const EVENT_MEMBERS = ['Id', 'TriggerArea', 'TriggerId', 'TriggerEvent', 'HandlerArea', 'HandlerId', 'HandlerService'];

const FIXTURES: Fixture[] = [
  { name: 'verbatim example misses grid-1', content: example(), expect: [['content.DataBindings[0].TargetId', 'unknown widget grid-1']], count: 1 },
  { name: 'example with grid-1', content: doc(), params: [], expect: 'valid' },
  { name: 'empty document', content: { schemaVersion: 1, UI: { Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' }, Widgets: [] }, Data: {}, DataBindings: [], Events: [] }, expect: 'valid' },
  { name: 'minimal document', content: { schemaVersion: 1, UI: { Properties: { Id: 'r', Type: 'abc', Area: 'View' }, Widgets: [] } }, expect: 'valid' },
  { name: 'other properties are widget values', content: mutate((d) => Object.assign(d['UI'].Widgets[0].Properties, { 'label-text': 'x', Style: { color: 'red' }, Nothing: null })), expect: 'valid' },
  { name: 'content array', content: [], expect: [['content', 'must be an object']] },
  { name: 'content null', content: null, expect: [['content', 'is required']] },
  { name: 'unknown top member', content: mutate((d) => { d['theme'] = 'dark'; }), expect: [['content.theme', 'unknown property']] },
  { name: 'schemaVersion missing', content: mutate((d) => { delete d['schemaVersion']; }), expect: [['content.schemaVersion', 'is required']] },
  { name: 'schemaVersion 2', content: mutate((d) => { d['schemaVersion'] = 2; }), expect: [['content.schemaVersion', 'unknown schema version 2']] },
  { name: 'schemaVersion string', content: mutate((d) => { d['schemaVersion'] = '1'; }), expect: [['content.schemaVersion', 'must be an integer']] },
  { name: 'UI missing', content: mutate((d) => { delete d['UI']; }), expect: [['content.UI', 'is required']] },
  { name: 'UI renamed', content: mutate((d) => { d['root'] = d['UI']; delete d['UI']; }), expect: [['content.root', 'unknown property'], ['content.UI', 'is required']] },
  { name: 'node unknown member', content: mutate((d) => { d['UI'].Widgets[0].Style = 'x'; }), expect: [['content.UI.Widgets[0].Style', 'unknown property']] },
  { name: 'node Properties missing', content: mutate((d) => { delete d['UI'].Widgets[0].Properties; }), expect: [['content.UI.Widgets[0].Properties', 'is required']] },
  { name: 'node Properties array', content: mutate((d) => { d['UI'].Widgets[0].Properties = []; }), expect: [['content.UI.Widgets[0].Properties', 'must be an object']] },
  { name: 'node Widgets missing', content: mutate((d) => { delete d['UI'].Widgets[0].Widgets; }), expect: [['content.UI.Widgets[0].Widgets', 'is required']] },
  { name: 'node Widgets string', content: mutate((d) => { d['UI'].Widgets[0].Widgets = 'none'; }), expect: [['content.UI.Widgets[0].Widgets', 'must be an array']] },
  { name: 'node not an object', content: mutate((d) => { d['UI'].Widgets.push(5); }), expect: [['content.UI.Widgets[2]', 'must be an object']] },
  { name: 'node Id missing', content: mutate((d) => { delete d['UI'].Widgets[0].Properties.Id; }), expect: [['content.UI.Widgets[0].Properties.Id', 'is required']] },
  { name: 'node Id pattern', content: mutate((d) => { d['UI'].Widgets[0].Properties.Id = '1btn'; }), expect: [['content.UI.Widgets[0].Properties.Id', 'must match']] },
  { name: 'node Id duplicate', content: mutate((d) => { d['UI'].Widgets[1].Properties.Id = 'btn-1'; }), expect: [['content.UI.Widgets[1].Properties.Id', 'duplicate widget id btn-1']] },
  { name: 'node Id duplicate of root', content: mutate((d) => { d['UI'].Widgets[1].Properties.Id = 'view-root'; }), expect: [['content.UI.Widgets[1].Properties.Id', 'duplicate widget id view-root']] },
  { name: 'node Type missing', content: mutate((d) => { delete d['UI'].Widgets[0].Properties.Type; }), expect: [['content.UI.Widgets[0].Properties.Type', 'is required']] },
  { name: 'node Type pattern', content: mutate((d) => { d['UI'].Widgets[0].Properties.Type = 'Button'; }), expect: [['content.UI.Widgets[0].Properties.Type', 'must match']] },
  { name: 'node Type number', content: mutate((d) => { d['UI'].Widgets[0].Properties.Type = 5; }), expect: [['content.UI.Widgets[0].Properties.Type', 'must be a string']] },
  { name: 'node Area missing', content: mutate((d) => { delete d['UI'].Widgets[0].Properties.Area; }), expect: [['content.UI.Widgets[0].Properties.Area', 'is required']] },
  ...['UI', 'Data', 'view', 'Page'].map((bad): Fixture => ({ name: `root Area ${bad}`, content: mutate((d) => { d['UI'].Properties.Area = bad; }), expect: [['content.UI.Properties.Area', 'must be View for the root widget']] })),
  { name: 'child Area View', content: mutate((d) => { d['UI'].Widgets[1].Properties.Area = 'View'; }), expect: [['content.UI.Widgets[1].Properties.Area', 'must be UI']] },
  { name: 'child Area Data', content: mutate((d) => { d['UI'].Widgets[1].Properties.Area = 'Data'; }), expect: [['content.UI.Widgets[1].Properties.Area', 'must be UI']] },
  { name: 'depth 20', content: chain(20), expect: 'valid' },
  { name: 'depth 21', content: chain(21), expect: [[`content.UI${'.Widgets[0]'.repeat(19)}.Widgets`, 'tree depth exceeds 20']], count: 1 },
  { name: '500 nodes', content: { schemaVersion: 1, UI: { Properties: { Id: 'root', Type: 'box', Area: 'View' }, Widgets: [...Array(499).keys()].map((i) => node(`n${i + 1}`, 'box')) } }, expect: 'valid' },
  { name: '501 nodes', content: { schemaVersion: 1, UI: { Properties: { Id: 'root', Type: 'box', Area: 'View' }, Widgets: [...Array(500).keys()].map((i) => node(`n${i + 1}`, 'box')) } }, expect: [['content.UI', 'at most 500 widgets']], count: 1 },
  { name: 'Data array', content: mutate((d) => { d['Data'] = []; }), expect: [['content.Data', 'must be an object']] },
  { name: 'Data key pattern', content: mutate((d) => { d['Data']['ds-2'] = { Id: 'ds-2', SourceType: 'ASSET_QUERY', Config: {} }; }), expect: [['content.Data.ds-2', 'data source name must match']] },
  { name: 'Data value number', content: mutate((d) => { d['Data'].x = 1; }), expect: [['content.Data.x', 'must be an object']] },
  { name: 'Data unknown member', content: mutate((d) => { d['Data'].MachinesQuery.Cache = true; }), expect: [['content.Data.MachinesQuery.Cache', 'unknown property']] },
  { name: 'Data Id missing', content: mutate((d) => { delete d['Data'].MachinesQuery.Id; }), expect: [['content.Data.MachinesQuery.Id', 'is required']] },
  { name: 'Data Id pattern', content: mutate((d) => { d['Data'].MachinesQuery.Id = '1ds'; }), expect: [['content.Data.MachinesQuery.Id', 'must match']] },
  { name: 'Data Id duplicate', content: mutate((d) => { d['Data'].Other = { Id: 'ds-1', SourceType: 'ASSET_QUERY', Config: {} }; }), expect: [['content.Data.Other.Id', 'duplicate data source id ds-1']] },
  { name: 'SourceType missing', content: mutate((d) => { delete d['Data'].MachinesQuery.SourceType; }), expect: [['content.Data.MachinesQuery.SourceType', 'is required']] },
  { name: 'SourceType unknown', content: mutate((d) => { d['Data'].MachinesQuery.SourceType = 'SQL'; }), expect: [['content.Data.MachinesQuery.SourceType', 'unknown data source type SQL']] },
  { name: 'Config missing', content: mutate((d) => { delete d['Data'].MachinesQuery.Config; }), expect: [['content.Data.MachinesQuery.Config', 'is required']] },
  { name: 'Config string', content: mutate((d) => { d['Data'].MachinesQuery.Config = 'x'; }), expect: [['content.Data.MachinesQuery.Config', 'must be an object']] },
  { name: 'flags and Parameters types', content: mutate((d) => Object.assign(d['Data'].MachinesQuery, { AutoLoad: 'yes', LiveWebSocket: 1, Parameters: 'assetId' })),
    expect: [['content.Data.MachinesQuery.AutoLoad', 'must be a boolean'], ['content.Data.MachinesQuery.LiveWebSocket', 'must be a boolean'], ['content.Data.MachinesQuery.Parameters', 'must be an object']] },
  { name: 'optional source members', content: mutate((d) => { for (const k of ['AutoLoad', 'LiveWebSocket', 'RefreshIntervalSec', 'Parameters']) delete d['Data'].MachinesQuery[k]; }), expect: 'valid' },
  ...['ASSET_QUERY', 'ASSET_ATTRIBUTES', 'ASSET_DATAPOINTS', 'ATTRIBUTE_WRITE'].map((t): Fixture => ({ name: `source type ${t}`, content: mutate((d) => { d['Data'].MachinesQuery.SourceType = t; }), expect: 'valid' })),
  { name: 'ASSET_QUERY Config.live', content: mutate((d) => { d['Data'].MachinesQuery.Config.live = false; }), expect: 'valid' },
  { name: 'refresh 86400', content: mutate((d) => { d['Data'].MachinesQuery.RefreshIntervalSec = 86400; }), expect: 'valid' },
  { name: 'refresh 86401', content: mutate((d) => { d['Data'].MachinesQuery.RefreshIntervalSec = 86401; }), expect: [['content.Data.MachinesQuery.RefreshIntervalSec', 'between 0 and 86400']] },
  { name: 'refresh -1', content: mutate((d) => { d['Data'].MachinesQuery.RefreshIntervalSec = -1; }), expect: [['content.Data.MachinesQuery.RefreshIntervalSec', 'between 0 and 86400']] },
  { name: 'refresh 1.5', content: mutate((d) => { d['Data'].MachinesQuery.RefreshIntervalSec = 1.5; }), expect: [['content.Data.MachinesQuery.RefreshIntervalSec', 'must be an integer']] },
  ...['GET', 'POST', 'PUT', 'DELETE'].map((m): Fixture => ({ name: `CUSTOM_REST ${m}`, content: mutate((d) => { d['Data'].Ext = customRest('/api/master/view-studio/info', m); }), expect: 'valid' })),
  ...Object.entries({
    '/api/other/x': 'must start with /api/master/',
    'http://evil.example/api/master/x': 'must start with /api/master/',
    'api/master/x': 'must start with /api/master/',
    '/API/master/x': 'must start with /api/master/',
    '/api/master/': 'must name an endpoint',
    '/api/master/a/../../other/x': 'must not contain ..',
    '/api/master//evil.example/x': 'must not contain //',
    '/api/master/a\\b': 'must not contain a backslash',
    '/api/master/%2E%2E/x': 'encoded',
    '/api/master/a b': 'whitespace',
  }).map(([path, msg]): Fixture => ({ name: `CUSTOM_REST path ${path}`, content: mutate((d) => { d['Data'].Ext = customRest(path, 'GET'); }), expect: [['content.Data.Ext.Config.path', msg]] })),
  { name: 'CUSTOM_REST path missing, method PATCH', content: mutate((d) => { d['Data'].Ext = customRest(null, 'PATCH'); }),
    expect: [['content.Data.Ext.Config.path', 'is required'], ['content.Data.Ext.Config.method', 'must be one of GET, POST, PUT, DELETE']] },
  { name: 'CUSTOM_REST without method', content: mutate((d) => { d['Data'].Ext = customRest('/api/master/x', null); }), expect: 'valid' },
  { name: 'DataBindings object', content: mutate((d) => { d['DataBindings'] = {}; }), expect: [['content.DataBindings', 'must be an array']] },
  { name: 'binding not an object', content: mutate((d) => { d['DataBindings'].push('b-2'); }), expect: [['content.DataBindings[1]', 'must be an object']] },
  { name: 'binding unknown member', content: mutate((d) => { d['DataBindings'][0].Mode = 'twoWay'; }), expect: [['content.DataBindings[0].Mode', 'unknown property']] },
  ...BINDING_MEMBERS.map((m): Fixture => ({ name: `binding ${m} missing`, content: mutate((d) => { delete d['DataBindings'][0][m]; }), expect: [[`content.DataBindings[0].${m}`, 'is required']] })),
  { name: 'binding Id pattern', content: mutate((d) => { d['DataBindings'][0].Id = '1b'; }), expect: [['content.DataBindings[0].Id', 'must match']] },
  { name: 'binding Id duplicate', content: mutate((d) => { d['DataBindings'].push(b('b-1', 'Data', 'MachinesQuery', 'count', 'NUMBER', 'UI', 'btn-1', 'Label', 'STRING')); }), expect: [['content.DataBindings[1].Id', 'duplicate binding or event id b-1']] },
  { name: 'binding Id equals an event id', content: mutate((d) => { d['DataBindings'][0].Id = 'e-1'; }), expect: [['content.Events[0].Id', 'duplicate binding or event id e-1']] },
  { name: 'SourceProperty rows..id', content: mutate((d) => { d['DataBindings'][0].SourceProperty = 'rows..id'; }), expect: [['content.DataBindings[0].SourceProperty', 'dotted property path']] },
  { name: 'TargetProperty empty', content: mutate((d) => { d['DataBindings'][0].TargetProperty = ''; }), expect: [['content.DataBindings[0].TargetProperty', 'dotted property path']] },
  { name: 'SourceArea Global', content: mutate((d) => { d['DataBindings'][0].SourceArea = 'Global'; }), expect: [['content.DataBindings[0].SourceArea', 'must be one of Data, UI, View, Session']] },
  { name: 'TargetArea Session', content: mutate((d) => { d['DataBindings'][0].TargetArea = 'Session'; }), expect: [['content.DataBindings[0].TargetArea', 'Session is only allowed as a binding source']] },
  { name: 'TargetArea data', content: mutate((d) => { d['DataBindings'][0].TargetArea = 'data'; }), expect: [['content.DataBindings[0].TargetArea', 'must be one of Data, UI, View']] },
  { name: 'TargetId chart-9', content: mutate((d) => { d['DataBindings'][0].TargetId = 'chart-9'; }), expect: [['content.DataBindings[0].TargetId', 'unknown widget chart-9']] },
  { name: 'SourceId is the source Id, not the key', content: mutate((d) => { d['DataBindings'][0].SourceId = 'ds-1'; }), expect: [['content.DataBindings[0].SourceId', 'unknown data source ds-1']] },
  { name: 'Session id User', content: mutate((d) => { d['DataBindings'].push(b('b-2', 'Session', 'User', 'name', 'STRING', 'UI', 'btn-1', 'Label', 'STRING')); }), expect: [['content.DataBindings[1].SourceId', 'must be Session for the Session area']] },
  { name: 'Session as a source', content: mutate((d) => { d['DataBindings'].push(b('b-2', 'Session', 'Session', 'username', 'STRING', 'UI', 'btn-1', 'Label', 'STRING')); }), expect: 'valid' },
  // NAVIGATE and the Location area (ContentValidatorTest.testNavigateConfigOnSave, testLocationArea)
  { name: 'NAVIGATE just added', content: mutate((d) => { d['Data'].Go = nav({}); }), expect: 'valid' },
  { name: 'NAVIGATE with every member the builder writes', content: mutate((d) => { d['Data'].Go = nav({ view: 'machine-detail', replace: false, target: 'slot', params: { assetId: 'a7', zoom: 2, live: true }, url: '', newTab: false, back: false }); }), expect: 'valid' },
  { name: 'NAVIGATE member types', content: mutate((d) => { d['Data'].Go = nav({ view: 5, url: true, replace: 'yes', newTab: 1, back: 'true', target: 'dialog', method: 'GET' }); }),
    expect: [['content.Data.Go.Config.view', 'must be a string'], ['content.Data.Go.Config.url', 'must be a string'], ['content.Data.Go.Config.replace', 'must be a boolean'],
      ['content.Data.Go.Config.newTab', 'must be a boolean'], ['content.Data.Go.Config.back', 'must be a boolean'], ['content.Data.Go.Config.target', 'must be slot'],
      ['content.Data.Go.Config.method', 'unknown property']], count: 7 },
  { name: 'NAVIGATE params', content: mutate((d) => { d['Data'].Go = nav({ view: 'x-view', params: { debug: 1, realm: 'a', 'a.b': 1, obj: { x: 1 }, none: null } }); }),
    expect: [['content.Data.Go.Config.params.debug', 'is reserved'], ['content.Data.Go.Config.params.realm', 'is reserved'], ['content.Data.Go.Config.params.a.b', 'parameter name must match'],
      ['content.Data.Go.Config.params.obj', 'must be a string, number or boolean'], ['content.Data.Go.Config.params.none', 'must be a string, number or boolean']], count: 5 },
  { name: 'NAVIGATE params array', content: mutate((d) => { d['Data'].Go = nav({ params: [1] }); }), expect: [['content.Data.Go.Config.params', 'must be an object']], count: 1 },
  { name: 'NAVIGATE params 21 entries', content: mutate((d) => { d['Data'].Go = nav({ params: Object.fromEntries([...Array(21).keys()].map((i) => [`p${i}`, 1])) }); }), expect: [['content.Data.Go.Config.params', 'at most 20 entries']], count: 1 },
  { name: 'source type NAVIGATE with the members of ASSET_QUERY', content: mutate((d) => { d['Data'].MachinesQuery.SourceType = 'NAVIGATE'; }),
    expect: [['content.Data.MachinesQuery.Config.assetTypes', 'unknown property'], ['content.Data.MachinesQuery.Config.parentId', 'unknown property']], count: 2 },
  ...['view', 'title', 'params', 'params.assetId', 'params.filter.site', 'params.list[0]'].map((f): Fixture => ({ name: `Location.${f}`,
    content: mutate((d) => { d['DataBindings'].push(b('b-2', 'Location', 'Location', f, 'ANY', 'UI', 'btn-1', 'Label', 'STRING')); }), expect: 'valid' })),
  ...['nope', 'title.x', 'view[0]', 'Params'].map((f): Fixture => ({ name: `Location.${f} unknown`,
    content: mutate((d) => { d['DataBindings'].push(b('b-2', 'Location', 'Location', f, 'ANY', 'UI', 'btn-1', 'Label', 'STRING')); }),
    expect: [['content.DataBindings[1].SourceProperty', `unknown location field ${f}`]], count: 1 })),
  { name: 'Location id Here', content: mutate((d) => { d['DataBindings'].push(b('b-2', 'Location', 'Here', 'view', 'STRING', 'UI', 'btn-1', 'Label', 'STRING')); }), expect: [['content.DataBindings[1].SourceId', 'must be Location for the Location area']] },
  { name: 'TargetArea Location', content: mutate((d) => { d['DataBindings'].push(b('b-2', 'UI', 'btn-1', 'Label', 'STRING', 'Location', 'Location', 'title', 'STRING')); }), expect: [['content.DataBindings[1].TargetArea', 'Location is only allowed as a binding source']] },
  { name: 'SourceArea Global lists Location', content: mutate((d) => { d['DataBindings'][0].SourceArea = 'Global'; }), expect: [['content.DataBindings[0].SourceArea', 'must be one of Data, UI, View, Session, Location']] },
  { name: 'root in the UI area', content: mutate((d) => { d['DataBindings'].push(b('b-2', 'UI', 'view-root', 'Gap', 'NUMBER', 'UI', 'grid-1', 'pageSize', 'NUMBER')); }), expect: 'valid' },
  { name: 'parameter as a source', params: ['assetId'], content: mutate((d) => { d['DataBindings'].push(b('b-2', 'View', 'view-root', 'assetId', 'STRING', 'Data', 'MachinesQuery', 'Parameters.assetId', 'STRING')); }), expect: 'valid' },
  { name: 'parameter as a target', params: ['assetId'], content: mutate((d) => { d['DataBindings'].push(b('b-2', 'UI', 'grid-1', 'SelectedRow.id', 'STRING', 'View', 'view-root', 'assetId', 'STRING')); }), expect: 'valid' },
  { name: 'parameter undeclared', params: ['assetId'], content: mutate((d) => { d['DataBindings'].push(b('b-2', 'View', 'view-root', 'machineId', 'STRING', 'Data', 'MachinesQuery', 'Parameters.assetId', 'STRING')); }), expect: [['content.DataBindings[1].SourceProperty', 'unknown parameter machineId']] },
  { name: 'parameter with a sub path', params: ['assetId'], content: mutate((d) => { d['DataBindings'].push(b('b-2', 'UI', 'grid-1', 'SelectedRow.id', 'STRING', 'View', 'view-root', 'assetId.value', 'STRING')); }), expect: [['content.DataBindings[1].TargetProperty', 'unknown parameter assetId.value']] },
  { name: 'View id not the root', params: ['assetId'], content: mutate((d) => { d['DataBindings'].push(b('b-2', 'View', 'btn-1', 'assetId', 'STRING', 'Data', 'MachinesQuery', 'Parameters.assetId', 'STRING')); }), expect: [['content.DataBindings[1].SourceId', 'must be the root widget id view-root']] },
  { name: 'parameter without parameters', params: [], content: mutate((d) => { d['DataBindings'].push(b('b-2', 'View', 'view-root', 'assetId', 'STRING', 'Data', 'MachinesQuery', 'Parameters.assetId', 'STRING')); }), expect: [['content.DataBindings[1].SourceProperty', 'unknown parameter assetId']] },
  { name: 'base type TEXT', content: mutate((d) => { d['DataBindings'][0].SourceBaseType = 'TEXT'; }), expect: [['content.DataBindings[0].SourceBaseType', 'unknown base type TEXT']] },
  { name: 'DATATABLE to NUMBER', content: mutate((d) => { d['DataBindings'][0].TargetBaseType = 'NUMBER'; }), expect: [['content.DataBindings[0].TargetBaseType', 'SourceBaseType DATATABLE cannot be converted to TargetBaseType NUMBER']] },
  ...BASE_TYPES.flatMap((from) => BASE_TYPES.map((to): Fixture => ({
    name: `matrix ${from} to ${to}`,
    content: mutate((d) => { d['DataBindings'][0].SourceBaseType = from; d['DataBindings'][0].TargetBaseType = to; }),
    expect: conversion(from, to) === 'no' ? [['content.DataBindings[0].TargetBaseType', 'cannot be converted']] : 'valid',
  }))),
  { name: 'same widget, other property', content: mutate((d) => { d['DataBindings'].push(b('b-2', 'UI', 'grid-1', 'SelectedRow', 'JSON', 'UI', 'grid-1', 'data', 'DATATABLE')); }), expect: 'valid' },
  { name: 'same endpoint', content: mutate((d) => { d['DataBindings'].push(b('b-2', 'UI', 'grid-1', 'data', 'DATATABLE', 'UI', 'grid-1', 'data', 'DATATABLE')); }), expect: [['content.DataBindings[1]', 'source and target are the same endpoint']] },
  { name: 'same parameter endpoint', params: ['assetId'], content: mutate((d) => { d['DataBindings'].push(b('b-2', 'View', 'view-root', 'assetId', 'STRING', 'View', 'view-root', 'assetId', 'STRING')); }), expect: [['content.DataBindings[1]', 'source and target are the same endpoint']] },
  { name: 'root property and parameter of the same name', params: ['assetId'], content: mutate((d) => { d['DataBindings'].push(b('b-2', 'UI', 'view-root', 'assetId', 'STRING', 'View', 'view-root', 'assetId', 'STRING')); }), expect: 'valid' },
  { name: 'Events string', content: mutate((d) => { d['Events'] = 'e'; }), expect: [['content.Events', 'must be an array']] },
  { name: 'event unknown member', content: mutate((d) => { d['Events'][0].When = 'always'; }), expect: [['content.Events[0].When', 'unknown property']] },
  ...EVENT_MEMBERS.map((m): Fixture => ({ name: `event ${m} missing`, content: mutate((d) => { delete d['Events'][0][m]; }), expect: [[`content.Events[0].${m}`, 'is required']] })),
  { name: 'TriggerArea Session', content: mutate((d) => { d['Events'][0].TriggerArea = 'Session'; }), expect: [['content.Events[0].TriggerArea', 'must be one of Data, UI, View']] },
  { name: 'HandlerArea Session', content: mutate((d) => { d['Events'][0].HandlerArea = 'Session'; }), expect: [['content.Events[0].HandlerArea', 'must be one of Data, UI, View']] },
  { name: 'TriggerEvent clicked', content: mutate((d) => { d['Events'][0].TriggerEvent = 'clicked'; }), expect: [['content.Events[0].TriggerEvent', 'must match']] },
  { name: 'HandlerService execute', content: mutate((d) => { d['Events'][0].HandlerService = 'execute'; }), expect: [['content.Events[0].HandlerService', 'must match']] },
  { name: 'HandlerId Nothing', content: mutate((d) => { d['Events'][0].HandlerId = 'Nothing'; }), expect: [['content.Events[0].HandlerId', 'unknown data source Nothing']] },
  { name: 'TriggerId btn-9', content: mutate((d) => { d['Events'][0].TriggerId = 'btn-9'; }), expect: [['content.Events[0].TriggerId', 'unknown widget btn-9']] },
  { name: 'View and Data in events', content: mutate((d) => { d['Events'].push(e('e-2', 'View', 'view-root', 'Loaded', 'UI', 'grid-1', 'Refresh'), e('e-3', 'Data', 'MachinesQuery', 'Loaded', 'View', 'view-root', 'Refresh')); }), expect: 'valid' },
  { name: 'View trigger not the root', content: mutate((d) => { d['Events'].push(e('e-2', 'View', 'grid-1', 'Loaded', 'UI', 'grid-1', 'Refresh')); }), expect: [['content.Events[1].TriggerId', 'must be the root widget id']] },
  { name: 'duplicate event', content: mutate((d) => { d['Events'].push(e('e-2', 'UI', 'btn-1', 'Clicked', 'Data', 'MachinesQuery', 'Execute')); }), expect: [['content.Events[1]', 'duplicate event: the same trigger and handler as Events[0]']], count: 1 },
  { name: 'distinct events', content: mutate((d) => { d['Events'].push(e('e-2', 'UI', 'btn-1', 'Clicked', 'UI', 'grid-1', 'Refresh'), e('e-3', 'UI', 'btn-1', 'DoubleClicked', 'Data', 'MachinesQuery', 'Execute')); }), expect: 'valid' },
  { name: 'collects all problems', content: mutate((d) => { d['schemaVersion'] = 3; d['UI'].Widgets[0].Properties.Id = '1x'; d['Data'].MachinesQuery.SourceType = 'SQL'; d['Events'][0].HandlerService = 'execute'; }),
    expect: [['content.schemaVersion', 'unknown schema version'], ['content.UI.Widgets[0].Properties.Id', 'must match'], ['content.Data.MachinesQuery.SourceType', 'unknown data source type'], ['content.Events[0].HandlerService', 'must match']] },
];

/** Manifests matching the Java fixtures (`data`, `pageSize` and `Refresh` as the Java test names them). */
const serverCatalog: Catalog = createCatalog({
  realm: REALM,
  widgets: [
    manifest('flex-container', { isContainer: true, properties: { Gap: { baseType: 'NUMBER', isBindingTarget: true } } }),
    manifest('box', { isContainer: true }),
    manifest('abc', { isContainer: true }),
    manifest('button', { properties: { Label: { baseType: 'STRING', isBindingTarget: true } }, events: ['Clicked', 'DoubleClicked'] }),
    manifest('data-table', {
      properties: {
        data: { baseType: 'DATATABLE', isBindingTarget: true },
        pageSize: { baseType: 'NUMBER', isBindingTarget: true },
        SelectedRow: { baseType: 'JSON', isBindingSource: true },
      },
      services: ['Refresh'],
    }),
  ],
});

/**
 * Server-valid fixtures that the client flags with an error of a rule the server cannot check (it has no manifests,
 * no data source descriptors and no session field list). Each is a known, intended difference. (Warnings, such as a
 * recorded base type that differs from the property's declared one in the matrix fixtures, are not listed.)
 */
const CLIENT_ONLY: Record<string, RuleCode[]> = {
  // Gap of the root flex-container is not marked isBindingSource.
  'root in the UI area': ['property-direction'],
  // ASSET_QUERY has no assetId input (docs/views.md, "Data sources").
  'parameter as a source': ['source-input-unknown'],
  // The root flex-container has no property assetId.
  'root property and parameter of the same name': ['property-undeclared'],
  // grid-1.data gets a second source (rule 7, client only).
  'same widget, other property': ['target-has-source'],
  // The View area offers no service such as Refresh (rule 15, client only).
  'View and Data in events': ['handler-service-unknown'],
  // ATTRIBUTE_WRITE has no rows output; rule 18 (no asset id, no attribute name) is a server check at publish only.
  'source type ATTRIBUTE_WRITE': ['source-output-unknown', 'required-input-missing'],
  // Rule 18 at publish only (these fixtures are save checks): no asset id (and no attribute name).
  'source type ASSET_ATTRIBUTES': ['required-input-missing'],
  'source type ASSET_DATAPOINTS': ['required-input-missing'],
  // Rule 21 (no destination) is a server check at publish only: a NAVIGATE just added can be saved.
  'NAVIGATE just added': ['navigate-config'],
};

describe('agreement with the server (ContentValidatorTest fixtures)', () => {
  it('property paths', () => {
    for (const ok of ['rows', 'SelectedRow.id', 'Parameters.assetId', 'rows[0].name', 'a.b[1][2].c', 'x-y_z']) expect(isPropertyPath(ok)).toBe(true);
    for (const bad of ['', 'rows[]', 'rows[x]', '[0]', 'rows.[0]', 'a..b', '.a', 'a.', 'rows[0]x', 'a b', 'a'.repeat(256), null]) expect(isPropertyPath(bad)).toBe(false);
  });

  for (const f of FIXTURES) {
    it(`structure: ${f.name}`, () => {
      const problems = checkStructure(f.content, { realm: REALM, parameterNames: f.params ?? ['assetId'] });
      if (f.expect === 'valid') {
        expect(problems).toEqual([]);
      } else {
        for (const [path, message] of f.expect) {
          expect(problems.some((p) => p.path === path && p.message.includes(message)), `${path} ${message} in ${JSON.stringify(problems)}`).toBe(true);
        }
        if (f.count !== undefined) expect(problems).toHaveLength(f.count);
      }
    });
  }

  it('validate: every server problem is a client error; server-valid documents only get client-only rules', () => {
    const differences: Record<string, RuleCode[]> = {};
    for (const f of FIXTURES) {
      const params = Object.fromEntries((f.params ?? ['assetId']).map((n) => [n, { baseType: 'STRING' as const }]));
      const results = validate(f.content as ViewContent, { ...serverCatalog, parameters: params }, { reminders: false });
      const errors = results.filter((r) => r.severity === 'error');
      if (f.expect === 'valid') {
        for (const r of errors) expect(ruleInfo(r.rule).server, `${f.name}: ${r.message}`).not.toBe('save');
        const rules = [...new Set(errors.map((r) => r.rule))];
        if (rules.length) differences[f.name] = rules;
      } else {
        expect(errors.length, `${f.name}: ${JSON.stringify(results)}`).toBeGreaterThan(0);
      }
    }
    expect(differences).toEqual(CLIENT_ONLY);
  });
});

describe('layouts, NAVIGATE and Location (docs/navigation.md)', () => {
  const NAV_WIDGETS = [...WIDGETS,
    manifest('view-slot', { properties: { DefaultView: { baseType: 'STRING' } } }),
    manifest('menu-nav', { properties: { Menu: { baseType: 'STRING', isBindingTarget: true, editor: 'menu' } }, events: ['ItemSelected'] }),
  ];
  const views = {
    'machine-detail': { viewType: 'PAGE', parameters: { assetId: { baseType: 'STRING' as const, required: true } } },
    'with-default': { viewType: 'PAGE', parameters: { assetId: { baseType: 'STRING' as const, required: true, default: 'a1' } } },
    overview: { viewType: 'PAGE', parameters: {} },
  };
  const cat = (viewType?: string): Catalog => createCatalog({ widgets: NAV_WIDGETS, realm: 'master', parameters: PARAMETERS,
    ...(viewType ? { viewType } : {}), views });
  const layout = (slots: number): ViewContent => ({
    schemaVersion: 1,
    UI: { Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' }, Widgets: [
      { Properties: { Id: 'menu', Type: 'menu-nav', Area: 'UI' }, Widgets: [] },
      ...[...Array(slots).keys()].map((i) => ({ Properties: { Id: `slot-${i + 1}`, Type: 'view-slot', Area: 'UI' as const }, Widgets: [] })),
      { Properties: { Id: 'title', Type: 'value-display', Area: 'UI' }, Widgets: [] },
    ] },
    Data: {},
    DataBindings: [b('b-1', 'Location', 'Location', 'title', 'STRING', 'UI', 'title', 'Value', 'ANY')],
    Events: [],
  });
  const navigate = (config: Record<string, unknown>, bindings: ViewContent['DataBindings'] = []): ViewContent => {
    const c = base();
    c.Data['Go'] = { Id: 'ds-9', SourceType: 'NAVIGATE', Config: config } as ViewContent['Data'][string];
    c.DataBindings.push(...bindings);
    c.Events.push(e('e-9', 'UI', 'btn-1', 'Clicked', 'Data', 'Go', 'Execute'));
    return c;
  };
  const rules = (content: ViewContent, c: Catalog): string[] => validate(content, c).map((r) => `${r.rule}:${r.number ?? ''}`);

  it('19: a layout needs exactly one view slot', () => {
    expect(rules(layout(1), cat('LAYOUT'))).toEqual([]);
    expect(validate(layout(0), cat('LAYOUT'))).toEqual([expect.objectContaining({ rule: 'layout-slot-count', number: 19, severity: 'error' })]);
    expect(validate(layout(2), cat('LAYOUT'))).toEqual([expect.objectContaining({ rule: 'layout-slot-count', number: 19, widgetId: 'slot-2' })]);
  });

  it('20: a page or a dialog has no view slot; without the view type the slot rules stay silent', () => {
    expect(validate(layout(1), cat('PAGE'))).toEqual([expect.objectContaining({ rule: 'slot-outside-layout', number: 20, widgetId: 'slot-1' })]);
    expect(validate(layout(2), cat('DIALOG')).filter((r) => r.rule === 'slot-outside-layout')).toHaveLength(2);
    expect(rules(base(), cat('PAGE'))).toEqual([]);
    expect(rules(layout(2), cat())).toEqual([]);
  });

  it('Location is a source only, with the fields view, params and title', () => {
    expect(rules(layout(1), cat('LAYOUT'))).toEqual([]);
    const sub = layout(1);
    sub.DataBindings = [b('b-2', 'Location', 'Location', 'params.assetId', 'ANY', 'UI', 'title', 'Value', 'ANY')];
    expect(validate(sub, cat('LAYOUT')).filter((r) => r.severity === 'error')).toEqual([]);
    const bad = layout(1);
    bad.DataBindings.push(b('b-3', 'Location', 'Location', 'nope', 'STRING', 'UI', 'title', 'Value', 'ANY'));
    expect(validate(bad, cat('LAYOUT'))[0]).toMatchObject({ rule: 'session-field-unknown', bindingId: 'b-3' });
    const target = layout(1);
    target.DataBindings.push(b('b-4', 'UI', 'menu', 'Menu', 'STRING', 'Location', 'Location', 'title', 'STRING'));
    expect(validate(target, cat('LAYOUT')).map((r) => r.rule)).toContain('target-read-only');
    const ends = endpointsOf(ViewDocument.from(layout(1), { catalog: cat('LAYOUT') }), cat('LAYOUT'));
    expect(ends.sources.filter((s) => s.area === 'Location').map((s) => s.label)).toEqual(['location . view', 'location . params', 'location . title']);
    expect(ends.targets.some((s) => s.area === 'Location')).toBe(false);
  });

  it('18 for NAVIGATE: a required target parameter needs a binding, a literal in Config.params or a default', () => {
    const missing = validate(navigate({ view: 'machine-detail' }), cat('PAGE'));
    expect(missing).toEqual([expect.objectContaining({ rule: 'required-input-missing', number: 18, dataKey: 'Go' })]);
    expect(missing[0]?.message).toContain('Config.params');
    expect(rules(navigate({ view: 'machine-detail', params: { assetId: 'a7' } }), cat('PAGE'))).toEqual([]);
    expect(rules(navigate({ view: 'with-default' }), cat('PAGE'))).toEqual([]);
    expect(rules(navigate({ view: 'machine-detail' }, [b('b-9', 'UI', 'grid-1', 'SelectedRow.id', 'STRING', 'Data', 'Go', 'Parameters.assetId', 'STRING')]), cat('PAGE'))).toEqual([]);
    // The target's parameters are binding targets of the source.
    const ends = endpointsOf(ViewDocument.from(navigate({ view: 'machine-detail' }), { catalog: cat('PAGE') }), cat('PAGE'));
    expect(ends.targets.filter((t) => t.area === 'Data' && t.id === 'Go').map((t) => t.property)).toEqual(['Parameters.assetId']);
  });

  it('21: NAVIGATE names a view, an allowed URL or back', () => {
    expect(validate(navigate({}), cat('PAGE'))).toEqual([expect.objectContaining({ rule: 'navigate-config', number: 21, severity: 'error' })]);
    expect(validate(navigate({ url: 'javascript:alert(1)' }), cat('PAGE'))).toEqual([expect.objectContaining({ rule: 'navigate-config', severity: 'error' })]);
    expect(validate(navigate({ url: '//evil.example/x' }), cat('PAGE'))).toEqual([expect.objectContaining({ rule: 'navigate-config' })]);
    expect(rules(navigate({ url: 'https://example.org/help', newTab: true }), cat('PAGE'))).toEqual([]);
    expect(rules(navigate({ url: 'mailto:ops@example.org' }), cat('PAGE'))).toEqual([]);
    expect(rules(navigate({ back: true }), cat('PAGE'))).toEqual([]);
    expect(rules(navigate({ view: 'overview' }), cat('PAGE'))).toEqual([]);
    expect(validate(navigate({ view: 'unknown-view' }), cat('PAGE'))).toEqual([expect.objectContaining({ rule: 'navigate-config', severity: 'warning' })]);
    expect(validate(navigate({ view: 'overview', target: 'dialog' }), cat('PAGE'))).toEqual([expect.objectContaining({ rule: 'navigate-config', severity: 'error' })]);
    // Exactly one destination (the server's publish check ContentValidator.navigateProblems).
    expect(validate(navigate({ view: 'overview', url: '/x' }), cat('PAGE'))).toEqual([expect.objectContaining({ rule: 'navigate-config', severity: 'error' })]);
    expect(validate(navigate({ url: '/x', back: true }), cat('PAGE'))[0]?.message).toContain('more than one destination');
    expect(rules(navigate({ view: 'overview', back: false, url: '' }), cat('PAGE'))).toEqual([]);
    expect(validate(navigate({ view: 'Not A Name' }), cat('PAGE'))).toEqual([expect.objectContaining({ rule: 'navigate-config', severity: 'error', path: 'content.Data.Go.Config.view' })]);
    expect(validate(navigate({ view: '  ' }), cat('PAGE'))[0]?.message).toContain('does not say where to go');
    // Member types are structural (a save check), reported under rule 21 with the server's path and message.
    expect(validate(navigate({ view: 'overview', newTab: 'yes', extra: 1 }), cat('PAGE')).map((r) => [r.rule, r.path])).toEqual([
      ['navigate-config', 'content.Data.Go.Config.extra'], ['navigate-config', 'content.Data.Go.Config.newTab']]);
    // NAVIGATE runs only through an event link: no "never loaded" reminder when it has one.
    expect(validate(navigate({ view: 'overview' }), cat('PAGE')).filter((r) => r.rule === 'source-never-loaded')).toEqual([]);
  });

  it('the URL rule is the server\'s (MenuValidatorTest.testHyperlinkItems, testUrlRuleDirectly)', () => {
    for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', ' javascript:alert(1)', 'data:text/html,x', '//evil.org',
      '/\\evil.org', 'ftp://example.org', 'http:/x', 'https://', 'mailto:', 'example.org', 'vbscript:x', 'https://exa mple.org',
      'http://a\tb', '/a\u0000b', '/a\u2028b', '/a\u0085b', '/a\u00a0b', '/a\ufeffb', '#a\\b', 'http:example.org', 'https:///x',
      `/${'a'.repeat(2000)}`, '', null, 5]) {
      expect(isAllowedUrl(bad), JSON.stringify(bad)).toBe(false);
    }
    for (const good of ['https://example.org/docs?a=1#x', 'http://localhost:8080', 'mailto:ops@example.org', '/manager/#/assets',
      '#/run/overview', 'HTTPS://Example.org', '/caf\u00e9', '#', '/']) {
      expect(isAllowedUrl(good), good).toBe(true);
    }
  });

  it('the structure check accepts NAVIGATE and Location', () => {
    expect(checkStructure(navigate({ view: 'overview' }), { realm: 'master', parameterNames: ['assetId'] })).toEqual([]);
    expect(checkStructure(layout(1), { realm: 'master', parameterNames: [] })).toEqual([]);
  });
});

describe('rules 22 to 24 (docs/presentation.md)', () => {
  const PRES_WIDGETS: WidgetManifest[] = [
    ...WIDGETS.filter((m) => m.name !== 'value-display' && m.name !== 'data-table'),
    manifest('value-display', {
      properties: {
        Label: { baseType: 'STRING', isBindingTarget: true, localizable: true },
        State: { baseType: 'STRING', isBindingTarget: true, editor: 'state' },
        Theme: { baseType: 'STRING', editor: 'theme' },
      },
    }),
    manifest('data-table', { properties: { Columns: { baseType: 'JSON', isBindingTarget: true, editor: 'columns' } } }),
  ];
  const doc = (label: unknown, state: unknown, columns?: unknown, theme?: unknown): ViewContent => ({
    schemaVersion: 1,
    UI: {
      Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View' },
      Widgets: [
        { Properties: { Id: 'disp-1', Type: 'value-display', Area: 'UI', Label: label, State: state, ...(theme !== undefined ? { Theme: theme } : {}) }, Widgets: [] },
        { Properties: { Id: 'grid-1', Type: 'data-table', Area: 'UI', ...(columns !== undefined ? { Columns: columns } : {}) }, Widgets: [] },
      ],
    },
    Data: {}, DataBindings: [], Events: [],
  });
  const KNOWN = { keys: new Set(['greet', 'col.temp']), stateNames: ['level'], themeIds: ['t-1'], themeNames: ['dark'] };
  const presCat = (known: Parameters<typeof createCatalog>[0]['presentation'], view?: { displayName?: string; themeId?: string }) =>
    createCatalog({ widgets: PRES_WIDGETS, realm: 'master', presentation: known, ...(view ? { view } : {}) });
  const run = (c: ViewContent, cat: Catalog) => validate(c, cat, { reminders: false });

  it('are numbered warnings the server does not check', () => {
    for (const [code, n] of [['localization-key-unknown', 22], ['state-unknown', 23], ['theme-unknown', 24]] as const) {
      expect(ruleInfo(code)).toMatchObject({ number: n, server: 'no', kind: 'rule' });
    }
  });

  it('are silent without a provider, or when the provider knows nothing of that kind', () => {
    const c = doc('[[nope]]', 'nope', [{ field: 'a', title: '[[x]]', state: 'y' }], 'gone');
    expect(run(c, presCat(undefined, { displayName: '[[nope]]', themeId: 'x' }))).toEqual([]);
    expect(run(c, presCat(() => undefined))).toEqual([]);
    expect(run(c, presCat(() => ({})))).toEqual([]);
  });

  it('report nothing for known keys, names and themes', () => {
    const c = doc('A [[greet]] B', 'level', [{ field: 'temp', title: '[[col.temp]]', state: 'level' }, 'plain'], 'dark');
    expect(run(c, presCat(() => KNOWN, { displayName: '[[greet]]', themeId: 't-1' }))).toEqual([]);
    // The fixed states of value-display and an empty value need no definition.
    expect(run(doc('x', 'warning'), presCat(() => KNOWN))).toEqual([]);
    expect(run(doc('x', ''), presCat(() => KNOWN))).toEqual([]);
  });

  it('rule 22: unknown keys in localizable properties, column titles and the display name', () => {
    const c = doc('[[greet]] [[missing.one]] [[missing.one]]', '', JSON.stringify([{ field: 'a', title: '[[missing.two]]' }]));
    const r = run(c, presCat(() => KNOWN, { displayName: 'Hi [[missing.three]]' }));
    expect(r.map((x) => [x.rule, x.severity, x.widgetId ?? x.path])).toEqual([
      ['localization-key-unknown', 'warning', 'displayName'],
      ['localization-key-unknown', 'warning', 'disp-1'],
      ['localization-key-unknown', 'warning', 'grid-1'],
    ]);
    expect(r[1]?.message).toContain('missing.one');
    expect(r[2]?.message).toContain('missing.two');
    // A key in a property that is not localizable is not looked at.
    expect(run(doc('x', '[[not.text]]'), presCat(() => ({ keys: [] })))).toEqual([]);
  });

  it('rule 23: unknown state definitions in state properties and columns', () => {
    const r = run(doc('x', 'nope', [{ field: 'a', state: 'other' }, { field: 'b', state: 'level' }]), presCat(() => KNOWN));
    expect(r.map((x) => [x.rule, x.severity, x.widgetId])).toEqual([
      ['state-unknown', 'warning', 'disp-1'],
      ['state-unknown', 'warning', 'grid-1'],
    ]);
    expect(r[0]?.number).toBe(23);
  });

  it('rule 24: a theme id of the view or a theme name in a property that does not exist', () => {
    const r = run(doc('x', '', undefined, 'light'), presCat(() => KNOWN, { themeId: 't-9' }));
    expect(r.map((x) => [x.rule, x.severity, x.path ?? x.widgetId])).toEqual([
      ['theme-unknown', 'warning', 'themeId'],
      ['theme-unknown', 'warning', 'disp-1'],
    ]);
  });

  it('asks the provider at every validation (the builder fills it later)', () => {
    let known: typeof KNOWN | undefined;
    const cat = presCat(() => known);
    const c = doc('x', 'nope');
    expect(run(c, cat)).toEqual([]);
    known = KNOWN;
    expect(run(c, cat).map((x) => x.rule)).toEqual(['state-unknown']);
  });
});
