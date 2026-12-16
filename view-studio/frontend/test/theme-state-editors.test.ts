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
 * `<or-theme-editor>` (docs/presentation.md, "The theme editor"), `<or-state-editor>` ("The state editor") and the lists `<or-themes-list>`,
 * `<or-states-list>` against the in-memory presentation API: typed token fields with client validation, contrast,
 * the live preview through the real runtime (`themeOverride`), undo / redo, save with only the changed members,
 * conflicts, delete with `IN_USE`; the ordered rule list with keyboard and drop reordering, mirrored validation, the
 * test field and sample; the lists' create, duplicate and delete. happy-dom has no layout and no real drag events:
 * drop positions use a replaced `rectOf`, and the preview is checked through the override handed to the runtime.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as mdi from '@mdi/js';
import type { OrThemeEditor } from '../src/presentation/theme-editor.js';
import type { OrStateEditor } from '../src/presentation/state-editor.js';
import type { OrStatesList, OrThemesList } from '../src/pages/presentation-lists.js';
import { clearParkedBuilders } from '../src/builder/parking.js';
import { FakePresentationApi } from './presentation-api-fakes.js';
import { makeBackend, makeSession, tick, until } from './builder-fakes.js';
import { cssRule, stylesText } from './css-rules.js';
import type { CSSResultGroup } from 'lit';

vi.mock('../src/editor/monaco-setup.js', () => {
  throw new Error('Monaco is not loaded in unit tests');
});

await import('../src/view-studio.js');
await import('../src/presentation/theme-editor.js');
await import('../src/presentation/state-editor.js');
await import('../src/pages/presentation-lists.js');

const litWarnings: string[] = [];
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    const text = args.map(String).join(' ');
    if (/^Element (or-theme-editor|or-state-editor|or-themes-list|or-states-list) scheduled an update/.test(text)) litWarnings.push(text);
  });
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  expect(litWarnings.splice(0)).toEqual([]);
  vi.restoreAllMocks();
  document.body.replaceChildren();
  clearParkedBuilders();
});

const $ = <T extends Element = HTMLElement>(e: Element, sel: string): T => {
  const el = (e.shadowRoot ?? e).querySelector(sel);
  if (!el) throw new Error(`no ${sel}`);
  return el as T;
};
const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
  el.value = value;
  el.dispatchEvent(new Event('input'));
};
const settle = async (e: { updateComplete: Promise<unknown> }): Promise<void> => { await tick(0); await e.updateComplete; };

async function themeEditor(fake = new FakePresentationApi(), writeViews = true, name = 'plant-dark'): Promise<{ e: OrThemeEditor; fake: FakePresentationApi }> {
  const e = document.createElement('or-theme-editor') as OrThemeEditor;
  e.session = makeSession(writeViews);
  e.api = fake.api;
  e.backend = makeBackend(e.session).backend;
  e.theme = name;
  document.body.append(e);
  await until(() => e.loadState.kind !== 'loading' && e.loadState.kind !== 'idle', 2000, 'the theme');
  await e.updateComplete;
  return { e, fake };
}

async function stateEditor(fake = new FakePresentationApi(), writeViews = true, name = 'level'): Promise<{ e: OrStateEditor; fake: FakePresentationApi }> {
  const e = document.createElement('or-state-editor') as OrStateEditor;
  e.session = makeSession(writeViews);
  e.api = fake.api;
  e.state = name;
  document.body.append(e);
  await until(() => e.loadState.kind !== 'loading' && e.loadState.kind !== 'idle', 2000, 'the state definition');
  await e.updateComplete;
  return { e, fake };
}

describe('theme editor', () => {
  it('shows the catalogue groups with typed fields, the set values and the Default badge', async () => {
    const { e } = await themeEditor();
    expect([...e.renderRoot.querySelectorAll('section.group h3')].map((h) => h.textContent?.trim()))
      .toEqual(['Colours', 'State colours', 'Typography', 'Shape', 'Custom tokens']);
    const text = $(e, '[data-token="--vs-text"]');
    expect(text.querySelector('input[type=color]')?.getAttribute('aria-label')).toBe('Pick a colour for --vs-text');
    expect((text.querySelector('input[type=text]') as HTMLInputElement).value).toBe('#eeeeee');
    expect($<HTMLInputElement>(e, '[data-token="--vs-font-family"] input').getAttribute('list')).toBe('th-fonts');
    expect($(e, '.topbar').textContent).toContain('Default');
    expect($<HTMLButtonElement>(e, '[data-token="--vs-accent"] [data-action=reset]').disabled).toBe(true);
  });

  it('edits a token: the preview gets the unsaved tokens; contrast follows; a refused value is marked beside the field', async () => {
    const { e } = await themeEditor();
    const runtime = $(e, 'or-view-runtime') as HTMLElement & { themeOverride: { tokens: Record<string, string> } | null };
    expect(runtime.themeOverride?.tokens['--vs-text']).toBe('#eeeeee');
    expect($(e, '[data-check=text-surface]').className).toBe('pass');
    type($<HTMLInputElement>(e, '[data-token="--vs-text"] input[type=text]'), '#333333');
    await settle(e);
    expect(runtime.themeOverride?.tokens['--vs-text']).toBe('#333333');
    expect($(e, '[data-check=text-surface]').className).toBe('fail');
    expect($(e, '.contrast .hint').textContent).toContain('below 4.5:1');
    const field = $<HTMLInputElement>(e, '[data-token="--vs-radius"] input');
    type(field, 'url(evil)');
    await settle(e);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect($(e, '[data-token="--vs-radius"] .err').textContent).toMatch(/^Must not contain/);
    // A refused value never reaches the preview.
    expect(runtime.themeOverride?.tokens['--vs-radius']).toBeUndefined();
    expect($(e, '#save-rule').textContent).toContain('Fix 1 problems');
    expect(await e.save()).toBe(false);
  });

  it('undo / redo per token; Reset puts a token back to its default', async () => {
    const { e } = await themeEditor();
    const input = $<HTMLInputElement>(e, '[data-token="--vs-text"] input[type=text]');
    type(input, '#1');
    type(input, '#12');
    type(input, '#123');
    await settle(e);
    expect(e.doc?.tokens['--vs-text']).toBe('#123');
    $(e, '[data-action=undo]').click();
    await settle(e);
    expect(e.doc?.tokens['--vs-text']).toBe('#eeeeee');
    $(e, '[data-action=redo]').click();
    await settle(e);
    expect(e.doc?.tokens['--vs-text']).toBe('#123');
    $(e, '[data-token="--vs-text"] [data-action=reset]').click();
    await settle(e);
    expect('--vs-text' in (e.doc?.tokens ?? {})).toBe(false);
    expect($<HTMLInputElement>(e, '[data-token="--vs-text"] input[type=text]').placeholder).toBe('#4c4c4c');
  });

  it('adds, renames and removes custom tokens; refuses a bad name beside the field', async () => {
    const { e } = await themeEditor();
    type($<HTMLInputElement>(e, '[data-field=custom-name]'), 'brand');
    $(e, '[data-action=add-custom]').click();
    await settle(e);
    expect($(e, '#th-custom-err').textContent).toMatch(/--vs-/);
    type($<HTMLInputElement>(e, '[data-field=custom-name]'), '--vs-brand');
    type($<HTMLInputElement>(e, '[data-field=custom-value]'), 'teal');
    $(e, '[data-action=add-custom]').click();
    await settle(e);
    expect(e.doc?.tokens['--vs-brand']).toBe('teal');
    const name = $<HTMLInputElement>(e, '[data-token="--vs-brand"] input.name');
    name.value = '--vs-brand-color';
    name.dispatchEvent(new Event('change'));
    await settle(e);
    expect(Object.keys(e.doc?.tokens ?? {})).toContain('--vs-brand-color');
    $(e, '[data-token="--vs-brand-color"] [data-action=remove-custom]').click();
    await settle(e);
    expect(Object.keys(e.doc?.tokens ?? {})).not.toContain('--vs-brand-color');
  });

  it('saves only the changed members with the revision; a stale save opens the conflict dialog; Overwrite sends everything', async () => {
    const { e, fake } = await themeEditor();
    type($<HTMLInputElement>(e, '[data-token="--vs-text"] input[type=text]'), '#ffffff');
    await settle(e);
    $(e, '[data-action=save]').click();
    await until(() => !e.busy, 2000, 'the save');
    expect(fake.callsOf('updateTheme')).toEqual([['t-plant-dark', { revision: 1, tokens: { '--vs-text': '#ffffff', '--vs-surface': '#202020' } }]]);
    expect(e.isDirty).toBe(false);

    type($<HTMLInputElement>(e, '#th-display'), 'Plant dark 2');
    await settle(e);
    const stored = fake.themes.get('t-plant-dark')!;
    fake.themes.set(stored.id, { ...stored, revision: 5, updatedBy: 'bob' });
    expect(await e.save()).toBe(false);
    await settle(e);
    expect($(e, 'dialog').textContent).toContain('bob saved a newer version');
    $(e, '[data-action=overwrite]').click();
    await until(() => fake.callsOf('updateTheme').length === 3, 2000, 'the overwrite');
    expect(fake.callsOf('updateTheme').at(-1)).toEqual(['t-plant-dark', {
      revision: 5, displayName: 'Plant dark 2', description: '', isDefault: true, tokens: { '--vs-text': '#ffffff', '--vs-surface': '#202020' },
    }]);
  });

  it('delete: a theme in use lists its views and offers "Delete anyway" (force=true)', async () => {
    const fake = new FakePresentationApi();
    fake.themeUsers.set('t-plant-dark', [{ id: 'v1', name: 'home', displayName: 'Home' }]);
    const { e } = await themeEditor(fake);
    const closed = vi.fn();
    e.addEventListener('vs-presentation-editor-close', closed);
    $(e, '[data-action=delete]').click();
    await settle(e);
    $(e, '[data-action=confirm-delete]').click();
    await until(() => !!e.renderRoot.querySelector('[data-used-by]'), 2000, 'the views in use');
    expect($(e, '[data-used-by]').textContent).toContain('Home');
    $(e, '[data-action=delete-anyway]').click();
    await settle(e);
    expect(fake.callsOf('deleteTheme')).toEqual([['t-plant-dark', 1, false]]);
    $(e, '[data-action=confirm-force]').click();
    await until(() => closed.mock.calls.length === 1, 2000, 'the close');
    expect(fake.callsOf('deleteTheme')).toEqual([['t-plant-dark', 1, false], ['t-plant-dark', 1, true]]);
  });

  it('duplicate creates a copy of the tokens as shown and asks to open it', async () => {
    const { e, fake } = await themeEditor();
    type($<HTMLInputElement>(e, '[data-token="--vs-text"] input[type=text]'), '#abcdef');
    const opened = vi.fn((ev: Event) => ev.preventDefault());
    e.addEventListener('vs-open-theme', opened);
    $(e, '[data-action=duplicate]').click();
    await settle(e);
    expect($<HTMLInputElement>(e, '#dup-name').value).toBe('plant-dark-copy');
    $(e, '[data-action=confirm-duplicate]').click();
    await until(() => opened.mock.calls.length === 1, 2000, 'the open');
    expect(fake.callsOf('createTheme')[0]?.[0]).toMatchObject({ name: 'plant-dark-copy', tokens: { '--vs-text': '#abcdef' } });
  });

  it('read only without W; an unknown theme says so with a way back', async () => {
    const { e } = await themeEditor(new FakePresentationApi(), false);
    expect(e.renderRoot.querySelector('[data-action=save]')).toBeNull();
    expect($<HTMLInputElement>(e, '[data-token="--vs-text"] input[type=text]').disabled).toBe(true);
    expect($(e, '.meta .notice').textContent).toContain('Read only');
    const { e: missing } = await themeEditor(new FakePresentationApi(), true, 'nope');
    expect(missing.loadState.kind).toBe('notFound');
    expect($(missing, '[role=alert]').textContent).toContain('There is no theme "nope"');
  });

  it('the preview can show a published view instead of the sample', async () => {
    const fake = new FakePresentationApi();
    fake.views = [{ id: 'v1', name: 'home', displayName: 'Home', status: 'PUBLISHED', viewType: 'PAGE' } as never,
      { id: 'v2', name: 'draft', displayName: 'Draft', status: 'DRAFT', viewType: 'PAGE' } as never];
    const { e } = await themeEditor(fake);
    await until(() => Array.isArray(e.views), 2000, 'the views');
    await settle(e);
    const pick = $<HTMLSelectElement>(e, '#th-preview');
    expect([...pick.options].map((o) => o.value)).toEqual(['', 'home']);
    pick.value = 'home';
    pick.dispatchEvent(new Event('change'));
    await settle(e);
    expect($(e, 'or-view-runtime').getAttribute('view')).toBe('home');
  });
});

describe('state editor', () => {
  it('layout: the form and the rules take the width of their pane; the test panel is the fixed pane beside it', async () => {
    // happy-dom has no layout: the rules that made the dead middle column (a 720 px cap on the form and the rules
    // inside a pane that is wider on a desktop window) are asserted as written.
    const { e } = await stateEditor();
    const styles = stylesText((customElements.get('or-state-editor') as unknown as { styles: CSSResultGroup }).styles);
    for (const sel of ['.meta', 'ol.rules', '.rule-body']) expect(cssRule(styles, sel)['max-width'], sel).toBeUndefined();
    expect(cssRule(styles, '.meta')['grid-template-columns']).toBe('repeat(auto-fit, minmax(240px, 1fr))');
    // auto-fit: a wide pane stretches the fields of a rule instead of leaving empty tracks after them.
    expect(cssRule(styles, '.rule-body')['grid-template-columns']).toBe('repeat(auto-fit, minmax(200px, 1fr))');
    const split = $(e, 'vs-split.main');
    expect(split.hasAttribute('size-end')).toBe(true);
    expect(split.querySelector(':scope > [slot=start] ol.rules')).not.toBeNull();
    expect(split.querySelector(':scope > [slot=end] .test')).not.toBeNull();
  });

  it('shows the rules as an ordered list with their fields; the test field says which rule hits', async () => {
    const { e } = await stateEditor();
    expect([...e.renderRoot.querySelectorAll('li.rule h3')].map((h) => h.textContent)).toEqual(['Rule 1: less than 10 → Low', 'Rule 2: Otherwise → OK']);
    expect($<HTMLSelectElement>(e, '#r0-op').value).toBe('lt');
    expect($<HTMLInputElement>(e, '#r0-value').value).toBe('10');
    type($<HTMLInputElement>(e, '#st-test'), '3');
    await settle(e);
    expect($(e, '[data-outcome]').textContent).toContain('Rule 1 matches: Low');
    expect($(e, 'li.rule[data-index="0"]').classList.contains('hit')).toBe(true);
    expect($(e, '[data-sample] .lbl').textContent).toBe('Low');
    type($<HTMLInputElement>(e, '#st-test'), '30');
    await settle(e);
    expect($(e, '[data-outcome]').textContent).toContain('Rule 2 matches: OK');
    type($<HTMLInputElement>(e, '#st-test'), 'abc');
    await settle(e);
    expect($(e, '[data-outcome]').textContent).toContain('Not a number');
  });

  it('validates like the server, with messages beside the fields', async () => {
    const { e } = await stateEditor();
    type($<HTMLInputElement>(e, '#r0-value'), 'ten');
    await settle(e);
    expect($<HTMLInputElement>(e, '#r0-value').getAttribute('aria-invalid')).toBe('true');
    expect($(e, '#r0-value-err').textContent).toBe('Not a number.');
    const op = $<HTMLSelectElement>(e, '#r0-op');
    op.value = 'between';
    op.dispatchEvent(new Event('change'));
    await settle(e);
    type($<HTMLInputElement>(e, '#r0-value'), '5');
    type($<HTMLInputElement>(e, '#r0-value2'), '5');
    await settle(e);
    expect($(e, '#r0-value2-err').textContent).toBe('Must be greater than the lower bound.');
    const mode = $<HTMLInputElement>(e, 'input[name="r0-mode"][value=custom]');
    mode.checked = true;
    mode.dispatchEvent(new Event('change'));
    await settle(e);
    type($<HTMLInputElement>(e, '#r0-color'), 'url(x)');
    await settle(e);
    expect($(e, '#r0-color-err').textContent).toContain('#rgb');
    expect(await e.save()).toBe(false);
  });

  it('reorders with Alt+arrows on the rule heading and with the buttons; "Otherwise" out of place is an error', async () => {
    const { e } = await stateEditor();
    $(e, '[data-action=add-rule]').click();
    await settle(e);
    expect(e.doc?.rules.map((r) => r.op)).toEqual(['lt', 'lt', 'default']);
    await until(() => (e.renderRoot as ShadowRoot).activeElement === $(e, 'li.rule[data-index="1"] h3'), 1000, 'the focus on the new rule');
    $(e, 'li.rule[data-index="1"] h3').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }));
    await settle(e);
    expect(e.doc?.rules[0]?.value).toBe('');
    await until(() => e.live.includes('position 1 of 3'), 1000, 'the announcement');
    $(e, 'li.rule[data-index="2"] [data-action=up]').click();
    await settle(e);
    expect(e.doc?.rules.map((r) => r.op)).toEqual(['lt', 'default', 'lt']);
    expect($(e, '#r1-op-err').textContent).toContain('must be the last');
    e.undo();
    await settle(e);
    expect(e.doc?.rules.map((r) => r.op)).toEqual(['lt', 'lt', 'default']);
  });

  it('drag and drop moves a rule before or after the target (position from the target\'s box)', async () => {
    const { e } = await stateEditor();
    e.rectOf = () => ({ top: 0, height: 100, left: 0, width: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    const handle = $(e, 'li.rule[data-index="1"] .handle');
    handle.dispatchEvent(new Event('dragstart', { bubbles: true }));
    const target = $(e, 'li.rule[data-index="0"]');
    const over = new Event('dragover', { bubbles: true, cancelable: true }) as Event & { clientY: number };
    Object.defineProperty(over, 'clientY', { value: 10 });
    target.dispatchEvent(over);
    await settle(e);
    expect(target.classList.contains('drop-before')).toBe(true);
    const drop = new Event('drop', { bubbles: true, cancelable: true }) as Event & { clientY: number };
    Object.defineProperty(drop, 'clientY', { value: 10 });
    target.dispatchEvent(drop);
    await settle(e);
    expect(e.doc?.rules.map((r) => r.op)).toEqual(['default', 'lt']);
  });

  it('saves the rules in wire form with the revision; changing the base type converts the rules', async () => {
    const { e, fake } = await stateEditor();
    type($<HTMLInputElement>(e, '#r0-label'), 'Very low');
    await settle(e);
    expect(await e.save()).toBe(true);
    expect(fake.callsOf('updateState')).toEqual([['s-level', { revision: 1, rules: [
      { op: 'lt', value: 10, label: 'Very low', style: { tone: 'critical' } },
      { op: 'default', label: 'OK', style: { tone: 'good' } },
    ] }]]);
    const bool = $<HTMLInputElement>(e, 'input[name=st-base][value=BOOLEAN]');
    bool.checked = true;
    bool.dispatchEvent(new Event('change'));
    await settle(e);
    await until(() => e.live.includes('1 rule got a new operator'), 1000, 'the note');
    expect($<HTMLSelectElement>(e, '#st-test').localName).toBe('select');
    expect(await e.save()).toBe(true);
    expect(fake.callsOf('updateState').at(-1)?.[1]).toMatchObject({ revision: 2, baseType: 'BOOLEAN' });
  });

  describe('token labels and rule icons', () => {
    const TEXTS = { 'factory.status.running': 'Running', 'factory.status.stopped': 'Stopped' };

    async function lineStatus(): Promise<{ e: OrStateEditor; fake: FakePresentationApi; reads: () => number }> {
      const fake = new FakePresentationApi();
      fake.addState('line-status', 'Line status', 'STRING', [
        { op: 'eq', value: 'RUNNING', label: '[[factory.status.running]]', style: { color: 'var(--vs-status-running)', icon: 'play' } },
        { op: 'eq', value: 'STOPPED', label: '[[factory.status.stopped]]',
          style: { color: 'var(--vs-status-stopped)', background: 'var(--vs-status-stopped-bg)', icon: 'stop', bold: true } },
        { op: 'default', label: '[[factory.status.unknown]]', style: { tone: 'neutral', icon: 'not-in-the-set' } },
      ]);
      const e = document.createElement('or-state-editor') as OrStateEditor;
      e.session = makeSession(true);
      const { backend, server } = makeBackend(e.session);
      let n = 0;
      server.on('GET', /\/view-studio\/localization\/effective(\?locale=[\w-]+)?$/, () => {
        n++;
        return { body: { requested: 'default', resolved: 'default', locales: ['default'], tokens: TEXTS } };
      });
      e.api = fake.api;
      e.backend = backend;
      e.state = 'line-status';
      document.body.append(e);
      await until(() => e.loadState.kind === 'ready', 2000, 'the state definition');
      await until(() => !!e.renderRoot.querySelector('li.rule h3')?.textContent?.includes('Running'), 2000, 'the texts');
      await e.updateComplete;
      return { e, fake, reads: () => n };
    }

    it('the sample shows the translated label and the rule icon as SVG, in the rule\'s colours', async () => {
      const { e, reads } = await lineStatus();
      type($<HTMLInputElement>(e, '#st-test'), 'STOPPED');
      await settle(e);
      const sample = $(e, '[data-sample]');
      expect($(e, '[data-sample] .lbl').textContent).toBe('Stopped');
      expect(sample.getAttribute('title')).toBe('Stopped');
      expect(sample.textContent).not.toContain('[[');
      expect(sample.querySelector('svg path')?.getAttribute('d')).toBe(mdi.mdiStop);
      expect(sample.querySelector('.icon-badge')).toBeNull();
      expect(sample.style.color).toBe('var(--vs-status-stopped)');
      expect(sample.style.fontWeight).toBe('700');
      expect($(e, '[data-outcome]').textContent).toContain('Rule 2 matches: Stopped');
      // The texts are read once for the page.
      expect(reads()).toBe(1);
    });

    it('an unknown key shows the key, as at run time; a name outside the icon set shows the tone\'s marker', async () => {
      const { e } = await lineStatus();
      type($<HTMLInputElement>(e, '#st-test'), 'SETUP');
      await settle(e);
      expect($(e, '[data-outcome]').textContent).toContain('Rule 3 matches: factory.status.unknown');
      expect($(e, '[data-sample] .lbl').textContent).toBe('factory.status.unknown');
      expect($(e, '[data-sample]').querySelector('svg')).toBeNull();
      expect($(e, '[data-sample] [data-tone-marker]').textContent).toBe('•');
    });

    it('rule headings and the rule list show the resolved label, then the token muted; the stored label is unchanged', async () => {
      const { e } = await lineStatus();
      const h3 = $(e, 'li.rule[data-index="0"] h3');
      expect(h3.textContent).toBe('Rule 1: equals RUNNING → Running [[factory.status.running]]');
      expect(h3.querySelector('[data-token]')?.textContent).toBe('[[factory.status.running]]');
      expect(h3.querySelector('[data-token]')?.className).toBe('token');
      expect(h3.getAttribute('title')).toBe('Rule 1: equals RUNNING → Running ([[factory.status.running]])');
      const styles = stylesText((customElements.get('or-state-editor') as unknown as { styles: CSSResultGroup }).styles);
      expect(cssRule(styles, '.token')['color']).toBe('var(--vs-muted)');
      const row = e.renderRoot.querySelectorAll('table.rules-summary tbody tr')[1] as HTMLElement;
      expect(row.children[1]?.textContent).toBe('equals STOPPED → Stopped [[factory.status.stopped]]');
      expect($<HTMLInputElement>(e, '#r0-label').value).toBe('[[factory.status.running]]');
      expect(e.doc?.rules[0]?.label).toBe('[[factory.status.running]]');
      expect(e.isDirty).toBe(false);
    });

    it('the icon hint: a name of the set (pause) gets the general hint; another name says what the widgets draw', async () => {
      const { e } = await lineStatus();
      type($<HTMLInputElement>(e, '#r0-icon'), 'pause');
      await settle(e);
      expect($(e, '#r0-icon-hint').textContent).toBe(
        'Material Design Icons by name. value-display and data-table draw the icons of this set; for any other name they show the tone\'s marker.');
      expect($(e, '#r2-icon-hint').textContent).toMatch(/^Not in the studio's icon set: value-display and data-table show the tone's marker instead/);
      expect($(e, '#r2-icon-hint').textContent).not.toContain('first letter');
    });
  });

  it('the icon uses the icon picker; read only without W', async () => {
    const { e } = await stateEditor();
    expect(e.renderRoot.querySelector('#r0-icon')).not.toBeNull();
    const { e: ro } = await stateEditor(new FakePresentationApi(), false);
    expect(ro.renderRoot.querySelector('[data-action=save]')).toBeNull();
    expect(ro.renderRoot.querySelector('[data-action=add-rule]')).toBeNull();
    expect($<HTMLInputElement>(ro, '#r0-value').disabled).toBe(true);
    // The test field works for readers too.
    type($<HTMLInputElement>(ro, '#st-test'), '1');
    await settle(ro);
    expect($(ro, '[data-outcome]').textContent).toContain('Rule 1 matches');
  });
});

describe('themes and states lists', () => {
  async function list<T extends OrThemesList | OrStatesList>(tag: string, fake = new FakePresentationApi(), writeViews = true): Promise<T> {
    const l = document.createElement(tag) as T;
    l.session = makeSession(writeViews);
    l.api = fake.api;
    document.body.append(l);
    await until(() => !l.state.loading && l.items.length > 0, 2000, 'the list');
    await l.updateComplete;
    return l;
  }

  it('lists themes with the Default badge; create validates the name and opens the editor', async () => {
    const fake = new FakePresentationApi();
    const l = await list<OrThemesList>('or-themes-list', fake);
    expect([...l.renderRoot.querySelectorAll('tr[data-theme]')].map((r) => r.getAttribute('data-theme'))).toEqual(['light', 'plant-dark']);
    expect($(l, 'tr[data-theme=plant-dark] .default-chip').textContent).toBe('Default');
    const opened = vi.fn((e: Event) => e.preventDefault());
    l.addEventListener('vs-open-theme', opened);
    $(l, '[data-action=new]').click();
    await settle(l);
    type($<HTMLInputElement>(l, '#pl-name'), 'new');
    await settle(l);
    expect($(l, 'dialog').textContent).toContain('reserved');
    type($<HTMLInputElement>(l, '#pl-name'), 'plant-light');
    type($<HTMLInputElement>(l, '#pl-display'), 'Plant light');
    await settle(l);
    $(l, '[data-action=create]').click();
    await until(() => opened.mock.calls.length === 1, 2000, 'the open');
    expect((opened.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({ theme: 'plant-light' });
    expect(fake.callsOf('createTheme')).toEqual([[{ name: 'plant-light', displayName: 'Plant light', tokens: {} }]]);
  });

  it('deleting a theme in use shows the views and "Delete anyway"', async () => {
    const fake = new FakePresentationApi();
    fake.themeUsers.set('t-light', [{ id: 'v1', name: 'home', displayName: 'Home' }, { id: 'v2', name: 'line', displayName: 'Line' }]);
    const l = await list<OrThemesList>('or-themes-list', fake);
    $(l, 'tr[data-theme=light] [data-action=delete]').click();
    await settle(l);
    $(l, '[data-action=confirm-delete]').click();
    await until(() => !!l.renderRoot.querySelector('[data-used-by]'), 2000, 'the views in use');
    expect([...l.renderRoot.querySelectorAll('[data-used-by] li')].map((x) => x.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['View Home home', 'View Line line']);
    expect($(l, '[data-delete-error]').textContent).toContain('It is still used by 2');
    $(l, '[data-action=delete-anyway]').click();
    await settle(l);
    $(l, '[data-action=confirm-force]').click();
    await until(() => !l.dialog, 2000, 'the delete');
    expect(fake.callsOf('deleteTheme')).toEqual([['t-light', 1, false], ['t-light', 1, true]]);
    await settle(l);
    expect(l.renderRoot.querySelector('tr[data-theme=light]')).toBeNull();
  });

  it('a new state definition starts with example rules; duplicate copies the rules', async () => {
    const fake = new FakePresentationApi();
    const l = await list<OrStatesList>('or-states-list', fake);
    l.addEventListener('vs-open-state', (e) => e.preventDefault());
    expect($(l, 'tr[data-state=level]').textContent).toContain('Number');
    $(l, '[data-action=new]').click();
    await settle(l);
    type($<HTMLInputElement>(l, '#pl-name'), 'mode');
    type($<HTMLInputElement>(l, '#pl-display'), 'Mode');
    const str = $<HTMLInputElement>(l, 'dialog input[type=radio][value=STRING]');
    str.checked = true;
    str.dispatchEvent(new Event('change'));
    await settle(l);
    $(l, '[data-action=create]').click();
    await until(() => fake.callsOf('createState').length === 1, 2000, 'the create');
    expect(fake.callsOf('createState')[0]?.[0]).toEqual({ name: 'mode', displayName: 'Mode', baseType: 'STRING', rules: [
      { op: 'eq', value: 'error', label: 'Error', style: { tone: 'critical' } }, { op: 'default', style: { tone: 'neutral' } },
    ] });
    await until(() => !l.dialog, 2000, 'the dialog');
    $(l, 'tr[data-state=level] [data-action=duplicate]').click();
    await settle(l);
    expect($<HTMLInputElement>(l, '#pl-name').value).toBe('level-copy');
    $(l, '[data-action=create]').click();
    await until(() => fake.callsOf('createState').length === 2, 2000, 'the copy');
    expect(fake.callsOf('createState')[1]?.[0]).toMatchObject({ name: 'level-copy', baseType: 'NUMBER', rules: fake.states.get('s-level')!.rules });
  });

  it('readers see View links only', async () => {
    const l = await list<OrStatesList>('or-states-list', new FakePresentationApi(), false);
    expect(l.renderRoot.querySelector('[data-action=new]')).toBeNull();
    expect(l.renderRoot.querySelector('[data-action=delete]')).toBeNull();
    expect($(l, 'tr[data-state=level] [data-action=view]').textContent?.trim()).toBe('View');
  });
});

describe('delete protection, where used and the derived swatch', () => {
  it('state editor: a definition in use lists its views; "Delete anyway" asks once more, then sends force=true', async () => {
    const fake = new FakePresentationApi();
    fake.stateUsers.set('s-level', [{ id: 'v1', name: 'home', displayName: 'Home' }]);
    const { e } = await stateEditor(fake);
    const closed = vi.fn();
    e.addEventListener('vs-presentation-editor-close', closed);
    $(e, '[data-action=delete]').click();
    await settle(e);
    $(e, '[data-action=confirm-delete]').click();
    await until(() => !!e.renderRoot.querySelector('[data-in-use]'), 2000, 'the users');
    expect($(e, '[data-used-by] li a').getAttribute('href')).toBe('#/views/home/edit');
    expect($(e, '[data-in-use]').textContent).toContain('It is still used by 1');
    $(e, '[data-action=delete-anyway]').click();
    await settle(e);
    expect(fake.callsOf('deleteState')).toEqual([['s-level', 1, false]]);
    expect($(e, '[data-force-text]').textContent).toContain('Really delete it?');
    $(e, '[data-action=confirm-force]').click();
    await until(() => closed.mock.calls.length === 1, 2000, 'the close');
    expect(fake.callsOf('deleteState')).toEqual([['s-level', 1, false], ['s-level', 1, true]]);
  });

  it('states list: the usedBy count; IN_USE and the forced delete', async () => {
    const fake = new FakePresentationApi();
    fake.stateUsers.set('s-level', [{ id: 'v1', name: 'home', displayName: 'Home' }]);
    const listApi = fake.api;
    const rawList = listApi.listStates;
    listApi.listStates = async (filter) => (await rawList(filter)).map((s) => ({ ...s, usedBy: fake.stateUsers.get(s.id)?.length ?? 0 }));
    const l = document.createElement('or-states-list') as OrStatesList;
    l.session = makeSession(true);
    l.api = listApi;
    document.body.append(l);
    await until(() => !l.state.loading && l.items.length > 0, 2000, 'the list');
    await l.updateComplete;
    expect($(l, 'tr[data-state=level] [data-col=used-by]').textContent?.trim()).toBe('1');
    $(l, 'tr[data-state=level] [data-action=delete]').click();
    await settle(l);
    $(l, '[data-action=confirm-delete]').click();
    await until(() => !!l.renderRoot.querySelector('[data-in-use]'), 2000, 'the users');
    $(l, '[data-action=delete-anyway]').click();
    await settle(l);
    $(l, '[data-action=confirm-force]').click();
    await until(() => !l.dialog, 2000, 'the delete');
    expect(fake.callsOf('deleteState')).toEqual([['s-level', 1, false], ['s-level', 1, true]]);
  });

  it('theme and state editors show "Where used" from GET /usage', async () => {
    const fake = new FakePresentationApi();
    fake.themeUsers.set('t-plant-dark', [{ id: 'v1', name: 'home', displayName: 'Home' }]);
    const { e } = await themeEditor(fake);
    const wu = $<HTMLElement & { updateComplete: Promise<unknown> }>(e, 'vs-where-used');
    await wu.updateComplete;
    $(wu, '[data-action=where-used]').click();
    await until(() => !!wu.shadowRoot?.querySelector('[data-used-by]'), 2000, 'the users');
    expect(fake.callsOf('usage')).toEqual([['theme', 'plant-dark']]);
    expect($(wu, '[data-used-by] a').getAttribute('href')).toBe('#/views/home/edit');
    const { e: se } = await stateEditor(fake);
    expect($(se, 'vs-where-used').getAttribute('kind')).toBe('state');
    expect($(se, 'vs-where-used').getAttribute('ref')).toBe('level');
  });

  it('the swatch of a derived semi-transparent state background shows the derived colour over the surface', async () => {
    const fake = new FakePresentationApi();
    fake.addTheme('tones', 'Tones', { '--vs-state-good': '#2e7d32', '--vs-surface': '#202020' });
    const { e } = await themeEditor(fake, true, 'tones');
    const swatch = $<HTMLInputElement>(e, '[data-token="--vs-state-good-bg"] input[type=color]');
    // 15 % of #2e7d32 over #202020, not the solid tone colour.
    expect(swatch.value).toBe('#222e23');
    expect($<HTMLInputElement>(e, '[data-token="--vs-state-good"] input[type=color]').value).toBe('#2e7d32');
  });
});
