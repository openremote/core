# Writing widgets

A widget is a single ES module with a manifest. You write it in the **Widget Studio** (Widgets tab), test it in the
sandboxed preview, and publish it. Views use published versions only. Writing, publishing and uploading libraries
need the role `write:admin`.

Contents:

- [The module](#the-module)
- [The manifest](#the-manifest)
- [Lifecycle](#lifecycle)
- [The `ctx` object](#the-ctx-object)
- [Theming](#theming)
- [Localization](#localization)
- [State definitions](#state-definitions)
- [Resize, timers and clean-up](#resize-timers-and-clean-up)
- [Libraries](#libraries)
- [Publishing](#publishing)
- [A minimal widget: the built-in button](#a-minimal-widget-the-built-in-button)
- [A worked example: the status pill](#a-worked-example-the-status-pill)
- [Built-in widgets](#built-in-widgets)

## The module

```js
import * as echarts from 'echarts';                 // optional: a library of the realm, through the import map

export const manifest = { /* see below */ };

export default class MyWidget {
  mount(root, ctx) {}                 // root: the widget's own open ShadowRoot
  update(changed, all, ctx) {}        // changed: names of changed properties; all: every property value
  invoke(service, args, ctx) {}       // a service declared in the manifest
  destroy() {}
  // optional:
  localeChanged(locale) {}
  themeChanged(theme) {}
  statesChanged() {}
}
```

- The default export is either a class, which the host instantiates with `new`, or an object with a `mount` method.
- Every method is optional, but a widget without `mount` shows nothing.
- A widget is one module. It may import only libraries of the realm by their bare package name; relative, absolute
  and URL imports are refused at publish.
- The widget's CSS is a separate text (the CSS tab). It is adopted into the widget's shadow root and cannot style
  the page.

## The manifest

The manifest declares what the View Builder and the runtime need to know: the properties with their types and
binding directions, the events the widget emits, and the services it offers.

```json
{
  "name": "status-pill",
  "displayName": "Status Pill",
  "category": "Display",
  "icon": "label",
  "isContainer": false,
  "isFlexContainer": false,
  "defaultSize": {"width": 220, "height": 40},
  "properties": {
    "Label": {"baseType": "STRING", "isBindingTarget": true, "isBindingSource": false, "defaultValue": "Status", "localizable": true, "editor": "text"},
    "Value": {"baseType": "ANY", "isBindingTarget": true, "isBindingSource": false, "defaultValue": null},
    "Unit": {"baseType": "STRING", "isBindingTarget": true, "isBindingSource": false, "defaultValue": "", "editor": "text"},
    "State": {"baseType": "STRING", "isBindingTarget": true, "isBindingSource": false, "defaultValue": "", "editor": "state", "references": "state"},
    "StateLabel": {"baseType": "STRING", "isBindingTarget": false, "isBindingSource": true, "defaultValue": ""}
  },
  "events": ["Clicked"],
  "services": ["Highlight"],
  "localizationKeys": ["statusPill.noValue"]
}
```

(The manifest of the example widget of [A worked example](#a-worked-example-the-status-pill).)

### Top-level members

| Member | Required | Meaning |
|---|---|---|
| `name` | yes | equal to the widget name, `^[a-z][a-z0-9-]{2,62}$` |
| `displayName` | yes | shown in the palette and the Explorer, 1 to 120 characters |
| `category` | yes | palette group, 1 to 60 characters |
| `icon` | no | an icon name, `^[a-z0-9-]{1,60}$` |
| `isContainer` | no | `true`: other widgets can be placed inside it |
| `isFlexContainer` | no | `true` only together with `isContainer`; the builder then treats it as a flex box |
| `defaultSize` | no | `{"width", "height"}` in pixels (16 to 4000), used for new widgets in the builder and in absolute containers |
| `properties` | yes | at most 200, keys `^[a-zA-Z][a-zA-Z0-9]{0,62}$` |
| `events` | yes | at most 50 names, `^[A-Z][A-Za-z0-9]{0,62}$` |
| `services` | yes | at most 50 names, same pattern |
| `localizationKeys` | no | at most 200 keys, or prefixes `<key>.*`, that the code builds at run time ([Localization](#localization)) |

Unknown members are refused, at the top level and in each property.

### Property definitions

| Member | Meaning |
|---|---|
| `baseType` | required: `STRING`, `NUMBER`, `BOOLEAN`, `DATETIME`, `DATATABLE`, `JSON` or `ANY` |
| `isBindingTarget` | the property can receive a value from a binding |
| `isBindingSource` | the property can be the source of a binding: the widget writes it with `ctx.setProp` |
| `defaultValue` | must match `baseType`; `null` always matches |
| `localizable` | `STRING` only: `[[key]]` tokens in the value are resolved by the host |
| `editor` | how the View Builder edits it: `text`, `number`, `toggle`, `color`, `select` (needs `options`), `code` (a JSON box), `columns` (`JSON` only: the table column editor), `menu`, `state`, `theme` (`STRING` only: pickers of the realm's menus, state definitions or themes) |
| `options` | the values of a `select`, required with that editor and not allowed otherwise |
| `references` | `STRING` or `JSON` only: `view`, `menu`, `theme` or `state`. Every name string in the value is a reference of that kind, for "where used", delete protection and export |

Base types:

- `DATETIME` is an ISO-8601 string or epoch milliseconds. Inside the runtime it is a number.
- `DATATABLE` is an array of row objects, or `{"columns": [{"name", "baseType"}], "rows": [...]}`.
- `ANY` accepts every value.

A value that does not match the declared base type is ignored with a console warning. So is a property the manifest
does not declare.

Properties that are neither a binding target nor a binding source can still be set in the builder's Properties
panel.

### The generated manifest block

The server stores the manifest from the **Manifest** tab, which is authoritative. On save and publish the Widget
Studio also writes the manifest into the code, between two marker lines:

```js
// @view-studio:manifest:begin (generated from manifest.json; edit the Manifest tab)
export const manifest = {
  "name": "button",
  ...
};
// @view-studio:manifest:end
```

- Only the text between the markers is replaced; everything else stays byte for byte.
- If the code exports `manifest` outside such a block, the Studio writes nothing. It reports the problem and offers
  "Let the IDE manage the manifest export".
- The order of properties in the module's manifest is the order of the Properties form in the View Builder.

## Lifecycle

```mermaid
sequenceDiagram
  participant H as Widget host
  participant W as Widget
  H->>W: new (or the exported object)
  H->>W: mount(root, ctx)
  H->>W: update(all names, all, ctx)
  loop property changes, batched per microtask
    H->>W: update(changed names, all, ctx)
  end
  H->>W: invoke(service, args, ctx)
  H->>W: localeChanged / themeChanged / statesChanged
  H->>W: destroy()
  Note over H: then releases every timer, observer and listener registered through ctx
```

- **Mount.** The host creates a host element with an open shadow root, adopts the library stylesheets and then the
  widget CSS, and calls `mount(root, ctx)`. Properties are available through `ctx.getProp` already.
- **Updates.** The first `update` after `mount` delivers every property. Later updates are batched per microtask and
  name only the properties whose value changed; values are compared structurally. `update` is never called before
  `mount` has finished, even when `mount` returns a promise.
- **Services.** `invoke(service, args, ctx)` runs when an event link calls one of the widget's services. `args` is
  the payload of the triggering event. A service the manifest does not declare is still passed on, with a console
  warning.
- **Presentation switches.** `localeChanged(locale)`, `themeChanged(theme)` and `statesChanged()` are optional. They
  are called after a switch, without a remount. For a locale switch, the host first resolves the localizable
  properties again and calls `update` with the ones whose text changed.
- **Destroy.** `destroy()` runs when the widget is removed. Afterwards the host releases everything the widget
  registered through `ctx`, even if `destroy()` throws.
- **Errors.** Errors in any phase (`import`, `mount`, `update`, `invoke`, `destroy`, `runtime`) are caught and
  reported; they never reach the page. A widget that fails to load or mount is replaced by an error box, and its
  children still render.

## The `ctx` object

```ts
interface WidgetContext {
  emit(event: string, payload?: unknown): void;
  setProp(name: string, value: unknown): void;
  getProp(name: string): unknown;
  t(key: string, fallback?: string): string;
  theme: Record<string, string>;
  onResize(cb: (width: number, height: number) => void): void;
  useStyle(packageName: string): void;
  realm: string;
  locale: string;
  mode: 'runtime' | 'builder' | 'preview';
  setTimeout(cb: () => void, ms?: number): number;
  setInterval(cb: () => void, ms: number): number;
  clearTimer(id: number): void;
  // optional services: check that they are there before use
  navigation?: NavigationContext;
  menus?: MenusContext;
  i18n?: I18nContext;
  theming?: ThemingContext;
  states?: StatesContext;
}
```

| Member | Meaning |
|---|---|
| `emit(event, payload)` | emits an event. Event links in the view run the linked services with `payload` as their arguments. An event the manifest does not declare is emitted with a warning |
| `setProp(name, value)` | writes a property, typically a binding source such as a selection. It is validated against the manifest; bindings from it fire in the next flush |
| `getProp(name)` | the current value of a property |
| `t(key, fallback)` | the text of `key` in the current locale. `[[` and `]]` around the key are stripped. Unknown keys give `fallback`, else the key |
| `theme` | the resolved theme: catalogue defaults overlaid by the active theme. Replaced on a theme switch |
| `onResize(cb)` | calls `cb(width, height)` when the widget's host element changes size (`ResizeObserver`, or `window` resize as a fallback). Released on destroy |
| `useStyle(packageName)` | adopts a CSS library of the realm into the widget's shadow root. The call must be written with a string literal, `ctx.useStyle('leaflet')`, so that the loader finds it in the code and loads the stylesheet before `mount` |
| `realm` | the realm the view runs on |
| `locale` | the locale for `Intl` APIs (`default` maps to the session's locale) |
| `mode` | `runtime`, `builder` (the View Builder canvas) or `preview` (the Widget Studio sandbox) |
| `setTimeout`, `setInterval`, `clearTimer` | timers that the host clears automatically on destroy |

### Optional services

These members are present at run time. On the builder canvas and in the preview they are stand-ins. A widget must
check that they exist (`ctx.navigation?.navigate(...)`); an older or different host may not offer them. The objects
are frozen and bound to the widget's life.

```ts
interface NavigationContext {
  current(): { view: string; params: Record<string, unknown> };
  navigate(view: string, params?: Record<string, unknown>, options?: { replace?: boolean; target?: 'slot' }): Promise<boolean>;
  open(url: string, target?: '_self' | '_blank'): void;     // the URL rule: http(s), mailto, or a path starting with / or #
  hrefFor(view: string, params?: Record<string, unknown>): string;   // for a real <a href>
  onChange(cb: (location: { view: string; params: Record<string, unknown> }) => void): () => void;
  back(): void;
}
interface MenusContext {
  effective(name: string): Promise<EffectiveMenu>;          // filtered to the user's roles on the server
}
interface I18nContext {
  readonly locale: string;       // the requested locale id, for example "tr-TR"
  readonly resolved: string;     // the most specific row that exists: "tr-TR", "tr" or "default"
  locales(): string[];           // the realm's locales, "default" first
  setLocale(locale: string): Promise<void>;   // stores the choice and switches the whole page
}
interface ThemingContext {
  readonly name: string | null;  // the theme shown at the page root
  themes(): Promise<Array<{ name: string; displayName: string }>>;
  setTheme(name: string | null): Promise<void>;   // stores the user's choice; null removes it
}
interface StatesContext {
  evaluate(name: string, value: unknown): StateResult | undefined;   // synchronous
  get(name: string): StateDefinition | undefined;
}
interface StateResult {
  label?: string; tone?: 'good' | 'warning' | 'critical' | 'info' | 'neutral';
  color?: string; background?: string; icon?: string; badge?: boolean; bold?: boolean;
  rule: number;                  // index of the matching rule
}
```

How the services behave:

- **`navigate`** resolves `true` when the navigation completed and `false` when a newer one cancelled it, when it
  was refused, or when it was called after destroy.
- **`onChange`** fires after every completed navigation, including a change of parameters on the same view. It
  returns its release function, and is also released on destroy.
- **On the builder canvas**, `navigation` only records calls (nothing navigates), and `menus` reads the real menu.
- **In the preview**, the frame has no token. Navigation is recorded and `menus` returns a sample menu.
  `i18n.setLocale`, `theming.setTheme` and `states` work through the Studio's preview pickers.

## Theming

Theme values reach widgets as CSS custom properties that inherit through every shadow root. Use them in the widget
CSS with fallbacks:

```css
.tile {
  color: var(--vs-text, var(--or-app-color3, #4c4c4c));
  background: var(--vs-surface, var(--or-app-color1, #ffffff));
  border: 1px solid var(--vs-border, var(--or-app-color5, #cccccc));
  border-radius: var(--vs-radius, 4px);
  font-family: var(--vs-font-family, inherit);
}
```

The documented tokens are listed in [presentation.md](presentation.md#token-catalogue): `--or-app-color1..6`,
`--vs-background`, `--vs-surface`, `--vs-text`, `--vs-text-muted`, `--vs-border`, `--vs-accent`, the state colours
`--vs-state-<tone>` and `--vs-state-<tone>-bg`, typography and shape. A theme may also set custom tokens with
names `--vs-*` or `--or-*`.

Content drawn on a canvas (charts) does not inherit CSS. Read `ctx.theme` there and implement `themeChanged(theme)`
to redraw.

## Localization

There are three ways a widget shows localized text:

1. **Localizable properties.** Mark a `STRING` property `"localizable": true`. The host resolves `[[key]]` tokens in
   its value, whether set in the builder or bound, before `update`. A value may also mix tokens and text
   (`"[[a]] / [[b]]"`). An unknown key shows as the key without brackets.
2. **Fixed texts of the widget.** Use `ctx.t('my.key', 'English fallback')`.
3. **Keys built at run time**, for example `ctx.t('status.' + code)`. Declare them in the manifest's
   `localizationKeys`, as exact keys or as prefixes (`"status.*"`).

Why declare them: the dependency scan finds only literal first arguments of `.t('...')` calls. Declared keys are
then exported with the widget, listed in "where used", and checked by the View Builder.

Numbers and dates should be formatted with `Intl` and `ctx.locale`. On a locale switch, `update` receives the
re-resolved properties, and `localeChanged(locale)` gives the widget the chance to redraw everything else.

## State definitions

A state definition maps values to a label, a tone or colours, an icon, and badge or bold styling (see
[presentation.md](presentation.md#state-definitions)). A widget that formats values by state:

1. declares a `STRING` property with `"editor": "state"` (and `"references": "state"`, so that where used and
   export find it);
2. calls `ctx.states?.evaluate(name, value)` when rendering;
3. maps `tone` to `var(--vs-state-<tone>)` and `var(--vs-state-<tone>-bg)`. Explicit `color` and `background` win
   over the tone;
4. puts the label into the accessible name, so that colour is never the only carrier;
5. implements `statesChanged()` to redraw when the definitions were reloaded.

## Resize, timers and clean-up

The runtime tests require that a view leaves nothing behind when it is unmounted. A widget meets that when:

- it uses `ctx.onResize` instead of its own `ResizeObserver`;
- it uses `ctx.setTimeout` / `ctx.setInterval` instead of the global timers, or clears its own timers in `destroy()`;
- it removes its DOM event listeners in `destroy()`; an `AbortController` signal passed to `addEventListener` makes
  this one call;
- it cancels pending `requestAnimationFrame` callbacks in `destroy()`;
- it disposes library objects (for example `chart.dispose()`) in `destroy()`;
- it does no work in `update` when nothing it shows changed. Live data arrives up to four times per second per
  source, and the same array reference means the same data.

`viewStudioStats()` in the browser console of a run page shows the `ctx` timers, observers and listeners that
widgets still hold ([architecture.md](architecture.md#performance-and-hardening)).

## Libraries

Libraries are uploaded per realm in **Widgets > Libraries** (role `write:admin`) and are immutable per version.

| Format | Upload | Use in a widget |
|---|---|---|
| `ESM` | a `.js` or `.mjs` ES module | `import * as echarts from 'echarts'` or `'echarts@5.5.0'` |
| `UMD` | a `.js` classic script, format `UMD` | runs once per page before widgets load; use the global it defines |
| `CSS` | a `.css` file | `ctx.useStyle('leaflet')` adopts it into the widget's shadow root |

How the loader resolves a library:

- The realm's import map (`GET /importmap.json`) maps each package to its versioned URL. The bare name points to
  the highest version.
- Library files need the session token, and `import` cannot send one. The loader therefore fetches each library with
  the token, turns it into a blob URL, and rewrites the bare specifiers in the widget code to those URLs before it
  imports the widget.
- Each library is fetched and rewritten once per page.
- An ES module library that itself imports other bare specifiers must find them in the import map too.

## Publishing

**Publish** in the Widget Studio checks the manifest and that the code:

- is not empty;
- contains `export default`;
- exports `manifest`;
- imports only bare specifiers that resolve to an `ESM` library of the realm.

The server cannot check JavaScript syntax; the Widget Studio's editor and preview do. Publishing copies the draft to
the published side and increments the version. Views pick up the new version on their next load.

## A minimal widget: the built-in button

The built-in `button` ([`backend/src/main/resources/builtin/button/`](../backend/src/main/resources/builtin/button/))
is the smallest complete example. Its manifest:

```json
{
  "name": "button",
  "displayName": "Button",
  "category": "Inputs",
  "icon": "gesture-tap-button",
  "isContainer": false,
  "isFlexContainer": false,
  "defaultSize": {"width": 120, "height": 40},
  "properties": {
    "Label": {"baseType": "STRING", "isBindingTarget": true, "isBindingSource": false, "defaultValue": "Button", "localizable": true, "editor": "text"},
    "Disabled": {"baseType": "BOOLEAN", "isBindingTarget": true, "isBindingSource": false, "defaultValue": false, "editor": "toggle"},
    "Variant": {"baseType": "STRING", "isBindingTarget": true, "isBindingSource": false, "defaultValue": "primary", "editor": "select", "options": ["primary", "outlined", "text"]}
  },
  "events": ["Clicked"],
  "services": []
}
```

The class, with its small helpers shortened (`readProp` falls back to the manifest default, `mergeProps` copies the
changed values from `all`, `localize` resolves `[[key]]` tokens with `ctx.t`):

```js
export default class ButtonWidget {
  mount(container, ctx) {
    this._ctx = ctx;
    this._props = {};
    for (const name of Object.keys(DEFAULTS)) this._props[name] = readProp(ctx, name);
    this._abort = new AbortController();
    const doc = container.ownerDocument || document;
    this._button = doc.createElement('button');
    this._button.type = 'button';
    this._button.className = 'vs-button';
    this._button.setAttribute('part', 'button');
    this._label = doc.createElement('span');
    this._label.className = 'vs-button__label';
    this._button.append(this._label);
    this._button.addEventListener('click', () => this._click(), { signal: this._abort.signal });
    container.append(this._button);
    this._render();
  }

  update(changedProps, allProps, ctx) {
    if (!this._button) return;
    if (ctx) this._ctx = ctx;
    mergeProps(this._props, changedProps, allProps, this._ctx);
    this._render();
  }

  invoke(serviceName) {
    return undefined;            // no services
  }

  destroy() {
    if (this._abort) this._abort.abort();      // removes the click listener
    if (this._button) this._button.remove();
    this._abort = this._button = this._label = this._ctx = this._props = null;
  }

  _click() {
    if (!this._button || this._button.disabled || this._props.Disabled === true) return;
    if (this._ctx && typeof this._ctx.emit === 'function') this._ctx.emit('Clicked', {});
  }

  _render() {
    const p = this._props;
    const label = localize(this._ctx, p.Label);
    this._label.textContent = label;
    // A button without a visible label still needs an accessible name.
    if (label.trim() === '') this._button.setAttribute('aria-label', manifest.displayName);
    else this._button.removeAttribute('aria-label');
    this._button.disabled = p.Disabled === true;
    this._button.setAttribute('data-variant', VARIANTS.includes(p.Variant) ? p.Variant : 'primary');
  }
}
```

The CSS takes every colour from theme tokens with fallbacks, and gives the host a natural height:

```css
:host { display: block; box-sizing: border-box; width: 100%; height: fit-content; min-width: 0; }
.vs-button[data-variant="primary"] {
  color: var(--vs-on-accent-color, #ffffff);
  background: var(--vs-accent, var(--or-app-color4, #4d9d2a));
}
.vs-button:focus-visible {
  outline: 2px solid var(--vs-focus-color, var(--vs-accent, var(--or-app-color4, #4d9d2a)));
  outline-offset: 2px;
}
```

In a view, its `Clicked` event is linked to a service, for example the `Execute` of a data source:

```json
{"Id": "e-3", "TriggerArea": "UI", "TriggerId": "apply", "TriggerEvent": "Clicked",
 "HandlerArea": "Data", "HandlerId": "WriteSetpoint", "HandlerService": "Execute"}
```

## A worked example: the status pill

The folder [`examples/hello-widget/`](../examples/hello-widget/) holds a small but complete widget, `status-pill`:
`manifest.json`, `widget.js` (with the generated manifest block) and `widget.css`, plus a Node test. It shows a
label and a value in a pill, colours the pill through a state definition, writes the label of the matching rule to an
output, emits `Clicked`, and offers the service `Highlight`. To try it, create a widget named `status-pill` in the
Widget Studio and paste the three files into the **Manifest**, **Code** and **CSS** tabs; the folder's
[README](../examples/hello-widget/README.md) has the steps.

### Manifest

The manifest is the one shown in [The manifest](#the-manifest). What each part is for:

| Member | Definition | Why |
|---|---|---|
| `Label` | `STRING`, `localizable` | `[[key]]` tokens are resolved by the host before `update` |
| `Value` | `ANY`, target | a number or a text bound from a data source, for example `values.pressure` of `ASSET_ATTRIBUTES` |
| `Unit` | `STRING`, target | shown after the value |
| `State` | `STRING`, editor `state`, `references: "state"` | the name of a state definition; the builder offers a picker, and "where used" and export find the definition |
| `StateLabel` | `STRING`, source only | the label of the matching rule, for other widgets to bind |
| `events` | `["Clicked"]` | a click or Enter or Space on the pill (it is a `<button>`) |
| `services` | `["Highlight"]` | makes the pill stand out for a moment, for example when a data source has loaded |
| `localizationKeys` | `["statusPill.noValue"]` | the code asks for this key through a helper, which the dependency scan cannot see |

### Mount

```js
export default class StatusPillWidget {
  mount(root, ctx) {
    this._ctx = ctx;
    this._props = {};
    for (const name of INPUTS) this._props[name] = readProp(ctx, name);
    this._stateLabel = '';
    this._timer = 0;
    this._abort = new AbortController();
    const doc = root.ownerDocument || document;
    this._pill = doc.createElement('button');
    this._pill.type = 'button';
    this._pill.className = 'pill';
    this._pill.setAttribute('part', 'pill');
    this._label = doc.createElement('span');
    this._label.className = 'pill__label';
    this._value = doc.createElement('span');
    this._value.className = 'pill__value';
    this._pill.append(this._label, this._value);
    this._pill.addEventListener('click', () => this._click(), { signal: this._abort.signal });
    root.append(this._pill);
    this._render();
  }
```

The markup is built with `createElement`, and data is only ever written with `textContent`. The click listener is
registered with the signal of an `AbortController`, so `destroy()` removes it with one call.

### Update

```js
  update(changed, all, ctx) {
    if (!this._pill) return;
    if (ctx) this._ctx = ctx;
    let dirty = false;
    for (const name of Array.isArray(changed) ? changed : INPUTS) {
      if (!INPUTS.includes(name)) continue;
      const v = all && name in all ? all[name] : readProp(this._ctx, name);
      const next = v === undefined ? DEFAULTS[name] : v;
      if (!Object.is(this._props[name], next)) {
        this._props[name] = next;
        dirty = true;
      }
    }
    if (dirty) this._render();
  }
```

`changed` names the properties whose value changed; `all` holds every value. The widget renders only when one of
its inputs really changed, as live data can arrive several times per second.

### Rendering: localization, state, output

```js
  _render() {
    const ctx = this._ctx;
    const p = this._props;
    const label = localize(ctx, p.Label);
    const empty = p.Value === null || p.Value === undefined || p.Value === '';
    const unit = p.Unit ? ` ${p.Unit}` : '';
    const value = empty ? tr(ctx, 'statusPill.noValue', 'No value') : formatValue(ctx && ctx.locale, p.Value) + unit;
    this._label.textContent = label;
    this._value.textContent = value;

    // A state definition colours the pill; no value, no verdict.
    const look = !empty && p.State && ctx && ctx.states ? ctx.states.evaluate(p.State, p.Value) : undefined;
    this._pill.setAttribute('data-tone', look && TONES.includes(look.tone) ? look.tone : 'none');
    if (look && look.color) this._pill.style.setProperty('--pill-color', look.color);
    else this._pill.style.removeProperty('--pill-color');
    if (look && look.background) this._pill.style.setProperty('--pill-background', look.background);
    else this._pill.style.removeProperty('--pill-background');

    // The state's label is part of the accessible name, so colour is never the only carrier.
    const stateLabel = look && look.label ? String(look.label) : '';
    this._pill.setAttribute('aria-label', [label, value, stateLabel].filter((s) => s !== '').join(', '));
    if (stateLabel) this._pill.setAttribute('title', stateLabel);
    else this._pill.removeAttribute('title');
    if (stateLabel !== this._stateLabel) {
      this._stateLabel = stateLabel;
      if (ctx) ctx.setProp('StateLabel', stateLabel);   // write the output only when it changed
    }
  }
```

`localize` resolves `[[key]]` tokens with `ctx.t`. The host has already resolved them in a `localizable` property,
so this only matters for a value that did not pass through the host.

The fixed text "No value" goes through a helper with an English fallback. The dependency scan finds only literal
`.t('...')` calls, which is why the key is listed in `localizationKeys`:

```js
function tr(ctx, key, fallback) {
  if (!ctx || typeof ctx.t !== 'function') return fallback;
  const out = ctx.t(key, fallback);
  return out === null || out === undefined || out === '' ? fallback : String(out);
}
```

`ctx.states.evaluate` returns the first matching rule of the definition. Its `tone` selects the state tokens in the
CSS (`--vs-state-<tone>` and `--vs-state-<tone>-bg`); explicit `color` and `background` are set as the custom
properties `--pill-color` and `--pill-background`, which win over the tone:

```css
.pill[data-tone="warning"] { --tone-color: var(--vs-state-warning, #8a5300); --tone-background: var(--vs-state-warning-bg, #fff4e0); }
```

The rule's label is part of the accessible name and of the tooltip, so colour is never the only carrier, and it is
written to the output `StateLabel` with `ctx.setProp` only when it changed.

### Event, service and clean-up

```js
  _click() {
    if (!this._ctx) return;
    this._ctx.emit('Clicked', { value: this._props.Value, stateLabel: this._stateLabel });
  }
```

```js
  invoke(service, args) {
    if (service !== 'Highlight' || !this._pill) return undefined;
    const ms = args && Number.isFinite(args.durationMs) ? Math.max(100, Math.min(10000, args.durationMs)) : HIGHLIGHT_MS;
    this._clearTimer();
    this._pill.classList.add('pill--highlight');
    // ctx.setTimeout: the host clears it on destroy as well.
    this._timer = this._ctx.setTimeout(() => {
      this._timer = 0;
      if (this._pill) this._pill.classList.remove('pill--highlight');
    }, ms);
    return undefined;
  }
```

```js
  destroy() {
    this._clearTimer();
    if (this._abort) this._abort.abort();         // removes the click listener
    if (this._pill) this._pill.remove();
    this._abort = this._pill = this._label = this._value = this._ctx = this._props = null;
  }

  _clearTimer() {
    if (this._timer && this._ctx) this._ctx.clearTimer(this._timer);
    this._timer = 0;
  }
```

The service uses `ctx.setTimeout`, which the host also clears when the widget is removed. `localeChanged()` and
`statesChanged()` render again, so the "No value" text and the state follow a language switch or reloaded
definitions without a remount.

### In a view

A page `machine-detail` with the parameter `assetId` follows one asset live and shows its pressure in the pill:

```json
{"Machine": {"Id": "ds-Machine", "SourceType": "ASSET_ATTRIBUTES", "Config": {"attributes": ["status", "pressure"]},
             "Parameters": {}, "AutoLoad": true, "LiveWebSocket": true, "RefreshIntervalSec": 0}}
```

```json
{"Properties": {"Id": "pressurePill", "Area": "UI", "Type": "status-pill", "DisplayLabel": "Pressure",
  "Label": "[[app.pressure]]", "Unit": "bar", "State": "pressure-levels"}, "Widgets": []}
```

with the bindings

```json
[{"Id": "b-1", "SourceArea": "View", "SourceId": "view-root", "SourceProperty": "assetId", "SourceBaseType": "STRING",
  "TargetArea": "Data", "TargetId": "Machine", "TargetProperty": "Parameters.assetId", "TargetBaseType": "STRING"},
 {"Id": "b-2", "SourceArea": "Data", "SourceId": "Machine", "SourceProperty": "values.pressure", "SourceBaseType": "ANY",
  "TargetArea": "UI", "TargetId": "pressurePill", "TargetProperty": "Value", "TargetBaseType": "ANY"}]
```

and an event link that highlights the pill each time the source has loaded:

```json
{"Id": "e-1", "TriggerArea": "Data", "TriggerId": "Machine", "TriggerEvent": "Loaded",
 "HandlerArea": "UI", "HandlerId": "pressurePill", "HandlerService": "Highlight"}
```

The state definition `pressure-levels` is the example of [presentation.md](presentation.md#state-definitions).

### Testing it outside the browser

```sh
node --test view-studio/examples/hello-widget/test/widget.test.mjs
```

The test loads the module under Node with the fake DOM of the built-in widgets' smoke test
(`backend/src/test/js/fake_dom.mjs`) and a stub `ctx`, and checks the manifest block, mount, update, the state, the
output, the event, the service and that `destroy()` leaves no listener or timer behind. `backend/build.sh` runs it
after the smoke test; the frontend test `example-widget.test.ts` checks the file with the Widget Studio's own code,
and the backend unit tests check the manifest and the publish rules.

## Built-in widgets

Twelve widgets ship with View Studio. They are installed into every realm, are read only, and can be cloned. All
texts they show themselves are keys of the `system` localization layer (for example `vs.table.empty`) with English
texts and a Turkish translation ([presentation.md](presentation.md#translations-of-the-system-texts)), and can be
overridden per realm.

In the tables below, **T** means binding target and **S** means binding source.

### Containers

| Widget | Properties | Notes |
|---|---|---|
| `flex-container` (Layout) | `Direction` (`row`, `column`; default `column`), `Gap` 8, `Padding` 8, `Wrap` false, `AlignItems` (`stretch`, `flex-start`, `center`, `flex-end`, `baseline`), `JustifyContent` (`flex-start`, `center`, `flex-end`, `space-between`, `space-around`, `space-evenly`); all T | children are flex items; their `FlexGrow`, `FlexShrink`, `AlignSelf`, `Width`, `Height` are layout properties of the child ([views.md](views.md#layout)) |
| `grid-container` (Layout) | `Columns` (`"2"`: a count 1 to 48 becomes equal columns, other text is used as `grid-template-columns`), `Rows` (`""`), `Gap` 8, `Padding` 8; all T | children are placed with `GridColumn`, `GridRow`, `GridColumnSpan`, `GridRowSpan` |
| `absolute-container` (Layout) | `Padding` 0, `Overflow` (`auto`, `hidden`, `visible`); T | children are placed with `Left`, `Top`, `ZIndex`, `Width`, `Height` |

### Display and input

| Widget | Properties | Events | Services |
|---|---|---|---|
| `value-display` (Display) | `Label` (`""`, localizable), `Value` (ANY), `Unit`, `Decimals` (null: up to 3), `Thousands` (true), `Format` (`number`, `date`, `time`, `datetime`, `relative`), `Icon`, `State` (editor `state`), `Display` (`value`, `label`, `both`); all T. `StateLabel` S | | |
| `button` (Inputs) | `Label` (`"Button"`, localizable), `Disabled`, `Variant` (`primary`, `outlined`, `text`); T | `Clicked {}` | |
| `text-input` (Inputs) | `Label` (`"Text"`, localizable), `Text` (T and S), `Placeholder` (localizable), `InputType` (`text`, `number`), `Disabled` | `Changed {value}`, `EnterPressed {value}` | `Clear` |
| `locale-select` (Inputs) | `Label` (localizable), `Locales` (JSON list to restrict and order); T. `Locale` S | `Changed {locale}` | |
| `theme-select` (Inputs) | `Label` (localizable), `Themes` (JSON list of theme names, `references: "theme"`); T. `Theme` S | `Changed {theme}` | |

Notes:

- **`value-display`** formats numbers with `Intl.NumberFormat` of `ctx.locale` and shows `-` for no value. With a
  state definition, the first matching rule colours the value, shows its icon, and gives its label to the tooltip
  and to assistive technology. Without a definition of that name, the values `good`, `warning` and `critical`
  still show a fixed marker.
- **`text-input`** commits on Enter, on change or on leaving the field. Escape reverts to the last committed value.
  A bound `Text` does not overwrite an edit in progress.
- **`locale-select` and `theme-select`** switch the whole page without a remount and store the choice per realm in
  the browser.

### Data and charts

| Widget | Properties | Events | Services |
|---|---|---|---|
| `data-table` (Data) | `Data` (DATATABLE), `Columns` (JSON, editor `columns`), `MultiSelect`, `RowKey`, `PageSize` (50, 1 to 500); T. `SelectedRow` (JSON), `SelectedRows` (DATATABLE) S | `RowSelected {row, index, count}`, `RowDoubleClicked {row, index}` | `ClearSelection`, `SelectFirstRow` |
| `echarts-chart` (Charts) | `Data` (DATATABLE), `ChartType` (`line`, `bar`, `area`, `scatter`, `pie`), `XField`, `YFields` (comma separated), `Title` (localizable), `YMin`, `YMax`, `Option` (JSON merged over the generated option); T. `SelectedPoint` S | `PointClicked {seriesName, seriesIndex, dataIndex, name, value, row}`, `RangeChanged {start, end, startValue, endValue}` | `Resize`, `ResetZoom`, `ExportPNG {fileName?, download?}` |

`data-table` columns. `Columns` is `null` for automatic columns, or a list of field names or column objects. The
machine table of a page `machine-overview`:

```json
[{"field": "name", "title": "[[app.col.machine]]", "width": 200},
 {"field": "status", "title": "[[app.col.status]]", "state": "machine-status", "display": "label"},
 {"field": "pressure", "title": "[[app.col.pressure]]", "align": "right", "state": "pressure-levels",
  "format": {"decimals": 1, "unit": "bar"}},
 {"field": "createdOn", "title": "[[app.col.since]]", "format": {"date": "date"}, "marker": false}]
```

| Member | Values |
|---|---|
| `field` | the row member |
| `title` | header text, may be a `[[key]]` token |
| `width` | pixels or a CSS length |
| `align` | `left`, `center`, `right` |
| `state` | a state definition that formats the cells |
| `display` | `value`, `label` or `both`; needs `state` |
| `format` | `{"decimals": 0..10, "thousands": false, "unit": "...", "percent": true}`, `{"date": "date"\|"time"\|"datetime"\|"relative"}`, or one of the texts `date`, `time`, `datetime`, `relative`, `percent` |
| `marker` | `false` hides the icon or tone marker |

How the table behaves:

- **Automatic columns.** The declared columns of the object form, else the fields of the first 20 rows. Object and
  array fields are left out, `name` comes first and `id` last, at most 12 columns.
- **Paging.** Only the rows of the current page are in the DOM, so 5000 rows stay responsive.
- **Keyboard.** Arrows, Home, End, Page Up, Page Down, and Enter or Space to select.
- **Selection on new data.** The selection is kept by `RowKey`, else by `id` when every row has a distinct one. The
  page and the scroll position are kept.
- **Sorting.** There is none.

`echarts-chart`:

- **Library.** It needs an `ESM` library named `echarts` in the realm; until one is uploaded it stays unpublished.
- **Axes.** The x axis is a time axis for ISO dates or epoch milliseconds, a value axis for other numbers, and a
  category axis otherwise.
- **Zoom.** A plain mouse wheel scrolls the page. Ctrl + wheel, dragging, the slider or pinching zoom cartesian
  charts.
- **Streaming.** Rows appended to a live buffer are streamed into the chart without a full redraw.
- **Theme.** The chart redraws on a theme switch.

### Layout and navigation

| Widget | Properties | Events |
|---|---|---|
| `view-slot` (Layout) | `DefaultView` (a view name, `references: "view"`, not bindable), `Padding` 0 (T) | |
| `menu-nav` (Navigation) | `Menu` (editor `menu`), `Orientation` (`vertical`, `horizontal`), `Collapsed` (T and S), `ShowIcons`; T. `ActiveItem` (JSON) S | `ItemSelected {item}` |

Both are described in [navigation.md](navigation.md).
