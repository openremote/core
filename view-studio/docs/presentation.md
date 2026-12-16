# Localization, themes and state formatting

Three realm-wide features control how views look and read: localized texts, themes and state definitions. Each has
its own editor under the Views tab (**Localization**, **Themes**, **States**; role `write:insights` to edit). Users
switch language and theme at run time without a reload. The REST details are in [api.md](api.md#localization).

## Localization

### Layers and lookup

Texts are stored per realm, one row per locale. The layers, from lowest to highest:

| Layer | Content |
|---|---|
| `system` | read only, shipped in the JAR: the texts of the built-in widgets (keys `vs.*`, for example `vs.table.empty`) in English, with translations for some languages (see below) |
| `default` | the realm's fallback language |
| language rows | `en`, `tr`, `pt-BR`, `zh-Hant-TW`, ... |

A requested locale is looked up from the most specific row down. For `tr-TR`: row `tr-TR`, then `tr`, then
`default`, then `system`. A script subtag falls back one subtag at a time (`zh-Hant-TW`, `zh-Hant`, `zh`, ...). A key
found nowhere shows as the key itself, or as the fallback argument of `ctx.t`.

Overriding a `system` key in the realm's `default` row changes the fixed texts of the built-in widgets for that
realm.

Rules for keys and texts:

- Keys match `^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$`; a dotted namespace per application (`app.menu.overview`) keeps
  them apart.
- A text is at most 2000 characters, and can carry a translator note (`context`, at most 500 characters).
- At most 5000 keys per locale and 200 locales per realm.

### Translations of the system texts

The `system` layer is English (`i18n/system.json` in the JAR). For some languages the JAR also carries a translation
of it, `i18n/system.<language>.json` with the same keys; View Studio 0.1.0 ships Turkish (`system.tr.json`). The
lookup of a locale lays the translations of its chain over the English texts, least specific first, and keeps the
result as the lowest layer: for `tr-TR` the built-in widgets show `Veri yok` instead of `No data` unless a realm row
(`tr-TR`, `tr` or `default`) sets the key. A language without a translation gets the English texts.
`GET /localization/system?locale=<locale>` returns the `system` layer as the lookup of that locale uses it, and lists
the shipped languages (docs/api.md, "Localization"); without `locale` it returns the English texts. The localization
editor uses it for its placeholders, so each language column shows the `system` text in that language where a
translation exists. A missing or invalid translation file is logged when the extension starts and that language
falls back to English. A further language is added as one more file and one more entry in the list
`SystemTexts.TRANSLATIONS`; the unit tests then require it to translate every key with the same `{placeholders}`.

### Where texts are used

A text is referenced as `[[key]]`. A value can be exactly one token or text with several tokens (`"[[a]] / [[b]]"`).
Tokens are resolved in:

- every `STRING` widget property marked `localizable`, whether the value is literal or bound;
- data table column titles;
- state definition labels;
- menu and item labels;
- the view's display name, which becomes `Location.title` and the document title;
- `ctx.t(key, fallback)` in widget code.

Resolved texts are only ever set as text, never as HTML.

### The locale of a page

The run page picks its first locale from, in order:

1. `?lang=` in the run page address;
2. the user's earlier choice, stored in the browser per realm (`localStorage` key `view-studio:locale:<realm>`);
3. the Manager's language, when the studio runs inside the Manager;
4. the browser's language;
5. `default`.

How a switch works:

- The `locale-select` widget, or `ctx.i18n.setLocale` in widget code, switches the whole page and stores the choice.
- No widget is remounted. The host loads the new texts, resolves the localizable properties again, calls `update`
  with the properties whose text changed, and calls `localeChanged`.
- `Session.locale` changes, and bindings from it fire.

### The localization editor

The editor is a grid with one row per key and the columns Key, Context, `default`, and one column per language.

- An empty cell shows, as a grey placeholder, the text the run page would show for that language: the less specific
  language row (`pt` for `pt-BR`), then `default`, then the `system` text in that language (English where no
  translation is shipped). "Show system keys" adds the `system` keys no realm row has as read-only rows.
- Cells are edited in place, with spreadsheet keys (arrows, Enter, Tab, Escape). Rows are virtualised, so 5000 keys
  stay fluent.
- You can add and remove languages, add, rename and delete keys, filter by text, and filter by "missing in
  <language>".
- One language can be imported and exported as flat JSON (`{"key": "text"}`); everything as CSV
  (`key,context,default,en,tr`).
- Save sends one change per edited language. A concurrent change reloads that language and keeps your unsaved cells
  marked.
- "Where used" for a key is shown on demand.

In the View Builder, a localizable property field has a token button: pick an existing key, or "Create key from
this text", which writes the key to `default` and puts `[[key]]` into the field. The toolbar's **Preview language**
picker changes the canvas only.

## Themes

A theme is a named set of CSS custom properties (design tokens) stored per realm.

```json
{"name": "night-shift", "displayName": "Night shift",
 "tokens": {"--vs-background": "#0f1419", "--vs-surface": "#161c24", "--vs-text": "#e6edf3",
            "--vs-text-muted": "#8b98a8", "--vs-border": "#263140", "--vs-accent": "#38bdf8"}}
```

(An excerpt of a dark theme.)

Token names match `^--(vs|or)-[a-z0-9]+(-[a-z0-9]+)*$`; a theme has at most 200 tokens. Values are 1 to 200
characters and may not contain:

- `;`, `{`, `}`, `<`, `>` or `\`;
- line breaks or other control characters;
- `url(`, `expression(`, `@import`, `javascript:`, `image(`, `image-set(` or `src(`.

The runtime writes valid tokens only, with `style.setProperty`, and removes exactly the tokens it set before.

### How a theme is chosen

The runtime writes the tokens as inline custom properties on the view's root element, and they inherit through
every widget's shadow root. For the page root (a layout, or a page without one), the theme is chosen in this order:

1. the user's choice (`theme-select`, or `ctx.theming.setTheme`), stored in the browser per realm (`localStorage`
   key `view-studio:theme:<realm>`), while that theme exists;
2. the view's own theme (`themeId`, set in Page settings);
3. the realm's default theme (the "Default theme of the realm" flag; at most one);
4. no theme: the Manager's colours and the catalogue defaults.

A page in a layout inherits the layout's theme, unless the page has `useLayoutTheme: false`; then its own theme or
the realm default is applied to the page.

A switch remounts nothing. The host updates the properties, replaces `ctx.theme` and calls `themeChanged(theme)`.
The ECharts widget redraws, because a canvas does not inherit CSS.

### Token catalogue

The documented tokens. Built-in widgets take every colour, font and radius from them, with the defaults below as
fallbacks. Themes may also define custom tokens with the same name pattern; widgets of your own can read them.

| Token | Group | Default | Meaning |
|---|---|---|---|
| `--or-app-color1` | Colours | `#ffffff` | Manager colour 1: surfaces (cards, inputs, tables) |
| `--or-app-color2` | Colours | `#f9f9f9` | Manager colour 2: secondary background (table header) |
| `--or-app-color3` | Colours | `#4c4c4c` | Manager colour 3: text |
| `--or-app-color4` | Colours | `#4d9d2a` | Manager colour 4: accent (buttons, selection, first chart series) |
| `--or-app-color5` | Colours | `#cccccc` | Manager colour 5: borders and lines |
| `--or-app-color6` | Colours | `#be0000` | Manager colour 6: errors |
| `--vs-background` | Colours | `#f9f9f9` | page background behind the widgets: the whole view, containers and empty areas |
| `--vs-surface` | Colours | `#ffffff` | background of widgets with a surface (value display, table, input, menu) |
| `--vs-text` | Colours | `#4c4c4c` | text colour of the widgets |
| `--vs-text-muted` | Colours | `#6b6b6b` | secondary text (labels, hints, pager) |
| `--vs-border` | Colours | `#cccccc` | borders and grid lines |
| `--vs-accent` | Colours | `#4d9d2a` | accent of buttons, the selected row and the active menu item |
| `--vs-on-accent-color` | Colours | `#ffffff` | text on the accent colour (primary button) |
| `--vs-focus-color` | Colours | `#4d9d2a` | keyboard focus outline |
| `--vs-hover-background` | Colours | `rgba(0, 0, 0, 0.06)` | background of a hovered row, item or button |
| `--vs-selected-background` | Colours | `rgba(77, 157, 42, 0.16)` | background of a selected row or the active menu item |
| `--vs-header-background` | Colours | `#f5f5f5` | table header background (not set: `--vs-surface`, then `--or-app-color2`) |
| `--vs-header-text` | Colours | `#4c4c4c` | table header text (not set: `--vs-text`, then `--or-app-color3`) |
| `--vs-scrollbar-color` | Colours | `auto` | scroll bar thumb and track, for example `#2c3742 #12181f` |
| `--vs-chart-palette` | Colours | `#5470c6, #fac858, #ee6666, #73c0de, #9a60b4, #fc8452, #3ba272, #ea7ccc` | chart series colours after the accent, separated by commas |
| `--vs-state-good`, `--vs-state-good-bg` | State colours | `#2e7d32`, `#e8f5e9` | text and background of the tone `good` |
| `--vs-state-warning`, `--vs-state-warning-bg` | State colours | `#8a5300`, `#fff4e0` | tone `warning` |
| `--vs-state-critical`, `--vs-state-critical-bg` | State colours | `#b00020`, `#fdecea` | tone `critical` |
| `--vs-state-info`, `--vs-state-info-bg` | State colours | `#1f6fb2`, `#e3f0fb` | tone `info` |
| `--vs-state-neutral`, `--vs-state-neutral-bg` | State colours | `#555555`, `#f0f0f0` | tone `neutral` |
| `--vs-font-family` | Typography | `inherit` | font of the widgets |
| `--vs-font-size` | Typography | `inherit` | base font size of the widgets |
| `--vs-label-font-size` | Typography | `0.85em` | labels and small texts |
| `--vs-value-font-size` | Typography | `1.8em` | the value of a value display |
| `--vs-radius` | Shape | `4px` | corner radius of widgets, inputs, buttons and badges |
| `--vs-spacing` | Shape | `8px` | inner spacing of widgets with a surface |

Two derived values:

- When a theme sets a tone colour (for example `--vs-state-good`) but not its `-bg`, the background is that colour at
  15 % over whatever is behind it. That is readable on light and dark pages.
- A few built-ins read additional tokens with their own defaults, for example `--vs-menu-item-padding` (`6px 12px`)
  in `menu-nav` and `--vs-button-padding` in `button`.

**Dark themes.** A theme that sets `--vs-surface` but not `--vs-background` keeps the light page. A dark theme
should set these together:

- `--vs-background`, `--vs-surface`, `--vs-text` and `--vs-text-muted`;
- all ten state tokens, because the defaults are made for a light surface.

### The theme editor

- **Left:** the catalogue tokens by group, each with a fitting editor (colour picker with a text field, length,
  font, text) and "reset to default"; plus a section for custom tokens.
- **Right:** a live preview. Either a bundled sample (value display with states, button, text input, table, chart,
  menu) or any published view, rendered by the real runtime with the edited tokens.
- **Contrast check:** a warning (WCAG AA, 4.5:1) for text on the surface and for each state pair.
- **Other actions:** display name, description, "Default theme of the realm", duplicate, delete (showing the views
  that use the theme), undo and redo.

In the View Builder, the toolbar's **Preview theme** picker changes the canvas only. Page settings choose the view's
theme and "Use the layout's theme".

## State definitions

A state definition maps a value to a presentation: a label, a tone or explicit colours, an icon, and badge and bold
styling. Rules are evaluated in order, and the first match wins.

```json
{"name": "pressure-levels", "displayName": "Pressure levels", "baseType": "NUMBER",
 "rules": [
   {"op": "gte", "value": 8, "label": "[[app.pressure.tooHigh]]", "style": {"tone": "critical", "icon": "alert"}},
   {"op": "gte", "value": 6, "label": "[[app.pressure.high]]",
    "style": {"color": "var(--vs-state-warning)", "background": "var(--vs-state-warning-bg)"}},
   {"op": "default", "label": "[[app.pressure.normal]]",
    "style": {"color": "var(--vs-state-good)", "background": "var(--vs-state-good-bg)", "icon": "check"}}]}
```

(Pressure in bar: 8 and above is too high, 6 and above is high, everything else is normal.)

| Base type | Operators |
|---|---|
| `NUMBER` | `lt`, `lte`, `gt`, `gte`, `eq`, `ne`, `between` (`value <= x < value2`) |
| `STRING` | `eq`, `ne`, `contains`, `startsWith`, `in` (a list of 1 to 50 texts); optional `ignoreCase` |
| `BOOLEAN` | `eq` |
| all | `default`: matches everything; at most once, and only as the last rule |

`style` members:

| Member | Values |
|---|---|
| `tone` | `good`, `warning`, `critical`, `info`, `neutral`; maps to `var(--vs-state-<tone>)` for the text and `var(--vs-state-<tone>-bg)` for the background |
| `color`, `background` | `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()`/`rgba()`/`hsl()`/`hsla()` with numbers, or `var(--vs-...)` / `var(--or-...)` without a fallback. They win over the tone |
| `icon` | an icon name, `^[a-z0-9-]{1,40}$` (see "Rule icons" below) |
| `badge` | show the value as a badge (tone text on tone background) |
| `bold` | bold text |

Labels are at most 120 characters and may be `[[key]]` tokens. A definition has 1 to 50 rules.

### Evaluation

The runtime evaluates; the server only validates and stores.

1. The page loads all definitions of the realm once (`GET /states?full=true`). When a widget asks for an unknown
   name, the list is loaded again, at most once every 30 seconds.
2. The value is converted to the definition's base type with the normal [type conversion](views.md#type-conversion),
   so a numeric text matches a `NUMBER` definition. `null`, `undefined` and values that do not convert match only
   `default`.
3. The first matching rule gives the result: `label` (with tokens resolved by `ctx.states.evaluate`), `tone`,
   `color`, `background`, `icon`, `badge`, `bold`, and the index of the rule.
4. No match and no `default`: the value is shown unformatted.

Where definitions are used:

- **`value-display`**, property `State`. It colours the value (or shows a badge), shows the icon, and gives the label
  as a tooltip and to assistive technology. `Display` `label` shows the label instead of the value, and `both`
  shows both. The output `StateLabel` carries the label.
- **`data-table`**, column member `state`, with `display` and `marker`.
- **Widgets of your own**, through `ctx.states.evaluate(name, value)` ([widgets.md](widgets.md#state-definitions)).

Colour is never the only carrier: the icon or the label are always in the accessible name.

### Rule icons

An icon is named like a Material Design Icon (`stop`, `pause`, `swap-horizontal`). `value-display` and `data-table`
draw it with the Manager's `or-icon` element when the page has one (inside the Manager). Elsewhere, for example on a
run page, they draw the icons of the studio's icon set (the set the icon picker offers, the same one `menu-nav`
uses) as inline SVG; for any other name they show the tone's marker, or nothing without a tone. Widgets of your own
get the name through `ctx.states.evaluate` and draw what they know.

### The state editor

- Base type, and an ordered rule list that can be reordered by drag or keyboard.
- Per rule: operator, value or values, label, tone or custom colours, icon, badge and bold. The icon picker's hint
  says when a name is outside the studio's icon set.
- A test field that shows which rule a typed value hits, with a live sample drawn as the built-ins draw it: the
  label with its `[[key]]` tokens resolved through the realm's effective localization, in the locale a run page
  starts with (an unknown key shows the key), the rule's icon (see "Rule icons") and the colours.
- Rule headings and the rule list of the test panel show a token label resolved, followed by the token in a muted
  style. The stored label keeps the token.
- The server's validation rules, mirrored with messages beside the fields.

## Builder warnings

These are warnings only; they never block publishing:

- rule 22: a `[[key]]` that is in neither `default` nor `system`;
- rule 23: an unknown state definition name;
- rule 24: an unknown theme.

The server never refuses a publish because of them. See [views.md](views.md#validator-rules).
