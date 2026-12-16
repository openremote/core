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
 * The studio's icon set (`src/ui/named-icons.ts`, from @mdi/js), its generated copies in the built-ins `menu-nav`,
 * `value-display` and `data-table`, how `menu-nav` draws an item's icon (the icon itself for a known name, a letter
 * badge otherwise), and the icon picker's hint for menus and for state rules.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as mdi from '@mdi/js';
import { WidgetHost } from '../src/core/widget-host.js';
import type { EffectiveMenu } from '../src/core/types.js';
import { standInNavigation } from '../src/runtime/navigation.js';
import { render } from 'lit';
import { iconPicker } from '../src/ui/icon-picker.js';
import { NAMED_ICONS, NAMED_ICON_NAMES, namedIconPath } from '../src/ui/named-icons.js';
import { makeBackend, makeSession, until } from './builder-fakes.js';

const sources = import.meta.glob<string>('../../backend/src/main/resources/builtin/{menu-nav,value-display,data-table}/widget.js', { query: '?raw', import: 'default', eager: true });
const sourceOf = (name: string): string => sources[`../../backend/src/main/resources/builtin/${name}/widget.js`] ?? '';

afterEach(() => document.body.replaceChildren());

describe('icon set', () => {
  it('is the MDI path of every name (kebab case of the @mdi/js export)', () => {
    expect(NAMED_ICON_NAMES.length).toBeGreaterThanOrEqual(50);
    for (const name of NAMED_ICON_NAMES) {
      const key = `mdi${name.split('-').map((p) => p[0]?.toUpperCase() + p.slice(1)).join('')}`;
      expect((mdi as Record<string, string>)[key], name).toBe(NAMED_ICONS[name]);
      expect(name).toMatch(/^[a-z0-9-]{1,60}$/);
    }
    expect(namedIconPath('view-dashboard')).toBe(mdi.mdiViewDashboard);
    expect(namedIconPath('no-such-icon')).toBeUndefined();
    expect(namedIconPath('constructor')).toBeUndefined();
  });

  it('has the names state rules commonly use', () => {
    for (const name of ['pause', 'stop', 'play', 'wrench', 'swap-horizontal', 'alert', 'check', 'close']) expect(namedIconPath(name), name).toBeDefined();
  });

  it('menu-nav, value-display and data-table carry the same set in their generated block', () => {
    for (const name of ['menu-nav', 'value-display', 'data-table']) {
      const lf = sourceOf(name).replace(/\r\n/g, '\n');
      const m = /\/\/ @view-studio:icons:begin\nconst ICONS = ([\s\S]*?);\n\/\/ @view-studio:icons:end/.exec(lf);
      expect(m, `the block of ${name}`).not.toBeNull();
      expect(JSON.parse(m?.[1] ?? 'null'), name).toEqual({ ...NAMED_ICONS });
    }
  });
});

describe('icon picker hint', () => {
  const hint = (value: string, usage?: 'menu' | 'state'): string => {
    const box = document.createElement('div');
    document.body.append(box);
    render(iconPicker({ id: 'i', value, open: false, onInput: () => undefined, onPick: () => undefined, onToggle: () => undefined, ...(usage ? { usage } : {}) }), box);
    return box.querySelector('[data-icon-hint]')?.textContent ?? '';
  };

  it('a name of the set gets the general hint; another name says what each place draws', () => {
    expect(hint('pause', 'state')).toBe('Material Design Icons by name. value-display and data-table draw the icons of this set; for any other name they show the tone\'s marker.');
    expect(hint('no-such-icon', 'state')).toMatch(/^Not in the studio's icon set: value-display and data-table show the tone's marker instead/);
    expect(hint('pause')).toBe('Material Design Icons by name. Any other name is shown as the first letter of the label.');
    expect(hint('no-such-icon')).toBe('Not in the studio\'s icon set: the menu shows the first letter of the label.');
  });
});

describe('menu-nav icons', () => {
  async function mount(menu: EffectiveMenu, props: Record<string, unknown> = {}): Promise<ShadowRoot> {
    const session = makeSession();
    const loaded = await makeBackend(session).backend.loadWidget('menu-nav');
    const parent = document.createElement('div');
    document.body.append(parent);
    const host = new WidgetHost({
      parent, module: loaded.module, manifest: loaded.manifest, css: loaded.css, mode: 'preview', realm: 'master', locale: 'en',
      props: { Menu: menu.name, ShowIcons: true, ...props },
      services: { navigation: standInNavigation(() => undefined), menus: { effective: () => Promise.resolve(menu) } },
    });
    await host.mount();
    const root = (parent.querySelector('*') as HTMLElement).shadowRoot as ShadowRoot;
    await until(() => root.querySelectorAll('.vs-menu__icon').length > 0, 2000, 'the menu');
    return root;
  }

  it('draws a known icon as SVG and any other name as the letter badge', async () => {
    const root = await mount({ name: 'main', items: [
      { id: 'a', label: 'Overview', linkType: 'VIEW', destination: 'overview', icon: 'view-dashboard' },
      { id: 'b', label: 'Lines', linkType: 'VIEW', destination: 'lines', icon: 'not-in-the-set' },
      { id: 'c', label: 'help', linkType: 'HYPERLINK', destination: '/help' },
    ] } as EffectiveMenu);
    const icons = [...root.querySelectorAll<HTMLElement>('.vs-menu__icon')];
    expect(icons).toHaveLength(3);
    const svg = icons[0]?.querySelector('svg');
    expect(svg?.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(svg?.querySelector('path')?.getAttribute('d')).toBe(mdi.mdiViewDashboard);
    expect(icons[0]?.classList.contains('vs-menu__icon--svg')).toBe(true);
    expect(icons[0]?.dataset['icon']).toBe('view-dashboard');
    expect(icons[1]?.querySelector('svg')).toBeNull();
    expect(icons[1]?.textContent).toBe('L');
    expect(icons[1]?.dataset['icon']).toBe('not-in-the-set');
    expect(icons[2]?.textContent).toBe('H');
  });
});
