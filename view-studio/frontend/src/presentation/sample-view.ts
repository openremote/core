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
 * The bundled sample of the theme editor's live preview (docs/presentation.md, "The theme editor"): a view document with the built-ins a
 * theme should be judged on (value displays with the three fixed states, buttons, a text input, a table, a chart and
 * a menu), and the services it runs with (a fixed menu, navigation that only records). It is never stored. Texts are
 * plain English: the sample shows colours, not translations.
 */
import type { EffectiveMenu } from '../core/types.js';
import type { WidgetServices } from '../core/widget-host.js';
import { standInNavigation } from '../runtime/navigation.js';
import type { ViewDefinitionInput } from '../runtime/view-instance.js';

const node = (Properties: Record<string, unknown>, Widgets: unknown[] = []): unknown => ({ Properties: { Area: 'UI', ...Properties }, Widgets });

const ROWS = [
  { name: 'Line 1', output: 412, status: 'Running' },
  { name: 'Line 2', output: 388, status: 'Running' },
  { name: 'Line 3', output: 96, status: 'Stopped' },
  { name: 'Line 4', output: 240, status: 'Setup' },
];

const SERIES = [
  { hour: '06:00', output: 120, target: 140 },
  { hour: '08:00', output: 160, target: 150 },
  { hour: '10:00', output: 150, target: 150 },
  { hour: '12:00', output: 110, target: 150 },
  { hour: '14:00', output: 170, target: 150 },
];

export const SAMPLE_MENU: EffectiveMenu = {
  name: 'sample',
  items: [
    { id: 'overview', label: 'Overview', icon: 'view-dashboard', linkType: 'VIEW', destination: 'overview', isDefault: true },
    { id: 'machines', label: 'Machines', icon: 'engine', linkType: 'VIEW', destination: 'machines' },
    { id: 'reports', label: 'Reports', icon: 'chart-line', linkType: 'VIEW', destination: 'reports' },
  ],
};

/** The sample document. */
export function sampleDefinition(): ViewDefinitionInput {
  const content = {
    schemaVersion: 1,
    UI: {
      Properties: { Id: 'view-root', Type: 'flex-container', Area: 'View', Direction: 'row', Gap: 0 },
      Widgets: [
        node({ Id: 'menu', Type: 'menu-nav', Menu: 'sample', Width: '180px', ActiveItem: 'overview' }),
        node({ Id: 'main', Type: 'flex-container', Direction: 'column', Gap: 12, Padding: 12, FlexGrow: 1 }, [
          node({ Id: 'kpis', Type: 'flex-container', Direction: 'row', Gap: 12, Wrap: true }, [
            node({ Id: 'kpi-good', Type: 'value-display', Label: 'Availability', Value: 96.4, Unit: '%', Decimals: 1, State: 'good', Width: '160px' }),
            node({ Id: 'kpi-warning', Type: 'value-display', Label: 'Performance', Value: 78.2, Unit: '%', Decimals: 1, State: 'warning', Width: '160px' }),
            node({ Id: 'kpi-critical', Type: 'value-display', Label: 'Quality', Value: 61.5, Unit: '%', Decimals: 1, State: 'critical', Width: '160px' }),
            node({ Id: 'kpi-plain', Type: 'value-display', Label: 'Output', Value: 1136, Unit: 'pcs', Width: '160px' }),
          ]),
          node({ Id: 'controls', Type: 'flex-container', Direction: 'row', Gap: 8, AlignItems: 'flex-end', Wrap: true }, [
            node({ Id: 'input', Type: 'text-input', Label: 'Comment', Placeholder: 'Type here', Width: '220px' }),
            node({ Id: 'primary', Type: 'button', Label: 'Start', Variant: 'primary' }),
            node({ Id: 'outlined', Type: 'button', Label: 'Pause', Variant: 'outlined' }),
            node({ Id: 'text', Type: 'button', Label: 'Details', Variant: 'text' }),
          ]),
          node({ Id: 'table', Type: 'data-table', Data: ROWS, Columns: [
            { field: 'name', title: 'Line' }, { field: 'output', title: 'Output', align: 'right' }, { field: 'status', title: 'Status' },
          ], PageSize: 10 }),
          node({ Id: 'chart', Type: 'echarts-chart', Data: SERIES, ChartType: 'line', XField: 'hour', YFields: 'output,target', Title: 'Output per hour', Height: '220px' }),
        ]),
      ],
    },
    Data: {},
    DataBindings: [],
    Events: [],
  };
  return { content, parameters: {}, name: 'theme-sample', displayName: 'Theme sample' };
}

/** Services of the sample: the fixed menu, and navigation that does nothing (the preview never navigates). */
export function sampleServices(): WidgetServices {
  return {
    navigation: standInNavigation(() => undefined, { view: 'overview', params: {} }),
    menus: { effective: (name: string) => (name === 'sample' ? Promise.resolve(SAMPLE_MENU) : Promise.reject(new Error(`Menu "${name}" is not part of the sample.`))) },
  };
}
