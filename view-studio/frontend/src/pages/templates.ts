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
 * Starting templates for a new widget. Each is a complete, valid widget: it has a default export class and the
 * generated manifest block (written by `writeManifestBlock`, so code and manifest agree from the start).
 */
import { writeManifestBlock } from '../core/manifest-block.js';
import type { WidgetManifest } from '../core/types.js';

export type TemplateId = 'value-card' | 'echarts-line' | 'blank';
export const TEMPLATE_IDS: readonly TemplateId[] = ['value-card', 'echarts-line', 'blank'];

export interface WidgetSource {
  code: string;
  css: string;
  manifest: WidgetManifest;
}

const VALUE_CARD_CODE = `/**
 * Value card: shows a label and a number. Click it to emit "Clicked"; the click count is written back with
 * ctx.setProp so that it can be the source of a binding.
 */

export default class ValueCard {
  /** @param {ShadowRoot} root @param {import('view-studio').WidgetContext} ctx */
  mount(root, ctx) {
    this.card = document.createElement('button');
    this.card.className = 'card';
    this.labelEl = document.createElement('span');
    this.labelEl.className = 'label';
    this.valueEl = document.createElement('span');
    this.valueEl.className = 'value';
    this.card.append(this.labelEl, this.valueEl);
    root.append(this.card);
    this.card.addEventListener('click', () => {
      const clicks = Number(ctx.getProp('clicks') ?? 0) + 1;
      ctx.setProp('clicks', clicks);
      ctx.emit('Clicked', { value: ctx.getProp('value'), clicks });
    });
    ctx.onResize((width) => this.card.classList.toggle('compact', width < 160));
  }

  /** @param {string[]} changed @param {Record<string, unknown>} props */
  update(changed, props) {
    this.labelEl.textContent = String(props.label ?? '');
    const value = typeof props.value === 'number' ? props.value.toFixed(Number(props.decimals ?? 0)) : '–';
    this.valueEl.textContent = props.unit ? \`\${value} \${props.unit}\` : value;
  }

  invoke(service, args, ctx) {
    if (service === 'Flash') {
      this.card.classList.add('flash');
      ctx.setTimeout(() => this.card.classList.remove('flash'), Number(args?.ms ?? 600));
    }
  }

  destroy() {
    // Observers and timers registered through ctx are released by the host.
  }
}
`;

const VALUE_CARD_CSS = `.card {
  all: unset;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  width: 100%;
  height: 100%;
  padding: 12px 16px;
  border: 1px solid var(--or-app-color5, #ccc);
  border-radius: 6px;
  background: var(--or-app-color1, #fff);
  color: var(--or-app-color3, #4c4c4c);
  font-family: Roboto, Helvetica, Arial, sans-serif;
  cursor: pointer;
  transition: background .3s;
}
.card:focus-visible { outline: 2px solid var(--or-app-color4, #4d9d2a); }
.label { font-size: 13px; opacity: .75; }
.value { font-size: 28px; font-weight: 500; font-variant-numeric: tabular-nums; }
.compact .value { font-size: 20px; }
.flash { background: color-mix(in srgb, var(--or-app-color4, #4d9d2a) 20%, white); }
`;

const ECHARTS_CODE = `import * as echarts from 'echarts';

/**
 * Line chart with Apache ECharts. Upload "echarts.esm.min.js" in the Libraries tab first; the import above is
 * resolved through the realm's import map.
 */

export default class EChartsLine {
  /** @param {ShadowRoot} root @param {import('view-studio').WidgetContext} ctx */
  mount(root, ctx) {
    this.el = document.createElement('div');
    this.el.className = 'chart';
    root.append(this.el);
    this.chart = echarts.init(this.el);
    this.chart.on('click', (p) => {
      const point = { name: p.name, value: p.value, index: p.dataIndex };
      ctx.setProp('selectedPoint', point);
      ctx.emit('PointClicked', point);
    });
    ctx.onResize(() => this.chart.resize());
  }

  /** @param {string[]} changed @param {Record<string, unknown>} props */
  update(changed, props) {
    const rows = Array.isArray(props.data) ? props.data : (props.data?.rows ?? []);
    this.chart.setOption({
      title: { text: String(props.title ?? ''), left: 'center', textStyle: { fontSize: 14 } },
      tooltip: { trigger: 'axis' },
      grid: { left: 40, right: 16, top: 40, bottom: 48 },
      dataZoom: [{ type: 'inside' }, { type: 'slider', height: 16, bottom: 8 }],
      xAxis: { type: 'category', data: rows.map((r) => r.x) },
      yAxis: { type: 'value', min: props.yMin ?? undefined },
      series: [{ type: 'line', smooth: true, data: rows.map((r) => r.y),
        itemStyle: { color: getComputedStyle(this.el).getPropertyValue('--or-app-color4').trim() || '#4d9d2a' } }],
    });
  }

  invoke(service) {
    if (service === 'ResetZoom') this.chart.dispatchAction({ type: 'dataZoom', start: 0, end: 100 });
  }

  destroy() {
    this.chart?.dispose();
  }
}
`;

const ECHARTS_CSS = `.chart { width: 100%; height: 100%; min-height: 120px; }
`;

const BLANK_CODE = `/** A new widget. */

export default class Widget {
  /** @param {ShadowRoot} root @param {import('view-studio').WidgetContext} ctx */
  mount(root, ctx) {
    this.el = document.createElement('div');
    this.el.className = 'widget';
    root.append(this.el);
  }

  /** @param {string[]} changed @param {Record<string, unknown>} props */
  update(changed, props) {
    this.el.textContent = String(props.text ?? '');
  }

  invoke(service, args, ctx) {}

  destroy() {}
}
`;

const BLANK_CSS = `.widget { padding: 8px; font-family: Roboto, Helvetica, Arial, sans-serif; }
`;

export function createFromTemplate(id: TemplateId, name: string, displayName: string, category: string): WidgetSource {
  let manifest: WidgetManifest;
  let code: string;
  let css: string;
  switch (id) {
    case 'value-card':
      manifest = {
        name, displayName, category, icon: 'numeric', defaultSize: { width: 220, height: 110 },
        properties: {
          label: { baseType: 'STRING', isBindingTarget: true, defaultValue: 'Temperature' },
          value: { baseType: 'NUMBER', isBindingTarget: true, defaultValue: 21.5 },
          unit: { baseType: 'STRING', isBindingTarget: true, defaultValue: '°C' },
          decimals: { baseType: 'NUMBER', defaultValue: 1 },
          clicks: { baseType: 'NUMBER', isBindingSource: true, defaultValue: 0 },
        },
        events: ['Clicked'],
        services: ['Flash'],
      };
      code = VALUE_CARD_CODE;
      css = VALUE_CARD_CSS;
      break;
    case 'echarts-line':
      manifest = {
        name, displayName, category, icon: 'chart-line', defaultSize: { width: 480, height: 300 },
        properties: {
          data: {
            baseType: 'DATATABLE', isBindingTarget: true,
            defaultValue: [{ x: 'Mon', y: 120 }, { x: 'Tue', y: 132 }, { x: 'Wed', y: 101 }, { x: 'Thu', y: 134 }, { x: 'Fri', y: 90 }],
          },
          title: { baseType: 'STRING', isBindingTarget: true, defaultValue: 'Weekly output' },
          yMin: { baseType: 'NUMBER', isBindingTarget: true, defaultValue: null },
          selectedPoint: { baseType: 'JSON', isBindingSource: true },
        },
        events: ['PointClicked'],
        services: ['ResetZoom'],
      };
      code = ECHARTS_CODE;
      css = ECHARTS_CSS;
      break;
    case 'blank':
      manifest = {
        name, displayName, category,
        properties: { text: { baseType: 'STRING', isBindingTarget: true, defaultValue: displayName } },
        events: [],
        services: [],
      };
      code = BLANK_CODE;
      css = BLANK_CSS;
      break;
  }
  return { code: writeManifestBlock(code, manifest).code, css, manifest };
}
